import type { LlmProvider } from "../llm/provider.js";
import type {
  AttributedContributor,
  ContributorRole,
  ContributorWindow,
  DirectoryPerson,
  SpeakerAttributionResult,
  TimedCue,
  VisualSpeakerMatch,
  VoiceMatchScore,
  YouTubeVideoCandidate,
} from "../types.js";
import {
  clamp,
  formatSeconds,
  isGenericSpeakerLabel,
  normalizeForMatching,
} from "../utils/format.js";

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

const HONORIFIC_GRATITUDE_TRIGGER_RE =
  /\b(?:thank(?:s|ing)?\s+(?!god\b|jesus\b|the\s+lord\b|you\s+lord\b|you\s+jesus\b|you\s+god\b)|appreciate(?:d|s)?|grateful|honou?r(?:ing)?|privilege|opportunity|standing\s+in\s+for|on\s+behalf\s+of|greetings?\s+from|in\s+the\s+absence\s+of|are\s+away|is\s+away|travel(?:ing|ling)|daddy\s+and\s+mummy|mummy\s+and\s+daddy|our\s+senior\s+pastors?|for\s+inviting\s+me|for\s+this\s+platform|(?:thank|bless|praise)\s+(?:god|the\s+lord|jesus)\s+for\s+(?:the\s+life\s+of\s+|our\s+|pastors?|pst|minister|daddy|mummy|bishop|elder|deacon|brother|sister|reverend|rev)|recogni[sz]e\s+(?:our\s+)?(?:father|mother|senior\s+pastors?|pastors?|daddy|mummy))\b/i;

/** Triggers that follow the honored name ("Pastor Reuben is away") instead of preceding it. */
const ABSENCE_TRIGGER_RE = /^(?:is|are|travel)/i;

/** Phrases that explicitly name who is preaching; the words right after them must survive. */
const INTRODUCTION_PIVOT =
  "my\\s+name\\s+is|welcom(?:e|ing)|invit(?:e|ing)\\s+(?!me\\b)|introduc(?:e|ing)|put\\s+your\\s+hands\\s+together|our\\s+(?:guest\\s+)?(?:preacher|speaker)|bring(?:ing)?\\s+(?:us\\s+)?the\\s+word";
const INTRODUCTION_CLAUSE_RE = new RegExp(`^\\s*(?:${INTRODUCTION_PIVOT})`, "i");

/** Clause boundaries that still exist in unpunctuated auto-captions. */
const CLAUSE_PIVOT_RE = new RegExp(
  `(?=\\b(?:${INTRODUCTION_PIVOT}|today\\s+(?:we|i)\\b|let\\s+us\\b|open\\s+(?:your|our)\\s+bibles?\\b|turn\\s+with\\s+me\\b|good\\s+(?:morning|afternoon|evening)\\b|praise\\s+the\\s+lord\\b))`,
  "i",
);

function stripGratitudeFromClause(clause: string): string {
  const isIntroduction = INTRODUCTION_CLAUSE_RE.test(clause);
  let kept = "";
  let rest = clause;

  for (
    let match = HONORIFIC_GRATITUDE_TRIGGER_RE.exec(rest);
    match;
    match = HONORIFIC_GRATITUDE_TRIGGER_RE.exec(rest)
  ) {
    // Names can also come first ("Pastor Reuben, I thank you"), so drop a short lead-in too,
    // unless this clause is itself introducing the preacher.
    const lead = rest.slice(0, match.index);
    if (ABSENCE_TRIGGER_RE.test(match[0])) kept += lead.replace(/\S*.{0,40}$/, "");
    else kept += isIntroduction ? lead : lead.replace(/\S*.{0,80}$/, "");
    kept += " ";
    rest = rest.slice(match.index).replace(/^.{0,140}\S*/, "");
  }

  return kept + rest;
}

/**
 * Strips gratitude/honorific clauses where a visiting or mid-week speaker thanks the senior
 * pastors (e.g. "I want to thank Daddy and Mummy, Pastor Reuben and Pastor Toyin Adeleye, for
 * this privilege") so text matching does not misattribute the sermon to the pastors being thanked.
 * Each removal ends at a sentence boundary, a clear pivot phrase, or after ~140 characters, so an
 * unpunctuated caption block never loses the rest of its text.
 */
