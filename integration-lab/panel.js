const role = new URLSearchParams(location.search).get('app');
const get = id => document.getElementById(id);
const access = get('access');
const withdrawal = get('withdrawal');
const codeInput = get('code');
const amountInput = get('amount');
const disconnect = get('disconnect');
const createButton = withdrawal.querySelector('button');
const connection = get('connection');
const feedback = get('feedback');
const storageKey = 'simulation-lab-' + role;
const formatter = new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'medium', timeStyle: 'medium', timeZone: 'America/Bogota',
});
const statuses = {
    pending: 'Pendiente (temporizador en el servidor)',
    available: 'Disponible (pendiente de recepción por el panel)',
    received: 'Recibido por el panel de simulación',
};

let code = '';
let draft;
let socket;
let retry;
let attempts = 0;
let connected = false;
let sending = false;
let linked = false;
let pushPublicKey;
let subscribed = false;
const embedded = window.top !== window;
const acknowledging = new Set();
let movementParentOrigin;
let movementEvents = [];

function publishMovements() {
    if (!movementParentOrigin || !movementEvents.length) return;
    window.parent.postMessage({ type: 'lab-movements', events: movementEvents }, movementParentOrigin);
}

if (role === 'nequi' && embedded) {
    // The server's frame-ancestors policy limits which sites can embed the panel.
    window.addEventListener('message', event => {
        if (event.source !== window.parent || !/^https?:\/\//.test(event.origin) || event.data?.type !== 'lab-movements:subscribe') return;
        movementParentOrigin = event.origin;
        publishMovements();
    });
}

function recall(key) {
    try { return sessionStorage.getItem(storageKey + key); } catch { return null; }
}

function remember(key, value) {
    try {
        if (value === null) sessionStorage.removeItem(storageKey + key);
        else sessionStorage.setItem(storageKey + key, value);
    } catch { /* Storage may be restricted in embedded contexts. */ }
}

function updateControls() {
    access.hidden = Boolean(code);
    disconnect.hidden = !code;
    withdrawal.hidden = role !== 'deriv' || !code;
    createButton.disabled = !connected || !linked || sending;
    get('pairing').hidden = !connected;
    get('pair-status').textContent = linked
        ? (role === 'nequi' ? 'Conectado con Deriv (simulación)' : 'Conectado con Nequi (simulación)')
        : (role === 'nequi' ? 'No conectado con Deriv' : 'No conectado con Nequi');
    get('redeem-link').hidden = linked || role !== 'deriv';
    get('issue-link').hidden = linked || role !== 'nequi';
    get('unlink').hidden = !linked;
    if (linked || !connected) get('issued-link').textContent = '';
    const pushAvailable = connected && linked && role === 'nequi' && Boolean(pushPublicKey);
    get('notifications').hidden = !pushAvailable;
    get('open-push').hidden = !embedded;
    get('enable-push').hidden = embedded || subscribed;
    get('disable-push').hidden = embedded || !subscribed;
    amountInput.readOnly = Boolean(draft);
}

async function api(path, payload) {
    const headers = { Authorization: 'Bearer ' + code, 'X-Lab-Role': role };
    if (payload) headers['Content-Type'] = 'application/json';
    const response = await fetch(new URL(path, location.href), {
        method: payload ? 'POST' : 'GET',
        headers,
        body: payload ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(10_000),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
    return result;
}

function render(events) {
    get('empty').hidden = events.length !== 0;
    get('events').replaceChildren(...events.map(event => {
        const item = document.createElement('li');
        item.id = 'event-' + event.id;
        const heading = document.createElement('strong');
        heading.textContent = 'Simulación · USD ' + event.amount;
        const details = document.createElement('dl');
        const estimate = event.estimate;
        const calculation = !estimate ? [] : [
            ['Comisión simulada (15 %)', 'USD ' + estimate.feeUsd],
            ['Neto simulado', 'USD ' + estimate.netUsd],
            ['Tasa de prueba', estimate.usdCopRate ? 'COP ' + estimate.usdCopRate + ' por USD' : 'Sin tasa configurada'],
            ['Total estimado', estimate.estimatedCop === null ? 'Sin conversión' :
                'COP ' + new Intl.NumberFormat('es-CO').format(estimate.estimatedCop)],
        ];
        for (const [label, value] of [
            ...calculation,
            ['Identificador', event.id], ['Estado', statuses[event.status]],
            ['Creación', formatter.format(new Date(event.createdAt))],
            ['Programación', formatter.format(new Date(event.scheduledAt))],
            ['Recepción', event.receivedAt ? formatter.format(new Date(event.receivedAt)) : 'Pendiente'],
        ]) {
            const term = document.createElement('dt');
            const description = document.createElement('dd');
            term.textContent = label;
            description.textContent = value;
            details.append(term, description);
        }
        item.append(heading, details);
        return item;
    }));
    if (location.hash.startsWith('#event-')) get(location.hash.slice(1))?.scrollIntoView();
}

async function confirm(event) {
    if (acknowledging.has(event.id)) return;
    acknowledging.add(event.id);
    const current = socket;
    try {
        await api('./api/events/' + encodeURIComponent(event.id) + '/ack', {});
    } catch {
        // A fresh snapshot retries any acknowledgement that did not commit.
        if (socket === current) current.close();
    } finally {
        acknowledging.delete(event.id);
    }
}

function connect() {
    if (!code || socket) return;
    clearTimeout(retry);
    connection.textContent = 'Conectando…';
    const url = new URL('./ws', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const current = new WebSocket(url);
    socket = current;
    current.addEventListener('open', () => current.send(JSON.stringify({ role, code })));
    current.addEventListener('message', message => {
        if (socket !== current) return;
        const snapshot = JSON.parse(message.data);
        if (snapshot.type !== 'snapshot') return;
        connected = true;
        if (!snapshot.linked) {
            subscribed = false;
            remember('-push', null);
        }
        linked = snapshot.linked;
        pushPublicKey = snapshot.pushPublicKey;
        attempts = 0;
        connection.textContent = `Conectado · Deriv: ${snapshot.presence.deriv} · Nequi: ${snapshot.presence.nequi}`;
        render(snapshot.events);
        updateControls();
        if (role === 'nequi') {
            movementEvents = snapshot.events
                .filter(event => event.mode === 'simulation' && ['available', 'received'].includes(event.status))
                .map(event => ({
                    id: event.id,
                    createdAt: event.createdAt,
                    amount: event.estimate.estimatedCop ?? Number(event.estimate.netUsd),
                    currency: event.estimate.estimatedCop === null ? 'USD' : 'COP',
                }));
            publishMovements();
            for (const event of snapshot.events) if (event.status === 'available') confirm(event);
        }
    });
    current.addEventListener('close', event => {
        if (socket !== current) return;
        socket = undefined;
        connected = false;
        movementEvents = [];
        if (event.code === 1008) {
            code = '';
            remember('-code', null);
            connection.textContent = 'Código inválido o sesión rechazada';
        } else {
            connection.textContent = 'Sin conexión · Reintentando…';
            retry = setTimeout(connect, Math.min(15_000, 500 * 2 ** attempts++));
        }
        updateControls();
    });
}

async function configurePush(enable) {
    if (!('Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window)) {
        throw new Error('Este navegador no admite avisos push en este contexto.');
    }
    if (enable && await Notification.requestPermission() !== 'granted') {
        throw new Error('Permite los avisos en la configuración del navegador.');
    }
    await navigator.serviceWorker.register('./push-worker.js');
    const { pushManager } = await navigator.serviceWorker.ready;
    let subscription = await pushManager.getSubscription();
    if (enable) {
        const encoded = pushPublicKey.replace(/-/g, '+').replace(/_/g, '/');
        const applicationServerKey = Uint8Array.from(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')), char => char.charCodeAt(0));
        subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
        await api('./api/push/subscribe', subscription.toJSON());
    } else if (subscription) {
        await api('./api/push/unsubscribe', { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
    }
    subscribed = enable;
    remember('-push', enable ? 'on' : null);
    updateControls();
    feedback.textContent = enable ? 'Avisos push de simulación activados en este dispositivo.' : 'Avisos push desactivados.';
}

if (role === 'deriv' || role === 'nequi') {
    get('title').textContent += role === 'deriv' ? ' · Deriv' : ' · Nequi';
    code = recall('-code') ?? '';
    subscribed = recall('-push') === 'on';
    get('open-push').href = new URL('./panel?app=nequi', location.href);
    try { draft = JSON.parse(recall('-draft')); } catch { /* Ignore invalid local data. */ }
    if (draft) amountInput.value = draft.amount;
    updateControls();
    connect();
    window.addEventListener('online', connect);
    access.addEventListener('submit', event => {
        event.preventDefault();
        code = codeInput.value;
        codeInput.value = '';
        remember('-code', code);
        updateControls();
        connect();
    });
    disconnect.addEventListener('click', () => {
        const current = socket;
        socket = undefined;
        current?.close();
        clearTimeout(retry);
        code = '';
        connected = false;
        movementEvents = [];
        remember('-code', null);
        connection.textContent = 'Desconectado';
        render([]);
        updateControls();
    });
    get('issue-link').addEventListener('click', async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
            const result = await api('./api/link/code', {});
            if (!linked) get('issued-link').textContent = result.code + ' · vence a las ' + formatter.format(new Date(result.expiresAt));
        } catch (error) {
            feedback.textContent = error.message;
        } finally {
            button.disabled = false;
        }
    });
    get('redeem-link').addEventListener('submit', async event => {
        event.preventDefault();
        try {
            await api('./api/link/redeem', { code: get('link-code').value });
            get('link-code').value = '';
            feedback.textContent = 'Paneles de prueba vinculados.';
        } catch (error) {
            feedback.textContent = error.message;
        }
    });
    get('unlink').addEventListener('click', async () => {
        try {
            await api('./api/link/remove', {});
            remember('-push', null);
            feedback.textContent = 'Paneles desvinculados. Avisos desactivados.';
        } catch (error) {
            feedback.textContent = error.message;
        }
    });
    for (const enable of [true, false]) {
        get(enable ? 'enable-push' : 'disable-push').addEventListener('click', async event => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
                await configurePush(enable);
            } catch (error) {
                feedback.textContent = error.message;
            } finally {
                button.disabled = false;
            }
        });
    }
    withdrawal.addEventListener('submit', async event => {
        event.preventDefault();
        if (sending || !connected || !linked) return;
        const normalized = amountInput.value.trim().replace(',', '.');
        if (!/^(0|[1-9]\d{0,5})(\.\d{1,2})?$/.test(normalized) || Number(normalized) <= 0) {
            feedback.textContent = 'Ingresa un importe positivo de hasta seis dígitos y dos decimales.';
            return;
        }
        if (!draft) {
            draft = { requestId: crypto.randomUUID(), amount: Number(normalized).toFixed(2), mode: 'simulation' };
            remember('-draft', JSON.stringify(draft));
        }
        sending = true;
        updateControls();
        try {
            const result = await api('./api/events', draft);
            draft = undefined;
            remember('-draft', null);
            amountInput.value = '';
            feedback.textContent = 'Simulación registrada. Programada para ' + formatter.format(new Date(result.scheduledAt)) + '.';
        } catch (error) {
            feedback.textContent = error.status ? error.message : 'Respuesta pendiente. Vuelve a enviar para recuperar la misma simulación.';
        } finally {
            sending = false;
            updateControls();
        }
    });
} else {
    access.hidden = true;
    connection.textContent = 'Abre el laboratorio desde el panel de una de las dos aplicaciones.';
}
