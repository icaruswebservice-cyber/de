export function usesMobileEditor() {
    return matchMedia('(pointer: coarse) and (hover: none)').matches;
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function button(text, className, type = 'button') {
    const node = element('button', className, text);
    node.type = type;
    return node;
}

function numericText(value, mode) {
    if (mode === 'text') return value;
    const pattern = mode === 'integer' ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/i;
    const normalized = value.trim().replace(',', '.');
    return pattern.test(value.trim()) && Number.isFinite(Number(normalized)) ? normalized : null;
}

// Textos personalizables desde el panel de la campana (vacío = texto original).
export const TEXT_KEYS = {
    botResultTitle: 'tradelab-bot-alert-title',
    botResultButton: 'tradelab-bot-alert-button',
    changeValueTitle: 'tradelab-change-value-title',
};

function customText(key, fallback) {
    try {
        const text = (localStorage.getItem(key) || '').trim();
        return text || fallback;
    } catch {
        return fallback;
    }
}

let editorId = 0;

function buildEditor(request, modal, onFinish) {
    const { message, value = '', kind = 'text', action = 'input', commit } = request;
    const editing = action === 'input';
    const mobileInput = editing && modal;
    const botResult = request.variant === 'bot-result';
    const form = element('form', 'tl-editor-card');
    if (mobileInput) form.classList.add('tl-editor-card--mobile-input');
    if (botResult) form.classList.add('tl-editor-card--bot-result');
    const titleText = botResult
        ? customText(TEXT_KEYS.botResultTitle, 'bot.deriv.me dice')
        : request.variant === 'change-value' && mobileInput
            ? customText(TEXT_KEYS.changeValueTitle, 'bot.deriv.me says')
            : mobileInput ? 'bot.deriv.me says' : request.title || 'Editar valor';
    const title = element('strong', 'tl-editor-title', titleText);
    title.id = 'tl-editor-title-' + ++editorId;
    form.append(title);
    form.setAttribute('aria-labelledby', title.id);

    const prompt = element(editing ? 'label' : 'p', 'tl-editor-message', message);
    form.append(prompt);

    const mode = kind === 'integer' || kind === 'decimal' ? kind : 'text';
    const input = element('input', 'tl-editor-input');
    const feedback = element('p', 'tl-editor-error');
    feedback.id = title.id + '-error';
    feedback.setAttribute('role', 'alert');
    if (editing) {
        input.type = 'text';
        input.inputMode = { integer: 'numeric', decimal: 'decimal', text: 'text' }[mode];
        input.autocomplete = 'off';
        input.value = value;
        input.id = title.id + '-input';
        prompt.htmlFor = input.id;
        form.append(input);
        input.setAttribute('aria-describedby', feedback.id);
        form.append(feedback);
    }

    const actions = element('div', 'tl-editor-actions');
    if (action !== 'notice') {
        const cancel = button('Cancelar', 'tl-editor-cancel');
        cancel.addEventListener('click', () => onFinish(null));
        actions.append(cancel);
    }
    const acceptText = botResult ? customText(TEXT_KEYS.botResultButton, 'Aceptar') : mobileInput ? 'OK' : 'Aceptar';
    const accept = button(acceptText, 'tl-editor-accept', 'submit');
    actions.append(accept);
    form.append(actions);
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!editing) {
            onFinish(true);
            return;
        }
        const result = numericText(input.value, mode);
        if (result === null || (kind === 'name' && !result.trim()) || (commit && !commit(result))) {
            feedback.textContent = 'Ingresa un valor válido.';
            input.setAttribute('aria-invalid', 'true');
            input.focus();
            return;
        }
        onFinish(result);
    });
    input.addEventListener('input', () => {
        feedback.textContent = '';
        input.removeAttribute('aria-invalid');
    });
    return { form, control: editing ? input : accept };
}

function animateEditor(node, leaving = false) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !node.animate) return;
    return node.animate([
        { opacity: 0, transform: 'translateY(8px) scale(.98)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' },
    ], { duration: leaving ? 120 : 180, easing: 'ease-out', direction: leaving ? 'reverse' : 'normal', fill: 'both' });
}

let activeEditor;
let feedbackTimeout;

export function requestEditor(request) {
    const { signal, action = 'input' } = request;
    if (signal?.aborted) return Promise.resolve(null);
    const host = document.getElementById('tl-builder-editor');
    // El resultado del bot sale siempre como ventana (móvil y PC), igual que el aviso nativo.
    const modal = (usesMobileEditor() || request.variant === 'bot-result') &&
        typeof HTMLDialogElement.prototype.showModal === 'function';
    if (activeEditor?.signal && !activeEditor.closing && !signal) {
        activeEditor.control.focus();
        return Promise.resolve(null);
    }
    activeEditor?.abort();
    const previousFocus = document.activeElement;

    return new Promise(resolve => {
        const wrapper = element(modal ? 'dialog' : 'section', modal ? 'tl-editor-dialog' : 'tl-editor-inline');
        let remove;
        function finish(result, immediate = false) {
            if (remove) {
                if (immediate) remove();
                return;
            }
            wrapper.inert = true;
            if (activeEditor?.abort === abort) activeEditor.closing = true;
            let removed = false;
            remove = () => {
                if (removed) return;
                removed = true;
                if (activeEditor?.abort === abort) activeEditor = undefined;
                signal?.removeEventListener('abort', abort);
                wrapper.remove();
                if (document.activeElement === document.body && previousFocus?.isConnected) previousFocus.focus?.();
                if (action === 'input' && result !== null && host?.isConnected) {
                    const status = host.querySelector('[role="status"]');
                    if (status) {
                        status.textContent = 'Valor guardado.';
                        clearTimeout(feedbackTimeout);
                        feedbackTimeout = setTimeout(() => { status.textContent = ''; }, 3200);
                    }
                }
                resolve(result);
            };
            const animation = !immediate && modal && animateEditor(form, true);
            if (animation) animation.finished.then(remove, remove);
            else remove();
        }
        function abort() { finish(null, true); }

        const { form, control } = buildEditor(request, modal, finish);
        activeEditor = { abort, control, signal };
        signal?.addEventListener('abort', abort, { once: true });
        wrapper.append(form);
        if (modal) {
            wrapper.dataset.position = request.position || 'center';
            wrapper.setAttribute('aria-labelledby', form.getAttribute('aria-labelledby'));
            wrapper.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
            wrapper.addEventListener('click', event => {
                if (event.target === wrapper) finish(null);
            });
            document.body.append(wrapper);
            wrapper.showModal();
            animateEditor(form);
        } else {
            wrapper.addEventListener('keydown', event => {
                if (event.key === 'Escape') {
                    event.stopPropagation();
                    finish(null);
                }
            });
            (host || document.body).append(wrapper);
            wrapper.scrollIntoView?.({ block: 'nearest' });
        }
        control.focus();
        control.select?.();
    });
}
