/**
 * T2 contract: batch-anchored versions (ADR 0013) and the v0.3 board
 * additions (odd/tasks/fathom-core-v0.3.md «Contrato 0.3.0 congelado»:
 * «cuando la última acción pending de un lote pasa a terminal por decisión
 * humana en _proposal_decide, el tablero anota una version del espacio con
 * batch_id? (helper recordBatchVersion(board, input))»).
 *
 * Pinned through the public API only:
 * - recordBatchVersion happy path: appends a versions[] entry of the space
 *   carrying batch_id, under the first active branch by default or an explicit
 *   branch_id;
 * - typed failures: missing_branch (no active branch and no branch_id),
 *   duplicate_version_id, invalid_batch_id (frozen grammar + 64-char boundary),
 *   invalid_actor, unknown_space, dangling branch references;
 * - the version survives the board file (saveBoard -> getBoard);
 * - the board schema pins the same batch grammar on versions (grammar == domain).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomValidationError,
  addBranch,
  createBoard,
  getBoard,
  recordBatchVersion,
  saveBoard,
  updateBoard,
  upgradeBoard,
  validateBoard,
} from "../../src/index.js";
import type { Board } from "../../src/index.js";

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v03-board-"));
});

afterAll(() => {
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

/** A board with the primary space and, optionally, an active branch on it. */
function boardWithSpace(spaceId = "page:batch-versions", withBranch = true): { board: Board; branchId?: string } {
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Main", status: "open" });
  if (!withBranch) return { board };
  const branched = addBranch(board, { space_id: spaceId, label: "main line" });
  return { board: branched, branchId: branched.branches[0].branch_id };
}

