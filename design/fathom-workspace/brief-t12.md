# Brief — FATHOM Instrumento Ontológico (T12)

Séptima iteración de diseño del mismo slug `fathom-workspace`. Los briefs T4 (`brief.md`), T5
(`brief-t5.md`), T6 (`brief-t6.md`), T8 (`brief-t8.md`), T10 (`brief-t10.md`) y T11
(`brief-t11.md`) siguen en pie para las direcciones 01 a 14; se conservan como evidencia. Este
brief cubre el nuevo tablero recomendado `15-instrumento-ontologico.html`, la entrada del índice,
el contrato, el manifiesto y los registros de puertas.

## Decisión que la interfaz debe habilitar

Que la capa visual EXPRESE la capa semántica: el lienzo es la ontología hecha visible. T11 dejó
el instrumento hiper ágil (paleta Cmd+K, dos teclas, proceso visible, revisión por elemento);
T12 añade la capa ontológica encima sin tocar su disciplina de color: relaciones tipadas
(`rel:<slug>`) con gramática de trazo propia, cristalización draft→crystal con evidencia del
registro de comandos, procedencia con sigilos de origen, organigrama del tablero con filamentos
de delegación y handoffs pendientes, eventos en dos canales (bandeja de decisión y pulso) con
presupuestos por clase de prioridad, rutinas como plantillas fantasma, y la espina del registro
de comandos como hilo que cose todas las dimensiones. Todo con la puerta violeta intacta: ninguna
escritura silenciosa, ningún aforo de confianza que sustituya la decisión humana.

## Dirección reconciliada (composición del gateway + absorción web del istari-explorer)

La composición de primera pasada (pasada gateway, aceptada como andamio) y la absorción web
paralela convergieron de forma independiente en cinco puntos; se tratan como fijos:

| Convergencia | Qué significa en el tablero |
| --- | --- |
| El color es dato, nunca cromo | Todo el presupuesto cromático es semántico (niveles, procedencia, prioridad, evidencia); el cromo se queda acromático. El violeta sigue reservado EXCLUSIVAMENTE a la puerta de decisión humana (INV-07) |
| La cristalización es el movimiento firma | La barrido de condensación (guiones→sólido + ticks de evidencia que se materializan) es el único movimiento de arista que significa algo; 220 ms, `prefers-reduced-motion` lo convierte en cambio de estado estático |
| Relaciones bajo demanda | La pila de lentes enciende subcapas de forma independiente; el lienzo nunca muestra todas las aristas siempre |
| El registro es la espina | El scrubber de historial se extiende a las entradas `cmd:`; replay-as-read, nunca se re-aplica; mirar nunca escribe |
| Puerta de propuesta en todas partes | Ningún aforo de «confía en el agente»: toda mutación del agente llega como registro pendiente y sale por la misma puerta violeta |

Tres resoluciones del parent (cierran las preguntas abiertas de la composición):

1. **Material**: sin glassmorphism ni blur (las puertas dependen de contraste de pares planos).
   La profundidad comunica jerarquía (la hoja de propuesta aparece y la escena retrocede en z)
   solo con ELEVACIÓN y SOMBRA. Se adopta la idea de profundidad-como-jerararquía de Apple y se
   rechaza el material vidrio.
2. **Presencia ambiental ganada por nivel de evento**: los eventos `realtime` ganan presencia
   más fuerte (anillos de trabajo, cajas delimitadas animadas); `soft` y `deferred` se quedan
   más quietos. La intensidad de presencia es una señal mapeada a las clases
   realtime|soft|deferred, no teatro constante.
3. **Postura del punto de entrada**: postura de fila de herramientas (Cmd+K + herramientas)
   porque la disciplina de propuesta mantiene al agente siempre provisional; la colocación de
   fila de avatares es el hito de confianza GANADA: se muestra como estado futuro, no como
   defecto.

## Ontología → expresión visual (lo que se construye)

