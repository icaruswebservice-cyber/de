/**
 * Reemplazo global y centralizado de los diálogos de Blockly.
 *
 * Blockly usa window.prompt / alert / confirm por defecto en:
 *  - FieldInput.showPromptEditor_ ("Change value:") al editar números y textos en móviles.
 *  - Variables: crear, renombrar, "ya existe", eliminar con usos.
 *  - Menú contextual: "Delete all blocks".
 *  - procedures_defnoreturn: nombre de un parámetro nuevo.
 *
 * Aquí se registran los manejadores de TradeLab Bot (src/utils/tl-window.ts):
 *  - Móvil: ventana personalizada (configurable desde la campanita).
 *  - Escritorio: edición inline dentro de los bloques (editor integrado de Blockly)
 *    o barra acoplada en el Bot Builder; nunca ventanas nativas.
 */
import {
    requestAlert,
    requestConfirm,
    requestValue,
    shouldUseMobileDialog,
} from '../../../../utils/tl-window';

const Blockly = window.Blockly;

// ------------------------------------------------------------------
// Diálogos genéricos de Blockly
// ------------------------------------------------------------------
Blockly.dialog.setPrompt((message, defaultValue, callback) => {
    requestValue({
        title: '',
        message,
        defaultValue: defaultValue ?? '',
        inputType: 'text',
        inputKind: 'name',
        successToast: false,
    }).then(value => callback(value));
});

Blockly.dialog.setAlert((message, callback) => {
    requestAlert(message).then(() => callback && callback());
});

Blockly.dialog.setConfirm((message, callback) => {
    requestConfirm(message).then(result => callback(result));
});

// ------------------------------------------------------------------
// Edición de campos (números y textos de los bloques)
// ------------------------------------------------------------------
const { FieldNumber, FieldTextInput } = Blockly;
// FieldInput es la clase base de FieldTextInput y FieldNumber; en Blockly 10 no
// siempre se exporta en el objeto global, así que se obtiene desde el prototipo.
const FieldInput =
    Blockly.FieldInput ||
    (FieldTextInput ? { prototype: Object.getPrototypeOf(FieldTextInput.prototype) } : null);

/** Tipo de dato del campo para elegir teclado y validación. */
const getFieldInputType = field => {
    if (FieldNumber && field instanceof FieldNumber) {
        const precision = typeof field.getPrecision === 'function' ? field.getPrecision() : 0;
        return precision && Number.isInteger(precision) ? 'number' : 'decimal';
    }
    return 'text';
};

const allowsNegative = field => {
    if (FieldNumber && field instanceof FieldNumber && typeof field.getMin === 'function') {
        return field.getMin() < 0;
    }
    return true;
};

if (FieldInput && FieldInput.prototype) {
    /**
     * Blockly decide por userAgent entre diálogo nativo y editor inline. Aquí decide
     * TradeLab: ventana personalizada en móvil (si está activada) y edición inline
     * dentro del bloque en escritorio.
     */
    FieldInput.prototype.showEditor_ = function (_e, quietInput = false) {
        this.workspace_ = this.getSourceBlock().workspace;
        if (!quietInput && shouldUseMobileDialog()) {
            this.showPromptEditor_();
        } else {
            this.showInlineEditor_(quietInput);
        }
    };

    /**
     * Sustituye al prompt "Change value:" de Blockly. Valida con las reglas del propio
     * campo (rango, precisión, enteros...) antes de guardar y conserva el valor anterior
     * si se cancela.
     */
    FieldInput.prototype.showPromptEditor_ = function () {
        const field = this;
        const input_type = getFieldInputType(field);
        requestValue({
            defaultValue: field.getText(),
            inputType: input_type,
            inputKind: 'value',
            allowNegative: allowsNegative(field),
            validate: text => {
                try {
                    const candidate = field.getValueFromEditorText_(text);
                    return field.doClassValidation_(candidate) !== null;
                } catch (e) {
                    return false;
                }
            },
        }).then(text => {
            if (text !== null) {
                field.setValue(field.getValueFromEditorText_(text));
            }
            field.onFinishEditing_(field.getValue());
        });
    };
}
