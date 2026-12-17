# Maraca y pandereta

Una página que convierte el celular en una maraca o una pandereta. Ábrela, toca la pantalla una vez y sacude.

- `index.html`: la página, el permiso del sensor de movimiento y el dibujo.
- `synth.js`: el sonido, con un modelo físico por instrumento.

**Maraca.** Simula 90 semillas dentro de una esfera, movidas por el
acelerómetro. Cada choque contra la pared dispara un grano corto de sonido.
El timbre de los granos sale del espectro de una grabación real de dominio público:
[Maracas.ogg](https://commons.wikimedia.org/wiki/File:Maracas.ogg), Wikimedia Commons.

**Pandereta.** Simula 8 pares de sonajas que se deslizan y chocan contra el aro y entre sí. Al
tocar la pantalla suena el parche. Las frecuencias y la duración de las sonajas se midieron en
grabaciones CC0 de [VCSL](https://github.com/sgossner/VCSL) y
[VSCO 2 CE](https://github.com/sgossner/VSCO-2-CE). El parche no tiene grabación de referencia.
Enlace directo: https://uxdaniel.github.io/maraca/#pandereta

No hay build ni dependencias. El sensor solo funciona por HTTPS.

## Contador

La página suma en [Abacus](https://abacus.jasoncameron.dev), un servicio externo gratuito. No muestra
el número. Para verlo:

- Veces que se abrió: https://abacus.jasoncameron.dev/get/uxdaniel-maraca/visitas
- Veces que se sacudió (una por apertura): https://abacus.jasoncameron.dev/get/uxdaniel-maraca/sacudidas

Cualquiera que tenga estos enlaces puede ver los números. Un contador se borra tras unos 6 meses sin visitas.
