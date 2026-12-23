import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { PipelineDraftSummary } from "../types.js";
import { formatSeconds, sanitizeLogText } from "../utils/format.js";
import { fetchWithRetry } from "../utils/http.js";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function buildWhatsAppForwardText(summary: PipelineDraftSummary): string {
  const lines = [
    `*New Cornerstone Sermon Draft Ready for Review*`,
    `Title: ${summary.title}`,
    `Service: ${summary.serviceType} (${summary.publishedAt})`,
    `Speaker: ${summary.speakerDisplayName} (${Math.round(summary.speakerConfidence * 100)}% confidence)`,
    `Sermon starts at: ${formatSeconds(summary.sermonStartSeconds)} (Duration ${summary.duration})`,
  ];

  if (summary.contributors.length > 0) {
    lines.push(
      `Contributors: ${summary.contributors.map((c) => `${c.displayName} (${c.role})`).join(", ")}`,
    );
  }
  if (summary.warnings.length > 0) {
    lines.push(`Needs attention: ${summary.warnings.join(" | ")}`);
  }
  if (summary.studioUrl) {
    lines.push(`Review & Publish in Studio: ${summary.studioUrl}`);
  } else {
    lines.push(`YouTube: ${summary.youtubeUrl}`);
  }

  return lines.join("\n");
}

export function buildWhatsAppShareUrl(summary: PipelineDraftSummary): string {
  return `https://wa.me/?text=${encodeURIComponent(buildWhatsAppForwardText(summary))}`;
}

function sanitizeTemplateParam(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 240);
}

/**
 * Meta WhatsApp Utility Template body parameters:
 * {{1}} Sermon title
 * {{2}} Service type + date
 * {{3}} Detected speaker + confidence
 * {{4}} Sanity Studio review URL (or YouTube URL fallback)
 */
export function buildWhatsAppTemplateParameters(
  summary: PipelineDraftSummary,
): [string, string, string, string] {
  return [
    sanitizeTemplateParam(summary.title),
    sanitizeTemplateParam(`${summary.serviceType} (${summary.publishedAt})`),
    sanitizeTemplateParam(
      `${summary.speakerDisplayName} (${Math.round(summary.speakerConfidence * 100)}%)`,
    ),
    sanitizeTemplateParam(summary.studioUrl ?? summary.youtubeUrl),
  ];
}

