/** Ce que Wakil dit en décrochant (appel reçu) ou quand le client décroche (appel passé). */
export function phoneGreeting(assistantName: string, businessName: string, direction: "in" | "out"): string {
  return direction === "out"
    ? `Bonjour, c'est ${assistantName}, l'assistant de ${businessName}. Je vous appelle au sujet de votre demande. Vous avez un instant ?`
    : `Bonjour, ${assistantName}, l'assistant de ${businessName}. Je vous écoute.`;
}
