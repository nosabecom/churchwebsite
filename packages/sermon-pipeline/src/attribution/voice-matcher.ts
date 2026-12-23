import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { DirectoryPerson, VoiceMatchScore } from "../types.js";

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const defaultEmbedScript = path.join(packageRoot, "scripts", "voice_embed.py");

export const DEFAULT_VOICE_MODEL_NAME = "wespeaker_en_voxceleb_resnet34_LM";

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

export function averageNormalizedEmbeddings(vectors: readonly (readonly number[])[]): number[] {
  const valid = vectors.filter((v) => v.length > 0);
  if (valid.length === 0) return [];
  const dim = valid[0].length;
  const sum = new Array<number>(dim).fill(0);

  for (const vec of valid) {
    if (vec.length !== dim) continue;
    for (let i = 0; i < dim; i += 1) {
      sum[i] += vec[i];
    }
  }

  let norm = 0;
  for (let i = 0; i < dim; i += 1) {
    sum[i] /= valid.length;
    norm += sum[i] * sum[i];
  }
  const denom = Math.sqrt(norm) || 1;
  return sum.map((val) => Number((val / denom).toFixed(6)));
}

/** Embeddings from different models live in different vector spaces and must never be mixed. */
export function areVoiceModelsCompatible(a?: string, b?: string): boolean {
  if (!a || !b) return true;
  return a.replace(/\.onnx$/i, "") === b.replace(/\.onnx$/i, "");
}

export function rankVoiceMatches(
  queryEmbedding: readonly number[],
  people: readonly DirectoryPerson[],
  expectedModel?: string,
): VoiceMatchScore[] {
  if (queryEmbedding.length === 0) return [];

  return people
    .filter(
      (person) =>
        Array.isArray(person.voiceEmbedding) &&
        person.voiceEmbedding.length > 0 &&
        areVoiceModelsCompatible(person.voiceEmbeddingModel, expectedModel),
    )
    .map((person) => ({
      personId: person._id,
      displayName: person.displayName,
      similarity: Number(cosineSimilarity(queryEmbedding, person.voiceEmbedding!).toFixed(4)),
    }))
    .sort((a, b) => b.similarity - a.similarity);
}

interface VoiceEmbedScriptOutput {
  model?: string;
  embeddings?: Record<string, number[]>;
}

// An allowlist over the whole value: no control or shell characters can appear in any segment.
// Spaces and parentheses are legal so paths like C:\Program Files (x86) work.
const PYTHON_BIN_PATTERN =
  /^(?:python3?|(?:[A-Za-z]:)?[\\/](?:[\p{L}\p{N}_ .()~+@-]+[\\/])*python[0-9.]*(?:\.exe)?)$/u;

/** Accepts `python3`/`python` from PATH, or an absolute path to a Python binary such as a venv's. */
export function isAllowedPythonBin(value: string): boolean {
  return (
    PYTHON_BIN_PATTERN.test(value) &&
    (value === "python3" || value === "python" || path.isAbsolute(value)) &&
    !value.split(/[\\/]/).includes("..")
  );
}

function resolveModelPath(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value) || !value.endsWith(".onnx")) {
    throw new Error("The voice model path must point to an .onnx file.");
  }
  return path.resolve(value); // Absolute, so it can never be read as a command-line option.
}

/**
 * Runs local CPU ONNX speaker embedding extraction via scripts/voice_embed.py.
 * Returns null if the ONNX runtime or model is not installed in the current environment,
 * allowing attribution to degrade gracefully to transcript/metadata cues.
 */
export async function computeLocalVoiceEmbeddings(
  wavFilePaths: string[],
  options: {
    pythonBin?: string;
    modelPath?: string;
    scriptPath?: string;
  } = {},
): Promise<{ model: string; embeddings: Map<string, number[]> } | null> {
  if (wavFilePaths.length === 0) return null;

  const pythonBin = options.pythonBin || process.env.VOICE_EMBED_PYTHON || "python3";
  const modelPath = options.modelPath || process.env.VOICE_EMBED_MODEL_PATH;
  const scriptPath = options.scriptPath || defaultEmbedScript;

  try {
    if (!isAllowedPythonBin(pythonBin)) {
      throw new Error("VOICE_EMBED_PYTHON must be python3, python, or an absolute path to one.");
    }
    const args = [
      scriptPath,
      ...(modelPath ? ["--model", resolveModelPath(modelPath)] : []),
      ...wavFilePaths,
    ];
    const { stdout } = await execFileAsync(pythonBin, args, {
      maxBuffer: 16 * 1024 * 1024,
    });
    const parsed = JSON.parse(stdout) as VoiceEmbedScriptOutput;
    const map = new Map<string, number[]>();
    for (const [filePath, vector] of Object.entries(parsed.embeddings ?? {})) {
      if (Array.isArray(vector) && vector.length > 0) {
        map.set(filePath, vector);
      }
    }
    return {
      model: parsed.model || DEFAULT_VOICE_MODEL_NAME,
      embeddings: map,
    };
  } catch (error) {
    console.warn(
      `Local voice embedding skipped (sherpa-onnx not configured or failed): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
}
