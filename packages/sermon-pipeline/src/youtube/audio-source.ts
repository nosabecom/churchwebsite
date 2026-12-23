import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

import { extractYoutubeId } from "../utils/format.js";
import { isSafePublicHttpsUrl, normalizeUrl } from "../utils/safe-url.js";

const execFileAsync = promisify(execFile);

const MAX_AUDIO_OVERRIDE_BYTES = 500 * 1024 * 1024;
const AUDIO_OVERRIDE_TIMEOUT_MS = 10 * 60_000;
const MAX_AUDIO_OVERRIDE_REDIRECTS = 5;

export interface AudioChunk {
  filePath: string;
  startSeconds: number;
  endSeconds: number;
}

export interface DownloadAudioOptions {
  youtubeUrlOrId: string;
  workDir: string;
  audioUrlOverride?: string;
  cookiesFilePath?: string;
  fetchImpl?: typeof fetch;
  maxOverrideBytes?: number;
}

/** Follows redirects by hand so that every hop, not only the first URL, must be public https. */
async function fetchAudioOverride(
  audioUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const signal = AbortSignal.timeout(AUDIO_OVERRIDE_TIMEOUT_MS);
  let url = normalizeUrl(audioUrl);
  for (let hop = 0; hop <= MAX_AUDIO_OVERRIDE_REDIRECTS; hop += 1) {
    if (!isSafePublicHttpsUrl(url)) {
      throw new Error("audio_url override must be a valid, public https:// URL.");
    }
    const response = await fetchImpl(url, { signal, redirect: "manual" });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) return response;
    await response.body?.cancel().catch(() => {});
    url = normalizeUrl(location, url);
  }
  throw new Error("audio_url override redirected too many times.");
}

/** Streams the override to disk so a large or mislabeled file can never exhaust runner memory. */
async function downloadAudioOverride(
  audioUrl: string,
  targetPath: string,
  { fetchImpl, maxOverrideBytes = MAX_AUDIO_OVERRIDE_BYTES }: DownloadAudioOptions,
): Promise<void> {
  const response = await fetchAudioOverride(audioUrl, fetchImpl);
  if (!response.ok || !response.body) {
    throw new Error(`Failed to fetch audio_url override (${response.status}).`);
  }

  let received = 0;
  try {
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      async function* (source: AsyncIterable<Uint8Array>) {
        for await (const chunk of source) {
          received += chunk.byteLength;
          if (received > maxOverrideBytes) {
            throw new Error(`audio_url override exceeds the ${maxOverrideBytes}-byte limit.`);
          }
          yield chunk;
        }
      },
      createWriteStream(targetPath),
    );
  } catch (error) {
    await rm(targetPath, { force: true });
    throw error;
  }
}

export async function prepareCookiesFile(
  workDir: string,
  cookiesB64 = process.env.YOUTUBE_COOKIES_B64,
): Promise<string | undefined> {
  if (!cookiesB64?.trim()) return undefined;
  const decoded = Buffer.from(cookiesB64.trim(), "base64").toString("utf8");
  if (!decoded.trim()) return undefined;
  const cookiePath = path.join(workDir, "youtube-cookies.txt");
  await writeFile(cookiePath, decoded, { mode: 0o600 });
  return cookiePath;
}

export async function downloadAudioTrack(options: DownloadAudioOptions): Promise<string> {
  const youtubeId = extractYoutubeId(options.youtubeUrlOrId);
  const audioDir = path.join(options.workDir, "audio");
  await mkdir(audioDir, { recursive: true });

  if (options.audioUrlOverride) {
    const targetPath = path.join(audioDir, `${youtubeId}.audio`);
    await downloadAudioOverride(options.audioUrlOverride, targetPath, options);
    return targetPath;
  }

  const url = `https://www.youtube.com/watch?v=${youtubeId}`;
  const outTemplate = path.join(audioDir, `${youtubeId}.%(ext)s`);
  const args = [
    "-f",
    "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio",
    "--no-playlist",
    "--no-warnings",
    "-o",
    outTemplate,
    ...(options.cookiesFilePath ? ["--cookies", options.cookiesFilePath] : []),
    url,
  ];

  await execFileAsync("yt-dlp", args, { maxBuffer: 16 * 1024 * 1024 });

  const files = await readdir(audioDir);
  const audioFile = files.find(
    (file) => file.startsWith(youtubeId) && !file.endsWith(".part") && !file.endsWith(".ytdl"),
  );
  if (!audioFile) {
    throw new Error(`yt-dlp completed without producing an audio file for ${youtubeId}.`);
  }

  return path.join(audioDir, audioFile);
}

/**
 * Slices a range of audio into ~15-minute 32kbps mono Opus/OGG chunks (< 5 MB each,
 * well beneath Groq's 25 MB free-tier upload cap) with 5s overlap for seamless stitching.
 */
export async function sliceAudioIntoChunks(
  inputAudioPath: string,
  workDir: string,
  rangeStartSeconds: number,
  rangeEndSeconds: number,
  chunkDurationSeconds = 900,
  overlapSeconds = 5,
): Promise<AudioChunk[]> {
  const chunksDir = path.join(workDir, "chunks");
  await mkdir(chunksDir, { recursive: true });

  const safeStart = Math.max(0, Math.floor(rangeStartSeconds));
  const safeEnd = Math.max(safeStart + 30, Math.ceil(rangeEndSeconds));
  const chunks: AudioChunk[] = [];

  let cursor = safeStart;
  let index = 0;

  while (cursor < safeEnd) {
    const chunkStart = index === 0 ? cursor : Math.max(safeStart, cursor - overlapSeconds);
    const chunkEnd = Math.min(safeEnd, cursor + chunkDurationSeconds);
    const duration = Math.max(1, chunkEnd - chunkStart);
    const outputPath = path.join(chunksDir, `chunk-${String(index).padStart(3, "0")}.ogg`);

    await execFileAsync("ffmpeg", [
      "-y",
      "-ss",
      String(chunkStart),
      "-t",
      String(duration),
      "-i",
      inputAudioPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "libopus",
      "-b:a",
      "32k",
      outputPath,
    ]);

    chunks.push({
      filePath: outputPath,
      startSeconds: chunkStart,
      endSeconds: chunkEnd,
    });

    if (chunkEnd >= safeEnd) break;
    cursor += chunkDurationSeconds;
    index += 1;
  }

  return chunks;
}

/**
 * Cuts a clean 16kHz mono PCM WAV clip suitable for CPU ONNX speaker-embedding extraction.
 */
export async function extractVoiceWavSlice(
  inputAudioPath: string,
  outputWavPath: string,
  startSeconds: number,
  durationSeconds: number,
): Promise<string> {
  await mkdir(path.dirname(outputWavPath), { recursive: true });
  await execFileAsync("ffmpeg", [
    "-y",
    "-ss",
    String(Math.max(0, Math.floor(startSeconds))),
    "-t",
    String(Math.max(5, Math.min(90, Math.floor(durationSeconds)))),
    "-i",
    inputAudioPath,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-c:a",
    "pcm_s16le",
    outputWavPath,
  ]);

  return outputWavPath;
}
