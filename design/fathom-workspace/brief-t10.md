# Brief — FATHOM Instrumento, tres niveles (T10, S14, S13, S12, S8, S1)

Fifth design iteration for the same slug `fathom-workspace`. The T4 (`brief.md`), T5
(`brief-t5.md`), T6 (`brief-t6.md`) and T8 (`brief-t8.md`) briefs still hold for directions 01
to 09; they stay in place as evidence. This brief covers the new recommended artboards
`10-espacios.html`, `11-sesiones.html` and the restated state gallery `12-estados.html`, plus the
updated index, contract, manifest and gate records.

## Decision the interface must enable

Rethink the Instrumento direction (`08-lienzo.html`, `09-estados.html`) so the product evolution
delivered by T9 becomes visible and coherent in the interface — short element keys, hierarchical
exploration spaces with lineage and consolidation by accepted proposal, and pluggable Agent
Harness work sessions with partial context and human-reviewed results — without losing the
simple, modern, futuristic and agile character S12 asked for and without cluttering the main
canvas.

## User directive (verbatim, S14 / T10)

> Y replanteas design cuando vuelva

S12 still binds the character of the result:

> Puedes ser mucho más simplificado y MODERNO FUTURISTA AGIL
> Piensa en AGENTE, en HUMANO que quiere ver e iterar rapido, con features espectaculares

## Authority for the new concepts

`docs/ai/evolucion-espacios-y-harnesses.md` (§0–§9), `docs/ai/ontologia-fathom.md` (13 entities,
key grammar `^[A-Z]{1,2}[0-9]{1,4}$`, 13 relations, INV-01…INV-17, OQ-01…OQ-12) and the three
`Propuesto` ADRs 0009 (hierarchical exploration spaces), 0010 (stable element keys) and 0011
(pluggable agent harness adapters). All three ADRs are `Propuesto`; their rules are treated as
directions, never as shipped features, and the artboards say so in their notes.

## What that means, resolved into design decisions

| Evolution concept | Decision in `10-espacios.html`, `11-sesiones.html`, `12-estados.html` |
| --- | --- |
| short element keys (ADR 0010) | every box carries its short key beside the title (`A1 · Captura de contexto`, `A2 · Análisis del agente`, `H1 · Validación humana`, `P1 · Ejecución del proceso`); the key is a calm mono chip in the node corner using `i-key` on `i-key-bg`, never the accent; a ghost or child-proposed element carries its key chip in the pending ink; the key stays constant when the title changes |
| key-based conversation | the single pill carries key instructions verbatim: «Explícame el flujo A1 → A2 → H1», «Conecta A1 con A2», «Desarrolla la lógica interna de A2»; the `seen` line names the resolved scope (`A1, A2, H1 · flujo`); ambiguity asks instead of guessing (clave ambigua → preguntar) |
| exploration space, parent ↔ child (ADR 0009) | the child opens in its own canvas inside the same instrument frame: an exploration rail names the lineage (`exploración · derivada de A1, A2, H1`) and the way back (`← Volver al diseño`); the child decomposes `A2` into `A3`, `A4`, `H2` with the same node shapes, key chips and edges; the parent stays intact and shows a light dangling-exploration indicator (`↳ 1 exploración`) |
| alternatives, branches, discard and recover | branch chips `Alternativa A` / `Alternativa B` with verdict marks (`kept` / `discarded` / `promoted`), a `descartar` and `recuperar` control; discarding one branch leaves the parent and the sibling branch untouched |
| consolidation as a pending proposal | a violet consolidation decision bar at the foot of the child: `Consolidar en el diseño principal · A2 + H2 → A2`, with `Aceptar` / `Modificar` / `Rechazar`; on accept the parent element updates once and the child is marked `incorporated`; on reject nothing in the parent changes |
| harness selector and work sessions (ADR 0011) | a configurable adapter chip (`adaptador · local mcp`, `adaptador · equipo http`, each declared capacity and a `cambiar adaptador` control) is not tied to any product; a session launches from a selected box, set of boxes or flow |
| partial context | the launch surface shows a `Qué viaja / Qué no viaja` preview before the explicit `Lanzar sesión` action: selected keys plus semantic layer and relations travel; pixels, geometry, viewport and the rest of the canvas do not |
| session traceability and parallel sessions | session cards read `Sesión #01 → A2`, `#02 → A2 + A3`, `#03 → flujo A1 → A2 → A3`, each with its adapter snapshot and state (`requested` / `running` / `completed` / `failed` / `cancelled`), running side by side and cancellable |
| results return for review | a `returned` result card lists its class (`code`, `files`, `document`, `decision`, `report`) and the three human decisions `Aceptar` / `Pedir cambios` / `Descartar`; an accepted result becomes an integration proposal on the design element (violet ghost) that still needs its own acceptance |
| three levels visibly distinct | `Diseño`, `Exploración` and `Ejecución` carry their own level mark: the design canvas is the graphite instrument at rest; the exploration space carries the cool `i-explore` rail and lineage; the execution surface carries the warm `i-run` rail and a one-line invariant (`el diseño no cambia hasta que aceptes`). Designing or exploring never launches work; executing never mutates the design |
| keep it simple and agile | the main canvas of 08 stays the calm instrument: page chip, semantic toggle, single pill, ghost and one decision. Keys add one small mono label per box; exploration and execution unfold in their own spaces and states, entered through one contextual action (`Explorar`, `Lanzar sesión`) next to the selection |

