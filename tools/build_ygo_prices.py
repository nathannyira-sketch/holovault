#!/usr/bin/env python3
"""Construit data/index-ygoprices.json : prix TCGplayer de chaque version Yu-Gi-Oh! (serie + code + rarete).

YGOPRODeck (utilise par l'appli) n'a qu'un prix Cardmarket par carte, toutes raretes confondues.
TCGCSV (copie quotidienne de TCGplayer, sans CORS) a un produit par rarete : on relie les deux ici.

Format : {"updated", "rarities": [...], "sets": {serie: {code: [[rarete, marche, bas, produit, edition, autre], ...]}}}
  marche : prix du marche en dollars, null si aucune vente recente (une annonce seule n'est pas un prix)
  edition : 'U' illimitee, '1' 1re edition, 'L' limitee ; si plusieurs existent, l'illimitee est retenue
  autre : prix le plus haut si plusieurs illustrations partagent ce code et cette rarete (le plus bas est retenu)
Aucune dependance. Usage : python tools/build_ygo_prices.py
"""
import collections
import concurrent.futures as cf
import difflib
import hashlib
import json
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'data'
CSV = 'https://tcgcsv.com/tcgplayer/2'
YGO = 'https://db.ygoprodeck.com/api/v7'
UA = {'User-Agent': 'HoloVault/1.0', 'Accept': '*/*'}
EXT = 'Ultra Rare (Extended Art)'


def get(url, tries=4):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):  # groupe sans produit
                return None
            if i == tries - 1:
                raise
        except Exception:
            if i == tries - 1:
                raise
        time.sleep(2 * (i + 1))


def fold(s):
    s = unicodedata.normalize('NFD', s or '')
    s = ''.join(c for c in s if not unicodedata.combining(c)).lower()
    return ' '.join(re.sub(r'[^a-z0-9]+', ' ', s).split())


def words(s):
    return set(fold(s).split())


ALIAS = {
    'common short print': 'common', 'short print': 'common', 'super short print': 'common', 'normal rare': 'common',
    'prismatic ultimate rare': 'ultimate rare', 'prismatic collector s rare': 'collector s rare',
    'duel terminal technology common': 'duel terminal normal parallel rare',
    'duel terminal technology ultra rare': 'duel terminal ultra parallel rare',
    'ultra pharaoh s rare': 'ultra rare pharaoh s rare',
    'starfoil': 'starfoil rare', 'extra secret': 'extra secret rare', 'ghost gold rare': 'ghost gold rare',
}


def canon(r):
    k = fold(r)
    return ALIAS.get(k, k)


# Mentions recopiees par erreur comme raretes dans la source (« New », « Reprint », « 2 »...)
BOGUS = re.compile(r'^(new|new artwork|reprint|\d+|force-.*|(european|oceanian).*debut)$', re.I)


def base_name(name):
    return fold(re.sub(r'\([^)]*\)', ' ', name))


def same_name(product, card):
    a, b = base_name(product), fold(card)
    # certains noms de carte contiennent de vraies parentheses
    return a == b or b in fold(product) or difflib.SequenceMatcher(None, a, base_name(card)).ratio() > 0.72


def price_of(rows):
    """Choisit l'edition : illimitee, sinon 1re edition, sinon limitee."""
    for label, tag in (('Unlimited', 'U'), ('1st Edition', '1'), ('Limited', 'L'), ('Normal', '')):
        for r in rows:
            if r['subTypeName'] == label and (r['marketPrice'] or r['lowPrice']):
                return r, tag
    return (rows[0], '') if rows else (None, '')


def rnd(v):
    if not v:
        return None
    return round(v, 2) if v < 10 else round(v, 1) if v < 100 else round(v)


def fetch_group(g):
    gid = g['groupId']
    products = (get(f'{CSV}/{gid}/products') or {}).get('results') or []
    prices = (get(f'{CSV}/{gid}/prices') or {}).get('results') or []
    by_id = collections.defaultdict(list)
    for p in prices:
        by_id[p['productId']].append(p)
    out = []
    for p in products:
        ext = {x['name']: x['value'] for x in p.get('extendedData') or []}
        code, rarity = (ext.get('Number') or '').strip().upper(), (ext.get('Rarity') or '').strip()
        if not code or '-' not in code:
            continue
        row, tag = price_of(by_id[p['productId']])
        out.append({
            'code': code, 'rarity': rarity, 'name': p['name'], 'id': p['productId'], 'ed': tag,
            'ext': 'extended art' in p['name'].lower(),
            'm': rnd(row and row['marketPrice']), 'low': rnd(row and row['lowPrice']),
        })
    return g, out


