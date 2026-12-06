// L'archive d'entraînement : un TAR (ustar), envoyé en flux. Pas de CRC à calculer, contrairement au ZIP :
// le Worker ne fait que mettre bout à bout des en-têtes de 512 octets et les prises.

export interface TarEntry {
  name: string;
  data: Uint8Array;
}

const encoder = new TextEncoder();

function field(header: Uint8Array, at: number, length: number, value: string) {
  header.set(encoder.encode(value).subarray(0, length), at);
}

/** Un nombre en octal sur `length - 1` chiffres, suivi d'un octet nul. */
const octal = (n: number, length: number) => `${n.toString(8).padStart(length - 1, "0")}\0`;

/** L'en-tête ustar d'un fichier (nom ASCII de 100 octets au plus). */
export function tarHeader(name: string, size: number, mtime: number): Uint8Array {
  if (!/^[\x20-\x7e]{1,100}$/.test(name)) throw new Error(`Nom de fichier refusé dans l'archive : ${name}`);
  const header = new Uint8Array(512);
  field(header, 0, 100, name);
  field(header, 100, 8, octal(0o644, 8));
  field(header, 108, 8, octal(0, 8));
  field(header, 116, 8, octal(0, 8));
  field(header, 124, 12, octal(size, 12));
  field(header, 136, 12, octal(mtime, 12));
  field(header, 148, 8, "        "); // la somme se calcule avec des espaces à sa place
  field(header, 156, 1, "0");
  field(header, 257, 6, "ustar\0");
  field(header, 263, 2, "00");
  const sum = header.reduce((s, b) => s + b, 0);
  field(header, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return header;
}

/** L'archive, fichier par fichier, sans tout garder en mémoire. */
export function tarStream(entries: AsyncIterable<TarEntry>, mtime = Math.floor(Date.now() / 1000)): ReadableStream<Uint8Array> {
  const iterator = entries[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await iterator.next();
      if (done) {
        controller.enqueue(new Uint8Array(1024)); // fin d'archive : deux blocs vides
        controller.close();
        return;
      }
      controller.enqueue(tarHeader(value.name, value.data.length, mtime));
      controller.enqueue(value.data);
      const pad = (512 - (value.data.length % 512)) % 512;
      if (pad) controller.enqueue(new Uint8Array(pad));
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

/** Une ligne de metadata.csv (format LJSpeech, lu par l'entraînement de Piper) : « id|texte ». */
export function metadataLine(id: string, text: string): string {
  return `${id}|${text.replace(/[|\r\n]+/g, " ").replace(/\s+/g, " ").trim()}`;
}