| Dimensión (verdad del contrato) | Expresión en `15-instrumento-ontologico.html` |
| --- | --- |
| Relaciones tipadas `rel:<slug>` (`relrec:<uuid>`, campo provenance) | Tabla de gramática de aristas: cada familia `rel` tiene su gramática de trazo (patrón + terminación + peso); chip mono del tipo de relación inline; lente de relaciones que enciende la capa entera |
| Cristalización (draft = ausencia de registro; crystal = registro guardado con `crystallized_at` + `evidence[{command_id}]`; la promoción devuelve una escena NUEVA) | Draft = trazo capilar sin terminación («sin tinta = sin registro»); crystal = sólido con ticks de evidencia (un tick por `command_id`) + chip mono de evidencia; el barrido de condensación es el único movimiento de arista (220 ms; `prefers-reduced-motion` → cambio estático) |
| Procedencia (`proposal` / `session` / `command` / `manual`; metadato, nunca puerta) | Cuatro sigilos de origen como glifos mono junto a la etiqueta (sesión, propuesta, comando, manual), solo informativos: ningún sigilo bloquea ni califica; clic en un sigilo salta a la espina del registro |
| Organigrama (`delegation_links[]` es topología del tablero, no de la escena; dibujar/borrar es solo humano; `handoffs[]` pendientes hasta la decisión humana, binaria) | Rail de organigrama (banda visiblemente por encima de la capa de escena); filamentos dirigidos entre chips de miembros (adaptadores y sesiones); handoff pendiente = chip violeta sobre su filamento; la dimensión org del pulso como roster de miembros |
| Eventos (severidad alta → bandeja; baja/media → pulso; clase `realtime`/`soft`/`deferred` = presupuestos 15 min / 24 h / 7 d, por defecto `soft`; la severidad gana el enrutado, la clase ordena la cola; son ortogonales) | Dos canales que nunca se confunden: rail de bandeja (cola de decisión, todo lo que espera a un humano) y pulso (superficie de control draft-vs-aplicado); la clase de prioridad = anillo de presupuesto en el ítem de la cola que se agota con el plazo, etiquetado con palabra (el color nunca es el único canal) |
| Rutinas (los patrones recurrentes de propuesta se vuelven rutinas draft, promovidas tras evidencia; v0.9 T4) | Plantillas fantasma (estarcidos repetidos tenues del patrón); la promoción usa el MISMO vocabulario de condensación que la cristalización; una rutina es una propuesta hasta que se promociona |
| Registro de comandos (append-only; `command_id`/`kind`/`actor`/`payload`/`recorded_at`; replay-as-read) | Espina del registro con ticks `cmd:`; el hilo único que cose procedencia, evidencia de cristalización, mutaciones del organigrama y cambios de prioridad |

## Superficie de control (los deslizadores modernos; todos de solo lectura por defecto)

- Scrubber de la espina del registro: ticks `cmd:` navegables; estado «mirando», nunca se re-aplica.
- Deslizador de lente de cristalización: morph draft↔crystal de previsualización por relación;
  previsualización, la escritura es la puerta violeta.
- Pila de lentes ontológicas: control vertical que enciende las subcapas semánticas de forma
  independiente (relaciones, cristalización, procedencia, organigrama, eventos, rutinas).
- Scrubber de presupuesto de prioridad: agota el anillo de presupuesto de un ítem de la cola
  («mirando el presupuesto · el diseño no cambia»).
- Paleta Cmd+K como puerta principal con la píldora dentro (T11), con filas ontológicas.

## Audiencia

La persona que piensa y diseña, y los agentes especializados más los harnesses conectados que
proponen y ejecutan sobre el mismo lienzo. Copy de producto en español; identificadores y
nombres de estado como `docs/ai/ontologia-fathom.md` y el contrato del núcleo los escribe
(`pending`, `accepted`, `rejected`, `draft`, `crystal`, `realtime`, `soft`, `deferred`,
`rel:<slug>`, `cmd:`, claves `A1`/`H1`/`P1`).

## Simplificación versus T11

