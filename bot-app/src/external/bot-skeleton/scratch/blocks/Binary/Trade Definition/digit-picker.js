import { localize } from '@deriv-com/translations';
import {
    DIGIT_CONTRACT_RULES,
    DIGIT_TRADE_TYPE_CONTRACTS,
    DIGIT_TRADE_TYPE_MODES,
    getDigitRange,
    parseDigit,
} from '../../../../utils/digit-contracts';

/**
 * Selector visual de dígitos para el bloque "Trade options".
 *
 * El valor REAL de la predicción sigue viviendo en el input `PREDICTION` del bloque (un bloque numérico),
 * así que el XML guardado, las variables y las estrategias antiguas siguen funcionando igual.
 * Este campo es solo una vista interactiva de ese valor: no se serializa (SERIALIZABLE = false) y al
 * pulsar un dígito escribe el número en el bloque conectado a `PREDICTION`.
 *
 * Modos (según el tipo de operación):
 *   select    Matches / Differs: 10 botones, uno seleccionado.
 *   threshold Over / Under: 10 botones; el dígito de referencia queda resaltado y los dígitos
 *             mayores / menores se marcan con flechas.
 *   parity    Even / Odd: sin predicción ni barrera. Pulsar un dígito elige la PARIDAD (0,2,4,6,8 = Even;
 *             1,3,5,7,9 = Odd) y se guarda en `block.parity_digit` (mutación del bloque). Pulsar de nuevo el
 *             mismo dígito lo quita. El dígito nunca se envía como barrera: solo decide Even u Odd al comprar.
 */

const CELL_W = 20;
const CELL_H = 22;
const GAP = 3;
const CAPTION_H = 12;
const ROW_GAP = 5;
const FONT = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';

export const DIGIT_PICKER_INPUT = 'DIGIT_PICKER';
export const DIGIT_PICKER_SPACER = 'DIGIT_PICKER_SPACER';
export const DIGIT_PICKER_FIELD = 'DIGIT_PICKER_FIELD';

let FieldDigitPickerClass;

