import { describe, expect, it } from "vitest";
import { callTranscriber, FAST_STT_MODEL, OTHER_EAR, pcEar } from "../src/call/stt";
import { bytesToBase64 } from "../src/encoding";

function fakeAi(models: Record<string, (input: any) => unknown>) {
  const calls: { model: string; input: any }[] = [];
  const ai = {
    async run(model: string, input: any) {
      calls.push({ model, input });
      return models[model](input);
    },
  } as unknown as Ai;
  return { ai, calls };
}

const WAV = new Uint8Array([82, 73, 70, 70]);
const nova = (text: string) => ({ results: { channels: [{ alternatives: [{ transcript: text }] }] } });

describe("callTranscriber", () => {
  it("transcrit avec Nova-3 en français", async () => {
    const { ai, calls } = fakeAi({ [FAST_STT_MODEL]: () => nova(" Je veux 100 poussins. ") });
    expect(await callTranscriber(ai, "Poussin")(WAV)).toBe("Je veux 100 poussins.");
    expect(calls).toHaveLength(1);
    expect(calls[0].input).toMatchObject({ language: "fr", audio: { contentType: "audio/wav" } });
    expect(calls[0].input.audio.body).toBeInstanceOf(ReadableStream);
  });

  it("passe à Whisper si Nova-3 échoue ou ne rend rien", async () => {
    const logs: string[] = [];
    const failing = fakeAi({
      [FAST_STT_MODEL]: () => {
        throw new Error("5007: model not found");
      },
      "@cf/openai/whisper-large-v3-turbo": () => ({ text: "Bonjour" }),
    });
    expect(await callTranscriber(failing.ai, "", (m) => logs.push(m))(WAV)).toBe("Bonjour");
    expect(logs[0]).toMatch(/Nova-3 échoué.*5007/);

    const empty = fakeAi({ [FAST_STT_MODEL]: () => nova(""), "@cf/openai/whisper-large-v3-turbo": () => ({ text: "Bonsoir" }) });
    expect(await callTranscriber(empty.ai, "")(WAV)).toBe("Bonsoir");
  });
});

describe("callTranscriber, entreprise en Tunisie : l'oreille du PC (darja) et Nova-3 (français) ensemble", () => {
  const DARJA = "نحب تلاث مية كيس سيمان";
  const FRENCH = "Je veux trois cents sacs de ciment.";
  const WHISPER = "@cf/openai/whisper-large-v3-turbo";

  /** Un faux pont vers le PC : rend `result` à l'ordre « transcribe », ou échoue. */
  function pc(result: string | Error) {
    const asked: { command: { type: string; audio: string }; timeoutMs?: number }[] = [];
    const bridge = {
      async command(command: { type: "transcribe"; audio: string }, timeoutMs?: number) {
        asked.push({ command, timeoutMs });
        if (result instanceof Error) throw result;
        return { text: result };
      },
    };
    return { asked, ear: pcEar(bridge) };
  }

  it("darja : l'oreille du PC d'abord, Nova-3 ensuite pour Wakil, la darja seule à l'écran", async () => {
    const { ai, calls } = fakeAi({ [FAST_STT_MODEL]: () => nova("Nous habitons la mie qui suit.") });
    const heard = await callTranscriber(ai, "", () => {}, pc(DARJA).ear)(WAV);
    expect(heard).toEqual({ text: `${DARJA}\n${OTHER_EAR}Nous habitons la mie qui suit.`, shown: DARJA });
    expect(calls.map((c) => c.model)).toEqual([FAST_STT_MODEL]);
  });

  it("un client qui parle français : Nova-3 d'abord", async () => {
    const { ai } = fakeAi({ [FAST_STT_MODEL]: () => nova(FRENCH) });
    const garbled = "je voudrais quand des trois son sac de ciment بونجور";
    expect(await callTranscriber(ai, "", () => {}, pc(garbled).ear)(WAV)).toEqual({ text: `${FRENCH}\n${OTHER_EAR}${garbled}`, shown: FRENCH });
  });

  it("la même phrase entendue par les deux oreilles ne passe qu'une fois", async () => {
    const { ai } = fakeAi({ [FAST_STT_MODEL]: () => nova("D'accord.") });
    expect(await callTranscriber(ai, "", () => {}, pc("d'accord").ear)(WAV)).toBe("D'accord.");
  });

  it("PC éteint, ancien ou en panne : Nova-3 seul, et la raison au journal", async () => {
    const logs: string[] = [];
    const { ai } = fakeAi({ [FAST_STT_MODEL]: () => nova(FRENCH) });
    expect(await callTranscriber(ai, "", (m) => logs.push(m), pc(new Error("Ordre inconnu : transcribe")).ear)(WAV)).toBe(FRENCH);
    expect(logs.join("\n")).toMatch(/Oreille du PC indisponible.*Ordre inconnu/);
  });

  it("Nova-3 n'entend rien : la darja seule, sans attendre Whisper", async () => {
    const { ai, calls } = fakeAi({ [FAST_STT_MODEL]: () => nova(""), [WHISPER]: () => ({ text: "Whisper" }) });
    expect(await callTranscriber(ai, "", () => {}, pc(DARJA).ear)(WAV)).toBe(DARJA);
    expect(calls.map((c) => c.model)).toEqual([FAST_STT_MODEL]);
  });

  it("aucune parole pour les deux oreilles : rien, et Whisper n'invente rien sur le bruit", async () => {
    const { ai, calls } = fakeAi({ [FAST_STT_MODEL]: () => nova(""), [WHISPER]: () => ({ text: "Merci d'avoir regardé." }) });
    expect(await callTranscriber(ai, "", () => {}, pc("").ear)(WAV)).toBe("");
    expect(calls.map((c) => c.model)).toEqual([FAST_STT_MODEL]);
  });

  it("PC indisponible et Nova-3 sans rien : Whisper en dernier secours, comme avant", async () => {
    const { ai } = fakeAi({ [FAST_STT_MODEL]: () => nova(""), [WHISPER]: () => ({ text: "Bonsoir" }) });
    expect(await callTranscriber(ai, "", () => {}, pc(new Error("Serveur vocal déconnecté")).ear)(WAV)).toBe("Bonsoir");
  });

  it("pcEar envoie la phrase au PC en base64, avec 2 s de délai plus sa durée, au plus 10 s", async () => {
    const second = new Uint8Array(44 + 32000);
    const { asked, ear } = pc(DARJA);
    expect(await ear(second)).toBe(DARJA);
    expect(asked[0]).toEqual({ command: { type: "transcribe", audio: bytesToBase64(second) }, timeoutMs: 3000 });
    await ear(new Uint8Array(44 + 32000 * 15));
    expect(asked[1].timeoutMs).toBe(10_000);
  });
});
