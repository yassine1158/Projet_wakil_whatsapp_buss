import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { defaultSttCommand, defaultTtsCommand, earsInstalled } from "./installation.js";

/** Les réglages du serveur vocal (voix/.env). Avec Docker, compose les passe déjà ; sur un PC, server.js lit ce fichier. */
export const ENV_FILE = fileURLToPath(new URL("../.env", import.meta.url));

/** L'adresse de Wakil, proposée par défaut. */
export const DEFAULT_WORKER_URL = "https://wakil-whatsapp.yassinechaabane72.workers.dev";
/** L'adresse d'exemple de .env.example, à remplacer. */
const EXAMPLE_WORKER_URL = "https://wakil-whatsapp.exemple.workers.dev";

/**
 * Réglages lus dans l'environnement (voir voix/README.md).
 * `stt` : la commande de l'oreille tunisienne, ou null quand elle n'est pas installée (Wakil entend alors en français).
 */
export function loadConfig(env = process.env, platform = process.platform, { earsReady = earsInstalled() } = {}) {
  const worker = (env.WORKER_URL ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(worker)) throw new Error("WORKER_URL manquant (par exemple https://wakil-whatsapp.exemple.workers.dev)");
  const secret = (env.BRIDGE_SECRET ?? "").trim();
  if (!secret) throw new Error("BRIDGE_SECRET manquant (le même secret que dans GitHub)");
  const stun = env.STUN_URLS ?? "stun:stun.cloudflare.com:3478,stun:stun.l.google.com:19302";
  return {
    workerWs: worker.replace(/^http/, "ws"),
    secret,
    iceServers: stun.split(",").map((s) => s.trim()).filter(Boolean).map((urls) => ({ urls })),
    tts: commandSetting(env.TTS_COMMAND, "TTS_COMMAND", '["python","src/tts.py","--voice","fr=modeles/voix.onnx"]') ?? defaultTtsCommand(platform),
    stt: commandSetting(env.STT_COMMAND, "STT_COMMAND", '["python","src/stt.py","--model","modeles/oreille-tn"]') ?? (earsReady ? defaultSttCommand(platform) : null),
  };
}

/**
 * Un moteur du PC remplacé par un autre (réglage avancé TTS_COMMAND ou STT_COMMAND) : un tableau JSON.
 * Rien (ou une ligne vide) : null, et le moteur installé par le préparateur sert.
 */
function commandSetting(raw, name, example) {
  if (!raw?.trim()) return null;
  let command;
  try {
    command = JSON.parse(raw);
  } catch {}
  if (!Array.isArray(command) || !command.length || !command.every((part) => typeof part === "string" && part)) {
    throw new Error(`${name} illisible : un tableau JSON est attendu, par exemple ${example}`);
  }
  return command;
}

/** Texte d'un fichier .env, y compris tel que l'écrivent les outils de Windows (marque BOM, UTF-16 de PowerShell). */
function decode(raw) {
  const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString("utf16le") : raw.toString("utf8");
  return text.replace(/^﻿/, "");
}

export function readEnvFile(file) {
  return parseEnv(decode(readFileSync(file)));
}

/**
 * Crée le fichier .env s'il manque, ou complète un BRIDGE_SECRET vide (copie de .env.example),
 * sans toucher aux autres lignes. Un secret déjà là est gardé.
 * @returns {{ secret: string, created: boolean }}
 */
export function prepareEnvFile(file, { workerUrl = DEFAULT_WORKER_URL, newSecret = () => randomBytes(32).toString("hex") } = {}) {
  let text = "";
  try {
    text = decode(readFileSync(file));
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  const values = parseEnv(text);
  const existing = (values.BRIDGE_SECRET ?? "").trim();
  if (existing) return { secret: existing, created: false };

  const secret = newSecret();
  const lines = text.split(/\r?\n/);
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  const set = (key, value) => {
    const i = lines.findIndex((line) => line.trimStart().startsWith(`${key}=`));
    if (i >= 0) lines[i] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  };
  const worker = (values.WORKER_URL ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(worker) || worker === EXAMPLE_WORKER_URL) set("WORKER_URL", workerUrl);
  set("BRIDGE_SECRET", secret);
  writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
  return { secret, created: true };
}
