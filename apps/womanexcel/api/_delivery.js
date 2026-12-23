const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DEFAULT_TO_EMAIL = "connect@rccgcornerstoneassembly.com";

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

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function isValidEmail(value) {
  return typeof value === "string" && value.length <= 254 && EMAIL_PATTERN.test(value);
}

export function cleanText(value, maxLength = 2000) {
  return String(value ?? "").trim().slice(0, maxLength);
}

export async function parseBody(request) {
  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      const parsed = await request.json();
      return parsed && typeof parsed === "object" ? parsed : {};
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

export async function deliverSubmission({
  kind,
  subject,
  replyTo,
  text,
  html,
  payload,
}) {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const fromEmail =
    process.env.WOMAN_EXCEL_FROM_EMAIL?.trim() ||
    process.env.NEWSLETTER_FROM_EMAIL?.trim() ||
    "Cornerstone Excellent Women <onboarding@resend.dev>";
  const toEmail =
    process.env.WOMAN_EXCEL_TO_EMAIL?.trim() || DEFAULT_TO_EMAIL;
  const webhookUrl = process.env.WOMAN_EXCEL_FORM_WEBHOOK_URL?.trim();

  if (!resendKey && !webhookUrl) {
    return { ok: false, code: "NOT_CONFIGURED" };
  }

  const attempts = [];

  if (resendKey) {
    attempts.push(
      fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
          "User-Agent": "churchwebsite-womanexcel-forms/1.0",
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [toEmail],
          reply_to: replyTo || undefined,
          subject,
          text,
          html,
        }),
        signal: AbortSignal.timeout(8_000),
      }).then((res) => {
        if (!res.ok) throw new Error(`Resend returned ${res.status}`);
        return "resend";
      }),
    );
  }

  if (webhookUrl) {
    attempts.push(
      fetch(webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "churchwebsite-womanexcel-forms/1.0",
        },
        body: JSON.stringify({
          site: "womanexcel",
          kind,
          receivedAt: new Date().toISOString(),
          ...payload,
        }),
        signal: AbortSignal.timeout(8_000),
      }).then((res) => {
        if (!res.ok) throw new Error(`Webhook returned ${res.status}`);
        return "webhook";
      }),
    );
  }

  const results = await Promise.allSettled(attempts);
  const delivered = results.filter((r) => r.status === "fulfilled");
  if (delivered.length === 0) {
    return { ok: false, code: "DELIVERY_FAILED" };
  }

  return { ok: true, channels: delivered.map((r) => r.value) };
}
