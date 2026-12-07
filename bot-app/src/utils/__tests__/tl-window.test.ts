/**
 * Pruebas del sistema de ventanas de TradeLab Bot (tl-window-core.js + tl-window.ts)
 * y del flujo asíncrono del bloque "Request an input" dentro de JS-Interpreter.
 */
import JSInterpreter from '@deriv/js-interpreter';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore - módulo UMD en JavaScript plano
import core from '../../../public/assets/sim/js/tl-window-core.js';
import { closeAllWindows, REQUEST_INPUT_FN, requestRuntimeInput, requestValue } from '../tl-window';

const KEY = 'tradelab-window-settings';
const flush = () => new Promise(r => setTimeout(r, 0));
const setConfig = (cfg: Record<string, unknown>) => localStorage.setItem(KEY, JSON.stringify(cfg));
const click = (sel: string) => (document.querySelector(sel) as HTMLElement).click();
const type = (value: string) => {
    const input = document.querySelector('.tlw-input') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
};

beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    closeAllWindows();
});

describe('configuración', () => {
    it('usa valores predeterminados y normaliza datos inválidos', () => {
        expect(core.load().appName).toBe('TradeLab Bot');
        const n = core.normalize({ primaryColor: 'rojo', borderRadius: 99, style: 'xx', title: 'Hola', mobileEnabled: 0 });
        expect(n.primaryColor).toBe(core.DEFAULTS.primaryColor);
        expect(n.borderRadius).toBe(32);
        expect(n.style).toBe('android');
        expect(n.title).toBe('Hola');
        expect(n.mobileEnabled).toBe(false);
    });

    it('persiste en localStorage, restaura y emite el evento de actualización', () => {
        const listener = jest.fn();
        window.addEventListener(core.UPDATE_EVENT, listener);
        expect(core.save({ title: 'Editar', primaryColor: '#123456' }).ok).toBe(true);
        expect(JSON.parse(localStorage.getItem(KEY) as string).title).toBe('Editar');
        expect(core.load().primaryColor).toBe('#123456');
        core.reset();
        expect(localStorage.getItem(KEY)).toBeNull();
        expect(core.load().title).toBe(core.DEFAULTS.title);
        expect(listener).toHaveBeenCalledTimes(2);
        window.removeEventListener(core.UPDATE_EVENT, listener);
    });

    it('valida números enteros, decimales (con coma) y texto', () => {
        expect(core.checkValue('decimal', '1,5')).toEqual({ ok: true, value: '1.5' });
        expect(core.checkValue('decimal', '-0.35')).toEqual({ ok: true, value: '-0.35' });
        expect(core.checkValue('decimal', 'abc').ok).toBe(false);
        expect(core.checkValue('number', '12')).toEqual({ ok: true, value: '12' });
        expect(core.checkValue('number', '1.2').ok).toBe(false);
        expect(core.checkValue('text', ' hola ')).toEqual({ ok: true, value: ' hola ' });
    });

    it('los nombres siempre son texto y el modo forzado se respeta', () => {
        expect(core.effectiveType({ inputMode: 'number' }, 'text', 'name')).toBe('text');
        expect(core.effectiveType({ inputMode: 'auto' }, 'decimal', 'value')).toBe('decimal');
        expect(core.effectiveType({ inputMode: 'number' }, 'decimal', 'value')).toBe('number');
    });

    it('resuelve el dispositivo según la configuración', () => {
        expect(core.resolveDevice(core.normalize({ deviceMode: 'mobile' }))).toBe('mobile');
        expect(core.resolveDevice(core.normalize({ deviceMode: 'desktop' }))).toBe('desktop');
        expect(core.useMobileDialog(core.normalize({ deviceMode: 'mobile', mobileEnabled: false }))).toBe(false);
    });
});

