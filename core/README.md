# @fathom/core

The semantic core of [FATHOM](../docs/ai/product-vision.md) — the configurable piece of
FATHOM, the intelligent thinking space where humans and AI agents build visual knowledge
together. `@fathom/core` is the single source of contract: a **two-layer scene JSON
contract** (visual representation "how it looks" + semantic representation "what it
means", seven semantic categories), **stable element keys** so humans and agents can
point at elements by short names, **agent actions as proposals** with preview and human
approval (never silent writes) — now groupable into **proposal batches** and **candidate
sets** —, a **board document** (`board.json`) tying together primary space registration (v0.4),
hierarchical exploration spaces, branches, batch-anchored versions, harness adapter sessions with a
**question/answer channel**, agent contexts and results, the v0.8 additions — the append-only
typed command log, the typed relation layer (scene contract 0.4.0), the agent org chart and
the tiered event channel —, the v0.9 additions — the per-element **provenance record**,
the **navigable version chain** on the command-log spine, **crystallization with evidence**
(scene contract 0.6.0), the **routine ledger** (recurring proposal patterns become
draft routines promoted after two successes) and **REM compaction** (anchor-preserving
bounded retention of the command log) —, the ADR 0016 UI skeleton addition (scene
contract **0.7.0**: the governed `semantic_layer.ui_surfaces[]` collection and the
optional opaque `visual_layer.ui_boxes` style map), and an
**MCP surface** — currently a **frozen 41-tool surface** (the v0.10 40-tool
surface plus the backlog-sweep T1 `_version_restore`; only the `change_kind`
enum widens in 0.7.0) — so other
agents and tools can embed the board.

> **Tool-count note (surface evolution).** Every tool count in the version
> sections below is a **historical stage count** — the size of the MCP surface
> when that version shipped, never the current size. The surface grew
> 21 (v0.3) → 22 (v0.4) → 23–26 (v0.6) → 27–34 (v0.8) → 35–40 (v0.9: T1 → 35,
> T2 → 36, T3 → 37, T4 → 40), **v0.10 froze it at 40 tools** and the backlog
> sweep (odd/tasks/fathom-backlog-sweep.md T1) grew it to **41** (the additive
> `_version_restore`). The current frozen surface is exactly **41 tools**,
> pinned by an explicit count assertion in `core/mcp/server.test.ts`.

This package is also usable as a plain library: import it, build and mutate scenes with
pure functions, manage the board, persist them through the atomic locked stores, and
expose them over MCP for external agents (see the Agent Card, `agent-card.json`).

**Platform support.** The core store/lock is developed and CI-tested on Linux and
macOS, and Windows is supported for the lock-based store: the rename/rmdir-based
userspace lock is hardened against Windows transient errors (bounded EPERM/EBUSY/EACCES
retries, delete-pending `mkdir` handling, and the v0.20 trash sweep), pinned by
`core/test/contract/v020-lock-stress.test.ts`. CI collects Windows evidence through a
non-blocking `windows-latest` job (`continue-on-error: true`, signal-only) pending full
portability validation; until that validation completes, Windows is not a gating CI
signal.

**External developer guide.** Integration examples (MCP deployment, library usage),
the agent-creation tutorial, the extension guide, contract migrations and the
compatibility guarantees live in [`INTEGRATIONS.md`](../INTEGRATIONS.md).

## What's new in 0.7 (ADR 0016 — UI skeleton contract)

ADR 0016 (`odd/tasks/fathom-ui-skeleton.md` S5 / T3) adds the UI skeleton model to
the scene contract and bumps it **0.6.0 → 0.7.0** with upgrade on read. The skeleton
is **the boxes and their hierarchy**, target-agnostic — **no breakpoints**; the style
is optional, renderer-owned and lives in the visual layer (INV-14 intact).

- **Governed collection `semantic_layer.ui_surfaces[]`** (required on 0.7.0;
  `additionalProperties: false`): each `ui_surface` is
  `{ surface_id, title, boxes, provenance, provenance_trace?, created_at, updated_at? }`.
  `surface_id` follows `UI_SURFACE_ID_PATTERN` (`^uis:[a-z0-9][a-z0-9_-]*$`) and is
  unique in the scene. It is a **scene-level record beside `keys` and `relations`**,
  NOT an eighth semantic category and NOT an element: boxes have no `el:` id, no
  `semantic_type`, no short key (ADR 0010), and never enter `SEMANTIC_CATEGORIES`,
  `visual_layer.elements` or `_scene_search` (INV-20).
- **Boxes = hierarchy + role only**: a `ui_box` is
  `{ box_id, parent, role, label? }` with `box_id` following
  `UI_BOX_ID_PATTERN` (`^uib:[a-z0-9][a-z0-9_-]*$`) unique **across the whole
  scene** (the scene-wide `visual_layer.ui_boxes` key space);
  `role` is a non-empty free string (open vocabulary, like `semantic_type`);
  `label` is an optional non-empty human label. **No breakpoint fields** (no
  `desktop`/`mobile`, `visible`, `order` or `span`), **no geometry**.
- **Strict single-root parent** (enforced in code by `assertSceneIntegrity` /
  `assertUiSurfaceTree`): every surface has **exactly one root** (`parent: null`,
  else `ui_root_violation`); every other box's `parent` resolves to a `box_id` of the
  **same** surface (else `ui_unknown_parent`, including a box of another surface); the
  parent chain is acyclic and never self-parenting (else `ui_parent_cycle`); box ids
  are unique across the scene (two surfaces sharing a `box_id` is `duplicate_id`,
  checked before the tree rules) and surface ids unique per scene (else `duplicate_id`).
  At propose time the same scene-wide box ownership is enforced after the tree
  checks (`ui_surface_add` / `ui_surface_replace` reject a payload `box_id` owned
  by a DIFFERENT surface with `duplicate_id`, leaving scene and proposals
  unchanged; replacing a surface may reuse its own box ids); the write gate /
  decision-time `assertSceneIntegrity` stays the backstop.
- **Optional style `visual_layer.ui_boxes`** (additive optional property, no extra
  bump): map `ui_box_id → object` where every value is a **bare opaque object** —
  the core transports it literally and never interprets its shape (same rule as
  `visual_element.style`, invariant v0.13; `VisualLayer.ui_boxes` is
  `Record<string, Record<string, unknown>>`). **Absent or empty = skeleton-only;
  present = styled**; the canonical write omits the field when there are no entries.
  Keys are governed: every key must correspond to an existing box of some surface
  (else `dangling_reference`). Toggling skeleton-only ↔ styled is a renderer **view**;
  it never changes the stored scene. `ui_style_set` with `style: {}` deletes the
  style for real.
- **Cascade prune**: replacing (`ui_surface_replace`) or discarding
  (`ui_surface_discard`) a surface drops the `ui_boxes` entries whose boxes no longer
  exist anywhere in the scene (same cascade as `removeElement` over
  `visual_layer.elements`); surviving boxes keep their style; an empty map omits the
  field.
- **Four additive `CHANGE_KINDS`**: `ui_surface_add` (`{ surface }`),
  `ui_surface_replace` (`{ surface_id, surface }`), `ui_surface_discard`
  (`{ surface_id }`) and `ui_style_set` (`{ surface_id, style }`). All are
  **scene-pure**: they reach the scene only through `_scene_propose` →
  `_proposal_decide` (pending never mutates; accepted/modified applies and records
  the decision; rejected leaves content untouched). `target` is the `surface_id`
  (`uis:<slug>`), checked with `target_mismatch`. Applied surfaces get a
  `provenance_trace` with `source_kind: "proposal"` and `source_id` = the `prp:`.
  No new `cmd:` command kind is recorded (iteration 1).
- **Typed error codes**: new `ui_root_violation`, `ui_unknown_parent`,
  `ui_parent_cycle` (`FathomIntegrityError`); reused `invalid_scene`,
  `duplicate_id`, `dangling_reference`, `invalid_payload`, `invalid_input`,
  `unknown_target`, `target_mismatch`, `unsupported_schema_version`,
  `invalid_change_kind`. Precedence: boundary zod input → payload shape per kind →
  scene existence/target → tree integrity → write gate.
- **Upgrade lift 0.6.0 → 0.7.0**: stored `0.1.0`–`0.6.0` scenes lift to `0.7.0`;
  the lift adds `semantic_layer.ui_surfaces: []` and **leaves `visual_layer`
  untouched** (never fabricates `ui_boxes`); older lifts keep adding
  `relations: []` to pre-`0.4.0` scenes. Writes always store `0.7.0`.
- **Frozen 41-tool surface unchanged**: no new tool, no new input property; only the
  `change_kind` enum widens (the `_scene_propose` input property set and
  `_scene_validate` shape are unchanged). The zod payload mirror lives in
  `validatePayloadForKind` (`core/mcp/server.ts`); the domain
  (`core/src/proposals.ts`) remains the authority for shape, grammar, existence and
  tree rules. The zod payload mirrors are **strict at every level** — the payload
  envelope (`ui_surface_add` / `ui_surface_replace` / `ui_surface_discard` /
  `ui_style_set`), the `ui_surface` object, each `ui_box` object and the nested
  `ui_surface.provenance` object: an extra unknown field at any of those levels is
  `invalid_payload` at the boundary (never silently stripped, never `-32602`),
  while `provenance_trace` and the `style` entry values stay opaque
  (`z.unknown()`) for the domain/schema to own. Invariants INV-18…INV-23 are
  documented below in «Scene contract v0.7».

## What's new in 0.9

**T1 (provenance and version chain)** bumps the scene contract to **0.5.0** with
upgrade on read. v0.9 makes every scene record's origin navigable: an additive
optional `provenance_trace` per element and relation, and the read-only
`_scene_history` tool rendering the chronological provenance chain of a scene
(or one element), linked to the command log where a command exists. The board
contract stays `0.3.0`, no new command kinds, no new gates (ADR 0005
discipline untouched — provenance is metadata, never a gate):

- **Provenance record** (additive optional field, S2): every semantic element
  and relation can carry `provenance_trace: { source_kind, source_id?,
  created_at }` where `source_kind` is `session` | `proposal` | `command` |
  `manual` (`PROVENANCE_SOURCE_KINDS`). `session`/`proposal`/`command` sources
carry the matching id (`ses:`/`prp:`/`clog:` grammars — `SESSION_ID_PATTERN`,
  `PROPOSAL_ID_PATTERN` and `COMMAND_TRACE_SOURCE_PATTERN`, derived from
  `COMMAND_KIND_PATTERN`); `manual` carries no id. The field is **optional**:
  elements without a trace stay valid (stored scenes predate it). **Documented
  choice — no backfill**: the 0.4.0 → 0.5.0 lift is the version bump alone;
  absence of a trace is the honest anchor for pre-v0.9 content (never a
  guessed `manual` stamp).
- **Stamping at the applier paths** (S1): the MCP layer stamps from the acting
  context — the proposal records created by `_scene_propose`, `_comment_propose`
  and `_event_action` carry a `session` trace when their origin is a session
  (`ses:<slug>`) and a `proposal` trace (self-anchored on the proposal id)
  otherwise; `_proposal_decide` stamps `proposal` traces on the elements and
  relations an accepted/modified decision changes (diffed by `updated_at` and
  new ids). Direct domain writes stamp `manual`: the pure scene builders
  (`addElement`/`updateElement`) accept an optional trailing `trace` argument
  and default to `manualProvenanceTrace()`. The schema enforces the per-kind
  `source_id` pairing (`$defs.provenance_trace` if/then, the board-schema
  event-pairing precedent) and the domain guard `validateProvenanceTrace`
  mirrors it (typed code `invalid_provenance_trace`).
- **Version chain** (`_scene_history`, the surface is now **35 tools** — a
  historical stage count at v0.9 T1; the current frozen surface is **41 tools**): a
  read-only, bounded tool returning the navigable history of a whole scene or
  one element — every semantic element and every typed relation (category
  `relation`) with its `provenance_trace` (`null` when absent), oldest-first
  by `created_at`, each entry linked to its command-log entries where one
  exists (the command log is the spine: links match by payload reference to
  the record — `payload.source`/`target`/`relation_id` — by the exact
  command-log entry id `clog:<slug>` or by the command kind `cmd:<slug>` a
  command-sourced trace references; links are link-only
  `{ command_id, kind, recorded_at }`, the full entry stays reachable through
  `_command_log`). `space_id` required, `element_id?` narrows to one element
  (unknown → empty, the `_relation_list` convention), `limit` integer
  **1..500** (default **100**, the `_scene_search` convention — validated
  **before** any read); `total` counts the full record set and `truncated`
  reports dropped entries. The command-log spine window is the space's
  commands, bounded by the frozen `COMMAND_LOG_LIMIT_MAX` read. Pure domain:
  `buildSceneHistory(scene, commandEntries, input)` in `core/src/provenance.ts`
  (non-mutating; `assertSceneHistoryInput` guards the tool input).
- The 34 frozen tools keep their exact shape (names, input properties, contract
  hints); `_scene_history` is additive (S3); no model calls, cheap state (S4);
  the scene schema is `0.5.0` (T1) with the board schema unchanged at `0.3.0`
  (stored scenes and boards stay valid).

**T2 (scheduler with priority classes)** absorbs the AOS kernel pattern:
scheduling optimizes goal progress subject to policy, risk and budget
constraints, and work carries declared speed classes (arXiv 2607.25076 /
2608.03214). FATHOM routes events by severity (v0.8 T4) but had no urgency
class or budget notion; T2 adds both as cheap, additive state — the scene
schema stays `0.5.0` (no scene changes), board.json gains additive optional
fields only, and the 35 frozen tools (historical stage counts at this point —
the current frozen surface is **41 tools**) keep their exact shape
(`_priority_set` is the additive **36th** tool):

- **Priority class** (additive optional field, S2/S3): `priority:
  realtime|soft|deferred` (`PRIORITY_CLASSES`) on handoffs
  (`board.handoffs[].priority`), events (`board.events[].priority`) and
  pending proposals. **Default when absent: `soft`** (`PRIORITY_DEFAULT` —
  documented; the upgrade lift does not backfill: absence is the default,
  never a stored guess). Validation: the enum grammar errors `invalid_input`
  (the domain owns the enum, the `EVENT_SEVERITIES` precedent).
- **Where proposals carry the class** (documented design): the board-side
  registry `board.proposal_priorities[]` — `{ proposal_id, priority, set_at }`
  entries, keyed by proposal id (re-setting replaces — latest wins). The
  scene schema is frozen at `0.7.0` with `additionalProperties: false` and
  the `_scene_propose` input shape is frozen (S3), so the proposal record
  itself cannot carry the class; the registry keeps the scene untouched and
  the class joinable at read time. The scheduler ignores registry entries
  that do not match a pending proposal (a decided proposal keeps its entry
  as history).
- **Budget** (age-based deadline, documented): `PRIORITY_DUE_MS` — realtime
  **15 minutes**, soft **24 hours**, deferred **7 days**. An item is
  **overdue** when its age exceeds its class's deadline (strict: due < now).
  The cheap budget notion: no stored budget state, no model calls (S4) — the
  scheduling state answers "what is due/overdue per class" from the stored
  timestamps alone.
- **Scheduling state** (`_board_pulse` additive `scheduling` dimension):
  counts per class (pending handoffs, awaiting-action events, pending
  proposals), overdue/aging items per class (`overdue_*`, `oldest_age_ms`)
  and the next-due hint (`next_due_at` — the earliest deadline among the
  live non-overdue items). Board-wide (the `org_chart`/`events` precedent —
  handoffs and events carry no space; the proposal side uses an unfiltered
  inbox snapshot even under a space filter). The draft-vs-applied separation
  and the existing dimensions keep their exact shape.
- **Severity composition** (documented): severity **gates the interruption**
  (v0.8 T4 untouched — high events are born `open` and interrupt the inbox
  whatever their class); the priority class **orders the queue and budgets
  the deadline** (within a class, items are scheduled by age and the class's
  deadline decides overdue). The two axes are orthogonal: a high-severity
  event with class `deferred` still interrupts; a low event with class
  `realtime` still batches (and its 15-minute budget makes it overdue fast —
  the control surface sees it aging, the inbox does not interrupt for it).
- **Lifecycle** (`_priority_set`, the 36th tool): assigns/replaces the class
  of a LIVE item — a pending handoff (`hnd:`; `unknown_handoff` / `already_decided`
  on the rest), an awaiting-action event (`evt:`; `unknown_event` /
  `invalid_event_state` on the terminal states) or a pending proposal
  (`prp:`; the registry upsert — the MCP layer pre-checks the proposal's
  existence and pending state by a scene scan, the `_event_action` precedent;
  `unknown_proposal` / `already_decided`). The class is scheduling metadata,
  never a gate (S4): the proposal→decision discipline (ADR 0005) stays the
  only approval point, and no scene content is ever written. The lifecycle is
  recorded in the command log as `cmd:priority-set` (the T1 `cmd:` grammar;
  the design adds this scheduling-relevant kind). Pure domain:
  `setPriority`/`buildSchedulingState` in `core/src/scheduler.ts`.

**T3 (crystallization with evidence)** absorbs the Nowledge-Mem
progressive-disclosure pattern (Trace → Unit → Crystal): observed scene
patterns get promoted into typed relations **with evidence**, so the semantic
layer accumulates audited knowledge instead of raw edges. The scene contract
bumps to **0.6.0** with upgrade on read, and the surface gains the additive
**37th** tool `_relation_crystallize` (the 36 frozen tools — historical stage
counts; the current frozen surface is **41 tools** — keep their exact shape):

- **Crystallization record** (additive optional field on relations, S2):
  `crystallization: { crystallized_at, evidence: [{ command_id, observed_at? }],
  state }` where `state` is `draft|crystal` (`CRYSTALLIZATION_STATES`). A
  relation starts as a **draft** observation — the **absence** of the record
  IS the draft state (documented choice, the T1 no-backfill discipline) — and
  becomes a **crystal** when promoted with evidence. Evidence entries
  reference existing command-log entry ids (the T1 spine); the existence
  check against the log is the real gate (`unknown_command_id`).
- **Promotion path** (`_relation_crystallize`, the 37th tool): a **human-actor
  operation** following the `_delegation_add` convention, **never the proposal
  flow** — crystallization is audited metadata promotion, not scene content:
  the relation topology (`rel_type`/`source`/`target`) is immutable, ADR 0005
  gates scene-content writes, and the evidence IS the command-log spine, so
  the promotion is an audit act. Validation precedence: actor → space grammar
  → `scene_not_found` → `unknown_relation` → `invalid_relation_type` (stored
  guard) → `already_crystallized` (promotion is one-way — re-promotion would
  rewrite audited metadata) → `invalid_crystallization_evidence` (shape) →
  `unknown_command_id` (existence, whole-log scope). The lifecycle is recorded
  in the command log as `cmd:relation-crystallized` (best-effort, the T2/T3
  relation-command discipline), reported as `command_id`. The relation's
  `provenance_trace` is untouched (the production anchor stays; the
  crystallization record carries its own audit trail).
- **Schema lift** (S2): stored `0.5.0` scenes lift additively to `0.6.0`
  (the version bump alone — relations without crystallization metadata stay
  valid; absence = uncrystallized draft, no backfill). The schema accepts
  well-formed records and rejects malformed ones (`additionalProperties:
  false`, `minItems: 1` evidence, `date-time` fields).
- **Read surface** (additive output): `_relation_list` now carries each
  relation's stored `crystallization` record as-is (state + evidence; the
  evidence count is `evidence.length`); an uncrystallized draft simply lacks
  the field (never a fabricated state). `_scene_history` links the
  crystallized relation to its `cmd:relation-crystallized` entry through the
  existing payload-reference spine matching (no change needed).
- **S4**: crystallization is metadata promotion, never a silent scene write —
  no model calls, cheap state; the ADR 0005 proposal→decision discipline
  stays the only approval point for scene content. Pure domain:
  `crystallizeRelation`/`validateCrystallizationRecord`/
  `validateCrystallizationEvidenceEntry` in `core/src/crystallization.ts`;
  the audit lookup `getCommand(scenesDir, commandId)` in
  `core/src/command-log.ts`.

**T4 (routines + REM compaction)** absorbs the MAGMA pattern: recurring proposal
patterns become **draft routines** promoted after **two successful applications**,
and the command log finally gets the bounded retention it has lacked since v0.8
T1 — **anchor-preserving**, never blind truncation. The scene contract stays
**0.6.0** (T4 makes no scene changes); board.json gains the additive optional
`routines[]` field (S3: stored boards stay valid) and the surface gains the
additive **38th–40th** tools `_routine_list`, `_routine_set` and
`_command_log_compact` (the 37 frozen tools — a historical stage count; the
current frozen surface is **41 tools** — keep their exact shape):

- **Routine record** (additive optional board field, S2/S3): `board.routines[]`
  — `{ routine_id: "rtn:<uuid>", pattern_key, state: draft|active,
  success_count, created_at, promoted_at?, last_success_at? }` (`ROUTINE_STATES`,
  `ROUTINE_ID_PATTERN`). A routine is born **draft** when a recurring pattern is
  observed; it promotes to **active** after `ROUTINE_PROMOTION_THRESHOLD` (**2** —
  the MAGMA two-success rule) successful applications. Cheap state (S4): records
  and counts only, no model calls.
- **Pattern key** (`pat:<segment>[:<segment>]*`, `ROUTINE_PATTERN_KEY_PATTERN`):
  `routinePatternKeyForProposal` derives it deterministically from the decided
  proposal's **edit shape** — `relate` → `pat:relate:<rel_type body>`, `create` →
  `pat:create:<category>`, `unrelate` → `pat:unrelate:any`, any other kind →
  `pat:<change_kind>:any`. Actor and space are deliberately **not** part of the
  key: a routine that fires once per actor/space is noise, not a pattern (the
  board is the single workspace scope; the recurring shape is what generalizes).
- **Observation path** (the existing proposal flow): an accepted/modified
  `_proposal_decide` decision is a successful application — `observeRoutineSuccess`
  increments the pattern's `success_count` (the first observation births the
  draft). The promotion is the **crossing rule**: it fires exactly when the
  increment takes a **draft** routine from below the threshold to at or above it —
  a manually demoted routine is **never** re-promoted automatically (a human
  demotion sticks; re-activation is a fresh human decision). The observation is a
  best-effort board side effect (the decision output shape is unchanged); a
  promotion is a state transition recorded in the command log as
  `cmd:routine-promoted` (the T1 `cmd:` grammar). Observations themselves are not
  commands (cheap state, S4): the board record carries the count.
- **Human-actor override** (`_routine_set`, the 39th tool): manual promote/demote
  following the `_delegation_add` convention, **never the proposal flow** (the
  routine ledger is board state, not scene content). Promote stamps `promoted_at`
  (the `success_count` is kept); demote clears `promoted_at` and **keeps** the
  `success_count` (honest telemetry — the demotion sticks). Validation precedence:
  actor → routine_id grammar → state enum → `unknown_routine` → `already_active` /
  `already_draft`. The lifecycle is recorded as `cmd:routine-promoted` /
  `cmd:routine-demoted` (best-effort, board-level — no `space_id`).
- **Read surface** (`_routine_list`, the 38th tool): read-only view of the ledger
  — `{ routines: [...], total }` with an optional `state` filter (`draft|active`;
  the domain owns the enum). The ledger is also visible in the board document
  (`_board_get`, the additive `routines[]` field).
