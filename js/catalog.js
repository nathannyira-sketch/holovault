// Catalogue de reconnaissance, téléchargé une fois puis gardé sur le téléphone.
// Fichiers générés par tools/build_index.py : noms FR/EN, codes d'impression et une petite
// empreinte visuelle par carte (la photo n'est jamais envoyée : tout se compare sur le téléphone).
import { fold, levSim } from './text.js';

const url = f => new URL(`../data/${f}`, import.meta.url).href;
const cache = {};
let metaPromise = null;

function loadMeta() {
  if (!metaPromise) {
    metaPromise = fetch(url('index-meta.json'), { cache: 'no-cache' })
      .then(r => { if (!r.ok) throw new Error('meta'); return r.json(); })
      .catch(e => { metaPromise = null; throw e; });
  }
  return metaPromise;
}

// Norme des deux parties (luminance, couleur) de chaque empreinte, pour des comparaisons rapides
function norms(sig, size, nLuma) {
  const n = sig.length / size, nl = new Float32Array(n), nc = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++) {
    if (sig[p] === 0) { p += size; continue; } // pas d'image : 0 n'est jamais utilisé dans une vraie empreinte
    let a = 0, b = 0;
    for (let k = 0; k < size; k++, p++) { const v = sig[p] - 128; if (k < nLuma) a += v * v; else b += v * v; }
    nl[i] = Math.sqrt(a) || 1; nc[i] = Math.sqrt(b) || 1;
  }
  return { nl, nc };
}

// Doit rester identique à SPEC dans tools/build_index.py
export const SPEC = {
  pokemon: { zone: [0.05, 0.04, 0.90, 0.92], luma: [10, 14], chroma: [5, 7] },
  yugioh: { zone: [0.125, 0.188, 0.75, 0.508], luma: [12, 12], chroma: [6, 6] },
};

// Rééditions Pokémon (tools/build_reprints.py) : groupes de cartes à la même illustration
let reprintPromise = null;
export function loadReprints() {
  if (!reprintPromise) {
    reprintPromise = (async () => {
      const v = (await loadMeta()).reprints;
      if (!v) return null;
      const r = await fetch(`${url('index-reprints.json')}?v=${v}`);
      if (!r.ok) throw new Error('reprints');
      const d = await r.json();
      const byId = new Map();
      for (const g of d.groups) for (const id of g) byId.set(id, g);
      return { byId, years: d.years };
    })().catch(e => { reprintPromise = null; throw e; });
  }
  return reprintPromise;
}

// Prix TCGplayer de chaque version Yu-Gi-Oh! (tools/build_ygo_prices.py), gardés jusqu'à la mise à jour suivante
let ygoPricePromise = null;
export function loadYgoPrices() {
  if (!ygoPricePromise) {
    ygoPricePromise = (async () => {
      const v = (await loadMeta()).ygoprices;
      if (!v) throw new Error('no prices');
      const r = await fetch(`${url('index-ygoprices.json')}?v=${v}`);
      if (!r.ok) throw new Error('prices');
      return r.json();
    })().catch(e => { ygoPricePromise = null; throw e; });
  }
  return ygoPricePromise;
}

export function hasCatalog(game) { return !!SPEC[game]; }

export function loadCatalog(game) {
  if (!SPEC[game]) return Promise.reject(new Error('no catalog'));
  if (!cache[game]) {
    cache[game] = (async () => {
      const v = (await loadMeta())[game];
      if (!v) throw new Error('no catalog');
      const get = async f => {
        const r = await fetch(`${url(f)}?v=${v}`);
        if (!r.ok) throw new Error(f);
        return r;
      };
      const [d, buf] = await Promise.all([
        get(`index-${game}.json`).then(r => r.json()),
        get(`index-${game}.bin`).then(r => r.arrayBuffer()),
      ]);
      const sig = new Uint8Array(buf), s = SPEC[game];
      const nLuma = s.luma[0] * s.luma[1];
      if (d.size !== nLuma + 2 * s.chroma[0] * s.chroma[1] || sig.length !== d.rows.length * d.size) throw new Error('catalog mismatch');
      return { ...d, game, sig, nLuma, ...norms(sig, d.size, nLuma), ...(game === 'yugioh' ? prepareYugioh(d) : preparePokemon(d)) };
    })().catch(e => { delete cache[game]; throw e; });
  }
  return cache[game];
}
export function warmCatalog(game) { loadCatalog(game).catch(() => {}); }

