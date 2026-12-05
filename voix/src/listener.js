import { Downsampler, level } from "./audio.js";

/** Trame où le client parle : au-dessus de -32 dBFS et nettement au-dessus du bruit de fond. */
const SPEECH_LEVEL = 0.025;
/** Couper la parole à Wakil : 250 ms de voix nette (au-dessus de -30 dBFS) sur les 500 dernières ms… */
const BARGE_LEVEL = 0.03;
const BARGE_WINDOW = 50;
const BARGE_FRAMES = 25;
/** …quand le client parle depuis au moins 0,8 s (ses silences de moins de 300 ms compris) : un « Allô ? » ou un « Oui. » ne coupe pas. */
const BARGE_TALK_FRAMES = 80;
const TALK_GAP_FRAMES = 30;
/** Quand la voix de Wakil s'arrête, on écoute encore 600 ms avant de décider : son écho revient jusque-là. */
const TAIL_FRAMES = 60;
/** Une phrase du client : des paquets où il parle, séparés de moins d'1 s, plus les 300 ms d'avant (début des mots). */
const GAP_CHUNKS = 10;
const PRE_ROLL_CHUNKS = 3;
/** Au plus 8 s gardées pendant la voix de Wakil. */
const MAX_CHUNKS = 80;
const MAX_FRAMES = MAX_CHUNKS * 10;
/** Ce qu'on entend suit la voix de Wakil (décalée de 0 à 600 ms) à ce point : c'est son écho, pas le client. */
const ECHO_CORRELATION = 0.6;
const ECHO_MAX_LAG = 60;
/** En dessous (-50 dBFS), c'est toujours du silence : le bruit de fond l'apprend, même parti de zéro. */
const SILENCE_LEVEL = 0.003;
/** Hausse du bruit de fond par trame quand le son reste au-dessus du silence connu : environ 1,3 dB par seconde. */
const FLOOR_RISE = 1.0015;

/**
 * L'oreille du PC pendant un appel : reçoit le son du client trame de 10 ms par trame, décide ce qui part vers Wakil
 * (en PCM 16 kHz, par paquets de 100 ms) et quand le client coupe la parole à Wakil.
 *
 * Quand Wakil se tait, tout part aussitôt. Pendant sa voix, et 600 ms après, le son est gardé : à la fin, la phrase
 * que le client a commencée par-dessus part en entier, début compris ; le reste (silence, bruit, écho) est oublié.
 * Le client coupe la parole à Wakil quand il parle pour de bon ; un mot glissé (« Allô ? », « Oui. ») ne la coupe pas.
 */
export class CallerListener {
  /** @param {{ send: (chunk: Int16Array) => void, interrupt: () => void }} out */
  constructor(out) {
    this.out = out;
    this.down = new Downsampler();
    this.floor = -1;
    /** Trames depuis la dernière où la voix de Wakil jouait. */
    this.sincePlaying = Infinity;
    /** Paquets gardés pendant la voix de Wakil, chacun avec : le client y parle-t-il ? */
    this.backlog = [];
    /** Pendant ce temps, trame par trame : niveau entendu, niveau joué par Wakil, voix nette ou non. */
    this.heard = [];
    this.played = [];
    this.clear = [];
    this.speechInChunk = false;
    /** Ce que le client dit en ce moment : trames de sa première à sa dernière trame de voix, et trames depuis celle-ci. */
    this.talk = 0;
    this.quiet = Infinity;
  }

  /**
   * Une trame du réseau, en mono.
   * @param {Int16Array} mono
   * @param {number} sampleRate
   * @param {boolean} playing la voix de Wakil joue dans l'appel (silences entre ses mots compris)
   * @param {number} [playedLevel] niveau de ce que Wakil fait entendre en ce moment (0 à 1)
   */
  push(mono, sampleRate, playing, playedLevel = 0) {
    const lv = level(mono);
    const speech = lv > Math.max(SPEECH_LEVEL, this.floor * 3);
    const clear = lv > Math.max(BARGE_LEVEL, this.floor * 3);
    this.learnFloor(lv);
    this.followTalk(speech);
    if (speech) this.speechInChunk = true;

    const wasHolding = this.sincePlaying < TAIL_FRAMES;
    this.sincePlaying = playing ? 0 : this.sincePlaying + 1;
    const holding = this.sincePlaying < TAIL_FRAMES;
    if (wasHolding && !holding) this.release(); // la voix de Wakil et son écho sont passés
    if (holding) {
      keep(this.heard, lv, MAX_FRAMES);
      keep(this.played, playedLevel, MAX_FRAMES);
      keep(this.clear, clear, BARGE_WINDOW);
    }

    for (const chunk of this.down.push(mono, sampleRate)) {
      const withSpeech = this.speechInChunk;
      this.speechInChunk = false;
      if (holding) keep(this.backlog, { chunk, speech: withSpeech }, MAX_CHUNKS);
      else this.out.send(chunk);
    }

    // L'écho se juge sur ce que le client dit depuis 0,8 s : son début peut suivre celui de Wakil sans être un écho.
    if (playing && this.talkingLong() && this.clear.filter(Boolean).length >= BARGE_FRAMES && !this.echoing(BARGE_TALK_FRAMES)) {
      this.out.interrupt();
      this.release(true);
      this.sincePlaying = Infinity; // Wakil s'est tu : la suite part aussitôt
    }
  }

