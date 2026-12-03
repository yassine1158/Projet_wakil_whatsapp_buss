import { tenantById, tenantByPhoneNumberId, whatsappTokenFor } from "../registry";
import type { Env, Tenant } from "../types";
import { WhatsAppError } from "../whatsapp";
import type { CallRoom, VoiceBridgeDO } from "./bridge-do";
import { WhatsAppCalls, type CallEvent, type CallStatusUpdate, type PermissionReply } from "./whatsapp-calls";

/** Un appel voulu par l'équipe est passé tout seul si le client l'accepte dans ce délai. */
export const WANTED_CALL_TTL_MS = 30 * 60_000;

export type OutboundResult =
  | { status: "calling"; callId: string }
  | { status: "permission_requested" }
  | { status: "no_permission" }
  | { status: "bridge_offline" }
  | { status: "no_whatsapp" };

/** Ce dont le déroulé d'un appel a besoin : de quoi parler à Meta et au serveur vocal. Remplaçable dans les tests. */
export interface CallFlowDeps {
  tenantByPhoneNumberId: (pnid: string) => Promise<Tenant | undefined>;
  tenantById: (id: string) => Promise<Tenant | undefined>;
  calls: (tenant: Tenant, pnid: string) => Promise<Pick<WhatsAppCalls, "preAccept" | "accept" | "reject" | "terminate" | "connect" | "permission" | "requestPermission">>;
  bridge: Pick<VoiceBridgeDO, "connected" | "command" | "remember" | "lookup" | "forget" | "wantCall" | "takeWantedCall">;
  now: () => number;
  log: (message: string, err?: unknown) => void;
}

export function callFlowDeps(env: Env): CallFlowDeps {
  return {
    tenantByPhoneNumberId: (pnid) => tenantByPhoneNumberId(env, pnid),
    tenantById: (id) => tenantById(env, id),
    calls: async (tenant, pnid) => new WhatsAppCalls(await whatsappTokenFor(env, tenant), pnid, env.GRAPH_API_VERSION),
    bridge: env.VOICE_BRIDGE.get(env.VOICE_BRIDGE.idFromName("bridge")),
    now: Date.now,
    log: (message, err) => console.error(message, err ?? ""),
  };
}

/** Raison lisible d'un échec : le message de Meta, avec le statut HTTP et le code d'erreur. */
export function describeError(err: unknown): string {
  if (err instanceof WhatsAppError) return `${err.message} (HTTP ${err.status}${err.code !== undefined ? `, code ${err.code}` : ""})`;
  return err instanceof Error ? err.message : String(err);
}

/** Un événement d'appel arrive de Meta. */
export async function onCallEvent(deps: CallFlowDeps, event: CallEvent): Promise<void> {
  const tenant = await deps.tenantByPhoneNumberId(event.phoneNumberId);
  if (!tenant) return;
  const calls = await deps.calls(tenant, event.phoneNumberId);

  if (event.event === "terminate") {
    const reason = `fin de l'appel chez WhatsApp${event.status ? ` (${event.status})` : ""}`;
    await deps.bridge.command({ type: "hangup", callId: event.callId, reason }).catch(() => {});
    await deps.bridge.forget(event.callId);
    return;
  }

  // Appel sortant : le client a décroché, Meta envoie sa réponse SDP.
  if (event.direction === "BUSINESS_INITIATED") {
    if (event.sdp && event.sdpType === "answer") {
      await deps.bridge.command({ type: "remote", callId: event.callId, sdp: event.sdp, ...(event.opaque ? { local: event.opaque } : {}) });
    }
    return;
  }

  // Appel entrant : on décroche par le serveur vocal, puis Wakil parle.
  if (!event.sdp || !event.customer) return;
  if (!(await deps.bridge.connected())) {
    deps.log(`Appel ${event.callId} refusé : serveur vocal déconnecté`);
    await calls.reject(event.callId).catch((err) => deps.log(`Appel ${event.callId} : refus chez Meta échoué : ${describeError(err)}`));
    return;
  }
  const room: CallRoom = { tenant: tenant.id, pnid: event.phoneNumberId, customer: event.customer, direction: "in" };
  let stage: "bridge" | "meta" = "bridge";
  let preAcceptError: string | undefined;
  try {
    const { sdp } = await deps.bridge.command({ type: "answer", callId: event.callId, sdp: event.sdp });
    if (!sdp) throw new Error("Réponse SDP vide");
    stage = "meta";
    // pre_accept ne fait que préparer la connexion : s'il est refusé, on décroche quand même.
    try {
      await calls.preAccept(event.callId, sdp);
    } catch (err) {
      preAcceptError = describeError(err);
      deps.log(`Appel ${event.callId} : pre_accept refusé par Meta, on décroche quand même : ${preAcceptError}`);
    }
    await calls.accept(event.callId, sdp);
  } catch (err) {
    // La raison part aussi au serveur vocal, qui l'affiche : on voit sur le PC pourquoi Wakil n'a pas décroché.
    const reason =
      stage === "bridge"
        ? `le serveur vocal n'a pas pu répondre : ${describeError(err)}`
        : `Meta a refusé de décrocher : ${describeError(err)}${preAcceptError ? ` (pre_accept : ${preAcceptError})` : ""}`;
    deps.log(`Appel ${event.callId} : ${reason}`);
    await deps.bridge.command({ type: "hangup", callId: event.callId, reason }).catch(() => {});
    await calls.reject(event.callId).catch((e) => deps.log(`Appel ${event.callId} : refus chez Meta échoué : ${describeError(e)}`));
    return;
  }
  await deps.bridge.remember({ ...room, callId: event.callId, startedAt: deps.now() });
  await deps.bridge.command({ type: "start", callId: event.callId, room });
}

