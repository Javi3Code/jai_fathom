/**
 * UI skeleton contract slice (scene contract 0.7.0) — spec S5 /
 * odd/tasks/fathom-ui-skeleton.md T3, implementable contract
 * docs/ai/design/ui-skeleton-contract.md §1–§10, ADR 0016.
 *
 * Covers:
 * - the 0.7.0 contract: semantic_layer.ui_surfaces[] (strict single-root
 *   parent, acyclic, role/label, box ids unique across the whole scene) and the
 *   optional opacity-preserving visual_layer.ui_boxes style map (scene-wide key
 *   space);
 * - typed errors and their precedence (ui_root_violation, ui_unknown_parent,
 *   ui_parent_cycle, duplicate_id, dangling_reference, invalid_payload,
 *   invalid_input, unknown_target, target_mismatch);
 * - upgrade lift 0.6.0 → 0.7.0 (adds ui_surfaces: [], leaves visual_layer
 *   untouched) and the older legacy chain;
 * - proposals: pending never mutates, accepted/modified applies and records,
 *   rejected leaves the scene unchanged, cascade prune on replace/discard,
 *   ui_style_set semantics including {} clears;
 * - the MCP boundary: zod payload mirror (malformed → invalid_payload; strict,
 *   so an extra field inside a surface's provenance is rejected too),
 *   _scene_propose accepts the four additive change kinds, _scene_validate
 *   validates 0.7.0, and the frozen 41-tool surface keeps its exact input
 *   property sets.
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
  FathomValidationError,
  SCHEMA_VERSION,
  assertSceneIntegrity,
  createScene,
  decideProposal,
  proposeAction,
  saveScene,
  upgradeScene,
  validateScene,
  type LegacyScene060,
  type Scene,
  type UiBox,
  type UiSurface,
} from "../../src/index.js";

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

/** A valid, skeleton-only ui_surface with a single root and a small tree. */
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

/** A second surface for cross-surface checks. */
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

/** Propose and accept a ui_surface_add; returns the accepted scene + proposal id. */
function addSurfaceViaProposal(scene: Scene, surface: UiSurface): { scene: Scene; proposalId: string } {
  const proposed = proposeAction(scene, {
    change_kind: "ui_surface_add",
    target: surface.surface_id,
    preview: `Add ${surface.surface_id}`,
    origin: "agent:ux",
    payload: { surface },
  });
  const proposalId = lastProposalId(proposed);
  const decided = decideProposal(proposed, {
    proposal_id: proposalId,
    outcome: "accepted",
    actor: "operator",
  });
  return { scene: decided, proposalId };
}

