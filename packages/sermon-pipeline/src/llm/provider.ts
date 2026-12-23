import { fetchWithRetry } from "../utils/http.js";

export interface LlmJsonRequest {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
}

export interface LlmProvider {
  readonly name: string;
  generateJson<T>(request: LlmJsonRequest): Promise<T>;
}

export function parseJsonObjectFromText<T>(rawText: string): T {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;

  try {
    return JSON.parse(candidate) as T;
  } catch {
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error(`LLM did not return valid JSON: ${candidate.slice(0, 240)}`);
  }
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
}

const LLM_TIMEOUT_MS = 180_000;

export const DEFAULT_GEMINI_FAST_MODEL = "gemini-3.8-flash";
export const DEFAULT_GEMINI_EDITORIAL_MODEL = "gemini-4-neon";

export class GeminiLlmProvider implements LlmProvider {
  readonly name: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { apiKey: string; model?: string; fetchImpl?: typeof fetch }) {
    this.apiKey = options.apiKey;
    this.model = options.model || process.env.GEMINI_FAST_MODEL || process.env.GEMINI_MODEL || DEFAULT_GEMINI_FAST_MODEL;
    this.name = `gemini:${this.model}`;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generateJson<T>(request: LlmJsonRequest): Promise<T> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const response = await fetchWithRetry(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: request.systemPrompt }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: request.userPrompt }],
          },
        ],
        generationConfig: {
          temperature: request.temperature ?? 0.1,
          responseMimeType: "application/json",
        },
      }),
    }, { fetchImpl: this.fetchImpl, timeoutMs: LLM_TIMEOUT_MS });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`Gemini API request failed (${response.status}): ${body.slice(0, 300)}`);
    }

    const payload = (await response.json()) as GeminiResponse;
    const text = payload.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    if (!text.trim()) {
      throw new Error("Gemini API returned an empty response.");
    }
    return parseJsonObjectFromText<T>(text);
  }
}

interface GroqChatResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
}

export class GroqLlmProvider implements LlmProvider {
  readonly name = "groq";
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { apiKey: string; model?: string; fetchImpl?: typeof fetch }) {
    this.apiKey = options.apiKey;
    this.model = options.model || process.env.GROQ_LLM_MODEL || "llama-3.3-70b-versatile";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generateJson<T>(request: LlmJsonRequest): Promise<T> {
    const response = await fetchWithRetry("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        temperature: request.temperature ?? 0.1,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: request.systemPrompt },
          { role: "user", content: request.userPrompt },
        ],
      }),
    }, { fetchImpl: this.fetchImpl, timeoutMs: LLM_TIMEOUT_MS });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`Groq LLM request failed (${response.status}): ${body.slice(0, 300)}`);
    }

    const payload = (await response.json()) as GroqChatResponse;
    const text = payload.choices?.[0]?.message?.content ?? "";
    if (!text.trim()) {
      throw new Error("Groq LLM returned an empty response.");
    }
    return parseJsonObjectFromText<T>(text);
  }
}

export class FallbackLlmProvider implements LlmProvider {
  readonly name: string;
  private readonly providers: LlmProvider[];

  constructor(providers: LlmProvider[]) {
    if (providers.length === 0) {
      throw new Error("At least one LLM provider is required.");
    }
    this.providers = providers;
    this.name = providers.map((p) => p.name).join("->");
  }

  async generateJson<T>(request: LlmJsonRequest): Promise<T> {
    let lastError: unknown;
    for (const provider of this.providers) {
      try {
        return await provider.generateJson<T>(request);
      } catch (error) {
        lastError = error;
        console.warn(
          `LLM provider "${provider.name}" failed, trying fallback if available: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    throw lastError;
  }
}

export interface LlmProviderPair {
  /** Fast model for full-service section slicing and speaker intro cues. */
  fast: LlmProvider;
  /** High-craft editorial model for sermon titles, summaries, takeaways, and chapters. */
  editorial: LlmProvider;
}

export function createLlmProvidersFromEnv(): LlmProviderPair {
  const preferred = (process.env.LLM_PROVIDER || "gemini").toLowerCase();
  const fastModel =
    process.env.GEMINI_FAST_MODEL || process.env.GEMINI_MODEL || DEFAULT_GEMINI_FAST_MODEL;
  const editorialModel =
    process.env.GEMINI_EDITORIAL_MODEL || DEFAULT_GEMINI_EDITORIAL_MODEL;

  const fastProviders: LlmProvider[] = [];
  const editorialProviders: LlmProvider[] = [];

  if (preferred === "groq") {
    if (process.env.GROQ_API_KEY) {
      fastProviders.push(new GroqLlmProvider({ apiKey: process.env.GROQ_API_KEY }));
      editorialProviders.push(new GroqLlmProvider({ apiKey: process.env.GROQ_API_KEY }));
    }
    if (process.env.GEMINI_API_KEY) {
      fastProviders.push(new GeminiLlmProvider({ apiKey: process.env.GEMINI_API_KEY, model: fastModel }));
      editorialProviders.push(
        new GeminiLlmProvider({ apiKey: process.env.GEMINI_API_KEY, model: editorialModel }),
        new GeminiLlmProvider({ apiKey: process.env.GEMINI_API_KEY, model: fastModel }),
      );
    }
  } else {
    if (process.env.GEMINI_API_KEY) {
      fastProviders.push(new GeminiLlmProvider({ apiKey: process.env.GEMINI_API_KEY, model: fastModel }));
      if (editorialModel !== fastModel) {
        editorialProviders.push(
          new GeminiLlmProvider({ apiKey: process.env.GEMINI_API_KEY, model: editorialModel }),
        );
      }
      editorialProviders.push(
        new GeminiLlmProvider({ apiKey: process.env.GEMINI_API_KEY, model: fastModel }),
      );
    }
    if (process.env.GROQ_API_KEY) {
      fastProviders.push(new GroqLlmProvider({ apiKey: process.env.GROQ_API_KEY }));
      editorialProviders.push(new GroqLlmProvider({ apiKey: process.env.GROQ_API_KEY }));
    }
  }

  if (fastProviders.length === 0) {
    throw new Error(
      "Missing LLM credentials: set GEMINI_API_KEY (recommended) and/or GROQ_API_KEY.",
    );
  }

  return {
    fast: fastProviders.length === 1 ? fastProviders[0] : new FallbackLlmProvider(fastProviders),
    editorial:
      editorialProviders.length === 1
        ? editorialProviders[0]
        : new FallbackLlmProvider(editorialProviders),
  };
}

export function createLlmProviderFromEnv(): LlmProvider {
  return createLlmProvidersFromEnv().fast;
}
