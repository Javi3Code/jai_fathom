/**
 * UI skeleton advisory follow-up slice — odd/tasks/fathom-ui-skeleton-advisories.md
 * T1, S2–S4:
 * - S2 (R4-002): assertUiSurfaceTree validates a deep valid chain in linear
 *   time, still reports ui_parent_cycle for cycles and keeps the typed errors;
 * - S3 (R3-ui-cross-surface-dup-apply-time): propose-time scene-wide box_id
 *   ownership for ui_surface_add / ui_surface_replace (typed duplicate_id,
 *   scene and proposals unchanged, precedence preserved) with the decision-time
 *   integrity check as backstop;
 * - S4 (R3-strict-provenance-boundary-coverage): unknown-field rejection at
 *   payload level, surface level, box level and nested provenance is
 *   invalid_payload at the MCP boundary (never -32602) and leaves the scene and
 *   agent_actions unchanged.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  FathomIntegrityError,
  FathomProposalError,
  assertSceneIntegrity,
  createScene,
  decideProposal,
  proposeAction,
  saveScene,
  validateUiSurfaceTree,
  type Scene,
  type UiSurface,
} from "../../src/index.js";

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

function validSurface(surfaceId = "uis:home"): UiSurface {
  return {
    surface_id: surfaceId,
    title: "Home",
    boxes: [
      { box_id: "uib:page", parent: null, role: "page", label: "Home" },
      { box_id: "uib:header", parent: "uib:page", role: "header" },
      { box_id: "uib:main", parent: "uib:page", role: "main" },
      { box_id: "uib:card", parent: "uib:main", role: "card", label: "Feature" },
    ],
    provenance: { kind: "agent", origin: "agent:ux" },
    created_at: "2026-12-28T10:00:00Z",
  };
}

function secondSurface(surfaceId = "uis:settings"): UiSurface {
  return {
    surface_id: surfaceId,
    title: "Settings",
    boxes: [
      { box_id: "uib:settings-root", parent: null, role: "page" },
      { box_id: "uib:settings-form", parent: "uib:settings-root", role: "form" },
    ],
    provenance: { kind: "agent", origin: "agent:ux" },
    created_at: "2026-12-28T10:01:00Z",
  };
}

function lastProposalId(scene: Scene): string {
  const actions = scene.semantic_layer.agent_actions;
  return actions[actions.length - 1].proposal_id;
}

function addSurfaceViaProposal(scene: Scene, surface: UiSurface): Scene {
  const proposed = proposeAction(scene, {
    change_kind: "ui_surface_add",
    target: surface.surface_id,
    preview: `Add ${surface.surface_id}`,
    origin: "agent:ux",
    payload: { surface },
  });
  return decideProposal(proposed, {
    proposal_id: lastProposalId(proposed),
    outcome: "accepted",
    actor: "operator",
  });
}

function captureThrow(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error("expected the action to throw");
}

function expectError(
  action: () => unknown,
  cls: new (...args: never[]) => unknown,
  code: string,
  label: string,
): void {
  const thrown = captureThrow(action);
  expect(thrown, `${label} must throw ${cls.name}`).toBeInstanceOf(cls);
  expect((thrown as { code: string }).code, `${label} must carry ${code}`).toBe(code);
}

/** A deep valid surface: one root followed by a linear parent chain of `size` boxes. */
function deepChainSurface(size: number): UiSurface {
  const boxes = [];
  for (let index = 0; index < size; index += 1) {
    boxes.push({
      box_id: `uib:b${index}`,
      parent: index === 0 ? null : `uib:b${index - 1}`,
      role: "text",
    });
  }
  return {
    surface_id: "uis:deep",
    title: "Deep chain",
    boxes,
    provenance: { kind: "human", origin: "operator" },
    created_at: "2026-12-28T10:00:00Z",
  };
}

// ---------------------------------------------------------------------------
// S2 — linear UI-tree validation
// ---------------------------------------------------------------------------

