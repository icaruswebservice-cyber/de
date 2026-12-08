const settings = document.getElementById('dpConnection');
const status = document.getElementById('dpConnectionStatus');
const form = document.getElementById('dpConnectionForm');
const input = document.getElementById('dpConnectionCode');
const remove = document.getElementById('dpConnectionRemove');
const submit = form.querySelector('button');
let busy = false;

async function request(action, payload) {
    const response = await fetch('/api/connections/' + action, {
        method: payload ? 'POST' : 'GET',
        headers: payload ? { 'Content-Type': 'application/json' } : {},
        body: payload ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(8000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
}

function showConnection(linked) {
    status.textContent = linked ? 'Conectado con Nequi · conexión de prueba' : 'No conectado con Nequi';
    form.hidden = linked;
    remove.hidden = !linked;
}

async function change(action) {
    if (busy) return;
    busy = submit.disabled = remove.disabled = true;
    try {
        showConnection((await action()).linked);
    } catch (error) {
        status.textContent = error.message;
    } finally {
        busy = submit.disabled = remove.disabled = false;
    }
}

settings.addEventListener('toggle', () => {
    if (settings.open) change(() => request('status'));
});

form.addEventListener('submit', event => {
    event.preventDefault();
    change(async () => {
        const result = await request('redeem', { code: input.value.trim() });
        input.value = '';
        return result;
    });
});

remove.addEventListener('click', () => change(() => request('remove', {})));

setInterval(() => {
    if (settings.open && !document.hidden) change(() => request('status'));
}, 5000);
