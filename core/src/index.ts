/**
 * @fathom/core — FATHOM semantic core public surface (contract v0.4).
 *
 * Frozen API names (odd/tasks/fathom-core-v0.2.md «API pública 0.2.0» +
 * odd/tasks/fathom-core-v0.3.md «Contrato 0.3.0 congelado»): schema
 * validation, pure scene builders, stable keys, agent proposals (now with
 * batches, candidate-set variants and comment -> proposal, ADR 0013/0014),
 * the atomic locked scene store, the board document (board.json),
 * hierarchical exploration spaces and consolidation (ADR 0009), harness
 * adapter sessions with the question/answer channel (ADR 0011/0014),
 * batch-anchored versions and the 0.1.0/0.2.0/0.3.0 -> 0.4.0 scene upgrade.
 * T2/T3 read these signatures from here.
 *
 * v0.4 (odd/tasks/fathom-core-v0.4.md, contract still 0.3.0) adds primary
 * space registration (`createPrimarySpace`), the validated context append
 * (`recordContext`) and hardens `proposalFromComment` (source_comment_id
 * grammar through proposeAction input + `target_mismatch` payload anchoring)
 * and the question/answer channel bounds.
 *
 * v0.8 (odd/tasks/fathom-core-v0.8.md T1, contract still 0.3.0) adds the
 * append-only typed command log (`recordCommand`/`listCommands`,
 * `core/src/command-log.ts`): the log of typed commands the v0.8 features
 * (T2-T4) record their mutations through, stored in its own file
 * (`<scenesDir>/command-log.json`, never inside board.json) and read
 * read-only as replay-as-read (rendering the command sequence, never
 * re-applying it).
 *
 * v0.8 T2 (odd/tasks/fathom-core-v0.8.md, contract 0.4.0) adds the typed
 * relation layer (`core/src/relations.ts`): first-class typed semantic edges
 * between living scene elements in the additive `semantic_layer.relations[]`
 * collection (`addRelation`/`removeRelation`/`listRelations`), the `relate`/
 * `unrelate` change_kinds carrying relation edits through the proposal→
 * decision flow (ADR 0005), and the scene contract bump 0.3.0 → 0.4.0 with
 * upgrade on read (stored 0.1.0/0.2.0/0.3.0 scenes stay readable; the lift
 * adds the relations collection empty).
 *
 * v0.8 T3 (odd/tasks/fathom-core-v0.8.md, contract still 0.3.0) adds the
 * agent org chart (`core/src/org-chart.ts`): delegation links (board topology
 * drawn/removed through human-actor operations, `addDelegationLink`/
 * `removeDelegationLink`) and handoffs of work (proposal→decision records,
 * `proposeHandoff`/`decideHandoff`) as additive optional board fields
 * (`delegation_links[]`, `handoffs[]` — S3: stored boards stay valid), the
 * `buildOrgChart` team view feeding the `_board_pulse` org_chart dimension,
 * and the `removeAdapter` cascade that keeps org chart traces from dangling.
 *
 * v0.8 T4 (odd/tasks/fathom-core-v0.8.md, contract still 0.3.0) adds the
 * tiered event channel (`core/src/events.ts`): harness adapters publish
 * events with severity (`publishEvent`) and the board routes them by tier —
 * high events are born `open` and interrupt the Agent Inbox (`listInbox`
 * surfaces open events with their age); low/medium events are born `batched`,
 * batch into the `_board_pulse` events dimension (`buildEventBatch`) and
 * expire after a bounded lifetime (the lazy sweep inside every event
 * mutation — a state transition, cheap, no model calls). An event that
 * requires a change becomes a proposal through the existing `_scene_propose`
 * discipline (`actionEvent` records `actioned` with a `proposal_id`
 * reference — never a silent write). Additive optional board field
 * `events[]` (S3: stored boards stay valid); the lifecycle is recorded in the
 * command log by the MCP layer (`cmd:event-published` / `cmd:event-actioned`
 * / `cmd:event-expired`).
 *
 * v0.9 T1 (odd/tasks/fathom-core-v0.9.md, contract 0.5.0) adds the
 * provenance layer (`core/src/provenance.ts`): the additive optional
 * `provenance_trace` production anchor `{ source_kind: session|proposal|
 * command|manual, source_id?, created_at }` on every scene element and typed
 * relation — the applier paths stamp it from the acting context (the
 * proposal→decision flow stamps `proposal`, a session origin stamps
 * `session`, a command-logged mutation stamps `command`, direct writes stamp
 * `manual`), and `buildSceneHistory` is the read-only navigable version
 * chain on the command-log spine (records oldest-first, each linked to its
 * command-log entries where one exists; bounded like every v0.8 read). The
 * scene contract bumps 0.4.0 → 0.5.0 with upgrade on read (stored 0.4.0
 * scenes lift additively; the lift does NOT backfill traces — elements
 * without the field stay valid). S2/S3: additive optional fields only; the
 * 34 existing MCP tools keep their exact frozen shape (`_scene_history` is
 * the additive 35th tool). S4: provenance is metadata, never a gate — no
 * model calls, cheap state, the ADR 0005 discipline untouched.
 *
 * v0.9 T2 (odd/tasks/fathom-core-v0.9.md, contract still 0.5.0) adds the
 * scheduler with priority classes (`core/src/scheduler.ts`): work carries a
 * declared speed class (`realtime|soft|deferred`, default `soft`) as an
 * additive optional field on handoffs (`board.handoffs[].priority`) and
 * events (`board.events[].priority`); pending proposals carry the class in
 * the board-side registry `board.proposal_priorities[]` (the scene schema
 * is frozen at 0.5.0 with `additionalProperties: false` and the
 * `_scene_propose` input shape is frozen, so the proposal record itself
 * cannot carry it). `setPriority` classifies a live item (pending handoff /
 * awaiting-action event / pending proposal; terminal items are historical
 * records); `buildSchedulingState` renders the cheap scheduling state —
 * counts per class, the age-based budget's overdue/aging per class and the
 * next-due hint — behind the additive `_board_pulse` scheduling dimension.
 * Severity still gates the interruption (v0.8 T4 untouched); the class
 * orders the queue and budgets the deadline. The lifecycle is recorded in
 * the command log by the MCP layer (`cmd:priority-set`; `_priority_set` is
 * the additive 36th tool). S2/S3: board.json gains additive optional fields
 * only; stored boards stay valid. S4: cheap state, no model calls, no new
 * gates.
 *
 * v0.9 T3 (odd/tasks/fathom-core-v0.9.md, contract 0.6.0) adds
 * crystallization with evidence (`core/src/crystallization.ts`): the
 * Nowledge-Mem progressive-disclosure pattern absorbed (Trace -> Unit ->
 * Crystal) — `crystallizeRelation` promotes a draft typed relation to a
 * crystal with its command-log evidence, stamping the additive optional
 * `crystallization` record `{ crystallized_at, evidence: [{ command_id,
 * observed_at? }], state }` on the relation (absence of the record IS the
 * uncrystallized draft state — the documented no-backfill choice). The
 * command-log existence check is IO at the MCP boundary (`getCommand`,
 * `unknown_command_id`); the lifecycle is recorded as
 * `cmd:relation-crystallized` by the MCP layer (`_relation_crystallize` is
 * the additive 37th tool, a human-actor operation — the _delegation_add
 * convention, never the proposal flow: crystallization is audited metadata
 * promotion, not scene content). The scene contract bumps 0.5.0 → 0.6.0 with
 * upgrade on read (stored 0.5.0 scenes lift additively; the lift does NOT
 * backfill crystallization records — relations without the field stay valid).
 * `_relation_list` gains the additive `crystallization` output field (the
 * stored record as-is; absence stays absent). S2/S3: additive optional fields
 * only; stored scenes and boards stay valid; the 36 existing MCP tools keep
 * their exact frozen shape. S4: metadata promotion, never a silent scene
 * write — no model calls, cheap state, the ADR 0005 discipline untouched.
 *
 * v0.9 T4 (odd/tasks/fathom-core-v0.9.md, contract still 0.6.0) adds
 * routines + REM compaction (`core/src/routines.ts`, `compactCommandLog` in
 * `core/src/command-log.ts`): the MAGMA pattern absorbed — recurring proposal
 * patterns become draft routines promoted after two successful applications.
 * The additive optional board ledger `board.routines[]` (S3: stored boards
 * stay valid) records `{ routine_id: rtn:<uuid>, pattern_key: pat:<segment>
 * [:<segment>]*, state: draft|active, success_count, created_at, promoted_at?,
 * last_success_at? }`. The observation path is the EXISTING proposal flow: an
 * accepted/modified `_proposal_decide` decision observes the proposal's edit
 * shape (`routinePatternKeyForProposal` derives the pattern key deterministically
 * — `pat:relate:<rel_type body>`, `pat:create:<category>`, `pat:unrelate:any`,
 * `pat:<change_kind>:any`; actor and space are deliberately not part of it);
 * `observeRoutineSuccess` births the draft on the first success and promotes
 * it at ROUTINE_PROMOTION_THRESHOLD (2 — the MAGMA two-success rule, the exact
 * crossing rule: a demoted routine is never re-promoted automatically). The
 * human-actor override `setRoutineState` (`_routine_set`, the `_delegation_add`
 * convention) promotes/demotes manually (a demotion sticks — honest telemetry,
 * the success_count kept); `listRoutines` (`_routine_list`) is the read
 * surface. The lifecycle is recorded in the command log by the MCP layer
 * (`cmd:routine-promoted` / `cmd:routine-demoted`). REM compaction
 * (`compactCommandLog`, `_command_log_compact`) is the bounded retention the
 * append-only log lacked since v0.8 T1: keep the last `keep` entries (integer
 * 1..500, default 100) PLUS every provenance anchor — crystallization
 * `evidence[].command_id` and command-sourced `provenance_trace.source_id`
 * (`clog:` exact entry / `cmd:` kind — EVERY entry of that kind) survive
 * regardless of age/position (anchor-preserving retention, never blind
 * truncation, S4); an unreadable scene aborts the compaction (never proceed
 * while an anchor source is unreadable). The 37 existing MCP tools keep
 * their exact frozen shape; no model calls, cheap state, the ADR 0005
 * discipline untouched (S4).
 *
 * Backlog sweep T1 (odd/tasks/fathom-backlog-sweep.md S2 B1, contract still
 * 0.3.0, scene contract still 0.6.0) adds the version-restore API
 * (`core/src/versions.ts`): the deferred INV-17 «restaurar escena, conservar
 * la sesión» (BRD FR-19 Time Travel / FR-26 Version history). The scene
 * content a version recorded lives in a SEPARATE snapshot store
 * (`<scenesDir>/version-snapshots.json`, `VERSION_SNAPSHOT_FILE` — the
 * command-log storage rationale: board.json stays small) written and read
 * through the INV-13 discipline (`saveVersionSnapshot`/`getVersionSnapshot`);
 * `recordRestoredVersion` is the pure board mutator appending a NEW immutable
 * version record with `parent_version_id` = the restored id; `restoreVersion`
 * is the human-actor applier behind the additive `_version_restore` tool (the
 * 41st — the _routine_set convention, never a silent agent write, ADR 0005
 * untouched): it validates actor and the version-id grammar (VERSION_ID_
 * PATTERN) before any filesystem access, writes the snapshot content into the
 * space scene under the scene lock, stores the new version's own snapshot,
 * records the new version (anchored to the space's active branch — created
 * when the space has none) and records `cmd:version-restored` best-effort.
 * Sessions are NEVER touched («conservar la sesión»). The batch-close version
 * recording path (the MCP `_proposal_decide` helper) persists the content
 * snapshot for the version it records (best-effort, like the version itself).
 * A version recorded without a snapshot (the pre-change era) fails
 * `version_snapshot_unavailable`; an unknown id fails `unknown_version`. S2/S3:
 * board.json gains no new field (the new version record is an existing
 * versions[] entry using the existing parent_version_id field); the frozen 40
 * tools keep their exact shape.
 */