export const getFieldDigitPickerClass = () => {
    if (FieldDigitPickerClass) return FieldDigitPickerClass;
    const { Blockly } = window;
    const { dom } = Blockly.utils;
    const { Svg } = Blockly.utils;

    class FieldDigitPicker extends Blockly.Field {
        constructor(value = 0, validator, config = {}) {
            super(value, validator, config);
            // Solo es una vista: NO se serializa en el XML. (Blockly serializa los campos EDITABLE aunque
            // SERIALIZABLE sea false, por eso EDITABLE también es false; los clics se gestionan en showEditor_.)
            this.SERIALIZABLE = false;
            this.EDITABLE = false;
            this.mode = 'select';
            this.allowed_min = 0;
            this.allowed_max = 9;
            this.is_dynamic = false;
            this.on_select = config.on_select;
            this.selected_digit = parseDigit(value);
            this.cells = [];
        }

        static fromJson(options) {
            return new FieldDigitPicker(options.value);
        }

        doClassValidation_(new_value) {
            const digit = parseDigit(new_value);
            // Un valor no válido (p. ej. vacío o fuera de 0-9) no se aplica: se conserva el anterior.
            return digit === null ? null : digit;
        }

        isInteractive() {
            return this.mode === 'parity' || !this.is_dynamic;
        }

        isDigitAllowed(digit) {
            if (this.mode === 'parity') return digit >= 0 && digit <= 9;
            return digit >= this.allowed_min && digit <= this.allowed_max;
        }

        setMode(mode) {
            if (this.mode !== mode) {
                this.mode = mode;
                this.forceRerender();
            }
        }

        setAllowedRange(min, max) {
            if (this.allowed_min !== min || this.allowed_max !== max) {
                this.allowed_min = min;
                this.allowed_max = max;
                this.forceRerender();
            }
        }

        setDynamic(is_dynamic) {
            if (this.is_dynamic !== is_dynamic) {
                this.is_dynamic = is_dynamic;
                this.forceRerender();
            }
        }

        // Pinta el dígito. No dispara eventos de Blockly: la fuente de verdad es el bloque numérico.
        setSelectedDigit(digit) {
            const next = parseDigit(digit);
            if (next !== this.selected_digit) {
                this.selected_digit = next;
                this.forceRerender();
            }
        }

        initView() {
            this.cells_group = dom.createSvgElement(Svg.G, { class: 'dbot-digit-picker' }, this.fieldGroup_);
            this.size_ = new Blockly.utils.Size(10 * CELL_W + 9 * GAP, CELL_H);
        }

        isFullBlockField() {
            return false;
        }

        // Los clics se resuelven por coordenadas: no depende del elemento exacto bajo el puntero.
        getDigitAtEvent(e) {
            if (!e || typeof e.clientX !== 'number') return null;
            const hit = this.cells.find(cell => {
                if (cell.digit === null || !cell.interactive) return false;
                const box = cell.el.getBoundingClientRect();
                return e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
            });
            return hit ? hit.digit : null;
        }

        showEditor_(e) {
            if (!this.isInteractive()) return;
            const digit = this.getDigitAtEvent(e);
            if (digit === null || !this.isDigitAllowed(digit)) return;
            this.selectDigit(digit);
        }

        selectDigit(digit) {
            if (!this.isInteractive() || !this.isDigitAllowed(digit)) return;
            this.on_select?.(digit);
        }

        getColours() {
            const block = this.getSourceBlock();
            let ink = '#333333';
            try {
                ink = block?.getColour?.() || ink;
            } catch (e) {
                // sin color de bloque: se usa el color por defecto
            }
            return { ink, fill: '#ffffff' };
        }

        clear() {
            while (this.cells_group.firstChild) this.cells_group.removeChild(this.cells_group.firstChild);
            this.cells = [];
        }

        drawCell(parent, x, y, digit, { selected, dim, interactive, filled }) {
            const { ink, fill } = this.getColours();
            const g = dom.createSvgElement(Svg.G, { transform: `translate(${x},${y})` }, parent);
            if (interactive) g.style.cursor = 'pointer';
            const rect = dom.createSvgElement(
                Svg.RECT,
                {
                    width: CELL_W,
                    height: CELL_H,
                    rx: 6,
                    ry: 6,
                    fill,
                    'fill-opacity': selected ? 1 : filled ? 0.28 : 0.1,
                    stroke: fill,
                    'stroke-opacity': selected ? 1 : filled ? 0.6 : 0.4,
                    'stroke-width': selected ? 2 : 1,
                },
                g
            );
            const text = dom.createSvgElement(
                Svg.TEXT,
                {
                    x: CELL_W / 2,
                    y: CELL_H / 2 + 4.5,
                    'text-anchor': 'middle',
                    class: 'blocklyText',
                    // El color va en style: la clase .blocklyText fija fill y gana al atributo.
                    style: `font:${FONT};fill:${selected ? ink : fill};`,
                },
                g
            );
            text.textContent = String(digit);
            g.setAttribute('opacity', dim ? '0.35' : '1');
            g.setAttribute('data-digit', String(digit));
            if (selected) g.setAttribute('data-selected', 'true');
            this.cells.push({ digit, el: rect, interactive });
            return g;
        }

        drawTriangle(parent, cx, y, is_up) {
            const { fill } = this.getColours();
            const half = 3.5;
            const points = is_up
                ? `${cx - half},${y + 6} ${cx + half},${y + 6} ${cx},${y}`
                : `${cx - half},${y} ${cx + half},${y} ${cx},${y + 6}`;
            dom.createSvgElement(Svg.POLYGON, { points, fill, 'fill-opacity': 0.9 }, parent);
        }

        drawCaption(parent, x, y, label, anchor) {
            const { fill } = this.getColours();
            const text = dom.createSvgElement(
                Svg.TEXT,
                {
                    x,
                    y,
                    'text-anchor': anchor,
                    class: 'blocklyText',
                    style: `font:600 9px system-ui, sans-serif; letter-spacing:.04em;fill:${fill};`,
                    'fill-opacity': 0.85,
                },
                parent
            );
            text.textContent = label;
        }

        drawArrow(parent, cx, cy, points_left) {
            const { fill } = this.getColours();
            const points = points_left
                ? `${cx + 3},${cy - 3.5} ${cx + 3},${cy + 3.5} ${cx - 3},${cy}`
                : `${cx - 3},${cy - 3.5} ${cx - 3},${cy + 3.5} ${cx + 3},${cy}`;
            dom.createSvgElement(Svg.POLYGON, { points, fill, 'fill-opacity': 0.85 }, parent);
        }

        // Icono: par = 4 puntos en rejilla 2x2 (equilibrado); impar = 3 puntos (uno suelto).
        drawParityIcon(parent, x, y, is_even) {
            const { fill } = this.getColours();
            const dots = is_even
                ? [
                      [4, 5],
                      [12, 5],
                      [4, 13],
                      [12, 13],
                  ]
                : [
                      [4, 5],
                      [12, 5],
                      [8, 14],
                  ];
            const g = dom.createSvgElement(Svg.G, { transform: `translate(${x},${y})` }, parent);
            dom.createSvgElement(
                Svg.RECT,
                { width: 16, height: 20, rx: 5, fill, 'fill-opacity': 0.18, stroke: fill, 'stroke-opacity': 0.5 },
                g
            );
            dots.forEach(([cx, cy]) =>
                dom.createSvgElement(Svg.CIRCLE, { cx, cy: cy + 0.5, r: 2.4, fill, 'fill-opacity': 0.95 }, g)
            );
        }

        render_() {
            this.clear();
            const group = this.cells_group;
            const selected = this.selected_digit;

            if (this.mode === 'parity') {
                const rows = [
                    { label: localize('Even'), digits: [0, 2, 4, 6, 8], is_even: true },
                    { label: localize('Odd'), digits: [1, 3, 5, 7, 9], is_even: false },
                ];
                rows.forEach((row, r) => {
                    const y = r * (CELL_H + ROW_GAP);
                    this.drawParityIcon(group, 0, y + 1, row.is_even);
                    this.drawCaption(group, 21, y + CELL_H / 2 + 3, row.label.toUpperCase(), 'start');
                    row.digits.forEach((digit, i) => {
                        this.drawCell(group, 62 + i * (CELL_W + GAP), y, digit, {
                            selected: selected === digit,
                            dim: false,
                            interactive: true,
                            filled: row.is_even,
                        });
                    });
                });
                this.size_.width = 62 + 5 * CELL_W + 4 * GAP;
                this.size_.height = 2 * CELL_H + ROW_GAP;
                return;
            }

            const is_threshold = this.mode === 'threshold';
            for (let digit = 0; digit < 10; digit++) {
                const x = digit * (CELL_W + GAP);
                const is_selected = !this.is_dynamic && selected === digit;
                const cell_group = this.drawCell(group, x, 0, digit, {
                    selected: is_selected,
                    dim: this.is_dynamic || !this.isDigitAllowed(digit),
                    interactive: !this.is_dynamic && this.isDigitAllowed(digit),
                    filled: is_threshold && selected !== null && !this.is_dynamic && digit !== selected,
                });
                if (is_threshold && selected !== null && !this.is_dynamic && digit !== selected) {
                    this.drawTriangle(cell_group, CELL_W / 2, CELL_H + 2, digit > selected);
                }
            }
            this.size_.width = 10 * CELL_W + 9 * GAP;
            this.size_.height = CELL_H;

            if (is_threshold) {
                const total = this.size_.width;
                const caption_y = CELL_H + 19;
                this.drawArrow(group, 4, caption_y - 3.5, true);
                this.drawCaption(group, 11, caption_y, localize('Under').toUpperCase(), 'start');
                this.drawCaption(group, total - 11, caption_y, localize('Over').toUpperCase(), 'end');
                this.drawArrow(group, total - 4, caption_y - 3.5, false);
                this.size_.height = CELL_H + CAPTION_H + 8;
            }
        }
    }

    FieldDigitPickerClass = FieldDigitPicker;
    return FieldDigitPicker;
};

