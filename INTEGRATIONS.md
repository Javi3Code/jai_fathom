# FATHOM core — external developer guide

Integration guide for [`@fathom/core`](core/README.md): how to run the MCP
server, use the core as a library, build an agent on top of it, extend it with a
new consumer, migrate stored contracts, and what compatibility guarantees ship
with it. Every claim here is verifiable in the repository; the authoritative
references are `core/README.md`, `core/agent-card.json` and the source under
`core/src`.

## What the core is

`@fathom/core` is the semantic core of FATHOM: a two-layer scene JSON contract
(visual "how it looks" + semantic "what it means", seven semantic categories),
stable element keys, agent actions as proposals with human approval, an atomic
locked document store, and a frozen 41-tool stdio MCP surface. It is usable
both as a library and as an MCP server. Full architectural detail:
[`core/README.md`](core/README.md). Task-oriented workflow walkthroughs over the
frozen tool surface (sessions, exploration, batch decisions, version restore,
the discovery surface, the decision queue): [`WORKFLOWS.md`](WORKFLOWS.md).

## Installation and running the MCP server

Requirements: Node.js **>= 22** and pnpm. Build the package first (the bin
points at the built output):

```bash
cd core
pnpm install
pnpm build          # tsc -> dist/
```

The package exposes the `fathom-mcp` bin (`core/package.json` →
`./dist/mcp/server.js`), a stdio MCP server built on `@modelcontextprotocol/sdk`
with zod input schemas. The scenes directory is resolved in this order:
explicit factory option → `FATHOM_SCENES_DIR` environment variable → `./scenes`
(`core/mcp/server.ts`). stdout carries the MCP protocol exclusively;
diagnostics go to stderr.

```bash
FATHOM_SCENES_DIR=/absolute/path/to/scenes fathom-mcp
# or, without installing the bin on PATH:
FATHOM_SCENES_DIR=/absolute/path/to/scenes node core/dist/mcp/server.js
```

Generic MCP client configuration (the `mcpServers` shape used by most clients):

```json
{
  "mcpServers": {
    "fathom": {
      "command": "fathom-mcp",
      "env": {
        "FATHOM_SCENES_DIR": "/absolute/path/to/scenes"
      }
    }
  }
}
```

If `fathom-mcp` is not on the client's PATH, use `command: "node"` with
`args: ["/absolute/path/to/core/dist/mcp/server.js"]` and the same `env`.