// Schema validation (scene + board)
export {
  SCHEMA_VERSION,
  validateScene,
  validateBoard,
  formatValidationErrors,
  type SceneValidationError,
  type SceneValidationResult,
  type BoardValidationResult,
} from "./schema.js";

// Scene builders (pure)
export {
  createScene,
  addElement,
  updateElement,
  removeElement,
  setVisual,
  SPACE_ID_PATTERN,
  QUALIFIED_KEY_REF_PATTERN,
} from "./scene.js";

// Referential integrity check (shared by the builders and the scene store)
export { assertSceneIntegrity } from "./scene.js";

// Additive deterministic counted UI-surface tree validation (S3 advisory):
// reports the first typed issue and a counted work unit without relying on a
// wall-clock bound; public assertSceneIntegrity/assertUiSurfaceTree behaviour
// is unchanged (assertUiSurfaceTree delegates to it).
export {
  validateUiSurfaceTree,
  type UiSurfaceTreeIssue,
  type UiSurfaceTreeIssueCode,
  type UiSurfaceTreeValidation,
} from "./scene.js";

// Additive element content read (the context dimension of the «mejorar
// absolutamente todos» program): getElementContent returns ONE element's
// content by id (`el:<uuid>` or `el:<slug>`) without a whole-scene dump.
// Typed errors reuse the existing conventions: invalid grammar ->
// `invalid_input` (before any filesystem access), missing space ->
// `scene_not_found` (the getScene store convention), missing element ->
// `unknown_element` (the scene.ts integrity convention). Additive: the
// frozen 41-tool MCP surface is untouched.
export { getElementContent } from "./elements.js";

