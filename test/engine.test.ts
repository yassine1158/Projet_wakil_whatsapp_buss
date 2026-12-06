import type Anthropic from "@anthropic-ai/sdk";
import { beforeEach, describe, expect, it } from "vitest";
import type { ClaudeClient } from "../src/agent";
import { REFUSAL_REPLY } from "../src/agent";
import {
  addIncoming,
  enqueueMessage,
  normalizePhone,
  processPending,
  recordOwnerReply,
  TECHNICAL_ISSUE_REPLY,
  TRIAL_ENDED_NOTICE,
  WEB_HANDOFF_REPLY,
  type ConversationStorage,
  type EngineDeps,
  type WhatsAppSender,
} from "../src/engine";
import type { Catalog, IncomingMessage, Order, Tenant } from "../src/types";

class MemoryStorage implements ConversationStorage {
  data = new Map<string, unknown>();
  alarm: number | null = null;
  async get<T>(key: string) {
    const v = this.data.get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async put<T>(key: string, value: T) {
    this.data.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.data.delete(key);
  }
  async getAlarm() {
    return this.alarm;
  }
  async setAlarm(time: number) {
    this.alarm = time;
  }
}

class FakeWhatsApp implements WhatsAppSender {
  sent: { to: string; kind: string; body: string }[] = [];
  read: string[] = [];
  async sendText(to: string, body: string) {
    this.sent.push({ to, kind: "text", body });
  }
  async sendImage(to: string, link: string, caption?: string) {
    this.sent.push({ to, kind: "image", body: `${link} ${caption ?? ""}`.trim() });
  }
  async sendTemplate(to: string, name: string, _lang: string, params: string[]) {
    this.sent.push({ to, kind: `template:${name}`, body: params.join() });
  }
  async sendAudio(to: string, audio: Uint8Array, mimeType: string) {
    this.sent.push({ to, kind: "audio", body: `${mimeType} ${audio.length}` });
  }
  async markReadWithTyping(id: string) {
    this.read.push(id);
  }
  async downloadMedia() {
    return { bytes: new Uint8Array([1, 2, 3]), mimeType: "audio/ogg" };
  }
}

/** Faux client Claude : renvoie les réponses prévues, dans l'ordre, et garde les requêtes. */
function fakeClaude(responses: Partial<Anthropic.Beta.BetaMessage>[]) {
  const requests: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming[] = [];
  const client: ClaudeClient = {
    beta: {
      messages: {
        async create(params) {
          requests.push(structuredClone(params));
          const next = responses.shift();
          if (!next) throw new Error("Pas de réponse prévue");
          return next as Anthropic.Beta.BetaMessage;
        },
      },
    },
  };
  return { client, requests };
}

const tenant: Tenant = {
  id: "sicar",
  businessName: "SICAR SARL",
  assistantName: "Wakil",
  ownerPhone: "22599",
  timezone: "Africa/Abidjan",
  catalog: { productsUrl: "https://x/p.json", assetBaseUrl: "https://x/" },
};

const catalog: Catalog = {
  products: [
    {
      id: "gravier-15-25",
      name: "Gravier 15/25",
      category: "gravier",
      usages: ["Béton"],
      price: "",
      unit: "tonne",
      imageUrl: "https://x/g.jpg",
      available: true,
    },
  ],
  info: { faq: [] },
};

const NOW = 1_760_000_000_000;
const CLIENT = "22507";

const msg = (id: string, extra: Partial<IncomingMessage> = {}): IncomingMessage => ({
  id,
  from: CLIENT,
  name: "Kouassi",
  timestamp: NOW,
  kind: "text",
  text: "Bonjour",
  rawType: "text",
  ...extra,
});

let storage: MemoryStorage;
let whatsapp: FakeWhatsApp;

function deps(claude: ClaudeClient, overrides: Partial<EngineDeps> = {}): EngineDeps {
  return {
    storage,
    tenant,
    whatsapp,
    claude,
    agentConfig: { model: "claude-opus-5-5", effort: "low" },
    transcribe: async () => "il me faut du gravier pour une dalle",
    loadCatalog: async () => catalog,
    now: () => NOW,
    log: () => {},
    ...overrides,
  };
}

beforeEach(() => {
  storage = new MemoryStorage();
  whatsapp = new FakeWhatsApp();
});

describe("enqueueMessage", () => {
  it("ignore les doublons et regroupe les messages rapprochés", async () => {
    expect(await enqueueMessage(storage, "sicar", "PNID", msg("m1"), NOW, 4000)).toBe(true);
    expect(await enqueueMessage(storage, "sicar", "PNID", msg("m1"), NOW + 100, 4000)).toBe(false);
    expect(await enqueueMessage(storage, "sicar", "PNID", msg("m2"), NOW + 2000, 4000)).toBe(true);
    expect((await storage.get<IncomingMessage[]>("pending"))!.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(storage.alarm).toBe(NOW + 6000);
    // Jamais plus de 15 s après le premier message.
    await enqueueMessage(storage, "sicar", "PNID", msg("m3"), NOW + 14_000, 4000);
    expect(storage.alarm).toBe(NOW + 15_000);
  });
});

describe("processPending", () => {
  it("répond, enregistre la commande et prévient le patron", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { text: "Je veux 14 tonnes de 15/25 livrées à Yopougon, c'est confirmé" }), NOW, 4000);
    await enqueueMessage(storage, "sicar", "PNID", msg("m2", { kind: "audio", text: undefined, mediaId: "a1", rawType: "audio" }), NOW + 1, 4000);

    const { client, requests } = fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          { type: "thinking", thinking: "", signature: "sig" } as Anthropic.Beta.BetaContentBlock,
          {
            type: "tool_use",
            id: "t1",
            name: "record_order",
            input: {
              customer_name: "Kouassi",
              items: [{ product_id: "gravier-15-25", quantity: 14 }],
              fulfilment: "livraison",
              delivery_location: "Yopougon",
            },
          } as Anthropic.Beta.BetaContentBlock,
        ],
      },
      {
        stop_reason: "end_turn",
        content: [{ type: "text", text: "C'est noté ✓ Votre référence : W-1." } as Anthropic.Beta.BetaContentBlock],
      },
    ]);

    await processPending(deps(client));

    // Une seule réponse pour les deux messages, vocal transcrit inclus.
    const firstUser = requests[0].messages[0].content as Anthropic.Beta.BetaContentBlockParam[];
    expect(firstUser.map((b) => (b.type === "text" ? b.text : b.type))).toEqual([
      expect.stringContaining("Client WhatsApp : Kouassi (+22507)"),
      "Je veux 14 tonnes de 15/25 livrées à Yopougon, c'est confirmé",
      "[Message vocal, transcription automatique] il me faut du gravier pour une dalle",
    ]);
    expect(requests[0]).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", output_config: { effort: "low" } });
    expect(whatsapp.read).toEqual(["m2"]);

    const toOwner = whatsapp.sent.filter((s) => s.to === "22599");
    expect(toOwner).toHaveLength(1);
    expect(toOwner[0].body).toContain("Gravier 15/25 : 14 tonnes");
    expect(toOwner[0].body).toContain("Livraison : Yopougon");

    expect(whatsapp.sent.filter((s) => s.to === CLIENT)).toEqual([
      { to: CLIENT, kind: "text", body: "C'est noté ✓ Votre référence : W-1." },
    ]);
    expect(await storage.get<Order[]>("orders")).toHaveLength(1);
    expect(await storage.get("pending")).toBeUndefined();

    // Historique gardé sans les blocs de réflexion.
    const history = (await storage.get<Anthropic.Beta.BetaMessageParam[]>("history"))!;
    expect(history).toHaveLength(4);
    expect(JSON.stringify(history)).not.toContain('"thinking"');
  });

  it("refuse une commande avec un produit inconnu et laisse le modèle corriger", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1"), NOW, 4000);
    const { client, requests } = fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "record_order",
            input: { customer_name: "K", items: [{ product_id: "ciment", quantity: 2 }], fulfilment: "enlevement" },
          } as Anthropic.Beta.BetaContentBlock,
        ],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Nous ne vendons pas de ciment." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    await processPending(deps(client));
    const toolResult = (requests[1].messages.at(-1)!.content as Anthropic.Beta.BetaToolResultBlockParam[])[0];
    expect(toolResult).toMatchObject({ is_error: true, content: "Produit inconnu : ciment" });
    expect(whatsapp.sent.filter((s) => s.to === "22599")).toHaveLength(0);
  });

  it("passe la main à un conseiller puis se tait", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { text: "Je veux parler à quelqu'un" }), NOW, 4000);
    const { client } = fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id: "t1", name: "request_human", input: { reason: "demande", summary: "veut un humain" } } as Anthropic.Beta.BetaContentBlock,
        ],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Un conseiller va vous rappeler." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    await processPending(deps(client));
    expect(whatsapp.sent.find((s) => s.to === "22599")?.body).toContain("#reprendre 22507");

    whatsapp.sent = [];
    await enqueueMessage(storage, "sicar", "PNID", msg("m2", { text: "Allô ?" }), NOW + 60_000, 4000);
    const silent = fakeClaude([]);
    await processPending(deps(silent.client, { now: () => NOW + 60_000 }));
    expect(silent.requests).toHaveLength(0);
    expect(whatsapp.sent).toEqual([{ to: "22599", kind: "text", body: expect.stringContaining("Allô ?") }]);
  });

  it("gère un refus et une panne de l'API", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1"), NOW, 4000);
    await processPending(deps(fakeClaude([{ stop_reason: "refusal", content: [] }]).client));
    expect(whatsapp.sent).toEqual([{ to: CLIENT, kind: "text", body: REFUSAL_REPLY }]);

    whatsapp.sent = [];
    await enqueueMessage(storage, "sicar", "PNID", msg("m2"), NOW, 4000);
    await processPending(deps(fakeClaude([]).client));
    expect(whatsapp.sent.map((s) => s.to)).toEqual([CLIENT, "22599"]);
    expect(whatsapp.sent[0].body).toBe(TECHNICAL_ISSUE_REPLY);
  });

  it("utilise le modèle de message approuvé pour le patron s'il est configuré", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1"), NOW, 4000);
    const { client } = fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "record_order",
            input: { customer_name: "K", items: [{ product_id: "gravier-15-25", quantity: 1 }], fulfilment: "enlevement" },
          } as Anthropic.Beta.BetaContentBlock,
        ],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Noté." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    await processPending(deps(client, { tenant: { ...tenant, ownerNotifyTemplate: { name: "nouvelle_demande", language: "fr" } } }));
    const owner = whatsapp.sent.find((s) => s.to === "22599")!;
    expect(owner.kind).toBe("template:nouvelle_demande");
    expect(owner.body).not.toContain("\n");
  });

  it("montre dans l'application pourquoi un vocal n'a pas été compris", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { kind: "audio", text: undefined, mediaId: "a1", rawType: "audio" }), NOW, 4000);
    const { client, requests } = fakeClaude([
      { stop_reason: "end_turn", content: [{ type: "text", text: "Pouvez-vous répéter ?" } as Anthropic.Beta.BetaContentBlock] },
    ]);
    const failing = async () => {
      throw new Error("Whisper : 3010 Invalid input");
    };
    await processPending(deps(client, { transcribe: failing }));

    // Le client reçoit une demande polie de répéter ; la cause technique reste pour l'équipe.
    const toClaude = JSON.stringify(requests[0].messages[0].content);
    expect(toClaude).toContain("[Message vocal impossible à comprendre");
    expect(toClaude).not.toContain("3010");
    const log = (await storage.get<{ from: string; text: string }[]>("log"))!;
    expect(log[0].from).toBe("client");
    expect(log[0].text).toContain("[Message vocal impossible à comprendre");
    expect(log[0].text).toContain("Whisper : 3010 Invalid input");
  });

  it("signale aussi un vocal dont la transcription est vide", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { kind: "audio", text: undefined, mediaId: "a1", rawType: "audio" }), NOW, 4000);
    const { client } = fakeClaude([
      { stop_reason: "end_turn", content: [{ type: "text", text: "Pouvez-vous répéter ?" } as Anthropic.Beta.BetaContentBlock] },
    ]);
    await processPending(deps(client, { transcribe: async () => "" }));
    const log = (await storage.get<{ from: string; text: string }[]>("log"))!;
    expect(log[0].text).toContain("Transcription vide");
  });
});

