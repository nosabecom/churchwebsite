import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { TimedCue, YouTubeVideoCandidate } from "../types.js";
import { DEFAULT_CHANNEL_ID, extractYoutubeId } from "../utils/format.js";
import { fetchWithRetry } from "../utils/http.js";

const execFileAsync = promisify(execFile);
const YOUTUBE_FETCH_OPTIONS = { timeoutMs: 20_000, attempts: 3 };
const UNVERIFIED_MIN_AGE_MS = 6 * 60 * 60 * 1000;
export const MIN_SERVICE_DURATION_SECONDS = 900;

export interface RssEntry {
  youtubeId: string;
  title: string;
  publishedAt: string; // YYYY-MM-DD
  publishedTimestamp?: string; // Full ISO time; absent for backfill entries.
  url: string;
  isShort?: boolean;
}

export interface DiscoveryOptions {
  channelId?: string;
  maxResults?: number;
  minDurationSeconds?: number;
  cookiesFilePath?: string;
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
  runYtDlp?: (args: string[]) => Promise<string>;
}

async function runYtDlp(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("yt-dlp", args, { maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

const SASKATOON_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Regina",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Local Saskatoon calendar date (UTC-6 all year), so evening services keep their real date. */
export function toSaskatoonDate(value: string | number | Date): string {
  const parsed = new Date(value);
  return SASKATOON_DATE.format(Number.isNaN(parsed.getTime()) ? new Date() : parsed);
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'");
}

export function parseYouTubeRssFeed(xml: string): RssEntry[] {
  const entries: RssEntry[] = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;

  for (const match of xml.matchAll(entryRegex)) {
    const block = match[1] ?? "";
    const idMatch = block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/);
    const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
    const publishedMatch = block.match(/<published>([^<]+)<\/published>/);
    const linkTag = block.match(/<link\b[^>]*\brel="alternate"[^>]*>/)?.[0] ?? "";
    const href = linkTag.match(/\bhref="([^"]+)"/)?.[1] ?? "";

    const rawId = idMatch?.[1]?.trim();
    if (!rawId) continue;

    let youtubeId: string;
    try {
      youtubeId = extractYoutubeId(rawId);
    } catch {
      continue;
    }

    const publishedTimestamp = publishedMatch?.[1]?.trim();

    entries.push({
      youtubeId,
      title: decodeXmlEntities((titleMatch?.[1] ?? "").trim()),
      publishedAt: toSaskatoonDate(publishedTimestamp ?? ""),
      publishedTimestamp,
      url: `https://www.youtube.com/watch?v=${youtubeId}`,
      isShort: /\/shorts\//i.test(href),
    });
  }

  return entries;
}

export async function fetchChannelRssEntries(
  options: DiscoveryOptions = {},
): Promise<RssEntry[]> {
  const channelId = options.channelId || process.env.YOUTUBE_CHANNEL_ID || DEFAULT_CHANNEL_ID;
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;

  const response = await fetchWithRetry(
    feedUrl,
    { headers: { "user-agent": "churchwebsite-sermon-pipeline/0.1" } },
    { ...YOUTUBE_FETCH_OPTIONS, fetchImpl: options.fetchImpl, baseDelayMs: options.retryDelayMs },
  );
  if (!response.ok) {
    throw new Error(`Failed to fetch YouTube RSS feed (${response.status}): ${feedUrl}`);
  }

  const xml = await response.text();
  const allEntries = parseYouTubeRssFeed(xml);
  // Dropped before the limit so Shorts at the top of the feed never use up its slots.
  const entries = allEntries.filter((entry) => !entry.isShort);
  if (entries.length < allEntries.length) {
    console.log(`Filtered ${allEntries.length - entries.length} YouTube Short(s) out of the RSS feed.`);
  }
  return options.maxResults ? entries.slice(0, options.maxResults) : entries;
}

interface FlatPlaylistEntry {
  id?: string;
  title?: string;
  upload_date?: string;
  timestamp?: number;
  duration?: number;
}

/**
 * Lists videos across both the channel's /streams and /videos tabs using yt-dlp --flat-playlist
 * so full-channel backfills can reach past YouTube RSS's 15-video cap.
 */
export async function fetchChannelBackfillEntries(
  options: DiscoveryOptions = {},
): Promise<RssEntry[]> {
  const channelId = options.channelId || process.env.YOUTUBE_CHANNEL_ID || DEFAULT_CHANNEL_ID;
  const limit = options.maxResults ?? 25;
  const tabUrls = [
    `https://www.youtube.com/channel/${encodeURIComponent(channelId)}/streams`,
    `https://www.youtube.com/channel/${encodeURIComponent(channelId)}/videos`,
  ];

  const collected = new Map<string, RssEntry>();
  const execYtDlp = options.runYtDlp ?? runYtDlp;
  const tabErrors: string[] = [];

  for (const tabUrl of tabUrls) {
    const args = [
      "--flat-playlist",
      "--dump-json",
      "--extractor-args",
      "youtubetab:approximate_date", // Flat listings carry no dates at all without this.
      "--playlist-end",
      String(limit),
      "--no-warnings",
      ...(options.cookiesFilePath ? ["--cookies", options.cookiesFilePath] : []),
      tabUrl,
    ];

    try {
      const stdout = await execYtDlp(args);
      for (const line of stdout.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let row: FlatPlaylistEntry;
        try {
          row = JSON.parse(trimmed) as FlatPlaylistEntry;
        } catch {
          continue;
        }
        if (!row.id) continue;
        let youtubeId: string;
        try {
          youtubeId = extractYoutubeId(row.id);
        } catch {
          continue;
        }
        if (collected.has(youtubeId)) continue;
        if (typeof row.duration === "number" && row.duration > 0 && row.duration < (options.minDurationSeconds ?? 900)) {
          continue;
        }
        const title = (row.title || "").trim();
        collected.set(youtubeId, {
          youtubeId,
          title,
          publishedAt: resolveServiceDate(title, row.timestamp, row.upload_date) ?? "",
          url: `https://www.youtube.com/watch?v=${youtubeId}`,
        });
      }
    } catch (error) {
      const message = `Could not list tab ${tabUrl}: ${error instanceof Error ? error.message : String(error)}`;
      console.warn(message);
      tabErrors.push(message);
    }
  }

  if (tabErrors.length === tabUrls.length) {
    throw new Error(`YouTube channel backfill failed for every tab. ${tabErrors.join(" | ")}`);
  }

  return [...collected.values()]
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, limit);
}

