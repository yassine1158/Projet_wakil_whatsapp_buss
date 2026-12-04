# Serveur vocal de Wakil : décroche les appels WhatsApp et les relie à Wakil.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates python3 python3-venv && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# La voix : Piper dans /app/.venv, la voix française dans /app/modeles (les chemins par défaut du serveur vocal).
COPY requirements.txt ./
RUN python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r requirements.txt
COPY src ./src
RUN node src/telecharger-voix.js
USER node
CMD ["node", "src/server.js"]