/** Keeps untrusted model/YouTube text from adding links, tables, headings, or log commands. */
function escapeMarkdown(value: string): string {
  return sanitizeLogText(value).replace(/[\\`*_[\]()<>|#!~]/g, "\\$&");
}

/** encodeURIComponent leaves parentheses alone, and those would end a Markdown link early. */
function escapeLinkUrl(url: string): string {
  return url.replaceAll("(", "%28").replaceAll(")", "%29");
}

export function formatMarkdownSummary(summaries: readonly PipelineDraftSummary[]): string {
  if (summaries.length === 0) {
    return "## Sermon Ingestion Run\n\nNo new completed service recordings found on YouTube.\n";
  }

  const lines = ["## Sermon Ingestion Run", ""];
  for (const item of summaries) {
    const statusLabel =
      item.reviewStatus === "needs_speaker" ? "Needs speaker confirmation" : "Ready for review";
    lines.push(`### ${escapeMarkdown(item.title)}`);
    lines.push(`- **Action:** \`${item.action}\` (${statusLabel})`);
    lines.push(`- **Service:** ${item.serviceType} · ${item.publishedAt}`);
    lines.push(
      `- **Speaker:** ${escapeMarkdown(item.speakerDisplayName)} (${Math.round(item.speakerConfidence * 100)}% confidence)`,
    );
    lines.push(
      `- **Sermon slice:** starts at \`${formatSeconds(item.sermonStartSeconds)}\` · duration \`${item.duration}\` · source \`${item.transcriptSource}\``,
    );
    if (item.contributors.length > 0) {
      lines.push(
        `- **Contributors:** ${item.contributors.map((c) => `${escapeMarkdown(c.displayName)} (${c.role})`).join(", ")}`,
      );
    }
    lines.push(`- **Quote:** “${escapeMarkdown(item.quote)}”`);
    if (item.studioUrl) {
      lines.push(`- **Sanity Studio:** [Open draft to review & publish](${escapeLinkUrl(item.studioUrl)})`);
    }
    lines.push(`- **WhatsApp:** [Forward review card to WhatsApp](${escapeLinkUrl(buildWhatsAppShareUrl(item))})`);
    if (item.warnings.length > 0) {
      lines.push(`- **Warnings:**`);
      for (const warning of item.warnings) {
        lines.push(`  - ${escapeMarkdown(warning)}`);
      }
    }
    lines.push("");
  }

  return lines.join("\n");
}

function buildReviewEmailHtml(summary: PipelineDraftSummary): string {
  const warningsHtml =
    summary.warnings.length > 0
      ? `<div style="margin:16px 0;padding:12px 14px;border-left:4px solid #d97706;background:#fffbeb;color:#92400e;">
          <strong>Needs attention:</strong>
          <ul style="margin:6px 0 0;padding-left:18px;">${summary.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>
        </div>`
      : "";

  const contributorsHtml =
    summary.contributors.length > 0
      ? `<p><strong>Contributors:</strong> ${escapeHtml(
          summary.contributors.map((c) => `${c.displayName} (${c.role})`).join(", "),
        )}</p>`
      : "";

  const studioCta = summary.studioUrl
    ? `<a href="${escapeHtml(summary.studioUrl)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#0c4a6e;color:#ffffff;text-decoration:none;font-weight:700;">Edit this in Sanity</a>`
    : `<p style="margin:0;font-size:14px;color:#475569;">Open Sanity Studio to review and publish this sermon draft.</p>`;

  return `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:620px;margin:0 auto;color:#0f172a;line-height:1.55;">
      <p style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#b91c1c;font-weight:700;margin:0 0 8px;">RCCG Cornerstone Assembly · Sermon Review</p>
      <h2 style="margin:0 0 12px;color:#0c4a6e;">${escapeHtml(summary.title)}</h2>
      <p style="margin:0 0 6px;"><strong>Service:</strong> ${escapeHtml(summary.serviceType)} · ${escapeHtml(summary.publishedAt)}</p>
      <p style="margin:0 0 6px;"><strong>Detected speaker:</strong> ${escapeHtml(summary.speakerDisplayName)} (${Math.round(summary.speakerConfidence * 100)}% confidence)</p>
      <p style="margin:0 0 6px;"><strong>Sermon segment:</strong> Starts at ${escapeHtml(formatSeconds(summary.sermonStartSeconds))} · Duration ${escapeHtml(summary.duration)}</p>
      ${contributorsHtml}
      <blockquote style="margin:16px 0;padding:12px 16px;border-left:4px solid #0c4a6e;background:#f8fafc;font-style:italic;">“${escapeHtml(summary.quote)}”</blockquote>
      ${warningsHtml}
      <div style="margin-top:20px;">
        ${studioCta}
      </div>
      <p style="margin-top:18px;font-size:12px;color:#64748b;">Source video: <a href="${escapeHtml(summary.youtubeUrl)}">${escapeHtml(summary.youtubeUrl)}</a></p>
    </div>
  `.trim();
}

export interface NotificationEnv {
  githubStepSummaryPath?: string;
  nightmailApiKey?: string;
  nightmailApiUrl?: string;
  resendApiKey?: string;
  emailFrom?: string;
  emailTo?: string;
  emailReplyTo?: string;
  whatsappAccessToken?: string;
  whatsappPhoneNumberId?: string;
  whatsappRecipients?: string;
  whatsappTemplateName?: string;
  whatsappTemplateLang?: string;
  webhookUrl?: string;
  fetchImpl?: typeof fetch;
  retryDelayMs?: number;
}

export interface NotificationResult {
  /** At least one channel is configured and there was something to announce. */
  attempted: boolean;
  /** At least one reviewer channel accepted the alert. */
  delivered: boolean;
  errors: string[];
}

function splitList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

// O_NOFOLLOW atomically refuses a symlink planted at the summary path. Windows does not define it,
// so writeStepSummary also checks with lstat before writing.
const APPEND_NO_FOLLOW =
  constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0);

/** GitHub always creates the step summary file inside the runner's temp directory. */
export async function writeStepSummary(
  summaries: readonly PipelineDraftSummary[],
  stepSummaryPath = process.env.GITHUB_STEP_SUMMARY,
): Promise<void> {
  if (!stepSummaryPath) return;
  const tempRoot = path.resolve(process.env.RUNNER_TEMP || os.tmpdir());
  const summaryPath = path.resolve(stepSummaryPath);
  if (!summaryPath.startsWith(tempRoot + path.sep)) {
    throw new Error("GITHUB_STEP_SUMMARY must be inside the runner temp directory.");
  }
  // Open first, then check, then write through the same handle, so the path is never reopened.
  const file = await open(summaryPath, APPEND_NO_FOLLOW);
  try {
    if ((await lstat(summaryPath)).isSymbolicLink()) {
      throw new Error("GITHUB_STEP_SUMMARY must not be a symbolic link.");
    }
    await file.appendFile(`${formatMarkdownSummary(summaries)}\n`, "utf8");
  } finally {
    await file.close();
  }
}

