// La voix du PC dans l'appel (48 kHz) et dans les fichiers renvoyés à Wakil (MP3 pour le site, OGG/Opus pour WhatsApp).
import { spawnSync } from "node:child_process";
import { it } from "node:test";
import assert from "node:assert/strict";
import { decodeMp3, encodeAudio, level, Player, resample, RTC_FRAME } from "../src/audio.js";

const tone = (rate, n) => Int16Array.from({ length: n }, (_, i) => Math.round(10000 * Math.sin((2 * Math.PI * 440 * i) / rate)));
const codec = (file) =>
  spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", "-i", "pipe:0"], { input: file }).stdout.toString().trim();

it("passe la voix de 22 050 Hz au débit de l'appel (48 kHz) sans la déformer", () => {
  const out = resample(tone(22050, 22050), 22050, 48000);
  assert.equal(out.length, 48000);
  const want = tone(48000, 48000);
  // Au-delà du dernier échantillon de départ (les 2 derniers de sortie), il n'y a plus rien à interpoler.
  const last = Math.floor((22050 - 1) * (48000 / 22050));
  let worst = 0;
  for (let i = 0; i <= last; i++) worst = Math.max(worst, Math.abs(out[i] - want[i]));
  assert.ok(worst < 200, `écart ${worst}`); // moins de 2 % de l'amplitude
  assert.deepEqual(resample(Int16Array.of(1, 2, 3), 16000, 16000), Int16Array.of(1, 2, 3));
});

it("emballe la voix en MP3 pour le site, et en OGG/Opus pour les notes vocales", async () => {
  const half = tone(22050, 11025); // 0,5 s
  const ogg = await encodeAudio(half, 22050, "ogg");
  assert.equal(ogg.subarray(0, 4).toString("latin1"), "OggS");
  assert.equal(codec(ogg), "opus");
  for (const file of [await encodeAudio(half, 22050, "mp3"), ogg]) {
    const back = await decodeMp3(file); // ffmpeg décode tous les formats, en 48 kHz
    assert.ok(Math.abs(back.length / 48000 - 0.5) < 0.1, `${back.length / 48000} s`);
    assert.ok(level(back) > 0.1);
  }
});

it("dit le niveau de ce que Wakil fait entendre, trame par trame, et 0 quand il se tait", () => {
  // L'oreille du PC compare ce niveau à ce qu'elle entend, pour reconnaître l'écho de la voix de Wakil.
  const player = new Player(() => {});
  const voice = tone(48000, RTC_FRAME * 2);
  player.enqueue(voice);
  player.nextFrame();
  assert.equal(player.level, level(voice.subarray(0, RTC_FRAME)));
  player.nextFrame();
  player.nextFrame(); // plus rien à dire : du silence
  assert.equal(player.level, 0);
});
