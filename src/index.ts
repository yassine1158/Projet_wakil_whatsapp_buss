import { handleApi } from "./api";
import { whatsappConversation } from "./names";
import { tenantByPhoneNumberId } from "./registry";
import type { Env, IncomingMessage, Tenant } from "./types";
import { handleLead } from "./leads";
import { handleChat } from "./web";
import { handleVoice } from "./voice";
import { handleCall } from "./call/route";
import { callFlowDeps, onCallEvent, onCallStatus, onPermissionReply } from "./call/flow";
import { handleBridgeSocket, handleVoiceSocket } from "./call/voice-route";
import { parseCallWebhook, parsePermissionReplies } from "./call/whatsapp-calls";
import { parseEchoes, parseWebhook, verifySignature, WhatsAppClient } from "./whatsapp";

export { ConversationDO } from "./conversation-do";
export { InboxDO } from "./inbox-do";
export { CallDO } from "./call/call-do";
export { VoiceBridgeDO } from "./call/bridge-do";
export { StudioDO } from "./studio/studio-do";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/webhook" && request.method === "GET") {
      // Vérification de l'URL par Meta lors de la configuration du webhook.
      const ok =
        url.searchParams.get("hub.mode") === "subscribe" &&
        url.searchParams.get("hub.verify_token") === env.WHATSAPP_VERIFY_TOKEN;
      return ok ? new Response(url.searchParams.get("hub.challenge") ?? "") : new Response("Forbidden", { status: 403 });
    }

    if (url.pathname === "/webhook" && request.method === "POST") {
      const raw = await request.text();
      if (!(await verifySignature(raw, request.headers.get("x-hub-signature-256"), env.WHATSAPP_APP_SECRET))) {
        return new Response("Invalid signature", { status: 401 });
      }
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        return new Response("Bad JSON", { status: 400 });
      }
      for (const { phoneNumberId, message } of parseWebhook(payload)) {
        const tenant = await tenantByPhoneNumberId(env, phoneNumberId);
        if (!tenant) {
          console.warn(`Numéro relié à aucune entreprise : ${phoneNumberId}`);
          continue;
        }
        if (message.from === tenant.ownerPhone && (await handleOwnerCommand(env, phoneNumberId, tenant, message))) {
          continue;
        }
        await conversation(env, phoneNumberId, message.from).enqueue(tenant.id, phoneNumberId, message);
      }
      // Numéro en coexistence : le patron a répondu depuis son application WhatsApp Business.
      for (const echo of parseEchoes(payload)) {
        const tenant = await tenantByPhoneNumberId(env, echo.phoneNumberId);
        if (!tenant || !echo.to) continue;
        await conversation(env, echo.phoneNumberId, echo.to).ownerEcho(tenant.id, echo.phoneNumberId, echo.to, { id: echo.id, text: echo.text, at: echo.timestamp });
      }
      // Appels WhatsApp : décrocher prend un peu de temps, le 200 part d'abord.
      const calls = parseCallWebhook(payload);
      const permissions = parsePermissionReplies(payload);
      if (calls.events.length || calls.statuses.length || permissions.length) {
        const deps = callFlowDeps(env);
        const run = (label: string, work: Promise<unknown>) => {
          const done = work.catch((err) => console.error(label, err));
          if (ctx) ctx.waitUntil(done);
        };
        for (const event of calls.events) run(`Appel ${event.callId} (${event.event})`, onCallEvent(deps, event));
        for (const update of calls.statuses) run(`Appel ${update.callId} (${update.status})`, onCallStatus(deps, update));
        for (const reply of permissions) run("Autorisation d'appel", onPermissionReply(deps, reply));
      }
      // Répondre vite : Meta renvoie la notification si le 200 tarde.
      return new Response("OK");
    }

    if (url.pathname === "/chat" || url.pathname === "/chat/config") {
      return handleChat(request, env, url);
    }

    if (url.pathname === "/voice") {
      return handleVoice(request, env, url);
    }

    if (url.pathname === "/call") {
      return handleCall(request, env, url);
    }

    // Serveur vocal des appels WhatsApp : ses ordres, puis le son de chaque appel.
    if (url.pathname === "/voice/bridge") {
      return handleBridgeSocket(request, env);
    }

    if (url.pathname === "/voice/ws") {
      return handleVoiceSocket(request, env, url);
    }

    if (url.pathname.startsWith("/api/")) {
      return handleApi(request, env, url);
    }

    if (url.pathname === "/leads") {
      return handleLead(request, env, url);
    }

    // La page d'accueil (public/index.html) est servie avant d'arriver ici.
    if (url.pathname === "/" || url.pathname === "/health") {
      return new Response("Wakil est en ligne.");
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

function conversation(env: Env, phoneNumberId: string, customerPhone: string) {
  return env.CONVERSATIONS.get(env.CONVERSATIONS.idFromName(whatsappConversation(phoneNumberId, customerPhone)));
}

/**
 * Commandes du patron, envoyées depuis son WhatsApp au numéro de l'assistant :
 *   #pause 2250700000000   → l'assistant ne répond plus à ce client (12 h par défaut)
 *   #reprendre 2250700000000 → l'assistant reprend la conversation
 * Tout autre message du patron est traité comme celui d'un client (pratique pour tester).
 */
async function handleOwnerCommand(
  env: Env,
  phoneNumberId: string,
  tenant: Tenant,
  message: IncomingMessage,
): Promise<boolean> {
  const match = message.kind === "text" ? /^#(pause|reprendre)\s+\+?(\d{8,15})\s*$/i.exec(message.text ?? "") : null;
  if (!match) return false;
  const [, command, customerPhone] = match;
  const target = conversation(env, phoneNumberId, customerPhone);
  const hours = tenant.handoffHours ?? 12;
  if (command.toLowerCase() === "pause") await target.pause(hours);
  else await target.resume();
  const reply =
    command.toLowerCase() === "pause"
      ? `⏸️ L'assistant ne répond plus à +${customerPhone} pendant ${hours} h.`
      : `▶️ L'assistant reprend la conversation avec +${customerPhone}.`;
  await new WhatsAppClient(env.WHATSAPP_TOKEN, phoneNumberId, env.GRAPH_API_VERSION)
    .sendText(message.from, reply)
    .catch((e) => console.error("Réponse au patron échouée", e));
  return true;
}
