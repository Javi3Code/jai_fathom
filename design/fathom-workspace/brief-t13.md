# brief-t13.md — Liquid Glass: el vidrio como capa funcional

**Estado:** dirección construida (artboard 16) tras mandato humano explícito.
**Superficie:** `design/fathom-workspace/16-liquid-glass.html` (3 marcos 1440×900).
**Base:** T12 «Instrumento Ontológico» conserva su mapeo ontología→visual; T13 lo re-expresa
a través de vidrio líquido. La dirección plana de T12 queda rechazada por el humano como
estética, no como ontología.

## La decisión que la interfaz habilita

El humano rechazó la dirección plana de grafito (artboard 15) y dio un mandato estético claro:
**LIQUID GLASS, FUTURIST, CLEAN, SMOOTH TRANSITIONS, AGENT USABLE, EASY, BEAUTY**. La
interfaz debe hacer visible la colaboración humano-agente sobre el lienzo semántico sin que
el adorno tape la ontología: el vidrio marca la capa funcional (chrome, presencia de agente,
puertas de decisión) y el contenido semántico permanece nítido y legible debajo.

## El mandato, en seis direcciones (D1–D6)

- **D1 «Dos capas, un plano de vidrio»** — regla estructural: el lienzo semántico es la capa de
  contenido (nodos, aristas, contenedores: NUNCA vidrio). La capa funcional es vidrio:
  toolbars, sidebar, panel de agente, composer, tarjetas de propuesta. El vidrio flota sobre el
  contenido; el contenido se desplaza y asoma debajo. La contención es estructural, no
  decorativa → clean + futurist + easy a la vez.
- **D2 «Lensing como señal ontológica»** — la refracción (no el ruido de color) codifica
  significado: borrador = scattering suave + lensing bajo; cristalizado = lensing concentrado
  y nítido + sombra adaptativa más profunda (el «material más grueso cuando crece» de Apple,
  invertido como gradiente de madurez). Los hilos de procedencia son caminos de luz que se
  doblan entre nodos. La puerta violeta = elemento de vidrio TINTADO (tinting mapeado a
  brillo); el tinte solo para decisiones, así el violeta siempre significa «aquí hay una puerta
  humana».
- **D3 «Gramática de presencia de agente, edición vidrio»** — status pill + anillo suave +
  cursor + glow de edición con nombre (toucan), combinado con la iluminación interna de Apple
  que se difunde desde el punto de contacto hacia el vidrio cercano. Agente trabajando = anillo
  suave sobre su región + cursor + ediciones que brillan brevemente con su nombre. Propuesta =
  tarjeta de vidrio variante CLEAR con capa de oscurecido (borde punzado→sólido al aceptar:
  draft→crystal literal en términos de material). Handoff = el glow viajando por el vidrio
  hacia la región del agente receptor. Metadata de propiedad = el derrame de luz ambiental del
  agente sobre el vidrio cercano (el light-bleed de las sidebars de Apple reutilizado como
  señal de organigrama).
- **D4 «Movimiento: springs + morphs + transiciones de lensing»** — springs en todo (drag, pan,
  barra de propuesta); morph/shape-shift entre estados (composer→tarjeta de propuesta→elemento
  aplicado) en vez de cortes; materializar/desmaterializar MODULANDO el lensing, nunca fades
  planos; disolución de borde de scroll donde el contenido del lienzo pasa bajo el chrome de
  vidrio. Path de reduced-motion: desactivar elasticidad, reducir intensidad, cambiar
  scale/move por DISSOLVE — el vidrio se vuelve más FROSTIER (Reduce Transparency de Apple) y
  la interfaz queda calmada, no rota.
- **D5 «Hermoso Y accesible (el stack no negociable)»** — variante REGULAR para toda superficie
  con texto (panel de agente, tarjetas de propuesta, sidebars); variante CLEAR solo sobre
  regiones ricas en media del lienzo con la regla de oscurecido del 35 %; colores vibrant sobre
  materiales; contraste probado contra el backdrop MÁS ocupado; control de usuario de
  transparencia/contraste que cambia vidrio→sólido (los modificadores automáticos de Apple
  expuestos como ajuste de FATHOM); nunca vidrio sobre vidrio; movimiento opcional y
  cancelable.
