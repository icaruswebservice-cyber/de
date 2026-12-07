/**
 * Puente entre el Bot Builder y el sistema de ventanas de TradeLab Bot
 * (public/assets/sim/js/tl-window-core.js, el mismo archivo que usa el panel
 * de la campanita, así la vista previa y la ventana real son idénticas).
 *
 * Reglas:
 *  - Móvil (y ventanas personalizadas activadas): diálogo propio tipo Android.
 *  - Escritorio: edición integrada (barra acoplada, sin overlay ni popups).
 *  - Nunca se usa window.prompt / window.alert / window.confirm.
 */
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore - módulo UMD en JavaScript plano
import TLWindowCore from '../../public/assets/sim/js/tl-window-core.js';

export type TLInputType = 'text' | 'number' | 'decimal';

export type TLRequestOptions = {
    title?: string;
    message?: string;
    defaultValue?: string;
    inputType?: TLInputType;
    /** 'name' para nombres de variables/parámetros (siempre texto). */
    inputKind?: 'value' | 'name';
    allowNegative?: boolean;
    validate?: (value: string) => true | string | false | undefined;
    successToast?: boolean;
    /** Grupo para poder cerrarlas juntas (p. ej. 'runtime' al detener el bot). */
    group?: string;
};

type TLCore = {
    load: () => Record<string, unknown>;
    useMobileDialog: (cfg?: Record<string, unknown>) => boolean;
    resolveDevice: (cfg?: Record<string, unknown>) => 'mobile' | 'desktop';
    open: (opts: Record<string, unknown>) => Promise<unknown>;
    openInline: (opts: Record<string, unknown>) => Promise<unknown>;
    closeAll: (group?: string) => void;
};

const core = TLWindowCore as TLCore;

/** Función que el intérprete expone para el bloque "Request an input" (text_prompt_ext.js). */
export const REQUEST_INPUT_FN = '__tlRequestInput';

export const tlWindowCore = core;

/** Contenedor del Bot Builder donde se acopla la barra de edición en escritorio. */
const getInlineHost = (): HTMLElement | null => {
    const scratch = document.getElementById('scratch_div');
    const host = scratch?.parentElement ?? null;
    if (!host) return null;
    if (window.getComputedStyle(host).position === 'static') host.style.position = 'relative';
    return host;
};

/** true si en este dispositivo se usa la ventana personalizada (móvil). */
export const shouldUseMobileDialog = (): boolean => core.useMobileDialog(core.load());

const show = (kind: 'prompt' | 'alert' | 'confirm', options: TLRequestOptions) => {
    const opts = { ...options, kind };
    if (shouldUseMobileDialog()) return core.open(opts);
    return core.openInline({ ...opts, host: getInlineHost() });
};

/** Pide un valor. Resuelve con el texto validado o null si se cancela (el valor anterior se mantiene). */
export const requestValue = (options: TLRequestOptions = {}): Promise<string | null> =>
    show('prompt', options) as Promise<string | null>;

/** Mensaje informativo con botón Aceptar. */
export const requestAlert = (message?: unknown, group?: string): Promise<void> =>
    show('alert', { title: '', message: message === undefined ? '' : String(message), group }) as Promise<void>;

/** Confirmación Aceptar / Cancelar. */
export const requestConfirm = (message?: unknown): Promise<boolean> =>
    show('confirm', { title: '', message: message === undefined ? '' : String(message) }).then(Boolean);

/** Cancela las ventanas o barras abiertas (de un grupo, o todas). */
export const closeAllWindows = (group?: string): void => core.closeAll(group);

/**
 * Solicitud de datos en tiempo de ejecución (bloque "Request an input").
 * TEXT → string | null (como window.prompt); NUMBER → parseFloat del valor (NaN si se cancela).
 */
export const requestRuntimeInput = async (message?: unknown, type: 'TEXT' | 'NUMBER' = 'TEXT') => {
    const is_number = type === 'NUMBER';
    const value = await requestValue({
        message: message === undefined || message === null ? '' : String(message),
        inputType: is_number ? 'decimal' : 'text',
        inputKind: 'value',
        successToast: false,
        group: 'runtime',
    });
    return is_number ? parseFloat(value as string) : value;
};
