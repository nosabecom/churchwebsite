import { createImageUrlBuilder } from "@sanity/image-url";

export interface SanityImageCrop {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface SanityImageHotspot {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SanityImageSource {
  asset?: {
    _ref?: string | null;
  } | null;
  crop?: SanityImageCrop | null;
  hotspot?: SanityImageHotspot | null;
  dimensions?: { width?: number | null; height?: number | null } | null;
}

export interface SanityImageUrlOptions {
  width?: number;
  height?: number;
}

interface PixelSize {
  width: number;
  height: number;
}

const ASSET_REF_PATTERN = /^image-[\w]+-([1-9]\d*)x([1-9]\d*)-\w+$/;

/** Rounds to whole pixels; undefined for anything that is not at least 1px. */
function toPixels(value: number | null | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const pixels = Math.round(value);
  return pixels >= 1 ? pixels : undefined;
}

function isFraction(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function getSourceSize(image: SanityImageSource): PixelSize | undefined {
  const width = toPixels(image.dimensions?.width);
  const height = toPixels(image.dimensions?.height);
  if (width && height) return { width, height };

  const match = ASSET_REF_PATTERN.exec(image.asset?._ref ?? "");
  return match
    ? { width: Number(match[1]), height: Number(match[2]) }
    : undefined;
}

/**
 * Returns the usable editor crop and the pixel size it leaves. A malformed
 * crop, or one that leaves no pixels, is ignored in favour of the full image.
 */
function resolveCrop(image: SanityImageSource): {
  crop?: SanityImageCrop;
  size?: PixelSize;
} {
  const source = getSourceSize(image);
  const crop = image.crop;
  if (
    !crop ||
    ![crop.top, crop.bottom, crop.left, crop.right].every(isFraction) ||
    crop.left + crop.right >= 1 ||
    crop.top + crop.bottom >= 1
  ) {
    return { size: source };
  }
  if (!source) return { crop };

  // Match the pixel rounding used by @sanity/image-url.
  const width = Math.round(
    source.width -
      crop.right * source.width -
      Math.round(crop.left * source.width),
  );
  const height = Math.round(
    source.height -
      crop.bottom * source.height -
      Math.round(crop.top * source.height),
  );
  return width > 0 && height > 0
    ? { crop, size: { width, height } }
    : { size: source };
}

function resolveHotspot(
  image: SanityImageSource,
): SanityImageHotspot | undefined {
  const hotspot = image.hotspot;
  return hotspot &&
    isFraction(hotspot.x) &&
    isFraction(hotspot.y) &&
    Number.isFinite(hotspot.width) &&
    Number.isFinite(hotspot.height) &&
    hotspot.width >= 0 &&
    hotspot.height >= 0
    ? hotspot
    : undefined;
}

/** Drops invalid sizes and caps one-axis requests so images never upscale. */
function resolveTarget(
  options: SanityImageUrlOptions,
  size: PixelSize | undefined,
): SanityImageUrlOptions {
  const width = toPixels(options.width);
  const height = toPixels(options.height);
  if (width && height) return { width, height };
  if (width) return { width: Math.min(width, size?.width ?? width) };
  if (height) return { height: Math.min(height, size?.height ?? height) };
  return {};
}

function getBuilder() {
  const projectId = import.meta.env.PUBLIC_SANITY_PROJECT_ID;
  const dataset = import.meta.env.PUBLIC_SANITY_DATASET;

  if (!projectId || !dataset) {
    throw new Error(
      "Woman Excel requires PUBLIC_SANITY_PROJECT_ID and PUBLIC_SANITY_DATASET.",
    );
  }

  return createImageUrlBuilder({ projectId, dataset });
}

/**
 * Builds an optimized Sanity image URL that respects editor-defined
 * crop and hotspot data. One-axis requests never exceed the cropped source.
 * Returns undefined when the image has no valid asset.
 */
export function getSanityImageUrl(
  image: SanityImageSource | null | undefined,
  options: SanityImageUrlOptions = {},
): string | undefined {
  if (!image?.asset?._ref || !ASSET_REF_PATTERN.test(image.asset._ref)) {
    return undefined;
  }

  const { crop, size } = resolveCrop(image);
  const { width, height } = resolveTarget(options, size);

  let url = getBuilder().image({
    asset: { _ref: image.asset._ref },
    crop,
    hotspot: resolveHotspot(image),
  });
  if (width) url = url.width(width);
  if (height) url = url.height(height);
  if (width || height) url = url.fit(width && height ? "crop" : "max");
  return url.auto("format").url();
}

/**
 * Builds a responsive srcset string for one-axis width-resized Sanity images.
 * Widths are capped at the cropped source so descriptors match real pixels.
 * Returns undefined when the image has no valid asset or no valid widths.
 */
export function getSanityImageSrcSet(
  image: SanityImageSource | null | undefined,
  widths: readonly number[],
): string | undefined {
  if (!image) return undefined;

  const { size } = resolveCrop(image);
  const validWidths = [
    ...new Set(
      widths.flatMap((width) => resolveTarget({ width }, size).width ?? []),
    ),
  ].sort((a, b) => a - b);

  if (validWidths.length === 0) return undefined;

  const entries: string[] = [];
  for (const width of validWidths) {
    const url = getSanityImageUrl(image, { width });
    if (!url) return undefined;
    entries.push(`${url} ${width}w`);
  }

  return entries.join(", ");
}

/**
 * Derives rendered dimensions for a resized image, preserving the
 * cropped source aspect ratio when only one target dimension is given.
 */
export function getSanityImageDimensions(
  image: SanityImageSource,
  options: SanityImageUrlOptions = {},
): { width?: number; height?: number } {
  const { size } = resolveCrop(image);
  if (!size) return {};

  const { width, height } = resolveTarget(options, size);
  if (width && height) return { width, height };
  if (width) {
    return {
      width,
      height: Math.max(1, Math.round((size.height / size.width) * width)),
    };
  }
  if (height) {
    return {
      width: Math.max(1, Math.round((size.width / size.height) * height)),
      height,
    };
  }
  return size;
}

/** Keep the editor's focal point when CSS object-cover crops a fluid container. */
export function getSanityImageObjectPosition(image: SanityImageSource): string {
  const hotspot = resolveHotspot(image);
  if (!hotspot) return "50% 50%";

  const { left, right, top, bottom } = resolveCrop(image).crop ?? {
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  };
  const x = Math.min(1, Math.max(0, (hotspot.x - left) / (1 - left - right)));
  const y = Math.min(1, Math.max(0, (hotspot.y - top) / (1 - top - bottom)));
  return `${x * 100}% ${y * 100}%`;
}
