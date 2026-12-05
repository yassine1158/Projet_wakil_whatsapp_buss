import { describe, expect, it } from "vitest";
import { parseTenantInput } from "../src/companies";
import { tenantLanguage } from "../src/language";
import type { Tenant } from "../src/types";

describe("la langue des clients d'une entreprise", () => {
  it("automatique : la darija pour une entreprise en Tunisie (fuseau, indicatif ou numéro du patron), le français ailleurs", () => {
    expect(tenantLanguage({ timezone: "Africa/Tunis", ownerPhone: "" })).toBe("tn");
    expect(tenantLanguage({ timezone: "Africa/Abidjan", ownerPhone: "", defaultCountryCode: "216" })).toBe("tn");
    expect(tenantLanguage({ timezone: "Africa/Abidjan", ownerPhone: "21600000000" })).toBe("tn");
    expect(tenantLanguage({ timezone: "Africa/Abidjan", ownerPhone: "2250700000000", defaultCountryCode: "225" })).toBe("fr");
    expect(tenantLanguage({ timezone: "Europe/Paris", ownerPhone: "" })).toBe("fr");
  });

  it("le réglage choisi dans l'application l'emporte", () => {
    expect(tenantLanguage({ timezone: "Africa/Tunis", ownerPhone: "21600000000", language: "fr" })).toBe("fr");
    expect(tenantLanguage({ timezone: "Africa/Abidjan", ownerPhone: "2250700000000", language: "tn" })).toBe("tn");
  });

  it("la fiche de l'entreprise garde le réglage ; « automatique » ou une valeur inconnue ne sont pas enregistrés", () => {
    const company = { id: "acme", businessName: "Acme", catalog: { products: [] } };
    expect((parseTenantInput({ ...company, language: "tn" }) as Tenant).language).toBe("tn");
    expect((parseTenantInput({ ...company, language: "fr" }) as Tenant).language).toBe("fr");
    expect((parseTenantInput({ ...company, language: "" }) as Tenant).language).toBeUndefined();
    expect((parseTenantInput({ ...company, language: "en" }) as Tenant).language).toBeUndefined();
    expect("language" in (parseTenantInput(company) as Tenant)).toBe(false);
  });
});