- **REM compaction** (`_command_log_compact`, the 40th tool — with it the
  surface reaches **40 tools**, the v0.10 freeze; the current frozen surface
  is **41 tools** after the backlog-sweep T1 `_version_restore`): the bounded
  retention the append-only log lacked since v0.8 T1 — keep the last `keep`
  entries (integer 1..500, default **100**) **PLUS every provenance anchor**:
  entries referenced by a crystallization `evidence[].command_id` or by a
  command-sourced `provenance_trace.source_id` (a `clog:<slug>` entry id keeps the
  **exact** entry; a `cmd:<slug>` kind keeps **EVERY** entry of that kind) survive
  regardless of age/position. **Anchor-preserving retention, never blind
  truncation** (S4): compaction never destroys an anchor (provenance/crystallization
  references stay resolvable). An **explicit** operation (never an automatic sweep
  on write — a sweep would make the log non-deterministic); recorded as
  `cmd:log-compacted` **only when it removed something** (a no-op never appends to
  the log it compacts — the stored file stays byte-identical). A scene file that
  fails to read or validate **aborts** the compaction with its typed error (never
  proceed while an anchor source is unreadable). Destructive annotation: the
  removed non-anchor entries are gone irreversibly.
- **S4**: routines are telemetry about the proposal→decision flow, never a bypass
  of it — no model calls, cheap state; the ADR 0005 discipline stays the only
  approval point for scene content. Pure domain: `observeRoutineSuccess` /
  `setRoutineState` / `listRoutines` / `routinePatternKeyForProposal` in
  `core/src/routines.ts`; `compactCommandLog` in `core/src/command-log.ts`.

## What's new in 0.8

**T1 (command log)** kept the contract at **0.3.0**; **T2 (typed relations)**
bumps the scene contract to **0.4.0** with upgrade on read; **T3 (agent org
chart)** and **T4 (tiered event channel)** keep the contract at **0.3.0** and
add additive optional board fields. v0.8 adds the append-only typed command
log (the infrastructure the v0.8 features record their mutations through),
its read-only replay tool, the typed relation layer, the agent org chart and
the tiered event channel:

- **Command log** (`_command_log`, the surface is now **27 tools**): an **append-only log of typed commands** —
  each entry is
  `{ command_id, kind, space_id?, actor, payload, recorded_at }`, where
  `kind` is a `cmd:<slug>` string grammar (`COMMAND_KIND_PATTERN`, following
  the `BATCH_ID_PATTERN` convention) and `payload` is an opaque JSON record
  validated by shape (a plain object) at the boundary. **Storage decision**:
  the log lives in its **own file** `<scenesDir>/command-log.json` (frozen
  name `COMMAND_LOG_FILE`), **not** as a `board.json` field — every board
  write takes the board lock and rewrites the whole document, and the log
  grows monotonically, so embedding it in `board.json` would bloat every
  board write; the separate file follows the same INV-13 discipline (validate
  before writing, atomic temp+rename under the shared mkdir-based lock).
  The log is **new**: a missing log file means "empty log", never an error
  (stored boards predate it); a corrupt one surfaces its typed error
  (`invalid_json` / `invalid_command_log`) instead of being silently skipped
  or clobbered. **Append-only**: no update/delete API exists. Domain: the
  pure module `core/src/command-log.ts` — `recordCommand(scenesDir, input)`
  (validates kind/actor/payload/space_id/command_id **before** any filesystem
  access, appends under the log's lock, deep-copies the payload, generates
  `clog:<uuid>` ids unless a unique caller-provided one is given;
  `duplicate_command_id` on a repeat) and `listCommands(scenesDir, input?)`
  (filters by exact `kind` and `space_id`, `limit` integer **1..500** default
  **100** — the `_scene_search`/`_inbox_list` convention, invalid →
  `invalid_input` **before** any read — oldest-first page plus the full
  filtered `total`, cheap telemetry per S4).
- **Replay/audit is read-only** (S4): `_command_log` **renders** the command
  sequence (oldest-first, kind/space_id filters, bounded page); it never
  re-applies it — the log records what happened and no destructive
  re-execution exists anywhere in the command-log surface. The v0.8 mutators
  (T2 typed relations, T3 org chart handoffs, T4 events) call
  `recordCommand`; T1 shipped the infrastructure, the read tool and the tests
  that exercise the domain function directly, T2 records relation edits
  through it.
- **Typed relations** (`_relation_list`, the surface is now **28 tools**;
  scene contract **0.4.0**): first-class **typed semantic edges** between
  living scene elements — `claim→evidence`, `question→decision`, etc. — as a
  separate **`semantic_layer.relations[]`** collection of typed records
  (edges stay frozen; no new semantic category, per the ontology). A record
  is `{ relation_id: "relrec:<uuid>", rel_type: "rel:<slug>", source, target,
  provenance, created_at, updated_at?, label? }` where `rel_type` follows the
  `rel:<slug>` grammar (`RELATION_TYPE_PATTERN`, the `BATCH_ID_PATTERN`
  convention) and `relation_id` the `relrec:<slug>` grammar
  (`RELATION_ID_PATTERN`). **Integrity**: endpoints must be living elements
  (`dangling_reference` on a missing/retired endpoint; `removeElement` refuses
  to remove a relation-referenced element). **Write path**: relation edits
  travel as `relate`/`unrelate` proposals through the existing
  `_scene_propose`/`_proposal_decide` flow (ADR 0005 — pending never mutates
  content; only an accepted/modified human decision applies the edit via the
  pure `addRelation`/`removeRelation` builders in `core/src/relations.ts`);
  each accepted/modified relation decision is recorded in the command log
  (`cmd:relation-added` / `cmd:relation-removed`) and reported as `command_id`.
  **Read path**: `_relation_list` (readOnly) filters by exact `rel_type` and
  by `element_id` (relations touching that element on either endpoint).
  **Upgrade on read**: stored `0.1.0`/`0.2.0`/`0.3.0` scenes stay readable —
  the lift adds `relations: []` and stamps `0.4.0`; the board contract stays
  `0.3.0`.
- **Agent org chart** (T3; `_delegation_add`, `_delegation_remove`,
  `_handoff_propose`, `_handoff_decide` — the surface is now **32 tools**):
  delegation links and handoffs as first-class board state. **Delegation
  links** (`board.delegation_links[]`, additive optional field, S3) are board
  **topology, not scene content**: `{ link_id: "dlg:<uuid>", from, to,
  kind?, created_at }` where the endpoints are harness adapters
  (`adp:<slug>`) or work sessions (`ses:<slug>`) that must exist on the board.
  They are drawn/removed through the human-actor tools `_delegation_add` /
  `_delegation_remove` (the `_adapter_add`/`_adapter_remove` convention),
  **never** through the proposal flow: ADR 0005 gates scene content and board
  design writes, while the adapter registry is direct human-actor board state —
  links belong to that same class (S4: delegation only through drawn links, no
  orchestration code). Guards: endpoint grammar (`invalid_input`), endpoint
  existence (`unknown_adapter` / `unknown_session`), self-link (`invalid_input`)
  and duplicate directed pair (`duplicate_link`; the reverse direction is
  different topology). **Handoffs** (`board.handoffs[]`, additive optional
  field, S3) travel as **proposals**: `{ handoff_id: "hnd:<uuid>", from, to,
  scope, goal, state: pending|accepted|rejected, proposed_at, decided_at?,
  decision? }` — `_handoff_propose` appends a `pending` record (never a silent
  write) and only the human decision `_handoff_decide` (`accepted` | `rejected`,
  binary — a handoff is a transfer decision, there is no `modified`) reaches a
  terminal state: the board-level twin of the results discipline
  (`_result_record`/`_result_decide`). Scope/goal are non-empty after trim, at
  most 2000 code points each (the steering-instruction convention). **Command
  log**: every org chart mutation is recorded best-effort (the T2
  relation-command discipline — the board write commits first, a log store
  failure is absorbed): `cmd:delegation-added` / `cmd:delegation-removed` /
  `cmd:handoff-proposed` / `cmd:handoff-accepted` / `cmd:handoff-rejected`,
  reported as `command_id`. **Team view**: `_board_pulse` gains the additive
  `org_chart` dimension — one member per adapter and session (active-session
  counts / session states, delegation links in/out, handoff counts split into
  the draft side `pending` and the applied side `decided`, so the draft-vs-
  applied separation stays intact inside the new dimension); the dimension is
  board-wide (links and handoffs carry no space, so the `space_id` filter does
  not narrow it) and the spaces rows/totals keep their exact v0.6 shape.
  **Attribution (v0.10 T4, E6)**: a delegation link or handoff counts in the
  member rows AND the totals only when **both endpoints are living members**
  (adapters/sessions on the board) — the totals equal the sum of the member rows
  by construction. The records stay on the board as history (and in the command
  log as audit): a decided handoff whose endpoint was removed is excluded from
  the team view but retained as a historical record.
  **Cascade**: `removeAdapter` removes the adapter's delegation links and
  pending handoffs with it (topology and live directives never dangle — the
  INV-09 spirit); decided handoffs stay as historical records and the command
  log keeps the audit trail. Domain: the pure module `core/src/org-chart.ts`
  (`addDelegationLink`/`removeDelegationLink`/`proposeHandoff`/`decideHandoff`/
  `removeAdapterOrgChartTraces`/`buildOrgChart`).
- **Tiered event channel** (T4; `_event_publish`, `_event_action` — the
  surface is now **34 tools**): harness adapters publish events with severity
  and the board routes them by tier — the absorbed ambient-agents pattern,
  keeping the human-decision discipline (S4: escalada por niveles). **Events**
  (`board.events[]`, additive optional field, S3) are
  `{ event_id: "evt:<uuid>", adapter_id, severity: low|medium|high,
  kind: "evk:<slug>", summary (≤500 code points), space_id?, published_at,
  state: open|batched|expired|actioned, proposal_id? }`. The tiered routing
  is decided at **birth by severity**: `high` events are born `open` and
  interrupt the `_inbox_list` decision queue (additive `event` item kind +
  `totals.events`; they never auto-expire — an interruption that silently
  ages out is not an interruption); `low`/`medium` events are born `batched`,
  batch into the `_board_pulse` events dimension (additive `events` output
  field — counts per state/severity + the bounded `batched_summaries` — and
  `totals.open_events`) and expire after a bounded lifetime (**24 hours**,
  `EVENT_TTL_BATCHED_MS`). **Expiry is a state transition** (`batched` →
  `expired`), cheap, no model calls: the lazy sweep runs inside every event
  mutation (publish/action) and records `cmd:event-expired` per transition —
  the read paths stay read-only. **Action becomes proposal**: an event that
  requires a change becomes a proposal through the existing `_scene_propose`
  discipline — `_event_action` commits the pending proposal first (origin =
  the event's adapter), then the event records `actioned` with the
  `proposal_id` reference; never a silent write (the ADR 0005 proposal→
  decision discipline stays the real gate; any severity may be actioned, only
  `open`/`batched` events — `already_actioned` / `invalid_event_state` on the
  rest, expiry wins). **Validation** (invalid_input conventions, board
  untouched): adapter grammar + existence (`unknown_adapter`), severity enum
  (the domain owns it), kind grammar (`evk:<slug>`, the `rel:<slug>`
  relation-type convention), summary bounds (non-empty after trim, ≤500 code
  points, stored trimmed), space_id grammar (optional, grammar-checked only —
  an event is a historical record). **Command log**: every lifecycle is
  recorded best-effort (the T2/T3 relation-command discipline):
  `cmd:event-published` / `cmd:event-actioned` / `cmd:event-expired`,
  reported as `command_id`. Domain: the pure module `core/src/events.ts`
  (`publishEvent`/`actionEvent`/`buildEventBatch`).
- The 26 frozen tools keep their exact shape (names, input properties,
  contract hints); no new gates; the scene schema is `0.4.0` (T2) with the
  board schema unchanged at `0.3.0` (T3/T4 add the additive optional
  `delegation_links`/`handoffs`/`events` fields — stored boards stay valid;
  `_inbox_list` and `_board_pulse` gain additive output fields, documented
  in their tool rows).

## What's new in 0.6

Contract stays **0.3.0** — v0.6 adds the Agent Inbox, mid-run steering, crazy 8s
variant requests and additive board fields (`schema_version` and the MCP server
version stay `0.3.0`):

- **Agent Inbox** (`_inbox_list`, the surface is now **23 tools**): a read-only
  board-wide decision queue aggregating everything that needs a human decision —
  pending proposals from every space's scene, `awaiting_input` sessions with
  their open question, and `returned` results not yet decided. Each item carries
  `kind`, `space_id`/`session_id`, `id`, `preview` (proposal preview / question
  prompt / result summary), `origin` and queue age from the stored timestamp
  (proposal `created_at` / question `asked_at` / result `recorded_at`); items
  are ordered oldest-first, `limit` (integer **1..500**, default **100**)
  truncates after aggregation (`truncated: true` when items were dropped) and
  `totals` count the full queue per kind. Optional `space_id` filter (proposals
  by space, sessions/results by originating space). Domain: the pure module
  `listInbox(scenesDir, input?, nowMs?)` in `core/src/inbox.ts` (no MCP imports,
  no writes, no new gates). Telemetry stays cheap (age + counts, never a model
  judge per item).
- **Additive `recorded_at` on results**: `recordResult` stamps the recording
  timestamp (ISO date-time) so the inbox can compute result queue age; the field
  is **optional** in the board schema, so stored 0.3.0 documents stay valid, and
  stored results predating it report `queued_age_ms: null` (never a guess).
- **Mid-run steering** (`_session_steer`, the surface is now **24 tools**): queues a
  steering instruction on a `running` session — `{ instruction, queued_at }` is
  appended to the additive `session.steer_queue[]` field, visible in the board
  document (`_board_get`). The session must be running (any other state →
  `invalid_session_state`; unknown session → `unknown_session`; existence and state
  are checked **before** the bounds, the question-channel precedence); the
  instruction must be a non-empty string after trim of at most **2000 code points**
  (`Array.from(...).length`, the v0.5 convention) → `invalid_input` otherwise, board
  untouched. The session keeps running — steering never changes its state and adds
  no gate. Domain: the pure mutator `steerSession(board, input)` in
  `core/src/sessions.ts`.
- **Crazy 8s** (`_session_variants`, the surface is now **25 tools**): registers a
  candidate-variant set request on a `running` session — the additive
  `session.variant_request` field records `{ scope_keys, count, requested_at }`,
  visible in the board document (`_board_get`). The session must be running (any
  other state → `invalid_session_state`; unknown session → `unknown_session` —
  existence and state are checked **before** everything else); `count` is an
  integer **2..8** (default **4**, `invalid_input` otherwise — validated before the
  scene read, the `_scene_search` limit convention); `scope_keys` must be a
  non-empty array resolving to **living** elements of the session's originating
  scene (unresolvable or retired keys → `invalid_input` — the documented choice:
  the scope keys are tool input, and `invalid_derivation` stays reserved for the
  derivation lineage shape; malformed grammar → `invalid_key`; missing scene →
  `scene_not_found`, the `_session_open` `getScene` precedent). A re-request
  **replaces** the previous request (latest wins — the request is a live
  directive, not history). **Design (record-on-session, not proposal-routed)**:
  the request is a record, never a design write (S4) — the generated variations
  reach scene content only through `_scene_propose` and a human decision via
  `_proposal_decide` (ADR 0005/0014); no new gate and no new decide operation.
  **Open question**: the frozen `_scene_propose` candidate-set cap stays 2..5
  (S3 — not extended), so a 6..8 request must be curated down to at most 5
  candidates before it can be proposed as one frozen candidate set; raising the
  cap is a future contract decision. Domain: the pure mutator
  `requestSessionVariants(board, input)` in `core/src/sessions.ts` (constants
  `VARIANTS_COUNT_MIN`/`VARIANTS_COUNT_MAX`/`VARIANTS_COUNT_DEFAULT`).
- **Control surface** (`_board_pulse`, the surface is now **26 tools**): a
  read-only live view of the board rendering **recoverability** (S4) — what is
  draft and revisable vs what is applied effect, never a risk score. One row
  per space on the board separates the **DRAFT** (pending proposals, active
  sessions — `requested`/`running`/`awaiting_input` — with their state,
  steering queue depth `steer_queue.length`, the open question while
  `awaiting_input` and variant-request presence, and `returned` results not
  yet decided) from the **APPLIED** effect (decided proposals
  `accepted`/`modified`/`rejected`, terminal sessions
  `completed`/`failed`/`cancelled`, decided results
  `accepted`/`changes_requested`/`discarded`); every item is classified into
  exactly one side, never ambiguous. Board-level totals: spaces count and the
  total pending decisions, **aligned with the `_inbox_list` aggregation** —
  the pending side composes on top of `listInbox` (the single source of
  truth for "what needs a human decision"), so the two can never diverge;
  scene files are the proposal source, so a space the board does not list
  feeds the totals but has no row. Optional `space_id` filter narrows rows and
  totals (the `_inbox_list` filter semantics). Read-only: no new gates, no
  writes, cheap telemetry (counts, depths, states — no model calls, no
  timestamps beyond what the stored documents carry). Domain: the pure query
  `boardPulse(scenesDir, input?)` in `core/src/pulse.ts`.
- The 22 frozen tools keep their exact shape (names, input properties, contract
  hints); no new gates — the proposal → human-decision discipline stays the only
  approval point.

## What's new in 0.4

Contract stays **0.3.0** — v0.4 is API and hardening, with no schema change
(`schema_version` and the MCP server version stay `0.3.0`):

- **Primary space registration**: `createPrimarySpace(board, { space_id, title })` registers a
  free `page:<slug>` primary space on the board (pure; validates the resulting board). An
  `xspace:<slug>` id is rejected with `invalid_space_id` pointing at `deriveSpace`, a duplicate id
  throws `duplicate_space`, and an id outside the `page:<slug>` grammar throws `invalid_space_id`
  (page slugs allow underscores: `[a-z0-9][a-z0-9_-]*`). The MCP tool `_space_create` (the surface
  is now **22 tools**) creates the space's empty scene **exclusively** and registers it on the board.
- **`proposalFromComment` hardening**: `source_comment_id` travels through `proposeAction`'s input,
  so its element-id grammar (`el:<slug>`) applies (`invalid_input` otherwise) and the appended action
  is never mutated after the fact; a payload that references a concrete element other than the
  comment anchor throws `target_mismatch` (the anchor check runs before `unknown_target`).
- **`recordBatchVersion` board validation**: the resulting board is validated
  (`assertBoardIntegrity`) before returning — a pre-existing dangling entry surfaces as a typed
  integrity error. Whether the batch itself exists is the **caller's** responsibility.
- **Question/answer channel bounds**: `prompt` ≤ 2000 chars, `options` ≤ 20 entries of ≤ 200 chars
  each, `answer` ≤ 4000 chars → `invalid_input`; the state/existence errors (`unknown_session` /
  `invalid_session_state`) take precedence over bound violations. **v0.5**: the bounds count
  **code points** (`Array.from(str).length`), not UTF-16 units — an emoji counts 1.
- **Validated context append**: `recordContext(board, context)` (exported from the barrel) is used by
  `_context_build` instead of a manual push.
- **MCP 0.4 surface**: `_space_create` joins the frozen surface (22 tools); `_space_derive` and
  `_space_create` use exclusive scene-file creation (O_EXCL) and their board-failure cleanup removes
  only the file the call created; `_proposal_decide` records a batch version only when the batch is
  non-empty in the stored scene and the space is on the board, and absorbs only `FathomStoreError`
  (domain invariant errors propagate); `_scene_propose` `variants` carry a real zod schema at the
  boundary; `_batch_list` summaries report each action's **own** stored `batch_id` (never the request
  echo); batch-grammar prose is derived from `BATCH_ID_PATTERN` and the `_scene_search` limit bounds
  from named constants (single source).
- **New error codes**: `invalid_space_id`, `duplicate_space`, `target_mismatch`.

## What's new in 0.3.0

- **Proposal batches** (ADR 0013): `agent_action.batch_id?` (grammar
  `^btc:[a-z0-9][a-z0-9-]{0,63}$`, `BATCH_ID_PATTERN`); `listBatch(scene, batch_id)`
  lists a batch across states; when a human decision terminalizes the **last pending
  action of a batch**, the board records a **batch-anchored version** of the space
  (`recordBatchVersion(board, input)` — a `versions[]` entry carrying `batch_id`).
- **Candidate-set variants** (ADR 0014): `agent_action.variants?` — 2..5 entries
  `{ variant_id, label, payload }`; an `accepted`/`modified` decision on a proposal with
  variants **requires `selected_variant`** (the variant's payload is applied and the
  remaining candidates are discarded); without variants the behavior is unchanged.
- **Comment → proposal** (ADR 0014): `proposalFromComment(scene, input)` turns an
  existing scene comment into a `pending` proposal carrying `source_comment_id`; the
  target derives from the comment anchor (its element key, or its element id when
  keyless). The decision stays human as always.
- **Question/answer channel** (ADR 0014): `work_session.state` gains `awaiting_input`;
  `questionSession(board, input)` asks a running session a question (prompt + optional
  options); `answerSessionQuestion(board, input)` returns the session to `running`,
  appends to `session.answers[]` and clears the open question.
- **Contract upgrade on read**: `schema_version` is now `"0.3.0"`; stored `0.1.0` **and
  `0.2.0`** scenes are still readable and are upgraded on read by `upgradeScene`
  (writes always store `0.3.0`).
- **Advisory hardening** (native review fixes): shared `normalizeScopeKeys`, real secret
  **redaction** in built agent contexts (policy `no_secrets_inv_08`), `recordResult`
  requires a `running`/`completed` session, `decideResult` validates its input before
  the state check, typed `invalid_derivation` guard, `openSession` returns an
  independent session (no aliasing), `credential_ref` stored trimmed.
- **New error codes**: `invalid_batch_id`, `invalid_variant`, `unknown_comment`,
  `invalid_derivation`, `invalid_session_state`, `missing_branch`,
  `duplicate_version_id`, `scene_exists`, `board_write_failed`.
- **MCP 0.3.0 surface**: 21 tools — `_comment_propose`, `_session_question`,
  `_session_answer` and `_batch_list` join the v0.2 surface; `_scene_propose` gains
  `batch_id?`/`variants?`/`source_comment_id?`, `_proposal_decide` gains
  `selected_variant?` and `_scene_search` gains `limit?` (integer 1..500, truncating
  after filtering with `truncated: true`).

Design references (local-only, gitignored): ADR
[0002](../docs/ai/adr/0002-two-layer-semantic-scene-contract.md) (two layers, seven
categories), [0004](../docs/ai/adr/0004-embedding-protocol.md) (embedding protocol),
[0005](../docs/ai/adr/0005-agent-actions-as-proposals.md) (agent actions as proposals),
[0009](../docs/ai/adr/0009-hierarchical-exploration-spaces.md) (hierarchical exploration
spaces), [0010](../docs/ai/adr/0010-stable-element-keys.md) (stable keys),
[0011](../docs/ai/adr/0011-pluggable-agent-harness-adapters.md) (pluggable agent harness
adapters), [0012](../docs/ai/adr/0012-mcp-tool-contract-hygiene.md) (MCP contract
hygiene), [0013](../docs/ai/adr/0013-proposal-batches-and-review-stepper.md) (proposal
batches and review stepper),
[0014](../docs/ai/adr/0014-agent-human-channel-vocabulary.md) (agent-human channel
vocabulary: batches, candidate sets, question channel, comment → proposal); product
context in [`docs/ai/product-vision.md`](../docs/ai/product-vision.md),
[`docs/ai/technical-architecture.md`](../docs/ai/technical-architecture.md) and
[`docs/ai/ontologia-fathom.md`](../docs/ai/ontologia-fathom.md) (field and identifier
authority).

