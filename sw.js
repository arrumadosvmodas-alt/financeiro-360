/**
 * Financeiro 360 - Service Worker
 * Cacheia apenas o "app shell" (arquivos estáticos locais) para permitir abrir o app
 * offline ou com conexão instável. Chamadas a APIs externas (Supabase, Banco Central,
 * brapi.dev) e CDNs nunca são interceptadas — sempre vão direto para a rede, já que
 * são dados financeiros que precisam estar sempre atualizados.
 */

const CACHE_VERSION = 'f360-shell-v3';
const APP_SHELL = [
  './',
  './index.html',
  './app.js',
  './manifest.json',
  './icons/icon-48.png',
  './icons/icon-72.png',
  './icons/icon-96.png',
  './icons/icon-128.png',
  './icons/icon-144.png',
  './icons/icon-152.png',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-192-text.png',
  './icons/icon-384.png',
  './icons/icon-384-text.png',
  './icons/icon-512.png',
  './icons/icon-512-text.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

// Arquivos de código (HTML/JS) usam "network-first": sempre tenta buscar a versão mais
// recente primeiro, e só cai para o cache se estiver offline. Isso evita ficar preso
// numa versão antiga do app depois de um deploy.
const NETWORK_FIRST = ['./', './index.html', './app.js'];

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Só intercepta GET do próprio domínio (o app shell). Tudo que for de outra
  // origem (Supabase, CDNs, APIs de índices) passa direto pela rede.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) {
    return;
  }

  const path = url.pathname.endsWith('/') ? './' : `.${url.pathname}`;
  const isNetworkFirst = NETWORK_FIRST.some((p) => path.endsWith(p.replace('./', '')) || path === p);

  if (isNetworkFirst) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response && response.ok) {
            const clone = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Demais arquivos estáticos (ícones, manifest): "stale-while-revalidate" — responde
  // rápido com o cache e atualiza em segundo plano, já que raramente mudam.
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((response) => {
          if (response && response.ok) {
            const clone = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
