/* AUTO-GENERADO por scripts/sync-digit-core.js — NO editar a mano.
 * Fuentes: src/external/bot-skeleton/utils/{digit-contracts.js,digit-analytics.js,recovery-strategy.js}
 * Expone window.DigitCore con las mismas reglas de dígitos que usa el bot (Blockly / motor de trading). */
(function (global) {
'use strict';
/**
 * Reglas de los contratos de dígitos (lógica pura, sin dependencias de Blockly ni de la UI).
 *
 * Modalidades y su identificador técnico en la API:
 *   Matches -> DIGITMATCH  (gana si el último dígito == predicción)       predicción 0-9
 *   Differs -> DIGITDIFF   (gana si el último dígito != predicción)       predicción 0-9
 *   Even    -> DIGITEVEN   (gana si el último dígito es 0,2,4,6,8)        sin predicción
 *   Odd     -> DIGITODD    (gana si el último dígito es 1,3,5,7,9)        sin predicción
 *   Over    -> DIGITOVER   (gana si el último dígito  > predicción)       predicción 0-8
 *   Under   -> DIGITUNDER  (gana si el último dígito  < predicción)       predicción 1-9
 *
 * IMPORTANTE: en la API la predicción de dígitos viaja como `barrier` (texto con un entero).
 * `selected_tick` NO es la predicción de dígitos: solo aplica a TICKHIGH / TICKLOW.
 */

const DIGIT_CONTRACT_RULES = {
    DIGITMATCH: { needs_prediction: true, min: 0, max: 9 },
    DIGITDIFF: { needs_prediction: true, min: 0, max: 9 },
    DIGITEVEN: { needs_prediction: false, valid_digits: [0, 2, 4, 6, 8] },
    DIGITODD: { needs_prediction: false, valid_digits: [1, 3, 5, 7, 9] },
    DIGITOVER: { needs_prediction: true, min: 0, max: 8 },
    DIGITUNDER: { needs_prediction: true, min: 1, max: 9 },
};

// Tipo de operación del bloque "Trade type" -> modo del selector visual.
const DIGIT_TRADE_TYPE_MODES = {
    matchesdiffers: 'select',
    evenodd: 'parity',
    overunder: 'threshold',
};

// Contratos que ofrece cada tipo de operación de dígitos.
const DIGIT_TRADE_TYPE_CONTRACTS = {
    matchesdiffers: ['DIGITMATCH', 'DIGITDIFF'],
    evenodd: ['DIGITEVEN', 'DIGITODD'],
    overunder: ['DIGITOVER', 'DIGITUNDER'],
};

const isDigitTradeType = trade_type => Object.prototype.hasOwnProperty.call(DIGIT_TRADE_TYPE_CONTRACTS, trade_type);

// Los contratos de dígitos solo admiten ticks (1-10). Solo se usa cuando el servidor no entrega
// duraciones: evita ofrecer segundos/minutos/horas/días, que son incompatibles con estos contratos.
const getDigitFallbackDurations = () => [{ display: 'Ticks', unit: 't', min: 1, max: 10 }];

// Predicción inicial al crear el bloque (configurable por tipo de operación).
const DIGIT_DEFAULT_PREDICTION = {
    matchesdiffers: 1,
    overunder: 1,
};

const isDigitContract = contract_type => Object.prototype.hasOwnProperty.call(DIGIT_CONTRACT_RULES, contract_type);

const DIGIT_CONTRACT_LABELS = {
    DIGITMATCH: 'Matches',
    DIGITDIFF: 'Differs',
    DIGITEVEN: 'Even',
    DIGITODD: 'Odd',
    DIGITOVER: 'Over',
    DIGITUNDER: 'Under',
};

const digitContractNeedsPrediction = contract_type => !!DIGIT_CONTRACT_RULES[contract_type]?.needs_prediction;

/**
 * Convierte un valor a un dígito entero (0-9). Devuelve null si no es un entero válido:
 * vacío, NaN, decimales ("5.5"), negativos, notación científica, texto, etc.
 */
const parseDigit = value => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') {
        return Number.isInteger(value) && value >= 0 && value <= 9 ? value : null;
    }
    if (typeof value === 'string') {
        return /^\d$/.test(value.trim()) ? Number(value.trim()) : null;
    }
    return null;
};

/**
 * Rango permitido de predicción para un contrato de dígitos. Si el servidor informa
 * `last_digit_range` para el instrumento se respeta (se intersecta con la regla del contrato).
 * Devuelve null para contratos sin predicción (Even / Odd) o que no son de dígitos.
 */
const getDigitRange = (contract_type, server_range) => {
    const rule = DIGIT_CONTRACT_RULES[contract_type];
    if (!rule || !rule.needs_prediction) return null;

    let { min, max } = rule;
    if (Array.isArray(server_range) && server_range.length > 0) {
        const nums = server_range.map(Number).filter(Number.isFinite);
        if (nums.length > 0) {
            min = Math.max(min, Math.min(...nums));
            max = Math.min(max, Math.max(...nums));
        }
    }
    return { min, max };
};

/**
 * Rango válido para TODOS los contratos indicados (intersección). Ignora los que no requieren
 * predicción. Devuelve null si ninguno la requiere. Si la intersección queda vacía, min > max.
 */
const getCommonDigitRange = (contract_types = [], server_range) => {
    const ranges = contract_types.map(type => getDigitRange(type, server_range)).filter(Boolean);
    if (ranges.length === 0) return null;
    return {
        min: Math.max(...ranges.map(r => r.min)),
        max: Math.min(...ranges.map(r => r.max)),
    };
};

/**
 * Valida la predicción para los tipos de contrato dados.
 * @returns {{ valid: boolean, code?: string, min?: number, max?: number, contract_type?: string }}
 *   code: 'empty' | 'not_integer' | 'out_of_range' | 'missing_contract'
 */
