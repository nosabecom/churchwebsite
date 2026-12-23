import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { SanityClient } from "@sanity/client";

import { buildWhisperPrompt, GeminiAudioProvider, stitchChunkCues } from "../src/asr/provider.js";
import {
  attributeSpeakersAndContributors,
  extractLabeledPreacherLines,
  matchPeopleByText,
  stripHonorificGratitudeMentions,
} from "../src/attribution/speaker-attributor.js";
import {
  isUsableLearnedAlias,
  mergeUniqueBounded,
  mergeVoiceEmbedding,
  syncConfirmedSpeakerMemory,
} from "../src/attribution/speaker-memory.js";
import {
  averageNormalizedEmbeddings,
  cosineSimilarity,
  isAllowedPythonBin,
  rankVoiceMatches,
} from "../src/attribution/voice-matcher.js";
import {
  buildTimestampedTranscriptSegments,
  extractGroundedSermonContent,
  isVerbatimInTranscript,
  pickFallbackVerbatimQuote,
} from "../src/extraction/grounded-extractor.js";
import type { LlmProvider } from "../src/llm/provider.js";
import {
  createLlmProvidersFromEnv,
  GeminiLlmProvider,
  parseJsonObjectFromText,
} from "../src/llm/provider.js";
import {
  buildWhatsAppShareUrl,
  formatMarkdownSummary,
  notifyReviewers,
  writeStepSummary,
} from "../src/notify/reviewer-notifier.js";
import {
  buildStudioDocumentUrl,
  fetchPeopleDirectory,
  resolveUniqueSlug,
  savePersonVoiceEmbedding,
  writeSermonDraft,
  type WriteSermonDraftInputs,
} from "../src/sanity/client.js";
import {
  buildMinuteBuckets,
  selectServiceCues,
  validateSegmentationBounds,
} from "../src/segmentation/sermon-slicer.js";
import type { DirectoryPerson, PipelineDraftSummary, YouTubeVideoCandidate } from "../src/types.js";
import { classifyServiceType, extractYoutubeId, formatSeconds, slugifyTitle } from "../src/utils/format.js";
import { fetchWithRetry } from "../src/utils/http.js";
import { isSafePublicHttpsUrl } from "../src/utils/safe-url.js";
import { downloadAudioTrack } from "../src/youtube/audio-source.js";
import { parseJson3Captions, parseVttCaptions } from "../src/youtube/captions.js";
import {
  fetchChannelBackfillEntries,
  fetchChannelRssEntries,
  fetchPublicVideoMetadata,
  fetchVideoMetadata,
  getShortClipSkipReason,
  isEligibleServiceVideo,
  parseDateFromTitle,
  parseLiveStatusFromHtml,
  parseYouTubeRssFeed,
} from "../src/youtube/discovery.js";
import {
  segmentYouTubeVideoWithGemini,
  transcribeYouTubeRangeWithGemini,
  verifyPreacherVisuallyWithGemini,
} from "../src/youtube/gemini-youtube.js";

const samplePeople: DirectoryPerson[] = [
  {
    _id: "person-reuben",
    name: "Reuben Adeleye",
    honorific: "Pastor",
    displayName: "Pastor Reuben Adeleye",
    role: "Senior Pastor",
    ministryRoles: ["preacher"],
    isGuest: false,
    aliases: ["Pst. Reuben", "Pastor Adeleye", "Pastor Reuben"],
    learnedAliases: ["Daddy Reuben"],
    speakingCues: ["Opens by welcoming first-time visitors to Cornerstone Saskatoon"],
    recentTopics: ["Built on the Rock (Matthew 7:24–27)"],
    enrolledSermonIds: [],
    voiceReferenceClips: [],
    voiceEmbedding: [0.95, 0.25, 0.15, 0.1],
    voiceSampleCount: 2,
  },
  {
    _id: "person-toyin",
    name: "Toyin Adeleye",
    honorific: "Pastor",
    displayName: "Pastor Toyin Adeleye",
    role: "Assistant Pastor",
    ministryRoles: ["preacher", "host"],
    isGuest: false,
    aliases: ["Pst. Toyin", "Oluwatoyin Adeleye"],
    learnedAliases: [],
    speakingCues: [],
    recentTopics: [],
    enrolledSermonIds: [],
    voiceReferenceClips: [],
    voiceEmbedding: [0.1, 0.96, 0.2, 0.15],
    voiceSampleCount: 2,
  },
  {
    _id: "person-sarah",
    name: "Sarah Okafor",
    honorific: "Minister",
    displayName: "Minister Sarah Okafor",
    role: "Worship Lead",
    ministryRoles: ["worship"],
    isGuest: false,
    aliases: ["Minister Sarah"],
    learnedAliases: [],
    speakingCues: [],
    recentTopics: [],
    enrolledSermonIds: [],
    voiceReferenceClips: [],
    voiceEmbedding: [0.1, 0.15, 0.97, 0.1],
    voiceSampleCount: 1,
  },
];

const sampleVideo: YouTubeVideoCandidate = {
  youtubeId: "YuAT3ENdDq0",
  url: "https://www.youtube.com/watch?v=YuAT3ENdDq0",
  title: "Sunday Service | August 3, 2026",
  description: "Join RCCG Cornerstone Assembly in Saskatoon for Sunday worship.",
  publishedAt: "2026-08-03",
  durationSeconds: 6420,
  liveStatus: "was_live",
};

test("extracts YouTube IDs and classifies service types accurately", () => {
  assert.equal(extractYoutubeId("YuAT3ENdDq0"), "YuAT3ENdDq0");
  assert.equal(extractYoutubeId("https://www.youtube.com/watch?v=YuAT3ENdDq0&t=42s"), "YuAT3ENdDq0");
  assert.equal(extractYoutubeId("https://www.youtube.com/live/yD5P8YAu5VM?feature=share"), "yD5P8YAu5VM");
  assert.equal(extractYoutubeId("https://youtu.be/UqUJssLziVM"), "UqUJssLziVM");
  assert.throws(() => extractYoutubeId("not-a-valid-id"));

  assert.equal(classifyServiceType("Sunday Thanksgiving Service"), "Sunday Service");
  assert.equal(classifyServiceType("Mid-week Digging Deep Bible Study"), "Mid-week Service");
  assert.equal(classifyServiceType("Monthly Power Night Vigil"), "Power Night");
  assert.equal(classifyServiceType("Woman Excel Conference 2026"), "Special Service");
  assert.equal(classifyServiceType("Cornerstone Assembly Live", "2026-08-05"), "Mid-week Service");

  assert.equal(formatSeconds(2538), "42:18");
  assert.equal(formatSeconds(3725), "1:02:05");
  assert.equal(slugifyTitle("Built on the Rock: Part 1!"), "built-on-the-rock-part-1");
});