describe('ventana personalizada (móvil)', () => {
    beforeEach(() => setConfig({ deviceMode: 'mobile', animations: false, title: 'Cambiar stake', okText: 'Listo' }));

    it('muestra la configuración y devuelve el valor validado', async () => {
        const p = requestValue({ defaultValue: '1', inputType: 'decimal' });
        expect(document.querySelector('.tlw-title')?.textContent).toBe('Cambiar stake');
        expect(document.querySelector('.tlw-btn-ok')?.textContent).toBe('Listo');
        expect(document.querySelector('.tlw-input')?.getAttribute('inputmode')).toBe('decimal');
        type('2,75');
        click('.tlw-btn-ok');
        await expect(p).resolves.toBe('2.75');
        expect(document.querySelector('.tlw-overlay')).toBeNull();
        expect(document.querySelector('.tlw-toast')?.textContent).toBe(core.DEFAULTS.successMessage);
    });

    it('no guarda un valor inválido y muestra el mensaje de validación', async () => {
        const p = requestValue({ defaultValue: '1', inputType: 'decimal', validate: v => Number(v) <= 10 || 'Máximo 10' });
        type('xyz');
        click('.tlw-btn-ok');
        expect(document.querySelector('.tlw-err')?.textContent).toBe(core.DEFAULTS.validationMessage);
        type('50');
        click('.tlw-btn-ok');
        expect(document.querySelector('.tlw-err')?.textContent).toBe('Máximo 10');
        click('.tlw-btn-cancel');
        await expect(p).resolves.toBeNull();
    });

    it('el botón ± cambia el signo para teclados sin signo menos', async () => {
        const p = requestValue({ defaultValue: '3', inputType: 'decimal' });
        click('.tlw-sign');
        click('.tlw-btn-ok');
        await expect(p).resolves.toBe('-3');
    });

    it('pregunta antes de descartar cuando está configurado', async () => {
        setConfig({ deviceMode: 'mobile', animations: false, cancelBehavior: 'ask' });
        const p = requestValue({ defaultValue: 'a', inputType: 'text' });
        type('b');
        click('.tlw-btn-cancel');
        expect(document.querySelector('.tlw-discard.tlw-show')).not.toBeNull();
        click('.tlw-discard .tlw-btn-ok');
        await expect(p).resolves.toBeNull();
    });
});

describe('edición integrada (escritorio)', () => {
    beforeEach(() => setConfig({ deviceMode: 'desktop', animations: false }));

    it('usa la barra acoplada, sin overlay ni ventanas nativas', async () => {
        const nativePrompt = jest.spyOn(window, 'prompt').mockImplementation(() => null);
        const p = requestValue({ message: 'Nombre:', inputType: 'text', inputKind: 'name' });
        expect(document.querySelector('.tlw-inline')).not.toBeNull();
        expect(document.querySelector('.tlw-overlay')).toBeNull();
        type('mi_var');
        click('.tlw-inline .tlw-btn-ok');
        await expect(p).resolves.toBe('mi_var');
        expect(nativePrompt).not.toHaveBeenCalled();
    });
});

describe('bloque "Request an input" en el intérprete', () => {
    // Igual que createAsync en services/tradeEngine/utils/interpreter.js.
    const run = (code: string) =>
        new Promise(resolve => {
            let interpreter: any;
            const loop = () => {
                if (!interpreter.run()) resolve(interpreter.pseudoToNative(interpreter.value));
            };
            interpreter = new JSInterpreter(code, (js: any, scope: any) => {
                const fn = (msg: any, t: any, callback: (v: unknown) => void) => {
                    requestRuntimeInput(js.pseudoToNative(msg), js.pseudoToNative(t)).then(v => {
                        callback(js.nativeToPseudo(v));
                        loop();
                    });
                };
                js.setProperty(scope, REQUEST_INPUT_FN, js.createAsyncFunction(fn));
            });
            loop();
        });

    it('pausa la estrategia y entrega el número al bloque', async () => {
        setConfig({ deviceMode: 'mobile', animations: false });
        const result = run(`var stake = ${REQUEST_INPUT_FN}('¿Stake?', 'NUMBER'); stake * 2;`);
        await flush();
        expect(document.querySelector('.tlw-msg')?.textContent).toBe('¿Stake?');
        type('1.25');
        click('.tlw-btn-ok');
        await expect(result).resolves.toBe(2.5);
    });

    it('TEXT devuelve null al cancelar y NUMBER devuelve NaN (como window.prompt)', async () => {
        setConfig({ deviceMode: 'desktop', animations: false });
        const text = run(`${REQUEST_INPUT_FN}('Texto', 'TEXT') === null;`);
        await flush();
        click('.tlw-inline .tlw-btn-cancel');
        await expect(text).resolves.toBe(true);
        const num = run(`isNaN(${REQUEST_INPUT_FN}('Número', 'NUMBER'));`);
        await flush();
        closeAllWindows('runtime');
        await expect(num).resolves.toBe(true);
    });
});
