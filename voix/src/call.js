import wrtc from "@roamhq/wrtc";
import WebSocket from "ws";
import { decodeMp3, Downsampler, level, Player, resample, RTC_RATE, toMono } from "./audio.js";

const { RTCPeerConnection, nonstandard } = wrtc;
const { RTCAudioSink, RTCAudioSource } = nonstandard;

/** Voix assez forte, assez longtemps, pour couper la parole à Wakil (mêmes réglages que le site). */
const BARGE_LEVEL = 0.06;
const BARGE_SECONDS = 0.3;
/** Pendant que Wakil parle, on garde les 500 dernières ms du client : le début de sa phrase s'il coupe la parole. */
const BACKLOG = 5;
/** Garde-fou : aucun appel ne dépasse 15 minutes (Wakil raccroche lui-même à 10). */
const MAX_CALL_MS = 15 * 60_000;
/** Coupure du réseau : on raccroche si elle dure plus de 10 s. */
const DISCONNECT_GRACE_MS = 10_000;

/**
 * Un appel WhatsApp : la connexion WebRTC avec WhatsApp d'un côté, le WebSocket avec Wakil de l'autre.
 * Le son du client part vers Wakil en PCM 16 kHz. Wakil envoie le texte de ses phrases, que la voix du PC dit dans l'appel
 * (ou, à l'ancienne, des MP3 décodés puis joués).
 */
export class PhoneCall {
  /**
   * @param {{ id: string, config: { workerWs: string, secret: string, iceServers: { urls: string }[] },
   *   room: { tenant: string, pnid: string, customer: string, direction: "in" | "out" } | null,
   *   log: (message: string, err?: unknown) => void,
   *   voice: { synthesize: (text: string) => Promise<{ samples: Int16Array, sampleRate: number }> },
   *   onEnded: (call: PhoneCall, reason: string, notify: boolean) => void }} options
   */
  constructor({ id, config, room, log, voice, onEnded }) {
    this.id = id;
    this.metaId = null;
    this.config = config;
    this.room = room;
    this.log = log;
    this.voice = voice;
    this.onEnded = onEnded;
    this.pc = new RTCPeerConnection({ iceServers: config.iceServers });
    this.source = new RTCAudioSource();
    this.track = this.source.createTrack();
    this.player = new Player((samples) =>
      this.source.onData({ samples, sampleRate: RTC_RATE, bitsPerSample: 16, channelCount: 1, numberOfFrames: samples.length }),
    );
    this.down = new Downsampler();
    this.sink = null;
    this.ws = null;
    this.backlog = [];
    this.loud = 0;
    this.muted = false;
    /** Nombre de coupures de parole : une phrase arrivée avant la dernière coupure n'est plus dite. */
    this.cuts = 0;
    this.started = false;
    this.ended = false;
    this.chain = Promise.resolve();
    this.disconnectTimer = null;
    this.maxTimer = setTimeout(() => this.end("max_duration"), MAX_CALL_MS);
    this.pc.ontrack = (event) => this.listen(event.track);
    this.pc.onconnectionstatechange = () => this.onConnectionState();
  }

  /** Identifiant de l'appel côté Wakil : celui de Meta dès qu'il est connu. */
  get callId() {
    return this.metaId ?? this.id;
  }

  /** Appel entrant : réponse à l'offre de WhatsApp. */
  async answer(offerSdp) {
    await this.pc.setRemoteDescription({ type: "offer", sdp: offerSdp });
    this.pc.addTrack(this.track);
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await this.gathered();
    return this.pc.localDescription.sdp;
  }

  /** Appel sortant : offre envoyée à Meta. */
  async offer() {
    this.pc.addTrack(this.track);
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await this.gathered();
    return this.pc.localDescription.sdp;
  }

  /** Appel sortant : réponse du client, quand il décroche. */
  async remote(answerSdp) {
    await this.pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
  }