test("parses YouTube RSS feed and filters ineligible livestreams", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015">
      <entry>
        <yt:videoId>YuAT3ENdDq0</yt:videoId>
        <title>Sunday Service &amp; Communion</title>
        <published>2026-08-03T16:30:00+00:00</published>
      </entry>
    </feed>`;

  const entries = parseYouTubeRssFeed(xml);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].youtubeId, "YuAT3ENdDq0");
  assert.equal(entries[0].title, "Sunday Service & Communion");
  assert.equal(entries[0].publishedAt, "2026-08-03");

  assert.equal(isEligibleServiceVideo(sampleVideo).eligible, true);
  assert.equal(isEligibleServiceVideo({ ...sampleVideo, liveStatus: "is_live" }).eligible, false);
  assert.equal(isEligibleServiceVideo({ ...sampleVideo, durationSeconds: 180 }).eligible, false);

  // Nothing verified that this same-day stream finished: only an explicit target may proceed.
  const unverified = { ...sampleVideo, durationSeconds: 0, liveStatus: undefined };
  const nowMs = Date.parse("2026-08-03T22:00:00Z"); // Same Saskatoon day as publishedAt.
  assert.equal(isEligibleServiceVideo(unverified, { nowMs }).eligible, false);
  assert.equal(isEligibleServiceVideo(unverified, { allowUnverifiedMetadata: true }).eligible, true);
  assert.equal(
    isEligibleServiceVideo({ ...unverified, liveStatus: "is_upcoming" }, { allowUnverifiedMetadata: true })
      .eligible,
    false,
  );
});

test("parses json3 and VTT captions and stitches overlapping ASR chunks", () => {
  const json3 = JSON.stringify({
    events: [
      { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: "Good morning " }, { utf8: "church." }] },
      { tStartMs: 5000, dDurationMs: 3000, segs: [{ utf8: "Open to Matthew 7." }] },
    ],
  });
  const cues = parseJson3Captions(json3);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, "Good morning church.");

  const vtt = `WEBVTT

00:00:01.000 --> 00:00:04.000
Praise the Lord somebody.

00:01:02.500 --> 00:01:06.000
Let us open our Bibles.`;
  const vttCues = parseVttCaptions(vtt);
  assert.equal(vttCues.length, 2);
  assert.equal(vttCues[1].startSeconds, 62.5);

  const stitched = stitchChunkCues([
    {
      chunkStart: 1000,
      cues: [
        { startSeconds: 0, endSeconds: 10, text: "First segment." },
        { startSeconds: 896, endSeconds: 900, text: "Overlap tail." },
      ],
    },
    {
      chunkStart: 1895,
      cues: [
        { startSeconds: 1, endSeconds: 5, text: "Overlap tail." },
        { startSeconds: 6, endSeconds: 14, text: "Second chunk continues." },
      ],
    },
  ]);
  assert.equal(stitched.length, 3);
  assert.equal(stitched[2].text, "Second chunk continues.");
  assert.match(buildWhisperPrompt(["Pastor Reuben Adeleye"]), /Pastor Reuben Adeleye/);
});

test("buckets timeline and validates sermon segmentation bounds", () => {
  const buckets = buildMinuteBuckets([
    { startSeconds: 5, endSeconds: 20, text: "Opening prayer" },
    { startSeconds: 65, endSeconds: 95, text: "Worship song" },
  ]);
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0].startSeconds, 0);
  assert.equal(buckets[1].startSeconds, 60);

  const seg = validateSegmentationBounds(
    {
      serviceType: "Sunday Service",
      sermonStartSeconds: 2400,
      sermonEndSeconds: 5000,
      contributorWindows: [{ role: "Worship Lead", startSeconds: 600, endSeconds: 900, textSnippet: "Minister Sarah" }],
    },
    6420,
    "Sunday Service",
  );
  assert.equal(seg.sermonStartSeconds, 2400);
  assert.equal(seg.introStartSeconds, 2220);
  assert.equal(seg.contributorWindows.length, 1);
});

test("ranks voice embeddings and attributes regulars, contributors, and unrecognized guests", async () => {
  const avg = averageNormalizedEmbeddings([
    [0.94, 0.25, 0.14, 0.1],
    [0.96, 0.24, 0.16, 0.1],
  ]);
  assert.ok(cosineSimilarity(avg, samplePeople[0].voiceEmbedding!) > 0.99);

  const ranked = rankVoiceMatches(avg, samplePeople);
  assert.equal(ranked[0].personId, "person-reuben");

  assert.equal(matchPeopleByText("Let us welcome Pst. Reuben to the pulpit", samplePeople)[0].personId, "person-reuben");

  // Regular preacher matched by voice + intro + worship contributor.
  const regularResult = await attributeSpeakersAndContributors({
    video: sampleVideo,
    people: samplePeople,
    introCues: [{ startSeconds: 2350, endSeconds: 2390, text: "Please welcome Pastor Reuben to bring the word." }],
    sermonOpeningCues: [{ startSeconds: 2405, endSeconds: 2440, text: "Good morning Cornerstone Assembly." }],
    primaryVoiceMatches: ranked,
    contributorWindows: [
      { role: "Worship Lead", startSeconds: 600, endSeconds: 900, textSnippet: "Minister Sarah leading praise" },
    ],
  });
  assert.equal(regularResult.speakerPersonId, "person-reuben");
  assert.equal(regularResult.reviewStatus, "needs_review");
  assert.ok(regularResult.confidence >= 0.85);
  assert.equal(regularResult.contributors.length, 1);
  assert.equal(regularResult.contributors[0].personId, "person-sarah");

  // Unrecognized guest speaker -> held with needs_speaker and suggestedGuestSpeaker.
  const guestLlm: LlmProvider = {
    name: "stub",
    async generateJson<T>() {
      return {
        mentionedPreacherName: "Pastor David Olatunji",
        isLikelyGuest: true,
        evidence: "Introduced as guest minister from Calgary",
      } as T;
    },
  };

  const guestResult = await attributeSpeakersAndContributors({
    video: sampleVideo,
    people: samplePeople,
    introCues: [{ startSeconds: 2360, endSeconds: 2395, text: "Please welcome our guest Pastor David Olatunji." }],
    sermonOpeningCues: [{ startSeconds: 2400, endSeconds: 2430, text: "Thank you Saskatoon." }],
    primaryVoiceMatches: [{ personId: "person-reuben", displayName: "Pastor Reuben Adeleye", similarity: 0.41 }],
    llm: guestLlm,
  });
  assert.equal(guestResult.speakerPersonId, undefined);
  assert.equal(guestResult.reviewStatus, "needs_speaker");
  assert.equal(guestResult.suggestedGuestSpeaker, "Pastor David Olatunji");
});

test("enforces verbatim pull quotes and builds real timestamped transcript segments", async () => {
  const sermonCues = [
    {
      startSeconds: 2400,
      endSeconds: 2430,
      text: "Good morning church. Storms reveal foundations; they do not create them.",
    },
    {
      startSeconds: 2700,
      endSeconds: 2740,
      text: "Hearing becomes strength through practiced obedience every single day.",
    },
  ];

  assert.equal(
    isVerbatimInTranscript(
      "Storms reveal foundations; they do not create them.",
      sermonCues.map((c) => c.text).join(" "),
    ),
    true,
  );
  assert.equal(
    isVerbatimInTranscript(
      "This invented quote was never spoken in the sermon.",
      sermonCues.map((c) => c.text).join(" "),
    ),
    false,
  );

  const hallucinatingQuoteLlm: LlmProvider = {
    name: "stub",
    async generateJson<T>() {
      return {
        title: "Built on the Rock",
        matchedSeriesTitle: "Hope & Restoration",
        primaryScripture: "Matthew 7:24–27",
        summary: "A steady life is formed through practiced obedience to Jesus.",
        quote: "Completely fabricated quote not in transcript.",
        keyScriptures: [{ reference: "Matthew 7:24–27", note: "Wise and foolish builders", timestampSeconds: 30 }],
        keyPoints: ["Storms reveal foundations."],
        chapterHeadings: [{ startSeconds: 0, heading: "Foundations in the Storm" }],
      } as T;
    },
  };

  const extracted = await extractGroundedSermonContent({
    video: sampleVideo,
    sermonCues,
    sermonStartSeconds: 2400,
    seriesCatalog: [{ _id: "series-hope", title: "Hope & Restoration", active: true }],
    llm: hallucinatingQuoteLlm,
  });

  assert.equal(extracted.seriesId, "series-hope");
  assert.equal(extracted.warnings.length, 1);
  assert.equal(
    isVerbatimInTranscript(extracted.quote, sermonCues.map((c) => c.text).join(" ")),
    true,
  );
  assert.equal(extracted.transcriptSegments.length, 2);
  assert.equal(extracted.transcriptSegments[0].timestamp, "00:00");
  assert.equal(extracted.transcriptSegments[0].heading, "Foundations in the Storm");
  assert.equal(extracted.transcriptSegments[1].timestamp, "05:00");

  assert.deepEqual(parseJsonObjectFromText<{ ok: boolean }>("```json\n{\"ok\": true}\n```"), { ok: true });
  assert.equal(buildTimestampedTranscriptSegments([], 0).length, 0);
});

type StoredDoc = Record<string, any> & { _id: string; _rev?: string };

/** Minimal in-memory Sanity: enough mutation semantics to catch overwrites and stale revisions. */
function createFakeSanity(initial: StoredDoc[] = []) {
  const docs = new Map<string, StoredDoc>(initial.map((doc) => [doc._id, { _rev: "rev-0", ...doc }]));
  const patchedIds: string[] = [];
  let revision = 0;
  const store = (doc: StoredDoc) => {
    revision += 1;
    const stored = { ...doc, _rev: `rev-${revision}` };
    docs.set(doc._id, stored);
    return stored;
  };

  const client = {
    async fetch(query: string, params: Record<string, any> = {}) {
      const all = [...docs.values()];
      if (query.includes("$voiceprintIds")) {
        return all.filter((doc) => params.voiceprintIds.includes(doc._id));
      }
      if (query.includes('_type == "person"')) return all.filter((doc) => doc._type === "person");
      if (query.includes("defined(speaker._ref)")) {
        return all
          .filter((doc) => doc._type === "sermon" && !doc._id.startsWith("drafts."))
          .sort((x, y) => x.publishedAt.localeCompare(y.publishedAt))
          .slice(params.start, params.end)
          .map((doc) => ({ ...doc, speakerId: doc.speaker?._ref, warnings: doc.automation?.warnings }));
      }
      if (query.includes("slug.current == $slug")) {
        return all.some(
          (doc) =>
            doc.slug?.current === params.slug && ![params.draftId, params.publishedId].includes(doc._id),
        );
      }
      return all
        .filter(
          (doc) =>
            [params.publishedId, params.draftId].includes(doc._id) || doc.youtubeId === params.youtubeId,
        )
        .map((doc) => ({ ...doc, slug: doc.slug?.current, seriesRef: doc.series?._ref }));
    },
    async createIfNotExists(doc: StoredDoc) {
      return docs.get(doc._id) ?? store(doc);
    },
    async createOrReplace(doc: StoredDoc) {
      return store(doc);
    },
    async delete(id: string) {
      docs.delete(id);
    },
    patch(id: string) {
      let expectedRevision: string | undefined;
      let fields: Record<string, unknown> = {};
      let removed: string[] = [];
      const builder = {
        ifRevisionId(rev: string) {
          expectedRevision = rev;
          return builder;
        },
        set(value: Record<string, unknown>) {
          fields = value;
          return builder;
        },
        unset(value: string[]) {
          removed = value;
          return builder;
        },
        async commit() {
          const current = docs.get(id);
          if (!current) throw new Error(`Document ${id} not found`);
          if (expectedRevision && current._rev !== expectedRevision) {
            throw new Error(`Revision mismatch on ${id}`);
          }
          patchedIds.push(id);
          const next = { ...current, ...fields };
          for (const key of removed) delete next[key];
          return store(next);
        },
      };
      return builder;
    },
  };

  return { client: client as unknown as SanityClient, docs, patchedIds };
}

function draftInputs(
  client: SanityClient,
  overrides: Partial<WriteSermonDraftInputs> = {},
): WriteSermonDraftInputs {
  return {
    client,
    video: sampleVideo,
    segmentation: {
      serviceType: "Sunday Service",
      sermonStartSeconds: 2400,
      sermonEndSeconds: 4938,
      introStartSeconds: 2220,
      introEndSeconds: 2400,
      contributorWindows: [],
      rationale: "Found sermon start after worship.",
    },
    attribution: {
      speakerPersonId: "person-reuben",
      speakerDisplayName: "Pastor Reuben Adeleye",
      confidence: 0.91,
      reviewStatus: "needs_review",
      attributionSummary: "Voice similarity 0.91",
      contributors: [],
      warnings: [],
    },
    extracted: {
      title: "Built on the Rock",
      primaryScripture: "Matthew 7:24–27",
      summary: "Steady faith through obedience.",
      quote: "Storms reveal foundations; they do not create them.",
      keyScriptures: [{ reference: "Matthew 7:24–27", note: "Wise builder" }],
      keyPoints: ["Obey the word."],
      transcriptSegments: [{ startSeconds: 0, timestamp: "00:00", text: "Good morning church." }],
      warnings: [],
    },
    transcriptSource: "groq_whisper",
    ...overrides,
  };
}

const DRAFT_ID = "drafts.sermon-yt-YuAT3ENdDq0";

test("creates a new draft and keeps its voiceprint in a private document only", async () => {
  const { client, docs } = createFakeSanity();
  const summary = await writeSermonDraft(
    draftInputs(client, {
      detectedVoiceEmbedding: [0.1, 0.2],
      detectedVoiceModel: "model-a",
      studioBaseUrl: "https://studio.example.com",
    }),
  );

  assert.equal(summary.action, "created_draft");
  const draft = docs.get(DRAFT_ID)!;
  assert.equal(draft.slug.current, "built-on-the-rock");
  assert.equal(draft.automation.notificationStatus, "pending");
  assert.doesNotMatch(JSON.stringify(draft), /embedding/i);

  const voiceprint = docs.get("voiceprint.sermon-sermon-yt-YuAT3ENdDq0")!;
  assert.equal(voiceprint._type, "sermonDetectedVoiceprint");
  assert.equal(voiceprint.sermonId, "sermon-yt-YuAT3ENdDq0");
  assert.equal(voiceprint.analyzedSermonStartSeconds, 2400);
  assert.deepEqual(voiceprint.voiceEmbedding, [0.1, 0.2]);
});

