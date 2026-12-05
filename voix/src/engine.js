import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** Ce qu'on garde de la sortie d'erreur du moteur, pour expliquer une panne. */
const STDERR_KEEP = 2048;

/**
 * Un moteur du PC (la voix, l'oreille) : un programme lancé une fois et gardé en mémoire, à qui l'on parle par
 * lignes JSON. Il annonce { ready: true } quand il est prêt ; chaque requête { id, … } reçoit sa réponse { id, … },
 * ou { id, error }. S'il plante ou se bloque, la requête suivante le relance.
 */
export class JsonEngine {
  /**
   * @param {{ command: string[], log: (message: string, err?: unknown) => void, timeoutMs: number, name: string, errorPrefix: string }} options
   *   name : le moteur dans les messages (« Moteur de voix ») ; errorPrefix : devant l'erreur d'une requête (« Voix du PC »).
   */
  constructor({ command, log, timeoutMs, name, errorPrefix }) {
    this.command = command;
    this.log = log;
    this.timeoutMs = timeoutMs;
    this.name = name;
    this.errorPrefix = errorPrefix;
    this.child = null;
    this.starting = null;
    this.pending = new Map();
    this.nextId = 0;
  }

  /** Lance le moteur (un seul à la fois) et attend qu'il soit prêt. */
  start() {
    this.starting ??= this.launch();
    return this.starting;
  }

  /** Envoie une requête au moteur. @returns {Promise<object>} sa réponse */
  request(payload) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => this.timedOut(id), this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.start().then(
        () => {
          if (this.pending.has(id)) this.child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
        },
        () => {}, // la requête a déjà été rejetée avec la raison de l'arrêt
      );
    });
  }

  stop() {
    const child = this.child;
    if (!child) return;
    this.stopped(child, `${this.name} arrêté`, false);
    child.kill();
  }

  launch() {
    return new Promise((resolve, reject) => {
      const [program, ...args] = this.command;
      const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      this.child = child;
      this.log(`${this.name} lancé`);
      let stderr = "";
      let ready = false;
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (data) => (stderr = (stderr + data).slice(-STDERR_KEEP)));
      child.stdin.on("error", () => {}); // moteur déjà arrêté : la sortie l'explique
      createInterface({ input: child.stdout }).on("line", (line) => {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        if (message.ready === true) {
          ready = true;
          resolve();
        } else this.answer(message);
      });
      const failed = (reason) => {
        this.stopped(child, reason);
        if (!ready) reject(new Error(reason));
      };
      child.on("error", (err) => failed(`${this.name} introuvable : ${err.message}`));
      child.on("exit", (code, signal) => failed(`${this.name} arrêté (${code ?? signal}) : ${stderr.trim() || "sans message"}`));
    });
  }

  answer(message) {
    const waiting = this.pending.get(message.id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(message.id);
    if (message.error) waiting.reject(new Error(`${this.errorPrefix} : ${message.error}`));
    else waiting.resolve(message);
  }

  /** Une requête restée sans réponse : le moteur est bloqué, on le tue ; la requête suivante le relancera. */
  timedOut(id) {
    const waiting = this.pending.get(id);
    if (!waiting) return;
    this.pending.delete(id);
    waiting.reject(new Error(`${this.name} sans réponse`));
    const child = this.child;
    if (!child) return;
    this.stopped(child, `${this.name} bloqué : il sera relancé`);
    child.kill();
  }

  /** Le moteur s'arrête (panne, blocage ou arrêt voulu) : les requêtes en attente échouent, la prochaine relance. */
  stopped(child, reason, log = true) {
    if (this.child !== child) return;
    this.child = null;
    this.starting = null;
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error(reason));
    }
    this.pending.clear();
    if (log) this.log(reason);
  }
}
