import { createClient, type SanityClient } from "@sanity/client";

import type {
  DirectoryPerson,
  DirectorySeries,
  ExtractedSermonContent,
  PipelineDraftSummary,
  ServiceSegmentation,
  SpeakerAttributionResult,
  TranscriptSource,
  YouTubeVideoCandidate,
} from "../types.js";
import { formatSeconds, PIPELINE_VERSION, slugifyTitle } from "../utils/format.js";

const SANITY_API_VERSION = "2026-08-13";
const CHURCH_MAIN_SITE = "churchMain";

export function sermonDocumentIds(youtubeId: string) {
  const publishedId = `sermon-yt-${youtubeId}`;
  return {
    publishedId,
    draftId: `drafts.${publishedId}`,
  };
}

export function buildStudioDocumentUrl(
  studioBaseUrl: string | undefined,
  publishedId: string,
): string | undefined {
  if (!studioBaseUrl?.trim()) return undefined;
  const base = studioBaseUrl.trim().replace(/\/+$/, "");
  return `${base}/intent/edit/id=${encodeURIComponent(publishedId)};type=sermon/`;
}

export function createPipelineSanityClient(options?: {
  projectId?: string;
  dataset?: string;
  token?: string;
}): SanityClient {
  const projectId =
    options?.projectId ||
    process.env.SANITY_PROJECT_ID ||
    process.env.PUBLIC_SANITY_PROJECT_ID ||
    process.env.SANITY_STUDIO_PROJECT_ID;
  const dataset =
    options?.dataset ||
    process.env.SANITY_DATASET ||
    process.env.PUBLIC_SANITY_DATASET ||
    process.env.SANITY_STUDIO_DATASET ||
    "development";
  const token = options?.token || process.env.SANITY_API_WRITE_TOKEN || process.env.SANITY_API_READ_TOKEN;

  if (!projectId) {
    throw new Error("Missing SANITY_PROJECT_ID (or PUBLIC_SANITY_PROJECT_ID).");
  }

  return createClient({
    projectId,
    dataset,
    apiVersion: SANITY_API_VERSION,
    useCdn: false,
    token,
  });
}

interface RawSanityPerson {
  _id: string;
  name?: string;
  honorific?: string;
  role?: string;
  ministryRoles?: string[];
  isGuest?: boolean;
  aliases?: string[];
  learnedAliases?: string[];
  speakingCues?: string[];
  recentTopics?: string[];
  enrolledSermonIds?: string[];
  voiceReferenceClips?: Array<{
    youtubeId?: string;
    startSeconds?: number;
    endSeconds?: number;
    note?: string;
  }>;
  voiceEmbedding?: number[];
  voiceSampleCount?: number;
  voiceEmbeddingModel?: string;
  photoUrl?: string;
}

export async function fetchPeopleDirectory(client: SanityClient): Promise<DirectoryPerson[]> {
  const rows = await client.fetch<RawSanityPerson[]>(
    `*[_type == "person" && !(_id in path("drafts.**"))] | order(name asc) {
      _id,
      name,
      honorific,
      role,
      ministryRoles,
      isGuest,
      aliases,
      learnedAliases,
      speakingCues,
      recentTopics,
      enrolledSermonIds,
      voiceReferenceClips,
      voiceEmbedding,
      voiceSampleCount,
      voiceEmbeddingModel,
      "photoUrl": photo.asset->url
    }`,
  );

  return rows
    .filter((row) => Boolean(row.name?.trim()))
    .map((row) => {
      const name = row.name!.trim();
      const honorific = row.honorific?.trim() || undefined;
      return {
        _id: row._id,
        name,
        honorific,
        displayName: [honorific, name].filter(Boolean).join(" "),
        role: row.role?.trim() || undefined,
        ministryRoles: row.ministryRoles ?? [],
        isGuest: Boolean(row.isGuest),
        aliases: (row.aliases ?? []).map((a) => a.trim()).filter(Boolean),
        learnedAliases: (row.learnedAliases ?? []).map((a) => a.trim()).filter(Boolean),
        speakingCues: (row.speakingCues ?? []).map((c) => c.trim()).filter(Boolean),
        recentTopics: (row.recentTopics ?? []).map((t) => t.trim()).filter(Boolean),
        enrolledSermonIds: (row.enrolledSermonIds ?? []).filter(Boolean),
        voiceReferenceClips: (row.voiceReferenceClips ?? [])
          .filter(
            (clip) =>
              Boolean(clip.youtubeId) &&
              typeof clip.startSeconds === "number" &&
              typeof clip.endSeconds === "number",
          )
          .map((clip) => ({
            youtubeId: clip.youtubeId!,
            startSeconds: clip.startSeconds!,
            endSeconds: clip.endSeconds!,
            note: clip.note,
          })),
        voiceEmbedding: row.voiceEmbedding,
        voiceSampleCount: row.voiceSampleCount ?? (row.voiceEmbedding?.length ? 1 : 0),
        voiceEmbeddingModel: row.voiceEmbeddingModel,
        photoUrl: row.photoUrl?.trim() || undefined,
      };
    });
}