describe("chat du site web", () => {
  const webMeta = { channel: "web" as const, tenantId: "sicar", phoneNumberId: "PNID", customerId: "session-abcdefgh12345678" };
  const webMsg = (id: string, text: string): IncomingMessage => ({
    id,
    from: webMeta.customerId,
    timestamp: NOW,
    kind: "text",
    text,
    rawType: "text",
  });
  const collector = () => {
    const replies: string[] = [];
    return { replies, sink: { sendText: async (t: string) => void replies.push(t), sendImage: async (u: string) => void replies.push(`[img] ${u}`) } };
  };
  const order = (extra: Record<string, unknown> = {}) =>
    ({
      type: "tool_use",
      id: `t${Object.keys(extra).length}`,
      name: "record_order",
      input: {
        customer_name: "Awa",
        items: [{ product_id: "gravier-15-25", quantity: 10 }],
        fulfilment: "livraison",
        delivery_location: "Cocody",
        ...extra,
      },
    }) as Anthropic.Beta.BetaContentBlock;

  it("demande le numéro avant d'enregistrer, puis prévient le patron", async () => {
    await addIncoming(storage, webMeta, webMsg("w1", "10 tonnes de 15/25 à Cocody, mon numéro : 07 07 07 07 07"));
    const { client, requests } = fakeClaude([
      { stop_reason: "tool_use", content: [order()] },
      { stop_reason: "tool_use", content: [order({ customer_phone: "07 07 07 07 07" })] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "C'est enregistré." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    const { replies, sink } = collector();
    await processPending(deps(client, { sink, tenant: { ...tenant, defaultCountryCode: "225" } }));

    const firstResult = (requests[1].messages.at(-1)!.content as Anthropic.Beta.BetaToolResultBlockParam[])[0];
    expect(firstResult.is_error).toBe(true);
    expect(String(firstResult.content)).toContain("customer_phone");
    expect(JSON.stringify(requests[0].system)).toContain("Canal : le chat du site web");
    expect((requests[0].messages[0].content as Anthropic.Beta.BetaTextBlockParam[])[0].text).toContain("Visiteur du chat du site web");

    expect(replies).toEqual(["C'est enregistré."]);
    expect(whatsapp.read).toEqual([]);
    expect(whatsapp.sent).toHaveLength(1);
    expect(whatsapp.sent[0]).toMatchObject({ to: "22599" });
    expect(whatsapp.sent[0].body).toContain("via le site web");
    expect(whatsapp.sent[0].body).toContain("https://wa.me/2250707070707");
    expect((await storage.get<Order[]>("orders"))![0]).toMatchObject({ channel: "web", customerPhone: "2250707070707" });
  });

  it("propose au visiteur d'envoyer aussi sa demande sur le WhatsApp de l'entreprise", async () => {
    await addIncoming(storage, webMeta, webMsg("w1", "10 tonnes de 15/25 à Cocody, au nom d'Awa, 07 07 07 07 07"));
    const { client } = fakeClaude([
      { stop_reason: "tool_use", content: [order({ customer_phone: "07 07 07 07 07" })] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "C'est enregistré." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    const out: string[] = [];
    const sink = {
      sendText: async (t: string) => void out.push(t),
      sendImage: async () => {},
      sendLink: async (label: string, url: string) => void out.push(`[${label}] ${url}`),
    };
    const withSitePhone = { products: catalog.products, info: { ...catalog.info, phone: "+225 05 00 00 00 00" } };
    await processPending(deps(client, { sink, tenant: { ...tenant, defaultCountryCode: "225" }, loadCatalog: async () => withSitePhone }));
    expect(out[0]).toBe("C'est enregistré.");
    expect(out[1]).toMatch(/^\[Envoyer aussi ma demande sur WhatsApp\] https:\/\/wa\.me\/2250500000000\?text=/);
    const text = decodeURIComponent(out[1].split("text=")[1]);
    expect(text).toContain("Gravier 15/25 : 10 tonnes");
    expect(text).toContain("Nom : Awa");
    expect(text).toMatch(/réf\. W-/);
  });

  it("répond au visiteur quand un conseiller a pris la main", async () => {
    await storage.put("handoffUntil", NOW + 1000);
    await addIncoming(storage, webMeta, webMsg("w1", "Vous êtes là ?"));
    const { replies, sink } = collector();
    const silent = fakeClaude([]);
    await processPending(deps(silent.client, { sink }));
    expect(silent.requests).toHaveLength(0);
    expect(replies).toEqual([WEB_HANDOFF_REPLY]);
    expect(whatsapp.sent[0].body).toContain("numéro inconnu");
  });
});

describe("démonstration", () => {
  it("ne prévient personne quand l'entreprise n'a pas de patron", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1"), NOW, 4000);
    const { client } = fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id: "t1", name: "request_human", input: { reason: "r", summary: "s" } } as Anthropic.Beta.BetaContentBlock,
        ],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Ok." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    await processPending(deps(client, { tenant: { ...tenant, ownerPhone: "" } }));
    expect(whatsapp.sent).toEqual([{ to: CLIENT, kind: "text", body: "Ok." }]);
  });
});

describe("fil de conversation et boîte de réception", () => {
  it("garde le fil, signale la conversation et la commande", async () => {
    const updates: unknown[] = [];
    const orders: Order[] = [];
    const inbox = {
      conversation: async (u: unknown) => void updates.push(u),
      order: async (o: Order) => void orders.push(o),
    };
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { text: "1 tonne de 15/25, je viens chercher" }), NOW, 4000);
    const { client } = fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "record_order",
            input: { customer_name: "K", items: [{ product_id: "gravier-15-25", quantity: 1 }], fulfilment: "enlevement" },
          } as Anthropic.Beta.BetaContentBlock,
        ],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "C'est noté." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    await processPending(deps(client, { inbox }));
    expect(await storage.get("log")).toEqual([
      { from: "client", text: "1 tonne de 15/25, je viens chercher", at: NOW },
      { from: "wakil", text: "C'est noté.", at: NOW },
    ]);
    expect(updates).toEqual([
      { meta: expect.objectContaining({ customerId: CLIENT }), lastText: "C'est noté.", lastFrom: "wakil", at: NOW, status: "wakil", responseMs: 0 },
    ]);
    expect(orders.map((o) => o.channel)).toEqual(["whatsapp"]);
  });

  it("en mode essai, ne prévient personne et ne compte pas la commande", async () => {
    const orders: Order[] = [];
    const inbox = { conversation: async () => {}, order: async (o: Order) => void orders.push(o) };
    await addIncoming(storage, { channel: "web", tenantId: "sicar", phoneNumberId: "PNID", customerId: "test-abcdefghijklmnop", test: true }, msg("m1", { from: "test-abcdefghijklmnop" }));
    const { client } = fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "record_order",
            input: { customer_name: "K", items: [{ product_id: "gravier-15-25", quantity: 1 }], fulfilment: "enlevement", customer_phone: "+22507070707" },
          } as Anthropic.Beta.BetaContentBlock,
        ],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Noté." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    const { replies, sink } = { replies: [] as string[], sink: { sendText: async (t: string) => void replies.push(t), sendImage: async () => {} } };
    await processPending(deps(client, { inbox, sink }));
    expect(replies).toEqual(["Noté."]);
    expect(whatsapp.sent).toEqual([]);
    expect(orders).toEqual([]);
  });
});

