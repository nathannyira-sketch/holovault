// Identification d'une carte : on croise l'illustration, le numéro / code imprimé et le nom.
// Aucun indice n'est obligatoire : une carte peut être trouvée même si tout le texte est illisible.
import { findQuads, guideQuad, scaleQuad, warp, releasePixels } from './rectify.js';
import { SPEC, loadCatalog, closestNames, ygoByCode, ygoName } from './catalog.js';
import { fold } from './text.js';
import { readCard } from './scanner.js';

// ------------------------------------------------------------------ empreinte visuelle
// Images intégrales (luminance + 2 couleurs) : moyenne de n'importe quelle zone en temps constant
function integrals(canvas) {
  const w = canvas.width, h = canvas.height;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const I = [0, 1, 2].map(() => new Float64Array((w + 1) * (h + 1)));
  for (let y = 0, p = 0; y < h; y++) {
    let a = 0, b = 0, c = 0;
    for (let x = 0; x < w; x++, p += 4) {
      const Y = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
      a += Y; b += d[p + 2] - Y; c += d[p] - Y;
      const k = (y + 1) * (w + 1) + x + 1, u = k - w - 1;
      I[0][k] = I[0][u] + a; I[1][k] = I[1][u] + b; I[2][k] = I[2][u] + c;
    }
  }
  return { I, w, h };
}
function gridMeans({ w, h }, S, zone, [gw, gh], out, at) {
  let sum = 0;
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const x0 = Math.max(0, Math.round((zone[0] + zone[2] * i / gw) * w)), x1 = Math.min(w, Math.round((zone[0] + zone[2] * (i + 1) / gw) * w));
    const y0 = Math.max(0, Math.round((zone[1] + zone[3] * j / gh) * h)), y1 = Math.min(h, Math.round((zone[1] + zone[3] * (j + 1) / gh) * h));
    const k = w + 1;
    const v = (S[y1 * k + x1] - S[y0 * k + x1] - S[y1 * k + x0] + S[y0 * k + x0]) / Math.max(1, (x1 - x0) * (y1 - y0));
    out[at + j * gw + i] = v; sum += v;
  }
  const n = gw * gh, mean = sum / n;
  let e = 0;
  for (let i = 0; i < n; i++) { const v = out[at + i] - mean; out[at + i] = v; e += v * v; }
  return e;
}
// Vecteur prêt à comparer : chaque partie (luminance, couleur) est de norme 1
function signature(int, game, zone) {
  const s = SPEC[game], nl = s.luma[0] * s.luma[1], nc = s.chroma[0] * s.chroma[1];
  const v = new Float32Array(nl + 2 * nc);
  const el = Math.sqrt(gridMeans(int, int.I[0], zone, s.luma, v, 0)) || 1;
  const ec = Math.sqrt(gridMeans(int, int.I[1], zone, s.chroma, v, nl) + gridMeans(int, int.I[2], zone, s.chroma, v, nl + nc));
  for (let i = 0; i < nl; i++) v[i] = Math.max(-2.5, Math.min(2.5, v[i] / el * Math.sqrt(nl)));
  // image presque grise : la couleur ne doit pas amplifier du bruit
  const cs = Math.max(6, ec / Math.sqrt(2 * nc));
  for (let i = nl; i < v.length; i++) v[i] = Math.max(-2.5, Math.min(2.5, v[i] / cs));
  const norm = (a, b) => { let e = 0; for (let i = a; i < b; i++) e += v[i] * v[i]; e = Math.sqrt(e) || 1; for (let i = a; i < b; i++) v[i] /= e; };
  norm(0, nl); norm(nl, v.length);
  return v;
}

