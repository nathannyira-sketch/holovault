// Caméra + lecture du texte de la carte (OCR Tesseract.js, exécuté sur le téléphone)
const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
import { parsePromo } from './api.js';
import { closestNames, parseYgoCode, ygoByCode, closestYgoPrint } from './catalog.js';

// Marge prise autour du cadre : il faut voir les bords de la carte (et un peu de table) pour la redresser
export const MARGIN = 0.1;

let stream = null;
let workerPromise = null;

export async function startCamera(video) {
  stopCamera();
  const base = { facingMode: { ideal: 'environment' } };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { ...base, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false });
  } catch {
    stream = await navigator.mediaDevices.getUserMedia({ video: base, audio: false });
  }
  // Mise au point continue quand le téléphone le permet (gros gain de netteté de près)
  const track = stream.getVideoTracks()[0];
  const caps = track.getCapabilities?.() || {};
  if (caps.focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  video.srcObject = stream;
  await video.play().catch(() => {});
  return stream;
}

export function stopCamera() {
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
}

export function hasTorch() {
  const track = stream?.getVideoTracks()[0];
  return !!track?.getCapabilities?.().torch;
}

export async function setTorch(on) {
  const track = stream?.getVideoTracks()[0];
  if (!track?.getCapabilities?.().torch) return false;
  await track.applyConstraints({ advanced: [{ torch: on }] });
  return true;
}

const track = () => stream?.getVideoTracks()[0];
const caps = () => track()?.getCapabilities?.() || {};

// Zoom : permet de tenir le téléphone un peu plus loin, là où il fait la mise au point
export function zoomRange() {
  const z = caps().zoom;
  return z && z.max > z.min ? { min: z.min, max: z.max } : null;
}
export function setZoom(z) { return track()?.applyConstraints({ advanced: [{ zoom: z }] }).catch(() => {}); }

// Mise au point (et exposition) à l'endroit touché, quand le téléphone le permet
export async function focusAt(video, clientX, clientY) {
  const c = caps(), r = video.getBoundingClientRect();
  const s = Math.max(r.width / video.videoWidth, r.height / video.videoHeight);
  const x = Math.min(1, Math.max(0, ((clientX - r.left - r.width / 2) / s) / video.videoWidth + 0.5));
  const y = Math.min(1, Math.max(0, ((clientY - r.top - r.height / 2) / s) / video.videoHeight + 0.5));
  const set = {};
  if (c.pointsOfInterest || navigator.mediaDevices.getSupportedConstraints().pointsOfInterest) set.pointsOfInterest = [{ x, y }];
  if (c.focusMode?.includes('single-shot')) set.focusMode = 'single-shot';
  if (c.exposureMode?.includes('continuous')) set.exposureMode = 'continuous';
  if (!Object.keys(set).length) return;
  await track()?.applyConstraints({ advanced: [set] }).catch(() => {});
  // puis on rend la main à la mise au point automatique
  if (c.focusMode?.includes('continuous')) setTimeout(() => track()?.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}), 4000);
}

// Conseil en direct : 'dark' (trop sombre), 'glare' (reflet), 'blur' (flou), 'ok' ou ''
const probe = document.createElement('canvas');
export function checkFrame(video, guide) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const vr = video.getBoundingClientRect(), gr = guide.getBoundingClientRect();
  if (!vw || !gr.width) return '';
  const s = Math.max(vr.width / vw, vr.height / vh);
  const sx = (gr.left - vr.left - (vr.width - vw * s) / 2) / s, sy = (gr.top - vr.top - (vr.height - vh * s) / 2) / s;
  const w = 180, h = Math.round(w * gr.height / gr.width);
  probe.width = w; probe.height = h;
  const x = probe.getContext('2d', { willReadFrequently: true });
  x.drawImage(video, sx, sy, gr.width / s, gr.height / s, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, n = w * h, g = new Float32Array(n);
  let mean = 0, white = 0;
  for (let i = 0, p = 0; p < n; i += 4, p++) {
    g[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    mean += g[p];
    if (d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250) white++;
  }
  mean /= n;
  if (mean < 45) return 'dark';
  if (white / n > 0.12) return 'glare';
  let v = 0, m = 0, k = 0, sd = 0;
  for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) {
    const p = yy * w + xx, l = 4 * g[p] - g[p - 1] - g[p + 1] - g[p - w] - g[p + w];
    m += l; v += l * l; sd += (g[p] - mean) ** 2; k++;
  }
  if (Math.sqrt(sd / k) < 18) return ''; // presque uni : pas de carte dans le cadre
  return v / k - (m / k) ** 2 < 60 ? 'blur' : 'ok';
}

