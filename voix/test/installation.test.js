// Téléchargement de la voix du PC : seuls des fichiers intacts (somme SHA-256 vérifiée) arrivent dans voix/modeles.
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import assert from "node:assert/strict";
import { downloadVoice } from "../src/installation.js";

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
