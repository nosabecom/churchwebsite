const allowedHref = /^(?:\/(?!\/)|https?:\/\/|mailto:)/i;

export function getSafeNewsletterHref(href) {
  return typeof href === "string" && allowedHref.test(href) ? href : undefined;
}

export function isExternalNewsletterHref(href) {
  return /^https?:\/\//i.test(href);
}

const doubleQuoteMarks = "\"“”„‟";
const singleQuoteMarks = "'‘’‚‛";
const leadingContraction = /^['‘’](?:tis|twas|twere|til|cause|em)\b/i;

/** True when the first and last marks pair with each other, unlike in `“Ask” and “receive”`. */
function isWrappedInQuoteMarks(text, marks) {
  if (text.length < 2 || !marks.includes(text[0]) || !marks.includes(text.at(-1))) {
    return false;
  }

  let depth = 1;
  for (let index = 1; index < text.length - 1; index += 1) {
    const mark = text[index];
    if (!marks.includes(mark)) continue;
    const previous = text[index - 1];
    const next = text[index + 1];
    // A mark between two letters is an apostrophe, as in "God's".
    if (/\p{L}/u.test(previous) && /\p{L}/u.test(next)) continue;

    const opens =
      "“„‟‘‚‛".includes(mark) ||
      ("\"'".includes(mark) && /[\s([{"'“‘–—-]/.test(previous) && /\S/.test(next));
    if (!opens) {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      // The first mark already closed, so this is a separate quote.
      return false;
    } else {
      depth += 1;
    }
  }
  return true;
}

export function stripOuterQuoteMarks(text) {
  let result = text.trim();
  while (
    isWrappedInQuoteMarks(result, doubleQuoteMarks) ||
    (isWrappedInQuoteMarks(result, singleQuoteMarks) &&
      !leadingContraction.test(result))
  ) {
    result = result.slice(1, -1).trim();
  }

  // A lone double mark at either end lost its partner, so it is not a real quote.
  if ([...result].filter((char) => doubleQuoteMarks.includes(char)).length === 1) {
    result = result.replace(/^["“”„‟]|["“”„‟]$/g, "").trim();
  }
  return /[\p{L}\p{N}]/u.test(result) ? result : "";
}

export function memoizePromise(loader) {
  let promise;
  return () => {
    promise ??= loader();
    return promise;
  };
}

export function enforceSanityProductionConfig({
  deployment,
  projectId,
  dataset,
  token,
  label,
}) {
  const production = deployment === "production" || dataset === "production";
  if (!production) return false;

  if (!projectId) {
    throw new Error(
      `PUBLIC_SANITY_PROJECT_ID is required to build ${label} for production.`,
    );
  }
  if (!dataset) {
    throw new Error(
      `PUBLIC_SANITY_DATASET is required to build ${label} for production.`,
    );
  }
  if (deployment === "production" && dataset !== "production") {
    throw new Error(
      `PUBLIC_SANITY_DATASET must be production when deploying ${label} to Vercel production.`,
    );
  }
  if (!token) {
    throw new Error(
      `SANITY_API_READ_TOKEN is required to build ${label} from the private production dataset.`,
    );
  }

  return true;
}

export function createSanityDevReloadPlugin({
  enabled,
  client,
  query,
  params = {},
  label,
  debounceMs = 100,
}) {
  return {
    name: "sanity-newsletter-dev-reload",
    apply: "serve",
    configureServer(server) {
      if (!enabled || !client) return;

      let reloadTimer;
      const subscription = client
        .listen(query, params, {
          events: ["mutation"],
          includeResult: false,
          includeMutations: false,
          visibility: "query",
          tag: "newsletter.dev-reload",
        })
        .subscribe({
          next() {
            clearTimeout(reloadTimer);
            reloadTimer = setTimeout(() => {
              server.config.logger.info(
                `[sanity] ${label} newsletter changed; reloading the browser.`,
              );
              server.environments?.ssr?.hot.send("astro:content-changed", {});
              const fullReload = { type: "full-reload", path: "*" };
              const clientHot = server.environments?.client?.hot;
              if (clientHot) clientHot.send(fullReload);
              else server.ws.send(fullReload);
            }, debounceMs);
          },
          error(error) {
            server.config.logger.error(
              `[sanity] ${label} development reload listener failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          },
        });

      server.config.logger.info(
        `[sanity] Watching ${label} newsletters in the development dataset.`,
      );

      server.httpServer?.once("close", () => {
        clearTimeout(reloadTimer);
        subscription.unsubscribe();
      });
    },
  };
}
