import { workersAiTranscriber } from "../transcribe";
import type { Language } from "../types";

/** Deepgram Nova-3 sur Workers AI : fait pour la parole en direct, bien plus rapide que Whisper. */
export const FAST_STT_MODEL = "@cf/deepgram/nova-3";

/**
 * Ce que Nova-3 écoute, selon la langue des clients de l'entreprise. « multi » : ses 55 langues, dont l'arabe et le
 * français, même mélangés dans une phrase, comme parlent les Tunisiens.
 */
const NOVA_LANGUAGE: Record<Language, string> = { fr: "fr", tn: "multi" };

export type CallTranscriber = (wav: Uint8Array) => Promise<string>;

type NovaResult = { results?: { channels?: { alternatives?: { transcript?: string; languages?: string[] }[] }[] } };

/**
 * Transcription d'une phrase de l'appel : Nova-3 d'abord (rapide), Whisper si Nova-3 échoue ou ne rend rien.
 * `log` reçoit le modèle utilisé, la durée et les langues reconnues, pour comparer dans les journaux.
 */
export function callTranscriber(ai: Ai, hint: string, log: (message: string) => void = () => {}, language: Language = "fr"): CallTranscriber {
  const whisper = workersAiTranscriber(ai);
  return async (wav) => {
    const started = Date.now();
    try {
      const result = (await (ai as any).run(FAST_STT_MODEL, {
        audio: { body: new Blob([wav]).stream(), contentType: "audio/wav" },
        language: NOVA_LANGUAGE[language],
        smart_format: true,
        punctuate: true,
      })) as NovaResult;
      const best = result?.results?.channels?.[0]?.alternatives?.[0];
      const text = (best?.transcript ?? "").trim();
      const languages = best?.languages?.length ? ` (langues : ${best.languages.join(", ")})` : "";
      log(`Transcription Nova-3 : ${Date.now() - started} ms${languages}`);
      if (text) return text;
    } catch (err) {
      log(`Nova-3 échoué (${Date.now() - started} ms) : ${err instanceof Error ? err.message : String(err)}`);
    }
    const fallback = Date.now();
    const text = await whisper(wav, "audio/wav", hint);
    log(`Transcription Whisper : ${Date.now() - fallback} ms`);
    return text;
  };
}
