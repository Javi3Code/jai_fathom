/**
 * TypeScript types for the FATHOM scene contract v0.4, derived from the
 * ontology (docs/ai/ontologia-fathom.md + ontologia-fathom.vocab.json) and
 * ADR 0002 (two layers, seven categories), ADR 0005 (proposals),
 * ADR 0009 (hierarchical exploration spaces), ADR 0010 (stable keys),
 * ADR 0011 (pluggable agent harness adapters), ADR 0013 (proposal batches,
 * review and batch-anchored versions), ADR 0014 (candidate-set variants,
 * the question/answer session channel and comment -> proposal), the v0.8
 * typed relation layer (odd/tasks/fathom-core-v0.8.md T2) and the v0.9 T1
 * provenance layer (odd/tasks/fathom-core-v0.9.md): the additive optional
 * `provenance_trace` production anchor on every scene record and the
 * scene contract bump 0.4.0 -> 0.5.0 — plus the v0.9 T2 scheduler layer:
 * the additive optional priority classes (`realtime|soft|deferred`) on
 * handoffs and events and the board-side proposal priority registry, and the
 * v0.9 T3 crystallization layer (odd/tasks/fathom-core-v0.9.md T3): the
 * additive optional `crystallization` record on typed relations (the
 * Nowledge-Mem progressive-disclosure pattern absorbed: observed patterns get
 * promoted with command-log evidence) and the scene contract bump
 * 0.5.0 -> 0.6.0. and the v0.9 T4 routines + REM layer
 * (odd/tasks/fathom-core-v0.9.md T4): the additive optional `routines[]`
 * board ledger (the MAGMA pattern absorbed: recurring proposal patterns
 * become draft routines promoted after two successful applications) and the
 * anchor-preserving command-log compaction (REM).
 *
 * ADR 0016 (odd/tasks/fathom-ui-skeleton.md S5) adds the UI skeleton
 * contract slice on scene contract 0.7.0: the governed
 * `semantic_layer.ui_surfaces[]` collection (surfaces of strictly parented,
 * acyclic boxes) and the optional opaque `visual_layer.ui_boxes` style map.
 *
 * The structural contract lives in core/schema/scene.schema.json and
 * core/schema/board.schema.json; these types mirror them. Language split:
 * identifiers in English.
 */

/** The seven semantic categories (ADR 0002). Minimum vocabulary, not a ceiling. */
export const SEMANTIC_CATEGORIES = [
  "nodes",
  "edges",
  "containers",
  "documents",
  "media",
  "agent_actions",
  "comments",
] as const;

export type SemanticCategory = (typeof SEMANTIC_CATEGORIES)[number];

/** Visual shapes the v0.1 contract admits; the visual layer defines no meaning (INV-14). */
export const VISUAL_SHAPES = [
  "rectangle",
  "ellipse",
  "diamond",
  "text",
  "sticky",
  "frame",
  "image",
  "group",
] as const;

export type VisualShape = (typeof VISUAL_SHAPES)[number];

export interface VisualElement {
  shape: VisualShape;
  x: number;
  y: number;
  w: number;
  h: number;
  /**
   * Opaque renderer-owned visual payload (v0.13 decoupling invariant): the
   * core stores and transports it verbatim and NEVER interprets its shape.
   * The scene schema keeps it a bare `object` with no required subfields and
   * the TypeScript mirror stays `Record<string, unknown>` (both pinned by
   * core/test/contract/v013-decoupling.test.ts). A canvas/renderer consumes
   * the scene JSON and owns all visual state; the JSON scene contract is the
   * only coupling point between the core and any renderer.
   */
  style?: Record<string, unknown>;
  z?: number;
}

/** Visual representation layer: how it looks. Keyed by semantic element id. */
export interface VisualLayer {
  elements: Record<string, VisualElement>;
  /**
   * Optional UI-box style carrier (0.7.0, ADR 0016 / spec §3): map
   * `ui_box_id -> object`. Opaque and renderer-owned exactly like
   * `VisualElement.style` (INV-14, v0.13 decoupling invariant): the core
   * stores and transports it verbatim and never interprets its shape. Absent
   * (or empty) = skeleton-only; present = styled. The lift 0.6.0 -> 0.7.0
   * never touches it.
   */
  ui_boxes?: Record<string, Record<string, unknown>>;
}

export type ProvenanceKind = "human" | "agent";

export interface Provenance {
  kind: ProvenanceKind;
  /** Where the element/proposal comes from (operator, agent, session, harness adapter). */
  origin: string;
}

/**
 * Provenance source kinds (v0.9 T1, odd/tasks/fathom-core-v0.9.md): what
 * PRODUCED a scene record, as opposed to `Provenance` (the human/agent label
 * every record already carries). `session` — a work session originated the
 * write; `proposal` — the proposal→human-decision flow applied it (ADR
 * 0005); `command` — a command-log mutation produced it (the v0.8 T1 `cmd:`
 * grammar); `manual` — a direct write with no acting context.
 */
export const PROVENANCE_SOURCE_KINDS = ["session", "proposal", "command", "manual"] as const;
export type ProvenanceSourceKind = (typeof PROVENANCE_SOURCE_KINDS)[number];

/**
 * Provenance trace (v0.9 T1): the additive OPTIONAL per-record production
 * anchor `{ source_kind, source_id?, created_at }` (S2: additive optional
 * field — stored scenes and boards stay valid; elements and relations
 * without the field remain valid, and the 0.4.0 -> 0.5.0 upgrade lift does
 * NOT backfill: absence is the documented choice, a stored record predates
 * the provenance era). `source_id` references the acting context: a session
 * id (`ses:<slug>`) for `session`, a proposal id (`prp:<slug>`) for
 * `proposal`, a command kind (`cmd:<slug>`) or command-log entry id
 * (`clog:<slug>`) for `command`; absent for `manual`. The per-kind pairing
 * is enforced BOTH in the schema (if/then on source_kind, the board
 * schema's event-pairing precedent) and in code (`validateProvenanceTrace`,
 * core/src/provenance.ts). Provenance is metadata, never a gate (S4, ADR
 * 0005 discipline untouched).
 */
export interface ProvenanceTrace {
  source_kind: ProvenanceSourceKind;
  /** Acting-context reference; required for session/proposal/command, absent for manual. */
  source_id?: string;
  /** ISO date-time the record was produced. */
  created_at: string;
}

export interface SemanticElementBase {
  /** Opaque internal storage identity (`el:<slug>`); never shown in conversation. */
  id: string;
  category: SemanticCategory;
  /** Semantic role (concept, task, component, dependency, transition, ...). */
  semantic_type: string;
  title: string;
  provenance: Provenance;
  created_at: string;
  updated_at?: string;
  /** Short human-facing stable key (ADR 0010); required on nodes. */
  key?: string;
  /** Lineage: elements this one derives from (acyclic, INV-10). v0.2 accepts qualified cross-space references `<space_id>/<KEY>` (consolidation lineage). */
  derives_from?: string[];
  /**
   * Embedded prompt (v0.10, odd/tasks/fathom-probabilistic-workflows.md T1 /
   * S3): the additive OPTIONAL prompt text an element carries for the
   * embedded-prompt probabilistic workflow — scene data, never a gate. A run
   * of the prompt only creates pending proposals / candidate variants (S2,
   * ADR 0005); it never mutates the scene. Absence IS the no-prompt state:
   * stored scenes never carried the field, the upgrade lift does not backfill
   * it and elements without it stay valid (backward-compatible, no schema
   * version bump).
   */
  prompt?: string;
  /**
   * Production anchor (v0.9 T1): the additive optional provenance trace the
   * applier paths stamp from the acting context (direct writes stamp
   * `manual`); absent on records predating the provenance era.
   */
  provenance_trace?: ProvenanceTrace;
}

