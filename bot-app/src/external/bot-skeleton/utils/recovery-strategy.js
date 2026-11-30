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

export const RECOVERY_SETTINGS_KEY = 'tradelab-recovery-settings';
export const RECOVERY_STATE_KEY = 'tradelab-recovery-state';
export const RECOVERY_STATE_VERSION = 1;

/** Contratos compatibles con la estrategia. Differs/Over/Under no se gestionan aquí. */
// Matches NO se gestiona: siempre opera el stake elegido en Bot Builder (decisión del usuario).
export const RECOVERY_CONTRACT_TYPES = ['DIGITEVEN', 'DIGITODD'];

export const LOSS_TARGET_PRESETS = [5, 6, 7, 8];
export const LOSS_TARGET_MIN = 1;
export const LOSS_TARGET_MAX = 50;

/** Tolerancia monetaria para comparar importes ya redondeados a centavos. */
const MONEY_EPSILON = 0.005;

export const DEFAULT_RECOVERY_SETTINGS = {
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

export const roundCurrency = (value, decimals = 2) => {
    const factor = 10 ** decimals;
    return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
};

/** Redondeo HACIA ARRIBA al decimal de la divisa, tolerando el ruido de coma flotante (1.1216 → 1.13, 1.13000001 → 1.13). */
export const ceilCurrency = (value, decimals = 2) => {
    const factor = 10 ** decimals;
    return Math.ceil(Number(value) * factor - 1e-9) / factor;
};

/** Normaliza ajustes de cualquier origen (localStorage, UI): tipos, rangos y valores por defecto. */
export const normalizeRecoverySettings = raw => {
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
export const getRecoverySettingsWarnings = settings => {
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

export const loadRecoverySettings = () => {
    const storage = getStorage();
    if (!storage) return normalizeRecoverySettings(null);
    try {
        return normalizeRecoverySettings(JSON.parse(storage.getItem(RECOVERY_SETTINGS_KEY) || 'null'));
    } catch (e) {
        return normalizeRecoverySettings(null);
    }
};

export const saveRecoverySettings = settings => {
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

export const createRecoveryState = () => ({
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

export const normalizeRecoveryState = raw => {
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

export const loadRecoveryState = account_id => normalizeRecoveryState(readStateMap()[account_id || 'default']);

export const saveRecoveryState = (account_id, state) => {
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
export const resetRecoveryState = account_id => {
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
export const getPayoutRatio = (ask_price, payout) => {
    const price = Number(ask_price);
    const total = Number(payout);
    if (!Number.isFinite(price) || !Number.isFinite(total) || price <= 0 || total <= 0) return null;
    return total / price;
};

/** Beneficio neto de la operación ganadora: payout total − precio de compra (NO el payout total). */
export const getNetProfitIfWin = (ask_price, payout) => {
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
export const computeTargetProfit = (settings, { base_stake = 0, accumulated_loss = 0 } = {}) => {
    const s = normalizeRecoverySettings(settings);
    if (s.profit_mode === 'amount') return roundCurrency(s.profit_amount);
    const base = s.profit_basis === 'cycle_loss' && accumulated_loss > 0 ? accumulated_loss : base_stake;
    return roundCurrency((s.profit_percent / 100) * Math.max(0, Number(base) || 0));
};

/**
 * Stake necesario para que UNA operación ganadora cubra las pérdidas del ciclo y deje `target_profit` neto.
 * Devuelve { ok, stake, net_if_win, expected_final_pnl, payout_ratio } o { ok:false, reason }.
 */
export const computeRecoveryStake = ({ cycle_pnl = 0, target_profit = 0, payout_ratio, decimals = 2, min_stake = 0 }) => {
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
export const checkRecoveryLimits = ({ settings, state, stake, balance }) => {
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
export const getNextTradeMode = (settings, state) => {
    const s = normalizeRecoverySettings(settings);
    return state.mode === 'recovering' || state.consecutive_losses >= s.loss_target ? 'recover' : 'base';
};

/**
 * Evalúa un stake candidato contra una cotización real. Función pura usada por el motor en cada intento.
 *  quote: { ask_price, payout } de la propuesta real.
 */
export const evaluateRecoveryTrade = ({ settings, state, base_stake, quote, balance, decimals = 2 }) => {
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
export const applyTradeResult = (state_in, settings, { profit, stake }) => {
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
export const describeRecoveryBlock = reason => {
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
