/**
 * Contract: embedded prompts on scene elements (odd/tasks/fathom-probabilistic-
 * workflows.md T1, S2/S3).
 *
 * S3 (additive contract): the embedded prompt is an OPTIONAL string field on
 * scene elements. These tests pin the three S3 obligations through the public
 * API only:
 *
 *   (a) a scene WITHOUT prompt still validates and round-trips unchanged
 *       (bytes and structure) — including a stored legacy scene lifted by
 *       upgradeScene;
 *   (b) a scene WITH element prompts validates and round-trips preserving the
 *       prompt (store round-trip, upgrade pass-through and the proposal flow);
 *   (c) an invalid prompt TYPE is rejected (schema layer with the instance
 *       path, builder layer with the typed invalid_input code).
 *
 * The MCP tool surface stays frozen at 41 tools: prompts are scene data, and
 * the proposal flow carries them through the existing payloads (no new tool).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomValidationError,
  addElement,
  decideProposal,
  getScene,
  proposeAction,
  saveScene,
  sceneFilePath,
  upgradeScene,
  validateScene,
} from "../../src/index.js";
import type { AddElementInput, Scene } from "../../src/index.js";
import { AGENT, HUMAN, addNode, makeScene } from "./helpers.js";

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-embedded-prompt-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** A full-category scene WITHOUT any prompt (the S3 backward-compat baseline). */
function sceneWithoutPrompts(): Scene {
  let scene = makeScene("page:prompt-baseline");
  scene = addNode(scene, "A1", "Captura de contexto");
  scene = addNode(scene, "A2", "Analisis del agente");
  const a1 = scene.semantic_layer.nodes[0].id;
  const a2 = scene.semantic_layer.nodes[1].id;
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
  return scene;
}

describe("embedded prompt (a): scenes WITHOUT prompt stay backward-compatible", () => {
  it("a scene without prompt validates and no element carries the field", () => {
    const scene = sceneWithoutPrompts();
    expect(validateScene(scene).valid).toBe(true);
    for (const collection of [
      ...scene.semantic_layer.nodes,
      ...scene.semantic_layer.edges,
      ...scene.semantic_layer.containers,
      ...scene.semantic_layer.documents,
      ...scene.semantic_layer.media,
      ...scene.semantic_layer.comments,
    ]) {
      expect(Object.prototype.hasOwnProperty.call(collection, "prompt"), `${collection.id} must not carry prompt`).toBe(false);
    }
  });

  it("round-trips through the store byte- and structurally unchanged", () => {
    const scene = sceneWithoutPrompts();
    saveScene(scenesDir, scene);
    // Byte-level: the stored file is the scene serialized verbatim.
    const file = sceneFilePath(scenesDir, "page:prompt-baseline");
    expect(readFileSync(file, "utf8")).toBe(`${JSON.stringify(scene, null, 2)}\n`);
    // Structural: the read-back scene deep-equals the written one.
    expect(getScene(scenesDir, "page:prompt-baseline")).toEqual(scene);
  });

  it("a stored legacy scene (0.5.0, no prompt) lifts through upgradeScene without gaining the field", () => {
    const scene = sceneWithoutPrompts();
    const { ui_surfaces: _ui, ...legacySemantic } = scene.semantic_layer;
    const legacy = {
      ...structuredClone(scene),
      schema_version: "0.5.0",
      semantic_layer: legacySemantic,
    } as unknown as Scene;
    const upgraded = upgradeScene(legacy);
    expect(upgraded.schema_version).toBe("0.7.0");
    expect(upgraded).toEqual(scene);
    for (const node of upgraded.semantic_layer.nodes) {
      expect(Object.prototype.hasOwnProperty.call(node, "prompt")).toBe(false);
    }
    expect(validateScene(upgraded).valid).toBe(true);
  });
});

