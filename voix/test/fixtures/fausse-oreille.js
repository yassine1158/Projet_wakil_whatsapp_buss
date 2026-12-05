// Fausse oreille du PC, pour les tests : même protocole que src/stt.py (une ligne JSON par message).
// « --echec » : ne démarre pas. L'audio reçu (base64) est rendu tel quel, décodé en texte : « plante » arrête
// le moteur, « erreur » est refusé ; tout autre contenu revient comme texte entendu, ce qui prouve qu'il est arrivé intact.
import { createInterface } from "node:readline";

if (process.argv.includes("--echec")) {
  process.stderr.write("Modèle d'écoute introuvable : test\n");
  process.exit(1);
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
send({ ready: true });

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, audio } = JSON.parse(line);
  const heard = Buffer.from(audio, "base64").toString("utf8");
  if (heard === "plante") process.exit(3);
  if (heard === "erreur") return send({ id, error: "WAV refusé" });
  send({ id, text: heard });
});
