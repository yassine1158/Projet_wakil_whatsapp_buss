// Démarrage du serveur vocal tel qu'on le lance (« node src/server.js »), sur un PC comme avec Docker.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { it } from "node:test";
import assert from "node:assert/strict";
import { WebSocketServer } from "ws";

const cwd = fileURLToPath(new URL("..", import.meta.url));
/** Le faux moteur de voix, à la place de Piper. */
const FAKE_ENGINE = fileURLToPath(new URL("./fixtures/faux-moteur.js", import.meta.url));

it("démarre et se relie à Wakil avec le secret", { timeout: 15000 }, async () => {
  const http = createServer();
  const wss = new WebSocketServer({ server: http });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  const connection = once(wss, "connection");
  const env = { ...process.env, WORKER_URL: `http://127.0.0.1:${http.address().port}/`, BRIDGE_SECRET: "s3cret", TTS_COMMAND: JSON.stringify([process.execPath, FAKE_ENGINE]) };
  const child = spawn(process.execPath, ["src/server.js"], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  try {
    const [, request] = await connection;
    assert.equal(request.url, "/voice/bridge?protocole=2");
    assert.equal(request.headers.authorization, "Bearer s3cret");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.match(output, /Voix du PC prête/);
    assert.match(output, /Relié à Wakil/);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit");
    wss.close();
    http.close();
  }
});

it("s'arrête avec un message clair quand les réglages manquent", () => {
  const result = spawnSync(process.execPath, ["src/server.js"], { cwd, env: { PATH: process.env.PATH, WORKER_URL: "", BRIDGE_SECRET: "" }, encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /WORKER_URL manquant/);
  assert.match(result.stderr, /node src\/preparer\.js/);
});

it("s'arrête avec un message clair quand la voix ne démarre pas", () => {
  const env = { PATH: process.env.PATH, WORKER_URL: "http://127.0.0.1:9/", BRIDGE_SECRET: "s3cret", TTS_COMMAND: JSON.stringify([process.execPath, FAKE_ENGINE, "--echec"]) };
  const result = spawnSync(process.execPath, ["src/server.js"], { cwd, env, encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /La voix du PC ne démarre pas/);
  assert.match(result.stderr, /Modèle introuvable/);
  assert.match(result.stderr, /node src\/preparer\.js/);
});
