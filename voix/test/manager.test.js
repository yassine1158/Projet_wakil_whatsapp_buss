// Ordres du Worker au serveur vocal : la raison d'un raccrochage s'affiche (par exemple un refus de Meta), tout comme
// ce que Wakil a entendu pendant un appel, et la voix du PC fabrique les notes vocales (OGG) et les réponses parlées du site (MP3).
import { it } from "node:test";
import assert from "node:assert/strict";
import { decodeMp3 } from "../src/audio.js";
import { CallManager } from "../src/manager.js";

const tone = (rate, n) => Int16Array.from({ length: n }, (_, i) => Math.round(10000 * Math.sin((2 * Math.PI * 440 * i) / rate)));

it("affiche pourquoi Wakil raccroche", async () => {
  const lines = [];
  const manager = new CallManager({ iceServers: [] }, (message) => lines.push(message), () => {});
  await manager.handle({ type: "hangup", callId: "wacid.X", reason: "Meta a refusé de décrocher : Invalid parameter (HTTP 400, code 100)" });
  await manager.handle({ type: "hangup", callId: "wacid.Y" });
  assert.deepEqual(lines, ["Appel wacid.X : Meta a refusé de décrocher : Invalid parameter (HTTP 400, code 100)"]);
});

it("affiche ce que Wakil a entendu du client pendant un appel", () => {
  // Pour vérifier sur le PC que Wakil a bien compris (« trois cents », pas « cent »).
  const lines = [];
  const manager = new CallManager({ iceServers: [] }, (message) => lines.push(message), () => {});
  const call = manager.create("wacid.Z", null);
  call.onWakil({ type: "heard", text: "Trois cents sacs de ciment." });
  call.end("test", false);
  assert.ok(lines.includes("Appel wacid.Z : entendu « Trois cents sacs de ciment. »"), lines.join("\n"));
});

it("fabrique la voix demandée par Wakil, en note vocale OGG ou en MP3", async () => {
  const asked = [];
  const voice = { synthesize: async (text) => (asked.push(text), { samples: tone(22050, 11025), sampleRate: 22050 }) }; // 0,5 s
  const manager = new CallManager({ iceServers: [] }, () => {}, () => {}, voice);
  const ogg = await manager.handle({ type: "speak", text: "Bonjour", format: "ogg" });
  assert.equal(Buffer.from(ogg.audio, "base64").subarray(0, 4).toString("latin1"), "OggS");
  const mp3 = await manager.handle({ type: "speak", text: "Au revoir", format: "mp3" });
  assert.ok(Math.abs((await decodeMp3(Buffer.from(mp3.audio, "base64"))).length / 48000 - 0.5) < 0.1);
  assert.deepEqual(asked, ["Bonjour", "Au revoir"]);
});

it("ne renvoie pas de son quand la voix n'a rien dit", async () => {
  const voice = { synthesize: async () => ({ samples: new Int16Array(0), sampleRate: 22050 }) };
  const manager = new CallManager({ iceServers: [] }, () => {}, () => {}, voice);
  assert.deepEqual(await manager.handle({ type: "speak", text: "", format: "ogg" }), {});
});

it("transcrit une phrase avec l'oreille tunisienne, à la demande de Wakil", async () => {
  const asked = [];
  const ears = { transcribe: async (audio) => (asked.push(audio), "نحب تلاث مية كيس ciment") };
  const manager = new CallManager({ iceServers: [] }, () => {}, () => {}, null, ears);
  assert.deepEqual(await manager.handle({ type: "transcribe", audio: "UklGRg==" }), { text: "نحب تلاث مية كيس ciment" });
  assert.deepEqual(asked, ["UklGRg=="]);
});

it("explique qu'il manque l'oreille tunisienne, pour que Wakil écoute sans elle", async () => {
  const manager = new CallManager({ iceServers: [] }, () => {}, () => {}, null, null);
  await assert.rejects(manager.handle({ type: "transcribe", audio: "UklGRg==" }), /Oreille tunisienne absente : lancez node src\/preparer\.js/);
});