describe("recordBatchVersion (ADR 0013): versions anchored to proposal batches", () => {
  it("happy path: appends a version carrying batch_id under the first active branch", () => {
    const { board, branchId } = boardWithSpace();
    const before = structuredClone(board);

    const next = recordBatchVersion(board, {
      space_id: "page:batch-versions",
      batch_id: "btc:refactor-01",
      actor: "operator",
    });
    expect(next.versions).toHaveLength(1);
    const version = next.versions[0];
    expect(version.version_id).toMatch(/^ver:/);
    expect(version.space_id).toBe("page:batch-versions");
    expect(version.branch_id).toBe(branchId);
    expect(version.author).toBe("operator");
    expect(version.batch_id).toBe("btc:refactor-01");
    expect(typeof version.timestamp).toBe("string");
    expect(validateBoard(next).valid).toBe(true);
    // Pure: the input board keeps no versions.
    expect(board.versions).toEqual([]);
    expect(before.versions).toEqual([]);
  });

  it("an explicit branch_id of the same space is honored", () => {
    const { board } = boardWithSpace();
    const second = addBranch(board, { space_id: "page:batch-versions", label: "second line" });
    const secondBranchId = second.branches[1].branch_id;
    const next = recordBatchVersion(second, {
      space_id: "page:batch-versions",
      batch_id: "btc:refactor-01",
      branch_id: secondBranchId,
      actor: "operator",
    });
    expect(next.versions[0].branch_id).toBe(secondBranchId);
    expect(validateBoard(next).valid).toBe(true);
  });

  it("a space without any active branch and without branch_id is missing_branch", () => {
    const { board } = boardWithSpace("page:no-branch", false);
    expectCode(
      () =>
        recordBatchVersion(board, {
          space_id: "page:no-branch",
          batch_id: "btc:refactor-01",
          actor: "operator",
        }),
      "missing_branch",
      FathomIntegrityError,
    );
    // Purity: nothing was recorded.
    expect(board.versions).toEqual([]);
    expect(board.branches).toEqual([]);
  });

  it("a duplicate version_id is duplicate_version_id and leaves the board untouched", () => {
    const { board } = boardWithSpace("page:dup-version");
    const first = recordBatchVersion(board, {
      space_id: "page:dup-version",
      batch_id: "btc:refactor-01",
      actor: "operator",
      version_id: "ver:fixed-1",
    });
    expect(first.versions).toHaveLength(1);
    expectCode(
      () =>
        recordBatchVersion(first, {
          space_id: "page:dup-version",
          batch_id: "btc:refactor-02",
          actor: "operator",
          version_id: "ver:fixed-1",
        }),
      "duplicate_version_id",
      FathomValidationError,
    );
    expect(first.versions).toHaveLength(1);
    expect(first.versions[0].batch_id).toBe("btc:refactor-01");
  });

  it("rejects batch ids outside the frozen grammar (64-char boundary included)", () => {
    const { board } = boardWithSpace("page:batch-grammar");
    for (const bad of ["btc:", "btc:UPPER", "BTC:a1", "btc:a_b", `btc:${"a".repeat(65)}`, "batch:a1"]) {
      expectCode(
        () =>
          recordBatchVersion(board, {
            space_id: "page:batch-grammar",
            batch_id: bad,
            actor: "operator",
          }),
        "invalid_batch_id",
        FathomValidationError,
      );
    }
    // The boundary id validates and is recorded.
    const boundary = `btc:${"a".repeat(64)}`;
    const next = recordBatchVersion(board, {
      space_id: "page:batch-grammar",
      batch_id: boundary,
      actor: "operator",
    });
    expect(next.versions[0].batch_id).toBe(boundary);
    expect(validateBoard(next).valid).toBe(true);
    // An empty batch_id is an input error.
    expectCode(
      () =>
        recordBatchVersion(board, {
          space_id: "page:batch-grammar",
          batch_id: "",
          actor: "operator",
        }),
      "invalid_input",
      FathomValidationError,
    );
    expect(board.versions).toEqual([]);
  });

  it("rejects empty actors and unknown spaces with typed errors", () => {
    const { board } = boardWithSpace("page:actor-space");
    expectCode(
      () =>
        recordBatchVersion(board, {
          space_id: "page:actor-space",
          batch_id: "btc:refactor-01",
          actor: "  ",
        }),
      "invalid_actor",
      FathomValidationError,
    );
    expectCode(
      () =>
        recordBatchVersion(board, {
          space_id: "page:nowhere",
          batch_id: "btc:refactor-01",
          actor: "operator",
        }),
      "unknown_space",
      FathomIntegrityError,
    );
  });

  it("a branch of another space or an unknown branch is a dangling reference", () => {
    let board = createBoard();
    board.spaces.push({ space_id: "page:main", kind: "primary", title: "Main", status: "open" });
    board.spaces.push({ space_id: "page:other", kind: "primary", title: "Other", status: "open" });
    board = addBranch(board, { space_id: "page:other", label: "other line" });
    const otherBranchId = board.branches[0].branch_id;
    expectCode(
      () =>
        recordBatchVersion(board, {
          space_id: "page:main",
          batch_id: "btc:refactor-01",
          branch_id: otherBranchId,
          actor: "operator",
        }),
      "dangling_reference",
      FathomIntegrityError,
    );
    expectCode(
      () =>
        recordBatchVersion(board, {
          space_id: "page:main",
          batch_id: "btc:refactor-01",
          branch_id: "brn:ghost",
          actor: "operator",
        }),
      "dangling_reference",
      FathomIntegrityError,
    );
  });

  it("the batch-anchored version survives the board file", () => {
    const { board } = boardWithSpace("page:version-file");
    const next = recordBatchVersion(board, {
      space_id: "page:version-file",
      batch_id: "btc:refactor-01",
      actor: "operator",
      version_id: "ver:persisted",
    });
    saveBoard(scenesDir, next);
    const got = getBoard(scenesDir);
    expect(got.versions).toHaveLength(1);
    expect(got.versions[0]).toMatchObject({
      version_id: "ver:persisted",
      space_id: "page:version-file",
      author: "operator",
      batch_id: "btc:refactor-01",
    });
    // The stored document really carries the batch anchor.
    const raw = JSON.parse(
      readFileSync(join(scenesDir, "board.json"), "utf8"),
    ) as { versions: { version_id: string; batch_id?: string }[] };
    expect(raw.versions[0].version_id).toBe("ver:persisted");
    expect(raw.versions[0].batch_id).toBe("btc:refactor-01");
  });
});

