// Téléchargement de la voix du PC : seuls des fichiers intacts (somme SHA-256 vérifiée) arrivent dans voix/modeles.
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import assert from "node:assert/strict";
import { downloadEars, downloadVoice, earsInstalled } from "../src/installation.js";

const ABC = { name: "a.onnx", url: "https://x/a", sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" }; // SHA-256 de "abc"
const voice = { name: "t", model: "a.onnx", files: [ABC] };
const log = () => {};

/** Un faux réseau : rend toujours la même réponse et note les adresses demandées. */
function network(response) {
  const asked = [];
  const fetchFn = async (url) => {
    asked.push(url);
    return response();
  };
  return { asked, fetchFn };
}

it("télécharge la voix, vérifie sa somme et ne la retélécharge pas", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voix-"));
  const { asked, fetchFn } = network(() => new Response("abc"));
  assert.deepEqual(await downloadVoice(voice, dir, { fetchFn, log }), ["a.onnx"]);
  assert.equal(await readFile(join(dir, "a.onnx"), "utf8"), "abc");
  assert.deepEqual(await downloadVoice(voice, dir, { fetchFn, log }), []);
  assert.deepEqual(asked, ["https://x/a"]);
});

it("remplace un fichier abîmé déjà présent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voix-"));
  await writeFile(join(dir, "a.onnx"), "xyz");
  const { fetchFn } = network(() => new Response("abc"));
  assert.deepEqual(await downloadVoice(voice, dir, { fetchFn, log }), ["a.onnx"]);
  assert.equal(await readFile(join(dir, "a.onnx"), "utf8"), "abc");
});

it("refuse un fichier dont la somme ne correspond pas, sans rien laisser", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voix-"));
  const { fetchFn } = network(() => new Response("abd"));
  await assert.rejects(downloadVoice(voice, dir, { fetchFn, log }), /somme de contrôle/);
  assert.deepEqual(await readdir(dir), []);
});

it("signale une erreur de téléchargement, sans rien laisser", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voix-"));
  const { fetchFn } = network(() => new Response("Not Found", { status: 404 }));
  await assert.rejects(downloadVoice(voice, dir, { fetchFn, log }), /404/);
  assert.deepEqual(await readdir(dir), []);
});

// L'oreille tunisienne : une archive (vérifiée) ouverte dans voix/modeles/oreille-tn, et un exemple de darja.
const SHA_XYZ = "3608bca1e44ea6c4d268eb6db02260269892c0b42b86bbf1e77a6fa16c3c9282"; // SHA-256 de "xyz"
const ears = {
  archive: { name: "m.zip", url: "https://x/m.zip", sha256: ABC.sha256, root: "android-model" },
  sample: { name: "exemple.wav", url: "https://x/exemple.wav", sha256: SHA_XYZ },
};
/** Un faux réseau qui rend l'archive « abc » et l'exemple « xyz ». */
const earsNetwork = () => network2({ "https://x/m.zip": "abc", "https://x/exemple.wav": "xyz" });
function network2(bodies) {
  const asked = [];
  return { asked, fetchFn: async (url) => (asked.push(url), new Response(bodies[url])) };
}
/** Une fausse extraction : pose le modèle attendu (android-model/am/final.mdl), ou rien. */
const extractor = (good = true) => async (zip, dest) => {
  assert.equal(await readFile(zip, "utf8"), "abc");
  if (!good) return;
  await mkdir(join(dest, "android-model", "am"), { recursive: true });
  await writeFile(join(dest, "android-model", "am", "final.mdl"), "modèle");
};

it("télécharge l'oreille, ouvre l'archive à sa place, puis ne retélécharge rien", async () => {
  const parent = await mkdtemp(join(tmpdir(), "oreille-"));
  const dir = join(parent, "oreille-tn");
  const { asked, fetchFn } = earsNetwork();
  await downloadEars(ears, dir, { fetchFn, log, extract: extractor() });
  assert.equal(await readFile(join(dir, "am", "final.mdl"), "utf8"), "modèle");
  assert.equal(await readFile(join(dir, "exemple.wav"), "utf8"), "xyz");
  assert.ok(earsInstalled(dir, ears));
  assert.deepEqual(await readdir(parent), ["oreille-tn"]); // ni archive ni dossier provisoire
  await downloadEars(ears, dir, { fetchFn, log, extract: extractor() });
  assert.deepEqual(asked, ["https://x/m.zip", "https://x/exemple.wav"]);
});

it("refuse une archive dont la somme ne correspond pas, sans rien laisser", async () => {
  const parent = await mkdtemp(join(tmpdir(), "oreille-"));
  const { fetchFn } = network2({ "https://x/m.zip": "abd" });
  await assert.rejects(downloadEars(ears, join(parent, "oreille-tn"), { fetchFn, log, extract: extractor() }), /Oreille tunisienne non téléchargée.*somme de contrôle/);
  assert.deepEqual(await readdir(parent), []);
});

it("refuse une archive sans le modèle attendu, sans rien laisser", async () => {
  const parent = await mkdtemp(join(tmpdir(), "oreille-"));
  const { fetchFn } = earsNetwork();
  await assert.rejects(downloadEars(ears, join(parent, "oreille-tn"), { fetchFn, log, extract: extractor(false) }), /android-model\/am\/final\.mdl/);
  assert.deepEqual(await readdir(parent), []);
});

it("remplace une oreille d'une autre version", async () => {
  const parent = await mkdtemp(join(tmpdir(), "oreille-"));
  const dir = join(parent, "oreille-tn");
  await mkdir(join(dir, "am"), { recursive: true });
  await writeFile(join(dir, "am", "ancien.mdl"), "ancien");
  await writeFile(join(dir, ".sha256"), "une-autre-version");
  assert.equal(earsInstalled(dir, ears), false);
  const { fetchFn } = earsNetwork();
  await downloadEars(ears, dir, { fetchFn, log, extract: extractor() });
  assert.deepEqual((await readdir(join(dir, "am"))).sort(), ["final.mdl"]);
  assert.ok(earsInstalled(dir, ears));
});
