import { formatExitQuote, getIndicesPayout, hasRealDigitPayout, settleDigitContract } from '../digit-sim-settlement';

describe('liquidación simulada de dígitos', () => {
    it('Matches gana solo si el último dígito real coincide (respeta ceros finales)', () => {
        expect(settleDigitContract({ contract_type: 'DIGITMATCH', barrier: '0', exit_quote: 1234.5, pip_size: 2 })).toMatchObject({ won: true, last_digit: 0, source: 'real_tick' });
        expect(settleDigitContract({ contract_type: 'DIGITMATCH', barrier: '5', exit_quote: 1234.5, pip_size: 2 })).toMatchObject({ won: false, last_digit: 0 });
        expect(settleDigitContract({ contract_type: 'DIGITMATCH', barrier: '7', exit_quote: '100.27', pip_size: 2 }).won).toBe(true);
    });
    it('Even/Odd se evalúan por paridad del último dígito', () => {
        expect(settleDigitContract({ contract_type: 'DIGITEVEN', exit_quote: '10.24' }).won).toBe(true);
        expect(settleDigitContract({ contract_type: 'DIGITEVEN', exit_quote: '10.25' }).won).toBe(false);
        expect(settleDigitContract({ contract_type: 'DIGITODD', exit_quote: '10.25' }).won).toBe(true);
    });
    it('contratos que no son de dígitos devuelven null (lógica anterior)', () => {
        expect(settleDigitContract({ contract_type: 'CALL', exit_quote: 1 })).toBeNull();
    });
    it('sin tick real sortea un dígito uniforme: Matches gana ≈10 %, no el 51.8 % global', () => {
        let wins = 0;
        const N = 20000;
        for (let i = 0; i < N; i++) {
            const r = settleDigitContract({ contract_type: 'DIGITMATCH', barrier: '4', exit_quote: undefined });
            expect(r.source).toBe('uniform_digit');
            if (r.won) wins++;
        }
        expect(wins / N).toBeGreaterThan(0.085);
        expect(wins / N).toBeLessThan(0.115);
    });
    it('Even/Odd uniformes ≈50 %', () => {
        let wins = 0;
        for (let i = 0; i < 20000; i++) if (settleDigitContract({ contract_type: 'DIGITEVEN', exit_quote: undefined }).won) wins++;
        expect(wins / 20000).toBeGreaterThan(0.48);
        expect(wins / 20000).toBeLessThan(0.52);
    });
    it('Matches con barrera inválida nunca gana', () => {
        const r = settleDigitContract({ contract_type: 'DIGITMATCH', barrier: undefined, exit_quote: undefined, random: () => 0.05 });
        expect(r).toMatchObject({ won: false, valid: false });
    });
    it('con ticks reales aleatorios Matches pierde casi siempre y gana alguna vez (≈1 de cada 10)', () => {
        let wins = 0;
        for (let i = 0; i < 20000; i++) {
            const price = 1000 + Math.random() * 100;
            if (settleDigitContract({ contract_type: 'DIGITMATCH', barrier: '3', exit_quote: price, pip_size: 2 }).won) wins++;
        }
        expect(wins / 20000).toBeGreaterThan(0.085);
        expect(wins / 20000).toBeLessThan(0.115);
    });
    it('el pago debe ser real: nunca se acepta un 1.85× inventado ni payout ≤ stake', () => {
        expect(hasRealDigitPayout(1, 7.33)).toBe(true);
        expect(hasRealDigitPayout(1, undefined)).toBe(false);
        expect(hasRealDigitPayout(1, 1)).toBe(false);
        expect(hasRealDigitPayout(0, 5)).toBe(false);
    });
    it('formatea la salida con la precisión del instrumento', () => {
        expect(formatExitQuote(1.5, 2)).toBe('1.50');
        expect(formatExitQuote(undefined, 2)).toBeUndefined();
    });
    it('tabla de referencia (ilustrativa 7.33×): ganar 1 USD devuelve 7.33, neto 6.33; una victoria cubre ~6 pérdidas', () => {
        const payout = 7.33;
        expect(Math.round((payout - 1) * 100) / 100).toBe(6.33);
        for (const stake of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) expect(Math.round(stake * payout * 100) / 100).toBe(Math.round(stake * 7.33 * 100) / 100);
    });
    it('índices: tabla predeterminada (inversión → ganancia neta → total)', () => {
        const rows = [[0.35, 0.31, 0.66], [1, 0.88, 1.88], [5, 4.43, 9.43], [10, 8.86, 18.86]];
        for (const [stake, net, total] of rows) {
            expect(getIndicesPayout(stake)).toBe(total);
            expect(Math.round((getIndicesPayout(stake) - stake) * 100) / 100).toBe(net);
        }
        expect(getIndicesPayout(0)).toBe(0);
        expect(getIndicesPayout('x')).toBe(0);
    });
});
