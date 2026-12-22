/**
 * T3 contract: v0.4 primary space registration and the recordBatchVersion
 * board validation (odd/tasks/fathom-core-v0.4.md «Contrato v0.4 congelado»,
 * advisories of reviews 15d1c74/9f38201).
 *
 * Pinned through the public API only:
 * - createPrimarySpace: happy path (page:<slug> primary entry, board valid,
 *   clone purity — the frozen input board is never touched); xspace ids
 *   rejected with `invalid_space_id` and a message pointing at deriveSpace;
 *   duplicate ids -> `duplicate_space`; ids outside the page:<slug> grammar
 *   (including non-strings) -> `invalid_space_id`; empty/non-string titles ->
 *   `invalid_input`; the resulting board is validated (a pre-dangling board
 *   is rejected with a typed integrity error);
 * - recordBatchVersion: the resulting board is validated before returning —
 *   a pre-existing dangling reference built via a cast (versions[] branch_id
 *   or work_sessions[] context_id) surfaces as `dangling_reference` and
 *   nothing is returned; batch existence stays the caller's responsibility
 *   (a grammar-valid unknown batch records fine); happy path unchanged
 *   (batch grammar, unknown space, missing branch, actor, duplicate version);
 * - file level: rejections through updateBoard leave board.json byte-identical.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomValidationError,
  addAdapter,
  addBranch,
  boardFilePath,
  createBoard,
  createPrimarySpace,
  getBoard,
  recordBatchVersion,
  saveBoard,
  updateBoard,
  validateBoard,
} from "../../src/index.js";
import type { Board } from "../../src/index.js";
import { deepFreeze } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v04-spaces-"));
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
    expect(error).toBeInstanceOf(Error);
    expect((error as { code: string }).code).toBe(code);
  }
}

/** A board with one primary space, ready for version anchoring. */
function spaceBoard(spaceId = "page:v04-spaces"): Board {
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Main", status: "open" });
  return board;
}

