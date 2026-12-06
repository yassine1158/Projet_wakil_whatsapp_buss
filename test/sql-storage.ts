import { DatabaseSync } from "node:sqlite";

/** ctx.storage.sql d'un Durable Object, sur le SQLite de Node (les BLOB reviennent en ArrayBuffer, comme chez Cloudflare). */
export function sqlStorage() {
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