test("never overwrites a draft that another run created concurrently", async () => {
  const { client, docs } = createFakeSanity();
  const racing = {
    ...client,
    fetch: async (query: string, params: Record<string, unknown>) => {
      const result = await (client.fetch as any)(query, params);
      // The competing run lands right after this run has looked for existing sermons.
      if (query.includes("youtubeId == $youtubeId")) {
        docs.set(DRAFT_ID, { _id: DRAFT_ID, title: "Other run", automation: { ingestedAt: "earlier" } });
      }
      return result;
    },
  } as unknown as SanityClient;

  const summary = await writeSermonDraft(
    draftInputs(racing, { detectedVoiceEmbedding: [0.1, 0.2] }),
  );
  assert.equal(summary.action, "skipped_existing");
  assert.equal(docs.get(DRAFT_ID)?.title, "Other run");
  assert.equal(docs.size, 1);
});

test("leaves locked, ignored, and ambiguous sermons alone", async () => {
  const locked = createFakeSanity([{ _id: DRAFT_ID, automation: { lockFromAutomation: true } }]);
  assert.equal(
    (await writeSermonDraft(draftInputs(locked.client, { force: true }))).action,
    "skipped_locked",
  );

  const ignored = createFakeSanity([{ _id: DRAFT_ID, automation: { reviewStatus: "ignored" } }]);
  assert.equal((await writeSermonDraft(draftInputs(ignored.client))).action, "skipped_ignored");

  const youtubeId = sampleVideo.youtubeId;
  const ambiguous = createFakeSanity([
    { _id: "manual-1", _type: "sermon", youtubeId },
    { _id: "drafts.manual-2", _type: "sermon", youtubeId },
  ]);
  assert.equal(
    (await writeSermonDraft(draftInputs(ambiguous.client, { force: true }))).action,
    "skipped_ambiguous",
  );
  assert.equal(ambiguous.docs.size, 2);
});

test("--force updates a manually created sermon in place and keeps reviewer-owned fields", async () => {
  const { client, docs } = createFakeSanity([
    {
      _id: "drafts.manual-uuid",
      _type: "sermon",
      youtubeId: sampleVideo.youtubeId,
      slug: { current: "reviewer-slug" },
      seo: { title: "Reviewer SEO" },
      series: { _ref: "series-manual" },
      speaker: { _ref: "person-wrong" },
    },
  ]);
  const inputs = draftInputs(client, { force: true });
  inputs.attribution = { ...inputs.attribution, speakerPersonId: undefined };

  const summary = await writeSermonDraft(inputs);
  assert.equal(summary.action, "updated_draft");
  assert.equal(summary.documentId, "drafts.manual-uuid");
  assert.equal(docs.has(DRAFT_ID), false);

  const updated = docs.get("drafts.manual-uuid")!;
  assert.equal(updated.title, "Built on the Rock");
  assert.equal(updated.slug.current, "reviewer-slug");
  assert.deepEqual(updated.seo, { title: "Reviewer SEO" });
  assert.equal(updated.series._ref, "series-manual");
  assert.equal(updated.speaker, undefined); // A speaker that no longer matches is not kept.

  // With only a published version, the new draft must still carry those fields over.
  const published = createFakeSanity([
    {
      _id: "manual-uuid",
      _type: "sermon",
      youtubeId: sampleVideo.youtubeId,
      slug: { current: "reviewer-slug" },
      seo: { title: "Reviewer SEO" },
      series: { _ref: "series-manual" },
    },
  ]);
  await writeSermonDraft(draftInputs(published.client, { force: true }));
  const draft = published.docs.get("drafts.manual-uuid")!;
  assert.deepEqual(draft.seo, { title: "Reviewer SEO" });
  assert.equal(draft.series._ref, "series-manual");
});

test("--force cannot clobber a draft edited in Studio at the same moment", async () => {
  const { client, docs } = createFakeSanity([
    { _id: DRAFT_ID, _type: "sermon", title: "Before", slug: { current: "before" } },
  ]);
  const racing = {
    ...client,
    fetch: async (query: string, params: Record<string, unknown>) => {
      const result = await (client.fetch as any)(query, params);
      const current = docs.get(DRAFT_ID)!;
      docs.set(DRAFT_ID, { ...current, title: "Reviewer edit", _rev: "studio-edit" });
      return result;
    },
  } as unknown as SanityClient;

  await assert.rejects(writeSermonDraft(draftInputs(racing, { force: true })), /Revision mismatch/);
  assert.equal(docs.get(DRAFT_ID)?.title, "Reviewer edit");
});

