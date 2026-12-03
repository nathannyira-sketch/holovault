// Sources de données et de prix :
//  - Pokémon : TCGdex (noms FR/EN, prix Cardmarket € et TCGplayer $)
//  - Magic   : Scryfall (prix Cardmarket € et TCGplayer $)
//  - Yu-Gi-Oh: YGOPRODeck (prix Cardmarket € et TCGplayer $)
import { db } from './db.js';
import { loadCatalog, loadYgoPrices, loadReprints, parseYgoCode, sameYgoCode, ygoByCode, searchYgoNames, ygoName } from './catalog.js';

const TCGDEX = 'https://api.tcgdex.net/v2';
const SCRY = 'https://api.scryfall.com';
const YGO = 'https://db.ygoprodeck.com/api/v7';

export const GAMES = {
  pokemon: { label: 'Pokémon', short: 'PKM', color: '#e6c15c' },
  mtg: { label: 'Magic', short: 'MTG', color: '#8fb4c9' },
  yugioh: { label: 'Yu-Gi-Oh!', short: 'YGO', color: '#ef8372' },
};

// Jeux proposés (scanner, recherche, réglages). Magic n'est plus proposé, mais les cartes
// Magic déjà enregistrées restent visibles avec leur prix : aucune carte n'est supprimée.
export const PLAYABLE = ['pokemon', 'yugioh'];

