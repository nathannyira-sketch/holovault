// Service worker : appli utilisable hors ligne + cache des images de cartes
const VERSION = 'holovault-v25';
const SHELL = [
  './', './index.html', './css/styles.css', './manifest.webmanifest',
  './js/app.js', './js/api.js', './js/db.js', './js/i18n.js', './js/icons.js', './js/charts.js', './js/scanner.js', './js/match.js',
  './js/text.js', './js/catalog.js', './js/rectify.js', './js/identify.js', './data/extras.json',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png',
];
const IMG_CACHE = 'holovault-img-v2';
const DATA_CACHE = 'holovault-data-v1'; // catalogues de reconnaissance (quelques Mo), gardés d'une version à l'autre
const IMG_MAX = 2500; // nombre max d'images gardées
// Hôtes qui autorisent le CORS : on les télécharge en mode « cors » pour obtenir une réponse lisible.
// (Une réponse « opaque » compte pour ~7 Mo dans le quota du navigateur : quelques centaines
//  de miniatures suffisaient à saturer le stockage et à ralentir tout le téléphone.)
const CORS_HOSTS = ['assets.tcgdex.net', 'cards.scryfall.io', 'svgs.scryfall.io', 'tcgplayer-cdn.tcgplayer.com', 'fonts.gstatic.com', 'fonts.googleapis.com', 'cdn.jsdelivr.net'];
const OTHER_IMG_HOSTS = ['images.ygoprodeck.com'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION)
    // « reload » : ignore la copie de 10 min du navigateur, sinon une mise à jour peut réinstaller d'anciens fichiers
    .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  // supprime les anciens caches, dont l'ancien cache d'images rempli de réponses opaques
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => ![VERSION, IMG_CACHE, DATA_CACHE].includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

let puts = 0;
async function trim() {
  const cache = await caches.open(IMG_CACHE);
  const keys = await cache.keys();
  if (keys.length > IMG_MAX) await Promise.all(keys.slice(0, keys.length - IMG_MAX).map(k => cache.delete(k)));
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Fichiers de l'appli : toujours ceux de la version installée, jamais un mélange de deux versions.
  // Une mise à jour = nouveau numéro VERSION : tous les fichiers sont remplacés d'un coup.
  if (url.origin === location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      // catalogue complémentaire (cartes et prix) : toujours la dernière version si le réseau répond
      // Catalogues de reconnaissance : l'adresse contient leur version (?v=…), on ne retélécharge que s'ils changent
      if (/\/data\/index-\w+\.(json|bin)$/.test(url.pathname) && url.search) {
        const store = await caches.open(DATA_CACHE);
        const known = await store.match(req.url);
        if (known) return known;
        const res = await fetch(req.url);
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil((async () => {
            for (const k of await store.keys()) if (new URL(k.url).pathname === url.pathname) await store.delete(k);
            await store.put(req.url, copy);
          })());
        }
        return res;
      }
      if (/\/data\/(extras|index-meta)\.json$/.test(url.pathname)) {
        try {
          const res = await fetch(req, { cache: 'no-cache' });
          if (res.ok) { cache.put(req, res.clone()); return res; }
        } catch { /* hors ligne */ }
        return (await cache.match(req, { ignoreSearch: true })) || Response.error();
      }
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      return fetch(req).catch(() => cache.match('./index.html'));
    })());
    return;
  }

  const cors = CORS_HOSTS.includes(url.hostname);
  if (!cors && !OTHER_IMG_HOSTS.includes(url.hostname)) return; // APIs de prix : toujours le réseau

  // Images de cartes, polices et moteur OCR : cache d'abord
  e.respondWith((async () => {
    const cache = await caches.open(IMG_CACHE);
    const hit = await cache.match(req.url);
    if (hit) return hit;
    let res;
    // Serveur d'images TCGplayer muet depuis 8 s : on rend la main, la page essaie alors l'autre serveur
    const slow = url.hostname === 'tcgplayer-cdn.tcgplayer.com' ? new Promise(r => setTimeout(r, 8000, Response.error())) : null;
    const first = p => (slow ? Promise.race([p, slow]) : p);
    if (cors) {
      try { res = await first(fetch(req.url, { mode: 'cors', credentials: 'omit', cache: 'reload' })); } catch { res = null; }
    }
    if (!res) res = await first(fetch(req));
    if (res.ok && res.type !== 'opaque') { // jamais de réponse opaque en cache
      cache.put(req.url, res.clone());
      if (++puts % 200 === 0) e.waitUntil(trim());
    }
    return res;
  })());
});
