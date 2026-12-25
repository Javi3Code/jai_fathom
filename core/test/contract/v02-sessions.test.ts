/**
 * T2 contract: harness adapter sessions, agent contexts and results
 * (ADR 0011; odd/tasks/fathom-core-v0.2.md «Contrato de datos 0.2.0»).
 *
 * Pinned through the public API:
 * - addAdapter/removeAdapter: the kind/adapter_id grammar, the INV-08 gate
 *   (credential_ref is an indirect reference, never a secret value) and the
 *   INV-09 guarantee (a removed adapter never orphans past sessions: they keep
 *   their adapter_snapshot).
 * - openSession: state `requested`, adapter snapshot, scope normalization and
 *   the attached agent context; transitionSession legal/illegal transitions.
 * - buildAgentContext: the exact included/excluded sets — semantic identity,
 *   relations, containers, referenced Documents/Media and anchored comments of
 *   the scope (plus exploration lineage), and NEVER geometry/coordinates/
 *   styles/pixels/viewport/unselected elements/full history (deep-scanned),
 *   never secrets (INV-08/INV-14).
 * - recordResult/decideResult: the v0.3 state gate (a result only arrives from
 *   a `running` or `completed` session), state `returned`, human decision
 *   (input validated before state) and INV-06 — a result never mutates the
 *   design; acceptance records only, integration still goes through an
 *   accepted proposal.
 */
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomKeyError,
  FathomProposalError,
  FathomValidationError,
  REDACTION_POLICY_NO_SECRETS,
  addAdapter,
  addElement,
  buildAgentContext,
  createBoard,
  decideResult,
  getScene,
  openSession,
  recordContext,
  recordResult,
  removeAdapter,
  removeElement,
  saveBoard,
  saveScene,
  setVisual,
  transitionSession,
  updateElement,
} from "../../src/index.js";
import type {
  AgentContext,
  Board,
  DecideResultInput,
  Scene,
  SessionState,
} from "../../src/index.js";
import { AGENT_CONTEXTS_MAX, CONTEXT_COMMENT_BODY_MAX } from "../../src/sessions.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-sessions-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

function expectCode(fn: () => unknown, code: string, errorType?: new (...args: never[]) => Error): void {
  if (errorType) expect(fn).toThrow(errorType);
  else expect(fn).toThrow();
  try {
    fn();
    expect.unreachable();
  } catch (error) {
    expect((error as { code: string }).code).toBe(code);
  }
}

function boardWithAdapter(): Board {
  const board = createBoard();
  board.spaces.push({ space_id: "page:main", kind: "primary", title: "Main", status: "open" });
  return addAdapter(board, {
    adapter_id: "adp:test",
    kind: "mcp",
    endpoint: "http://127.0.0.1:9",
    capabilities: ["execute"],
    owner: "operator",
    permissions: ["read"],
  });
}

/** A rich scene: node A1 with an edge to node A2, a reference to doc D1, a
 * container holding A2 and a comment anchored to A1. */
function richScene(): Scene {
  let scene = makeScene("page:main");
  scene = addNode(scene, "A1", "selected concept");
  scene = addNode(scene, "A2", "related task");
  const a1 = nodeIdByKey(scene, "A1");
  const a2 = nodeIdByKey(scene, "A2");
  scene = addElement(scene, "documents", {
    semantic_type: "spec",
    title: "the spec",
    provenance: HUMAN,
    key: "D1",
  });
  const d1 = scene.semantic_layer.documents[0].id;
  scene = addElement(scene, "edges", {
    semantic_type: "depends-on",
    title: "A1 depends on A2",
    provenance: HUMAN,
    source: a1,
    target: a2,
    relation: "depends-on",
  });
  scene = addElement(scene, "edges", {
    semantic_type: "references",
    title: "A1 references D1",
    provenance: HUMAN,
    source: a1,
    target: d1,
  });
  scene = addElement(scene, "containers", {
    semantic_type: "area",
    title: "area one",
    provenance: HUMAN,
    contains: [a2],
  });
  scene = addElement(scene, "comments", {
    semantic_type: "note",
    title: "note on A1",
    provenance: HUMAN,
    anchor: a1,
    body: "anchored thought",
  });
  return scene;
}

