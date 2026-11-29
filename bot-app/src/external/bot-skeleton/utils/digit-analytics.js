/**
 * Motor de análisis de dígitos: economía del contrato, estadística, sugerencias experimentales,
 * operaciones hipotéticas y backtesting. Lógica pura: sin DOM, sin red, sin Blockly.
 *
 * Se reutiliza tal cual en el Digit Analyzer de Home (scripts/sync-digit-core.js genera
 * public/assets/sim/js/digit-core.js a partir de este archivo y de digit-contracts.js; así las
 * reglas de Matches / Even / Odd existen en UN solo lugar).
 *
 * Vocabulario (no confundir):
 *   - Probabilidad TEÓRICA        10% Matches, 50% Even/Odd... bajo el modelo uniforme.
 *   - Frecuencia OBSERVADA        lo que se contó en los ticks recibidos (dato histórico).
 *   - Probabilidad ESTIMADA       frecuencia observada con su intervalo de confianza (solo si la muestra basta).
 *   - Probabilidad de EQUILIBRIO  price / payout: el umbral a partir del cual el contrato no pierde en promedio.
 *   - Señal EXPERIMENTAL          sugerencia estadística sin ventaja demostrada.
 *   - Rendimiento VALIDADO        resultado de sugerencias evaluadas FUERA de muestra (ticks posteriores).
 */
import {
    DIGIT_CONTRACT_RULES,
    getLastDigitFromQuote,
    getTheoreticalWinProbability,
    getWinningDigits,
    isDigitContract,
    parseDigit,
} from './digit-contracts';

export const DIGIT_LIST = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
export const DEFAULT_WINDOWS = [100, 500, 1000, 5000, 10000];
export const MAX_TICK_BUFFER = 10000;
export const MIN_SAMPLE_UNIFORMITY = 50; // regla práctica: frecuencia esperada >= 5 por dígito
export const MIN_SAMPLE_ESTIMATE = 500;
export const INSUFFICIENT_EDGE_MESSAGE = 'Información insuficiente para estimar una ventaja estadística.';

const isNum = value => typeof value === 'number' && Number.isFinite(value);
const isPositive = value => isNum(value) && value > 0;

/* ------------------------------------------------------------------ */
/* Funciones estadísticas básicas                                      */
/* ------------------------------------------------------------------ */

// Φ(z): función de distribución normal estándar (Abramowitz-Stegun 7.1.26, error < 1.5e-7).
export const normalCdf = z => {
    const x = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * x);
    const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
    const erf = 1 - poly * Math.exp(-x * x);
    return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
};

export const twoSidedNormalP = z => 2 * (1 - normalCdf(Math.abs(z)));

