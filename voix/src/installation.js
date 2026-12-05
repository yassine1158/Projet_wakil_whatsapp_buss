// La voix et l'oreille du PC : où vivent Python, Piper, Vosk et les modèles, et comment les télécharger sans faute.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Le dossier voix/. */
export const VOIX_DIR = fileURLToPath(new URL("..", import.meta.url));
/** Les voix (.onnx et .onnx.json). Jamais dans git : la voix tunisienne sera celle d'une personne. */
export const MODELS_DIR = join(VOIX_DIR, "modeles");
/** Le Python de la voix, avec Piper, créé par « node src/preparer.js ». */
export const VENV_DIR = join(VOIX_DIR, ".venv");
/** Le moteur de voix : Piper gardé en mémoire. */
export const TTS_SCRIPT = join(VOIX_DIR, "src", "tts.py");
/** Le moteur d'écoute : le modèle de la darija gardé en mémoire. */
export const STT_SCRIPT = join(VOIX_DIR, "src", "stt.py");
/** L'oreille tunisienne, ouverte depuis son archive. */
export const EARS_DIR = join(MODELS_DIR, "oreille-tn");

/** Révision figée du dépôt des voix Piper : un fichier changé là-bas est refusé ici (somme de contrôle). */
const SIWIS = "https://huggingface.co/rhasspy/piper-voices/resolve/9642c3d66c983be64ac78d7c95eaa30aee17f638/fr/fr_FR/siwis/medium";

/** La voix française d'attente : une voix de femme, données SIWIS et Hi-Fi TTS sous CC BY 4.0 (crédits sur /confidentialite). */
export const FRENCH_VOICE = {
  name: "fr",
  model: "fr_FR-siwis-medium.onnx",
  files: [
    { name: "fr_FR-siwis-medium.onnx", url: `${SIWIS}/fr_FR-siwis-medium.onnx`, sha256: "b1d946fd68d0347155fa59bce0a018924abbef3c1561181db45ca463d83963ef" },
    { name: "fr_FR-siwis-medium.onnx.json", url: `${SIWIS}/fr_FR-siwis-medium.onnx.json`, sha256: "3b3efdbcdcae930c40d8255527170ec5c87bf05e510b67f53d75fd028df40f43" },
  ],
};

/** Révision figée du modèle LinTO de la darija (LINAGORA, apache-2.0). */
const LINTO = "https://huggingface.co/linagora/linto-asr-ar-tn-0.1/resolve/8ad50ec266ecfba2aec33579b4434384c97eb49a";

/**
 * L'oreille tunisienne : LinTO ASR ar-tn 0.1, en version légère (« android-model », Kaldi), qui entend la darija
 * et ses mots français. Choisie sur les tests LinTO (docs/superpowers/plans/2026-12-05-oreille-tunisienne.md).
 * L'exemple : 15 s de darija du même dépôt, pour essayer l'oreille.
 */
export const TUNISIAN_EARS = {
  archive: { name: "android-model.zip", url: `${LINTO}/android-model.zip`, sha256: "91811df61515172420c583bb901cd6c4c200a6e4fdf3437f539f5dcf851cbd29", root: "android-model" },
  sample: { name: "exemple.wav", url: `${LINTO}/sample.wav`, sha256: "14e1c9da49a79e9dbc173e485c5c753b8a3a376b4afd1462f066569060bce742" },
};

/** Le Python de .venv : Windows le range dans Scripts, les autres systèmes dans bin. */
export function venvPython(platform = process.platform) {
  return platform === "win32" ? join(VENV_DIR, "Scripts", "python.exe") : join(VENV_DIR, "bin", "python");
}

/** La commande qui lance le moteur de voix avec la voix française. */
export function defaultTtsCommand(platform = process.platform) {
  return [venvPython(platform), TTS_SCRIPT, "--voice", `${FRENCH_VOICE.name}=${join(MODELS_DIR, FRENCH_VOICE.model)}`];
}

