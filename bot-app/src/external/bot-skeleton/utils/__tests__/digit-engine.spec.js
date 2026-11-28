import { evaluateDigitContract, formatDigitBarrier, getLastDigitFromQuote, parseDigit } from '../digit-contracts';

// Motor UMD que usa Home (Digit Analyzer). Se prueba aquí y se cruza con digit-contracts.js.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const E = require('../../../../../public/assets/sim/js/digit-engine.js');

const seq = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
// Generador pseudoaleatorio determinista (LCG) para muestras uniformes reproducibles.
const lcg = seed => {
    let s = seed;
    return () => {
        s = (s * 1664525 + 1013904223) % 4294967296;
        return s / 4294967296;
    };
};
const uniform = (n, seed = 7) => {
    const r = lcg(seed);
    return seq(n, () => Math.floor(r() * 10));
};

describe('DigitEngine: último dígito y precisión del símbolo', () => {
    it.each([
        [1234.5, 2, 0],
        [1234.5, 1, 5],
        [1234.56, 2, 6],
        [100, 2, 0],
        [0.1, 5, 0],
        [9.1, 3, 0],
        ['1234.50', undefined, 0],
        ['5432.109', undefined, 9],
    ])('quote %p pip %p -> %p', (quote, pip, expected) => {
        expect(E.lastDigitOfQuote(quote, pip)).toBe(expected);
    });

    it('devuelve null para entradas no numéricas', () => {
        expect(E.lastDigitOfQuote(NaN, 2)).toBeNull();
        expect(E.lastDigitOfQuote('', 2)).toBeNull();
        expect(E.lastDigitOfQuote(undefined, 2)).toBeNull();
    });

    it('paridad con digit-contracts.js (una sola regla de verdad)', () => {
        const quotes = [1234.5, 99.99, 0.00001, 7, 12345.678, '88.40', '3.14159'];
        quotes.forEach(q => {
            [undefined, 0, 1, 2, 3, 5].forEach(pip => {
                expect(E.lastDigitOfQuote(q, pip)).toBe(getLastDigitFromQuote(q, pip));
            });
        });
        ['0', '9', 5, -1, 10, '5.5', '', null, 'x', ' 7 '].forEach(v => {
            expect(E.parseDigit(v)).toBe(parseDigit(v));
        });
        const types = ['DIGITMATCH', 'DIGITDIFF', 'DIGITEVEN', 'DIGITODD', 'DIGITOVER', 'DIGITUNDER'];
        types.forEach(type => {
            [0, 1, 5, 8, 9].forEach(pred => {
                for (let d = 0; d <= 9; d++) {
                    const a = E.isWin(type, pred, d);
                    const b = evaluateDigitContract(type, pred, String(d)) === 'win';
                    // Over 9 / Under 0 no son válidos en la API; el motor y las reglas siguen coincidiendo.
                    expect(a).toBe(b);
                }
            });
        });
    });
});

describe('DigitEngine: Matches', () => {
    it.each([0, 1, 9])('predicción %p gana solo con ese dígito', pred => {
        for (let d = 0; d <= 9; d++) expect(E.isWin('DIGITMATCH', pred, d)).toBe(d === pred);
    });
    it('predicción inválida no evalúa', () => {
        expect(E.isWin('DIGITMATCH', 10, 3)).toBeNull();
        expect(E.isWin('DIGITMATCH', -1, 3)).toBeNull();
        expect(E.isWin('DIGITMATCH', '', 3)).toBeNull();
        expect(E.isWin('DIGITMATCH', '5.5', 5)).toBeNull();
    });
    it('barrera = texto con el entero', () => {
        expect(formatDigitBarrier(0)).toBe('0');
        expect(formatDigitBarrier('9')).toBe('9');
        expect(formatDigitBarrier(10)).toBeUndefined();
    });
    it('probabilidad teórica 10 %', () => {
        expect(E.theoreticalProbability('DIGITMATCH', 3)).toBe(0.1);
        expect(E.theoreticalProbability('DIGITMATCH', null)).toBeNull();
    });
});

