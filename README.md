# Absolute Comics

Application **Electron packagée en version autonome (stand alone)** pour créer et éditer facilement des **bandes dessinées, comics, mangas et webtoons**, assistée par **intelligence artificielle générative** — modèles de langage (LLM) pour l'écriture et la composition, modèles d'images pour les planches, les cases et les couvertures.

L'application s'installe comme un logiciel bureautique classique sous Windows : un seul installeur, aucune installation de runtime à prévoir pour l'utilisateur final, et un fonctionnement pensé d'abord en local.

> **État du projet :** squelette initial. L'interface livrée à ce stade est une fenêtre vide servant de base technique (processus principal, preload isolé, renderer, packaging). Les écrans de création et d'édition seront construits sur cette fondation.

---

## Objectif

Réunir dans un même outil le parcours complet d'une œuvre séquentielle :

1. **Écrire** — scénario, dialogues, didascalies, structure en chapitres / épisodes / planches.
2. **Mettre en page** — cases, gouttières, bulles et cartouches, dans les formats propres à chaque gabarit (planche BD/comics, page manga, bandeau vertical webtoon).
3. **Illustrer** — génération et retouche d'images case par case, avec continuité des personnages et des décors.
4. **Exporter** — planches et épisodes prêts à publier ou à imprimer.

L'IA générative y joue un rôle d'assistant à chaque étape : proposition et réécriture de texte par LLM, génération et édition d'images, avec l'auteur aux commandes des choix finaux.

## Formats visés

| Format | Gabarit de référence |
| --- | --- |
| Bande dessinée franco-belge | Planche verticale, grille de cases classique |
| Comics | Page américaine, cadrage dynamique |
| Manga | Lecture droite-à-gauche, noir et blanc respecté, trames éventuelles |
| Webtoon | Épisodes verticaux défilants, cases enchaînées sans pagination |

## Fonctionnalités visées

- Création d'un projet (BD, comic, manga ou webtoon) et organisation en tomes, chapitres ou épisodes, pages et cases.
- Éditeur de pages : disposition des cases, bulles de dialogue, cartouches et textes narratifs.
- **Assistance LLM** — aide à l'écriture du scénario et des dialogues, reformulation, suggestions de continuité. Interface pensée pour les backends compatibles OpenAI (serveurs locaux type llama.cpp, Ollama ou LM Studio, modèle choisi par l'utilisateur).
- **Assistance image** — génération et édition d'images par case via un backend de génération d'images local (workflows ComfyUI), avec placement automatique de l'image générée dans la case cible au bon ratio.
- Bibliothèque d'images du projet, réutilisation des visuels (couvertures, planches de personnages, références).
- Export des planches et des épisodes dans des formats partageables (images en haute résolution, PDF, formats web pour le webtoon).

Ces fonctionnalités décrivent la cible du produit ; elles seront livrées progressivement, en commençant par le squelette Electron déjà en place.

## Prérequis

### Utilisation (application packagée)

Aucun prérequis technique : l'application packagée embarque Electron et ses dépendances. Les services d'IA (serveur LLM, backend de génération d'images) restent des services externes, locaux ou distants, que l'utilisateur configure dans l'application.

### Développement

- [Node.js](https://nodejs.org/) 20 ou supérieur, avec npm.
- Git.

## Démarrage rapide

```bash
git clone https://github.com/<utilisateur>/AbsoluteComics.git
cd AbsoluteComics
npm install --ignore-scripts
node node_modules/electron/install.js
npm start
```

`--ignore-scripts` évite le postinstall Electron (reconstruction native) souvent fragile sous l'environnement Windows/MSYS ; la commande `node node_modules/electron/install.js` télécharge ou réutilise le binaire Electron déjà en cache et produit `node_modules/electron/dist/electron.exe`.

## Packaging — application autonome

```bash
npm run build
```

Cette commande lance `electron-builder` et produit, dans le dossier `release/` :

- l'installeur Windows **NSIS** (`Absolute Comics Setup <version>.exe`), installable et désinstallable classiquement ;
- le dossier `release/win-unpacked/` contenant l'application portable, lançable sans installation.

L'installeur est l'artefact à distribuer : l'utilisateur n'a ni Node.js ni Electron à installer.

## Architecture

Squelette vanilla (pas de framework front, pas de bundler — les sources du renderer sont chargées telles quelles) :

```
AbsoluteComics/
├── main.js            # processus principal : fenêtre, cycle de vie de l'application
├── preload.js         # pont isolé (contextBridge) entre main et renderer
├── renderer/
│   ├── index.html     # page chargée par la fenêtre
│   ├── styles.css
│   └── renderer.js    # logique d'interface (vide à ce stade)
└── package.json       # scripts et configuration electron-builder
```

Choix techniques du squelette :

- `contextIsolation: true`, `nodeIntegration: false` : le renderer ne touche jamais directement aux APIs Node ; tout passe par le preload.
- Cache disque HTTP/GPU désactivé au démarrage (`disable-http-cache`, `disable-gpu-shader-disk-cache`, `disable-gpu-disk-cache`) pour éviter les chargements périmés liés aux caches verrouillés sous Windows.
- Configuration `electron-builder` intégrée à `package.json` (`appId`, `productName`, cible NSIS) afin que le packaging soit reproductible dès le premier jour.

## Scripts

| Script | Effet |
| --- | --- |
| `npm start` | Lance l'application Electron dans le dossier courant (`electron .`) |
| `npm run build` | Package l'application autonome Windows via electron-builder (installeur + portable) |

## Licence

MIT — voir le fichier [LICENSE](LICENSE).
