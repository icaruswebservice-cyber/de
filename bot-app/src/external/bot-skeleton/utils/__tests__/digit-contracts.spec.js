import {
    DIGIT_CONTRACT_RULES,
    evaluateDigitContract,
    formatDigitBarrier,
    getCommonDigitRange,
    getDigitFallbackDurations,
    getDigitRange,
    DIGIT_CONTRACT_LABELS,
    getDigitTradeTypeRange,
    getLastDigitFromQuote,
    getTheoreticalWinProbability,
    getWinningDigits,
    isDigitTradeType,
    normalizePipSize,
    parseDigit,
    validateDigitPrediction,
    verifyDigitSettlement,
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

describe('digit-contracts: precisión del símbolo (pip)', () => {
    it('normalizePipSize acepta decimales (entero) o valor de pip, y no adivina', () => {
        expect(normalizePipSize(2)).toBe(2);
        expect(normalizePipSize('3')).toBe(3);
        expect(normalizePipSize(0)).toBe(0);
        expect(normalizePipSize(0.01)).toBe(2);
        expect(normalizePipSize(0.0001)).toBe(4);
        [undefined, null, '', -1, 0.03, 2.5, NaN, 'x', 99].forEach(v => expect(normalizePipSize(v)).toBeNull());
    });

    it('cotizaciones con distintos decimales conservan el último dígito', () => {
        expect(getLastDigitFromQuote(1234.5, 2)).toBe(0); // R_100: 2 decimales
        expect(getLastDigitFromQuote(1234.5, 3)).toBe(0); // 3 decimales
        expect(getLastDigitFromQuote(1234.5, 4)).toBe(0);
        expect(getLastDigitFromQuote(1234, 0)).toBe(4); // índice sin decimales
        expect(getLastDigitFromQuote(0.00012, 5)).toBe(2);
        expect(getLastDigitFromQuote(1234.5, 0.01)).toBe(0); // pip como valor
        expect(getLastDigitFromQuote('10.10')).toBe(0);
    });

    it('no redondea: 5.678 con 3 decimales termina en 8, no en 7 ni 6', () => {
        expect(getLastDigitFromQuote(5.678, 3)).toBe(8);
        expect(getLastDigitFromQuote('5.678')).toBe(8);
    });

    it('rechaza notación científica e infinitos', () => {
        expect(getLastDigitFromQuote(1e-7)).toBeNull();
        expect(getLastDigitFromQuote('1e-7')).toBeNull();
        expect(getLastDigitFromQuote(Infinity, 2)).toBeNull();
    });
});

describe('digit-contracts: probabilidad teórica (modelo uniforme)', () => {
    it('Matches 10%, Differs 90%, Even/Odd 50%, Over/Under según la barrera', () => {
        expect(getTheoreticalWinProbability('DIGITMATCH', 4)).toBe(0.1);
        expect(getTheoreticalWinProbability('DIGITDIFF', 4)).toBe(0.9);
        expect(getTheoreticalWinProbability('DIGITEVEN')).toBe(0.5);
        expect(getTheoreticalWinProbability('DIGITODD', 7)).toBe(0.5); // Odd ignora cualquier predicción
        expect(getTheoreticalWinProbability('DIGITOVER', 0)).toBeCloseTo(0.9);
        expect(getTheoreticalWinProbability('DIGITOVER', 8)).toBeCloseTo(0.1);
        expect(getTheoreticalWinProbability('DIGITUNDER', 1)).toBeCloseTo(0.1);
        expect(getTheoreticalWinProbability('DIGITUNDER', 9)).toBeCloseTo(0.9);
    });

    it('predicción inválida o contrato ajeno -> null (no se inventa)', () => {
        expect(getTheoreticalWinProbability('DIGITMATCH', 10)).toBeNull();
        expect(getTheoreticalWinProbability('DIGITMATCH', undefined)).toBeNull();
        expect(getTheoreticalWinProbability('DIGITOVER', 9)).toBeNull();
        expect(getTheoreticalWinProbability('CALL', 1)).toBeNull();
    });

    it('la suma de dígitos ganadores / 10 coincide con la probabilidad teórica', () => {
        ['DIGITMATCH', 'DIGITDIFF', 'DIGITEVEN', 'DIGITODD'].forEach(type =>
            DIGITS.forEach(d =>
                expect(getWinningDigits(type, d).length / 10).toBeCloseTo(getTheoreticalWinProbability(type, d))
            )
        );
    });
});

describe('digit-contracts: rango por tipo de operación y etiquetas', () => {
    it('respaldo cuando el servidor no informa last_digit_range', () => {
        expect(getDigitTradeTypeRange('matchesdiffers')).toEqual(DIGITS); // antes se ofrecía solo 1-8
        expect(getDigitTradeTypeRange('overunder')).toEqual(DIGITS); // unión Over 0-8 / Under 1-9
        expect(getDigitTradeTypeRange('evenodd')).toEqual([]);
        expect(getDigitTradeTypeRange('callput')).toEqual([]);
    });

    it('etiquetas de los seis contratos', () => {
        expect(DIGIT_CONTRACT_LABELS).toEqual({
            DIGITMATCH: 'Matches',
            DIGITDIFF: 'Differs',
            DIGITEVEN: 'Even',
            DIGITODD: 'Odd',
            DIGITOVER: 'Over',
            DIGITUNDER: 'Under',
        });
    });
});

describe('digit-contracts: verificación del resultado informado por Deriv', () => {
    it('coincide: Matches ganado con el dígito de salida igual al barrier', () => {
        expect(
            verifyDigitSettlement({ contract_type: 'DIGITMATCH', barrier: '7', exit_tick_display_value: '1234.567', status: 'won' })
        ).toMatchObject({ checked: true, matches: true, last_digit: 7 });
    });

    it('detecta incoherencias', () => {
        const r = verifyDigitSettlement({ contract_type: 'DIGITMATCH', barrier: '7', exit_tick_display_value: '1234.568', status: 'won' });
        expect(r).toMatchObject({ checked: true, matches: false, expected: 'loss', actual: 'win' });
    });

    it('Even/Odd no usan barrier aunque el contrato lo traiga', () => {
        expect(verifyDigitSettlement({ contract_type: 'DIGITEVEN', barrier: '3', exit_tick_display_value: '10.20', status: 'won' }).matches).toBe(true);
        expect(verifyDigitSettlement({ contract_type: 'DIGITODD', barrier: '2', exit_tick_display_value: '10.21', status: 'won' }).matches).toBe(true);
        expect(verifyDigitSettlement({ contract_type: 'DIGITODD', exit_tick_display_value: '10.20', status: 'lost' }).matches).toBe(true);
    });

    it('sin datos suficientes o contrato ajeno: no verifica', () => {
        expect(verifyDigitSettlement({ contract_type: 'CALL', status: 'won' })).toEqual({ checked: false });
        expect(verifyDigitSettlement({ contract_type: 'DIGITMATCH', barrier: '1', status: 'open' })).toEqual({ checked: false });
        expect(verifyDigitSettlement(null)).toEqual({ checked: false });
    });
});