describe("embedded prompt (b): scenes WITH element prompts validate and round-trip", () => {
  function sceneWithPrompts(): Scene {
    let scene = makeScene("page:prompt-carry");
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "Idea",
      provenance: HUMAN,
      key: "A1",
      prompt: "Sketch three variants of the onboarding flow",
    } satisfies AddElementInput);
    scene = addNode(scene, "A2", "Analisis del agente");
    const a1 = scene.semantic_layer.nodes[0].id;
    const a2 = scene.semantic_layer.nodes[1].id;
    scene = addElement(scene, "edges", {
      semantic_type: "sequence",
      title: "A1 then A2",
      provenance: HUMAN,
      source: a1,
      target: a2,
      prompt: "Which transition fits the probabilistic workflow?",
    } satisfies AddElementInput);
    scene = addElement(scene, "containers", {
      semantic_type: "group",
      title: "Prompt bar area",
      provenance: HUMAN,
      contains: [a1],
      prompt: "Group the embedded-prompt candidates here",
    } satisfies AddElementInput);
    scene = addElement(scene, "documents", {
      semantic_type: "spec",
      title: "Prompt spec",
      provenance: HUMAN,
      prompt: "Draft the prompt contract",
    } satisfies AddElementInput);
    scene = addElement(scene, "media", {
      semantic_type: "diagram",
      title: "Prompt diagram",
      provenance: HUMAN,
      prompt: "Render the candidate-set variants",
    } satisfies AddElementInput);
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "Prompt note",
      provenance: HUMAN,
      anchor: a1,
      body: "Embedded prompt anchored here",
      prompt: "Why this anchor?",
    } satisfies AddElementInput);
    return scene;
  }

  it("addElement carries the prompt on every category and the scene validates", () => {
    const scene = sceneWithPrompts();
    expect(validateScene(scene).valid).toBe(true);
    expect(scene.semantic_layer.nodes[0].prompt).toBe("Sketch three variants of the onboarding flow");
    expect(scene.semantic_layer.edges[0].prompt).toBe("Which transition fits the probabilistic workflow?");
    expect(scene.semantic_layer.containers[0].prompt).toBe("Group the embedded-prompt candidates here");
    expect(scene.semantic_layer.documents[0].prompt).toBe("Draft the prompt contract");
    expect(scene.semantic_layer.media[0].prompt).toBe("Render the candidate-set variants");
    expect(scene.semantic_layer.comments[0].prompt).toBe("Why this anchor?");
  });

  it("the store round-trip preserves the prompts", () => {
    const scene = sceneWithPrompts();
    saveScene(scenesDir, scene);
    const read = getScene(scenesDir, "page:prompt-carry");
    expect(read).toEqual(scene);
    expect(read.semantic_layer.nodes[0].prompt).toBe("Sketch three variants of the onboarding flow");
    expect(read.semantic_layer.comments[0].prompt).toBe("Why this anchor?");
  });

  it("upgradeScene passes a 0.7.0 scene with prompts through unchanged", () => {
    const scene = sceneWithPrompts();
    const upgraded = upgradeScene(scene);
    expect(upgraded).toEqual(scene);
    expect(upgraded.semantic_layer.nodes[0].prompt).toBe("Sketch three variants of the onboarding flow");
  });

  it("the proposal flow carries a prompt through to the applied element (no new MCP tool)", () => {
    let scene = makeScene("page:prompt-proposal");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "A1",
      preview: "Add A1 with an embedded prompt",
      origin: "agent:architect",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "task",
          title: "Prompted task",
          provenance: AGENT,
          key: "A1",
          prompt: "Spin two candidate variants for this task",
        },
      },
    });
    const proposal = scene.semantic_layer.agent_actions[0];
    const decided = decideProposal(scene, {
      proposal_id: proposal.proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    const node = decided.semantic_layer.nodes.find((n) => n.key === "A1");
    expect(node).toBeDefined();
    expect(node!.prompt).toBe("Spin two candidate variants for this task");
    expect(validateScene(decided).valid).toBe(true);
  });
});

describe("embedded prompt (c): an invalid prompt type is rejected", () => {
  it("validateScene rejects a non-string prompt with the element instance path", () => {
    const base = sceneWithoutPrompts();
    for (const bad of [123, {}, null, [], true]) {
      const mutated = structuredClone(base);
      (mutated.semantic_layer.nodes[0] as Record<string, unknown>).prompt = bad;
      const result = validateScene(mutated);
      expect(result.valid, `prompt ${JSON.stringify(bad)} must be rejected`).toBe(false);
      expect(
        result.errors.some((e) => e.path === "/semantic_layer/nodes/0/prompt" && /string/.test(e.message)),
        `prompt ${JSON.stringify(bad)} must error at the node prompt with a string type message`,
      ).toBe(true);
    }
    // Same rejection on another category (edges).
    const mutatedEdge = structuredClone(base);
    (mutatedEdge.semantic_layer.edges[0] as Record<string, unknown>).prompt = 42;
    const edgeResult = validateScene(mutatedEdge);
    expect(edgeResult.valid).toBe(false);
    expect(
      edgeResult.errors.some((e) => e.path === "/semantic_layer/edges/0/prompt" && /string/.test(e.message)),
    ).toBe(true);
  });

  it("addElement rejects a non-string prompt with the typed invalid_input code", () => {
    let scene = makeScene("page:prompt-invalid");
    const badInput = {
      semantic_type: "concept",
      title: "Bad prompt",
      provenance: HUMAN,
      key: "A1",
      prompt: 123,
    } as unknown as AddElementInput;
    expect(() => addElement(scene, "nodes", badInput)).toThrow(FathomValidationError);
    try {
      addElement(scene, "nodes", badInput);
      expect.unreachable("addElement must reject a non-string prompt");
    } catch (error) {
      expect((error as FathomValidationError).code).toBe("invalid_input");
    }
  });
});