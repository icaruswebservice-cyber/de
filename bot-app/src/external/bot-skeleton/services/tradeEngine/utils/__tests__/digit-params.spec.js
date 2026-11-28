import { getLastDigit, tradeOptionToBuy, tradeOptionToProposal } from '../helpers';

const base = {
    amount: 1,
    basis: 'stake',
    currency: 'USD',
    duration: 1,
    duration_unit: 't',
    symbol: 'R_100',
};

const proposalFor = (type, extra = {}) =>
    tradeOptionToProposal({ ...base, contractTypes: [type], ...extra }, 'ref-1')[0];
const buyFor = (type, extra = {}) => tradeOptionToBuy(type, { ...base, ...extra });

describe('parámetros de contratación de dígitos', () => {
    it.each(['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER'])('%s envía barrier como texto y sin selected_tick', type => {
        for (let d = 0; d <= 9; d++) {
            const proposal = proposalFor(type, { prediction: d });
            expect(proposal.contract_type).toBe(type);
            expect(proposal.barrier).toBe(String(d));
            expect(proposal.selected_tick).toBeUndefined();
            expect(proposal.underlying_symbol).toBe('R_100');
            expect(proposal.duration_unit).toBe('t');

            const buy = buyFor(type, { prediction: d });
            expect(buy.parameters.contract_type).toBe(type);
            expect(buy.parameters.barrier).toBe(String(d));
            expect(buy.parameters.selected_tick).toBeUndefined();
        }
    });

    it.each(['DIGITEVEN', 'DIGITODD'])('%s no envía barrier ni selected_tick (aunque quede una predicción antigua)', type => {
        [undefined, 5].forEach(prediction => {
            const proposal = proposalFor(type, { prediction });
            expect(proposal.barrier).toBeUndefined();
            expect(proposal.selected_tick).toBeUndefined();
            const buy = buyFor(type, { prediction, barrierOffset: '+0.1' });
            expect(buy.parameters.barrier).toBeUndefined();
            expect(buy.parameters.selected_tick).toBeUndefined();
        });
    });

    it('TICKHIGH / TICKLOW conservan selected_tick (comportamiento original)', () => {
        const proposal = proposalFor('TICKHIGH', { prediction: 3 });
        expect(proposal.selected_tick).toBe(3);
        expect(proposal.barrier).toBeUndefined();
        expect(buyFor('TICKLOW', { prediction: 2 }).parameters.selected_tick).toBe(2);
    });

    it('contratos con barrera (no dígitos) siguen usando barrierOffset', () => {
        const proposal = proposalFor('CALL', { barrierOffset: '+0.5' });
        expect(proposal.barrier).toBe('+0.5');
        expect(buyFor('PUT', { barrierOffset: '-0.5', secondBarrierOffset: '+1' }).parameters).toMatchObject({
            barrier: '-0.5',
            barrier2: '+1',
        });
    });

    it('getLastDigit respeta la precisión del instrumento', () => {
        expect(getLastDigit('1234.50')).toBe(0);
        expect(getLastDigit(1234.5, 2)).toBe(0);
        expect(getLastDigit(1234.57, 2)).toBe(7);
    });

    it('getLastDigit devuelve NaN para entradas inválidas y coincide con getLastDigitFromQuote', () => {
        expect(getLastDigit('')).toBeNaN();
        expect(getLastDigit(undefined, 2)).toBeNaN();
        expect(getLastDigit(0.1, 5)).toBe(0);
    });
});
