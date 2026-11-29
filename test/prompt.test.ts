import { describe, expect, it } from "vitest";
import { buildSystemPrompt, buildTurnContext } from "../src/prompt";
import type { Catalog, ConversationMeta, Tenant } from "../src/types";

const tenant = { id: "t", businessName: "Boutique", assistantName: "Wakil", timezone: "Africa/Abidjan" } as unknown as Tenant;
const catalog = { products: [], info: { faq: [] } } as unknown as Catalog;

describe("dates", () => {
  it("le prompt interdit de proposer une date déjà passée, sur les deux canaux", () => {
    for (const channel of ["whatsapp", "web"] as const) {
      const prompt = buildSystemPrompt(tenant, catalog, channel);
      expect(prompt).toContain("ne propose, ne confirme et n'enregistre jamais une date passée");
      expect(prompt).toContain("l'équipe annoncera bientôt les prochaines");
    }
  });

  it("chaque message du client arrive avec la date du jour, à l'heure de l'entreprise", () => {
    const meta = { channel: "whatsapp", customerPhone: "2250700000000" } as unknown as ConversationMeta;
    const context = buildTurnContext(tenant, meta, Date.UTC(2026, 10, 29, 10, 0));
    expect(context).toContain("dimanche 29 novembre 2026");
  });
});