// Bulk scene assembly (v0.14, the additive bulk path for the v0.12 scale
// audit item C): assembles a valid Scene from descriptor arrays in a single
// O(N) pass — no per-element structuredClone of the whole scene, no
// per-element whole-scene validation — with the builders' per-item guards and
// typed error codes, and the ONE boundary validation (finalize:
// assertSceneIntegrity + validateScene) that keeps validate-before-write
// (INV-13) at the write boundary. Additive: the frozen 40-tool MCP surface
// and the pure-builder signatures/behavior are untouched.
export {
  buildSceneBulk,
  type BuildSceneBulkInput,
  type BulkElementInput,
  type BulkRelationInput,
} from "./bulk.js";

// Stable element keys (ADR 0010)
export {
  KEY_PATTERN,
  SEED_PREFIXES,
  normalizeKey,
  normalizeScopeKeys,
  resolveKey,
  aliasesFor,
  type KeyResolution,
} from "./keys.js";

// Agent proposals (ADR 0005) + batches, candidate sets and comment -> proposal (ADR 0013/0014)
export {
  proposeAction,
  decideProposal,
  listBatch,
  proposalFromComment,
  type ProposeActionInput,
  type DecideProposalInput,
  type ProposalFromCommentInput,
} from "./proposals.js";

// Scene store (atomic + locked, INV-13; reads upgrade stored 0.1.0/0.2.0/0.3.0 scenes)
export { sceneFilePath, saveScene, getScene, updateScene } from "./store.js";