describe("numéro du client sur WhatsApp", () => {
  it("garde le numéro WhatsApp même si le modèle en donne un autre", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1"), NOW, 4000);
    const { client } = fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            id: "t1",
            name: "record_order",
            input: { customer_name: "K", items: [{ product_id: "gravier-15-25", quantity: 1 }], fulfilment: "enlevement", customer_phone: "+225 05 05 05 05 05" },
          } as Anthropic.Beta.BetaContentBlock,
        ],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Noté." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    await processPending(deps(client));
    expect((await storage.get<Order[]>("orders"))![0].customerPhone).toBe(CLIENT);
  });
});

describe("normalizePhone", () => {
  it("garde le format international et complète les numéros locaux", () => {
    expect(normalizePhone("07 07 07 07 07", "225")).toBe("2250707070707");
    expect(normalizePhone("+225 07 07 07 07 07", "225")).toBe("2250707070707");
    expect(normalizePhone("00216 22 333 444", "225")).toBe("21622333444");
    expect(normalizePhone("+216 22 333 444", "225")).toBe("21622333444");
    expect(normalizePhone("2250707070707", "225")).toBe("2250707070707");
    expect(normalizePhone("123", "225")).toBeUndefined();
    expect(normalizePhone(undefined)).toBeUndefined();
  });
});

