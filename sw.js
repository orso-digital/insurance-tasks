// Shows the reminder that arrives from the server, and opens the site when it is tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let m = {}; try { m = e.data.json(); } catch { m = { title: 'משימה', body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'משימה', { body: m.body || '', tag: m.tag, icon: 'icon.png', badge: 'icon.png', lang: 'he', dir: 'rtl', data: { url: './#today' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = all.find(c => c.url.includes('/insurance-tasks/'));
    if (w) { await w.focus(); return; }
    await self.clients.openWindow(new URL('./', self.registration.scope).href);
  })());
});