// Découpe la zone du cadre-guide (+ une petite marge) dans l'image vidéo (affichée en object-fit: cover)
export function captureCard(video, guide) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) throw new Error('camera not ready');
  const vr = video.getBoundingClientRect(), gr = guide.getBoundingClientRect();
  const scale = Math.max(vr.width / vw, vr.height / vh);
  const ox = (vr.width - vw * scale) / 2, oy = (vr.height - vh * scale) / 2;
  const m = MARGIN;
  let sx = (gr.left - vr.left - ox) / scale - (gr.width / scale) * m;
  let sy = (gr.top - vr.top - oy) / scale - (gr.height / scale) * m;
  let sw = (gr.width / scale) * (1 + 2 * m), sh = (gr.height / scale) * (1 + 2 * m);
  sx = Math.max(0, sx); sy = Math.max(0, sy);
  sw = Math.min(sw, vw - sx); sh = Math.min(sh, vh - sy);
  const c = document.createElement('canvas');
  c.width = Math.round(sw); c.height = Math.round(sh);
  c.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

// Netteté d'une image (variance du laplacien sur une version réduite) : plus c'est haut, plus c'est net
function sharpness(canvas) {
  const w = 240, h = Math.round(canvas.height * (w / canvas.width));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(canvas, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; p < w * h; i += 4, p++) g[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  let s = 0, s2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let xx = 1; xx < w - 1; xx++) {
    const p = y * w + xx;
    const l = 4 * g[p] - g[p - 1] - g[p + 1] - g[p - w] - g[p + w];
    s += l; s2 += l * l; n++;
  }
  return s2 / n - (s / n) ** 2;
}

// Prend plusieurs images à la suite et garde la plus nette (main qui bouge, mise au point)
export async function captureBest(video, guide, count = 5, gapMs = 100) {
  let best = null, bestScore = -1;
  for (let i = 0; i < count; i++) {
    if (i) await new Promise(r => setTimeout(r, gapMs));
    const c = captureCard(video, guide);
    const s = sharpness(c);
    if (s > bestScore) { bestScore = s; best = c; }
  }
  return best;
}

// Photo importée : recadrage centré au format carte (63x88)
export async function fileToCanvas(file) {
  const bmp = await createImageBitmap(file);
  const ratio = 63 / 88;
  let sw = bmp.width, sh = bmp.height;
  if (sw / sh > ratio) sw = sh * ratio; else sh = sw / ratio;
  const sx = (bmp.width - sw) / 2, sy = (bmp.height - sh) / 2;
  const k = Math.min(1, 2000 / sh);
  const c = document.createElement('canvas');
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  c.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

export function thumbnail(canvas, width = 360) {
  const k = width / canvas.width;
  const c = document.createElement('canvas');
  c.width = width; c.height = Math.round(canvas.height * k);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.78);
}

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('script load failed'));
    document.head.appendChild(s);
  });
}