| Superficie en T11 | En T12 | Efecto |
| --- | --- | --- |
| las aristas llevaban patrón de trazo pero no nombre | cada arista lleva su familia `rel:<slug>` con gramática propia y chip mono | la relación se puede leer, nombrar y buscar |
| el historial tenía una instantánea por lote | la espina del registro navega entradas `cmd:` con replay-as-read | el viaje en el tiempo baja del lote al comando |
| el proceso era visible (chips, streaming, presencia) | la presencia se vuelve señal: realtime gana anillos de trabajo, soft/deferred se quedan quietos | la atención se gasta donde el presupuesto lo pide |
| el organigrama no existía como superficie | rail de topología del tablero con filamentos y handoff pendiente violeta | quién delega en quién se ve sin abrir un panel |
| la cola de decisión era el stepper por elemento | la bandeja ordena por clase de prioridad con anillos de presupuesto que se agotan | la decisión se prioriza por plazo, no por llegada |
| las rutinas no existían | plantillas fantasma con la misma condensación que la cristalización | el aprendizaje del agente se ve como material, no como log |

## Restricciones

- Free stack, coste cero: sin plan de pago, sin clave facturada, sin MCP medido, sin API
  generativa, sin descarga de modelos ni instalaciones. Tableros HTML autocontenidos: CSS, JS y
  SVG en línea; pilas de fuentes de sistema; sin red, sin CDN, sin fuente ni imagen externa.
- Un solo servidor de modelos en este host: el trabajo nativo `sh.brew.omlx` en
  `http://127.0.0.1:8000`; esta ejecución no arrancó ningún servidor ni cambió nada sobre él.
- Superficie de escritura de esta ejecución: `design/fathom-workspace/` de `jai_fathom`
  (confirmada por el humano, precedente T11). `docs/` y `odd/` quedan intactos.
- Puertas por ronda: contrato (`@google/design.md@0.4.0` lint + diff contra el contrato T11),
  estática (`check-design.mjs` + `modern-web-guidance@1.0.4 legacy-scan`), viva
  (`chrome-devtools-mcp@1.15.0`, viewport 1280x720, device desktop, modo `lighthouse_audit`
  snapshot).
- Sin glassmorphism, sin blur, sin fondo de shader ni partículas sobre el lienzo; la profundidad
  es elevación y sombra.
- Iterar por rondas con números medidos hasta dos rondas idénticas consecutivas; reportar lo
  que no converja.

## No-objetivos

- Sin implementación de producción, sin motor de runtime ni código del lienzo, agente o motor
  de interacción; ADR 0007 queda abierto.
- Sin cerrar OQ-01…OQ-12 ni los ADR 0009–0011 (todos `Propuesto`): la interfaz dibuja sus
  reglas como dirección, no como función entregada.
- Sin edición fuera de `design/` de `jai_fathom`; el apéndice al Log ODD de
  `odd/tasks/fathom-fundamentos.md` se rehúsa y se reporta.
- Sin commit (el parent posee git).
- Sin auto-puntuación de calidad: solo números medidos y lo que queda fuera de ellos.

## Fuentes que capitaliza la dirección

- `docs/ai/ontologia-fathom.md` y `docs/ai/ontologia-fathom.vocab.json`
- Contrato del núcleo semántico (skill `fathom-core`): escena v0.4+, tablero v0.3,
  `core/src/{crystallization,scheduler,provenance,relations,org-chart,events,command-log}.ts`
- `docs/ai/product-vision.md`, `docs/ai/interaction-ux.md`, `docs/ai/technical-architecture.md`
- `docs/ai/absorcion-investigacion-2026-12.md` y los casos `research/fathom-agent-canvas/` y
  `research/fathom-hyper-agile-ui/` (veredictos `hybrid`, confianza media)
- Entregas anteriores bajo este slug: `brief.md`, `brief-t5.md`, `brief-t6.md`, `brief-t8.md`,
  `brief-t10.md`, `brief-t11.md`, `DESIGN.md`, `verdict*.md`, direcciones 01 a 14
- La dirección reconciliada del parent (composición gateway + absorción web del istari-explorer),
  tomada como entrada de esta iteración; las fuentes de la absorción viven en el registro del
  parent y no se re-verificaron en vivo en esta sesión