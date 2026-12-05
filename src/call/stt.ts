import { bytesToBase64 } from "../encoding";
import { workersAiTranscriber } from "../transcribe";
import type { Heard } from "./session";

/** Deepgram Nova-3 sur Workers AI : fait pour la parole en direct, bien plus rapide que Whisper. */
export const FAST_STT_MODEL = "@cf/deepgram/nova-3";
/** Devant la seconde écoute d'une phrase, dans le message envoyé à Wakil (voir la règle des appels dans prompt.ts). */
export const OTHER_EAR = "[Autre oreille] ";

export type CallTranscriber = (wav: Uint8Array) => Promise<string | Heard>;
/** L'oreille tunisienne du PC : WAV → ce qu'elle a entendu (vide : pas de parole). Échoue quand le PC ne peut pas répondre. */
export type TunisianEar = (wav: Uint8Array) => Promise<string>;

/** Ce que l'oreille demande au serveur vocal : l'ordre « transcribe » de la liaison (voir bridge-do.ts). */
export interface EarBridge {
  command(command: { type: "transcribe"; audio: string }, timeoutMs?: number): Promise<{ text?: string }>;
}

/** Durée d'un WAV PCM, d'après son en-tête (octets par seconde). */
function wavMs(wav: Uint8Array): number {
  if (wav.length < 44) return 0;
  const byteRate = new DataView(wav.buffer, wav.byteOffset, wav.byteLength).getUint32(28, true) || 32_000;
  return ((wav.length - 44) / byteRate) * 1000;
}

/**
 * L'oreille tunisienne du PC (le modèle LinTO de la darija, voir voix/src/stt.py). Le PC transcrit plus vite que la parole :
 * au-delà de 2 s plus la durée de la phrase (au plus 10 s), on n'attend plus, Nova-3 suffit.
 */
export function pcEar(bridge: EarBridge): TunisianEar {
  return async (wav) => {
    const timeoutMs = Math.min(10_000, 2_000 + Math.round(wavMs(wav)));
    const { text } = await bridge.command({ type: "transcribe", audio: bytesToBase64(wav) }, timeoutMs);
    return (text ?? "").trim();
  };
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** La part des mots écrits en lettres arabes. */
function arabicShare(text: string): number {
  const words = text.split(/\s+/).filter((word) => /\p{L}/u.test(word));
  return words.length ? words.filter((word) => /\p{Script=Arabic}/u.test(word)).length / words.length : 0;
}

/** Même phrase, aux majuscules et à la ponctuation près. */
function same(a: string, b: string): boolean {
  const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return plain(a) === plain(b);
}

/**
 * Les deux écoutes d'une phrase. Celle de l'oreille tunisienne passe d'abord quand l'écriture arabe y domine (le client
 * parle darija) ; sinon, le français de Nova-3 (le client parle français : l'oreille tunisienne le déforme). Wakil reçoit
 * les deux, l'écran n'affiche que la première.
 */
function combine(darja: string, french: string): string | Heard {
  if (!darja) return french;
  if (!french) return darja;
  const [first, second] = arabicShare(darja) >= 0.5 ? [darja, french] : [french, darja];
  if (same(first, second)) return first;
  return { text: `${first}\n${OTHER_EAR}${second}`, shown: first };
}

/**
 * Transcription d'une phrase de l'appel : Nova-3 en français (rapide) et, pour une entreprise en Tunisie, l'oreille
 * tunisienne du PC en même temps. Whisper seulement si personne n'a rien rendu et que le PC n'a pas pu écouter.
 * `log` reçoit le modèle utilisé et la durée, pour comparer dans les journaux.
 */
export function callTranscriber(ai: Ai, hint: string, log: (message: string) => void = () => {}, tunisian?: TunisianEar): CallTranscriber {
  const whisper = workersAiTranscriber(ai);

  /** Nova-3 : le texte (vide s'il n'entend rien), ou null s'il échoue. */
  async function french(wav: Uint8Array): Promise<string | null> {
    const started = Date.now();
    try {
      const result = (await (ai as any).run(FAST_STT_MODEL, {
        audio: { body: new Blob([wav]).stream(), contentType: "audio/wav" },
        language: "fr",
        smart_format: true,
        punctuate: true,
      })) as { results?: { channels?: { alternatives?: { transcript?: string; confidence?: number }[] }[] } };
      const best = result?.results?.channels?.[0]?.alternatives?.[0];
      const confidence = typeof best?.confidence === "number" ? `, confiance ${best.confidence.toFixed(2)}` : "";
      log(`Transcription Nova-3 : ${Date.now() - started} ms${confidence}`);
      return (best?.transcript ?? "").trim();
    } catch (err) {
      log(`Nova-3 échoué (${Date.now() - started} ms) : ${reason(err)}`);
      return null;
    }
  }

  /** L'oreille du PC : le texte (vide s'il n'entend rien), ou null s'il ne peut pas répondre (éteint, ancien, trop lent). */
  async function darja(wav: Uint8Array): Promise<string | null> {
    if (!tunisian) return null;
    const started = Date.now();
    try {
      const text = await tunisian(wav);
      log(`Transcription du PC (darja) : ${Date.now() - started} ms`);
      return text;
    } catch (err) {
      log(`Oreille du PC indisponible (${Date.now() - started} ms) : ${reason(err)}`);
      return null;
    }
  }

  return async (wav) => {
    const [tn, fr] = await Promise.all([darja(wav), french(wav)]);
    if (tn || fr) return combine(tn ?? "", fr ?? "");
    // Le PC a écouté sans rien entendre : pas de parole. Whisper inventerait une phrase sur ce bruit.
    if (tn === "") return "";
    const fallback = Date.now();
    const text = await whisper(wav, "audio/wav", hint);
    log(`Transcription Whisper : ${Date.now() - fallback} ms`);
    return text;
  };
}