/** Concepts, tasks, components and entities. Key is required. */
export interface NodeElement extends SemanticElementBase {
  category: "nodes";
  key: string;
}

/** Relations between elements (connects); cycles allowed (feedback loops). */
export interface EdgeElement extends SemanticElementBase {
  category: "edges";
  source: string;
  target: string;
  relation?: string;
}

/** Groups, frames and areas; `contains` is acyclic (INV-11). */
export interface ContainerElement extends SemanticElementBase {
  category: "containers";
  contains: string[];
}

/** Text, documentation and specifications. */
export interface DocumentElement extends SemanticElementBase {
  category: "documents";
}

/** Images, files and references. */
export interface MediaElement extends SemanticElementBase {
  category: "media";
}

/** Annotations anchored to an existing element. */
export interface CommentElement extends SemanticElementBase {
  category: "comments";
  anchor: string;
  body?: string;
}

export type ProposalState = "pending" | "accepted" | "modified" | "rejected";
export type ProposalOutcome = Exclude<ProposalState, "pending">;

export const CHANGE_KINDS = [
  "create",
  "modify",
  "connect",
  "split",
  "merge",
  "integrate",
  "discard",
  "derive_space",
  "discard_branch",
  "relate",
  "unrelate",
  "ui_surface_add",
  "ui_surface_replace",
  "ui_surface_discard",
  "ui_style_set",
] as const;

export type ChangeKind = (typeof CHANGE_KINDS)[number];

/** Human decision resolving a proposal (ADR 0005): decision record fields. */
export interface DecisionRecord {
  decision_id: string;
  proposal_id: string;
  outcome: ProposalOutcome;
  actor: string;
  timestamp: string;
  rationale?: string;
  /**
   * ADR 0014: for accepted/modified decisions on candidate-set proposals,
   * the variant_id that was selected and applied.
   */
  selected_variant?: string;
  /**
   * Lluvia delivery (Gap 2, additive optional field within scene schema
   * 0.6.0): the considered-but-rejected candidates of a selected-variant
   * decision, as ids+labels only — the applied payload already travels on the
   * action and full candidate payloads would bloat every decided scene.
   * Absence = the decision predates the field or carried no selected variant
   * (no backfill, no upgrade-on-read; the v0.10 `prompt` precedent).
   */
  rejected_variants?: { variant_id: string; label: string }[];
}

export interface ProposalPayloadCreate {
  category: SemanticCategory;
  input: AddElementInput;
}

export interface ProposalPayloadModify {
  element_id: string;
  patch: ElementPatch;
}

export interface ProposalPayloadConnect {
  source: string;
  target: string;
  relation?: string;
}

export interface ProposalPayloadDiscard {
  element_id: string;
}

/**
 * v0.2 board-level proposal payloads. Their application mutates board/space
 * state, so accepted/modified outcomes route to the board-level appliers
 * (`consolidate`, `deriveSpace`, `setBranchVerdict`) instead of the
 * scene-pure `decideProposal` (see proposals.ts).
 */
export interface ProposalPayloadIntegrate {
  /** Exploration child space whose chosen elements are consolidated. */
  source_space_id: string;
  /** Keys of the child elements to consolidate; must resolve in the source scene. */
  element_keys: string[];
}

export interface ProposalPayloadDeriveSpace {
  /** Parent space the exploration derives from. */
  from_space_id: string;
  /** New `xspace:<slug>` exploration space id. */
  space_id: string;
  title: string;
  element_keys: string[];
  label: string;
}

export interface ProposalPayloadDiscardBranch {
  branch_id: string;
}

/**
 * v0.8 T2 typed-relation payloads. `relate` carries a typed edge between two
 * living elements; `unrelate` removes an existing relation by id. Their
 * application mutates the scene's relation collection, so an accepted/modified
 * decision routes through the scene-pure `decideProposal` like create/modify/
 * connect/discard (the MCP layer records the mutation in the command log).
 */
export interface ProposalPayloadRelate {
  /** Typed relation type: `rel:<slug>` (RELATION_TYPE_PATTERN). */
  rel_type: string;
  /** Source element id — must be a living element of the scene. */
  source: string;
  /** Target element id — must be a living element of the scene. */
  target: string;
  /** Optional human-readable label (non-empty when present). */
  label?: string;
}

export interface ProposalPayloadUnrelate {
  /** The `relrec:` id of the relation to remove. */
  relation_id: string;
}

/**
 * UI skeleton proposal payloads (0.7.0, ADR 0016 / spec §6.1): all four are
 * scene-pure and apply on an accepted/modified decision.
 */
export interface ProposalPayloadUiSurfaceAdd {
  surface: UiSurface;
}

export interface ProposalPayloadUiSurfaceReplace {
  surface_id: string;
  surface: UiSurface;
}

export interface ProposalPayloadUiSurfaceDiscard {
  surface_id: string;
}

export interface ProposalPayloadUiStyleSet {
  surface_id: string;
  /** Map ui_box_id -> opaque style object; `{}` clears to skeleton-only. */
  style: Record<string, Record<string, unknown>>;
}

/**
 * Payload shape depends on the proposal's change_kind; the union members are
 * validated at propose time and cast per change_kind at decision time.
 */
export type ProposalPayload =
  | ProposalPayloadCreate
  | ProposalPayloadModify
  | ProposalPayloadConnect
  | ProposalPayloadDiscard
  | ProposalPayloadIntegrate
  | ProposalPayloadDeriveSpace
  | ProposalPayloadDiscardBranch
  | ProposalPayloadRelate
  | ProposalPayloadUnrelate
  | ProposalPayloadUiSurfaceAdd
  | ProposalPayloadUiSurfaceReplace
  | ProposalPayloadUiSurfaceDiscard
  | ProposalPayloadUiStyleSet;

/**
 * One candidate of a candidate set (ADR 0014): an alternative payload for the
 * proposal's change_kind. An accepted/modified decision must select exactly
 * one variant (`selected_variant`); its payload is applied and the remaining
 * candidates are discarded with the decision.
 */
export interface AgentActionVariant {
  /** Unique within the action. */
  variant_id: string;
  /** Human-readable label shown before the decision. */
  label: string;
  payload: ProposalPayload;
}

