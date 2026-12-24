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
const { getCoverSizes, WOMAN_EXCEL_NEWSLETTERS_QUERY } =
  await server.ssrLoadModule("/src/lib/newsletters.ts");

const image = {
  asset: { _ref: "image-abcdef-2000x1000-jpg" },
  dimensions: { width: 2000, height: 1000 },
};

const paramsOf = (url) => new URL(url).searchParams;

/** Returns the body of the brace-balanced projection that follows `opener`. */
function projectionAfter(query, opener) {
  const start = query.indexOf(opener);
  assert.notEqual(start, -1, `missing projection: ${opener}`);
  const open = query.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < query.length; i += 1) {
    if (query[i] === "{") depth += 1;
    if (query[i] === "}") depth -= 1;
    if (depth === 0) return query.slice(open + 1, i);
  }
  assert.fail(`unbalanced projection: ${opener}`);
}

test("one-axis resizing uses the editor's crop for URL, srcset, and intrinsic dimensions", () => {
  const cropped = {
    ...image,
    crop: { left: 0.25, right: 0.25, top: 0, bottom: 0 },
  };
  const url = new URL(getSanityImageUrl(cropped, { width: 1200 }));
  assert.equal(url.searchParams.get("rect"), "500,0,1000,1000");
  assert.equal(url.searchParams.get("w"), "1000");
  assert.equal(url.searchParams.get("fit"), "max");
  assert.equal(url.searchParams.get("auto"), "format");
  assert.deepEqual(getSanityImageDimensions(cropped, { width: 1200 }), {
    width: 1000,
    height: 1000,
  });
  assert.deepEqual(getSanityImageDimensions(cropped, { height: 600 }), {
    width: 600,
    height: 600,
  });
  assert.deepEqual(getSanityImageDimensions(cropped), {
    width: 1000,
    height: 1000,
  });

  const srcSet = getSanityImageSrcSet(
    cropped,
    [1536, 1200, 480, 480, 0.1, -10, 0, NaN],
  );
  assert.ok(srcSet);
  const entries = srcSet.split(", ").map((entry) => entry.split(" "));
  assert.deepEqual(
    entries.map(([, descriptor]) => descriptor),
    ["480w", "1000w"],
  );
  for (const [entryUrl, descriptor] of entries) {
    assert.equal(`${paramsOf(entryUrl).get("w")}w`, descriptor);
    assert.equal(paramsOf(entryUrl).get("fit"), "max");
    assert.equal(paramsOf(entryUrl).get("rect"), "500,0,1000,1000");
  }
});

test("small sources are never upscaled, even when only the asset ref has dimensions", () => {
  const small = { asset: { _ref: "image-small-300x200-jpg" } };
  assert.equal(paramsOf(getSanityImageUrl(small, { width: 1200 })).get("w"), "300");
  assert.deepEqual(getSanityImageDimensions(small, { width: 1200 }), {
    width: 300,
    height: 200,
  });
  const srcSet = getSanityImageSrcSet(small, [640, 1024, 1536]);
  assert.equal(srcSet.split(", ").length, 1);
  assert.match(srcSet, / 300w$/);
});

test("height-only resizing uses fit=max while two-axis resizing uses fit=crop", () => {
  const tall = paramsOf(getSanityImageUrl(image, { height: 4000 }));
  assert.equal(tall.get("h"), "1000");
  assert.equal(tall.get("w"), null);
  assert.equal(tall.get("fit"), "max");
  assert.deepEqual(getSanityImageDimensions(image, { height: 4000 }), {
    width: 2000,
    height: 1000,
  });

  const both = paramsOf(getSanityImageUrl(image, { width: 400, height: 500 }));
  assert.equal(both.get("w"), "400");
  assert.equal(both.get("h"), "500");
  assert.equal(both.get("fit"), "crop");
});

test("invalid crops fall back to the full image", () => {
  const none = { left: 0, right: 0, top: 0, bottom: 0 };
  for (const crop of [
    { ...none, left: 0.5, right: 0.5 },
    { ...none, left: 0.7, right: 0.6 },
    { ...none, top: 0.5, bottom: 0.5 },
    { ...none, left: NaN },
    { ...none, left: -0.1 },
    // Valid fractions that still round down to a zero-pixel width.
    { ...none, left: 0.5, right: 0.4999 },
    { left: 0.25 },
  ]) {
    const source = {
      ...image,
      crop,
      hotspot: { x: 0.75, y: 0.5, width: 0.1, height: 0.1 },
    };
    const label = JSON.stringify(crop);
    const params = paramsOf(getSanityImageUrl(source, { width: 1200 }));
    assert.equal(params.get("rect"), null, label);
    assert.equal(params.get("w"), "1200", label);
    assert.deepEqual(
      getSanityImageDimensions(source, { width: 1200 }),
      { width: 1200, height: 600 },
      label,
    );
    assert.equal(getSanityImageObjectPosition(source), "75% 50%", label);
  }
});