// Scene contract upgrade (0.1.0-0.6.0 -> 0.7.0) and board
// contract upgrade (stored 0.2.0 boards -> 0.3.0)
export { upgradeScene, upgradeBoard } from "./upgrade.js";

// Provenance trace + version chain (v0.9 T1, odd/tasks/fathom-core-v0.9.md):
// the additive optional `provenance_trace` production anchor on every scene
// record (the applier paths stamp it from the acting context; direct writes
// stamp `manual`) and the read-only navigable version chain on the
// command-log spine (`buildSceneHistory`, behind the `_scene_history` tool).
// Provenance is metadata, never a gate (S4).
export {
  COMMAND_TRACE_SOURCE_PATTERN,
  PROVENANCE_TRACE_LIMIT_MIN,
  PROVENANCE_TRACE_LIMIT_MAX,
  PROVENANCE_TRACE_LIMIT_DEFAULT,
  assertSceneHistoryInput,
  buildSceneHistory,
  commandProvenanceTrace,
  manualProvenanceTrace,
  proposalProvenanceTrace,
  sessionProvenanceTrace,
  validateProvenanceTrace,
  type SceneHistory,
  type SceneHistoryCommandLink,
  type SceneHistoryEntry,
  type SceneHistoryInput,
} from "./provenance.js";

// Typed relation layer (v0.8 T2, odd/tasks/fathom-core-v0.8.md): first-class
// typed semantic edges between living scene elements in the additive
// `semantic_layer.relations[]` collection; relation edits reach scene content
// only through the proposal→decision flow (the `relate`/`unrelate` change
// kinds) and are recorded in the command log by the MCP layer.
export {
  addRelation,
  removeRelation,
  listRelations,
  type AddRelationInput,
  type ListRelationsFilter,
} from "./relations.js";