test("generated slugs avoid the archive page and always satisfy Studio validation", async () => {
  const taken = createFakeSanity([
    { _id: "a", slug: { current: "sunday-service" } },
    { _id: "b", slug: { current: "sunday-service-2026-08-03" } },
  ]);
  const slugFor = (client: SanityClient, title: string, id: string) =>
    resolveUniqueSlug(client, title, "2026-08-03", id, `drafts.${id}`);

  assert.equal(
    await slugFor(createFakeSanity().client, "Archive", "sermon-yt-abc"),
    "archive-2026-08-03",
  );
  for (const [id, suffix] of [
    ["sermon-yt-abcdefg_-A-", "a"],
    ["sermon-yt-abcdefg_-_-", "msg"],
  ]) {
    const slug = await slugFor(taken.client, "Sunday Service", id);
    assert.equal(slug, `sunday-service-2026-08-03-${suffix}`);
    assert.match(slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  }
});

const alertSummary: PipelineDraftSummary = {
  documentId: DRAFT_ID,
  youtubeId: "YuAT3ENdDq0",
  youtubeUrl: sampleVideo.url,
  title: "Built on the Rock",
  serviceType: "Sunday Service",
  publishedAt: "2026-08-03",
  sermonStartSeconds: 2400,
  duration: "42:18",
  speakerDisplayName: "Pastor Reuben Adeleye",
  speakerConfidence: 0.9,
  reviewStatus: "needs_review",
  transcriptSource: "gemini_audio",
  quote: "Storms reveal foundations.",
  contributors: [],
  warnings: [],
  action: "created_draft",
};

test("one failing recipient or channel never blocks the remaining alerts", async () => {
  const calls: string[] = [];
  const result = await notifyReviewers([alertSummary], {
    resendApiKey: "re_test",
    emailFrom: "alerts@rccgcornerstonesk.ca",
    emailTo: "broken@example.com, media@example.com",
    whatsappAccessToken: "wa_test",
    whatsappPhoneNumberId: "1234567890",
    whatsappRecipients: "+13065551234",
    webhookUrl: "https://hooks.example.com/review",
    retryDelayMs: 0,
    fetchImpl: async (input, init) => {
      const body = String(init?.body);
      const { hostname } = new URL(String(input));
      calls.push(`${hostname}${body.includes("broken@") ? "#broken" : ""}`);
      if (body.includes("broken@")) return new Response("bad address", { status: 422 });
      if (hostname === "graph.facebook.com") throw new TypeError("fetch failed");
      return new Response("{}", { status: 200 });
    },
  });

  assert.deepEqual([...new Set(calls)], [
    "api.resend.com#broken",
    "api.resend.com",
    "graph.facebook.com",
    "hooks.example.com",
  ]);
  assert.equal(result.attempted, true);
  assert.equal(result.delivered, true);
  assert.equal(result.errors.length, 2);
  assert.doesNotMatch(result.errors.join(" "), /broken@example\.com|13065551234/);

  const skipped = await notifyReviewers([{ ...alertSummary, action: "skipped_existing" }], {
    webhookUrl: "https://hooks.example.com/review",
    fetchImpl: async () => assert.fail("nothing to announce"),
  });
  assert.deepEqual(skipped, { attempted: false, delivered: false, errors: [] });
});

test("escapes untrusted model text in the run summary", () => {
  const markdown = formatMarkdownSummary([
    {
      ...alertSummary,
      title: "[Click me](https://evil.example)\n::error::injected",
      quote: "a | b\n## Heading",
      warnings: ["::add-mask::x"],
    },
  ]);
  assert.doesNotMatch(markdown, /\[Click me\]\(/);
  assert.doesNotMatch(markdown, /::/);
  assert.doesNotMatch(markdown, /^## Heading/m);
  assert.match(markdown, /a \\\| b/);
  // An unescaped ")" in the encoded share text would end the link early.
  assert.match(markdown, /\[Forward review card to WhatsApp\]\(https:\/\/wa\.me\/[^()\s]+\)$/m);
  assert.match(buildWhatsAppShareUrl(alertSummary), /^https:\/\/wa\.me\/\?text=/);
});

test("transcribes audio chunks via GeminiAudioProvider and tiers fast vs editorial models", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "gemini-audio-test-"));
  const chunkPath = path.join(tmpDir, "chunk-000.ogg");
  await writeFile(chunkPath, Buffer.from("fake-ogg-audio-bytes"));

  let capturedUrl = "";
  let capturedKey: string | null = null;
  let capturedBody = "";

  try {
    const provider = new GeminiAudioProvider({
      apiKey: "test-gemini-key",
      model: "gemini-3.8-flash",
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedKey = new Headers(init?.headers).get("x-goog-api-key");
        capturedBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        segments: [
                          { startSeconds: 2, endSeconds: 25, text: "Good morning Cornerstone Assembly." },
                          { startSeconds: 25, endSeconds: 50, text: "Open your Bibles to Matthew 7." },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    const result = await provider.transcribeChunks(
      [{ filePath: chunkPath, startSeconds: 2400, endSeconds: 3300 }],
      { speakerNames: ["Pastor Reuben Adeleye"] },
    );

    assert.equal(result.source, "gemini_audio");
    assert.match(capturedUrl, /models\/gemini-3\.8-flash:generateContent$/); // No ?key= in URLs.
    assert.equal(capturedKey, "test-gemini-key");
    assert.match(capturedBody, /audio\/ogg/);
    assert.match(capturedBody, /Pastor Reuben Adeleye/);
    assert.equal(result.cues.length, 2);
    assert.equal(result.cues[0].startSeconds, 2402);
    assert.equal(result.cues[1].text, "Open your Bibles to Matthew 7.");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }

  const llmEnvNames = [
    "GEMINI_API_KEY",
    "GROQ_API_KEY",
    "LLM_PROVIDER",
    "GEMINI_FAST_MODEL",
    "GEMINI_MODEL",
    "GEMINI_EDITORIAL_MODEL",
  ];
  const previousEnv = llmEnvNames.map((name) => [name, process.env[name]] as const);
  for (const name of llmEnvNames) delete process.env[name];
  process.env.GEMINI_API_KEY = "test-key";
  try {
    const pair = createLlmProvidersFromEnv();
    assert.equal(pair.fast.name, "gemini:gemini-3.8-flash");
    assert.equal(pair.editorial.name, "gemini:gemini-4-neon->gemini:gemini-3.8-flash");
  } finally {
    for (const [name, value] of previousEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("sends Nightmail review emails and updates speaker voice + cue memory cleanly", async () => {
  const requests: Array<{ url: string; headers: HeadersInit | undefined; body: string }> = [];
  const fakeSummary: PipelineDraftSummary = {
    documentId: "drafts.sermon-yt-tdOSnQMnvqM",
    youtubeId: "tdOSnQMnvqM",
    youtubeUrl: "https://www.youtube.com/watch?v=tdOSnQMnvqM",
    studioUrl: buildStudioDocumentUrl("https://studio.example.com/", "sermon-yt-tdOSnQMnvqM"),
    title: "Bring In The Sickle",
    serviceType: "Sunday Service",
    publishedAt: "2026-12-06",
    sermonStartSeconds: 2520,
    duration: "43:10",
    speakerDisplayName: "Pastor Reuben Adeleye",
    speakerConfidence: 0.92,
    reviewStatus: "needs_review",
    transcriptSource: "gemini_audio",
    quote: "Put in the sickle for the harvest is ripe.",
    contributors: [],
    warnings: [],
    action: "created_draft",
  };

  await notifyReviewers([fakeSummary], {
    nightmailApiKey: "nm_test_key",
    nightmailApiUrl: "",
    emailFrom: "Cornerstone Media <alerts@rccgcornerstonesk.ca>",
    emailTo: "media@rccgcornerstonesk.ca, pastor@rccgcornerstonesk.ca",
    emailReplyTo: "",
    whatsappAccessToken: "wa_test_token",
    whatsappPhoneNumberId: "9988776655",
    whatsappRecipients: "+1 (306) 555-0199",
    whatsappTemplateName: "sermon_review_ready",
    whatsappTemplateLang: "en_US",
    fetchImpl: async (input, init) => {
      requests.push({
        url: String(input),
        headers: init?.headers,
        body: String(init?.body ?? ""),
      });
      return new Response("{}", { status: 200 });
    },
  });

  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, "https://nightmail.dev/v1/emails/send");
  const nightmailBody0 = JSON.parse(requests[0].body) as Record<string, unknown>;
  assert.equal(nightmailBody0.to, "media@rccgcornerstonesk.ca");
  assert.deepEqual(nightmailBody0.replyTo, ["nosa@rccgcornerstonesk.ca"]);
  const nightmailHtml = String(nightmailBody0.html ?? "");
  assert.match(nightmailHtml, /href="https:\/\/studio\.example\.com\/intent\/edit\/id=sermon-yt-tdOSnQMnvqM;type=sermon\/"[^>]*>Edit this in Sanity<\/a>/);
  assert.equal(buildStudioDocumentUrl(undefined, "sermon-1"), undefined);
  assert.match(requests[1].body, /pastor@rccgcornerstonesk\.ca/);

  assert.equal(requests[2].url, "https://graph.facebook.com/v21.0/9988776655/messages");
  const waBody = JSON.parse(requests[2].body) as {
    to: string;
    type: string;
    template: {
      name: string;
      language: { code: string };
      components: Array<{ type: string; parameters: Array<{ text: string }> }>;
    };
  };
  assert.equal(waBody.to, "13065550199");
  assert.equal(waBody.type, "template");
  assert.equal(waBody.template.name, "sermon_review_ready");
  assert.equal(waBody.template.language.code, "en_US");
  assert.equal(waBody.template.components[0].parameters[0].text, "Bring In The Sickle");
  assert.equal(waBody.template.components[0].parameters[2].text, "Pastor Reuben Adeleye (92%)");

  // Speaker memory: rolling voice embedding stays L2-normalized and tracks sample count.
  const firstEnroll = mergeVoiceEmbedding(undefined, 0, [3, 4, 0, 0]);
  assert.equal(firstEnroll.sampleCount, 1);
  assert.ok(Math.abs(cosineSimilarity(firstEnroll.embedding, [0.6, 0.8, 0, 0]) - 1) < 1e-4);

  const blended = mergeVoiceEmbedding(firstEnroll.embedding, firstEnroll.sampleCount, [0.8, 0.6, 0, 0]);
  assert.equal(blended.sampleCount, 2);
  assert.ok(cosineSimilarity(blended.embedding, [0.7071, 0.7071, 0, 0]) > 0.999);

  // Speaker memory: deduplicates aliases & speaking cues case-insensitively and bounds size.
  const merged = mergeUniqueBounded(["Pst. Reuben", "Pastor Adeleye"], ["pst. reuben", "Daddy"], 3);
  assert.deepEqual(merged, ["pst. reuben", "Daddy", "Pastor Adeleye"]);
});

test("a portrait match confirms the speaker and non-sermon footage blocks attribution", async () => {
  // Visual portrait MATCHED confirms speaker cleanly even with zero voiceprint (YouTube-only CI mode).
  const visualMatchedResult = await attributeSpeakersAndContributors({
    video: sampleVideo,
    people: samplePeople,
    introCues: [],
    sermonOpeningCues: [{ startSeconds: 2400, endSeconds: 2450, text: "Praise the Lord church." }],
    primaryVoiceMatches: [],
    visualMatch: {
      matchedPersonId: "person-toyin",
      matchedDisplayName: "Pastor Toyin Adeleye",
      verdict: "MATCHED",
      confidence: 0.92,
      visualEvidence: "Clearly matches Pastor Toyin Adeleye reference portrait at the lectern.",
      checkedPersonIds: ["person-reuben", "person-toyin"],
    },
  });
  assert.equal(visualMatchedResult.speakerPersonId, "person-toyin");
  assert.equal(visualMatchedResult.reviewStatus, "needs_review");
  assert.ok(visualMatchedResult.confidence >= 0.9);

  // Visual portrait NON_SERMON blocks attribution and warns to verify sermonStartSeconds.
  const nonSermonResult = await attributeSpeakersAndContributors({
    video: sampleVideo,
    people: samplePeople,
    introCues: [{ startSeconds: 2350, endSeconds: 2390, text: "Pastor Toyin Adeleye" }],
    sermonOpeningCues: [],
    primaryVoiceMatches: [{ personId: "person-toyin", displayName: "Pastor Toyin Adeleye", similarity: 0.88 }],
    visualMatch: {
      verdict: "NON_SERMON",
      confidence: 0.94,
      visualEvidence: "Four choir members singing worship lyrics on stage.",
      checkedPersonIds: ["person-reuben", "person-toyin"],
    },
  });
  assert.equal(nonSermonResult.speakerPersonId, undefined);
  assert.equal(nonSermonResult.reviewStatus, "needs_speaker");
  assert.ok(nonSermonResult.warnings.some((w) => /non-sermon footage/i.test(w)));
});

test("verifyPreacherVisuallyWithGemini fetches Sanity portraits and validates matched personId", async () => {
  const peopleWithPhotos: DirectoryPerson[] = [
    { ...samplePeople[0], photoUrl: "https://cdn.sanity.io/images/qd5xjyx2/production/reuben.jpg" },
    { ...samplePeople[1], photoUrl: "https://cdn.sanity.io/images/qd5xjyx2/production/toyin.jpg" },
  ];
  const fakeJpeg = new Uint8Array(600).fill(0xff);
  const fetchedUrls: string[] = [];
  let geminiPayload = "";

  const matched = await verifyPreacherVisuallyWithGemini({
    youtubeUrl: sampleVideo.url,
    sermonStartSeconds: 2400,
    sermonEndSeconds: 4800,
    people: peopleWithPhotos,
    apiKey: "test-gemini-key",
    model: "gemini-3.8-flash",
    fetchImpl: async (input, init) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.startsWith("https://cdn.sanity.io/")) {
        return new Response(fakeJpeg, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      geminiPayload = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      matchedPersonId: "person-toyin",
                      matchedDisplayName: "Pastor Toyin Adeleye",
                      verdict: "MATCHED",
                      confidence: 0.93,
                      visualEvidence: "Matches Reference Portrait #2 (Pastor Toyin Adeleye).",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    },
  });

  assert.equal(fetchedUrls.length, 3);
  assert.match(fetchedUrls[0], /reuben\.jpg\?w=384&h=384&fit=crop&fm=jpg$/);
  assert.match(fetchedUrls[1], /toyin\.jpg\?w=384&h=384&fit=crop&fm=jpg$/);
  assert.match(geminiPayload, /inlineData/);
  assert.match(geminiPayload, /MEDIA_RESOLUTION_MEDIUM/);
  assert.equal(matched?.verdict, "MATCHED");
  assert.equal(matched?.matchedPersonId, "person-toyin");
  assert.deepEqual(matched?.checkedPersonIds, ["person-reuben", "person-toyin"]);

  // Hallucinated personId not in loadedPortraits downgrades safely to UNCLEAR.
  const hallucinated = await verifyPreacherVisuallyWithGemini({
    youtubeUrl: sampleVideo.url,
    sermonStartSeconds: 2400,
    sermonEndSeconds: 4800,
    people: peopleWithPhotos,
    apiKey: "test-gemini-key",
    model: "gemini-3.8-flash",
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.startsWith("https://cdn.sanity.io/")) {
        return new Response(fakeJpeg, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      matchedPersonId: "person-hallucinated",
                      verdict: "MATCHED",
                      confidence: 0.91,
                      visualEvidence: "Unknown ID",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    },
  });
  assert.equal(hallucinated?.verdict, "UNCLEAR");
  assert.equal(hallucinated?.matchedPersonId, undefined);
});

test("reads voiceprints from private documents and never writes them to the public person", async () => {
  const { client, docs, patchedIds } = createFakeSanity([
    { _id: "person-reuben", _rev: "rev-p", _type: "person", name: "Reuben Adeleye", honorific: "Pastor" },
    {
      _id: "voiceprint.person-reuben",
      voiceEmbedding: [1, 0],
      voiceSampleCount: 4,
      voiceEmbeddingModel: "model-a",
      voiceEnrolledSermonIds: ["old"],
    },
  ]);

  const [person] = await fetchPeopleDirectory(client);
  assert.equal(person._rev, "rev-p");
  assert.deepEqual(person.voiceEmbedding, [1, 0]);
  assert.equal(person.voiceSampleCount, 4);

  await savePersonVoiceEmbedding(client, "person-reuben", [0, 1], "model-b", 3);
  const voiceprint = docs.get("voiceprint.person-reuben")!;
  assert.deepEqual(voiceprint.voiceEmbedding, [0, 1]);
  assert.deepEqual(voiceprint.voiceEnrolledSermonIds, []); // Re-enrollment restarts learning.
  assert.deepEqual(patchedIds, []);
  assert.equal(docs.get("person-reuben")?._rev, "rev-p");
});

function speaker(overrides: Partial<DirectoryPerson> = {}): DirectoryPerson {
  return { ...samplePeople[0], learnedAliases: [], recentTopics: [], enrolledSermonIds: [], ...overrides };
}

function publishedSermon(index: number, overrides: Record<string, unknown> = {}): StoredDoc {
  const day = new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
  return {
    _id: `sermon-${index}`,
    _type: "sermon",
    youtubeId: `video-${index}`,
    title: `Sermon ${index}`,
    publishedAt: day,
    sermonStartSeconds: 2400,
    speaker: { _ref: "person-reuben" },
    transcriptSegments: [{ text: "Good morning. They call me Baba Reuben here." }],
    ...overrides,
  };
}

test("speaker memory learns every published sermon in date order across batches", async (t) => {
  t.mock.method(console, "log", () => {});
  const { client, docs } = createFakeSanity([
    { _id: "person-reuben", _rev: "rev-p", _type: "person" },
    ...Array.from({ length: 120 }, (_, index) => publishedSermon(index)),
  ]);
  const person = speaker({ _rev: "rev-p" });
  const result = await syncConfirmedSpeakerMemory({ client, people: [person] });

  assert.deepEqual(result, { updatedPeople: 1, learnedSermons: 120 });
  const saved = docs.get("person-reuben")!;
  assert.equal(saved.enrolledSermonIds.length, 120);
  assert.equal(saved.recentTopics.length, 8);
  assert.equal(saved.recentTopics[0], "Sermon 119");
  assert.equal(saved.recentTopics[7], "Sermon 112");
  assert.deepEqual(await syncConfirmedSpeakerMemory({ client, people: [person] }), {
    updatedPeople: 0,
    learnedSermons: 0,
  });
});

test("speaker memory only blends trustworthy voice samples and then deletes them", async () => {
  const sample = (id: number, overrides: Record<string, unknown> = {}): StoredDoc => ({
    _id: `voiceprint.sermon-sermon-${id}`,
    voiceEmbedding: [0, 1, 0, 0],
    voiceEmbeddingModel: "model-a.onnx",
    analyzedSermonStartSeconds: 2400,
    ...overrides,
  });
  const { client, docs } = createFakeSanity([
    { _id: "person-reuben", _rev: "rev-p", _type: "person" },
    publishedSermon(1),
    publishedSermon(2, { sermonStartSeconds: 3000 }), // Reviewer moved the start time.
    publishedSermon(3, { automation: { warnings: ["Visual check showed non-sermon footage."] } }),
    publishedSermon(4),
    sample(1),
    sample(2),
    sample(3),
    sample(4, { voiceEmbeddingModel: "model-b" }),
  ]);
  const person = speaker({ _rev: "rev-p", voiceEmbedding: [1, 0, 0, 0], voiceSampleCount: 1, voiceEmbeddingModel: "model-a" });
  await syncConfirmedSpeakerMemory({ client, people: [person] });

  const voiceprint = docs.get("voiceprint.person-reuben")!;
  assert.equal(voiceprint.voiceSampleCount, 2);
  assert.deepEqual(voiceprint.voiceEnrolledSermonIds, ["video-1"]);
  assert.deepEqual(voiceprint.voiceEmbedding, [0.707107, 0.707107, 0, 0]);
  assert.doesNotMatch(JSON.stringify(docs.get("person-reuben")), /voiceEmb|voiceSample/);

  assert.equal(docs.has("voiceprint.sermon-sermon-1"), false);
  assert.equal(docs.has("voiceprint.sermon-sermon-2"), false);
  assert.equal(docs.has("voiceprint.sermon-sermon-3"), false);
  assert.equal(docs.has("voiceprint.sermon-sermon-4"), true); // Usable after re-enrollment.
});

test("speaker memory never creates a voiceprint for someone who is not enrolled", async () => {
  const learn = async (voiceReferenceClips: DirectoryPerson["voiceReferenceClips"]) => {
    const { client, docs } = createFakeSanity([
      { _id: "person-reuben", _rev: "rev-p", _type: "person" },
      publishedSermon(1),
      {
        _id: "voiceprint.sermon-sermon-1",
        voiceEmbedding: [0, 1, 0, 0],
        voiceEmbeddingModel: "model-a",
        analyzedSermonStartSeconds: 2400,
      },
    ]);
    const person = speaker({ _rev: "rev-p", voiceEmbedding: undefined, voiceSampleCount: 0, voiceReferenceClips });
    await syncConfirmedSpeakerMemory({ client, people: [person] });
    assert.equal(docs.has("voiceprint.sermon-sermon-1"), false);
    return docs.has("voiceprint.person-reuben");
  };

  assert.equal(await learn([]), false);
  assert.equal(await learn([{ youtubeId: "YuAT3ENdDq0", startSeconds: 0, endSeconds: 30 }]), true);
});

test("speaker memory defers to a concurrent Studio edit of the person", async () => {
  const { client, docs } = createFakeSanity([
    { _id: "person-reuben", _rev: "edited-in-studio", _type: "person", role: "New role" },
    publishedSermon(1),
  ]);
  const person = speaker({ _rev: "rev-before-edit" });
  const result = await syncConfirmedSpeakerMemory({ client, people: [person] });
  assert.equal(result.learnedSermons, 0);
  assert.equal(docs.get("person-reuben")?._rev, "edited-in-studio");
  assert.deepEqual(person.enrolledSermonIds, []); // Still pending, so the next run retries it.
});

test("learned aliases must be specific and spoken in the sermon", () => {
  const transcript = "Good morning, our pastor is here. They call me Baba Reuben.";
  assert.equal(isUsableLearnedAlias("Baba Reuben", transcript), true);
  assert.equal(isUsableLearnedAlias("our pastor", transcript), false);
  assert.equal(isUsableLearnedAlias("Apostle Reuben", transcript), false);
  assert.equal(isUsableLearnedAlias("Reu", "Reu"), false);
});

test("never learns an alias that belongs to someone else in the directory", async () => {
  const { client, docs } = createFakeSanity([
    { _id: "person-toyin", _rev: "rev-t", _type: "person" },
    publishedSermon(1, {
      speaker: { _ref: "person-toyin" },
      transcriptSegments: [{ text: "Pastor Reuben greets you. They call me Mama Toyin." }],
    }),
  ]);
  await syncConfirmedSpeakerMemory({
    client,
    people: [samplePeople[0], { ...samplePeople[1], _rev: "rev-t" }],
    llm: {
      name: "stub",
      generateJson: async <T>() => ({ newAliases: ["Pastor Reuben", "Mama Toyin"] }) as T,
    },
  });
  assert.deepEqual(docs.get("person-toyin")?.learnedAliases, ["Mama Toyin"]);

  // Also when the other person's profile only lists the full name.
  const noAliases = { ...samplePeople[0], aliases: [], learnedAliases: [] };
  assert.equal(isUsableLearnedAlias("Pastor Reuben", "Pastor Reuben greets you", [noAliases]), false);
});

test("never compares voiceprints that came from different models", () => {
  const people = [
    { ...samplePeople[0], voiceEmbeddingModel: "model-a.onnx" },
    { ...samplePeople[1], voiceEmbeddingModel: "model-b" },
  ];
  assert.deepEqual(
    rankVoiceMatches([1, 0, 0, 0], people, "model-a").map((match) => match.personId),
    ["person-reuben"],
  );
  assert.equal(rankVoiceMatches([1, 0, 0, 0], people).length, 2);
});

test("strips gratitude from unpunctuated captions without losing the rest of the transcript", () => {
  const captions =
    "i want to thank daddy and mummy pastor reuben and pastor toyin adeleye for this great privilege " +
    "my name is david olatunji today we are looking at mark chapter 4";
  const stripped = stripHonorificGratitudeMentions(captions);
  assert.doesNotMatch(stripped, /reuben|toyin/i);
  assert.match(stripped, /my name is david olatunji today we are looking at mark chapter 4/);

  // Without any pivot phrase, only a bounded window is removed.
  const filler = "the kingdom of heaven is like a mustard seed ".repeat(20);
  const longBlock = stripHonorificGratitudeMentions(`thank you pastor reuben ${filler}`);
  assert.doesNotMatch(longBlock, /reuben/i);
  assert.ok(longBlock.length > filler.length - 160);

  // Abbreviated titles are not sentence boundaries, and absence notices name who is NOT preaching.
  assert.doesNotMatch(
    stripHonorificGratitudeMentions("I thank Pst. Reuben and Pst. Toyin for this platform."),
    /reuben|toyin/i,
  );
  assert.equal(
    stripHonorificGratitudeMentions("Pastor Reuben is away this week so please welcome Minister Sarah"),
    "welcome Minister Sarah",
  );
  // A host's own introduction survives even when it is phrased as an honor.
  assert.match(
    stripHonorificGratitudeMentions("It is my honour and privilege to welcome Pastor Reuben."),
    /welcome Pastor Reuben/,
  );
});

test("text attribution ignores thanked pastors, boilerplate, and placeholder names", async () => {
  const base = {
    people: samplePeople,
    introCues: [],
    sermonOpeningCues: [],
    primaryVoiceMatches: [],
  };

  // The gratitude filter covers the introduction window too, not only the sermon opening.
  const thankedInIntro = await attributeSpeakersAndContributors({
    ...base,
    video: sampleVideo,
    introCues: [
      { startSeconds: 2300, endSeconds: 2380, text: "we want to thank pastor reuben adeleye for the opening prayer" },
    ],
  });
  assert.equal(thankedInIntro.speakerPersonId, undefined);

  const boilerplate = "Cornerstone is led by Pastor Reuben Adeleye.\nMusic Minister: Sarah Okafor";
  assert.equal(extractLabeledPreacherLines(boilerplate), "");
  const fromBoilerplate = await attributeSpeakersAndContributors({
    ...base,
    video: { ...sampleVideo, description: boilerplate },
  });
  assert.equal(fromBoilerplate.speakerPersonId, undefined);

  const fromLabel = await attributeSpeakersAndContributors({
    ...base,
    video: { ...sampleVideo, description: `${boilerplate}\nSpeaker: Pastor Toyin Adeleye` },
  });
  assert.equal(fromLabel.speakerPersonId, "person-toyin");

  for (const placeholder of ["Unknown", "N/A", "Guest Speaker", "the pastor"]) {
    const result = await attributeSpeakersAndContributors({
      ...base,
      video: sampleVideo,
      llm: {
        name: "stub",
        generateJson: async <T>() => ({ mentionedPreacherName: placeholder }) as T,
      },
    });
    assert.equal(result.suggestedGuestSpeaker, undefined, placeholder);
  }

  const yoruba = { ...samplePeople[0], name: "Adébáyọ̀ Ògúnlésí", displayName: "Adébáyọ̀ Ògúnlésí" };
  assert.equal(matchPeopleByText("please welcome adebayo ogunlesi", [yoruba]).length, 1);
});

test("a visual veto rejects checked pastors but keeps ministers who had no portrait", async () => {
  const attribute = (text: string) => attributeSpeakersAndContributors({
    video: sampleVideo,
    people: samplePeople,
    introCues: [{ startSeconds: 2350, endSeconds: 2390, text }],
    sermonOpeningCues: [],
    primaryVoiceMatches: [],
    visualMatch: {
      verdict: "OTHER_SPEAKER",
      confidence: 0.9,
      visualEvidence: "Not in the reference portraits.",
      checkedPersonIds: ["person-reuben", "person-toyin"],
    },
  });
  const unchecked = await attribute("Please welcome Minister Sarah Okafor.");
  assert.equal(unchecked.speakerPersonId, "person-sarah");

  const vetoed = await attribute("We welcome Pastor Reuben to the pulpit.");
  assert.equal(vetoed.speakerPersonId, undefined);
  assert.equal(vetoed.reviewStatus, "needs_speaker");
  assert.ok(vetoed.warnings.some((w) => /enrolled speaker portrait/i.test(w)));
});

test("a passing transcript mention alone never reaches needs_review", async () => {
  const attribute = (overrides: Partial<Parameters<typeof attributeSpeakersAndContributors>[0]> = {}) =>
    attributeSpeakersAndContributors({
      video: sampleVideo,
      people: samplePeople,
      introCues: [],
      sermonOpeningCues: [
        {
          startSeconds: 2400,
          endSeconds: 2430,
          text: "As Pastor Reuben taught us last week faith comes by hearing",
        },
      ],
      primaryVoiceMatches: [],
      ...overrides,
    });

  const mentionOnly = await attribute();
  assert.ok(mentionOnly.confidence > 0 && mentionOnly.confidence < 0.75);
  assert.equal(mentionOnly.reviewStatus, "needs_speaker");
  assert.ok(mentionOnly.warnings.some((w) => /low speaker confidence/i.test(w)));

  // The same name in the title is an affirmative signal.
  const titled = await attribute({
    video: { ...sampleVideo, title: "Faith Comes by Hearing | Pastor Reuben Adeleye" },
  });
  assert.equal(titled.speakerPersonId, "person-reuben");
  assert.equal(titled.reviewStatus, "needs_review");
});

test("strips thanks to God for a pastor but keeps ordinary thanks to God", () => {
  assert.equal(
    stripHonorificGratitudeMentions(
      "I thank God for the life of Pastor Reuben Adeleye. Open your Bibles to Mark 4.",
    ),
    "Open your Bibles to Mark 4",
  );
  for (const text of [
    "We bless God for our father in the Lord, Pastor Reuben",
    "I want to recognise our father in the Lord Pastor Reuben",
  ]) {
    assert.doesNotMatch(stripHonorificGratitudeMentions(text), /reuben/i, text);
  }
  assert.equal(
    stripHonorificGratitudeMentions("I thank God for tonight; today we study Mark 4."),
    "I thank God for tonight; today we study Mark 4",
  );
});

test("introduction and sermon cues never overlap", () => {
  const segmentation = validateSegmentationBounds(
    { sermonStartSeconds: 2400, sermonEndSeconds: 5000, introStartSeconds: 2220, introEndSeconds: 2460 },
    6420,
    "Sunday Service",
  );
  assert.equal(segmentation.introEndSeconds, 2400);

  const cue = (startSeconds: number, endSeconds: number, text: string) => ({ startSeconds, endSeconds, text });
  const { introCues, sermonCues } = selectServiceCues(
    [
      cue(2300, 2340, "intro"),
      cue(2380, 2400, "ends at boundary"),
      cue(2390, 2425, "straddles"),
      cue(2400, 2430, "sermon"),
      cue(5100, 5130, "after"),
    ],
    segmentation,
  );
  assert.deepEqual(introCues.map((c) => c.text), ["intro", "ends at boundary"]);
  assert.deepEqual(sermonCues.map((c) => c.text), ["straddles", "sermon"]);
});

test("portrait checks prioritize preachers within the 12-image limit and warn on failure", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const worshipTeam = Array.from({ length: 12 }, (_, index) => ({
    ...samplePeople[2],
    _id: `person-worship-${index}`,
    photoUrl: `https://cdn.sanity.io/worship-${index}.jpg`,
  }));
  const guestPreacher = {
    ...samplePeople[0],
    _id: "person-guest-preacher",
    isGuest: true,
    photoUrl: "https://cdn.sanity.io/guest-preacher.jpg",
  };
  const portraits: string[] = [];
  let prompt = "";

  const result = await verifyPreacherVisuallyWithGemini({
    youtubeUrl: sampleVideo.url,
    sermonStartSeconds: 2400,
    sermonEndSeconds: 4800,
    people: [...worshipTeam, guestPreacher],
    apiKey: "test",
    retryDelayMs: 0,
    fetchImpl: async (input, init) => {
      if (String(input).startsWith("https://cdn.sanity.io/")) {
        portraits.push(String(input));
        return new Response(new Uint8Array(600), { status: 200 });
      }
      prompt = String(init?.body);
      return new Response("quota", { status: 429 });
    },
  });

  assert.equal(portraits.length, 12);
  assert.match(portraits[0], /guest-preacher/);
  assert.doesNotMatch(prompt, /black (?:man|woman)/i);
  assert.equal(result, undefined);
  assert.match(String(warn.mock.calls.at(-1)?.arguments[0]), /Visual speaker verification failed: HTTP 429/);
});

test("reads live state, Saskatoon dates, and title dates from public metadata", async () => {
  const page = (details: string) => `{"isLiveContent":true,"liveBroadcastDetails":{${details}}}`;
  assert.equal(parseLiveStatusFromHtml(page('"isLiveNow":true,"startTimestamp":"2026-08-02T16:00:00+00:00"')), "is_live");
  assert.equal(parseLiveStatusFromHtml(page('"isLiveNow":false,"startTimestamp":"2099-01-01T16:00:00+00:00"')), "is_upcoming");
  assert.equal(
    parseLiveStatusFromHtml(page('"isLiveNow":false,"endTimestamp":"2026-08-02T19:00:00+00:00"')),
    "was_live",
  );
  assert.equal(parseLiveStatusFromHtml('{"isUpcoming":true}'), "is_upcoming");
  assert.equal(parseLiveStatusFromHtml('{"isLiveContent":false}'), undefined);

  assert.equal(parseDateFromTitle("Sunday Service | August 3rd, 2026"), "2026-08-03");
  assert.equal(parseDateFromTitle("August 32, 2026"), undefined);
  assert.equal(parseDateFromTitle("February 30, 2026"), undefined);

  // Wednesday 7 PM in Saskatoon is already Thursday in UTC.
  const feed = (title: string) => `<feed><entry><yt:videoId>YuAT3ENdDq0</yt:videoId>
    <title>${title}</title><published>2026-08-06T01:00:00+00:00</published></entry></feed>`;
  assert.equal(parseYouTubeRssFeed(feed("Bible Study"))[0].publishedAt, "2026-08-05");

  const publicMetadata = (title: string) =>
    fetchPublicVideoMetadata("YuAT3ENdDq0", undefined, async (input) =>
      String(input).includes("/feeds/")
        ? new Response(feed(title))
        : new Response(page('"isLiveNow":true')),
    );
  const live = await publicMetadata("Bible Study");
  assert.equal(live.publishedAt, "2026-08-05");
  assert.equal(live.liveStatus, "is_live");
  assert.equal((await publicMetadata("Service, August 2nd, 2026")).publishedAt, "2026-08-02");

  const ytDlp = (data: object) => async () => JSON.stringify({ duration: 6000, ...data });
  const evening = { upload_date: "20260806", release_timestamp: Date.parse("2026-08-06T01:00:00Z") / 1000 };
  assert.equal(
    (await fetchVideoMetadata("YuAT3ENdDq0", undefined, ytDlp({ title: "Bible Study", ...evening }))).publishedAt,
    "2026-08-05",
  );
  assert.equal(
    (await fetchVideoMetadata("YuAT3ENdDq0", undefined, ytDlp({ title: "August 1st, 2026", ...evening })))
      .publishedAt,
    "2026-08-01",
  );
});

test("unverified metadata is accepted only once the recording is safely old", () => {
  const nowMs = Date.parse("2026-08-02T22:00:00Z"); // Sunday 4 PM in Saskatoon.
  const check = (overrides: Partial<YouTubeVideoCandidate>) =>
    isEligibleServiceVideo(
      { ...sampleVideo, durationSeconds: 0, liveStatus: undefined, publishedAt: "2026-08-02", ...overrides },
      { nowMs },
    );

  assert.equal(check({ publishedTimestamp: "2026-08-02T16:00:00Z" }).eligible, true); // Exactly 6 h.
  const recent = check({ publishedTimestamp: "2026-08-02T16:00:01Z" });
  assert.equal(recent.eligible, false);
  assert.equal(recent.unverified, true);
  assert.equal(check({ publishedTimestamp: "not a date" }).unverified, true);

  // Backfill entries only have a date.
  assert.equal(check({ publishedAt: "2026-08-01" }).eligible, true);
  assert.equal(check({}).unverified, true);

  const live = check({ liveStatus: "is_live", publishedTimestamp: "2026-08-01T00:00:00Z" });
  assert.equal(live.eligible, false);
  assert.equal(live.unverified, undefined);
});

test("public metadata uses the real broadcast date and discovered entry, and retries RSS", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const broadcastPage = `{"isLiveContent":true,"lengthSeconds":"0","publishDate":"2026-08-08",
    "liveBroadcastDetails":{"isLiveNow":false,"startTimestamp":"2026-08-06T01:00:00+00:00"}}`;
  assert.equal(parseLiveStatusFromHtml(broadcastPage), undefined); // Ended but still processing.

  const discovered = {
    youtubeId: "YuAT3ENdDq0",
    title: "Bible Study",
    publishedAt: "2026-07-01",
    url: sampleVideo.url,
  };
  const metadata = (title: string, page: string) =>
    fetchPublicVideoMetadata(
      "YuAT3ENdDq0",
      undefined,
      async (input) => new Response(String(input).includes("/feeds/") ? "<feed></feed>" : page),
      { ...discovered, title },
    );

  assert.equal((await metadata("Bible Study", broadcastPage)).publishedAt, "2026-08-05");
  assert.equal(warn.mock.callCount(), 0);
  assert.equal((await metadata("Service, August 2nd, 2026", broadcastPage)).publishedAt, "2026-08-05");
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /2026-08-02.*2026-08-05/);
  // A bot-challenged page has no dates, so the backfill listing's date is used instead of today.
  assert.equal((await metadata("Bible Study", "<html></html>")).publishedAt, "2026-07-01");

  let attempts = 0;
  const entries = await fetchChannelRssEntries({
    retryDelayMs: 0,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return new Response(null, { status: 503 });
      return new Response(
        "<entry><yt:videoId>YuAT3ENdDq0</yt:videoId><published>2026-08-06T01:00:00+00:00</published></entry>",
      );
    },
  });
  assert.equal(attempts, 2);
  assert.equal(entries[0].publishedTimestamp, "2026-08-06T01:00:00+00:00");
});

test("backfill merges both tabs newest-first, passes cookies, and fails loudly", async (t) => {
  t.mock.method(console, "warn", () => {});
  const row = (id: string, day: string) =>
    JSON.stringify({ id, title: id, duration: 5000, timestamp: Date.parse(`${day}T18:00:00Z`) / 1000 });
  const streams = [row("stream00001", "2026-08-01"), row("stream00002", "2026-06-01")].join("\n");
  const videos = [row("video000001", "2026-07-01"), row("stream00001", "2026-08-01")].join("\n");
  const seenArgs: string[][] = [];

  const entries = await fetchChannelBackfillEntries({
    maxResults: 2,
    cookiesFilePath: "/tmp/cookies.txt",
    runYtDlp: async (args) => {
      seenArgs.push(args);
      return args.at(-1)!.endsWith("/streams") ? streams : videos;
    },
  });
  assert.deepEqual(entries.map((entry) => entry.youtubeId), ["stream00001", "video000001"]);
  assert.equal(seenArgs.length, 2);
  assert.ok(seenArgs.every((args) => args.includes("/tmp/cookies.txt")));

  const oneTabDown = await fetchChannelBackfillEntries({
    runYtDlp: async (args) => {
      if (args.at(-1)!.endsWith("/videos")) throw new Error("no such tab");
      return streams;
    },
  });
  assert.equal(oneTabDown.length, 2);
  await assert.rejects(
    fetchChannelBackfillEntries({ runYtDlp: async () => Promise.reject(new Error("blocked")) }),
    /failed for every tab/,
  );
});

test("retries transient HTTP failures only, within a bounded number of attempts", async () => {
  const attemptsFor = async (respond: (attempt: number) => Response) => {
    let attempts = 0;
    const response = await fetchWithRetry("https://example.com", {}, {
      baseDelayMs: 0,
      fetchImpl: async (_input, init) => {
        assert.ok(init?.signal);
        attempts += 1;
        return respond(attempts);
      },
    });
    return [attempts, response.status];
  };

  assert.deepEqual(await attemptsFor((n) => new Response(null, { status: n === 1 ? 503 : 200 })), [2, 200]);
  assert.deepEqual(await attemptsFor(() => new Response(null, { status: 429 })), [3, 429]);
  assert.deepEqual(await attemptsFor(() => new Response(null, { status: 400 })), [1, 400]);

  let networkAttempts = 0;
  await assert.rejects(
    fetchWithRetry("https://example.com", {}, {
      baseDelayMs: 0,
      fetchImpl: async () => {
        networkAttempts += 1;
        throw new TypeError("fetch failed");
      },
    }),
    /fetch failed/,
  );
  assert.equal(networkAttempts, 3);

  // The key travels in a header because URLs end up in logs and error messages.
  let llmRequest: { url: string; key: string | null } | undefined;
  await new GeminiLlmProvider({
    apiKey: "secret-key",
    fetchImpl: async (input, init) => {
      llmRequest = { url: String(input), key: new Headers(init?.headers).get("x-goog-api-key") };
      return Response.json({ candidates: [{ content: { parts: [{ text: "{}" }] } }] });
    },
  }).generateJson({ systemPrompt: "", userPrompt: "" });
  assert.equal(llmRequest?.key, "secret-key");
  assert.doesNotMatch(llmRequest!.url, /secret-key/);
});

test("YouTube transcription only stops early when the media really ended", async (t) => {
  t.mock.method(console, "warn", () => {});
  const transcribe = (errorBody: string, knownDurationSeconds?: number) => {
    const warnings: string[] = [];
    let calls = 0;
    const cues = transcribeYouTubeRangeWithGemini({
      youtubeUrl: sampleVideo.url,
      rangeStartSeconds: 0,
      rangeEndSeconds: 1080,
      speakerNames: [],
      apiKey: "test",
      knownDurationSeconds,
      warnings,
      retryDelayMs: 0,
      fetchImpl: async () => {
        calls += 1;
        if (calls > 1) return new Response(errorBody, { status: 400 });
        const text = JSON.stringify({ segments: [{ startSeconds: 0, endSeconds: 30, text: "Hello church." }] });
        return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
      },
    });
    return { cues, warnings };
  };

  const ended = transcribe("The start offset is out of range.");
  assert.equal((await ended.cues).length, 1);
  assert.equal(ended.warnings.length, 1);
  assert.match(ended.warnings[0], /Transcript stops at/);

  // Same error far before the verified end, or an unrelated 400, must not truncate silently.
  await assert.rejects(transcribe("The start offset is out of range.", 7200).cues, /400/);
  await assert.rejects(transcribe("API key not valid.").cues, /API key not valid/);
});

test("audio overrides must use https and stay under the size limit", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "audio-override-test-"));
  const download = (audioUrlOverride: string, maxOverrideBytes: number) =>
    downloadAudioTrack({
      youtubeUrlOrId: "YuAT3ENdDq0",
      workDir,
      audioUrlOverride,
      maxOverrideBytes,
      fetchImpl: async () => new Response("0123456789"),
    });

  try {
    await assert.rejects(download("http://example.com/a.mp3", 100), /https/);
    await assert.rejects(download("file:///etc/passwd", 100), /https/);
    await assert.rejects(download("https://example.com/a.mp3", 5), /exceeds the 5-byte limit/);
    assert.deepEqual(await readdir(path.join(workDir, "audio")), []);

    const saved = await download("https://example.com/a.mp3", 100);
    assert.equal(await readFile(saved, "utf8"), "0123456789");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("pull quotes match whole words and empty summaries never become key points", async () => {
  const transcript = "Without prayer the flesh is unable to help us today.";
  assert.equal(isVerbatimInTranscript("able to help us", transcript), false);
  assert.equal(isVerbatimInTranscript("unable to help us", transcript), true);
  assert.equal(isVerbatimInTranscript("‘The flesh is unable’", transcript), true);

  // Unpunctuated captions still give a fallback quote that passes the same check.
  const captions = "the steadfast love of the lord never ceases ".repeat(10);
  assert.equal(isVerbatimInTranscript(pickFallbackVerbatimQuote(captions), captions), true);

  const extracted = await extractGroundedSermonContent({
    video: sampleVideo,
    sermonCues: [{ startSeconds: 0, endSeconds: 20, text: transcript }],
    sermonStartSeconds: 0,
    seriesCatalog: [],
    llm: {
      name: "stub",
      generateJson: async <T>() => ({ summary: "  ", quote: "the flesh is unable to help us", keyPoints: [] }) as T,
    },
  });
  assert.deepEqual(extracted.keyPoints, ["the flesh is unable to help us"]);
});

test("pull quotes are stored without outer quotation marks", async () => {
  const transcript = "There is no harvest without sowing. He told them, \"Go and sow.\" So they went out.";
  const extractQuote = async (quote: string) => {
    const extracted = await extractGroundedSermonContent({
      video: sampleVideo,
      sermonCues: [{ startSeconds: 0, endSeconds: 20, text: transcript }],
      sermonStartSeconds: 0,
      seriesCatalog: [],
      llm: { name: "stub", generateJson: async <T>() => ({ summary: "Sow first.", quote }) as T },
    });
    assert.deepEqual(extracted.warnings, []);
    return extracted.quote;
  };

  for (const wrapped of [
    "“There is no harvest without sowing.”",
    "““There is no harvest without sowing.””",
    '"There is no harvest without sowing."',
    "'There is no harvest without sowing.'",
    "“There is no harvest without sowing.",
  ]) {
    assert.equal(await extractQuote(wrapped), "There is no harvest without sowing.");
  }
  // The closing mark belongs to the inner quote, so it stays.
  assert.equal(await extractQuote('He told them, "Go and sow."'), 'He told them, "Go and sow."');
});

test("YouTube Shorts are rejected and never use up the RSS limit", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const entry = (id: string, path: string) =>
    `<entry><yt:videoId>${id}</yt:videoId><title>Clip</title>
      <link rel="alternate" href="https://www.youtube.com/${path}${id}"/>
      <published>2026-08-01T16:00:00+00:00</published></entry>`;
  const feed = `<feed>${entry("shortClip01", "shorts/")}${entry("shortClip02", "shorts/")}${entry("YuAT3ENdDq0", "watch?v=")}</feed>`;
  assert.deepEqual(parseYouTubeRssFeed(feed).map((e) => e.isShort), [true, true, false]);

  const entries = await fetchChannelRssEntries({ maxResults: 1, fetchImpl: async () => new Response(feed) });
  assert.deepEqual(entries.map((e) => e.youtubeId), ["YuAT3ENdDq0"]);
  assert.match(String(log.mock.calls[0]?.arguments[0]), /Filtered 2 YouTube Short/);

  const [discovered] = parseYouTubeRssFeed(feed);
  const candidate = await fetchPublicVideoMetadata(
    "shortClip01",
    undefined,
    async (input) => new Response(String(input).includes("/feeds/") ? feed : "<html></html>"),
    discovered,
  );
  assert.equal(candidate.durationSeconds, 0);
  const verdict = isEligibleServiceVideo(candidate, { nowMs: Date.parse("2026-08-03T16:00:00Z") });
  assert.equal(verdict.eligible, false);
  assert.equal(verdict.unverified, undefined); // A clean skip, not a failed run.
  assert.match(verdict.reason ?? "", /Short/);
});

test("an unknown-length clip is measured, skipped without synthesis, and never drafted", async () => {
  const unknown = { ...sampleVideo, durationSeconds: 0, liveStatus: undefined };
  assert.equal(isEligibleServiceVideo(unknown, { nowMs: Date.parse("2026-08-05T00:00:00Z") }).eligible, true);

  /** Each window reports media up to `mediaEnd`; synthesis is the only call without a video part. */
  const scan = async (mediaEnd: number, minDurationSeconds?: number, glitchedStart?: number) => {
    const calls = { scan: 0, synthesis: 0 };
    const result = await segmentYouTubeVideoWithGemini({
      video: unknown,
      people: [],
      apiKey: "test",
      minDurationSeconds,
      fetchImpl: async (_input, init) => {
        const { parts } = JSON.parse(String(init?.body)).contents[0];
        let reply: object = { sermonStartSeconds: 1000, sermonEndSeconds: 3000 };
        if (parts[0].fileData) {
          calls.scan += 1;
          const start = parseInt(parts[0].videoMetadata.startOffset, 10);
          const endSeconds = start === glitchedStart ? 0 : Math.min(1800, mediaEnd - start);
          reply = {
            sections: endSeconds > 0 ? [{ startSeconds: 0, endSeconds, kind: "main_sermon", summary: "" }] : [],
          };
        } else {
          calls.synthesis += 1;
        }
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }] });
      },
    });
    return { ...result, calls };
  };
  const gate = { metadataDurationSeconds: 0, bypass: false };

  const clip = await scan(79);
  assert.equal(clip.detectedDurationSeconds, 79);
  assert.equal(clip.belowMinDuration, true);
  assert.deepEqual(clip.calls, { scan: 3, synthesis: 0 }); // Two empty windows confirm the end.
  const measuredDurationSeconds = clip.detectedDurationSeconds;
  assert.match(getShortClipSkipReason({ ...gate, measuredDurationSeconds }) ?? "", /measured duration 79s/);
  assert.equal(getShortClipSkipReason({ ...gate, bypass: true, measuredDurationSeconds }), undefined);
  assert.equal((await scan(79, 0)).calls.synthesis, 1); // Explicit and --force runs still synthesize.

  const empty = await scan(0);
  assert.equal(empty.detectedDurationSeconds, 0);
  assert.deepEqual(empty.calls, { scan: 2, synthesis: 0 });

  const service = await scan(4000);
  assert.equal(service.detectedDurationSeconds, 4000);
  assert.deepEqual(service.calls, { scan: 5, synthesis: 1 });
  assert.equal(service.segmentation.sermonStartSeconds, 1000);

  // Regression: one spurious empty reply mid-service must not cut a 9000s scan short.
  for (const glitchedStart of [1800, 3600]) {
    const glitched = await scan(9000, undefined, glitchedStart);
    assert.equal(glitched.detectedDurationSeconds, 9000);
    assert.deepEqual(glitched.calls, { scan: 7, synthesis: 1 });
  }

  assert.equal(getShortClipSkipReason({ ...gate, measuredDurationSeconds: 900 }), undefined);

  // Second chance: the scan overestimated, but transcription ran off the end of the media.
  const cues = (endSeconds: number) => [{ startSeconds: 0, endSeconds, text: "Hello church." }];
  const afterTranscript = (endedEarly: boolean, endSeconds?: number) =>
    getShortClipSkipReason({
      ...gate,
      transcript: { endedEarly, cues: endSeconds === undefined ? [] : cues(endSeconds) },
    });
  assert.match(afterTranscript(true, 79) ?? "", /media ended before minimum/);
  assert.match(afterTranscript(true) ?? "", /media ended before minimum/);
  assert.equal(afterTranscript(true, 900), undefined);
  assert.equal(afterTranscript(false, 79), undefined);
});

