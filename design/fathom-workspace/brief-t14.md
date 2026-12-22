# brief-t14.md — Navy HUD Glass: el lienzo es un node-graph y el chrome es vidrio

**Estado:** dirección construida (artboard 17) tras revisión humana del artboard 16
(«más cerca de esto») con cuatro imágenes de referencia.
**Superficie:** `design/fathom-workspace/17-navy-hud-glass.html` (3 marcos 1440×900).
**Base:** el contrato de dos capas de T13 (D1) y el mapeo ontología→visual de T12/T13 se
conservan; cambia el lenguaje de color y la expresión de cada capa hacia las referencias.

## Las cuatro referencias (descripción absorbida)

1. **«Liquid Glass Morphism» (dashboard navy oscuro):** tarjetas de vidrio redondeadas
   (radio 16–24 px) con hairline claro, glow interior suave y tinte navy translúcido; widgets
   sobre ellas (clima, reproductor, batería en anillo, lista de tareas, barra de búsqueda,
   botones de ícono de vidrio). Esta es la expresión de la CAPA FUNCIONAL.
2. **Planos de vidrio apilados (render 3D, acentos ámbar):** varios planos translúcidos
   flotando a distintas alturas sobre la pantalla (profundidad apilada, parallax); acentos
   naranja/ámbar en gráficos y en un botón CONFIRM brillante; el borde del vidrio atrapa luz.
   Esta es la expresión de PROFUNDIDAD/JERARQUÍA + ACCIÓN.
3. **Node-graph cyan (HUD sci-fi):** red de nodos cyan brillantes (hexágonos/círculos con
   patrones internos) unidos por líneas curvas cyan que fluyen; esfera ámbar brillante
   («ACTIVATED») con línea guía; etiquetas HUD en rectángulos redondeados. Esta es la
   expresión del LIENZO SEMÁNTICO: elementos = nodos, relaciones tipadas = líneas que fluyen,
   estado cristalizado/activado = núcleo ámbar.
4. **Dashboard de telemetría cyan (HUD):** fondo navy con grilla sutil; gauge circular de
   segmentos cyan con «DATA» al centro; gráfico de línea cyan en panel bordeado; etiquetas
   monoespaciadas cyan («SYSTEM PERFORMANCE OPTIMAL», «FLOW RATE», «LATENCY 20ms»); módulos
   bordeados con íconos (nube, chip, globo). Esta es la expresión de TELEMETRÍA/HUD:
   _board_pulse, estado de scheduling, organigrama, rutinas, espina del registro.

## Lenguaje de color (cambio de grafito/jade/violeta a navy/cyan/ámbar)

- BASE: navy oscuro (#0A1628 / #0D1B2E / #16213E).
- CYAN (#22D3EE): el glow de datos semánticos — nodos, líneas de relación que fluyen,
  gráficos, gauges, módulos HUD, etiquetas monoespaciadas. El color de la INFORMACIÓN.
- AMBER (#F59E0B): el acento de energía/acción — puerta de decisión humana, núcleo
  cristalizado/activado, momentos de confirmación, acentos de gráfico.
- **CAMBIO DE PUERTA (marcado explícitamente):** la puerta de decisión humana pasa de violeta
  (#8F7CFF, convención INV-07) a vidrio tintado ÁMBAR, siguiendo el «CONFIRM»/«ACTIVATED» de
  las referencias: el momento de decisión humana ES el momento de confirmación. El ámbar se
  reserva para la puerta humana + el estado cristalizado/activado para que siga significando
  algo. **Esto supersede la convención violeta de INV-07; el padre debe confirmarlo con el
  humano antes de tratarlo como definitivo.**

## Mapeo de capas (D1 sigue en pie)

- **LIENZO SEMÁNTICO = capa de contenido**, nítido (nunca vidrio), expresado como el
  node-graph de la referencia 3: nodos cyan brillantes (elementos) + líneas curvas cyan que
  fluyen (relaciones tipadas) + núcleo ámbar cristalizado/activado + etiquetas HUD de estado.
  Las relaciones se agudizan/brillan al cristalizar (barrido de condensación, ahora
  cyan→ámbar modulando lensing).
- **CAPA FUNCIONAL = vidrio** (tarjetas Liquid Glass Morphism de la referencia 1): toolbar,
  sidebar izquierda, panel de agente derecho, composer inferior, tarjetas de propuesta, rail
  de organigrama, tira de lentes, paleta — tarjetas de vidrio redondeadas, tinte navy,
  hairline, glow suave. Variante REGULAR para superficies con texto; CLEAR + ~35 % de
  oscurecido sobre el lienzo rico en media.
- **PROFUNDIDAD/JERARQUÍA = planos de vidrio apilados** (referencia 2): los overlays de
  propuesta flotan sobre el lienzo con profundidad apilada; acentos ámbar de confirmación;
  draft→aplicado = un plano que se asienta/condensa.
- **TELEMETRÍA/HUD = referencia 4:** gauges/anillos circulares, gráficos cyan, módulos
  etiquetados para _board_pulse, estado de scheduling/prioridad, organigrama, rutinas y la
  espina del registro.

## Presencia de agente (edición vidrio)

Anillo suave + cursor + glow de edición con nombre + aislamiento de foco (de T13). Las
propuestas llegan como tarjetas de vidrio CLEAR con borde punzado cyan → borde sólido ámbar
al aceptar; el handoff = el glow viajando por el vidrio hacia la región del agente receptor.

## Movimiento

Springs + morphs + modulación de lensing (materializar/desmaterializar, nunca fades planos);
disolución de borde de scroll bajo el chrome de vidrio; reduced-motion → dissolve + vidrio más
frostier, elasticidad desactivada. Duraciones dentro de 140–240 ms (regla del contrato).

## Ontología al frente (D6)

Relaciones = caminos de luz cyan que fluyen; cristalización = condensación cyan→ámbar + ticks
de evidencia; procedencia = caminos de luz que se doblan entre nodos; prioridad = intensidad de
tinte en los bordes de vidrio; eventos por nivel = ondas de iluminación interna; rutinas =
chips de vidrio banked; registro de comandos = la historia de scroll-edge bajo el vidrio.

## Restricciones

- UN archivo HTML autocontenido: CSS/JS/SVG inline; solo system font stacks; NUNCA URLs/CDNs/
  fuentes/imagágenes/scripts remotos. `backdrop-filter` permitido con fallback sólido.
- WCAG AA medido: cyan-sobre-navy y ámbar-sobre-navy deben pasar (gate 3 no negociable);
  probar contra el backdrop más ocupado; variante REGULAR para superficies con texto.
- Additivo en DESIGN.md: familia `n-*` nueva; no romper ni renombrar o/h/i/g.
- Los artboards 15 y 16 se conservan en el manifest.

## No-objetivos

- Nada de vidrio en la capa de contenido; nada de vidrio sobre vidrio.
- Ninguna escritura silenciosa; la puerta ámbar sigue siendo decisión humana (INV-07 en
  esencia, con color nuevo).
- Sin dependencias excalidraw/tldraw; sin View Transitions (ADR 0007).
- Animaciones infinitas: ninguna (el «flujo» de las líneas es estático con guiones + glow).

## Fuentes

- Las cuatro imágenes de referencia del humano (descripción detallada arriba).
- Re-estudio previo absorbido (T13): Apple HIG Materials, glassmorphism web, Nimbus, toucan,
  motion.dev springs, MDN prefers-reduced-motion.