import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { YouTubeVideoCandidate } from "../types.js";
import { DEFAULT_CHANNEL_ID, extractYoutubeId } from "../utils/format.js";

const execFileAsync = promisify(execFile);

export interface RssEntry {
  youtubeId: string;
  title: string;
  publishedAt: string; // YYYY-MM-DD
  url: string;
}

export interface DiscoveryOptions {
  channelId?: string;
  maxResults?: number;
  minDurationSeconds?: number;
  cookiesFilePath?: string;
  fetchImpl?: typeof fetch;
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

    const rawId = idMatch?.[1]?.trim();
    if (!rawId) continue;

    let youtubeId: string;
    try {
      youtubeId = extractYoutubeId(rawId);
    } catch {
      continue;
    }

    const publishedIso = publishedMatch?.[1]?.trim() ?? "";
    const publishedAt = /^\d{4}-\d{2}-\d{2}/.test(publishedIso)
      ? publishedIso.slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    entries.push({
      youtubeId,
      title: decodeXmlEntities((titleMatch?.[1] ?? "").trim()),
      publishedAt,
      url: `https://www.youtube.com/watch?v=${youtubeId}`,
    });
  }

  return entries;
}

export async function fetchChannelRssEntries(
  options: DiscoveryOptions = {},
): Promise<RssEntry[]> {
  const channelId = options.channelId || process.env.YOUTUBE_CHANNEL_ID || DEFAULT_CHANNEL_ID;
  const fetchImpl = options.fetchImpl ?? fetch;
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;

  const response = await fetchImpl(feedUrl, {
    headers: { "user-agent": "churchwebsite-sermon-pipeline/0.1" },
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch YouTube RSS feed (${response.status}): ${feedUrl}`);
  }

  const xml = await response.text();
  const entries = parseYouTubeRssFeed(xml);
  return options.maxResults ? entries.slice(0, options.maxResults) : entries;
}

interface FlatPlaylistEntry {
  id?: string;
  title?: string;
  upload_date?: string;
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

  const seen = new Set<string>();
  const collected: RssEntry[] = [];

  for (const tabUrl of tabUrls) {
    const args = [
      "--flat-playlist",
      "--dump-json",
      "--playlist-end",
      String(limit),
      "--no-warnings",
      ...(options.cookiesFilePath ? ["--cookies", options.cookiesFilePath] : []),
      tabUrl,
    ];

    try {
      const { stdout } = await execFileAsync("yt-dlp", args, {
        maxBuffer: 16 * 1024 * 1024,
      });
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
        if (seen.has(youtubeId)) continue;
        if (typeof row.duration === "number" && row.duration > 0 && row.duration < (options.minDurationSeconds ?? 900)) {
          continue;
        }
        seen.add(youtubeId);
        collected.push({
          youtubeId,
          title: (row.title || "").trim(),
          publishedAt: parseUploadDate(row.upload_date),
          url: `https://www.youtube.com/watch?v=${youtubeId}`,
        });
      }
    } catch (error) {
      console.warn(
        `Could not list tab ${tabUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return collected.slice(0, limit);
}

export function isEligibleServiceVideo(
  candidate: YouTubeVideoCandidate,
  minDurationSeconds = 900,
): { eligible: boolean; reason?: string } {
  if (candidate.liveStatus && ["is_live", "is_upcoming", "post_live"].includes(candidate.liveStatus)) {
    return { eligible: false, reason: `Video is not a completed recording (${candidate.liveStatus})` };
  }
  if (candidate.durationSeconds > 0 && candidate.durationSeconds < minDurationSeconds) {
    return {
      eligible: false,
      reason: `Video duration (${candidate.durationSeconds}s) is shorter than minimum (${minDurationSeconds}s)`,
    };
  }
  return { eligible: true };
}

interface YtDlpMetadata {
  id?: string;
  title?: string;
  description?: string;
  upload_date?: string;
  release_date?: string;
  duration?: number;
  live_status?: string;
  webpage_url?: string;
}

function parseUploadDate(raw?: string): string {
  if (raw && /^\d{8}$/.test(raw)) {
    return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  }
  return new Date().toISOString().slice(0, 10);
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
    /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2}),?\s+(20\d{2})\b/i,
  );
  if (!match) return undefined;
  const month = MONTHS[match[1].toLowerCase()];
  const day = match[2].padStart(2, "0");
  const year = match[3];
  return month ? `${year}-${month}-${day}` : undefined;
}

export function parseIso8601DurationSeconds(iso: string): number {
  const match = iso.trim().match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return 0;
  const hours = Number(match[1] ?? "0");
  const minutes = Number(match[2] ?? "0");
  const seconds = Number(match[3] ?? "0");
  return hours * 3600 + minutes * 60 + seconds;
}

async function fetchPublicVideoMetadataFallback(
  youtubeId: string,
  channelId?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<YouTubeVideoCandidate> {
  const url = `https://www.youtube.com/watch?v=${youtubeId}`;
  let title = "Untitled Church Service";
  let description = "";
  let publishedAt = new Date().toISOString().slice(0, 10);
  let durationSeconds = 0;

  // 1. Check channel RSS feed first (bot-proof, exact publishedAt & title).
  try {
    const rssEntries = await fetchChannelRssEntries({ channelId, fetchImpl });
    const matched = rssEntries.find((entry) => entry.youtubeId === youtubeId);
    if (matched) {
      title = matched.title || title;
      publishedAt = matched.publishedAt || publishedAt;
    }
  } catch {
    // Non-fatal; try oEmbed next.
  }

  // 2. Public YouTube oEmbed endpoint (bot-proof, works for any public video).
  if (title === "Untitled Church Service") {
    try {
      const oembedRes = await fetchImpl(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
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

  // 3. Best-effort lightweight watch page metadata parse (duration + publishDate).
  try {
    const pageRes = await fetchImpl(url, {
      headers: {
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
        "accept-language": "en-US,en;q=0.9",
      },
    });
    if (pageRes.ok) {
      const html = await pageRes.text();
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
      const dateMatch =
        html.match(/"publishDate":"(\d{4}-\d{2}-\d{2})"/) ??
        html.match(/itemprop="datePublished"\s+content="(\d{4}-\d{2}-\d{2})/i);
      const titleDate = parseDateFromTitle(title);
      if (titleDate) {
        publishedAt = titleDate;
      } else if (dateMatch?.[1]) {
        publishedAt = dateMatch[1];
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

  if (publishedAt === new Date().toISOString().slice(0, 10)) {
    const titleDate = parseDateFromTitle(title);
    if (titleDate) publishedAt = titleDate;
  }

  return {
    youtubeId,
    url,
    title,
    description,
    publishedAt,
    durationSeconds,
  };
}

export async function fetchVideoMetadata(
  youtubeUrlOrId: string,
  cookiesFilePath?: string,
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
    const { stdout } = await execFileAsync("yt-dlp", args, {
      maxBuffer: 16 * 1024 * 1024,
    });

    const data = JSON.parse(stdout) as YtDlpMetadata;

    return {
      youtubeId,
      url: data.webpage_url || url,
      title: (data.title || "Untitled Church Service").trim(),
      description: (data.description || "").trim(),
      publishedAt: parseUploadDate(data.release_date || data.upload_date),
      durationSeconds: Math.max(0, Math.round(data.duration ?? 0)),
      liveStatus: data.live_status,
    };
  } catch (error) {
    console.warn(
      `yt-dlp metadata lookup failed for ${youtubeId} (${
        error instanceof Error ? error.message.split("\n")[0] : String(error)
      }); using public RSS/oEmbed fallback.`,
    );
    return fetchPublicVideoMetadataFallback(youtubeId);
  }
}