describe('DigitEngine: Even / Odd', () => {
    it.each([0, 2, 4, 6, 8])('Even gana con %p y Odd pierde', d => {
        expect(E.isWin('DIGITEVEN', undefined, d)).toBe(true);
        expect(E.isWin('DIGITODD', undefined, d)).toBe(false);
    });
    it.each([1, 3, 5, 7, 9])('Odd gana con %p y Even pierde', d => {
        expect(E.isWin('DIGITODD', undefined, d)).toBe(true);
        expect(E.isWin('DIGITEVEN', undefined, d)).toBe(false);
    });
    it('ignora cualquier predicción/barrera de Matches', () => {
        expect(E.isWin('DIGITEVEN', 3, 4)).toBe(true);
        expect(E.isWin('DIGITODD', 4, 3)).toBe(true);
    });
    it('probabilidad teórica 50 %', () => {
        expect(E.theoreticalProbability('DIGITEVEN')).toBe(0.5);
        expect(E.theoreticalProbability('DIGITODD')).toBe(0.5);
    });
});

describe('DigitEngine: economía (payout ≠ ganancia neta)', () => {
    // Ilustrativo: 7.33 por cada 1 USD (NO cotización real).
    it.each([
        [1, 7.33, 6.33],
        [5, 36.65, 31.65],
        [10, 73.3, 63.3],
    ])('stake %p payout %p -> neto %p', (stake, payout, net) => {
        const e = E.quoteEconomics({ ask_price: stake, payout, stake }, 'DIGITMATCH', 4);
        expect(e.net).toBeCloseTo(net, 6);
        expect(e.maxLoss).toBe(stake);
        expect(e.ratio).toBeCloseTo(7.33, 6);
        expect(e.breakEven).toBeCloseTo(0.1364, 3);
    });
    it('probabilidad de equilibrio = 1/R y distinta de la probabilidad teórica', () => {
        const e = E.quoteEconomics({ ask_price: 1, payout: 7.33 }, 'DIGITMATCH', 4);
        expect(e.breakEven).toBeCloseTo(1 / 7.33, 10);
        expect(e.theoreticalProbability).toBe(0.1);
        expect(e.breakEven).not.toBe(e.theoreticalProbability);
        expect(e.theoreticalEV).toBeCloseTo(0.1 * 7.33 - 1, 10); // negativo bajo uniformidad
    });
    it('Even y Odd pueden tener payouts distintos', () => {
        const even = E.quoteEconomics({ ask_price: 10, payout: 19.5 }, 'DIGITEVEN');
        const odd = E.quoteEconomics({ ask_price: 10, payout: 19.2 }, 'DIGITODD');
        expect(even.net).toBeCloseTo(9.5, 9);
        expect(odd.net).toBeCloseTo(9.2, 9);
        expect(even.breakEven).toBeLessThan(odd.breakEven);
        expect(even.theoreticalEV).toBeCloseTo(0.5 * 19.5 - 10, 9);
    });
    it('sin propuesta válida no inventa nada', () => {
        expect(E.quoteEconomics(null, 'DIGITMATCH', 1)).toBeNull();
        expect(E.quoteEconomics({ ask_price: 0, payout: 5 }, 'DIGITEVEN')).toBeNull();
        expect(E.quoteEconomics({ ask_price: 1, payout: 0 }, 'DIGITEVEN')).toBeNull();
    });
});