const validateDigitPrediction = (contract_types, prediction, server_range) => {
    const digit_types = (contract_types || []).filter(isDigitContract);
    const types_with_prediction = digit_types.filter(digitContractNeedsPrediction);

    // Even / Odd (o contratos que no son de dígitos): no se pide predicción.
    if (types_with_prediction.length === 0) return { valid: true };

    if (prediction === undefined || prediction === null || prediction === '' || prediction === -1) {
        return { valid: false, code: 'empty' };
    }
    const digit = parseDigit(prediction);
    if (digit === null) {
        const is_integer = Number.isInteger(Number(prediction)) && String(prediction).trim() !== '';
        if (!is_integer) return { valid: false, code: 'not_integer' };
        // Entero fuera de 0-9: se informa el rango del primer contrato afectado.
        const [contract_type] = types_with_prediction;
        return { valid: false, code: 'out_of_range', contract_type, ...getDigitRange(contract_type, server_range) };
    }

    for (const contract_type of types_with_prediction) {
        const { min, max } = getDigitRange(contract_type, server_range);
        if (digit < min || digit > max) {
            return { valid: false, code: 'out_of_range', min, max, contract_type };
        }
    }
    return { valid: true };
};

/** Formato que espera la API para `barrier` en contratos de dígitos: texto con un entero. */
const formatDigitBarrier = prediction => {
    const digit = parseDigit(prediction);
    return digit === null ? undefined : String(digit);
};

/**
 * Precisión (nº de decimales) de un instrumento. Acepta:
 *   - `pip_size` de la API de ticks (entero de decimales, p. ej. 2 o "3");
 *   - `pip` de active_symbols como valor (p. ej. 0.001 -> 3 decimales).
 * Devuelve null si no se puede determinar con certeza (nunca se adivina).
 */
const normalizePipSize = value => {
    if (value === null || value === undefined || value === '') return null;
    const n = typeof value === 'string' ? Number(value.trim()) : value;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null;
    if (Number.isInteger(n)) return n <= 10 ? n : null;
    if (n > 0 && n < 1) {
        const decimals = Math.round(-Math.log10(n));
        return Math.abs(10 ** -decimals - n) < 1e-12 && decimals <= 10 ? decimals : null;
    }
    return null;
};

/**
 * Último dígito de una cotización respetando la precisión del instrumento. ÚNICA fuente de verdad:
 * el motor del bot (Ticks / helpers), el evaluador y el Digit Analyzer delegan aquí.
 *  - Texto: se usa tal cual (ya viene con los decimales del servidor, "1234.50" -> 0).
 *  - Número con `pip_size`: se formatea con toFixed(pip_size) (no se pierden ceros finales).
 *  - Número SIN `pip_size`: se usa String(n), que puede omitir ceros finales; el llamador debe pasar pip_size.
 * Nunca redondea a menos decimales que la cotización original.
 */
const getLastDigitFromQuote = (quote, pip_size) => {
    let text;
    if (typeof quote === 'number') {
        if (!Number.isFinite(quote)) return null;
        const decimals = normalizePipSize(pip_size);
        text = decimals !== null ? quote.toFixed(decimals) : String(quote);
    } else {
        text = String(quote ?? '').trim();
    }
    // Notación científica (1e-7) no tiene un último dígito de cotización fiable.
    if (/e/i.test(text)) return null;
    const last_char = text[text.length - 1];
    return /^\d$/.test(last_char ?? '') ? Number(last_char) : null;
};

/**
 * Probabilidad TEÓRICA de ganar bajo el modelo uniforme de 10 dígitos equiprobables e independientes
 * (válido para los índices sintéticos). No es una estimación de los datos ni una cotización.
 */
const getTheoreticalWinProbability = (contract_type, prediction) => {
    const rule = DIGIT_CONTRACT_RULES[contract_type];
    if (!rule) return null;
    if (!rule.needs_prediction) return 0.5;
    const digit = parseDigit(prediction);
    if (digit === null || digit < rule.min || digit > rule.max) return null;
    switch (contract_type) {
        case 'DIGITMATCH':
            return 0.1;
        case 'DIGITDIFF':
            return 0.9;
        case 'DIGITOVER':
            return (9 - digit) / 10;
        case 'DIGITUNDER':
            return digit / 10;
        default:
            return null;
    }
};

/**
 * Predicciones que acepta un tipo de operación del bloque (matchesdiffers / overunder): unión de los
 * rangos de sus contratos. Lista vacía para Even/Odd (sin predicción) y tipos que no son de dígitos.
 * Se usa como respaldo cuando el servidor no informa `last_digit_range`.
 */
const getDigitTradeTypeRange = (trade_type, server_range) => {
    const ranges = (DIGIT_TRADE_TYPE_CONTRACTS[trade_type] ?? []).map(type => getDigitRange(type, server_range)).filter(Boolean);
    if (ranges.length === 0) return [];
    const min = Math.min(...ranges.map(r => r.min));
    const max = Math.max(...ranges.map(r => r.max));
    return Array.from({ length: Math.max(0, max - min + 1) }, (_, i) => min + i);
};

/** Resultado teórico de un contrato de dígitos a partir de la cotización final. */
const evaluateDigitContract = (contract_type, prediction, exit_quote, pip_size) => {
    const last_digit = getLastDigitFromQuote(exit_quote, pip_size);
    if (last_digit === null || !isDigitContract(contract_type)) return null;

    const rule = DIGIT_CONTRACT_RULES[contract_type];
    if (rule.needs_prediction) {
        const digit = parseDigit(prediction);
        if (digit === null) return null;
        switch (contract_type) {
            case 'DIGITMATCH':
                return last_digit === digit ? 'win' : 'loss';
            case 'DIGITDIFF':
                return last_digit !== digit ? 'win' : 'loss';
            case 'DIGITOVER':
                return last_digit > digit ? 'win' : 'loss';
            case 'DIGITUNDER':
                return last_digit < digit ? 'win' : 'loss';
            default:
                return null;
        }
    }
    return rule.valid_digits.includes(last_digit) ? 'win' : 'loss';
};

