import type { ServiceType } from "../types.js";

export const PIPELINE_VERSION = "0.1.0";
export const DEFAULT_CHANNEL_ID = "UCSvlSXrjnM1qrsmel8StUWQ";

const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

export function extractYoutubeId(input: string): string {
  const trimmed = input.trim();
  if (YOUTUBE_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid YouTube video ID or URL: ${input}`);
  }

  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  if (host === "youtu.be") {
    const id = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    if (YOUTUBE_ID_REGEX.test(id)) return id;
  }

  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
    const vParam = parsed.searchParams.get("v") ?? "";
    if (YOUTUBE_ID_REGEX.test(vParam)) return vParam;

    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length >= 2 && ["live", "embed", "shorts", "v"].includes(segments[0])) {
      const id = segments[1] ?? "";
      if (YOUTUBE_ID_REGEX.test(id)) return id;
    }
  }

  throw new Error(`Could not extract a valid 11-character YouTube ID from: ${input}`);
}

/** YouTube channel IDs go into request URLs, so anything outside their alphabet is rejected. */
export function assertChannelId(channelId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(channelId)) {
    throw new Error("Invalid YouTube channel ID.");
  }
  return channelId;
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  apos: "'",
  nbsp: " ",
};

/** Decodes in a single pass, so "&amp;lt;" becomes "&lt;" and is never decoded twice. */
export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, name: string) => HTML_ENTITIES[name]);
}

export function formatSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function slugifyTitle(input: string, maxLength = 80): string {
  const normalized = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");

  const truncated = normalized.slice(0, maxLength).replace(/-+$/g, "");
  return truncated || "sermon-message";
}

export function normalizeForMatching(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[^a-z0-9\s']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const GENERIC_SPEAKER_WORDS = new Set(
  (
    "a an the our my your n not no none null unknown unidentified unnamed unspecified mentioned provided " +
    "guest visiting speaker preacher teacher host pastor pastors pst minister ministers reverend rev " +
    "evangelist deacon deaconess elder brother sister daddy mummy mommy dad mum mom papa mama sir ma " +
    "man woman of god senior assistant resident"
  ).split(" "),
);

/** True for labels that never identify a person ("unknown", "N/A", "our pastor", "guest speaker"). */
export function isGenericSpeakerLabel(label: string): boolean {
  return normalizeForMatching(label)
    .split(" ")
    .every((word) => !word || GENERIC_SPEAKER_WORDS.has(word));
}

/** Flattens untrusted text to one line and defuses GitHub Actions `::workflow commands::`. */
export function sanitizeLogText(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/:(?=:)/g, ":\u200b")
    .replaceAll("##[", "## [")
    .trim();
}

export function classifyServiceType(title: string, isoDate?: string): ServiceType {
  const lower = title.toLowerCase();

  if (/\bpower\s*night\b|\bvigil\b|\bnight\s+of\b/.test(lower)) {
    return "Power Night";
  }
  if (
    /\bmid[- ]?week\b|\bbible\s+study\b|\bdigging\s+deep\b|\bfaith\s+clinic\b|\bwednesday\b/.test(
      lower,
    )
  ) {
    return "Mid-week Service";
  }
  if (
    /\bconference\b|\bconvention\b|\banniversary\b|\bchristmas\b|\beaster\b|\bgood\s+friday\b|\bcrossover\b|\bwoman\s+excel\b|\byouth\s+night\b|\bspecial\b|\bretreat\b/.test(
      lower,
    )
  ) {
    return "Special Service";
  }
  if (/\bsunday\b|\bthanksgiving\b|\bcommunion\b|\bfirst\s+fruit\b/.test(lower)) {
    return "Sunday Service";
  }

  if (isoDate && /^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    const dayOfWeek = new Date(`${isoDate}T12:00:00Z`).getUTCDay();
    if (dayOfWeek === 0) return "Sunday Service";
    if (dayOfWeek === 3) return "Mid-week Service";
    if (dayOfWeek === 5) return "Power Night";
  }

  return "Special Service";
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