// ------------------------------------------------------------------ Pokémon
// ligne : [id, nom EN, nom FR (0 = identique, -1 = inexistant en FR), images, idTCGplayer?, série?, numéro?, mention?]
function preparePokemon(d) {
  const cards = d.rows.map((r, row) => {
    const extra = r.length > 5;
    const cut = r[0].lastIndexOf('-');
    return {
      row, id: r[0], en: r[1], fr: r[2] === 0 ? r[1] : r[2] === -1 ? null : r[2], img: r[3], tcgp: r[4],
      setId: extra ? r[5] : r[0].slice(0, cut), number: extra ? r[6] : r[0].slice(cut + 1), label: extra ? r[7] : '', extra,
    };
  });
  const names = new Map(); // nom plié → cartes
  for (const c of cards) for (const n of [c.en, c.fr]) {
    if (!n) continue;
    const k = fold(n);
    if (!names.has(k)) names.set(k, []);
    const l = names.get(k);
    if (l[l.length - 1] !== c) l.push(c);
  }
  return { cards, nameIndex: [...names.keys()].map(k => ({ k, first: k.split(/[\s\-‑]/)[0] })), names };
}

// ------------------------------------------------------------------ Yu-Gi-Oh!
// ligne : [id illustration, id carte (si illustration alternative)]
function prepareYugioh(d) {
  const ids = new Map(); // id (carte ou illustration) → id carte
  const cards = d.rows.map((r, row) => {
    const id = String(r[1] || r[0]);
    ids.set(String(r[0]), id);
    return { row, id, image: String(r[0]) };
  });
  const names = new Map();
  const info = d.names;
  for (const id of Object.keys(info)) for (const n of info[id]) {
    const k = foldYgo(n);
    if (!names.has(k)) names.set(k, []);
    if (!names.get(k).includes(id)) names.get(k).push(id);
  }
  return { cards, ids, info, names, nameIndex: [...names.keys()].map(k => ({ k })) };
}
const foldYgo = s => fold(s).replace(/[^a-z0-9]+/g, ' ').trim();

// Code imprimé sur une carte Yu-Gi-Oh! : préfixe + langue + numéro. La langue est ignorée :
// LDS2-FR015 (français) et LDS2-EN015 (anglais) désignent la même carte.
const CODE = /^([A-Z0-9]{2,5})-(?:(EN|FR|DE|IT|SP|ES|PT|AE|EU|JP|KR|[EFGISPA])(?=[A-Z]?\d))?([A-Z]{0,2}\d{1,4}[A-Z]?)$/;
export function parseYgoCode(text) {
  const m = String(text || '').trim().toUpperCase().replace(/\s+/g, '').match(CODE);
  return m ? { prefix: m[1], lang: m[2] || '', num: m[3] } : null;
}
export function sameYgoCode(a, b) {
  const x = parseYgoCode(a), y = parseYgoCode(b);
  return !!x && !!y && x.prefix === y.prefix && x.num === y.num;
}
// Identifiants des cartes qui portent ce code (quelle que soit la langue)
export function ygoByCode(cat, text) {
  const c = parseYgoCode(text);
  const v = c && cat.codes[c.prefix]?.[c.num];
  return v == null ? [] : (Array.isArray(v) ? v : [v]).map(String);
}

