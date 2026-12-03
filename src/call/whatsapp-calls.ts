import { WhatsAppError } from "../whatsapp";

type FetchLike = typeof fetch;

export type CallDirection = "USER_INITIATED" | "BUSINESS_INITIATED";

/** Un événement d'appel WhatsApp reçu sur le webhook (champ « calls »). */
export interface CallEvent {
  event: "connect" | "terminate";
  callId: string;
  phoneNumberId: string;
  direction: CallDirection;
  /** Numéro WhatsApp du client : l'appelant, ou l'appelé quand c'est l'entreprise qui appelle. */
  customer: string;
  customerName?: string;
  sdp?: string;
  sdpType?: "offer" | "answer";
  /** Fin d'appel : COMPLETED ou FAILED. */
  status?: string;
  /** Durée en secondes, quand l'appel a été décroché. */
  duration?: number;
  /** Texte libre renvoyé tel quel par Meta (sert à retrouver un appel sortant). */
  opaque?: string;
}

/** Statut d'un appel sortant : RINGING, ACCEPTED ou REJECTED. */
export interface CallStatusUpdate {
  callId: string;
  phoneNumberId: string;
  status: string;
  customer?: string;
  opaque?: string;
}

/** Réponse du client à une demande d'autorisation d'appel. */
export interface PermissionReply {
  phoneNumberId: string;
  customer: string;
  accepted: boolean;
  permanent: boolean;
  /** Fin de l'autorisation temporaire, en secondes Unix. */
  expiresAt?: number;
  /** « automatic » quand l'autorisation vient d'un appel du client. */
  source?: string;
}

/** Extrait les événements d'appel d'une notification webhook. */
export function parseCallWebhook(payload: unknown): { events: CallEvent[]; statuses: CallStatusUpdate[] } {
  const events: CallEvent[] = [];
  const statuses: CallStatusUpdate[] = [];
  for (const entry of ((payload as { entry?: unknown[] })?.entry ?? []) as { changes?: unknown[] }[]) {
    for (const change of (entry.changes ?? []) as { field?: string; value?: any }[]) {
      if (change.field !== "calls" || !change.value) continue;
      const value = change.value;
      const phoneNumberId: string | undefined = value.metadata?.phone_number_id;
      if (!phoneNumberId) continue;
      const names = new Map<string, string>();
      for (const c of value.contacts ?? []) if (c?.wa_id && c?.profile?.name) names.set(c.wa_id, c.profile.name);

      for (const call of value.calls ?? []) {
        if (!call?.id || (call.event !== "connect" && call.event !== "terminate")) continue;
        const direction: CallDirection = call.direction === "BUSINESS_INITIATED" ? "BUSINESS_INITIATED" : "USER_INITIATED";
        const customer = String((direction === "BUSINESS_INITIATED" ? call.to : call.from) ?? "");
        const session = call.session ?? call.connection?.webrtc ?? null;
        const event: CallEvent = { event: call.event, callId: String(call.id), phoneNumberId, direction, customer };
        if (names.has(customer)) event.customerName = names.get(customer);
        if (typeof session?.sdp === "string") {
          event.sdp = session.sdp;
          event.sdpType = session.sdp_type === "answer" ? "answer" : direction === "BUSINESS_INITIATED" ? "answer" : "offer";
        }
        if (typeof call.status === "string") event.status = call.status;
        if (call.duration !== undefined && Number.isFinite(Number(call.duration))) event.duration = Number(call.duration);
        if (typeof call.biz_opaque_callback_data === "string") event.opaque = call.biz_opaque_callback_data;
        events.push(event);
      }
      for (const s of value.statuses ?? []) {
        if (!s?.id || s.type !== "call" || typeof s.status !== "string") continue;
        const update: CallStatusUpdate = { callId: String(s.id), phoneNumberId, status: s.status };
        if (s.recipient_id) update.customer = String(s.recipient_id);
        if (typeof s.biz_opaque_callback_data === "string") update.opaque = s.biz_opaque_callback_data;
        statuses.push(update);
      }
    }
  }
  return { events, statuses };
}

