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
const acknowledging = new Set();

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
    createButton.disabled = !connected || sending;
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
        const heading = document.createElement('strong');
        heading.textContent = 'Simulación · USD ' + event.amount;
        const details = document.createElement('dl');
        for (const [label, value] of [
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
        attempts = 0;
        connection.textContent = `Conectado · Deriv: ${snapshot.presence.deriv} · Nequi: ${snapshot.presence.nequi}`;
        render(snapshot.events);
        updateControls();
        if (role === 'nequi') {
            for (const event of snapshot.events) if (event.status === 'available') confirm(event);
        }
    });
    current.addEventListener('close', event => {
        if (socket !== current) return;
        socket = undefined;
        connected = false;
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

if (role === 'deriv' || role === 'nequi') {
    get('title').textContent += role === 'deriv' ? ' · Deriv' : ' · Nequi';
    code = recall('-code') ?? '';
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
        remember('-code', null);
        connection.textContent = 'Desconectado';
        render([]);
        updateControls();
    });
    withdrawal.addEventListener('submit', async event => {
        event.preventDefault();
        if (sending || !connected) return;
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
