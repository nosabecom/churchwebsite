import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { SanityClient } from "@sanity/client";

import { buildWhisperPrompt, GeminiAudioProvider, stitchChunkCues } from "../src/asr/provider.js";
import {
  attributeSpeakersAndContributors,
  matchPeopleByText,
  stripHonorificGratitudeMentions,
} from "../src/attribution/speaker-attributor.js";
import { mergeUniqueBounded, mergeVoiceEmbedding } from "../src/attribution/speaker-memory.js";
import {
  averageNormalizedEmbeddings,
  cosineSimilarity,
  rankVoiceMatches,
} from "../src/attribution/voice-matcher.js";
import {
  buildTimestampedTranscriptSegments,
  extractGroundedSermonContent,
  isVerbatimInTranscript,
} from "../src/extraction/grounded-extractor.js";
import type { LlmProvider } from "../src/llm/provider.js";
import { createLlmProvidersFromEnv, parseJsonObjectFromText } from "../src/llm/provider.js";
import {
  buildWhatsAppShareUrl,
  formatMarkdownSummary,
  notifyReviewers,
} from "../src/notify/reviewer-notifier.js";
import { writeSermonDraft } from "../src/sanity/client.js";
import { buildMinuteBuckets, validateSegmentationBounds } from "../src/segmentation/sermon-slicer.js";
import type { DirectoryPerson, PipelineDraftSummary, YouTubeVideoCandidate } from "../src/types.js";
import { classifyServiceType, extractYoutubeId, formatSeconds, slugifyTitle } from "../src/utils/format.js";
import { parseJson3Captions, parseVttCaptions } from "../src/youtube/captions.js";
import { isEligibleServiceVideo, parseYouTubeRssFeed } from "../src/youtube/discovery.js";
import { verifyPreacherVisuallyWithGemini } from "../src/youtube/gemini-youtube.js";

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

