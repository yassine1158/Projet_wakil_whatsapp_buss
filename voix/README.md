# Serveur vocal de Wakil

Décroche les appels WhatsApp de Wakil et relie leur son à Wakil (le Worker). Voir la section « Appels WhatsApp » du README principal.

- `src/control.js` : liaison permanente avec le Worker (`/voice/bridge`), qui envoie ses ordres : `answer`, `start`, `offer`, `bind`, `remote`, `hangup`.
- `src/call.js` : un appel. WebRTC avec WhatsApp (Opus, 48 kHz) d'un côté, WebSocket avec Wakil (`/voice/ws`, PCM 16 kHz, réponses en MP3) de l'autre. Le client peut couper la parole à Wakil.
- `src/audio.js` : changement de débit, décodage MP3 (ffmpeg), lecture au rythme réel.

Réglages (fichier `.env`, voir `.env.example`) : `WORKER_URL`, `BRIDGE_SECRET`, et facultativement `STUN_URLS`.

```
npm ci && npm test   # appel de bout en bout avec un faux WhatsApp et un faux Wakil
docker compose up -d --build
```

Installé automatiquement par le workflow « Serveur vocal » (`.github/workflows/voix.yml`).
