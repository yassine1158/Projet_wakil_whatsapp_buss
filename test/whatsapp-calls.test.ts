import { describe, expect, it, vi } from "vitest";
import { parseCallWebhook, parsePermissionReplies, WhatsAppCalls } from "../src/call/whatsapp-calls";
import { parseWebhook, WhatsAppError } from "../src/whatsapp";

const OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n";

const envelope = (field: string, value: Record<string, unknown>) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "WABA", changes: [{ field, value: { messaging_product: "whatsapp", metadata: { phone_number_id: "PNID", display_phone_number: "15551884409" }, ...value } }] }],
});

describe("webhook des appels", () => {
  it("lit un appel entrant avec l'offre du client", () => {
    const { events, statuses } = parseCallWebhook(
      envelope("calls", {
        contacts: [{ profile: { name: "Awa" }, wa_id: "21650123456" }],
        calls: [{ id: "wacid.ABC=", to: "15551884409", from: "21650123456", event: "connect", timestamp: "1764000000", direction: "USER_INITIATED", session: { sdp_type: "offer", sdp: OFFER } }],
      }),
    );
    expect(statuses).toEqual([]);
    expect(events).toEqual([
      { event: "connect", callId: "wacid.ABC=", phoneNumberId: "PNID", direction: "USER_INITIATED", customer: "21650123456", customerName: "Awa", sdp: OFFER, sdpType: "offer" },
    ]);
  });

  it("lit la fin d'un appel avec sa durée", () => {
    const { events } = parseCallWebhook(
      envelope("calls", { calls: [{ id: "wacid.X", from: "21650123456", to: "15551884409", event: "terminate", direction: "USER_INITIATED", status: "COMPLETED", duration: 42 }] }),
    );
    expect(events[0]).toMatchObject({ event: "terminate", callId: "wacid.X", status: "COMPLETED", duration: 42, customer: "21650123456" });
  });

  it("lit la réponse du client à un appel sortant, et son statut", () => {
    const { events, statuses } = parseCallWebhook(
      envelope("calls", {
        calls: [{ id: "wacid.OUT", from: "15551884409", to: "21650123456", event: "connect", direction: "BUSINESS_INITIATED", connection: { webrtc: { sdp: OFFER } }, biz_opaque_callback_data: "out-1" }],
        statuses: [{ id: "wacid.OUT", type: "call", status: "REJECTED", recipient_id: "21650123456", biz_opaque_callback_data: "out-1" }],
      }),
    );
    expect(events[0]).toMatchObject({ direction: "BUSINESS_INITIATED", customer: "21650123456", sdp: OFFER, sdpType: "answer", opaque: "out-1" });
    expect(statuses).toEqual([{ callId: "wacid.OUT", phoneNumberId: "PNID", status: "REJECTED", customer: "21650123456", opaque: "out-1" }]);
  });

  it("ignore les autres champs du webhook", () => {
    expect(parseCallWebhook(envelope("messages", { messages: [{ id: "m1", from: "1", type: "text", text: { body: "Salut" } }] }))).toEqual({ events: [], statuses: [] });
  });

  it("lit la réponse à une demande d'autorisation d'appel, sans la donner à la conversation", () => {
    const payload = envelope("messages", {
      messages: [
        { from: "21650123456", id: "m2", timestamp: "1", type: "interactive", interactive: { type: "call_permission_reply", call_permission_reply: { response: "accept", is_permanent: false, expiration_timestamp: "1764600000", response_source: "user_action" } } },
        { from: "21650999999", id: "m3", timestamp: "1", type: "interactive", interactive: { type: "call_permission_reply", call_permission_reply: { response: "reject" } } },
      ],
    });
    expect(parsePermissionReplies(payload)).toEqual([
      { phoneNumberId: "PNID", customer: "21650123456", accepted: true, permanent: false, expiresAt: 1764600000, source: "user_action" },
      { phoneNumberId: "PNID", customer: "21650999999", accepted: false, permanent: false },
    ]);
    expect(parseWebhook(payload)).toEqual([]);
  });
});

/** Faux Meta : garde chaque requête et renvoie la réponse prévue. */
function fakeGraph(responses: unknown[] = []) {
  const requests: { url: string; method: string; body: unknown; auth: string | null }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    requests.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init.headers).get("authorization") });
    const next = responses.length ? responses.shift() : { success: true };
    const status = (next as { status?: number })?.status ?? 200;
    return new Response(JSON.stringify(next), { status });
  }) as unknown as typeof fetch;
  return { requests, fetchFn };
}

