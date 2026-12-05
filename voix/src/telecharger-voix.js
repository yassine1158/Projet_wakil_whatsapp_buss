// Télécharge la voix française du PC dans voix/modeles : « node src/telecharger-voix.js » (Docker, GitHub Actions).
// Sur un PC, « node src/preparer.js » le fait aussi.
import { downloadVoice } from "./installation.js";

try {
  await downloadVoice();
  console.log("✓ Voix française prête (voix/modeles)");
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exit(1);
}
