/**
 * v0.36 contract: `_priority_set` scans scenes outside the board lock
 * (odd/tasks/fathom-core-stability.md, T3 — S5, Risk: item 4 concurrency).
 *
 * For `prp:` entities the proposal existence/state pre-check scans every scene
 * file. That scan used to run inside `updateBoard`'s mutate callback, so every
 * board writer was blocked for O(S) validated scene reads while the board lock
 * was held. S5 moves the scan (and the prp: grammar check) BEFORE the board
 * lock is acquired; the documented TOCTOU is accepted (the same class as
 * `batchVersionPreconditions`). The surgical inverse on command-log failure
 * stays.
 *
 * The probe wraps the store's board lock (`lockHelpers`) and the scene read
 * seam (`getScene`): the test proves through the public MCP tool that no scene
 * read happens while the board lock is held, and pins the exact error
 * precedence (blank actor -> prp: grammar -> unknown_proposal/already_decided
 * -> domain), the successful prp: priority set and the surgical inverse.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** Test-only ordering probe (hoisted for vi.mock). */
const trace = vi.hoisted(() => ({
  active: false,
  boardLockPath: "",
  boardLockHeld: 0,
  sceneReadsWhileBoardLockHeld: 0,
  events: [] as string[],
}));

vi.mock("../../src/store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/store.js")>();
  const realAcquireLock = original.lockHelpers.acquireLock;
  const realReleaseLock = original.lockHelpers.releaseLock;
  return {
    ...original,
    lockHelpers: {
      ...original.lockHelpers,
      acquireLock: async (lockPath: string) => {
        if (trace.active && lockPath === trace.boardLockPath) {
          trace.boardLockHeld += 1;
          trace.events.push("board-lock-acquire");
        }
        return realAcquireLock(lockPath);
      },
      releaseLock: async (lockPath: string, lease: Parameters<typeof realReleaseLock>[1]) => {
        if (trace.active && lockPath === trace.boardLockPath) {
          trace.boardLockHeld -= 1;
          trace.events.push("board-lock-release");
        }
        return realReleaseLock(lockPath, lease);
      },
    },
    getScene(scenesDir: string, spaceId: string) {
      if (trace.active) {
        trace.events.push(`scene-read:${spaceId}`);
        if (trace.boardLockHeld > 0) trace.sceneReadsWhileBoardLockHeld += 1;
      }
      return original.getScene(scenesDir, spaceId);
    },
  };
});

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  addAdapter,
  addElement,
  boardFilePath,
  commandLogFilePath,
  createBoard,
  createScene,
  decideProposal,
  getBoard,
  listCommands,
  proposeAction,
  saveBoard,
  saveScene,
} from "../../src/index.js";
import { documentLockPath } from "../../src/store.js";

const HUMAN = { kind: "human", origin: "operator" } as const;
const SPACE = "page:v036-priority-lock";
const CREATE_PAYLOAD = {
  category: "nodes",
  input: {
    semantic_type: "concept",
    title: "Proposed",
    provenance: HUMAN,
    key: "B1",
  },
} as const;

let scenesDir: string;
let server: McpServer;
let client: Client;

async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

