// Le bouton « Appeler » du site écoute exactement comme le serveur vocal : la même oreille (voix/src/listener.js,
// testée dans voix/test/listener.test.js) est recopiée en tête de public/wakil-chat.js. Ce test leur fait écouter les mêmes appels.
import { describe, expect, it } from "vitest";
import LEVELS from "../voix/test/fixtures/niveaux.json";

type Out = { send: (chunk: Int16Array) => void; interrupt: () => void };
type Ear = { push(mono: Int16Array, sampleRate: number, playing: boolean, playedLevel: number): void };
type EarClass = new (out: Out) => Ear;
type Call = { clientDb: number | null; clientMs: number; clientLevels: number[]; echoDb: number | null; noiseDb: number };

const RATE = 48000;
const FRAME = RATE / 100;
const WAKIL = LEVELS.wakil.niveaux;
const WAKIL_MS = WAKIL.length * 10;
const dbfs = (db: number) => 10 ** (db / 20);

/**
 * Ce que fait l'oreille pendant un appel simulé, trame de 10 ms par trame (comme dans voix/test/listener.test.js) :
 * chaque paquet envoyé (taille et somme de ses échantillons) et chaque coupure de parole, à la trame près.
 */
function listen(Ear: EarClass, call: Call): string[] {
  const events: string[] = [];
  let t = 0;
  let cutAt: number | null = null;
  const ear = new Ear({
    send: (chunk) => events.push(`${t} paquet ${chunk.length} ${chunk.reduce((sum, x) => sum + x, 0)}`),
    interrupt: () => (events.push(`${t} coupure`), (cutAt ??= t)),
  });
  const playing = (ms: number) => ms >= 0 && ms < Math.min(WAKIL_MS, cutAt ?? Infinity);
  const played = (ms: number) => (playing(ms) ? WAKIL[Math.floor(ms / 10)] : 0);
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * Math.sqrt(3) * dbfs(call.noiseDb) * 32768;
  for (let n = 0; t < WAKIL_MS + 1500; t += 10, n += FRAME) {
    const frame = new Int16Array(FRAME);
    const k = (t - call.clientMs) / 10;
    const client = call.clientDb !== null && k >= 0 && k < call.clientLevels.length ? call.clientLevels[k] * dbfs(call.clientDb) : 0;
    const echo = call.echoDb !== null ? played(t - 250) * dbfs(call.echoDb) : 0;
    for (let i = 0; i < FRAME; i++) {
      const s = 32768 * Math.SQRT2 * (client * Math.sin((2 * Math.PI * 250 * (n + i)) / RATE) + echo * Math.sin((2 * Math.PI * 400 * (n + i)) / RATE));
      frame[i] = Math.max(-32768, Math.min(32767, Math.round(s + noise())));
    }
    ear.push(frame, RATE, playing(t), played(t) * dbfs(-20));
  }
  return events;
}

describe("l'oreille du bouton « Appeler » du site", () => {
  it("est celle du serveur vocal : mêmes paquets envoyés, mêmes coupures de parole, sur les mêmes appels", async () => {
    const widget = "../public/wakil-chat.js";
    const voix = "../voix/src/listener.js";
    await import(widget); // hors navigateur, le script du chat ne fait que donner son oreille
    const Site = (globalThis as unknown as { WakilEcoute: { CallerListener: EarClass } }).WakilEcoute.CallerListener;
    const { CallerListener: Pc } = (await import(voix)) as { CallerListener: EarClass };

    const calls: Call[] = [
      { clientDb: null, clientMs: 0, clientLevels: [], echoDb: -27, noiseDb: -60 }, // l'écho seul
      { clientDb: null, clientMs: 0, clientLevels: [], echoDb: null, noiseDb: -33 }, // un endroit animé
    ];
    for (const clientLevels of [LEVELS.client.niveaux, LEVELS.allo.niveaux, LEVELS.oui.niveaux]) {
      for (const clientDb of [-34, -22]) {
        for (const clientMs of [200, WAKIL_MS - 300]) {
          for (const echoDb of [null, -27]) calls.push({ clientDb, clientMs, clientLevels, echoDb, noiseDb: -60 });
        }
      }
    }
    for (const call of calls) expect(listen(Site, call), JSON.stringify({ ...call, clientLevels: call.clientLevels.length })).toEqual(listen(Pc, call));

    // Ces appels font bien couper la parole, envoyer une phrase ou laisser passer un mot glissé.
    const phrase = listen(Pc, { clientDb: -22, clientMs: 200, clientLevels: LEVELS.client.niveaux, echoDb: null, noiseDb: -60 });
    expect(phrase.some((e) => e.endsWith("coupure"))).toBe(true);
    const allo = listen(Pc, { clientDb: -22, clientMs: 200, clientLevels: LEVELS.allo.niveaux, echoDb: null, noiseDb: -60 });
    expect(allo.some((e) => e.endsWith("coupure"))).toBe(false);
    const end = listen(Pc, { clientDb: -22, clientMs: WAKIL_MS - 300, clientLevels: LEVELS.client.niveaux, echoDb: null, noiseDb: -60 });
    expect(end.filter((e) => e.includes("paquet") && Number(e.split(" ")[0]) < WAKIL_MS + 700).length).toBeGreaterThan(0);
  });
});
