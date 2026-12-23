import {
  cleanText,
  deliverSubmission,
  escapeHtml,
  isValidEmail,
  json,
  parseBody,
} from "./_delivery.js";

export default {
  async fetch(request) {
    if (request.method !== "POST") {
      return json({ ok: false, error: "Method not allowed." }, 405);
    }

    const body = await parseBody(request);
    if (!body) {
      return json({ ok: false, error: "Invalid request payload." }, 400);
    }

    // Quietly ignore bot honeypot submissions
    if (cleanText(body.website, 120)) {
      return json({ ok: true, message: "Thank you for subscribing." }, 200);
    }

    const email = cleanText(body.email, 254).toLowerCase();
    const source = cleanText(body.source, 80) || "womanexcel-homepage";

    if (!isValidEmail(email)) {
      return json(
        { ok: false, code: "INVALID_EMAIL", error: "Please enter a valid email address." },
        400,
      );
    }

    const text = [
      "New Woman Excel update list signup",
      "",
      `Email: ${email}`,
      `Source: ${source}`,
      `Received: ${new Date().toISOString()}`,
    ].join("\n");

    const html = `
      <p><strong>New Cornerstone Excellent Women / Woman Excel 2027 update list signup</strong></p>
      <p><strong>Email:</strong> ${escapeHtml(email)}<br />
      <strong>Source:</strong> ${escapeHtml(source)}</p>
    `.trim();

    const result = await deliverSubmission({
      kind: "newsletter-signup",
      subject: `Woman Excel update signup: ${email}`,
      replyTo: email,
      text,
      html,
      payload: { email, source },
    });

    if (!result.ok) {
      if (result.code === "NOT_CONFIGURED") {
        return json(
          {
            ok: false,
            code: "NOT_CONFIGURED",
            error:
              "Online signups aren’t connected on this preview yet. Please email connect@rccgcornerstoneassembly.com so we can add you right away.",
          },
          503,
        );
      }
      return json(
        {
          ok: false,
          code: "DELIVERY_FAILED",
          error:
            "We couldn’t save your signup right now. Please try again or email connect@rccgcornerstoneassembly.com.",
        },
        502,
      );
    }

    return json(
      {
        ok: true,
        message:
          "You’re on the list! We’ll share monthly fellowship notes and Woman Excel 2027 announcements.",
      },
      200,
    );
  },
};
