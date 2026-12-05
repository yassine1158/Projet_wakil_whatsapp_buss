import type { Env } from "../types";

/**
 * La liaison unique avec le serveur vocal (le PC qui décroche les appels WhatsApp et fabrique la voix de Wakil) :
 * un seul Durable Object, nommé « bridge ». Ce fichier n'importe pas cloudflare:workers, pour rester testable.
 */
export function voiceBridge(env: Env) {
  return env.VOICE_BRIDGE.get(env.VOICE_BRIDGE.idFromName("bridge"));
}
