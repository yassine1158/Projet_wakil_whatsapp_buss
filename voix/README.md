# Serveur vocal de Wakil

Décroche les appels WhatsApp de Wakil et relie leur son à Wakil (le Worker). Voir la section « Appels WhatsApp » du README principal.

- `src/server.js` : démarrage (`node src/server.js`), avec les réglages de l'environnement ou du fichier `.env`.
- `src/control.js` : liaison permanente avec le Worker (`/voice/bridge`), qui envoie ses ordres : `answer`, `start`, `offer`, `bind`, `remote`, `hangup`, `speak` (une note vocale WhatsApp ou une réponse parlée du site, fabriquée par la voix du PC) et `transcribe` (une phrase d'appel à transcrire par l'oreille tunisienne).
- `src/call.js` : un appel. WebRTC avec WhatsApp (Opus, 48 kHz) d'un côté, WebSocket avec Wakil (`/voice/ws`, PCM 16 kHz, texte des phrases à dire) de l'autre. Le client peut couper la parole à Wakil.
- `src/tts.py`, `src/tts.js` : la voix du PC. Le moteur Piper tourne dans un processus Python gardé en mémoire ; il est relancé s'il plante ou se bloque (`src/engine.js`, commun avec l'oreille).
- `src/stt.py`, `src/stt.js` : l'oreille tunisienne du PC, gardée en mémoire de la même façon.
- `src/installation.js` : où vivent Python (`.venv`), la voix française et l'oreille tunisienne (`modeles`), et leur téléchargement vérifié.
- `src/audio.js` : changement de débit, encodage et décodage MP3 ou OGG (ffmpeg), lecture au rythme réel.
- `src/config.js`, `src/preparer.js` : les réglages, et leur préparation sur un PC.

Réglages (fichier `.env`, voir `.env.example`) : `WORKER_URL`, `BRIDGE_SECRET`, et facultativement `STUN_URLS`, `TTS_COMMAND` et `STT_COMMAND`.

La voix est une voix de femme française, `fr_FR-siwis-medium` (Piper, sous licence GPL-3.0). Elle tourne sur le PC ou le serveur : aucun service payant, aucune clé.

L'oreille tunisienne entend la darija et ses mots français, que Nova-3 (Workers AI) n'entend pas : c'est le modèle « LinTO ASR Arabic Tunisia v0.1 » de LINAGORA, en version légère (`android-model`, Kaldi, lu par Vosk ; Apache 2.0), choisi sur les tests LinTO (darija avec mots français : 20 % de mots faux, contre 29 % pour le meilleur Whisper tunisien ; voir `docs/superpowers/plans/2026-12-05-oreille-tunisienne.md`). 166 Mo à télécharger une fois, 280 Mo sur le disque, 0,5 à 1 Go de mémoire. Pendant un appel d'une entreprise en Tunisie, Wakil lui envoie chaque phrase en même temps qu'à Nova-3. Elle n'est jamais indispensable : absente (sur Mac, Vosk n'existe pas), en panne ou trop lente, Wakil entend avec Nova-3 seul. Un client qui parle français pur la trompe : c'est Nova-3 qui l'entend.

## Sur un PC (gratuit, pour essayer)

Le serveur vocal n'ouvre aucun port : il se connecte lui-même à Wakil (WebSocket) et à WhatsApp (WebRTC, en UDP sortant). Un PC derrière une box suffit. Les appels marchent tant que le PC est allumé et connecté, et que la fenêtre reste ouverte.

Windows (PowerShell) :

```powershell
winget install -e --id OpenJS.NodeJS.LTS
winget install -e --id Git.Git
winget install -e --id Gyan.FFmpeg
winget install -e --id Python.Python.3.12
# fermer et rouvrir PowerShell, puis :
git clone https://github.com/yassine1158/Projet_wakil_whatsapp_buss.git wakil
cd wakil\voix
npm.cmd ci
node src/preparer.js   # installe la voix et l'oreille tunisienne du PC et les essaie, puis crée .env avec un secret tout neuf, copié pour GitHub (BRIDGE_SECRET)
node src/server.js     # « Voix du PC prête », « Oreille tunisienne prête », puis « Relié à Wakil » : c'est prêt
```

`npm.cmd` plutôt que `npm` : PowerShell bloque souvent le script `npm.ps1`. Si Windows demande d'autoriser Node.js sur le réseau, acceptez.

Pendant un appel, la console affiche ce que Wakil a compris du client, phrase par phrase : « Appel … : entendu « Trois cents sacs de ciment. » ». C'est là qu'on vérifie qu'il a bien entendu un nombre ou un produit.

Mise à jour : `git pull`, `npm.cmd ci`, puis `node src/preparer.js` (il ne retélécharge que ce qui manque). Sans cela, le serveur vocal refuse de démarrer et dit quoi faire. Un serveur vocal trop ancien pour le Wakil en ligne est refusé : la console affiche « Liaison avec Wakil en erreur Unexpected server response: 426 », et en attendant sa mise à jour les appels WhatsApp sont refusés et le bouton « Appeler » du site est caché, plutôt que de décrocher des appels muets.

## Sur un serveur (VPS)

```
npm ci && npm test   # appel de bout en bout avec un faux WhatsApp et un faux Wakil (ffmpeg nécessaire)
docker compose up -d --build   # l'image installe aussi Python, Piper, la voix française, Vosk et l'oreille tunisienne
```

Installé automatiquement par le workflow « Serveur vocal » (`.github/workflows/voix.yml`) dès que `VPS_HOST` est rangé dans GitHub. Un seul serveur vocal à la fois : arrêtez celui du PC quand le VPS prend le relais.