describe("Wakil Brain en mode ombre", () => {
  const humanTurn = () =>
    fakeClaude([
      {
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id: "t1", name: "request_human", input: { reason: "réclamation", summary: "s" } } as Anthropic.Beta.BetaContentBlock,
        ],
      },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Un conseiller va vous rappeler." } as Anthropic.Beta.BetaContentBlock] },
    ]).client;

  it("enregistre la prédiction et ce que Claude a fait, sans toucher la réponse", async () => {
    const samples: unknown[] = [];
    const seen: string[] = [];
    const inbox = { conversation: async () => {}, order: async () => {}, brainSample: async (s: unknown) => void samples.push(s) };
    await storage.put("history", [
      { role: "user", content: [{ type: "text", text: "Bonjour" }] },
      { role: "assistant", content: [{ type: "text", text: "Bonjour, comment puis-je vous aider ?" }] },
    ]);
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { text: "Le sable est arrivé mouillé, appelez-moi au 07 08 09 10 11" }), NOW, 4000);
    const brain = (context: string, text: string) => {
      seen.push(`${context} | ${text}`);
      return { label: "reponse", confidence: 0.7, probs: [0.7, 0.1, 0.1, 0.1] };
    };
    await processPending(deps(humanTurn(), { inbox, brain }));

    expect(whatsapp.sent.filter((s) => s.to === CLIENT)).toEqual([{ to: CLIENT, kind: "text", body: "Un conseiller va vous rappeler." }]);
    expect(seen).toEqual(["Bonjour, comment puis-je vous aider ? | Le sable est arrivé mouillé, appelez-moi au [numéro]"]);
    expect(samples).toEqual([
      {
        at: NOW,
        context: "Bonjour, comment puis-je vous aider ?",
        text: "Le sable est arrivé mouillé, appelez-moi au [numéro]",
        predicted: "reponse",
        confidence: 0.7,
        teacher: "humain",
      },
    ]);
  });

  it("une panne de Wakil Brain ne gêne pas le client", async () => {
    const inbox = { conversation: async () => {}, order: async () => {}, brainSample: async () => {} };
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { text: "Je veux un conseiller" }), NOW, 4000);
    const brain = () => {
      throw new Error("modèle cassé");
    };
    await processPending(deps(humanTurn(), { inbox, brain }));
    expect(whatsapp.sent.filter((s) => s.to === CLIENT).map((s) => s.body)).toEqual(["Un conseiller va vous rappeler."]);
  });

  it("n'apprend rien des conversations d'essai", async () => {
    const samples: unknown[] = [];
    const inbox = { conversation: async () => {}, order: async () => {}, brainSample: async (s: unknown) => void samples.push(s) };
    await addIncoming(storage, { channel: "web", tenantId: "sicar", phoneNumberId: "PNID", customerId: "test-abcdefghijklmnop", test: true }, msg("m1", { from: "test-abcdefghijklmnop" }));
    const { client } = fakeClaude([{ stop_reason: "end_turn", content: [{ type: "text", text: "Bonjour !" } as Anthropic.Beta.BetaContentBlock] }]);
    const sink = { sendText: async () => {}, sendImage: async () => {} };
    await processPending(deps(client, { inbox, sink, brain: () => ({ label: "reponse", confidence: 1, probs: [1, 0, 0, 0] }) }));
    expect(samples).toEqual([]);
  });
});