let progressCb = null;
function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      if (!window.Tesseract) await loadScript(TESSERACT_URL);
      return window.Tesseract.createWorker(['fra', 'eng'], 1, { logger: m => progressCb?.(m) });
    })().catch(e => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

// Précharge le moteur de lecture en arrière-plan
export function warmup() { getWorker().catch(() => {}); }

// Bandes de lecture larges (fractions de l'image) : [x, y, largeur, hauteur]
// Larges exprès : la carte n'est jamais parfaitement alignée sur le cadre.
const REGIONS = {
  pokemon: { name: [0, 0, 1, 0.22], num: [0, 0.8, 1, 0.2] },
  mtg: { name: [0, 0, 1, 0.22], num: [0, 0.8, 1, 0.2] },
  yugioh: { name: [0, 0, 1, 0.2], num: [0.15, 0.6, 0.85, 0.25] },
};

// Recadre et agrandit une bande, puis applique un traitement :
//  'raw'   couleur telle quelle
//  'gray'  niveaux de gris + contraste robuste (percentiles 2 % / 98 %)
//  'adapt' seuillage adaptatif (Bradley) : texte noir sur blanc même sur fond chargé / reflet
//  invert  négatif, pour un texte clair sur fond foncé
function prep(src, [fx, fy, fw, fh], { width = 1400, mode = 'gray', invert = false } = {}) {
  const sx = fx * src.width, sy = fy * src.height, sw = fw * src.width, sh = fh * src.height;
  const k = Math.max(0.5, Math.min(4, width / sw));
  const W = Math.round(sw * k), H = Math.round(sh * k);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, W, H);
  if (mode === 'raw') return c;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const n = W * H;
  const gray = new Float64Array(n);
  for (let i = 0, p = 0; p < n; i += 4, p++) gray[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  if (invert) for (let p = 0; p < n; p++) gray[p] = 255 - gray[p];
  const put = (p, v) => { const i = p * 4; d[i] = d[i + 1] = d[i + 2] = v; };
  if (mode === 'adapt') {
    const S = new Float64Array((W + 1) * (H + 1)); // image intégrale
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) { row += gray[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; }
    }
    const r = Math.max(8, Math.round(W / 24)), T = 0.15;
    for (let y = 0; y < H; y++) {
      const y1 = Math.max(0, y - r), y2 = Math.min(H - 1, y + r);
      for (let x = 0; x < W; x++) {
        const x1 = Math.max(0, x - r), x2 = Math.min(W - 1, x + r);
        const cnt = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum = S[(y2 + 1) * (W + 1) + x2 + 1] - S[y1 * (W + 1) + x2 + 1] - S[(y2 + 1) * (W + 1) + x1] + S[y1 * (W + 1) + x1];
        put(y * W + x, gray[y * W + x] * cnt < sum * (1 - T) ? 0 : 255);
      }
    }
  } else {
    const hist = new Uint32Array(256);
    for (let p = 0; p < n; p++) hist[gray[p] | 0]++;
    let lo = 0, hi = 255, acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.02) { lo = v; break; } }
    acc = 0;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= n * 0.02) { hi = v; break; } }
    const range = Math.max(1, hi - lo);
    for (let p = 0; p < n; p++) put(p, Math.max(0, Math.min(255, ((gray[p] - lo) / range) * 255)));
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

const fold = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
const STOP = new Set(('PV HP PS BASE BASIC BASIQUE STAGE NIVEAU NIV LV LEVEL EVOLUTION EVOLUE EVOLVES FROM TRAINER DRESSEUR '
  + 'ITEM OBJET SUPPORTER STADE STADIUM ENERGY ENERGIE POKEMON TOOL OUTIL VMAX VSTAR GX EX TAG TEAM ILLUS ILLUSTRATION '
  + 'ATTAQUE TALENT CAPACITE ABILITY POUVOIR FAIBLESSE RESISTANCE RETRAITE WEAKNESS RESISTANCE RETREAT DE DU DES LA LE LES '
  + 'THE OF AND ET UN UNE CREATURE INSTANT SORCERY RITUEL EPHEMERE ENCHANTMENT ARTIFACT LAND TERRAIN MONSTER MONSTRE SPELL TRAP '
  + 'MAGIE PIEGE EFFECT EFFET CARD CARTE').split(' '));

