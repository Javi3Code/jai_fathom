# FATHOM workflows

Task-oriented walkthroughs over the frozen 41-tool MCP surface. The full tool
table with exact input properties lives in [`core/README.md`](core/README.md)
(«Tools and exact input properties») and [`core/agent-card.json`](core/agent-card.json);
this document does not replace it — it sequences the tools for the tasks agents
actually perform, so the 41 raw tools do not have to be held in mind at once.

Two invariants shape every workflow below:

- **Frozen surface.** Tool names, input properties and contract hints are frozen
  and pinned by `core/mcp/server.test.ts`. Nothing here adds, removes or reshapes
  a tool; the workflows are documentation over the existing surface.
- **Proposal → human decision (ADR 0005).** Agents never write scene content
  directly. An agent action is a `pending` proposal with a human-readable
  preview; only a human decision (`_proposal_decide`, or the equivalent human-actor
  operations) applies it. Every workflow marks where that human decision sits.

## Prerequisites

- Build the core once: `cd core && pnpm install && pnpm build`.
- Initialize the board **once through the library** — no MCP tool creates the
  board (`createBoard()` + `saveBoard(scenesDir, board)`). Until then `_board_get`
  and `fathom://board` return `board_not_found` (never a crash).
- Start the MCP server: `FATHOM_SCENES_DIR=./scenes node core/dist/mcp/server.js`
  (or the `fathom-mcp` bin). Space ids are `page:<slug>` (primary) or
  `xspace:<slug>` (exploration); a bad id is `invalid_input` at the boundary.
- Tool results are JSON serialized as text content — parse the text block before
  using it. Domain failures come back as `isError` results carrying a typed code
  (`<code>: <message>`), never as crashes.

## 1. Start a thinking session on a new idea

**Goal:** an agent works an idea in a space under supervision — it can ask, be
steered, and propose; the human decides.

| Step | Tool | Inputs | Notes |
| --- | --- | --- | --- |
| 1 | `_space_create` | `{ space_id: "page:<slug>", title }` | Creates the space entry + its empty scene file exclusively. Skip if the space exists. |
| 2 | `_adapter_add` | `{ adapter_id: "adp:<slug>", kind: "mcp", endpoint, capabilities?, owner?, permissions?, credential_ref? }` | Registers the agent harness. `credential_ref` is an indirect reference (`env:` / `keychain:` / `vault:` / `file:`), never the secret (INV-08). |
| 3 | `_session_open` | `{ adapter_id, originating_space_id, scope_keys, goal }` | Returns `{ session, context }` — the session starts `requested`; the semantic context is built from the scene (never geometry, styles, viewport or secrets). Requires the originating scene file. |
| 4 | `_session_update` | `{ session_id, state: "running" }` | Lifecycle: `requested` → `running`. |
| 5 | `_session_question` / `_session_answer` | `{ session_id, prompt, options? }` / `{ session_id, answer }` | The agent asks; the session moves to `awaiting_input`; **the human answers** and the session returns to `running`. |
| 6 | `_session_steer` | `{ session_id, instruction }` | **The human steers** a running session mid-run (≤ 2000 code points); the session keeps running. |
| 7 | `_session_variants` | `{ session_id, scope_keys, count? }` | Optional: request 2..8 candidate variations (a record, never a design write). Variations reach content only through a proposal carrying `variants` (2..5). |
| 8 | `_scene_propose` | `{ space_id, change_kind, target, preview, origin, payload?, batch_id?, variants? }` | The agent proposes. The proposal is `pending`; scene content is untouched. |
| 9 | `_proposal_decide` | `{ space_id, proposal_id, outcome, actor, rationale?, patch?, selected_variant? }` | **Human decision.** `accepted`/`modified` apply the change (a variant proposal must carry `selected_variant`); `rejected` leaves the scene unchanged. |
| 10 | `_session_update` | `{ session_id, state: "completed" }` | Terminal state. |
| 11 | `_result_record` + `_result_decide` | `{ session_id, kind, summary, artifact_refs? }` / `{ result_id, outcome, actor, rationale? }` | The session's result is recorded `returned` and **decided by a human** (`accepted` / `changes_requested` / `discarded`). A result never mutates the design. |

