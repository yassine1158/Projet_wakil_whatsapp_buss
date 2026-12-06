import { DurableObject } from "cloudflare:workers";
import type { Env } from "../types";
import { metadataLine, tarStream, type TarEntry } from "./tar";

/** Une prise : le texte vraiment dit, sa durée et sa fréquence (le son est rangé à côté). */
export type StudioTake = { id: string; text: string; seconds: number; rate: number; at: number };
export type StudioTakeSummary = { id: string; text: string; seconds: number; at: number };

/** Un lien d'export vaut une heure : le temps pour le notebook de tout télécharger. */
const EXPORT_MS = 3_600_000;

/**
 * Le studio d'enregistrement de la voix tunisienne (une seule instance, "studio") : une ligne SQLite par prise, son
 * compris (moins de 2 Mo par ligne), et les liens d'export que lit le notebook d'entraînement.
 */
export class StudioDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS takes (
        id TEXT PRIMARY KEY, text TEXT NOT NULL, audio BLOB NOT NULL, seconds REAL NOT NULL, rate INTEGER NOT NULL, at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS exports (token TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    `);
  }

  list(): StudioTakeSummary[] {
    return this.sql.exec<StudioTakeSummary>("SELECT id, text, seconds, at FROM takes ORDER BY id").toArray();
  }

  /** Une nouvelle prise de la même phrase remplace l'ancienne. */
  save(take: StudioTake, audio: ArrayBuffer): void {
    this.sql.exec(
      `INSERT INTO takes (id, text, audio, seconds, rate, at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET text = excluded.text, audio = excluded.audio, seconds = excluded.seconds,
         rate = excluded.rate, at = excluded.at`,
      take.id, take.text, audio, take.seconds, take.rate, take.at,
    );
  }

  audio(id: string): ArrayBuffer | null {
    return this.sql.exec<{ audio: ArrayBuffer }>("SELECT audio FROM takes WHERE id = ?", id).toArray()[0]?.audio ?? null;
  }

  remove(id: string): boolean {
    const found = this.sql.exec("SELECT 1 FROM takes WHERE id = ?", id).toArray().length > 0;
    if (found) this.sql.exec("DELETE FROM takes WHERE id = ?", id);
    return found;
  }

  removeAll(): number {
    const { n } = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM takes").one();
    this.sql.exec("DELETE FROM takes");
    return n;
  }

  createExport(now: number): { token: string; expires: number } {
    const token = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const expires = now + EXPORT_MS;
    this.sql.exec("DELETE FROM exports WHERE expires <= ?", now);
    this.sql.exec("INSERT INTO exports (token, expires) VALUES (?, ?)", token, expires);
    return { token, expires };
  }

  /** GET /export/<jeton> : l'archive (wavs/<id>.wav puis metadata.csv), lue prise par prise pendant l'envoi. */
  async fetch(request: Request): Promise<Response> {
    const token = new URL(request.url).pathname.match(/^\/export\/([0-9a-f]{32})$/)?.[1];
    const valid = !!token && this.sql.exec("SELECT 1 FROM exports WHERE token = ? AND expires > ?", token, Date.now()).toArray().length > 0;
    if (!valid) return new Response("Lien inconnu ou expiré", { status: 404 });
    return new Response(tarStream(this.entries()), {
      headers: {
        "content-type": "application/x-tar",
        "content-disposition": 'attachment; filename="wakil-voix-tn.tar"',
        "cache-control": "no-store",
      },
    });
  }

  private async *entries(): AsyncGenerator<TarEntry> {
    const ids = this.sql.exec<{ id: string }>("SELECT id FROM takes ORDER BY id").toArray().map((row) => row.id);
    const lines: string[] = [];
    for (const id of ids) {
      const row = this.sql.exec<{ text: string; audio: ArrayBuffer }>("SELECT text, audio FROM takes WHERE id = ?", id).toArray()[0];
      if (!row) continue; // retirée pendant l'envoi
      lines.push(metadataLine(id, row.text));
      yield { name: `wavs/${id}.wav`, data: new Uint8Array(row.audio) };
    }
    yield { name: "metadata.csv", data: new TextEncoder().encode(lines.map((line) => `${line}\n`).join("")) };
  }
}