// ---------------------------------------------------------------------------------------------
// Utilidades que conectan el selector con un bloque "Trade options" (lógica usada por el bloque).
// ---------------------------------------------------------------------------------------------

const getPredictionTarget = block => block.getInput('PREDICTION')?.connection?.targetBlock() ?? null;

/** Tipos de contrato de dígitos en uso: los de los bloques "Purchase" activos, o los del tipo de operación. */
export const getDigitContractTypesInUse = (block, trade_type) => {
    const all = DIGIT_TRADE_TYPE_CONTRACTS[trade_type] ?? [];
    const purchased = (block.workspace?.getAllBlocks?.(false) ?? [])
        .filter(b => b.type === 'purchase' && !b.disabled && !b.getInheritedDisabled?.())
        .map(b => b.getFieldValue('PURCHASE_LIST'))
        .filter(type => all.includes(type));
    return purchased.length > 0 ? [...new Set(purchased)] : all;
};

/** Rango que acepta el selector: unión de los rangos de los contratos en uso (Over 0-8, Under 1-9...). */
export const getAllowedDigitRange = (block, trade_type) => {
    const ranges = getDigitContractTypesInUse(block, trade_type)
        .map(type => getDigitRange(type))
        .filter(Boolean);
    if (ranges.length === 0) return { min: 0, max: 9 };
    return { min: Math.min(...ranges.map(r => r.min)), max: Math.max(...ranges.map(r => r.max)) };
};

