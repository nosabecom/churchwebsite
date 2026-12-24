import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// Use Vite's SSR transform, as Astro does, to supply import.meta.env.
// All fixtures are local; no API calls or credentials are needed.
const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  envDir: false,
  server: { middlewareMode: true, watch: null, ws: false },
  define: {
    "import.meta.env.PUBLIC_SANITY_PROJECT_ID": JSON.stringify("testproject"),
    "import.meta.env.PUBLIC_SANITY_DATASET": JSON.stringify("development"),
  },
});
after(() => server.close());

const {
  getSanityImageUrl,
  getSanityImageDimensions,
  getSanityImageObjectPosition,
} = await server.ssrLoadModule("/src/data/sanity-image.ts");
const { getChurchMainSanityClient } = await server.ssrLoadModule(
  "/src/data/sanity.ts",
);
const image = {
  asset: { _ref: "image-abcdef-2000x1000-jpg" },
  dimensions: { width: 2000, height: 1000 },
};

test("one-axis resizing uses the editor's crop and never upscales", () => {
  const cropped = {
    ...image,
    crop: { left: 0.25, right: 0.25, top: 0, bottom: 0 },
  };
  const url = new URL(getSanityImageUrl(cropped, { width: 1200 }));
  assert.equal(url.searchParams.get("rect"), "500,0,1000,1000");
  assert.equal(url.searchParams.get("w"), "1200");
  assert.equal(url.searchParams.get("fit"), "max");
  assert.equal(url.searchParams.get("auto"), "format");
  assert.deepEqual(getSanityImageDimensions(cropped, { width: 1200 }), {
    width: 1000,
    height: 1000,
  });
  const heightUrl = new URL(getSanityImageUrl(cropped, { height: 600 }));
  assert.equal(heightUrl.searchParams.get("h"), "600");
  assert.equal(heightUrl.searchParams.get("fit"), "max");
  assert.deepEqual(getSanityImageDimensions(cropped, { height: 600 }), {
    width: 600,
    height: 600,
  });
  assert.deepEqual(getSanityImageDimensions(cropped, { height: 1200 }), {
    width: 1000,
    height: 1000,
  });
  assert.deepEqual(getSanityImageDimensions(cropped), {
    width: 1000,
    height: 1000,
  });

  const uncroppedUrl = new URL(getSanityImageUrl(image, { width: 1200 }));
  assert.equal(uncroppedUrl.searchParams.get("fit"), "max");
  assert.deepEqual(getSanityImageDimensions(image, { width: 1200 }), {
    width: 1200,
    height: 600,
  });
});

test("fixed-aspect crops follow an off-center hotspot", () => {
  const focused = {
    ...image,
    hotspot: { x: 0.8, y: 0.5, width: 0.1, height: 0.1 },
  };
  const url = new URL(getSanityImageUrl(focused, { width: 600, height: 600 }));
  assert.equal(url.searchParams.get("rect"), "1000,0,1000,1000");
  assert.equal(url.searchParams.get("fit"), "crop");
  assert.deepEqual(
    getSanityImageDimensions(focused, { width: 600, height: 600 }),
    { width: 600, height: 600 },
  );
});

test("fluid CSS cover crops use the hotspot relative to the delivered crop", () => {
  assert.equal(getSanityImageObjectPosition(image), "50% 50%");
  assert.equal(
    getSanityImageObjectPosition({
      ...image,
      crop: { left: 0.25, right: 0.25, top: 0, bottom: 0 },
      hotspot: { x: 0.625, y: 0.25, width: 0.1, height: 0.1 },
    }),
    "75% 25%",
  );
});

test("missing and malformed assets reach the fallback without crashing a build", () => {
  for (const source of [
    undefined,
    null,
    {},
    { asset: null },
    { asset: { _ref: null } },
    { asset: { _ref: "bad-ref" } },
  ]) {
    assert.equal(getSanityImageUrl(source, { width: 1200 }), undefined);
  }
  assert.deepEqual(getSanityImageDimensions({}), {});
  assert.deepEqual(
    getSanityImageDimensions({ dimensions: { width: 0, height: 1000 } }),
    {},
  );
});

