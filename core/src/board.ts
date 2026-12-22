/**
 * Board document store and integrity (contract v0.3, odd/tasks/fathom-core-v0.3.md).
 *
 * `board.json` ties the per-space scene files together: spaces (ADR 0009),
 * derivation links, branches/alternatives, versions (batch-anchored, ADR
 * 0013), harness adapters, work sessions (question/answer channel, ADR 0014),
 * agent contexts and results (ontology §2.3–2.13). Board writes follow the
 * scene store's discipline (INV-13): validate before writing, atomic
 * temp+rename under a mkdir-based lock, typed errors.
 *
 * Board integrity (what JSON Schema cannot express): every exploration space
 * has >=1 derivation_link (INV-10), the parent chain is acyclic (INV-11),
 * branch/version/session/context/result references resolve, sessions keep an
 * adapter snapshot so a removed adapter never orphans them (INV-09), and
 * credential_ref is always an indirect reference, never a secret (INV-08).
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { FathomIntegrityError, FathomStoreError, FathomValidationError } from "./errors.js";
import { startLeaseHeartbeat } from "./lock.js";
import { documentLockPath, lockHelpers } from "./store.js";
import { formatValidationErrors, validateBoard } from "./schema.js";
import { upgradeBoard } from "./upgrade.js";
import type { Board } from "./types.js";

/** The frozen board id of a FATHOM workspace. */
export const BOARD_ID = "board:main";

/** File name of the board document inside scenesDir (frozen). */
export const BOARD_FILE = "board.json";

/** Path of the board document inside a scenes directory. */
export function boardFilePath(scenesDir: string): string {
  return join(scenesDir, BOARD_FILE);
}

/** Credential reference form: an indirect reference, never the secret (INV-08). */
export const CREDENTIAL_REF_PATTERN = /^(env|keychain|vault|file):[A-Za-z0-9._/-]+$/;

/**
 * The empty board of a workspace (frozen shape).
 */
export function createBoard(): Board {
  return {
    board_id: BOARD_ID,
    schema_version: "0.3.0",
    spaces: [],
    derivation_links: [],
    branches: [],
    versions: [],
    harness_adapters: [],
    work_sessions: [],
    agent_contexts: [],
    results: [],
  };
}

function uniqueIds(items: { id: string }[], label: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) {
      throw new FathomIntegrityError(`duplicate ${label} id '${item.id}' in board`, "duplicate_id");
    }
    seen.add(item.id);
  }
}

/**
 * Referential integrity of a board document. Throws the matching typed error
 * on the first violation. Expects a structurally valid (schema-validated)
 * board; shared by saveBoard/getBoard/updateBoard so one implementation
 * guards every write and read.
 */
