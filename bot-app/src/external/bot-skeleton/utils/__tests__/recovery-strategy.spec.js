import {
    DEFAULT_RECOVERY_SETTINGS,
    RECOVERY_SETTINGS_KEY,
    applyTradeResult,
    checkRecoveryLimits,
    computeRecoveryStake,
    computeTargetProfit,
    createRecoveryState,
    describeRecoveryBlock,
    evaluateRecoveryTrade,
    getNetProfitIfWin,
    getNextTradeMode,
    getPayoutRatio,
    getRecoverySettingsWarnings,
    loadRecoverySettings,
    loadRecoveryState,
    normalizeRecoverySettings,
    resetRecoveryState,
    saveRecoverySettings,
    saveRecoveryState,
} from '../recovery-strategy';
import { getParityContractForDigit, resolveParityContractType } from '../digit-contracts';

const S = (o = {}) => normalizeRecoverySettings({ enabled: true, ...o });
const lose = (state, settings, stake = 1) => applyTradeResult(state, settings, { profit: -stake, stake }).state;

beforeEach(() => localStorage.clear());

describe('economía real (payout vs ganancia neta)', () => {
    it('ratio, neto y equilibrio salen de la cotización, no de una tabla fija', () => {
        expect(getPayoutRatio(1, 9.5)).toBe(9.5);
        expect(getNetProfitIfWin(1, 9.5)).toBe(8.5);
        expect(getPayoutRatio(0, 5)).toBeNull();
        expect(getPayoutRatio(1, NaN)).toBeNull();
    });
    it('stake de recuperación con ratio 7.33 (solo ilustrativo): 7 pérdidas de 1 + objetivo 0.10', () => {
        const r = computeRecoveryStake({ cycle_pnl: -7, target_profit: 0.1, payout_ratio: 7.33 });
        expect(r.ok).toBe(true);
        expect(r.stake).toBe(1.13);
        expect(r.net_if_win).toBeCloseTo(7.15, 2);
        expect(r.expected_final_pnl).toBeGreaterThanOrEqual(0.1);
    });
    it('no es un multiplicador fijo: con otro ratio el stake cambia', () => {
        const a = computeRecoveryStake({ cycle_pnl: -7, target_profit: 0.1, payout_ratio: 7.33 }).stake;
        const b = computeRecoveryStake({ cycle_pnl: -7, target_profit: 0.1, payout_ratio: 9.5 }).stake;
        const c = computeRecoveryStake({ cycle_pnl: -7, target_profit: 0.1, payout_ratio: 2 }).stake;
        expect(new Set([a, b, c]).size).toBe(3);
        expect(b).toBeLessThan(a);
        expect(c).toBeGreaterThan(a);
    });
    it('ratio <= 1 no puede alcanzar ningún objetivo', () => {
        expect(computeRecoveryStake({ cycle_pnl: -7, target_profit: 0.1, payout_ratio: 1 }).ok).toBe(false);
        expect(computeRecoveryStake({ cycle_pnl: -7, target_profit: 0.1, payout_ratio: 0.9 }).ok).toBe(false);
        expect(computeRecoveryStake({ cycle_pnl: -7, target_profit: 0.1 }).ok).toBe(false);
    });
    it('el stake redondeado hacia arriba siempre cubre el objetivo', () => {
        for (const ratio of [1.05, 1.9, 2.3, 7.33, 9.5, 11.1]) {
            for (const loss of [1, 3.37, 7, 15.5]) {
                const r = computeRecoveryStake({ cycle_pnl: -loss, target_profit: 0.5, payout_ratio: ratio });
                expect(r.stake * (ratio - 1) - loss).toBeGreaterThanOrEqual(0.5 - 0.01);
            }
        }
    });
});

