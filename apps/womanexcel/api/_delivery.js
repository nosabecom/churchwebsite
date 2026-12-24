// Rejects whitespace, control characters and the RFC 5322 "specials" that could
// smuggle a second address or header into the Reply-To field.
const EMAIL_PATTERN =
  /^[^\s@<>(),;:"\\[\]\u0000-\u001F\u007F]+@[^\s@<>(),;:"\\[\]\u0000-\u001F\u007F]+\.[^\s@<>(),;:"\\[\]\u0000-\u001F\u007F]{2,}$/;
const DEFAULT_TO_EMAIL = "connect@rccgcornerstonesk.ca";
// Static on purpose: the outbound host must never come from input or configuration (SSRF).
const NIGHTMAIL_API_URL = "https://nightmail.dev/v1/emails/send";
const DEFAULT_FROM_EMAIL = "Cornerstone Excellent Women <alerts@rccgcornerstonesk.ca>";

export const EMAIL_MAX_LENGTH = 254;
export const NOT_CONFIGURED_MESSAGE =
  "Online form delivery isn’t active right now. Please email connect@rccgcornerstonesk.ca directly.";

const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_KEYS = 5000;
/** @type {Map<string, number[]>} */
const recentRequests = new Map();

export function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>'"]/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "'": "&#39;",
        '"': "&quot;",
      })[character],
  );
}

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

export function isValidEmail(value) {
  return (
    typeof value === "string" &&
    value.length <= EMAIL_MAX_LENGTH &&
    EMAIL_PATTERN.test(value) &&
    !value.slice(value.indexOf("@")).includes("..")
  );
}

// Single-line fields: a newline or control character becomes a space, so it can
// neither start a new header/line nor silently join two values together.
export function stripControlChars(value) {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, " ").trim()
    : "";
}

// Multi-line fields keep tabs and newlines. CRLF is folded to LF so the length
// matches what the browser counts against `maxlength`.
export function cleanMultiline(value) {
  return typeof value === "string"
    ? value
        .replace(/\r\n?/g, "\n")
        .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]+/g, "")
        .trim()
    : "";
}

/** Returns the first "too long" message for `[value, label, maxLength]` rows, or null. */
export function findOverlongField(fields) {
  for (const [value, label, maxLength] of fields) {
    if (value.length > maxLength) {
      return `${label} is too long. Please keep it to ${maxLength} characters or fewer.`;
    }
  }
  return null;
}

/** The public protocol of this request ("http:" or "https:"), or null when it is anything else. */
function requestProtocol(request) {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase();
  let protocol;
  try {
    protocol = forwarded ? `${forwarded}:` : new URL(request.url).protocol;
  } catch {
    return null;
  }
  return protocol === "http:" || protocol === "https:" ? protocol : null;
}

function isSameOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;

  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false; // includes the opaque "null" origin
  }

  const expectedProtocol = requestProtocol(request);
  if (!expectedProtocol || parsedOrigin.protocol !== expectedProtocol) return false;

  const originHost = parsedOrigin.host.toLowerCase();
  return [request.headers.get("host"), request.headers.get("x-forwarded-host")]
    .filter(Boolean)
    .some((value) => value.split(",")[0].trim().toLowerCase() === originHost);
}

function clientIp(request) {
  return (
    request.headers.get("x-real-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    "unknown"
  );
}

// Best effort only: each warm serverless instance keeps its own window.
function retryAfterSeconds(key) {
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;

  if (recentRequests.size >= RATE_LIMIT_MAX_KEYS && !recentRequests.has(key)) {
    for (const [storedKey, times] of recentRequests) {
      if (times[times.length - 1] <= windowStart) recentRequests.delete(storedKey);
    }
    if (recentRequests.size >= RATE_LIMIT_MAX_KEYS) {
      recentRequests.delete(recentRequests.keys().next().value);
    }
  }

  const times = (recentRequests.get(key) ?? []).filter((time) => time > windowStart);
  if (times.length >= RATE_LIMIT_MAX) {
    recentRequests.set(key, times);
    return Math.max(1, Math.ceil((times[0] + RATE_LIMIT_WINDOW_MS - now) / 1000));
  }

  times.push(now);
  recentRequests.set(key, times);
  return 0;
}

/** Method, origin and rate-limit checks. Returns an error Response, or null to continue. */
export function guardRequest(request, formName) {
  if (request.method !== "POST") {
    return json({ ok: false, error: "Method not allowed." }, 405, { Allow: "POST" });
  }

  if (!isSameOrigin(request)) {
    return json(
      { ok: false, code: "FORBIDDEN_ORIGIN", error: "This form can only be sent from our website." },
      403,
    );
  }

  const retryAfter = retryAfterSeconds(`${formName}:${clientIp(request)}`);
  if (retryAfter > 0) {
    return json(
      {
        ok: false,
        code: "RATE_LIMITED",
        error:
          "Too many submissions in a short time. Please wait a few minutes or email connect@rccgcornerstonesk.ca directly.",
      },
      429,
      { "Retry-After": String(retryAfter) },
    );
  }

  return null;
}

/** Returns a flat object of strings, or null when the payload is malformed. */
export async function parseBody(request) {
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("application/json")) {
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      return Object.values(parsed).every((value) => typeof value === "string") ? parsed : null;
    } catch {
      return null;
    }
  }
  if (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data")
  ) {
    try {
      const form = await request.formData();
      const out = {};
      for (const [key, value] of form.entries()) {
        if (typeof value === "string") out[key] = value;
      }
      return out;
    } catch {
      return null;
    }
  }
  return null;
}

export async function deliverSubmission({ subject, replyTo, text, html }) {
  const apiKey = process.env.NIGHTMAIL_API_KEY?.trim();
  // The From domain must be verified in Nightmail
  const fromEmail = process.env.WOMAN_EXCEL_FROM_EMAIL?.trim() || DEFAULT_FROM_EMAIL;
  const toEmail = process.env.WOMAN_EXCEL_TO_EMAIL?.trim() || DEFAULT_TO_EMAIL;

  if (!apiKey) {
    console.error("[womanexcel-forms] NIGHTMAIL_API_KEY is not set; submission was not delivered.");
    return { ok: false, code: "NOT_CONFIGURED" };
  }
  if (/[\u0000-\u001F\u007F-\u009F]/.test(apiKey)) {
    console.error("[womanexcel-forms] Invalid API key format");
    return { ok: false, code: "DELIVERY_FAILED" };
  }

  try {
    const res = await fetch(NIGHTMAIL_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "User-Agent": "churchwebsite-womanexcel-forms/1.0",
      },
      body: JSON.stringify({
        from: fromEmail,
        to: toEmail,
        replyTo: replyTo ? [replyTo] : undefined,
        subject: stripControlChars(subject),
        text,
        html,
      }),
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.error(
        `[womanexcel-forms] Nightmail rejected the email (${res.status}):`,
        detail.slice(0, 500),
      );
      return { ok: false, code: "DELIVERY_FAILED" };
    }

    return { ok: true };
  } catch (error) {
    // Classification only: fetch's error messages can echo the Authorization header.
    console.error(
      "[womanexcel-forms] Nightmail request failed:",
      error?.name || error?.code || "UnknownError",
    );
    return { ok: false, code: "DELIVERY_FAILED" };
  }
}
