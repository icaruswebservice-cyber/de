import Total from '../Total';

jest.mock('../../utils/broadcast', () => ({ info: jest.fn(), log: jest.fn() }));

const makeEngine = (contractTypes, tradeOptions) => {
    const Engine = Total(class {});
    const engine = new Engine();
    engine.options = { contractTypes };
    engine.tradeOptions = tradeOptions;
    return engine;
};
const opts = prediction => ({ prediction, limit_order: {} });

describe('Total: validación de predicción de dígitos', () => {
    it('Matches/Differs: acepta 0-9', () => {
        const engine = makeEngine(['DIGITMATCH', 'DIGITDIFF']);
        for (let d = 0; d <= 9; d++) expect(() => engine.validateTradeOptions(opts(d))).not.toThrow();
    });

    it('rechaza vacío (-1), decimales y fuera de rango antes de pedir cotizaciones', () => {
        const engine = makeEngine(['DIGITMATCH', 'DIGITDIFF']);
        expect(() => engine.validateTradeOptions(opts(-1))).toThrow(/required/i);
        expect(() => engine.validateTradeOptions(opts(undefined))).toThrow(/required/i);
        expect(() => engine.validateTradeOptions(opts(5.5))).toThrow(/whole digit/i);
        expect(() => engine.validateTradeOptions(opts(10))).toThrow(/not valid/i);
    });

    it('Over/Under: al iniciar basta con que sea válido para uno (Over 0, Under 9)', () => {
        const engine = makeEngine(['DIGITOVER', 'DIGITUNDER']);
        for (let d = 0; d <= 9; d++) expect(() => engine.validateTradeOptions(opts(d))).not.toThrow();
        expect(() => engine.validateTradeOptions(opts(10))).toThrow();
    });

    it('Over/Under: la compra es estricta por tipo (Over 0-8, Under 1-9)', () => {
        expect(makeEngine([], opts(9)).validateDigitPurchase('DIGITOVER')).toBeInstanceOf(Error);
        expect(makeEngine([], opts(8)).validateDigitPurchase('DIGITOVER')).toBeNull();
        expect(makeEngine([], opts(0)).validateDigitPurchase('DIGITOVER')).toBeNull();
        expect(makeEngine([], opts(0)).validateDigitPurchase('DIGITUNDER')).toBeInstanceOf(Error);
        expect(makeEngine([], opts(9)).validateDigitPurchase('DIGITUNDER')).toBeNull();
        expect(makeEngine([], opts(1)).validateDigitPurchase('DIGITUNDER')).toBeNull();
        expect(makeEngine([], opts(-1)).validateDigitPurchase('DIGITMATCH').code).toBe('OptionError');
    });

    it('Even/Odd y contratos de otro tipo no requieren predicción', () => {
        const engine = makeEngine(['DIGITEVEN', 'DIGITODD'], opts(undefined));
        expect(() => engine.validateTradeOptions(opts(undefined))).not.toThrow();
        expect(engine.validateDigitPurchase('DIGITEVEN')).toBeNull();
        expect(engine.validateDigitPurchase('DIGITODD')).toBeNull();
        expect(engine.validateDigitPurchase('CALL')).toBeNull();
        expect(() => makeEngine(['CALL', 'PUT']).validateTradeOptions(opts(undefined))).not.toThrow();
    });
});

describe('Total: dígito de paridad (Even/Odd)', () => {
    const withParity = parity_digit => ({ limit_order: {}, parity_digit });
    it('acepta 0-9 y la ausencia de dígito', () => {
        const engine = makeEngine(['DIGITEVEN', 'DIGITODD']);
        for (let d = 0; d <= 9; d++) expect(() => engine.validateTradeOptions(withParity(d))).not.toThrow();
        expect(() => engine.validateTradeOptions(withParity(undefined))).not.toThrow();
    });
    it('rechaza dígitos inválidos', () => {
        const engine = makeEngine(['DIGITEVEN', 'DIGITODD']);
        for (const bad of [10, 2.5, 'abc']) expect(() => engine.validateTradeOptions(withParity(bad))).toThrow(/parity digit/i);
    });
});
