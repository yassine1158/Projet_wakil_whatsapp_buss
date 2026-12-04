# La voix tunisienne de Wakil — conception

*4 décembre 2026 · à valider par le patron*

## Pourquoi

Le patron veut que Wakil ait **sa propre voix, sans fournisseur ni API** : « une chose
indépendante, où il n'y a que nous ». Et Wakil se lance **en Tunisie** : ses clients parlent
la darija tunisienne, Wakil doit la parler.

Point de départ (3 décembre) : les appels WhatsApp étaient silencieux parce que la voix
dépendait de services extérieurs. La clé ElevenLabs n'avait pas la permission
« Text to Speech », et la voix gratuite de secours (MeloTTS, Workers AI) ne répondait plus.
Une fois la clé corrigée, Wakil a parlé, mais en français et grâce à ElevenLabs.

## Objectifs

1. **Indépendance :** pendant le fonctionnement, la voix de Wakil est fabriquée sur le PC
   du serveur vocal, sans aucun service de synthèse extérieur.
2. **Une voix tunisienne à nous :** fabriquée à partir des enregistrements d'une femme de
   l'équipe. Elle appartient à l'entreprise.
3. **La darija :** Wakil répond en darija tunisienne quand le client parle darija, et en
   français sinon.
4. **Partout :** la même voix sert partout où Wakil parle : les appels WhatsApp, le bouton
   « Appeler » du site et les réponses vocales sur WhatsApp.

## Hors sujet

- **Mieux comprendre la darija parlée** (reconnaissance vocale). C'est le projet suivant :
  un Whisper adapté au tunisien, sur le PC. Ici, la reconnaissance reste celle
  d'aujourd'hui (Whisper de Workers AI).
- **Remplacer Claude, WhatsApp (Meta) ou Cloudflare.**
- **Une voix par entreprise cliente**, ou le clonage de voix.
- **Égaler le naturel d'ElevenLabs.** La voix sera claire, mais un peu moins naturelle.

## À éviter absolument

- Toute dépendance, pendant le fonctionnement, à une API de synthèse vocale extérieure
  (ElevenLabs, MeloTTS ou autre).
- Un jeu de données, un modèle ou un point de départ d'entraînement (*checkpoint*) sous
  licence non commerciale (NC), même seulement pour l'entraînement.
- Mettre les enregistrements ou la voix entraînée dans le dépôt GitHub (il est public) ou
  ailleurs en public. C'est la voix d'une personne : seuls le compte Cloudflare du patron et
  son PC la gardent.
- Une voix à l'accent du Moyen-Orient, ou en arabe classique, présentée comme tunisienne.
- Afficher un secret ou un numéro de téléphone dans les journaux de GitHub Actions
  (dépôt public).

## Contraintes

- **Le PC :** Windows, Node.js 26, PowerShell. Le patron n'est pas développeur : chaque
  étape de son côté se fait par copier-coller ou en un clic. On ne suppose pas de carte
  graphique.
- **Quand la voix existe :** seulement quand le PC est allumé et le serveur vocal lancé.
  C'est déjà le cas pour les appels.
- **Gratuit :** aucun service payant. Une seule exception assumée, déjà acceptée par le
  patron : un notebook GPU gratuit (Kaggle, ou Google Colab) pendant quelques heures, une
  seule fois, pour fabriquer la voix, si le PC n'a pas de carte graphique NVIDIA.
- **La plateforme :** Cloudflare reste la plateforme (Worker et Durable Objects SQLite).
  Pas de R2 : son activation demande une carte bancaire.
- **Le dépôt :**
  - les commits sont au nom de YASHAD, sans aucune mention de l'assistant ;
  - jamais de push sur `main` ;
  - le patron ouvre lui-même les PR, depuis un lien ;
  - les tests restent verts (vitest pour le Worker, `node --test` pour le serveur vocal),
    et TypeScript sans erreur.
- **Le locuteur :** il donne son accord libre pour que sa voix devienne celle de Wakil. Ses
  enregistrements peuvent être supprimés à tout moment.

## Approches envisagées

