import type { LlmProvider } from "../llm/provider.js";
import type {
  ContributorRole,
  ContributorWindow,
  ServiceSegmentation,
  ServiceType,
  TimedCue,
  YouTubeVideoCandidate,
} from "../types.js";
import { clamp, classifyServiceType, formatSeconds } from "../utils/format.js";

const VALID_SERVICE_TYPES = new Set<ServiceType>([
  "Sunday Service",
  "Mid-week Service",
  "Power Night",
  "Special Service",
]);

const VALID_CONTRIBUTOR_ROLES = new Set<ContributorRole>([
  "Preacher",
  "Co-Preacher",
  "Worship Lead",
  "Service Host",
  "Opening / Closing Prayer",
  "Announcements",
  "Media / Production",
  "Special Ministration",
]);

export interface MinuteBucket {
  startSeconds: number;
  endSeconds: number;
  wordCount: number;
  text: string;
}

export function buildMinuteBuckets(cues: TimedCue[], bucketSeconds = 60): MinuteBucket[] {
  if (cues.length === 0) return [];

  const buckets = new Map<number, { parts: string[]; endSeconds: number }>();
  for (const cue of cues) {
    const index = Math.max(0, Math.floor(cue.startSeconds / bucketSeconds));
    const entry = buckets.get(index) ?? { parts: [], endSeconds: (index + 1) * bucketSeconds };
    entry.parts.push(cue.text.trim());
    entry.endSeconds = Math.max(entry.endSeconds, Math.ceil(cue.endSeconds));
    buckets.set(index, entry);
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, entry]) => {
      const fullText = entry.parts.join(" ").replace(/\s+/g, " ").trim();
      const words = fullText ? fullText.split(" ") : [];
      return {
        startSeconds: index * bucketSeconds,
        endSeconds: entry.endSeconds,
        wordCount: words.length,
        text: words.slice(0, 55).join(" "),
      };
    });
}

interface RawSegmentationResponse {
  serviceType?: string;
  sermonStartSeconds?: number;
  sermonEndSeconds?: number;
  introStartSeconds?: number;
  introEndSeconds?: number;
  contributorWindows?: Array<{
    role?: string;
    startSeconds?: number;
    endSeconds?: number;
    textSnippet?: string;
  }>;
  rationale?: string;
}

export function validateSegmentationBounds(
  raw: RawSegmentationResponse,
  videoDurationSeconds: number,
  fallbackServiceType: ServiceType,
): ServiceSegmentation {
  const maxDuration = Math.max(60, Math.floor(videoDurationSeconds || 3600));
  let sermonStart = Number.isFinite(raw.sermonStartSeconds)
    ? clamp(Math.floor(raw.sermonStartSeconds as number), 0, Math.max(0, maxDuration - 120))
    : 0;
  let sermonEnd = Number.isFinite(raw.sermonEndSeconds)
    ? clamp(Math.floor(raw.sermonEndSeconds as number), sermonStart + 60, maxDuration)
    : maxDuration;

  // Guard against degenerate tiny slices on long livestreams.
  if (maxDuration >= 1800 && sermonEnd - sermonStart < 300) {
    sermonStart = Math.floor(maxDuration * 0.35);
    sermonEnd = Math.floor(maxDuration * 0.92);
  }

  const introEnd = Number.isFinite(raw.introEndSeconds)
    ? clamp(Math.floor(raw.introEndSeconds as number), 0, sermonStart)
    : sermonStart;
  const introStart = Number.isFinite(raw.introStartSeconds)
    ? clamp(Math.floor(raw.introStartSeconds as number), 0, introEnd)
    : Math.max(0, sermonStart - 180);

  const serviceType: ServiceType =
    raw.serviceType && VALID_SERVICE_TYPES.has(raw.serviceType as ServiceType)
      ? (raw.serviceType as ServiceType)
      : fallbackServiceType;

  const contributorWindows: ContributorWindow[] = (raw.contributorWindows ?? [])
    .filter((item): item is Required<Pick<typeof item, "role" | "startSeconds">> & typeof item =>
      Boolean(
        item.role &&
          VALID_CONTRIBUTOR_ROLES.has(item.role as ContributorRole) &&
          Number.isFinite(item.startSeconds),
      ),
    )
    .map((item) => {
      const start = clamp(Math.floor(item.startSeconds), 0, maxDuration);
      const end = Number.isFinite(item.endSeconds)
        ? clamp(Math.floor(item.endSeconds as number), start + 15, maxDuration)
        : Math.min(maxDuration, start + 120);
      return {
        role: item.role as ContributorRole,
        startSeconds: start,
        endSeconds: end,
        textSnippet: (item.textSnippet ?? "").trim().slice(0, 260),
      };
    })
    .slice(0, 12);

  return {
    serviceType,
    sermonStartSeconds: sermonStart,
    sermonEndSeconds: sermonEnd,
    introStartSeconds: introStart,
    introEndSeconds: introEnd,
    contributorWindows,
    rationale: (raw.rationale ?? "").trim() || "Isolated main sermon block from service timeline.",
  };
}

