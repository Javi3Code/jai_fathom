/**
 * T2 contract: the board document (board.json) of contract v0.3
 * (odd/tasks/fathom-core-v0.3.md «Contrato 0.3.0 congelado»; ADR 0009 spaces,
 * ADR 0011 harness adapters, ADR 0013 batch-anchored versions). Board writes
 * follow the scene store's discipline (INV-13): validate before writing,
 * atomic write under a lock, typed errors.
 *
 * Pinned: the frozen empty board shape and constants; save -> get -> update
 * round-trip at board.json; missing/corrupt board store errors; invalid mutate
 * leaves the file byte-identical; board integrity: INV-10 (every exploration
 * has >=1 derivation_link), INV-11 (acyclic parent chain), INV-07 (a verdict
 * carries its recorded human decision), INV-08 (credential_ref is always an
 * indirect reference, never a secret value), and every dangling reference the
 * implementation names.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BOARD_FILE,
  BOARD_ID,
  FathomIntegrityError,
  FathomStoreError,
  FathomValidationError,
  assertBoardIntegrity,
  boardFilePath,
  createBoard,
  getBoard,
  saveBoard,
  updateBoard,
  validateBoard,
} from "../../src/index.js";
import type { Board, HarnessAdapter, WorkSession } from "../../src/index.js";

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-board-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** A valid board: one primary space and one exploration child with its link. */
function validBoard(): Board {
  const board = createBoard();
  board.spaces.push({ space_id: "page:main", kind: "primary", title: "Main", status: "open" });
  board.spaces.push({
    space_id: "xspace:dev",
    kind: "exploration",
    parent_space_id: "page:main",
    title: "Dev exploration",
    status: "open",
  });
  board.derivation_links.push({
    derivation_id: "drv:seed",
    from_space_id: "xspace:dev",
    to_space_id: "page:main",
    to_element_keys: ["A1"],
    label: "derives from A1",
  });
  return board;
}

function adapterFixture(overrides: Partial<HarnessAdapter> = {}): HarnessAdapter {
  return {
    adapter_id: "adp:test",
    kind: "mcp",
    endpoint: "http://127.0.0.1:9",
    capabilities: ["execute"],
    owner: "operator",
    permissions: ["read"],
    ...overrides,
  };
}

function contextFixture(spaceId = "page:main") {
  return {
    context_id: "ctx:seed",
    space_id: spaceId,
    scope_keys: ["A1"],
    included: [],
    excluded: ["visual_layer"],
    redaction_policy: "no_secrets_inv_08",
    provenance: { kind: "agent" as const, origin: "test" },
  };
}

