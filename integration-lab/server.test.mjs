import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import WebSocket from 'ws';
import { createLab } from './server.mjs';

const code = 'integration-test-access-code';

async function portForTest() {
    const reservation = createServer().listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const { port } = reservation.address();
    await new Promise(resolve => reservation.close(resolve));
    return port;
}

function client(origin, role, accessCode = code, prefix = '') {
    const socket = new WebSocket(origin.replace('http', 'ws') + prefix + '/ws', { origin });
    const messages = [];
    socket.on('open', () => socket.send(JSON.stringify({ role, code: accessCode })));
    socket.on('message', data => messages.push(JSON.parse(data)));
    return {
        disconnect: () => socket.terminate(),
        closed: once(socket, 'close'),
        async waitFor(predicate) {
            for (let attempt = 0; attempt < 250; attempt++) {
                const found = messages.findLast(predicate);
                if (found) return found;
                await sleep(10);
            }
            assert.fail('No se recibió el estado esperado por WebSocket');
        },
    };
}

test('REST, WebSockets, persistencia, temporizadores y acuses idempotentes', { timeout: 10_000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'integration-lab-test-'));
    const database = join(directory, 'lab.sqlite');
    const port = await portForTest();
    const origin = `http://127.0.0.1:${port}`;
    const delayMs = 1000;
    const peers = [];
    const pushes = [];
    const push = { publicKey: 'test-public-key', async send(subscription, payload) { pushes.push({ subscription, payload }); } };
    let lab;
    async function boot() {
        lab = await createLab({ database, accessCode: code, origin, delayMs, frameOrigins: ['https://example.com'], rate: '4000', push });
        await new Promise(resolve => lab.server.listen(port, '127.0.0.1', resolve));
    }
    async function request(path, role, payload, accessCode = code) {
        const response = await fetch(origin + path, {
            method: payload ? 'POST' : 'GET',
            headers: { authorization: 'Bearer ' + accessCode, 'x-lab-role': role, 'content-type': 'application/json' },
            body: payload ? JSON.stringify(payload) : undefined,
        });
        return { status: response.status, body: await response.json() };
    }
    function connect(role, accessCode) {
        const peer = client(origin, role, accessCode);
        peers.push(peer);
        return peer;
    }
    try {
        await boot();
        const panel = await fetch(origin + '/panel');
        assert.match(panel.headers.get('content-security-policy'), /frame-ancestors 'self' https:\/\/example.com/);
        assert.equal((await request('/api/events', 'deriv', null, 'wrong')).status, 401);
        const nequiSettings = 'https://example.com';
        const preflight = await fetch(origin + '/api/link/status', {
            method: 'OPTIONS', headers: { Origin: nequiSettings, 'Access-Control-Request-Method': 'GET' },
        });
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get('access-control-allow-origin'), nequiSettings);
        const headers = { origin: nequiSettings, authorization: 'Bearer ' + code, 'x-lab-role': 'nequi' };
        const status = await fetch(origin + '/api/link/status', { headers });
        assert.equal(status.headers.get('access-control-allow-origin'), nequiSettings);
        assert.deepEqual(await status.json(), { linked: false });
        assert.equal((await fetch(origin + '/api/events', { headers })).status, 403);
        assert.equal((await fetch(origin + '/api/link/status', { headers: { ...headers, origin: 'https://other.example' } })).status, 403);
        assert.equal((await fetch(origin + '/api/link/status', { headers: { ...headers, 'x-lab-role': 'deriv' } })).status, 403);
        assert.equal((await connect('nequi', 'wrong').closed)[0], 1008);
        assert.equal((await lab.adapters.provider.verifySettlement()).verified, false);

        const deriv = connect('deriv');
        const nequi = connect('nequi');
        await deriv.waitFor(message => message.presence.deriv === 1 && message.presence.nequi === 1);
        const payload = { mode: 'simulation', requestId: randomUUID(), amount: '12.34' };
        assert.equal((await request('/api/events', 'deriv', { ...payload, mode: 'real' })).status, 400);
        assert.equal((await request('/api/events', 'nequi', payload)).status, 404);
        assert.equal((await request('/api/events', 'deriv', payload)).status, 409);
        assert.equal((await request('/api/link/redeem', 'deriv', { code: '123456' })).status, 400);
        assert.equal((await request('/api/link/code', 'deriv', {})).status, 404);
        const linkCode = (await request('/api/link/code', 'nequi', {})).body.code;
        assert.match(linkCode, /^LAB-[A-F0-9]{16}$/);
        assert.equal((await request('/api/link/redeem', 'deriv', { code: linkCode })).status, 200);
        assert.equal((await request('/api/link/redeem', 'deriv', { code: linkCode })).status, 409);
        await deriv.waitFor(message => message.linked);
        await nequi.waitFor(message => message.linked);
        const subscription = {
            endpoint: 'https://fcm.googleapis.com/fcm/send/test-endpoint',
            keys: { p256dh: 'A'.repeat(87), auth: 'A'.repeat(22) },
        };
        assert.equal((await request('/api/push/subscribe', 'nequi', { ...subscription, endpoint: 'https://example.com/send' })).status, 400);
        assert.equal((await request('/api/push/subscribe', 'nequi', subscription)).status, 200);
        assert.equal((await request('/api/push/subscribe', 'nequi', subscription)).status, 200);
        const [first, retry] = await Promise.all([
            request('/api/events', 'deriv', payload),
            request('/api/events', 'deriv', payload),
        ]);
        assert.deepEqual([first.status, retry.status].sort(), [200, 201]);
        assert.equal(first.body.id, retry.body.id);
        assert.equal(first.body.amount, '12.34');
        assert.deepEqual(first.body.estimate, {
            feeUsd: '1.85', netUsd: '10.49', usdCopRate: '4000', estimatedCop: 41960,
        });
        assert.equal(pushes.length, 0);
        assert.equal(Date.parse(first.body.scheduledAt) - Date.parse(first.body.createdAt), delayMs);
        const id = first.body.id;
        assert.equal((await request('/api/events', 'deriv', { ...payload, amount: '13.34' })).status, 409);
        await deriv.waitFor(message => message.events.some(event => event.id === id && event.status === 'pending'));
        assert.deepEqual((await request('/api/events', 'nequi')).body.events, []);
        assert.equal((await request(`/api/events/${id}/ack`, 'nequi', {})).status, 404);

        await sleep(70);
        const later = (await request('/api/events', 'deriv', { ...payload, requestId: randomUUID() })).body;
        assert.ok(later.scheduledAt > first.body.scheduledAt);
        nequi.disconnect();
        await deriv.waitFor(message => message.presence.nequi === 0);
        await lab.close();
        lab = undefined;

        // Both deadlines elapse while the server and both browsers are offline.
        await sleep(delayMs);
        await boot();
        const receiver = connect('nequi');
        const sender = connect('deriv');
        const recovered = await receiver.waitFor(message => message.events.length === 2);
        assert.ok(recovered.events.every(event => event.mode === 'simulation' && event.status === 'available'));
        assert.ok(recovered.events.every(event => Date.parse(event.availableAt) >= Date.parse(event.scheduledAt)));
        assert.ok(recovered.linked);
        assert.equal(pushes.length, 2);
        assert.match(pushes.find(item => item.payload.id === id).payload.message, /Recepción simulada: COP 41.960 estimados/);

        const receipt = await request(`/api/events/${id}/ack`, 'nequi', {});
        assert.equal(receipt.status, 200);
        assert.equal(receipt.body.status, 'received');
        const secondAck = await request(`/api/events/${id}/ack`, 'nequi', {});
        assert.equal(secondAck.body.receivedAt, receipt.body.receivedAt);
        await sender.waitFor(message => message.events.some(event => event.id === id && event.status === 'received'));
        assert.equal((await request('/api/events', 'deriv')).body.events.length, 2);
        assert.equal((await request('/api/link/remove', 'nequi', {})).status, 200);
        await sender.waitFor(message => !message.linked);
        assert.equal((await request('/api/push/subscribe', 'nequi', subscription)).status, 409);
    } finally {
        for (const peer of peers) peer.disconnect();
        if (lab) await lab.close();
        await rm(directory, { recursive: true, force: true });
    }
});


test('El prefijo de TradeLab sirve panel, API y WebSocket', async () => {
    const port = await portForTest();
    const origin = `http://127.0.0.1:${port}`;
    const prefix = '/integration-lab';
    const lab = await createLab({ database: ':memory:', accessCode: code, origin, prefix });
    let peer;
    try {
        await new Promise(resolve => lab.server.listen(port, '127.0.0.1', resolve));
        const root = await fetch(origin + '/health');
        assert.equal(root.status, 404);
        const health = await fetch(origin + prefix + '/health');
        assert.deepEqual(await health.json(), { mode: 'simulation' });
        const panel = await fetch(origin + prefix + '/panel?app=deriv');
        assert.match(await panel.text(), /src="\.\/panel\.js"/);
        const module = await fetch(new URL('./panel.js', panel.url));
        assert.equal(module.status, 200);
        const snapshot = await fetch(origin + prefix + '/api/events', {
            headers: { authorization: 'Bearer ' + code, 'x-lab-role': 'deriv' },
        });
        assert.deepEqual((await snapshot.json()).events, []);
        peer = client(origin, 'deriv', code, prefix);
        await peer.waitFor(message => message.presence.deriv === 1);
    } finally {
        peer?.disconnect();
        await lab.close();
    }
});