const WL = 0.65, WC = 0.35; // poids de la luminance et de la couleur
function scoreRow(cat, q, i) {
  if (!cat.nl[i]) return -1;
  const { sig, size, nLuma } = cat;
  let p = i * size, a = 0, b = 0, k = 0;
  for (; k < nLuma; k++, p++) a += q[k] * (sig[p] - 128);
  for (; k < size; k++, p++) b += q[k] * (sig[p] - 128);
  return WL * a / cat.nl[i] + WC * b / cat.nc[i];
}
function scoreAll(cat, q, out) {
  for (let i = 0; i < out.length; i++) out[i] = scoreRow(cat, q, i);
  return out;
}
function topRows(scores, n) {
  const idx = [];
  let min = -Infinity;
  for (let i = 0; i < scores.length; i++) {
    if (scores[i] <= min && idx.length >= n * 2) continue;
    idx.push(i);
    if (idx.length >= n * 4) { idx.sort((a, b) => scores[b] - scores[a]); idx.length = n; min = scores[idx[n - 1]]; }
  }
  return idx.sort((a, b) => scores[b] - scores[a]).slice(0, n);
}

// Compare la photo à tout le catalogue, avec plusieurs redressements possibles
export function visualSearch(canvas, game, cat, { margin = 0.1, slack = 0.15, guides = [margin] } = {}) {
  const found = findQuads(canvas, game, { margin, slack });
  const quads = [...found.map(f => f.q), ...guides.map(g => guideQuad(g))];
  const PAD = 1.1; // petit débord autour du quadrilatère, pour tester des recadrages voisins
  const n = cat.rows.length;
  const z = SPEC[game].zone;
  const zoneAt = (k, ox, oy) => {
    // zone de la carte exprimée dans l'image élargie, après zoom k et décalage
    const s = k / PAD;
    return [0.5 + (z[0] + ox - 0.5) * s, 0.5 + (z[1] + oy - 0.5) * s, z[2] * s, z[3] * s];
  };
  const tries = quads.map((q, qi) => {
    const int = integrals(warp(canvas, scaleQuad(q, PAD), game, 220));
    let best = null;
    for (const k of qi < found.length ? [1] : [1, 0.93, 1.05]) {
      const scores = scoreAll(cat, signature(int, game, zoneAt(k, 0, 0)), new Float32Array(n));
      const top = topRows(scores, 60);
      if (!best || scores[top[0]] > best.score) best = { q, int, scores, top, k, score: scores[top[0]] };
    }
    return best;
  }).sort((a, b) => b.score - a.score);

  // Affinage : petits décalages et zooms, uniquement sur les meilleures cartes
  const rows = [...new Set(tries.slice(0, 3).flatMap(t => t.top))];
  let win = { ...tries[0], ox: 0, oy: 0 };
  const fine = new Float32Array(n).fill(-1);
  for (const t of tries.slice(0, 3)) {
    for (const k of [t.k * 0.96, t.k * 0.98, t.k, t.k * 1.02, t.k * 1.04]) for (const ox of [-0.02, 0, 0.02]) for (const oy of [-0.02, 0, 0.02]) {
      const v = signature(t.int, game, zoneAt(k, ox, oy));
      for (const i of rows) {
        const s = scoreRow(cat, v, i);
        if (s > fine[i]) fine[i] = s;
        if (s > win.score) win = { ...t, k, ox, oy, score: s, v };
      }
    }
  }
  if (win.v) scoreAll(cat, win.v, win.scores);
  const scores = win.scores;
  for (const i of rows) if (fine[i] > scores[i]) scores[i] = fine[i];
  return { quad: scaleQuad(win.q, win.k, win.ox, win.oy), scores, top: topRows(scores, 60), found: found.length, score: win.score };
}

