import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { adapters } from './adapters.mjs';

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

export async function createLab({ database, accessCode, origin, frameOrigins = [], delayMs = 240_000, prefix = '' }) {
    if (typeof accessCode !== 'string' || accessCode.length < 16) {
        throw new Error('LAB_ACCESS_CODE debe tener al menos 16 caracteres');
    }
    origin = parseOrigin(origin);
    const ancestors = ["'self'", ...frameOrigins.map(parseOrigin)].join(' ');
    const secret = digest(accessCode);
    const authorized = value => typeof value === 'string' && timingSafeEqual(digest(value), secret);
    const panel = await readFile(new URL('./panel.html', import.meta.url));
    const script = await readFile(new URL('./panel.js', import.meta.url));
    if (database !== ':memory:') await mkdir(dirname(resolve(database)), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(database);
    db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS withdrawals (
            id TEXT PRIMARY KEY,
            request_id TEXT NOT NULL UNIQUE,
            mode TEXT NOT NULL CHECK (mode = 'simulation'),
            amount TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            scheduled_at INTEGER NOT NULL,
            available_at INTEGER,
            received_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS pending_due ON withdrawals(scheduled_at) WHERE available_at IS NULL;
    `);
    const list = db.prepare('SELECT * FROM withdrawals ORDER BY created_at DESC, id LIMIT 100');
    const inbox = db.prepare(`SELECT * FROM withdrawals WHERE available_at IS NOT NULL
        ORDER BY (received_at IS NOT NULL), created_at DESC, id LIMIT 100`);
    const lookup = db.prepare('SELECT * FROM withdrawals WHERE id = ?');
    const findRequest = db.prepare('SELECT * FROM withdrawals WHERE request_id = ?');
    const insert = db.prepare(`INSERT INTO withdrawals (id, request_id, mode, amount, created_at, scheduled_at)
        VALUES (?, ?, 'simulation', ?, ?, ?)`);
    const next = db.prepare('SELECT MIN(scheduled_at) AS due FROM withdrawals WHERE available_at IS NULL');
    const advance = db.prepare('UPDATE withdrawals SET available_at = ? WHERE available_at IS NULL AND scheduled_at <= ?');
    const ack = db.prepare('UPDATE withdrawals SET received_at = ? WHERE id = ? AND available_at IS NOT NULL AND received_at IS NULL');
    const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
    let timer;
    let closing = false;

    function present(row) {
        return {
            id: row.id, mode: row.mode, amount: row.amount, currency: 'USD',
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
        return { type: 'snapshot', timeZone: 'America/Bogota', presence, events: (role === 'deriv' ? list.all() : inbox.all()).map(present) };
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

    // The deadline is persisted per event. A single wake-up handles the earliest
    // deadline, including events that became due while the process was offline.
    function reconcile() {
        clearTimeout(timer);
        const now = Date.now();
        if (advance.run(now, now).changes) broadcast();
        const { due } = next.get();
        if (due !== null && !closing) timer = setTimeout(reconcile, Math.max(0, due - Date.now()));
    }

    function reply(res, status, body) {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
    }

    async function handleRequest(req, res) {
        try {
            const pathname = new URL(req.url, origin).pathname;
            if (!pathname.startsWith(prefix + '/')) return reply(res, 404, { error: 'Ruta desconocida' });
            const path = pathname.slice(prefix.length);
            if (req.method === 'GET' && (path === '/panel' || path === '/panel.js')) {
                const html = path === '/panel';
                res.writeHead(200, {
                    'Content-Type': html ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
                    'Cache-Control': 'no-store',
                    'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self' ${origin.replace(/^http/, 'ws')}; frame-ancestors ${ancestors}; base-uri 'none'; form-action 'none'`,
                    'X-Content-Type-Options': 'nosniff',
                    'X-Robots-Tag': 'noindex, nofollow',
                    'Referrer-Policy': 'no-referrer',
                });
                return res.end(html ? panel : script);
            }
            if (req.method === 'GET' && path === '/health') return reply(res, 200, { mode: 'simulation' });
            if (!path.startsWith('/api/')) return reply(res, 404, { error: 'Ruta desconocida' });
            if (req.headers.origin && req.headers.origin !== origin) return reply(res, 403, { error: 'Origen no autorizado' });
            if (!authorized(req.headers.authorization?.match(/^Bearer (.+)$/)?.[1])) {
                return reply(res, 401, { error: 'Código de acceso inválido' });
            }
            const role = req.headers['x-lab-role'];
            if (!roles.has(role)) return reply(res, 400, { error: 'Aplicación desconocida' });
            if (req.method === 'GET' && path === '/api/events') return reply(res, 200, snapshot(role));

            if (req.method === 'POST' && path === '/api/events' && role === 'deriv') {
                const withdrawal = adapters.simulation.parseWithdrawal(await readJson(req));
                if (!withdrawal) {
                    return reply(res, 400, { error: 'Se requiere una simulación con identificador e importe USD positivo (dos decimales)' });
                }
                const existing = findRequest.get(withdrawal.requestId);
                if (existing) return existing.amount === withdrawal.amount
                    ? reply(res, 200, present(existing))
                    : reply(res, 409, { error: 'Identificador reutilizado con otro importe' });

                const id = randomUUID();
                const now = Date.now();
                insert.run(id, withdrawal.requestId, withdrawal.amount, now, now + delayMs);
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
            if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            db.close();
        },
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const port = Number(process.env.LAB_PORT ?? 4010);
    const lab = await createLab({
        database: process.env.LAB_DB_PATH ?? './data/simulations.sqlite',
        accessCode: process.env.LAB_ACCESS_CODE,
        origin: process.env.LAB_ORIGIN ?? `http://127.0.0.1:${port}`,
        frameOrigins: (process.env.LAB_FRAME_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean),
    });
    lab.server.listen(port, process.env.LAB_HOST ?? '127.0.0.1', () => console.log(`Laboratorio de simulación en el puerto ${port}`));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => lab.close());
}