/** True once a recording is old enough that its stream must have finished. */
function isSafelyOld(candidate: YouTubeVideoCandidate, nowMs: number): boolean {
  if (candidate.publishedAt > toSaskatoonDate(nowMs)) return false; // Scheduled for a future day.
  if (candidate.publishedTimestamp) {
    return nowMs - Date.parse(candidate.publishedTimestamp) >= UNVERIFIED_MIN_AGE_MS;
  }
  return candidate.publishedAt < toSaskatoonDate(nowMs);
}

export function isEligibleServiceVideo(
  candidate: YouTubeVideoCandidate,
  options: { minDurationSeconds?: number; allowUnverifiedMetadata?: boolean; nowMs?: number } = {},
): { eligible: boolean; unverified?: boolean; reason?: string } {
  const {
    minDurationSeconds = MIN_SERVICE_DURATION_SECONDS,
    allowUnverifiedMetadata = false,
    nowMs = Date.now(),
  } = options;
  if (candidate.isShort) {
    return { eligible: false, reason: "YouTube Short (/shorts/) is not a full service recording." };
  }
  if (candidate.liveStatus && ["is_live", "is_upcoming", "post_live"].includes(candidate.liveStatus)) {
    return { eligible: false, reason: `Video is not a completed recording (${candidate.liveStatus})` };
  }
  if (
    candidate.durationSeconds === 0 &&
    !candidate.liveStatus &&
    !allowUnverifiedMetadata &&
    !isSafelyOld(candidate, nowMs)
  ) {
    return {
      eligible: false,
      unverified: true,
      reason: "Could not verify that the stream has finished or how long it is",
    };
  }
  if (candidate.durationSeconds > 0 && candidate.durationSeconds < minDurationSeconds) {
    return {
      eligible: false,
      reason: `Video duration (${candidate.durationSeconds}s) is shorter than minimum (${minDurationSeconds}s)`,
    };
  }
  return { eligible: true };
}

/**
 * Second length check for recordings whose metadata hid their duration, using what Gemini really
 * found in the media. Returns why the video should be skipped, or undefined to keep processing.
 */
export function getShortClipSkipReason(options: {
  /** Length from YouTube metadata; 0 when unknown. */
  metadataDurationSeconds: number;
  /** True for explicitly requested or --force runs, which are never skipped. */
  bypass: boolean;
  measuredDurationSeconds?: number;
  transcript?: { endedEarly: boolean; cues: readonly TimedCue[] };
}): string | undefined {
  const { metadataDurationSeconds, bypass, measuredDurationSeconds, transcript } = options;
  if (bypass || metadataDurationSeconds > 0) return undefined;
  if (measuredDurationSeconds !== undefined && measuredDurationSeconds < MIN_SERVICE_DURATION_SECONDS) {
    return `measured duration ${measuredDurationSeconds}s is shorter than minimum (${MIN_SERVICE_DURATION_SECONDS}s).`;
  }
  if (
    transcript?.endedEarly &&
    (transcript.cues.at(-1)?.endSeconds ?? 0) < MIN_SERVICE_DURATION_SECONDS
  ) {
    return `media ended before minimum sermon duration (${MIN_SERVICE_DURATION_SECONDS}s).`;
  }
  return undefined;
}

