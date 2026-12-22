/**
 * T2 contract: hierarchical exploration spaces (ADR 0009; odd/tasks/
 * fathom-core-v0.2.md «API pública 0.2.0»: deriveSpace, addBranch,
 * setBranchVerdict). The mutators are pure board functions: they return a NEW
 * board and never mutate their input.
 *
 * Pinned: deriveSpace validation (free `xspace:<slug>` id, existing parent,
 * non-empty title/label, >=1 valid element key, no self/cyclic derivation,
 * normalized keys in the link, INV-10 link direction child -> parent);
 * addBranch reference validation; setBranchVerdict human verdict rules
 * (kept|discarded|promoted, non-empty actor, one-shot, status side effects and
 * the recorded decision, INV-07/INV-12/INV-15).
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomKeyError,
  FathomProposalError,
  FathomValidationError,
  addBranch,
  createBoard,
  deriveSpace,
  getBoard,
  saveBoard,
  setBranchVerdict,
} from "../../src/index.js";
import type { Board } from "../../src/index.js";
import { deepFreeze } from "./helpers.js";

/** A board with one primary space, ready to derive from. */
function baseBoard(): Board {
  const board = createBoard();
  board.spaces.push({ space_id: "page:main", kind: "primary", title: "Main", status: "open" });
  return board;
}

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

