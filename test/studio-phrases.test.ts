import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { STUDIO_PHRASES } from "../src/studio/phrases";

const words = (text: string) => text.split(/\s+/).filter((w) => /\p{Script=Arabic}/u.test(w));

describe("les phrases du studio : la darija que la voix tunisienne apprendra", () => {
  it("environ 1 000 phrases, numérotées tn-0001, tn-0002… sans trou", () => {
    expect(STUDIO_PHRASES.length).toBeGreaterThanOrEqual(950);
    expect(STUDIO_PHRASES.length).toBeLessThanOrEqual(1100);
    STUDIO_PHRASES.forEach((p, i) => expect(p.id).toBe(`tn-${String(i + 1).padStart(4, "0")}`));
  });

  it("de 3 à 15 mots, toutes différentes", () => {
    for (const p of STUDIO_PHRASES) {
      const n = words(p.text).length;
      expect(n, p.text).toBeGreaterThanOrEqual(3);
      expect(n, p.text).toBeLessThanOrEqual(15);
    }
    expect(new Set(STUDIO_PHRASES.map((p) => p.text)).size).toBe(STUDIO_PHRASES.length);
  });

  it("en lettres arabes seulement : ni lettres latines, ni chiffres (les nombres en toutes lettres)", () => {
    for (const p of STUDIO_PHRASES) {
      expect(p.text, p.text).not.toMatch(/[A-Za-z0-9٠-٩۰-۹]/);
      expect(p.text, p.text).toMatch(/^[؀-ۿ\s،؟!.]+$/);
      expect(p.text, p.text).toBe(p.text.trim().replace(/\s+/g, " "));
    }
  });

  it("couvre les prix en dinars et millimes, les villes, les jours, les mois et les mots français de tous les jours", () => {
    const all = STUDIO_PHRASES.map((p) => p.text).join(" ");
    for (const word of ["دينار", "مليم", "صفاقس", "سوسة", "القيروان", "بنزرت", "قابس", "جربة", "الاثنين", "الأحد", "جانفي", "ديسمبر", "كوموند", "فاكتورة", "عسلامة", "بالسلامة"]) {
      expect(all, word).toContain(word);
    }
  });

  it("ne change jamais une phrase déjà numérotée : les prises du studio y renvoient (on n'ajoute qu'à la fin)", () => {
    const frozen = STUDIO_PHRASES.slice(0, FROZEN_COUNT).map((p) => `${p.id}|${p.text}`).join("\n");
    expect(createHash("sha256").update(frozen).digest("hex")).toBe(FROZEN_SHA256);
  });
});

/**
 * Les phrases figées le jour où le studio a ouvert (6 décembre 2026). Tant qu'aucune prise n'est enregistrée, on peut
 * encore corriger une phrase (et cette empreinte) ; ensuite, plus jamais : la lectrice corrige le texte de sa prise.
 */
const FROZEN_COUNT = 1012;
const FROZEN_SHA256 = "a0b83941ba3aa535e1469da68736c99b8e7e25863206964dd2ca1351b2622d5d";