// Crystallization with evidence (v0.9 T3, odd/tasks/fathom-core-v0.9.md):
// the Nowledge-Mem progressive-disclosure pattern absorbed (Trace -> Unit ->
// Crystal) — `crystallizeRelation` promotes a draft typed relation to a
// crystal with its command-log evidence (the additive optional
// `crystallization` record; absence IS the uncrystallized draft state, the
// documented no-backfill choice). The command-log existence check is IO and
// lives at the MCP boundary (`getCommand` below, `unknown_command_id`);
// crystallization is metadata promotion, never a silent scene write (ADR
// 0005 discipline, S4) — the lifecycle is recorded as
// `cmd:relation-crystallized` by the MCP layer and the relation's
// provenance_trace is untouched.
export {
  crystallizeRelation,
  validateCrystallizationRecord,
  validateCrystallizationEvidenceEntry,
  type CrystallizeRelationInput,
} from "./crystallization.js";

// Board document (board.json): store + integrity (ADR 0009/0011 entities)
export {
  BOARD_ID,
  BOARD_FILE,
  CREDENTIAL_REF_PATTERN,
  boardFilePath,
  createBoard,
  getBoard,
  saveBoard,
  updateBoard,
  assertBoardIntegrity,
} from "./board.js";

// Hierarchical exploration spaces, primary registration (v0.4), consolidation (ADR 0009) and batch-anchored versions (ADR 0013)
export {
  createPrimarySpace,
  deriveSpace,
  addBranch,
  setBranchVerdict,
  recordBatchVersion,
  consolidate,
  type CreatePrimarySpaceInput,
  type DeriveSpaceInput,
  type AddBranchInput,
  type SetBranchVerdictInput,
  type RecordBatchVersionInput,
  type ConsolidateInput,
  type ConsolidateResult,
} from "./spaces.js";

// Version restore (backlog sweep T1, odd/tasks/fathom-backlog-sweep.md S2 B1):
// the deferred INV-17 «restaurar escena, conservar la sesión» — the separate
// snapshot store (`<scenesDir>/version-snapshots.json`, outside board.json —
// the command-log storage rationale), the pure restore-version mutator and
// the human-actor restore applier behind the additive `_version_restore` tool
// (the 41st, the _routine_set convention — never a silent agent write, ADR
// 0005 untouched). Sessions are never touched; a version recorded without a
// snapshot fails `version_snapshot_unavailable` (never a crash, never a silent
// no-op). The lifecycle is recorded as `cmd:version-restored` (best-effort).
// v0.29 (odd/tasks/fathom-snapshot-retention.md) bounds the store growth with
// the conservative domain-function delivery (NO new MCP tool; the frozen 41
// untouched): A1 dedup (`saveVersionSnapshot` stores an additive `scene_ref`
// instead of a duplicate scene copy; `getVersionSnapshot` resolves it) and A2
// explicit-only compaction (`compactVersionSnapshots` — newest N per space +
// protected entries; removals reported, never silent; no automatic sweep on
// write; a pruned version degrades through the existing typed
// `version_snapshot_unavailable`).
export {
  VERSION_SNAPSHOT_FILE,
  versionSnapshotsFilePath,
  saveVersionSnapshot,
  getVersionSnapshot,
  recordRestoredVersion,
  restoreVersion,
  compactVersionSnapshots,
  type SaveVersionSnapshotInput,
  type RecordRestoredVersionInput,
  type RestoreVersionInput,
  type RestoreVersionResult,
  type CompactVersionSnapshotsOptions,
  type CompactVersionSnapshotsResult,
} from "./versions.js";

// Harness adapter sessions, agent contexts, results (ADR 0011) and the
// question/answer channel (ADR 0014)
export {
  REDACTION_POLICY_NO_SECRETS,
  addAdapter,
  removeAdapter,
  openSession,
  transitionSession,
  questionSession,
  answerSessionQuestion,
  steerSession,
  requestSessionVariants,
  VARIANTS_COUNT_MIN,
  VARIANTS_COUNT_MAX,
  VARIANTS_COUNT_DEFAULT,
  buildAgentContext,
  recordContext,
  recordResult,
  decideResult,
  type AddAdapterInput,
  type OpenSessionInput,
  type OpenSessionResult,
  type QuestionSessionInput,
  type AnswerSessionQuestionInput,
  type SteerSessionInput,
  type RequestSessionVariantsInput,
  type BuildAgentContextInput,
  type AgentContextDerivation,
  type RecordResultInput,
  type DecideResultInput,
} from "./sessions.js";

