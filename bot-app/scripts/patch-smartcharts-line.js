/**
 * Línea principal del gráfico más gruesa/oscura (como el gráfico de Deriv de
 * referencia). El trazo lo pinta el motor Flutter de
 * @deriv-com/smartcharts-champion (dist/chart/main.dart.js), que no expone
 * ninguna opción para el grosor: el estilo de línea del tema claro y del
 * oscuro está fijo en 1 px. Este script cambia SOLO ese valor (1 -> 2) en la
 * copia de node_modules antes de compilar. Es idempotente y no toca nada más.
 *
 * La variante .wasm (skwasm) solo se usa con crossOriginIsolated (cabeceras
 * COOP/COEP), que esta app no envía, así que siempre carga esta versión JS.
 */
const fs = require('fs');
const path = require('path');

const THICKNESS = 2;

let file;
try {
    file = path.join(
        path.dirname(require.resolve('@deriv-com/smartcharts-champion/package.json')),
        'dist/chart/main.dart.js'
    );
} catch (e) {
    console.warn('[patch-smartcharts-line] smartcharts no instalado; se omite.');
    process.exit(0);
}
if (!fs.existsSync(file)) {
    console.warn('[patch-smartcharts-line] no existe', file, '; se omite.');
    process.exit(0);
}

let src = fs.readFileSync(file, 'utf8');
// Estilo de línea principal (LineStyle con área: hasArea = !0) de cada tema.
const re = /new B\.bM\((\$\.[A-Za-z0-9_$]+),[0-9.]+,!0,4,new B\.rw\(/g;
let count = 0;
const out = src.replace(re, (_m, color) => {
    count += 1;
    return `new B.bM(${color},${THICKNESS},!0,4,new B.rw(`;
});
if (count === 0) {
    console.warn('[patch-smartcharts-line] no se encontró el estilo de línea (¿cambió la versión de smartcharts?).');
    process.exit(0);
}
if (out !== src) fs.writeFileSync(file, out);
console.log(`[patch-smartcharts-line] grosor de línea = ${THICKNESS}px (${count} temas).`);