test("a scheduled livestream is aged from its start time, not its creation time", async () => {
  const feed = `<entry><yt:videoId>YuAT3ENdDq0</yt:videoId><title>Sunday Service</title>
    <published>2026-07-28T16:00:00+00:00</published></entry>`;
  const page = `{"liveBroadcastDetails":{"isLiveNow":false,"startTimestamp":"2026-08-02T16:00:00+00:00"}}`;
  const video = await fetchPublicVideoMetadata("YuAT3ENdDq0", undefined, async (input) =>
    new Response(String(input).includes("/feeds/") ? feed : page),
  );
  assert.equal(video.publishedTimestamp, "2026-08-02T16:00:00+00:00");

  const check = (candidate: YouTubeVideoCandidate, now: string) =>
    isEligibleServiceVideo({ ...candidate, liveStatus: undefined }, { nowMs: Date.parse(now) });
  assert.equal(check(video, "2026-08-02T19:00:00Z").unverified, true);
  assert.equal(check(video, "2026-08-02T22:00:00Z").eligible, true);

  // Only the title reveals the future date; the creation timestamp alone looks safely old.
  const upcoming = { ...video, publishedAt: "2026-08-09", publishedTimestamp: "2026-07-28T16:00:00Z" };
  assert.equal(check(upcoming, "2026-08-02T22:00:00Z").unverified, true);
});

