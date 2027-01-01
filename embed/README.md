# FATHOM embed bridge

The Embed Protocol transport for host apps (ADR
[`0017-embed-protocol.md`](../docs/ai/adr/0017-embed-protocol.md), spec
[`docs/ai/design/embed-protocol.md`](../docs/ai/design/embed-protocol.md)): a
dedicated, dependency-free HTTP bridge (the `workspace/server.mjs` pattern —
Node `http`, zero dependencies, tsx against `core/src` with a `core/dist`
fallback) that lets host apps (Jai full agent, agentOs, PiP, …) embed FATHOM:
negotiated handshake, live SSE scene feed, scene reads, and the record-only
proposal flow. Additive only — it does not modify the workspace bridge, the
core public exports, or the frozen 41-tool MCP surface.

Two contracts coexist and never mix (spec §2.3): the **scene contract**
(`schema_version`, semantics, owned by the core) and the **embed contract**
(`embed_protocol_version` `0.1.0`, transport/feed/negotiation, negotiated in
the handshake). Negotiation is explicit or nothing: a handshake without a
declared `X-Fathom-Embed` version — or with a non-negotiable one — is rejected
with a typed error; there is no silent best-effort mode.

## Run

```sh
core/node_modules/.bin/tsx embed/server.mjs          # from the repo root (no build step)
# or, after `pnpm --dir core build`:
node embed/server.mjs
```

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `FATHOM_EMBED_PORT` | `4174` | Listen port (bind is `127.0.0.1` only — local-first, spec §5). An explicitly empty value falls back to the default with a warning, like the sibling vars. |
| `FATHOM_SCENES_DIR` | `./scenes` | Scenes directory (same resolution as the workspace bridge). |
| `FATHOM_EMBED_LEDGER_PATH` | `./embed/embed-ledger.json` | Proposal ledger file — the only document written from HTTP. |

## Routes

| Route | Method | What it does |
| --- | --- | --- |
| `/embed/handshake` | GET | Negotiates `embed_protocol_version` (request header `X-Fathom-Embed`; `400 embed_version_required` / `400 unsupported_embed_version`) and reports `scene_schema_version`, capabilities and `auth: "loopback-only"`. |
| `/embed/feed` | GET | SSE scene change feed (spec §2.2). Requires `X-Fathom-Embed` and `?space_id=…`; emits `ready` on subscribe, then `scene-updated` notifications (`space_id`, `schema_version`, `changed_at`) whenever the stored scene changes, plus `: heartbeat` comments. Read-only: the payload is a notification, never a write channel. Reconnect = re-subscribe (no replay; polling is the explicit fallback). |
| `/embed/scenes/:spaceId` | GET | The validated, upgrade-on-read scene via the core `getScene` (typed errors: `404 scene_not_found`, `400 invalid_input`, `422`/`500` otherwise). |
| `/embed/proposals` | POST | Creates a `pending` proposal via the core `proposeAction` (record-only) → `201 { proposal_id, status: "pending" }`. |
| `/embed/proposals/:id/decide` | POST | Records the human decision (`accepted`/`modified`/`rejected`, optional `selected_variant`/`patch`) via the core `decideProposal` → the decided proposal; `409 already_decided` on duplicates. |

Every request is Host/Origin-checked before routing: a non-loopback Host (or
non-loopback Origin) is rejected with `403 forbidden_host` — the DNS-rebinding
guard of the workspace bridge. Non-GET methods outside the two proposal POSTs
are rejected with `405 method_not_allowed`; unknown `/embed` routes `404`.

Feed teardown is accounted, not silent: an orderly client close and a
socket-level feed failure (e.g. a client RST) run the same cleanup but bump
distinct counters (`server.feedTeardownStats.closed` / `.errored`, with
lifetime totals `.closedTotal` / `.erroredTotal`), and the errored path logs
one sanitized line. The accounting is bounded: the live counters are NOT
monotonic — they wrap at `feedTeardownStatsCap` (validated: finite and >= 1,
else the default 1000) — while `.closedTotal` / `.erroredTotal` are the
monotonic lifetime source of truth; the socket-level teardown listener
attaches guaranteed (even when `res.socket` is null at setup or replaced
later), and the errored-path log line is capped per server with a single
summary line carrying the window's rate (error count + duration) — a feed
storm cannot flood stderr, and the warn budget re-arms after a quiet period
(`feedErrorWarnQuietMs`, default 60 s) so a recovering feed is never
permanently muted. Ledger
load diagnostics are bounded and sanitized: hostile `proposal_id`s are escaped
(they can never forge a log line) and per-entry warnings are capped with a
single summary line, so a corrupt ledger cannot flood stderr. Log-value
truncation is surrogate-safe (astral-plane characters are never cut in half)
and its suffix reports the emitted (escaped) length.

## Polling cost (the feed trade-off)

The SSE feed detects changes by **polling**: every tick (`feedPollMs`, default
1000 ms) and for **every subscriber**, the bridge re-reads the stored scene
through the core `getScene` and re-serializes it (`JSON.stringify`) to compare
against the last emitted baseline. The cost is therefore
`O(subscribers × scene size)` per poll interval — reads and serialization,
never writes. For the local-first, single-user target this is cheap and keeps
the feed trivially correct (the validated upgrade-on-read path is the single
source of truth; a degraded tick — deleted or mid-write scene — degrades
silently). A file-watcher upgrade (push-based change detection) would remove
the per-tick cost but is a later **additive** contract change: the feed
payload is a notification either way, and hosts that prefer explicit control
may use the polling fallback (`capabilities.feed: ["sse", "poll"]`) instead
of subscribing.

## Relation to the workspace bridge and ADR 0017

The workspace bridge (`workspace/server.mjs`) serves the browser viewer; this
bridge serves **host apps** over the same semantic core. The action face
mirrors the workspace write path exactly (ADR 0005): propose → preview →
human decision, record-only — the scene file stays byte-identical and the
embed ledger (`FATHOM_EMBED_LEDGER_PATH`, atomic writes, loaded on startup)
is the only document written from HTTP. The embed-specific additions are the
versioned handshake and the SSE feed (ADR 0017 decision 1/4).

## Tests

```sh
core/node_modules/.bin/tsx --test embed/test/embed-bridge.test.mjs embed/test/embed-bridge-probes.test.mjs embed/test/embed-bridge-hygiene2-boundaries.test.mjs
```

Contract tests (S3): handshake negotiation (match/mismatch/missing), SSE feed
emission on a scene change (isolated temp scenes dir), heartbeat + clean
teardown, proposal create→decide record-only semantics (scene byte-identical,
ledger durable across a restart), scene reads, and the loopback Host/Origin
guard.

Durable verifier probes (`embed-bridge-probes.test.mjs`, adopted from the
review handoff): the main-entry loopback bind (lsof when available; otherwise
the child's self-reported listen address — the ACTUAL bound address from
`server.address()`, labeled as a degraded check), malformed-body 400s with a
byte-identical scene (sha256), exactly-once feed emission, and ledger
durability across a restart with a rejected decision.

Boundary probes (`embed-bridge-hygiene2-boundaries.test.mjs`, adopted from
the review-f6e3dbd8392ae9b4 handoff): the `feedTeardownStatsCap = 1` boundary
(the live counter wraps on every increment) plus the stats shape pin, the
exact-cap no-summary boundary for the errored-warn budget, and the
`sanitizeLogValue` empty-cut / exact-cap boundaries.