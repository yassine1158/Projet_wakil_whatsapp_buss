// Prépare le serveur vocal sur un PC (Windows, Mac ou Linux) : « node src/preparer.js », à relancer après chaque mise à jour.
// Vérifie Node.js, ffmpeg et WebRTC, installe la voix du PC (Python, Piper et la voix française) et l'essaie,
// installe l'oreille tunisienne (Vosk et le modèle LinTO de la darija) et l'essaie, puis crée voix/.env avec un
// secret tout neuf (BRIDGE_SECRET), copié dans le presse-papiers pour être collé dans GitHub. Le secret n'est jamais affiché.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ENV_FILE, prepareEnvFile } from "./config.js";
import { defaultSttCommand, defaultTtsCommand, downloadEars, downloadVoice, EARS_DIR, earsInstalled, TUNISIAN_EARS, VENV_DIR, venvPython, VOIX_DIR } from "./installation.js";
import { LocalEars } from "./stt.js";
import { LocalVoice } from "./tts.js";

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

// La voix du PC : Python 3.9 ou plus récent, Piper dans voix/.venv, puis la voix française.
const python = findPython();
if (!python) fail("Python 3.9 ou plus récent introuvable. Sous Windows : winget install -e --id Python.Python.3.12, puis fermez et rouvrez PowerShell.");
if (!existsSync(venvPython())) {
  const venv = spawnSync(python[0], [...python.slice(1), "-m", "venv", VENV_DIR], { stdio: "inherit" });
  if (venv.error || venv.status !== 0) fail("L'environnement Python ne se crée pas (sous Debian ou Ubuntu : sudo apt install python3-venv).");
}
console.log("… Installation des moteurs de voix et d'écoute (Piper, Vosk), une à deux minutes…");
const pip = spawnSync(venvPython(), ["-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", join(VOIX_DIR, "requirements.txt")], { stdio: "inherit" });
if (pip.error || pip.status !== 0) {
  fail("Le moteur de voix ne s'installe pas. Si cela continue : installez Python 3.12 (sous Windows : winget install -e --id Python.Python.3.12), supprimez le dossier voix/.venv, puis relancez node src/preparer.js.");
}
try {
  await downloadVoice();
} catch (err) {
  fail(err.message);
}
console.log("✓ Voix française prête.");

// Un essai, chronométré : au téléphone, Wakil doit répondre sans blanc.
const voice = new LocalVoice({ command: defaultTtsCommand(), log: () => {} });
let ms;
try {
  await voice.synthesize("Bonjour."); // chauffe
  const start = performance.now();
  await voice.synthesize("Bonjour, votre commande de deux sacs sera livrée demain matin.");
  ms = Math.round(performance.now() - start);
} catch (err) {
  voice.stop();
  fail(`La voix ne parle pas : ${err.message}`);
}
voice.stop();
console.log(ms < 500 ? `✓ La voix parle : une phrase de 10 mots en ${ms} ms.` : `⚠ La voix est lente sur ce PC (${ms} ms pour 10 mots, il faudrait moins de 500 ms).`);

// L'oreille tunisienne : la darija au téléphone. Jamais indispensable : sans elle, Wakil entend en français.
if (process.platform === "darwin") {
  console.log("⚠ L'oreille tunisienne (darja) n'existe pas pour Mac : au téléphone, Wakil entendra en français.");
} else {
  await prepareEars().catch((err) =>
    console.log(`⚠ L'oreille tunisienne ne marche pas (${err.message}) : au téléphone, Wakil entendra en français. Relancez node src/preparer.js pour réessayer.`),
  );
}

const { secret, created } = prepareEnvFile(ENV_FILE);
console.log(created ? `✓ Réglages créés, avec un secret tout neuf : ${ENV_FILE}` : `✓ Réglages déjà là, secret gardé : ${ENV_FILE}`);

const where = process.platform === "win32" ? "notepad .env" : ENV_FILE;
console.log(copyToClipboard(secret) ? "✓ Le secret est copié dans le presse-papiers." : `Le secret est dans le fichier .env, après BRIDGE_SECRET= (ouvrez-le : ${where}).`);
if (!created) console.log("  Si GitHub a déjà ce secret, rien à refaire. Sinon :");
console.log("  Dans GitHub : Settings → Secrets and variables → Actions → New repository secret, nom BRIDGE_SECRET,");
console.log("  collez le secret, puis relancez « Mettre en ligne » dans l'onglet Actions.");
console.log("Ensuite, démarrez le serveur vocal : node src/server.js");
process.exit(0);

/** Télécharge l'oreille tunisienne, puis l'essaie sur son exemple de darija, chronométrée : au téléphone, chaque seconde compte. */
async function prepareEars() {
  if (!earsInstalled()) console.log("… Oreille tunisienne : téléchargement du modèle de la darija (166 Mo), une seule fois…");
  await downloadEars();
  const sample = await readFile(join(EARS_DIR, TUNISIAN_EARS.sample.name));
  const ears = new LocalEars({ command: defaultSttCommand(), log: () => {} });
  try {
    await ears.transcribe(sample.toString("base64")); // chauffe
    const start = performance.now();
    const text = await ears.transcribe(sample.toString("base64"));
    const ms = Math.round(performance.now() - start);
    if (!text.trim()) throw new Error("rien entendu dans l'exemple");
    console.log(`✓ L'oreille tunisienne entend la darja : ${Math.round((sample.length - 44) / 32000)} s de parole transcrites en ${ms} ms.`);
  } finally {
    ears.stop();
  }
}

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

/** Python 3.9 ou plus récent. Sous Windows, le « py » de python.org passe avant « python », qui peut n'être que l'alias du Microsoft Store. */
function findPython() {
  const candidates = process.platform === "win32" ? [["py", "-3.12"], ["py", "-3"], ["python"]] : [["python3"], ["python"]];
  return candidates.find(([command, ...args]) => {
    const result = spawnSync(command, [...args, "-c", "import sys; print(sys.version_info >= (3, 9))"], { encoding: "utf8", timeout: 30000 });
    return !result.error && result.status === 0 && result.stdout.trim() === "True";
  });
}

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