## Requirements

- Node.js **>= 22** (developed on 22.x)
- **pnpm**

## Install, build, test, typecheck

Run from this directory (`core/`):

```bash
pnpm install        # install dependencies
pnpm build          # tsc -p tsconfig.json  -> dist/
pnpm test           # vitest run
pnpm typecheck      # tsc --noEmit
```

Dependencies: `@modelcontextprotocol/sdk`, `ajv`, `ajv-formats`, `zod`. Dev: `typescript`,
`vitest`, `@types/node`, `tsx`.

## Library usage

```ts
import {
  SCHEMA_VERSION,
  createScene, addElement, updateElement, removeElement, setVisual,
  validateScene, validateBoard, formatValidationErrors,
  resolveKey, aliasesFor,
  proposeAction, decideProposal, listBatch, proposalFromComment,
  addRelation, removeRelation, listRelations,
  getScene, saveScene, updateScene, sceneFilePath,
  createBoard, getBoard, saveBoard, updateBoard,
  createPrimarySpace, deriveSpace, addBranch, setBranchVerdict, recordBatchVersion, consolidate,
  addAdapter, removeAdapter, openSession, transitionSession,
  questionSession, answerSessionQuestion,
  buildAgentContext, recordContext, recordResult, decideResult,
  upgradeScene, upgradeBoard,
  FathomError, FathomValidationError, FathomIntegrityError,
  FathomKeyError, FathomProposalError, FathomStoreError,
} from "@fathom/core";

// 1. Create and build a scene (builders are pure: they never mutate the input).
let scene = createScene("page:my-canvas");
scene = addElement(scene, "nodes", {
  semantic_type: "concept",
  title: "Data model",
  key: "A1",
  provenance: { kind: "human", origin: "operator" },
});
scene = setVisual(scene, /* element id from scene */ "el:data-model", {
  shape: "rectangle", x: 40, y: 40, w: 160, h: 80,
});

// 2. Validate against the frozen contract v0.3.
const result = validateScene(scene);
if (!result.valid) console.error(formatValidationErrors(result.errors));

// 3. Persist atomically under a lock (validate-before-write).
saveScene("./scenes", scene);
const loaded = getScene("./scenes", "page:my-canvas");
const updated = await updateScene("./scenes", "page:my-canvas", (s) =>
  addElement(s, "nodes", {
    semantic_type: "task", title: "Write contract tests", key: "A2",
    provenance: { kind: "agent", origin: "w2" },
  }),
);

// 4. Initialize the board (no MCP tool creates it; do it through the library).
saveBoard("./scenes", createBoard());
const board = getBoard("./scenes");

// 5. Register a primary space (v0.4): a free page:<slug> primary on the board
//    (pure; validates the resulting board). An xspace: id routes to deriveSpace
//    and a duplicate id throws duplicate_space.
const withPrimary = createPrimarySpace(board, {
  space_id: "page:my-canvas", title: "My canvas",
});
saveBoard("./scenes", withPrimary);

// 6. Explore: derive an xspace from the parent (parent-key resolution is the
//    caller's job — the board store holds no scene data).
const explored = deriveSpace(withPrimary, {
  from_space_id: "page:my-canvas",
  space_id: "xspace:rework-data-model",
  title: "Rework the data model",
  element_keys: ["A1"],
  label: "derives from the capture",
});
saveBoard("./scenes", explored);
saveScene("./scenes", createScene("xspace:rework-data-model"));

// 7. Agent changes are proposals; only a human decides. Proposals can be
//    grouped into batches (ADR 0013) and carry candidate sets (ADR 0014).
const proposed = proposeAction(scene, {
  change_kind: "modify",
  target: "A1",
  preview: "Retitle 'Data model' to 'Domain model'",
  origin: "architect-agent",
  batch_id: "btc:rework-data-model",
  payload: { element_id: "el:data-model", patch: { title: "Domain model" } },
});
// listBatch(scene, "btc:rework-data-model") reads the batch across states.
const decided = decideProposal(proposed, {
  proposal_id: "prp:...", outcome: "accepted", actor: "operator",
});
// When the decision terminalizes the last pending action of the batch, the
// board can record the batch-anchored version (library side):
const withVersion = recordBatchVersion(withPrimary, {
  space_id: "page:my-canvas", batch_id: "btc:rework-data-model", actor: "operator",
});

// 8. A comment becomes a proposal (ADR 0014): the target derives from the
//    comment anchor; the decision stays human.
const fromComment = proposalFromComment(scene, {
  comment_id: "el:note-1", change_kind: "modify",
  payload: { element_id: "el:data-model", patch: { title: "Domain model" } },
});

// 9. Harness session over a semantic scope (never mutates the design), with
//    the question/answer channel (ADR 0014).
const withAdapter = addAdapter(withPrimary, {
  adapter_id: "adp:local", kind: "mcp", endpoint: "stdio:fathom-mcp",
});
const { board: sessionBoard, session } = openSession(withAdapter, {
  adapter_id: "adp:local",
  originating_space_id: "page:my-canvas",
  scope_keys: ["A1"],
  goal: "Review the data model",
  scene: loaded,
});
const running = transitionSession(sessionBoard, session.session_id, "running");
const asked = questionSession(running, {
  session_id: session.session_id,
  prompt: "Which model should own this edge?",
  options: ["A", "B"],
}); // session state is now awaiting_input with session.question set
const answered = answerSessionQuestion(asked, {
  session_id: session.session_id, answer: "A",
}); // back to running; answers[] = [{ prompt, answer, answered_at }]
const withResult = recordResult(answered, {
  session_id: session.session_id, kind: "report", summary: "Review complete",
});
const done = decideResult(withResult, {
  result_id: "res:...", outcome: "accepted", actor: "operator",
});

// v0.4: build an agent context and record it on the board through the validated
// append (recordContext validates the context and the resulting board).
const context = buildAgentContext(loaded, { scope_keys: ["A1"] });
const withContext = recordContext(sessionBoard, context);

// 10. Keys resolve case-insensitively, including retired keys.
const resolution = resolveKey(scene, "a1"); // found, element_id, retired?
const history = aliasesFor(scene, "A1");    // append-only alias history
```

## Public API (frozen v0.3 contract surface, extended in v0.4, v0.8, v0.9 and the backlog sweep)

All names below are exported from `core/src/index.ts`:

**Schema validation** — `SCHEMA_VERSION` (`"0.7.0"`), `validateScene(scene)` →
`{ valid, errors: [{ path, message }] }`, `validateBoard(board)` (same error format),
`formatValidationErrors(errors)`.

**Scene builders** (pure, no input mutation) — `createScene(spaceId)`, `addElement(scene,
category, input, trace?)`, `updateElement(scene, elementId, patch, trace?)`, `removeElement(scene,
elementId)`, `setVisual(scene, elementId, visual)`, `SPACE_ID_PATTERN`,
`QUALIFIED_KEY_REF_PATTERN`. **v0.9 T1**: the optional trailing `trace` argument
is a `ProvenanceTrace` (validated by `validateProvenanceTrace`); absent → the
builder stamps a `manual` trace (the direct-write anchor).

**Referential integrity** — `assertSceneIntegrity(scene)`: throws the matching typed error
on the first violation (dangling edge/comment/contains/derives_from/visual references →
`FathomIntegrityError` codes `dangling_reference`; `contains`/`derives_from` cycles →
`contains_cycle`/`derives_from_cycle`; duplicate element ids → `duplicate_id`; shared
living keys → `FathomKeyError` `duplicate_key`; 0.7.0 UI surfaces: duplicate
`surface_id` / scene-wide duplicate `box_id` → `duplicate_id`, single root →
`ui_root_violation`, same-surface parent resolution → `ui_unknown_parent`, acyclic
parent chain → `ui_parent_cycle`, `visual_layer.ui_boxes` keys resolving to an
existing box → `dangling_reference`). Shared by the builders and the scene store;
`derives_from` may point at a retired (tombstoned) element or at a **qualified
cross-space reference** `<space_id>/<KEY>` (v0.2 consolidation lineage; form checked by
`QUALIFIED_KEY_REF_PATTERN`, existence lives in the source scene).

**UI skeleton (0.7.0, ADR 0016)** — the contract types and grammars
`UiSurface`, `UiBox` (added to `SemanticLayer.ui_surfaces`), `VisualLayer.ui_boxes?`
(`Record<string, Record<string, unknown>>`), `UI_SURFACE_ID_PATTERN`
(`^uis:[a-z0-9][a-z0-9_-]*$`), `UI_BOX_ID_PATTERN`
(`^uib:[a-z0-9][a-z0-9_-]*$`) and the proposal payload types
`ProposalPayloadUiSurfaceAdd`, `ProposalPayloadUiSurfaceReplace`,
`ProposalPayloadUiSurfaceDiscard`, `ProposalPayloadUiStyleSet`, plus
`LegacySemanticLayerWithRelations` / `LegacyScene060` for the upgrade input union.
UI edits reach scene content only through the proposal flow
(`ui_surface_add` / `ui_surface_replace` / `ui_surface_discard` / `ui_style_set`);
surface/box integrity is enforced by `assertSceneIntegrity` (one implementation shared
with the proposal validation) and the cascade prune drops `ui_boxes` entries of boxes
that no longer exist.

**Stable keys (ADR 0010)** — `KEY_PATTERN`, `SEED_PREFIXES`, `normalizeKey(raw)`,
`normalizeScopeKeys(rawKeys)` (shared scope-key normalization: trim + uppercase + dedupe,
used by `openSession` and `buildAgentContext`), `resolveKey(scene, key)`, `aliasesFor(scene,
key)`, type `KeyResolution`.

**Agent proposals (ADR 0005) + batches, candidate sets and comment → proposal
(ADR 0013/0014)** — `proposeAction(scene, proposal)`, `decideProposal(scene, decision)`,
`listBatch(scene, batch_id)` (pure query: every `agent_action` of the batch across
states; invalid grammar throws `invalid_batch_id`, an unknown batch yields an empty
list), `proposalFromComment(scene, input)` (appends a `pending` proposal carrying
`source_comment_id`; target = the comment anchor's element key, or its element id when
keyless; unknown comment → `unknown_comment`, unresolvable anchor → `dangling_reference`;
**v0.4**: `source_comment_id` travels through `proposeAction`'s input, so its element-id
grammar (`el:<slug>`) applies (`invalid_input` otherwise) and the appended action is never
mutated after the fact; a payload referencing a concrete element other than the comment
anchor throws `target_mismatch`, and the anchor check runs **before** `unknown_target`).
Payload shape errors split by field kind: missing/invalid **string** fields report
`invalid_input` (`requireString`), while missing/invalid **key arrays** (`element_keys`) and
non-object payloads report `invalid_payload`.

**Scene store** — `sceneFilePath(scenesDir, spaceId)`, `saveScene(scenesDir, scene)`,
`getScene(scenesDir, spaceId)`, `updateScene(scenesDir, spaceId, mutate)`.

**Element content read (additive)** — `getElementContent(scenesDir, spaceId, elementId)` →
`SemanticElement`: reads ONE element's content by id without a whole-scene dump (the
context-dimension read; also exposed as the discovery tool `fathom_element`). Read-only:
the scene is loaded through `getScene` (stored legacy scenes upgrade on read) and the
returned element is a copy — mutating it never touches the stored scene. The element-id
grammar is validated **before any filesystem access** (invalid → `invalid_input`); a
missing space → `scene_not_found` (the `getScene` store convention); a missing living
element → `unknown_element`.

**Typed relations (v0.8 T2)** — `addRelation(scene, input)` (pure builder: validates the
`rel:<slug>` grammar (`RELATION_TYPE_PATTERN`) and the living endpoints, generates
`relrec:<uuid>` ids, returns a new scene with the record appended to
`semantic_layer.relations[]`; a missing/retired endpoint → `dangling_reference`),
`removeRelation(scene, relationId)` (pure builder; unknown id → `unknown_relation`),
`listRelations(scene, filter?)` (pure query: exact `rel_type` and/or `element_id` filters —
relations touching that element on either endpoint; invalid grammar → `invalid_relation_type`),
types `Relation`, `AddRelationInput`, `ListRelationsFilter`, `RELATION_TYPE_PATTERN`,
`RELATION_ID_PATTERN`. Relation edits reach scene content only through the proposal→
decision flow: the `relate`/`unrelate` change kinds carry the edit in the proposal payload
and `decideProposal` applies it on an accepted/modified decision (ADR 0005).

**Crystallization with evidence (v0.9 T3)** — `crystallizeRelation(scene, {
relation_id, evidence })` (pure builder: promotes a draft typed relation to a
crystal, stamping the additive optional `crystallization` record
`{ crystallized_at, evidence, state: "crystal" }`; validation precedence:
`invalid_input` (input/relation_id) → `unknown_relation` →
`invalid_relation_type` (stored guard) → `already_crystallized` (one-way) →
`invalid_crystallization_evidence` (shape; entries normalized — extra
properties never reach stored history); returns a new scene; the command-log
EXISTENCE check is IO at the MCP boundary (`unknown_command_id`)),
`validateCrystallizationRecord(record)` (read-side guard:
`invalid_crystallization_record` / `invalid_crystallization_evidence`;
normalized clone), `validateCrystallizationEvidenceEntry(entry)` (the entry
guard). Constants: `CRYSTALLIZATION_STATES` (`draft|crystal`). Types:
`CrystallizationRecord`, `CrystallizationEvidenceEntry`,
`CrystallizationState`, `CrystallizeRelationInput`. The record's absence IS
the uncrystallized draft state (no backfill on the 0.5.0 → 0.6.0 lift);
crystallization is metadata promotion, never a silent scene write (ADR 0005
discipline) — the lifecycle is recorded as `cmd:relation-crystallized` by the
MCP layer and the relation's `provenance_trace` is untouched.

**Provenance and version chain (v0.9 T1)** — `validateProvenanceTrace(trace)`
(validates the additive optional `provenance_trace` record — per-kind
`source_id` pairing: `session` → `ses:<slug>`, `proposal` → `prp:<slug>`,
`command` → `clog:<slug>`; `manual` carries no id; invalid → typed
`invalid_provenance_trace`), the stamp helpers `manualProvenanceTrace()` /
`proposalProvenanceTrace(proposalId)` / `sessionProvenanceTrace(sessionId)` /
`commandProvenanceTrace(commandSourceId)` (each returns a fresh
`{ source_kind, source_id?, created_at }` trace), `buildSceneHistory(scene,
commandEntries, input)` (pure, non-mutating: the navigable version chain —
every semantic element and relation oldest-first by `created_at`, each entry
`{ record_id, category, key?, title?, rel_type?, created_at, updated_at?,
provenance_trace, commands }` with `provenance_trace` null when absent and
`commands` the link-only command-log spine matches `{ command_id, kind,
recorded_at }`; `element_id` narrows to one element, `limit` integer 1..500
default 100) and `assertSceneHistoryInput(input)` (the tool-input guard).
Constants: `PROVENANCE_SOURCE_KINDS` (`session|proposal|command|manual`),
`PROVENANCE_TRACE_LIMIT_MIN` (1), `PROVENANCE_TRACE_LIMIT_MAX` (500),
`PROVENANCE_TRACE_LIMIT_DEFAULT` (100), `COMMAND_TRACE_SOURCE_PATTERN`
(derived from `COMMAND_KIND_PATTERN`), `SESSION_ID_PATTERN` (`ses:<slug>`),
`PROPOSAL_ID_PATTERN` (`prp:<slug>`). Types: `ProvenanceTrace`,
`ProvenanceSourceKind`, `SceneHistory`, `SceneHistoryEntry`,
`SceneHistoryCommandLink`, `SceneHistoryInput`. Stamping discipline (S1): the
applier paths stamp from the acting context — the MCP layer stamps the
proposal records (`_scene_propose`/`_comment_propose`/`_event_action`: session
origin → `session` with the session id, otherwise → `proposal` with the
proposal id) and the accepted/modified decision changes (`_proposal_decide`
stamps `proposal` traces on the changed elements and new relations); the pure
scene builders stamp `manual` by default and accept an explicit trace.

**Agent org chart (v0.8 T3)** — `addDelegationLink(board, { from, to, kind? })`
(pure: draws a delegation link between two org chart members — adapter `adp:<slug>`
or session `ses:<slug>` endpoints that must exist, `unknown_adapter` /
`unknown_session` otherwise; self-link and duplicate directed pair rejected;
`kind` non-empty after trim, ≤200 code points, stored trimmed),
`removeDelegationLink(board, linkId)` (pure; unknown id → `unknown_link`),
`proposeHandoff(board, { from, to, scope, goal })` (pure: appends a `pending`
handoff — never a silent write; scope/goal non-empty after trim, ≤2000 code
points each, stored trimmed), `decideHandoff(board, { handoff_id, outcome,
actor, rationale? })` (pure: the human decision — `accepted` | `rejected` only,
the outcome/actor validated before the lookup, `decideResult` precedence;
`unknown_handoff` / `already_decided`), `removeAdapterOrgChartTraces(board,
adapterId)` (pure cascade used by `removeAdapter`: the adapter's delegation
links and pending handoffs are removed with it; decided handoffs stay),
`buildOrgChart(board)` (pure read: the `_board_pulse` `org_chart` team view —
one member per adapter and session with active-session counts / states,
delegation links in/out and pending vs decided handoff counts, plus totals.
**Attribution (v0.10 T4, E6)**: links/handoffs count only when both endpoints
are living members — rows AND totals (the totals equal the sum of the rows by
construction); records with a removed endpoint stay as board history, excluded
from the view).
Constants: `DELEGATION_LINK_ID_PATTERN` (`dlg:<slug>`), `HANDOFF_ID_PATTERN`
(`hnd:<slug>`), `DELEGATION_ENDPOINT_PATTERN` (`adp:<slug>` | `ses:<slug>`),
`HANDOFF_STATES` (`pending|accepted|rejected`). Types: `DelegationLink`,
`Handoff`, `HandoffState`, `AddDelegationLinkInput`, `ProposeHandoffInput`,
`DecideHandoffInput`, `OrgChart`, `OrgChartMember`, `OrgChartTotals`. Delegation
links are board topology (human-actor operations, never the proposal flow);
handoffs travel through the proposal→decision discipline and their lifecycle is
recorded in the command log by the MCP layer.

**Tiered event channel (v0.8 T4)** — `publishEvent(board, { adapter_id,
severity, kind, summary, space_id? }, nowMs?)` (pure: appends an event to the
additive `events[]` collection; the tiered routing is decided at birth by
severity — `high` → `open` (interrupts the inbox), `low`/`medium` → `batched`
(batches into the pulse and expires after the bounded lifetime); adapter
grammar `invalid_input`, adapter existence `unknown_adapter`, severity enum /
kind grammar `evk:<slug>` / summary bounds (non-empty after trim, ≤500 code
points, stored trimmed) / space_id grammar all `invalid_input`; the lazy
expiry sweep runs before the append), `actionEvent(board, { event_id,
proposal_id }, nowMs?)` (pure: records `actioned` with the proposal reference
— the proposal is created through the existing `_scene_propose` discipline
first; unknown `unknown_event`, already actioned `already_actioned`, expired
`invalid_event_state` — expiry wins; the sweep runs before the lookup),
`buildEventBatch(board)` (pure read: the `_board_pulse` events dimension —
counts per state/severity + the bounded `batched_summaries`, newest first. The
batched counters/summaries exclude a `batched`+`high` event — a state
unreachable through any MCP path (documented drop, v0.10 T4 E7; see the
`_board_pulse` tool row)).
Constants: `EVENT_ID_PATTERN` (`evt:<slug>`), `EVENT_KIND_PATTERN`
(`evk:<slug>`), `EVENT_SEVERITIES` (`low|medium|high`), `EVENT_STATES`
(`open|batched|expired|actioned`), `EVENT_TTL_BATCHED_MS` (24 h — the bounded
lifetime of a batched event), `EVENT_SUMMARY_MAX` (500 code points),
`EVENT_BATCH_SUMMARY_MAX` (5), `ADAPTER_ID_PATTERN` (`adp:<slug>`, single
source). Types: `BoardEvent`, `BoardEventState`, `EventSeverity`,
`PublishEventInput`, `ActionEventInput`, `PulseEvents`. Events are historical
records (like decided handoffs, their adapter reference may outlive the
adapter — no cascade on `removeAdapter`); an event that requires a change
becomes a proposal, never a silent write; the lifecycle is recorded in the
command log by the MCP layer (`cmd:event-published` / `-actioned` /
`-expired`).

**Scheduler with priority classes (v0.9 T2)** — `setPriority(board, { entity_id,
priority }, nowMs?)` (pure: assigns/replaces the additive optional
`realtime|soft|deferred` class — default `soft` when absent — of a LIVE item,
dispatched by id prefix: a pending handoff `hnd:` (record field; `unknown_handoff`
/ `already_decided` on the rest), an awaiting-action event `evt:` (record field;
`unknown_event` / `invalid_event_state` on the terminal states — the class never
changes the routing tier, severity gates the interruption), or a pending
proposal `prp:` (the board-side registry `proposal_priorities[]` upserts one
`{ proposal_id, priority, set_at }` entry, latest wins; the domain does not
check existence — the board store holds no scene data, the MCP layer
pre-checks it); the entity grammar per prefix and the priority enum are
`invalid_input`), `buildSchedulingState(board, { pending_proposals?, nowMs? })`
(pure read: the `_board_pulse` scheduling dimension — counts per class
(pending handoffs, awaiting-action events, pending proposals), overdue/aging
items per class (the age-based budget) and the next-due hint; the proposal
side is the caller's snapshot — the pulse feeds it from its single inbox
aggregation). Constants: `PRIORITY_CLASSES` (`realtime|soft|deferred`),
`PRIORITY_DEFAULT` (`soft` — the documented default when absent),
`PRIORITY_DUE_MS` (the per-class age-based budget: realtime 15 min, soft
24 h, deferred 7 d — an item is overdue when its deadline has passed). Types:
`PriorityClass`, `ProposalPriorityEntry`, `SetPriorityInput`,
`SchedulingInput`, `SchedulingProposalInput`, `SchedulingClassState`,
`SchedulingState`. Severity composition: severity gates the interruption
(v0.8 T4 untouched); the class orders the queue and budgets the deadline —
orthogonal axes. The lifecycle is recorded in the command log by the MCP
layer (`cmd:priority-set`); the class is scheduling metadata, never a gate
(S4: cheap state, no model calls, no new gates).

