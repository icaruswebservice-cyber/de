import { localize } from '@deriv-com/translations';
import { REQUEST_INPUT_FN } from '../../../../../utils/tl-window';
import { emptyTextValidator, modifyContextMenu } from '../../utils';

window.Blockly.Blocks.text_prompt_ext = {
    init() {
        this.jsonInit(this.definition());
        const typeField = this.getField('TYPE');
        typeField.setValidator(value => {
            if (value === 'TEXT') {
                this.setOutput(true, 'String');
            } else if (value === 'NUMBER') {
                this.setOutput(true, 'Number');
            }
            this.initSvg();
            this.renderEfficiently();
            return undefined;
        });
    },
    customContextMenu(menu) {
        modifyContextMenu(menu);
    },
    definition() {
        return {
            message0: localize('prompt for {{ string_or_number }} with message {{ input_text }}', {
                string_or_number: '%1',
                input_text: '%2',
            }),
            args0: [
                {
                    type: 'field_dropdown',
                    name: 'TYPE',
                    options: [
                        ['string', 'TEXT'],
                        ['number', 'NUMBER'],
                    ],
                },
                {
                    type: 'input_value',
                    name: 'TEXT',
                },
            ],
            output:
                typeof this.getFieldValue === 'function' && this.getFieldValue('TYPE') === 'TEXT' ? 'String' : 'Number',
            outputShape: window.Blockly.OUTPUT_SHAPE_ROUND,
            colour: window.Blockly.Colours.Special3.colour,
            colourSecondary: window.Blockly.Colours.Special3.colourSecondary,
            colourTertiary: window.Blockly.Colours.Special3.colourTertiary,
            tooltip: localize('Request an input'),
            category: window.Blockly.Categories.Text,
        };
    },
    meta() {
        return {
            display_name: localize('Request an input'),
            description: localize(
                'This block displays a dialog box that uses a customised message to prompt for an input. The input can be either a string of text or a number and can be assigned to a variable. When the dialog box is displayed, your strategy is paused and will only resume after you enter a response and click "OK".'
            ),
        };
    },
    getRequiredValueInputs() {
        return {
            TEXT: emptyTextValidator,
        };
    },
};

// Evita que una variable del usuario se llame igual que la función interna.
window.Blockly.JavaScript.javascriptGenerator.addReservedWords?.(REQUEST_INPUT_FN);

window.Blockly.JavaScript.javascriptGenerator.forBlock.text_prompt_ext = block => {
    let msg, code;

    if (block.getField('TEXT')) {
        // Internal message
        // eslint-disable-next-line no-underscore-dangle
        msg = window.Blockly.JavaScript.javascriptGenerator.quote_(block.getFieldValue('TEXT'));
    } else {
        // External message
        msg =
            window.Blockly.JavaScript.javascriptGenerator.valueToCode(
                block,
                'TEXT',
                window.Blockly.JavaScript.javascriptGenerator.ORDER_NONE
            ) || "''";
    }

    // La solicitud se resuelve con la ventana de TradeLab Bot (móvil) o la edición
    // integrada (escritorio). Es una función asíncrona del intérprete
    // (services/tradeEngine/utils/interpreter.js): la estrategia queda en pausa hasta
    // que el usuario responde y el valor vuelve a este bloque.
    // TEXT → texto o null si se cancela; NUMBER → número (NaN si se cancela),
    // igual que el antiguo parseFloat(window.prompt(...)).
    const type = block.getFieldValue('TYPE') === 'NUMBER' ? 'NUMBER' : 'TEXT';
    code = `${REQUEST_INPUT_FN}(${msg}, '${type}')`;

    return [code, window.Blockly.JavaScript.javascriptGenerator.ORDER_FUNCTION_CALL];
};
