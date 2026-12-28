/**
 * Contract tests for the FATHOM MCP server (T3).
 *
 * Covers the frozen MCP surface in odd/tasks/fathom-core-v0.3.md
 * («Contrato 0.3.0 congelado», «MCP (frozen)»), extending the v0.2 surface
 * (odd/tasks/fathom-core-v0.2.md) and the T1 hardening of
 * odd/tasks/fathom-core-absorb.md (ADR 0012 spike 1): the twenty-two
 * `_`-prefixed tools with their exact input shapes and contract hints
 * (`annotations`), the directed-read tool `_scene_search`, the
 * `fathom://scene/{space_id}` resource, the `fathom://board` resource,
 * proposal discipline (pending never mutates content; only human decisions
 * reach terminal states), v0.3 proposal batches (ADR 0013: batch_id,
 * batch-anchored board versions on the last pending decision), candidate-set
 * variants (ADR 0014: selected_variant), comment -> proposal (ADR 0014:
 * _comment_propose), the question/answer session channel (ADR 0014:
 * _session_question/_session_answer), the read-only `_batch_list`, domain-error
 * mapping (isError content carrying the FathomError code) and MCP-error
 * handling for missing spaces/boards without process crashes. v0.4
 * (odd/tasks/fathom-core-v0.4.md): the `_space_create` primary-space tool
 * (22 tools), exclusive scene-file creation with the typed `scene_exists`,
 * verified batch versions with a narrow catch, `_batch_list` reporting each
 * action's own batch_id and `_context_build` recording through `recordContext`.
 * v0.6 (odd/tasks/fathom-core-v0.6.md T1): the read-only `_inbox_list`
 * Agent Inbox tool joins the frozen surface (23 tools) and the additive
 * `recorded_at` field on results is stamped by `recordResult`. v0.6 T2:
 * the `_session_steer` mid-run steering mutator joins the frozen surface
 * (24 tools) and sessions gain the additive `steer_queue[]` field.
 * v0.6 T3: the `_session_variants` crazy-8s candidate-variant request joins
 * the frozen surface (25 tools) and sessions gain the additive
 * `variant_request` field; the frozen `_scene_propose` candidate-set cap
 * stays 2..5 (the request may ask for up to 8 — curation to <=5 before
 * proposing is the documented path). v0.6 T4: the `_board_pulse` control
 * surface joins the frozen surface (26 tools) — a read-only live view of the
 * board rendering the draft vs applied separation. v0.8
 * (odd/tasks/fathom-core-v0.8.md T1): the `_command_log` read-only tool joins
 * the frozen surface (27 tools) — a replay-as-read view of the append-only
 * typed command log (`<scenesDir>/command-log.json`, a separate document from
 * board.json); the 26 existing tools keep their exact frozen shape.
 * v0.8 T2 (odd/tasks/fathom-core-v0.8.md): the typed relation layer — the
 * additive `_relation_list` read-only tool joins the frozen surface (28 tools)
 * and the scene contract bumps to 0.4.0 (`semantic_layer.relations[]`,
 * upgrade on read); relation edits travel as `relate`/`unrelate` proposals
 * through the existing `_scene_propose`/`_proposal_decide` flow and are
 * recorded in the command log (`cmd:relation-added`/`cmd:relation-removed`).
 * The 27 existing tools keep their exact frozen shape.
 * v0.8 T3 (odd/tasks/fathom-core-v0.8.md): the agent org chart — the
 * additive `_delegation_add`/`_delegation_remove` human-actor topology tools
 * and the `_handoff_propose`/`_handoff_decide` proposal→decision tools join
 * the frozen surface (32 tools); board.json gains the additive optional
 * `delegation_links[]`/`handoffs[]` fields (S3: stored boards stay valid),
 * the handoff lifecycle is recorded in the command log
 * (`cmd:handoff-proposed`/`cmd:handoff-accepted`/`cmd:handoff-rejected`) and
 * `_board_pulse` gains the additive `org_chart` team-view dimension. The 28
 * existing tools keep their exact frozen shape.
 * v0.8 T4 (odd/tasks/fathom-core-v0.8.md): the tiered event channel — the
 * additive `_event_publish` (adapter-actor) and `_event_action` (action
 * becomes proposal through the existing `_scene_propose` discipline) tools
 * join the frozen surface (34 tools); board.json gains the additive optional
 * `events[]` field (S3: stored boards stay valid), the event lifecycle is
 * recorded in the command log (`cmd:event-published`/`cmd:event-actioned`/
 * `cmd:event-expired`), `_inbox_list` gains the additive `event` item kind +
 * `totals.events` (open high events interrupt the queue) and `_board_pulse`
 * gains the additive `events` dimension + `totals.open_events` (batched
 * low/medium events batch here and expire after a bounded lifetime). The 32
 * existing tools keep their exact frozen shape.
 * v0.9 T2 (odd/tasks/fathom-core-v0.9.md): the scheduler with priority
 * classes — the additive `_priority_set` tool (the 36th) assigns the
 * `realtime|soft|deferred` class to a pending handoff (`hnd:`), an
 * awaiting-action event (`evt:`) or a pending proposal (`prp:`, recorded in
 * the board-side registry `proposal_priorities[]` — the scene schema is
 * frozen at 0.6.0, so the proposal record itself cannot carry the class);
 * board.json gains the additive optional `priority` fields and the
 * `proposal_priorities[]` registry (S3: stored boards stay valid), the
 * lifecycle is recorded in the command log (`cmd:priority-set`) and
 * `_board_pulse` gains the additive `scheduling` dimension (counts per
 * class, overdue/aging per class, next-due hints — the age-based budget).
 * The 35 existing tools keep their exact frozen shape.
 * v0.9 T3 (odd/tasks/fathom-core-v0.9.md): crystallization with evidence —
 * the additive `_relation_crystallize` tool (the 37th) promotes a draft typed
 * relation to `crystal` with its command-log evidence (the Nowledge-Mem
 * progressive-disclosure pattern absorbed: Trace -> Unit -> Crystal); the
 * scene schema bumps 0.5.0 -> 0.6.0 with upgrade-on-read (the additive
 * optional `crystallization` record on relations; absence = uncrystallized
 * draft, no backfill — S2: stored scenes stay valid), the lifecycle is
 * recorded in the command log (`cmd:relation-crystallized`) and
 * `_relation_list` gains the additive `crystallization` output field (the
 * stored record as-is; absence stays absent). The 36 existing tools keep
 * their exact frozen shape.
 * v0.9 T4 (odd/tasks/fathom-core-v0.9.md): routines + REM compaction — the
 * MAGMA pattern absorbed: recurring proposal patterns become draft routines
 * promoted after two successful applications. The additive `_routine_list`
 * (read-only), `_routine_set` (human-actor promote/demote) and
 * `_command_log_compact` (REM: anchor-preserving bounded retention of the
 * command log) tools join the frozen surface (40 tools); board.json gains
 * the additive optional `routines[]` field (S3: stored boards stay valid);
 * an accepted/modified `_proposal_decide` decision observes the proposal's
 * edit shape in the routine ledger (best-effort board side effect — the
 * decision output shape is unchanged) and a promotion is recorded in the
 * command log (`cmd:routine-promoted`, the T1 `cmd:` grammar). The 37
 * existing tools keep their exact frozen shape.
 * Backlog sweep T1 (odd/tasks/fathom-backlog-sweep.md, S2 B1 — INV-17
 * «restaurar escena, conservar la sesión», BRD FR-19 Time Travel / FR-26):
 * the deferred version-restore API ships — the additive `_version_restore`
 * human-actor tool (the 41st) restores a version's stored scene snapshot
 * (a separate document, `<scenesDir>/version-snapshots.json`, outside
 * board.json) into the space scene and records a NEW version with parent
 * lineage; the batch-close version recording path persists the content
 * snapshot for the version it records (best-effort, like the version
 * itself). The frozen 40-tool surface keeps its exact shape; the scene
 * contract stays 0.6.0 and board.json gains no new field.
 *
 * The server runs over the SDK's in-memory transport against a temp scenesDir.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "./server.js";
import {
  addAdapter,
  addDelegationLink,
  addElement,
  addRelation,
  actionEvent,
  createBoard,
  createScene,
  decideHandoff,
  decideProposal,
  decideResult,
  FathomIntegrityError,
  getBoard,
  getScene,
  KEY_PATTERN,
  normalizeKey,
  openSession,
  proposeAction,
  proposeHandoff,
  publishEvent,
  questionSession,
  recordCommand,
  listCommands,
  recordResult,
  removeElement,
  requestSessionVariants,
  saveBoard,
  saveScene,
  sceneFilePath,
  setVisual,
  steerSession,
  transitionSession,
  updateScene,
  validateScene,
  type AdapterKind,
  type AgentContext,
  type Branch,
  type Board,
  type BoardEvent,
  type DerivationLink,
  type HarnessAdapter,
  type Relation,
  type Routine,
  type Scene,
  type Space,
  type WorkResult,
  type WorkSession,
} from "../src/index.js";

/**
 * Concurrency probe (review lineage review-3280fdd420ca9d29, R3-003): wraps
 * `updateScene` via vi.mock + importOriginal to observe the maximum number of
 * concurrent in-flight calls. `armed` gates the latch so only the
 * interleaving test pays for it: while armed, a caller in flight waits (latch)
 * until at least one more caller is in flight, with a timeout fallback so the
 * test can never hang and never relies on sleeps as synchronisation.
 */
const concurrencyProbe = vi.hoisted(() => {
  const state = { inFlight: 0, maxInFlight: 0, armed: false };
  let waiters: Array<() => void> = [];
  const LATCH_TIMEOUT_MS = 2_000;

  function releaseWaiters(): void {
    const pending = waiters;
    waiters = [];
    for (const release of pending) release();
  }

  return {
    get maxInFlight(): number {
      return state.maxInFlight;
    },
    arm(): void {
      state.armed = true;
    },
    reset(): void {
      state.inFlight = 0;
      state.maxInFlight = 0;
      state.armed = false;
      releaseWaiters();
    },
    async enter(): Promise<void> {
      state.inFlight += 1;
      if (state.inFlight > state.maxInFlight) {
        state.maxInFlight = state.inFlight;
      }
      if (state.inFlight >= 2) {
        // A second (or later) caller joined: release the latch waiters.
        releaseWaiters();
        return;
      }
      if (!state.armed) {
        return;
      }
      // Armed and alone so far: wait until a second caller joins, or the
      // timeout fallback fires.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, LATCH_TIMEOUT_MS);
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
    leave(): void {
      state.inFlight -= 1;
    },
  };
});

/**
 * Domain probe (v0.4): gates for the `_proposal_decide` batch-version helper
 * and the `_context_build` wiring. The append-only scene flow cannot
 * otherwise produce an unknown batch or a domain invariant failure through
 * the tools alone, and the recordContext routing is only observable at the
 * module boundary, so these probes simulate those states and count the
 * routed calls.
 */
const domainProbe = vi.hoisted(() => ({
  /** Batch ids whose listBatch result is forced empty (unknown-batch probe). */
  emptyBatches: new Set<string>(),
  /** Error injected by recordBatchVersion while set (invariant-propagation probe). */
  injectedVersionError: null as Error | null,
  /**
   * Error injected by getBoard while set (v0.5 pre-commit probe): the
   * batch-version board read runs BEFORE the decision commits, so a
   * non-store failure there must fail the tool before any write.
   */
  injectedBoardError: null as Error | null,
  /** recordContext call counter (the _context_build routing probe). */
  recordContextCalls: 0,
  /**
   * v0.7c guard probes (odd/tasks/fathom-core-v0.5.md L5): force the domain
   * function to return the board UNCHANGED, so the MCP internal integrity
   * guards (FathomIntegrityError, code "internal") fire through the tools.
   * Each flag is armed and reset inside its own test (see the v0.7c
   * hardening describe at the end of this file).
   */
  noOpCreatePrimarySpace: false,
  noOpDeriveSpace: false,
  noOpAddBranch: false,
  noOpRecordBatchVersion: false,
  /**
   * v0.7d guard probes (odd/tasks/fathom-core-v0.5.md L6, advisory
   * R3-batch-list-cast): break the listBatch domain invariant so the
   * _batch_list runtime guard fires. `stripBatchIds` deletes every returned
   * action's batch_id (the exact silent-undefined the old `as string` cast
   * would emit); `foreignBatchId` stamps a foreign id (filter-invariant
   * drift). Each flag is armed and reset inside its own test.
   */
  stripBatchIds: false,
  foreignBatchId: null as string | null,
}));

/**
 * v0.7c filesystem probe: gates a targeted rmSync failure so the
 * board_write_failed cleanup-failure envelope can be exercised (the stale
 * scene file remains and the envelope must redact host paths). Only paths
 * containing `failRemoveContains` throw; every other rmSync call passes
 * through untouched.
 */
const fsProbe = vi.hoisted(() => ({
  failRemoveContains: null as string | null,
}));

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  const realRmSync = original.rmSync;
  return {
    ...original,
    rmSync: ((...args: Parameters<typeof realRmSync>) => {
      const target = args[0];
      if (
        fsProbe.failRemoveContains !== null &&
        typeof target === "string" &&
        target.includes(fsProbe.failRemoveContains)
      ) {
        throw new Error(`injected rmSync failure (test probe): ${target}`);
      }
      return realRmSync(...args);
    }) as typeof realRmSync,
  };
});

vi.mock("../src/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/index.js")>();
  const realUpdateScene = original.updateScene;
  return {
    ...original,
    updateScene: async (...args: Parameters<typeof realUpdateScene>) => {
      await concurrencyProbe.enter();
      try {
        return await realUpdateScene(...args);
      } finally {
        concurrencyProbe.leave();
      }
    },
    listBatch: (...args: Parameters<typeof original.listBatch>) => {
      const batchId = args[1];
      if (typeof batchId === "string" && domainProbe.emptyBatches.has(batchId)) {
        return [];
      }
      const actions = original.listBatch(...args);
      if (domainProbe.stripBatchIds || domainProbe.foreignBatchId !== null) {
        // v0.7d guard probe: break the listBatch domain invariant — every
        // returned action carries a foreign batch_id, or none at all.
        const stamped = domainProbe.foreignBatchId;
        return actions.map((action) => ({
          ...action,
          batch_id: domainProbe.stripBatchIds ? undefined : (stamped as string),
        }));
      }
      return actions;
    },
    recordBatchVersion: (...args: Parameters<typeof original.recordBatchVersion>) => {
      if (domainProbe.injectedVersionError !== null) {
        throw domainProbe.injectedVersionError;
      }
      if (domainProbe.noOpRecordBatchVersion) {
        // v0.7c guard probe: record nothing, so the MCP version-count guard
        // ("expected exactly one new version") fires.
        return args[0];
      }
      return original.recordBatchVersion(...args);
    },
    createPrimarySpace: (...args: Parameters<typeof original.createPrimarySpace>) => {
      if (domainProbe.noOpCreatePrimarySpace) {
        // v0.7c guard probe: record nothing, so the MCP createPrimarySpace
        // guard fires.
        return args[0];
      }
      return original.createPrimarySpace(...args);
    },
    deriveSpace: (...args: Parameters<typeof original.deriveSpace>) => {
      if (domainProbe.noOpDeriveSpace) {
        // v0.7c guard probe: record nothing, so the MCP deriveSpace guard
        // fires.
        return args[0];
      }
      return original.deriveSpace(...args);
    },
    addBranch: (...args: Parameters<typeof original.addBranch>) => {
      if (domainProbe.noOpAddBranch) {
        // v0.7c guard probe: record nothing, so the MCP addBranch guard fires.
        return args[0];
      }
      return original.addBranch(...args);
    },
    recordContext: (...args: Parameters<typeof original.recordContext>) => {
      domainProbe.recordContextCalls += 1;
      return original.recordContext(...args);
    },
    getBoard: (...args: Parameters<typeof original.getBoard>) => {
      if (domainProbe.injectedBoardError !== null) {
        throw domainProbe.injectedBoardError;
      }
      return original.getBoard(...args);
    },
  };
});

const HUMAN = { kind: "human", origin: "operator" } as const;

const FROZEN_TOOLS = [
  "_adapter_add",
  "_adapter_remove",
  "_batch_list",
  "_board_get",
  "_board_pulse",
  "_branch_create",
  "_branch_verdict",
  "_command_log",
  "_command_log_compact",
  "_comment_propose",
  "_context_build",
  "_delegation_add",
  "_delegation_remove",
  "_event_action",
  "_event_publish",
  "_handoff_decide",
  "_handoff_propose",
  "_inbox_list",
  "_key_resolve",
  "_priority_set",
  "_proposal_decide",
  "_relation_crystallize",
  "_relation_list",
  "_result_decide",
  "_result_record",
  "_routine_list",
  "_routine_set",
  "_scene_get",
  "_scene_history",
  "_scene_propose",
  "_scene_search",
  "_scene_validate",
  "_session_answer",
  "_session_open",
  "_session_question",
  "_session_steer",
  "_session_update",
  "_session_variants",
  "_space_create",
  "_space_derive",
  "_version_restore",
] as const;

/** Frozen input shapes: exact property sets per tool (v0.3 surface). */
const FROZEN_INPUT_PROPERTIES: Record<string, string[]> = {
  _scene_get: ["space_id"],
  _scene_history: ["space_id", "element_id", "limit"],
  _scene_validate: ["scene"],
  _scene_propose: [
    "space_id",
    "change_kind",
    "target",
    "preview",
    "origin",
    "payload",
    "batch_id",
    "variants",
    "source_comment_id",
  ],
  _proposal_decide: [
    "space_id",
    "proposal_id",
    "outcome",
    "actor",
    "rationale",
    "patch",
    "selected_variant",
  ],
  _relation_crystallize: ["space_id", "relation_id", "evidence", "actor"],
  _relation_list: ["space_id", "rel_type", "element_id"],
  _comment_propose: ["space_id", "comment_id", "change_kind", "payload"],
  _command_log: ["kind", "space_id", "limit"],
  _command_log_compact: ["keep", "actor"],
  _key_resolve: ["space_id", "key"],
  _scene_search: ["space_id", "query", "key", "category", "limit"],
  _batch_list: ["space_id", "batch_id"],
  _board_get: [],
  _board_pulse: ["space_id"],
  _space_create: ["space_id", "title"],
  _space_derive: ["from_space_id", "space_id", "title", "element_keys", "label"],
  _branch_create: ["space_id", "label", "base_version_id", "alternative_of"],
  _branch_verdict: ["branch_id", "verdict", "actor", "rationale"],
  _session_open: ["adapter_id", "originating_space_id", "scope_keys", "goal"],
  _session_update: ["session_id", "state"],
  _session_question: ["session_id", "prompt", "options"],
  _session_answer: ["session_id", "answer"],
  _session_steer: ["session_id", "instruction"],
  _session_variants: ["session_id", "scope_keys", "count"],
  _context_build: ["space_id", "scope_keys"],
  _delegation_add: ["from", "to", "kind", "actor"],
  _delegation_remove: ["link_id", "actor"],
  _event_publish: ["adapter_id", "severity", "kind", "summary", "space_id"],
  _event_action: ["event_id", "space_id", "change_kind", "target", "preview", "payload"],
  _handoff_propose: ["from", "to", "scope", "goal"],
  _handoff_decide: ["handoff_id", "outcome", "actor", "rationale"],
  _priority_set: ["entity_id", "priority", "actor"],
  _inbox_list: ["space_id", "limit"],
  _result_record: ["session_id", "kind", "summary", "artifact_refs"],
  _result_decide: ["result_id", "outcome", "actor", "rationale"],
  _routine_list: ["state"],
  _routine_set: ["routine_id", "state", "actor"],
  _version_restore: ["version_id", "actor", "label"],
  _adapter_add: [
    "adapter_id",
    "kind",
    "endpoint",
    "capabilities",
    "owner",
    "permissions",
    "credential_ref",
  ],
  _adapter_remove: ["adapter_id"],
};

/**
 * Frozen contract hints (ADR 0012 spike 1, odd/tasks/fathom-core-absorb.md T1):
 * the exact `annotations` every tool must carry in tools/list. Read-only tools
 * are readOnlyHint true; every mutator (including _context_build, which records
 * the built context on the board) is readOnlyHint false; _adapter_remove is the
 * one destructive tool. Nothing is open-world.
 * v0.9 T4: `_command_log_compact` joins the destructive class (it removes
 * non-anchor log entries irreversibly — the anchor-preserving retention is
 * the S4 guarantee, the removal is still irreversible).
 * Backlog sweep T1 (R1-003): `_version_restore` joins the destructive class
 * (the restore overwrites the live scene, though it preserves a recoverable
 * `pre_restore_version` backup of the overwritten content).
 */
const FROZEN_ANNOTATIONS: Record<
  string,
  { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean }
> = {
  _scene_get: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _scene_history: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _scene_validate: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _scene_propose: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _proposal_decide: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _relation_crystallize: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _relation_list: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _comment_propose: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _command_log: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _command_log_compact: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  _key_resolve: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _scene_search: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _batch_list: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _board_get: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _board_pulse: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _space_create: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _space_derive: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _branch_create: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _branch_verdict: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _session_open: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _session_update: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _session_question: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _session_answer: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _session_steer: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _session_variants: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _context_build: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _delegation_add: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _delegation_remove: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  _event_publish: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _event_action: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _handoff_propose: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _handoff_decide: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _priority_set: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _inbox_list: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _result_record: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _result_decide: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _routine_list: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  _routine_set: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _version_restore: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  _adapter_add: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  _adapter_remove: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
};

interface ValidationBody {
  valid: boolean;
  errors: { path: string; message: string }[];
}

interface ProposeBody {
  proposal_id: string;
  state: string;
  change_kind: string;
  target: string;
}

interface DecisionBody {
  proposal_id: string;
  state: string;
  decision: {
    decision_id: string;
    proposal_id: string;
    outcome: string;
    actor: string;
    timestamp: string;
    rationale?: string;
    /** ADR 0014: variant applied on accepted/modified decisions with variants. */
    selected_variant?: string;
  };
  /** ADR 0013: board version recorded when the decision closed a batch. */
  version_id?: string;
  /** v0.8 T2: command log entry recorded for an accepted/modified relation decision. */
  command_id?: string;
}

interface KeyResolveBody {
  key: string;
  found: boolean;
  element_id?: string;
  retired?: boolean;
  reason?: string;
  aliases: unknown[];
  element?: { id: string } | null;
}

/** One semantic element summary returned by _scene_search (no visual data). */
interface SearchMatch {
  id: string;
  key?: string;
  category: string;
  semantic_type: string;
  title: string;
}

interface SearchBody {
  matches: SearchMatch[];
  /** v0.3: present (true) only when `limit` dropped matches. */
  truncated?: boolean;
}

/** One batch action summary returned by _batch_list (ADR 0013). */
interface BatchActionSummary {
  id: string;
  change_kind: string;
  state: string;
  target: string;
  preview: string;
  origin: string;
  batch_id: string;
}

let scenesDir: string;
let server: McpServer;
let client: Client;

function textOf(result: CallToolResult): string {
  const block = result.content.find(
    (c): c is { type: "text"; text: string } => c.type === "text",
  );
  if (!block) {
    throw new Error("expected a text content block");
  }
  return block.text;
}

function jsonOf<T>(result: CallToolResult): T {
  return JSON.parse(textOf(result)) as T;
}

async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  // callTool's declared return is a union with the task-based shape; this
  // contract never uses task calls, so narrow to the plain CallToolResult.
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

/**
 * Seed the _scene_search fixture (odd/tasks/fathom-core-absorb.md T1): two
 * keyed nodes (A1 concept, A2 task), one keyless document and a visual on A1
 * (the search summaries must never travel it). Saved immediately.
 */
function seedSearchSpace(spaceId: string): Scene {
  let scene = createScene(spaceId);
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "Captura de contexto",
    provenance: HUMAN,
    key: "A1",
  });
  scene = addElement(scene, "nodes", {
    semantic_type: "task",
    title: "Modelo de datos",
    provenance: HUMAN,
    key: "A2",
  });
  scene = addElement(scene, "documents", {
    semantic_type: "specification",
    title: "Especificación técnica",
    provenance: HUMAN,
  });
  scene = setVisual(scene, scene.semantic_layer.nodes[0].id, {
    shape: "rectangle",
    x: 10,
    y: 20,
    w: 100,
    h: 50,
  });
  saveScene(scenesDir, scene);
  return scene;
}

/** Seed a scene with one keyed node A1 plus one comment anchored to it, and save it. */
function seedCommentSpace(spaceId: string): { scene: Scene; commentId: string; nodeId: string } {
  let scene = createScene(spaceId);
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "Captura de contexto",
    provenance: HUMAN,
    key: "A1",
  });
  const nodeId = scene.semantic_layer.nodes[0].id;
  scene = addElement(scene, "comments", {
    semantic_type: "note",
    title: "Comment on A1",
    provenance: HUMAN,
    anchor: nodeId,
    body: "Split this concept",
  });
  const commentId = scene.semantic_layer.comments[0].id;
  saveScene(scenesDir, scene);
  return { scene, commentId, nodeId };
}

/** Seed a fresh scene (optionally with one keyed node A1) and save it. */
function seed(spaceId: string, withNode = true): Scene {
  let scene = createScene(spaceId);
  if (withNode) {
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "Captura de contexto",
      provenance: HUMAN,
      key: "A1",
    });
  }
  saveScene(scenesDir, scene);
  return scene;
}

beforeAll(async () => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-mcp-"));
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-mcp-contract", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  seed("page:mcp-contract");
  // v0.2: the board fixture ties the scenes together; page:mcp-contract is
  // its primary space.
  const board = createBoard();
  board.spaces.push({
    space_id: "page:mcp-contract",
    kind: "primary",
    title: "MCP contract workspace",
    status: "open",
  });
  saveBoard(scenesDir, board);
});

afterAll(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

describe("frozen tool surface", () => {
  it("the frozen surface is exactly 41 tools (explicit count pin — the 35/36/37/40 counts in the docs are historical per-version stage counts, not the current surface)", async () => {
    expect(FROZEN_TOOLS).toHaveLength(41);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(41);
  });

  it("tools/list exposes exactly the frozen tool set (the 22 frozen tools plus the v0.6 _inbox_list, _session_steer, _session_variants and _board_pulse, the v0.8 _command_log and _relation_list, the v0.8 T3 _delegation_add, _delegation_remove, _handoff_propose and _handoff_decide, the v0.9 T1 _scene_history, the v0.9 T2 _priority_set, the v0.9 T3 _relation_crystallize, the v0.9 T4 _routine_list, _routine_set and _command_log_compact and the backlog-sweep T1 _version_restore) with the frozen input shapes", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...FROZEN_TOOLS].sort());
    expect(tools).toHaveLength(FROZEN_TOOLS.length);
    for (const tool of tools) {
      const schema = tool.inputSchema as { properties?: Record<string, unknown> };
      expect(schema.properties, `tool ${tool.name} must declare input properties`).toBeTruthy();
      const expected = FROZEN_INPUT_PROPERTIES[tool.name];
      expect(Object.keys(schema.properties ?? {}).sort()).toEqual([...expected].sort());
    }
  });

  it("every tool declares the frozen contract hints (annotations) in tools/list", async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(FROZEN_TOOLS.length);
    for (const tool of tools) {
      expect(
        tool.annotations,
        `tool ${tool.name} must declare annotations (ADR 0012)`,
      ).toEqual(FROZEN_ANNOTATIONS[tool.name]);
    }
  });

  it("reports the frozen server version 0.3.0", async () => {
    const info = client.getServerVersion();
    expect(info?.name).toBe("fathom-core");
    expect(info?.version).toBe("0.3.0");
  });
});

describe("_scene_get", () => {
  it("returns the saved scene as JSON", async () => {
    const result = await call("_scene_get", { space_id: "page:mcp-contract" });
    expect(result.isError).toBeFalsy();
    const scene = jsonOf<Scene>(result);
    expect(scene.space_id).toBe("page:mcp-contract");
    expect(scene.schema_version).toBe("0.7.0");
    expect(scene.semantic_layer.nodes).toHaveLength(1);
    expect(scene.semantic_layer.nodes[0].key).toBe("A1");
    expect(scene).toEqual(getScene(scenesDir, "page:mcp-contract"));
  });

  it("a missing space is an MCP tool error, never a crash", async () => {
    const result = await call("_scene_get", { space_id: "page:ghost" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
    // the server keeps serving after the error
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(FROZEN_TOOLS.length);
  });
});

describe("_scene_validate", () => {
  it("returns valid:true with no errors for a valid scene", async () => {
    const scene = getScene(scenesDir, "page:mcp-contract");
    const result = await call("_scene_validate", { scene });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<ValidationBody>(result);
    expect(body.valid).toBe(true);
    expect(body.errors).toEqual([]);
  });

  it("returns valid:false with path/message errors for an invalid scene, never throwing", async () => {
    const bad = { ...getScene(scenesDir, "page:mcp-contract"), schema_version: "9.9.9" };
    const result = await call("_scene_validate", { scene: bad });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<ValidationBody>(result);
    expect(body.valid).toBe(false);
    expect(body.errors.length).toBeGreaterThan(0);
    expect(body.errors[0].path).toContain("schema_version");
    expect(typeof body.errors[0].message).toBe("string");
  });

  it("handles non-object input gracefully", async () => {
    const result = await call("_scene_validate", { scene: 42 });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<ValidationBody>(result);
    expect(body.valid).toBe(false);
  });
});

describe("_scene_propose", () => {
  it("appends a pending proposal and never mutates scene content", async () => {
    const spaceId = "page:propose";
    const before = seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Rename A1 to 'Captura v2'",
      origin: "agent:architect",
      payload: { element_id: before.semantic_layer.nodes[0].id, patch: { title: "Captura v2" } },
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<ProposeBody>(result);
    expect(body.proposal_id).toMatch(/^prp:/);
    expect(body.state).toBe("pending");
    expect(body.change_kind).toBe("modify");
    // content untouched: nodes, visuals and the stored file
    const after = getScene(scenesDir, spaceId);
    expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(after.visual_layer).toEqual(before.visual_layer);
    expect(after.semantic_layer.agent_actions).toHaveLength(1);
    expect(after.semantic_layer.agent_actions[0].state).toBe("pending");
    expect(after.semantic_layer.agent_actions[0].proposal_id).toBe(body.proposal_id);
  });

  it("maps a missing space to a scene_not_found tool error", async () => {
    const result = await call("_scene_propose", {
      space_id: "page:ghost",
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:brainstorm",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
  });

  it("maps an invalid payload target to a domain tool error", async () => {
    const spaceId = "page:propose-bad-payload";
    seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Rename",
      origin: "agent:architect",
      payload: { element_id: "el:does-not-exist", patch: { title: "x" } },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_target");
  });
});

describe("_proposal_decide", () => {
  it("accepted applies the change and records the human decision", async () => {
    const spaceId = "page:decide-accepted";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Rename",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Captura v2" } },
    });
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;

    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
      rationale: "looks good",
    });
    expect(decided.isError).toBeFalsy();
    const body = jsonOf<DecisionBody>(decided);
    expect(body.proposal_id).toBe(proposalId);
    expect(body.state).toBe("accepted");
    expect(body.decision.outcome).toBe("accepted");
    expect(body.decision.actor).toBe("operator");
    expect(body.decision.rationale).toBe("looks good");
    expect(typeof body.decision.decision_id).toBe("string");
    expect(typeof body.decision.timestamp).toBe("string");

    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.nodes.find((n) => n.id === nodeId)!.title).toBe("Captura v2");
    expect(final.semantic_layer.nodes.find((n) => n.id === nodeId)!.key).toBe("A1");
    expect(final.semantic_layer.agent_actions[0].state).toBe("accepted");
    expect(final.semantic_layer.agent_actions[0].decision!.outcome).toBe("accepted");
  });

  it("modified applies the decision patch over the proposal patch", async () => {
    const spaceId = "page:decide-modified";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Rename",
      origin: "agent:flow",
      payload: { element_id: nodeId, patch: { title: "proposed title" } },
    });
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "modified",
      actor: "operator",
      patch: { title: "human edited title" },
    });
    expect(decided.isError).toBeFalsy();
    expect(jsonOf<DecisionBody>(decided).state).toBe("modified");
    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.nodes.find((n) => n.id === nodeId)!.title).toBe("human edited title");
  });

  it("rejected leaves content untouched but records the decision", async () => {
    const spaceId = "page:decide-rejected";
    const before = seed(spaceId);
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:brainstorm",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "rejected",
      actor: "operator",
      rationale: "not now",
    });
    expect(decided.isError).toBeFalsy();
    const body = jsonOf<DecisionBody>(decided);
    expect(body.state).toBe("rejected");
    expect(body.decision.outcome).toBe("rejected");
    expect(body.decision.rationale).toBe("not now");

    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(final.semantic_layer.agent_actions[0].state).toBe("rejected");
    expect(final.semantic_layer.agent_actions[0].decision!.outcome).toBe("rejected");
  });

  it("surfaces unsupported_change_kind for a record-only split decided as accepted", async () => {
    const spaceId = "page:decide-split";
    seed(spaceId);
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "split",
      target: "A1",
      preview: "Split A1 in two",
      origin: "agent:architect",
      payload: { note: "split A1 into A1 and a new node" },
    });
    expect(proposed.isError).toBeFalsy();
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBe(true);
    expect(textOf(decided)).toContain("unsupported_change_kind");
  });

  it("maps unknown proposal_id to a domain tool error", async () => {
    const spaceId = "page:decide-unknown";
    seed(spaceId);
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: "prp:does-not-exist",
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBe(true);
    expect(textOf(decided)).toContain("unknown_proposal");
  });
});