describe("board schema pins the same batch grammar on versions (grammar == domain)", () => {
  it("a version with an invalid batch_id fails validateBoard at /versions/0/batch_id", () => {
    const { board } = boardWithSpace("page:version-schema");
    const broken = structuredClone(board);
    broken.versions.push({
      version_id: "ver:broken",
      space_id: "page:version-schema",
      branch_id: broken.branches[0].branch_id,
      author: "operator",
      timestamp: new Date().toISOString(),
      batch_id: "BTC:UPPER",
    });
    const result = validateBoard(broken);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path === "/versions/0/batch_id")).toBe(true);

    // The same version without batch_id is valid: the field is optional.
    delete (broken.versions[0] as { batch_id?: string }).batch_id;
    expect(validateBoard(broken).valid).toBe(true);
  });

  it("a version with the 64-char boundary batch_id validates", () => {
    const { board } = boardWithSpace("page:version-schema-ok");
    const ok = structuredClone(board);
    ok.versions.push({
      version_id: "ver:ok",
      space_id: "page:version-schema-ok",
      branch_id: ok.branches[0].branch_id,
      author: "operator",
      timestamp: new Date().toISOString(),
      batch_id: `btc:${"a".repeat(64)}`,
    });
    expect(validateBoard(ok).valid).toBe(true);
  });
});

/**
 * Board read backward-compatibility (native review of commit 70c0091,
 * findings R3-board-020-rejection and R2-BOARD-NO-MIGRATION): the board
 * schema_version was bumped to 0.3.0 without a lift for stored board
 * documents, so a board.json written by v0.2 (schema_version "0.2.0") was
 * rejected by validateBoard on read — a regression on previously valid
 * stored state. `upgradeBoard` lifts a stored 0.2.0 board the same way
 * `upgradeScene` lifts stored 0.1.0/0.2.0 scenes; getBoard/updateBoard lift
 * on read and only the next save/update rewrites the file as 0.3.0.
 */
