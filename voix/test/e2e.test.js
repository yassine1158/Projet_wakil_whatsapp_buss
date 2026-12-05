// Test de bout en bout du serveur vocal : un faux Wakil (le Worker) et un faux WhatsApp (WebRTC)
// s'échangent un vrai appel, son compris.
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import wrtc from "@roamhq/wrtc";
import { WebSocketServer } from "ws";
import { Control } from "../src/control.js";
import { CallManager } from "../src/manager.js";
import { level } from "../src/audio.js";
import { LocalVoice } from "../src/tts.js";

const { RTCPeerConnection, nonstandard } = wrtc;
const SECRET = "secret-de-test";
/** Faux moteur de voix : 0,1 s de son par mot. */
const FAKE_ENGINE = fileURLToPath(new URL("./fixtures/faux-moteur.js", import.meta.url));

const mp3 = (seconds, freq = 600) =>
  spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${seconds}`, "-ac", "1", "-ar", "22050", "-b:a", "64k", "-f", "mp3", "pipe:1"]).stdout.toString("base64");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 8000, label = "condition") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await wait(25);
  }
  throw new Error(`Délai dépassé : ${label}`);
}

/** Faux WhatsApp : une connexion WebRTC qui parle (un son continu, coupable) et mesure ce qu'elle entend. */
function fakeWhatsApp() {
  const pc = new RTCPeerConnection();
  const source = new nonstandard.RTCAudioSource();
  pc.addTrack(source.createTrack());
  const heard = { frames: 0, loudFrames: 0 };
  let speaking = false;
  let t = 0;
  const timer = setInterval(() => {
    const samples = new Int16Array(480);
    if (speaking) for (let i = 0; i < 480; i++, t++) samples[i] = Math.round(9000 * Math.sin((2 * Math.PI * 300 * t) / 48000));
    source.onData({ samples, sampleRate: 48000, bitsPerSample: 16, channelCount: 1, numberOfFrames: 480 });
  }, 10);
  let sink;
  pc.ontrack = (e) => {
    sink = new nonstandard.RTCAudioSink(e.track);
    sink.ondata = ({ samples }) => {
      heard.frames++;
      if (level(samples) > 0.02) heard.loudFrames++;
    };
  };
  const gathered = () => new Promise((r) => (pc.iceGatheringState === "complete" ? r() : (pc.onicegatheringstatechange = () => pc.iceGatheringState === "complete" && r())));
  return {
    pc,
    heard,
    speak: (on) => (speaking = on),
    async offer() {
      await pc.setLocalDescription(await pc.createOffer());
      await gathered();
      return pc.localDescription.sdp;
    },
    async answer(offerSdp) {
      await pc.setRemoteDescription({ type: "offer", sdp: offerSdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered();
      return pc.localDescription.sdp;
    },
    close() {
      clearInterval(timer);
      sink?.stop();
      pc.close();
    },
  };
}

describe("serveur vocal", () => {
  let http, wss, control, manager, voice, bridgeSocket, bridgeProtocol, port;
  const results = new Map();
  const events = [];
  const audioSockets = [];
  let nextId = 0;

  const command = async (cmd) => {
    const id = `c${++nextId}`;
    bridgeSocket.send(JSON.stringify({ ...cmd, id }));
    await until(() => results.has(id), 8000, `réponse à ${cmd.type}`);
    const res = results.get(id);
    assert.ok(res.ok, `ordre ${cmd.type} refusé : ${res.error}`);
    return res.result;
  };

  /** Un appel entrant décroché, et sa liaison avec Wakil. */
  async function incoming(callId) {
    const wa = fakeWhatsApp();
    const { sdp } = await command({ type: "answer", callId, sdp: await wa.offer() });
    await wa.pc.setRemoteDescription({ type: "answer", sdp });
    const count = audioSockets.length;
    await command({ type: "start", callId, room: { tenant: "sana", pnid: "123456", customer: "21650123456", direction: "in" } });
    await until(() => audioSockets.length > count, 5000, "liaison du son avec Wakil");
    return { wa, audio: audioSockets[count] };
  }

  async function hangup(callId, wa, audio) {
    await command({ type: "hangup", callId });
    await until(() => audio.closed, 5000, "fermeture du son");
    wa.close();
  }

  before(async () => {
    http = createServer();
    wss = new WebSocketServer({ server: http });
    wss.on("connection", (ws, req) => {
      assert.equal(req.headers.authorization, `Bearer ${SECRET}`);
      const url = new URL(req.url, "http://x");
      if (url.pathname === "/voice/bridge") {
        bridgeSocket = ws;
        bridgeProtocol = url.searchParams.get("protocole");
        ws.on("message", (raw) => {
          const m = JSON.parse(String(raw));
          if (m.type === "result") results.set(m.id, m);
          if (m.type === "event") events.push(m);
          if (m.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
        });
      } else if (url.pathname === "/voice/ws") {
        const entry = { ws, params: Object.fromEntries(url.searchParams), chunks: [], texts: [], closed: false };
        ws.on("message", (raw, isBinary) => (isBinary ? entry.chunks.push(Buffer.from(raw)) : entry.texts.push(JSON.parse(String(raw)))));
        ws.on("close", () => (entry.closed = true));
        audioSockets.push(entry);
      }
    });
    await new Promise((r) => http.listen(0, "127.0.0.1", r));
    port = http.address().port;
    const config = { workerWs: `ws://127.0.0.1:${port}`, secret: SECRET, iceServers: [] };
    voice = new LocalVoice({ command: [process.execPath, FAKE_ENGINE], log: () => {} });
    manager = new CallManager(config, () => {}, (event) => control.send(event), voice);
    control = new Control(config, manager, () => {});
    control.connect();
    await until(() => bridgeSocket, 5000, "liaison du serveur vocal");
  });

  after(() => {
    manager.hangupAll();
    voice.stop();
    control.stop();
    wss.close();
    http.close();
  });

  it("dit à Wakil, en se connectant, qu'il fabrique la voix lui-même (protocole 2)", () => {
    // Sans cette annonce, Wakil refuse le serveur vocal : un ancien serveur décrocherait des appels muets.
    assert.equal(bridgeProtocol, "2");
  });

  it("décroche un appel entrant, fait entendre Wakil, transmet le client et se laisse couper la parole", { timeout: 30000 }, async () => {
    const wa = fakeWhatsApp();
    const { sdp } = await command({ type: "answer", callId: "wacid.IN", sdp: await wa.offer() });
    assert.match(sdp, /a=sendrecv/);
    await wa.pc.setRemoteDescription({ type: "answer", sdp });

    await command({ type: "start", callId: "wacid.IN", room: { tenant: "sana", pnid: "123456", customer: "21650123456", direction: "in" } });
    await until(() => audioSockets.length === 1, 5000, "liaison du son avec Wakil");
    const audio = audioSockets[0];
    assert.deepEqual(audio.params, { call: "wacid.IN", tenant: "sana", pnid: "123456", customer: "21650123456", direction: "in" });

    // Wakil dit bonjour : le client l'entend.
    audio.ws.send(JSON.stringify({ type: "state", state: "speaking" }));
    audio.ws.send(JSON.stringify({ type: "audio", format: "mp3", data: mp3(0.5) }));
    await until(() => wa.heard.loudFrames > 20, 8000, "voix de Wakil chez le client");
    await wait(900); // fin de la phrase

    // Le client parle : Wakil reçoit son son en PCM 16 kHz, par paquets de 100 ms.
    const before = audio.chunks.length;
    wa.speak(true);
    await until(() => audio.chunks.length >= before + 5, 8000, "son du client chez Wakil");
    assert.ok(audio.chunks.every((c) => c.length === 3200));
    const loudest = Math.max(...audio.chunks.slice(before).map((c) => level(new Int16Array(c.buffer, c.byteOffset, 1600))));
    assert.ok(loudest > 0.05, `le son du client arrive bien fort (${loudest.toFixed(3)})`);

    // Wakil répond longuement ; le client lui coupe la parole : Wakil est prévenu.
    audio.ws.send(JSON.stringify({ type: "audio", format: "mp3", data: mp3(4) }));
    await until(() => audio.texts.some((m) => m.type === "interrupt"), 8000, "coupure de parole");
    wa.speak(false);

    // Wakil raccroche : fin de l'appel signalée au Worker.
    audio.ws.send(JSON.stringify({ type: "end", reason: "silence" }));
    await until(() => events.length === 1, 20000, "fin de l'appel signalée");
    assert.deepEqual(events[0], { type: "event", event: "ended", callId: "wacid.IN", reason: "silence" });
    await until(() => audio.closed, 5000, "fermeture du son");
    assert.equal(manager.size, 0);
    wa.close();
  });

  it("passe un appel sortant : Wakil parle quand le client décroche, et Meta peut raccrocher", { timeout: 30000 }, async () => {
    const wa = fakeWhatsApp();
    const { sdp: offer } = await command({ type: "offer", callId: "out-1", room: { tenant: "sana", pnid: "123456", customer: "21650123456", direction: "out" } });
    const answer = await wa.answer(offer);
    await command({ type: "bind", callId: "out-1", as: "wacid.OUT" });
    await command({ type: "remote", callId: "wacid.OUT", sdp: answer, local: "out-1" });

    await until(() => audioSockets.length === 2, 8000, "Wakil relié quand le client décroche");
    assert.equal(audioSockets[1].params.call, "wacid.OUT");
    assert.equal(audioSockets[1].params.direction, "out");

    const eventsBefore = events.length;
    await command({ type: "hangup", callId: "wacid.OUT" });
    await until(() => audioSockets[1].closed, 5000, "fermeture du son");
    await wait(200);
    assert.equal(events.length, eventsBefore, "pas de fin signalée quand c'est Meta qui raccroche");
    assert.equal(manager.size, 0);
    wa.close();
  });

  it("fait dire les phrases de Wakil par la voix du PC", { timeout: 30000 }, async () => {
    const { wa, audio } = await incoming("wacid.SAY");
    audio.ws.send(JSON.stringify({ type: "state", state: "speaking" }));
    audio.ws.send(JSON.stringify({ type: "say", text: "Bonjour et bienvenue chez nous" })); // 5 mots : 0,5 s
    await until(() => wa.heard.loudFrames >= 30, 5000, "voix du PC entendue");
    await hangup("wacid.SAY", wa, audio);
  });

  it("se tait quand le client coupe la parole, même si toutes les phrases sont déjà arrivées", { timeout: 30000 }, async () => {
    const { wa, audio } = await incoming("wacid.COUPE");
    // Comme le Worker au téléphone : toute la réponse part d'un coup, sans attendre que le PC la dise.
    const sentence = Array(20).fill("mot").join(" "); // 2 s chacune
    audio.ws.send(JSON.stringify({ type: "state", state: "speaking" }));
    for (let i = 0; i < 3; i++) audio.ws.send(JSON.stringify({ type: "say", text: sentence }));
    audio.ws.send(JSON.stringify({ type: "spoken" }));
    audio.ws.send(JSON.stringify({ type: "state", state: "listening" }));
    await until(() => wa.heard.loudFrames >= 20, 5000, "Wakil parle");

    wa.speak(true);
    await until(() => audio.texts.some((m) => m.type === "interrupt"), 8000, "coupure de parole");
    wa.speak(false);
    const heard = wa.heard.loudFrames;
    await wait(1500);
    assert.ok(wa.heard.loudFrames - heard < 20, `Wakil continue de parler après la coupure (${wa.heard.loudFrames - heard} trames)`);
    await hangup("wacid.COUPE", wa, audio);
  });

  it("ne dit pas une phrase d'avant la coupure, même quand la voix la rend après", { timeout: 30000 }, async () => {
    const { wa, audio } = await incoming("wacid.LENT");
    audio.ws.send(JSON.stringify({ type: "state", state: "speaking" }));
    audio.ws.send(JSON.stringify({ type: "say", text: Array(20).fill("mot").join(" ") })); // 2 s
    audio.ws.send(JSON.stringify({ type: "say", text: "lent une phrase encore en fabrication" })); // rendue au bout de 2 s…
    audio.ws.send(JSON.stringify({ type: "say", text: "une phrase qui attend derrière" })); // …et celle-ci attend son tour
    audio.ws.send(JSON.stringify({ type: "spoken" }));
    audio.ws.send(JSON.stringify({ type: "state", state: "listening" }));
    await until(() => wa.heard.loudFrames >= 20, 5000, "Wakil parle");

    wa.speak(true);
    await until(() => audio.texts.some((m) => m.type === "interrupt"), 8000, "coupure de parole");
    wa.speak(false);
    audio.ws.send(JSON.stringify({ type: "state", state: "thinking" })); // le tour suivant commence avant que la voix ait fini
    const heard = wa.heard.loudFrames;
    await wait(3000);
    assert.ok(wa.heard.loudFrames - heard < 20, `une phrase d'avant la coupure a été dite (${wa.heard.loudFrames - heard} trames)`);
    await hangup("wacid.LENT", wa, audio);
  });
});
