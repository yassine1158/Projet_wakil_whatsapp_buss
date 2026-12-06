import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { darjaCount, darjaNumber, darjaPrice } from "../src/studio/darja-numbers";
import { metadataLine, tarHeader, tarStream } from "../src/studio/tar";
import { MAX_TAKE_BYTES, parseWav } from "../src/studio/wav";

describe("les nombres en darija, en toutes lettres", () => {
  it("de zéro à un million", () => {
    const cases: [number, string][] = [
      [0, "صفر"], [1, "واحد"], [2, "زوز"], [7, "سبعة"], [10, "عشرة"], [11, "حداش"], [12, "ثناش"], [19, "تسعطاش"],
      [20, "عشرين"], [21, "واحد وعشرين"], [22, "اثنين وعشرين"], [45, "خمسة وأربعين"], [99, "تسعة وتسعين"],
      [100, "مية"], [101, "مية وواحد"], [200, "ميتين"], [350, "ثلاث مية وخمسين"], [999, "تسع مية وتسعة وتسعين"],
      [1000, "ألف"], [1250, "ألف وميتين وخمسين"], [2000, "ألفين"], [2500, "ألفين وخمس مية"], [3000, "ثلاث آلاف"],
      [10000, "عشرة آلاف"], [11000, "حداش ألف"], [25000, "خمسة وعشرين ألف"], [100000, "مية ألف"], [250000, "ميتين وخمسين ألف"],
    ];
    for (const [n, words] of cases) expect(darjaNumber(n), String(n)).toBe(words);
  });

  it("refuse ce qui n'est pas un entier de 0 à 999 999", () => {
    for (const n of [-1, 1.5, 1_000_000, Number.NaN]) expect(() => darjaNumber(n)).toThrow();
  });

  it("compte des choses : singulier, « زوز » et pluriel de 3 à 10, singulier au-delà", () => {
    expect(darjaCount(1, "شكارة", "شكاير")).toBe("شكارة");
    expect(darjaCount(2, "شكارة", "شكاير")).toBe("زوز شكاير");
    expect(darjaCount(5, "شكارة", "شكاير")).toBe("خمسة شكاير");
    expect(darjaCount(10, "شكارة", "شكاير")).toBe("عشرة شكاير");
    expect(darjaCount(11, "شكارة", "شكاير")).toBe("حداش شكارة");
    expect(darjaCount(20, "شكارة", "شكاير")).toBe("عشرين شكارة");
  });

  it("dit un prix en dinars et millimes", () => {
    expect(darjaPrice(1000)).toBe("دينار");
    expect(darjaPrice(2000)).toBe("دينارين");
    expect(darjaPrice(5000)).toBe("خمسة دينارات");
    expect(darjaPrice(20000)).toBe("عشرين دينار");
    expect(darjaPrice(2500)).toBe("دينارين وخمس مية مليم");
    expect(darjaPrice(750)).toBe("سبع مية وخمسين مليم");
    expect(darjaPrice(12350)).toBe("ثناش دينار وثلاث مية وخمسين مليم");
  });
});

/** Un WAV PCM 16 bits : `seconds` de silence. */
function wav({ rate = 22050, channels = 1, bits = 16, seconds = 1, format = 1 } = {}): Uint8Array {
  const data = Math.round(seconds * rate) * channels * (bits / 8);
  const bytes = new Uint8Array(44 + data);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => (bytes[at + i] = c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + data, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, format, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * (bits / 8), true); view.setUint16(32, channels * (bits / 8), true); view.setUint16(34, bits, true);
  text(36, "data"); view.setUint32(40, data, true);
  return bytes;
}

describe("une prise du studio : WAV PCM 16 bits mono, 22 050 Hz ou plus", () => {
  it("accepte une prise juste, et en donne la durée", () => {
    expect(parseWav(wav({ seconds: 2 }))).toMatchObject({ sampleRate: 22050, seconds: 2 });
    expect(parseWav(wav({ rate: 48000, seconds: 1.5 }))).toMatchObject({ sampleRate: 48000, seconds: 1.5 });
  });

  it("refuse le reste, avec la raison", () => {
    expect(() => parseWav(new TextEncoder().encode("pas un son du tout, vraiment pas".repeat(3)))).toThrow(/WAV/);
    expect(() => parseWav(wav({ channels: 2 }))).toThrow(/mono/);
    expect(() => parseWav(wav({ bits: 8 }))).toThrow(/16 bits/);
    expect(() => parseWav(wav({ format: 3, bits: 16 }))).toThrow(/PCM/);
    expect(() => parseWav(wav({ rate: 16000 }))).toThrow(/22 050 Hz/);
    expect(() => parseWav(wav({ seconds: 0.3 }))).toThrow(/courte/);
    expect(() => parseWav(wav({ seconds: 31 }))).toThrow(/longue/);
  });

  it("tient dans une ligne SQLite d'un Durable Object (2 Mo), avec son texte", () => {
    expect(MAX_TAKE_BYTES).toBeLessThan(2_000_000);
    expect(wav({ seconds: 15 }).length).toBeLessThan(MAX_TAKE_BYTES);
  });
});

describe("l'archive d'entraînement : TAR (ustar), metadata.csv au format LJSpeech", () => {
  it("écrit un en-tête de 512 octets avec sa somme de contrôle", () => {
    const header = tarHeader("wavs/tn-0001.wav", 1234, 1_700_000_000);
    expect(header.length).toBe(512);
    expect(new TextDecoder().decode(header.subarray(257, 262))).toBe("ustar");
    const stored = parseInt(new TextDecoder().decode(header.subarray(148, 154)), 8);
    const sum = [...header].reduce((s, b, i) => s + (i >= 148 && i < 156 ? 32 : b), 0);
    expect(stored).toBe(sum);
    expect(parseInt(new TextDecoder().decode(header.subarray(124, 135)), 8)).toBe(1234);
  });

  it("une ligne par prise : « id|texte », sans barre ni retour à la ligne dans le texte", () => {
    expect(metadataLine("tn-0001", "عسلامة، مرحبا بيك")).toBe("tn-0001|عسلامة، مرحبا بيك");
    expect(metadataLine("tn-0002", " نحب | زوز\nشكاير ")).toBe("tn-0002|نحب زوز شكاير");
  });

  it("s'ouvre avec tar, fichier par fichier, octet pour octet", async () => {
    const files = [
      { name: "wavs/tn-0001.wav", data: wav({ seconds: 0.6 }) },
      { name: "wavs/tn-0002.wav", data: new Uint8Array(512).fill(7) },
      { name: "metadata.csv", data: new TextEncoder().encode("tn-0001|عسلامة\ntn-0002|بالسلامة\n") },
    ];
    async function* entries() {
      for (const file of files) yield file;
    }
    const bytes = new Uint8Array(await new Response(tarStream(entries())).arrayBuffer());
    expect(bytes.length % 512).toBe(0);
    const dir = mkdtempSync(join(tmpdir(), "studio-"));
    try {
      writeFileSync(join(dir, "voix.tar"), bytes);
      const tar = spawnSync("tar", ["-xf", "voix.tar"], { cwd: dir, encoding: "utf8" });
      if (tar.error) return; // pas de tar sur cette machine
      expect(tar.status, tar.stderr).toBe(0);
      for (const file of files) expect(new Uint8Array(readFileSync(join(dir, file.name)))).toEqual(file.data);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