/** Recursively collect every object key in a value (deep scan). */
function collectKeys(value: unknown, keys: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
    return keys;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      keys.add(key);
      collectKeys(child, keys);
    }
  }
  return keys;
}

describe("addAdapter: grammar, kinds and the INV-08 gate", () => {
  it("registers an adapter with defaults and validates every kind", () => {
    const board = createBoard();
    const next = addAdapter(board, {
      adapter_id: "adp:pi",
      kind: "mcp",
      endpoint: "http://127.0.0.1:8000",
    });
    expect(next.harness_adapters).toHaveLength(1);
    expect(next.harness_adapters[0]).toEqual({
      adapter_id: "adp:pi",
      kind: "mcp",
      endpoint: "http://127.0.0.1:8000",
      capabilities: [],
      owner: "unassigned",
      permissions: [],
    });
    // The input board was not mutated.
    expect(board.harness_adapters).toHaveLength(0);
    for (const kind of ["mcp", "acp", "a2a", "http", "cli", "sdk"] as const) {
      const withKind = addAdapter(board, { adapter_id: `adp:${kind}`, kind, endpoint: "http://x" });
      expect(withKind.harness_adapters[0].kind).toBe(kind);
    }
  });

  it("rejects malformed adapter_ids and duplicate ids", () => {
    const board = boardWithAdapter();
    for (const bad of ["adp:UPPER", "adapter:x", "adp:", "adp:_lead", "pi"]) {
      expectCode(
        () => addAdapter(board, { adapter_id: bad, kind: "mcp", endpoint: "http://x" }),
        "invalid_adapter_id",
        FathomValidationError,
      );
    }
    expectCode(
      () => addAdapter(board, { adapter_id: "adp:test", kind: "mcp", endpoint: "http://x" }),
      "duplicate_adapter",
      FathomValidationError,
    );
  });

  it("rejects unknown kinds and empty endpoints", () => {
    const board = createBoard();
    expectCode(
      () => addAdapter(board, { adapter_id: "adp:x", kind: "websocket" as never, endpoint: "http://x" }),
      "invalid_adapter_kind",
      FathomValidationError,
    );
    expectCode(
      () => addAdapter(board, { adapter_id: "adp:x", kind: "mcp", endpoint: "" }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("INV-08: credential_ref must be an indirect reference, never a secret value", () => {
    const board = createBoard();
    for (const secret of ["sk-1234567890", "AKIAIOSFODNN7EXAMPLE", "hunter2", "plain-text-token"]) {
      expectCode(
        () =>
          addAdapter(board, {
            adapter_id: "adp:x",
            kind: "mcp",
            endpoint: "http://x",
            credential_ref: secret,
          }),
        "invalid_credential_ref",
        FathomValidationError,
      );
    }
    // Indirect references pass.
    for (const ref of ["env:API_KEY", "keychain:fathom", "vault:team/key", "file:/etc/fathom/cred"]) {
      const next = addAdapter(board, {
        adapter_id: "adp:x",
        kind: "mcp",
        endpoint: "http://x",
        credential_ref: ref,
      });
      expect(next.harness_adapters[0].credential_ref).toBe(ref);
    }
  });
});

describe("removeAdapter: past sessions keep their snapshot (INV-09)", () => {
  it("removes the adapter and refuses unknown ids", () => {
    const board = boardWithAdapter();
    const next = removeAdapter(board, "adp:test");
    expect(next.harness_adapters).toHaveLength(0);
    expect(board.harness_adapters).toHaveLength(1); // input untouched
    expectCode(() => removeAdapter(board, "adp:ghost"), "unknown_adapter", FathomIntegrityError);
  });

  it("a session opened through the adapter survives its removal with the snapshot", () => {
    let board = boardWithAdapter();
    const scene = richScene();
    const opened = openSession(board, {
      adapter_id: "adp:test",
      originating_space_id: "page:main",
      scope_keys: ["A1"],
      goal: "explore A1",
      scene,
    });
    board = opened.board;
    const sessionId = opened.session.session_id;
    const snapshotBefore = structuredClone(opened.session.adapter_snapshot);

    const afterRemoval = removeAdapter(board, "adp:test");
    expect(afterRemoval.harness_adapters).toHaveLength(0);
    const session = afterRemoval.work_sessions.find((s) => s.session_id === sessionId)!;
    expect(session.harness_adapter_id).toBe("adp:test"); // still references the removed adapter
    expect(session.adapter_snapshot).toEqual(snapshotBefore); // snapshot preserved

    // Board integrity still holds and the board round-trips through the store.
    saveBoard(scenesDir, afterRemoval);
    expect(existsSync(join(scenesDir, "board.json"))).toBe(true);
  });
});

describe("openSession: requested state, snapshot and attached context", () => {
  it("opens a requested session with the adapter snapshot and a built context", () => {
    let board = boardWithAdapter();
    const scene = richScene();
    const boardBefore = structuredClone(board);
    const sceneBefore = structuredClone(scene);

    const { board: next, session } = openSession(board, {
      adapter_id: "adp:test",
      originating_space_id: "page:main",
      scope_keys: ["a1", "A1"], // normalized + deduplicated
      goal: "explore A1",
      scene,
    });

    expect(session.session_id).toMatch(/^ses:/);
    expect(session.state).toBe("requested");
    expect(session.scope_keys).toEqual(["A1"]);
    expect(session.originating_space_id).toBe("page:main");
    expect(session.goal).toBe("explore A1");
    // The adapter is snapshotted (deep-equal, distinct object).
    expect(session.adapter_snapshot).toEqual(board.harness_adapters[0]);
    expect(session.adapter_snapshot).not.toBe(board.harness_adapters[0]);
    // The agent context is built and attached, and the session points at it.
    expect(next.agent_contexts).toHaveLength(1);
    const context = next.agent_contexts[0];
    expect(context.context_id).toBe(session.context_id);
    expect(context.context_id).toMatch(/^ctx:/);
    expect(context.space_id).toBe("page:main");
    expect(context.scope_keys).toEqual(["A1"]);
    expect(context.included.map((el) => el.key)).toEqual(["A1"]);
    // Sessions and contexts never mutate the design (INV-06).
    expect(scene).toEqual(sceneBefore);
    // The input board was not mutated.
    expect(board).toEqual(boardBefore);
    expect(next.work_sessions).toHaveLength(1);
  });

  it("without a scene it attaches a skeleton context marked scene_not_provided", () => {
    const board = boardWithAdapter();
    const { board: next, session } = openSession(board, {
      adapter_id: "adp:test",
      originating_space_id: "page:main",
      scope_keys: ["A1"],
      goal: "explore",
    });
    const context = next.agent_contexts[0];
    expect(context.context_id).toBe(session.context_id);
    expect(context.included).toEqual([]);
    expect(context.excluded).toContain("scene_not_provided");
    expect(context.redaction_policy).toBe(REDACTION_POLICY_NO_SECRETS);
  });

  it("refuses malformed scope keys on the skeleton path (invalid_key), board unchanged", () => {
    // The skeleton path (no scene) must validate scope-key grammar exactly
    // like buildAgentContext does: a malformed key is a coded key error
    // (FathomKeyError / invalid_key), never an invalid_board at write time.
    const board = boardWithAdapter();
    const boardBefore = structuredClone(board);
    expectCode(
      () =>
        openSession(board, {
          adapter_id: "adp:test",
          originating_space_id: "page:main",
          scope_keys: ["not-a-key"],
          goal: "explore",
        }),
      "invalid_key",
      FathomKeyError,
    );
    expect(board).toEqual(boardBefore);
  });

  it("validates the adapter, the space, the scope and the scene/space match", () => {
    const board = boardWithAdapter();
    const scene = richScene();
    const base = { adapter_id: "adp:test", originating_space_id: "page:main", scope_keys: ["A1"], goal: "g" };
    expectCode(() => openSession(board, { ...base, adapter_id: "adp:ghost" }), "unknown_adapter", FathomIntegrityError);
    expectCode(
      () => openSession(board, { ...base, originating_space_id: "page:ghost" }),
      "unknown_space",
      FathomIntegrityError,
    );
    expectCode(() => openSession(board, { ...base, scope_keys: [] }), "invalid_input", FathomValidationError);
    expectCode(() => openSession(board, { ...base, goal: "" }), "invalid_input", FathomValidationError);
    // A scene from another space is refused.
    const otherScene = makeScene("page:other");
    expectCode(
      () => openSession(board, { ...base, scene: otherScene }),
      "invalid_scene",
      FathomValidationError,
    );
    // A scope key that does not resolve in the scene is refused.
    expectCode(
      () => openSession(board, { ...base, scope_keys: ["Z9"], scene }),
      "unknown_scope_key",
      FathomIntegrityError,
    );
  });
});

describe("transitionSession: the state machine", () => {
  function sessionBoard(): { board: Board; sessionId: string } {
    const board = boardWithAdapter();
    const { board: next, session } = openSession(board, {
      adapter_id: "adp:test",
      originating_space_id: "page:main",
      scope_keys: ["A1"],
      goal: "g",
    });
    return { board: next, sessionId: session.session_id };
  }

  it("walks requested -> running -> completed | failed | cancelled", () => {
    for (const terminal of ["completed", "failed", "cancelled"] as const) {
      const { board, sessionId } = sessionBoard();
      const running = transitionSession(board, sessionId, "running");
      expect(running.work_sessions[0].state).toBe("running");
      const done = transitionSession(running, sessionId, terminal);
      expect(done.work_sessions[0].state).toBe(terminal);
      // Purity: the input board keeps its state.
      expect(board.work_sessions[0].state).toBe("requested");
    }
  });

  it("refuses illegal transitions (invalid_session_transition)", () => {
    const { board, sessionId } = sessionBoard();
    const illegalFromRequested: SessionState[] = ["completed", "failed", "cancelled"];
    for (const state of illegalFromRequested) {
      expectCode(() => transitionSession(board, sessionId, state), "invalid_session_transition", FathomProposalError);
    }
    const running = transitionSession(board, sessionId, "running");
    for (const state of ["requested", "running"] as const) {
      expectCode(
        () => transitionSession(running, sessionId, state),
        "invalid_session_transition",
        FathomProposalError,
      );
    }
    // Terminal states are final.
    const completed = transitionSession(running, sessionId, "completed");
    for (const state of ["requested", "running", "completed", "failed", "cancelled"] as const) {
      expectCode(
        () => transitionSession(completed, sessionId, state),
        "invalid_session_transition",
        FathomProposalError,
      );
    }
    expectCode(
      () => transitionSession(board, "ses:ghost", "running"),
      "unknown_session",
      FathomIntegrityError,
    );
  });
});

describe("buildAgentContext: what travels and what never does (INV-08/INV-14)", () => {
  it("travels the exact included set: identity, relations, references, containers and anchored comments", () => {
    const scene = richScene();
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    const d1 = scene.semantic_layer.documents[0].id;
    const container = scene.semantic_layer.containers[0].id;
    const comment = scene.semantic_layer.comments[0].id;

    const context = buildAgentContext(scene, { scope_keys: ["a1"] });

    expect(context.space_id).toBe("page:main");
    expect(context.scope_keys).toEqual(["A1"]);
    expect(context.context_id).toMatch(/^ctx:/);
    expect(context.redaction_policy).toBe(REDACTION_POLICY_NO_SECRETS);
    expect(context.provenance).toEqual({ kind: "agent", origin: "fathom-core" });

    // Exact included set: only the selected element A1.
    expect(context.included).toHaveLength(1);
    const entry = context.included[0];
    expect(entry.element_id).toBe(a1);
    expect(entry.key).toBe("A1");
    expect(entry.category).toBe("nodes");
    expect(entry.semantic_type).toBe("concept");
    expect(entry.title).toBe("selected concept");
    // Relations: both edges touching A1 (targets may be unselected; identity only).
    expect(entry.relations).toEqual([
      { target_element_id: a2, target_key: "A2", relation: "depends-on" },
      { target_element_id: d1, target_key: "D1" },
    ]);
    // Referenced Documents/Media travel as immediate context.
    expect(entry.references).toEqual([{ element_id: d1, key: "D1", title: "the spec" }]);
    // Containers holding the selected element (omitted when there are none).
    expect(entry.containers).toBeUndefined(); // A1 is not contained; A2 is.
    // Anchored comments.
    expect(entry.comments).toEqual([{ element_id: comment, body: "anchored thought" }]);
    expect(container).toBeDefined();
    // The scene was not mutated.
    expect(scene.semantic_layer.comments).toHaveLength(1);
  });

  it("containers holding the selected element travel with it", () => {
    const scene = richScene();
    const a2 = nodeIdByKey(scene, "A2");
    const context = buildAgentContext(scene, { scope_keys: ["A2"] });
    const entry = context.included[0];
    expect(entry.element_id).toBe(a2);
    expect(entry.containers).toEqual([{ element_id: scene.semantic_layer.containers[0].id, title: "area one" }]);
    // The edge A1->A2 touches A2 as target: the relation travels with A1's identity only.
    expect(entry.relations).toEqual([{ target_element_id: nodeIdByKey(scene, "A1"), target_key: "A1", relation: "depends-on" }]);
  });

  it("exploration lineage: a valid scope with derivation includes the parent elements", () => {
    const scene = richScene();
    const parentScene = makeScene("page:parent");
    const parent = addNode(parentScene, "A1", "parent anchor");
    // An empty scope is refused even with derivation; the lineage travels with
    // a valid scope (pinned in the next test).
    expectCode(
      () =>
        buildAgentContext(scene, {
          scope_keys: [],
          derivation: {
            parent_space_id: "page:parent",
            parent_scene: parent,
            parent_element_keys: ["A1"],
          },
        }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("derivation with a valid scope includes parent lineage elements", () => {
    const scene = richScene();
    let parentScene = makeScene("page:parent");
    parentScene = addNode(parentScene, "A1", "parent anchor");
    const context = buildAgentContext(scene, {
      scope_keys: ["A2"],
      origin: "session:page-main",
      derivation: {
        parent_space_id: "page:parent",
        parent_scene: parentScene,
        parent_element_keys: ["A1"],
      },
    });
    const keys = context.included.map((el) => ({ element_id: el.element_id, origin: el.derivation_origin }));
    expect(keys).toEqual([
      { element_id: nodeIdByKey(scene, "A2"), origin: undefined },
      { element_id: nodeIdByKey(parentScene, "A1"), origin: true },
    ]);
    expect(context.provenance.origin).toBe("session:page-main");
  });

  it("derivation rejects a mismatched parent scene and unknown parent keys", () => {
    const scene = richScene();
    const wrongScene = makeScene("page:wrong");
    expectCode(
      () =>
        buildAgentContext(scene, {
          scope_keys: ["A1"],
          derivation: { parent_space_id: "page:parent", parent_scene: wrongScene, parent_element_keys: ["A1"] },
        }),
      "invalid_derivation",
      FathomValidationError,
    );
    const parentScene = makeScene("page:parent");
    expectCode(
      () =>
        buildAgentContext(scene, {
          scope_keys: ["A1"],
          derivation: {
            parent_space_id: "page:parent",
            parent_scene: parentScene,
            parent_element_keys: ["Z9"],
          },
        }),
      "unknown_parent_key",
      FathomIntegrityError,
    );
  });

  it("NEVER travels visual data: deep scan for geometry/coords/styles/pixels/viewport keys and values", () => {
    let scene = richScene();
    const a1 = nodeIdByKey(scene, "A1");
    // Give the selected element a visually distinctive representation.
    scene = setVisual(scene, a1, {
      shape: "rectangle",
      x: 123.456,
      y: 789.012,
      w: 45.6,
      h: 78.9,
      z: 3,
      style: { fill: "#SECRET-FILL", stroke: "SECRET-STROKE" },
    });
    const before = structuredClone(scene);

    const context = buildAgentContext(scene, { scope_keys: ["A1"], origin: "scan" });

    // 1. Deep scan: no visual-layer key ever appears anywhere in the context.
    const keys = collectKeys(context);
    for (const forbidden of [
      "visual_layer",
      "geometry",
      "coordinates",
      "styles",
      "pixels",
      "viewport",
      "unselected_elements",
      "scene_history",
      "x",
      "y",
      "w",
      "h",
      "z",
      "style",
      "shape",
    ]) {
      expect(keys.has(forbidden), `context must not contain key '${forbidden}'`).toBe(false);
    }
    // 2. The excluded list names exactly what does not travel.
    expect(context.excluded).toEqual([
      "visual_layer",
      "geometry",
      "coordinates",
      "styles",
      "pixels",
      "viewport",
      "unselected_elements",
      "scene_history",
      "credentials_and_secrets",
    ]);
    // 3. No coordinate/style value leaks into the serialized context.
    const serialized = JSON.stringify(context);
    for (const forbidden of ["123.456", "789.012", "#SECRET-FILL", "SECRET-STROKE", "rectangle"]) {
      expect(serialized.includes(forbidden), `context must not contain '${forbidden}'`).toBe(false);
    }
    // 4. No secrets (INV-08): no credential-shaped key anywhere, and the
    //    redaction policy is carried. (The excluded list names the category
    //    "credentials_and_secrets"; values there are labels, not secrets.)
    for (const key of keys) {
      expect(key.toLowerCase(), `context key '${key}' must not look like a credential`).not.toMatch(
        /credential|secret|token|password|api_?key/i,
      );
    }
    expect(context.redaction_policy).toBe(REDACTION_POLICY_NO_SECRETS);
    // 5. The source scene still holds its visual layer (the context is a copy-free read).
    expect(scene.visual_layer.elements[a1].x).toBe(123.456);
    expect(scene).toEqual(before);
  });

  it("unselected elements are not entries; unknown/retired scope keys are refused", () => {
    let scene = richScene();
    // A2, D1, the container and the comment are unselected: not entries.
    const context = buildAgentContext(scene, { scope_keys: ["A1"] });
    const includedIds = new Set(context.included.map((el) => el.element_id));
    expect(includedIds.has(nodeIdByKey(scene, "A2"))).toBe(false);
    expect(includedIds.has(scene.semantic_layer.documents[0].id)).toBe(false);

    // Unknown scope key.
    expectCode(
      () => buildAgentContext(scene, { scope_keys: ["Z9"] }),
      "unknown_scope_key",
      FathomIntegrityError,
    );
    // Retired scope key: remove a free node (A2/A1 are referenced and removal
    // would be refused; A3 has no references).
    scene = addNode(scene, "A3", "doomed");
    const a3 = nodeIdByKey(scene, "A3");
    scene = removeElement(scene, a3);
    expectCode(
      () => buildAgentContext(scene, { scope_keys: ["A3"] }),
      "retired_scope_key",
      FathomIntegrityError,
    );
    // Empty scope is refused.
    expectCode(() => buildAgentContext(scene, { scope_keys: [] }), "invalid_input", FathomValidationError);
  });
});

describe("recordResult / decideResult: results never mutate the design (INV-06)", () => {
  function sessionWithResult(): { board: Board; sessionId: string; resultId: string } {
    const board = boardWithAdapter();
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:test",
      originating_space_id: "page:main",
      scope_keys: ["A1"],
      goal: "g",
    });
    // v0.3 advisory gate: a result only arrives from a session that ran.
    const running = transitionSession(opened, session.session_id, "running");
    const withResult = recordResult(running, {
      session_id: session.session_id,
      kind: "report",
      summary: "the findings",
      artifact_refs: ["artifacts/report.md"],
    });
    return {
      board: withResult,
      sessionId: session.session_id,
      resultId: withResult.results[0].result_id,
    };
  }

  it("recordResult returns state 'returned' with the recorded fields", () => {
    const { board, sessionId, resultId } = sessionWithResult();
    expect(resultId).toMatch(/^res:/);
    const result = board.results[0];
    expect(result.session_id).toBe(sessionId);
    expect(result.kind).toBe("report");
    expect(result.summary).toBe("the findings");
    expect(result.artifact_refs).toEqual(["artifacts/report.md"]);
    expect(result.state).toBe("returned");
    expect(result.decision).toBeUndefined();
  });

  it("validates the session, the kind, the summary and the artifact refs", () => {
    const { board, sessionId } = sessionWithResult();
    expectCode(
      () => recordResult(board, { session_id: "ses:ghost", kind: "report", summary: "s" }),
      "unknown_session",
      FathomIntegrityError,
    );
    expectCode(
      () => recordResult(board, { session_id: sessionId, kind: "poem" as never, summary: "s" }),
      "invalid_result_kind",
      FathomValidationError,
    );
    expectCode(
      () => recordResult(board, { session_id: sessionId, kind: "report", summary: "" }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () => recordResult(board, { session_id: sessionId, kind: "report", summary: "s", artifact_refs: [""] }),
      "invalid_input",
      FathomValidationError,
    );
    // artifact_refs defaults to [].
    const next = recordResult(board, { session_id: sessionId, kind: "code", summary: "patch" });
    expect(next.results[next.results.length - 1].artifact_refs).toEqual([]);
  });

  it("decideResult is a human decision: accepted records only, one-shot per result", () => {
    const { board, resultId } = sessionWithResult();
    const accepted = decideResult(board, {
      result_id: resultId,
      outcome: "accepted",
      actor: "operator",
      rationale: "ship it",
    });
    const result = accepted.results[0];
    expect(result.state).toBe("accepted");
    expect(result.decision).toEqual({
      actor: "operator",
      timestamp: result.decision!.timestamp,
      rationale: "ship it",
    });
    expect(typeof result.decision!.timestamp).toBe("string");
    // One-shot: a second decision is refused.
    expectCode(
      () => decideResult(accepted, { result_id: resultId, outcome: "discarded", actor: "operator" }),
      "already_decided",
      FathomProposalError,
    );
    // Unknown result, invalid outcome, empty actor.
    expectCode(
      () => decideResult(board, { result_id: "res:ghost", outcome: "accepted", actor: "op" }),
      "unknown_result",
      FathomProposalError,
    );
    expectCode(
      () => decideResult(board, { result_id: resultId, outcome: "returned" as never, actor: "op" }),
      "invalid_outcome",
      FathomProposalError,
    );
    expectCode(
      () => decideResult(board, { result_id: resultId, outcome: "accepted", actor: "" }),
      "invalid_actor",
      FathomProposalError,
    );
    // changes_requested and discarded are legal outcomes.
    for (const outcome of ["changes_requested", "discarded"] as const) {
      const decided = decideResult(board, { result_id: resultId, outcome, actor: "operator" });
      expect(decided.results[0].state).toBe(outcome);
    }
  });

  it("INV-06: recording and deciding a result leaves the design byte-identical", async () => {
    // A real scene on disk: the full result flow must not touch it.
    const scene = richScene();
    saveScene(scenesDir, scene);
    const sceneFile = join(scenesDir, encodeURIComponent("page:main") + ".json");
    const before = readFileSync(sceneFile);

    let board = boardWithAdapter();
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:test",
      originating_space_id: "page:main",
      scope_keys: ["A1"],
      goal: "g",
      scene: getScene(scenesDir, "page:main"),
    });
    board = opened;
    // v0.3 advisory gate: recordResult requires running|completed.
    board = transitionSession(board, session.session_id, "running");
    board = recordResult(board, { session_id: session.session_id, kind: "files", summary: "artifacts" });
    board = decideResult(board, {
      result_id: board.results[0].result_id,
      outcome: "accepted",
      actor: "operator",
    });
    saveBoard(scenesDir, board);

    // The scene file is byte-identical and the stored scene is unchanged.
    expect(readFileSync(sceneFile).equals(before)).toBe(true);
    expect(getScene(scenesDir, "page:main")).toEqual(scene);
    // Acceptance does NOT integrate anything: design integration still goes
    // through an accepted proposal (pinned in v02-consolidate.test.ts).
    expect(getScene(scenesDir, "page:main").semantic_layer.agent_actions).toEqual([]);
  });
});

describe("memory hygiene (T1/T2): bounded agent_contexts accumulation and comment bodies", () => {
  /** A minimal valid context for the board's space (recordContext integrity). */
  function contextFor(index: number): AgentContext {
    return {
      context_id: `ctx:cap-${index}`,
      space_id: "page:main",
      scope_keys: ["A1"],
      included: [],
      excluded: [],
      redaction_policy: REDACTION_POLICY_NO_SECRETS,
      provenance: { kind: "agent", origin: `cap-${index}` },
    };
  }

  it("T1: recordContext keeps only the most recent AGENT_CONTEXTS_MAX contexts, newest last", () => {
    const board = boardWithAdapter();
    const total = AGENT_CONTEXTS_MAX + 5;
    let current = board;
    for (let i = 0; i < total; i += 1) {
      current = recordContext(current, contextFor(i));
    }
    // The cap holds: only the most recent AGENT_CONTEXTS_MAX survive.
    expect(current.agent_contexts).toHaveLength(AGENT_CONTEXTS_MAX);
    // Oldest-first order is preserved; the dropped ones are the oldest.
    expect(current.agent_contexts.map((c) => c.context_id)).toEqual(
      Array.from({ length: AGENT_CONTEXTS_MAX }, (_, k) => `ctx:cap-${total - AGENT_CONTEXTS_MAX + k}`),
    );
    // The just-recorded context is intact and is the newest entry.
    const newest = current.agent_contexts[current.agent_contexts.length - 1];
    expect(newest.context_id).toBe(`ctx:cap-${total - 1}`);
    expect(newest).toEqual(contextFor(total - 1));
    // Purity: the input board never accumulated anything.
    expect(board.agent_contexts).toHaveLength(0);
  });

  it("T1: a context referenced by a work session is never dropped (board integrity)", () => {
    const board = boardWithAdapter();
    const scene = richScene();
    const opened = openSession(board, {
      adapter_id: "adp:test",
      originating_space_id: "page:main",
      scope_keys: ["A1"],
      goal: "g",
      scene,
    });
    const sessionContextId = opened.session.context_id;
    let current = opened.board;
    const fillers = AGENT_CONTEXTS_MAX + 3;
    for (let i = 0; i < fillers; i += 1) {
      current = recordContext(current, contextFor(i));
    }
    // The session's context survives the cap; total = cap + the referenced one.
    expect(current.agent_contexts.some((c) => c.context_id === sessionContextId)).toBe(true);
    expect(current.agent_contexts).toHaveLength(AGENT_CONTEXTS_MAX + 1);
  });

  it("T2: an over-long comment body is truncated with the explicit marker; a body at the cap travels intact", () => {
    let scene = richScene();
    const commentId = scene.semantic_layer.comments[0].id;
    // Over the cap in code points: cap-1 ASCII chars + an astral emoji + a tail.
    const overLong = "x".repeat(CONTEXT_COMMENT_BODY_MAX - 1) + "🎨tail";
    scene = updateElement(scene, commentId, { body: overLong });
    const context = buildAgentContext(scene, { scope_keys: ["A1"] });
    const body = context.included[0].comments![0].body!;
    const prefix = "x".repeat(CONTEXT_COMMENT_BODY_MAX - 1);
    // Truncated to exactly CONTEXT_COMMENT_BODY_MAX code points + the marker;
    // the astral emoji is kept whole (never split mid-surrogate-pair).
    expect(body).toBe(`${prefix}🎨…[truncated]`);
    // A body exactly at the cap travels intact (no marker).
    const atCap = "y".repeat(CONTEXT_COMMENT_BODY_MAX);
    scene = updateElement(scene, commentId, { body: atCap });
    const intact = buildAgentContext(scene, { scope_keys: ["A1"] });
    expect(intact.included[0].comments![0].body).toBe(atCap);
    // The scene itself is never mutated by the context builder (purity).
    expect(scene.semantic_layer.comments[0].body).toBe(atCap);
  });
});

describe("sessions: the human-actor contract is pinned at the type level", () => {
  it("DecideResultInput requires a string actor and an outcome that excludes 'returned'", () => {
    expectTypeOf<DecideResultInput["actor"]>().toEqualTypeOf<string>();
    expectTypeOf<DecideResultInput["outcome"]>().toEqualTypeOf<"accepted" | "changes_requested" | "discarded">();
    expectTypeOf<DecideResultInput["result_id"]>().toEqualTypeOf<string>();
    expectTypeOf<DecideResultInput["rationale"]>().toEqualTypeOf<string | undefined>();
  });
});