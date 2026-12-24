import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import contact from "../api/contact.js";
import newsletter from "../api/newsletter.js";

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

const submission = {
  category: "Prayer Meeting",
  fullname: "Jane Doe",
  email: "jane@example.com",
  phone: "(306) 555-0123",
  message: "Please add me to the call.",
};

/** Posts to a form handler with fetch stubbed, so no real email is ever sent. */
async function post(handler, body, { key = "nm_test_key", status = 202 } = {}) {
  const realFetch = globalThis.fetch;
  const saved = { ...process.env };
  const sent = [];
  for (const name of ["WOMAN_EXCEL_FROM_EMAIL", "WOMAN_EXCEL_TO_EMAIL", "NIGHTMAIL_API_KEY"]) delete process.env[name];
  if (key) process.env.NIGHTMAIL_API_KEY = key;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return new Response("{}", { status });
  };
  try {
    const response = await handler.fetch(
      new Request("https://www.womanexcel.com/api/form", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, data: await response.json(), sent };
  } finally {
    globalThis.fetch = realFetch;
    process.env = saved;
  }
}

test("a contact message goes to the church inbox through Nightmail", async () => {
  const { status, data, sent } = await post(contact, submission);
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://nightmail.dev/v1/emails/send");
  assert.equal(sent[0].headers.Authorization, "Bearer nm_test_key");
  assert.equal(sent[0].body.from, "Cornerstone Excellent Women <alerts@rccgcornerstonesk.ca>");
  assert.equal(sent[0].body.to, "connect@rccgcornerstonesk.ca");
  assert.deepEqual(sent[0].body.replyTo, ["jane@example.com"]);
  assert.match(sent[0].body.subject, /Prayer Meeting/);
  assert.match(sent[0].body.text, /\(306\) 555-0123/);
});

test("Prayer Meeting needs a phone number and other choices do not", async () => {
  const missing = await post(contact, { ...submission, phone: "" });
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /phone number/);
  assert.equal(missing.sent.length, 0);

  const sisters = await post(contact, { ...submission, category: "Sisters Circle", phone: "" });
  assert.equal(sisters.status, 200);
});

test("the sign-up form uses the same delivery", async () => {
  const { status, sent } = await post(newsletter, { email: "jane@example.com" });
  assert.equal(status, 200);
  assert.equal(sent[0].body.to, "connect@rccgcornerstonesk.ca");
  assert.deepEqual(sent[0].body.replyTo, ["jane@example.com"]);
});

test("a message is never reported as sent when delivery fails", async (t) => {
  t.mock.method(console, "error", () => {});
  const noKey = await post(contact, submission, { key: "" });
  assert.equal(noKey.status, 503);
  assert.equal(noKey.sent.length, 0);

  const refused = await post(contact, submission, { status: 422 });
  assert.equal(refused.status, 502);
  assert.equal(refused.data.ok, false);
});