/** Propose and accept a ui_style_set; returns the accepted scene. */
function styleViaProposal(
  scene: Scene,
  surfaceId: string,
  style: Record<string, Record<string, unknown>>,
): Scene {
  const proposed = proposeAction(scene, {
    change_kind: "ui_style_set",
    target: surfaceId,
    preview: `Style ${surfaceId}`,
    origin: "agent:ux",
    payload: { surface_id: surfaceId, style },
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

/** A schema-valid 0.7.0 scene with the two example surfaces (skeleton only). */
function sceneWithSurfaces(spaceId = "page:ui"): Scene {
  let scene = createScene(spaceId);
  scene = addSurfaceViaProposal(scene, validSurface()).scene;
  scene = addSurfaceViaProposal(scene, secondSurface()).scene;
  return scene;
}

// ---------------------------------------------------------------------------
// 1. The 0.7.0 contract: schema, surfaces, opaque style carrier
// ---------------------------------------------------------------------------

describe("scene contract 0.7.0: ui_surfaces and ui_boxes", () => {
  it("SCHEMA_VERSION is 0.7.0 and createScene produces a 0.7.0 scene with ui_surfaces: []", () => {
    expect(SCHEMA_VERSION).toBe("0.7.0");
    const scene = createScene("page:ui-empty");
    expect(scene.schema_version).toBe("0.7.0");
    expect(scene.semantic_layer.ui_surfaces).toEqual([]);
    expect(validateScene(scene).valid).toBe(true);
  });

  it("a valid 0.7.0 skeleton-only scene with surfaces validates and leaves ui_boxes absent", () => {
    const scene = sceneWithSurfaces();
    expect(validateScene(scene).valid).toBe(true);
    expect(scene.semantic_layer.ui_surfaces).toHaveLength(2);
    expect(scene.visual_layer.ui_boxes).toBeUndefined();
    expect("ui_boxes" in scene.visual_layer).toBe(false);
    assertSceneIntegrity(scene);
  });

  it("a valid 0.7.0 styled scene carries opaque visual_layer.ui_boxes values verbatim", () => {
    let scene = createScene("page:ui-styled");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    scene = styleViaProposal(scene, "uis:home", {
      "uib:page": { x: 0, y: 0, w: 1024, h: 768, fill: "#F7F7F5" },
      "uib:header": { x: 0, y: 0, w: 1024, h: 56, fill: "#FFFFFF" },
    });
    expect(scene.visual_layer.ui_boxes).toEqual({
      "uib:page": { x: 0, y: 0, w: 1024, h: 768, fill: "#F7F7F5" },
      "uib:header": { x: 0, y: 0, w: 1024, h: 56, fill: "#FFFFFF" },
    });
    expect(validateScene(scene).valid).toBe(true);
    assertSceneIntegrity(scene);
  });

  it("the schema rejects malformed surfaces, boxes and style shapes with instance paths", () => {
    const scene = sceneWithSurfaces();

    // 0.6.0 is no longer the const: rejected at /schema_version.
    const old = { ...scene, schema_version: "0.6.0" } as unknown as Scene;
    const rOld = validateScene(old);
    expect(rOld.valid).toBe(false);
    expect(rOld.errors.some((e) => e.path === "/schema_version")).toBe(true);

    // Malformed surface id / box id grammars.
    for (const mutate of [
      (s: Scene) => {
        s.semantic_layer.ui_surfaces[0].surface_id = "bad";
      },
      (s: Scene) => {
        s.semantic_layer.ui_surfaces[0].boxes[0].box_id = "box";
      },
      (s: Scene) => {
        (s.semantic_layer.ui_surfaces[0] as unknown as Record<string, unknown>).root = "uib:page";
      },
      (s: Scene) => {
        (s.semantic_layer.ui_surfaces[0].boxes[0] as unknown as Record<string, unknown>).extra = true;
      },
      (s: Scene) => {
        s.semantic_layer.ui_surfaces[0].boxes = [];
      },
      (s: Scene) => {
        (s.semantic_layer.ui_surfaces[0] as unknown as Record<string, unknown>).title = "";
      },
      (s: Scene) => {
        (s.visual_layer as Record<string, unknown>).ui_boxes = { "uib:page": [] };
      },
      (s: Scene) => {
        (s.visual_layer as Record<string, unknown>).ui_boxes = { "bad-key": { x: 0 } };
      },
    ]) {
      const mutated = structuredClone(scene);
      mutate(mutated);
      const result = validateScene(mutated);
      expect(result.valid, "mutated scene must be rejected").toBe(false);
      expect(result.errors.some((e) => e.path.startsWith("/semantic_layer/ui_surfaces") || e.path.startsWith("/visual_layer/ui_boxes"))).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Integrity typed errors and precedence
// ---------------------------------------------------------------------------

describe("ui surfaces integrity: typed errors", () => {
  it("duplicate surface_id in the scene is duplicate_id", () => {
    const scene = sceneWithSurfaces();
    const mutated = structuredClone(scene);
    mutated.semantic_layer.ui_surfaces.push(validSurface("uis:settings"));
    expectError(() => assertSceneIntegrity(mutated), FathomIntegrityError, "duplicate_id", "duplicate surface_id");
  });

  it("duplicate box_id within a surface is duplicate_id", () => {
    const scene = sceneWithSurfaces();
    const mutated = structuredClone(scene);
    mutated.semantic_layer.ui_surfaces[0].boxes.push({
      box_id: "uib:card",
      parent: "uib:main",
      role: "label",
    });
    expectError(() => assertSceneIntegrity(mutated), FathomIntegrityError, "duplicate_id", "duplicate box_id");
  });

  it("duplicate box_id across surfaces is duplicate_id (scene-wide uniqueness, before tree checks)", () => {
    const scene = sceneWithSurfaces();
    const crossed = structuredClone(scene);
    crossed.semantic_layer.ui_surfaces[1].boxes.push({
      box_id: "uib:card",
      parent: "uib:settings-root",
      role: "text",
    });
    expectError(
      () => assertSceneIntegrity(crossed),
      FathomIntegrityError,
      "duplicate_id",
      "duplicate box_id shared by two surfaces",
    );

    // Scene-wide uniqueness runs before the per-surface tree checks: a root
    // violation elsewhere in the scene does not mask the duplicate.
    const crossedAndRoot = structuredClone(crossed);
    crossedAndRoot.semantic_layer.ui_surfaces[0].boxes[1].parent = null;
    expectError(
      () => assertSceneIntegrity(crossedAndRoot),
      FathomIntegrityError,
      "duplicate_id",
      "scene-wide duplicate box_id wins over a root violation",
    );
  });

  it("zero roots or two roots is ui_root_violation", () => {
    const scene = sceneWithSurfaces();

    const zero = structuredClone(scene);
    zero.semantic_layer.ui_surfaces[0].boxes[0].parent = "uib:header";
    expectError(() => assertSceneIntegrity(zero), FathomIntegrityError, "ui_root_violation", "zero roots");

    const two = structuredClone(scene);
    two.semantic_layer.ui_surfaces[0].boxes[1].parent = null;
    expectError(() => assertSceneIntegrity(two), FathomIntegrityError, "ui_root_violation", "two roots");
  });

  it("a parent that does not resolve in the same surface is ui_unknown_parent", () => {
    const scene = sceneWithSurfaces();

    const dangling = structuredClone(scene);
    dangling.semantic_layer.ui_surfaces[0].boxes[1].parent = "uib:missing";
    expectError(() => assertSceneIntegrity(dangling), FathomIntegrityError, "ui_unknown_parent", "missing parent");

    // A parent in another surface does not count (strict same-surface link).
    const crossSurface = structuredClone(scene);
    crossSurface.semantic_layer.ui_surfaces[0].boxes[1].parent = "uib:settings-root";
    expectError(
      () => assertSceneIntegrity(crossSurface),
      FathomIntegrityError,
      "ui_unknown_parent",
      "parent in another surface",
    );
  });

  it("a self-parent or a parent cycle is ui_parent_cycle", () => {
    const scene = sceneWithSurfaces();

    const selfParent = structuredClone(scene);
    selfParent.semantic_layer.ui_surfaces[0].boxes.push({
      box_id: "uib:self",
      parent: "uib:self",
      role: "text",
    });
    expectError(() => assertSceneIntegrity(selfParent), FathomIntegrityError, "ui_parent_cycle", "self parent");

    const cycle = structuredClone(scene);
    cycle.semantic_layer.ui_surfaces[0].boxes[1].parent = "uib:card";
    cycle.semantic_layer.ui_surfaces[0].boxes[3].parent = "uib:header";
    expectError(() => assertSceneIntegrity(cycle), FathomIntegrityError, "ui_parent_cycle", "parent cycle");
  });

  it("a ui_boxes key that does not correspond to any box in the scene is dangling_reference", () => {
    let scene = createScene("page:ui-dangling-style");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    const mutated = structuredClone(scene);
    mutated.visual_layer.ui_boxes = { "uib:missing": { fill: "#000" } };
    expectError(
      () => assertSceneIntegrity(mutated),
      FathomIntegrityError,
      "dangling_reference",
      "dangling ui_boxes key",
    );
  });

  it("tree precedence: duplicate box ids before root violation, root before unknown parent", () => {
    const scene = sceneWithSurfaces();

    // Duplicate box id + two roots: duplicate_id wins.
    const dupAndRoot = structuredClone(scene);
    dupAndRoot.semantic_layer.ui_surfaces[0].boxes[1].parent = null;
    dupAndRoot.semantic_layer.ui_surfaces[0].boxes.push({
      box_id: "uib:card",
      parent: "uib:main",
      role: "label",
    });
    expectError(() => assertSceneIntegrity(dupAndRoot), FathomIntegrityError, "duplicate_id", "duplicate over root");

    // Zero roots + unknown parent: ui_root_violation wins (root check first).
    const rootAndParent = structuredClone(scene);
    rootAndParent.semantic_layer.ui_surfaces[0].boxes[0].parent = "uib:nope";
    expectError(
      () => assertSceneIntegrity(rootAndParent),
      FathomIntegrityError,
      "ui_root_violation",
      "root violation over unknown parent",
    );
  });
});

// ---------------------------------------------------------------------------
// 3. Upgrade lift 0.6.0 → 0.7.0 and the legacy chain
// ---------------------------------------------------------------------------

describe("upgrade lift 0.6.0 → 0.7.0", () => {
  it("lifts a stored 0.6.0 scene by adding ui_surfaces: [] and preserving a stored orphan ui_boxes map literally", () => {
    let current = createScene("page:lift-060");
    current = addSurfaceViaProposal(current, validSurface()).scene;
    current = styleViaProposal(current, "uis:home", { "uib:page": { fill: "#fff" } });
    const { ui_surfaces: _ui, ...legacySemantic } = current.semantic_layer;
    const legacy = {
      ...current,
      schema_version: "0.6.0",
      semantic_layer: legacySemantic,
    } as unknown as LegacyScene060;

    const visualBefore = structuredClone(legacy.visual_layer);
    const upgraded = upgradeScene(legacy);
    expect(upgraded.schema_version).toBe("0.7.0");
    expect(upgraded.semantic_layer.ui_surfaces).toEqual([]);
    // The lift does NOT touch visual_layer: a stored ui_boxes map is carried
    // over literally (never dropped, never fabricated). 0.6.0 predates
    // ui_surfaces, so any stored ui_boxes key is an orphan in the lifted scene:
    // the scene is schema-valid, but assertSceneIntegrity rejects the orphan
    // key with dangling_reference (the lift never repairs stored data).
    expect(upgraded.visual_layer).toEqual(visualBefore);
    expect(validateScene(upgraded).valid).toBe(true);
    expectError(
      () => assertSceneIntegrity(upgraded),
      FathomIntegrityError,
      "dangling_reference",
      "lifted orphan ui_boxes key",
    );
  });

  it("does not fabricate visual_layer.ui_boxes on a 0.6.0 scene that had none", () => {
    const current = createScene("page:lift-060-plain");
    const { ui_surfaces: _ui, ...legacySemantic } = current.semantic_layer;
    const legacy = {
      ...current,
      schema_version: "0.6.0",
      semantic_layer: legacySemantic,
    } as unknown as LegacyScene060;
    const upgraded = upgradeScene(legacy);
    expect(upgraded.visual_layer).toEqual(current.visual_layer);
    expect("ui_boxes" in upgraded.visual_layer).toBe(false);
    // Orphan-free lifted scene: schema-valid and content-valid.
    expect(validateScene(upgraded).valid).toBe(true);
    assertSceneIntegrity(upgraded);
  });

  it("older versions chain to 0.7.0 (0.1.0 adds relations [] and ui_surfaces [], 0.5.0 adds ui_surfaces [])", () => {
    const current = createScene("page:lift-old");
    const {
      relations: _relations,
      ui_surfaces: _ui,
      ...legacySemantic
    } = current.semantic_layer;

    const legacy010 = {
      ...current,
      schema_version: "0.1.0",
      semantic_layer: legacySemantic,
    } as unknown as never;
    const lifted010 = upgradeScene(legacy010);
    expect(lifted010.schema_version).toBe("0.7.0");
    expect(lifted010.semantic_layer.relations).toEqual([]);
    expect(lifted010.semantic_layer.ui_surfaces).toEqual([]);
    expect(validateScene(lifted010).valid).toBe(true);

    const { ui_surfaces: _ui5, ...legacySemantic050 } = current.semantic_layer;
    const legacy050 = {
      ...current,
      schema_version: "0.5.0",
      semantic_layer: legacySemantic050,
    } as unknown as never;
    const lifted050 = upgradeScene(legacy050);
    expect(lifted050.schema_version).toBe("0.7.0");
    expect(lifted050.semantic_layer.relations).toEqual([]);
    expect(lifted050.semantic_layer.ui_surfaces).toEqual([]);
    expect(lifted050.visual_layer).toEqual(current.visual_layer);
  });

  it("rejects an unsupported version with unsupported_schema_version and a malformed 0.7.0 scene with invalid_scene", () => {
    const scene = createScene("page:lift-bad");
    expectError(
      () => upgradeScene({ ...scene, schema_version: "9.9.9" } as unknown as Scene),
      FathomValidationError,
      "unsupported_schema_version",
      "unsupported version",
    );
    const broken = structuredClone(scene);
    delete (broken.semantic_layer as unknown as Record<string, unknown>).ui_surfaces;
    expectError(
      () => upgradeScene(broken),
      FathomValidationError,
      "invalid_scene",
      "malformed 0.7.0 scene",
    );
  });
});

// ---------------------------------------------------------------------------
// 4. Proposals: pending never mutates; accepted/modified applies; rejected no-op
// ---------------------------------------------------------------------------

describe("ui surface proposals: lifecycle", () => {
  it("pending ui_surface_add never mutates ui_surfaces or visual_layer", () => {
    const scene = createScene("page:prop-pending");
    const before = structuredClone(scene);
    const proposed = proposeAction(scene, {
      change_kind: "ui_surface_add",
      target: "uis:home",
      preview: "Add Home skeleton",
      origin: "agent:ux",
      payload: { surface: validSurface() },
    });
    expect(proposed.semantic_layer.ui_surfaces).toEqual(before.semantic_layer.ui_surfaces);
    expect(proposed.visual_layer).toEqual(before.visual_layer);
    const action = proposed.semantic_layer.agent_actions[0];
    expect(action.state).toBe("pending");
    expect(action.decision).toBeUndefined();
    expect(proposed).toEqual({
      ...before,
      semantic_layer: {
        ...before.semantic_layer,
        agent_actions: [action],
      },
    });
  });

  it("accepted add applies the surface, records the decision and stamps a proposal provenance trace", () => {
    const scene = createScene("page:prop-accept");
    const { scene: decided, proposalId } = addSurfaceViaProposal(scene, validSurface());
    expect(decided.semantic_layer.ui_surfaces).toHaveLength(1);
    const surface = decided.semantic_layer.ui_surfaces[0];
    expect(surface.surface_id).toBe("uis:home");
    expect(surface.boxes).toHaveLength(4);
    expect(surface.provenance_trace).toMatchObject({
      source_kind: "proposal",
      source_id: proposalId,
    });
    const action = decided.semantic_layer.agent_actions[0];
    expect(action.state).toBe("accepted");
    expect(action.decision?.outcome).toBe("accepted");
    expect(action.decision?.actor).toBe("operator");
    expect(validateScene(decided).valid).toBe(true);
  });

  it("modified also applies the change and records the modified decision", () => {
    const scene = createScene("page:prop-modify");
    const proposed = proposeAction(scene, {
      change_kind: "ui_surface_add",
      target: "uis:home",
      preview: "Add Home",
      origin: "agent:ux",
      payload: { surface: validSurface() },
    });
    const proposalId = lastProposalId(proposed);
    const decided = decideProposal(proposed, {
      proposal_id: proposalId,
      outcome: "modified",
      actor: "operator",
      rationale: "accepted with edits",
    });
    expect(decided.semantic_layer.ui_surfaces).toHaveLength(1);
    expect(decided.semantic_layer.agent_actions[0].state).toBe("modified");
    expect(decided.semantic_layer.agent_actions[0].decision).toMatchObject({
      outcome: "modified",
      rationale: "accepted with edits",
    });
  });

  it("rejected leaves ui_surfaces and visual_layer unchanged but records the decision", () => {
    let scene = createScene("page:prop-reject");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    const proposed = proposeAction(scene, {
      change_kind: "ui_style_set",
      target: "uis:home",
      preview: "Style Home",
      origin: "agent:ux",
      payload: { surface_id: "uis:home", style: { "uib:page": { fill: "#000" } } },
    });
    const proposalId = lastProposalId(proposed);
    const rejected = decideProposal(proposed, {
      proposal_id: proposalId,
      outcome: "rejected",
      actor: "operator",
      rationale: "not now",
    });
    expect(rejected.semantic_layer.ui_surfaces).toEqual(scene.semantic_layer.ui_surfaces);
    expect(rejected.visual_layer).toEqual(scene.visual_layer);
    const action = rejected.semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId);
    expect(action?.state).toBe("rejected");
    expect(action?.decision?.outcome).toBe("rejected");
  });

  it("pending ui_style_set never mutates the scene", () => {
    let scene = createScene("page:prop-style-pending");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    const proposed = proposeAction(scene, {
      change_kind: "ui_style_set",
      target: "uis:home",
      preview: "Style Home",
      origin: "agent:ux",
      payload: { surface_id: "uis:home", style: { "uib:page": { fill: "#111" } } },
    });
    expect(proposed.visual_layer).toEqual(scene.visual_layer);
    expect(proposed.semantic_layer.ui_surfaces).toEqual(scene.semantic_layer.ui_surfaces);
  });
});

describe("ui surface proposals: validation errors and precedence", () => {
  it("malformed payload shape is invalid_payload; empty text fields are invalid_input", () => {
    const scene = createScene("page:prop-errors");
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:home",
          preview: "bad",
          origin: "agent:ux",
          payload: {} as never,
        }),
      FathomProposalError,
      "invalid_payload",
      "missing surface object",
    );
    const emptyTitle = validSurface();
    emptyTitle.title = "";
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:home",
          preview: "bad",
          origin: "agent:ux",
          payload: { surface: emptyTitle },
        }),
      FathomProposalError,
      "invalid_input",
      "empty title",
    );
    const badGrammar = validSurface("bad");
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "bad",
          preview: "bad",
          origin: "agent:ux",
          payload: { surface: badGrammar },
        }),
      FathomProposalError,
      "invalid_payload",
      "malformed surface_id grammar",
    );
  });

  it("payload shape is validated before scene existence checks", () => {
    const scene = createScene("page:prop-precedence-form");
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_replace",
          target: "uis:does-not-exist",
          preview: "bad",
          origin: "agent:ux",
          payload: { surface_id: "uis:does-not-exist", surface: { nope: true } as never },
        }),
      FathomProposalError,
      "invalid_payload",
      "shape before unknown_target",
    );
  });

  it("add: target_mismatch, duplicate_id, then tree integrity", () => {
    let scene = createScene("page:prop-add-errors");
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:other",
          preview: "mismatch",
          origin: "agent:ux",
          payload: { surface: validSurface("uis:home") },
        }),
      FathomProposalError,
      "target_mismatch",
      "add target mismatch",
    );

    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:home",
          preview: "duplicate",
          origin: "agent:ux",
          payload: { surface: validSurface() },
        }),
      FathomIntegrityError,
      "duplicate_id",
      "duplicate surface_id",
    );

    const zeroRoots = validSurface("uis:zero");
    zeroRoots.boxes[0].parent = "uib:header";
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:zero",
          preview: "zero roots",
          origin: "agent:ux",
          payload: { surface: zeroRoots },
        }),
      FathomIntegrityError,
      "ui_root_violation",
      "zero roots at propose time",
    );

    const unknownParent = validSurface("uis:unknown-parent");
    unknownParent.boxes[1].parent = "uib:missing";
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:unknown-parent",
          preview: "unknown parent",
          origin: "agent:ux",
          payload: { surface: unknownParent },
        }),
      FathomIntegrityError,
      "ui_unknown_parent",
      "unknown parent at propose time",
    );

    const cycle = validSurface("uis:cycle");
    cycle.boxes[1].parent = "uib:card";
    cycle.boxes[3].parent = "uib:header";
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_add",
          target: "uis:cycle",
          preview: "cycle",
          origin: "agent:ux",
          payload: { surface: cycle },
        }),
      FathomIntegrityError,
      "ui_parent_cycle",
      "cycle at propose time",
    );
  });

  it("replace precedence order: unknown_target, then target_mismatch (payload surface_id vs target), then surface_id coherence, then tree revalidation", () => {
    let scene = createScene("page:prop-replace-errors");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;

    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_replace",
          target: "uis:other",
          preview: "unknown",
          origin: "agent:ux",
          payload: { surface_id: "uis:missing", surface: validSurface("uis:missing") },
        }),
      FathomProposalError,
      "unknown_target",
      "unknown surface before target_mismatch",
    );

    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_replace",
          target: "uis:other",
          preview: "mismatch",
          origin: "agent:ux",
          payload: { surface_id: "uis:home", surface: validSurface() },
        }),
      FathomProposalError,
      "target_mismatch",
      "replace payload surface_id != target",
    );

    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_replace",
          target: "uis:home",
          preview: "mismatch",
          origin: "agent:ux",
          payload: { surface_id: "uis:home", surface: validSurface("uis:other") },
        }),
      FathomProposalError,
      "target_mismatch",
      "replace surface.surface_id != surface_id",
    );

    const broken = validSurface();
    broken.boxes[0].parent = null;
    broken.boxes[1].parent = "uib:main";
    broken.boxes[2].parent = "uib:card";
    broken.boxes[3].parent = "uib:header";
    // Strict tree checks reject a cycle introduced by a replacement.
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_replace",
          target: "uis:home",
          preview: "cycle",
          origin: "agent:ux",
          payload: { surface_id: "uis:home", surface: broken },
        }),
      FathomIntegrityError,
      "ui_parent_cycle",
      "replace cycle",
    );
  });

  it("discard: unknown_target and target_mismatch", () => {
    let scene = createScene("page:prop-discard-errors");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_discard",
          target: "uis:missing",
          preview: "unknown",
          origin: "agent:ux",
          payload: { surface_id: "uis:missing" },
        }),
      FathomProposalError,
      "unknown_target",
      "discard unknown surface",
    );
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_discard",
          target: "uis:other",
          preview: "mismatch",
          origin: "agent:ux",
          payload: { surface_id: "uis:home" },
        }),
      FathomProposalError,
      "target_mismatch",
      "discard target mismatch",
    );
  });

  it("style_set: invalid_payload for non-object values/shape, unknown_target for surface/box, target_mismatch", () => {
    let scene = createScene("page:prop-style-errors");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;

    for (const badStyle of [
      null,
      [],
      "red",
    ]) {
      expectError(
        () =>
          proposeAction(scene, {
            change_kind: "ui_style_set",
            target: "uis:home",
            preview: "bad style",
            origin: "agent:ux",
            payload: { surface_id: "uis:home", style: badStyle as never },
          }),
        FathomProposalError,
        "invalid_payload",
        `style ${JSON.stringify(badStyle)}`,
      );
    }

    for (const badValue of [null, [], "red", 42]) {
      expectError(
        () =>
          proposeAction(scene, {
            change_kind: "ui_style_set",
            target: "uis:home",
            preview: "bad value",
            origin: "agent:ux",
            payload: { surface_id: "uis:home", style: { "uib:page": badValue as never } },
          }),
        FathomProposalError,
        "invalid_payload",
        `style value ${JSON.stringify(badValue)}`,
      );
    }

    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_style_set",
          target: "uis:missing",
          preview: "unknown",
          origin: "agent:ux",
          payload: { surface_id: "uis:missing", style: {} },
        }),
      FathomProposalError,
      "unknown_target",
      "style_set unknown surface",
    );

    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_style_set",
          target: "uis:other",
          preview: "mismatch",
          origin: "agent:ux",
          payload: { surface_id: "uis:home", style: {} },
        }),
      FathomProposalError,
      "target_mismatch",
      "style_set target mismatch",
    );

    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_style_set",
          target: "uis:home",
          preview: "unknown box",
          origin: "agent:ux",
          payload: { surface_id: "uis:home", style: { "uib:missing": { fill: "#000" } } },
        }),
      FathomProposalError,
      "unknown_target",
      "style_set unknown box",
    );

    // A box of ANOTHER surface is not in this surface.
    scene = addSurfaceViaProposal(scene, secondSurface()).scene;
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_style_set",
          target: "uis:home",
          preview: "cross-surface box",
          origin: "agent:ux",
          payload: { surface_id: "uis:home", style: { "uib:settings-form": { fill: "#000" } } },
        }),
      FathomProposalError,
      "unknown_target",
      "style_set box from another surface",
    );
  });
});

