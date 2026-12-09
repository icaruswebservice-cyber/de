import Recovery from '../Recovery';
import { api_base } from '../../../api/api-base';
import { saveRecoverySettings, saveRecoveryState, loadRecoveryState, createRecoveryState } from '../../../../utils/recovery-strategy';

jest.mock('@deriv-com/translations', () => ({
    localize: (t, params = {}) => String(t).replace(/\{\{(\w+)\}\}/g, (_, k) => params[k]),
}));
jest.mock('@/components/shared', () => ({
    getDecimalPlaces: () => 2,
    findValueByKeyRecursively: jest.fn(),
    formatTime: jest.fn(),
    getRoundedNumber: n => n,
    isEmptyObject: o => !o || Object.keys(o).length === 0,
}));
jest.mock('../../../api/api-base', () => ({ api_base: { api: { send: jest.fn() } } }));
jest.mock('../../utils/broadcast', () => ({ notify: jest.fn() }));
jest.mock('../../utils/helpers', () => ({
    doUntilDone: fn => fn(),
    tradeOptionToProposal: (opt, ref) =>
        opt.contractTypes.map(type => ({
            amount: opt.amount,
            basis: opt.basis,
            contract_type: type,
            currency: opt.currency,
            proposal: 1,
            passthrough: { contract_type: type, purchase_reference: ref },
            ...(type === 'DIGITMATCH' ? { barrier: String(opt.prediction) } : {}),
        })),
}));

const Engine = Recovery(class {});
const make = (amount = 1, balance = 1000, extra = {}) => {
    const e = new Engine();
    e.tradeOptions = { amount, basis: 'stake', currency: 'USD', symbol: 'R_100', prediction: 4, ...extra };
    e.options = {};
    e.accountInfo = { loginid: 'CR123' };
    e.getBalance = () => balance;
    return e;
};
const quoteFor = (ratio, step = 0.01) => ({ proposal: { id: 'p', ask_price: 0, payout: 0 }, ratio, step });
const mockQuotes = ratio =>
    api_base.api.send.mockImplementation(async req => {
        const ask = Number(req.amount);
        return { proposal: { id: `id-${ask}`, ask_price: ask, payout: Math.round(ask * ratio * 100) / 100 } };
    });
const settings = (o = {}) => saveRecoverySettings({ enabled: true, loss_target: 7, profit_mode: 'percent', profit_percent: 10, profit_basis: 'base_stake', max_stake: 0, max_accumulated_loss: 0, max_consecutive_losses: 0, ...o });
const stateWithLosses = (n, stake = 1) =>
    saveRecoveryState('CR123', { ...createRecoveryState(), mode: n >= 7 ? 'recovering' : 'waiting', consecutive_losses: n, accumulated_loss: n * stake, cycle_pnl: -n * stake, cycle_invested: n * stake, cycle_trades: n, base_stake: stake });

beforeEach(() => {
    localStorage.clear();
    api_base.api.send.mockReset();
});

