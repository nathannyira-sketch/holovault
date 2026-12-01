// Banc d'essai du scanner : photos de téléphone simulées sur des cartes tirées au hasard.
// Console (localhost) : const b = await import('/test/scan-bench.js'); b.start('pokemon', { n: 30 }); puis b.state
// Yu-Gi-Oh! : les images officielles ne sont pas lisibles par le navigateur (CORS) ; il faut les copier
// provisoirement dans test/tmp/ygo/<id>.jpg (dossier ignoré par Git).
import { loadCatalog } from '../js/catalog.js';
import { identify } from '../js/identify.js';
import { RATIO } from '../js/rectify.js';

// hasard reproductible : mêmes cartes et mêmes photos à chaque essai
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const load = src => new Promise((ok, ko) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => ok(i); i.onerror = () => ko(new Error(src)); i.src = src; });

function inverseHomography(q) {
  // coefficients carré → quadrilatère, puis inversion 3x3
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  const den = dx1 * dy2 - dx2 * dy1, g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den;
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, c = x0, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3, f = y0;
  return [e - f * h, c * h - b, b * f - c * e, f * g - d, a - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d];
}

const LEVELS = {
  facile: { rot: 2, shift: 0.02, persp: 0.015, fill: [0.94, 1.02], blur: [0.2, 0.7], glare: 0.15, light: 0.15, cast: 0.05, noise: 4 },
  normal: { rot: 4, shift: 0.04, persp: 0.035, fill: [0.88, 1.04], blur: [0.4, 1.4], glare: 0.4, light: 0.3, cast: 0.12, noise: 8 },
  difficile: { rot: 6, shift: 0.06, persp: 0.06, fill: [0.82, 1.06], blur: [1, 2.6], glare: 0.75, light: 0.5, cast: 0.2, noise: 14 },
};
const SURFACES = [[120, 88, 58], [40, 40, 46], [205, 200, 190], [60, 90, 70], [90, 110, 150], [235, 235, 235]];

// Image telle que capturée par l'appli (cadre-guide + marge)
export function photo(img, game, level, r, { margin = 0.1, guideW = 800 } = {}) {
  const L = LEVELS[level], between = ([a, b]) => a + (b - a) * r(), pm = v => (r() * 2 - 1) * v;
  const gw = guideW, gh = gw / RATIO[game];
  const W = Math.round(gw * (1 + 2 * margin)), H = Math.round(gh * (1 + 2 * margin));
  // table
  const bg = SURFACES[(r() * SURFACES.length) | 0], grain = 4 + r() * 14, stripes = r() < 0.4 ? 8 + r() * 14 : 0, sf = 0.01 + r() * 0.04;
  // carte : taille, position, rotation et perspective
  const k = between(L.fill), cw = gw * k, ch = cw / RATIO[game];
  const cx = W / 2 + pm(L.shift) * gw, cy = H / 2 + pm(L.shift) * gw, th = pm(L.rot) * Math.PI / 180;
  const quad = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => {
    const X = x * cw / 2 * (1 + pm(L.persp)), Y = y * ch / 2 * (1 + pm(L.persp));
    return [cx + X * Math.cos(th) - Y * Math.sin(th), cy + X * Math.sin(th) + Y * Math.cos(th)];
  });
  const m = inverseHomography(quad);
  const s = document.createElement('canvas'); s.width = img.naturalWidth; s.height = img.naturalHeight;
  const sx = s.getContext('2d', { willReadFrequently: true }); sx.drawImage(img, 0, 0);
  const S = sx.getImageData(0, 0, s.width, s.height).data;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d', { willReadFrequently: true }), O = x.createImageData(W, H), o = O.data;
  const cast = [1 + pm(L.cast), 1, 1 + pm(L.cast)], la = r() * 6.28, lx = Math.cos(la), ly = Math.sin(la), expo = 1 + pm(L.light * 0.5);
  const gx0 = W * (0.2 + r() * 0.6), gy0 = H * (0.2 + r() * 0.6), gr = gw * (0.12 + r() * 0.25), gs = L.glare * (0.5 + r() * 0.5);
  for (let y = 0, p = 0; y < H; y++) for (let i = 0; i < W; i++, p += 4) {
    const z = m[6] * i + m[7] * y + m[8], u = (m[0] * i + m[1] * y + m[2]) / z, v = (m[3] * i + m[4] * y + m[5]) / z;
    let R, G, B;
    const X = u * s.width, Y = v * s.height;
    // coins arrondis
    const ex = Math.max(0, 0.045 - Math.min(u, 1 - u)), ey = Math.max(0, 0.033 - Math.min(v, 1 - v));
    if (u >= 0 && u < 1 && v >= 0 && v < 1 && (ex / 0.045) ** 2 + (ey / 0.033) ** 2 <= 1) {
      const X0 = Math.min(s.width - 2, X | 0), Y0 = Math.min(s.height - 2, Y | 0), fx = Math.min(1, X - X0), fy = Math.min(1, Y - Y0);
      const q = (Y0 * s.width + X0) * 4, t = q + s.width * 4;
      const at = n => (S[q + n] * (1 - fx) + S[q + 4 + n] * fx) * (1 - fy) + (S[t + n] * (1 - fx) + S[t + 4 + n] * fx) * fy;
      R = at(0); G = at(1); B = at(2);
    } else {
      const w = (r() - 0.5) * grain * 2 + stripes * Math.sin((i * 0.3 + y) * sf * 6.28);
      // ombre portée autour de la carte
      const d = Math.max(-u, u - 1, -v, v - 1), sh = 1 - 0.35 * Math.exp(-Math.max(0, d) * 60);
      R = (bg[0] + w) * sh; G = (bg[1] + w) * sh; B = (bg[2] + w) * sh;
    }
    const light = expo * (1 + L.light * (lx * (i / W - 0.5) + ly * (y / H - 0.5)));
    const gl = gs * Math.exp(-((i - gx0) ** 2 + ((y - gy0) * 0.6) ** 2) / (2 * gr * gr));
    const nz = (r() - 0.5) * L.noise;
    o[p] = (R * cast[0] * light) * (1 - gl) + 255 * gl + nz;
    o[p + 1] = (G * cast[1] * light) * (1 - gl) + 255 * gl + nz;
    o[p + 2] = (B * cast[2] * light) * (1 - gl) + 255 * gl + nz;
    o[p + 3] = 255;
  }
  x.putImageData(O, 0, 0);
  const f = document.createElement('canvas'); f.width = W; f.height = H;
  const fx = f.getContext('2d', { willReadFrequently: true }); fx.filter = `blur(${between(L.blur)}px)`; fx.drawImage(c, 0, 0);
  return { canvas: f, quad: quad.map(([a, b]) => [a / W, b / H]) };
}