describe("board upgrade (0.2.0 -> 0.3.0): retrocompatible read of stored boards", () => {
  /** A board in the stored v0.2 shape: same collections, schema_version 0.2.0. */
  function legacy020Board(spaceId = "page:legacy-board"): Board {
    const board = createBoard();
    board.spaces.push({ space_id: spaceId, kind: "primary", title: "Legacy main", status: "open" });
    return { ...board, schema_version: "0.2.0" } as unknown as Board;
  }

  function writeBoardFile(dir: string, board: Board): string {
    const file = join(dir, "board.json");
    writeFileSync(file, JSON.stringify(board, null, 2), "utf8");
    return file;
  }

  it("upgradeBoard lifts a 0.2.0 board to 0.3.0 without losing anything", () => {
    const legacy = legacy020Board();
    const upgraded = upgradeBoard(legacy);
    expect(upgraded.schema_version).toBe("0.3.0");
    expect(upgraded.board_id).toBe(legacy.board_id);
    expect(upgraded.spaces).toEqual(legacy.spaces);
    expect(upgraded.derivation_links).toEqual(legacy.derivation_links);
    expect(upgraded.branches).toEqual(legacy.branches);
    expect(upgraded.versions).toEqual(legacy.versions);
    expect(upgraded.harness_adapters).toEqual(legacy.harness_adapters);
    expect(upgraded.work_sessions).toEqual(legacy.work_sessions);
    expect(upgraded.agent_contexts).toEqual(legacy.agent_contexts);
    expect(upgraded.results).toEqual(legacy.results);
    expect(validateBoard(upgraded).valid).toBe(true);
    // the input is not mutated
    expect(legacy.schema_version).toBe("0.2.0");
  });

  it("upgradeBoard passes a 0.3.0 board through as a validated clone", () => {
    const board = createBoard();
    board.spaces.push({ space_id: "page:pass-through", kind: "primary", title: "Main", status: "open" });
    const passed = upgradeBoard(board);
    expect(passed.schema_version).toBe("0.3.0");
    expect(passed).toEqual(board);
    expect(passed).not.toBe(board);
    expect(validateBoard(passed).valid).toBe(true);
    expect(board.schema_version).toBe("0.3.0"); // input not mutated
  });

  it("upgradeBoard rejects other versions and non-objects with typed errors", () => {
    for (const bad of ["0.1.0", "0.4.0", "1.0.0", "nonsense", ""]) {
      const bogus = { ...createBoard(), schema_version: bad } as unknown as Board;
      expectCode(() => upgradeBoard(bogus), "unsupported_schema_version", FathomValidationError);
    }
    expectCode(() => upgradeBoard(null as unknown as Board), "invalid_board", FathomValidationError);
    expectCode(() => upgradeBoard("nope" as unknown as Board), "invalid_board", FathomValidationError);
    expectCode(() => upgradeBoard([] as unknown as Board), "invalid_board", FathomValidationError);
  });

  it("getBoard lifts a stored 0.2.0 board on read and leaves the file byte-identical", () => {
    const legacy = legacy020Board("page:stored-020-board");
    const file = writeBoardFile(scenesDir, legacy);
    const before = readFileSync(file);
    const got = getBoard(scenesDir);
    expect(got.schema_version).toBe("0.3.0");
    // content preserved through the lift
    expect(got.spaces).toEqual(legacy.spaces);
    expect(got.board_id).toBe(legacy.board_id);
    // the stored file is NOT rewritten on read
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("updateBoard on a stored 0.2.0 board writes 0.3.0 with the mutation applied", async () => {
    const legacy = legacy020Board("page:legacy-update-board");
    const file = writeBoardFile(scenesDir, legacy);
    const updated = await updateBoard(scenesDir, (board) => {
      const cloned = structuredClone(board);
      cloned.spaces.push({
        space_id: "page:added-after-upgrade",
        kind: "primary",
        title: "Added",
        status: "open",
      });
      return cloned;
    });
    expect(updated.schema_version).toBe("0.3.0");
    expect(updated.spaces).toHaveLength(2);
    expect(updated.spaces[0]).toEqual(legacy.spaces[0]);
    // the stored file now carries 0.3.0 and the mutation
    const raw = JSON.parse(readFileSync(file, "utf8")) as { schema_version: string; spaces: { space_id: string }[] };
    expect(raw.schema_version).toBe("0.3.0");
    expect(raw.spaces.map((s) => s.space_id)).toEqual(["page:legacy-update-board", "page:added-after-upgrade"]);
    expect(getBoard(scenesDir).schema_version).toBe("0.3.0");
  });

  it("a stored 0.3.0 board still round-trips through getBoard", () => {
    const board = createBoard();
    board.spaces.push({ space_id: "page:rt-030", kind: "primary", title: "Main", status: "open" });
    saveBoard(scenesDir, board);
    const got = getBoard(scenesDir);
    expect(got).toEqual(board);
    expect(got.schema_version).toBe("0.3.0");
    expect(validateBoard(got).valid).toBe(true);
  });

  it("getBoard rejects a stored board with an unknown version", () => {
    writeBoardFile(scenesDir, { ...createBoard(), schema_version: "9.9.9" } as unknown as Board);
    expectCode(() => getBoard(scenesDir), "unsupported_schema_version", FathomValidationError);
  });
});