describe('DigitEngine: estadísticas', () => {
    it('frecuencia, porcentaje y distribución acumulada', () => {
        const digits = seq(200, i => i % 10);
        const s = E.computeStats(digits, 100);
        expect(s.n).toBe(100);
        expect(s.counts).toEqual(seq(10, () => 10));
        s.pct.forEach(p => expect(p).toBeCloseTo(10, 9));
        expect(s.cumulative[9]).toBeCloseTo(1, 9);
        expect(s.even).toBe(50);
        expect(s.odd).toBe(50);
    });
    it('rachas de dígito y de paridad', () => {
        const s = E.computeStats([1, 1, 1, 2, 3, 3, 4, 4, 4, 4], null);
        expect(s.currentDigit).toBe(4);
        expect(s.currentDigitStreak).toBe(4);
        expect(s.maxStreak[1]).toBe(3);
        expect(s.maxStreak[3]).toBe(2);
        // 1,1,1 (odd x3) 2 (even) 3,3 (odd x2) 4,4,4,4 (even x4)
        expect(s.parityStreak.max).toBe(4);
        expect(s.parityStreak.current).toBe(4);
        expect(s.parityStreak.currentKey).toBe('even');
        expect(s.alternations).toBe(3);
    });
    it('distancia en ticks desde la última aparición', () => {
        const s = E.computeStats([5, 0, 1, 2, 3], null);
        expect(s.distance[3]).toBe(0);
        expect(s.distance[5]).toBe(4);
        expect(s.distance[9]).toBeNull();
    });
    it('ventanas: marca no disponibles las que exceden los ticks', () => {
        const w = E.compareWindows(uniform(600), E.WINDOWS);
        expect(w.map(x => x.available)).toEqual([true, true, false, false, false]);
        expect(w[2].have).toBe(600);
        expect(w[1].stats.n).toBe(500);
    });
    it('datos insuficientes: sin chi-cuadrado ni sugerencia', () => {
        const s = E.computeStats(uniform(50), null);
        expect(s.sufficient).toBe(false);
        expect(s.chi).toBeNull();
        const sug = E.suggest(uniform(50), 'matches', 100);
        expect(sug.available).toBe(false);
        expect(sug.reason).toMatch(/insuficiente/i);
        expect(E.assessEdge(10, 50, E.quoteEconomics({ ask_price: 1, payout: 7.33 }, 'DIGITMATCH', 1)).message).toBe(
            E.INSUFFICIENT
        );
    });
    it('ticks duplicados / reconexiones no se cuentan dos veces', () => {
        const ticks = [
            { epoch: 1, quote: 100.1, pip_size: 2 },
            { epoch: 2, quote: 100.12, pip_size: 2 },
            { epoch: 2, quote: 100.12, pip_size: 2 }, // reenvío tras reconexión
            { epoch: 1, quote: 100.1, pip_size: 2 }, // historial solapado, desordenado
            { epoch: 3, quote: 100.3, pip_size: 2 },
        ];
        expect(E.digitsFromTicks(ticks)).toEqual([0, 2, 0]);
    });
    it('muestra uniforme: no hay anomalía; muestra sesgada: sí', () => {
        const u = E.computeStats(uniform(5000, 11), null);
        expect(u.chi.pValue).toBeGreaterThan(0.01);
        expect(u.chi.nonUniform).toBe(false);
        const r = lcg(3);
        const biased = seq(5000, () => (r() < 0.2 ? 7 : Math.floor(r() * 10)));
        const b = E.computeStats(biased, null);
        expect(b.chi.nonUniform).toBe(true);
        expect(b.mostFrequent).toBe(7);
        const sug = E.suggest(biased, 'matches', 5000);
        expect(sug.available).toBe(true);
        expect(sug.digit).toBe(7);
        expect(sug.experimental).toBe(true);
        expect(sug.limitation).toMatch(/no garantiza/i);
    });
    it('chi-cuadrado con valores conocidos', () => {
        expect(E.chiSquareP(16.919, 9)).toBeCloseTo(0.05, 3);
        expect(E.chiSquareP(21.666, 9)).toBeCloseTo(0.01, 3);
        expect(E.normalTwoSidedP(1.96)).toBeCloseTo(0.05, 3);
    });
});

describe('DigitEngine: evaluación de ventaja', () => {
    const econ = E.quoteEconomics({ ask_price: 1, payout: 7.33 }, 'DIGITMATCH', 3);
    it('frecuencia uniforme (10 %) < equilibrio (13.6 %): sin ventaja', () => {
        const a = E.assessEdge(500, 5000, econ, 10);
        expect(a.status).toBe('no_edge');
        expect(a.estimatedEV).toBeLessThan(0);
    });
    it('solo hay indicio cuando el IC inferior supera el equilibrio', () => {
        const a = E.assessEdge(1000, 5000, econ, 10); // 20 % observado
        expect(a.status).toBe('possible_edge');
        expect(a.message).toMatch(/no es una garantía/i);
    });
});

