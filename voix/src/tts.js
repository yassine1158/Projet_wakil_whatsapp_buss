import { JsonEngine } from "./engine.js";

/**
 * La voix du PC : le moteur Piper (src/tts.py) tourne dans un processus à part, lancé une fois et gardé
 * en mémoire (voir engine.js). S'il plante ou se bloque, la phrase suivante le relance.
 */
export class LocalVoice extends JsonEngine {
  /**
   * @param {{ command: string[], log: (message: string, err?: unknown) => void, timeoutMs?: number }} options
   */
  constructor({ command, log, timeoutMs = 15000 }) {
    super({ command, log, timeoutMs, name: "Moteur de voix", errorPrefix: "Voix du PC" });
  }

  /** @returns {Promise<{ samples: Int16Array, sampleRate: number }>} PCM 16 bits mono */
  async synthesize(text, voice = "fr") {
    const message = await this.request({ voice, text });
    const bytes = Buffer.from(message.audio ?? "", "base64");
    // Copie : un Buffer peut commencer à une adresse impaire, qu'un Int16Array refuse.
    const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.length & ~1)));
    return { samples, sampleRate: message.sampleRate };
  }
}