test("a weak voice resemblance plus a passing mention still needs a human", async () => {
  const attribute = (similarity: number, title = sampleVideo.title) =>
    attributeSpeakersAndContributors({
      video: { ...sampleVideo, title },
      people: samplePeople,
      introCues: [],
      sermonOpeningCues: [
        { startSeconds: 2400, endSeconds: 2430, text: "As Pastor Reuben taught us last week faith comes by hearing" },
      ],
      primaryVoiceMatches: [
        { personId: "person-reuben", displayName: "Pastor Reuben Adeleye", similarity },
      ],
    });

  const weak = await attribute(0.57);
  assert.ok(weak.confidence <= 0.68);
  assert.equal(weak.reviewStatus, "needs_speaker");
  assert.equal((await attribute(0.65)).reviewStatus, "needs_review");
  assert.equal((await attribute(0.57, "Faith | Pastor Reuben Adeleye")).reviewStatus, "needs_review");
});

test("never learns an alias that contains someone else's name", () => {
  const transcript = "Pst. Reuben Adeleye greets you. They call me Pastor Mama Toyin.";
  const reuben = { ...samplePeople[0], displayName: "Reuben Adeleye", aliases: ["Pastor"], learnedAliases: [] };
  assert.equal(isUsableLearnedAlias("Pst. Reuben Adeleye", transcript, [reuben]), false);
  // A generic alias on the other profile must not block every "Pastor ..." alias.
  assert.equal(isUsableLearnedAlias("Pastor Mama Toyin", transcript, [reuben]), true);
});

