/**
 * v0.36 contract: single-scan board pulse (T2, S4 of
 * odd/tasks/fathom-core-stability.md).
 *
 * `_board_pulse` must read and validate each scene file at most once per space
 * per call: the decided-proposal counts derive from the same scene scan
 * `listInbox` performs, and the `space_id` filter must not trigger a second
 * full `listInbox`. Output shape and values stay byte-identical to the
 * previous behavior.
 *
 * The scene read/validation seam is `getScene` (store.ts): the spy counts
 * every invocation per space so the test proves the single-scan bound through
 * the public `boardPulse` interface, never internal storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sceneReads = vi.hoisted(() => ({
  bySpace: new Map<string, number>(),
  total: 0,
}));

vi.mock("../../src/store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/store.js")>();
  return {
    ...original,
    getScene(scenesDir: string, spaceId: string) {
      sceneReads.total += 1;
      sceneReads.bySpace.set(spaceId, (sceneReads.bySpace.get(spaceId) ?? 0) + 1);
      return original.getScene(scenesDir, spaceId);
    },
  };
});

import {
  FathomStoreError,
  addAdapter,
  boardPulse,
  createBoard,
  decideProposal,
  listInbox,
  proposeAction,
  saveBoard,
  saveScene,
  sceneFilePath,
  type Board,
} from "../../src/index.js";
import { addNode, makeScene } from "./helpers.js";

const ADAPTER = {
  adapter_id: "adp:v036-pulse",
  kind: "mcp" as const,
  endpoint: "http://127.0.0.1:9",
  capabilities: [],
  owner: "operator",
  permissions: [],
};

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v036-pulse-"));
  sceneReads.bySpace.clear();
  sceneReads.total = 0;
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** A board with the given primary spaces and the test adapter registered. */
function boardWithSpaces(...spaceIds: string[]): Board {
  const board = createBoard();
  for (const spaceId of spaceIds) {
    board.spaces.push({ space_id: spaceId, kind: "primary", title: spaceId, status: "open" });
  }
  return addAdapter(board, ADAPTER);
}