function sessionFixture(overrides: Partial<WorkSession> = {}): WorkSession {
  return {
    session_id: "ses:seed",
    harness_adapter_id: "adp:test",
    adapter_snapshot: adapterFixture(),
    originating_space_id: "page:main",
    scope_keys: ["A1"],
    goal: "explore",
    state: "requested",
    context_id: "ctx:seed",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function expectCode(fn: () => unknown, code: string): void {
  expect(fn).toThrow();
  try {
    fn();
    expect.unreachable();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    expect((error as { code: string }).code).toBe(code);
  }
}

describe("board: the frozen empty shape and constants", () => {
  it("createBoard produces the frozen empty board and it validates", () => {
    const board = createBoard();
    expect(board.board_id).toBe("board:main");
    expect(board.schema_version).toBe("0.3.0");
    expect(board.spaces).toEqual([]);
    expect(board.derivation_links).toEqual([]);
    expect(board.branches).toEqual([]);
    expect(board.versions).toEqual([]);
    expect(board.harness_adapters).toEqual([]);
    expect(board.work_sessions).toEqual([]);
    expect(board.agent_contexts).toEqual([]);
    expect(board.results).toEqual([]);
    expect(validateBoard(board).valid).toBe(true);
  });

  it("BOARD_ID, BOARD_FILE and boardFilePath are frozen", () => {
    expect(BOARD_ID).toBe("board:main");
    expect(BOARD_FILE).toBe("board.json");
    expect(boardFilePath("/tmp/scenes")).toBe(join("/tmp/scenes", "board.json"));
    expect(boardFilePath(scenesDir)).toBe(join(scenesDir, "board.json"));
  });
});

describe("board: save -> get -> update round-trip (INV-13 discipline)", () => {
  it("saveBoard writes board.json and getBoard returns an equal board", () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-board-rt-"));
    try {
      const board = validBoard();
      saveBoard(dir, board);
      expect(existsSync(boardFilePath(dir))).toBe(true);
      const got = getBoard(dir);
      expect(got).toEqual(board);
      expect(validateBoard(got).valid).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("updateBoard mutates atomically: the returned board equals the stored one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-board-up-"));
    try {
      saveBoard(dir, validBoard());
      const next = await updateBoard(dir, (board) => {
        const cloned = structuredClone(board);
        cloned.branches.push({
          branch_id: "brn:seed",
          space_id: "page:main",
          status: "active",
          label: "first branch",
        });
        return cloned;
      });
      expect(next.branches).toHaveLength(1);
      expect(getBoard(dir)).toEqual(next);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an invalid mutate leaves the stored board byte-identical", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-board-bad-"));
    try {
      saveBoard(dir, validBoard());
      const file = boardFilePath(dir);
      const before = readFileSync(file);
      // Mutate removes the derivation link -> INV-10 violation.
      await updateBoard(dir, (board) => {
        const cloned = structuredClone(board);
        cloned.derivation_links = [];
        return cloned;
      }).then(
        () => expect.unreachable(),
        (error: unknown) => {
          expect(error).toBeInstanceOf(FathomIntegrityError);
          expect((error as FathomIntegrityError).code).toBe("missing_derivation_link");
        },
      );
      expect(readFileSync(file).equals(before)).toBe(true);
      // The stored board is still the valid one.
      expect(getBoard(dir)).toEqual(validBoard());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("getBoard on a missing board throws board_not_found", () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-board-miss-"));
    try {
      expect(() => getBoard(dir)).toThrow(FathomStoreError);
      expectCode(() => getBoard(dir), "board_not_found");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("getBoard on a corrupt file throws invalid_json", () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-board-corrupt-"));
    try {
      writeFileSync(boardFilePath(dir), "{ not json", "utf8");
      expect(() => getBoard(dir)).toThrow(FathomStoreError);
      expectCode(() => getBoard(dir), "invalid_json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("saveBoard refuses a schema-invalid board and writes nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-board-schema-"));
    try {
      const board = { ...validBoard(), extra_field: true } as unknown as Board;
      expect(() => saveBoard(dir, board)).toThrow(FathomValidationError);
      expectCode(() => saveBoard(dir, board), "invalid_board");
      expect(existsSync(boardFilePath(dir))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("board integrity: INV-10 derivation links", () => {
  it("an exploration space without a derivation_link is rejected (missing_derivation_link)", () => {
    const board = validBoard();
    board.derivation_links = [];
    expectCode(() => assertBoardIntegrity(board), "missing_derivation_link");
    expect(() => assertBoardIntegrity(board)).toThrow(FathomIntegrityError);
  });

  it("a derivation_link pointing at another space than the declared parent is rejected", () => {
    const board = validBoard();
    board.spaces.push({ space_id: "page:other", kind: "primary", title: "Other", status: "open" });
    board.derivation_links[0].to_space_id = "page:other"; // parent is still page:main
    expectCode(() => assertBoardIntegrity(board), "derivation_parent_mismatch");
  });

  it("a derivation_link can only originate in an exploration space", () => {
    const board = validBoard();
    board.derivation_links.push({
      derivation_id: "drv:sneaky",
      from_space_id: "page:main",
      to_space_id: "page:main",
      to_element_keys: ["A1"],
      label: "primary deriving",
    });
    expectCode(() => assertBoardIntegrity(board), "invalid_derivation_source");
  });

  it("a derivation_link with unknown from/to spaces is dangling", () => {
    const board = validBoard();
    board.derivation_links.push({
      derivation_id: "drv:ghost",
      from_space_id: "xspace:ghost",
      to_space_id: "page:main",
      to_element_keys: ["A1"],
      label: "ghost",
    });
    expectCode(() => assertBoardIntegrity(board), "dangling_reference");
  });
});

describe("board integrity: INV-11 acyclic parent chain", () => {
  it("a cyclic parent chain is rejected (parent_cycle)", () => {
    const board = validBoard();
    board.spaces.push({
      space_id: "xspace:loop1",
      kind: "exploration",
      parent_space_id: "xspace:loop2",
      title: "Loop 1",
      status: "open",
    });
    board.spaces.push({
      space_id: "xspace:loop2",
      kind: "exploration",
      parent_space_id: "xspace:loop1",
      title: "Loop 2",
      status: "open",
    });
    board.derivation_links.push(
      { derivation_id: "drv:l1", from_space_id: "xspace:loop1", to_space_id: "xspace:loop2", to_element_keys: ["A1"], label: "l1" },
      { derivation_id: "drv:l2", from_space_id: "xspace:loop2", to_space_id: "xspace:loop1", to_element_keys: ["A1"], label: "l2" },
    );
    expectCode(() => assertBoardIntegrity(board), "parent_cycle");
  });

  it("a primary space must not have a parent; an exploration must have one", () => {
    const withPrimaryParent = validBoard();
    withPrimaryParent.spaces[0].parent_space_id = "xspace:dev";
    expectCode(() => assertBoardIntegrity(withPrimaryParent), "invalid_parent");

    const withoutExplorationParent = validBoard();
    delete withoutExplorationParent.spaces[1].parent_space_id;
    expectCode(() => assertBoardIntegrity(withoutExplorationParent), "invalid_parent");
    // The schema layer also refuses an exploration without a parent.
    const result = validateBoard(withoutExplorationParent);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path === "/spaces/1" && /parent_space_id/.test(e.message))).toBe(true);
  });

  it("a space whose parent does not exist is dangling", () => {
    const board = validBoard();
    board.spaces[1].parent_space_id = "xspace:ghost";
    expectCode(() => assertBoardIntegrity(board), "dangling_reference");
  });
});

describe("board integrity: INV-08 credential_ref is never a secret", () => {
  it("an adapter credential_ref with raw secret material is rejected at every layer", () => {
    const board = validBoard();
    board.harness_adapters.push(adapterFixture({ credential_ref: "sk-raw-secret-value" }));
    // Schema layer: the credential_ref pattern refuses it.
    const schema = validateBoard(board);
    expect(schema.valid).toBe(false);
    expect(schema.errors.some((e) => e.path === "/harness_adapters/0/credential_ref")).toBe(true);
    // Integrity layer: its own typed code.
    expectCode(() => assertBoardIntegrity(board), "invalid_credential_ref");
    // Write layer: refused wholesale.
    expectCode(() => saveBoard(scenesDir, board), "invalid_board");
    // Indirect references pass.
    for (const ref of ["env:API_KEY", "keychain:fathom", "vault:a.b/c", "file:/etc/fathom/key"]) {
      const ok = validBoard();
      ok.harness_adapters.push(adapterFixture({ credential_ref: ref }));
      expect(validateBoard(ok).valid, `credential_ref '${ref}' must pass`).toBe(true);
      assertBoardIntegrity(ok);
    }
  });

  it("a session adapter_snapshot with raw secret material is rejected (INV-08)", () => {
    const board = validBoard();
    board.harness_adapters.push(adapterFixture());
    board.agent_contexts.push(contextFixture());
    board.work_sessions.push(
      sessionFixture({
        adapter_snapshot: adapterFixture({ credential_ref: "AKIA-RAW-SECRET" }),
      }),
    );
    expectCode(() => assertBoardIntegrity(board), "invalid_credential_ref");
  });
});

describe("board integrity: INV-07 a verdict carries its recorded decision", () => {
  it("a branch verdict without a recorded human decision is rejected (missing_decision)", () => {
    const board = validBoard();
    board.branches.push({
      branch_id: "brn:orphan-verdict",
      space_id: "page:main",
      status: "active",
      label: "verdict without decision",
      verdict: "kept",
    });
    expectCode(() => assertBoardIntegrity(board), "missing_decision");
    // With its decision recorded it passes.
    board.branches[0].decision = { actor: "operator", timestamp: new Date().toISOString() };
    assertBoardIntegrity(board);
  });
});

describe("board integrity: duplicate ids and dangling references", () => {
  it("duplicate ids in any collection are rejected (duplicate_id)", () => {
    const board = validBoard();
    board.spaces.push({ ...board.spaces[0] });
    expectCode(() => assertBoardIntegrity(board), "duplicate_id");
  });

  it("branches, versions, sessions, contexts and results resolve their references", () => {
    // branch -> unknown space
    const branchGhost = validBoard();
    branchGhost.branches.push({ branch_id: "brn:ghost", space_id: "page:ghost", status: "active", label: "g" });
    expectCode(() => assertBoardIntegrity(branchGhost), "dangling_reference");

    // version -> unknown branch
    const versionGhost = validBoard();
    versionGhost.versions.push({
      version_id: "ver:ghost",
      space_id: "page:main",
      branch_id: "brn:ghost",
      author: "operator",
      timestamp: new Date().toISOString(),
    });
    expectCode(() => assertBoardIntegrity(versionGhost), "dangling_reference");

    // session -> unknown originating space
    const sessionSpace = validBoard();
    sessionSpace.harness_adapters.push(adapterFixture());
    sessionSpace.agent_contexts.push(contextFixture());
    sessionSpace.work_sessions.push(sessionFixture({ originating_space_id: "page:ghost" }));
    expectCode(() => assertBoardIntegrity(sessionSpace), "dangling_reference");

    // session -> unknown context
    const sessionContext = validBoard();
    sessionContext.harness_adapters.push(adapterFixture());
    sessionContext.work_sessions.push(sessionFixture());
    expectCode(() => assertBoardIntegrity(sessionContext), "dangling_reference");

    // context -> unknown space
    const contextGhost = validBoard();
    contextGhost.agent_contexts.push(contextFixture("page:ghost"));
    expectCode(() => assertBoardIntegrity(contextGhost), "dangling_reference");

    // result -> unknown session
    const resultGhost = validBoard();
    resultGhost.results.push({
      result_id: "res:ghost",
      session_id: "ses:ghost",
      kind: "report",
      summary: "ghost",
      artifact_refs: [],
      state: "returned",
    });
    expectCode(() => assertBoardIntegrity(resultGhost), "dangling_reference");
  });

  it("a removed adapter is only tolerated through the session's adapter_snapshot (INV-09)", () => {
    const board = validBoard();
    board.harness_adapters.push(adapterFixture());
    board.agent_contexts.push(contextFixture());
    board.work_sessions.push(sessionFixture());
    // Adapter still alive: integrity holds.
    assertBoardIntegrity(board);
    // Adapter removed but the snapshot survives: integrity still holds and the
    // board round-trips through the store (the schema requires adapter_snapshot,
    // so this is the reachable shape of a removed-adapter session).
    board.harness_adapters = [];
    assertBoardIntegrity(board);
    saveBoard(scenesDir, board);
    expect(getBoard(scenesDir)).toEqual(board);
  });

  it("a session without adapter_snapshot throws the coded dangling_reference, not a TypeError (INV-09)", () => {
    // Pins the fixed ordering in assertBoardIntegrity: the INV-08 credential
    // check runs only when a snapshot is present, so a hand-built session
    // missing its snapshot reaches the dangling guard with its typed code.
    const board = validBoard();
    board.harness_adapters.push(adapterFixture());
    board.agent_contexts.push(contextFixture());
    board.work_sessions.push(sessionFixture());
    // Adapter removed AND snapshot missing (hand-built; the board schema
    // requires adapter_snapshot, hence the cast).
    board.harness_adapters = [];
    board.work_sessions[0].adapter_snapshot = undefined as unknown as HarnessAdapter;
    expect(() => assertBoardIntegrity(board)).toThrow(FathomIntegrityError);
    try {
      assertBoardIntegrity(board);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FathomIntegrityError);
      expect(error).not.toBeInstanceOf(TypeError);
      expect((error as FathomIntegrityError).code).toBe("dangling_reference");
    }
  });

  it("a session snapshot with secret-like credential material is still rejected after the reorder (INV-08)", () => {
    // The credential check must keep running whenever a snapshot IS present.
    const board = validBoard();
    board.harness_adapters.push(adapterFixture());
    board.agent_contexts.push(contextFixture());
    board.work_sessions.push(
      sessionFixture({
        adapter_snapshot: adapterFixture({ credential_ref: "sk-still-rejected" }),
      }),
    );
    expect(() => assertBoardIntegrity(board)).toThrow(FathomValidationError);
    try {
      assertBoardIntegrity(board);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomValidationError).code).toBe("invalid_credential_ref");
    }
  });
});