import { db } from './db.js';
import { providers, market, fetchRate, marketLinks, cmOfferUrl, GAMES, listSets, fullTotal, correctNames, warmDictionary, setCards, normNum, setRate, isPromoSet, cardFinishes, reprintsOf, SET_FAMILY, ygoKey, ygoVersions, ygoCodeFor, ygoPrice, ygoPricesReady, ygoBogus, YGO_EXT, PLAYABLE } from './api.js';
import { identify } from './identify.js';
import { warmCatalog, loadCatalog, ygoName } from './catalog.js';
import { RATIO } from './rectify.js';
import { visualScores } from './match.js';
import * as scanner from './scanner.js';
import { t, setLang, getLang } from './i18n.js';
import { lineChart, sparkline, donut, bars } from './charts.js';
import { icon } from './icons.js';

// ---------------------------------------------------------------- état
const DEFAULTS = {
  uiLang: (navigator.language || 'fr').toLowerCase().startsWith('fr') ? 'fr' : 'en',
  cardLang: 'fr', currency: 'EUR', game: 'pokemon',
  condAdjust: true, autoRefresh: true, lastRefresh: 0,
  rate: 0.91, view: 'grid', sort: 'value', setLock: {},
};
const COND = { NM: 1, EX: 0.85, GD: 0.7, LP: 0.55, PL: 0.4, PO: 0.25 };
const VARIANTS = ['normal', 'holo', 'reverse', 'first'];
const S = { cards: [], settings: { ...DEFAULTS }, filter: { q: '', game: 'all', dupes: false }, valueHistory: [], route: null };

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const view = $('#view');
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const inCollection = c => (c.list || 'collection') === 'collection';

// ---------------------------------------------------------------- ESPACES : Pokémon et Yu-Gi-Oh! sont séparés partout
const space = () => S.settings.space || S.settings.game;
const inSpace = c => c.game === space();
const mineHere = () => S.cards.filter(c => inCollection(c) && inSpace(c));
function drawGames() {
  // Magic n'apparaît que s'il reste d'anciennes cartes Magic
  const list = [...PLAYABLE, ...(S.cards.some(c => c.game === 'mtg') ? ['mtg'] : [])];
  $('#games').innerHTML = list.map(g => `<button data-g="${g}" class="${g === space() ? 'on' : ''}" aria-pressed="${g === space()}">${GAMES[g].label}</button>`).join('');
}
function setSpace(g) {
  if (PLAYABLE.includes(g)) S.settings.game = g; // le scanner et la recherche suivent
  if (g !== space()) Object.assign(S, { filter: { q: '', game: 'all', dupes: false }, fanUid: null, back: null, setAt: null, heroShown: null });
  S.settings.space = g;
  saveSettings();
  drawGames();
}
// Les cartes Yu-Gi-Oh! sont listées dans la langue choisie, même si une carte a été enregistrée en anglais
const langOf = g => (g.game === 'yugioh' ? S.settings.cardLang : g.lang || S.settings.cardLang);
// Met une carte Yu-Gi-Oh! dans une langue : code, éditions et nom
function setYgoLang(c, lang, cat) {
  c.lang = lang;
  c.number = ygoCodeFor(c.number, lang);
  c.printings = c.printings?.map(p => ({ ...p, code: ygoCodeFor(p.code, lang) }));
  const name = cat && ['fr', 'en'].includes(lang) && ygoName(cat, String(c.apiId), lang);
  if (name) c.name = name;
}

// ---------------------------------------------------------------- argent
const locale = () => (getLang() === 'fr' ? 'fr-FR' : 'en-US');
function money(v, cur = S.settings.currency) {
  if (v == null || isNaN(v)) return '—';
  return new Intl.NumberFormat(locale(), { style: 'currency', currency: cur, maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 }).format(v);
}
function pct(v) {
  if (v == null || !isFinite(v)) return '';
  return `${v > 0 ? '+' : ''}${new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(v * 100)} %`;
}
function convert(v, from, to) {
  if (v == null) return null;
  if (from === to) return v;
  const r = S.settings.rate || 0.91; // 1 USD = r EUR
  return from === 'USD' ? v * r : v / r;
}
const condFactor = c => (S.settings.condAdjust && !c.grade ? COND[c.condition || 'NM'] ?? 1 : 1);

// Valeur unitaire dans la devise choisie (key = 'eur' | 'avg30' | 'avg7' | 'avg1')
function unitValue(c, cur = S.settings.currency, key = 'eur') {
  if (c.customValue != null && c.customValue !== '') return convert(+c.customValue, c.customCur || 'EUR', cur);
  const m = market(c);
  let v = null;
  if (key !== 'eur' && m[key] != null) v = convert(m[key], 'EUR', cur);
  else if (cur === 'EUR') v = m.eur ?? convert(m.usd, 'USD', 'EUR');
  else v = m.usd ?? convert(m.eur, 'EUR', 'USD');
  return v == null ? null : v * condFactor(c);
}
const lineValue = (c, cur, key) => (unitValue(c, cur, key) || 0) * (c.qty || 1);
const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);

function trendOf(c) {
  const m = market(c);
  if (m.eur && m.avg30) return (m.eur - m.avg30) / m.avg30;
  const h = (c.history || []).filter(p => p.eur ?? p.usd);
  if (h.length >= 2) {
    const a = h[0].eur ?? h[0].usd, b = h[h.length - 1].eur ?? h[h.length - 1].usd;
    if (a) return (b - a) / a;
  }
  return null;
}
function trendBadge(tr, small = true) {
  if (tr == null) return '';
  const cls = tr > 0.03 ? 'up' : tr < -0.03 ? 'down' : 'flat';
  return `<span class="trend ${cls} ${small ? 'sm' : ''}">${icon(cls === 'up' ? 'up' : cls === 'down' ? 'down' : 'flat')}${pct(tr)}</span>`;
}
// ---------- versions (normale, holo, reverse, 1re édition, motifs, tampons)
// Clé de la version d'une carte enregistrée : finition (Pokémon), ou code + rareté + série (Yu-Gi-Oh!)
const finKey = c => (c.game === 'yugioh' ? ygoKey(c) : c.variant || 'normal');
const finType = c => c.variantType || (['holo', 'reverse', 'first'].includes(c.variant) ? c.variant : 'normal');
// Nom complet d'une version ; f : version ({ key, type, label, group }) ou carte enregistrée
function finishName(f) {
  if (f.game === 'yugioh' && !f.key) {
    return ygoVersions(f.printings, f.set).find(v => v.key === ygoKey(f))?.label || f.rarity || '—';
  }
  const key = f.key || f.variant || 'normal', type = f.key ? f.type : finType(f);
  const label = f.key ? f.label : f.variantLabel, group = f.key ? f.group : f.variantGroup;
  if (!label) return t('var_' + (VARIANTS.includes(key) ? key : type));
  return group === 'pattern' || type !== 'normal' ? `${t('var_' + type)} ${label}` : label;
}
// Reflet fidèle à la vraie carte : illustration (holo), tout sauf l'illustration (reverse) ou carte entière
function finClass(c) {
  const type = finType(c), tier = rarityTier(c);
  if (c.variantGroup === 'pattern') return 'foil fin-reverse fin-pattern';
  // Yu-Gi-Oh! : Super Rare = illustration brillante, Ultra et au-delà = toute la carte ; Magic : selon la finition
  // Yu-Gi-Oh! : un reflet propre à chaque rareté (nom doré, illustration étendue, stries Secret, rayons GMR…)
  if (c.game === 'yugioh') { const s = ygoStyle(c.rarity); return s ? `foil yr yr-${s}` : ''; }
  if (c.game !== 'pokemon') return type !== 'normal' || /rare|ultra|secret|mythic|foil|star/i.test(c.rarity || '') ? 'foil fin-full' : '';
  if (type === 'reverse') return 'foil fin-reverse';
  if (tier === 'epic' || tier === 'legend') return 'foil fin-full';
  return type === 'holo' ? 'foil fin-holo' : '';
}
const finBadge = (c, always = false) => (c.game === 'yugioh' ? (c.rarity ? `<span class="fin-badge">${esc(finishName(c))}</span>` : '') : c.game === 'pokemon' && (always || finType(c) !== 'normal' || c.variantLabel)
  ? `<span class="fin-badge ${c.variantLabel ? 'special' : finType(c)}">${esc(finishName(c))}</span>` : '');
const slotBadge = f => `<span class="fin-badge ${f.label || f.variantLabel ? 'special' : f.type || finType(f)}">${esc(f.label || f.variantLabel || finishName(f))}</span>`;
const lightFinishes = l => l?.map(({ pricing, ...f }) => f);
const setFinish = (c, f, basePricing) => Object.assign(c, c.game === 'yugioh' ? {
  number: f.code, rarity: f.rarity, set: f.set, setId: f.code.split('-')[0], pricingRaw: { ...(basePricing || c.pricingRaw), tcg: f.tcg, set_price: undefined },
} : {
  variant: f.key, variantType: f.type, variantLabel: f.label || '', variantGroup: f.group,
  pricingRaw: f.pricing || basePricing, baseCm: basePricing?.cardmarket?.idProduct,
});
// Reporte prix et versions d'une fiche à jour sur une carte enregistrée
function applyPricing(c, d) {
  if (c.game === 'pokemon' && d.finishes?.length) {
    let f = d.finishes.find(x => x.key === (c.variant || 'normal'));
    // carte notée « normale » alors qu'elle n'existe qu'en holo (erreur de la base pour les séries récentes)
    if (!f && (c.variant || 'normal') === 'normal') f = d.finishes.find(x => x.key === 'holo');
    c.finishes = lightFinishes(d.finishes);
    if (f) return setFinish(c, f, d.pricingRaw);
    if (String(c.variant).startsWith('x:')) return; // version retirée de la base : on garde son dernier prix
  }
  if (c.game === 'yugioh') {
    // prix de la version possédée ; on garde l'ancien si les prix par version n'ont pas pu être chargés
    const tcg = d.finishes?.find(f => f.key === finKey(c))?.tcg;
    c.pricingRaw = { ...d.pricingRaw, tcg: tcg !== undefined ? tcg : c.pricingRaw?.tcg };
    if (d.printings?.length) c.printings = d.printings;
    return;
  }
  c.pricingRaw = d.pricingRaw;
}

// Met à jour le prix exact de chaque carte Yu-Gi-Oh! dès que le fichier des prix est chargé
async function syncYgoPrices() {
  if (!S.cards.some(c => c.game === 'yugioh') || !await ygoPricesReady()) return;
  const changed = [];
  for (const c of S.cards.filter(x => x.game === 'yugioh')) {
    let fixed = false;
    // « New » n'est pas une rareté : c'est la version Extended Art quand elle existe
    if (ygoBogus(c.rarity) && ygoPrice(c.set, c.number || '', YGO_EXT)) { c.rarity = YGO_EXT; fixed = true; }
    const version = ygoVersions(c.printings, c.set).find(v => v.key === finKey(c));
    const tcg = version ? version.tcg : ygoPrice(c.set, c.number || '', c.rarity);
    const old = c.pricingRaw?.tcg;
    if (!fixed && JSON.stringify(old || null) === JSON.stringify(tcg || null)) continue;
    // changement de source : l'ancien historique (prix commun à toutes les raretés) fausserait la tendance
    if (!old !== !tcg || fixed) c.history = [];
    c.pricingRaw = { ...c.pricingRaw, tcg: tcg || null, set_price: undefined };
    c.priceUpdated = Date.now();
    pushHistory(c);
    changed.push(c);
  }
  if (!changed.length) return;
  await db.putMany(changed);
  await snapshotValue();
  if (!sheets.length && S.route !== 'scan' && S.route !== 'set' && window.scrollY < 80) rerender();
}

// ---------------------------------------------------------------- persistance
async function saveSettings() { await db.setMeta('settings', S.settings); }
async function saveCard(c) {
  const i = S.cards.findIndex(x => x.uid === c.uid);
  if (i >= 0) S.cards[i] = c; else S.cards.push(c);
  await db.put(c);
}
function pushHistory(c) {
  const m = market(c);
  if (m.eur == null && m.usd == null) return;
  const p = { t: Date.now(), eur: m.eur, usd: m.usd };
  const h = c.history || (c.history = []);
  if (h.length && sameDay(h[h.length - 1].t, p.t)) h[h.length - 1] = p; else h.push(p);
  if (h.length > 180) h.splice(0, h.length - 180);
}
async function snapshotValue() {
  const col = S.cards.filter(inCollection);
  const p = { t: Date.now(), eur: sum(col, c => lineValue(c, 'EUR')), usd: sum(col, c => lineValue(c, 'USD')), n: sum(col, c => c.qty || 1), by: {}, ygo: 2 };
  for (const g of new Set(col.map(c => c.game))) {
    const l = col.filter(c => c.game === g);
    p.by[g] = { eur: sum(l, c => lineValue(c, 'EUR')), usd: sum(l, c => lineValue(c, 'USD')) };
  }
  const h = S.valueHistory;
  if (h.length && sameDay(h[h.length - 1].t, p.t)) h[h.length - 1] = p; else h.push(p);
  if (h.length > 400) h.splice(0, h.length - 400);
  await db.setMeta('valueHistory', h);
}

// ---------------------------------------------------------------- UI : toasts & feuilles
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = msg;
  $('#toast-root').appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const close = () => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); };
  const timer = setTimeout(close, 2800);
  return { el, update: m => { el.innerHTML = m; }, close: () => { clearTimeout(timer); close(); }, keep: () => clearTimeout(timer) };
}

const sheets = [];
function openSheet(html, { cls = '', onClose } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="sheet-backdrop"></div>
    <div class="sheet ${cls}" role="dialog" aria-modal="true">
      <div class="sheet-grip"><span></span></div>
      <button class="icon-btn sheet-close" aria-label="${t('close')}">${icon('x')}</button>
      <div class="sheet-body">${html}</div>
    </div>`;
  $('#sheet-root').appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  wrap.querySelector('.sheet-backdrop').onclick = closeSheet;
  wrap.querySelector('.sheet-close').onclick = closeSheet;
  enableSwipeDown(wrap.querySelector('.sheet'));
  sheets.push({ wrap, onClose });
  history.pushState({ sheet: sheets.length }, '');
  document.body.classList.add('has-sheet');
  return wrap.querySelector('.sheet-body');
}
function closeSheet() { if (sheets.length) history.back(); }
function closeSheets(n = sheets.length) { if (n > 0) history.go(-Math.min(n, sheets.length)); }
function popSheet() {
  const s = sheets.pop();
  if (!s) return;
  s.wrap.classList.remove('open');
  setTimeout(() => s.wrap.remove(), 320);
  s.onClose?.();
  if (!sheets.length) document.body.classList.remove('has-sheet');
}
window.addEventListener('popstate', e => {
  const depth = e.state?.sheet || 0;
  while (sheets.length > depth) popSheet();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
function enableSwipeDown(sheet) {
  const grip = sheet.querySelector('.sheet-grip');
  let y0 = null, dy = 0;
  grip.addEventListener('touchstart', e => { y0 = e.touches[0].clientY; sheet.style.transition = 'none'; }, { passive: true });
  grip.addEventListener('touchmove', e => {
    if (y0 == null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    sheet.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  grip.addEventListener('touchend', () => {
    sheet.style.transition = '';
    sheet.style.transform = '';
    if (dy > 90) closeSheet();
    y0 = null; dy = 0;
  });
}

// Effet holographique : inclinaison au doigt / à la souris / au gyroscope
function bindTilt(root) {
  $$('[data-tilt]', root).forEach(el => {
    const set = (px, py) => {
      el.style.setProperty('--rx', `${(0.5 - py) * 20}deg`);
      el.style.setProperty('--ry', `${(px - 0.5) * 24}deg`);
      el.style.setProperty('--mx', `${px * 100}%`);
      el.style.setProperty('--my', `${py * 100}%`);
      el.style.setProperty('--o', '1');
    };
    el.addEventListener('pointermove', e => {
      const r = el.getBoundingClientRect();
      set((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    });
    el.addEventListener('pointerleave', () => {
      el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); el.style.setProperty('--o', '0.35');
    });
    el._tilt = set;
  });
}
window.addEventListener('deviceorientation', e => {
  if (e.beta == null || !sheets.length) return;
  const px = Math.min(1, Math.max(0, 0.5 + (e.gamma || 0) / 50));
  const py = Math.min(1, Math.max(0, 0.5 + ((e.beta || 0) - 45) / 50));
  $$('.sheet-wrap.open [data-tilt]').forEach(el => el._tilt?.(px, py));
});

function cardVisual(c, cls = '') {
  const src = c.image || c.thumb || c.photo || '';
  return `<div class="holo-card ${finClass(c)} ${rk(c)} ${cls}" data-tilt>
    ${src ? `<img src="${esc(src)}" alt="${esc(c.name)}" ${c.photo ? `onerror="this.onerror=null;this.src='${c.photo}'"` : ''}>` : `<div class="ph">${icon('cards')}</div>`}
    <div class="shine"></div><div class="glare"></div>
  </div>`;
}
// Image qui ne se charge pas : on réessaie avant de l'abandonner. Les images TCGplayer (promos, McDonald's…)
// existent aussi sur un second serveur, avec le même identifiant de produit.
// Écoute en phase de capture : passe avant les « onerror » des images, qui ne s'exécutent qu'en dernier recours.
document.addEventListener('error', e => {
  const im = e.target;
  if (im?.tagName !== 'IMG' || !navigator.onLine) return;
  if (!/tcgplayer\.com|assets\.tcgdex\.net|images\.ygoprodeck\.com|cards\.scryfall\.io/.test(im.src)) return;
  const n = +im.dataset.try || 0;
  const first = im.dataset.first || im.src;
  const tcgp = first.match(/tcgplayer-cdn\.tcgplayer\.com\/product\/(\d+)_(\w+)\.jpg/);
  if (n > (tcgp ? 1 : 0)) return; // toutes les solutions ont échoué
  e.stopImmediatePropagation();
  im.dataset.first = first;
  im.dataset.try = n + 1;
  if (tcgp && !n) im.src = `https://product-images.tcgplayer.com/${tcgp[2] === '200w' ? 'fit-in/437x437/' : ''}${tcgp[1]}.jpg`;
  else setTimeout(() => { if (im.isConnected) im.src = first; }, 2000);
}, true);

function thumbImg(src, alt = '') {
  return `<div class="ph"></div>${src ? `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async" onerror="this.remove()">` : ''}`;
}

