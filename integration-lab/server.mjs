import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { adapters } from './adapters.mjs';
import { estimateSimulatedWithdrawal, parseSimulatedRate } from './estimate.mjs';
import { createPushQueue, parseSubscription, pushFromEnvironment } from './push.mjs';

export function labOptionsFromEnvironment(env) {
    return { rate: env.LAB_USD_COP_RATE, push: pushFromEnvironment(env) };
}

const roles = new Set(['deriv', 'nequi']);
const digest = value => createHash('sha256').update(value).digest();

function parseOrigin(value) {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || value !== url.origin) {
        throw new Error('Se esperaba un origen HTTP(S) sin ruta');
    }
    return url.origin;
}

async function readJson(req) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
        size += chunk.length;
        if (size > 2048) throw Object.assign(new Error('Solicitud demasiado grande'), { status: 413 });
        chunks.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw Object.assign(new Error('JSON inválido'), { status: 400 });
    }
}

export async function createLab({ database, accessCode, origin, frameOrigins = [], delayMs = 240_000, prefix = '', rate, push = null }) {
    if (typeof accessCode !== 'string' || accessCode.length < 16) {
        throw new Error('LAB_ACCESS_CODE debe tener al menos 16 caracteres');
    }
    origin = parseOrigin(origin);
    rate = parseSimulatedRate(rate);
    const allowedFrameOrigins = new Set(frameOrigins.map(parseOrigin));
    const ancestors = ["'self'", ...allowedFrameOrigins].join(' ');
    const secret = digest(accessCode);
    const authorized = value => typeof value === 'string' && timingSafeEqual(digest(value), secret);
    const panel = await readFile(new URL('./panel.html', import.meta.url));
    const script = await readFile(new URL('./panel.js', import.meta.url));
    const worker = await readFile(new URL('./push-worker.js', import.meta.url));
    if (database !== ':memory:') await mkdir(dirname(resolve(database)), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(database);
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS withdrawals (
            id TEXT PRIMARY KEY,
            request_id TEXT NOT NULL UNIQUE,
            mode TEXT NOT NULL CHECK (mode = 'simulation'),
            amount TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            scheduled_at INTEGER NOT NULL,
            available_at INTEGER,
            received_at INTEGER,
            estimate_json TEXT
        );
        CREATE INDEX IF NOT EXISTS pending_due ON withdrawals(scheduled_at) WHERE available_at IS NULL;
        CREATE TABLE IF NOT EXISTS lab_pair (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            linked_at INTEGER,
            code_hash TEXT,
            code_expires_at INTEGER
        );
        INSERT OR IGNORE INTO lab_pair (id) VALUES (1);
        CREATE TABLE IF NOT EXISTS push_subscriptions (
            endpoint TEXT PRIMARY KEY,
            details TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS push_jobs (
            event_id TEXT NOT NULL REFERENCES withdrawals(id),
            endpoint TEXT NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
            payload TEXT NOT NULL,
            next_at INTEGER NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            sent_at INTEGER,
            PRIMARY KEY (event_id, endpoint)
        );
    `);
    if (!db.prepare('PRAGMA table_info(withdrawals)').all().some(column => column.name === 'estimate_json')) {
        db.exec('ALTER TABLE withdrawals ADD COLUMN estimate_json TEXT');
    }
    const pair = db.prepare('SELECT linked_at, code_hash, code_expires_at FROM lab_pair WHERE id = 1');
    const issue = db.prepare('UPDATE lab_pair SET code_hash = ?, code_expires_at = ? WHERE id = 1');
    const link = db.prepare(`UPDATE lab_pair SET linked_at = ?, code_hash = NULL, code_expires_at = NULL
        WHERE id = 1 AND linked_at IS NULL AND code_hash = ? AND code_expires_at > ?`);
    const unlink = db.prepare('UPDATE lab_pair SET linked_at = NULL, code_hash = NULL, code_expires_at = NULL WHERE id = 1');
    const subscribe = db.prepare(`INSERT INTO push_subscriptions (endpoint, details) VALUES (?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET details = excluded.details`);
    const unsubscribe = db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?');
    const enqueue = db.prepare(`INSERT OR IGNORE INTO push_jobs (event_id, endpoint, payload, next_at)
        SELECT ?, endpoint, ?, ? FROM push_subscriptions`);
    const pushQueue = createPushQueue(db, push);
    const list = db.prepare('SELECT * FROM withdrawals ORDER BY created_at DESC, id LIMIT 100');
    const inbox = db.prepare(`SELECT * FROM withdrawals WHERE available_at IS NOT NULL
        ORDER BY (received_at IS NOT NULL), created_at DESC, id LIMIT 100`);
    const lookup = db.prepare('SELECT * FROM withdrawals WHERE id = ?');
    const findRequest = db.prepare('SELECT * FROM withdrawals WHERE request_id = ?');
    const insert = db.prepare(`INSERT INTO withdrawals (id, request_id, mode, amount, created_at, scheduled_at, estimate_json)
        VALUES (?, ?, 'simulation', ?, ?, ?, ?)`);
    const next = db.prepare('SELECT MIN(scheduled_at) AS due FROM withdrawals WHERE available_at IS NULL');
    const advance = db.prepare('UPDATE withdrawals SET available_at = ? WHERE available_at IS NULL AND scheduled_at <= ? RETURNING id, amount, estimate_json');
    const ack = db.prepare('UPDATE withdrawals SET received_at = ? WHERE id = ? AND available_at IS NOT NULL AND received_at IS NULL');
    const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
    let timer;
    let closing = false;

    function present(row) {
        return {
            id: row.id, mode: row.mode, amount: row.amount, currency: 'USD',
            estimate: row.estimate_json ? JSON.parse(row.estimate_json) : estimateSimulatedWithdrawal(row.amount, null),
            createdAt: new Date(row.created_at).toISOString(),
            scheduledAt: new Date(row.scheduled_at).toISOString(),
            availableAt: row.available_at === null ? null : new Date(row.available_at).toISOString(),
            receivedAt: row.received_at === null ? null : new Date(row.received_at).toISOString(),
            status: row.received_at !== null ? 'received' : row.available_at !== null ? 'available' : 'pending',
        };
    }

    function snapshot(role) {
        const presence = { deriv: 0, nequi: 0 };
        for (const peer of wss.clients) {
            if (peer.role && peer.readyState === WebSocket.OPEN) presence[peer.role]++;
        }
        return { type: 'snapshot', timeZone: 'America/Bogota', presence,
            linked: pair.get().linked_at !== null, pushPublicKey: role === 'nequi' ? push?.publicKey ?? null : null,
            events: (role === 'deriv' ? list.all() : inbox.all()).map(present) };
    }

    function broadcast() {
        const payloads = new Map();
        for (const socket of wss.clients) {
            if (!socket.role || socket.readyState !== WebSocket.OPEN) continue;
            if (socket.bufferedAmount > 512_000) {
                socket.terminate();
                continue;
            }
            if (!payloads.has(socket.role)) payloads.set(socket.role, JSON.stringify(snapshot(socket.role)));
            socket.send(payloads.get(socket.role));
        }
    }

    function transaction(action) {
        db.exec('BEGIN');
        try {
            const result = action();
            db.exec('COMMIT');
            return result;
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }

    // The deadline is persisted per event. A single wake-up handles the earliest
    // deadline, including events that became due while the process was offline.
    function reconcile() {
        clearTimeout(timer);
        const now = Date.now();
        const available = transaction(() => {
            const events = advance.all(now, now);
            if (pushQueue && pair.get().linked_at !== null) {
                for (const row of events) {
                    const estimate = row.estimate_json ? JSON.parse(row.estimate_json) : null;
                    const amount = estimate?.estimatedCop == null
                        ? `USD ${estimate?.netUsd ?? row.amount}`
                        : `COP ${new Intl.NumberFormat('es-CO').format(estimate.estimatedCop)} estimados`;
                    enqueue.run(row.id, JSON.stringify({ id: row.id, message: `Recepción simulada: ${amount}. Ver detalle.` }), now);
                }
            }
            return events;
        });
        if (available.length) {
            broadcast();
            pushQueue?.drain();
        }
        const { due } = next.get();
        if (due !== null && !closing) timer = setTimeout(reconcile, Math.max(0, due - Date.now()));
    }

    function reply(res, status, body) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
    }

    async function handleRequest(req, res, { authenticatedDeriv = false } = {}) {
        try {
            const pathname = new URL(req.url, origin).pathname;
            if (!pathname.startsWith(prefix + '/')) return reply(res, 404, { error: 'Ruta desconocida' });
            const path = pathname.slice(prefix.length);
            if (req.method === 'GET' && ['/panel', '/panel.js', '/push-worker.js'].includes(path)) {
                const html = path === '/panel';
                res.writeHead(200, {
                    'Content-Type': html ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
                    'Cache-Control': 'no-store',
                    'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; worker-src 'self'; connect-src 'self' ${origin.replace(/^http/, 'ws')}; frame-ancestors ${ancestors}; base-uri 'none'; form-action 'none'`,
                    'X-Content-Type-Options': 'nosniff',
                    'X-Robots-Tag': 'noindex, nofollow',
                    'Referrer-Policy': 'no-referrer',
                });
                return res.end(html ? panel : path === '/panel.js' ? script : worker);
            }
            if (req.method === 'GET' && path === '/health') return reply(res, 200, { mode: 'simulation' });
            if (!path.startsWith('/api/')) return reply(res, 404, { error: 'Ruta desconocida' });
            const requestOrigin = req.headers.origin;
            const crossOrigin = requestOrigin && requestOrigin !== origin;
            const externalSettings = ['/api/link/status', '/api/link/code', '/api/link/remove'].includes(path);
            if (crossOrigin) {
                if (!externalSettings || !allowedFrameOrigins.has(requestOrigin)) {
                    return reply(res, 403, { error: 'Origen no autorizado' });
                }
                res.setHeader('Vary', 'Origin');
                res.setHeader('Access-Control-Allow-Origin', requestOrigin);
                if (req.method === 'OPTIONS') {
                    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
                    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Lab-Role');
                    return res.writeHead(204).end();
                }
            }
            const sessionLinkAction = authenticatedDeriv && !crossOrigin &&
                ((req.method === 'GET' && path === '/api/link/status') ||
                    (req.method === 'POST' && path === '/api/link/redeem'));
            if (!sessionLinkAction && !authorized(req.headers.authorization?.match(/^Bearer (.+)$/)?.[1])) {
                return reply(res, 401, { error: 'Código de acceso inválido' });
            }
            const role = sessionLinkAction ? 'deriv' : req.headers['x-lab-role'];
            if (!roles.has(role)) return reply(res, 400, { error: 'Aplicación desconocida' });
            if (crossOrigin && role !== 'nequi') return reply(res, 403, { error: 'Aplicación no autorizada' });
            if (req.method === 'GET' && path === '/api/link/status') {
                return reply(res, 200, { linked: pair.get().linked_at !== null });
            }
            if (req.method === 'GET' && path === '/api/events') return reply(res, 200, snapshot(role));

            if (req.method === 'POST' && path === '/api/link/code' && role === 'nequi') {
                if (pair.get().linked_at !== null) return reply(res, 409, { error: 'El laboratorio ya está vinculado' });
                const code = 'LAB-' + randomBytes(8).toString('hex').toUpperCase();
                const expiresAt = Date.now() + 5 * 60_000;
                issue.run(digest(code).toString('hex'), expiresAt);
                return reply(res, 201, { code, expiresAt: new Date(expiresAt).toISOString() });
            }
            if (req.method === 'POST' && path === '/api/link/redeem' && role === 'deriv') {
                const { code } = (await readJson(req)) ?? {};
                if (typeof code !== 'string' || !/^LAB-[A-F0-9]{16}$/.test(code)) {
                    return reply(res, 400, { error: 'Usa un código de vinculación del laboratorio' });
                }
                const now = Date.now();
                if (!link.run(now, digest(code).toString('hex'), now).changes) {
                    return reply(res, 409, { error: 'El código venció, ya se usó o no coincide' });
                }
                broadcast();
                return reply(res, 200, { linked: true });
            }
            if (req.method === 'POST' && path === '/api/link/remove') {
                transaction(() => {
                    unlink.run();
                    db.exec('DELETE FROM push_subscriptions');
                });
                broadcast();
                return reply(res, 200, { linked: false });
            }
            if (req.method === 'POST' && path === '/api/push/subscribe' && role === 'nequi') {
                if (!push) return reply(res, 503, { error: 'Los avisos push aún no están configurados' });
                const subscription = parseSubscription(await readJson(req));
                if (!subscription) return reply(res, 400, { error: 'Suscripción push no admitida' });
                if (pair.get().linked_at === null) return reply(res, 409, { error: 'Vincula primero los paneles de prueba' });
                subscribe.run(subscription.endpoint, JSON.stringify(subscription));
                return reply(res, 200, { subscribed: true });
            }
            if (req.method === 'POST' && path === '/api/push/unsubscribe' && role === 'nequi') {
                const { endpoint } = (await readJson(req)) ?? {};
                if (typeof endpoint !== 'string') return reply(res, 400, { error: 'Suscripción inválida' });
                unsubscribe.run(endpoint);
                return reply(res, 200, { subscribed: false });
            }

            if (req.method === 'POST' && path === '/api/events' && role === 'deriv') {
                const withdrawal = adapters.simulation.parseWithdrawal(await readJson(req));
                if (!withdrawal) {
                    return reply(res, 400, { error: 'Se requiere una simulación con identificador e importe USD positivo (dos decimales)' });
                }
                const existing = findRequest.get(withdrawal.requestId);
                if (existing) return existing.amount === withdrawal.amount
                    ? reply(res, 200, present(existing))
                    : reply(res, 409, { error: 'Identificador reutilizado con otro importe' });

                if (pair.get().linked_at === null) return reply(res, 409, { error: 'Vincula primero los paneles de prueba' });
                const id = randomUUID();
                const now = Date.now();
                const estimate = estimateSimulatedWithdrawal(withdrawal.amount, rate);
                insert.run(id, withdrawal.requestId, withdrawal.amount, now, now + delayMs, JSON.stringify(estimate));
                reconcile();
                broadcast();
                return reply(res, 201, present(lookup.get(id)));
            }

            const receipt = path.match(/^\/api\/events\/([a-z0-9-]+)\/ack$/i);
            if (req.method === 'POST' && receipt && role === 'nequi') {
                const id = receipt[1];
                const event = lookup.get(id);
                if (!event || event.available_at === null) return reply(res, 404, { error: 'Simulación aún no disponible' });
                if (ack.run(Date.now(), id).changes) broadcast();
                return reply(res, 200, present(lookup.get(id)));
            }
            return reply(res, 404, { error: 'Ruta desconocida para esta aplicación' });
        } catch (error) {
            if (!error.status) console.error('Error del laboratorio:', error.message);
            if (!res.destroyed && !res.headersSent) reply(res, error.status ?? 500, { error: error.status ? error.message : 'Error interno' });
        }
    }

    function handleUpgrade(req, socket, head) {
        if (req.url !== prefix + '/ws' || req.headers.origin !== origin) {
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            return;
        }
        wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
    }

    const server = createServer(handleRequest);
    server.on('upgrade', handleUpgrade);

    wss.on('connection', socket => {
        socket.alive = true;
        const timeout = setTimeout(() => socket.close(1008, 'Autenticación requerida'), 5000);
        socket.on('pong', () => { socket.alive = true; });
        socket.on('error', () => socket.terminate());
        socket.on('close', () => {
            clearTimeout(timeout);
            if (socket.role && !closing) broadcast();
        });
        socket.on('message', data => {
            if (socket.role) return socket.close(1008, 'Canal de solo lectura');
            let hello;
            try { hello = JSON.parse(data); } catch { /* Rejected below. */ }
            if (!roles.has(hello?.role) || !authorized(hello?.code)) return socket.close(1008, 'Acceso inválido');
            clearTimeout(timeout);
            socket.role = hello.role;
            broadcast();
        });
    });

    const heartbeat = setInterval(() => {
        for (const socket of wss.clients) {
            if (!socket.alive) socket.terminate();
            else {
                socket.alive = false;
                socket.ping();
            }
        }
    }, 25_000);

    reconcile();
    return {
        server, handleRequest, handleUpgrade, adapters,
        async close() {
            closing = true;
            clearTimeout(timer);
            clearInterval(heartbeat);
            for (const socket of wss.clients) socket.terminate();
            wss.close();
            await pushQueue?.close();
            if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            db.close();
        },
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const port = Number(process.env.LAB_PORT ?? 4010);
    const lab = await createLab({
        ...labOptionsFromEnvironment(process.env),
        database: process.env.LAB_DB_PATH ?? './data/simulations.sqlite',
        accessCode: process.env.LAB_ACCESS_CODE,
        origin: process.env.LAB_ORIGIN ?? `http://127.0.0.1:${port}`,
        frameOrigins: (process.env.LAB_FRAME_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean),
    });
    lab.server.listen(port, process.env.LAB_HOST ?? '127.0.0.1', () => console.log(`Laboratorio de simulación en el puerto ${port}`));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => lab.close());
}