// Cartes tirées au hasard dans le catalogue
export async function sample(game, n, seed = 7) {
  const cat = await loadCatalog(game), r = rng(seed), out = [], used = new Set();
  const pool = game === 'yugioh'
    ? cat.cards.filter(c => c.image === c.id && cat.nl[c.row])
    : cat.cards.filter(c => c.img & 1 && cat.nl[c.row]);
  while (out.length < n && used.size < pool.length) {
    const c = pool[(r() * pool.length) | 0];
    if (used.has(c.id)) continue;
    used.add(c.id); out.push(c);
  }
  return out;
}
// Les images YGOPRODeck sont des répliques sans code ni numéro : on les ajoute comme sur une vraie carte
function printYgo(img, code, pass) {
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(img, 0, 0);
  const W = c.width, H = c.height;
  const [r, g, b] = x.getImageData(Math.round(W * 0.46), Math.round(H * 0.97), 1, 1).data;
  x.fillStyle = `rgb(${r},${g},${b})`;
  x.fillRect(W * 0.035, H * 0.953, W * 0.4, H * 0.024); // recouvre « Replica - Not for use… »
  const dark = r + g + b < 230;
  x.fillStyle = dark ? '#f2f2f2' : '#111';
  x.font = `${Math.round(H * 0.0175)}px Arial`;
  x.textBaseline = 'middle';
  if (code) { x.textAlign = 'right'; x.fillText(code, W * 0.895, H * 0.7275); }
  if (pass) { x.textAlign = 'left'; x.fillText(pass, W * 0.045, H * 0.966); }
  c.naturalWidth = W; c.naturalHeight = H;
  return c;
}
export async function imageOf(game, c, print = true) {
  if (game === 'yugioh') {
    const img = await load(`/test/tmp/ygo/${c.id}.jpg`);
    if (!print) return img;
    const cat = await loadCatalog('yugioh');
    let code = null;
    for (const p of Object.keys(cat.codes)) {
      for (const n of Object.keys(cat.codes[p])) if (/^\d{3}$/.test(n) && [].concat(cat.codes[p][n]).map(String).includes(c.id)) { code = `${p}-FR${n}`; break; }
      if (code) break;
    }
    c.code = code;
    return printYgo(img, code, c.id.padStart(8, '0'));
  }
  const cat = await loadCatalog('pokemon');
  return load(`https://assets.tcgdex.net/fr/${cat.sets[c.setId][3]}/${c.setId}/${c.number}/high.png`);
}