describe("S2: linear UI-surface tree validation", () => {
  it("validates a deep valid chain (15k boxes) with counted work linear in N", () => {
    const N = 15_000;
    const surface = deepChainSurface(N);
    const result = validateUiSurfaceTree(surface);
    expect(result.issues).toEqual([]);
    expect(result.work).toBeGreaterThan(0);
    // Deterministic discriminator (no wall clock): every box, parent and
    // state is resolved a bounded number of times, so work <= 8N + 8. The
    // previous per-box ancestor walk is O(N^2) (~112M resolutions at N=15k).
    expect(result.work).toBeLessThanOrEqual(8 * N + 8);

    const scene = createScene("page:deep-chain");
    scene.semantic_layer.ui_surfaces.push(surface);
    // The public integrity path is asserted, not just invoked: the valid 15k
    // chain passes while a malformed clone rejects with a typed error, proving
    // the path validates the whole chain.
    expect(assertSceneIntegrity(scene)).toBeUndefined();
    const malformed = structuredClone(scene);
    const deepest = malformed.semantic_layer.ui_surfaces[0].boxes[N - 1];
    deepest.parent = deepest.box_id;
    expectError(
      () => assertSceneIntegrity(malformed),
      FathomIntegrityError,
      "ui_parent_cycle",
      "public scene integrity on a self-parented deep chain",
    );
  });

  it("counted work scales linearly across chain sizes (5k, 10k, 20k)", () => {
    const sizes = [5_000, 10_000, 20_000];
    const works = sizes.map((N) => {
      const result = validateUiSurfaceTree(deepChainSurface(N));
      expect(result.issues).toEqual([]);
      expect(result.work).toBeGreaterThan(0);
      // Deterministic linear bound: work <= 8N + 8 for every size.
      expect(result.work).toBeLessThanOrEqual(8 * N + 8);
      return result.work;
    });
    for (let index = 1; index < works.length; index += 1) {
      expect(works[index]).toBeGreaterThan(works[index - 1]);
      // Successive doublings grow by ~2x (no wall clock): the old per-box
      // ancestor walk would be quadratic (ratio ~4).
      const ratio = works[index] / works[index - 1];
      expect(ratio).toBeGreaterThanOrEqual(1.8);
      expect(ratio).toBeLessThanOrEqual(2.2);
    }
  });

  it("a deep chain with a cycle still reports ui_parent_cycle", () => {
    const scene = createScene("page:deep-cycle");
    const surface = deepChainSurface(2000);
    // Keep exactly one root and resolvable parents, then add a detached cycle:
    // root violation and unknown parent do not mask ui_parent_cycle.
    surface.boxes.push(
      { box_id: "uib:cycle-a", parent: "uib:cycle-b", role: "text" },
      { box_id: "uib:cycle-b", parent: "uib:cycle-a", role: "text" },
    );
    scene.semantic_layer.ui_surfaces.push(surface);
    expectError(
      () => assertSceneIntegrity(scene),
      FathomIntegrityError,
      "ui_parent_cycle",
      "deep chain with a detached cycle",
    );
  });
});

// ---------------------------------------------------------------------------
// S3 — propose-time scene-wide box_id ownership
// ---------------------------------------------------------------------------

