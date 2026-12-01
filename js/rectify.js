// Détection des bords de la carte et redressement (perspective, inclinaison, décalage).
// On sait à peu près où est la carte (le cadre-guide) : on cherche, autour de chacun des 4 côtés,
// les lignes droites les plus nettes, puis la combinaison de 4 lignes qui ressemble le plus à une carte.

// Format des cartes (largeur / hauteur)
export const RATIO = { pokemon: 63 / 88, mtg: 63 / 88, yugioh: 59 / 86 };

const W = 300; // largeur de travail pour la détection

function toPlanes(src) {
  const H = Math.round(src.height * (W / src.width));
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, W, H);
  const d = x.getImageData(0, 0, W, H).data;
  // léger flou 3x3 par canal pour ignorer le grain de la table et de la photo
  const P = [0, 1, 2].map(ch => {
    const a = new Float32Array(W * H), b = new Float32Array(W * H);
    for (let p = 0; p < W * H; p++) a[p] = d[p * 4 + ch];
    for (let y = 1; y < H - 1; y++) for (let i = 1; i < W - 1; i++) {
      const p = y * W + i;
      b[p] = (a[p] * 4 + (a[p - 1] + a[p + 1] + a[p - W] + a[p + W]) * 2
        + a[p - W - 1] + a[p - W + 1] + a[p + W - 1] + a[p + W + 1]) / 16;
    }
    return b;
  });
  // gradients horizontal et vertical : le plus fort des 3 canaux (un bord jaune sur bois clair se voit en bleu)
  const gx = new Float32Array(W * H), gy = new Float32Array(W * H);
  for (let y = 2; y < H - 2; y++) for (let i = 2; i < W - 2; i++) {
    const p = y * W + i;
    let a = 0, b = 0;
    for (const q of P) {
      a = Math.max(a, Math.abs(q[p + 1] - q[p - 1]));
      b = Math.max(b, Math.abs(q[p + W] - q[p - W]));
    }
    gx[p] = Math.min(a, 40); gy[p] = Math.min(b, 40); // plafonné : un bord long et régulier bat un détail très contrasté
  }
  return { gx, gy, H };
}

// Lignes candidates d'un côté. `vertical` : côté gauche/droit. Renvoie [{ a, b, s }] :
// position de la ligne au début (a) et à la fin (b) du côté, et netteté moyenne s.
function sideLines(map, H, vertical, t0, t1, lo, hi, maxSlope) {
  const N = 48, out = [];
  const limit = (vertical ? W : H) - 3;
  lo = Math.max(2, Math.round(lo)); hi = Math.min(limit, Math.round(hi));
  const maxD = Math.round((t1 - t0) * maxSlope);
  for (let a = lo; a <= hi; a++) {
    for (let b = Math.max(lo, a - maxD); b <= Math.min(hi, a + maxD); b++) {
      let s = 0, strong = 0;
      for (let i = 0; i < N; i++) {
        const f = (i + 0.5) / N;
        const t = Math.round(t0 + (t1 - t0) * f), u = Math.round(a + (b - a) * f);
        const g = vertical ? map[t * W + u] : map[u * W + t];
        s += g;
        if (g > 5) strong++;
      }
      // continuité : un vrai bord est visible sur presque toute sa longueur
      out.push({ a, b, s: (s / N) * (strong / N) });
    }
  }
  out.sort((x, y) => y.s - x.s);
  const keep = [];
  for (const l of out) {
    if (l.s < 1.2 || keep.length >= 7) break;
    if (keep.every(k => Math.abs(k.a - l.a) + Math.abs(k.b - l.b) > 5)) keep.push(l);
  }
  return keep;
}

// Intersection d'une ligne « verticale » x = v(y) et d'une « horizontale » y = h(x)
function cross(v, h, y0, y1, x0, x1) {
  const mv = (v.b - v.a) / (y1 - y0), mh = (h.b - h.a) / (x1 - x0);
  // x = v.a + mv (y - y0) ; y = h.a + mh (x - x0)
  const y = (h.a + mh * (v.a - mv * y0 - x0)) / (1 - mh * mv);
  return [v.a + mv * (y - y0), y];
}
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