describe('objetivo de ganancia (porcentaje o importe)', () => {
    it('porcentaje sobre stake base', () => {
        expect(computeTargetProfit(S({ profit_mode: 'percent', profit_percent: 10, profit_basis: 'base_stake' }), { base_stake: 2, accumulated_loss: 14 })).toBe(0.2);
    });
    it('porcentaje sobre pérdidas acumuladas', () => {
        expect(computeTargetProfit(S({ profit_mode: 'percent', profit_percent: 10, profit_basis: 'cycle_loss' }), { base_stake: 1, accumulated_loss: 7 })).toBe(0.7);
    });
    it('importe fijo', () => {
        expect(computeTargetProfit(S({ profit_mode: 'amount', profit_amount: 1.5 }), { base_stake: 1, accumulated_loss: 7 })).toBe(1.5);
    });
});

describe('ajustes', () => {
    it('normaliza y limita; presets 5/6/7/8 y personalizado', () => {
        for (const n of [5, 6, 7, 8, 3, 12]) expect(S({ loss_target: n }).loss_target).toBe(n);
        expect(S({ loss_target: 0 }).loss_target).toBe(1);
        expect(S({ loss_target: 999 }).loss_target).toBe(50);
        expect(S({ loss_target: 'abc' }).loss_target).toBe(DEFAULT_RECOVERY_SETTINGS.loss_target);
        expect(S({ profit_percent: '12,5' }).profit_percent).toBe(12.5);
        expect(normalizeRecoverySettings(null).enabled).toBe(false);
    });
    it('persisten en localStorage', () => {
        saveRecoverySettings({ enabled: true, loss_target: 8, profit_percent: 20 });
        expect(JSON.parse(localStorage.getItem(RECOVERY_SETTINGS_KEY)).loss_target).toBe(8);
        const loaded = loadRecoverySettings();
        expect(loaded).toMatchObject({ enabled: true, loss_target: 8, profit_percent: 20 });
    });
    it('JSON corrupto cae a valores por defecto', () => {
        localStorage.setItem(RECOVERY_SETTINGS_KEY, '{no json');
        expect(loadRecoverySettings().enabled).toBe(false);
    });
    it('avisa de configuraciones incoherentes', () => {
        expect(getRecoverySettingsWarnings(S({ loss_target: 7, max_consecutive_losses: 5 }))).toContain('max_consecutive_below_target');
        expect(getRecoverySettingsWarnings(S({ max_stake: 0, max_accumulated_loss: 0, max_consecutive_losses: 0, max_investment: 0 }))).toContain('no_limits');
    });
});

