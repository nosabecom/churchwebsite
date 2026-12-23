import { stripOuterQuoteMarks } from "@churchwebsite/newsletters";

import type { LlmProvider } from "../llm/provider.js";
import type {
  DirectorySeries,
  ExtractedScripture,
  ExtractedSermonContent,
  ExtractedTranscriptSegment,
  TimedCue,
  YouTubeVideoCandidate,
} from "../types.js";
import { formatSeconds, normalizeForMatching } from "../utils/format.js";

/**
 * Checks whether a candidate quote appears verbatim in the sermon transcript
 * (case- and punctuation-insensitive so minor punctuation cleanup still verifies).
 */
export function isVerbatimInTranscript(quote: string, transcriptText: string): boolean {
  const quoteWords = toMatchWords(quote);
  if (quoteWords.length < 4) return false;
  return ` ${toMatchWords(transcriptText).join(" ")} `.includes(` ${quoteWords.join(" ")} `);
}

/** Normalized words with edge quote marks dropped, so matches always align to whole words. */
function toMatchWords(text: string): string[] {
  return normalizeForMatching(text)
    .split(" ")
    .map((word) => word.replace(/^'+|'+$/g, ""))
    .filter(Boolean);
}

/**
 * Fallback deterministic selector: finds a clean, mid-length sentence directly from the
 * sermon transcript when the LLM fails to return an exact verbatim substring.
 */
export function pickFallbackVerbatimQuote(transcriptText: string): string {
  const sentences = transcriptText
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 45 && s.length <= 210);

  if (sentences.length > 0) {
    return sentences[Math.floor(sentences.length / 3)] ?? sentences[0];
  }

  const flattened = transcriptText.replace(/\s+/g, " ").trim();
  // Cut unpunctuated captions at a word boundary so the fallback stays a verbatim word sequence.
  return flattened.length <= 180 ? flattened : flattened.slice(0, 181).replace(/\s+\S*$/, "");
}

/**
 * Groups sermon TimedCues into readable chaptered transcript segments anchored to real
 * sermon-relative timestamps (replacing hardcoded static timestamps).
 */
export function buildTimestampedTranscriptSegments(
  sermonCues: readonly TimedCue[],
  sermonStartSeconds: number,
  targetSegmentSeconds = 240,
  chapterHeadings: readonly { startSeconds: number; heading: string }[] = [],
): ExtractedTranscriptSegment[] {
  if (sermonCues.length === 0) return [];

  const segments: ExtractedTranscriptSegment[] = [];
  let currentStart = Math.max(0, Math.floor(sermonCues[0].startSeconds - sermonStartSeconds));
  let currentTexts: string[] = [];

  const flush = () => {
    const text = currentTexts.join(" ").replace(/\s+/g, " ").trim();
    if (!text) return;
    const matchedHeading = chapterHeadings.find(
      (chapter) => Math.abs(chapter.startSeconds - currentStart) <= 90,
    )?.heading;
    segments.push({
      startSeconds: currentStart,
      timestamp: formatSeconds(currentStart),
      heading: matchedHeading,
      text,
    });
  };

  for (const cue of sermonCues) {
    const relativeStart = Math.max(0, Math.floor(cue.startSeconds - sermonStartSeconds));
    if (currentTexts.length > 0 && relativeStart - currentStart >= targetSegmentSeconds) {
      flush();
      currentStart = relativeStart;
      currentTexts = [];
    }
    currentTexts.push(cue.text.trim());
  }
  flush();

  return segments;
}

interface RawExtractionResponse {
  title?: string;
  matchedSeriesTitle?: string | null;
  suggestedSeries?: string | null;
  primaryScripture?: string;
  summary?: string;
  quote?: string;
  keyScriptures?: Array<{
    reference?: string;
    note?: string;
    timestampSeconds?: number;
  }>;
  keyPoints?: string[];
  chapterHeadings?: Array<{
    startSeconds?: number;
    heading?: string;
  }>;
}

