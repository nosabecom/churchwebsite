import {
  cleanText,
  deliverSubmission,
  escapeHtml,
  isValidEmail,
  json,
  parseBody,
} from "./_delivery.js";

const ALLOWED_CATEGORIES = new Set(["Testimony", "Prayer", "Suggestion"]);

export default {
  async fetch(request) {
    if (request.method !== "POST") {
      return json({ ok: false, error: "Method not allowed." }, 405);
    }

    const body = await parseBody(request);
    if (!body) {
      return json({ ok: false, error: "Invalid request payload." }, 400);
    }

    if (cleanText(body.website, 120)) {
      return json({ ok: true, message: "Thank you for reaching out." }, 200);
    }

    const rawCategory = cleanText(body.category, 40);
    const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : "Message";
    const fullname = cleanText(body.fullname, 140);
    const email = cleanText(body.email, 254).toLowerCase();
    const phone = cleanText(body.phone, 40);
    const address = cleanText(body.address, 200);
    const city = cleanText(body.city, 80);
    const province = cleanText(body.province, 80);
    const postalcode = cleanText(body.postalcode, 30);
    const message = cleanText(body.message, 4000);

    if (!fullname) {
      return json({ ok: false, error: "Please enter your name." }, 400);
    }
    if (!isValidEmail(email)) {
      return json({ ok: false, error: "Please enter a valid email address." }, 400);
    }
    if (!message) {
      return json({ ok: false, error: "Please enter your message." }, 400);
    }

    const locationLine = [address, city, province, postalcode].filter(Boolean).join(", ");
    const lines = [
      `Category: ${category}`,
      `Name: ${fullname}`,
      `Email: ${email}`,
      phone ? `Phone: ${phone}` : null,
      locationLine ? `Location: ${locationLine}` : null,
      "",
      "Message:",
      message,
    ].filter((line) => line !== null);

    const html = `
      <p><strong>New ${escapeHtml(category)} from Cornerstone Excellent Women</strong></p>
      <p>
        <strong>Name:</strong> ${escapeHtml(fullname)}<br />
        <strong>Email:</strong> ${escapeHtml(email)}<br />
        ${phone ? `<strong>Phone:</strong> ${escapeHtml(phone)}<br />` : ""}
        ${locationLine ? `<strong>Location:</strong> ${escapeHtml(locationLine)}<br />` : ""}
      </p>
      <p style="white-space:pre-wrap">${escapeHtml(message)}</p>
    `.trim();

    const result = await deliverSubmission({
      kind: "contact-message",
      subject: `Cornerstone Excellent Women (${category}) — ${fullname}`,
      replyTo: email,
      text: lines.join("\n"),
      html,
      payload: {
        category,
        fullname,
        email,
        phone,
        address,
        city,
        province,
        postalcode,
        message,
      },
    });

    if (!result.ok) {
      if (result.code === "NOT_CONFIGURED") {
        return json(
          {
            ok: false,
            code: "NOT_CONFIGURED",
            error:
              "Online delivery isn’t connected on this preview yet. Use the email link below to send your message directly to our ministry team.",
          },
          503,
        );
      }
      return json(
        {
          ok: false,
          code: "DELIVERY_FAILED",
          error:
            "We couldn’t send your message right now. Please try again or email connect@rccgcornerstoneassembly.com directly.",
        },
        502,
      );
    }

    return json(
      {
        ok: true,
        message:
          "Thank you! Your message has been sent to the Cornerstone Excellent Women ministry team.",
      },
      200,
    );
  },
};