describe('ciclo: pérdidas consecutivas, acumulación y reinicio', () => {
    it('acumula pérdidas y pasa a recuperación tras N consecutivas (5/6/7/8)', () => {
        for (const n of [5, 6, 7, 8]) {
            const s = S({ loss_target: n });
            let st = createRecoveryState();
            for (let i = 1; i < n; i++) {
                st = lose(st, s);
                expect(getNextTradeMode(s, st)).toBe('base');
            }
            st = lose(st, s);
            expect(st.consecutive_losses).toBe(n);
            expect(st.accumulated_loss).toBe(n);
            expect(st.cycle_pnl).toBe(-n);
            expect(getNextTradeMode(s, st)).toBe('recover');
        }
    });
    it('una victoria antes de N reinicia la racha pero conserva la deuda del ciclo', () => {
        const s = S({ loss_target: 7, profit_mode: 'amount', profit_amount: 0.1 });
        let st = createRecoveryState();
        for (let i = 0; i < 3; i++) st = lose(st, s);
        const r = applyTradeResult(st, s, { profit: 8, stake: 1 });
        expect(r.event.type).toBe('win_cycle_complete'); // 8 - 3 >= 0.1
        expect(r.state.accumulated_loss).toBe(0);
        expect(r.state.cycles_completed).toBe(1);
    });
    it('ganar sin alcanzar el objetivo NO reinicia el ciclo', () => {
        const s = S({ loss_target: 7, profit_mode: 'amount', profit_amount: 1 });
        let st = createRecoveryState();
        for (let i = 0; i < 7; i++) st = lose(st, s);
        const r = applyTradeResult(st, s, { profit: 3, stake: 0.5 });
        expect(r.event.type).toBe('win_partial');
        expect(r.state.cycle_pnl).toBe(-4);
        expect(r.state.accumulated_loss).toBe(7);
        expect(r.state.consecutive_losses).toBe(0);
        expect(r.state.mode).toBe('recovering');
    });
    it('escenario completo: 7 pérdidas, stake calculado, victoria cumple objetivo y reinicia', () => {
        const s = S({ loss_target: 7, profit_mode: 'percent', profit_percent: 10, profit_basis: 'base_stake' });
        let st = createRecoveryState();
        for (let i = 0; i < 7; i++) st = lose(st, s);
        const ev = evaluateRecoveryTrade({ settings: s, state: st, base_stake: 1, quote: { ask_price: 1.13, payout: 8.28 }, balance: 100 });
        expect(ev.ok).toBe(true);
        expect(ev.mode).toBe('recover');
        const net = getNetProfitIfWin(1.13, 8.28);
        const end = applyTradeResult(st, s, { profit: net, stake: 1.13 });
        expect(end.event.type).toBe('win_cycle_complete');
        expect(end.state.accumulated_loss).toBe(0);
        expect(end.state.mode).toBe('waiting');
        expect(getNextTradeMode(s, end.state)).toBe('base');
    });
    it('perder en recuperación sigue acumulando y recalcula con la deuda mayor', () => {
        const s = S({ loss_target: 5 });
        let st = createRecoveryState();
        for (let i = 0; i < 5; i++) st = lose(st, s);
        const a = evaluateRecoveryTrade({ settings: s, state: st, base_stake: 1, quote: { ask_price: 1, payout: 9.5 }, balance: 1000 });
        st = lose(st, s, a.stake);
        const b = evaluateRecoveryTrade({ settings: s, state: st, base_stake: 1, quote: { ask_price: 1, payout: 9.5 }, balance: 1000 });
        expect(st.accumulated_loss).toBeCloseTo(5 + a.stake, 2);
        expect(b.stake).toBeGreaterThan(a.stake);
    });
    it('el estado persiste por cuenta y se puede reiniciar', () => {
        const s = S();
        saveRecoveryState('CR1', lose(createRecoveryState(), s));
        saveRecoveryState('CR2', lose(lose(createRecoveryState(), s), s));
        expect(loadRecoveryState('CR1').consecutive_losses).toBe(1);
        expect(loadRecoveryState('CR2').consecutive_losses).toBe(2);
        resetRecoveryState('CR1');
        expect(loadRecoveryState('CR1').consecutive_losses).toBe(0);
        expect(loadRecoveryState('CR2').consecutive_losses).toBe(2);
        resetRecoveryState();
        expect(loadRecoveryState('CR2').consecutive_losses).toBe(0);
    });
});