describe("réponses vocales sur WhatsApp", () => {
  const answer = () =>
    fakeClaude([{ stop_reason: "end_turn", content: [{ type: "text", text: "Oui, le *gravier 15/25* est disponible." } as Anthropic.Beta.BetaContentBlock] }]).client;
  const vocal = msg("v1", { kind: "audio", text: undefined, mediaId: "a1", rawType: "audio" });

  function speaker(fails = false) {
    const said: string[] = [];
    const speak = async (text: string) => {
      if (fails) throw new Error("tts");
      said.push(text);
      return { bytes: new Uint8Array(1200), mimeType: "audio/mpeg" };
    };
    return { said, speak };
  }

  it("répond aussi en vocal à un client qui envoie un vocal, après le texte", async () => {
    const { said, speak } = speaker();
    await enqueueMessage(storage, "sicar", "PNID", vocal, NOW, 4000);
    await processPending(deps(answer(), { speak }));
    expect(said).toEqual(["Oui, le *gravier 15/25* est disponible."]);
    expect(whatsapp.sent.map((s) => [s.to, s.kind, s.body])).toEqual([
      [CLIENT, "text", "Oui, le *gravier 15/25* est disponible."],
      [CLIENT, "audio", "audio/mpeg 1200"],
    ]);
    expect((await storage.get<{ text: string }[]>("log"))!.at(-1)!.text).toBe("[Réponse vocale]");
  });

  it("n'envoie que du texte à un client qui écrit, sauf si l'entreprise veut toujours la voix", async () => {
    const { said, speak } = speaker();
    await enqueueMessage(storage, "sicar", "PNID", msg("t1"), NOW, 4000);
    await processPending(deps(answer(), { speak }));
    expect(whatsapp.sent.map((s) => s.kind)).toEqual(["text"]);

    await enqueueMessage(storage, "sicar", "PNID", msg("t2"), NOW, 4000);
    await processPending(deps(answer(), { speak, tenant: { ...tenant, voiceReplies: "always" } }));
    expect(whatsapp.sent.map((s) => s.kind)).toEqual(["text", "text", "audio"]);
    expect(said).toHaveLength(1);
  });

  it("se tait en vocal quand l'entreprise l'a désactivé, et garde le texte si la voix échoue", async () => {
    await enqueueMessage(storage, "sicar", "PNID", vocal, NOW, 4000);
    await processPending(deps(answer(), { speak: speaker().speak, tenant: { ...tenant, voiceReplies: "never" } }));
    await enqueueMessage(storage, "sicar", "PNID", msg("v2", { ...vocal, id: "v2" }), NOW, 4000);
    await processPending(deps(answer(), { speak: speaker(true).speak }));
    expect(whatsapp.sent.map((s) => s.kind)).toEqual(["text", "text"]);
  });
});

