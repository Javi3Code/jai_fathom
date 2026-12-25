/**
 * Contract tests for the additive element content read (`getElementContent`,
 * core/src/elements.ts) — the context dimension of the «mejorar
 * absolutamente todos» program: an agent holding an element id (`el:<uuid>`
 * or `el:<slug>`) must be able to fetch that element's content WITHOUT a
 * whole-scene `_scene_get` dump (token-expensive).
 *
 * The frozen 41-tool MCP surface is untouched: this is a library-level
 * additive read (exported from the public API), consumed by the discovery
 * server's `fathom_element` tool (tested in mcp/discovery-server.test.ts).
 *
 * Discipline covered:
 * - a found element returns its content (label, type, category and the
 *   content/body fields the element carries — nodes carry their key, comments
 *   carry anchor + body);
 * - an explicit `el:<slug>` id (the bulk path) resolves like `el:<uuid>`;
 * - a missing space throws the typed `scene_not_found` (the store
 *   convention — getScene);
 * - a missing element throws the typed `unknown_element` (the integrity
 *   convention — scene.ts);
 * - an invalid element id grammar throws the typed `invalid_input`, and the
 *   grammar check runs BEFORE any filesystem access (an invalid id on a
 *   missing space errors `invalid_input`, never `scene_not_found` — the
 *   v022 grammar-before-FS convention);
 * - the returned content is a copy: mutating it never touches the stored
 *   scene.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomStoreError,
  FathomValidationError,
  addElement,
  buildSceneBulk,
  createScene,
  getElementContent,
  saveScene,
  type Scene,
} from "../../src/index.js";

const HUMAN = { kind: "human", origin: "operator" } as const;
const SPACE = "page:v028-element-content";
const SLUG_SPACE = "page:v028-slug";

let scenesDir: string;
let scene: Scene;
let nodeId: string;
let commentId: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v028-element-content-"));

  scene = createScene(SPACE);
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "Idea inicial",
    provenance: HUMAN,
    key: "A1",
  });
  nodeId = scene.semantic_layer.nodes[0].id;
  scene = addElement(scene, "comments", {
    semantic_type: "note",
    title: "Nota de contexto",
    provenance: HUMAN,
    anchor: nodeId,
    body: "El cuerpo de la nota.",
  });
  commentId = scene.semantic_layer.comments[0].id;
  saveScene(scenesDir, scene);

  // A second scene with an EXPLICIT `el:<slug>` element id (the bulk path —
  // the public addElement only generates `el:<uuid>` ids).
  const bulkScene = buildSceneBulk({
    space_id: SLUG_SPACE,
    elements: [
      {
        id: "el:mi-nodo",
        category: "nodes",
        semantic_type: "concept",
        title: "Nodo con slug",
        provenance: HUMAN,
        key: "B1",
      },
    ],
  });
  saveScene(scenesDir, bulkScene);
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

describe("getElementContent — found elements", () => {
  it("returns the content of a found node (id, category, type, title, key)", () => {
    const content = getElementContent(scenesDir, SPACE, nodeId);
    expect(content.id).toBe(nodeId);
    expect(content.category).toBe("nodes");
    expect(content.semantic_type).toBe("concept");
    expect(content.title).toBe("Idea inicial");
    expect(content.key).toBe("A1");
  });

  it("returns the content of a found comment (anchor + body — the content/body fields)", () => {
    const content = getElementContent(scenesDir, SPACE, commentId);
    expect(content.id).toBe(commentId);
    expect(content.category).toBe("comments");
    expect(content.title).toBe("Nota de contexto");
    expect(content.anchor).toBe(nodeId);
    expect(content.body).toBe("El cuerpo de la nota.");
  });

  it("resolves an explicit el:<slug> id like an el:<uuid> id (the bulk path)", () => {
    const content = getElementContent(scenesDir, SLUG_SPACE, "el:mi-nodo");
    expect(content.id).toBe("el:mi-nodo");
    expect(content.category).toBe("nodes");
    expect(content.title).toBe("Nodo con slug");
    expect(content.key).toBe("B1");
  });

  it("returns a copy: mutating the returned content never touches the stored scene", () => {
    const content = getElementContent(scenesDir, SPACE, nodeId);
    content.title = "mutado";
    const again = getElementContent(scenesDir, SPACE, nodeId);
    expect(again.title).toBe("Idea inicial");
  });
});

describe("getElementContent — typed errors", () => {
  it("a missing space throws the typed scene_not_found (the store convention)", () => {
    try {
      getElementContent(scenesDir, "page:no-such-space", nodeId);
      expect.unreachable("expected a typed error");
    } catch (error) {
      expect(error).toBeInstanceOf(FathomStoreError);
      expect((error as FathomStoreError).code).toBe("scene_not_found");
    }
  });

  it("a missing element throws the typed unknown_element (the integrity convention)", () => {
    try {
      getElementContent(scenesDir, SPACE, "el:no-such-element");
      expect.unreachable("expected a typed error");
    } catch (error) {
      expect(error).toBeInstanceOf(FathomIntegrityError);
      expect((error as FathomIntegrityError).code).toBe("unknown_element");
    }
  });

  it("an invalid element id grammar throws the typed invalid_input", () => {
    const badIds = [
      "",
      "el:",
      "el:Bad",
      "el:-lead",
      "el:UPPER",
      "node:abc",
      "A1",
      "el:a b",
      "el:mi-nodo/",
    ];
    for (const badId of badIds) {
      try {
        getElementContent(scenesDir, SPACE, badId);
        expect.unreachable(`expected a typed error for '${badId}'`);
      } catch (error) {
        expect(error, `bad id '${badId}'`).toBeInstanceOf(FathomValidationError);
        expect((error as FathomValidationError).code, `bad id '${badId}'`).toBe("invalid_input");
      }
    }
  });

  it("the grammar check runs before the filesystem: an invalid id on a missing space errors invalid_input, never scene_not_found", () => {
    try {
      getElementContent(scenesDir, "page:no-such-space", "el:Bad");
      expect.unreachable("expected a typed error");
    } catch (error) {
      expect(error).toBeInstanceOf(FathomValidationError);
      expect((error as FathomValidationError).code).toBe("invalid_input");
    }
  });
});