describe("S3: propose-time scene-wide box_id ownership", () => {
  it("ui_surface_add with a box_id owned by another surface is duplicate_id at propose time, scene and proposals unchanged", () => {
    let scene = createScene("page:s3-add");
    scene = addSurfaceViaProposal(scene, validSurface());
    // An unrelated pending proposal must survive the rejected call untouched.
    const withPending = proposeAction(scene, {
      change_kind: "ui_surface_discard",
      target: "uis:home",
      preview: "Discard later",
      origin: "agent:ux",
      payload: { surface_id: "uis:home" },
    });
    const before = structuredClone(withPending);
    const colliding: UiSurface = {
      ...secondSurface("uis:settings"),
      boxes: [
        { box_id: "uib:settings-root", parent: null, role: "page" },
        // uib:card is owned by uis:home.
        { box_id: "uib:card", parent: "uib:settings-root", role: "text" },
      ],
    };
    expectError(
      () =>
        proposeAction(withPending, {
          change_kind: "ui_surface_add",
          target: "uis:settings",
          preview: "Add Settings reusing Home's box id",
          origin: "agent:ux",
          payload: { surface: colliding },
        }),
      FathomIntegrityError,
      "duplicate_id",
      "cross-surface duplicate box_id on add at propose time",
    );
    expect(withPending).toEqual(before);
    expect(withPending.semantic_layer.agent_actions).toEqual(before.semantic_layer.agent_actions);
  });

  it("ui_surface_add on an empty-proposal scene rejects with duplicate_id and creates no pending proposal", () => {
    let scene = createScene("page:s3-add-empty");
    scene = addSurfaceViaProposal(scene, validSurface());
    const before = structuredClone(scene);
    const colliding: UiSurface = {
      surface_id: "uis:second",
      title: "Second",
      boxes: [
        { box_id: "uib:second-root", parent: null, role: "page" },
        { box_id: "uib:header", parent: "uib:second-root", role: "header" },
      ],
      provenance: { kind: "agent", origin: "agent:ux" },
      created_at: "2026-12-28T10:02:00Z",
    };
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:second",
          preview: "Add Second reusing Home's header",
          origin: "agent:ux",
          payload: { surface: colliding },
        }),
      FathomIntegrityError,
      "duplicate_id",
      "cross-surface duplicate box_id on add",
    );
    expect(scene).toEqual(before);
    expect(scene.semantic_layer.ui_surfaces).toEqual(before.semantic_layer.ui_surfaces);
    expect(scene.semantic_layer.agent_actions).toEqual(before.semantic_layer.agent_actions);
    expect(scene.semantic_layer.agent_actions.some((action) => action.state === "pending")).toBe(false);
  });

  it("ui_surface_replace with a box_id owned by another surface is duplicate_id at propose time; own box ids may be reused", () => {
    let scene = createScene("page:s3-replace");
    scene = addSurfaceViaProposal(scene, validSurface());
    scene = addSurfaceViaProposal(scene, secondSurface());
    const before = structuredClone(scene);

    const colliding: UiSurface = {
      ...validSurface(),
      boxes: [
        { box_id: "uib:page", parent: null, role: "page" },
        // uib:settings-form is owned by uis:settings.
        { box_id: "uib:settings-form", parent: "uib:page", role: "form" },
      ],
    };
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_replace",
          target: "uis:home",
          preview: "Replace Home reusing Settings' box id",
          origin: "agent:ux",
          payload: { surface_id: "uis:home", surface: colliding },
        }),
      FathomIntegrityError,
      "duplicate_id",
      "cross-surface duplicate box_id on replace at propose time",
    );
    expect(scene).toEqual(before);
    expect(scene.semantic_layer.agent_actions).toEqual(before.semantic_layer.agent_actions);

    // Replacing the SAME surface may reuse its own box ids.
    const replacement: UiSurface = {
      ...validSurface(),
      title: "Home v2",
      boxes: [
        { box_id: "uib:page", parent: null, role: "page", label: "Home" },
        { box_id: "uib:header", parent: "uib:page", role: "header" },
        { box_id: "uib:main", parent: "uib:page", role: "main" },
        { box_id: "uib:card", parent: "uib:main", role: "card", label: "Feature" },
      ],
    };
    const proposed = proposeAction(scene, {
      change_kind: "ui_surface_replace",
      target: "uis:home",
      preview: "Replace Home reusing its own box ids",
      origin: "agent:ux",
      payload: { surface_id: "uis:home", surface: replacement },
    });
    expect(proposed.semantic_layer.agent_actions).toHaveLength(before.semantic_layer.agent_actions.length + 1);
    const decided = decideProposal(proposed, {
      proposal_id: lastProposalId(proposed),
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.semantic_layer.ui_surfaces.find((s) => s.surface_id === "uis:home")?.title).toBe("Home v2");
    assertSceneIntegrity(decided);
  });

  it("keeps precedence: payload shape -> existence/target -> tree checks -> scene-wide ownership", () => {
    let scene = createScene("page:s3-precedence");
    scene = addSurfaceViaProposal(scene, validSurface());
    scene = addSurfaceViaProposal(scene, secondSurface());
    const before = structuredClone(scene);

    // Malformed payload shape wins over the cross-surface collision.
    const malformed: UiSurface = {
      ...validSurface("uis:new"),
      boxes: [],
    };
    // (an empty boxes array fails shape before ownership is even relevant)
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:new",
          preview: "malformed",
          origin: "agent:ux",
          payload: { surface: malformed },
        }),
      FathomProposalError,
      "invalid_payload",
      "payload shape before scene-wide ownership",
    );

    // Existence (unknown target surface) wins over the cross-surface collision.
    const collidingOnReplace: UiSurface = {
      ...validSurface("uis:missing"),
      boxes: [
        { box_id: "uib:missing-root", parent: null, role: "page" },
        { box_id: "uib:settings-form", parent: "uib:missing-root", role: "form" },
      ],
    };
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_replace",
          target: "uis:missing",
          preview: "unknown surface",
          origin: "agent:ux",
          payload: { surface_id: "uis:missing", surface: collidingOnReplace },
        }),
      FathomProposalError,
      "unknown_target",
      "unknown_target before scene-wide ownership",
    );

    // Tree checks win over the cross-surface collision.
    const brokenAndColliding: UiSurface = {
      ...validSurface("uis:broken"),
      boxes: [
        { box_id: "uib:page", parent: "uib:header", role: "page" },
        { box_id: "uib:header", parent: null, role: "header" },
        { box_id: "uib:settings-form", parent: null, role: "form" },
      ],
    };
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:broken",
          preview: "two roots and a colliding box",
          origin: "agent:ux",
          payload: { surface: brokenAndColliding },
        }),
      FathomIntegrityError,
      "ui_root_violation",
      "tree violation before scene-wide ownership",
    );

    // Tree checks also win over ownership on replace.
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_replace",
          target: "uis:home",
          preview: "replace with two roots and a colliding box",
          origin: "agent:ux",
          payload: { surface_id: "uis:home", surface: { ...brokenAndColliding, surface_id: "uis:home" } },
        }),
      FathomIntegrityError,
      "ui_root_violation",
      "replace tree violation before scene-wide ownership",
    );

    expect(scene).toEqual(before);
  });

  it("rejects a candidate (variant) payload with a cross-surface duplicate box_id too", () => {
    let scene = createScene("page:s3-variants");
    scene = addSurfaceViaProposal(scene, validSurface());
    const before = structuredClone(scene);
    const colliding: UiSurface = {
      surface_id: "uis:candidate",
      title: "Candidate",
      boxes: [
        { box_id: "uib:candidate-root", parent: null, role: "page" },
        { box_id: "uib:main", parent: "uib:candidate-root", role: "main" },
      ],
      provenance: { kind: "agent", origin: "agent:ux" },
      created_at: "2026-12-28T10:03:00Z",
    };
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:candidate",
          preview: "variant collision",
          origin: "agent:ux",
          variants: [
            {
              variant_id: "v1",
              label: "Candidate A",
              payload: { surface: colliding },
            },
            {
              variant_id: "v2",
              label: "Candidate B",
              payload: { surface: secondSurface("uis:candidate") },
            },
          ],
        }),
      FathomIntegrityError,
      "duplicate_id",
      "variant payload cross-surface duplicate box_id",
    );
    expect(scene).toEqual(before);
    expect(scene.semantic_layer.agent_actions).toEqual(before.semantic_layer.agent_actions);
    expect(scene.semantic_layer.agent_actions.some((action) => action.state === "pending")).toBe(false);
  });

  it("decision-time integrity stays as backstop when a valid pending proposal conflicts with a later scene change", () => {
    let scene = createScene("page:s3-backstop");
    scene = addSurfaceViaProposal(scene, validSurface());
    const replacement: UiSurface = {
      ...validSurface(),
      boxes: [
        { box_id: "uib:page", parent: null, role: "page" },
        { box_id: "uib:newbox", parent: "uib:page", role: "text" },
      ],
    };
    // Valid at propose time: uib:newbox is not owned by another surface yet.
    const proposed = proposeAction(scene, {
      change_kind: "ui_surface_replace",
      target: "uis:home",
      preview: "Replace Home with a new box",
      origin: "agent:ux",
      payload: { surface_id: "uis:home", surface: replacement },
    });
    const proposalId = lastProposalId(proposed);

    // The stored scene changes before the decision: another surface now owns
    // uib:newbox, so the pending replacement became unappliable.
    const conflicting = structuredClone(proposed);
    conflicting.semantic_layer.ui_surfaces.push({
      surface_id: "uis:late",
      title: "Late",
      boxes: [
        { box_id: "uib:late-root", parent: null, role: "page" },
        { box_id: "uib:newbox", parent: "uib:late-root", role: "text" },
      ],
      provenance: { kind: "human", origin: "operator" },
      created_at: "2026-12-28T10:04:00Z",
    });
    const beforeDecision = structuredClone(conflicting);
    expectError(
      () =>
        decideProposal(conflicting, {
          proposal_id: proposalId,
          outcome: "accepted",
          actor: "operator",
        }),
      FathomIntegrityError,
      "duplicate_id",
      "decision-time backstop duplicate box_id",
    );
    expect(conflicting).toEqual(beforeDecision);
  });

  it.each([
    {
      label: "declared [uis:zeta, uis:alpha]",
      declared: ["uis:zeta", "uis:alpha"],
      expectedOwner: "uis:zeta",
      otherOwner: "uis:alpha",
    },
    {
      label: "reversed declaration [uis:alpha, uis:zeta]",
      declared: ["uis:alpha", "uis:zeta"],
      expectedOwner: "uis:alpha",
      otherOwner: "uis:zeta",
    },
  ])(
    "attributes a scene-wide duplicate box_id to the first-DECLARED owner ($label), not alphabetical or last-wins",
    ({ declared, expectedOwner, otherOwner }) => {
      const scene = createScene("page:s4-owner-attribution");
      // An integrity-invalid stored scene (both surfaces share uib:shared):
      // attribution must follow declaration order, not alphabetical order or
      // last-wins. In the first case declaration-first (uis:zeta) differs from
      // both alphabetical-first and last-declared (uis:alpha); the reversed
      // case differs from last-wins (uis:zeta).
      const ownerSurface = (surfaceId: string): UiSurface => ({
        ...secondSurface(surfaceId),
        boxes: [
          {
            box_id: `uib:${surfaceId.replace("uis:", "")}-root`,
            parent: null,
            role: "page",
          },
          {
            box_id: "uib:shared",
            parent: `uib:${surfaceId.replace("uis:", "")}-root`,
            role: "text",
          },
        ],
      });
      scene.semantic_layer.ui_surfaces.push(...declared.map(ownerSurface));
      const before = structuredClone(scene);
      const colliding: UiSurface = {
        ...validSurface("uis:new"),
        boxes: [
          { box_id: "uib:new-root", parent: null, role: "page" },
          { box_id: "uib:shared", parent: "uib:new-root", role: "text" },
        ],
      };
      const thrown = captureThrow(() =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:new",
          preview: "colliding with a box owned by two stored surfaces",
          origin: "agent:ux",
          payload: { surface: colliding },
        }),
      );
      expect(thrown).toBeInstanceOf(FathomIntegrityError);
      expect((thrown as FathomIntegrityError).code).toBe("duplicate_id");
      expect((thrown as Error).message).toContain(
        `already owned by UI surface '${expectedOwner}'`,
      );
      expect((thrown as Error).message).not.toContain(otherOwner);
      expect(scene).toEqual(before);
    },
  );
});

