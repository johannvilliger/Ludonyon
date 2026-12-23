# print-agent

Petit programme Windows qui imprime, sans intervention manuelle, sur une ou
deux imprimantes centralisées :

- les tickets papier de caisse (case "Ticket papier" à l'encaissement), sur
  une imprimante à étiquettes continue (Brother QL-820NWB ou équivalent) ;
- les feuilles d'étiquettes articles (bouton "Envoyer à l'impression
  centralisée" sur `/accueil/vendeur/[code]/etiquettes`), sur une imprimante
  A4 chargée avec la planche adhésive Herma 4357.

Il ne fait pas partie du site — c'est un programme séparé, à faire tourner
sur le(s) ordinateur(s) Windows branché(s) (réseau ou USB) à ces imprimantes.
Les deux flux sont indépendants : un même poste peut gérer les deux
imprimantes, ou deux postes séparés peuvent chacun n'en gérer qu'une (voir
`printerName` / `printerNameEtiquettes` dans la configuration).

## Comment ça marche

### Tickets de caisse

1. À l'encaissement, si "Ticket papier" est coché, le site dépose un ticket
   dans une file d'attente en base (table `etiquettes_impression`).
2. Ce programme interroge le site toutes les quelques secondes
   (`GET /api/etiquettes/en-attente`), génère chaque ticket en PDF (logo,
   n° caisse, articles, 10%, total) et l'imprime directement — sans boîte
   de dialogue.
3. Il informe le site que le ticket est imprimé (ou en échec)
   (`POST /api/etiquettes/[id]/statut`).

**Deux modes d'impression pour les tickets** (`modeImpressionTickets` dans
`config.json`) :

- **`raster`** (par défaut) : parle directement au protocole de la Brother
  QL (voir `src/raster-ql.js`, `src/pdf-vers-bitmap.js`, `src/raster-print.js`),
  sans passer par SumatraPDF ni le pilote Windows - exactement l'approche
  qui a réglé le même problème à la ludothèque (LudoApp,
  `src/lib/raster-ql.ts`) après des mois de dépannage : le pilote Brother
  impose une longueur de coupe fixe qu'il n'ajuste jamais au contenu, donc
  un ticket de 2 lignes peut sortir avec plusieurs centimètres de blanc
  inutile, voire plus selon le réglage "Longueur" en place. En mode
  `raster`, la longueur imprimée correspond exactement au contenu réel du
  ticket, sans aucun réglage de longueur à faire dans le pilote. Ce mode
  n'a encore jamais été testé sur du vrai matériel (pas de Windows ni
  d'imprimante physique disponibles pour le développer) - à vérifier sur
  place avant de faire confiance au jour J, voir "Vérification" plus bas.
- **`pdf`** (ancien chemin, secours) : SumatraPDF + le pilote Windows,
  avec le découpage en bandes `longueurMaxMm` (voir plus bas) pour éviter
  qu'un ticket trop long soit tronqué de façon incontrôlée par le pilote -
  bascule immédiate en cas de problème avec le mode `raster`, juste en
  changeant `modeImpressionTickets` dans `config.json` et en relançant
  `print-agent.exe` (pas besoin de reconstruire l'exécutable).

### Étiquettes articles

1. Depuis `/accueil/vendeur/[code]/etiquettes`, le bouton "Envoyer à
   l'impression centralisée" dépose la feuille (coordonnées + articles,
   copies et étiquettes "texte seul" déjà calculées) dans une file d'attente
   séparée (table `etiquettes_articles_impression`).
2. Ce programme l'interroge aussi (`GET /api/etiquettes-articles/en-attente`),
   régénère la feuille en PDF (une page A4 par planche de 40, grille 4×10
   calquée au mm près sur `src/app/globals.css` — voir `src/etiquettes-pdf.js`)
   et l'imprime, toujours sans boîte de dialogue.
3. Il informe le site du résultat (`POST /api/etiquettes-articles/[id]/statut`).

**⚠️ Vérification physique obligatoire avant usage en conditions réelles** :
contrairement à un ticket (papier continu bon marché, une impression ratée
se réimprime sans conséquence), une feuille d'étiquettes s'imprime sur une
planche adhésive à positions fixes. Un décalage de marge non détecté gâche
une feuille de 40 étiquettes d'un coup. Avant de faire confiance à ce flux
le jour J, imprimer au moins une feuille de test sur une vraie planche et
vérifier au mm que chaque étiquette tombe bien dans sa case — l'aperçu
navigateur (impression classique, toujours disponible en parallèle) reste
le moyen de vérifier visuellement avant d'imprimer si un doute subsiste.

Dans les deux cas, le site n'a besoin d'aucun accès au réseau local de la
salle : c'est ce programme qui va chercher le travail, comme un navigateur.

## Installation (une fois, sur chaque PC près d'une imprimante)