export async function notifyReviewers(
  summaries: readonly PipelineDraftSummary[],
  env: NotificationEnv = {},
): Promise<NotificationResult> {
  const result: NotificationResult = { attempted: false, delivered: false, errors: [] };
  const actionable = summaries.filter(
    (item) => item.action === "created_draft" || item.action === "updated_draft",
  );

  // Every recipient on every channel goes through here, so one failure never blocks another.
  // Labels carry a position instead of the address because CI logs may be public.
  const send = async (
    label: string,
    url: string,
    headers: Record<string, string>,
    payload: unknown,
  ): Promise<void> => {
    result.attempted = true;
    try {
      const response = await fetchWithRetry(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify(payload),
        },
        { fetchImpl: env.fetchImpl, timeoutMs: 20_000, baseDelayMs: env.retryDelayMs },
      );
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`HTTP ${response.status}: ${body.slice(0, 200)}`);
      }
      result.delivered = true;
    } catch (error) {
      const message = sanitizeLogText(
        `${label} alert failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      console.warn(message);
      result.errors.push(message);
    }
  };

  const nightmailApiKey = env.nightmailApiKey?.trim() || process.env.NIGHTMAIL_API_KEY?.trim();
  const nightmailApiUrl = (
    env.nightmailApiUrl?.trim() ||
    process.env.NIGHTMAIL_API_URL?.trim() ||
    "https://nightmail.dev"
  ).replace(/\/+$/, "");
  const resendApiKey = env.resendApiKey?.trim() || process.env.RESEND_API_KEY?.trim();
  const emailFrom = env.emailFrom?.trim() || process.env.SERMON_ALERT_EMAIL_FROM?.trim();
  const emailRecipients = splitList(
    env.emailTo?.trim() || process.env.SERMON_ALERT_EMAIL_TO?.trim(),
  );
  const replyToAddresses = splitList(
    env.emailReplyTo?.trim() ||
      process.env.SERMON_ALERT_REPLY_TO?.trim() ||
      (emailFrom?.toLowerCase().includes("@rccgcornerstonesk.ca")
        ? "nosa@rccgcornerstonesk.ca"
        : undefined),
  );

  const waToken = env.whatsappAccessToken?.trim() || process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const waPhoneId = env.whatsappPhoneNumberId?.trim() || process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const waRecipients = splitList(
    env.whatsappRecipients?.trim() || process.env.WHATSAPP_ALERT_RECIPIENTS?.trim(),
  )
    .map((num) => num.replace(/[^\d]/g, ""))
    .filter((num) => num.length >= 10);
  const waTemplateName = env.whatsappTemplateName?.trim() || process.env.WHATSAPP_TEMPLATE_NAME?.trim();
  const waTemplateLang =
    env.whatsappTemplateLang?.trim() || process.env.WHATSAPP_TEMPLATE_LANG?.trim() || "en_US";

  const webhookUrl = env.webhookUrl ?? process.env.SERMON_REVIEW_WEBHOOK_URL;

  const waPhoneIdIsValid = /^\d+$/.test(waPhoneId ?? "");
  if (actionable.length > 0 && waToken && waPhoneId && !waPhoneIdIsValid) {
    const message = "WhatsApp alert failed: WHATSAPP_PHONE_NUMBER_ID must contain only digits.";
    console.warn(message);
    result.attempted = true;
    result.errors.push(message);
  }

  for (const summary of actionable) {
    const text = buildWhatsAppForwardText(summary);

    if (emailFrom && (nightmailApiKey || resendApiKey)) {
      const email = {
        from: emailFrom,
        subject: `[Sermon Review] ${sanitizeLogText(summary.title)} (${summary.publishedAt})`,
        html: buildReviewEmailHtml(summary),
        text,
      };
      for (const [index, recipient] of emailRecipients.entries()) {
        const idempotencyKey = `sermon-review-${summary.action}-${summary.youtubeId}-${summary.sermonStartSeconds}-${recipient}`;
        if (nightmailApiKey) {
          await send(
            `Nightmail recipient #${index + 1}`,
            `${nightmailApiUrl}/v1/emails/send`,
            { Authorization: `Bearer ${nightmailApiKey}`, "Idempotency-Key": idempotencyKey },
            {
              ...email,
              to: recipient,
              ...(replyToAddresses.length > 0 ? { replyTo: replyToAddresses } : {}),
            },
          );
        } else {
          await send(
            `Resend recipient #${index + 1}`,
            "https://api.resend.com/emails",
            { Authorization: `Bearer ${resendApiKey}`, "Idempotency-Key": idempotencyKey },
            {
              ...email,
              to: [recipient],
              ...(replyToAddresses.length > 0 ? { reply_to: replyToAddresses } : {}),
            },
          );
        }
      }
    }

    if (waToken && waPhoneIdIsValid) {
      for (const [index, recipient] of waRecipients.entries()) {
        await send(
          `WhatsApp recipient #${index + 1}`,
          `https://graph.facebook.com/v21.0/${encodeURIComponent(waPhoneId ?? "")}/messages`,
          { Authorization: `Bearer ${waToken}` },
          waTemplateName
            ? {
                messaging_product: "whatsapp",
                to: recipient,
                type: "template",
                template: {
                  name: waTemplateName,
                  language: { code: waTemplateLang },
                  components: [
                    {
                      type: "body",
                      parameters: buildWhatsAppTemplateParameters(summary).map((value) => ({
                        type: "text",
                        text: value,
                      })),
                    },
                  ],
                },
              }
            : {
                messaging_product: "whatsapp",
                to: recipient,
                type: "text",
                text: { preview_url: true, body: text },
              },
        );
      }
    }

    if (webhookUrl) {
      await send("Reviewer webhook", webhookUrl, {}, { content: text, text, summary });
    }
  }

  return result;
}