describe('DigitEngine: sugerencias y registro', () => {
    it('registra metodología, datos y resultado posterior', () => {
        const sug = { available: true, contract: 'DIGITMATCH', digit: 3, method: 'm', window: 500, data: { n: 500 }, pValue: 0.001 };
        const q = E.quoteEconomics({ ask_price: 1, payout: 7.33 }, 'DIGITMATCH', 3);
        let rec = E.newSuggestionRecord(sug, { id: 'a', ts: 1, symbol: 'R_100', duration: 2, quote: q, entryCount: 10 });
        const digits = seq(11, () => 0);
        expect(E.resolveSuggestion(rec, digits).status).toBe('pending'); // sale en el índice 11, aún no existe
        digits.push(3);
        rec = E.resolveSuggestion(rec, digits);
        expect(rec.status).toBe('win');
        expect(rec.pnl).toBeCloseTo(6.33, 6);
        expect(rec.method).toBe('m');
        expect(rec.window).toBe(500);
        const sum = E.summarizeRecords([rec]);
        expect(sum.hitRate).toBe(1);
        expect(sum.note).toMatch(/pequeña/i);
    });
    it('sin cotización real el P/L queda en null (no se inventa)', () => {
        const rec = E.newSuggestionRecord(
            { contract: 'DIGITEVEN', method: 'm', window: 100, data: {} },
            { id: 'b', ts: 1, symbol: 'R_10', duration: 1, quote: null, entryCount: 3 }
        );
        const done = E.resolveSuggestion(rec, [1, 1, 1, 2]);
        expect(done.status).toBe('win');
        expect(done.pnl).toBeNull();
        expect(E.summarizeRecords([done]).pnl).toBeNull();
    });
});

describe('DigitEngine: simulador / backtest', () => {
    it('estrategia fija: balance, aciertos y drawdown coherentes', () => {
        // Even siempre; dígitos alternando par/impar; duración 1 => gana en índices pares de salida.
        const digits = [1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 1];
        const r = E.backtest(digits, { contract: 'DIGITEVEN', strategy: 'fixed', duration: 1, stake: 1, payout: 1.9, initialBalance: 100 });
        expect(r.assumedPayout).toBe(true);
        expect(r.mode).toBe('backtest');
        expect(r.trades).toBe(10);
        expect(r.wins + r.losses).toBe(10);
        expect(r.wins).toBe(5);
        expect(r.finalBalance).toBeCloseTo(100 + 5 * 0.9 - 5, 9);
        expect(r.maxDrawdown).toBeCloseTo(1.4, 9); // pico 100.9 -> mínimo 99.5
        expect(r.curve.length).toBe(11);
        expect(r.breakEven).toBeCloseTo(1 / 1.9, 9);
    });
    it('duración > 1: operaciones sin solaparse', () => {
        const digits = seq(31, () => 4);
        const r = E.backtest(digits, { contract: 'DIGITMATCH', digit: 4, strategy: 'fixed', duration: 5, stake: 1, payout: 9, initialBalance: 0 });
        expect(r.trades).toBe(6);
        expect(r.wins).toBe(6);
        expect(r.pnl).toBeCloseTo(48, 9);
    });
    it('NO usa información futura: cambiar el futuro no altera decisiones pasadas', () => {
        const base = uniform(3000, 21);
        const altered = base.slice();
        for (let i = 2000; i < altered.length; i++) altered[i] = (altered[i] + 5) % 10;
        const cfg = { contract: 'DIGITMATCH', strategy: 'most_frequent', window: 500, duration: 1, stake: 1, payout: 7.33 };
        const a = E.backtest(base, cfg).tradeList.filter(t => t.index < 1999);
        const b = E.backtest(altered, cfg).tradeList.filter(t => t.index < 1999);
        expect(a.map(t => t.digit)).toEqual(b.map(t => t.digit));
        expect(a.length).toBeGreaterThan(0);
    });
    it('datos uniformes: Matches con payout 7.33 no es rentable en promedio y se marca como supuesto', () => {
        const r = E.backtest(uniform(20000, 5), { contract: 'DIGITMATCH', digit: 3, strategy: 'fixed', duration: 1, stake: 1, payout: 7.33 });
        expect(r.expectancyPerTrade).toBeLessThan(0.1);
        expect(r.note).toMatch(/ASUMIDO/);
        expect(r.byPeriod.length).toBe(4);
        expect(r.byPeriod.reduce((s, p) => s + p.trades, 0)).toBe(r.trades);
    });
    it('estrategia gated no opera sin evidencia', () => {
        const r = E.backtest(uniform(3000, 9), { contract: 'DIGITMATCH', strategy: 'gated', window: 500, duration: 1, stake: 1, payout: 7.33 });
        expect(r.trades).toBeLessThan(300); // casi nunca hay rechazo de uniformidad
    });
});
