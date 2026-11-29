import {
    INSUFFICIENT_EDGE_MESSAGE,
    analyzeDigits,
    appendTick,
    assessEdge,
    buildPayoutTable,
    compareStrategies,
    compareWindows,
    computeEconomics,
    economicsFromProposal,
    generateSyntheticDigits,
    makeTick,
    mergeTicks,
    openHypotheticalTrade,
    resolveHypotheticalTrade,
    runBacktest,
    suggestMatchesDigit,
    suggestParity,
    summarizeTrades,
    ticksToDigits,
} from '../digit-analytics';

const ticksFrom = (digits, start = 1000) => digits.map((d, i) => ({ epoch: start + i, quote: 100 + d / 100, digit: d }));

describe('economía: payout, beneficio neto y probabilidad de equilibrio', () => {
    it('con ratio 7.33: beneficio neto = payout - stake y equilibrio = 1 / ratio (13.64%)', () => {
        const e = computeEconomics({ price: 1, payout: 7.33 });
        expect(e.net_profit).toBeCloseTo(6.33);
        expect(e.max_loss).toBe(1);
        expect(e.payout_ratio).toBeCloseTo(7.33);
        expect(e.breakeven_probability).toBeCloseTo(0.1364, 4);
        // El equilibrio NO es la probabilidad de ganar: sin probabilidad no hay expectativa.
        expect(e.win_probability).toBeNull();
        expect(e.expected_value).toBeNull();
    });

    it('tabla ilustrativa del enunciado ($1..$10 con ratio 7.33)', () => {
        const rows = buildPayoutTable(7.33);
        expect(rows).toHaveLength(10);
        expect(rows[0]).toEqual({ stake: 1, payout: 7.33, net_profit: 6.33 });
        expect(rows[1]).toEqual({ stake: 2, payout: 14.66, net_profit: 12.66 }); // 2*7.33 exacto
        expect(rows[9]).toEqual({ stake: 10, payout: 73.3, net_profit: 63.3 });
        expect(buildPayoutTable(0)).toEqual([]);
    });

    it('expectativa con probabilidad teórica: Matches 10% a 7.33 es negativa', () => {
        const e = computeEconomics({ price: 1, payout: 7.33, win_probability: 0.1 });
        expect(e.expected_value).toBeCloseTo(0.1 * 7.33 - 1);
        expect(e.expected_value).toBeLessThan(0);
        expect(e.edge_vs_breakeven).toBeLessThan(0);
    });

    it('sin precio o payout reales devuelve null (no se inventa nada)', () => {
        expect(computeEconomics({ price: 1 })).toBeNull();
        expect(computeEconomics({ payout: 2 })).toBeNull();
        expect(computeEconomics({ price: 0, payout: 2 })).toBeNull();
        expect(economicsFromProposal(null, 'DIGITMATCH', 1, 1)).toBeNull();
    });

    it('Even y Odd pueden tener payouts distintos: se calculan por separado', () => {
        const even = economicsFromProposal({ ask_price: 10, payout: 19.5 }, 'DIGITEVEN', null, 10);
        const odd = economicsFromProposal({ ask_price: 10, payout: 19.1 }, 'DIGITODD', null, 10);
        expect(even.breakeven_probability).toBeCloseTo(10 / 19.5);
        expect(odd.breakeven_probability).toBeCloseTo(10 / 19.1);
        expect(even.net_profit).toBeCloseTo(9.5);
        expect(odd.net_profit).toBeCloseTo(9.1);
        expect(even.probability_basis).toBe('theoretical');
        // 50% teórico NO implica rentabilidad: EV < 0 cuando el equilibrio supera el 50%.
        expect(even.expected_value).toBeLessThan(0);
        expect(odd.prediction).toBeNull(); // sin barrera numérica
    });

    it('Matches usa el dígito elegido y su probabilidad teórica 10%', () => {
        const m = economicsFromProposal({ ask_price: '1.00', payout: '9.55' }, 'DIGITMATCH', '4', 1);
        expect(m.prediction).toBe(4);
        expect(m.theoretical_probability).toBe(0.1);
        expect(m.net_profit).toBeCloseTo(8.55);
    });
});