1. **Une voix fabriquée à partir de nos enregistrements — choisie par le patron.**
   - **Comment :** environ 1 000 phrases courtes en darija, lues par une personne (1 à 2 h
     d'enregistrement), puis un modèle léger de type Piper (VITS, exporté en ONNX), affiné
     à partir d'un *checkpoint* existant. Il tourne en temps réel sur le processeur du PC.
   - **Pour :** indépendante, vraiment tunisienne, à nous, et elle marche sur n'importe quel
     PC.
   - **Contre :** un effort d'enregistrement, une voix un peu moins naturelle qu'ElevenLabs,
     et un entraînement unique sur GPU.
2. **Partir d'un modèle Habibi et l'adapter au tunisien.**
   - **Comment :** partir du modèle algérien ou marocain (sous Apache 2.0) ; il faut moins
     d'enregistrements (environ 30 min).
   - **Pour :** la voix est plus naturelle.
   - **Contre :** le modèle est lourd (de type F5-TTS) et demande une bonne carte graphique
     pour parler à la vitesse du téléphone. Le modèle Habibi qui parle déjà tunisien est en
     CC-BY-NC-SA, donc interdit.
3. **Garder une API (ElevenLabs payant).** Écartée : c'est le contraire du but.

## Ce qui est décidé

### Phase 1 — La voix vient du PC : l'indépendance tout de suite

- **Le moteur :**
  - le serveur vocal (`voix/`) fait tourner un moteur de synthèse local, Piper (`piper-tts`
    version 1.5 ou plus ; il existe une roue Windows) ;
  - il garde les voix chargées en mémoire : aucun démarrage par phrase.
- **La voix française d'attente :**
  - une voix gratuite dont les données permettent l'usage commercial ;
  - `fr_FR-siwis-medium` : une voix de femme, comme la voix tunisienne, avec des données
    sous CC-BY 4.0 ;
  - l'attribution demandée par la licence est ajoutée à une page du site (crédits ou
    `/confidentialite`).
- **Comment le Worker obtient la voix :**
  - **appels WhatsApp :** le Worker envoie *le texte* sur le WebSocket de l'appel ; le PC le
    synthétise et le joue directement, sans aller-retour du son ;
  - **bouton « Appeler » du site et réponses vocales WhatsApp :** un nouvel ordre du pont,
    `speak` (texte et langue → audio), sur le modèle des ordres existants de
    `src/call/bridge-do.ts`.
- **Les réponses vocales WhatsApp** partent en OGG/Opus, pour s'afficher comme une vraie
  note vocale, pas comme un fichier audio (ffmpeg est déjà sur le PC). *(Choix proposé.)*
- **Quand le PC est éteint :**
  - pas de voix ;
  - le bouton « Appeler » du site est masqué. Aujourd'hui, il dépend de la clé ElevenLabs
    (`src/web.ts`) ; il dépendra du serveur vocal relié ;
  - les réponses vocales WhatsApp deviennent du texte ;
  - les appels WhatsApp, eux, sont déjà refusés.
- **Ce qu'on retire :**
  - ElevenLabs et MeloTTS sortent du code (`src/speech.ts`) ;
  - la clé `ELEVENLABS_API_KEY` n'est plus envoyée par le déploiement ;
  - le patron pourra la supprimer de GitHub et d'ElevenLabs.
- **L'installation :** `node src/preparer.js` vérifie ou installe Python et `piper-tts`, et
  télécharge la voix française en vérifiant sa somme de contrôle.
- **Si le PC est trop lent** pour la qualité « medium », on passe à la qualité « low » (plus
  légère). *(Choix proposé.)*

### Phase 2 — Le studio d'enregistrement

- **Les phrases :**
  - environ 1 000 phrases courtes (3 à 15 mots) en darija tunisienne, écrites en lettres
    arabes ;
  - elles couvrent : salutations, produits, prix en dinars et millimes (nombres écrits en
    toutes lettres), livraison, paiement, jours et dates, villes tunisiennes, objections du
    client, formules de politesse ;
  - les mots français courants sont écrits en lettres arabes, comme les Tunisiens les
    écrivent.
- **La page d'enregistrement** est dans l'application Wakil (rôle admin) et s'utilise sur
  téléphone :
  - une phrase à la fois : écouter, refaire, passer ;
  - le locuteur peut corriger le texte pour qu'il colle exactement à ce qu'il dit
    (indispensable pour l'entraînement) ;
  - le niveau sonore s'affiche, avec une alerte si c'est trop faible ou saturé ;
  - la progression s'affiche (par exemple 230/1000), et on reprend là où on s'est arrêté ;
  - des conseils sont affichés : pièce calme, même endroit, même distance du téléphone, voix
    naturelle de vendeur, séances de 20 à 30 minutes.
- **Le son :** capté sans perte (PCM mono, 22 050 Hz ou plus) et envoyé au Worker.
- **Le stockage :**
  - un nouveau Durable Object SQLite, « studio », dans le compte Cloudflare du patron ;
  - une ligne par prise (moins de 2 Mo) ;
  - suppression possible ; jamais dans git.
- **L'export :** un bouton « Préparer pour l'entraînement » donne un lien de téléchargement
  valable une heure. Il pointe vers une archive `metadata.csv` + fichiers WAV, au format
  qu'attend l'entraînement de Piper.

### Phase 3 — La fabrication de la voix

- **Le notebook :** prêt dans le dépôt (Kaggle par défaut, Colab possible). Il :
  - télécharge l'archive (avec le lien de la phase 2) ;
  - la prépare ;
  - affine le modèle à partir d'un *checkpoint* Piper de voix de femme dont les données
    permettent l'usage commercial (par exemple `fr_FR-siwis-medium`, ou le modèle de base
    hifi_tts_92 dont il est issu, tous deux sous CC-BY 4.0), en notant l'attribution ;
  - génère des exemples d'écoute pendant l'entraînement ;
  - exporte `wakil-tn.onnx` et `wakil-tn.onnx.json`.