export function assertBoardIntegrity(board: Board): void {
  uniqueIds(
    board.spaces.map((s) => ({ id: s.space_id })),
    "space",
  );
  uniqueIds(
    board.derivation_links.map((l) => ({ id: l.derivation_id })),
    "derivation_link",
  );
  uniqueIds(
    board.branches.map((b) => ({ id: b.branch_id })),
    "branch",
  );
  uniqueIds(
    board.versions.map((v) => ({ id: v.version_id })),
    "version",
  );
  uniqueIds(
    board.harness_adapters.map((a) => ({ id: a.adapter_id })),
    "harness_adapter",
  );
  uniqueIds(
    board.work_sessions.map((s) => ({ id: s.session_id })),
    "work_session",
  );
  uniqueIds(
    board.agent_contexts.map((c) => ({ id: c.context_id })),
    "agent_context",
  );
  uniqueIds(
    board.results.map((r) => ({ id: r.result_id })),
    "result",
  );

  // credential_ref is always an indirect reference, never a secret (INV-08).
  for (const adapter of board.harness_adapters) {
    if (adapter.credential_ref !== undefined && !CREDENTIAL_REF_PATTERN.test(adapter.credential_ref)) {
      throw new FathomValidationError(
        `adapter '${adapter.adapter_id}' credential_ref must be an indirect reference (env:|keychain:|vault:|file:<name>), never a secret value (INV-08)`,
        "invalid_credential_ref",
      );
    }
  }
  for (const session of board.work_sessions) {
    // A missing adapter_snapshot is reported by the dangling-reference guard
    // in the session loop below (INV-09); the credential check only runs when
    // a snapshot is present, so it can never dereference undefined.
    const snapshot = session.adapter_snapshot;
    if (snapshot === undefined) continue;
    const ref = snapshot.credential_ref;
    if (ref !== undefined && !CREDENTIAL_REF_PATTERN.test(ref)) {
      throw new FathomValidationError(
        `session '${session.session_id}' adapter_snapshot credential_ref must be an indirect reference (INV-08)`,
        "invalid_credential_ref",
      );
    }
  }

  const spaceIds = new Set(board.spaces.map((s) => s.space_id));

  // Space hierarchy: parent exists, primary spaces have no parent, and the
  // parent chain is acyclic (INV-11).
  for (const space of board.spaces) {
    if (space.kind === "primary") {
      if (space.parent_space_id !== undefined) {
        throw new FathomIntegrityError(
          `primary space '${space.space_id}' must not have a parent_space_id`,
          "invalid_parent",
        );
      }
      continue;
    }
    if (space.parent_space_id === undefined) {
      throw new FathomIntegrityError(
        `exploration space '${space.space_id}' requires a parent_space_id`,
        "invalid_parent",
      );
    }
    if (!spaceIds.has(space.parent_space_id)) {
      throw new FathomIntegrityError(
        `space '${space.space_id}' parent '${space.parent_space_id}' does not exist`,
        "dangling_reference",
      );
    }
    // walk the chain upward; a revisit means a cycle
    const seen = new Set<string>([space.space_id]);
    let cursor: string | undefined = space.parent_space_id;
    while (cursor !== undefined) {
      if (seen.has(cursor)) {
        throw new FathomIntegrityError(
          `cycle in the parent chain involving space '${cursor}' (INV-11)`,
          "parent_cycle",
        );
      }
      seen.add(cursor);
      const current = board.spaces.find((s) => s.space_id === cursor);
      cursor = current?.parent_space_id;
    }
  }

  // INV-10: every exploration space has >=1 derivation_link towards its
  // parent; links only originate in exploration spaces and point at the
  // declared parent.
  for (const space of board.spaces) {
    if (space.kind !== "exploration") continue;
    const links = board.derivation_links.filter((l) => l.from_space_id === space.space_id);
    if (links.length === 0) {
      throw new FathomIntegrityError(
        `exploration space '${space.space_id}' has no derivation_link (INV-10)`,
        "missing_derivation_link",
      );
    }
    for (const link of links) {
      if (link.to_space_id !== space.parent_space_id) {
        throw new FathomIntegrityError(
          `derivation_link '${link.derivation_id}' points at '${link.to_space_id}' but space '${space.space_id}' declares parent '${space.parent_space_id}'`,
          "derivation_parent_mismatch",
        );
      }
    }
  }
  for (const link of board.derivation_links) {
    const from = board.spaces.find((s) => s.space_id === link.from_space_id);
    if (!from) {
      throw new FathomIntegrityError(
        `derivation_link '${link.derivation_id}' from_space_id '${link.from_space_id}' does not exist`,
        "dangling_reference",
      );
    }
    if (from.kind !== "exploration") {
      throw new FathomIntegrityError(
        `derivation_link '${link.derivation_id}' can only originate in an exploration space`,
        "invalid_derivation_source",
      );
    }
    if (!spaceIds.has(link.to_space_id)) {
      throw new FathomIntegrityError(
        `derivation_link '${link.derivation_id}' to_space_id '${link.to_space_id}' does not exist`,
        "dangling_reference",
      );
    }
  }

  // Branches: space exists, base version exists and belongs to the same
  // space, alternative_of resolves to another branch or version.
  for (const branch of board.branches) {
    const space = board.spaces.find((s) => s.space_id === branch.space_id);
    if (!space) {
      throw new FathomIntegrityError(
        `branch '${branch.branch_id}' space_id '${branch.space_id}' does not exist`,
        "dangling_reference",
      );
    }
    if (branch.base_version_id !== undefined) {
      const version = board.versions.find((v) => v.version_id === branch.base_version_id);
      if (!version) {
        throw new FathomIntegrityError(
          `branch '${branch.branch_id}' base_version_id '${branch.base_version_id}' does not exist`,
          "dangling_reference",
        );
      }
      if (version.space_id !== branch.space_id) {
        throw new FathomIntegrityError(
          `branch '${branch.branch_id}' base version belongs to another space`,
          "dangling_reference",
        );
      }
    }
    if (branch.alternative_of !== undefined) {
      const isBranch = board.branches.some((b) => b.branch_id === branch.alternative_of);
      const isVersion = board.versions.some((v) => v.version_id === branch.alternative_of);
      if (!isBranch && !isVersion) {
        throw new FathomIntegrityError(
          `branch '${branch.branch_id}' alternative_of '${branch.alternative_of}' does not resolve to a branch or version`,
          "dangling_reference",
        );
      }
    }
    // a verdict is a human decision: it is only valid with its recorded decision
    if (branch.verdict !== undefined && branch.decision === undefined) {
      throw new FathomIntegrityError(
        `branch '${branch.branch_id}' has verdict '${branch.verdict}' without a recorded human decision (INV-07)`,
        "missing_decision",
      );
    }
  }

  // Versions: space and branch exist, parent version chain stays in the same
  // space and acyclic.
  for (const version of board.versions) {
    if (!spaceIds.has(version.space_id)) {
      throw new FathomIntegrityError(
        `version '${version.version_id}' space_id '${version.space_id}' does not exist`,
        "dangling_reference",
      );
    }
    const branch = board.branches.find((b) => b.branch_id === version.branch_id);
    if (!branch) {
      throw new FathomIntegrityError(
        `version '${version.version_id}' branch_id '${version.branch_id}' does not exist`,
        "dangling_reference",
      );
    }
    if (branch.space_id !== version.space_id) {
      throw new FathomIntegrityError(
        `version '${version.version_id}' branch belongs to another space`,
        "dangling_reference",
      );
    }
    const seen = new Set<string>([version.version_id]);
    let cursor: string | undefined = version.parent_version_id;
    while (cursor !== undefined) {
      if (seen.has(cursor)) {
        throw new FathomIntegrityError(
          `cycle in the version chain involving '${cursor}'`,
          "version_cycle",
        );
      }
      seen.add(cursor);
      const current = board.versions.find((v) => v.version_id === cursor);
      if (!current || current.space_id !== version.space_id) {
        throw new FathomIntegrityError(
          `version '${version.version_id}' parent_version_id '${cursor}' does not exist in the same space`,
          "dangling_reference",
        );
      }
      cursor = current.parent_version_id;
    }
  }

  // Sessions: originating space exists, context exists, and the adapter
  // either still exists or is preserved through the snapshot (INV-09).
  for (const session of board.work_sessions) {
    if (!spaceIds.has(session.originating_space_id)) {
      throw new FathomIntegrityError(
        `session '${session.session_id}' originating_space_id '${session.originating_space_id}' does not exist`,
        "dangling_reference",
      );
    }
    if (!board.agent_contexts.some((c) => c.context_id === session.context_id)) {
      throw new FathomIntegrityError(
        `session '${session.session_id}' context_id '${session.context_id}' does not exist`,
        "dangling_reference",
      );
    }
    const adapterAlive = board.harness_adapters.some((a) => a.adapter_id === session.harness_adapter_id);
    if (!adapterAlive && session.adapter_snapshot === undefined) {
      throw new FathomIntegrityError(
        `session '${session.session_id}' references removed adapter '${session.harness_adapter_id}' without an adapter_snapshot (INV-09)`,
        "dangling_reference",
      );
    }
  }

  // Contexts: space exists. Results: session exists.
  for (const context of board.agent_contexts) {
    if (!spaceIds.has(context.space_id)) {
      throw new FathomIntegrityError(
        `agent_context '${context.context_id}' space_id '${context.space_id}' does not exist`,
        "dangling_reference",
      );
    }
  }
  for (const result of board.results) {
    if (!board.work_sessions.some((s) => s.session_id === result.session_id)) {
      throw new FathomIntegrityError(
        `result '${result.result_id}' session_id '${result.session_id}' does not exist`,
        "dangling_reference",
      );
    }
  }
}

