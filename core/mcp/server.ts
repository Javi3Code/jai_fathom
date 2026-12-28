#!/usr/bin/env node
/**
 * FATHOM semantic core — MCP server (T3, frozen v0.3 surface, v0.4 API).
 *
 * Exposes the scene + board contract (odd/tasks/fathom-core-v0.3.md,
 * «Contrato 0.3.0 congelado» / «MCP (frozen)", extended by
 * odd/tasks/fathom-core-v0.4.md) over stdio with @modelcontextprotocol/sdk:
 *
 * - resource `fathom://scene/{space_id}` (scene JSON, `application/json`);
 * - resource `fathom://board` (the board document board.json, `application/json`);
 * - tools `_scene_get`, `_scene_validate`, `_scene_propose`,
 *   `_comment_propose`, `_proposal_decide`, `_key_resolve`, `_scene_search`,
 *   `_batch_list`, `_board_get`, `_space_create`, `_space_derive`,
 *   `_branch_create`, `_branch_verdict`, `_session_open`, `_session_update`,
 *   `_session_question`, `_session_answer`, `_context_build`,
 *   `_result_record`, `_result_decide`, `_adapter_add`, `_adapter_remove`,
 *   `_inbox_list` and `_session_steer` (24 tools: the 22 frozen v0.3–v0.5
 *   tools plus the v0.6 Agent Inbox and mid-run steering; exact frozen names
 *   and input shapes; every tool declares contract hints — ADR 0012
 *   annotations). v0.6 T3 adds `_session_variants` (25 tools). v0.6 T4 adds
 *   `_board_pulse` (26 tools).
 *
 * Agent changes are proposals (ADR 0005): `_scene_propose` appends a pending
 * agent_action through `proposeAction` and never mutates scene content; only
 * `_proposal_decide` (human actor) reaches terminal states through
 * `decideProposal`. Board-level change kinds (integrate, derive_space,
 * discard_branch) route through the board appliers after a human decision.
 * Board mutations (spaces, branches, sessions, contexts, results, adapters)
 * go through `updateBoard` inside scenesDir. Domain failures map to MCP tool
 * errors (`isError: true` content carrying the FathomError code and message);
 * nothing is ever thrown uncaught and nothing is written to stdout except the
 * protocol.
 *
 * v0.3 (odd/tasks/fathom-core-v0.3.md, ADR 0013/0014):
 * - proposal batches: `_scene_propose` carries `batch_id`; when a decision
 *   terminalizes the last pending action of a batch, a board version is
 *   recorded (`recordBatchVersion`, anchored to the space's first active
 *   branch — created via `addBranch` when the space has none, so
 *   `missing_branch` never leaks from the normal flow) and reported as
 *   `version_id`. Version recording is best-effort: the scene decision is
 *   already committed, so a board-level failure never undoes it.
 * - candidate sets: `_scene_propose` carries `variants` (2..5 candidates);
 *   `_proposal_decide` carries `selected_variant`, applied on accepted or
 *   modified decisions (domain: ADR 0014).
 * - comment -> proposal: `_comment_propose` turns a scene comment into a
 *   pending proposal (`proposalFromComment`, ADR 0014).
 * - question channel: `_session_question` / `_session_answer` drive the
 *   running -> awaiting_input -> running session states (ADR 0014).
 * - `_batch_list` reads a proposal batch across states (read-only).
 * - `_scene_search` accepts `limit` (integer 1..500): matches truncate after
 *   filtering and the result reports `truncated: true` when matches were
 *   dropped.
 *
 * v0.4 (odd/tasks/fathom-core-v0.4.md, contract still 0.3.0):
 * - `_space_create` registers a primary space (`page:<slug>`) through
 *   `createPrimarySpace` and creates its empty scene file with exclusive
 *   creation (O_EXCL); a pre-existing file errors `scene_exists` and is never
 *   overwritten. `_space_derive` uses the same exclusive creation and its
 *   board-failure cleanup removes only a file the call itself created.
 * - `_scene_propose` `variants` carry a real zod schema (array of objects
 *   `{ variant_id, label, payload }`); the domain still validates the count
 *   (2..5) and the typed codes.
 * - `_batch_list` reports each action's OWN stored batch_id, never the request
 *   echo; `_proposal_decide` records a batch version only when the batch is
 *   non-empty in the stored scene and absorbs only `FathomStoreError` (domain
 *   invariant errors propagate as tool errors); `_context_build` records the
 *   built context through `recordContext`; batch-id grammar prose is derived
 *   from `BATCH_ID_PATTERN` (single source).
 *
 * v0.5 (odd/tasks/fathom-core-v0.5.md, contract still 0.3.0) hardens the v0.4
 * advisories without changing the frozen surface:
 * - `_space_create`/`_space_derive` validate the space_id grammar (page:/xspace:
 *   prefixes through the single-source PAGE_ID_PATTERN/XSPACE_PATTERN from
 *   types.ts) BEFORE touching the filesystem; the exclusive scene-file
 *   creation writes the full scene content in the same open (no 0-byte orphan
 *   window) and both tools share one scene→board creation helper
 *   (`createSceneFileAndCommitBoard`); the internal guards use
 *   `FathomIntegrityError`, never `FathomValidationError` with code `internal`.
 * - `_proposal_decide` checks the batch-version preconditions (batch non-empty
 *   in the stored scene, space present on the board) BEFORE the decision
 *   commits; after the commit only `FathomStoreError` is absorbed, so an
 *   invariant failure can never leave a persisted decision reported as an
 *   error.
 * - `_scene_propose` variants carry `payload: z.unknown()` at the boundary (the
 *   domain validates the payload shape per change_kind) through the named
 *   adapter `toAgentActionVariants` — the boundary is never stricter than the
 *   domain.
 *
 * v0.6 (odd/tasks/fathom-core-v0.6.md T1, contract still 0.3.0) adds the
 * Agent Inbox: `_inbox_list` is a read-only board-wide decision queue
 * (pending proposals from every scene, `awaiting_input` sessions with their
 * open question, `returned` results not yet decided) with cheap queue-age
 * telemetry (S4: age + counts, never a model judge) and per-kind totals; the
 * domain lives in the pure module `core/src/inbox.ts`. Results gain the
 * additive optional `recorded_at` field (S3: stored 0.3.0 documents stay
 * valid), stamped by `recordResult`; stored results predating it report a
 * null queue age. The 22 frozen tools keep their exact shape.
 *
 * v0.6 (odd/tasks/fathom-core-v0.6.md T2, contract still 0.3.0) adds
 * mid-run steering: `_session_steer` queues an instruction on a `running`
 * session in the additive `session.steer_queue[]` field (S3: stored 0.3.0
 * documents stay valid), following the question channel's
 * existence/state/bounds precedence (`unknown_session` → `invalid_session_state`
 * → `invalid_input`); the queue is visible in the board document. The 23
 * existing tools keep their exact shape.
 *
 * v0.6 (odd/tasks/fathom-core-v0.6.md T3, contract still 0.3.0) adds crazy
 * 8s: `_session_variants` registers a candidate-variant set request on a
 * `running` session in the additive `session.variant_request` field (S3:
 * stored 0.3.0 documents stay valid) — the scope and count the session was
 * asked to spin into candidate variations. The request is a record, never a
 * design write (S4): candidate content reaches a scene only through
 * `_scene_propose` and a human decision via `_proposal_decide`. The frozen
 * `_scene_propose` candidate-set cap stays 2..5: a request of 6..8 variations
 * must be curated down to at most 5 candidates before it can be proposed as
 * one candidate set. The 24 existing tools keep their exact shape.
 *
 * v0.6 (odd/tasks/fathom-core-v0.6.md T4, contract still 0.3.0) adds the
 * control surface: `_board_pulse` is a read-only live view of the board
 * rendering the draft vs applied separation (recoverability, S4) — one row
 * per space on the board (pending proposals, active sessions with their steer
 * depth / open question / variant-request presence, and returned results vs
 * decided proposals, terminal sessions and decided results) plus board-level
 * totals whose pending side composes on top of the `_inbox_list` aggregation
 * (never re-implemented, so the two can never diverge). The domain lives in
 * the pure module `core/src/pulse.ts`. The 25 existing tools keep their exact
 * shape.
 *
 * v0.7c (odd/tasks/fathom-core-v0.5.md L5 follow-ups, parent-authorized) hardens
 * host-path exposure in MCP error envelopes: the `scene_exists` and
 * `board_write_failed` messages report scene-file locations relative to the
 * scenes directory (the frozen `<encodeURIComponent(space_id)>.json`
 * filename), and `board_write_failed` additionally scrubs the scenes dir / scene
 * file path out of its embedded domain/fs error messages, so no absolute host
 * path leaks to the MCP client. Error codes and the exclusive-create /
 * cleanup semantics are unchanged.
 *
 * v0.7d (odd/tasks/fathom-core-v0.5.md L6, advisory R3-batch-list-cast) makes
 * the `_batch_list` batch_id invariant explicit at the MCP boundary: each
 * summary's `batch_id` is produced by a runtime guard (`requireStoredBatchId`,
 * `FathomIntegrityError` code `internal`) instead of an `as string` cast, so a
 * domain regression that breaks the listBatch filter surfaces as a typed error
 * instead of a silent `undefined`. The 26-tool frozen surface keeps its exact
 * input properties and annotations.
 *
 * v0.8 (odd/tasks/fathom-core-v0.8.md T1, contract still 0.3.0) adds the
 * command log: `_command_log` (27 tools) is the read-only replay-as-read view
 * of the append-only typed command log (`<scenesDir>/command-log.json`, a
 * separate document from board.json so log growth never bloats board writes):
 * it renders the command sequence (oldest-first, kind/space_id filters, a
 * bounded page) and never re-applies it — no destructive re-execution exists.
 * A missing log reads as an empty list, never an error (stored boards predate
 * it). The domain lives in the pure module `core/src/command-log.ts`
 * (`recordCommand`/`listCommands`); the v0.8 mutators (T2-T4) will record
 * through `recordCommand`. The 26 existing tools keep their exact frozen
 * shape.
 *
 * v0.8 T2 (odd/tasks/fathom-core-v0.8.md, contract 0.4.0) adds the typed
 * relation layer: `_relation_list` (28 tools) is the read-only directed read
 * over a scene's first-class typed semantic edges (`semantic_layer.relations`,
 * schema 0.4.0 with upgrade on read — stored 0.3.0 scenes stay readable and
 * gain the collection empty). Relation edits travel as `relate`/`unrelate`
 * proposals through the existing `_scene_propose`/`_proposal_decide` flow
 * (ADR 0005 — pending never mutates content; only an accepted/modified human
 * decision applies the edit) and each accepted/modified relation decision is
 * recorded in the append-only command log (`cmd:relation-added` /
 * `cmd:relation-removed`), reported as `command_id`. The 27 existing tools
 * keep their exact frozen shape.
 *
 * v0.8 T3 (odd/tasks/fathom-core-v0.8.md, contract still 0.3.0) adds the
 * agent org chart: `_delegation_add`/`_delegation_remove` (30 tools) are the
 * human-actor topology operations that draw/remove delegation links between
 * org chart members (adapters `adp:<slug>` and sessions `ses:<slug>`) in the
 * additive board field `delegation_links[]` — board topology, NOT scene
 * content, so they follow the `_adapter_add`/`_adapter_remove` convention and
 * never the proposal flow (ADR 0005 gates scene content and board design
 * writes; the adapter registry is direct human-actor board state). `_handoff_
 * propose`/`_handoff_decide` (32 tools) carry handoffs of work (scope + goal)
 * as proposals in the additive board field `handoffs[]`: a pending handoff is
 * never a silent write and only a human decision (`accepted`/`rejected`) reaches
 * a terminal state — the board-level twin of the results discipline
 * (`_result_record`/`_result_decide`). The handoff lifecycle and the delegation
 * link mutations are recorded in the append-only command log
 * (`cmd:handoff-proposed` / `cmd:handoff-accepted` / `cmd:handoff-rejected` /
 * `cmd:delegation-added` / `cmd:delegation-removed`, the T1 `cmd:` grammar),
 * reported as `command_id` (best-effort, the T2 relation-command discipline).
 * `_board_pulse` gains the additive `org_chart` team-view dimension (one
 * member per adapter/session: active sessions / state, delegation links
 * in/out, pending vs decided handoffs — the draft-vs-applied separation stays
 * intact; the dimension is board-wide, the space_id filter does not narrow
 * it). `removeAdapter` cascades the removal of the adapter's delegation links
 * and pending handoffs so no org chart trace dangles. The 28 existing tools
 * keep their exact frozen shape.
 *
 * v0.8 T4 (odd/tasks/fathom-core-v0.8.md, contract still 0.3.0) adds the
 * tiered event channel: `_event_publish` (33 tools) lets a harness adapter
 * publish an event with severity into the additive board field `events[]`
 * (S3: stored boards stay valid) — the tiered routing is decided at birth:
 * `high` events are born `open` and interrupt the `_inbox_list` decision
 * queue (additive `event` item kind + `totals.events`), `low`/`medium` events
 * are born `batched`, batch into the `_board_pulse` events dimension
 * (additive `events` output field + `totals.open_events`) and expire after a
 * bounded lifetime (the lazy sweep inside every event mutation — a state
 * transition, cheap, no model calls). `_event_action` (34 tools) turns an
 * event that requires a change into a proposal through the existing
 * `_scene_propose` discipline: the pending proposal commits first, then the
 * event records `actioned` with the `proposal_id` reference — never a silent
 * write (the ADR 0005 proposal→decision discipline stays the real gate). The
 * event lifecycle is recorded in the append-only command log
 * (`cmd:event-published` / `cmd:event-actioned` / `cmd:event-expired`, the T1
 * `cmd:` grammar), reported as `command_id` (best-effort, the T2/T3
 * relation-command discipline). The 32 existing tools keep their exact
 * frozen shape; `_inbox_list` and `_board_pulse` gain additive output fields
 * (documented in their descriptions).
 *
 * v0.9 T1 (odd/tasks/fathom-core-v0.9.md, contract 0.5.0) adds the
 * provenance layer: every scene element and typed relation can carry the
 * additive optional `provenance_trace` production anchor
 * `{ source_kind: session|proposal|command|manual, source_id?, created_at }`
 * (S2: additive optional fields only; stored scenes and boards stay valid).
 * The applier paths stamp it from the acting context they own —
 * `_scene_propose`/`_comment_propose`/`_event_action` stamp the appended
 * proposal record (a session origin stamps `session`, any other origin
 * stamps the proposal act itself), `_proposal_decide` stamps every record an
 * accepted/modified decision created or modified with the proposal anchor,
 * and direct domain writes stamp `manual` (scene.ts builders). `_scene_history`
 * (35 tools) is the read-only navigable version chain on the command-log
 * spine: the scene's records oldest-first, each carrying its trace (null
 * when the record predates the provenance era) and linked to its command-log
 * entries where one exists (by payload reference, by exact command id or by
 * command kind; link-only shape, bounded like every v0.8 read). The scene
 * contract bumps 0.4.0 → 0.5.0 with upgrade on read (the lift does NOT
 * backfill traces). No new command kinds are required (the existing
 * `cmd:` grammar covers the spine links). The 34 existing tools keep their
 * exact frozen shape; provenance is metadata, never a gate (S4: no model
 * calls, cheap state, the ADR 0005 discipline untouched).
 *
 * v0.9 T2 (odd/tasks/fathom-core-v0.9.md) adds the scheduler with priority
 * classes: `_priority_set` (the 36th tool) assigns the additive optional
 * `realtime|soft|deferred` class (default soft, PRIORITY_DEFAULT) to a
 * pending handoff (`hnd:`), an awaiting-action event (`evt:`) or a pending
 * proposal (`prp:` — the board-side registry `proposal_priorities[]`; the
 * scene schema is frozen at 0.5.0, so the proposal record itself cannot
 * carry the class); board.json gains the additive optional `priority` fields
 * and the registry (S3: stored boards stay valid); the lifecycle is recorded
 * in the command log (`cmd:priority-set`); `_board_pulse` gains the additive
 * `scheduling` dimension (counts per class, the age-based budget's
 * overdue/aging per class, next-due hints). Severity still gates the
 * interruption (v0.8 T4 untouched); the class orders the queue and budgets
 * the deadline. The 35 existing tools keep their exact frozen shape; no
 * model calls, cheap state (S4).
 *
 * v0.9 T3 (odd/tasks/fathom-core-v0.9.md, contract 0.6.0) adds
 * crystallization with evidence: `_relation_crystallize` (the 37th tool) is
 * the human-actor promotion operation (the _delegation_add convention, never
 * the proposal flow — crystallization is audited metadata promotion, not
 * scene content: the relation topology is immutable and the evidence IS the
 * command-log spine) that stamps the additive optional `crystallization`
 * record { crystallized_at, evidence: [{ command_id, observed_at? }], state }
 * on a draft typed relation, promoting it to `crystal` (the Nowledge-Mem
 * progressive-disclosure pattern absorbed: Trace -> Unit -> Crystal). The
 * scene contract bumps 0.5.0 -> 0.6.0 with upgrade on read (the lift is the
 * version bump alone — absence of the record IS the uncrystallized draft
 * state, no backfill; S2: stored scenes and boards stay valid); evidence
 * command ids are validated against the command log (unknown_command_id) and
 * the lifecycle is recorded as `cmd:relation-crystallized` (best-effort, the
 * T2/T3 relation-command discipline); `_relation_list` gains the additive
 * `crystallization` output field (the stored record as-is; absence stays
 * absent). The 36 existing tools keep their exact frozen shape; no model
 * calls, cheap state, the ADR 0005 discipline untouched (S4).
 *
 * v0.9 T4 (odd/tasks/fathom-core-v0.9.md, contract still 0.6.0) adds
 * routines + REM compaction: the MAGMA pattern absorbed — recurring proposal
 * patterns become draft routines promoted after two successful applications.
 * `_routine_list` (the 38th tool) is the read-only view of the additive
 * optional board ledger `routines[]` (S3: stored boards stay valid); an
 * accepted/modified `_proposal_decide` decision observes the proposal's edit
 * shape in the ledger (best-effort board side effect — the decision output
 * shape is unchanged) and a promotion is recorded as `cmd:routine-promoted`
 * (the T1 `cmd:` grammar). `_routine_set` (the 39th tool) is the human-actor
 * promote/demote override (the `_delegation_add` convention — a demotion
 * sticks: the success_count is kept and the automatic crossing rule never
 * re-promotes; `cmd:routine-demoted`). `_command_log_compact` (the 40th tool)
 * is the REM compaction: the anchor-preserving bounded retention the command
 * log lacked since v0.8 T1 (keep the last `keep` entries PLUS every
 * provenance anchor — crystallization evidence ids and command-sourced trace
 * references survive regardless of age/position; never blind truncation, S4;
 * `cmd:log-compacted`, recorded only when something was removed). The 37
 * existing tools keep their exact frozen shape; no model calls, cheap state,
 * the ADR 0005 discipline untouched (S4).
 *
 * Backlog sweep T1 (odd/tasks/fathom-backlog-sweep.md S2 B1, contract still
 * 0.3.0, scene contract still 0.6.0) ships the deferred version-restore API
 * (INV-17 «restaurar escena, conservar la sesión», BRD FR-19 Time Travel /
 * FR-26 Version history): `_version_restore` (the 41st tool) is the
 * human-actor restore operation (the `_routine_set` convention — never a
 * silent agent write, ADR 0005 untouched): it validates `actor` (blank ->
 * `invalid_input`, before any filesystem access) and the `version_id` grammar
 * (`VERSION_ID_PATTERN`), then `restoreVersion` writes the version's stored
 * scene snapshot (the separate `<scenesDir>/version-snapshots.json` store —
 * board.json stays small) into the space scene under the scene lock, records
 * a NEW immutable version (parent_version_id = the restored id, anchored to
 * the space's active branch, with its own snapshot) and records
 * `cmd:version-restored` (best-effort). Sessions are NEVER touched («conservar
 * la sesión»). A version recorded without a snapshot (the pre-change era)
 * fails `version_snapshot_unavailable`; an unknown id fails `unknown_version`.
 * The batch-close version recording path (`recordBatchVersionForDecidedBatch`)
 * persists the content snapshot for the version it records (best-effort, like
 * the version itself). The 40 existing tools keep their exact frozen shape.
 */
import { closeSync, mkdirSync, openSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  ADAPTER_KINDS,
  BATCH_ID_PATTERN,
  BRANCH_VERDICTS,
  CHANGE_KINDS,
  COMMAND_KIND_PATTERN,
  COMMAND_LOG_LIMIT_DEFAULT,
  COMMAND_LOG_LIMIT_MAX,
  COMMAND_LOG_LIMIT_MIN,
  EVENT_ID_PATTERN,
  EVENT_KIND_PATTERN,
  FathomError,
  FathomIntegrityError,
  FathomProposalError,
  FathomStoreError,
  FathomValidationError,
  INBOX_LIMIT_DEFAULT,
  INBOX_LIMIT_MAX,
  INBOX_LIMIT_MIN,
  PROVENANCE_TRACE_LIMIT_DEFAULT,
  PROVENANCE_TRACE_LIMIT_MAX,
  PROVENANCE_TRACE_LIMIT_MIN,
  PROPOSAL_ID_PATTERN,
  RELATION_TYPE_PATTERN,
  RESULT_KINDS,
  SPACE_ID_PATTERN,
  SEMANTIC_CATEGORIES,
  VARIANTS_COUNT_MAX,
  VARIANTS_COUNT_MIN,
  VARIANTS_COUNT_DEFAULT,
  VERSION_ID_PATTERN,
  addAdapter,
  addBranch,
  addDelegationLink,
  actionEvent,
  aliasesFor,
  answerSessionQuestion,
  assertSceneHistoryInput,
  boardPulse,
  buildAgentContext,
  buildSceneHistory,
  compactCommandLog,
  createPrimarySpace,
  createScene,
  crystallizeRelation,
  decideHandoff,
  decideProposal,
  decideResult,
  deriveSpace,
  getBoard,
  getScene,
  listBatch,
  listCommands,
  listInbox,
  listRelations,
  listRoutines,
  normalizeKey,
  normalizeScopeKeys,
  observeRoutineSuccess,
  openSession,
  proposeAction,
  proposeHandoff,
  proposalFromComment,
  proposalProvenanceTrace,
  publishEvent,
  questionSession,
  recordBatchVersion,
  recordCommand,
  recordContext,
  recordResult,
  removeAdapter,
  removeDelegationLink,
  requestSessionVariants,
  resolveKey,
  restoreVersion,
  routinePatternKeyForProposal,
  saveVersionSnapshot,
  sceneFilePath,
  sessionProvenanceTrace,
  setBranchVerdict,
  setPriority,
  setRoutineState,
  steerSession,
  transitionSession,
  updateBoard,
  updateScene,
  validateCrystallizationEvidenceEntry,
  validateScene,
  type AgentActionElement,
  type AgentActionVariant,
  type Board,
  type BoardEvent,
  type Branch,
  type ChangeKind,
  type CrystallizationEvidenceEntry,
  type DelegationLink,
  type DerivationLink,
  type ElementPatch,
  type Handoff,
  type OpenSessionResult,
  type ProposalPayload,
  type ProposalPayloadUnrelate,
  type ProposalState,
  type Relation,
  type Routine,
  type RoutineObservation,
  type RoutineState,
  type Scene,
  type SemanticElement,
  type Space,
  type WorkResult,
  type WorkSession,
} from "../src/index.js";
// Lluvia delivery (Gap 1, odd/tasks/fathom-lluvia-delivery.md T2): the
// variant_request delivery-ledger mutator is imported from the module
// directly — core/src/index.ts is outside this task's allowed edit surfaces.
import { markVariantRequestDelivered } from "../src/sessions.js";