export const state = { running: false, rows: [], error: null };
export async function start(game, { n = 30, level = 'normal', seed = 7, opts = {} } = {}) {
  Object.assign(state, { running: true, rows: [], error: null, game, level });
  try {
    const cat = await loadCatalog(game), r = rng(seed * 31 + level.length);
    for (const c of await sample(game, n, seed)) {
      let img;
      try { img = await imageOf(game, c, opts.print !== false); } catch { continue; }
      const { canvas, quad } = photo(img, game, level, r);
      const t0 = performance.now();
      const res = await identify(canvas, game, { lang: 'fr', ...opts });
      const ms = Math.round(performance.now() - t0);
      const rank = res.results.findIndex(x => x.apiId === c.id);
      const nm = game === 'yugioh' ? cat.info[c.id][0] : c.en;
      state.rows.push({
        id: c.id, name: nm, coin: +Math.max(...res.quad.map((p, i) => Math.hypot(p[0] - quad[i][0], p[1] - quad[i][1]))).toFixed(3),
        lu: res.read.debug.bottom.map(b => b.text.trim().replace(/\s+/g, ' ').slice(0, 40)), codeOk: game === 'yugioh' ? res.read.number === c.code : res.results[0]?.numMatch,
        codeFaux: game === 'yugioh' && !!res.read.number && res.read.number.replace('-EN', '-FR') !== c.code ? `${res.read.number} au lieu de ${c.code}` : '', rank: rank < 0 ? 99 : rank + 1, sameName: res.results[0]?.altName === nm,
        top: res.results[0] ? `${res.results[0].altName} ${res.results[0].apiId}` : '-', ms, sure: res.sure,
        vis: +res.vis.score.toFixed(2), gap: +res.vis.gap.toFixed(2), quads: res.vis.quads, quad,
        read: [res.read.name, res.read.number, res.read.total, (res.read.passcodes || []).slice(0, 2).join('/')].filter(Boolean).join(' | '),
      });
    }
  } catch (e) { state.error = String(e.stack || e); }
  state.running = false;
}
// Même tirage et mêmes photos, avec l'ancienne méthode (texte seul + miniatures), pour comparer
export async function startOld(game, { n = 30, level = 'normal', seed = 7 } = {}) {
  Object.assign(state, { running: true, rows: [], error: null, game, level: `${level} (ancienne)` });
  try {
    const sc = await import('../js/scanner.js'), api = await import('../js/api.js'), mt = await import('../js/match.js');
    const cat = await loadCatalog(game), r = rng(seed * 31 + level.length);
    for (const c of await sample(game, n, seed)) {
      let img;
      try { img = await imageOf(game, c); } catch { continue; }
      const { canvas } = photo(img, game, level, r);
      // l'ancienne version ne gardait que 4 % de marge, avec un cadre au format Pokémon
      const k = 0.06 / 1.2, crop = document.createElement('canvas');
      crop.width = canvas.width * (1 - 2 * k); crop.height = canvas.height * (1 - 2 * k);
      crop.getContext('2d').drawImage(canvas, -canvas.width * k, -canvas.height * k);
      const t0 = performance.now();
      const x = await sc.recognizeCard(crop, game);
      const fixes = game === 'yugioh' ? [] : await api.correctNames(game, 'fr', [x.name, ...x.candidates].filter(Boolean));
      const cands = [...new Set([...fixes.map(f => f.query), ...x.candidates])];
      const q = fixes[0]?.query || x.name;
      let list = [];
      if (game === 'yugioh') {
        // ancienne recherche : code anglais uniquement, nom envoyé tel quel
        const Y = 'https://db.ygoprodeck.com/api/v7/';
        const get = u => fetch(Y + u).then(z => (z.ok ? z.json() : null)).catch(() => null);
        if (/^[A-Z0-9]{2,5}-[A-Z]{0,2}\d{2,3}$/.test(x.number || '')) { const s = await get(`cardsetsinfo.php?setcode=${x.number}`); if (s?.id) list.push({ apiId: String(s.id), score: 9 }); }
        for (const w of [q, ...cands]) {
          if (list.length || !w) continue;
          const d = await get(`cardinfo.php?fname=${encodeURIComponent(w)}&num=60&offset=0`);
          list = (d?.data || []).map((z, i) => ({ apiId: String(z.id), score: -i }));
          await new Promise(z => setTimeout(z, 120));
        }
      } else {
        list = q || x.number ? await api.providers[game].search(q, { lang: 'fr', number: x.number, total: x.total, candidates: cands }) : [];
        const vis = await mt.visualScores(list, sc.thumbnail(crop, 360));
        list.forEach(z => { if (vis.has(z.apiId)) z.score += vis.get(z.apiId) * 8; });
        list.sort((a, b) => b.score - a.score);
      }
      const rank = list.findIndex(z => z.apiId === c.id);
      state.rows.push({ id: c.id, rank: rank < 0 ? 99 : rank + 1, ms: Math.round(performance.now() - t0), vis: 0, sameName: game === 'yugioh' ? rank === 0 : list[0]?.name === c.fr, read: `${q} | ${x.number || ''}` });
    }
  } catch (e) { state.error = String(e.stack || e); }
  state.running = false;
}
export function summary() {
  const R = state.rows, pc = f => `${R.filter(f).length}/${R.length}`;
  return {
    game: state.game, level: state.level, exacte1: pc(x => x.rank === 1), exacteTop3: pc(x => x.rank <= 3), bonNom: pc(x => x.sameName),
    numeroOuCodeLu: pc(x => x.codeOk), codesFaux: R.filter(x => x.codeFaux).map(x => x.codeFaux), coinsPrecis: pc(x => x.coin < 0.02), sansLecture: pc(x => x.sure), sureEtFaux: pc(x => x.sure && !x.sameName), msMoyen: Math.round(R.reduce((s, x) => s + x.ms, 0) / (R.length || 1)),
    visMoyen: +(R.reduce((s, x) => s + x.vis, 0) / (R.length || 1)).toFixed(2), error: state.error,
  };
}
