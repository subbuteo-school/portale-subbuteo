/* Service Worker del Portale Subbuteo
 * - Pagina HTML: prima la rete (così un aggiornamento si vede subito), copia salvata se la rete è lenta o assente.
 * - Icone e manifest: serviti subito dalla cache, aggiornati in background.
 * - Dati JSON di Firebase: network-first con timeout; se la rete è lenta o assente
 *   risponde con l'ultimo stato salvato e lo segnala con l'header X-Portale-Cache: 1.
 * - Iscrizioni (/iscrizioni): mai in cache, contengono e-mail e telefoni.
 * - Font Google: cache-first.
 * Aumentare VERSIONE a ogni pubblicazione di nuovi file statici.
 */
const VERSIONE = 'portale-v19';
const CACHE_STATICA = VERSIONE + '-statica';
const CACHE_DATI = 'portale-dati';
const CACHE_FONT = 'portale-font';
const STATICI = [
  './portale-subbuteo.html',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png'
];
const TIMEOUT_RETE_MS = 5000;
const TIMEOUT_PAGINA_MS = 3000;

self.addEventListener('install', (evento) => {
  evento.waitUntil(
    caches.open(CACHE_STATICA)
      .then((cache) => cache.addAll(STATICI))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (evento) => {
  const tenere = new Set([CACHE_STATICA, CACHE_DATI, CACHE_FONT]);
  evento.waitUntil(
    caches.keys()
      .then((nomi) => Promise.all(nomi.filter((n) => n.startsWith('portale-') && !tenere.has(n)).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (evento) => {
  const richiesta = evento.request;
  if (richiesta.method !== 'GET') return;
  const url = new URL(richiesta.url);

  if (url.hostname.endsWith('firebasedatabase.app') && url.pathname.endsWith('.json')) {
    if (url.pathname.startsWith('/iscrizioni')) return;
    evento.respondWith(networkFirst(evento, richiesta));
    return;
  }
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    evento.respondWith(cacheFirst(richiesta, CACHE_FONT));
    return;
  }
  if (url.origin === self.location.origin && url.pathname.endsWith('/portale-subbuteo.html')) {
    evento.respondWith(paginaAggiornata(evento, richiesta));
    return;
  }
  if (url.origin === self.location.origin && STATICI.some((p) => url.pathname.endsWith(p.slice(1)))) {
    evento.respondWith(staleWhileRevalidate(evento, richiesta));
  }
});

async function paginaAggiornata(evento, richiesta) {
  const cache = await caches.open(CACHE_STATICA);
  const chiave = new URL(richiesta.url);
  chiave.search = '';
  chiave.hash = '';
  // no-cache: salta anche la copia che GitHub Pages fa tenere al browser per 10 minuti
  const dallaRete = fetch(chiave.href, { cache: 'no-cache' }).then(async (risposta) => {
    if (risposta && risposta.ok) await cache.put(chiave.href, risposta.clone());
    return risposta;
  });
  evento.waitUntil(dallaRete.catch(() => null));
  const scadenza = new Promise((risolvi) => setTimeout(() => risolvi(null), TIMEOUT_PAGINA_MS));
  const risposta = await Promise.race([dallaRete.catch(() => null), scadenza]);
  if (risposta && risposta.ok) return risposta;
  const salvata = await cache.match(chiave.href);
  if (salvata) return salvata;
  return dallaRete.catch(() => new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
}

async function staleWhileRevalidate(evento, richiesta) {
  const cache = await caches.open(CACHE_STATICA);
  // ignoreSearch: la pagina aperta con ?torneo=ID usa la stessa copia in cache
  const inCache = await cache.match(richiesta, { ignoreSearch: true });
  const dallaRete = fetch(richiesta)
    .then((risposta) => {
      if (risposta && risposta.ok) {
        const chiave = new URL(richiesta.url);
        chiave.search = '';
        cache.put(chiave.href, risposta.clone());
      }
      return risposta;
    })
    .catch(() => null);
  if (inCache) {
    evento.waitUntil(dallaRete);
    return inCache;
  }
  const risposta = await dallaRete;
  return risposta || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

async function networkFirst(evento, richiesta) {
  const cache = await caches.open(CACHE_DATI);
  const chiave = richiesta.url;

  const dallaRete = fetch(richiesta, { cache: 'no-store' }).then(async (risposta) => {
    if (risposta && risposta.ok) await cache.put(chiave, risposta.clone());
    return risposta;
  });
  // L'aggiornamento della cache continua anche se rispondiamo prima con la copia salvata
  evento.waitUntil(dallaRete.catch(() => null));

  const scadenza = new Promise((risolvi) => setTimeout(() => risolvi('timeout'), TIMEOUT_RETE_MS));
  try {
    const esito = await Promise.race([dallaRete, scadenza]);
    if (esito !== 'timeout') return esito;
    const salvata = await cache.match(chiave);
    if (salvata) return marcaDaCache(salvata);
    return await dallaRete;
  } catch (errore) {
    const salvata = await cache.match(chiave);
    if (salvata) return marcaDaCache(salvata);
    return new Response(JSON.stringify({ errore: 'offline' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }
}

async function marcaDaCache(risposta) {
  const corpo = await risposta.blob();
  const intestazioni = new Headers(risposta.headers);
  intestazioni.set('X-Portale-Cache', '1');
  intestazioni.set('Access-Control-Expose-Headers', 'X-Portale-Cache');
  return new Response(corpo, { status: 200, statusText: 'OK', headers: intestazioni });
}

async function cacheFirst(richiesta, nomeCache) {
  const cache = await caches.open(nomeCache);
  const inCache = await cache.match(richiesta);
  if (inCache) return inCache;
  try {
    const risposta = await fetch(richiesta);
    if (risposta && (risposta.ok || risposta.type === 'opaque')) cache.put(richiesta, risposta.clone());
    return risposta;
  } catch (errore) {
    return new Response('', { status: 504 });
  }
}
