#!/usr/bin/env python3
"""Construit le catalogue de reconnaissance utilise par le scanner (js/identify.js).

Pour chaque jeu :
  data/index-<jeu>.json : noms FR/EN, series, codes d'impression
  data/index-<jeu>.bin  : une petite empreinte visuelle par image (octets)
  data/index-meta.json  : version de chaque catalogue (pour le cache du telephone)

Le travail est incremental : les images deja traitees ne sont jamais retelechargees, et l'ordre
des lignes ne change pas (les nouvelles sont ajoutees a la fin).
Usage : python tools/build_index.py [pokemon] [yugioh]      (dependances : pillow, numpy)
"""
import concurrent.futures as cf
import hashlib
import io
import json
import re
import sys
import threading
import time
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'data'
DEX = 'https://api.tcgdex.net/v2'
YGO = 'https://db.ygoprodeck.com/api/v7'
UA = {'User-Agent': 'HoloVault/1.0', 'Accept': '*/*'}

# Doit rester identique a SPEC dans js/identify.js : zone utile [x, y, l, h], grille luminance, grille couleur
SPEC = {
    'pokemon': {'zone': (0.05, 0.04, 0.90, 0.92), 'luma': (10, 14), 'chroma': (5, 7)},
    'yugioh': {'zone': (0.125, 0.188, 0.75, 0.508), 'luma': (12, 12), 'chroma': (6, 6)},
}


def sig_size(game):
    s = SPEC[game]
    return s['luma'][0] * s['luma'][1] + 2 * s['chroma'][0] * s['chroma'][1]


def get(url, tries=4, timeout=120):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (400, 404):
                return None
            if i == tries - 1:
                raise
        except Exception:
            if i == tries - 1:
                raise
        time.sleep(1.5 * (i + 1))


def get_json(url):
    b = get(url)
    return json.loads(b) if b else None


def quantize(a, scale):
    return np.clip(np.round(a / scale * 127 / 2.5 + 128), 1, 255).astype(np.uint8)


def signature(img, game):
    """Empreinte : luminance et couleur en basse resolution, independantes de l'eclairage moyen."""
    s = SPEC[game]
    im = img.convert('RGB')
    w, h = im.size
    x, y, zw, zh = s['zone']
    box = (x * w, y * h, (x + zw) * w, (y + zh) * h)

    def grid(size):
        return np.asarray(im.resize(size, Image.BOX, box=box), dtype=np.float64)

    a = grid(s['luma'])
    luma = a @ np.array([0.299, 0.587, 0.114])
    luma = luma - luma.mean()
    b = grid(s['chroma'])
    yb = b @ np.array([0.299, 0.587, 0.114])
    cb, cr = b[:, :, 2] - yb, b[:, :, 0] - yb
    cb, cr = cb - cb.mean(), cr - cr.mean()
    cs = max(6.0, float(np.sqrt((cb ** 2 + cr ** 2).mean() / 2)))
    return np.concatenate([
        quantize(luma, max(6.0, float(luma.std()))).ravel(),
        quantize(cb, cs).ravel(), quantize(cr, cs).ravel(),
    ]).tobytes()


class Limiter:
    """Au plus `rate` requetes par seconde, tous fils confondus."""

    def __init__(self, rate):
        self.gap, self.next, self.lock = 1.0 / rate, 0.0, threading.Lock()

    def wait(self):
        with self.lock:
            now = time.monotonic()
            t = max(now, self.next)
            self.next = t + self.gap
        time.sleep(max(0.0, t - now))


def compute(game, todo, rate, workers):
    """todo : {cle: [urls possibles]} -> {cle: empreinte}"""
    lim, out, done = Limiter(rate), {}, 0

    def one(item):
        key, urls = item
        for u in urls:
            lim.wait()
            try:
                b = get(u, tries=3, timeout=40)
                if b:
                    return key, signature(Image.open(io.BytesIO(b)), game)
            except Exception:
                continue
        return key, None

    with cf.ThreadPoolExecutor(workers) as ex:
        for key, sig in ex.map(one, todo.items()):
            done += 1
            if sig:
                out[key] = sig
            if done % 2000 == 0:
                print(f'  {game}: {done}/{len(todo)} images', flush=True)
    return out


