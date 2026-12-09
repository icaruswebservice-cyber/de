import webPush from 'web-push';

const allowedHosts = new Set([
    'fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', 'wns.notify.windows.com',
]);

export function parseSubscription(input) {
    if (typeof input?.endpoint !== 'string' || input.endpoint.length > 1024) return null;
    try {
        const url = new URL(input.endpoint);
        if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
            !allowedHosts.has(url.hostname) || url.pathname === '/') return null;
    } catch {
        return null;
    }
    const { p256dh, auth } = input.keys ?? {};
    if (typeof p256dh !== 'string' || typeof auth !== 'string' ||
        !/^[\w-]{87}$/.test(p256dh) || !/^[\w-]{22}$/.test(auth)) return null;
    return { endpoint: input.endpoint, keys: { p256dh, auth } };
}

export function pushFromEnvironment(env) {
    const { LAB_VAPID_PUBLIC_KEY: publicKey, LAB_VAPID_PRIVATE_KEY: privateKey, LAB_VAPID_SUBJECT: subject } = env;
    if (!publicKey && !privateKey && !subject) return null;
    if (!publicKey || !privateKey || !subject) throw new Error('Configura las tres variables LAB_VAPID_*');
    webPush.generateRequestDetails({
        endpoint: 'https://fcm.googleapis.com/fcm/send/validation',
    }, null, { vapidDetails: { subject, publicKey, privateKey } });
    return {
        publicKey,
        send: (subscription, payload) => webPush.sendNotification(subscription, JSON.stringify(payload), {
            vapidDetails: { subject, publicKey, privateKey },
            TTL: 3600,
            timeout: 5000,
        }),
    };
}

export function createPushQueue(db, push) {
    if (!push) return null;
    const dispatch = db.prepare(`SELECT job.event_id, job.endpoint, job.payload, job.attempts, subscription.details
        FROM push_jobs job JOIN push_subscriptions subscription USING(endpoint)
        WHERE job.sent_at IS NULL AND job.attempts < 5 AND job.next_at <= ? ORDER BY job.next_at LIMIT 15`);
    const sent = db.prepare('UPDATE push_jobs SET sent_at = ? WHERE event_id = ? AND endpoint = ?');
    const retry = db.prepare('UPDATE push_jobs SET attempts = ?, next_at = ? WHERE event_id = ? AND endpoint = ?');
    const remove = db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?');
    let running;
    let closing = false;

    async function send(job) {
        try {
            await push.send(JSON.parse(job.details), JSON.parse(job.payload));
            sent.run(Date.now(), job.event_id, job.endpoint);
        } catch (error) {
            if ([404, 410].includes(error.statusCode)) remove.run(job.endpoint);
            else retry.run(job.attempts + 1, Date.now() + 10_000 * 2 ** job.attempts, job.event_id, job.endpoint);
        }
    }

    function drain() {
        if (running || closing) return;
        running = Promise.all(dispatch.all(Date.now()).map(send))
            .catch(() => console.error('[lab] No se pudo actualizar la cola de avisos'))
            .finally(() => { running = undefined; });
    }

    const timer = setInterval(drain, 5000);
    return {
        drain,
        async close() {
            closing = true;
            clearInterval(timer);
            await running;
        },
    };
}