// Ajuste les 4 coins un par un pour coller au mieux à la carte reconnue : les petits textes
// (numéro, code) se retrouvent alors exactement à leur place, bien droits.
function polish(canvas, quad, game, cat, row) {
  const z = SPEC[game].zone, zone = [0.5 + (z[0] - 0.5) / 1.04, 0.5 + (z[1] - 0.5) / 1.04, z[2] / 1.04, z[3] / 1.04];
  const evalQuad = q => scoreRow(cat, signature(integrals(warp(canvas, scaleQuad(q, 1.04), game, 130)), game, zone), row);
  let best = quad, score = evalQuad(quad);
  for (const step of [0.012, 0.006, 0.003]) for (let i = 0; i < 4; i++) for (let k = 0; k < 2; k++) for (const d of [step, -step]) {
    const q = best.map((p, j) => (j === i ? [p[0] + (k ? 0 : d), p[1] + (k ? d : 0)] : p));
    const s = evalQuad(q);
    if (s > score + 0.0005) { best = q; score = s; break; }
  }
  return best;
}

// Rééditions Pokémon (même illustration, autre série) : on compare les détails avec les images officielles
const loadImg = (src, ms = 3500) => new Promise((ok, ko) => {
  const i = new Image(), timer = setTimeout(() => ko(new Error('timeout')), ms);
  i.crossOrigin = 'anonymous';
  i.onload = () => { clearTimeout(timer); ok(i); };
  i.onerror = () => { clearTimeout(timer); ko(new Error('image')); };
  i.src = src;
});
// zones qui changent d'une édition à l'autre : bas de carte (numéro, symbole, copyright), milieu (symbole), bord
const DETAILS = [[[0.03, 0.9, 0.94, 0.09], [56, 8], 1], [[0.03, 0.5, 0.94, 0.12], [40, 8], 0.5], [[0, 0, 1, 1], [26, 36], 1]];
function details(canvas, dx = 0, dy = 0) {
  const int = canvas.I ? canvas : integrals(canvas);
  return DETAILS.map(([z, g]) => {
    const v = new Float32Array(g[0] * g[1]);
    const e = Math.sqrt(gridMeans(int, int.I[0], [z[0] + dx, z[1] + dy, z[2], z[3]], g, v, 0)) || 1;
    return v.map(x => x / e);
  });
}
async function separateReprints(results, rect) {
  const top = results[0];
  if (!top || top.numMatch) return;
  const group = results.filter(r => r.altName === top.altName && r.vis > top.vis - 0.1 && r.score > top.score - 5 && r.thumb).slice(0, 7);
  if (group.length < 2) return;
  const small = document.createElement('canvas'); small.width = 480; small.height = Math.round(480 * rect.height / rect.width);
  const sx = small.getContext('2d', { willReadFrequently: true }); sx.imageSmoothingQuality = 'high';
  sx.drawImage(rect, 0, 0, small.width, small.height);
  const int = integrals(small), shifts = [];
  for (const dx of [-0.008, 0, 0.008]) for (const dy of [-0.008, -0.004, 0, 0.004, 0.008]) shifts.push(details(int, dx, dy));
  const scored = (await Promise.all(group.map(async r => {
    try {
      const img = await loadImg(r.thumb.replace('/low.webp', '/high.webp').replace(/(tcgplayer.*)$/, '$1?cors=1'));
      const c = document.createElement('canvas'); c.width = 480; c.height = Math.round(480 * img.naturalHeight / img.naturalWidth);
      const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high';
      x.drawImage(img, 0, 0, c.width, c.height);
      const ref = details(c);
      const s = ref.reduce((sum, v, k) => {
        let m = -1;
        for (const sh of shifts) { let d = 0; for (let i = 0; i < v.length; i++) d += v[i] * sh[k][i]; if (d > m) m = d; }
        return sum + m * DETAILS[k][2];
      }, 0) / DETAILS.reduce((a, d) => a + d[2], 0);
      return { r, s };
    } catch { return null; }
  }))).filter(Boolean);
  if (scored.length < 2) return;
  const max = Math.max(...scored.map(x => x.s));
  // l'avantage va à la meilleure ; les autres perdent des points selon leur écart
  scored.forEach(({ r, s }) => { r.detail = s; r.score -= Math.min(4, (max - s) * 30); });
}