// v0.5: the prefixed space-id grammars come straight from the single-source
// pattern factory in types.ts (the public index re-exports only the combined
// SPACE_ID_PATTERN); importing them here keeps the MCP grammar pre-validation
// on the same source of truth as the domain — no duplicated literals.
import { PAGE_ID_PATTERN, SESSION_ID_PATTERN, XSPACE_PATTERN } from "../src/types.js";

// v0.10 T5 (E3): the whole-log id-set read behind the crystallization
// evidence existence check (ONE log read replaces the per-entry getCommand
// loop — the v0.9 L7 advisory). Direct module import: the getter is additive
// and the barrel is untouched (the same single-source pattern as the grammar
// imports above).
import { listCommandIds } from "../src/command-log.js";

// v0.9 T1: the shared element iterator (internal helper, the same import the
// scene builders use) backs the _proposal_decide provenance diff.
import { allElements } from "../src/elements.js";

const SERVER_NAME = "fathom-core";
const SERVER_VERSION = "0.3.0";
/** Frozen resource template (ADR 0004 embedding protocol). */
const SCENE_RESOURCE_URI_TEMPLATE = "fathom://scene/{space_id}";
/** Frozen board resource URI (v0.3 «MCP (frozen)"): the board.json document. */
const BOARD_RESOURCE_URI = "fathom://board";

/**
 * Batch-id grammar prose, derived from the single-source constant (v0.4):
 * tool descriptions and messages never duplicate the literal grammar.
 */
const BATCH_ID_GRAMMAR = BATCH_ID_PATTERN.source;

/**
 * Command kind grammar prose, derived from the single-source constant (v0.8):
 * tool descriptions and messages never duplicate the literal grammar.
 */
const COMMAND_KIND_GRAMMAR = COMMAND_KIND_PATTERN.source;

/**
 * Version id grammar prose, derived from the single-source constant
 * (backlog sweep T1): tool descriptions and messages never duplicate the
 * literal grammar.
 */
const VERSION_ID_GRAMMAR = VERSION_ID_PATTERN.source;

/**
 * Event kind grammar prose, derived from the single-source constant (v0.8
 * T4): tool descriptions and messages never duplicate the literal grammar.
 */
const EVENT_KIND_GRAMMAR = EVENT_KIND_PATTERN.source;

/** `_scene_search` limit bounds (frozen v0.3: integer 1..500). */
const SEARCH_LIMIT_MIN = 1;
const SEARCH_LIMIT_MAX = 500;

/**
 * Contract hints per tool (ADR 0012, spike 1 of odd/tasks/fathom-core-absorb.md):
 * MCP ToolAnnotations carried in tools/list so clients can tell reads, writes
 * and destructive operations apart before execution. Read-only tools are
 * `readOnlyHint: true`; every mutator — including `_context_build`, which
 * records the built context on the board — is `readOnlyHint: false`; the
 * destructive class (`destructiveHint: true`) is `_adapter_remove`,
 * `_command_log_compact`, `_delegation_remove` and (backlog sweep T1, R1-003)
 * `_version_restore`, which overwrites the live scene (preserving a recoverable
 * `pre_restore_version` backup). Nothing here talks to the open world
 * (`openWorldHint: false` throughout).
 * Hints are hints: the proposal → human-decision discipline (ADR 0005) stays
 * the real gate for scene and board mutations.
 */
const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const;
const MUTATING_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
} as const;
const DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
} as const;

export interface CreateFathomMcpServerOptions {
  /**
   * Root directory for scene files. Resolution order: this option, then the
   * `FATHOM_SCENES_DIR` environment variable, then `./scenes`.
   */
  scenesDir?: string;
}

// --- Result envelopes -------------------------------------------------------

function ok(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

/**
 * Map a domain failure to an MCP tool error: isError content carrying the
 * typed FathomError code and message. Unknown failures map to `internal`.
 */
function fail(error: unknown) {
  const code = error instanceof FathomError ? error.code : "internal";
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: `${code}: ${message}` }],
  };
}

/**
 * v0.7d (odd/tasks/fathom-core-v0.5.md L6, advisory R3-batch-list-cast):
 * `_batch_list` summaries report each action's OWN stored batch_id, which is
 * only sound while `listBatch` filters by batch_id — every returned action
 * carries the requested id. This guard makes that domain invariant explicit
 * at the MCP boundary: a missing or foreign batch_id is an internal integrity
 * failure — `FathomIntegrityError` with code `internal`, the established MCP
 * internal-guard class (v0.5 advisory: never `FathomValidationError` with
 * `internal`) — never a silent `undefined` emitted through a cast. Returns
 * the stored batch_id narrowed to `string`, so the summary mapping needs no
 * cast.
 */
function requireStoredBatchId(action: AgentActionElement, requestedBatchId: string): string {
  const stored = action.batch_id;
  if (stored === undefined || stored !== requestedBatchId) {
    throw new FathomIntegrityError(
      `listBatch returned action '${action.id}' with batch_id ${
        stored === undefined ? "undefined" : `'${stored}'`
      }, expected '${requestedBatchId}'`,
      "internal",
    );
  }
  return stored;
}

/**
 * Lluvia delivery (Gap 4, additive review output — output-only): the
 * candidate-set review fields of one `_batch_list` summary. Actions without
 * candidate history keep the frozen summary shape exactly (no additive keys);
 * summaries NEVER expose payloads — variants carry ids+labels only.
 *
 * - pending/rejected actions carrying `variants`: every candidate as
 *   {variant_id, label} (nothing selected yet; a rejected decision reports
 *   {outcome, actor} — no candidate was selected).
 * - decided actions whose decision recorded `selected_variant` (the candidate
 *   set was discarded with the decision): reconstructed from the decision
 *   record — the selected candidate {variant_id, selected: true} (its label
 *   was display-only and is not recoverable after the discard) plus every
 *   considered-but-rejected candidate {variant_id, label, selected: false}
 *   from `decision.rejected_variants` (Gap 2; absence = pre-field state, so a
 *   pre-field decision reconstructs the selected candidate alone).
 */
function batchReviewExtras(action: AgentActionElement): {
  variants?: { variant_id: string; label?: string; selected?: boolean }[];
  decision?: {
    outcome: string;
    actor: string;
    selected_variant?: string;
    rejected_variant_ids?: string[];
  };
} {
  if (action.variants !== undefined) {
    const extras: {
      variants: { variant_id: string; label: string }[];
      decision?: { outcome: string; actor: string };
    } = {
      variants: action.variants.map(({ variant_id, label }) => ({ variant_id, label })),
    };
    if (action.decision !== undefined) {
      extras.decision = { outcome: action.decision.outcome, actor: action.decision.actor };
    }
    return extras;
  }
  const decision = action.decision;
  if (decision !== undefined && decision.selected_variant !== undefined) {
    const rejected = decision.rejected_variants ?? [];
    return {
      variants: [
        { variant_id: decision.selected_variant, selected: true },
        ...rejected.map(({ variant_id, label }) => ({ variant_id, label, selected: false })),
      ],
      decision: {
        outcome: decision.outcome,
        actor: decision.actor,
        selected_variant: decision.selected_variant,
        ...(rejected.length > 0
          ? { rejected_variant_ids: rejected.map(({ variant_id }) => variant_id) }
          : {}),
      },
    };
  }
  return {};
}

/**
 * v0.9 T1 (odd/tasks/fathom-core-v0.9.md): stamp the provenance trace of a
 * freshly appended proposal record from the acting context — a session
 * origin (`ses:<slug>`) makes the session the source; any other origin
 * (agent, adapter, comment) leaves the proposal act itself as the anchor
 * (the record's own `prp:` id). The domain builders stay trace-agnostic;
 * the MCP applier paths stamp from the acting context they own. Mutates the
 * caller-owned scene clone inside the updateScene mutate callback (the same
 * post-propose guard discipline as the proposal-count guards).
 */
function stampProposalRecordTrace(action: AgentActionElement): void {
  action.provenance_trace = SESSION_ID_PATTERN.test(action.origin)
    ? sessionProvenanceTrace(action.origin)
    : proposalProvenanceTrace(action.proposal_id);
}

/**
 * Lluvia delivery (Gap 1, odd/tasks/fathom-lluvia-delivery.md T2): the
 * DOCUMENTED origin-matching convention — a `_scene_propose` origin links to
 * a board session when it EXACTLY equals one of three forms of the session's
 * id (`ses:<slug>`):
 *
 * 1. `ses:<slug>` — the session id itself (the provenance session-origin
 *    convention, SESSION_ID_PATTERN);
 * 2. `session:ses:<slug>` — the session-prefixed form (the openSession
 *    context-provenance convention `session:<id>`);
 * 3. `<slug>` — the bare slug body (the session id without its prefix).
 *
 * Exact match only — no substring/contains heuristic: a heuristic match
 * could link the wrong session, while the three forms cover the origin
 * conventions the codebase already produces. Best-effort: a miss links
 * nothing and never fails the propose (the routine-observation precedent).
 */
function originMatchesSession(origin: string, session: WorkSession): boolean {
  const sessionId = session.session_id; // ses:<slug>
  const slug = sessionId.slice("ses:".length);
  return origin === sessionId || origin === `session:${sessionId}` || origin === slug;
}

// --- Boundary validation schemas (T1 hardening) ------------------------------
//
// Real zod schemas mirroring core/src/types.ts validate tool inputs at the MCP
// boundary, replacing the previous blind casts (`as unknown as ProposalPayload`,
// `as ElementPatch`). The frozen tool names and input property sets are
// unchanged; these schemas only tighten what each property must contain.
// Element existence and per-category patch rules stay in the domain layer
// (scene.ts / proposals.ts), which these schemas mirror.

/** Provenance (types.ts): kind is human|agent, origin is a label. */
const ProvenanceSchema = z.object({
  kind: z.enum(["human", "agent"]),
  origin: z.string(),
});

/** ElementPatch (types.ts): optional mutable fields. `key` is NOT patchable. */
const ElementPatchSchema = z
  .object({
    title: z.string().optional(),
    semantic_type: z.string().optional(),
    provenance: ProvenanceSchema.optional(),
    derives_from: z.array(z.string()).optional(),
    source: z.string().optional(),
    target: z.string().optional(),
    relation: z.string().optional(),
    contains: z.array(z.string()).optional(),
    anchor: z.string().optional(),
    body: z.string().optional(),
  })
  .strict();

/** AddElementInput (types.ts): required core fields plus per-category optionals. */
const AddElementInputSchema = z
  .object({
    semantic_type: z.string(),
    title: z.string(),
    provenance: ProvenanceSchema,
    key: z.string().optional(),
    derives_from: z.array(z.string()).optional(),
    source: z.string().optional(),
    target: z.string().optional(),
    relation: z.string().optional(),
    contains: z.array(z.string()).optional(),
    anchor: z.string().optional(),
    body: z.string().optional(),
  })
  .strict();

/** ProposalPayload variants (types.ts), selected per change_kind. */
const CreatePayloadSchema = z
  .object({
    category: z.enum([...SEMANTIC_CATEGORIES]),
    input: AddElementInputSchema,
  })
  .strict();

const ModifyPayloadSchema = z
  .object({
    element_id: z.string(),
    patch: ElementPatchSchema,
  })
  .strict();

const ConnectPayloadSchema = z
  .object({
    source: z.string(),
    target: z.string(),
    relation: z.string().optional(),
  })
  .strict();

const DiscardPayloadSchema = z
  .object({
    element_id: z.string(),
  })
  .strict();

/** Element key grammar (ADR 0010), as proposals.ts validates payload keys. */
const ELEMENT_KEY_SCHEMA = z.string().regex(/^[A-Z]{1,2}[0-9]{1,4}$/i);

/**
 * v0.2 board-level proposal payloads (types.ts): their application mutates
 * board/space state through the board appliers, so the boundary validates
 * their shape at propose time (mirroring proposals.ts).
 */
const IntegratePayloadSchema = z
  .object({
    source_space_id: z.string(),
    element_keys: z.array(ELEMENT_KEY_SCHEMA).min(1),
  })
  .strict();

const DeriveSpacePayloadSchema = z
  .object({
    from_space_id: z.string(),
    space_id: z.string(),
    title: z.string(),
    label: z.string(),
    element_keys: z.array(ELEMENT_KEY_SCHEMA).min(1),
  })
  .strict();

const DiscardBranchPayloadSchema = z
  .object({
    branch_id: z.string(),
  })
  .strict();

/**
 * v0.8 T2 typed-relation payloads (types.ts): the boundary validates the
 * envelope shape (mirroring the other kinds); the domain owns the rel_type
 * grammar (invalid_relation_type), endpoint existence (unknown_target) and
 * the relation_id lookup — the boundary is never stricter than the domain.
 */
const RelatePayloadSchema = z
  .object({
    rel_type: z.string(),
    source: z.string(),
    target: z.string(),
    label: z.string().optional(),
  })
  .strict();

const UnrelatePayloadSchema = z
  .object({
    relation_id: z.string(),
  })
  .strict();

/**
 * 0.7.0 (ADR 0016 / spec §6.3): UI skeleton payload mirrors. The boundary
 * validates the envelope shape only: `style` values stay opaque
 * (`z.unknown()`, the v0.5 rule — the boundary is never stricter than the
 * domain); the domain (proposals.ts) owns plain-object checking, existence
 * and tree integrity. A malformed payload is a typed `invalid_payload`.
 */
const UiBoxSchema = z
  .object({
    box_id: z.string().regex(/^uib:[a-z0-9][a-z0-9_-]*$/),
    parent: z
      .string()
      .regex(/^uib:[a-z0-9][a-z0-9_-]*$/)
      .nullable(),
    role: z.string().min(1),
    label: z.string().min(1).optional(),
  })
  .strict();

const UiSurfaceSchema = z
  .object({
    surface_id: z.string().regex(/^uis:[a-z0-9][a-z0-9_-]*$/),
    title: z.string().min(1),
    boxes: z.array(UiBoxSchema).min(1),
    provenance: z.object({ kind: z.enum(["human", "agent"]), origin: z.string().min(1) }).strict(),
    provenance_trace: z.unknown().optional(),
    created_at: z.string(),
    updated_at: z.string().optional(),
  })
  .strict();

const UiSurfaceAddPayloadSchema = z
  .object({
    surface: UiSurfaceSchema,
  })
  .strict();

const UiSurfaceReplacePayloadSchema = z
  .object({
    surface_id: z.string().regex(/^uis:[a-z0-9][a-z0-9_-]*$/),
    surface: UiSurfaceSchema,
  })
  .strict();

const UiSurfaceDiscardPayloadSchema = z
  .object({
    surface_id: z.string().regex(/^uis:[a-z0-9][a-z0-9_-]*$/),
  })
  .strict();

const UiStyleSetPayloadSchema = z
  .object({
    surface_id: z.string().regex(/^uis:[a-z0-9][a-z0-9_-]*$/),
    style: z.record(z.string(), z.unknown()),
  })
  .strict();

/** Reject a space_id outside the frozen grammar before any filesystem access. */
function assertValidSpaceId(spaceId: unknown): void {
  if (typeof spaceId !== "string" || !SPACE_ID_PATTERN.test(spaceId)) {
    throw new FathomValidationError(
      `invalid space_id '${String(spaceId)}' (expected page:<slug> or xspace:<slug>)`,
      "invalid_input",
    );
  }
}

/**
 * v0.5 (odd/tasks/fathom-core-v0.5.md): `_space_create` grammar pre-check — a
 * primary space must be a free `page:<slug>` — BEFORE any filesystem access.
 * The codes and messages mirror `createPrimarySpace`'s own errors (the domain
 * stays the authority for the rest: duplicate ids, titles and board state): an
 * `xspace:<slug>` id is rejected with the deriveSpace guidance, any other id
 * outside the grammar errors invalid_space_id. The pattern comes from the
 * single-source factory in types.ts (PAGE_ID_PATTERN), never a duplicated
 * literal.
 */
function assertPrimarySpaceId(spaceId: string): void {
  if (spaceId.startsWith("xspace:")) {
    throw new FathomValidationError(
      `space_id '${spaceId}' is an exploration space id (xspace:<slug>); use deriveSpace to create exploration spaces, createPrimarySpace registers free page:<slug> primaries`,
      "invalid_space_id",
    );
  }
  if (!PAGE_ID_PATTERN.test(spaceId)) {
    throw new FathomValidationError(
      `invalid space_id '${spaceId}' (a primary space must be a free page:<slug>)`,
      "invalid_space_id",
    );
  }
}

/**
 * v0.5: `_space_derive` grammar pre-check — a derived space must be a free
 * `xspace:<slug>` — BEFORE any filesystem access, mirroring `deriveSpace`'s
 * own invalid_space_id error (the domain stays the authority for the rest).
 * The pattern comes from the single-source factory in types.ts (XSPACE_PATTERN),
 * never a duplicated literal.
 */
function assertDerivedSpaceId(spaceId: string): void {
  if (!XSPACE_PATTERN.test(spaceId)) {
    throw new FathomValidationError(
      `invalid space_id '${spaceId}' (a derived space must be a free xspace:<slug>)`,
      "invalid_space_id",
    );
  }
}

/** Render zod issues as one human-readable detail string. */
function zodIssueDetail(error: {
  issues: readonly { path: ReadonlyArray<string | number | symbol>; message: string }[];
}): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
    .join("; ");
}

/** Build a typed `invalid_payload` error from a validation detail. */
function invalidPayloadError(detail: string): FathomValidationError {
  return new FathomValidationError(`invalid payload: ${detail}`, "invalid_payload");
}

/**
 * v0.4 exclusive scene-file creation, hardened in v0.5
 * (odd/tasks/fathom-core-v0.5.md): opens the target path with O_EXCL
 * (`"wx"`) so a pre-existing — or concurrently created — file is never
 * overwritten or truncated; EEXIST maps to the typed `scene_exists` envelope.
 * v0.7c hardening: the `scene_exists` envelope reports the existing scene
 * file relative to the scenes directory (the frozen
 * `<encodeURIComponent(space_id)>.json` filename), never as an absolute host
 * path — the same redaction choice as `board_write_failed`. The FULL scene
 * content is written in the SAME exclusive open (writeFileSync
 * on the fd, then closeSync), so there is no 0-byte orphan window between
 * creation and content; a write failure closes the fd and removes only this
 * call's partial file before surfacing the original failure. The stored
 * format matches saveScene (JSON, two-space indent, trailing newline), so a
 * file created here is byte-equivalent to a stored scene. Returns the scene
 * file path.
 */
function createSceneFileExclusively(scenesDir: string, spaceId: string, scene: Scene): string {
  const sceneFile = sceneFilePath(scenesDir, spaceId);
  mkdirSync(scenesDir, { recursive: true });
  let fd: number;
  try {
    fd = openSync(sceneFile, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new FathomStoreError(
        `a scene file already exists for space '${spaceId}' at ${relative(scenesDir, sceneFile)} (relative to the scenes directory); refusing to overwrite`,
        "scene_exists",
      );
    }
    throw error;
  }
  try {
    writeFileSync(fd, `${JSON.stringify(scene, null, 2)}\n`, "utf8");
  } catch (error) {
    // The file was created by this call but holds no complete scene: close
    // the fd and remove only this partial file so a retry is not blocked by
    // a stale file, then surface the original failure.
    try {
      closeSync(fd);
    } catch {
      // best-effort: the original failure is what matters
    }
    try {
      rmSync(sceneFile, { force: true });
    } catch {
      // best-effort: the original failure is what matters
    }
    throw error;
  }
  closeSync(fd);
  return sceneFile;
}

/**
 * v0.7c hardening (odd/tasks/fathom-core-v0.5.md L5): the board_write_failed
 * envelope never carries an absolute host path. Every occurrence of the
 * scenes directory or of the scene file path inside an embedded domain/fs
 * error message is replaced with a redacted token ("<scenes dir>" / the
 * scene file's name relative to the scenes directory).
 */
function redactScenesPaths(message: string, scenesDir: string, sceneFile: string): string {
  return message
    .split(sceneFile)
    .join(relative(scenesDir, sceneFile))
    .split(scenesDir)
    .join("<scenes dir>");
}

/**
 * v0.5: the ONE shared scene→board creation discipline behind
 * `_space_create` and `_space_derive` (odd/tasks/fathom-core-v0.5.md): the
 * caller has validated the id grammar and every input; this helper (1)
 * exclusively creates the scene file writing the full scene content in the
 * same open (no 0-byte orphan window), then (2) applies the board mutation
 * through `commitBoard`. Any failure before the board commit removes only the
 * file this call created (the exclusive open proved no one else owns it), so
 * the board never references a missing scene and no stale scene is left
 * behind; a cleanup failure that would leave a stale file surfaces as the
 * typed `board_write_failed` envelope.
 *
 * v0.7c hardening: the `board_write_failed` envelope redacts host paths — the
 * stale scene file location is reported relative to the scenes directory (the
 * frozen `<encodeURIComponent(space_id)>.json` filename), and any occurrence
 * of the scenes directory or the scene file path inside the embedded
 * domain/fs error messages is replaced with a redacted token, so no absolute
 * host path leaks to the MCP client. The error code and the cleanup
 * semantics (remove only this call's file; a failed cleanup leaves the stale
 * file in place and is reported) are unchanged.
 */
async function createSceneFileAndCommitBoard<T>(
  scenesDir: string,
  spaceId: string,
  scene: Scene,
  commitBoard: () => Promise<T>,
): Promise<T> {
  const sceneFile = createSceneFileExclusively(scenesDir, spaceId, scene);
  try {
    return await commitBoard();
  } catch (error) {
    // Best-effort cleanup: remove ONLY the file this call created.
    try {
      rmSync(sceneFile, { force: true });
    } catch (removeError) {
      throw new FathomStoreError(
        `board write failed (${redactScenesPaths(error instanceof Error ? error.message : String(error), scenesDir, sceneFile)}); ` +
          `removing the just-created scene file also failed (${redactScenesPaths(removeError instanceof Error ? removeError.message : String(removeError), scenesDir, sceneFile)}); ` +
          `a stale scene file remains at ${relative(scenesDir, sceneFile)} (relative to the scenes directory)`,
        "board_write_failed",
      );
    }
    throw error;
  }
}

/**
 * v0.5 boundary adapter: adapt the schema-validated variant entries to the
 * domain's AgentActionVariant shape. The boundary entry schema guarantees only
 * the envelope ({ variant_id: string, label: string, payload: unknown }); the
 * domain (proposeAction's validateVariants plus its per-change_kind payload
 * validation) owns the full candidate-set rules (count 2..5, unique ids,
 * payload shape), so this single cast is on envelope-shaped data the domain
 * re-validates — the boundary is never stricter than the domain.
 */
function toAgentActionVariants(
  entries: { variant_id: string; label: string; payload: unknown }[],
): AgentActionVariant[] {
  return entries as AgentActionVariant[];
}

/**
 * Validate a propose payload against the variant schema for its change_kind.
 * create/modify/connect/discard must match their ProposalPayload variant;
 * the v0.2 board-level kinds integrate/derive_space/discard_branch validate
 * their payload shape at propose time (applied later through the board
 * appliers); split/merge stay record-only and accept any plain object
 * (stored verbatim), mirroring proposeAction's per-kind rules. Malformed
 * shapes throw `invalid_payload` before anything is written.
 */