// Toutes les impressions connues d'une carte : [{ prefix, num }]
export function ygoPrints(cat, id) {
  if (!cat.prints) {
    cat.prints = new Map();
    for (const prefix of Object.keys(cat.codes)) for (const num of Object.keys(cat.codes[prefix])) {
      for (const x of [].concat(cat.codes[prefix][num])) {
        const k = String(x);
        if (!cat.prints.has(k)) cat.prints.set(k, []);
        cat.prints.get(k).push({ prefix, num });
      }
    }
  }
  return cat.prints.get(String(id)) || [];
}
// Lettres et chiffres souvent confondus, ramenés à un seul signe
const blur = s => String(s).toUpperCase().replace(/[OQD]/g, '0').replace(/[IL|!]/g, '1').replace(/S/g, '5').replace(/B/g, '8')
  .replace(/Z/g, '2').replace(/G/g, '6').replace(/[^A-Z0-9]/g, '');
// Carte déjà connue : quelle impression ressemble le plus au texte lu, même avec des fautes ?
export function closestYgoPrint(cat, id, text) {
  const tokens = new Set();
  const words = String(text || '').split(/\s+/).filter(Boolean);
  words.forEach((w, i) => { tokens.add(blur(w)); if (words[i + 1]) tokens.add(blur(w + words[i + 1])); });
  const scored = ygoPrints(cat, id).map(({ prefix, num }) => {
    let best = { s: 0 };
    for (const l of ['FR', 'EN', 'F', 'E', '']) {
      const ref = blur(prefix + l + num), n = blur(num);
      for (const t of tokens) {
        if (t.length < 5 || Math.abs(t.length - ref.length) > 2) continue;
        // le numéro final compte double : c'est lui qui change dans une même série
        const s = levSim(t, ref) * 0.7 + levSim(t.slice(-n.length), n) * 0.3;
        if (s > best.s) best = { s, code: `${prefix}-${l}${num}` };
      }
    }
    return best;
  }).sort((a, b) => b.s - a.s);
  const [a, b] = scored;
  return a && a.s >= 0.72 && (!b || a.s - b.s >= 0.08) ? a.code : null;
}

// ------------------------------------------------------------------ recherche de noms tolérante
// Renvoie [{ key, sim }] : les noms du catalogue les plus proches du texte lu
export function closestNames(cat, text, { min = 0.6, max = 8 } = {}) {
  const ygo = cat.game === 'yugioh';
  const q = ygo ? foldYgo(text) : fold(text);
  if (q.length < 3) return [];
  const out = [];
  for (const e of cat.nameIndex) {
    const tol = Math.max(3, q.length * 0.45);
    let s = Math.abs(e.k.length - q.length) <= tol ? levSim(q, e.k) : 0;
    // Pokémon : « Dracaufeu » doit trouver « Dracaufeu-ex » et « Dracaufeu VMAX »
    if (!ygo && e.first !== e.k && Math.abs(e.first.length - q.length) <= 3) s = Math.max(s, levSim(q, e.first) * 0.97);
    if (s >= min) out.push({ key: e.k, sim: s });
  }
  return out.sort((a, b) => b.sim - a.sim).slice(0, max);
}

// Recherche manuelle Yu-Gi-Oh! : nom FR ou EN, même incomplet ou mal orthographié
export function searchYgoNames(cat, text, limit = 60) {
  const q = foldYgo(text);
  if (q.length < 2) return [];
  const found = new Map();
  for (const e of cat.nameIndex) {
    const i = e.k.indexOf(q);
    if (i < 0) continue;
    const s = e.k === q ? 3 : i === 0 ? 2 : 1 + q.length / e.k.length;
    for (const id of cat.names.get(e.k)) found.set(id, Math.max(found.get(id) || 0, s));
  }
  if (found.size < 5) for (const m of closestNames(cat, text, { min: 0.65, max: 20 })) {
    for (const id of cat.names.get(m.key)) if (!found.has(id)) found.set(id, m.sim);
  }
  return [...found].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
}
export const ygoName = (cat, id, lang) => { const n = cat.info[id]; return n ? (lang === 'fr' && n[1]) || n[0] : null; };