// ------------------------------------------------------------------ combinaison des indices
const norm = s => String(s ?? '').trim().toUpperCase().replace(/^0+(?=\w)/, '');
// ressemblance → points : sous 0,45 ça ne veut rien dire, au-dessus de 0,8 c'est quasi certain
const visPoints = v => Math.max(0, v - 0.45) * 22;

function pokemonResult(cat, c, lang, score, vis, numMatch) {
  const L = lang === 'fr' && c.fr ? 'fr' : 'en';
  const s = cat.sets[c.setId];
  const serie = s?.[3];
  const il = L === 'fr' && c.img & 1 ? 'fr' : c.img & 2 ? 'en' : c.img & 1 ? 'fr' : null;
  return {
    game: 'pokemon', apiId: c.id, lang: L, name: L === 'fr' ? c.fr : c.en, altName: c.en, number: c.number,
    set: s ? s[lang === 'fr' ? 0 : 1] : c.setId, setId: c.setId, setTotal: s?.[2] || null, rarity: c.label || '',
    thumb: il ? `https://assets.tcgdex.net/${il}/${serie}/${c.setId}/${c.number}/low.webp`
      : c.tcgp ? `https://tcgplayer-cdn.tcgplayer.com/product/${c.tcgp}_200w.jpg` : null,
    score, vis, numMatch,
  };
}

function rankPokemon(cat, vis, read, { lang, setId }) {
  const pool = new Map(); // ligne → points des indices de texte
  const add = (c, pts) => pool.set(c.row, (pool.get(c.row) || 0) + pts);
  vis.top.forEach(i => add(cat.cards[i], 0));
  // nom : seul le meilleur rapprochement compte pour chaque carte
  const nameSim = new Map();
  for (const word of read.words || []) for (const m of closestNames(cat, word, { min: 0.66, max: 10 })) {
    for (const c of cat.names.get(m.key)) if ((nameSim.get(c.row) || 0) < m.sim) nameSim.set(c.row, m.sim);
  }
  nameSim.forEach((s, row) => add(cat.cards[row], (s - 0.5) * 14));
  // numéro (et total de la série)
  const n = read.number ? norm(read.number) : null, total = +read.total || 0;
  const isNum = c => n && norm(c.number) === n && (!read.promoSet || read.promoSet === c.setId);
  if (n) for (const c of cat.cards) {
    if (!isNum(c)) continue;
    const t = total && cat.sets[c.setId]?.[2] === total;
    if (read.promoSet) add(c, 6);
    else if (t) add(c, 6);          // « 138/103 » : très précis
    else if (pool.has(c.row)) add(c, total ? 1 : 2);
  }
  // dans la série épinglée, toutes les cartes sont candidates
  if (setId) for (const c of cat.cards) if (c.setId === setId) add(c, 0);
  return [...pool].map(([row, pts]) => ({ c: cat.cards[row], v: vis.scores[row], pts }))
    .filter(x => !setId || x.c.setId === setId)
    // à illustration égale, en mode FR, une carte qui n'existe qu'en anglais passe après ; une version tamponnée aussi
    .map(x => pokemonResult(cat, x.c, lang, x.pts + visPoints(x.v) - (lang === 'fr' && !x.c.fr ? 2.5 : 0) - (x.c.label ? 0.6 : 0), x.v, isNum(x.c)
      && (!!read.promoSet || !total || cat.sets[x.c.setId]?.[2] === total)));
}