function validateBoardOrThrow(board: Board, prefix: string): void {
  const result = validateBoard(board);
  if (!result.valid) {
    throw new FathomValidationError(
      `${prefix}: ${formatValidationErrors(result.errors)}`,
      "invalid_board",
    );
  }
  assertBoardIntegrity(board);
}

/**
 * Validate then write the board atomically under the shared lease lock
 * (same discipline as the scene store, INV-13 / v0.15: owner token + fencing
 * token + ownership-checked release). Throws FathomValidationError when the
 * document does not satisfy the board schema and FathomIntegrityError when it
 * is not referentially integral; nothing is written in either case.
 */
export function saveBoard(scenesDir: string, board: Board): void {
  validateBoardOrThrow(board, "refusing to write invalid board");
  mkdirSync(scenesDir, { recursive: true });
  const boardFile = boardFilePath(scenesDir);
  const lock = documentLockPath(boardFile);
  const lease = lockHelpers.acquireLockSync(lock);
  try {
    lockHelpers.writeAtomicChecked(lock, lease, boardFile, board);
  } finally {
    lockHelpers.releaseLockSync(lock, lease);
  }
}

/**
 * Read + validate the board. A stored 0.2.0 board (written by v0.2) is lifted
 * to 0.3.0 in memory on read (upgradeBoard): the stored file is NOT rewritten
 * here, only by the next save/update. Throws FathomStoreError
 * (`board_not_found` / `invalid_json`) when missing or unparsable,
 * FathomValidationError (`unsupported_schema_version` / `invalid_board`) when
 * it carries an unknown version or fails the schema, and FathomIntegrityError
 * when it is not referentially integral.
 */