describe("_key_resolve", () => {
  it("returns the element and aliases for a known key (case-insensitive)", async () => {
    const spaceId = "page:keys";
    const scene = seed(spaceId);
    const id = scene.semantic_layer.nodes[0].id;
    const result = await call("_key_resolve", { space_id: spaceId, key: "a1" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<KeyResolveBody>(result);
    expect(body.found).toBe(true);
    expect(body.key).toBe("A1");
    expect(body.element_id).toBe(id);
    expect(body.retired).toBe(false);
    expect(body.element?.id).toBe(id);
    expect(body.aliases).toEqual([]);
  });

  it("returns no element for an unknown key", async () => {
    const spaceId = "page:keys-unknown";
    seed(spaceId);
    const result = await call("_key_resolve", { space_id: spaceId, key: "Z9" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<KeyResolveBody>(result);
    expect(body.found).toBe(false);
    expect(body.key).toBe("Z9");
    expect(body.element_id).toBeUndefined();
    expect(body.element ?? null).toBeNull();
    expect(body.aliases).toEqual([]);
  });

  it("maps an invalid key grammar to a domain tool error", async () => {
    const spaceId = "page:keys-bad";
    seed(spaceId);
    const result = await call("_key_resolve", { space_id: spaceId, key: "not-a-key" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_key");
  });
});

// ---------------------------------------------------------------------------
// T1 of fathom-core-absorb (ADR 0012 spike 1): the directed-read tool
// _scene_search. Semantic element summaries only — never geometry, never a
// scene dump, never a mutation.
// ---------------------------------------------------------------------------

describe("_scene_search", () => {
  const SEARCH_SPACE = "page:search";

  beforeEach(() => {
    seedSearchSpace(SEARCH_SPACE);
  });

  it("matches query as a case-insensitive substring of title and semantic_type", async () => {
    // title match, case-insensitive
    const byTitle = jsonOf<SearchBody>(
      await call("_scene_search", { space_id: SEARCH_SPACE, query: "CAPTURA" }),
    );
    expect(byTitle.matches).toHaveLength(1);
    expect(byTitle.matches[0]).toEqual({
      id: expect.any(String),
      key: "A1",
      category: "nodes",
      semantic_type: "concept",
      title: "Captura de contexto",
    });
    expect(byTitle.matches[0].id).toMatch(/^el:/);

    // semantic_type match (the title does not contain the query)
    const byType = jsonOf<SearchBody>(
      await call("_scene_search", { space_id: SEARCH_SPACE, query: "SPECIFICATION" }),
    );
    expect(byType.matches).toHaveLength(1);
    expect(byType.matches[0].title).toBe("Especificación técnica");
    expect(byType.matches[0].semantic_type).toBe("specification");
    expect(byType.matches[0].category).toBe("documents");
    // keyless elements carry no key in the summary
    expect(byType.matches[0].key).toBeUndefined();

    // a query that matches nothing is an empty result, never an error
    const none = jsonOf<SearchBody>(
      await call("_scene_search", { space_id: SEARCH_SPACE, query: "zzz-no-match" }),
    );
    expect(none.matches).toEqual([]);
  });

  it("resolves key case-insensitively through the core key resolution", async () => {
    const result = await call("_scene_search", { space_id: SEARCH_SPACE, key: "a2" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<SearchBody>(result);
    expect(body.matches).toHaveLength(1);
    expect(body.matches[0].key).toBe("A2");
    expect(body.matches[0].title).toBe("Modelo de datos");
    expect(body.matches[0].category).toBe("nodes");
  });

  it("filters by category", async () => {
    const result = await call("_scene_search", { space_id: SEARCH_SPACE, category: "documents" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<SearchBody>(result);
    expect(body.matches).toHaveLength(1);
    expect(body.matches[0].category).toBe("documents");
    expect(body.matches[0].title).toBe("Especificación técnica");
  });

  it("combines criteria with AND semantics", async () => {
    // category alone would match A1+A2; key alone matches A2; together: A2 only
    const combined = jsonOf<SearchBody>(
      await call("_scene_search", { space_id: SEARCH_SPACE, category: "nodes", key: "a2" }),
    );
    expect(combined.matches).toHaveLength(1);
    expect(combined.matches[0].key).toBe("A2");

    // a key from another category combined with the category matches nothing
    const crossing = jsonOf<SearchBody>(
      await call("_scene_search", { space_id: SEARCH_SPACE, category: "documents", key: "a1" }),
    );
    expect(crossing.matches).toEqual([]);
  });

  it("returns an empty result for a well-formed key that does not resolve, never the whole scene", async () => {
    // Converse presence check: the same scene yields every element without a key.
    const keyless = jsonOf<SearchBody>(
      await call("_scene_search", { space_id: SEARCH_SPACE }),
    );
    expect(keyless.matches).toHaveLength(3);

    // A well-formed key with no living element, tombstone or alias matches
    // nothing — the documented empty result, not the unfiltered element list
    // (review-9c8bd9c89822a087: an unresolvable key used to fall through to
    // every element because keyTargetId stayed undefined).
    const unresolvable = jsonOf<SearchBody>(
      await call("_scene_search", { space_id: SEARCH_SPACE, key: "Z9" }),
    );
    expect(unresolvable.matches).toEqual([]);

    // Combined with a category filter the empty result still holds.
    const combined = jsonOf<SearchBody>(
      await call("_scene_search", { space_id: SEARCH_SPACE, key: "Z9", category: "nodes" }),
    );
    expect(combined.matches).toEqual([]);
  });

  it("maps a malformed key grammar to an invalid_key domain error", async () => {
    const result = await call("_scene_search", {
      space_id: SEARCH_SPACE,
      key: "not-a-key",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_key");
  });

  it("returns every summary without visual fields when no criterion is given, and never mutates", async () => {
    const before = getScene(scenesDir, SEARCH_SPACE);
    const result = await call("_scene_search", { space_id: SEARCH_SPACE });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<SearchBody>(result);
    // collection order (SEMANTIC_CATEGORIES): nodes A1, A2, then documents
    expect(body.matches.map((m) => m.title)).toEqual([
      "Captura de contexto",
      "Modelo de datos",
      "Especificación técnica",
    ]);
    for (const match of body.matches) {
      const expectedKeys =
        match.key !== undefined
          ? ["category", "id", "key", "semantic_type", "title"]
          : ["category", "id", "semantic_type", "title"];
      expect(Object.keys(match).sort()).toEqual(expectedKeys);
    }
    // no visual data travels: the serialized result carries no geometry
    const text = textOf(result);
    expect(text).not.toContain("rectangle");
    expect(text).not.toContain("shape");
    expect(text).not.toMatch(/"(x|y|w|h|style|z)"\s*:/);
    // nothing mutated: the stored scene is byte-identical
    expect(getScene(scenesDir, SEARCH_SPACE)).toEqual(before);
  });

  it("rejects an invalid space_id with invalid_input, never scene_not_found", async () => {
    const result = await call("_scene_search", { space_id: "not-a-valid-space" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    expect(textOf(result)).not.toContain("scene_not_found");
  });

  it("maps a missing scene to scene_not_found", async () => {
    const result = await call("_scene_search", { space_id: "page:ghost" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
  });

  it("rejects an invalid category with invalid_input", async () => {
    const result = await call("_scene_search", {
      space_id: SEARCH_SPACE,
      category: "galaxies",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("accepts a retired key through tombstone resolution: empty matches, never an error", async () => {
    const spaceId = "page:search-retired";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    saveScene(scenesDir, removeElement(scene, nodeId));
    const result = await call("_scene_search", { space_id: spaceId, key: "a1" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<SearchBody>(result);
    // the tombstone resolves (no invalid_key), but the element is gone: no match
    expect(body.matches).toEqual([]);
  });
});

describe("resource fathom://scene/{space_id}", () => {
  it("lists the scene files in scenesDir", async () => {
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain("fathom://scene/page:mcp-contract");
  });

  it("reads a scene as application/json", async () => {
    const result = await client.readResource({ uri: "fathom://scene/page:mcp-contract" });
    expect(result.contents).toHaveLength(1);
    const content = result.contents[0] as { mimeType?: string; text?: string };
    expect(content.mimeType).toBe("application/json");
    expect(content.text).toBeTruthy();
    const scene = JSON.parse(content.text ?? "") as Scene;
    expect(scene.space_id).toBe("page:mcp-contract");
    expect(scene).toEqual(getScene(scenesDir, "page:mcp-contract"));
  });

  it("a missing space returns an MCP error without crashing the server", async () => {
    await expect(client.readResource({ uri: "fathom://scene/page:ghost" })).rejects.toThrow(
      /scene_not_found/,
    );
    // the server is still alive and serving
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(FROZEN_TOOLS.length);
    const sceneResult = await call("_scene_get", { space_id: "page:mcp-contract" });
    expect(sceneResult.isError).toBeFalsy();
  });
});

// ---------------------------------------------------------------------------
// T1 hardening (odd/tasks/fathom-core-harden.md): boundary validation and
// integrity guards added on top of the frozen v0.1 surface.
// ---------------------------------------------------------------------------

describe("T1: space_id validation", () => {
  const INVALID_SPACE = "not-a-valid-space";

  it("_scene_get rejects an invalid space_id with invalid_input, never scene_not_found", async () => {
    const result = await call("_scene_get", { space_id: INVALID_SPACE });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    expect(textOf(result)).not.toContain("scene_not_found");
  });

  it("_scene_propose rejects an invalid space_id with invalid_input", async () => {
    const result = await call("_scene_propose", {
      space_id: INVALID_SPACE,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:brainstorm",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    expect(textOf(result)).not.toContain("scene_not_found");
  });

  it("_proposal_decide rejects an invalid space_id with invalid_input", async () => {
    const result = await call("_proposal_decide", {
      space_id: INVALID_SPACE,
      proposal_id: "prp:x",
      outcome: "accepted",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("_key_resolve rejects an invalid space_id with invalid_input", async () => {
    const result = await call("_key_resolve", { space_id: INVALID_SPACE, key: "A1" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("resource read rejects an invalid space_id with an invalid_input MCP error", async () => {
    await expect(client.readResource({ uri: "fathom://scene/not-a-valid-space" })).rejects.toThrow(
      /invalid_input/,
    );
  });
});

describe("T1: payload and patch validation", () => {
  it("rejects a malformed propose payload with invalid_payload and leaves the scene unchanged", async () => {
    const spaceId = "page:hardening-payload";
    const before = seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:brainstorm",
      // malformed: input is missing semantic_type and provenance
      payload: { category: "nodes", input: { title: "A2" } },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_payload");
    const after = getScene(scenesDir, spaceId);
    expect(after.semantic_layer.agent_actions).toHaveLength(0);
    expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
  });

  it("rejects a malformed decision patch with invalid_payload and leaves the proposal pending", async () => {
    const spaceId = "page:hardening-patch";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Rename",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "proposed" } },
    });
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "modified",
      actor: "operator",
      patch: { title: 42 }, // malformed: title must be a string
    });
    expect(decided.isError).toBe(true);
    expect(textOf(decided)).toContain("invalid_payload");
    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.agent_actions[0].state).toBe("pending");
    expect(final.semantic_layer.nodes.find((n) => n.id === nodeId)!.title).toBe("Captura de contexto");
  });
});

describe("T1: resource listing robustness", () => {
  it("skips an undecodable filename and still lists valid scenes", async () => {
    const strayFile = join(scenesDir, "%E0%A4%A.json");
    writeFileSync(strayFile, "{}", "utf8");

    try {
      const { resources } = await client.listResources();
      const uris = resources.map((r) => r.uri);
      // the bad entry is skipped, valid scenes are still listed, no throw
      expect(uris).not.toContain("fathom://scene/%E0%A4%A");
      expect(uris).toContain("fathom://scene/page:mcp-contract");
      expect(resources.length).toBeGreaterThan(0);
    } finally {
      // Isolation: remove the injected file in this test's own cleanup so it
      // can never leak into later tests sharing the fixture dir.
      rmSync(strayFile, { force: true });
    }
    // Proof of isolation: the file is gone, so no later test can see it.
    expect(existsSync(strayFile)).toBe(false);
  });
});

describe("T1: concurrent proposals", () => {
  it("two concurrent _scene_propose calls on the same space both persist", async () => {
    const spaceId = "page:hardening-concurrent";
    seed(spaceId);
    const [r1, r2] = await Promise.all([
      call("_scene_propose", {
        space_id: spaceId,
        change_kind: "create",
        target: "A2",
        preview: "Create A2",
        origin: "agent:brainstorm",
        payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
      }),
      call("_scene_propose", {
        space_id: spaceId,
        change_kind: "create",
        target: "A3",
        preview: "Create A3",
        origin: "agent:brainstorm",
        payload: { category: "nodes", input: { semantic_type: "concept", title: "A3", provenance: HUMAN, key: "A3" } },
      }),
    ]);
    expect(r1.isError).toBeFalsy();
    expect(r2.isError).toBeFalsy();
    const after = getScene(scenesDir, spaceId);
    expect(after.semantic_layer.agent_actions).toHaveLength(2);
    expect(after.semantic_layer.agent_actions.every((a) => a.state === "pending")).toBe(true);
    const ids = after.semantic_layer.agent_actions.map((a) => a.proposal_id);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("T1: failed decisions and rejected proposals leave the scene intact", () => {
  it("a decision failing with unsupported_change_kind leaves the proposal pending and content unchanged", async () => {
    const spaceId = "page:hardening-unsupported";
    const before = seed(spaceId);
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "split",
      target: "A1",
      preview: "Split A1 in two",
      origin: "agent:architect",
      payload: { note: "split A1 into A1 and a new node" },
    });
    expect(proposed.isError).toBeFalsy();
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBe(true);
    expect(textOf(decided)).toContain("unsupported_change_kind");
    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.agent_actions).toHaveLength(1);
    expect(final.semantic_layer.agent_actions[0].state).toBe("pending");
    expect(final.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(final.visual_layer).toEqual(before.visual_layer);
  });

  it("a proposal with an unknown target is rejected and leaves the scene unchanged with no new pending action", async () => {
    const spaceId = "page:hardening-unknown-target";
    const before = seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Rename",
      origin: "agent:architect",
      payload: { element_id: "el:does-not-exist", patch: { title: "x" } },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_target");
    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.agent_actions).toHaveLength(0);
    expect(final.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
  });
});

describe("T1: resource round-trip for pattern-valid special space_ids", () => {
  it("round-trips page:my-space and xspace:my-space-2 through list and read", async () => {
    seed("page:my-space");
    seed("xspace:my-space-2");
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain("fathom://scene/page:my-space");
    expect(uris).toContain("fathom://scene/xspace:my-space-2");

    for (const spaceId of ["page:my-space", "xspace:my-space-2"]) {
      const result = await client.readResource({ uri: `fathom://scene/${spaceId}` });
      const content = result.contents[0] as { text?: string };
      const scene = JSON.parse(content.text ?? "") as Scene;
      expect(scene.space_id).toBe(spaceId);
      expect(scene).toEqual(getScene(scenesDir, spaceId));
    }
  });
});

// ---------------------------------------------------------------------------
// Advisory follow-up of the approved review of commit 8298153 (review lineage
// review-5f04a3699fb9f28a): resource-listing filter for pattern-invalid names,
// strict payload schemas (extra keys, record-only kinds), scenesDir resolution
// precedence and the concurrent-proposal invariant.
// ---------------------------------------------------------------------------

describe("resource listing: pattern-invalid scene filenames are skipped", () => {
  it("skips a .json file whose decoded name is outside the space_id pattern", async () => {
    // Well-formed JSON, but the filename carries no page:/xspace: prefix, so it
    // is outside SPACE_ID_PATTERN and must never be advertised by resources/list.
    const strayFile = join(scenesDir, "bad-id.json");
    writeFileSync(strayFile, "{}", "utf8");

    try {
      const { resources } = await client.listResources();
      const uris = resources.map((r) => r.uri);
      expect(uris).not.toContain("fathom://scene/bad-id");
      expect(uris).toContain("fathom://scene/page:mcp-contract");

      // The valid scene stays listed and readable through the resource path.
      const result = await client.readResource({ uri: "fathom://scene/page:mcp-contract" });
      const content = result.contents[0] as { mimeType?: string; text?: string };
      expect(content.mimeType).toBe("application/json");
      const scene = JSON.parse(content.text ?? "") as Scene;
      expect(scene.space_id).toBe("page:mcp-contract");
    } finally {
      // Isolation (R3-001): remove the injected stray file in this test's own
      // cleanup so it can never leak into later tests sharing the fixture dir.
      rmSync(strayFile, { force: true });
    }
    // Proof of isolation: the file is gone, so no later test can see it.
    expect(existsSync(strayFile)).toBe(false);
  });
});

describe("strict payload schemas: extra keys and record-only kinds", () => {
  it("rejects an extra unknown key in a create payload with invalid_payload and leaves the scene unchanged", async () => {
    const spaceId = "page:strict-extra-key";
    const before = seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:brainstorm",
      // extra_key is outside the ProposalPayloadCreate shape (strict schema)
      payload: {
        category: "nodes",
        input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" },
        extra_key: "not part of the contract",
      },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_payload");
    const after = getScene(scenesDir, spaceId);
    expect(after.semantic_layer.agent_actions).toHaveLength(0);
    expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(after.visual_layer).toEqual(before.visual_layer);
  });

  it("accepts split/merge as record-only pending proposals; deciding one errors unsupported_change_kind", async () => {
    const spaceId = "page:record-only";
    const before = seed(spaceId);
    const recordPayloads: Record<string, Record<string, unknown>> = {
      split: { note: "split A1 into two nodes" },
      merge: { note: "merge A1 with a new node" },
    };
    for (const [changeKind, payload] of Object.entries(recordPayloads)) {
      const proposed = await call("_scene_propose", {
        space_id: spaceId,
        change_kind: changeKind,
        target: "A1",
        preview: `Record-only ${changeKind}`,
        origin: "agent:architect",
        payload,
      });
      expect(proposed.isError, `${changeKind} must be accepted as record-only`).toBeFalsy();
      const body = jsonOf<ProposeBody>(proposed);
      expect(body.state).toBe("pending");
      expect(body.change_kind).toBe(changeKind);

      // Record-only kinds cannot be applied: deciding one with accepted maps to
      // unsupported_change_kind and leaves the proposal pending.
      const decided = await call("_proposal_decide", {
        space_id: spaceId,
        proposal_id: body.proposal_id,
        outcome: "accepted",
        actor: "operator",
      });
      expect(decided.isError, `${changeKind} decision must be unsupported`).toBe(true);
      expect(textOf(decided)).toContain("unsupported_change_kind");
    }
    const after = getScene(scenesDir, spaceId);
    expect(after.semantic_layer.agent_actions).toHaveLength(2);
    expect(after.semantic_layer.agent_actions.every((a) => a.state === "pending")).toBe(true);
    expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(after.visual_layer).toEqual(before.visual_layer);
  });

  it("treats integrate as a board-level kind: malformed payload rejected at propose time, acceptance routes to board_level_apply_required", async () => {
    const spaceId = "page:integrate-kind";
    const before = seed(spaceId);

    // v0.2: integrate is no longer record-only; its payload is validated at
    // propose time (source_space_id + element_keys).
    const malformed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "integrate",
      target: "A1",
      preview: "Integrate with a malformed payload",
      origin: "agent:architect",
      payload: { note: "no structured payload" },
    });
    expect(malformed.isError).toBe(true);
    expect(textOf(malformed)).toContain("invalid_payload");

    // A well-formed payload proposes pending ...
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "integrate",
      target: "A1",
      preview: "Integrate the child's A1",
      origin: "agent:architect",
      payload: { source_space_id: "xspace:child", element_keys: ["A1"] },
    });
    expect(proposed.isError).toBeFalsy();
    const body = jsonOf<ProposeBody>(proposed);
    expect(body.state).toBe("pending");
    expect(body.change_kind).toBe("integrate");

    // ... but acceptance cannot be applied scene-pure: it routes to the
    // board-level applier (consolidate) and the proposal stays pending.
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: body.proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBe(true);
    expect(textOf(decided)).toContain("board_level_apply_required");

    const after = getScene(scenesDir, spaceId);
    expect(after.semantic_layer.agent_actions).toHaveLength(1);
    expect(after.semantic_layer.agent_actions[0].state).toBe("pending");
    expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(after.visual_layer).toEqual(before.visual_layer);
  });

  it("accepts board-level derive_space/discard_branch payloads as pending proposals and rejects malformed ones", async () => {
    const spaceId = "page:board-level-kinds";
    seed(spaceId);
    const derived = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "derive_space",
      target: "A1",
      preview: "Derive an exploration space",
      origin: "agent:architect",
      payload: {
        from_space_id: "page:board-level-kinds",
        space_id: "xspace:child",
        title: "Child",
        label: "derives from A1",
        element_keys: ["A1"],
      },
    });
    expect(derived.isError).toBeFalsy();
    expect(jsonOf<ProposeBody>(derived).state).toBe("pending");

    const discarded = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "discard_branch",
      target: "brn:x",
      preview: "Discard a branch",
      origin: "agent:architect",
      payload: { branch_id: "brn:x" },
    });
    expect(discarded.isError).toBeFalsy();
    expect(jsonOf<ProposeBody>(discarded).state).toBe("pending");

    // malformed board-level payload: rejected at the boundary, nothing recorded
    const malformed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "derive_space",
      target: "A1",
      preview: "Malformed derive",
      origin: "agent:architect",
      payload: { from_space_id: "page:board-level-kinds", space_id: "xspace:child" },
    });
    expect(malformed.isError).toBe(true);
    expect(textOf(malformed)).toContain("invalid_payload");

    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.agent_actions).toHaveLength(2);
    expect(final.semantic_layer.agent_actions.every((a) => a.state === "pending")).toBe(true);
  });
});

describe("scenesDir resolution precedence (option > FATHOM_SCENES_DIR > ./scenes)", () => {
  let savedEnv: string | undefined;
  let envDir: string;
  let optionDir: string;
  let cwdDir: string;
  let prevCwd: string;
  const connectedClients: Client[] = [];
  const connectedServers: McpServer[] = [];

  beforeEach(() => {
    savedEnv = process.env.FATHOM_SCENES_DIR;
    envDir = mkdtempSync(join(tmpdir(), "fathom-mcp-envdir-"));
    optionDir = mkdtempSync(join(tmpdir(), "fathom-mcp-optiondir-"));
    cwdDir = mkdtempSync(join(tmpdir(), "fathom-mcp-cwddir-"));
    prevCwd = process.cwd();
  });

  afterEach(async () => {
    // Restore cwd first: a test may have chdir'd into cwdDir.
    process.chdir(prevCwd);
    if (savedEnv === undefined) {
      delete process.env.FATHOM_SCENES_DIR;
    } else {
      process.env.FATHOM_SCENES_DIR = savedEnv;
    }
    for (const c of connectedClients) await c.close();
    for (const s of connectedServers) await s.close();
    connectedClients.length = 0;
    connectedServers.length = 0;
    rmSync(envDir, { recursive: true, force: true });
    rmSync(optionDir, { recursive: true, force: true });
    rmSync(cwdDir, { recursive: true, force: true });
  });

  async function connectFresh(server: McpServer): Promise<Client> {
    connectedServers.push(server);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const localClient = new Client({ name: "fathom-mcp-scenesdir", version: "0.0.0" });
    await Promise.all([localClient.connect(clientTransport), server.connect(serverTransport)]);
    connectedClients.push(localClient);
    return localClient;
  }

  async function localCall(
    localClient: Client,
    name: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    return (await localClient.callTool({ name, arguments: args })) as CallToolResult;
  }

  it("reads scenes from FATHOM_SCENES_DIR when the factory option is omitted", async () => {
    process.env.FATHOM_SCENES_DIR = envDir;
    saveScene(envDir, createScene("page:from-env"));
    const localClient = await connectFresh(createFathomMcpServer());

    const found = await localCall(localClient, "_scene_get", { space_id: "page:from-env" });
    expect(found.isError).toBeFalsy();
    expect(jsonOf<Scene>(found).space_id).toBe("page:from-env");

    const { resources } = await localClient.listResources();
    expect(resources.map((r) => r.uri)).toContain("fathom://scene/page:from-env");

    // The option-less server reads only the env dir, never another directory.
    saveScene(optionDir, createScene("page:from-option-dir"));
    const missing = await localCall(localClient, "_scene_get", { space_id: "page:from-option-dir" });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("scene_not_found");
  });

  it("the explicit option wins over a different FATHOM_SCENES_DIR", async () => {
    process.env.FATHOM_SCENES_DIR = envDir;
    saveScene(envDir, createScene("page:from-env"));
    saveScene(optionDir, createScene("page:from-option"));
    const localClient = await connectFresh(createFathomMcpServer({ scenesDir: optionDir }));

    const found = await localCall(localClient, "_scene_get", { space_id: "page:from-option" });
    expect(found.isError).toBeFalsy();
    expect(jsonOf<Scene>(found).space_id).toBe("page:from-option");

    const missing = await localCall(localClient, "_scene_get", { space_id: "page:from-env" });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("scene_not_found");

    const { resources } = await localClient.listResources();
    const uris = resources.map((r) => r.uri);
    expect(uris).toContain("fathom://scene/page:from-option");
    expect(uris).not.toContain("fathom://scene/page:from-env");
  });

  it("falls back to ./scenes relative to the current working directory", async () => {
    // Default tier (R3-002a): no option and no FATHOM_SCENES_DIR, so
    // resolveScenesDir yields "./scenes", resolved against the process cwd
    // at read time.
    delete process.env.FATHOM_SCENES_DIR;
    const scenesUnderCwd = join(cwdDir, "scenes");
    saveScene(scenesUnderCwd, createScene("page:from-default"));
    process.chdir(cwdDir);
    try {
      const localClient = await connectFresh(createFathomMcpServer());

      const found = await localCall(localClient, "_scene_get", { space_id: "page:from-default" });
      expect(found.isError).toBeFalsy();
      expect(jsonOf<Scene>(found).space_id).toBe("page:from-default");

      const { resources } = await localClient.listResources();
      expect(resources.map((r) => r.uri)).toContain("fathom://scene/page:from-default");

      // The default-tier server reads <cwd>/scenes only: the shared absolute
      // fixture directory is not visible from it.
      const missing = await localCall(localClient, "_scene_get", { space_id: "page:mcp-contract" });
      expect(missing.isError).toBe(true);
      expect(textOf(missing)).toContain("scene_not_found");
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("treats a set-but-missing FATHOM_SCENES_DIR as an empty scene listing and scene_not_found", async () => {
    // Deterministic behavior pinned from server.ts (R3-002b, updated for
    // v0.2): the readdirSync on a missing directory is caught, so no scene
    // resources are listed (the static fathom://board resource is always
    // advertised); getScene maps the absent scene file to the typed
    // scene_not_found error envelope.
    const missingDir = join(cwdDir, "absent-scenes");
    expect(existsSync(missingDir)).toBe(false);
    process.env.FATHOM_SCENES_DIR = missingDir;
    const localClient = await connectFresh(createFathomMcpServer());

    const { resources } = await localClient.listResources();
    expect(resources.map((r) => r.uri)).toEqual(["fathom://board"]);

    const missing = await localCall(localClient, "_scene_get", { space_id: "page:absent" });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("scene_not_found");

    // The server keeps serving after the miss.
    const { tools } = await localClient.listTools();
    expect(tools).toHaveLength(FROZEN_TOOLS.length);
  });
});

describe("concurrent proposal invariant", () => {
  it("N concurrent _scene_propose calls on the same space all persist with distinct proposal ids", async () => {
    const spaceId = "page:concurrent-n";
    seed(spaceId);
    const N = 6;
    // Instrument the calls (R3-003): the wrapped updateScene (vi.mock above)
    // records max concurrent in-flight calls; while armed its latch holds the
    // first caller until a second one is in flight, with a timeout fallback.
    concurrencyProbe.reset();
    concurrencyProbe.arm();
    let results: CallToolResult[] = [];
    let observedMaxConcurrency = 0;
    try {
      results = await Promise.all(
        Array.from({ length: N }, (_, i) =>
          call("_scene_propose", {
            space_id: spaceId,
            change_kind: "create",
            target: `A${i + 2}`,
            preview: `Create A${i + 2}`,
            origin: "agent:brainstorm",
            payload: {
              category: "nodes",
              input: {
                semantic_type: "concept",
                title: `A${i + 2}`,
                provenance: HUMAN,
                key: `A${i + 2}`,
              },
            },
          }),
        ),
      );
      observedMaxConcurrency = concurrencyProbe.maxInFlight;
    } finally {
      concurrencyProbe.reset();
    }
    // The calls actually interleaved: at least two updateScene calls were in
    // flight at the same time, not merely serialized on the store lock.
    expect(observedMaxConcurrency).toBeGreaterThanOrEqual(2);
    for (const [i, r] of results.entries()) {
      expect(r.isError, `concurrent propose ${i} must succeed`).toBeFalsy();
    }
    const bodies = results.map((r) => jsonOf<ProposeBody>(r));
    expect(new Set(bodies.map((b) => b.proposal_id)).size).toBe(N);

    const after = getScene(scenesDir, spaceId);
    expect(after.semantic_layer.agent_actions).toHaveLength(N);
    expect(after.semantic_layer.agent_actions.every((a) => a.state === "pending")).toBe(true);
    const storedIds = new Set(after.semantic_layer.agent_actions.map((a) => a.proposal_id));
    expect(storedIds.size).toBe(N);
    for (const b of bodies) {
      expect(storedIds.has(b.proposal_id)).toBe(true);
    }
  });

  it("a _proposal_decide interleaved with concurrent _scene_propose calls records every proposal", async () => {
    const spaceId = "page:concurrent-interleaved";
    seed(spaceId);
    const first = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:brainstorm",
      payload: {
        category: "nodes",
        input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" },
      },
    });
    expect(first.isError).toBeFalsy();
    const firstId = jsonOf<ProposeBody>(first).proposal_id;

    const N = 6;
    const [decided, ...proposed] = await Promise.all([
      call("_proposal_decide", {
        space_id: spaceId,
        proposal_id: firstId,
        outcome: "accepted",
        actor: "operator",
        rationale: "interleaved decision",
      }),
      ...Array.from({ length: N }, (_, i) =>
        call("_scene_propose", {
          space_id: spaceId,
          change_kind: "create",
          target: `A${i + 3}`,
          preview: `Create A${i + 3}`,
          origin: "agent:brainstorm",
          payload: {
            category: "nodes",
            input: {
              semantic_type: "concept",
              title: `A${i + 3}`,
              provenance: HUMAN,
              key: `A${i + 3}`,
            },
          },
        }),
      ),
    ]);

    expect(decided.isError).toBeFalsy();
    const decision = jsonOf<DecisionBody>(decided);
    expect(decision.proposal_id).toBe(firstId);
    expect(decision.state).toBe("accepted");

    for (const [i, r] of proposed.entries()) {
      expect(r.isError, `interleaved propose ${i} must succeed`).toBeFalsy();
    }

    const after = getScene(scenesDir, spaceId);
    // Every proposal is recorded: the decided one plus the concurrent ones.
    expect(after.semantic_layer.agent_actions).toHaveLength(N + 1);
    const ids = after.semantic_layer.agent_actions.map((a) => a.proposal_id);
    expect(new Set(ids).size).toBe(N + 1);
    const decidedAction = after.semantic_layer.agent_actions.find(
      (a) => a.proposal_id === firstId,
    );
    expect(decidedAction?.state).toBe("accepted");
    expect(decidedAction?.decision?.outcome).toBe("accepted");
    // The concurrent proposals stayed pending; the accepted decision applied exactly one element.
    expect(after.semantic_layer.agent_actions.filter((a) => a.state === "pending")).toHaveLength(N);
    expect(after.semantic_layer.nodes).toHaveLength(2); // A1 + A2
  });
});

describe("T1: actor is required and non-empty", () => {
  it("rejects an empty or blank actor with invalid_input", async () => {
    const spaceId = "page:hardening-actor";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Rename",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "x" } },
    });
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;

    for (const actor of ["", "   ", "\t\n"]) {
      const decided = await call("_proposal_decide", {
        space_id: spaceId,
        proposal_id: proposalId,
        outcome: "accepted",
        actor,
      });
      expect(decided.isError, `actor '${actor}' must be rejected`).toBe(true);
      expect(textOf(decided)).toContain("invalid_input");
    }
    // no decision was recorded: the proposal is still pending
    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.agent_actions[0].state).toBe("pending");
  });
});

// ---------------------------------------------------------------------------
// T3 v0.2 (odd/tasks/fathom-core-v0.2.md, «Superficie MCP 0.2.0»): the
// fathom://board resource and the board tools (_board_get, _space_derive,
// _branch_create, _branch_verdict, _session_open, _session_update,
// _context_build, _result_record, _result_decide, _adapter_add,
// _adapter_remove). Board mutations go through updateBoard inside scenesDir;
// every tool is checked happy path + error paths, and mutations are proven to
// persist across calls.
// ---------------------------------------------------------------------------

/** Add a space to the shared board fixture (idempotent), for tests that need a board space without a scene. */
function addBoardSpace(space: Space): void {
  const board = getBoard(scenesDir);
  if (board.spaces.some((s) => s.space_id === space.space_id)) return;
  board.spaces.push(space);
  saveBoard(scenesDir, board);
}

/** Ensure a harness adapter exists on the board (via _adapter_add), for session fixtures. */
async function ensureAdapter(adapterId: string, kind: AdapterKind = "mcp"): Promise<void> {
  const board = getBoard(scenesDir);
  if (board.harness_adapters.some((a) => a.adapter_id === adapterId)) return;
  const result = await call("_adapter_add", {
    adapter_id: adapterId,
    kind,
    endpoint: `http://localhost:9/${encodeURIComponent(adapterId)}`,
    capabilities: ["test"],
    owner: "operator",
  });
  expect(result.isError, `fixture adapter ${adapterId} must register`).toBeFalsy();
}

/** Open a fresh session on page:mcp-contract over A1 and return its session_id. */
async function openSessionFixture(adapterId = "adp:fixture"): Promise<string> {
  await ensureAdapter(adapterId);
  const result = await call("_session_open", {
    adapter_id: adapterId,
    originating_space_id: "page:mcp-contract",
    scope_keys: ["A1"],
    goal: "fixture session",
  });
  expect(result.isError, "fixture session must open").toBeFalsy();
  return jsonOf<{ session: WorkSession }>(result).session.session_id;
}

/**
 * Open a session and move it to `running` (v0.3: recordResult requires a
 * running or completed session), returning its session_id.
 */
async function openRunningSessionFixture(adapterId = "adp:fixture"): Promise<string> {
  const sessionId = await openSessionFixture(adapterId);
  const running = await call("_session_update", { session_id: sessionId, state: "running" });
  expect(running.isError, "fixture session must reach running").toBeFalsy();
  return sessionId;
}

describe("resource fathom://board", () => {
  it("is advertised by resources/list", async () => {
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain("fathom://board");
  });

  it("reads the board document as application/json", async () => {
    const result = await client.readResource({ uri: "fathom://board" });
    expect(result.contents).toHaveLength(1);
    const content = result.contents[0] as { mimeType?: string; text?: string };
    expect(content.mimeType).toBe("application/json");
    const board = JSON.parse(content.text ?? "") as Board;
    expect(board.board_id).toBe("board:main");
    expect(board.schema_version).toBe("0.3.0");
    expect(board).toEqual(getBoard(scenesDir));
  });
});

describe("_board_get", () => {
  it("returns the board document as JSON", async () => {
    const result = await call("_board_get", {});
    expect(result.isError).toBeFalsy();
    const board = jsonOf<Board>(result);
    expect(board.board_id).toBe("board:main");
    expect(board.schema_version).toBe("0.3.0");
    expect(board.spaces.some((s) => s.space_id === "page:mcp-contract")).toBe(true);
    expect(board).toEqual(getBoard(scenesDir));
  });
});

describe("board tools without a board document", () => {
  let emptyDir: string;
  let emptyServer: McpServer;
  let emptyClient: Client;

  beforeAll(async () => {
    emptyDir = mkdtempSync(join(tmpdir(), "fathom-mcp-noboard-"));
    emptyServer = createFathomMcpServer({ scenesDir: emptyDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    emptyClient = new Client({ name: "fathom-mcp-noboard", version: "0.0.0" });
    await Promise.all([emptyClient.connect(clientTransport), emptyServer.connect(serverTransport)]);
  });

  afterAll(async () => {
    await emptyClient.close();
    await emptyServer.close();
    rmSync(emptyDir, { recursive: true, force: true });
  });

  it("fathom://board read maps a missing board to an MCP error without crashing", async () => {
    await expect(emptyClient.readResource({ uri: "fathom://board" })).rejects.toThrow(
      /board_not_found/,
    );
    // the server keeps serving after the miss
    const { tools } = await emptyClient.listTools();
    expect(tools).toHaveLength(FROZEN_TOOLS.length);
  });

  it("_board_get maps a missing board to a board_not_found tool error", async () => {
    const result = (await emptyClient.callTool({
      name: "_board_get",
      arguments: {},
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("board_not_found");
  });

  it("_inbox_list maps a missing board to a board_not_found tool error", async () => {
    const result = (await emptyClient.callTool({
      name: "_inbox_list",
      arguments: {},
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("board_not_found");
  });

  it("every mutating board tool maps a missing board to a typed board_not_found envelope, never a crash", async () => {
    const sampleArgs: Record<string, Record<string, unknown>> = {
      _adapter_add: { adapter_id: "adp:sweep", kind: "mcp", endpoint: "http://localhost:9" },
      _adapter_remove: { adapter_id: "adp:sweep" },
      _branch_create: { space_id: "page:sweep", label: "sweep branch" },
      _branch_verdict: { branch_id: "brn:sweep", verdict: "kept", actor: "operator" },
      _result_record: { session_id: "ses:sweep", kind: "code", summary: "sweep result" },
      _result_decide: { result_id: "res:sweep", outcome: "accepted", actor: "operator" },
      _session_update: { session_id: "ses:sweep", state: "running" },
      _session_question: { session_id: "ses:sweep", prompt: "sweep?" },
      _session_answer: { session_id: "ses:sweep", answer: "sweep" },
    };
    for (const name of Object.keys(sampleArgs)) {
      const result = (await emptyClient.callTool({
        name,
        arguments: sampleArgs[name],
      })) as CallToolResult;
      expect(result.isError, `${name} must error without a board`).toBe(true);
      expect(textOf(result), `${name} must report board_not_found`).toContain("board_not_found");
    }
    // the server keeps serving the frozen surface
    const { tools } = await emptyClient.listTools();
    expect(tools).toHaveLength(FROZEN_TOOLS.length);
  });

  it("scene-loading board tools map a missing store to typed scene errors, never a crash", async () => {
    const sampleArgs: Record<string, Record<string, unknown>> = {
      _space_derive: {
        from_space_id: "page:sweep-parent",
        space_id: "xspace:sweep-child",
        title: "Sweep",
        element_keys: ["A1"],
        label: "sweep",
      },
      _session_open: {
        adapter_id: "adp:sweep",
        originating_space_id: "page:sweep-parent",
        scope_keys: ["A1"],
        goal: "sweep",
      },
      _context_build: { space_id: "page:sweep-parent", scope_keys: ["A1"] },
      _comment_propose: {
        space_id: "page:sweep-parent",
        comment_id: "el:sweep-comment",
        change_kind: "modify",
        payload: { element_id: "el:x", patch: { title: "x" } },
      },
      _batch_list: { space_id: "page:sweep-parent", batch_id: "btc:sweep" },
    };
    for (const name of Object.keys(sampleArgs)) {
      const result = (await emptyClient.callTool({
        name,
        arguments: sampleArgs[name],
      })) as CallToolResult;
      expect(result.isError, `${name} must error without a scene store`).toBe(true);
      expect(textOf(result), `${name} must report scene_not_found`).toContain("scene_not_found");
    }
  });
});

describe("_space_create (v0.4 primary spaces)", () => {
  it("creates a primary space on the board and its empty scene file", async () => {
    const spaceId = "page:create-primary";
    const result = await call("_space_create", { space_id: spaceId, title: "Created primary" });
    expect(result.isError).toBeFalsy();
    const space = jsonOf<Space>(result);
    expect(space.space_id).toBe(spaceId);
    expect(space.kind).toBe("primary");
    expect(space.title).toBe("Created primary");
    expect(space.status).toBe("open");
    // the empty scene file exists at the new id
    const scene = getScene(scenesDir, spaceId);
    expect(scene.space_id).toBe(spaceId);
    expect(scene.schema_version).toBe("0.7.0");
    expect(scene.semantic_layer.nodes).toHaveLength(0);
    // the board gained the primary space entry
    const board = getBoard(scenesDir);
    const entry = board.spaces.find((s) => s.space_id === spaceId);
    expect(entry).toBeDefined();
    expect(entry!.kind).toBe("primary");
    expect(entry!.status).toBe("open");
    expect(entry!.title).toBe("Created primary");
  });

  it("rejects an xspace target with invalid_space_id and the deriveSpace guidance", async () => {
    const result = await call("_space_create", { space_id: "xspace:should-derive", title: "Not a primary" });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("invalid_space_id");
    expect(text).toContain("deriveSpace");
    // no stale scene file, no board entry
    expect(existsSync(sceneFilePath(scenesDir, "xspace:should-derive"))).toBe(false);
    expect(getBoard(scenesDir).spaces.some((s) => s.space_id === "xspace:should-derive")).toBe(false);
  });

  it("maps a duplicate id to duplicate_space", async () => {
    const spaceId = "page:create-dup";
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Existing primary", status: "open" });
    // no scene file for this id: the board rejects the duplicate after the
    // exclusive scene-file step and the cleanup leaves no stale file behind
    const result = await call("_space_create", { space_id: spaceId, title: "Duplicate" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("duplicate_space");
    expect(existsSync(sceneFilePath(scenesDir, spaceId))).toBe(false);
  });

  it("rejects an existing scene file with scene_exists without overwriting it", async () => {
    const spaceId = "page:create-exists";
    seed(spaceId); // a stored scene already sits at the target id
    const beforeBytes = readFileSync(sceneFilePath(scenesDir, spaceId));
    const result = await call("_space_create", { space_id: spaceId, title: "Would overwrite" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_exists");
    expect(readFileSync(sceneFilePath(scenesDir, spaceId))).toEqual(beforeBytes);
    expect(getBoard(scenesDir).spaces.some((s) => s.space_id === spaceId)).toBe(false);
  });

  it("maps a missing board to board_not_found and cleans up only the file this call created", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-mcp-create-noboard-"));
    const orphanServer = createFathomMcpServer({ scenesDir: dir });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const orphanClient = new Client({ name: "fathom-mcp-create-noboard", version: "0.0.0" });
    try {
      // an unrelated scene file in the same directory must survive the cleanup
      saveScene(dir, createScene("page:create-keep-me"));
      await Promise.all([orphanClient.connect(ct), orphanServer.connect(st)]);
      const result = (await orphanClient.callTool({
        name: "_space_create",
        arguments: { space_id: "page:create-orphan", title: "Orphan" },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("board_not_found");
      // the file this call created is gone; the unrelated one is untouched
      expect(existsSync(sceneFilePath(dir, "page:create-orphan"))).toBe(false);
      expect(existsSync(sceneFilePath(dir, "page:create-keep-me"))).toBe(true);
      // the server keeps serving the frozen surface
      const { tools } = await orphanClient.listTools();
      expect(tools).toHaveLength(FROZEN_TOOLS.length);
    } finally {
      await orphanClient.close();
      await orphanServer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an invalid space_id before touching the filesystem (v0.5)", async () => {
    // v0.5 (odd/tasks/fathom-core-v0.5.md): the space_id grammar is validated
    // before any filesystem access — an invalid id never creates a scene
    // file, and the envelope matches createPrimarySpace's own code.
    const spaceId = "not-a-valid-space";
    const result = await call("_space_create", { space_id: spaceId, title: "Invalid grammar" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_space_id");
    // no file for the rejected id anywhere in the scenes dir, no board entry
    expect(existsSync(sceneFilePath(scenesDir, spaceId))).toBe(false);
    expect(getBoard(scenesDir).spaces.some((s) => s.space_id === spaceId)).toBe(false);
  });

  it("writes the full scene content inside the exclusive open (v0.5)", async () => {
    // v0.5: the exclusive creation writes the full scene content in the same
    // open — the file is never a 0-byte orphan between creation and content.
    const spaceId = "page:create-content";
    const result = await call("_space_create", { space_id: spaceId, title: "Content in one open" });
    expect(result.isError).toBeFalsy();
    const raw = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    expect(raw.length).toBeGreaterThan(0);
    const stored = JSON.parse(raw) as Scene;
    expect(stored.space_id).toBe(spaceId);
    expect(stored.schema_version).toBe("0.7.0");
    expect(stored.semantic_layer.nodes).toHaveLength(0);
  });
});

describe("_space_derive", () => {
  it("derives an exploration space with its derivation link and empty scene", async () => {
    const result = await call("_space_derive", {
      from_space_id: "page:mcp-contract",
      space_id: "xspace:derive-main",
      title: "Derivation main",
      element_keys: ["a1"],
      label: "derives from the capture",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ space: Space; derivation_link: DerivationLink }>(result);
    expect(body.space.space_id).toBe("xspace:derive-main");
    expect(body.space.kind).toBe("exploration");
    expect(body.space.parent_space_id).toBe("page:mcp-contract");
    expect(body.space.title).toBe("Derivation main");
    expect(body.space.status).toBe("open");
    expect(body.derivation_link.derivation_id).toMatch(/^drv:/);
    expect(body.derivation_link.from_space_id).toBe("xspace:derive-main");
    expect(body.derivation_link.to_space_id).toBe("page:mcp-contract");
    expect(body.derivation_link.to_element_keys).toEqual(["A1"]);
    expect(body.derivation_link.label).toBe("derives from the capture");

    // the mutation persists on the board and the empty scene file exists
    const board = getBoard(scenesDir);
    expect(board.spaces.some((s) => s.space_id === "xspace:derive-main")).toBe(true);
    expect(
      board.derivation_links.some((l) => l.derivation_id === body.derivation_link.derivation_id),
    ).toBe(true);
    const scene = getScene(scenesDir, "xspace:derive-main");
    expect(scene.schema_version).toBe("0.7.0");
    expect(scene.space_id).toBe("xspace:derive-main");
    expect(scene.semantic_layer.nodes).toHaveLength(0);
  });

  it("deduplicates case-variant element keys into one stable key", async () => {
    const result = await call("_space_derive", {
      from_space_id: "page:mcp-contract",
      space_id: "xspace:derive-dedup",
      title: "Derivation dedup",
      element_keys: ["A1", "a1"],
      label: "dedup label",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ derivation_link: DerivationLink }>(result);
    expect(body.derivation_link.to_element_keys).toEqual(["A1"]);
  });

  it("rejects an invalid space_id with invalid_input before any write", async () => {
    const result = await call("_space_derive", {
      from_space_id: "page:mcp-contract",
      space_id: "not-a-valid-space",
      title: "x",
      element_keys: ["A1"],
      label: "l",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    const board = getBoard(scenesDir);
    expect(board.spaces.some((s) => s.space_id === "not-a-valid-space")).toBe(false);
    // v0.5: the grammar is validated before any filesystem access — no scene
    // file was created for the rejected id
    expect(existsSync(sceneFilePath(scenesDir, "not-a-valid-space"))).toBe(false);
  });

  it("rejects a non-xspace target id with invalid_space_id", async () => {
    const result = await call("_space_derive", {
      from_space_id: "page:mcp-contract",
      space_id: "page:derive-page",
      title: "x",
      element_keys: ["A1"],
      label: "l",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_space_id");
    // v0.5: the xspace grammar is validated before any filesystem access —
    // no scene file was created for the rejected id
    expect(existsSync(sceneFilePath(scenesDir, "page:derive-page"))).toBe(false);
  });

  it("maps a parent scene that is not on the board to unknown_space", async () => {
    // a scene file exists for this space, but the board does not know it
    seed("page:unboarded");
    const result = await call("_space_derive", {
      from_space_id: "page:unboarded",
      space_id: "xspace:derive-orphan",
      title: "x",
      element_keys: ["A1"],
      label: "l",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_space");
  });

  it("maps an element key that does not resolve in the parent scene to unknown_source_element", async () => {
    const result = await call("_space_derive", {
      from_space_id: "page:mcp-contract",
      space_id: "xspace:derive-badkey",
      title: "x",
      element_keys: ["Z9"],
      label: "l",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_source_element");
  });

  it("rejects empty element_keys with invalid_input", async () => {
    const result = await call("_space_derive", {
      from_space_id: "page:mcp-contract",
      space_id: "xspace:derive-nokeys",
      title: "x",
      element_keys: [],
      label: "l",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("rejects an invalid from_space_id before touching the filesystem (v0.5)", async () => {
    const result = await call("_space_derive", {
      from_space_id: "bogus-id",
      space_id: "xspace:derive-bogus-parent",
      title: "x",
      element_keys: ["A1"],
      label: "l",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    // v0.5: validation runs before any filesystem access — no scene file
    expect(existsSync(sceneFilePath(scenesDir, "xspace:derive-bogus-parent"))).toBe(false);
    expect(
      getBoard(scenesDir).spaces.some((s) => s.space_id === "xspace:derive-bogus-parent"),
    ).toBe(false);
  });

  it("rejects an existing scene file with scene_exists without overwriting (shared helper with _space_create)", async () => {
    // v0.5: both tools share one scene→board creation discipline, so the
    // exclusive-creation semantics are identical: a stored scene at the
    // target id errors scene_exists and its bytes are never touched.
    const spaceId = "xspace:derive-exists";
    seed(spaceId); // a stored scene already sits at the target id
    const beforeBytes = readFileSync(sceneFilePath(scenesDir, spaceId));
    const result = await call("_space_derive", {
      from_space_id: "page:mcp-contract",
      space_id: spaceId,
      title: "Would overwrite",
      element_keys: ["A1"],
      label: "l",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_exists");
    expect(readFileSync(sceneFilePath(scenesDir, spaceId))).toEqual(beforeBytes);
    // the board never gains the space: the exclusive open failed first
    expect(getBoard(scenesDir).spaces.some((s) => s.space_id === spaceId)).toBe(false);
  });

  it("writes the full scene content inside the exclusive open (v0.5)", async () => {
    const spaceId = "xspace:derive-content";
    const result = await call("_space_derive", {
      from_space_id: "page:mcp-contract",
      space_id: spaceId,
      title: "Content in one open",
      element_keys: ["A1"],
      label: "l",
    });
    expect(result.isError).toBeFalsy();
    const raw = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    expect(raw.length).toBeGreaterThan(0);
    const stored = JSON.parse(raw) as Scene;
    expect(stored.space_id).toBe(spaceId);
    expect(stored.schema_version).toBe("0.7.0");
    expect(stored.semantic_layer.nodes).toHaveLength(0);
  });
});

describe("_branch_create", () => {
  it("creates an active branch for a space and persists it", async () => {
    const result = await call("_branch_create", {
      space_id: "page:mcp-contract",
      label: "first branch",
    });
    expect(result.isError).toBeFalsy();
    const branch = jsonOf<Branch>(result);
    expect(branch.branch_id).toMatch(/^brn:/);
    expect(branch.space_id).toBe("page:mcp-contract");
    expect(branch.status).toBe("active");
    expect(branch.label).toBe("first branch");
    const board = getBoard(scenesDir);
    expect(board.branches.some((b) => b.branch_id === branch.branch_id)).toBe(true);
  });

  it("maps an unknown space to unknown_space", async () => {
    const result = await call("_branch_create", { space_id: "page:ghost", label: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_space");
  });

  it("rejects an invalid space_id with invalid_input", async () => {
    const result = await call("_branch_create", { space_id: "not-a-valid-space", label: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });
});

describe("_branch_verdict", () => {
  it("records a human verdict on a branch, one-shot", async () => {
    const created = await call("_branch_create", {
      space_id: "page:mcp-contract",
      label: "verdict target",
    });
    expect(created.isError).toBeFalsy();
    const branchId = jsonOf<Branch>(created).branch_id;

    const decided = await call("_branch_verdict", {
      branch_id: branchId,
      verdict: "kept",
      actor: "operator",
      rationale: "keep this direction",
    });
    expect(decided.isError).toBeFalsy();
    const branch = jsonOf<Branch>(decided);
    expect(branch.branch_id).toBe(branchId);
    expect(branch.verdict).toBe("kept");
    expect(branch.status).toBe("active");
    expect(branch.decision?.actor).toBe("operator");
    expect(branch.decision?.rationale).toBe("keep this direction");
    expect(typeof branch.decision?.timestamp).toBe("string");

    // persists on the board
    const board = getBoard(scenesDir);
    const stored = board.branches.find((b) => b.branch_id === branchId);
    expect(stored?.verdict).toBe("kept");
    expect(stored?.decision?.actor).toBe("operator");

    // verdicts are one-shot: a second verdict is rejected
    const again = await call("_branch_verdict", {
      branch_id: branchId,
      verdict: "discarded",
      actor: "operator",
    });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain("verdict_already_set");
  });

  it("rejects an empty actor with invalid_actor and leaves the branch undecided", async () => {
    const created = await call("_branch_create", {
      space_id: "page:mcp-contract",
      label: "verdict actor",
    });
    const branchId = jsonOf<Branch>(created).branch_id;
    const result = await call("_branch_verdict", {
      branch_id: branchId,
      verdict: "kept",
      actor: "   ",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_actor");
    const board = getBoard(scenesDir);
    expect(board.branches.find((b) => b.branch_id === branchId)?.verdict).toBeUndefined();
  });

  it("maps an unknown branch to unknown_branch", async () => {
    const result = await call("_branch_verdict", {
      branch_id: "brn:ghost",
      verdict: "kept",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_branch");
  });
});

describe("_session_open", () => {
  it("opens a requested session with adapter snapshot and built agent context", async () => {
    await ensureAdapter("adp:session-main");
    const result = await call("_session_open", {
      adapter_id: "adp:session-main",
      originating_space_id: "page:mcp-contract",
      scope_keys: ["A1"],
      goal: "Explore the capture concept",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ session: WorkSession; context: AgentContext }>(result);
    expect(body.session.session_id).toMatch(/^ses:/);
    expect(body.session.state).toBe("requested");
    expect(body.session.harness_adapter_id).toBe("adp:session-main");
    expect(body.session.adapter_snapshot.adapter_id).toBe("adp:session-main");
    expect(body.session.originating_space_id).toBe("page:mcp-contract");
    expect(body.session.scope_keys).toEqual(["A1"]);
    expect(body.session.goal).toBe("Explore the capture concept");
    expect(typeof body.session.created_at).toBe("string");

    expect(body.context.context_id).toBe(body.session.context_id);
    expect(body.context.context_id).toMatch(/^ctx:/);
    expect(body.context.space_id).toBe("page:mcp-contract");
    expect(body.context.scope_keys).toEqual(["A1"]);
    expect(body.context.included).toEqual([
      {
        element_id: expect.any(String),
        key: "A1",
        category: "nodes",
        semantic_type: "concept",
        title: "Captura de contexto",
      },
    ]);
    expect(body.context.excluded).toContain("visual_layer");
    expect(body.context.redaction_policy).toBe("no_secrets_inv_08");

    // both persist on the board; the design (scene) is untouched
    const board = getBoard(scenesDir);
    expect(board.work_sessions.some((s) => s.session_id === body.session.session_id)).toBe(true);
    expect(board.agent_contexts.some((c) => c.context_id === body.context.context_id)).toBe(true);
    expect(getScene(scenesDir, "page:mcp-contract").semantic_layer.nodes).toHaveLength(1);
  });

  it("maps an unknown adapter to unknown_adapter", async () => {
    const result = await call("_session_open", {
      adapter_id: "adp:ghost",
      originating_space_id: "page:mcp-contract",
      scope_keys: ["A1"],
      goal: "x",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_adapter");
  });

  it("maps an unknown scope key to unknown_scope_key", async () => {
    await ensureAdapter("adp:session-main");
    const result = await call("_session_open", {
      adapter_id: "adp:session-main",
      originating_space_id: "page:mcp-contract",
      scope_keys: ["Z9"],
      goal: "x",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_scope_key");
  });

  it("maps a missing originating scene to scene_not_found", async () => {
    await ensureAdapter("adp:session-main");
    addBoardSpace({
      space_id: "page:board-only",
      kind: "primary",
      title: "Board only",
      status: "open",
    });
    const result = await call("_session_open", {
      adapter_id: "adp:session-main",
      originating_space_id: "page:board-only",
      scope_keys: ["A1"],
      goal: "x",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
  });
});

describe("_session_update", () => {
  it("transitions a session requested -> running -> completed and persists it", async () => {
    const sessionId = await openSessionFixture();
    const running = await call("_session_update", { session_id: sessionId, state: "running" });
    expect(running.isError).toBeFalsy();
    expect(jsonOf<WorkSession>(running).state).toBe("running");
    const completed = await call("_session_update", { session_id: sessionId, state: "completed" });
    expect(completed.isError).toBeFalsy();
    expect(jsonOf<WorkSession>(completed).state).toBe("completed");
    const board = getBoard(scenesDir);
    expect(board.work_sessions.find((s) => s.session_id === sessionId)?.state).toBe("completed");
  });

  it("maps an invalid transition to invalid_session_transition", async () => {
    const sessionId = await openSessionFixture();
    const result = await call("_session_update", { session_id: sessionId, state: "completed" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_session_transition");
  });

  it("maps an unknown session to unknown_session", async () => {
    const result = await call("_session_update", { session_id: "ses:ghost", state: "running" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_session");
  });
});

describe("_context_build", () => {
  it("builds a semantic-only context and records it on the board", async () => {
    const result = await call("_context_build", { space_id: "page:mcp-contract", scope_keys: ["A1"] });
    expect(result.isError).toBeFalsy();
    const context = jsonOf<AgentContext>(result);
    expect(context.context_id).toMatch(/^ctx:/);
    expect(context.space_id).toBe("page:mcp-contract");
    expect(context.scope_keys).toEqual(["A1"]);
    expect(Object.keys(context).sort()).toEqual([
      "context_id",
      "excluded",
      "included",
      "provenance",
      "redaction_policy",
      "scope_keys",
      "space_id",
    ]);
    expect(context.included).toEqual([
      {
        element_id: expect.any(String),
        key: "A1",
        category: "nodes",
        semantic_type: "concept",
        title: "Captura de contexto",
      },
    ]);
    expect(context.excluded).toContain("visual_layer");
    expect(context.excluded).toContain("geometry");
    expect(context.excluded).toContain("coordinates");
    expect(context.redaction_policy).toBe("no_secrets_inv_08");
    expect(context.provenance).toEqual({ kind: "agent", origin: "fathom-core" });

    const board = getBoard(scenesDir);
    expect(board.agent_contexts.some((c) => c.context_id === context.context_id)).toBe(true);
  });

  it("never travels visual data: geometry set on the scene stays out of the context", async () => {
    const spaceId = "page:visual-isolation";
    const scene = seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Visual isolation", status: "open" });
    const nodeId = scene.semantic_layer.nodes[0].id;
    await updateScene(scenesDir, spaceId, (current) =>
      setVisual(current, nodeId, {
        shape: "rectangle",
        x: 10,
        y: 20,
        w: 100,
        h: 50,
        style: { fill: "#00ff00" },
      }),
    );

    const result = await call("_context_build", { space_id: spaceId, scope_keys: ["A1"] });
    expect(result.isError).toBeFalsy();
    const context = jsonOf<AgentContext>(result);
    // identity-only entry: no geometry, coordinates, styles or pixels travel
    expect(context.included).toEqual([
      {
        element_id: nodeId,
        key: "A1",
        category: "nodes",
        semantic_type: "concept",
        title: "Captura de contexto",
      },
    ]);
    // the design keeps its visual layer: building a context never mutates it
    const after = getScene(scenesDir, spaceId);
    expect(after.visual_layer.elements[nodeId]).toBeDefined();
    expect(after.visual_layer.elements[nodeId].x).toBe(10);
  });

  it("maps an unknown scope key to unknown_scope_key", async () => {
    const result = await call("_context_build", { space_id: "page:mcp-contract", scope_keys: ["Z9"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_scope_key");
  });

  it("maps a missing scene to scene_not_found", async () => {
    const result = await call("_context_build", { space_id: "page:ghost", scope_keys: ["A1"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
  });

  it("rejects an invalid space_id with invalid_input", async () => {
    const result = await call("_context_build", {
      space_id: "not-a-valid-space",
      scope_keys: ["A1"],
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("records the built context through recordContext (v0.4)", async () => {
    domainProbe.recordContextCalls = 0;
    const result = await call("_context_build", { space_id: "page:mcp-contract", scope_keys: ["A1"] });
    expect(result.isError).toBeFalsy();
    const context = jsonOf<AgentContext>(result);
    // the board append routes through the validated recordContext mutator
    expect(domainProbe.recordContextCalls).toBe(1);
    const board = getBoard(scenesDir);
    expect(board.agent_contexts.some((c) => c.context_id === context.context_id)).toBe(true);
  });
});

describe("_result_record", () => {
  it("records a returned result without mutating the design", async () => {
    const sessionId = await openRunningSessionFixture();
    const sceneBefore = getScene(scenesDir, "page:mcp-contract");
    const result = await call("_result_record", {
      session_id: sessionId,
      kind: "report",
      summary: "Explored the capture concept",
      artifact_refs: ["file:/artifacts/report.md"],
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<WorkResult>(result);
    expect(body.result_id).toMatch(/^res:/);
    expect(body.session_id).toBe(sessionId);
    expect(body.kind).toBe("report");
    expect(body.summary).toBe("Explored the capture concept");
    expect(body.artifact_refs).toEqual(["file:/artifacts/report.md"]);
    expect(body.state).toBe("returned");

    const board = getBoard(scenesDir);
    expect(board.results.some((r) => r.result_id === body.result_id)).toBe(true);
    // results never mutate the design (INV-06)
    expect(getScene(scenesDir, "page:mcp-contract")).toEqual(sceneBefore);
  });

  it("maps an unknown session to unknown_session", async () => {
    const result = await call("_result_record", {
      session_id: "ses:ghost",
      kind: "code",
      summary: "x",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_session");
  });

  it("rejects an empty summary with invalid_input", async () => {
    const sessionId = await openRunningSessionFixture();
    const result = await call("_result_record", {
      session_id: sessionId,
      kind: "code",
      summary: "  ",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });
});

describe("_result_decide", () => {
  it("records a human decision on a returned result; acceptance records only", async () => {
    const sessionId = await openRunningSessionFixture();
    const recorded = await call("_result_record", {
      session_id: sessionId,
      kind: "code",
      summary: "Patch applied",
    });
    const resultId = jsonOf<WorkResult>(recorded).result_id;
    const sceneBefore = getScene(scenesDir, "page:mcp-contract");

    const decided = await call("_result_decide", {
      result_id: resultId,
      outcome: "accepted",
      actor: "operator",
      rationale: "ship it",
    });
    expect(decided.isError).toBeFalsy();
    const body = jsonOf<WorkResult>(decided);
    expect(body.result_id).toBe(resultId);
    expect(body.state).toBe("accepted");
    expect(body.decision?.actor).toBe("operator");
    expect(body.decision?.rationale).toBe("ship it");

    const board = getBoard(scenesDir);
    expect(board.results.find((r) => r.result_id === resultId)?.state).toBe("accepted");
    // acceptance records the decision only: the design is untouched (INV-06)
    expect(getScene(scenesDir, "page:mcp-contract")).toEqual(sceneBefore);
  });

  it("rejects an empty actor with invalid_actor", async () => {
    const sessionId = await openRunningSessionFixture();
    const recorded = await call("_result_record", {
      session_id: sessionId,
      kind: "files",
      summary: "x",
    });
    const resultId = jsonOf<WorkResult>(recorded).result_id;
    const result = await call("_result_decide", {
      result_id: resultId,
      outcome: "accepted",
      actor: "",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_actor");
  });

  it("maps an unknown result to unknown_result", async () => {
    const result = await call("_result_decide", {
      result_id: "res:ghost",
      outcome: "accepted",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_result");
  });

  it("maps an already-decided result to already_decided", async () => {
    const sessionId = await openRunningSessionFixture();
    const recorded = await call("_result_record", {
      session_id: sessionId,
      kind: "document",
      summary: "x",
    });
    const resultId = jsonOf<WorkResult>(recorded).result_id;
    const first = await call("_result_decide", {
      result_id: resultId,
      outcome: "discarded",
      actor: "operator",
    });
    expect(first.isError).toBeFalsy();
    const second = await call("_result_decide", {
      result_id: resultId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(second.isError).toBe(true);
    expect(textOf(second)).toContain("already_decided");
  });
});

describe("_adapter_add", () => {
  it("registers an adapter with an indirect credential_ref", async () => {
    const result = await call("_adapter_add", {
      adapter_id: "adp:registry-main",
      kind: "acp",
      endpoint: "http://localhost:8080/acp",
      capabilities: ["run", "context"],
      owner: "operator",
      permissions: ["read"],
      credential_ref: "env:FATHOM_TEST_TOKEN",
    });
    expect(result.isError).toBeFalsy();
    const adapter = jsonOf<HarnessAdapter>(result);
    expect(adapter.adapter_id).toBe("adp:registry-main");
    expect(adapter.kind).toBe("acp");
    expect(adapter.endpoint).toBe("http://localhost:8080/acp");
    expect(adapter.capabilities).toEqual(["run", "context"]);
    expect(adapter.owner).toBe("operator");
    expect(adapter.permissions).toEqual(["read"]);
    expect(adapter.credential_ref).toBe("env:FATHOM_TEST_TOKEN");

    const board = getBoard(scenesDir);
    expect(board.harness_adapters.some((a) => a.adapter_id === "adp:registry-main")).toBe(true);
  });

  it("rejects a raw secret as credential_ref with invalid_credential_ref and writes nothing", async () => {
    const result = await call("_adapter_add", {
      adapter_id: "adp:secret-test",
      kind: "mcp",
      endpoint: "http://localhost:9999",
      credential_ref: "sk-super-secret-value",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_credential_ref");
    const board = getBoard(scenesDir);
    expect(board.harness_adapters.some((a) => a.adapter_id === "adp:secret-test")).toBe(false);
  });

  it("rejects an invalid adapter_id grammar with invalid_adapter_id", async () => {
    const result = await call("_adapter_add", {
      adapter_id: "not-an-adapter-id",
      kind: "mcp",
      endpoint: "http://localhost:9999",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_adapter_id");
  });

  it("rejects a duplicate adapter with duplicate_adapter", async () => {
    await ensureAdapter("adp:dup-test");
    const result = await call("_adapter_add", {
      adapter_id: "adp:dup-test",
      kind: "mcp",
      endpoint: "http://localhost:9999",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("duplicate_adapter");
  });
});

describe("_adapter_remove", () => {
  it("removes an adapter and preserves past session snapshots (INV-09)", async () => {
    await ensureAdapter("adp:removable");
    const opened = await call("_session_open", {
      adapter_id: "adp:removable",
      originating_space_id: "page:mcp-contract",
      scope_keys: ["A1"],
      goal: "snapshot preservation",
    });
    expect(opened.isError).toBeFalsy();
    const sessionId = jsonOf<{ session: WorkSession }>(opened).session.session_id;

    const removed = await call("_adapter_remove", { adapter_id: "adp:removable" });
    expect(removed.isError).toBeFalsy();
    expect(jsonOf<{ adapter_id: string; removed: boolean }>(removed)).toEqual({
      adapter_id: "adp:removable",
      removed: true,
    });

    // the adapter is gone, the session keeps its snapshot and the board stays integral
    const board = getBoard(scenesDir);
    expect(board.harness_adapters.some((a) => a.adapter_id === "adp:removable")).toBe(false);
    const session = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(session?.adapter_snapshot.adapter_id).toBe("adp:removable");
  });

  it("maps an unknown adapter to unknown_adapter", async () => {
    const result = await call("_adapter_remove", { adapter_id: "adp:ghost" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_adapter");
  });
});

describe("board mutations persist across calls", () => {
  it("a board mutation is visible to later calls and on disk", async () => {
    const added = await call("_adapter_add", {
      adapter_id: "adp:persistence",
      kind: "cli",
      endpoint: "cli://fathom/persistence",
    });
    expect(added.isError).toBeFalsy();

    const first = await call("_board_get", {});
    expect(jsonOf<Board>(first).harness_adapters.some((a) => a.adapter_id === "adp:persistence")).toBe(true);
    const second = await call("_board_get", {});
    expect(jsonOf<Board>(second).harness_adapters.some((a) => a.adapter_id === "adp:persistence")).toBe(true);
    const disk = getBoard(scenesDir);
    expect(disk.harness_adapters.some((a) => a.adapter_id === "adp:persistence")).toBe(true);
  });
});

describe("_scene_propose v0.3: batch_id, variants and source_comment_id", () => {
  it("stores batch_id, variants and source_comment_id on the pending proposal without touching content", async () => {
    const spaceId = "page:propose-v03";
    const before = seed(spaceId);
    const nodeId = before.semantic_layer.nodes[0].id;
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Candidate rename",
      origin: "agent:architect",
      batch_id: "btc:propose-v03",
      source_comment_id: "el:comment-x",
      variants: [
        { variant_id: "v-one", label: "One", payload: { element_id: nodeId, patch: { title: "One" } } },
        { variant_id: "v-two", label: "Two", payload: { element_id: nodeId, patch: { title: "Two" } } },
      ],
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<ProposeBody>(result);
    expect(body.state).toBe("pending");
    const after = getScene(scenesDir, spaceId);
    const action = after.semantic_layer.agent_actions.find((a) => a.proposal_id === body.proposal_id);
    expect(action).toBeDefined();
    expect(action!.batch_id).toBe("btc:propose-v03");
    expect(action!.source_comment_id).toBe("el:comment-x");
    expect(action!.variants).toHaveLength(2);
    expect(action!.variants?.map((v) => v.variant_id)).toEqual(["v-one", "v-two"]);
    // a pending proposal never mutates content
    expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
  });

  it("rejects fewer than 2 variants with invalid_input and records nothing", async () => {
    const spaceId = "page:propose-v03-single";
    const before = seed(spaceId);
    const nodeId = before.semantic_layer.nodes[0].id;
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "One candidate only",
      origin: "agent:architect",
      variants: [{ variant_id: "v-only", label: "Only", payload: { element_id: nodeId, patch: { title: "Only" } } }],
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });

  it("rejects a duplicate variant_id with invalid_variant", async () => {
    const spaceId = "page:propose-v03-dup";
    const before = seed(spaceId);
    const nodeId = before.semantic_layer.nodes[0].id;
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Duplicate variant ids",
      origin: "agent:architect",
      variants: [
        { variant_id: "v-same", label: "A", payload: { element_id: nodeId, patch: { title: "A" } } },
        { variant_id: "v-same", label: "B", payload: { element_id: nodeId, patch: { title: "B" } } },
      ],
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_variant");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });

  it("rejects a malformed variant payload with invalid_payload", async () => {
    const spaceId = "page:propose-v03-badpayload";
    const before = seed(spaceId);
    const nodeId = before.semantic_layer.nodes[0].id;
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Variant payload missing patch",
      origin: "agent:architect",
      variants: [
        { variant_id: "v-a", label: "A", payload: { element_id: nodeId } },
        { variant_id: "v-b", label: "B", payload: { element_id: nodeId, patch: { title: "B" } } },
      ],
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_payload");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });

  it("rejects an invalid batch_id grammar with invalid_batch_id", async () => {
    const spaceId = "page:propose-v03-batch";
    seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Bad batch id",
      origin: "agent:architect",
      batch_id: "BTC:bad",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_batch_id");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });

  it("rejects a source_comment_id outside the element-id grammar with invalid_input", async () => {
    const spaceId = "page:propose-v03-comment";
    seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Bad comment origin",
      origin: "agent:architect",
      source_comment_id: "not-an-element-id",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });
});

describe("_scene_propose v0.4: variants schema at the MCP boundary", () => {
  it("rejects a structurally invalid variant entry at the zod boundary without recording anything", async () => {
    const spaceId = "page:propose-v04-zod";
    const before = seed(spaceId);
    const nodeId = before.semantic_layer.nodes[0].id;
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Bad variant entry",
      origin: "agent:architect",
      variants: [
        { variant_id: "v-a", label: "A", payload: { element_id: nodeId, patch: { title: "A" } } },
        // missing `label`: the real variants zod schema rejects the entry at
        // the SDK input-validation boundary (v0.5: the entry schema carries
        // `payload: z.unknown()` — the payload shape belongs to the domain,
        // so this entry fails on `label` alone)
        { variant_id: "v-b", payload: "not-an-object" },
      ],
    });
    expect(result.isError).toBe(true);
    // The SDK validates the real variants schema before the handler runs: a
    // structural violation surfaces as the -32602 InvalidParams envelope
    // (the same boundary behaviour as the frozen `_scene_search` limit tests).
    expect(textOf(result)).toContain("-32602");
    expect(textOf(result)).toContain("Input validation error");
    // nothing recorded: the scene keeps only its original content
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });

  it("accepts a non-object variant payload at the boundary; the domain rejects it with invalid_variant (v0.5)", async () => {
    // v0.5: the boundary entry schema carries `payload: z.unknown()` — the
    // payload shape belongs to the domain (per change_kind), so a non-object
    // payload passes the boundary and fails with the domain code, never the
    // SDK -32602 envelope: the boundary is no stricter than the domain.
    const spaceId = "page:propose-v05-nonobject";
    seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Non-object variant payloads",
      origin: "agent:architect",
      variants: [
        { variant_id: "v-a", label: "A", payload: "not-an-object" },
        { variant_id: "v-b", label: "B", payload: 42 },
      ],
    });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("invalid_variant");
    expect(text).not.toContain("-32602");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });

  it("does not validate the variant payload shape per change_kind at the boundary: an empty payload fails with the domain invalid_payload (v0.5)", async () => {
    // v0.5: `{}` is a valid boundary payload (z.unknown()); only the domain's
    // per-change_kind validation rejects it (create requires a category).
    const spaceId = "page:propose-v05-empty";
    seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Empty variant payloads",
      origin: "agent:architect",
      variants: [
        { variant_id: "v-a", label: "A", payload: {} },
        { variant_id: "v-b", label: "B", payload: {} },
      ],
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_payload");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });

  it("records a candidate set whose payloads are valid per change_kind (boundary accepts what the domain accepts, v0.5)", async () => {
    const spaceId = "page:propose-v05-valid";
    const before = seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Valid variant payloads",
      origin: "agent:architect",
      variants: [
        {
          variant_id: "v-a",
          label: "A",
          payload: {
            category: "nodes",
            input: { semantic_type: "concept", title: "A2a", provenance: HUMAN, key: "A2" },
          },
        },
        {
          variant_id: "v-b",
          label: "B",
          payload: {
            category: "nodes",
            input: { semantic_type: "task", title: "A2b", provenance: HUMAN, key: "A3" },
          },
        },
      ],
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<ProposeBody>(result);
    expect(body.state).toBe("pending");
    const after = getScene(scenesDir, spaceId);
    const action = after.semantic_layer.agent_actions.find((a) => a.proposal_id === body.proposal_id);
    expect(action?.variants).toHaveLength(2);
    // a pending proposal never mutates content
    expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
  });
});

describe("_proposal_decide selected_variant (ADR 0014)", () => {
  it("accepted with selected_variant applies that variant's payload and discards the rest", async () => {
    const spaceId = "page:variant-apply";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Two rename candidates",
      origin: "agent:architect",
      variants: [
        { variant_id: "v-conservative", label: "Conservative", payload: { element_id: nodeId, patch: { title: "Conservative title" } } },
        { variant_id: "v-bold", label: "Bold", payload: { element_id: nodeId, patch: { title: "Bold title" } } },
      ],
    });
    expect(proposed.isError).toBeFalsy();
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v-bold",
    });
    expect(decided.isError).toBeFalsy();
    const body = jsonOf<DecisionBody>(decided);
    expect(body.state).toBe("accepted");
    expect(body.decision.selected_variant).toBe("v-bold");
    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.nodes.find((n) => n.id === nodeId)!.title).toBe("Bold title");
    const action = final.semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId)!;
    expect(action.variants).toBeUndefined();
    expect(action.payload).toEqual({ element_id: nodeId, patch: { title: "Bold title" } });
    expect(action.decision?.selected_variant).toBe("v-bold");
  });

  it("accepted on a variants proposal without selected_variant errors invalid_input and leaves it pending", async () => {
    const spaceId = "page:variant-missing";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Two candidates, no selection",
      origin: "agent:architect",
      variants: [
        { variant_id: "v-a", label: "A", payload: { element_id: nodeId, patch: { title: "A" } } },
        { variant_id: "v-b", label: "B", payload: { element_id: nodeId, patch: { title: "B" } } },
      ],
    });
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBe(true);
    expect(textOf(decided)).toContain("invalid_input");
    const final = getScene(scenesDir, spaceId);
    const action = final.semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId)!;
    expect(action.state).toBe("pending");
    expect(final.semantic_layer.nodes.find((n) => n.id === nodeId)!.title).toBe("Captura de contexto");
  });

  it("unknown selected_variant errors invalid_variant", async () => {
    const spaceId = "page:variant-unknown";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Two candidates",
      origin: "agent:architect",
      variants: [
        { variant_id: "v-a", label: "A", payload: { element_id: nodeId, patch: { title: "A" } } },
        { variant_id: "v-b", label: "B", payload: { element_id: nodeId, patch: { title: "B" } } },
      ],
    });
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v-ghost",
    });
    expect(decided.isError).toBe(true);
    expect(textOf(decided)).toContain("invalid_variant");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId)!.state).toBe("pending");
  });

  it("rejected on a variants proposal needs no selected_variant", async () => {
    const spaceId = "page:variant-rejected";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Two candidates",
      origin: "agent:architect",
      variants: [
        { variant_id: "v-a", label: "A", payload: { element_id: nodeId, patch: { title: "A" } } },
        { variant_id: "v-b", label: "B", payload: { element_id: nodeId, patch: { title: "B" } } },
      ],
    });
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "rejected",
      actor: "operator",
    });
    expect(decided.isError).toBeFalsy();
    expect(jsonOf<DecisionBody>(decided).state).toBe("rejected");
    expect(getScene(scenesDir, spaceId).semantic_layer.nodes.find((n) => n.id === nodeId)!.title).toBe("Captura de contexto");
  });

  it("selected_variant is ignored on a proposal without variants", async () => {
    const spaceId = "page:variant-novariants";
    seed(spaceId);
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:architect",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v-ignored",
    });
    expect(decided.isError).toBeFalsy();
    const body = jsonOf<DecisionBody>(decided);
    expect(body.state).toBe("accepted");
    expect(body.decision.selected_variant).toBeUndefined();
  });
});

describe("_proposal_decide board-level kinds (v0.2 advertised)", () => {
  it("routes derive_space acceptance to board_level_apply_required without mutating the scene", async () => {
    const spaceId = "page:decide-derive";
    seed(spaceId);
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "derive_space",
      target: "A1",
      preview: "Derive a child space",
      origin: "agent:architect",
      payload: {
        from_space_id: spaceId,
        space_id: "xspace:child-derive",
        title: "Child",
        label: "derives from A1",
        element_keys: ["A1"],
      },
    });
    expect(proposed.isError).toBeFalsy();
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBe(true);
    expect(textOf(decided)).toContain("board_level_apply_required");
    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId)!.state).toBe("pending");
    expect(existsSync(sceneFilePath(scenesDir, "xspace:child-derive"))).toBe(false);
  });

  it("routes discard_branch acceptance to board_level_apply_required", async () => {
    const spaceId = "page:decide-discard";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Discard target", status: "open" });
    const proposed = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "discard_branch",
      target: "A1",
      preview: "Discard a branch",
      origin: "agent:architect",
      payload: { branch_id: "brn:whatever" },
    });
    expect(proposed.isError).toBeFalsy();
    const proposalId = jsonOf<ProposeBody>(proposed).proposal_id;
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBe(true);
    expect(textOf(decided)).toContain("board_level_apply_required");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId)!.state).toBe("pending");
  });
});

describe("_proposal_decide batch versions (ADR 0013)", () => {
  it("records a board version when the last pending action of a batch is decided", async () => {
    const spaceId = "page:batch-version";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Batch versions", status: "open" });
    const branch = jsonOf<Branch>(await call("_branch_create", { space_id: spaceId, label: "main line" }));
    expect(branch.branch_id).toMatch(/^brn:/);

    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:batch-version-one",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A3",
      preview: "Create A3",
      origin: "agent:batch",
      batch_id: "btc:batch-version-one",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A3", provenance: HUMAN, key: "A3" } },
    });
    expect(p1.isError).toBeFalsy();
    expect(p2.isError).toBeFalsy();

    // first decision: a pending action remains in the batch -> no version yet
    const d1 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(p1).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(d1.isError).toBeFalsy();
    expect(jsonOf<DecisionBody>(d1).version_id).toBeUndefined();
    expect(getBoard(scenesDir).versions.filter((v) => v.batch_id === "btc:batch-version-one")).toHaveLength(0);

    // second decision closes the batch -> version recorded on the first active branch
    const d2 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(p2).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(d2.isError).toBeFalsy();
    const body2 = jsonOf<DecisionBody>(d2);
    expect(body2.state).toBe("accepted");
    expect(body2.version_id).toMatch(/^ver:/);
    const board = getBoard(scenesDir);
    const version = board.versions.find((v) => v.version_id === body2.version_id);
    expect(version).toBeDefined();
    expect(version!.space_id).toBe(spaceId);
    expect(version!.branch_id).toBe(branch.branch_id);
    expect(version!.author).toBe("operator");
    expect(version!.batch_id).toBe("btc:batch-version-one");
  });

  it("creates a branch when the space has none so missing_branch never leaks", async () => {
    const spaceId = "page:batch-nobranch";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "No branch yet", status: "open" });
    expect(getBoard(scenesDir).branches.filter((b) => b.space_id === spaceId)).toHaveLength(0);

    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:batch-nobranch-two",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A3",
      preview: "Create A3",
      origin: "agent:batch",
      batch_id: "btc:batch-nobranch-two",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A3", provenance: HUMAN, key: "A3" } },
    });
    expect(p1.isError).toBeFalsy();
    expect(p2.isError).toBeFalsy();
    await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(p1).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    const d2 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(p2).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(d2.isError).toBeFalsy();
    const body2 = jsonOf<DecisionBody>(d2);
    expect(body2.version_id).toMatch(/^ver:/);
    const board = getBoard(scenesDir);
    const version = board.versions.find((v) => v.version_id === body2.version_id)!;
    const branch = board.branches.find((b) => b.branch_id === version.branch_id);
    expect(branch).toBeDefined();
    expect(branch!.space_id).toBe(spaceId);
    expect(branch!.status).toBe("active");
  });

  it("records the version when the last pending action of a batch is rejected", async () => {
    const spaceId = "page:batch-rejected";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Rejected batch", status: "open" });
    await call("_branch_create", { space_id: spaceId, label: "main line" });
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:batch-rejected-three",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(p1.isError).toBeFalsy();
    const d1 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(p1).proposal_id,
      outcome: "rejected",
      actor: "operator",
    });
    expect(d1.isError).toBeFalsy();
    const body = jsonOf<DecisionBody>(d1);
    expect(body.state).toBe("rejected");
    expect(body.version_id).toMatch(/^ver:/);
    const version = getBoard(scenesDir).versions.find((v) => v.version_id === body.version_id)!;
    expect(version.batch_id).toBe("btc:batch-rejected-three");
  });

  it("records no version for a decision without batch_id", async () => {
    const spaceId = "page:batch-none";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "No batch", status: "open" });
    await call("_branch_create", { space_id: spaceId, label: "main line" });
    const versionsBefore = getBoard(scenesDir).versions.length;
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:plain",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(p1.isError).toBeFalsy();
    const d1 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(p1).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(d1.isError).toBeFalsy();
    expect(jsonOf<DecisionBody>(d1).version_id).toBeUndefined();
    expect(getBoard(scenesDir).versions).toHaveLength(versionsBefore);
  });

  it("succeeds without a board: version recording is best-effort and never undoes the decision", async () => {
    const spaceId = "page:batch-noboard";
    seed(spaceId); // scene exists but the board does not know this space
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:batch-noboard-four",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A3",
      preview: "Create A3",
      origin: "agent:batch",
      batch_id: "btc:batch-noboard-four",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A3", provenance: HUMAN, key: "A3" } },
    });
    expect(p1.isError).toBeFalsy();
    expect(p2.isError).toBeFalsy();
    await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(p1).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    const d2 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(p2).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(d2.isError, "decision must succeed without a board").toBeFalsy();
    expect(jsonOf<DecisionBody>(d2).state).toBe("accepted");
    expect(jsonOf<DecisionBody>(d2).version_id).toBeUndefined();
    // the scene decision survived
    const final = getScene(scenesDir, spaceId);
    expect(final.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2", "A3"]);
  });
});

describe("_proposal_decide v0.4: verified batch versions and narrow catch", () => {
  it("records no version when the batch is unknown in the stored scene", async () => {
    const spaceId = "page:batch-ghost";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Ghost batch", status: "open" });
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:ghost-batch",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(p1.isError).toBeFalsy();
    const versionsBefore = getBoard(scenesDir).versions.length;
    // The domain leaves the batch-existence check to the caller: simulate a
    // stored scene whose batch holds no actions (the append-only scene flow
    // cannot produce this state through the tools alone).
    domainProbe.emptyBatches.add("btc:ghost-batch");
    try {
      const d1 = await call("_proposal_decide", {
        space_id: spaceId,
        proposal_id: jsonOf<ProposeBody>(p1).proposal_id,
        outcome: "accepted",
        actor: "operator",
      });
      expect(d1.isError, "the committed decision never fails on version bookkeeping").toBeFalsy();
      expect(jsonOf<DecisionBody>(d1).state).toBe("accepted");
      expect(jsonOf<DecisionBody>(d1).version_id).toBeUndefined();
      expect(getBoard(scenesDir).versions).toHaveLength(versionsBefore);
    } finally {
      domainProbe.emptyBatches.delete("btc:ghost-batch");
    }
  });

  it("propagates domain invariant errors as tool errors instead of absorbing them", async () => {
    const spaceId = "page:batch-invariant";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Invariant batch", status: "open" });
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:invariant-batch",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(p1.isError).toBeFalsy();
    // Simulate a domain invariant failure inside recordBatchVersion (a domain
    // regression the append-only flow cannot otherwise produce): the narrow
    // catch must let it propagate as a typed tool error.
    domainProbe.injectedVersionError = new FathomIntegrityError(
      "injected invariant failure (test probe)",
      "invariant_probe",
    );
    try {
      const d1 = await call("_proposal_decide", {
        space_id: spaceId,
        proposal_id: jsonOf<ProposeBody>(p1).proposal_id,
        outcome: "accepted",
        actor: "operator",
      });
      expect(d1.isError).toBe(true);
      expect(textOf(d1)).toContain("invariant_probe");
      expect(textOf(d1)).toContain("injected invariant failure");
      // The scene decision was committed before the version bookkeeping: it
      // survives the propagated error (best-effort versions never undo it).
      const after = getScene(scenesDir, spaceId);
      const action = after.semantic_layer.agent_actions.find(
        (a) => a.proposal_id === jsonOf<ProposeBody>(p1).proposal_id,
      );
      expect(action?.state).toBe("accepted");
      expect(getBoard(scenesDir).versions.some((v) => v.batch_id === "btc:invariant-batch")).toBe(false);
    } finally {
      domainProbe.injectedVersionError = null;
    }
  });

  it("checks the batch-version preconditions before the decision commits (v0.5)", async () => {
    const spaceId = "page:batch-precommit";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Pre-commit probe", status: "open" });
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:precommit-batch",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(p1.isError).toBeFalsy();
    const proposalId = jsonOf<ProposeBody>(p1).proposal_id;
    const versionsBefore = getBoard(scenesDir).versions.length;
    // v0.5: the board read behind the version preconditions runs BEFORE the
    // decision commits; a non-store failure there fails the tool before any
    // write, so an invariant failure can never leave a persisted decision
    // reported as an error (unlike v0.4, where the check ran after commit).
    domainProbe.injectedBoardError = new FathomIntegrityError(
      "injected board read failure (test probe)",
      "board_probe",
    );
    try {
      const d1 = await call("_proposal_decide", {
        space_id: spaceId,
        proposal_id: proposalId,
        outcome: "accepted",
        actor: "operator",
      });
      expect(d1.isError).toBe(true);
      expect(textOf(d1)).toContain("board_probe");
    } finally {
      domainProbe.injectedBoardError = null;
    }
    // nothing was committed: the proposal is still pending, no version recorded
    const after = getScene(scenesDir, spaceId);
    const action = after.semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId);
    expect(action?.state).toBe("pending");
    expect(getBoard(scenesDir).versions).toHaveLength(versionsBefore);
  });
});

describe("_scene_search limit (v0.3)", () => {
  const LIMIT_SPACE = "page:search-limit";

  beforeEach(() => {
    seedSearchSpace(LIMIT_SPACE);
  });

  it("absent limit returns all matches with no truncated flag", async () => {
    const result = await call("_scene_search", { space_id: LIMIT_SPACE, query: "a" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<SearchBody>(result);
    expect(body.matches.length).toBe(3);
    expect(body.truncated).toBeUndefined();
  });

  it("limit 1 truncates after filtering and reports truncated: true", async () => {
    const result = await call("_scene_search", { space_id: LIMIT_SPACE, query: "a", limit: 1 });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<SearchBody>(result);
    expect(body.matches).toHaveLength(1);
    expect(body.truncated).toBe(true);
  });

  it("limit above the match count returns everything without a truncated flag", async () => {
    const result = await call("_scene_search", { space_id: LIMIT_SPACE, query: "a", limit: 13 });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<SearchBody>(result);
    expect(body.matches).toHaveLength(3);
    expect(body.truncated).toBeUndefined();
  });

  it("limit truncates after filtering: the key filter applies before the limit", async () => {
    // key A1 resolves to exactly one element; limit 1 keeps it, nothing dropped
    const result = await call("_scene_search", { space_id: LIMIT_SPACE, key: "a1", limit: 1 });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<SearchBody>(result);
    expect(body.matches).toHaveLength(1);
    expect(body.matches[0].key).toBe("A1");
    expect(body.truncated).toBeUndefined();
  });

  it("limit 0 errors invalid_input", async () => {
    const result = await call("_scene_search", { space_id: LIMIT_SPACE, query: "a", limit: 0 });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("limit 501 errors invalid_input", async () => {
    const result = await call("_scene_search", { space_id: LIMIT_SPACE, query: "a", limit: 501 });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("a non-integer limit errors invalid_input", async () => {
    const result = await call("_scene_search", { space_id: LIMIT_SPACE, query: "a", limit: 1.5 });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("a non-numeric limit is rejected by the SDK input validation (InvalidParams)", async () => {
    // the SDK surfaces input validation failures as error tool results
    // carrying the -32602 InvalidParams protocol error.
    const result = await call("_scene_search", { space_id: LIMIT_SPACE, query: "a", limit: "10" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("-32602");
    expect(textOf(result)).toContain("Input validation error");
  });
});

describe("_comment_propose (ADR 0014 comment -> proposal)", () => {
  it("creates a pending proposal from a comment with the anchor key as target", async () => {
    const spaceId = "page:comment-propose";
    const { commentId } = seedCommentSpace(spaceId);
    const before = getScene(scenesDir, spaceId);
    const result = await call("_comment_propose", {
      space_id: spaceId,
      comment_id: commentId,
      change_kind: "modify",
      payload: { element_id: before.semantic_layer.nodes[0].id, patch: { title: "Split concept" } },
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ proposal_id: string; state: string; source_comment_id: string }>(result);
    expect(body.state).toBe("pending");
    expect(body.source_comment_id).toBe(commentId);
    expect(body.proposal_id).toMatch(/^prp:/);
    const after = getScene(scenesDir, spaceId);
    const action = after.semantic_layer.agent_actions.find((a) => a.proposal_id === body.proposal_id)!;
    expect(action.state).toBe("pending");
    expect(action.change_kind).toBe("modify");
    expect(action.target).toBe("A1"); // the anchor's key
    expect(action.source_comment_id).toBe(commentId);
    expect(action.origin).toBe(`comment:${commentId}`);
    // content untouched: only the pending proposal was appended
    expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(after.semantic_layer.comments).toEqual(before.semantic_layer.comments);
  });

  it("maps an unknown comment to unknown_comment", async () => {
    const spaceId = "page:comment-unknown";
    seedCommentSpace(spaceId);
    const result = await call("_comment_propose", {
      space_id: spaceId,
      comment_id: "el:ghost-comment",
      change_kind: "modify",
      payload: { element_id: "el:x", patch: { title: "x" } },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_comment");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });

  it("maps a comment with a dangling anchor to dangling_reference", async () => {
    const spaceId = "page:comment-dangling";
    seedCommentSpace(spaceId);
    // corrupt the stored scene: a comment whose anchor no longer exists
    const file = sceneFilePath(scenesDir, spaceId);
    const stored = JSON.parse(readFileSync(file, "utf8")) as Scene;
    (stored.semantic_layer.comments as unknown[]).push({
      id: "el:ghost-comment",
      category: "comments",
      semantic_type: "note",
      title: "Dangling comment",
      provenance: HUMAN,
      created_at: new Date().toISOString(),
      anchor: "el:removed-element",
      body: "anchor gone",
    });
    writeFileSync(file, JSON.stringify(stored, null, 2), "utf8");
    const result = await call("_comment_propose", {
      space_id: spaceId,
      comment_id: "el:ghost-comment",
      change_kind: "modify",
      payload: { element_id: "el:x", patch: { title: "x" } },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("dangling_reference");
  });

  it("maps a malformed payload to invalid_payload and records nothing", async () => {
    const spaceId = "page:comment-badpayload";
    const { commentId } = seedCommentSpace(spaceId);
    const result = await call("_comment_propose", {
      space_id: spaceId,
      comment_id: commentId,
      change_kind: "modify",
      payload: { element_id: "el:x" }, // modify payload requires a patch object
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_payload");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });

  it("rejects an invalid space_id with invalid_input", async () => {
    const result = await call("_comment_propose", {
      space_id: "not-a-space",
      comment_id: "el:x",
      change_kind: "modify",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("maps a missing scene to scene_not_found", async () => {
    const result = await call("_comment_propose", {
      space_id: "page:comment-missing",
      comment_id: "el:x",
      change_kind: "modify",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
  });
});

describe("_session_question / _session_answer (ADR 0014 question channel)", () => {
  it("asks a running question: the session moves to awaiting_input with the question attached", async () => {
    const sessionId = await openRunningSessionFixture("adp:question");
    const asked = await call("_session_question", {
      session_id: sessionId,
      prompt: "Which direction?",
      options: ["left", "right"],
    });
    expect(asked.isError).toBeFalsy();
    const session = jsonOf<WorkSession>(asked);
    expect(session.state).toBe("awaiting_input");
    expect(session.question?.prompt).toBe("Which direction?");
    expect(session.question?.options).toEqual(["left", "right"]);
    expect(typeof session.question?.asked_at).toBe("string");
    // persists on the board
    const board = getBoard(scenesDir);
    expect(board.work_sessions.find((s) => s.session_id === sessionId)?.state).toBe("awaiting_input");
  });

  it("answers the open question: the session returns to running and records the answer", async () => {
    const sessionId = await openRunningSessionFixture("adp:question2");
    const asked = await call("_session_question", { session_id: sessionId, prompt: "Proceed?" });
    expect(asked.isError).toBeFalsy();
    const answered = await call("_session_answer", { session_id: sessionId, answer: "yes, proceed" });
    expect(answered.isError).toBeFalsy();
    const session = jsonOf<WorkSession>(answered);
    expect(session.state).toBe("running");
    expect(session.question).toBeUndefined();
    expect(session.answers).toHaveLength(1);
    expect(session.answers?.[0].prompt).toBe("Proceed?");
    expect(session.answers?.[0].answer).toBe("yes, proceed");
    expect(typeof session.answers?.[0].answered_at).toBe("string");
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId)!;
    expect(stored.state).toBe("running");
    expect(stored.answers).toHaveLength(1);
  });

  it("maps a question on a non-running session to invalid_session_state", async () => {
    const sessionId = await openSessionFixture("adp:question3"); // requested
    const result = await call("_session_question", { session_id: sessionId, prompt: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_session_state");
  });

  it("maps an answer without an open question to invalid_session_state", async () => {
    const sessionId = await openRunningSessionFixture("adp:question4"); // running, no question
    const result = await call("_session_answer", { session_id: sessionId, answer: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_session_state");
  });

  it("maps an unknown session to unknown_session for both tools", async () => {
    const asked = await call("_session_question", { session_id: "ses:ghost", prompt: "x" });
    expect(asked.isError).toBe(true);
    expect(textOf(asked)).toContain("unknown_session");
    const answered = await call("_session_answer", { session_id: "ses:ghost", answer: "x" });
    expect(answered.isError).toBe(true);
    expect(textOf(answered)).toContain("unknown_session");
  });

  it("rejects an empty prompt or empty answer with invalid_input", async () => {
    const sessionId = await openRunningSessionFixture("adp:question5");
    const emptyPrompt = await call("_session_question", { session_id: sessionId, prompt: "" });
    expect(emptyPrompt.isError).toBe(true);
    expect(textOf(emptyPrompt)).toContain("invalid_input");
    // move to awaiting_input with a real question, then answer with an empty one
    const asked = await call("_session_question", { session_id: sessionId, prompt: "Real question?" });
    expect(asked.isError).toBeFalsy();
    const emptyAnswer = await call("_session_answer", { session_id: sessionId, answer: "" });
    expect(emptyAnswer.isError).toBe(true);
    expect(textOf(emptyAnswer)).toContain("invalid_input");
  });
});

describe("_session_steer (v0.6 mid-run steering)", () => {
  it("queues an instruction on a running session: the queue is returned and persists on the board", async () => {
    const sessionId = await openRunningSessionFixture("adp:steer");
    const result = await call("_session_steer", {
      session_id: sessionId,
      instruction: "Prefer the dark theme",
    });
    expect(result.isError).toBeFalsy();
    const session = jsonOf<WorkSession>(result);
    expect(session.session_id).toBe(sessionId);
    expect(session.state).toBe("running");
    expect(session.steer_queue).toHaveLength(1);
    expect(session.steer_queue![0].instruction).toBe("Prefer the dark theme");
    expect(typeof session.steer_queue![0].queued_at).toBe("string");
    expect(Number.isNaN(Date.parse(session.steer_queue![0].queued_at))).toBe(false);
    // persists on the board
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.steer_queue).toHaveLength(1);
    expect(stored?.steer_queue![0].instruction).toBe("Prefer the dark theme");
    // visible in the board document (_board_get)
    const boardResult = await call("_board_get", {});
    expect(boardResult.isError).toBeFalsy();
    const document = jsonOf<Board>(boardResult);
    const inDocument = document.work_sessions.find((s) => s.session_id === sessionId);
    expect(inDocument?.steer_queue).toHaveLength(1);
    expect(inDocument?.steer_queue![0].instruction).toBe("Prefer the dark theme");
  });

  it("appends instructions in order across calls", async () => {
    const sessionId = await openRunningSessionFixture("adp:steer2");
    const first = await call("_session_steer", { session_id: sessionId, instruction: "first" });
    expect(first.isError).toBeFalsy();
    const second = await call("_session_steer", { session_id: sessionId, instruction: "second" });
    expect(second.isError).toBeFalsy();
    const session = jsonOf<WorkSession>(second);
    expect(session.steer_queue?.map((entry) => entry.instruction)).toEqual(["first", "second"]);
  });

  it("maps a non-running session to invalid_session_state and leaves the queue untouched", async () => {
    const sessionId = await openSessionFixture("adp:steer3"); // requested
    const result = await call("_session_steer", { session_id: sessionId, instruction: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_session_state");
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.steer_queue).toBeUndefined();
  });

  it("maps an unknown session to unknown_session", async () => {
    const result = await call("_session_steer", { session_id: "ses:ghost", instruction: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_session");
  });

  it("rejects an empty or whitespace-only instruction with invalid_input and leaves the queue untouched", async () => {
    const sessionId = await openRunningSessionFixture("adp:steer4");
    for (const bad of ["", "   "]) {
      const result = await call("_session_steer", { session_id: sessionId, instruction: bad });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("invalid_input");
    }
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.steer_queue).toBeUndefined();
  });

  it("rejects an instruction over 2000 code points with invalid_input", async () => {
    const sessionId = await openRunningSessionFixture("adp:steer5");
    // 2001 emoji = 2001 code points (4002 UTF-16 units): over the bound.
    const result = await call("_session_steer", { session_id: sessionId, instruction: "🚀".repeat(2001) });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.steer_queue).toBeUndefined();
  });

  it("checks existence and state before the instruction bounds (question-channel precedence)", async () => {
    const unknown = await call("_session_steer", { session_id: "ses:ghost", instruction: "" });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain("unknown_session");
    const requested = await openSessionFixture("adp:steer6");
    const wrongState = await call("_session_steer", { session_id: requested, instruction: "" });
    expect(wrongState.isError).toBe(true);
    expect(textOf(wrongState)).toContain("invalid_session_state");
  });
});

describe("_session_variants (v0.6 crazy 8s)", () => {
  /**
   * Open a running session inside a dedicated space (seeded with the A1
   * node) so variant-request tests never touch the shared fixture scene.
   */
  async function openRunningSessionInSpace(
    spaceId: string,
    adapterId: string,
  ): Promise<string> {
    await ensureAdapter(adapterId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: spaceId, status: "open" });
    seed(spaceId);
    const opened = await call("_session_open", {
      adapter_id: adapterId,
      originating_space_id: spaceId,
      scope_keys: ["A1"],
      goal: "variants fixture",
    });
    expect(opened.isError, "fixture session must open").toBeFalsy();
    const sessionId = jsonOf<{ session: WorkSession }>(opened).session.session_id;
    const running = await call("_session_update", { session_id: sessionId, state: "running" });
    expect(running.isError, "fixture session must reach running").toBeFalsy();
    return sessionId;
  }

  it("registers a variant request on a running session: returned, persisted and visible in the board document", async () => {
    const sessionId = await openRunningSessionInSpace("page:variants-basic", "adp:variants-basic");
    const result = await call("_session_variants", {
      session_id: sessionId,
      scope_keys: ["A1"],
    });
    expect(result.isError).toBeFalsy();
    const session = jsonOf<WorkSession>(result);
    expect(session.session_id).toBe(sessionId);
    expect(session.state).toBe("running");
    expect(session.variant_request).toBeDefined();
    expect(session.variant_request!.scope_keys).toEqual(["A1"]);
    // Default count: 4.
    expect(session.variant_request!.count).toBe(4);
    expect(typeof session.variant_request!.requested_at).toBe("string");
    expect(Number.isNaN(Date.parse(session.variant_request!.requested_at))).toBe(false);
    // persists on the board
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.variant_request).toBeDefined();
    expect(stored?.variant_request!.scope_keys).toEqual(["A1"]);
    expect(stored?.variant_request!.count).toBe(4);
    // visible in the board document (_board_get)
    const boardResult = await call("_board_get", {});
    expect(boardResult.isError).toBeFalsy();
    const document = jsonOf<Board>(boardResult);
    const inDocument = document.work_sessions.find((s) => s.session_id === sessionId);
    expect(inDocument?.variant_request).toBeDefined();
    expect(inDocument?.variant_request!.count).toBe(4);
  });

  it("honors an explicit count up to 8 and normalizes scope_keys", async () => {
    const sessionId = await openRunningSessionInSpace("page:variants-count", "adp:variants-count");
    const result = await call("_session_variants", {
      session_id: sessionId,
      scope_keys: [" a1 ", "A1"],
      count: 8,
    });
    expect(result.isError).toBeFalsy();
    const session = jsonOf<WorkSession>(result);
    expect(session.variant_request!.count).toBe(8);
    // trim + uppercase + dedupe: the duplicate collapses.
    expect(session.variant_request!.scope_keys).toEqual(["A1"]);
    // The lower bound is accepted too.
    const low = await call("_session_variants", { session_id: sessionId, scope_keys: ["A1"], count: 2 });
    expect(low.isError).toBeFalsy();
    expect(jsonOf<WorkSession>(low).variant_request!.count).toBe(2);
  });

  it("replaces a previous request: the latest request wins", async () => {
    const sessionId = await openRunningSessionInSpace("page:variants-replace", "adp:variants-replace");
    const first = await call("_session_variants", { session_id: sessionId, scope_keys: ["A1"], count: 2 });
    expect(first.isError).toBeFalsy();
    const second = await call("_session_variants", { session_id: sessionId, scope_keys: ["A1"], count: 6 });
    expect(second.isError).toBeFalsy();
    const session = jsonOf<WorkSession>(second);
    expect(session.variant_request!.count).toBe(6);
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.variant_request!.count).toBe(6);
  });

  it("maps a non-running session to invalid_session_state and leaves the request unset", async () => {
    const sessionId = await openSessionFixture("adp:variants-state"); // requested
    const result = await call("_session_variants", { session_id: sessionId, scope_keys: ["A1"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_session_state");
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.variant_request).toBeUndefined();
  });

  it("maps an unknown session to unknown_session", async () => {
    const result = await call("_session_variants", { session_id: "ses:ghost", scope_keys: ["A1"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_session");
  });

  it("rejects an out-of-range or non-integer count with invalid_input and records nothing", async () => {
    const sessionId = await openRunningSessionInSpace("page:variants-badcount", "adp:variants-badcount");
    for (const bad of [1, 9, 0, 2.5, 8.1]) {
      const result = await call("_session_variants", { session_id: sessionId, scope_keys: ["A1"], count: bad });
      expect(result.isError, `count ${bad} must be rejected`).toBe(true);
      expect(textOf(result)).toContain("invalid_input");
    }
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.variant_request).toBeUndefined();
  });

  it("rejects empty scope_keys with invalid_input and records nothing", async () => {
    const sessionId = await openRunningSessionInSpace("page:variants-emptyscope", "adp:variants-emptyscope");
    const result = await call("_session_variants", { session_id: sessionId, scope_keys: [] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.variant_request).toBeUndefined();
  });

  it("rejects an unresolvable scope key with invalid_input and records nothing", async () => {
    const sessionId = await openRunningSessionInSpace("page:variants-unknownkey", "adp:variants-unknownkey");
    const result = await call("_session_variants", { session_id: sessionId, scope_keys: ["ZZ99"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.variant_request).toBeUndefined();
  });

  it("rejects a retired scope key with invalid_input (the key must resolve to a LIVING element)", async () => {
    const spaceId = "page:variants-retired";
    const sessionId = await openRunningSessionInSpace(spaceId, "adp:variants-retired");
    // Retire A1 in the originating scene (tombstone + alias history).
    const scene = getScene(scenesDir, spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    await updateScene(scenesDir, spaceId, (current) => removeElement(current, nodeId));
    const result = await call("_session_variants", { session_id: sessionId, scope_keys: ["A1"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.variant_request).toBeUndefined();
  });

  it("rejects a malformed scope key grammar with invalid_key", async () => {
    const sessionId = await openRunningSessionInSpace("page:variants-badkey", "adp:variants-badkey");
    const result = await call("_session_variants", { session_id: sessionId, scope_keys: ["not-a-key"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_key");
  });

  it("maps a missing originating scene to scene_not_found", async () => {
    const spaceId = "page:variants-noscene";
    const sessionId = await openRunningSessionInSpace(spaceId, "adp:variants-noscene");
    // Remove the originating scene file AFTER the session is running: the
    // request must still resolve the scope against the scene, so a missing
    // scene is scene_not_found (the _session_open getScene precedent).
    rmSync(sceneFilePath(scenesDir, spaceId), { force: true });
    const result = await call("_session_variants", { session_id: sessionId, scope_keys: ["A1"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.variant_request).toBeUndefined();
  });

  it("checks the count bounds before the scene read: an invalid count wins over a missing scene (invalid_input, not scene_not_found)", async () => {
    // v0.7 hardening (T3 advisory: count-before-scene-read precedence had no
    // MCP-level test): the cheap count bound is validated BEFORE the scene
    // read, so an invalid count reports invalid_input even when the
    // originating scene is missing (which alone would report
    // scene_not_found).
    const spaceId = "page:variants-count-first";
    const sessionId = await openRunningSessionInSpace(spaceId, "adp:variants-count-first");
    // Remove the originating scene AFTER the session is running.
    rmSync(sceneFilePath(scenesDir, spaceId), { force: true });
    const result = await call("_session_variants", {
      session_id: sessionId,
      scope_keys: ["A1"],
      count: 99,
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    expect(textOf(result)).not.toContain("scene_not_found");
    const board = getBoard(scenesDir);
    const stored = board.work_sessions.find((s) => s.session_id === sessionId);
    expect(stored?.variant_request).toBeUndefined();
  });

  it("checks existence and state before the count bounds (question-channel precedence)", async () => {
    const unknown = await call("_session_variants", { session_id: "ses:ghost", scope_keys: ["A1"], count: 99 });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain("unknown_session");
    const requested = await openSessionFixture("adp:variants-prec");
    const wrongState = await call("_session_variants", { session_id: requested, scope_keys: ["A1"], count: 99 });
    expect(wrongState.isError).toBe(true);
    expect(textOf(wrongState)).toContain("invalid_session_state");
  });

  it("PRESERVE: the frozen _scene_propose candidate-set cap stays 2..5 (a 6-variant proposal is rejected)", async () => {
    // S3 hard constraint: the v0.6 crazy-8s request may ask for up to 8
    // variations, but the frozen proposal surface keeps its 2..5 candidate
    // cap — a 6..8 request must be curated down to <=5 before it can be
    // proposed as one candidate set. This test pins that the cap did not move.
    const spaceId = "page:variants-cap";
    seed(spaceId);
    const scene = getScene(scenesDir, spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const variants = Array.from({ length: 6 }, (_, i) => ({
      variant_id: `v-${i + 1}`,
      label: `Variant ${i + 1}`,
      payload: { element_id: nodeId, patch: { title: `Variant ${i + 1}` } },
    }));
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Six candidates",
      origin: "agent:cap",
      variants,
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });
});

describe("_batch_list (ADR 0013)", () => {
  it("lists every action of a batch across states as summaries and never mutates", async () => {
    const spaceId = "page:batch-list";
    seed(spaceId);
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:list-batch",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A3",
      preview: "Create A3",
      origin: "agent:batch",
      batch_id: "btc:list-batch",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A3", provenance: HUMAN, key: "A3" } },
    });
    expect(p1.isError).toBeFalsy();
    expect(p2.isError).toBeFalsy();
    await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(p1).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    const before = readFileSync(sceneFilePath(scenesDir, spaceId));
    const result = await call("_batch_list", { space_id: spaceId, batch_id: "btc:list-batch" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ batch_id: string; actions: BatchActionSummary[] }>(result);
    expect(body.batch_id).toBe("btc:list-batch");
    expect(body.actions).toHaveLength(2);
    const states = body.actions.map((a) => a.state).sort();
    expect(states).toEqual(["accepted", "pending"]);
    for (const action of body.actions) {
      expect(Object.keys(action).sort()).toEqual([
        "batch_id",
        "change_kind",
        "id",
        "origin",
        "preview",
        "state",
        "target",
      ]);
      expect(action.batch_id).toBe("btc:list-batch");
      expect(action.change_kind).toBe("create");
    }
    // read-only: the stored scene is byte-identical after the call
    expect(readFileSync(sceneFilePath(scenesDir, spaceId))).toEqual(before);
  });

  it("an unknown batch lists no actions", async () => {
    const spaceId = "page:batch-list-empty";
    seed(spaceId);
    const result = await call("_batch_list", { space_id: spaceId, batch_id: "btc:unknown-batch" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ batch_id: string; actions: BatchActionSummary[] }>(result);
    expect(body.actions).toEqual([]);
  });

  it("maps an invalid batch_id grammar to invalid_batch_id", async () => {
    const spaceId = "page:batch-list-bad";
    seed(spaceId);
    const result = await call("_batch_list", { space_id: spaceId, batch_id: "not-a-batch" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_batch_id");
  });

  it("rejects an invalid space_id with invalid_input", async () => {
    const result = await call("_batch_list", { space_id: "not-a-space", batch_id: "btc:x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("maps a missing scene to scene_not_found", async () => {
    const result = await call("_batch_list", { space_id: "page:batch-list-missing", batch_id: "btc:x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
  });

  it("reports each action's own stored batch_id, not the request echo (v0.4)", async () => {
    const spaceId = "page:batch-list-own-id";
    seed(spaceId);
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:own-id-batch",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(p1.isError).toBeFalsy();
    const result = await call("_batch_list", { space_id: spaceId, batch_id: "btc:own-id-batch" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ batch_id: string; actions: BatchActionSummary[] }>(result);
    // every summary carries the action's OWN batch_id as stored in the scene
    const scene = getScene(scenesDir, spaceId);
    const storedBatchIds = scene.semantic_layer.agent_actions
      .filter((a) => a.batch_id === "btc:own-id-batch")
      .map((a) => a.batch_id);
    expect(body.actions.map((a) => a.batch_id)).toEqual(storedBatchIds);
    for (const action of body.actions) {
      expect(action.batch_id).toBe("btc:own-id-batch");
    }
  });

  it("forces the batch_id invariant to break: a stripped batch_id fails as internal, never a silent undefined (v0.7d)", async () => {
    // Advisory R3-batch-list-cast (odd/tasks/fathom-core-v0.5.md L6): the
    // summaries report each action's OWN batch_id, sound only while listBatch
    // filters by batch_id. The probe strips the stored batch_id from every
    // returned action — the exact silent-undefined the old `as string` cast
    // would emit — and the runtime guard must surface it as a typed
    // FathomIntegrityError "internal" instead.
    const spaceId = "page:batch-list-guard-undef";
    seed(spaceId);
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:guard-undef",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(p1.isError).toBeFalsy();
    const file = sceneFilePath(scenesDir, spaceId);
    const before = readFileSync(file);
    domainProbe.stripBatchIds = true;
    try {
      const result = await call("_batch_list", { space_id: spaceId, batch_id: "btc:guard-undef" });
      expect(result.isError).toBe(true);
      const text = textOf(result);
      expect(text).toContain("internal");
      expect(text).toContain("listBatch returned action");
      expect(text).toContain("with batch_id undefined");
      expect(text).toContain("expected 'btc:guard-undef'");
      // read-only: the failed call leaves the stored scene byte-identical
      expect(readFileSync(file)).toEqual(before);
    } finally {
      domainProbe.stripBatchIds = false;
    }
  });

  it("forces the batch_id invariant to break: a foreign batch_id fails as internal (v0.7d)", async () => {
    // Same guard, the other violation shape: listBatch stops filtering and
    // returns an action carrying a foreign batch_id (filter-invariant drift).
    const spaceId = "page:batch-list-guard-foreign";
    seed(spaceId);
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:guard-foreign",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(p1.isError).toBeFalsy();
    domainProbe.foreignBatchId = "btc:some-other-batch";
    try {
      const result = await call("_batch_list", { space_id: spaceId, batch_id: "btc:guard-foreign" });
      expect(result.isError).toBe(true);
      const text = textOf(result);
      expect(text).toContain("internal");
      expect(text).toContain("listBatch returned action");
      expect(text).toContain("with batch_id 'btc:some-other-batch'");
      expect(text).toContain("expected 'btc:guard-foreign'");
    } finally {
      domainProbe.foreignBatchId = null;
    }
  });
});

describe("_key_resolve purity (frozen readOnlyHint)", () => {
  it("leaves the stored scene file byte-identical for known, unknown and retired keys", async () => {
    const spaceId = "page:key-purity";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const file = sceneFilePath(scenesDir, spaceId);
    const before = readFileSync(file);

    const known = await call("_key_resolve", { space_id: spaceId, key: "a1" });
    expect(known.isError).toBeFalsy();
    expect(jsonOf<KeyResolveBody>(known).found).toBe(true);
    expect(readFileSync(file)).toEqual(before);

    const unknown = await call("_key_resolve", { space_id: spaceId, key: "Z9" });
    expect(unknown.isError).toBeFalsy();
    expect(jsonOf<KeyResolveBody>(unknown).found).toBe(false);
    expect(readFileSync(file)).toEqual(before);

    // retire the keyed element: resolution must keep working read-only
    saveScene(scenesDir, removeElement(scene, nodeId));
    const retiredBefore = readFileSync(file);
    const retired = await call("_key_resolve", { space_id: spaceId, key: "a1" });
    expect(retired.isError).toBeFalsy();
    const retiredBody = jsonOf<KeyResolveBody>(retired);
    expect(retiredBody.found).toBe(true);
    expect(retiredBody.retired).toBe(true);
    expect(readFileSync(file)).toEqual(retiredBefore);
  });
});

describe("session terminal states (v0.3)", () => {
  it("transitions a running session to failed and keeps it terminal", async () => {
    const sessionId = await openRunningSessionFixture("adp:terminal-failed");
    const failed = await call("_session_update", { session_id: sessionId, state: "failed" });
    expect(failed.isError).toBeFalsy();
    expect(jsonOf<WorkSession>(failed).state).toBe("failed");
    expect(getBoard(scenesDir).work_sessions.find((s) => s.session_id === sessionId)?.state).toBe("failed");
    const again = await call("_session_update", { session_id: sessionId, state: "running" });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain("invalid_session_transition");
  });

  it("transitions a running session to cancelled and keeps it terminal", async () => {
    const sessionId = await openRunningSessionFixture("adp:terminal-cancelled");
    const cancelled = await call("_session_update", { session_id: sessionId, state: "cancelled" });
    expect(cancelled.isError).toBeFalsy();
    expect(jsonOf<WorkSession>(cancelled).state).toBe("cancelled");
    const again = await call("_session_update", { session_id: sessionId, state: "completed" });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain("invalid_session_transition");
  });
});

describe("_result_decide changes_requested (v0.3)", () => {
  it("records a changes_requested decision on a returned result", async () => {
    const sessionId = await openRunningSessionFixture("adp:changes-requested");
    const recorded = await call("_result_record", {
      session_id: sessionId,
      kind: "code",
      summary: "Draft patch",
    });
    expect(recorded.isError).toBeFalsy();
    const resultId = jsonOf<WorkResult>(recorded).result_id;
    const decided = await call("_result_decide", {
      result_id: resultId,
      outcome: "changes_requested",
      actor: "operator",
      rationale: "needs tests",
    });
    expect(decided.isError).toBeFalsy();
    const body = jsonOf<WorkResult>(decided);
    expect(body.result_id).toBe(resultId);
    expect(body.state).toBe("changes_requested");
    expect(body.decision?.actor).toBe("operator");
    expect(body.decision?.rationale).toBe("needs tests");
    const board = getBoard(scenesDir);
    const stored = board.results.find((r) => r.result_id === resultId)!;
    expect(stored.state).toBe("changes_requested");
  });
});

describe("empty scope_keys (v0.3 advisory)", () => {
  it("_session_open rejects empty scope_keys with invalid_input and records no session", async () => {
    await ensureAdapter("adp:empty-scope");
    const sessionsBefore = getBoard(scenesDir).work_sessions.length;
    const result = await call("_session_open", {
      adapter_id: "adp:empty-scope",
      originating_space_id: "page:mcp-contract",
      scope_keys: [],
      goal: "empty scope",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    expect(getBoard(scenesDir).work_sessions).toHaveLength(sessionsBefore);
  });

  it("_context_build rejects empty scope_keys with invalid_input and records no context", async () => {
    const contextsBefore = getBoard(scenesDir).agent_contexts.length;
    const result = await call("_context_build", { space_id: "page:mcp-contract", scope_keys: [] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    expect(getBoard(scenesDir).agent_contexts).toHaveLength(contextsBefore);
  });
});

describe("_space_derive write ordering (v0.3 advisory)", () => {
  it("rejects an existing scene file with scene_exists without overwriting it", async () => {
    const spaceId = "xspace:derive-exists";
    seed(spaceId); // a stored scene already sits at the target id
    const beforeBytes = readFileSync(sceneFilePath(scenesDir, spaceId));
    const result = await call("_space_derive", {
      from_space_id: "page:mcp-contract",
      space_id: spaceId,
      title: "Would overwrite",
      element_keys: ["A1"],
      label: "no overwrite",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_exists");
    expect(readFileSync(sceneFilePath(scenesDir, spaceId))).toEqual(beforeBytes);
    expect(getBoard(scenesDir).spaces.some((s) => s.space_id === spaceId)).toBe(false);
  });

  it("removes the just-created scene file when the board write fails", async () => {
    // the parent scene exists but the board does not know it: deriveSpace
    // throws unknown_space inside the board write, after the scene was created
    seed("page:cleanup-parent");
    const result = await call("_space_derive", {
      from_space_id: "page:cleanup-parent",
      space_id: "xspace:cleanup-target",
      title: "Cleanup",
      element_keys: ["A1"],
      label: "cleanup",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_space");
    expect(existsSync(sceneFilePath(scenesDir, "xspace:cleanup-target"))).toBe(false);
  });

  it("removes the just-created scene file when there is no board at all", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-mcp-derive-noboard-"));
    const orphanServer = createFathomMcpServer({ scenesDir: dir });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const orphanClient = new Client({ name: "fathom-mcp-derive-noboard", version: "0.0.0" });
    try {
      let parent = createScene("page:derive-parent");
      parent = addElement(parent, "nodes", {
        semantic_type: "concept",
        title: "Parent node",
        provenance: HUMAN,
        key: "A1",
      });
      saveScene(dir, parent);
      await Promise.all([orphanClient.connect(ct), orphanServer.connect(st)]);
      const result = (await orphanClient.callTool({
        name: "_space_derive",
        arguments: {
          from_space_id: "page:derive-parent",
          space_id: "xspace:derive-orphan-child",
          title: "Orphan",
          element_keys: ["A1"],
          label: "orphan",
        },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("board_not_found");
      // the just-created scene file is gone: no stale scene without a board entry
      expect(existsSync(sceneFilePath(dir, "xspace:derive-orphan-child"))).toBe(false);
      // the unrelated parent scene file this call did not create survives
      expect(existsSync(sceneFilePath(dir, "page:derive-parent"))).toBe(true);
      // the server keeps serving the frozen surface
      const { tools } = await orphanClient.listTools();
      expect(tools).toHaveLength(FROZEN_TOOLS.length);
    } finally {
      await orphanClient.close();
      await orphanServer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("boundary key grammar aligns with the domain (v0.3 advisory)", () => {
  const VALID_KEYS = ["A1", "a1", "A1234", "AB1", "A01", " P12"];
  const INVALID_KEYS = ["A12345", "ABC1", "1A", "AX1", "A-1", "", "A 1"];

  it("_key_resolve accepts a key exactly when the domain key grammar accepts it", async () => {
    const spaceId = "page:key-grammar";
    seed(spaceId);
    for (const key of [...VALID_KEYS, ...INVALID_KEYS]) {
      const domainAccepts = KEY_PATTERN.test(normalizeKey(key));
      const result = await call("_key_resolve", { space_id: spaceId, key });
      expect(Boolean(result.isError), `key '${key}'`).toBe(!domainAccepts);
      if (!domainAccepts) {
        expect(textOf(result)).toContain("invalid_key");
      }
    }
  });

  it("_scene_search accepts a key exactly when the domain key grammar accepts it", async () => {
    const spaceId = "page:search-key-grammar";
    seed(spaceId);
    for (const key of [...VALID_KEYS, ...INVALID_KEYS]) {
      const domainAccepts = KEY_PATTERN.test(normalizeKey(key));
      const result = await call("_scene_search", { space_id: spaceId, key });
      expect(Boolean(result.isError), `key '${key}'`).toBe(!domainAccepts);
      if (!domainAccepts) {
        expect(textOf(result)).toContain("invalid_key");
      }
    }
  });

  it("_space_derive maps a malformed element key to invalid_key", async () => {
    const result = await call("_space_derive", {
      from_space_id: "page:mcp-contract",
      space_id: "xspace:derive-badgrammar",
      title: "Bad grammar",
      element_keys: ["A12345"],
      label: "grammar",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_key");
    expect(existsSync(sceneFilePath(scenesDir, "xspace:derive-badgrammar"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// v0.6 Agent Inbox (odd/tasks/fathom-core-v0.6.md T1): the read-only
// _inbox_list tool. A dedicated scenesDir keeps the fixture exact: one
// pending proposal (space A), one accepted proposal (space B, must never
// surface), one awaiting_input session with its open question (space A) and
// one returned result stamped with the additive recorded_at (space B).
// ---------------------------------------------------------------------------

describe("_inbox_list (v0.6 Agent Inbox)", () => {
  let inboxDir: string;
  let inboxServer: McpServer;
  let inboxClient: Client;

  async function inboxCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await inboxClient.callTool({ name, arguments: args })) as CallToolResult;
  }

  /** One inbox item as returned by _inbox_list (v0.8 T4 adds the event kind). */
  interface InboxItem {
    kind: "proposal" | "question" | "result" | "event";
    space_id?: string;
    session_id?: string;
    id: string;
    preview: string;
    origin: string;
    queued_at: string | null;
    queued_age_ms: number | null;
  }

  interface InboxBody {
    items: InboxItem[];
    totals: { proposals: number; questions: number; results: number; events: number; total: number };
    truncated?: boolean;
  }

  const INBOX_ADAPTER = {
    adapter_id: "adp:inbox",
    kind: "mcp" as const,
    endpoint: "http://127.0.0.1:9",
    capabilities: [],
    owner: "operator",
    permissions: [],
  };

  beforeAll(async () => {
    inboxDir = mkdtempSync(join(tmpdir(), "fathom-mcp-inbox-"));
    inboxServer = createFathomMcpServer({ scenesDir: inboxDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    inboxClient = new Client({ name: "fathom-mcp-inbox", version: "0.0.0" });
    await Promise.all([inboxClient.connect(clientTransport), inboxServer.connect(serverTransport)]);

    // Scene A: one pending proposal (kept pending).
    const sceneA = addElement(createScene("page:inbox-a"), "nodes", {
      semantic_type: "concept",
      title: "Captura A1",
      provenance: HUMAN,
      key: "A1",
    });
    const proposedA = proposeAction(sceneA, {
      change_kind: "modify",
      target: "A1",
      preview: "Rename A1",
      origin: "agent:architect",
      payload: { element_id: sceneA.semantic_layer.nodes[0].id, patch: { title: "Renamed" } },
    });
    saveScene(inboxDir, proposedA);

    // Scene B: one proposal decided accepted (must never surface in the inbox).
    const sceneB = addElement(createScene("page:inbox-b"), "nodes", {
      semantic_type: "concept",
      title: "Captura B1",
      provenance: HUMAN,
      key: "B1",
    });
    const proposedB = proposeAction(sceneB, {
      change_kind: "modify",
      target: "B1",
      preview: "Decide B1",
      origin: "agent:architect",
      payload: { element_id: sceneB.semantic_layer.nodes[0].id, patch: { title: "Renamed" } },
    });
    const decidedB = decideProposal(proposedB, {
      proposal_id: proposedB.semantic_layer.agent_actions[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    saveScene(inboxDir, decidedB);

    // Board: two spaces, one awaiting_input session (space A) with its open
    // question, one running session (space B) with a returned result.
    let board = createBoard();
    board.spaces.push(
      { space_id: "page:inbox-a", kind: "primary", title: "A", status: "open" },
      { space_id: "page:inbox-b", kind: "primary", title: "B", status: "open" },
    );
    board = addAdapter(board, INBOX_ADAPTER);
    const asked = openSession(board, {
      adapter_id: INBOX_ADAPTER.adapter_id,
      originating_space_id: "page:inbox-a",
      scope_keys: ["A1"],
      goal: "ask",
    });
    board = questionSession(transitionSession(asked.board, asked.session.session_id, "running"), {
      session_id: asked.session.session_id,
      prompt: "Which variant?",
    });
    const ran = openSession(board, {
      adapter_id: INBOX_ADAPTER.adapter_id,
      originating_space_id: "page:inbox-b",
      scope_keys: ["B1"],
      goal: "run",
    });
    board = recordResult(transitionSession(ran.board, ran.session.session_id, "running"), {
      session_id: ran.session.session_id,
      kind: "report",
      summary: "The findings",
    });
    saveBoard(inboxDir, board);
  });

  afterAll(async () => {
    await inboxClient.close();
    await inboxServer.close();
    rmSync(inboxDir, { recursive: true, force: true });
  });

  it("aggregates the pending proposal, the open question and the returned result end-to-end", async () => {
    const result = await inboxCall("_inbox_list", {});
    expect(result.isError).toBeFalsy();
    const body = jsonOf<InboxBody>(result);
    expect(body.totals).toEqual({ proposals: 1, questions: 1, results: 1, events: 0, total: 3 });
    expect(body.items).toHaveLength(3);
    expect(body.truncated).toBeUndefined();

    const board = getBoard(inboxDir);

    const proposal = body.items.find((item) => item.kind === "proposal");
    expect(proposal).toBeDefined();
    expect(proposal!.space_id).toBe("page:inbox-a");
    expect(proposal!.preview).toBe("Rename A1");
    expect(proposal!.origin).toBe("agent:architect");
    expect(proposal!.id).toMatch(/^prp:/);
    // The age is computed from the stored proposal created_at.
    const storedProposal = getScene(inboxDir, "page:inbox-a").semantic_layer.agent_actions.find(
      (action) => action.proposal_id === proposal!.id,
    );
    expect(proposal!.queued_at).toBe(storedProposal?.created_at);
    expect(typeof proposal!.queued_age_ms).toBe("number");
    expect(proposal!.queued_age_ms!).toBeGreaterThanOrEqual(0);

    const question = body.items.find((item) => item.kind === "question");
    expect(question).toBeDefined();
    expect(question!.preview).toBe("Which variant?");
    expect(question!.origin).toBe(INBOX_ADAPTER.adapter_id);
    const session = board.work_sessions.find((s) => s.session_id === question!.session_id);
    expect(session?.state).toBe("awaiting_input");
    // The age is computed from the stored question asked_at.
    expect(question!.queued_at).toBe(session?.question?.asked_at);
    expect(question!.queued_age_ms!).toBeGreaterThanOrEqual(0);

    const resultItem = body.items.find((item) => item.kind === "result");
    expect(resultItem).toBeDefined();
    expect(resultItem!.preview).toBe("The findings");
    expect(resultItem!.id).toMatch(/^res:/);
    // The age is computed from the additive recorded_at stamped by recordResult.
    const storedResult = board.results.find((r) => r.result_id === resultItem!.id);
    expect(storedResult?.recorded_at).toBeDefined();
    expect(resultItem!.queued_at).toBe(storedResult?.recorded_at);
    expect(resultItem!.queued_age_ms!).toBeGreaterThanOrEqual(0);
  });

  it("excludes decided proposals from the queue", async () => {
    const body = jsonOf<InboxBody>(await inboxCall("_inbox_list", {}));
    // The accepted proposal in page:inbox-b never surfaces.
    expect(
      body.items.some((item) => item.kind === "proposal" && item.space_id === "page:inbox-b"),
    ).toBe(false);
    expect(body.totals.proposals).toBe(1);
  });

  it("filters by space_id: proposals by space, sessions and results by originating space", async () => {
    const onlyA = jsonOf<InboxBody>(await inboxCall("_inbox_list", { space_id: "page:inbox-a" }));
    expect(onlyA.totals).toEqual({ proposals: 1, questions: 1, results: 0, events: 0, total: 2 });
    expect(onlyA.items.some((item) => item.preview === "Rename A1")).toBe(true);
    expect(onlyA.items.some((item) => item.preview === "Which variant?")).toBe(true);

    const onlyB = jsonOf<InboxBody>(await inboxCall("_inbox_list", { space_id: "page:inbox-b" }));
    expect(onlyB.totals).toEqual({ proposals: 0, questions: 0, results: 1, events: 0, total: 1 });
    expect(onlyB.items).toHaveLength(1);
    expect(onlyB.items[0].kind).toBe("result");
  });

  it("truncates at the limit and reports truncated with full-queue totals", async () => {
    const body = jsonOf<InboxBody>(await inboxCall("_inbox_list", { limit: 2 }));
    expect(body.items).toHaveLength(2);
    expect(body.truncated).toBe(true);
    expect(body.totals.total).toBe(3);
  });

  it("rejects an invalid limit with invalid_input", async () => {
    for (const bad of [0, 501, 2.5]) {
      const result = await inboxCall("_inbox_list", { limit: bad });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("invalid_input");
    }
  });

  it("rejects an invalid space_id with invalid_input", async () => {
    const result = await inboxCall("_inbox_list", { space_id: "not-a-space" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("is read-only: repeated calls leave the board untouched", async () => {
    const boardBefore = readFileSync(join(inboxDir, "board.json"), "utf8");
    await inboxCall("_inbox_list", {});
    await inboxCall("_inbox_list", {});
    expect(readFileSync(join(inboxDir, "board.json"), "utf8")).toBe(boardBefore);
  });
});

// ---------------------------------------------------------------------------
// v0.6 Control surface (odd/tasks/fathom-core-v0.6.md T4): the read-only
// _board_pulse tool. A dedicated scenesDir keeps the fixture exact: space A
// carries one pending proposal, a running session (steered, with a variant
// request) and an awaiting_input session with its open question; space B
// carries a running session with a returned result and a completed session
// with a decided result.
// ---------------------------------------------------------------------------

describe("_board_pulse (v0.6 control surface)", () => {
  let pulseDir: string;
  let pulseServer: McpServer;
  let pulseClient: Client;

  async function pulseCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await pulseClient.callTool({ name, arguments: args })) as CallToolResult;
  }

  /** One session line of the pulse. */
  interface PulseSession {
    session_id: string;
    state: string;
    steer_queue_depth: number;
    open_question?: { prompt: string; asked_at: string };
    has_variant_request: boolean;
  }

  interface PulseBody {
    spaces: {
      space_id: string;
      draft: {
        pending_proposals: number;
        active_sessions: PulseSession[];
        returned_results: number;
      };
      applied: {
        decided_proposals: number;
        terminal_sessions: number;
        decided_results: number;
      };
    }[];
    totals: {
      spaces: number;
      pending_proposals: number;
      open_questions: number;
      returned_results: number;
      pending_decisions: number;
      active_sessions: number;
      /** v0.8 T4 additive: open high-severity events (aligned with the inbox events total). */
      open_events: number;
    };
  }

  interface InboxTotalsBody {
    totals: { proposals: number; questions: number; results: number; events: number; total: number };
  }

  const PULSE_ADAPTER = {
    adapter_id: "adp:pulse",
    kind: "mcp" as const,
    endpoint: "http://127.0.0.1:9",
    capabilities: [],
    owner: "operator",
    permissions: [],
  };

  const fixture: {
    runningInA: string;
    awaitingInA: string;
    runningInB: string;
    completedInB: string;
    returnedResultId: string;
    decidedResultId: string;
    askedAt: string;
  } = {} as never;

  beforeAll(async () => {
    pulseDir = mkdtempSync(join(tmpdir(), "fathom-mcp-pulse-"));
    pulseServer = createFathomMcpServer({ scenesDir: pulseDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    pulseClient = new Client({ name: "fathom-mcp-pulse", version: "0.0.0" });
    await Promise.all([pulseClient.connect(clientTransport), pulseServer.connect(serverTransport)]);

    // Scene A: one keyed node + one pending proposal (stays pending).
    const sceneA = addElement(createScene("page:pulse-a"), "nodes", {
      semantic_type: "concept",
      title: "Captura A1",
      provenance: HUMAN,
      key: "A1",
    });
    const proposedA = proposeAction(sceneA, {
      change_kind: "modify",
      target: "A1",
      preview: "Rename A1",
      origin: "agent:architect",
      payload: { element_id: sceneA.semantic_layer.nodes[0].id, patch: { title: "Renamed" } },
    });
    saveScene(pulseDir, proposedA);

    // Scene B: one keyed node (session scope), no proposals.
    saveScene(pulseDir, addElement(createScene("page:pulse-b"), "nodes", {
      semantic_type: "concept",
      title: "Captura B1",
      provenance: HUMAN,
      key: "B1",
    }));

    // Board: two spaces, the adapter, and four sessions.
    let board = createBoard();
    board.spaces.push(
      { space_id: "page:pulse-a", kind: "primary", title: "A", status: "open" },
      { space_id: "page:pulse-b", kind: "primary", title: "B", status: "open" },
    );
    board = addAdapter(board, PULSE_ADAPTER);

    // S1 in A: running, steered once, with a variant request.
    const s1 = openSession(board, {
      adapter_id: PULSE_ADAPTER.adapter_id,
      originating_space_id: "page:pulse-a",
      scope_keys: ["A1"],
      goal: "run",
    });
    board = transitionSession(s1.board, s1.session.session_id, "running");
    board = steerSession(board, { session_id: s1.session.session_id, instruction: "keep going" });
    board = requestSessionVariants(board, { session_id: s1.session.session_id, scope_keys: ["A1"] });

    // S2 in A: awaiting_input with its open question.
    const s2 = openSession(board, {
      adapter_id: PULSE_ADAPTER.adapter_id,
      originating_space_id: "page:pulse-a",
      scope_keys: ["A1"],
      goal: "ask",
    });
    board = questionSession(transitionSession(s2.board, s2.session.session_id, "running"), {
      session_id: s2.session.session_id,
      prompt: "Which variant?",
    });
    const askedAt = board.work_sessions.find((s) => s.session_id === s2.session.session_id)!.question!.asked_at;

    // S3 in B: running with one returned result.
    const s3 = openSession(board, {
      adapter_id: PULSE_ADAPTER.adapter_id,
      originating_space_id: "page:pulse-b",
      scope_keys: ["B1"],
      goal: "run",
    });
    board = transitionSession(s3.board, s3.session.session_id, "running");
    board = recordResult(board, { session_id: s3.session.session_id, kind: "report", summary: "The findings" });
    const returnedResultId = board.results[board.results.length - 1].result_id;

    // S4 in B: completed (terminal) with one decided (accepted) result.
    const s4 = openSession(board, {
      adapter_id: PULSE_ADAPTER.adapter_id,
      originating_space_id: "page:pulse-b",
      scope_keys: ["B1"],
      goal: "run",
    });
    board = transitionSession(s4.board, s4.session.session_id, "running");
    board = transitionSession(board, s4.session.session_id, "completed");
    board = recordResult(board, { session_id: s4.session.session_id, kind: "code", summary: "Done" });
    const decidedResultId = board.results[board.results.length - 1].result_id;
    board = decideResult(board, { result_id: decidedResultId, outcome: "accepted", actor: "operator" });

    saveBoard(pulseDir, board);
    Object.assign(fixture, {
      runningInA: s1.session.session_id,
      awaitingInA: s2.session.session_id,
      runningInB: s3.session.session_id,
      completedInB: s4.session.session_id,
      returnedResultId,
      decidedResultId,
      askedAt,
    });
  });

  afterAll(async () => {
    await pulseClient.close();
    await pulseServer.close();
    rmSync(pulseDir, { recursive: true, force: true });
  });

  it("renders the draft vs applied control surface per space with board totals", async () => {
    const result = await pulseCall("_board_pulse", {});
    expect(result.isError).toBeFalsy();
    const body = jsonOf<PulseBody>(result);

    expect(body.spaces).toHaveLength(2);
    const rowA = body.spaces.find((s) => s.space_id === "page:pulse-a")!;
    const rowB = body.spaces.find((s) => s.space_id === "page:pulse-b")!;

    // Space A: the pending proposal (draft), the running session with its
    // steer depth and variant request, and the awaiting_input session with
    // its open question (draft); nothing applied yet.
    expect(rowA.draft).toEqual({
      pending_proposals: 1,
      returned_results: 0,
      active_sessions: [
        {
          session_id: fixture.runningInA,
          state: "running",
          steer_queue_depth: 1,
          has_variant_request: true,
        },
        {
          session_id: fixture.awaitingInA,
          state: "awaiting_input",
          steer_queue_depth: 0,
          open_question: { prompt: "Which variant?", asked_at: fixture.askedAt },
          has_variant_request: false,
        },
      ],
    });
    expect(rowA.applied).toEqual({ decided_proposals: 0, terminal_sessions: 0, decided_results: 0 });

    // Space B: the returned result (draft) and the running session (draft);
    // the completed session and the decided result are applied.
    expect(rowB.draft).toEqual({
      pending_proposals: 0,
      returned_results: 1,
      active_sessions: [
        {
          session_id: fixture.runningInB,
          state: "running",
          steer_queue_depth: 0,
          has_variant_request: false,
        },
      ],
    });
    expect(rowB.applied).toEqual({ decided_proposals: 0, terminal_sessions: 1, decided_results: 1 });

    // Board-level totals (v0.8 T4: open_events is the additive pending-side
    // key — 0 here, the fixture carries no events).
    expect(body.totals).toEqual({
      spaces: 2,
      pending_proposals: 1,
      open_questions: 1,
      returned_results: 1,
      pending_decisions: 3,
      active_sessions: 3,
      open_events: 0,
    });
  });

  it("aligns the board-level pending totals with the _inbox_list aggregation", async () => {
    const pulse = jsonOf<PulseBody>(await pulseCall("_board_pulse", {}));
    const inbox = jsonOf<InboxTotalsBody>(await pulseCall("_inbox_list", {}));
    expect(pulse.totals.pending_proposals).toBe(inbox.totals.proposals);
    expect(pulse.totals.open_questions).toBe(inbox.totals.questions);
    expect(pulse.totals.returned_results).toBe(inbox.totals.results);
    expect(pulse.totals.pending_decisions).toBe(inbox.totals.total);
  });

  it("narrows rows and totals with the space_id filter", async () => {
    const result = await pulseCall("_board_pulse", { space_id: "page:pulse-b" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<PulseBody>(result);
    expect(body.spaces).toHaveLength(1);
    expect(body.spaces[0].space_id).toBe("page:pulse-b");
    expect(body.totals.spaces).toBe(1);
    expect(body.totals.pending_decisions).toBe(1); // the returned result in B
    expect(body.totals.active_sessions).toBe(1); // the running session in B

    const inboxB = jsonOf<InboxTotalsBody>(
      await pulseCall("_inbox_list", { space_id: "page:pulse-b" }),
    );
    expect(body.totals.pending_proposals).toBe(inboxB.totals.proposals);
    expect(body.totals.open_questions).toBe(inboxB.totals.questions);
    expect(body.totals.returned_results).toBe(inboxB.totals.results);
    expect(body.totals.pending_decisions).toBe(inboxB.totals.total);
  });

  it("rejects an invalid space_id with invalid_input", async () => {
    const result = await pulseCall("_board_pulse", { space_id: "not-a-space" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("maps a missing board to board_not_found", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-mcp-pulse-noboard-"));
    const orphanServer = createFathomMcpServer({ scenesDir: dir });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const orphanClient = new Client({ name: "fathom-mcp-pulse-noboard", version: "0.0.0" });
    try {
      await Promise.all([orphanClient.connect(ct), orphanServer.connect(st)]);
      const result = (await orphanClient.callTool({ name: "_board_pulse", arguments: {} })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("board_not_found");
      // the server keeps serving the frozen surface
      const { tools } = await orphanClient.listTools();
      expect(tools).toHaveLength(FROZEN_TOOLS.length);
    } finally {
      await orphanClient.close();
      await orphanServer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is read-only: repeated calls leave the board untouched", async () => {
    const boardBefore = readFileSync(join(pulseDir, "board.json"), "utf8");
    await pulseCall("_board_pulse", {});
    await pulseCall("_board_pulse", { space_id: "page:pulse-a" });
    expect(readFileSync(join(pulseDir, "board.json"), "utf8")).toBe(boardBefore);
  });
});

// ---------------------------------------------------------------------------
// v0.8 command log (odd/tasks/fathom-core-v0.8.md T1): the read-only
// _command_log tool over the append-only typed command log. A dedicated
// scenesDir keeps the fixture exact: three recorded commands (two of one
// kind, two spaces, one board-less) and NO board.json — the log is a
// separate document from board.json, so the tool must work without a board.
// ---------------------------------------------------------------------------

describe("_command_log (v0.8 command log)", () => {
  let logDir: string;
  let logServer: McpServer;
  let logClient: Client;

  async function logCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await logClient.callTool({ name, arguments: args })) as CallToolResult;
  }

  /** One command log entry as returned by _command_log. */
  interface CommandLogEntryBody {
    command_id: string;
    kind: string;
    space_id?: string;
    actor: string;
    payload: Record<string, unknown>;
    recorded_at: string;
  }

  interface CommandLogBody {
    entries: CommandLogEntryBody[];
    total: number;
    truncated?: boolean;
  }

  beforeAll(async () => {
    logDir = mkdtempSync(join(tmpdir(), "fathom-mcp-command-log-"));
    logServer = createFathomMcpServer({ scenesDir: logDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    logClient = new Client({ name: "fathom-mcp-command-log", version: "0.0.0" });
    await Promise.all([logClient.connect(clientTransport), logServer.connect(serverTransport)]);

    // The v0.8 mutators (T2-T4) that will call recordCommand do not exist
    // yet, so the fixture records through the domain function directly.
    recordCommand(logDir, {
      kind: "cmd:event-published",
      actor: "agent:architect",
      space_id: "page:log-a",
      payload: { severity: "high" },
    });
    recordCommand(logDir, {
      kind: "cmd:handoff-proposed",
      actor: "agent:planner",
      space_id: "page:log-b",
      payload: { from: "agent:architect", to: "agent:builder" },
    });
    recordCommand(logDir, {
      kind: "cmd:event-published",
      actor: "agent:architect",
      payload: { severity: "low" },
    });
  });

  afterAll(async () => {
    await logClient.close();
    await logServer.close();
    rmSync(logDir, { recursive: true, force: true });
  });

  it("reads the log oldest-first with the exact entry shape, without any board.json", async () => {
    // The storage decision pinned through the tool: the log is a separate
    // document from board.json — no board exists in this fixture at all.
    expect(existsSync(join(logDir, "board.json"))).toBe(false);
    const result = await logCall("_command_log", {});
    expect(result.isError).toBeFalsy();
    const body = jsonOf<CommandLogBody>(result);
    expect(body.total).toBe(3);
    expect(body.truncated).toBeUndefined();
    expect(body.entries).toHaveLength(3);
    // Oldest-first: append order.
    expect(body.entries.map((e) => e.payload)).toEqual([
      { severity: "high" },
      { from: "agent:architect", to: "agent:builder" },
      { severity: "low" },
    ]);
    for (const entry of body.entries) {
      expect(Object.keys(entry).sort()).toEqual([
        "actor",
        "command_id",
        "kind",
        "payload",
        "recorded_at",
        ...(entry.space_id !== undefined ? ["space_id"] : []),
      ]);
      expect(entry.command_id).toMatch(/^clog:/);
      expect(Number.isNaN(Date.parse(entry.recorded_at))).toBe(false);
    }
  });

  it("filters by kind (exact) and by space_id", async () => {
    const byKind = jsonOf<CommandLogBody>(await logCall("_command_log", { kind: "cmd:event-published" }));
    expect(byKind.total).toBe(2);
    expect(byKind.entries.every((e) => e.kind === "cmd:event-published")).toBe(true);

    const bySpace = jsonOf<CommandLogBody>(await logCall("_command_log", { space_id: "page:log-b" }));
    expect(bySpace.total).toBe(1);
    expect(bySpace.entries[0].kind).toBe("cmd:handoff-proposed");

    const combined = jsonOf<CommandLogBody>(
      await logCall("_command_log", { kind: "cmd:event-published", space_id: "page:log-a" }),
    );
    expect(combined.total).toBe(1);
    expect(combined.entries[0].payload).toEqual({ severity: "high" });
  });

  it("truncates at the limit and reports truncated with the full total", async () => {
    const body = jsonOf<CommandLogBody>(await logCall("_command_log", { limit: 2 }));
    expect(body.entries).toHaveLength(2);
    expect(body.truncated).toBe(true);
    expect(body.total).toBe(3);
  });

  it("rejects an invalid limit with invalid_input", async () => {
    for (const bad of [0, 501, 2.5]) {
      const result = await logCall("_command_log", { limit: bad });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("invalid_input");
    }
  });

  it("rejects an invalid space_id with invalid_input", async () => {
    const result = await logCall("_command_log", { space_id: "not-a-space" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("rejects an invalid kind grammar with invalid_input", async () => {
    const result = await logCall("_command_log", { kind: "event" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("is read-only: repeated calls leave the log byte-identical", async () => {
    const logFile = join(logDir, "command-log.json");
    const logBefore = readFileSync(logFile, "utf8");
    await logCall("_command_log", {});
    await logCall("_command_log", { kind: "cmd:event-published", limit: 1 });
    expect(readFileSync(logFile, "utf8")).toBe(logBefore);
  });
});

// ---------------------------------------------------------------------------
// v0.7c hardening (odd/tasks/fathom-core-v0.5.md L5 follow-ups)
//
// ---------------------------------------------------------------------------
// v0.8 T2 (odd/tasks/fathom-core-v0.8.md): the typed relation layer over the
// frozen MCP surface. Relations are first-class typed records in the additive
// `semantic_layer.relations[]` collection (schema 0.4.0, upgrade on read);
// edits travel as `relate`/`unrelate` proposals through the existing
// _scene_propose/_proposal_decide flow (ADR 0005) and are recorded in the
// append-only command log. The 27 existing tools keep their exact frozen
// shape; `_relation_list` is the one additive tool.
// ---------------------------------------------------------------------------

/** Seed a scene with three keyed nodes (A1 claim, A2 evidence, A3 decision) and save it. */
function seedRelationSpace(spaceId: string): { scene: Scene; a1: string; a2: string; a3: string } {
  let scene = createScene(spaceId);
  scene = addElement(scene, "nodes", { semantic_type: "concept", title: "claim", provenance: HUMAN, key: "A1" });
  scene = addElement(scene, "nodes", { semantic_type: "concept", title: "evidence", provenance: HUMAN, key: "A2" });
  scene = addElement(scene, "nodes", { semantic_type: "concept", title: "decision", provenance: HUMAN, key: "A3" });
  saveScene(scenesDir, scene);
  return {
    scene,
    a1: scene.semantic_layer.nodes[0].id,
    a2: scene.semantic_layer.nodes[1].id,
    a3: scene.semantic_layer.nodes[2].id,
  };
}

/** Propose a relate change through the full flow and decide it accepted; returns the created relation_id. */
async function decideRelate(spaceId: string, payload: Record<string, unknown>): Promise<string> {
  const propose = await call("_scene_propose", {
    space_id: spaceId,
    change_kind: "relate",
    target: `${String(payload.source)} -> ${String(payload.target)}`,
    preview: "test relation",
    origin: "agent:tester",
    payload,
  });
  expect(propose.isError).toBeFalsy();
  const proposalId = jsonOf<ProposeBody>(propose).proposal_id;
  const decide = await call("_proposal_decide", {
    space_id: spaceId,
    proposal_id: proposalId,
    outcome: "accepted",
    actor: "operator",
  });
  expect(decide.isError).toBeFalsy();
  const scene = getScene(scenesDir, spaceId);
  const rel = scene.semantic_layer.relations.find(
    (r) => r.rel_type === payload.rel_type && r.source === payload.source && r.target === payload.target,
  );
  expect(rel).toBeDefined();
  return (rel as Relation).relation_id;
}

describe("_relation_list (v0.8 T2 typed relations)", () => {
  const spaceId = "page:rel-list";
  let a1 = "";
  let a2 = "";
  let a3 = "";
  let relEvidence = "";
  let relDecides = "";

  beforeAll(async () => {
    const seeded = seedRelationSpace(spaceId);
    a1 = seeded.a1;
    a2 = seeded.a2;
    a3 = seeded.a3;
    relEvidence = await decideRelate(spaceId, { rel_type: "rel:evidence-for", source: a1, target: a2, label: "evidence" });
    relDecides = await decideRelate(spaceId, { rel_type: "rel:decides", source: a2, target: a3 });
  });

  it("lists the scene's relations with the full record shape", async () => {
    const result = await call("_relation_list", { space_id: spaceId });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ relations: Relation[] }>(result);
    expect(body.relations).toHaveLength(2);
    const evidence = body.relations.find((r) => r.relation_id === relEvidence) as Relation;
    expect(evidence.rel_type).toBe("rel:evidence-for");
    expect(evidence.source).toBe(a1);
    expect(evidence.target).toBe(a2);
    expect(evidence.label).toBe("evidence");
    expect(evidence.provenance).toEqual({ kind: "agent", origin: "agent:tester" });
    expect(evidence.relation_id).toMatch(/^relrec:/);
    expect(Number.isNaN(Date.parse(evidence.created_at))).toBe(false);
  });

  it("lists an empty collection for a scene without relations", async () => {
    seedRelationSpace("page:rel-list-empty");
    const result = await call("_relation_list", { space_id: "page:rel-list-empty" });
    expect(result.isError).toBeFalsy();
    expect(jsonOf<{ relations: Relation[] }>(result).relations).toEqual([]);
  });

  it("filters by exact rel_type and by element_id (either endpoint)", async () => {
    const byType = await call("_relation_list", { space_id: spaceId, rel_type: "rel:decides" });
    expect(jsonOf<{ relations: Relation[] }>(byType).relations.map((r) => r.relation_id)).toEqual([relDecides]);
    // A2 is the target of the evidence relation and the source of the decides one.
    const byA2 = await call("_relation_list", { space_id: spaceId, element_id: a2 });
    expect(jsonOf<{ relations: Relation[] }>(byA2).relations).toHaveLength(2);
    const byA1 = await call("_relation_list", { space_id: spaceId, element_id: a1 });
    expect(jsonOf<{ relations: Relation[] }>(byA1).relations.map((r) => r.relation_id)).toEqual([relEvidence]);
    // Combined filters intersect; an unknown element matches nothing (never an error).
    const combined = await call("_relation_list", { space_id: spaceId, rel_type: "rel:evidence-for", element_id: a3 });
    expect(jsonOf<{ relations: Relation[] }>(combined).relations).toEqual([]);
    const ghost = await call("_relation_list", { space_id: spaceId, element_id: "el:ghost" });
    expect(jsonOf<{ relations: Relation[] }>(ghost).relations).toEqual([]);
  });

  it("rejects an invalid rel_type filter with invalid_relation_type", async () => {
    const result = await call("_relation_list", { space_id: spaceId, rel_type: "evidence" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_relation_type");
  });

  it("rejects an invalid space_id with invalid_input and a missing space with scene_not_found", async () => {
    const badSpace = await call("_relation_list", { space_id: "not-a-space" });
    expect(badSpace.isError).toBe(true);
    expect(textOf(badSpace)).toContain("invalid_input");
    const missing = await call("_relation_list", { space_id: "page:rel-list-missing" });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("scene_not_found");
  });

  it("is read-only: repeated reads leave the scene byte-identical", async () => {
    const file = sceneFilePath(scenesDir, spaceId);
    const before = readFileSync(file, "utf8");
    await call("_relation_list", { space_id: spaceId });
    await call("_relation_list", { space_id: spaceId, rel_type: "rel:decides", element_id: a2 });
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});

describe("relation proposal flow (v0.8 T2: _scene_propose + _proposal_decide)", () => {
  it("proposes a relate change as pending, applies it on acceptance and records cmd:relation-added", async () => {
    const spaceId = "page:rel-flow-add";
    const { a1, a2 } = seedRelationSpace(spaceId);
    // Pending never mutates content (INV-12).
    const propose = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "relate",
      target: "A1 -> A2",
      preview: "Link A1 as evidence for A2",
      origin: "agent:tester",
      payload: { rel_type: "rel:evidence-for", source: a1, target: a2, label: "evidence" },
    });
    expect(propose.isError).toBeFalsy();
    const proposalId = jsonOf<ProposeBody>(propose).proposal_id;
    expect(getScene(scenesDir, spaceId).semantic_layer.relations).toEqual([]);

    const decide = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decide.isError).toBeFalsy();
    const body = jsonOf<DecisionBody>(decide);
    expect(body.state).toBe("accepted");
    expect(body.command_id).toMatch(/^clog:/);

    // The relation reached content with the proposal's origin as provenance.
    const scene = getScene(scenesDir, spaceId);
    expect(scene.semantic_layer.relations).toHaveLength(1);
    const rel = scene.semantic_layer.relations[0];
    expect(rel.rel_type).toBe("rel:evidence-for");
    expect(rel.source).toBe(a1);
    expect(rel.target).toBe(a2);
    expect(rel.label).toBe("evidence");
    expect(rel.provenance).toEqual({ kind: "agent", origin: "agent:tester" });

    // The mutation is recorded in the append-only command log (T1 grammar).
    const log = listCommands(scenesDir, { kind: "cmd:relation-added", space_id: spaceId });
    expect(log.total).toBe(1);
    expect(log.entries[0].actor).toBe("operator");
    expect(log.entries[0].payload).toEqual({
      relation_id: rel.relation_id,
      rel_type: "rel:evidence-for",
      source: a1,
      target: a2,
    });

    // And it is readable through _relation_list.
    const list = await call("_relation_list", { space_id: spaceId });
    expect(jsonOf<{ relations: Relation[] }>(list).relations).toHaveLength(1);
  });

  it("applies an unrelate on acceptance and records cmd:relation-removed", async () => {
    const spaceId = "page:rel-flow-remove";
    const { a1, a2 } = seedRelationSpace(spaceId);
    const relId = await decideRelate(spaceId, { rel_type: "rel:evidence-for", source: a1, target: a2 });

    const propose = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "unrelate",
      target: relId,
      preview: "Drop the evidence link",
      origin: "agent:tester",
      payload: { relation_id: relId },
    });
    expect(propose.isError).toBeFalsy();
    const decide = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(propose).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decide.isError).toBeFalsy();
    const body = jsonOf<DecisionBody>(decide);
    expect(body.state).toBe("accepted");
    expect(body.command_id).toMatch(/^clog:/);

    expect(getScene(scenesDir, spaceId).semantic_layer.relations).toEqual([]);
    const log = listCommands(scenesDir, { kind: "cmd:relation-removed", space_id: spaceId });
    expect(log.total).toBe(1);
    expect(log.entries[0].payload).toEqual({ relation_id: relId });
  });

  it("a rejected relation proposal leaves content and the command log untouched", async () => {
    const spaceId = "page:rel-flow-reject";
    const { a1, a2 } = seedRelationSpace(spaceId);
    const propose = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "relate",
      target: "A1 -> A2",
      preview: "p",
      origin: "agent:tester",
      payload: { rel_type: "rel:evidence-for", source: a1, target: a2 },
    });
    const decide = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(propose).proposal_id,
      outcome: "rejected",
      actor: "operator",
      rationale: "not this one",
    });
    expect(decide.isError).toBeFalsy();
    const body = jsonOf<DecisionBody>(decide);
    expect(body.state).toBe("rejected");
    expect(body.command_id).toBeUndefined();
    expect(getScene(scenesDir, spaceId).semantic_layer.relations).toEqual([]);
    expect(listCommands(scenesDir, { kind: "cmd:relation-added", space_id: spaceId }).total).toBe(0);
    expect(listCommands(scenesDir, { kind: "cmd:relation-removed", space_id: spaceId }).total).toBe(0);
  });

  it("a non-relation decision records no relation command", async () => {
    const spaceId = "page:rel-flow-other";
    seedRelationSpace(spaceId);
    const propose = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A4",
      preview: "add a node",
      origin: "agent:tester",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A4", provenance: HUMAN, key: "A4" } },
    });
    expect(propose.isError).toBeFalsy();
    const decide = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<ProposeBody>(propose).proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decide.isError).toBeFalsy();
    expect(jsonOf<DecisionBody>(decide).command_id).toBeUndefined();
    // Scoped to this space: the command log is per-scenesDir and earlier
    // relation-flow tests in this file recorded commands on their own spaces.
    expect(listCommands(scenesDir, { space_id: spaceId }).total).toBe(0);
  });

  it("validates relate/unrelate payloads at the boundary and the domain", async () => {
    const spaceId = "page:rel-flow-validate";
    const { a1, a2 } = seedRelationSpace(spaceId);

    // Malformed payload shape -> invalid_payload at the boundary.
    const badShape = await call("_scene_propose", {
      space_id: spaceId, change_kind: "relate", target: "t", preview: "p", origin: "o",
      payload: { rel_type: 42, source: a1, target: a2 },
    });
    expect(badShape.isError).toBe(true);
    expect(textOf(badShape)).toContain("invalid_payload");

    // Unknown field -> invalid_payload (the boundary schema is strict).
    const extraField = await call("_scene_propose", {
      space_id: spaceId, change_kind: "relate", target: "t", preview: "p", origin: "o",
      payload: { rel_type: "rel:x", source: a1, target: a2, weight: 3 },
    });
    expect(extraField.isError).toBe(true);
    expect(textOf(extraField)).toContain("invalid_payload");

    // Bad rel_type grammar -> invalid_relation_type (the domain owns the grammar).
    const badType = await call("_scene_propose", {
      space_id: spaceId, change_kind: "relate", target: "t", preview: "p", origin: "o",
      payload: { rel_type: "evidence", source: a1, target: a2 },
    });
    expect(badType.isError).toBe(true);
    expect(textOf(badType)).toContain("invalid_relation_type");

    // Unknown endpoint -> unknown_target (the domain owns existence).
    const ghost = await call("_scene_propose", {
      space_id: spaceId, change_kind: "relate", target: "t", preview: "p", origin: "o",
      payload: { rel_type: "rel:x", source: "el:ghost", target: a2 },
    });
    expect(ghost.isError).toBe(true);
    expect(textOf(ghost)).toContain("unknown_target");

    // unrelate: malformed shape -> invalid_payload; unknown relation_id -> unknown_target.
    const badUnrelate = await call("_scene_propose", {
      space_id: spaceId, change_kind: "unrelate", target: "t", preview: "p", origin: "o",
      payload: { relation_id: 42 },
    });
    expect(badUnrelate.isError).toBe(true);
    expect(textOf(badUnrelate)).toContain("invalid_payload");
    const unknownRel = await call("_scene_propose", {
      space_id: spaceId, change_kind: "unrelate", target: "t", preview: "p", origin: "o",
      payload: { relation_id: "relrec:ghost" },
    });
    expect(unknownRel.isError).toBe(true);
    expect(textOf(unknownRel)).toContain("unknown_target");

    // Nothing was written by any rejected call.
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// v0.8 T3 (odd/tasks/fathom-core-v0.8.md): the agent org chart over the
// frozen MCP surface. Delegation links are board topology drawn/removed
// through human-actor tools (the _adapter_add/_adapter_remove convention,
// NOT the proposal flow); handoffs travel as proposals (pending never
// applies; only a human decision via _handoff_decide reaches a terminal
// state) and their lifecycle is recorded in the command log; _board_pulse
// gains the additive org_chart team-view dimension. A dedicated scenesDir
// keeps the fixture exact: two adapters, two sessions, one space.
// ---------------------------------------------------------------------------

describe("v0.8 T3 org chart (delegation links, handoffs, team view)", () => {
  let orgDir: string;
  let orgServer: McpServer;
  let orgClient: Client;
  const ALPHA = "adp:alpha";
  const BETA = "adp:beta";
  let s1 = "";
  let s2 = "";

  async function orgCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await orgClient.callTool({ name, arguments: args })) as CallToolResult;
  }

  /** One delegation link as returned by the org chart tools. */
  interface DelegationLinkBody {
    link_id: string;
    from: string;
    to: string;
    kind?: string;
    created_at: string;
  }
  interface DelegationAddBody {
    link: DelegationLinkBody;
    command_id?: string;
  }
  interface DelegationRemoveBody {
    link_id: string;
    removed: boolean;
    command_id?: string;
  }
  /** One handoff record as returned by the handoff tools. */
  interface HandoffBody {
    handoff_id: string;
    from: string;
    to: string;
    scope: string;
    goal: string;
    state: string;
    proposed_at: string;
    decided_at?: string;
    decision?: { actor: string; timestamp: string; rationale?: string };
  }
  interface HandoffProposeBody {
    handoff: HandoffBody;
    command_id?: string;
  }
  interface HandoffDecideBody {
    handoff: HandoffBody;
    command_id?: string;
  }
  /** One org chart member of the _board_pulse org_chart dimension. */
  interface OrgChartMemberBody {
    member_id: string;
    member_kind: string;
    active_sessions?: number;
    state?: string;
    delegation_links_in: number;
    delegation_links_out: number;
    pending_handoffs_in: number;
    pending_handoffs_out: number;
    decided_handoffs_in: number;
    decided_handoffs_out: number;
  }
  interface OrgChartBody {
    members: OrgChartMemberBody[];
    totals: {
      members: number;
      adapters: number;
      sessions: number;
      delegation_links: number;
      pending_handoffs: number;
      decided_handoffs: number;
    };
  }
  interface PulseWithOrgBody {
    spaces: { space_id: string; draft: unknown; applied: unknown }[];
    totals: { spaces: number; pending_decisions: number; active_sessions: number };
    org_chart: OrgChartBody;
  }

  beforeAll(async () => {
    orgDir = mkdtempSync(join(tmpdir(), "fathom-mcp-org-"));
    orgServer = createFathomMcpServer({ scenesDir: orgDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    orgClient = new Client({ name: "fathom-mcp-org", version: "0.0.0" });
    await Promise.all([orgClient.connect(clientTransport), orgServer.connect(serverTransport)]);

    // Fixture: one space with a scene, two adapters, two sessions over alpha
    // (s1 running, s2 requested).
    saveScene(
      orgDir,
      addElement(createScene("page:org"), "nodes", {
        semantic_type: "concept",
        title: "Org node",
        provenance: HUMAN,
        key: "A1",
      }),
    );
    let board = createBoard();
    board.spaces.push({ space_id: "page:org", kind: "primary", title: "Org", status: "open" });
    board = addAdapter(board, {
      adapter_id: ALPHA,
      kind: "mcp",
      endpoint: "http://127.0.0.1:1",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    board = addAdapter(board, {
      adapter_id: BETA,
      kind: "acp",
      endpoint: "http://127.0.0.1:2",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    const opened1 = openSession(board, {
      adapter_id: ALPHA,
      originating_space_id: "page:org",
      scope_keys: ["A1"],
      goal: "first",
    });
    board = transitionSession(opened1.board, opened1.session.session_id, "running");
    s1 = opened1.session.session_id;
    const opened2 = openSession(board, {
      adapter_id: ALPHA,
      originating_space_id: "page:org",
      scope_keys: ["A1"],
      goal: "second",
    });
    board = opened2.board;
    s2 = opened2.session.session_id;
    saveBoard(orgDir, board);
  });

  afterAll(async () => {
    await orgClient.close();
    await orgServer.close();
    rmSync(orgDir, { recursive: true, force: true });
  });

  describe("_delegation_add (human-actor topology)", () => {
    it("draws a link, records cmd:delegation-added and shows it on the board", async () => {
      const result = await orgCall("_delegation_add", { from: ALPHA, to: BETA, kind: "mentors", actor: "operator" });
      expect(result.isError).toBeFalsy();
      const body = jsonOf<DelegationAddBody>(result);
      expect(body.link.link_id).toMatch(/^dlg:/);
      expect(body.link.from).toBe(ALPHA);
      expect(body.link.to).toBe(BETA);
      expect(body.link.kind).toBe("mentors");
      expect(Number.isNaN(Date.parse(body.link.created_at))).toBe(false);
      expect(body.command_id).toMatch(/^clog:/);

      const board = getBoard(orgDir);
      expect(board.delegation_links).toHaveLength(1);
      expect(board.delegation_links![0].link_id).toBe(body.link.link_id);

      const log = listCommands(orgDir, { kind: "cmd:delegation-added" });
      expect(log.total).toBe(1);
      expect(log.entries[0].actor).toBe("operator");
      expect(log.entries[0].payload).toEqual({
        link_id: body.link.link_id,
        from: ALPHA,
        to: BETA,
      });
    });

    it("accepts session endpoints and omits the optional kind", async () => {
      const result = await orgCall("_delegation_add", { from: s1, to: BETA, actor: "operator" });
      expect(result.isError).toBeFalsy();
      const body = jsonOf<DelegationAddBody>(result);
      expect(body.link.from).toBe(s1);
      expect(body.link.kind).toBeUndefined();
    });

    it("rejects unknown endpoints, self-links, duplicates and blank actors with the typed codes", async () => {
      const unknownAdapter = await orgCall("_delegation_add", { from: "adp:ghost", to: BETA, actor: "operator" });
      expect(unknownAdapter.isError).toBe(true);
      expect(textOf(unknownAdapter)).toContain("unknown_adapter");

      const unknownSession = await orgCall("_delegation_add", { from: "ses:ghost", to: BETA, actor: "operator" });
      expect(unknownSession.isError).toBe(true);
      expect(textOf(unknownSession)).toContain("unknown_session");

      const self = await orgCall("_delegation_add", { from: ALPHA, to: ALPHA, actor: "operator" });
      expect(self.isError).toBe(true);
      expect(textOf(self)).toContain("invalid_input");

      // The alpha -> beta link already exists from the first test: duplicate.
      const duplicate = await orgCall("_delegation_add", { from: ALPHA, to: BETA, actor: "operator" });
      expect(duplicate.isError).toBe(true);
      expect(textOf(duplicate)).toContain("duplicate_link");

      const blankActor = await orgCall("_delegation_add", { from: ALPHA, to: BETA, actor: "  " });
      expect(blankActor.isError).toBe(true);
      expect(textOf(blankActor)).toContain("invalid_input");

      const badGrammar = await orgCall("_delegation_add", { from: "el:ghost", to: BETA, actor: "operator" });
      expect(badGrammar.isError).toBe(true);
      expect(textOf(badGrammar)).toContain("invalid_input");

      // Nothing new was written by any rejected call.
      expect(getBoard(orgDir).delegation_links).toHaveLength(2);
    });
  });

  describe("_delegation_remove (human-actor topology)", () => {
    it("removes the link, records cmd:delegation-removed and refuses unknown ids", async () => {
      const board = getBoard(orgDir);
      const linkId = board.delegation_links!.find((l) => l.from === ALPHA)!.link_id;
      const result = await orgCall("_delegation_remove", { link_id: linkId, actor: "operator" });
      expect(result.isError).toBeFalsy();
      const body = jsonOf<DelegationRemoveBody>(result);
      expect(body).toMatchObject({ link_id: linkId, removed: true });
      expect(body.command_id).toMatch(/^clog:/);
      expect(getBoard(orgDir).delegation_links!.map((l) => l.link_id)).not.toContain(linkId);

      const log = listCommands(orgDir, { kind: "cmd:delegation-removed" });
      expect(log.total).toBe(1);
      expect(log.entries[0].payload).toEqual({ link_id: linkId });

      const unknown = await orgCall("_delegation_remove", { link_id: "dlg:ghost", actor: "operator" });
      expect(unknown.isError).toBe(true);
      expect(textOf(unknown)).toContain("unknown_link");

      const blankActor = await orgCall("_delegation_remove", { link_id: linkId, actor: "" });
      expect(blankActor.isError).toBe(true);
      expect(textOf(blankActor)).toContain("invalid_input");
    });
  });

  describe("_handoff_propose / _handoff_decide (handoffs travel as proposals)", () => {
    it("proposes a pending handoff, records cmd:handoff-proposed and never applies silently", async () => {
      const result = await orgCall("_handoff_propose", {
        from: ALPHA,
        to: BETA,
        scope: "the research scope",
        goal: "collect the evidence",
      });
      expect(result.isError).toBeFalsy();
      const body = jsonOf<HandoffProposeBody>(result);
      expect(body.handoff.handoff_id).toMatch(/^hnd:/);
      expect(body.handoff.state).toBe("pending");
      expect(body.handoff.scope).toBe("the research scope");
      expect(body.handoff.goal).toBe("collect the evidence");
      expect(body.handoff.decision).toBeUndefined();
      expect(body.command_id).toMatch(/^clog:/);

      const board = getBoard(orgDir);
      expect(board.handoffs).toHaveLength(1);
      expect(board.handoffs![0].state).toBe("pending");

      const log = listCommands(orgDir, { kind: "cmd:handoff-proposed" });
      expect(log.total).toBe(1);
      expect(log.entries[0].actor).toBe(ALPHA);
      expect(log.entries[0].payload).toEqual({
        handoff_id: body.handoff.handoff_id,
        from: ALPHA,
        to: BETA,
      });
    });

    it("an accepted decision records the handoff and cmd:handoff-accepted", async () => {
      const board = getBoard(orgDir);
      const handoffId = board.handoffs![0].handoff_id;
      const result = await orgCall("_handoff_decide", {
        handoff_id: handoffId,
        outcome: "accepted",
        actor: "operator",
        rationale: "beta owns this",
      });
      expect(result.isError).toBeFalsy();
      const body = jsonOf<HandoffDecideBody>(result);
      expect(body.handoff.state).toBe("accepted");
      expect(body.handoff.decision?.actor).toBe("operator");
      expect(body.handoff.decision?.rationale).toBe("beta owns this");
      expect(Number.isNaN(Date.parse(body.handoff.decided_at!))).toBe(false);
      expect(body.command_id).toMatch(/^clog:/);

      const log = listCommands(orgDir, { kind: "cmd:handoff-accepted" });
      expect(log.total).toBe(1);
      expect(log.entries[0].actor).toBe("operator");
      expect(log.entries[0].payload).toEqual({ handoff_id: handoffId, from: ALPHA, to: BETA });
    });

    it("a rejected decision records cmd:handoff-rejected; re-deciding errors already_decided", async () => {
      const pending = await orgCall("_handoff_propose", { from: s1, to: BETA, scope: "s", goal: "g" });
      expect(pending.isError).toBeFalsy();
      const handoffId = jsonOf<HandoffProposeBody>(pending).handoff.handoff_id;
      const rejected = await orgCall("_handoff_decide", {
        handoff_id: handoffId,
        outcome: "rejected",
        actor: "operator",
      });
      expect(rejected.isError).toBeFalsy();
      expect(jsonOf<HandoffDecideBody>(rejected).handoff.state).toBe("rejected");
      expect(listCommands(orgDir, { kind: "cmd:handoff-rejected" }).total).toBe(1);

      const again = await orgCall("_handoff_decide", { handoff_id: handoffId, outcome: "accepted", actor: "operator" });
      expect(again.isError).toBe(true);
      expect(textOf(again)).toContain("already_decided");

      const unknown = await orgCall("_handoff_decide", { handoff_id: "hnd:ghost", outcome: "accepted", actor: "operator" });
      expect(unknown.isError).toBe(true);
      expect(textOf(unknown)).toContain("unknown_handoff");

      const badOutcome = await orgCall("_handoff_decide", { handoff_id: "hnd:x", outcome: "modified", actor: "operator" });
      expect(badOutcome.isError).toBe(true);
      expect(textOf(badOutcome)).toContain("invalid_outcome");

      const blankActor = await orgCall("_handoff_decide", { handoff_id: "hnd:x", outcome: "accepted", actor: " " });
      expect(blankActor.isError).toBe(true);
      expect(textOf(blankActor)).toContain("invalid_actor");
    });

    it("validates the proposal inputs: bounds, self-handoff, unknown endpoints", async () => {
      const overBound = await orgCall("_handoff_propose", { from: ALPHA, to: BETA, scope: "x".repeat(2001), goal: "g" });
      expect(overBound.isError).toBe(true);
      expect(textOf(overBound)).toContain("invalid_input");

      const blankGoal = await orgCall("_handoff_propose", { from: ALPHA, to: BETA, scope: "s", goal: "   " });
      expect(blankGoal.isError).toBe(true);
      expect(textOf(blankGoal)).toContain("invalid_input");

      const self = await orgCall("_handoff_propose", { from: ALPHA, to: ALPHA, scope: "s", goal: "g" });
      expect(self.isError).toBe(true);
      expect(textOf(self)).toContain("invalid_input");

      const unknown = await orgCall("_handoff_propose", { from: "adp:ghost", to: BETA, scope: "s", goal: "g" });
      expect(unknown.isError).toBe(true);
      expect(textOf(unknown)).toContain("unknown_adapter");

      // Nothing new was written by any rejected call.
      expect(getBoard(orgDir).handoffs).toHaveLength(2);
    });
  });

  describe("_board_pulse org_chart dimension (additive output)", () => {
    it("renders the team view: members, links in/out, pending vs decided handoffs", async () => {
      // Seed org chart state through the domain: one more pending handoff.
      const board = getBoard(orgDir);
      const withPending = proposeHandoff(board, { from: BETA, to: s2, scope: "s", goal: "g" });
      saveBoard(orgDir, withPending);

      const result = await orgCall("_board_pulse", {});
      expect(result.isError).toBeFalsy();
      const body = jsonOf<PulseWithOrgBody>(result);

      // PRESERVE: the draft vs applied separation is intact.
      expect(body.spaces).toHaveLength(1);
      expect(body.spaces[0].space_id).toBe("page:org");
      expect(body.totals.spaces).toBe(1);
      expect(body.totals.active_sessions).toBe(2);

      const chart = body.org_chart;
      expect(chart.members.map((m) => m.member_id)).toEqual([ALPHA, BETA, s1, s2]);
      const alpha = chart.members.find((m) => m.member_id === ALPHA)!;
      const beta = chart.members.find((m) => m.member_id === BETA)!;
      const s1Member = chart.members.find((m) => m.member_id === s1)!;

      expect(alpha.member_kind).toBe("adapter");
      expect(alpha.active_sessions).toBe(2);
      expect(alpha.delegation_links_out).toBe(0); // the alpha -> beta link was removed above
      expect(alpha.delegation_links_in).toBe(0);
      expect(alpha.pending_handoffs_out).toBe(0);
      expect(alpha.decided_handoffs_out).toBe(1); // the accepted alpha -> beta handoff
      expect(alpha.state).toBeUndefined();

      expect(beta.member_kind).toBe("adapter");
      expect(beta.delegation_links_in).toBe(1); // s1 -> beta
      expect(beta.pending_handoffs_out).toBe(1); // beta -> s2 pending
      // Decided = terminal: the accepted alpha -> beta AND the rejected s1 -> beta.
      expect(beta.decided_handoffs_in).toBe(2);

      expect(s1Member.member_kind).toBe("session");
      expect(s1Member.state).toBe("running");
      expect(s1Member.active_sessions).toBeUndefined();
      expect(s1Member.delegation_links_out).toBe(1); // s1 -> beta

      const s2Member = chart.members.find((m) => m.member_id === s2)!;
      expect(s2Member.member_kind).toBe("session");
      expect(s2Member.state).toBe("requested");
      expect(s2Member.pending_handoffs_in).toBe(1); // beta -> s2 pending

      expect(chart.totals).toEqual({
        members: 4,
        adapters: 2,
        sessions: 2,
        delegation_links: 1,
        pending_handoffs: 1,
        decided_handoffs: 2,
      });
    });

    it("is read-only: repeated calls leave the board byte-identical", async () => {
      const before = readFileSync(join(orgDir, "board.json"), "utf8");
      await orgCall("_board_pulse", {});
      await orgCall("_board_pulse", { space_id: "page:org" });
      expect(readFileSync(join(orgDir, "board.json"), "utf8")).toBe(before);
    });
  });

  describe("_adapter_remove cascade (org chart traces never dangle)", () => {
    it("removing an adapter removes its delegation links and pending handoffs from the board", async () => {
      // Seed: a link beta -> s2 and a pending handoff alpha -> beta.
      let board = getBoard(orgDir);
      board = addDelegationLink(board, { from: BETA, to: s2 });
      board = proposeHandoff(board, { from: ALPHA, to: BETA, scope: "s", goal: "g" });
      saveBoard(orgDir, board);

      const result = await orgCall("_adapter_remove", { adapter_id: ALPHA });
      expect(result.isError).toBeFalsy();

      const after = getBoard(orgDir);
      expect(after.harness_adapters.map((a) => a.adapter_id)).toEqual([BETA]);
      // The links touching alpha are gone; the s1 -> beta and beta -> s2 links stay.
      expect(after.delegation_links!.some((l) => l.from === ALPHA || l.to === ALPHA)).toBe(false);
      expect(after.delegation_links).toHaveLength(2);
      expect(
        after.delegation_links!.every((l) => l.from !== ALPHA && l.to !== ALPHA),
      ).toBe(true);
      // The pending handoff from alpha is gone; decided records stay.
      expect(after.handoffs!.some((h) => h.state === "pending" && (h.from === ALPHA || h.to === ALPHA))).toBe(false);
      expect(after.handoffs!.some((h) => h.state === "accepted")).toBe(true);
      // Past sessions are never orphaned (INV-09).
      expect(after.work_sessions).toHaveLength(2);
    });
  });
});

// ---------------------------------------------------------------------------
// v0.8 T4 tiered event channel (odd/tasks/fathom-core-v0.8.md): the additive
// _event_publish (adapter-actor) and _event_action (action becomes proposal)
// tools, the additive _inbox_list event kind + totals.events and the additive
// _board_pulse events dimension + totals.open_events. A dedicated scenesDir
// keeps the fixture exact: one adapter, one primary space with one keyed node.
// ---------------------------------------------------------------------------

describe("v0.8 T4 tiered event channel (_event_publish / _event_action)", () => {
  let evDir: string;
  let evServer: McpServer;
  let evClient: Client;
  const ADAPTER = "adp:ev";

  async function evCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await evClient.callTool({ name, arguments: args })) as CallToolResult;
  }

  /** One board event as returned by the event tools. */
  interface EventBody {
    event_id: string;
    adapter_id: string;
    severity: string;
    kind: string;
    summary: string;
    space_id?: string;
    published_at: string;
    state: string;
    proposal_id?: string;
  }
  interface EventPublishBody {
    event: EventBody;
    command_id?: string;
  }
  interface EventActionBody {
    event: EventBody;
    proposal_id: string;
    command_id?: string;
  }
  interface EvInboxBody {
    items: { kind: string; space_id?: string; id: string; preview: string; origin: string; queued_at: string | null; queued_age_ms: number | null }[];
    totals: { proposals: number; questions: number; results: number; events: number; total: number };
  }
  interface EvPulseBody {
    totals: { pending_decisions: number; open_events: number };
    events: {
      open_high: number;
      batched_low: number;
      batched_medium: number;
      expired: number;
      actioned: number;
      total: number;
      batched_summaries: string[];
    };
  }

  beforeAll(async () => {
    evDir = mkdtempSync(join(tmpdir(), "fathom-mcp-events-"));
    evServer = createFathomMcpServer({ scenesDir: evDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    evClient = new Client({ name: "fathom-mcp-events", version: "0.0.0" });
    await Promise.all([evClient.connect(clientTransport), evServer.connect(serverTransport)]);

    // Scene: one keyed node (the proposal target for _event_action).
    saveScene(
      evDir,
      addElement(createScene("page:events"), "nodes", {
        semantic_type: "concept",
        title: "Captura A1",
        provenance: HUMAN,
        key: "A1",
      }),
    );
    // Board: the space + the publishing adapter.
    let board = createBoard();
    board.spaces.push({ space_id: "page:events", kind: "primary", title: "Events", status: "open" });
    board = addAdapter(board, {
      adapter_id: ADAPTER,
      kind: "mcp",
      endpoint: "http://127.0.0.1:9",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    saveBoard(evDir, board);
  });

  afterAll(async () => {
    await evClient.close();
    await evServer.close();
    rmSync(evDir, { recursive: true, force: true });
  });

  describe("_event_publish (the adapter-actor event channel)", () => {
    it("publishes a high event born open and a low event born batched, recording cmd:event-published", async () => {
      const high = jsonOf<EventPublishBody>(
        await evCall("_event_publish", {
          adapter_id: ADAPTER,
          severity: "high",
          kind: "evk:review-requested",
          summary: "a review is requested",
        }),
      );
      expect(high.event.event_id).toMatch(/^evt:/);
      expect(high.event.adapter_id).toBe(ADAPTER);
      expect(high.event.severity).toBe("high");
      expect(high.event.kind).toBe("evk:review-requested");
      expect(high.event.summary).toBe("a review is requested");
      expect(high.event.state).toBe("open"); // high interrupts: born open
      expect(Number.isNaN(Date.parse(high.event.published_at))).toBe(false);
      expect(high.command_id).toMatch(/^clog:/);

      const low = jsonOf<EventPublishBody>(
        await evCall("_event_publish", {
          adapter_id: ADAPTER,
          severity: "low",
          kind: "evk:note",
          summary: "a note",
          space_id: "page:events",
        }),
      );
      expect(low.event.state).toBe("batched"); // low batches: born batched
      expect(low.event.space_id).toBe("page:events");

      // The event is on the board and the publication is in the command log.
      const board = getBoard(evDir);
      expect(board.events).toHaveLength(2);
      const log = listCommands(evDir, { kind: "cmd:event-published" });
      expect(log.total).toBe(2);
      expect(log.entries[0].actor).toBe(ADAPTER);
      expect(log.entries[0].payload).toMatchObject({
        event_id: high.event.event_id,
        adapter_id: ADAPTER,
        severity: "high",
        kind: "evk:review-requested",
      });
    });

    it("never writes scene content (publishing is board state only)", async () => {
      const sceneBefore = readFileSync(sceneFilePath(evDir, "page:events"), "utf8");
      await evCall("_event_publish", {
        adapter_id: ADAPTER,
        severity: "medium",
        kind: "evk:note",
        summary: "a medium note",
      });
      expect(readFileSync(sceneFilePath(evDir, "page:events"), "utf8")).toBe(sceneBefore);
    });

    it("rejects invalid input with the invalid_input conventions, leaving the board untouched", async () => {
      const boardBefore = readFileSync(join(evDir, "board.json"), "utf8");
      const badCalls: [string, Record<string, unknown>][] = [
        ["adapter grammar", { adapter_id: "el:ghost", severity: "low", kind: "evk:n", summary: "s" }],
        ["severity enum", { adapter_id: ADAPTER, severity: "critical", kind: "evk:n", summary: "s" }],
        ["kind grammar", { adapter_id: ADAPTER, severity: "low", kind: "note", summary: "s" }],
        ["blank summary", { adapter_id: ADAPTER, severity: "low", kind: "evk:n", summary: "   " }],
        ["over-bound summary", { adapter_id: ADAPTER, severity: "low", kind: "evk:n", summary: "x".repeat(501) }],
        ["space_id grammar", { adapter_id: ADAPTER, severity: "low", kind: "evk:n", summary: "s", space_id: "not-a-space" }],
      ];
      for (const [label, args] of badCalls) {
        const result = await evCall("_event_publish", args);
        expect(result.isError, `${label} must be rejected`).toBe(true);
        expect(textOf(result)).toContain("invalid_input");
      }
      // The unknown adapter carries its own typed code (the org chart convention).
      const unknown = await evCall("_event_publish", {
        adapter_id: "adp:ghost",
        severity: "low",
        kind: "evk:n",
        summary: "s",
      });
      expect(textOf(unknown)).toContain("unknown_adapter");
      // Nothing was written by any rejected call.
      expect(readFileSync(join(evDir, "board.json"), "utf8")).toBe(boardBefore);
    });
  });

  describe("_inbox_list / _board_pulse additive event output", () => {
    it("open high events join the inbox queue; batched events never do (additive totals.events)", async () => {
      await evCall("_event_publish", {
        adapter_id: ADAPTER,
        severity: "high",
        kind: "evk:blocked",
        summary: "the pipeline is blocked",
        space_id: "page:events",
      });
      await evCall("_event_publish", {
        adapter_id: ADAPTER,
        severity: "low",
        kind: "evk:note",
        summary: "a quiet note",
      });

      // The fixture accumulates events from the earlier tests in this block:
      // derive the expectation from the board (every open event is high —
      // the tiered routing decides at birth) instead of a fixed count.
      const board = getBoard(evDir);
      const openEvents = board.events!.filter((event) => event.state === "open");
      expect(openEvents.every((event) => event.severity === "high")).toBe(true);
      expect(openEvents.some((event) => event.summary === "the pipeline is blocked")).toBe(true);

      const inbox = jsonOf<EvInboxBody>(await evCall("_inbox_list", {}));
      const eventItems = inbox.items.filter((item) => item.kind === "event");
      // Only the open events surface; the batched ones never do.
      expect(eventItems).toHaveLength(openEvents.length);
      const blocked = eventItems.find((item) => item.preview === "the pipeline is blocked");
      expect(blocked).toBeDefined();
      expect(blocked!.id).toMatch(/^evt:/);
      expect(blocked!.origin).toBe(ADAPTER);
      expect(blocked!.space_id).toBe("page:events");
      expect(typeof blocked!.queued_age_ms).toBe("number");
      expect(inbox.totals.events).toBe(openEvents.length);
      expect(inbox.totals.total).toBe(openEvents.length);

      // The space filter narrows events by their optional space_id: the
      // blocked event carries page:events, the earlier open ones may not.
      const filtered = jsonOf<EvInboxBody>(await evCall("_inbox_list", { space_id: "page:events" }));
      expect(filtered.totals.events).toBe(
        openEvents.filter((event) => event.space_id === "page:events").length,
      );
      expect(filtered.items.some((item) => item.preview === "the pipeline is blocked")).toBe(true);

      // The pulse events dimension counts the tiers; open_events aligns.
      const pulse = jsonOf<EvPulseBody>(await evCall("_board_pulse", {}));
      expect(pulse.events.open_high).toBe(openEvents.length);
      expect(pulse.events.total).toBe(board.events!.length);
      expect(pulse.events.batched_summaries).toContain("a quiet note");
      expect(pulse.totals.open_events).toBe(openEvents.length);
      expect(pulse.totals.pending_decisions).toBe(openEvents.length);
    });

    it("the lazy sweep expires a batched event past its bounded lifetime and records cmd:event-expired", async () => {
      // Seed a batched event published 25 hours ago (past the 24h lifetime).
      const board = getBoard(evDir);
      const aged = publishEvent(
        board,
        { adapter_id: ADAPTER, severity: "low", kind: "evk:stale", summary: "a stale note" },
        Date.now() - 25 * 60 * 60 * 1000,
      );
      saveBoard(evDir, aged);

      // The next event mutation runs the sweep: the stale event expires and
      // the transition is recorded (best-effort, the T2/T3 discipline).
      const published = jsonOf<EventPublishBody>(
        await evCall("_event_publish", {
          adapter_id: ADAPTER,
          severity: "low",
          kind: "evk:fresh",
          summary: "a fresh note",
        }),
      );
      expect(published.event.state).toBe("batched");
      const after = getBoard(evDir);
      const stale = after.events!.find((event) => event.kind === "evk:stale");
      expect(stale?.state).toBe("expired");
      const expiredCommands = listCommands(evDir, { kind: "cmd:event-expired" });
      expect(expiredCommands.total).toBe(1);
      expect(expiredCommands.entries[0].payload).toMatchObject({ event_id: stale?.event_id });
    });
  });

  describe("_event_action (action becomes proposal — never a silent write)", () => {
    it("turns an open event into a pending proposal and records the actioned event + cmd:event-actioned", async () => {
      const published = jsonOf<EventPublishBody>(
        await evCall("_event_publish", {
          adapter_id: ADAPTER,
          severity: "high",
          kind: "evk:fix-needed",
          summary: "the model needs a fix",
        }),
      );
      const sceneBefore = getScene(evDir, "page:events");

      const actioned = jsonOf<EventActionBody>(
        await evCall("_event_action", {
          event_id: published.event.event_id,
          space_id: "page:events",
          change_kind: "modify",
          target: "A1",
          preview: "Fix the model",
          payload: {
            element_id: sceneBefore.semantic_layer.nodes[0].id,
            patch: { title: "Fixed" },
          },
        }),
      );
      expect(actioned.event.state).toBe("actioned");
      expect(actioned.event.proposal_id).toBe(actioned.proposal_id);
      expect(actioned.command_id).toMatch(/^clog:/);

      // The proposal is PENDING (never a silent write): the scene content is
      // untouched and the proposal waits for the human decision.
      const sceneAfter = getScene(evDir, "page:events");
      expect(sceneAfter.semantic_layer.nodes).toEqual(sceneBefore.semantic_layer.nodes);
      const proposal = sceneAfter.semantic_layer.agent_actions.find(
        (candidate) => candidate.proposal_id === actioned.proposal_id,
      );
      expect(proposal).toBeDefined();
      expect(proposal!.state).toBe("pending");
      // The proposal's origin is the event's publishing adapter.
      expect(proposal!.origin).toBe(ADAPTER);

      // The event is actioned on the board and the lifecycle is in the log.
      const board = getBoard(evDir);
      const event = board.events!.find((candidate) => candidate.event_id === published.event.event_id);
      expect(event?.state).toBe("actioned");
      expect(event?.proposal_id).toBe(actioned.proposal_id);
      const log = listCommands(evDir, { kind: "cmd:event-actioned" });
      expect(log.total).toBe(1);
      expect(log.entries[0].actor).toBe(ADAPTER);
      expect(log.entries[0].payload).toMatchObject({
        event_id: published.event.event_id,
        proposal_id: actioned.proposal_id,
      });
    });

    it("rejects an unknown event with unknown_event BEFORE creating any proposal", async () => {
      const sceneBefore = getScene(evDir, "page:events");
      const result = await evCall("_event_action", {
        event_id: "evt:ghost",
        space_id: "page:events",
        change_kind: "modify",
        target: "A1",
        preview: "x",
        payload: { element_id: sceneBefore.semantic_layer.nodes[0].id, patch: { title: "y" } },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("unknown_event");
      // No proposal was created: the pre-check runs before the scene write.
      const sceneAfter = getScene(evDir, "page:events");
      expect(sceneAfter.semantic_layer.agent_actions.length).toBe(
        sceneBefore.semantic_layer.agent_actions.length,
      );
    });

    it("refuses an already-actioned event with already_actioned and an expired one with invalid_event_state", async () => {
      // Seed an actioned event and an expired event through the domain.
      let board = getBoard(evDir);
      board = publishEvent(board, {
        adapter_id: ADAPTER,
        severity: "high",
        kind: "evk:done",
        summary: "done event",
      });
      const doneId = board.events![board.events!.length - 1].event_id;
      board = actionEvent(board, { event_id: doneId, proposal_id: "prp:seed" });
      board = publishEvent(
        board,
        { adapter_id: ADAPTER, severity: "low", kind: "evk:old", summary: "old event" },
        Date.now() - 25 * 60 * 60 * 1000,
      );
      // Force the expiry sweep by a second (fresh) publish through the domain.
      board = publishEvent(board, {
        adapter_id: ADAPTER,
        severity: "low",
        kind: "evk:new",
        summary: "new event",
      });
      const oldId = board.events!.find((event) => event.kind === "evk:old")!.event_id;
      expect(board.events!.find((event) => event.event_id === oldId)!.state).toBe("expired");
      saveBoard(evDir, board);

      const already = await evCall("_event_action", {
        event_id: doneId,
        space_id: "page:events",
        change_kind: "modify",
        target: "A1",
        preview: "x",
        payload: { element_id: getScene(evDir, "page:events").semantic_layer.nodes[0].id, patch: { title: "y" } },
      });
      expect(already.isError).toBe(true);
      expect(textOf(already)).toContain("already_actioned");

      const expired = await evCall("_event_action", {
        event_id: oldId,
        space_id: "page:events",
        change_kind: "modify",
        target: "A1",
        preview: "x",
        payload: { element_id: getScene(evDir, "page:events").semantic_layer.nodes[0].id, patch: { title: "y" } },
      });
      expect(expired.isError).toBe(true);
      expect(textOf(expired)).toContain("invalid_event_state");
    });

    it("rejects an invalid space_id with invalid_input before any write", async () => {
      const published = jsonOf<EventPublishBody>(
        await evCall("_event_publish", {
          adapter_id: ADAPTER,
          severity: "low",
          kind: "evk:space-check",
          summary: "space check",
        }),
      );
      const result = await evCall("_event_action", {
        event_id: published.event.event_id,
        space_id: "not-a-space",
        change_kind: "modify",
        target: "A1",
        preview: "x",
        payload: { element_id: getScene(evDir, "page:events").semantic_layer.nodes[0].id, patch: { title: "y" } },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("invalid_input");
      // The event is untouched: the space check runs before the scene write.
      const event = getBoard(evDir).events!.find((candidate) => candidate.event_id === published.event.event_id);
      expect(event?.state).toBe("batched");
    });
  });
});

describe("stored 0.3.0 scene readability (v0.8 T2 upgrade on read)", () => {
  it("_scene_get lifts a stored 0.3.0 scene to 0.7.0 with relations: [] and ui_surfaces: [] without rewriting the file", async () => {
    const spaceId = "page:rel-legacy-mcp";
    let scene = createScene(spaceId);
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "legacy", provenance: HUMAN, key: "A1" });
    // True stored 0.3.0 shape: no relations/ui_surfaces collections, version 0.3.0.
    const { relations: _relations, ui_surfaces: _ui, ...semanticLayer } = scene.semantic_layer;
    const stored = { ...scene, schema_version: "0.3.0", semantic_layer: semanticLayer };
    const file = sceneFilePath(scenesDir, spaceId);
    writeFileSync(file, JSON.stringify(stored, null, 2), "utf8");
    const before = readFileSync(file);

    const result = await call("_scene_get", { space_id: spaceId });
    expect(result.isError).toBeFalsy();
    const got = jsonOf<Scene>(result);
    expect(got.schema_version).toBe("0.7.0");
    expect(got.semantic_layer.relations).toEqual([]);
    expect(got.semantic_layer.ui_surfaces).toEqual([]);
    expect(got.semantic_layer.nodes[0].key).toBe("A1");
    expect(validateScene(got).valid).toBe(true);
    // A read never rewrites the stored file.
    expect(readFileSync(file).equals(before)).toBe(true);
  });
});

// The remaining v0.5 review advisories, pinned through the frozen MCP surface:
// board_write_failed path redaction, variants payload presence (domain
// candidate-set rules), exclusive-create byte equivalence with the domain
// saveScene, the internal FathomIntegrityError guards, and the batch-version
// precondition interleaving race.
// ---------------------------------------------------------------------------

describe("v0.7c hardening: host-path redaction in MCP error envelopes", () => {
  it("redacts the absolute scene path from the scene_exists envelope (same exposure class as board_write_failed)", async () => {
    const spaceId = "page:v07c-scene-exists";
    seed(spaceId); // a stored scene already sits at the target id
    const beforeBytes = readFileSync(sceneFilePath(scenesDir, spaceId));
    const result = await call("_space_create", { space_id: spaceId, title: "Would overwrite" });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("scene_exists");
    // The existing scene file location is reported relative to the scenes
    // directory (the frozen <encodeURIComponent(space_id)>.json filename),
    // never as an absolute host path.
    expect(text).toContain(`${encodeURIComponent(spaceId)}.json`);
    expect(text).not.toContain(scenesDir);
    expect(text).not.toContain(sceneFilePath(scenesDir, spaceId));
    // Exclusive-create semantics unchanged: the existing bytes are untouched.
    expect(readFileSync(sceneFilePath(scenesDir, spaceId))).toEqual(beforeBytes);
  });

  it("redacts every absolute host path from the board_write_failed envelope and keeps the stale file (cleanup semantics unchanged)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-mcp-boardwrite-"));
    const orphanServer = createFathomMcpServer({ scenesDir: dir });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const orphanClient = new Client({ name: "fathom-mcp-boardwrite", version: "0.0.0" });
    const spaceId = "page:v07c-boardwrite";
    const sceneFile = sceneFilePath(dir, spaceId);
    try {
      await Promise.all([orphanClient.connect(ct), orphanServer.connect(st)]);
      // A corrupt board document fails the board write AFTER the exclusive
      // scene-file creation; the fsProbe makes the cleanup rmSync fail, so
      // the helper surfaces the typed board_write_failed envelope.
      writeFileSync(join(dir, "board.json"), "{ not valid json");
      fsProbe.failRemoveContains = `${encodeURIComponent(spaceId)}.json`;
      const result = (await orphanClient.callTool({
        name: "_space_create",
        arguments: { space_id: spaceId, title: "Board write fails" },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      const text = textOf(result);
      expect(text).toContain("board_write_failed");
      // The stale scene file location is reported relative to the scenes
      // directory (the frozen <encodeURIComponent(space_id)>.json filename),
      // and no embedded domain/fs message leaks the absolute host path.
      expect(text).toContain(`${encodeURIComponent(spaceId)}.json`);
      expect(text).not.toContain(dir);
      expect(text).not.toContain(sceneFile);
      // Cleanup semantics unchanged: the file this call created REMAINS (the
      // cleanup failed) and the error code stays board_write_failed.
      expect(existsSync(sceneFile)).toBe(true);
    } finally {
      fsProbe.failRemoveContains = null;
      await orphanClient.close();
      await orphanServer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("v0.7c hardening: variants payload presence (domain candidate-set rules)", () => {
  // v0.7c verification (odd/tasks/fathom-core-v0.5.md L5): the boundary entry
  // schema carries `payload: z.unknown()` (the boundary is never stricter
  // than the domain for the payload SHAPE), but in zod 4 an z.unknown() object
  // key is REQUIRED ("expected nonoptional"): an OMITTED payload key never
  // reaches the domain and fails at the SDK input-validation boundary with
  // the -32602 envelope (the JSON-RPC transport drops an explicit
  // `payload: undefined` the same way, so both arrive as an omitted key). The
  // domain candidate-set rules reject a payload-less variant too — pinned at
  // the domain level in test/contract/v05-hardening.test.ts.

  it("rejects a variant entry with the payload key OMITTED at the zod boundary (-32602) and records nothing (v0.7c pin)", async () => {
    const spaceId = "page:v07c-variant-omitted";
    seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Variant with omitted payload",
      origin: "agent:architect",
      variants: [
        // payload key omitted: zod 4 requires the z.unknown() key, so the
        // SDK input-validation boundary rejects the entry before the handler.
        { variant_id: "v-a", label: "A" },
        { variant_id: "v-b", label: "B", payload: { element_id: "el:x", patch: { title: "B" } } },
      ],
    });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("-32602");
    expect(text).toContain("Input validation error");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });

  it("rejects a variant entry with a non-object (array) payload: invalid_variant, nothing recorded", async () => {
    const spaceId = "page:v07c-variant-array";
    seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "Variant with array payload",
      origin: "agent:architect",
      variants: [
        { variant_id: "v-a", label: "A", payload: ["not", "an", "object"] },
        { variant_id: "v-b", label: "B", payload: { element_id: "el:x", patch: { title: "B" } } },
      ],
    });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("invalid_variant");
    expect(text).not.toContain("-32602");
    expect(getScene(scenesDir, spaceId).semantic_layer.agent_actions).toHaveLength(0);
  });
});

describe("v0.7c hardening: exclusive-create byte equivalence with the domain saveScene", () => {
  // The exclusive-create helper's doc comment asserts the stored format
  // matches saveScene (JSON, two-space indent, trailing newline). Pinned by
  // feeding the stored scene back through the DOMAIN write path and comparing
  // bytes: any format divergence (indent, trailing newline, key order, extra
  // transformation) fails the comparison.

  it("_space_create stores a scene byte-identical to the domain saveScene output", async () => {
    const spaceId = "page:v07c-bytes-create";
    const result = await call("_space_create", { space_id: spaceId, title: "Byte equivalence" });
    expect(result.isError).toBeFalsy();
    const toolBytes = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const refDir = mkdtempSync(join(tmpdir(), "fathom-mcp-bytes-ref-"));
    try {
      saveScene(refDir, JSON.parse(toolBytes) as Scene);
      const domainBytes = readFileSync(sceneFilePath(refDir, spaceId), "utf8");
      expect(toolBytes).toBe(domainBytes);
    } finally {
      rmSync(refDir, { recursive: true, force: true });
    }
  });

  it("_space_derive stores a scene byte-identical to the domain saveScene output", async () => {
    const parentId = "page:v07c-bytes-parent";
    seed(parentId);
    addBoardSpace({ space_id: parentId, kind: "primary", title: "Byte parent", status: "open" });
    const spaceId = "xspace:v07c-bytes-derived";
    const result = await call("_space_derive", {
      from_space_id: parentId,
      space_id: spaceId,
      title: "Byte derived",
      element_keys: ["A1"],
      label: "byte equivalence",
    });
    expect(result.isError).toBeFalsy();
    const toolBytes = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const refDir = mkdtempSync(join(tmpdir(), "fathom-mcp-bytes-ref-"));
    try {
      saveScene(refDir, JSON.parse(toolBytes) as Scene);
      const domainBytes = readFileSync(sceneFilePath(refDir, spaceId), "utf8");
      expect(toolBytes).toBe(domainBytes);
    } finally {
      rmSync(refDir, { recursive: true, force: true });
    }
  });
});

describe("v0.7c hardening: internal FathomIntegrityError guards are exercised", () => {
  // The four internal guards converted in v0.5 (FathomIntegrityError, code
  // "internal") are forced through injected domain failures via the vi.mock
  // probes above (noOpCreatePrimarySpace / noOpDeriveSpace / noOpAddBranch /
  // noOpRecordBatchVersion).
  //
  // Documented exception — the two "produced no result" guards
  // ("createPrimarySpace produced no result", "deriveSpace produced no
  // result"): they are unreachable through the public surface. The
  // updateBoard callback either sets the local result or throws, and
  // updateBoard propagates callback throws, so the post-await `if (!result)`
  // checks can only fire if updateBoard resolved without the callback
  // completing — which cannot happen. They stay as defense in depth and are
  // not forced here.

  it("_space_create: the createPrimarySpace guard fires as FathomIntegrityError internal and cleans up the scene file", async () => {
    const spaceId = "page:v07c-guard-create";
    const boardBefore = readFileSync(join(scenesDir, "board.json"), "utf8");
    domainProbe.noOpCreatePrimarySpace = true;
    try {
      const result = await call("_space_create", { space_id: spaceId, title: "Guard create" });
      expect(result.isError).toBe(true);
      const text = textOf(result);
      expect(text).toContain("internal");
      expect(text).toContain("createPrimarySpace did not record the primary space");
      // the scene file this call created is cleaned up; the board is untouched
      expect(existsSync(sceneFilePath(scenesDir, spaceId))).toBe(false);
      expect(readFileSync(join(scenesDir, "board.json"), "utf8")).toBe(boardBefore);
    } finally {
      domainProbe.noOpCreatePrimarySpace = false;
    }
  });

  it("_space_derive: the deriveSpace guard fires as FathomIntegrityError internal and cleans up the scene file", async () => {
    const parentId = "page:v07c-guard-derive-parent";
    seed(parentId);
    addBoardSpace({ space_id: parentId, kind: "primary", title: "Guard derive parent", status: "open" });
    const spaceId = "xspace:v07c-guard-derive";
    const boardBefore = readFileSync(join(scenesDir, "board.json"), "utf8");
    domainProbe.noOpDeriveSpace = true;
    try {
      const result = await call("_space_derive", {
        from_space_id: parentId,
        space_id: spaceId,
        title: "Guard derive",
        element_keys: ["A1"],
        label: "guard",
      });
      expect(result.isError).toBe(true);
      const text = textOf(result);
      expect(text).toContain("internal");
      expect(text).toContain("deriveSpace did not record the derived space and its derivation link");
      expect(existsSync(sceneFilePath(scenesDir, spaceId))).toBe(false);
      expect(readFileSync(join(scenesDir, "board.json"), "utf8")).toBe(boardBefore);
    } finally {
      domainProbe.noOpDeriveSpace = false;
    }
  });

  it("_proposal_decide: the addBranch guard fires as FathomIntegrityError internal after the decision committed", async () => {
    const spaceId = "page:v07c-guard-branch";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Guard branch", status: "open" });
    expect(getBoard(scenesDir).branches.filter((b) => b.space_id === spaceId)).toHaveLength(0);
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:v07c-guard-branch",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(p1.isError).toBeFalsy();
    const proposalId = jsonOf<ProposeBody>(p1).proposal_id;
    domainProbe.noOpAddBranch = true;
    try {
      const d1 = await call("_proposal_decide", {
        space_id: spaceId,
        proposal_id: proposalId,
        outcome: "accepted",
        actor: "operator",
      });
      expect(d1.isError).toBe(true);
      const text = textOf(d1);
      expect(text).toContain("internal");
      expect(text).toContain(`addBranch did not record a branch for space '${spaceId}'`);
      // The decision was committed BEFORE the version bookkeeping: it survives
      // the propagated guard error (best-effort versions never undo it).
      const after = getScene(scenesDir, spaceId);
      const action = after.semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId);
      expect(action?.state).toBe("accepted");
      expect(getBoard(scenesDir).versions.some((v) => v.batch_id === "btc:v07c-guard-branch")).toBe(false);
    } finally {
      domainProbe.noOpAddBranch = false;
    }
  });

  it("_proposal_decide: the version-count guard fires as FathomIntegrityError internal after the decision committed", async () => {
    const spaceId = "page:v07c-guard-version";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Guard version", status: "open" });
    await call("_branch_create", { space_id: spaceId, label: "main line" });
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:v07c-guard-version",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(p1.isError).toBeFalsy();
    const proposalId = jsonOf<ProposeBody>(p1).proposal_id;
    domainProbe.noOpRecordBatchVersion = true;
    try {
      const d1 = await call("_proposal_decide", {
        space_id: spaceId,
        proposal_id: proposalId,
        outcome: "accepted",
        actor: "operator",
      });
      expect(d1.isError).toBe(true);
      const text = textOf(d1);
      expect(text).toContain("internal");
      expect(text).toContain("expected exactly one new version after recordBatchVersion, found 0");
      const after = getScene(scenesDir, spaceId);
      const action = after.semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId);
      expect(action?.state).toBe("accepted");
      expect(getBoard(scenesDir).versions.some((v) => v.batch_id === "btc:v07c-guard-version")).toBe(false);
    } finally {
      domainProbe.noOpRecordBatchVersion = false;
    }
  });
});

describe("v0.7c hardening: batch-version precondition interleaving (documented race)", () => {
  // v0.5 evaluates the batch-version preconditions OUTSIDE the scene lock
  // (advisory, non-authoritative). The documented race: the scene changes
  // between the precondition read and the decision commit. The existing
  // seams allow it: the concurrencyProbe latch (inside the wrapped
  // updateScene) holds the first _proposal_decide until the second is in
  // flight, so BOTH precondition reads complete before EITHER decision
  // commits — the second decision is the "scene change" landing in the
  // window. Pinned outcome: the lock serializes the commits, the batch
  // version is recorded exactly once (by whichever call closes the batch),
  // and no decision is lost.
  //
  // Documented gap (production untouched): the reverse direction — the
  // precondition SKIPS the version because the space is absent from the
  // board at read time, while the space appears before the version recording
  // — cannot be interleaved with the existing seams (they wrap updateScene,
  // listBatch, getBoard, recordBatchVersion and recordContext; none sits
  // between the precondition read and the version recording). The
  // precondition is advisory by design and the version recording is
  // best-effort: the committed decision is never affected either way.

  it("two concurrent _proposal_decide calls on one batch record exactly one version", async () => {
    const spaceId = "page:v07c-race";
    seed(spaceId);
    addBoardSpace({ space_id: spaceId, kind: "primary", title: "Race batch", status: "open" });
    await call("_branch_create", { space_id: spaceId, label: "main line" });
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:batch",
      batch_id: "btc:v07c-race",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A3",
      preview: "Create A3",
      origin: "agent:batch",
      batch_id: "btc:v07c-race",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A3", provenance: HUMAN, key: "A3" } },
    });
    expect(p1.isError).toBeFalsy();
    expect(p2.isError).toBeFalsy();
    const id1 = jsonOf<ProposeBody>(p1).proposal_id;
    const id2 = jsonOf<ProposeBody>(p2).proposal_id;
    const versionsBefore = getBoard(scenesDir).versions.length;

    concurrencyProbe.reset();
    concurrencyProbe.arm();
    let d1: CallToolResult;
    let d2: CallToolResult;
    let observedMaxConcurrency = 0;
    try {
      [d1, d2] = await Promise.all([
        call("_proposal_decide", { space_id: spaceId, proposal_id: id1, outcome: "accepted", actor: "operator" }),
        call("_proposal_decide", { space_id: spaceId, proposal_id: id2, outcome: "accepted", actor: "operator" }),
      ]);
      observedMaxConcurrency = concurrencyProbe.maxInFlight;
    } finally {
      concurrencyProbe.reset();
    }
    // The two decisions actually interleaved inside the store-lock window.
    expect(observedMaxConcurrency).toBeGreaterThanOrEqual(2);
    expect(d1.isError, "decision 1 must succeed").toBeFalsy();
    expect(d2.isError, "decision 2 must succeed").toBeFalsy();
    const bodies = [jsonOf<DecisionBody>(d1), jsonOf<DecisionBody>(d2)];
    for (const body of bodies) {
      expect(body.state).toBe("accepted");
    }
    // Exactly one of the two calls closed the batch: exactly one version.
    const versionIds = bodies.map((b) => b.version_id).filter((v): v is string => v !== undefined);
    expect(versionIds).toHaveLength(1);
    const board = getBoard(scenesDir);
    expect(board.versions.filter((v) => v.batch_id === "btc:v07c-race")).toHaveLength(1);
    expect(board.versions).toHaveLength(versionsBefore + 1);
    const after = getScene(scenesDir, spaceId);
    const batchActions = after.semantic_layer.agent_actions.filter((a) => a.batch_id === "btc:v07c-race");
    expect(batchActions).toHaveLength(2);
    expect(batchActions.every((a) => a.state === "accepted")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// v0.9 T1 (odd/tasks/fathom-core-v0.9.md): provenance and version chain.
// The applier paths stamp the additive optional `provenance_trace` from the
// acting context (_scene_propose/_proposal_decide/_comment_propose/
// _event_action); `_scene_history` is the read-only navigable version chain
// on the command-log spine. The 34 existing tools keep their exact frozen
// shape; `_scene_history` is the additive 35th tool.
// ---------------------------------------------------------------------------

interface HistoryCommandLink {
  command_id: string;
  kind: string;
  recorded_at: string;
}

interface HistoryEntry {
  record_id: string;
  category: string;
  key?: string;
  title?: string;
  rel_type?: string;
  created_at: string;
  updated_at?: string;
  provenance_trace: { source_kind: string; source_id?: string; created_at: string } | null;
  commands: HistoryCommandLink[];
}

interface HistoryBody {
  space_id: string;
  entries: HistoryEntry[];
  total: number;
  truncated?: boolean;
}

describe("v0.9 T1 provenance stamping (MCP applier paths)", () => {
  it("_scene_propose stamps a session-sourced trace when the origin is a session id", async () => {
    const spaceId = "page:prov-session";
    seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A1",
      preview: "session-originated proposal",
      origin: "ses:worker-1",
      payload: {
        category: "nodes",
        input: { semantic_type: "concept", title: "From session", provenance: HUMAN, key: "B1" },
      },
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<ProposeBody>(result);
    const scene = getScene(scenesDir, spaceId);
    const action = scene.semantic_layer.agent_actions.find((a) => a.proposal_id === body.proposal_id);
    expect(action?.provenance_trace).toMatchObject({
      source_kind: "session",
      source_id: "ses:worker-1",
    });
    expect(Date.parse(action?.provenance_trace?.created_at ?? "")).not.toBeNaN();
  });

  it("_scene_propose stamps a proposal self-trace for non-session origins", async () => {
    const spaceId = "page:prov-agent";
    seed(spaceId);
    const result = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A1",
      preview: "agent-originated proposal",
      origin: "agent:architect",
      payload: {
        category: "nodes",
        input: { semantic_type: "concept", title: "From agent", provenance: HUMAN, key: "B1" },
      },
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<ProposeBody>(result);
    const scene = getScene(scenesDir, spaceId);
    const action = scene.semantic_layer.agent_actions.find((a) => a.proposal_id === body.proposal_id);
    expect(action?.provenance_trace).toMatchObject({
      source_kind: "proposal",
      source_id: body.proposal_id,
    });
  });

  it("_proposal_decide stamps created and modified elements with the proposal trace; rejected leaves them untouched", async () => {
    const spaceId = "page:prov-decide";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    // The seeded node carries the manual stamp of the direct write.
    expect(scene.semantic_layer.nodes[0].provenance_trace?.source_kind).toBe("manual");

    // accepted create: the new element carries the proposal trace.
    const createResult = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A1",
      preview: "create via decision",
      origin: "agent:architect",
      payload: {
        category: "nodes",
        input: { semantic_type: "concept", title: "Decided node", provenance: HUMAN, key: "B1" },
      },
    });
    const createProposal = jsonOf<ProposeBody>(createResult);
    const decidedCreate = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: createProposal.proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decidedCreate.isError).toBeFalsy();
    const afterCreate = getScene(scenesDir, spaceId);
    const created = afterCreate.semantic_layer.nodes.find((n) => n.title === "Decided node");
    expect(created?.provenance_trace).toMatchObject({
      source_kind: "proposal",
      source_id: createProposal.proposal_id,
    });

    // accepted modify: the modified element's trace is re-stamped (latest production wins).
    const modifyResult = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "modify via decision",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Renamed by decision" } },
    });
    const modifyProposal = jsonOf<ProposeBody>(modifyResult);
    const decidedModify = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: modifyProposal.proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decidedModify.isError).toBeFalsy();
    const afterModify = getScene(scenesDir, spaceId);
    const modified = afterModify.semantic_layer.nodes.find((n) => n.id === nodeId);
    expect(modified?.title).toBe("Renamed by decision");
    expect(modified?.provenance_trace).toMatchObject({
      source_kind: "proposal",
      source_id: modifyProposal.proposal_id,
    });

    // rejected: content untouched — the trace stays as it was.
    const rejectResult = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "A1",
      preview: "rejected create",
      origin: "agent:architect",
      payload: {
        category: "nodes",
        input: { semantic_type: "concept", title: "Never created", provenance: HUMAN, key: "C1" },
      },
    });
    const rejectProposal = jsonOf<ProposeBody>(rejectResult);
    const decidedReject = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: rejectProposal.proposal_id,
      outcome: "rejected",
      actor: "operator",
    });
    expect(decidedReject.isError).toBeFalsy();
    const afterReject = getScene(scenesDir, spaceId);
    expect(afterReject.semantic_layer.nodes.some((n) => n.title === "Never created")).toBe(false);
    expect(
      afterReject.semantic_layer.nodes.find((n) => n.id === nodeId)?.provenance_trace,
    ).toMatchObject({ source_kind: "proposal", source_id: modifyProposal.proposal_id });
  });

  it("_proposal_decide stamps the relation an accepted relate decision created", async () => {
    const spaceId = "page:prov-relate";
    let scene = seed(spaceId);
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "Second node",
      provenance: HUMAN,
      key: "A2",
    });
    saveScene(scenesDir, scene);
    const [first, second] = scene.semantic_layer.nodes;
    const proposeResult = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "relate",
      target: `${first.key} -> ${second.key}`,
      preview: "claim -> evidence",
      origin: "agent:architect",
      payload: { rel_type: "rel:claims", source: first.id, target: second.id },
    });
    expect(proposeResult.isError).toBeFalsy();
    const proposal = jsonOf<ProposeBody>(proposeResult);
    const decided = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposal.proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBeFalsy();
    expect(jsonOf<DecisionBody>(decided).command_id).toMatch(/^clog:/);
    const after = getScene(scenesDir, spaceId);
    expect(after.semantic_layer.relations).toHaveLength(1);
    expect(after.semantic_layer.relations[0].provenance_trace).toMatchObject({
      source_kind: "proposal",
      source_id: proposal.proposal_id,
    });
  });

  it("_comment_propose stamps the appended proposal record", async () => {
    const spaceId = "page:prov-comment";
    let scene = seed(spaceId);
    const anchorId = scene.semantic_layer.nodes[0].id;
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "Review note",
      provenance: HUMAN,
      anchor: anchorId,
      body: "rename this",
    });
    saveScene(scenesDir, scene);
    const commentId = scene.semantic_layer.comments[0].id;
    const result = await call("_comment_propose", {
      space_id: spaceId,
      comment_id: commentId,
      change_kind: "modify",
      payload: { element_id: anchorId, patch: { title: "Renamed from comment" } },
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<ProposeBody>(result);
    const after = getScene(scenesDir, spaceId);
    const action = after.semantic_layer.agent_actions.find((a) => a.proposal_id === body.proposal_id);
    // The comment origin (`comment:<id>`) is not a session id: proposal self-trace.
    expect(action?.provenance_trace).toMatchObject({
      source_kind: "proposal",
      source_id: body.proposal_id,
    });
  });

  it("_event_action stamps the proposal the event became (origin is the publishing adapter)", async () => {
    const spaceId = "page:prov-event";
    const scene = seed(spaceId);
    const nodeId = scene.semantic_layer.nodes[0].id;
    // Adapter + published event fixtures (the _event_publish discipline).
    const board = getBoard(scenesDir);
    board.harness_adapters.push({
      adapter_id: "adp:prov-worker",
      kind: "mcp",
      endpoint: "http://127.0.0.1:9",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    saveBoard(scenesDir, board);
    const published = await call("_event_publish", {
      adapter_id: "adp:prov-worker",
      severity: "low",
      kind: "evk:rename",
      summary: "rename the capture",
      space_id: spaceId,
    });
    expect(published.isError).toBeFalsy();
    const eventId = jsonOf<{ event: { event_id: string } }>(published).event.event_id;
    const result = await call("_event_action", {
      event_id: eventId,
      space_id: spaceId,
      change_kind: "modify",
      target: "A1",
      preview: "rename via event",
      payload: { element_id: nodeId, patch: { title: "Renamed from event" } },
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ proposal_id: string }>(result);
    const after = getScene(scenesDir, spaceId);
    const action = after.semantic_layer.agent_actions.find((a) => a.proposal_id === body.proposal_id);
    expect(action?.origin).toBe("adp:prov-worker");
    expect(action?.provenance_trace).toMatchObject({
      source_kind: "proposal",
      source_id: body.proposal_id,
    });
  });
});

describe("_scene_history (v0.9 T1 version chain)", () => {
  /** A scene with deterministic created_at values: old node, relation, new node. */
  function seedHistorySpace(spaceId: string): Scene {
    let scene = createScene(spaceId);
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "Old node",
      provenance: HUMAN,
      key: "A1",
    });
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "New node",
      provenance: HUMAN,
      key: "A2",
    });
    scene.semantic_layer.nodes[0].created_at = "2026-01-01T00:00:00.000Z";
    scene.semantic_layer.nodes[1].created_at = "2026-02-01T00:00:00.000Z";
    scene.semantic_layer.nodes[0].provenance_trace = {
      source_kind: "manual",
      created_at: "2026-01-01T00:00:00.000Z",
    };
    // The new node carries NO trace: a stored element predating the
    // provenance era (addElement stamps `manual` by default, so the trace is
    // removed explicitly to shape the stored record).
    delete scene.semantic_layer.nodes[1].provenance_trace;
    scene.semantic_layer.relations = [
      {
        relation_id: "relrec:hist-1",
        rel_type: "rel:claims",
        source: scene.semantic_layer.nodes[0].id,
        target: scene.semantic_layer.nodes[1].id,
        provenance: HUMAN,
        created_at: "2026-01-15T00:00:00.000Z",
      },
    ];
    saveScene(scenesDir, scene);
    return scene;
  }

  it("returns the whole scene oldest-first with traces (null when absent) and totals", async () => {
    const scene = seedHistorySpace("page:hist-all");
    const result = await call("_scene_history", { space_id: "page:hist-all" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<HistoryBody>(result);
    expect(body.space_id).toBe("page:hist-all");
    expect(body.total).toBe(3);
    expect(body.truncated).toBeUndefined();
    expect(body.entries.map((entry) => entry.record_id)).toEqual([
      scene.semantic_layer.nodes[0].id,
      "relrec:hist-1",
      scene.semantic_layer.nodes[1].id,
    ]);
    expect(body.entries[0].provenance_trace).toMatchObject({ source_kind: "manual" });
    expect(body.entries[1].category).toBe("relation");
    expect(body.entries[1].rel_type).toBe("rel:claims");
    expect(body.entries[1].provenance_trace).toBeNull();
    expect(body.entries[2].provenance_trace).toBeNull();
    expect(body.entries[2].category).toBe("nodes");
    expect(body.entries[2].key).toBe("A2");
  });

  it("narrows to one element and treats an unknown element as no match, never an error", async () => {
    const scene = seedHistorySpace("page:hist-one");
    const result = await call("_scene_history", {
      space_id: "page:hist-one",
      element_id: scene.semantic_layer.nodes[0].id,
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<HistoryBody>(result);
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0].record_id).toBe(scene.semantic_layer.nodes[0].id);
    expect(body.total).toBe(1);

    const unknown = await call("_scene_history", {
      space_id: "page:hist-one",
      element_id: "el:ghost",
    });
    expect(unknown.isError).toBeFalsy();
    const unknownBody = jsonOf<HistoryBody>(unknown);
    expect(unknownBody.entries).toEqual([]);
    expect(unknownBody.total).toBe(0);
  });

  it("bounds the page with limit and reports truncated; invalid inputs are tool errors", async () => {
    seedHistorySpace("page:hist-limit");
    const paged = await call("_scene_history", { space_id: "page:hist-limit", limit: 2 });
    expect(paged.isError).toBeFalsy();
    const pagedBody = jsonOf<HistoryBody>(paged);
    expect(pagedBody.entries).toHaveLength(2);
    expect(pagedBody.total).toBe(3);
    expect(pagedBody.truncated).toBe(true);

    for (const bad of [0, 501, 1.5]) {
      const result = await call("_scene_history", { space_id: "page:hist-limit", limit: bad });
      expect(result.isError, `limit ${bad} must error`).toBe(true);
      expect(textOf(result)).toContain("invalid_input");
    }
    const badElement = await call("_scene_history", {
      space_id: "page:hist-limit",
      element_id: "not-an-id",
    });
    expect(badElement.isError).toBe(true);
    expect(textOf(badElement)).toContain("invalid_input");
  });

  it("links command-log spine entries by payload reference, by command kind and by exact command id", async () => {
    const scene = seedHistorySpace("page:hist-cmd");
    const oldId = scene.semantic_layer.nodes[0].id;
    const newId = scene.semantic_layer.nodes[1].id;
    // The relation decision command (the _proposal_decide discipline) references
    // the relation id and both endpoints.
    const byPayload = recordCommand(scenesDir, {
      kind: "cmd:relation-added",
      actor: "operator",
      space_id: "page:hist-cmd",
      payload: { relation_id: "relrec:hist-1", rel_type: "rel:claims", source: oldId, target: newId },
    });
    // A command of the kind a command-sourced trace references.
    const byKind = recordCommand(scenesDir, {
      kind: "cmd:relation-removed",
      actor: "operator",
      space_id: "page:hist-cmd",
      payload: { relation_id: "relrec:hist-1" },
    });
    // An exact command-log entry id a command-sourced trace references.
    const byId = recordCommand(scenesDir, {
      kind: "cmd:relation-added",
      actor: "operator",
      space_id: "page:hist-cmd",
      payload: { relation_id: "relrec:hist-1" },
    });
    // Command-sourced traces on the elements.
    const updated = getScene(scenesDir, "page:hist-cmd");
    updated.semantic_layer.nodes[0].provenance_trace = {
      source_kind: "command",
      source_id: "cmd:relation-removed",
      created_at: "2026-01-01T00:00:00.000Z",
    };
    updated.semantic_layer.nodes[1].provenance_trace = {
      source_kind: "command",
      source_id: byId.command_id,
      created_at: "2026-02-01T00:00:00.000Z",
    };
    saveScene(scenesDir, updated);

    const result = await call("_scene_history", { space_id: "page:hist-cmd" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<HistoryBody>(result);
    const old = body.entries.find((entry) => entry.record_id === oldId);
    const fresh = body.entries.find((entry) => entry.record_id === newId);
    const relation = body.entries.find((entry) => entry.record_id === "relrec:hist-1");
    expect(old?.commands).toEqual([
      { command_id: byPayload.command_id, kind: "cmd:relation-added", recorded_at: byPayload.recorded_at },
      { command_id: byKind.command_id, kind: "cmd:relation-removed", recorded_at: byKind.recorded_at },
    ]);
    expect(fresh?.commands).toEqual([
      { command_id: byPayload.command_id, kind: "cmd:relation-added", recorded_at: byPayload.recorded_at },
      { command_id: byId.command_id, kind: "cmd:relation-added", recorded_at: byId.recorded_at },
    ]);
    expect(relation?.commands.map((link) => link.command_id)).toEqual([
      byPayload.command_id,
      byKind.command_id,
      byId.command_id,
    ]);
    // Links are link-only (no payload): cheap and bounded (S4).
    for (const entry of body.entries) {
      for (const link of entry.commands) {
        expect(Object.keys(link).sort()).toEqual(["command_id", "kind", "recorded_at"]);
      }
    }
  });

  it("lifts a stored 0.4.0 scene on read: entries report null traces, never a backfill", async () => {
    const spaceId = "page:hist-legacy";
    let scene = createScene(spaceId);
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "legacy",
      provenance: HUMAN,
      key: "A1",
    });
    // True stored 0.4.0 shape: no provenance_trace anywhere.
    delete scene.semantic_layer.nodes[0].provenance_trace;
    const stored = { ...scene, schema_version: "0.4.0" };
    writeFileSync(sceneFilePath(scenesDir, spaceId), JSON.stringify(stored, null, 2), "utf8");

    const result = await call("_scene_history", { space_id: spaceId });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<HistoryBody>(result);
    expect(body.total).toBe(1);
    expect(body.entries[0].provenance_trace).toBeNull();
    // The read never rewrites the stored file (upgrade-on-read, not migration).
    const raw = JSON.parse(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")) as Scene;
    expect(raw.schema_version).toBe("0.4.0");
  });

  it("a missing space is an MCP tool error, never a crash", async () => {
    const result = await call("_scene_history", { space_id: "page:hist-ghost" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(FROZEN_TOOLS.length);
  });
});
// ---------------------------------------------------------------------------
// v0.9 T2 scheduler (odd/tasks/fathom-core-v0.9.md): priority classes on
// handoffs/events/pending proposals, the board-side proposal registry, the
// cmd:priority-set command lifecycle and the additive _board_pulse
// scheduling dimension.
// ---------------------------------------------------------------------------
describe("v0.9 T2 scheduler (_priority_set + scheduling pulse dimension)", () => {
  let schedDir: string;
  let schedServer: McpServer;
  let schedClient: Client;
  const ADAPTER = "adp:sched";

  async function schedCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await schedClient.callTool({ name, arguments: args })) as CallToolResult;
  }

  interface PrioritySetBody {
    entity_id: string;
    priority: string;
    command_id?: string;
  }
  interface CommandLogBody {
    entries: { command_id: string; kind: string; actor: string; payload: Record<string, unknown>; recorded_at: string }[];
    total: number;
  }
  interface SchedulingClassBody {
    pending_handoffs: number;
    open_events: number;
    pending_proposals: number;
    overdue_handoffs: number;
    overdue_events: number;
    overdue_proposals: number;
    oldest_age_ms: number | null;
    next_due_at: string | null;
  }
  interface SchedPulseBody {
    totals: { pending_proposals: number; open_events: number; pending_decisions: number };
    org_chart: { totals: { pending_handoffs: number } };
    events: { open_high: number };
    scheduling: {
      classes: Record<string, SchedulingClassBody>;
      totals: { pending: number; overdue: number };
    };
  }

  beforeAll(async () => {
    schedDir = mkdtempSync(join(tmpdir(), "fathom-mcp-sched-"));
    schedServer = createFathomMcpServer({ scenesDir: schedDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    schedClient = new Client({ name: "fathom-mcp-sched", version: "0.0.0" });
    await Promise.all([schedClient.connect(clientTransport), schedServer.connect(serverTransport)]);

    // Scene: one keyed node (the proposal target).
    saveScene(
      schedDir,
      addElement(createScene("page:sched-mcp"), "nodes", {
        semantic_type: "concept",
        title: "Captura A1",
        provenance: HUMAN,
        key: "A1",
      }),
    );
    // Board: the space, the adapter and a session endpoint (handoff targets).
    let board = createBoard();
    board.spaces.push({ space_id: "page:sched-mcp", kind: "primary", title: "Sched", status: "open" });
    board = addAdapter(board, {
      adapter_id: ADAPTER,
      kind: "mcp",
      endpoint: "http://127.0.0.1:9",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    board.work_sessions.push({
      session_id: "ses:worker",
      harness_adapter_id: ADAPTER,
      adapter_snapshot: board.harness_adapters[0],
      originating_space_id: "page:sched-mcp",
      scope_keys: ["A1"],
      goal: "g",
      state: "running",
      context_id: "ctx:sched",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    // The session's agent context (board integrity: the context must exist).
    board.agent_contexts.push({
      context_id: "ctx:sched",
      space_id: "page:sched-mcp",
      scope_keys: ["A1"],
      included: [],
      excluded: [],
      redaction_policy: "no_secrets_inv_08",
      provenance: { kind: "agent", origin: "test" },
    });
    saveBoard(schedDir, board);
  });

  afterAll(async () => {
    await schedClient.close();
    await schedServer.close();
    rmSync(schedDir, { recursive: true, force: true });
  });

  it("sets the class on a pending handoff and records cmd:priority-set", async () => {
    const proposed = jsonOf<{ handoff: { handoff_id: string } }>(
      await schedCall("_handoff_propose", {
        from: ADAPTER,
        to: "ses:worker",
        scope: "the scope",
        goal: "the goal",
      }),
    );
    const handoffId = proposed.handoff.handoff_id;

    const set = jsonOf<PrioritySetBody>(
      await schedCall("_priority_set", { entity_id: handoffId, priority: "realtime", actor: "operator" }),
    );
    expect(set.entity_id).toBe(handoffId);
    expect(set.priority).toBe("realtime");
    expect(set.command_id).toMatch(/^clog:/);

    // The board document carries the class.
    const board = getBoard(schedDir);
    expect(board.handoffs!.find((h) => h.handoff_id === handoffId)!.priority).toBe("realtime");

    // The lifecycle is recorded in the command log.
    const log = jsonOf<CommandLogBody>(await schedCall("_command_log", { kind: "cmd:priority-set" }));
    expect(log.total).toBe(1);
    expect(log.entries[0].actor).toBe("operator");
    expect(log.entries[0].payload).toEqual({ entity_id: handoffId, priority: "realtime" });
  });

  it("sets the class on an event without changing its routing state", async () => {
    const published = jsonOf<{ event: { event_id: string; state: string } }>(
      await schedCall("_event_publish", {
        adapter_id: ADAPTER,
        severity: "high",
        kind: "evk:review-requested",
        summary: "a review is requested",
      }),
    );
    expect(published.event.state).toBe("open");

    const set = jsonOf<PrioritySetBody>(
      await schedCall("_priority_set", { entity_id: published.event.event_id, priority: "deferred", actor: "operator" }),
    );
    expect(set.priority).toBe("deferred");

    const board = getBoard(schedDir);
    const event = board.events!.find((e) => e.event_id === published.event.event_id)!;
    expect(event.priority).toBe("deferred");
    // Severity composition: the class never changes the routing tier.
    expect(event.state).toBe("open");
  });

  it("sets the class on a pending proposal through the board-side registry", async () => {
    // The payload needs the real element id: resolve it from the scene.
    const scene = getScene(schedDir, "page:sched-mcp");
    const nodeId = scene.semantic_layer.nodes[0].id;
    const real = jsonOf<{ proposal_id: string }>(
      await schedCall("_scene_propose", {
        space_id: "page:sched-mcp",
        change_kind: "modify",
        target: "A1",
        preview: "Rename A1",
        origin: "agent:architect",
        payload: { element_id: nodeId, patch: { title: "Renamed" } },
      }),
    );

    const set = jsonOf<PrioritySetBody>(
      await schedCall("_priority_set", { entity_id: real.proposal_id, priority: "realtime", actor: "operator" }),
    );
    expect(set.priority).toBe("realtime");

    // The registry entry lands on the board (the scene stays untouched).
    const board = getBoard(schedDir);
    expect(board.proposal_priorities).toContainEqual(
      expect.objectContaining({ proposal_id: real.proposal_id, priority: "realtime" }),
    );
    const sceneAfter = getScene(schedDir, "page:sched-mcp");
    expect(
      sceneAfter.semantic_layer.agent_actions.find((a) => a.proposal_id === real.proposal_id),
    ).toBeDefined();
  });

  it("the pulse scheduling dimension reflects the classes; the frozen dimensions stay intact", async () => {
    const pulse = jsonOf<SchedPulseBody>(await schedCall("_board_pulse", {}));
    // The handoff is realtime, the event deferred, the proposal realtime.
    expect(pulse.scheduling.classes.realtime.pending_handoffs).toBe(1);
    expect(pulse.scheduling.classes.deferred.open_events).toBe(1);
    expect(pulse.scheduling.classes.realtime.pending_proposals).toBeGreaterThanOrEqual(1);
    expect(pulse.scheduling.totals.pending).toBeGreaterThanOrEqual(3);
    // The existing dimensions keep their shape.
    expect(pulse.totals.open_events).toBe(1);
    expect(pulse.org_chart.totals.pending_handoffs).toBe(1);
    expect(pulse.events.open_high).toBe(1);
  });

  it("errors: unknown entities, invalid input and terminal states", async () => {
    // Unknown handoff / event / proposal.
    const unknownHandoff = await schedCall("_priority_set", { entity_id: "hnd:ghost", priority: "soft", actor: "operator" });
    expect(unknownHandoff.isError).toBe(true);
    expect(textOf(unknownHandoff)).toContain("unknown_handoff");
    const unknownEvent = await schedCall("_priority_set", { entity_id: "evt:ghost", priority: "soft", actor: "operator" });
    expect(unknownEvent.isError).toBe(true);
    expect(textOf(unknownEvent)).toContain("unknown_event");
    const unknownProposal = await schedCall("_priority_set", { entity_id: "prp:ghost", priority: "soft", actor: "operator" });
    expect(unknownProposal.isError).toBe(true);
    expect(textOf(unknownProposal)).toContain("unknown_proposal");

    // Invalid priority enum and malformed entity id.
    const badPriority = await schedCall("_priority_set", { entity_id: "hnd:ghost", priority: "critical", actor: "operator" });
    expect(badPriority.isError).toBe(true);
    expect(textOf(badPriority)).toContain("invalid_input");
    const badEntity = await schedCall("_priority_set", { entity_id: "el:abc", priority: "soft", actor: "operator" });
    expect(badEntity.isError).toBe(true);
    expect(textOf(badEntity)).toContain("invalid_input");
    // Blank actor.
    const blankActor = await schedCall("_priority_set", { entity_id: "hnd:ghost", priority: "soft", actor: " " });
    expect(blankActor.isError).toBe(true);

    // A decided handoff is terminal: already_decided.
    const proposed = jsonOf<{ handoff: { handoff_id: string } }>(
      await schedCall("_handoff_propose", { from: ADAPTER, to: "ses:worker", scope: "s", goal: "g" }),
    );
    await schedCall("_handoff_decide", { handoff_id: proposed.handoff.handoff_id, outcome: "accepted", actor: "operator" });
    const decidedHandoff = await schedCall("_priority_set", {
      entity_id: proposed.handoff.handoff_id,
      priority: "realtime",
      actor: "operator",
    });
    expect(decidedHandoff.isError).toBe(true);
    expect(textOf(decidedHandoff)).toContain("already_decided");

    // An actioned event is terminal: invalid_event_state.
    const published = jsonOf<{ event: { event_id: string } }>(
      await schedCall("_event_publish", { adapter_id: ADAPTER, severity: "low", kind: "evk:x", summary: "x" }),
    );
    const scene = getScene(schedDir, "page:sched-mcp");
    const actioned = await schedCall("_event_action", {
      event_id: published.event.event_id,
      space_id: "page:sched-mcp",
      change_kind: "modify",
      target: "A1",
      preview: "p",
      payload: { element_id: scene.semantic_layer.nodes[0].id, patch: { title: "T" } },
    });
    expect(actioned.isError).toBeFalsy();
    const actionedEvent = await schedCall("_priority_set", {
      entity_id: published.event.event_id,
      priority: "realtime",
      actor: "operator",
    });
    expect(actionedEvent.isError).toBe(true);
    expect(textOf(actionedEvent)).toContain("invalid_event_state");

    // A decided proposal is terminal: already_decided.
    const node = getScene(schedDir, "page:sched-mcp").semantic_layer.nodes[0];
    const decidedProposal = jsonOf<{ proposal_id: string }>(
      await schedCall("_scene_propose", {
        space_id: "page:sched-mcp",
        change_kind: "modify",
        target: "A1",
        preview: "to reject",
        origin: "agent:architect",
        payload: { element_id: node.id, patch: { title: "T2" } },
      }),
    );
    await schedCall("_proposal_decide", {
      space_id: "page:sched-mcp",
      proposal_id: decidedProposal.proposal_id,
      outcome: "rejected",
      actor: "operator",
    });
    const decidedProp = await schedCall("_priority_set", {
      entity_id: decidedProposal.proposal_id,
      priority: "realtime",
      actor: "operator",
    });
    expect(decidedProp.isError).toBe(true);
    expect(textOf(decidedProp)).toContain("already_decided");
  });
});

describe("v0.9 T3 crystallization (_relation_crystallize + the _relation_list extension)", () => {
  let crystDir: string;
  let crystServer: McpServer;
  let crystClient: Client;
  let spaceId: string;
  let a1 = "";
  let a2 = "";
  let relEvidence = "";
  let relContradicts = "";
  let cmdEvidence = "";
  let cmdPublished = "";

  async function crystCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await crystClient.callTool({ name, arguments: args })) as CallToolResult;
  }

  interface CrystallizeBody {
    relation: Relation;
    command_id?: string;
  }
  interface RelationListBody {
    relations: Relation[];
  }
  interface CrystCommandLogBody {
    entries: {
      command_id: string;
      kind: string;
      actor: string;
      space_id?: string;
      payload: Record<string, unknown>;
      recorded_at: string;
    }[];
    total: number;
  }
  interface CrystHistoryBody {
    entries: {
      record_id: string;
      category: string;
      commands: { command_id: string; kind: string; recorded_at: string }[];
    }[];
  }

  beforeAll(async () => {
    crystDir = mkdtempSync(join(tmpdir(), "fathom-mcp-cryst-"));
    crystServer = createFathomMcpServer({ scenesDir: crystDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    crystClient = new Client({ name: "fathom-mcp-cryst", version: "0.0.0" });
    await Promise.all([crystClient.connect(clientTransport), crystServer.connect(serverTransport)]);

    // Scene: two keyed nodes and two typed relations — one promoted to crystal
    // below, one left as an uncrystallized draft (the absence case).
    spaceId = "page:cryst-mcp";
    let scene = createScene(spaceId);
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "claim", provenance: HUMAN, key: "A1" });
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "evidence", provenance: HUMAN, key: "A2" });
    a1 = scene.semantic_layer.nodes[0].id;
    a2 = scene.semantic_layer.nodes[1].id;
    scene = addRelation(scene, { rel_type: "rel:evidence-for", source: a1, target: a2, provenance: HUMAN });
    scene = addRelation(scene, { rel_type: "rel:contradicts", source: a2, target: a1, provenance: HUMAN });
    relEvidence = scene.semantic_layer.relations[0].relation_id;
    relContradicts = scene.semantic_layer.relations[1].relation_id;
    saveScene(crystDir, scene);

    // The evidence spine: two recorded commands the promotion references.
    cmdEvidence = recordCommand(crystDir, {
      kind: "cmd:relation-added",
      actor: "agent:tester",
      payload: { relation_id: relEvidence, rel_type: "rel:evidence-for", source: a1, target: a2 },
      space_id: spaceId,
    }).command_id;
    cmdPublished = recordCommand(crystDir, {
      kind: "cmd:event-published",
      actor: "adp:tester",
      payload: { summary: "a pattern was observed" },
      space_id: spaceId,
    }).command_id;
  });

  afterAll(async () => {
    await crystClient.close();
    await crystServer.close();
    rmSync(crystDir, { recursive: true, force: true });
  });

  it("promotes a draft relation to crystal with its evidence and records cmd:relation-crystallized", async () => {
    const result = await crystCall("_relation_crystallize", {
      space_id: spaceId,
      relation_id: relEvidence,
      evidence: [
        { command_id: cmdEvidence },
        { command_id: cmdPublished, observed_at: "2026-01-01T00:00:00.000Z" },
      ],
      actor: "operator",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<CrystallizeBody>(result);
    expect(body.relation.relation_id).toBe(relEvidence);
    expect(body.relation.crystallization).toBeDefined();
    expect(body.relation.crystallization!.state).toBe("crystal");
    expect(body.relation.crystallization!.evidence).toEqual([
      { command_id: cmdEvidence },
      { command_id: cmdPublished, observed_at: "2026-01-01T00:00:00.000Z" },
    ]);
    expect(Number.isNaN(Date.parse(body.relation.crystallization!.crystallized_at))).toBe(false);
    expect(body.command_id).toMatch(/^clog:/);

    // The stored scene carries the record.
    const scene = getScene(crystDir, spaceId);
    const stored = scene.semantic_layer.relations.find((r) => r.relation_id === relEvidence)!;
    expect(stored.crystallization!.state).toBe("crystal");
    expect(stored.crystallization!.evidence).toHaveLength(2);

    // The lifecycle is recorded in the command log (space-scoped, best-effort).
    const log = jsonOf<CrystCommandLogBody>(
      await crystCall("_command_log", { kind: "cmd:relation-crystallized" }),
    );
    expect(log.total).toBe(1);
    expect(log.entries[0].actor).toBe("operator");
    expect(log.entries[0].space_id).toBe(spaceId);
    expect(log.entries[0].payload).toEqual({
      relation_id: relEvidence,
      rel_type: "rel:evidence-for",
      source: a1,
      target: a2,
      evidence: [
        { command_id: cmdEvidence },
        { command_id: cmdPublished, observed_at: "2026-01-01T00:00:00.000Z" },
      ],
      state: "crystal",
    });
  });

  it("_relation_list carries the stored crystallization record as-is; absence stays absent (additive output)", async () => {
    const result = await crystCall("_relation_list", { space_id: spaceId });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<RelationListBody>(result);
    const promoted = body.relations.find((r) => r.relation_id === relEvidence)!;
    const draft = body.relations.find((r) => r.relation_id === relContradicts)!;
    expect(promoted.crystallization!.state).toBe("crystal");
    expect(promoted.crystallization!.evidence).toHaveLength(2);
    // The uncrystallized draft: the field is absent (never a fabricated state).
    expect("crystallization" in draft).toBe(false);
  });

  it("_scene_history links the crystallized relation to its cmd:relation-crystallized entry", async () => {
    const result = await crystCall("_scene_history", { space_id: spaceId });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<CrystHistoryBody>(result);
    const entry = body.entries.find((e) => e.record_id === relEvidence)!;
    expect(entry.commands.some((c) => c.kind === "cmd:relation-crystallized")).toBe(true);
  });

  it("errors: unknown relation, unknown evidence command, already crystallized, invalid input", async () => {
    // Unknown relation.
    const unknown = await crystCall("_relation_crystallize", {
      space_id: spaceId,
      relation_id: "relrec:ghost",
      evidence: [{ command_id: cmdEvidence }],
      actor: "operator",
    });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain("unknown_relation");

    // Unknown evidence command id: the scene stays untouched.
    const unknownCmd = await crystCall("_relation_crystallize", {
      space_id: spaceId,
      relation_id: relContradicts,
      evidence: [{ command_id: "clog:ghost" }],
      actor: "operator",
    });
    expect(unknownCmd.isError).toBe(true);
    expect(textOf(unknownCmd)).toContain("unknown_command_id");
    const scene = getScene(crystDir, spaceId);
    const draft = scene.semantic_layer.relations.find((r) => r.relation_id === relContradicts)!;
    expect(draft.crystallization).toBeUndefined();

    // Promotion is one-way: already crystallized, and the audited record stays.
    const again = await crystCall("_relation_crystallize", {
      space_id: spaceId,
      relation_id: relEvidence,
      evidence: [{ command_id: cmdEvidence }],
      actor: "operator",
    });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain("already_crystallized");
    const after = getScene(crystDir, spaceId);
    const promoted = after.semantic_layer.relations.find((r) => r.relation_id === relEvidence)!;
    expect(promoted.crystallization!.evidence).toHaveLength(2);

    // Blank actor, invalid space, missing scene.
    const blankActor = await crystCall("_relation_crystallize", {
      space_id: spaceId,
      relation_id: relContradicts,
      evidence: [{ command_id: cmdEvidence }],
      actor: " ",
    });
    expect(blankActor.isError).toBe(true);
    expect(textOf(blankActor)).toContain("invalid_input");
    const badSpace = await crystCall("_relation_crystallize", {
      space_id: "not-a-space",
      relation_id: relContradicts,
      evidence: [{ command_id: cmdEvidence }],
      actor: "operator",
    });
    expect(badSpace.isError).toBe(true);
    expect(textOf(badSpace)).toContain("invalid_input");
    const missing = await crystCall("_relation_crystallize", {
      space_id: "page:cryst-ghost",
      relation_id: relContradicts,
      evidence: [{ command_id: cmdEvidence }],
      actor: "operator",
    });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("scene_not_found");

    // Malformed evidence: empty list and blank command id.
    const emptyEvidence = await crystCall("_relation_crystallize", {
      space_id: spaceId,
      relation_id: relContradicts,
      evidence: [],
      actor: "operator",
    });
    expect(emptyEvidence.isError).toBe(true);
    expect(textOf(emptyEvidence)).toContain("invalid_crystallization_evidence");
    const blankCmd = await crystCall("_relation_crystallize", {
      space_id: spaceId,
      relation_id: relContradicts,
      evidence: [{ command_id: "  " }],
      actor: "operator",
    });
    expect(blankCmd.isError).toBe(true);
    expect(textOf(blankCmd)).toContain("invalid_crystallization_evidence");
  });
});

// ---------------------------------------------------------------------------
// v0.9 T4 routines + REM compaction (odd/tasks/fathom-core-v0.9.md): the
// MAGMA pattern absorbed — recurring proposal patterns become draft routines
// promoted after two successful applications, and the command log gets the
// anchor-preserving bounded retention (REM compaction) it lacked since v0.8
// T1. The additive `_routine_list`/`_routine_set` tools and the
// `_command_log_compact` REM tool join the frozen surface (40 tools); an
// accepted/modified `_proposal_decide` decision observes the proposal's edit
// shape in the board-side routine ledger (best-effort — the decision output
// shape is unchanged) and a promotion is recorded as cmd:routine-promoted.
// ---------------------------------------------------------------------------

describe("v0.9 T4 routines (_routine_list, _routine_set + the _proposal_decide observation path)", () => {
  let rtnDir: string;
  let rtnServer: McpServer;
  let rtnClient: Client;
  const spaceId = "page:rtn-mcp";
  let a1 = "";
  let a2 = "";

  async function rtnCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await rtnClient.callTool({ name, arguments: args })) as CallToolResult;
  }

  interface RoutineListBody {
    routines: Routine[];
    total: number;
  }
  interface RoutineSetBody {
    routine: Routine;
    command_id?: string;
  }
  interface RtnCommandLogBody {
    entries: {
      command_id: string;
      kind: string;
      actor: string;
      payload: Record<string, unknown>;
    }[];
    total: number;
  }

  beforeAll(async () => {
    rtnDir = mkdtempSync(join(tmpdir(), "fathom-mcp-rtn-"));
    rtnServer = createFathomMcpServer({ scenesDir: rtnDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    rtnClient = new Client({ name: "fathom-mcp-rtn", version: "0.0.0" });
    await Promise.all([rtnClient.connect(clientTransport), rtnServer.connect(serverTransport)]);

    // Scene: two keyed nodes the relate proposals connect.
    let scene = createScene(spaceId);
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "claim", provenance: HUMAN, key: "A1" });
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "evidence", provenance: HUMAN, key: "A2" });
    a1 = scene.semantic_layer.nodes[0].id;
    a2 = scene.semantic_layer.nodes[1].id;
    saveScene(rtnDir, scene);

    // The board the routine ledger lives on (the observation path writes it).
    const board = createBoard();
    board.spaces.push({ space_id: spaceId, kind: "primary", title: "Rtn", status: "open" });
    saveBoard(rtnDir, board);
  });

  afterAll(async () => {
    await rtnClient.close();
    await rtnServer.close();
    rmSync(rtnDir, { recursive: true, force: true });
  });

  /** Propose a relate decision and decide it; returns the proposal id. */
  async function proposeAndDecideRelate(
    relType: string,
    outcome: "accepted" | "rejected" = "accepted",
  ): Promise<string> {
    const propose = await rtnCall("_scene_propose", {
      space_id: spaceId,
      change_kind: "relate",
      target: "A1 -> A2",
      preview: `relate ${relType}`,
      origin: "agent:tester",
      payload: { rel_type: relType, source: a1, target: a2 },
    });
    expect(propose.isError).toBeFalsy();
    const proposalId = jsonOf<{ proposal_id: string }>(propose).proposal_id;
    const decide = await rtnCall("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome,
      actor: "operator",
    });
    expect(decide.isError).toBeFalsy();
    return proposalId;
  }

  async function routineByPattern(patternKey: string): Promise<Routine> {
    const list = jsonOf<RoutineListBody>(await rtnCall("_routine_list", {}));
    const routine = list.routines.find((r) => r.pattern_key === patternKey);
    if (!routine) throw new Error(`no routine with pattern_key ${patternKey}`);
    return routine;
  }

  it("an accepted relate decision observes the pattern: the first success births the draft routine", async () => {
    await proposeAndDecideRelate("rel:evidence-for");

    const list = jsonOf<RoutineListBody>(await rtnCall("_routine_list", {}));
    expect(list.total).toBe(1);
    const routine = list.routines[0];
    expect(routine.routine_id).toMatch(/^rtn:/);
    expect(routine.pattern_key).toBe("pat:relate:evidence-for");
    expect(routine.state).toBe("draft");
    expect(routine.success_count).toBe(1);
    expect(Number.isNaN(Date.parse(routine.created_at))).toBe(false);
    expect(routine.promoted_at).toBeUndefined();

    // No promotion yet (the threshold is two successes).
    const promoted = jsonOf<RtnCommandLogBody>(
      await rtnCall("_command_log", { kind: "cmd:routine-promoted" }),
    );
    expect(promoted.total).toBe(0);
  });

  it("PRESERVE: the _proposal_decide output shape is unchanged by the observation (additive board side effect only)", async () => {
    const propose = await rtnCall("_scene_propose", {
      space_id: spaceId,
      change_kind: "relate",
      target: "A1 -> A2",
      preview: "relate rel:evidence-for again",
      origin: "agent:tester",
      payload: { rel_type: "rel:evidence-for", source: a1, target: a2 },
    });
    const proposalId = jsonOf<{ proposal_id: string }>(propose).proposal_id;
    const decide = await rtnCall("_proposal_decide", {
      space_id: spaceId,
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decide.isError).toBeFalsy();
    const body = jsonOf<Record<string, unknown>>(decide);
    // The frozen decision body: no routine field leaked into the output.
    expect(Object.keys(body).sort()).toEqual(
      ["command_id", "decision", "proposal_id", "state"].sort(),
    );
    expect(body.command_id).toMatch(/^clog:/);

    // The second success promoted the draft to active (cmd:routine-promoted).
    const routine = await routineByPattern("pat:relate:evidence-for");
    expect(routine.state).toBe("active");
    expect(routine.success_count).toBe(2);
    expect(Number.isNaN(Date.parse(routine.promoted_at!))).toBe(false);

    const promoted = jsonOf<RtnCommandLogBody>(
      await rtnCall("_command_log", { kind: "cmd:routine-promoted" }),
    );
    expect(promoted.total).toBe(1);
    expect(promoted.entries[0].actor).toBe("operator");
    expect(promoted.entries[0].payload).toEqual({
      routine_id: routine.routine_id,
      pattern_key: "pat:relate:evidence-for",
      success_count: 2,
      state: "active",
    });
  });

  it("a rejected decision observes nothing; further successes only increment the active routine", async () => {
    await proposeAndDecideRelate("rel:contradicts", "rejected");
    // The rejected pattern has no routine (a rejection is not a success).
    const list = jsonOf<RoutineListBody>(await rtnCall("_routine_list", {}));
    expect(list.routines.find((r) => r.pattern_key === "pat:relate:contradicts")).toBeUndefined();

    // A third success on the active pattern: count grows, no new promotion.
    await proposeAndDecideRelate("rel:evidence-for");
    const routine = await routineByPattern("pat:relate:evidence-for");
    expect(routine.state).toBe("active");
    expect(routine.success_count).toBe(3);
    const promoted = jsonOf<RtnCommandLogBody>(
      await rtnCall("_command_log", { kind: "cmd:routine-promoted" }),
    );
    expect(promoted.total).toBe(1);
  });

  it("_routine_list filters by state (draft | active)", async () => {
    // A first success on a new pattern births its draft.
    await proposeAndDecideRelate("rel:contradicts");
    const drafts = jsonOf<RoutineListBody>(await rtnCall("_routine_list", { state: "draft" }));
    expect(drafts.routines.map((r) => r.pattern_key)).toEqual(["pat:relate:contradicts"]);
    const actives = jsonOf<RoutineListBody>(await rtnCall("_routine_list", { state: "active" }));
    expect(actives.routines.map((r) => r.pattern_key)).toEqual(["pat:relate:evidence-for"]);
    const all = jsonOf<RoutineListBody>(await rtnCall("_routine_list", {}));
    expect(all.total).toBe(2);
  });

  it("_routine_set demotes an active routine (cmd:routine-demoted, the success_count kept) and re-promotes it", async () => {
    const evidenceFor = await routineByPattern("pat:relate:evidence-for");

    const demoted = jsonOf<RoutineSetBody>(
      await rtnCall("_routine_set", { routine_id: evidenceFor.routine_id, state: "draft", actor: "operator" }),
    );
    expect(demoted.routine.state).toBe("draft");
    expect(demoted.routine.promoted_at).toBeUndefined();
    expect(demoted.routine.success_count).toBe(3);
    expect(demoted.command_id).toMatch(/^clog:/);

    const demotedCmd = jsonOf<RtnCommandLogBody>(
      await rtnCall("_command_log", { kind: "cmd:routine-demoted" }),
    );
    expect(demotedCmd.total).toBe(1);
    expect(demotedCmd.entries[0].payload).toEqual({
      routine_id: evidenceFor.routine_id,
      pattern_key: "pat:relate:evidence-for",
      state: "draft",
      success_count: 3,
    });

    // A further success does NOT re-promote automatically (the human demotion sticks).
    await proposeAndDecideRelate("rel:evidence-for");
    const afterSuccess = await routineByPattern("pat:relate:evidence-for");
    expect(afterSuccess.state).toBe("draft");
    expect(afterSuccess.success_count).toBe(4);

    // Re-activation is a fresh human decision.
    const rePromoted = jsonOf<RoutineSetBody>(
      await rtnCall("_routine_set", { routine_id: evidenceFor.routine_id, state: "active", actor: "operator" }),
    );
    expect(rePromoted.routine.state).toBe("active");
    expect(Number.isNaN(Date.parse(rePromoted.routine.promoted_at!))).toBe(false);
    const promoted = jsonOf<RtnCommandLogBody>(
      await rtnCall("_command_log", { kind: "cmd:routine-promoted" }),
    );
    expect(promoted.total).toBe(2);
  });

  it("_routine_set errors: unknown routine, state guards, invalid state/id, blank actor", async () => {
    const evidenceFor = await routineByPattern("pat:relate:evidence-for");
    const contradicts = await routineByPattern("pat:relate:contradicts");

    const unknown = await rtnCall("_routine_set", { routine_id: "rtn:ghost", state: "active", actor: "operator" });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain("unknown_routine");

    const alreadyActive = await rtnCall("_routine_set", { routine_id: evidenceFor.routine_id, state: "active", actor: "operator" });
    expect(alreadyActive.isError).toBe(true);
    expect(textOf(alreadyActive)).toContain("already_active");

    const alreadyDraft = await rtnCall("_routine_set", { routine_id: contradicts.routine_id, state: "draft", actor: "operator" });
    expect(alreadyDraft.isError).toBe(true);
    expect(textOf(alreadyDraft)).toContain("already_draft");

    const badState = await rtnCall("_routine_set", { routine_id: evidenceFor.routine_id, state: "polished", actor: "operator" });
    expect(badState.isError).toBe(true);
    expect(textOf(badState)).toContain("invalid_input");

    const foreignId = await rtnCall("_routine_set", { routine_id: "dlg:x", state: "active", actor: "operator" });
    expect(foreignId.isError).toBe(true);
    expect(textOf(foreignId)).toContain("invalid_input");

    const blankActor = await rtnCall("_routine_set", { routine_id: evidenceFor.routine_id, state: "active", actor: " " });
    expect(blankActor.isError).toBe(true);
    expect(textOf(blankActor)).toContain("invalid_input");
  });

  it("_routine_list rejects an unknown state filter with invalid_input", async () => {
    const result = await rtnCall("_routine_list", { state: "polished" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });

  it("the routine ledger is visible in the board document (_board_get, additive field)", async () => {
    const board = jsonOf<Board>(await rtnCall("_board_get", {}));
    expect(board.routines).toHaveLength(2);
    expect(board.routines!.map((r) => r.pattern_key).sort()).toEqual([
      "pat:relate:contradicts",
      "pat:relate:evidence-for",
    ]);
  });
});

describe("v0.9 T4 REM compaction (_command_log_compact)", () => {
  let cmpDir: string;
  let cmpServer: McpServer;
  let cmpClient: Client;
  const spaceId = "page:cmp-mcp";

  async function cmpCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await cmpClient.callTool({ name, arguments: args })) as CallToolResult;
  }

  interface CompactBody {
    keep: number;
    removed: number;
    preserved_anchors: number;
    total_before: number;
    total_after: number;
    command_id?: string;
  }
  interface CmpCommandLogBody {
    entries: {
      command_id: string;
      kind: string;
      actor: string;
      payload: Record<string, unknown>;
    }[];
    total: number;
  }

  beforeAll(async () => {
    cmpDir = mkdtempSync(join(tmpdir(), "fathom-mcp-cmp-"));
    cmpServer = createFathomMcpServer({ scenesDir: cmpDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    cmpClient = new Client({ name: "fathom-mcp-cmp", version: "0.0.0" });
    await Promise.all([cmpClient.connect(clientTransport), cmpServer.connect(serverTransport)]);
  });

  afterAll(async () => {
    await cmpClient.close();
    await cmpServer.close();
    rmSync(cmpDir, { recursive: true, force: true });
  });

  it("a missing log reads as empty: zeros, no compaction recorded, and the read never creates the file", async () => {
    const result = await cmpCall("_command_log_compact", { keep: 5, actor: "operator" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<CompactBody>(result);
    // Nothing was compacted (removed=0): no cmd:log-compacted is recorded —
    // a no-op never appends to the log it compacts.
    expect(body).toEqual({
      keep: 5,
      removed: 0,
      preserved_anchors: 0,
      total_before: 0,
      total_after: 0,
    });
    expect(body.command_id).toBeUndefined();
    expect(existsSync(join(cmpDir, "command-log.json"))).toBe(false);
  });

  it("compacts to the keep window, PRESERVES the crystallization evidence anchor and records cmd:log-compacted", async () => {
    // The anchor entry: recorded FIRST (oldest — outside any small window).
    const anchor = recordCommand(cmpDir, {
      kind: "cmd:relation-crystallized",
      actor: "operator",
      payload: { relation_id: "relrec:anchor" },
    }).command_id;

    // A scene whose crystallized relation references the anchor (the S4 gate).
    let scene = createScene(spaceId);
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "claim", provenance: HUMAN, key: "A1" });
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "evidence", provenance: HUMAN, key: "A2" });
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: scene.semantic_layer.nodes[0].id,
      target: scene.semantic_layer.nodes[1].id,
      provenance: HUMAN,
    });
    scene.semantic_layer.relations[0].crystallization = {
      crystallized_at: "2026-01-01T00:00:00.000Z",
      evidence: [{ command_id: anchor }],
      state: "crystal",
    };
    saveScene(cmpDir, scene);

    // Six fillers AFTER the anchor: with keep=2 the anchor is far outside.
    for (let i = 0; i < 6; i += 1) {
      recordCommand(cmpDir, { kind: "cmd:filler", actor: "operator", payload: { index: i } });
    }

    const result = await cmpCall("_command_log_compact", { keep: 2, actor: "operator" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<CompactBody>(result);
    expect(body.keep).toBe(2);
    expect(body.total_before).toBe(7);
    expect(body.total_after).toBe(3); // 2 recent + 1 preserved anchor
    expect(body.removed).toBe(4);
    expect(body.preserved_anchors).toBe(1);
    expect(body.command_id).toMatch(/^clog:/);

    // The compaction itself is recorded (cmd:log-compacted).
    const compacted = jsonOf<CmpCommandLogBody>(
      await cmpCall("_command_log", { kind: "cmd:log-compacted" }),
    );
    expect(compacted.total).toBe(1);
    expect(compacted.entries[0].actor).toBe("operator");
    expect(compacted.entries[0].payload).toEqual({
      keep: 2,
      removed: 4,
      preserved_anchors: 1,
      total_before: 7,
      total_after: 3,
    });

    // The anchor survives compaction (S4: provenance anchors stay resolvable).
    const log = jsonOf<CmpCommandLogBody>(await cmpCall("_command_log", {}));
    expect(log.total).toBe(4); // 3 kept + the cmd:log-compacted entry
    expect(log.entries.map((e) => e.command_id)).toContain(anchor);
  });

  it("a no-op compaction (keep >= total) leaves the stored log byte-identical", async () => {
    const logFile = join(cmpDir, "command-log.json");
    const before = readFileSync(logFile, "utf8");
    const result = jsonOf<CompactBody>(await cmpCall("_command_log_compact", { keep: 500, actor: "operator" }));
    expect(result.removed).toBe(0);
    expect(result.preserved_anchors).toBe(0);
    expect(readFileSync(logFile, "utf8")).toBe(before);
  });

  it("errors: blank actor and out-of-bounds keep are invalid_input", async () => {
    const blankActor = await cmpCall("_command_log_compact", { keep: 2, actor: " " });
    expect(blankActor.isError).toBe(true);
    expect(textOf(blankActor)).toContain("invalid_input");
    for (const keep of [0, 501, 2.5]) {
      const result = await cmpCall("_command_log_compact", { keep, actor: "operator" });
      expect(result.isError, `keep=${keep} must error`).toBe(true);
      expect(textOf(result)).toContain("invalid_input");
    }
  });
});

// ---------------------------------------------------------------------------
// Backlog sweep T1 (odd/tasks/fathom-backlog-sweep.md, S2 B1 — INV-17
// «restaurar escena, conservar la sesión»): the additive `_version_restore`
// human-actor tool joins the frozen surface (41 tools). Boundary validations
// run BEFORE any filesystem access (the command-log actor convention + the
// VERSION_ID_PATTERN grammar): a blank `actor` errors `invalid_input` first
// (never `unknown_version`), a malformed `version_id` errors `invalid_input`
// (never `unknown_version`). The end-to-end restore behaviour (scene content,
// parent lineage, sessions preserved, command log) is pinned in
// test/contract/v022-version-restore.test.ts.
// ---------------------------------------------------------------------------

describe("_version_restore (backlog sweep T1: the deferred version-restore API)", () => {
  it("a blank actor errors invalid_input before any lookup (never unknown_version)", async () => {
    for (const actor of ["", "   "]) {
      const result = await call("_version_restore", {
        version_id: "ver:00000000-0000-4000-8000-00000000dead",
        actor,
      });
      expect(result.isError, `actor=${JSON.stringify(actor)} must error`).toBe(true);
      expect(textOf(result)).toContain("invalid_input");
      expect(textOf(result)).not.toContain("unknown_version");
    }
  });

  it("a malformed version_id errors invalid_input before any lookup (never unknown_version)", async () => {
    for (const version_id of ["nope", "ver:", "ver:ok!", "btc:batch-x", "VER:abc", "ver:UPPER"]) {
      const result = await call("_version_restore", { version_id, actor: "operator" });
      expect(result.isError, `version_id=${JSON.stringify(version_id)} must error`).toBe(true);
      expect(textOf(result)).toContain("invalid_input");
      expect(textOf(result)).not.toContain("unknown_version");
    }
  });

  it("a well-formed but unknown version errors unknown_version (validation passed, lookup ran)", async () => {
    const result = await call("_version_restore", {
      version_id: "ver:00000000-0000-4000-8000-00000000dead",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_version");
    // The server keeps serving after the errors.
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(FROZEN_TOOLS.length);
  });
});
