import { voiceBridge } from "./call/bridge";
import type { Env } from "./types";

/** Synthèse vocale : texte → son en base64, ou null si elle échoue. */
export type Speaker = (text: string) => Promise<string | null>;

/** MP3 pour le site (appel et réponses parlées), OGG/Opus pour les notes vocales WhatsApp. */
export type AudioFormat = "mp3" | "ogg";

/** Ce que la voix demande au serveur vocal : l'ordre « speak » de la liaison (voir call/bridge-do.ts). */
export interface SpeechBridge {
  command(command: { type: "speak"; text: string; format: AudioFormat }): Promise<{ audio?: string }>;
}

/**
 * La voix de Wakil, fabriquée par le serveur vocal (le PC : Piper et la voix française fr_FR-siwis-medium),
 * sans service extérieur. PC éteint ou en panne : null (le texte, lui, part quand même), et une ligne au journal.
 */
export function bridgeSpeaker(bridge: SpeechBridge, format: AudioFormat = "mp3", log = (m: string, e: unknown) => console.error(m, e)): Speaker {
  return async (text) => {
    try {
      const { audio } = await bridge.command({ type: "speak", text, format });
      return audio || null;
    } catch (err) {
      log("Voix du PC indisponible", err);
      return null;
    }
  };
}

/** La voix de Wakil sur le site (appel en direct et réponses parlées), en MP3. */
export function speakerFor(env: Env): Speaker {
  return bridgeSpeaker(voiceBridge(env), "mp3");
}