**Routines + REM compaction (v0.9 T4)** — `routinePatternKeyForProposal(proposal)`
(pure: derives the routine pattern key from a decided proposal's edit shape —
`relate` → `pat:relate:<rel_type body>`, `create` → `pat:create:<category>`,
`unrelate` → `pat:unrelate:any`, any other kind → `pat:<change_kind>:any`; a
payload without a usable discriminator falls back to the `any` shape),
`observeRoutineSuccess(board, { pattern_key }, nowMs?)` (pure: returns
`{ board, routine, created, promoted }` — the first observation births the
`draft` routine (`created`), every observation increments `success_count` and
stamps `last_success_at`, and the increment that CROSSES
`ROUTINE_PROMOTION_THRESHOLD` (2 — the MAGMA two-success rule) promotes a
**draft** routine to `active` (`promoted`; a demoted routine above the threshold
is never re-promoted automatically — a human demotion sticks); pattern_key
grammar `invalid_input`), `setRoutineState(board, { routine_id, state },
nowMs?)` (pure: the human-actor promote/demote override — promote stamps
`promoted_at` (the `success_count` kept), demote clears `promoted_at` and KEEPS
the `success_count` (honest telemetry); routine_id grammar / state enum
`invalid_input`, `unknown_routine`, `already_active` / `already_draft`),
`listRoutines(board, { state? })` (pure read: clones; the state filter enum is
`invalid_input`; a board without the field reads as empty),
`compactCommandLog(scenesDir, { keep? })` (IO: the REM compaction — keep the
last `keep` entries (integer 1..500, default 100, `invalid_input` otherwise)
PLUS every provenance anchor — crystallization `evidence[].command_id` and
command-sourced `provenance_trace.source_id` (`clog:` exact entry / `cmd:` kind
— EVERY entry of that kind) survive regardless of age/position; returns
`{ keep, removed, preserved_anchors, total_before, total_after }`; a missing log
reads as zeros and never creates the file; a no-op never rewrites the log; a
scene file that fails to read or validate ABORTS the compaction with its typed
error). Constants: `ROUTINE_STATES` (`draft|active`), `ROUTINE_ID_PATTERN`
(`rtn:<slug>`), `ROUTINE_PATTERN_KEY_PATTERN` (`pat:<segment>[:<segment>]*`),
`ROUTINE_PROMOTION_THRESHOLD` (2), `COMMAND_LOG_COMPACT_KEEP_MIN` (1) /
`COMMAND_LOG_COMPACT_KEEP_MAX` (500) / `COMMAND_LOG_COMPACT_KEEP_DEFAULT` (100).
Types: `Routine`, `RoutineState`, `ObserveRoutineSuccessInput`,
`RoutineObservation`, `SetRoutineStateInput`, `ListRoutinesInput`,
`CompactCommandLogInput`, `CompactCommandLogResult`. The observation path is the
existing proposal flow (an accepted/modified `_proposal_decide` decision observes
the edit shape — best-effort, the decision output shape unchanged); the
lifecycle is recorded in the command log by the MCP layer
(`cmd:routine-promoted` / `cmd:routine-demoted` / `cmd:log-compacted` — the
compaction recorded only when it removed something). Routines are telemetry
about the proposal→decision flow, never a bypass of it; compaction never
destroys an anchor (S4: provenance/crystallization references stay resolvable).

**Scene contract upgrade** — `upgradeScene(scene)`: `0.1.0`–`0.6.0` →
`0.7.0` (validated, nothing lost; the pre-0.4.0 lifts add the `relations: []`
collection, every pre-0.7.0 lift adds `semantic_layer.ui_surfaces: []` and leaves
`visual_layer` untouched — no `ui_boxes` fabricated; the 0.4.0 → 0.5.0, 0.5.0 → 0.6.0
and 0.6.0 → 0.7.0 lifts do **not** backfill provenance traces, crystallization records
or style — absence is the honest anchor / the uncrystallized draft state /
skeleton-only), `0.7.0` passes through, any other version throws
`unsupported_schema_version`.
**Board contract upgrade** — `upgradeBoard(board)`: a stored `0.2.0` board → `0.3.0` (lifted in memory on read; the
stored file is not rewritten), `0.3.0` passes through, any other version throws
`unsupported_schema_version`.

**Board document** — `BOARD_ID` (`"board:main"`), `BOARD_FILE` (`"board.json"`),
`boardFilePath(scenesDir)`, `createBoard()`, `getBoard(scenesDir)`, `saveBoard(scenesDir,
board)`, `updateBoard(scenesDir, mutate)` (lock → load → mutate → validate → atomic
write), `assertBoardIntegrity(board)`, `CREDENTIAL_REF_PATTERN`.