export const removeDigitPicker = block => {
    if (!block.getInput(DIGIT_PICKER_INPUT) && !block.getInput(DIGIT_PICKER_SPACER)) return;
    block.removeInput(DIGIT_PICKER_INPUT, true);
    block.removeInput(DIGIT_PICKER_SPACER, true);
};

/** Guarda el dígito de paridad en el bloque (mutación, así se serializa) y avisa a Blockly para guardar / deshacer. */
export const setParityDigit = (block, digit) => {
    const { Blockly } = window;
    const next = digit === null || digit === undefined ? null : parseDigit(digit);
    if (block.parity_digit === next || (block.parity_digit === undefined && next === null)) return;
    let old_mutation;
    try {
        old_mutation = Blockly.Xml.domToText(block.mutationToDom());
    } catch (e) {
        old_mutation = undefined;
    }
    block.parity_digit = next;
    try {
        if (old_mutation !== undefined) {
            Blockly.Events.fire(
                new Blockly.Events.BlockChange(block, 'mutation', null, old_mutation, Blockly.Xml.domToText(block.mutationToDom()))
            );
        }
    } catch (e) {
        // sin evento: el valor igualmente queda en el bloque y se serializa al guardar
    }
    block.getField(DIGIT_PICKER_FIELD)?.setSelectedDigit(next);
};

const ensureDigitPicker = block => {
    let field = block.getField(DIGIT_PICKER_FIELD);
    if (field) return field;

    const Field = getFieldDigitPickerClass();
    field = new Field(0, undefined, {
        on_select: digit => {
            if (DIGIT_TRADE_TYPE_MODES[block.selected_trade_type] === 'parity') {
                setParityDigit(block, block.parity_digit === digit ? null : digit);
                return;
            }
            const target = getPredictionTarget(block);
            // Solo se escribe si hay un bloque numérico conectado (si es una variable, no se toca).
            if (target?.getField('NUM')) {
                target.setFieldValue(String(digit), 'NUM');
            }
        },
    });
    // El selector siempre va en su propia fila (debajo de duración / inversión / predicción).
    block.appendEndRowInput(DIGIT_PICKER_SPACER);
    block.appendEndRowInput(DIGIT_PICKER_INPUT).appendField(field, DIGIT_PICKER_FIELD);
    return field;
};

