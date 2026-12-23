import { defineBlueprint, defineDocumentFunction } from "@sanity/blueprints";

import {
  MULTI_SITE_DOCUMENT_TYPES,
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
        filter: `sanity::dataset() == ${JSON.stringify(dataset)} && ((_type in [${quotedTypes}] && site in [${quotedSites}]) || (_type in [${quotedMultiSiteTypes}] && count((sites[])[@ in [${quotedSites}]]) > 0))`,
        projection:
          '{_id, _rev, _type, site, sites, "operation": delta::operation()}',
        includeDrafts: false,
        resource: { type: "dataset", id: "$.values.datasetResource" },
      },
    }),
  ],
});
