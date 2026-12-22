# Brief — FATHOM Instrumento Hiper Ágil (T11)

Sexta iteración de diseño del mismo slug `fathom-workspace`. Los briefs T4 (`brief.md`), T5
(`brief-t5.md`), T6 (`brief-t6.md`), T8 (`brief-t8.md`) y T10 (`brief-t10.md`) siguen en pie para
las direcciones 01 a 12; se conservan como evidencia. Este brief cubre los nuevos tableros
recomendados `13-instrumento-agil.html` y `14-estados.html`, más la entrada del índice, el
contrato, el manifiesto y los registros de puertas.

## Decisión que la interfaz debe habilitar

Convertir el Instrumento en tres niveles (`10-espacios.html`, `11-sesiones.html`) en un
instrumento **hiper ágil**: el teclado como puerta principal (paleta de comandos Cmd+K que
aloja prompt, voz y mano en una sola superficie), un modelo de dos teclas sobre la selección
(Enter = acción primaria, Cmd+K = panel de acciones secundarias), respuesta fantasma inline que
se promueve con una tecla a panel de sesión completa, revisión por elemento de cada lote de
cambios pendientes (stepper Undo / Keep / Review next), viaje en el tiempo por instantáneas
(una por lote de propuesta), drill-down espacial a un xspace hijo con breadcrumb que morfea,
generación de tres alternativas fantasma desde una selección, y el proceso visible: nodos y
aristas en streaming mientras una sesión corre, con presencia ambiental de los harnesses
conectados. Todo sin perder el ADN del instrumento: grafito oscuro, un acento jade, violeta
reservado a lo pendiente, claves cortas A1/H1/P1 y la misma puerta violeta de decisión.

## User directive (verbatim, T11)

> New FATHOM visual design iteration (T11 of the design series) [...] The new direction —
> «Instrumento Hiper Ágil» — keeps the Instrumento DNA (dark graphite, jade accent, violet
> ghost, keys A1/H1/P1) but adds the hyper-agile layer

S12 sigue ligando el carácter del resultado:

> Puedes ser mucho más simplificado y MODERNO FUTURISTA AGIL
> Piensa en AGENTE, en HUMANO que quiere ver e iterar rapido, con features espectaculares

## Investigación de patrones (fuentes del brief, absorbidas como dirección)

Exploración online de esta sesión según la lista de fuentes del brief humano; los patrones se
absorben como dirección de diseño, no como dependencias ni motores. Sin herramienta de red en
esta sesión: las fuentes se citan del brief y no se volvió a verificar su contenido en vivo
(declarado en el verdict).

| Fuente | Patrón absorbido | Dónde aparece en T11 |
| --- | --- | --- |
| tldraw computer / Make Real (computer.tldraw.com; tldraw.dev/blog/make-real-the-story-so-far) | canvas-as-workflow: sketch → artifact → annotate → re-prompt | el prompt de la píldora nombra claves y el resultado vuelve al lienzo como fantasma |
| Excalidraw+ MCP (plus.excalidraw.com/docs/mcp) y Whimsical BYO-agent (whimsical.com/ai) | agentes externos crean y editan el tablero por MCP | los harnesses conectados editan en streaming; el humano decide por lote |
| Miro Sidekicks (miro.com/ai/sidekicks) | «every step plays out on the canvas»: el proceso del agente visible en el lienzo | nodos y aristas fantasma en streaming mientras la sesión corre |
| Heptabase AI (wiki.heptabase.com/work-with-ai) | acciones AI al hover sobre cualquier tarjeta + chat con contexto | respuesta fantasma inline sobre el elemento seleccionado, resumen primero |
| Napkin (napkin.ai) | hover/select → Generate → elegir una de N variantes → editar todo | «Proponer 3 alternativas» desde la selección; elegir una y editar |
| Eraser diagram-as-code (docs.eraser.io/diagram-as-code) | la salida generada es un DSL estructurable y diferenciable | el lote de revisión se lee como diff por elemento, no como transcripción |
| Linear Cmd+K (interfacelineage.com/linear-keyboard-first-multiplayer) | paleta como puerta principal, atajos inline | paleta de comandos con atajos en la propia fila |
| Raycast (manual.raycast.com/ai/quick-ai; bearliu.com/blog/raycast-the-interaction-model) | dos teclas: Enter = acción primaria, Cmd+K = panel secundario; Quick AI inline → promover a ventana | modelo de dos teclas sobre la selección; inline ghost → panel de sesión con una tecla |
| Cursor review bar (ailearninghub.law.stanford.edu/cursor/review-the-code) | Undo / Keep / Review next file como stepper | stepper de revisión por elemento sobre el lote violeta |
| Vercel AI SDK generative UI (ai-sdk.dev/docs/ai-sdk-ui/generative-user-interfaces) | las propuestas fluyen como parches de escena vivos, no como transcripción de chat | el lote pendiente se dibuja como parche sobre el lienzo |
| Figma version history (help.figma.com/hc/en-us/articles/360038006754) | viaje en el tiempo: versiones nombradas, panear sobre una instantánea | scrubber de historial con una instantánea por lote de propuesta |
| View Transitions (developer.chrome.com/blog/view-transitions-in-2025) | la navegación espacial morfea el elemento padre, no corta | breadcrumb y drill-down al xspace con transición CSS/JS, sin librerías |
| LangChain ambient agents (langchain.com/blog/introducing-ambient-agents) | UI ambiental: resumen primero, preguntar solo cuando hace falta | chips ambientales por elemento (thinking / pending / done / failed) y presencia «2 harnesses connected» |