describe('assessEdge: no inventa ventajas', () => {
    it('muestra corta -> mensaje de información insuficiente', () => {
        const r = assessEdge({ successes: 12, n: 100, price: 1, payout: 9.55 });
        expect(r.status).toBe('insufficient');
        expect(r.message).toBe(INSUFFICIENT_EDGE_MESSAGE);
        expect(r.message).toBe('Información insuficiente para estimar una ventaja estadística.');
    });

    it('sin cotización -> insuficiente aunque haya muestra', () => {
        expect(assessEdge({ successes: 100, n: 1000 }).reason).toBe('no_quote');
    });

    it('frecuencia ~teórica con muestra grande: sin evidencia de ventaja', () => {
        const r = assessEdge({ successes: 1000, n: 10000, price: 1, payout: 9.55, theoretical_probability: 0.1 });
        expect(r.status).not.toBe('positive_evidence');
        expect(r.expected_value.theoretical).toBeCloseTo(0.1 * 9.55 - 1);
    });

    it('solo marca evidencia positiva si el IC inferior supera el equilibrio', () => {
        const r = assessEdge({ successes: 2000, n: 10000, price: 1, payout: 7.33, comparisons: 10 }); // 20% >> 13.64%
        expect(r.status).toBe('positive_evidence');
        expect(r.estimate.ci_low).toBeGreaterThan(r.breakeven_probability);
    });
});

describe('ticks: dígitos con la precisión del símbolo, duplicados y reconexiones', () => {
    it('makeTick usa pip_size (no pierde el cero final) y rechaza número sin pip', () => {
        expect(makeTick(1, 1234.5, 2).digit).toBe(0);
        expect(makeTick(1, '1234.50').digit).toBe(0);
        expect(makeTick(1, 1234.5).digit).toBeNull(); // sin precisión no se garantiza el dígito
        expect(makeTick('x', 1)).toBeNull();
    });

    it('appendTick ignora duplicados y ticks antiguos', () => {
        let buffer = [];
        ({ buffer } = appendTick(buffer, { epoch: 10, quote: 1, digit: 1 }));
        expect(appendTick(buffer, { epoch: 10, quote: 1, digit: 1 }).status).toBe('duplicate');
        expect(appendTick(buffer, { epoch: 9, quote: 1, digit: 1 }).status).toBe('stale');
        expect(appendTick(buffer, { quote: 1 }).status).toBe('invalid');
        const next = appendTick(buffer, { epoch: 11, quote: 1, digit: 2 });
        expect(next.status).toBe('added');
        expect(next.buffer).toHaveLength(2);
    });

    it('respeta el tamaño máximo del buffer', () => {
        const { buffer } = appendTick(ticksFrom([1, 2, 3]), { epoch: 5000, quote: 1, digit: 4 }, 3);
        expect(buffer.map(t => t.digit)).toEqual([2, 3, 4]);
    });

    it('mergeTicks tras una reconexión: ordena, no duplica y conserva el máximo', () => {
        const before = ticksFrom([1, 2, 3, 4], 100); // epochs 100..103
        const history = ticksFrom([3, 4, 5, 6], 102); // solapa 102,103 y aporta 104,105
        const merged = mergeTicks(before, history);
        expect(merged.map(t => t.epoch)).toEqual([100, 101, 102, 103, 104, 105]);
        expect(mergeTicks(before, history, 3).map(t => t.epoch)).toEqual([103, 104, 105]);
        expect(mergeTicks(merged, history)).toHaveLength(6); // idempotente
    });

    it('ticksToDigits descarta ticks sin dígito fiable', () => {
        expect(ticksToDigits([{ digit: 3 }, { digit: null }, { digit: 12 }, 7, { quote: 1 }])).toEqual([3, 7]);
    });
});

