import type { Language, Tenant } from "./types";

/** Indicatif de la Tunisie. */
const TUNISIA = "216";

/**
 * Langue des clients d'une entreprise : son réglage dans l'application, sinon la darija (« tn ») pour une entreprise
 * en Tunisie (fuseau, indicatif ou numéro du patron), le français ailleurs.
 */
export function tenantLanguage(tenant: Pick<Tenant, "timezone" | "ownerPhone" | "defaultCountryCode" | "language">): Language {
  if (tenant.language) return tenant.language;
  // Une fiche ancienne peut ne pas avoir de numéro du patron.
  const tunisia = tenant.timezone === "Africa/Tunis" || tenant.defaultCountryCode === TUNISIA || !!tenant.ownerPhone?.startsWith(TUNISIA);
  return tunisia ? "tn" : "fr";
}