// Agent Inbox (v0.6, odd/tasks/fathom-core-v0.6.md T1): the board-wide
// decision queue — a pure query over the scene files and the board document
// (pending proposals, awaiting_input questions, returned results), with cheap
// queue-age telemetry and per-kind totals
export {
  listInbox,
  INBOX_LIMIT_MIN,
  INBOX_LIMIT_MAX,
  INBOX_LIMIT_DEFAULT,
  type InboxItem,
  type InboxItemKind,
  type InboxListInput,
  type InboxListResult,
  type InboxTotals,
} from "./inbox.js";

// Control surface (v0.6, odd/tasks/fathom-core-v0.6.md T4): the board's live
// pulse — a pure read-only query rendering the draft vs applied separation
// (recoverability, S4), with board-level pending totals composing on top of
// the Agent Inbox aggregation (never re-implemented, so the two can never
// diverge) and the v0.8 T3 org chart team view (additive org_chart dimension)
export {
  boardPulse,
  type BoardPulse,
  type BoardPulseInput,
  type SpacePulse,
  type PulseSession,
} from "./pulse.js";

// Agent org chart (v0.8 T3, odd/tasks/fathom-core-v0.8.md): delegation links
// (board topology, human-actor operations — never the proposal flow) and
// handoffs of work (proposal→decision records, the board-level twin of the
// results discipline) as additive optional board fields; the team view feeds
// the _board_pulse org_chart dimension. The handoff lifecycle is recorded in
// the command log by the MCP layer (cmd:handoff-proposed / -accepted /
// -rejected).
export {
  addDelegationLink,
  removeDelegationLink,
  proposeHandoff,
  decideHandoff,
  removeAdapterOrgChartTraces,
  buildOrgChart,
  type AddDelegationLinkInput,
  type ProposeHandoffInput,
  type DecideHandoffInput,
  type OrgChart,
  type OrgChartMember,
  type OrgChartTotals,
} from "./org-chart.js";

// Tiered event channel (v0.8 T4, odd/tasks/fathom-core-v0.8.md): harness
// adapters publish events with severity and the board routes them by tier —
// high interrupts the inbox (open), low/medium batch into the pulse and
// expire after a bounded lifetime (the lazy sweep inside every event
// mutation). An event that requires a change becomes a proposal through the
// existing _scene_propose discipline (actioned + proposal_id, never a silent
// write). Additive optional board field `events[]` (S3); the lifecycle is
// recorded in the command log by the MCP layer (cmd:event-published /
// -actioned / -expired).
export {
  publishEvent,
  actionEvent,
  buildEventBatch,
  EVENT_TTL_BATCHED_MS,
  EVENT_SUMMARY_MAX,
  EVENT_BATCH_SUMMARY_MAX,
  type PublishEventInput,
  type ActionEventInput,
  type PulseEvents,
} from "./events.js";

// Scheduler with priority classes (v0.9 T2, odd/tasks/fathom-core-v0.9.md):
// the AOS kernel pattern absorbed — work carries declared speed classes
// (realtime|soft|deferred, default soft) and an age-based per-class budget;
// `setPriority` classifies a pending handoff, an awaiting-action event or a
// pending proposal (the board-side registry `proposal_priorities[]` — the
// scene schema is frozen, so the proposal record cannot carry the class) and
// `buildSchedulingState` renders the cheap scheduling state (counts per
// class, overdue/aging per class, next-due hints) behind the additive
// `_board_pulse` scheduling dimension. Severity still gates the interruption
// (v0.8 T4 untouched); the class orders the queue and budgets the deadline.
// The lifecycle is recorded in the command log by the MCP layer
// (cmd:priority-set).
export {
  setPriority,
  buildSchedulingState,
  PRIORITY_DEFAULT,
  PRIORITY_DUE_MS,
  type SetPriorityInput,
  type SchedulingInput,
  type SchedulingProposalInput,
  type SchedulingClassState,
  type SchedulingState,
} from "./scheduler.js";

