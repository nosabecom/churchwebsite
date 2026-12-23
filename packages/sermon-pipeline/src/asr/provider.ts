import { readFile } from "node:fs/promises";
import path from "node:path";

import { parseJsonObjectFromText } from "../llm/provider.js";
import type { TimedCue, TranscriptSource } from "../types.js";
import { fetchWithRetry } from "../utils/http.js";
import type { AudioChunk } from "../youtube/audio-source.js";

const ASR_TIMEOUT_MS = 240_000;

export const DEFAULT_GEMINI_AUDIO_MODEL = "gemini-3.8-flash";

export interface TranscriptionContext {
  speakerNames: string[];
  language?: string;
}

export interface TranscriptionResult {
  source: TranscriptSource;
  cues: TimedCue[];
}

export interface TranscriptionProvider {
  readonly name: TranscriptSource;
  transcribeChunks(chunks: AudioChunk[], context: TranscriptionContext): Promise<TranscriptionResult>;
}

interface GroqVerboseSegment {
  start?: number;
  end?: number;
  text?: string;
}

interface GroqVerboseResponse {
  text?: string;
  segments?: GroqVerboseSegment[];
}

/**
 * Stitches cues from overlapping audio chunks by dropping cues that fall inside
 * the already-transcribed overlap boundary.
 */
export function stitchChunkCues(chunkResults: Array<{ chunkStart: number; cues: TimedCue[] }>): TimedCue[] {
  const combined: TimedCue[] = [];
  let highWaterMark = -1;

  for (const { chunkStart, cues } of chunkResults) {
    for (const cue of cues) {
      const absoluteStart = chunkStart + cue.startSeconds;
      const absoluteEnd = chunkStart + cue.endSeconds;
      const trimmedText = cue.text.trim();
      if (!trimmedText) continue;

      if (highWaterMark >= 0 && absoluteStart < highWaterMark - 1.0 && absoluteEnd <= highWaterMark + 0.5) {
        continue;
      }

      combined.push({
        startSeconds: Number(absoluteStart.toFixed(2)),
        endSeconds: Number(Math.max(absoluteEnd, absoluteStart + 0.5).toFixed(2)),
        text: trimmedText,
        speakerCluster: cue.speakerCluster,
      });
      highWaterMark = Math.max(highWaterMark, absoluteEnd);
    }
  }

  return combined;
}

export function buildWhisperPrompt(speakerNames: string[]): string {
  const uniqueNames = [...new Set(speakerNames.map((n) => n.trim()).filter(Boolean))].slice(0, 18);
  const namesPart = uniqueNames.length > 0 ? ` Speakers: ${uniqueNames.join(", ")}.` : "";
  return `RCCG Cornerstone Assembly Saskatoon church service and sermon.${namesPart}`.slice(0, 750);
}

export class GroqWhisperProvider implements TranscriptionProvider {
  readonly name: TranscriptSource = "groq_whisper";
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { apiKey: string; model?: string; fetchImpl?: typeof fetch }) {
    this.apiKey = options.apiKey;
    this.model = options.model || "whisper-large-v3-turbo";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async transcribeChunks(
    chunks: AudioChunk[],
    context: TranscriptionContext,
  ): Promise<TranscriptionResult> {
    const prompt = buildWhisperPrompt(context.speakerNames);
    const chunkOutputs: Array<{ chunkStart: number; cues: TimedCue[] }> = [];

    for (const chunk of chunks) {
      const buffer = await readFile(chunk.filePath);
      const form = new FormData();
      form.append("file", new Blob([buffer], { type: "audio/ogg" }), path.basename(chunk.filePath));
      form.append("model", this.model);
      form.append("response_format", "verbose_json");
      form.append("temperature", "0");
      form.append("language", context.language || "en");
      form.append("prompt", prompt);

      const response = await fetchWithRetry("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: form,
      }, { fetchImpl: this.fetchImpl, timeoutMs: ASR_TIMEOUT_MS });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`Groq Whisper transcription failed (${response.status}): ${body.slice(0, 300)}`);
      }

      const payload = (await response.json()) as GroqVerboseResponse;
      const cues: TimedCue[] = (payload.segments ?? [])
        .map((segment) => ({
          startSeconds: segment.start ?? 0,
          endSeconds: segment.end ?? (segment.start ?? 0) + 2,
          text: (segment.text ?? "").trim(),
        }))
        .filter((cue) => cue.text.length > 0);

      if (cues.length === 0 && payload.text?.trim()) {
        cues.push({
          startSeconds: 0,
          endSeconds: Math.max(1, chunk.endSeconds - chunk.startSeconds),
          text: payload.text.trim(),
        });
      }

      chunkOutputs.push({ chunkStart: chunk.startSeconds, cues });
    }

    return {
      source: this.name,
      cues: stitchChunkCues(chunkOutputs),
    };
  }
}

