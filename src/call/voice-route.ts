import { timingSafeEqual } from "../encoding";
import type { Env } from "../types";
import { voiceBridge } from "./bridge";

/** Identifiant d'appel de Meta (wacid.…) ou provisoire (out-…). */
const CALL_ID_RE = /^[A-Za-z0-9._=+\/-]{3,300}$/;
const PHONE_RE = /^\d{6,20}$/;

/** Le serveur vocal présente le secret partagé BRIDGE_SECRET. */
export function bridgeAuthorized(request: Request, env: Env): boolean {
  const secret = env.BRIDGE_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  return token.length > 0 && timingSafeEqual(token, secret);
}

const isUpgrade = (request: Request) => request.headers.get("upgrade")?.toLowerCase() === "websocket";
const upgradeRequired = () => new Response("WebSocket attendu", { status: 426, headers: { upgrade: "websocket" } });

/**
 * Version du dialogue que le serveur vocal annonce en se connectant (?protocole=2).
 * 2 : la voix est fabriquée par le PC (« say » pendant les appels, ordre « speak »). Un serveur vocal
 * plus ancien décrocherait des appels muets : il est refusé, et Wakil le compte comme déconnecté
 * (appels WhatsApp refusés proprement, bouton « Appeler » du site caché) jusqu'à sa mise à jour.
 */
export const BRIDGE_PROTOCOL = 2;

/** GET /voice/bridge?protocole=2 (WebSocket) : le serveur vocal se connecte et reçoit ses ordres. */
export async function handleBridgeSocket(request: Request, env: Env): Promise<Response> {
  if (!isUpgrade(request)) return upgradeRequired();
  if (!bridgeAuthorized(request, env)) return new Response("unauthorized", { status: 401 });
  if (!(Number(new URL(request.url).searchParams.get("protocole")) >= BRIDGE_PROTOCOL)) {
    return new Response("Serveur vocal trop ancien : mettez-le à jour (voir voix/README.md)", { status: 426 });
  }
  return voiceBridge(env).fetch(request);
}

/**
 * GET /voice/ws?call=…&tenant=…&pnid=…&customer=…&direction=in|out (WebSocket) : le son d'un appel
 * WhatsApp, envoyé par le serveur vocal. Même échange que le bouton « Appeler » du site
 * (PCM 16 bits 16 kHz vers Wakil ; vers le serveur vocal, des messages JSON, dont le texte des phrases que sa voix dit).
 */
export async function handleVoiceSocket(request: Request, env: Env, url: URL): Promise<Response> {
  if (!isUpgrade(request)) return upgradeRequired();
  if (!bridgeAuthorized(request, env)) return new Response("unauthorized", { status: 401 });
  const call = url.searchParams.get("call") ?? "";
  const tenant = url.searchParams.get("tenant") ?? "";
  const pnid = url.searchParams.get("pnid") ?? "";
  const customer = url.searchParams.get("customer") ?? "";
  const direction = url.searchParams.get("direction") === "out" ? "out" : "in";
  if (!CALL_ID_RE.test(call) || !tenant || !/^\d{5,25}$/.test(pnid) || !PHONE_RE.test(customer)) {
    return new Response("bad_request", { status: 400 });
  }
  const target = new URL("https://call.internal/");
  target.search = new URLSearchParams({ tenant, session: call, channel: "whatsapp", pnid, customer, direction }).toString();
  const room = env.CALLS.get(env.CALLS.idFromName(`voice:${call}`));
  return room.fetch(new Request(target.toString(), request));
}