export async function extractGroundedSermonContent(options: {
  video: YouTubeVideoCandidate;
  sermonCues: readonly TimedCue[];
  sermonStartSeconds: number;
  seriesCatalog: readonly DirectorySeries[];
  llm: LlmProvider;
}): Promise<ExtractedSermonContent> {
  const { video, sermonCues, sermonStartSeconds, seriesCatalog, llm } = options;
  const warnings: string[] = [];

  const fullTranscriptText = sermonCues
    .map((cue) => cue.text.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (!fullTranscriptText) {
    throw new Error("Cannot extract sermon content from an empty sermon transcript.");
  }

  // Provide timestamped transcript lines relative to sermon start so the LLM cites accurate timestamps.
  const numberedTranscript = sermonCues
    .map((cue) => {
      const rel = Math.max(0, Math.floor(cue.startSeconds - sermonStartSeconds));
      return `[${formatSeconds(rel)} | ${rel}s] ${cue.text.trim()}`;
    })
    .join("\n");

  const activeSeriesList = seriesCatalog.map((s) => `- ${s.title}`).join("\n");

  const systemPrompt = [
    "You are the church editor for RCCG Cornerstone Assembly Saskatoon.",
    "Extract structured sermon notes STRICTLY grounded in the provided sermon transcript.",
    "Grounding & anti-slop writing rules:",
    "1. NEVER invent scriptures, quotes, points, or claims not actually spoken in the transcript.",
    "2. Write in clear, warm, direct human prose—the way a thoughtful church communications editor writes. NEVER use generic AI filler or clichés (ban phrases like 'delves into', 'in today's fast-paced world', 'serves as a powerful reminder', 'testament to', 'tapestry', 'navigating life's storms', 'unpacking', 'transformative journey').",
    "3. Reflect the preacher's actual phrasing, theology, concrete examples, and biblical focus.",
    "4. The `quote` MUST be an EXACT verbatim sentence or memorable line copied directly from the transcript (pick a line with real spiritual weight, not a greeting or housekeeping remark). Do not wrap it in quotation marks.",
    "5. Use the exact sermon title announced by the preacher (or from the YouTube title if specific) rather than generic labels like 'Sunday Service'.",
    "6. Only include scriptures in `keyScriptures` that were genuinely read or referenced in the sermon, with their sermon-relative timestampSeconds.",
    "7. Provide 3 to 5 crisp, specific `keyPoints` that capture the preacher's actual teaching—each point should be one clean sentence.",
    "8. Return valid JSON only.",
  ].join(" ");

  const userPrompt = [
    `Original YouTube title: ${video.title}`,
    `Service date: ${video.publishedAt}`,
    `Existing Sanity sermon series:\n${activeSeriesList || "(none yet)"}`,
    "",
    "Sermon transcript (timestamps are seconds from start of sermon):",
    numberedTranscript.slice(0, 95000),
    "",
    "Return JSON matching this exact shape:",
    JSON.stringify(
      {
        title: "Concise grounded sermon title (max 120 chars)",
        matchedSeriesTitle: "Exact title from Existing Sanity sermon series, or null",
        suggestedSeries: "Optional new series name if preacher explicitly named a series not listed, else null",
        primaryScripture: "Primary passage preached from (e.g. Matthew 7:24–27)",
        summary: "1–2 grounded sentences summarizing the message (max 280 chars)",
        quote: "Exact verbatim sentence copied from the sermon transcript (max 240 chars)",
        keyScriptures: [
          {
            reference: "Book Chapter:Verse",
            note: "Short grounded context note",
            timestampSeconds: 180,
          },
        ],
        keyPoints: ["Takeaway 1", "Takeaway 2", "Takeaway 3"],
        chapterHeadings: [
          { startSeconds: 0, heading: "Introduction & Opening Text" },
          { startSeconds: 480, heading: "Main Teaching Point" },
        ],
      },
      null,
      2,
    ),
  ].join("\n");

  const raw = await llm.generateJson<RawExtractionResponse>({
    systemPrompt,
    userPrompt,
    temperature: 0.1,
  });

  // Programmatic verbatim verification for pull quote.
  // Stored without outer quotation marks because the website adds its own.
  let quote = stripOuterQuoteMarks(raw.quote ?? "");
  if (!isVerbatimInTranscript(quote, fullTranscriptText)) {
    warnings.push(
      "LLM pull quote was not an exact substring of the transcript; replaced with a verified verbatim sentence.",
    );
    quote = stripOuterQuoteMarks(pickFallbackVerbatimQuote(fullTranscriptText));
  }

  const matchedSeries = raw.matchedSeriesTitle
    ? seriesCatalog.find(
        (item) =>
          normalizeForMatching(item.title) === normalizeForMatching(raw.matchedSeriesTitle ?? ""),
      )
    : undefined;

  const keyScriptures: ExtractedScripture[] = (raw.keyScriptures ?? [])
    .filter((item) => Boolean(item.reference?.trim() && item.note?.trim()))
    .map((item) => ({
      reference: item.reference!.trim().slice(0, 80),
      note: item.note!.trim().slice(0, 180),
      timestampSeconds:
        typeof item.timestampSeconds === "number" && item.timestampSeconds >= 0
          ? Math.floor(item.timestampSeconds)
          : undefined,
    }))
    .slice(0, 8);

  const keyPoints = (raw.keyPoints ?? [])
    .map((point) => point.trim())
    .filter(Boolean)
    .slice(0, 5);

  if (keyPoints.length === 0) {
    keyPoints.push((raw.summary?.trim() || quote).slice(0, 160));
  }

  const chapterHeadings = (raw.chapterHeadings ?? [])
    .filter((c) => typeof c.startSeconds === "number" && Boolean(c.heading?.trim()))
    .map((c) => ({
      startSeconds: Math.max(0, Math.floor(c.startSeconds!)),
      heading: c.heading!.trim().slice(0, 100),
    }));

  const transcriptSegments = buildTimestampedTranscriptSegments(
    sermonCues,
    sermonStartSeconds,
    240,
    chapterHeadings,
  );

  return {
    title: (raw.title?.trim() || video.title || "Sunday Message").slice(0, 140),
    seriesId: matchedSeries?._id,
    suggestedSeries: matchedSeries ? undefined : raw.suggestedSeries?.trim() || undefined,
    primaryScripture: (
      raw.primaryScripture?.trim() ||
      keyScriptures[0]?.reference ||
      "Scripture to confirm"
    ).slice(0, 100),
    summary: (raw.summary?.trim() || quote).slice(0, 320),
    quote: quote.slice(0, 320),
    keyScriptures,
    keyPoints,
    transcriptSegments,
    warnings,
  };
}