// ---------------------------------------------------------------- navigation
const routes = {
  collection: renderCollection,
  sets: renderSets,
  set: renderSet,
  wishlist: () => renderList('wishlist'),
  stats: renderStats,
  settings: renderSettings,
  scan: renderScan,
};
function go() {
  const [r, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  const name = routes[r] ? r : 'collection';
  try { S.param = decodeURIComponent(rest.join('/')); } catch { S.param = ''; }
  drawGames();
  if (S.route === 'scan' && name !== 'scan') scanner.stopCamera();
  S.route = name;
  document.body.dataset.route = name;
  view.onclick = null;
  $$('.tabbar [data-route], .topbar [data-route]').forEach(b => b.classList.toggle('active', b.dataset.route === (name === 'set' ? 'sets' : name)));
  routes[name]();
  if (name === 'scan') return;
  // au retour d'une série, on retrouve sa place dans la page précédente
  const y = S.back?.route === name ? S.back.y : 0;
  if (name !== 'set') S.back = null;
  window.scrollTo(0, y);
  if (y) setTimeout(() => window.scrollTo(0, y), 0);
}
window.addEventListener('hashchange', go);

// Redessine la page courante en gardant la position de défilement
function rerender() {
  const y = window.scrollY;
  routes[S.route]?.();
  window.scrollTo(0, y);
  setTimeout(() => window.scrollTo(0, y), 0); // après l'insertion du classeur complet
}

function applyStaticI18n() {
  document.documentElement.lang = getLang();
  $$('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
}

// ---------------------------------------------------------------- COLLECTION / WISHLIST
function lastUpdateText() {
  const ts = S.settings.lastRefresh;
  if (!ts) return t('neverUpdated');
  const mins = Math.round((Date.now() - ts) / 60000);
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  if (mins < 60) return `${t('updated')} ${rtf.format(-mins, 'minute')}`;
  if (mins < 1440) return `${t('updated')} ${rtf.format(-Math.round(mins / 60), 'hour')}`;
  return `${t('updated')} ${rtf.format(-Math.round(mins / 1440), 'day')}`;
}

function tileHTML(c) {
  const v = unitValue(c);
  return `<button class="tile" data-uid="${c.uid}">
    <div class="tile-img ${finClass(c)} ${rk(c)}">${thumbImg(c.thumb || c.image || c.photo, c.name)}${rarityMark(c)}
      ${(c.qty || 1) > 1 ? `<span class="qty">×${c.qty}</span>` : ''}
      ${c.grade ? `<span class="grade">${esc(c.grade)}</span>` : ''}
      ${finBadge(c)}

    </div>
    <div class="tile-meta">
      <div class="tile-name">${esc(c.name)}</div>
      <div class="tile-sub">${esc(c.set || '')}${c.number ? ` · ${esc(c.number)}` : ''}</div>
      <div class="tile-price"><b>${money(v)}</b>${trendBadge(trendOf(c))}</div>
    </div>
  </button>`;
}
function rowHTML(c) {
  const v = unitValue(c);
  const h = (c.history || []).map(p => p.eur ?? p.usd).filter(x => x != null);
  return `<button class="row" data-uid="${c.uid}">
    <div class="row-img">${thumbImg(c.thumb || c.image || c.photo, c.name)}</div>
    <div class="row-main">
      <div class="tile-name">${esc(c.name)} ${(c.qty || 1) > 1 ? `<span class="pill">×${c.qty}</span>` : ''}</div>
      <div class="tile-sub">${esc(c.set || '')}${c.number ? ` · ${esc(c.number)}` : ''}</div>
      <div class="tile-sub">${c.game === 'yugioh' ? finBadge(c) : `${c.game === 'pokemon' ? finBadge(c, true) : t('var_' + (c.variant || 'normal'))} ${esc(c.rarity || '')}`} · ${c.grade ? esc(c.grade) : c.condition || 'NM'}</div>
    </div>
    <div class="row-side">
      <b>${money(v)}</b>
      ${trendBadge(trendOf(c))}
      ${sparkline(h, { w: 64, h: 20, color: 'var(--accent2)' })}
    </div>
  </button>`;
}

function sortCards(arr) {
  const s = S.settings.sort;
  const by = {
    value: (a, b) => (unitValue(b) || 0) - (unitValue(a) || 0),
    value_asc: (a, b) => (unitValue(a) ?? Infinity) - (unitValue(b) ?? Infinity),
    rarity: (a, b) => rarityRank(b) - rarityRank(a) || (unitValue(b) || 0) - (unitValue(a) || 0),
    recent: (a, b) => (b.addedAt || 0) - (a.addedAt || 0),
    name: (a, b) => a.name.localeCompare(b.name),
    set: (a, b) => (a.set || '').localeCompare(b.set || '') || String(a.number).localeCompare(String(b.number), undefined, { numeric: true }),
    trend: (a, b) => (trendOf(b) ?? -9) - (trendOf(a) ?? -9),
  }[s];
  return arr.sort(by);
}

// Envies rangées par série (réglage retenu, activé par défaut)
const bySet = () => S.settings.wishBySet !== false;
// Cartes triées → une rubrique par série, dans l'ordre où la série apparaît pour le tri choisi
function groupBySet(arr) {
  const m = new Map();
  arr.forEach(c => { const k = setKey(c); if (!m.has(k)) m.set(k, []); m.get(k).push(c); });
  return [...m.entries()].flatMap(([key, cs]) => [{ head: true, key, game: cs[0].game, name: cs[0].set || '—', n: sum(cs, c => c.qty || 1), value: sum(cs, c => lineValue(c)) }, ...cs]);
}
const groupHeadHTML = h => `<${h.game === 'pokemon' ? `button type="button" data-set="${esc(h.key)}"` : 'div'} class="inv-group">
  <b>${esc(h.name)}</b><span>${h.n} ${t(h.n > 1 ? 'cards' : 'card')} · ${money(h.value)}</span>${h.game === 'pokemon' ? icon('back', 'fwd') : ''}</${h.game === 'pokemon' ? 'button' : 'div'}>`;

// ---------- inventaire (liste filtrable) : utilisé par « Toutes mes cartes » et la liste d'envies
function inventoryHTML(items, isCol) {
  if (!items.length) return '<div id="grid"></div>';
  return `
    <div class="toolbar">
      <label class="search">${icon('search')}<input id="q" type="search" placeholder="${t('searchCollection')}" value="${esc(S.filter.q)}" autocomplete="off"></label>
      <button class="icon-btn" id="toggle-view" aria-label="view">${icon(S.settings.view === 'grid' ? 'list' : 'grid')}</button>
    </div>
    <div class="chips">

      ${isCol ? `<button class="chip ${S.filter.dupes ? 'on' : ''}" id="dupes">${icon('copy')}${t('duplicates')}</button>`
        : `<button class="chip ${bySet() ? 'on' : ''}" id="by-set">${icon('cards')}${t('bySet')}</button>`}
      ${items.some(c => c.game === 'pokemon') ? `<label class="chip select ${S.filter.finish ? 'on' : ''}">${t('finish')}
        <select id="finish"><option value="">${t('allFinishes')}</option>${['normal', 'holo', 'reverse', 'first', 'special'].map(f =>
          `<option value="${f}" ${S.filter.finish === f ? 'selected' : ''}>${t(f === 'special' ? 'specialFinishes' : 'var_' + f)}</option>`).join('')}</select>
      </label>` : ''}
      <label class="chip select">${t('sortBy')}
        <select id="sort">${['value', 'value_asc', 'rarity', 'recent', 'name', 'set', 'trend'].map(s => `<option value="${s}" ${S.settings.sort === s ? 'selected' : ''}>${t('sort_' + s)}</option>`).join('')}</select>
      </label>
    </div>
    <div id="grid"></div>`;
}

function bindInventory(root, items, list) {
  const isCol = list === 'collection';
  const grid = $('#grid', root);
  const draw = () => {
    const q = S.filter.q.trim().toLowerCase();
    const arr = items.filter(c =>
      (!S.filter.dupes || !isCol || (c.qty || 1) > 1)
      && (!S.filter.finish || c.game === 'pokemon' && (S.filter.finish === 'special' ? !!c.variantLabel : c.variantGroup !== 'special' && finType(c) === S.filter.finish))
      && (!q || `${c.game === 'pokemon' ? finishName(c) : ''} ${c.name} ${c.set} ${c.number} ${c.rarity} ${c.notes || ''}`.toLowerCase().includes(q)));
    sortCards(arr);
    grid.className = S.settings.view === 'grid' ? 'grid' : 'rows';
    more?.disconnect(); endEl?.remove();
    if (!items.length) grid.innerHTML = emptyHTML(list);
    else if (!arr.length) grid.innerHTML = `<div class="empty small"><p>${t('noMatch')}</p></div>`;
    else drawChunks(!isCol && bySet() ? groupBySet(arr) : arr);
  };
  // grandes collections : les cartes sont ajoutées par paquets en approchant du bas de la liste
  let more = null, endEl = null;
  const drawChunks = arr => {
    more?.disconnect(); endEl?.remove();
    const card = S.settings.view === 'grid' ? tileHTML : rowHTML, step = 60;
    const fn = x => (x.head ? groupHeadHTML(x) : card(x));
    let shown = Math.min(step, arr.length);
    grid.innerHTML = arr.slice(0, shown).map(fn).join('');
    if (shown >= arr.length) return;
    const end = endEl = document.createElement('div');
    end.className = 'more-sentinel';
    grid.after(end);
    more = new IntersectionObserver(es => {
      if (!es[0].isIntersecting || !grid.isConnected) return;
      grid.insertAdjacentHTML('beforeend', arr.slice(shown, shown + step).map(fn).join(''));
      shown += step;
      if (shown >= arr.length) { more.disconnect(); end.remove(); }
    }, { rootMargin: '800px 0px' });
    more.observe(end);
  };
  draw();
  grid.addEventListener('click', e => {
    const b = e.target.closest('[data-uid]');
    if (b) openCard(b.dataset.uid);
    const s = e.target.closest('[data-set]');
    if (s) openSet(s.dataset.set);
    if (e.target.closest('#empty-search')) openSearch({ list });
  });
  $('#q', root)?.addEventListener('input', e => { S.filter.q = e.target.value; draw(); });

  $('#dupes', root)?.addEventListener('click', e => { S.filter.dupes = !S.filter.dupes; e.currentTarget.classList.toggle('on', S.filter.dupes); draw(); });
  $('#by-set', root)?.addEventListener('click', e => { S.settings.wishBySet = !bySet(); saveSettings(); e.currentTarget.classList.toggle('on', bySet()); draw(); });
  $('#finish', root)?.addEventListener('change', e => { S.filter.finish = e.target.value; e.target.parentElement.classList.toggle('on', !!S.filter.finish); draw(); });
  $('#sort', root)?.addEventListener('change', e => { S.settings.sort = e.target.value; saveSettings(); draw(); });
  $('#toggle-view', root)?.addEventListener('click', e => {
    S.settings.view = S.settings.view === 'grid' ? 'list' : 'grid';
    e.currentTarget.innerHTML = icon(S.settings.view === 'grid' ? 'list' : 'grid');
    saveSettings(); draw();
  });
}

function renderList(list) {
  const items = S.cards.filter(c => (c.list || 'collection') === list && inSpace(c));
  const total = sum(items, c => lineValue(c));
  const count = sum(items, c => c.qty || 1);
  view.innerHTML = `
    <h1 class="page-title">${t('tab_wishlist')}</h1>
    ${items.length ? `<section class="worth"><div><span>${t('wishlistValue')}</span><strong>${money(total)}</strong></div>
      <div class="worth-d"><span>${count} ${t(count > 1 ? 'cards' : 'card')}</span></div></section>` : ''}
    ${inventoryHTML(items, false)}`;
  bindInventory(view, items, list);
}

// ---------- regroupement par série
const setKey = c => `${c.game}|${c.game === 'yugioh' ? (c.set || '') : (c.setId || c.set || '')}`;
// Case du classeur : le numéro, ou la carte elle-même pour Yu-Gi-Oh! (plusieurs raretés et plusieurs codes par carte)
const slotKey = c => (c.game === 'yugioh' ? `id:${c.apiId}` : normNum(c.number));
const setMeta = {}; // clé → { logo, total, name } complétés depuis les listes de séries

function groupSets(items) {
  const m = new Map();
  for (const c of items) {
    const k = setKey(c);
    let g = m.get(k);
    if (!g) m.set(k, g = { key: k, game: c.game, setId: c.setId, set: c.set, name: c.set || '—', logo: c.setLogo || null, total: c.setTotal || null, lang: c.lang, cards: [] });
    g.cards.push(c);
    if (!g.logo && c.setLogo) g.logo = c.setLogo;
    if (!g.total && c.setTotal) g.total = c.setTotal;
  }
  for (const g of m.values()) {
    const meta = setMeta[g.key];
    // Promos : numérotation libre (trous, SM129…), on compte les cartes du classeur plutôt qu'un total officiel
    const promo = g.game === 'pokemon' && isPromoSet(g.setId);
    if (promo) g.total = null;
    if (meta) { g.logo = g.logo || meta.logo; g.total = g.total || meta.total; }
    g.value = sum(g.cards, c => lineValue(c));
    g.count = sum(g.cards, c => c.qty || 1);
    const nums = new Set(g.cards.map(slotKey));
    g.unique = nums.size;
    g.mainOwned = promo || g.game === 'yugioh' ? Math.min(g.unique, g.total || g.unique) : g.total ? [...nums].filter(n => /^\d+$/.test(n) && +n >= 1 && +n <= g.total).length : g.unique;
    g.extra = g.unique - g.mainOwned; // cartes « secrètes » au-delà du total officiel
    // Pokémon : le total complet (secrètes comprises) quand on le connaît ; toutes les cartes possédées comptent alors
    const full = g.game === 'pokemon' && !promo && fullTotal(g.setId);
    if (full) { g.total = Math.max(full, g.total || 0); g.mainOwned = Math.min(g.unique, g.total); g.extra = 0; }
    g.pct = g.total ? Math.min(1, g.mainOwned / g.total) : null;
    g.last = Math.max(...g.cards.map(c => c.addedAt || 0));
    const byValue = [...g.cards].sort((a, b) => (unitValue(b) || 0) - (unitValue(a) || 0));
    g.top = byValue.filter((c, i) => byValue.findIndex(x => x.apiId === c.apiId) === i).slice(0, 3); // jamais deux fois la même image
  }
  return [...m.values()];
}

// Complète logos / totaux manquants (MTG, Yu-Gi-Oh!, anciennes fiches) puis redessine
async function enrichSets(groups, onDone) {
  const needFull = g => g.game === 'pokemon' && g.setId && !isPromoSet(g.setId) && !fullTotal(g.setId);
  const missing = groups.filter(g => (!g.logo || !g.total || needFull(g)) && !setMeta[g.key]);
  if (!missing.length) return;
  const games = [...new Set(missing.map(g => g.game))];
  await Promise.all(games.map(async game => {
    try {
      const sets = await listSets(game, S.settings.cardLang);
      await Promise.all(missing.filter(g => g.game === game).map(async g => {
        const s = sets.find(x => x.id === (game === 'yugioh' ? g.set : g.setId));
        // promos, et Yu-Gi-Oh! (le total officiel compte chaque code) : on compte les cartes du classeur
        const total = game === 'yugioh' || game === 'pokemon' && isPromoSet(g.setId)
          ? (await setCards(game, langOf(g), { setId: g.setId, set: g.set })).length
          : s?.total;
        setMeta[g.key] = s ? { logo: s.logo, total } : {};
      }));
    } catch { /* hors ligne : on garde ce qu'on a */ }
  }));
  onDone();
}

// ---------- rareté : une échelle de 0 à 5 commune aux deux jeux, et le symbole imprimé sur la carte
// 0 commune · 1 peu commune / Rare · 2 rare holo / Super · 3 double rare, V / Ultra · 4 ultra, illustration / Secret · 5 spéciale, hyper / Quarter Century
const PKM_RANKS = [
  [5, /sp[ée]ciale|special illus|hyper|trois [ée]toiles|three star|couronne|crown/i],
  [4, /^ultra rare$|illustration rare|full art|une [ée]toile|one star|deux [ée]toiles|two star|chromatique|shiny ultra|^(un|deux) chromatiques?$|^(one|two) shiny$|secret|noir blanc|black white|pikachu rare/i],
  [3, /double|ultra|holo rare v|vmax|vstar|radi|magnifique|amazing|ace spec|quatre diamants|four diamond|mega attack|l[ée]gende|legend|futuristic|high-tech|shiny|lv\.?x|prime|rgb/i],
  [2, /rare|holo|trois diamants|three diamond/i],
  [1, /peu commune|uncommon|deux diamants|two diamond/i],
  [0, /commune|common|un diamant|one diamond/i],
];
const YGO_RANKS = [
  [5, /quarter century|starlight|^ghost rare$|grand master|10000|ultra secret/i],
  [4, /secret|collector|platinum|ghost/i],
  [3, /ultra|ultimate|gold|mosaic|shatterfoil|starfoil|premium/i],
  [2, /super|parallel/i],
  [1, /^rare$/i],
  [0, /common|short print/i],
];
const YGO_ABBR = {
  'common': 'C', 'short print': 'SP', 'rare': 'R', 'super rare': 'SR', 'ultra rare': 'UR', 'ultimate rare': 'UtR', 'secret rare': 'ScR',
  'starlight rare': 'StR', 'ghost rare': 'GR', 'grand master rare': 'GMR', 'quarter century secret rare': 'QCSR', 'collector\'s rare': 'CR',
  'platinum secret rare': 'PlSR', 'prismatic secret rare': 'PScR', 'gold rare': 'GUR', 'premium gold rare': 'PGR', 'ultra rare (extended art)': 'UR·EA',
};
const PKM_MARKS = ['●', '◆', '★', '★★', '★', '★★★'];
// Style visuel d'une rareté Yu-Gi-Oh! (classe CSS yr-…) : de la plus précise à la plus générale
const YGO_STYLES = [
  ['qcsr', /quarter century/i], ['gmr', /grand master/i], ['star', /starlight/i], ['ghost', /ghost/i],
  ['plat', /platinum/i], ['prism', /prismatic/i], ['usec', /ultra secret|10000/i], ['coll', /collector/i],
  ['secret', /secret/i], ['ult', /ultimate/i], ['urea', /extended art/i], ['gold', /gold/i],
  ['mosaic', /mosaic/i], ['starfoil', /starfoil/i], ['shatter', /shatterfoil/i],
  ['ur', /ultra|premium/i], ['sr', /super|parallel/i], ['r', /^rare$/i],
];
const ygoStyle = r => (YGO_STYLES.find(([, re]) => re.test(r || '')) || [''])[0];
const rarityCache = new Map();
function rarityInfo(c) {
  const r = String(c?.rarity || ''), key = `${c?.game}|${r}`;
  if (!rarityCache.has(key)) {
    const ygo = c?.game === 'yugioh', found = (ygo ? YGO_RANKS : PKM_RANKS).find(([, re]) => re.test(r));
    const rank = found ? found[0] : -1; // -1 : rareté inconnue (promo, sans rareté…)
    const abbr = YGO_ABBR[r.toLowerCase()] || r.replace(/\(.*?\)/g, '').split(/\s+/).filter(Boolean).map(w => w[0]).join('').toUpperCase();
    rarityCache.set(key, { rank, mark: rank < 0 || !r ? '' : ygo ? abbr : PKM_MARKS[rank] });
  }
  return rarityCache.get(key);
}
const rarityRank = c => rarityInfo(c).rank;
// Classes d'un visuel de carte : liseré et lueur à partir du rang 3
const rk = c => (rarityRank(c) >= 3 ? `rk rk${rarityRank(c)}` : '');
// Symbole de rareté (◆, ★★, UR…) posé sur l'image, à partir du rang 1
const rarityMark = c => { const i = rarityInfo(c); return i.rank >= 1 && i.mark ? `<span class="rk-mark rk-m${i.rank} ${c.game === 'yugioh' ? `yrm-${ygoStyle(c.rarity)}` : ''}" title="${esc(c.rarity)}">${esc(i.mark)}</span>` : ''; };
// Rareté en toutes lettres, précédée de son symbole
const rarityText = c => { const i = rarityInfo(c); return c?.rarity ? `${i.rank >= 0 && i.mark ? `<span class="rk-t rk-m${i.rank} ${c.game === 'yugioh' ? `yrm-${ygoStyle(c.rarity)}` : ''}">${esc(i.mark)}</span> ` : ''}${esc(c.rarity)}` : ''; };
// compatibilité : reflet sur toute la carte à partir du rang 3
const rarityTier = c => (rarityRank(c) >= 5 ? 'legend' : rarityRank(c) >= 3 ? 'epic' : rarityRank(c) >= 2 ? 'rare' : '');


function countUp(el, to) {
  const from = S.heroShown ?? 0;
  S.heroShown = to;
  if (Math.abs(to - from) < 0.01 || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = money(to); return; }
  const t0 = performance.now(), d = 1000;
  const step = now => {
    const p = Math.min(1, (now - t0) / d), e = 1 - Math.pow(1 - p, 3);
    el.textContent = money(from + (to - from) * e);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------- piles : la tranche montre l'épaisseur (une ligne claire puis une ligne sombre par carte)
function stackShadow(lines) {
  const k = Math.max(0, Math.min(12, Math.round(lines))), out = [];
  for (let i = 1; i <= k; i++) out.push(`${(i * 0.3).toFixed(1)}px ${(i * 1.1).toFixed(1)}px 0 ${i % 2 ? '#d8d3c8' : '#56524a'}`);
  out.push(`0 ${k + 8}px 16px rgba(0,0,0,.5)`);
  return out.join(',');
}
const copiesShadow = n => stackShadow(n > 0 ? 1 + (n - 1) * 3 : 0); // exemplaires d'une même carte
const cardSrc = c => c.thumb || c.image || c.photo || '';
const bigSrc = (image, thumb) => image || String(thumb || '').replace('/low.webp', '/high.webp');

function pileHTML(g, messy = true) {
  const [a, b, c] = g.top;
  if (!a) return `<span class="pile"><span class="pile-img top"></span></span><span class="pile-name">${esc(g.name)}</span>`;
  const under = (x, deg) => (messy && x ? `<span class="pile-under" style="--a:${deg}deg"><span class="pile-img">${thumbImg(cardSrc(x))}</span></span>` : '');
  return `<span class="pile" style="--stack:${stackShadow(1.3 * Math.sqrt(Math.max(0, g.count - 1)))}">${under(b, -7)}${under(c, 6)}<span class="pile-img top ${rk(a)}">${thumbImg(cardSrc(a), a.name)}${rarityMark(a)}</span></span>
    <span class="pile-name">${esc(g.name)}</span>
    <span class="progress"><i style="width:${(g.pct ?? 0) * 100}%"></i></span>
    <span class="pile-meta">${g.pct === 1 ? `${icon('check')}${t('completeBadge')}` : g.total ? `${g.mainOwned}/${g.total} · ${pctText(g)}` : `${g.unique} ${t('cards')}`}</span>`;
}
// Pourcentage d'obtention : arrondi vers le bas (100 % seulement si complète), au moins 1 % dès la première carte
const pctText = g => `${g.mainOwned ? Math.max(1, Math.floor(g.pct * 100)) : 0} %`;

// ---------- éventail : glisser pour parcourir, toucher la carte du centre pour l'ouvrir
// items : [{ thumb, hi, name, missing }]. Seules les quelques cartes visibles existent dans la page.
function makeFan(el, items, { start = 0, onFocus, onTap }) {
  el.innerHTML = '';
  const last = items.length - 1;
  let f = Math.max(0, Math.min(last, start)), target = f, raf = 0, drag = null, focused = -1;
  const els = new Map();
  const draw = () => {
    const lo = Math.max(0, Math.floor(f - 3)), hi = Math.min(last, Math.ceil(f + 3));
    for (const [i, x] of els) if (i < lo || i > hi) { x.remove(); els.delete(i); }
    for (let i = lo; i <= hi; i++) {
      let x = els.get(i);
      if (!x) {
        x = document.createElement('div');
        x.className = `fan-c ${items[i].missing ? 'missing' : ''} ${items[i].c ? rk(items[i].c) : ''}`;
        x.dataset.k = i;
        x.innerHTML = `<div class="ph"></div>${items[i].thumb ? `<img src="${esc(items[i].thumb)}" alt="" decoding="async" draggable="false" onerror="this.remove()">` : ''}<span class="fan-dim"></span>`;
        el.append(x); els.set(i, x);
      }
      const d = i - f, a = Math.abs(d), near = Math.min(1, a);
      x.style.transform = `rotate(${(d * 5 + Math.sign(d) * near * 3.4).toFixed(2)}deg) translateY(${(near * 18).toFixed(1)}px) scale(${(1 - near * 0.1).toFixed(3)})`;
      x.style.zIndex = 20 - Math.round(a * 3);
      x.lastElementChild.style.opacity = Math.min(0.62, a * 0.24).toFixed(2);
    }
  };
  const step = () => {
    f += (target - f) * 0.22;
    if (Math.abs(target - f) < 0.004 || !el.isConnected) { f = target; raf = 0; } else raf = requestAnimationFrame(step);
    draw();
  };
  const run = () => { if (!raf) raf = requestAnimationFrame(step); };
  const settle = () => {
    target = Math.max(0, Math.min(last, Math.round(target)));
    run();
    if (target === focused) return;
    focused = target;
    const it = items[target], k = target;
    el.setAttribute('aria-label', it.name);
    onFocus?.(it, target);
    // image nette seulement pour la carte au centre
    if (it.hi && it.hi !== it.thumb) {
      setTimeout(() => {
        if (focused !== k || !el.isConnected) return;
        const im = new Image();
        im.onload = () => { const now = els.get(k)?.querySelector('img'); if (now) now.src = it.hi; };
        im.src = it.hi;
      }, 200);
    }
  };
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.onpointerdown = e => { drag = { x: e.clientX, from: target, moved: false, lx: e.clientX, lt: e.timeStamp, v: 0 }; };
  el.onpointermove = e => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) > 6) { drag.moved = true; try { el.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ } }
    if (!drag.moved) return;
    const dt = e.timeStamp - drag.lt;
    if (dt > 0) drag.v = 0.6 * drag.v + 0.4 * (e.clientX - drag.lx) / dt;
    drag.lx = e.clientX; drag.lt = e.timeStamp;
    target = Math.max(-0.35, Math.min(last + 0.35, drag.from - dx / 78));
    run();
  };
  el.onpointerup = e => {
    if (!drag) return;
    const g = drag; drag = null;
    if (g.moved) {
      if (e.timeStamp - g.lt < 80) target -= Math.max(-3, Math.min(3, g.v * 1.6)); // élan
    } else {
      const k = e.target.closest('.fan-c')?.dataset.k;
      if (k != null) { if (+k === focused) { onTap?.(items[focused]); return; } target = +k; }
    }
    settle();
  };
  el.onpointercancel = () => { if (drag) { drag = null; settle(); } };
  el.onkeydown = e => {
    if (e.key === 'ArrowRight') target++; else if (e.key === 'ArrowLeft') target--;
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); return onTap?.(items[focused]); } else return;
    e.preventDefault(); settle();
  };
  draw(); settle();
  return { go: k => { target = k; settle(); } };
}
const fanItem = c => ({ c, uid: c.uid, thumb: cardSrc(c), hi: bigSrc(c.image, c.thumb || c.photo), name: c.name });
function captionHTML(c, qty = c.qty || 1, versions = '') {
  // Yu-Gi-Oh! : la version est déjà la rareté
  const fin = c.game === 'pokemon' && finishName(c);
  return `<div><b>${esc(c.name)}</b><span>${versions ? esc(versions)
    : `${[c.set, c.number && `n° ${c.number}`, fin].filter(Boolean).map(esc).join(', ')}${qty > 1 ? `, ×${qty}` : ''}`}</span>
    ${c.rarity && !versions ? `<span class="cap-rk">${rarityText(c)}</span>` : ''}</div>
    <div class="cap-price"><strong>${money(unitValue(c))}</strong>${trendBadge(trendOf(c))}</div>`;
}

