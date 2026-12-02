#!/usr/bin/env python3
"""Repere les reeditions Pokemon : meme carte (meme illustration) parue dans plusieurs series.

Entree : le catalogue de reconnaissance (data/index-pokemon.json/.bin, une empreinte visuelle par carte).
Deux cartes sont la meme illustration si elles ont le meme nom, sont dans deux series differentes, et :
  - Pokemon : meme illustrateur, memes attaques et empreintes ressemblantes ;
  - Dresseur / Energie (texte identique d'une carte a l'autre) : meme illustrateur et empreintes quasi identiques ;
  - carte sans fiche detaillee (catalogue complementaire) : empreintes quasi identiques.
Les collections classiques (data/extras.json, « classic ») sont ajoutees telles quelles.

Sortie : data/index-reprints.json  {"groups": [[id, ...], ...], "years": {serie: annee}}
  chaque groupe est trie de la plus ancienne a la plus recente : le premier est l'originale.
Cache (non lu par l'appli) : data/reprint-cache.json  fiches deja consultees (illustrateur, categorie, attaques).
Usage : python tools/build_reprints.py      (dependance : numpy)
"""
import collections
import concurrent.futures as cf
import hashlib
import json
import random
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'data'
DEX = 'https://api.tcgdex.net/v2'
UA = {'User-Agent': 'HoloVault/1.0', 'Accept': '*/*'}
LUMA = 10 * 14                     # doit correspondre a SPEC['pokemon'] (js/catalog.js)
WL, WC = 0.65, 0.35                # poids de la luminance et de la couleur (js/identify.js)
CANDIDATE, POKEMON, TEXTUAL, BLIND = 0.72, 0.78, 0.92, 0.93


def get(url, tries=4):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code in (400, 404):
                return None
            if i == tries - 1:
                raise
        except Exception:
            if i == tries - 1:
                raise
        time.sleep(1.5 * (i + 1))


def fold(s):
    s = unicodedata.normalize('NFD', s or '')
    return re.sub(r'[^a-z0-9]+', '', ''.join(c for c in s if not unicodedata.combining(c)).lower())


def set_of(row):
    return row[5] if len(row) > 5 else row[0].rsplit('-', 1)[0]


