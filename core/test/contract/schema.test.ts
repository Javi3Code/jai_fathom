/**
 * T2 contract: scene schema validation v0.7 (core/schema/scene.schema.json via
 * `validateScene`; frozen in odd/tasks/fathom-core-v0.3.md «Contrato 0.3.0
 * congelado», ADR 0002 two layers / seven categories).
 *
 * v0.8 T2 (odd/tasks/fathom-core-v0.8.md): the typed relation layer bumped
 * the scene contract to 0.4.0. v0.9 T1 (odd/tasks/fathom-core-v0.9.md)
 * bumped it to 0.5.0 (the additive optional `provenance_trace` production
 * anchor), v0.9 T3 bumped it to 0.6.0 (the additive optional
 * `crystallization` record on typed relations), and ADR 0016 /
 * odd/tasks/fathom-ui-skeleton.md S5 bumps it to 0.7.0 (the governed
 * `semantic_layer.ui_surfaces[]` collection and the optional opaque
 * `visual_layer.ui_boxes` map); `schema_version` is the const "0.7.0" and
 * stored 0.1.0–0.6.0 scenes are lifted by `upgradeScene` on read (pinned in
 * v02-upgrade.test.ts, v08-relations.test.ts, v09-provenance.test.ts,
 * v09-crystallization.test.ts and v037-ui-skeleton.test.ts), so
 * `validateScene` itself rejects them like any other non-0.7.0 version. The
 * semantic layer carries the `relations` collection (required since 0.4.0;
 * the lift adds it empty to pre-0.4.0 scenes) and the `ui_surfaces`
 * collection (required since 0.7.0; the lift adds it empty to pre-0.7.0
 * scenes).
 *
 * The schema enforces what JSON Schema can express (required fields, enums,
 * id/key/space patterns, additionalProperties: false). Existence and acyclicity
 * of references are enforced in code by the builders (the schema's own
 * description says so); those rejections are pinned in integrity.test.ts.
 */
import { describe, expect, it } from "vitest";

import {
  FathomIntegrityError,
  FathomValidationError,
  SCHEMA_VERSION,
  addElement,
  createScene,
  decideProposal,
  proposeAction,
  setVisual,
  validateScene,
} from "../../src/index.js";
import type { Scene } from "../../src/index.js";
import { HUMAN, addNode, makeScene } from "./helpers.js";

/** A fully valid scene used as the base for structural mutations. */
function validScene(): Scene {
  let scene = makeScene("page:schema");
  scene = addNode(scene, "A1", "node one");
  return scene;
}

