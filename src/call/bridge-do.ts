import { DurableObject } from "cloudflare:workers";
import { tenantById, whatsappTokenFor } from "../registry";
import type { AudioFormat } from "../speech";
import type { Env } from "../types";
import { WhatsAppCalls } from "./whatsapp-calls";

/** Ce qu'il faut pour relier un appel à la bonne conversation. */
export interface CallRoom {
  tenant: string;
  pnid: string;
  customer: string;
  direction: "in" | "out";
}

/** Ordres envoyés au serveur vocal. Chaque ordre reçoit une réponse { id, type: "result" }. */
export type BridgeCommand =
  /** Appel entrant : répondre à l'offre de WhatsApp (le son ne passe qu'après « start »). */
  | { type: "answer"; callId: string; sdp: string }
  /** Appel entrant décroché chez Meta : relier le son à Wakil. */
  | { type: "start"; callId: string; room: CallRoom }
  /** Appel sortant : préparer une offre sous un identifiant provisoire. Le son part dès que le client décroche. */
  | { type: "offer"; callId: string; room: CallRoom }
  /** Appel sortant : l'identifiant provisoire devient celui donné par Meta. */
  | { type: "bind"; callId: string; as: string }
  /** Appel sortant : la réponse SDP du client (retrouvé par l'identifiant Meta ou provisoire). */
  | { type: "remote"; callId: string; sdp: string; local?: string }
  /** `reason` : pourquoi Wakil raccroche, affiché par le serveur vocal (un refus de Meta, par exemple). */
  | { type: "hangup"; callId: string; reason?: string }
  /** La voix de Wakil, fabriquée par le PC : MP3 pour le site, OGG pour une note vocale WhatsApp. Réponse { audio } en base64. */
  | { type: "speak"; text: string; format: AudioFormat }
  /** Une phrase d'appel (WAV en base64) pour l'oreille tunisienne du PC, qui entend la darija. Réponse { text }. */
  | { type: "transcribe"; audio: string };

/** Un appel en cours, gardé pour pouvoir raccrocher chez Meta quand le serveur vocal le termine. */
export interface ActiveCall extends CallRoom {
  /** Identifiant de l'appel chez Meta (pour un appel sortant, connu après « connect »). */
  callId: string;
  startedAt: number;
}

const COMMAND_TIMEOUT_MS = 10_000;

/**
 * Le lien avec le serveur vocal (le petit serveur qui décroche les appels WhatsApp) :
 * il ouvre un WebSocket ici au démarrage et le garde ouvert. Le Worker lui passe ses ordres
 * par ce Durable Object, et le serveur vocal y signale la fin des appels.
 */
export class VoiceBridgeDO extends DurableObject<Env> {
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  /** Connexion du serveur vocal (le Worker a déjà vérifié son secret). */
  async fetch(): Promise<Response> {
    for (const old of this.ctx.getWebSockets("bridge")) {
      try {
        old.close(4000, "Nouveau serveur vocal");
      } catch {}
    }
    const { 0: client, 1: server } = new WebSocketPair();
    // Les « ping » du serveur vocal reçoivent leur « pong » sans réveiller le Durable Object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(JSON.stringify({ type: "ping" }), JSON.stringify({ type: "pong" })));
    this.ctx.acceptWebSocket(server, ["bridge"]);
    return new Response(null, { status: 101, webSocket: client });
  }

  async connected(): Promise<boolean> {
    return this.ctx.getWebSockets("bridge").length > 0;
  }

  /** Envoie un ordre et attend la réponse du serveur vocal. */
  async command(command: BridgeCommand, timeoutMs = COMMAND_TIMEOUT_MS): Promise<{ sdp?: string; audio?: string; text?: string }> {
    const socket = this.ctx.getWebSockets("bridge")[0];
    if (!socket) throw new Error("Serveur vocal déconnecté");
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Serveur vocal sans réponse (${command.type})`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        socket.send(JSON.stringify({ ...command, id }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async remember(call: ActiveCall): Promise<void> {
    await this.ctx.storage.put(`call:${call.callId}`, call);
  }

  async lookup(callId: string): Promise<ActiveCall | undefined> {
    return this.ctx.storage.get<ActiveCall>(`call:${callId}`);
  }

  async forget(callId: string): Promise<void> {
    await this.ctx.storage.delete(`call:${callId}`);
  }

  /** Appel sortant voulu par l'équipe, en attente de l'autorisation du client. */
  async wantCall(pnid: string, customer: string, tenant: string, at: number): Promise<void> {
    await this.ctx.storage.put(`want:${pnid}:${customer}`, { tenant, at });
  }

  async takeWantedCall(pnid: string, customer: string): Promise<{ tenant: string; at: number } | undefined> {
    const key = `want:${pnid}:${customer}`;
    const wanted = await this.ctx.storage.get<{ tenant: string; at: number }>(key);
    if (wanted) await this.ctx.storage.delete(key);
    return wanted;
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    let data: { type?: string; id?: string; ok?: boolean; result?: unknown; error?: string; event?: string; callId?: string; reason?: string };
    try {
      data = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
    } catch {
      return;
    }
    if (data.type === "ping") {
      socket.send(JSON.stringify({ type: "pong" }));
      return;
    }
    if (data.type === "result" && data.id) {
      const waiting = this.pending.get(data.id);
      if (!waiting) return;
      clearTimeout(waiting.timer);
      this.pending.delete(data.id);
      if (data.ok) waiting.resolve(data.result ?? {});
      else waiting.reject(new Error(data.error || "Erreur du serveur vocal"));
      return;
    }
    if (data.type === "event" && data.event === "ended" && data.callId) {
      await this.endedByBridge(data.callId, data.reason ?? "");
    }
  }

  async webSocketClose(): Promise<void> {
    for (const [id, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error("Serveur vocal déconnecté"));
      this.pending.delete(id);
    }
  }

  /** Le serveur vocal a raccroché (fin de l'échange, silence, coupure) : on prévient Meta. */
  private async endedByBridge(callId: string, reason: string): Promise<void> {
    const call = await this.lookup(callId);
    if (!call) return;
    await this.forget(callId);
    const tenant = await tenantById(this.env, call.tenant);
    if (!tenant) return;
    const calls = new WhatsAppCalls(await whatsappTokenFor(this.env, tenant), call.pnid, this.env.GRAPH_API_VERSION);
    await calls.terminate(callId).catch((err) => console.error(`Appel ${callId} : fin chez Meta échouée (${reason})`, err));
  }
}