export async function fetchSermonSeriesCatalog(client: SanityClient): Promise<DirectorySeries[]> {
  const rows = await client.fetch<
    Array<{ _id: string; title?: string; slug?: string; active?: boolean }>
  >(
    `*[_type == "sermonSeries" && site == $site && !(_id in path("drafts.**"))] | order(active desc, title asc) {
      _id,
      title,
      "slug": slug.current,
      active
    }`,
    { site: CHURCH_MAIN_SITE },
  );

  return rows
    .filter((row) => Boolean(row.title?.trim()))
    .map((row) => ({
      _id: row._id,
      title: row.title!.trim(),
      slug: row.slug,
      active: row.active !== false,
    }));
}

export interface ExistingSermonState {
  publishedExists: boolean;
  draftExists: boolean;
  locked: boolean;
  existingSlug?: string;
}

export async function inspectExistingSermon(
  client: SanityClient,
  youtubeId: string,
): Promise<ExistingSermonState> {
  const { publishedId, draftId } = sermonDocumentIds(youtubeId);
  const docs = await client.fetch<
    Array<{
      _id: string;
      slug?: { current?: string };
      automation?: { lockFromAutomation?: boolean; reviewStatus?: string };
    }>
  >(
    `*[_id in [$publishedId, $draftId] || (_type == "sermon" && site == $site && youtubeId == $youtubeId)] {
      _id,
      slug,
      automation { lockFromAutomation, reviewStatus }
    }`,
    { publishedId, draftId, site: CHURCH_MAIN_SITE, youtubeId },
    { perspective: "raw" },
  );

  const published = docs.find((d) => !d._id.startsWith("drafts."));
  const draft = docs.find((d) => d._id.startsWith("drafts."));
  const locked = docs.some(
    (d) =>
      d.automation?.lockFromAutomation === true || d.automation?.reviewStatus === "approved",
  );

  return {
    publishedExists: Boolean(published),
    draftExists: Boolean(draft),
    locked,
    existingSlug: draft?.slug?.current || published?.slug?.current,
  };
}

async function resolveUniqueSlug(
  client: SanityClient,
  baseTitle: string,
  publishedAt: string,
  publishedId: string,
  draftId: string,
): Promise<string> {
  const base = slugifyTitle(baseTitle, 75);
  const candidates = [base, `${base}-${publishedAt}`, `${base}-${publishedAt}-${publishedId.slice(-4).toLowerCase()}`];

  for (const candidate of candidates) {
    const taken = await client.fetch<boolean>(
      `defined(*[
        _type == "sermon" &&
        site == $site &&
        slug.current == $slug &&
        !(_id in [$draftId, $publishedId])
      ][0]._id)`,
      { site: CHURCH_MAIN_SITE, slug: candidate, draftId, publishedId },
      { perspective: "raw" },
    );
    if (!taken) return candidate;
  }

  return `${base}-${Date.now().toString(36)}`;
}

export interface WriteSermonDraftInputs {
  client: SanityClient;
  video: YouTubeVideoCandidate;
  segmentation: ServiceSegmentation;
  attribution: SpeakerAttributionResult;
  extracted: ExtractedSermonContent;
  transcriptSource: TranscriptSource;
  detectedVoiceEmbedding?: number[];
  detectedVoiceModel?: string;
  force?: boolean;
  dryRun?: boolean;
  studioBaseUrl?: string;
}

