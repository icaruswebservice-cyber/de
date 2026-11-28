/**
 * DigitEngine — motor estadístico y económico para contratos de dígitos (Matches / Even / Odd).
 *
 * Lógica pura, sin DOM ni red: se usa en Home (Digit Analyzer) y se prueba con Jest (UMD).
 * Reglas de los contratos idénticas a `src/external/bot-skeleton/utils/digit-contracts.js`
 * (hay un test de paridad que impide que ambas implementaciones diverjan).
 *
 * Principios (ver LEEME): todo lo que no es dato observado se etiqueta como teórico, estimado o
 * experimental. Nada aquí promete ganancias ni asume que rachas/frecuencias predicen el siguiente tick.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.DigitEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    var WINDOWS = [100, 500, 1000, 5000, 10000];
    var MIN_DISPLAY_SAMPLE = 100; // por debajo no se muestran estadísticas como fiables
    var MIN_SIGNAL_SAMPLE = 500; // mínimo para evaluar anomalías / sugerencias
    var ALPHA = 0.01; // umbral de significancia para anomalías (sin corrección = conservador)
    var INSUFFICIENT = 'Información insuficiente para estimar una ventaja estadística.';

    /* ------------------------------------------------------------------ dígitos */

    /** Último dígito de una cotización. Número -> se formatea con pip_size (1234.50 -> 0). Texto -> tal cual. */
    function lastDigitOfQuote(quote, pipSize) {
        var text;
        if (typeof quote === 'number') {
            if (!isFinite(quote)) return null;
            text = Number.isInteger(pipSize) && pipSize >= 0 ? quote.toFixed(pipSize) : String(quote);
        } else {
            text = String(quote == null ? '' : quote).trim();
        }
        var c = text.charAt(text.length - 1);
        return /^\d$/.test(c) ? Number(c) : null;
    }

    function parseDigit(v) {
        if (typeof v === 'number') return Number.isInteger(v) && v >= 0 && v <= 9 ? v : null;
        if (typeof v === 'string' && /^\d$/.test(v.trim())) return Number(v.trim());
        return null;
    }

    /** Resultado de un contrato de dígitos: true = gana. Even/Odd ignoran la predicción. */
    function isWin(contractType, prediction, lastDigit) {
        if (lastDigit === null || lastDigit === undefined) return null;
        switch (contractType) {
            case 'DIGITEVEN':
                return lastDigit % 2 === 0;
            case 'DIGITODD':
                return lastDigit % 2 === 1;
            case 'DIGITMATCH':
            case 'DIGITDIFF':
            case 'DIGITOVER':
            case 'DIGITUNDER': {
                var p = parseDigit(prediction);
                if (p === null) return null;
                if (contractType === 'DIGITMATCH') return lastDigit === p;
                if (contractType === 'DIGITDIFF') return lastDigit !== p;
                if (contractType === 'DIGITOVER') return lastDigit > p;
                return lastDigit < p;
            }
            default:
                return null;
        }
    }

    /** Probabilidad TEÓRICA (diez dígitos uniformes e independientes). */
    function theoreticalProbability(contractType, prediction) {
        var p = parseDigit(prediction);
        switch (contractType) {
            case 'DIGITMATCH':
                return p === null ? null : 0.1;
            case 'DIGITDIFF':
                return p === null ? null : 0.9;
            case 'DIGITEVEN':
            case 'DIGITODD':
                return 0.5;
            case 'DIGITOVER':
                return p === null ? null : (9 - p) / 10;
            case 'DIGITUNDER':
                return p === null ? null : p / 10;
            default:
                return null;
        }
    }

    /**
     * Construye la lista de dígitos a partir de ticks reales [{epoch, quote, pip_size?}], ordenados y
     * SIN duplicados (mismo epoch, p. ej. tras una reconexión que reenvía historial).
     */
    function digitsFromTicks(ticks, defaultPip) {
        var seen = {};
        var sorted = (ticks || [])
            .filter(function (t) {
                return t && isFinite(t.epoch);
            })
            .slice()
            .sort(function (a, b) {
                return a.epoch - b.epoch;
            });
        var out = [];
        sorted.forEach(function (t) {
            var key = t.epoch + ':' + t.quote;
            if (seen[key]) return;
            seen[key] = true;
            var d = lastDigitOfQuote(t.quote, t.pip_size != null ? t.pip_size : defaultPip);
            if (d !== null) out.push(d);
        });
        return out;
    }

    /* ------------------------------------------------------------- matemática */

    function erfc(x) {
        // Aproximación de Numerical Recipes (error relativo < 1.2e-7)
        var z = Math.abs(x);
        var t = 1 / (1 + 0.5 * z);
        var r =
            t *
            Math.exp(
                -z * z -
                    1.26551223 +
                    t *
                        (1.00002368 +
                            t *
                                (0.37409196 +
                                    t *
                                        (0.09678418 +
                                            t *
                                                (-0.18628806 +
                                                    t *
                                                        (0.27886807 +
                                                            t *
                                                                (-1.13520398 +
                                                                    t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
            );
        return x >= 0 ? r : 2 - r;
    }

    function normalTwoSidedP(z) {
        return erfc(Math.abs(z) / Math.SQRT2);
    }

    function logGamma(x) {
        var c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
        var y = x;
        var tmp = x + 5.5;
        tmp -= (x + 0.5) * Math.log(tmp);
        var ser = 1.000000000190015;
        for (var j = 0; j < 6; j++) ser += c[j] / ++y;
        return -tmp + Math.log((2.5066282746310005 * ser) / x);
    }

    /** Q(a, x): función gamma incompleta regularizada superior. */
    function gammaQ(a, x) {
        if (x <= 0) return 1;
        var gln = logGamma(a);
        if (x < a + 1) {
            var ap = a;
            var sum = 1 / a;
            var del = sum;
            for (var n = 0; n < 500; n++) {
                ap += 1;
                del *= x / ap;
                sum += del;
                if (Math.abs(del) < Math.abs(sum) * 1e-12) break;
            }
            return 1 - sum * Math.exp(-x + a * Math.log(x) - gln);
        }
        var b = x + 1 - a;
        var c = 1 / 1e-300;
        var d = 1 / b;
        var h = d;
        for (var i = 1; i < 500; i++) {
            var an = -i * (i - a);
            b += 2;
            d = an * d + b;
            if (Math.abs(d) < 1e-300) d = 1e-300;
            c = b + an / c;
            if (Math.abs(c) < 1e-300) c = 1e-300;
            d = 1 / d;
            var delta = d * c;
            h *= delta;
            if (Math.abs(delta - 1) < 1e-12) break;
        }
        return Math.exp(-x + a * Math.log(x) - gln) * h;
    }

    function chiSquareP(stat, df) {
        return gammaQ(df / 2, stat / 2);
    }

    /** Intervalo de Wilson para una proporción k/n. */
    function wilsonInterval(k, n, z) {
        z = z || 1.96;
        if (!n) return null;
        var p = k / n;
        var z2 = z * z;
        var denom = 1 + z2 / n;
        var centre = (p + z2 / (2 * n)) / denom;
        var half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
        return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
    }

    /* -------------------------------------------------------------- estadísticas */

    function runStats(seq, keyFn) {
        // Racha actual y máxima de "clave" consecutiva igual.
        var current = 0;
        var max = 0;
        var cur_key = null;
        for (var i = 0; i < seq.length; i++) {
            var k = keyFn(seq[i]);
            if (k === cur_key) current += 1;
            else {
                cur_key = k;
                current = 1;
            }
            if (current > max) max = current;
        }
        return { current: seq.length ? current : 0, currentKey: seq.length ? cur_key : null, max: max };
    }

    /**
     * Estadísticas de una ventana (los últimos `windowSize` dígitos; null/0 = todos).
     * Todo es observado: nada aquí es una predicción.
     */
    function computeStats(allDigits, windowSize) {
        var digits = windowSize ? allDigits.slice(-windowSize) : allDigits.slice();
        var n = digits.length;
        var counts = DIGITS.map(function () {
            return 0;
        });
        var lastSeenIndex = DIGITS.map(function () {
            return -1;
        });
        var maxStreak = DIGITS.map(function () {
            return 0;
        });
        var streak = 0;
        var prev = null;
        digits.forEach(function (d, i) {
            counts[d] += 1;
            lastSeenIndex[d] = i;
            streak = d === prev ? streak + 1 : 1;
            prev = d;
            if (streak > maxStreak[d]) maxStreak[d] = streak;
        });
        var currentDigitStreak = n ? streak : 0;
        var even = 0;
        digits.forEach(function (d) {
            if (d % 2 === 0) even += 1;
        });
        var odd = n - even;
        var parityRuns = runStats(digits, function (d) {
            return d % 2 === 0 ? 'even' : 'odd';
        });
        var changes = 0;
        for (var i = 1; i < n; i++) if (digits[i] % 2 !== digits[i - 1] % 2) changes += 1;

        var sufficient = n >= MIN_DISPLAY_SAMPLE;
        var pct = counts.map(function (c) {
            return n ? (c / n) * 100 : 0;
        });

        // Chi-cuadrado frente a uniformidad (df = 9). Solo con muestra suficiente.
        var chi = null;
        if (n >= MIN_SIGNAL_SAMPLE) {
            var exp = n / 10;
            var stat = counts.reduce(function (s, c) {
                return s + ((c - exp) * (c - exp)) / exp;
            }, 0);
            chi = { statistic: stat, df: 9, pValue: chiSquareP(stat, 9), nonUniform: chiSquareP(stat, 9) < ALPHA };
        }
        // Paridad: binomial normal aproximada frente a 0.5.
        var parityTest = null;
        if (n >= MIN_SIGNAL_SAMPLE) {
            var z = (even - n / 2) / Math.sqrt(n * 0.25);
            parityTest = { z: z, pValue: normalTwoSidedP(z), nonUniform: normalTwoSidedP(z) < ALPHA };
        }

        return {
            n: n,
            sufficient: sufficient,
            counts: counts,
            pct: pct,
            lastSeenIndex: lastSeenIndex, // índice dentro de la ventana (-1 = no apareció)
            distance: lastSeenIndex.map(function (idx) {
                return idx < 0 ? null : n - 1 - idx; // ticks desde la última aparición (0 = el último tick)
            }),
            maxStreak: maxStreak,
            currentDigit: n ? prev : null,
            currentDigitStreak: currentDigitStreak,
            even: even,
            odd: odd,
            evenPct: n ? (even / n) * 100 : 0,
            oddPct: n ? (odd / n) * 100 : 0,
            parityStreak: parityRuns,
            alternations: changes,
            alternationPct: n > 1 ? (changes / (n - 1)) * 100 : 0, // esperado teórico ≈ 50 %
            last: digits.slice(-20),
            cumulative: counts.reduce(function (acc, c, i) {
                acc.push((acc[i - 1] || 0) + (n ? c / n : 0));
                return acc;
            }, []),
            chi: chi,
            parityTest: parityTest,
            mostFrequent: n
                ? counts.indexOf(Math.max.apply(null, counts))
                : null,
            leastFrequent: n ? counts.indexOf(Math.min.apply(null, counts)) : null,
        };
    }

    /** Estadísticas por ventana estándar; las que exceden los ticks disponibles se marcan no disponibles. */
    function compareWindows(allDigits, windows) {
        return (windows || WINDOWS).map(function (w) {
            if (allDigits.length < w) return { window: w, available: false, have: allDigits.length };
            return { window: w, available: true, stats: computeStats(allDigits, w) };
        });
    }

    /* ---------------------------------------------------------------- economía */

    /**
     * Economía de una propuesta REAL de Deriv. `ask_price` = lo que se paga, `payout` = pago total
     * (incluye el stake). Beneficio neto = payout - ask_price. Nunca se confunden.
     * @param {{ask_price:number, payout:number, stake?:number}} q
     */
    function quoteEconomics(q, contractType, prediction) {
        var price = Number(q && (q.ask_price != null ? q.ask_price : q.stake));
        var payout = Number(q && q.payout);
        if (!(price > 0) || !(payout > 0)) return null;
        var ratio = payout / price;
        var theo = theoreticalProbability(contractType, prediction);
        return {
            stake: q.stake != null ? Number(q.stake) : price,
            price: price,
            payout: payout,
            net: payout - price,
            maxLoss: price,
            ratio: ratio,
            breakEven: 1 / ratio, // umbral matemático; NO es la probabilidad de ganar
            theoreticalProbability: theo,
            // EV bajo la probabilidad TEÓRICA (uniforme). Es un supuesto, no una medición.
            theoreticalEV: theo === null ? null : theo * payout - price,
            theoreticalEVPct: theo === null ? null : ((theo * payout - price) / price) * 100,
        };
    }

    /** Expectativa con una probabilidad dada: p·payout − precio. */
    function expectedValue(p, payout, price) {
        return p * payout - price;
    }

    /**
     * Evalúa si hay base estadística para una ventaja frente al punto de equilibrio. Conservador:
     *  - 'insufficient': muestra pequeña -> no se estima nada.
     *  - 'possible_edge': el límite inferior del IC de Wilson de la frecuencia observada supera el
     *    equilibrio (con corrección Bonferroni si se eligió el mejor de varios candidatos).
     *  - 'no_edge': no hay evidencia (o la evidencia apunta en contra). Tampoco es una garantía de nada.
     * La frecuencia pasada no implica que el próximo tick siga esa frecuencia.
     */
    function assessEdge(hits, n, economics, candidates) {
        if (!economics || n < MIN_SIGNAL_SAMPLE) return { status: 'insufficient', message: INSUFFICIENT };
        var k = candidates && candidates > 1 ? 1.96 + 0.85 * Math.log10(candidates) : 1.96; // ~Bonferroni
        var ci = wilsonInterval(hits, n, k);
        var observed = hits / n;
        var status = ci.low > economics.breakEven ? 'possible_edge' : 'no_edge';
        return {
            status: status,
            observed: observed,
            ci: ci,
            breakEven: economics.breakEven,
            estimatedEV: expectedValue(observed, economics.payout, economics.price),
            message:
                status === 'possible_edge'
                    ? 'Indicio estadístico experimental en la muestra histórica. No es una garantía: no valida rendimiento futuro.'
                    : 'Sin evidencia estadística de ventaja sobre el punto de equilibrio en esta muestra.',
        };
    }

    /* ------------------------------------------------------------ sugerencias */

    /**
     * Sugerencia EXPERIMENTAL. Solo existe si la muestra es suficiente Y el test de uniformidad la
     * rechaza (p < ALPHA); en otro caso devuelve null con la razón. Nunca es una predicción.
     */
    function suggest(allDigits, kind, windowSize) {
        var s = computeStats(allDigits, windowSize);
        var base = {
            method:
                kind === 'matches'
                    ? 'Dígito más frecuente de la ventana, solo si chi-cuadrado (df=9) rechaza uniformidad con p<' + ALPHA
                    : 'Paridad más frecuente de la ventana, solo si el test binomial (aprox. normal) rechaza 50/50 con p<' + ALPHA,
            window: windowSize,
            n: s.n,
            experimental: true,
            limitation:
                'La frecuencia pasada no implica la del siguiente tick. Un rechazo de uniformidad en datos históricos no garantiza ventaja futura ni cubre el payout.',
        };
        if (s.n < MIN_SIGNAL_SAMPLE) {
            return Object.assign(base, { available: false, reason: 'Muestra insuficiente (' + s.n + ' < ' + MIN_SIGNAL_SAMPLE + ' ticks).' });
        }
        if (kind === 'matches') {
            if (!s.chi.nonUniform) return Object.assign(base, { available: false, reason: 'Sin evidencia estadística de no uniformidad (p=' + s.chi.pValue.toFixed(3) + ').', pValue: s.chi.pValue });
            return Object.assign(base, { available: true, contract: 'DIGITMATCH', digit: s.mostFrequent, pValue: s.chi.pValue, data: { counts: s.counts, n: s.n } });
        }
        if (!s.parityTest.nonUniform) return Object.assign(base, { available: false, reason: 'Sin evidencia estadística de sesgo de paridad (p=' + s.parityTest.pValue.toFixed(3) + ').', pValue: s.parityTest.pValue });
        return Object.assign(base, {
            available: true,
            contract: s.even >= s.odd ? 'DIGITEVEN' : 'DIGITODD',
            pValue: s.parityTest.pValue,
            data: { even: s.even, odd: s.odd, n: s.n },
        });
    }

    /* ------------------------------------------------- registro de sugerencias */

    function newSuggestionRecord(sug, ctx) {
        return {
            id: ctx.id,
            ts: ctx.ts,
            symbol: ctx.symbol,
            window: sug.window,
            contract: sug.contract,
            digit: sug.digit === undefined ? null : sug.digit,
            method: sug.method,
            data: sug.data,
            pValue: sug.pValue,
            duration: ctx.duration || 1,
            quote: ctx.quote || null, // economía real al momento (o null si no había propuesta)
            entryCount: ctx.entryCount, // nº de ticks acumulados al sugerir (para resolver sin mirar adelante)
            status: 'pending',
        };
    }

    /**
     * Resuelve el registro con el tick de salida (entryCount + duration). Devuelve el registro actualizado
     * o el mismo si aún no hay datos. P/L hipotético solo con cotización real; si no, null (sin inventar).
     */
    function resolveSuggestion(rec, digitsSoFar) {
        if (rec.status !== 'pending') return rec;
        var exit_index = rec.entryCount - 1 + rec.duration;
        if (digitsSoFar.length <= exit_index) return rec;
        var exit_digit = digitsSoFar[exit_index];
        var won = isWin(rec.contract, rec.digit, exit_digit);
        var pnl = null;
        if (rec.quote && rec.quote.payout > 0 && rec.quote.price > 0) pnl = won ? rec.quote.payout - rec.quote.price : -rec.quote.price;
        return Object.assign({}, rec, { status: won ? 'win' : 'loss', exitDigit: exit_digit, pnl: pnl });
    }

    /** Rendimiento fuera de muestra de los registros ya resueltos. */
    function summarizeRecords(records) {
        var done = records.filter(function (r) {
            return r.status === 'win' || r.status === 'loss';
        });
        var wins = done.filter(function (r) {
            return r.status === 'win';
        }).length;
        var priced = done.filter(function (r) {
            return r.pnl !== null && r.pnl !== undefined;
        });
        return {
            total: records.length,
            resolved: done.length,
            wins: wins,
            hitRate: done.length ? wins / done.length : null,
            pnl: priced.length ? priced.reduce(function (s, r) { return s + r.pnl; }, 0) : null,
            pricedTrades: priced.length,
            note: done.length < MIN_DISPLAY_SAMPLE ? 'Muestra pequeña: el rendimiento no es concluyente.' : '',
        };
    }

    /* ---------------------------------------------------------------- simulador */

    /**
     * Backtest SIN información futura. En cada decisión solo se usan digits[0..t]; la operación entra con
     * el tick t y sale en el tick t+duration. Las operaciones no se solapan.
     *
     * cfg: { contract, digit, strategy: 'fixed'|'most_frequent'|'least_frequent'|'gated',
     *        window, duration, stake, payout (pago total ASUMIDO si no hay propuestas históricas),
     *        initialBalance, warmup, periods }
     * Los pagos históricos reales no existen: result.assumedPayout = true siempre.
     */
    function backtest(digits, cfg) {
        var duration = Math.max(1, cfg.duration || 1);
        var stake = cfg.stake;
        var payout = cfg.payout;
        var window_size = cfg.window || 100;
        var warmup = cfg.warmup || (cfg.strategy === 'fixed' ? 0 : Math.max(window_size, MIN_SIGNAL_SAMPLE));
        var balance = cfg.initialBalance != null ? cfg.initialBalance : 1000;
        var start_balance = balance;
        var peak = balance;
        var max_dd = 0;
        var trades = [];
        var curve = [balance];
        var kind = cfg.contract === 'DIGITMATCH' ? 'matches' : 'parity';

        var t = Math.max(warmup, 0);
        while (t + duration < digits.length) {
            var history = digits.slice(Math.max(0, t + 1 - window_size), t + 1); // solo pasado (hasta el tick t), nada del futuro
            var contract = cfg.contract;
            var digit = cfg.digit;
            var skip = false;
            if (cfg.strategy === 'most_frequent' || cfg.strategy === 'least_frequent') {
                var st = computeStats(history, window_size);
                if (st.n < MIN_DISPLAY_SAMPLE) skip = true;
                else if (kind === 'matches') digit = cfg.strategy === 'most_frequent' ? st.mostFrequent : st.leastFrequent;
                else contract = (st.even >= st.odd) === (cfg.strategy === 'most_frequent') ? 'DIGITEVEN' : 'DIGITODD';
            } else if (cfg.strategy === 'gated') {
                var sg = suggest(history, kind, window_size);
                if (!sg.available) skip = true;
                else {
                    contract = sg.contract;
                    digit = sg.digit;
                }
            }
            if (skip) {
                t += 1;
                continue;
            }
            var exit_digit = digits[t + duration];
            var won = isWin(contract, digit, exit_digit);
            var pnl = won ? payout - stake : -stake;
            balance += pnl;
            peak = Math.max(peak, balance);
            max_dd = Math.max(max_dd, peak - balance);
            trades.push({ index: t, contract: contract, digit: digit === undefined ? null : digit, exitDigit: exit_digit, won: won, pnl: pnl });
            curve.push(balance);
            t += duration; // la siguiente operación espera a que esta termine
        }

        var wins = trades.filter(function (x) { return x.won; }).length;
        var total_pnl = balance - start_balance;
        var periods = cfg.periods || 4;
        var by_period = [];
        if (trades.length) {
            var size = Math.ceil(trades.length / periods);
            for (var p = 0; p < periods; p++) {
                var chunk = trades.slice(p * size, (p + 1) * size);
                if (!chunk.length) continue;
                by_period.push({
                    period: p + 1,
                    trades: chunk.length,
                    wins: chunk.filter(function (x) { return x.won; }).length,
                    pnl: chunk.reduce(function (s, x) { return s + x.pnl; }, 0),
                });
            }
        }
        return {
            mode: 'backtest',
            assumedPayout: true,
            note: 'Backtest sobre ticks históricos reales con un pago ASUMIDO (no hay cotizaciones históricas de Deriv). No demuestra rentabilidad futura.',
            trades: trades.length,
            wins: wins,
            losses: trades.length - wins,
            hitRate: trades.length ? wins / trades.length : null,
            pnl: total_pnl,
            finalBalance: balance,
            maxDrawdown: max_dd,
            expectancyPerTrade: trades.length ? total_pnl / trades.length : null,
            breakEven: payout > 0 ? stake / payout : null,
            curve: curve,
            byPeriod: by_period,
            tradeList: trades,
            sampleSufficient: trades.length >= MIN_SIGNAL_SAMPLE / 5, // 100 operaciones
        };
    }

    return {
        DIGITS: DIGITS,
        WINDOWS: WINDOWS,
        MIN_DISPLAY_SAMPLE: MIN_DISPLAY_SAMPLE,
        MIN_SIGNAL_SAMPLE: MIN_SIGNAL_SAMPLE,
        ALPHA: ALPHA,
        INSUFFICIENT: INSUFFICIENT,
        lastDigitOfQuote: lastDigitOfQuote,
        parseDigit: parseDigit,
        isWin: isWin,
        theoreticalProbability: theoreticalProbability,
        digitsFromTicks: digitsFromTicks,
        chiSquareP: chiSquareP,
        normalTwoSidedP: normalTwoSidedP,
        wilsonInterval: wilsonInterval,
        computeStats: computeStats,
        compareWindows: compareWindows,
        quoteEconomics: quoteEconomics,
        expectedValue: expectedValue,
        assessEdge: assessEdge,
        suggest: suggest,
        newSuggestionRecord: newSuggestionRecord,
        resolveSuggestion: resolveSuggestion,
        summarizeRecords: summarizeRecords,
        backtest: backtest,
    };
});