// ---------- valeur totale et évolution sur 30 jours
function worthHTML(label, value, extra = '') {
  return `<section class="worth"><div><span>${label}</span><strong ${extra ? 'id="worth-num"' : ''}>${money(value)}</strong></div>${extra}</section>`;
}
// Historique du jeu affiché. Les anciens relevés mélangeaient les jeux : utilisables seulement s'il n'y en a qu'un.
function gameHistory() {
  const single = new Set(S.cards.filter(inCollection).map(c => c.game)).size < 2;
  // Yu-Gi-Oh! : les relevés d'avant les prix par rareté ne sont pas comparables
  return S.valueHistory.filter(p => space() !== 'yugioh' || p.ygo === 2).map(p => ({ t: p.t, ...(p.by ? p.by[space()] : single ? { eur: p.eur, usd: p.usd } : {}) }));
}
function monthDelta(total) {
  const k = S.settings.currency === 'EUR' ? 'eur' : 'usd';
  const h = gameHistory().filter(p => p[k] != null);
  if (h.length < 2) return '<div></div>';
  const limit = Date.now() - 30 * 864e5, old = h.find(p => p.t >= limit) || h[0];
  if (sameDay(old.t, Date.now())) return '<div></div>';
  const d = total - old[k], days = Math.round((Date.now() - old.t) / 864e5);
  return `<div class="worth-d ${d < 0 ? 'down' : 'up'}"><b>${d > 0 ? '+' : ''}${money(d)}</b><span>${t('inDays').replace('{n}', Math.max(1, days))}</span></div>`;
}

// La collection classique suit sa série principale
function withSiblings(list) {
  const out = [];
  for (const g of list) {
    if (out.includes(g)) continue;
    const sib = SET_FAMILY[g.setId] && list.find(x => x.game === g.game && x.setId === SET_FAMILY[g.setId]);
    // toujours la série principale d'abord, sa collection classique juste après
    const pair = sib && !out.includes(sib) ? (isClassic(g) ? [sib, g] : [g, sib]) : [g];
    out.push(...pair);
  }
  return out;
}
const sortSets = (groups, by = S.settings.setSort || 'recent') => withSiblings([...groups].sort({
  recent: (a, b) => b.last - a.last,
  value: (a, b) => b.value - a.value,
  progress: (a, b) => (b.pct ?? -1) - (a.pct ?? -1),
  name: (a, b) => a.name.localeCompare(b.name),
}[by]));

// Ouvre la page d'une série en retenant où l'on était
function openSet(key) {
  S.back = { route: S.route, y: window.scrollY };
  location.hash = `#/set/${encodeURIComponent(key)}`;
}

// Tâches de fond communes à l'accueil et aux séries
function afterCollection(groups, onSets) {
  // Précharge en douceur la liste de chaque série possédée : les classeurs s'ouvriront sans attente
  const idle = window.requestIdleCallback || (fn => setTimeout(fn, 800));
  idle(() => sortSets(groups, 'recent').slice(0, 12).forEach(g => setCards(g.game, langOf(g), { setId: g.setId, set: g.set }).catch(() => {})));
  // Vérification des versions de toutes les cartes : une première fois automatiquement, puis chaque semaine
  if (!S.auditing && navigator.onLine && (!S.settings.auditAt || Date.now() - S.settings.auditAt > 7 * 864e5)) {
    setTimeout(() => auditVersions({ silent: !!S.settings.auditAt }), 1200);
  }
  enrichSets(groups, onSets);
}

function emptyCollection(title) {
  view.innerHTML = `${title ? `<h1 class="page-title">${title}</h1>` : worthHTML(t('collectionValue'), 0)}${emptyHTML('collection')}`;
  $('#empty-search')?.addEventListener('click', () => openSearch({}));
}

// ---------- ACCUEIL : l'éventail de tes cartes, puis tes séries en piles
function renderCollection() {
  const items = mineHere();
  if (!items.length) return emptyCollection();
  const groups = groupSets(items);
  const total = sum(items, c => lineValue(c)), count = sum(items, c => c.qty || 1);
  const flags = flaggedCards().filter(inSpace);
  const byValue = (a, b) => (unitValue(b) || 0) - (unitValue(a) || 0);
  const LISTS = {
    top: () => [...items].sort(byValue),
    recent: () => [...items].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)),
    dupes: () => items.filter(c => (c.qty || 1) > 1).sort(byValue),
  };
  S.fanList = S.fanList || 'top';
  view.innerHTML = `
    ${worthHTML(t('myCollection'), S.heroShown ?? 0, monthDelta(total))}
    ${flags.length ? `<button class="audit-banner" id="audit-open">${icon('info')}<span><b>${flags.length} ${t('auditBanner')}</b><em>${t('auditBannerHelp')}</em></span></button>`
      : S.auditing ? `<div class="audit-banner soft">${icon('refresh', 'spin')}<span><b>${t('auditRunning')}…</b></span></div>` : ''}
    <div class="pick" id="fan-pick">${Object.keys(LISTS).map(k => `<button data-l="${k}" class="${S.fanList === k ? 'on' : ''}">${t('fan_' + k)}</button>`).join('')}</div>
    <div id="fan-box"></div>
    <div class="sec-head"><h2>${t('mySets')}</h2><a class="link-btn" href="#/sets">${t('seeAll')}</a></div>
    <div class="shelf" id="shelf"></div>
    <div class="foot-row"><span>${count} ${t(count > 1 ? 'cards' : 'card')}. ${lastUpdateText()}</span><button class="link-btn" id="refresh">${t('refresh')}</button></div>`;

  countUp($('#worth-num'), total);
  $('#refresh').onclick = () => refreshAll();
  $('#audit-open')?.addEventListener('click', () => openReview());
  const drawFan = () => {
    const box = $('#fan-box'), ranked = LISTS[S.fanList]().slice(0, 24);
    if (!ranked.length) { box.innerHTML = `<div class="fan-empty"><p>${t('noDupes')}</p></div>`; return; }
    // la première du classement est au centre, les suivantes de part et d'autre
    const list = [];
    ranked.forEach((c, i) => (i % 2 ? list.unshift(c) : list.push(c)));
    box.innerHTML = '<div class="fan"></div><div class="cap"></div>';
    const keep = S.fanUid ? list.findIndex(c => c.uid === S.fanUid) : -1;
    makeFan($('.fan', box), list.map(fanItem), {
      start: keep >= 0 ? keep : list.indexOf(ranked[0]),
      onFocus: it => { S.fanUid = it.uid; $('.cap', box).innerHTML = captionHTML(it.c); },
      onTap: it => openCard(it.uid),
    });
  };
  $('#fan-pick').onclick = e => {
    const b = e.target.closest('[data-l]');
    if (!b) return;
    S.fanList = b.dataset.l; S.fanUid = null;
    $$('#fan-pick button').forEach(x => x.classList.toggle('on', x === b));
    drawFan();
  };
  const drawShelf = gs => { const s = $('#shelf'); if (s) s.innerHTML = sortSets(gs, 'recent').slice(0, 12).map(g => `<button data-set="${esc(g.key)}">${pileHTML(g, false)}</button>`).join(''); };
  $('#shelf').onclick = e => { const b = e.target.closest('[data-set]'); if (b) openSet(b.dataset.set); };
  drawFan(); drawShelf(groups);
  afterCollection(groups, () => { if (S.route === 'collection') drawShelf(groupSets(mineHere())); });
}

// ---------- SÉRIES : un mur de piles, ou toutes les cartes
function renderSets() {
  const items = mineHere();
  if (!items.length) return emptyCollection(t('tab_sets'));
  const tab = S.setsTab || 'sets';
  view.innerHTML = `
    <div class="title-row"><h1 class="page-title">${t('mySets')}</h1>
      ${tab === 'sets' ? `<label class="chip select">${t('sortBy')}<select id="set-sort">${['recent', 'value', 'progress', 'name'].map(s => `<option value="${s}" ${(S.settings.setSort || 'recent') === s ? 'selected' : ''}>${t('setSort_' + s)}</option>`).join('')}</select></label>` : ''}</div>
    <div class="pick" id="sets-pick">${[['sets', t('bySet')], ['all', t('allCards')]].map(([k, l]) => `<button data-l="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div id="sets-box"></div>`;
  const box = $('#sets-box');
  $('#sets-pick').onclick = e => { const b = e.target.closest('[data-l]'); if (b && b.dataset.l !== tab) { S.setsTab = b.dataset.l; renderSets(); } };
  if (tab === 'all') { box.innerHTML = inventoryHTML(items, true); bindInventory(box, items, 'collection'); return; }
  const groups = groupSets(items);
  const drawWall = gs => { box.innerHTML = `<div class="wall">${sortSets(gs).map(g => `<button data-set="${esc(g.key)}">${pileHTML(g)}</button>`).join('')}</div>`; };
  box.onclick = e => { const b = e.target.closest('[data-set]'); if (b) openSet(b.dataset.set); };
  $('#set-sort').onchange = e => { S.settings.setSort = e.target.value; saveSettings(); drawWall(groupSets(mineHere())); };
  drawWall(groups);
  afterCollection(groups, () => { if (S.route === 'sets' && box.isConnected) drawWall(groupSets(mineHere())); });
}

// ---------- PAGE D'UNE SÉRIE
// Série dont tu n'as encore aucune carte (ouverte depuis sa série sœur) : classeur vide
async function emptySet(key) {
  const [game, id] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
  if (game !== 'pokemon') return null;
  const s = (await listSets(game, S.settings.cardLang).catch(() => [])).find(x => x.id === id);
  return s && {
    key, game, setId: id, set: s.name.replace(/ \(EN\)$/, ''), name: s.name.replace(/ \(EN\)$/, ''), logo: s.logo, total: s.full || s.total || null, lang: S.settings.cardLang,
    cards: [], value: 0, count: 0, unique: 0, mainOwned: 0, extra: 0, pct: s.full || s.total ? 0 : null, last: 0, top: [],
  };
}
function renderSet() {
  const g = groupSets(S.cards.filter(inCollection)).find(x => x.key === S.param);
  if (!g) {
    // aucune carte de cette série : classeur vide (sinon lien ancien ou série disparue)
    const key = S.param;
    emptySet(key).then(e => { if (S.route !== 'set' || S.param !== key) return; if (e) renderBinder(view, e); else location.replace('#/sets'); });
    return;
  }
  if (g.game !== space()) { const back = S.back; setSpace(g.game); S.back = back; }
  renderBinder(view, g);
  // total ou logo pas encore connu (appli rouverte directement sur cette page)
  enrichSets([g], () => { if (S.route === 'set' && S.param === g.key && !sheets.length && window.scrollY < 80) renderSet(); });
}

// ---------- classeur d'une série : possédées, manquantes ou classeur complet
function renderBinder(box, g) {
  const mode = S.binderMode || (S.binderMode = 'owned');
  const owned = new Map();
  g.cards.forEach(c => { const n = slotKey(c); owned.set(n, [...(owned.get(n) || []), c]); });
  const missingCount = g.total ? Math.max(0, g.total - g.mainOwned) : null;
  box.innerHTML = `
    <header class="set-top">
      <button class="icon-btn" id="set-back" aria-label="${t('back')}">${icon('back')}</button>
      <h1>${esc(g.name)}</h1>
      ${g.logo ? `<img src="${esc(g.logo)}" alt="" onerror="this.remove()">` : ''}
    </header>
    <div class="set-sum">
      <div><b>${g.total ? `${g.mainOwned} ${t('of')} ${g.total}${g.extra > 0 ? `, +${g.extra} ${t('secret')}` : ''}` : `${g.unique} ${t('cards')}`}${g.pct != null ? ` <em class="set-pct">${pctText(g)}</em>` : ''}</b><strong>${money(g.value)}</strong></div>
      ${g.pct != null ? `<span class="progress"><i style="width:${g.pct * 100}%"></i></span>` : ''}
      ${g.pct === 1 ? `<span class="set-done">${icon('check')}${t('setComplete')}</span>` : missingCount ? `<span>${missingCount} ${t('missing')}</span>` : ''}
    </div>
    ${SET_FAMILY[g.setId] && g.game === 'pokemon' ? `<a class="family" id="family" href="#/set/${encodeURIComponent(`pokemon|${SET_FAMILY[g.setId]}`)}">
      <span>${t(isClassic(g) ? 'familyMain' : 'familyClassic')}</span><b id="family-name">…</b><em id="family-count"></em>${icon('back', 'fwd')}</a>` : ''}
    <div class="set-bar">
      <div class="pick" id="binder-mode">
        ${['owned', 'missing', 'all'].map(m => `<button data-m="${m}" class="${mode === m ? 'on' : ''}">${t('binder_' + m)}</button>`).join('')}
      </div>
      <div class="view-swap" id="view-swap"><button data-v="fan" aria-label="${t('viewFan')}">${icon('fan')}</button><button data-v="grid" aria-label="${t('viewGrid')}">${icon('grid')}</button></div>
    </div>
    <div class="order-row"><label class="chip select">${t('sortBy')}<select id="set-order">${['number', 'value', 'value_asc', 'rarity', 'name', 'recent'].map(o =>
      `<option value="${o}" ${(S.settings.setOrder || 'number') === o ? 'selected' : ''}>${t('order_' + o)}</option>`).join('')}</select></label></div>
    <div id="set-fan"></div>
    ${g.game === 'pokemon' || g.game === 'yugioh' ? `<label class="master-row"><span><b>${t('masterSet')}</b><em id="master-count">${t(g.game === 'yugioh' ? 'masterSetHelpYgo' : 'masterSetHelp')}</em></span>
      <span class="switch"><input type="checkbox" id="master" ${S.settings.masterSet ? 'checked' : ''}><span></span></span></label>` : ''}
    <div id="binder" class="binder ${g.game === 'yugioh' ? 'ygo' : ''}"></div>`;

  const out = $('#binder', box);
  // Vignette légère : image décodée hors du fil principal, pas d'animation par carte
  const img = (src, alt) => `<div class="ph"></div>${src ? `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async" onerror="this.remove()">` : ''}`;
  const master = () => (g.game === 'pokemon' || g.game === 'yugioh') && S.settings.masterSet;
  const keyOf = finKey;
  // Yu-Gi-Oh! : noms des versions possédées (ou de toutes, si la carte manque) et combien il en existe
  const versionText = (cards, versions) => {
    if (!cards?.length) return (versions || []).map(v => v.label).join(', ');
    const names = byFinish(cards).map(cs => { const n = sum(cs, x => x.qty || 1); return `${finishName(cs[0])}${n > 1 ? ` ×${n}` : ''}`; }).join(', ');
    return versions?.length > 1 ? `${names} (${byFinish(cards).length} ${t('of')} ${versions.length} ${t('versions')})` : names;
  };
  const ygoLine = (cards, versions) => (g.game === 'yugioh' ? `<span class="slot-vers">${esc(!cards && versions?.length > 2 ? `${versions.length} ${t('versions')}` : versionText(cards, versions))}</span>` : '');
  const ownedSlot = (cards, fallbackThumb, i) => {
    const c = cards.slice().sort((a, b) => (unitValue(b) || 0) - (unitValue(a) || 0))[0];
    const qty = sum(cards, x => x.qty || 1);
    // une pastille par version possédée (classeur simple), ou le nom de la version (versions séparées)
    const kinds = [...new Map(cards.map(x => [keyOf(x), x])).values()];
    const tag = g.game !== 'pokemon' ? '' : master() ? slotBadge(c)
      : `<span class="fin-dots">${kinds.map(x => `<i class="fin-swatch fin-${finType(x)} ${x.variantLabel ? 'pattern' : ''}" title="${esc(finishName(x))}"></i>`).join('')}</span>`;
    return `<button class="slot owned tier-${rarityTier(c)}" data-uid="${c.uid}" data-q="${qty}" ${i != null ? `data-r="${i}"` : ''}>
      <div class="slot-img ${finClass(c)} ${rk(c)}" ${qty > 1 ? `style="--stack:${copiesShadow(qty)}"` : ''}>${img(c.thumb || c.image || fallbackThumb || c.photo, c.name)}${qty > 1 ? `<span class="qty">×${qty}</span>` : ''}${tag}${rarityMark(c)}</div>
      <span class="slot-num">#${esc(c.number || '?')}</span><span class="slot-price">${money(unitValue(c))}</span>${ygoLine(cards, all?.[i]?.versions)}
    </button>`;
  };
  // exemplaires possédés regroupés par numéro, puis par version si les versions sont séparées
  const byFinish = cards => [...cards.reduce((m, c) => m.set(keyOf(c), [...(m.get(keyOf(c)) || []), c]), new Map()).values()];
  const ownedSorted = () => [...owned.values()].sort((a, b) => String(a[0].number).localeCompare(String(b[0].number), undefined, { numeric: true }))
    .flatMap(cs => (master() ? byFinish(cs) : [cs]));
  let all = null; // liste complète de la série, une fois chargée

  // Le classeur est construit UNE SEULE FOIS ; changer de mode ne fait que masquer/afficher des vignettes
  // (aucune image rechargée, aucun re-rendu : instantané même sur téléphone).
  const setMode = m => {
    S.binderMode = m;
    out.dataset.mode = m;
    $$('#binder-mode button', box).forEach(b => b.classList.toggle('on', b.dataset.m === m));
    const empty = $('.binder-empty', out);
    if (empty) empty.hidden = !(m === 'missing' && all && !$('.slot.missing', out));
    if (!all && m !== 'owned') out.classList.add('waiting'); else out.classList.remove('waiting');
    drawFan();
  };

  // Même contenu en éventail (la grille reste prête mais masquée : ses images ne se chargent pas)
  const uids = new Map(g.cards.map(c => [c.uid, c]));
  // Tri du classeur : numéro (ordre de la série), valeur, rareté, nom ou ajout récent.
  // Les cartes possédées sont classées ; les manquantes (sans prix ni rareté connus) suivent, dans l'ordre des numéros.
  const applyOrder = () => {
    const slots = $$(':scope > .slot', out);
    slots.forEach((el, i) => { if (el.dataset.o == null) el.dataset.o = i; });
    const order = S.settings.setOrder || 'number';
    const cardOf = el => uids.get(el.dataset.uid);
    const copies = el => g.cards.filter(x => slotKey(x) === slotKey(cardOf(el)));
    const by = {
      value: (a, b) => (unitValue(cardOf(b)) || 0) - (unitValue(cardOf(a)) || 0),
      value_asc: (a, b) => (unitValue(cardOf(a)) ?? Infinity) - (unitValue(cardOf(b)) ?? Infinity),
      rarity: (a, b) => rarityRank(cardOf(b)) - rarityRank(cardOf(a)) || (unitValue(cardOf(b)) || 0) - (unitValue(cardOf(a)) || 0),
      name: (a, b) => cardOf(a).name.localeCompare(cardOf(b).name),
      recent: (a, b) => Math.max(...copies(b).map(x => x.addedAt || 0)) - Math.max(...copies(a).map(x => x.addedAt || 0)),
    }[order];
    const sorted = slots.slice().sort((a, b) => {
      if (!by) return a.dataset.o - b.dataset.o;
      const ma = !a.dataset.uid, mb = !b.dataset.uid;
      if (ma || mb) return ma - mb || a.dataset.o - b.dataset.o;
      return by(a, b) || a.dataset.o - b.dataset.o;
    });
    const tail = $$(':scope > :not(.slot)', out);
    out.append(...sorted, ...tail);
  };
  const drawFan = () => {
    const fanView = S.settings.setView !== 'grid', wrap = $('#set-fan', box);
    $$('#view-swap button', box).forEach(b => b.classList.toggle('on', (b.dataset.v === 'fan') === fanView));
    wrap.hidden = !fanView; out.hidden = fanView;
    if (!fanView) { wrap.innerHTML = ''; return; }
    const m = S.binderMode;
    if (!all && m !== 'owned') {
      wrap.innerHTML = failed ? `<div class="fan-empty"><p>${t('binderError')}</p></div>` : `<div class="fan-empty"><div class="spinner"></div></div>`;
      return;
    }
    const items = $$(m === 'all' ? '.slot' : `.slot.${m}`, out).map(el => {
      const src = $('img', el)?.getAttribute('src') || '';
      if (el.dataset.uid) {
        const c = uids.get(el.dataset.uid);
        return { ...fanItem(c), thumb: src || cardSrc(c) || all?.[el.dataset.r]?.thumb, qty: +el.dataset.q || 1, vers: c.game === 'yugioh' ? versionText(owned.get(slotKey(c)), all?.[el.dataset.r]?.versions) : '' };
      }
      const r = all[+el.dataset.miss];
      const yv = el.dataset.fin && r.versions?.find(v => v.key === el.dataset.fin);
      return { r, fin: el.dataset.fin, finName: yv ? yv.label : r.versions ? versionText(null, r.versions) : $('.fin-badge', el)?.textContent, thumb: src || r.thumb, hi: bigSrc(null, r.thumb), name: r.name, missing: true };
    });
    if (!items.length) { wrap.innerHTML = `<div class="fan-empty"><p>${t('nothingMissing')}</p></div>`; return; }
    wrap.innerHTML = `<div class="fan"></div><div class="cap"></div>${items.length > 4 ? `<input class="fan-range" type="range" min="0" max="${items.length - 1}" aria-label="${t('browseSet')}">` : ''}`;
    const range = $('.fan-range', wrap), place = `${g.key}|${m}|${master()}|${S.settings.setOrder || 'number'}`;
    let start = S.setAt?.place === place ? S.setAt.k : Math.min(2, items.length >> 1);
    if (S.setAt?.place !== place && m === 'owned') start = items.reduce((b, x, i) => ((unitValue(x.c) || 0) > (unitValue(items[b].c) || 0) ? i : b), 0);
    const tap = it => (it.uid ? openCard(it.uid) : openAdd(it.r, { finish: it.fin }));
    const fan = makeFan($('.fan', wrap), items, {
      start, onTap: tap,
      onFocus: (it, k) => {
        S.setAt = { place, k };
        if (range) range.value = k;
        const cap = $('.cap', wrap);
        cap.innerHTML = it.c ? captionHTML(it.c, it.qty, it.vers)
          : `<div><b>${esc(it.name)}</b><span>${[`n° ${it.r.number}`, it.finName, !it.r.versions && it.r.rarity].filter(Boolean).map(esc).join(', ')}</span></div>
            <div class="cap-acts"><button class="btn ghost wish-quick ${inWishlist(it.r) ? 'on' : ''}" aria-label="${t('addWish')}">${icon('heart')}</button><button class="btn primary">${t('addShort')}</button></div>`;
        const b = $('.btn.primary', cap);
        if (b) b.onclick = () => tap(it);
        const h = $('.wish-quick', cap);
        if (h) h.onclick = () => quickWish(it.r, it.fin, h);
      },
    });
    if (range) range.oninput = () => fan.go(+range.value);
  };
  let failed = false;

  // Yu-Gi-Oh! en versions séparées : la case manquante montre le reflet et le symbole de sa rareté
  const missingSlot = (r, i, f) => {
    const yv = f && g.game === 'yugioh' ? { game: 'yugioh', rarity: f.rarity } : null;
    return `<button class="slot missing" data-miss="${i}" ${f ? `data-fin="${esc(f.key)}"` : ''}>
        <div class="slot-img ${yv ? `${finClass(yv)} ${rk(yv)}` : ''}">${img(r.thumb, r.name)}${yv ? rarityMark(yv) : f ? slotBadge(f) : ''}<span class="slot-add">+</span></div>
        <span class="slot-num">#${esc(yv ? f.code : r.number)}</span><span class="slot-name">${esc(r.name)}</span>${ygoLine(null, f ? [f] : r.versions)}
      </button>`;
  };
  let build = 0;
  const draw = async () => {
  const run = ++build, count = $('#master-count', box);
  if (count) count.textContent = t(g.game === 'yugioh' ? 'masterSetHelpYgo' : 'masterSetHelp');
  all = null; failed = false;
  // 1) tout de suite : les cartes possédées
  out.innerHTML = ownedSorted().map(cs => ownedSlot(cs)).join('')
    + `<div class="binder-wait"><div class="spinner"></div><p class="muted">${t('binderLoading')}</p></div>`;
  applyOrder();
  setMode(S.binderMode || 'all');

  // 2) dès que la liste de la série arrive : le classeur complet (possédées + manquantes), dans l'ordre
  try {
    const list = await setCards(g.game, langOf(g), { setId: g.setId, set: g.set });
    // versions séparées : il faut d'abord savoir quelles versions existent pour chaque carte
    // (Yu-Gi-Oh! : raretés et codes déjà connus dans la liste de la série)
    const fins = !master() ? null : g.game === 'yugioh' ? Object.fromEntries(list.map(r => [r.apiId, r.versions || []]))
      : await setFinishes(g.setId || g.key, list, (k, total) => {
        if (run === build && count) count.textContent = `${t('masterLoading')} ${k}/${total}`;
      });
    if (!out.isConnected || run !== build) return;
    all = list;
    const seen = new Set();
    let have = 0, total = 0;
    const html = all.map((r, i) => {
      const n = slotKey(r);
      const mine = owned.get(n) || [];
      if (mine.length) seen.add(n);
      if (!fins) return mine.length ? ownedSlot(mine, r.thumb, i) : missingSlot(r, i);
      // une case par version (hors éditions spéciales à tampon, affichées seulement si possédées)
      const keys = (fins[r.apiId] || []).filter(f => f.group !== 'special');
      if (!keys.length) { total++; if (mine.length) have++; return mine.length ? byFinish(mine).map(cs => ownedSlot(cs, r.thumb)).join('') : missingSlot(r, i); }
      total += keys.length;
      return keys.map(f => {
        const cs = mine.filter(c => keyOf(c) === f.key);
        if (cs.length) have++;
        return cs.length ? ownedSlot(cs, r.thumb) : missingSlot(r, i, f);
      }).join('') + byFinish(mine.filter(c => !keys.some(f => f.key === keyOf(c)))).map(cs => ownedSlot(cs, r.thumb)).join('');
    }).join('');
    if (count && fins) count.textContent = `${have}/${total} ${t('finishesOwned')}`;
    // cartes possédées absentes de la liste officielle (numérotation différente, promo…)
    const extra = ownedSorted().filter(cs => !seen.has(slotKey(cs[0]))).map(cs => ownedSlot(cs)).join('');
    out.innerHTML = html + extra + `<div class="empty small binder-empty" hidden><p>${t('nothingMissing')}</p></div>`;
    applyOrder();
    setMode(S.binderMode);
  } catch {
    if (!out.isConnected || run !== build) return;
    failed = true; drawFan();
    $('.binder-wait', out)?.replaceWith(Object.assign(document.createElement('p'), { className: 'muted center binder-wait', textContent: t('binderError') }));
  }
  };
  draw();
  $('#master', box)?.addEventListener('change', e => { S.settings.masterSet = e.target.checked; saveSettings(); draw(); });

  out.onclick = e => {
    const o = e.target.closest('[data-uid]');
    if (o) return openCard(o.dataset.uid);
    const miss = e.target.closest('[data-miss]');
    if (miss && all) openAdd(all[+miss.dataset.miss], { finish: miss.dataset.fin });
  };
  $$('#binder-mode button', box).forEach(b => b.onclick = () => setMode(b.dataset.m));
  $('#set-order', box).onchange = e => { S.settings.setOrder = e.target.value; saveSettings(); applyOrder(); drawFan(); };
  $('#view-swap', box).onclick = e => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    S.settings.setView = b.dataset.v; saveSettings();
    drawFan();
  };
  $('#set-back', box).onclick = () => { if (S.back) history.back(); else location.hash = '#/sets'; };
  // série sœur (série principale ↔ collection classique) : nom et progression
  const fam = $('#family', box);
  if (fam) {
    const key = `pokemon|${SET_FAMILY[g.setId]}`;
    const mine = groupSets(S.cards.filter(inCollection)).find(x => x.key === key);
    (mine ? Promise.resolve(mine) : emptySet(key)).then(s => {
      if (!s || !fam.isConnected) return;
      $('#family-name', fam).textContent = s.name;
      $('#family-count', fam).textContent = s.total ? `${s.mainOwned}/${s.total} · ${pctText(s)}` : `${s.unique} ${t('cards')}`;
    });
    fam.onclick = e => { e.preventDefault(); openSet(key); };
  }
}

