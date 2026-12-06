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
}
