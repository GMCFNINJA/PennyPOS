// Guarda só os ficheiros da aplicação, para abrir sem rede (mostra OFFLINE).
// Nunca guarda respostas do Supabase: contas, pagamentos e sessões vêm sempre do servidor.
const CACHE = 'pennypos-v2';
const SHELL = ['./', 'manifest.webmanifest', 'css/base.css', 'css/store.css', 'css/dashboard.css', 'css/print.css', 'icons/logo.png', 'fonts/archivo.woff2', 'icons/icon-192.png',
  ...['account', 'api', 'app', 'catalog', 'config', 'dashboard', 'drafts', 'export', 'floor', 'history', 'order', 'prints', 'pwa', 'reports', 'rooms', 'session', 'setup', 'theme', 'ui', 'util', 'vendor/supabase'].map((f) => `js/${f}.js`)]
  .map((f) => new URL(f, self.registration.scope).href);

self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith('pennypos-') && x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())));

// Rede primeiro: com ligação usa-se sempre a versão publicada mais recente.
self.addEventListener('fetch', (e) => {
  const url = e.request.url.split(/[?#]/)[0].replace(/\/index\.html$/, '/');
  if (e.request.method !== 'GET' || !SHELL.includes(url)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const r = await fetch(url, { cache: 'no-cache' });
      if (r.ok) e.waitUntil(cache.put(url, r.clone()));
      return r.ok ? r : (await cache.match(url)) ?? r;
    } catch (err) { const r = await cache.match(url); if (r) return r; throw err; }
  })());
});
