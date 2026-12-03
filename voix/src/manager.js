import { PhoneCall } from "./call.js";

/** Les appels en cours, et les ordres du Worker (voir src/call/bridge-do.ts côté Wakil). */
export class CallManager {
  /**
   * @param {{ workerWs: string, secret: string, iceServers: { urls: string }[] }} config
   * @param {(message: string, err?: unknown) => void} log
   * @param {(event: object) => void} sendEvent
   */
  constructor(config, log, sendEvent) {
    this.config = config;
    this.log = log;
    this.sendEvent = sendEvent;
    this.calls = new Map();
    /** Identifiant Meta → identifiant provisoire (appels sortants). */
    this.aliases = new Map();
  }

  get size() {
    return this.calls.size;
  }

  find(id, local) {
    return this.calls.get(id) ?? this.calls.get(this.aliases.get(id)) ?? (local ? this.calls.get(local) : undefined);
  }

  /** Exécute un ordre et rend sa réponse. */
  async handle(command) {
    switch (command.type) {
      case "answer": {
        const call = this.create(command.callId, null);
        return { sdp: await call.answer(command.sdp) };
      }
      case "start": {
        const call = this.find(command.callId);
        if (!call) throw new Error(`Appel inconnu : ${command.callId}`);
        call.room = command.room;
        call.start();
        return {};
      }
      case "offer": {
        const call = this.create(command.callId, command.room);
        return { sdp: await call.offer() };
      }
      case "bind": {
        const call = this.calls.get(command.callId);
        if (!call) throw new Error(`Appel inconnu : ${command.callId}`);
        call.metaId = command.as;
        this.aliases.set(command.as, call.id);
        return {};
      }
      case "remote": {
        const call = this.find(command.callId, command.local);
        if (!call) throw new Error(`Appel inconnu : ${command.callId}`);
        if (!call.metaId && command.callId !== call.id) {
          call.metaId = command.callId;
          this.aliases.set(command.callId, call.id);
        }
        await call.remote(command.sdp);
        return {};
      }
      case "hangup": {
        if (command.reason) this.log(`Appel ${command.callId} : ${command.reason}`);
        this.find(command.callId)?.hangup();
        return {};
      }
      default:
        throw new Error(`Ordre inconnu : ${command.type}`);
    }
  }

  create(id, room) {
    this.calls.get(id)?.hangup();
    const call = new PhoneCall({ id, config: this.config, room, log: this.log, onEnded: (c, reason, notify) => this.ended(c, reason, notify) });
    this.calls.set(id, call);
    this.log(`Appel ${id} : ${room?.direction === "out" ? "sortant" : "entrant"}`);
    return call;
  }

  ended(call, reason, notify) {
    this.calls.delete(call.id);
    for (const [alias, local] of this.aliases) if (local === call.id) this.aliases.delete(alias);
    this.log(`Appel ${call.callId} : fin (${reason})`);
    if (notify) this.sendEvent({ type: "event", event: "ended", callId: call.callId, reason });
  }

  hangupAll() {
    for (const call of [...this.calls.values()]) call.end("shutdown");
  }
}