test("only public https URLs are ever requested", async (t) => {
  for (const url of [
    "https://example.com/a.mp3",
    "https://nightmail.dev/v1/emails/send",
    "https://8.8.8.8/",
    "https://example.com:8443/hook?id=1&t=a%20b",
    "https://[2606:4700::1111]/",
  ]) {
    assert.equal(isSafePublicHttpsUrl(url), true, url);
  }
  for (const url of [
    "not a url",
    "http://example.com/",
    "file:///etc/passwd",
    "https://user:pass@example.com/",
    "https://example.com\\@10.0.0.8/",
    "https://example.com/a b",
    "https://localhost/",
    "https://localhost./",
    "https://api.localhost/",
    "https://metadata.google.internal/",
    "https://0.0.0.0/",
    "https://127.1/",
    "https://0x7f000001/",
    "https://10.0.0.8/",
    "https://172.31.255.1/",
    "https://192.168.1.1/",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://[fe80::1]/",
    "https://[fd00::1]/",
  ]) {
    assert.equal(isSafePublicHttpsUrl(url), false, url);
  }

  t.mock.method(console, "warn", () => {});
  const secretUrl = "https://10.0.0.8/hooks/secret-token";
  const blocked = await notifyReviewers([alertSummary], {
    webhookUrl: secretUrl,
    whatsappAccessToken: "wa_test",
    whatsappPhoneNumberId: "123/../456",
    whatsappRecipients: "+13065551234",
    fetchImpl: async () => assert.fail("must not be requested"),
  });
  assert.equal(blocked.delivered, false);
  assert.equal(blocked.errors.length, 2);
  assert.doesNotMatch(blocked.errors.join(" "), /secret-token/);

  await assert.rejects(
    fetchChannelRssEntries({ channelId: "abc&x=1", fetchImpl: async () => assert.fail("no request") }),
    /Invalid YouTube channel ID/,
  );
});

