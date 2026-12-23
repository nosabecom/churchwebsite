import type { SanityClient } from "@sanity/client";

import type { LlmProvider } from "../llm/provider.js";
import { savePersonVoiceEmbedding, sermonVoiceprintId } from "../sanity/client.js";
import type { DirectoryPerson } from "../types.js";
import { isGenericSpeakerLabel, normalizeForMatching } from "../utils/format.js";
import { areVoiceModelsCompatible } from "./voice-matcher.js";

export interface ConfirmedSermonForMemory {
  _id: string;
  youtubeId: string;
  title: string;
  primaryScripture?: string;
  speakerId: string;
  openingTranscript: string;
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

/**
 * A learned alias must name someone specific, actually be spoken in this sermon, and neither
 * contain nor be part of a name that already belongs to someone else in the directory.
 */
export function isUsableLearnedAlias(
  alias: string,
  transcript: string,
  otherPeople: readonly DirectoryPerson[] = [],
): boolean {
  const normalized = normalizeForMatching(alias);
  const belongsToSomeoneElse = otherPeople.some((other) =>
    [other.name, other.displayName, ...other.aliases, ...other.learnedAliases].some((name) => {
      const otherNorm = normalizeForMatching(name);
      return (
        ` ${otherNorm} `.includes(` ${normalized} `) ||
        (otherNorm.length >= 4 &&
          !isGenericSpeakerLabel(otherNorm) &&
          ` ${normalized} `.includes(` ${otherNorm} `))
      );
    }),
  );
  return (
    normalized.length >= 4 &&
    alias.length <= 60 &&
    !isGenericSpeakerLabel(alias) &&
    !belongsToSomeoneElse &&
    ` ${normalizeForMatching(transcript)} `.includes(` ${normalized} `)
  );
}

interface RawMemoryDistillation {
  newAliases?: string[];
  speakingCues?: string[];
}

export async function distillSpeakerCuesFromSermon(options: {
  person: DirectoryPerson;
  sermon: ConfirmedSermonForMemory;
  otherPeople?: readonly DirectoryPerson[];
  llm?: LlmProvider;
}): Promise<{ newAliases: string[]; speakingCues: string[] }> {
  if (!options.llm || !options.sermon.openingTranscript.trim()) {
    return { newAliases: [], speakingCues: [] };
  }

  const systemPrompt = [
    "You maintain a factual memory of public speaking habits for RCCG Cornerstone Assembly Saskatoon.",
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
        .filter((s) => isUsableLearnedAlias(s, options.sermon.openingTranscript, options.otherPeople))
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
  sermonStartSeconds?: number;
  warnings?: string[];
  transcriptSegments?: Array<{ text?: string }>;
}

interface RawSermonVoiceprint {
  _id: string;
  voiceEmbedding?: number[];
  voiceEmbeddingModel?: string;
  analyzedSermonStartSeconds?: number;
}

const MEMORY_BATCH_SIZE = 50;

/**
 * Self-learning loop: walks every published (human-confirmed) sermon oldest-first and folds the
 * ones not learned yet into their speaker's memory. Cues, aliases, and topics go to the `person`
 * document; voice learning goes only to the private `voiceprint.<personId>` document.
 */
export async function syncConfirmedSpeakerMemory(options: {
  client: SanityClient;
  people: DirectoryPerson[];
  llm?: LlmProvider;
  dryRun?: boolean;
}): Promise<{ updatedPeople: number; learnedSermons: number }> {
  const { client, people, llm, dryRun = false } = options;
  if (people.length === 0) return { updatedPeople: 0, learnedSermons: 0 };

  const peopleById = new Map(people.map((p) => [p._id, p]));
  const updatedPersonIds = new Set<string>();
  let learnedSermons = 0;

  for (let start = 0; ; start += MEMORY_BATCH_SIZE) {
    const batch = await client.fetch<RawPublishedSermonMemoryRow[]>(
      `*[_type == "sermon" && site == "churchMain" && !(_id in path("drafts.**")) && defined(speaker._ref) && defined(youtubeId)] | order(publishedAt asc, _createdAt asc, _id asc) [$start...$end] {
        _id,
        youtubeId,
        title,
        primaryScripture,
        "speakerId": speaker._ref,
        sermonStartSeconds,
        "warnings": automation.warnings,
        transcriptSegments[0...3] { text }
      }`,
      { start, end: start + MEMORY_BATCH_SIZE },
    );
    const voiceprints = await client.fetch<RawSermonVoiceprint[]>(
      `*[_id in $voiceprintIds] { _id, voiceEmbedding, voiceEmbeddingModel, analyzedSermonStartSeconds }`,
      { voiceprintIds: batch.map((row) => sermonVoiceprintId(row._id)) },
    );
    const voiceprintsById = new Map(voiceprints.map((doc) => [doc._id, doc]));

    for (const row of batch) {
      const person = row.speakerId ? peopleById.get(row.speakerId) : undefined;
      if (!person || !row.youtubeId || !row.title) continue;

      // A concurrent Studio edit or a failed write must not stop the sync for everyone else. This
      // speaker is left alone until the next run, which reloads them and resumes in date order.
      try {
        const voiceprint = voiceprintsById.get(sermonVoiceprintId(row._id));
        const learnedVoice =
          voiceprint !== undefined &&
          (await learnVoice({ client, person, row, voiceprint, dryRun }));
        const learnedCues =
          !person.enrolledSermonIds.includes(row.youtubeId) &&
          (await learnCues({ client, person, people, row, llm, dryRun }));
        if (!learnedVoice && !learnedCues) continue;

        learnedSermons += 1;
        updatedPersonIds.add(person._id);
        console.log(
          `  [memory] Learned from published sermon "${row.title}" -> updated ${person.displayName} (voice samples: ${person.voiceSampleCount}, cues: ${person.speakingCues.length})`,
        );
      } catch (error) {
        console.warn(
          `  [memory] Deferred ${person.displayName} at "${row.title}": ${error instanceof Error ? error.message : String(error)}`,
        );
        peopleById.delete(person._id);
      }
    }

    if (batch.length < MEMORY_BATCH_SIZE) break;
  }

  return { updatedPeople: updatedPersonIds.size, learnedSermons };
}

async function learnVoice(options: {
  client: SanityClient;
  person: DirectoryPerson;
  row: RawPublishedSermonMemoryRow;
  voiceprint: RawSermonVoiceprint;
  dryRun: boolean;
}): Promise<boolean> {
  const { client, person, row, voiceprint, dryRun } = options;
  const enrolledIds = person.voiceEnrolledSermonIds ?? [];

  // The sample only represents the speaker if a reviewer kept the analyzed start time and nothing
  // flagged that window as singing, drama, or other non-sermon footage.
  const isTrustworthy =
    Boolean(voiceprint.voiceEmbedding?.length) &&
    row.sermonStartSeconds === voiceprint.analyzedSermonStartSeconds &&
    !(row.warnings ?? []).some((warning) => /non-sermon/i.test(warning));
  // Only people enrolled on purpose get a voiceprint, so guests are never profiled and an erased
  // voiceprint stays erased until someone adds reference clips again.
  const isOptedIn = Boolean(person.voiceEmbedding?.length) || person.voiceReferenceClips.length > 0;
  const shouldLearn = isTrustworthy && isOptedIn && !enrolledIds.includes(row.youtubeId!);

  if (shouldLearn) {
    const embedding = voiceprint.voiceEmbedding!;
    const isCompatible =
      !person.voiceEmbedding?.length ||
      (person.voiceEmbedding.length === embedding.length &&
        areVoiceModelsCompatible(person.voiceEmbeddingModel, voiceprint.voiceEmbeddingModel));
    if (!isCompatible) {
      // Kept on purpose: it becomes usable once this speaker is re-enrolled with the newer model.
      console.warn(
        `  [memory] Voice sample for "${row.title}" uses a different model than ${person.displayName}'s voiceprint; re-run enroll-voices.`,
      );
      return false;
    }

    const merged = mergeVoiceEmbedding(person.voiceEmbedding, person.voiceSampleCount, embedding);
    const model = voiceprint.voiceEmbeddingModel ?? person.voiceEmbeddingModel;
    const nextEnrolledIds = [...enrolledIds, row.youtubeId!];
    if (!dryRun) {
      await savePersonVoiceEmbedding(
        client,
        person._id,
        merged.embedding,
        model,
        merged.sampleCount,
        nextEnrolledIds,
      );
    }
    person.voiceEmbedding = merged.embedding;
    person.voiceSampleCount = merged.sampleCount;
    person.voiceEmbeddingModel = model;
    person.voiceEnrolledSermonIds = nextEnrolledIds;
  }

  // Learned or unusable: either way there is no reason to keep this biometric sample.
  if (!dryRun) await client.delete(voiceprint._id);
  return shouldLearn;
}

async function learnCues(options: {
  client: SanityClient;
  person: DirectoryPerson;
  people: readonly DirectoryPerson[];
  row: RawPublishedSermonMemoryRow;
  llm?: LlmProvider;
  dryRun: boolean;
}): Promise<boolean> {
  const { client, person, people, row, llm, dryRun } = options;
  const confirmed: ConfirmedSermonForMemory = {
    _id: row._id,
    youtubeId: row.youtubeId!,
    title: row.title!,
    primaryScripture: row.primaryScripture,
    speakerId: person._id,
    openingTranscript: (row.transcriptSegments ?? [])
      .map((s) => s.text?.trim() ?? "")
      .filter(Boolean)
      .join("\n"),
  };

  const distilled = await distillSpeakerCuesFromSermon({
    person,
    sermon: confirmed,
    otherPeople: people.filter((other) => other._id !== person._id),
    llm,
  });
  const topicLabel = confirmed.primaryScripture
    ? `${confirmed.title} (${confirmed.primaryScripture})`
    : confirmed.title;

  const memory = {
    learnedAliases: mergeUniqueBounded(person.learnedAliases, distilled.newAliases, 12),
    speakingCues: mergeUniqueBounded(person.speakingCues, distilled.speakingCues, 12),
    recentTopics: mergeUniqueBounded(person.recentTopics, [topicLabel], 8),
    enrolledSermonIds: [...new Set([...person.enrolledSermonIds, confirmed.youtubeId])],
  };

  if (!dryRun) {
    const patch = client
      .patch(person._id)
      .set({ ...memory, memoryUpdatedAt: new Date().toISOString() });
    const updated = await (person._rev ? patch.ifRevisionId(person._rev) : patch).commit();
    person._rev = updated._rev;
  }
  Object.assign(person, memory);
  return true;
}
