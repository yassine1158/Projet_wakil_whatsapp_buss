import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));
const { StudioDO } = await import("../src/studio/studio-do");

/** ctx.storage.sql d'un Durable Object, sur le SQLite de Node (les BLOB reviennent en ArrayBuffer, comme chez Cloudflare). */
function sqlStorage() {
  const db = new DatabaseSync(":memory:");
  const toSql = (v: unknown) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v);
  const fromSql = (row: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? v.slice().buffer : v]));
  return {
    exec(query: string, ...params: unknown[]) {
      let rows: Record<string, unknown>[] = [];
      if (!params.length && query.trim().replace(/;\s*$/, "").includes(";")) db.exec(query);
      else if (/^\s*SELECT/i.test(query)) rows = db.prepare(query).all(...params.map(toSql)).map(fromSql);
      else db.prepare(query).run(...params.map(toSql));
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) throw new Error("une ligne attendue");
          return rows[0];
        },
      };
    },
  };
}

const newStudio = () => new StudioDO({ storage: { sql: sqlStorage() } } as never, {} as never);
const take = (id: string, text: string, at = 1) => ({ id, text, seconds: 1, rate: 22050, at });
const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill).buffer;

/** Les fichiers d'une archive TAR, dans l'ordre (le format lui-même est vérifié avec tar dans studio-formats). */
function untar(tar: Uint8Array) {
  const files: { name: string; data: Uint8Array }[] = [];
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const name = new TextDecoder().decode(tar.subarray(at, at + 100)).replace(/\0.*$/s, "");
    const size = parseInt(new TextDecoder().decode(tar.subarray(at + 124, at + 135)), 8);
    files.push({ name, data: tar.slice(at + 512, at + 512 + size) });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

describe("le Durable Object du studio, sur un vrai SQLite", () => {
  it("garde chaque prise avec son son, octet pour octet ; la nouvelle prise remplace l'ancienne", () => {
    const studio = newStudio();
    studio.save(take("tn-0002", "صباح الخير"), bytes(1000, 2));
    studio.save(take("tn-0001", "عسلامة"), bytes(1_900_000, 1));
    studio.save(take("tn-0001", "عسلامة، مرحبا", 5), bytes(800, 9));
    expect(studio.list()).toEqual([
      { id: "tn-0001", text: "عسلامة، مرحبا", seconds: 1, at: 5 },
      { id: "tn-0002", text: "صباح الخير", seconds: 1, at: 1 },
    ]);
    expect(new Uint8Array(studio.audio("tn-0001")!)).toEqual(new Uint8Array(bytes(800, 9)));
    expect(studio.audio("tn-0009")).toBeNull();
  });

  it("retire une prise, puis toutes, en disant combien", () => {
    const studio = newStudio();
    studio.save(take("tn-0001", "عسلامة"), bytes(10, 1));
    studio.save(take("tn-0002", "صباح الخير"), bytes(10, 2));
    studio.save(take("tn-0003", "مساء الخير"), bytes(10, 3));
    expect(studio.remove("tn-0001")).toBe(true);
    expect(studio.remove("tn-0001")).toBe(false);
    expect(studio.removeAll()).toBe(2);
    expect(studio.list()).toEqual([]);
  });

  it("le lien d'export donne wavs/<id>.wav puis metadata.csv, une heure durant, pas après", async () => {
    const studio = newStudio();
    studio.save(take("tn-0002", "صباح|الخير"), bytes(700, 2));
    studio.save(take("tn-0001", "عسلامة"), bytes(512, 1));
    const { token, expires } = studio.createExport(Date.now());
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(expires - Date.now()).toBeGreaterThan(3_590_000);

    const res = await studio.fetch(new Request(`https://studio/export/${token}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-tar");
    const files = untar(new Uint8Array(await res.arrayBuffer()));
    expect(files.map((f) => f.name)).toEqual(["wavs/tn-0001.wav", "wavs/tn-0002.wav", "metadata.csv"]);
    expect(files[1].data).toEqual(new Uint8Array(bytes(700, 2)));
    expect(new TextDecoder().decode(files[2].data)).toBe("tn-0001|عسلامة\ntn-0002|صباح الخير\n");

    const old = studio.createExport(Date.now() - 2 * 3_600_000);
    expect((await studio.fetch(new Request(`https://studio/export/${old.token}`))).status).toBe(404);
    expect((await studio.fetch(new Request(`https://studio/export/${"0".repeat(32)}`))).status).toBe(404);
  });
});
