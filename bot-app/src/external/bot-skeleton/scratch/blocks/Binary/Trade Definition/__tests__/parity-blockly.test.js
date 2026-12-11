/** Blockly: el dígito de paridad se guarda en la mutación y llega al código generado solo para Even/Odd. */
jest.mock('@/components/shared', () => ({ getCurrencyDisplayCode: c => c, getDecimalPlaces: () => 2 }));
jest.mock('@/constants/backend-error-messages', () => ({ getLocalizedErrorMessage: m => m }));
jest.mock('@/external/bot-skeleton/services/api/observables/connection-status-stream', () => ({ isAuthorizing$: { subscribe: jest.fn() } }));
jest.mock('@deriv-com/translations', () => ({ localize: t => t }));
jest.mock('../../../../../../../components/shared/utils/common-data', () => ({ DURATIONS: {} }));
jest.mock('../../../../../constants/config', () => ({ config: () => ({}) }));
jest.mock('../../../../../services/api/api-helpers', () => ({ __esModule: true, default: {} }));
jest.mock('../../../../dbot-store', () => ({ __esModule: true, default: { instance: { client: { currency: 'USD' } } } }));
jest.mock('../../../../utils', () => ({
    excludeOptionFromContextMenu: jest.fn(),
    modifyContextMenu: jest.fn(),
    runGroupedEvents: jest.fn(),
    runIrreversibleEvents: jest.fn(),
    setCurrency: jest.fn(),
}));
const mockPicker = { enabled: true };
jest.mock('../digit-picker', () => ({
    get DIGIT_PICKER_ENABLED() {
        return mockPicker.enabled;
    },
    isDigitPredictionInvalid: jest.fn(), refreshDigitPicker: jest.fn(), removeDigitPicker: jest.fn(),
}));

describe('trade_definition_tradeoptions: dígito de paridad', () => {
    let Block, generate;
    beforeAll(() => {
        window.Blockly = {
            Blocks: {},
            JavaScript: { javascriptGenerator: { forBlock: {}, valueToCode: (b, name) => b.values?.[name] ?? '', ORDER_ATOMIC: 0 } },
        };
        require('../trade_definition_tradeoptions');
        Block = window.Blockly.Blocks.trade_definition_tradeoptions;
        generate = window.Blockly.JavaScript.javascriptGenerator.forBlock.trade_definition_tradeoptions;
    });
    const fake = (type, parity_digit, extra = {}) => ({
        type: 'trade_definition_tradeoptions',
        selected_trade_type: type,
        parity_digit,
        values: { AMOUNT: '1', DURATION: '1' },
        getFieldValue: () => 't',
        getInput: name => (extra.inputs || []).includes(name),
        ...extra,
    });

    it.each([[0], [2], [4], [6], [8], [1], [3], [5], [7], [9]])('Even/Odd con dígito %i emite parity_digit y ninguna barrera', d => {
        const code = generate(fake('evenodd', d));
        expect(code).toContain(`parity_digit       : ${d},`);
        expect(code).toContain('barrierOffset      : undefined');
        expect(code).toContain('prediction         : undefined');
    });
    it('con el selector de dígitos desactivado, un dígito guardado no cambia Even/Odd', () => {
        mockPicker.enabled = false;
        try {
            expect(generate(fake('evenodd', 3))).toContain('parity_digit       : undefined,');
        } finally {
            mockPicker.enabled = true;
        }
    });
    it('Even/Odd sin dígito emite undefined (compatibilidad con bloques antiguos)', () => {
        expect(generate(fake('evenodd', null))).toContain('parity_digit       : undefined,');
        expect(generate(fake('evenodd', undefined))).toContain('parity_digit       : undefined,');
    });
    it('Matches/Differs/Over/Under nunca emiten parity_digit', () => {
        for (const t of ['matchesdiffers', 'overunder']) {
            const code = generate(fake(t, 4, { inputs: ['PREDICTION'], values: { AMOUNT: '1', DURATION: '1', PREDICTION: '4' } }));
            expect(code).toContain('parity_digit       : undefined,');
            expect(code).toContain('prediction         : 4');
        }
    });
    it('la mutación guarda y restaura el dígito', () => {
        const withDigit = { ...Block, parity_digit: 7, getInput: () => null };
        const xml = Block.mutationToDom.call(withDigit);
        expect(xml.getAttribute('parity_digit')).toBe('7');
        const restored = { parity_digit: undefined, createBarrierInputs: jest.fn(), createPredictionInput: jest.fn() };
        Block.domToMutation.call(restored, xml);
        expect(restored.parity_digit).toBe(7);
        const none = Block.mutationToDom.call({ parity_digit: null, getInput: () => null });
        expect(none.getAttribute('parity_digit')).toBeNull();
        const old = document.createElement('mutation');
        Block.domToMutation.call(restored, old);
        expect(restored.parity_digit).toBeNull();
    });
});
