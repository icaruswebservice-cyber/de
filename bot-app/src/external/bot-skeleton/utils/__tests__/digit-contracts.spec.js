import {
    DIGIT_CONTRACT_RULES,
    evaluateDigitContract,
    formatDigitBarrier,
    getCommonDigitRange,
    getDigitFallbackDurations,
    getDigitRange,
    getLastDigitFromQuote,
    getWinningDigits,
    isDigitTradeType,
    parseDigit,
    validateDigitPrediction,
} from '../digit-contracts';

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

describe('digit-contracts: identificadores y rangos', () => {
    it('expone los seis identificadores técnicos', () => {
        expect(Object.keys(DIGIT_CONTRACT_RULES).sort()).toEqual(
            ['DIGITDIFF', 'DIGITEVEN', 'DIGITMATCH', 'DIGITODD', 'DIGITOVER', 'DIGITUNDER'].sort()
        );
    });

    it('rangos: Matches/Differs 0-9, Over 0-8, Under 1-9, Even/Odd sin predicción', () => {
        expect(getDigitRange('DIGITMATCH')).toEqual({ min: 0, max: 9 });
        expect(getDigitRange('DIGITDIFF')).toEqual({ min: 0, max: 9 });
        expect(getDigitRange('DIGITOVER')).toEqual({ min: 0, max: 8 });
        expect(getDigitRange('DIGITUNDER')).toEqual({ min: 1, max: 9 });
        expect(getDigitRange('DIGITEVEN')).toBeNull();
        expect(getDigitRange('DIGITODD')).toBeNull();
        expect(getDigitRange('CALL')).toBeNull();
    });

    it('respeta last_digit_range del servidor (intersección)', () => {
        expect(getDigitRange('DIGITOVER', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])).toEqual({ min: 0, max: 8 });
        expect(getDigitRange('DIGITMATCH', [2, 3, 4])).toEqual({ min: 2, max: 4 });
    });

    it('rango común de Over+Under es 1-8', () => {
        expect(getCommonDigitRange(['DIGITOVER', 'DIGITUNDER'])).toEqual({ min: 1, max: 8 });
        expect(getCommonDigitRange(['DIGITEVEN', 'DIGITODD'])).toBeNull();
    });

    it('detecta tipos de operación de dígitos y sus duraciones de respaldo son solo ticks', () => {
        expect(isDigitTradeType('matchesdiffers')).toBe(true);
        expect(isDigitTradeType('callput')).toBe(false);
        expect(getDigitFallbackDurations()).toEqual([{ display: 'Ticks', unit: 't', min: 1, max: 10 }]);
    });
});

describe('digit-contracts: parseDigit / barrier', () => {
    it('acepta enteros 0-9 y rechaza el resto', () => {
        DIGITS.forEach(d => {
            expect(parseDigit(d)).toBe(d);
            expect(parseDigit(String(d))).toBe(d);
        });
        [10, -1, 5.5, '5.5', '', ' ', 'a', null, undefined, NaN, '1e1', '10'].forEach(v =>
            expect(parseDigit(v)).toBeNull()
        );
    });

    it('barrier viaja como texto con un entero', () => {
        DIGITS.forEach(d => expect(formatDigitBarrier(d)).toBe(String(d)));
        expect(formatDigitBarrier(7)).toBe('7');
        expect(formatDigitBarrier('7')).toBe('7');
        expect(formatDigitBarrier(11)).toBeUndefined();
        expect(formatDigitBarrier(undefined)).toBeUndefined();
    });
});

