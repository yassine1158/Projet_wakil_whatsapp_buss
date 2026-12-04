import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** Ce qu'on garde de la sortie d'erreur du moteur, pour expliquer une panne. */
const STDERR_KEEP = 2048;

/**
 * La voix du PC : le moteur Piper (src/tts.py) tourne dans un processus à part, lancé une fois et gardé
 * en mémoire. On lui parle par lignes JSON (voir tts.py). S'il plante ou se bloque, la phrase suivante le relance.
 */
export class LocalVoice {
  /**
   * @param {{ command: string[], log: (message: string, err?: unknown) => void, timeoutMs?: number }} options
   */
  constructor({ command, log, timeoutMs = 15000 }) {
    this.command = command;
    this.log = log;
    this.timeoutMs = timeoutMs;
    this.child = null;
    this.starting = null;
    this.pending = new Map();
    this.nextId = 0;
  }

  /** Lance le moteur (un seul à la fois) et attend qu'il ait chargé ses voix. */
  start() {
    this.starting ??= this.launch();
    return this.starting;
  }

  /** @returns {Promise<{ samples: Int16Array, sampleRate: number }>} PCM 16 bits mono */
  synthesize(text, voice = "fr") {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => this.timedOut(id), this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.start().then(
        () => {
          if (this.pending.has(id)) this.child.stdin.write(`${JSON.stringify({ id, voice, text })}\n`);
        },
        () => {}, // la requête a déjà été rejetée avec la raison de l'arrêt
      );
    });
  }

  stop() {
    const child = this.child;
    if (!child) return;
    this.stopped(child, "Moteur de voix arrêté", false);
    child.kill();
  }

  launch() {
    return new Promise((resolve, reject) => {
      const [program, ...args] = this.command;
      const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      this.child = child;
      this.log("Moteur de voix lancé");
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
      child.on("error", (err) => failed(`Moteur de voix introuvable : ${err.message}`));
      child.on("exit", (code, signal) => failed(`Moteur de voix arrêté (${code ?? signal}) : ${stderr.trim() || "sans message"}`));
    });
  }

  answer(message) {
    const waiting = this.pending.get(message.id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(message.id);
    if (message.error) {
      waiting.reject(new Error(`Voix du PC : ${message.error}`));
      return;
    }
    const bytes = Buffer.from(message.audio ?? "", "base64");
    // Copie : un Buffer peut commencer à une adresse impaire, qu'un Int16Array refuse.
    const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.length & ~1)));
    waiting.resolve({ samples, sampleRate: message.sampleRate });
  }

  /** Une phrase restée sans réponse : le moteur est bloqué, on le tue ; la phrase suivante le relancera. */
  timedOut(id) {
    const waiting = this.pending.get(id);
    if (!waiting) return;
    this.pending.delete(id);
    waiting.reject(new Error("Moteur de voix sans réponse"));
    const child = this.child;
    if (!child) return;
    this.stopped(child, "Moteur de voix bloqué : il sera relancé");
    child.kill();
  }

  /** Le moteur s'arrête (panne, blocage ou arrêt voulu) : les phrases en attente échouent, le prochain appel relance. */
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
