import { localize } from '@deriv-com/translations';
import { emptyTextValidator, modifyContextMenu } from '../../utils';

window.Blockly.Blocks.text_prompt_ext = {
    init() {
        this.jsonInit(this.definition());
        this.getField('TYPE').setValidator(value => {
            this.setOutput(true, value === 'NUMBER' ? 'Number' : 'String');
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
            output: 'String',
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
                'This block asks for text or a number and pauses the strategy until you accept or cancel.'
            ),
        };
    },
    getRequiredValueInputs() {
        return {
            TEXT: emptyTextValidator,
        };
    },
};

const generator = window.Blockly.JavaScript.javascriptGenerator;

function generatePrompt(block, numericConversion) {
    const msg = block.getField('TEXT')
        ? generator.quote_(block.getFieldValue('TEXT'))
        : generator.valueToCode(block, 'TEXT', generator.ORDER_NONE) || "''";
    const numeric = block.getFieldValue('TYPE') === 'NUMBER';
    const request = `BinaryBotPrivateInput(${msg}, ${numeric ? "'decimal'" : "'text'"})`;
    return [numeric ? `${numericConversion}(${request})` : request, generator.ORDER_FUNCTION_CALL];
}

generator.forBlock.text_prompt_ext = block => generatePrompt(block, 'parseFloat');
// Older XML can use the built-in block with an embedded message field.
generator.forBlock.text_prompt = block => generatePrompt(block, 'Number');