## Audience

The human who thinks and designs, and the specialised agents that propose changes on the same
canvas (Architect, Flow, Research, Brainstorm, Critic, Builder, Facilitator). Product copy in
Spanish; identifiers and state names as `docs/ai/ontologia-fathom.md` writes them (`open`,
`closed`, `discarded`, `incorporated`, `requested`, `running`, `completed`, `failed`,
`cancelled`, `returned`, `accepted`, `changes_requested`, `kept`, `promoted`, `pending`,
`rejected`, `concept`, `task`, `component`, `system`, `generic`).

## Simplification versus 08 (T8)

| Surface in 08 (T8) | In 10 / 11 (T10) | Effect |
| --- | --- | --- |
| boxes carried a title and a semantic type label only | a short key chip joins the type label (`A1 · Captura de contexto`) | one small mono label, no chrome: the box is addressable in conversation |
| no exploration surface | one exploration rail + the child canvas in its own frame; the parent keeps only a line indicator `↳ 1 exploración` | depth lives in its own space; the main canvas does not grow a panel |
| no consolidation surface | one consolidation decision bar at the foot of the child, same violet pending + `Aceptar` / `Modificar` / `Rechazar` shape as 08 | the door back to the design is the same door the agent already uses |
| no execution surface | one execution surface with a harness adapter chip, a context preview and session cards; no permanent button on the main canvas | launching work is a separate level, never a side effect of drawing |
| `selbar` with three contextual actions | `selbar` gains `Explorar` and `Lanzar sesión` next to the existing actions, in the same bar | two entries, one place, only when something is selected |
| three-level model implied | one level mark per level (`diseño` / `exploración` / `ejecución`) carried by the rail colour and one mono word | the three levels read as three, never as one |

## Constraints

- Free stack, zero payment: no paid plan, billable key, metered MCP, generative API, model
  download or install. Self-contained HTML artboards only: inline CSS, JS and SVG; system font
  stacks; no network fetch, no CDN, no external font or image.
- One model server on this host: the native `sh.brew.omlx` job on `http://127.0.0.1:8000`; this
  run started no server and changed nothing about it.
- Write surface for this run: `design/fathom-workspace/` of `jai_fathom`. `docs/` and `odd/` stay
  untouched.
- Gates per round: contract (`@google/design.md@0.4.0` lint + diff against the T8 contract),
  static (`check-design.mjs` + `modern-web-guidance@1.0.4 legacy-scan`), live
  (`chrome-devtools-mcp@1.15.0`, viewport 1280x720, device desktop, `lighthouse_audit` mode
  snapshot).
- Iterate per round with measured numbers until two consecutive identical rounds; report what
  cannot converge.

## Non-goals

- No production implementation, no runtime engine, no code for the canvas, agent or interaction
  engine; ADR 0007 stays open.
- No closing of OQ-01…OQ-12: the adapter names in the artboards are illustrative placeholders and
  the reference adapter is OQ-08 (`Propuesto`).
- No edit outside `design/` of `jai_fathom`; the gentle-design ODD Log append to
  `odd/tasks/fathom-fundamentos.md` is refused and reported.
- No commit (instructed not to commit).
- No self-scored quality claim; measured numbers and what stays outside only.

## Sources the direction capitalises

- `docs/ai/evolucion-espacios-y-harnesses.md` (§0–§9), `docs/ai/ontologia-fathom.md`
- `docs/ai/adr/0009-hierarchical-exploration-spaces.md`, `0010-stable-element-keys.md`,
  `0011-pluggable-agent-harness-adapters.md` (all `Propuesto`)
- `docs/ai/product-vision.md`, `docs/ai/interaction-ux.md`, `docs/ai/technical-architecture.md`,
  `docs/ai/brd.md` §5–7, `docs/ai/design/*.md`
- Previous deliveries under this slug: `brief.md`, `brief-t5.md`, `brief-t6.md`, `brief-t8.md`,
  `DESIGN.md`, `verdict*.md`, directions 01 to 09
- Free-stack evidence (read-only): `research/design-agent-free-stack/conclusions.md`
