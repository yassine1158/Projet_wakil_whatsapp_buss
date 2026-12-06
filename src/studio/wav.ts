// Une prise du studio : un WAV sans perte, tel que l'entraînement de la voix l'attend.

/** Une ligne SQLite d'un Durable Object fait 2 Mo au plus : la prise, son texte et le reste doivent y tenir. */
export const MAX_TAKE_BYTES = 1_900_000;
/** La voix Piper « medium » est entraînée à 22 050 Hz : moins, et il manquerait des aigus. */
export const MIN_SAMPLE_RATE = 22050;
const MIN_SECONDS = 0.5;
const MAX_SECONDS = 30;

export interface WavInfo {
  sampleRate: number;
  seconds: number;
}

const tag = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

/** Vérifie une prise (PCM 16 bits mono, 22 050 Hz ou plus, de 0,5 à 30 s) ; une erreur dit ce qui ne va pas. */
export function parseWav(bytes: Uint8Array): WavInfo {
  if (bytes.length < 44 || tag(bytes, 0) !== "RIFF" || tag(bytes, 8) !== "WAVE") throw new Error("WAV attendu");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let format: { audio: number; channels: number; rate: number; bits: number } | null = null;
  let dataBytes = -1;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = tag(bytes, at);
    const size = view.getUint32(at + 4, true);
    if (id === "fmt " && size >= 16) {
      format = { audio: view.getUint16(at + 8, true), channels: view.getUint16(at + 10, true), rate: view.getUint32(at + 12, true), bits: view.getUint16(at + 22, true) };
    } else if (id === "data") {
      dataBytes = Math.min(size, bytes.length - at - 8);
      break;
    }
    at += 8 + size + (size % 2);
  }
  if (!format || dataBytes < 0) throw new Error("WAV attendu (morceaux fmt et data)");
  if (format.audio !== 1 || format.channels !== 1 || format.bits !== 16) throw new Error("WAV attendu en PCM 16 bits mono");
  if (format.rate < MIN_SAMPLE_RATE) throw new Error("22 050 Hz au moins");
  const seconds = dataBytes / (format.rate * 2);
  if (seconds < MIN_SECONDS) throw new Error("prise trop courte (0,5 s au moins)");
  if (seconds > MAX_SECONDS) throw new Error("prise trop longue (30 s au plus)");
  return { sampleRate: format.rate, seconds };
}