interface YtDlpMetadata {
  id?: string;
  title?: string;
  description?: string;
  upload_date?: string;
  release_date?: string;
  release_timestamp?: number;
  timestamp?: number;
  duration?: number;
  live_status?: string;
  webpage_url?: string;
}

/** Service date from the title, else the exact timestamp in Saskatoon time, else yt-dlp's UTC day. */
function resolveServiceDate(
  title: string,
  timestampSeconds?: number,
  uploadDate?: string,
): string | undefined {
  const titleDate = parseDateFromTitle(title);
  if (titleDate) return titleDate;
  if (timestampSeconds) return toSaskatoonDate(timestampSeconds * 1000);
  return uploadDate?.match(/^\d{8}$/)
    ? `${uploadDate.slice(0, 4)}-${uploadDate.slice(4, 6)}-${uploadDate.slice(6, 8)}`
    : undefined;
}

const MONTHS: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};

export function parseDateFromTitle(title: string): string | undefined {
  const match = title.match(
    /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/i,
  );
  if (!match) return undefined;
  const month = MONTHS[match[1].toLowerCase()];
  const day = Number(match[2]);
  const year = Number(match[3]);
  const daysInMonth = new Date(Date.UTC(year, Number(month), 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return undefined;
  return `${year}-${month}-${String(day).padStart(2, "0")}`;
}

export function parseIso8601DurationSeconds(iso: string): number {
  const match = iso.trim().match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return 0;
  const hours = Number(match[1] ?? "0");
  const minutes = Number(match[2] ?? "0");
  const seconds = Number(match[3] ?? "0");
  return hours * 3600 + minutes * 60 + seconds;
}

function parseBroadcastDetails(html: string): { broadcast: string; startTimestamp?: string } {
  const broadcast = html.match(/"liveBroadcastDetails":\{([^}]*)\}/)?.[1] ?? "";
  return { broadcast, startTimestamp: broadcast.match(/"startTimestamp":"([^"]+)"/)?.[1] };
}

/**
 * Reads live/upcoming/finished state from the player data embedded in a public watch page.
 * Only an end time proves a stream finished; `isLiveContent` is also true while it is processing.
 */
export function parseLiveStatusFromHtml(html: string): string | undefined {
  const { broadcast, startTimestamp } = parseBroadcastDetails(html);
  if (/"endTimestamp":"[^"]+"/.test(broadcast)) return "was_live";
  if (/"isLiveNow":true/.test(broadcast || html)) return "is_live";

  if (/"isUpcoming":true/.test(html) || (startTimestamp && Date.parse(startTimestamp) > Date.now())) {
    return "is_upcoming";
  }
  return undefined;
}

export async function fetchPublicVideoMetadata(
  youtubeId: string,
  channelId?: string,
  fetchImpl: typeof fetch = fetch,
  discovered?: RssEntry,
): Promise<YouTubeVideoCandidate> {
  const url = `https://www.youtube.com/watch?v=${youtubeId}`;
  const retryOptions = { ...YOUTUBE_FETCH_OPTIONS, fetchImpl };
  let title = discovered?.title || "Untitled Church Service";
  let description = "";
  let publishedAt: string | undefined;
  let publishedTimestamp = discovered?.publishedTimestamp;
  let broadcastDate: string | undefined;
  let durationSeconds = 0;
  let liveStatus: string | undefined;

  // 1. Check channel RSS feed first (bot-proof, exact publishedAt & title).
  try {
    const rssEntries = await fetchChannelRssEntries({ channelId, fetchImpl });
    const matched = rssEntries.find((entry) => entry.youtubeId === youtubeId);
    if (matched) {
      title = matched.title || title;
      publishedAt = matched.publishedAt;
      publishedTimestamp = matched.publishedTimestamp;
    }
  } catch {
    // Non-fatal; try oEmbed next.
  }

  // 2. Public YouTube oEmbed endpoint (bot-proof, works for any public video).
  if (title === "Untitled Church Service") {
    try {
      const oembedRes = await fetchWithRetry(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
        {},
        retryOptions,
      );
      if (oembedRes.ok) {
        const oembed = (await oembedRes.json()) as { title?: string };
        if (oembed.title?.trim()) {
          title = oembed.title.trim();
        }
      }
    } catch {
      // Non-fatal.
    }
  }

  // 3. Best-effort lightweight watch page metadata parse (duration + broadcast/publish date).
  try {
    const pageRes = await fetchWithRetry(
      url,
      {
        headers: {
          "user-agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
          "accept-language": "en-US,en;q=0.9",
        },
      },
      retryOptions,
    );
    if (pageRes.ok) {
      const html = await pageRes.text();
      liveStatus = parseLiveStatusFromHtml(html);
      const { startTimestamp } = parseBroadcastDetails(html);
      if (startTimestamp && !Number.isNaN(Date.parse(startTimestamp))) {
        broadcastDate = toSaskatoonDate(startTimestamp);
        // RSS reports when a scheduled stream was created, which can be days before it airs.
        publishedTimestamp = startTimestamp;
      }
      const lengthMatch = html.match(/"lengthSeconds":"(\d+)"/);
      const metaDurMatch = html.match(/itemprop="duration"\s+content="(PT[^"]+)"/i);
      const approxMsMatch = html.match(/"approxDurationMs":"(\d+)"/);
      if (lengthMatch?.[1]) {
        durationSeconds = Math.max(0, Number(lengthMatch[1]));
      } else if (metaDurMatch?.[1]) {
        durationSeconds = parseIso8601DurationSeconds(metaDurMatch[1]);
      } else if (approxMsMatch?.[1]) {
        durationSeconds = Math.max(0, Math.round(Number(approxMsMatch[1]) / 1000));
      }
      const pageDate = (html.match(/"publishDate":"(\d{4}-\d{2}-\d{2}[^"]*)"/) ??
        html.match(/itemprop="datePublished"\s+content="(\d{4}-\d{2}-\d{2}[^"]*)"/i))?.[1];
      if (pageDate) {
        publishedAt ??= pageDate.length === 10 ? pageDate : toSaskatoonDate(pageDate);
      }
      const descMatch = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
      if (descMatch?.[1]) {
        try {
          description = JSON.parse(`"${descMatch[1]}"`) as string;
        } catch {
          description = "";
        }
      }
    }
  } catch {
    // Non-fatal.
  }

  const titleDate = parseDateFromTitle(title);
  if (broadcastDate && titleDate && titleDate !== broadcastDate) {
    console.warn(
      `Title date ${titleDate} of ${youtubeId} does not match its broadcast date; using ${broadcastDate}.`,
    );
  }

  return {
    youtubeId,
    url,
    title,
    description,
    // Backfill dates are only approximate, so the discovered date is the last resort.
    publishedAt:
      broadcastDate ||
      titleDate ||
      publishedAt ||
      discovered?.publishedAt ||
      toSaskatoonDate(new Date()),
    publishedTimestamp,
    durationSeconds,
    liveStatus,
    isShort: discovered?.isShort,
  };
}