describe("schema validation: the happy path", () => {
  it("SCHEMA_VERSION is frozen at 0.7.0 and a built scene validates with no errors", () => {
    expect(SCHEMA_VERSION).toBe("0.7.0");
    const scene = validScene();
    expect(scene.schema_version).toBe("0.7.0");
    const result = validateScene(scene);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it("accepts both space kinds (page: primary, xspace: exploration)", () => {
    expect(validateScene(makeScene("page:my-canvas")).valid).toBe(true);
    expect(validateScene(makeScene("xspace:dev-a1-a2")).valid).toBe(true);
  });
});

describe("schema validation: rejections with instance paths", () => {
  it("accepts schema_version 0.7.0 and rejects every other version (0.1.0 to 0.6.0 included; upgradeScene lifts them, not validateScene)", () => {
    const scene = validScene();
    // 0.7.0 is the frozen const: a built scene carries it and validates.
    expect(validateScene({ ...scene, schema_version: "0.7.0" }).valid).toBe(true);
    // Every other version — including the stored-but-legacy 0.1.0–0.6.0 —
    // is rejected at the schema layer with a path pointing at
    // /schema_version. Legacy scenes stay readable only through upgradeScene
    // (v02-upgrade.test.ts, v08-relations.test.ts, v09-provenance.test.ts,
    // v09-crystallization.test.ts, v037-ui-skeleton.test.ts).
    for (const bad of ["0.1.0", "0.2.0", "0.3.0", "0.4.0", "0.5.0", "0.6.0", "1.0.0", "0.1", "nonsense", ""]) {
      const r = validateScene({ ...scene, schema_version: bad });
      expect(r.valid, `version '${bad}' must be rejected`).toBe(false);
      expect(r.errors.some((e) => e.path === "/schema_version")).toBe(true);
    }
  });

  it("rejects unknown fields on an element (additionalProperties: false)", () => {
    const scene = validScene();
    const mutated = structuredClone(scene);
    (mutated.semantic_layer.nodes[0] as Record<string, unknown>).color = "red";
    const result = validateScene(mutated);
    expect(result.valid).toBe(false);
    // Ajv pins the offending object by instance path; the message does not
    // name the property, so the path is the contract-level assertion.
    expect(result.errors.some((e) => e.path === "/semantic_layer/nodes/0")).toBe(true);
  });

  it("rejects unknown fields at the scene root (additionalProperties: false)", () => {
    const scene = validScene();
    const mutated = { ...scene, extra_field: true } as unknown as Scene;
    const result = validateScene(mutated);
    expect(result.valid).toBe(false);
    // Ajv reports the root instance as the empty path; validateScene maps it to "/".
    expect(result.errors.some((e) => e.path === "/")).toBe(true);
  });

  it("rejects an unknown collection on the semantic layer (additionalProperties: false)", () => {
    const scene = validScene();
    const mutated = structuredClone(scene);
    (mutated.semantic_layer as Record<string, unknown>).widgets = [];
    const result = validateScene(mutated);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path === "/semantic_layer")).toBe(true);
  });

  it("rejects missing required fields (scene root, node key, node title)", () => {
    const scene = validScene();

    // Missing semantic_layer entirely.
    const noLayer = { ...scene } as unknown as Partial<Scene>;
    delete (noLayer as Record<string, unknown>).semantic_layer;
    const r1 = validateScene(noLayer);
    expect(r1.valid).toBe(false);
    expect(r1.errors.some((e) => e.path === "/" && /semantic_layer/.test(e.message))).toBe(true);

    // Node without its required key (nodes require keys).
    const nodeNoKey = structuredClone(scene);
    delete (nodeNoKey.semantic_layer.nodes[0] as Record<string, unknown>).key;
    const r2 = validateScene(nodeNoKey);
    expect(r2.valid).toBe(false);
    expect(r2.errors.some((e) => e.path === "/semantic_layer/nodes/0" && /key/.test(e.message))).toBe(true);

    // Node without a title.
    const nodeNoTitle = structuredClone(scene);
    delete (nodeNoTitle.semantic_layer.nodes[0] as Record<string, unknown>).title;
    const r3 = validateScene(nodeNoTitle);
    expect(r3.valid).toBe(false);
    expect(r3.errors.some((e) => e.path === "/semantic_layer/nodes/0" && /title/.test(e.message))).toBe(true);
  });

  it("rejects malformed keys and malformed ids by pattern", () => {
    const scene = validScene();
    for (const badKey of ["a1", "A12345", "1A", "A", "A1_2", "ABC1"]) {
      const mutated = structuredClone(scene);
      mutated.semantic_layer.nodes[0].key = badKey;
      const result = validateScene(mutated);
      expect(result.valid, `key '${badKey}' must be rejected`).toBe(false);
      expect(result.errors.some((e) => e.path === "/semantic_layer/nodes/0/key")).toBe(true);
    }
    for (const badId of ["bad-id", "el:", "EL:ok", "el:UPPER"]) {
      const mutated = structuredClone(scene);
      mutated.semantic_layer.nodes[0].id = badId;
      const result = validateScene(mutated);
      expect(result.valid, `id '${badId}' must be rejected`).toBe(false);
      expect(result.errors.some((e) => e.path === "/semantic_layer/nodes/0/id")).toBe(true);
    }
    // Well-formed keys and ids of 1-2 letters + 1-4 digits pass the pattern.
    for (const goodKey of ["A1", "H12", "P9999", "AB12"]) {
      const mutated = structuredClone(scene);
      mutated.semantic_layer.nodes[0].key = goodKey;
      expect(validateScene(mutated).valid, `key '${goodKey}' must pass`).toBe(true);
    }
  });

  it("rejects an invalid space_id at the schema and at creation", () => {
    const scene = validScene();
    for (const bad of ["nope", "space:foo", "Page:Upper", "page:", "xspace:UPPER", ""]) {
      const result = validateScene({ ...scene, space_id: bad });
      expect(result.valid, `space_id '${bad}' must be rejected`).toBe(false);
      expect(result.errors.some((e) => e.path === "/space_id")).toBe(true);
    }
    // createScene enforces the same pattern before anything else exists.
    expect(() => createScene("nope")).toThrow(FathomValidationError);
    expect(() => createScene("Page:Upper")).toThrow(FathomValidationError);
  });

  it("rejects unknown category values and malformed visual elements", () => {
    const scene = validScene();
    // Unknown category const on a node.
    const badCategory = structuredClone(scene);
    (badCategory.semantic_layer.nodes[0] as Record<string, unknown>).category = "widgets";
    const r1 = validateScene(badCategory);
    expect(r1.valid).toBe(false);
    expect(r1.errors.some((e) => e.path === "/semantic_layer/nodes/0/category")).toBe(true);

    // Unknown visual shape (enum).
    const badShape = structuredClone(scene);
    const id = badShape.semantic_layer.nodes[0].id;
    badShape.visual_layer.elements[id] = {
      shape: "hexagon" as never,
      x: 0,
      y: 0,
      w: 1,
      h: 1,
    };
    const r2 = validateScene(badShape);
    expect(r2.valid).toBe(false);
    expect(r2.errors.some((e) => e.path === `/visual_layer/elements/${id}/shape`)).toBe(true);

    // Non-integer z and negative w/h.
    const badGeom = structuredClone(scene);
    badGeom.visual_layer.elements[id] = { shape: "rectangle", x: 0, y: 0, w: -1, h: 1, z: 1.5 };
    const r3 = validateScene(badGeom);
    expect(r3.valid).toBe(false);
    expect(r3.errors.some((e) => e.path === `/visual_layer/elements/${id}/w`)).toBe(true);
    expect(r3.errors.some((e) => e.path === `/visual_layer/elements/${id}/z`)).toBe(true);
  });
});