test("writes deterministic Sanity drafts, skips locked docs, and sends Email + WhatsApp alerts", async () => {
  const written: Array<Record<string, unknown>> = [];
  let lockedState = false;

  const clientStub = {
    async fetch(query: string) {
      if (query.includes("automation { lockFromAutomation")) {
        return lockedState
          ? [{ _id: "drafts.sermon-yt-YuAT3ENdDq0", automation: { lockFromAutomation: true } }]
          : [];
      }
      return false; // slug not taken
    },
    async createOrReplace(doc: Record<string, unknown>) {
      written.push(doc);
      return doc;
    },
  } as unknown as SanityClient;

  const summary = await writeSermonDraft({
    client: clientStub,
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
    studioBaseUrl: "https://studio.example.com",
  });

  assert.equal(summary.action, "created_draft");
  assert.equal(written.length, 1);
  assert.equal(written[0]._id, "drafts.sermon-yt-YuAT3ENdDq0");
  assert.equal(written[0].sermonStartSeconds, 2400);

  // Verify locked doc is never overwritten.
  lockedState = true;
  const lockedSummary = await writeSermonDraft({
    client: clientStub,
    video: sampleVideo,
    segmentation: {
      serviceType: "Sunday Service",
      sermonStartSeconds: 2400,
      sermonEndSeconds: 4938,
      introStartSeconds: 2220,
      introEndSeconds: 2400,
      contributorWindows: [],
      rationale: "Found sermon start.",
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
      summary: "Steady faith.",
      quote: "Storms reveal foundations; they do not create them.",
      keyScriptures: [],
      keyPoints: ["Obey."],
      transcriptSegments: [{ startSeconds: 0, timestamp: "00:00", text: "Good morning." }],
      warnings: [],
    },
    transcriptSource: "groq_whisper",
    force: true,
  });
  assert.equal(lockedSummary.action, "skipped_locked");
  assert.equal(written.length, 1);

  // Verify Email + WhatsApp Cloud API notification dispatch.
  const calledUrls: string[] = [];
  await notifyReviewers([summary as PipelineDraftSummary], {
    resendApiKey: "re_test",
    emailFrom: "alerts@rccgcornerstonesk.ca",
    emailTo: "media@rccgcornerstonesk.ca",
    whatsappAccessToken: "wa_test",
    whatsappPhoneNumberId: "1234567890",
    whatsappRecipients: "+13065551234",
    fetchImpl: async (input) => {
      calledUrls.push(String(input));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(calledUrls.length, 2);
  assert.match(calledUrls[0], /api\.resend\.com/);
  assert.match(calledUrls[1], /graph\.facebook\.com/);
  assert.match(buildWhatsAppShareUrl(summary), /^https:\/\/wa\.me\/\?text=/);
  assert.match(formatMarkdownSummary([summary]), /Built on the Rock/);
});

test("transcribes audio chunks via GeminiAudioProvider and tiers fast vs editorial models", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "gemini-audio-test-"));
  const chunkPath = path.join(tmpDir, "chunk-000.ogg");
  await writeFile(chunkPath, Buffer.from("fake-ogg-audio-bytes"));

  let capturedUrl = "";
  let capturedBody = "";

  try {
    const provider = new GeminiAudioProvider({
      apiKey: "test-gemini-key",
      model: "gemini-3.8-flash",
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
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
    assert.match(capturedUrl, /models\/gemini-3\.8-flash:generateContent/);
    assert.match(capturedBody, /audio\/ogg/);
    assert.match(capturedBody, /Pastor Reuben Adeleye/);
    assert.equal(result.cues.length, 2);
    assert.equal(result.cues[0].startSeconds, 2402);
    assert.equal(result.cues[1].text, "Open your Bibles to Matthew 7.");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }

  const prevGemini = process.env.GEMINI_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  process.env.GEMINI_API_KEY = "test-key";
  delete process.env.GROQ_API_KEY;
  try {
    const pair = createLlmProvidersFromEnv();
    assert.equal(pair.fast.name, "gemini:gemini-3.8-flash");
    assert.equal(pair.editorial.name, "gemini:gemini-4-neon->gemini:gemini-3.8-flash");
  } finally {
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    if (prevGroq !== undefined) process.env.GROQ_API_KEY = prevGroq;
  }
});

test("sends Nightmail review emails and updates speaker voice + cue memory cleanly", async () => {
  const requests: Array<{ url: string; headers: HeadersInit | undefined; body: string }> = [];
  const fakeSummary: PipelineDraftSummary = {
    documentId: "drafts.sermon-yt-tdOSnQMnvqM",
    youtubeId: "tdOSnQMnvqM",
    youtubeUrl: "https://www.youtube.com/watch?v=tdOSnQMnvqM",
    studioUrl: "https://studio.example.com/structure/sermon;drafts.sermon-yt-tdOSnQMnvqM",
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
  assert.match(nightmailHtml, /href="https:\/\/studio\.example\.com\/structure\/sermon;drafts\.sermon-yt-tdOSnQMnvqM"[^>]*>Edit this in Sanity<\/a>/);
  assert.doesNotMatch(nightmailHtml, /Forward to WhatsApp/);
  assert.doesNotMatch(nightmailHtml, /wa\.me/);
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

test("ignores opening honorific gratitude mentions and enforces visual portrait matching/veto", async () => {
  // 1. Honorific gratitude sentences are stripped without dropping consecutive matches or self-intros.
  const opening = [
    "I want to thank Daddy and Mummy, Pastor Reuben and Pastor Toyin Adeleye, for this great privilege.",
    "I also appreciate our senior pastors for this platform.",
    "I thank God for tonight; today we are studying Mark chapter 4.",
  ].join(" ");
  const sanitized = stripHonorificGratitudeMentions(opening);
  assert.doesNotMatch(sanitized, /Reuben|Toyin/i);
  assert.match(sanitized, /Mark chapter 4/i);

  const gratitudeOnlyResult = await attributeSpeakersAndContributors({
    video: sampleVideo,
    people: samplePeople,
    introCues: [],
    sermonOpeningCues: [{ startSeconds: 2400, endSeconds: 2460, text: opening }],
    primaryVoiceMatches: [],
  });
  assert.equal(gratitudeOnlyResult.speakerPersonId, undefined);
  assert.equal(gratitudeOnlyResult.reviewStatus, "needs_speaker");

  // 2. Visual portrait MATCHED confirms speaker cleanly even with zero voiceprint (YouTube-only CI mode).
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

  // 3. Visual portrait OTHER_SPEAKER vetoes text mentions of checked pastors and holds for review.
  const visualVetoResult = await attributeSpeakersAndContributors({
    video: sampleVideo,
    people: samplePeople,
    introCues: [{ startSeconds: 2350, endSeconds: 2390, text: "We welcome Pastor Reuben to the pulpit." }],
    sermonOpeningCues: [{ startSeconds: 2400, endSeconds: 2450, text: "Let us open our Bibles." }],
    primaryVoiceMatches: [],
    visualMatch: {
      verdict: "OTHER_SPEAKER",
      confidence: 0.91,
      visualEvidence: "Bearded younger male minister in grey sweater; does not match reference portraits.",
      checkedPersonIds: ["person-reuben", "person-toyin"],
    },
  });
  assert.equal(visualVetoResult.speakerPersonId, undefined);
  assert.equal(visualVetoResult.reviewStatus, "needs_speaker");
  assert.ok(visualVetoResult.warnings.some((w) => /enrolled speaker portrait/i.test(w)));

  // 4. Visual portrait NON_SERMON blocks attribution and warns to verify sermonStartSeconds.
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
  assert.match(fetchedUrls[0], /reuben\.jpg\?w=384&h=384&fit=crop&auto=format$/);
  assert.match(fetchedUrls[1], /toyin\.jpg\?w=384&h=384&fit=crop&auto=format$/);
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