describe('estadística de dígitos', () => {
    const digits = [1, 2, 3, 3, 3, 4, 0, 0, 5, 5];
    const a = analyzeDigits(digits);

    it('frecuencia, porcentaje y distribución acumulada', () => {
        expect(a.n).toBe(10);
        expect(a.counts).toEqual([2, 1, 1, 3, 1, 2, 0, 0, 0, 0]);
        expect(a.pct[3]).toBeCloseTo(30);
        expect(a.pct.reduce((x, y) => x + y, 0)).toBeCloseTo(100);
        expect(a.cumulative_pct[9]).toBeCloseTo(100);
        expect(a.cumulative_pct[0]).toBeCloseTo(20);
    });

    it('pares e impares', () => {
        // pares: 2, 4, 0, 0 -> 4; impares: 1, 3, 3, 3, 5, 5 -> 6
        expect(a.even_count).toBe(4);
        expect(a.odd_count).toBe(6);
        expect(a.even_pct).toBeCloseTo(40);
        expect(a.odd_pct).toBeCloseTo(60);
    });

    it('rachas y distancia desde la última aparición', () => {
        expect(a.longest_streak[3]).toBe(3);
        expect(a.longest_streak[0]).toBe(2);
        expect(a.current_streak).toEqual({ digit: 5, length: 2 });
        expect(a.distance_since_last[5]).toBe(0);
        expect(a.distance_since_last[0]).toBe(2);
        expect(a.distance_since_last[1]).toBe(9);
        expect(a.distance_since_last[9]).toBeNull(); // no apareció en la ventana
    });

    it('alternancia de paridad', () => {
        expect(analyzeDigits([1, 2, 1, 2, 1]).alternation_rate).toBe(1);
        expect(analyzeDigits([2, 4, 6, 8]).alternation_rate).toBe(0);
        expect(analyzeDigits([2, 4, 6, 8]).longest_parity_streak.even).toBe(4);
    });

    it('datos insuficientes: sin pruebas de uniformidad ni porcentajes', () => {
        expect(analyzeDigits([]).n).toBe(0);
        expect(analyzeDigits([]).pct[0]).toBeNull();
        expect(analyzeDigits([1, 2, 3]).uniformity).toBeNull();
        expect(analyzeDigits([1, 2, 3]).digit_tests).toBeNull();
    });

    it('ventanas: marca las que no tienen suficientes ticks', () => {
        const res = compareWindows(generateSyntheticDigits(600, 3), [100, 500, 1000]);
        expect(res.map(r => r.available)).toEqual([true, true, false]);
        expect(res[0].analysis.n).toBe(100);
        expect(res[2].analysis).toBeNull();
        expect(res[2].have).toBe(600);
    });

    it('una distribución uniforme no se declara anómala', () => {
        const uniform = Array.from({ length: 1000 }, (_, i) => i % 10);
        expect(analyzeDigits(uniform).uniformity.p_value).toBeGreaterThan(0.99);
    });

    it('un sesgo fuerte sí se detecta', () => {
        const biased = Array.from({ length: 1000 }, (_, i) => (i % 3 === 0 ? 7 : i % 10));
        const r = analyzeDigits(biased);
        expect(r.uniformity.p_value).toBeLessThan(0.001);
        expect(r.digit_tests[7].significant).toBe(true);
    });
});

