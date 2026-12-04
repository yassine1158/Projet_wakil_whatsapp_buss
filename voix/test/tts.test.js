// Le moteur de voix du PC, vu du serveur vocal. Un faux moteur (même protocole que src/tts.py) joue les pannes.
import { fileURLToPath } from "node:url";
import { after, it } from "node:test";
import assert from "node:assert/strict";
import { LocalVoice } from "../src/tts.js";

const FAKE = fileURLToPath(new URL("./fixtures/faux-moteur.js", import.meta.url));
const voices = [];
function fakeVoice({ args = [], ...options } = {}) {
  const voice = new LocalVoice({ command: [process.execPath, FAKE, ...args], log: () => {}, ...options });
  voices.push(voice);
  return voice;
}
after(() => voices.forEach((voice) => voice.stop()));

it("rend le son de chaque phrase, même demandées ensemble", async () => {
  const voice = fakeVoice();
  const [a, b] = await Promise.all([voice.synthesize("Bonjour"), voice.synthesize("Bonjour à vous")]);
  assert.equal(a.sampleRate, 22050);
  assert.equal(a.samples.length, 2205);
  assert.equal(b.samples.length, 6615);
  assert.ok(Math.max(...a.samples) > 7000);
});

it("ne lance qu'un seul moteur, même appelé plusieurs fois", async () => {
  const logs = [];
  const voice = fakeVoice({ log: (message) => logs.push(message) });
  await Promise.all([voice.start(), voice.start(), voice.synthesize("un"), voice.synthesize("deux")]);
  assert.equal(logs.filter((message) => /lancé/.test(message)).length, 1);
});

it("transmet l'erreur du moteur pour une phrase, puis continue", async () => {
  const voice = fakeVoice();
  await assert.rejects(voice.synthesize("erreur"), /texte refusé/);
  assert.equal((await voice.synthesize("Bonjour")).samples.length, 2205);
});

it("relance le moteur après un plantage", async () => {
  const voice = fakeVoice();
  await assert.rejects(voice.synthesize("plante"), /arrêté/);
  assert.equal((await voice.synthesize("Bonjour")).samples.length, 2205);
});

it("abandonne une phrase sans réponse, tue le moteur bloqué et repart", async () => {
  const voice = fakeVoice({ timeoutMs: 300 });
  await assert.rejects(voice.synthesize("silence"), /sans réponse/);
  // Le faux moteur bloqué ne répond plus à rien : seule une relance fait parler Wakil.
  assert.equal((await voice.synthesize("Bonjour")).samples.length, 2205);
});

it("explique pourquoi le moteur ne démarre pas", async () => {
  await assert.rejects(fakeVoice({ args: ["--echec"] }).start(), /Modèle introuvable/);
});

it("explique quand le programme du moteur est introuvable", async () => {
  const voice = new LocalVoice({ command: ["/nexiste/pas/python"], log: () => {} });
  voices.push(voice);
  await assert.rejects(voice.start(), /\/nexiste\/pas\/python/);
});