// Versions existantes de chaque carte d'une série, gardées 7 jours sur l'appareil
async function setFinishes(setId, list, onProgress) {
  const key = `finishes:${setId}`;
  const saved = await db.getMeta(key).catch(() => null);
  const out = saved && Date.now() - saved.at < 7 * 864e5 ? saved.cards : {};
  const todo = list.filter(r => !out[r.apiId]);
  let i = 0, done = 0;
  const worker = async () => {
    while (i < todo.length) {
      const r = todo[i++];
      const f = await cardFinishes(r.apiId, r.lang || 'fr').catch(() => null); // sans réponse : une seule case
      if (f) out[r.apiId] = lightFinishes(f);
      if (++done % 5 === 0) onProgress(done, todo.length);
    }
  };
  if (todo.length) {
    await Promise.all(Array.from({ length: 10 }, worker));
    db.setMeta(key, { at: saved && out === saved.cards ? saved.at : Date.now(), cards: out }).catch(() => {});
  }
  return out;
}

// ---------- confettis (étapes de collection)
function confetti(amount = 140) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = document.createElement('canvas');
  cv.className = 'confetti';
  const dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = innerWidth * dpr; cv.height = innerHeight * dpr;
  document.body.appendChild(cv);
  const ctx = cv.getContext('2d');
  ctx.scale(dpr, dpr);
  const colors = ['#d9b56c', '#f2f0eb', '#79c79a', '#ef8372', '#f0dba6', '#9adcf5'];
  const P = Array.from({ length: amount }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 80, y: innerHeight * 0.35,
    vx: (Math.random() - 0.5) * 12, vy: -Math.random() * 13 - 4,
    w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
    c: colors[(Math.random() * colors.length) | 0],
  }));
  const t0 = performance.now();
  const frame = now => {
    const el = now - t0;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    P.forEach(p => {
      p.vy += 0.38; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.globalAlpha = Math.max(0, 1 - el / 2600);
      ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)));
      ctx.restore();
    });
    if (el < 2600) requestAnimationFrame(frame); else cv.remove();
  };
  requestAnimationFrame(frame);
}

// Félicite quand une carte ajoutée ouvre une série ou franchit 25/50/75/100 %
function celebrate(before, after, name) {
  if (!after) return;
  if (!before) { toast(`${icon('sparkles')} ${t('newSet')} <b>${esc(name)}</b>`, 'ok'); confetti(60); return; }
  if (before.pct == null || after.pct == null) return;
  const step = [1, 0.75, 0.5, 0.25].find(s => before.pct < s && after.pct >= s);
  if (!step) return;
  toast(`${icon('sparkles')} <b>${esc(name)}</b> : ${step === 1 ? t('setComplete') : `${step * 100} % ${t('reached')}`}`, 'ok');
  confetti(step === 1 ? 220 : 120);
  navigator.vibrate?.([30, 60, 30, 60, 60]);
}

function emptyHTML(list) {
  if (list === 'wishlist') return `<div class="empty">
    <div class="empty-art">${icon('heart')}</div>
    <h3>${t('wishEmptyTitle')}</h3><p>${t('wishEmptyText')}</p>
    <button class="btn primary" id="empty-search">${icon('search')}${t('searchCard')}</button></div>`;
  return `<div class="empty">
    <div class="empty-art stack"><span></span><span></span><span></span></div>
    <h3>${t('emptyTitle')}</h3><p>${t('emptyText')}</p>
    <a class="btn primary" href="#/scan">${icon('scan')}${t('scanFirst')}</a>
    <button class="btn ghost" id="empty-search">${icon('search')}${t('manualSearch')}</button></div>`;
}

// ---------------------------------------------------------------- SCANNER
const lockedSet = game => S.settings.setLock?.[game] || null;
function setLockChip() {
  const l = lockedSet(S.settings.game);
  return l ? `<button class="chip glass set-lock" id="unlock">${icon('cards')}<span>${esc(l.name)}</span>${icon('x')}</button>` : '';
}

async function renderScan() {
  const g = S.settings.game;
  view.innerHTML = `
  <section class="scanner">
    <video id="video" playsinline muted autoplay></video>
    <div class="tap-focus" id="tap-focus"></div>
    <div class="scan-mask"><div class="scan-guide ${g}" id="guide" style="--ratio:${RATIO[g]}">
      <i class="c tl"></i><i class="c tr"></i><i class="c bl"></i><i class="c br"></i>
      <div class="zone name ${g}"></div><div class="zone num ${g}"></div><div class="zone pass ${g}"></div>
      <div class="scan-line"></div>
    </div></div>
    <div class="scan-top">
      <div class="seg glass" id="game-seg">${PLAYABLE.map(k => `<button data-g="${k}" class="${g === k ? 'on' : ''}">${GAMES[k].label}</button>`).join('')}</div>
      <div id="lock-slot">${setLockChip()}</div>
    </div>
    <div class="scan-hint" id="hint">${t('scanHint')}</div>
    <div class="scan-controls">
      <label class="round-btn" aria-label="${t('fromGallery')}">${icon('image')}<input type="file" accept="image/*" id="file" hidden></label>
      <button class="shutter" id="shutter" aria-label="${t('capture')}"><span></span></button>
      <button class="round-btn" id="torch" aria-label="torch">${icon('bolt')}</button>
    </div>
    <button class="zoom-btn glass" id="zoom" aria-label="${t('zoom')}" hidden>1×</button>
    <button class="manual-btn glass" id="manual">${icon('search')}${t('manualSearch')}</button>
    <div class="scan-busy" id="busy" hidden><div class="spinner"></div><div id="busy-text">${t('analyzing')}</div></div>
  </section>`;

  const video = $('#video');
  scanner.warmup();
  warmCatalog(g);
  try {
    await scanner.startCamera(video);
    if (!scanner.hasTorch()) $('#torch').classList.add('disabled');
    setupCameraTools(video);
  } catch (e) {
    $('.scanner').classList.add('no-cam');
    $('#hint').innerHTML = `${icon('info')} ${t(location.protocol === 'https:' || location.hostname === 'localhost' ? 'cameraError' : 'cameraHttps')}`;
  }

  const bindLock = () => { const u = $('#unlock'); if (u) u.onclick = () => { delete S.settings.setLock[S.settings.game]; saveSettings(); $('#lock-slot').innerHTML = ''; }; };
  bindLock();
  $$('#game-seg button').forEach(b => b.onclick = () => {
    setSpace(b.dataset.g);
    $$('#game-seg button').forEach(x => x.classList.toggle('on', x === b));
    $('#guide').className = `scan-guide ${b.dataset.g}`;
    $('#guide').style.setProperty('--ratio', RATIO[b.dataset.g]);
    ['name', 'num', 'pass'].forEach(z => { $(`.zone.${z}`).className = `zone ${z} ${b.dataset.g}`; });
    $('#lock-slot').innerHTML = setLockChip(); bindLock();
    warmCatalog(b.dataset.g);
  });
  let torchOn = false;
  $('#torch').onclick = async () => { torchOn = !torchOn; if (await scanner.setTorch(torchOn)) $('#torch').classList.toggle('on', torchOn); };
  $('#manual').onclick = () => openSearch({ game: S.settings.game });
  let shooting = false;
  $('#shutter').onclick = async () => {
    if (shooting) return;
    shooting = true;
    let canvas;
    try {
      $('#hint').dataset.busy = '1';
      $('#hint').textContent = t('holdStill');
      canvas = await scanner.captureBest(video, $('#guide'));
    } catch { shooting = false; return toast(t('cameraNotReady'), 'warn'); }
    delete $('#hint').dataset.busy;
    $('#hint').textContent = t('scanHint');
    $('.scanner').classList.add('flash');
    setTimeout(() => $('.scanner')?.classList.remove('flash'), 250);
    await analyze(canvas);
    shooting = false;
  };
  $('#file').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    e.target.value = '';
    // photo importée : la carte peut être plus petite ou remplir toute l'image
    analyze(await scanner.fileToCanvas(f), { margin: 0.08, slack: 0.2, guides: [0, 0.08, 0.16] });
  };
}

// Zoom, mise au point au toucher et conseils en direct (lumière, reflet, netteté)
function setupCameraTools(video) {
  const zoom = scanner.zoomRange();
  const btn = $('#zoom');
  if (zoom && zoom.max >= 1.5) {
    const steps = [1, 1.5, 2].filter(z => z >= zoom.min && z <= zoom.max);
    let z = steps.includes(S.settings.zoom) ? S.settings.zoom : steps[0];
    const apply = () => { scanner.setZoom(z); btn.textContent = `${String(z).replace('.', getLang() === 'fr' ? ',' : '.')}×`; };
    btn.hidden = steps.length < 2;
    btn.onclick = () => { z = steps[(steps.indexOf(z) + 1) % steps.length]; S.settings.zoom = z; saveSettings(); apply(); };
    apply();
  }
  $('#tap-focus').onclick = e => {
    const dot = document.createElement('i');
    dot.style.left = `${e.clientX}px`; dot.style.top = `${e.clientY}px`;
    e.currentTarget.appendChild(dot);
    setTimeout(() => dot.remove(), 700);
    scanner.focusAt(video, e.clientX, e.clientY);
  };
  let last = '';
  const timer = setInterval(() => {
    if (!video.isConnected) return clearInterval(timer);
    const hint = $('#hint');
    if (document.hidden || sheets.length || !$('#busy')?.hidden || hint.dataset.busy || !video.videoWidth) return;
    const tip = scanner.checkFrame(video, $('#guide'));
    $('#guide').classList.toggle('ready', tip === 'ok');
    if (tip !== last) hint.textContent = t(tip === 'ok' ? 'tipOk' : tip ? `tip_${tip}` : 'scanHint');
    last = tip;
  }, 700);
}

// Cartes de la série Yu-Gi-Oh! épinglée (pour limiter la recherche à cette série)
async function lockedYgoCards(lock) {
  if (!lock) return undefined;
  const all = await setCards('yugioh', 'en', { set: lock.id }).catch(() => []);
  return all.length ? new Set(all.map(c => String(c.apiId))) : undefined;
}

async function analyze(canvas, opts = {}) {
  const busy = $('#busy'), txt = $('#busy-text');
  const game = S.settings.game, lock = lockedSet(game), lang = S.settings.cardLang;
  busy.hidden = false;
  txt.textContent = t('analyzing');
  navigator.vibrate?.(25);
  await sleep(30); // laisse l'écran d'attente s'afficher avant le calcul
  const onProgress = m => {
    if (m.status !== 'recognizing text' && m.progress != null) txt.textContent = `${t('loadingOcr')} ${Math.round(m.progress * 100)} %`;
  };
  try {
    if (txt) txt.textContent = t('matchingNames');
    const r = await identify(canvas, game, {
      lang, setId: game === 'pokemon' ? lock?.id : undefined, allow: game === 'yugioh' ? await lockedYgoCards(lock) : undefined,
      ...opts, onProgress, onStep: i => { txt.textContent = `${t('analyzing')} ${i}`; },
    });
    busy.hidden = true;
    const top = r.results[0];
    if (top) {
      const next = r.results.find(x => x.apiId !== top.apiId);
      top.best = top.score > 5 && (!next || top.score - next.score > 0.3);
      return openSearch({
        game, query: top.name, number: r.read.label || r.read.number || '', total: r.read.total || '', preset: r.results,
        debug: r.read.debug, raw: r.read.name, photo: scanner.thumbnail(r.rect, 360), fromScan: true,
      });
    }
  } catch (e) {
    console.warn('identify', e); // catalogue indisponible (1re utilisation hors ligne…) : ancienne méthode
  }
  return analyzeText(canvas, game, lock);
}

// Ancienne méthode, en secours : lecture du texte seule
async function analyzeText(canvas, game, lock) {
  const busy = $('#busy'), txt = $('#busy-text');
  busy.hidden = false;
  const photo = scanner.thumbnail(canvas, 360);
  let res = {};
  try {
    res = await scanner.recognizeCard(canvas, game, m => {
      if (!txt || m.status === 'recognizing text') return;
      if (m.progress != null) txt.textContent = `${t('loadingOcr')} ${Math.round(m.progress * 100)} %`;
    }, (i, n) => { if (txt) txt.textContent = `${t('analyzing')} ${i}/${n}`; });
  } catch (e) {
    console.warn(e);
    toast(t('ocrFailed'), 'warn');
  }
  // Correction des mots lus avec le dictionnaire des vrais noms de cartes
  let fixes = [];
  try {
    if (txt) txt.textContent = t('matchingNames');
    fixes = await correctNames(game, S.settings.cardLang, [res.name, ...(res.candidates || [])].filter(Boolean), lock?.id);
  } catch { /* dictionnaire indisponible : on garde la lecture brute */ }
  busy.hidden = true;
  const candidates = [...new Set([...fixes.map(f => f.query), ...(res.candidates || [])])];
  openSearch({
    game, query: fixes[0]?.query || res.name || '', number: res.number || '', total: res.total || '',
    candidates, fixed: fixes.map(f => f.query), raw: res.name, debug: res.debug, photo, fromScan: true,
  });
}