interface DeepgramUtterance {
  start?: number;
  end?: number;
  transcript?: string;
  speaker?: number;
}

interface DeepgramResponse {
  results?: {
    utterances?: DeepgramUtterance[];
  };
}

export class DeepgramProvider implements TranscriptionProvider {
  readonly name: TranscriptSource = "deepgram";
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { apiKey: string; model?: string; fetchImpl?: typeof fetch }) {
    this.apiKey = options.apiKey;
    this.model = options.model || "nova-3";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async transcribeChunks(
    chunks: AudioChunk[],
    context: TranscriptionContext,
  ): Promise<TranscriptionResult> {
    const chunkOutputs: Array<{ chunkStart: number; cues: TimedCue[] }> = [];
    const keyterms = [...new Set(["RCCG", "Cornerstone", "Saskatoon", ...context.speakerNames])]
      .filter(Boolean)
      .slice(0, 20);

    for (const chunk of chunks) {
      const buffer = await readFile(chunk.filePath);
      const url = new URL("https://api.deepgram.com/v1/listen");
      url.searchParams.set("model", this.model);
      url.searchParams.set("smart_format", "true");
      url.searchParams.set("punctuate", "true");
      url.searchParams.set("diarize", "true");
      url.searchParams.set("utterances", "true");
      url.searchParams.set("language", context.language || "en");
      for (const term of keyterms) {
        url.searchParams.append("keyterm", term);
      }

      const response = await fetchWithRetry(url, {
        method: "POST",
        headers: {
          Authorization: `Token ${this.apiKey}`,
          "Content-Type": "audio/ogg",
        },
        body: buffer,
      }, { fetchImpl: this.fetchImpl, timeoutMs: ASR_TIMEOUT_MS });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`Deepgram transcription failed (${response.status}): ${body.slice(0, 300)}`);
      }

      const payload = (await response.json()) as DeepgramResponse;
      const cues: TimedCue[] = (payload.results?.utterances ?? [])
        .map((utterance) => ({
          startSeconds: utterance.start ?? 0,
          endSeconds: utterance.end ?? (utterance.start ?? 0) + 2,
          text: (utterance.transcript ?? "").trim(),
          speakerCluster:
            typeof utterance.speaker === "number" ? `SPEAKER_${utterance.speaker}` : undefined,
        }))
        .filter((cue) => cue.text.length > 0);

      chunkOutputs.push({ chunkStart: chunk.startSeconds, cues });
    }

    return {
      source: this.name,
      cues: stitchChunkCues(chunkOutputs),
    };
  }
}

interface GeminiAudioSegment {
  startSeconds?: number;
  endSeconds?: number;
  text?: string;
}

interface GeminiAudioTranscriptPayload {
  segments?: GeminiAudioSegment[];
}

interface GeminiAudioApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
}

/**
 * Native Gemini multimodal audio transcription using inline base64 Opus chunks
 * (< 5 MB per 15-minute chunk, well within Gemini's 20 MB inline limit).
 * Lets the entire pipeline run on a single GEMINI_API_KEY.
 */
