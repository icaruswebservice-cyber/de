/**
 * Integración Purchase + recuperación + dígito de paridad: qué contrato se compra realmente y que el
 * camino estándar no cambia cuando la estrategia está desactivada.
 */
import { api_base } from '../../../api/api-base';
import { saveRecoverySettings, saveRecoveryState, createRecoveryState } from '../../../../utils/recovery-strategy';
import { notify } from '../../utils/broadcast';
import { tradeOptionToBuy } from '../../utils/helpers';
import Purchase from '../Purchase';
import Recovery from '../Recovery';
import { BEFORE_PURCHASE } from '../state/constants';

jest.mock('@deriv-com/translations', () => ({
    localize: (t, params = {}) => String(t).replace(/\{\{(\w+)\}\}/g, (_, k) => params[k]),
}));
jest.mock('@/components/shared', () => ({ getDecimalPlaces: () => 2, isEmptyObject: o => !o || !Object.keys(o).length }));
jest.mock('../../../api/api-base', () => ({
    api_base: { api: { send: jest.fn() }, connection_generation: 0, checkConnectionAlive: jest.fn(), forceReconnect: jest.fn() },
}));
jest.mock('../../utils/broadcast', () => ({ contractStatus: jest.fn(), info: jest.fn(), log: jest.fn(), error: jest.fn(), notify: jest.fn() }));
jest.mock('../../utils/helpers', () => ({
    doUntilDone: jest.fn(action => action()),
    recoverFromError: jest.fn(),
    getUUID: () => 'uuid',
    tradeOptionToBuy: jest.fn((type, o) => ({ buy: '1', price: o.amount, parameters: { contract_type: type } })),
    tradeOptionToProposal: (o, ref) => o.contractTypes.map(type => ({ amount: o.amount, contract_type: type, proposal: 1, passthrough: { contract_type: type, purchase_reference: ref } })),
}));

class Base {
    constructor() {
        this.store = { getState: () => ({ scope: BEFORE_PURCHASE }), dispatch: jest.fn(), subscribe: jest.fn(() => jest.fn()) };
        this.options = { timeMachineEnabled: false };
        this.is_proposal_subscription_required = false;
        this.tradeOptions = { amount: 1, basis: 'stake', currency: 'USD', symbol: 'R_100' };
        this.accountInfo = { loginid: 'CR9' };
        this.getBalance = () => 500;
        this.selectProposal = jest.fn(type => ({ id: `sel-${type}`, askPrice: 1 }));
    }
    renewProposalsOnPurchase() {}
    clearProposals() {}
    updateAndReturnTotalRuns() {
        return 1;
    }
}
const Engine = Purchase(Recovery(Base));
const make = o => Object.assign(new Engine(), { tradeOptions: { amount: 1, basis: 'stake', currency: 'USD', symbol: 'R_100', ...o } });
const buyOk = { buy: { transaction_id: 't', contract_id: 'c', buy_price: 1 } };

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    api_base.connection_generation = 0;
    api_base.api.send.mockResolvedValue(buyOk);
});

describe('dígito de paridad → contrato real', () => {
    it.each([[0, 'DIGITEVEN'], [2, 'DIGITEVEN'], [4, 'DIGITEVEN'], [6, 'DIGITEVEN'], [8, 'DIGITEVEN'], [1, 'DIGITODD'], [3, 'DIGITODD'], [5, 'DIGITODD'], [7, 'DIGITODD'], [9, 'DIGITODD']])('dígito %s compra %s (sin barrera)', async (digit, expected) => {
        const e = make({ parity_digit: digit });
        await e.purchase(expected === 'DIGITEVEN' ? 'DIGITODD' : 'DIGITEVEN'); // bloque "equivocado" → se corrige por paridad
        expect(tradeOptionToBuy).toHaveBeenCalledWith(expected, expect.anything());
        const buy = api_base.api.send.mock.calls[0][0];
        expect(buy.parameters.contract_type).toBe(expected);
        expect(buy.parameters.barrier).toBeUndefined();
        expect(buy.barrier).toBeUndefined();
        expect(notify).toHaveBeenCalledWith('info', expect.stringContaining(String(digit)));
    });
    it('sin dígito elegido, Even/Odd se compran tal cual', async () => {
        const e = make({});
        await e.purchase('DIGITODD');
        expect(tradeOptionToBuy).toHaveBeenCalledWith('DIGITODD', expect.anything());
    });
    it('Matches nunca se reasigna aunque haya parity_digit', async () => {
        const e = make({ parity_digit: 3, prediction: 4 });
        await e.purchase('DIGITMATCH');
        expect(tradeOptionToBuy).toHaveBeenCalledWith('DIGITMATCH', expect.anything());
    });
});