def load_old(game):
    """Anciennes empreintes : {cle de ligne: octets}, et ordre des lignes."""
    jf, bf = DATA / f'index-{game}.json', DATA / f'index-{game}.bin'
    if not jf.exists() or not bf.exists():
        return [], {}
    d = json.loads(jf.read_text('utf-8'))
    n, raw = sig_size(game), bf.read_bytes()
    if d.get('size') != n or d.get('spec') != repr(SPEC[game]):
        return [], {}
    keys = [str(r[0]) for r in d['rows']]
    empty = bytes(n)
    sigs = {k: raw[i * n:(i + 1) * n] for i, k in enumerate(keys) if raw[i * n:(i + 1) * n] != empty}
    return keys, sigs


def dump(game, head, rows, sigs):
    n = sig_size(game)
    enc = lambda v: json.dumps(v, ensure_ascii=False, separators=(',', ':'))
    # une ligne par carte : les mises a jour restent petites dans l'historique Git
    parts = [f'{enc(k)}:{enc(v)}' for k, v in {'size': n, 'spec': repr(SPEC[game]), **head}.items()]
    text = '{' + ',\n'.join(parts) + ',\n"rows":[\n' + ',\n'.join(enc(r) for r in rows) + '\n]}\n'
    blob = b''.join(sigs.get(str(r[0]), bytes(n)) for r in rows)
    (DATA / f'index-{game}.json').write_text(text, 'utf-8', newline='\n')
    (DATA / f'index-{game}.bin').write_bytes(blob)
    mf = DATA / 'index-meta.json'
    meta = json.loads(mf.read_text('utf-8')) if mf.exists() else {}
    meta[game] = hashlib.sha1(text.encode() + blob).hexdigest()[:12]
    mf.write_text(json.dumps(meta, sort_keys=True) + '\n', 'utf-8', newline='\n')
    print(f'{game}: {len(rows)} lignes, {sum(1 for r in rows if str(r[0]) in sigs)} empreintes, '
          f'json {len(text) // 1024} Ko, bin {len(blob) // 1024} Ko', flush=True)


def ordered(keys_old, current):
    """Ordre stable : anciennes lignes encore valides, puis nouvelles."""
    kept = [k for k in keys_old if k in current]
    seen = set(kept)
    return kept + [k for k in current if k not in seen]


# ------------------------------------------------------------------ Pokemon
def build_pokemon():
    series = get_json(f'{DEX}/en/series')
    serie_of = {}
    for s in series:
        for x in (get_json(f'{DEX}/en/series/{s["id"]}') or {}).get('sets', []):
            serie_of[x['id']] = s['id']
    sets_en = {s['id']: s for s in get_json(f'{DEX}/en/sets')}
    sets_fr = {s['id']: s for s in get_json(f'{DEX}/fr/sets')}
    en = {c['id']: c for c in get_json(f'{DEX}/en/cards')}
    fr = {c['id']: c for c in get_json(f'{DEX}/fr/cards')}
    if len(en) < 15000 or len(fr) < 10000:
        raise SystemExit('liste TCGdex incomplete, abandon')
    extras = json.loads((DATA / 'extras.json').read_text('utf-8'))

    current, urls = {}, {}
    for cid in list(en) + [c for c in fr if c not in en]:
        sid = cid.rsplit('-', 1)[0]
        if serie_of.get(sid) == 'tcgp' or sid not in sets_en and sid not in sets_fr:
            continue
        e, f = en.get(cid), fr.get(cid)
        imgs = [c['image'] for c in (e, f) if c and c.get('image')]
        alt = extras['images'].get(cid)
        # indicateur d'image : 1 = FR, 2 = EN (additionnables), ou identifiant TCGplayer
        flag = (1 if f and f.get('image') else 0) + (2 if e and e.get('image') else 0)
        row = [cid, (e or f)['name'], f['name'] if f and f['name'] != (e or f)['name'] else 0, flag]
        if not f:
            row[2] = -1  # carte inconnue en francais
        if not flag and alt:
            row.append(alt)
            imgs = [None]
            urls[cid] = [f'https://tcgplayer-cdn.tcgplayer.com/product/{alt}_200w.jpg']
        else:
            urls[cid] = [f'{i}/low.jpg' for i in imgs]
        current[cid] = row
    for x in extras['cards']:
        if x.get('official'):
            continue
        # carte du catalogue complementaire : serie et numero explicites
        current[x['id']] = [x['id'], x['en'], x.get('fr') or 0, 0, int(x['id'][5:]), x['set'], x['number'], x.get('label') or '']
        urls[x['id']] = [f'https://tcgplayer-cdn.tcgplayer.com/product/{x["id"][5:]}_200w.jpg']

    keys_old, sigs = load_old('pokemon')
    todo = {k: urls[k] for k in current if k not in sigs and urls[k]}
    print(f'pokemon: {len(current)} cartes, {len(todo)} images a traiter', flush=True)
    sigs.update(compute('pokemon', todo, rate=40, workers=24))
    used = {k.rsplit('-', 1)[0] for k in current} | {r[5] for r in current.values() if len(r) > 5}
    sets = {}
    for sid in sorted(used):
        e, f = sets_en.get(sid), sets_fr.get(sid)
        if e or f:
            sets[sid] = [(f or e)['name'], (e or f)['name'], (e or f)['cardCount']['official'], serie_of.get(sid, 'misc')]
    for s in extras['sets']:
        sets[s['id']] = [s['name'], s['name'], s.get('total') or 0, 'x']
    dump('pokemon', {'sets': sets}, [current[k] for k in ordered(keys_old, current)], sigs)


