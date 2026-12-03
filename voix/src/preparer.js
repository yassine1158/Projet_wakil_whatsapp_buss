// Prépare le serveur vocal sur un PC (Windows, Mac ou Linux), une seule fois : « node src/preparer.js ».
// Vérifie Node.js, ffmpeg et WebRTC, puis crée voix/.env avec un secret tout neuf (BRIDGE_SECRET),
// copié dans le presse-papiers pour être collé dans GitHub. Le secret n'est jamais affiché.
import { spawnSync } from "node:child_process";
import { ENV_FILE, prepareEnvFile } from "./config.js";

const problems = [];
if (Number(process.versions.node.split(".")[0]) < 22) {
  problems.push(`Node.js ${process.versions.node} est trop ancien : installez Node.js 22 ou plus récent.`);
}
if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).error) {
  problems.push("ffmpeg introuvable. Sous Windows : winget install --id Gyan.FFmpeg -e, puis fermez et rouvrez PowerShell.");
}
try {
  await import("@roamhq/wrtc");
} catch (err) {
  problems.push(`WebRTC ne se charge pas (${err?.message ?? err}). Lancez d'abord « npm ci » (sous Windows : « npm.cmd ci »).`);
}
if (problems.length) {
  for (const problem of problems) console.error(`✗ ${problem}`);
  process.exit(1);
}
console.log("✓ Node.js, ffmpeg et WebRTC sont prêts.");

const { secret, created } = prepareEnvFile(ENV_FILE);
console.log(created ? `✓ Réglages créés, avec un secret tout neuf : ${ENV_FILE}` : `✓ Réglages déjà là, secret gardé : ${ENV_FILE}`);

const where = process.platform === "win32" ? "notepad .env" : ENV_FILE;
console.log(copyToClipboard(secret) ? "✓ Le secret est copié dans le presse-papiers." : `Le secret est dans le fichier .env, après BRIDGE_SECRET= (ouvrez-le : ${where}).`);
if (!created) console.log("  Si GitHub a déjà ce secret, rien à refaire. Sinon :");
console.log("  Dans GitHub : Settings → Secrets and variables → Actions → New repository secret, nom BRIDGE_SECRET,");
console.log("  collez le secret, puis relancez « Mettre en ligne » dans l'onglet Actions.");
console.log("Ensuite, démarrez le serveur vocal : node src/server.js");
process.exit(0);

/** Copie dans le presse-papiers, sans rien afficher. */
function copyToClipboard(text) {
  const tools =
    process.platform === "win32" ? [["clip"]]
    : process.platform === "darwin" ? [["pbcopy"]]
    : [["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]];
  return tools.some(([command, ...args]) => {
    const result = spawnSync(command, args, { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: 5000 });
    return !result.error && result.status === 0;
  });
}
