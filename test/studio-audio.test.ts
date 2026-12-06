import { describe, expect, it } from "vitest";
import { parseWav } from "../src/studio/wav";

/** Les calculs de son de la page Studio (public/app/studio-audio.js), faits dans le navigateur avant l'envoi. */
interface StudioAudio {
  resample(input: Float32Array, from: number, to: number): Float32Array;
  encodeWav(samples: Float32Array, rate: number): Uint8Array;
  trimSilence(samples: Float32Array, rate: number): Float32Array;
  checkLevel(samples: Float32Array): { peak: number; tooQuiet: boolean; clipped: boolean };
}
const path = "../public/app/studio-audio.js";
const audio = (await import(/* @vite-ignore */ path)) as StudioAudio;

const tone = (freq: number, rate: number, seconds: number, amp = 0.5) =>
  Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / rate));
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
const crossings = (x: Float32Array) => x.reduce((n, v, i) => (i && Math.sign(v) !== Math.sign(x[i - 1]) ? n + 1 : n), 0);

describe("le son de la page Studio, avant l'envoi", () => {
  it("ramène le micro (48 000 ou 44 100 Hz) à 22 050 Hz sans changer la voix : durée, hauteur, volume", () => {
    for (const from of [48000, 44100]) {
      const out = audio.resample(tone(440, from, 1), from, 22050);
      expect(out.length).toBe(22050);
      const middle = out.subarray(2000, 20050); // 18 050 échantillons, loin des bords
      expect(rms(middle)).toBeCloseTo(0.5 / Math.SQRT2, 2);
      expect(Math.abs(crossings(middle) - (2 * 440 * 18050) / 22050)).toBeLessThanOrEqual(2);
    }
  });

  it("enlève les aigus que 22 050 Hz ne peut pas garder, au lieu de les replier en sifflement", () => {
    expect(rms(audio.resample(tone(15000, 48000, 1), 48000, 22050).subarray(2000, 20000))).toBeLessThan(0.005);
    expect(rms(audio.resample(tone(8000, 48000, 1), 48000, 22050).subarray(2000, 20000))).toBeGreaterThan(0.33);
  });

  it("écrit un WAV que le Worker accepte, sans déborder au-delà de ±1", () => {
    expect(parseWav(audio.encodeWav(tone(440, 22050, 1.2), 22050))).toEqual({ sampleRate: 22050, seconds: 1.2 });
    const loud = audio.encodeWav(Float32Array.of(2, -2, 0.5, -0.5), 22050);
    const view = new DataView(loud.buffer, loud.byteOffset + 44);
    expect([0, 2, 4, 6].map((at) => view.getInt16(at, true))).toEqual([32767, -32768, 16384, -16384]);
  });

  it("retire le silence au début et à la fin, en gardant un quart de seconde de chaque côté", () => {
    const rate = 22050;
    const take = new Float32Array(rate * 3);
    take.set(tone(300, rate, 1, 0.3), rate);
    for (let i = 0; i < take.length; i++) take[i] += 0.0005 * Math.sin(i * 12.9898); // souffle de la pièce
    const out = audio.trimSilence(take, rate);
    expect(Math.abs(out.length - rate * 1.5)).toBeLessThan(rate * 0.03);
    const silent = new Float32Array(rate);
    expect(audio.trimSilence(silent, rate).length).toBe(rate); // rien à garder : on ne coupe rien
  });

  it("dit si la prise est trop faible ou saturée", () => {
    expect(audio.checkLevel(tone(300, 48000, 1, 0.03))).toMatchObject({ tooQuiet: true, clipped: false });
    expect(audio.checkLevel(tone(300, 48000, 1, 0.5))).toMatchObject({ tooQuiet: false, clipped: false });
    const clipped = tone(300, 48000, 1, 1.6).map((v) => Math.max(-1, Math.min(1, v)));
    expect(audio.checkLevel(clipped)).toMatchObject({ tooQuiet: false, clipped: true });
  });
});
