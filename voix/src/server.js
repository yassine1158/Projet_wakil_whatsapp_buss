// Démarre le serveur vocal : « node src/server.js » (Docker, ou un PC Windows, Mac ou Linux).
import { existsSync } from "node:fs";
import { ENV_FILE, loadConfig, readEnvFile } from "./config.js";
import { Control } from "./control.js";
import { CallManager } from "./manager.js";
import { LocalVoice } from "./tts.js";

const log = (message, err) => console.log(`${new Date().toISOString()} ${message}${err ? ` : ${err?.message ?? err}` : ""}`);

// Sur un PC, les réglages sont dans voix/.env ; ce qui est déjà dans l'environnement (Docker) passe avant.
if (existsSync(ENV_FILE)) {
  for (const [key, value] of Object.entries(readEnvFile(ENV_FILE))) process.env[key] ??= value;
}

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`${err.message}\nSur un PC, lancez d'abord « node src/preparer.js » dans le dossier voix.`);
  process.exit(1);
}

// La voix d'abord : sans elle, le serveur décrocherait des appels muets.
const voice = new LocalVoice({ command: config.tts, log });
try {
  await voice.start();
} catch (err) {
  console.error(`La voix du PC ne démarre pas : ${err.message}\nLancez « node src/preparer.js » dans le dossier voix.`);
  process.exit(1);
}
log("Voix du PC prête");

let control;
const manager = new CallManager(config, log, (event) => control.send(event), voice);
control = new Control(config, manager, log);
control.connect();
log(`Serveur vocal de Wakil démarré (${config.workerWs})`);

const shutdown = () => {
  log("Arrêt : les appels en cours sont raccrochés");
  manager.hangupAll();
  control.stop();
  voice.stop();
  setTimeout(() => process.exit(0), 500);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