test("crops that leave no pixels reach the fallback", () => {
  const collapsed = {
    asset: { _ref: "image-abcdef-10x10-jpg" },
    dimensions: { width: 10, height: 10 },
    crop: { left: 0.45, right: 0.46, top: 0, bottom: 0 },
  };
  for (const options of [
    { width: 1200 },
    { height: 600 },
    { width: 240, height: 240 },
  ]) {
    assert.equal(getSanityImageUrl(collapsed, options), undefined);
    assert.deepEqual(getSanityImageDimensions(collapsed, options), {});
  }
});

test("partial or non-finite crops and hotspots never emit NaN", () => {
  const hotspot = { x: 0.75, y: 0.3, width: 0.2, height: 0.2 };
  for (const crop of [
    { left: 0.1 },
    { left: Number.NaN, right: 0, top: 0, bottom: 0 },
    { left: -0.1, right: 0, top: 0, bottom: 0 },
  ]) {
    const source = { ...image, crop, hotspot };
    assert.equal(getSanityImageUrl(source, { width: 1200 }), undefined);
    assert.deepEqual(getSanityImageDimensions(source, { width: 1200 }), {});
    assert.equal(getSanityImageObjectPosition(source), "50% 50%");
  }

  const badHotspot = { ...image, hotspot: { x: 0.75 } };
  const url = new URL(
    getSanityImageUrl(badHotspot, { width: 240, height: 240 }),
  );
  assert.equal(url.searchParams.get("rect"), "500,0,1000,1000");
  assert.equal(getSanityImageObjectPosition(badHotspot), "50% 50%");
});

test("a valid crop still builds a URL without dimensions metadata", () => {
  const url = new URL(
    getSanityImageUrl(
      {
        asset: image.asset,
        crop: { left: 0.25, right: 0.25, top: 0, bottom: 0 },
      },
      { width: 1200 },
    ),
  );
  assert.equal(url.searchParams.get("rect"), "500,0,1000,1000");
});

test("server client uses published uncached reads and enforces production configuration", () => {
  const env = {
    PUBLIC_SANITY_PROJECT_ID: "testproject",
    PUBLIC_SANITY_DATASET: "development",
  };
  const config = getChurchMainSanityClient(env).config();
  assert.equal(config.useCdn, false);
  assert.equal(config.perspective, "published");
  assert.equal(config.apiVersion, "2026-08-13");
  assert.equal(config.token, undefined);
  assert.throws(() => getChurchMainSanityClient({}), /requires PUBLIC_SANITY/);
  assert.throws(
    () => getChurchMainSanityClient({ ...env, VERCEL_ENV: "production" }),
    /must be production/,
  );
  const anonymous = getChurchMainSanityClient({
    ...env,
    PUBLIC_SANITY_DATASET: "production",
    VERCEL_ENV: "production",
  }).config();
  assert.equal(anonymous.dataset, "production");
  assert.equal(anonymous.token, undefined);
  const blankToken = getChurchMainSanityClient({
    ...env,
    PUBLIC_SANITY_DATASET: "production",
    SANITY_API_READ_TOKEN: "   ",
  }).config();
  assert.equal(blankToken.token, undefined);
  const production = getChurchMainSanityClient({
    ...env,
    PUBLIC_SANITY_DATASET: "production",
    VERCEL_ENV: "production",
    SANITY_API_READ_TOKEN: "test-read-token",
  }).config();
  assert.equal(production.dataset, "production");
  assert.equal(production.token, "test-read-token");
});

test("square speaker portraits keep the hotspot inside the editor's crop", () => {
  const portraitUrl = new URL(
    getSanityImageUrl(
      {
        ...image,
        crop: { left: 0.1, right: 0.1, top: 0, bottom: 0 },
        hotspot: { x: 0.75, y: 0.3, width: 0.2, height: 0.2 },
      },
      { width: 240, height: 240 },
    ),
  );
  assert.equal(portraitUrl.searchParams.get("w"), "240");
  assert.equal(portraitUrl.searchParams.get("h"), "240");
  assert.equal(portraitUrl.searchParams.get("fit"), "crop");
  assert.equal(portraitUrl.searchParams.get("auto"), "format");
  assert.equal(portraitUrl.searchParams.get("rect"), "800,0,1000,1000");
});
