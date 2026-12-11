import { requestEditor, usesMobileEditor } from '../../../../../public/assets/sim/js/bot-value-editor';

export function installValueEditor(Blockly) {
    Blockly.dialog.setPrompt((message, value, callback) => {
        requestEditor({ message, value, kind: 'name' }).then(callback);
    });
    Blockly.dialog.setAlert((message, callback) => {
        requestEditor({ action: 'notice', title: 'Bot Builder', message }).then(() => callback?.());
    });
    Blockly.dialog.setConfirm((message, callback) => {
        requestEditor({ action: 'confirm', title: 'Bot Builder', message }).then(result => callback(result === true));
    });

    // FieldTextInput and FieldNumber share FieldInput in Blockly 10. Keep its
    // normal WidgetDiv editor on desktop and delegate mobile commits to setValue.
    const fieldInput = Object.getPrototypeOf(Blockly.FieldTextInput.prototype);
    const showEditor = fieldInput.showEditor_;
    fieldInput.showEditor_ = function (event, quietInput) {
        const block = this.getSourceBlock();
        if (!block) return;
        if (quietInput || !usesMobileEditor()) {
            const options = block.workspace.options;
            const modalInputs = options.modalInputs;
            options.modalInputs = false;
            try {
                return showEditor.call(this, event, quietInput);
            } finally {
                options.modalInputs = modalInputs;
            }
        }

        const kind = this instanceof Blockly.FieldNumber
            ? this.getPrecision() === 1 ? 'integer' : 'decimal'
            : 'text';

        requestEditor({
            variant: 'change-value',
            message: 'change value:',
            value: this.getEditorText_(this.getValue()),
            kind,
            commit: text => {
                if (block.isDisposed() || this.getSourceBlock() !== block) return false;
                // Observe rejections while Blockly runs its class and block
                // validators exactly once and records its normal undo event.
                const descriptor = Object.getOwnPropertyDescriptor(this, 'doValueInvalid_');
                const handleInvalid = this.doValueInvalid_;
                let accepted = true;
                this.doValueInvalid_ = function (value) {
                    accepted = false;
                    handleInvalid.call(this, value);
                };
                try {
                    this.setValue(this.getValueFromEditorText_(text));
                } finally {
                    if (descriptor) Object.defineProperty(this, 'doValueInvalid_', descriptor);
                    else delete this.doValueInvalid_;
                }
                return accepted;
            },
        }).then(() => {
            if (!block.isDisposed() && this.getSourceBlock() === block) this.onFinishEditing_(this.getValue());
        });
    };
}