/**
 * Crea / actualiza / elimina el selector según el tipo de operación y el valor del input PREDICTION.
 * No emite eventos del workspace (es solo una vista).
 */
export const DIGIT_PICKER_ENABLED = false;

export const refreshDigitPicker = block => {
    if (!block.workspace || block.isInFlyout) return;
    if (!DIGIT_PICKER_ENABLED) {
        // Selector desactivado: la fila de dígitos 0-9 no se muestra nunca. La predicción se elige en el
        // input PREDICTION y Even / Odd en el bloque "Purchase". Se quitan restos de XML antiguos para que
        // no quede un dígito de paridad oculto que cambie Even / Odd sin que el usuario lo vea.
        window.Blockly.Events.disable();
        try {
            removeDigitPicker(block);
            if (block.parity_digit !== null && block.parity_digit !== undefined) block.parity_digit = null;
        } finally {
            window.Blockly.Events.enable();
        }
        return;
    }
    const mode = DIGIT_TRADE_TYPE_MODES[block.selected_trade_type];
    const has_prediction_input = !!block.getInput('PREDICTION');
    const should_show = mode === 'parity' || (!!mode && has_prediction_input);

    window.Blockly.Events.disable();
    try {
        if (!should_show) {
            removeDigitPicker(block);
            return;
        }
        const field = ensureDigitPicker(block);
        field.setMode(mode);

        if (mode === 'parity') {
            field.setSelectedDigit(parseDigit(block.parity_digit));
            return;
        }
        // Fuera de Even/Odd el dígito de paridad no aplica: se descarta para que no se serialice ni se emita.
        if (block.parity_digit !== null && block.parity_digit !== undefined) block.parity_digit = null;

        const { min, max } = getAllowedDigitRange(block, block.selected_trade_type);
        field.setAllowedRange(min, max);

        const target = getPredictionTarget(block);
        const is_numeric_block = !!target?.getField('NUM');
        field.setDynamic(!is_numeric_block);
        field.setSelectedDigit(is_numeric_block ? target.getFieldValue('NUM') : null);
    } finally {
        window.Blockly.Events.enable();
    }
};

/** Mensaje de error / validez de la predicción estática (lo usa el validador del bloque). */
export const isDigitPredictionInvalid = (block, value) => {
    const { selected_trade_type: trade_type } = block;
    if (!DIGIT_TRADE_TYPE_MODES[trade_type] || DIGIT_TRADE_TYPE_MODES[trade_type] === 'parity') return false;

    // Variables / expresiones: no se pueden comprobar sin ejecutar, se validan al iniciar y comprar.
    const text = typeof value === 'string' ? value.trim() : value;
    if (typeof text === 'string' && text !== '' && !/^-?\d+(\.\d+)?$/.test(text)) return false;

    const types = getDigitContractTypesInUse(block, trade_type).filter(t => DIGIT_CONTRACT_RULES[t]?.needs_prediction);
    const ranges = types.map(type => getDigitRange(type));
    const min = Math.min(...ranges.map(r => r.min));
    const max = Math.max(...ranges.map(r => r.max));
    // "5" y "5.0" son el mismo dígito; "5.5", vacío o fuera de rango no lo son.
    const digit = text === '' || text === undefined || text === null ? null : parseDigit(Number(text));
    const is_valid = digit !== null && ranges.some(r => digit >= r.min && digit <= r.max);

    if (!is_valid) {
        block.error_message = localize('Prediction must be a whole digit from {{min}} to {{max}}.', { min, max });
    }
    return !is_valid;
};
