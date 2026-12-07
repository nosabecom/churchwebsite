import { buildWhisperPrompt, stitchChunkCues } from "../asr/provider.js";
import { parseJsonObjectFromText } from "../llm/provider.js";
import { validateSegmentationBounds } from "../segmentation/sermon-slicer.js";
import type {
  DirectoryPerson,
  ServiceSegmentation,
  TimedCue,
  YouTubeVideoCandidate,
} from "../types.js";
import { classifyServiceType, formatSeconds } from "../utils/format.js";

/**
 * Gemini 3.5 Flash supports native public YouTube URLs via fileData.fileUri + videoMetadata
 * without requiring yt-dlp or YouTube cookies on CI runners.
 */
export const DEFAULT_GEMINI_YOUTUBE_MODEL = "gemini-3.5-flash";
export const DEFAULT_GEMINI_YOUTUBE_SCAN_MODEL = "gemini-3.5-flash-lite";

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
}

interface WindowScanRaw {
  sections?: Array<{
    startSeconds?: number;
    endSeconds?: number;
    kind?: string;
    speakerName?: string | null;
    summary?: string;
  }>;
}

interface GeminiYouTubeSegmentationRaw {
  serviceType?: string;
  totalDurationSeconds?: number;
  sermonStartSeconds?: number;
  sermonEndSeconds?: number;
  introStartSeconds?: number;
  introEndSeconds?: number;
  detectedPreacherName?: string | null;
  preacherVisualOrIntroEvidence?: string;
  contributorWindows?: Array<{
    role?: string;
    startSeconds?: number;
    endSeconds?: number;
    textSnippet?: string;
  }>;
  rationale?: string;
}

export interface GeminiYouTubeSegmentationResult {
  segmentation: ServiceSegmentation;
  detectedDurationSeconds?: number;
  detectedPreacherName?: string;
  preacherEvidence?: string;
}

async function callGeminiWithYouTubePart<T>(options: {
  apiKey: string;
  model: string;
  youtubeUrl: string;
  prompt: string;
  startOffsetSeconds?: number;
  endOffsetSeconds?: number;
  fps?: number;
  mediaResolution?: "MEDIA_RESOLUTION_LOW" | "MEDIA_RESOLUTION_MEDIUM" | "MEDIA_RESOLUTION_HIGH";
  thinkingBudget?: number;
  temperature?: number;
  responseSchema?: Record<string, unknown>;
  maxOutputTokens?: number;
  fetchImpl?: typeof fetch;
}): Promise<T> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(options.model)}:generateContent`;

  const videoMetadata: Record<string, unknown> = {};
  if (typeof options.startOffsetSeconds === "number") {
    videoMetadata.startOffset = `${Math.max(0, Math.floor(options.startOffsetSeconds))}s`;
  }
  if (typeof options.endOffsetSeconds === "number") {
    videoMetadata.endOffset = `${Math.max(1, Math.ceil(options.endOffsetSeconds))}s`;
  }
  if (typeof options.fps === "number") {
    videoMetadata.fps = options.fps;
  }

  const filePart: Record<string, unknown> = {
    fileData: {
      fileUri: options.youtubeUrl,
    },
    ...(Object.keys(videoMetadata).length > 0 ? { videoMetadata } : {}),
  };

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": options.apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [filePart, { text: options.prompt }],
        },
      ],
      generationConfig: {
        temperature: options.temperature ?? 0.1,
        responseMimeType: "application/json",
        ...(options.mediaResolution ? { mediaResolution: options.mediaResolution } : {}),
        ...(typeof options.thinkingBudget === "number"
          ? { thinkingConfig: { thinkingBudget: options.thinkingBudget } }
          : {}),
        ...(options.responseSchema ? { responseSchema: options.responseSchema } : {}),
        ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}),
      },
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Gemini native YouTube call failed (${response.status}): ${body.slice(0, 350)}`,
    );
  }

  const payload = (await response.json()) as GeminiApiResponse;
  const rawText = payload.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  if (!rawText.trim()) {
    throw new Error("Gemini native YouTube call returned an empty response.");
  }

  return parseJsonObjectFromText<T>(rawText);
}

/**
 * Scans a full public YouTube livestream in 30-minute low-FPS windows directly inside Gemini
 * (handles 2-4+ hour services safely with zero yt-dlp/cookies), then locates exact sermon
 * boundaries, speaker identity (audio + visual lower-thirds), and contributor moments.
 */