/** Save a scene with `pending` pending and `decided` accepted proposals. */
function saveSceneWithProposals(spaceId: string, pending: number, decided: number): void {
  let scene = addNode(makeScene(spaceId), "A1");
  const nodeId = scene.semantic_layer.nodes[0].id;
  for (let i = 0; i < pending + decided; i += 1) {
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: `Proposal ${i}`,
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: `Renamed ${i}` } },
    });
  }
  const actions = scene.semantic_layer.agent_actions;
  for (let i = 0; i < decided; i += 1) {
    scene = decideProposal(scene, {
      proposal_id: actions[actions.length - 1 - i].proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
  }
  saveScene(scenesDir, scene);
}

/** Seed two board spaces (A: 2 pending + 1 decided, B: 1 pending + 2 decided) and an orphan scene (1 pending). */
function seedFixture(): void {
  saveSceneWithProposals("page:pulse-a", 2, 1);
  saveSceneWithProposals("page:pulse-b", 1, 2);
  saveSceneWithProposals("page:orphan", 1, 0);
  saveBoard(scenesDir, boardWithSpaces("page:pulse-a", "page:pulse-b"));
}

/** Reset the read counter after fixture setup and before the pulse call under test. */
function resetSceneReads(): void {
  sceneReads.bySpace.clear();
  sceneReads.total = 0;
}

describe("boardPulse single-scan scene reads (v0.36, S4)", () => {
  it("reads and validates each scene file at most once per space without a filter, keeping exact output", () => {
    seedFixture();
    resetSceneReads();

    const pulse = boardPulse(scenesDir);

    // Single scan bound: each scene file read/validated at most once (and
    // exactly once here, since all three scenes feed the board).
    expect(sceneReads.bySpace.get("page:pulse-a")).toBe(1);
    expect(sceneReads.bySpace.get("page:pulse-b")).toBe(1);
    expect(sceneReads.bySpace.get("page:orphan")).toBe(1);
    expect(sceneReads.total).toBe(3);

    // Output equality: rows and totals match the previous semantics.
    expect(pulse.spaces).toEqual([
      {
        space_id: "page:pulse-a",
        draft: { pending_proposals: 2, active_sessions: [], returned_results: 0 },
        applied: { decided_proposals: 1, terminal_sessions: 0, decided_results: 0 },
      },
      {
        space_id: "page:pulse-b",
        draft: { pending_proposals: 1, active_sessions: [], returned_results: 0 },
        applied: { decided_proposals: 2, terminal_sessions: 0, decided_results: 0 },
      },
    ]);
    expect(pulse.totals).toEqual({
      spaces: 2,
      pending_proposals: 4,
      open_questions: 0,
      returned_results: 0,
      pending_decisions: 4,
      active_sessions: 0,
      open_events: 0,
    });
    // Scheduling is board-wide and sees all four pending proposals (A 2, B 1,
    // orphan 1), absent registry class = soft.
    expect(pulse.scheduling.classes.soft.pending_proposals).toBe(4);
    expect(pulse.scheduling.totals.pending).toBe(4);
  });

  it("does not trigger a second full inbox scan under a space_id filter, keeping exact filtered output", () => {
    seedFixture();
    resetSceneReads();

    const pulse = boardPulse(scenesDir, { space_id: "page:pulse-a" });

    // One scan total: the filtered scene is not re-read for decided counts and
    // the unfiltered scheduling snapshot derives from the same scan.
    expect(sceneReads.bySpace.get("page:pulse-a")).toBe(1);
    expect(sceneReads.bySpace.get("page:pulse-b")).toBe(1);
    expect(sceneReads.bySpace.get("page:orphan")).toBe(1);
    expect(sceneReads.total).toBe(3);

    // Filtered rows/totals match the filter semantics.
    expect(pulse.spaces).toEqual([
      {
        space_id: "page:pulse-a",
        draft: { pending_proposals: 2, active_sessions: [], returned_results: 0 },
        applied: { decided_proposals: 1, terminal_sessions: 0, decided_results: 0 },
      },
    ]);
    expect(pulse.totals).toEqual({
      spaces: 1,
      pending_proposals: 2,
      open_questions: 0,
      returned_results: 0,
      pending_decisions: 2,
      active_sessions: 0,
      open_events: 0,
    });
    // Scheduling stays board-wide under the filter, seeing all four pending proposals.
    expect(pulse.scheduling.classes.soft.pending_proposals).toBe(4);
    expect(pulse.scheduling.totals.pending).toBe(4);
  });

  it("a corrupt scene file that is not on the board still surfaces its typed error, reading each scene at most once (baseline behavior)", () => {
    seedFixture();
    const corruptSpace = "page:pulse-corrupt-orphan";
    writeFileSync(sceneFilePath(scenesDir, corruptSpace), "{ not valid json", "utf8");
    resetSceneReads();

    // Baseline (ffc2b53): boardPulse scanned every scene file for the
    // inbox-aligned totals, so a corrupt scene that is NOT on the board still
    // surfaces as the typed `invalid_json` store error — never a silent empty
    // pulse (the inbox discipline: scene files are the proposal source). The
    // v0.36 shared scan must keep that behavior AND read each scene at most
    // once (no re-read of the already-scanned files while failing).
    let error: unknown;
    try {
      boardPulse(scenesDir);
      expect.unreachable();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("invalid_json");
    expect(sceneReads.bySpace.get(corruptSpace)).toBe(1);
    for (const count of sceneReads.bySpace.values()) expect(count).toBeLessThanOrEqual(1);
    expect(sceneReads.total).toBeLessThanOrEqual(4);

    // Under a space_id filter the same shared scan still surfaces the corrupt
    // non-board scene (never silently skipped) and still reads each scene at
    // most once: baseline grew the decided counts per board space read and its
    // unfiltered scheduling scan read every scene again, so this also pins
    // that the failure path cannot fall back to a second full scan.
    resetSceneReads();
    let filteredError: unknown;
    try {
      boardPulse(scenesDir, { space_id: "page:pulse-a" });
      expect.unreachable();
    } catch (e) {
      filteredError = e;
    }
    expect(filteredError).toBeInstanceOf(FathomStoreError);
    expect((filteredError as FathomStoreError).code).toBe("invalid_json");
    expect(sceneReads.bySpace.get(corruptSpace)).toBe(1);
    for (const count of sceneReads.bySpace.values()) expect(count).toBeLessThanOrEqual(1);
    expect(sceneReads.total).toBeLessThanOrEqual(4);
  });

  it("keeps the filtered listInbox scan bounded to the matching space (O(1) scene reads)", () => {
    seedFixture();
    resetSceneReads();

    const inbox = listInbox(scenesDir, { space_id: "page:pulse-a" });

    // Only the matching space's scene is read/validated: unrelated spaces
    // (board or orphan) are never touched under the filter.
    expect(sceneReads.bySpace.get("page:pulse-a")).toBe(1);
    expect(sceneReads.bySpace.get("page:pulse-b")).toBeUndefined();
    expect(sceneReads.bySpace.get("page:orphan")).toBeUndefined();
    expect(sceneReads.total).toBe(1);
    expect(inbox.totals).toEqual({ proposals: 2, questions: 0, results: 0, events: 0, total: 2 });
  });
});