def main():
    groups = get(f'{CSV}/groups')['results']
    cards = get(f'{YGO}/cardinfo.php')['data']
    print(f'{len(groups)} groupes TCGplayer, {len(cards)} cartes YGOPRODeck', flush=True)

    by_code = collections.defaultdict(lambda: collections.defaultdict(list))  # code -> groupe -> produits
    names = {}
    with cf.ThreadPoolExecutor(4) as pool:
        for g, products in pool.map(fetch_group, groups):
            names[g['groupId']] = g['name']
            for p in products:
                by_code[p['code']][g['groupId']].append(p)
    total = sum(len(l) for d in by_code.values() for l in d.values())
    print(f'{total} produits avec un code', flush=True)
    if total < 20000:
        sys.exit('Trop peu de produits : fichier precedent conserve')

    # Versions de YGOPRODeck : serie -> code -> raretes
    sets = collections.defaultdict(lambda: collections.defaultdict(lambda: {'names': set(), 'r': set(), 'set_price': {}}))
    sets_of_code = collections.defaultdict(set)
    for c in cards:
        for s in c.get('card_sets') or []:
            code = s['set_code'].strip().upper()
            e = sets[s['set_name']][code]
            e['names'].add(c['name'])
            e['r'].add(s['set_rarity'] or '')
            e['set_price'][s['set_rarity'] or ''] = float(s.get('set_price') or 0)
            sets_of_code[code].add(s['set_name'])

    rarities, r_index = [], {}

    def rid(r):
        if r not in r_index:
            r_index[r] = len(rarities)
            rarities.append(r)
        return r_index[r]

    def entry(rarity, found):
        priced = sorted((p for p in found if p['m']), key=lambda p: p['m'])
        p = priced[0] if priced else found[0]
        e = [rid(rarity), p['m'], p['low'], p['id'], p['ed']]
        if len(priced) > 1 and priced[-1]['m'] > p['m']:
            e.append(priced[-1]['m'])
        return e

    stats, missing, wrong, no_group, ratios, ext_by_set = collections.Counter(), collections.Counter(), [], collections.Counter(), [], collections.Counter()
    result = {}
    for set_name, codes in sorted(sets.items()):
        out, w = {}, words(set_name)
        for code, e in sorted(codes.items()):
            cand = by_code.get(code)
            real = [r for r in e['r'] if not BOGUS.match(r)]
            stats['versions'] += len(real)
            if not cand:
                no_group[set_name] += len(real)
                continue
            score = {gid: len(w & words(names[gid])) / max(1, len(w | words(names[gid]))) for gid in cand}
            gid = max(score, key=score.get)
            # plusieurs series partagent ce code (reedition) : il faut que le nom corresponde vraiment
            if len(sets_of_code[code]) > 1 and score[gid] < 0.5:
                stats['reedition ecartee'] += len(real)
                continue
            products = [p for p in cand[gid] if any(same_name(p['name'], n) for n in e['names'])]
            if not products:
                wrong.append(f'{code} : {sorted(e["names"])[0]} / {cand[gid][0]["name"]}')
                stats['nom different'] += len(real)
                continue
            plain, ext = [p for p in products if not p['ext']], [p for p in products if p['ext']]
            rows, used = [], set()
            for r in sorted(real):
                found = [p for p in plain if canon(p['rarity']) == canon(r)]
                if not found and len(real) == 1 and len({canon(p['rarity']) for p in plain}) == 1:
                    found = plain  # une seule rarete des deux cotes : seul le nom differe
                    stats['rarete unique'] += 1
                if not found:
                    missing[(r, ' / '.join(sorted({p['rarity'] for p in plain})))] += 1
                    continue
                stats['reliees'] += 1
                rows.append(entry(r, found))
                used.add(canon(r))
                stats['avec prix'] += 1 if rows[-1][1] else 0
                stats['plusieurs illustrations'] += 1 if len(rows[-1]) > 5 else 0
                if rows[-1][1] and e['set_price'].get(r):
                    ratios.append(e['set_price'][r] / rows[-1][1])
            if ext:
                rows.append(entry(EXT, ext))
                ext_by_set[set_name] += 1
            if rows:
                out[code] = rows
        if out:
            result[set_name] = out

    print(dict(stats))
    print('Raretes sans correspondance :')
    for (r, t), n in missing.most_common(45):
        print(f'   {n:5} {r!r} / TCGplayer : {t}')
    print('Series sans produit (versions) :', no_group.most_common(25))
    print('Extended Art :', dict(ext_by_set))
    print('Noms differents :', len(wrong), wrong[:25])
    if ratios:
        ratios.sort()
        near = sum(1 for x in ratios if 0.5 <= x <= 2) / len(ratios)
        print(f'set_price / marche : {len(ratios)} comparaisons, mediane {ratios[len(ratios) // 2]:.2f}, entre x0,5 et x2 : {near:.0%}')
    if stats['reliees'] < 0.6 * stats['versions']:
        sys.exit('Trop peu de versions reliees : fichier precedent conserve')

    enc = lambda v: json.dumps(v, ensure_ascii=False, separators=(',', ':'))
    body = f'"rarities":{enc(rarities)},\n"sets":{{\n' + ',\n'.join(f'{enc(k)}:{enc(v)}' for k, v in result.items()) + '\n}}\n'
    digest = hashlib.sha1(body.encode()).hexdigest()[:12]
    mf = DATA / 'index-meta.json'
    meta = json.loads(mf.read_text('utf-8')) if mf.exists() else {}
    if meta.get('ygoprices') == digest:
        print('Prix inchanges')
        return
    text = f'{{"updated":"{datetime.now(timezone.utc):%Y-%m-%d}",\n' + body
    json.loads(text)
    (DATA / 'index-ygoprices.json').write_text(text, 'utf-8', newline='\n')
    meta['ygoprices'] = digest
    mf.write_text(json.dumps(meta, sort_keys=True) + '\n', 'utf-8', newline='\n')
    print(f'OK : {len(result)} series, {len(text) // 1024} Ko')


if __name__ == '__main__':
    main()