describe('sugerencias experimentales', () => {
    it('no sugiere nada con muestra insuficiente', () => {
        const s = suggestMatchesDigit(generateSyntheticDigits(200, 1), { window: 1000 });
        expect(s.suggestion).toBeNull();
        expect(s.reason).toBe('insufficient_sample');
        expect(suggestParity(generateSyntheticDigits(100, 1), { window: 500 }).reason).toBe('insufficient_sample');
    });

    it('sin desviación significativa no sugiere (datos pseudoaleatorios uniformes)', () => {
        expect(suggestMatchesDigit(generateSyntheticDigits(5000, 11), { window: 5000 }).suggestion).toBeNull();
    });

    it('con un sesgo claro sugiere el dígito y registra el método y los datos usados', () => {
        const biased = Array.from({ length: 2000 }, (_, i) => (i % 3 === 0 ? 7 : i % 10));
        const s = suggestMatchesDigit(biased, { window: 2000 });
        expect(s.suggestion).toEqual({ contract_type: 'DIGITMATCH', prediction: 7 });
        expect(s.method_id).toBe('uniformity-deviation-v1');
        expect(s.n).toBe(2000);
        expect(s.theoretical_pct).toBe(10);
    });

    it('paridad: sugiere solo ante una desviación significativa y sin barrera', () => {
        const mostly_even = Array.from({ length: 1000 }, (_, i) => (i % 4 === 0 ? 1 : 2));
        const s = suggestParity(mostly_even, { window: 1000 });
        expect(s.suggestion).toEqual({ contract_type: 'DIGITEVEN', prediction: null });
    });
});

describe('operaciones hipotéticas: sin información futura', () => {
    const base = { contract_type: 'DIGITMATCH', prediction: 3, stake: 1, duration: 2, symbol: 'R_100', entry_epoch: 100 };

    it('rechaza Matches sin dígito y contratos ajenos', () => {
        expect(openHypotheticalTrade({ ...base, prediction: undefined })).toBeNull();
        expect(openHypotheticalTrade({ ...base, contract_type: 'CALL' })).toBeNull();
    });

    it('Even/Odd guardan prediction null aunque se pase una', () => {
        expect(openHypotheticalTrade({ ...base, contract_type: 'DIGITEVEN', prediction: 3 }).prediction).toBeNull();
    });

    it('sigue pendiente hasta que haya `duration` ticks POSTERIORES a la entrada', () => {
        const t = openHypotheticalTrade(base);
        const only_past = ticksFrom([3, 3, 3], 98); // epochs 98,99,100 -> ninguno es posterior
        expect(resolveHypotheticalTrade(t, only_past).status).toBe('pending');
        const one_future = [...only_past, { epoch: 101, quote: 1, digit: 3 }];
        expect(resolveHypotheticalTrade(t, one_future).status).toBe('pending');
    });

    it('liquida con el tick número `duration` y calcula pnl solo con cotización real', () => {
        const ticks = [{ epoch: 101, digit: 0 }, { epoch: 102, digit: 3 }];
        const win = resolveHypotheticalTrade({ ...openHypotheticalTrade({ ...base, quote: { price: 1, payout: 9.5 } }) }, ticks);
        expect(win).toMatchObject({ status: 'resolved', result: 'win', exit_digit: 3 });
        expect(win.pnl).toBeCloseTo(8.5);
        const no_quote = resolveHypotheticalTrade(openHypotheticalTrade(base), ticks);
        expect(no_quote.pnl).toBeNull();
        const loss = resolveHypotheticalTrade(openHypotheticalTrade({ ...base, quote: { price: 1, payout: 9.5 } }), [{ epoch: 101, digit: 0 }, { epoch: 102, digit: 4 }]);
        expect(loss).toMatchObject({ result: 'loss', pnl: -1 });
    });

    it('resumen: tasa de acierto, pnl y operaciones sin cotización', () => {
        const mk = (digit, quote) => resolveHypotheticalTrade(openHypotheticalTrade({ ...base, duration: 1, quote }), [{ epoch: 101, digit }]);
        const s = summarizeTrades([mk(3, { price: 1, payout: 9 }), mk(1, { price: 1, payout: 9 }), mk(3, null)]);
        expect(s).toMatchObject({ resolved: 3, wins: 2, losses: 1, pnl_trades: 2, trades_without_quote: 1, out_of_sample: true });
        expect(s.pnl_total).toBeCloseTo(7);
    });
});

