'use strict';

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');

const CODE_TTL_MS = 5 * 60_000;
const WITHDRAWAL_DELAY_MS = 4 * 60_000;
const ACTIVITY_PAGE_SIZE = 50;
const PREFIX = '/api/connections/';
const BROWSER_ACTIONS = new Set(['device/code', 'device/status', 'device/remove', 'device/activity']);

function parseTestWithdrawal(input) {
    if (input?.mode !== 'simulation' || typeof input.requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId) ||
        (input.nequiNumber != null && (typeof input.nequiNumber !== 'string' || !/^\d{10}$/.test(input.nequiNumber))) ||
        typeof input.amount !== 'string' || !/^(?:[1-9]\d{0,2}\.\d{2}|1000\.00)$/.test(input.amount)) return null;
    return { requestId: input.requestId.toLowerCase(), amountCents: Number(input.amount.replace('.', '')), nequiNumber: input.nequiNumber ?? null };
}

function readTestExchangeRate() {
    const rate = process.env.TEST_USD_COP_RATE?.trim() || '4000';
    return /^(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/.test(rate) && Number(rate) > 0 ? rate : null;
}

function displayWithdrawal({ requestId, amountCents, requestedAt, availableAt, usdCopRate, nequiNumber = null }) {
    const feeCents = Math.floor((amountCents * 15 + 50) / 100);
    const netCents = amountCents - feeCents;
    let estimatedCop = null;
    if (usdCopRate) {
        const [whole, fraction = ''] = usdCopRate.split('.');
        const rateMicros = BigInt(whole + fraction.padEnd(6, '0'));
        estimatedCop = Number((BigInt(netCents) * rateMicros + 50_000_000n) / 100_000_000n);
    }
    return { reference: 'PRUEBA-' + requestId, currency: 'USD', grossCents: amountCents,
        feeCents, netCents, nequiNumber, usdCopRate: usdCopRate ? Number(usdCopRate) : null, estimatedCop,
        requestedAt: new Date(requestedAt).toISOString(), availableAt: new Date(availableAt).toISOString() };
}

function activityCursor(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{1,15}):([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(value);
    return match ? { availableAt: Number(match[1]), requestId: match[2] } : null;
}

function activityPage(rows) {
    const page = rows.slice(0, ACTIVITY_PAGE_SIZE);
    const last = page.at(-1);
    return {
        records: page.map(displayWithdrawal),
        nextCursor: rows.length > ACTIVITY_PAGE_SIZE ? `${new Date(last.availableAt).getTime()}:${last.requestId}` : null,
    };
}

function createConnectionTokens(secret) {
    const signature = (scope, value) => createHmac('sha256', secret)
        .update('test-connection:' + scope + ':' + value).digest().subarray(0, 16).toString('base64url');
    function valid(scope, value, mac) {
        const received = Buffer.from(mac);
        const expected = Buffer.from(signature(scope, value));
        return received.length === expected.length && timingSafeEqual(received, expected);
    }

    return {
        issue(now = Date.now()) {
            const id = randomBytes(12).toString('base64url');
            const expiresAt = now + CODE_TTL_MS;
            const claim = id + '.' + expiresAt.toString(36);
            return {
                code: 'CON-' + claim + '.' + signature('claim', claim),
                deviceKey: id + '.' + signature('device', id),
                expiresAt,
            };
        },
        claim(code, now = Date.now()) {
            if (typeof code !== 'string') return null;
            const match = /^CON-([A-Za-z0-9_-]{16})\.([a-z0-9]{1,10})\.([A-Za-z0-9_-]{22})$/.exec(code);
            if (!match) return null;
            const [, id, deadline, mac] = match;
            const expiresAt = Number.parseInt(deadline, 36);
            return expiresAt > now && valid('claim', id + '.' + deadline, mac) ? { id, expiresAt } : null;
        },
        device(key) {
            if (typeof key !== 'string') return null;
            const match = /^([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22})$/.exec(key);
            if (!match) return null;
            const [, id, mac] = match;
            return valid('device', id, mac) ? id : null;
        },
    };
}

function createPostgresConnections(pool) {
    return {
        async init() {
            await pool.query(`
                CREATE TABLE IF NOT EXISTS test_connections (
                    id TEXT PRIMARY KEY,
                    account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
                    expires_at TIMESTAMPTZ NOT NULL,
                    revoked_at TIMESTAMPTZ
                );
                CREATE UNIQUE INDEX IF NOT EXISTS test_connections_active_account
                    ON test_connections(account_id) WHERE revoked_at IS NULL;
                CREATE TABLE IF NOT EXISTS test_connection_withdrawals (
                    connection_id TEXT NOT NULL REFERENCES test_connections(id) ON DELETE CASCADE,
                    request_id UUID NOT NULL,
                    amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 100 AND 100000),
                    requested_at TIMESTAMPTZ NOT NULL,
                    available_at TIMESTAMPTZ NOT NULL,
                    PRIMARY KEY (connection_id, request_id)
                );
                ALTER TABLE test_connection_withdrawals ADD COLUMN IF NOT EXISTS usd_cop_rate NUMERIC(12, 6);
                ALTER TABLE test_connection_withdrawals ADD COLUMN IF NOT EXISTS nequi_number TEXT;
                CREATE INDEX IF NOT EXISTS test_connection_withdrawals_available
                    ON test_connection_withdrawals(connection_id, available_at DESC);
            `);
        },
        async scheduleWithdrawal(accountId, { requestId, amountCents, usdCopRate = null, nequiNumber = null }, now = Date.now()) {
            const { rows } = await pool.query(`
                INSERT INTO test_connection_withdrawals
                    (connection_id, request_id, amount_cents, requested_at, available_at, usd_cop_rate, nequi_number)
                SELECT c.id, $2, $3, $4, $5, $6, $7 FROM test_connections c
                JOIN accounts a ON a.id = c.account_id
                WHERE c.account_id = $1 AND c.revoked_at IS NULL AND NOT a.suspended
                ON CONFLICT (connection_id, request_id) DO UPDATE SET request_id = EXCLUDED.request_id
                WHERE test_connection_withdrawals.amount_cents = EXCLUDED.amount_cents
                  AND test_connection_withdrawals.nequi_number IS NOT DISTINCT FROM EXCLUDED.nequi_number
                RETURNING request_id AS "requestId", amount_cents AS "amountCents",
                          requested_at AS "requestedAt", available_at AS "availableAt", usd_cop_rate::text AS "usdCopRate", nequi_number AS "nequiNumber"
            `, [accountId, requestId, amountCents, new Date(now), new Date(now + WITHDRAWAL_DELAY_MS), usdCopRate, nequiNumber]);
            return rows[0] ? displayWithdrawal(rows[0]) : null;
        },
        async listWithdrawals(id, before) {
            const { rows } = await pool.query(`
                SELECT w.request_id AS "requestId", w.amount_cents AS "amountCents",
                       w.requested_at AS "requestedAt", w.available_at AS "availableAt", w.usd_cop_rate::text AS "usdCopRate", w.nequi_number AS "nequiNumber"
                FROM test_connection_withdrawals w JOIN test_connections c ON c.id = w.connection_id
                JOIN accounts a ON a.id = c.account_id
                WHERE c.id = $1 AND c.revoked_at IS NULL AND NOT a.suspended
                  AND ($2::timestamptz IS NULL OR w.available_at < $2 OR (w.available_at = $2 AND w.request_id > $3::uuid))
                ORDER BY w.available_at DESC, w.request_id LIMIT $4
            `, [id, before ? new Date(before.availableAt) : null, before?.requestId ?? null, ACTIVITY_PAGE_SIZE + 1]);
            return activityPage(rows);
        },
        async connect({ id, expiresAt }, accountId) {
            // Keep revoked codes until expiry so an unlinked code cannot be redeemed again.
            await pool.query('DELETE FROM test_connections WHERE (revoked_at IS NOT NULL OR account_id IS NULL) AND expires_at <= now()');
            const result = await pool.query(`
                INSERT INTO test_connections (id, account_id, expires_at)
                SELECT $1, id, $3 FROM accounts WHERE id = $2 AND NOT suspended AND $3 > now()
                ON CONFLICT DO NOTHING`, [id, accountId, new Date(expiresAt)]);
            return result.rowCount === 1;
        },
        async linkedToAccount(accountId) {
            const result = await pool.query('SELECT 1 FROM test_connections WHERE account_id = $1 AND revoked_at IS NULL', [accountId]);
            return result.rowCount === 1;
        },
        async linkedToDevice(id) {
            const result = await pool.query(`
                SELECT 1 FROM test_connections c JOIN accounts a ON a.id = c.account_id
                WHERE c.id = $1 AND c.revoked_at IS NULL AND NOT a.suspended`, [id]);
            return result.rowCount === 1;
        },
        async removeAccount(accountId) {
            await pool.query('UPDATE test_connections SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [accountId]);
        },
        async removeDevice(id) {
            await pool.query('UPDATE test_connections SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [id]);
        },
    };
}

function createFileConnections(getData, save) {
    const active = record => {
        if (!record || record.revoked) return false;
        return getData().accounts.some(account => account.id === record.accountId && !account.suspended);
    };
    return {
        async scheduleWithdrawal(accountId, { requestId, amountCents, usdCopRate = null, nequiNumber = null }, now = Date.now()) {
            const connection = (getData().testConnections || []).find(entry => entry.accountId === accountId && active(entry));
            if (!connection) return null;
            connection.withdrawals ??= [];
            const existing = connection.withdrawals.find(item => item.requestId === requestId);
            if (existing) return existing.amountCents === amountCents && (existing.nequiNumber ?? null) === nequiNumber ? displayWithdrawal(existing) : null;
            const withdrawal = { requestId, amountCents, usdCopRate, nequiNumber, requestedAt: now, availableAt: now + WITHDRAWAL_DELAY_MS };
            connection.withdrawals.push(withdrawal);
            save();
            return displayWithdrawal(withdrawal);
        },
        async listWithdrawals(id, before) {
            const connection = (getData().testConnections || []).find(entry => entry.id === id);
            if (!active(connection)) return activityPage([]);
            const rows = (connection.withdrawals || []).filter(item => !before || item.availableAt < before.availableAt ||
                (item.availableAt === before.availableAt && item.requestId > before.requestId));
            rows.sort((a, b) => b.availableAt - a.availableAt || a.requestId.localeCompare(b.requestId));
            return activityPage(rows);
        },
        async connect({ id, expiresAt }, accountId) {
            const data = getData();
            const now = Date.now();
            const entries = (data.testConnections || []).filter(entry =>
                entry.expiresAt > now || (!entry.revoked && data.accounts.some(account => account.id === entry.accountId)));
            if (expiresAt <= now || entries.some(entry => entry.id === id || (entry.accountId === accountId && !entry.revoked)) ||
                !data.accounts.some(account => account.id === accountId && !account.suspended)) return false;
            data.testConnections = [...entries, { id, accountId, expiresAt }];
            save();
            return true;
        },
        async linkedToAccount(accountId) {
            return (getData().testConnections || []).some(entry => entry.accountId === accountId && active(entry));
        },
        async linkedToDevice(id) {
            return active((getData().testConnections || []).find(entry => entry.id === id));
        },
        async removeAccount(accountId) {
            const entry = (getData().testConnections || []).find(item => item.accountId === accountId && !item.revoked);
            if (entry) {
                entry.revoked = true;
                save();
            }
        },
        async removeDevice(id) {
            const entry = (getData().testConnections || []).find(item => item.id === id && !item.revoked);
            if (entry) {
                entry.revoked = true;
                save();
            }
        },
    };
}

function createConnectionApi({ secret, nequiOrigin, readJsonBody, sameOrigin, getUserSession, sendJson, store }) {
    const tokens = createConnectionTokens(secret);
    return async (req, res, pathname) => {
        const action = pathname.slice(PREFIX.length);
        const isDeviceAction = BROWSER_ACTIONS.has(action);
        const headers = isDeviceAction ? { Vary: 'Origin' } : {};
        const json = (status, value) => sendJson(res, status, value, headers);

        if (isDeviceAction) {
            if (req.headers.origin !== nequiOrigin) return json(403, { error: 'Origen de conexión no permitido' });
            headers['Access-Control-Allow-Origin'] = nequiOrigin;
            if (req.method === 'OPTIONS') {
                return res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'POST',
                    'Access-Control-Allow-Headers': 'Content-Type' }).end();
            }
            if (req.method !== 'POST') return json(405, { error: 'Método no permitido' });
            if (action === 'device/code') return json(200, tokens.issue());
        } else {
            if (!sameOrigin(req)) return json(403, { error: 'Origen de conexión no permitido' });
            const session = getUserSession(req);
            const account = session && await store.getById(session.aid);
            if (!account || account.suspended) return json(401, { error: 'Inicia sesión en TradeLab' });
            if (action === 'status' && req.method === 'GET') {
                return json(200, { linked: await store.connections.linkedToAccount(account.id) });
            }
            if (action === 'remove' && req.method === 'POST') {
                await store.connections.removeAccount(account.id);
                return json(200, { linked: false });
            }
            if (!['redeem', 'withdrawals'].includes(action) || req.method !== 'POST') {
                return json(404, { error: 'Opción desconocida' });
            }
            let body;
            try { body = await readJsonBody(req, 1024); } catch { return json(400, { error: 'Solicitud inválida' }); }
            if (action === 'withdrawals') {
                const input = parseTestWithdrawal(body);
                if (!input) return json(400, { error: 'Ingresa un importe de prueba entre USD 1 y USD 1.000.' });
                const record = await store.connections.scheduleWithdrawal(account.id, { ...input, usdCopRate: readTestExchangeRate() });
                if (!record) return json(409, { error: 'Vincula el sitio de Nequi en Datos personales o verifica la solicitud de prueba.' });
                return json(200, { record, serverTime: Date.now() });
            }
            const claim = tokens.claim(body?.code);
            if (!claim || !await store.connections.connect(claim, account.id)) {
                return json(409, { error: 'El código venció, ya se usó o la cuenta ya está conectada.' });
            }
            return json(200, { linked: true });
        }

        let body;
        try { body = await readJsonBody(req, 1024); } catch { return json(400, { error: 'Solicitud inválida' }); }
        const id = tokens.device(body?.deviceKey);
        if (!id) return json(401, { error: 'La autorización de este navegador venció. Genera un código nuevo.' });
        if (action === 'device/status') return json(200, { linked: await store.connections.linkedToDevice(id) });
        if (action === 'device/activity') {
            const before = activityCursor(body?.before);
            if (body?.before != null && !before) return json(400, { error: 'Referencia de historial inválida.' });
            const page = await store.connections.listWithdrawals(id, before);
            return json(200, { ...page, serverTime: Date.now() });
        }
        await store.connections.removeDevice(id);
        return json(200, { linked: false });
    };
}

module.exports = { createConnectionTokens, createPostgresConnections, createFileConnections, createConnectionApi };