/** Statut d'un appel sortant (sonne, accepté, refusé). Un refus raccroche côté serveur vocal. */
export async function onCallStatus(deps: CallFlowDeps, update: CallStatusUpdate): Promise<void> {
  if (update.status !== "REJECTED") return;
  await deps.bridge.command({ type: "hangup", callId: update.callId, reason: "le client a refusé l'appel" }).catch(() => {});
  await deps.bridge.forget(update.callId);
}

/** Le client répond à une demande d'autorisation : si l'équipe voulait l'appeler, l'appel part. */
export async function onPermissionReply(deps: CallFlowDeps, reply: PermissionReply): Promise<OutboundResult | null> {
  const wanted = await deps.bridge.takeWantedCall(reply.phoneNumberId, reply.customer);
  if (!wanted || !reply.accepted || deps.now() - wanted.at > WANTED_CALL_TTL_MS) return null;
  const tenant = await deps.tenantById(wanted.tenant);
  if (!tenant) return null;
  return startOutboundCall(deps, tenant, reply.customer);
}

/**
 * L'équipe veut appeler un client sur WhatsApp. Sans autorisation, on la lui demande d'abord
 * (WhatsApp l'exige) ; l'appel part tout seul quand il accepte.
 */
export async function startOutboundCall(deps: CallFlowDeps, tenant: Tenant, customer: string, permissionText?: string): Promise<OutboundResult> {
  const pnid = tenant.whatsapp?.phoneNumberId;
  if (!pnid) return { status: "no_whatsapp" };
  if (!(await deps.bridge.connected())) return { status: "bridge_offline" };
  const calls = await deps.calls(tenant, pnid);

  const permission = await calls.permission(customer);
  if (!permission.canCall) {
    if (!permission.canRequest) return { status: "no_permission" };
    await calls.requestPermission(customer, permissionText ?? `${tenant.businessName} aimerait vous appeler sur WhatsApp au sujet de votre demande.`);
    await deps.bridge.wantCall(pnid, customer, tenant.id, deps.now());
    return { status: "permission_requested" };
  }

  // Le serveur vocal prépare l'offre sous un identifiant provisoire, puis Meta donne le vrai.
  const local = `out-${crypto.randomUUID()}`;
  const room: CallRoom = { tenant: tenant.id, pnid, customer, direction: "out" };
  const { sdp } = await deps.bridge.command({ type: "offer", callId: local, room });
  if (!sdp) throw new Error("Offre SDP vide");
  let callId: string;
  try {
    callId = await calls.connect(customer, sdp, local);
  } catch (err) {
    await deps.bridge.command({ type: "hangup", callId: local }).catch(() => {});
    throw err;
  }
  await deps.bridge.remember({ ...room, callId, startedAt: deps.now() });
  await deps.bridge.command({ type: "bind", callId: local, as: callId });
  return { status: "calling", callId };
}
