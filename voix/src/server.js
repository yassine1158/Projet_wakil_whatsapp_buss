import { Control } from "./control.js";
import { CallManager } from "./manager.js";

/** Réglages lus dans l'environnement (voir voix/README.md). */
export function loadConfig(env = process.env) {
  const worker = (env.WORKER_URL ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(worker)) throw new Error("WORKER_URL manquant (par exemple https://wakil-whatsapp.exemple.workers.dev)");
  const secret = (env.BRIDGE_SECRET ?? "").trim();
  if (!secret) throw new Error("BRIDGE_SECRET manquant (le même secret que dans GitHub)");
  const stun = env.STUN_URLS ?? "stun:stun.cloudflare.com:3478,stun:stun.l.google.com:19302";
  return {
    workerWs: worker.replace(/^http/, "ws"),
    secret,
    iceServers: stun.split(",").map((s) => s.trim()).filter(Boolean).map((urls) => ({ urls })),
  };
}

const log = (message, err) => console.log(`${new Date().toISOString()} ${message}${err ? ` : ${err?.message ?? err}` : ""}`);

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  let control;
  const manager = new CallManager(config, log, (event) => control.send(event));
  control = new Control(config, manager, log);
  control.connect();
  log(`Serveur vocal de Wakil démarré (${config.workerWs})`);

  const shutdown = () => {
    log("Arrêt : les appels en cours sont raccrochés");
    manager.hangupAll();
    control.stop();
    setTimeout(() => process.exit(0), 500);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
