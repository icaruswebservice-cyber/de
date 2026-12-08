const settings = document.getElementById('dpLabLink');
const status = document.getElementById('dpLabStatus');
const form = document.getElementById('dpLabForm');
const input = document.getElementById('dpLabCode');
const submit = form.querySelector('button');

async function request(path, payload) {
    const response = await fetch('/integration-lab/api/link/' + path, {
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
    status.textContent = linked ? 'Conectado con Nequi (simulación)' : 'No conectado con Nequi';
    form.hidden = linked;
}

settings.addEventListener('toggle', async () => {
    if (!settings.open) return;
    form.hidden = true;
    status.textContent = 'Consultando la conexión de prueba…';
    try {
        showConnection((await request('status')).linked);
    } catch (error) {
        status.textContent = error.message;
    }
});

form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
        showConnection((await request('redeem', { code: input.value.trim() })).linked);
        input.value = '';
    } catch (error) {
        status.textContent = error.message;
    } finally {
        submit.disabled = false;
    }
});