/** La commande qui lance le moteur d'écoute avec l'oreille tunisienne. */
export function defaultSttCommand(platform = process.platform) {
  return [venvPython(platform), STT_SCRIPT, "--model", EARS_DIR];
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function intact(path, expected) {
  try {
    return sha256(await readFile(path)) === expected;
  } catch (err) {
    if (err?.code === "ENOENT") return false;
    throw err;
  }
}

/** Télécharge un fichier et vérifie sa somme SHA-256 avant de le rendre. */
async function fetchVerified(file, what, { fetchFn, log }) {
  const res = await fetchFn(file.url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const size = Number(res.headers.get("content-length"));
  log(`Téléchargement ${what} : ${file.name}${size ? ` (${Math.round(size / 1e6)} Mo)` : ""}…`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (sha256(bytes) !== file.sha256) throw new Error("somme de contrôle incorrecte (fichier abîmé ou changé)");
  return bytes;
}

/**
 * Télécharge les fichiers d'une voix qui manquent ou sont abîmés. Un fichier n'arrive dans le dossier
 * qu'entier et avec la bonne somme SHA-256 : sinon rien n'est laissé, et le prochain essai recommence.
 * @returns {Promise<string[]>} les fichiers téléchargés
 */
export async function downloadVoice(voice = FRENCH_VOICE, dir = MODELS_DIR, { fetchFn = fetch, log = console.log } = {}) {
  await mkdir(dir, { recursive: true });
  const downloaded = [];
  for (const file of voice.files) {
    const path = join(dir, file.name);
    if (await intact(path, file.sha256)) continue;
    const part = `${path}.part`;
    try {
      await writeFile(part, await fetchVerified(file, "de la voix", { fetchFn, log }));
      await rename(part, path);
    } catch (err) {
      await rm(part, { force: true });
      throw new Error(`Voix non téléchargée (${file.name}) : ${err.message}`);
    }
    downloaded.push(file.name);
  }
  return downloaded;
}

/** L'oreille est là, dans la version attendue : son dossier porte la somme de l'archive dont il vient. */
export function earsInstalled(dir = EARS_DIR, ears = TUNISIAN_EARS) {
  try {
    return readFileSync(join(dir, ".sha256"), "utf8").trim() === ears.archive.sha256;
  } catch {
    return false;
  }
}

/** Ouvre une archive ZIP avec le Python du serveur vocal (zipfile retire les chemins absolus et les « .. »). */
function extractZip(zip, dest) {
  const result = spawnSync(venvPython(), ["-I", "-m", "zipfile", "-e", zip, dest], { encoding: "utf8", windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`archive illisible : ${(result.stderr || result.error?.message || "").trim()}`);
}

/**
 * Télécharge l'oreille tunisienne si elle manque ou change de version : l'archive (somme vérifiée) est ouverte à côté,
 * puis le modèle prend la place de l'ancien d'un seul coup. En cas d'échec, rien n'est laissé. Puis l'exemple de darja.
 */
export async function downloadEars(ears = TUNISIAN_EARS, dir = EARS_DIR, { fetchFn = fetch, log = console.log, extract = extractZip } = {}) {
  const zip = `${dir}.zip`;
  const part = `${dir}.part`;
  try {
    if (!earsInstalled(dir, ears)) {
      await rm(part, { recursive: true, force: true });
      await mkdir(part, { recursive: true });
      await writeFile(zip, await fetchVerified(ears.archive, "de l'oreille tunisienne", { fetchFn, log }));
      await extract(zip, part);
      const model = join(part, ears.archive.root);
      if (!existsSync(join(model, "am", "final.mdl"))) throw new Error(`archive inattendue (pas de ${ears.archive.root}/am/final.mdl)`);
      await rm(dir, { recursive: true, force: true });
      await rename(model, dir);
      await writeFile(join(dir, ".sha256"), ears.archive.sha256);
    }
    const sample = join(dir, ears.sample.name);
    if (!(await intact(sample, ears.sample.sha256))) {
      await writeFile(`${sample}.part`, await fetchVerified(ears.sample, "de l'oreille tunisienne", { fetchFn, log }));
      await rename(`${sample}.part`, sample);
    }
  } catch (err) {
    if (!earsInstalled(dir, ears)) await rm(dir, { recursive: true, force: true });
    throw new Error(`Oreille tunisienne non téléchargée : ${err.message}`);
  } finally {
    await rm(zip, { force: true });
    await rm(part, { recursive: true, force: true });
  }
}
