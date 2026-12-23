import {
  enforceSanityProductionConfig,
  memoizePromise,
} from "@churchwebsite/newsletters";
import { createClient } from "@sanity/client";
import { defineQuery } from "groq";

import type { CHURCH_MAIN_SERMONS_QUERY_RESULT } from "../sanity.types";

const CHURCH_MAIN_SITE = "churchMain";
const SANITY_API_VERSION = "2026-08-13";
const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export const CHURCH_MAIN_SERMONS_QUERY = defineQuery(/* groq */ `
  *[
    _type == "sermon" &&
    site == "churchMain" &&
    defined(slug.current) &&
    defined(publishedAt) &&
    defined(youtubeId)
  ] | order(publishedAt desc, _createdAt desc) {
    _id,
    title,
    "slug": slug.current,
    publishedAt,
    serviceType,
    youtubeId,
    sermonStartSeconds,
    sermonEndSeconds,
    duration,
    primaryScripture,
    summary,
    quote,
    keyScriptures[] {
      reference,
      note,
      timestampSeconds
    },
    keyPoints,
    transcriptSegments[] {
      startSeconds,
      timestamp,
      heading,
      text
    },
    series-> {
      title,
      "slug": slug.current
    },
    speaker-> {
      name,
      honorific,
      role,
      isGuest,
      "slug": slug.current,
      photo {
        alt,
        decorative,
        "url": asset->url
      }
    },
    contributors[] {
      role,
      timestampSeconds,
      note,
      person-> {
        name,
        honorific,
        role,
        "slug": slug.current
      }
    },
    seo {
      title,
      description
    }
  }
`);

type SanitySermon = CHURCH_MAIN_SERMONS_QUERY_RESULT[number];

export interface MessageSpeakerProfile {
  displayName: string;
  role?: string;
  isGuest: boolean;
  slug?: string;
  photoUrl?: string;
  photoAlt?: string;
}

export interface MessageContributor {
  displayName: string;
  role: string;
  timestampSeconds?: number;
  note?: string;
}

export interface MessageTranscriptSegment {
  startSeconds: number;
  timestamp: string;
  heading?: string;
  text: string;
}

export interface Message {
  slug: string;
  title: string;
  speaker: string;
  speakerProfile: MessageSpeakerProfile;
  contributors: MessageContributor[];
  date: string;
  isoDate: string;
  serviceType: string;
  series: string;
  duration: string;
  scripture: string;
  youtubeId: string;
  sermonStartSeconds: number;
  summary: string;
  quote: string;
  transcript: string[];
  transcriptSegments: MessageTranscriptSegment[];
  keyScriptures: Array<{
    reference: string;
    note: string;
    timestampSeconds?: number;
  }>;
  keyPoints: string[];
  seo: {
    title: string;
    description: string;
  };
}