function validatePayloadForKind(changeKind: ChangeKind, payload: unknown): ProposalPayload {
  switch (changeKind) {
    case "create": {
      const result = CreatePayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "modify": {
      const result = ModifyPayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "connect": {
      const result = ConnectPayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "discard": {
      const result = DiscardPayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "integrate": {
      // Board-level in v0.2: validated here, applied through consolidate()
      // after a human decision (decideProposal errors board_level_apply_required).
      const result = IntegratePayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "derive_space": {
      // Board-level in v0.2: applied through deriveSpace() after the decision.
      const result = DeriveSpacePayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "discard_branch": {
      // Board-level in v0.2: applied through setBranchVerdict() with a human actor.
      const result = DiscardBranchPayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "relate": {
      // v0.8 T2: scene-level — applied through addRelation() after the decision.
      const result = RelatePayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "unrelate": {
      // v0.8 T2: scene-level — applied through removeRelation() after the decision.
      const result = UnrelatePayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "ui_surface_add": {
      const result = UiSurfaceAddPayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      // provenance_trace stays z.unknown() at the boundary (the domain/schema
      // owns its shape); the cast mirrors toAgentActionVariants.
      return result.data as unknown as ProposalPayload;
    }
    case "ui_surface_replace": {
      const result = UiSurfaceReplacePayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data as unknown as ProposalPayload;
    }
    case "ui_surface_discard": {
      const result = UiSurfaceDiscardPayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "ui_style_set": {
      const result = UiStyleSetPayloadSchema.safeParse(payload);
      if (!result.success) throw invalidPayloadError(zodIssueDetail(result.error));
      return result.data;
    }
    case "split":
    case "merge": {
      // Record-only since v0.1: any plain object is accepted and stored as-is.
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw invalidPayloadError("payload must be a plain object");
      }
      // Record-only payloads are opaque; the domain stores them verbatim.
      return payload as ProposalPayload;
    }
    default: {
      // change_kind is constrained to CHANGE_KINDS by the frozen input schema.
      throw new FathomValidationError(
        `unknown change_kind '${String(changeKind)}'`,
        "invalid_change_kind",
      );
    }
  }
}

/** Resolve the scenes directory: explicit option, FATHOM_SCENES_DIR, then ./scenes. */
function resolveScenesDir(options: CreateFathomMcpServerOptions = {}): string {
  return options.scenesDir ?? process.env.FATHOM_SCENES_DIR ?? "./scenes";
}

/**
 * Find a semantic element by id across the seven semantic collections. The
 * collection list is derived from the exported SEMANTIC_CATEGORIES so it can
 * never drift from the contract's category set.
 */
function findElementById(scene: Scene, elementId: string): SemanticElement | undefined {
  for (const category of SEMANTIC_CATEGORIES) {
    const collection = scene.semantic_layer[category] as SemanticElement[];
    const found = collection.find((element) => element.id === elementId);
    if (found) return found;
  }
  return undefined;
}

/**
 * v0.10 T1 (A2, corrected per review-f8b72b8c52a07b7e): the SURGICAL inverse
 * of one `_priority_set` board change — undoes ONLY what this call's
 * `setPriority` wrote, so a command-log failure compensates without reverting
 * concurrent writers' commits to other records (the whole-snapshot restore
 * this replaces lost them — a lost-update class). Branches: `prp:`
 * restore/remove the `proposal_priorities[]` entry; `hnd:` restore the
 * handoff's previous `priority`; `evt:` restore the event priority AND the
 * lazy-sweep expiries (batched -> expired, diffed from `current`/`next`).
 * The inverse clones the later (compensated) board and touches only this
 * call's records; a same-record conflict is inherent to latest-wins.
 */
function buildPrioritySetInverse(
  current: Board,
  next: Board,
  entityId: string,
): (board: Board) => Board {
  if (entityId.startsWith("prp:")) {
    const previous = (current.proposal_priorities ?? []).find(
      (entry) => entry.proposal_id === entityId,
    );
    const previousCopy = previous !== undefined ? structuredClone(previous) : undefined;
    return (board) => {
      const restored = structuredClone(board);
      const registry = restored.proposal_priorities;
      const index =
        registry === undefined
          ? -1
          : registry.findIndex((entry) => entry.proposal_id === entityId);
      if (previousCopy !== undefined) {
        // Restore the previous entry (re-setting replaces — latest wins).
        if (index >= 0) {
          registry![index] = previousCopy;
        } else if (registry !== undefined) {
          // v0.10 T6.1 (L10): the registry exists but no longer holds the
          // entity's entry — a concurrent writer removed exactly it. Restore
          // by APPEND (the pre-T6 `registry.push` semantics): the surgical
          // inverse undoes ONLY this call's change, so the other entities'
          // entries survive. Whole-array assignment here would clobber every
          // concurrent entry (the regression confirmed on cbdf3cd).
          registry.push(previousCopy);
        } else {
          restored.proposal_priorities = [previousCopy];
        }
      } else if (index >= 0) {
        // This call created the entry: remove it.
        registry!.splice(index, 1);
      }
      // No-op (previousCopy === undefined and index === -1): nothing to
      // remove — the board is returned untouched. The old `??=` materialized
      // an empty proposal_priorities array on this path (the v0.10 T6 nit);
      // the write is skipped when there is nothing to remove.
      return restored;
    };
  }
  if (entityId.startsWith("hnd:")) {
    const previousPriority = (current.handoffs ?? []).find(
      (handoff) => handoff.handoff_id === entityId,
    )?.priority;
    return (board) => {
      const restored = structuredClone(board);
      const target = (restored.handoffs ?? []).find(
        (handoff) => handoff.handoff_id === entityId,
      );
      if (target !== undefined) {
        if (previousPriority !== undefined) target.priority = previousPriority;
        else delete target.priority;
      }
      return restored;
    };
  }
  // evt: — the target event's priority AND the lazy-sweep expiries.
  const previousPriority = (current.events ?? []).find(
    (event) => event.event_id === entityId,
  )?.priority;
  const previousStateById = new Map(
    (current.events ?? []).map((event) => [event.event_id, event.state] as const),
  );
  const sweepExpiredIds = (next.events ?? [])
    .filter((event) => {
      const previousState = previousStateById.get(event.event_id);
      return previousState === "batched" && event.state === "expired";
    })
    .map((event) => event.event_id);
  return (board) => {
    const restored = structuredClone(board);
    const target = (restored.events ?? []).find(
      (event) => event.event_id === entityId,
    );
    if (target !== undefined) {
      if (previousPriority !== undefined) target.priority = previousPriority;
      else delete target.priority;
    }
    for (const eventId of sweepExpiredIds) {
      const swept = (restored.events ?? []).find(
        (event) => event.event_id === eventId,
      );
      // Index/target check (the prp:/hnd: discipline, v0.10 T6 nit): revert
      // the sweep expiry ONLY when the event is still present AND still in
      // the state this call's sweep produced ("expired"). A concurrently
      // removed event stays removed (never resurrected); a concurrently
      // transitioned event is not clobbered (the surgical-inverse discipline
      // — the inverse undoes ONLY this call's change).
      if (swept !== undefined && swept.state === "expired") {
        swept.state = previousStateById.get(eventId)!;
      }
    }
    return restored;
  };
}

// --- Factory ----------------------------------------------------------------

export function createFathomMcpServer(
  options: CreateFathomMcpServerOptions = {},
): McpServer {
  const scenesDir = resolveScenesDir(options);
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  /**
   * v0.5 (odd/tasks/fathom-core-v0.5.md): batch-version preconditions, checked
   * BEFORE the `_proposal_decide` decision commits. Returns the batch id when
   * a version should be recorded after the decision, otherwise undefined: the
   * proposal carries no batch_id, the batch holds no actions in the stored
   * scene (an unknown batch never anchors a version) or the space is not
   * present on the board (where the version anchors). A missing or unreadable
   * board is board-level bookkeeping, not an invariant failure: it skips the
   * version like every FathomStoreError, while any other read failure
   * propagates — before any write — so an invariant failure can never leave a
   * persisted decision reported as an error.
   */
  async function batchVersionPreconditions(
    spaceId: string,
    proposalId: string,
  ): Promise<string | undefined> {
    const scene = getScene(scenesDir, spaceId);
    const proposal = scene.semantic_layer.agent_actions.find(
      (action) => action.proposal_id === proposalId,
    );
    const batchId = proposal?.batch_id;
    if (batchId === undefined) {
      return undefined;
    }
    if (listBatch(scene, batchId).length === 0) {
      // Unknown batch: the stored scene holds no actions for it, so there is
      // nothing to anchor a version to.
      return undefined;
    }
    // The space must be on the board for a version to anchor; a board that
    // does not know the space is a board-level failure (best-effort, like a
    // missing board or lock contention), never a tool failure.
    try {
      const board = getBoard(scenesDir);
      if (!board.spaces.some((s) => s.space_id === spaceId)) {
        return undefined;
      }
    } catch (error) {
      if (error instanceof FathomStoreError) {
        return undefined;
      }
      throw error;
    }
    return batchId;
  }

  /**
   * ADR 0013 (v0.3 advisory): record the batch-anchored board version when a
   * `_proposal_decide` decision terminalized the last pending action of a
   * proposal batch. The version is anchored to the space's first active
   * branch; a space without any branch gets one created via `addBranch`
   * first, so `missing_branch` never leaks from the normal flow.
   *
   * v0.5 (odd/tasks/fathom-core-v0.5.md): the batch-version preconditions
   * (batch non-empty in the stored scene, space present on the board) are
   * checked by `batchVersionPreconditions` BEFORE the decision commits, so
   * this step only records the version. Best-effort by contract: the scene
   * decision that triggers this has already been committed, so a board-level
   * failure (no board document, lock contention) is reported as `undefined` —
   * no version recorded — instead of failing a tool whose primary effect
   * succeeded. Only `FathomStoreError` is absorbed: with the preconditions
   * checked up front, domain invariant errors (`FathomIntegrityError`,
   * `FathomProposalError`) cannot reach a committed decision and propagate as
   * tool errors instead of being silently swallowed.
   *
   * Backlog sweep T1 (odd/tasks/fathom-backlog-sweep.md S2 B1, INV-17): the
   * version's content snapshot is persisted in the same best-effort step —
   * the post-decision scene is the snapshot content, stored in the separate
   * `<scenesDir>/version-snapshots.json` store (board.json stays small). A
   * snapshot failure never fails the decision (the version is already
   * recorded); the version then carries no snapshot and a later restore fails
   * `version_snapshot_unavailable` (the documented pre-change-era behaviour).
   */
  async function recordBatchVersionForDecidedBatch(
    spaceId: string,
    batchId: string,
    actor: string,
    postDecisionScene: Scene,
  ): Promise<string | undefined> {
    try {
      let versionId: string | undefined;
      await updateBoard(scenesDir, (current) => {
        const before = new Set(current.versions.map((v) => v.version_id));
        let next = current;
        let branch = next.branches.find(
          (b) => b.space_id === spaceId && b.status === "active",
        );
        if (!branch) {
          next = addBranch(next, { space_id: spaceId, label: `Batch ${batchId}` });
          branch = next.branches.find(
            (b) => b.space_id === spaceId && b.status === "active",
          );
          if (!branch) {
            throw new FathomIntegrityError(
              `addBranch did not record a branch for space '${spaceId}'`,
              "internal",
            );
          }
        }
        next = recordBatchVersion(next, {
          space_id: spaceId,
          batch_id: batchId,
          actor,
          branch_id: branch.branch_id,
        });
        const created = next.versions.filter((v) => !before.has(v.version_id));
        if (created.length !== 1) {
          // Unreachable unless the domain regresses; v0.5 advisory: an
          // internal guard is an integrity error, never FathomValidationError.
          throw new FathomIntegrityError(
            `expected exactly one new version after recordBatchVersion, found ${created.length}`,
            "internal",
          );
        }
        versionId = created[0].version_id;
        return next;
      });
      if (versionId !== undefined) {
        // Backlog sweep T1 (INV-17) + R4-003: persist the content snapshot for
        // the version this call recorded. The scene is the POST-DECISION scene
        // threaded from the committed decision — NOT a later getScene re-read,
        // which a concurrent _version_restore committing in this window (between
        // the version record and the snapshot persistence) could overwrite with
        // restored content. Fully best-effort (R3-002): ANY failure of the
        // snapshot step — store-level (missing/corrupt-JSON store, lock
        // contention) or a domain malformation of the snapshot document
        // (invalid_version_snapshot) — is absorbed; the committed decision and
        // its reported version_id never turn into an error. A missing snapshot
        // keeps the documented version_snapshot_unavailable behaviour on a
        // later restore.
        try {
          saveVersionSnapshot(scenesDir, {
            version_id: versionId,
            space_id: spaceId,
            scene: postDecisionScene,
          });
        } catch {
          // best-effort (R3-002): no snapshot recorded for this version; a
          // later restore of it fails version_snapshot_unavailable — the
          // documented pre-change-era behaviour. The committed decision stays
          // committed and the version_id stays reported.
        }
      }
      return versionId;
    } catch (error) {
      // v0.5: only board-level store failures (board missing, lock contention)
      // stay best-effort; the preconditions were checked up front, so any
      // other error is a domain invariant regression that propagates as a tool
      // error instead of being silently swallowed.
      if (error instanceof FathomStoreError) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Shared command-log recording helper (the T1 `cmd:` grammar),
   * parameterized by the absorption policy the call site's discipline
   * requires:
   *
   * - `"best-effort"`: the mutation that triggers the record has already
   *   been committed, so a log store failure (missing/corrupt log, lock
   *   contention — `FathomStoreError`) is absorbed and reported as
   *   `undefined` (no command recorded) instead of failing a tool whose
   *   primary effect succeeded; any other error (a domain invariant
   *   regression) propagates as a tool error.
   * - `"strict"` (v0.10 T1 A2): the record is part of the committed unit —
   *   every error propagates so the caller compensates the board write and
   *   the failure path leaves state unchanged; success always carries the
   *   command_id.
   *
   * `spaceId` is passed through to `recordCommand` (`undefined` = a
   * board-level command: `recordCommand` treats an undefined `space_id`
   * identically to an absent one). The named recorders (`recordRoutineCommand`,
   * `recordOrgChartCommand`, `recordEventCommand`, ...) are thin adapters over
   * this helper — one absorption implementation, many documented call sites.
   */
  function recordCommandWithPolicy(
    kind: string,
    actor: string,
    payload: Record<string, unknown>,
    spaceId: string | undefined,
    policy: "strict",
  ): string;
  function recordCommandWithPolicy(
    kind: string,
    actor: string,
    payload: Record<string, unknown>,
    spaceId: string | undefined,
    policy: "best-effort",
  ): string | undefined;
  function recordCommandWithPolicy(
    kind: string,
    actor: string,
    payload: Record<string, unknown>,
    spaceId: string | undefined,
    policy: "best-effort" | "strict",
  ): string | undefined {
    if (policy === "strict") {
      const entry = recordCommand(scenesDir, { kind, actor, payload, space_id: spaceId });
      return entry.command_id;
    }
    try {
      const entry = recordCommand(scenesDir, { kind, actor, payload, space_id: spaceId });
      return entry.command_id;
    } catch (error) {
      // Best-effort: only log store failures stay absorbed (the triggering
      // mutation is already committed); anything else propagates as a tool
      // error.
      if (error instanceof FathomStoreError) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * v0.8 T2 (odd/tasks/fathom-core-v0.8.md): record the relation mutation of
   * an accepted/modified `relate`/`unrelate` decision in the append-only
   * command log (the T1 `cmd:` grammar: `cmd:relation-added` /
   * `cmd:relation-removed`). The relation id is derived from the committed
   * scene: for `relate`, the single relation the decision created (diffed
   * against the pre-decision ids — exactly one, the same internal-guard
   * discipline as the proposal-count guard); for `unrelate`, the applied
   * payload's relation_id. Best-effort by the batch-version discipline: the
   * scene decision that triggers this has already been committed, so a log
   * store failure (missing/corrupt log, lock contention) is reported as
   * `undefined` — no command recorded — instead of failing a tool whose
   * primary effect succeeded. Only `FathomStoreError` is absorbed; a domain
   * invariant regression propagates as a tool error.
   */
  function recordRelationCommandForDecidedProposal(
    spaceId: string,
    proposal: AgentActionElement,
    result: Scene,
    beforeRelationIds: Set<string>,
    actor: string,
  ): string | undefined {
    const kind = proposal.change_kind === "relate" ? "cmd:relation-added" : "cmd:relation-removed";
    let payload: Record<string, unknown>;
    if (proposal.change_kind === "relate") {
      const added = result.semantic_layer.relations.filter(
        (relation) => !beforeRelationIds.has(relation.relation_id),
      );
      if (added.length !== 1) {
        // Unreachable unless the domain regresses; v0.5 advisory: an internal
        // guard is an integrity error, never FathomValidationError.
        throw new FathomIntegrityError(
          `expected exactly one new relation after a relate decision, found ${added.length}`,
          "internal",
        );
      }
      const relation = added[0];
      payload = {
        relation_id: relation.relation_id,
        rel_type: relation.rel_type,
        source: relation.source,
        target: relation.target,
      };
    } else {
      const relationId = (proposal.payload as ProposalPayloadUnrelate | undefined)?.relation_id;
      if (typeof relationId !== "string" || relationId === "") {
        throw new FathomIntegrityError(
          `unrelate decision '${proposal.proposal_id}' carries no relation_id payload`,
          "internal",
        );
      }
      payload = { relation_id: relationId };
    }
    return recordCommandWithPolicy(kind, actor, payload, spaceId, "best-effort");
  }

  /**
   * v0.9 T4: record a routine-lifecycle / REM mutation in the append-only
   * command log (the T1 `cmd:` grammar: cmd:routine-promoted /
   * cmd:routine-demoted / cmd:log-compacted). Board-level (no space_id — the
   * routine ledger and the log retention are workspace state, the
   * cmd:priority-set precedent). Best-effort by the T2/T3 relation-command
   * discipline: the mutation that triggers this has already been committed,
   * so a log store failure (missing/corrupt log, lock contention) is reported
   * as `undefined` — no command recorded — instead of failing a tool whose
   * primary effect succeeded. Only `FathomStoreError` is absorbed; a domain
   * invariant regression propagates as a tool error. (The _proposal_decide
   * observation path isolates ALL errors around this call — v0.10 T1 A4.)
   */
  function recordRoutineCommand(
    kind: string,
    actor: string,
    payload: Record<string, unknown>,
  ): string | undefined {
    return recordCommandWithPolicy(kind, actor, payload, undefined, "best-effort");
  }

  /**
   * v0.9 T4 (odd/tasks/fathom-core-v0.9.md): the MAGMA pattern absorbed —
   * recurring proposal patterns become draft routines promoted after two
   * successful applications. An accepted/modified decision is a successful
   * application: observe the proposal's edit shape in the board-side routine
   * ledger (`observeRoutineSuccess` births the draft on the first success and
   * promotes it at the threshold — the crossing rule). Best-effort side
   * effect: the scene decision that triggers this has already been committed,
   * so the observation must never fail the tool. v0.10 T1 (A4): ALL
   * observation errors are isolated (a store failure, a domain invariant on
   * an invalid board document, or a regression) — previously only
   * `FathomStoreError` was absorbed and any other throw failed the tool AFTER
   * the decision committed. The decision output shape is unchanged; the
   * routine state is read via _routine_list/_board_get.
   */
  async function observeRoutineForDecidedProposal(
    proposal: AgentActionElement,
  ): Promise<RoutineObservation | undefined> {
    const patternKey = routinePatternKeyForProposal(proposal);
    try {
      let observation: RoutineObservation | undefined;
      await updateBoard(scenesDir, (current) => {
        const result = observeRoutineSuccess(current, { pattern_key: patternKey });
        observation = result;
        return result.board;
      });
      return observation;
    } catch {
      // v0.10 T1 (A4): the observation is a best-effort side effect AFTER the
      // decision committed — ANY error is isolated so a throwing observation
      // can never fail the tool after the decision committed.
      return undefined;
    }
  }

  /**
   * Lluvia delivery (Gap 1, odd/tasks/fathom-lluvia-delivery.md T2): the
   * best-effort variant_request delivery linkage — when a committed
   * proposal's origin matches a board session that carries a variant_request
   * (the documented origin-matching convention, originMatchesSession), the
   * proposal id is appended to the request's additive proposal_ids ledger
   * (`markVariantRequestDelivered`). Best-effort side effect (the
   * observeRoutineForDecidedProposal precedent): the proposal has already
   * committed, so ANY miss or failure here is isolated and NEVER fails the
   * propose. A cheap board read short-circuits the common case (no matching
   * session -> no board write at all).
   */
  async function linkProposalToVariantRequest(origin: string, proposalId: string): Promise<void> {
    try {
      const board = getBoard(scenesDir);
      const session = board.work_sessions.find((s) => originMatchesSession(origin, s));
      if (!session) return; // no matching session: nothing to link, no board write
      await updateBoard(scenesDir, (current) =>
        markVariantRequestDelivered(current, session.session_id, [proposalId]),
      );
    } catch {
      // Best-effort: the linkage is a delivery ledger, never a gate — the
      // proposal commit is never failed or undone by it.
    }
  }

  // Resource: fathom://scene/{space_id}
  server.registerResource(
    "scene",
    new ResourceTemplate(SCENE_RESOURCE_URI_TEMPLATE, {
      list: () => {
        let fileNames: string[] = [];
        try {
          fileNames = readdirSync(scenesDir);
        } catch {
          // A missing/ unreadable scenesDir simply lists nothing.
          fileNames = [];
        }
        const resources: { uri: string; name: string; mimeType: string }[] = [];
        for (const name of fileNames) {
          if (!name.endsWith(".json")) continue;
          let spaceId: string;
          try {
            // decodeURIComponent throws on a malformed percent-escaped filename;
            // a single bad entry must never fail the whole listing.
            spaceId = decodeURIComponent(basename(name, ".json"));
          } catch {
            continue;
          }
          // Skip pattern-invalid ids: the read path would reject them anyway.
          if (!SPACE_ID_PATTERN.test(spaceId)) continue;
          resources.push({
            uri: `${SCENE_RESOURCE_URI_TEMPLATE.replace("{space_id}", spaceId)}`,
            name: spaceId,
            mimeType: "application/json",
          });
        }
        return { resources };
      },
    }),
    {
      description: "A FATHOM scene as JSON (contract v0.3: two layers, seven categories).",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const spaceId = variables.space_id;
      if (typeof spaceId !== "string" || !SPACE_ID_PATTERN.test(spaceId)) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `invalid_input: invalid space_id '${String(spaceId)}' (expected page:<slug> or xspace:<slug>)`,
        );
      }
      try {
        const scene = getScene(scenesDir, spaceId);
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: JSON.stringify(scene, null, 2),
            },
          ],
        };
      } catch (error) {
        if (error instanceof FathomError) {
          throw new McpError(ErrorCode.InvalidParams, `${error.code}: ${error.message}`);
        }
        throw error;
      }
    },
  );

  // Resource: fathom://board (the board document; v0.3)
  server.registerResource(
    "board",
    BOARD_RESOURCE_URI,
    {
      description:
        "The FATHOM board document (board.json, contract v0.3): spaces, derivation links, branches, versions, harness adapters, work sessions, agent contexts and results.",
      mimeType: "application/json",
    },
    async (uri) => {
      try {
        const board = getBoard(scenesDir);
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: JSON.stringify(board, null, 2),
            },
          ],
        };
      } catch (error) {
        // A missing board is an MCP error, never a crash; same mapping as the
        // scene resource (typed code + message in an InvalidParams error).
        if (error instanceof FathomError) {
          throw new McpError(ErrorCode.InvalidParams, `${error.code}: ${error.message}`);
        }
        throw error;
      }
    },
  );

  // Tool: _scene_get
  server.registerTool(
    "_scene_get",
    {
      title: "Get scene",
      description:
        "Read a FATHOM scene by space_id and return it as JSON (validated via the scene contract).",
      inputSchema: {
        space_id: z.string().describe("Scene space id, e.g. `page:<slug>` or `xspace:<slug>`."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        return ok(getScene(scenesDir, args.space_id));
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _scene_validate
  server.registerTool(
    "_scene_validate",
    {
      title: "Validate scene",
      description:
        "Validate an arbitrary scene JSON object against contract v0.7.0 (frozen scene contract v0.7). Returns { valid, errors: [{ path, message }] }; never throws for invalid scenes.",
      inputSchema: {
        scene: z
          .unknown()
          .describe("A scene JSON object to validate against the frozen v0.3 contract."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        return ok(validateScene(args.scene));
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _scene_propose (ADR 0005: pending proposals never mutate content)
  server.registerTool(
    "_scene_propose",
    {
      title: "Propose a scene change",
      description:
        "Append a pending agent_action proposal to a scene. Never mutates scene content; only a human decision via _proposal_decide applies it. v0.3: optional batch_id groups proposals decided as one unit (ADR 0013), optional variants carry a candidate set of 2..5 alternative payloads (ADR 0014 — an accepted/modified decision must then carry selected_variant) and optional source_comment_id records the comment the proposal originates from. Payload shape depends on change_kind (create/modify/connect/discard are applied on acceptance; integrate/derive_space/discard_branch are board-level: acceptance routes through the board appliers via board_level_apply_required; split/merge are recorded but unsupported; relate/unrelate (v0.8 T2) carry typed relation edits — rel_type grammar rel:<slug>, living endpoints for relate, a known relation_id for unrelate — applied scene-pure on acceptance and recorded in the command log; the 0.7.0 UI skeleton kinds ui_surface_add/ui_surface_replace/ui_surface_discard/ui_style_set (ADR 0016) are applied scene-pure on acceptance, with no new command-log kind). v0.9 T1: the appended proposal record carries the additive optional provenance_trace stamped from the acting context (a session origin stamps `session`; any other origin stamps the proposal act itself).",
      inputSchema: {
        space_id: z.string().describe("Scene space id."),
        change_kind: z
          .enum([...CHANGE_KINDS])
          .describe("Kind of change the proposal requests."),
        target: z.string().describe("What the proposal affects (element key, id or free description)."),
        preview: z.string().describe("Human-readable preview shown before the decision."),
        origin: z.string().describe("Agent, session or harness adapter that originated the proposal."),
        payload: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Change payload; validated at propose time against change_kind."),
        batch_id: z
          .string()
          .optional()
          .describe(
            `Proposal batch (ADR 0013): groups proposals decided as one unit (grammar ${BATCH_ID_GRAMMAR}); invalid grammar errors invalid_batch_id.`,
          ),
        variants: z
          .array(
            z.object({
              variant_id: z.string(),
              label: z.string(),
              // v0.5: the boundary validates the entry ENVELOPE only; the
              // payload shape belongs to the domain, which validates it per
              // change_kind (the boundary is never stricter than the domain).
              payload: z.unknown(),
            }),
          )
          .optional()
          .describe(
            "Candidate set (ADR 0014): 2..5 entries { variant_id, label, payload }; an accepted/modified decision must carry selected_variant. The boundary validates the entry envelope; the domain validates the payload shape per change_kind and the candidate-set rules (count 2..5, unique ids — invalid_input / invalid_variant / invalid_payload).",
          ),
        source_comment_id: z
          .string()
          .optional()
          .describe(
            "Comment the proposal originates from (ADR 0014); an element id (el:<slug>).",
          ),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        // Validate the payload against the variant schema for this change_kind
        // before touching the filesystem; malformed payloads are rejected here.
        const validatedPayload =
          args.payload !== undefined
            ? validatePayloadForKind(args.change_kind, args.payload)
            : undefined;
        let createdProposalId = "";
        let createdState: ProposalState = "pending";
        await updateScene(scenesDir, args.space_id, (scene) => {
          const before = new Set(scene.semantic_layer.agent_actions.map((a) => a.proposal_id));
          const next = proposeAction(scene, {
            change_kind: args.change_kind,
            target: args.target,
            preview: args.preview,
            origin: args.origin,
            ...(validatedPayload !== undefined ? { payload: validatedPayload } : {}),
            ...(args.batch_id !== undefined ? { batch_id: args.batch_id } : {}),
            // v0.5: the named adapter carries the boundary→domain cast; the
            // domain re-validates the full candidate set (count 2..5, unique
            // ids, per-change_kind payloads) and throws typed errors for every
            // violation.
            ...(args.variants !== undefined
              ? { variants: toAgentActionVariants(args.variants) }
              : {}),
            ...(args.source_comment_id !== undefined
              ? { source_comment_id: args.source_comment_id }
              : {}),
          });
          // Invariant: proposeAction appends exactly one NEW pending agent_action
          // and never touches existing elements. Asserting count === 1 (and that
          // it is pending) turns a domain regression into a typed error instead
          // of silently guessing which action was created.
          const added = next.semantic_layer.agent_actions.filter(
            (action) => !before.has(action.proposal_id),
          );
          if (added.length !== 1) {
            throw new FathomProposalError(
              `expected exactly one new proposal after _scene_propose, found ${added.length}`,
              "internal",
            );
          }
          const created = added[0];
          if (created.state !== "pending") {
            throw new FathomProposalError(
              `new proposal '${created.proposal_id}' is '${created.state}', expected 'pending'`,
              "internal",
            );
          }
          // v0.9 T1: stamp the proposal record's provenance trace from the
          // acting context (session origin -> session; otherwise the proposal
          // act itself is the anchor).
          stampProposalRecordTrace(created);
          createdProposalId = created.proposal_id;
          createdState = created.state;
          return next;
        });
        // Lluvia delivery (Gap 1): best-effort variant_request linkage — if
        // the proposal's origin matches a board session that carries a
        // variant_request, record the delivered proposal id on the request
        // (the documented origin-matching convention, originMatchesSession).
        // Best-effort (the routine-observation precedent): the proposal has
        // already committed, so any miss or failure never fails the propose.
        await linkProposalToVariantRequest(args.origin, createdProposalId);
        return ok({
          proposal_id: createdProposalId,
          state: createdState,
          change_kind: args.change_kind,
          target: args.target,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _comment_propose (ADR 0014: comment -> proposal)
  server.registerTool(
    "_comment_propose",
    {
      title: "Propose a change from a comment",
      description:
        "Create a pending agent_action proposal from an existing scene comment (ADR 0014 comment -> proposal): the target derives from the comment anchor (its element key when it has one, otherwise its element id), the proposal carries source_comment_id and the decision stays human as always. Never mutates scene content beyond appending the pending proposal.",
      inputSchema: {
        space_id: z.string().describe("Scene space id."),
        comment_id: z
          .string()
          .describe("The el: id of the comment the proposal originates from (must exist in the scene)."),
        change_kind: z
          .enum([...CHANGE_KINDS])
          .describe("Kind of change the comment proposes."),
        payload: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Change payload; validated at propose time against change_kind."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        // Boundary payload validation (invalid_payload) before any write,
        // mirroring _scene_propose.
        const validatedPayload =
          args.payload !== undefined
            ? validatePayloadForKind(args.change_kind, args.payload)
            : undefined;
        let createdProposalId = "";
        let createdState: ProposalState = "pending";
        await updateScene(scenesDir, args.space_id, (scene) => {
          const before = new Set(scene.semantic_layer.agent_actions.map((a) => a.proposal_id));
          const next = proposalFromComment(scene, {
            comment_id: args.comment_id,
            change_kind: args.change_kind,
            ...(validatedPayload !== undefined ? { payload: validatedPayload } : {}),
          });
          // Invariant: proposalFromComment appends exactly one NEW pending
          // agent_action carrying source_comment_id === comment_id.
          const added = next.semantic_layer.agent_actions.filter(
            (action) => !before.has(action.proposal_id),
          );
          if (added.length !== 1) {
            throw new FathomProposalError(
              `expected exactly one new proposal after _comment_propose, found ${added.length}`,
              "internal",
            );
          }
          const created = added[0];
          if (created.state !== "pending") {
            throw new FathomProposalError(
              `new proposal '${created.proposal_id}' is '${created.state}', expected 'pending'`,
              "internal",
            );
          }
          if (created.source_comment_id !== args.comment_id) {
            throw new FathomProposalError(
              `new proposal '${created.proposal_id}' lost its source_comment_id`,
              "internal",
            );
          }
          // v0.9 T1: stamp the proposal record's provenance trace (the
          // comment origin is not a session id: the proposal act is the anchor).
          stampProposalRecordTrace(created);
          createdProposalId = created.proposal_id;
          createdState = created.state;
          return next;
        });
        return ok({
          proposal_id: createdProposalId,
          state: createdState,
          source_comment_id: args.comment_id,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  /**
   * The command-log actor convention, shared by every human-actor tool: the
   * `actor` argument must be a non-empty string (the runtime cannot verify
   * human vs agent identity — the documented MCP limitation). Throws the
   * typed `invalid_input` FathomValidationError on a blank or non-string
   * actor. `context` appends the tool-specific parenthetical to the message
   * (e.g. "only a human promotes relations"); the exact per-tool message is
   * unchanged.
   */
  function requireActor(actor: unknown, context?: string): void {
    if (typeof actor !== "string" || actor.trim() === "") {
      const suffix = context === undefined ? "" : ` (${context})`;
      throw new FathomValidationError(`actor must be a non-empty string${suffix}`, "invalid_input");
    }
  }

  // Tool: _proposal_decide (human actor only reaches terminal states)
  server.registerTool(
    "_proposal_decide",
    {
      title: "Decide a proposal",
      description:
        "Resolve a pending proposal with a human decision: accepted/modified apply the proposed change, rejected leaves content untouched but records the decision. v0.3: on proposals carrying variants, an accepted/modified decision must carry selected_variant (ADR 0014 — its payload is applied and the remaining candidates discarded). Board-level kinds (integrate/derive_space/discard_branch) cannot be applied scene-pure and error board_level_apply_required. v0.8 T2: an accepted/modified relate/unrelate decision applies the relation edit and records it in the append-only command log (cmd:relation-added / cmd:relation-removed), reported as command_id. `actor` must be a non-empty string; the runtime cannot verify human vs agent identity. When the decision terminalizes the last pending action of a proposal batch (ADR 0013), a board version is recorded and reported as version_id. v0.9 T1: an accepted/modified decision stamps the additive optional provenance_trace on every record it created or modified (the proposal is the acting context; a rejected decision stamps nothing). v0.9 T4: an accepted/modified decision also observes the proposal's edit shape in the board-side routine ledger (the MAGMA pattern absorbed — recurring patterns become draft routines promoted after two successes; a promotion is recorded as cmd:routine-promoted). The observation is a best-effort board side effect — the output shape is unchanged and the routine state is read via _routine_list/_board_get. Returns the resulting proposal state and decision record.",
      inputSchema: {
        space_id: z.string().describe("Scene space id."),
        proposal_id: z.string().describe("The `prp:` id returned by _scene_propose."),
        outcome: z
          .enum(["accepted", "modified", "rejected"])
          .describe("Human outcome for the proposal."),
        actor: z.string().describe("Human actor driving the terminal decision."),
        rationale: z.string().optional().describe("Optional human rationale, recorded with the decision."),
        patch: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("For outcome `modified`: element patch merged over the proposal payload patch."),
        selected_variant: z
          .string()
          .optional()
          .describe(
            "ADR 0014: on a proposal with variants, the variant_id whose payload is applied (required for accepted/modified; ignored otherwise).",
          ),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        // `actor` is a required non-empty string, but the runtime cannot verify
        // whether the actor is a human or an agent (the MCP transport carries no
        // identity channel). The decision record trusts the supplied actor
        // string; this is a documented constraint of the MCP surface, not a new
        // field or tool.
        requireActor(args.actor);
        // Validate the decision patch (ElementPatch shape) before any write.
        let validatedPatch: ElementPatch | undefined;
        if (args.patch !== undefined) {
          const patchCheck = ElementPatchSchema.safeParse(args.patch);
          if (!patchCheck.success) {
            throw new FathomValidationError(
              `invalid patch: ${zodIssueDetail(patchCheck.error)}`,
              "invalid_payload",
            );
          }
          validatedPatch = patchCheck.data;
        }
        // v0.5 (odd/tasks/fathom-core-v0.5.md): the batch-version preconditions
        // are checked BEFORE the decision commits, so an invariant failure can
        // never leave a persisted decision reported as an error: a failing
        // precondition simply skips the version bookkeeping, and a non-store
        // read failure fails the tool before any write.
        const batchIdForVersion = await batchVersionPreconditions(
          args.space_id,
          args.proposal_id,
        );
        // v0.8 T2: capture the relation ids present BEFORE the decision so
        // the command log can report the exact relation a `relate` decision
        // created (the same diff discipline as the proposal-count guard).
        const beforeRelationIds = new Set<string>();
        // v0.9 T1: snapshot the element state BEFORE the decision so the
        // provenance stamp can diff what the decision created or modified
        // (new element ids and changed updated_at — the same diff discipline
        // as the relation-command capture).
        const beforeElementState = new Map<string, string | undefined>();
        const result = await updateScene(scenesDir, args.space_id, (scene) => {
          for (const relation of scene.semantic_layer.relations) {
            beforeRelationIds.add(relation.relation_id);
          }
          for (const element of allElements(scene)) {
            beforeElementState.set(element.id, element.updated_at);
          }
          const next = decideProposal(scene, {
            proposal_id: args.proposal_id,
            outcome: args.outcome,
            actor: args.actor,
            ...(args.rationale !== undefined ? { rationale: args.rationale } : {}),
            ...(validatedPatch !== undefined ? { patch: validatedPatch } : {}),
            // ADR 0014: forwarded to decideProposal, which requires it on
            // accepted/modified decisions carrying variants and ignores it
            // otherwise (invalid_input / invalid_variant from the domain).
            ...(args.selected_variant !== undefined
              ? { selected_variant: args.selected_variant }
              : {}),
          });
          // v0.9 T1: an accepted/modified decision stamps the decided
          // proposal's provenance trace on every record it created or
          // modified (the proposal is the acting context). The proposal
          // record itself keeps the trace _scene_propose stamped at proposal
          // time; a rejected decision applies nothing, so the diff is empty.
          if (args.outcome !== "rejected") {
            for (const element of allElements(next)) {
              // v0.10 T4 (D7): the decided proposal's own record is excluded
              // from its own decision diff — it keeps the trace _scene_propose
              // stamped at proposal time (the comment above). decideProposal
              // never touches the record's updated_at, so the guard below
              // already excludes it; the carve-out makes the documented
              // invariant explicit (the record is never a changed element of
              // its own decision).
              if (
                element.category === "agent_actions" &&
                element.proposal_id === args.proposal_id
              ) {
                continue;
              }
              if (
                !beforeElementState.has(element.id) ||
                beforeElementState.get(element.id) !== element.updated_at
              ) {
                element.provenance_trace = proposalProvenanceTrace(args.proposal_id);
              }
            }
            for (const relation of next.semantic_layer.relations) {
              if (!beforeRelationIds.has(relation.relation_id)) {
                relation.provenance_trace = proposalProvenanceTrace(args.proposal_id);
              }
            }
          }
          return next;
        });
        const proposal = result.semantic_layer.agent_actions.find(
          (action) => action.proposal_id === args.proposal_id,
        );
        if (!proposal) {
          throw new FathomProposalError(
            `proposal '${args.proposal_id}' disappeared after the decision`,
            "unknown_proposal",
          );
        }
        const body: {
          proposal_id: string;
          state: ProposalState;
          decision: unknown;
          version_id?: string;
          /** v0.8 T2: command log entry recorded for a relation decision. */
          command_id?: string;
        } = {
          proposal_id: proposal.proposal_id,
          state: proposal.state,
          decision: proposal.decision,
        };
        // v0.8 T2 (odd/tasks/fathom-core-v0.8.md): relation edits reach scene
        // content only through this proposal→decision flow; record the
        // mutation in the append-only command log on the accepted/modified
        // path — the same place the batch-anchored version is recorded.
        if (
          args.outcome !== "rejected" &&
          (proposal.change_kind === "relate" || proposal.change_kind === "unrelate")
        ) {
          const commandId = recordRelationCommandForDecidedProposal(
            args.space_id,
            proposal,
            result,
            beforeRelationIds,
            args.actor,
          );
          if (commandId !== undefined) {
            body.command_id = commandId;
          }
        }
        // v0.9 T4 (odd/tasks/fathom-core-v0.9.md): the MAGMA pattern absorbed
        // — recurring proposal patterns become draft routines promoted after
        // two successful applications. An accepted/modified decision is a
        // successful application: observe the proposal's edit shape in the
        // board-side routine ledger (best-effort — the decision output shape
        // is unchanged; the routine state is read via _routine_list/_board_get).
        // A promotion is a state transition recorded in the command log
        // (cmd:routine-promoted, the T1 `cmd:` grammar; the command_id is not
        // reported — the frozen output shape stays, the log is the audit).
        if (args.outcome !== "rejected") {
          const observation = await observeRoutineForDecidedProposal(proposal);
          if (observation?.promoted) {
            try {
              recordRoutineCommand("cmd:routine-promoted", args.actor, {
                routine_id: observation.routine.routine_id,
                pattern_key: observation.routine.pattern_key,
                success_count: observation.routine.success_count,
                state: "active",
              });
            } catch {
              // v0.10 T1 (A4): the promotion recording is part of the
              // best-effort observation path — after the committed decision
              // it never fails the tool (the log is the audit; the routine
              // state is read via _routine_list/_board_get).
            }
          }
        }
        // ADR 0013 (v0.3 advisory) + v0.5: the preconditions were checked
        // before the decision committed (batchVersionPreconditions); when this
        // decision terminalized the last pending action of that batch, record
        // the batch-anchored board version. Best-effort: the scene decision is
        // already committed and only FathomStoreError is absorbed.
        if (batchIdForVersion !== undefined) {
          const pendingLeft = result.semantic_layer.agent_actions.filter(
            (action) => action.batch_id === batchIdForVersion && action.state === "pending",
          ).length;
          if (pendingLeft === 0) {
            const versionId = await recordBatchVersionForDecidedBatch(
              args.space_id,
              batchIdForVersion,
              args.actor,
              result,
            );
            if (versionId !== undefined) {
              body.version_id = versionId;
            }
          }
        }
        return ok(body);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _key_resolve (ADR 0010)
  server.registerTool(
    "_key_resolve",
    {
      title: "Resolve an element key",
      description:
        "Resolve a stable element key (case-insensitive) to its element and append-only alias history. Retired keys resolve with retired:true.",
      inputSchema: {
        space_id: z.string().describe("Scene space id."),
        key: z.string().describe("Element key, e.g. `A1` (grammar ^[A-Z]{1,2}[0-9]{1,4}$)."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        const scene = getScene(scenesDir, args.space_id);
        const resolution = resolveKey(scene, args.key);
        const aliases = aliasesFor(scene, args.key);
        const element =
          resolution.found && resolution.element_id
            ? (findElementById(scene, resolution.element_id) ?? null)
            : null;
        return ok({ ...resolution, aliases, element });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _scene_search (ADR 0012 spike 1: directed read, no scene dump)
  server.registerTool(
    "_scene_search",
    {
      title: "Search scene elements",
      description:
        "Directed read over a scene: returns { matches: [{ id, key?, category, semantic_type, title }] } for the semantic elements matching ALL provided criteria, without the visual layer and without dumping the whole scene. `query` is a case-insensitive substring match on the element title or semantic_type; `key` resolves case-insensitively through the core key resolution (living elements, tombstones and alias history included — an unresolvable key matches nothing, a malformed or ambiguous key errors through the key grammar); `category` filters by semantic category (one of the seven, invalid_input otherwise). v0.3: `limit` (integer 1..500) truncates the matches after filtering and the result reports `truncated: true` when matches were dropped; invalid limits error invalid_input. Absent criteria match all elements; an empty query matches all. Never mutates anything.",
      inputSchema: {
        space_id: z.string().describe("Scene space id, e.g. `page:<slug>` or `xspace:<slug>`."),
        query: z
          .string()
          .optional()
          .describe("Case-insensitive substring matched against the element title or semantic_type."),
        key: z
          .string()
          .optional()
          .describe(
            "Element key (grammar ^[A-Z]{1,2}[0-9]{1,4}$), resolved case-insensitively with aliases and tombstones.",
          ),
        category: z
          .string()
          .optional()
          .describe("Semantic category to filter by (one of the seven SEMANTIC_CATEGORIES)."),
        limit: z
          .number()
          .optional()
          .describe(
            `Maximum number of matches returned (integer ${SEARCH_LIMIT_MIN}..${SEARCH_LIMIT_MAX}); matches truncate after filtering. Absent: all matches.`,
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        // category is validated against the frozen category set inside the
        // handler (domain envelope `invalid_input`), not through a zod enum:
        // callers react to the typed code, like every other boundary rule.
        if (
          args.category !== undefined &&
          !(SEMANTIC_CATEGORIES as readonly string[]).includes(args.category)
        ) {
          throw new FathomValidationError(
            `invalid category '${args.category}' (expected one of: ${SEMANTIC_CATEGORIES.join(", ")})`,
            "invalid_input",
          );
        }
        // v0.3: limit is an integer SEARCH_LIMIT_MIN..SEARCH_LIMIT_MAX
        // (frozen); invalid values are a domain invalid_input error, validated
        // before any filesystem access.
        if (
          args.limit !== undefined &&
          (!Number.isInteger(args.limit) || args.limit < SEARCH_LIMIT_MIN || args.limit > SEARCH_LIMIT_MAX)
        ) {
          throw new FathomValidationError(
            `invalid limit '${args.limit}' (expected an integer between ${SEARCH_LIMIT_MIN} and ${SEARCH_LIMIT_MAX})`,
            "invalid_input",
          );
        }
        const scene = getScene(scenesDir, args.space_id);
        // Key filter: the core key resolution (case-insensitive, tombstones and
        // alias history included). A key that was provided but does not resolve
        // matches nothing — the documented empty result, never the unfiltered
        // element list (review-9c8bd9c89822a087); a malformed or ambiguous key
        // throws its typed FathomKeyError through fail(). Retired keys resolve
        // as found (tombstone/alias element_id) and filter like any other key.
        let keyTargetId: string | undefined;
        if (args.key !== undefined) {
          const resolution = resolveKey(scene, args.key);
          if (!resolution.found || resolution.element_id === undefined) {
            return ok({ matches: [] });
          }
          keyTargetId = resolution.element_id;
        }
        const query = args.query !== undefined ? args.query.toLowerCase() : undefined;
        const matches: {
          id: string;
          key?: string;
          category: string;
          semantic_type: string;
          title: string;
        }[] = [];
        for (const category of SEMANTIC_CATEGORIES) {
          const collection = scene.semantic_layer[category] as SemanticElement[];
          for (const element of collection) {
            if (keyTargetId !== undefined && element.id !== keyTargetId) continue;
            if (args.category !== undefined && element.category !== args.category) continue;
            if (query !== undefined) {
              const matchesQuery =
                element.title.toLowerCase().includes(query) ||
                element.semantic_type.toLowerCase().includes(query);
              if (!matchesQuery) continue;
            }
            // Semantic identity only: never geometry, coordinates, styles or
            // any other visual_layer field (the summaries are the whole result).
            matches.push({
              id: element.id,
              ...(element.key !== undefined ? { key: element.key } : {}),
              category: element.category,
              semantic_type: element.semantic_type,
              title: element.title,
            });
          }
        }
        // v0.3: when limit is present, truncate AFTER filtering; the result
        // reports `truncated: true` only when matches were actually dropped.
        const out = args.limit !== undefined ? matches.slice(0, args.limit) : matches;
        const truncated = args.limit !== undefined && matches.length > args.limit;
        return ok(truncated ? { matches: out, truncated: true } : { matches: out });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _batch_list (ADR 0013: read-only listing of a proposal batch)
  server.registerTool(
    "_batch_list",
    {
      title: "List a proposal batch",
      description:
        "Read-only listing of one proposal batch (ADR 0013): every agent_action carrying the batch_id, across states (pending, accepted, modified, rejected), as summaries { id, change_kind, state, target, preview, origin, batch_id }. Lluvia delivery (additive, output-only): candidate-set actions additionally report `variants` (every candidate {variant_id, label} while pending or rejected; on decided actions reconstructed from the decision record as the selected candidate {variant_id, selected: true} plus the considered-but-rejected {variant_id, label, selected: false}) and `decision` ({outcome, actor, selected_variant?, rejected_variant_ids?}); summaries never expose payloads. Never mutates anything.",
      inputSchema: {
        space_id: z.string().describe("Scene space id."),
        batch_id: z
          .string()
          .describe(`The btc: batch id (grammar ${BATCH_ID_GRAMMAR}).`),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        // listBatch validates the batch_id grammar (invalid_batch_id) and
        // reads the stored scene; the summaries never expose payloads.
        const scene = getScene(scenesDir, args.space_id);
        const actions = listBatch(scene, args.batch_id);
        return ok({
          batch_id: args.batch_id,
          actions: actions.map((action) => ({
            id: action.id,
            change_kind: action.change_kind,
            state: action.state,
            target: action.target,
            preview: action.preview,
            origin: action.origin,
            // v0.4: each summary reports the action's OWN batch_id from the
            // listBatch result, never the request echo. v0.7d (advisory
            // R3-batch-list-cast): the guard proves the stored id equals the
            // requested one — listBatch filters by batch_id — and narrows it
            // to string, so no cast can silently emit undefined.
            batch_id: requireStoredBatchId(action, args.batch_id),
            // Lluvia delivery (Gap 4, additive): candidate-set review fields
            // for actions with candidate history; no additive keys otherwise.
            ...batchReviewExtras(action),
          })),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _inbox_list (v0.6 Agent Inbox: the board-wide decision queue)
  server.registerTool(
    "_inbox_list",
    {
      title: "List the agent inbox",
      description:
        "Read-only board-wide decision queue (v0.6 Agent Inbox): aggregates everything that needs a human decision — pending proposals from every space's scene, sessions in awaiting_input with their open question, returned results not yet decided, and (v0.8 T4) open high-severity board events. Each item carries kind, space_id/session_id, id, preview (proposal preview / question prompt / result summary / event summary), origin (proposal origin / the session's harness adapter / the event's publishing adapter) and queue age from the stored timestamp (proposal created_at / question asked_at / result recorded_at / event published_at; stored results predating the additive recorded_at field report queued_age_ms null, never a guess). v0.8 T4 (additive): the `event` item kind — open high-severity events from the tiered event channel join the queue with their age (low/medium events batch into _board_pulse and never surface here); the space_id filter narrows events by their optional space_id (an event without one is excluded under a filter); totals gain the additive `events` key and `total` counts the four kinds. Items are ordered oldest-first; `limit` (integer 1..500, default 100) truncates after aggregation and the result reports truncated: true when items were dropped; totals count the full queue per kind. Never mutates anything.",
      inputSchema: {
        space_id: z
          .string()
          .optional()
          .describe(
            "Optional space filter: proposals of that space, sessions and results originating from it.",
          ),
        limit: z
          .number()
          .optional()
          .describe(
            `Maximum number of items returned (integer ${INBOX_LIMIT_MIN}..${INBOX_LIMIT_MAX}); items truncate after aggregation. Absent: ${INBOX_LIMIT_DEFAULT}.`,
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        // The space_id grammar is validated at the boundary before any read
        // (the frozen convention); the limit bounds are validated by the
        // domain (listInbox) before any filesystem access.
        if (args.space_id !== undefined) {
          assertValidSpaceId(args.space_id);
        }
        return ok(
          listInbox(scenesDir, {
            ...(args.space_id !== undefined ? { space_id: args.space_id } : {}),
            ...(args.limit !== undefined ? { limit: args.limit } : {}),
          }),
        );
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _board_pulse (v0.6 T4: the control surface — draft vs applied)
  server.registerTool(
    "_board_pulse",
    {
      title: "Read the board pulse",
      description:
        "Read the board's live control-surface state (v0.6 T4): one row per space on the board separating the DRAFT — what is revisable and awaiting a human decision or still live: pending proposals, active sessions (requested/running/awaiting_input) with their state, steering queue depth, the open question while awaiting_input and variant-request presence, and returned results not yet decided — from the APPLIED effect: decided proposals (accepted/modified/rejected), terminal sessions (completed/failed/cancelled) and decided results (accepted/changes_requested/discarded). Every item is classified into exactly one side, never ambiguous. Board-level totals: spaces count and the total pending decisions, aligned with the _inbox_list aggregation (pending proposals, open questions, returned results, and — v0.8 T4 additive — open high-severity events). v0.8 T3 adds the additive org_chart team-view dimension (v0.8 T3): one member per harness adapter and per work session — adapters carry their active-session count, sessions their lifecycle state, and every member carries delegation links in/out (board topology, human-actor drawn, neither draft nor applied) and handoff counts split into the draft side (pending) and the applied side (decided), so the draft-vs-applied separation stays intact inside the new dimension. The org_chart dimension is board-wide: delegation links and handoffs carry no space, so the space_id filter does not narrow it; the spaces rows and totals keep their exact v0.6 shape. v0.8 T4 adds the additive `events` dimension (tiered event channel): counts per state and severity of the board's events (open_high — the events interrupting the _inbox_list queue; batched_low/batched_medium — the events batching here; expired — the bounded lifetime elapsed; actioned — the events that became a proposal; total) plus the bounded `batched_summaries` (the most recent 5 batched low/medium event summaries, newest first); the dimension is board-wide (the org_chart precedent — the space_id filter does not narrow it) and the totals gain the additive `open_events` key (aligned with the _inbox_list events total; pending_decisions includes the open high events). Cheap telemetry (S4): counts and a bounded list, no model calls. v0.9 T2 adds the additive `scheduling` dimension (the scheduler with priority classes): counts per class (pending handoffs, awaiting-action events, pending proposals), overdue/aging items per class (the age-based budget — realtime 15 min, soft 24 h, deferred 7 d; an item is overdue when its age exceeds its class deadline) and the next-due hint per class; board-wide (the org_chart/events precedent — handoffs and events carry no space, and the proposal side uses an unfiltered inbox snapshot even under a space filter); the spaces rows, totals, org_chart and events dimensions keep their exact shape. Renders recoverability, never a risk score (S4); read-only, no new gates. Optional space_id filter narrows rows and totals (the _inbox_list filter semantics; a space the board does not list has no row but still feeds the inbox-aligned totals). Missing board → board_not_found. Never mutates anything.",
      inputSchema: {
        space_id: z
          .string()
          .optional()
          .describe(
            "Optional space filter: only that space's row is rendered and the totals narrow to it (the _inbox_list filter semantics).",
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        // The space_id grammar is validated at the boundary before any read
        // (the frozen convention, like _inbox_list).
        if (args.space_id !== undefined) {
          assertValidSpaceId(args.space_id);
        }
        return ok(
          boardPulse(scenesDir, {
            ...(args.space_id !== undefined ? { space_id: args.space_id } : {}),
          }),
        );
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _command_log (v0.8 T1: the append-only typed command log — read-only)
  server.registerTool(
    "_command_log",
    {
      title: "Read the command log",
      description:
        "Read-only replay-as-read view of the append-only typed command log (v0.8 T1): every v0.8 mutation (events, handoffs, relation edits) is recorded as a typed command { command_id, kind, space_id?, actor, payload, recorded_at } in <scenesDir>/command-log.json — a separate document from board.json, so log growth never bloats the locked board write. Replay/audit is READ-ONLY: this tool RENDERS the command sequence (oldest-first), it never re-applies it — the log records what happened and no destructive re-execution exists. Filters: kind (exact match, grammar cmd:<slug>) and space_id; `limit` (integer 1..500, default 100) truncates after filtering and the result reports truncated: true when entries were dropped; total counts the full filtered log (cheap telemetry). A missing log file reads as an empty list, never an error (stored boards predate the log). Never mutates anything.",
      inputSchema: {
        kind: z
          .string()
          .optional()
          .describe(`Optional exact kind filter (grammar ${COMMAND_KIND_GRAMMAR}).`),
        space_id: z
          .string()
          .optional()
          .describe("Optional space filter: only that space's commands."),
        limit: z
          .number()
          .optional()
          .describe(
            `Maximum number of entries returned (integer ${COMMAND_LOG_LIMIT_MIN}..${COMMAND_LOG_LIMIT_MAX}); entries truncate oldest-first after filtering. Absent: ${COMMAND_LOG_LIMIT_DEFAULT}.`,
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        // The space_id grammar is validated at the boundary before any read
        // (the frozen convention, like _inbox_list); the kind grammar and the
        // limit bounds are validated by the domain (listCommands) before any
        // filesystem access.
        if (args.space_id !== undefined) {
          assertValidSpaceId(args.space_id);
        }
        return ok(
          listCommands(scenesDir, {
            ...(args.kind !== undefined ? { kind: args.kind } : {}),
            ...(args.space_id !== undefined ? { space_id: args.space_id } : {}),
            ...(args.limit !== undefined ? { limit: args.limit } : {}),
          }),
        );
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _relation_list (v0.8 T2: the typed relation layer — read-only)
  server.registerTool(
    "_relation_list",
    {
      title: "List typed relations",
      description:
        "Read-only directed read over a scene's typed relation layer (v0.8 T2): returns { relations: [{ relation_id, rel_type, source, target, provenance, created_at, updated_at?, label?, crystallization? }] } for the first-class typed semantic edges recorded in the scene's semantic_layer.relations collection (schema 0.7.0). v0.9 T3 (additive output): a promoted relation carries its stored crystallization record as-is — { crystallized_at, evidence: [{ command_id, observed_at? }], state } (the evidence count is evidence.length); an uncrystallized draft relation simply lacks the field (absence IS the draft state — never a fabricated state). Filters: rel_type (exact match, grammar rel:<slug>) and element_id (relations touching that element on either endpoint; an unknown element matches nothing, never an error). Relation edits reach scene content only through the proposal→decision flow (_scene_propose change_kind relate/unrelate + _proposal_decide), which records each accepted/modified mutation in the command log (cmd:relation-added / cmd:relation-removed, reported as command_id by _proposal_decide); promotion to crystal is the _relation_crystallize human-actor operation (cmd:relation-crystallized). Never mutates anything.",
      inputSchema: {
        space_id: z.string().describe("Scene space id."),
        rel_type: z
          .string()
          .optional()
          .describe(`Optional exact rel_type filter (grammar ${RELATION_TYPE_PATTERN.source}).`),
        element_id: z
          .string()
          .optional()
          .describe("Optional element id filter: relations touching that element on either endpoint."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        // The space_id grammar is validated at the boundary before any read
        // (the frozen convention, like _inbox_list); the rel_type grammar is
        // validated by the domain (listRelations) before any filtering.
        assertValidSpaceId(args.space_id);
        const scene = getScene(scenesDir, args.space_id);
        return ok({
          relations: listRelations(scene, {
            ...(args.rel_type !== undefined ? { rel_type: args.rel_type } : {}),
            ...(args.element_id !== undefined ? { element_id: args.element_id } : {}),
          }),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // v0.9 T3 crystallization (odd/tasks/fathom-core-v0.9.md): the Nowledge-Mem
  // progressive-disclosure pattern absorbed (Trace -> Unit -> Crystal) —
  // observed scene patterns get promoted into typed relations WITH evidence,
  // so the semantic layer accumulates audited knowledge instead of raw edges.
  // `_relation_crystallize` is the human-actor promotion operation (the
  // _delegation_add convention, NEVER the proposal flow: crystallization is
  // audited metadata promotion, not scene content — the relation topology is
  // immutable and the evidence IS the command-log spine). Every mutation is
  // recorded in the append-only command log (best-effort, the T2/T3
  // relation-command discipline): cmd:relation-crystallized.
  // ---------------------------------------------------------------------------

  /**
   * v0.9 T3: record a crystallization mutation in the append-only command log
   * (the T1 `cmd:` grammar: cmd:relation-crystallized). Best-effort by the
   * T2/T3 relation-command discipline: the scene mutation that triggers this
   * has already been committed, so a log store failure (missing/corrupt log,
   * lock contention) is reported as `undefined` — no command recorded —
   * instead of failing a tool whose primary effect succeeded. Only
   * `FathomStoreError` is absorbed; a domain invariant regression propagates
   * as a tool error.
   */
  function recordCrystallizationCommand(
    kind: string,
    actor: string,
    payload: Record<string, unknown>,
    spaceId: string,
  ): string | undefined {
    return recordCommandWithPolicy(kind, actor, payload, spaceId, "best-effort");
  }

  // Tool: _relation_crystallize (v0.9 T3: the crystallization promotion)
  server.registerTool(
    "_relation_crystallize",
    {
      title: "Crystallize a typed relation with evidence",
      description:
        "Promote a draft typed relation to a crystal with its command-log evidence (v0.9 T3 crystallization — the Nowledge-Mem progressive-disclosure pattern absorbed: Trace -> Unit -> Crystal): a human-actor semantic-topology operation stamping the additive optional `crystallization` record { crystallized_at, evidence: [{ command_id, observed_at? }], state: 'crystal' } on an existing typed relation in the scene's semantic_layer.relations collection (schema 0.7.0). NOT the proposal flow: crystallization is audited metadata promotion, not scene content — the relation topology (rel_type/source/target) is immutable, ADR 0005 gates scene-content writes, and the evidence IS the command-log spine, so the promotion is an audit act recorded as cmd:relation-crystallized (the _delegation_add human-actor convention). Validation precedence: actor (invalid_input on a blank actor) -> space_id grammar (invalid_input) -> scene read (scene_not_found) -> relation existence (unknown_relation) -> the stored relation's rel_type grammar (invalid_relation_type) -> the one-way promotion guard (already_crystallized — re-promotion would rewrite audited metadata) -> evidence shape (a non-empty array of { command_id, observed_at? }; invalid_crystallization_evidence) -> evidence existence in the command log (every command_id must exist in the log; unknown_command_id; whole-log scope — the log is the spine and some command kinds carry no space_id). The lifecycle is recorded in the command log (cmd:relation-crystallized, actor = the actor, space-scoped), reported as command_id (best-effort, the T2/T3 relation-command discipline). `actor` must be a non-empty string; the runtime cannot verify human vs agent identity (the documented limitation). The relation's provenance_trace is untouched (the record's production anchor stays; the crystallization record carries its own audit trail). Never a silent scene write (S4): no model calls, cheap state.",
      inputSchema: {
        space_id: z.string().describe("Scene space id."),
        relation_id: z
          .string()
          .describe("The relrec: id of the relation to promote (must exist in the scene)."),
        evidence: z
          .array(
            z.object({
              command_id: z
                .string()
                .describe(
                  "A command-log entry id that observed the pattern (must exist in the log; clog:<slug> or a caller-provided unique id).",
                ),
              observed_at: z
                .string()
                .optional()
                .describe("Optional ISO date-time of the observation."),
            }),
          )
          .describe(
            "Non-empty evidence list (the domain rejects an empty array with invalid_crystallization_evidence).",
          ),
        actor: z
          .string()
          .describe("Human actor promoting the relation (non-empty; recorded in the command log)."),
      },
      // A write, not destructive: the crystallization record is stamped on the
      // relation; nothing is removed. Human-actor metadata promotion, never
      // the proposal flow; one-way (already_crystallized on re-promotion).
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        // The actor is validated at the boundary before any read (the
        // command-log actor convention).
        requireActor(args.actor, "only a human promotes relations");
        assertValidSpaceId(args.space_id);
        const scene = getScene(scenesDir, args.space_id);
        // The documented precedence: unknown_relation -> rel_type grammar ->
        // already_crystallized -> evidence shape -> evidence existence. The
        // domain builder re-validates all of it inside the write (defense in
        // depth, the _priority_set pre-check precedent).
        const relation = scene.semantic_layer.relations.find(
          (candidate) => candidate.relation_id === args.relation_id,
        );
        if (!relation) {
          throw new FathomIntegrityError(
            `unknown relation: '${args.relation_id}'`,
            "unknown_relation",
          );
        }
        if (!RELATION_TYPE_PATTERN.test(relation.rel_type)) {
          throw new FathomValidationError(
            `invalid rel_type '${relation.rel_type}' on relation '${relation.relation_id}' (expected the relation type grammar ${RELATION_TYPE_PATTERN.source})`,
            "invalid_relation_type",
          );
        }
        // v0.10 T5 (E5): the one-way guard protects AUDITED metadata — a
        // stored `crystal` record. A hand-stored `draft` record (the schema
        // accepts state draft|crystal; no tool writes one) is NOT audited
        // metadata: promotion REPLACES it with the stamped crystal record
        // (the domain builder narrows the same guard — defense in depth).
        if (relation.crystallization?.state === "crystal") {
          throw new FathomValidationError(
            `relation '${relation.relation_id}' is already crystallized (promotion is one-way; re-promotion would rewrite audited metadata)`,
            "already_crystallized",
          );
        }
        // Evidence shape: the domain guard (single source) normalizes the
        // entries — extra properties never reach stored history.
        const validated = (args.evidence as unknown[]).map(validateCrystallizationEvidenceEntry);
        // v0.10 T5 (E3): deduplicate by command_id, first occurrence wins —
        // the evidence list is an observation set; a repeated id is one
        // observation, checked once (the domain builder deduplicates the
        // stored record too — the single source).
        const evidence: CrystallizationEvidenceEntry[] = [];
        const seenEvidence = new Set<string>();
        for (const entry of validated) {
          if (!seenEvidence.has(entry.command_id)) {
            seenEvidence.add(entry.command_id);
            evidence.push(entry);
          }
        }
        // Evidence existence: every command_id must be in the command log (the
        // spine). Whole-log scope — the log is the spine and some command
        // kinds carry no space_id. v0.10 T5 (E3): ONE whole-log id-set read
        // replaces the per-entry getCommand loop (N full log reads for N
        // entries — the v0.9 L7 advisory); the verdicts are unchanged.
        const knownIds = listCommandIds(scenesDir);
        for (const entry of evidence) {
          if (!knownIds.has(entry.command_id)) {
            throw new FathomValidationError(
              `evidence command '${entry.command_id}' does not exist in the command log`,
              "unknown_command_id",
            );
          }
        }
        let updated: Relation | undefined;
        await updateScene(scenesDir, args.space_id, (current) => {
          const next = crystallizeRelation(current, {
            relation_id: args.relation_id,
            evidence,
          });
          updated = next.semantic_layer.relations.find(
            (candidate) => candidate.relation_id === args.relation_id,
          );
          return next;
        });
        if (!updated) {
          // Unreachable unless the domain regresses; the internal-guard
          // discipline: an internal guard is an integrity error.
          throw new FathomIntegrityError(
            "crystallizeRelation did not record a crystallization record",
            "internal",
          );
        }
        const commandId = recordCrystallizationCommand(
          "cmd:relation-crystallized",
          args.actor,
          {
            relation_id: updated.relation_id,
            rel_type: updated.rel_type,
            source: updated.source,
            target: updated.target,
            evidence,
            state: "crystal",
          },
          args.space_id,
        );
        return ok({
          relation: updated,
          ...(commandId !== undefined ? { command_id: commandId } : {}),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _scene_history (v0.9 T1: the navigable version chain)
  server.registerTool(
    "_scene_history",
    {
      title: "Scene history",
      description:
        "Read-only navigable version chain of a scene (v0.9 T1, odd/tasks/fathom-core-v0.9.md): returns { space_id, entries: [{ record_id, category, key?, title?, rel_type?, created_at, updated_at?, provenance_trace, commands }], total, truncated? } for the scene's records — every semantic element and every typed relation (category `relation`) — in chronological order (oldest-first). Each entry carries its additive optional provenance_trace (the production anchor the applier paths stamp: session/proposal/command/manual; null when the record predates the provenance era — the 0.4.0 -> 0.5.0 upgrade lift does not backfill) and is linked to its command-log entries where one exists (the command log is the spine): by payload reference to the record (payload.source/target/relation_id — the relation commands of the _proposal_decide discipline), by the exact command-log entry id (clog:<slug>) or by the command kind (cmd:<slug>) a command-sourced trace references. Links are link-only ({ command_id, kind, recorded_at } — no payload; the full entry stays reachable through _command_log). Filters: element_id (narrow to one element; an unknown element matches nothing, never an error — the _relation_list convention). `limit` (integer 1..500, default 100) truncates after ordering and the result reports truncated: true when entries were dropped; total counts the full record set (cheap telemetry). The command-log spine window is the space's commands, bounded by the frozen COMMAND_LOG_LIMIT_MAX read. A missing scene errors scene_not_found. Never mutates anything.",
      inputSchema: {
        space_id: z.string().describe("Scene space id."),
        element_id: z
          .string()
          .optional()
          .describe("Optional element id (el:<slug>): narrow the history to one element."),
        limit: z
          .number()
          .optional()
          .describe(
            `Maximum number of history entries returned (integer ${PROVENANCE_TRACE_LIMIT_MIN}..${PROVENANCE_TRACE_LIMIT_MAX}); entries truncate after ordering. Absent: the default page (${PROVENANCE_TRACE_LIMIT_DEFAULT}).`,
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        // v0.9 T1: the limit + element_id bounds are validated BEFORE the
        // scene read (the frozen _command_log/_scene_search convention: an
        // invalid query never touches the filesystem).
        assertSceneHistoryInput({
          ...(args.element_id !== undefined ? { element_id: args.element_id } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        });
        const scene = getScene(scenesDir, args.space_id);
        // The command-log spine window: the space's commands, bounded (the
        // v0.8 bounded-read convention). A missing log reads as empty.
        const { entries: commandEntries } = listCommands(scenesDir, {
          space_id: args.space_id,
          limit: COMMAND_LOG_LIMIT_MAX,
        });
        return ok(
          buildSceneHistory(scene, commandEntries, {
            ...(args.element_id !== undefined ? { element_id: args.element_id } : {}),
            ...(args.limit !== undefined ? { limit: args.limit } : {}),
          }),
        );
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Board tools (v0.2 «Superficie MCP 0.2.0», extended by v0.3 with
  // _batch_list and the question channel). All board mutations go through
  // updateBoard (async, locked, validated) inside scenesDir; results are JSON
  // text content; domain failures map through fail() to the isError envelope.
  // ---------------------------------------------------------------------------

  // Tool: _board_get
  server.registerTool(
    "_board_get",
    {
      title: "Get board",
      description:
        "Read the FATHOM board document (board.json) as JSON: spaces, derivation links, branches, versions, harness adapters, work sessions, agent contexts and results.",
      inputSchema: z.object({}),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => {
      try {
        return ok(getBoard(scenesDir));
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _space_create (v0.4: primary space registration)
  server.registerTool(
    "_space_create",
    {
      title: "Create a primary space",
      description:
        "Register a primary space (page:<slug>) on the board and create its empty scene: the scene file is created exclusively (an existing file errors scene_exists and is never overwritten), then the board gains { space_id, kind: 'primary', title, status: 'open' }. An xspace:<slug> id is rejected with invalid_space_id pointing at _space_derive (exploration spaces derive from a parent); a duplicate id errors duplicate_space. Write discipline matches _space_derive: the scene file is written before the board write, and a failing board write best-effort removes only the file this call created.",
      inputSchema: {
        space_id: z
          .string()
          .describe("New primary space id; must be a free `page:<slug>` (an `xspace:<slug>` id routes to _space_derive)."),
        title: z.string().describe("Title of the primary space (non-empty)."),
      },
      // A write, not destructive: registration appends a board entry and a
      // new scene file; nothing is removed.
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        // v0.5 (odd/tasks/fathom-core-v0.5.md): the space_id grammar is
        // validated BEFORE any filesystem access — an invalid id never
        // creates a scene file. The envelopes match createPrimarySpace's own
        // codes/messages (the domain stays the authority for the rest:
        // duplicate ids, titles and board state).
        assertPrimarySpaceId(args.space_id);
        // v0.4/v0.5 shared scene→board discipline (createSceneFileAndCommitBoard):
        // exclusive create+write of the full scene content in one open (no
        // 0-byte orphan window; an existing file errors scene_exists and is
        // never overwritten), board write, best-effort cleanup of only this
        // call's file on any failure before the board commit.
        const createdSpace = await createSceneFileAndCommitBoard(
          scenesDir,
          args.space_id,
          createScene(args.space_id),
          async () => {
            let space: Space | undefined;
            await updateBoard(scenesDir, (current) => {
              const next = createPrimarySpace(current, {
                space_id: args.space_id,
                title: args.title,
              });
              const recorded = next.spaces.find((s) => s.space_id === args.space_id);
              if (!recorded || recorded.kind !== "primary") {
                throw new FathomIntegrityError(
                  "createPrimarySpace did not record the primary space",
                  "internal",
                );
              }
              space = recorded;
              return next;
            });
            // Unreachable unless the domain regresses (updateBoard either
            // records the space or throws); kept as an integrity guard —
            // v0.5 advisory: never FathomValidationError "internal".
            if (!space) {
              throw new FathomIntegrityError("createPrimarySpace produced no result", "internal");
            }
            return space;
          },
        );
        return ok(createdSpace);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _space_derive (ADR 0009: exploration space + derivation link)
  server.registerTool(
    "_space_derive",
    {
      title: "Derive an exploration space",
      description:
        "Create an exploration space (xspace:<slug>) derived from a parent space: the board gains the space and its derivation link, and the space gets its own empty validated scene file. element_keys must resolve to living elements of the parent scene. v0.4: the derived scene file is created exclusively (a pre-existing file errors scene_exists and is never overwritten); the derived scene file is written before the board write, and a failing board write best-effort removes only the file this call created.",
      inputSchema: {
        from_space_id: z
          .string()
          .describe("Parent space the exploration derives from (must exist on the board and have a scene)."),
        space_id: z.string().describe("New exploration space id; must be a free xspace:<slug>."),
        title: z.string().describe("Title of the new exploration space."),
        element_keys: z
          .array(z.string())
          .describe("Keys of the parent elements the exploration derives from (>=1)."),
        label: z.string().describe("Label of the derivation link."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.from_space_id);
        assertValidSpaceId(args.space_id);
        // v0.5: the xspace grammar is validated BEFORE any filesystem access
        // — the envelope matches deriveSpace's own code (the domain stays the
        // authority for the rest).
        assertDerivedSpaceId(args.space_id);
        // deriveSpace's contract assigns parent-key resolution to the caller
        // (the board store holds no scene data): resolve against the parent
        // scene BEFORE any file is written, so a failed validation leaves
        // nothing behind.
        const parentScene = getScene(scenesDir, args.from_space_id);
        const elementKeys: string[] = [];
        for (const raw of args.element_keys) {
          const key = normalizeKey(raw);
          if (!elementKeys.includes(key)) elementKeys.push(key);
        }
        for (const key of elementKeys) {
          const resolution = resolveKey(parentScene, key);
          if (!resolution.found || resolution.retired) {
            throw new FathomIntegrityError(
              `element key '${key}' does not resolve to a living element in '${args.from_space_id}'`,
              "unknown_source_element",
            );
          }
        }
        if (elementKeys.length === 0) {
          throw new FathomValidationError(
            "element_keys must be a non-empty array",
            "invalid_input",
          );
        }
        // v0.4/v0.5 shared scene→board discipline (createSceneFileAndCommitBoard):
        // exclusive create+write of the full derived scene content in one open
        // (no 0-byte orphan window; a pre-existing file errors scene_exists and
        // is never overwritten), board write, best-effort cleanup of only this
        // call's file on any failure before the board commit — the board never
        // references a missing scene and no stale scene is left behind.
        const derived = await createSceneFileAndCommitBoard(
          scenesDir,
          args.space_id,
          createScene(args.space_id),
          async () => {
            let result: { space: Space; derivation_link: DerivationLink } | undefined;
            await updateBoard(scenesDir, (current) => {
              const next = deriveSpace(current, {
                from_space_id: args.from_space_id,
                space_id: args.space_id,
                title: args.title,
                element_keys: elementKeys,
                label: args.label,
              });
              const space = next.spaces.find((s) => s.space_id === args.space_id);
              const derivationLink = next.derivation_links.find(
                (l) => l.from_space_id === args.space_id,
              );
              if (!space || !derivationLink) {
                // Unreachable unless the domain regresses; v0.5 advisory:
                // never FathomValidationError "internal".
                throw new FathomIntegrityError(
                  "deriveSpace did not record the derived space and its derivation link",
                  "internal",
                );
              }
              result = { space, derivation_link: derivationLink };
              return next;
            });
            // Unreachable unless the domain regresses (updateBoard either
            // records the space and link or throws); kept as an integrity
            // guard — v0.5 advisory: never FathomValidationError "internal".
            if (!result) {
              throw new FathomIntegrityError("deriveSpace produced no result", "internal");
            }
            return result;
          },
        );
        return ok(derived);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _branch_create (ontology §2.8-2.9: lines of evolution and alternatives)
  server.registerTool(
    "_branch_create",
    {
      title: "Create a branch",
      description:
        "Create an active branch for a space on the board: a line of evolution or a compared alternative (alternative_of).",
      inputSchema: {
        space_id: z.string().describe("Space the branch belongs to."),
        label: z.string().describe("Branch label."),
        base_version_id: z
          .string()
          .optional()
          .describe("Version the branch builds on (must exist in the same space)."),
        alternative_of: z
          .string()
          .optional()
          .describe("Compared alternative branch or version id."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        let created: Branch | undefined;
        await updateBoard(scenesDir, (current) => {
          const before = new Set(current.branches.map((b) => b.branch_id));
          const next = addBranch(current, {
            space_id: args.space_id,
            label: args.label,
            ...(args.base_version_id !== undefined ? { base_version_id: args.base_version_id } : {}),
            ...(args.alternative_of !== undefined ? { alternative_of: args.alternative_of } : {}),
          });
          created = next.branches.find((b) => !before.has(b.branch_id));
          if (!created) {
            throw new FathomProposalError("addBranch did not record a new branch", "internal");
          }
          return next;
        });
        return ok(created);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _branch_verdict (INV-07: only a human drives verdicts; one-shot)
  server.registerTool(
    "_branch_verdict",
    {
      title: "Record a branch verdict",
      description:
        "Record a human verdict (kept|discarded|promoted) on a branch. Verdicts are one-shot; discarded isolates the branch, promoted archives it, kept leaves it active.",
      inputSchema: {
        branch_id: z.string().describe("The brn: id of the branch."),
        verdict: z.enum([...BRANCH_VERDICTS]).describe("Human verdict on the branch."),
        actor: z.string().describe("Human actor driving the verdict (non-empty)."),
        rationale: z.string().optional().describe("Optional human rationale, recorded with the verdict."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        const board = await updateBoard(scenesDir, (current) =>
          setBranchVerdict(current, {
            branch_id: args.branch_id,
            verdict: args.verdict,
            actor: args.actor,
            ...(args.rationale !== undefined ? { rationale: args.rationale } : {}),
          }),
        );
        const branch = board.branches.find((b) => b.branch_id === args.branch_id);
        if (!branch) {
          throw new FathomProposalError(
            `branch '${args.branch_id}' disappeared after the verdict`,
            "unknown_branch",
          );
        }
        return ok(branch);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _session_open (ADR 0011: harness work session over a scope)
  server.registerTool(
    "_session_open",
    {
      title: "Open a work session",
      description:
        "Open a harness work session (state requested) over a scope of elements: snapshots the adapter, builds the semantic agent context from the originating scene (semantic identity only, never visual data) and records both on the board. Never mutates the design.",
      inputSchema: {
        adapter_id: z.string().describe("The adp: id of the harness adapter to run the session."),
        originating_space_id: z
          .string()
          .describe("Space the session originates from (must exist on the board and have a scene)."),
        scope_keys: z.array(z.string()).describe("Element keys selecting the session scope (>=1)."),
        goal: z.string().describe("What the session is meant to achieve."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.originating_space_id);
        // openSession builds the agent context from the originating scene when
        // provided; the MCP surface loads it with getScene (contract: the
        // context is semantic, built from the stored scene).
        const scene = getScene(scenesDir, args.originating_space_id);
        let opened: OpenSessionResult | undefined;
        await updateBoard(scenesDir, (current) => {
          const result = openSession(current, {
            adapter_id: args.adapter_id,
            originating_space_id: args.originating_space_id,
            scope_keys: args.scope_keys,
            goal: args.goal,
            scene,
          });
          opened = result;
          return result.board;
        });
        if (!opened) {
          throw new FathomProposalError("openSession did not record a session", "internal");
        }
        const session = opened.session;
        const context = opened.board.agent_contexts.find((c) => c.context_id === session.context_id);
        if (!context) {
          throw new FathomProposalError(
            `agent_context '${session.context_id}' disappeared after openSession`,
            "internal",
          );
        }
        return ok({ session, context });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _session_update (session lifecycle transitions)
  server.registerTool(
    "_session_update",
    {
      title: "Transition a work session",
      description:
        "Move a work session through its lifecycle: requested -> running -> completed|failed|cancelled. Terminal states are final.",
      inputSchema: {
        session_id: z.string().describe("The ses: id of the session."),
        state: z
          .enum(["running", "completed", "failed", "cancelled"])
          .describe("Target session state."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        const board = await updateBoard(scenesDir, (current) =>
          transitionSession(current, args.session_id, args.state),
        );
        const session = board.work_sessions.find((s) => s.session_id === args.session_id);
        if (!session) {
          throw new FathomIntegrityError(
            `work_session '${args.session_id}' disappeared after the transition`,
            "unknown_session",
          );
        }
        return ok(session);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _session_question (ADR 0014 notify/question/review channel)
  server.registerTool(
    "_session_question",
    {
      title: "Ask a work session a question",
      description:
        "Move a running work session to awaiting_input and attach its open question (ADR 0014 notify/question/review channel): session.question = { prompt, options?, asked_at }. Answer it with _session_answer.",
      inputSchema: {
        session_id: z.string().describe("The ses: id of the session (must be running)."),
        prompt: z.string().describe("The question shown to the session."),
        options: z
          .array(z.string())
          .optional()
          .describe("Optional answer options shown with the question."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        const board = await updateBoard(scenesDir, (current) =>
          questionSession(current, {
            session_id: args.session_id,
            prompt: args.prompt,
            ...(args.options !== undefined ? { options: args.options } : {}),
          }),
        );
        const session = board.work_sessions.find((s) => s.session_id === args.session_id);
        if (!session) {
          throw new FathomIntegrityError(
            `work_session '${args.session_id}' disappeared after the question`,
            "unknown_session",
          );
        }
        return ok(session);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _session_answer (ADR 0014: answer the session's open question)
  server.registerTool(
    "_session_answer",
    {
      title: "Answer a work session question",
      description:
        "Answer the open question of an awaiting_input session (ADR 0014): the session returns to running, { prompt, answer, answered_at } is appended to session.answers[] and the question is cleared.",
      inputSchema: {
        session_id: z.string().describe("The ses: id of the session (must be awaiting_input)."),
        answer: z.string().describe("The answer to the session's open question."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        const board = await updateBoard(scenesDir, (current) =>
          answerSessionQuestion(current, {
            session_id: args.session_id,
            answer: args.answer,
          }),
        );
        const session = board.work_sessions.find((s) => s.session_id === args.session_id);
        if (!session) {
          throw new FathomIntegrityError(
            `work_session '${args.session_id}' disappeared after the answer`,
            "unknown_session",
          );
        }
        return ok(session);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _session_steer (v0.6 T2: mid-run steering queue)
  server.registerTool(
    "_session_steer",
    {
      title: "Steer a running work session",
      description:
        "Queue a mid-run steering instruction on a running work session (v0.6 T2): { instruction, queued_at } is appended to the additive session.steer_queue[] field, visible in the board document. The session must be running (any other state errors invalid_session_state; an unknown session errors unknown_session — existence and state are checked before the bounds); the instruction must be a non-empty string after trim of at most 2000 code points (invalid_input otherwise, board untouched). The session keeps running; steering never changes its state.",
      inputSchema: {
        session_id: z.string().describe("The ses: id of the session (must be running)."),
        instruction: z
          .string()
          .describe("The steering instruction (non-empty after trim, at most 2000 code points)."),
      },
      // A write, not destructive: the instruction is appended to the session's
      // queue; nothing is removed and the session state never changes.
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        const board = await updateBoard(scenesDir, (current) =>
          steerSession(current, {
            session_id: args.session_id,
            instruction: args.instruction,
          }),
        );
        const session = board.work_sessions.find((s) => s.session_id === args.session_id);
        if (!session) {
          throw new FathomIntegrityError(
            `work_session '${args.session_id}' disappeared after the steer`,
            "unknown_session",
          );
        }
        return ok(session);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _session_variants (v0.6 T3: crazy 8s candidate-variant set request)
  server.registerTool(
    "_session_variants",
    {
      title: "Request candidate variants for a running session",
      description:
        "Register a candidate-variant set request on a running work session (v0.6 T3 crazy 8s — sketch one direction, spin N variations, curate): the additive session.variant_request field records { scope_keys, count, requested_at }, visible in the board document (_board_get). The session must be running (any other state errors invalid_session_state; an unknown session errors unknown_session — existence and state are checked before everything else); count is an integer 2..8 (default 4, invalid_input otherwise — validated before the scene read, the _scene_search limit convention); scope_keys must be a non-empty array resolving to LIVING elements of the session's originating scene (unresolvable or retired keys error invalid_input; malformed key grammar errors invalid_key; a missing scene errors scene_not_found — the _session_open getScene precedent). A re-request replaces the previous request (latest wins). The request is a record, never a design write (S4): the generated variations reach scene content only through _scene_propose and a human decision via _proposal_decide (ADR 0005/0014) — note the frozen _scene_propose candidate-set cap stays 2..5, so a 6..8 request must be curated down to at most 5 candidates before it can be proposed as one candidate set.",
      inputSchema: {
        session_id: z.string().describe("The ses: id of the session (must be running)."),
        scope_keys: z
          .array(z.string())
          .describe(
            "Element keys the variations spin from (>=1, non-empty strings); resolved against the session's originating scene before the request is recorded.",
          ),
        count: z
          .number()
          .optional()
          .describe(
            `Number of candidate variations to request (integer ${VARIANTS_COUNT_MIN}..${VARIANTS_COUNT_MAX}). Absent: ${VARIANTS_COUNT_DEFAULT}.`,
          ),
      },
      // A write, not destructive: the request is recorded on the session (a
      // re-request replaces it); nothing is removed and the session state
      // never changes. The request is a record, never a design write.
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        // Existence and state precede every other check (question-channel
        // precedence, the _session_steer convention): the board read finds
        // the session and its originating space.
        const board = getBoard(scenesDir);
        const session = board.work_sessions.find((s) => s.session_id === args.session_id);
        if (!session) {
          throw new FathomIntegrityError(
            `work_session '${args.session_id}' does not exist`,
            "unknown_session",
          );
        }
        if (session.state !== "running") {
          throw new FathomValidationError(
            `_session_variants requires session state 'running' (session '${args.session_id}' is '${session.state}')`,
            "invalid_session_state",
          );
        }
        // Cheap input bounds before the scene read (the _scene_search limit
        // convention: validated before any filesystem access; the mutator
        // re-validates under the board lock).
        if (
          args.count !== undefined &&
          (!Number.isInteger(args.count) || args.count < VARIANTS_COUNT_MIN || args.count > VARIANTS_COUNT_MAX)
        ) {
          throw new FathomValidationError(
            `invalid count '${args.count}' (expected an integer between ${VARIANTS_COUNT_MIN} and ${VARIANTS_COUNT_MAX})`,
            "invalid_input",
          );
        }
        // Shared scope-key normalization (trim + uppercase + dedupe): the
        // same helper openSession and buildAgentContext use.
        const scopeKeys = normalizeScopeKeys(args.scope_keys);
        // The originating scene is loaded with the _session_open getScene
        // precedent; scope_keys resolve against it BEFORE the request is
        // written (the board store holds no scene data — the _space_derive
        // convention assigns resolution to the caller). Unresolvable or
        // retired keys are invalid_input (documented choice: the scope keys
        // are tool input; malformed grammar errors invalid_key through
        // resolveKey, and a missing scene errors scene_not_found).
        const scene = getScene(scenesDir, session.originating_space_id);
        for (const key of scopeKeys) {
          const resolution = resolveKey(scene, key);
          if (!resolution.found || resolution.retired) {
            throw new FathomValidationError(
              `scope key '${key}' does not resolve to a living element in '${session.originating_space_id}'`,
              "invalid_input",
            );
          }
        }
        await updateBoard(scenesDir, (current) =>
          requestSessionVariants(current, {
            session_id: args.session_id,
            scope_keys: scopeKeys,
            ...(args.count !== undefined ? { count: args.count } : {}),
          }),
        );
        const after = getBoard(scenesDir);
        const updated = after.work_sessions.find((s) => s.session_id === args.session_id);
        if (!updated) {
          throw new FathomIntegrityError(
            `work_session '${args.session_id}' disappeared after the variant request`,
            "unknown_session",
          );
        }
        return ok(updated);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _context_build (ontology §2.13: bounded semantic agent context)
  server.registerTool(
    "_context_build",
    {
      title: "Build an agent context",
      description:
        "Build the bounded semantic agent context of a space's scene for the given scope keys (semantic identity, relations, containers, referenced Documents/Media, anchored comments — never geometry, coordinates, styles, pixels, viewport or secrets) and record it on the board.",
      inputSchema: {
        space_id: z.string().describe("Space whose scene the context is built from."),
        scope_keys: z.array(z.string()).describe("Element keys selecting the context scope (>=1)."),
      },
      // Not read-only: the built context is recorded on the board (agent_contexts).
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        const scene = getScene(scenesDir, args.space_id);
        const context = buildAgentContext(scene, { scope_keys: args.scope_keys });
        // Contexts are board-side entities (board.agent_contexts): record the
        // built context on the board under the board lock through the
        // validated recordContext mutator (v0.4: no manual structuredClone +
        // push — recordContext validates the context and the resulting board).
        await updateBoard(scenesDir, (current) => recordContext(current, context));
        return ok(context);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _result_record (INV-06: results never mutate the design)
  server.registerTool(
    "_result_record",
    {
      title: "Record a session result",
      description:
        "Record what a work session returned (state returned). Results live on the board until a human decision; design integration still goes through an accepted proposal.",
      inputSchema: {
        session_id: z.string().describe("The ses: id of the session that returned the result."),
        kind: z.enum([...RESULT_KINDS]).describe("Result kind."),
        summary: z.string().describe("Human-readable summary of the result."),
        artifact_refs: z.array(z.string()).optional().describe("Optional artifact references."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        let created: WorkResult | undefined;
        await updateBoard(scenesDir, (current) => {
          const before = new Set(current.results.map((r) => r.result_id));
          const next = recordResult(current, {
            session_id: args.session_id,
            kind: args.kind,
            summary: args.summary,
            ...(args.artifact_refs !== undefined ? { artifact_refs: args.artifact_refs } : {}),
          });
          created = next.results.find((r) => !before.has(r.result_id));
          if (!created) {
            throw new FathomValidationError("recordResult did not record a result", "internal");
          }
          return next;
        });
        return ok(created);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _result_decide (INV-07: only a human decides; acceptance records only)
  server.registerTool(
    "_result_decide",
    {
      title: "Decide a session result",
      description:
        "Human decision on a returned result: accepted|changes_requested|discarded. Acceptance records the decision only — design integration still goes through an accepted proposal.",
      inputSchema: {
        result_id: z.string().describe("The res: id of the result."),
        outcome: z
          .enum(["accepted", "changes_requested", "discarded"])
          .describe("Human outcome for the result."),
        actor: z.string().describe("Human actor driving the decision (non-empty)."),
        rationale: z.string().optional().describe("Optional human rationale, recorded with the decision."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        const board = await updateBoard(scenesDir, (current) =>
          decideResult(current, {
            result_id: args.result_id,
            outcome: args.outcome,
            actor: args.actor,
            ...(args.rationale !== undefined ? { rationale: args.rationale } : {}),
          }),
        );
        const result = board.results.find((r) => r.result_id === args.result_id);
        if (!result) {
          throw new FathomProposalError(
            `result '${args.result_id}' disappeared after the decision`,
            "unknown_result",
          );
        }
        return ok(result);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _adapter_add (ADR 0011: pluggable harness adapter; INV-08 credential_ref)
  server.registerTool(
    "_adapter_add",
    {
      title: "Register a harness adapter",
      description:
        "Register a pluggable agent harness adapter (mcp|acp|a2a|http|cli|sdk). credential_ref must be an indirect reference (env:|keychain:|vault:|file:<name>), never the secret itself (INV-08).",
      inputSchema: {
        adapter_id: z.string().describe("Adapter id, adp:<slug>."),
        kind: z.enum([...ADAPTER_KINDS]).describe("Connection class of the adapter."),
        endpoint: z.string().describe("Endpoint of the adapter."),
        capabilities: z.array(z.string()).optional().describe("Capabilities offered."),
        owner: z.string().optional().describe("Owner label."),
        permissions: z.array(z.string()).optional().describe("Permission labels."),
        credential_ref: z
          .string()
          .optional()
          .describe("Indirect credential reference (env:|keychain:|vault:|file:<name>); never the secret."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        const board = await updateBoard(scenesDir, (current) =>
          addAdapter(current, {
            adapter_id: args.adapter_id,
            kind: args.kind,
            endpoint: args.endpoint,
            ...(args.capabilities !== undefined ? { capabilities: args.capabilities } : {}),
            ...(args.owner !== undefined ? { owner: args.owner } : {}),
            ...(args.permissions !== undefined ? { permissions: args.permissions } : {}),
            ...(args.credential_ref !== undefined ? { credential_ref: args.credential_ref } : {}),
          }),
        );
        const adapter = board.harness_adapters.find((a) => a.adapter_id === args.adapter_id);
        if (!adapter) {
          throw new FathomValidationError(
            `harness_adapter '${args.adapter_id}' disappeared after registration`,
            "internal",
          );
        }
        return ok(adapter);
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _adapter_remove (INV-09: past sessions keep their adapter snapshot)
  server.registerTool(
    "_adapter_remove",
    {
      title: "Remove a harness adapter",
      description:
        "Remove a harness adapter from the board. Past sessions are never orphaned: they keep their adapter snapshot (INV-09). v0.8 T3: the removal also cascades through the agent org chart — delegation links touching the adapter and pending handoffs proposing from or addressed to it are removed with it (topology and live directives never dangle); decided handoffs stay as historical records and the command log keeps the audit trail.",
      inputSchema: {
        adapter_id: z.string().describe("The adp: id of the adapter to remove."),
      },
      // The one destructive tool: removal is irreversible for the adapter entry
      // (past sessions keep their snapshot, INV-09).
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async (args) => {
      try {
        await updateBoard(scenesDir, (current) => removeAdapter(current, args.adapter_id));
        return ok({ adapter_id: args.adapter_id, removed: true });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // v0.8 T3 agent org chart (odd/tasks/fathom-core-v0.8.md): delegation links
  // (human-actor board topology — the _adapter_add/_adapter_remove convention,
  // never the proposal flow) and handoffs of work (proposal→decision records,
  // the board-level twin of the results discipline). Every mutation is recorded
  // in the append-only command log (best-effort, the T2 relation-command
  // discipline): the board write commits first, a log store failure is absorbed
  // and reported as a missing command_id, and a domain invariant regression
  // propagates as a tool error.
  // ---------------------------------------------------------------------------

  /**
   * v0.8 T3: record an org chart mutation in the append-only command log
   * (the T1 `cmd:` grammar). Best-effort by the T2 relation-command
   * discipline: the board mutation that triggers this has already been
   * committed, so a log store failure (missing/corrupt log, lock contention)
   * is reported as `undefined` — no command recorded — instead of failing a
   * tool whose primary effect succeeded. Only `FathomStoreError` is absorbed;
   * a domain invariant regression propagates as a tool error.
   */
  function recordOrgChartCommand(
    kind: string,
    actor: string,
    payload: Record<string, unknown>,
  ): string | undefined {
    return recordCommandWithPolicy(kind, actor, payload, undefined, "best-effort");
  }

  // Tool: _delegation_add (v0.8 T3: human-actor delegation topology)
  server.registerTool(
    "_delegation_add",
    {
      title: "Draw a delegation link",
      description:
        "Draw a delegation link between two org chart members (v0.8 T3 agent org chart): a harness adapter (adp:<slug>) or a work session (ses:<slug>) on either side, recorded in the additive board field delegation_links[] and visible in the board document (_board_get). Delegation links are board TOPOLOGY, not scene content: they are drawn/removed through this human-actor operation (the _adapter_add/_adapter_remove convention), NEVER through the proposal flow — ADR 0005 gates scene content and board design writes, while the adapter registry is direct human-actor board state. Validation: endpoint grammar (invalid_input), endpoint existence (unknown_adapter / unknown_session), the self-link guard and the duplicate guard (duplicate_link — the same directed from/to pair; the reverse direction is different topology and allowed), the optional kind label (non-empty after trim, at most 200 code points, invalid_input otherwise). The mutation is recorded in the command log (cmd:delegation-added), reported as command_id. `actor` must be a non-empty string; the runtime cannot verify human vs agent identity (the documented _branch_verdict/_proposal_decide limitation).",
      inputSchema: {
        from: z
          .string()
          .describe("Source member: an adapter id (adp:<slug>) or a session id (ses:<slug>)."),
        to: z
          .string()
          .describe("Target member: an adapter id (adp:<slug>) or a session id (ses:<slug>)."),
        kind: z
          .string()
          .optional()
          .describe("Optional human-readable label (e.g. `mentors`, `reviews`); non-empty after trim, at most 200 code points."),
        actor: z.string().describe("Human actor drawing the link (non-empty)."),
      },
      // A write, not destructive: the link is appended to the board; nothing
      // is removed. Human-actor topology, never the proposal flow.
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        requireActor(args.actor, "only a human draws delegation links");
        let created: DelegationLink | undefined;
        await updateBoard(scenesDir, (current) => {
          const before = new Set((current.delegation_links ?? []).map((l) => l.link_id));
          const next = addDelegationLink(current, {
            from: args.from,
            to: args.to,
            ...(args.kind !== undefined ? { kind: args.kind } : {}),
          });
          created = (next.delegation_links ?? []).find((l) => !before.has(l.link_id));
          if (!created) {
            // Unreachable unless the domain regresses; v0.5 advisory: an
            // internal guard is an integrity error, never FathomValidationError.
            throw new FathomIntegrityError(
              "addDelegationLink did not record a delegation link",
              "internal",
            );
          }
          return next;
        });
        if (!created) {
          throw new FathomIntegrityError("addDelegationLink produced no result", "internal");
        }
        const commandId = recordOrgChartCommand("cmd:delegation-added", args.actor, {
          link_id: created.link_id,
          from: created.from,
          to: created.to,
        });
        return ok({ link: created, ...(commandId !== undefined ? { command_id: commandId } : {}) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _delegation_remove (v0.8 T3: human-actor delegation topology)
  server.registerTool(
    "_delegation_remove",
    {
      title: "Remove a delegation link",
      description:
        "Remove a delegation link from the board by its dlg: id (v0.8 T3 agent org chart): the human-actor topology operation twin of _delegation_add — board topology, never the proposal flow. An unknown link_id errors unknown_link; a blank id errors invalid_input. The mutation is recorded in the command log (cmd:delegation-removed), reported as command_id. `actor` must be a non-empty string; the runtime cannot verify human vs agent identity (the documented limitation).",
      inputSchema: {
        link_id: z.string().describe("The dlg: id of the delegation link to remove."),
        actor: z.string().describe("Human actor removing the link (non-empty)."),
      },
      // Destructive: the link entry is removed irreversibly (the same class as
      // _adapter_remove for board topology).
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async (args) => {
      try {
        requireActor(args.actor, "only a human removes delegation links");
        await updateBoard(scenesDir, (current) => removeDelegationLink(current, args.link_id));
        const commandId = recordOrgChartCommand("cmd:delegation-removed", args.actor, {
          link_id: args.link_id,
        });
        return ok({
          link_id: args.link_id,
          removed: true,
          ...(commandId !== undefined ? { command_id: commandId } : {}),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _handoff_propose (v0.8 T3: handoffs travel as proposals)
  server.registerTool(
    "_handoff_propose",
    {
      title: "Propose a handoff of work",
      description:
        "Propose a handoff of work between two org chart members (v0.8 T3 agent org chart): a harness adapter (adp:<slug>) or a work session (ses:<slug>) hands a scope plus a goal to another. The proposal is recorded as a PENDING record in the additive board field handoffs[] (visible in the board document) — never a silent write: only a human decision via _handoff_decide reaches a terminal state (the board-level twin of the results discipline, _result_record/_result_decide). Validation: endpoint grammar (invalid_input), endpoint existence (unknown_adapter / unknown_session), the self-handoff guard (invalid_input) and the scope/goal bounds (non-empty after trim, at most 2000 code points each — the steering-instruction convention; invalid_input otherwise, board untouched). Several pending handoffs between the same pair are allowed (handoffs are events, not topology). The proposal is recorded in the command log (cmd:handoff-proposed, actor = the proposing member), reported as command_id.",
      inputSchema: {
        from: z
          .string()
          .describe("Proposing member: an adapter id (adp:<slug>) or a session id (ses:<slug>)."),
        to: z
          .string()
          .describe("Receiving member: an adapter id (adp:<slug>) or a session id (ses:<slug>)."),
        scope: z
          .string()
          .describe("The scope of work handed off (non-empty after trim, at most 2000 code points)."),
        goal: z
          .string()
          .describe("The goal of the handoff (non-empty after trim, at most 2000 code points)."),
      },
      // A write, not destructive: the pending handoff is appended to the
      // board; nothing is removed. The proposal discipline is the gate.
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        let created: Handoff | undefined;
        await updateBoard(scenesDir, (current) => {
          const before = new Set((current.handoffs ?? []).map((h) => h.handoff_id));
          const next = proposeHandoff(current, {
            from: args.from,
            to: args.to,
            scope: args.scope,
            goal: args.goal,
          });
          created = (next.handoffs ?? []).find((h) => !before.has(h.handoff_id));
          if (!created) {
            // Unreachable unless the domain regresses; v0.5 advisory: an
            // internal guard is an integrity error, never FathomValidationError.
            throw new FathomIntegrityError(
              "proposeHandoff did not record a handoff",
              "internal",
            );
          }
          return next;
        });
        if (!created) {
          throw new FathomIntegrityError("proposeHandoff produced no result", "internal");
        }
        // The proposing member is the command-log actor (the handoff is its
        // directive, like a session's steering instruction).
        const commandId = recordOrgChartCommand("cmd:handoff-proposed", created.from, {
          handoff_id: created.handoff_id,
          from: created.from,
          to: created.to,
        });
        return ok({ handoff: created, ...(commandId !== undefined ? { command_id: commandId } : {}) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _handoff_decide (v0.8 T3: the human decision is the only terminal path)
  server.registerTool(
    "_handoff_decide",
    {
      title: "Decide a handoff",
      description:
        "Human decision on a pending handoff (v0.8 T3 agent org chart): accepted | rejected (binary — a handoff is a transfer decision, there is no `modified` outcome; the results discipline keeps changes_requested because a result is content to rework). The decision is recorded on the handoff (state, decided_at, decision; INV-07) and the lifecycle is recorded in the command log (cmd:handoff-accepted / cmd:handoff-rejected), reported as command_id. Only a pending handoff can be decided (already_decided otherwise; unknown_handoff for an unknown id); the outcome enum and the actor are validated BEFORE the lookup (invalid_outcome / invalid_actor — the decideResult precedence). `actor` must be a non-empty string; the runtime cannot verify human vs agent identity (the documented limitation).",
      inputSchema: {
        handoff_id: z.string().describe("The hnd: id of the pending handoff."),
        outcome: z
          .string()
          .describe("Human outcome for the handoff: accepted or rejected (invalid_outcome otherwise — the domain owns the enum, the _scene_search category precedent)."),
        actor: z.string().describe("Human actor driving the decision (non-empty)."),
        rationale: z
          .string()
          .optional()
          .describe("Optional human rationale, recorded with the decision."),
      },
      // A write, not destructive: the decision is recorded on the handoff;
      // nothing is removed. The proposal discipline is the gate.
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        let decided: Handoff | undefined;
        await updateBoard(scenesDir, (current) => {
          const next = decideHandoff(current, {
            handoff_id: args.handoff_id,
            outcome: args.outcome as "accepted" | "rejected",
            actor: args.actor,
            ...(args.rationale !== undefined ? { rationale: args.rationale } : {}),
          });
          decided = (next.handoffs ?? []).find((h) => h.handoff_id === args.handoff_id);
          if (!decided) {
            throw new FathomProposalError(
              `handoff '${args.handoff_id}' disappeared after the decision`,
              "unknown_handoff",
            );
          }
          return next;
        });
        if (!decided) {
          throw new FathomProposalError("decideHandoff produced no result", "internal");
        }
        const kind =
          decided.state === "accepted" ? "cmd:handoff-accepted" : "cmd:handoff-rejected";
        const commandId = recordOrgChartCommand(kind, args.actor, {
          handoff_id: decided.handoff_id,
          from: decided.from,
          to: decided.to,
        });
        return ok({ handoff: decided, ...(commandId !== undefined ? { command_id: commandId } : {}) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // v0.8 T4 tiered event channel (odd/tasks/fathom-core-v0.8.md): harness
  // adapters publish events with severity; the board routes them by tier —
  // high interrupts the _inbox_list queue (born `open`), low/medium batch
  // into the _board_pulse events dimension (born `batched`) and expire after
  // a bounded lifetime (the lazy sweep inside every event mutation). An event
  // that requires a change becomes a proposal through the existing
  // _scene_propose discipline (never a silent write). Every lifecycle is
  // recorded in the append-only command log (best-effort, the T2/T3
  // relation-command discipline): cmd:event-published / cmd:event-actioned /
  // cmd:event-expired.
  // ---------------------------------------------------------------------------

  /**
   * v0.8 T4: record an event-channel mutation in the append-only command log
   * (the T1 `cmd:` grammar). Best-effort by the T2/T3 relation-command
   * discipline: the board mutation that triggers this has already been
   * committed, so a log store failure (missing/corrupt log, lock contention)
   * is reported as `undefined` — no command recorded — instead of failing a
   * tool whose primary effect succeeded. Only `FathomStoreError` is absorbed;
   * a domain invariant regression propagates as a tool error.
   */
  function recordEventCommand(
    kind: string,
    actor: string,
    payload: Record<string, unknown>,
  ): string | undefined {
    return recordCommandWithPolicy(kind, actor, payload, undefined, "best-effort");
  }

  /**
   * The events the lazy expiry sweep transitioned `batched` -> `expired`
   * between two board snapshots (the diff pattern of the created-event
   * guards): the MCP layer records each transition as `cmd:event-expired`.
   */
  function expiredEventTransitions(before: Board, after: Board): BoardEvent[] {
    const statesBefore = new Map(
      (before.events ?? []).map((event) => [event.event_id, event.state] as const),
    );
    return (after.events ?? []).filter(
      (event) =>
        event.state === "expired" && statesBefore.get(event.event_id) === "batched",
    );
  }

  // Tool: _event_publish (v0.8 T4: the adapter-actor event channel)
  server.registerTool(
    "_event_publish",
    {
      title: "Publish a board event",
      description:
        "Publish an event on the board's tiered event channel (v0.8 T4): a harness adapter (adp:<slug>, must exist on the board — unknown_adapter otherwise) publishes { severity: low|medium|high, kind: evk:<slug>, summary, space_id? } into the additive board field events[] (visible in the board document; S3: stored boards stay valid). The tiered routing is decided at BIRTH by severity (the absorbed ambient-agents pattern, S4): `high` events are born `open` and interrupt the _inbox_list decision queue until actioned (they never auto-expire — an interruption that silently ages out is not an interruption); `low`/`medium` events are born `batched`, batch into the _board_pulse events dimension and expire after a bounded lifetime (24 hours — a state transition, cheap, no model calls; the lazy sweep runs inside every event mutation and records cmd:event-expired for each transition). Validation (invalid_input conventions, board untouched): adapter grammar (adp:<slug>), severity enum (low|medium|high — the domain owns the enum), kind grammar (evk:<slug>, the rel:<slug> relation-type convention), summary bounds (non-empty after trim, at most 500 code points — EVENT_SUMMARY_MAX; stored trimmed), space_id grammar (page:<slug> | xspace:<slug>; optional, grammar-checked only — an event is a historical record and its space reference may outlive the space). Publishing NEVER writes scene content: an event that requires a change becomes a proposal through _event_action (the _scene_propose discipline) and a human decision — never a silent write. The publication is recorded in the command log (cmd:event-published, actor = the publishing adapter), reported as command_id.",
      inputSchema: {
        adapter_id: z
          .string()
          .describe("The publishing harness adapter (adp:<slug>); must exist on the board."),
        severity: z
          .string()
          .describe("Severity tier: low | medium | high (the domain owns the enum — invalid_input otherwise; high interrupts the inbox, low/medium batch into the pulse)."),
        kind: z
          .string()
          .describe(`Event kind (grammar ${EVENT_KIND_GRAMMAR} — the rel:<slug> relation-type convention).`),
        summary: z
          .string()
          .describe("Bounded human-facing summary (non-empty after trim, at most 500 code points; stored trimmed)."),
        space_id: z
          .string()
          .optional()
          .describe("Optional space the event belongs to (page:<slug> | xspace:<slug>); the _inbox_list space filter narrows events by it."),
      },
      // A write, not destructive: the event is appended to the board; nothing
      // is removed. The proposal discipline is the gate for any change.
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        let created: BoardEvent | undefined;
        let beforeBoard: Board | undefined;
        const nextBoard = await updateBoard(scenesDir, (current) => {
          beforeBoard = current;
          const before = new Set((current.events ?? []).map((event) => event.event_id));
          const next = publishEvent(current, {
            adapter_id: args.adapter_id,
            severity: args.severity,
            kind: args.kind,
            summary: args.summary,
            ...(args.space_id !== undefined ? { space_id: args.space_id } : {}),
          });
          created = (next.events ?? []).find((event) => !before.has(event.event_id));
          if (!created) {
            // Unreachable unless the domain regresses; v0.5 advisory: an
            // internal guard is an integrity error, never FathomValidationError.
            throw new FathomIntegrityError(
              "publishEvent did not record an event",
              "internal",
            );
          }
          return next;
        });
        if (!created || !beforeBoard) {
          throw new FathomIntegrityError("publishEvent produced no result", "internal");
        }
        // The publishing adapter is the command-log actor (the event is its
        // publication).
        const commandId = recordEventCommand("cmd:event-published", created.adapter_id, {
          event_id: created.event_id,
          adapter_id: created.adapter_id,
          severity: created.severity,
          kind: created.kind,
        });
        // The lazy sweep inside publishEvent may have expired batched events
        // past their bounded lifetime: record each transition (best-effort).
        for (const expired of expiredEventTransitions(beforeBoard, nextBoard)) {
          recordEventCommand("cmd:event-expired", created.adapter_id, {
            event_id: expired.event_id,
            adapter_id: expired.adapter_id,
            severity: expired.severity,
            kind: expired.kind,
          });
        }
        return ok({ event: created, ...(commandId !== undefined ? { command_id: commandId } : {}) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _event_action (v0.8 T4: action becomes proposal — never a silent write)
  server.registerTool(
    "_event_action",
    {
      title: "Action an event as a proposal",
      description:
        "Turn an event that requires a change into a proposal through the existing _scene_propose discipline (v0.8 T4: action becomes proposal — never a silent write). The pending proposal commits FIRST (the scene write, through proposeAction — the same validation as _scene_propose: change_kind enum, payload shape per change_kind, invalid_payload on a malformed payload), then the event records `actioned` with the `proposal_id` reference (the board write); the human decision stays the gate for scene content (_proposal_decide, ADR 0005). The proposal's origin is the event's publishing adapter (the event originated it). Any severity may be actioned (a low/medium event can require a change too); only an `open` or `batched` event can be actioned — an already-actioned event errors already_actioned, an expired one invalid_event_state (expiry wins: the lazy sweep inside the action expires a batched event past its bounded lifetime first). The event state is pre-checked BEFORE the scene write (an unknown event errors unknown_event before any proposal is created — a proposal never dangles without its event reference); the documented race: an event expiring between the pre-check and the action write fails the action with invalid_event_state — the proposal this call created is compensated (removed through the same locked store), so a failure leaves no orphan proposal (v0.10 T1 A1: either both or neither observable). The lifecycle is recorded in the command log (cmd:event-actioned, actor = the event's publishing adapter), reported as command_id.",
      inputSchema: {
        event_id: z
          .string()
          .describe("The evt: id of the event to action (grammar evt:<slug>; invalid_input otherwise)."),
        space_id: z
          .string()
          .describe("Scene space the proposal is created in (the _scene_propose space_id semantics)."),
        change_kind: z
          .enum([...CHANGE_KINDS])
          .describe("Kind of change the proposal requests (the _scene_propose change_kind)."),
        target: z.string().describe("What the proposal affects (element key, id or free description)."),
        preview: z.string().describe("Human-readable preview shown before the decision."),
        payload: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Change payload; validated at propose time against change_kind (the _scene_propose payload semantics)."),
      },
      // A write, not destructive: the proposal is appended to the scene and
      // the event transitions to actioned; nothing is removed. The proposal→
      // decision discipline is the gate.
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        assertValidSpaceId(args.space_id);
        // v0.10 T3 (C2): the event_id grammar is checked BEFORE the exact-id
        // pre-check (the documented contract: "grammar evt:<slug>; invalid_input
        // otherwise") — a malformed id never reaches the unknown_event branch
        // (the domain's actionEvent validates the same grammar first; the
        // pre-check now agrees with it — grammar-before-exact-id ordering).
        if (typeof args.event_id !== "string" || !EVENT_ID_PATTERN.test(args.event_id)) {
          throw new FathomValidationError(
            `invalid event_id '${String(args.event_id)}' (expected the event id grammar ${EVENT_ID_PATTERN.source})`,
            "invalid_input",
          );
        }
        // Validate the payload against the change_kind before touching the
        // filesystem (the _scene_propose convention).
        const validatedPayload =
          args.payload !== undefined
            ? validatePayloadForKind(args.change_kind, args.payload)
            : undefined;
        // Pre-check the event BEFORE the scene write: an unknown /
        // already-actioned / expired event must fail before a proposal is
        // created (a proposal never dangles without its event reference).
        const boardBefore = getBoard(scenesDir);
        const event = (boardBefore.events ?? []).find(
          (candidate) => candidate.event_id === args.event_id,
        );
        if (!event) {
          throw new FathomIntegrityError(`event '${args.event_id}' does not exist`, "unknown_event");
        }
        if (event.state === "actioned") {
          throw new FathomIntegrityError(
            `event '${event.event_id}' is already actioned (proposal '${event.proposal_id}')`,
            "already_actioned",
          );
        }
        if (event.state === "expired") {
          throw new FathomIntegrityError(
            `event '${event.event_id}' expired before it could be actioned (batched lifetime elapsed)`,
            "invalid_event_state",
          );
        }
        // 1. The proposal through the existing _scene_propose discipline: the
        // scene write commits first (the origin is the event's adapter — the
        // event originated it).
        let createdProposalId = "";
        await updateScene(scenesDir, args.space_id, (scene) => {
          const before = new Set(scene.semantic_layer.agent_actions.map((a) => a.proposal_id));
          const next = proposeAction(scene, {
            change_kind: args.change_kind,
            target: args.target,
            preview: args.preview,
            origin: event.adapter_id,
            ...(validatedPayload !== undefined ? { payload: validatedPayload } : {}),
          });
          const added = next.semantic_layer.agent_actions.filter(
            (action) => !before.has(action.proposal_id),
          );
          if (added.length !== 1) {
            throw new FathomProposalError(
              `expected exactly one new proposal after _event_action, found ${added.length}`,
              "internal",
            );
          }
          // v0.9 T1: stamp the proposal record's provenance trace (the
          // event's adapter origin is not a session id: the proposal act is
          // the anchor).
          stampProposalRecordTrace(added[0]);
          createdProposalId = added[0].proposal_id;
          return next;
        });
        // 2. The event records actioned with the proposal reference (the
        // board write; the domain re-checks the state and sweeps).
        // v0.10 T1 (A1): the proposal (step 1) and the event update (step 2)
        // are two transactions with no shared lock — an undocumented failure
        // between them would leave an orphan proposal without its event
        // reference. Compensate: a failed board write removes the proposal
        // this call created (best-effort scene write through the same locked
        // store), so a failure leaves either both or neither observable. The
        // original error propagates; if the compensation itself fails, the
        // orphan window is documented (the store failure is the root cause;
        // the compensation removes only the proposal this call created).
        let actionedEvent: BoardEvent | undefined;
        let nextBoard: Board;
        try {
          nextBoard = await updateBoard(scenesDir, (current) => {
            const next = actionEvent(current, {
              event_id: args.event_id,
              proposal_id: createdProposalId,
            });
            actionedEvent = (next.events ?? []).find(
              (candidate) => candidate.event_id === args.event_id,
            );
            if (!actionedEvent) {
              throw new FathomIntegrityError(
                "actionEvent did not record the actioned event",
                "internal",
              );
            }
            return next;
          });
        } catch (boardError) {
          // A1 compensation: remove the proposal this call created so the
          // failure leaves no dangling proposal without its event reference.
          try {
            await updateScene(scenesDir, args.space_id, (scene) => {
              const remaining = scene.semantic_layer.agent_actions.filter(
                (action) => action.proposal_id !== createdProposalId,
              );
              if (remaining.length === scene.semantic_layer.agent_actions.length) {
                // The proposal is already gone (a concurrent removal): the
                // compensation has nothing to remove.
                return scene;
              }
              return {
                ...scene,
                semantic_layer: { ...scene.semantic_layer, agent_actions: remaining },
              };
            });
          } catch {
            // Compensation failed: the original error still propagates (the
            // store failure is the root cause; the residual orphan window is
            // documented above).
          }
          throw boardError;
        }
        if (!actionedEvent) {
          throw new FathomIntegrityError("actionEvent produced no result", "internal");
        }
        // The lifecycle is recorded (best-effort); the actor is the event's
        // publishing adapter. Any sweep expiries inside the action are
        // recorded too.
        const commandId = recordEventCommand("cmd:event-actioned", event.adapter_id, {
          event_id: actionedEvent.event_id,
          proposal_id: createdProposalId,
          severity: actionedEvent.severity,
          kind: actionedEvent.kind,
        });
        for (const expired of expiredEventTransitions(boardBefore, nextBoard)) {
          recordEventCommand("cmd:event-expired", event.adapter_id, {
            event_id: expired.event_id,
            adapter_id: expired.adapter_id,
            severity: expired.severity,
            kind: expired.kind,
          });
        }
        return ok({
          event: actionedEvent,
          proposal_id: createdProposalId,
          ...(commandId !== undefined ? { command_id: commandId } : {}),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // v0.9 T2 scheduler (odd/tasks/fathom-core-v0.9.md): priority classes on
  // work items. `_priority_set` assigns the additive optional
  // realtime|soft|deferred class (default soft) to a pending handoff, an
  // awaiting-action event or a pending proposal (the board-side registry
  // `proposal_priorities[]` — the scene schema is frozen at 0.7.0, so the
  // proposal record itself cannot carry the class). The lifecycle is recorded
  // in the append-only command log as part of the committed unit (v0.10 T1
  // A2 — strict, not best-effort): cmd:priority-set. The scheduling state
  // renders behind the additive `_board_pulse` scheduling dimension
  // (boardPulse).
  // ---------------------------------------------------------------------------

  /**
   * v0.9 T2: record a scheduling mutation in the append-only command log
   * (the T1 `cmd:` grammar). v0.10 T1 (A2): STRICT — the priority-set record
   * is part of the committed unit: a log failure (missing/corrupt log, lock
   * contention) propagates so the caller compensates the board write and the
   * failure path leaves state unchanged. A committed scheduling change always
   * has its log record, and success always carries the command_id.
   */
  function recordSchedulingCommand(
    kind: string,
    actor: string,
    payload: Record<string, unknown>,
  ): string {
    return recordCommandWithPolicy(kind, actor, payload, undefined, "strict");
  }

  // Tool: _priority_set (v0.9 T2: the scheduler's class assignment)
  server.registerTool(
    "_priority_set",
    {
      title: "Set a work item's priority class",
      description:
        "Assign or replace the priority class of a live work item (v0.9 T2 scheduler — the AOS kernel pattern absorbed: work carries declared speed classes, arXiv 2607.25076 / 2608.03214): realtime | soft | deferred (the domain owns the enum — invalid_input otherwise; the default when a record carries no class is soft, PRIORITY_DEFAULT). The entity is dispatched by id prefix: a PENDING handoff (hnd:<slug> — the record's additive priority field; unknown_handoff for an unknown id, already_decided for a decided handoff — a decided handoff is a historical record), an awaiting-action event (evt:<slug> — open/batched events carry the class; unknown_event for an unknown id, invalid_event_state for an expired/actioned event — terminal records; the class NEVER changes the routing tier: severity gates the interruption, v0.8 T4 untouched — a high event stays open whatever its class), or a PENDING proposal (prp:<slug> — the board-side registry proposal_priorities[] upserts one entry { proposal_id, priority, set_at }, latest wins keyed by proposal_id; the scene schema is frozen at 0.7.0 with additionalProperties: false and the _scene_propose input shape is frozen, so the proposal record itself cannot carry the class; unknown_proposal for an unknown id, already_decided for a decided proposal). The proposal's existence and pending state are pre-checked by a scene scan at this layer (the board store holds no scene data — the _event_action pre-check precedent) BEFORE the board lock is acquired (v0.36 T3: no scene read under the board lock — the documented TOCTOU is accepted, the batchVersionPreconditions class); a malformed prp: id errors invalid_input before the scan. Validation precedence: the actor (invalid_input on a blank actor), the prp: grammar, the scene scan, then the domain (the entity grammar per prefix, the priority enum, the existence/state guards). The lifecycle is recorded in the command log (cmd:priority-set, actor = the actor) as part of the committed unit — success always reports command_id; a command-log failure fails the operation and leaves the board unchanged (v0.10 T1 A2). `actor` must be a non-empty string; the runtime cannot verify human vs agent identity (the documented limitation). v0.10 T2: the prp: pre-check scan skips-and-reports unreadable scene files (additive `skipped_scenes` output when a scene was skipped; one corrupt file never aborts the scan), and the evt: path runs the lazy expiry sweep like the other event mutations (a batched event past its bounded lifetime expires first — expiry wins — and each transition is recorded as cmd:event-expired). Never writes scene content; the class is scheduling metadata, never a gate (S4) — the proposal→decision discipline (ADR 0005) stays the only approval point.",
      inputSchema: {
        entity_id: z
          .string()
          .describe(
            "The entity to classify, dispatched by id prefix: a handoff (hnd:<slug>), an event (evt:<slug>) or a pending proposal (prp:<slug>).",
          ),
        priority: z
          .string()
          .describe(
            "The priority class: realtime | soft | deferred (the domain owns the enum — invalid_input otherwise; the default when a record carries no class is soft).",
          ),
        actor: z
          .string()
          .describe("Actor assigning the class (non-empty; recorded in the command log)."),
      },
      // A write, not destructive: the class is assigned/replaced on the
      // record (or the registry entry); nothing is removed. Scheduling
      // metadata, never a gate.
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        // The actor is validated at the boundary before any read (the
        // command-log actor convention).
        requireActor(args.actor);
        // v0.10 T2 (B5): the pre-call board, for the lazy-sweep expiry diff
        // (expiredEventTransitions). The A2 compensation no longer restores
        // it — it uses the surgical inverse below (review-f8b72b8c52a07b7e).
        let previousBoard: Board | undefined;
        // v0.10 T1 (A2, corrected per review-f8b72b8c52a07b7e): the surgical
        // inverse — undoes ONLY this call's board change, built in the mutator.
        let inverse: ((board: Board) => Board) | undefined;
        // v0.10 T2 (B2): the scenes the prp: pre-check scan could not read
        // (skip-and-report; additive `skipped_scenes` output on success).
        const skippedScenes: string[] = [];
        // v0.10 T2 (B5): the committed board — the lazy sweep inside
        // setPriority may have expired batched events (the transitions are
        // recorded as cmd:event-expired, the _event_publish discipline).
        let nextBoard: Board | undefined;
        // v0.36 T3 (S5): the prp: pre-check runs BEFORE the board lock is
        // acquired, so no board writer is blocked for O(S) validated scene
        // reads (Risk: item 4 — board lock scope). The documented TOCTOU is
        // accepted (the batchVersionPreconditions class): the board store
        // holds no scene data, so the scene scan that proves the proposal
        // exists and is pending runs at this layer (the _event_action
        // pre-check precedent). The grammar is checked BEFORE the scan (a
        // malformed id never triggers it).
        if (args.entity_id.startsWith("prp:")) {
          // Preserve the baseline error precedence: updateBoard loaded the
          // board (and surfaced board_not_found / invalid board) BEFORE the
          // mutate callback checked the prp: grammar or scanned scenes. This
          // lockless pre-read keeps that ordering (the same documented TOCTOU
          // class as the scan below) without holding the board lock during
          // the scene scan. On a nonexistent scenesDir it surfaces the typed
          // board_not_found rather than a raw readdir ENOENT.
          getBoard(scenesDir);
          if (!PROPOSAL_ID_PATTERN.test(args.entity_id)) {
            throw new FathomValidationError(
              `invalid entity_id '${args.entity_id}' (expected the proposal id grammar ${PROPOSAL_ID_PATTERN.source})`,
              "invalid_input",
            );
          }
          let found: "pending" | "decided" | undefined;
          for (const name of readdirSync(scenesDir)) {
            if (!name.endsWith(".json")) continue;
            let spaceId: string;
            try {
              // decodeURIComponent throws on a malformed percent-escaped
              // filename; a single bad entry must never fail the scan.
              spaceId = decodeURIComponent(basename(name, ".json"));
            } catch {
              continue;
            }
            if (!SPACE_ID_PATTERN.test(spaceId)) continue;
            let scene: Scene;
            try {
              scene = getScene(scenesDir, spaceId);
            } catch {
              // v0.10 T2 (B2): skip-and-report — one corrupt scene file
              // must not abort the whole pre-check scan (the listing
              // convention: a single bad entry never fails the scan). The
              // skipped scenes are reported: the additive `skipped_scenes`
              // output on success, the unknown_proposal message when the
              // proposal is not found among the readable scenes.
              skippedScenes.push(spaceId);
              continue;
            }
            const action = scene.semantic_layer.agent_actions.find(
              (candidate) => candidate.proposal_id === args.entity_id,
            );
            if (action) {
              found = action.state === "pending" ? "pending" : "decided";
              break;
            }
          }
          if (found === undefined) {
            throw new FathomProposalError(
              `unknown proposal_id: '${args.entity_id}'` +
                (skippedScenes.length > 0
                  ? ` (the scene scan skipped ${skippedScenes.length} unreadable scene(s): ${skippedScenes.join(", ")})`
                  : ""),
              "unknown_proposal",
            );
          }
          if (found === "decided") {
            throw new FathomProposalError(
              `proposal '${args.entity_id}' is already decided (only pending proposals carry a scheduling class)`,
              "already_decided",
            );
          }
        }
        await updateBoard(scenesDir, (current) => {
          previousBoard = current;
          // The domain owns the dispatch (the entity grammar per prefix, the
          // priority enum, the existence/state guards) and the write. v0.10
          // T2 (B5): the lazy expiry sweep runs inside setPriority on the
          // evt: path (the actionEvent precedent — expiry wins).
          const next = setPriority(current, {
            entity_id: args.entity_id,
            priority: args.priority,
          });
          nextBoard = next;
          // v0.10 T1 (A2, corrected): capture the surgical inverse (undoes
          // ONLY this call's board change) from the pre-call/committed boards.
          inverse = buildPrioritySetInverse(current, next, args.entity_id);
          return next;
        });
        // v0.10 T1 (A2): STRICT command recording — success ALWAYS carries
        // the command_id; a write failure compensates with the surgical
        // inverse (undoes ONLY this call's board change).
        let commandId: string;
        try {
          commandId = recordSchedulingCommand("cmd:priority-set", args.actor, {
            entity_id: args.entity_id,
            priority: args.priority,
          });
        } catch (error) {
          // v0.10 T1 (A2, corrected per review-f8b72b8c52a07b7e): the
          // compensation is SURGICAL — the inverse undoes ONLY this call's
          // board change, so concurrent writers' commits to other records
          // survive (the whole-snapshot restore this replaces lost them — a
          // lost-update class). Best-effort locked rewrite: if it fails, the
          // original error still propagates (the store failure is root cause).
          if (inverse !== undefined) {
            try {
              await updateBoard(scenesDir, inverse);
            } catch {
              // Compensation failed: the original error still propagates.
            }
          }
          throw error;
        }
        // v0.10 T2 (B5): the lazy sweep inside setPriority may have expired
        // batched events past their bounded lifetime: record each transition
        // (best-effort, the _event_publish/_event_action discipline). Only
        // after the strict cmd:priority-set record succeeded — a compensated
        // failure rolled the sweep back with the board.
        if (previousBoard !== undefined && nextBoard !== undefined) {
          for (const expired of expiredEventTransitions(previousBoard, nextBoard)) {
            recordEventCommand("cmd:event-expired", args.actor, {
              event_id: expired.event_id,
              adapter_id: expired.adapter_id,
              severity: expired.severity,
              kind: expired.kind,
            });
          }
        }
        return ok({
          entity_id: args.entity_id,
          priority: args.priority,
          command_id: commandId,
          // v0.10 T2 (B2): additive output — present only when the prp:
          // pre-check scan skipped an unreadable scene (the truncated-only
          // convention).
          ...(skippedScenes.length > 0 ? { skipped_scenes: skippedScenes } : {}),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // v0.9 T4 routines + REM compaction (odd/tasks/fathom-core-v0.9.md): the
  // MAGMA pattern absorbed — recurring proposal patterns become draft routines
  // promoted after two successful applications. `_routine_list` is the read
  // surface over the board-side routine ledger; `_routine_set` is the
  // human-actor promote/demote override (the _delegation_add convention);
  // `_command_log_compact` is the REM compaction (anchor-preserving bounded
  // retention of the command log). The observation path is the existing
  // proposal flow (the _proposal_decide hook above); the lifecycle is recorded
  // in the command log (cmd:routine-promoted / cmd:routine-demoted /
  // cmd:log-compacted, best-effort, the T2/T3 relation-command discipline).
  // ---------------------------------------------------------------------------

  // Tool: _routine_list (v0.9 T4: the routine ledger — read-only)
  server.registerTool(
    "_routine_list",
    {
      title: "List routines",
      description:
        "Read-only view of the board-side routine ledger (v0.9 T4 routines — the MAGMA pattern absorbed: recurring proposal patterns become draft routines promoted after two successful applications): returns { routines: [{ routine_id, pattern_key, state, success_count, created_at, promoted_at?, last_success_at? }], total } for the additive optional board field routines[] (S3: stored boards stay valid; a board without the field reads as empty). A routine is born `draft` on the first observed success of a pattern and promotes to `active` at the two-success threshold (the observation path is the existing proposal flow: an accepted/modified _proposal_decide decision observes the proposal's edit shape — pat:relate:<rel_type body>, pat:create:<category>, pat:unrelate:any, pat:<change_kind>:any). Optional filter: state (exact match, draft | active — the domain owns the enum, invalid_input otherwise). The lifecycle is recorded in the command log (cmd:routine-promoted / cmd:routine-demoted); manual promote/demote is the _routine_set human-actor operation. Never mutates anything.",
      inputSchema: {
        state: z
          .string()
          .optional()
          .describe("Optional state filter: draft | active (the domain owns the enum)."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        // The state filter is validated by the domain (listRoutines) — the
        // _relation_list rel_type precedent (the boundary validates the space
        // grammar; this tool reads the board, no space filter).
        const board = getBoard(scenesDir);
        const routines = listRoutines(
          board,
          args.state !== undefined ? { state: args.state as RoutineState } : {},
        );
        return ok({ routines, total: routines.length });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _routine_set (v0.9 T4: the human-actor routine override)
  server.registerTool(
    "_routine_set",
    {
      title: "Promote or demote a routine",
      description:
        "Manually promote or demote a routine in the board-side routine ledger (v0.9 T4 routines — the human-actor override, the _delegation_add convention, never the proposal flow: the routine ledger is board state, not scene content). A routine is born `draft` on the first observed success and promotes to `active` automatically at the two-success threshold (the observation path); this tool is the manual path: `active` promotes a draft (stamps promoted_at, the success_count kept), `draft` demotes an active routine (clears promoted_at, KEEPS the success_count — honest telemetry; the demotion sticks: the automatic crossing rule never re-promotes a routine above the threshold, so re-activation is a fresh human decision). Validation precedence: actor (invalid_input on a blank actor) -> the domain (routine_id grammar invalid_input -> state enum invalid_input -> unknown_routine -> already_active / already_draft). The lifecycle is recorded in the command log (cmd:routine-promoted / cmd:routine-demoted, actor = the actor, board-level — no space_id), reported as command_id (best-effort, the T2/T3 relation-command discipline). `actor` must be a non-empty string; the runtime cannot verify human vs agent identity (the documented limitation). Never writes scene content; the routine ledger is telemetry about the proposal→decision flow, never a bypass of it (S4).",
      inputSchema: {
        routine_id: z
          .string()
          .describe("The rtn: id of the routine (must exist in the board ledger)."),
        state: z
          .string()
          .describe("The target state: draft | active (the domain owns the enum)."),
        actor: z
          .string()
          .describe("Human actor promoting/demoting the routine (non-empty; recorded in the command log)."),
      },
      // A write, not destructive: the state transition is recorded; nothing is
      // removed (a demotion keeps the success_count — honest telemetry).
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      try {
        // The actor is validated at the boundary before any read (the
        // command-log actor convention).
        requireActor(args.actor, "only a human promotes/demotes routines");
        let routine: Routine | undefined;
        await updateBoard(scenesDir, (current) => {
          // The domain owns the dispatch (the routine_id grammar, the state
          // enum, the existence/state guards) and the write.
          const next = setRoutineState(current, {
            routine_id: args.routine_id,
            state: args.state,
          });
          routine = (next.routines ?? []).find((r) => r.routine_id === args.routine_id);
          if (!routine) {
            // Unreachable unless the domain regresses; the internal-guard
            // discipline: an internal guard is an integrity error.
            throw new FathomIntegrityError(
              "setRoutineState did not record the routine",
              "internal",
            );
          }
          return next;
        });
        if (!routine) {
          throw new FathomIntegrityError("setRoutineState produced no result", "internal");
        }
        const kind = args.state === "active" ? "cmd:routine-promoted" : "cmd:routine-demoted";
        const commandId = recordRoutineCommand(kind, args.actor, {
          routine_id: routine.routine_id,
          pattern_key: routine.pattern_key,
          state: args.state,
          success_count: routine.success_count,
        });
        return ok({ routine, ...(commandId !== undefined ? { command_id: commandId } : {}) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _command_log_compact (v0.9 T4: the REM compaction)
  server.registerTool(
    "_command_log_compact",
    {
      title: "Compact the command log (REM)",
      description:
        "Compact the append-only command log with anchor-preserving bounded retention (v0.9 T4 REM — the bounded retention the log lacked since v0.8 T1): keep the last `keep` entries (integer 1..500, default 100) PLUS every provenance anchor — entries referenced by a crystallization evidence[].command_id or by a command-sourced provenance_trace.source_id (a clog:<slug> entry id keeps the exact entry; a cmd:<slug> kind keeps EVERY entry of that kind) — survive regardless of age/position. Anchor-preserving retention, never blind truncation (S4): compaction never destroys an anchor (provenance/crystallization references stay resolvable). An EXPLICIT operation (never an automatic sweep on write — a sweep would make the log non-deterministic); the compaction is recorded as cmd:log-compacted (best-effort) ONLY when it removed something — a no-op never appends to the log it compacts. A scene file that fails to read or validate ABORTS the compaction with its typed error (never proceed while an anchor source is unreadable). Validation: actor (invalid_input on a blank actor) -> keep bounds (invalid_input). `actor` must be a non-empty string; the runtime cannot verify human vs agent identity (the documented limitation). Destructive: the removed non-anchor entries are gone (the anchor preservation is the S4 guarantee, the removal is still irreversible).",
      inputSchema: {
        keep: z
          .number()
          .optional()
          .describe(
            "The keep window: recent entries to retain (integer 1..500). Absent: 100. Provenance anchors survive regardless.",
          ),
        actor: z
          .string()
          .describe("Human actor compacting the log (non-empty; recorded in the command log)."),
      },
      // Destructive: the removed non-anchor log entries are gone irreversibly
      // (the anchor-preserving retention is the S4 guarantee; the removal is
      // still irreversible — the _adapter_remove class).
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async (args) => {
      try {
        // The actor is validated at the boundary before any read (the
        // command-log actor convention).
        requireActor(args.actor, "only a human compacts the command log");
        const result = compactCommandLog(
          scenesDir,
          args.keep !== undefined ? { keep: args.keep } : {},
        );
        // The compaction is recorded ONLY when it removed something: a no-op
        // never appends to the log it compacts (the stored file stays
        // byte-identical).
        let commandId: string | undefined;
        if (result.removed > 0) {
          commandId = recordRoutineCommand("cmd:log-compacted", args.actor, {
            keep: result.keep,
            removed: result.removed,
            preserved_anchors: result.preserved_anchors,
            total_before: result.total_before,
            total_after: result.total_after,
          });
        }
        return ok({ ...result, ...(commandId !== undefined ? { command_id: commandId } : {}) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // Tool: _version_restore (backlog sweep T1: the deferred version-restore
  // API — INV-17 «restaurar escena, conservar la sesión», BRD FR-19 Time
  // Travel / FR-26 Version history)
  server.registerTool(
    "_version_restore",
    {
      title: "Restore a version",
      description:
        "Restore a board version of a space (backlog sweep T1 — the deferred version-restore API, INV-17 «restaurar escena, conservar la sesión», BRD FR-19 Time Travel / FR-26 Version history): a HUMAN-ACTOR operation (the _routine_set convention, never the proposal flow — ADR 0005 untouched). Writes the version's stored scene snapshot (the separate <scenesDir>/version-snapshots.json store — board.json stays small) into the space scene atomically under the scene lock (validate-before-write, INV-13), creates a NEW immutable version record (parent_version_id = the restored version id, anchored to the space's active branch — created via addBranch when the space has none, so missing_branch never leaks — with its own snapshot) and records the lifecycle in the command log (cmd:version-restored, actor = the actor, space-scoped), reported as command_id (best-effort, the T2/T3 relation-command discipline). Sessions are NEVER touched («conservar la sesión»: a restore never deletes sessions). Validation precedence — BEFORE any filesystem access: blank actor -> invalid_input (the command-log actor convention); version_id outside the grammar (" + VERSION_ID_GRAMMAR + ") -> invalid_input; then the lookups: unknown version -> unknown_version; a version recorded without a snapshot (the pre-change era) -> version_snapshot_unavailable (a typed error, never a crash, never a silent no-op). `actor` must be a non-empty string; the runtime cannot verify human vs agent identity (the documented limitation). Never a silent agent write: restoring is a human decision over the version chain.",
      inputSchema: {
        version_id: z
          .string()
          .describe("The ver: id of the version to restore (must exist in the board; grammar " + VERSION_ID_GRAMMAR + ")."),
        actor: z
          .string()
          .describe("Human actor restoring the version (non-empty; recorded as the new version author and in the command log)."),
        label: z
          .string()
          .optional()
          .describe("Optional human-readable label recorded on the new version record."),
      },
      // Destructive (backlog sweep T1, R1-003): the restore overwrites the
      // live scene with the version's stored snapshot. The overwritten content
      // is preserved as a recoverable `pre_restore_version` backup (R4-002), but
      // the live scene is replaced — the destructive class (MCP convention).
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async (args) => {
      try {
        // The actor is validated at the boundary before any filesystem access
        // (the command-log actor convention), then the version_id grammar —
        // both before the unknown_version lookup (the _routine_set precedence).
        requireActor(args.actor, "only a human restores versions");
        if (typeof args.version_id !== "string" || !VERSION_ID_PATTERN.test(args.version_id)) {
          throw new FathomValidationError(
            `invalid version_id '${String(args.version_id)}' (expected the version id grammar ${VERSION_ID_GRAMMAR})`,
            "invalid_input",
          );
        }
        // The domain owns the rest (the version/snapshot lookups, the writes,
        // the command log) and re-validates its input before any access.
        const result = await restoreVersion(scenesDir, {
          version_id: args.version_id,
          actor: args.actor,
          ...(args.label !== undefined ? { label: args.label } : {}),
        });
        return ok({
          scene: result.scene,
          version: result.version,
          ...(result.pre_restore_version !== undefined
            ? { pre_restore_version: result.pre_restore_version }
            : {}),
          ...(result.command_id !== undefined ? { command_id: result.command_id } : {}),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  return server;
}

// --- Entrypoint --------------------------------------------------------------

export async function main(): Promise<void> {
  // The factory resolves scenesDir (option -> FATHOM_SCENES_DIR -> ./scenes).
  const server = createFathomMcpServer({});
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function invokedAsMainModule(): boolean {
  const entry = process.argv[1];
  return typeof entry === "string" && import.meta.url === pathToFileURL(entry).href;
}

if (invokedAsMainModule()) {
  main().catch((error: unknown) => {
    // Diagnostics go to stderr only; stdout carries the MCP protocol exclusively.
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`fathom-mcp: ${message}\n`);
    process.exit(1);
  });
}