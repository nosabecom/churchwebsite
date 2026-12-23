// @ts-check
import { createSanityDevReloadPlugin } from "@churchwebsite/newsletters";
import { createClient } from "@sanity/client";
import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import { loadEnv } from "vite";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const env = loadEnv(process.env.NODE_ENV ?? "development", repositoryRoot, "");
const projectId = env.PUBLIC_SANITY_PROJECT_ID;
const dataset = env.PUBLIC_SANITY_DATASET;
const watchDevelopment = Boolean(projectId) && dataset === "development";
const client = watchDevelopment
  ? createClient({
      projectId,
      dataset,
      apiVersion: "2026-08-13",
      useCdn: false,
      token: env.SANITY_API_READ_TOKEN || undefined,
    })
  : undefined;

// https://astro.build/config
export default defineConfig({
  // Departments were renamed to Service Units; keep old links working.
  redirects: {
    "/departments": "/service-units",
    "/departments/music": "/service-units/choir",
    "/departments/prayer": "/service-units/prayer",
    "/departments/bible-study": "/service-units/bible-study-sunday-school",
    "/departments/evangelism": "/service-units/evangelism",
    "/departments/welfare": "/service-units",
    "/departments/multimedia": "/service-units/multimedia",
    "/departments/sanctuary-helpers": "/service-units/ushering-sanctuary-keepers",
  },

  server: {
    host: "127.0.0.1",
    port: 4321,
  },

  vite: {
    envDir: repositoryRoot,
    plugins: [
      tailwindcss(),
      createSanityDevReloadPlugin({
        enabled: watchDevelopment,
        client,
        query:
          '*[(_type in ["newsletterIssue", "sermon", "sermonSeries"] && site == $site || _type == "person" && $site in sites) && !(_id in path("drafts.**"))]',
        params: { site: "churchMain" },
        label: "Church Main",
      }),
    ],
    server: {
      strictPort: true,
    },
  },
});