export async function fetchVideoMetadata(
  youtubeUrlOrId: string,
  cookiesFilePath?: string,
  execYtDlp = runYtDlp,
  discovered?: RssEntry,
): Promise<YouTubeVideoCandidate> {
  const youtubeId = extractYoutubeId(youtubeUrlOrId);
  const url = `https://www.youtube.com/watch?v=${youtubeId}`;

  const args = [
    "--dump-single-json",
    "--no-playlist",
    "--no-warnings",
    ...(cookiesFilePath ? ["--cookies", cookiesFilePath] : []),
    url,
  ];

  try {
    const data = JSON.parse(await execYtDlp(args)) as YtDlpMetadata;
    const title = (data.title || "Untitled Church Service").trim();

    return {
      youtubeId,
      url: data.webpage_url || url,
      title,
      description: (data.description || "").trim(),
      publishedAt:
        resolveServiceDate(
          title,
          data.release_timestamp ?? data.timestamp,
          data.release_date || data.upload_date,
        ) ?? toSaskatoonDate(new Date()),
      publishedTimestamp: discovered?.publishedTimestamp,
      durationSeconds: Math.max(0, Math.round(data.duration ?? 0)),
      liveStatus: data.live_status,
      isShort: discovered?.isShort,
    };
  } catch (error) {
    console.warn(
      `yt-dlp metadata lookup failed for ${youtubeId} (${
        error instanceof Error ? error.message.split("\n")[0] : String(error)
      }); using public RSS/oEmbed fallback.`,
    );
    return fetchPublicVideoMetadata(youtubeId, undefined, undefined, discovered);
  }
}