describe('digit-contracts: resultados por modalidad', () => {
    it('Matches gana solo si coincide (los diez dígitos)', () => {
        DIGITS.forEach(p =>
            DIGITS.forEach(exit => {
                expect(evaluateDigitContract('DIGITMATCH', p, `100.${exit}`)).toBe(p === exit ? 'win' : 'loss');
            })
        );
        expect(evaluateDigitContract('DIGITMATCH', 7, '1234.57')).toBe('win');
        expect(evaluateDigitContract('DIGITMATCH', 7, '1234.53')).toBe('loss');
    });

    it('Differs gana si es diferente (los diez dígitos)', () => {
        DIGITS.forEach(p =>
            DIGITS.forEach(exit => {
                expect(evaluateDigitContract('DIGITDIFF', p, `100.${exit}`)).toBe(p !== exit ? 'win' : 'loss');
            })
        );
        expect(evaluateDigitContract('DIGITDIFF', 5, '1.28')).toBe('win');
    });

    it('Even gana con 0,2,4,6,8 y Odd con 1,3,5,7,9', () => {
        DIGITS.forEach(exit => {
            const even = exit % 2 === 0;
            expect(evaluateDigitContract('DIGITEVEN', undefined, `55.${exit}`)).toBe(even ? 'win' : 'loss');
            expect(evaluateDigitContract('DIGITODD', undefined, `55.${exit}`)).toBe(even ? 'loss' : 'win');
        });
        expect(getWinningDigits('DIGITEVEN')).toEqual([0, 2, 4, 6, 8]);
        expect(getWinningDigits('DIGITODD')).toEqual([1, 3, 5, 7, 9]);
    });

    it('Over es estrictamente mayor (OVER 5 -> 6,7,8,9) incluyendo límites 0 y 8', () => {
        expect(getWinningDigits('DIGITOVER', 5)).toEqual([6, 7, 8, 9]);
        expect(getWinningDigits('DIGITOVER', 0)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(getWinningDigits('DIGITOVER', 8)).toEqual([9]);
        expect(evaluateDigitContract('DIGITOVER', 5, '9.5')).toBe('loss');
        expect(evaluateDigitContract('DIGITOVER', 5, '9.6')).toBe('win');
    });

    it('Under es estrictamente menor (UNDER 5 -> 0,1,2,3,4) incluyendo límites 1 y 9', () => {
        expect(getWinningDigits('DIGITUNDER', 5)).toEqual([0, 1, 2, 3, 4]);
        expect(getWinningDigits('DIGITUNDER', 1)).toEqual([0]);
        expect(getWinningDigits('DIGITUNDER', 9)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
        expect(evaluateDigitContract('DIGITUNDER', 5, '9.5')).toBe('loss');
        expect(evaluateDigitContract('DIGITUNDER', 5, '9.4')).toBe('win');
    });
});

describe('digit-contracts: último dígito y precisión', () => {
    it('no pierde ceros finales ni redondea', () => {
        expect(getLastDigitFromQuote('1234.50')).toBe(0);
        expect(getLastDigitFromQuote(1234.5, 2)).toBe(0);
        expect(getLastDigitFromQuote(1234.567, 3)).toBe(7);
        expect(getLastDigitFromQuote(100, 2)).toBe(0);
        expect(getLastDigitFromQuote('9876.123')).toBe(3);
        expect(evaluateDigitContract('DIGITMATCH', 0, 1234.5, 2)).toBe('win');
    });

    it('cotización inválida -> sin resultado', () => {
        expect(getLastDigitFromQuote('')).toBeNull();
        expect(getLastDigitFromQuote(undefined)).toBeNull();
        expect(evaluateDigitContract('DIGITMATCH', 3, '')).toBeNull();
        expect(evaluateDigitContract('CALL', 3, '1.1')).toBeNull();
    });
});

describe('digit-contracts: validación', () => {
    it('Matches/Differs aceptan 0-9 y rechazan fuera de rango', () => {
        ['DIGITMATCH', 'DIGITDIFF'].forEach(type => {
            DIGITS.forEach(d => expect(validateDigitPrediction([type], d).valid).toBe(true));
            expect(validateDigitPrediction([type], 10)).toMatchObject({ valid: false, code: 'out_of_range', min: 0, max: 9 });
            expect(validateDigitPrediction([type], -2)).toMatchObject({ valid: false, code: 'out_of_range' });
        });
    });

    it('Over: 0-8; Under: 1-9', () => {
        expect(validateDigitPrediction(['DIGITOVER'], 0).valid).toBe(true);
        expect(validateDigitPrediction(['DIGITOVER'], 8).valid).toBe(true);
        expect(validateDigitPrediction(['DIGITOVER'], 9)).toMatchObject({ valid: false, min: 0, max: 8 });
        expect(validateDigitPrediction(['DIGITUNDER'], 1).valid).toBe(true);
        expect(validateDigitPrediction(['DIGITUNDER'], 9).valid).toBe(true);
        expect(validateDigitPrediction(['DIGITUNDER'], 0)).toMatchObject({ valid: false, min: 1, max: 9 });
    });

    it('vacío / decimal / texto se rechazan con código claro', () => {
        expect(validateDigitPrediction(['DIGITMATCH'], undefined).code).toBe('empty');
        expect(validateDigitPrediction(['DIGITMATCH'], '').code).toBe('empty');
        expect(validateDigitPrediction(['DIGITMATCH'], -1).code).toBe('empty');
        expect(validateDigitPrediction(['DIGITMATCH'], 5.5).code).toBe('not_integer');
        expect(validateDigitPrediction(['DIGITMATCH'], 'abc').code).toBe('not_integer');
    });

    it('Even/Odd y contratos que no son de dígitos no piden predicción', () => {
        expect(validateDigitPrediction(['DIGITEVEN', 'DIGITODD'], undefined).valid).toBe(true);
        expect(validateDigitPrediction(['DIGITEVEN'], 99).valid).toBe(true);
        expect(validateDigitPrediction(['TICKHIGH'], 3).valid).toBe(true);
    });
});
