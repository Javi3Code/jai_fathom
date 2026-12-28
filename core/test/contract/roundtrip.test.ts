/**
 * T2 contract: round-trip of the JSON scene contract (NFR-5, docs/ai/brd.md §8;
 * ADR 0002 «round-trip agente↔humano»; odd/tasks/fathom-core-oneshot.md S2/S4/S7).
 *
 * The round-trip IS the shape of the engine API:
 *   agent writes -> human sees and edits -> agent reads back.
 *
 * Every assertion goes through the public API (builders, store, key resolution).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  addElement,
  decideProposal,
  getScene,
  proposeAction,
  removeElement,
  resolveKey,
  saveScene,
  sceneFilePath,
  setVisual,
  updateElement,
  updateScene,
  validateScene,
  SEMANTIC_CATEGORIES,
  type Scene,
  type UiSurface,
} from "../../src/index.js";
import { AGENT, HUMAN, addNode, makeScene } from "./helpers.js";

/** Resolve the proposal appended by the latest proposeAction (never a positional index). */
function lastProposalId(scene: Scene): string {
  const actions = scene.semantic_layer.agent_actions;
  return actions[actions.length - 1].proposal_id;
}

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-roundtrip-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

describe("NFR-5 round-trip (brd.md §8, ADR 0002)", () => {
  it("agent writes a full seven-category scene -> human edits via updateScene -> agent reads back intact", async () => {
    // ------------------------------------------------------------------
    // Phase 1 — the agent writes: all seven semantic categories, keyed
    // nodes, visuals, and one pending proposal (agent_actions only exist
    // through proposeAction, ADR 0005).
    // ------------------------------------------------------------------
    let scene = makeScene("page:roundtrip");
    scene = addNode(scene, "A1", "Captura de contexto");
    scene = addNode(scene, "A2", "Analisis del agente");
    scene = addNode(scene, "H1", "Validacion humana");
    const a1 = scene.semantic_layer.nodes[0].id;
    const a2 = scene.semantic_layer.nodes[1].id;
    const h1 = scene.semantic_layer.nodes[2].id;

    scene = addElement(scene, "edges", {
      semantic_type: "sequence",
      title: "A1 then A2",
      provenance: HUMAN,
      source: a1,
      target: a2,
    });
    scene = addElement(scene, "containers", {
      semantic_type: "group",
      title: "Core flow",
      provenance: HUMAN,
      contains: [a1],
    });
    scene = addElement(scene, "documents", {
      semantic_type: "spec",
      title: "Contract spec",
      provenance: HUMAN,
    });
    scene = addElement(scene, "media", {
      semantic_type: "diagram",
      title: "Flow diagram",
      provenance: HUMAN,
    });
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "Why A1 first?",
      provenance: HUMAN,
      anchor: a1,
      body: "Because capture precedes analysis",
    });
    scene = setVisual(scene, a1, { shape: "sticky", x: 0, y: 0, w: 100, h: 50 });
    scene = setVisual(scene, a2, { shape: "rectangle", x: 200, y: 0, w: 100, h: 50 });
    scene = setVisual(scene, h1, { shape: "diamond", x: 400, y: 0, w: 80, h: 80 });
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "A3",
      preview: "Add A3 'Informe final' after H1",
      origin: "agent:architect",
      payload: {
        category: "nodes",
        input: { semantic_type: "task", title: "Informe final", provenance: AGENT, key: "A3" },
      },
    });
    const proposalId = lastProposalId(scene);

    // All seven categories are present and the scene validates before saving.
    expect(scene.semantic_layer.nodes).toHaveLength(3);
    expect(scene.semantic_layer.edges).toHaveLength(1);
    expect(scene.semantic_layer.containers).toHaveLength(1);
    expect(scene.semantic_layer.documents).toHaveLength(1);
    expect(scene.semantic_layer.media).toHaveLength(1);
    expect(scene.semantic_layer.comments).toHaveLength(1);
    expect(scene.semantic_layer.agent_actions).toHaveLength(1);
    expect(SEMANTIC_CATEGORIES).toHaveLength(7);
    expect(validateScene(scene).valid).toBe(true);

    const semanticBefore = structuredClone(scene.semantic_layer);
    const keysBefore = scene.semantic_layer.nodes.map((n) => n.key);
    saveScene(scenesDir, scene);

    // ------------------------------------------------------------------
    // Phase 2 — the human sees and edits through updateScene: move a
    // visual element, retitle a node, add a comment, add an edge.
    // ------------------------------------------------------------------
    const updated = await updateScene(scenesDir, "page:roundtrip", (current) => {
      let next = setVisual(current, a1, { shape: "sticky", x: 30, y: 40, w: 100, h: 50 }); // moved
      next = updateElement(next, a2, { title: "Analisis del agente v2" }); // retitled
      next = addElement(next, "comments", {
        semantic_type: "note",
        title: "Human note",
        provenance: HUMAN,
        anchor: a2,
        body: "Clarify the inputs here",
      });
      next = addElement(next, "edges", {
        semantic_type: "sequence",
        title: "A2 then H1",
        provenance: HUMAN,
        source: a2,
        target: h1,
      });
      return next;
    });

    // ------------------------------------------------------------------
    // Phase 3 — the agent reads back with getScene.
    // ------------------------------------------------------------------
    const read = getScene(scenesDir, "page:roundtrip");
    expect(read).toEqual(updated);
    expect(validateScene(read).valid).toBe(true);

    // Semantic layer preserved: every element the agent wrote is still there
    // with the same id, and the human edits are additive.
    const readNodes = read.semantic_layer.nodes;
    expect(readNodes.map((n) => n.id).sort()).toEqual([a1, a2, h1].sort());
    expect(readNodes.find((n) => n.id === a1)!.title).toBe("Captura de contexto");
    expect(readNodes.find((n) => n.id === a2)!.title).toBe("Analisis del agente v2");
    expect(readNodes.find((n) => n.id === h1)!.title).toBe("Validacion humana");
    expect(read.semantic_layer.edges).toHaveLength(2); // original + human-added
    expect(read.semantic_layer.containers).toEqual(semanticBefore.containers);
    expect(read.semantic_layer.documents).toEqual(semanticBefore.documents);
    expect(read.semantic_layer.media).toEqual(semanticBefore.media);
    expect(read.semantic_layer.comments).toHaveLength(2); // agent's + human's
    expect(read.semantic_layer.comments[1].anchor).toBe(a2);
    expect(read.semantic_layer.comments[1].body).toBe("Clarify the inputs here");

    // Keys unchanged (INV-01): same keys, same owners, still living.
    expect(readNodes.map((n) => n.key)).toEqual(keysBefore);
    for (const [key, id] of [
      ["A1", a1],
      ["A2", a2],
      ["H1", h1],
    ] as const) {
      const resolution = resolveKey(read, key.toLowerCase());
      expect(resolution.found).toBe(true);
      expect(resolution.retired).toBe(false);
      expect(resolution.element_id).toBe(id);
    }

    // Visual edits present; untouched visuals survive the round-trip.
    expect(read.visual_layer.elements[a1]).toMatchObject({ shape: "sticky", x: 30, y: 40 });
    expect(read.visual_layer.elements[a2]).toMatchObject({ shape: "rectangle", x: 200, y: 0 });
    expect(read.visual_layer.elements[h1]).toMatchObject({ shape: "diamond", x: 400, y: 0 });

    // The pending proposal is untouched by human content edits (INV-12):
    // still pending, no decision, and the proposed A3 was NOT silently created.
    const proposal = read.semantic_layer.agent_actions.find(
      (action) => action.proposal_id === proposalId,
    );
    expect(proposal?.state).toBe("pending");
    expect(proposal?.decision).toBeUndefined();
    expect(readNodes.some((n) => n.key === "A3")).toBe(false);
    expect(validateScene(read).valid).toBe(true);

    // The human decision still applies cleanly on top of the round-tripped scene.
    const decided = decideProposal(read, {
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
      rationale: "keep it",
    });
    expect(decided.semantic_layer.nodes).toHaveLength(4);
    expect(resolveKey(decided, "a3").element_id).toBe(
      decided.semantic_layer.nodes.find((n) => n.key === "A3")!.id,
    );
    expect(
      decided.semantic_layer.agent_actions.find((action) => action.proposal_id === proposalId)?.state,
    ).toBe("accepted");

    // Rejected-input discipline at the store level: a mutate that would break
    // referential integrity (a1 is contained by a container and anchored by a
    // comment) throws and leaves the stored bytes untouched (INV-13).
    const file = sceneFilePath(scenesDir, "page:roundtrip");
    const before = readFileSync(file);
    await expect(
      updateScene(scenesDir, "page:roundtrip", (s) => removeElement(s, a1)),
    ).rejects.toThrow(FathomIntegrityError);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("round-trips a UI surface through skeleton-only -> styled -> skeleton-only (0.7.0, ADR 0016)", () => {
    const surface: UiSurface = {
      surface_id: "uis:home",
      title: "Home",
      boxes: [
        { box_id: "uib:page", parent: null, role: "page", label: "Home" },
        { box_id: "uib:header", parent: "uib:page", role: "header" },
        { box_id: "uib:main", parent: "uib:page", role: "main" },
        { box_id: "uib:card", parent: "uib:main", role: "card", label: "Feature" },
      ],
      provenance: AGENT,
      created_at: "2026-12-28T10:00:00Z",
    };

    // Agent proposes the surface: pending never mutates, and the human accepts.
    let scene = makeScene("page:ui-roundtrip");
    const proposedAdd = proposeAction(scene, {
      change_kind: "ui_surface_add",
      target: surface.surface_id,
      preview: "Add Home skeleton",
      origin: "agent:ux",
      payload: { surface },
    });
    const addId = lastProposalId(proposedAdd);
    expect(proposedAdd.semantic_layer.ui_surfaces).toEqual([]);
    scene = decideProposal(proposedAdd, {
      proposal_id: addId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(scene.semantic_layer.ui_surfaces).toHaveLength(1);
    expect("ui_boxes" in scene.visual_layer).toBe(false);
    saveScene(scenesDir, scene);

    // Skeleton-only round-trip: readable and complete without style.
    const skeleton = getScene(scenesDir, "page:ui-roundtrip");
    expect(skeleton.semantic_layer.ui_surfaces).toEqual(scene.semantic_layer.ui_surfaces);
    expect("ui_boxes" in skeleton.visual_layer).toBe(false);
    expect(validateScene(skeleton).valid).toBe(true);

    // Style proposal accepted -> styled view stored in the visual layer only.
    const proposedStyle = proposeAction(skeleton, {
      change_kind: "ui_style_set",
      target: "uis:home",
      preview: "Style Home",
      origin: "agent:ux",
      payload: {
        surface_id: "uis:home",
        style: {
          "uib:page": { x: 0, y: 0, w: 1024, h: 768, fill: "#F7F7F5" },
          "uib:header": { x: 0, y: 0, w: 1024, h: 56, fill: "#FFFFFF" },
        },
      },
    });
    const styleId = lastProposalId(proposedStyle);
    const styled = decideProposal(proposedStyle, {
      proposal_id: styleId,
      outcome: "accepted",
      actor: "operator",
    });
    // The style proposal never touches the skeleton.
    expect(styled.semantic_layer.ui_surfaces).toEqual(skeleton.semantic_layer.ui_surfaces);
    saveScene(scenesDir, styled);
    const styledRead = getScene(scenesDir, "page:ui-roundtrip");
    expect(styledRead.visual_layer.ui_boxes).toEqual({
      "uib:page": { x: 0, y: 0, w: 1024, h: 768, fill: "#F7F7F5" },
      "uib:header": { x: 0, y: 0, w: 1024, h: 56, fill: "#FFFFFF" },
    });
    expect(styledRead.semantic_layer.ui_surfaces).toEqual(skeleton.semantic_layer.ui_surfaces);

    // ui_style_set with {} returns to skeleton-only while leaving the surfaces intact.
    const proposedClear = proposeAction(styledRead, {
      change_kind: "ui_style_set",
      target: "uis:home",
      preview: "Clear Home style",
      origin: "agent:ux",
      payload: { surface_id: "uis:home", style: {} },
    });
    const clearId = lastProposalId(proposedClear);
    const cleared = decideProposal(proposedClear, {
      proposal_id: clearId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(cleared.semantic_layer.ui_surfaces).toEqual(skeleton.semantic_layer.ui_surfaces);
    expect("ui_boxes" in cleared.visual_layer).toBe(false);
    saveScene(scenesDir, cleared);
    const backToSkeleton = getScene(scenesDir, "page:ui-roundtrip");
    expect(backToSkeleton.semantic_layer.ui_surfaces).toEqual(skeleton.semantic_layer.ui_surfaces);
    expect("ui_boxes" in backToSkeleton.visual_layer).toBe(false);
    expect(validateScene(backToSkeleton).valid).toBe(true);
  });
});