- **D6 «Ontología al frente sin clutter»** — relaciones = caminos de luz refractivos (visibles
  a través del vidrio, agudizados al cristalizar); clases de prioridad = intensidad de tinte en
  los bordes de vidrio; eventos por nivel = ondas de iluminación interna en su ubicación del
  lienzo; registro de comandos = la historia de scroll-edge de lo que pasó bajo el vidrio;
  rutinas = chips de vidrio banked. El vidrio solo en la capa funcional → la capa semántica
  sigue siendo la protagonista quieta y legible; el vidrio ENMARCA la ontología en vez de
  cubrirla.

## Resoluciones del padre (aplicadas)

1. **Vidrio vs retención de contexto** → presupuestos de blur POR ZONA (toolbar 16 px, sidebar
   18 px, tarjeta de propuesta 14 px, chrome de borde de lienzo 22 px); legibilidad probada en
   cada zona (gate 2 + gate 3).
2. **¿El contenido del lienzo recibe vidrio?** → NO. Los elementos del lienzo siguen sin
   vidrio (capa de contenido); solo chrome flotante + overlays de propuesta son vidrio (D1).
3. **Futurist vs easy** → presupuesto de contención: vidrio solo en capa funcional + efectos de
   presencia de agente; se exige en revisión.
4. **Caos de glow multi-agente** → zonas de aislamiento de foco; el artboard prototipa 3 agentes
   concurrentes sobre un lienzo de vidrio con «aislar foco» activo.
5. **Reduced-motion vs «smooth transitions»** → variante de vidrio de reduced-motion definida
   explícitamente: dissolve + vidrio más frostier, elasticidad desactivada.

## Mapeo ontología→visual, re-expresado en vidrio

| Dimensión | T12 (plano) | T13 (vidrio líquido) |
| --- | --- | --- |
| Relaciones tipadas | trazo por familia + chip `rel:<slug>` | caminos de luz refractivos (feDisplacementMap) + chip `rel:<slug>`; nítidos al cristalizar |
| Cristalización | barrido de condensación 220 ms | modulación de lensing 220 ms (scattering→concentrado) + ticks de evidencia materializándose; reduced-motion → estado estático |
| Procedencia | sigilos planos | sigilos como caminos de luz que se doblan entre nodos; metadata, nunca puerta |
| Organigrama | rail plano con filamentos | rail de vidrio con filamentos dirigidos; derrame de luz ambiental del agente como señal de propiedad |
| Eventos por nivel | bandeja + pulso | ondas de iluminación interna en la ubicación del evento; severidad enruta (alta→bandeja, baja/media→pulso) |
| Prioridad | anillos de presupuesto | intensidad de tinte en el borde de vidrio + anillo de presupuesto, palabra etiquetada |
| Rutinas | stencil fantasma | chips de vidrio banked; promoción con la misma condensación y la misma puerta violeta |
| Puerta de decisión (INV-07) | chip violeta plano | vidrio TINTADO violeta (tinte mapeado a brillo); tinte solo para decisiones |

## Lo que se hereda de T12 (se conserva, se re-expresa)

- El mapeo ontología→visual completo de la tabla anterior.
- La puerta violeta (INV-07): toda mutación del agente llega pendiente y solo sale por decisión
  humana; ahora vidrio tintado.
- El barrido de condensación como único movimiento firma de arista: 220 ms, ahora como modulación
  de lensing; reduced-motion → cambio de estado estático.
- La disciplina propuesta→decisión humana; nunca escrituras silenciosas; recuperabilidad visible.

## Stack de vidrio accesible (D5 en detalle)

- Receta de material: tint translúcido + `backdrop-filter: blur() saturate(>1)` + hairline
  1 px + sombra externa; fallback sólido cuando `backdrop-filter` no se soporta
  (`@supports not`).
