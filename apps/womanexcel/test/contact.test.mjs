import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("the contact API accepts every category the form offers", async () => {
  const form = await read("../src/components/contact/contactus.astro");
  const api = await read("../api/contact.js");
  const offered = [...form.matchAll(/name="category" value="([^"]+)"/g)].map((m) => m[1]);
  const accepted = [...api.match(/ALLOWED_CATEGORIES = new Set\(\[([^\]]+)\]/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);

  assert.ok(offered.includes("Sisters Circle"));
  assert.ok(offered.includes("Prayer Meeting"));
  assert.deepEqual(accepted.sort(), offered.sort());
});

test("each gathering card link picks a choice on the contact form", async () => {
  const cards = await read("../src/components/home/gatherings.astro");
  const form = await read("../src/components/contact/contactus.astro");
  const linked = [...cards.matchAll(/\/contact\?about=([a-z-]+)/g)].map((m) => m[1]);

  assert.deepEqual(linked, ["sisters-circle", "prayer-meeting"]);
  for (const about of linked) assert.ok(form.includes(`data-about="${about}"`), about);
});
