// L'oreille tunisienne du PC, vue du serveur vocal. Une fausse oreille (même protocole que src/stt.py) joue les pannes ;
// le reste de la mécanique (blocage, relance unique) est commun avec la voix et testé dans tts.test.js.
import { fileURLToPath } from "node:url";
import { after, it } from "node:test";
import assert from "node:assert/strict";
import { LocalEars } from "../src/stt.js";

const FAKE = fileURLToPath(new URL("./fixtures/fausse-oreille.js", import.meta.url));
const ears = [];
function fakeEars({ args = [], ...options } = {}) {
  const engine = new LocalEars({ command: [process.execPath, FAKE, ...args], log: () => {}, ...options });
  ears.push(engine);
  return engine;
}
after(() => ears.forEach((engine) => engine.stop()));
const wav = (text) => Buffer.from(text).toString("base64");

it("rend ce que le moteur a entendu pour chaque phrase, même demandées ensemble", async () => {
  const engine = fakeEars();
  const [a, b] = await Promise.all([engine.transcribe(wav("نحب تلاث مية كيس")), engine.transcribe(wav("ciment d'accord"))]);
  assert.equal(a, "نحب تلاث مية كيس");
  assert.equal(b, "ciment d'accord");
});

it("transmet l'erreur du moteur pour une phrase, puis continue", async () => {
  const engine = fakeEars();
  await assert.rejects(engine.transcribe(wav("erreur")), /Oreille du PC : WAV refusé/);
  assert.equal(await engine.transcribe(wav("bonjour")), "bonjour");
});

it("relance le moteur d'écoute après un plantage", async () => {
  const logs = [];
  const engine = fakeEars({ log: (message) => logs.push(message) });
  await assert.rejects(engine.transcribe(wav("plante")), /Moteur d'écoute arrêté/);
  assert.equal(await engine.transcribe(wav("ahla")), "ahla");
  assert.equal(logs.filter((message) => message === "Moteur d'écoute lancé").length, 2);
});

it("explique pourquoi le moteur d'écoute ne démarre pas", async () => {
  await assert.rejects(fakeEars({ args: ["--echec"] }).start(), /Modèle d'écoute introuvable/);
});
