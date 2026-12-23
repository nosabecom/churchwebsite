import {
  getSafeNewsletterHref,
  isExternalNewsletterHref,
  memoizePromise,
} from "@churchwebsite/newsletters";
import type { SanityQueries } from "@sanity/client";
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

// Looking the query up by its exact text fails type checking when it was edited
// without rerunning `pnpm typegen`; `client.fetch` alone would fall back to any.
type SanityNewsletter =
  SanityQueries[typeof WOMAN_EXCEL_NEWSLETTERS_QUERY][number];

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
  /** Minimum height at or below `collapseAt`, when it differs. */
  collapsedMinHeight?: number;
  /** Set for slots with a fixed width / height ratio. */
  aspectRatio?: number;
};

/**
 * Builds `sizes` for a cover shown with `object-fit: cover`. A cover wider than
 * its slot is scaled to the slot's height, so it renders wider than the slot.
 */
export function getCoverSizes(
  cover: { width?: number; height?: number },
  {
    collapseAt,
    vw,
    minHeight = 0,
    collapsedMinHeight = minHeight,
    aspectRatio,
  }: CoverSlot,
): string {
  const coverRatio =
    cover.width && cover.height ? cover.width / cover.height : 0;

  const measure = (slotVw: number, slotMinHeight: number) => {
    const renderedVw = aspectRatio
      ? Math.ceil(slotVw * Math.max(1, coverRatio / aspectRatio))
      : slotVw;
    const minWidth = Math.round(slotMinHeight * coverRatio);
    // Up to this viewport width, the minimum height decides the rendered width.
    const minWidthUntil = Math.floor((minWidth * 100) / renderedVw);
    return { renderedVw, minWidth, minWidthUntil };
  };
  const collapsed = measure(100, collapsedMinHeight);
  const expanded = measure(vw, minHeight);

  // Ascending breakpoints: browsers use the first clause that matches.
  const clauses: { until: number; size: string }[] = [];
  if (collapsed.minWidthUntil > 0) {
    clauses.push({
      until: Math.min(collapsed.minWidthUntil, collapseAt),
      size: `${collapsed.minWidth}px`,
    });
  }
  if (collapsed.minWidthUntil < collapseAt) {
    clauses.push({ until: collapseAt, size: `${collapsed.renderedVw}vw` });
  }
  if (expanded.minWidthUntil > collapseAt) {
    clauses.push({
      until: expanded.minWidthUntil,
      size: `${expanded.minWidth}px`,
    });
  }
  const fallback = `${expanded.renderedVw}vw`;

  return [
    ...clauses
      // Skip a clause when the next one gives the same size anyway.
      .filter(({ size }, i) => size !== (clauses[i + 1]?.size ?? fallback))
      .map(({ until, size }) => `(max-width: ${until}px) ${size}`),
    fallback,
  ].join(", ");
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
