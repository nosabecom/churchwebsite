import assert from "node:assert/strict";
import test from "node:test";

import type { SanityClient } from "@sanity/client";
import type { FunctionContext } from "@sanity/functions";

import { handleDeploymentEvent } from "../index.js";
import { getDeploymentRoute, getDeploymentRoutes } from "../routing.js";

const context = {
  clientOptions: {
    dataset: "development",
    projectId: "project",
    token: "robot-token",
  },
} as FunctionContext;

function createClientStub() {
  const patches: Array<{
    id: string;
    revision?: string;
    set?: Record<string, unknown>;
    unset?: string[];
  }> = [];
  const states = new Map<string, Record<string, unknown>>();
  const stateFor = (id: string) => {
    if (!states.has(id)) states.set(id, { _id: id, _rev: "state-revision" });
    return states.get(id)!;
  };

  const client = {
    async createIfNotExists() {},
    async fetch(_query: string, { stateId }: { stateId: string }) {
      return { ...stateFor(stateId) };
    },
    patch(id: string) {
      const state = stateFor(id);
      const operation = { id } as (typeof patches)[number];
      patches.push(operation);
      const builder = {
        ifRevisionId(revision: string) {
          operation.revision = revision;
          return builder;
        },
        set(value: Record<string, unknown>) {
          operation.set = value;
          return builder;
        },
        unset(value: string[]) {
          operation.unset = value;
          return builder;
        },
        async commit() {
          Object.assign(state, operation.set);
          for (const field of operation.unset ?? []) delete state[field];
          state._rev = `revision-${patches.length}`;
          return { ...state };
        },
      };
      return builder;
    },
  };

  return { client: client as unknown as SanityClient, patches, states };
}

test("routes newsletter changes to the owning site", () => {
  assert.equal(
    getDeploymentRoute({
      _id: "church-issue",
      _type: "newsletterIssue",
      operation: "update",
      site: "churchMain",
    })?.hookEnvironmentVariable,
    "CHURCH_MAIN_VERCEL_DEPLOY_HOOK_URL",
  );
  assert.equal(
    getDeploymentRoute({
      _id: "woman-issue",
      _type: "newsletterIssue",
      operation: "update",
      site: "womanExcel",
    })?.hookEnvironmentVariable,
    "WOMAN_EXCEL_VERCEL_DEPLOY_HOOK_URL",
  );
  assert.equal(
    getDeploymentRoute({
      _id: "sermon-1",
      _type: "sermon",
      operation: "create",
      site: "churchMain",
    })?.hookEnvironmentVariable,
    "CHURCH_MAIN_VERCEL_DEPLOY_HOOK_URL",
  );
  assert.equal(
    getDeploymentRoute({
      _id: "series-1",
      _type: "sermonSeries",
      operation: "update",
      site: "churchMain",
    })?.hookEnvironmentVariable,
    "CHURCH_MAIN_VERCEL_DEPLOY_HOOK_URL",
  );
  // A person removed from Woman Excel must rebuild that site too, exactly once each.
  assert.deepEqual(
    getDeploymentRoutes({
      _id: "person-reuben",
      _type: "person",
      operation: "update",
      beforeSites: ["churchMain", "womanExcel"],
      afterSites: ["churchMain"],
    }).map((route) => route.site),
    ["churchMain", "womanExcel"],
  );
  // before() is null on create and after() is null on delete.
  assert.deepEqual(
    getDeploymentRoutes({
      _id: "person-reuben",
      _type: "person",
      operation: "delete",
      beforeSites: ["womanExcel"],
      afterSites: null,
    }).map((route) => route.site),
    ["womanExcel"],
  );
  assert.equal(
    getDeploymentRoute({
      _id: "asset",
      _type: "sanity.imageAsset",
      operation: "update",
    }),
    null,
  );
});

test("triggers only the selected Vercel hook", async () => {
  const { client, patches } = createClientStub();
  const requests: string[] = [];
  const result = await handleDeploymentEvent(
    {
      context,
      event: {
        data: {
          _id: "issue-1",
          _rev: "issue-revision-1",
          _type: "newsletterIssue",
          operation: "update",
          site: "churchMain",
        },
      },
    },
    {
      createClient: () => client,
      env: {
        CHURCH_MAIN_VERCEL_DEPLOY_HOOK_URL: "https://api.vercel.test/church",
        WOMAN_EXCEL_VERCEL_DEPLOY_HOOK_URL: "https://api.vercel.test/woman",
      },
      fetch: async (input) => {
        requests.push(String(input));
        return new Response(null, { status: 201 });
      },
      now: () => new Date("2026-08-14T12:00:00.000Z"),
      sleep: async () => {},
    },
  );

  assert.equal(result.status, "triggered");
  assert.deepEqual(requests, ["https://api.vercel.test/church"]);
  assert.equal(patches.at(-1)?.set?.status, "succeeded");
});

test("retries a failed deploy hook and records the failure", async () => {
  const { client, patches } = createClientStub();
  let requests = 0;

  await assert.rejects(
    handleDeploymentEvent(
      {
        context,
        event: {
          data: {
            _id: "issue-2",
            _rev: "issue-revision-2",
            _type: "newsletterIssue",
            operation: "update",
            site: "churchMain",
          },
        },
      },
      {
        createClient: () => client,
        env: {
          CHURCH_MAIN_VERCEL_DEPLOY_HOOK_URL: "https://api.vercel.test/church",
        },
        fetch: async () => {
          requests += 1;
          return new Response(null, { status: 503 });
        },
        now: () => new Date("2026-08-14T12:00:00.000Z"),
        sleep: async () => {},
      },
    ),
    /failed after 3 attempts/,
  );

  assert.equal(requests, 3);
  assert.equal(patches.at(-1)?.set?.status, "failed");
});

test("deploys every site of a person concurrently and isolates one site's failure", async () => {
  const { client, states } = createClientStub();
  const requests: string[] = [];
  let sleeping = 0;
  let maxConcurrentDebounces = 0;

  await assert.rejects(
    handleDeploymentEvent(
      {
        context,
        event: {
          data: {
            _id: "person-reuben",
            _rev: "person-revision-1",
            _type: "person",
            operation: "update",
            beforeSites: ["churchMain", "womanExcel"],
            afterSites: ["churchMain", "womanExcel"],
          },
        },
      },
      {
        createClient: () => client,
        env: {
          CHURCH_MAIN_VERCEL_DEPLOY_HOOK_URL: "https://api.vercel.test/church",
          WOMAN_EXCEL_VERCEL_DEPLOY_HOOK_URL: "https://api.vercel.test/woman",
        },
        fetch: async (input) => {
          requests.push(String(input));
          const failed = String(input).endsWith("/church");
          return new Response(null, { status: failed ? 503 : 201 });
        },
        now: () => new Date("2026-08-14T12:00:00.000Z"),
        sleep: async () => {
          sleeping += 1;
          maxConcurrentDebounces = Math.max(maxConcurrentDebounces, sleeping);
          await new Promise((resolve) => setTimeout(resolve, 1));
          sleeping -= 1;
        },
      },
    ),
    /1 of 2 site deployments failed: Church Main deploy hook failed/,
  );

  assert.equal(maxConcurrentDebounces, 2);
  assert.equal(requests.filter((url) => url.endsWith("/woman")).length, 1);
  assert.equal(states.get("deploy.state-churchMain")?.status, "failed");
  assert.equal(states.get("deploy.state-womanExcel")?.status, "succeeded");
});