A second stdio bin, `fathom-mcp-discovery`
(`./dist/mcp/discovery-server.js`), is a discovery proxy over the frozen
41-tool surface: it exposes 7 tools (`fathom_discover`, `fathom_tools`,
`fathom_invoke`, `fathom_element`, and the three optional memory tools
`fathom_index_scene`, `fathom_semantic_search`,
`fathom_suggest_relations` — see
«[Rhizoma memory provider (optional)](#rhizoma-memory-provider-optional)»
below) so a context-budget-constrained agent can mount a tiny surface and
load tool schemas on demand instead of all 41. `fathom_invoke` forwards the
real server's result verbatim and the frozen surface is untouched. Run it the
same way: `FATHOM_SCENES_DIR=./scenes node core/dist/mcp/discovery-server.js`.

**Board initialization**: no MCP tool creates the board. Initialize
`board.json` once through the library (`createBoard()` +
`saveBoard(scenesDir, board)`); until then `fathom://board` reads and
`_board_get` return a `board_not_found` error (never a crash). The server
exposes two resources: `fathom://scene/{space_id}` and `fathom://board`
(both `application/json`). The full tool table with exact input properties is
in [`core/README.md`](core/README.md) («MCP server») and in
[`core/agent-card.json`](core/agent-card.json).

## Rhizoma memory provider (optional)

FATHOM can link to **Rhizoma** — a separate repository (`../jai_rizhoma`), a
semantic-retrieval engine — as an OPTIONAL memory provider. The integration is
denied by default: with no provider configured, FATHOM works fully unchanged
and the memory tools answer the typed `integration_unavailable`. There is no
hard coupling — Rhizoma is consumed over MCP stdio or the `rhiz` CLI, never
imported, and the frozen 41-tool surface is untouched by all of it.

### The three memory discovery tools

The memory integration lives on the discovery surface
(`fathom-mcp-discovery`), which grew from 4 to **7 tools**:

- `fathom_index_scene` `{ space_id }` — indexes every living element of a
  scene into the provider: one record per element with the deterministic id
  `fathom:<space_id>:<element_id>` and the full FATHOM provenance
  (`space_id`, `element_id`, `key`, `title`, `semantic_type`, `text`).
  Idempotent — re-indexing updates the same record, never duplicates. A
  partial write is observable: the error payload reports the indexed count,
  the records committed so far and the failing element (a retry re-indexes
  idempotently).
- `fathom_semantic_search` `{ query, top_k?, space_id? }` — delegates to the
  provider's search. Every hit carries the FATHOM provenance
  (`space_id`, `element_id` — the coordinates the shipped adapters synthesize
  from the deterministic record id), so a hit traces back to its scene
  element.
- `fathom_suggest_relations` `{ space_id, element_id, query?, rel_type?,
  top_k? }` — on-demand relation suggestions: queries the provider's related
  surface over the scene's living elements and creates a **PENDING `relate`
  proposal** for each related living element that is not already related and
  does not already carry a pending proposal. ADR 0005: nothing is applied —
  a human decides via `_proposal_decide`. The default relation type is
  `rel:suggested`.

### Provider kinds

- `mcp` (default — the product-facing primary path): search (`smart_search`)
  and related (`find_related`) via the `rhizoma-mcp` binary over MCP stdio.
  The Rhizoma MCP exposes **no write tool**, so the MCP kind cannot index:
  `fathom_index_scene` under the MCP kind answers `provider_unsupported`.
- `cli`: indexing via `rhiz remember` (the canonical MemoryRecord write),
  with search as the fallback path via `rhiz search`. The `rhiz` CLI has no
  `find_related` verb, so `fathom_suggest_relations` under the CLI kind
  degrades to `provider_unsupported`.

### Configuration (`FATHOM_RHIZOMA_*`)

| Variable | Meaning | Default |
| --- | --- | --- |
| `FATHOM_RHIZOMA_ENABLED` | enable flag; truthy values `1`, `true`, `yes`, `on` (case-insensitive) | unset — disabled |
| `FATHOM_RHIZOMA_PROVIDER` | provider kind: `mcp` or `cli` | `mcp` |
| `FATHOM_RHIZOMA_MCP_BIN` | the `rhizoma-mcp` binary path (a bare name resolves via `PATH`) | `rhizoma-mcp` |
| `FATHOM_RHIZOMA_CLI_BIN` | the `rhiz` binary path (a bare name resolves via `PATH`) | `rhiz` |
| `FATHOM_RHIZOMA_STORE` | the canonical store path for the CLI adapter (`rhiz remember` / `rhiz search` require it) | unset |

**Pre-installation preset** — the exact block to add when Rhizoma is
installed; it activates the integration in one configuration step:

```bash
FATHOM_RHIZOMA_ENABLED=1
FATHOM_RHIZOMA_PROVIDER=mcp
FATHOM_RHIZOMA_MCP_BIN=rhizoma-mcp
FATHOM_RHIZOMA_CLI_BIN=rhiz
FATHOM_RHIZOMA_STORE=/absolute/path/to/rhizoma/store
```

The preset above activates the product-facing primary path (search/related
via the Rhizoma MCP). To also index scenes (`fathom_index_scene`), switch
`FATHOM_RHIZOMA_PROVIDER` to `cli` — the Rhizoma MCP exposes no write tool,
so indexing goes through `rhiz remember` — and set `FATHOM_RHIZOMA_STORE` to
the canonical store path.

Detection is deny-by-default: no provider configured (enable flag absent or
not truthy) means no provider, and the memory tools answer the typed
`integration_unavailable` — everything else works unchanged. When enabled,
the configured provider's binary presence is checked without crashing (an
absolute path is checked directly; a bare name resolves through `PATH`); a
missing binary resolves to a typed unavailable reason, never a crash.

### Typed degradation codes

- `integration_unavailable` — no memory provider is configured (the enable
  flag is absent or not truthy, or the configured binary was not detected).
  The tool's own error message names the required variables and the provider
  kind, so the misconfiguration is discoverable from the message.
- `provider_unsupported` — the configured provider kind cannot answer the
  operation: the MCP kind cannot index (the Rhizoma MCP has no write tool);
  the CLI kind cannot answer `related` (the `rhiz` CLI has no `find_related`
  verb).