describe('Recovery mixin', () => {
    it('solo gestiona Matches/Even/Odd y solo con ajustes activos y base stake', () => {
        const e = make();
        expect(e.isRecoveryActive('DIGITEVEN')).toBe(false); // desactivado
        settings();
        for (const t of ['DIGITEVEN', 'DIGITODD']) expect(e.isRecoveryActive(t)).toBe(true);
        for (const t of ['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER', 'CALL']) expect(e.isRecoveryActive(t)).toBe(false);
        expect(make(1, 100, { basis: 'payout' }).isRecoveryActive('DIGITEVEN')).toBe(false);
    });

    it('con pocas pérdidas compra con el stake base (sin cotizar)', async () => {
        settings();
        stateWithLosses(3);
        const e = make();
        expect(await e.prepareRecoveryPurchase('DIGITEVEN')).toBeNull();
        expect(api_base.api.send).not.toHaveBeenCalled();
        expect(e.recovery_pending).toMatchObject({ stake: 1, mode: 'base' });
    });

    it('tras N pérdidas calcula el stake con el pago real y compra ESA propuesta', async () => {
        settings();
        stateWithLosses(7);
        mockQuotes(7.33);
        const e = make();
        const plan = await e.prepareRecoveryPurchase('DIGITEVEN');
        expect(plan.askPrice).toBe(1.13);
        expect(plan.id).toBe(`id-${plan.askPrice}`);
        expect(plan.plan.net_if_win - 0).toBeGreaterThanOrEqual(7.1 - 0.01);
        // la solicitud lleva barrera como texto solo para Matches
        const req = api_base.api.send.mock.calls[0][0];
        expect(req.contract_type).toBe('DIGITEVEN');
        expect(req.barrier).toBeUndefined();
        expect(req.passthrough.recovery_quote).toBe(true);
    });

    it('cotizaciones variables: usa el ratio de cada cotización', async () => {
        settings();
        stateWithLosses(7);
        const e1 = make();
        mockQuotes(9.5);
        const p1 = await e1.prepareRecoveryPurchase('DIGITEVEN');
        const e2 = make();
        mockQuotes(5);
        const p2 = await e2.prepareRecoveryPurchase('DIGITEVEN');
        expect(p2.askPrice).toBeGreaterThan(p1.askPrice);
    });

    it('Even/Odd: la cotización de recuperación nunca lleva barrera', async () => {
        settings();
        stateWithLosses(7);
        mockQuotes(1.95);
        for (const t of ['DIGITEVEN', 'DIGITODD']) {
            api_base.api.send.mockClear();
            await make(1, 1000, { prediction: undefined }).prepareRecoveryPurchase(t);
            const req = api_base.api.send.mock.calls[0][0];
            expect(req.contract_type).toBe(t);
            expect(req.barrier).toBeUndefined();
        }
    });

    it('límite de stake máximo: detiene el bot con CustomLimitsReached y no compra', async () => {
        settings({ max_stake: 2 });
        stateWithLosses(7);
        mockQuotes(1.95); // stake necesario enorme
        await expect(make().prepareRecoveryPurchase('DIGITEVEN')).rejects.toMatchObject({ code: 'CustomLimitsReached' });
    });

    it('límite de pérdida acumulada / racha', async () => {
        settings({ max_accumulated_loss: 7 });
        stateWithLosses(7);
        mockQuotes(8);
        await expect(make().prepareRecoveryPurchase('DIGITEVEN')).rejects.toMatchObject({ code: 'CustomLimitsReached', recovery_reason: { code: 'max_accumulated_loss' } });
        settings({ max_consecutive_losses: 7 });
        await expect(make().prepareRecoveryPurchase('DIGITEVEN')).rejects.toMatchObject({ recovery_reason: { code: 'max_consecutive_losses' } });
    });

    it('saldo insuficiente de la cuenta conectada detiene el bot', async () => {
        settings();
        stateWithLosses(7);
        mockQuotes(8);
        await expect(make(1, 0.5).prepareRecoveryPurchase('DIGITEVEN')).rejects.toMatchObject({ recovery_reason: { code: 'insufficient_balance' } });
        await expect(make(1, 0).prepareRecoveryPurchase('DIGITEVEN')).rejects.toMatchObject({ recovery_reason: { code: 'balance_unavailable' } });
        await expect(make(1, 1.0).prepareRecoveryPurchase('DIGITEVEN')).rejects.toMatchObject({ recovery_reason: { code: 'insufficient_balance' } });
        const nan = make();
        nan.getBalance = () => undefined;
        await expect(nan.prepareRecoveryPurchase('DIGITEVEN')).rejects.toMatchObject({ recovery_reason: { code: 'balance_unavailable' } });
    });

    it('sin cotización válida o con payout inalcanzable no opera', async () => {
        settings();
        stateWithLosses(7);
        api_base.api.send.mockResolvedValue({});
        await expect(make().prepareRecoveryPurchase('DIGITEVEN')).rejects.toMatchObject({ recovery_reason: { code: 'no_quote' } });
        api_base.api.send.mockImplementation(async req => ({ proposal: { id: 'x', ask_price: Number(req.amount), payout: Number(req.amount) } }));
        await expect(make().prepareRecoveryPurchase('DIGITEVEN')).rejects.toMatchObject({ recovery_reason: { code: 'payout_too_low' } });
    });

    it('un error de conexión al cotizar se propaga (no se compra a ciegas)', async () => {
        settings();
        stateWithLosses(7);
        api_base.api.send.mockRejectedValue(new Error('ConnectionLost'));
        await expect(make().prepareRecoveryPurchase('DIGITEVEN')).rejects.toThrow('ConnectionLost');
        expect(make().recovery_pending).toBeUndefined();
    });

    it('registra resultados: pérdidas acumulan y victoria que cumple objetivo reinicia (persistido)', () => {
        settings({ loss_target: 2 });
        const e = make();
        e.recovery_pending = { contract_type: 'DIGITEVEN', stake: 1, mode: 'base', account_id: 'CR123' };
        e.recordRecoveryResult({ contract_type: 'DIGITEVEN', buy_price: 1, sell_price: 0 });
        e.recovery_pending = { contract_type: 'DIGITEVEN', stake: 1, mode: 'base', account_id: 'CR123' };
        e.recordRecoveryResult({ contract_type: 'DIGITEVEN', buy_price: 1, sell_price: 0 });
        expect(loadRecoveryState('CR123')).toMatchObject({ consecutive_losses: 2, accumulated_loss: 2, mode: 'recovering' });
        e.recovery_pending = { contract_type: 'DIGITEVEN', stake: 1.3, mode: 'recover', account_id: 'CR123' };
        const ev = e.recordRecoveryResult({ contract_type: 'DIGITEVEN', buy_price: 1.3, sell_price: 12 });
        expect(ev.type).toBe('win_cycle_complete');
        expect(loadRecoveryState('CR123')).toMatchObject({ consecutive_losses: 0, accumulated_loss: 0, mode: 'waiting', cycles_completed: 1 });
    });

    it('ignora resultados de contratos no comprados bajo la estrategia', () => {
        settings();
        const e = make();
        expect(e.recordRecoveryResult({ contract_type: 'DIGITEVEN', buy_price: 1, sell_price: 0 })).toBeNull();
        e.recovery_pending = { contract_type: 'DIGITEVEN', stake: 1, mode: 'base', account_id: 'CR123' };
        expect(e.recordRecoveryResult({ contract_type: 'DIGITODD', buy_price: 1, sell_price: 0 })).toBeNull();
        expect(loadRecoveryState('CR123').consecutive_losses).toBe(0);
    });

    it('resetRecoveryState (clearStatistics) limpia solo la cuenta actual', () => {
        stateWithLosses(4);
        saveRecoveryState('OTHER', { ...createRecoveryState(), consecutive_losses: 2 });
        make().resetRecoveryState();
        expect(loadRecoveryState('CR123').consecutive_losses).toBe(0);
        expect(loadRecoveryState('OTHER').consecutive_losses).toBe(2);
    });

});

describe('Matches: stake fijo', () => {
    it('aunque la recuperación esté activa y haya 20 pérdidas, Matches no se gestiona y avisa en el Journal', async () => {
        const { notify } = require('../../utils/broadcast');
        settings();
        stateWithLosses(20);
        const e = make();
        expect(e.isRecoveryActive('DIGITMATCH')).toBe(false);
        e.isRecoveryActive('DIGITMATCH');
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith('info', expect.stringContaining('Matches always trades the fixed stake'));
        expect(api_base.api.send).not.toHaveBeenCalled();
    });
});
