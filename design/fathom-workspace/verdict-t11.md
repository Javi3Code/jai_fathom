# Verdict — FATHOM Instrumento Hiper Ágil (T11)

Las puertas 1–3 del frente corrieron y están verdes en las tres rondas. La puerta 1 del gateway
design-full (índice de capacidades vigente) falla por un índice desactualizado preexistente en el
workspace de diseño de `ai_suite`; ese fallo se registra en Gateway surfaces y no se tocó desde
este repositorio.

Route: ui-web — contract design/ui_design_agents/AGENTS.md — deliverable
design/fathom-workspace/13-instrumento-agil.html, 14-estados.html (+ index.html actualizado,
DESIGN.md, design.json, brief-t11.md)

Fecha: 2026-12-20. Rondas: 3 (ronda 1 sobre la primera construcción completa con las tres puertas
verdes; una pasada de pulido antes de cerrar la ronda 1 corrigió los defectos listados bajo
Convergence; las rondas 2 y 3 sin cambio de código midieron números idénticos y registros
estáticos byte a byte idénticos: convergido). Superficie de escritura de esta ejecución: `design/`
de `jai_fathom` (declarada por el humano para T4 y repetida para T5, T6, T8, T10 y T11). `docs/` y
`odd/` no se tocaron, así que la entrada al Log ODD de `odd/tasks/fathom-fundamentos.md` se rehúsa
y se reporta, no se ejecuta. No se hizo ningún commit (instruido no hacer commit). No se añadió
ningún activo, fuente, imagen, librería o llamada de red de terceros; `LICENSE` y
`THIRD_PARTY_NOTICES.md` en la raíz del repositorio no se modificaron. No se arrancó ni cambió
ningún servidor de modelos: se observó un listener en `127.0.0.1:8000` (omlx nativo, PID 14921)
con `lsof`.

## Tesis de la dirección: Instrumento Hiper Ágil

