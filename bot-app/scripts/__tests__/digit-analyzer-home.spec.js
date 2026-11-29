/**
 * Integración del Digit Analyzer en Home: núcleo sincronizado con las fuentes del bot, tarjeta en
 * personalizaciones (móvil + escritorio), conexión con un WebSocket simulado, estadística con ticks
 * recibidos, cotizaciones reales (proposal) y persistencia.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('digit-core.js está sincronizado con las fuentes del bot', () => {
    it('el archivo generado coincide con build()', () => {
        const { build } = require('../sync-digit-core.js');
        expect(read('public/assets/sim/js/digit-core.js')).toBe(build());
    });

    it('expone las mismas reglas que usa el motor (una sola fuente de verdad)', () => {
        const DC = require(path.join(ROOT, 'public/assets/sim/js/digit-core.js'));
        expect(Object.keys(DC.DIGIT_CONTRACT_RULES).sort()).toEqual(['DIGITDIFF', 'DIGITEVEN', 'DIGITMATCH', 'DIGITODD', 'DIGITOVER', 'DIGITUNDER']);
        expect(DC.evaluateDigitContract('DIGITMATCH', 4, '10.24')).toBe('win');
        expect(DC.formatDigitBarrier(4)).toBe('4');
    });
});

describe('Home: markup', () => {
    const home = read('public/home.html');
    it('tarjeta en personalizaciones con interruptor, estado y botón funcionales', () => {
        expect(home).toContain('id="digitAnalyzerCard"');
        expect(home).toContain('data-da-toggle');
        expect(home).toContain('data-da-status');
        expect(home).toContain('data-da-open');
    });
    it('carga estilos, núcleo y analizador (en ese orden)', () => {
        expect(home).toContain('assets/sim/css/digit-analyzer.css');
        expect(home.indexOf('digit-core.js')).toBeGreaterThan(-1);
        expect(home.indexOf('digit-core.js')).toBeLessThan(home.indexOf('digit-analyzer.js'));
    });
    it('el panel de escritorio (deriv-shell) incluye la tarjeta y carga el analizador bajo demanda', () => {
        const shell = read('public/assets/sim/js/deriv-shell.js');
        expect(shell).toContain('id="ppDigitAnalyzer"');
        expect(shell).toContain('ensureDigitAnalyzer');
    });
});

class FakeWS {
    constructor(url) {
        this.url = url;
        this.readyState = 0;
        this.sent = [];
        FakeWS.instances.push(this);
        setTimeout(() => {
            this.readyState = 1;
            this.onopen && this.onopen();
        }, 0);
    }
    send(raw) {
        const msg = JSON.parse(raw);
        this.sent.push(msg);
        const reply = FakeWS.handler(msg);
        if (reply) setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ req_id: msg.req_id, ...reply }) }), 0);
    }
    close() {
        this.readyState = 3;
        this.onclose && this.onclose();
    }
    push(obj) {
        this.onmessage && this.onmessage({ data: JSON.stringify(obj) });
    }
}
FakeWS.instances = [];

const flush = async (n = 6) => {
    for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0));
};

describe('Digit Analyzer con WebSocket simulado', () => {
    let UI;
    const symbol = 'R_100';
    // 600 ticks con 2 decimales (pip_size 2). La API envía números JSON: 100.5 llega sin el cero final,
    // y el dígito correcto (0) solo se obtiene formateando con la precisión del instrumento.
    const prices = Array.from({ length: 600 }, (_, i) => Number((100 + (i % 10) / 100).toFixed(2)));
    const times = prices.map((_, i) => 1700000000 + i);

    beforeEach(() => {
        jest.resetModules();
        FakeWS.instances = [];
        localStorage.clear();
        document.body.innerHTML = `
          <div id="digitAnalyzerCard">
            <input type="checkbox" data-da-toggle>
            <p data-da-status></p>
            <button type="button" data-da-open>Abrir panel</button>
          </div>`;
        window.WebSocket = FakeWS;
        window.history.replaceState(null, '', '/');
        FakeWS.handler = msg => {
            if (msg.active_symbols) return { msg_type: 'active_symbols', active_symbols: [{ underlying_symbol: symbol, display_name: 'Volatility 100 Index', market: 'synthetic_index', pip_size: 2 }] };
            if (msg.ticks_history) {
                return { msg_type: 'history', pip_size: 2, subscription: { id: 'sub-1' }, history: { times, prices }, echo_req: msg };
            }
            if (msg.proposal) {
                const payouts = { DIGITMATCH: 9.55, DIGITEVEN: 1.95, DIGITODD: 1.9 };
                return { msg_type: 'proposal', proposal: { ask_price: msg.amount, payout: msg.amount * payouts[msg.contract_type], longcode: 'x' } };
            }
            if (msg.ping) return { msg_type: 'ping', ping: 'pong' };
            return { msg_type: 'forget', forget: 1 };
        };
        window.DigitCore = require(path.join(ROOT, 'public/assets/sim/js/digit-core.js'));
        delete window.DigitAnalyzerUI;
        UI = require(path.join(ROOT, 'public/assets/sim/js/digit-analyzer.js'));
    });

    afterEach(() => {
        UI && UI.setEnabled(false);
    });

    it('desactivado: no abre conexión y no muestra datos de ejemplo', () => {
        expect(FakeWS.instances).toHaveLength(0);
        expect(document.querySelector('[data-da-status]').textContent).toBe('Desactivado');
        UI.open();
        const overlay = document.getElementById('daOverlay');
        expect(overlay.hidden).toBe(false);
        expect(overlay.textContent).toContain('No se muestran datos de ejemplo');
        expect(UI.getState().ticks).toHaveLength(0);
    });

    it('activar abre UNA conexión, carga ticks reales y calcula frecuencias exactas', async () => {
        UI.setEnabled(true);
        UI.setEnabled(true); // doble activación: no duplica la suscripción
        await flush();
        expect(FakeWS.instances).toHaveLength(1);
        expect(FakeWS.instances[0].url).toBe('wss://api.derivws.com/trading/v1/options/ws/public');
        const histories = FakeWS.instances[0].sent.filter(m => m.ticks_history);
        expect(histories[0]).toMatchObject({ ticks_history: symbol, subscribe: 1, style: 'ticks' });
        const st = UI.getState();
        expect(st.status).toBe('live');
        expect(st.ticks).toHaveLength(600);
        expect(st.pip).toBe(2);
        // Dígito esperado = último carácter de la cotización con 2 decimales (100.50 -> 0, 100.07 -> 7).
        const expected = prices.map(p => Number(p.toFixed(2).slice(-1)));
        expect(st.ticks.map(t => t.digit)).toEqual(expected);
        expect(prices.some(p => !/\.\d{2}$/.test(String(p)))).toBe(true); // el JSON pierde ceros finales (100.00 -> 100)
        const a = window.DigitCore.analyzeDigits(st.ticks);
        expect(a.counts).toEqual(Array(10).fill(60));
        expect(a.n).toBe(600);
        UI._internals.render();
        UI.open('analysis');
        const text = document.getElementById('daOverlay').textContent;
        expect(text).toContain('600');
        expect(text).not.toContain('Sin datos');
    });

    it('un tick duplicado o repetido tras reconectar no suma dos veces', async () => {
        UI.setEnabled(true);
        await flush();
        const ws = FakeWS.instances[0];
        const before = UI.getState().ticks.length;
        const last = times[times.length - 1] + 1;
        ws.push({ msg_type: 'tick', tick: { symbol, epoch: last, quote: 100.07, pip_size: 2 } });
        ws.push({ msg_type: 'tick', tick: { symbol, epoch: last, quote: 100.07, pip_size: 2 } });
        expect(UI.getState().ticks).toHaveLength(before + 1);
        expect(UI.getState().duplicates).toBe(1);
        // tick de otro símbolo: se ignora
        ws.push({ msg_type: 'tick', tick: { symbol: 'R_50', epoch: last + 1, quote: 1.23, pip_size: 2 } });
        expect(UI.getState().ticks).toHaveLength(before + 1);
        expect(UI.getState().ticks[before].digit).toBe(7); // 100.07 -> 7 (con pip 2)
    });

    it('cotiza Matches con barrier (texto) y Even/Odd SIN barrier; calcula equilibrio real', async () => {
        UI.setEnabled(true);
        await flush();
        UI.open('quotes');
        await flush(10);
        const proposals = FakeWS.instances[0].sent.filter(m => m.proposal);
        const byType = Object.fromEntries(proposals.map(p => [p.contract_type, p]));
        expect(byType.DIGITMATCH.barrier).toBe(String(UI.getState().settings.digit));
        expect(typeof byType.DIGITMATCH.barrier).toBe('string');
        expect(byType.DIGITEVEN).not.toHaveProperty('barrier');
        expect(byType.DIGITODD).not.toHaveProperty('barrier');
        expect(byType.DIGITMATCH.underlying_symbol).toBe(symbol);
        expect(byType.DIGITMATCH.duration_unit).toBe('t');
        UI._internals.render();
        const text = document.getElementById('daOverlay').textContent;
        expect(text).toMatch(/10[.,]47\s?%/); // 1 / 9.55 = 10.47 % (equilibrio de Matches)
        expect(text).toMatch(/51[.,]28\s?%/); // 1 / 1.95 = 51.28 % (Even)
        expect(text).toMatch(/52[.,]63\s?%/); // 1 / 1.90 = 52.63 % (Odd): payouts distintos
        expect(text).toContain('no es la probabilidad real de ganar');
    });

    it('persiste la configuración y no pisa otras claves del almacenamiento', async () => {
        localStorage.setItem('otra-clave', 'intacta');
        UI.setEnabled(true);
        await flush();
        const saved = JSON.parse(localStorage.getItem('tradelab-digit-analyzer'));
        expect(saved.enabled).toBe(true);
        expect(localStorage.getItem('otra-clave')).toBe('intacta');
    });

    it('si el servidor rechaza la cotización no se inventa ninguna', async () => {
        const original = FakeWS.handler;
        FakeWS.handler = msg => (msg.proposal ? { msg_type: 'proposal', error: { code: 'ContractBuyValidationError', message: 'Trading is not offered for this duration.' } } : original(msg));
        UI.setEnabled(true);
        await flush();
        UI.open('quotes');
        await flush(10);
        UI._internals.render();
        expect(Object.keys(UI.getState().quotes)).toHaveLength(0);
        expect(document.getElementById('daOverlay').textContent).toContain('No se pudo obtener la cotización');
    });

    it('desactivar cierra el socket y vuelve a "Desactivado"', async () => {
        UI.setEnabled(true);
        await flush();
        UI.setEnabled(false);
        expect(FakeWS.instances[0].readyState).toBe(3);
        expect(UI.getState().status).toBe('disabled');
    });
});
