// service-worker.js — cache do app shell para funcionamento offline.
//
// REGRA DURA: este arquivo só mexe na Cache API. Nunca em localStorage nem em
// IndexedDB — é lá que vivem o snapshot da carteira e, na Entrega 3, a fila de
// baixas ainda não sincronizadas. Apagar isso é apagar dinheiro registrado.

const CACHE = 'ef-shell-v2';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      // Remove apenas caches de versões ANTERIORES deste app.
      caches.keys().then((names) => Promise.all(
        names.filter((name) => name !== CACHE).map((name) => caches.delete(name)),
      )),
      self.clients.claim(),
    ]),
  );
});

// ── Avisos (Web Push) ──────────────────────────────────────────────────────
// Não mexe em cache, localStorage nem IndexedDB. O servidor manda JSON
// { title, body, tag, url }; "tag" evita empilhar avisos do mesmo tipo.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) { data = { body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'Juros Certo';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag || 'cobrador',
    renotify: true,
    data: { url: data.url || '/?open=cobrancas' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/?open=cobrancas';
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (open) {
      await open.focus();
      open.postMessage({ type: 'ef-open-collection', url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Só mexe no que é nosso. Supabase e qualquer outra origem passam direto —
  // dado de API não entra em cache de shell.
  if (url.origin !== self.location.origin) return;

  // /version.json é o termômetro de "há versão nova": NUNCA passa pelo cache.
  // Sem respondWith o navegador vai direto à rede (e o app trata falha como offline).
  if (url.pathname === '/version.json') return;

  // Navegação: tenta a rede primeiro (para pegar deploy novo), cai no cache.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put('/index.html', copy));
          return response;
        })
        .catch(() => caches.match('/index.html').then((cached) => cached
          || new Response('Sem conexão e sem cópia local do app.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          }))),
    );
    return;
  }

  // Assets com hash são imutáveis: cache primeiro, rede só na primeira vez.
  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request).then((response) => {
      if (response.ok && response.type === 'basic') {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy));
      }
      return response;
    })),
  );
});
