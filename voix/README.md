# Serveur vocal de Wakil

Décroche les appels WhatsApp de Wakil et relie leur son à Wakil (le Worker). Voir la section « Appels WhatsApp » du README principal.

- `src/server.js` : démarrage (`node src/server.js`), avec les réglages de l'environnement ou du fichier `.env`.
- `src/control.js` : liaison permanente avec le Worker (`/voice/bridge`), qui envoie ses ordres : `answer`, `start`, `offer`, `bind`, `remote`, `hangup`.
- `src/call.js` : un appel. WebRTC avec WhatsApp (Opus, 48 kHz) d'un côté, WebSocket avec Wakil (`/voice/ws`, PCM 16 kHz, réponses en MP3) de l'autre. Le client peut couper la parole à Wakil.
- `src/audio.js` : changement de débit, décodage MP3 (ffmpeg), lecture au rythme réel.
- `src/config.js`, `src/preparer.js` : les réglages, et leur préparation sur un PC.

Réglages (fichier `.env`, voir `.env.example`) : `WORKER_URL`, `BRIDGE_SECRET`, et facultativement `STUN_URLS`.

## Sur un PC (gratuit, pour essayer)

Le serveur vocal n'ouvre aucun port : il se connecte lui-même à Wakil (WebSocket) et à WhatsApp (WebRTC, en UDP sortant). Un PC derrière une box suffit. Les appels marchent tant que le PC est allumé et connecté, et que la fenêtre reste ouverte.

Windows (PowerShell) :

```powershell
winget install -e --id OpenJS.NodeJS.LTS
winget install -e --id Git.Git
winget install -e --id Gyan.FFmpeg
# fermer et rouvrir PowerShell, puis :
git clone https://github.com/yassine1158/Projet_wakil_whatsapp_buss.git wakil
cd wakil\voix
npm.cmd ci
node src/preparer.js   # crée .env avec un secret tout neuf, copié pour GitHub (BRIDGE_SECRET)
node src/server.js     # « Relié à Wakil » : c'est prêt
```

`npm.cmd` plutôt que `npm` : PowerShell bloque souvent le script `npm.ps1`. Si Windows demande d'autoriser Node.js sur le réseau, acceptez. Mise à jour : `git pull`, puis `npm.cmd ci`.

## Sur un serveur (VPS)

```
npm ci && npm test   # appel de bout en bout avec un faux WhatsApp et un faux Wakil (ffmpeg nécessaire)
docker compose up -d --build
```

Installé automatiquement par le workflow « Serveur vocal » (`.github/workflows/voix.yml`) dès que `VPS_HOST` est rangé dans GitHub. Un seul serveur vocal à la fois : arrêtez celui du PC quand le VPS prend le relais.