// ---------------------------------------------------------------------------
// 5. ui_style_set semantics and cascade prune
// ---------------------------------------------------------------------------

describe("ui_style_set semantics and cascade prune", () => {
  it("replaces the style entries of the surface, keeps other surfaces, and {} clears to skeleton-only", () => {
    let scene = createScene("page:style-semantics");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    scene = addSurfaceViaProposal(scene, secondSurface()).scene;

    scene = styleViaProposal(scene, "uis:home", {
      "uib:page": { fill: "#f7" },
      "uib:header": { fill: "#fff" },
    });
    scene = styleViaProposal(scene, "uis:settings", {
      "uib:settings-root": { fill: "#eee" },
    });

    // Replacing the set of uis:home with a subset removes the absent entries.
    scene = styleViaProposal(scene, "uis:home", {
      "uib:header": { fill: "#000" },
    });
    expect(scene.visual_layer.ui_boxes).toEqual({
      "uib:header": { fill: "#000" },
      "uib:settings-root": { fill: "#eee" },
    });

    // {} clears uis:home; the other surface's style survives.
    scene = styleViaProposal(scene, "uis:home", {});
    expect(scene.visual_layer.ui_boxes).toEqual({
      "uib:settings-root": { fill: "#eee" },
    });

    // Clearing the last styled surface is canonical: ui_boxes is omitted.
    scene = styleViaProposal(scene, "uis:settings", {});
    expect("ui_boxes" in scene.visual_layer).toBe(false);
    expect(scene.visual_layer).toEqual({ elements: {} });
    // ui_surfaces is untouched by ui_style_set.
    expect(scene.semantic_layer.ui_surfaces).toHaveLength(2);
    expect(validateScene(scene).valid).toBe(true);
  });

  it("replace prunes style entries of boxes that disappeared and keeps surviving ones", () => {
    let scene = createScene("page:cascade-replace");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    scene = styleViaProposal(scene, "uis:home", {
      "uib:page": { fill: "#111" },
      "uib:header": { fill: "#222" },
      "uib:main": { fill: "#333" },
      "uib:card": { fill: "#444" },
    });

    const replacement: UiSurface = {
      ...validSurface(),
      boxes: [
        { box_id: "uib:page", parent: null, role: "page", label: "Home" },
        { box_id: "uib:header", parent: "uib:page", role: "header" },
        { box_id: "uib:main", parent: "uib:page", role: "main" },
        { box_id: "uib:new", parent: "uib:main", role: "text", label: "New" },
      ],
    };
    const proposed = proposeAction(scene, {
      change_kind: "ui_surface_replace",
      target: "uis:home",
      preview: "Replace Home",
      origin: "agent:ux",
      payload: { surface_id: "uis:home", surface: replacement },
    });
    const next = decideProposal(proposed, {
      proposal_id: lastProposalId(proposed),
      outcome: "accepted",
      actor: "operator",
    });
    expect(next.semantic_layer.ui_surfaces[0].boxes.map((b) => b.box_id)).toEqual([
      "uib:page",
      "uib:header",
      "uib:main",
      "uib:new",
    ]);
    expect(next.visual_layer.ui_boxes).toEqual({
      "uib:page": { fill: "#111" },
      "uib:header": { fill: "#222" },
      "uib:main": { fill: "#333" },
    });
    expect(next.visual_layer.ui_boxes?.["uib:card"]).toBeUndefined();
    expect(next.visual_layer.ui_boxes?.["uib:new"]).toBeUndefined();
    assertSceneIntegrity(next);
  });

  it("replace to a single-root box prunes all its styles and omits ui_boxes when empty", () => {
    let scene = createScene("page:cascade-replace-empty");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    scene = styleViaProposal(scene, "uis:home", { "uib:card": { fill: "#444" } });
    const replacement: UiSurface = {
      ...validSurface(),
      boxes: [{ box_id: "uib:page", parent: null, role: "page" }],
    };
    const proposed = proposeAction(scene, {
      change_kind: "ui_surface_replace",
      target: "uis:home",
      preview: "Replace Home minimal",
      origin: "agent:ux",
      payload: { surface_id: "uis:home", surface: replacement },
    });
    const next = decideProposal(proposed, {
      proposal_id: lastProposalId(proposed),
      outcome: "accepted",
      actor: "operator",
    });
    expect("ui_boxes" in next.visual_layer).toBe(false);
    expect(validateScene(next).valid).toBe(true);
  });

  it("discard removes the surface and prunes its box styles, keeping other surfaces intact", () => {
    let scene = createScene("page:cascade-discard");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    scene = addSurfaceViaProposal(scene, secondSurface()).scene;
    scene = styleViaProposal(scene, "uis:home", {
      "uib:page": { fill: "#111" },
      "uib:card": { fill: "#444" },
    });
    scene = styleViaProposal(scene, "uis:settings", {
      "uib:settings-root": { fill: "#eee" },
    });

    const proposed = proposeAction(scene, {
      change_kind: "ui_surface_discard",
      target: "uis:home",
      preview: "Discard Home",
      origin: "agent:ux",
      payload: { surface_id: "uis:home" },
    });
    const next = decideProposal(proposed, {
      proposal_id: lastProposalId(proposed),
      outcome: "accepted",
      actor: "operator",
    });
    expect(next.semantic_layer.ui_surfaces.map((s) => s.surface_id)).toEqual(["uis:settings"]);
    expect(next.visual_layer.ui_boxes).toEqual({
      "uib:settings-root": { fill: "#eee" },
    });

    // Discarding the last surface removes the last style entries; ui_boxes omitted.
    const proposedLast = proposeAction(next, {
      change_kind: "ui_surface_discard",
      target: "uis:settings",
      preview: "Discard Settings",
      origin: "agent:ux",
      payload: { surface_id: "uis:settings" },
    });
    const empty = decideProposal(proposedLast, {
      proposal_id: lastProposalId(proposedLast),
      outcome: "accepted",
      actor: "operator",
    });
    expect(empty.semantic_layer.ui_surfaces).toEqual([]);
    expect("ui_boxes" in empty.visual_layer).toBe(false);
    expect(validateScene(empty).valid).toBe(true);
  });

  it("proposing a replace with a box_id already used by another surface is rejected at propose time as duplicate_id", () => {
    let scene = createScene("page:cascade-shared-box");
    scene = addSurfaceViaProposal(scene, validSurface()).scene;
    scene = addSurfaceViaProposal(scene, secondSurface()).scene;
    scene = styleViaProposal(scene, "uis:home", { "uib:page": { fill: "#111" } });
    const before = structuredClone(scene);
    // Box ids are unique across the whole scene (visual_layer.ui_boxes is a
    // scene-wide key space), so a cross-surface collision is rejected at
    // propose time: no pending proposal is created for an unappliable surface.
    const replacement: UiSurface = {
      ...validSurface(),
      boxes: [
        { box_id: "uib:page", parent: null, role: "page" },
        { box_id: "uib:settings-form", parent: "uib:page", role: "form" },
      ],
    };
    expectError(
      () =>
        proposeAction(scene, {
          change_kind: "ui_surface_replace",
          target: "uis:home",
          preview: "Replace Home reusing a settings box id",
          origin: "agent:ux",
          payload: { surface_id: "uis:home", surface: replacement },
        }),
      FathomIntegrityError,
      "duplicate_id",
      "cross-surface duplicate box_id on replace at propose time",
    );
    // The call leaves the scene, its surfaces, its style and its proposals
    // untouched (pending never created; the decision-time integrity check stays
    // the backstop when a pending proposal conflicts with a later scene change).
    expect(scene).toEqual(before);
    expect(scene.semantic_layer.ui_surfaces).toEqual(before.semantic_layer.ui_surfaces);
    expect(scene.visual_layer.ui_boxes).toEqual({ "uib:page": { fill: "#111" } });
    expect(scene.semantic_layer.agent_actions).toEqual(before.semantic_layer.agent_actions);
  });
});