- `provider_error` — the provider refused or failed (the transport worked).
  The provider-side vocabulary also includes `provider_unavailable` and
  `provider_usage`.

## Library integration

The public API is exported from `core/src/index.ts` (package entry
`@fathom/core`). Minimal example — build a scene, validate it, persist it
atomically (all names verified against the barrel export):

```ts
import {
  createScene, addElement, setVisual,
  validateScene, formatValidationErrors,
  saveScene, getScene,
} from "@fathom/core";

// 1. Build (builders are pure: they never mutate the input).
let scene = createScene("page:my-canvas");
scene = addElement(scene, "nodes", {
  semantic_type: "concept",
  title: "Data model",
  key: "A1",
  provenance: { kind: "human", origin: "operator" },
});
const elementId = scene.semantic_layer.nodes[0].id;
scene = setVisual(scene, elementId, { shape: "rectangle", x: 40, y: 40, w: 160, h: 80 });

// 2. Validate against the frozen contract (schema only; the store adds
//    referential integrity on write).
const result = validateScene(scene);
if (!result.valid) console.error(formatValidationErrors(result.errors));

// 3. Persist atomically under a lock (validate-before-write).
saveScene("./scenes", scene);
const loaded = getScene("./scenes", "page:my-canvas");
```

For large scenes, `buildSceneBulk({ space_id, elements, relations })` assembles
a valid scene from descriptor arrays in a single O(N) pass with one finalize
gate — the pure builders are O(scene) per operation by the frozen contract
(structuredClone purity + whole-scene validation), so bulk construction through
them is O(N²) total. The board document (`board.json`) is managed with
`createBoard`/`getBoard`/`saveBoard`/`updateBoard`; the full API surface is
documented in [`core/README.md`](core/README.md) («Public API»).

## Agent creation tutorial

The core contract is **agent actions as proposals**: an agent never writes
scene content directly. A proposal is registered `pending` with a
human-readable preview; only a human decision (`accepted` / `modified` /
`rejected`) applies the change (ADR 0005 — pending never mutates content).
The minimal flow over the MCP surface:

1. **Register your agent as a harness adapter** — `_adapter_add` with
   `adapter_id` (`adp:<slug>`), `kind` (`mcp`, `acp`, `a2a`, `http`, `cli` or
   `sdk`), `endpoint`, `owner`, `permissions` and optional `credential_ref`
   (an indirect reference — `env:`, `keychain:`, `vault:` or `file:` — never
   the secret itself).
2. **Open a work session** — `_session_open` with `adapter_id`,
   `originating_space_id`, `scope_keys[]` (stable element keys) and `goal`.
   The session snapshots the adapter and builds a bounded semantic agent
   context (never geometry, styles, viewport or secrets; secret-shaped material
   is redacted under policy `no_secrets_inv_08`). Transition it with
   `_session_update` (`requested` → `running` → `completed`/`failed`/`cancelled`).
3. **Propose changes** — `_scene_propose` with `space_id`, `change_kind`,
   `target`, `preview`, `origin` and a `payload` validated against the
   change-kind schema at the server boundary (malformed payload →
   `invalid_payload`, scene unchanged). Proposals can be grouped into batches
   (`batch_id`, decided as one unit) and carry candidate sets (`variants`,
   2..5 entries — an accepted/modified decision must then carry
   `selected_variant`).
4. **A human decides** — `_proposal_decide` with `space_id`, `proposal_id`,
   `outcome`, `actor` and optional `rationale`/`patch`/`selected_variant`.
   `accepted`/`modified` apply the change; `rejected` leaves the scene
   unchanged. The runtime cannot verify human vs agent identity (documented
   limitation — `actor` is a non-empty string).

Supporting channels: the human decision queue is `_inbox_list` (pending
proposals, awaiting-input questions, returned results, open high-severity
events); the agent can ask a question mid-session via `_session_question` and
the human answers via `_session_answer` (the session moves to `awaiting_input`
and back); the human can steer a running session with `_session_steer`.
Results of a session are recorded with `_result_record` and decided with
`_result_decide` — a result never mutates the design; design integration still
goes through an accepted proposal.

## Extension guide: adding a consumer (renderer)

The JSON scene contract (`core/schema/scene.schema.json`) is the **only**
coupling point between the core and any canvas/renderer:

- A consumer **reads the scene JSON** (resource `fathom://scene/{space_id}`,
  tool `_scene_get`, or the library's `getScene`) and **owns all visual
  state**, including the opaque `style` payload (`visual_element.style` is a
  bare `object` in the schema — the core never interprets renderer state).
- A renderer is **swappable** by consuming the same contract: any canvas that
  reads the scene JSON and writes `visual_layer` through `setVisual` can be
  replaced by another without touching the core. The reference implementation
  lives in [`renderer/`](renderer/README.md) — dependency-free vanilla JS,
  kept outside `core/src`.
- The core **never imports renderer/DOM APIs**. This is enforced, not just
  documented: `core/test/contract/v013-decoupling.test.ts` parses every `.ts`
  file under `core/src` with the TypeScript AST and fails on any renderer/DOM
  identifier or import specifier (exact matching — prose and near-miss names
  like `windowStart` never trip it), and pins the schema's `style` field as an
  opaque object.

To add a consumer: consume the JSON contract (read scenes, write visual state
through the library's `setVisual` or your own store path), keep it outside
`core/src`, and keep the core renderer-agnostic. Do not add renderer imports
to the core — the decoupling test will fail.

## Contract migrations

**Scene contract history** (`schema_version`): `0.1.0` → `0.2.0` (hierarchical
exploration spaces and harness session contract on the board, qualified
cross-space lineage references, `derive_space`/`discard_branch` change kinds) →
`0.3.0` (proposal batches, candidate-set variants, comment → proposal) →
`0.4.0` (typed relation layer) → `0.5.0` (provenance traces) → **`0.6.0`**
(crystallization with evidence — current). **Board contract**: `0.2.0` →
**`0.3.0`** (current).

**Upgrade on read**: `getScene` lifts a stored `0.1.0`–`0.5.0` scene to `0.6.0`
on read; writes always store `0.6.0`. `upgradeScene`/`upgradeBoard` are
exported for direct use (`upgradeBoard` lifts a stored `0.2.0` board to
`0.3.0`). A stored scene at any version remains readable forever.

**Additive-only policy**: every contract addition is an optional field —
stored scenes and boards stay valid without migration. Lifts never backfill
(documented choice): the `0.4.0 → 0.5.0` lift is the version bump alone
(provenance traces are not backfilled — absence is the honest anchor for
pre-provenance content), and the `0.5.0 → 0.6.0` lift likewise (absence of a
crystallization record IS the uncrystallized draft state). Readers treat a
missing field as empty/absent, never as a stored guess.

## Releasing / distribution

`@fathom/core` is distributed from this repository via npm. The release
procedure — version bump, CHANGELOG cut, the manual-dispatch release workflow
(`.github/workflows/release.yml`), the `NPM_TOKEN` secret, provenance and
`--access public` — is documented in [`RELEASING.md`](RELEASING.md). Nothing
publishes automatically: the release workflow is `workflow_dispatch`-only and
publishing is a human decision.

## Compatibility guarantees

- **Node.js >= 22** (`core/package.json` `engines`; developed and CI-tested on
  22.x).
- **Linux, macOS and Windows.** The lock-based store is hardened for Windows
  transient errors (bounded EPERM/EBUSY/EACCES retries, delete-pending `mkdir`
  handling, trash sweep), pinned by `core/test/contract/v020-lock-stress.test.ts`.
  The CI matrix (`.github/workflows/ci.yml`) runs `ubuntu-latest` + `macos-latest`
  as the gating signal and collects Windows evidence through a non-blocking
  `windows-latest` job (`continue-on-error: true`) pending full portability
  validation — Windows is not a gating CI signal yet.
- **Frozen 41-tool MCP surface.** The tool names, input properties and
  contract hints are frozen and pinned by an explicit count assertion in
  `core/mcp/server.test.ts` (the surface grew 21 → 41 across versions; every
  addition was additive — the frozen tools keep their exact shape).
- **Versioning.** The package follows Semantic Versioning with a Keep a
  Changelog format (`CHANGELOG.md`); the public version sequence is `0.1.0` →
  `0.1.1` → `0.1.2` (current). The `v0.x` labels used in code comments, tests and design
  records are internal iteration labels, not public releases (see the
  «Internal version mapping» note in `CHANGELOG.md`). The scene contract
  (`0.6.0`) and board contract (`0.3.0`) version independently of the package
  version.