**Human decision sits at:** steps 5 (answer), 6 (steer), 9 (proposal), 11 (result).

## 2. Explore an idea in an xspace

**Goal:** branch an idea off a primary space into an exploration space, develop
it with proposals, and promote the settled relations to crystal.

| Step | Tool | Inputs | Notes |
| --- | --- | --- | --- |
| 1 | `_space_derive` | `{ from_space_id, space_id: "xspace:<slug>", title, element_keys, label }` | Derives the exploration space from the parent; the parent keys must resolve to living elements. Returns `{ space, derivation_link }`. |
| 2 | `_scene_get` / `_scene_search` / `_key_resolve` | `{ space_id }` / `{ space_id, query?, key?, category?, limit? }` / `{ space_id, key }` | Directed reads over the derived scene — prefer `_scene_search` over a whole-scene dump on large spaces. |
| 3 | `_scene_propose` + `_proposal_decide` | as in workflow 1, steps 8–9 | Develop the exploration: `create` / `modify` / `relate` / `unrelate` … each change is a pending proposal until a **human decides**. |
| 4 | `_relation_list` | `{ space_id, rel_type?, element_id? }` | Read the typed relation layer; an uncrystallized relation simply lacks the `crystallization` field (absence IS the draft state). |
| 5 | `_relation_crystallize` | `{ space_id, relation_id, evidence, actor }` | **Human-actor operation** (never the proposal flow): stamps the audited `crystallization` record on a draft relation. `evidence` entries reference command-log ids (`_command_log` is the spine); one-way — re-promotion is `already_crystallized`. |
| 6 | `_scene_propose` (`change_kind: "integrate"`) + `_proposal_decide` | board-level kind | To fold the exploration back: the decision returns `board_level_apply_required` — apply through the library's `consolidate()` after the human decision. Or `discard_branch` + `_branch_verdict` to abandon it. |

**Human decision sits at:** step 3 (every proposal), step 5 (crystallization),
step 6 (integration / branch verdict).

## 3. Decide a batch of proposals

**Goal:** review and decide a group of proposals that were registered as one
unit (ADR 0013 batches).

| Step | Tool | Inputs | Notes |
| --- | --- | --- | --- |
| 1 | `_batch_list` | `{ space_id, batch_id }` | Read-only listing of the batch across states (`pending`, `accepted`, `modified`, `rejected`); summaries never expose payloads. `batch_id` grammar: `btc:<slug>`. |
| 2 | `_proposal_decide` | `{ space_id, proposal_id, outcome, actor, … }` | **Human decision**, one call per pending action. When the decision terminalizes the **last pending action of the batch**, the server records a batch-anchored board version and reports it as `version_id` (best-effort — the decision itself still succeeds if board recording fails). |
| 3 | `_board_pulse` / `_inbox_list` | `{ space_id? }` / `{ space_id?, limit? }` | Verify: the space's draft side empties and the applied side grows. |

**Human decision sits at:** step 2 — the batch is decided as a set of individual
human decisions; nothing auto-applies.

## 4. Roll a space back (version restore)

**Goal:** restore a space's scene to a recorded version (Time Travel, INV-17)
without losing the current state or touching sessions.

| Step | Tool | Inputs | Notes |
| --- | --- | --- | --- |
| 1 | `_board_get` | — | Read `versions[]`: each entry carries `version_id` (`ver:<slug>`), `space_id`, `branch_id`, `parent_version_id?`, `author`, `timestamp`, `batch_id?`. A batch-close decision (workflow 3) also reports the new `version_id` directly. |
| 2 | `_scene_history` / `_command_log` | `{ space_id, element_id?, limit? }` / `{ kind?, space_id?, limit? }` | Optional inspection before the destructive step: the navigable version chain and the command-log spine. |
| 3 | `_version_restore` | `{ version_id, actor, label? }` | **Human-actor operation** (the `_routine_set` convention — never the proposal flow) and **destructive**: writes the version's stored snapshot into the live scene, creates a NEW immutable version (`parent_version_id` = the restored id), and records the pre-restore content as a recoverable backup (`pre_restore_version`). Sessions are never touched. Write order guarantees the live scene is never overwritten before the snapshots and the board commit succeed. |