El instrumento de tres niveles se queda y el teclado se vuelve la puerta principal. El lienzo
sigue siendo la interfaz: grafito (#0B0E13), un acento jade sereno (#5AC8B0), violeta (#8F7CFF)
reservado a lo único que espera una decisión, las claves cortas A1/H1/P1 y la misma puerta
violeta de decisión. Lo que T11 añade es la capa hiper ágil: la paleta de comandos Cmd+K lo
contiene todo (prompt, voz y mano como filas con su atajo inline), el modelo de dos teclas sobre
la selección (Enter = acción primaria, Cmd+K = panel secundario), la respuesta quick AI inline que
una tecla promueve a panel de sesión, el stepper de revisión por elemento sobre el lote pendiente,
el scrubber de historial con una instantánea por lote, el drill-down al xspace con breadcrumb que
morfea, las tres alternativas fantasma desde la selección y el proceso visible: chips ambientales
por elemento, nodos y aristas en streaming mientras la sesión corre y presencia «2 harnesses
connected».

La disciplina de color se endurece para hacerlo posible: el violeta sigue siendo solo lo pendiente;
lo que corre (streaming, thinking) es la marca cálida `i-run`; lo aceptado es jade; lo fallido es
el gris apagado recuperable. El streaming nunca es violeta porque no espera decisión: corre. Los
chips ambientales nombran el estado con palabra además de color, así que el color nunca es el
único canal.

## Cómo aparece cada concepto hiper ágil en la interfaz

| Concepto (fuente del brief) | Dónde aparece | Qué se ve |
| --- | --- | --- |
| paleta Cmd+K como puerta principal (Linear; Raycast) | `13-instrumento-agil.html` marco 3, `14-estados.html` sección 1 | paleta flotante de 680 px con campo de búsqueda, grupos (sobre la selección, vista, canales), atajo inline en cada fila y fila de estado que cuenta lo visible; el filtro difuso escribes «tot» y la lista responde; prompt, voz y mano son filas dentro |
| modelo de dos teclas (Raycast) | `13-instrumento-agil.html` marco 1 selbar, `14-estados.html` sección 2 | sobre A2 seleccionado: `Enter` Lanzar sesión y `Cmd+K` Más acciones en la selbar; el panel secundario lista derivar xspace, proponer 3 alternativas, ramificar, abrir historial y copiar contexto, cada uno con su atajo |
| quick AI inline → panel (Heptabase; Raycast Quick AI) | `13-instrumento-agil.html` marco 1, `14-estados.html` sección 3 | tarjeta fantasma violeta junto a A2: quién, resumen primero, una línea de evidencia y `Enter` para abrir sesión completa; al promoverse abre panel de sesión con pasos numerados, línea en streaming y Pedir cambios / Cerrar; el foco viaja al panel y vuelve al disparador |
| chips ambientales (LangChain ambient agents) | `13-instrumento-agil.html` marco 1, `14-estados.html` sección 8 | cada caja porta su chip: `done` (A1, A2, H1), `thinking` (A3), `pending` (A5, A6), `streaming` (A4), `failed` dibujado en la galería; el chip acompaña a la etiqueta de tipo y nunca rellena la forma del nodo |
| stepper de revisión por elemento (Cursor review bar) | `13-instrumento-agil.html` marco 1, `14-estados.html` sección 4 | barra anclada bajo el lote: contador «1 de 2», elemento actual y `Deshacer` / `Conservar` / `Revisar siguiente`; conservar marca el fantasma como conservado (anillo jade, estilo normal) y avanza; al terminar, «Lote revisado» |
| scrubber de historial (Figma version history) | `13-instrumento-agil.html` fila de historial, `14-estados.html` sección 5 | instantáneas v1…v4 nombradas por lote, una por lote de propuesta; viajar a v2 dice «mirando v2 · lote Flow · el diseño no cambia»: mirar nunca escribe |
| drill-down con breadcrumb morph (View Transitions) | `13-instrumento-agil.html` marco 2, `14-estados.html` sección 6 | breadcrumb `Checkout architecture › xspace:checkout-v2`; el segmento del padre es la puerta de vuelta y morfea (transform/opacity 180 ms, sin librerías); el hijo declara su linaje y el rail frío recuerda que el diseño principal no cambia |
| tres alternativas fantasma (Napkin; Eraser) | `13-instrumento-agil.html` marco 2, `14-estados.html` sección 7 | tres hermanas fantasma bajo la descomposición: elegir una la devuelve a estilo normal con anillo de acento y atenúa las otras; la barra de consolidación nombra la elegida; la salida se lee como diff por elemento, no como transcripción |
| proceso visible y presencia (Miro Sidekicks; Excalidraw/Whimsical MCP; Vercel AI SDK; tldraw Make Real) | `13-instrumento-agil.html` marcos 1 y 3, `14-estados.html` sección 8 | la sesión #07 escribe A4 en streaming (contorno cálido punteado, arista punteada, chip `streaming`); la presencia «2 harnesses connected» es ambiental en la fila superior; el parche vuelve al lienzo como lote en revisión, no como chat |

## Simplificación versus 10/11 (T10)

| Superficie en 10/11 | En 13 / 14 | Efecto |
| --- | --- | --- |
| la píldora flotante era la única entrada de teclado | la paleta Cmd+K es la puerta principal y la píldora vive dentro de ella | una sola superficie de teclado; el lienzo no gana chrome |
| la selbar listaba acciones con iconos | la selbar muestra el modelo de dos teclas con atajos inline | dos teclas enseñan toda la superficie de acciones |
| el resultado de una sesión vivía en la superficie de ejecución | la respuesta quick AI vive inline sobre el elemento y se promueve con una tecla | el resumen llega donde está la mirada; el detalle se abre bajo demanda |
| el lote pendiente se aceptaba o rechazaba entero | stepper por elemento: Deshacer, Conservar, Revisar siguiente | la revisión escala con el tamaño del lote |
| el historial era una mención («Time Travel») | scrubber de instantáneas con una por lote y estado «mirando» | el viaje en el tiempo es una superficie, no una promesa |
| el xspace hijo se alcanzaba desde la selbar | drill-down con breadcrumb morph y vuelta morfeada | la profundidad espacial se navega sin cortar la vista |
| las alternativas vivían como ramas del espacio hijo | tres hermanos fantasma desde la selección: elegir y editar | generar, comparar y elegir en el propio lienzo |
| el proceso del agente era invisible hasta el resultado | chips ambientales, nodos en streaming y presencia de harnesses | el proceso se ve mientras ocurre, resumen primero |

## Entregable

- `13-instrumento-agil.html` — tres marcos de 1440x900: (1) «Checkout architecture» en sesión con
  claves, chips ambientales, sesión #07 en streaming sobre A4, lote Architect en revisión por
  elemento, scrubber de historial, selbar de dos teclas, quick AI inline promovible a panel y la
  píldora con prompt por clave; (2) drill-down a `xspace:checkout-v2` con breadcrumb, descomposición
  C1/C2/C3/H2, tres alternativas fantasma elegibles y la barra de consolidación violeta; (3) la
  paleta Cmd+K abierta con filtro difuso en vivo más tres cajas del modelo de teclado.
- `14-estados.html` — galería de ocho estados en el lenguaje del instrumento: paleta abierta,
  selección con panel secundario, quick AI inline y panel promovido, stepper de revisión, scrubber
  de historial, drill-down con breadcrumb, alternativas fantasma y chips ambientales con presencia.
- `index.html` — entrada actualizada: las dos tarjetas T11 primero, «Qué añade T11 frente a T10»,
  10/11/12 como evidencia previa de T10 y 08/09/06/07/04/05/01–03 como evidencia anterior, y una
  caja nueva de leyenda para chips ambientales y presencia.
- `DESIGN.md` — extendido, aditivo: 1 color (`h-palette`), 17 componentes (`h-palette`,
  `h-palette-item`, `h-palette-item-selected`, `h-kbd-hint`, `h-ambient-chip`,
  `h-ambient-thinking`, `h-ambient-done`, `h-ambient-pending`, `h-ambient-failed`, `h-stream-node`,
  `h-presence-chip`, `h-review-stepper`, `h-scrubber`, `h-breadcrumb`, `h-inline-ghost`,
  `h-session-panel`, `h-alt-sibling`) y prosa del Instrumento Hiper Ágil en Overview, Colors,
  Typography, Layout, Elevation & Depth, Shapes, Components y Do's and Don'ts. Las familias `d1`
  a `f` y toda la familia `i` de T8/T10 quedan intactas.
- `design.json` — manifiesto actualizado: 13 y 14 primero como dirección recomendada; 10/11/12
  marcados como evidencia previa T10; 08/09 y anteriores conservados.
- `brief-t11.md` — brief de esta iteración con la tabla de patrones absorbidos (fuentes del brief
  humano) y la tabla de simplificación versus T10.
- `gates/t11-round-1/` … `gates/t11-round-3/` — registros crudos por ronda (lint + diff de
  contrato, check-design + legacy-scan, JSON vivo de la puerta 3 y tres PNG; la ronda 1 lleva
  además la observación de interacción guionizada).
- `gates/t11-gateway/` — superficies crudas del gateway (registros de puertas, declaración,
  registros de compose).
- Los tableros 01–12, sus registros T4/T5/T6/T8/T10, `brief.md`, `brief-t5.md`, `brief-t6.md`,
  `brief-t8.md`, `brief-t10.md`, `verdict.md`, `verdict-t5.md`, `verdict-t6.md`, `verdict-t8.md`,
  `verdict-t10.md`, `layout.json` y los directorios `gates/` anteriores quedan intactos.

## Checks executed

Los controles de ruido se mantuvieron constantes entre las tres rondas: Lighthouse `device:
desktop`, viewport `1280x720`, `includePreservedMessages: false`, `lighthouse_audit` `mode:
"snapshot"`; puerta 3 conducida por `chrome-devtools-mcp@1.15.0` (bin de la caché npx) por stdio
desde un script scratch en el TMPDIR de la sesión contra un servidor estático node local en
`127.0.0.1`. Los tableros 01–12 son evidencia inalterada; se escanean con las puertas 1 y 2 (15
ficheros HTML) pero la puerta 3 viva solo midió las tres páginas de esta iteración (`index.html`,
`13-instrumento-agil.html`, `14-estados.html`).

### Gate 1 — contrato (`script`)

- `npx -y @google/design.md@0.4.0 lint DESIGN.md` → exit 0 en las tres rondas; `summary.errors` 0,
  `warnings` 0, `infos` 1 (`token-summary`: 102 colores, 18 escalas tipográficas, 8 niveles de
  redondeo, 4 tokens de espaciado, 121 componentes). Registro:
  `gates/t11-round-N/gate-1-contract-lint.json`.
- `npx -y @google/design.md@0.4.0 diff <DESIGN.md T10> <DESIGN.md actual>` → exit 0;
  `regression: false`; `tokens.colors` añadidos 1 (`h-palette`), eliminados 0, modificados 0;
  `tokens.components` añadidos 17, eliminados 0, modificados 0; `tokens.typography` 0/0/0;
  `tokens.rounded` 0/0/0; `tokens.spacing` 0/0/0. El documento previo es el `DESIGN.md` de T10
  comprometido en b002f7f, copiado al scratch de la sesión antes de editar. Registro:
  `gates/t11-round-N/gate-1-contract-diff.json`.

### Gate 2 — estática (`script`)

- `node design/ui_design_agents/scripts/check-design.mjs . --json` (ejecutado desde el directorio
  del entregable) → exit 0 en las tres rondas; `scannedFileCount` 15, `ruleCount` 19, findings 0
  (error 0, warning 0, info 0). Registro: `gates/t11-round-N/gate-2-check-design.json`.
- `npx -y modern-web-guidance@1.0.4 legacy-scan index.html 01-mesa-de-trabajo.html
  02-doble-capa.html 03-escenario.html 04-espacio.html 05-estados.html 06-futuro.html
  07-estados.html 08-lienzo.html 09-estados.html 10-espacios.html 11-sesiones.html 12-estados.html
  13-instrumento-agil.html 14-estados.html --json` → exit 0; `scannedFileCount` 15,
  `activeRuleCount` 52, `activeGuideCount` 38, `totalFindings` 0; 0 confirmados tras triaje (lista
  cruda vacía). Registro: `gates/t11-round-N/gate-2-legacy-scan.json`.

### Gate 3 — navegador vivo (`headless`)

Herramienta: `chrome-devtools-mcp@1.15.0`, flags `--headless --isolated --viewport 1280x720
--experimentalStructuredContent --no-usage-statistics`, conducida por stdio desde un script
scratch en el TMPDIR de la sesión; páginas servidas desde un servidor estático node local en
`127.0.0.1` (puerto efímero). Llamadas por página: `new_page`, `list_pages`, `lighthouse_audit`,
`list_console_messages` `types:["issue"]`, `evaluate_script` (inputs huérfanos, contraste,
globales, objetivos táctiles, desbordes, movimiento + opacidad del h1 + tamaños de tipo, recuentos
de diálogo y encabezados), `take_snapshot`, `take_screenshot`, `press_key` Tab y Shift+Tab.
Registros crudos: `gates/t11-round-N/gate-3/gate-3-live.json`; capturas en
`gates/t11-round-N/gate-3/`.

Las tres rondas midieron los mismos números:

| página | Lighthouse acc / bp / seo / agentic | pasadas / fallidas | issues | inputs huérfanos | contraste medido | ratio mín | objetivos | bajo 48x48 | desbordes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| index.html | 100 / 100 / 100 / 100 | 26 / 0 | 0 | 0 de 0 | 15 | 6.96:1 | 14 | 0 | 0 |
| 13-instrumento-agil.html | 100 / 100 / 100 / 100 | 31 / 0 | 0 | 0 de 2 | 55 | 5.84:1 | 37 | 0 | 0 |
| 14-estados.html | 100 / 100 / 100 / 100 | 30 / 0 | 0 | 0 de 0 | 60 | 5.22:1 | 19 | 0 | 0 |

Globales en las tres páginas en todas las rondas: `lang: "es"`, título presente, viewport
`width=device-width, initial-scale=1` (sin `user-scalable=no`), bloque
`prefers-reduced-motion` presente. Desbordamiento de documento 0 px y desbordes de contenedor 0 en
las tres páginas. Animaciones infinitas 0, opacidad del h1 1. Tamaños de tipo computados en las
tres páginas: `[13, 15, 20, 32]` px; 0 elementos bajo 13 px con texto. Diálogos por página: 0
(index), 1 (13, el panel de sesión promovido `role="dialog" aria-modal`), 0 (14). Encabezados por
página: 32 (index), 8 (13), 9 (14).

El contraste es el snippet simplificado de pares planos (color computado contra el fondo pintado
más cercano). Los ratios son válidos para los pares planos que leyó; ignora degradados,
transparencias e imágenes de fondo, y lee el CSS `color`, no el `fill` de SVG, así que el contraste
de relleno del texto SVG (nombres de nodo, chips de clave, etiquetas de tipo, chips ambientales
dentro de diagramas) no lo mide. Toda superficie de texto DOM de las tres páginas es plana; el
lienzo lleva una retícula de puntos radial y el halo del fantasma y el límite punteado pendiente
son formas translúcidas sin texto DOM encima. El ratio mínimo medido, 5.22:1, es el chip `failed`
sobre la superficie well en `14-estados.html`; en `13-instrumento-agil.html` el mínimo es 5.84:1
(el botón `Abrir sesión completa`, tinta oscura sobre violeta pendiente).

Pulsación de Tab (una por página, desde el snapshot): index aterrizó en el enlace «Ver instrumento
hiper ágil →» (hacia `13-instrumento-agil.html`); 13 y 14 aterrizaron en el enlace de vuelta
«FATHOM · direcciones» (hacia `index.html`). Una pulsación Shift+Tab desde ahí no produjo marcador
de foco en el snapshot; no se recorrió un ciclo completo hacia adelante.

Al cargar cada página el servidor local registró un 404 de `/favicon.ico` (el servidor scratch no
sirve favicon); el canal de issues de consola (`list_console_messages types:["issue"]`) devolvió
«no console messages found» en las tres páginas en las tres rondas.

### Checks `headless` nombrados — registrados como no aplicables / unproven, nunca como pass

- `headless:modal-focus-trap` — `13-instrumento-agil.html` contiene un diálogo (`role="dialog"
  aria-modal`, el panel de sesión promovido): F = 1. La trampa de foco se observó de forma
  guionizada (abrir mueve el foco al botón «Cerrar panel de sesión»; Esc y Cerrar devuelven el
  foco al disparador `data-promote`), pero no se paseó un ciclo completo de Tab dentro del
  diálogo. Estado: observado parcialmente, `unproven` como trampa completa; no se fabricó un pass.
- `headless:shift-tab-reverse-walk` — no existe secuencia completa hacia adelante sobre el diálogo
  que recorrer en reversa; una pulsación Shift+Tab por página sin marcador de foco. No aplicable.
- `headless:capture-gate` — no existe shader, fondo animado ni escena 3D; el recuento de
  animaciones infinitas en reposo es 0 en las tres páginas. La entrada `stage-in` de 200 ms de los
  fantasmas y las transiciones de 180 ms (`transform`/`opacity` en rails, alternativas, stepper y
  breadcrumb) quedan fuera del muestreo de movimiento y se declaran como propuesta en
  `DESIGN.md`. Estado `unproven`, no pass.

### Observación de interacción (evaluación propia, no es una puerta)

Con `13-instrumento-agil.html` abierto en el mismo navegador, clics guionizados seguidos de lectura
de estado (`gates/t11-round-1/gate-3/observation-interaction.json`):

- stepper: inicial «1 de 2» con A5 como actual; `Conservar` → «2 de 2» con A5 `is-kept`; segundo
  `Conservar` → «Lote revisado: A5 y A6 conservados uno a uno…» con A6 `is-kept`; `Deshacer` →
  A6 pierde `is-kept` y el contador vuelve a «2 de 2» (A6 actual de nuevo).
- promover: `Abrir sesión completa` → panel visible, scrim visible, foco en «Cerrar panel de
  sesión»; Escape → panel oculto y foco de vuelta en el disparador.
- scrubber: clic en v2 → etiqueta «mirando v2 · lote Flow · el diseño no cambia» y `aria-pressed`
  en v2.
- paleta: escribir «tot» → 0 comandos visibles en el marco 3 (ninguna fila de ese marco contiene
  «tot») y la fila de estado cuenta «0 comandos visibles · para «tot»»; el filtro responde y el
  estado vacío existe.
- alternativas: elegir Alt 1 → `is-picked`, `data-alt-picked="true"` en el escenario y la barra de
  consolidación nombra «Alt 1 · Motor de reglas»; `Aceptar` consolidación → barra de decisión
  oculta, resultado visible con chip `incorporated`.
- consola tras las interacciones: 0 issues en ambas páginas. Esto es observación del script en
  línea, no una regla de ninguna puerta.

### Convergence

- **Construcción** (primera construcción completa): las tres puertas verdes en la ronda 1 tras la
  pasada de pulido.
- **Pasada de pulido** (antes de cerrar la ronda 1, no es una ronda de puerta aparte): la geometría
  del marco 1 se reacomodó para que la quick AI inline y la selbar no tapen claves ni títulos
  (P1 bajó a cy 365, la quick AI a top 34%, la selbar centrada bajo A2); la etiqueta visualmente
  oculta de la paleta pasó de `overflow:hidden` a `clip-path:inset(50%)` para no inflar el chequeo
  de desbordes de contenedor; `wire()` se guardó contra marcos sin stepper (el marco 2 lanza una
  TypeError que mataba los manejadores de alternativas y el filtro de la paleta); y `closePanel`
  devuelve el foco al disparador de promoción.
- **Ronda 1** (construcción final): las tres puertas verdes, sin findings bloqueantes, nada que
  triar.
- **Rondas 2 y 3** (sin cambio de código): los cuatro registros estáticos byte a byte idénticos
  entre rondas 1, 2 y 3 (`cmp` sobre `gate-1-contract-lint.json`, `gate-1-contract-diff.json`,
  `gate-2-check-design.json`, `gate-2-legacy-scan.json`); las métricas de la puerta 3 comparadas
  campo a campo (scores de categoría, auditorías pasadas/fallidas, issues, inputs huérfanos,
  contraste medido/falls/mínimo, globales, objetivos táctiles, desbordes, movimiento, diálogos,
  encabezados) idénticas en las tres páginas y a la ronda 1. Test de convergencia cumplido.

## Judgement observations (nunca bloqueantes)

- El marco 1 es denso a propósito: es el instrumento en sesión. La jerarquía de lectura sigue
  siendo fantasma violeta → barra de decisión/stepper → claves; si el lote y la quick AI compiten,
  la quick AI gana por posición (junto a la selección) y el lote por color.
- La paleta como puerta principal deja la píldora como superficie secundaria dentro de ella; si el
  usuario espera la píldora visible siempre, esta dirección la esconde dentro del flujo de la
  paleta: es una decisión de carácter, no una medida.
- El breadcrumb «morfea» como intención declarada (transición de transform/opacity en los
  segmentos); la coreografía completa del morph entre vistas es judgement, y las puertas solo
  miden el estado en reposo.
- Los chips ambientales junto a la etiqueta de tipo añaden una fila de lectura por caja; si el
  lienzo principal se siente cargado, la capa semántica y los chips son interruptibles por
  separado en una implementación futura (hoy el chip es siempre visible por diseño).
- Si el violeta de la quick AI inline se confunde con el violeta del lote pendiente, la diferencia
  es de posición y de forma (tarjeta anclada a la selección vs zona punteada con barra); es una
  distinción de lectura, no de color.

## Outside any check

- Todo lo renderizado en un viewport distinto de 1280x720 (los tableros declaran 1440x900 en
  `design.json` y el marco está limitado a 1440 px); no se corrió pasada móvil 390x844.
- Estados de interacción más allá de la observación guionizada anterior: hover, focus-visible en
  cadenas completas, arrastre, edición de texto, los estados de voz como estados vivos, el morph
  completo del breadcrumb entre vistas, el ciclo completo de Tab dentro del diálogo promovido; los
  tableros son estáticos y los estados de puertas, sesiones y resultado están dibujados, no
  conectados a ningún motor.
- Contraste sobre la retícula de puntos radial, el halo translúcido del fantasma, el límite
  punteado pendiente, el scrim del panel promovido (translúcido plano) y cualquier capa compuesta;
  los ratios medidos son pares planos. El contraste de `fill` del texto SVG no lo lee el snippet:
  nombres de nodo, chips de clave, etiquetas de tipo, chips ambientales y kinds de arista dibujados
  dentro de SVG no se miden ahí.
- La escalada de contraste con `axe-core` no se corrió: su alcance es una página servida desde el
  workspace `design/ui_design_agents`; este entregable se sirve desde `jai_fathom`.
- Las reglas headless del catálogo que no son criterio de pass de la puerta 3: jerarquía de
  encabezados y orden DOM-versus-visual más allá de una Tab y un Shift+Tab por página; los cuatro
  tamaños de tipo computados por página (13, 15, 20, 32 px) se reportan, no se gatean.
- `headless:modal-focus-trap` (observado parcialmente, unproven como trampa completa),
  `headless:shift-tab-reverse-walk` (no aplicable), `headless:capture-gate` (unproven; ver arriba).
- Los doce tableros anteriores 01–12 no se volvieron a medir con la puerta viva en esta iteración.
- La intención de composición, la coreografía de movimiento (180 ms `transform`/`opacity` en rails,
  alternativas, stepper y breadcrumb; entrada `stage-in` de 200 ms de los fantasmas; medido solo
  asentado), el tono del copy, si los nombres ilustrativos de sesión y lote (`sesión #07`, `lote
  Architect`) son los placeholders correctos, y si la arquitectura de ejemplo (Checkout
  architecture) es la correcta: judgement únicamente.
- La investigación de patrones: las fuentes del brief humano (tldraw Make Real, Excalidraw+ MCP,
  Whimsical, Miro Sidekicks, Heptabase AI, Napkin, Eraser, Linear, Raycast, Cursor, Vercel AI SDK,
  Figma version history, View Transitions, LangChain ambient agents) se citan del brief y no se
  re-verificaron en vivo en esta sesión: no hay herramienta de red en esta ejecución. Los patrones
  se absorben como dirección de diseño, no como dependencias ni motores.
- Comportamiento de runtime real de FATHOM: motor, renderer, despacho de agentes, módulo de voz y
  TTS son decisiones abiertas (ADR 0006, ADR 0007); claves, espacios de exploración, sesiones y
  adaptadores son direcciones `Propuesto` (ADR 0009–0011) y no se implementaron ni probaron. No se
  arrancó ni cambió ningún servidor de modelos; el único listener en `127.0.0.1:8000` se observó
  solo con `lsof`.

## Gateway surfaces (design-full, ejecutado desde la raíz de diseño de ai_suite)

- `python3 .agents/skills/design-full/scripts/refresh_capability_index.py --check` → exit 1:
  "error: capability index is stale: design/.agents/skills/design-master/assets/capability-index.md
  differs from generated output". Preexistente en el workspace de diseño de ai_suite; esta
  ejecución no escribió allí nada. Puerta 1 del gateway `fail`. Registro:
  `gates/t11-gateway/gate-1.txt` y `gate-1.json`.
- `gateway_gates.py --run <scratch> --json` → puerta 1 `fail` (arriba), puerta 2 `pass`
  (`installer_regression.sh` exit 0), puerta 3 `headless` `pass` (`compose_stack.py --check` y
  `emit_agent.py --check` sobre la pila trivial generada; puntos ciegos
  `no-live-agent-model-dispatch`, `rendered-output-quality`, `front-procedure-correctness`),
  puerta 4 `judgement` `gate_unavailable` (sin observación humana registrada). Registros:
  `gates/t11-gateway/gate-1.json` … `gate-4.json` y `gateway-gates.json`.
- `compose_stack.py --self-check` → 1 de 3 casos pasa (`undeclared_second_front_refused`); 2 fallan
  (`valid_single_front`, `declared_cross_front`) con `E_UNRESOLVED_AXIS: declared path does not
  exist: design/video/runs/2026-12-15-studio-proof/verdict.md` (preexistente, ausente del workspace
  de diseño de ai_suite). Registro: `gates/t11-gateway/compose-self-check.txt`.
- Declaración de pila para este brief (`compose_stack.py --check --declaration <declaration>`): los
  ejes `{front}`, `{refs}`, `{roles/skills}` y `{gates}` resuelven; `{deliverable}` no:
  `error: E_UNRESOLVED_AXIS: declared path does not exist: design/fathom-workspace/verdict-t11.md`
  — el entregable se escribe en la superficie declarada por el humano (`design/` de `jai_fathom`),
  fuera de la raíz de diseño de ai_suite contra la que resuelve el índice. Eje bloqueado, declarado
  y no improvisado; registro: `gates/t11-gateway/compose-stack-declaration.txt`.
- `install_design_agent.sh --check` no se corrió: ninguna instalación de agente forma parte de este
  brief y `--install`/`--uninstall` requieren una decisión humana explícita.

## Files changed

- `design/fathom-workspace/13-instrumento-agil.html`: nuevo, tres marcos (checkout architecture en
  sesión con proceso visible y revisión por elemento; drill-down a xspace:checkout-v2 con
  alternativas; paleta Cmd+K y modelo de teclado), CSS/JS/SVG en línea.
- `design/fathom-workspace/14-estados.html`: nuevo, galería de ocho estados de la capa hiper ágil.
- `design/fathom-workspace/index.html`: entrada actualizada (T11 primero, qué añade frente a T10,
  T10 como evidencia previa, leyenda con chips ambientales).
- `design/fathom-workspace/DESIGN.md`: contrato aditivo (1 color, 17 componentes, prosa del
  Instrumento Hiper Ágil en ocho secciones).
- `design/fathom-workspace/design.json`: manifiesto actualizado con 13 y 14 primero.
- `design/fathom-workspace/brief-t11.md`: brief nuevo de esta iteración.
- `design/fathom-workspace/verdict-t11.md`: este verdict.
- `design/fathom-workspace/gates/t11-round-1/*`, `t11-round-2/*`, `t11-round-3/*`: lint, diff,
  check-design, legacy-scan, `gate-3/gate-3-live.json`, tres PNG por ronda y la
  `observation-interaction.json` de la ronda 1.
- `design/fathom-workspace/gates/t11-gateway/*`: registros de puertas del gateway, declaración y
  registros de compose.

Intactos: `docs/`, `odd/`, tableros 01–12, sus registros T4/T5/T6/T8/T10, `layout.json`, `LICENSE`,
`THIRD_PARTY_NOTICES.md`, el workspace de diseño de ai_suite.

Rehusado (declarado, no ejecutado): apéndice al Log ODD de `odd/tasks/fathom-fundamentos.md`;
commit; cualquier instalación, pago, descarga de modelos o segundo servidor de modelos;
`install_design_agent.sh --install`; apertura del canvas con la herramienta `gentle_design` (no
declarada en esta sesión; `/gentle:design open fathom-workspace` lo muestra).

Registry refresh still needed: no. Ningún frente, skill o contrato de ai_suite cambió; el índice de
capacidades desactualizado y la ruta `design/video/.../verdict.md` ausente observados en las
superficies del gateway son condiciones preexistentes del workspace de diseño de ai_suite, se
reportan y se dejan intactas.

## Report

```text
Route: ui-web — contract design/ui_design_agents/AGENTS.md — deliverable design/fathom-workspace/13-instrumento-agil.html, 14-estados.html
Checks executed:
- gate 1 contract (script): npx -y @google/design.md@0.4.0 lint DESIGN.md — 0 errors, 0 warnings, 1 info (102 colours, 18 typography scales, 8 rounding levels, 4 spacing tokens, 121 components)
- gate 1 contract (script): npx -y @google/design.md@0.4.0 diff <T10 DESIGN.md> DESIGN.md — regression false, colors +1/-0/~0, components +17/-0/~0, typography/rounded/spacing 0
- gate 2 static (script): node design/ui_design_agents/scripts/check-design.mjs . --json — scannedFileCount 15, ruleCount 19, findings 0
- gate 2 static (script): npx -y modern-web-guidance@1.0.4 legacy-scan <15 html> --json — scannedFileCount 15, activeRuleCount 52, totalFindings 0, 0 confirmed
- gate 3 live (headless): chrome-devtools-mcp@1.15.0, 1280x720, desktop, mode snapshot — index 100/100/100/100 26/0 audits 0 issues 0 of 0 orphaned 15 contrast min 6.96:1 14 targets 0 under 48; 13-instrumento-agil 100/100/100/100 31/0 0 issues 0 of 2 orphaned 55 contrast min 5.84:1 37 targets 0 under 48; 14-estados 100/100/100/100 30/0 0 issues 0 of 0 orphaned 60 contrast min 5.22:1 19 targets 0 under 48; 0 container overflows, 0 infinite animations, sizes [13,15,20,32], dialogs 0/1/0
- gate 3 named headless checks: headless:modal-focus-trap partially observed (1 dialog on 13, focus moves and returns, no full Tab cycle walked) unproven as full trap; headless:shift-tab-reverse-walk not applicable (no dialog sequence); headless:capture-gate unproven (0 infinite animations, no shader or 3D)
- gateway gate 1 (script): python3 .agents/skills/design-full/scripts/refresh_capability_index.py --check — exit 1, capability index stale (pre-existing in ai_suite)
- gateway gate 2 (script): bash .agents/skills/design-full/tests/installer_regression.sh — exit 0, pass
- gateway gate 3 (headless): compose_stack.py --check + emit_agent.py --check on the generated trivial stack — exit 0, pass, blind spots no-live-agent-model-dispatch, rendered-output-quality, front-procedure-correctness
- gateway gate 4 (judgement): human observation — gate_unavailable (not recorded)
Outside the checks:
- any viewport other than 1280x720 (no mobile 390x844 pass); contrast over the dot grid, halo, dashed boundary, scrim and composited layers; SVG text fill contrast; axe escalation; heading hierarchy and visual order beyond one Tab and one Shift+Tab per page; interaction states beyond the scripted observation; artboards 01–12 not re-measured live; the research sources were cited from the brief and not re-fetched live (no network tool this session); composition, choreography, copy tone and the illustrative session/batch names are judgement only; no runtime engine, keys, exploration space, session or adapter was implemented or tested (ADR 0006, 0007 open; ADR 0009–0011 Propuesto)
Files changed:
- design/fathom-workspace/13-instrumento-agil.html: new, hyper-agile instrument (3 frames)
- design/fathom-workspace/14-estados.html: new, eight-state gallery
- design/fathom-workspace/index.html: updated entry
- design/fathom-workspace/DESIGN.md: additive contract (1 colour, 17 components, prose)
- design/fathom-workspace/design.json: manifest updated
- design/fathom-workspace/brief-t11.md: new brief
- design/fathom-workspace/verdict-t11.md: this verdict
- design/fathom-workspace/gates/t11-round-1..3/*, gates/t11-gateway/*: raw gate records
Registry refresh still needed: no
```