export class GeminiAudioProvider implements TranscriptionProvider {
  readonly name: TranscriptSource = "gemini_audio";
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { apiKey: string; model?: string; fetchImpl?: typeof fetch }) {
    this.apiKey = options.apiKey;
    this.model = options.model || process.env.GEMINI_AUDIO_MODEL || DEFAULT_GEMINI_AUDIO_MODEL;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async transcribeChunks(
    chunks: AudioChunk[],
    context: TranscriptionContext,
  ): Promise<TranscriptionResult> {
    const vocabHint = buildWhisperPrompt(context.speakerNames);
    const chunkOutputs: Array<{ chunkStart: number; cues: TimedCue[] }> = [];

    for (const chunk of chunks) {
      const buffer = await readFile(chunk.filePath);
      const chunkDuration = Math.max(1, Math.round(chunk.endSeconds - chunk.startSeconds));
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;

      const prompt = [
        "Transcribe the spoken words in this church sermon audio clip VERBATIM in English.",
        `Context & proper nouns to spell accurately: ${vocabHint}`,
        `The audio clip is ${chunkDuration} seconds long (from 0s to ${chunkDuration}s).`,
        "Do NOT summarize, paraphrase, or skip sentences. Ignore purely instrumental music; keep spoken prayers, introductions, scripture readings, and preaching verbatim.",
        "Group spoken sentences into clean ~20-45 second segments with accurate startSeconds and endSeconds relative to the start of this clip (0 to clip length).",
        'Return ONLY valid JSON: {"segments": [{"startSeconds": 0, "endSeconds": 32, "text": "..."}]}',
      ].join("\n");

      const response = await fetchWithRetry(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                {
                  inlineData: {
                    mimeType: "audio/ogg",
                    data: buffer.toString("base64"),
                  },
                },
                { text: prompt },
              ],
            },
          ],
          generationConfig: {
            temperature: 0,
            responseMimeType: "application/json",
          },
        }),
      }, { fetchImpl: this.fetchImpl, timeoutMs: ASR_TIMEOUT_MS });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `Gemini audio transcription failed (${response.status}): ${body.slice(0, 300)}`,
        );
      }

      const payload = (await response.json()) as GeminiAudioApiResponse;
      const rawText =
        payload.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      const parsed = parseJsonObjectFromText<GeminiAudioTranscriptPayload>(rawText);

      const cues: TimedCue[] = (parsed.segments ?? [])
        .map((segment) => ({
          startSeconds: Math.max(0, Math.min(chunkDuration, Number(segment.startSeconds ?? 0))),
          endSeconds: Math.max(
            0,
            Math.min(
              chunkDuration,
              Number(segment.endSeconds ?? Number(segment.startSeconds ?? 0) + 15),
            ),
          ),
          text: (segment.text ?? "").trim(),
        }))
        .filter((cue) => cue.text.length > 0);

      chunkOutputs.push({ chunkStart: chunk.startSeconds, cues });
    }

    return {
      source: this.name,
      cues: stitchChunkCues(chunkOutputs),
    };
  }
}

export function createTranscriptionProviderFromEnv(): TranscriptionProvider | null {
  const preferred = (process.env.ASR_PROVIDER || "gemini").toLowerCase();

  if (preferred === "gemini" && process.env.GEMINI_API_KEY) {
    return new GeminiAudioProvider({ apiKey: process.env.GEMINI_API_KEY });
  }
  if (preferred === "groq" && process.env.GROQ_API_KEY) {
    return new GroqWhisperProvider({ apiKey: process.env.GROQ_API_KEY });
  }
  if (preferred === "deepgram" && process.env.DEEPGRAM_API_KEY) {
    return new DeepgramProvider({ apiKey: process.env.DEEPGRAM_API_KEY });
  }
  if (process.env.GEMINI_API_KEY) {
    return new GeminiAudioProvider({ apiKey: process.env.GEMINI_API_KEY });
  }
  if (process.env.GROQ_API_KEY) {
    return new GroqWhisperProvider({ apiKey: process.env.GROQ_API_KEY });
  }
  if (process.env.DEEPGRAM_API_KEY) {
    return new DeepgramProvider({ apiKey: process.env.DEEPGRAM_API_KEY });
  }
  return null;
}