// Cuantil de la normal estándar (aproximación de Acklam, error relativo < 1.2e-9).
export const normalQuantile = p => {
    if (!(p > 0 && p < 1)) return NaN;
    const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
    const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
    const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
    const low = 0.02425;
    if (p < low) {
        const q = Math.sqrt(-2 * Math.log(p));
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p > 1 - low) {
        const q = Math.sqrt(-2 * Math.log(1 - p));
        return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    const q = p - 0.5;
    const r = q * q;
    return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
};

const logGamma = x => {
    const cof = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
    let y = x;
    let tmp = x + 5.5;
    tmp -= (x + 0.5) * Math.log(tmp);
    let ser = 1.000000000190015;
    for (let j = 0; j < 6; j++) {
        y += 1;
        ser += cof[j] / y;
    }
    return -tmp + Math.log((2.5066282746310005 * ser) / x);
};

// Q(a, x): gamma incompleta regularizada superior (Numerical Recipes: serie / fracción continua).
const gammaQ = (a, x) => {
    if (x <= 0) return 1;
    if (x < a + 1) {
        let ap = a;
        let sum = 1 / a;
        let del = sum;
        for (let n = 0; n < 500; n++) {
            ap += 1;
            del *= x / ap;
            sum += del;
            if (Math.abs(del) < Math.abs(sum) * 1e-14) break;
        }
        return 1 - sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
    }
    let b = x + 1 - a;
    let c = 1 / 1e-300;
    let d = 1 / b;
    let h = d;
    for (let i = 1; i < 500; i++) {
        const an = -i * (i - a);
        b += 2;
        d = an * d + b;
        if (Math.abs(d) < 1e-300) d = 1e-300;
        c = b + an / c;
        if (Math.abs(c) < 1e-300) c = 1e-300;
        d = 1 / d;
        const del = d * c;
        h *= del;
        if (Math.abs(del - 1) < 1e-14) break;
    }
    return Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
};

/** p-valor de una chi-cuadrado: P(X >= statistic) con `df` grados de libertad. */
export const chiSquareSurvival = (statistic, df) => {
    if (!isNum(statistic) || statistic < 0 || !(df > 0)) return NaN;
    return Math.min(1, Math.max(0, gammaQ(df / 2, statistic / 2)));
};

/**
 * Intervalo de Wilson para una proporción. `comparisons` aplica la corrección de Bonferroni
 * (alfa = 0.05 / comparaciones) cuando se examinan varias hipótesis a la vez (p. ej. los 10 dígitos).
 */
export const wilsonInterval = (successes, n, comparisons = 1) => {
    if (!(n > 0) || successes < 0 || successes > n) return null;
    const z = normalQuantile(1 - 0.05 / (2 * Math.max(1, comparisons)));
    const p = successes / n;
    const z2 = z * z;
    const denom = 1 + z2 / n;
    const center = (p + z2 / (2 * n)) / denom;
    const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
    return { p_hat: p, low: Math.max(0, center - margin), high: Math.min(1, center + margin), z, n, successes };
};

/* ------------------------------------------------------------------ */
/* Economía del contrato                                               */
/* ------------------------------------------------------------------ */

export const roundMoney = (value, decimals = 2) => {
    if (!isNum(value)) return null;
    const f = 10 ** decimals;
    return Math.round((value + Number.EPSILON) * f) / f;
};

/**
 * Economía de UN contrato a partir de datos reales de la propuesta.
 *   price  = precio de compra (ask_price): es lo máximo que se pierde.
 *   payout = pago TOTAL si gana (incluye la inversión en la API de Deriv).
 * Beneficio neto = payout - price. Probabilidad de equilibrio = price / payout = 1 / ratio.
 * Si se pasa `win_probability` se calcula la expectativa por contrato: p * payout - price.
 */
export const computeEconomics = ({ price, payout, stake, win_probability = null } = {}) => {
    if (!isPositive(price) || !isPositive(payout)) return null;
    const payout_ratio = payout / price;
    const economics = {
        stake: isPositive(stake) ? stake : price,
        price,
        payout,
        payout_ratio,
        net_profit: payout - price,
        max_loss: price,
        breakeven_probability: price / payout,
        win_probability: null,
        expected_value: null,
        expected_value_ratio: null,
        edge_vs_breakeven: null,
    };
    if (isNum(win_probability) && win_probability >= 0 && win_probability <= 1) {
        economics.win_probability = win_probability;
        economics.expected_value = win_probability * payout - price;
        economics.expected_value_ratio = economics.expected_value / price;
        economics.edge_vs_breakeven = win_probability - economics.breakeven_probability;
    }
    return economics;
};

/**
 * Economía a partir de una propuesta real de Deriv ({ ask_price, payout }) y el contrato.
 * La probabilidad usada es la TEÓRICA (modelo uniforme), etiquetada como tal.
 */
export const economicsFromProposal = (proposal, contract_type, prediction, stake) => {
    if (!proposal) return null;
    const price = Number(proposal.ask_price);
    const payout = Number(proposal.payout);
    const theoretical_probability = getTheoreticalWinProbability(contract_type, prediction);
    const economics = computeEconomics({ price, payout, stake, win_probability: theoretical_probability });
    if (!economics) return null;
    return { ...economics, contract_type, prediction: parseDigit(prediction), theoretical_probability, probability_basis: 'theoretical' };
};

/** Tabla ilustrativa stake -> payout -> neto para un ratio dado (calculadora; NO son cotizaciones reales). */
export const buildPayoutTable = (ratio, stakes = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) => {
    if (!isPositive(ratio)) return [];
    return stakes.map(stake => ({
        stake,
        payout: roundMoney(stake * ratio),
        net_profit: roundMoney(stake * ratio - stake),
    }));
};

export const estimateProbability = ({ successes, n, comparisons = 1, min_sample = MIN_SAMPLE_ESTIMATE }) => {
    if (!isNum(n) || n < min_sample) {
        return { available: false, reason: 'insufficient_sample', n: isNum(n) ? n : 0, min_sample };
    }
    const interval = wilsonInterval(successes, n, comparisons);
    if (!interval) return { available: false, reason: 'invalid_data', n, min_sample };
    return { available: true, p_hat: interval.p_hat, ci_low: interval.low, ci_high: interval.high, n, successes, comparisons, z: interval.z };
};

/**
 * ¿Hay evidencia estadística de ventaja? Compara el intervalo de confianza de la frecuencia observada
 * con la probabilidad de equilibrio. Nunca inventa datos: sin precio/payout o con muestra corta devuelve
 * "Información insuficiente para estimar una ventaja estadística."
 */
export const assessEdge = ({ successes, n, price, payout, comparisons = 1, min_sample = MIN_SAMPLE_ESTIMATE, theoretical_probability = null }) => {
    const economics = computeEconomics({ price, payout, win_probability: theoretical_probability });
    const insufficient = extra => ({ status: 'insufficient', message: INSUFFICIENT_EDGE_MESSAGE, n: isNum(n) ? n : 0, min_sample, economics, ...extra });
    if (!economics) return insufficient({ reason: 'no_quote' });
    const estimate = estimateProbability({ successes, n, comparisons, min_sample });
    if (!estimate.available) return insufficient({ reason: estimate.reason });

    const be = economics.breakeven_probability;
    const ev = p => p * payout - price;
    let status = 'no_evidence';
    let message = 'Sin evidencia estadística de ventaja: el intervalo de confianza incluye la probabilidad de equilibrio.';
    if (estimate.ci_low > be) {
        status = 'positive_evidence';
        message = 'La frecuencia observada supera el umbral de equilibrio con significancia estadística (corregida por comparaciones). Es evidencia histórica, no una garantía.';
    } else if (estimate.ci_high < be) {
        status = 'negative_evidence';
        message = 'La frecuencia observada está por debajo del umbral de equilibrio.';
    }
    return {
        status,
        message,
        n,
        min_sample,
        estimate,
        economics,
        breakeven_probability: be,
        expected_value: {
            theoretical: isNum(theoretical_probability) ? ev(theoretical_probability) : null,
            observed: ev(estimate.p_hat),
            low: ev(estimate.ci_low),
            high: ev(estimate.ci_high),
        },
    };
};

/* ------------------------------------------------------------------ */
/* Ticks: extracción de dígitos y buffer sin duplicados                */
/* ------------------------------------------------------------------ */

/** Un tick con su último dígito calculado con la PRECISIÓN del instrumento (sin redondeos). */
export const makeTick = (epoch, quote, pip_size) => {
    const e = Number(epoch);
    const q = typeof quote === 'string' ? Number(quote) : quote;
    if (!isNum(e) || !isNum(q)) return null;
    // Con cotización numérica y sin pip_size NO se puede garantizar el dígito (se perderían ceros finales).
    const digit = typeof quote === 'string' || Number.isInteger(pip_size) ? getLastDigitFromQuote(quote, pip_size) : null;
    return { epoch: e, quote: q, digit };
};

/** Dígitos válidos (0-9) de una lista de ticks {digit} o de números. Ignora los ticks sin dígito fiable. */
export const ticksToDigits = ticks => (ticks || []).map(t => (typeof t === 'number' ? t : t?.digit)).filter(d => Number.isInteger(d) && d >= 0 && d <= 9);

/** Une listas de ticks por época (ordenadas, sin duplicados). Útil al reconectar y volver a pedir historial. */
export const mergeTicks = (existing = [], incoming = [], max = MAX_TICK_BUFFER) => {
    const by_epoch = new Map();
    existing.forEach(t => by_epoch.set(t.epoch, t));
    incoming.forEach(t => {
        if (t && !by_epoch.has(t.epoch)) by_epoch.set(t.epoch, t);
    });
    const merged = [...by_epoch.values()].sort((a, b) => a.epoch - b.epoch);
    return merged.length > max ? merged.slice(merged.length - max) : merged;
};

/** Añade un tick en vivo. status: 'added' | 'duplicate' | 'stale' | 'invalid'. */
export const appendTick = (buffer = [], tick, max = MAX_TICK_BUFFER) => {
    if (!tick || !isNum(tick.epoch)) return { buffer, status: 'invalid' };
    const last = buffer[buffer.length - 1];
    if (last && tick.epoch === last.epoch) return { buffer, status: 'duplicate' };
    if (last && tick.epoch < last.epoch) {
        return { buffer, status: buffer.some(t => t.epoch === tick.epoch) ? 'duplicate' : 'stale' };
    }
    const next = buffer.length >= max ? [...buffer.slice(buffer.length - max + 1), tick] : [...buffer, tick];
    return { buffer: next, status: 'added' };
};

/* ------------------------------------------------------------------ */
/* Estadísticas de dígitos                                             */
/* ------------------------------------------------------------------ */

export const parityOf = digit => (digit % 2 === 0 ? 'even' : 'odd');

export const analyzeDigits = (digits, { last_n = 20 } = {}) => {
    const clean = ticksToDigits(digits);
    const n = clean.length;
    const counts = Array(10).fill(0);
    const last_index = Array(10).fill(-1);
    const longest_streak = Array(10).fill(0);
    let run_digit = null;
    let run_len = 0;
    let parity_run = null;
    let parity_len = 0;
    const longest_parity = { even: 0, odd: 0 };
    let alternations = 0;

    clean.forEach((d, i) => {
        counts[d] += 1;
        last_index[d] = i;
        if (d === run_digit) run_len += 1;
        else {
            run_digit = d;
            run_len = 1;
        }
        if (run_len > longest_streak[d]) longest_streak[d] = run_len;

        const parity = parityOf(d);
        if (parity === parity_run) parity_len += 1;
        else {
            if (parity_run !== null) alternations += 1;
            parity_run = parity;
            parity_len = 1;
        }
        if (parity_len > longest_parity[parity]) longest_parity[parity] = parity_len;
    });

    const pct = counts.map(c => (n > 0 ? (c / n) * 100 : null));
    let running = 0;
    const cumulative_pct = counts.map(c => {
        running += c;
        return n > 0 ? (running / n) * 100 : null;
    });
    const even_count = counts[0] + counts[2] + counts[4] + counts[6] + counts[8];
    const odd_count = n - even_count;

    let uniformity = null;
    let digit_tests = null;
    if (n >= MIN_SAMPLE_UNIFORMITY) {
        const expected = n / 10;
        const statistic = counts.reduce((acc, c) => acc + (c - expected) ** 2 / expected, 0);
        uniformity = { statistic, df: 9, p_value: chiSquareSurvival(statistic, 9), expected_per_digit: expected };
        const sd = Math.sqrt(n * 0.1 * 0.9);
        const alpha_adj = 0.05 / 10;
        digit_tests = counts.map(c => {
            const z = (c - expected) / sd;
            const p = twoSidedNormalP(z);
            return { z, p_value: p, significant: p < alpha_adj, direction: z > 0 ? 'above' : 'below' };
        });
    }

    let parity_test = null;
    if (n >= MIN_SAMPLE_UNIFORMITY) {
        const z = (even_count - n / 2) / Math.sqrt(n * 0.25);
        parity_test = { z, p_value: twoSidedNormalP(z) };
    }

    return {
        n,
        counts,
        pct,
        cumulative_pct,
        expected_per_digit: n / 10,
        last_index,
        // Ticks transcurridos desde la última aparición: 0 = fue el último tick; null = no apareció en la ventana.
        distance_since_last: last_index.map(idx => (idx === -1 ? null : n - 1 - idx)),
        longest_streak,
        current_streak: run_digit === null ? null : { digit: run_digit, length: run_len },
        last_digit: n > 0 ? clean[n - 1] : null,
        last_digits: clean.slice(Math.max(0, n - last_n)),
        even_count,
        odd_count,
        even_pct: n > 0 ? (even_count / n) * 100 : null,
        odd_pct: n > 0 ? (odd_count / n) * 100 : null,
        parity_streak: parity_run === null ? null : { parity: parity_run, length: parity_len },
        longest_parity_streak: longest_parity,
        alternation_rate: n > 1 ? alternations / (n - 1) : null, // esperado ~0.5 si es independiente
        uniformity,
        digit_tests,
        parity_test,
        most_frequent: n > 0 ? counts.indexOf(Math.max(...counts)) : null,
        least_frequent: n > 0 ? counts.indexOf(Math.min(...counts)) : null,
    };
};

/** Analiza varias ventanas (los últimos N dígitos). Las ventanas sin suficientes ticks se marcan no disponibles. */
export const compareWindows = (digits, windows = DEFAULT_WINDOWS) => {
    const clean = ticksToDigits(digits);
    return windows.map(window => {
        if (clean.length < window) return { window, available: false, have: clean.length, analysis: null };
        return { window, available: true, have: clean.length, analysis: analyzeDigits(clean.slice(clean.length - window)) };
    });
};

/* ------------------------------------------------------------------ */
/* Sugerencias experimentales                                          */
/* ------------------------------------------------------------------ */

export const SUGGESTION_METHODS = {
    matches: {
        id: 'uniformity-deviation-v1',
        title: 'Desviación de uniformidad (Matches)',
        description:
            'Prueba chi-cuadrado de uniformidad sobre la ventana. Solo si p < alfa Y el dígito más frecuente supera su prueba individual con corrección de Bonferroni (10 comparaciones) se sugiere ese dígito.',
        limitations: [
            'Una desviación pasada no implica que continúe: los ticks son independientes en los índices sintéticos.',
            'Sin ventaja demostrada: la sugerencia es una señal experimental, no una predicción.',
            'Con alfa = 1% cabe esperar falsos positivos aun si la distribución es uniforme.',
        ],
    },
    evenodd: {
        id: 'parity-deviation-v1',
        title: 'Desviación de paridad (Even/Odd)',
        description: 'Prueba binomial de la proporción de pares sobre la ventana. Solo si p < alfa se sugiere la paridad más frecuente.',
        limitations: [
            'Una racha o una frecuencia reciente no determina el próximo tick.',
            'Ni la continuación ni la reversión de una racha están respaldadas estadísticamente.',
            'Que Even/Odd acierte ~50% no implica rentabilidad: depende del payout.',
        ],
    },
};

export const suggestMatchesDigit = (digits, { window = 1000, alpha = 0.01, min_sample = 1000 } = {}) => {
    const method = SUGGESTION_METHODS.matches;
    const all = ticksToDigits(digits);
    const used = all.slice(Math.max(0, all.length - window));
    const base = { method_id: method.id, window, n: used.length, kind: 'matches', alpha };
    if (used.length < Math.min(window, min_sample)) {
        return { ...base, suggestion: null, reason: 'insufficient_sample', min_sample };
    }
    const a = analyzeDigits(used);
    if (!a.uniformity || a.uniformity.p_value >= alpha) {
        return { ...base, suggestion: null, reason: 'no_significant_deviation', p_value: a.uniformity?.p_value ?? null, counts: a.counts };
    }
    const candidate = a.most_frequent;
    if (!a.digit_tests[candidate].significant || a.digit_tests[candidate].direction !== 'above') {
        return { ...base, suggestion: null, reason: 'no_individual_digit_significant', p_value: a.uniformity.p_value, counts: a.counts };
    }
    return {
        ...base,
        suggestion: { contract_type: 'DIGITMATCH', prediction: candidate },
        reason: 'significant_deviation',
        p_value: a.uniformity.p_value,
        observed_pct: a.pct[candidate],
        theoretical_pct: 10,
        counts: a.counts,
    };
};

export const suggestParity = (digits, { window = 500, alpha = 0.01, min_sample = 500 } = {}) => {
    const method = SUGGESTION_METHODS.evenodd;
    const all = ticksToDigits(digits);
    const used = all.slice(Math.max(0, all.length - window));
    const base = { method_id: method.id, window, n: used.length, kind: 'evenodd', alpha };
    if (used.length < Math.min(window, min_sample)) {
        return { ...base, suggestion: null, reason: 'insufficient_sample', min_sample };
    }
    const a = analyzeDigits(used);
    if (!a.parity_test || a.parity_test.p_value >= alpha) {
        return { ...base, suggestion: null, reason: 'no_significant_deviation', p_value: a.parity_test?.p_value ?? null, counts: a.counts };
    }
    const contract_type = a.even_count > a.odd_count ? 'DIGITEVEN' : 'DIGITODD';
    return {
        ...base,
        suggestion: { contract_type, prediction: null },
        reason: 'significant_deviation',
        p_value: a.parity_test.p_value,
        observed_pct: contract_type === 'DIGITEVEN' ? a.even_pct : a.odd_pct,
        theoretical_pct: 50,
        counts: a.counts,
    };
};

/* ------------------------------------------------------------------ */
/* Operaciones hipotéticas (sugerencias evaluadas fuera de muestra y   */
/* paper trading). Nunca usan ticks anteriores o iguales a la entrada. */
/* ------------------------------------------------------------------ */

/**
 * Registra una operación hipotética. `entry_epoch` = época del último tick CONOCIDO al decidir.
 * `quote` = { price, payout, source } reales de una propuesta (o null si no había cotización).
 */
export const openHypotheticalTrade = ({
    id,
    source = 'paper',
    contract_type,
    prediction = null,
    stake = 1,
    duration = 1,
    symbol,
    entry_epoch,
    window = null,
    method_id = null,
    context = null,
    quote = null,
    timestamp = Date.now(),
}) => {
    if (!isDigitContract(contract_type) || !isNum(entry_epoch)) return null;
    const digit = DIGIT_CONTRACT_RULES[contract_type].needs_prediction ? parseDigit(prediction) : null;
    if (DIGIT_CONTRACT_RULES[contract_type].needs_prediction && digit === null) return null;
    return {
        id: id ?? `${source}-${entry_epoch}-${contract_type}-${digit ?? 'x'}`,
        source,
        contract_type,
        prediction: digit,
        stake,
        duration: Math.max(1, Math.floor(duration)),
        symbol,
        entry_epoch,
        window,
        method_id,
        context,
        quote: quote && isPositive(quote.price) && isPositive(quote.payout) ? { price: quote.price, payout: quote.payout, source: quote.source ?? 'proposal' } : null,
        theoretical_probability: getTheoreticalWinProbability(contract_type, digit),
        timestamp,
        status: 'pending',
        result: null,
        exit_digit: null,
        exit_epoch: null,
        pnl: null,
    };
};

/** Cierra la operación con el tick número `duration` posterior a la entrada. Sin ticks suficientes sigue 'pending'. */
export const resolveHypotheticalTrade = (trade, ticks) => {
    if (!trade || trade.status !== 'pending') return trade;
    const future = (ticks || []).filter(t => t && t.epoch > trade.entry_epoch && Number.isInteger(t.digit));
    if (future.length < trade.duration) return trade;
    const exit = future[trade.duration - 1];
    const result = evaluateDigit(trade.contract_type, trade.prediction, exit.digit);
    let pnl = null;
    if (trade.quote) pnl = result === 'win' ? trade.quote.payout - trade.quote.price : -trade.quote.price;
    return { ...trade, status: 'resolved', result, exit_digit: exit.digit, exit_epoch: exit.epoch, pnl };
};

// Evaluación por dígito (reutiliza la regla central getWinningDigits).
const evaluateDigit = (contract_type, prediction, digit) => (getWinningDigits(contract_type, prediction).includes(digit) ? 'win' : 'loss');

export const resolvePendingTrades = (trades, ticks) => (trades || []).map(t => resolveHypotheticalTrade(t, ticks));

export const summarizeTrades = trades => {
    const list = trades || [];
    const resolved = list.filter(t => t.status === 'resolved');
    const wins = resolved.filter(t => t.result === 'win').length;
    const with_quote = resolved.filter(t => t.pnl !== null);
    const interval = wilsonInterval(wins, resolved.length);
    return {
        total: list.length,
        pending: list.length - resolved.length,
        resolved: resolved.length,
        wins,
        losses: resolved.length - wins,
        hit_rate: resolved.length > 0 ? wins / resolved.length : null,
        hit_rate_ci: interval ? { low: interval.low, high: interval.high } : null,
        theoretical_rate: resolved.length > 0 ? resolved.reduce((a, t) => a + (t.theoretical_probability ?? 0), 0) / resolved.length : null,
        pnl_total: with_quote.length > 0 ? with_quote.reduce((a, t) => a + t.pnl, 0) : null,
        pnl_trades: with_quote.length,
        trades_without_quote: resolved.length - with_quote.length,
        out_of_sample: true,
    };
};

/* ------------------------------------------------------------------ */
/* Backtesting walk-forward                                            */
/* ------------------------------------------------------------------ */

export const STRATEGY_IDS = ['fixed', 'hot_digit', 'cold_digit', 'parity_hot', 'parity_cold', 'parity_follow_last', 'parity_reverse_last', 'statistical_suggestion'];

export const STRATEGY_LABELS = {
    fixed: 'Dígito / tipo fijo',
    hot_digit: 'Dígito más frecuente de la ventana',
    cold_digit: 'Dígito con mayor distancia desde su última aparición',
    parity_hot: 'Paridad más frecuente de la ventana',
    parity_cold: 'Paridad menos frecuente de la ventana',
    parity_follow_last: 'Repetir la paridad del último tick',
    parity_reverse_last: 'Invertir la paridad del último tick',
    statistical_suggestion: 'Sugerencia estadística experimental',
};

// Decide con SOLO los dígitos conocidos hasta el momento (nunca ve el futuro).
export const decideStrategy = (strategy, known, config) => {
    const { contract_type, prediction, window } = config;
    const recent = known.slice(Math.max(0, known.length - window));
    switch (strategy) {
        case 'fixed':
            return { contract_type, prediction };
        case 'hot_digit': {
            if (recent.length < window) return null;
            return { contract_type: 'DIGITMATCH', prediction: analyzeDigits(recent).most_frequent };
        }
        case 'cold_digit': {
            if (recent.length < window) return null;
            const a = analyzeDigits(recent);
            const dist = a.distance_since_last.map(d => (d === null ? recent.length : d));
            return { contract_type: 'DIGITMATCH', prediction: dist.indexOf(Math.max(...dist)) };
        }
        case 'parity_hot':
        case 'parity_cold': {
            if (recent.length < window) return null;
            const a = analyzeDigits(recent);
            if (a.even_count === a.odd_count) return null;
            const even_more = a.even_count > a.odd_count;
            const pick_even = strategy === 'parity_hot' ? even_more : !even_more;
            return { contract_type: pick_even ? 'DIGITEVEN' : 'DIGITODD', prediction: null };
        }
        case 'parity_follow_last':
        case 'parity_reverse_last': {
            if (known.length === 0) return null;
            const last_even = known[known.length - 1] % 2 === 0;
            const pick_even = strategy === 'parity_follow_last' ? last_even : !last_even;
            return { contract_type: pick_even ? 'DIGITEVEN' : 'DIGITODD', prediction: null };
        }
        case 'statistical_suggestion': {
            const s = isEvenOdd(contract_type) ? suggestParity(recent, { window, min_sample: Math.min(window, 500) }) : suggestMatchesDigit(recent, { window, min_sample: Math.min(window, 1000) });
            return s.suggestion;
        }
        default:
            return null;
    }
};

const isEvenOdd = type => type === 'DIGITEVEN' || type === 'DIGITODD';

const ratioFor = (config, contract_type) => {
    const r = config.payout_ratios?.[contract_type] ?? config.payout_ratio;
    return isPositive(r) && r > 1 ? r : null;
};

/**
 * Backtesting / simulación walk-forward sobre una secuencia de dígitos. Una operación a la vez:
 * decide con lo conocido hasta el índice i, liquida con el dígito i + duration y continúa desde ahí.
 *
 * config:
 *   digits         dígitos (0-9) en orden cronológico
 *   strategy       uno de STRATEGY_IDS
 *   contract_type, prediction   para 'fixed' (y para elegir Matches/EvenOdd en 'statistical_suggestion')
 *   stake, duration, window, initial_balance
 *   payout_ratio | payout_ratios   ratio de pago total por stake (de una cotización REAL o un supuesto declarado)
 *   source         'historical' | 'paper' | 'synthetic' (solo etiqueta; no cambia el cálculo)
 *   periods        número de tramos para el desglose por período
 */
export const runBacktest = config => {
    const digits = ticksToDigits(config.digits);
    const {
        strategy = 'fixed',
        stake = 1,
        duration = 1,
        window = 100,
        initial_balance = 1000,
        source = 'historical',
        periods = 5,
    } = config;
    const dur = Math.max(1, Math.floor(duration));
    const trades = [];
    let balance = initial_balance;
    let peak = balance;
    let max_drawdown = 0;
    const equity = [balance];
    let skipped = 0;

    let i = Math.max(0, strategy === 'fixed' ? 0 : window - 1);
    while (i + dur < digits.length) {
        const known = digits.slice(0, i + 1);
        const pick = decideStrategy(strategy, known, { contract_type: config.contract_type, prediction: config.prediction, window });
        if (!pick || !isDigitContract(pick.contract_type)) {
            skipped += 1;
            i += 1;
            continue;
        }
        const needs = DIGIT_CONTRACT_RULES[pick.contract_type].needs_prediction;
        const prediction = needs ? parseDigit(pick.prediction) : null;
        if (needs && prediction === null) {
            skipped += 1;
            i += 1;
            continue;
        }
        const exit_digit = digits[i + dur];
        const result = evaluateDigit(pick.contract_type, prediction, exit_digit);
        const ratio = ratioFor(config, pick.contract_type);
        let pnl = null;
        if (ratio) {
            pnl = result === 'win' ? stake * (ratio - 1) : -stake;
            balance += pnl;
            peak = Math.max(peak, balance);
            max_drawdown = Math.max(max_drawdown, peak - balance);
            equity.push(balance);
        }
        trades.push({
            index: i,
            contract_type: pick.contract_type,
            prediction,
            entry_digit: digits[i],
            exit_digit,
            result,
            pnl,
            balance: ratio ? balance : null,
            theoretical_probability: getTheoreticalWinProbability(pick.contract_type, prediction),
        });
        i += dur;
    }

    const wins = trades.filter(t => t.result === 'win').length;
    const losses = trades.length - wins;
    const priced = trades.filter(t => t.pnl !== null);
    const has_payout = priced.length > 0;
    const net_profit = priced.length > 0 ? priced.reduce((a, t) => a + t.pnl, 0) : null;
    const interval = wilsonInterval(wins, trades.length);

    const period_size = Math.max(1, Math.ceil(trades.length / Math.max(1, periods)));
    const period_results = [];
    for (let p = 0; p < trades.length; p += period_size) {
        const chunk = trades.slice(p, p + period_size);
        const w = chunk.filter(t => t.result === 'win').length;
        const priced_chunk = chunk.filter(t => t.pnl !== null);
        period_results.push({
            from_trade: p + 1,
            to_trade: p + chunk.length,
            trades: chunk.length,
            wins: w,
            hit_rate: chunk.length > 0 ? w / chunk.length : null,
            net_profit: priced_chunk.length > 0 ? priced_chunk.reduce((a, t) => a + t.pnl, 0) : null,
        });
    }

    return {
        mode: 'backtest',
        source,
        strategy,
        strategy_label: STRATEGY_LABELS[strategy] ?? strategy,
        window,
        duration: dur,
        stake,
        digits_used: digits.length,
        skipped,
        trades,
        trade_count: trades.length,
        wins,
        losses,
        hit_rate: trades.length > 0 ? wins / trades.length : null,
        hit_rate_ci: interval ? { low: interval.low, high: interval.high } : null,
        theoretical_rate: trades.length > 0 ? trades.reduce((a, t) => a + (t.theoretical_probability ?? 0), 0) / trades.length : null,
        has_payout,
        payout_basis: has_payout ? 'assumed_or_live_quote' : 'none',
        initial_balance,
        final_balance: has_payout ? balance : null,
        net_profit,
        profit_factor: priced.length > 0 ? safeDiv(priced.filter(t => t.pnl > 0).reduce((a, t) => a + t.pnl, 0), Math.abs(priced.filter(t => t.pnl < 0).reduce((a, t) => a + t.pnl, 0))) : null,
        expectancy_per_trade: priced.length > 0 ? net_profit / priced.length : null,
        max_drawdown: has_payout ? max_drawdown : null,
        max_drawdown_pct: has_payout && peak > 0 ? (max_drawdown / peak) * 100 : null,
        equity_curve: has_payout ? equity : null,
        period_results,
        warnings: buildWarnings(source, has_payout, trades.length),
    };
};

const safeDiv = (a, b) => (b > 0 ? a / b : null);

const buildWarnings = (source, has_payout, trade_count) => {
    const warnings = [];
    if (source === 'synthetic') warnings.push('synthetic_data');
    if (!has_payout) warnings.push('no_payout_quote');
    else warnings.push('payout_is_assumption');
    if (trade_count < 30) warnings.push('few_trades');
    return warnings;
};

/** Compara varias estrategias sobre los MISMOS datos y corrige por comparaciones múltiples. */
export const compareStrategies = (config, strategies = STRATEGY_IDS) => {
    const results = strategies.map(strategy => runBacktest({ ...config, strategy }));
    const comparisons = Math.max(1, results.filter(r => r.trade_count > 0).length);
    return results.map(r => ({ ...r, comparisons }));
};

/** Ejecuta la misma estrategia con varias ventanas. */
export const compareBacktestWindows = (config, windows = DEFAULT_WINDOWS) =>
    windows.map(window => ({ window, ...runBacktest({ ...config, window }) }));

/** Generador pseudoaleatorio con semilla (mulberry32): solo para simulaciones SINTÉTICAS etiquetadas como tales. */
export const generateSyntheticDigits = (count, seed = 1) => {
    let a = seed >>> 0;
    const out = [];
    for (let k = 0; k < count; k++) {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        out.push(Math.floor(r * 10));
    }
    return out;
};