describe("createPrimarySpace (v0.4): page:<slug> primary registration", () => {
  it("happy path: appends the primary entry, validates the board and never mutates the input", () => {
    const board = spaceBoard("page:seed");
    const frozen = structuredClone(board);
    deepFreeze(board); // any builder mutation of the input would throw
    const next = createPrimarySpace(board, { space_id: "page:demo", title: "Demo canvas" });
    expect(next.spaces).toHaveLength(2);
    expect(next.spaces[1]).toEqual({
      space_id: "page:demo",
      kind: "primary",
      title: "Demo canvas",
      status: "open",
    });
    expect(next.spaces[1]).not.toHaveProperty("parent_space_id");
    expect(validateBoard(next).valid).toBe(true);
    expect(next).not.toBe(board);
    expect(board).toEqual(frozen); // pure: the input board is untouched
  });

  it("rejects an xspace: id with invalid_space_id and a message mentioning deriveSpace", () => {
    let thrown: unknown;
    try {
      createPrimarySpace(createBoard(), { space_id: "xspace:dev", title: "Dev" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_space_id");
    expect((thrown as FathomValidationError).message).toContain("deriveSpace");
  });

  it("rejects a duplicate space id with duplicate_space", () => {
    const board = spaceBoard("page:demo");
    const frozen = structuredClone(board);
    expectCode(
      () => createPrimarySpace(board, { space_id: "page:demo", title: "Again" }),
      "duplicate_space",
      FathomIntegrityError,
    );
    expect(board).toEqual(frozen);
  });

  it("rejects ids outside the page:<slug> grammar (including non-strings) with invalid_space_id", () => {
    const badStrings = [
      "nope",
      "Page:Upper",
      "page:", // empty slug
      "page:-lead",
      "page:UPPER",
      "page:spa ce",
      "",
      "x",
    ];
    for (const bad of badStrings) {
      expectCode(
        () => createPrimarySpace(createBoard(), { space_id: bad, title: "T" }),
        "invalid_space_id",
        FathomValidationError,
      );
    }
    const badNonStrings: unknown[] = [42, null, undefined, {}, []];
    for (const bad of badNonStrings) {
      expectCode(
        () => createPrimarySpace(createBoard(), { space_id: bad as string, title: "T" }),
        "invalid_space_id",
        FathomValidationError,
      );
    }
  });

  it("rejects an empty, whitespace or non-string title with invalid_input", () => {
    const badTitles: unknown[] = ["", "   ", undefined, null, 42, {}];
    for (const title of badTitles) {
      expectCode(
        () => createPrimarySpace(createBoard(), { space_id: "page:t", title: title as string }),
        "invalid_input",
        FathomValidationError,
      );
    }
  });

  it("accepts underscore slugs (the page grammar allows [a-z0-9_-])", () => {
    const next = createPrimarySpace(createBoard(), { space_id: "page:my_page-01", title: "Underscore" });
    expect(next.spaces[0].space_id).toBe("page:my_page-01");
    expect(validateBoard(next).valid).toBe(true);
  });

  it("validates the resulting board: a pre-dangling board is rejected, input untouched", () => {
    // A branch pointing at a missing space: schema-structural, integrity-broken.
    const dangling = createBoard();
    dangling.spaces.push({ space_id: "page:ok", kind: "primary", title: "Ok", status: "open" });
    dangling.branches.push({
      branch_id: "brn:ghost-parent",
      space_id: "page:missing",
      status: "active",
      label: "dangling",
    });
    const frozen = structuredClone(dangling);
    expectCode(
      () => createPrimarySpace(dangling, { space_id: "page:new", title: "New" }),
      "dangling_reference",
      FathomIntegrityError,
    );
    expect(dangling).toEqual(frozen);

    // An exploration space without a parent: invalid_parent.
    const noParent = createBoard();
    noParent.spaces.push({
      space_id: "xspace:orphan",
      kind: "exploration",
      title: "Orphan",
      status: "open",
    });
    expectCode(
      () => createPrimarySpace(noParent, { space_id: "page:new", title: "New" }),
      "invalid_parent",
      FathomIntegrityError,
    );
  });

  it("through the store: the happy path persists and a rejection leaves board.json byte-identical", async () => {
    const base = spaceBoard("page:store");
    saveBoard(scenesDir, base);
    const file = boardFilePath(scenesDir);
    const before = readFileSync(file);

    // A rejected id through updateBoard: nothing written.
    await expect(
      updateBoard(scenesDir, (b) => createPrimarySpace(b, { space_id: "xspace:nope", title: "T" })),
    ).rejects.toThrow(FathomValidationError);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(getBoard(scenesDir).spaces).toHaveLength(1);

    // The happy path persists the new primary.
    const next = await updateBoard(scenesDir, (b) =>
      createPrimarySpace(b, { space_id: "page:stored", title: "Stored" }),
    );
    expect(next.spaces.map((s) => s.space_id)).toEqual(["page:store", "page:stored"]);
    const stored = getBoard(scenesDir);
    expect(stored.spaces.map((s) => s.space_id)).toEqual(["page:store", "page:stored"]);
    expect(stored.spaces[1].kind).toBe("primary");
    expect(stored.spaces[1].status).toBe("open");
  });
});

describe("recordBatchVersion (v0.4 advisory): the resulting board is validated", () => {
  const ADAPTER = {
    adapter_id: "adp:brv",
    kind: "mcp" as const,
    endpoint: "http://127.0.0.1:9",
    capabilities: [],
    owner: "operator",
    permissions: [],
  };

  function branchBoard(): Board {
    const board = spaceBoard("page:brv");
    return addBranch(board, { space_id: "page:brv", label: "main line" });
  }

  it("happy path unchanged: appends the batch-anchored version on the first active branch", () => {
    const board = branchBoard();
    const frozen = structuredClone(board);
    deepFreeze(board);
    const next = recordBatchVersion(board, {
      space_id: "page:brv",
      batch_id: "btc:refactor-01",
      actor: "operator",
    });
    expect(next.versions).toHaveLength(1);
    const version = next.versions[0];
    expect(version.space_id).toBe("page:brv");
    expect(version.branch_id).toBe(board.branches[0].branch_id);
    expect(version.author).toBe("operator");
    expect(version.batch_id).toBe("btc:refactor-01");
    expect(version.version_id).toMatch(/^ver:/);
    expect(validateBoard(next).valid).toBe(true);
    expect(board).toEqual(frozen); // pure: the input board is untouched

    // An explicit branch_id of the same space also anchors.
    const explicit = recordBatchVersion(next, {
      space_id: "page:brv",
      batch_id: "btc:refactor-02",
      actor: "operator",
      branch_id: board.branches[0].branch_id,
      version_id: "ver:explicit",
    });
    expect(explicit.versions).toHaveLength(2);
    expect(explicit.versions[1].branch_id).toBe(board.branches[0].branch_id);
    expect(validateBoard(explicit).valid).toBe(true);
  });

  it("batch existence is the caller's job: a grammar-valid unknown batch records fine", () => {
    const board = branchBoard();
    const next = recordBatchVersion(board, {
      space_id: "page:brv",
      batch_id: "btc:nosuchbatch",
      actor: "operator",
    });
    expect(next.versions).toHaveLength(1);
    expect(next.versions[0].batch_id).toBe("btc:nosuchbatch");
    expect(validateBoard(next).valid).toBe(true);
  });

  it("a pre-existing dangling versions[] reference surfaces as dangling_reference, nothing returned", () => {
    const board = branchBoard();
    // Pre-existing integrity violation built via a cast: a version whose
    // branch does not exist. recordBatchVersion must validate the result.
    board.versions.push({
      version_id: "ver:ghost-branch",
      space_id: "page:brv",
      branch_id: "brn:ghost",
      author: "operator",
      timestamp: new Date().toISOString(),
    } as Board["versions"][number]);
    const frozen = structuredClone(board);
    expectCode(
      () => recordBatchVersion(board, { space_id: "page:brv", batch_id: "btc:check", actor: "op" }),
      "dangling_reference",
      FathomIntegrityError,
    );
    expect(board).toEqual(frozen); // nothing appended, input untouched
  });

  it("a pre-existing dangling work_sessions[] reference surfaces as dangling_reference, nothing returned", () => {
    const board = addAdapter(branchBoard(), ADAPTER);
    // Pre-existing integrity violation built via a cast: a session whose
    // context_id does not exist on the board.
    board.work_sessions.push({
      session_id: "ses:ghost-ctx",
      harness_adapter_id: ADAPTER.adapter_id,
      adapter_snapshot: structuredClone(ADAPTER),
      originating_space_id: "page:brv",
      scope_keys: ["A1"],
      goal: "ghost",
      state: "running",
      context_id: "ctx:ghost",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as Board["work_sessions"][number]);
    const frozen = structuredClone(board);
    expectCode(
      () => recordBatchVersion(board, { space_id: "page:brv", batch_id: "btc:check", actor: "op" }),
      "dangling_reference",
      FathomIntegrityError,
    );
    expect(board).toEqual(frozen); // nothing appended, input untouched
  });

  it("PRESERVE: the v0.3 input validation is unchanged (batch grammar, space, branch, actor, duplicate)", () => {
    const board = branchBoard();
    expectCode(
      () => recordBatchVersion(board, { space_id: "page:brv", batch_id: "btc:BAD", actor: "op" }),
      "invalid_batch_id",
      FathomValidationError,
    );
    expectCode(
      () => recordBatchVersion(board, { space_id: "page:missing", batch_id: "btc:one", actor: "op" }),
      "unknown_space",
      FathomIntegrityError,
    );
    expectCode(
      () => recordBatchVersion(spaceBoard("page:nobranch"), { space_id: "page:nobranch", batch_id: "btc:one", actor: "op" }),
      "missing_branch",
      FathomIntegrityError,
    );
    expectCode(
      () => recordBatchVersion(board, { space_id: "page:brv", batch_id: "btc:one", actor: "" }),
      "invalid_actor",
      FathomValidationError,
    );
    const first = recordBatchVersion(board, {
      space_id: "page:brv",
      batch_id: "btc:one",
      actor: "op",
      version_id: "ver:dup",
    });
    expectCode(
      () =>
        recordBatchVersion(first, {
          space_id: "page:brv",
          batch_id: "btc:two",
          actor: "op",
          version_id: "ver:dup",
        }),
      "duplicate_version_id",
      FathomValidationError,
    );
  });
});