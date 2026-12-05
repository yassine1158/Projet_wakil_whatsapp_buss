import { Downsampler, level } from "./audio.js";

/** Voix assez forte, assez longtemps, pour couper la parole à Wakil (mêmes réglages que le site). */
const BARGE_LEVEL = 0.06;
const BARGE_SECONDS = 0.3;
/** Pendant que Wakil parle, on garde les 500 dernières ms du client : le début de sa phrase s'il coupe la parole. */
const BACKLOG = 5;

/**
 * L'oreille du PC pendant un appel : reçoit le son du client trame par trame, décide ce qui part vers Wakil
 * (en PCM 16 kHz, par paquets de 100 ms) et quand le client coupe la parole à Wakil.
 */
export class CallerListener {
  /** @param {{ send: (chunk: Int16Array) => void, interrupt: () => void }} out */
  constructor(out) {
    this.out = out;
    this.down = new Downsampler();
    this.backlog = [];
    this.loud = 0;
  }

  /**
   * Une trame du réseau, en mono.
   * @param {Int16Array} mono
   * @param {number} sampleRate
   * @param {boolean} playing la voix de Wakil joue dans l'appel
   */
  push(mono, sampleRate, playing) {
    for (const chunk of this.down.push(mono, sampleRate)) {
      if (playing) {
        this.backlog.push(chunk);
        if (this.backlog.length > BACKLOG) this.backlog.shift();
      } else {
        this.backlog = []; // ce qu'on a entendu pendant que Wakil parlait : son écho, pas le client
        this.out.send(chunk);
      }
    }
    if (playing) {
      const seconds = mono.length / sampleRate;
      this.loud = level(mono) > BARGE_LEVEL ? this.loud + seconds : Math.max(0, this.loud - seconds);
      if (this.loud > BARGE_SECONDS) {
        this.loud = 0;
        this.out.interrupt();
        for (const chunk of this.backlog) this.out.send(chunk); // le début de sa phrase
        this.backlog = [];
      }
    }
  }
}
