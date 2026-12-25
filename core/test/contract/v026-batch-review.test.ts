/**
 * Contract: `_batch_list` additive candidate-set review output (lluvia
 * delivery Gap 4 — output-only, additive within the frozen v0.3 MCP surface:
 * no new tool, no input-schema change) together with the Gap 2 decision
 * record field `rejected_variants` (additive optional field within scene
 * schema 0.6.0; absence = pre-field state, no backfill).
 *
 * Pinned through the public MCP surface only:
 * - a pending candidate-set proposal lists every variant as {variant_id,
 *   label} — ids+labels, never payloads (the documented summary invariant);
 * - a rejected candidate-set proposal keeps its variants in the listing and
 *   reports the recorded decision {outcome, actor};
 * - an accepted candidate-set proposal reconstructs the review set from the
 *   decision record: the selected candidate {variant_id, selected: true}
 *   (its label was display-only and is not recoverable after the discard)
 *   plus every considered-but-rejected candidate {variant_id, label,
 *   selected: false} from `decision.rejected_variants`, and reports
 *   decision {outcome, actor, selected_variant, rejected_variant_ids};
 * - a decided action predating `rejected_variants` (absence = pre-field
 *   state) lists only the selected candidate and no rejected ids;
 * - actions without candidate history keep the frozen summary shape exactly:
 *   no additive keys (the frozen surface stays byte-stable);
 * - read-only: the stored scene file is byte-identical after every listing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  addElement,
  createScene,
  getScene,
  saveScene,
  sceneFilePath,
  type Scene,
} from "../../src/index.js";

const HUMAN = { kind: "human", origin: "operator" } as const;

/** One _batch_list action summary (frozen base + additive review keys). */
interface BatchActionSummary {
  id: string;
  change_kind: string;
  state: string;
  target: string;
  preview: string;
  origin: string;
  batch_id: string;
  variants?: { variant_id: string; label?: string; selected?: boolean }[];
  decision?: {
    outcome: string;
    actor: string;
    selected_variant?: string;
    rejected_variant_ids?: string[];
  };
}

interface BatchListBody {
  batch_id: string;
  actions: BatchActionSummary[];
}

interface ProposeBody {
  proposal_id: string;
}

let scenesDir: string;
let server: McpServer;
let client: Client;

function textOf(result: CallToolResult): string {
  const block = result.content.find(
    (c): c is { type: "text"; text: string } => c.type === "text",
  );
  if (!block) {
    throw new Error("expected a text content block");
  }
  return block.text;
}

function jsonOf<T>(result: CallToolResult): T {
  return JSON.parse(textOf(result)) as T;
}

async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  // callTool's declared return is a union with the task-based shape; this
  // contract never uses task calls, so narrow to the plain CallToolResult.
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

/** Seed a fresh scene with one keyed node A1 and save it. */
function seed(spaceId: string): Scene {
  let scene = createScene(spaceId);
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "anchor node",
    provenance: HUMAN,
    key: "A1",
  });
  saveScene(scenesDir, scene);
  return scene;
}

/**
 * The candidate set every test proposes: two candidates whose payloads carry
 * distinctive titles — a listing that ever leaks a payload would surface them.
 */
const CANDIDATES = [
  {
    variant_id: "v1",
    label: "first candidate",
    payload: {
      category: "nodes",
      input: { semantic_type: "concept", title: "payload-one-secret", provenance: HUMAN, key: "A2" },
    },
  },
  {
    variant_id: "v2",
    label: "second candidate",
    payload: {
      category: "nodes",
      input: { semantic_type: "concept", title: "payload-two-secret", provenance: HUMAN, key: "A3" },
    },
  },
];

async function proposeCandidates(spaceId: string, batchId: string): Promise<string> {
  const result = await call("_scene_propose", {
    space_id: spaceId,
    change_kind: "create",
    target: "A2",
    preview: "create with candidates",
    origin: "agent:review",
    batch_id: batchId,
    variants: CANDIDATES,
  });
  expect(result.isError).toBeFalsy();
  return jsonOf<ProposeBody>(result).proposal_id;
}