// Renvoie jusqu'à `max` quadrilatères probables [hg, hd, bd, bg] en fractions de l'image, du meilleur au moins bon.
// margin : marge autour du cadre-guide dans l'image ; slack : écart toléré (fraction de la largeur)
export function findQuads(src, game, { margin = 0.1, slack = 0.15, max = 4 } = {}) {
  const ratio = RATIO[game] || RATIO.pokemon;
  const { gx, gy, H } = toPlanes(src);
  const f = margin / (1 + 2 * margin);
  const L = W * f, R = W * (1 - f), T = H * f, B = H * (1 - f);
  const d = W * slack;
  const ty0 = T + (B - T) * 0.12, ty1 = B - (B - T) * 0.12;
  const tx0 = L + (R - L) * 0.12, tx1 = R - (R - L) * 0.12;
  const slope = 0.15;
  const left = sideLines(gx, H, true, ty0, ty1, L - d, L + d, slope);
  const right = sideLines(gx, H, true, ty0, ty1, R - d, R + d, slope);
  const top = sideLines(gy, H, false, tx0, tx1, T - d, T + d, slope);
  const bottom = sideLines(gy, H, false, tx0, tx1, B - d, B + d, slope);
  const quads = [];
  for (const l of left) for (const r of right) for (const t of top) for (const b of bottom) {
    const q = [cross(l, t, ty0, ty1, tx0, tx1), cross(r, t, ty0, ty1, tx0, tx1),
      cross(r, b, ty0, ty1, tx0, tx1), cross(l, b, ty0, ty1, tx0, tx1)];
    const wt = dist(q[0], q[1]), wb = dist(q[3], q[2]), hl = dist(q[0], q[3]), hr = dist(q[1], q[2]);
    const w = (wt + wb) / 2, h = (hl + hr) / 2;
    if (w < W * 0.5 || h < H * 0.5) continue;
    const shape = Math.abs(Math.log(w / h / ratio));                       // proportions d'une carte
    const skew = Math.abs(Math.log(wt / wb)) + Math.abs(Math.log(hl / hr)); // perspective modérée
    if (shape > 0.09 || skew > 0.22) continue;
    // à netteté égale, on préfère le contour extérieur au cadre imprimé à l'intérieur de la carte
    const area = (w * h) / ((R - L) * (B - T));
    const score = (Math.sqrt(l.s) + Math.sqrt(r.s) + Math.sqrt(t.s) + Math.sqrt(b.s)) / 4
      * Math.exp(-shape * 9) * Math.exp(-skew * 3) * Math.min(1.15, area) ** 1.2;
    quads.push({ score, q: q.map(([x, y]) => [x / W, y / H]) });
  }
  quads.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const c of quads) {
    if (keep.length >= max) break;
    if (keep.every(k => Math.max(...k.q.map((p, i) => dist(p, c.q[i]))) > 0.025)) keep.push(c);
  }
  return keep;
}

// Coefficients de la projection (carré unité → quadrilatère)
function homography([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
}

// Quadrilatère (en fractions) correspondant au cadre-guide, quand aucun bord n'est trouvé
export function guideQuad(margin = 0.1) {
  const f = margin / (1 + 2 * margin);
  return [[f, f], [1 - f, f], [1 - f, 1 - f], [f, 1 - f]];
}

// Agrandit ou réduit un quadrilatère autour de son centre, avec décalage
export function scaleQuad(q, k, ox = 0, oy = 0) {
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const w = q[1][0] - q[0][0], h = q[3][1] - q[0][1];
  return q.map(([x, y]) => [cx + (x - cx) * k + ox * w, cy + (y - cy) * k + oy * h]);
}

let cacheSrc = null, cacheData = null;
function pixels(src) {
  if (cacheSrc !== src) {
    cacheData = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, src.width, src.height);
    cacheSrc = src;
  }
  return cacheData;
}
export function releasePixels() { cacheSrc = cacheData = null; }

// Image redressée : le quadrilatère devient un rectangle de `width` pixels de large
export function warp(src, quad, game, width) {
  const w = Math.round(width), h = Math.round(width / (RATIO[game] || RATIO.pokemon));
  const img = pixels(src), D = img.data, sw = img.width, sh = img.height;
  const [a, b, c, d, e, f, g, i] = homography(quad.map(([x, y]) => [x * sw, y * sh]));
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  const O = ctx.createImageData(w, h), o = O.data;
  let k = 0;
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++, k += 4) {
      const u = (x + 0.5) / w, z = g * u + i * v + 1;
      let X = (a * u + b * v + c) / z - 0.5, Y = (d * u + e * v + f) / z - 0.5;
      X = X < 0 ? 0 : X > sw - 1.001 ? sw - 1.001 : X;
      Y = Y < 0 ? 0 : Y > sh - 1.001 ? sh - 1.001 : Y;
      const xi = X | 0, yi = Y | 0, fx = X - xi, fy = Y - yi;
      const p = (yi * sw + xi) * 4, r = p + sw * 4;
      for (let ch = 0; ch < 3; ch++) {
        o[k + ch] = (D[p + ch] * (1 - fx) + D[p + 4 + ch] * fx) * (1 - fy) + (D[r + ch] * (1 - fx) + D[r + 4 + ch] * fx) * fy;
      }
      o[k + 3] = 255;
    }
  }
  ctx.putImageData(O, 0, 0);
  return out;
}
