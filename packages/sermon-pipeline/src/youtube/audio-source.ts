import { execFile } from "node:child_process";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { extractYoutubeId } from "../utils/format.js";

const execFileAsync = promisify(execFile);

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
    const response = await fetch(options.audioUrlOverride);
    if (!response.ok) {
      throw new Error(`Failed to fetch audio_url override (${response.status}).`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const targetPath = path.join(audioDir, `${youtubeId}.audio`);
    await writeFile(targetPath, buffer);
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
