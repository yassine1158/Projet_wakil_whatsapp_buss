// Les quelques fonctions de Node dont les tests du studio se servent (le projet n'embarque que les types des Workers).
declare module "node:child_process" {
  export function spawnSync(command: string, args: string[], options: { cwd: string; encoding: "utf8" }): { status: number | null; stderr: string; error?: Error };
}
declare module "node:fs" {
  export function mkdtempSync(prefix: string): string;
  export function readFileSync(path: string): Uint8Array;
  export function writeFileSync(path: string, data: Uint8Array): void;
  export function rmSync(path: string, options: { recursive: boolean; force: boolean }): void;
}
declare module "node:os" {
  export function tmpdir(): string;
}
declare module "node:path" {
  export function join(...parts: string[]): string;
}
declare module "node:crypto" {
  export function createHash(algorithm: "sha256"): { update(data: string): { digest(encoding: "hex"): string } };
}
declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[]; run(...params: unknown[]): unknown };
  }
}
