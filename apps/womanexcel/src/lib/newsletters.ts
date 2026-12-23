import {
  getSafeNewsletterHref,
  isExternalNewsletterHref,
  memoizePromise,
} from "@churchwebsite/newsletters";
import { defineQuery } from "groq";

import { getWomanExcelSanityClient, WOMAN_EXCEL_SITE } from "../data/sanity";
import {
  getSanityImageDimensions,
  getSanityImageObjectPosition,
  getSanityImageSrcSet,
  getSanityImageUrl,
} from "../data/sanity-image";
import type { WOMAN_EXCEL_NEWSLETTERS_QUERY_RESULT } from "../sanity.types";

const COVER_IMAGE_WIDTH = 1536;
const COVER_IMAGE_WIDTHS = [640, 1024, 1536] as const;

export const WOMAN_EXCEL_NEWSLETTERS_QUERY = defineQuery(/* groq */ `
  *[
    _type == "newsletterIssue" &&
    site == "womanExcel" &&
    defined(slug.current) &&
    defined(publishedAt)
  ] | order(issue desc, publishedAt desc, slug.current asc) {
    _id,
    title,
    "slug": slug.current,
    publishedAt,
    issue,
    excerpt,
    coverImage {
      alt,
      decorative,
      "asset": { "_ref": asset->_id },
      crop,
      hotspot,
      "dimensions": asset->metadata.dimensions
    },
    relatedLink {
      label,
      href
    },
    seo {
      title,
      description
    },
    body[] {
      ...,
      _type == "editorialImage" => {
        alt,
        decorative,
        "asset": { "_ref": asset->_id },
        crop,
        hotspot,
        "dimensions": asset->metadata.dimensions
      }
    }
  }
`);

type SanityNewsletter = WOMAN_EXCEL_NEWSLETTERS_QUERY_RESULT[number];

export type Newsletter = {
  id: string;
  title: string;
  slug: string;
  publishedAt: Date;
  issue?: number;
  excerpt: string;
  coverImage?: {
    url: string;
    srcSet?: string;
    alt: string;
    decorative: boolean;
    width?: number;
    height?: number;
    objectPosition: string;
  };
  relatedLink?: { label?: string; href: string };
  seo?: { title?: string; description?: string };
  body: NonNullable<SanityNewsletter["body"]>;
};

type CoverSlot = {
  /** Viewport width (px) at or below which the slot goes full width. */
  collapseAt: number;
  /** Slot width above that breakpoint, in vw. */
  vw: number;
  /** Set for fluid slots with a minimum height, in px. */
  minHeight?: number;
  /** Set for slots with a fixed width / height ratio. */
  aspectRatio?: number;
};

/**
 * Builds `sizes` for a cover shown with `object-fit: cover`. A cover wider than
 * its slot is scaled to the slot's height, so it renders wider than the slot.
 */
export function getCoverSizes(
  cover: { width?: number; height?: number },
  { collapseAt, vw, minHeight = 0, aspectRatio }: CoverSlot,
): string {
  const coverRatio =
    cover.width && cover.height ? cover.width / cover.height : 0;
  const renderedVw = aspectRatio
    ? Math.ceil(vw * Math.max(1, coverRatio / aspectRatio))
    : vw;

  // Below this viewport width, the minimum height decides the rendered width.
  const minWidth = Math.round(minHeight * coverRatio);
  const minWidthUntil = Math.floor((minWidth / renderedVw) * 100);
  const minWidthSize =
    minWidthUntil > collapseAt
      ? `(max-width: ${minWidthUntil}px) ${minWidth}px, `
      : "";

  return `(max-width: ${collapseAt}px) 100vw, ${minWidthSize}${renderedVw}vw`;
}

function fromSanity(newsletter: SanityNewsletter): Newsletter | undefined {
  if (
    !newsletter.title ||
    !newsletter.slug ||
    !newsletter.publishedAt ||
    !newsletter.excerpt ||
    !newsletter.body?.length
  ) {
    console.warn(
      `Skipping incomplete ${WOMAN_EXCEL_SITE} newsletter ${newsletter._id}.`,
    );
    return undefined;
  }

  const coverUrl = newsletter.coverImage
    ? getSanityImageUrl(newsletter.coverImage, { width: COVER_IMAGE_WIDTH })
    : undefined;
  const coverDimensions = newsletter.coverImage
    ? getSanityImageDimensions(newsletter.coverImage, {
        width: COVER_IMAGE_WIDTH,
      })
    : {};
  const coverImage =
    coverUrl && newsletter.coverImage
      ? {
          url: coverUrl,
          srcSet: getSanityImageSrcSet(
            newsletter.coverImage,
            COVER_IMAGE_WIDTHS,
          ),
          alt: newsletter.coverImage.decorative
            ? ""
            : (newsletter.coverImage.alt ?? ""),
          decorative: newsletter.coverImage.decorative ?? false,
          width: coverDimensions.width,
          height: coverDimensions.height,
          objectPosition: getSanityImageObjectPosition(newsletter.coverImage),
        }
      : undefined;
  const relatedHref = getSafeNewsletterHref(newsletter.relatedLink?.href);

  return {
    id: newsletter._id,
    title: newsletter.title,
    slug: newsletter.slug,
    publishedAt: new Date(newsletter.publishedAt),
    issue: newsletter.issue ?? undefined,
    excerpt: newsletter.excerpt,
    coverImage,
    relatedLink: relatedHref
      ? {
          label: newsletter.relatedLink?.label ?? undefined,
          href: relatedHref,
        }
      : undefined,
    seo: newsletter.seo
      ? {
          title: newsletter.seo.title ?? undefined,
          description: newsletter.seo.description ?? undefined,
        }
      : undefined,
    body: newsletter.body,
  };
}

async function loadWomanExcelNewsletters(): Promise<Newsletter[]> {
  const client = getWomanExcelSanityClient();

  try {
    const result: WOMAN_EXCEL_NEWSLETTERS_QUERY_RESULT = await client.fetch(
      WOMAN_EXCEL_NEWSLETTERS_QUERY,
    );
    return result.flatMap((newsletter) => {
      const normalized = fromSanity(newsletter);
      return normalized ? [normalized] : [];
    });
  } catch (error) {
    throw new Error("Unable to fetch Woman Excel newsletters from Sanity.", {
      cause: error,
    });
  }
}

export const getWomanExcelNewsletters = import.meta.env.DEV
  ? loadWomanExcelNewsletters
  : memoizePromise(loadWomanExcelNewsletters);

export function isExternalNewsletterLink(href: string): boolean {
  return isExternalNewsletterHref(href);
}
