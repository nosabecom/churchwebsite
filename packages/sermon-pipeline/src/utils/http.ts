import { isSafePublicHttpsUrl, normalizeUrl } from "./safe-url.js";

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

export interface FetchRetryOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  attempts?: number;
  baseDelayMs?: number;
}

/**
 * fetch with a per-attempt timeout and bounded exponential retry on rate limits, 5xx responses,
 * and network errors. Returns the final response as-is so callers keep their own error messages.
 * Every URL must be public https. The error leaves the URL out because webhook URLs are secrets.
 */
export async function fetchWithRetry(
  input: string | URL,
  init: RequestInit = {},
  options: FetchRetryOptions = {},
): Promise<Response> {
  const { fetchImpl = fetch, timeoutMs = 120_000, attempts = 3, baseDelayMs = 2_000 } = options;
  const url = normalizeUrl(String(input));
  if (!isSafePublicHttpsUrl(url)) {
    throw new Error("Refusing to send a request to a URL that is not public https.");
  }

  for (let attempt = 1; ; attempt += 1) {
    const isLastAttempt = attempt >= attempts;
    try {
      const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (isLastAttempt || !RETRYABLE_STATUSES.has(response.status)) return response;
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      if (isLastAttempt) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 2 ** (attempt - 1)));
  }
}
