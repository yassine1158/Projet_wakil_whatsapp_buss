// La vraie voix du PC (Piper et fr_FR-siwis-medium). Sautés tant que « node src/preparer.js » ne les a pas installés.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { level } from "../src/audio.js";
import { defaultTtsCommand, FRENCH_VOICE, MODELS_DIR, venvPython } from "../src/installation.js";
import { LocalVoice } from "../src/tts.js";

const installed = existsSync(venvPython()) && existsSync(join(MODELS_DIR, FRENCH_VOICE.model));

describe("la vraie voix du PC (Piper)", { skip: installed ? false : "Piper ou la voix manquent : lancez node src/preparer.js" }, () => {
  it("dit une phrase de 10 mots en moins de 500 ms", { timeout: 60000 }, async () => {
    const voice = new LocalVoice({ command: defaultTtsCommand(), log: () => {} });
    try {
      await voice.synthesize("Bonjour."); // chauffe
      const t = performance.now();
      const { samples, sampleRate } = await voice.synthesize("Bonjour, votre commande de deux sacs sera livrée demain matin.");
      const ms = performance.now() - t;
      assert.equal(sampleRate, 22050);
      const seconds = samples.length / sampleRate;
      assert.ok(seconds > 1.5 && seconds < 8, `${seconds} s`);
      assert.ok(level(samples) > 0.02);
      assert.ok(ms < 500, `${Math.round(ms)} ms`);
    } finally {
      voice.stop();
    }
  });

  it("lit les accents même quand Python attend un autre encodage (Windows)", { timeout: 60000 }, async () => {
    // Sous Windows, Python lit un tube en cp1252 ; « ascii » fait échouer tout moteur qui ne lit pas l'UTF-8 lui-même.
    const before = process.env.PYTHONIOENCODING;
    process.env.PYTHONIOENCODING = "ascii";
    const voice = new LocalVoice({ command: defaultTtsCommand(), log: () => {} });
    try {
      const { samples } = await voice.synthesize("Café à cinq dinars, livré à Sfax.");
      assert.ok(samples.length > 0);
    } finally {
      voice.stop();
      if (before === undefined) delete process.env.PYTHONIOENCODING;
      else process.env.PYTHONIOENCODING = before;
    }
  });
});
