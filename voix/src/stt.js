import { JsonEngine } from "./engine.js";

/**
 * L'oreille tunisienne du PC : le modèle LinTO de la darija (src/stt.py, avec Vosk) tourne dans un processus à part,
 * lancé une fois et gardé en mémoire (voir engine.js). S'il plante ou se bloque, la phrase suivante le relance.
 */
export class LocalEars extends JsonEngine {
  /**
   * @param {{ command: string[], log: (message: string, err?: unknown) => void, timeoutMs?: number }} options
   */
  constructor({ command, log, timeoutMs = 20000 }) {
    super({ command, log, timeoutMs, name: "Moteur d'écoute", errorPrefix: "Oreille du PC" });
  }

  /**
   * @param {string} wav une phrase en WAV (PCM 16 bits mono), en base64
   * @returns {Promise<string>} ce que le moteur a entendu
   */
  async transcribe(wav) {
    const { text } = await this.request({ audio: wav });
    return typeof text === "string" ? text : "";
  }
}
