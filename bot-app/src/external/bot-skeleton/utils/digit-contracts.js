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

export const DIGIT_CONTRACT_RULES = {
    DIGITMATCH: { needs_prediction: true, min: 0, max: 9 },
    DIGITDIFF: { needs_prediction: true, min: 0, max: 9 },
    DIGITEVEN: { needs_prediction: false, valid_digits: [0, 2, 4, 6, 8] },
    DIGITODD: { needs_prediction: false, valid_digits: [1, 3, 5, 7, 9] },
    DIGITOVER: { needs_prediction: true, min: 0, max: 8 },
    DIGITUNDER: { needs_prediction: true, min: 1, max: 9 },
};

// Tipo de operación del bloque "Trade type" -> modo del selector visual.
export const DIGIT_TRADE_TYPE_MODES = {
    matchesdiffers: 'select',
    evenodd: 'parity',
    overunder: 'threshold',
};

// Contratos que ofrece cada tipo de operación de dígitos.
export const DIGIT_TRADE_TYPE_CONTRACTS = {
    matchesdiffers: ['DIGITMATCH', 'DIGITDIFF'],
    evenodd: ['DIGITEVEN', 'DIGITODD'],
    overunder: ['DIGITOVER', 'DIGITUNDER'],
};

export const isDigitTradeType = trade_type => Object.prototype.hasOwnProperty.call(DIGIT_TRADE_TYPE_CONTRACTS, trade_type);

// Los contratos de dígitos solo admiten ticks (1-10). Solo se usa cuando el servidor no entrega
// duraciones: evita ofrecer segundos/minutos/horas/días, que son incompatibles con estos contratos.
export const getDigitFallbackDurations = () => [{ display: 'Ticks', unit: 't', min: 1, max: 10 }];

// Predicción inicial al crear el bloque (configurable por tipo de operación).
export const DIGIT_DEFAULT_PREDICTION = {
    matchesdiffers: 1,
    overunder: 1,
};

export const isDigitContract = contract_type => Object.prototype.hasOwnProperty.call(DIGIT_CONTRACT_RULES, contract_type);

export const digitContractNeedsPrediction = contract_type => !!DIGIT_CONTRACT_RULES[contract_type]?.needs_prediction;

/**
 * Convierte un valor a un dígito entero (0-9). Devuelve null si no es un entero válido:
 * vacío, NaN, decimales ("5.5"), negativos, notación científica, texto, etc.
 */
export const parseDigit = value => {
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
export const getDigitRange = (contract_type, server_range) => {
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
export const getCommonDigitRange = (contract_types = [], server_range) => {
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
export const validateDigitPrediction = (contract_types, prediction, server_range) => {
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
export const formatDigitBarrier = prediction => {
    const digit = parseDigit(prediction);
    return digit === null ? undefined : String(digit);
};

/**
 * Último dígito de una cotización respetando la precisión del instrumento.
 * Si llega un número se formatea con `pip_size` (sin redondeos que alteren el dígito: 1234.50 -> 0).
 * Si llega texto se usa tal cual (ya viene con la precisión del servidor).
 */
export const getLastDigitFromQuote = (quote, pip_size) => {
    let text;
    if (typeof quote === 'number') {
        text = Number.isInteger(pip_size) && pip_size >= 0 ? quote.toFixed(pip_size) : String(quote);
    } else {
        text = String(quote ?? '').trim();
    }
    const last_char = text[text.length - 1];
    return /^\d$/.test(last_char ?? '') ? Number(last_char) : null;
};

/** Resultado teórico de un contrato de dígitos a partir de la cotización final. */
export const evaluateDigitContract = (contract_type, prediction, exit_quote, pip_size) => {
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
export const getWinningDigits = (contract_type, prediction) => {
    const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const rule = DIGIT_CONTRACT_RULES[contract_type];
    if (!rule) return [];
    if (!rule.needs_prediction) return [...rule.valid_digits];
    const digit = parseDigit(prediction);
    if (digit === null) return [];
    return all.filter(d => evaluateDigitContract(contract_type, digit, String(d)) === 'win');
};