export function stripHonorificGratitudeMentions(text: string): string {
  return text
    .replace(/[^\S\n]+/g, " ")
    .replace(/\b(pst|ps|dr|min|rev|evang|bro|sis|mr|mrs)\./gi, "$1")
    .split(/[.!?\n]+/)
    .flatMap((sentence) => sentence.split(CLAUSE_PIVOT_RE))
    .map(stripGratitudeFromClause)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Only description lines that explicitly label the preacher count; boilerplate never does. */
export function extractLabeledPreacherLines(description: string): string {
  const labels =
    description.match(
      /\b(?<!\b(?:music|worship|praise|choir)\s)(?:speaker|preacher|minister(?:ing)?|message\s+by|taught\s+by|preached\s+by)\s*[:\-]\s*[^\n]+/gi,
    ) ?? [];
  return labels.join("\n");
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
    "Only use names explicitly spoken in the host introduction, self-introduction, or YouTube title/description.",
    "CRITICAL FOR RCCG CORNERSTONE: Guest and mid-week speakers routinely open by thanking or honoring the senior pastors (e.g., 'I thank Daddy and Mummy, Pastor Reuben and Pastor Toyin Adeleye, for this privilege', 'in the absence of Pastor Reuben', or 'Pastor mentioned last week'). NEVER return a pastor who is being thanked, honored, quoted, or noted as absent as mentionedPreacherName!",
    "Only return mentionedPreacherName when a host explicitly welcomes/introduces the preacher to the pulpit or the preacher explicitly introduces themselves.",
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
    const response = await options.llm.generateJson<LlmGuestCueResponse>({
      systemPrompt,
      userPrompt,
      temperature: 0,
    });
    // Models sometimes answer "Unknown" or "Guest Speaker" instead of null.
    return isGenericSpeakerLabel(response.mentionedPreacherName ?? "")
      ? { ...response, mentionedPreacherName: null }
      : response;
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
  visualMatch?: VisualSpeakerMatch;
  contributorWindows?: readonly ContributorWindow[];
  contributorVoiceMatches?: ReadonlyMap<number, readonly VoiceMatchScore[]>;
  llm?: LlmProvider;
}

/**
 * Pure multi-signal fusion combining local ONNX voice similarity + visual reference portrait
 * verification + intro/title alias cues + LLM guest speaker detection into a transparent
 * confidence score and review status.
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
    visualMatch,
    contributorWindows = [],
    contributorVoiceMatches,
    llm,
  } = inputs;

  const warnings: string[] = [];
  const introText = introCues.map((c) => c.text).join(" ");
  const openingText = sermonOpeningCues.map((c) => c.text).join(" ");

  const metadataMatches = matchPeopleByText(
    `${video.title}\n${extractLabeledPreacherLines(video.description)}`,
    people,
  );
  const introMatches = matchPeopleByText(
    `${stripHonorificGratitudeMentions(introText)}\n${stripHonorificGratitudeMentions(openingText)}`,
    people,
  );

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
      visualScore: number;
      /** Title, labeled description line, or LLM-confirmed introduction. */
      affirmativeTextScore: number;
      /** Name merely heard in the transcript, which may be a passing mention. */
      rawTranscriptTextScore: number;
      reasons: string[];
    }
  >();

  const ensureEntry = (personId: string) => {
    const existing = scoreMap.get(personId);
    if (existing) return existing;
    const person = people.find((p) => p._id === personId);
    if (!person) return undefined;
    const created = {
      person,
      voiceScore: 0,
      visualScore: 0,
      affirmativeTextScore: 0,
      rawTranscriptTextScore: 0,
      reasons: [] as string[],
    };
    scoreMap.set(personId, created);
    return created;
  };

  for (const match of primaryVoiceMatches.slice(0, 3)) {
    const entry = ensureEntry(match.personId);
    if (!entry) continue;
    entry.voiceScore = match.similarity;
    entry.reasons.push(`voice similarity ${match.similarity.toFixed(2)}`);
  }

  if (
    visualMatch?.verdict === "MATCHED" &&
    visualMatch.matchedPersonId &&
    visualMatch.confidence >= 0.7
  ) {
    const entry = ensureEntry(visualMatch.matchedPersonId);
    if (entry) {
      entry.visualScore = visualMatch.confidence;
      entry.reasons.push(
        `visual portrait match ${visualMatch.confidence.toFixed(2)} (${visualMatch.visualEvidence})`,
      );
    }
  }

  for (const match of metadataMatches.slice(0, 2)) {
    const entry = ensureEntry(match.personId);
    if (!entry) continue;
    entry.affirmativeTextScore = Math.max(entry.affirmativeTextScore, match.score);
    entry.reasons.push(`YouTube metadata matched "${match.matchedTerms[0]}"`);
  }

  for (const match of introMatches.slice(0, 2)) {
    const entry = ensureEntry(match.personId);
    if (!entry) continue;
    entry.rawTranscriptTextScore = Math.max(entry.rawTranscriptTextScore, match.score);
    entry.reasons.push(`sermon intro matched "${match.matchedTerms[0]}"`);
  }

  for (const match of llmMatchedDirectory.slice(0, 1)) {
    const entry = ensureEntry(match.personId);
    if (!entry) continue;
    entry.affirmativeTextScore = Math.max(entry.affirmativeTextScore, 0.88);
    entry.reasons.push(`intro named "${llmMention?.mentionedPreacherName}"`);
  }

  // Visual veto: if reference portrait comparison clearly saw a DIFFERENT preacher at the pulpit,
  // do not allow text-only intro mentions to misattribute to any checked portrait-bearing pastor.
  const visualVetoIds = new Set<string>(
    visualMatch?.verdict === "OTHER_SPEAKER" && visualMatch.confidence >= 0.7
      ? visualMatch.checkedPersonIds
      : [],
  );

  const ranked = [...scoreMap.values()]
    .filter((entry) => !(visualVetoIds.has(entry.person._id) && entry.voiceScore < 0.72))
    .map((entry) => {
      let combined = 0;
      const biometricScore = Math.max(entry.voiceScore, entry.visualScore);
      const textScore = Math.max(entry.affirmativeTextScore, entry.rawTranscriptTextScore);
      if (entry.voiceScore > 0 && entry.visualScore > 0) {
        combined = clamp(entry.voiceScore * 0.5 + entry.visualScore * 0.5 + 0.08, 0, 0.99);
      } else if (biometricScore > 0 && biometricScore < 0.65 && textScore > 0 && entry.affirmativeTextScore === 0) {
        // A weak resemblance plus a passing mention is not agreement, so it always needs a human.
        combined = Math.min(Math.max(biometricScore, textScore * 0.78), 0.68);
      } else if (biometricScore > 0 && textScore > 0) {
        // Biometric (voice or visual portrait) and text agree -> very strong signal.
        combined = clamp(biometricScore * 0.65 + textScore * 0.35 + 0.08, 0, 0.99);
      } else if (biometricScore > 0) {
        // Voiceprint-only or visual-portrait-only match (typical for generic "Sunday Service" titles).
        combined = clamp(biometricScore, 0, 0.95);
      } else if (entry.affirmativeTextScore > 0) {
        // Text-only match (e.g., caption-only fallback or un-enrolled minister).
        combined = clamp(textScore * 0.9, 0, 0.85);
      } else {
        // A name only heard in the transcript may be a passing mention, so it always needs a human.
        combined = Math.min(entry.rawTranscriptTextScore * 0.78, 0.68);
      }
      return { ...entry, combined: Number(combined.toFixed(2)) };
    })
    .sort((a, b) => b.combined - a.combined);

  const best = ranked[0];
  const second = ranked[1];

  // Check if an unrecognized guest speaker was explicitly named and conflicts with low voice/visual similarity.
  const unrecognizedGuestName =
    llmMention?.mentionedPreacherName && llmMatchedDirectory.length === 0
      ? llmMention.mentionedPreacherName.trim()
      : undefined;

  let speakerPersonId: string | undefined;
  let speakerDisplayName: string | undefined;
  let confidence = best?.combined ?? 0;
  let reviewStatus: SpeakerAttributionResult["reviewStatus"] = "needs_speaker";
  let attributionSummary: string;

  if (visualMatch?.verdict === "NON_SERMON" && visualMatch.confidence >= 0.7) {
    confidence = 0;
    reviewStatus = "needs_speaker";
    attributionSummary = `Visual check flagged non-sermon footage (${visualMatch.visualEvidence}).`;
    warnings.push(
      `Visual check inside the sermon slice showed non-sermon footage (${visualMatch.visualEvidence}). Verify sermonStartSeconds and speaker in Studio before publishing.`,
    );
  } else if (unrecognizedGuestName && (!best || Math.max(best.voiceScore, best.visualScore) < 0.72)) {
    confidence = 0.35;
    reviewStatus = "needs_speaker";
    attributionSummary = `Detected guest speaker "${unrecognizedGuestName}" (${llmMention?.evidence || "mentioned in sermon intro"}) not yet in People & Speakers directory.`;
    warnings.push(
      `Unrecognized guest speaker "${unrecognizedGuestName}" detected. Create or select a Person record in Studio before publishing.`,
    );
  } else if (visualVetoIds.size > 0 && !best) {
    confidence = 0;
    reviewStatus = "needs_speaker";
    attributionSummary = `Visual check confirmed pulpit speaker is not among enrolled reference portraits (${visualMatch?.visualEvidence}).`;
    warnings.push(
      `Visual check did not match any enrolled speaker portrait (${visualMatch?.visualEvidence}). Assign the correct minister in Studio before publishing.`,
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