describe("fin de l'essai gratuit", () => {
  const ended = { ...tenant, subscription: { plan: "pro" as const, trialEndsAt: NOW - 1 } };

  it("Wakil se tait et fait suivre le message au patron, sur WhatsApp comme sur le site", async () => {
    const { client, requests } = fakeClaude([]);
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { text: "Vous avez du gravier ?" }), NOW, 4000);
    await processPending(deps(client, { tenant: ended }));
    expect(requests).toHaveLength(0);
    expect(whatsapp.sent).toHaveLength(1);
    expect(whatsapp.sent[0].to).toBe("22599");
    expect(whatsapp.sent[0].body).toContain(TRIAL_ENDED_NOTICE);
    expect(whatsapp.sent[0].body).toContain("Vous avez du gravier ?");

    const replies: string[] = [];
    storage = new MemoryStorage();
    await addIncoming(storage, { channel: "web", tenantId: "sicar", phoneNumberId: "", customerId: "session-abcdefgh12345678" },
      { id: "w1", from: "session-abcdefgh12345678", timestamp: NOW, kind: "text", text: "Bonjour", rawType: "text" });
    await processPending(deps(client, { tenant: ended, sink: { sendText: async (t) => void replies.push(t), sendImage: async () => {} } }));
    expect(replies).toEqual([WEB_HANDOFF_REPLY]);
    expect(requests).toHaveLength(0);
  });

  it("répond normalement pendant l'essai, et toujours dans le mode essai de l'application", async () => {
    const answer = () => fakeClaude([{ stop_reason: "end_turn", content: [{ type: "text", text: "Oui." } as Anthropic.Beta.BetaContentBlock] }]);
    await enqueueMessage(storage, "sicar", "PNID", msg("m1"), NOW, 4000);
    await processPending(deps(answer().client, { tenant: { ...tenant, subscription: { plan: "pro", trialEndsAt: NOW + 1000 } } }));
    expect(whatsapp.sent.map((x) => x.body)).toEqual(["Oui."]);

    storage = new MemoryStorage();
    const replies: string[] = [];
    await addIncoming(storage, { channel: "web", tenantId: "sicar", phoneNumberId: "", customerId: "test-session-abcdefgh1234", test: true },
      { id: "t1", from: "test-session-abcdefgh1234", timestamp: NOW, kind: "text", text: "Bonjour", rawType: "text" });
    await processPending(deps(answer().client, { tenant: ended, sink: { sendText: async (t) => void replies.push(t), sendImage: async () => {} } }));
    expect(replies).toEqual(["Oui."]);
  });
});

