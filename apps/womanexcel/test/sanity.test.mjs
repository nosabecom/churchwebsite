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
  getSanityImageSrcSet,
  getSanityImageDimensions,
  getSanityImageObjectPosition,
} = await server.ssrLoadModule("/src/data/sanity-image.ts");
const { getWomanExcelSanityClient, WOMAN_EXCEL_SITE } =
  await server.ssrLoadModule("/src/data/sanity.ts");
const {
  extractYouTubeVideoId,
  getYouTubeEmbedUrl,
  getYouTubeWatchUrl,
} = await server.ssrLoadModule("/src/data/youtube.ts");
const { WOMAN_EXCEL_NEWSLETTERS_QUERY } = await server.ssrLoadModule(
  "/src/lib/newsletters.ts",
);

const image = {
  asset: { _ref: "image-abcdef-2000x1000-jpg" },
  dimensions: { width: 2000, height: 1000 },
};

test("one-axis resizing uses the editor's crop for URL, srcset, and intrinsic dimensions", () => {
  const cropped = {
    ...image,
    crop: { left: 0.25, right: 0.25, top: 0, bottom: 0 },
  };
  const url = new URL(getSanityImageUrl(cropped, { width: 1200 }));
  assert.equal(url.searchParams.get("rect"), "500,0,1000,1000");
  assert.equal(url.searchParams.get("w"), "1200");
  assert.equal(url.searchParams.get("auto"), "format");
  assert.deepEqual(getSanityImageDimensions(cropped, { width: 1200 }), {
    width: 1200,
    height: 1200,
  });
  assert.deepEqual(getSanityImageDimensions(cropped, { height: 600 }), {
    width: 600,
    height: 600,
  });
  assert.deepEqual(getSanityImageDimensions(cropped), {
    width: 1000,
    height: 1000,
  });

  const srcSet = getSanityImageSrcSet(cropped, [1200, 480, 480, -10, 0]);
  assert.ok(srcSet);
  const entries = srcSet.split(", ");
  assert.equal(entries.length, 2);
  assert.match(entries[0], /w=480.*auto=format.* 480w$|auto=format.*w=480.* 480w$/);
  assert.match(entries[1], /w=1200.*auto=format.* 1200w$|auto=format.*w=1200.* 1200w$/);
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
  assert.equal(
    getSanityImageObjectPosition({
      ...image,
      crop: { left: 0.5, right: 0.5, top: 0, bottom: 0 },
      hotspot: { x: 0.5, y: 0.5, width: 0.1, height: 0.1 },
    }),
    "50% 50%",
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
    assert.equal(getSanityImageSrcSet(source, [480, 1200]), undefined);
  }
  assert.equal(getSanityImageSrcSet(image, []), undefined);
  assert.deepEqual(getSanityImageDimensions({}), {});
  assert.deepEqual(
    getSanityImageDimensions({ dimensions: { width: 0, height: 1000 } }),
    {},
  );
  assert.deepEqual(getSanityImageDimensions(image, { width: 1200 }), {
    width: 1200,
    height: 600,
  });
});

test("server client uses published uncached reads and enforces production configuration", () => {
  const env = {
    PUBLIC_SANITY_PROJECT_ID: "testproject",
    PUBLIC_SANITY_DATASET: "development",
  };
  const config = getWomanExcelSanityClient(env).config();
  assert.equal(config.useCdn, false);
  assert.equal(config.perspective, "published");
  assert.equal(config.apiVersion, "2026-08-13");
  assert.equal(config.token, undefined);
  assert.throws(() => getWomanExcelSanityClient({}), /requires PUBLIC_SANITY/);
  assert.throws(
    () => getWomanExcelSanityClient({ ...env, VERCEL_ENV: "production" }),
    /must be production/,
  );
  assert.throws(
    () =>
      getWomanExcelSanityClient({
        ...env,
        PUBLIC_SANITY_DATASET: "production",
      }),
    /SANITY_API_READ_TOKEN is required/,
  );
  const production = getWomanExcelSanityClient({
    ...env,
    PUBLIC_SANITY_DATASET: "production",
    VERCEL_ENV: "production",
    SANITY_API_READ_TOKEN: "test-read-token",
  }).config();
  assert.equal(production.dataset, "production");
  assert.equal(production.token, "test-read-token");
});

test("Woman Excel newsletter query filters by site ownership and projects crop/hotspot metadata", () => {
  assert.equal(WOMAN_EXCEL_SITE, "womanExcel");
  assert.match(WOMAN_EXCEL_NEWSLETTERS_QUERY, /site\s*==\s*"womanExcel"/);
  assert.match(
    WOMAN_EXCEL_NEWSLETTERS_QUERY,
    /"asset":\s*\{\s*"_ref":\s*asset->_id\s*\}/,
  );
  assert.match(WOMAN_EXCEL_NEWSLETTERS_QUERY, /\bcrop\b/);
  assert.match(WOMAN_EXCEL_NEWSLETTERS_QUERY, /\bhotspot\b/);
  assert.match(
    WOMAN_EXCEL_NEWSLETTERS_QUERY,
    /"dimensions":\s*asset->metadata\.dimensions/,
  );
  assert.doesNotMatch(WOMAN_EXCEL_NEWSLETTERS_QUERY, /"url":\s*asset->url/);
});

test("YouTube helper parses valid IDs and URLs and rejects unsafe or invalid inputs", () => {
  const id = "dQw4w9WgXcQ";
  for (const input of [
    id,
    `  ${id}  `,
    `https://www.youtube.com/watch?v=${id}`,
    `https://youtube.com/watch?v=${id}&t=42s`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}`,
    `https://youtu.be/${id}?si=sharetoken`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube-nocookie.com/embed/${id}`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}`,
  ]) {
    assert.equal(extractYouTubeVideoId(input), id, `failed for ${input}`);
  }

  assert.equal(
    getYouTubeEmbedUrl(`https://youtu.be/${id}`),
    `https://www.youtube-nocookie.com/embed/${id}`,
  );
  assert.equal(
    getYouTubeEmbedUrl(id, { startSeconds: 95.9 }),
    `https://www.youtube-nocookie.com/embed/${id}?start=95`,
  );
  assert.equal(
    getYouTubeWatchUrl(`https://www.youtube.com/embed/${id}`),
    `https://www.youtube.com/watch?v=${id}`,
  );

  for (const invalid of [
    undefined,
    null,
    "",
    "   ",
    "short",
    "toolongvideoid123",
    "bad!char$id",
    `https://evil.example/watch?v=${id}`,
    `https://youtube.com.evil.example/watch?v=${id}`,
    `https://user:pass@www.youtube.com/watch?v=${id}`,
    `javascript:alert('${id}')`,
    `data:text/html,${id}`,
    `https://youtu.be/${id}/extra`,
    `https://www.youtube.com/embed/${id}/extra`,
    "https://www.youtube.com/watch?v=invalid",
  ]) {
    assert.equal(
      extractYouTubeVideoId(invalid),
      undefined,
      `expected undefined for ${String(invalid)}`,
    );
    assert.equal(getYouTubeEmbedUrl(invalid), undefined);
    assert.equal(getYouTubeWatchUrl(invalid), undefined);
  }
});
