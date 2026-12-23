export function getSafeNewsletterHref(href: unknown): string | undefined;
export function isExternalNewsletterHref(href: string): boolean;

/**
 * Removes quotation marks that wrap a whole quote, so templates can add their own.
 * Inner quotes and apostrophes stay. Returns "" when no words are left.
 */
export function stripOuterQuoteMarks(text: string): string;

export function memoizePromise<T>(loader: () => Promise<T>): () => Promise<T>;
export function enforceSanityProductionConfig(options: {
  deployment?: string;
  projectId?: string;
  dataset?: string;
  token?: string;
  label: string;
}): boolean;

interface SanityListenSubscription {
  unsubscribe(): void;
}

interface SanityListenClient {
  listen(
    query: string,
    params: Record<string, unknown>,
    options: Record<string, unknown>,
  ): {
    subscribe(observer: {
      next(): void;
      error(error: unknown): void;
    }): SanityListenSubscription;
  };
}

interface SanityDevReloadPluginOptions {
  enabled: boolean;
  client?: SanityListenClient;
  query: string;
  params?: Record<string, unknown>;
  label: string;
  debounceMs?: number;
}

export function createSanityDevReloadPlugin(
  options: SanityDevReloadPluginOptions,
): {
  name: string;
  apply: "serve";
  configureServer(server: {
    config: {
      logger: {
        info(message: string): void;
        error(message: string): void;
      };
    };
    environments?: {
      ssr?: {
        hot: { send(event: string, payload?: Record<string, unknown>): void };
      };
      client?: {
        hot: {
          send(payload: { type: "full-reload"; path: string }): void;
        };
      };
    };
    ws: { send(payload: { type: "full-reload"; path: string }): void };
    httpServer?: { once(event: "close", callback: () => void): void } | null;
  }): void;
};