describe("numéro gardé dans l'application WhatsApp Business (coexistence)", () => {
  const coexist = { ...tenant, ownerPhone: "2250711223344", whatsapp: { phoneNumberId: "PNID", displayPhone: "+225 07 11 22 33 44", coexistence: true } };
  const meta = { channel: "whatsapp" as const, tenantId: "sicar", phoneNumberId: "PNID", customerId: CLIENT, customerPhone: CLIENT };

  it("quand le patron répond depuis son téléphone, Wakil se tait pour ce client, une seule fois par message", async () => {
    await storage.put("history", [{ role: "user", content: [{ type: "text", text: "Bonjour" }] }]);
    expect(await recordOwnerReply(storage, meta, { id: "wamid.1", text: "Je m'en occupe", at: NOW }, NOW + 3_600_000)).toMatchObject({ customerId: CLIENT });
    expect(await recordOwnerReply(storage, meta, { id: "wamid.1", text: "Je m'en occupe", at: NOW }, NOW + 3_600_000)).toBeNull();
    expect(await storage.get("handoffUntil")).toBe(NOW + 3_600_000);
    expect(await storage.get("log")).toEqual([{ from: "equipe", text: "Je m'en occupe", at: NOW }]);
    expect((await storage.get<any[]>("history"))!.at(-1)).toEqual({ role: "assistant", content: [{ type: "text", text: "[Message de l'équipe] Je m'en occupe" }] });

    // le client écrit ensuite : pas de réponse de Wakil, et pas de copie au patron, qui voit déjà le message
    const { client, requests } = fakeClaude([]);
    await enqueueMessage(storage, "sicar", "PNID", msg("m9", { text: "D'accord merci" }), NOW + 1000, 4000);
    await processPending(deps(client, { tenant: coexist, now: () => NOW + 5000 }));
    expect(requests).toHaveLength(0);
    expect(whatsapp.sent).toEqual([]);
  });

  it("n'envoie pas de notification du numéro vers lui-même, la commande reste dans l'application", async () => {
    const { client } = fakeClaude([
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "record_order", input: { customer_name: "Awa", items: [{ product_id: "gravier-15-25", quantity: 5 }], fulfilment: "enlevement" } } as Anthropic.Beta.BetaContentBlock] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "C'est noté." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { text: "5 tonnes, je passe les prendre" }), NOW, 4000);
    await processPending(deps(client, { tenant: coexist }));
    expect(whatsapp.sent.map((x) => [x.to, x.body])).toEqual([[CLIENT, "C'est noté."]]);
    expect(await storage.get<unknown[]>("orders")).toHaveLength(1);
  });
});