test("audio override redirects are followed only to public https hosts", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "audio-redirect-test-"));
  const download = (location: string) =>
    downloadAudioTrack({
      youtubeUrlOrId: "YuAT3ENdDq0",
      workDir,
      audioUrlOverride: "https://example.com/start",
      fetchImpl: async (input, init) => {
        assert.equal(init?.redirect, "manual");
        return String(input) === "https://example.com/final.mp3"
          ? new Response("audio")
          : new Response(null, { status: 302, headers: { location } });
      },
    });

  try {
    assert.equal(await readFile(await download("/final.mp3"), "utf8"), "audio");
    await assert.rejects(download("https://169.254.169.254/"), /public https/);
    await assert.rejects(download("http://example.com/final.mp3"), /public https/);
    await assert.rejects(download("https://example.com/loop"), /too many times/);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("the step summary is only appended to a real file inside the runner temp directory", async () => {
  const runnerTemp = await mkdtemp(path.join(os.tmpdir(), "runner-temp-test-"));
  const previous = process.env.RUNNER_TEMP;
  process.env.RUNNER_TEMP = runnerTemp;
  try {
    const summaryPath = path.join(runnerTemp, "step_summary_1");
    await writeFile(summaryPath, "earlier\n");
    await writeStepSummary([], summaryPath);
    assert.match(await readFile(summaryPath, "utf8"), /^earlier\n## Sermon Ingestion Run/);

    await assert.rejects(writeStepSummary([], path.join(runnerTemp, "..", "escape")), /runner temp/);
    await assert.rejects(writeStepSummary([], `${runnerTemp}-sibling/file`), /runner temp/);

    const link = path.join(runnerTemp, "link");
    await symlink(summaryPath, link);
    await assert.rejects(writeStepSummary([], link), /ELOOP|symbolic link/i);
  } finally {
    if (previous === undefined) delete process.env.RUNNER_TEMP;
    else process.env.RUNNER_TEMP = previous;
    await rm(runnerTemp, { recursive: true, force: true });
  }
});

test("voice embedding only runs a Python binary", () => {
  const venvBin = path.resolve(os.tmpdir(), "venv", "bin");
  for (const bin of ["python3", "python", path.join(venvBin, "python3.12"), path.join(venvBin, "python.exe")]) {
    assert.equal(isAllowedPythonBin(bin), true, bin);
  }
  for (const bin of [
    "bash",
    "/bin/sh",
    "./python3",
    "/tmp/../bin/python3",
    `${venvBin}${path.sep}..${path.sep}python3`,
    `${venvBin}\\..\\python3`,
    "python3 -c x",
    "/bin/python3;id",
    path.join(venvBin, "$(id)", "python3"),
    path.join(venvBin, "a\nb", "python3"),
  ]) {
    assert.equal(isAllowedPythonBin(bin), false, bin);
  }
});

test("HTML entities are decoded exactly once", () => {
  const [cue] = parseJson3Captions(
    JSON.stringify({ events: [{ tStartMs: 0, segs: [{ utf8: "&amp;lt;b&amp;gt; &amp; &#39;Amen&#39;&nbsp;now" }] }] }),
  );
  assert.equal(cue.text, "&lt;b&gt; & 'Amen' now");
});