export async function segmentYouTubeVideoWithGemini(options: {
  video: YouTubeVideoCandidate;
  people: readonly DirectoryPerson[];
  apiKey: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): Promise<GeminiYouTubeSegmentationResult> {
  const scanModel =
    options.model ||
    process.env.GEMINI_YOUTUBE_SCAN_MODEL?.trim() ||
    DEFAULT_GEMINI_YOUTUBE_SCAN_MODEL;
  const synthModel =
    options.model || process.env.GEMINI_YOUTUBE_MODEL?.trim() || DEFAULT_GEMINI_YOUTUBE_MODEL;
  const directorySummary = options.people
    .map((p) => {
      const aliases = [...new Set([...p.aliases, ...p.learnedAliases])];
      const cues = p.speakingCues.slice(0, 3).join("; ");
      return `- ${p.displayName} (${p.role || "Minister"}${aliases.length ? `; aliases: ${aliases.join(", ")}` : ""}${cues ? `; cues: ${cues}` : ""})`;
    })
    .join("\n");

  const knownDuration = options.video.durationSeconds > 0 ? options.video.durationSeconds : 0;
  const maxScanDuration = knownDuration || 14400; // Scan up to 4h dynamically if duration metadata is hidden.
  const windowSize = 1800; // 30-minute windows stay well within Gemini's video context cap.

  const scanSchema = {
    type: "OBJECT",
    properties: {
      sections: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            startSeconds: { type: "NUMBER" },
            endSeconds: { type: "NUMBER" },
            kind: { type: "STRING" },
            speakerName: { type: "STRING", nullable: true },
            summary: { type: "STRING" },
          },
          required: ["startSeconds", "endSeconds", "kind", "summary"],
        },
      },
    },
    required: ["sections"],
  };

  const timelineEntries: string[] = [];
  let maxObservedEnd = 0;

  for (let start = 0; start < maxScanDuration; start += windowSize) {
    const end = Math.min(maxScanDuration, start + windowSize);
    if (end - start < 30) break;

    const scanPrompt = [
      `You are scanning a ${end - start}-second slice (${formatSeconds(start)} to ${formatSeconds(end)}) of a church service livestream from RCCG Cornerstone Assembly Saskatoon.`,
      `Video title: ${options.video.title}`,
      `Known Cornerstone People & Speakers:\n${directorySummary || "(empty)"}`,
      "List the major service segments inside this slice (e.g., countdown_banner, sunday_school, opening_prayer, praise_worship, choir_ministration, announcements, offering, testimonies, sermon_intro, main_sermon, altar_call, benediction).",
      "Distinguish early Sunday School teaching (usually in the first hour before Praise & Worship / Offering / Announcements) as 'sunday_school', and the main Sunday/service preaching (typically after worship/announcements and matching the video title theme) as 'main_sermon'.",
      "For each segment, report startSeconds and endSeconds RELATIVE to this slice (0 to slice length), any spoken or on-screen speaker/leader name, and a brief 1-sentence summary (no unescaped quotes).",
      "If the video ended before this slice or ends partway through, stop at the actual end of the video (or return an empty sections list if past the end).",
    ].join("\n");

    let scan: WindowScanRaw;
    try {
      scan = await callGeminiWithYouTubePart<WindowScanRaw>({
        apiKey: options.apiKey,
        model: scanModel,
        youtubeUrl: options.video.url,
        prompt: scanPrompt,
        startOffsetSeconds: start,
        endOffsetSeconds: end,
        fps: 0.02,
        mediaResolution: "MEDIA_RESOLUTION_LOW",
        responseSchema: scanSchema,
        maxOutputTokens: 4096,
        fetchImpl: options.fetchImpl,
      });
    } catch (error) {
      // Retry once if the fast scan model returned malformed JSON; break if out-of-range on unknown duration.
      const msg = error instanceof Error ? error.message : String(error);
      if (!knownDuration && start > 0 && (msg.includes("(400)") || msg.includes("INVALID_ARGUMENT"))) {
        break;
      }
      if (msg.includes("JSON")) {
        scan = await callGeminiWithYouTubePart<WindowScanRaw>({
          apiKey: options.apiKey,
          model: synthModel,
          youtubeUrl: options.video.url,
          prompt: scanPrompt,
          startOffsetSeconds: start,
          endOffsetSeconds: end,
          fps: 0.02,
          mediaResolution: "MEDIA_RESOLUTION_LOW",
          responseSchema: scanSchema,
          maxOutputTokens: 4096,
          fetchImpl: options.fetchImpl,
        });
      } else {
        throw error;
      }
    }

    const sections = scan.sections ?? [];
    if (!knownDuration && start >= 7200 && sections.length === 0) {
      break;
    }

    for (const sec of sections) {
      const absStart = start + Math.max(0, Math.floor(sec.startSeconds ?? 0));
      const absEnd = Math.min(
        end,
        start + Math.max(Math.floor(sec.startSeconds ?? 0) + 15, Math.floor(sec.endSeconds ?? end - start)),
      );
      if (absEnd > maxObservedEnd) maxObservedEnd = absEnd;
      const speakerTag = sec.speakerName ? ` | speaker: ${sec.speakerName}` : "";
      timelineEntries.push(
        `[${formatSeconds(absStart)}-${formatSeconds(absEnd)} (${absStart}s-${absEnd}s)] ${sec.kind ?? "segment"}${speakerTag}: ${(sec.summary ?? "").trim()}`,
      );
    }
  }

  const totalDuration = knownDuration || Math.max(maxObservedEnd, 3600);

  // Synthesize exact sermon boundaries and speaker/contributor windows from the scanned timeline.
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(synthModel)}:generateContent`;
  const synthResponse = await (options.fetchImpl ?? fetch)(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": options.apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [
            {
              text: [
                "You are an audio producer for RCCG Cornerstone Assembly Saskatoon.",
                `Video title: ${options.video.title}`,
                `Service date: ${options.video.publishedAt}`,
                `Total duration: ${totalDuration}s (${formatSeconds(totalDuration)})`,
                `Known People & Speakers:\n${directorySummary || "(empty)"}`,
                "",
                "Scanned full-service timeline:",
                timelineEntries.join("\n") || "(empty)",
                "",
                "Pick the exact MAIN SERMON window (sermonStartSeconds to sermonEndSeconds), the 2-3 minute introduction right before the sermon (introStartSeconds to introEndSeconds), the preacher's name if clearly evidenced, and any named contributors.",
                "CRITICAL FOR RCCG SERVICES: Sunday livestreams frequently include an earlier Sunday School teaching in the first hour (before Praise & Worship, Choir Ministration, Announcements, and Offering) followed later by the Main Sermon (which typically matches the YouTube video title theme). NEVER choose Sunday School when a later Main Sermon exists—ALWAYS select the Main Sermon (matching the video title theme when present), spanning the full sermon through its closing prayer/altar call.",
                "CROSS-WINDOW MERGING: Because the timeline was scanned in 30-minute windows (e.g., 5400s-7200s and 7200s-9000s), a single main sermon often spans two adjacent 30-minute windows. Merge contiguous main_sermon segments across 30-minute boundaries so sermonStartSeconds is the TRUE opening of the sermon and sermonEndSeconds is the TRUE closing prayer/altar call.",
                "Return ONLY valid JSON:",
                JSON.stringify(
                  {
                    serviceType: "Sunday Service | Mid-week Service | Power Night | Special Service",
                    totalDurationSeconds: totalDuration,
                    sermonStartSeconds: 2700,
                    sermonEndSeconds: 5400,
                    introStartSeconds: 2520,
                    introEndSeconds: 2700,
                    detectedPreacherName: "Pastor Reuben Adeleye",
                    preacherVisualOrIntroEvidence: "Brief factual evidence from timeline",
                    contributorWindows: [
                      {
                        role: "Service Host | Worship Lead | Opening / Closing Prayer | Announcements | Special Ministration",
                        startSeconds: 600,
                        endSeconds: 900,
                        textSnippet: "Exact name/role clue",
                      },
                    ],
                    rationale: "One concise sentence explaining how the sermon boundaries were identified.",
                  },
                  null,
                  2,
                ),
              ].join("\n"),
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!synthResponse.ok) {
    const body = await synthResponse.text().catch(() => "");
    throw new Error(`Gemini timeline synthesis failed (${synthResponse.status}): ${body.slice(0, 300)}`);
  }

  const synthPayload = (await synthResponse.json()) as GeminiApiResponse;
  const synthText =
    synthPayload.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  const raw = parseJsonObjectFromText<GeminiYouTubeSegmentationRaw>(synthText);

  const fallbackServiceType = classifyServiceType(options.video.title, options.video.publishedAt);
  const segmentation = validateSegmentationBounds(raw, totalDuration, fallbackServiceType);

  return {
    segmentation,
    detectedDurationSeconds: totalDuration,
    detectedPreacherName: raw.detectedPreacherName?.trim() || undefined,
    preacherEvidence: raw.preacherVisualOrIntroEvidence?.trim() || undefined,
  };
}

interface GeminiYouTubeTranscriptRaw {
  segments?: Array<{
    startSeconds?: number;
    endSeconds?: number;
    text?: string;
  }>;
}

/**
 * Transcribes ONLY the isolated intro + sermon window directly from the YouTube URL
 * in 12-minute videoMetadata slices via Gemini 3.5 Flash (zero yt-dlp, zero cookies).
 */
export async function transcribeYouTubeRangeWithGemini(options: {
  youtubeUrl: string;
  rangeStartSeconds: number;
  rangeEndSeconds: number;
  speakerNames: string[];
  apiKey: string;
  model?: string;
  chunkDurationSeconds?: number;
  fetchImpl?: typeof fetch;
}): Promise<TimedCue[]> {
  const model =
    options.model || process.env.GEMINI_YOUTUBE_MODEL?.trim() || DEFAULT_GEMINI_YOUTUBE_MODEL;
  const chunkSize = options.chunkDurationSeconds ?? 360; // 6-minute slices ensure complete, non-truncated verbatim output.
  const overlap = 5;
  const vocabHint = buildWhisperPrompt(options.speakerNames);

  const safeStart = Math.max(0, Math.floor(options.rangeStartSeconds));
  const safeEnd = Math.max(safeStart + 60, Math.ceil(options.rangeEndSeconds));

  const transcriptSchema = {
    type: "OBJECT",
    properties: {
      segments: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            startSeconds: { type: "NUMBER" },
            endSeconds: { type: "NUMBER" },
            text: { type: "STRING" },
          },
          required: ["startSeconds", "endSeconds", "text"],
        },
      },
    },
    required: ["segments"],
  };

  const chunkOutputs: Array<{ chunkStart: number; cues: TimedCue[] }> = [];
  let cursor = safeStart;
  let index = 0;

  while (cursor < safeEnd) {
    const chunkStart = index === 0 ? cursor : Math.max(safeStart, cursor - overlap);
    const chunkEnd = Math.min(safeEnd, cursor + chunkSize);
    const chunkDuration = Math.max(1, chunkEnd - chunkStart);

    const prompt = [
      "Transcribe ALL spoken words in this church sermon video segment VERBATIM in English.",
      `Context & proper nouns to spell accurately: ${vocabHint}`,
      `This video slice is ${chunkDuration} seconds long (from 0s to ${chunkDuration}s relative to the slice start).`,
      "Do NOT summarize, paraphrase, or omit sentences. Ignore purely instrumental music; keep introductions, scripture readings, prayers, and preaching verbatim.",
      "Group spoken sentences into clean ~25-45 second segments with startSeconds and endSeconds relative to this slice (0 to slice length).",
    ].join("\n");

    let parsed: GeminiYouTubeTranscriptRaw;
    try {
      parsed = await callGeminiWithYouTubePart<GeminiYouTubeTranscriptRaw>({
        apiKey: options.apiKey,
        model,
        youtubeUrl: options.youtubeUrl,
        prompt,
        startOffsetSeconds: chunkStart,
        endOffsetSeconds: chunkEnd,
        fps: 0.01,
        mediaResolution: "MEDIA_RESOLUTION_LOW",
        ...(model.includes("lite") ? {} : { thinkingBudget: 0 }),
        temperature: 0,
        responseSchema: transcriptSchema,
        maxOutputTokens: 8192,
        fetchImpl: options.fetchImpl,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      // A 400 / empty-media error after we already transcribed earlier chunks usually means
      // chunkStart/chunkEnd ran past the true end of the YouTube recording.
      if (
        index > 0 &&
        (msg.includes("(400)") ||
          msg.includes("INVALID_ARGUMENT") ||
          msg.includes("empty, corrupted, or malformed"))
      ) {
        console.warn(
          `  Stopped YouTube transcription cleanly at ${chunkStart}s (reached end of video media).`,
        );
        break;
      }
      throw error;
    }

    const cues: TimedCue[] = (parsed.segments ?? [])
      .map((seg) => ({
        startSeconds: Math.max(0, Math.min(chunkDuration, Number(seg.startSeconds ?? 0))),
        endSeconds: Math.max(
          0,
          Math.min(
            chunkDuration,
            Number(seg.endSeconds ?? Number(seg.startSeconds ?? 0) + 20),
          ),
        ),
        text: (seg.text ?? "").trim(),
      }))
      .filter((cue) => cue.text.length > 0);

    chunkOutputs.push({ chunkStart, cues });

    if (chunkEnd >= safeEnd) break;
    cursor += chunkSize;
    index += 1;
  }

  return stitchChunkCues(chunkOutputs);
}
