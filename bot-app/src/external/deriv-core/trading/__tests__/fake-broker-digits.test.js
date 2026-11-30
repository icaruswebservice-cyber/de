/** Broker simulado: Matches se liquida por el dígito real y paga el payout real de la cotización. */
const mockAccount = { loginid: 'VRT1', balance: 1000, currency: 'USD' };
const mockSend = jest.fn();
const mockApi = { send: mockSend, onMessage: () => ({ subscribe: () => ({ unsubscribe() {} }) }), forget: jest.fn(), forgetAll: jest.fn() };

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({ api_base: { api: mockApi } }));
jest.mock('@/external/bot-skeleton/services/api/observables/connection-status-stream', () => ({
    CONNECTION_STATUS: { OPENED: 'opened' },
    connectionStatus$: { subscribe: jest.fn() },
}));
jest.mock('@/external/deriv-core/auth/mock-login', () => ({
    isMockLoginAvailable: () => true,
    getActiveMockAccount: () => mockAccount,
    applyMockBalanceDelta: (_id, delta) => { mockAccount.balance += delta; },
}));

const realSendImpl = jest.fn();
let installFakeBroker;

beforeAll(() => {
    jest.useFakeTimers();
    mockApi.send = realSendImpl;
    ({ installFakeBroker } = require('../fake-broker'));
    installFakeBroker();
});
afterAll(() => jest.useRealTimers());

const quote = (req, ratio = 7.33) => ({
    msg_type: 'proposal',
    echo_req: req,
    proposal: { id: `p-${req.amount}`, ask_price: Number(req.amount), payout: Math.round(Number(req.amount) * ratio * 100) / 100, spot: 100.1 },
});

// Ejecuta una compra + liquidación con un tick de salida concreto.
const trade = async ({ contract_type, barrier, exit, ratio = 7.33, amount = 1, quoteOk = true }) => {
    const proposal_req = { proposal: 1, amount, basis: 'stake', contract_type, currency: 'USD', duration: 1, duration_unit: 't', underlying_symbol: 'R_100', ...(barrier !== undefined ? { barrier } : {}) };
    realSendImpl.mockReset();
    realSendImpl.mockImplementation(async req => {
        if (req.proposal) return quoteOk ? quote(req, ratio) : {};
        if (req.ticks_history) return { msg_type: 'history', pip_size: 2, history: { prices: [exit], times: [1] } };
        return {};
    });
    const api = require('@/external/bot-skeleton/services/api/api-base').api_base.api;
    const before = mockAccount.balance;
    const q = await api.send(proposal_req);
    const buyPromise = api.send({ buy: q.proposal.id, price: amount });
    const buy = await buyPromise;
    await jest.advanceTimersByTimeAsync(3000);
    return { buy, delta: Math.round((mockAccount.balance - before) * 100) / 100 };
};

describe('fake-broker: dígitos', () => {
    it('Matches ganado: paga el payout real (neto 6.33 con ratio 7.33), no 0.85', async () => {
        const r = await trade({ contract_type: 'DIGITMATCH', barrier: '4', exit: 100.24 });
        expect(r.buy.buy.payout).toBe(7.33);
        expect(r.delta).toBe(6.33);
    });
    it('Matches perdido: pierde el stake completo', async () => {
        const r = await trade({ contract_type: 'DIGITMATCH', barrier: '4', exit: 100.27 });
        expect(r.delta).toBe(-1);
    });
    it('el pago sigue la cotización de cada momento (variable)', async () => {
        const r = await trade({ contract_type: 'DIGITMATCH', barrier: '4', exit: 100.24, ratio: 9.5, amount: 2 });
        expect(r.buy.buy.payout).toBe(19);
        expect(r.delta).toBe(17);
    });
    it('Even/Odd por paridad del dígito de salida, sin barrera', async () => {
        expect((await trade({ contract_type: 'DIGITEVEN', exit: 100.24, ratio: 1.95 })).delta).toBe(0.95);
        expect((await trade({ contract_type: 'DIGITODD', exit: 100.24, ratio: 1.95 })).delta).toBe(-1);
        expect((await trade({ contract_type: 'DIGITODD', exit: 100.27, ratio: 1.95 })).delta).toBe(0.95);
    });
    it('una racha de 30 operaciones con dígitos aleatorios no sigue el 51.8 %: Matches gana pocas', async () => {
        let wins = 0;
        for (let i = 0; i < 60; i++) {
            const r = await trade({ contract_type: 'DIGITMATCH', barrier: '4', exit: Number((100 + Math.random()).toFixed(2)) });
            if (r.delta > 0) wins++;
        }
        expect(wins).toBeLessThan(20); // 51.8 % daría ~31
    });
    it('sin cotización real de Deriv NO compra con un pago inventado', async () => {
        realSendImpl.mockReset();
        realSendImpl.mockResolvedValue({});
        const api = require('@/external/bot-skeleton/services/api/api-base').api_base.api;
        const before = mockAccount.balance;
        await expect(api.send({ buy: '1', price: 1, parameters: { amount: 1, basis: 'stake', contract_type: 'DIGITMATCH', currency: 'USD', duration: 1, duration_unit: 't', underlying_symbol: 'R_100', barrier: '4' } })).rejects.toMatchObject({ error: { code: 'ProposalUnavailable' } });
        expect(mockAccount.balance).toBe(before);
    });
    it('compra directa (como el bot): pide la cotización con underlying_symbol y barrera, y paga el payout real', async () => {
        realSendImpl.mockReset();
        realSendImpl.mockImplementation(async req => {
            if (req.proposal) {
                if (req.symbol) return Promise.reject({ error: { message: 'underlying_symbol required' } });
                return quote(req);
            }
            if (req.ticks_history) return { pip_size: 2, history: { prices: [100.21], times: [1] } };
            return {};
        });
        const api = require('@/external/bot-skeleton/services/api/api-base').api_base.api;
        const before = mockAccount.balance;
        const res = await api.send({ buy: '1', price: 1, parameters: { amount: 1, basis: 'stake', contract_type: 'DIGITMATCH', currency: 'USD', duration: 1, duration_unit: 't', underlying_symbol: 'R_100', barrier: '1' } });
        const sent = realSendImpl.mock.calls.map(c => c[0]).find(r => r.proposal);
        expect(sent.underlying_symbol).toBe('R_100');
        expect(sent.barrier).toBe('1');
        expect(sent.symbol).toBeUndefined();
        expect(res.buy.payout).toBe(7.33);
        await jest.advanceTimersByTimeAsync(3000);
        expect(Math.round((mockAccount.balance - before) * 100) / 100).toBe(6.33); // dígito 1 = barrera 1
    });
    it('índices (CALL): usa el pago predeterminado 88.6 % aunque la cotización diga otra cosa', async () => {
        for (const [amount, net] of [[0.35, 0.31], [1, 0.88], [5, 4.43], [10, 8.86]]) {
            realSendImpl.mockReset();
            realSendImpl.mockImplementation(async req => {
                if (req.proposal) return quote(req, 1.95);
                if (req.ticks_history) return { pip_size: 2, history: { prices: [100.2], times: [1] } };
                return {};
            });
            const api = require('@/external/bot-skeleton/services/api/api-base').api_base.api;
            const res = await api.send({ buy: '1', price: amount, parameters: { amount, basis: 'stake', contract_type: 'CALL', currency: 'USD', duration: 1, duration_unit: 't', underlying_symbol: 'R_100' } });
            expect(Math.round((res.buy.payout - amount) * 100) / 100).toBe(net);
        }
    });
});
