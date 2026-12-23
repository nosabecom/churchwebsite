const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

const YOUTUBE_SHORT_HOSTS = new Set(["youtu.be", "www.youtu.be"]);
const YOUTUBE_STANDARD_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);
const YOUTUBE_PATH_PREFIXES = new Set(["embed", "shorts", "live", "v"]);
// Playlist and channel embed paths that happen to be 11 characters long.
const YOUTUBE_RESERVED_IDS = new Set(["videoseries", "live_stream"]);

export interface YouTubeEmbedOptions {
  startSeconds?: number;
}

function normalizeVideoId(candidate: string | null | undefined): string | undefined {
  if (!candidate) return undefined;
  const trimmed = candidate.trim();
  return YOUTUBE_VIDEO_ID_PATTERN.test(trimmed) &&
    !YOUTUBE_RESERVED_IDS.has(trimmed.toLowerCase())
    ? trimmed
    : undefined;
}

/**
 * Safely parses and validates a public YouTube video ID or URL stored in Sanity.
 * Returns the 11-character video ID, or undefined for invalid or non-YouTube input.
 */
export function extractYouTubeVideoId(
  input: string | null | undefined,
): string | undefined {
  if (typeof input !== "string") return undefined;
  const trimmed = input.trim();
  if (!trimmed) return undefined;

  const bareId = normalizeVideoId(trimmed);
  if (bareId) return bareId;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.username ||
    parsed.password
  ) {
    return undefined;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter(Boolean);

  if (YOUTUBE_SHORT_HOSTS.has(host)) {
    return segments.length === 1 ? normalizeVideoId(segments[0]) : undefined;
  }

  if (!YOUTUBE_STANDARD_HOSTS.has(host)) {
    return undefined;
  }

  if (segments.length === 1 && segments[0] === "watch") {
    return normalizeVideoId(parsed.searchParams.get("v"));
  }

  if (segments.length === 2 && YOUTUBE_PATH_PREFIXES.has(segments[0])) {
    return normalizeVideoId(segments[1]);
  }

  return undefined;
}

/**
 * Builds a privacy-enhanced YouTube embed URL from a public video ID or URL.
 */
export function getYouTubeEmbedUrl(
  input: string | null | undefined,
  options: YouTubeEmbedOptions = {},
): string | undefined {
  const videoId = extractYouTubeVideoId(input);
  if (!videoId) return undefined;

  const url = new URL(`https://www.youtube-nocookie.com/embed/${videoId}`);
  const startSeconds = options.startSeconds;
  if (typeof startSeconds === "number" && Number.isFinite(startSeconds)) {
    const wholeSeconds = Math.floor(startSeconds);
    if (wholeSeconds > 0) {
      url.searchParams.set("start", String(wholeSeconds));
    }
  }

  return url.toString();
}

/**
 * Builds a canonical public YouTube watch URL from a video ID or URL.
 */
export function getYouTubeWatchUrl(
  input: string | null | undefined,
): string | undefined {
  const videoId = extractYouTubeVideoId(input);
  return videoId ? `https://www.youtube.com/watch?v=${videoId}` : undefined;
}
