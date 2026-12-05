import WebSocket from "ws";

const PING_MS = 25_000;
const MAX_BACKOFF_MS = 30_000;
/** Version du dialogue avec Wakil : 2 = la voix est fabriquée ici (« say », « speak »). Wakil refuse un serveur vocal plus ancien. */
const PROTOCOL = 2;

/**
 * Liaison permanente avec Wakil (GET /voice/bridge) : le Worker y envoie ses ordres
 * (décrocher, appeler, raccrocher) et le serveur vocal y signale la fin des appels.
 * Se reconnecte tout seul si la liaison tombe.
 */
export class Control {
  /**
   * @param {{ workerWs: string, secret: string }} config
   * @param {{ handle: (command: object) => Promise<object> }} manager
   * @param {(message: string, err?: unknown) => void} log
   */
  constructor(config, manager, log) {
    this.config = config;
    this.manager = manager;
    this.log = log;
    this.ws = null;
    this.backoff = 1000;
    this.pingTimer = null;
    this.stopped = false;
  }

  connect() {
    if (this.stopped) return;
    const ws = new WebSocket(`${this.config.workerWs}/voice/bridge?protocole=${PROTOCOL}`, { headers: { authorization: `Bearer ${this.config.secret}` } });
    this.ws = ws;
    ws.on("open", () => {
      this.log("Relié à Wakil");
      this.backoff = 1000;
      this.pingTimer = setInterval(() => this.send({ type: "ping" }), PING_MS);
    });
    ws.on("message", (data) => this.onMessage(String(data)));
    // Un refus du Worker (401, 404…) arrive ici comme une erreur, puis « close » relance la connexion.
    ws.on("error", (err) => {
      const message = String(err?.message ?? err);
      this.log("Liaison avec Wakil en erreur", /\b(401|403)\b/.test(message) ? `${message} : vérifiez BRIDGE_SECRET` : /\b404\b/.test(message) ? `${message} : vérifiez WORKER_URL` : message);
    });
    ws.on("close", () => {
      clearInterval(this.pingTimer);
      if (this.stopped) return;
      setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    });
  }

  async onMessage(raw) {
    let command;
    try {
      command = JSON.parse(raw);
    } catch {
      return;
    }
    if (!command?.id || command.type === "pong") return;
    try {
      const result = await this.manager.handle(command);
      this.send({ type: "result", id: command.id, ok: true, result });
    } catch (err) {
      this.log(`Ordre ${command.type} échoué`, err?.message ?? err);
      this.send({ type: "result", id: command.id, ok: false, error: String(err?.message ?? err) });
    }
  }

  send(message) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  stop() {
    this.stopped = true;
    clearInterval(this.pingTimer);
    try {
      this.ws?.close(1000, "Arrêt");
    } catch {}
  }
}