describe('límites', () => {
    const state = { ...createRecoveryState(), accumulated_loss: 50, cycle_invested: 50, consecutive_losses: 7, cycle_pnl: -50 };
    it('stake máximo', () => {
        expect(checkRecoveryLimits({ settings: S({ max_stake: 5 }), state, stake: 6, balance: 100 }).code).toBe('max_stake');
        expect(checkRecoveryLimits({ settings: S({ max_stake: 5 }), state, stake: 5, balance: 100 })).toBeNull();
    });
    it('pérdida acumulada máxima (alcanzada y proyectada)', () => {
        expect(checkRecoveryLimits({ settings: S({ max_accumulated_loss: 50 }), state, stake: 1, balance: 100 }).code).toBe('max_accumulated_loss');
        expect(checkRecoveryLimits({ settings: S({ max_accumulated_loss: 55 }), state, stake: 6, balance: 100 }).code).toBe('max_accumulated_loss_projected');
    });
    it('pérdidas consecutivas máximas', () => {
        expect(checkRecoveryLimits({ settings: S({ max_consecutive_losses: 7 }), state, stake: 1, balance: 100 }).code).toBe('max_consecutive_losses');
    });
    it('inversión máxima del ciclo', () => {
        expect(checkRecoveryLimits({ settings: S({ max_investment: 55, max_accumulated_loss: 0, max_consecutive_losses: 0 }), state, stake: 6, balance: 100 }).code).toBe('max_investment');
    });
    it('saldo insuficiente o no disponible', () => {
        const open = { max_stake: 0, max_accumulated_loss: 0, max_consecutive_losses: 0 };
        expect(checkRecoveryLimits({ settings: S(open), state, stake: 20, balance: 10 }).code).toBe('insufficient_balance');
        expect(checkRecoveryLimits({ settings: S(open), state, stake: 1, balance: NaN }).code).toBe('balance_unavailable');
        expect(checkRecoveryLimits({ settings: S(open), state, stake: 1, balance: 0 }).code).toBe('balance_unavailable');
    });
    it('rechaza cotizaciones que no pueden alcanzar el objetivo o con payout bajo', () => {
        const st = { ...state, accumulated_loss: 7, cycle_pnl: -7, cycle_invested: 7, consecutive_losses: 7 };
        const s = S({ max_accumulated_loss: 0, max_consecutive_losses: 0 });
        const bad = evaluateRecoveryTrade({ settings: s, state: st, base_stake: 1, quote: { ask_price: 1, payout: 1 }, balance: 100 });
        expect(bad.ok).toBe(false);
        expect(bad.reason.code).toBe('payout_too_low');
        const low = evaluateRecoveryTrade({ settings: S({ min_payout_ratio: 5, max_accumulated_loss: 0, max_consecutive_losses: 0 }), state: st, base_stake: 1, quote: { ask_price: 1, payout: 3 }, balance: 100 });
        expect(low.reason.code).toBe('payout_too_low');
        const none = evaluateRecoveryTrade({ settings: s, state: st, base_stake: 1, quote: null, balance: 100 });
        expect(none.reason.code).toBe('no_quote');
    });
    it('el stake de recuperación que supera un límite no se ejecuta', () => {
        const st = { ...state, accumulated_loss: 7, cycle_pnl: -7, cycle_invested: 7, consecutive_losses: 7 };
        const ev = evaluateRecoveryTrade({ settings: S({ max_stake: 1.05, max_accumulated_loss: 0, max_consecutive_losses: 0 }), state: st, base_stake: 1, quote: { ask_price: 1, payout: 7.33 }, balance: 100 });
        expect(ev.ok).toBe(false);
        expect(ev.reason.code).toBe('max_stake');
        expect(describeRecoveryBlock(ev.reason)).toMatch(/exceeds the maximum stake/);
    });
    it('todos los motivos tienen un texto', () => {
        for (const code of ['max_consecutive_losses', 'max_accumulated_loss', 'max_accumulated_loss_projected', 'max_stake', 'max_investment', 'insufficient_balance', 'balance_unavailable', 'payout_too_low', 'payout_not_profitable', 'no_quote', 'target_not_reachable']) {
            expect(describeRecoveryBlock({ code, params: { ratio: 1, min: 2 } }).length).toBeGreaterThan(10);
        }
    });
});

describe('Even/Odd por paridad del dígito (sin barrera)', () => {
    it('0,2,4,6,8 → Even', () => {
        for (const d of [0, 2, 4, 6, 8]) {
            expect(getParityContractForDigit(d)).toBe('DIGITEVEN');
            expect(resolveParityContractType('DIGITODD', d)).toBe('DIGITEVEN');
            expect(resolveParityContractType('DIGITEVEN', String(d))).toBe('DIGITEVEN');
        }
    });
    it('1,3,5,7,9 → Odd', () => {
        for (const d of [1, 3, 5, 7, 9]) {
            expect(getParityContractForDigit(d)).toBe('DIGITODD');
            expect(resolveParityContractType('DIGITEVEN', d)).toBe('DIGITODD');
        }
    });
    it('valores inválidos no se interpretan y Matches/Over/Under/Differs nunca se reasignan', () => {
        for (const bad of [10, -2, 2.5, 'x', null]) expect(getParityContractForDigit(bad)).toBeNull();
        for (const t of ['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER']) expect(resolveParityContractType(t, 3)).toBe(t);
        expect(resolveParityContractType('DIGITEVEN', undefined)).toBe('DIGITEVEN');
    });
});
