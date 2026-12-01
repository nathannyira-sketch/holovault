// Comparaison de textes tolérante (accents, majuscules, lettres mal lues)
export const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[‐-―]/g, '-').replace(/[’‘]/g, "'").replace(/œ/g, 'oe').trim();

// Levenshtein normalisé (0 = rien en commun, 1 = identique) sur des chaînes déjà « pliées »
let prev = new Uint16Array(64), cur = new Uint16Array(64);
export function levSim(a, b) {
  const m = a.length, n = b.length;
  if (!m || !n) return 0;
  if (a === b) return 1;
  if (n + 1 > prev.length) { prev = new Uint16Array(n + 32); cur = new Uint16Array(n + 32); }
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    const c = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      let v = prev[j - 1] + (c === b.charCodeAt(j - 1) ? 0 : 1);
      if (prev[j] + 1 < v) v = prev[j] + 1;
      if (cur[j - 1] + 1 < v) v = cur[j - 1] + 1;
      cur[j] = v;
    }
    const t = prev; prev = cur; cur = t;
  }
  return 1 - prev[n] / Math.max(m, n);
}
