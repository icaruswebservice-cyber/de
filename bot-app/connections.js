'use strict';

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');

const CODE_TTL_MS = 5 * 60_000;
const PREFIX = '/api/connections/';
const BROWSER_ACTIONS = new Set(['device/code', 'device/status', 'device/remove']);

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
            `);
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
            if (action !== 'redeem' || req.method !== 'POST') return json(404, { error: 'Opción desconocida' });
            let body;
            try { body = await readJsonBody(req, 1024); } catch { return json(400, { error: 'Solicitud inválida' }); }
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
        await store.connections.removeDevice(id);
        return json(200, { linked: false });
    };
}

module.exports = { createConnectionTokens, createPostgresConnections, createFileConnections, createConnectionApi };
