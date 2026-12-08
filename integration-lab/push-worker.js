self.addEventListener('push', event => {
    if (!event.data) return;
    const payload = event.data.json();
    event.waitUntil(self.registration.showNotification('Simulación · Laboratorio', {
        body: payload.message,
        tag: 'simulation-' + payload.id,
        data: { id: payload.id },
    }));
});

self.addEventListener('notificationclick', event => {
    event.notification.close();
    const url = new URL('panel?app=nequi', self.registration.scope);
    url.hash = 'event-' + event.notification.data.id;
    event.waitUntil(self.clients.openWindow(url.href));
});
