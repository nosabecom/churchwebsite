import {
  deliverSubmission,
  EMAIL_MAX_LENGTH,
  escapeHtml,
  findOverlongField,
  guardRequest,
  isValidEmail,
  json,
  NOT_CONFIGURED_MESSAGE,
  parseBody,
  stripControlChars,
} from "./_delivery.js";

const SUCCESS_MESSAGE =
  "Thanks! We’ve sent your email to our ministry team to add you to the update list.";

export default {
  async fetch(request) {
    const blocked = guardRequest(request, "newsletter");
    if (blocked) return blocked;

    const body = await parseBody(request);
    if (!body) {
      return json({ ok: false, error: "Invalid request payload." }, 400);
    }

    // Quietly ignore bot honeypot submissions
    if (stripControlChars(body.website)) {
      return json({ ok: true, message: SUCCESS_MESSAGE }, 200);
    }

    const email = stripControlChars(body.email).toLowerCase();
    const source = stripControlChars(body.source) || "womanexcel-homepage";

    const tooLong = findOverlongField([
      [email, "Your email address", EMAIL_MAX_LENGTH],
      [source, "The form source", 80],
    ]);
    if (tooLong) {
      return json({ ok: false, code: "FIELD_TOO_LONG", error: tooLong }, 400);
    }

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
      subject: `Woman Excel update signup: ${email}`,
      replyTo: email,
      text,
      html,
    });

    if (!result.ok) {
      if (result.code === "NOT_CONFIGURED") {
        return json({ ok: false, code: "NOT_CONFIGURED", error: NOT_CONFIGURED_MESSAGE }, 503);
      }
      return json(
        {
          ok: false,
          code: "DELIVERY_FAILED",
          error:
            "We couldn’t send your signup right now. Please try again or email connect@rccgcornerstoneassembly.com.",
        },
        502,
      );
    }

    return json({ ok: true, message: SUCCESS_MESSAGE }, 200);
  },
};