// ---------------------------------------------------------------- RECHERCHE
function openSearch(o = {}) {
  let game = PLAYABLE.includes(o.game) ? o.game : S.settings.game;
  let lang = S.settings.cardLang;
  let setId = lockedSet(game)?.id || '';
  let runId = 0;
  const fixed = new Set(o.fixed || []);
  const body = openSheet(`
    <h2 class="sheet-title">${o.fromScan ? t('scanResult') : t('searchCard')}</h2>
    ${o.photo ? `<div class="scan-preview"><img src="${o.photo}" alt="">
      <div><div class="muted small">${t('detected')}</div>
      <div class="detected">${o.query ? esc(o.query) : `<span class="muted">${t('nothingRead')}</span>`}
      ${o.number ? `<span class="pill">#${esc(o.number)}${o.total ? '/' + esc(o.total) : ''}</span>` : ''}</div>
      <div class="muted small">${o.raw && o.raw !== o.query ? `${t('readAs')} « ${esc(o.raw)} » · ` : ''}${t('detectedHelp')}</div></div></div>` : ''}
    ${o.candidates?.length > 1 ? `<div class="cand-row"><span class="muted small">${t('wordsRead')}</span>
      ${o.candidates.slice(0, 8).map(c => `<button type="button" class="chip sm ${fixed.has(c) ? 'ok' : ''}" data-cand="${esc(c)}">${fixed.has(c) ? icon('check') : ''}${esc(c)}</button>`).join('')}</div>` : ''}
    ${o.debug ? `<details class="ocr-debug"><summary>${icon('info')} ${t('whatWasRead')}</summary>
      <p class="muted small">${t('debugHelp')} · ${esc(o.debug.size)} px</p>
      ${[...o.debug.top, ...o.debug.bottom].map(d => `<figure><img src="${d.img}" alt=""><figcaption>${esc(d.mode)} : ${esc(d.text.replace(/\s+/g, ' ').trim().slice(0, 140)) || '∅'}</figcaption></figure>`).join('')}
    </details>` : ''}
    <div class="seg" id="s-game">${PLAYABLE.map(k => `<button type="button" data-g="${k}" class="${game === k ? 'on' : ''}">${GAMES[k].label}</button>`).join('')}</div>
    <div class="set-row">
      <label class="set-select">${icon('cards')}<select id="s-set"><option value="">${t('allSets')}</option></select></label>
      <button type="button" class="icon-btn lock-btn" id="s-lock" aria-label="${t('lockSet')}" title="${t('lockSet')}">${icon('pin')}</button>
    </div>
    <div class="set-help muted small" id="s-set-help"></div>
    <form class="search-form" id="s-form">
      <label class="search">${icon('search')}<input name="q" value="${esc(o.query || '')}" placeholder="${t('cardName')}" autocomplete="off" enterkeyhint="search"></label>
      <input name="num" class="num-input" value="${esc(o.number || '')}" placeholder="${t('numberPh')}" autocomplete="off">
      <button class="btn primary icon-only" aria-label="${t('search')}">${icon('search')}</button>
    </form>
    <div class="lang-row muted small">${t('cardLanguage')} :
      <button type="button" class="link ${lang === 'fr' ? 'on' : ''}" data-l="fr">FR</button> /
      <button type="button" class="link ${lang === 'en' ? 'on' : ''}" data-l="en">EN</button></div>
    <div id="s-results" class="results"></div>`, { cls: 'tall' });

  const form = $('#s-form', body), out = $('#s-results', body), sel = $('#s-set', body);

  // --- menu des séries ---
  const syncLockBtn = () => {
    const locked = !!setId && lockedSet(game)?.id === setId;
    $('#s-lock', body).classList.toggle('on', locked);
    $('#s-lock', body).hidden = !setId;
    $('#s-set-help', body).textContent = locked ? t('setLocked') : setId ? t('setChosen') : '';
  };
  const fillSets = async () => {
    sel.innerHTML = `<option value="">${t('loadingSets')}</option>`;
    try {
      const sets = await listSets(game, lang);
      const groups = [];
      sets.forEach(s => { let g = groups.find(x => x.name === s.group); if (!g) groups.push(g = { name: s.group, sets: [] }); g.sets.push(s); });
      sel.innerHTML = `<option value="">${t('allSets')}</option>` + groups.map(g => `<optgroup label="${esc(g.name)}">${g.sets.map(s =>
        `<option value="${esc(s.id)}" ${s.id === setId ? 'selected' : ''}>${esc(s.name)}${s.total ? ` · ${s.total}` : ''}</option>`).join('')}</optgroup>`).join('');
      if (setId && sel.value !== setId) setId = '';
    } catch { sel.innerHTML = `<option value="">${t('allSets')}</option>`; }
    syncLockBtn();
  };
  sel.onchange = () => {
    setId = sel.value;
    if (lockedSet(game) && lockedSet(game).id !== setId) { delete S.settings.setLock[game]; saveSettings(); }
    syncLockBtn();
    run();
  };
  $('#s-lock', body).onclick = () => {
    S.settings.setLock = S.settings.setLock || {};
    if (lockedSet(game)?.id === setId) delete S.settings.setLock[game];
    else S.settings.setLock[game] = { id: setId, name: sel.selectedOptions[0]?.textContent.split(' · ')[0] || setId };
    saveSettings(); syncLockBtn();
    const slot = $('#lock-slot'); if (slot) slot.innerHTML = setLockChip();
    toast(t(lockedSet(game) ? 'setLockedToast' : 'setUnlockedToast'), 'ok');
  };

  // --- résultats ---
  const resultHTML = (r, i) => `
      <button class="result ${r.numMatch ? 'match' : ''} ${r.best ? 'best' : ''}" data-i="${i}">
        <div class="result-img">${thumbImg(r.thumb, r.name)}</div>
        <div class="result-main">
          <div class="tile-name">${esc(r.name)}</div>
          <div class="tile-sub">${esc(r.set || '')}</div>
          <div class="tile-sub">${r.number ? `#${esc(r.number)}${r.setTotal ? '/' + r.setTotal : ''}` : ''} ${r.versions?.length > 1 ? `· ${r.versions.length} ${t('versions')}` : r.rarity ? '· ' + esc(r.rarity) : ''}</div>
          ${r.best ? `<div class="best-tag">${icon('sparkles')}${t('bestMatch')}</div>` : ''}
        </div>
        ${r.numMatch ? `<span class="badge-match">${icon('check')}${t('numberMatch')}</span>` : icon('plus', 'add-ic')}
      </button>`;
  let list = [];
  const draw = () => {
    out.innerHTML = list.map(resultHTML).join('');
    out.onclick = e => {
      const b = e.target.closest('[data-i]');
      if (b) openAdd(list[+b.dataset.i], { photo: o.photo, list: o.list });
    };
  };
  const run = async () => {
    const id = ++runId;
    const q = form.q.value.trim(), num = form.num.value.trim();
    if (!q && !num && !setId) { out.innerHTML = `<p class="muted center">${t('typeName')}</p>`; return; }
    out.innerHTML = Array(5).fill('<div class="result skeleton"><div></div><div></div></div>').join('');
    // tant que l'utilisateur n'a pas retouché le nom lu, on essaie aussi les autres mots lus sur la carte
    const candidates = q === (o.query || '') ? (o.candidates || []) : [];
    // résultat du scan affiché tel quel, tant que rien n'a été modifié dans la recherche
    if (o.preset && id === 1 && game === o.game) { list = o.preset; draw(); return; }
    let res = [];
    try {
      res = await providers[game].search(q, { lang, number: num, total: o.total, candidates, setId });
      for (const c of candidates) {
        if (res.length) break;
        if (c !== q) res = await providers[game].search(c, { lang, number: num, total: o.total, setId });
      }
    } catch (e) { if (id === runId) out.innerHTML = `<p class="error center">${t('networkError')}</p>`; return; }
    if (id !== runId) return;
    list = res;
    // Série choisie + photo, mais nom illisible : on compare la photo à TOUTES les cartes de la série
    const weak = !list.length || (list[0].score ?? 0) < 4;
    if (setId && o.photo && weak && game !== 'yugioh' && q === (o.query || '')) {
      out.innerHTML = `<div class="loading-block small"><div class="spinner"></div><p class="muted">${t('visualSearch')}</p></div>`;
      try {
        const all = await providers[game].search('', { lang, setId });
        const vis = await visualScores(all, o.photo, 400);
        if (id !== runId) return;
        if (vis.size) {
          all.forEach(r => { r.vis = vis.get(r.apiId) ?? -1; r.score = r.vis * 8; });
          all.sort((a, b) => b.vis - a.vis);
          if (all[0].vis > 0.35) all[0].best = true;
          list = all.slice(0, 30);
          draw();
          return;
        }
      } catch { /* on garde les résultats texte */ }
    }
    if (!list.length) {
      const other = lang === 'fr' ? 'en' : 'fr';
      out.innerHTML = `<div class="empty small"><p>${t('noResult')}</p>
        <button class="btn ghost" id="try-other">${t('tryLang')} ${other.toUpperCase()}</button></div>`;
      $('#try-other', out).onclick = () => { lang = other; syncLang(); fillSets(); run(); };
      return;
    }
    draw();
    // Comparaison visuelle avec la photo pour départager les éditions
    if (o.photo && game !== 'yugioh') {
      const vis = await visualScores(list, o.photo);
      if (id !== runId || !vis.size) return;
      list.forEach(r => { r.vis = vis.get(r.apiId); if (r.vis != null) r.score = (r.score || 0) + r.vis * 8; r.best = false; });
      list.sort((a, b) => (b.score || 0) - (a.score || 0));
      const top = list[0];
      if (top?.vis != null && top.vis > 0.35) top.best = true;
      draw();
    }
  };
  const syncLang = () => $$('.lang-row [data-l]', body).forEach(x => x.classList.toggle('on', x.dataset.l === lang));
  form.onsubmit = e => { e.preventDefault(); form.q.blur(); run(); };
  $$('#s-game button', body).forEach(b => b.onclick = () => {
    game = b.dataset.g;
    setId = lockedSet(game)?.id || '';
    $$('#s-game button', body).forEach(x => x.classList.toggle('on', x === b));
    fillSets(); run();
  });
  $$('.lang-row [data-l]', body).forEach(b => b.onclick = () => { lang = b.dataset.l; syncLang(); fillSets(); run(); });
  $$('[data-cand]', body).forEach(b => b.onclick = () => { form.q.value = b.dataset.cand; run(); });
  fillSets();
  if (o.query || o.number || setId) run(); else setTimeout(() => form.q.focus(), 350);
}

// ---------------------------------------------------------------- AJOUT
function defaultVariant(d) {
  if (d.game === 'yugioh') return 'normal';
  if (d.finishes?.length) return (d.finishes.find(f => f.group === 'base') || d.finishes[0]).key;
  const v = d.variantsAvailable;
  if (v && !v.normal && v.holo) return 'holo';
  return 'normal';
}


// Yu-Gi-Oh! : choix de la série dans laquelle la carte est sortie (ses raretés sont choisies ensuite, en piles)
function printingHTML(c, isNew) {
  if (c.game !== 'yugioh' || !c.printings?.length) return '';
  const sets = [...new Map(c.printings.map(p => [p.set, p])).values()];
  if (sets.length < 2) return '';
  const known = sets.some(p => p.set === c.set);
  return `<div class="field print-field">
    ${isNew && c.printUnsure ? `<div class="v-warn print-warn">${icon('info')}<div><b>${t('printUnsureTitle')}</b><span>${t('printUnsureText')}</span></div></div>` : ''}
    <label for="f-printing">${t('printing')}</label>
    <select id="f-printing" data-field="printing" class="input">${known ? '' : `<option value="" selected>${esc(c.set || '—')}</option>`}${sets.map(p =>
      `<option value="${esc(p.set)}" ${p.set === c.set ? 'selected' : ''}>${esc(p.set)} (${esc(String(p.code).split('-')[0])})</option>`).join('')}</select>
  </div>`;
}

function fieldsHTML(c, { isNew } = {}) {
  // Pokémon et Yu-Gi-Oh! : les versions sont gérées à part (une carte par version)
  const picker = c.game === 'pokemon' ? c.finishes?.length : c.game === 'yugioh' && c.printings?.length;
  const variants = c.game === 'yugioh' || picker ? ['normal'] : VARIANTS.filter(v => c.game !== 'mtg' || v === 'normal' || v === 'holo');
  return `
  <div class="fields">
    ${picker && isNew ? '' : `<div class="field">
      <label>${t('quantity')}</label>
      <div class="stepper"><button type="button" data-step="-1">${icon('minus')}</button><output id="f-qty">${c.qty || 1}</output><button type="button" data-step="1">${icon('plus')}</button></div>
    </div>`}
    ${variants.length > 1 ? `<div class="field">
      <label>${t('variant')}</label>
      <div class="seg small" data-field="variant">${variants.map(v => `<button type="button" data-v="${v}" class="${(c.variant || 'normal') === v ? 'on' : ''}">${t(c.game === 'mtg' && v === 'holo' ? 'var_foil' : 'var_' + v)}</button>`).join('')}</div>
    </div>` : ''}

    <div class="field">
      <label>${t('condition')}</label>
      <div class="seg small cond" data-field="condition">${Object.keys(COND).map(k => `<button type="button" data-v="${k}" class="${(c.condition || 'NM') === k ? 'on' : ''}" title="${t('cond_' + k)}">${k}</button>`).join('')}</div>
      <div class="hint">${t('cond_' + (c.condition || 'NM'))}</div>
    </div>
    <div class="field two">
      <div><label>${t('purchasePrice')} (${S.settings.currency})</label><input class="input" type="number" inputmode="decimal" step="0.01" min="0" data-field="purchase" value="${c.purchase ?? ''}" placeholder="0,00"></div>
      <div><label>${t('grade')}</label><input class="input" data-field="grade" value="${esc(c.grade || '')}" placeholder="PSA 10"></div>
    </div>
    ${isNew ? '' : `
    <div class="field two">
      <div><label>${t('customValue')} (${S.settings.currency})</label><input class="input" type="number" inputmode="decimal" step="0.01" min="0" data-field="customValue" value="${c.customValue != null && c.customValue !== '' ? +convert(+c.customValue, c.customCur || 'EUR', S.settings.currency).toFixed(2) : ''}" placeholder="${t('auto')}"></div>
      <div><label>${t('cardLanguage')}</label><select class="input" data-field="lang">${['fr', 'en', 'jp', 'de', 'es', 'it'].map(l => `<option ${c.lang === l ? 'selected' : ''} value="${l}">${l.toUpperCase()}</option>`).join('')}</select></div>
    </div>
    <div class="field"><label>${t('notes')}</label><textarea class="input" data-field="notes" rows="2" placeholder="${t('notesPh')}">${esc(c.notes || '')}</textarea></div>`}
  </div>`;
}

// Branche les champs d'édition ; onChange(c, champ) est appelé à chaque modif
function bindFields(root, c, onChange) {
  $$('[data-step]', root).forEach(b => b.onclick = () => {
    c.qty = Math.max(1, (c.qty || 1) + +b.dataset.step);
    $('#f-qty', root).textContent = c.qty;
    navigator.vibrate?.(8);
    onChange(c, 'qty');
  });
  $$('.seg[data-field]', root).forEach(seg => {
    const f = seg.dataset.field;
    $$('button', seg).forEach(b => b.onclick = () => {
      c[f] = b.dataset.v;
      $$('button', seg).forEach(x => x.classList.toggle('on', x === b));
      if (f === 'condition') seg.parentElement.querySelector('.hint').textContent = t('cond_' + c.condition);
      onChange(c, f);
    });
  });
  $$('input[data-field], textarea[data-field], select[data-field]', root).forEach(inp => {
    inp.addEventListener('change', () => {
      const f = inp.dataset.field;
      let v = inp.value;
      if (f === 'printing') {
        // autre série : on garde la même rareté si elle y existe, sinon la plus courante
        const list = ygoVersions(c.printings, v), p = list.find(x => x.rarity === c.rarity) || list[0];
        if (!p) return;
        c.printUnsure = false;
        $('.print-warn', root)?.remove();
        setFinish(c, p);
      } else if (f === 'purchase') c.purchase = v === '' ? null : +v;
      else if (f === 'customValue') { c.customValue = v === '' ? null : +v; c.customCur = S.settings.currency; }
      else if (f === 'lang' && c.game === 'yugioh') { setYgoLang(c, v); loadCatalog('yugioh').catch(() => null).then(cat => { setYgoLang(c, v, cat); onChange(c, f); }); return; }
      else c[f] = v.trim ? v.trim() : v;
      onChange(c, f);
    });
  });
}

function priceHTML(c) {
  const m = market(c);
  const v = unitValue(c);
  const cur = S.settings.currency;
  const f = condFactor(c);
  const custom = c.customValue != null && c.customValue !== '';
  // Analyse de tendance
  let verdict = '', vcls = 'flat';
  if (m.eur && m.avg30) {
    const d = (m.eur - m.avg30) / m.avg30;
    vcls = d > 0.08 ? 'up' : d < -0.08 ? 'down' : 'flat';
    verdict = t('verdict_' + vcls).replace('{p}', pct(d));
    if (m.avg1 && m.avg7 && Math.abs(m.avg1 - m.avg7) / m.avg7 > 0.25) verdict += ` ${t('volatile')}`;
  } else if ((c.history || []).length >= 2) {
    const tr = trendOf(c);
    vcls = tr > 0.03 ? 'up' : tr < -0.03 ? 'down' : 'flat';
    verdict = `${t('sinceAdded')} : ${pct(tr)}`;
  } else verdict = t('noHistory');

  const pts = [['30 j', m.avg30], ['7 j', m.avg7], ['24 h', m.avg1], [t('now'), m.eur]].filter(p => p[1] != null);
  const own = (c.history || []).map(p => ({ t: p.t, v: cur === 'EUR' ? p.eur ?? convert(p.usd, 'USD', 'EUR') : p.usd ?? convert(p.eur, 'EUR', 'USD') })).filter(p => p.v != null);
  const pl = c.purchase != null && v != null ? (v - c.purchase) : null;

  return `
  <div class="price-card">
    <div class="price-main">
      <div>
        <div class="muted small">${custom ? t('customValue') : t('estValue')}${c.game === 'pokemon' && c.finishes || c.game === 'yugioh' && c.rarity ? ` · ${esc(finishName(c))}` : ''}</div>
        <div class="price-big">${money(v)}</div>
        <div class="muted small">${!custom && f !== 1 ? `${t('condAdjusted')} (${c.condition} ×${f})` : ''}${(c.qty || 1) > 1 ? ` · ×${c.qty} = <b>${money((v || 0) * c.qty)}</b>` : ''}</div>
      </div>
      ${pl != null ? `<div class="pl ${pl >= 0 ? 'up' : 'down'}"><div class="muted small">${t('profit')}</div><b>${pl >= 0 ? '+' : ''}${money(pl)}</b><div class="small">${c.purchase ? pct(pl / c.purchase) : ''}</div></div>` : ''}
    </div>
    ${m.cmSuspect ? `<div class="v-warn price-warn">${icon('info')}<div><b>${t('cmSuspectTitle')}</b>
      <span>${t(m.usd != null ? 'cmSuspectText' : 'cmSuspectNoTp').replace('{cm}', money(m.cmSuspect.trend, 'EUR'))}</span></div></div>` : ''}
    <div class="verdict ${vcls}">${icon(vcls === 'up' ? 'up' : vcls === 'down' ? 'down' : 'flat')}<span>${verdict}</span></div>
    ${pts.length >= 2 ? `<div class="chart-box"><div class="muted small">${t('cmTrend')}</div>${lineChart(pts.map(p => ({ v: p[1] })), { labels: pts.map(p => p[0]), color: vcls === 'down' ? '#ef8372' : '#79c79a', fmt: x => money(x, 'EUR') })}</div>` : ''}
    <div class="price-grid">
      ${m.eur != null ? `<div><span>Cardmarket</span><b>${money(m.eur, 'EUR')}</b><em>${t('trendPrice')}</em></div>` : ''}
      ${m.low != null ? `<div><span>Cardmarket</span><b>${money(m.low, 'EUR')}</b><em>${t('lowPrice')}</em></div>` : ''}
      ${m.usd != null ? `<div><span>TCGplayer</span><b>${money(m.usd, 'USD')}</b><em>${t('marketPrice')}</em></div>` : ''}
      ${m.usdLow != null ? `<div><span>TCGplayer</span><b>${money(m.usdLow, 'USD')} – ${money(m.usdHigh, 'USD')}</b><em>${t('range')}</em></div>` : ''}
      ${m.exact && m.from != null ? `<div><span>TCGplayer</span><b>${money(m.from, 'USD')}</b><em>${t('lowPrice')}</em></div>` : ''}
      ${m.altArt ? `<div><span>TCGplayer</span><b>${money(m.altArt, 'USD')}</b><em>${t('altArtPrice')}</em></div>` : ''}
      ${m.exact && m.cmAny != null ? `<div><span>Cardmarket</span><b>${money(m.cmAny, 'EUR')}</b><em>${t('cmAnyPrice')}</em></div>` : ''}
      ${m.ebay != null ? `<div><span>eBay</span><b>${money(m.ebay, 'USD')}</b><em>${t('marketPrice')}</em></div>` : ''}
      ${m.eur == null && m.usd == null ? `<div class="wide"><span>${t(m.exact ? 'noRecentSale' : 'noPrice')}</span></div>` : ''}
    </div>
    ${frOfferHTML(c)}
    ${c.game === 'yugioh' ? `<p class="ygo-note">${t(m.exact ? 'ygoExactNote' : 'ygoSharedNote')}${m.exact && m.edition ? ` ${t('ygoEd_' + m.edition)}` : ''}${m.altArt ? ` ${t('altArtNote')}` : ''}</p>` : ''}
    ${own.length >= 2 ? `<div class="chart-box"><div class="muted small">${t('myHistory')}</div>${lineChart(own.slice(-30).map(p => ({ v: p.v })), { color: '#d9b56c', fmt: x => money(x) })}</div>` : ''}
  </div>`;
}

// Offre FR relevée à la main sur Cardmarket (vendeur de confiance, carte en français).
// Aucune source publique ne donne ce prix : on le note, il s'affiche à côté sans changer la valeur de la collection.
const frOfferOf = c => (c.frOffer && c.frOffer.key === finKey(c) ? c.frOffer : null);
function relDays(at) {
  const d = Math.floor((Date.now() - at) / 864e5);
  return d <= 0 ? t('frToday') : d === 1 ? t('frYesterday') : t('frDaysAgo').replace('{n}', d);
}
function frOfferHTML(c) {
  if (!S.cards.includes(c)) return ''; // aperçu d'une autre version : rien à noter
  const fr = frOfferOf(c);
  return `<div class="fr-offer">
    <div class="fr-head"><div><b>${t('frOfferTitle')}</b><span>${t('frOfferSub')}</span></div>
      <a class="chip" href="${esc(cmOfferUrl(c))}" target="_blank" rel="noopener">${t('frOfferSee')}${icon('external')}</a></div>
    <label class="fr-row"><input id="fr-offer" type="text" inputmode="decimal" autocomplete="off" placeholder="${t('frOfferPh')}" value="${fr ? String(fr.price).replace('.', ',') : ''}"><span>€</span>
      <em>${fr ? `${t('frNoted')} ${relDays(fr.at)}` : t('frOfferHelp')}</em></label>
  </div>`;
}

// ---------------------------------------------------------------- VERSIONS D'UNE CARTE
// Une même carte existe souvent en plusieurs versions dans une série (normale, illustration rare,
// illustration spéciale, gold…) avec des prix très différents. Si la mauvaise version a été choisie,
// la valeur affichée est fausse : on compare donc systématiquement avec les autres versions.
const foldName = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const versionsCache = new Map();
const nmValue = d => unitValue({ ...d, variant: d.variant || defaultVariant(d), condition: 'NM', customValue: null, grade: null });

function otherVersions(c) {
  if (!['pokemon', 'mtg'].includes(c.game) || !c.setId) return Promise.resolve([]);
  const key = `${c.game}|${c.apiId}|${c.lang}`;
  if (!versionsCache.has(key)) {
    versionsCache.set(key, (async () => {
      const all = await setCards(c.game, c.lang || S.settings.cardLang, { setId: c.setId, set: c.set });
      const myName = foldName(c.game === 'mtg' ? (c.altName || c.name) : c.name);
      const same = all.filter(r => r.apiId !== c.apiId && normNum(r.number) !== normNum(c.number)
        && foldName(c.game === 'mtg' ? (r.altName || r.name) : r.name) === myName).slice(0, 8);
      const details = (await Promise.all(same.map(r => providers[c.game].getDetails(r.apiId, r.lang || c.lang).catch(() => null)))).filter(Boolean);
      // Produit Cardmarket partagé entre versions = erreur de la source : seul le numéro le plus bas
      // (la version standard) garde le prix Cardmarket, les autres passent sur TCGplayer.
      const group = [c, ...details];
      const cmId = x => x.baseCm || x.pricingRaw?.cardmarket?.idProduct;
      const numOf = x => parseInt(String(x.number).replace(/\D/g, ''), 10) || 0;
      group.forEach(x => {
        x.cmShared = c.game === 'pokemon' && !!cmId(x) && group.some(y => y !== x && cmId(y) === cmId(x) && numOf(y) < numOf(x));
      });
      return details.map(d => ({ ...d, value: nmValue(d) })).sort((a, b) => (b.value || 0) - (a.value || 0));
    })().catch(e => { versionsCache.delete(key); throw e; }));
  }
  return versionsCache.get(key);
}

// Une autre version vaut nettement plus que celle choisie ?
function pricierVersion(c, versions) {
  const best = versions[0];
  if (!best?.value) return null;
  const mine = nmValue(c) || 0;
  return best.value >= 15 && best.value > mine * 3 ? best : null;
}

// Remplace la version d'une carte en gardant quantité, état, prix d'achat, notes, photo…
function swapVersion(c, d) {
  Object.assign(c, {
    set: d.set || c.set, setId: d.setId || c.setId, setLogo: d.setLogo ?? c.setLogo, printed: d.printed || null,
    apiId: d.apiId, name: d.name, number: d.number, rarity: d.rarity, image: d.image, thumb: d.thumb,
    artist: d.artist, setTotal: d.setTotal ?? c.setTotal, variantsAvailable: d.variantsAvailable,
    pricingRaw: d.pricingRaw, cmShared: !!d.cmShared, priceUpdated: Date.now(), history: [], versionOk: true, versionConfirmed: true,
  });
  // on garde la même finition si elle existe pour cette carte
  const key = d.finishes?.some(f => f.key === c.variant) ? c.variant : defaultVariant(d);
  const f = d.finishes?.find(x => x.key === key);
  if (f) { setFinish(c, f, d.pricingRaw); c.finishes = lightFinishes(d.finishes); } else Object.assign(c, { variant: key, variantType: null, variantLabel: '' });
  pushHistory(c);
}

// Originale ou réédition d'une collection classique (même illustration, même numéro imprimé,
// mais un tampon d'anniversaire et un prix différent) : on demande laquelle c'est.
const reprintCache = new Map();
async function reprintChoices(c) {
  if (c.game !== 'pokemon') return null;
  const info = await reprintsOf(c.apiId);
  if (!info) return null; // jamais rééditée : pas de question
  const key = `${c.apiId}|${c.lang}`;
  if (!reprintCache.has(key)) {
    // au plus 8 autres versions, l'originale toujours comprise
    const ids = [...new Set([info.original, ...info.ids].filter(id => id !== c.apiId))].slice(0, 8);
    reprintCache.set(key, Promise.all(ids.map(id => providers.pokemon.getDetails(id, c.lang).catch(() => null)))
      .then(l => l.filter(Boolean)).catch(e => { reprintCache.delete(key); throw e; }));
  }
  const others = await reprintCache.get(key);
  return others.length ? { original: info.original, years: info.years, others, kind: c.apiId === info.original ? 'original' : 'reprint' } : null;
}
function reprintHTML(c, r) {
  const tile = (x, mine, i) => `<div class="rp ${mine ? 'on' : ''}">
    <span class="rp-img ${rk(x)}">${thumbImg(x.thumb || x.image, x.name)}${rarityMark(x)}</span>
    <b>${t(x.apiId === r.original ? 'originalLabel' : 'reprintLabel')}${r.years[x.setId] ? ` ${r.years[x.setId]}` : ''}</b>
    <span>${esc(x.set || '')}</span><span>n° ${esc(x.printed || `${x.number}${x.setTotal ? '/' + x.setTotal : ''}`)}</span>
    <strong>${money(nmValue(x))}</strong>
    ${mine ? `<em>${icon('check')}${t('thisCard')}</em>` : `<button type="button" class="btn ghost" data-rp="${i}">${t('reprintPick')}</button>`}
  </div>`;
  return `<section class="reprint"><h3>${t('reprintTitle')}</h3><p>${t(r.kind === 'original' ? 'reprintHintOriginal' : 'reprintHintReprint')}</p>
    <div class="rp-row ${r.others.length > 1 ? 'many' : ''}">${tile(c, true)}${r.others.map((x, i) => tile(x, false, i)).join('')}</div></section>`;
}
const isClassic = x => /^(30th-c|cel25cc)$/.test(x.setId || '');

// Autres versions de la carte dans la série (autre numéro : illustration rare, gold…), en piles comme les raretés Yu-Gi-Oh! :
// le compteur ajoute la version comme une carte à part. counts : quantités à ajouter (nouvelle carte).
const altOwned = (c, d) => sum(S.cards.filter(x => x.game === c.game && x.apiId === d.apiId && (x.list || 'collection') === (c.list || 'collection')), x => x.qty || 1);
function versionsHTML(c, versions, { review = false, counts = null } = {}) {
  if (!versions.length) return '';
  const best = pricierVersion(c, versions);
  return `<section class="versions">
    ${best && !c.versionOk ? `<div class="v-warn">${icon('info')}<div><b>${t('versionWarnTitle')}</b>
      <span>${t('versionWarnText').replace('{r}', esc(best.rarity || '')).replace('{n}', esc(best.number)).replace('{p}', money(best.value))}</span>
      <button type="button" class="btn ghost" data-swap="${versions.indexOf(best)}">${t('replaceBy')} n° ${esc(best.number)}</button></div></div>` : ''}
    <h3>${t('otherVersions')}</h3>
    <div class="vers">${versions.map((d, i) => {
      const n = altOwned(c, d), k = counts ? counts.get(i) || 0 : n, all = counts ? n + k : n;
      return `<div class="ver alt ${all ? '' : 'none'}" data-alt="${i}" style="--stack:${copiesShadow(all)}">
        <div class="ver-top"><span class="ver-img ${finClass(d)} ${rk(d)}">${thumbImg(d.thumb || d.image, d.name)}${rarityMark(d)}</span>
          <b>n° ${esc(d.number)}</b><span>${money(d.value)}</span><span>${esc(d.rarity || '—')}</span>${counts && n ? `<em>${t('inCollection')} ×${n}</em>` : ''}</div>
        <div class="stepper sm"><button type="button" data-ad="-1" aria-label="${t('removeOne')} n° ${esc(d.number)}" ${k ? '' : 'disabled'}>${icon('minus')}</button><output>${k}</output><button type="button" data-ad="1" aria-label="${t('addOne')} n° ${esc(d.number)}">${icon('plus')}</button></div>
      </div>`;
    }).join('')}</div>
    <label class="fin-fix">${t('wrongNumber')} <select data-swapsel><option value="">—</option>${versions.map((d, i) => `<option value="${i}">n° ${esc(d.number)}, ${esc(d.rarity || '—')}</option>`).join('')}</select></label>
    ${best && !c.versionOk && review ? `<button type="button" class="btn ghost block" data-confirm>${icon('check')}${t('keepThisVersion')}</button>` : ''}
  </section>`;
}
// Envies en un geste depuis une série : la carte (dans sa version par défaut) part directement dans les envies
const inWishlist = r => S.cards.some(x => x.game === r.game && x.apiId === r.apiId && x.list === 'wishlist');
async function quickWish(r, finish, btn) {
  if (inWishlist(r)) return toast(`${icon('heart')} ${t('alreadyWished')}`);
  btn.disabled = true;
  try {
    const d = await providers[r.game].getDetails(r.apiId, r.lang || S.settings.cardLang, r.extra);
    await addVersionCopy(d, 1, { list: 'wishlist', finish });
    btn.classList.add('on');
    navigator.vibrate?.(12);
    toast(`${icon('heart')} <b>${esc(d.name)}</b> ${t('addedWish')}`, 'ok');
  } catch { toast(t('networkError'), 'warn'); }
  btn.disabled = false;
}
// Ajoute n exemplaires d'une autre version (fiche complète d), dans sa finition par défaut
async function addVersionCopy(d, n, { list = 'collection', condition = 'NM', finish } = {}) {
  const x = { uid: newId(), ...d, qty: n, condition, list, purchase: null, addedAt: Date.now(), photo: null, history: [], variant: d.finishes?.some(f => f.key === finish) ? finish : defaultVariant(d) };
  delete x.value; delete x.official; delete x.fallback;
  const f = d.finishes?.find(y => y.key === x.variant) || d.finishes?.[0];
  if (f && d.game === 'pokemon') { setFinish(x, f, d.pricingRaw); x.finishes = lightFinishes(d.finishes); }
  // Yu-Gi-Oh! : la rareté et le code demandés
  const yv = d.game === 'yugioh' && finish && ygoVersions(d.printings, d.set).find(v => v.key === finish);
  if (yv) setFinish(x, yv, d.pricingRaw);
  const same = S.cards.find(y => y.game === x.game && y.apiId === x.apiId && finKey(y) === finKey(x) && (y.list || 'collection') === list && y.condition === condition && !y.grade);
  if (same) { same.qty = (same.qty || 1) + n; await saveCard(same); } else { pushHistory(x); await saveCard(x); }
}

// ---------------------------------------------------------------- VERSIONS (normale, holo, reverse…)
const sameFinish = (c, key) => x => x.game === c.game && x.apiId === c.apiId && finKey(x) === key
  && (x.list || 'collection') === (c.list || 'collection');
const ownedCount = (c, key) => sum(S.cards.filter(sameFinish(c, key)), x => x.qty || 1);
const finishValue = (c, f, base) => unitValue(setFinish({ ...c, customValue: null, grade: null }, f, base));

// Versions d'une carte, une pile par version. counts : quantités à ajouter (nouvelle carte) ;
// sinon le compteur montre ce que tu possèdes et modifie directement la collection
function finishRows(c, finishes, base, { counts, current } = {}) {
  const row = f => {
    const n = ownedCount(c, f.key), k = counts ? counts.get(f.key) || 0 : n, all = counts ? n + k : n;
    const name = esc(finishName(f));
    const ygo = c.game === 'yugioh';
    return `<div class="ver ${all ? '' : 'none'} ${f.key === (counts ? finKey(c) : current) ? 'on' : ''} ${ygo ? 'ygo' : ''}" data-fin="${esc(f.key)}" style="--stack:${copiesShadow(all)}">
      <button type="button" class="ver-top"><span class="ver-img ${finClass(setFinish({ ...c }, f, base))} ${ygo ? rk({ ...c, rarity: f.rarity }) : ''}">${thumbImg(cardSrc(c))}${ygo ? rarityMark({ ...c, rarity: f.rarity }) : ''}</span>
        <b>${ygo ? esc(f.rarity || '—') : f.group === 'pattern' ? esc(f.label) : name}</b><span>${ygo && !f.tcg && finishes.length > 1 ? '—' : money(finishValue(c, f, base))}</span>${ygo ? `<span>${esc(f.code)}</span>` : ''}${counts && n ? `<em>${t('inCollection')} ×${n}</em>` : ''}</button>
      <div class="stepper sm"><button type="button" data-d="-1" aria-label="${t('removeOne')} ${name}" ${k ? '' : 'disabled'}>${icon('minus')}</button><output>${k}</output><button type="button" data-d="1" aria-label="${t('addOne')} ${name}">${icon('plus')}</button></div>
    </div>`;
  };
  const main = finishes.filter(f => f.group !== 'special' || f.key === current), special = finishes.filter(f => f.group === 'special' && f.key !== current);
  return `<section class="finishes">
    <h3>${t(counts ? 'whichFinish' : 'myVersions')}</h3>
    <div class="vers">${main.map(row).join('')}</div>
    ${special.length ? `<details class="fin-special" ${special.some(f => counts?.get(f.key)) ? 'open' : ''}><summary>${t('specialFinishes')} (${special.length})</summary><div class="vers">${special.map(row).join('')}</div></details>` : ''}
    ${c.game === 'yugioh' ? `${finishes.length > 1 ? `<p class="ygo-note">${t('ygoPriceNote')}</p>` : ''}</section>` : `<details class="fin-help"><summary>${icon('info')}${t('finishHelp')}</summary>
      <p><span class="fin-swatch fin-normal"></span><span>${t("finishHelp_normal")}</span></p>
      <p><span class="fin-swatch fin-holo"></span><span>${t("finishHelp_holo")}</span></p>
      <p><span class="fin-swatch fin-reverse"></span><span>${t("finishHelp_reverse")}</span></p>
    </details>
  </section>`}`;
}

// Redessine les versions sans perdre le défilement ni les volets ouverts
function keepFinishes(box, html) {
  const open = $$('details[open]', box).map(x => x.className), pos = $$('.vers', box).map(x => x.scrollLeft);
  box.innerHTML = html;
  $$('details', box).forEach(x => { if (open.includes(x.className)) x.open = true; });
  $$('.vers', box).forEach((x, i) => { x.scrollLeft = pos[i] || 0; });
}

async function openAdd(r, { photo, list, finish } = {}) {
  const body = openSheet(`<div class="loading-block"><div class="spinner"></div><p class="muted">${t('loadingCard')}</p></div>`, { cls: 'tall' });
  let d;
  try { d = await providers[r.game].getDetails(r.apiId, r.lang, r.extra); }
  catch (e) { body.innerHTML = `<p class="error center">${t('networkError')}</p>`; return; }
  const c = { uid: newId(), ...d, qty: 1, condition: 'NM', variant: defaultVariant(d), list: list || 'collection', purchase: null, addedAt: Date.now(), photo: photo || null, history: [] };
  delete c.official; delete c.fallback;
  // Pokémon : versions de la carte et quantité à ajouter pour chacune
  let finishes = null, base = null, counts = null;
  const initFinishes = x => {
    finishes = x.finishes?.length && c.game !== 'mtg' ? x.finishes : null;
    if (c.game === 'yugioh') delete c.finishes; // déjà présentes dans « printings »
    if (!finishes) return;
    base = x.pricingRaw;
    const key = c.game === 'yugioh' ? finKey(c) : defaultVariant(x);
    const f = finishes.find(y => y.key === finish) || finishes.find(y => y.key === key) || finishes[0];
    counts = new Map([[f.key, 1]]);
    if (c.game === 'pokemon') c.finishes = lightFinishes(finishes);
    setFinish(c, f, base);
  };
  initFinishes(d);

  const owned = () => S.cards.find(x => x.game === c.game && x.apiId === c.apiId && (x.variant || 'normal') === c.variant && x.condition === c.condition && (x.list || 'collection') === c.list && normNum(x.number) === normNum(c.number) && (c.game !== 'yugioh' || x.rarity === c.rarity));
  let pricierFlag = false; // une version plus chère existe et l'utilisateur garde celle-ci
  let alts = []; const altCounts = new Map(); // autres versions de la série et quantités à ajouter
  const render = () => {
    body.innerHTML = `
    <div class="detail-head">
      ${cardVisual(c, 'md')}
      <div class="detail-info">
        <span class="game-tag inline" style="--g:${GAMES[c.game].color}">${GAMES[c.game].label}</span>
        <h2>${esc(c.name)}</h2>
        <div class="muted">${esc(c.set || '')}</div>
        <div class="muted small">${c.number ? `#${esc(c.number)}${c.setTotal ? '/' + c.setTotal : ''}` : ''}${c.printed ? ` (${t('printedAs')} ${esc(c.printed)})` : ''}</div>
        ${c.rarity ? `<div class="detail-rk">${rarityText(c)}</div>` : ''}
        <div id="owned"></div>
      </div>
    </div>
    <div id="reprint"></div>
    ${printingHTML(c, true)}
    <div id="finishes"></div>
    <div id="price">${priceHTML(c)}</div>
    <div id="versions"></div>
    ${fieldsHTML(c, { isNew: true })}
    <div class="sticky-actions add-row">
      <button class="btn ghost other-list" id="other-btn" type="button">${icon(c.list === 'wishlist' ? 'cards' : 'heart')}<span>${t(c.list === 'wishlist' ? 'tab_collection' : 'tab_wishlist')}</span></button>
      <button class="btn primary block" id="add-btn">${icon('plus')}<span>${t('add')}</span></button>
    </div>`;
    bindTilt(body);
    refreshOwned();
    bindFields(body, c, (_, field) => {
      if (field === 'printing') { finish = null; initFinishes({ finishes: ygoVersions(c.printings, c.set), pricingRaw: c.pricingRaw }); return render(); }
      $('#price', body).innerHTML = priceHTML(c); drawFinishes(); refreshOwned();
    });
    drawFinishes();
    $('#finishes', body).onclick = e => {
      const row = e.target.closest('[data-fin]');
      if (!row || !finishes) return;
      const f = finishes.find(x => x.key === row.dataset.fin), btn = e.target.closest('[data-d]');
      if (btn) { counts.set(f.key, Math.max(0, (counts.get(f.key) || 0) + +btn.dataset.d)); navigator.vibrate?.(8); }
      // toucher une ligne affiche le prix détaillé et le reflet de cette version
      setFinish(c, f, base);
      $('.holo-card', body).outerHTML = cardVisual(c, 'md');
      bindTilt(body);
      $('#price', body).innerHTML = priceHTML(c);
      drawFinishes(); refreshOwned();
    };
    $('#add-btn', body).onclick = add;
    // l'autre liste en un geste : « Envies » depuis la collection (ou « Collection » depuis les envies)
    $('#other-btn', body).onclick = () => { c.list = c.list === 'wishlist' ? 'collection' : 'wishlist'; add(); };
    // Originale ou réédition d'une collection classique : on demande laquelle
    reprintChoices(c).then(r => {
      if (!r || !body.isConnected) return;
      const box = $('#reprint', body);
      box.innerHTML = reprintHTML(c, r);
      box.onclick = e => {
        const b = e.target.closest('[data-rp]');
        if (!b) return;
        const d = r.others[+b.dataset.rp];
        swapVersion(c, d);
        c.versionConfirmed = true;
        finish = null;
        initFinishes(d);
        render();
        body.scrollTo({ top: 0, behavior: 'smooth' });
      };
    }).catch(() => {});
    // Autres versions de cette carte dans la série (pour éviter de garder la version la moins chère par erreur)
    otherVersions(c).then(vs => {
      if (!body.isConnected || !vs.length) return;
      alts = vs;
      $('#price', body).innerHTML = priceHTML(c); // le prix peut changer (produit Cardmarket partagé)
      drawFinishes(); refreshOwned();
      pricierFlag = !!pricierVersion(c, vs) && !c.versionOk;
      if (!pricierFlag) c.versionOk = true;
      const box = $('#versions', body);
      const draw = () => keepFinishes(box, versionsHTML(c, vs, { counts: altCounts }));
      draw();
      // remplace la carte à ajouter par une autre version (mauvais numéro lu au scan)
      const swap = i => {
        const prev = { ...c };
        if (finishes) Object.assign(prev, { finishes, pricingRaw: base });
        swapVersion(c, vs[i]);
        versionsCache.set(`${c.game}|${c.apiId}|${c.lang}`, Promise.resolve([{ ...prev, value: nmValue(prev) }, ...vs.filter((_, j) => j !== i)].sort((a, b) => (b.value || 0) - (a.value || 0))));
        altCounts.clear();
        initFinishes(vs[i]);
        render();
        body.scrollTo({ top: 0, behavior: 'smooth' });
      };
      $('[data-swapsel]', box)?.addEventListener('change', e => { if (e.target.value !== '') swap(+e.target.value); });
      box.onclick = e => {
        const s = e.target.closest('[data-swap]');
        if (s) return swap(+s.dataset.swap);
        const b = e.target.closest('[data-ad]'), v = e.target.closest('[data-alt]');
        if (!b || !v) return;
        const i = +v.dataset.alt;
        altCounts.set(i, Math.max(0, (altCounts.get(i) || 0) + +b.dataset.ad));
        navigator.vibrate?.(8);
        draw(); refreshOwned();
        $('[data-swapsel]', box)?.addEventListener('change', e2 => { if (e2.target.value !== '') swap(+e2.target.value); });
      };
    }).catch(() => {});
  };
  const drawFinishes = () => {
    if (!finishes) return;
    keepFinishes($('#finishes', body), finishRows(c, finishes, base, { counts }));
  };
  const refreshOwned = () => {
    const altN = sum([...altCounts.values()], x => x), altTotal = sum([...altCounts], ([i, k]) => k * (alts[i]?.value || 0));
    if (finishes || altN) {
      const n = (finishes ? sum([...counts.values()], x => x) : c.qty || 1) + altN, btn = $('#add-btn', body);
      const total = (finishes ? sum(finishes, f => (counts.get(f.key) || 0) * (finishValue(c, f, base) || 0)) : (c.qty || 1) * (unitValue(c) || 0)) + altTotal;
      btn.disabled = !n;
      const other = $('#other-btn', body); if (other) other.disabled = !n;
      $('span', btn).textContent = !n ? t('chooseFinish') : `${t(c.list === 'wishlist' ? 'addWish' : 'add')}${n > 1 ? ` (${n})` : ''} · ${money(total)}`;
      return;
    }
    const o = owned();
    $('#owned', body).innerHTML = o ? `<span class="pill ok">${icon('check')}${t('alreadyOwned')} ×${o.qty || 1}</span>` : '';
    $('#add-btn span', body).textContent = c.list === 'wishlist' ? t('addWish') : o ? t('addOneMore') : t('add');
  };

  const add = async () => {
    const progressOf = () => (c.list === 'wishlist' ? null : groupSets(S.cards.filter(inCollection)).find(g => g.key === setKey(c)));
    const before = progressOf();
    // autres versions choisies dans la série : chacune devient une carte à part
    for (const [i, k] of altCounts) if (k && alts[i]) await addVersionCopy(alts[i], k, { list: c.list, condition: c.condition });
    if (finishes) {
      let first = true;
      for (const f of finishes) {
        const n = counts.get(f.key) || 0;
        if (!n) continue;
        // chaque version est une carte à part entière
        const x = setFinish({ ...c, uid: newId(), qty: n, history: [], photo: first ? c.photo : null }, f, base);
        const same = S.cards.find(y => sameFinish(x, f.key)(y) && y.condition === x.condition && !y.grade === !x.grade && (y.grade || '') === (x.grade || ''));
        if (same) {
          same.qty = (same.qty || 1) + n;
          if (x.purchase != null && same.purchase == null) same.purchase = x.purchase;
          await saveCard(same);
        } else {
          pushHistory(x); await saveCard(x);
          if (first && pricierFlag && x.list !== 'wishlist') { S.settings.versionFlags = [...(S.settings.versionFlags || []), x.uid]; saveSettings(); }
        }
        first = false;
      }
      return finishAdd(before, progressOf);
    }
    const o = owned();
    if (o) { o.qty = (o.qty || 1) + (c.qty || 1); if (c.purchase != null && o.purchase == null) o.purchase = c.purchase; await saveCard(o); }
    else {
      pushHistory(c); await saveCard(c);
      if (pricierFlag && c.list !== 'wishlist') { S.settings.versionFlags = [...(S.settings.versionFlags || []), c.uid]; saveSettings(); }
    }
    finishAdd(before, progressOf);
  };
  const finishAdd = (before, progressOf) => {
    if (c.game !== space() && S.route !== 'scan') { setSpace(c.game); if (S.route === 'set') location.hash = '#/sets'; } // on montre l'espace de la carte ajoutée
    navigator.vibrate?.([20, 40, 20]);
    toast(`${icon('check')} <b>${esc(c.name)}</b> ${t(c.list === 'wishlist' ? 'addedWish' : 'added')}`, 'ok');
    if (c.list !== 'wishlist') celebrate(before, progressOf(), c.set || '');
    snapshotValue();
    closeSheets(sheets.length);
    if (S.route !== 'scan') rerender();
  };
  render();
}

// ---------------------------------------------------------------- FICHE CARTE
function openCard(id, { review = false } = {}) {
  const c = S.cards.find(x => x.uid === id);
  if (!c) return;
  let dirty = false; // on ne redessine la page à la fermeture que si la carte a changé
  const body = openSheet('', { cls: 'tall', onClose: () => { if (dirty && S.route !== 'scan') rerender(); } });
  body.addEventListener('change', async e => {
    if (e.target.id !== 'fr-offer') return;
    const v = parseFloat(String(e.target.value).replace(/\s/g, '').replace(',', '.'));
    if (v > 0) c.frOffer = { key: finKey(c), price: Math.round(v * 100) / 100, at: Date.now() };
    else delete c.frOffer;
    await saveCard(c); dirty = true;
    $('#price', body).innerHTML = priceHTML(c);
    if (v > 0) toast(`${icon('check')} ${t('frOfferTitle')} : ${money(c.frOffer.price, 'EUR')}`, 'ok');
  });
  const fill = () => {
    const links = marketLinks(c);
    body.innerHTML = `
    <div class="detail-head big">
      ${cardVisual(c, 'lg')}
      <div class="detail-info">
        <h2>${esc(c.name)}</h2>
        <div class="muted">${[c.set, c.number && `n° ${c.number}${c.setTotal ? '/' + c.setTotal : ''}${c.printed ? ` (${t('printedAs')} ${c.printed})` : ''}`].filter(Boolean).map(esc).join(', ')}</div>
        ${c.rarity ? `<div class="detail-rk">${rarityText(c)}</div>` : ''}
        ${c.artist ? `<div class="muted small">${t('artist')} : ${esc(c.artist)}</div>` : ''}
        <div class="muted small">${t('addedOn')} ${new Date(c.addedAt).toLocaleDateString(locale())}</div>
      </div>
    </div>
    <div id="reprint"></div>
    ${c.photo && c.image ? `<details class="my-photo" ${review ? 'open' : ''}><summary>${icon('image')} ${t('myScan')}</summary><img src="${c.photo}" alt=""></details>` : ''}
    ${printingHTML(c)}
    <div id="finishes"></div>
    <div id="versions"></div>
    <div id="price">${priceHTML(c)}</div>
    <div class="links">${links.map(l => `<a class="chip" href="${l.url}" target="_blank" rel="noopener">${l.label}${icon('external')}</a>`).join('')}</div>
    ${fieldsHTML(c)}
    <div class="action-row">
      <button class="btn ghost" id="c-refresh">${icon('refresh')}${t('refreshPrice')}</button>
      <button class="btn ghost" id="c-share">${icon('share')}${t('share')}</button>
      <button class="btn ghost" id="c-move">${icon(c.list === 'wishlist' ? 'cards' : 'heart')}${t(c.list === 'wishlist' ? 'moveToCollection' : 'moveToWishlist')}</button>
      <button class="btn danger" id="c-del">${icon('trash')}${t('delete')}</button>
    </div>`;
    bindTilt(body);
    let redrawFinishes = null;
    bindFields(body, c, async (_, field) => {
      dirty = true; $('#price', body).innerHTML = priceHTML(c); await saveCard(c);
      if (field === 'printing' || field === 'lang' && c.game === 'yugioh') return fill();
      redrawFinishes?.();
    });

    // Normale, holo, reverse, ou raretés Yu-Gi-Oh! : ajouter une autre version, ou corriger celle de cette carte
    const details = c.game === 'pokemon' ? providers.pokemon.getDetails(c.apiId, c.lang)
      : c.game === 'yugioh' ? Promise.resolve({ finishes: ygoVersions(c.printings, c.set), pricingRaw: c.pricingRaw }) : null;
    details?.then(d => {
      if (!body.isConnected || !S.cards.includes(c) || (!d.finishes?.length && !c.printings?.length)) return;
      const box = $('#finishes', body), key0 = finKey(c);
      // carte enregistrée avant la gestion des versions : on la rattache à la bonne
      if (c.game === 'pokemon' && !c.finishes) {
        applyPricing(c, d);
        saveCard(c); dirty = true;
        if (c.variant !== key0) return fill();
      }
      // version notée qui ne figure pas (ou plus) dans la base : on la laisse dans la liste
      if (!d.finishes.some(f => f.key === finKey(c))) {
        d.finishes.unshift(c.game === 'yugioh' ? { key: finKey(c), type: 'normal', group: 'base', label: c.rarity || '—', code: c.number || '', rarity: c.rarity || '', set: c.set, tcg: c.pricingRaw?.tcg }
          : { key: c.variant || 'normal', type: finType(c), label: c.variantLabel || undefined, group: 'base', pricing: c.pricingRaw?.own ? c.pricingRaw : undefined });
      }
      const draw = redrawFinishes = () => {
        keepFinishes(box, finishRows(c, d.finishes, d.pricingRaw, { current: finKey(c) })
          + `<label class="fin-fix" ${d.finishes.length < 2 ? 'hidden' : ''}>${t('fixFinish')} <select>${d.finishes.map(f => `<option value="${esc(f.key)}" ${f.key === finKey(c) ? 'selected' : ''}>${esc(finishName(f))}</option>`).join('')}</select></label>`);
        $('select', box).onchange = async e => {
          const f = d.finishes.find(x => x.key === e.target.value);
          // déjà une carte identique dans cette version : on regroupe les exemplaires
          const twin = S.cards.find(x => x !== c && sameFinish(c, f.key)(x) && x.condition === c.condition && (x.grade || '') === (c.grade || ''));
          setFinish(c, f, d.pricingRaw);
          if (c.game === 'pokemon') c.finishes = lightFinishes(d.finishes);
          if (twin) {
            c.qty = (c.qty || 1) + (twin.qty || 1);
            if (c.purchase == null) c.purchase = twin.purchase;
            if (!c.notes) c.notes = twin.notes;
            S.cards = S.cards.filter(x => x !== twin);
            await db.del(twin.uid);
            clearVersionFlag(twin.uid);
          }
          c.history = [];
          pushHistory(c);
          await saveCard(c); snapshotValue(); dirty = true;
          fill();
          toast(`${icon('check')} ${esc(finishName(c))} · ${money(unitValue(c))}`, 'ok');
        };
      };
      draw();
      // ta version est visible tout de suite, même au bout de la rangée
      const here = $('.ver.on', box);
      if (here) here.parentElement.scrollLeft = here.offsetLeft - here.parentElement.offsetLeft - 22;
      box.onclick = async e => {
        const row = e.target.closest('[data-fin]');
        if (!row) return;
        const f = d.finishes.find(x => x.key === row.dataset.fin), btn = e.target.closest('[data-d]');
        if (!btn) {
          // voir la version : son reflet sur la grande carte et son prix (ou sa fiche si on la possède)
          const mine = S.cards.find(sameFinish(c, f.key));
          if (mine && mine !== c && f.key !== finKey(c)) { closeSheet(); setTimeout(() => openCard(mine.uid), 360); return; }
          const look = setFinish({ ...c, customValue: null, grade: null }, f, d.pricingRaw);
          const shown = f.key === finKey(c) ? c : look;
          $('.holo-card', body).outerHTML = cardVisual(shown, 'lg');
          $('#price', body).innerHTML = priceHTML(shown);
          $$('.ver', box).forEach(x => x.classList.toggle('on', x === row));
          bindTilt(body);
          return;
        }
        const refresh = async () => {
          snapshotValue(); dirty = true;
          navigator.vibrate?.(12);
          const q = $('#f-qty', body); if (q) q.textContent = c.qty || 1;
          $('#price', body).innerHTML = priceHTML(c);
          draw();
        };
        if (btn.dataset.d === '-1') {
          // on retire d'abord un exemplaire sans gradation ni note ; la dernière carte demande confirmation
          const list = S.cards.filter(sameFinish(c, f.key)).sort((a, b) => (!!a.grade + !!a.notes) - (!!b.grade + !!b.notes) || (b === c) - (a === c));
          const x = list.find(y => (y.qty || 1) > 1) || list[0];
          if (!x) return;
          if ((x.qty || 1) > 1) { x.qty--; await saveCard(x); return refresh(); }
          if (!confirm(t('confirmDelete').replace('{n}', `${x.name} (${finishName(x)})`))) return;
          S.cards = S.cards.filter(y => y !== x);
          await db.del(x.uid);
          clearVersionFlag(x.uid);
          await refresh();
          if (x === c) closeSheet();
          return;
        }
        if (f.key === finKey(c)) { c.qty = (c.qty || 1) + 1; await saveCard(c); return refresh(); }
        const x = setFinish({
          ...c, uid: newId(), qty: 1, history: [], photo: null, purchase: null, grade: '', notes: '', customValue: null,
          condition: 'NM', addedAt: Date.now(), finishes: c.game === 'pokemon' ? lightFinishes(d.finishes) : undefined,
        }, f, d.pricingRaw);
        const same = S.cards.find(y => sameFinish(x, f.key)(y) && y.condition === 'NM' && !y.grade);
        if (same) { same.qty = (same.qty || 1) + 1; await saveCard(same); } else { pushHistory(x); await saveCard(x); }
        toast(`${icon('check')} <b>${esc(c.name)}</b> ${esc(finishName(f))} ${t(c.list === 'wishlist' ? 'addedWish' : 'added')}`, 'ok');
        refresh();
      };
    }).catch(() => {});

    // Originale ou réédition : corriger une carte déjà enregistrée (quantité, état, prix d'achat et notes conservés)
    reprintChoices(c).then(r => {
      if (!r || !body.isConnected || !S.cards.includes(c)) return;
      const box = $('#reprint', body);
      box.innerHTML = reprintHTML(c, r);
      box.onclick = async e => {
        const b = e.target.closest('[data-rp]');
        if (!b) return;
        const d = r.others[+b.dataset.rp];
        swapVersion(c, d);
        c.versionConfirmed = true;
        clearVersionFlag(c.uid);
        versionsCache.delete(`${c.game}|${c.apiId}|${c.lang}`);
        await saveCard(c); snapshotValue(); dirty = true;
        toast(`${icon('check')} ${esc(c.set)} · ${money(unitValue(c))}`, 'ok');
        fill();
        body.scrollTo({ top: 0, behavior: 'smooth' });
      };
    }).catch(() => {});

    // Autres versions (avec alerte si une version plus rare et plus chère existe)
    otherVersions(c).then(vs => {
      if (!body.isConnected || !S.cards.includes(c) || !vs.length) return; // carte supprimée entre-temps : surtout ne pas la réenregistrer
      const box = $('#versions', body);
      $('#price', body).innerHTML = priceHTML(c); // le prix peut changer (produit Cardmarket partagé)
      saveCard(c);
      const swap = async i => {
          swapVersion(c, vs[i]);
          await saveCard(c); snapshotValue(); dirty = true;
          clearVersionFlag(c.uid);
          versionsCache.delete(`${c.game}|${c.apiId}|${c.lang}`);
          toast(`${icon('check')} ${t('versionChanged')} #${esc(c.number)} · ${money(unitValue(c))}`, 'ok');
          fill();
          body.scrollTo({ top: 0, behavior: 'smooth' });
      };
      const draw = () => {
        keepFinishes(box, versionsHTML(c, vs, { review: true }));
        $('[data-swapsel]', box)?.addEventListener('change', e => { if (e.target.value !== '') swap(+e.target.value); });
      };
      draw();
      box.onclick = async e => {
        // compteur d'une autre version : ajoute ou retire un exemplaire de cette version
        const ad = e.target.closest('[data-ad]'), v = e.target.closest('[data-alt]');
        if (ad && v) {
          const d = vs[+v.dataset.alt];
          if (ad.dataset.ad === '1') {
            await addVersionCopy(d, 1, { list: c.list || 'collection' });
            toast(`${icon('check')} <b>${esc(d.name)}</b> n° ${esc(d.number)} ${t(c.list === 'wishlist' ? 'addedWish' : 'added')}`, 'ok');
          } else {
            const list = S.cards.filter(x => x.game === c.game && x.apiId === d.apiId && (x.list || 'collection') === (c.list || 'collection'))
              .sort((a, b) => (!!a.grade + !!a.notes) - (!!b.grade + !!b.notes));
            const x = list.find(y => (y.qty || 1) > 1) || list[0];
            if (!x) return;
            if ((x.qty || 1) > 1) { x.qty--; await saveCard(x); } else {
              if (!confirm(t('confirmDelete').replace('{n}', `${x.name} n° ${x.number}`))) return;
              S.cards = S.cards.filter(y => y !== x);
              await db.del(x.uid);
              clearVersionFlag(x.uid);
            }
          }
          snapshotValue(); dirty = true;
          navigator.vibrate?.(12);
          return draw();
        }
        const s = e.target.closest('[data-swap]');
        if (s) {
          const i = +s.dataset.swap;
          swapVersion(c, vs[i]);
          await saveCard(c); snapshotValue(); dirty = true;
          clearVersionFlag(c.uid);
          versionsCache.delete(`${c.game}|${c.apiId}|${c.lang}`);
          toast(`${icon('check')} ${t('versionChanged')} #${esc(c.number)} · ${money(unitValue(c))}`, 'ok');
          fill();
          body.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        if (e.target.closest('[data-confirm]')) {
          c.versionOk = true; c.versionConfirmed = true; await saveCard(c); dirty = true;
          clearVersionFlag(c.uid);
          draw();
          toast(t('versionKept'), 'ok');
        }
      };
    }).catch(() => {});

    $('#c-refresh', body).onclick = async e => {
      const b = e.currentTarget; b.classList.add('loading');
      try {
        const d = await providers[c.game].getDetails(c.apiId, c.lang, { setCode: c.number, rarity: c.rarity, set: c.set });
        applyPricing(c, d); c.priceUpdated = Date.now();
        pushHistory(c); await saveCard(c); dirty = true;
        $('#price', body).innerHTML = priceHTML(c);
        toast(t('priceUpdated'), 'ok');
      } catch { toast(t('networkError'), 'warn'); }
      b.classList.remove('loading');
    };
    $('#c-share', body).onclick = async () => {
      const text = `${c.name} — ${c.set || ''} #${c.number || ''} · ${t('estValue')} ${money(unitValue(c))}`;
      if (navigator.share) navigator.share({ title: c.name, text, url: links[0].url }).catch(() => {});
      else { await navigator.clipboard?.writeText(`${text}\n${links[0].url}`); toast(t('copied'), 'ok'); }
    };
    $('#c-move', body).onclick = async () => {
      c.list = c.list === 'wishlist' ? 'collection' : 'wishlist';
      await saveCard(c); snapshotValue(); dirty = true;
      toast(t(c.list === 'wishlist' ? 'movedWish' : 'movedCol'), 'ok');
      closeSheet();
    };
    $('#c-del', body).onclick = async () => {
      if (!confirm(t('confirmDelete').replace('{n}', c.name))) return;
      S.cards = S.cards.filter(x => x.uid !== c.uid);
      await db.del(c.uid); snapshotValue(); dirty = true;
      clearVersionFlag(c.uid);
      toast(t('deleted'));
      closeSheet();
    };
  };
  fill();
}