function rankYugioh(cat, vis, read, { lang, allow }) {
  const cards = new Map(); // id carte → { vis, image, pts }
  const get = id => {
    if (!cards.has(id)) cards.set(id, { vis: -1, image: id, pts: 0 });
    return cards.get(id);
  };
  const rowsOf = new Map();
  cat.cards.forEach(c => { if (!rowsOf.has(c.id)) rowsOf.set(c.id, []); rowsOf.get(c.id).push(c); });
  vis.top.forEach(i => get(cat.cards[i].id));
  // numéro à 8 chiffres : identifie la carte à lui seul
  for (const p of read.passcodes || []) {
    const id = cat.ids.get(String(+p));
    if (id) get(id).pts += 14;
    // un seul chiffre mal lu : accepté seulement pour une carte déjà ressemblante
    else for (const [id2, c] of cards) {
      const x = id2.padStart(8, '0');
      let diff = 0;
      for (let k = 0; k < 8 && diff < 2; k++) if (x[k] !== p[k]) diff++;
      if (diff === 1) c.pts += 5;
    }
  }
  const byCode = new Set();
  for (const code of read.codes || []) {
    const ids = ygoByCode(cat, code);
    ids.forEach(id => { byCode.add(id); get(id).pts += ids.length === 1 ? 10 : 7; });
  }
  const nameSim = new Map();
  for (const line of read.lines || []) for (const m of closestNames(cat, line, { min: 0.6, max: 6 })) {
    for (const id of cat.names.get(m.key)) if ((nameSim.get(id) || 0) < m.sim) nameSim.set(id, m.sim);
  }
  nameSim.forEach((s, id) => { get(id).pts += (s - 0.5) * 20; });
  if (allow) allow.forEach(id => get(id));
  cards.forEach((c, id) => (rowsOf.get(id) || []).forEach(r => {
    if (vis.scores[r.row] > c.vis) { c.vis = vis.scores[r.row]; c.image = r.image; }
  }));
  const code = (read.codes || [])[0] || '';
  return [...cards].filter(([id]) => cat.info[id] && (!allow || allow.has(id))).map(([id, c]) => ({
    game: 'yugioh', apiId: id, lang, name: ygoName(cat, id, lang), altName: cat.info[id][0],
    number: byCode.has(id) ? code : '', set: '', thumb: `https://images.ygoprodeck.com/images/cards_small/${c.image}.jpg`,
    extra: { setCode: byCode.has(id) ? code : null, imageId: c.image },
    score: c.pts + visPoints(c.vis), vis: c.vis, numMatch: byCode.has(id),
  }));
}

// ------------------------------------------------------------------ point d'entrée
// Renvoie { results, read, photo, sure } ; `photo` est l'image redressée
export async function identify(canvas, game, { lang = 'fr', setId, allow, margin = 0.1, slack = 0.15, guides, onProgress, onStep } = {}) {
  const cat = await loadCatalog(game);
  const vis = visualSearch(canvas, game, cat, { margin, slack, guides });
  const quad = vis.score > 0.6 ? polish(canvas, vis.quad, game, cat, vis.top[0]) : vis.quad;
  const rect = warp(canvas, quad, game, Math.min(1400, Math.max(900, canvas.width)));
  releasePixels();
  // Illustration reconnue sans ambiguïté : inutile de lire le nom (2 fois plus rapide).
  // Les rééditions partagent la même illustration : on compare donc avec la première carte d'un autre nom.
  const keyOf = i => (game === 'yugioh' ? cat.cards[i].id : fold(cat.cards[i].en));
  const first = vis.top[0], other = vis.top.find(i => keyOf(i) !== keyOf(first));
  const gap = vis.scores[first] - (other === undefined ? 0 : vis.scores[other]);
  const sure = vis.scores[first] > 0.72 && gap > 0.1;
  const read = await readCard(rect, game, { skipName: sure, known: sure && game === 'yugioh' ? keyOf(first) : null, cat, onProgress, onStep });
  const results = (game === 'yugioh' ? rankYugioh(cat, vis, read, { lang, allow }) : rankPokemon(cat, vis, read, { lang, setId }))
    .sort((a, b) => b.score - a.score).slice(0, 40);
  if (game === 'pokemon' && navigator.onLine) {
    await separateReprints(results, rect).catch(() => {});
    results.sort((a, b) => b.score - a.score);
  }
  return { results, read, rect, quad, sure, vis: { score: vis.scores[first], gap, quads: vis.found } };
}