describe("schema validation: existence is enforced in code, not by the schema", () => {
  // The schema's own description: "Referential integrity that JSON Schema can
  // express (required fields, enums, id patterns) is enforced here; existence
  // and acyclicity of references are enforced in code." These tests pin WHERE
  // each rejection happens, through the public interface.

  it("a hand-built scene with dangling edge endpoints is structurally valid (schema layer)", () => {
    const scene = validScene();
    const dangling = structuredClone(scene);
    dangling.semantic_layer.edges.push({
      id: "el:dangling-edge",
      category: "edges",
      semantic_type: "dependency",
      title: "points nowhere",
      provenance: HUMAN,
      created_at: new Date().toISOString(),
      source: scene.semantic_layer.nodes[0].id,
      target: "el:does-not-exist",
    });
    // Structural validation passes: the schema cannot express existence.
    expect(validateScene(dangling).valid).toBe(true);
    // But the public builder refuses to ever produce such a scene.
    expect(() =>
      addElement(scene, "edges", {
        semantic_type: "dependency",
        title: "dangling",
        provenance: HUMAN,
        source: scene.semantic_layer.nodes[0].id,
        target: "el:does-not-exist",
      }),
    ).toThrow(FathomIntegrityError);
  });

  it("a visual element cannot reference an unknown semantic element", () => {
    const scene = validScene();
    expect(() =>
      setVisual(scene, "el:does-not-exist", { shape: "text", x: 0, y: 0, w: 1, h: 1 }),
    ).toThrow(FathomIntegrityError);
  });

  it("agent_actions cannot be added through addElement (ADR 0005: proposeAction only)", () => {
    const scene = validScene();
    expect(() =>
      addElement(scene, "agent_actions", {
        semantic_type: "proposal",
        title: "sneaky",
        provenance: HUMAN,
      }),
    ).toThrow(FathomValidationError);
  });
});

describe("decision_record.rejected_variants (lluvia delivery Gap 2: additive optional field within the scene schema)", () => {
  /**
   * A decided candidate-set scene built through the public API: accepted with
   * v2 selected, so the decision record carries rejected_variants [v1].
   */
  function decidedVariantScene(spaceId: string): Scene {
    let scene = makeScene(spaceId);
    scene = addNode(scene, "A1", "node one");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "A2",
      preview: "create with candidates",
      origin: "agent:flow",
      variants: [
        {
          variant_id: "v1",
          label: "first candidate",
          payload: {
            category: "nodes",
            input: { semantic_type: "concept", title: "candidate one", provenance: HUMAN, key: "A2" },
          },
        },
        {
          variant_id: "v2",
          label: "second candidate",
          payload: {
            category: "nodes",
            input: { semantic_type: "concept", title: "candidate two", provenance: HUMAN, key: "A2" },
          },
        },
      ],
    });
    return decideProposal(scene, {
      proposal_id: scene.semantic_layer.agent_actions[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v2",
    });
  }

  it("accepts a decision record carrying rejected_variants as ids+labels", () => {
    const scene = decidedVariantScene("page:rejected-variants-schema");
    expect(validateScene(scene).valid).toBe(true);
    expect(scene.semantic_layer.agent_actions[0].decision?.rejected_variants).toEqual([
      { variant_id: "v1", label: "first candidate" },
    ]);
  });

  it("rejects malformed rejected_variants shapes (additionalProperties: false, required ids+labels)", () => {
    const scene = decidedVariantScene("page:rejected-variants-schema-bad");
    const cases: unknown[] = [
      // entry missing label
      [{ variant_id: "v1" }],
      // entry carrying a payload (extra field)
      [{ variant_id: "v1", label: "one", payload: { category: "nodes", input: {} } }],
      // empty variant_id
      [{ variant_id: "", label: "one" }],
      // empty label
      [{ variant_id: "v1", label: "" }],
      // non-array
      { variant_id: "v1" },
      // entry that is not an object
      ["v1"],
    ];
    for (const bad of cases) {
      const mutated = structuredClone(scene);
      (mutated.semantic_layer.agent_actions[0].decision as Record<string, unknown>).rejected_variants = bad;
      const result = validateScene(mutated);
      expect(result.valid, `shape ${JSON.stringify(bad)} must be rejected`).toBe(false);
      expect(
        result.errors.some((e) =>
          e.path.startsWith("/semantic_layer/agent_actions/0/decision/rejected_variants"),
        ),
      ).toBe(true);
    }
  });
});