  /** Le bruit de fond n'apprend que du silence ; s'il monte pour de bon, il le suit lentement. */
  learnFloor(lv) {
    if (this.floor < 0) this.floor = Math.min(lv, SPEECH_LEVEL);
    else if (lv < Math.max(this.floor * 2, SILENCE_LEVEL)) this.floor = this.floor * 0.9 + lv * 0.1;
    else this.floor *= FLOOR_RISE;
  }

  /** Suit ce que le client dit en ce moment : un silence de plus de 300 ms y met fin. */
  followTalk(speech) {
    if (speech) {
      this.talk = this.quiet > TALK_GAP_FRAMES ? 1 : this.talk + this.quiet + 1;
      this.quiet = 0;
    } else this.quiet++;
  }

  /** Le client parle depuis au moins 0,8 s, et n'a pas fini. */
  talkingLong() {
    return this.quiet <= TALK_GAP_FRAMES && this.talk >= BARGE_TALK_FRAMES;
  }

  /** Ce qu'on entend (les `recent` dernières trames, ou tout) suit la voix de Wakil, avec le retard du réseau : c'est son écho. */
  echoing(recent = Infinity) {
    const from = Math.max(0, this.heard.length - recent);
    return maxCorrelation(this.heard, this.played, ECHO_MAX_LAG, from) >= ECHO_CORRELATION;
  }

  /** Fin de la voix de Wakil (ou coupure de parole) : la phrase en cours du client part, le reste est oublié. */
  release(interrupted = false) {
    const backlog = this.backlog;
    const echo = !interrupted && this.echoing();
    this.backlog = [];
    this.heard = [];
    this.played = [];
    this.clear = [];
    if (echo) return;
    for (const chunk of currentPhrase(backlog)) this.out.send(chunk);
  }
}

/** Ajoute à la fin, en gardant au plus `max` éléments. */
function keep(list, item, max) {
  list.push(item);
  if (list.length > max) list.shift();
}

/**
 * La phrase en cours du client : du premier paquet où il parle (trous de moins d'1 s) jusqu'au bout,
 * avec les 300 ms d'avant. Rien s'il ne parle plus depuis 1 s (un « oui » glissé pendant que Wakil parlait).
 */
function currentPhrase(backlog) {
  let last = backlog.length - 1;
  while (last >= 0 && !backlog[last].speech) last--;
  if (last < 0 || backlog.length - 1 - last >= GAP_CHUNKS) return [];
  let first = last;
  for (let i = last - 1, quiet = 0; i >= 0 && quiet < GAP_CHUNKS; i--) {
    if (backlog[i].speech) {
      first = i;
      quiet = 0;
    } else quiet++;
  }
  return backlog.slice(Math.max(0, first - PRE_ROLL_CHUNKS)).map((b) => b.chunk);
}

/** Plus forte corrélation entre `a` (à partir de `from`) et `b` décalé de 0 à `maxLag` trames, sur au moins 30 trames. */
function maxCorrelation(a, b, maxLag, from = 0) {
  let best = 0;
  for (let lag = 0; lag <= maxLag; lag++) {
    const start = Math.max(from, lag);
    const n = a.length - start;
    if (n < 30) break;
    let sa = 0;
    let sb = 0;
    let saa = 0;
    let sbb = 0;
    let sab = 0;
    for (let i = start; i < a.length; i++) {
      const x = a[i];
      const y = b[i - lag];
      sa += x;
      sb += y;
      saa += x * x;
      sbb += y * y;
      sab += x * y;
    }
    const va = saa - (sa * sa) / n;
    const vb = sbb - (sb * sb) / n;
    if (va > 0 && vb > 0) best = Math.max(best, (sab - (sa * sb) / n) / Math.sqrt(va * vb));
  }
  return best;
}
