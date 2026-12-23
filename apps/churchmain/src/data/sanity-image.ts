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
}

export interface SanityImageUrlOptions {
  width?: number;
  height?: number;
}

const ASSET_REF_PATTERN = /^image-[\w]+-([1-9]\d*)x([1-9]\d*)-\w+$/;

function isFraction(value: unknown): value is number {
  return Number.isFinite(value) && Number(value) >= 0 && Number(value) <= 1;
}

function isValidCrop(crop: SanityImageCrop): boolean {
  return [crop.top, crop.bottom, crop.left, crop.right].every(isFraction);
}

function isValidHotspot(hotspot: SanityImageHotspot): boolean {
  return (
    isFraction(hotspot.x) &&
    isFraction(hotspot.y) &&
    Number.isFinite(hotspot.width) &&
    Number.isFinite(hotspot.height) &&
    hotspot.width > 0 &&
    hotspot.height > 0
  );
}

/**
 * Matches the pixel rounding used by @sanity/image-url. Returns undefined
 * when the crop is malformed or leaves no visible pixels.
 */
function getCroppedSize(
  sourceWidth: number,
  sourceHeight: number,
  crop: SanityImageCrop | null | undefined,
): { width: number; height: number } | undefined {
  if (crop == null) return { width: sourceWidth, height: sourceHeight };
  if (!isValidCrop(crop)) return undefined;

  const width = Math.round(
    sourceWidth -
      crop.right * sourceWidth -
      Math.round(crop.left * sourceWidth),
  );
  const height = Math.round(
    sourceHeight -
      crop.bottom * sourceHeight -
      Math.round(crop.top * sourceHeight),
  );
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function getBuilder() {
  const projectId = import.meta.env.PUBLIC_SANITY_PROJECT_ID;
  const dataset = import.meta.env.PUBLIC_SANITY_DATASET;

  if (!projectId || !dataset) {
    throw new Error(
      "Church Main requires PUBLIC_SANITY_PROJECT_ID and PUBLIC_SANITY_DATASET.",
    );
  }

  return createImageUrlBuilder({ projectId, dataset });
}

/**
 * Builds an optimized Sanity image URL that respects editor-defined
 * crop and hotspot data. Returns undefined when the image has no usable
 * asset or its crop is invalid, so callers can render their fallback.
 */
export function getSanityImageUrl(
  image: SanityImageSource | null | undefined,
  options: SanityImageUrlOptions = {},
): string | undefined {
  const match = image?.asset?._ref?.match(ASSET_REF_PATTERN);
  if (!image || !match) return undefined;
  if (!getCroppedSize(Number(match[1]), Number(match[2]), image.crop)) {
    return undefined;
  }

  // A malformed hotspot would put NaN in the URL; without one it is centered.
  const source =
    image.hotspot && !isValidHotspot(image.hotspot)
      ? { ...image, hotspot: undefined }
      : image;

  let url = getBuilder().image(source);
  if (options.width && options.height) {
    url = url.width(options.width).height(options.height).fit("crop");
  } else if (options.width) {
    url = url.width(options.width).fit("max");
  } else if (options.height) {
    url = url.height(options.height).fit("max");
  }
  return url.auto("format").url();
}

/**
 * Derives rendered dimensions for a resized image, preserving the
 * cropped source aspect ratio, without upscaling, when only one target
 * dimension is given.
 */
export function getSanityImageDimensions(
  image: SanityImageSource & {
    dimensions?: { width?: number; height?: number } | null;
  },
  options: SanityImageUrlOptions = {},
): { width?: number; height?: number } {
  const sourceWidth = image.dimensions?.width;
  const sourceHeight = image.dimensions?.height;
  if (
    !sourceWidth ||
    !sourceHeight ||
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0
  ) {
    return {};
  }

  const cropped = getCroppedSize(sourceWidth, sourceHeight, image.crop);
  if (!cropped) return {};
  const { width: croppedWidth, height: croppedHeight } = cropped;

  if (options.width && !options.height) {
    const width = Math.min(options.width, croppedWidth);
    return {
      width,
      height: Math.max(1, Math.round((croppedHeight / croppedWidth) * width)),
    };
  }

  if (!options.width && options.height) {
    const height = Math.min(options.height, croppedHeight);
    return {
      width: Math.max(1, Math.round((croppedWidth / croppedHeight) * height)),
      height,
    };
  }

  return {
    width: options.width ?? croppedWidth,
    height: options.height ?? croppedHeight,
  };
}

/** Keep the editor's focal point when CSS object-cover crops a fluid container. */
export function getSanityImageObjectPosition(image: SanityImageSource): string {
  const crop = image.crop;
  const hotspot = image.hotspot;
  if (
    !hotspot ||
    !Number.isFinite(hotspot.x) ||
    !Number.isFinite(hotspot.y) ||
    (crop && !isValidCrop(crop))
  ) {
    return "50% 50%";
  }
  const cropWidth = 1 - (crop?.left ?? 0) - (crop?.right ?? 0);
  const cropHeight = 1 - (crop?.top ?? 0) - (crop?.bottom ?? 0);
  if (cropWidth <= 0 || cropHeight <= 0) return "50% 50%";
  const x = Math.min(
    1,
    Math.max(0, (hotspot.x - (crop?.left ?? 0)) / cropWidth),
  );
  const y = Math.min(
    1,
    Math.max(0, (hotspot.y - (crop?.top ?? 0)) / cropHeight),
  );
  return `${x * 100}% ${y * 100}%`;
}
