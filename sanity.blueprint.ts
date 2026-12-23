import { defineBlueprint, defineDocumentFunction } from "@sanity/blueprints";

import {
  MULTI_SITE_DOCUMENT_TYPES,
  PERSON_PUBLIC_FIELDS,
  SITE_DEPLOY_ROUTES,
  SITE_OWNED_DOCUMENT_TYPES,
} from "./functions/route-site-deploy/routing.js";

const projectId = process.env.SANITY_PROJECT_ID ?? "";
const dataset = process.env.SANITY_DATASET ?? "";
if (!projectId || !dataset) {
  throw new Error(
    "SANITY_PROJECT_ID and SANITY_DATASET are required to evaluate the Blueprint.",
  );
}
const quotedTypes = SITE_OWNED_DOCUMENT_TYPES.map((type) =>
  JSON.stringify(type),
).join(", ");
const quotedMultiSiteTypes = MULTI_SITE_DOCUMENT_TYPES.map((type) =>
  JSON.stringify(type),
).join(", ");
const quotedSites = Object.keys(SITE_DEPLOY_ROUTES)
  .map((site) => JSON.stringify(site))
  .join(", ");

const siteOwnedFilter = `_type in [${quotedTypes}] && site in [${quotedSites}]`;
const touchesKnownSite = ["before()", "after()"]
  .map((version) => `count((${version}.sites[])[@ in [${quotedSites}]]) > 0`)
  .join(" || ");
const multiSiteFilter = `_type in [${quotedMultiSiteTypes}] && (${touchesKnownSite}) && (delta::operation() != "update" || delta::changedAny((${PERSON_PUBLIC_FIELDS.join(", ")})))`;

export default defineBlueprint({
  values: {
    datasetResource: projectId && dataset ? `${projectId}.${dataset}` : "",
  },
  resources: [
    defineDocumentFunction({
      name: "route-site-deploy",
      displayName: "Route site content deployments",
      src: "functions/route-site-deploy",
      runtime: "nodejs24.x",
      timeout: 30,
      event: {
        on: ["create", "update", "delete"],
        filter: `sanity::dataset() == ${JSON.stringify(dataset)} && ((${siteOwnedFilter}) || (${multiSiteFilter}))`,
        projection:
          '{_id, _rev, _type, site, "beforeSites": before().sites, "afterSites": after().sites, "operation": delta::operation()}',
        includeDrafts: false,
        resource: { type: "dataset", id: "$.values.datasetResource" },
      },
    }),
  ],
});
