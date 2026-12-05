// Réglages du serveur vocal : lecture de voix/.env (y compris écrit sous Windows), préparation sur un PC, et moteur de voix.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_WORKER_URL, loadConfig, prepareEnvFile, readEnvFile } from "../src/config.js";

const dir = mkdtempSync(join(tmpdir(), "wakil-voix-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = (content) => {
  const path = join(dir, `env-${++n}`);
  if (content !== undefined) writeFileSync(path, content);
  return path;
};

describe("loadConfig", () => {
  const env = { WORKER_URL: "https://w.exemple", BRIDGE_SECRET: "s" };

  it("passe l'adresse du Worker en WebSocket et lit les serveurs STUN", () => {
    const { workerWs, secret, iceServers } = loadConfig({ WORKER_URL: " https://wakil.exemple.workers.dev/ ", BRIDGE_SECRET: " s3cret ", STUN_URLS: "stun:a:3478, stun:b:19302" });
    assert.deepEqual({ workerWs, secret, iceServers }, { workerWs: "wss://wakil.exemple.workers.dev", secret: "s3cret", iceServers: [{ urls: "stun:a:3478" }, { urls: "stun:b:19302" }] });
  });

  it("refuse des réglages manquants", () => {
    assert.throws(() => loadConfig({ BRIDGE_SECRET: "x" }), /WORKER_URL manquant/);
    assert.throws(() => loadConfig({ WORKER_URL: "https://w.exemple" }), /BRIDGE_SECRET manquant/);
  });

  it("fait parler le PC avec le Python et la voix installés par le préparateur", () => {
    const tts = loadConfig(env, "win32").tts;
    assert.match(tts[0], /[\\/]\.venv[\\/]Scripts[\\/]python\.exe$/);
    assert.match(tts[1], /[\\/]src[\\/]tts\.py$/);
    assert.equal(tts[2], "--voice");
    assert.match(tts[3], /^fr=.*fr_FR-siwis-medium\.onnx$/);
    assert.match(loadConfig(env, "linux").tts[0], /[\\/]\.venv[\\/]bin[\\/]python$/);
    assert.deepEqual(loadConfig({ ...env, TTS_COMMAND: " " }, "linux").tts, loadConfig(env, "linux").tts); // ligne vide dans .env
  });

  it("accepte un autre moteur de voix, et refuse une commande illisible", () => {
    assert.deepEqual(loadConfig({ ...env, TTS_COMMAND: '["node","moteur.js"]' }).tts, ["node", "moteur.js"]);
    assert.throws(() => loadConfig({ ...env, TTS_COMMAND: "node moteur.js" }), /TTS_COMMAND/);
    assert.throws(() => loadConfig({ ...env, TTS_COMMAND: "[]" }), /TTS_COMMAND/);
    assert.throws(() => loadConfig({ ...env, TTS_COMMAND: '"node"' }), /TTS_COMMAND/);
  });

  it("fait écouter la darja au PC avec l'oreille installée par le préparateur, et sans elle quand elle manque", () => {
    const stt = loadConfig(env, "win32", { earsReady: true }).stt;
    assert.match(stt[0], /[\\/]\.venv[\\/]Scripts[\\/]python\.exe$/);
    assert.match(stt[1], /[\\/]src[\\/]stt\.py$/);
    assert.equal(stt[2], "--model");
    assert.match(stt[3], /[\\/]modeles[\\/]oreille-tn$/);
    assert.equal(loadConfig(env, "linux", { earsReady: false }).stt, null);
  });

  it("accepte une autre oreille, et refuse une commande illisible", () => {
    assert.deepEqual(loadConfig({ ...env, STT_COMMAND: '["node","oreille.js"]' }, "linux", { earsReady: false }).stt, ["node", "oreille.js"]);
    assert.throws(() => loadConfig({ ...env, STT_COMMAND: "node oreille.js" }), /STT_COMMAND/);
  });
});

describe("readEnvFile", () => {
  it("lit un fichier écrit sous Windows : marque BOM et fins de ligne CRLF", () => {
    assert.deepEqual(readEnvFile(file("﻿WORKER_URL=https://w.exemple\r\nBRIDGE_SECRET=abc\r\n")), { WORKER_URL: "https://w.exemple", BRIDGE_SECRET: "abc" });
  });

  it("lit un fichier en UTF-16 (« > » dans Windows PowerShell)", () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("BRIDGE_SECRET=abc\r\n", "utf16le")]);
    assert.deepEqual(readEnvFile(file(utf16)), { BRIDGE_SECRET: "abc" });
  });
});

describe("prepareEnvFile", () => {
  it("crée le fichier avec l'adresse de Wakil et un secret tout neuf", () => {
    const path = file();
    const { secret, created } = prepareEnvFile(path);
    assert.ok(created);
    assert.match(secret, /^[0-9a-f]{64}$/);
    assert.equal(readFileSync(path, "utf8"), `WORKER_URL=${DEFAULT_WORKER_URL}\nBRIDGE_SECRET=${secret}\n`);
  });

  it("garde le secret déjà là", () => {
    const path = file();
    const first = prepareEnvFile(path);
    const before = readFileSync(path, "utf8");
    assert.deepEqual(prepareEnvFile(path, { newSecret: () => "autre" }), { secret: first.secret, created: false });
    assert.equal(readFileSync(path, "utf8"), before);
  });

  it("complète une copie de .env.example sans toucher aux autres lignes", () => {
    const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
    const path = file(example);
    const { secret, created } = prepareEnvFile(path, { newSecret: () => "neuf" });
    assert.deepEqual({ secret, created }, { secret: "neuf", created: true });
    const text = readFileSync(path, "utf8");
    assert.deepEqual(readEnvFile(path), { WORKER_URL: DEFAULT_WORKER_URL, BRIDGE_SECRET: "neuf" });
    assert.equal(text.split("\n").length, example.trimEnd().split("\n").length + 1, "mêmes lignes, rien d'ajouté");
    assert.match(text, /# STUN_URLS=/);
  });

  it("garde une adresse de Worker déjà choisie", () => {
    const path = file("WORKER_URL=https://autre.exemple.dev\r\nBRIDGE_SECRET=\r\n");
    prepareEnvFile(path, { newSecret: () => "neuf" });
    assert.deepEqual(readEnvFile(path), { WORKER_URL: "https://autre.exemple.dev", BRIDGE_SECRET: "neuf" });
  });
});