1. Installer l'imprimante normalement dans Windows (pilote officiel du
   fabricant), et noter son nom exact tel qu'il apparaît dans "Imprimantes
   et scanners" (ex. `Brother QL-820NWB`, ou le nom de l'imprimante A4 de
   l'accueil).
2. Copier `config.example.json` vers `config.json`, à côté de
   `print-agent.exe`, et remplir :
   - `siteUrl` : l'adresse du site (celle de test pendant les essais, celle
     de prod une fois migré).
   - `codeImpression` : le code affiché dans le dashboard, section
     "Impression des tickets (print-agent)" — le même code sert pour les
     deux flux (tickets et étiquettes).
   - `printerName` : le nom exact de l'imprimante à tickets (laisser vide,
     `""`, si ce poste ne gère que les étiquettes).
   - `printerNameEtiquettes` : le nom exact de l'imprimante A4 de l'accueil
     (laisser vide si ce poste ne gère que les tickets).
   - `pollIntervalMs` : fréquence de vérification en millisecondes
     (5000 = 5 secondes, largement suffisant).
   - `modeImpressionTickets` : `"raster"` (par défaut, recommandé) ou
     `"pdf"` (secours) - voir "Comment ça marche" ci-dessus.
   - `largeurRubanMm` : largeur du rouleau à tickets, en mm (54 par défaut -
     seulement utilisé en mode `raster`). L'imprimante refuse le job
     ("mauvais type de rouleau") si ça ne correspond pas au rouleau
     physiquement chargé.
   - `avanceMm` : avance avant la coupe en fin de ticket, en mm (3 par
     défaut - seulement utilisé en mode `raster`).
   - `longueurMaxMm` : utilisé seulement en mode `pdf` - DOIT alors être
     identique à "Longueur" dans les préférences d'impression Windows de
     l'imprimante (onglet "De base", format du papier). Le pilote imprime
     toujours à cette longueur fixe (il ne l'ajuste jamais au contenu, ni ne
     rogne l'excédent en dehors de P-touch Editor) — un ticket plus long est
     donc découpé par print-agent lui-même en plusieurs bandes successives
     ("suite 2/3"…) plutôt que d'être tronqué de façon incontrôlée par le
     pilote. 150mm par défaut si absent. Sans effet en mode `raster`, qui
     n'a pas cette limitation.
3. Double-cliquer sur `print-agent.exe`. Une fenêtre de console reste
   ouverte et affiche chaque ticket imprimé — la laisser tourner pendant
   tout le troc.

### Vérification du mode raster avant le jour J

Le mode `raster` (impression tickets) n'a jamais été testé sur du vrai
matériel au moment d'écrire ces lignes - avant de s'y fier pour de vrai :

1. Construire et copier le `.exe` comme d'habitude, `config.json` avec
   `modeImpressionTickets` absent ou à `"raster"`.
2. Passer une vente de test avec "Ticket papier" coché, vérifier dans la
   console que le ticket s'imprime sans erreur, et à l'œil que
   l'orientation, la longueur (pas de bande blanche en trop) et la lisibilité
   sont correctes.
3. Si le ticket ne s'imprime pas du tout (erreur affichée dans la console,
   probablement liée au module natif `@grandchef/node-printer` mal chargé
   dans l'exécutable pkg), ou si le résultat physique n'est pas correct
   (orientation, miroir, coupe manquante...) : passer `modeImpressionTickets`
   à `"pdf"` dans `config.json`, relancer `print-agent.exe` (pas besoin de
   reconstruire), et le signaler pour corriger le mode `raster` avant de
   réessayer.

## Construire le .exe depuis les sources

```
cd print-agent
npm install
npm run build:exe
```

Le fichier `dist/print-agent.exe` est généré (plus volumineux qu'avant -
~190 Mo - à cause des modules natifs embarqués pour le mode `raster` :
`@napi-rs/canvas`, `pdfjs-dist`, `@grandchef/node-printer`) — le copier avec
`config.example.json` (renommé en `config.json` et rempli) sur le PC
d'impression.

Pour que le lien de téléchargement du dashboard (section "Impression des
tickets (print-agent)") serve toujours la dernière version, copier aussi
`dist/print-agent.exe` vers `public/print-agent/print-agent.exe` à la racine
du dépôt (et `config.example.json` vers
`public/print-agent/config.example.json` s'il a changé), puis commiter —
ce sont de simples fichiers statiques, aucune étape de build supplémentaire
côté site.

## Tester sans l'imprimante physique

```
npm start
```

lance le programme directement avec Node (mêmes prérequis : `config.json`
rempli) — utile pour vérifier que la connexion au site et la génération du
PDF fonctionnent avant de passer par le `.exe`. Sans imprimante Windows
disponible, l'étape d'impression échoue normalement (le ticket reste marqué
"echec", visible sur `/gestion/dashboard`) ; tout le reste du programme
(récupération des tickets, génération du PDF) peut se vérifier séparément.