/** Extrait les réponses aux demandes d'autorisation d'appel (champ « messages »). */
export function parsePermissionReplies(payload: unknown): PermissionReply[] {
  const out: PermissionReply[] = [];
  for (const entry of ((payload as { entry?: unknown[] })?.entry ?? []) as { changes?: unknown[] }[]) {
    for (const change of (entry.changes ?? []) as { field?: string; value?: any }[]) {
      if (change.field !== "messages") continue;
      const phoneNumberId: string | undefined = change.value?.metadata?.phone_number_id;
      if (!phoneNumberId) continue;
      for (const m of change.value?.messages ?? []) {
        const reply = m?.type === "interactive" && m.interactive?.type === "call_permission_reply" ? m.interactive.call_permission_reply : null;
        if (!reply || !m.from) continue;
        const item: PermissionReply = {
          phoneNumberId,
          customer: String(m.from),
          accepted: reply.response === "accept",
          permanent: reply.is_permanent === true,
        };
        if (reply.expiration_timestamp !== undefined && Number.isFinite(Number(reply.expiration_timestamp))) item.expiresAt = Number(reply.expiration_timestamp);
        if (typeof reply.response_source === "string") item.source = reply.response_source;
        out.push(item);
      }
    }
  }
  return out;
}

export interface CallPermission {
  status: "no_permission" | "temporary" | "permanent" | string;
  canCall: boolean;
  canRequest: boolean;
}

/** Appels WhatsApp d'un numéro de l'entreprise, par l'API de Meta. */
export class WhatsAppCalls {
  private readonly base: string;

  constructor(
    private readonly token: string,
    readonly phoneNumberId: string,
    apiVersion = "v23.0",
    // Pas « = fetch » : rangé dans l'objet puis appelé en méthode, Cloudflare refuse (« Illegal invocation »).
    private readonly fetchFn: FetchLike = (input, init) => fetch(input, init),
  ) {
    this.base = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}`;
  }

  /** Recommandé avant accept : la connexion se prépare et le début de la phrase du client n'est pas coupé. */
  preAccept(callId: string, sdp: string) {
    return this.action(callId, "pre_accept", { session: { sdp_type: "answer", sdp } });
  }

  accept(callId: string, sdp: string, opaque?: string) {
    return this.action(callId, "accept", { session: { sdp_type: "answer", sdp }, ...(opaque ? { biz_opaque_callback_data: opaque } : {}) });
  }

  reject(callId: string) {
    return this.action(callId, "reject");
  }

  /** À appeler même quand le client a déjà raccroché : Meta s'en sert pour la facturation. */
  terminate(callId: string) {
    return this.action(callId, "terminate");
  }

  /** L'entreprise appelle le client. Rend l'identifiant de l'appel. */
  async connect(to: string, sdp: string, opaque?: string): Promise<string> {
    const body = await this.post("/calls", {
      messaging_product: "whatsapp",
      to,
      action: "connect",
      session: { sdp_type: "offer", sdp },
      ...(opaque ? { biz_opaque_callback_data: opaque } : {}),
    });
    const id = (body as { calls?: { id?: string }[] }).calls?.[0]?.id;
    if (!id) throw new WhatsAppError("Meta n'a pas donné d'identifiant d'appel", 502);
    return id;
  }

  /** Active les appels sur le numéro (icône d'appel visible dans WhatsApp). */
  enableCalling() {
    return this.post("/settings", { calling: { status: "ENABLED", call_icon_visibility: "DEFAULT" } });
  }

  async callingSettings(): Promise<unknown> {
    return this.get("/settings");
  }

  /** Le client a-t-il autorisé l'entreprise à l'appeler ? */
  async permission(customer: string): Promise<CallPermission> {
    const body = (await this.get(`/call_permissions?user_wa_id=${encodeURIComponent(customer)}`)) as {
      permission?: { status?: string };
      actions?: { action_name?: string; can_perform_action?: boolean }[];
    };
    const can = (name: string) => body.actions?.find((a) => a.action_name === name)?.can_perform_action === true;
    return { status: body.permission?.status ?? "no_permission", canCall: can("start_call"), canRequest: can("send_call_permission_request") };
  }

  /** Demande au client, dans la conversation, l'autorisation de l'appeler. */
  requestPermission(to: string, text: string) {
    return this.post("/messages", {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "interactive",
      interactive: { type: "call_permission_request", action: { name: "call_permission_request" }, body: { text } },
    });
  }

  private action(callId: string, action: string, extra: Record<string, unknown> = {}) {
    return this.post("/calls", { messaging_product: "whatsapp", call_id: callId, action, ...extra });
  }

  private post(path: string, body: unknown) {
    return this.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  private get(path: string) {
    return this.request(path, { method: "GET" });
  }

  private async request(path: string, init: RequestInit): Promise<unknown> {
    const res = await this.fetchFn(`${this.base}${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${this.token}` },
    });
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number } };
    if (!res.ok) throw new WhatsAppError(body.error?.message ?? `Erreur WhatsApp ${res.status}`, res.status, body.error?.code);
    return body;
  }
}
