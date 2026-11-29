/**
 * Genera public/assets/sim/js/digit-core.js a partir de las fuentes ESM del bot:
 *   src/external/bot-skeleton/utils/digit-contracts.js   (reglas de Matches / Differs / Even / Odd / Over / Under)
 *   src/external/bot-skeleton/utils/digit-analytics.js   (economía, estadística, sugerencias, backtesting)
 *   src/external/bot-skeleton/utils/recovery-strategy.js (recuperación de pérdidas, objetivo de ganancia, límites)
 *
 * Home (public/home.html) es una página estática sin bundler; este script evita duplicar las reglas:
 * el archivo generado es la MISMA lógica, envuelta en un IIFE que expone `window.DigitCore`.
 *
 *   node scripts/sync-digit-core.js           escribe el archivo
 *   node scripts/sync-digit-core.js --check   falla (exit 1) si el archivo generado no está al día
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const UTILS = path.join(ROOT, 'src/external/bot-skeleton/utils');
const TARGET = path.join(ROOT, 'public/assets/sim/js/digit-core.js');
const SOURCES = ['digit-contracts.js', 'digit-analytics.js', 'recovery-strategy.js'];

const transform = source => {
    // Quita los imports internos (todo queda en el mismo ámbito del IIFE).
    let code = source.replace(/^import[\s\S]*?from\s+'\.\/[\w-]+';\n/gm, '');
    code = code.replace(/^export const /gm, 'const ');
    if (/^export\s/m.test(code)) throw new Error('digit-core: solo se admiten `export const` en las fuentes.');
    return code;
};

const exportedNames = source => [...source.matchAll(/^export const (\w+)/gm)].map(m => m[1]);

const build = () => {
    const sources = SOURCES.map(file => fs.readFileSync(path.join(UTILS, file), 'utf8'));
    const names = sources.flatMap(exportedNames);
    const body = sources.map(transform).join('\n');
    return `/* AUTO-GENERADO por scripts/sync-digit-core.js — NO editar a mano.
 * Fuentes: src/external/bot-skeleton/utils/{${SOURCES.join(',')}}
 * Expone window.DigitCore con las mismas reglas de dígitos que usa el bot (Blockly / motor de trading). */
(function (global) {
'use strict';
${body}
var api = { ${names.join(', ')} };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.DigitCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
`;
};

const main = () => {
    const output = build();
    if (process.argv.includes('--check')) {
        const current = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, 'utf8') : '';
        if (current !== output) {
            console.error('❌ public/assets/sim/js/digit-core.js está desactualizado. Ejecuta: node scripts/sync-digit-core.js');
            process.exit(1);
        }
        console.log('✅ digit-core.js está al día');
        return;
    }
    fs.mkdirSync(path.dirname(TARGET), { recursive: true });
    fs.writeFileSync(TARGET, output);
    console.log('✅ digit-core.js generado');
};

if (require.main === module) main();
module.exports = { build };