Typed errors to expect: `unknown_version`, `version_snapshot_unavailable` (a
version recorded before the snapshot era), `invalid_version_snapshot`.

**Human decision sits at:** step 3 — the restore itself is the human decision.

## 5. Mount the discovery surface under a context budget

**Goal:** an agent with a tight context window mounts 4 tools instead of 41 and
loads schemas on demand.

Start the discovery server instead of the full surface:
`FATHOM_SCENES_DIR=./scenes node core/dist/mcp/discovery-server.js`
(or the `fathom-mcp-discovery` bin).

| Step | Tool | Inputs | Notes |
| --- | --- | --- | --- |
| 1 | `fathom_discover` | `{ query? }` | Matching tools with their `inputSchema`; an absent/empty query lists all 41. |
| 2 | `fathom_tools` | — | The full list, cheap (the same payload as an empty-query discover). |
| 3 | `fathom_invoke` | `{ tool, args }` | Executes a real-surface tool by name; the real server's result is forwarded **verbatim** (success payloads, typed domain errors, `-32602` envelopes). Parity is structural — the discovery server hosts the real server internally. |
| 4 | `fathom_element` | `{ space_id, element_id }` | The token-cheap read: ONE element's content by id instead of a whole-scene `_scene_get` dump. Read-only; `invalid_input` / `scene_not_found` / `unknown_element` typed errors. |

**Human decision sits at:** unchanged — `fathom_invoke` forwards the real
surface, so every proposal still waits for a human `_proposal_decide`. Use the
full surface (`fathom-mcp`) when the host can afford the schemas.

## 6. Clear the human decision queue

**Goal:** a human works through everything waiting on them, oldest-first.

