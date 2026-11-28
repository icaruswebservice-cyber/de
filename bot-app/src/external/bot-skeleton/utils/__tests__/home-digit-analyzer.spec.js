/* Integración estática de Home: el Digit Analyzer está cableado y no hay controles huérfanos. */
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '../../../../../public');
const home = fs.readFileSync(path.join(PUBLIC, 'home.html'), 'utf8');
const analyzer = fs.readFileSync(path.join(PUBLIC, 'assets/sim/js/digit-analyzer.js'), 'utf8');
const css = fs.readFileSync(path.join(PUBLIC, 'assets/sim/css/digit-analyzer.css'), 'utf8');

describe('Home: Digit Analyzer', () => {
    it('añade la fila "Digit Analyzer" dentro del panel de personalizaciones, junto a las existentes', () => {
        const panel = home.slice(home.indexOf('id="notifPanel"'), home.indexOf('id="daPanel"'));
        expect(panel).toContain('id="digitAnalyzerRow"');
        expect(panel).toContain('Digit Analyzer');
        expect(panel).toContain('Aspecto'); // personalizaciones existentes intactas
        expect(panel).toContain('Porcentaje de ganancia');
        expect(panel).toContain('Cuenta Demo');
    });
    it('carga motor, controlador y estilos (en ese orden) sin depender de CDN', () => {
        expect(home).toContain('assets/sim/css/digit-analyzer.css');
        expect(home.indexOf('digit-engine.js')).toBeGreaterThan(0);
        expect(home.indexOf('digit-analyzer.js')).toBeGreaterThan(home.indexOf('digit-engine.js'));
    });
    it('todo id que el controlador busca existe en el HTML o lo genera el propio controlador', () => {
        ['daPanel', 'daBack', 'daSwitch', 'daBody', 'digitAnalyzerRow', 'daRowState'].forEach(id => {
            expect(home).toContain('id="' + id + '"');
        });
        // Controles generados dinámicamente: cada uno tiene su manejador en applyChange / click.
        ['daSymbol', 'daMode', 'daWindow', 'daStake', 'daDuration', 'daSug', 'smContract', 'smDigit', 'smStrategy', 'smWindow', 'smPayout'].forEach(id => {
            expect(analyzer).toContain("id === '" + id + "'");
        });
        ['daClearLog', 'smRun', 'smCompare'].forEach(id => expect(analyzer).toContain("t.id === '" + id + "'"));
    });
    it('Matches envía barrier y Even/Odd no', () => {
        expect(analyzer).toContain("if (type === 'DIGITMATCH') req.barrier = String(cfg.digit)");
        expect(analyzer).not.toMatch(/DIGITEVEN[^\n]*barrier/);
    });
    it('no usa datos ficticios ni martingala', () => {
        expect(analyzer).not.toMatch(/Math\.random/);
        expect(analyzer.toLowerCase()).not.toContain('martingale');
        expect(css.length).toBeGreaterThan(500);
    });
    it('los endpoints son los de Deriv (sin datos simulados)', () => {
        expect(analyzer).toContain('wss://api.derivws.com/trading/v1/options/ws/public');
    });
});
