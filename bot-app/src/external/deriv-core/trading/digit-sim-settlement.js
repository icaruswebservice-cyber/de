/**
 * Liquidación simulada de contratos de dígitos (Matches, Differs, Even, Odd, Over, Under).
 *
 * El broker simulado NO usa el "porcentaje de ganancia" global para estos contratos: el resultado sale de la
 * regla real del contrato aplicada al último dígito del tick de salida (Matches gana ≈10 % de las veces,
 * Even/Odd ≈50 %). Si no hay tick real disponible se sortea un dígito uniforme 0-9 (la distribución teórica),
 * nunca una tasa de acierto global.
 */
import {
    evaluateDigitContract,
    getLastDigitFromQuote,
    isDigitContract,
    normalizePipSize,
} from '../../bot-skeleton/utils/digit-contracts';

/**
 * @returns {null | { won: boolean, last_digit: number|null, source: 'real_tick'|'uniform_digit', valid: boolean }}
 *   null si el contrato no es de dígitos (el llamador usa su lógica habitual).
 */
export const settleDigitContract = ({ contract_type, barrier, exit_quote, pip_size, random = Math.random }) => {
    if (!isDigitContract(contract_type)) return null;

    const real = evaluateDigitContract(contract_type, barrier, exit_quote, pip_size);
    if (real !== null) {
        return { won: real === 'win', last_digit: getLastDigitFromQuote(exit_quote, pip_size), source: 'real_tick', valid: true };
    }

    const last_digit = Math.min(9, Math.floor(random() * 10));
    const fallback = evaluateDigitContract(contract_type, barrier, String(last_digit));
    // Barrera inválida (p. ej. Matches sin dígito): nunca se concede una victoria.
    if (fallback === null) return { won: false, last_digit, source: 'uniform_digit', valid: false };
    return { won: fallback === 'win', last_digit, source: 'uniform_digit', valid: true };
};

/** Cotización de salida con la precisión del instrumento (conserva ceros finales: 1.50 → "1.50"). */
export const formatExitQuote = (exit, pip_size) => {
    if (typeof exit !== 'number' || !Number.isFinite(exit)) return undefined;
    const decimals = normalizePipSize(pip_size);
    return decimals !== null ? exit.toFixed(decimals) : String(exit);
};

/** El pago de un contrato de dígitos debe venir de una cotización real de Deriv (payout > stake). */
export const hasRealDigitPayout = (stake, payout) => {
    const s = Number(stake);
    const p = Number(payout);
    return Number.isFinite(s) && Number.isFinite(p) && s > 0 && p > s;
};

/**
 * Pago predeterminado de los contratos de ÍNDICES (no dígitos) en el broker simulado: retorno neto ≈88.6 %
 * (se trunca al centavo, así 1 USD → +0.88 y no +0.89).
 *   0.35 → neto 0.31 / total 0.66     1 → 0.88 / 1.88
 *   5 → 4.43 / 9.43                    10 → 8.86 / 18.86
 */
export const INDICES_NET_RETURN = 0.886;
export const getIndicesPayout = stake => {
    const s = Number(stake);
    if (!Number.isFinite(s) || s <= 0) return 0;
    const cents = Math.round(s * 100);
    const net = Math.floor(cents * INDICES_NET_RETURN + 1e-9) / 100;
    return Math.round((cents / 100 + net) * 100) / 100;
};