/** Batch id grammar (ADR 0013): `btc:<slug>`, frozen in the schemas. */
export const BATCH_ID_PATTERN = /^btc:[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Slug body shared by every prefixed id grammar (the `:<slug>` part). One
 * source for the space-id grammar (v0.5 advisory): PAGE_ID_PATTERN and
 * XSPACE_PATTERN stop duplicating it through a shared factory.
 */
const SLUG_BODY = "[a-z0-9][a-z0-9_-]*";

/**
 * Factory of prefixed slug id grammars (v0.5 advisory): `prefixedSlugPattern("page")`
 * is `^page:[a-z0-9][a-z0-9_-]*$`. The single source of the space-id grammar;
 * the schemas freeze `^(page|xspace):<same body>$`.
 *
 * v0.7c hardening (odd/tasks/fathom-core-v0.5.md L5): the prefix is escaped
 * before interpolation, so a metacharacter prefix (e.g. `a.b`, `x|y`) cannot
 * silently produce a different grammar than intended. The literal prefixes in
 * use (`page`, `xspace`) contain no metacharacters, so their pattern sources
 * are byte-identical to before.
 */
export function prefixedSlugPattern(prefix: string): RegExp {
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escapedPrefix}:${SLUG_BODY}$`);
}

/** Primary space id grammar: `page:<slug>`, frozen in the board schema. */
export const PAGE_ID_PATTERN = prefixedSlugPattern("page");

/** Exploration space id grammar: `xspace:<slug>`, frozen in the board schema. */
export const XSPACE_PATTERN = prefixedSlugPattern("xspace");

/**
 * Session id grammar (v0.9 T1, single source): `ses:<slug-body>` — the same
 * body grammar as the element id, under its own prefix (sessions.ts generates
 * `ses:<uuid>`). The provenance trace uses it to recognise a session-sourced
 * acting context; the board schema freezes the same pattern for org chart
 * endpoints (DELEGATION_ENDPOINT_PATTERN).
 */
export const SESSION_ID_PATTERN = prefixedSlugPattern("ses");

/**
 * Proposal id grammar (v0.9 T1, single source): `prp:<slug-body>` — frozen
 * in the scene schema (`proposal_id` def) and generated by proposeAction as
 * `prp:<uuid>`. The provenance trace uses it for proposal-sourced anchors.
 */
export const PROPOSAL_ID_PATTERN = prefixedSlugPattern("prp");

/** Space id grammar (primary `page:<slug>` or exploration `xspace:<slug>`). */
export const SPACE_ID_PATTERN = new RegExp(`^(page|xspace):${SLUG_BODY}$`);

/**
 * Relation type grammar (v0.8 T2, odd/tasks/fathom-core-v0.8.md): `rel:<slug>`,
 * following the batch_id/command kind grammar convention — one source for the
 * domain validation and the prose that describes it. The typed relation layer
 * gives semantic edges (claim→evidence, question→decision, ...) a governed
 * type vocabulary instead of the free-form `relation` label on edge elements.
 */
export const RELATION_TYPE_PATTERN = /^rel:[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Relation record id grammar (v0.8 T2): `relrec:<slug-body>` — the same body
 * grammar as the element id (`el:<slug-body>`), under its own prefix so a
 * relation record id can never be confused with an element id.
 */
export const RELATION_ID_PATTERN = /^relrec:[a-z0-9][a-z0-9_-]*$/;

/**
 * Delegation link id grammar (v0.8 T3, odd/tasks/fathom-core-v0.8.md):
 * `dlg:<slug-body>` — the same body grammar as the element id, under its own
 * prefix (the drv:/brn:/ver: convention), so a delegation link id can never
 * be confused with any other board record id.
 */
export const DELEGATION_LINK_ID_PATTERN = /^dlg:[a-z0-9][a-z0-9_-]*$/;

/**
 * Handoff record id grammar (v0.8 T3): `hnd:<slug-body>` — the same body
 * grammar, under its own prefix.
 */
export const HANDOFF_ID_PATTERN = /^hnd:[a-z0-9][a-z0-9_-]*$/;

/**
 * Version record id grammar (backlog sweep T1, odd/tasks/fathom-backlog-sweep.md):
 * `ver:<slug-body>` — the same body grammar as the other board record ids,
 * under its own prefix. Versions are generated `ver:<uuid>` (recordBatchVersion)
 * and a caller may provide an explicit id (must be free in the board); the
 * grammar is the single source for the domain validation and the MCP boundary
 * pre-check of `_version_restore` (invalid grammar → `invalid_input` before any
 * filesystem access).
 */
export const VERSION_ID_PATTERN = /^ver:[a-z0-9][a-z0-9_-]*$/;

/**
 * Org chart endpoint grammar (v0.8 T3): a delegation link or handoff endpoint
 * is a harness adapter (`adp:<slug>`) or a work session (`ses:<slug>`) — the
 * two org chart member kinds. The prefix decides which collection the
 * endpoint resolves against.
 */
export const DELEGATION_ENDPOINT_PATTERN = /^(adp|ses):[a-z0-9][a-z0-9_-]*$/;

/**
 * Harness adapter id grammar (v0.8 T4, single source): `adp:<slug>`, the
 * same body grammar as the element id, under its own prefix. The board
 * schema freezes the same pattern; the domain and the MCP boundary validate
 * against this one source (the prefixedSlugPattern convention).
 */
export const ADAPTER_ID_PATTERN = prefixedSlugPattern("adp");

/**
 * Crystallization states (v0.9 T3, odd/tasks/fathom-core-v0.9.md): the
 * lifecycle of a typed relation's crystallization record — a relation starts
 * as a `draft` observation (the ABSENCE of the record is the draft state, the
 * documented choice) and becomes a `crystal` when a human actor promotes it
 * with its command-log evidence. The only writer is the promotion path
 * (`crystallizeRelation`), which stamps `crystal`; the enum keeps both values
 * because the lifecycle is draft -> crystal and the record shape is the
 * frozen contract.
 */
export const CRYSTALLIZATION_STATES = ["draft", "crystal"] as const;

export type CrystallizationState = (typeof CRYSTALLIZATION_STATES)[number];

/**
 * One crystallization evidence entry (v0.9 T3): a command-log entry id that
 * observed the pattern the relation records. `command_id` is a non-empty
 * string (the generated `clog:<uuid>` grammar or a caller-provided unique id —
 * `recordCommand` accepts any non-empty id, so no prefix grammar is imposed);
 * the EXISTENCE check against the command log is the real gate and lives at
 * the MCP boundary (the pure builder cannot read the log). `observed_at` is
 * an optional ISO date-time of the observation.
 */
export interface CrystallizationEvidenceEntry {
  /** Command-log entry id that observed the pattern (existence checked at the MCP boundary). */
  command_id: string;
  /** Optional ISO date-time of the observation. */
  observed_at?: string;
}

/**
 * The crystallization record (v0.9 T3): the additive optional audit metadata
 * on a typed relation — when the relation was promoted, with which evidence,
 * and in which lifecycle state. Absence of the record on a relation IS the
 * uncrystallized draft state (the documented choice, the T1 no-backfill
 * discipline): the 0.5.0 -> 0.6.0 lift does not backfill it.
 */
export interface CrystallizationRecord {
  /** ISO date-time stamped by the promotion path at crystallization time. */
  crystallized_at: string;
  /** Non-empty evidence list: the command-log entries that observed the pattern. */
  evidence: CrystallizationEvidenceEntry[];
  /** Lifecycle state (CRYSTALLIZATION_STATES); a stored record is always `crystal`. */
  state: CrystallizationState;
}

/**
 * A first-class typed semantic relation (v0.8 T2): a typed edge between two
 * LIVING elements of the scene, guided by the FATHOM ontology
 * (docs/ai/ontologia-fathom.md). Relations are scene-level records in
 * `semantic_layer.relations[]` beside `keys` — not a semantic category (the
 * seven categories of ADR 0002 stay intact) and not edge elements (edges keep
 * their free-form `relation` label). Endpoints must be living elements: a
 * dangling relation is the typed `dangling_reference` integrity error, the
 * existing convention. Relation edits reach scene content only through the
 * proposal→human-decision flow (ADR 0005): `relate`/`unrelate` proposals.
 */
export interface Relation {
  /** Unique record id: `relrec:<slug-body>` (generated `relrec:<uuid>`). */
  relation_id: string;
  /** Typed relation type: `rel:<slug>` (RELATION_TYPE_PATTERN). */
  rel_type: string;
  /** Source element id — must be a living element of this scene. */
  source: string;
  /** Target element id — must be a living element of this scene. */
  target: string;
  provenance: Provenance;
  created_at: string;
  updated_at?: string;
  /** Optional human-readable label (non-empty when present). */
  label?: string;
  /**
   * Production anchor (v0.9 T1): typed relations are scene content like the
   * seven categories, so they carry the same additive optional provenance
   * trace (stamped by the proposal-decision path; direct `addRelation`
   * calls leave it absent in v0.9 T1).
   */
  provenance_trace?: ProvenanceTrace;
  /**
   * Crystallization record (v0.9 T3, odd/tasks/fathom-core-v0.9.md T3):
   * additive optional audit metadata — the relation was promoted from a draft
   * observation to a crystal with its command-log evidence. ABSENCE is the
   * uncrystallized draft state (the documented choice; the 0.5.0 -> 0.6.0
   * lift does not backfill). Crystallization is metadata promotion, never a
   * silent scene write (ADR 0005 discipline): the lifecycle is recorded in
   * the command log (cmd:relation-crystallized) by the MCP layer and the
   * provenance_trace above is untouched (the record's production anchor
   * stays; the crystallization record carries its own audit trail).
   */
  crystallization?: CrystallizationRecord;
}

/**
 * Agent changes as proposals (ADR 0005). A pending proposal never mutates
 * scene content; terminal states carry a recorded human decision.
 */
export interface AgentActionElement extends SemanticElementBase {
  category: "agent_actions";
  proposal_id: string;
  state: ProposalState;
  change_kind: ChangeKind;
  /** What the proposal affects (element key, element id or free description). */
  target: string;
  /** Human-readable preview shown before the decision. */
  preview: string;
  /** Agent, session or harness adapter that originated the proposal. */
  origin: string;
  payload?: ProposalPayload;
  decision?: DecisionRecord;
  /** Proposal batch (ADR 0013): groups proposals decided as one unit. */
  batch_id?: string;
  /** Candidate set (ADR 0014): 2..5 alternative payloads for the change. */
  variants?: AgentActionVariant[];
  /** Comment the proposal originates from (ADR 0014 comment -> proposal). */
  source_comment_id?: string;
}

export type SemanticElement =
  | NodeElement
  | EdgeElement
  | ContainerElement
  | DocumentElement
  | MediaElement
  | AgentActionElement
  | CommentElement;

/** Append-only alias history entry (ADR 0010): keeps retired keys resolvable. */
export interface AliasEntry {
  key: string;
  element_id: string;
  valid_from: string;
  valid_to?: string;
  reason: string;
  alias_of?: string;
}

/**
 * Key registry for the scene. Uniqueness scope v0.1 = within the scene;
 * lineage-scope uniqueness across spaces is a follow-up (OQ-03).
 */
export interface KeyRegistry {
  /** prefix -> last allocated counter; monotonic per prefix, never reused. */
  counters: Record<string, number>;
  /** retired key -> element_id it belonged to; never reallocated (INV-03). */
  tombstones: Record<string, string>;
  /** append-only alias history. */
  aliases: AliasEntry[];
}

/** UI surface id grammar (0.7.0, spec §2.1): `uis:<slug-body>`. */
export const UI_SURFACE_ID_PATTERN = /^uis:[a-z0-9][a-z0-9_-]*$/;

/** UI box id grammar (0.7.0, spec §2.1): `uib:<slug-body>`, unique within a surface. */
export const UI_BOX_ID_PATTERN = /^uib:[a-z0-9][a-z0-9_-]*$/;

/**
 * One box of a UI skeleton surface (0.7.0, spec §2.3): only hierarchy and
 * role — no breakpoint variants, no presentation. `parent` is null only on
 * the single root and otherwise a `uib:` id of the same surface (enforced in
 * code: ui_root_violation / ui_unknown_parent / ui_parent_cycle).
 */
export interface UiBox {
  box_id: string;
  parent: string | null;
  role: string;
  label?: string;
}

/**
 * One UI skeleton surface (0.7.0, spec §2.2): a governed record of
 * `semantic_layer.ui_surfaces[]` — not a semantic category and not an
 * element (no `el:` id, no short key; ADR 0016/INV-20).
 */
export interface UiSurface {
  surface_id: string;
  title: string;
  boxes: UiBox[];
  provenance: Provenance;
  provenance_trace?: ProvenanceTrace;
  created_at: string;
  updated_at?: string;
}

/** Semantic representation layer: what it means. The seven collections + key registry + typed relations + UI surfaces. */
export interface SemanticLayer {
  nodes: NodeElement[];
  edges: EdgeElement[];
  containers: ContainerElement[];
  documents: DocumentElement[];
  media: MediaElement[];
  agent_actions: AgentActionElement[];
  comments: CommentElement[];
  keys: KeyRegistry;
  /**
   * First-class typed semantic relations (v0.8 T2, odd/tasks/fathom-core-
   * v0.8.md): scene-level records beside `keys` — NOT a semantic category
   * (the seven categories of ADR 0002 stay intact) and NOT edge elements.
   * Required on 0.4.0 and later; the upgrade lift adds it empty to stored
   * legacy scenes (0.1.0–0.3.0).
   */
  relations: Relation[];
  /**
   * Governed UI skeleton surfaces (0.7.0, ADR 0016): scene-level records
   * beside `keys` and `relations` — NOT a semantic category (the seven
   * categories of ADR 0002 stay intact) and NOT elements. Required on 0.7.0;
   * the upgrade lift adds it empty to stored legacy scenes (0.1.0–0.6.0).
   */
  ui_surfaces: UiSurface[];
}

/** The scene contract: two layers, always separate (ADR 0002, INV-14). */
export interface Scene {
  scene_id: string;
  schema_version: "0.7.0";
  /** `page:<slug>` (primary) or `xspace:<slug>` (exploration). */
  space_id: string;
  visual_layer: VisualLayer;
  semantic_layer: SemanticLayer;
}

/**
 * The semantic layer with typed relations but without the 0.7.0 UI surfaces:
 * the shape stored scenes 0.4.0–0.6.0 carry. `upgradeScene` lifts them to
 * 0.7.0 and the lift adds `ui_surfaces: []` (without touching the visual
 * layer).
 */
export type LegacySemanticLayerWithRelations = Omit<SemanticLayer, "ui_surfaces">;

/**
 * The semantic layer without the v0.8 relations collection and the 0.7.0 UI
 * surfaces collection: the shape stored scenes 0.1.0–0.3.0 carry.
 * `upgradeScene` lifts them to 0.7.0 and the lift adds `relations: []` and
 * `ui_surfaces: []` (S3: stored scenes gain the new structures as empty).
 */
export type LegacySemanticLayer = Omit<SemanticLayer, "relations" | "ui_surfaces">;

/**
 * A stored v0.1 scene: still readable; `upgradeScene` and the store lift it
 * to 0.7.0 on read. Writes always store 0.7.0.
 */
export interface LegacyScene010 extends Omit<Scene, "schema_version" | "semantic_layer"> {
  schema_version: "0.1.0";
  semantic_layer: LegacySemanticLayer;
}

/**
 * A stored v0.2 scene: still readable; `upgradeScene` and the store lift it
 * to 0.7.0 on read. Writes always store 0.7.0.
 */
export interface LegacyScene020 extends Omit<Scene, "schema_version" | "semantic_layer"> {
  schema_version: "0.2.0";
  semantic_layer: LegacySemanticLayer;
}

/**
 * A stored v0.3 scene: still readable; `upgradeScene` and the store lift it
 * to 0.7.0 on read (the lift adds the empty relations and ui_surfaces
 * collections). Writes always store 0.7.0.
 */
export interface LegacyScene030 extends Omit<Scene, "schema_version" | "semantic_layer"> {
  schema_version: "0.3.0";
  semantic_layer: LegacySemanticLayer;
}

/**
 * A stored v0.4 scene: still readable; `upgradeScene` and the store lift it
 * to 0.7.0 on read (the lift adds `ui_surfaces: []`; the additive optional
 * `provenance_trace` field is NOT backfilled: a stored record predates the
 * provenance era and absence stays absence). Writes always store 0.7.0.
 */
export interface LegacyScene040 extends Omit<Scene, "schema_version" | "semantic_layer"> {
  schema_version: "0.4.0";
  semantic_layer: LegacySemanticLayerWithRelations;
}

/**
 * A stored v0.5 scene: still readable; `upgradeScene` and the store lift it
 * to 0.7.0 on read (the lift adds `ui_surfaces: []`; the additive optional
 * `crystallization` record is NOT backfilled: a relation without the field
 * stays valid and absence IS the uncrystallized draft state). Writes always
 * store 0.7.0.
 */
export interface LegacyScene050 extends Omit<Scene, "schema_version" | "semantic_layer"> {
  schema_version: "0.5.0";
  semantic_layer: LegacySemanticLayerWithRelations;
}

/**
 * A stored v0.6 scene: still readable; `upgradeScene` and the store lift it
 * to 0.7.0 on read — the version bump plus `semantic_layer.ui_surfaces: []`,
 * leaving `visual_layer` untouched (no `ui_boxes` fabricated). Writes always
 * store 0.7.0.
 */
export interface LegacyScene060 extends Omit<Scene, "schema_version" | "semantic_layer"> {
  schema_version: "0.6.0";
  semantic_layer: LegacySemanticLayerWithRelations;
}

/** Input for addElement; category-specific fields are only honored per category. */
export interface AddElementInput {
  semantic_type: string;
  title: string;
  provenance: Provenance;
  /** Required for category "nodes"; optional (allocated on request) elsewhere. */
  key?: string;
  derives_from?: string[];
  /** edges */
  source?: string;
  target?: string;
  relation?: string;
  /** containers */
  contains?: string[];
  /** comments */
  anchor?: string;
  body?: string;
  /**
   * Embedded prompt (v0.10, odd/tasks/fathom-probabilistic-workflows.md T1 /
   * S3): optional prompt text carried onto the created element (any string;
   * a non-string value is rejected with the typed `invalid_input` code).
   */
  prompt?: string;
}

/**
 * Mutable patch for updateElement. `key`, `id`, `category` and proposal
 * lifecycle fields are not patchable (keys are immutable while alive, INV-01;
 * proposals are resolved only through decideProposal).
 */
export interface ElementPatch {
  title?: string;
  semantic_type?: string;
  provenance?: Provenance;
  derives_from?: string[];
  /** edges */
  source?: string;
  target?: string;
  relation?: string;
  /** containers */
  contains?: string[];
  /** comments */
  anchor?: string;
  body?: string;
}

/** Input for setVisual. */
export interface VisualInput {
  shape: VisualShape;
  x: number;
  y: number;
  w: number;
  h: number;
  style?: Record<string, unknown>;
  z?: number;
}

// ---------------------------------------------------------------------------
// Board document (board.json) — v0.2 space-level and execution-level entities
// (ontology §2.3–2.13; ADR 0009 spaces, ADR 0011 harness adapters)
// ---------------------------------------------------------------------------

/** Space kinds (ADR 0009): primary canvas or exploration child. */
export const SPACE_KINDS = ["primary", "exploration"] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

/** Exploration space lifecycle states (ontology §2.3). */
export const SPACE_STATUSES = ["open", "closed", "discarded", "incorporated"] as const;
export type SpaceStatus = (typeof SPACE_STATUSES)[number];

/** A design scope with its own scene (`page:<slug>` primary / `xspace:<slug>` exploration). */
export interface Space {
  space_id: string;
  kind: SpaceKind;
  /** Required for `exploration`; absent for `primary`. Chain is acyclic (INV-11). */
  parent_space_id?: string;
  title: string;
  status: SpaceStatus;
  /** Optional key-scope label (lineage scope, OQ-03). */
  key_scope?: string;
}

/**
 * Origin link (ADR 0009, INV-10): ties an exploration space to the concrete
 * parent elements it derives from. Direction: from (exploration child) -> to (parent).
 */
export interface DerivationLink {
  derivation_id: string;
  from_space_id: string;
  to_space_id: string;
  to_element_keys: string[];
  label: string;
}

export const BRANCH_STATUSES = ["active", "archived", "discarded"] as const;
export type BranchStatus = (typeof BRANCH_STATUSES)[number];

/** Human verdict on an alternative/branch (ontology §2.9). */
export const BRANCH_VERDICTS = ["kept", "discarded", "promoted"] as const;
export type BranchVerdict = (typeof BRANCH_VERDICTS)[number];

/** Recorded human decision behind a mutation (INV-07/INV-12). */
export interface HumanDecision {
  actor: string;
  timestamp: string;
  rationale?: string;
}

/** Line of evolution of a space; alternatives carry `alternative_of` and a verdict. */
export interface Branch {
  branch_id: string;
  space_id: string;
  base_version_id?: string;
  status: BranchStatus;
  label: string;
  /** Compared alternative/branch or version id (ontology §2.9). */
  alternative_of?: string;
  verdict?: BranchVerdict;
  /** Human decision that recorded the verdict (one-shot). */
  decision?: HumanDecision;
}

/** Immutable snapshot of a space scene (INV-17): restoring creates a new version. */
export interface SpaceVersion {
  version_id: string;
  space_id: string;
  branch_id: string;
  /**
   * The version this one continues (backlog sweep T1): a restore record
   * carries the restored version's id — the version chain stays acyclic and
   * same-space (assertBoardIntegrity). Batch-anchored versions carry no
   * parent.
   */
  parent_version_id?: string;
  author: string;
  timestamp: string;
  label?: string;
  /** Proposal batch the version is anchored to (ADR 0013). */
  batch_id?: string;
}

/**
 * Version content snapshot (backlog sweep T1, INV-17): the scene content a
 * version recorded lives in the SEPARATE snapshot store
 * (`<scenesDir>/version-snapshots.json`, VERSION_SNAPSHOT_FILE — the
 * command-log storage rationale: board.json stays small), never as a board
 * field. `restoreVersion` writes the snapshot content back into the space
 * scene and records a NEW version (parent_version_id = the restored id);
 * a version recorded without a snapshot (the pre-change era) fails
 * `version_snapshot_unavailable` — never a crash, never a silent no-op.
 */
export interface VersionSnapshotEntry {
  version_id: string;
  space_id: string;
  /**
   * The stored scene content (schema 0.6.0, validated before the write).
   * ABSENT when the entry carries `scene_ref` (v0.29 A1 dedup — the content
   * lives in the referenced entry); `getVersionSnapshot` resolves the ref so
   * callers always see the identical scene.
   */
  scene?: Scene;
  /**
   * A1 dedup content reference (v0.29, additive): when the saved scene is
   * deep-equal to the last snapshot of the same space, the entry stores a
   * reference to the entry HOLDING that content instead of a duplicate copy
   * (zero data loss — the dropped copy is byte-identical to the kept one).
   * Resolved by `getVersionSnapshot`; a dangling/cyclic ref is the typed
   * `invalid_version_snapshot` — never silent. Entries written before v0.29
   * carry no `scene_ref` and read unchanged (additive-only).
   */
  scene_ref?: { version_id: string };
  /** ISO date-time the snapshot was stored. */
  captured_at: string;
}

/**
 * A snapshot entry with its scene RESOLVED (v0.29 A1): `getVersionSnapshot`
 * follows `scene_ref` so the `scene` is always present for callers — a
 * dangling/cyclic ref surfaces the typed `invalid_version_snapshot` instead
 * of an entry without content.
 */
export interface ResolvedVersionSnapshotEntry extends VersionSnapshotEntry {
  scene: Scene;
}

/** Connection classes of a harness adapter (ADR 0011; MVP choice is OQ-08). */
export const ADAPTER_KINDS = ["mcp", "acp", "a2a", "http", "cli", "sdk"] as const;
export type AdapterKind = (typeof ADAPTER_KINDS)[number];

/**
 * Delegation link (v0.8 T3 agent org chart, odd/tasks/fathom-core-v0.8.md):
 * board TOPOLOGY, not scene content — a drawn edge between two org chart
 * members (a harness adapter or a work session) saying who works with whom.
 * Links are drawn/removed through a human-actor operation (the
 * `_adapter_add`/`_adapter_remove` convention), NEVER through the proposal
 * flow: the proposal→decision discipline of ADR 0005 gates scene content and
 * board design writes, while the adapter registry itself is direct
 * human-actor board state — delegation links belong to that same class.
 * Additive optional board field (S3): boards without the field have no links
 * and stored 0.3.0 documents stay valid.
 */
export interface DelegationLink {
  /** Unique record id: `dlg:<slug-body>` (generated `dlg:<uuid>`). */
  link_id: string;
  /** Source member: an adapter id (`adp:<slug>`) or a session id (`ses:<slug>`). */
  from: string;
  /** Target member: an adapter id (`adp:<slug>`) or a session id (`ses:<slug>`). */
  to: string;
  /** Optional human-readable label (e.g. `mentors`, `reviews`); non-empty when present. */
  kind?: string;
  /** ISO date-time the link was drawn. */
  created_at: string;
}

/** Handoff lifecycle states (v0.8 T3): `pending` is the draft side; only a human decision terminalizes. */
export const HANDOFF_STATES = ["pending", "accepted", "rejected"] as const;
export type HandoffState = (typeof HANDOFF_STATES)[number];

/**
 * Priority classes (v0.9 T2 scheduler, odd/tasks/fathom-core-v0.9.md): the
 * declared speed class of a piece of work — the AOS kernel pattern absorbed
 * (scheduling optimizes goal progress subject to policy, risk and budget
 * constraints; work carries declared speed classes, arXiv 2607.25076 /
 * 2608.03214). `realtime` demands immediate attention, `soft` is the default
 * working class, `deferred` may wait. The class is additive OPTIONAL on
 * handoffs (`board.handoffs[].priority`), events (`board.events[].priority`)
 * and pending proposals (the board-side registry
 * `board.proposal_priorities[]` — the scene schema is frozen at 0.6.0 with
 * `additionalProperties: false` and the `_scene_propose` input shape is
 * frozen, so the proposal record itself cannot carry the class); the default
 * when absent is `soft` (PRIORITY_DEFAULT, scheduler.ts — documented).
 * Validation: the enum grammar errors `invalid_input` (the domain owns the
 * enum, the EVENT_SEVERITIES precedent). The class is scheduling metadata,
 * never a gate (S4): severity still gates the interruption (v0.8 T4) — the
 * class orders the queue and budgets the deadline, orthogonal to severity.
 */
export const PRIORITY_CLASSES = ["realtime", "soft", "deferred"] as const;
export type PriorityClass = (typeof PRIORITY_CLASSES)[number];

/**
 * Handoff of work (v0.8 T3 agent org chart): a proposal that one org chart
 * member (adapter or session) hands work — a scope plus a goal — to another.
 * Handoffs travel through the proposal→decision discipline (the board-level
 * twin of the results discipline, `recordResult` + `decideResult`): a pending
 * handoff is never a silent write and only a human decision via
 * `decideHandoff` reaches a terminal state (`accepted`/`rejected`). The
 * lifecycle is recorded in the append-only command log
 * (`cmd:handoff-proposed` / `cmd:handoff-accepted` / `cmd:handoff-rejected`,
 * the T1 `cmd:` grammar) by the MCP layer. Additive optional board field
 * (S3): boards without the field have no handoffs and stored 0.3.0 documents
 * stay valid. Decided handoffs are historical records; their endpoints may
 * outlive them (a removed adapter keeps the record, like a session's
 * `adapter_snapshot`), while pending handoffs and all delegation links always
 * resolve (the `removeAdapter` cascade keeps the invariant).
 */
export interface Handoff {
  /** Unique record id: `hnd:<slug-body>` (generated `hnd:<uuid>`). */
  handoff_id: string;
  /** Proposing member: an adapter id (`adp:<slug>`) or a session id (`ses:<slug>`). */
  from: string;
  /** Receiving member: an adapter id (`adp:<slug>`) or a session id (`ses:<slug>`). */
  to: string;
  /** The scope of work handed off (non-empty, at most 2000 code points). */
  scope: string;
  /** The goal of the handoff (non-empty, at most 2000 code points). */
  goal: string;
  /** Lifecycle state: pending (draft) until the human decision terminalizes it. */
  state: HandoffState;
  /** ISO date-time the handoff was proposed. */
  proposed_at: string;
  /** ISO date-time the human decision terminalized the handoff (decided states only). */
  decided_at?: string;
  /** The recorded human decision (decided states only; INV-07). */
  decision?: HumanDecision;
  /**
   * Priority class (v0.9 T2 scheduler): the declared speed class of the
   * handoff. Additive optional field (S3): handoffs without it default to
   * `soft` (PRIORITY_DEFAULT) and stored boards stay valid. Set through the
   * `_priority_set` tool / the domain `setPriority` (the creation tools keep
   * their frozen input shape); only PENDING handoffs are scheduled — a
   * decided handoff is a historical record and cannot be re-classed.
   */
  priority?: PriorityClass;
}

/**
 * Event severity tiers (v0.8 T4 tiered event channel, odd/tasks/fathom-core-
 * v0.8.md): the absorbed ambient-agents pattern — severity decides the
 * routing tier. `high` interrupts the Agent Inbox (`_inbox_list`); `low`/
 * `medium` batch into the control surface (`_board_pulse` events dimension)
 * and expire after a bounded lifetime (S4: escalada por niveles).
 */
export const EVENT_SEVERITIES = ["low", "medium", "high"] as const;
export type EventSeverity = (typeof EVENT_SEVERITIES)[number];

/**
 * Event lifecycle states (v0.8 T4): the tiered routing is decided at BIRTH
 * by severity — `high` events are born `open` (they interrupt the inbox
 * until actioned, the inbox discipline like pending proposals); `low`/
 * `medium` events are born `batched` (they batch into the pulse and expire
 * after a bounded lifetime). `expired` is the expiry state transition; `actioned`
 * records that the event became a proposal (with a `proposal_id` reference —
 * never a silent write, the ADR 0005 discipline).
 */
export const EVENT_STATES = ["open", "batched", "expired", "actioned"] as const;
export type BoardEventState = (typeof EVENT_STATES)[number];

/**
 * Event id grammar (v0.8 T4): `evt:<slug-body>` — the same body grammar as
 * the element id (`el:<slug-body>`), under its own prefix (the drv:/brn:/ver:/
 * dlg:/hnd: convention), so an event id can never be confused with any other
 * board record id. The generator produces `evt:<uuid>`.
 */
export const EVENT_ID_PATTERN = /^evt:[a-z0-9][a-z0-9_-]*$/;

/**
 * Event kind grammar (v0.8 T4): `evk:<slug>`, following the relation-type
 * convention (`rel:<slug>`, RELATION_TYPE_PATTERN) — a governed type
 * vocabulary for event kinds (S4: typed server-owned commands) instead of a
 * free-form label.
 */
export const EVENT_KIND_PATTERN = /^evk:[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * A board event (v0.8 T4 tiered event channel): what a harness adapter
 * publishes to the board's event channel. Additive optional board field
 * (S3): boards without the field have no events and stored 0.3.0 documents
 * stay valid; readers treat a missing field as empty. The record is cheap
 * state (S4): no model calls, no scene content — an event that requires a
 * change becomes a proposal through the existing `_scene_propose` discipline
 * (`state: "actioned"` + `proposal_id`), never a silent write.
 */
export interface BoardEvent {
  /** Unique record id: `evt:<slug-body>` (generated `evt:<uuid>`). */
  event_id: string;
  /** The publishing harness adapter (`adp:<slug>`); must exist at publish time. */
  adapter_id: string;
  /** Severity tier: decides the routing (high -> inbox, low/medium -> pulse batch). */
  severity: EventSeverity;
  /** Event kind: `evk:<slug>` (EVENT_KIND_PATTERN). */
  kind: string;
  /** Bounded human-facing summary (non-empty after trim, at most 500 code points; stored trimmed). */
  summary: string;
  /** Optional space the event belongs to (context; the inbox space filter narrows by it). */
  space_id?: string;
  /** ISO date-time the event was published. */
  published_at: string;
  /** Lifecycle state: open (high, interrupting) | batched (low/medium) | expired | actioned. */
  state: BoardEventState;
  /**
   * The proposal the event became (present only when `state: "actioned"` —
   * the event→proposal reference; the schema enforces the pairing).
   */
  proposal_id?: string;
  /**
   * Priority class (v0.9 T2 scheduler): the declared speed class of the
   * event. Additive optional field (S3): events without it default to `soft`
   * (PRIORITY_DEFAULT) and stored boards stay valid. Set through the
   * `_priority_set` tool / the domain `setPriority`; the class never changes
   * the routing tier (severity gates the interruption — a high event stays
   * `open` whatever its class). Only `open`/`batched` events are scheduled;
   * `expired`/`actioned` events are historical records and cannot be
   * re-classed.
   */
  priority?: PriorityClass;
}

/**
 * Proposal priority registry entry (v0.9 T2 scheduler): the board-side
 * scheduling class of a PENDING proposal. The scene schema is frozen at
 * 0.6.0 with `additionalProperties: false` and the `_scene_propose` input
 * shape is frozen (S3), so the proposal record itself cannot carry the
 * class; the registry keeps the scene untouched and the class joinable at
 * read time (the scheduler joins registry entries against the pending
 * proposals; entries that do not match a pending proposal are ignored — a
 * decided proposal keeps its entry as history, the scheduler never counts
 * it). Additive optional board field (S3): boards without the registry have
 * no proposal classes (every pending proposal defaults to `soft`) and stored
 * 0.3.0 documents stay valid.
 */
export interface ProposalPriorityEntry {
  /** The `prp:` id of the pending proposal (PROPOSAL_ID_PATTERN). */
  proposal_id: string;
  /** The declared speed class. */
  priority: PriorityClass;
  /** ISO date-time the class was set (re-setting replaces the entry — latest wins). */
  set_at: string;
}

/**
 * Routine lifecycle states (v0.9 T4, odd/tasks/fathom-core-v0.9.md): the
 * MAGMA pattern absorbed — a routine is born `draft` when a recurring
 * proposal pattern is observed and becomes `active` after
 * ROUTINE_PROMOTION_THRESHOLD (2 — the MAGMA two-success rule) successful
 * applications. The only writers are the observation path
 * (`observeRoutineSuccess`, which stamps the draft -> active promotion at the
 * threshold) and the human-actor override (`setRoutineState`); a demotion is
 * a human decision that sticks (the routine is NOT re-promoted automatically
 * — the crossing rule only fires on the increment that crosses the
 * threshold).
 */
export const ROUTINE_STATES = ["draft", "active"] as const;
export type RoutineState = (typeof ROUTINE_STATES)[number];

/**
 * Routine record id grammar (v0.9 T4): `rtn:<slug-body>` — the same body
 * grammar as the element id (`el:<slug-body>`), under its own prefix (the
 * drv:/brn:/dlg:/hnd:/evt: convention), so a routine id can never be
 * confused with any other board record id. The generator produces
 * `rtn:<uuid>`.
 */
export const ROUTINE_ID_PATTERN = /^rtn:[a-z0-9][a-z0-9_-]*$/;

/**
 * Routine pattern key grammar (v0.9 T4): `pat:<segment>[:<segment>]*` —
 * colon-separated slug segments (each `[a-z0-9][a-z0-9_-]*`), the path
 * convention under its own prefix. The key names the recurring EDIT SHAPE a
 * routine observes: `routinePatternKeyForProposal` derives it deterministically
 * from the decided proposal (`pat:relate:<rel_type body>`,
 * `pat:create:<category>`, `pat:unrelate:any`, `pat:<change_kind>:any`);
 * actor and space are deliberately NOT part of it (a routine that fires once
 * per actor/space is noise, not a pattern — S4: cheap state).
 */
export const ROUTINE_PATTERN_KEY_PATTERN = /^pat:[a-z0-9][a-z0-9_-]*(:[a-z0-9][a-z0-9_-]*)*$/;

/**
 * A routine record (v0.9 T4 routines + REM, odd/tasks/fathom-core-v0.9.md):
 * the board-side ledger of recurring proposal patterns — the MAGMA pattern
 * absorbed (recurring proposal patterns become draft routines promoted after
 * two successful applications). Additive optional board field (S3): boards
 * without the field have no routines and stored 0.3.0 documents stay valid;
 * readers treat a missing field as empty. Cheap state (S4): records and
 * counts only, no model calls; the lifecycle is recorded in the command log
 * by the MCP layer (`cmd:routine-promoted` / `cmd:routine-demoted`).
 */
export interface Routine {
  /** Unique record id: `rtn:<slug-body>` (generated `rtn:<uuid>`). */
  routine_id: string;
  /** The recurring edit shape observed: `pat:<segment>[:<segment>]*` (ROUTINE_PATTERN_KEY_PATTERN). */
  pattern_key: string;
  /** Lifecycle state: `draft` until the threshold promotion (or a manual promote). */
  state: RoutineState;
  /** Successful applications observed (accepted/modified decisions of the pattern). */
  success_count: number;
  /** ISO date-time the routine was born (the first observation). */
  created_at: string;
  /** ISO date-time of the draft -> active promotion (active routines only; a demotion clears it). */
  promoted_at?: string;
  /** ISO date-time of the most recent successful observation. */
  last_success_at?: string;
}

/**
 * Pluggable agent harness adapter (ADR 0011): a frontier inside the Agent
 * Engine. `credential_ref` is an indirect reference, never the secret (INV-08).
 */
export interface HarnessAdapter {
  adapter_id: string;
  kind: AdapterKind;
  endpoint: string;
  capabilities: string[];
  owner: string;
  permissions: string[];
  credential_ref?: string;
}

export const SESSION_STATES = [
  "requested",
  "running",
  "awaiting_input",
  "completed",
  "failed",
  "cancelled",
] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/**
 * The open question of the notify/question/review channel (ADR 0014): what a
 * `running` session asks while it is `awaiting_input`.
 */
export interface SessionQuestion {
  prompt: string;
  options?: string[];
  asked_at: string;
}

/** One answered question (ADR 0014): append-only session history. */
export interface SessionAnswer {
  prompt: string;
  answer: string;
  answered_at: string;
}

/**
 * One queued mid-run steering instruction (v0.6 T2, odd/tasks/fathom-core-v0.6.md):
 * what the operator tells a `running` session while it runs. Appended to
 * `session.steer_queue[]`; additive board field (S3) — sessions without the
 * field start empty and stored 0.3.0 documents stay valid.
 */
export interface SessionSteerEntry {
  /** The instruction, non-empty after trim, at most 2000 code points. */
  instruction: string;
  /** ISO date-time the instruction was queued. */
  queued_at: string;
}

/**
 * Candidate-variant set request (v0.6 T3, odd/tasks/fathom-core-v0.6.md —
 * crazy 8s: sketch one direction, spin N variations, curate): what a
 * `running` session was asked to spin into N candidate variations over a
 * semantic scope. Additive board field (S3): sessions without the field have
 * no request and stored 0.3.0 documents stay valid. A re-request REPLACES the
 * previous request — the request is a live directive, not history.
 *
 * The request is a record, never a design write (S4, ADR 0005/0014): the
 * generated variations reach scene content only through a proposal and a
 * human decision. Note the frozen `_scene_propose` candidate-set cap stays
 * 2..5 (S3): a request of 6..8 variations must be curated down to at most 5
 * candidates before it can be proposed as one frozen candidate set.
 */
export interface SessionVariantRequest {
  /**
   * Element keys the variations spin from — normalized (trim + uppercase +
   * dedupe) and resolved against the session's originating scene at request
   * time (the MCP surface resolves before recording; the board store holds
   * no scene data).
   */
  scope_keys: string[];
  /** Requested number of candidate variations (integer 2..8, default 4). */
  count: number;
  /** ISO date-time the request was registered. */
  requested_at: string;
  /**
   * Lluvia delivery (Gap 1, odd/tasks/fathom-lluvia-delivery.md T2): the
   * additive OPTIONAL ledger of the `prp:` proposal ids this request
   * DELIVERED — stamped best-effort by the `_scene_propose` handler when the
   * proposal's origin matches the session (the documented origin-matching
   * convention lives in core/mcp/server.ts). Deduped and bounded at
   * VARIANTS_COUNT_MAX (8) entries, most-recent-wins at the cap (the
   * trimAgentContexts convention). Absence = nothing delivered yet (or the
   * request predates the field — no backfill, the v0.10 `prompt` precedent).
   * Additive board field within board schema 0.3.0 (S3): requests without
   * the field stay valid — no version bump, no upgrade step (the
   * steer_queue/variant_request precedent).
   */
  proposal_ids?: string[];
}

/**
 * A concrete execution launched over a scope of elements through a harness
 * adapter (ontology §2.10). Keeps the adapter snapshot (INV-09); never mutates
 * the design (INV-06).
 */
export interface WorkSession {
  session_id: string;
  harness_adapter_id: string;
  /** Snapshot of the adapter at open time; survives adapter removal. */
  adapter_snapshot: HarnessAdapter;
  originating_space_id: string;
  scope_keys: string[];
  goal: string;
  state: SessionState;
  context_id: string;
  created_at: string;
  updated_at: string;
  /** Open question while `awaiting_input` (ADR 0014); cleared when answered. */
  question?: SessionQuestion;
  /** Append-only history of answered questions (ADR 0014). */
  answers?: SessionAnswer[];
  /**
   * Mid-run steering queue (v0.6 T2): instructions queued while the session
   * runs, appended by `steerSession`. Additive optional field (S3): sessions
   * without it start empty.
   */
  steer_queue?: SessionSteerEntry[];
  /**
   * Candidate-variant set request (v0.6 T3 crazy 8s): the scope and count the
   * session was asked to spin into candidate variations, recorded by
   * `requestSessionVariants`. Additive optional field (S3): a re-request
   * replaces it; sessions without it have no request.
   */
  variant_request?: SessionVariantRequest;
}

export const RESULT_KINDS = ["code", "files", "document", "decision", "report"] as const;
export type ResultKind = (typeof RESULT_KINDS)[number];

export const RESULT_STATES = ["returned", "accepted", "changes_requested", "discarded"] as const;
export type ResultState = (typeof RESULT_STATES)[number];

/**
 * What a work session returns (ontology §2.12). Never mutates the design by
 * itself (INV-06); acceptance is a human decision and design integration still
 * goes through an accepted proposal.
 */
export interface WorkResult {
  result_id: string;
  session_id: string;
  kind: ResultKind;
  summary: string;
  artifact_refs: string[];
  state: ResultState;
  /** Human decision that resolved the result (only from `returned`). */
  decision?: HumanDecision;
  /**
   * ISO date-time the result was recorded (v0.6 T1 additive field, S3):
   * stamped by `recordResult`, read by the Agent Inbox for queue age.
   * Optional in the board schema, so stored 0.3.0 documents stay valid;
   * results predating the field report a null queue age, never a guess.
   */
  recorded_at?: string;
}

/** Relation of a context element to another element (edge target). */
export interface ContextRelation {
  target_element_id: string;
  target_key?: string;
  relation?: string;
}

/** Identity of an immediate-context element (container / referenced document-media). */
export interface ContextRef {
  element_id: string;
  key?: string;
  title?: string;
}

/** An anchored comment traveling with its anchor. */
export interface ContextComment {
  element_id: string;
  key?: string;
  body?: string;
}

/**
 * What travels in an agent context (ontology §2.13, ADR 0011): semantic
 * identity, relations, containers, referenced Documents/Media, anchored
 * comments. Never geometry, coordinates, styles, pixels or viewport (INV-14);
 * never secrets (INV-08).
 */
export interface ContextIncludedElement {
  element_id: string;
  key?: string;
  category: SemanticCategory;
  semantic_type: string;
  title: string;
  relations?: ContextRelation[];
  containers?: ContextRef[];
  references?: ContextRef[];
  comments?: ContextComment[];
  /** True for parent-lineage elements of an exploration space. */
  derivation_origin?: boolean;
}

/** Resolved, bounded semantic context handed to an agent or harness. */
export interface AgentContext {
  context_id: string;
  space_id: string;
  scope_keys: string[];
  included: ContextIncludedElement[];
  excluded: string[];
  redaction_policy: string;
  provenance: Provenance;
}

/** The board document (board.json): space-level and execution-level collections. */
export interface Board {
  board_id: "board:main";
  schema_version: "0.3.0";
  spaces: Space[];
  derivation_links: DerivationLink[];
  branches: Branch[];
  versions: SpaceVersion[];
  harness_adapters: HarnessAdapter[];
  work_sessions: WorkSession[];
  agent_contexts: AgentContext[];
  results: WorkResult[];
  /**
   * Delegation links (v0.8 T3 agent org chart): board topology between org
   * chart members. Additive optional field (S3): boards without the field
   * have no links and stored 0.3.0 documents stay valid; readers treat a
   * missing field as empty.
   */
  delegation_links?: DelegationLink[];
  /**
   * Handoffs of work (v0.8 T3 agent org chart): proposal→decision records.
   * Additive optional field (S3): boards without the field have no handoffs
   * and stored 0.3.0 documents stay valid; readers treat a missing field as
   * empty.
   */
  handoffs?: Handoff[];
  /**
   * Board events (v0.8 T4 tiered event channel): what harness adapters
   * publish with severity; the board routes them by tier (high interrupts
   * the inbox, low/medium batch into the pulse and expire). Additive
   * optional field (S3): boards without the field have no events and stored
   * 0.3.0 documents stay valid; readers treat a missing field as empty.
   */
  events?: BoardEvent[];
  /**
   * Proposal priority registry (v0.9 T2 scheduler): the board-side
   * scheduling classes of pending proposals (the scene schema is frozen,
   * so the proposal record itself cannot carry the class). Additive
   * optional field (S3): boards without the registry have no proposal
   * classes (every pending proposal defaults to `soft`) and stored 0.3.0
   * documents stay valid; readers treat a missing field as empty.
   */
  proposal_priorities?: ProposalPriorityEntry[];
  /**
   * Routine ledger (v0.9 T4 routines + REM): the board-side ledger of
   * recurring proposal patterns — born `draft` on the first observed
   * success, promoted `active` after ROUTINE_PROMOTION_THRESHOLD (2 — the
   * MAGMA two-success rule) successful applications. Additive optional
   * field (S3): boards without the field have no routines and stored 0.3.0
   * documents stay valid; readers treat a missing field as empty. The
   * observation path is the existing proposal flow (an accepted/modified
   * `_proposal_decide` decision observes the proposal's edit shape);
   * promotion/demotion is recorded in the command log by the MCP layer
   * (`cmd:routine-promoted` / `cmd:routine-demoted`).
   */
  routines?: Routine[];
}