# ------------------------------------------------------------------ Yu-Gi-Oh!
CODE = re.compile(r'^([A-Z0-9]{2,5})-(?:(EN|FR|DE|IT|SP|ES|PT|AE|EU|JP|KR|[EFGISPA])(?=[A-Z]?\d))?([A-Z]{0,2}\d{1,4}[A-Z]?)$')


def norm_code(code):
    """LDS2-EN015 et LDS2-FR015 -> ('LDS2', '015')"""
    m = CODE.match(code.strip().upper())
    return (m.group(1), m.group(3)) if m else None


def build_yugioh():
    en = get_json(f'{YGO}/cardinfo.php')['data']
    time.sleep(1)
    fr = {c['id']: c['name'] for c in get_json(f'{YGO}/cardinfo.php?language=fr')['data']}
    if len(en) < 10000:
        raise SystemExit('liste YGOPRODeck incomplete, abandon')
    current, names, codes = {}, {}, {}
    for c in en:
        if not c.get('card_images') or c['name'] == '???':
            continue
        f = fr.get(c['id'])
        names[str(c['id'])] = [c['name'], f] if f and f != c['name'] else [c['name']]
        # une ligne par illustration ; l'illustration principale a le meme numero que la carte
        for im in c['card_images']:
            current[str(im['id'])] = [im['id']] if im['id'] == c['id'] else [im['id'], c['id']]
        for s in c.get('card_sets') or []:
            k = norm_code(s['set_code'])
            if k:
                ids = codes.setdefault(k[0], {}).setdefault(k[1], [])
                if c['id'] not in ids:
                    ids.append(c['id'])
    codes = {p: {n: (v[0] if len(v) == 1 else sorted(v)) for n, v in sorted(codes[p].items())} for p in sorted(codes)}

    keys_old, sigs = load_old('yugioh')
    todo = {k: [f'https://images.ygoprodeck.com/images/cards_small/{k}.jpg'] for k in current if k not in sigs}
    print(f'yugioh: {len(names)} cartes, {len(todo)} images a traiter', flush=True)
    sigs.update(compute('yugioh', todo, rate=12, workers=8))  # la limite du site est de 20 par seconde
    dump('yugioh', {'codes': codes, 'names': names}, [current[k] for k in ordered(keys_old, current)], sigs)


if __name__ == '__main__':
    games = sys.argv[1:] or ['pokemon', 'yugioh']
    failed = False
    for g in games:
        t = time.time()
        try:
            {'pokemon': build_pokemon, 'yugioh': build_yugioh}[g]()
        except (Exception, SystemExit) as e:  # un site en panne ne doit pas bloquer l'autre jeu
            print(f'{g}: ECHEC {e!r}', flush=True)
            failed = True
        print(f'{g}: {time.time() - t:.0f} s', flush=True)
    sys.exit(1 if failed and len(games) == 1 else 0)
