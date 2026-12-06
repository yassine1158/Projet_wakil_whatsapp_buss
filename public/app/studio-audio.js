// La page Studio : ce que le navigateur fait du son avant de l'envoyer au Worker.
// Le micro donne du 48 000 Hz (ou 44 100) en nombres à virgule ; la voix tunisienne s'entraîne sur du 22 050 Hz
// mono, PCM 16 bits. Tout est calculé ici, à l'identique sur tous les téléphones (pas de rééchantillonnage du navigateur).

/** Le fichier de 22 050 Hz que Piper (voix « medium ») attend. */
export const TARGET_RATE = 22050;

/**
 * Change la fréquence d'échantillonnage (sinus cardinal fenêtré de Blackman). En descendant, le filtre coupe d'abord ce
 * que la nouvelle fréquence ne peut pas garder (au-dessus de 90 % de sa moitié) : sinon ces aigus reviendraient en sifflement.
 */
export function resample(input, from, to) {
  if (from === to) return input.slice();
  const ratio = to / from;
  const cutoff = 0.45 * Math.min(1, ratio); // en cycles par échantillon d'entrée
  const half = Math.ceil(12 / cutoff); // 24 passages par zéro de chaque côté
  const STEPS = 64; // le noyau, précalculé tous les 1/64 d'échantillon
  const table = new Float32Array(half * STEPS + 2);
  for (let i = 0; i < table.length; i++) {
    const d = i / STEPS;
    if (d > half) break;
    const x = 2 * cutoff * d;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const blackman = 0.42 + 0.5 * Math.cos((Math.PI * d) / half) + 0.08 * Math.cos((2 * Math.PI * d) / half);
    table[i] = 2 * cutoff * sinc * blackman;
  }
  const out = new Float32Array(Math.round(input.length * ratio));
  for (let n = 0; n < out.length; n++) {
    const center = n / ratio;
    const first = Math.max(0, Math.ceil(center - half));
    const last = Math.min(input.length - 1, Math.floor(center + half));
    let sum = 0;
    let weight = 0;
    for (let k = first; k <= last; k++) {
      const at = Math.abs(center - k) * STEPS;
      const i = at | 0;
      const h = table[i] + (table[i + 1] - table[i]) * (at - i);
      sum += input[k] * h;
      weight += h;
    }
    out[n] = weight ? sum / weight : 0;
  }
  return out;
}

/** Un WAV PCM 16 bits mono, tel que le Worker l'accepte (src/studio/wav.ts). */
export function encodeWav(samples, rate) {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at, s) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(x < 0 ? x * 32768 : x * 32767), true);
  }
  return bytes;
}

/**
 * Retire le silence avant et après la phrase, par tranches de 10 ms : on garde de la première à la dernière tranche
 * où la voix dépasse 5 % de son niveau le plus fort, plus un quart de seconde de chaque côté (les débuts doux, « ف », « س »…).
 */
export function trimSilence(samples, rate) {
  const frame = Math.max(1, Math.round(rate / 100));
  const frames = Math.floor(samples.length / frame);
  const levels = new Float32Array(frames);
  let loudest = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * frame; i < (f + 1) * frame; i++) sum += samples[i] * samples[i];
    levels[f] = Math.sqrt(sum / frame);
    if (levels[f] > loudest) loudest = levels[f];
  }
  const threshold = Math.max(0.002, loudest * 0.05);
  let first = -1;
  let last = -1;
  for (let f = 0; f < frames; f++) {
    if (levels[f] > threshold) {
      if (first < 0) first = f;
      last = f;
    }
  }
  if (first < 0) return samples.slice();
  const pad = Math.round(rate / 4);
  return samples.slice(Math.max(0, first * frame - pad), Math.min(samples.length, (last + 1) * frame + pad));
}

/**
 * Le niveau de la prise : trop faible sous −24 dB de crête (la voix se perd dans le souffle), saturée quand le micro
 * a plafonné (trois échantillons de suite au maximum, ou plus de dix en tout).
 */
export function checkLevel(samples) {
  let peak = 0;
  let atMax = 0;
  let run = 0;
  let longestRun = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
    if (v >= 0.99) {
      atMax++;
      run++;
      if (run > longestRun) longestRun = run;
    } else run = 0;
  }
  return { peak, tooQuiet: peak < 0.063, clipped: longestRun >= 3 || atMax > 10 };
}
