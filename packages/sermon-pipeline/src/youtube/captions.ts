import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { TimedCue } from "../types.js";
import { extractYoutubeId } from "../utils/format.js";

const execFileAsync = promisify(execFile);

interface Json3Seg {
  utf8?: string;
}

interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: Json3Seg[];
}

interface Json3Document {
  events?: Json3Event[];
}

function cleanCaptionText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&nbsp;", " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseJson3Captions(rawJson: string): TimedCue[] {
  const doc = JSON.parse(rawJson) as Json3Document;
  const cues: TimedCue[] = [];

  for (const event of doc.events ?? []) {
    if (typeof event.tStartMs !== "number" || !event.segs?.length) continue;
    const text = cleanCaptionText(event.segs.map((seg) => seg.utf8 ?? "").join(""));
    if (!text) continue;

    const startSeconds = event.tStartMs / 1000;
    const durationSeconds = Math.max(1, (event.dDurationMs ?? 2000) / 1000);
    cues.push({
      startSeconds,
      endSeconds: startSeconds + durationSeconds,
      text,
    });
  }

  return mergeAdjacentCues(cues);
}

function parseVttTimestamp(timestamp: string): number | null {
  const match = timestamp.trim().match(/(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})/);
  if (!match) return null;
  const hours = Number(match[1] ?? "0");
  const minutes = Number(match[2] ?? "0");
  const seconds = Number(match[3] ?? "0");
  const millis = Number(match[4] ?? "0");
  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

export function parseVttCaptions(vtt: string): TimedCue[] {
  const cues: TimedCue[] = [];
  const blocks = vtt.replace(/\r\n/g, "\n").split(/\n{2,}/);

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const timeLineIndex = lines.findIndex((line) => line.includes("-->"));
    if (timeLineIndex === -1) continue;

    const [rawStart, rawEndPart] = lines[timeLineIndex].split("-->");
    const rawEnd = rawEndPart?.trim().split(/\s+/)[0] ?? "";
    const startSeconds = parseVttTimestamp(rawStart ?? "");
    const endSeconds = parseVttTimestamp(rawEnd);
    if (startSeconds === null || endSeconds === null) continue;

    const text = cleanCaptionText(lines.slice(timeLineIndex + 1).join(" "));
    if (!text) continue;

    cues.push({ startSeconds, endSeconds: Math.max(endSeconds, startSeconds + 0.5), text });
  }

  return mergeAdjacentCues(cues);
}

export function mergeAdjacentCues(cues: TimedCue[]): TimedCue[] {
  const sorted = [...cues].sort((a, b) => a.startSeconds - b.startSeconds);
  const merged: TimedCue[] = [];

  for (const cue of sorted) {
    const prev = merged.at(-1);
    if (prev && prev.text === cue.text && cue.startSeconds - prev.endSeconds < 2) {
      prev.endSeconds = Math.max(prev.endSeconds, cue.endSeconds);
      continue;
    }
    if (prev && cue.text.startsWith(prev.text) && cue.startSeconds - prev.startSeconds < 4) {
      prev.text = cue.text;
      prev.endSeconds = Math.max(prev.endSeconds, cue.endSeconds);
      continue;
    }
    merged.push({ ...cue });
  }

  return merged;
}

export async function fetchYouTubeAutoCaptions(
  youtubeUrlOrId: string,
  workDir: string,
  cookiesFilePath?: string,
): Promise<TimedCue[]> {
  const youtubeId = extractYoutubeId(youtubeUrlOrId);
  const url = `https://www.youtube.com/watch?v=${youtubeId}`;
  const outTemplate = path.join(workDir, `${youtubeId}.%(ext)s`);

  const args = [
    "--skip-download",
    "--write-sub",
    "--write-auto-sub",
    "--sub-langs",
    "en.*,en",
    "--sub-format",
    "json3/vtt",
    "--no-playlist",
    "--no-warnings",
    "-o",
    outTemplate,
    ...(cookiesFilePath ? ["--cookies", cookiesFilePath] : []),
    url,
  ];

  try {
    await execFileAsync("yt-dlp", args, { maxBuffer: 16 * 1024 * 1024 });
  } catch {
    return [];
  }

  const files = await readdir(workDir);
  const json3File = files.find((file) => file.startsWith(youtubeId) && file.endsWith(".json3"));
  if (json3File) {
    const content = await readFile(path.join(workDir, json3File), "utf8");
    return parseJson3Captions(content);
  }

  const vttFile = files.find((file) => file.startsWith(youtubeId) && file.endsWith(".vtt"));
  if (vttFile) {
    const content = await readFile(path.join(workDir, vttFile), "utf8");
    return parseVttCaptions(content);
  }

  return [];
}
