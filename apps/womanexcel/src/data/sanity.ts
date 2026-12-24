import { createClient } from "@sanity/client";

import { enforceSanityProductionConfig } from "@churchwebsite/newsletters";

export const WOMAN_EXCEL_SITE = "womanExcel" as const;
export const SANITY_API_VERSION = "2026-08-13";

interface SanityEnv {
  readonly PUBLIC_SANITY_PROJECT_ID?: string;
  readonly PUBLIC_SANITY_DATASET?: string;
  readonly SANITY_API_READ_TOKEN?: string;
  readonly VERCEL_ENV?: string;
}

export function getWomanExcelSanityClient(
  env: SanityEnv = import.meta.env,
) {
  if (!import.meta.env.SSR) {
    throw new Error("The Woman Excel Sanity client is server-only.");
  }
  const projectId = env.PUBLIC_SANITY_PROJECT_ID;
  const dataset = env.PUBLIC_SANITY_DATASET;
  const token = env.SANITY_API_READ_TOKEN?.trim() || undefined;

  enforceSanityProductionConfig({
    deployment: env.VERCEL_ENV,
    projectId,
    dataset,
    label: "Woman Excel",
  });

  if (!projectId || !dataset) {
    throw new Error(
      "Woman Excel requires PUBLIC_SANITY_PROJECT_ID and PUBLIC_SANITY_DATASET.",
    );
  }

  return createClient({
    projectId,
    dataset,
    apiVersion: SANITY_API_VERSION,
    useCdn: false,
    perspective: "published",
    token,
  });
}