// ---------------------------------------------------------------- VÉRIFICATION DE TOUTE LA COLLECTION
// Passe en revue chaque carte : existe-t-il, dans la même série, une version au même nom qui vaut bien plus ?
// Les cartes suspectes sont listées pour que tu confirmes ou remplaces la version.
async function auditVersions({ silent = false } = {}) {
  if (S.auditing) return;
  const cards = S.cards.filter(c => inCollection(c) && ['pokemon', 'mtg'].includes(c.game) && c.setId && (!c.versionOk || (c.game === 'pokemon' && c.cmShared === undefined)));
  S.auditing = true;
  const tt = silent ? null : toast(`${icon('refresh', 'spin')} ${t('auditRunning')}…`);
  tt?.keep();
  const flagged = [];
  let done = 0;
  const queue = [...cards];
  const worker = async () => {
    while (queue.length) {
      const c = queue.shift();
      try {
        const vs = await otherVersions(c);
        if (pricierVersion(c, vs) && !c.versionOk) flagged.push(c.uid);
        else c.versionOk = true; // aucune version plus chère : carte validée
        if (c.cmShared === undefined) c.cmShared = false;
        await db.put(c); // enregistre aussi l'indicateur « produit Cardmarket partagé »
      } catch { /* hors ligne : on réessaiera */ }
      done++;
      tt?.update(`${icon('refresh', 'spin')} ${t('auditRunning')} ${done}/${cards.length}`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  S.settings.versionFlags = [...new Set([...(S.settings.versionFlags || []).filter(uid => S.cards.some(c => c.uid === uid && !c.versionOk)), ...flagged])];
  S.settings.auditAt = Date.now();
  await saveSettings();
  S.auditing = false;
  tt?.close();
  if (!silent) toast(flagged.length ? `${icon('info')} ${flagged.length} ${t('auditFound')}` : `${icon('check')} ${t('auditClean')}`, flagged.length ? 'warn' : 'ok');
  if (S.route === 'collection' && !sheets.length && window.scrollY < 80) rerender();
  return flagged;
}

function clearVersionFlag(uid) {
  if (!S.settings.versionFlags?.includes(uid)) return;
  S.settings.versionFlags = S.settings.versionFlags.filter(x => x !== uid);
  saveSettings();
}

function flaggedCards() {
  return (S.settings.versionFlags || []).map(uid => S.cards.find(c => c.uid === uid)).filter(c => c && !c.versionOk);
}

// Liste des cartes à vérifier : version actuelle ↔ version plus chère, remplacement en un tap
async function openReview() {
  const body = openSheet(`<h2 class="sheet-title">${t('reviewTitle')}</h2><p class="muted small">${t('reviewHelp')}</p><div id="rv-list"><div class="loading-block small"><div class="spinner"></div></div></div>`, { cls: 'tall', onClose: () => rerender() });
  const list = $('#rv-list', body);
  const draw = async () => {
    const cards = flaggedCards();
    if (!cards.length) { list.innerHTML = `<div class="empty small"><p>${t('auditClean')} 🎉</p></div>`; return; }
    const rows = await Promise.all(cards.map(async c => ({ c, vs: await otherVersions(c).catch(() => []) })));
    list.innerHTML = rows.map(({ c, vs }) => {
      const best = pricierVersion(c, vs) || vs[0];
      if (!best) return '';
      return `<div class="rv-card" data-uid="${c.uid}">
        <div class="rv-pair">
          <button class="rv-side" data-open="${c.uid}">
            <div class="rv-img">${thumbImg(c.photo || c.thumb || c.image, c.name)}</div>
            <span class="rv-lbl">${t(c.photo ? 'myScan' : 'current')}</span>
          </button>
          <div class="rv-mid">
            <b>${esc(c.name)}</b><span class="muted small">${esc(c.set || '')}</span>
            <div class="rv-cmp"><span>#${esc(c.number)} · ${esc(c.rarity || '—')}</span><b>${money(nmValue(c))}</b></div>
            <div class="rv-arrow">↓</div>
            <div class="rv-cmp best"><span>#${esc(best.number)} · ${esc(best.rarity || '—')}</span><b>${money(best.value)}</b></div>
          </div>
          <div class="rv-side"><div class="rv-img">${thumbImg(best.thumb || best.image, best.name)}</div><span class="rv-lbl">${t('pricierVersion')}</span></div>
        </div>
        <div class="rv-actions">
          <button class="btn ghost" data-keep="${c.uid}">${icon('check')}${t('keepThisVersion')}</button>
          <button class="btn primary" data-swapto="${c.uid}">${t('replaceWith')} #${esc(best.number)}</button>
        </div>
      </div>`;
    }).join('');
    list.onclick = async e => {
      const open = e.target.closest('[data-open]');
      if (open) return openCard(open.dataset.open, { review: true });
      const keep = e.target.closest('[data-keep]'), sw = e.target.closest('[data-swapto]');
      const uid = (keep || sw)?.dataset.keep || (keep || sw)?.dataset.swapto;
      if (!uid) return;
      const c = S.cards.find(x => x.uid === uid);
      if (sw) {
        const vs = await otherVersions(c);
        const best = pricierVersion(c, vs) || vs[0];
        if (best) swapVersion(c, best);
        toast(`${icon('check')} ${esc(c.name)} → #${esc(c.number)} · ${money(unitValue(c))}`, 'ok');
      } else { c.versionOk = true; c.versionConfirmed = true; toast(t('versionKept'), 'ok'); }
      await saveCard(c);
      clearVersionFlag(uid);
      snapshotValue();
      $(`.rv-card[data-uid="${CSS.escape(uid)}"]`, list)?.remove();
      if (!$('.rv-card', list)) draw();
    };
  };
  draw();
}

// ---------------------------------------------------------------- STATS
function renderStats() {
  const col = mineHere();
  if (!col.length) {
    view.innerHTML = `<h1 class="page-title">${t('tab_stats')}</h1>${emptyHTML('collection')}`;
    $('#empty-search')?.addEventListener('click', () => openSearch({}));
    return;
  }
  const cur = S.settings.currency, k = cur === 'EUR' ? 'eur' : 'usd';
  const total = sum(col, c => lineValue(c));
  const count = sum(col, c => c.qty || 1);
  const bought = col.filter(c => c.purchase != null);
  const invested = sum(bought, c => c.purchase * (c.qty || 1));
  const boughtValue = sum(bought, c => lineValue(c));
  const pl = boughtValue - invested;
  const avg = total / count;

  // Tendance du marché sur ta collection (moyennes Cardmarket)
  const withAvg = col.filter(c => market(c).avg30 != null && (c.customValue == null || c.customValue === ''));
  const mk = key => sum(withAvg, c => lineValue(c, cur, key));
  const mpts = withAvg.length ? [['30 j', mk('avg30')], ['7 j', mk('avg7')], ['24 h', mk('avg1')], [t('now'), mk('eur')]] : [];
  const m30 = mpts.length ? (mpts[3][1] - mpts[0][1]) / (mpts[0][1] || 1) : null;

  // pas encore assez de relevés pour ce jeu : on montre l'historique de toutes les cartes, en le précisant
  const own = gameHistory().filter(p => p[k] != null), allHist = S.valueHistory.filter(p => p[k] != null);
  const mixed = own.length < 2 && allHist.length >= 2, vh = mixed ? allHist : own;

  const all = S.cards.filter(inCollection), totalAll = sum(all, c => lineValue(c));
  const byGame = Object.keys(GAMES).map(g => ({ label: GAMES[g].label, color: GAMES[g].color, value: sum(all.filter(c => c.game === g), c => lineValue(c)) })).filter(x => x.value > 0);
  const rarity = {};
  col.forEach(c => { const r = c.rarity || '—'; rarity[r] = (rarity[r] || 0) + lineValue(c); });
  const rarityItems = Object.entries(rarity).sort((a, b) => b[1] - a[1]).slice(0, 7).map(([label, value]) => ({ label: esc(label), value }));

  const top = [...col].sort((a, b) => (unitValue(b) || 0) - (unitValue(a) || 0)).slice(0, 10);
  const movers = col.map(c => ({ c, tr: trendOf(c) })).filter(x => x.tr != null && Math.abs(x.tr) > 0.005);
  const ups = [...movers].sort((a, b) => b.tr - a.tr).slice(0, 5).filter(x => x.tr > 0);
  const downs = [...movers].sort((a, b) => a.tr - b.tr).slice(0, 5).filter(x => x.tr < 0);

  // Progression des séries (Pokémon)
  const sets = {};
  col.filter(c => c.game === 'pokemon' && c.setTotal && !isPromoSet(c.setId)).forEach(c => {
    const s = sets[c.setId] || (sets[c.setId] = { name: c.set, total: fullTotal(c.setId) || c.setTotal, logo: c.setLogo, nums: new Set() });
    s.nums.add(String(c.number).replace(/^0+/, ''));
  });
  const setList = Object.values(sets).sort((a, b) => b.nums.size / b.total - a.nums.size / a.total).slice(0, 12);

  const moverRow = x => `<button class="mini-row" data-uid="${x.c.uid}">${thumbImg(x.c.thumb || x.c.image, x.c.name)}<span class="mini-name">${esc(x.c.name)}<em>${esc(x.c.set || '')}</em></span><b>${money(unitValue(x.c))}</b>${trendBadge(x.tr)}</button>`;

  view.innerHTML = `
    <h1 class="page-title">${t('tab_stats')}</h1>
    <section class="worth"><div><span>${t('myCollection')}</span><strong>${money(total)}</strong></div>
      ${m30 != null ? `<div class="worth-d ${m30 < 0 ? 'down' : 'up'}"><b>${pct(m30)}</b><span>${t('inDays').replace('{n}', 30)}</span></div>` : ''}</section>
    <div class="kpis">
      <div class="kpi"><span>${t('cardsOwned')}</span><b>${count}</b><em>${col.length} ${t('unique')}</em></div>
      <div class="kpi"><span>${t('avgValue')}</span><b>${money(avg)}</b><em>${t('perCard')}</em></div>
      <div class="kpi"><span>${t('invested')}</span><b>${money(invested)}</b><em>${bought.length} ${t('withPrice')}</em></div>
      <div class="kpi ${pl >= 0 ? 'up' : 'down'}"><span>${t('profit')}</span><b>${bought.length ? (pl >= 0 ? '+' : '') + money(pl) : '—'}</b><em>${invested ? pct(pl / invested) : t('addPurchase')}</em></div>
    </div>

    ${mpts.length ? `<section class="panel">
      <div class="panel-head"><h3>${t('marketAnalysis')}</h3><span class="muted small">Cardmarket · ${withAvg.length} ${t('cards')}</span></div>
      ${lineChart(mpts.map(p => ({ v: p[1] })), { labels: mpts.map(p => p[0]), color: m30 < 0 ? '#ef8372' : '#79c79a', fmt: x => money(x) })}
      <p class="muted small">${t('marketAnalysisHelp')}</p>
    </section>` : ''}

    <section class="panel">
      <div class="panel-head"><h3>${t('valueHistory')}</h3><span class="muted small">${mixed ? t('allGames') : `${vh.length} ${t('points')}`}</span></div>
      ${vh.length >= 2 ? lineChart(vh.slice(-60).map(p => ({ v: p[k] })), { labels: vh.slice(-60).map((p, i, a) => (i === 0 || i === a.length - 1 ? new Date(p.t).toLocaleDateString(locale(), { day: 'numeric', month: 'short' }) : '')), color: '#d9b56c', fmt: x => money(x) }) : `<p class="muted small">${t('historyHelp')}</p>`}
    </section>

    ${ups.length || downs.length ? `<section class="panel">
      <div class="panel-head"><h3>${t('movers')}</h3></div>
      ${ups.length ? `<div class="sub-head up">${icon('up')}${t('rising')}</div>${ups.map(moverRow).join('')}` : ''}
      ${downs.length ? `<div class="sub-head down">${icon('down')}${t('falling')}</div>${downs.map(moverRow).join('')}` : ''}
    </section>` : ''}

    <section class="panel">
      <div class="panel-head"><h3>${t('topCards')}</h3></div>
      <div class="top-list">${top.map((c, i) => `<button class="mini-row" data-uid="${c.uid}"><span class="rank">${i + 1}</span>${thumbImg(c.thumb || c.image, c.name)}<span class="mini-name">${esc(c.name)}<em>${esc(c.set || '')}</em></span><b>${money(unitValue(c))}</b></button>`).join('')}</div>
    </section>

    <div class="two-col">
      ${byGame.length > 1 ? `<section class="panel">
        <div class="panel-head"><h3>${t('byGame')}</h3></div>
        <div class="donut-wrap">${donut(byGame, { center: money(totalAll) })}
          <div class="legend">${byGame.map(g => `<div><i style="background:${g.color}"></i>${g.label}<b>${Math.round(g.value / totalAll * 100)} %</b></div>`).join('')}</div></div>
      </section>` : ''}
      <section class="panel">
        <div class="panel-head"><h3>${t('byRarity')}</h3></div>
        ${bars(rarityItems, { fmt: x => money(x) })}
      </section>
    </div>

    ${setList.length ? `<section class="panel">
      <div class="panel-head"><h3>${t('setProgress')}</h3></div>
      <div class="sets">${setList.map(s => {
        const p = Math.min(1, s.nums.size / s.total);
        return `<div class="set-row"><div class="set-name">${s.logo ? `<img src="${esc(s.logo)}" alt="" loading="lazy" onerror="this.remove()">` : ''}<span>${esc(s.name)}</span><b>${s.nums.size}/${s.total} · ${Math.max(1, Math.floor(p * 100))} %</b></div>
          <div class="progress"><div style="width:${p * 100}%"></div></div></div>`;
      }).join('')}</div>
    </section>` : ''}
    <p class="muted small center source-note">${t('sourcesNote')}</p>`;

  view.onclick = e => { const b = e.target.closest('[data-uid]'); if (b) openCard(b.dataset.uid); };
}

// ---------------------------------------------------------------- RÉGLAGES
let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; if (S.route === 'settings') renderSettings(); });

function seg(name, value, options) {
  return `<div class="seg small" data-setting="${name}">${options.map(([v, l]) => `<button data-v="${v}" class="${value === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
}
function toggle(name, value) {
  return `<label class="switch"><input type="checkbox" data-setting="${name}" ${value ? 'checked' : ''}><span></span></label>`;
}

function renderSettings() {
  const s = S.settings;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  view.innerHTML = `
    <h1 class="page-title">${t('tab_settings')}</h1>
    ${!standalone ? `<section class="panel install">
      <div class="install-ic">${icon('phone')}</div>
      <div><h3>${t('installTitle')}</h3><p class="muted small">${installPrompt ? t('installText') : t('installIos')}</p></div>
      ${installPrompt ? `<button class="btn primary" id="install">${t('install')}</button>` : ''}
    </section>` : ''}
    <section class="panel settings">
      <div class="set-item"><div><b>${t('appLanguage')}</b></div>${seg('uiLang', s.uiLang, [['fr', 'Français'], ['en', 'English']])}</div>
      <div class="set-item"><div><b>${t('cardLanguage')}</b><p class="muted small">${t('cardLanguageHelp')}</p></div>${seg('cardLang', s.cardLang, [['fr', 'FR'], ['en', 'EN']])}</div>
      <div class="set-item"><div><b>${t('currency')}</b><p class="muted small">1 USD = ${s.rate.toFixed(3)} EUR</p></div>${seg('currency', s.currency, [['EUR', '€ EUR'], ['USD', '$ USD']])}</div>

      <div class="set-item"><div><b>${t('condAdjust')}</b><p class="muted small">${t('condAdjustHelp')}</p></div>${toggle('condAdjust', s.condAdjust)}</div>
      <div class="set-item"><div><b>${t('autoRefresh')}</b><p class="muted small">${t('autoRefreshHelp')}</p></div>${toggle('autoRefresh', s.autoRefresh)}</div>
    </section>
    <section class="panel settings">
      <div class="panel-head"><h3>${t('data')}</h3><span class="muted small">${S.cards.length} ${t('entries')}</span></div>
      <button class="set-btn" id="refresh-all">${icon('refresh')}<span>${t('refreshAll')}<em>${lastUpdateText()}</em></span></button>
      <button class="set-btn" id="audit">${icon('search')}<span>${t('auditAll')}<em>${t('auditAllHelp')}</em></span></button>
      <button class="set-btn" id="share-col">${icon('share')}<span>${t('shareCollection')}<em>${t('shareCollectionHelp')}</em></span></button>
      <button class="set-btn" id="export">${icon('download')}<span>${t('exportJson')}<em>${t('exportJsonHelp')}</em></span></button>
      <label class="set-btn">${icon('upload')}<span>${t('importJson')}<em>${t('importJsonHelp')}</em></span><input type="file" id="import" accept=".json,application/json" hidden></label>
      <button class="set-btn" id="export-csv">${icon('file')}<span>${t('exportCsv')}<em>${t('exportCsvHelp')}</em></span></button>
      <button class="set-btn danger" id="wipe">${icon('trash')}<span>${t('wipe')}</span></button>
    </section>
    <section class="panel about">
      <h3>${t('about')}</h3>
      <p class="muted small">${t('aboutText')}</p>
      <p class="muted small">${t('sourcesNote')}</p>
    </section>`;

  $$('.seg[data-setting]').forEach(sg => $$('button', sg).forEach(b => b.onclick = async () => {
    S.settings[sg.dataset.setting] = b.dataset.v;
    await saveSettings();
    if (sg.dataset.setting === 'uiLang') { setLang(b.dataset.v); applyStaticI18n(); }
    renderSettings();
  }));
  $$('input[data-setting]').forEach(i => i.onchange = async () => { S.settings[i.dataset.setting] = i.checked; await saveSettings(); });
  $('#install')?.addEventListener('click', async () => { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; renderSettings(); });
  $('#refresh-all').onclick = () => refreshAll();
  $('#audit').onclick = async () => {
    // relance complète : on ré-examine aussi les cartes déjà validées automatiquement (pas celles confirmées à la main)
    S.cards.forEach(c => { if (c.versionOk && !c.versionConfirmed) c.versionOk = false; });
    const found = await auditVersions();
    if (found?.length) openReview();
  };
  $('#export').onclick = () => download(`holovault-${dateStamp()}.json`, JSON.stringify(exportData(), null, 1), 'application/json');
  $('#export-csv').onclick = () => download(`holovault-${dateStamp()}.csv`, toCSV(), 'text/csv');
  $('#share-col').onclick = shareCollection;
  $('#import').onchange = importFile;
  $('#wipe').onclick = async () => {
    if (!confirm(t('confirmWipe'))) return;
    await db.clear(); S.cards = []; S.valueHistory = []; await db.setMeta('valueHistory', []);
    toast(t('wiped')); renderSettings();
  };
}

const dateStamp = () => new Date().toISOString().slice(0, 10);
function exportData() {
  return { app: 'HoloVault', version: 1, exportedAt: new Date().toISOString(), currency: S.settings.currency, cards: S.cards, valueHistory: S.valueHistory };
}
function download(name, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(t('exported'), 'ok');
}
function toCSV() {
  const cur = S.settings.currency;
  const head = ['list', 'game', 'name', 'set', 'number', 'rarity', 'language', 'variant', 'condition', 'grade', 'quantity', `purchase_${cur}`, `unit_value_${cur}`, `total_value_${cur}`, 'cardmarket_eur', 'tcgplayer_usd', 'added', 'notes'];
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = S.cards.map(c => {
    const m = market(c), v = unitValue(c);
    return [c.list || 'collection', c.game, c.name, c.set, c.number, c.rarity, c.lang, c.game === 'mtg' ? c.variant : finishName(c), c.condition, c.grade, c.qty || 1, c.purchase, v?.toFixed(2), ((v || 0) * (c.qty || 1)).toFixed(2), m.eur, m.usd, new Date(c.addedAt).toISOString().slice(0, 10), c.notes].map(q).join(';');
  });
  return '﻿' + [head.join(';'), ...rows].join('\n');
}
async function shareCollection() {
  const data = JSON.stringify({ ...exportData(), cards: S.cards.map(({ photo, ...c }) => c) });
  const file = new File([data], `collection-${dateStamp()}.json`, { type: 'application/json' });
  const col = S.cards.filter(inCollection);
  const text = `${t('myCollection')} : ${sum(col, c => c.qty || 1)} ${t('cards')} · ${money(sum(col, c => lineValue(c)))}`;
  if (navigator.canShare?.({ files: [file] })) navigator.share({ files: [file], title: 'HoloVault', text }).catch(() => {});
  else download(file.name, data, 'application/json');
}
async function importFile(e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const cards = Array.isArray(data) ? data : data.cards;
    if (!Array.isArray(cards)) throw new Error('format');
    // on vérifie le fichier AVANT de toucher à la collection
    const valid = cards.filter(c => c && c.uid && c.game && c.name);
    if (!valid.length) throw new Error('vide');
    const merge = S.cards.length ? confirm(t('importMerge')) : true;
    if (merge) await db.putMany(valid); else await db.replaceAll(valid);
    S.cards = await db.all();
    if (Array.isArray(data.valueHistory) && !S.valueHistory.length) { S.valueHistory = data.valueHistory; await db.setMeta('valueHistory', S.valueHistory); }
    toast(`${valid.length} ${t('imported')}`, 'ok');
    renderSettings();
  } catch { toast(t('importError'), 'warn'); }
}

