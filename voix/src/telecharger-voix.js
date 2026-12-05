// Télécharge la voix française et l'oreille tunisienne du PC dans voix/modeles : « node src/telecharger-voix.js »
// (Docker, GitHub Actions), après l'installation de voix/.venv. Sur un PC, « node src/preparer.js » le fait aussi.
import { downloadEars, downloadVoice } from "./installation.js";

try {
  await downloadVoice();
  console.log("✓ Voix française prête (voix/modeles)");
  await downloadEars();
  console.log("✓ Oreille tunisienne prête (voix/modeles/oreille-tn)");
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exit(1);
}