/**
 * Dígitos que ganan para un contrato (útil para el selector visual).
 */
const getWinningDigits = (contract_type, prediction) => {
    const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const rule = DIGIT_CONTRACT_RULES[contract_type];
    if (!rule) return [];
    if (!rule.needs_prediction) return [...rule.valid_digits];
    const digit = parseDigit(prediction);
    if (digit === null) return [];
    return all.filter(d => evaluateDigitContract(contract_type, digit, String(d)) === 'win');
};

/**
 * Compara el resultado informado por Deriv (`status` won/lost) con el resultado teórico recalculado desde
 * `exit_tick_display_value` y `barrier`. Es solo una verificación de coherencia (la fuente de verdad del
 * pago es siempre Deriv). Devuelve { checked: false } si faltan datos o el contrato no es de dígitos.
 */
const verifyDigitSettlement = contract => {
    if (!contract || !isDigitContract(contract.contract_type)) return { checked: false };
    const actual = contract.status === 'won' ? 'win' : contract.status === 'lost' ? 'loss' : null;
    if (!actual) return { checked: false };
    const needs_prediction = digitContractNeedsPrediction(contract.contract_type);
    const expected = evaluateDigitContract(
        contract.contract_type,
        needs_prediction ? contract.barrier : null,
        contract.exit_tick_display_value
    );
    if (expected === null) return { checked: false };
    return {
        checked: true,
        matches: expected === actual,
        expected,
        actual,
        last_digit: getLastDigitFromQuote(contract.exit_tick_display_value),
    };
};

/**
 * Paridad desde un dígito (selector de dígitos de Bot Builder en Even/Odd):
 * 0, 2, 4, 6, 8 -> DIGITEVEN; 1, 3, 5, 7, 9 -> DIGITODD. Cualquier otro valor -> null.
 */
const getParityContractForDigit = digit => {
    const parsed = parseDigit(digit);
    if (parsed === null) return null;
    return parsed % 2 === 0 ? 'DIGITEVEN' : 'DIGITODD';
};

/** ¿Se informó un dígito de paridad? (el código generado emite `undefined` cuando no se eligió ninguno). */
const hasParityDigit = parity_digit =>
    !(parity_digit === undefined || parity_digit === null || parity_digit === '' || parity_digit === -1);

/**
 * Contrato REAL a comprar. Solo Even/Odd se reasignan según el dígito de paridad elegido; el resto de
 * contratos (Matches, Differs, Over, Under...) no se tocan jamás. Nunca produce barrera: Even/Odd no la llevan.
 */
const resolveParityContractType = (contract_type, parity_digit) => {
    if (contract_type !== 'DIGITEVEN' && contract_type !== 'DIGITODD') return contract_type;
    if (!hasParityDigit(parity_digit)) return contract_type;
    return getParityContractForDigit(parity_digit) ?? contract_type;
};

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

const DIGIT_LIST = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const DEFAULT_WINDOWS = [100, 500, 1000, 5000, 10000];
const MAX_TICK_BUFFER = 10000;
const MIN_SAMPLE_UNIFORMITY = 50; // regla práctica: frecuencia esperada >= 5 por dígito
const MIN_SAMPLE_ESTIMATE = 500;
const INSUFFICIENT_EDGE_MESSAGE = 'Información insuficiente para estimar una ventaja estadística.';

const isNum = value => typeof value === 'number' && Number.isFinite(value);
const isPositive = value => isNum(value) && value > 0;

/* ------------------------------------------------------------------ */
/* Funciones estadísticas básicas                                      */
/* ------------------------------------------------------------------ */

// Φ(z): función de distribución normal estándar (Abramowitz-Stegun 7.1.26, error < 1.5e-7).
const normalCdf = z => {
    const x = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * x);
    const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
    const erf = 1 - poly * Math.exp(-x * x);
    return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
};

const twoSidedNormalP = z => 2 * (1 - normalCdf(Math.abs(z)));