// Mots lisibles de la bande du haut (filtrés), du plus gros au plus petit
function nameWords(data) {
  const words = (data?.words || []).map(w => {
    let t = String(w.text || '').replace(/[^A-Za-zÀ-ÿ'’\-.]/g, '').replace(/^[-.'’]+|[-.'’]+$/g, '');
    t = t.replace(/[-–](ex|gx|v|vmax|vstar)$/i, '');
    const letters = t.replace(/[^A-Za-zÀ-ÿ]/g, '');
    return { t, letters, h: w.bbox.y1 - w.bbox.y0, conf: w.confidence };
  }).filter(w => w.letters.length >= 3 && w.conf >= 15 && !STOP.has(fold(w.letters))
    // un mot plausible a des voyelles et pas trop de majuscules au milieu
    && /[aeiouyàâäéèêëîïôöùûü]/i.test(w.letters) && !/[a-zà-ÿ][A-Z]{2,}/.test(w.t));
  return words.map(w => ({ t: w.t, key: fold(w.t), score: w.h * (0.5 + w.conf / 200) * (w.letters.length >= 4 ? 1 : 0.6) }));
}

function parseNumber(text, game) {
  const raw = String(text || '');
  if (game === 'yugioh') {
    const m = raw.toUpperCase().replace(/\s+/g, ' ').match(/([A-Z0-9]{3,4})\s?-\s?([A-Z]{2})?\s?([0-9O]{3})/);
    return m ? { number: `${m[1]}-${m[2] || ''}${m[3].replace(/O/g, '0')}` } : {};
  }
  // variantes de lecture : O→0 puis I/l→1
  const variants = [raw.replace(/[Oo]/g, '0'), raw.replace(/[Oo]/g, '0').replace(/[Il]/g, '1')];
  for (const t of variants) {
    const sp = t.match(/((?:TG|GG|SV|RC)?\d{1,3})\s{0,2}[\/\\|]\s{0,2}((?:TG|GG|SV|RC)?\d{2,3})/i);
    if (sp) return { number: sp[1].toUpperCase(), total: sp[2].replace(/\D/g, '') };
  }
  // promos sans total : « MEP FR 117 », « SVP 044 », « SWSH123 »…
  if (game === 'pokemon') {
    const promo = variants.map(parsePromo).find(Boolean);
    if (promo) return { number: /^\d/.test(promo.number) ? `${promo.setId.toUpperCase()} ${promo.number}` : promo.number };
  }
  if (game === 'mtg') {
    const lone = variants[0].match(/\b(\d{1,4})\b/);
    if (lone) return { number: lone[1] };
  }
  return {};
}

const small = c => { const k = Math.min(1, 700 / c.width); const o = document.createElement('canvas'); o.width = c.width * k; o.height = c.height * k; o.getContext('2d').drawImage(c, 0, 0, o.width, o.height); return o.toDataURL('image/jpeg', 0.7); };

export { prep as _prep }; // pour le banc d'essai (test/ocr-sim.js)
// Passes retenues après comparatif sur photos simulées (voir test/ocr-sim.js) :
// le nom ressort selon les cartes avec l'une OU l'autre, on combine donc les trois.
const NAME_PASSES = [{ mode: 'adapt', psm: '6' }, { mode: 'adapt', psm: '11' }, { mode: 'raw', psm: '11' }];
// Numéro : lecture restreinte aux chiffres et « / » (bien plus fiable sur ce petit texte)
const NUM_PASSES = [{ mode: 'gray', psm: '11', digits: true }, { mode: 'adapt', psm: '11', digits: true }, { mode: 'gray', psm: '11' }];

// ------------------------------------------------------------------ lecture sur une carte redressée
// La carte étant droite et bien cadrée, chaque texte est à une place connue : zones petites, très agrandies.
const ZONES = {
  pokemon: {
    name: [0.02, 0.012, 0.96, 0.115],
    nums: [[0.02, 0.925, 0.5, 0.06], [0.5, 0.925, 0.48, 0.06], [0, 0.88, 1, 0.12]],
  },
  yugioh: {
    name: [0.045, 0.028, 0.79, 0.08],
    pass: [[0.015, 0.95, 0.3, 0.045], [0, 0.93, 0.42, 0.07]],
    codes: [[0.5, 0.705, 0.46, 0.045], [0.4, 0.69, 0.6, 0.08], [0, 0.9, 0.6, 0.06]], // 3e : cartes Pendule
  },
};

const TO_DIGIT = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', G: '6', B: '8' };
const LOOKALIKE = { O: '0', 0: 'O', I: '1', 1: 'I', S: '5', 5: 'S', B: '8', 8: 'B', Z: '2', 2: 'Z', G: '6', 6: 'G' };

// Codes Yu-Gi-Oh! plausibles dans un texte. Seuls les codes qui existent vraiment sont gardés,
// en essayant les confusions classiques (O/0, I/1, S/5, B/8…)
export function ygoCodes(text, cat) {
  const out = new Set();
  const raw = String(text || '').toUpperCase().replace(/[–—_~=.]/g, '-').replace(/\s*-\s*/g, '-');
  for (const m of raw.matchAll(/([A-Z0-9]{2,5})-([A-Z0-9]{3,6})/g)) {
    const tails = new Set([m[2], m[2].slice(0, 5)]);
    for (const tail of tails) {
      const k = tail.length - 3;
      const fixed = tail.slice(0, Math.max(0, k)) + [...tail.slice(Math.max(0, k))].map(c => TO_DIGIT[c] || c).join('');
      const prefixes = new Set([m[1], m[1].slice(1)]);
      for (const p of [...prefixes]) for (let i = 0; i < p.length; i++) if (LOOKALIKE[p[i]]) prefixes.add(p.slice(0, i) + LOOKALIKE[p[i]] + p.slice(i + 1));
      for (const t of [tail, fixed]) for (const p of prefixes) {
        const code = `${p}-${t}`;
        if (parseYgoCode(code) && (!cat || ygoByCode(cat, code).length)) return [code]; // le plus fidèle au texte d'abord
      }
    }
  }
  return [...out];
}
export function ygoPasscodes(text) {
  const out = new Set();
  for (const line of String(text || '').split('\n')) {
    for (const m of line.replace(/\s/g, '').matchAll(/\d{8,10}/g)) for (let i = 0; i + 8 <= m[0].length; i++) out.add(m[0].slice(i, i + 8));
  }
  return [...out];
}

// Renvoie les indices lus : { words, lines, number, total, promoSet, codes, passcodes, name, debug }
// known : identifiant de la carte si son illustration a déjà été reconnue avec certitude
export async function readCard(rect, game, { skipName, known: knownId, cat, onProgress, onStep } = {}) {
  progressCb = onProgress;
  try {
    const worker = await getWorker();
    const Z = ZONES[game];
    const out = { words: [], lines: [], codes: [], passcodes: [], debug: { size: `${rect.width}×${rect.height}`, top: [], bottom: [] } };
    let step = 0;
    const ocr = async (zone, { mode = 'gray', psm = '7', wl = '', width = 1400, where = 'bottom', invert }) => {
      onStep?.(++step);
      await worker.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: wl });
      const img = prep(rect, zone, { width, mode, invert });
      const r = await worker.recognize(img);
      out.debug[where].push({ mode: `${mode}/${psm}${invert ? '/inv' : ''}`, text: r.data.text, img: small(img) });
      return r.data;
    };

    if (game === 'yugioh') {
      // 1) code d'impression : donne la carte ET la série
      for (const [zi, zone] of Z.codes.entries()) {
        for (const o of [{ mode: 'gray' }, { mode: 'adapt' }, { mode: 'gray', invert: true }]) {
          const d = await ocr(zone, { ...o, psm: zi ? '11' : '7', width: zi ? 1500 : 1100 });
          out.codes = ygoCodes(d.text, cat);
          if (knownId && cat) {
            // carte connue : le code doit être une de ses impressions (sinon c'est une erreur de lecture)
            const ok = out.codes.some(c => ygoByCode(cat, c).includes(knownId));
            const near = ok ? null : closestYgoPrint(cat, knownId, d.text);
            if (!ok) out.codes = near ? [near] : [];
          }
          if (out.codes.length) break;
        }
        if (out.codes.length) break;
      }
      // 2) numéro à 8 chiffres, en bas à gauche
      if (!skipName || !out.codes.length) for (const [zi, zone] of Z.pass.entries()) {
        for (const invert of [false, true]) {
          const d = await ocr(zone, { psm: zi ? '11' : '7', wl: '0123456789', width: 900, invert });
          ygoPasscodes(d.text).forEach(p => { if (!out.passcodes.includes(p)) out.passcodes.push(p); });
          if (out.passcodes.some(p => cat?.ids.has(String(+p)))) break;
        }
        if (out.passcodes.length || skipName) break;
      }
      const known = out.passcodes.some(p => cat?.ids.has(String(+p)));
      // 3) nom (souvent en petites capitales, parfois blanc ou doré sur fond foncé)
      if (!skipName && !(known && out.codes.length)) {
        for (const o of [{ mode: 'gray' }, { mode: 'gray', invert: true }, { mode: 'adapt' }, { mode: 'adapt', invert: true }]) {
          const d = await ocr(Z.name, { ...o, width: 1200, where: 'top' });
          const line = d.text.replace(/[^A-Za-zÀ-ÿ0-9'’\-.:,!&/ ]/g, ' ').replace(/\s+/g, ' ').trim();
          if (line.replace(/[^A-Za-zÀ-ÿ]/g, '').length < 3) continue;
          out.lines.push(line);
          if (cat && closestNames(cat, line, { min: 0.84, max: 1 }).length) break;
        }
      }
      out.name = out.lines[0] || '';
      out.number = out.codes[0] || '';
      return out;
    }

    // --- Pokémon : numéro
    const passes = [
      { zone: Z.nums[0], mode: 'gray', psm: '6', wl: '0123456789/' }, { zone: Z.nums[1], mode: 'gray', psm: '6', wl: '0123456789/' },
      { zone: Z.nums[0], mode: 'gray', psm: '11' }, { zone: Z.nums[0], mode: 'gray', psm: '11', invert: true },
      { zone: Z.nums[1], mode: 'adapt', psm: '11' }, { zone: Z.nums[2], mode: 'gray', psm: '11', width: 2200 },
    ];
    const plausible = n => {
      if (!n.number) return false;
      if (!cat || !n.total) return true;
      return Object.values(cat.sets).some(s => s[2] === +n.total); // le total doit être celui d'une vraie série
    };
    for (const { zone, ...o } of passes) {
      const d = await ocr(zone, o);
      const n = parseNumber(d.text, game);
      if (!plausible(n)) continue;
      const promo = parsePromo(n.number);
      Object.assign(out, n, promo ? { number: promo.number, promoSet: promo.setId, label: n.number } : {});
      break;
    }
    // --- nom : on s'arrête dès qu'un vrai nom est reconnu
    if (!skipName) {
      const seen = new Map();
      for (const { mode, psm } of NAME_PASSES) {
        const d = await ocr(Z.name, { mode, psm, width: 1300, where: 'top' });
        for (const w of nameWords(d)) seen.set(w.key, { t: w.t, n: (seen.get(w.key)?.n || 0) + 1, s: Math.max(w.score, seen.get(w.key)?.s || 0) });
        out.words = [...seen.values()].sort((a, b) => b.n - a.n || b.s - a.s).slice(0, 6).map(x => x.t);
        if (cat && out.words.some(w => w.length >= 5 && closestNames(cat, w, { min: 0.88, max: 1 }).length)) break;
      }
    }
    out.name = out.words[0] || '';
    return out;
  } finally {
    progressCb = null;
  }
}

// ------------------------------------------------------------------ ancienne lecture, en secours
// (utilisée seulement si le catalogue de reconnaissance n'a pas pu être téléchargé)
// onStep(i, total) : avancement de la lecture
export async function recognizeCard(canvas, game, onProgress, onStep) {
  progressCb = onProgress;
  try {
    const worker = await getWorker();
    const R = REGIONS[game] || REGIONS.pokemon;
    const steps = NAME_PASSES.length + NUM_PASSES.length;
    let step = 0;
    const debug = { size: `${canvas.width}×${canvas.height}`, top: [], bottom: [] };

    // NOM : plusieurs traitements, on garde les mots lus plusieurs fois et/ou en gros
    const pool = new Map();
    for (const { mode, psm } of NAME_PASSES) {
      onStep?.(++step, steps);
      await worker.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: '' });
      const img = prep(canvas, R.name, { width: 1300, mode });
      const r = await worker.recognize(img);
      debug.top.push({ mode: `${mode}/${psm}`, text: r.data.text, img: small(img) });
      const seenHere = new Set();
      for (const w of nameWords(r.data)) {
        const e = pool.get(w.key) || { t: w.t, n: 0, score: 0 };
        if (!seenHere.has(w.key)) { e.n++; seenHere.add(w.key); }
        e.score = Math.max(e.score, w.score);
        pool.set(w.key, e);
      }
    }
    const candidates = [...pool.values()].sort((a, b) => (b.n - a.n) || (b.score - a.score)).slice(0, 6).map(e => e.t);

    // NUMÉRO : on s'arrête dès qu'un « 051/064 » est lu
    let num = {};
    for (const { mode, psm, digits } of NUM_PASSES) {
      onStep?.(++step, steps);
      const wl = digits && game !== 'yugioh' ? '0123456789/' : '';
      await worker.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: wl });
      const img = prep(canvas, R.num, { width: 2000, mode });
      const r = await worker.recognize(img);
      debug.bottom.push({ mode: `${mode}/${psm}`, text: r.data.text, img: small(img) });
      num = parseNumber(r.data.text, game);
      if (num.number) break;
    }
    return { name: candidates[0] || '', candidates, ...num, debug };
  } finally {
    progressCb = null;
  }
}
