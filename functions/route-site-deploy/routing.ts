export const SITE_DEPLOY_ROUTES = {
  churchMain: {
    label: "Church Main",
    hookEnvironmentVariable: "CHURCH_MAIN_VERCEL_DEPLOY_HOOK_URL",
  },
  womanExcel: {
    label: "Woman Excel",
    hookEnvironmentVariable: "WOMAN_EXCEL_VERCEL_DEPLOY_HOOK_URL",
  },
} as const;

export const SITE_OWNED_DOCUMENT_TYPES = [
  "newsletterIssue",
  "sermon",
  "sermonSeries",
] as const;

export const MULTI_SITE_DOCUMENT_TYPES = ["person"] as const;

/**
 * `person` fields that reach a website. Edits to anything else (learned aliases, speaking cues,
 * voice clips, and other attribution memory) must not trigger a rebuild.
 */
export const PERSON_PUBLIC_FIELDS = [
  "name",
  "honorific",
  "role",
  "shortBio",
  "photo",
  "sites",
  "slug",
  "ministryRoles",
  "isGuest",
  "aliases",
] as const;

export type SiteId = keyof typeof SITE_DEPLOY_ROUTES;

export interface DeployableDocument {
  _id: string;
  _rev?: string;
  _type: string;
  operation: "create" | "update" | "delete";
  site?: string;
  /** Sites before and after the change, so a site a person was removed from rebuilds too. */
  beforeSites?: string[] | null;
  afterSites?: string[] | null;
}

export interface SiteDeploymentRoute {
  site: SiteId;
  label: (typeof SITE_DEPLOY_ROUTES)[SiteId]["label"];
  hookEnvironmentVariable: (typeof SITE_DEPLOY_ROUTES)[SiteId]["hookEnvironmentVariable"];
}

export function getDeploymentRoutes(
  document: DeployableDocument,
): SiteDeploymentRoute[] {
  if ((SITE_OWNED_DOCUMENT_TYPES as readonly string[]).includes(document._type)) {
    if (!document.site || !(document.site in SITE_DEPLOY_ROUTES)) {
      throw new Error(
        `Cannot route ${document._type} ${document._id}: owning site is missing or invalid.`,
      );
    }
    const site = document.site as SiteId;
    return [{ site, ...SITE_DEPLOY_ROUTES[site] }];
  }

  if ((MULTI_SITE_DOCUMENT_TYPES as readonly string[]).includes(document._type)) {
    const validSites = [
      ...(document.beforeSites ?? []),
      ...(document.afterSites ?? []),
    ].filter((site): site is SiteId => site in SITE_DEPLOY_ROUTES);
    const uniqueSites = [...new Set(validSites)];
    return uniqueSites.map((site) => ({ site, ...SITE_DEPLOY_ROUTES[site] }));
  }

  return [];
}

export function getDeploymentRoute(
  document: DeployableDocument,
): SiteDeploymentRoute | null {
  return getDeploymentRoutes(document)[0] ?? null;
}