describe('Purchase con recuperación', () => {
    const cfg = o => saveRecoverySettings({ enabled: true, loss_target: 7, profit_percent: 10, max_stake: 0, max_accumulated_loss: 0, max_consecutive_losses: 0, ...o });
    const losses = n => saveRecoveryState('CR9', { ...createRecoveryState(), mode: n >= 7 ? 'recovering' : 'waiting', consecutive_losses: n, accumulated_loss: n, cycle_pnl: -n, cycle_invested: n, cycle_trades: n, base_stake: 1 });

    it('desactivada: flujo estándar sin cotizaciones extra', async () => {
        const e = make({});
        await e.purchase('DIGITEVEN');
        expect(api_base.api.send).toHaveBeenCalledTimes(1);
        expect(tradeOptionToBuy).toHaveBeenCalledWith('DIGITEVEN', expect.anything());
    });

    it('activa con pocas pérdidas: compra la propuesta normal y registra el pendiente', async () => {
        cfg();
        losses(2);
        const e = make({ prediction: 4 });
        await e.purchase('DIGITEVEN');
        expect(api_base.api.send).toHaveBeenCalledTimes(1);
        expect(e.recovery_pending).toMatchObject({ mode: 'base', stake: 1 });
    });

    it('tras 7 pérdidas compra la propuesta de recuperación con el precio calculado', async () => {
        cfg();
        losses(7);
        api_base.api.send.mockImplementation(async req => {
            if (req.proposal) return { proposal: { id: `q-${req.amount}`, ask_price: Number(req.amount), payout: Math.round(Number(req.amount) * 7.33 * 100) / 100 } };
            return buyOk;
        });
        const e = make({ prediction: 4 });
        await e.purchase('DIGITEVEN');
        const buy = api_base.api.send.mock.calls.map(c => c[0]).find(r => r.buy);
        expect(buy).toEqual({ buy: 'q-1.13', price: 1.13 });
        expect(tradeOptionToBuy).not.toHaveBeenCalled();
        expect(notify).toHaveBeenCalledWith('info', expect.stringContaining('Recovery: accumulated loss 7.00'));
    });

    it('un límite alcanzado rechaza la compra con CustomLimitsReached y no envía buy', async () => {
        cfg({ max_stake: 1.05 });
        losses(7);
        api_base.api.send.mockImplementation(async req => ({ proposal: { id: 'q', ask_price: Number(req.amount), payout: Math.round(Number(req.amount) * 7.33 * 100) / 100 } }));
        const e = make({ prediction: 4 });
        await expect(e.purchase('DIGITEVEN')).rejects.toMatchObject({ code: 'CustomLimitsReached' });
        expect(api_base.api.send.mock.calls.some(c => c[0].buy)).toBe(false);
    });

    it('Matches NUNCA pasa por la estrategia: siempre el stake elegido aunque haya 7 pérdidas', async () => {
        cfg();
        losses(7);
        const e = make({ prediction: 4, amount: 1 });
        await e.purchase('DIGITMATCH');
        expect(api_base.api.send).toHaveBeenCalledTimes(1); // solo la compra, sin cotizaciones de recuperación
        expect(tradeOptionToBuy).toHaveBeenCalledWith('DIGITMATCH', expect.objectContaining({ amount: 1 }));
        expect(api_base.api.send.mock.calls[0][0].price).toBe(1);
        expect(e.recovery_pending).toBeUndefined();
    });

    it('Differs/Over/Under no pasan por la estrategia', async () => {
        cfg();
        losses(7);
        const e = make({ prediction: 4 });
        await e.purchase('DIGITDIFF');
        expect(api_base.api.send).toHaveBeenCalledTimes(1);
    });
});