// Routines (v0.9 T4, odd/tasks/fathom-core-v0.9.md): the MAGMA pattern
// absorbed — recurring proposal patterns become draft routines promoted after
// two successful applications. The additive optional board ledger
// `board.routines[]` (S3: stored boards stay valid); the observation path is
// the existing proposal flow (an accepted/modified `_proposal_decide`
// decision observes the proposal's edit shape via
// `routinePatternKeyForProposal`); `observeRoutineSuccess` births the draft
// and promotes it at ROUTINE_PROMOTION_THRESHOLD (2 — the exact crossing
// rule: a demoted routine is never re-promoted automatically); the human-actor
// override `setRoutineState` (`_routine_set`) promotes/demotes manually and
// `listRoutines` (`_routine_list`) is the read surface. The lifecycle is
// recorded in the command log by the MCP layer (cmd:routine-promoted /
// cmd:routine-demoted).
export {
  ROUTINE_PROMOTION_THRESHOLD,
  routinePatternKeyForProposal,
  observeRoutineSuccess,
  setRoutineState,
  listRoutines,
  type ObserveRoutineSuccessInput,
  type RoutineObservation,
  type SetRoutineStateInput,
  type ListRoutinesInput,
} from "./routines.js";

// Command log (v0.8 T1, odd/tasks/fathom-core-v0.8.md): the append-only log
// of typed commands the v0.8 features record their mutations through. Stored
// in its own file (<scenesDir>/command-log.json, never inside board.json);
// replay/audit is read-only (rendering the command sequence, never
// re-applying it); no update/delete API exists. v0.9 T4 adds the REM
// compaction (`compactCommandLog`): the explicit, anchor-preserving bounded
// retention (keep the last `keep` entries PLUS every provenance anchor —
// crystallization evidence ids and command-sourced trace references survive
// regardless of age/position; never blind truncation, S4).
export {
  COMMAND_LOG_FILE,
  COMMAND_KIND_PATTERN,
  COMMAND_LOG_LIMIT_MIN,
  COMMAND_LOG_LIMIT_MAX,
  COMMAND_LOG_LIMIT_DEFAULT,
  COMMAND_LOG_COMPACT_KEEP_MIN,
  COMMAND_LOG_COMPACT_KEEP_MAX,
  COMMAND_LOG_COMPACT_KEEP_DEFAULT,
  commandLogFilePath,
  recordCommand,
  listCommands,
  getCommand,
  compactCommandLog,
  type CommandLog,
  type CommandLogEntry,
  type RecordCommandInput,
  type CommandLogListInput,
  type CommandLogListResult,
  type CompactCommandLogInput,
  type CompactCommandLogResult,
} from "./command-log.js";

// Typed errors
export {
  FathomError,
  FathomValidationError,
  FathomIntegrityError,
  FathomKeyError,
  FathomProposalError,
  FathomStoreError,
} from "./errors.js";

// Memory-provider integrations (odd/tasks/fathom-rhizoma-adapter.md, T1):
// the generic MemoryProvider abstraction (index / search / related — other
// memory systems pluggable, S3) plus the two Rhizoma adapters —
// RhizomaMcpAdapter (MCP stdio to rhizoma-mcp: smart_search / find_related,
// the product-facing primary path) and RhizomaCliAdapter (the rhiz CLI:
// remember indexing + search fallback) — and the FATHOM_RHIZOMA_* config
// wiring (T3): deny-by-default (S1), binary detection without crashing (S2).
// The frozen 41-tool MCP surface is untouched; the adapters are consumed by
// the discovery server's additive fathom_index_scene / fathom_semantic_search.
export {
  MemoryProviderError,
  RhizomaCliAdapter,
  RhizomaMcpAdapter,
  createMemoryProvider,
  detectRhizomaProvider,
  elementText,
  fathomProvenance,
  fathomRecordId,
  parseFathomRecordId,
  resolveRhizomaConfig,
  resolveRhizomaProviderFromEnv,
  type McpToolCallResult,
  type McpToolClient,
  type MemoryIndexResult,
  type MemoryProvider,
  type MemoryRecordInput,
  type MemoryRelatedOptions,
  type MemoryRelatedTarget,
  type MemorySearchHit,
  type MemorySearchOptions,
  type RhizomaCliAdapterOptions,
  type RhizomaConfig,
  type RhizomaMcpAdapterOptions,
  type RhizomaProviderDetection,
  type RhizomaProviderKind,
  type RhizomaProviderResolution,
} from "./integrations/index.js";