describe("les faits pour la page Résultats", () => {
  type Update = { responseMs?: number; handoff?: boolean };
  const recorder = () => {
    const updates: Update[] = [];
    return { updates, inbox: { conversation: async (u: Update) => void updates.push(u), order: async () => {} } };
  };
  /** L'horloge du moteur : NOW au début du traitement, puis `later` (la réponse part). */
  const clock = (later: number) => {
    let calls = 0;
    return () => (calls++ ? later : NOW);
  };
  const says = (text: string) => fakeClaude([{ stop_reason: "end_turn", content: [{ type: "text", text } as Anthropic.Beta.BetaContentBlock] }]);

  it("le temps de réponse va du premier message du client à la première réponse partie", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { timestamp: NOW - 8000 }), NOW - 8000, 4000);
    await enqueueMessage(storage, "sicar", "PNID", msg("m2", { text: "Vous êtes là ?", timestamp: NOW - 2000 }), NOW - 2000, 4000);
    const { updates, inbox } = recorder();
    await processPending(deps(says("Bonjour, oui !").client, { inbox, now: clock(NOW + 3000) }));
    expect(updates).toEqual([expect.objectContaining({ responseMs: 11_000 })]);
    expect(updates[0].handoff).toBeUndefined();
  });

  it("quand Wakil passe la main à un conseiller, il le dit à l'application", async () => {
    await enqueueMessage(storage, "sicar", "PNID", msg("m1", { text: "Je veux parler au patron" }), NOW, 4000);
    const { client } = fakeClaude([
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "request_human", input: { reason: "patron", summary: "s" } } as Anthropic.Beta.BetaContentBlock] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Le patron vous rappelle." } as Anthropic.Beta.BetaContentBlock] },
    ]);
    const { updates, inbox } = recorder();
    await processPending(deps(client, { inbox }));
    expect(updates).toEqual([expect.objectContaining({ handoff: true, status: "equipe" })]);
  });

  it("pas de temps de réponse quand Wakil n'a pas vraiment répondu : panne, conseiller aux commandes, ou appel", async () => {
    const { updates, inbox } = recorder();
    await enqueueMessage(storage, "sicar", "PNID", msg("m1"), NOW, 4000);
    await processPending(deps(fakeClaude([]).client, { inbox })); // l'API ne répond pas : message d'excuse
    expect(whatsapp.sent.map((x) => x.body)).toEqual([TECHNICAL_ISSUE_REPLY, expect.any(String)]);

    await storage.put("handoffUntil", NOW + 3_600_000);
    await enqueueMessage(storage, "sicar", "PNID", msg("m2"), NOW, 4000);
    await processPending(deps(fakeClaude([]).client, { inbox }));
    await storage.delete("handoffUntil");

    const callMeta = { channel: "whatsapp" as const, tenantId: "sicar", phoneNumberId: "PNID", customerId: CLIENT, customerPhone: CLIENT };
    await addIncoming(storage, callMeta, msg("c1", { text: "[Appel vocal] Allô ?", rawType: "call" }));
    await processPending(deps(says("Oui, je vous écoute.").client, { inbox, sink: { sendText: async () => {}, sendImage: async () => {} } }));

    expect(updates).toHaveLength(3);
    expect(updates.map((u) => u.responseMs)).toEqual([undefined, undefined, undefined]);
  });
});

describe("phrases dites pendant un appel WhatsApp", () => {
  const callMeta = { channel: "whatsapp" as const, tenantId: "sicar", phoneNumberId: "PNID", customerId: CLIENT, customerPhone: CLIENT };

  it("répond pour être dit à voix haute, sans accusé de lecture ni vocal WhatsApp", async () => {
    await addIncoming(storage, callMeta, msg("c1", { text: "[Appel vocal] Vous avez du gravier ?", rawType: "call" }));
    const { client } = fakeClaude([{ stop_reason: "end_turn", content: [{ type: "text", text: "Oui, du gravier 15/25." } as Anthropic.Beta.BetaContentBlock] }]);
    const said: string[] = [];
    await processPending(deps(client, { sink: { sendText: async (t) => void said.push(t), sendImage: async () => {} } }));
    expect(said).toEqual(["Oui, du gravier 15/25."]);
    expect(whatsapp.read).toEqual([]);
    expect(whatsapp.sent).toEqual([]);
  });

  it("quand l'équipe a la main, dit au client qu'un conseiller le rappelle", async () => {
    await storage.put("handoffUntil", NOW + 3_600_000);
    await addIncoming(storage, callMeta, msg("c2", { text: "[Appel vocal] Allô ?", rawType: "call" }));
    const { client, requests } = fakeClaude([]);
    const said: string[] = [];
    await processPending(deps(client, { sink: { sendText: async (t) => void said.push(t), sendImage: async () => {} } }));
    expect(said).toEqual([WEB_HANDOFF_REPLY]);
    expect(requests).toHaveLength(0);
  });
});
