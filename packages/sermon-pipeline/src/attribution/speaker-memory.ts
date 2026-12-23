import type { SanityClient } from "@sanity/client";

import type { LlmProvider } from "../llm/provider.js";
import type { DirectoryPerson } from "../types.js";
import { normalizeForMatching } from "../utils/format.js";

export interface ConfirmedSermonForMemory {
  _id: string;
  youtubeId: string;
  title: string;
  primaryScripture?: string;
  speakerId: string;
  openingTranscript: string;
  detectedVoiceEmbedding?: number[];
  detectedVoiceModel?: string;
}

/**
 * Computes a weighted running mean of an existing L2-normalized speaker voice embedding
 * and a newly confirmed sermon's voice embedding, keeping the result L2-normalized.
 */
export function mergeVoiceEmbedding(
  existingEmbedding: readonly number[] | undefined,
  existingSampleCount: number,
  newEmbedding: readonly number[],
): { embedding: number[]; sampleCount: number } {
  if (newEmbedding.length === 0) {
    return {
      embedding: existingEmbedding ? [...existingEmbedding] : [],
      sampleCount: existingSampleCount,
    };
  }

  if (
    !existingEmbedding ||
    existingEmbedding.length !== newEmbedding.length ||
    existingSampleCount <= 0
  ) {
    let norm = 0;
    for (const v of newEmbedding) norm += v * v;
    const denom = Math.sqrt(norm) || 1;
    return {
      embedding: newEmbedding.map((v) => Number((v / denom).toFixed(6))),
      sampleCount: 1,
    };
  }

  const weight = Math.min(existingSampleCount, 12); // Cap inertia so recent mic/room audio still adapts.
  const totalWeight = weight + 1;
  const blended = new Array<number>(newEmbedding.length);
  let norm = 0;
  for (let i = 0; i < newEmbedding.length; i += 1) {
    const val = (existingEmbedding[i] * weight + newEmbedding[i]) / totalWeight;
    blended[i] = val;
    norm += val * val;
  }

  const denom = Math.sqrt(norm) || 1;
  return {
    embedding: blended.map((v) => Number((v / denom).toFixed(6))),
    sampleCount: existingSampleCount + 1,
  };
}

export function mergeUniqueBounded(
  existing: readonly string[],
  additions: readonly string[],
  maxItems: number,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of [...additions, ...existing]) {
    const cleaned = item.trim();
    if (!cleaned) continue;
    const key = normalizeForMatching(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= maxItems) break;
  }

  return result;
}

interface RawMemoryDistillation {
  newAliases?: string[];
  speakingCues?: string[];
}

export async function distillSpeakerCuesFromSermon(options: {
  person: DirectoryPerson;
  sermon: ConfirmedSermonForMemory;
  llm?: LlmProvider;
}): Promise<{ newAliases: string[]; speakingCues: string[] }> {
  if (!options.llm || !options.sermon.openingTranscript.trim()) {
    return { newAliases: [], speakingCues: [] };
  }

  const systemPrompt = [
    "You maintain a factual, non-PII public speaker memory for RCCG Cornerstone Assembly Saskatoon.",
    "Given a confirmed sermon by a specific speaker, extract ONLY genuinely useful public speaking signatures (e.g., recurring greetings, preaching phrases, teaching habits) or spoken name aliases that help identify this speaker in future services.",
    "Never include private/personal details. Keep each cue under 90 characters. Return valid JSON only.",
  ].join(" ");

  const userPrompt = [
    `Speaker: ${options.person.displayName} (${options.person.role || "Minister"})`,
    `Existing speaking cues: ${options.person.speakingCues.join(" | ") || "(none)"}`,
    `Confirmed sermon title: ${options.sermon.title}`,
    `Opening transcript excerpt:\n${options.sermon.openingTranscript.slice(0, 3500)}`,
    "",
    'Return JSON: {"newAliases": string[], "speakingCues": string[]}',
  ].join("\n\n");

  try {
    const raw = await options.llm.generateJson<RawMemoryDistillation>({
      systemPrompt,
      userPrompt,
      temperature: 0.1,
    });
    return {
      newAliases: (raw.newAliases ?? [])
        .map((s) => s.trim())
        .filter((s) => s.length >= 3 && s.length <= 60)
        .slice(0, 3),
      speakingCues: (raw.speakingCues ?? [])
        .map((s) => s.trim())
        .filter((s) => s.length >= 10 && s.length <= 100)
        .slice(0, 3),
    };
  } catch {
    return { newAliases: [], speakingCues: [] };
  }
}