  /** Attend la fin de la collecte des candidats ICE : la description envoyée à Meta doit être complète. */
  gathered(timeoutMs = 3000) {
    if (this.pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.pc.onicegatheringstatechange = () => {
        if (this.pc.iceGatheringState === "complete") {
          clearTimeout(timer);
          resolve();
        }
      };
    });
  }

  /** Relie le son à Wakil (appel entrant décroché, ou client qui décroche un appel sortant). */
  start() {
    if (this.started || this.ended || !this.room) return;
    this.started = true;
    const params = new URLSearchParams({ call: this.callId, tenant: this.room.tenant, pnid: this.room.pnid, customer: this.room.customer, direction: this.room.direction });
    const ws = new WebSocket(`${this.config.workerWs}/voice/ws?${params}`, { headers: { authorization: `Bearer ${this.config.secret}` } });
    this.ws = ws;
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      try {
        this.onWakil(JSON.parse(String(data)));
      } catch {}
    });
    ws.on("close", () => {
      if (!this.ended) this.endAfterDrain("wakil_closed");
    });
    ws.on("error", (err) => this.log(`Appel ${this.callId} : liaison avec Wakil en erreur`, err));
    this.player.start();
  }

  listen(track) {
    this.sink?.stop();
    this.sink = new RTCAudioSink(track);
    this.sink.ondata = (data) => this.onCallerAudio(data);
  }

  onCallerAudio({ samples, sampleRate, channelCount }) {
    if (!this.started || this.ended) return;
    const mono = toMono(samples, channelCount);
    for (const chunk of this.down.push(mono, sampleRate)) {
      if (this.player.playing) {
        this.backlog.push(chunk);
        if (this.backlog.length > BACKLOG) this.backlog.shift();
      } else {
        this.backlog = []; // ce qu'on a entendu pendant que Wakil parlait : son écho, pas le client
        this.sendAudio(chunk);
      }
    }
    if (this.player.playing) {
      const seconds = mono.length / sampleRate;
      this.loud = level(mono) > BARGE_LEVEL ? this.loud + seconds : Math.max(0, this.loud - seconds);
      if (this.loud > BARGE_SECONDS) this.interrupt();
    }
  }

  sendAudio(chunk) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  }

  /** Le client coupe la parole : Wakil se tait et écoute (son début de phrase est renvoyé). */
  interrupt() {
    this.player.clear();
    this.loud = 0;
    this.muted = true; // les phrases encore en route sont ignorées jusqu'au prochain état envoyé par Wakil…
    this.cuts++; // …et celles qui attendent leur tour ne seront pas dites
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "interrupt" }));
      for (const chunk of this.backlog) this.sendAudio(chunk);
    }
    this.backlog = [];
  }

  onWakil(message) {
    if (message.type === "state") this.muted = false;
    else if (message.type === "say" && typeof message.text === "string") this.play(() => this.speak(message.text), "voix du PC indisponible");
    else if (message.type === "audio" && typeof message.data === "string") this.play(() => decodeMp3(Buffer.from(message.data, "base64")), "son illisible");
    else if (message.type === "end") this.endAfterDrain(message.reason || "fin");
  }

  /** La voix du PC dit une phrase, au débit de l'appel. */
  async speak(text) {
    const { samples, sampleRate } = await this.voice.synthesize(text);
    return resample(samples, sampleRate, RTC_RATE);
  }

  /**
   * Joue un son de Wakil à la suite des précédents. Rien n'est joué si le client a coupé la parole depuis son arrivée,
   * ni avant ni après sa fabrication : même si le tour suivant a déjà commencé quand la voix du PC le rend (moteur lent ou bloqué).
   */
  play(make, failure) {
    if (this.muted || this.ended) return;
    const cuts = this.cuts;
    const wanted = () => !this.ended && this.cuts === cuts;
    this.chain = this.chain
      .then(async () => {
        if (!wanted()) return;
        const pcm = await make();
        if (wanted()) this.player.enqueue(pcm);
      })
      .catch((err) => this.log(`Appel ${this.callId} : ${failure}`, err));
  }

  /** Laisse finir la dernière phrase de Wakil, puis raccroche. */
  async endAfterDrain(reason) {
    if (this.ended) return;
    await this.chain;
    await this.player.drain();
    this.end(reason);
  }

  onConnectionState() {
    const state = this.pc.connectionState;
    if (state === "connected") {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
      // Appel sortant : le client a décroché, Wakil peut parler.
      if (this.room?.direction === "out") this.start();
    } else if (state === "disconnected" && !this.disconnectTimer) {
      this.disconnectTimer = setTimeout(() => this.end("network_lost"), DISCONNECT_GRACE_MS);
    } else if (state === "failed" || state === "closed") {
      this.end(`webrtc_${state}`);
    }
  }

  /** Raccrocher. `notify` : prévenir Wakil (qui prévient Meta) ; faux quand c'est Meta qui a raccroché. */
  end(reason, notify = true) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.maxTimer);
    clearTimeout(this.disconnectTimer);
    this.player.stop();
    try {
      this.sink?.stop();
    } catch {}
    try {
      this.ws?.close(1000, "Appel terminé");
    } catch {}
    try {
      this.pc.close();
    } catch {}
    this.onEnded(this, reason, notify);
  }

  hangup() {
    this.end("hangup", false);
  }
}