/** Run one tool call on a fresh server bound to `dir` (its own client/server pair). */
async function callOn(
  dir: string,
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  const extraServer = createFathomMcpServer({ scenesDir: dir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const extraClient = new Client({ name: "fathom-v036-priority-lock-extra", version: "0.0.0" });
  await Promise.all([
    extraClient.connect(clientTransport),
    extraServer.connect(serverTransport),
  ]);
  try {
    return (await extraClient.callTool({ name, arguments: args })) as CallToolResult;
  } finally {
    await extraClient.close();
    await extraServer.close();
  }
}

function textOf(result: CallToolResult): string {
  return (result.content as Array<{ type: string; text?: string }>)
    .map((part) => part.text ?? "")
    .join("\n");
}

function jsonOf<T>(result: CallToolResult): T {
  return JSON.parse(textOf(result)) as T;
}

beforeEach(async () => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v036-priority-lock-"));
  trace.active = false;
  trace.boardLockPath = documentLockPath(boardFilePath(scenesDir));
  trace.boardLockHeld = 0;
  trace.sceneReadsWhileBoardLockHeld = 0;
  trace.events = [];
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v036-priority-lock", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterEach(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Seed a board with one primary space and one adapter. */
function seedBoard(): void {
  let board = createBoard();
  board.spaces.push({ space_id: SPACE, kind: "primary", title: "Priority lock", status: "open" });
  board = addAdapter(board, {
    adapter_id: "adp:alpha",
    kind: "mcp",
    endpoint: "http://127.0.0.1:1",
    capabilities: [],
    owner: "operator",
    permissions: [],
  });
  saveBoard(scenesDir, board);
}

/** Seed one scene with a pending proposal and a decided proposal. */
function seedProposals(): { pendingId: string; decidedId: string } {
  let scene = addElement(createScene(SPACE), "nodes", {
    semantic_type: "concept",
    title: "A1",
    provenance: HUMAN,
    key: "A1",
  });
  scene = proposeAction(scene, {
    change_kind: "create",
    target: "B1",
    preview: "pending proposal",
    origin: "agent:architect",
    payload: CREATE_PAYLOAD,
  });
  scene = proposeAction(scene, {
    change_kind: "create",
    target: "B2",
    preview: "decided proposal",
    origin: "agent:architect",
    payload: {
      category: "nodes",
      input: { semantic_type: "concept", title: "Second", provenance: HUMAN, key: "B2" },
    },
  });
  const pendingId = scene.semantic_layer.agent_actions[0].proposal_id;
  const decidedId = scene.semantic_layer.agent_actions[1].proposal_id;
  scene = decideProposal(scene, {
    proposal_id: decidedId,
    outcome: "accepted",
    actor: "operator",
  });
  saveScene(scenesDir, scene);
  return { pendingId, decidedId };
}

function startTrace(): void {
  trace.boardLockHeld = 0;
  trace.sceneReadsWhileBoardLockHeld = 0;
  trace.events = [];
  trace.active = true;
}

describe("_priority_set prp: scan outside the board lock (v0.36, S5)", () => {
  it("reads scene files before acquiring the board lock — none while the lock is held", async () => {
    seedBoard();
    const { pendingId } = seedProposals();
    startTrace();

    const result = await call("_priority_set", {
      entity_id: pendingId,
      priority: "realtime",
      actor: "operator",
    });

    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ entity_id: string; priority: string; command_id?: string }>(result);
    expect(body.entity_id).toBe(pendingId);
    expect(body.priority).toBe("realtime");
    expect(body.command_id).toMatch(/^clog:/);

    // The scan actually read the scene, and it never ran under the board lock.
    expect(trace.events).toContain(`scene-read:${SPACE}`);
    expect(trace.sceneReadsWhileBoardLockHeld).toBe(0);
    const firstBoardLock = trace.events.indexOf("board-lock-acquire");
    const lastSceneRead = trace.events.map((e) => e.startsWith("scene-read:")).lastIndexOf(true);
    expect(firstBoardLock).toBeGreaterThanOrEqual(0);
    expect(lastSceneRead).toBeGreaterThanOrEqual(0);
    expect(lastSceneRead).toBeLessThan(firstBoardLock);
    expect(trace.boardLockHeld).toBe(0);
  });

  it("pins the exact error precedence: blank actor -> prp: grammar -> unknown_proposal / already_decided", async () => {
    seedBoard();
    const { pendingId, decidedId } = seedProposals();

    // 1. Blank actor first, even with a malformed prp: id: invalid_input, no scene scan.
    startTrace();
    const blankActor = await call("_priority_set", {
      entity_id: "prp:",
      priority: "soft",
      actor: "   ",
    });
    expect(blankActor.isError).toBe(true);
    expect(textOf(blankActor)).toMatch(/^invalid_input: actor must be a non-empty string/);
    expect(trace.events.some((e) => e.startsWith("scene-read:"))).toBe(false);

    // 2. Malformed prp: grammar: invalid_input BEFORE the scene scan.
    startTrace();
    const badGrammar = await call("_priority_set", {
      entity_id: "prp:",
      priority: "soft",
      actor: "operator",
    });
    expect(badGrammar.isError).toBe(true);
    expect(textOf(badGrammar)).toContain("invalid_input");
    expect(textOf(badGrammar)).toContain("invalid entity_id 'prp:'");
    expect(trace.events.some((e) => e.startsWith("scene-read:"))).toBe(false);

    // 3. Unknown proposal: unknown_proposal after the scan.
    startTrace();
    const unknown = await call("_priority_set", {
      entity_id: "prp:ghost",
      priority: "soft",
      actor: "operator",
    });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain("unknown_proposal");
    expect(trace.events).toContain(`scene-read:${SPACE}`);

    // 4. Decided proposal: already_decided after the scan.
    startTrace();
    const decided = await call("_priority_set", {
      entity_id: decidedId,
      priority: "soft",
      actor: "operator",
    });
    expect(decided.isError).toBe(true);
    expect(textOf(decided)).toContain("already_decided");
    expect(trace.events).toContain(`scene-read:${SPACE}`);

    // 5. Domain validation (priority enum) after the scan still errors invalid_input.
    startTrace();
    const badPriority = await call("_priority_set", {
      entity_id: pendingId,
      priority: "urgent",
      actor: "operator",
    });
    expect(badPriority.isError).toBe(true);
    expect(textOf(badPriority)).toContain("invalid_input");
    expect(textOf(badPriority)).toContain("invalid priority 'urgent'");

    // No failed call committed anything.
    const board = getBoard(scenesDir);
    expect(board.proposal_priorities).toBeUndefined();
  });

  it("PRESERVE: a successful prp: priority set upserts the registry and records the command", async () => {
    seedBoard();
    const { pendingId } = seedProposals();

    const result = await call("_priority_set", {
      entity_id: pendingId,
      priority: "realtime",
      actor: "operator",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{
      entity_id: string;
      priority: string;
      command_id?: string;
      skipped_scenes?: string[];
    }>(result);
    expect(body).toEqual({
      entity_id: pendingId,
      priority: "realtime",
      command_id: expect.stringMatching(/^clog:/),
    });

    const board = getBoard(scenesDir);
    expect(board.proposal_priorities).toEqual([
      { proposal_id: pendingId, priority: "realtime", set_at: expect.any(String) },
    ]);
    const log = listCommands(scenesDir, { kind: "cmd:priority-set", limit: 10 });
    expect(log.total).toBe(1);
    expect(log.entries[0].actor).toBe("operator");
    expect(log.entries[0].payload).toEqual({ entity_id: pendingId, priority: "realtime" });
  });

  it("PRESERVE: a command-log failure still compensates with the surgical inverse", async () => {
    seedBoard();
    const { pendingId } = seedProposals();
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");

    const result = await call("_priority_set", {
      entity_id: pendingId,
      priority: "realtime",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_json");

    const board = getBoard(scenesDir);
    expect(board.proposal_priorities ?? []).toEqual([]);
  });

  it("PRESERVE: a nonexistent scenesDir errors typed board_not_found for valid and malformed prp: ids", async () => {
    const missingDir = join(scenesDir, "does-not-exist");

    const valid = await callOn(missingDir, "_priority_set", {
      entity_id: "prp:ghost",
      priority: "soft",
      actor: "operator",
    });
    expect(valid.isError).toBe(true);
    const validText = textOf(valid);
    expect(validText).toMatch(/^board_not_found: /);
    expect(validText).not.toContain("internal");
    expect(validText).not.toContain("ENOENT");

    const malformed = await callOn(missingDir, "_priority_set", {
      entity_id: "prp:",
      priority: "soft",
      actor: "operator",
    });
    expect(malformed.isError).toBe(true);
    const malformedText = textOf(malformed);
    expect(malformedText).toMatch(/^board_not_found: /);
    expect(malformedText).not.toContain("invalid_input");
    expect(malformedText).not.toContain("ENOENT");
  });

  it("PRESERVE: an empty dir with no board.json errors board_not_found before the prp: grammar", async () => {
    const emptyDir = join(scenesDir, "empty");
    mkdirSync(emptyDir, { recursive: true });

    const malformed = await callOn(emptyDir, "_priority_set", {
      entity_id: "prp:",
      priority: "soft",
      actor: "operator",
    });
    expect(malformed.isError).toBe(true);
    const malformedText = textOf(malformed);
    expect(malformedText).toMatch(/^board_not_found: /);
    expect(malformedText).not.toContain("invalid_input");

    const valid = await callOn(emptyDir, "_priority_set", {
      entity_id: "prp:ghost",
      priority: "soft",
      actor: "operator",
    });
    expect(valid.isError).toBe(true);
    expect(textOf(valid)).toMatch(/^board_not_found: /);
  });
});
