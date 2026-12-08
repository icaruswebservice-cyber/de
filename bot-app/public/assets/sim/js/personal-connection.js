const status = document.getElementById('dpConnectionStatus');
const form = document.getElementById('dpConnectionForm');
const input = document.getElementById('dpConnectionCode');
const icon = document.getElementById('dpConnectionIcon');
const remove = document.getElementById('dpConnectionRemove');
const retry = document.getElementById('dpConnectionRetry');
const fullCode = /^CON-[A-Za-z0-9_-]{16}\.[a-z0-9]{1,10}\.[A-Za-z0-9_-]{22}$/;
let changing = false;
let refreshing = false;
let refreshVersion = 0;

async function request(action, payload) {
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 8000);
    try {
        const response = await fetch('/api/connections/' + action, {
            method: payload ? 'POST' : 'GET',
            headers: payload ? { 'Content-Type': 'application/json' } : {},
            body: payload ? JSON.stringify(payload) : undefined,
            cache: 'no-store',
            signal: controller.signal,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        return result;
    } catch (error) {
        if (error.name === 'AbortError' || error instanceof TypeError || error instanceof SyntaxError) {
            throw new Error('No se pudo consultar la conexión. Inténtalo de nuevo.');
        }
        throw error;
    } finally {
        clearTimeout(deadline);
    }
}

function showConnection(linked) {
    status.classList.remove('error');
    retry.hidden = true;
    status.textContent = linked ? 'Conectado' : 'No conectado con Nequi';
    form.hidden = linked;
    if (linked) input.value = '';
    icon.hidden = remove.hidden = !linked;
}

function showError(error) {
    status.classList.add('error');
    status.textContent = error.message;
}

async function refresh() {
    if (changing || refreshing) return;
    refreshing = retry.disabled = true;
    const version = ++refreshVersion;
    try {
        const { linked } = await request('status');
        if (version === refreshVersion) showConnection(linked);
    } catch (error) {
        if (version === refreshVersion) {
            showError(error);
            retry.hidden = false;
        }
    } finally {
        refreshing = retry.disabled = false;
    }
}

async function change(action) {
    if (changing) return;
    ++refreshVersion;
    changing = input.readOnly = remove.disabled = true;
    try {
        showConnection((await action()).linked);
    } catch (error) {
        showError(error);
    } finally {
        changing = input.readOnly = remove.disabled = false;
    }
}

function redeem() {
    const code = input.value.trim();
    if (!fullCode.test(code)) return;
    return change(async () => {
        status.classList.remove('error');
        status.textContent = 'Guardando conexión…';
        const result = await request('redeem', { code });
        input.value = '';
        return result;
    });
}

input.addEventListener('input', redeem);
form.addEventListener('submit', event => {
    event.preventDefault();
    redeem();
});
remove.addEventListener('click', () => change(() => request('remove', {})));
retry.addEventListener('click', refresh);

window.addEventListener('pageshow', event => {
    if (event.persisted) refresh();
});

function refreshWhenVisible() {
    if (!document.hidden && !input.value) refresh();
}

document.addEventListener('visibilitychange', refreshWhenVisible);
refresh();
setInterval(refreshWhenVisible, 5000);
