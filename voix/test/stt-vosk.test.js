// La vraie oreille tunisienne du PC (Vosk et le modèle LinTO). Sautés tant que « node src/preparer.js » ne l'a pas installée.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { defaultSttCommand, EARS_DIR, earsInstalled, TUNISIAN_EARS, venvPython } from "../src/installation.js";
import { LocalEars } from "../src/stt.js";

const installed = earsInstalled() && existsSync(venvPython()) && spawnSync(venvPython(), ["-c", "import vosk"]).status === 0;

/** Un WAV PCM 16 bits mono à 16 kHz, de silence. */
function silence(seconds) {
  const data = seconds * 32000;
  const wav = Buffer.alloc(44 + data);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + data, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(data, 40);
  return wav.toString("base64");
}

describe("la vraie oreille tunisienne du PC (LinTO)", { skip: installed ? false : "L'oreille manque : lancez node src/preparer.js" }, () => {
  const ears = new LocalEars({ command: defaultSttCommand(), log: () => {} });
  after(() => ears.stop());

  it("entend la darja et ses mots français dans l'exemple du modèle", { timeout: 120000 }, async () => {
    const wav = (await readFile(join(EARS_DIR, TUNISIAN_EARS.sample.name))).toString("base64");
    const text = await ears.transcribe(wav);
    assert.match(text, /\p{Script=Arabic}/u);
    for (const word of ["projet", "management", "startup"]) assert.ok(text.includes(word), `« ${word} » manque dans : ${text}`);
  });

  it("n'invente rien dans le silence", { timeout: 60000 }, async () => {
    assert.equal(await ears.transcribe(silence(2)), "");
  });
});