interface RawPublishedSermonMemoryRow {
  _id: string;
  youtubeId?: string;
  title?: string;
  primaryScripture?: string;
  speakerId?: string;
  transcriptSegments?: Array<{ text?: string }>;
  detectedVoiceEmbedding?: number[];
  detectedVoiceModel?: string;
}

/**
 * Self-learning loop: scans published (human-confirmed) sermons in Sanity that have not yet
 * been folded into their speaker's memory, and updates each Person's rolling voiceEmbedding,
 * learnedAliases, speakingCues, and recentTopics without re-downloading YouTube video.
 */
export async function syncConfirmedSpeakerMemory(options: {
  client: SanityClient;
  people: DirectoryPerson[];
  llm?: LlmProvider;
  dryRun?: boolean;
}): Promise<{ updatedPeople: number; learnedSermons: number }> {
  const { client, people, llm, dryRun = false } = options;
  if (people.length === 0) return { updatedPeople: 0, learnedSermons: 0 };

  const publishedSermons = await client.fetch<RawPublishedSermonMemoryRow[]>(
    `*[_type == "sermon" && site == "churchMain" && !(_id in path("drafts.**")) && defined(speaker._ref) && defined(youtubeId)] | order(publishedAt desc) [0...30] {
      _id,
      youtubeId,
      title,
      primaryScripture,
      "speakerId": speaker._ref,
      transcriptSegments[0...3] { text },
      "detectedVoiceEmbedding": automation.detectedVoiceEmbedding,
      "detectedVoiceModel": automation.detectedVoiceModel
    }`,
  );

  const peopleById = new Map(people.map((p) => [p._id, p]));
  let updatedPeople = 0;
  let learnedSermons = 0;

  for (const row of publishedSermons) {
    if (!row.youtubeId || !row.speakerId || !row.title) continue;
    const person = peopleById.get(row.speakerId);
    if (!person) continue;
    if (person.enrolledSermonIds.includes(row.youtubeId)) continue;

    const confirmed: ConfirmedSermonForMemory = {
      _id: row._id,
      youtubeId: row.youtubeId,
      title: row.title,
      primaryScripture: row.primaryScripture,
      speakerId: row.speakerId,
      openingTranscript: (row.transcriptSegments ?? [])
        .map((s) => s.text?.trim() ?? "")
        .filter(Boolean)
        .join("\n"),
      detectedVoiceEmbedding: row.detectedVoiceEmbedding,
      detectedVoiceModel: row.detectedVoiceModel,
    };

    const distilled = await distillSpeakerCuesFromSermon({ person, sermon: confirmed, llm });
    const topicLabel = confirmed.primaryScripture
      ? `${confirmed.title} (${confirmed.primaryScripture})`
      : confirmed.title;

    const nextLearnedAliases = mergeUniqueBounded(person.learnedAliases, distilled.newAliases, 12);
    const nextSpeakingCues = mergeUniqueBounded(person.speakingCues, distilled.speakingCues, 12);
    const nextRecentTopics = mergeUniqueBounded(person.recentTopics, [topicLabel], 8);
    const nextEnrolledIds = [...new Set([...person.enrolledSermonIds, confirmed.youtubeId])];

    const patchFields: Record<string, unknown> = {
      learnedAliases: nextLearnedAliases,
      speakingCues: nextSpeakingCues,
      recentTopics: nextRecentTopics,
      enrolledSermonIds: nextEnrolledIds,
      memoryUpdatedAt: new Date().toISOString(),
    };

    if (confirmed.detectedVoiceEmbedding?.length) {
      const mergedVoice = mergeVoiceEmbedding(
        person.voiceEmbedding,
        person.voiceSampleCount,
        confirmed.detectedVoiceEmbedding,
      );
      patchFields.voiceEmbedding = mergedVoice.embedding;
      patchFields.voiceSampleCount = mergedVoice.sampleCount;
      if (confirmed.detectedVoiceModel) {
        patchFields.voiceEmbeddingModel = confirmed.detectedVoiceModel;
      }
      patchFields.voiceEnrolledAt = new Date().toISOString();

      person.voiceEmbedding = mergedVoice.embedding;
      person.voiceSampleCount = mergedVoice.sampleCount;
    }

    person.learnedAliases = nextLearnedAliases;
    person.speakingCues = nextSpeakingCues;
    person.recentTopics = nextRecentTopics;
    person.enrolledSermonIds = nextEnrolledIds;

    if (!dryRun) {
      await client.patch(person._id).set(patchFields).commit();
    }

    learnedSermons += 1;
    updatedPeople += 1;
    console.log(
      `  [memory] Learned from published sermon "${confirmed.title}" -> updated ${person.displayName} (voice samples: ${person.voiceSampleCount}, cues: ${person.speakingCues.length})`,
    );
  }

  return { updatedPeople, learnedSermons };
}