// ---------------------------------------------------------------- ACTUALISATION DES PRIX
let refreshing = false;
async function refreshAll(silent = false) {
  if (refreshing || !S.cards.length) return;
  if (!navigator.onLine) return silent ? null : toast(t('offline'), 'warn');
  refreshing = true;
  document.body.classList.add('refreshing');
  const tt = toast(`${icon('refresh', 'spin')} ${t('refreshing')}…`);
  tt.keep();
  try { const r = await fetchRate(); if (r) { S.settings.rate = r; setRate(r); } } catch { /* taux par défaut */ }
  const cache = new Map();
  let ok = 0, i = 0;
  for (const c of S.cards) {
    i++;
    const key = `${c.game}|${c.apiId}|${c.lang}|${c.number}|${c.game === 'yugioh' ? `${c.rarity}|${c.set}` : ''}`;
    try {
      if (!cache.has(key)) {
        cache.set(key, providers[c.game].getDetails(c.apiId, c.lang, { setCode: c.number, rarity: c.rarity, set: c.set }));
        await sleep(c.game === 'mtg' ? 110 : 40);
      }
      const d = await cache.get(key);
      if (d.official) { await switchToOfficial(c, d.official); pushHistory(c); ok++; continue; }
      applyPricing(c, d);
      if (c.game === 'yugioh' && c.lang === 'fr' && d.name) c.name = d.name; // nom français dès qu'il est traduit
      if (!c.image && d.image) { c.image = d.image; c.thumb = d.thumb; }
      c.priceUpdated = Date.now();
      pushHistory(c);
      ok++;
    } catch { /* on garde l'ancien prix */ }
    tt.update(`${icon('refresh', 'spin')} ${t('refreshing')} ${i}/${S.cards.length}`);
  }
  await db.putMany(S.cards);
  S.settings.lastRefresh = Date.now();
  await saveSettings();
  await snapshotValue();
  refreshing = false;
  document.body.classList.remove('refreshing');
  tt.close();
  toast(`${icon('check')} ${ok}/${S.cards.length} ${t('pricesUpdated')}`, 'ok');
  // pas de re-dessin brutal si l'utilisateur est en train de parcourir la page : on met juste à jour la valeur
  if (!sheets.length && S.route !== 'scan') {
    if (window.scrollY < 80 && S.route !== 'set') rerender();
    else if ($('#worth-num')) countUp($('#worth-num'), sum(mineHere(), c => lineValue(c)));
  }
}