describe("deriveSpace: the happy path (ADR 0009, INV-10)", () => {
  it("creates the xspace entry and its derivation_link child -> parent, purely", () => {
    const board = deepFreeze(baseBoard());
    const next = deriveSpace(board, {
      from_space_id: "page:main",
      space_id: "xspace:dev",
      title: "Dev exploration",
      element_keys: ["a1", "A2"], // lowercase input: normalized in the link
      label: "derives from A1 and A2",
    });

    expect(next.spaces).toHaveLength(2);
    expect(next.spaces[1]).toEqual({
      space_id: "xspace:dev",
      kind: "exploration",
      parent_space_id: "page:main",
      title: "Dev exploration",
      status: "open",
    });
    expect(next.derivation_links).toHaveLength(1);
    const link = next.derivation_links[0];
    expect(link.derivation_id).toMatch(/^drv:/);
    expect(link.from_space_id).toBe("xspace:dev"); // direction: exploration child -> parent
    expect(link.to_space_id).toBe("page:main");
    expect(link.to_element_keys).toEqual(["A1", "A2"]);
    expect(link.label).toBe("derives from A1 and A2");
    // The input board was not mutated (deep-frozen: any write would throw).
    expect(board.spaces).toHaveLength(1);
    expect(board.derivation_links).toHaveLength(0);
  });

  it("dedupes to_element_keys case-insensitively, keeping the first occurrence", () => {
    // board.schema.json requires uniqueItems on to_element_keys: duplicates
    // (even case variants) would fail the schema at write time (invalid_board).
    // The dedupe policy matches the scope-key dedupe in sessions.ts:
    // normalize, then first occurrence wins, input order preserved.
    const board = baseBoard();
    const next = deriveSpace(board, {
      from_space_id: "page:main",
      space_id: "xspace:dev",
      title: "Dev exploration",
      element_keys: ["A1", "a1", " A2 ", "A2", "A3"],
      label: "derives from A1, A2 and A3",
    });
    expect(next.derivation_links).toHaveLength(1);
    expect(next.derivation_links[0].to_element_keys).toEqual(["A1", "A2", "A3"]);

    // The derived board passes the schema and round-trips through the store.
    const dir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-spaces-dedupe-"));
    try {
      saveBoard(dir, next);
      expect(getBoard(dir)).toEqual(next);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("chains: a derived space can itself be derived from", () => {
    let board = baseBoard();
    board = deriveSpace(board, {
      from_space_id: "page:main",
      space_id: "xspace:l1",
      title: "Level 1",
      element_keys: ["A1"],
      label: "l1",
    });
    board = deriveSpace(board, {
      from_space_id: "xspace:l1",
      space_id: "xspace:l2",
      title: "Level 2",
      element_keys: ["A2"],
      label: "l2",
    });
    expect(board.spaces.map((s) => s.space_id)).toEqual(["page:main", "xspace:l1", "xspace:l2"]);
    expect(board.spaces[2].parent_space_id).toBe("xspace:l1");
    expect(board.derivation_links[1].from_space_id).toBe("xspace:l2");
    expect(board.derivation_links[1].to_space_id).toBe("xspace:l1");
  });
});

describe("deriveSpace: validation rejections", () => {
  it("the new space must be a free xspace:<slug> (invalid_space_id)", () => {
    const board = baseBoard();
    for (const bad of ["page:dev", "XSPACE:dev", "xspace:Dev", "xspace:-lead", "xspace:", "not-a-space"]) {
      expectCode(
        () =>
          deriveSpace(board, {
            from_space_id: "page:main",
            space_id: bad,
            title: "t",
            element_keys: ["A1"],
            label: "l",
          }),
        "invalid_space_id",
      );
    }
  });

  it("the parent must exist and match the space pattern (unknown_space / invalid_space_id)", () => {
    const board = baseBoard();
    expectCode(
      () =>
        deriveSpace(board, {
          from_space_id: "page:ghost",
          space_id: "xspace:dev",
          title: "t",
          element_keys: ["A1"],
          label: "l",
        }),
      "unknown_space",
      FathomIntegrityError,
    );
    expectCode(
      () =>
        deriveSpace(board, {
          from_space_id: "nope",
          space_id: "xspace:dev",
          title: "t",
          element_keys: ["A1"],
          label: "l",
        }),
      "invalid_space_id",
    );
  });

  it("a space cannot derive from itself (self_derivation) nor reuse an existing id (duplicate_space)", () => {
    let board = baseBoard();
    board = deriveSpace(board, {
      from_space_id: "page:main",
      space_id: "xspace:dev",
      title: "t",
      element_keys: ["A1"],
      label: "l",
    });
    expectCode(
      () =>
        deriveSpace(board, {
          from_space_id: "xspace:dev",
          space_id: "xspace:dev",
          title: "t",
          element_keys: ["A1"],
          label: "l",
        }),
      "self_derivation",
      FathomIntegrityError,
    );
    expectCode(
      () =>
        deriveSpace(board, {
          from_space_id: "page:main",
          space_id: "xspace:dev",
          title: "t",
          element_keys: ["A1"],
          label: "l",
        }),
      "duplicate_space",
      FathomIntegrityError,
    );
  });

  it("title, label and element_keys must be non-empty (invalid_input)", () => {
    const board = baseBoard();
    const base = { from_space_id: "page:main", space_id: "xspace:dev" };
    expectCode(
      () => deriveSpace(board, { ...base, title: "", element_keys: ["A1"], label: "l" }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () => deriveSpace(board, { ...base, title: "t", element_keys: ["A1"], label: "  " }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () => deriveSpace(board, { ...base, title: "t", element_keys: [], label: "l" }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () => deriveSpace(board, { ...base, title: "t", element_keys: ["A1", ""], label: "l" }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("element keys must match the ADR 0010 grammar (invalid_key)", () => {
    const board = baseBoard();
    expectCode(
      () =>
        deriveSpace(board, {
          from_space_id: "page:main",
          space_id: "xspace:dev",
          title: "t",
          element_keys: ["a"], // single letter: fails ^[A-Z]{1,2}[0-9]{1,4}$
          label: "l",
        }),
      "invalid_key",
      FathomKeyError,
    );
  });

  it("a cyclic parent chain is refused (parent_cycle, INV-11)", () => {
    // Hand-built cycle: the pure mutator refuses to extend it. deriveSpace is
    // a board-level function, so the cycle is constructed directly here.
    const board = createBoard();
    board.spaces.push({
      space_id: "xspace:c1",
      kind: "exploration",
      parent_space_id: "xspace:c2",
      title: "C1",
      status: "open",
    });
    board.spaces.push({
      space_id: "xspace:c2",
      kind: "exploration",
      parent_space_id: "xspace:c1",
      title: "C2",
      status: "open",
    });
    expectCode(
      () =>
        deriveSpace(board, {
          from_space_id: "xspace:c1",
          space_id: "xspace:c3",
          title: "t",
          element_keys: ["A1"],
          label: "l",
        }),
      "parent_cycle",
      FathomIntegrityError,
    );
  });

  it("a non-object input is refused (invalid_input)", () => {
    expectCode(() => deriveSpace(baseBoard(), null as never), "invalid_input", FathomValidationError);
  });
});

describe("addBranch: branches and alternatives", () => {
  it("creates an active branch purely", () => {
    const board = deepFreeze(baseBoard());
    const next = addBranch(board, { space_id: "page:main", label: "first line" });
    expect(next.branches).toHaveLength(1);
    expect(next.branches[0].branch_id).toMatch(/^brn:/);
    expect(next.branches[0].space_id).toBe("page:main");
    expect(next.branches[0].status).toBe("active");
    expect(next.branches[0].label).toBe("first line");
    expect(next.branches[0].verdict).toBeUndefined();
    expect(next.branches[0].decision).toBeUndefined();
    expect(board.branches).toHaveLength(0); // input untouched
  });

  it("validates the space, label, base version and alternative references", () => {
    const board = baseBoard();
    expectCode(
      () => addBranch(board, { space_id: "page:ghost", label: "l" }),
      "unknown_space",
      FathomIntegrityError,
    );
    expectCode(() => addBranch(board, { space_id: "page:main", label: "" }), "invalid_input", FathomValidationError);
    expectCode(
      () => addBranch(board, { space_id: "page:main", label: "l", base_version_id: "ver:ghost" }),
      "dangling_reference",
      FathomIntegrityError,
    );
    expectCode(
      () => addBranch(board, { space_id: "page:main", label: "l", alternative_of: "brn:ghost" }),
      "dangling_reference",
      FathomIntegrityError,
    );
  });

  it("accepts a base version and an alternative_of pointing at a real branch", () => {
    let board = baseBoard();
    board = addBranch(board, { space_id: "page:main", label: "original" });
    const branchId = board.branches[0].branch_id;
    board.versions.push({
      version_id: "ver:seed",
      space_id: "page:main",
      branch_id: branchId,
      author: "operator",
      timestamp: new Date().toISOString(),
    });
    const withBase = addBranch(board, {
      space_id: "page:main",
      label: "fork of original",
      base_version_id: "ver:seed",
      alternative_of: branchId,
    });
    expect(withBase.branches[1].base_version_id).toBe("ver:seed");
    expect(withBase.branches[1].alternative_of).toBe(branchId);
    expect(withBase.branches[1].status).toBe("active");
  });

  it("refuses a base version belonging to another space", () => {
    let board = baseBoard();
    board.spaces.push({
      space_id: "xspace:other",
      kind: "exploration",
      parent_space_id: "page:main",
      title: "Other",
      status: "open",
    });
    board.derivation_links.push({
      derivation_id: "drv:o",
      from_space_id: "xspace:other",
      to_space_id: "page:main",
      to_element_keys: ["A1"],
      label: "o",
    });
    board.branches.push({
      branch_id: "brn:main",
      space_id: "page:main",
      status: "active",
      label: "main branch",
    });
    board.versions.push({
      version_id: "ver:main",
      space_id: "page:main",
      branch_id: "brn:main",
      author: "operator",
      timestamp: new Date().toISOString(),
    });
    expectCode(
      () =>
        addBranch(board, {
          space_id: "xspace:other",
          label: "cross-space fork",
          base_version_id: "ver:main",
        }),
      "dangling_reference",
      FathomIntegrityError,
    );
  });
});

describe("setBranchVerdict: the human verdict (INV-07/INV-12/INV-15)", () => {
  function boardWithBranch(): Board {
    const board = baseBoard();
    return addBranch(board, { space_id: "page:main", label: "alternative" });
  }

  it("kept leaves the branch active and records the decision", () => {
    const board = deepFreeze(boardWithBranch());
    const next = setBranchVerdict(board, {
      branch_id: board.branches[0].branch_id,
      verdict: "kept",
      actor: "operator",
      rationale: "stays as the main line",
    });
    expect(next.branches[0].verdict).toBe("kept");
    expect(next.branches[0].status).toBe("active");
    expect(next.branches[0].decision).toBeDefined();
    expect(next.branches[0].decision!.actor).toBe("operator");
    expect(next.branches[0].decision!.rationale).toBe("stays as the main line");
    expect(typeof next.branches[0].decision!.timestamp).toBe("string");
    expect(board.branches[0].verdict).toBeUndefined(); // input untouched
  });

  it("discarded isolates the branch (status discarded, INV-15); promoted archives it", () => {
    const board = boardWithBranch();
    const discarded = setBranchVerdict(board, {
      branch_id: board.branches[0].branch_id,
      verdict: "discarded",
      actor: "operator",
    });
    expect(discarded.branches[0].verdict).toBe("discarded");
    expect(discarded.branches[0].status).toBe("discarded");

    const promoted = setBranchVerdict(board, {
      branch_id: board.branches[0].branch_id,
      verdict: "promoted",
      actor: "operator",
    });
    expect(promoted.branches[0].verdict).toBe("promoted");
    expect(promoted.branches[0].status).toBe("archived");
  });

  it("the verdict enum is kept|discarded|promoted (invalid_verdict)", () => {
    const board = boardWithBranch();
    for (const bad of ["merged", "KEPT", "", "pending"]) {
      expectCode(
        () =>
          setBranchVerdict(board, {
            branch_id: board.branches[0].branch_id,
            verdict: bad as never,
            actor: "operator",
          }),
        "invalid_verdict",
        FathomProposalError,
      );
    }
  });

  it("only a human actor drives verdicts: an empty actor is refused (invalid_actor)", () => {
    const board = boardWithBranch();
    expectCode(
      () =>
        setBranchVerdict(board, {
          branch_id: board.branches[0].branch_id,
          verdict: "kept",
          actor: "",
        }),
      "invalid_actor",
      FathomProposalError,
    );
    expectCode(
      () =>
        setBranchVerdict(board, {
          branch_id: board.branches[0].branch_id,
          verdict: "kept",
          actor: "   ",
        }),
      "invalid_actor",
      FathomProposalError,
    );
  });

  it("an unknown branch is refused (unknown_branch) and verdicts are one-shot (verdict_already_set)", () => {
    const board = boardWithBranch();
    expectCode(
      () =>
        setBranchVerdict(board, {
          branch_id: "brn:ghost",
          verdict: "kept",
          actor: "operator",
        }),
      "unknown_branch",
      FathomProposalError,
    );
    const decided = setBranchVerdict(board, {
      branch_id: board.branches[0].branch_id,
      verdict: "kept",
      actor: "operator",
    });
    expectCode(
      () =>
        setBranchVerdict(decided, {
          branch_id: decided.branches[0].branch_id,
          verdict: "discarded",
          actor: "operator",
        }),
      "verdict_already_set",
      FathomProposalError,
    );
  });
});