async function getJSON(url) {
  const r = await fetch(url, { headers: { Accept: 'application/json' } });
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

const num = v => (v === null || v === undefined || v === '' || isNaN(+v) || +v === 0 ? null : +v);
export const normNum = s => {
  const ygo = parseYgoCode(s); // LDS2-FR015 et LDS2-EN015 : même emplacement dans le classeur
  return ygo ? `${ygo.prefix}-${ygo.num}` : String(s ?? '').trim().toUpperCase().replace(/^0+(?=\w)/, '');
};
// Code tel qu'imprimé dans la langue de la carte
// (RA01-EN022 → RA01-FR022, LART-ENSE1 → LART-FRSE1 ; les codes sans langue comme LOB-027 ne changent pas)
const YGO_TAGS = { fr: 'FR', en: 'EN', de: 'DE', it: 'IT', es: 'SP' };
export const ygoCodeFor = (code, lang) => (YGO_TAGS[lang]
  ? String(code || '').replace(/-(?:(?:EN|FR|DE|IT)(?=[A-Z]{0,2}\d)|SP(?=[A-Z]?\d{3}))/, `-${YGO_TAGS[lang]}`) : code);

// --- similarité de texte (pour classer les résultats d'OCR) ---
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
// Levenshtein normalisé sur des chaînes déjà « pliées » (rapide, sans allocation de matrice)
function levSim(a, b) {
  const m = a.length, n = b.length;
  if (!m || !n) return 0;
  if (a === b) return 1;
  let prev = new Array(n + 1), cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return 1 - prev[n] / Math.max(m, n);
}
function similarity(a, b) {
  a = fold(a); b = fold(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return 1 - d[m][n] / Math.max(m, n);
}

function rank(list, { query, number, total }) {
  const n = number ? normNum(number) : null;
  const queries = (Array.isArray(query) ? query : [query]).filter(Boolean);
  // le 1er nom (saisi ou corrigé) compte pleinement, les autres mots lus comptent moins
  const sim = name => Math.max(0, ...queries.map((q, qi) => (qi ? 0.6 : 1) * Math.max(
    similarity(q, name),
    similarity(q, String(name || '').split(/[\s-]/)[0]) * 0.9, // « Dracaufeu » ≈ « Dracaufeu VMAX »
  )));
  list.forEach((r, i) => {
    r.numMatch = !!n && normNum(r.number) === n;
    const s = Math.max(sim(r.name), sim(r.altName));
    // le nom prime : un numéro mal lu ne doit pas faire gagner une autre carte
    r.score = s * 6
      + (r.numMatch ? 4 : 0)
      + (r.numMatch && s > 0.75 ? 4 : 0)
      + (total && r.setTotal && +r.setTotal === +total ? 3 : 0)
      + (r.thumb ? 0.5 : 0)
      - i * 0.0001;
  });
  return list.sort((a, b) => b.score - a.score);
}

// =============== POKÉMON (TCGdex) ===============
const setCache = {};
function pokemonSets(lang) {
  if (!setCache[lang]) {
    setCache[lang] = getJSON(`${TCGDEX}/${lang}/sets`)
      .then(l => Object.fromEntries((l || []).map(s => [s.id, s])))
      .catch(() => { delete setCache[lang]; return {}; });
  }
  return setCache[lang];
}

const tcgdexImg = (base, q) => (base ? `${base}/${q}.webp` : null);

// Séries de cartes promotionnelles (numérotation libre, pas de total officiel fiable)
const PROMO_SETS = new Set(['mep', 'svp', 'swshp', 'smp', 'xyp', 'bwp', 'hgssp', 'dpp', 'np', 'basep', 'wp', 'miscp']);
export const isPromoSet = id => PROMO_SETS.has(id);
const officialTotal = (id, count) => (isPromoSet(id) ? null : count?.official || count?.total || null);

// « MEP 117 », « MEP FR 117 », « SVP044 », « SWSH123 », « SM129 »… → série promo + numéro
export function parsePromo(text) {
  const s = String(text || '').toUpperCase();
  let m = s.match(/(?:^|[^A-Z])(MEP|SVP)[\s.\-]*(?:FR|EN)?[\s.\-]*(\d{1,3})(?!\d)/);
  if (m) return { setId: m[1].toLowerCase(), number: m[2].padStart(3, '0') };
  m = s.match(/(?:^|[^A-Z0-9])(SWSH|SM|XY|BW)(\d{2,3})(?![\d/])/);
  if (m) return { setId: `${m[1].toLowerCase()}p`, number: m[1] + m[2] };
  return null;
}

// ---------- catalogue complémentaire (data/extras.json, généré par tools/build-extras.ps1) ----------
// Cartes absentes de TCGdex (promos récentes, versions tamponnées…) et images manquantes.
const EMPTY_EXTRAS = { sets: [], cards: [], images: {} };
let extrasPromise = null;
function loadExtras() {
  if (!extrasPromise) {
    extrasPromise = getJSON(new URL('../data/extras.json', import.meta.url).href)
      .then(d => d || EMPTY_EXTRAS)
      .catch(() => { extrasPromise = null; return EMPTY_EXTRAS; });
  }
  return extrasPromise;
}
// Rééditions : même illustration parue dans plusieurs séries (promos, collections classiques…).
// Renvoie { original, ids, years } — ids : les autres cartes du groupe — ou null si la carte n'a jamais été rééditée.
export async function reprintsOf(apiId) {
  const r = await loadReprints().catch(() => null);
  let group = r?.byId.get(apiId);
  if (!group) {
    // liste pas encore disponible : collections classiques seulement
    const cl = (await loadExtras()).classic || {};
    const orig = cl[apiId]?.original || (Object.values(cl).some(v => v.original === apiId) ? apiId : null);
    if (orig) group = [orig, ...Object.keys(cl).filter(id => cl[id].original === orig)];
  }
  if (!group || group.length < 2) return null;
  return { original: group[0], ids: group.filter(id => id !== apiId), years: r?.years || {} };
}
// Séries vendues ensemble : la série principale et sa collection classique
export const SET_FAMILY = { '30th': '30th-c', '30th-c': '30th', cel25: 'cel25cc', cel25cc: 'cel25' };

const tcgpImg = (id, big) => (id ? `https://tcgplayer-cdn.tcgplayer.com/product/${id}_${big ? 'in_1000x1000' : '200w'}.jpg` : null);
const isExtra = id => String(id).startsWith('tcgp-');
const STAMPED = /staff|pokemon center|stamp|prerelease|exclusive/i;
const setOfId = id => id.slice(0, id.lastIndexOf('-'));
const thumbOf = (c, extras) => tcgdexImg(c.image, 'low') || tcgpImg(extras.images[c.id]);

const extraSet = (extras, id) => extras.sets.find(s => s.id === id);
function extraToResult(x, lang, setName, setTotal) {
  return {
    game: 'pokemon', apiId: x.id, lang, name: (lang === 'fr' && x.fr) || x.en, altName: x.en,
    number: x.number, set: setName || x.set, setId: x.set, setTotal: setTotal || null,
    rarity: [x.rarity, x.label].filter(Boolean).join(' · '), stamped: STAMPED.test(x.label || ''),
    thumb: tcgpImg(x.id.slice(5)),
  };
}

// Génération de chaque série, lue dans l'API (l'ancienne méthode se basait sur l'adresse du logo :
// une série sans logo, comme Règne Delta ou les promos MEP, tombait dans « Autre » en bas du menu)
let serieIndexPromise = null;
function serieIndex() {
  if (!serieIndexPromise) {
    serieIndexPromise = (async () => {
      const stored = await db.getMeta('serieIndex').catch(() => null);
      if (stored && Date.now() - stored.t < 864e5) return stored;
      try {
        const series = await getJSON(`${TCGDEX}/en/series`);
        const full = await Promise.all(series.map(s => getJSON(`${TCGDEX}/en/series/${encodeURIComponent(s.id)}`)));
        const out = { t: Date.now(), sets: {}, names: {} };
        // l'ordre de /series n'est pas toujours chronologique : on trie par date de sortie quand elle existe
        full.filter(Boolean).map((s, i) => ({ s, i })).sort((a, b) => (a.s.releaseDate || '').localeCompare(b.s.releaseDate || '') || a.i - b.i)
          .forEach(({ s }, k) => {
            out.names[s.id] = s.name;
            (s.sets || []).forEach((x, j) => { out.sets[x.id] = { serie: s.id, order: k * 1000 + j }; });
          });
        db.setMeta('serieIndex', out).catch(() => {});
        return out;
      } catch {
        serieIndexPromise = null;
        return stored || { sets: {}, names: {} };
      }
    })();
  }
  return serieIndexPromise;
}
const pocketSets = async () => new Set(Object.entries((await serieIndex()).sets).filter(([, v]) => v.serie === 'tcgp').map(([id]) => id));

// Contenu complet d'une série : langue choisie + cartes connues seulement en anglais + catalogue complémentaire
//  - cards  : cartes de la série (classeur)
//  - others : cartes trouvables à la recherche mais hors classeur (anglais seulement, versions tamponnées)
const setCardsCache = {};
function pokemonSetCards(lang, setId) {
  const k = `${lang}|${setId}`;
  if (!setCardsCache[k]) {
    setCardsCache[k] = (async () => {
      const get = l => getJSON(`${TCGDEX}/${l}/sets/${encodeURIComponent(setId)}`);
      const [loc, en, extras] = await Promise.all([get(lang), lang === 'en' ? null : get('en').catch(() => null), loadExtras()]);
      const base = loc || en;
      const xSet = extraSet(extras, setId);
      // catalogue complémentaire injoignable : on ne garde pas ce résultat incomplet en mémoire
      if (extras === EMPTY_EXTRAS) delete setCardsCache[k];
      if (!base && !xSet) return null;
      const name = base?.name || xSet.name;
      const total = base ? officialTotal(setId, base.cardCount) : xSet.total;
      const enImg = Object.fromEntries((en?.cards || []).map(c => [c.id, c.image]));
      const norm = (c, l) => ({
        game: 'pokemon', apiId: c.id, lang: l, name: c.name, number: c.localId, set: name, setId,
        setTotal: total, thumb: thumbOf({ id: c.id, image: c.image || enImg[c.id] }, extras),
      });
      const cards = (base?.cards || []).map(c => norm(c, loc ? lang : 'en'));
      const ids = new Set(cards.map(c => c.apiId));
      const others = (en?.cards || []).filter(c => !ids.has(c.id)).map(c => norm(c, 'en'));
      const nums = new Set([...cards, ...others].map(c => normNum(c.number)));
      extras.cards.filter(x => x.set === setId).map(x => extraToResult(x, lang, name, total))
        .sort((a, b) => a.stamped - b.stamped) // la version normale d'abord
        .forEach(r => {
          const n = normNum(r.number);
          if (nums.has(n)) { if (r.stamped) others.push(r); } else { nums.add(n); cards.push(r); }
        });
      return { id: setId, name, cards, others };
    })().catch(e => { delete setCardsCache[k]; throw e; });
  }
  return setCardsCache[k];
}

// Correspondance souple d'un nom avec une saisie / un mot lu
const looseMatch = (names, cardName) => names.some(nm => {
  const a = fold(nm), b = fold(cardName);
  return b.includes(a) || levSim(a, b.split(/[\s-]/)[0]) >= 0.6 || levSim(a, b) >= 0.6;
});

// ---------- versions d'une carte : normale, holo, reverse, 1re édition, motifs (Poké Ball…), tampons ----------
const TP_FINISH = {
  normal: 'normal', unlimited: 'normal', holofoil: 'holo', 'unlimited-holofoil': 'holo', unlimitedHolofoil: 'holo',
  'reverse-holofoil': 'reverse', reverseHolofoil: 'reverse',
  '1st-edition': 'first', '1st-edition-holofoil': 'first', '1stEdition': 'first', '1stEditionHolofoil': 'first', '1stEditionNormal': 'first',
};
const FINISH_ORDER = ['normal', 'holo', 'reverse', 'first'];
const tpFinishes = tp => new Set(Object.keys(tp || {}).filter(k => tp[k] && typeof tp[k] === 'object').map(k => TP_FINISH[k]).filter(Boolean));
const isFirstEd = s => /1re [ée]dition$|^1st[- ]edition$/i.test(s);

// Renvoie [{ key, type, label?, group: 'base' | 'pattern' | 'special', pricing? }]
//  - key : 'normal' | 'holo' | 'reverse' | 'first' | 'x:<identifiant>' (motif ou tampon)
//  - pricing : prix propres à cette version (sinon ceux de la carte)
// La liste simple « variants » est fausse pour les séries récentes (tout est « normal ») :
// les prix TCGplayer, qui existent version par version, font foi quand ils sont disponibles.
export function finishesOf(c) {
  const main = c.pricing || {}, flags = c.variants || {};
  const tp = tpFinishes(main.tcgplayer);
  const details = (c.variants_detailed || []).filter(v => !/jumbo/i.test(v.size || ''));
  // fiche pas encore remplie : une seule ligne « normal » sans aucun identifiant de produit
  const real = details.filter(v => v.thirdParty && Object.keys(v.thirdParty).length);
  const typeOf = v => ({ normal: 'normal', holo: 'holo', reverse: 'reverse' })[String(v.type).toLowerCase()];
  const base = new Set(tp);
  real.forEach(v => {
    const stamps = v.stamp || [];
    if (!v.foil && !stamps.length && !v.subtype && typeOf(v)) base.add(typeOf(v));
    if (!v.foil && stamps.length && stamps.every(isFirstEd)) base.add('first');
  });
  if (![...base].some(k => k !== 'first')) {
    if (flags.normal) base.add('normal');
    if (flags.holo) base.add('holo');
    if (flags.reverse) base.add('reverse');
    if (!base.size) base.add('normal');
  }
  if (flags.firstEdition && !real.length) base.add('first');

  const mainCm = main.cardmarket?.idProduct;
  const own = v => {
    const p = v.pricing || {}, cm = v.thirdParty?.cardmarket;
    // même produit que la carte principale : ce n'est pas le prix de cette version
    if (!cm || cm === mainCm || !(p.cardmarket || p.tcgplayer)) return null;
    // produit Cardmarket commun à plusieurs versions (1re édition et « sans ombre ») : prix d'aucune des deux
    const shared = real.filter(x => x.thirdParty.cardmarket === cm).length > 1;
    return { ...p, ...(shared ? { cardmarket: null } : {}), own: true };
  };
  const out = FINISH_ORDER.filter(k => base.has(k)).map(key => {
    const f = { key, type: key, group: 'base' };
    if (key === 'first' && !tp.has('first')) {
      const v = real.find(x => (x.stamp || []).length && x.stamp.every(isFirstEd));
      f.pricing = (v && own(v)) || { own: true };
    }
    return f;
  });
  details.forEach(v => {
    const stamps = (v.stamp || []).filter(s => !isFirstEd(s));
    const sub = /illimit|unlimited/i.test(v.subtype || '') ? '' : v.subtype;
    if (!v.variantId || !(v.foil || stamps.length || sub)) return;
    const type = typeOf(v) || 'holo';
    const nice = s => (/^[a-z0-9-]+$/.test(s) ? s.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ') : s);
    const first = (v.stamp || []).some(isFirstEd) ? ['1re éd.'] : [];
    const pattern = type === 'reverse' && v.foil && !stamps.length;
    out.push({
      key: `x:${v.variantId}`, type, group: pattern ? 'pattern' : 'special',
      label: [...(v.foil ? [nice(v.foil)] : []), ...stamps.map(nice), ...(sub ? [nice(sub)] : []), ...first].join(' · '),
      pricing: own(v) || { own: true },
    });
  });
  return out;
}

// Versions d'une carte seulement (pour le classeur « versions séparées ») : une seule requête légère
export async function cardFinishes(apiId, lang) {
  if (isExtra(apiId)) return (await pokemon.getDetails(apiId, lang)).finishes;
  const get = l => getJSON(`${TCGDEX}/${l}/cards/${encodeURIComponent(apiId)}`);
  const c = (await get(lang)) || (lang !== 'en' && await get('en'));
  return c ? finishesOf(c) : null;
}

const pokemon = {
  async search(query, { lang = 'fr', number, total, candidates = [], setId } = {}) {
    query = (query || '').trim();
    // « MEP 117 » tapé dans le numéro (ou dans le nom) : série promo + numéro
    let promo = parsePromo(number);
    if (!promo && !number) {
      promo = parsePromo(query);
      if (promo) query = '';
    }
    if (promo) { number = promo.number; total = null; }

    if (setId) {
      // Série choisie : on parcourt ses cartes (marche même sans nom, ou avec juste le numéro)
      const s = await pokemonSetCards(lang, setId);
      if (!s) return [];
      const all = [...s.cards, ...s.others];
      const names = [query, ...candidates].map(x => (x || '').trim()).filter(x => x.length >= 2);
      const n = number ? normNum(number) : null;
      const list = (names.length || n
        ? all.filter(r => (names.length && (looseMatch(names, r.name) || (r.altName && looseMatch(names, r.altName)))) || (n && normNum(r.number) === n))
        : all).map(r => ({ ...r }));
      if (!names.length && !n) return list.sort(byNumber);
      return rank(list, { query: names, number, total }).slice(0, 300);
    }
    const [sets, extras, pocket] = await Promise.all([pokemonSets(lang), loadExtras(), pocketSets()]);
    const fetchQ = (q, l = lang) => getJSON(`${TCGDEX}/${l}/cards?${q}&pagination:itemsPerPage=500`).catch(() => null);
    const fetchName = q => fetchQ(`name=${encodeURIComponent(q)}`);
    const setTotalOf = c => sets[setOfId(c.id)]?.cardCount?.official;
    // Noms à essayer : la saisie + les autres mots candidats lus sur la carte
    const names = [...new Set([query, ...candidates.slice(0, 5)].filter(w => w && w.length >= 3))];
    // 1) chaque nom + ce nom sans sa 1re lettre (gère « Evoli » / « Évoli » et une 1re lettre mal lue)
    // 2) numéro exact dans une série de la bonne taille (fonctionne même si le nom est illisible)
    const byNum = async () => {
      if (!number || promo || (!total && names.length)) return [];
      const variants = [...new Set([number, normNum(number), String(normNum(number)).padStart(3, '0')])];
      const res = (await Promise.all(variants.map(v => fetchQ(`localId=${encodeURIComponent(v)}`)))).flat().filter(Boolean);
      if (!total) return res.filter(c => normNum(c.localId) === normNum(number)); // numéro seul, sans nom
      const exact = res.filter(c => +setTotalOf(c) === +total);
      // un chiffre du total mal lu (164 au lieu de 165) : on tolère ±1 s'il n'y a rien d'exact
      return exact.length ? exact : res.filter(c => Math.abs(+setTotalOf(c) - +total) === 1);
    };
    // 3) série promo reconnue sur la carte (ex. MEP 117)
    const byPromo = async () => {
      if (!promo) return [];
      const s = await pokemonSetCards(lang, promo.setId).catch(() => null);
      return [...(s?.cards || []), ...(s?.others || [])].filter(r => normNum(r.number) === normNum(number)).map(r => ({ ...r }));
    };
    const nameReqs = names.flatMap(nm => {
      const first = nm.split(' ')[0];
      return [fetchName(nm), first.length >= 4 ? fetchName(first.slice(1)) : null];
    });
    const [n, promoHits, ...byName] = await Promise.all([byNum(), byPromo(), ...nameReqs]);
    const nameHits = byName.flatMap(r => r || []);
    let list = [...(n || []), ...nameHits];

    // Cartes du catalogue complémentaire (sauf celles que TCGdex connaît désormais)
    const fromExtras = extras.cards
      .map(x => extraToResult(x, lang, sets[x.set]?.name || extraSet(extras, x.set)?.name,
        officialTotal(x.set, sets[x.set]?.cardCount) || extraSet(extras, x.set)?.total))
      .filter(r => (number && total && normNum(r.number) === normNum(number) && +r.setTotal === +total) || (names.length
        ? names.some(nm => [r.name, r.altName].some(v => fold(v).includes(fold(nm)) || levSim(fold(nm), fold(v)) >= 0.75))
        : number && !promo && normNum(r.number) === normNum(number)));

    // 4) repli : chaque mot (du plus long au plus court) et ses fragments
    if (names.length && !nameHits.length && !fromExtras.length && !promoHits.length) {
      const words = [...new Set(names.flatMap(nm => nm.split(' ')).filter(w => w.length >= 4).sort((x, y) => y.length - x.length))];
      for (const w of words) {
        let r = null;
        for (const frag of [w, w.slice(1), w.slice(0, -1), w.slice(1, -1)]) {
          if (frag.length < 3) continue;
          r = await fetchName(frag);
          if (r?.length) break;
        }
        if (r?.length) { list.push(...r); break; }
      }
    }
    const seen = new Set();
    list = list.filter(c => !seen.has(c.id) && seen.add(c.id) && !pocket.has(setOfId(c.id)));
    const out = list.map(c => {
      const sid = setOfId(c.id), s = sets[sid];
      return {
        game: 'pokemon', apiId: c.id, lang, name: c.name, number: c.localId,
        set: s?.name || sid, setId: sid, setTotal: officialTotal(sid, s?.cardCount),
        thumb: thumbOf(c, extras) || (s?.logo ? `${s.logo}.webp` : null),
      };
    });
    const have = new Set(out.map(r => `${r.setId}|${normNum(r.number)}`));
    const ids = new Set(out.map(r => r.apiId));
    [...promoHits, ...fromExtras].forEach(r => {
      if (ids.has(r.apiId) || (isExtra(r.apiId) && !r.stamped && have.has(`${r.setId}|${normNum(r.number)}`))) return;
      ids.add(r.apiId);
      out.push(r);
    });
    const ranked = rank(out, { query: names, number, total });
    if (promo) {
      ranked.forEach(r => { if (r.setId === promo.setId && r.numMatch) r.score += 6; });
      ranked.sort((x, y) => y.score - x.score);
    }
    return ranked.slice(0, 80);
  },

  async getDetails(apiId, lang = 'fr') {
    const extras = await loadExtras();
    if (isExtra(apiId)) {
      const x = extras.cards.find(c => c.id === apiId);
      if (!x) throw new Error('not found');
      const sets = await pokemonSets(lang === 'fr' ? 'fr' : 'en');
      const r = extraToResult(x, lang, sets[x.set]?.name || extraSet(extras, x.set)?.name,
        officialTotal(x.set, sets[x.set]?.cardCount) || extraSet(extras, x.set)?.total);
      const p = x.prices || {};
      return {
        ...r, official: x.official || null, setLogo: null, artist: null, image: tcgpImg(apiId.slice(5), true),
        variantsAvailable: { normal: !!p.normal, holo: !!p.holofoil, reverse: !!p.reverseHolofoil, firstEdition: false },
        finishes: finishesOf({ pricing: { tcgplayer: p } }),
        pricingRaw: x.prices ? { tcgplayer: { unit: 'USD', updated: extras.updated, ...p } } : null,
      };
    }
    const get = l => getJSON(`${TCGDEX}/${l}/cards/${encodeURIComponent(apiId)}`);
    // Carte absente dans cette langue (promo connue seulement en anglais, carte japonaise…) : fiche anglaise
    let c = await get(lang);
    const fallback = !c && lang !== 'en';
    if (fallback) c = await get('en');
    if (!c) throw new Error('not found');
    let image = c.image;
    if (!image && lang !== 'en') image = (await get('en').catch(() => null))?.image;
    const sid = c.set?.id, alt = extras.images[c.id];
    return {
      game: 'pokemon', apiId: c.id, lang, fallback, name: c.name, number: c.localId,
      set: c.set?.name, setId: sid, setTotal: officialTotal(sid, c.set?.cardCount),
      setLogo: c.set?.logo ? `${c.set.logo}.webp` : null,
      rarity: c.rarity, artist: c.illustrator,
      image: tcgdexImg(image, 'high') || tcgpImg(alt, true), thumb: tcgdexImg(image, 'low') || tcgpImg(alt),
      variantsAvailable: c.variants || null, finishes: finishesOf(c),
      pricingRaw: c.pricing || null, printed: extras.classic?.[c.id]?.printed || null,
    };
  },

  market(raw, variant) {
    const cm = raw?.cardmarket, tp = raw?.tcgplayer, own = !!raw?.own;
    const has = k => tp?.[k] && typeof tp[k] === 'object';
    const reverseKeys = ['reverse-holofoil', 'reverseHolofoil'];
    const keys = {
      normal: ['normal', 'unlimited', 'holofoil', 'unlimited-holofoil'],
      holo: ['holofoil', 'unlimited-holofoil', 'normal', 'unlimited'],
      reverse: reverseKeys,
      first: ['1st-edition-holofoil', '1stEditionHolofoil', '1st-edition', '1stEdition', '1stEditionNormal'],
    }[variant || 'normal'] || [];
    // Cardmarket : prix standard, ou prix « -holo » pour une reverse. Il ne sépare pas la 1re édition.
    const noReverse = variant === 'reverse' && num(cm?.['trend-holo']) == null && !reverseKeys.some(has);
    const sfx = !own && variant === 'reverse' && !noReverse ? '-holo' : '';
    const g = k => (!own && variant === 'first' ? null : num(cm?.[k + sfx]) ?? (own ? num(cm?.[`${k}-holo`]) : null));
    let tpo = null;
    if (tp) {
      const k = own ? null : (noReverse ? ['normal', 'holofoil'] : keys).find(has);
      if (k) tpo = tp[k];
      // version à prix propre (motif, tampon) ou carte sans version reconnue : le seul prix disponible
      else if (own || !['reverse', 'first'].includes(variant)) tpo = Object.keys(tp).filter(x => has(x) && (own || TP_FINISH[x] !== 'first')).map(x => tp[x]).find(v => v.marketPrice || v.midPrice) || null;
    }
    return {
      eur: g('trend') ?? g('avg30') ?? g('avg'),
      low: g('low'), avg1: g('avg1'), avg7: g('avg7'), avg30: g('avg30'),
      usd: num(tpo?.marketPrice) ?? num(tpo?.midPrice),
      usdLow: num(tpo?.lowPrice), usdHigh: num(tpo?.highPrice),
      src: { eur: 'Cardmarket', usd: 'TCGplayer' },
      updated: cm?.updated || tp?.updated,
    };
  },
};

// =============== MAGIC (Scryfall) ===============
const scryImg = (c, size) => c?.image_uris?.[size] || c?.card_faces?.[0]?.image_uris?.[size] || null;
const mtgNorm = (c, lang) => ({
  game: 'mtg', apiId: c.id, lang: c.lang || lang, name: c.printed_name || c.name, altName: c.name,
  number: c.collector_number, set: c.set_name, setId: c.set, setTotal: null,
  thumb: scryImg(c, 'normal'),
});

const mtg = {
  async search(query, { lang = 'fr', number, setId } = {}) {
    if (!query && !setId) return [];
    const s = q => getJSON(`${SCRY}/cards/search?unique=prints&order=${setId ? 'set' : 'released'}&q=${encodeURIComponent(q)}`).catch(() => null);
    if (setId) {
      const base = `${query || ''} e:${setId}`.trim();
      let d = lang === 'fr' ? await s(`${base} lang:fr`) : null;
      if (!d?.data?.length) d = await s(base);
      return rank((d?.data || []).map(c => mtgNorm(c, lang)), { query, number }).slice(0, 300);
    }
    let d = lang === 'fr' ? await s(`${query} lang:fr`) : null;
    if (!d?.data?.length) d = await s(query);
    if (!d?.data?.length) {
      const f = await getJSON(`${SCRY}/cards/named?fuzzy=${encodeURIComponent(query)}`).catch(() => null);
      if (f) d = await s(`!"${f.name}"`);
    }
    return rank((d?.data || []).map(c => mtgNorm(c, lang)), { query, number }).slice(0, 80);
  },

  async getDetails(apiId) {
    const c = await getJSON(`${SCRY}/cards/${encodeURIComponent(apiId)}`);
    if (!c) throw new Error('not found');
    let prices = c.prices || null;
    const empty = p => !p || !['eur', 'eur_foil', 'usd', 'usd_foil'].some(k => p[k]);
    // Les impressions non anglaises n'ont souvent pas de prix : on prend ceux de la version anglaise
    if (empty(prices) && c.lang !== 'en') {
      const en = await getJSON(`${SCRY}/cards/${c.set}/${encodeURIComponent(c.collector_number)}`).catch(() => null);
      if (en && !empty(en.prices)) prices = en.prices;
    }
    return {
      ...mtgNorm(c), rarity: c.rarity, artist: c.artist,
      image: scryImg(c, 'large') || scryImg(c, 'normal'), thumb: scryImg(c, 'normal'),
      pricingRaw: prices,
    };
  },

  market(raw, variant) {
    const foil = variant === 'holo' || variant === 'reverse';
    return {
      eur: foil ? (num(raw?.eur_foil) ?? num(raw?.eur)) : (num(raw?.eur) ?? num(raw?.eur_foil)),
      usd: foil ? (num(raw?.usd_foil) ?? num(raw?.usd_etched) ?? num(raw?.usd)) : (num(raw?.usd) ?? num(raw?.usd_foil)),
      low: null, avg1: null, avg7: null, avg30: null,
      src: { eur: 'Cardmarket', usd: 'TCGplayer' },
    };
  },
};

// =============== YU-GI-OH (YGOPRODeck) ===============
const SETCODE = /^[A-Z0-9]{2,5}-[A-Z]{0,2}\d{2,3}$/;
const ygoImg = (id, small) => `https://images.ygoprodeck.com/images/${small ? 'cards_small' : 'cards'}/${id}.jpg`;

// ---------- versions d'une carte Yu-Gi-Oh! dans une série ----------
// Une même carte y existe souvent en plusieurs raretés (Super Rare, Ultra Rare, Secret Rare…),
// parfois sous plusieurs codes. De la plus courante à la plus rare :
const YGO_RANKS = [
  [/^common|^normal/i, 0], [/short print/i, 1], [/^rare$/i, 2], [/^super rare$/i, 3], [/^ultra rare$/i, 4],
  [/^ultimate/i, 6], [/^secret rare$/i, 7], [/quarter century|starlight|ghost|10000/i, 10], [/collector|platinum/i, 9], [/secret/i, 8],
];
const ygoRank = r => (YGO_RANKS.find(([re]) => re.test(r || '')) || [null, 5])[1];
// Identifie une version : code (sans la langue), rareté et série (une réédition peut reprendre les mêmes codes)
const ygoNum = code => normNum(ygoCodeFor(code, 'en'));
export const ygoKey = x => `${ygoNum(x.code || x.number)}|${x.rarity || ''}|${x.set || ''}`;
// Mentions que la source recopie par erreur à la place d'une rareté
export const ygoBogus = r => /^(new|new artwork|reprint|\d+|force-.*|(european|oceanian).*debut)$/i.test(r || '');
export const YGO_EXT = 'Ultra Rare (Extended Art)';

// Prix de chaque version, chargés à part. undefined : pas encore chargés ; null : version sans prix connu
let ygoPrices = null;
export const ygoPricesReady = () => loadYgoPrices().then(d => (ygoPrices = d), () => ygoPrices);
const ygoEntries = (set, code) => ygoPrices?.sets[set]?.[ygoCodeFor(code, 'en').toUpperCase()] || [];
export function ygoPrice(set, code, rarity) {
  if (!ygoPrices) return undefined;
  const e = ygoEntries(set, code).find(x => ygoPrices.rarities[x[0]] === rarity);
  return e ? { m: e[1], low: e[2], id: e[3], ed: e[4], ...(e[5] ? { alt: e[5] } : {}), date: ygoPrices.updated } : null;
}

export function ygoVersions(printings, set) {
  const map = new Map(), codes = new Set();
  const add = (code, rarity) => {
    const key = ygoKey({ code, rarity, set }), tcg = ygoPrice(set, code, rarity), old = map.get(key);
    if (!old) map.set(key, { key, type: 'normal', group: 'base', code, rarity, set, tcg });
    // LOB-027 et LOB-EN027 : même version ; on garde le code international et son prix
    else if (/-(EN|FR)/.test(code) && !/-(EN|FR)/.test(old.code)) { old.code = code; old.tcg = tcg || old.tcg; } else if (!old.tcg) old.tcg = tcg;
  };
  const list = (printings || []).filter(p => p.set === set);
  for (const p of list) {
    codes.add(p.code);
    // « New », « Reprint »… : ignoré si la carte a une vraie rareté sous le même code
    if (ygoBogus(p.rarity) && list.some(x => x.code === p.code && !ygoBogus(x.rarity))) continue;
    add(p.code, p.rarity || '');
  }
  // versions « Extended Art », absentes de la source (ou notées « New »)
  for (const code of codes) if (ygoPrice(set, code, YGO_EXT)) add(code, YGO_EXT);
  const out = [...map.values()].sort((a, b) => ygoRank(a.rarity) - ygoRank(b.rarity)
    || a.rarity.localeCompare(b.rarity) || String(a.code).localeCompare(String(b.code), undefined, { numeric: true }));
  const severalCodes = new Set(out.map(v => ygoNum(v.code))).size > 1;
  out.forEach(v => { v.label = `${v.rarity || '—'}${severalCodes ? ` (${v.code})` : ''}`; });
  return out;
}
// Catalogue (noms français), sans jamais bloquer l'affichage plus de 5 s si la connexion est lente
const ygoNames = () => Promise.race([loadCatalog('yugioh').catch(() => null), new Promise(r => setTimeout(r, 5000, null))]);
const ygoPricesSoon = () => Promise.race([ygoPricesReady(), new Promise(r => setTimeout(r, 5000, null))]);
const ygoPrintings = (c, lang) => (c.card_sets || []).map(x => ({ code: ygoCodeFor(x.set_code, lang), set: x.set_name, rarity: x.set_rarity }));

const yugioh = {
  async search(query, { lang = 'fr', number, setId } = {}) {
    const L = lang === 'fr' ? '&language=fr' : '';
    const out = [];
    if (setId) {
      // Liste complète de la série : demandée en français, elle n'aurait que les cartes déjà traduites
      // (40 sur 124 pour Magnificent Maestros à sa sortie)
      const all = await setCards('yugioh', lang, { set: setId }), q = fold(query);
      const hits = all.filter(r => !q || fold(r.name).includes(q) || fold(r.altName).includes(q));
      const list = (hits.length ? hits : all.filter(r => Math.max(similarity(query, r.name), similarity(query, r.altName)) > 0.6)).map(r => ({ ...r }));
      return rank(list, { query, number }).slice(0, 300);
    }
    const code = String(number || '').toUpperCase().replace(/\s/g, '');
    // Catalogue local : codes de toutes les langues, noms FR et EN mélangés, fautes de frappe tolérées
    const cat = await loadCatalog('yugioh').catch(() => null);
    if (cat) {
      const result = (id, hit) => ({
        game: 'yugioh', apiId: id, lang, name: ygoName(cat, id, lang), altName: cat.info[id][0],
        number: hit ? code : '', set: '', thumb: ygoImg(id, true), extra: { setCode: hit ? code : null }, numMatch: hit,
      });
      const typed = parseYgoCode(code) ? code : parseYgoCode(query) ? query.toUpperCase() : /^\d{6,8}$/.test(code) ? code : query;
      const hits = new Set([...ygoByCode(cat, code), ...ygoByCode(cat, query)]);
      const pass = cat.ids.get(String(+String(typed).replace(/\s/g, '')));
      if (pass) hits.add(pass);
      const named = query && !parseYgoCode(query) ? searchYgoNames(cat, query, 80).filter(id => !hits.has(id)) : [];
      const all = [...[...hits].map(id => result(id, true)), ...named.map(id => result(id, false))].filter(r => r.name);
      all.forEach((r, i) => { r.score = (r.numMatch ? 12 : 8) - i * 0.01; if (r.numMatch && !parseYgoCode(code)) { r.number = ''; r.extra = {}; } });
      return all.slice(0, 80);
    }
    if (SETCODE.test(code)) {
      const s = await getJSON(`${YGO}/cardsetsinfo.php?setcode=${encodeURIComponent(code)}`).catch(() => null);
      if (s?.id) out.push({
        game: 'yugioh', apiId: String(s.id), lang, name: s.name, number: s.set_code, set: s.set_name,
        rarity: s.set_rarity, thumb: ygoImg(s.id, true), extra: { setCode: s.set_code },
      });
    }
    if (query) {
      const d = await getJSON(`${YGO}/cardinfo.php?fname=${encodeURIComponent(query)}&num=60&offset=0${L}`).catch(() => null);
      (d?.data || []).forEach(c => {
        if (out.some(o => o.apiId === String(c.id))) return;
        const s0 = c.card_sets?.[0];
        out.push({
          game: 'yugioh', apiId: String(c.id), lang, name: c.name, number: s0?.set_code || '',
          set: s0?.set_name || c.type, thumb: c.card_images?.[0]?.image_url_small || ygoImg(c.id, true),
          extra: { setCode: s0?.set_code },
        });
      });
    }
    return rank(out, { query, number }).slice(0, 80);
  },

  async getDetails(apiId, lang = 'fr', extra = {}) {
    const L = lang === 'fr' ? '&language=fr' : '';
    let d = await getJSON(`${YGO}/cardinfo.php?id=${encodeURIComponent(apiId)}${L}`).catch(() => null);
    if (!d?.data?.length && L) d = await getJSON(`${YGO}/cardinfo.php?id=${encodeURIComponent(apiId)}`);
    const c = d?.data?.[0];
    if (!c) throw new Error('not found');
    const sets = c.card_sets || [];
    // même impression quelle que soit la langue du code (LDS2-FR015 = LDS2-EN015), puis même rareté
    const byCode = sets.filter(x => extra?.setCode && (ygoCodeFor(x.set_code, 'en') === ygoCodeFor(extra.setCode, 'en') || sameYgoCode(x.set_code, extra.setCode)));
    // carte pas encore traduite par la source : nom français du catalogue s'il existe
    const [cat] = await Promise.all([lang === 'fr' ? ygoNames() : null, ygoPricesSoon()]);
    const inSet = byCode.filter(x => x.set_name === extra?.set); // une réédition peut reprendre le même code
    const same = (inSet.length ? inSet : byCode).sort((a, b) => ygoBogus(a.set_rarity) - ygoBogus(b.set_rarity) || ygoRank(a.set_rarity) - ygoRank(b.set_rarity));
    const s = same.find(x => x.set_rarity === extra?.rarity && !ygoBogus(x.set_rarity)) || same[0] || sets[0];
    const printings = ygoPrintings(c, lang), finishes = ygoVersions(printings, s?.set_name);
    const key = s && ygoKey({ code: s.set_code, rarity: s.set_rarity, set: s.set_name });
    const art = c.card_images?.find(i => String(i.id) === String(extra?.imageId)) || c.card_images?.[0];
    return {
      game: 'yugioh', apiId: String(c.id), lang, name: (cat && ygoName(cat, String(c.id), lang)) || c.name,
      number: ygoCodeFor(s?.set_code || '', lang), printUnsure: !same.length && sets.length > 1, set: s?.set_name || c.type, setId: s?.set_code?.split('-')[0] || null,
      rarity: s?.set_rarity || null, artist: null,
      image: art?.image_url || ygoImg(c.id), thumb: art?.image_url_small || ygoImg(c.id, true),
      printings, finishes,
      pricingRaw: { ...(c.card_prices?.[0] || {}), tcg: finishes.find(f => f.key === key)?.tcg },
    };
  },

  // tcg : prix TCGplayer de cette version précise. Sinon, prix de la carte toutes raretés confondues
  // (le champ « set_price » de YGOPRODeck n'est pas utilisé : souvent 5 fois trop élevé).
  market(raw) {
    const t = raw?.tcg, any = num(raw?.cardmarket_price);
    return {
      ...(t ? { eur: null, usd: num(t.m), exact: true, from: num(t.low), altArt: num(t.alt), edition: t.ed, cmAny: any }
        : { eur: any, usd: num(raw?.tcgplayer_price), shared: true, ebay: num(raw?.ebay_price) }),
      low: null, avg1: null, avg7: null, avg30: null,
      src: { eur: 'Cardmarket', usd: 'TCGplayer' },
    };
  },
};

export const providers = { pokemon, mtg, yugioh };

// Taux USD→EUR utilisé pour le contrôle de cohérence (mis à jour par l'appli)
let usdToEur = 0.91;
export const setRate = r => { if (r > 0) usdToEur = r; };

// Contrôle de cohérence des prix.
// Problème constaté : pour les séries récentes, TCGdex rattache souvent les versions rares
// (illustration rare, illustration spéciale, hyper rare…) au produit Cardmarket de la version
// standard. Ex. Méga-Rayquaza-ex 138/141 (Règne Delta) : Cardmarket 2,93 € (prix de la n° 084)
// alors que TCGplayer donne ~280 $. Quand le prix Cardmarket est très inférieur au prix TCGplayer
// de la même carte, il est considéré comme faux : on l'écarte et la valeur se base sur TCGplayer.
export function market(card) {
  const m = providers[card.game]?.market(card.pricingRaw, card.variant) || {};
  if (card.game !== 'pokemon' || m.eur == null) return m;
  const drop = () => ({ ...m, cmSuspect: { trend: m.eur, low: m.low }, eur: null, low: null, avg1: null, avg7: null, avg30: null });
  // 1) certitude : une autre version de la même carte (même série) a le même produit Cardmarket
  if (card.cmShared && !card.pricingRaw?.own) return drop();
  if (card.pricingRaw?.own) return m; // prix propre à cette version : rien à comparer
  if (m.usd != null) {
    // 2) écart énorme avec TCGplayer (un simple écart Europe/USA reste en dessous de ×6)
    const tpEur = m.usd * usdToEur;
    if (tpEur >= 1.5 && m.eur * 6 < tpEur) return drop();
  } else if (m.eur < 1 && /illus|sp[ée]cial|hyper|secr|gold|magnifique|m[ée]ga hyper|ace spec|chromatique/i.test(card.rarity || '')) {
    // carte très rare à quelques centimes et aucun autre prix pour vérifier : prix jugé non fiable
    return drop();
  }
  return m;
}

export async function fetchRate() {
  const d = await getJSON('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR').catch(() => null)
    || await getJSON('https://open.er-api.com/v6/latest/USD').catch(() => null);
  return num(d?.rates?.EUR);
}

// =============== LISTES DE SÉRIES (menu déroulant) ===============
// Renvoie [{ id, name, total, group }] du plus récent au plus ancien
const setListCache = {};
// Total complet de chaque série Pokémon (cartes secrètes comprises : 141 pour Règne Delta, et non 103),
// gardé sur l'appareil pour l'afficher tout de suite au prochain lancement
const FULL_KEY = 'hv-full-totals';
const fullTotals = (() => { try { return JSON.parse(localStorage.getItem(FULL_KEY)) || {}; } catch { return {}; } })();
export const fullTotal = id => fullTotals[id] || null;
export function listSets(game, lang = 'fr') {
  const key = `${game}|${lang}`;
  if (setListCache[key]) return setListCache[key];
  const MTG_TYPES = new Set(['core', 'expansion', 'masters', 'draft_innovation', 'commander', 'starter', 'funny', 'box']);
  const year = d => (d || '').slice(0, 4) || '—';
  const p = (async () => {
    if (game === 'pokemon') {
      const [local, en, series, index, extras] = await Promise.all([
        getJSON(`${TCGDEX}/${lang}/sets`),
        lang === 'en' ? null : getJSON(`${TCGDEX}/en/sets`).catch(() => null),
        getJSON(`${TCGDEX}/${lang}/series`).catch(() => null),
        serieIndex(), loadExtras(),
      ]);
      if (!local) throw new Error('no sets');
      [...(en || []), ...local].forEach(s => { if (s.cardCount?.total && !isPromoSet(s.id)) fullTotals[s.id] = s.cardCount.total; });
      try { localStorage.setItem(FULL_KEY, JSON.stringify(fullTotals)); } catch { /* stockage plein ou bloqué */ }
      const serieName = Object.fromEntries((series || []).map(s => [s.id, s.name]));
      const ids = new Set(local.map(s => s.id));
      // Séries qui n'existent qu'en anglais dans la base : ajoutées et signalées « (EN) »
      const all = [...local, ...(en || []).filter(s => !ids.has(s.id)).map(s => ({ ...s, name: `${s.name} (EN)` }))];
      const info = s => index.sets[s.id] || { serie: 'misc', order: -1 };
      const list = all.filter(s => info(s).serie !== 'tcgp') // Pokémon TCG Pocket : jeu mobile, pas de cartes physiques
        .map(s => ({
          id: s.id, name: s.name, total: s.cardCount?.official || s.cardCount?.total, full: s.cardCount?.total || null,
          logo: s.logo ? `${s.logo}.webp` : null, promo: isPromoSet(s.id), order: info(s).order,
          group: serieName[info(s).serie] || index.names[info(s).serie] || info(s).serie,
        }))
        .sort((a, b) => b.order - a.order);
      // Les promos ont leur propre rubrique, tout en haut ; nom de la génération ajouté pour s'y retrouver
      const promos = list.filter(s => s.promo).map(s => ({
        ...s, total: s.total + extras.cards.filter(x => x.set === s.id && !STAMPED.test(x.label || '')).length,
        name: `${s.name} (${s.group})`, group: '⭐ Promos',
      }));
      extras.sets.filter(s => !s.main).forEach(s => promos.splice(1, 0, {
        id: s.id, name: s.name, logo: null, group: '⭐ Promos',
        total: extras.cards.filter(x => x.set === s.id).length,
      }));
      // Séries tout juste sorties, pas encore dans TCGdex : affichées en premier en attendant la version officielle
      const fresh = extras.sets.filter(s => s.main).map(s => ({ id: s.id, name: s.name, total: s.total, logo: null, group: '🆕 Nouveautés' }));
      return [...fresh, ...promos, ...list.filter(s => !s.promo)];
    }
    if (game === 'mtg') {
      const d = await getJSON(`${SCRY}/sets`);
      return (d?.data || []).filter(s => !s.digital && MTG_TYPES.has(s.set_type) && s.card_count > 0)
        .sort((a, b) => (b.released_at || '').localeCompare(a.released_at || ''))
        .map(s => ({ id: s.code, name: s.name, total: s.card_count, logo: s.icon_svg_uri, group: year(s.released_at) }));
    }
    const d = await getJSON(`${YGO}/cardsets.php`);
    return (d || []).sort((a, b) => (b.tcg_date || '').localeCompare(a.tcg_date || ''))
      .map(s => ({ id: s.set_name, name: `${s.set_name} (${s.set_code})`, total: s.num_of_cards, logo: s.set_image, group: year(s.tcg_date) }));
  })().catch(e => { delete setListCache[key]; throw e; });
  setListCache[key] = p;
  return p;
}

// =============== CONTENU COMPLET D'UNE SÉRIE (vue « classeur ») ===============
// Renvoie toutes les cartes d'une série, triées par numéro
const binderCache = {};
const byNumber = (a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true });
export function setCards(game, lang, { setId, set }) {
  if (game === 'pokemon') return pokemonSetCards(lang, setId).then(s => [...(s?.cards || [])].sort(byNumber));
  const key = `${game}|${lang}|${game === 'yugioh' ? set : setId || set}`; // Yu-Gi-Oh! : deux séries peuvent partager un préfixe
  if (binderCache[key]) return binderCache[key];
  const p = (async () => {
    if (game === 'mtg') {
      const out = [];
      let url = `${SCRY}/cards/search?unique=prints&order=set&q=${encodeURIComponent(`e:${setId}`)}`;
      while (url && out.length < 1200) {
        const d = await getJSON(url);
        if (!d) break;
        out.push(...d.data);
        url = d.has_more ? d.next_page : null;
      }
      return out.map(c => mtgNorm(c, 'en')).sort(byNumber);
    }
    const [d, cat, prices] = await Promise.all([
      getJSON(`${YGO}/cardinfo.php?cardset=${encodeURIComponent(set)}`),
      ygoNames(), ygoPricesSoon(),
    ]);
    if (!cat || !prices) delete binderCache[key]; // noms français pas encore là : on réessaiera à la prochaine ouverture
    // une seule entrée par carte : ses raretés et ses codes sont regroupés dans « versions »
    return (d?.data || []).map(c => {
      const versions = ygoVersions(ygoPrintings(c, lang), set), main = versions[0];
      return main && {
        game, apiId: String(c.id), lang, name: (cat && ygoName(cat, String(c.id), lang)) || c.name, altName: c.name,
        number: main.code, set, rarity: main.rarity, versions,
        thumb: c.card_images?.[0]?.image_url_small || ygoImg(c.id, true), extra: { setCode: main.code, rarity: main.rarity, set },
      };
    }).filter(Boolean).sort(byNumber);
  })().catch(e => { delete binderCache[key]; throw e; });
  binderCache[key] = p;
  return p;
}

// =============== DICTIONNAIRE DE NOMS (correction des mots lus) ===============
const dictCache = {};
async function nameDictionary(game, lang) {
  if (game === 'yugioh') return null;
  const key = `dict_${game}_${game === 'mtg' ? 'en' : lang}`;
  if (!dictCache[key]) {
    dictCache[key] = (async () => {
      const stored = await db.getMeta(key).catch(() => null);
      if (stored?.names?.length && Date.now() - stored.t < 3 * 864e5) return stored.names;
      let names;
      if (game === 'pokemon') {
        const all = await getJSON(`${TCGDEX}/${lang}/cards`);
        const extra = all ? (await loadExtras()).cards.map(x => (lang === 'fr' && x.fr) || x.en) : [];
        names = [...new Set([...(all || []).map(c => c.name), ...extra].filter(Boolean))];
      } else {
        names = (await getJSON(`${SCRY}/catalog/card-names`))?.data || [];
      }
      if (names.length) db.setMeta(key, { t: Date.now(), names }).catch(() => {});
      return names.length ? names : stored?.names || [];
    })().catch(e => { delete dictCache[key]; throw e; });
  }
  return dictCache[key];
}
const indexCache = new WeakMap();
function dictIndex(names) {
  if (!indexCache.has(names)) {
    indexCache.set(names, names.map(name => {
      const full = fold(name);
      const firstRaw = name.split(/[\s]/)[0].replace(/[-–](ex|gx|v|vmax|vstar)$/i, '');
      return { name, full, firstRaw, first: fold(firstRaw) };
    }));
  }
  return indexCache.get(names);
}

// Précharge le dictionnaire (appelé à l'ouverture du scanner)
export function warmDictionary(game, lang) { nameDictionary(game, lang).catch(() => {}); }

// Rapproche des mots mal lus d'un vrai nom de carte : « Oracauteu » → « Dracaufeu »
// Renvoie [{ query, name, sim, word }] trié du plus sûr au moins sûr
export async function correctNames(game, lang, words, setId) {
  let names = null;
  try {
    if (setId && game === 'pokemon') {
      const s = await pokemonSetCards(lang, setId);
      names = [...new Set([...(s?.cards || []), ...(s?.others || [])].map(c => c.name))];
    } else names = await nameDictionary(game, lang);
  } catch { return []; }
  if (!names?.length) return [];
  const idx = dictIndex(names);
  const out = [];
  for (const w of words) {
    const fw = fold(w).replace(/[^a-z0-9' -]/g, '');
    if (fw.length < 3) continue;
    let best = null, bs = 0, onFirst = false;
    for (const e of idx) {
      const df = Math.abs(e.first.length - fw.length), dF = Math.abs(e.full.length - fw.length);
      if (df > 3 && dF > 3) continue;
      const s1 = df <= 3 ? levSim(fw, e.first) : 0;
      const s2 = dF <= 3 ? levSim(fw, e.full) : 0;
      const s = Math.max(s1, s2);
      if (s > bs || (s === bs && best && e.full.length < best.full.length)) { bs = s; best = e; onFirst = s1 >= s2; }
    }
    // seuil selon la longueur : un mot court doit être presque exact
    const need = setId ? 0.5 : fw.length >= 7 ? 0.68 : fw.length >= 5 ? 0.74 : 0.9;
    if (best && bs >= need) out.push({ word: w, name: best.name, query: onFirst ? best.firstRaw : best.name, sim: bs });
  }
  out.sort((a, b) => b.sim - a.sim || b.query.length - a.query.length);
  const seen = new Set();
  return out.filter(o => !seen.has(fold(o.query)) && seen.add(fold(o.query)));
}

// Offres Cardmarket de la carte, filtrées sur les cartes en français (language=2)
export function cmOfferUrl(card) {
  const cmGame = { pokemon: 'Pokemon', mtg: 'Magic', yugioh: 'YuGiOh' }[card.game];
  return `https://www.cardmarket.com/fr/${cmGame}/Products/Search?searchString=${encodeURIComponent(card.name)}&language=2`;
}
export function marketLinks(card) {
  const name = encodeURIComponent(card.name);
  const full = encodeURIComponent(`${card.name} ${card.number || ''}`.trim());
  const cmGame = { pokemon: 'Pokemon', mtg: 'Magic', yugioh: 'YuGiOh' }[card.game];
  const lang = card.lang === 'fr' ? 'fr' : 'en';
  return [
    { label: 'Cardmarket', url: `https://www.cardmarket.com/${lang}/${cmGame}/Products/Search?searchString=${name}` },
    { label: 'TCGplayer', url: card.game === 'yugioh' && card.pricingRaw?.tcg ? `https://www.tcgplayer.com/product/${card.pricingRaw.tcg.id}`
      : `https://www.tcgplayer.com/search/all/product?q=${name}` },
    { label: 'eBay', url: `https://www.ebay.fr/sch/i.html?_nkw=${full}&LH_Sold=1&LH_Complete=1` },
  ];
}
