import { describe, expect, it, vi } from "vitest";
import type { ConversationRow } from "../src/inbox-types";
import type { OrderRow } from "../src/inbox-types";
import { sqlStorage } from "./sql-storage";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));
const { InboxDO } = await import("../src/inbox-do");

const DAY = 86_400_000;
const TO = Date.now() + DAY;
const FROM = TO - 7 * DAY;
const newInbox = () => new InboxDO({ storage: { sql: sqlStorage() } } as never, {} as never);
const row = (key: string, at: number, extra: Partial<ConversationRow> = {}): ConversationRow => ({
  key, tenant: "sicar", channel: "whatsapp", customerId: key, name: null, phone: null,
  lastText: "…", lastFrom: "wakil", lastAt: at, status: "wakil", test: false, ...extra,
});
const order = (reference: string, createdAt: number): OrderRow => ({
  reference, createdAt, channel: "whatsapp", customerPhone: "216", customerName: "K", fulfilment: "livraison",
  items: [{ productId: "p", productName: "P", quantity: 1, unit: "u" }], tenant: "sicar", conversationKey: "a", status: "nouvelle",
});

describe("les chiffres de la page Résultats, sur un vrai SQLite", () => {
  it("compte ce que Wakil a géré seul, les passages à l'équipe, les commandes et le temps de réponse de la période", async () => {
    const inbox = newInbox();
    await inbox.touchConversation(row("a", FROM + DAY), { responseMs: 2000 });
    await inbox.touchConversation(row("a", FROM + 2 * DAY), { responseMs: 4000 }); // a : Wakil seul
    await inbox.touchConversation(row("b", FROM + 3 * DAY), { responseMs: 10_000 });
    await inbox.touchConversation(row("b", FROM + 3 * DAY + 60_000, { status: "equipe" }), { responseMs: 6000, handoff: true }); // b : passée au patron
    await inbox.touchConversation(row("c", FROM + 4 * DAY), { responseMs: 1000 });
    await inbox.touchConversation(row("c", FROM + 4 * DAY + 60_000, { lastFrom: "equipe", status: "equipe" })); // c : l'équipe répond
    await inbox.touchConversation(row("f", FROM + 5 * DAY, { lastFrom: "client" }));
    await inbox.setConversationStatus("f", "equipe", FROM + 5 * DAY + 60_000); // f : l'équipe met Wakil en pause
    await inbox.touchConversation(row("d", FROM + DAY, { test: true }), { responseMs: 99_000 }); // essai dans l'application
    await inbox.touchConversation(row("e", FROM - 2 * DAY), { responseMs: 50_000 }); // avant la période
    await inbox.touchConversation(row("g", FROM + DAY, { tenant: "sana" }), { responseMs: 70_000 }); // autre entreprise

    for (const [ref, at] of [["o1", FROM + DAY], ["o2", FROM + 2 * DAY], ["o3", FROM + 3 * DAY], ["o4", FROM - DAY]] as const) await inbox.addOrder(order(ref, at));
    await inbox.setOrderStatus("o2", "livree");
    await inbox.setOrderStatus("o3", "annulee");

    expect(await inbox.results("sicar", FROM, TO)).toEqual({
      from: FROM,
      to: TO,
      since: FROM - 2 * DAY,
      conversations: 4,
      wakilAlone: 1,
      handoffs: 1,
      teamTookOver: 2,
      orders: { count: 2, confirmed: 1 },
      response: { count: 5, medianMs: 4000, p90Ms: 10_000 },
    });
  });

  it("sans rien de noté, rien d'inventé", async () => {
    const inbox = newInbox();
    await inbox.touchConversation(row("a", FROM + DAY, { lastFrom: "client" }));
    expect(await inbox.results("sicar", FROM, TO)).toEqual({
      from: FROM, to: TO, since: null, conversations: 0, wakilAlone: 0, handoffs: 0, teamTookOver: 0,
      orders: { count: 0, confirmed: 0 }, response: null,
    });
  });
});