- **Un premier essai à environ 300 prises** (20 à 30 minutes de voix) valide toute la chaîne,
  avant l'entraînement complet sur les 1 000 prises. *(Choix proposé.)*
- **L'installation de la voix :** le patron récupère les deux fichiers et les met dans
  `voix/modeles/` sur le PC. Le serveur vocal les charge au démarrage.
- **Avec une carte NVIDIA :** si le PC en a une, le même script tourne en local.
- **La validation :** par écoute, sur 20 phrases jamais enregistrées, jugées par le patron.

### Phase 4 — Wakil parle tunisien

- **Un réglage par entreprise :** la langue de la voix, « fr » ou « tn ».
  - Par défaut « tn » pour une entreprise en Tunisie (fuseau `Africa/Tunis` ou indicatif
    `216`).
  - Par défaut « fr » sinon : SANA, en Côte d'Ivoire, reste en français.
- **La règle du prompt** (`src/prompt.ts`) : un client qui parle darija, en lettres arabes ou
  en arabizi, reçoit sa réponse en darija.
  - **À l'écrit :** dans les mêmes lettres que le client.
  - **À l'oral** (appels, vocaux) : darija en lettres arabes, nombres en toutes lettres,
    aucun mot en lettres latines.
- **L'accueil au téléphone :** en darija pour les entreprises « tn », en français pour les
  autres (`src/call/greeting.ts`).
- **Wakil parle d'elle-même au féminin,** pour coller à la voix : « l'assistante de… »,
  « المساعدة متاع… », « متأكّدة », « ravie ». C'est vrai partout où elle s'exprime, à l'écrit
  comme à l'oral. Le nom de l'assistante reste le réglage `assistantName` de chaque
  entreprise. *(Choix proposé.)*
- **Le choix de la voix :** selon l'écriture du texte à dire. Lettres arabes → voix
  tunisienne ; lettres latines → voix française.
- **Le texte inconnu :** un texte en lettres latines qui n'est pas du français (de l'anglais,
  par exemple) passe aussi par la voix française. *(Choix proposé.)*
- **Dans quel ordre :** la darija *à l'écrit* (règle du prompt) peut sortir dès les phases 1
  ou 2. La darija *à l'oral* (accueil, choix de la voix, normalisation) attend que la voix
  tunisienne soit installée : avant, la voix française lirait mal la darija, donc les appels
  restent en français. *(Choix proposé.)*
- **La normalisation avant synthèse :**
  - les chiffres deviennent des mots en darija (prix, numéros, dates) ;
  - émojis et liens sont retirés, comme le fait déjà `speakable` pour le français.

## Laissé au constructeur

- **Le moteur exact :** `piper-tts` dans un processus Python permanent (petit serveur
  local), ou onnxruntime dans Node. Prendre le plus simple qui tient les délais.
- **La phonétisation de la darija :** espeak-ng `ar`, `--data.phoneme_type text` ou
  `rules`. Choisir à l'écoute, sur un jeu de test.
- **L'audio :** le format échangé (WAV/PCM ou MP3), le découpage en phrases, et une mise en
  cache des phrases fréquentes (l'accueil).
- **Les détails :** l'interface de la page d'enregistrement, le schéma SQLite et l'archive.
- **L'entraînement :** le nombre d'époques et le *checkpoint* de départ, parmi ceux qui
  permettent l'usage commercial.

## Critères de réussite

- **Phase 1 :**
  - un appel WhatsApp se fait avec la voix française du PC ;
  - aucune requête ne part vers un service de synthèse extérieur ;
  - une phrase de 10 mots est synthétisée en moins de 500 ms sur le PC.
- **Phase 2 :** les 1 000 prises s'enregistrent depuis un téléphone, en séances courtes, sans
  perte, avec reprise possible.
- **Phase 3 :**
  - le patron juge la voix « clairement tunisienne et compréhensible » sur 20 phrases
    nouvelles ;
  - elle tourne en temps réel sur le processeur du PC.
- **Phase 4 :** un client qui parle darija reçoit des réponses en darija, à l'écrit comme au
  téléphone.

### Plus tard, si le patron le veut — La même voix en français

- **L'enregistrement :** la même femme lit environ 300 phrases en français.
- **Le modèle :** on fabrique un modèle français de sa voix, sur le même principe que la
  phase 3.
- **Le résultat :** Wakil garde la même voix quand le client passe du tunisien au français.
- **D'ici là :** la voix française gratuite (`fr_FR-siwis-medium`) sert.

## Réponses du patron

1. **Qui enregistre :** une femme.
2. **Les clients qui parlent français :** pas de réponse explicite. On retient la proposition
   faite :
   - d'abord la voix française gratuite, de femme ;
   - plus tard, en option, les phrases françaises enregistrées par la même femme (la section
     « Plus tard » ci-dessus). *(Choix proposé.)*