def main():
    d = json.loads((DATA / 'index-pokemon.json').read_text('utf-8'))
    raw = np.frombuffer((DATA / 'index-pokemon.bin').read_bytes(), dtype=np.uint8)
    size, rows = d['size'], d['rows']
    sig = raw.reshape(len(rows), size).astype(np.float32) - 128
    has = raw.reshape(len(rows), size)[:, 0] != 0          # 0 : pas d'image
    luma, chroma = sig[:, :LUMA], sig[:, LUMA:]
    luma /= np.maximum(np.linalg.norm(luma, axis=1, keepdims=True), 1)
    chroma /= np.maximum(np.linalg.norm(chroma, axis=1, keepdims=True), 1)
    print(f'{len(rows)} cartes, {int(has.sum())} empreintes', flush=True)

    groups = collections.defaultdict(list)
    for i, r in enumerate(rows):
        # Energies : reimprimees a l'identique dans presque toutes les series (et versions dorees trop proches)
        if has[i] and not fold(r[1]).endswith('energy'):
            groups[fold(r[1])].append(i)
    cand = []
    for idx in groups.values():
        if len(idx) < 2:
            continue
        a = np.array(idx)
        s = WL * luma[a] @ luma[a].T + WC * chroma[a] @ chroma[a].T
        for x, y in zip(*np.where(np.triu(s, 1) >= CANDIDATE)):
            i, j = idx[x], idx[y]
            if set_of(rows[i]) != set_of(rows[j]):          # jamais deux cartes de la meme serie
                cand.append((float(s[x, y]), i, j))
    print(f'{len(cand)} paires candidates', flush=True)

    cache_f = DATA / 'reprint-cache.json'
    cache = json.loads(cache_f.read_text('utf-8')) if cache_f.exists() else {}
    need = sorted({rows[k][0] for _, i, j in cand for k in (i, j)} - set(cache))
    need = [i for i in need if not i.startswith('tcgp-')]
    print(f'{len(need)} fiches a consulter', flush=True)

    def detail(cid):
        c = get(f'{DEX}/en/cards/{cid}') or get(f'{DEX}/fr/cards/{cid}')
        if not c:
            return cid, None
        atk = '+'.join(sorted(fold(a.get('name')) for a in c.get('attacks') or []))
        return cid, [c.get('illustrator') or '', c.get('category') or '', atk]

    with cf.ThreadPoolExecutor(16) as pool:
        for n, (cid, v) in enumerate(pool.map(detail, need), 1):
            if v:
                cache[cid] = v
            if n % 2000 == 0:
                print(f'   {n}/{len(need)}', flush=True)

    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)           # enregistre aussi les deux cartes
        if ra != rb:
            parent[rb] = ra

    kept, why = [], collections.Counter()
    for s, i, j in cand:
        a, b = rows[i][0], rows[j][0]
        da, db = cache.get(a), cache.get(b)
        if da and db and da[0] and db[0]:
            if da[0] != db[0]:
                continue
            if da[1] == 'Pokemon':
                # attaques identiques, ou image quasi identique (une meme attaque peut etre nommee autrement d'une fiche a l'autre)
                ok = s >= POKEMON and da[2] == db[2] or s >= BLIND
                reason = 'pokemon'
            else:
                ok = s >= TEXTUAL
                reason = 'dresseur/energie'
        else:
            ok, reason = s >= BLIND, 'sans fiche'
        if ok:
            union(a, b)
            kept.append((s, a, b))
            why[reason] += 1
    extras = json.loads((DATA / 'extras.json').read_text('utf-8'))
    for cid, v in (extras.get('classic') or {}).items():
        if v.get('original'):
            union(v['original'], cid)
            why['collection classique'] += 1
    print('paires retenues :', dict(why), flush=True)

    members = collections.defaultdict(list)
    for x in parent:
        members[find(x)].append(x)
    sets = sorted({s for g in members.values() for s in (x.rsplit('-', 1)[0] if not x.startswith('tcgp-') else None for x in g) if s})
    dates = {}
    for sid in sets:
        info = get(f'{DEX}/en/sets/{sid}') or get(f'{DEX}/fr/sets/{sid}') or {}
        dates[sid] = info.get('releaseDate') or '9999'
    extra_set = {c['id']: c['set'] for c in extras['cards']}
    when = lambda x: dates.get(extra_set.get(x) or x.rsplit('-', 1)[0], '9999')
    out = [sorted(g, key=lambda x: (when(x), x)) for g in members.values() if len(g) > 1]
    out.sort(key=lambda g: g[0])
    sizes = collections.Counter(min(len(g), 10) for g in out)
    print(f'{len(out)} groupes, tailles : {dict(sorted(sizes.items()))} (10 = 10 et plus)', flush=True)
    random.seed(1)
    print('exemples :', [f'{a} / {b} {s:.2f}' for s, a, b in random.sample(kept, min(40, len(kept)))], flush=True)
    for cid in ('sm9-33', '30th-c-008', 'base1-4'):
        print(cid, '->', next((g for g in out if cid in g), None), flush=True)

    cache_f.write_text(json.dumps(cache, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + '\n', 'utf-8', newline='\n')
    years = {s: dates[s][:4] for s in sorted({x.rsplit('-', 1)[0] for g in out for x in g if not x.startswith('tcgp-')}) if dates.get(s, '9999') != '9999'}
    text = '{"years":' + json.dumps(years, separators=(',', ':')) + ',\n"groups":[\n' + ',\n'.join(json.dumps(g) for g in out) + '\n]}\n'
    if len(out) < 100:
        sys.exit('Trop peu de groupes : fichier precedent conserve')
    (DATA / 'index-reprints.json').write_text(text, 'utf-8', newline='\n')
    mf = DATA / 'index-meta.json'
    meta = json.loads(mf.read_text('utf-8')) if mf.exists() else {}
    meta['reprints'] = hashlib.sha1(text.encode()).hexdigest()[:12]
    mf.write_text(json.dumps(meta, sort_keys=True) + '\n', 'utf-8', newline='\n')
    print(f'OK : {len(out)} groupes, {len(text) // 1024} Ko', flush=True)


if __name__ == '__main__':
    main()