const BOUNDARY_TOLERANCE_SECONDS = 2;

/**
 * Splits transcript cues into the pre-sermon introduction and the sermon itself. The two sets never
 * share a cue, so sermon content cannot count as a host introduction (or the other way around).
 */
export function selectServiceCues(
  cues: readonly TimedCue[],
  segmentation: ServiceSegmentation,
): { introCues: TimedCue[]; sermonCues: TimedCue[] } {
  const { sermonStartSeconds, sermonEndSeconds, introStartSeconds, introEndSeconds } = segmentation;
  const isBeforeSermon = (cue: TimedCue) =>
    cue.startSeconds < sermonStartSeconds &&
    cue.endSeconds <= sermonStartSeconds + BOUNDARY_TOLERANCE_SECONDS;

  return {
    introCues: cues.filter(
      (cue) =>
        isBeforeSermon(cue) &&
        cue.endSeconds >= introStartSeconds &&
        cue.startSeconds <= introEndSeconds,
    ),
    sermonCues: cues.filter(
      (cue) =>
        !isBeforeSermon(cue) &&
        cue.endSeconds >= sermonStartSeconds &&
        cue.startSeconds <= sermonEndSeconds,
    ),
  };
}

export async function segmentChurchLivestream(options: {
  video: YouTubeVideoCandidate;
  cues: TimedCue[];
  llm: LlmProvider;
}): Promise<ServiceSegmentation> {
  const { video, cues, llm } = options;
  const fallbackServiceType = classifyServiceType(video.title, video.publishedAt);
  const effectiveDuration =
    video.durationSeconds || Math.ceil(cues.at(-1)?.endSeconds ?? 3600);

  if (cues.length === 0) {
    return validateSegmentationBounds(
      {
        serviceType: fallbackServiceType,
        sermonStartSeconds: 0,
        sermonEndSeconds: effectiveDuration,
        rationale: "No timeline cues available; defaulted to full recording.",
      },
      effectiveDuration,
      fallbackServiceType,
    );
  }

  const buckets = buildMinuteBuckets(cues, 60);
  const timelineText = buckets
    .map(
      (bucket) =>
        `[${formatSeconds(bucket.startSeconds)} | ${bucket.startSeconds}s | ${bucket.wordCount}w] ${bucket.text}`,
    )
    .join("\n");

  const systemPrompt = [
    "You are an expert audio producer for RCCG Cornerstone Assembly Saskatoon.",
    "You analyze full church service livestream timelines (1.5 to 2.5+ hours) containing opening prayer, praise & worship, choir ministration, announcements, offering, preacher introduction, the main sermon/message, altar call, and benediction.",
    "Your job is to locate the exact main sermon window (sermonStartSeconds to sermonEndSeconds), the 2–3 minute preacher introduction window right before the sermon (introStartSeconds to introEndSeconds), and key contributor moments (Worship Lead, Service Host, Opening / Closing Prayer, Announcements, Co-Preacher, Special Ministration).",
    "Skip praise/worship singing, choir songs, announcements, and offering when setting sermonStartSeconds.",
    "Return ONLY valid JSON matching the requested schema.",
  ].join(" ");

  const userPrompt = [
    `Video title: ${video.title}`,
    `Service date: ${video.publishedAt}`,
    `Total duration seconds: ${effectiveDuration} (${formatSeconds(effectiveDuration)})`,
    `Video description:\n${video.description.slice(0, 1200) || "(none)"}`,
    "",
    "Minute-by-minute transcript timeline:",
    timelineText,
    "",
    "Return JSON with exactly these fields:",
    JSON.stringify(
      {
        serviceType: "Sunday Service | Mid-week Service | Power Night | Special Service",
        sermonStartSeconds: 2400,
        sermonEndSeconds: 5100,
        introStartSeconds: 2220,
        introEndSeconds: 2400,
        contributorWindows: [
          {
            role: "Service Host | Worship Lead | Opening / Closing Prayer | Announcements | Co-Preacher | Special Ministration",
            startSeconds: 600,
            endSeconds: 780,
            textSnippet: "Short verbatim clue naming or introducing the contributor if present",
          },
        ],
        rationale: "One concise sentence explaining how the sermon boundaries were identified.",
      },
      null,
      2,
    ),
  ].join("\n");

  const raw = await llm.generateJson<RawSegmentationResponse>({
    systemPrompt,
    userPrompt,
    temperature: 0.1,
  });

  return validateSegmentationBounds(raw, effectiveDuration, fallbackServiceType);
}