test("invalid hotspots fall back to the center", () => {
  for (const hotspot of [
    { x: NaN, y: 0.5, width: 0.1, height: 0.1 },
    { x: 0.8, y: 0.5, width: Infinity, height: 0.1 },
    { x: 1.5, y: 0.5, width: 0.1, height: 0.1 },
    { x: 0.8, y: 0.5, width: -0.1, height: 0.1 },
    { x: 0.8, y: 0.5, width: 2, height: 0.1 },
    { x: 0.8 },
  ]) {
    const source = { ...image, hotspot };
    assert.equal(getSanityImageObjectPosition(source), "50% 50%");
    assert.equal(
      paramsOf(getSanityImageUrl(source, { width: 600, height: 600 })).get("rect"),
      "500,0,1000,1000",
    );
  }
});

test("invalid width and height options are ignored", () => {
  for (const invalid of [0, -5, NaN, Infinity, 0.1]) {
    const params = paramsOf(
      getSanityImageUrl(image, { width: invalid, height: invalid }),
    );
    assert.deepEqual([...params.keys()], ["auto"]);
    assert.deepEqual(
      getSanityImageDimensions(image, { width: invalid, height: invalid }),
      { width: 2000, height: 1000 },
    );
    assert.deepEqual(
      getSanityImageDimensions(image, { width: invalid, height: 500 }),
      { width: 1000, height: 500 },
    );
    assert.equal(getSanityImageSrcSet(image, [invalid]), undefined);
  }
});

test("cover sizes account for object-fit: cover scaling to the slot height", () => {
  const landscape = { width: 1536, height: 864 };
  const portrait = { width: 1024, height: 1536 };
  const latest = {
    collapseAt: 760,
    vw: 46,
    minHeight: 576,
    collapsedMinHeight: 480,
  };
  const detail = { ...latest, vw: 54 };
  const card = { collapseAt: 760, vw: 30, aspectRatio: 4 / 5 };
  const feature = { collapseAt: 1020, vw: 59, minHeight: 448 };
  const single = { ...feature, vw: 100 };
  const panorama = { width: 1536, height: 512 };

  for (const [label, cover, slot, expected] of [
    [
      "latest landscape",
      landscape,
      latest,
      "(max-width: 760px) 853px, (max-width: 2226px) 1024px, 46vw",
    ],
    [
      "latest portrait",
      portrait,
      latest,
      "(max-width: 320px) 320px, (max-width: 760px) 100vw, (max-width: 834px) 384px, 46vw",
    ],
    ["latest unknown", {}, latest, "(max-width: 760px) 100vw, 46vw"],
    [
      "detail landscape",
      landscape,
      detail,
      "(max-width: 760px) 853px, (max-width: 1896px) 1024px, 54vw",
    ],
    [
      "detail portrait",
      portrait,
      detail,
      "(max-width: 320px) 320px, (max-width: 760px) 100vw, 54vw",
    ],
    ["card landscape", landscape, card, "(max-width: 760px) 223vw, 67vw"],
    ["card portrait", portrait, card, "(max-width: 760px) 100vw, 30vw"],
    // Without its own collapsed height, a slot keeps `minHeight` throughout.
    [
      "feature landscape",
      landscape,
      feature,
      "(max-width: 796px) 796px, (max-width: 1020px) 100vw, (max-width: 1349px) 796px, 59vw",
    ],
    // Clauses that repeat the size after them are left out.
    ["single landscape", landscape, single, "(max-width: 796px) 796px, 100vw"],
    ["single portrait", portrait, single, "(max-width: 299px) 299px, 100vw"],
    ["single panorama", panorama, single, "(max-width: 1344px) 1344px, 100vw"],
    ["single unknown", {}, single, "100vw"],
  ]) {
    assert.equal(getCoverSizes(cover, slot), expected, label);
  }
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
  const anonymous = getWomanExcelSanityClient({
    ...env,
    PUBLIC_SANITY_DATASET: "production",
    VERCEL_ENV: "production",
  }).config();
  assert.equal(anonymous.dataset, "production");
  assert.equal(anonymous.token, undefined);
  const blankToken = getWomanExcelSanityClient({
    ...env,
    PUBLIC_SANITY_DATASET: "production",
    SANITY_API_READ_TOKEN: "   ",
  }).config();
  assert.equal(blankToken.token, undefined);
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
  for (const opener of ["coverImage {", '_type == "editorialImage" => {']) {
    const projection = projectionAfter(WOMAN_EXCEL_NEWSLETTERS_QUERY, opener);
    for (const field of [
      /"asset":\s*\{\s*"_ref":\s*asset->_id\s*\}/,
      /\bcrop\b/,
      /\bhotspot\b/,
      /"dimensions":\s*asset->metadata\.dimensions/,
    ]) {
      assert.match(projection, field, `${opener} is missing ${field}`);
    }
  }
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
    getYouTubeEmbedUrl(id, { startSeconds: 0.5 }),
    `https://www.youtube-nocookie.com/embed/${id}`,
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
    "https://www.youtube.com/embed/videoseries?list=PLabc",
    "https://www.youtube.com/embed/VideoSeries?list=PLabc",
    "https://www.youtube.com/embed/live_stream?channel=UCabc",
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