| Step | Tool | Inputs | Notes |
| --- | --- | --- | --- |
| 1 | `_inbox_list` | `{ space_id?, limit? }` | The board-wide decision queue: pending proposals, `awaiting_input` sessions with their open question, `returned` results, and open high-severity events — oldest-first with queue age and per-kind totals. |
| 2 | `_proposal_decide` | per proposal | For each `proposal` item. |
| 3 | `_session_answer` | `{ session_id, answer }` | For each `awaiting_input` session (the session returns to `running`). |
| 4 | `_result_decide` | `{ result_id, outcome, actor, rationale? }` | For each `returned` result. |
| 5 | `_event_action` | `{ event_id, space_id, change_kind, target, preview, payload? }` | For an open high-severity **event** that requires a change: commits a pending proposal first (origin = the event's adapter), then the event records `actioned`. The human decision on that proposal (step 2) stays the gate. |
| 6 | `_board_pulse` | `{}` | Confirm: totals' pending side at zero. |

**Human decision sits at:** steps 2–4 (and the step-2 decision on any event
proposal from step 5).

## End-to-end walkthrough: idea → discussion → proposal → approval → diagram

The complete arc, mapped to the real tools, to the deterministic e2e script
[`core/test/e2e/mcp-e2e.mjs`](core/test/e2e/mcp-e2e.mjs), and to the workspace
viewer where the diagram is actually seen.

### The narrative

1. **Idea.** A space exists for the idea (`_space_create`, or a seeded scene).
   The scene holds the raw concept — one keyed node, human provenance.
2. **Discussion.** An agent registers as an adapter (`_adapter_add`), opens a
   work session scoped to the idea's keys (`_session_open`), and runs
   (`_session_update`). It asks (`_session_question`) and the human answers
   (`_session_answer`); the human can steer mid-run (`_session_steer`) and
   request candidate variations (`_session_variants`). The session's semantic
   context carries only what travels (semantic material, never geometry, styles,
   viewport or secrets).
3. **Proposal.** The agent calls `_scene_propose` with a human-readable
   `preview` and `origin`. The proposal is recorded `pending` — the scene's
   design content is byte-identical; only the `agent_actions` ledger gains the
   pending entry.
4. **Approval.** A human calls `_proposal_decide` (`accepted` / `modified` /
   `rejected`). Only now does the scene change: the accepted change is applied,
   the decision is recorded with its actor and rationale. The session completes
   (`_session_update`), its result is recorded (`_result_record`) and decided by
   a human (`_result_decide`).
5. **Diagram.** The approved scene is rendered. Open the workspace viewer
   (below) and the diagram is live: the space picker lists the board's spaces,
   selecting one fetches its scene JSON and renders it through the pure renderer
   pipeline. The viewer is read-only — its only write surface is the record-only
   proposal → human-decision loop (ADR 0005), so looking never mutates.

### The same arc in the deterministic e2e script

`core/test/e2e/mcp-e2e.mjs` drives exactly this sequence over the stdio MCP
surface with exact assertions (run from the repo root after `pnpm build` in
core: `node core/test/e2e/mcp-e2e.mjs`; `--no-record` skips the run-record
write). Step by step:

| e2e step | Tool call | What it proves |
| --- | --- | --- |
| 0 | `tools/list` | The frozen surface is exactly 41 tools, `_version_restore` present. |
| 1 | `_adapter_add` | Adapter registration with an indirect `credential_ref` (`env:`). |
| 2 | `_session_open` | Session `requested` + semantic context; adapter snapshotted. |
| 3 | `_session_update` | `requested` → `running`. |
| 4 | `_session_question` / `_session_answer` | `awaiting_input` round-trip; the answer is appended and the question cleared. |
| 5 | `_session_steer` | Mid-run steering queued verbatim; session keeps running. |
| 6 | `_session_variants` | Candidate-variant request recorded (count, resolved scope keys). |
| 7 | `_scene_get` | Scene snapshot before any proposal (one node, no agent actions). |
| 8 | `_scene_propose` | Pending proposal `prp:…`; scene content untouched. |
| 9 | `_scene_get` | Byte-comparison: design content identical before vs after the pending proposal; exactly one new pending `agent_actions` entry. |
| 10 | `_proposal_decide` | Human `accepted` decision recorded with actor + rationale. |
| 11 | `_scene_get` | The scene HAS changed: the proposed node applied, two nodes total. |
| 12 | `_session_update` | Session `completed`. |
| 13 | `_result_record` / `_result_decide` | Result `returned` → human `accepted`; the result never mutated the design. |
| 14 | `_board_pulse` | The control surface shows the full draft-vs-applied split: zero pending, one decided proposal, one terminal session, one decided result. |

On a fully passing run the script writes the durable run record to
`odd/evidence/agent-os-e2e/run-record.json` (timestamp, exact assertions with
observed values, tool-call sequence; no secrets).

### Seeing the diagram: the workspace viewer

The approved scene is seen through the read-only workspace viewer
([`workspace/README.md`](workspace/README.md)):

```sh
# from the repo root (no build step — the bridge runs under tsx against core/src)
core/node_modules/.bin/tsx workspace/server.mjs
```

Then open <http://127.0.0.1:4173/>:

- The space picker reads `/api/spaces` (board spaces when a valid board exists,
  otherwise the scene files); selecting a space fetches `/api/scenes/:id` — the
  validated, upgrade-on-read scene JSON.
- The scene renders through the pure renderer pipeline:
  `FathomRender.layoutScene(scene)` → RenderModel →
  `FathomRender.drawScene(ctx, model)` (`renderer/render.js`), with
  `FathomInteract` (`renderer/interact.js`) driving pan/zoom/hit-test/selection/
  search and a semantic inspector reading the live RenderModel.
- The viewer's prompt → propose → decide loop writes through
  `POST /api/proposals` / `POST /api/proposals/:id/decide` — record-only; the
  canvas never mutates the scene (the bridge's only written document is its
  gitignored proposal ledger).

For a build-free look at the renderer itself, `renderer/demo.html` works from
`file://`.

## Related docs

- Full tool table, contract hints and error envelopes:
  [`core/README.md`](core/README.md).
- Deployment, library integration and the agent-creation tutorial:
  [`INTEGRATIONS.md`](INTEGRATIONS.md).
- Agent skill (tool selection tables, boundary validation):
  `.agents/skills/fathom-core/SKILL.md` (local-only).