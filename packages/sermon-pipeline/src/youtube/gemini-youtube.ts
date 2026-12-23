import { buildWhisperPrompt, stitchChunkCues } from "../asr/provider.js";
import { parseJsonObjectFromText } from "../llm/provider.js";
import { validateSegmentationBounds } from "../segmentation/sermon-slicer.js";
import type {
  DirectoryPerson,
  ServiceSegmentation,
  TimedCue,
  VisualSpeakerMatch,
  VisualSpeakerVerdict,
  YouTubeVideoCandidate,
} from "../types.js";
import { classifyServiceType, formatSeconds, sanitizeLogText } from "../utils/format.js";
import { fetchWithRetry } from "../utils/http.js";
import { MIN_SERVICE_DURATION_SECONDS } from "./discovery.js";

/**
 * Gemini 3.5 Flash supports native public YouTube URLs via fileData.fileUri + videoMetadata
 * without requiring yt-dlp or YouTube cookies on CI runners.
 */
export const DEFAULT_GEMINI_YOUTUBE_MODEL = "gemini-3.5-flash";
export const DEFAULT_GEMINI_YOUTUBE_SCAN_MODEL = "gemini-3.5-flash-lite";

const GEMINI_VIDEO_TIMEOUT_MS = 240_000;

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
  /** Metadata duration when known, else the last moment the scan really observed (0 if none). */
  detectedDurationSeconds: number;
  /** Set when an unknown-length video proved too short, so boundary synthesis was skipped. */
  belowMinDuration?: boolean;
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
  retryDelayMs?: number;
}): Promise<T> {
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

  const response = await fetchWithRetry(endpoint, {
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
  }, {
    fetchImpl: options.fetchImpl,
    timeoutMs: GEMINI_VIDEO_TIMEOUT_MS,
    baseDelayMs: options.retryDelayMs,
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
  /** Unknown-length videos measured below this skip synthesis; pass 0 to always synthesize. */
  minDurationSeconds?: number;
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
  let consecutiveEmptyWindows = 0;

  for (let start = 0; start < maxScanDuration; start += windowSize) {
    const end = Math.min(maxScanDuration, start + windowSize);
    if (end - start < 30) break;

    const scanPrompt = [
      `You are scanning a ${end - start}-second slice (${formatSeconds(start)} to ${formatSeconds(end)}) of a church service livestream from RCCG Cornerstone Assembly Saskatoon.`,
      `Video title: ${options.video.title}`,
      `Known Cornerstone People & Speakers:\n${directorySummary || "(empty)"}`,
      "List the major service segments inside this slice (e.g., countdown_banner, sunday_school, opening_prayer, praise_worship, choir_ministration, announcements, offering, testimonies, sermon_intro, main_sermon, seminar_workshop, altar_call, benediction).",
      "Distinguish early Sunday School teaching (usually in the first hour before Praise & Worship / Offering / Announcements) as 'sunday_school', post-sermon health/marriage/Total Man workshops or Q&A panels as 'seminar_workshop', and the main Sunday/service preaching (typically after worship/announcements and matching the video title theme) as 'main_sermon'.",
      "For each segment, report startSeconds and endSeconds RELATIVE to this slice (0 to slice length), any explicitly introduced speaker/leader name (NEVER label someone as speakerName just because the preacher thanked or honored them in their opening remarks), and a brief 1-sentence summary (no unescaped quotes).",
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

    if (!knownDuration) {
      // Only a later window can prove the video ended: window 0 may report just a countdown banner.
      // One empty reply can be a model glitch mid-service, so it takes two in a row to stop.
      consecutiveEmptyWindows = sections.length === 0 ? consecutiveEmptyWindows + 1 : 0;
      const pastEnd = sections.length === 0 ? consecutiveEmptyWindows >= 2 : maxObservedEnd <= start + 30;
      if (start >= windowSize && pastEnd) break;
    }
  }

  const totalDuration = knownDuration || maxObservedEnd;
  const fallbackServiceType = classifyServiceType(options.video.title, options.video.publishedAt);

  if (!knownDuration && totalDuration < (options.minDurationSeconds ?? MIN_SERVICE_DURATION_SECONDS)) {
    return {
      segmentation: validateSegmentationBounds({}, totalDuration, fallbackServiceType),
      detectedDurationSeconds: totalDuration,
      belowMinDuration: true,
    };
  }

  // Synthesize exact sermon boundaries and speaker/contributor windows from the scanned timeline.
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(synthModel)}:generateContent`;
  const synthResponse = await fetchWithRetry(endpoint, {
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
                "CRITICAL FOR RCCG SERVICES: Sunday livestreams frequently include an earlier Sunday School teaching in the first hour (before Praise & Worship, Choir Ministration, Announcements, and Offering), and sometimes a post-sermon 'Total Man' health/marriage/conflict workshop or Q&A panel. NEVER choose Sunday School, worship/choir singing, children's recitals, or a post-sermon Total Man workshop when a Main Sermon exists—ALWAYS start sermonStartSeconds right when the preacher begins the Word (excluding pre-sermon worship songs) and end right at the sermon's closing prayer/altar call.",
                "SPEAKER GUARDRAIL: Guest and mid-week speakers routinely open by thanking Pastor Reuben Adeleye and Pastor Toyin Adeleye ('Daddy and Mummy'). Only populate detectedPreacherName if the speaker is explicitly introduced to preach or visually/self-identified—otherwise return null.",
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
  }, { fetchImpl: options.fetchImpl, timeoutMs: GEMINI_VIDEO_TIMEOUT_MS });

  if (!synthResponse.ok) {
    const body = await synthResponse.text().catch(() => "");
    throw new Error(`Gemini timeline synthesis failed (${synthResponse.status}): ${body.slice(0, 300)}`);
  }

  const synthPayload = (await synthResponse.json()) as GeminiApiResponse;
  const synthText =
    synthPayload.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  const raw = parseJsonObjectFromText<GeminiYouTubeSegmentationRaw>(synthText);

  const segmentation = validateSegmentationBounds(raw, totalDuration, fallbackServiceType);

  return {
    segmentation,
    detectedDurationSeconds: totalDuration,
    detectedPreacherName: raw.detectedPreacherName?.trim() || undefined,
    preacherEvidence: raw.preacherVisualOrIntroEvidence?.trim() || undefined,
  };
}

interface GeminiVisualVerifyRaw {
  matchedPersonId?: string | null;
  matchedDisplayName?: string | null;
  verdict?: string;
  confidence?: number;
  visualEvidence?: string;
}

/**
 * Visually verifies the primary preacher against reference portraits stored in Sanity's
 * People & Speakers directory (`person.photo`). Sends up to 12 small (384px) portrait
 * images alongside a short 90-second slice firmly inside the main sermon so Gemini can
 * directly compare faces even when yt-dlp audio is unavailable on CI runners.
 */
export async function verifyPreacherVisuallyWithGemini(options: {
  youtubeUrl: string;
  sermonStartSeconds: number;
  sermonEndSeconds: number;
  people: readonly DirectoryPerson[];
  /** Without a key this optional check is skipped. */
  apiKey: string | undefined;
  model?: string;
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
}): Promise<VisualSpeakerMatch | undefined> {
  const { apiKey } = options;
  if (!apiKey) return undefined;
  const retryOptions = { fetchImpl: options.fetchImpl, baseDelayMs: options.retryDelayMs };
  const candidates = [...options.people]
    .filter((p) => Boolean(p.photoUrl))
    .sort(
      (a, b) =>
        Number(b.ministryRoles.includes("preacher")) - Number(a.ministryRoles.includes("preacher")) ||
        Number(a.isGuest) - Number(b.isGuest),
    )
    .slice(0, 12);

  if (candidates.length === 0) return undefined;
  console.log("  Verifying pulpit speaker visually against Sanity People reference portraits...");

  const model =
    options.model ||
    process.env.GEMINI_YOUTUBE_MODEL?.trim() ||
    DEFAULT_GEMINI_YOUTUBE_MODEL;

  const loadedPortraits: Array<{ person: DirectoryPerson; mimeType: string; base64: string }> = [];
  for (const person of candidates) {
    try {
      const baseUrl = person.photoUrl!;
      if (new URL(baseUrl).hostname !== "cdn.sanity.io") throw new Error("not a Sanity CDN image");
      const sep = baseUrl.includes("?") ? "&" : "?";
      const thumbUrl = `${baseUrl}${sep}w=384&h=384&fit=crop&fm=jpg`;
      const imgRes = await fetchWithRetry(thumbUrl, {}, { ...retryOptions, timeoutMs: 20_000 });
      if (!imgRes.ok) throw new Error(`HTTP ${imgRes.status}`);
      const mimeType = imgRes.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
      const bytes = Buffer.from(await imgRes.arrayBuffer());
      if (bytes.length < 512) throw new Error("image is empty or truncated");
      loadedPortraits.push({ person, mimeType, base64: bytes.toString("base64") });
    } catch (error) {
      console.warn(`  Skipping reference portrait for ${person.displayName}: ${describeError(error)}`);
    }
  }

  if (loadedPortraits.length === 0) return undefined;

  const sermonLen = Math.max(120, options.sermonEndSeconds - options.sermonStartSeconds);
  const clipStart = options.sermonStartSeconds + Math.min(180, Math.max(30, Math.floor(sermonLen * 0.2)));
  const clipEnd = Math.min(options.sermonEndSeconds, clipStart + 90);
  if (clipEnd - clipStart < 15) return undefined;

  const parts: Array<Record<string, unknown>> = [];
  for (let i = 0; i < loadedPortraits.length; i += 1) {
    const item = loadedPortraits[i];
    parts.push({
      text: `Reference Portrait #${i + 1}: ${item.person.displayName} (personId: "${item.person._id}")`,
    });
    parts.push({
      inlineData: {
        mimeType: item.mimeType,
        data: item.base64,
      },
    });
  }

  parts.push({
    fileData: { fileUri: options.youtubeUrl },
    videoMetadata: {
      startOffset: `${Math.floor(clipStart)}s`,
      endOffset: `${Math.ceil(clipEnd)}s`,
      fps: 0.05,
    },
  });

  parts.push({
    text: [
      `Compare the person preaching at the pulpit in this 90-second sermon video slice (${formatSeconds(clipStart)} to ${formatSeconds(clipEnd)}) strictly against the ${loadedPortraits.length} Reference Portraits provided above.`,
      "BE VERY STRICT: Decide only by comparing individual facial features (face shape, eyes, nose, mouth, jawline, hairline, facial hair) with one specific reference portrait. Never infer identity from general resemblance, demographics, clothing, role, or who usually preaches. Only return verdict='MATCHED' with a personId when those features clearly match that portrait; when in doubt, return 'UNCLEAR'.",
      "Verdict options:",
      "- 'MATCHED': The preacher at the pulpit clearly matches one of the Reference Portraits above (set matchedPersonId to that exact personId).",
      "- 'OTHER_SPEAKER': A real single preacher/teacher is clearly visible at the pulpit/lectern, and they are DEFINITELY NOT any of the Reference Portraits above (set matchedPersonId to null and describe their appearance briefly).",
      "- 'NON_SERMON': The slice shows choir/worship singing, children's drama/panel, or an empty stage/slides rather than a sermon preacher (set matchedPersonId to null).",
      "- 'UNCLEAR': Camera only shows audience/slides or speaker is too blurry/obscured to verify (set matchedPersonId to null).",
      "Return valid JSON only.",
    ].join("\n"),
  });

  const schema = {
    type: "OBJECT",
    properties: {
      matchedPersonId: { type: "STRING", nullable: true },
      matchedDisplayName: { type: "STRING", nullable: true },
      verdict: {
        type: "STRING",
        enum: ["MATCHED", "OTHER_SPEAKER", "NON_SERMON", "UNCLEAR"],
      },
      confidence: { type: "NUMBER" },
      visualEvidence: { type: "STRING" },
    },
    required: ["verdict", "confidence", "visualEvidence"],
  };

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const response = await fetchWithRetry(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
          ...(model.includes("lite") ? {} : { thinkingConfig: { thinkingBudget: 0 } }),
          responseSchema: schema,
          maxOutputTokens: 1024,
        },
      }),
    }, { ...retryOptions, timeoutMs: GEMINI_VIDEO_TIMEOUT_MS });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status}: ${body.slice(0, 200)}`);
    }
    const payload = (await response.json()) as GeminiApiResponse;
    const rawText = payload.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    if (!rawText.trim()) throw new Error("empty response");

    const parsed = parseJsonObjectFromText<GeminiVisualVerifyRaw>(rawText);
    const checkedIds = loadedPortraits.map((p) => p.person._id);
    const allowedVerdicts = new Set<VisualSpeakerVerdict>([
      "MATCHED",
      "OTHER_SPEAKER",
      "NON_SERMON",
      "UNCLEAR",
    ]);
    let verdict: VisualSpeakerVerdict = allowedVerdicts.has(parsed.verdict as VisualSpeakerVerdict)
      ? (parsed.verdict as VisualSpeakerVerdict)
      : "UNCLEAR";
    const confidence = Math.max(0, Math.min(1, Number(parsed.confidence ?? 0)));

    let matchedPerson: DirectoryPerson | undefined;
    if (verdict === "MATCHED") {
      matchedPerson = parsed.matchedPersonId
        ? loadedPortraits.find((p) => p.person._id === parsed.matchedPersonId)?.person
        : undefined;
      if (!matchedPerson) {
        verdict = "UNCLEAR";
      }
    }

    return {
      matchedPersonId: matchedPerson?._id,
      matchedDisplayName: matchedPerson?.displayName,
      verdict,
      confidence: Number(confidence.toFixed(2)),
      visualEvidence: (parsed.visualEvidence ?? "").trim() || "Visual comparison completed.",
      checkedPersonIds: checkedIds,
    };
  } catch (error) {
    console.warn(`  Visual speaker verification failed: ${describeError(error)}`);
    return undefined;
  }
}

function describeError(error: unknown): string {
  return sanitizeLogText(error instanceof Error ? error.message : String(error));
}

/** A 400 that names the media range itself, as opposed to a bad key, schema, or private video. */
function isMediaRangeError(message: string): boolean {
  return (
    message.includes("(400)") &&
    /out[ -]of[ -]range|(?:start|end)[ _]?offset|exceeds?\b.*\bduration|(?:past|beyond)\b.*\bend\b|empty, corrupted, or malformed/i.test(
      message,
    )
  );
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
  /** Verified recording length, when known; an early stop is only trusted near this point. */
  knownDurationSeconds?: number;
  /** Receives a reviewer-visible message when the transcript had to be truncated. */
  warnings?: string[];
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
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
        retryDelayMs: options.retryDelayMs,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      // Only treat a failed later chunk as "ran past the end of the recording" when the error says
      // so and nothing we know about the length contradicts it. Anything else is a real failure.
      const nearKnownEnd =
        !options.knownDurationSeconds || chunkEnd >= options.knownDurationSeconds - 60;
      if (index > 0 && nearKnownEnd && isMediaRangeError(msg)) {
        const warning = `Transcript stops at ${formatSeconds(chunkStart)}: YouTube media ended before the detected sermon end (${formatSeconds(safeEnd)}). Verify the sermon end time.`;
        console.warn(`  ${warning}`);
        options.warnings?.push(warning);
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