export async function writeSermonDraft(
  inputs: WriteSermonDraftInputs,
): Promise<PipelineDraftSummary> {
  const {
    client,
    video,
    segmentation,
    attribution,
    extracted,
    transcriptSource,
    force = false,
    dryRun = false,
    studioBaseUrl = process.env.SANITY_STUDIO_URL,
  } = inputs;

  const { publishedId, draftId } = sermonDocumentIds(video.youtubeId);
  const existing = await inspectExistingSermon(client, video.youtubeId);
  const sermonDurationSeconds = Math.max(
    60,
    segmentation.sermonEndSeconds - segmentation.sermonStartSeconds,
  );
  const duration = formatSeconds(sermonDurationSeconds);
  const allWarnings = [...attribution.warnings, ...extracted.warnings];
  const studioUrl = buildStudioDocumentUrl(studioBaseUrl, publishedId);

  const baseSummary = {
    documentId: draftId,
    youtubeId: video.youtubeId,
    youtubeUrl: video.url,
    title: extracted.title,
    serviceType: segmentation.serviceType,
    publishedAt: video.publishedAt,
    sermonStartSeconds: segmentation.sermonStartSeconds,
    duration,
    speakerDisplayName:
      attribution.speakerDisplayName ||
      (attribution.suggestedGuestSpeaker
        ? `${attribution.suggestedGuestSpeaker} (unassigned guest)`
        : "Unassigned speaker"),
    speakerConfidence: attribution.confidence,
    reviewStatus: attribution.reviewStatus,
    transcriptSource,
    quote: extracted.quote,
    contributors: attribution.contributors.map((c) => ({
      displayName: c.displayName,
      role: c.role,
    })),
    warnings: allWarnings,
    studioUrl,
  };

  if (existing.locked) {
    return { ...baseSummary, action: "skipped_locked" };
  }

  if ((existing.publishedExists || existing.draftExists) && !force) {
    return { ...baseSummary, action: "skipped_existing" };
  }

  if (dryRun) {
    return { ...baseSummary, action: "dry_run" };
  }

  const slug =
    existing.existingSlug ||
    (await resolveUniqueSlug(client, extracted.title, video.publishedAt, publishedId, draftId));

  const draftDocument: Record<string, unknown> = {
    _id: draftId,
    _type: "sermon",
    site: CHURCH_MAIN_SITE,
    title: extracted.title,
    slug: { _type: "slug", current: slug },
    publishedAt: video.publishedAt,
    serviceType: segmentation.serviceType,
    youtubeId: video.youtubeId,
    sermonStartSeconds: segmentation.sermonStartSeconds,
    sermonEndSeconds: segmentation.sermonEndSeconds,
    duration,
    primaryScripture: extracted.primaryScripture,
    summary: extracted.summary,
    quote: extracted.quote,
    keyScriptures: extracted.keyScriptures.map((item, idx) => ({
      _key: `scr-${idx}`,
      _type: "sermonScripture",
      reference: item.reference,
      note: item.note,
      ...(typeof item.timestampSeconds === "number"
        ? { timestampSeconds: item.timestampSeconds }
        : {}),
    })),
    keyPoints: extracted.keyPoints,
    contributors: attribution.contributors.map((contributor, idx) => ({
      _key: `contrib-${idx}`,
      _type: "sermonContributor",
      person: { _type: "reference", _ref: contributor.personId },
      role: contributor.role,
      ...(typeof contributor.timestampSeconds === "number"
        ? { timestampSeconds: contributor.timestampSeconds }
        : {}),
      ...(contributor.note ? { note: contributor.note } : {}),
    })),
    transcriptSegments: extracted.transcriptSegments.map((segment, idx) => ({
      _key: `seg-${idx}`,
      _type: "transcriptSegment",
      startSeconds: segment.startSeconds,
      timestamp: segment.timestamp,
      ...(segment.heading ? { heading: segment.heading } : {}),
      text: segment.text,
    })),
    automation: {
      _type: "sermonAutomation",
      reviewStatus: attribution.reviewStatus,
      lockFromAutomation: false,
      transcriptSource,
      youtubeVideoUrl: video.url,
      youtubeTitle: video.title,
      speakerConfidence: attribution.confidence,
      attributionSummary: attribution.attributionSummary,
      ...(attribution.suggestedGuestSpeaker
        ? { suggestedGuestSpeaker: attribution.suggestedGuestSpeaker }
        : {}),
      ...(extracted.suggestedSeries ? { suggestedSeries: extracted.suggestedSeries } : {}),
      warnings: allWarnings,
      ingestedAt: new Date().toISOString(),
      pipelineVersion: PIPELINE_VERSION,
      ...(inputs.detectedVoiceEmbedding?.length
        ? {
            detectedVoiceEmbedding: inputs.detectedVoiceEmbedding,
            ...(inputs.detectedVoiceModel ? { detectedVoiceModel: inputs.detectedVoiceModel } : {}),
          }
        : {}),
    },
  };

  if (attribution.speakerPersonId) {
    draftDocument.speaker = {
      _type: "reference",
      _ref: attribution.speakerPersonId,
    };
  }

  if (extracted.seriesId) {
    draftDocument.series = {
      _type: "reference",
      _ref: extracted.seriesId,
    };
  }

  await client.createOrReplace(draftDocument as { _id: string; _type: string });

  return {
    ...baseSummary,
    action: existing.draftExists ? "updated_draft" : "created_draft",
  };
}

export async function savePersonVoiceEmbedding(
  client: SanityClient,
  personId: string,
  embedding: number[],
  modelName: string,
  sampleCount = 1,
): Promise<void> {
  await client
    .patch(personId)
    .set({
      voiceEmbedding: embedding,
      voiceSampleCount: sampleCount,
      voiceEmbeddingModel: modelName,
      voiceEnrolledAt: new Date().toISOString(),
    })
    .commit();
}
