import type { Env } from "../types";
import { STUDIO_PHRASES } from "./phrases";
import { MAX_TAKE_BYTES, parseWav } from "./wav";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const PHRASE_IDS = new Set(STUDIO_PHRASES.map((p) => p.id));
const TOKEN_RE = /^[0-9a-f]{32}$/;

const studio = (env: Env) => env.STUDIO.get(env.STUDIO.idFromName("studio"));

/** GET /api/studio/export/<jeton> : sans session (le notebook n'en a pas), le jeton d'une heure suffit. */
export function studioExport(env: Env, token: string): Promise<Response> | Response {
  if (!TOKEN_RE.test(token)) return new Response("Lien inconnu ou expiré", { status: 404 });
  return studio(env).fetch(`https://studio/export/${token}`);
}

/** /api/studio/… pour l'administrateur : les phrases, les prises, et le lien d'export. */
export async function handleStudio(request: Request, env: Env, url: URL, route: string[]): Promise<Response> {
  const stub = studio(env);
  const [what = "", id = ""] = route;

  switch (`${request.method} ${what}${id ? " :id" : ""}`) {
    case "GET ":
      return json({ phrases: STUDIO_PHRASES, takes: await stub.list() });

    case "PUT takes :id": {
      if (!PHRASE_IDS.has(id)) return json({ error: "unknown_phrase" }, 404);
      const text = (url.searchParams.get("text") ?? "").replace(/\s+/g, " ").trim();
      if (!text) return json({ error: "empty_text" }, 400);
      if (Number(request.headers.get("content-length") ?? 0) > MAX_TAKE_BYTES) return json({ error: "too_large" }, 413);
      const audio = await request.arrayBuffer();
      if (audio.byteLength > MAX_TAKE_BYTES) return json({ error: "too_large" }, 413);
      let info;
      try {
        info = parseWav(new Uint8Array(audio));
      } catch (err) {
        return json({ error: "bad_audio", reason: (err as Error).message }, 400);
      }
      const take = { id, text, seconds: info.seconds, rate: info.sampleRate, at: Date.now() };
      await stub.save(take, audio);
      return json({ id, text, seconds: take.seconds, at: take.at });
    }

    case "GET takes :id": {
      const audio = await stub.audio(id);
      if (!audio) return json({ error: "not_found" }, 404);
      return new Response(audio, { headers: { "content-type": "audio/wav", "cache-control": "no-store" } });
    }

    case "DELETE takes :id":
      return (await stub.remove(id)) ? json({ removed: 1 }) : json({ error: "not_found" }, 404);

    case "DELETE takes":
      return json({ removed: await stub.removeAll() });

    case "POST export": {
      const { token, expires } = await stub.createExport(Date.now());
      return json({ url: `${url.origin}/api/studio/export/${token}`, expires });
    }
  }
  return json({ error: "not_found" }, 404);
}