## Lo que significa, resuelto en decisiones de diseño

| Concepto hiper ágil | Decisión en `13-instrumento-agil.html` y `14-estados.html` |
| --- | --- |
| paleta de comandos como puerta principal (Cmd+K) | una paleta flotante con campo de búsqueda, lista difusa de las acciones que la vista actual permite, atajos inline en cada fila y los canales voz / mano / prompt dentro de la paleta: una sola superficie de teclado |
| modelo de dos teclas sobre la selección | sobre un elemento seleccionado: `Enter` lanza la acción primaria (sesión de harness sobre ese elemento) y `Cmd+K` abre el panel de acciones secundarias (derivar xspace, proponer 3 alternativas, ramificar, abrir historial, copiar contexto); la selbar muestra los dos atajos inline |
| quick AI inline → panel | respuesta fantasma inline sobre el elemento, resumen primero y una línea de evidencia; una tecla (`Enter` en la respuesta) la promueve a panel de sesión completo con sus pasos y su línea en streaming |
| chips ambientales por elemento | cada caja porta su chip de estado: `thinking` (cálido, sesión corriendo), `pending` (violeta, espera decisión), `done` (jade, aceptado), `failed` (apagado, recuperable); el chip acompaña a la etiqueta de tipo y nunca sustituye al acento |
| stepper de revisión por elemento | barra «Revisión de cambios · lote Architect · N de M» con `Deshacer` / `Conservar` / `Revisar siguiente` sobre el lote de fantasmas violeta; cada elemento del lote se conserva o se deshace uno a uno |
| scrubber de historial | fila de instantáneas `v1`…`v4` con nombre de lote; una instantánea por lote de propuesta; viajar a una instantánea no cambia el diseño, lo mira (Figma time travel) |
| drill-down espacial con breadcrumb morph | el xspace hijo (`xspace:checkout-v2`) abre con breadcrumb `Checkout architecture › xspace:checkout-v2`; la vuelta morfea el segmento del padre (transición CSS/JS de transform/opacity, sin librerías externas) |
| tres alternativas fantasma | desde la selección, «Proponer 3 alternativas» genera tres hermanos fantasma; `Elegir` vuelve una hermana a estilo normal con anillo de acento y el resto se atenúa; después se edita lo elegido |
| proceso visible y presencia | mientras la sesión corre, sus nodos y aristas aparecen en streaming (contorno punteado cálido, chip `streaming`); la fila superior porta la presencia ambiental «2 harnesses connected» con su punto cálido |

## Audiencia

La persona que piensa y diseña, y los agentes especializados (Architect, Flow, Research,
Brainstorm, Critic, Builder, Facilitator) más los harnesses conectados que proponen y ejecutan
sobre el mismo lienzo. Copy de producto en español; identificadores y nombres de estado como
`docs/ai/ontologia-fathom.md` los escribe (`pending`, `accepted`, `rejected`, `thinking`,
`done`, `failed`, `streaming`, `kept`, `discarded`, `promoted`, `concept`, `task`,
`component`, `system`, `generic`).

## Simplificación versus 10/11 (T10)