// Cuantil de la normal estándar (aproximación de Acklam, error relativo < 1.2e-9).
const normalQuantile = p => {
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
const chiSquareSurvival = (statistic, df) => {
    if (!isNum(statistic) || statistic < 0 || !(df > 0)) return NaN;
    return Math.min(1, Math.max(0, gammaQ(df / 2, statistic / 2)));
};

/**
 * Intervalo de Wilson para una proporción. `comparisons` aplica la corrección de Bonferroni
 * (alfa = 0.05 / comparaciones) cuando se examinan varias hipótesis a la vez (p. ej. los 10 dígitos).
 */
const wilsonInterval = (successes, n, comparisons = 1) => {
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

const roundMoney = (value, decimals = 2) => {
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
const computeEconomics = ({ price, payout, stake, win_probability = null } = {}) => {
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
const economicsFromProposal = (proposal, contract_type, prediction, stake) => {
    if (!proposal) return null;
    const price = Number(proposal.ask_price);
    const payout = Number(proposal.payout);
    const theoretical_probability = getTheoreticalWinProbability(contract_type, prediction);
    const economics = computeEconomics({ price, payout, stake, win_probability: theoretical_probability });
    if (!economics) return null;
    return { ...economics, contract_type, prediction: parseDigit(prediction), theoretical_probability, probability_basis: 'theoretical' };
};

/** Tabla ilustrativa stake -> payout -> neto para un ratio dado (calculadora; NO son cotizaciones reales). */
const buildPayoutTable = (ratio, stakes = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) => {
    if (!isPositive(ratio)) return [];
    return stakes.map(stake => ({
        stake,
        payout: roundMoney(stake * ratio),
        net_profit: roundMoney(stake * ratio - stake),
    }));
};

const estimateProbability = ({ successes, n, comparisons = 1, min_sample = MIN_SAMPLE_ESTIMATE }) => {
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
const assessEdge = ({ successes, n, price, payout, comparisons = 1, min_sample = MIN_SAMPLE_ESTIMATE, theoretical_probability = null }) => {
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
const makeTick = (epoch, quote, pip_size) => {
    const e = Number(epoch);
    const q = typeof quote === 'string' ? Number(quote) : quote;
    if (!isNum(e) || !isNum(q)) return null;
    // Con cotización numérica y sin pip_size NO se puede garantizar el dígito (se perderían ceros finales).
    const digit = typeof quote === 'string' || Number.isInteger(pip_size) ? getLastDigitFromQuote(quote, pip_size) : null;
    return { epoch: e, quote: q, digit };
};

/** Dígitos válidos (0-9) de una lista de ticks {digit} o de números. Ignora los ticks sin dígito fiable. */
const ticksToDigits = ticks => (ticks || []).map(t => (typeof t === 'number' ? t : t?.digit)).filter(d => Number.isInteger(d) && d >= 0 && d <= 9);

/** Une listas de ticks por época (ordenadas, sin duplicados). Útil al reconectar y volver a pedir historial. */
const mergeTicks = (existing = [], incoming = [], max = MAX_TICK_BUFFER) => {
    const by_epoch = new Map();
    existing.forEach(t => by_epoch.set(t.epoch, t));
    incoming.forEach(t => {
        if (t && !by_epoch.has(t.epoch)) by_epoch.set(t.epoch, t);
    });
    const merged = [...by_epoch.values()].sort((a, b) => a.epoch - b.epoch);
    return merged.length > max ? merged.slice(merged.length - max) : merged;
};

/** Añade un tick en vivo. status: 'added' | 'duplicate' | 'stale' | 'invalid'. */
const appendTick = (buffer = [], tick, max = MAX_TICK_BUFFER) => {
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

const parityOf = digit => (digit % 2 === 0 ? 'even' : 'odd');

const analyzeDigits = (digits, { last_n = 20 } = {}) => {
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
const compareWindows = (digits, windows = DEFAULT_WINDOWS) => {
    const clean = ticksToDigits(digits);
    return windows.map(window => {
        if (clean.length < window) return { window, available: false, have: clean.length, analysis: null };
        return { window, available: true, have: clean.length, analysis: analyzeDigits(clean.slice(clean.length - window)) };
    });
};

/* ------------------------------------------------------------------ */
/* Sugerencias experimentales                                          */
/* ------------------------------------------------------------------ */

const SUGGESTION_METHODS = {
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

const suggestMatchesDigit = (digits, { window = 1000, alpha = 0.01, min_sample = 1000 } = {}) => {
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

const suggestParity = (digits, { window = 500, alpha = 0.01, min_sample = 500 } = {}) => {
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
const openHypotheticalTrade = ({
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
const resolveHypotheticalTrade = (trade, ticks) => {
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

const resolvePendingTrades = (trades, ticks) => (trades || []).map(t => resolveHypotheticalTrade(t, ticks));

const summarizeTrades = trades => {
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

const STRATEGY_IDS = ['fixed', 'hot_digit', 'cold_digit', 'parity_hot', 'parity_cold', 'parity_follow_last', 'parity_reverse_last', 'statistical_suggestion'];

const STRATEGY_LABELS = {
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
const decideStrategy = (strategy, known, config) => {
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
const runBacktest = config => {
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
const compareStrategies = (config, strategies = STRATEGY_IDS) => {
    const results = strategies.map(strategy => runBacktest({ ...config, strategy }));
    const comparisons = Math.max(1, results.filter(r => r.trade_count > 0).length);
    return results.map(r => ({ ...r, comparisons }));
};

/** Ejecuta la misma estrategia con varias ventanas. */
const compareBacktestWindows = (config, windows = DEFAULT_WINDOWS) =>
    windows.map(window => ({ window, ...runBacktest({ ...config, window }) }));

/** Generador pseudoaleatorio con semilla (mulberry32): solo para simulaciones SINTÉTICAS etiquetadas como tales. */
const generateSyntheticDigits = (count, seed = 1) => {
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

/**
 * Gestión de recuperación y objetivo de ganancia para Matches / Even / Odd.
 *
 * IMPORTANTE (honestidad matemática): esto es GESTIÓN DE STAKE y SEGUIMIENTO de operaciones.
 * No cambia la probabilidad de ganar de ningún contrato de Deriv (Matches ≈ 10 %, Even/Odd ≈ 50 % en el
 * modelo uniforme) y no garantiza ganancia: tras N pérdidas seguidas el siguiente stake es mayor y una
 * nueva pérdida lo hace crecer más. Por eso existen límites duros (stake, pérdida acumulada, nº de
 * pérdidas seguidas, inversión del ciclo y saldo) que DETIENEN el bot en lugar de superarlos.
 *
 * Este archivo es lógica pura (sin imports del bot): lo usan el motor (Recovery.js) y, a través de
 * scripts/sync-digit-core.js, la página Home (window.DigitCore). Mantener solo `export const`.
 *
 * Terminología:
 *   stake            dinero invertido en una operación (precio de compra).
 *   payout total     retorno bruto si gana (incluye el stake).
 *   ratio R          payout total / stake.
 *   beneficio neto   si gana: stake × (R − 1); si pierde: −stake.
 *   pnl del ciclo    suma de los beneficios netos de las operaciones del ciclo actual (negativo si va perdiendo).
 *   objetivo         beneficio neto que se quiere conseguir DESPUÉS de cubrir las pérdidas del ciclo.
 *
 * Stake de recuperación (R real de la propuesta de Deriv, nunca un payout fijo):
 *   stake × (R − 1) + pnl_ciclo ≥ objetivo   ⇒   stake = (objetivo − pnl_ciclo) / (R − 1)   (redondeado hacia arriba al centavo)
 */

const RECOVERY_SETTINGS_KEY = 'tradelab-recovery-settings';
const RECOVERY_STATE_KEY = 'tradelab-recovery-state';
const RECOVERY_STATE_VERSION = 1;

/** Contratos compatibles con la estrategia. Differs/Over/Under no se gestionan aquí. */
// Matches NO se gestiona: siempre opera el stake elegido en Bot Builder (decisión del usuario).
const RECOVERY_CONTRACT_TYPES = ['DIGITEVEN', 'DIGITODD'];

const LOSS_TARGET_PRESETS = [5, 6, 7, 8];
const LOSS_TARGET_MIN = 1;
const LOSS_TARGET_MAX = 50;

/** Tolerancia monetaria para comparar importes ya redondeados a centavos. */
const MONEY_EPSILON = 0.005;

const DEFAULT_RECOVERY_SETTINGS = {
    // Aumentar probabilidad de ganancia (nombre de la opción en Home; ver nota de honestidad arriba).
    enabled: false,
    // Pérdidas consecutivas con el stake base antes de pasar al stake de recuperación.
    loss_target: 7,
    // Porcentaje de ganancia objetivo: 'percent' (sobre una base) o 'amount' (importe fijo).
    profit_mode: 'percent',
    profit_percent: 10,
    // Base del porcentaje: 'base_stake' = % del stake inicial del ciclo; 'cycle_loss' = % de las pérdidas acumuladas.
    profit_basis: 'base_stake',
    profit_amount: 1,
    // Límites (0 = sin límite para ese concepto; el saldo disponible SIEMPRE se comprueba).
    max_stake: 50,
    max_accumulated_loss: 200,
    max_consecutive_losses: 12,
    max_investment: 0,
    // Rechaza cotizaciones con ratio de pago por debajo de este valor (0 = solo exige ratio > 1).
    min_payout_ratio: 0,
};

const toNumber = (value, fallback) => {
    if (value === null || value === undefined || value === '') return fallback;
    const n = typeof value === 'string' ? Number(value.trim().replace(',', '.')) : Number(value);
    return Number.isFinite(n) ? n : fallback;
};

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

const roundCurrency = (value, decimals = 2) => {
    const factor = 10 ** decimals;
    return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
};

/** Redondeo HACIA ARRIBA al decimal de la divisa, tolerando el ruido de coma flotante (1.1216 → 1.13, 1.13000001 → 1.13). */
const ceilCurrency = (value, decimals = 2) => {
    const factor = 10 ** decimals;
    return Math.ceil(Number(value) * factor - 1e-9) / factor;
};

/** Normaliza ajustes de cualquier origen (localStorage, UI): tipos, rangos y valores por defecto. */
const normalizeRecoverySettings = raw => {
    const src = raw && typeof raw === 'object' ? raw : {};
    const d = DEFAULT_RECOVERY_SETTINGS;
    return {
        enabled: src.enabled === true,
        loss_target: clamp(Math.round(toNumber(src.loss_target, d.loss_target)), LOSS_TARGET_MIN, LOSS_TARGET_MAX),
        profit_mode: src.profit_mode === 'amount' ? 'amount' : 'percent',
        profit_percent: clamp(roundCurrency(toNumber(src.profit_percent, d.profit_percent), 2), 0, 1000),
        profit_basis: src.profit_basis === 'cycle_loss' ? 'cycle_loss' : 'base_stake',
        profit_amount: clamp(roundCurrency(toNumber(src.profit_amount, d.profit_amount), 2), 0, 1000000),
        max_stake: Math.max(0, roundCurrency(toNumber(src.max_stake, d.max_stake), 2)),
        max_accumulated_loss: Math.max(0, roundCurrency(toNumber(src.max_accumulated_loss, d.max_accumulated_loss), 2)),
        max_consecutive_losses: Math.max(0, Math.round(toNumber(src.max_consecutive_losses, d.max_consecutive_losses))),
        max_investment: Math.max(0, roundCurrency(toNumber(src.max_investment, d.max_investment), 2)),
        min_payout_ratio: Math.max(0, roundCurrency(toNumber(src.min_payout_ratio, d.min_payout_ratio), 2)),
    };
};

/** Advertencias de configuración incoherente (no bloquean el guardado; se muestran en Home). */
const getRecoverySettingsWarnings = settings => {
    const s = normalizeRecoverySettings(settings);
    const warnings = [];
    if (s.max_consecutive_losses > 0 && s.max_consecutive_losses <= s.loss_target) {
        warnings.push('max_consecutive_below_target');
    }
    if (s.profit_mode === 'percent' && s.profit_percent === 0) warnings.push('zero_profit_target');
    if (s.profit_mode === 'amount' && s.profit_amount === 0) warnings.push('zero_profit_target');
    if (s.max_stake === 0 && s.max_accumulated_loss === 0 && s.max_consecutive_losses === 0 && s.max_investment === 0) {
        warnings.push('no_limits');
    }
    return warnings;
};

// ---------------------------------------------------------------------------------------------
// Persistencia (try/catch: localStorage puede no existir o estar bloqueado)
// ---------------------------------------------------------------------------------------------

const getStorage = () => {
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch (e) {
        return null;
    }
};

const loadRecoverySettings = () => {
    const storage = getStorage();
    if (!storage) return normalizeRecoverySettings(null);
    try {
        return normalizeRecoverySettings(JSON.parse(storage.getItem(RECOVERY_SETTINGS_KEY) || 'null'));
    } catch (e) {
        return normalizeRecoverySettings(null);
    }
};

const saveRecoverySettings = settings => {
    const normalized = normalizeRecoverySettings(settings);
    const storage = getStorage();
    if (storage) {
        try {
            storage.setItem(RECOVERY_SETTINGS_KEY, JSON.stringify(normalized));
        } catch (e) {
            // sin espacio / modo privado: los ajustes siguen en memoria del llamador
        }
    }
    return normalized;
};

// ---------------------------------------------------------------------------------------------
// Estado del ciclo (por cuenta: demo y real nunca comparten pérdidas acumuladas)
// ---------------------------------------------------------------------------------------------

const createRecoveryState = () => ({
    version: RECOVERY_STATE_VERSION,
    mode: 'waiting', // 'waiting' (stake base) | 'recovering' (stake calculado)
    consecutive_losses: 0,
    accumulated_loss: 0, // suma de pérdidas brutas del ciclo (dinero perdido)
    cycle_pnl: 0, // beneficio neto acumulado del ciclo (≤ 0 mientras se recupera)
    cycle_invested: 0, // suma de stakes del ciclo
    cycle_trades: 0,
    base_stake: 0,
    cycles_completed: 0,
    last_result: null,
    updated_at: 0,
});

const normalizeRecoveryState = raw => {
    const base = createRecoveryState();
    if (!raw || typeof raw !== 'object' || raw.version !== RECOVERY_STATE_VERSION) return base;
    const n = (v, fallback = 0) => toNumber(v, fallback);
    return {
        ...base,
        mode: raw.mode === 'recovering' ? 'recovering' : 'waiting',
        consecutive_losses: Math.max(0, Math.round(n(raw.consecutive_losses))),
        accumulated_loss: Math.max(0, roundCurrency(n(raw.accumulated_loss))),
        cycle_pnl: roundCurrency(n(raw.cycle_pnl)),
        cycle_invested: Math.max(0, roundCurrency(n(raw.cycle_invested))),
        cycle_trades: Math.max(0, Math.round(n(raw.cycle_trades))),
        base_stake: Math.max(0, roundCurrency(n(raw.base_stake))),
        cycles_completed: Math.max(0, Math.round(n(raw.cycles_completed))),
        last_result: raw.last_result === 'win' || raw.last_result === 'loss' ? raw.last_result : null,
        updated_at: n(raw.updated_at),
    };
};

const readStateMap = () => {
    const storage = getStorage();
    if (!storage) return {};
    try {
        const parsed = JSON.parse(storage.getItem(RECOVERY_STATE_KEY) || '{}');
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
        return {};
    }
};

const loadRecoveryState = account_id => normalizeRecoveryState(readStateMap()[account_id || 'default']);

const saveRecoveryState = (account_id, state) => {
    const storage = getStorage();
    const next = { ...normalizeRecoveryState(state), updated_at: Date.now() };
    if (storage) {
        try {
            const map = readStateMap();
            map[account_id || 'default'] = next;
            storage.setItem(RECOVERY_STATE_KEY, JSON.stringify(map));
        } catch (e) {
            // sin espacio: el estado sigue en memoria del motor
        }
    }
    return next;
};

/** Reinicia el ciclo de una cuenta (o de todas si no se indica). */
const resetRecoveryState = account_id => {
    const storage = getStorage();
    if (!storage) return createRecoveryState();
    try {
        if (!account_id) {
            storage.removeItem(RECOVERY_STATE_KEY);
        } else {
            const map = readStateMap();
            delete map[account_id];
            storage.setItem(RECOVERY_STATE_KEY, JSON.stringify(map));
        }
    } catch (e) {
        // ignorar
    }
    return createRecoveryState();
};

// ---------------------------------------------------------------------------------------------
// Matemática de recuperación
// ---------------------------------------------------------------------------------------------

/** Ratio de pago (payout total / stake) a partir de una propuesta real de Deriv. null si no es válida. */
const getPayoutRatio = (ask_price, payout) => {
    const price = Number(ask_price);
    const total = Number(payout);
    if (!Number.isFinite(price) || !Number.isFinite(total) || price <= 0 || total <= 0) return null;
    return total / price;
};

/** Beneficio neto de la operación ganadora: payout total − precio de compra (NO el payout total). */
const getNetProfitIfWin = (ask_price, payout) => {
    const price = Number(ask_price);
    const total = Number(payout);
    if (!Number.isFinite(price) || !Number.isFinite(total)) return null;
    return roundCurrency(total - price);
};

/**
 * Objetivo monetario de beneficio neto.
 *  - modo 'amount': importe fijo.
 *  - modo 'percent', base 'base_stake': % del stake inicial del ciclo (el % del PAGO del contrato no interviene).
 *  - modo 'percent', base 'cycle_loss': % de las pérdidas acumuladas (si aún no hay pérdidas, usa el stake base).
 */
const computeTargetProfit = (settings, { base_stake = 0, accumulated_loss = 0 } = {}) => {
    const s = normalizeRecoverySettings(settings);
    if (s.profit_mode === 'amount') return roundCurrency(s.profit_amount);
    const base = s.profit_basis === 'cycle_loss' && accumulated_loss > 0 ? accumulated_loss : base_stake;
    return roundCurrency((s.profit_percent / 100) * Math.max(0, Number(base) || 0));
};

/**
 * Stake necesario para que UNA operación ganadora cubra las pérdidas del ciclo y deje `target_profit` neto.
 * Devuelve { ok, stake, net_if_win, expected_final_pnl, payout_ratio } o { ok:false, reason }.
 */
const computeRecoveryStake = ({ cycle_pnl = 0, target_profit = 0, payout_ratio, decimals = 2, min_stake = 0 }) => {
    const ratio = Number(payout_ratio);
    if (!Number.isFinite(ratio) || ratio <= 1) return { ok: false, reason: 'payout_not_profitable' };
    const net_per_stake = ratio - 1;
    const needed = target_profit - cycle_pnl; // dinero neto que debe ganar la operación
    let stake = ceilCurrency(Math.max(needed, 0) / net_per_stake, decimals);
    if (stake < min_stake) stake = ceilCurrency(min_stake, decimals);
    const net_if_win = roundCurrency(stake * net_per_stake, decimals);
    return {
        ok: true,
        stake,
        needed: roundCurrency(needed, decimals),
        net_if_win,
        expected_final_pnl: roundCurrency(cycle_pnl + net_if_win, decimals),
        payout_ratio: ratio,
    };
};

// ---------------------------------------------------------------------------------------------
// Límites y decisión
// ---------------------------------------------------------------------------------------------

/**
 * Comprueba los límites ANTES de operar. Devuelve null si se puede operar o
 * { code, params } con el motivo exacto por el que NO se puede continuar.
 * Orden: límites de racha/pérdida → saldo → stake → inversión. El saldo conectado es obligatorio.
 */
const checkRecoveryLimits = ({ settings, state, stake, balance }) => {
    const s = normalizeRecoverySettings(settings);
    if (s.max_consecutive_losses > 0 && state.consecutive_losses >= s.max_consecutive_losses) {
        return { code: 'max_consecutive_losses', params: { limit: s.max_consecutive_losses, current: state.consecutive_losses } };
    }
    if (s.max_accumulated_loss > 0 && state.accumulated_loss >= s.max_accumulated_loss - MONEY_EPSILON) {
        return { code: 'max_accumulated_loss', params: { limit: s.max_accumulated_loss, current: state.accumulated_loss } };
    }
    if (!Number.isFinite(Number(balance)) || Number(balance) <= 0) {
        return { code: 'balance_unavailable', params: { balance } };
    }
    if (stake === undefined || stake === null) return null;
    if (stake > Number(balance) + MONEY_EPSILON) {
        return { code: 'insufficient_balance', params: { stake, balance: Number(balance) } };
    }
    if (s.max_stake > 0 && stake > s.max_stake + MONEY_EPSILON) {
        return { code: 'max_stake', params: { stake, limit: s.max_stake } };
    }
    if (s.max_accumulated_loss > 0 && state.accumulated_loss + stake > s.max_accumulated_loss + MONEY_EPSILON) {
        return {
            code: 'max_accumulated_loss_projected',
            params: { stake, limit: s.max_accumulated_loss, current: state.accumulated_loss, projected: roundCurrency(state.accumulated_loss + stake) },
        };
    }
    if (s.max_investment > 0 && state.cycle_invested + stake > s.max_investment + MONEY_EPSILON) {
        return {
            code: 'max_investment',
            params: { stake, limit: s.max_investment, invested: state.cycle_invested, projected: roundCurrency(state.cycle_invested + stake) },
        };
    }
    return null;
};

/**
 * Modo del siguiente trade según el ciclo: 'recover' cuando se alcanzó el objetivo de pérdidas
 * consecutivas (o ya se está recuperando); 'base' mientras tanto.
 */
const getNextTradeMode = (settings, state) => {
    const s = normalizeRecoverySettings(settings);
    return state.mode === 'recovering' || state.consecutive_losses >= s.loss_target ? 'recover' : 'base';
};

/**
 * Evalúa un stake candidato contra una cotización real. Función pura usada por el motor en cada intento.
 *  quote: { ask_price, payout } de la propuesta real.
 */
const evaluateRecoveryTrade = ({ settings, state, base_stake, quote, balance, decimals = 2 }) => {
    const s = normalizeRecoverySettings(settings);
    const mode = getNextTradeMode(s, state);
    const ratio = getPayoutRatio(quote?.ask_price, quote?.payout);
    const target_profit = computeTargetProfit(s, {
        base_stake: state.base_stake > 0 ? state.base_stake : base_stake,
        accumulated_loss: state.accumulated_loss,
    });
    const result = { mode, target_profit, payout_ratio: ratio, cycle_pnl: state.cycle_pnl };

    if (mode === 'recover') {
        if (ratio === null) return { ...result, ok: false, reason: { code: 'no_quote', params: {} } };
        if (ratio <= 1 || (s.min_payout_ratio > 0 && ratio < s.min_payout_ratio)) {
            return { ...result, ok: false, reason: { code: 'payout_too_low', params: { ratio, min: Math.max(1, s.min_payout_ratio) } } };
        }
        const calc = computeRecoveryStake({ cycle_pnl: state.cycle_pnl, target_profit, payout_ratio: ratio, decimals });
        if (!calc.ok) return { ...result, ok: false, reason: { code: calc.reason, params: { ratio } } };
        const blocked = checkRecoveryLimits({ settings: s, state, stake: calc.stake, balance });
        return blocked ? { ...result, ...calc, ok: false, reason: blocked } : { ...result, ...calc, ok: true };
    }

    const stake = roundCurrency(base_stake, decimals);
    const blocked = checkRecoveryLimits({ settings: s, state, stake, balance });
    return blocked ? { ...result, stake, ok: false, reason: blocked } : { ...result, stake, ok: true };
};

/**
 * Registra el resultado de una operación y devuelve { state, event }.
 *  event.type: 'loss' | 'win_partial' | 'win_cycle_complete'
 * Una operación ganadora SOLO reinicia el ciclo si el pnl del ciclo alcanza el objetivo; si no, el ciclo
 * continúa (con la deuda reducida) para no "olvidar" pérdidas que aún no se han cubierto.
 */
const applyTradeResult = (state_in, settings, { profit, stake }) => {
    const s = normalizeRecoverySettings(settings);
    const state = { ...normalizeRecoveryState(state_in) };
    const p = roundCurrency(profit);
    const invested = Math.max(0, roundCurrency(stake));

    if (!(state.cycle_trades > 0) && !(state.consecutive_losses > 0)) state.base_stake = state.base_stake || invested;
    state.cycle_trades += 1;
    state.cycle_invested = roundCurrency(state.cycle_invested + invested);
    state.cycle_pnl = roundCurrency(state.cycle_pnl + p);

    if (p < 0) {
        state.consecutive_losses += 1;
        state.accumulated_loss = roundCurrency(state.accumulated_loss + -p);
        state.last_result = 'loss';
        if (state.consecutive_losses >= s.loss_target) state.mode = 'recovering';
        return { state, event: { type: 'loss', profit: p } };
    }

    state.last_result = 'win';
    state.consecutive_losses = 0;
    const target_profit = computeTargetProfit(s, { base_stake: state.base_stake, accumulated_loss: state.accumulated_loss });
    if (state.cycle_pnl >= target_profit - MONEY_EPSILON) {
        const completed = {
            cycle_pnl: state.cycle_pnl,
            accumulated_loss: state.accumulated_loss,
            trades: state.cycle_trades,
            target_profit,
        };
        const cycles_completed = state.cycles_completed + 1;
        return {
            state: { ...createRecoveryState(), cycles_completed, last_result: 'win' },
            event: { type: 'win_cycle_complete', profit: p, ...completed },
        };
    }
    return { state, event: { type: 'win_partial', profit: p, cycle_pnl: state.cycle_pnl, target_profit } };
};

/** Texto del motivo de bloqueo (inglés base; el motor lo pasa por localize si está disponible). */
const describeRecoveryBlock = reason => {
    if (!reason) return '';
    const p = reason.params || {};
    const money = v => (Number.isFinite(Number(v)) ? Number(v).toFixed(2) : String(v));
    switch (reason.code) {
        case 'max_consecutive_losses':
            return `Maximum consecutive losses reached (${p.current} of ${p.limit}). The bot was stopped.`;
        case 'max_accumulated_loss':
            return `Maximum accumulated loss reached (${money(p.current)} of ${money(p.limit)}). The bot was stopped.`;
        case 'max_accumulated_loss_projected':
            return `The required stake (${money(p.stake)}) would take the accumulated loss to ${money(p.projected)}, above the limit of ${money(p.limit)}. No trade was placed.`;
        case 'max_stake':
            return `The required stake (${money(p.stake)}) exceeds the maximum stake (${money(p.limit)}). No trade was placed.`;
        case 'max_investment':
            return `The required stake (${money(p.stake)}) would take the cycle investment to ${money(p.projected)}, above the limit of ${money(p.limit)}. No trade was placed.`;
        case 'insufficient_balance':
            return `The required stake (${money(p.stake)}) is higher than the available balance (${money(p.balance)}). No trade was placed.`;
        case 'balance_unavailable':
            return 'The balance of the connected account is not available, so the stake cannot be checked. No trade was placed.';
        case 'payout_too_low':
            return `The payout ratio of the current quote (${Number(p.ratio).toFixed(3)}x) is below the minimum required (${Number(p.min).toFixed(2)}x). No trade was placed.`;
        case 'payout_not_profitable':
            return 'The current quote cannot return more than the stake, so the profit target cannot be reached. No trade was placed.';
        case 'no_quote':
            return 'Deriv did not return a valid quote, so the recovery stake cannot be calculated. No trade was placed.';
        case 'target_not_reachable':
            return 'The quote returned by Deriv for the calculated stake does not reach the profit target. No trade was placed.';
        default:
            return 'The recovery strategy stopped the bot.';
    }
};

var api = { DIGIT_CONTRACT_RULES, DIGIT_TRADE_TYPE_MODES, DIGIT_TRADE_TYPE_CONTRACTS, isDigitTradeType, getDigitFallbackDurations, DIGIT_DEFAULT_PREDICTION, isDigitContract, DIGIT_CONTRACT_LABELS, digitContractNeedsPrediction, parseDigit, getDigitRange, getCommonDigitRange, validateDigitPrediction, formatDigitBarrier, normalizePipSize, getLastDigitFromQuote, getTheoreticalWinProbability, getDigitTradeTypeRange, evaluateDigitContract, getWinningDigits, verifyDigitSettlement, getParityContractForDigit, hasParityDigit, resolveParityContractType, DIGIT_LIST, DEFAULT_WINDOWS, MAX_TICK_BUFFER, MIN_SAMPLE_UNIFORMITY, MIN_SAMPLE_ESTIMATE, INSUFFICIENT_EDGE_MESSAGE, normalCdf, twoSidedNormalP, normalQuantile, chiSquareSurvival, wilsonInterval, roundMoney, computeEconomics, economicsFromProposal, buildPayoutTable, estimateProbability, assessEdge, makeTick, ticksToDigits, mergeTicks, appendTick, parityOf, analyzeDigits, compareWindows, SUGGESTION_METHODS, suggestMatchesDigit, suggestParity, openHypotheticalTrade, resolveHypotheticalTrade, resolvePendingTrades, summarizeTrades, STRATEGY_IDS, STRATEGY_LABELS, decideStrategy, runBacktest, compareStrategies, compareBacktestWindows, generateSyntheticDigits, RECOVERY_SETTINGS_KEY, RECOVERY_STATE_KEY, RECOVERY_STATE_VERSION, RECOVERY_CONTRACT_TYPES, LOSS_TARGET_PRESETS, LOSS_TARGET_MIN, LOSS_TARGET_MAX, DEFAULT_RECOVERY_SETTINGS, roundCurrency, ceilCurrency, normalizeRecoverySettings, getRecoverySettingsWarnings, loadRecoverySettings, saveRecoverySettings, createRecoveryState, normalizeRecoveryState, loadRecoveryState, saveRecoveryState, resetRecoveryState, getPayoutRatio, getNetProfitIfWin, computeTargetProfit, computeRecoveryStake, checkRecoveryLimits, getNextTradeMode, evaluateRecoveryTrade, applyTradeResult, describeRecoveryBlock };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.DigitCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