**Spaces, primary registration (v0.4), consolidation (ADR 0009) and batch-anchored versions
(ADR 0013)** — `createPrimarySpace(board, input)` (v0.4, `CreatePrimarySpaceInput`: appends a
`{ space_id, kind: "primary", title, status: "open" }` entry for a free `page:<slug>`; an
`xspace:<slug>` id is rejected with `invalid_space_id` pointing at `deriveSpace`, a duplicate id
throws `duplicate_space`, an id outside the `page:<slug>` grammar throws `invalid_space_id`, and an
empty `title` throws `invalid_input`; validates the resulting board), `deriveSpace(board, input)`,
`addBranch(board, input)`, `setBranchVerdict(board, input)` (all pure: return a NEW board),
`recordBatchVersion(board, input)` (pure: appends a `versions[]` entry of the space carrying
`batch_id`, recorded under the human `actor`; branch resolution: an explicit `branch_id` must exist
and belong to the same space, otherwise the space's **first active branch** anchors the version — a
space without any branch throws `missing_branch`; invalid batch grammar throws `invalid_batch_id`; a
duplicate `version_id` throws `duplicate_version_id`; **v0.4**: the resulting board is validated
(`assertBoardIntegrity`) before returning — a pre-existing dangling entry surfaces as a typed
integrity error, and whether the batch exists is the caller's responsibility),
`consolidate(scenesDir, input)` → `{ board, parentScene, decision }` (file-level applier).

**Version snapshot store and retention (backlog sweep T1; retention)** —
`VERSION_SNAPSHOT_FILE` (`"version-snapshots.json"`), `versionSnapshotsFilePath(scenesDir)`,
`saveVersionSnapshot(scenesDir, input)` (upsert by version_id, validate before writing;
**dedup**: when the incoming scene is deep-equal to the space's last snapshot the entry
stores an additive `scene_ref { version_id }` instead of a duplicate scene copy — refs
flatten to the content holder at write time and overwriting a referenced entry
materializes its referrers, zero data loss), `getVersionSnapshot(scenesDir, versionId)`
(resolves `scene_ref` chains to the content holder; a dangling or cyclic ref →
`invalid_version_snapshot`), `recordRestoredVersion(board, input)` (pure) and
`restoreVersion(scenesDir, input)` (the file-level human-actor applier behind
`_version_restore`; see «Spaces, branches, versions and consolidation» above), and
`compactVersionSnapshots(scenesDir, { keep_per_space?, actor })` — **explicit-only**
compaction (never an automatic sweep on write): keeps the newest `keep_per_space`
(integer 1..1000, default 100) snapshots per space plus protected entries (the
current-latest version, recent `pre_restore_version` backups, chain heads, and every
`scene_ref` target of a kept entry, transitively), removes the rest under the store lock
and returns `{ removed, kept, total_before, total_after }` — removals are reported, never
silent (`cmd:snapshots-compacted` recorded best-effort); validation runs before any
filesystem access; a missing store reads as the empty result and is never created. A
pruned version degrades through the existing typed `version_snapshot_unavailable`.
Types: `SaveVersionSnapshotInput`, `RecordRestoredVersionInput`, `RestoreVersionInput`,
`RestoreVersionResult`, `CompactVersionSnapshotsOptions`, `CompactVersionSnapshotsResult`.

**Harness sessions (ADR 0011) and the question/answer channel (ADR 0014)** —
`REDACTION_POLICY_NO_SECRETS` (`"no_secrets_inv_08"`), `addAdapter(board, input)`,
`removeAdapter(board, adapterId)`, `openSession(board, input)` → `{ board, session }`
(the returned session is an **independent copy** — it never aliases the board's session
object), `transitionSession(board, sessionId, state)`, `questionSession(board, input)`
(running → awaiting_input + `session.question = { prompt, options?, asked_at }`; **v0.4 bounds**:
`prompt` at most 2000 code points and `options` at most 20 entries of at most 200 code points
each — a violation throws `invalid_input`, and the existence/state checks (`unknown_session` /
`invalid_session_state`) run **before** the bounds; **v0.5**: the bounds count code points
(`Array.from(str).length`), not UTF-16 units),
`answerSessionQuestion(board, input)` (awaiting_input → running + `answers[]` append +
question cleared; the state check runs **before** the answer-string validation; **v0.4 bounds**:
`answer` at most 4000 code points → `invalid_input`, with the existence/state checks first;
**v0.5**: counted in code points),
`steerSession(board, input)` (v0.6 T2: appends `{ instruction, queued_at }` to the
additive `session.steer_queue[]` of a `running` session — mid-run steering; the
existence/state checks (`unknown_session` / `invalid_session_state`) run **before** the
bounds and the instruction is a non-empty string after trim of at most 2000 code points
→ `invalid_input`, stored trimmed; pure — the session state never changes),
`requestSessionVariants(board, input)` (v0.6 T3 crazy 8s: records the additive
`session.variant_request = { scope_keys, count, requested_at }` on a `running`
session — a candidate-variant set request over a semantic scope; existence/state
checks first, then `count` an integer 2..8 (default 4) and the `scope_keys` shape
(non-empty array, normalized through the shared `normalizeScopeKeys` helper) →
`invalid_input`; a re-request **replaces** the previous request (latest wins);
pure — the session state never changes. The request is a record, never a design
write: candidate content reaches a scene only through a proposal and a human
decision. Scope-key **resolution** against the originating scene is the caller's
responsibility (the MCP surface loads the scene with `getScene` and resolves
before calling; unresolvable or retired keys → `invalid_input` there). Constants:
`VARIANTS_COUNT_MIN` (2), `VARIANTS_COUNT_MAX` (8), `VARIANTS_COUNT_DEFAULT` (4).
Types: `RequestSessionVariantsInput`, `SessionVariantRequest`. The frozen
`_scene_propose` candidate-set cap stays 2..5: a 6..8 request must be curated
down to ≤5 candidates before it can be proposed as one candidate set (open
question in «What's new in 0.6»).
`buildAgentContext(scene, input)` → `AgentContext`, `recordContext(board, context)` (v0.4:
validated append of an `agent_context` to `board.agent_contexts`; pure — validates the context and
the resulting board; malformed → `invalid_input`, a space not on the board → `dangling_reference`,
a duplicate `context_id` → `duplicate_id`; used by `_context_build`),
`recordResult(board, input)` (requires
session state `running` or `completed`, otherwise `invalid_session_state`; **v0.6**:
stamps the additive `recorded_at` ISO date-time on the recorded result),
`decideResult(board, input)` (validates outcome/actor **before** the state check).

**Agent Inbox (v0.6)** — `listInbox(scenesDir, input?, nowMs?)` (pure query over
the scene files and the board document; no writes): aggregates the board-wide
decision queue — pending proposals from every scene, `awaiting_input` sessions
with their open question and `returned` results not yet decided — as
`{ items: [{ kind, space_id?, session_id?, id, preview, origin, queued_at,
queued_age_ms }], totals: { proposals, questions, results, total }, truncated? }`,
oldest-first with null ages last; `input.space_id` filters (proposals by space,
sessions/results by originating space), `input.limit` (integer 1..500, default
100) truncates after aggregation and `truncated` reports dropped items; `totals`
count the full queue per kind. Queue age comes from the stored timestamp
(proposal `created_at` / question `asked_at` / result `recorded_at`); results
predating the additive `recorded_at` field report `queued_age_ms: null`. An
invalid limit throws `invalid_input` before any read; a missing board is
`board_not_found`. Constants: `INBOX_LIMIT_MIN` (1), `INBOX_LIMIT_MAX` (500),
`INBOX_LIMIT_DEFAULT` (100). Types: `InboxItem`, `InboxItemKind`,
`InboxListInput`, `InboxListResult`, `InboxTotals`.

**Control surface (v0.6)** — `boardPulse(scenesDir, input?)` (pure query over
the board document and the scene files; no writes): renders the board's live
control-surface state — one row per space on the board separating the **draft**
(revisable: pending proposals, active sessions `requested`/`running`/
`awaiting_input` with their state, steering queue depth, the open question
while `awaiting_input` and variant-request presence, and `returned` results) from
the **applied** effect (decided proposals, terminal sessions, decided results) —
as `{ spaces: [{ space_id, draft: { pending_proposals, active_sessions:
[{ session_id, state, steer_queue_depth, open_question?, has_variant_request }],
returned_results }, applied: { decided_proposals, terminal_sessions,
decided_results } }], totals: { spaces, pending_proposals, open_questions,
returned_results, pending_decisions, active_sessions } }`. The board-level
pending totals compose on top of the `listInbox` aggregation (never
re-implemented, so the pulse and `_inbox_list` can never diverge); scene files
are the proposal source (a space the board does not list feeds the totals but
has no row). `input.space_id` narrows rows and totals (the `_inbox_list` filter
semantics). A board space without a scene file renders zero counts; a corrupt
scene file surfaces as its typed error. A missing board is `board_not_found`.
Types: `BoardPulse`, `BoardPulseInput`, `SpacePulse`, `PulseSession`.

**Command log (v0.8)** — `recordCommand(scenesDir, input)` (appends one
 typed command `{ command_id, kind, space_id?, actor, payload, recorded_at }`
 to the append-only log under the log's lock; validates kind grammar
 (`COMMAND_KIND_PATTERN`), non-empty `actor`, plain-object `payload`,
 optional `space_id` grammar and optional unique `command_id`
 (`duplicate_command_id` on a repeat) **before** any filesystem access;
 generates `clog:<uuid>` when no id is given; deep-copies the payload; a
 missing log file is created as an empty envelope, a corrupt one surfaces its
 typed error), `listCommands(scenesDir, input?)` (read-only replay-as-read:
 filters by exact `kind` and `space_id`, returns an oldest-first page of at
 most `limit` entries — integer 1..500, default 100, invalid → `invalid_input`
 before any read — plus the full filtered `total` and `truncated` when the
 page dropped entries; a missing log reads as an empty list, never an error,
 and never creates the file; rendering only — never re-applies commands),
 `getCommand(scenesDir, commandId)` (read-only audit lookup — the v0.9 T3
 crystallization evidence check: the entry when the id is in the log,
 `undefined` when the log is missing or the id is absent, never an error for
 those two; a corrupt log surfaces its typed error; blank id → `invalid_input`
 before any read).
 `compactCommandLog(scenesDir, { keep? })` (v0.9 T4 REM compaction — the
 anchor-preserving bounded retention: keep the last `keep` entries (integer
 1..500, default 100) PLUS every provenance anchor — crystallization
 `evidence[].command_id` and command-sourced `provenance_trace.source_id`
 (`clog:` exact entry / `cmd:` kind — EVERY entry of that kind) survive
 regardless of age/position; returns
 `{ keep, removed, preserved_anchors, total_before, total_after }`; a missing
 log reads as zeros and never creates the file; a no-op never rewrites the log;
 a scene file that fails to read or validate ABORTS the compaction with its
 typed error — never proceed while an anchor source is unreadable).
 Constants: `COMMAND_LOG_FILE` (`"command-log.json"`),
 `COMMAND_KIND_PATTERN` (`^cmd:[a-z0-9][a-z0-9-]{0,63}$`),
 `COMMAND_LOG_LIMIT_MIN` (1), `COMMAND_LOG_LIMIT_MAX` (500),
 `COMMAND_LOG_LIMIT_DEFAULT` (100), `COMMAND_LOG_COMPACT_KEEP_MIN` (1),
 `COMMAND_LOG_COMPACT_KEEP_MAX` (500), `COMMAND_LOG_COMPACT_KEEP_DEFAULT` (100,
 v0.9 T4); `commandLogFilePath(scenesDir)`. Types:
 `CommandLog`, `CommandLogEntry`, `RecordCommandInput`, `CommandLogListInput`,
 `CommandLogListResult`, `CompactCommandLogInput`, `CompactCommandLogResult`.

**Typed errors** — `FathomError` (base, carries `code`), `FathomValidationError` (schema
violation), `FathomIntegrityError` (dangling reference, cycle, invalid patch),
`FathomKeyError` (key grammar/allocation/uniqueness/immutability),
`FathomProposalError` (proposal lifecycle), `FathomStoreError` (missing scene/board,
invalid JSON, lock problems, write failure).

**Constants** — `SEMANTIC_CATEGORIES` (the seven categories), `VISUAL_SHAPES`
(`rectangle`, `ellipse`, `diamond`, `text`, `sticky`, `frame`, `image`, `group`),
`CHANGE_KINDS` (`create`, `modify`, `connect`, `split`, `merge`, `integrate`, `discard`,
`derive_space`, `discard_branch`, `relate`, `unrelate`, `ui_surface_add`,
`ui_surface_replace`, `ui_surface_discard`, `ui_style_set`), `UI_SURFACE_ID_PATTERN`
(`^uis:<slug>`, 0.7.0), `UI_BOX_ID_PATTERN` (`^uib:<slug>`, 0.7.0), `BATCH_ID_PATTERN`
(`^btc:[a-z0-9][a-z0-9-]{0,63}$`), `COMMAND_KIND_PATTERN`
(`^cmd:[a-z0-9][a-z0-9-]{0,63}$`, v0.8), `SPACE_KINDS` (`primary`, `exploration`),
`SPACE_STATUSES` (`open`, `closed`, `discarded`, `incorporated`), `BRANCH_STATUSES`
(`active`, `archived`, `discarded`), `BRANCH_VERDICTS` (`kept`, `discarded`, `promoted`),
`ADAPTER_KINDS` (`mcp`, `acp`, `a2a`, `http`, `cli`, `sdk`), `SESSION_STATES`
(`requested`, `running`, `awaiting_input`, `completed`, `failed`, `cancelled`),
`RESULT_KINDS` (`code`, `files`, `document`, `decision`, `report`), `RESULT_STATES`
(`returned`, `accepted`, `changes_requested`, `discarded`), `RELATION_TYPE_PATTERN`
(`^rel:[a-z0-9][a-z0-9-]{0,63}$`, v0.8 T2), `RELATION_ID_PATTERN` (`^relrec:<slug>`,
v0.8 T2), `DELEGATION_LINK_ID_PATTERN` (`^dlg:<slug>`, v0.8 T3),
`HANDOFF_ID_PATTERN` (`^hnd:<slug>`, v0.8 T3), `DELEGATION_ENDPOINT_PATTERN`
(`adp:<slug>` | `ses:<slug>`, v0.8 T3), `ADAPTER_ID_PATTERN` (`^adp:<slug>`,
single source), `EVENT_ID_PATTERN` (`^evt:<slug>`, v0.8 T4), `EVENT_KIND_PATTERN`
(`^evk:<slug>`, v0.8 T4), `EVENT_SEVERITIES` (`low|medium|high`, v0.8 T4),
`EVENT_STATES` (`open|batched|expired|actioned`, v0.8 T4), `HANDOFF_STATES`
(`pending|accepted|rejected`, v0.8 T3), `EVENT_TTL_BATCHED_MS` (24 h, v0.8 T4),
`EVENT_SUMMARY_MAX` (500 code points, v0.8 T4), `EVENT_BATCH_SUMMARY_MAX` (5,
v0.8 T4), `PRIORITY_CLASSES` (`realtime|soft|deferred`, v0.9 T2),
`PRIORITY_DEFAULT` (`soft`, v0.9 T2), `PRIORITY_DUE_MS` (the per-class
age-based budget — realtime 15 min / soft 24 h / deferred 7 d, v0.9 T2),
`ROUTINE_STATES` (`draft|active`, v0.9 T4), `ROUTINE_ID_PATTERN`
(`^rtn:<slug>`, v0.9 T4), `ROUTINE_PATTERN_KEY_PATTERN`
(`^pat:<segment>[:<segment>]*`, v0.9 T4), `ROUTINE_PROMOTION_THRESHOLD` (2 —
the MAGMA two-success rule, v0.9 T4), `CRYSTALLIZATION_STATES` (`draft|crystal`,
v0.9 T3), `SESSION_ID_PATTERN` (`^ses:<slug>`, v0.9 T1), `PROPOSAL_ID_PATTERN`
(`^prp:<slug>`, v0.9 T1), `PROVENANCE_SOURCE_KINDS` (`session|proposal|command|manual`,
v0.9 T1), `COMMAND_TRACE_SOURCE_PATTERN` (derived from `COMMAND_KIND_PATTERN`, v0.9 T1),
`PROVENANCE_TRACE_LIMIT_MIN` (1) / `PROVENANCE_TRACE_LIMIT_MAX` (500) /
`PROVENANCE_TRACE_LIMIT_DEFAULT` (100, v0.9 T1), `COMMAND_LOG_COMPACT_KEEP_MIN` (1) /
`COMMAND_LOG_COMPACT_KEEP_MAX` (500) / `COMMAND_LOG_COMPACT_KEEP_DEFAULT` (100, v0.9 T4).

**Types** — `Scene`, `LegacyScene010`, `LegacyScene020`, `LegacyScene030`, `LegacyScene040`, `LegacyScene050`, `LegacySemanticLayer`,
`Relation`, `CrystallizationState`, `CrystallizationEvidenceEntry`, `CrystallizationRecord`, `Board`, `Space`, `SpaceKind`,
`SpaceStatus`, `DerivationLink`, `Branch`, `BranchStatus`, `BranchVerdict`,
`SpaceVersion`, `HarnessAdapter`, `AdapterKind`, `WorkSession`, `SessionState`,
`SessionQuestion`, `SessionAnswer`, `WorkResult`, `ResultKind`, `ResultState`,
`AgentContext`, `ContextIncludedElement`, `ContextRelation`, `ContextRef`,
`ContextComment`, `HumanDecision`, `SemanticLayer`, `SemanticElement`, `SemanticCategory`,
`SemanticElementBase`, `NodeElement`, `EdgeElement`, `ContainerElement`, `DocumentElement`,
`MediaElement`, `CommentElement`, `AgentActionElement`, `AgentActionVariant`,
`VisualLayer`, `VisualElement`, `VisualShape`, `VisualInput`, `Provenance`,
`ProvenanceKind`, `ProvenanceTrace`, `ProvenanceSourceKind`, `AddElementInput`, `ElementPatch`, `KeyRegistry`, `AliasEntry`,
`DecisionRecord`, `ProposalState`, `ProposalOutcome`, `ChangeKind`, `ProposalPayload`,
`ProposalPayloadCreate`, `ProposalPayloadModify`, `ProposalPayloadConnect`,
`ProposalPayloadDiscard`, `ProposalPayloadIntegrate`, `ProposalPayloadDeriveSpace`,
`ProposalPayloadDiscardBranch`, `ProposalPayloadRelate`, `ProposalPayloadUnrelate`,
`AddRelationInput`, `ListRelationsFilter`, `KeyResolution`, `ProposeActionInput`,
`DecideProposalInput`, `ProposalFromCommentInput`, `SceneValidationError`,
`SceneValidationResult`, `BoardValidationResult`, `DeriveSpaceInput`, `CreatePrimarySpaceInput`, `AddBranchInput`,
`SetBranchVerdictInput`, `RecordBatchVersionInput`, `ConsolidateInput`,
`ConsolidateResult`, `AddAdapterInput`, `OpenSessionInput`, `OpenSessionResult`,
`QuestionSessionInput`, `AnswerSessionQuestionInput`, `SteerSessionInput`,
`SessionSteerEntry`, `SessionVariantRequest`, `BuildAgentContextInput`,
`AgentContextDerivation`, `RecordResultInput`, `DecideResultInput`, `InboxItem`,
`InboxItemKind`, `InboxListInput`, `InboxListResult`, `InboxTotals`, `BoardPulse`,
`BoardPulseInput`, `SpacePulse`, `PulseSession`, `CommandLog`, `CommandLogEntry`,
`RecordCommandInput`, `CommandLogListInput`, `CommandLogListResult`,
`CompactCommandLogInput`, `CompactCommandLogResult`,
`DelegationLink`, `Handoff`, `HandoffState`, `AddDelegationLinkInput`,
`ProposeHandoffInput`, `DecideHandoffInput`, `OrgChart`, `OrgChartMember`,
`OrgChartTotals`, `BoardEvent`, `BoardEventState`, `EventSeverity`,
`PublishEventInput`, `ActionEventInput`, `PulseEvents`, `PriorityClass`,
`ProposalPriorityEntry`, `SetPriorityInput`, `SchedulingInput`,
`SchedulingProposalInput`, `SchedulingClassState`, `SchedulingState`,
`SceneHistory`, `SceneHistoryEntry`, `SceneHistoryCommandLink`, `SceneHistoryInput`,
`Routine`, `RoutineState`, `ObserveRoutineSuccessInput`, `RoutineObservation`,
`SetRoutineStateInput`, `ListRoutinesInput`.

## Scene contract v0.7

A scene is `{ scene_id, schema_version, space_id, visual_layer, semantic_layer }`:

- **`space_id`** is `page:<slug>` (primary canvas) or `xspace:<slug>` (exploration
  space).
- **Visual layer** (`visual_layer.elements`): a map `element_id → { shape, x, y, w, h,
  style?, z? }` with shapes from `VISUAL_SHAPES`, plus the **0.7.0 additive optional
  `ui_boxes`** map `ui_box_id → object` (see «UI skeleton surfaces» below). The visual
  layer defines no meaning.
- **Semantic layer**: exactly the seven collections `nodes`, `edges`, `containers`,
  `documents`, `media`, `agent_actions`, `comments` (arrays), the key registry, — since
  **v0.8 T2** — the **`relations`** collection (arrays) and — since **0.7.0** — the
  **`ui_surfaces`** collection (arrays of surface records; NOT an eighth semantic
  category). Every semantic element carries
  `id` (`el:<slug>`), `category`, `semantic_type`,
  `title`, `provenance` (`kind: human|agent` + origin), and a `key` (required on
  `nodes`, optional elsewhere). Category-specific fields derive from the ontology:
  edges `source`/`target`, containers `contains`, comments `anchor`, and the proposal
  and decision fields on agent actions. v0.3 widens `agent_action` with optional
  `batch_id`, `variants` and `source_comment_id`, and the decision record with optional
  `selected_variant` (all optional: every v0.2 scene stays valid). v0.8 T2 adds the
  `relations` collection of typed relation records (see **Typed relations** above) —
  additive: every earlier scene stays valid after the upgrade lift. v0.9 T3 adds the
  additive optional `crystallization` record on relation records (see
  **Crystallization with evidence** above) — absence IS the uncrystallized draft
  state; every earlier scene stays valid. 0.7.0 (ADR 0016) adds the governed
  `ui_surfaces` collection (see **UI skeleton surfaces** below) and the opaque optional
  `visual_layer.ui_boxes` style carrier; every earlier scene stays readable through the
  upgrade lift.
- Referential integrity (enforced by `assertSceneIntegrity`): every **visual_layer** element
  must reference an existing semantic element; edge `source`/`target` and comment `anchor`
  exist; relation `source`/`target` reference **living** elements (v0.8 T2 — a retired
  endpoint is `dangling_reference`); `contains` and `derives_from` are acyclic; element ids
  are unique; living keys are
  unique. `derives_from` may point at a retired (tombstoned) element or at a qualified
  cross-space reference `<space_id>/<KEY>`. **0.7.0**: UI surface integrity — unique
  `surface_id` per scene (`duplicate_id`), unique `box_id` across the scene (two
  surfaces sharing a `box_id` is `duplicate_id`, before the tree checks), exactly one
  root per surface (`ui_root_violation`), every `parent`
  resolving to a box of the SAME surface (`ui_unknown_parent`), an acyclic parent chain
  (`ui_parent_cycle`, self-parent included), and every `visual_layer.ui_boxes` key
  resolving to a box of some surface (`dangling_reference`).

### schema_version

`SCHEMA_VERSION` is `"0.7.0"`. The schema enforces it as a constant: `validateScene`
rejects any other or unknown version at `/schema_version`. **v0.8 T2 bumped the scene
contract** (0.3.0 → 0.4.0: the additive `semantic_layer.relations` collection),
**v0.9 T1 bumped it to 0.5.0** (the additive optional `provenance_trace` production
anchor), **v0.9 T3 bumped it to 0.6.0** (the additive optional `crystallization`
record on typed relations) and **ADR 0016 / odd/tasks/fathom-ui-skeleton.md S5 bumps it
to 0.7.0** (the governed `semantic_layer.ui_surfaces` collection and the additive
optional opaque `visual_layer.ui_boxes` map); the board contract stays `0.3.0`.

**Retro-compatible reading**: `upgradeScene(scene)` lifts a stored `0.1.0`–`0.6.0`
scene to `0.7.0` (the pre-0.4.0 lifts add `relations: []`; every pre-0.7.0 lift adds
`semantic_layer.ui_surfaces: []` and **never touches `visual_layer`** — no `ui_boxes`
fabricated; the 0.4.0 → 0.5.0, 0.5.0 → 0.6.0 and 0.6.0 → 0.7.0 lifts do **not**
backfill provenance traces, crystallization records or style — absence is the honest
anchor / the uncrystallized draft state / skeleton-only), validated against the v0.7
schema, which keeps every earlier rule; a `0.7.0` scene passes through; anything else
throws `unsupported_schema_version`. The store (`getScene`/`updateScene`) accepts and
upgrades stored legacy scenes on read, and **writes always store 0.7.0**. A stored
`0.1.0`–`0.6.0` scene remains readable forever.

### UI skeleton surfaces (0.7.0, ADR 0016)

**Skeleton = boxes and hierarchy, target-agnostic, no breakpoints.** A `ui_surface`
record is `{ surface_id, title, boxes, provenance, provenance_trace?, created_at,
updated_at? }` (`additionalProperties: false`); `boxes` is a non-empty array of
`{ box_id, parent, role, label? }` (`additionalProperties: false`). `surface_id` is
`uis:<slug>` (unique in the scene), `box_id` is `uib:<slug>` (unique across the
scene — two surfaces sharing a `box_id` is `duplicate_id`), `role` is a non-empty
free string and `label` is an optional non-empty
string. **The root is the single box with `parent: null`** — there is no `root` field;
every other `parent` resolves to a box of the same surface, and the chain is acyclic.
`box_id` and `parent` are immutable via patch: changing a parent means replacing the
surface. There is no partial box patch and no per-box operation kind.

**Style lives in the visual layer** (`visual_layer.ui_boxes`), orthogonal to the
skeleton and governed by the same opacity rule as `visual_element.style` (INV-14): the
schema declares a bare `{ "type": "object" }` per entry and the TypeScript mirror is
`Record<string, Record<string, unknown>>`; the core transports the value literally and
never interprets it. Keys are governed (`propertyNames: ^uib:...` in the schema,
existence checked in code → `dangling_reference`). **Absent or `{}` = skeleton-only;
present = styled.** The canonical write omits `ui_boxes` when there are no entries.
Whether the renderer draws skeleton-only or styled is a **view mode** and is not stored
data; switching views never alters the scene, while `ui_style_set` with `style: {}`
actually deletes the style. Replacing or discarding a surface prunes the style entries
of boxes that no longer exist anywhere in the scene (surviving boxes keep theirs).

**Edit path (ADR 0005): proposals only.** The four additive `change_kind` values are
scene-pure and apply on an accepted/modified `decideProposal` (pending never mutates
content; rejected leaves content untouched and records the decision):
`ui_surface_add` `{ surface }`; `ui_surface_replace` `{ surface_id, surface }`
(revalidates the whole tree; prunes orphan style); `ui_surface_discard` `{ surface_id }`
(removes the surface and its box styles); `ui_style_set` `{ surface_id, style }`
(replaces the set of style entries for that surface's boxes; `{}` clears to
skeleton-only; `ui_surface` records are never modified). The proposal `target` is the
`surface_id`; payload `surface_id`/tree rules use `target_mismatch`,
`duplicate_id`, `unknown_target`, `ui_root_violation`, `ui_unknown_parent`,
`ui_parent_cycle`, `invalid_payload`, `invalid_input`. Propose-time precedence:
payload shape → existence/target → tree checks → scene-wide `box_id` ownership
(`duplicate_id` when a payload box id is owned by another surface; replacing a
surface may reuse its own box ids). Applied surfaces receive
`provenance_trace` `{ source_kind: "proposal", source_id: "prp:..." }`; no new
`cmd:` command kind is recorded in iteration 1.

**Invariants INV-18…INV-23**:

- **INV-18** (two layers for the skeleton): `ui_surfaces` holds only meaning (boxes
  and hierarchy: `box_id`, `parent`, `role`, `label`); style/geometry live in
  `visual_layer.ui_boxes` (opaque) and never mix (extends INV-14).
- **INV-19** (strict parent or nothing): every surface has exactly one root
  (`parent: null`); every other box's `parent` resolves in the same surface; the
  parent chain is acyclic; a broken tree is neither proposed nor written
  (`ui_root_violation` / `ui_unknown_parent` / `ui_parent_cycle`).
- **INV-20** (surfaces are not elements): a surface or box consumes no short key
  (ADR 0010), is not in `SEMANTIC_CATEGORIES`, not in `visual_layer.elements` and not
  in category search.
- **INV-21** (proposal + human decision only): no surface or style write occurs outside
  `_scene_propose` → `_proposal_decide` with outcome accepted/modified; a pending
  proposal never mutates the scene (extends INV-07/INV-12, ADR 0005).
- **INV-22** (style is orthogonal and opaque): the skeleton validates and is written
  without any style; `visual_layer.ui_boxes` is literal transport (never interpreted)
  and every entry points to an existing box (`dangling_reference`; cascade prune on
  replace/discard); toggling skeleton ↔ styled leaves stored data untouched.
- **INV-23** (elevate on read, write the current version): a 0.1.0–0.6.0 scene lifts
  to 0.7.0 on read by adding `ui_surfaces: []` without inventing surfaces or styles;
  every write stores 0.7.0; the lift loses nothing (extends the versioning convention).

### Stable keys (ADR 0010)

- Grammar: `^[A-Z]{1,2}[0-9]{1,4}$`; seed prefixes `A` (activity/component/agent node),
  `H` (human intervention), `P` (process phase) — the prefix registry is extensible.
- Counters are monotonic per prefix and never reused; allocation is one past the maximum
  of (counter, living keys, tombstones, alias history).
- A key is assigned at creation and is **immutable while the element lives**; `key` is
  not patchable via `updateElement`.
- Deleting leaves a **tombstone** (retired key → element id, never reallocated) plus an
  append-only alias entry, so old instructions and sessions can still resolve it.
- A **duplicate request** (collision with a living element or a retired key) allocates a
  new key; `collision_id` names the origin so the caller records it in `derives_from`.
- Resolution (`resolveKey`) is case-insensitive (`normalizeKey` trims + uppercases) and
  deterministic: living element first, then tombstone, then alias history; ambiguity
  never guesses (throws `FathomKeyError`). `aliasesFor` returns the append-only history.
- Uniqueness scope in v0.3 is still **within the scene**; lineage-scope uniqueness across
  spaces is a follow-up (OQ-03, out of scope).

### Proposal lifecycle (ADR 0005)

Agent actions are proposals, never silent writes:

1. `proposeAction(scene, { change_kind, target, preview, origin, payload?, batch_id?,
   variants?, source_comment_id? })` records an `agent_actions` element in state
   `pending`. A pending proposal **never mutates scene content**. Payload shape depends
   on `change_kind` and is validated at propose time; `batch_id` is validated against
   `BATCH_ID_PATTERN` (`invalid_batch_id`).
2. Only a **human actor** decides: `decideProposal(scene, { proposal_id, outcome, actor,
   rationale?, patch?, selected_variant? })` moves the proposal to a terminal state —
   `accepted`, `modified` or `rejected` — with a recorded `DecisionRecord`. Rejections
   stay registered and leave the scene content unchanged; a decision that fails to apply
   leaves the proposal `pending` and the content byte-identical; re-deciding a terminal
   proposal throws `FathomProposalError`.
3. **Scene-level kinds** `create`, `modify`, `connect`, `discard`, `relate`,
   `unrelate` and the 0.7.0 UI skeleton kinds `ui_surface_add`,
   `ui_surface_replace`, `ui_surface_discard` and `ui_style_set` are applied
   scene-pure on accepted/modified decisions.
4. **Board-level kinds** (v0.2): `integrate`, `derive_space`, `discard_branch`. Their
   payloads are validated at propose time (`ProposalPayloadIntegrate`,
   `ProposalPayloadDeriveSpace`, `ProposalPayloadDiscardBranch`), but their application
   mutates board/space state, so `decideProposal` with outcome `accepted` or `modified`
   throws `FathomProposalError` with code `board_level_apply_required` instead of a silent
   no-op. Apply them through the board appliers after the human decision:
   - `integrate` → `consolidate(scenesDir, input)` (the applier performs the accepted
     decision, the copy and the recorded decision together);
   - `derive_space` → `deriveSpace(board, input)`;
   - `discard_branch` → `setBranchVerdict(board, input)` with a human actor.
5. `split` and `merge` stay **record-only**: proposing them works and they stay
   registered as `pending`, but deciding them `accepted` or `modified` throws
   `FathomProposalError` with code `unsupported_change_kind` (unchanged from v0.1).

### Proposal batches (ADR 0013)

- `batch_id?` on an `agent_action` groups proposals decided as one unit; grammar
  `^btc:[a-z0-9][a-z0-9-]{0,63}$` (`BATCH_ID_PATTERN`), validated at propose time
  (`invalid_batch_id`).
- `listBatch(scene, batch_id)` lists every action of the batch **across states**
  (pending, accepted, modified, rejected); an unknown batch yields an empty list.
- When a human decision terminalizes the **last pending action of a batch**, the board
  records a **version of the space carrying the `batch_id`**
  (`recordBatchVersion(board, { space_id, batch_id, actor, branch_id?, version_id? })`).
  Branch resolution: an explicit `branch_id` must exist and belong to the same space;
  otherwise the space's **first active branch** anchors the version; a space without any
  branch throws `missing_branch`. Invalid batch grammar throws `invalid_batch_id`; a
  duplicate `version_id` throws `duplicate_version_id`.
- **Version restore (backlog sweep T1 — INV-17 «restaurar escena, conservar la sesión»,
  BRD FR-19 Time Travel / FR-26 Version history)**: `restoreVersion(scenesDir, { version_id,
  actor, label? })` → `{ scene, version, command_id? }` — the human-actor applier behind the
  additive `_version_restore` tool (the `_routine_set` convention, never the proposal flow —
  ADR 0005 untouched). It writes the version's stored scene snapshot (the separate
  `<scenesDir>/version-snapshots.json` store — board.json stays small) into the space scene,
  creates a NEW immutable version record (`parent_version_id` = the restored version id,
  anchored to the space's active branch — created via `addBranch` when the space has none —
  with its own snapshot), records the **pre-restore current content as a recoverable backup
  version** (R4-002: `pre_restore_version`, labelled `Pre-restore snapshot of <versionId>`,
  with its own snapshot, so unversioned edits stay recoverable), records the lifecycle in the
  command log (`cmd:version-restored`, best-effort, the payload carries
  `pre_restore_version_id`) and NEVER touches sessions («conservar la sesión»: a restore never
  deletes sessions). **Write order (R1-001/R3-001/R4-001 — the live scene is NEVER overwritten
  before the snapshots and the board commit succeed):** validate everything first; persist the
  pre-restore backup snapshot; persist the restored version's own snapshot; commit BOTH version
  records in ONE `updateBoard`; ONLY THEN `saveScene` (the live scene write is LAST). A
  snapshot-persistence or board-commit failure leaves the live scene byte-identical (orphaned
  snapshots are harmless — never read by a version lookup); a scene-write failure after the
  board commit is reported with the board already committed. Validation BEFORE any filesystem
  access: blank `actor` → `invalid_input`; `version_id` outside `VERSION_ID_PATTERN` →
  `invalid_input`; then unknown version → `unknown_version`; a version recorded without a
  snapshot (the pre-change era) → `version_snapshot_unavailable` (a typed error — never a
  crash, never a silent no-op); a snapshot whose space does not match the version's — at the
  entry level OR the embedded `scene.space_id` (R1-002) → `invalid_version_snapshot` before any
  write. The snapshot store is `saveVersionSnapshot` / `getVersionSnapshot`
  (`versionSnapshotsFilePath` / `VERSION_SNAPSHOT_FILE`): the batch-close version recording path
  persists the snapshot for the version it records — the POST-DECISION scene threaded from the
  committed decision (R4-003: never a later scene re-read a concurrent restore could overwrite),
  and FULLY best-effort (R3-002: any snapshot failure — store-level or a domain malformation —
  is absorbed; the committed decision and its `version_id` never turn into an error); a missing
  store reads as no snapshots, a corrupt one surfaces `invalid_json` / `invalid_version_snapshot`.

### Candidate-set variants (ADR 0014)

- `variants?` on an `agent_action`: **2..5 entries** `{ variant_id, label, payload }` —
  alternative payloads for the same change. Structural/count failures throw
  `invalid_input`; entry failures (non-object entry, empty/duplicate `variant_id`, empty
  `label`, non-object `payload`) throw `invalid_variant`.
- An `accepted`/`modified` decision on a proposal with variants **requires
  `selected_variant`** (missing → `invalid_input`; unknown id → `invalid_variant`): the
  selected variant's payload is applied and **the remaining variants are discarded** with
  the decision (the applied payload replaces the candidate set on the action).
- `selected_variant` is **ignored on `rejected`** decisions and on proposals without
  variants; without variants the behavior is unchanged.
- **v0.4 MCP boundary split**: `_scene_propose` `variants` carry a real zod schema (array of
  objects `{ variant_id, label, payload }`), so a **structural** violation (non-array, non-object
  entry, missing `variant_id`/`label`, non-record `payload`) is rejected by the SDK input-validation
  layer as `-32602` `Input validation error` (the handler never runs). The **domain** then validates
  the rest with typed codes: count outside 2..5 → `invalid_input`, duplicate `variant_id` →
  `invalid_variant`, and per-`change_kind` payload shape → `invalid_payload` (missing/invalid key
  arrays or non-object payloads) or `invalid_input` (missing string fields), per the shape-error
  split.
- **v0.5 boundary split**: the entry `payload` is `z.unknown()` at the boundary — the
  boundary is **no stricter than the domain**: the payload shape is validated by the domain
  per `change_kind`, so a malformed payload is a typed domain error (`invalid_payload` /
  `invalid_input`), never an SDK `-32602` input-validation rejection.

### Comment → proposal (ADR 0014)

`proposalFromComment(scene, { comment_id, change_kind, payload?, batch_id?, preview?,
origin? })` appends a `pending` `agent_action`:

- `target` derives from the comment **anchor**: the anchored element's **key** when it has
  one, otherwise its **element id** (keyless anchor).
- The proposal carries `source_comment_id` = the comment id; `preview` defaults to a
  derived text and `origin` defaults to `comment:<comment_id>`.
- Unknown comment → `FathomProposalError` code `unknown_comment`; comment anchor that does
  not resolve → `FathomIntegrityError` `dangling_reference`.
- The decision is human as always: the proposal is `pending` and never mutates content.

## Renderer decoupling

The JSON scene contract (`core/schema/scene.schema.json`) is the **only coupling
point** between the semantic core and any canvas/renderer:

- A canvas/renderer **consumes the scene JSON** and owns **all visual state**,
  including the opaque `style` payload: `visual_element.style` is a bare
  `object` in the schema — no required subfields, no declared properties — so
  the core never interprets renderer state (the TypeScript mirror is
  `VisualElement.style: Record<string, unknown>`).
- The core **never imports or interprets renderer APIs** — no DOM, canvas,
  SVG or CSS identifiers or module imports anywhere under `core/src`.
- A renderer is **swappable** by consuming the same contract: any canvas that
  reads the scene JSON and writes `visual_layer` through `setVisual` can be
  replaced by another without touching the core (the AGENTS.md non-negotiable:
  "Canvas engine and agent engine stay decoupled — renderer swappable behind
  the JSON contract").

**Enforcement**: `core/test/contract/v013-decoupling.test.ts` parses every
`.ts` file under `core/src` with the TypeScript AST and fails on any
renderer/DOM identifier or import specifier (exact identifier and module
matching — prose and near-miss names like `windowStart` or `documentFile`
never trip it), and pins the schema's `style` field as an opaque object. This
turns the decoupling convention into an enforced, documented invariant.

## Board document (board.json)

`board.json` ties the per-space scene files together (one document per workspace):

```json
{
  "board_id": "board:main",
  "schema_version": "0.3.0",
  "spaces": [], "derivation_links": [], "branches": [], "versions": [],
  "harness_adapters": [], "work_sessions": [], "agent_contexts": [], "results": [],
  "delegation_links": [], "handoffs": [], "events": [], "proposal_priorities": [],
  "routines": []
}
```

(`delegation_links`, `handoffs`, `events`, `proposal_priorities` and `routines`
are **additive optional** fields — v0.8 T3/T4, v0.9 T2 and v0.9 T4, S3: stored
0.3.0 boards without them stay valid; readers treat a missing field as empty.)

- **`space`**: `space_id` (`page:<slug>` primary / `xspace:<slug>` exploration), `kind`
  (`primary|exploration`), `parent_space_id?` (required on explorations, forbidden on
  primaries), `title`, `status` (`open|closed|discarded|incorporated`), `key_scope?`.
- **`derivation_link`**: `derivation_id`, `from_space_id` (exploration child) →
  `to_space_id` (parent), `to_element_keys[]` (≥1), `label` (direction per the ontology).
- **`branch`**: `branch_id`, `space_id`, `base_version_id?`, `status`
  (`active|archived|discarded`), `label`, `alternative_of?`, `verdict?`
  (`kept|discarded|promoted`) with its recorded `decision`.
- **`version`**: `version_id`, `space_id`, `branch_id`, `parent_version_id?`, `author`,
  `timestamp`, `batch_id?` (v0.3, ADR 0013: batch-anchored versions) — immutable;
  restoring creates a new version.
- **`harness_adapter`**: `adapter_id` (`adp:<slug>`), `kind` (`mcp|acp|a2a|http|cli|sdk`),
  `endpoint`, `capabilities`, `owner`, `permissions`, `credential_ref?` — an indirect
  reference (`env:|keychain:|vault:|file:<name>`), **never the secret** (INV-08, enforced
  by `CREDENTIAL_REF_PATTERN`; the stored value is the trimmed validated reference).
- **`work_session`**: `session_id` (`ses:`), `harness_adapter_id` + `adapter_snapshot`,
  `originating_space_id`, `scope_keys[]`, `goal`, `state`
  (`requested|running|awaiting_input|completed|failed|cancelled`), `question?` (the open
  question of the ADR 0014 channel: `{ prompt, options?, asked_at }`), `answers[]`
  (append-only `{ prompt, answer, answered_at }` history), `steer_queue?` (**v0.6 T2
  additive**: append-only `{ instruction, queued_at }` mid-run steering history;
  sessions without the field start empty), `context_id`, timestamps.
- **`agent_context`**: `context_id` (`ctx:`), `space_id`, `scope_keys[]`, `included[]`,
  `excluded[]`, `redaction_policy`, `provenance`.
- **`result`**: `result_id` (`res:`), `session_id`, `kind` (`code|files|document|decision|
  report`), `summary`, `artifact_refs[]`, `state` (`returned|accepted|
  changes_requested|discarded`), `recorded_at?` (**v0.6 additive**: the ISO
  date-time `recordResult` stamps, read by the Agent Inbox for queue age;
  absent on stored results predating v0.6, which report a null queue age).
  A result never mutates the design (INV-06); acceptance is
  a human decision and design integration still goes through an accepted proposal.
- **`delegation_link`** (**v0.8 T3 additive**, agent org chart): `link_id`
  (`dlg:<slug>`), `from` → `to` — each an org chart endpoint (an adapter id
  `adp:<slug>` or a session id `ses:<slug>` that must exist on the board),
  `kind?` (human-readable label), `created_at`. Board **topology, not scene
  content**: drawn/removed through the human-actor `_delegation_add` /
  `_delegation_remove` tools, never the proposal flow. Endpoint existence is
  enforced by the org chart mutators (the board store holds no scene data and
  `assertBoardIntegrity` predates the field); the `removeAdapter` cascade keeps
  links from dangling.
- **`handoff`** (**v0.8 T3 additive**, agent org chart): `handoff_id`
  (`hnd:<slug>`), `from` → `to` (org chart endpoints), `scope`, `goal`,
  `state` (`pending|accepted|rejected`), `proposed_at`, `decided_at?`,
  `decision?` (the recorded human decision, INV-07). A handoff of work travels
  as a **proposal** (the board-level twin of the results discipline): `pending`
  is the draft side, only a human decision via `_handoff_decide` terminalizes
  it; the lifecycle is recorded in the command log
  (`cmd:handoff-proposed` / `-accepted` / `-rejected`). Decided handoffs are
  historical records whose endpoints may outlive them; pending handoffs and all
  delegation links always resolve (the `removeAdapter` cascade keeps the
  invariant). **v0.9 T2**: `priority?` (the declared speed class
  `realtime|soft|deferred`, default `soft` — `PRIORITY_DEFAULT`; only pending
  handoffs are scheduled and only they can be re-classed, via `_priority_set`
  / `setPriority`, recorded as `cmd:priority-set`).
- **`board_event`** (**v0.8 T4 additive**, tiered event channel): `event_id`
  (`evt:<slug>`, generated `evt:<uuid>`), `adapter_id` (the publishing harness
  adapter, `adp:<slug>` — must exist at publish time), `severity`
  (`low|medium|high` — decides the routing tier), `kind` (`evk:<slug>`, the
  `rel:<slug>` relation-type convention), `summary` (bounded: non-empty after
  trim, ≤500 code points, stored trimmed), `space_id?` (optional context; the
  inbox space filter narrows by it), `published_at`, `state`
  (`open|batched|expired|actioned`), `proposal_id?` (present only when
  `actioned` — the event→proposal reference, enforced by the schema's
  if/then). The tiered routing is decided at **birth by severity**: `high` →
  `open` (interrupts the `_inbox_list` queue until actioned, never
  auto-expires); `low`/`medium` → `batched` (batch into the `_board_pulse`
  events dimension and expire after the bounded 24 h lifetime — a state
  transition, cheap, no model calls; the lazy sweep runs inside every event
  mutation). An event that requires a change becomes a proposal through the
  existing `_scene_propose` discipline (`_event_action`: the pending proposal
  commits first, then the event records `actioned` + `proposal_id` — never a
  silent write); the lifecycle is recorded in the command log
  (`cmd:event-published` / `-actioned` / `-expired`). Events are historical
  records: like decided handoffs, their adapter reference may outlive the
  adapter (no cascade on `removeAdapter`). Adapter existence is enforced by
  the publish mutator, not by `assertBoardIntegrity`. **v0.9 T2**: `priority?`
  (the declared speed class `realtime|soft|deferred`, default `soft` —
  `PRIORITY_DEFAULT`; the class never changes the routing tier — severity
  gates the interruption; only `open`/`batched` events are scheduled and only
  they can be re-classed, via `_priority_set` / `setPriority`, recorded as
  `cmd:priority-set`).
- **`proposal_priority_entry`** (**v0.9 T2 additive**, scheduler): `proposal_id`
  (`prp:<slug>`), `priority` (`realtime|soft|deferred`), `set_at` — the
  board-side scheduling class of a PENDING proposal. The scene schema is
  frozen at 0.7.0 with `additionalProperties: false` and the `_scene_propose`
  input shape is frozen (S3), so the proposal record itself cannot carry the
  class; the registry keeps the scene untouched and the class joinable at read
  time. Re-setting replaces the entry (latest wins, keyed by `proposal_id`);
  the scheduler ignores entries that do not match a pending proposal (a
  decided proposal keeps its entry as history). Proposal existence and pending
  state are enforced in code (the `_priority_set` pre-check — the board store
  holds no scene data), not here.
- **`routine`** (**v0.9 T4 additive**, routines — the MAGMA pattern absorbed):
  `routine_id` (`rtn:<slug>`, generated `rtn:<uuid>`), `pattern_key`
  (`pat:<segment>[:<segment>]*` — the recurring proposal edit shape), `state`
  (`draft|active`), `success_count`, `created_at`, `promoted_at?` (stamped with
  the promotion and cleared with a demotion — the **domain** owns the lifecycle
  pairing; the schema keeps the record structural and does **not** condition the
  field with an if/then), `last_success_at?`. A routine is born
  `draft` when a recurring pattern is observed (the first successful application
  of the edit shape) and promotes to `active` after `ROUTINE_PROMOTION_THRESHOLD`
  (**2** — the MAGMA two-success rule) successful applications. The observation
  path is the existing proposal flow: an accepted/modified `_proposal_decide`
  decision observes the proposal's edit shape (`routinePatternKeyForProposal`)
  and increments the count (best-effort board side effect — the decision output
  shape is unchanged); the promotion is a state transition recorded in the
  command log (`cmd:routine-promoted`). The human-actor override `_routine_set`
  promotes/demotes manually (`cmd:routine-promoted` / `cmd:routine-demoted`); a
  demotion KEEPS the `success_count` (honest telemetry) and sticks — the
  automatic crossing rule never re-promotes a routine above the threshold. The
  read surface is `_routine_list` (and the board document). Routines are
  telemetry about the proposal→decision flow, never a bypass of it (S4: cheap
  state, no model calls, no new gates).

**Board integrity** (`assertBoardIntegrity`, shared by `saveBoard`/`getBoard`/
`updateBoard`; what JSON Schema cannot express):

- Unique ids within every collection (`duplicate_id`).
- **INV-08**: `credential_ref` (adapter and session snapshots) is always an indirect
  reference, never a secret value (`invalid_credential_ref`).
- **INV-09**: removing an adapter never orphans past sessions — each session keeps its
  `adapter_snapshot`; a session referencing a removed adapter without a snapshot is a
  dangling reference.
- **INV-10**: every exploration space has ≥1 `derivation_link` towards its parent; links
  only originate in exploration spaces and point at the declared parent
  (`missing_derivation_link`, `derivation_parent_mismatch`).
- **INV-11**: the parent chain is acyclic (`parent_cycle`).
- Branch/version/session/context/result references resolve (dangling `dangling_reference`);
  a branch `verdict` requires its recorded human decision (`missing_decision`, INV-07);
  version chains stay in the same space and acyclic (`version_cycle`).

## Spaces, branches, versions and consolidation (ADR 0009/0013)

- `deriveSpace(board, { from_space_id, space_id, title, element_keys, label })` creates
  the `xspace:<slug>` space entry and its derivation link to the parent (pure). It rejects
  invalid ids (the new space must be a free `xspace:<slug>`), a non-existent parent,
  self/cyclic parent chains and missing/invalid element keys. **`deriveSpace` does not
  resolve the parent element keys against the parent scene** — the board store holds no
  scene data, so resolving keys is the caller's job (the MCP surface `_space_derive` does
  it).
- `addBranch(board, { space_id, label, base_version_id?, alternative_of? })` creates an
  active branch or compared alternative (pure).
- `setBranchVerdict(board, { branch_id, verdict, actor, rationale? })` records a one-shot
  human verdict: `discarded` isolates the branch (status `discarded`), `promoted` archives
  it, `kept` leaves it active; the decision is recorded on the branch (INV-07/INV-12).
- `recordBatchVersion(board, { space_id, batch_id, actor, branch_id?, version_id? })`
  appends a batch-anchored version (pure; see «Proposal batches» above for branch
  resolution and error codes).
- `recordRestoredVersion(board, { space_id, parent_version_id, actor, branch_id?, label?,
  version_id? })` appends a NEW immutable restore version with `parent_version_id` = the
  restored id (pure; the recordBatchVersion guard set — `unknown_space` / `invalid_actor` /
  `dangling_reference` / `missing_branch` / `duplicate_version_id` — plus the
  `VERSION_ID_PATTERN` grammar check; the resulting board is validated).
- `restoreVersion(scenesDir, { version_id, actor, label? })` → `{ scene, version,
  pre_restore_version?, command_id? }` is the file-level human-actor applier behind
  `_version_restore` (backlog sweep T1, INV-17): it persists the pre-restore backup snapshot
  (R4-002), the restored version's snapshot, commits BOTH version records in ONE `updateBoard`
  and ONLY THEN writes the live scene (`saveScene` LAST — R1-001/R3-001/R4-001), plus
  `cmd:version-restored` (best-effort); sessions untouched (see «Proposal batches» above for
  the full contract, the write order and the failure semantics).
- `consolidate(scenesDir, { space_id, proposal_id, actor, outcome, rationale? })` applies
  an `integrate` proposal in the parent scene (the only path that copies design across
  spaces, INV-04/07/12):
  - `outcome: "accepted"` copies the chosen keyed elements of the source exploration
    (v0.2: `nodes`/`documents`/`media` with a key) into the parent scene. **Key/derives_from
    semantics**: when the origin key is free in the parent, the same key is copied; on a
    collision a fresh key is allocated and `derives_from` carries both the qualified
    origin `<source_space_id>/<KEY>` and the collision element id. The exploration space
    is marked `incorporated` (its active branches archived) and the human decision is
    recorded on the proposal.
  - `outcome: "rejected"` records only the decision: no design change, no board change,
    the child scene is untouched.
  - Everything is validated before any file is written (a pre-validation failure leaves
    all files byte-identical); writes are atomic per file under the scene/board locks
    (INV-13) — the parent scene is written first, then the board, and a failure between
    the two writes is reported, not hidden.

## Harness sessions, contexts and results (ADR 0011/0014)

- `addAdapter(board, input)` registers a harness adapter (pure): validates the kind enum,
  the `adp:<slug>` grammar and the INV-08 `credential_ref` gate (the **trimmed** validated
  reference is what gets stored). `removeAdapter(board, adapterId)` removes it; past
  sessions keep their `adapter_snapshot` (INV-09).
- `openSession(board, { adapter_id, originating_space_id, scope_keys, goal, scene?,
  derivation? })` opens a session in state `requested`: snapshots the adapter, validates
  the originating space and scope (shared `normalizeScopeKeys` normalization + key grammar
  gate), builds and attaches its agent context and records both on the board (pure; writes
  only the board, never a scene). **The returned session is an independent copy** — it
  never aliases the board's session object, so mutating either cannot corrupt the other.
  Without a scene it attaches a skeleton context (excluded token `scene_not_provided`
  added). A non-object/null `derivation` throws `invalid_derivation`.
- `transitionSession(board, sessionId, state)`: `requested → running → completed | failed
  | cancelled`, plus the ADR 0014 channel `running ⇄ awaiting_input`; terminal states are
  final (pure). `questionSession`/`answerSessionQuestion` are the canonical path for the
  channel; an illegal transition throws `invalid_session_transition`.
- **Question/answer channel (ADR 0014)**: `questionSession(board, { session_id, prompt,
  options? })` requires state `running` (otherwise `invalid_session_state`; unknown session
  → `unknown_session`), moves the session to `awaiting_input` and attaches
  `session.question = { prompt, options?, asked_at }`. `answerSessionQuestion(board, {
  session_id, answer })` requires `awaiting_input` with an open question (otherwise
  `invalid_session_state`), returns the session to `running`, appends
  `{ prompt, answer, answered_at }` to `session.answers[]` and clears `question`.
  **Ordering note**: the state check runs **before** the answer-string validation — a
  wrong-state session reports `invalid_session_state` even when the answer string is
  also invalid.
- `buildAgentContext(scene, { scope_keys, origin?, derivation? })` builds the bounded
  semantic agent context (pure, nothing written).
- `recordResult(board, input)` records what a session returned (state `returned`; never
  mutates the design, INV-06). **v0.3**: the session must be `running` or `completed` —
  a `requested`/`awaiting_input`/`failed`/`cancelled` session has executed nothing, so
  recording its result throws `invalid_session_state`. `decideResult(board, input)`
  records the human decision (`accepted | changes_requested | discarded`); acceptance
  records the decision only — design integration still goes through an accepted proposal
  (INV-06/INV-07). **v0.3**: `decideResult` validates outcome/actor **before** the state
  check, so an invalid outcome or actor is reported as such even on an already-decided
  result.

### Agent context: what travels and what does not

`buildAgentContext` guarantees the split of the ontology («Qué viaja y qué no»):

**VIAJA (included)** — semantic identity of each selected element (category, semantic
type, title, key), relations (edges touching the selection, with their relation type),
containers holding the selection, referenced Documents/Media (as immediate context
references), comments anchored to the selection (bodies travel scrubbed **and
capped** — `CONTEXT_COMMENT_BODY_MAX` code points with the `…[truncated]` marker,
see «Memory & storage growth»), and — for exploration spaces — the
parent lineage elements it derives from (`derivation_origin`).

**NO VIAJA (excluded tokens, recorded in `agent_context.excluded`)** — exactly:
`visual_layer`, `geometry`, `coordinates`, `styles`, `pixels`, `viewport`,
`unselected_elements`, `scene_history`, `credentials_and_secrets` (INV-08/INV-14).
Skeleton contexts built without a scene add `scene_not_provided`. Every context carries
`redaction_policy: REDACTION_POLICY_NO_SECRETS` (`"no_secrets_inv_08"`).

### Redaction policy `no_secrets_inv_08` (INV-08)

Every string copied into an agent context is scrubbed of secret-shaped material
**before** it travels. The exact pattern set (each match replaced with `[redacted]`):

- API-key style tokens: `sk-…` (`/(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/g`);
- GitHub personal access tokens: `ghp_…` (`/(?<![A-Za-z0-9])ghp_[A-Za-z0-9]{20,}/g`);
- AWS access key ids: `AKIA…` (`/AKIA[0-9A-Z]{16}/g`);
- PEM blocks: `-----BEGIN … -----` through their closing block or end of string.

Redaction applies to element **titles**, **comment bodies**, the titles of **referenced
elements and holding containers**, and the **provenance origin**. The lookbehind guards
keep ordinary words that merely contain a fragment (e.g. `task-management` containing
`sk-`) intact. Redaction is in addition to the excluded-token rule: secrets never travel
even when they hide inside an allowed field.

### Actor convention

Every human decision (proposal decisions, branch verdicts, result decisions,
consolidation outcomes) requires a **non-empty string `actor`**. **v0.1–v0.3 limitation**:
the runtime cannot verify whether the actor is a human or an agent (the MCP transport
carries no identity channel), so the decision record trusts the supplied actor string.
This is a documented constraint, not a new field or tool.

## Storage layout

Two kinds of document live in a scenes directory you choose (conventionally `./scenes`,
or the `FATHOM_SCENES_DIR` environment variable for the MCP server):

- **Scene files** (frozen naming): `<scenesDir>/<encodeURIComponent(spaceId)>.json` — use
  `sceneFilePath(scenesDir, spaceId)` to compute it.
- **Board document** (frozen naming): `<scenesDir>/board.json` — use `boardFilePath(
  scenesDir)` or `BOARD_FILE` to compute it.
- **Command log** (frozen naming, v0.8): `<scenesDir>/command-log.json` — use
  `commandLogFilePath(scenesDir)` or `COMMAND_LOG_FILE` to compute it. A
  **separate document from board.json** (the storage decision): the log grows
  monotonically and every board write takes the board lock, so embedding it in
  `board.json` would bloat every board write. It follows the same discipline
  (atomic write + mkdir lock + validate before write); a **missing** log file
  means "empty log", never an error (stored boards predate it), while a
  **corrupt** one surfaces its typed error (`invalid_json` /
  `invalid_command_log`) on both read and append.
- **Version snapshots** (frozen naming, backlog sweep T1): `<scenesDir>/version-snapshots.json`
  — use `versionSnapshotsFilePath(scenesDir)` or `VERSION_SNAPSHOT_FILE` to compute it. A
  **separate document from board.json** (the same storage decision as the command log: the
  scene content a version recorded would bloat every locked board write). It holds
  `{ schema_version, snapshots: [{ version_id, space_id, scene, captured_at }] }` — an
  entry carries either its `scene` copy or an additive `scene_ref { version_id }` (the
  dedup reference; refs resolve at read time), written
  and read through the same INV-13 discipline (`saveVersionSnapshot` / `getVersionSnapshot`,
  upsert by version_id, validate before writing). A **missing** store reads as no snapshots
  (`undefined`), never an error; a **corrupt** one surfaces `invalid_json` /
  `invalid_version_snapshot`. Versions recorded before the store existed carry no snapshot:
  restoring one fails `version_snapshot_unavailable`.
- Concurrency: a `mkdir`-based lock at `<file>.lock` serializes writers per document
  (scene files and the board share the discipline). A lock older than **30 s** is
  considered stale and reclaimed; acquisition gives up after a 10 s timeout with
  `FathomStoreError` (`lock_timeout`).
- **Fencing limitation (documented, not a hidden defect).** The lease lock
  (`core/src/lock.ts`) narrows the race windows of a userspace lock but cannot
  close them: the ownership check and the atomic write rename are two separate
  userspace steps, never one indivisible operation, so a lease stolen in between
  the check and the rename can still be overtaken by that write. The fencing
  token (`assertLockCurrent` before writing) reduces the window but does not
  eliminate it; the complete fix would be OS-level atomic fencing (a
  kernel-checked CAS/flock-guarded lock whose validity is verified at write
  time). This is the strongest userspace discipline available, and the
  adversarial stress suite (`core/test/contract/v020-lock-stress.test.ts`)
  proves it holds under adversarial concurrency (no lost updates, no corruption,
  no wedge). See «Residual TOCTOU windows in userspace locking» below for the
  full consolidation of the residual windows.
- Writes are **atomic**: write to a temp file in the same directory, then `rename`.
- **Validate before write**: `saveScene`, `getScene` and `updateScene` validate **schema
  and referential integrity** (`validateScene` stays schema-only; integrity comes from
  `assertSceneIntegrity`). A schema failure throws `FathomValidationError` (`invalid_scene`)
  and an integrity failure throws `FathomIntegrityError`/`FathomKeyError`
  (`dangling_reference`, `contains_cycle`, `derives_from_cycle`, `duplicate_id`,
  `duplicate_key`) — nothing is written in either case and a failed validation leaves the
  stored file byte-identical. The board store follows the same rules with
  `validateBoard` + `assertBoardIntegrity` (`invalid_board`, board integrity codes).
  Behavior note: the store rejects non-integral scenes, and `updateScene` cannot repair a
  non-integral stored scene — `getScene` inside the lock throws before any mutate runs.
- Reads upgrade: `getScene` lifts a stored `0.1.0`–`0.6.0` scene to `0.7.0` on
  read; writes always store `0.7.0`.

### Residual TOCTOU windows in userspace locking (documented residual risk)

The **fencing limitation** above is one instance of a general property: a
userspace filesystem lock is built from check-then-act pairs, and no pair is a
single atomic operation, so every check can be overtaken by a concurrent actor
before its act lands. This subsection consolidates the residual windows that
remain after all the mitigations — honest residual documentation, not a fix:

- **Fencing** (the bullet above): the ownership check (`assertLockCurrent`) and
  the atomic write rename are two userspace steps; a lease stolen in between
  can still be overtaken by that write. Mitigation: the fencing token aborts a
  superseded owner with `lock_lost`. Residual: narrowed, not closed.
- **Release**: the ownership check and the directory removal were once two
  steps (a stale owner could remove the NEW holder's lock). Narrowed (v0.20):
  the removal is gated through an atomic rename-to-trash with ownership
  re-verified INSIDE the moved directory. Residual: a steal between the initial
  check and the trash rename can briefly move the new holder's lock and move it
  back — the in-flight operation may abort with `lock_lost` (a liveness blip;
  the record is restored or left in the trash, never destroyed, so no lost
  write). Pinned by `core/test/contract/v020-lock-stress.test.ts`.
- **Renewal**: the ownership check and the owner-record write in `renewLockSync`
  are two steps; narrowed (v0.17) by a fencing re-check right before the write.
  Residual: a steal landing between the re-check and the write.
- **Compaction anchor scan vs. log rewrite** (A3, `core/src/command-log.ts`):
  the anchor scan and the log rewrite are not one global transaction — scene
  writes take the scene lock, compaction the log lock (the two-lock design).
  Mitigations: the scan runs UNDER the log lock (v0.10 T1 A3 — pinned with a
  deterministic interleaving in `core/test/contract/v010-atomicity.test.ts`),
  and v0.21 re-validates the removal set at rewrite time (a second scan restores
  any entry that gained a reference during the window). Residual: a writer
  committing a NEW anchor between the rewrite-time re-scan and the log write is
  inherent to the two-lock design.
- **Crash mid-write** (SIGKILL — no finally, no cleanup, no heartbeat): a dead
  holder leaves its lock remnant and its lease live until the 30 s window
  passes, so writers fail with the typed `lock_timeout` (a documented tradeoff:
  a live lease is never stolen). Mitigations: the atomic temp+rename write means
  the live scene is always the last committed valid version, never partial;
  per-document locks isolate the crash; the remnant is reclaimable once the
  lease expires (crash-mid-create temp remnants and fencing-sidecar recovery
  are pinned in `core/test/contract/v015-lease.test.ts`). Pinned end-to-end
  with a REAL SIGKILLed child process by
  `core/test/contract/v031-process-crash-recovery.test.ts`.

**Why userspace fs locks cannot close these cheaply.** Every window is a
check-then-act pair whose steps live in userspace: the filesystem offers no
kernel-checked compare-and-swap or write-time lock validation to fuse them, and
any userspace fusion (a second lock, a retry loop) only moves the check-then-act
pair elsewhere. The mitigations that exist narrow the windows and make every
residual outcome safe or typed: **fencing tokens** (a superseded owner aborts
with `lock_lost` instead of writing), **lease renewal** (a live operation is
never stolen mid-flight), **validate-before-write** (INV-13 — an invalid mutate
never lands) and **atomic rename** (a reader never sees a partial file, and a
dead writer never lands one). The complete fix would be **OS-level atomic
fencing** (a kernel-checked CAS/flock-guarded lock whose validity is verified at
write time), which would make the check-and-act pairs atomic; until then this is
the strongest userspace discipline available, and the suites above (`v015-lease`,
`v020-lock-stress`, `v010-atomicity`, `v031-process-crash-recovery`) prove it
holds under adversarial concurrency, injected faults and real process death — no
lost updates, no corruption, no wedge.

### Memory & storage growth

Honest growth characteristics of the persistent documents (no hidden retention):

- **Version snapshots** (`version-snapshots.json`): the store holds a **full scene
  snapshot per recorded version**, bounded by two conservative mechanisms: **dedup** —
  when a recorded version's scene is deep-equal to the space's last snapshot,
  `saveVersionSnapshot` stores an additive `scene_ref { version_id }` instead of a
  duplicate scene copy (refs resolve at read time; overwriting a referenced entry
  materializes its referrers — zero data loss); and **explicit compaction** —
  `compactVersionSnapshots` keeps the newest N per space plus protected entries
  (current-latest, recent pre-restore backups, chain heads, ref-targets) and removes
  the rest, reporting every removal. There is still **no automatic sweep on write**
  (snapshots are the recovery anchor of the restore flow — dropping one is never
  silent); a pruned version degrades through the typed `version_snapshot_unavailable`.
- **Command log** (`command-log.json`): **append-only and monotonic** — no
  update/delete API exists. **Growth bound (documented):** each `recordCommand`
  append reads, validates and rewrites the **whole** log
  (`core/src/command-log.ts:300-350`), so a single append costs **O(n)** for a
  log of n entries and a sequence of n appends costs **O(n²)** in total. The
  documented remedy is the **explicit** `_command_log_compact` (REM compaction,
  v0.9 T4, `compactCommandLog`): keep the last N entries plus every provenance
  anchor (crystallization evidence / command-sourced traces), which bounds the
  log length — and therefore the per-append cost — without dropping an anchor;
  never an automatic sweep on write. `core/bench` measures the per-append cost
  on a 600-entry log (`core/bench/README.md`).
- **Agent contexts** (`board.json` `agent_contexts[]`): **capped** — the board
  keeps at most `AGENT_CONTEXTS_MAX` (**200**) contexts, the most recent ones
  (`core/src/sessions.ts`), so board writes and `_board_get` never bloat
  unboundedly. A context referenced by a work session is **never** dropped (board
  integrity: a session's `context_id` must resolve), so a board with many
  sessions may hold slightly more than the cap. The just-recorded context is
  always the newest entry and always survives; the cap trims, it never rejects
  (no error path, no schema change).
- **Comment bodies in built contexts**: a comment body copied into an agent
  context is capped at `CONTEXT_COMMENT_BODY_MAX` (**2000** code points) and
  truncated with the explicit `…[truncated]` marker — one huge comment can never
  blow up a context. The full body stays in the scene file, untouched; the cap
  is internal to the context builder (no surface change).

### Recovery under failure

`restoreVersion` writes in a fixed order — validate everything first, persist the
pre-restore backup snapshot, persist the restored version's own snapshot, commit
BOTH version records in ONE `updateBoard`, and ONLY THEN write the live scene
(`saveScene` last). The live scene is never overwritten before the snapshots and
the board commit succeed, so every failure point leaves an identifiable, recoverable
state:

- **Snapshot-persistence failure** (before the board commit): the live scene and
  the board are byte-identical; a snapshot already written is an orphan (no board
  record) that is never read by a version lookup — harmless.
- **Board-commit failure**: same — the live scene is byte-identical and both
  snapshots are orphaned but harmless.
- **Scene-write failure** (after the board commit): the board already records the
  new version and the `pre_restore_version` backup, while the live scene still
  holds the pre-restore content.

Because the `pre_restore_version` backup carries its own snapshot, every state is
recoverable without information loss: restore the backup (or re-run the restore).
The fault-injection suite
(`core/test/contract/v024-restore-fault-injection.test.ts`) pins these semantics.

## MCP server

The package ships a stdio MCP server (`bin`: `fathom-mcp` → `dist/mcp/server.js`) built
on `@modelcontextprotocol/sdk` with zod input schemas. Run it after `pnpm build`:

```bash
cd core && pnpm build
FATHOM_SCENES_DIR=./scenes node dist/mcp/server.js   # or: fathom-mcp
```

`FATHOM_SCENES_DIR` defaults to `./scenes`; resolution order is explicit factory option →
`FATHOM_SCENES_DIR` → `./scenes`. stdout carries the MCP protocol exclusively;
diagnostics go to stderr. Domain failures never crash the server — they map to MCP tool
errors (see the error envelopes below).

**Board initialization**: no MCP tool creates the board. Initialize `board.json` through
the library (`createBoard()` + `saveBoard(scenesDir, board)`); until then, `fathom://board`
reads and `_board_get` return a `board_not_found` error (never a crash), and
`resources/list` still advertises `fathom://board`.

**Boundary validation**: `space_id` is checked against `SPACE_ID_PATTERN`
(`page:<slug>` / `xspace:<slug>`) before any filesystem access — a bad id returns
`invalid_input`, never `scene_not_found`. `_scene_propose` `payload` and `_proposal_decide`
`patch` are validated against real zod schemas mirroring the contract types at the server
boundary (including the v0.2 board-level payload variants): a malformed payload/patch
returns `invalid_payload`, leaves the scene unchanged and any proposal `pending`.
`_proposal_decide` requires a non-empty `actor` string (`invalid_input` otherwise); the
runtime cannot verify human vs agent identity (documented limitation). `resources/list`
skips undecodable, non-`.json` or non-`page:`/`xspace:` filenames instead of failing the
listing. `_scene_propose` and `_comment_propose` recover exactly one new `pending`
proposal or error (`internal`) instead of guessing. The v0.8 tools follow the
same conventions: `_command_log` and `_relation_list` validate the `space_id`
grammar at the boundary **before any read**; for `_command_log` the `kind`
grammar and the `limit` bounds are validated by the domain (`listCommands`)
**before any filesystem access** (the tool reads the log itself); for
`_relation_list` the scene is read first (`getScene`) and the `rel_type`
grammar is validated by the domain (`listRelations`) **before any filtering** —
the read precedes the grammar check (the documented v0.8 ordering,
`odd/tasks/fathom-core-v0.8.md` L6); `_event_action` validates `space_id` and the
payload against `change_kind` before any filesystem access and pre-checks the
event state before the scene write (`unknown_event` / `already_actioned` /
`invalid_event_state` — a proposal never dangles without its event reference);
the org chart tools delegate to the domain mutators with the precedence
documented in their tool rows (`_handoff_decide` validates outcome/actor
before the lookup — the `decideResult` precedence). The v0.9 tools follow the
same conventions: `_scene_history` validates the `space_id` grammar and the
`limit`/`element_id` bounds (`assertSceneHistoryInput`) **before any read**;
`_priority_set`, `_routine_set` and `_command_log_compact` validate the non-empty
`actor` at the boundary **before any read**; `_relation_crystallize` validates the
actor and the `space_id` grammar before the scene read, with the documented
precedence in its tool row (one-way `already_crystallized`, whole-log
`unknown_command_id` evidence check).

### Resources

- **`fathom://scene/{space_id}`** (`mimeType: application/json`) — reads the scene JSON
  (a stored 0.1.0–0.6.0 scene is upgraded on read to 0.7.0). Resource read failures surface as MCP
  `InvalidParams` errors carrying the FathomError code in `<code>: <message>` form.
- **`fathom://board`** (`mimeType: application/json`) — the board document (`board.json`).
  Always listed (static resource). If `board.json` is missing, the read returns a
  `board_not_found` MCP error (`InvalidParams`, `<code>: <message>` form) and the server
  keeps serving. No MCP tool creates the board — initialize with `createBoard`/`saveBoard`.

### Tools and exact input properties (frozen, 41 tools)

The 40 tools of v0.8 / v0.9 / v0.10 (a historical stage count at v0.10) keep
their exact frozen shape; the **backlog sweep T1** tool `_version_restore` is
additive (S3: the frozen surface is untouched) and completes the current frozen
**41-tool** surface.

| Tool | Input properties | Result |
| --- | --- | --- |
| `_scene_get` | `space_id` | The scene JSON (validated against the contract). |
| `_scene_validate` | `scene` | `{ valid, errors: [{ path, message }] }`; invalid scenes never throw (validates against the frozen 0.7.0 schema, including `ui_surfaces` and `visual_layer.ui_boxes`). |
| `_scene_propose` | `space_id`, `change_kind`, `target`, `preview`, `origin`, `payload?`, `batch_id?`, `variants?`, `source_comment_id?` | `{ proposal_id, state: "pending", change_kind, target }`; never mutates scene content. `batch_id` groups proposals decided as one unit (ADR 0013); `variants` carries a candidate set of 2..5 `{ variant_id, label, payload }` (ADR 0014 — an accepted/modified decision must then carry `selected_variant`); `source_comment_id` records the comment the proposal originates from. The 0.7.0 UI skeleton kinds `ui_surface_add`/`ui_surface_replace`/`ui_surface_discard`/`ui_style_set` are accepted with the same exact input properties (the `change_kind` enum widens only). |
| `_proposal_decide` | `space_id`, `proposal_id`, `outcome` (`accepted` \| `modified` \| `rejected`), `actor`, `rationale?`, `patch?`, `selected_variant?` | `{ proposal_id, state, decision }` — the recorded decision record, plus `version_id?` when the decision closed a batch (see below) and `command_id?` when an accepted/modified `relate`/`unrelate` decision recorded a relation command (v0.8 T2). `selected_variant` is required on accepted/modified decisions carrying variants and ignored otherwise. **v0.9 T4**: an accepted/modified decision also observes the proposal's edit shape in the board-side routine ledger (best-effort board side effect — the output shape is unchanged; a promotion is recorded as `cmd:routine-promoted`; the routine state is read via `_routine_list`/`_board_get`). |
| `_comment_propose` | `space_id`, `comment_id`, `change_kind`, `payload?` | `{ proposal_id, state: "pending", source_comment_id }` — a pending proposal from a scene comment (ADR 0014): the target derives from the comment anchor (its key, or its id when keyless); unknown comment → `unknown_comment`; the decision stays human. |
| `_key_resolve` | `space_id`, `key` | `{ key, found, element_id?, retired?, reason?, aliases, element }` — resolution plus append-only alias history and the element. |
| `_scene_search` | `space_id`, `query?`, `key?`, `category?`, `limit?` | `{ matches: [{ id, key?, category, semantic_type, title }], truncated? }` — directed read: the semantic elements matching **all** provided criteria (`query`: case-insensitive substring of title or semantic_type; `key`: case-insensitive resolution, aliases and tombstones included; `category`: one of the seven). v0.3: `limit` (integer **1..500**) truncates the matches **after filtering** and the result reports `truncated: true` when matches were dropped; invalid limits error `invalid_input`. Never visual data, never mutates. |
| `_batch_list` | `space_id`, `batch_id` | `{ batch_id, actions: [{ id, change_kind, state, target, preview, origin, batch_id }] }` — read-only listing of one proposal batch across states (ADR 0013); summaries never expose payloads; invalid grammar → `invalid_batch_id`. **v0.4**: each action summary carries the action's **own** stored `batch_id` (never the request echo). |
| `_inbox_list` | `space_id?`, `limit?` | `{ items: [{ kind, space_id?, session_id?, id, preview, origin, queued_at, queued_age_ms }], totals: { proposals, questions, results, events, total }, truncated? }` — the **v0.6 Agent Inbox**: the board-wide decision queue (pending proposals from every scene, `awaiting_input` sessions with their open question, `returned` results not yet decided, and — **v0.8 T4 additive** — open high-severity board events from the tiered event channel), oldest-first, queue age from the stored timestamps (result `recorded_at` is additive; null age when absent). The `event` item kind: `id` = `event_id`, `preview` = the event summary, `origin` = the publishing adapter, age from `published_at`; the space filter narrows events by their optional `space_id` (an event without one is excluded under a filter); `totals.events` is the additive key and `total` counts the four kinds. `limit` integer **1..500** (default **100**), invalid → `invalid_input`; totals count the full queue. Read-only; never mutates. |
| `_board_get` | — | The board document JSON (`board_not_found` when `board.json` is missing). |
| `_board_pulse` | `space_id?` | `{ spaces: [{ space_id, draft: { pending_proposals, active_sessions: [{ session_id, state, steer_queue_depth, open_question?, has_variant_request }], returned_results }, applied: { decided_proposals, terminal_sessions, decided_results } }], totals: { spaces, pending_proposals, open_questions, returned_results, pending_decisions, active_sessions, open_events }, org_chart: { members: [{ member_id, member_kind, active_sessions?, state?, delegation_links_in, delegation_links_out, pending_handoffs_in, pending_handoffs_out, decided_handoffs_in, decided_handoffs_out }], totals: { members, adapters, sessions, delegation_links, pending_handoffs, decided_handoffs } }, events: { open_high, batched_low, batched_medium, expired, actioned, total, batched_summaries } }` — the **v0.6 control surface**: the board's live state separating the **draft** (revisable: pending proposals, active sessions `requested`/`running`/`awaiting_input` with their steer depth / open question / variant-request presence, and `returned` results) from the **applied** effect (decided proposals, terminal sessions, decided results); every item classified into exactly one side, never ambiguous. Board totals' pending side aligns with the `_inbox_list` aggregation (composes on top of `listInbox`; **v0.8 T4 additive**: `open_events` — the open high-severity events — and `pending_decisions` includes them). **v0.8 T3**: the additive `org_chart` team-view dimension — one member per adapter and session (active-session counts / session states, delegation links in/out, handoff counts split pending = draft vs decided = applied); board-wide (the `space_id` filter does not narrow it); the spaces rows and totals keep their exact v0.6 shape. **Attribution (v0.10 T4, E6)**: links/handoffs count in the member rows AND the totals only when both endpoints are living members (the totals equal the sum of the rows); records with a removed endpoint stay as board history, excluded from the view. **v0.8 T4**: the additive `events` dimension (tiered event channel) — counts per state and severity (open_high interrupts the inbox; batched_low/batched_medium batch here; expired = the bounded lifetime elapsed; actioned = became a proposal) plus the bounded `batched_summaries` (the most recent 5 batched low/medium summaries, newest first); board-wide (the org_chart precedent); cheap telemetry, no model calls. **Known unreachable state (v0.10 T4, E7)**: a `batched` event with `high` severity is unreachable through any MCP path — high events are born `open`, no tool transitions an event to `batched` or changes a stored severity, and no MCP tool writes `board.events` directly (only a manual board.json edit could produce it); the batched counters and `batched_summaries` exclude it (a documented drop — the counters partition the reachable states; `total` counts every stored event). Do not add counter code for it: the reachable-state invariant is pinned in `core/test/contract/v010-telemetry.test.ts`. **v0.9 T2**: the additive `scheduling` dimension (the scheduler with priority classes) — counts per class (`realtime`/`soft`/`deferred`: `pending_handoffs`, `open_events`, `pending_proposals`), overdue/aging items per class (`overdue_handoffs`/`overdue_events`/`overdue_proposals` — the age-based budget `PRIORITY_DUE_MS`: an item is overdue when its deadline has passed; `oldest_age_ms`) and the next-due hint (`next_due_at` — the earliest deadline among the live non-overdue items); board-wide (the `org_chart`/`events` precedent — handoffs and events carry no space, and the proposal side uses an unfiltered inbox snapshot even under a space filter); the spaces rows, totals, `org_chart` and `events` dimensions keep their exact shape. `space_id?` narrows rows and totals. Read-only; never mutates. |
| `_command_log` | `kind?`, `space_id?`, `limit?` | `{ entries: [{ command_id, kind, space_id?, actor, payload, recorded_at }], total, truncated? }` — the **v0.8 command log**, read-only replay-as-read over the append-only typed command log (`<scenesDir>/command-log.json`, a separate document from `board.json`): **renders** the command sequence oldest-first, never re-applies it (no destructive re-execution). `kind` an exact filter (grammar `cmd:<slug>`), `space_id` a space filter, `limit` integer **1..500** (default **100**, invalid → `invalid_input` before any read) truncates after filtering with `truncated: true` when entries were dropped; `total` counts the full filtered log. A missing log reads as an empty list, never an error (stored boards predate it). Never mutates. |
| `_relation_crystallize` | `space_id`, `relation_id`, `evidence`, `actor` | `{ relation, command_id? }` — the **v0.9 T3 crystallization promotion** (the Nowledge-Mem progressive-disclosure pattern absorbed: Trace → Unit → Crystal): a human-actor operation (the `_delegation_add` convention, never the proposal flow — crystallization is audited metadata promotion, not scene content) stamping the additive optional `crystallization` record `{ crystallized_at, evidence, state: "crystal" }` on a draft typed relation. Validation precedence: blank `actor` → `invalid_input`; `space_id` grammar → `invalid_input`; missing scene → `scene_not_found`; unknown relation → `unknown_relation`; broken stored `rel_type` → `invalid_relation_type`; already promoted → `already_crystallized` (one-way — re-promotion would rewrite audited metadata); malformed evidence (empty list / bad entry) → `invalid_crystallization_evidence`; evidence command id not in the log → `unknown_command_id` (whole-log scope). The lifecycle is recorded in the command log (`cmd:relation-crystallized`, space-scoped, best-effort), reported as `command_id`. The relation's `provenance_trace` is untouched. Never a silent scene write (S4). |
| `_relation_list` | `space_id`, `rel_type?`, `element_id?` | `{ relations: [{ relation_id, rel_type, source, target, provenance, created_at, updated_at?, label?, crystallization? }] }` — the **v0.8 T2 typed relation layer**, read-only directed read over the scene's `semantic_layer.relations` collection (schema 0.7.0). **v0.9 T3 (additive output)**: a promoted relation carries its stored `crystallization` record as-is (`{ crystallized_at, evidence: [{ command_id, observed_at? }], state }`; the evidence count is `evidence.length`); an uncrystallized draft simply lacks the field (absence IS the draft state). `rel_type` an exact filter (grammar `rel:<slug>`; invalid → `invalid_relation_type` — the domain validates the grammar **before any filtering**, but **after** the scene read: `getScene` runs first, the documented v0.8 ordering), `element_id` a filter for relations touching that element on either endpoint (an unknown element matches nothing, never an error). Relation edits reach scene content only through `_scene_propose` (`relate`/`unrelate`) + `_proposal_decide`, which records each accepted/modified mutation in the command log (`cmd:relation-added` / `cmd:relation-removed`); promotion to crystal is the `_relation_crystallize` human-actor operation (`cmd:relation-crystallized`). Never mutates. |
| `_scene_history` | `space_id`, `element_id?`, `limit?` | `{ space_id, entries: [{ record_id, category, key?, title?, rel_type?, created_at, updated_at?, provenance_trace, commands }], total, truncated? }` — the **v0.9 T1 navigable version chain**, read-only: every semantic element and every typed relation (category `relation`) of the scene, oldest-first by `created_at`, each entry carrying its additive optional `provenance_trace` (`null` when the record predates the provenance era — the 0.4.0 → 0.5.0 lift does not backfill) and linked to its command-log entries where one exists (the command log is the spine: payload reference to the record, exact `clog:<slug>` id or `cmd:<slug>` kind a command-sourced trace references; links are link-only `{ command_id, kind, recorded_at }`). `element_id` narrows to one element (unknown → empty, the `_relation_list` convention); `limit` integer **1..500** (default **100**) truncates after ordering with `truncated: true`; `total` counts the full record set. The command-log spine window is the space's commands, bounded by the frozen `COMMAND_LOG_LIMIT_MAX` read; invalid input errors `invalid_input` **before** any read; a missing scene errors `scene_not_found`. Never mutates. |
| `_space_create` | `space_id`, `title` | The board space entry `{ space_id, kind: "primary", title, status: "open" }` plus its empty scene file (v0.4): the scene file is created **exclusively** (an existing file errors `scene_exists`, never overwritten), then the board gains the primary space. An `xspace:<slug>` id is rejected with `invalid_space_id` pointing at `_space_derive`; a duplicate id errors `duplicate_space`; a failing board write best-effort removes only the file this call created. |
| `_space_derive` | `from_space_id`, `space_id`, `title`, `element_keys`, `label` | `{ space, derivation_link }`; the parent keys must resolve to living elements of the parent scene; the derived scene file is created **exclusively** (O_EXCL — an existing file errors `scene_exists`, never overwritten); the **scene file is written before the board** and a failing board write best-effort removes only the file this call created (if that removal also fails: `board_write_failed`). |
| `_branch_create` | `space_id`, `label`, `base_version_id?`, `alternative_of?` | The created branch. |
| `_branch_verdict` | `branch_id`, `verdict` (`kept` \| `discarded` \| `promoted`), `actor`, `rationale?` | The branch with its recorded verdict (human decision, one-shot). |
| `_session_open` | `adapter_id`, `originating_space_id`, `scope_keys`, `goal` | `{ session, context }` — session `requested` + its semantic agent context; requires the originating scene file (`scene_not_found` when missing). |
| `_session_update` | `session_id`, `state` (`running` \| `completed` \| `failed` \| `cancelled`) | The session. |
| `_session_question` | `session_id`, `prompt`, `options?` | The session — a running session moves to `awaiting_input` with `session.question = { prompt, options?, asked_at }` (ADR 0014); not running → `invalid_session_state`. |
| `_session_answer` | `session_id`, `answer` | The session — an `awaiting_input` session returns to `running`, `{ prompt, answer, answered_at }` is appended to `session.answers[]` and the question is cleared; wrong state → `invalid_session_state`. |
| `_session_steer` | `session_id`, `instruction` | The session — a `running` session gains `{ instruction, queued_at }` in its additive `session.steer_queue[]` (v0.6 T2 mid-run steering; visible in the board document); not running → `invalid_session_state`, unknown session → `unknown_session`, empty/whitespace instruction or over **2000 code points** → `invalid_input` (board untouched; existence/state checked **before** the bounds). The session keeps running. |
| `_session_variants` | `session_id`, `scope_keys`, `count?` | The session — a `running` session gains the additive `session.variant_request = { scope_keys, count, requested_at }` (v0.6 T3 crazy 8s candidate-variant set request; visible in the board document). Not running → `invalid_session_state`, unknown session → `unknown_session` (existence/state checked **before** everything else); `count` an integer **2..8** (default **4**, `invalid_input` otherwise, validated before the scene read); `scope_keys` a non-empty array resolving to **living** elements of the originating scene (unresolvable/retired → `invalid_input`, malformed grammar → `invalid_key`, missing scene → `scene_not_found`). A re-request **replaces** the previous request (latest wins). The request is a record, never a design write: variations reach scene content only through `_scene_propose` + `_proposal_decide` (the frozen candidate-set cap stays 2..5 — a 6..8 request must be curated down to ≤5 before proposing). |
| `_context_build` | `space_id`, `scope_keys` | The `agent_context` — built from the space's scene, **recorded on the board** (through the validated `recordContext` append, v0.4) and returned. |
| `_result_record` | `session_id`, `kind`, `summary`, `artifact_refs?` | The result (`returned`; never mutates the design; requires a `running`/`completed` session, else `invalid_session_state`). |
| `_result_decide` | `result_id`, `outcome` (`accepted` \| `changes_requested` \| `discarded`), `actor`, `rationale?` | The result with its recorded decision. |
| `_adapter_add` | `adapter_id`, `kind`, `endpoint`, `capabilities?`, `owner?`, `permissions?`, `credential_ref?` | The registered adapter. |
| `_adapter_remove` | `adapter_id` | `{ adapter_id, removed: true }`; past sessions keep their `adapter_snapshot` (INV-09). **v0.8 T3**: the removal also cascades through the org chart — the adapter's delegation links and pending handoffs are removed with it (decided handoffs stay as historical records). |
| `_delegation_add` | `from`, `to`, `kind?`, `actor` | `{ link, command_id? }` — draws a delegation link (v0.8 T3 org chart) between two org chart members (adapter `adp:<slug>` / session `ses:<slug>` endpoints; `unknown_adapter` / `unknown_session` on a missing endpoint, `invalid_input` on bad grammar / self-link / blank actor / over-bound kind, `duplicate_link` on the same directed pair). Board topology, human-actor operation — never the proposal flow. Recorded as `cmd:delegation-added`. |
| `_delegation_remove` | `link_id`, `actor` | `{ link_id, removed: true, command_id? }` — removes a delegation link by its `dlg:` id (`unknown_link` on an unknown id); recorded as `cmd:delegation-removed`. Destructive (the link entry is removed irreversibly). |
| `_handoff_propose` | `from`, `to`, `scope`, `goal` | `{ handoff, command_id? }` — proposes a handoff of work (v0.8 T3 org chart) between two org chart members: a `pending` record in the additive `handoffs[]` board field (never a silent write; only `_handoff_decide` terminalizes it). `invalid_input` on bad endpoint grammar / self-handoff / blank or over-2000-code-point scope/goal; `unknown_adapter` / `unknown_session` on a missing endpoint. Recorded as `cmd:handoff-proposed` (actor = the proposing member). |
| `_handoff_decide` | `handoff_id`, `outcome`, `actor`, `rationale?` | `{ handoff, command_id? }` — human decision on a pending handoff: `accepted` \| `rejected` (binary; `invalid_outcome` otherwise — the domain owns the enum, validated before the lookup, `decideResult` precedence; `invalid_actor` on a blank actor; `unknown_handoff` / `already_decided` on the record). The decision is recorded on the handoff (INV-07) and the lifecycle in the command log (`cmd:handoff-accepted` / `cmd:handoff-rejected`). |
| `_event_publish` | `adapter_id`, `severity`, `kind`, `summary`, `space_id?` | `{ event, command_id? }` — publishes an event on the tiered event channel (**v0.8 T4**): a harness adapter (`adp:<slug>`, must exist — `unknown_adapter`) publishes `{ severity: low\|medium\|high, kind: evk:<slug>, summary, space_id? }` into the additive `events[]` board field. The tiered routing is decided at **birth by severity**: `high` → `open` (interrupts the `_inbox_list` queue, never auto-expires); `low`/`medium` → `batched` (batches into the `_board_pulse` events dimension, expires after the bounded 24 h lifetime — the lazy sweep inside every event mutation records `cmd:event-expired`). Validation (`invalid_input`, board untouched): adapter grammar, severity enum (domain-owned), kind grammar, summary bounds (non-empty after trim, ≤500 code points, stored trimmed), space_id grammar. Publishing never writes scene content; an event that requires a change becomes a proposal via `_event_action`. Recorded as `cmd:event-published` (actor = the publishing adapter). |
| `_event_action` | `event_id`, `space_id`, `change_kind`, `target`, `preview`, `payload?` | `{ event, proposal_id, command_id? }` — turns an event that requires a change into a proposal through the existing `_scene_propose` discipline (**v0.8 T4**: action becomes proposal — never a silent write): the pending proposal commits **first** (the `_scene_propose` validation; origin = the event's adapter), then the event records `actioned` with the `proposal_id` reference; the human decision stays the gate (`_proposal_decide`, ADR 0005). Any severity may be actioned; only `open`/`batched` events — `already_actioned` / `invalid_event_state` (expiry wins: the sweep inside the action expires a batched event past its lifetime first) on the rest; `unknown_event` is pre-checked **before** the scene write (a proposal never dangles without its event reference). Recorded as `cmd:event-actioned` (actor = the event's adapter). |
| `_priority_set` | `entity_id`, `priority`, `actor` | `{ entity_id, priority, command_id? }` — assigns or replaces the priority class of a live work item (**v0.9 T2 scheduler**: the declared speed class `realtime` \| `soft` \| `deferred`, the domain owns the enum — `invalid_input` otherwise; the default when a record carries no class is `soft`, `PRIORITY_DEFAULT`). Dispatched by id prefix: a **pending handoff** (`hnd:<slug>` — the record's additive `priority` field; `unknown_handoff` / `already_decided` on the rest — a decided handoff is a historical record), an **awaiting-action event** (`evt:<slug>` — `open`/`batched` events carry the class; `unknown_event` / `invalid_event_state` on the terminal states; the class NEVER changes the routing tier: severity gates the interruption, v0.8 T4 untouched), or a **pending proposal** (`prp:<slug>` — the board-side registry `proposal_priorities[]` upserts one `{ proposal_id, priority, set_at }` entry, latest wins; the scene schema is frozen at 0.7.0, so the proposal record itself cannot carry the class; `unknown_proposal` / `already_decided`; the MCP layer pre-checks existence and pending state by a scene scan — the `_event_action` precedent — and a malformed `prp:` id errors `invalid_input` before the scan). The lifecycle is recorded in the command log (`cmd:priority-set`, actor = the actor). Never writes scene content; the class is scheduling metadata, never a gate (S4). |
| `_routine_list` | `state?` | `{ routines: [{ routine_id, pattern_key, state, success_count, created_at, promoted_at?, last_success_at? }], total }` — the **v0.9 T4 routine ledger** (the MAGMA pattern absorbed: recurring proposal patterns become draft routines promoted after two successful applications), read-only view of the additive optional board field `routines[]` (S3: a board without the field reads as empty). A routine is born `draft` on the first observed success of a pattern and promotes to `active` at the two-success threshold (`ROUTINE_PROMOTION_THRESHOLD`); the observation path is the existing proposal flow (an accepted/modified `_proposal_decide` decision observes the proposal's edit shape — `pat:relate:<rel_type body>` / `pat:create:<category>` / `pat:unrelate:any` / `pat:<change_kind>:any`). Optional `state` filter (`draft` \| `active` — the domain owns the enum, `invalid_input` otherwise). The lifecycle is recorded in the command log (`cmd:routine-promoted` / `cmd:routine-demoted`); manual promote/demote is `_routine_set`. Never mutates. |
| `_routine_set` | `routine_id`, `state`, `actor` | `{ routine, command_id? }` — the **v0.9 T4 human-actor routine override** (the `_delegation_add` convention, never the proposal flow — the routine ledger is board state, not scene content): manually promote (`active` — stamps `promoted_at`, the `success_count` kept) or demote (`draft` — clears `promoted_at`, KEEPS the `success_count`, honest telemetry; the demotion sticks — the automatic crossing rule never re-promotes a routine above the threshold, re-activation is a fresh human decision). Validation precedence: blank `actor` → `invalid_input`; `routine_id` grammar → `invalid_input`; `state` enum → `invalid_input`; `unknown_routine`; `already_active` / `already_draft`. The lifecycle is recorded in the command log (`cmd:routine-promoted` / `cmd:routine-demoted`, actor = the actor, board-level — no `space_id`), reported as `command_id` (best-effort, the T2/T3 relation-command discipline). `actor` must be a non-empty string; the runtime cannot verify human vs agent identity (the documented limitation). Never writes scene content; routines are telemetry about the proposal→decision flow, never a bypass of it (S4). |
| `_command_log_compact` | `keep?`, `actor` | `{ keep, removed, preserved_anchors, total_before, total_after, command_id? }` — the **v0.9 T4 REM compaction** (the bounded retention the append-only command log lacked since v0.8 T1): keep the last `keep` entries (integer **1..500**, default **100**) **PLUS every provenance anchor** — entries referenced by a crystallization `evidence[].command_id` or by a command-sourced `provenance_trace.source_id` (a `clog:<slug>` entry id keeps the exact entry; a `cmd:<slug>` kind keeps EVERY entry of that kind) — survive regardless of age/position. **Anchor-preserving retention, never blind truncation** (S4): compaction never destroys an anchor (provenance/crystallization references stay resolvable). An **explicit** operation (never an automatic sweep on write — a sweep would make the log non-deterministic); recorded as `cmd:log-compacted` (best-effort) **only when it removed something** — a no-op never appends to the log it compacts (the stored file stays byte-identical). A scene file that fails to read or validate **aborts** the compaction with its typed error (never proceed while an anchor source is unreadable). Validation: blank `actor` → `invalid_input`; `keep` bounds → `invalid_input`. `actor` must be a non-empty string; the runtime cannot verify human vs agent identity (the documented limitation). Destructive: the removed non-anchor entries are gone irreversibly (the anchor preservation is the S4 guarantee, the removal is still irreversible). |
| `_version_restore` | `version_id`, `actor`, `label?` | `{ scene, version, pre_restore_version?, command_id? }` — the **backlog sweep T1 version restore** (INV-17 «restaurar escena, conservar la sesión», BRD FR-19 Time Travel / FR-26): a human-actor operation (the `_routine_set` convention, never the proposal flow — ADR 0005 untouched) that writes the version's stored scene snapshot (the separate `<scenesDir>/version-snapshots.json` store — board.json stays small) into the space scene, creates a NEW immutable version (`parent_version_id` = the restored id, anchored to the space's active branch — created via `addBranch` when the space has none — with its own snapshot), records the **pre-restore current content as a recoverable backup version** (`pre_restore_version`, R4-002 — so unversioned edits stay recoverable; the command payload carries `pre_restore_version_id`) and records `cmd:version-restored` (best-effort, reported as `command_id`). **Write order (R1-001/R3-001/R4-001 — the live scene is NEVER overwritten before the snapshots and the board commit succeed):** validate first; persist the backup snapshot; persist the restored snapshot; commit BOTH version records in ONE `updateBoard`; ONLY THEN `saveScene` (the scene write is LAST — a board-write failure leaves the live scene byte-identical). Sessions are NEVER touched («conservar la sesión»). Validation BEFORE any filesystem access: blank `actor` → `invalid_input`; `version_id` outside `VERSION_ID_PATTERN` → `invalid_input`; then unknown version → `unknown_version`; a version recorded without a snapshot → `version_snapshot_unavailable`; a snapshot whose space mismatches the version's (entry level or embedded `scene.space_id`, R1-002) → `invalid_version_snapshot` before any write. **Destructive** (R1-003): the restore overwrites the live scene (the overwritten content is preserved as the recoverable `pre_restore_version` backup). |

**Contract hints (annotations, ADR 0012)**: every tool declares `annotations` in
`tools/list` — `readOnlyHint`, `destructiveHint`, `openWorldHint` — so MCP clients can tell
reads apart from writes and destructive operations before execution. Read-only tools
(`_scene_get`, `_scene_validate`, `_key_resolve`, `_scene_search`, `_batch_list`,
`_board_get`, `_inbox_list`, `_board_pulse`, `_command_log`, `_relation_list`, `_scene_history`,
`_routine_list`) carry `readOnlyHint: true` — `_key_resolve` is verified pure (`resolveKey`
and `aliasesFor` only read the scene, so its read-only hint is sound); every other tool
mutates board or scene state (`readOnlyHint: false`), including `_context_build` (the built
context is recorded on the board); `_adapter_remove`, `_delegation_remove`, `_command_log_compact`
and (backlog sweep T1, R1-003) `_version_restore` are the destructive tools
(`destructiveHint: true` — the first two remove board entries irreversibly, past sessions keep
their snapshot, INV-09; `_command_log_compact` removes the non-anchor command-log entries
irreversibly — the anchor-preserving retention is the S4 guarantee, the removal is still
irreversible; `_version_restore` overwrites the live scene with the version's snapshot, though
the overwritten content is preserved as a recoverable `pre_restore_version` backup, R4-002).
All are `openWorldHint: false` (local scenes and board only).
Hints are hints: the proposal → human-decision discipline (ADR 0005) stays the real gate
for mutations.

The `_scene_propose` payload shape depends on `change_kind` and is validated at propose
time: `create`/`modify`/`connect`/`discard` are applied on acceptance; `relate`/`unrelate`
(v0.8 T2) carry typed relation edits — `relate` takes `{ rel_type, source, target, label? }`
(grammar `rel:<slug>`, living endpoints, else `invalid_relation_type`/`unknown_target`),
`unrelate` takes `{ relation_id }` (a known relation, else `unknown_relation`) — applied
scene-pure on acceptance and recorded in the command log; the 0.7.0 UI skeleton kinds
`ui_surface_add` (`{ surface }`), `ui_surface_replace` (`{ surface_id, surface }`),
`ui_surface_discard` (`{ surface_id }`) and `ui_style_set` (`{ surface_id, style }`) are
validated by the zod mirror in `validatePayloadForKind` (strict at the payload,
`ui_surface`, box and nested `ui_surface.provenance` levels — an unknown field at
any of them is `invalid_payload`) plus the domain
tree/existence/scene-wide-box-ownership rules, applied scene-pure on acceptance and record **no** new command-log
kind;
`integrate`/`derive_space`/`discard_branch` are board-level — `_proposal_decide` with
`accepted`/`modified` returns `board_level_apply_required` (apply through
`consolidate()`/`deriveSpace`/`setBranchVerdict`); `split`/`merge` are recorded but
unsupported — deciding them `accepted` or `modified` returns `unsupported_change_kind`.

**Batch-version semantics on `_proposal_decide` (best-effort)**: when a decision
terminalizes the **last pending action of a proposal batch**, the server records a
batch-anchored board version (anchored to the space's first active branch — created via
`addBranch` when the space has none, so `missing_branch` never leaks from the normal flow)
and reports it as `version_id`. Version recording is **best-effort by contract**: the
scene decision that triggers it has already been committed, so a board-level failure (no
board document, space not on the board, lock contention) never fails the tool — the
decision still succeeds and no `version_id` is reported. **v0.4 preconditions**: a version
is recorded only when the batch is **non-empty in the stored scene** (`listBatch(scene,
batch_id)` holds actions) **and the space is on the board** — an unknown batch or an off-board
space records no version. **v0.5 atomicity**: the preconditions are evaluated **before** the
decision is applied — a domain invariant error aborts the call before anything is persisted,
so a failed precondition can never leave a persisted decision reported as an error. Only
`FathomStoreError` (board missing, lock contention) is absorbed as best-effort; **domain
invariant errors propagate** as typed tool errors instead of being silently swallowed.
**Backlog sweep T1 (INV-17)**: the version recording also persists the version's content
snapshot in the separate `<scenesDir>/version-snapshots.json` store (the post-decision scene —
board.json stays small). The snapshot is the POST-DECISION scene **threaded from the committed
decision** (R4-003 — never a later scene re-read, which a concurrent `_version_restore`
committing between the version record and the snapshot persistence could overwrite with
restored content), and the snapshot step is **FULLY best-effort** (R3-002): ANY failure — a
store-level failure (missing/corrupt-JSON store, lock contention) OR a domain malformation of
the snapshot document (`invalid_version_snapshot`) — is absorbed; the committed decision and its
reported `version_id` never turn into an error (the version then carries no snapshot and a later
restore of it fails `version_snapshot_unavailable`). This is scoped to the snapshot step only —
the board version recording itself still absorbs only `FathomStoreError` (a domain invariant
regression propagates). Restore itself is `_version_restore` / `restoreVersion` (see «Proposal
batches» and «Spaces, branches, versions and consolidation» above).

`_space_create` and `_space_derive` both create the scene file **exclusively** (O_EXCL — `wx`):
an existing (or concurrently created) file at the target id is rejected (`scene_exists`) and never
overwritten. Each writes the **scene file first and the board second**: if the board write fails
afterwards, the just-created scene file is removed best-effort — **only the file the call itself
created** (the exclusive open proved ownership), so an unrelated scene in the directory is never
touched — and the board never references a missing scene (when that removal also fails, the error
is `board_write_failed` and the stale file is reported, never silently patched).

`_session_open` requires the originating scene file: the MCP surface loads it with
`getScene` before opening the session, so a missing scene returns `scene_not_found`.

### Result and error envelopes (v0.3)

Tool results are JSON serialized as **text content** (no `structuredContent`):

```json
{ "content": [{ "type": "text", "text": "<JSON-serialized result>" }] }
```

Three error shapes, by origin:

1. **Domain errors** (FathomError codes raised inside tool handlers) map to MCP tool
   errors — an `isError` envelope carrying `<code>: <message>`, so callers can react to a
   code, not a message string:

   ```json
   { "isError": true, "content": [{ "type": "text", "text": "<code>: <message>" }] }
   ```

   Codes include `scene_not_found`, `board_not_found`, `invalid_scene`, `invalid_board`,
   `invalid_input`, `invalid_payload`, `unknown_target`, `unsupported_change_kind`,
   `invalid_key`, `ambiguous_key`, `unknown_proposal`, `unknown_space`, `unknown_branch`,
   `unknown_session`, `unknown_result`, `unknown_adapter`, `unknown_comment`,
   `dangling_reference`, `contains_cycle`, `derives_from_cycle`, `parent_cycle`,
   `version_cycle`, `duplicate_id`, `duplicate_key`, `duplicate_version_id`,
   `invalid_credential_ref`, `board_level_apply_required`, `invalid_batch_id`,
   `invalid_variant`, `invalid_derivation`, `invalid_session_state`,
   `invalid_session_transition`, `missing_branch`, `scene_exists`, `board_write_failed`, `invalid_space_id`,
   `duplicate_space`, `target_mismatch`, `lock_timeout`, the v0.8 codes
   `unknown_relation`, `invalid_relation_type`, `unknown_link`,
   `duplicate_link`, `unknown_handoff`, `already_decided`, `invalid_outcome`,
   `invalid_actor`, `unknown_event`, `already_actioned`, `invalid_event_state`,
   `duplicate_command_id`, `invalid_command_log`, `invalid_json`, the v0.9 codes
   `invalid_provenance_trace`, `unknown_command_id`,
   `invalid_crystallization_evidence`, `already_crystallized`, `unknown_routine`,
   `already_active`, `already_draft`, the backlog-sweep T1 codes
   `unknown_version`, `version_snapshot_unavailable`, `invalid_version_snapshot`, the
   0.7.0 UI skeleton codes `ui_root_violation`, `ui_unknown_parent`,
   `ui_parent_cycle`, `invalid_change_kind` and `internal` (unexpected failures).
2. **Enum/protocol violations** (a tool argument outside its frozen zod schema — e.g. a
   non-numeric `limit`, an argument outside a frozen enum — or a malformed protocol call)
   are rejected by the SDK input-validation layer as JSON-RPC `InvalidParams` (-32602)
   with the message `Input validation error`; the tool handler never runs. **SDK note**:
   the SDK surfaces these input-validation failures to the caller as **error tool results**
   (`isError: true`) whose text carries the `-32602` protocol error and `Input validation
   error` — not as a transport-level failure of the call.
3. **Resource errors** (scene or board resource reads) surface as MCP `InvalidParams`
   errors whose message is the FathomError code and message in `<code>: <message>` form
   (e.g. `scene_not_found: scene not found for space '...'`, `board_not_found: ...`).

Discovery document: [`agent-card.json`](./agent-card.json) (A2A-style Agent Card).

## Discovery surface

The package ships a second stdio MCP server (`bin`: `fathom-mcp-discovery` →
`dist/mcp/discovery-server.js`) — a **discovery proxy** over the frozen
41-tool surface (`odd/tasks/fathom-discovery-surface.md`, option 2 of the
surface discussion). Instead of mounting all 41 tools in the agent context,
mount this tiny surface and load tool schemas on demand:

- **`fathom_discover`** `{ query? }` — returns matching tools (name,
  description, `inputSchema`); an absent or empty query lists all 41.
- **`fathom_invoke`** `{ tool, args }` — executes a tool by name and returns
  the real server's result verbatim.
- **`fathom_tools`** — the full list, cheap (the same payload `fathom_discover`
  returns with no query).
- **`fathom_element`** `{ space_id, element_id }` — reads ONE element's content by id
  (the additive context-dimension read, the library function `getElementContent` in
  `core/src/elements.ts`): the token-cheap alternative to a whole-scene `_scene_get`
  dump when the agent already holds the element id. Read-only; typed errors: invalid
  element-id grammar → `invalid_input` (checked before any filesystem access), missing
  space → `scene_not_found`, missing element → `unknown_element`. Unlike the other
  three it is not a pass-through — it reads the scene directly through the library
  function, and it is never a real-surface tool (the frozen 41-tool surface is
  untouched; a test pins the discovery server at 4 tools and asserts `fathom_element`
  is absent from the real surface).

**Why parity is structural.** The discovery server does not re-implement the
surface: it hosts the real fathom MCP server internally (created with
`createFathomMcpServer`, connected to an SDK in-memory client) and
`fathom_invoke` is exactly `client.callTool(name, args)`. No tool routing, zod
schema or validation is duplicated, so every result, typed domain error and
SDK validation envelope (`-32602`) the real server produces is forwarded
exactly as the real server produces it — the frozen 41-tool contract
(`core/mcp/server.ts`, `agent-card.json`) is untouched by the discovery
surface. Run it after `pnpm build`:

```bash
cd core && pnpm build
FATHOM_SCENES_DIR=./scenes node dist/mcp/discovery-server.js   # or: fathom-mcp-discovery
```

**When to use it over the full surface.** Agent context cost: 41 tool schemas
mounted constantly is a large standing tax on every turn of every session.
The discovery surface costs 4 tools; an agent calls `fathom_discover` to fetch
the schemas it needs and `fathom_invoke` to execute them. Use the full surface
(`fathom-mcp`) when the host can afford the schemas or when tools must be
discoverable without a discovery round-trip; use the discovery surface when
context budget matters or the surface may grow.

## Out of scope (explicit, v0.3–v0.4)

- Key uniqueness per lineage across spaces (OQ-03) and the remaining open questions.
- Audio module (ADR 0006), renderer/canvas engine and the performance gate (ADR 0007
  spike 0), installed UI (ADR 0015) — out of scope at v0.3–v0.4; since built: the audio
  adapter module (`audio/`), the reference renderer (`renderer/`), the Fathom Glass UI
  (`ui/`) and the Tauri shell (`src-tauri/`).
- Board limits/pagination (R4-003, deferred); automatic @-mentions in comments (only
  comment → proposal is absorbed).
- Push, PR or merge: a remote exists (`https://github.com/Javi3Code/jai_fathom.git`);
  publishing is a manual, human-decided release (`RELEASING.md`).
- `split`/`merge` proposals stay record-only.

## License

Apache 2.0-NC — see [`LICENSE`](../LICENSE). Third-party notices in
[`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).