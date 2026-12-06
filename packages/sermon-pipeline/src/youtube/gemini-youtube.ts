import { buildWhisperPrompt, DEFAULT_GEMINI_AUDIO_MODEL, stitchChunkCues } from "../asr/provider.js";
import { parseJsonObjectFromText } from "../llm/provider.js";
import { validateSegmentationBounds } from "../segmentation/sermon-slicer.js";
import type {
  DirectoryPerson,
  ServiceSegmentation,
  TimedCue,
  YouTubeVideoCandidate,
} from "../types.js";
import { classifyServiceType } from "../utils/format.js";

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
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
  fetchImpl?: typeof fetch;
}): Promise<T> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(options.model)}:generateContent?key=${encodeURIComponent(options.apiKey)}`;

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
      mimeType: "video/mp4",
      fileUri: options.youtubeUrl,
    },
    ...(Object.keys(videoMetadata).length > 0 ? { videoMetadata } : {}),
  };

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [filePart, { text: options.prompt }],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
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
 * Analyzes a public YouTube livestream directly inside Gemini (zero yt-dlp required)
 * using low FPS (0.05 = 1 frame / 20s) to locate the sermon window, preacher intro,
 * on-screen lower-thirds/speaker identity, and contributor moments.
 */
export async function segmentYouTubeVideoWithGemini(options: {
  video: YouTubeVideoCandidate;
  people: readonly DirectoryPerson[];
  apiKey: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): Promise<GeminiYouTubeSegmentationResult> {
  const model =
    options.model || process.env.GEMINI_AUDIO_MODEL || process.env.GEMINI_FAST_MODEL || DEFAULT_GEMINI_AUDIO_MODEL;
  const directorySummary = options.people
    .map((p) => {
      const aliases = [...new Set([...p.aliases, ...p.learnedAliases])];
      const cues = p.speakingCues.slice(0, 3).join("; ");
      return `- ${p.displayName} (${p.role || "Minister"}${aliases.length ? `; aliases: ${aliases.join(", ")}` : ""}${cues ? `; cues: ${cues}` : ""})`;
    })
    .join("\n");

  const prompt = [
    "You are analyzing a full church service livestream from RCCG Cornerstone Assembly Saskatoon on YouTube.",
    `Video title: ${options.video.title}`,
    `Service date: ${options.video.publishedAt}`,
    `Known Cornerstone People & Speakers directory:\n${directorySummary || "(empty)"}`,
    "",
    "Listen to the service audio and check on-screen banners/slides/pulpit transitions to identify:",
    "1. Total approximate video length in seconds (totalDurationSeconds).",
    "2. The exact start and end of the MAIN SERMON / WORD MINISTRATION in seconds (sermonStartSeconds, sermonEndSeconds), skipping opening prayer, praise & worship songs, choir ministrations, announcements, and offering.",
    "3. The 2-3 minute introduction right before the sermon (introStartSeconds, introEndSeconds).",
    "4. Who preached the main sermon (detectedPreacherName — match a known directory name if clearly identified by spoken intro, self-intro, or on-screen title; or give the exact spoken guest name; or null if genuinely unstated).",
    "5. Any clearly named service contributors (Worship Lead, Service Host, Opening / Closing Prayer, Announcements, Special Ministration) with their timestamp and spoken/on-screen clue.",
    "",
    "Return ONLY valid JSON matching:",
    JSON.stringify(
      {
        serviceType: "Sunday Service | Mid-week Service | Power Night | Special Service",
        totalDurationSeconds: 6600,
        sermonStartSeconds: 2700,
        sermonEndSeconds: 5400,
        introStartSeconds: 2520,
        introEndSeconds: 2700,
        detectedPreacherName: "Pastor Reuben Adeleye",
        preacherVisualOrIntroEvidence: "Host introduced Pastor Reuben at 44:10 and lower-third banner confirmed it.",
        contributorWindows: [
          {
            role: "Service Host | Worship Lead | Opening / Closing Prayer | Announcements | Special Ministration",
            startSeconds: 600,
            endSeconds: 900,
            textSnippet: "Exact spoken or on-screen name clue",
          },
        ],
        rationale: "One concise sentence explaining how the sermon boundaries were identified.",
      },
      null,
      2,
    ),
  ].join("\n");

  const raw = await callGeminiWithYouTubePart<GeminiYouTubeSegmentationRaw>({
    apiKey: options.apiKey,
    model,
    youtubeUrl: options.video.url,
    prompt,
    fps: 0.05,
    fetchImpl: options.fetchImpl,
  });

  const effectiveDuration =
    options.video.durationSeconds ||
    (Number.isFinite(raw.totalDurationSeconds) && (raw.totalDurationSeconds ?? 0) > 60
      ? Math.floor(raw.totalDurationSeconds!)
      : Math.max(3600, Math.floor((raw.sermonEndSeconds ?? 5400) + 300)));

  const fallbackServiceType = classifyServiceType(options.video.title, options.video.publishedAt);
  const segmentation = validateSegmentationBounds(raw, effectiveDuration, fallbackServiceType);

  return {
    segmentation,
    detectedDurationSeconds: effectiveDuration,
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
 * in 15-minute videoMetadata slices via Gemini (zero yt-dlp, zero cookies, zero audio downloads).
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
    options.model || process.env.GEMINI_AUDIO_MODEL || DEFAULT_GEMINI_AUDIO_MODEL;
  const chunkSize = options.chunkDurationSeconds ?? 900;
  const overlap = 5;
  const vocabHint = buildWhisperPrompt(options.speakerNames);

  const safeStart = Math.max(0, Math.floor(options.rangeStartSeconds));
  const safeEnd = Math.max(safeStart + 60, Math.ceil(options.rangeEndSeconds));

  const chunkOutputs: Array<{ chunkStart: number; cues: TimedCue[] }> = [];
  let cursor = safeStart;
  let index = 0;

  while (cursor < safeEnd) {
    const chunkStart = index === 0 ? cursor : Math.max(safeStart, cursor - overlap);
    const chunkEnd = Math.min(safeEnd, cursor + chunkSize);
    const chunkDuration = Math.max(1, chunkEnd - chunkStart);

    const prompt = [
      "Transcribe ALL spoken words in this church service video segment VERBATIM in English.",
      `Context & proper nouns to spell accurately: ${vocabHint}`,
      `This video slice is ${chunkDuration} seconds long (from 0s to ${chunkDuration}s relative to the slice start).`,
      "Do NOT summarize, paraphrase, or omit sentences. Ignore purely instrumental music; keep introductions, scripture readings, prayers, and preaching verbatim.",
      "Group spoken sentences into clean ~25-45 second segments with startSeconds and endSeconds relative to this slice (0 to slice length).",
      'Return ONLY valid JSON: {"segments": [{"startSeconds": 0, "endSeconds": 35, "text": "..."}]}',
    ].join("\n");

    const parsed = await callGeminiWithYouTubePart<GeminiYouTubeTranscriptRaw>({
      apiKey: options.apiKey,
      model,
      youtubeUrl: options.youtubeUrl,
      prompt,
      startOffsetSeconds: chunkStart,
      endOffsetSeconds: chunkEnd,
      fps: 0.05,
      fetchImpl: options.fetchImpl,
    });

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
