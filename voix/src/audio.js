import { spawn } from "node:child_process";

/** WebRTC (et WhatsApp) : trames de 10 ms à 48 kHz. */
export const RTC_RATE = 48000;
export const RTC_FRAME = RTC_RATE / 100;
/** Wakil attend du PCM 16 bits mono à 16 kHz, par paquets de 100 ms (comme le bouton « Appeler » du site). */
export const WAKIL_RATE = 16000;
export const WAKIL_CHUNK = WAKIL_RATE / 10;

/** Niveau d'une trame, entre 0 et 1. */
export function level(samples) {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length) / 32768;
}

/** Une trame du réseau (mono ou stéréo, n'importe quel débit) → mono. */
export function toMono(samples, channelCount = 1) {
  if (channelCount <= 1) return samples;
  const out = new Int16Array(Math.floor(samples.length / channelCount));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let c = 0; c < channelCount; c++) sum += samples[i * channelCount + c];
    out[i] = Math.round(sum / channelCount);
  }
  return out;
}

/**
 * Ramène le son de l'appel au débit de Wakil, en moyennant les échantillons (filtre simple,
 * suffisant pour la voix), et le rend par paquets de 100 ms.
 */
export class Downsampler {
  constructor(outRate = WAKIL_RATE, chunk = WAKIL_CHUNK) {
    this.outRate = outRate;
    this.chunk = chunk;
    this.acc = 0;
    this.accN = 0;
    this.pos = 0;
    this.out = [];
  }

  /** @returns {Int16Array[]} les paquets complets */
  push(samples, inRate = RTC_RATE) {
    const ratio = inRate / this.outRate;
    for (let i = 0; i < samples.length; i++) {
      this.acc += samples[i];
      this.accN++;
      if (++this.pos >= ratio) {
        this.pos -= ratio;
        this.out.push(Math.round(this.acc / this.accN));
        this.acc = 0;
        this.accN = 0;
      }
    }
    const chunks = [];
    while (this.out.length >= this.chunk) chunks.push(Int16Array.from(this.out.splice(0, this.chunk)));
    return chunks;
  }
}

/** MP3 (les réponses de Wakil) → PCM 16 bits mono 48 kHz, par ffmpeg. */
export function decodeMp3(mp3, rate = RTC_RATE) {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-ac", "1", "-ar", String(rate), "pipe:1"]);
    const parts = [];
    let err = "";
    ff.stdout.on("data", (d) => parts.push(d));
    ff.stderr.on("data", (d) => (err += d));
    ff.on("error", reject);
    ff.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg ${code} : ${err.trim()}`));
      const buf = Buffer.concat(parts);
      const even = buf.length - (buf.length % 2);
      resolve(new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + even)));
    });
    ff.stdin.on("error", () => {});
    ff.stdin.end(mp3);
  });
}

/**
 * Joue le son de Wakil dans l'appel, trame de 10 ms après trame, au rythme réel.
 * Entre deux phrases, envoie du silence pour que le flux reste régulier.
 */
export class Player {
  /** @param {(frame: Int16Array) => void} sendFrame */
  constructor(sendFrame, frame = RTC_FRAME) {
    this.sendFrame = sendFrame;
    this.frame = frame;
    this.queue = [];
    this.queued = 0;
    this.offset = 0;
    this.timer = null;
    this.sent = 0;
    this.startedAt = 0;
  }

  get playing() {
    return this.queued > 0;
  }

  start() {
    if (this.timer) return;
    this.startedAt = performance.now();
    this.sent = 0;
    this.timer = setInterval(() => this.tick(), 5);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.clear();
  }

  enqueue(samples) {
    if (!samples.length) return;
    this.queue.push(samples);
    this.queued += samples.length;
  }

  clear() {
    this.queue = [];
    this.queued = 0;
    this.offset = 0;
  }

  /** Attend la fin de ce qui reste à dire (au plus `maxMs`). */
  drain(maxMs = 15000) {
    const until = Date.now() + maxMs;
    return new Promise((resolve) => {
      const check = () => (!this.playing || Date.now() > until ? resolve() : setTimeout(check, 50));
      check();
    });
  }

  tick() {
    const due = Math.floor((performance.now() - this.startedAt) / 10);
    // Au plus 5 trames d'un coup, si le minuteur a pris du retard.
    for (let n = 0; this.sent < due && n < 5; n++, this.sent++) this.sendFrame(this.nextFrame());
    if (due - this.sent > 50) this.sent = due; // gros retard (machine endormie) : on repart de maintenant
  }

  nextFrame() {
    const out = new Int16Array(this.frame);
    let filled = 0;
    while (filled < this.frame && this.queue.length) {
      const head = this.queue[0];
      const take = Math.min(this.frame - filled, head.length - this.offset);
      out.set(head.subarray(this.offset, this.offset + take), filled);
      filled += take;
      this.offset += take;
      this.queued -= take;
      if (this.offset >= head.length) {
        this.queue.shift();
        this.offset = 0;
      }
    }
    return out;
  }
}
