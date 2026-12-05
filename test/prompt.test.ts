import { describe, expect, it } from "vitest";
import { buildSystemPrompt, buildTurnContext } from "../src/prompt";
import { OTHER_EAR } from "../src/call/stt";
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

describe("darja et arabe", () => {
  it("à l'écrit, répond en darija dans la même écriture que le client, et en arabe standard à qui l'écrit", () => {
    for (const channel of ["whatsapp", "web"] as const) {
      const prompt = buildSystemPrompt(tenant, catalog, channel);
      expect(prompt).toContain("Si le client écrit en darija tunisienne, réponds en darija tunisienne");
      expect(prompt).toContain("en lettres arabes s'il écrit en lettres arabes, en arabizi");
      expect(prompt).toContain("S'il écrit en arabe standard, réponds en arabe standard simple");
    }
  });

  it("au téléphone, chez une entreprise en Tunisie, comprend la darija transcrite ; la réponse reste en français, la seule langue de la voix", () => {
    const tunisian = { ...tenant, timezone: "Africa/Tunis" } as Tenant;
    for (const channel of ["whatsapp", "web"] as const) {
      const prompt = buildSystemPrompt(tunisian, catalog, channel);
      expect(prompt).toContain("comprends-la comme un Tunisien");
      expect(prompt).toContain("réponds toujours en français");
      expect(prompt).toContain(`« ${OTHER_EAR.trim()} »`);
      expect(buildSystemPrompt(tenant, catalog, channel)).not.toContain(OTHER_EAR.trim());
      expect(buildSystemPrompt(tenant, catalog, channel)).not.toContain("comme un Tunisien");
    }
  });
});