- REGULAR (adaptive blur + luminosity) para superficies con texto; CLEAR solo sobre media rico
  con oscurecido ~35 %; nunca mezclar las dos variantes en la misma pila; nunca vidrio sobre
  vidrio (chips dentro de paneles de vidrio son wells planos).
- Modificadores del sistema respetados automáticamente: `prefers-reduced-transparency: reduce`
  → vidrio más frostier/opaco; `prefers-contrast: more` → tinta en blanco/negro + borde de
  contraste; `prefers-reduced-motion: reduce` → dissolve, sin elasticidad, vidrio frostier.
- Control de usuario «material: líquido / sólido» en la toolbar: expone el cambio vidrio→sólido
  como ajuste de FATHOM (no solo como modificador del sistema).
- Contraste: probado contra el backdrop más ocupado; la sonda del gate 3 compone los fondos
  translúcidos en cadena (alpha compositing) en vez de medir contra el ancestro opaco, para que
  el vidrio no cuele contraste.

## Movimiento

- Springs como motion de primer orden (integrador rAF con stiffness/damping) para entrada de
  tarjeta de propuesta y barra de handoff; equivalent web de la «gel-like flexibility» de Apple.
- Morph/shape-shift composer→propuesta→aplicado; materializar/desmaterializar modulando
  lensing, nunca fades planos.
- Iluminación interna desde el punto de contacto sobre el vidrio cercano (pointerdown).
- Todo movimiento opcional y cancelable; `prefers-reduced-motion` → dissolve mudo + vidrio
  frostier (patrón canónico MDN), elasticidad desactivada.

## Restricciones

- UN archivo HTML autocontenido: CSS/JS/SVG inline; solo system font stacks; NUNCA URLs/CDNs/
  fuentes/imagágenes/scripts remotos. `backdrop-filter` permitido (es CSS, no recurso
  externo) con fallback sólido obligatorio.
- WCAG AA en contraste medido (gate 3 no negociable); foco visible; landmarks semánticos;
  objetivos táctiles ≥ 48 px; `prefers-reduced-motion` para TODO movimiento.
- Additivo en DESIGN.md: familia `g-*` nueva; no romper ni renombrar tokens existentes.
- El artboard 15 se conserva (el manifest guarda direcciones anteriores).

## No-objetivos

- Nada de vidrio en la capa de contenido (el lienzo sigue nítido).
- Nada de vidrio sobre vidrio; nada de tinte fuera de decisiones.
- Ninguna escritura silenciosa; ninguna puerta que el vidrio pueda tapar.
- Sin dependencias excalidraw/tldraw; sin View Transitions (diferido al ADR 0007).

## Fuentes (absorción istari-explorer, 2026-12)

- Apple WWDC25 session 219 + HIG Materials: liquid glass como meta-material digital; lensing;
  capas highlight/shadow/inner illumination; adaptatividad; scroll edge; tinting mapeado a
  brillo; modificadores de accesibilidad; reglas HIG (capa funcional distinta, «use
  sparingly», «avoid glass on glass», variantes REGULAR vs CLEAR, 35 % de oscurecido).
- Glassmorphism web: receta tint+blur+saturate+hairline; contraste contra el backdrop más
  ocupado; más blur sobre fondos intrincados; ajuste de usuario de transparencia/contraste.
- Nimbus: cursores fantasma y presencia ambiental («el cursor dice a la habitación dónde trabaja
  el agente; no le da autoridad»); anillos de selección de contexto; overlays de borrador no
  destructivos; staging drawer; zonas de aislamiento de foco.
- toucan (lienzo AI en vivo): propuestas DASHED con barra Accept/Reject («nada es final hasta
  que tú lo digas»); agente trabajando = status pill + anillo suave + cursor; ediciones que
  brillan brevemente con el nombre del agente; agente que gira sticky verde con respuesta de una
  línea, nunca borra; steer de turno en curso; relay de exec por el editor real (mismo undo).
- motion.dev useSpring (stiffness/damping) como motion físico web; MDN
  `prefers-reduced-motion` → dissolve mudo.