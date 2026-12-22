# brief-t15.md — HUD Cinematic: el lienzo vivo y la profundidad cinematográfica

**Estado:** dirección construida (artboard 18) tras el rechazo humano de los artboards 15-17
(«un 0.5/100000 de calidad, de potencial, de vistosidad, de WOW», S3) y el mandato de re-estudio
(S1: «liquid glass, FUTURIST, CLEAN, SMOTH transitiosn / AGENT USABLE / EASY / Beauty»).
**Superficie:** `design/fathom-workspace/18-hud-cinematic.html` (una escena 1440×900, no tres marcos).
**Base:** el lenguaje Navy HUD Glass de T14 se conserva (navy #0A1628 · cyan #22D3EE · ámbar
#F59E0B, vidrio para la capa funcional, node-graph nítido para el lienzo); cambia la ejecución:
de una hoja de especificación estática a una escena cinematográfica viva.

## Diagnóstico concreto del 17 (por qué lee como basic)

1. **Planura estática.** El propio brief de T14 prohibía las animaciones infinitas («el «flujo» de
   las líneas es estático con guiones + glow»). El node-graph de la referencia 3 muestra líneas que
   fluyen; el 17 las congeló. Sin movimiento continuo el HUD es una captura de pantalla de un HUD.
2. **Profundidad plana.** Todos los paneles de vidrio comparten una sola receta (mismo blur, misma
   sombra, mismo hairline): no hay planos apilados a distintas alturas en el marco 1, ni parallax, ni
   capas atmosféricas. El fondo es un único gradiente radial: navy plano sin rejilla, sin aurora, sin
   viñeta. La referencia 2 (planos de vidrio apilados con acentos ámbar) no se expresó en la escena.
3. **Composición repartida, sin héroe.** El marco 1 es una fila de chrome de igual peso (topbar,
   sidebar, panel, espina, composer): el lienzo ocupa el medio pero el node-graph es pequeño (7
   nodos, trazos de 1.6 px, glow de 3 px) y queda enmarcado por el chrome. El héroe no se siente héroe.
4. **Filas de tarjetas genéricas.** Espacios, agentes y lentes son filas de píldoras uniformes:
   plantilla de dashboard, sin jerarquía focal ni momentos de densidad con intención.
5. **Jerarquía tipográfica débil.** Tres tamaños (30/15/13) con pesos parecidos; sin momento
   display; las etiquetas monoespaciadas compiten al mismo tamaño que el cuerpo.
6. **Sin historia de movimiento.** Solo hay ripple de 240 ms y springs al click; nada respira:
   gauges estáticos, anillos quietos, cursores fijos. La presencia de agente se dibuja, no se vive.
7. **Glow sin bloom.** Los filtros SVG existen (stdDeviation 3-5 sobre trazos finos) pero no hay
   halo ancho bajo la capa semántica, ni highlight especular en el vidrio (un solo inset de 1 px),
   ni gradientes de refracción: el vidrio se ve mate, no líquido.
8. **Ámbar subusado y cristalización como demo, no como escena.** El ámbar solo aparece en el núcleo
   y en Confirmar; el barrido draft→condensación→cristal vive detrás de un slider en el marco 2,
   nunca como movimiento vivo dentro del lienzo.
9. **Tres marcos de documentación en vez de una escena.** El artboard se lee como spec sheet
   (marcos + notas); el humano pidió ver el producto a plena potencia, no su hoja de ruta.

## Estrategia de elevación (lo que T15 añade sobre T14)

- **Una escena cinematográfica a sangre**, no tres marcos: el frame 1440×900 es el producto.
- **Profundidad atmosférica en capas:** viñeta radial, rejilla HUD enmascarada, dos auroras cyan/azul
  a la deriva, campo de estrellas con twinkle; el vidrio gana highlight especular superior, sombra
  escalonada por altura (side/clear/amber) y tinte de refracción en los degradados.
- **Node-graph vivo como héroe:** nueve nodos con capa de bloom propia (glow de 9 px que respira),
  siete relaciones con **pulso de flujo** (segmento brillante viajando por `stroke-dashoffset`,
  rAF), relación ya cristalizada en ámbar con ticks de evidencia, y el **barrido de cristalización
  como motion firma**: hairline draft → frente de condensación que recorre el trazo → cristal sólido
  ámbar + ticks 3/3 + chip «cristalizada · evidencia 3/3». Auto-arranca a los 1.4 s y cicla; el
  botón Confirmar de la puerta dispara el barrido sobre la relación pendiente.
- **Telemetría HUD que respira:** gauge circular con valor amortiguado y respiración (87% ±1.6),
  sparkline de flujo, barra de presupuesto, lecturas monoespaciadas; módulos bordeados cyan.
- **Presencia de agente por niveles:** realtime (claude-code, sesión #07) ganan anillo de trabajo
  girando sobre su nodo, cursor fantasma a la deriva y pulso de anillo en el panel; soft (adaptador ·
  pi) y deferred (auditor fantasma) bajan opacidad y ring: la jerarquía se lee sin texto.
- **Puerta humana en ámbar, siempre visible:** la puerta de decisión vive anclada al pie del panel
  de agente (fuera de la zona scrolleable): propuesta → decisión humana (ADR 0005 en esencia). El
  ámbar queda reservado a la puerta y a los estados cristalizados/activados.
- **Contrato de movimiento explícito:** respuesta de interfaz ≤240 ms en CSS (solo `transform` y
  `opacity`, easing `cubic-bezier(.2,.7,.2,1)`); movimiento ambiental continuo y más lento por rAF
  (pulso de flujo, anillos, cursores, respiración de gauges, auroras, twinkle); con
  `prefers-reduced-motion: reduce` el ambiente se detiene por completo y cada estado conserva su
  forma final (el barrido arranca en cristal, los gauges en su valor).
- **Densidad con restraint:** chrome compacto (topbar de 58 px, sidebar de 252 px, panel de 352 px,
  tira inferior de 152 px con espina/eventos/rutinas); el lienzo se come el resto.

## Tradeoffs declarados

- **Movimiento ambiental fuera del gate estático.** El checker estático (`check-design.mjs`) mide
  duraciones declaradas en CSS; el movimiento ambiental vive en rAF (JS), así que el gate pasa con
  0/0 pero **no** mide el ambiente: es un punto ciego declarado del scan de texto, no un pass
  disfrazado. La verificación del timeline se hizo ejecutando el script inline real contra un DOM
  simulado en Node (draft → sweep → crystal → rest: PASS).
- **Chrome de vidrio con `backdrop-filter`** y fallback sólido obligatorio (`@supports`,
  `prefers-reduced-transparency`, toggle Líquido/Sólido en la topbar).
- **El panel de agente scrollea** (agentes + staging); la puerta ámbar queda anclada fuera del
  scroll para que la decisión humana nunca quede bajo el pliegue.
- **Se retiró el chip «2 harnesses» de la topbar** (la información vive en el panel AGENTES) para
  que la barra quepa en 1440 sin cortar el toggle de material.
- **El barrido cicla solo** (draft cada ~9 s): un entorno de captura headless sin display no
  pumps rAF, así que la evidencia visual del estado cristal se tomó de una copia QA en /tmp, no
  del entregable.
- **Sin View Transitions, sin dependencias, sin URLs externas** (heredado de T14 y del contrato
  gentle-design).

## Fuentes

- Mandato humano verbatim en `odd/tasks/fathom-design-wow.md` (S1-S4).
- Referencias humanas de T14 (cuatro imágenes) absorbidas en `brief-t14.md`.
- `gentle-design` y `gentle-ui-design` (composition-and-feedback, motion-and-spatial,
  adaptive-interfaces) como reglas duras de este artboard.

**Resolución de la pregunta abierta 2 (cadencia del barrido).** El ciclo automático de ~9 s se
mantiene en el artboard 18 como demo de dirección: el barrido es el motion firma y debe verse sin
depender de una interacción previa. Con `prefers-reduced-motion: reduce` el ambiente se detiene y
el barrido arranca directamente en su estado cristal, de modo que la forma final queda siempre
disponible sin movimiento. El comportamiento del lienzo entregado (un barrido por carga más
re-disparo desde el botón Confirmar de la puerta) es una decisión de implementación, no una
restricción del artboard: el artboard fija el vocabulario de movimiento (draft, frente de
condensación, cristal, ticks de evidencia) y el contrato de bandas (feedback ≤240 ms, ambiente
continuo, reduced-motion snap), no la cadencia de disparo.

## Elevación T15.1 («Seguimos mejorando»)

Tras la revisión humana del 18, esta iteración eleva la misma escena en el sitio (sin artboard
nuevo, sin segunda frente, sin paleta nueva). El objetivo: más WOW/vistosidad sin perder CLEAN ni
agent-usable. Cada adición es aditiva sobre T15 y respeta la disciplina de color (ámbar solo
puerta/cristalizado/activado; cyan dato/semántica; navy #0A1628 base).

**Vidrio más líquido (refracción viva).** Una banda especular lenta (`n-glass-sheen`) recorre los
planos de vidrio vía `--sheen` en rAF (solo `transform`), más el highlight superior reforzado y un
inset inferior oscuro por altura: el vidrio deja de leerse mate. Se apaga en material Sólido
(`.frame.is-solid`) y con `prefers-reduced-motion`; el fallback sólido y el `@supports` siguen
intactos.

**Node-graph más vivo y legible.** El flujo pasa a dos bandas por arista (pulso brillante + cola
ancha al 12% y media velocidad, `n-flow-tail`): profundidad de paralaje en las líneas, no ruido.
Los chips de relación (`n-rel-chip`) llevan el glifo de la gramática de trazo de su familia
(sólida depende, punteada deriva, guiones observa, sólida fina transicion, sólida ámbar
cristalizada): el chip enseña la arista, no solo la nombra. Los anillos de trabajo ganan arco de
progreso con punto conductor (8 s y 11 s por anillo). El sparkline recibe un pulso viajero y el
gauge un anillo exterior de 12 ticks.

**Minimapa HUD (`n-minimap`).** Módulo bordeado (nunca vidrio: la regla del lienzo se mantiene)
al pie-izquierda del canvas: nueve nodos, familia de relaciones, arista de cristal ámbar y núcleo,
más un rectángulo de viewport que deriva lento. Da el todo navegable de un vistazo sin chrome
nuevo. Colocación verificada contra etiquetas de nodo, arista de cristal y composer.

**Telemetría de cristalización (`n-crystal-meter`).** Medidor de nueve segmentos en el módulo
PULSO (tres ámbar encendidos, seis cyan atenuados) con conteo mono `CRISTAL 3/9`: la cuota
cristalizada del tablero se lee como dato. Para pagar su altura dentro de la sidebar de 632 px el
gauge baja de 76 a 64 px (contenido ~596 px contra 604 px disponibles).

**Escenografía del héroe.** Cuatro esquinas HUD cyan (`n-hud-corner`, degradados de fondo, sin
propiedad `border`) enmarcan el lienzo semántico: el héroe se lee como instrumento enmarcado.

**La puerta respira (`n-door-halo`).** Halo ámbar que respira (.5 ±.28 en rAF) detrás de la puerta
de decisión: el punto de decisión humana pulsa suave sin cambiar de color ni de posición. El ámbar
sigue reservado.

**Contrato de movimiento intacto.** Todo lo nuevo vive en el motor rAF ambiental; la banda de
feedback sigue en 140-240 ms solo `transform`/`opacity`. Con `prefers-reduced-motion: reduce` cada
nuevo elemento snappea a su forma final compuesta (anillos con progreso fijo, spark oculto, halo
en .6, sheen apagado, viewport del minimapa en reposo).

**Gate.** `node check-design.mjs design/fathom-workspace --json` sigue en error 0 / warning 0
(19 archivos, 19 reglas) tras la elevación; el script inline pasa `node --check`. El sheen, los
arcos, el spark, la deriva del minimapa y el halo son rAF: entran en el mismo punto ciego
declarado de T15 (el scan estático no mide ambiente); la evidencia de movimiento renderizado
pertenece al gate 3 en navegador real.

## T16 · Especimen Vivo: métodos no convencionales, algo único

Tras la revisión humana del 18 («Continua mejorando. Métodos no convencionales, queremos algo que
sea único»), esta iteración no eleva el HUD: abre una dirección genuinamente distinta en un
artboard nuevo (`19-especimen-vivo.html`), conservando el 18 como evidencia. El lienzo deja de ser
un node-graph sobre fondo y pasa a ser UN organismo: el espacio de pensamiento leído como un
especimen bioluminiscente bajo vidrio. La disciplina de color no cambia y es aditiva: navy #0A1628
base, cyan porta datos y semántica, ámbar reservado a la puerta humana, al núcleo activado y a los
estados cristalizados. Se reutiliza la familia de tokens `n` de T14/T15.

**Tejido generativo (`n-tissue`).** Un `<canvas>` 2D a sangre (rAF) con ~240 partículas que
advectan en un campo de flujo con remolino alrededor del núcleo (peso tangencial que decae con la
distancia) sobre una deriva multi-seno lenta, dibujadas como estelas aditivas (`lighter` con decay
`destination-out`) para leerse como una sola tinta viva que orbita el núcleo, no como ruido
decorativo. Es el cuerpo del organismo; el grafo vive dentro.

**Grafo orbital (`n-orbital-graph`).** El grafo semántico se recompone en orbital asimétrico, no en
rejilla: nueve células (hexágono/círculo) alrededor de un núcleo ámbar activado, filamentos con
pulso de circulación en dos bandas, y una etiqueta de lámina con barra de escala (`LÁMINA VII ·
checkout-architecture`, `10 cmd`) en lugar de esquinas HUD.

**Gotas de propuesta (`n-proposal-droplet`).** Una propuesta del agente es una gota luminosa que
deriva en el lienzo, anclada por un filamento punteado a la célula que cambiaría. En la decisión
humana viaja y CRISTALIZA: cian a ámbar, el filamento pendiente se condensa (hairline draft →
frente de condensación → cristal sólido ámbar) con tres ticks de evidencia y el chip «cristalizada
· evidencia 3/3». Es el motion firma, el mismo vocabulario de cristalización de T15 expresado
espacialmente. Auto-arranca a los ~6 s y cicla; Confirmar lo re-dispara; Rechazar disuelve la gota.

**Puerta como apertura (`n-decision-aperture`).** La puerta de decisión humana es una apertura
focal, no una fila de botones: un aro ámbar (aro exterior punteado que gira lento, halo que
respira) con el botón Confirmar como núcleo circular brillante en el centro. La apertura se abre
con un pulso de escala de 240 ms al confirmar. La puerta queda anclada al pie del panel de agente,
fuera del scroll, para que la decisión nunca quede bajo el pliegue.

**Glifos de relación (`n-relation-glyph`).** Un sistema de glifos que enseña la gramática de
relaciones por forma, no solo por color: `depende` dos puntos unidos por una barra sólida, `deriva`
un arco punteado, `observa` un arco abierto con pupila, `transicion` un chevron fino, `cristalizada`
un rombo ámbar sólido. Cada chip de relación lleva el glifo de su familia junto al nombre
`rel:<slug>`.

**Motes de agente (`n-agent-mote`).** La presencia de agente son motes que bandean con inercia
(cohesión al hogar + separación + deriva, velocidad amortiguada), cada uno con su etiqueta de
nombre, más una inclinación magnética: las células cercanas se ligan unos píxeles hacia el cursor.
Los motes realtime son cyan brillantes, la sesión activada ámbar, los diferidos atenuados y quietos.

**Sustrato (`n-substrate`).** La banda inferior es una orilla oscura plana (nunca vidrio) que
lleva la espina del registro, los eventos por nivel y las rutinas, para que la silueta del cromo
difiere de la barra de vidrio de T15.

**Contrato de movimiento.** Las dos bandas se conservan: feedback de interfaz 140-240 ms en CSS
solo `transform`/`opacity`; vida ambiental (tejido, gota, motes, lean, pulsos, núcleo, gauge, halo)
en un motor rAF más el bucle canvas 2D. Con `prefers-reduced-motion: reduce` el ambiente y el bucle
canvas se detienen y cada estado snappea a su forma final compuesta (tejido como frame quieto
compuesto, gota en cristal con ticks, gauge en 87%, motes en su hogar, halo en .5, sin bucle rAF).

**Tradeoffs declarados.** El tejido generativo, la gota, los motes y el lean son rAF/canvas, fuera
del alcance del gate estático que solo mide duraciones CSS (mismo punto ciego declarado de T15).
Dependencia de `backdrop-filter` con fallback sólido obligatorio (`@supports` intacto). El panel de
agente scrollea para caber en 900 px con la puerta anclada fuera del scroll.

**Gate.** `node check-design.mjs design/fathom-workspace --json` sigue en error 0 / warning 0 /
info 0 (20 archivos, 19 reglas) tras la adición del 19; el script inline pasa `node --check`. El
timeline de la gota se verificó ejecutando el script inline real contra un DOM simulado en Node
(drift, travel, crystal, rest, reject-dissolve: PASS; reduced-motion snap: PASS, sin bucle rAF).
La evidencia de movimiento renderizado pertenece al gate 3 en navegador real.

## T16.1 · Refinamiento del especimen («Si todo lo que sea mejorar»)

Tras la aprobación humana de T16 como dirección única, esta iteración refina la misma escena en el
sitio (sin artboard nuevo, sin segunda frente, sin paleta nueva). Cada refinamiento es aditivo y no
rompe la disciplina de color ni la CLEAN: ámbar solo puerta/cristalizado/activado, cyan dato y
semántica, navy #0A1628 base.

**La cristalización es ahora un cambio de fase completo.** La gota ya no viaja directo: pasa por
tres beats con propósito. (1) *Condensación* (480 ms): un anillo de vapor converge hacia la gota
(escala 2.3→1.0), el filamento pendiente se tensa y la gota se infla ligeramente: la pausa sostenida
antes del cambio. (2) *Viaje en arco* (900 ms): la gota no va en línea recta, describe un arco
cuadrático hacia su relación mientras el frente de condensación recorre el filamento. (3)
*Asentamiento* (640 ms): un destello ámbar se expande desde el punto de cristalización, los tres
ticks de evidencia aterrizan escalonados (con overshoot `easeOutBack`) y la gota asienta con un
overshoot suave. El núcleo responde: su bloom recibe una patada breve (900 ms) cuando la propuesta
cristaliza, de modo que el organismo entero participa en la decisión. La puerta refleja el estado
real: al confirmar muestra «cristalizando…» y solo pasa a «cristalizada» cuando el cambio de fase
aterriza (`aria-live="polite"` en el readout).

**El tejido respira como un solo organismo.** El campo de flujo gana capas de coherencia:
profundidad por partícula (las lejanas más tenues, finas y lentas; las cercanas más brillantes, en
dos tonos de cyan), un giro que respira (el peso del remolino se hincha y relaja en un ciclo
lento) y una onda de aliento: cada 11 s una onda de luz sale del núcleo, empuja suavemente el
tejido hacia afuera y lo ilumina al pasar; el decaimiento de las estelas respira con el mismo
ciclo. Las partículas cercanas al núcleo brillan un 22% más: la energía del núcleo se lee en el
cuerpo.

**La apertura focal como puerta humana clara.** El aro de la apertura gana un iris de 12 ticks que
gira en contra del anillo punteado (instrumento, no adorno); el halo de la puerta se intensifica
(+0.22) mientras el cambio de fase disparado por la puerta está en vuelo, de modo que la puerta
responde visiblemente a la decisión que acaba de tomar el humano.

**Legibilidad de la capa de agente sobre el tejido vivo.** Los motes suben a fondo
`rgb(8 17 32/.94)` con `backdrop-filter: blur(8px)` (fallback sólido en `@supports` y
`prefers-reduced-transparency`) y anillo más fuerte; los chips de relación y las etiquetas de
especimen pasan a fondo `#081120` al 92% con stroke más presente; las tarjetas de propuesta suben
al 66%. La jerarquía se lee sin competir con el organismo.

**Movimiento más tenso, sin jitter.** La amortiguación del bandeo de motes sube de 2.4 a 3.0 y
bajan la deriva y la separación: el bandeo es más sereno y propósito. Las easings nuevas son
`easeOutCubic` (destello) y `easeOutBack` (ticks). La banda de feedback sigue en 140-240 ms solo
`transform`/`opacity`; el ambiente sigue en rAF/canvas. Con `prefers-reduced-motion` el snap cubre
los elementos nuevos: anillo de condensación y destello ocultos, ticks en escala 1, gota en cristal.

**Gate y verificación.** `check-design.mjs` sigue en error 0 / warning 0 / info 0 (20 archivos, 19
reglas); el script inline pasa `node --check`. El timeline completo se verificó ejecutando el
script inline real contra un DOM simulado en Node: ciclo automático (drift → condensación → viaje
en arco → asentamiento → cristal → reposo → draft), tie-in de la puerta («cristalizando…» →
«cristalizada»), disolución por Rechazar y snap de reduced-motion (sin bucle rAF): 30/30 PASS. El
movimiento renderizado pertenece al gate 3 en navegador real (mismo punto ciego declarado).

## T17 · Ciclo de Vida: el organismo cuenta su propio ciclo

Tras la aprobación de T16 como dirección única, esta iteración no eleva el especimen: añade una vista
nueva (`20-lifecycle.html`) que cuenta la narrativa central de FATHOM, «una idea empieza desordenada,
se desarrolla conversando con agentes, se vuelve diagramas y termina como sistema diseñado», como una
progresión horizontal de cuatro placas de especimen sobre el mismo tejido bioluminiscente. T16 (19)
sigue siendo la vista lead del especimen; T17 es la vista de ciclo. Mismo lenguaje visual, misma
disciplina de color (navy #0A1628 base, cyan dato y semántica, ámbar reservado a la puerta, al núcleo
y a los estados cristalizados) y misma familia de tokens `n`.

**Cuatro placas, un organismo (`n-lifecycle-plates`).** PLACA I · IDEA: marcas sueltas, puntos y dos
curvas tenues, una semilla más brillante; la deriva del tejido aquí casi no remolina (peso 0.18).
PLACA II · CONVERSACIÓN: motes de agente (architect, brainstorm, flow) que bandean con inercia dentro
de la placa, anclados por filamentos punteados a una gota luminosa que nace y pulsa entre ellos.
PLACA III · DIAGRAMA: cuatro células con cadena de filamentos, pulso de circulación viajero, una
relación draft que sale de la placa y el chip glifo `rel:depende`. PLACA IV · SISTEMA: seis células
ordenadas alrededor de un núcleo ámbar activado con anillos que rotan, filamento ámbar cristalizado
con tres ticks de evidencia y el anillo hexagonal de células. Etiquetas de etapa arriba, una línea de
subtítulo debajo de cada placa.

**La espina del ciclo (`n-cycle-spine`).** Un solo hilo recorre los centros de las cuatro placas:
guiones cyan draft de la idea al diagrama, la apertura de decisión humana en la frontera
diagrama/sistema y un segmento ámbar sólido con tres ticks de evidencia hacia el sistema. Un pulso
brillante y una cola ancha lenta viajan la espina entera (rAF dashoffset): el ciclo se lee como un
viaje, no como cuatro marcos sueltos.

**La decisión humana visible (`n-decision-gate`).** Entre las placas III y IV, donde el hilo pasa de
cyan draft a ámbar cristal, vive una apertura ámbar pequeña (aro punteado, anillo interior
contra-rotatorio, núcleo brillante, etiqueta «decisión humana»). Confirmar re-dispara el cambio de
fase sobre la espina: condensación (480 ms, el vapor converge en la apertura), viaje (900 ms, el frente
cruza la apertura), asentamiento (640 ms, destello ámbar, ticks escalonados con overshoot easeOutBack,
patada de bloom en el núcleo del sistema y anillo de glow de la placa). El ciclo automático lo repite
cada ~8 s; la puerta reporta el estado real («cristalizando…» → «cristalizada», `aria-live="polite"`);
Rechazar deja la espina pendiente.

**El tejido con cuatro atractores (`n-tissue-four-attractors`).** El tejido generativo de T16 se
extiende a cuatro atractores, uno por placa, con peso de remolino creciente (0.18 idea, 0.5
conversación, 0.75 diagrama, 1.0 sistema): la misma tinta se lee dispersa en la placa de la idea y en
órbita tight en la del sistema. La onda de aliento ahora viaja el ciclo: cada 11 s una onda de luz sale
de la placa de la idea y empuja hacia el sistema, iluminando el tejido al pasar; las partículas se
iluminan 22% cerca del núcleo del sistema.

**Foco de etapa (`n-stage-focus`).** El segmento Etapas de la topbar (I/II/III/IV) enfoca una placa y
atierra las demás (opacity .3, 180 ms), para leer el ciclo etapa por etapa sin salir de la escena.

**Contrato de movimiento.** Sin cambios frente a T16: feedback de interfaz 140-240 ms en CSS solo
`transform`/`opacity`; vida ambiental (tejido de cuatro atractores, onda viajera, pulsos de la espina,
bandeo de motes, pulso de la gota, rotación del núcleo, anillos de la apertura, barrido de la espina)
en un motor rAF más el bucle canvas 2D. Con `prefers-reduced-motion: reduce` el ambiente y el bucle
canvas se detienen y cada estado snappea a su forma final compuesta (tejido como frame quieto, espina
en reposo con ticks quietos, motes en su hogar con sus filamentos, gota en su pulso compuesto, núcleo
en .62, gauge en 87%, sin bucle rAF).

**Tradeoffs declarados.** El tejido, la espina, los motes y el barrido son rAF/canvas, fuera del
alcance del gate estático que solo mide duraciones CSS (mismo punto ciego declarado de T15/T16).
Dependencia de `backdrop-filter` con fallback sólido obligatorio (`@supports` intacto). El panel de
agente scrollea para caber en 900 px con la puerta anclada fuera del scroll.

**Gate y verificación.** `check-design.mjs design/fathom-workspace --json` sigue en error 0 / warning
0 / info 0 (21 archivos, 19 reglas) tras la adición del 20; el script inline pasa `node --check`. El
timeline se verificó ejecutando el script inline real contra un DOM simulado en Node: snap de
reduced-motion (sin bucle rAF), ciclo de la puerta (condensación, viaje, asentamiento, cristal,
reposo, tie-in de la puerta), auto-ciclo sin puerta, rechazo con la espina pendiente, foco de etapa,
propuestas y rutinas: 27/27 PASS. El movimiento renderizado pertenece al gate 3 en navegador real
(mismo punto ciego declarado).

## T18 · Renderer Swap: el lienzo es intercambiable tras el contrato

Tras la aprobación de T16/T17, esta iteración añade una vista nueva (`21-renderer-swap.html`) que
demuestra visualmente el principio arquitectónico central del proyecto: el lienzo está desacoplado
del núcleo semántico y es intercambiable tras el contrato JSON. Una escena, dos motores: el mismo
grafo (mismas claves, mismas relaciones, mismo estado de propuesta) se pinta con el lenguaje
organismo de T16 y con un blueprint de ingeniería genuinamente distinto, y un control los
intercambia sobre el mismo dato. Aditivo: misma familia de tokens `n`, mismo vidrio, misma puerta
de apertura, mismo sustrato; el ámbar sigue reservado a la puerta, al núcleo y a lo cristalizado.

**La escena única (`SCENE`).** Un solo objeto JS porta la escena: clave, núcleo, nueve elementos
(clave, etiqueta, forma, estado, posición), ocho relaciones (id, familia, extremos, estado,
curvatura) y la propuesta prop-07 (relación, extremos, estado, evidencia). Nada se dibuja desde
markup fijo: ambos renderizadores y el readout JSON consumen este objeto, y cada swap o decisión
re-renderiza desde él.

**Panel JSON (`n-scene-json`).** El panel izquierdo muestra el JSON único que consumen ambos
motores: scene, núcleo, elementos con clave/forma/estado, relaciones con familia y estado, y la
propuesta con su estado y evidencia. La línea «consumido por» (`aria-live="polite"`) reporta el
motor activo, para que el readout y el lienzo nunca discrepen.

**Renderizador A · organismo.** El lenguaje de T16 sobre los mismos datos: tejido generativo en
canvas (campo de flujo con remolino alrededor del núcleo y onda de aliento), células orbitales con
bloom, filamentos con pulso de circulación en dos bandas, chips con glifo por familia, núcleo
ámbar activado y gota de propuesta.

**Renderizador B · blueprint.** Un motor genuinamente distinto sobre los mismos datos: rejilla
fina de ingeniería, formas wireframe de 1 px con centro de cruz y ticks de esquina, etiquetas
monoespaciadas con la clave del elemento (`A1 · SERVICIO DE COBROS`), flechas calculadas de la
tangente de la curva, marcas de registro, ticks de borde, bloque de título que se declara a sí
mismo y barra de escala. Sin glow ni bloom: precisión en lugar de bioluminiscencia. El ámbar
sigue reservado a lo cristalizado y a la propuesta pendiente.

**El swap (`n-renderer-swap`).** El control Organismo/Blueprint de la topbar (más el botón swap de
la insignia del lienzo) re-renderiza los mismos nodos y relaciones en el otro motor con crossfade
de 240 ms solo `transform`/`opacity`; ambos motores se reconstruyen desde la escena única en cada
swap, así el estado nunca diverge entre motores.

**Cristalizar en el dato (`n-crystallize-in-place`).** La puerta humana cristaliza prop-07 en el
DATO (estado de propuesta y de relación) y luego el motor activo reproduce el cambio de fase: A
ejecuta la gota con condensación, viaje en arco y asentamiento con ticks de evidencia
escalonados; B aterrizan los ticks con overshoot `easeOutBack`. Al cambiar de motor después, el
otro lo muestra ya cristalizado: el estado vive en la escena, no en el renderizador. Esta es la
prueba visual del desacoplamiento.

**Contrato de movimiento.** Sin cambios frente a T16/T17: feedback de interfaz 140-240 ms en CSS
solo `transform`/`opacity`; vida ambiental (tejido, pulsos, marchado de guiones del blueprint,
scanline de trazador, LED de la insignia, anillos de la apertura) en un motor rAF más el bucle
canvas 2D. Con `prefers-reduced-motion: reduce` el ambiente y el bucle se detienen y cada estado
snappea a su forma final compuesta (tejido como frame quieto, scanline y LED quietos, Confirmar va
directo a «cristalizada», sin bucle rAF).

**Tradeoffs declarados.** El tejido, los pulsos, el marchado de guiones, el scanline y los barridos
son rAF/canvas, fuera del alcance del gate estático que solo mide duraciones CSS (mismo punto
ciego declarado de T15/T16/T17). Dependencia de `backdrop-filter` con fallback sólido obligatorio
(`@supports` intacto).

**Gate y verificación.** `check-design.mjs design/fathom-workspace --json` sigue en error 0 /
warning 0 / info 0 (22 archivos, 19 reglas) tras la adición del 21; el script inline pasa
`node --check`. El timeline se verificó ejecutando el script inline real contra un DOM simulado en
Node: carga (ambos motores construidos desde la escena, readout JSON, consumido por), swap A/B
(insignia, capas, reconstrucción), confirmar en B (el dato cristaliza, ticks aterrizan, puerta
reporta), swap posterior (el otro motor muestra el cristal desde el dato), confirmar en A
(reconstrucción draft, condensación, viaje, asentamiento, chip a cristal), rechazo (estado
pendiente) y snap de reduced-motion (sin bucle rAF, directo a cristalizada): 30/30 PASS. El
movimiento renderizado pertenece al gate 3 en navegador real (mismo punto ciego declarado).

## T19 · Datasheet Die: el lienzo como paquete de silicio

Tras la aprobación de T16/T17/T18, esta iteración añade una vista nueva (`22-datasheet.html`)
que fusiona el lienzo de conocimiento de FATHOM con la estética de portada de datasheet del
hero de perfil de GitHub del usuario (referencia estudiada en `/tmp/hero-dark.svg`): la escena
semántica se lee como un paquete QFP de silicio. Aditivo: misma capa semántica (elementos A1-A9,
relaciones tipadas, propuesta prop-07), misma disciplina de color (cyan dato y semántica, ámbar
reservado a la puerta, al núcleo y a lo cristalizado, navy base) y el violeta #8B5CF6 del perfil
entra solo como glow secundario y marcador de lo pendiente; el ámbar sigue siendo el color de
decisión.

**La escena como paquete (`n-datasheet-package`).** Base navy #070B14 con rejilla blueprint de
doble nivel (menor #14203A a 24 px, mayor #1B2C4E a 120 px), glows radiales cyan y violeta que
respiran, cruces de registro en las esquinas y una scanline lenta. El núcleo es el die: un die
ámbar activado cortado a bisel, marcado FATHOM con número de pieza FTHM-0.1.0 y el lema
«Medido, no afirmado.», bajo un bloom que recibe una patada al cristalizar una propuesta. Los
nueve elementos son bloques-pino que abren en abanico sobre trazas bezier con vias; cuatro
trazas llevan flujo animado (stroke-dasharray + dashoffset en rAF); la relación cristalizada
(rel:concilia) es traza ámbar sólida con tres vias de evidencia; la propuesta pendiente prop-07
es traza cyan punteada con LED violeta. La procedencia y la cristalización se leen como
marcadores LED/via, igual que en el hero del perfil.

**Vidrio líquido con relieve (`n-datasheet-glass`).** Los planos de cromo (topbar, bloque de
datos, panel de agente, tira de especificación) son vidrio translúcido con backdrop blur y un
bisel construido con sombras apiladas (hairline, luz superior, oscuro inferior, relieve interno),
esquinas cortadas por clip-path y drop-shadow que sigue el corte. El fallback sólido
(`@supports not (backdrop-filter)`) y el toggle Líquido/Sólido siguen intactos.

**Cromo de datasheet (`n-datasheet-chrome`).** El bloque de datos izquierdo replica las tablas
del perfil (filas SCENE, PKG, PART, ELEMENTOS, RELACIONES con hairlines, más una lista de
periféricos on-die con LEDs y una leyenda de lectura). La tira de especificación inferior es la
tabla del perfil como spec vivo de la escena: ELEMENTOS 09, RELACIONES 08, PROPUESTAS 01,
RUTINAS 03, CRISTAL 3/9, CMD 12 en mono de tracking ancho, más un bloque de título
(FATHOM/FTHM-0.1.0, DATASHEET/T19 · REV 2026.12, SHEET 1 OF 1). La cabecera de la hoja lleva
ALL DIMENSIONS IN PX / FTHM-0.1.0 · SCENE SPEC / SHEET 1 OF 1.

**La puerta humana (`n-datasheet-door`).** La puerta de apertura ámbar queda anclada en el panel
derecho, fuera de cualquier scroll. Confirmar cristaliza prop-07 en el sitio: la traza pasa a
ámbar sólida, los ticks de evidencia aterrizan escalonados con overshoot easeOutBack, el LED
violeta y el chip pasan a ámbar, las estadísticas vivas se actualizan (PROPUESTAS 01→00,
CRISTAL 3/9→4/9) y el bloom del die recibe una patada. Rechazar deja la traza pendiente. El
cromo de datasheet no entierra el grafo: el paquete es el lienzo y el grafo es el héroe.

**Contrato de movimiento.** Sin cambios frente a T16-T18: feedback de interfaz 140-240 ms en CSS
solo `transform`/`opacity`; vida ambiental (flujos, glows, scanline, LEDs, barrido del die,
anillos de la apertura, asentamiento de la cristalización) en un motor rAF. Con
`prefers-reduced-motion: reduce` el ambiente se detiene y cada estado snappea a su forma final
compuesta (la relación pendiente arranca cristalizada, la scanline se oculta, los glows se
fijan en .8, los LEDs quietos, Confirmar reporta «cristalizada», sin bucle rAF).

**Tradeoffs declarados.** Los flujos, glows, scanline, LEDs, barrido del die y el asentamiento
son rAF, fuera del alcance del gate estático que solo mide duraciones CSS (mismo punto ciego
declarado de T15-T18). Dependencia de `backdrop-filter` con fallback sólido obligatorio
(`@supports` intacto).

**Gate y verificación.** `check-design.mjs design/fathom-workspace --json` sigue en error 0 /
warning 0 / info 0 (23 archivos, 19 reglas) tras la adición del 22; el script inline pasa
`node --check`. El movimiento renderizado pertenece al gate 3 en navegador real (mismo punto
ciego declarado).
