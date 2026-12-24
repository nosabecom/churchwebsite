import {
  cleanMultiline,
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

// Keep these in step with the category choices in contactus.astro
const ALLOWED_CATEGORIES = new Set([
  "Testimony",
  "Prayer",
  "Suggestion",
  "Sisters Circle",
  "Prayer Meeting",
]);
const SUCCESS_MESSAGE =
  "Thank you! Your message has been sent to the Cornerstone Excellent Women ministry team.";

export default {
  async fetch(request) {
    const blocked = guardRequest(request, "contact");
    if (blocked) return blocked;

    const body = await parseBody(request);
    if (!body) {
      return json({ ok: false, error: "Invalid request payload." }, 400);
    }

    // Quietly ignore bot honeypot submissions
    if (stripControlChars(body.website)) {
      return json({ ok: true, message: SUCCESS_MESSAGE }, 200);
    }

    const rawCategory = stripControlChars(body.category);
    const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : "Message";
    const fullname = stripControlChars(body.fullname);
    const email = stripControlChars(body.email).toLowerCase();
    const phone = stripControlChars(body.phone);
    const address = stripControlChars(body.address);
    const city = stripControlChars(body.city);
    const province = stripControlChars(body.province);
    const postalcode = stripControlChars(body.postalcode);
    const message = cleanMultiline(body.message);

    // Keep these limits in step with the maxlength attributes in contactus.astro
    const tooLong = findOverlongField([
      [fullname, "Your name", 140],
      [email, "Your email address", EMAIL_MAX_LENGTH],
      [phone, "Your phone number", 40],
      [address, "Your address", 200],
      [city, "Your city", 80],
      [province, "Your province", 80],
      [postalcode, "Your postal code", 30],
      [message, "Your message", 4000],
    ]);
    if (tooLong) {
      return json({ ok: false, code: "FIELD_TOO_LONG", error: tooLong }, 400);
    }

    if (!fullname) {
      return json({ ok: false, error: "Please enter your name." }, 400);
    }
    if (!isValidEmail(email)) {
      return json({ ok: false, error: "Please enter a valid email address." }, 400);
    }
    // Prayer Meeting is a WhatsApp call, so people can only be added with a phone number
    if (category === "Prayer Meeting" && phone.replace(/\D/g, "").length < 7) {
      return json(
        { ok: false, error: "Please enter your phone number so we can add you to the WhatsApp call." },
        400,
      );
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
      subject: `Cornerstone Excellent Women (${category}) — ${fullname}`,
      replyTo: email,
      text: lines.join("\n"),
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
            "We couldn’t send your message right now. Please try again or email connect@rccgcornerstonesk.ca directly.",
        },
        502,
      );
    }

    return json({ ok: true, message: SUCCESS_MESSAGE }, 200);
  },
};