export function getBoard(scenesDir: string): Board {
  const boardFile = boardFilePath(scenesDir);
  if (!existsSync(boardFile)) {
    throw new FathomStoreError(`board not found at ${boardFile}`, "board_not_found");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(boardFile, "utf8"));
  } catch {
    throw new FathomStoreError(`board file is not valid JSON: ${boardFile}`, "invalid_json");
  }
  const board = upgradeBoard(parsed as Board);
  validateBoardOrThrow(board, "stored board is invalid");
  return board;
}

/**
 * Lease -> load -> mutate -> validate -> fencing-checked atomic write ->
 * release (async form, mirrors updateScene). The load step lifts a stored
 * 0.2.0 board to 0.3.0 in memory (getBoard), so the next write stores 0.3.0.
 * An invalid mutate result throws and leaves the stored board byte-identical;
 * concurrent calls serialize on the board lease lock. The mutate may be
 * async, and a renewal heartbeat runs around the operation's lifetime (v0.16,
 * `startLeaseHeartbeat`): a long board operation renews its lease so it is
 * not stolen mid-flight.
 */
export async function updateBoard(
  scenesDir: string,
  mutate: (board: Board) => Board | Promise<Board>,
): Promise<Board> {
  mkdirSync(scenesDir, { recursive: true });
  const boardFile = boardFilePath(scenesDir);
  const lock = documentLockPath(boardFile);
  const lease = await lockHelpers.acquireLock(lock);
  let stopHeartbeat: (() => void) | undefined;
  try {
    // The heartbeat start lives INSIDE the guarded region (R3-003): if it
    // ever throws, the finally still releases the lease — no leak.
    stopHeartbeat = startLeaseHeartbeat(lock, lease);
    const current = getBoard(scenesDir);
    const next = await mutate(current);
    validateBoardOrThrow(next, "mutate produced an invalid board; stored file left untouched");
    lockHelpers.writeAtomicChecked(lock, lease, boardFile, next);
    return next;
  } finally {
    stopHeartbeat?.();
    await lockHelpers.releaseLock(lock, lease);
  }
}