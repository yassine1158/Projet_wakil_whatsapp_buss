import { describe, expect, it } from "vitest";
import type { ActiveCall, BridgeCommand } from "../src/call/bridge-do";
import { onCallEvent, onCallStatus, onPermissionReply, startOutboundCall, WANTED_CALL_TTL_MS, type CallFlowDeps } from "../src/call/flow";
import type { CallPermission } from "../src/call/whatsapp-calls";
import type { Tenant } from "../src/types";

const tenant = { id: "sana", businessName: "SANA", assistantName: "Wakil", whatsapp: { phoneNumberId: "PNID" } } as unknown as Tenant;
const NOW = 1_764_000_000_000;

/** Un faux Meta et un faux serveur vocal qui notent tout ce qu'on leur demande, dans l'ordre. */
function setup(options: { connected?: boolean; permission?: CallPermission; answerFails?: boolean } = {}) {
  const log: string[] = [];
  const remembered = new Map<string, ActiveCall>();
  const wanted = new Map<string, { tenant: string; at: number }>();
  let now = NOW;
  const deps: CallFlowDeps = {
    tenantByPhoneNumberId: async (pnid) => (pnid === "PNID" ? tenant : undefined),
    tenantById: async (id) => (id === "sana" ? tenant : undefined),
    calls: async () => ({
      preAccept: async (id: string, sdp: string) => void log.push(`meta pre_accept ${id} ${sdp}`),
      accept: async (id: string, sdp: string) => void log.push(`meta accept ${id} ${sdp}`),
      reject: async (id: string) => void log.push(`meta reject ${id}`),
      terminate: async (id: string) => void log.push(`meta terminate ${id}`),
      connect: async (to: string, sdp: string, opaque?: string) => (log.push(`meta connect ${to} ${sdp} ${opaque}`), "wacid.OUT"),
      permission: async () => options.permission ?? { status: "permanent", canCall: true, canRequest: false },
      requestPermission: async (to: string, text: string) => void log.push(`meta permission ${to} ${text}`),
    }) as never,
    bridge: {
      connected: async () => options.connected ?? true,
      command: async (c: BridgeCommand) => {
        log.push(`bridge ${c.type} ${c.callId}${"as" in c ? ` ${c.as}` : ""}${"local" in c && c.local ? ` ${c.local}` : ""}`);
        if (c.type === "answer") {
          if (options.answerFails) throw new Error("pas de réponse");
          return { sdp: "ANSWER" };
        }
        if (c.type === "offer") return { sdp: "OFFER" };
        return {};
      },
      remember: async (call: ActiveCall) => void remembered.set(call.callId, call),
      lookup: async (id: string) => remembered.get(id),
      forget: async (id: string) => void remembered.delete(id),
      wantCall: async (pnid: string, customer: string, t: string, at: number) => void wanted.set(`${pnid}:${customer}`, { tenant: t, at }),
      takeWantedCall: async (pnid: string, customer: string) => {
        const w = wanted.get(`${pnid}:${customer}`);
        wanted.delete(`${pnid}:${customer}`);
        return w;
      },
    } as never,
    now: () => now,
    log: () => {},
  };
  return { deps, log, remembered, wanted, advance: (ms: number) => (now += ms) };
}

const incoming = { event: "connect" as const, callId: "wacid.IN", phoneNumberId: "PNID", direction: "USER_INITIATED" as const, customer: "21650123456", sdp: "OFFER", sdpType: "offer" as const };

describe("appel entrant", () => {
  it("décroche par le serveur vocal, accepte chez Meta, puis lance la voix de Wakil", async () => {
    const { deps, log, remembered } = setup();
    await onCallEvent(deps, incoming);
    expect(log).toEqual(["bridge answer wacid.IN", "meta pre_accept wacid.IN ANSWER", "meta accept wacid.IN ANSWER", "bridge start wacid.IN"]);
    expect(remembered.get("wacid.IN")).toMatchObject({ tenant: "sana", pnid: "PNID", customer: "21650123456", direction: "in", startedAt: NOW });
  });

  it("refuse l'appel quand le serveur vocal n'est pas en ligne", async () => {
    const { deps, log } = setup({ connected: false });
    await onCallEvent(deps, incoming);
    expect(log).toEqual(["meta reject wacid.IN"]);
  });

  it("raccroche proprement si le décrochage échoue", async () => {
    const { deps, log, remembered } = setup({ answerFails: true });
    await onCallEvent(deps, incoming);
    expect(log).toEqual(["bridge answer wacid.IN", "bridge hangup wacid.IN", "meta reject wacid.IN"]);
    expect(remembered.size).toBe(0);
  });

  it("ignore un numéro relié à aucune entreprise", async () => {
    const { deps, log } = setup();
    await onCallEvent(deps, { ...incoming, phoneNumberId: "AUTRE" });
    expect(log).toEqual([]);
  });

  it("à la fin de l'appel, le serveur vocal raccroche et l'appel est oublié", async () => {
    const { deps, log, remembered } = setup();
    await onCallEvent(deps, incoming);
    await onCallEvent(deps, { ...incoming, event: "terminate", sdp: undefined, sdpType: undefined, status: "COMPLETED" });
    expect(log.at(-1)).toBe("bridge hangup wacid.IN");
    expect(remembered.size).toBe(0);
  });
});

