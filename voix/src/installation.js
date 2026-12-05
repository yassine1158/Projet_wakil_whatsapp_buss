// La voix du PC : où vivent Python, Piper et les voix, et comment les télécharger sans faute.
import { createHash } from "node:crypto";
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

/** Le Python de .venv : Windows le range dans Scripts, les autres systèmes dans bin. */
export function venvPython(platform = process.platform) {
  return platform === "win32" ? join(VENV_DIR, "Scripts", "python.exe") : join(VENV_DIR, "bin", "python");
}

/** La commande qui lance le moteur de voix avec la voix française. */
export function defaultTtsCommand(platform = process.platform) {
  return [venvPython(platform), TTS_SCRIPT, "--voice", `${FRENCH_VOICE.name}=${join(MODELS_DIR, FRENCH_VOICE.model)}`];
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
      const res = await fetchFn(file.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const size = Number(res.headers.get("content-length"));
      log(`Téléchargement de la voix : ${file.name}${size ? ` (${Math.round(size / 1e6)} Mo)` : ""}…`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (sha256(bytes) !== file.sha256) throw new Error("somme de contrôle incorrecte (fichier abîmé ou changé)");
      await writeFile(part, bytes);
      await rename(part, path);
    } catch (err) {
      await rm(part, { force: true });
      throw new Error(`Voix non téléchargée (${file.name}) : ${err.message}`);
    }
    downloaded.push(file.name);
  }
  return downloaded;
}