describe("ordres d'appel envoyés à Meta", () => {
  it("décroche, accepte, refuse et raccroche avec les bons corps", async () => {
    const { requests, fetchFn } = fakeGraph();
    const calls = new WhatsAppCalls("TOKEN", "PNID", "v23.0", fetchFn);
    await calls.preAccept("wacid.1", "ANSWER");
    await calls.accept("wacid.1", "ANSWER", "note");
    await calls.reject("wacid.2");
    await calls.terminate("wacid.1");
    expect(requests.map((r) => [r.method, r.url, r.body])).toEqual([
      ["POST", "https://graph.facebook.com/v23.0/PNID/calls", { messaging_product: "whatsapp", call_id: "wacid.1", action: "pre_accept", session: { sdp_type: "answer", sdp: "ANSWER" } }],
      ["POST", "https://graph.facebook.com/v23.0/PNID/calls", { messaging_product: "whatsapp", call_id: "wacid.1", action: "accept", session: { sdp_type: "answer", sdp: "ANSWER" }, biz_opaque_callback_data: "note" }],
      ["POST", "https://graph.facebook.com/v23.0/PNID/calls", { messaging_product: "whatsapp", call_id: "wacid.2", action: "reject" }],
      ["POST", "https://graph.facebook.com/v23.0/PNID/calls", { messaging_product: "whatsapp", call_id: "wacid.1", action: "terminate" }],
    ]);
    expect(requests.every((r) => r.auth === "Bearer TOKEN")).toBe(true);
  });

  it("appelle un client et rend l'identifiant de l'appel", async () => {
    const { requests, fetchFn } = fakeGraph([{ messaging_product: "whatsapp", calls: [{ id: "wacid.OUT" }] }]);
    const id = await new WhatsAppCalls("TOKEN", "PNID", "v23.0", fetchFn).connect("21650123456", "OFFER", "out-1");
    expect(id).toBe("wacid.OUT");
    expect(requests[0].body).toEqual({ messaging_product: "whatsapp", to: "21650123456", action: "connect", session: { sdp_type: "offer", sdp: "OFFER" }, biz_opaque_callback_data: "out-1" });
  });

  it("lit l'autorisation d'appel, la demande, et active les appels du numéro", async () => {
    const { requests, fetchFn } = fakeGraph([
      { messaging_product: "whatsapp", permission: { status: "no_permission" }, actions: [{ action_name: "send_call_permission_request", can_perform_action: true }, { action_name: "start_call", can_perform_action: false }] },
      { messaging_product: "whatsapp", messages: [{ id: "wamid.1" }] },
      { success: true },
    ]);
    const calls = new WhatsAppCalls("TOKEN", "PNID", "v23.0", fetchFn);
    expect(await calls.permission("21650123456")).toEqual({ status: "no_permission", canCall: false, canRequest: true });
    await calls.requestPermission("21650123456", "SANA aimerait vous appeler.");
    await calls.enableCalling();
    expect(requests[0]).toMatchObject({ method: "GET", url: "https://graph.facebook.com/v23.0/PNID/call_permissions?user_wa_id=21650123456" });
    expect(requests[1].body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "21650123456",
      type: "interactive",
      interactive: { type: "call_permission_request", action: { name: "call_permission_request" }, body: { text: "SANA aimerait vous appeler." } },
    });
    expect(requests[2]).toMatchObject({ url: "https://graph.facebook.com/v23.0/PNID/settings", body: { calling: { status: "ENABLED", call_icon_visibility: "DEFAULT" } } });
  });

  it("appelle le fetch de Cloudflare sans le rattacher à un objet (sinon « Illegal invocation » et Wakil ne décroche pas)", async () => {
    const { requests, fetchFn } = fakeGraph();
    // Comme dans Cloudflare : fetch refuse d'être appelé comme méthode d'un autre objet.
    vi.stubGlobal("fetch", function (this: unknown, url: string, init: RequestInit) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation: function called with incorrect `this` reference.");
      return fetchFn(url, init);
    });
    try {
      await new WhatsAppCalls("TOKEN", "PNID").preAccept("wacid.1", "ANSWER");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(requests.map((r) => [r.method, r.url])).toEqual([["POST", "https://graph.facebook.com/v23.0/PNID/calls"]]);
  });

  it("rend l'erreur de Meta avec son code", async () => {
    const { fetchFn } = fakeGraph([{ status: 400, error: { message: "User has not granted permission", code: 138006 } }]);
    const err = await new WhatsAppCalls("TOKEN", "PNID", "v23.0", fetchFn).connect("1", "OFFER").catch((e) => e);
    expect(err).toBeInstanceOf(WhatsAppError);
    expect(err).toMatchObject({ message: "User has not granted permission", status: 400, code: 138006 });
  });
});