// Carte ajoutée depuis le catalogue provisoire et désormais connue de la base officielle :
// on bascule sur la fiche officielle (quantité, état, version, prix d'achat, notes et photo sont conservés)
async function switchToOfficial(c, officialId) {
  const d = await providers.pokemon.getDetails(officialId, c.lang);
  Object.assign(c, {
    apiId: d.apiId, name: d.fallback ? c.name : d.name, number: d.number, set: d.set, setId: d.setId, setTotal: d.setTotal,
    setLogo: d.setLogo, rarity: d.rarity || c.rarity, artist: d.artist, image: d.image || c.image, thumb: d.thumb || c.thumb,
    variantsAvailable: d.variantsAvailable || c.variantsAvailable,
    priceUpdated: Date.now(), cmShared: undefined, versionOk: !!c.versionConfirmed,
  });
  if (d.pricingRaw) applyPricing(c, d);
}

// Complète les cartes enregistrées sans image (promos…) et bascule les fiches provisoires
async function repairCards() {
  if (!navigator.onLine) return;
  const noImg = c => !c.image || !c.thumb;
  const todo = S.cards.filter(c => c.game === 'pokemon'
    && (c.apiId?.startsWith('tcgp-') || (noImg(c) && Date.now() - (c.imgTry || 0) > 2 * 864e5)));
  let changed = false;
  for (const c of todo) {
    try {
      const d = await providers.pokemon.getDetails(c.apiId, c.lang);
      if (d.official) { await switchToOfficial(c, d.official); changed = true; }
      else if (noImg(c) && d.image) { c.image = d.image; c.thumb = d.thumb; changed = true; }
      else if (noImg(c)) c.imgTry = Date.now();
      else continue;
      if (S.cards.includes(c)) await db.put(c); // la carte a pu être supprimée entre-temps
    } catch { /* on réessaiera à la prochaine ouverture */ }
  }
  if (changed && !sheets.length && S.route !== 'scan' && window.scrollY < 80) rerender();
}

// ---------------------------------------------------------------- démarrage
async function init() {
  try {
    const s = await db.getMeta('settings');
    if (s) Object.assign(S.settings, s);
    S.cards = (await db.all()) || [];
    S.valueHistory = (await db.getMeta('valueHistory')) || [];
  } catch (e) { console.error(e); }
  if (!PLAYABLE.includes(S.settings.game)) S.settings.game = 'pokemon';
  if (!S.settings.space) S.settings.space = S.cards.some(c => c.game === S.settings.game) ? S.settings.game : S.cards[0]?.game || 'pokemon';
  if (PLAYABLE.includes(S.settings.space)) S.settings.game = S.settings.space;
  setRate(S.settings.rate);
  // Cartes Yu-Gi-Oh! enregistrées avec un code anglais parce que leur série n'était pas encore traduite :
  // remises en français une seule fois (la langue reste modifiable dans la fiche de chaque carte)
  if (!S.settings.ygoLangFix) {
    const cards = S.settings.cardLang === 'fr' ? S.cards.filter(c => c.game === 'yugioh' && ['en', 'fr', undefined, null, ''].includes(c.lang)) : [];
    cards.forEach(c => setYgoLang(c, 'fr'));
    await db.putMany(cards).then(() => { S.settings.ygoLangFix = 1; return saveSettings(); }).catch(() => {});
    // les noms français arrivent ensuite, avec le catalogue
    if (cards.length) loadCatalog('yugioh').then(async cat => {
      const ok = cards.filter(c => S.cards.includes(c) && c.lang === 'fr');
      ok.forEach(c => setYgoLang(c, 'fr', cat));
      await db.putMany(ok);
      if (!sheets.length && S.route !== 'scan' && window.scrollY < 80) rerender();
    }).catch(() => {});
  }
  // Correctif des prix (v2) : les valeurs ont changé, on refait la vérification des versions
  // (sauf pour les cartes que tu as confirmées toi-même)
  if ((S.settings.priceFix || 0) < 2) {
    S.cards.forEach(c => { if (c.versionOk && !c.versionConfirmed) c.versionOk = false; });
    await db.putMany(S.cards).catch(() => {});
    S.settings.auditAt = 0;
    S.settings.priceFix = 2;
    saveSettings();
  }
  // Versions (normale, holo, reverse…) : une actualisation rattache les cartes déjà enregistrées à leur vraie version
  if (!S.settings.finishFix) {
    if (S.cards.some(c => c.game === 'pokemon' && !c.finishes)) S.settings.lastRefresh = 0;
    S.settings.finishFix = 1;
    saveSettings();
  }
  setLang(S.settings.uiLang);
  applyStaticI18n();
  history.replaceState({ sheet: 0 }, '');
  go();
  document.body.classList.add('ready');

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // Nouvelle version installée : on recharge tout seul, sauf si une fiche, le scanner ou une mise à jour est en cours
    const hadVersion = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadVersion || reloaded || refreshing || S.auditing || sheets.length || S.route === 'scan') return;
      reloaded = true;
      location.reload();
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  }
  syncYgoPrices().catch(() => {});
  setTimeout(repairCards, 800);
  navigator.storage?.persist?.();
  if (S.settings.autoRefresh && S.cards.length && Date.now() - S.settings.lastRefresh > 20 * 3600e3) setTimeout(() => refreshAll(true), 1500);

  document.addEventListener('visibilitychange', () => {
    if (S.route !== 'scan') return;
    if (document.hidden) scanner.stopCamera();
    else if ($('#video')) scanner.startCamera($('#video')).catch(() => {});
  });
  $('#games').onclick = e => {
    const g = e.target.closest('[data-g]')?.dataset.g;
    if (!g) return;
    const changed = g !== space();
    setSpace(g);
    if (S.route === 'set') { if (changed) location.hash = '#/sets'; } else if (S.route === 'settings') location.hash = '#/collection'; else go();
  };
  $('#btn-search').onclick = () => openSearch({});
}
init();