function formatServiceDate(isoDate: string): string {
  const parsed = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

function formatDisplayName(
  honorific?: string | null,
  name?: string | null,
): string {
  return [honorific?.trim(), name?.trim()].filter(Boolean).join(" ");
}

function normalizeSanitySermon(sermon: SanitySermon): Message | undefined {
  if (
    !sermon.slug ||
    !sermon.title ||
    !sermon.publishedAt ||
    !sermon.youtubeId ||
    !sermon.summary ||
    !sermon.quote ||
    !sermon.transcriptSegments?.length
  ) {
    console.warn(
      `Skipping incomplete ${CHURCH_MAIN_SITE} sermon ${sermon._id}.`,
    );
    return undefined;
  }

  if (!YOUTUBE_ID_PATTERN.test(sermon.youtubeId)) {
    console.warn(
      `Skipping ${CHURCH_MAIN_SITE} sermon ${sermon._id}: invalid YouTube video ID.`,
    );
    return undefined;
  }

  const speakerDisplayName =
    formatDisplayName(sermon.speaker?.honorific, sermon.speaker?.name) ||
    "Cornerstone Assembly";

  const speakerProfile: MessageSpeakerProfile = {
    displayName: speakerDisplayName,
    role: sermon.speaker?.role ?? undefined,
    isGuest: sermon.speaker?.isGuest ?? false,
    slug: sermon.speaker?.slug ?? undefined,
    photoUrl: sermon.speaker?.photo?.url ?? undefined,
    photoAlt: sermon.speaker?.photo?.decorative
      ? ""
      : (sermon.speaker?.photo?.alt ?? speakerDisplayName),
  };

  const contributors = (sermon.contributors ?? []).flatMap(
    (item): MessageContributor[] => {
      const displayName = formatDisplayName(
        item.person?.honorific,
        item.person?.name,
      );
      if (!displayName || !item.role) return [];
      return [
        {
          displayName,
          role: item.role,
          timestampSeconds: item.timestampSeconds ?? undefined,
          note: item.note ?? undefined,
        },
      ];
    },
  );

  const transcriptSegments: MessageTranscriptSegment[] =
    sermon.transcriptSegments
      .filter((segment) => Boolean(segment.text?.trim()))
      .map((segment) => ({
        startSeconds: segment.startSeconds ?? 0,
        timestamp: segment.timestamp || "00:00",
        heading: segment.heading ?? undefined,
        text: segment.text.trim(),
      }));

  if (transcriptSegments.length === 0) {
    return undefined;
  }

  const keyScriptures = (sermon.keyScriptures ?? [])
    .filter((item) => Boolean(item.reference && item.note))
    .map((item) => ({
      reference: item.reference,
      note: item.note,
      timestampSeconds: item.timestampSeconds ?? undefined,
    }));

  const keyPoints = (sermon.keyPoints ?? [])
    .map((point) => point.trim())
    .filter(Boolean);

  const serviceType = sermon.serviceType || "Sunday Service";
  const series = sermon.series?.title || serviceType;

  return {
    slug: sermon.slug,
    title: sermon.title,
    speaker: speakerDisplayName,
    speakerProfile,
    contributors,
    date: formatServiceDate(sermon.publishedAt),
    isoDate: sermon.publishedAt,
    serviceType,
    series,
    duration: sermon.duration || "00:00",
    scripture: sermon.primaryScripture || keyScriptures[0]?.reference || "",
    youtubeId: sermon.youtubeId,
    sermonStartSeconds: Math.max(0, Math.floor(sermon.sermonStartSeconds ?? 0)),
    summary: sermon.summary,
    quote: sermon.quote,
    transcript: transcriptSegments.map((segment) => segment.text),
    transcriptSegments,
    keyScriptures,
    keyPoints,
    seo: {
      title: sermon.seo?.title || `${sermon.title} | RCCG Cornerstone Assembly`,
      description:
        sermon.seo?.description ||
        `${sermon.summary} Watch the message and read the complete transcript.`,
    },
  };
}

async function loadMessages(): Promise<Message[]> {
  const projectId = import.meta.env.PUBLIC_SANITY_PROJECT_ID;
  const dataset = import.meta.env.PUBLIC_SANITY_DATASET;
  const token = import.meta.env.SANITY_API_READ_TOKEN;

  enforceSanityProductionConfig({
    deployment: import.meta.env.VERCEL_ENV,
    projectId,
    dataset,
    token,
    label: "Church Main",
  });

  if (!projectId || !dataset) {
    throw new Error(
      "Church Main requires PUBLIC_SANITY_PROJECT_ID and PUBLIC_SANITY_DATASET.",
    );
  }

  try {
    const client = createClient({
      projectId,
      dataset,
      apiVersion: SANITY_API_VERSION,
      useCdn: false,
      perspective: "published",
      token,
    });
    const result: CHURCH_MAIN_SERMONS_QUERY_RESULT = await client.fetch(
      CHURCH_MAIN_SERMONS_QUERY,
    );

    // Astro fails the whole build when two pages share a path, so keep only the newest sermon.
    const messagesBySlug = new Map<string, Message>();
    for (const sermon of result) {
      const message = normalizeSanitySermon(sermon);
      if (!message) continue;
      if (messagesBySlug.has(message.slug)) {
        console.warn(
          `Skipping ${CHURCH_MAIN_SITE} sermon ${sermon._id}: slug "${message.slug}" is already used by a newer sermon.`,
        );
        continue;
      }
      messagesBySlug.set(message.slug, message);
    }
    return [...messagesBySlug.values()];
  } catch (error) {
    throw new Error("Unable to fetch Church Main sermons from Sanity.", {
      cause: error,
    });
  }
}

const getCachedMessages = import.meta.env.DEV
  ? loadMessages
  : memoizePromise(loadMessages);

export function getMessages(): Promise<Message[]> {
  return getCachedMessages();
}

export async function getLatestMessage(): Promise<Message | undefined> {
  return (await getMessages())[0];
}

export function getMessageFilters(list: readonly Message[]) {
  return {
    series: [...new Set(list.map((message) => message.series).filter(Boolean))],
    speakers: [
      ...new Set(list.map((message) => message.speaker).filter(Boolean)),
    ],
    years: [
      ...new Set(
        list.map((message) => message.isoDate.slice(0, 4)).filter(Boolean),
      ),
    ],
    serviceTypes: [
      ...new Set(list.map((message) => message.serviceType).filter(Boolean)),
    ],
  };
}
