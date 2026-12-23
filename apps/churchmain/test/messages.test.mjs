import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// Use Vite's SSR transform, as Astro does. All fixtures are local.
const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  envDir: false,
  server: { middlewareMode: true, watch: null, ws: false },
});
after(() => server.close());

const { normalizeSanitySermon } = await server.ssrLoadModule(
  "/src/data/messages.ts",
);

const normalizeQuote = (quote) =>
  normalizeSanitySermon({
    _id: "sermon-test",
    slug: "test-sermon",
    title: "Test sermon",
    publishedAt: "2026-12-12",
    youtubeId: "5Dok5WLJv2o",
    summary: "A test summary.",
    quote,
    transcriptSegments: [{ startSeconds: 0, timestamp: "00:00", text: "Text." }],
  })?.quote;

test("outer quotation marks are removed because the templates add their own", () => {
  for (const [stored, expected] of [
    [
      "“There is no harvest without sowing. No seed time, no harvest time.”",
      "There is no harvest without sowing. No seed time, no harvest time.",
    ],
    ["““Sow first.””", "Sow first."],
    ['""Sow first.""', "Sow first."],
    ['"Sow first."', "Sow first."],
    ["'Sow first.'", "Sow first."],
    ["‘God’s word is true.’", "God’s word is true."],
    ["'The saints' reward is sure.'", "The saints' reward is sure."],
    [" “ Sow first. ” ", "Sow first."],
    ["“Sow first.", "Sow first."],
    ["“He said, “Go and sow.””", "He said, “Go and sow.”"],
  ]) {
    assert.equal(normalizeQuote(stored), expected, stored);
  }
});

test("inner quotes and apostrophes are kept", () => {
  for (const quote of [
    "It's good to wait on God's word.",
    "“Ask” and “receive”",
    '"Ask" and "receive"',
    "'Ask' and 'receive'",
    'He said, "Go and sow."',
    "“Go,” he said, “and sow.”",
    "'Tis the season for givin'",
    'The prayer is that, "Lord, help me to change.',
  ]) {
    assert.equal(normalizeQuote(quote), quote, quote);
  }
});

test("a sermon whose quote is only quotation marks is skipped as incomplete", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  for (const quote of ["“”", '""', "'", "“ ”", "", null]) {
    assert.equal(normalizeQuote(quote), undefined);
  }
  assert.equal(warn.mock.callCount(), 6);
});