// ---------------------------------------------------------------------------
// S4 — strict provenance boundary coverage
// ---------------------------------------------------------------------------

describe("S4: strict payload/surface/box/provenance boundary rejection", () => {
  let scenesDir: string;
  let server: McpServer;
  let client: Client;

  beforeAll(() => {
    scenesDir = mkdtempSync(join(tmpdir(), "fathom-ui-advisories-mcp-"));
  });

  afterAll(() => {
    rmSync(scenesDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    server = createFathomMcpServer({ scenesDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "fathom-ui-advisories-mcp", version: "0.0.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await client.callTool({ name, arguments: args })) as CallToolResult;
  }

  function textOf(result: CallToolResult): string {
    return (result.content as Array<{ type: string; text?: string }>)
      .map((part) => part.text ?? "")
      .join("\n");
  }

  it.each([
    [
      "payload level",
      { surface: validSurface(), extra_payload_field: true },
    ],
    [
      "surface level",
      { surface: { ...validSurface(), extra_surface_field: true } },
    ],
    [
      "box level",
      {
        surface: {
          ...validSurface(),
          boxes: [
            { ...validSurface().boxes[0], extra_box_field: true },
            ...validSurface().boxes.slice(1),
          ],
        },
      },
    ],
    [
      "nested provenance",
      {
        surface: {
          ...validSurface(),
          provenance: { kind: "agent", origin: "agent:ux", trusted: true },
        },
      },
    ],
  ])("an unknown field at %s is invalid_payload (never -32602) and leaves scene and agent_actions unchanged", async (level, payload) => {
    const spaceId = `page:s4-${level.replace(/[^a-z0-9]+/gi, "-")}`;
    saveScene(scenesDir, createScene(spaceId));
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "ui_surface_add",
      target: "uis:home",
      preview: `strict ${level}`,
      origin: "agent:ux",
      payload,
    });
    expect(result.isError, `${level} must fail`).toBe(true);
    const text = textOf(result);
    expect(text, `${level} must be invalid_payload`).toContain("invalid_payload:");
    expect(text, `${level} must never be -32602`).not.toContain("-32602");
    const stored = JSON.parse(textOf(await call("_scene_get", { space_id: spaceId }))) as Scene;
    expect(stored.semantic_layer.ui_surfaces).toEqual([]);
    expect(stored.semantic_layer.agent_actions).toEqual([]);
  });
});
