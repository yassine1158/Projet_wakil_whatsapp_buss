import { beforeEach, describe, expect, it } from "vitest";
import { handleApi } from "../src/api";
import { createToken } from "../src/auth";
import { invalidateTenants } from "../src/registry";
import { STUDIO_PHRASES } from "../src/studio/phrases";
import type { Env } from "../src/types";

interface Take {
  id: string;
  text: string;
  seconds: number;
  rate: number;
  at: number;
}

/** Le studio en mémoire, avec ce que l'API lui demande. */
function fakeStudio() {
  const takes = new Map<string, Take & { audio: Uint8Array }>();
  const exports = new Map<string, number>();
  return {
    takes,
    async list() {
      return [...takes.values()].map(({ id, text, seconds, at }) => ({ id, text, seconds, at }));
    },
    async save(take: Take, audio: ArrayBuffer) {
      takes.set(take.id, { ...take, audio: new Uint8Array(audio) });
    },
    async audio(id: string) {
      const take = takes.get(id);
      return take ? take.audio.slice().buffer : null;
    },
    async remove(id: string) {
      return takes.delete(id);
    },
    async removeAll() {
      const count = takes.size;
      takes.clear();
      return count;
    },
    async createExport(now: number) {
      const token = "0123456789abcdef0123456789abcdef";
      exports.set(token, now + 3_600_000);
      return { token, expires: now + 3_600_000 };
    },
    async fetch(input: string) {
      const token = new URL(input).pathname.split("/").pop() ?? "";
      return exports.has(token) ? new Response("archive") : new Response("Lien inconnu ou expiré", { status: 404 });
    },
  };
}

/** Un WAV PCM 16 bits de `seconds` secondes de silence. */
function wav({ rate = 22050, channels = 1, seconds = 1 } = {}): Uint8Array {
  const data = Math.round(seconds * rate) * channels * 2;
  const bytes = new Uint8Array(44 + data);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => (bytes[at + i] = c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + data, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true); view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, data, true);
  return bytes;
}

let studio: ReturnType<typeof fakeStudio>;
let env: Env;
let admin: string;
let patron: string;

beforeEach(async () => {
  invalidateTenants();
  studio = fakeStudio();
  env = {
    ADMIN_PASSWORD: "secret",
    INBOX: { idFromName: (n: string) => n, get: () => ({ async listTenants() { return []; } }) },
    STUDIO: { idFromName: (n: string) => n, get: () => studio },
  } as unknown as Env;
  admin = await createToken("secret", { kind: "admin" }, Date.now());
  patron = await createToken("secret", { kind: "tenant", tenantId: "sicar" }, Date.now());
});

function call(method: string, path: string, { token, body }: { token?: string; body?: BodyInit } = {}) {
  const url = new URL(`https://wakil.test/api/${path}`);
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  return handleApi(new Request(url, { method, headers, body }), env, url);
}

const put = (id: string, text: string, audio: Uint8Array, token = admin) =>
  call("PUT", `studio/takes/${id}?text=${encodeURIComponent(text)}`, { token, body: audio });

describe("le studio d'enregistrement, réservé à l'administrateur", () => {
  it("sans session ou pour un patron, la porte reste fermée", async () => {
    expect((await call("GET", "studio")).status).toBe(401);
    expect((await call("GET", "studio", { token: patron })).status).toBe(403);
    expect((await put("tn-0001", "عسلامة", wav(), patron)).status).toBe(403);
  });

  it("donne les phrases et les prises déjà faites, sans le son", async () => {
    await put("tn-0002", "صباح الخير", wav({ seconds: 2 }));
    const data = (await (await call("GET", "studio", { token: admin })).json()) as { phrases: unknown[]; takes: Record<string, unknown>[] };
    expect(data.phrases).toEqual(STUDIO_PHRASES);
    expect(data.takes).toEqual([{ id: "tn-0002", text: "صباح الخير", seconds: 2, at: expect.any(Number) }]);
  });

  it("enregistre une prise avec le texte vraiment dit, la rend à l'écoute, et une nouvelle prise remplace l'ancienne", async () => {
    const first = wav({ seconds: 1 });
    const res = await put("tn-0001", "  عسلامة،\n مرحبا بيك  ", first);
    expect(res.status).toBe(200);
    expect(studio.takes.get("tn-0001")).toMatchObject({ text: "عسلامة، مرحبا بيك", seconds: 1, rate: 22050 });

    const again = wav({ rate: 48000, seconds: 1.5 });
    await put("tn-0001", "عسلامة، مرحبا", again);
    expect(studio.takes.size).toBe(1);
    expect(studio.takes.get("tn-0001")).toMatchObject({ text: "عسلامة، مرحبا", seconds: 1.5, rate: 48000 });

    const listen = await call("GET", "studio/takes/tn-0001", { token: admin });
    expect(listen.headers.get("content-type")).toBe("audio/wav");
    expect(new Uint8Array(await listen.arrayBuffer())).toEqual(again);
  });

  it("refuse une prise abîmée ou trop lourde, une phrase inconnue, un texte vide", async () => {
    const stereo = await put("tn-0001", "عسلامة", wav({ channels: 2 }));
    expect(stereo.status).toBe(400);
    expect(await stereo.json()).toMatchObject({ error: "bad_audio", reason: expect.stringMatching(/mono/) });
    expect((await put("tn-0001", "عسلامة", new Uint8Array(2_000_000))).status).toBe(413);
    expect((await put("tn-9999", "عسلامة", wav())).status).toBe(404);
    expect((await put("tn-0001", "   ", wav())).status).toBe(400);
    expect(studio.takes.size).toBe(0);
  });

  it("supprime une prise, ou toutes (la lectrice peut tout retirer à tout moment)", async () => {
    await put("tn-0001", "عسلامة", wav());
    await put("tn-0002", "صباح الخير", wav());
    expect((await call("DELETE", "studio/takes/tn-0001", { token: admin })).status).toBe(200);
    expect((await call("DELETE", "studio/takes/tn-0001", { token: admin })).status).toBe(404);
    expect(await (await call("DELETE", "studio/takes", { token: admin })).json()).toEqual({ removed: 1 });
    expect(studio.takes.size).toBe(0);
  });

  it("le lien d'export s'ouvre sans session (pour le notebook), pas avec un jeton inconnu", async () => {
    const { url, expires } = (await (await call("POST", "studio/export", { token: admin })).json()) as { url: string; expires: number };
    expect(url).toBe("https://wakil.test/api/studio/export/0123456789abcdef0123456789abcdef");
    expect(expires - Date.now()).toBeGreaterThan(3_500_000);
    const download = await call("GET", "studio/export/0123456789abcdef0123456789abcdef");
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("archive");
    expect((await call("GET", "studio/export/ffffffffffffffffffffffffffffffff")).status).toBe(404);
    expect((await call("GET", "studio/export/pas-un-jeton")).status).toBe(404);
    expect((await call("POST", "studio/export", { token: patron })).status).toBe(403);
  });
});
