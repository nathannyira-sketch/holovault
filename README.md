# HoloVault — scanner & coffre-fort de cartes à collectionner

Application web installable sur téléphone (PWA) : **Pokémon** et **Yu-Gi-Oh!**.
Aucune inscription, aucun serveur : la collection reste **uniquement sur ton téléphone**.

## Fonctionnalités

| | |
|---|---|
| 📷 **Scanner** | Cadre adapté à chaque jeu, conseils en direct (flou, reflet, trop sombre), zoom, mise au point au toucher, flash, import depuis la galerie. |
| 🧠 **Identification** | Meilleure image parmi 5 prises, carte détectée et redressée, illustration comparée à tout le catalogue (20 000 cartes Pokémon, 14 800 illustrations Yu-Gi-Oh!), puis numéro, code ou nom. Fonctionne même si le texte est illisible. Yu-Gi-Oh! : codes français (`LDS2-FR015`) et numéro à 8 chiffres reconnus. |
| 📌 **Série épinglée** | Choisis une série dans le menu et épingle-la : les scans suivants cherchent dedans (idéal pour ranger un booster ou un classeur). Même si le nom est illisible, la photo est comparée à toutes les cartes de la série. |
| 🔎 **Recherche manuelle** | Par nom (FR ou EN), numéro et **série** (menu déroulant groupé par génération), ou parcours complet d'une série. |
| 💶 **Prix du marché** | Cardmarket (€ : tendance, plus bas, moyennes 24 h / 7 j / 30 j) et TCGplayer ($). Verdict « en hausse / en baisse / stable », liens Cardmarket, TCGplayer et ventes eBay terminées. |
| 📈 **Analyse** | Valeur totale, plus-value vs prix d'achat, tendance du marché 30 j de ta collection, historique jour par jour, plus fortes hausses/baisses, top 10, répartition par jeu et par rareté, progression des séries. |
| 📚 **Collection par séries** | Onglets : Aperçu (dernières recrues, toutes tes séries avec progression), un onglet **classeur** par série (possédées / manquantes / classeur complet, ajout d’une manquante en un tap, option « Versions séparées » avec une case par version) et « Toutes ». Lueur selon la rareté, confettis aux étapes 25/50/75/100 %. |
| 🗂️ **Archive** | Quantité, chaque version (normale, holo, reverse, 1re éd., Poké Ball, Master Ball…) est une carte à part avec sa quantité et son prix, état (NM → PO) avec décote automatique, gradation (PSA…), valeur perso, langue, notes, ta photo du scan. |
| ❤️ **Liste d'envies** | Suivre le prix des cartes que tu cherches, puis « Je l'ai eue ! » pour la passer en collection. |
| ✨ Confort | Doubles (pour les échanges), tri/filtre/recherche, vue grille ou liste, effet holographique au doigt/gyroscope, vibrations, mode hors ligne, FR/EN, € ou $, sauvegarde/restauration JSON, export CSV (Excel), partage de collection avec un ami. |

## Tester sur l'ordinateur

```powershell
powershell -ExecutionPolicy Bypass -File serve.ps1
```
Puis ouvre http://localhost:8080 (la caméra de l'ordinateur fonctionne sur `localhost`).

## Mettre l'appli sur ton téléphone

La caméra exige une adresse **https**. Le plus simple est d'héberger le dossier gratuitement :

**Option A — Netlify Drop (2 minutes)**
1. Va sur https://app.netlify.com/drop
2. Glisse-dépose le dossier `App Pokemon` entier.
3. Ouvre l'adresse `https://xxxx.netlify.app` obtenue sur ton téléphone.

**Option B — GitHub Pages**
1. Crée un dépôt GitHub, envoie-y ces fichiers.
2. *Settings → Pages → Deploy from branch → main / root*.
3. Ouvre `https://<ton-pseudo>.github.io/<depot>/`.

Puis **installe-la** :
- **iPhone (Safari)** : bouton Partager → « Sur l'écran d'accueil ».
- **Android (Chrome)** : menu ⋮ → « Installer l'application » (ou le bouton dans *Réglages*).

### Privée ou partagée ?
- **Privée** : garde l'adresse pour toi. Chaque appareil a sa propre collection, stockée localement.
- **À partager** : envoie l'adresse à tes amis, chacun aura sa propre collection.
  Pour montrer *ta* collection : *Réglages → Partager ma collection* (fichier que l'ami importe).

> ⚠️ Les données vivent dans le navigateur du téléphone : fais une **sauvegarde JSON** de temps en temps
> (Réglages → Sauvegarder), surtout avant de changer de téléphone.

## Conseils de scan
- Bonne lumière, sans reflet (incline légèrement les cartes holo).
- La carte doit remplir le cadre ; les zones pointillées montrent où l'appli lit le **nom** et le **numéro**.
- Le résultat reste modifiable : corrige le nom si besoin, la bonne carte est marquée « N° identique » ou « Ressemble le plus à ta photo ».
- Pour scanner beaucoup de cartes d'une même série : choisis-la dans le menu des séries et touche 📌.

## Sources de données (gratuites, sans clé)
- Pokémon : [TCGdex](https://tcgdex.dev) — prix Cardmarket & TCGplayer
- Reconnaissance : `data/index-*.json` et `.bin` (noms, codes et empreinte visuelle de chaque carte), générés par
  `tools/build_index.py` (tâche GitHub). Tout se compare sur le téléphone, la photo n'est jamais envoyée.
- Magic n'est plus proposé ; les cartes Magic déjà enregistrées restent visibles (prix : [Scryfall](https://scryfall.com/docs/api)).
- Yu-Gi-Oh! : [YGOPRODeck](https://ygoprodeck.com/api-guide/)
- Taux de change : Frankfurter (BCE)

**Fiabilité des prix.** Pour les séries récentes, TCGdex rattache souvent les versions rares (illustration rare,
illustration spéciale, hyper rare…) au produit Cardmarket de la version standard (ex. Méga-Rayquaza-ex 138/103
affiché à 2,93 €). L'appli détecte ces cas (produit Cardmarket partagé entre versions, ou écart énorme avec
TCGplayer), écarte le prix Cardmarket et utilise le prix TCGplayer de la version exacte, converti en euros.

**Promos et cartes absentes de TCGdex.** `data/extras.json` complete la base (promos MEP recentes, versions tamponnees,
McDonald's 2026, images manquantes). Une tache GitHub (`.github/workflows/update-extras.yml`) le met a jour le lundi et le jeudi soir : promos, prix et
nouvelles collections pas encore (ou pas entierement) dans TCGdex. A la main :
`powershell -ExecutionPolicy Bypass -File tools/build-extras.ps1`

Prix indicatifs. Application non officielle, sans lien avec The Pokémon Company, Wizards of the Coast ou Konami.

## Structure
```
index.html            coquille de l'appli + barre d'onglets
css/styles.css        thème sombre holographique
js/app.js             écrans, logique, analyse
js/api.js             recherche & prix (TCGdex, Scryfall, YGOPRODeck)
js/scanner.js         caméra + lecture du texte (Tesseract.js)
js/rectify.js         détection des bords et redressement de la carte
js/catalog.js         catalogue de reconnaissance (noms, codes, empreintes)
js/identify.js        identification : image + numéro/code + nom
js/db.js              stockage local (IndexedDB)
js/charts.js          graphiques SVG
js/i18n.js            textes FR / EN
sw.js                 mode hors ligne
manifest.webmanifest  installation sur l'écran d'accueil
```