describe("appel sortant", () => {
  it("appelle tout de suite quand le client a déjà autorisé les appels", async () => {
    const { deps, log, remembered } = setup();
    const result = await startOutboundCall(deps, tenant, "21650123456");
    expect(result).toEqual({ status: "calling", callId: "wacid.OUT" });
    expect(log[0]).toMatch(/^bridge offer out-/);
    const local = log[0].split(" ")[2];
    expect(log.slice(1)).toEqual([`meta connect 21650123456 OFFER ${local}`, `bridge bind ${local} wacid.OUT`]);
    expect(remembered.get("wacid.OUT")).toMatchObject({ direction: "out", customer: "21650123456" });
  });

  it("transmet la réponse du client au serveur vocal quand il décroche", async () => {
    const { deps, log } = setup();
    await onCallEvent(deps, { event: "connect", callId: "wacid.OUT", phoneNumberId: "PNID", direction: "BUSINESS_INITIATED", customer: "21650123456", sdp: "ANSWER", sdpType: "answer", opaque: "out-1" });
    expect(log).toEqual(["bridge remote wacid.OUT out-1"]);
  });

  it("raccroche quand le client refuse l'appel", async () => {
    const { deps, log } = setup();
    await onCallStatus(deps, { callId: "wacid.OUT", phoneNumberId: "PNID", status: "REJECTED" });
    await onCallStatus(deps, { callId: "wacid.OUT", phoneNumberId: "PNID", status: "RINGING" });
    expect(log).toEqual(["bridge hangup wacid.OUT"]);
  });

  it("sans autorisation, la demande au client, puis appelle quand il accepte", async () => {
    const { deps, log, wanted } = setup({ permission: { status: "no_permission", canCall: false, canRequest: true } });
    expect(await startOutboundCall(deps, tenant, "21650123456")).toEqual({ status: "permission_requested" });
    expect(log).toEqual(["meta permission 21650123456 SANA aimerait vous appeler sur WhatsApp au sujet de votre demande."]);
    expect(wanted.has("PNID:21650123456")).toBe(true);

    // Le client accepte : l'appel part (cette fois l'autorisation existe).
    const accepted = setup();
    (accepted.deps.bridge as unknown as { takeWantedCall: unknown }).takeWantedCall = deps.bridge.takeWantedCall;
    const result = await onPermissionReply(accepted.deps, { phoneNumberId: "PNID", customer: "21650123456", accepted: true, permanent: false });
    expect(result).toEqual({ status: "calling", callId: "wacid.OUT" });
  });

  it("n'appelle pas si le client refuse, ou s'il accepte trop tard", async () => {
    const refused = setup({ permission: { status: "no_permission", canCall: false, canRequest: true } });
    await startOutboundCall(refused.deps, tenant, "21650123456");
    expect(await onPermissionReply(refused.deps, { phoneNumberId: "PNID", customer: "21650123456", accepted: false, permanent: false })).toBeNull();

    const late = setup({ permission: { status: "no_permission", canCall: false, canRequest: true } });
    await startOutboundCall(late.deps, tenant, "21650123456");
    late.advance(WANTED_CALL_TTL_MS + 1);
    expect(await onPermissionReply(late.deps, { phoneNumberId: "PNID", customer: "21650123456", accepted: true, permanent: false })).toBeNull();
  });

  it("dit pourquoi l'appel ne peut pas partir", async () => {
    expect(await startOutboundCall(setup({ connected: false }).deps, tenant, "1")).toEqual({ status: "bridge_offline" });
    expect(await startOutboundCall(setup({ permission: { status: "no_permission", canCall: false, canRequest: false } }).deps, tenant, "1")).toEqual({ status: "no_permission" });
    expect(await startOutboundCall(setup().deps, { ...tenant, whatsapp: undefined } as Tenant, "1")).toEqual({ status: "no_whatsapp" });
  });
});
