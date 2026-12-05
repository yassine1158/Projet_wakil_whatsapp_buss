import { describe, expect, it } from "vitest";
import { phoneGreeting } from "../src/call/greeting";
import { CallSession, type ServerMessage } from "../src/call/session";
import { bridgeAuthorized, handleBridgeSocket, handleVoiceSocket } from "../src/call/voice-route";
import { buildSystemPrompt } from "../src/prompt";
import type { Catalog, Env, Tenant } from "../src/types";

describe("accueil au téléphone", () => {
  it("Wakil parle en premier, puis écoute", async () => {
    const sent: ServerMessage[] = [];
    const call = new CallSession(
      { transcribe: async () => "", think: async () => [], speak: async (t) => `mp3:${t}`, send: (m) => sent.push(m), now: () => 0 },
      { greeting: phoneGreeting("Wakil", "SANA", "in") },
    );
    call.start();
    await call.idle();
    // La première phrase part seule (le son arrive plus vite), le reste suit.
    expect(sent.map((m) => m.type)).toEqual(["ready", "state", "audio", "audio", "spoken", "state"]);
    expect(sent[1]).toEqual({ type: "state", state: "speaking" });
    expect(sent.filter((m) => m.type === "audio").map((m) => (m as { data: string }).data)).toEqual(["mp3:Bonjour, Wakil, l'assistant de SANA.", "mp3:Je vous écoute."]);
    expect(sent.at(-1)).toEqual({ type: "state", state: "listening" });
  });

  it("sans accueil (bouton du site), écoute tout de suite", () => {
    const sent: ServerMessage[] = [];
    new CallSession({ transcribe: async () => "", think: async () => [], speak: async () => null, send: (m) => sent.push(m), now: () => 0 }).start();
    expect(sent).toEqual([{ type: "ready" }, { type: "state", state: "listening" }]);
  });

  it("à l'appel sortant, Wakil dit pourquoi il appelle", () => {
    expect(phoneGreeting("Wakil", "SANA", "out")).toContain("Je vous appelle au sujet de votre demande");
  });
});

describe("règles des appels WhatsApp dans le prompt", () => {
  const tenant = { id: "t", businessName: "SANA", assistantName: "Wakil", timezone: "Africa/Abidjan" } as unknown as Tenant;
  const catalog = { products: [], info: { faq: [] } } as unknown as Catalog;

  it("sur WhatsApp, répond court au téléphone et ne se représente pas", () => {
    const prompt = buildSystemPrompt(tenant, catalog, "whatsapp");
    expect(prompt).toContain("Un message qui commence par [Appel vocal] a été dit à voix haute");
    expect(prompt).toContain("tu t'es déjà présenté en décrochant");
  });

  it("le chat du site garde la même règle des appels", () => {
    expect(buildSystemPrompt(tenant, catalog, "web")).toContain("ne te présente pas une deuxième fois. Un message qui commence par [Appel vocal]");
  });

  it("au téléphone, redit chaque quantité avec son produit et attend le « oui » du client, sur les deux canaux", () => {
    // La transcription peut entendre « cent » pour « trois cents » : le client corrige tout de suite.
    for (const channel of ["whatsapp", "web"] as const) {
      expect(buildSystemPrompt(tenant, catalog, channel)).toContain(
        "dès que le client donne une quantité, redis-la avec le produit (« trois cents sacs de ciment, c'est bien ça ? ») et attends son « oui » avant de continuer",
      );
    }
  });

  it("fait répondre en français à l'oral, sur les deux canaux : la voix de Wakil ne parle que français", () => {
    for (const channel of ["whatsapp", "web"] as const) {
      expect(buildSystemPrompt(tenant, catalog, channel)).toContain("réponds toujours en français, même si le client parle darija ou une autre langue");
    }
  });
});

describe("accès du serveur vocal", () => {
  const forwarded: string[] = [];
  const env = {
    BRIDGE_SECRET: "s3cret",
    CALLS: { idFromName: (n: string) => n, get: (id: string) => ({ fetch: async (r: Request) => (forwarded.push(`${id} ${r.url}`), new Response("ok")) }) },
    VOICE_BRIDGE: { idFromName: (n: string) => n, get: (id: string) => ({ fetch: async () => (forwarded.push(`bridge ${id}`), new Response("ok")) }) },
  } as unknown as Env;
  const req = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers: { upgrade: "websocket", ...headers } });
  const auth = { authorization: "Bearer s3cret" };

  it("n'accepte que le bon secret", () => {
    expect(bridgeAuthorized(req("https://w/voice/bridge", auth), env)).toBe(true);
    expect(bridgeAuthorized(req("https://w/voice/bridge", { authorization: "Bearer faux" }), env)).toBe(false);
    expect(bridgeAuthorized(req("https://w/voice/bridge"), env)).toBe(false);
    expect(bridgeAuthorized(req("https://w/voice/bridge", auth), { ...env, BRIDGE_SECRET: "" })).toBe(false);
  });

  it("refuse sans WebSocket, sans secret ou avec des paramètres invalides", async () => {
    expect((await handleBridgeSocket(new Request("https://w/voice/bridge", { headers: auth }), env)).status).toBe(426);
    expect((await handleBridgeSocket(req("https://w/voice/bridge"), env)).status).toBe(401);
    expect((await handleVoiceSocket(req("https://w/voice/ws?call=wacid.1&tenant=sana&pnid=123456&customer=abc", auth), env, new URL("https://w/voice/ws?call=wacid.1&tenant=sana&pnid=123456&customer=abc"))).status).toBe(400);
  });

  it("relie le son de l'appel à la salle de cet appel, en conversation WhatsApp", async () => {
    forwarded.length = 0;
    const url = "https://w/voice/ws?call=wacid.ABC%3D&tenant=sana&pnid=123456&customer=21650123456&direction=out";
    expect((await handleVoiceSocket(req(url, auth), env, new URL(url))).status).toBe(200);
    expect((await handleBridgeSocket(req("https://w/voice/bridge?protocole=2", auth), env)).status).toBe(200);
    expect(forwarded[0]).toBe("voice:wacid.ABC= https://call.internal/?tenant=sana&session=wacid.ABC%3D&channel=whatsapp&pnid=123456&customer=21650123456&direction=out");
    expect(forwarded[1]).toBe("bridge bridge");
  });

  it("refuse un serveur vocal trop ancien pour fabriquer la voix : il décrocherait des appels muets", async () => {
    forwarded.length = 0;
    const old = await handleBridgeSocket(req("https://w/voice/bridge", auth), env);
    expect(old.status).toBe(426);
    expect(await old.text()).toContain("Serveur vocal trop ancien");
    expect((await handleBridgeSocket(req("https://w/voice/bridge?protocole=1", auth), env)).status).toBe(426);
    expect(forwarded).toEqual([]);
    expect((await handleBridgeSocket(req("https://w/voice/bridge?protocole=2", auth), env)).status).toBe(200);
    expect((await handleBridgeSocket(req("https://w/voice/bridge?protocole=3", auth), env)).status).toBe(200);
    expect(forwarded).toEqual(["bridge bridge", "bridge bridge"]);
  });
});
