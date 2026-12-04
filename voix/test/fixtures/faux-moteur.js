// Faux moteur de voix, pour les tests : même protocole que src/tts.py (une ligne JSON par message).
// « --echec » : ne démarre pas. Textes spéciaux : « plante » (s'arrête), « erreur » (refuse la phrase),
// « silence » (se bloque : ne lit et ne répond plus rien). Sinon : 0,1 s de 440 Hz par mot, à 22 050 Hz,
// rendu au bout de 2 s si le texte commence par « lent ».
import { createInterface } from "node:readline";

const RATE = 22050;

if (process.argv.includes("--echec")) {
  process.stderr.write("Modèle introuvable : test.onnx\n");
  process.exit(1);
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const sound = (id, text) => {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const samples = new Int16Array(Math.round(RATE * 0.1) * words);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / RATE));
  return { id, sampleRate: RATE, audio: Buffer.from(samples.buffer).toString("base64") };
};
send({ ready: true, voices: ["fr"] });

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const { id, text } = JSON.parse(line);
  if (text === "plante") process.exit(3);
  if (text === "erreur") return send({ id, error: "texte refusé" });
  if (text === "silence") {
    lines.close();
    setInterval(() => {}, 1000);
    return;
  }
  if (text.startsWith("lent ")) return setTimeout(() => send(sound(id, text)), 2000);
  send(sound(id, text));
});