// Contract types and constants
export {
  SEMANTIC_CATEGORIES,
  VISUAL_SHAPES,
  CHANGE_KINDS,
  BATCH_ID_PATTERN,
  VERSION_ID_PATTERN,
  RELATION_TYPE_PATTERN,
  RELATION_ID_PATTERN,
  UI_SURFACE_ID_PATTERN,
  UI_BOX_ID_PATTERN,
  CRYSTALLIZATION_STATES,
  DELEGATION_LINK_ID_PATTERN,
  HANDOFF_ID_PATTERN,
  DELEGATION_ENDPOINT_PATTERN,
  ADAPTER_ID_PATTERN,
  EVENT_ID_PATTERN,
  EVENT_KIND_PATTERN,
  SESSION_ID_PATTERN,
  PROPOSAL_ID_PATTERN,
  PROVENANCE_SOURCE_KINDS,
  EVENT_SEVERITIES,
  EVENT_STATES,
  HANDOFF_STATES,
  PRIORITY_CLASSES,
  ROUTINE_STATES,
  ROUTINE_ID_PATTERN,
  ROUTINE_PATTERN_KEY_PATTERN,
  SPACE_KINDS,
  SPACE_STATUSES,
  BRANCH_STATUSES,
  BRANCH_VERDICTS,
  ADAPTER_KINDS,
  SESSION_STATES,
  RESULT_KINDS,
  RESULT_STATES,
  type Scene,
  type LegacyScene010,
  type LegacyScene020,
  type LegacyScene030,
  type LegacyScene040,
  type LegacyScene050,
  type LegacyScene060,
  type LegacySemanticLayerWithRelations,
  type LegacySemanticLayer,
  type Relation,
  type CrystallizationState,
  type CrystallizationEvidenceEntry,
  type CrystallizationRecord,
  type Board,
  type Space,
  type SpaceKind,
  type SpaceStatus,
  type DerivationLink,
  type Branch,
  type BranchStatus,
  type BranchVerdict,
  type SpaceVersion,
  type VersionSnapshotEntry,
  type ResolvedVersionSnapshotEntry,
  type HarnessAdapter,
  type AdapterKind,
  type WorkSession,
  type SessionState,
  type SessionQuestion,
  type SessionAnswer,
  type SessionSteerEntry,
  type SessionVariantRequest,
  type DelegationLink,
  type Handoff,
  type HandoffState,
  type BoardEvent,
  type BoardEventState,
  type EventSeverity,
  type PriorityClass,
  type ProposalPriorityEntry,
  type Routine,
  type RoutineState,
  type WorkResult,
  type ResultKind,
  type ResultState,
  type AgentContext,
  type ContextIncludedElement,
  type ContextRelation,
  type ContextRef,
  type ContextComment,
  type HumanDecision,
  type SemanticLayer,
  type UiSurface,
  type UiBox,
  type SemanticElement,
  type SemanticCategory,
  type SemanticElementBase,
  type NodeElement,
  type EdgeElement,
  type ContainerElement,
  type DocumentElement,
  type MediaElement,
  type CommentElement,
  type AgentActionElement,
  type AgentActionVariant,
  type VisualLayer,
  type VisualElement,
  type VisualShape,
  type VisualInput,
  type Provenance,
  type ProvenanceKind,
  type ProvenanceTrace,
  type ProvenanceSourceKind,
  type AddElementInput,
  type ElementPatch,
  type KeyRegistry,
  type AliasEntry,
  type DecisionRecord,
  type ProposalState,
  type ProposalOutcome,
  type ChangeKind,
  type ProposalPayload,
  type ProposalPayloadCreate,
  type ProposalPayloadModify,
  type ProposalPayloadConnect,
  type ProposalPayloadDiscard,
  type ProposalPayloadIntegrate,
  type ProposalPayloadDeriveSpace,
  type ProposalPayloadDiscardBranch,
  type ProposalPayloadRelate,
  type ProposalPayloadUnrelate,
  type ProposalPayloadUiSurfaceAdd,
  type ProposalPayloadUiSurfaceReplace,
  type ProposalPayloadUiSurfaceDiscard,
  type ProposalPayloadUiStyleSet,
} from "./types.js";