beforeAll(async () => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v026-batch-review-"));
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v026-batch-review", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterAll(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

describe("_batch_list additive review output (lluvia Gap 4): candidate sets, ids+labels only", () => {
  it("a pending candidate-set proposal lists every variant id+label, never a payload", async () => {
    const spaceId = "page:v026-pending";
    seed(spaceId);
    await proposeCandidates(spaceId, "btc:v026-pending");
    const file = sceneFilePath(scenesDir, spaceId);
    const before = readFileSync(file);

    const result = await call("_batch_list", { space_id: spaceId, batch_id: "btc:v026-pending" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<BatchListBody>(result);
    expect(body.batch_id).toBe("btc:v026-pending");
    expect(body.actions).toHaveLength(1);
    const action = body.actions[0];
    expect(action.state).toBe("pending");
    // Every candidate as ids+labels; nothing selected yet, no decision key.
    expect(action.variants).toEqual([
      { variant_id: "v1", label: "first candidate" },
      { variant_id: "v2", label: "second candidate" },
    ]);
    for (const variant of action.variants!) {
      expect(Object.keys(variant).sort()).toEqual(["label", "variant_id"]);
    }
    expect(action).not.toHaveProperty("decision");
    // The documented invariant: summaries NEVER expose payloads.
    const text = textOf(result);
    expect(text).not.toContain("payload-one-secret");
    expect(text).not.toContain("payload-two-secret");
    expect(text).not.toContain("payload");
    // Read-only: the stored scene is byte-identical after the call.
    expect(readFileSync(file)).toEqual(before);
  });

  it("a rejected candidate-set proposal keeps its variants in the listing", async () => {
    const spaceId = "page:v026-rejected";
    seed(spaceId);
    const proposalId = await proposeCandidates(spaceId, "btc:v026-rejected");
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "rejected",
      actor: "operator",
    });
    expect(decided.isError).toBeFalsy();

    const result = await call("_batch_list", { space_id: spaceId, batch_id: "btc:v026-rejected" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<BatchListBody>(result);
    expect(body.actions).toHaveLength(1);
    const action = body.actions[0];
    expect(action.state).toBe("rejected");
    // The candidate set survives a rejection: every variant id+label listed.
    expect(action.variants).toEqual([
      { variant_id: "v1", label: "first candidate" },
      { variant_id: "v2", label: "second candidate" },
    ]);
    // The recorded decision reports outcome+actor; nothing was selected.
    expect(action.decision).toEqual({ outcome: "rejected", actor: "operator" });
    const text = textOf(result);
    expect(text).not.toContain("payload-one-secret");
    expect(text).not.toContain("payload-two-secret");
  });

  it("an accepted candidate-set proposal reconstructs selected + rejected ids from the decision record", async () => {
    const spaceId = "page:v026-accepted";
    seed(spaceId);
    const proposalId = await proposeCandidates(spaceId, "btc:v026-accepted");
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v2",
    });
    expect(decided.isError).toBeFalsy();

    const result = await call("_batch_list", { space_id: spaceId, batch_id: "btc:v026-accepted" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<BatchListBody>(result);
    expect(body.actions).toHaveLength(1);
    const action = body.actions[0];
    expect(action.state).toBe("accepted");
    // Reconstructed from decision.selected_variant + decision.rejected_variants:
    // the selected candidate (its label was display-only, not recoverable
    // after the discard) plus every considered-but-rejected candidate.
    expect(action.variants).toEqual([
      { variant_id: "v2", selected: true },
      { variant_id: "v1", label: "first candidate", selected: false },
    ]);
    expect(action.decision).toEqual({
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v2",
      rejected_variant_ids: ["v1"],
    });
    // No payload leak: the applied payload stays on the action, never here.
    const text = textOf(result);
    expect(text).not.toContain("payload-two-secret");
    expect(text).not.toContain("payload-one-secret");
  });

  it("a decided action predating rejected_variants (absence = pre-field state) lists only the selected candidate", async () => {
    const spaceId = "page:v026-legacy";
    seed(spaceId);
    const proposalId = await proposeCandidates(spaceId, "btc:v026-legacy");
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v2",
    });
    expect(decided.isError).toBeFalsy();
    // Simulate a decision recorded before the additive field: strip
    // rejected_variants from the stored decision record (no backfill).
    const scene = getScene(scenesDir, spaceId);
    delete scene.semantic_layer.agent_actions[0].decision!.rejected_variants;
    saveScene(scenesDir, scene);

    const result = await call("_batch_list", { space_id: spaceId, batch_id: "btc:v026-legacy" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<BatchListBody>(result);
    const action = body.actions[0];
    expect(action.variants).toEqual([{ variant_id: "v2", selected: true }]);
    expect(action.decision).toEqual({
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v2",
    });
  });

  it("actions without candidate history keep the frozen summary shape: no additive keys", async () => {
    const spaceId = "page:v026-plain";
    seed(spaceId);
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:plain",
      batch_id: "btc:v026-plain",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A3",
      preview: "Create A3",
      origin: "agent:plain",
      batch_id: "btc:v026-plain",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A3", provenance: HUMAN, key: "A3" } },
    });
    expect(p1.isError).toBeFalsy();
    expect(p2.isError).toBeFalsy();
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(p1).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBeFalsy();

    const result = await call("_batch_list", { space_id: spaceId, batch_id: "btc:v026-plain" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<BatchListBody>(result);
    expect(body.actions).toHaveLength(2);
    // The frozen surface stays byte-stable: no additive keys without
    // candidate history (pending or decided alike).
    for (const action of body.actions) {
      expect(Object.keys(action).sort()).toEqual([
        "batch_id",
        "change_kind",
        "id",
        "origin",
        "preview",
        "state",
        "target",
      ]);
    }
  });
});