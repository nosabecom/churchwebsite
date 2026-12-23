import type { LlmProvider } from "../llm/provider.js";
import type {
  AttributedContributor,
  ContributorRole,
  ContributorWindow,
  DirectoryPerson,
  SpeakerAttributionResult,
  TimedCue,
  VoiceMatchScore,
  YouTubeVideoCandidate,
} from "../types.js";
import { clamp, formatSeconds, normalizeForMatching } from "../utils/format.js";

export interface TextMatchScore {
  personId: string;
  displayName: string;
  score: number;
  matchedTerms: string[];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function personSearchTerms(person: DirectoryPerson): string[] {
  const terms = [person.displayName, person.name, ...person.aliases, ...person.learnedAliases]
    .map((term) => normalizeForMatching(term))
    .filter((term) => term.length >= 3);

  return [...new Set(terms)].sort((a, b) => b.length - a.length);
}

export function matchPeopleByText(
  text: string,
  people: readonly DirectoryPerson[],
): TextMatchScore[] {
  const normalized = normalizeForMatching(text);
  if (!normalized) return [];

  const results: TextMatchScore[] = [];
  for (const person of people) {
    const matchedTerms: string[] = [];
    for (const term of personSearchTerms(person)) {
      const pattern = new RegExp(`(?:^|\\s)${escapeRegex(term)}(?:$|\\s)`);
      if (pattern.test(normalized)) {
        matchedTerms.push(term);
      }
    }
    if (matchedTerms.length > 0) {
      const longestWords = Math.max(...matchedTerms.map((t) => t.split(" ").length));
      const score = longestWords >= 2 ? 0.86 : 0.65;
      results.push({
        personId: person._id,
        displayName: person.displayName,
        score,
        matchedTerms,
      });
    }
  }

  return results.sort((a, b) => b.score - a.score || b.matchedTerms.length - a.matchedTerms.length);
}

interface LlmGuestCueResponse {
  mentionedPreacherName?: string | null;
  isLikelyGuest?: boolean;
  evidence?: string;
}

export async function extractPreacherMentionFromIntro(options: {
  video: YouTubeVideoCandidate;
  introText: string;
  sermonOpeningText: string;
  people: readonly DirectoryPerson[];
  llm?: LlmProvider;
}): Promise<LlmGuestCueResponse | null> {
  if (!options.llm) return null;

  const directorySummary = options.people
    .map((p) => {
      const allAliases = [...new Set([...p.aliases, ...p.learnedAliases])];
      const details = [
        p.role || "Minister",
        allAliases.length ? `aliases: ${allAliases.join(", ")}` : undefined,
        p.speakingCues.length ? `speaking cues: ${p.speakingCues.slice(0, 4).join("; ")}` : undefined,
        p.recentTopics.length ? `recent topics: ${p.recentTopics.slice(0, 3).join(", ")}` : undefined,
      ]
        .filter(Boolean)
        .join(" | ");
      return `- ${p.displayName} (${details})`;
    })
    .join("\n");

  const systemPrompt = [
    "You identify who is introduced to preach the sermon at RCCG Cornerstone Assembly Saskatoon.",
    "Only use names explicitly spoken in the introduction, self-introduction, or YouTube title/description.",
    "Never guess a name that is not evidenced in the provided text. Return valid JSON only.",
  ].join(" ");

  const userPrompt = [
    `YouTube title: ${options.video.title}`,
    `YouTube description: ${options.video.description.slice(0, 600)}`,
    `Known Cornerstone directory:\n${directorySummary || "(empty)"}`,
    `Pre-sermon introduction window:\n${options.introText.slice(0, 2200) || "(none)"}`,
    `First 90s of sermon:\n${options.sermonOpeningText.slice(0, 1200) || "(none)"}`,
    "",
    'Return JSON: {"mentionedPreacherName": string | null, "isLikelyGuest": boolean, "evidence": string}',
  ].join("\n\n");

  try {
    return await options.llm.generateJson<LlmGuestCueResponse>({
      systemPrompt,
      userPrompt,
      temperature: 0,
    });
  } catch {
    return null;
  }
}

export interface AttributionInputs {
  video: YouTubeVideoCandidate;
  people: readonly DirectoryPerson[];
  introCues: readonly TimedCue[];
  sermonOpeningCues: readonly TimedCue[];
  primaryVoiceMatches: readonly VoiceMatchScore[];
  contributorWindows?: readonly ContributorWindow[];
  contributorVoiceMatches?: ReadonlyMap<number, readonly VoiceMatchScore[]>;
  llm?: LlmProvider;
}

/**
 * Pure multi-signal fusion combining local ONNX voice similarity + intro/title alias cues
 * + LLM guest speaker detection into a transparent confidence score and review status.
 */
export async function attributeSpeakersAndContributors(
  inputs: AttributionInputs,
): Promise<SpeakerAttributionResult> {
  const {
    video,
    people,
    introCues,
    sermonOpeningCues,
    primaryVoiceMatches,
    contributorWindows = [],
    contributorVoiceMatches,
    llm,
  } = inputs;

  const warnings: string[] = [];
  const introText = introCues.map((c) => c.text).join(" ");
  const openingText = sermonOpeningCues.map((c) => c.text).join(" ");
  const metadataText = `${video.title}\n${video.description}`;

  const metadataMatches = matchPeopleByText(metadataText, people);
  const introMatches = matchPeopleByText(`${introText}\n${openingText}`, people);

  const llmMention = await extractPreacherMentionFromIntro({
    video,
    introText,
    sermonOpeningText: openingText,
    people,
    llm,
  });

  const llmMatchedDirectory = llmMention?.mentionedPreacherName
    ? matchPeopleByText(llmMention.mentionedPreacherName, people)
    : [];

  // Score every person in the directory from all available signals.
  const scoreMap = new Map<
    string,
    {
      person: DirectoryPerson;
      voiceScore: number;
      textScore: number;
      reasons: string[];
    }
  >();

  const ensureEntry = (personId: string) => {
    const existing = scoreMap.get(personId);
    if (existing) return existing;
    const person = people.find((p) => p._id === personId);
    if (!person) return undefined;
    const created = { person, voiceScore: 0, textScore: 0, reasons: [] as string[] };
    scoreMap.set(personId, created);
    return created;
  };

  for (const match of primaryVoiceMatches.slice(0, 3)) {
    const entry = ensureEntry(match.personId);
    if (!entry) continue;
    entry.voiceScore = match.similarity;
    entry.reasons.push(`voice similarity ${match.similarity.toFixed(2)}`);
  }

  for (const match of metadataMatches.slice(0, 2)) {
    const entry = ensureEntry(match.personId);
    if (!entry) continue;
    entry.textScore = Math.max(entry.textScore, match.score);
    entry.reasons.push(`YouTube metadata matched "${match.matchedTerms[0]}"`);
  }

  for (const match of introMatches.slice(0, 2)) {
    const entry = ensureEntry(match.personId);
    if (!entry) continue;
    entry.textScore = Math.max(entry.textScore, match.score);
    entry.reasons.push(`sermon intro matched "${match.matchedTerms[0]}"`);
  }

  for (const match of llmMatchedDirectory.slice(0, 1)) {
    const entry = ensureEntry(match.personId);
    if (!entry) continue;
    entry.textScore = Math.max(entry.textScore, 0.88);
    entry.reasons.push(`intro named "${llmMention?.mentionedPreacherName}"`);
  }

  const ranked = [...scoreMap.values()]
    .map((entry) => {
      let combined = 0;
      if (entry.voiceScore > 0 && entry.textScore > 0) {
        // Both audio voiceprint and text agree -> very strong signal.
        combined = clamp(entry.voiceScore * 0.65 + entry.textScore * 0.35 + 0.08, 0, 0.99);
      } else if (entry.voiceScore > 0) {
        // Voiceprint-only match (typical for generic "Sunday Service" titles).
        combined = clamp(entry.voiceScore, 0, 0.95);
      } else {
        // Text-only match (e.g., caption-only fallback or un-enrolled minister).
        combined = clamp(entry.textScore * 0.9, 0, 0.85);
      }
      return { ...entry, combined: Number(combined.toFixed(2)) };
    })
    .sort((a, b) => b.combined - a.combined);

  const best = ranked[0];
  const second = ranked[1];

  // Check if an unrecognized guest speaker was explicitly named and conflicts with low voice similarity.
  const unrecognizedGuestName =
    llmMention?.mentionedPreacherName && llmMatchedDirectory.length === 0
      ? llmMention.mentionedPreacherName.trim()
      : undefined;

  let speakerPersonId: string | undefined;
  let speakerDisplayName: string | undefined;
  let confidence = best?.combined ?? 0;
  let reviewStatus: SpeakerAttributionResult["reviewStatus"] = "needs_speaker";
  let attributionSummary: string;

  if (unrecognizedGuestName && (!best || best.voiceScore < 0.72)) {
    confidence = 0.35;
    reviewStatus = "needs_speaker";
    attributionSummary = `Detected guest speaker "${unrecognizedGuestName}" (${llmMention?.evidence || "mentioned in sermon intro"}) not yet in People & Speakers directory.`;
    warnings.push(
      `Unrecognized guest speaker "${unrecognizedGuestName}" detected. Create or select a Person record in Studio before publishing.`,
    );
  } else if (best && best.combined >= 0.75) {
    speakerPersonId = best.person._id;
    speakerDisplayName = best.person.displayName;
    reviewStatus = "needs_review";
    attributionSummary = `Matched ${best.person.displayName} (confidence ${best.combined.toFixed(2)}: ${best.reasons.join("; ")}).`;

    if (second && best.combined - second.combined < 0.08) {
      warnings.push(
        `Close runner-up speaker: ${second.person.displayName} (${second.combined.toFixed(2)}). Please confirm preacher before publishing.`,
      );
      reviewStatus = "needs_speaker";
    }
  } else if (best && best.combined >= 0.55) {
    speakerPersonId = best.person._id;
    speakerDisplayName = best.person.displayName;
    reviewStatus = "needs_speaker";
    attributionSummary = `Tentative match: ${best.person.displayName} (confidence ${best.combined.toFixed(2)}: ${best.reasons.join("; ")}).`;
    warnings.push(
      `Low speaker confidence (${Math.round(best.combined * 100)}%). Confirm primary preacher in Sanity Studio before publishing.`,
    );
  } else {
    confidence = best?.combined ?? 0;
    reviewStatus = "needs_speaker";
    attributionSummary =
      people.length === 0
        ? "No people exist in the Sanity People & Speakers directory yet."
        : "Could not confidently match the preacher to an existing People & Speakers entry.";
    warnings.push("Primary preacher could not be auto-identified. Assign a speaker in Studio before publishing.");
  }

  // Attribute service contributors (worship lead, service host, prayer, announcements, etc.).
  const contributors: AttributedContributor[] = [];
  const seenContributorKeys = new Set<string>();

  contributorWindows.forEach((window, index) => {
    const voiceCandidates = contributorVoiceMatches?.get(index) ?? [];
    const textCandidates = matchPeopleByText(window.textSnippet, people);

    const bestVoice = voiceCandidates[0];
    const bestText = textCandidates[0];

    let chosenId: string | undefined;
    let chosenName: string | undefined;
    let chosenConfidence = 0;
    let note: string | undefined;

    if (bestVoice && bestText && bestVoice.personId === bestText.personId) {
      chosenId = bestVoice.personId;
      chosenName = bestVoice.displayName;
      chosenConfidence = clamp(bestVoice.similarity * 0.6 + bestText.score * 0.4 + 0.08, 0, 0.99);
      note = `Voice (${bestVoice.similarity.toFixed(2)}) + intro mention at ${formatSeconds(window.startSeconds)}`;
    } else if (bestVoice && bestVoice.similarity >= 0.72) {
      chosenId = bestVoice.personId;
      chosenName = bestVoice.displayName;
      chosenConfidence = bestVoice.similarity;
      note = `Matched by voice (${bestVoice.similarity.toFixed(2)}) at ${formatSeconds(window.startSeconds)}`;
    } else if (bestText && bestText.score >= 0.75) {
      chosenId = bestText.personId;
      chosenName = bestText.displayName;
      chosenConfidence = bestText.score;
      note = `Mentioned in service at ${formatSeconds(window.startSeconds)}`;
    }

    if (!chosenId || !chosenName || chosenConfidence < 0.7) return;
    if (window.role === "Preacher" && chosenId === speakerPersonId) return;

    const dedupeKey = `${chosenId}:${window.role}`;
    if (seenContributorKeys.has(dedupeKey)) return;
    seenContributorKeys.add(dedupeKey);

    contributors.push({
      personId: chosenId,
      displayName: chosenName,
      role: window.role as ContributorRole,
      timestampSeconds: window.startSeconds,
      confidence: Number(chosenConfidence.toFixed(2)),
      note,
    });
  });

  return {
    speakerPersonId,
    speakerDisplayName,
    confidence,
    reviewStatus,
    attributionSummary,
    suggestedGuestSpeaker: unrecognizedGuestName,
    contributors,
    warnings,
  };
}
