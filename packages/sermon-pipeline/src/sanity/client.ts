import { createClient, type SanityClient } from "@sanity/client";

import type {
  ContributorRole,
  DirectoryPerson,
  DirectorySeries,
  ExtractedSermonContent,
  NotificationStatus,
  PipelineDraftSummary,
  ReviewStatus,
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

/**
 * Voiceprints are biometric data. The dot in these IDs makes them private Sanity documents:
 * unauthenticated queries can never read them, whatever the dataset's ACL is.
 */
export function personVoiceprintId(personId: string): string {
  return `voiceprint.${personId}`;
}

export function sermonVoiceprintId(publishedSermonId: string): string {
  return `voiceprint.sermon-${publishedSermonId}`;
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
  _rev?: string;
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
  photoUrl?: string;
}

interface RawPersonVoiceprint {
  _id: string;
  personId?: string;
  voiceEmbedding?: number[];
  voiceSampleCount?: number;
  voiceEmbeddingModel?: string;
  voiceEnrolledSermonIds?: string[];
}

export async function fetchPeopleDirectory(client: SanityClient): Promise<DirectoryPerson[]> {
  const rows = await client.fetch<RawSanityPerson[]>(
    `*[_type == "person" && $site in sites && !(_id in path("drafts.**"))] | order(name asc) {
      _id,
      _rev,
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
      "photoUrl": photo.asset->url
    }`,
    { site: CHURCH_MAIN_SITE },
  );
  const voiceprints = await client.fetch<RawPersonVoiceprint[]>(
    `*[_id in $voiceprintIds] {
      _id,
      personId,
      voiceEmbedding,
      voiceSampleCount,
      voiceEmbeddingModel,
      voiceEnrolledSermonIds
    }`,
    { voiceprintIds: rows.map((row) => personVoiceprintId(row._id)) },
  );
  const voiceprintsById = new Map(voiceprints.map((doc) => [doc._id, doc]));

  return rows
    .filter((row) => Boolean(row.name?.trim()))
    .map((row) => {
      const name = row.name!.trim();
      const honorific = row.honorific?.trim() || undefined;
      const voiceprint = voiceprintsById.get(personVoiceprintId(row._id));
      return {
        _id: row._id,
        _rev: row._rev,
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
        voiceEmbedding: voiceprint?.voiceEmbedding,
        voiceSampleCount:
          voiceprint?.voiceSampleCount ?? (voiceprint?.voiceEmbedding?.length ? 1 : 0),
        voiceEmbeddingModel: voiceprint?.voiceEmbeddingModel,
        voiceEnrolledSermonIds: voiceprint?.voiceEnrolledSermonIds ?? [],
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
  /** Distinct sermons (draft + published count as one) that already use this YouTube video. */
  matchCount: number;
  /** Base ID (without `drafts.`) that updates must target; may be a manually created UUID doc. */
  targetPublishedId: string;
  draftId: string;
  draftRev?: string;
  publishedExists: boolean;
  draftExists: boolean;
  locked: boolean;
  existingSlug?: string;
  existingSeo?: Record<string, unknown>;
  existingSeriesRef?: string;
  reviewStatus?: ReviewStatus;
  notificationStatus?: NotificationStatus;
}

export async function inspectExistingSermon(
  client: SanityClient,
  youtubeId: string,
): Promise<ExistingSermonState> {
  const defaultIds = sermonDocumentIds(youtubeId);
  const docs = await client.fetch<
    Array<{
      _id: string;
      _rev?: string;
      slug?: string;
      seo?: Record<string, unknown>;
      seriesRef?: string;
      automation?: {
        lockFromAutomation?: boolean;
        reviewStatus?: ReviewStatus;
        notificationStatus?: NotificationStatus;
      };
    }>
  >(
    `*[_id in [$publishedId, $draftId] || (_type == "sermon" && site == $site && youtubeId == $youtubeId)] {
      _id,
      _rev,
      "slug": slug.current,
      seo,
      "seriesRef": series._ref,
      automation { lockFromAutomation, reviewStatus, notificationStatus }
    }`,
    { ...defaultIds, site: CHURCH_MAIN_SITE, youtubeId },
    { perspective: "raw" },
  );

  const baseIds = [
    ...new Set(docs.map((d) => d._id.replace(/^(?:drafts|versions\.[^.]+)\./, ""))),
  ];
  const targetPublishedId = baseIds[0] ?? defaultIds.publishedId;
  const draftId = `drafts.${targetPublishedId}`;
  const published = docs.find((d) => d._id === targetPublishedId);
  const draft = docs.find((d) => d._id === draftId);

  return {
    matchCount: baseIds.length,
    targetPublishedId,
    draftId,
    draftRev: draft?._rev,
    publishedExists: Boolean(published),
    draftExists: Boolean(draft),
    locked: docs.some(
      (d) =>
        d.automation?.lockFromAutomation === true || d.automation?.reviewStatus === "approved",
    ),
    existingSlug: draft?.slug || published?.slug,
    existingSeo: draft?.seo ?? published?.seo,
    existingSeriesRef: draft?.seriesRef ?? published?.seriesRef,
    reviewStatus: draft?.automation?.reviewStatus ?? published?.automation?.reviewStatus,
    notificationStatus:
      draft?.automation?.notificationStatus ?? published?.automation?.notificationStatus,
  };
}

/** Why automation must leave this video alone, or undefined when it may write a draft. */
export function getSkipAction(
  existing: ExistingSermonState,
  force: boolean,
): Extract<PipelineDraftSummary["action"], `skipped_${string}`> | undefined {
  if (existing.locked) return "skipped_locked";
  if (existing.matchCount > 1) return "skipped_ambiguous";
  if (force) return undefined;
  if (existing.reviewStatus === "ignored") return "skipped_ignored";
  return existing.matchCount > 0 ? "skipped_existing" : undefined;
}

/** `/messages/archive` is a real page, so a sermon with this slug would be unreachable. */
const RESERVED_SLUGS = new Set(["archive"]);

export async function resolveUniqueSlug(
  client: SanityClient,
  baseTitle: string,
  publishedAt: string,
  publishedId: string,
  draftId: string,
): Promise<string> {
  const base = slugifyTitle(baseTitle, 75);
  const suffix = publishedId.slice(-4).toLowerCase().replace(/[^a-z0-9]/g, "") || "msg";
  const candidates = [
    base,
    `${base}-${publishedAt}`,
    `${base}-${publishedAt}-${suffix}`,
  ].filter((candidate) => !RESERVED_SLUGS.has(candidate));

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
  notificationStatus?: NotificationStatus;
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
    notificationStatus = "pending",
    force = false,
    dryRun = false,
    studioBaseUrl = process.env.SANITY_STUDIO_URL,
  } = inputs;

  const existing = await inspectExistingSermon(client, video.youtubeId);
  const { targetPublishedId: publishedId, draftId } = existing;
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

  const skipAction = getSkipAction(existing, force);
  if (skipAction) {
    return { ...baseSummary, action: skipAction };
  }

  if (dryRun) {
    return { ...baseSummary, action: "dry_run" };
  }

  const slug =
    existing.existingSlug && !RESERVED_SLUGS.has(existing.existingSlug)
      ? existing.existingSlug
      : await resolveUniqueSlug(client, extracted.title, video.publishedAt, publishedId, draftId);
  const ingestedAt = new Date().toISOString();

  const draftFields: Record<string, unknown> = {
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
      notificationStatus,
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
      ingestedAt,
      pipelineVersion: PIPELINE_VERSION,
    },
  };

  if (attribution.speakerPersonId) {
    draftFields.speaker = {
      _type: "reference",
      _ref: attribution.speakerPersonId,
    };
  }

  // Keep a reviewer's series when this extraction did not match one itself.
  const seriesRef = extracted.seriesId ?? existing.existingSeriesRef;
  if (seriesRef) {
    draftFields.series = { _type: "reference", _ref: seriesRef };
  }

  if (existing.draftExists) {
    if (!existing.draftRev) throw new Error(`Draft ${draftId} has no revision to guard the update.`);
    // The revision guard rejects this write if anyone edited or locked the draft in the meantime.
    // `seo` is reviewer-owned and deliberately left untouched.
    const patch = client.patch(draftId).ifRevisionId(existing.draftRev).set(draftFields);
    await (attribution.speakerPersonId ? patch : patch.unset(["speaker"])).commit();
  } else {
    const stored = await client.createIfNotExists<{ automation?: { ingestedAt?: string } }>({
      _id: draftId,
      _type: "sermon",
      ...draftFields,
      ...(existing.existingSeo ? { seo: existing.existingSeo } : {}),
    });
    if (stored?.automation?.ingestedAt !== ingestedAt) {
      console.warn(`  ${draftId} was created by another run in the meantime; leaving it unchanged.`);
      return { ...baseSummary, action: "skipped_existing" };
    }
  }

  if (inputs.detectedVoiceEmbedding?.length) {
    try {
      await client.createOrReplace({
        _id: sermonVoiceprintId(publishedId),
        _type: "sermonDetectedVoiceprint",
        sermonId: publishedId,
        voiceEmbedding: inputs.detectedVoiceEmbedding,
        voiceEmbeddingModel: inputs.detectedVoiceModel,
        analyzedSermonStartSeconds: segmentation.sermonStartSeconds,
        updatedAt: ingestedAt,
      });
    } catch (error) {
      // The draft itself is saved; losing the voice sample must not hide it from reviewers.
      console.warn(
        `  Could not store the private voiceprint for ${publishedId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    ...baseSummary,
    action: existing.draftExists ? "updated_draft" : "created_draft",
  };
}

/**
 * Replaces a speaker's private voiceprint; the public `person` document is never touched.
 * Explicit enrollment passes no `enrolledSermonIds`, which restarts voice learning from the clips.
 */
export async function savePersonVoiceEmbedding(
  client: SanityClient,
  personId: string,
  embedding: number[],
  modelName: string | undefined,
  sampleCount = 1,
  enrolledSermonIds: readonly string[] = [],
): Promise<void> {
  await client.createOrReplace({
    _id: personVoiceprintId(personId),
    _type: "sermonVoiceprint",
    personId,
    voiceEmbedding: embedding,
    voiceSampleCount: sampleCount,
    voiceEmbeddingModel: modelName,
    voiceEnrolledSermonIds: [...enrolledSermonIds],
    updatedAt: new Date().toISOString(),
  });
}

export async function setNotificationStatus(
  client: SanityClient,
  draftId: string,
  status: NotificationStatus,
): Promise<void> {
  await client.patch(draftId).set({ "automation.notificationStatus": status }).commit();
}

const UNNOTIFIED_LOOKBACK_MS = 14 * 24 * 60 * 60_000;
/** Longer than the CI job timeout, so drafts another run is about to announce are left alone. */
const UNNOTIFIED_MIN_AGE_MS = 60 * 60_000;

/** Recent drafts still awaiting review whose alert failed or was never sent. */
export async function fetchUnnotifiedDrafts(
  client: SanityClient,
  studioBaseUrl = process.env.SANITY_STUDIO_URL,
): Promise<PipelineDraftSummary[]> {
  const rows = await client.fetch<
    Array<
      Omit<PipelineDraftSummary, "speakerDisplayName" | "contributors" | "warnings" | "action"> & {
        speakerDisplayName?: string;
        suggestedGuestSpeaker?: string;
        contributors?: Array<{ displayName?: string; role: ContributorRole }>;
        warnings?: string[];
      }
    >
  >(
    `*[
      _type == "sermon" && site == $site && _id in path("drafts.**") &&
      automation.notificationStatus in ["pending", "failed"] &&
      automation.reviewStatus in ["needs_review", "needs_speaker"] &&
      automation.lockFromAutomation != true &&
      automation.ingestedAt > $since && automation.ingestedAt < $until
    ] | order(automation.ingestedAt asc) {
      "documentId": _id,
      youtubeId,
      "youtubeUrl": "https://www.youtube.com/watch?v=" + youtubeId,
      "title": coalesce(title, "Untitled sermon"),
      serviceType,
      publishedAt,
      "sermonStartSeconds": coalesce(sermonStartSeconds, 0),
      duration,
      "speakerDisplayName": array::join(array::compact([speaker->honorific, speaker->name]), " "),
      "suggestedGuestSpeaker": automation.suggestedGuestSpeaker,
      "speakerConfidence": coalesce(automation.speakerConfidence, 0),
      "reviewStatus": automation.reviewStatus,
      "transcriptSource": automation.transcriptSource,
      "quote": coalesce(quote, ""),
      contributors[] {
        role,
        "displayName": array::join(array::compact([person->honorific, person->name]), " ")
      },
      "warnings": automation.warnings
    }`,
    {
      site: CHURCH_MAIN_SITE,
      since: new Date(Date.now() - UNNOTIFIED_LOOKBACK_MS).toISOString(),
      until: new Date(Date.now() - UNNOTIFIED_MIN_AGE_MS).toISOString(),
    },
    { perspective: "raw" },
  );

  return rows.map(({ suggestedGuestSpeaker, ...row }) => ({
    ...row,
    speakerDisplayName:
      row.speakerDisplayName ||
      (suggestedGuestSpeaker ? `${suggestedGuestSpeaker} (unassigned guest)` : "Unassigned speaker"),
    contributors: (row.contributors ?? []).flatMap(({ displayName, role }) =>
      displayName ? [{ displayName, role }] : [],
    ),
    warnings: row.warnings ?? [],
    studioUrl: buildStudioDocumentUrl(studioBaseUrl, row.documentId.replace(/^drafts\./, "")),
    action: "created_draft",
  }));
}