| Superficie en 10/11 (T10) | En 13 / 14 (T11) | Efecto |
| --- | --- | --- |
| la píldora flotante era la única entrada de teclado | la paleta Cmd+K es la puerta principal y la píldora vive dentro de ella (voz, mano y prompt como filas de la paleta) | una sola superficie de teclado; el lienzo no gana chrome |
| la selbar listaba acciones contextuales con iconos | la selbar muestra el modelo de dos teclas: `Enter` acción primaria, `Cmd+K` panel secundario | dos teclas enseñan toda la superficie de acciones |
| el resultado de una sesión vivía en la superficie de ejecución | la respuesta quick AI vive inline sobre el elemento y se promueve a panel con una tecla | el resumen llega donde está la mirada; el detalle se abre bajo demanda |
| el lote pendiente se aceptaba entero o se rechazaba entero | stepper por elemento: `Deshacer` / `Conservar` / `Revisar siguiente` | la revisión escala con el tamaño del lote |
| el historial era una mención («Time Travel») | scrubber de instantáneas con una por lote de propuesta | el viaje en el tiempo es una superficie, no una promesa |
| el xspace hijo se alcanzaba desde la selbar | drill-down con breadcrumb morph y vuelta morfeada | la profundidad espacial se navega sin cortar la vista |
| las alternativas vivían como ramas del espacio hijo | tres hermanos fantasma desde la selección, elegir y editar | generar, comparar y elegir en el propio lienzo |
| el proceso del agente era invisible hasta el resultado | nodos y aristas en streaming + chips ambientales + presencia de harnesses | el proceso se ve mientras ocurre, resumen primero |

## Restricciones

- Free stack, coste cero: sin plan de pago, sin clave facturada, sin MCP medido, sin API
  generativa, sin descarga de modelos ni instalaciones. Tableros HTML autocontenidos: CSS, JS y
  SVG en línea; pilas de fuentes de sistema; sin red, sin CDN, sin fuente ni imagen externa.
- Un solo servidor de modelos en este host: el trabajo nativo `sh.brew.omlx` en
  `http://127.0.0.1:8000`; esta ejecución no arrancó ningún servidor ni cambió nada sobre él.
- Superficie de escritura de esta ejecución: `design/fathom-workspace/` de `jai_fathom`.
  `docs/` y `odd/` quedan intactos.
- Puertas por ronda: contrato (`@google/design.md@0.4.0` lint + diff contra el contrato T10),
  estática (`check-design.mjs` + `modern-web-guidance@1.0.4 legacy-scan`), viva
  (`chrome-devtools-mcp@1.15.0`, viewport 1280x720, device desktop, modo `lighthouse_audit`
  snapshot).
- Iterar por rondas con números medidos hasta dos rondas idénticas consecutivas; reportar lo
  que no converja.

## No-objetivos

- Sin implementación de producción, sin motor de runtime ni código del lienzo, agente o motor
  de interacción; ADR 0007 queda abierto.
- Sin cerrar OQ-01…OQ-12: los nombres de adaptador y harness son placeholders ilustrativos y
  el adaptador de referencia es OQ-08 (`Propuesto`).
- Sin edición fuera de `design/` de `jai_fathom`; el apéndice al Log ODD de
  `odd/tasks/fathom-fundamentos.md` se rehúsa y se reporta.
- Sin commit (instruido no hacer commit).
- Sin auto-puntuación de calidad: solo números medidos y lo que queda fuera de ellos.

## Fuentes que capitaliza la dirección

- `docs/ai/evolucion-espacios-y-harnesses.md` (§0–§9), `docs/ai/ontologia-fathom.md`
- `docs/ai/adr/0009-hierarchical-exploration-spaces.md`, `0010-stable-element-keys.md`,
  `0011-pluggable-agent-harness-adapters.md` (todos `Propuesto`)
- `docs/ai/product-vision.md`, `docs/ai/interaction-ux.md`, `docs/ai/technical-architecture.md`
- Entregas anteriores bajo este slug: `brief.md`, `brief-t5.md`, `brief-t6.md`, `brief-t8.md`,
  `brief-t10.md`, `DESIGN.md`, `verdict*.md`, direcciones 01 a 12
- La lista de fuentes de investigación del brief humano (tabla de arriba), citada del brief y
  no re-verificada en vivo en esta sesión
- Free-stack evidence (read-only): `research/design-agent-free-stack/conclusions.md`