describe('backtesting walk-forward', () => {
    it('Matches fijo: aciertos exactos y sin payout no calcula ganancias', () => {
        const r = runBacktest({ digits: [1, 5, 1, 5, 1, 5, 1, 5, 1], strategy: 'fixed', contract_type: 'DIGITMATCH', prediction: 5, duration: 1 });
        expect(r.trade_count).toBe(8);
        expect(r.wins).toBe(4);
        expect(r.has_payout).toBe(false);
        expect(r.net_profit).toBeNull();
        expect(r.warnings).toContain('no_payout_quote');
    });

    it('con ratio: balance, drawdown y expectativa por operación coherentes', () => {
        const r = runBacktest({
            digits: [0, 7, 0, 0, 7, 0, 0, 0],
            strategy: 'fixed',
            contract_type: 'DIGITMATCH',
            prediction: 7,
            duration: 1,
            stake: 1,
            payout_ratio: 5,
            initial_balance: 100,
        });
        // entradas en i=0..6 (liquida con i+1): [0->7 gana +4], [7->0 pierde], ... se verifica la contabilidad global
        expect(r.final_balance).toBeCloseTo(100 + r.wins * 4 - r.losses);
        expect(r.net_profit).toBeCloseTo(r.wins * 4 - r.losses);
        expect(r.max_drawdown).toBeGreaterThanOrEqual(0);
        expect(r.expectancy_per_trade).toBeCloseTo(r.net_profit / r.trade_count);
        expect(r.warnings).toContain('payout_is_assumption');
    });

    it('NO usa información futura: cambiar el futuro no altera decisiones pasadas', () => {
        const head = generateSyntheticDigits(400, 5);
        const a = runBacktest({ digits: [...head, 1, 1, 1, 1], strategy: 'hot_digit', window: 100, duration: 1 });
        const b = runBacktest({ digits: [...head, 9, 9, 9, 9], strategy: 'hot_digit', window: 100, duration: 1 });
        const shared = Math.min(a.trades.length, b.trades.length) - 5;
        expect(shared).toBeGreaterThan(10);
        for (let i = 0; i < shared; i++) {
            expect(a.trades[i].prediction).toBe(b.trades[i].prediction);
            expect(a.trades[i].result).toBe(b.trades[i].result);
        }
    });

    it('la señal de paridad del último tick solo ve el pasado', () => {
        const r = runBacktest({ digits: [1, 2, 3, 4, 5, 6], strategy: 'parity_follow_last', duration: 1, window: 1 });
        expect(r.trades[0]).toMatchObject({ contract_type: 'DIGITODD', entry_digit: 1, exit_digit: 2, result: 'loss' });
        expect(r.trades.every(t => t.prediction === null)).toBe(true);
    });

    it('simulación sintética queda etiquetada y es reproducible por semilla', () => {
        expect(generateSyntheticDigits(50, 9)).toEqual(generateSyntheticDigits(50, 9));
        expect(generateSyntheticDigits(50, 9)).not.toEqual(generateSyntheticDigits(50, 10));
        const r = runBacktest({ digits: generateSyntheticDigits(500, 2), strategy: 'fixed', contract_type: 'DIGITEVEN', source: 'synthetic', payout_ratio: 1.95 });
        expect(r.warnings).toContain('synthetic_data');
        expect(r.source).toBe('synthetic');
    });

    it('compara estrategias sobre los mismos datos y varía las ventanas', () => {
        const res = compareStrategies({ digits: generateSyntheticDigits(1500, 4), contract_type: 'DIGITMATCH', prediction: 1, window: 100, duration: 1 });
        expect(res.length).toBeGreaterThan(3);
        expect(res.every(r => r.comparisons >= 1)).toBe(true);
    });

    it('resultados por período suman el total de operaciones', () => {
        const r = runBacktest({ digits: generateSyntheticDigits(1000, 8), strategy: 'fixed', contract_type: 'DIGITODD', duration: 1, periods: 5 });
        expect(r.period_results.reduce((acc, p) => acc + p.trades, 0)).toBe(r.trade_count);
    });
});