// ---------------------------------------------------------------------------
// 6. MCP boundary: zod payload mirror, _scene_propose/_scene_validate, frozen surface
// ---------------------------------------------------------------------------

describe("MCP boundary: ui skeleton proposals, validation and frozen surface", () => {
  let scenesDir: string;
  let server: McpServer;
  let client: Client;

  beforeAll(() => {
    scenesDir = mkdtempSync(join(tmpdir(), "fathom-ui-mcp-"));
  });

  afterAll(() => {
    rmSync(scenesDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    server = createFathomMcpServer({ scenesDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "fathom-ui-mcp", version: "0.0.0" });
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

  it("the frozen MCP surface is still 41 tools with unchanged input property sets", async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(41);
    const propose = tools.find((t) => t.name === "_scene_propose");
    expect(propose).toBeDefined();
    expect(Object.keys(propose?.inputSchema.properties ?? {}).sort()).toEqual(
      [
        "space_id",
        "change_kind",
        "target",
        "preview",
        "origin",
        "payload",
        "batch_id",
        "variants",
        "source_comment_id",
      ].sort(),
    );
    const validate = tools.find((t) => t.name === "_scene_validate");
    expect(Object.keys(validate?.inputSchema.properties ?? {})).toEqual(["scene"]);
  });

  it("_scene_propose accepts the four new change kinds and pending never mutates the stored scene", async () => {
    saveScene(scenesDir, createScene("page:mcp-ui"));

    const addResult = await call("_scene_propose", {
      space_id: "page:mcp-ui",
      change_kind: "ui_surface_add",
      target: "uis:home",
      preview: "Add Home",
      origin: "agent:ux",
      payload: { surface: validSurface() },
    });
    expect(addResult.isError).toBeFalsy();
    const addBody = JSON.parse(textOf(addResult)) as { proposal_id: string; state: string; change_kind: string };
    expect(addBody.state).toBe("pending");
    expect(addBody.change_kind).toBe("ui_surface_add");

    const sceneAfterPending = JSON.parse(
      textOf(await call("_scene_get", { space_id: "page:mcp-ui" })),
    ) as Scene;
    expect(sceneAfterPending.semantic_layer.ui_surfaces).toEqual([]);

    // Decide accepted; the surface lands with a proposal provenance trace.
    const decideResult = await call("_proposal_decide", {
      space_id: "page:mcp-ui",
      proposal_id: addBody.proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decideResult.isError).toBeFalsy();
    const decideBody = JSON.parse(textOf(decideResult)) as Record<string, unknown>;
    expect(decideBody.state).toBe("accepted");
    expect(decideBody.command_id).toBeUndefined();

    // The other three kinds are accepted by _scene_propose on the now-populated scene.
    for (const args of [
      {
        change_kind: "ui_style_set",
        target: "uis:home",
        payload: { surface_id: "uis:home", style: { "uib:page": { fill: "#fff" } } },
      },
      {
        change_kind: "ui_surface_replace",
        target: "uis:home",
        payload: { surface_id: "uis:home", surface: validSurface() },
      },
      {
        change_kind: "ui_surface_discard",
        target: "uis:home",
        payload: { surface_id: "uis:home" },
      },
    ]) {
      const result = await call("_scene_propose", {
        space_id: "page:mcp-ui",
        preview: `Propose ${args.change_kind}`,
        origin: "agent:ux",
        ...args,
      });
      expect(result.isError, `${args.change_kind} must be accepted by _scene_propose`).toBeFalsy();
      const body = JSON.parse(textOf(result)) as { state: string; change_kind: string };
      expect(body.state).toBe("pending");
      expect(body.change_kind).toBe(args.change_kind);
    }
  });

  it("malformed UI payloads are rejected at the boundary/domain as invalid_payload, never -32602", async () => {
    saveScene(scenesDir, createScene("page:mcp-ui-bad"));
    const badShapes: Array<{ change_kind: string; target: string; payload: Record<string, unknown> }> = [
      {
        change_kind: "ui_surface_add",
        target: "uis:home",
        payload: { surface: { surface_id: "uis:home" } },
      },
      {
        change_kind: "ui_surface_replace",
        target: "uis:home",
        payload: { surface_id: "uis:home", surface: { surface_id: "uis:home", title: "", boxes: [] } },
      },
      {
        change_kind: "ui_surface_discard",
        target: "uis:home",
        payload: { surface_id: "not-a-surface-id" },
      },
      {
        change_kind: "ui_style_set",
        target: "uis:home",
        payload: { surface_id: "uis:home", style: { "uib:x": "scalar" } },
      },
    ];
    for (const args of badShapes) {
      const result = await call("_scene_propose", {
        space_id: "page:mcp-ui-bad",
        preview: "malformed",
        origin: "agent:ux",
        ...args,
      });
      expect(result.isError, `${args.change_kind} malformed payload must fail`).toBe(true);
      const text = textOf(result);
      expect(text).toContain("invalid_payload:");
      expect(text).not.toContain("-32602");
    }
    const stored = JSON.parse(
      textOf(await call("_scene_get", { space_id: "page:mcp-ui-bad" })),
    ) as Scene;
    expect(stored.semantic_layer.agent_actions).toEqual([]);
  });

  it("a ui_surface_add payload with an extra field inside provenance is invalid_payload, never -32602 and never silently accepted", async () => {
    saveScene(scenesDir, createScene("page:mcp-ui-strict-provenance"));
    const surfaceWithExtraProvenance = {
      ...validSurface(),
      provenance: { kind: "agent", origin: "agent:ux", trusted: true },
    };
    const result = await call("_scene_propose", {
      space_id: "page:mcp-ui-strict-provenance",
      change_kind: "ui_surface_add",
      target: "uis:home",
      preview: "extra provenance field",
      origin: "agent:ux",
      payload: { surface: surfaceWithExtraProvenance },
    });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("invalid_payload:");
    expect(text).not.toContain("-32602");
    const stored = JSON.parse(
      textOf(await call("_scene_get", { space_id: "page:mcp-ui-strict-provenance" })),
    ) as Scene;
    expect(stored.semantic_layer.ui_surfaces).toEqual([]);
    expect(stored.semantic_layer.agent_actions).toEqual([]);
  });

  it("_scene_validate validates 0.7.0 scenes with surfaces and rejects 0.6.0 shapes", async () => {
    const scene = sceneWithSurfaces("page:mcp-validate");
    const validResult = await call("_scene_validate", { scene });
    expect(JSON.parse(textOf(validResult))).toEqual({ valid: true, errors: [] });

    const { ui_surfaces: _ui, ...legacySemantic } = scene.semantic_layer;
    const legacy = {
      ...scene,
      schema_version: "0.6.0",
      semantic_layer: legacySemantic,
    };
    const invalidResult = await call("_scene_validate", { scene: legacy });
    const parsed = JSON.parse(textOf(invalidResult)) as { valid: boolean; errors: Array<{ path: string }> };
    expect(parsed.valid).toBe(false);
    expect(parsed.errors.some((e) => e.path === "/schema_version")).toBe(true);
  });
});
