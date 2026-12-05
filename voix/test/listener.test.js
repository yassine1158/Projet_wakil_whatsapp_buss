// L'oreille du PC, seule : ce qui part vers Wakil pendant et juste après sa voix, et quand le client lui coupe la parole.
// Les voix sont simulées trame par trame avec les niveaux relevés sur de vraies phrases (fixtures/niveaux.json).
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Downsampler, RTC_FRAME, RTC_RATE } from "../src/audio.js";
import { CallerListener } from "../src/listener.js";

const LEVELS = JSON.parse(readFileSync(new URL("./fixtures/niveaux.json", import.meta.url), "utf8"));
/** « Trois cents sacs de ciment, s'il vous plaît. » : 1,86 s. */
const CLIENT = LEVELS.client.niveaux;
/** « Très bien. Combien de sacs voulez-vous ? Je peux aussi vous les livrer demain matin. » : 4,01 s. */
const WAKIL = LEVELS.wakil.niveaux;
const WAKIL_MS = WAKIL.length * 10;
/** Des mots courts : « Allô ? » (0,38 s) et « Oui. » (0,26 s). */
const ALLO = LEVELS.allo.niveaux;
const OUI = LEVELS.oui.niveaux;
/** Niveau (0 à 1) d'un son à `db` dBFS. */
const dbfs = (db) => 10 ** (db / 20);
const chunkAt = (ms) => Math.floor(ms / 100);

/**
 * Un appel simulé, trame de 10 ms après trame de 10 ms. Wakil parle (à -20 dBFS, niveaux `wakilLevels`) de `listenMs` jusqu'à `listenMs + wakilMs`,
 * sauf si le client lui coupe la parole. Le client dit sa phrase à partir de `clientMs`. Son téléphone peut renvoyer
 * un écho de la voix de Wakil, retardé de `echoDelayMs`. Un léger bruit de fond est toujours là.
 */
function call({ clientDb = null, clientMs = 0, clientLevels = CLIENT, wakilLevels = WAKIL, wakilMs = wakilLevels.length * 10, listenMs = 0, echoDb = null, echoDelayMs = 250, noiseDb = -60 }) {
  const sent = [];
  const sentAt = [];
  let interruptedAt = null;
  let t = 0;
  const listener = new CallerListener({ send: (chunk) => (sent.push(chunk), sentAt.push(t)), interrupt: () => (interruptedAt ??= t) });
  const reference = new Downsampler(); // les mêmes paquets, pour savoir de quel moment vient chaque paquet envoyé
  const all = [];
  /** La voix de Wakil joue à l'instant `ms` (silences entre ses mots compris). */
  const playing = (ms) => ms >= listenMs && ms < Math.min(listenMs + wakilMs, interruptedAt ?? Infinity);
  /** Ce que Wakil fait entendre à l'instant `ms` (niveau relatif), ou 0. */
  const played = (ms) => (playing(ms) ? wakilLevels[Math.floor((ms - listenMs) / 10) % wakilLevels.length] : 0);
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * Math.sqrt(3) * dbfs(noiseDb) * 32768;
  const total = Math.max(listenMs + wakilMs, clientMs + clientLevels.length * 10) + 1500;
  for (let n = 0; t < total; t += 10, n += RTC_FRAME) {
    const frame = new Int16Array(RTC_FRAME);
    const k = (t - clientMs) / 10;
    const client = clientDb !== null && k >= 0 && k < clientLevels.length ? clientLevels[k] * dbfs(clientDb) : 0;
    const echo = echoDb !== null ? played(t - echoDelayMs) * dbfs(echoDb) : 0;
    for (let i = 0; i < RTC_FRAME; i++) {
      const s = 32768 * Math.SQRT2 * (client * Math.sin((2 * Math.PI * 250 * (n + i)) / RTC_RATE) + echo * Math.sin((2 * Math.PI * 400 * (n + i)) / RTC_RATE));
      frame[i] = Math.max(-32768, Math.min(32767, Math.round(s + noise())));
    }
    for (const chunk of reference.push(frame, RTC_RATE)) all.push(chunk);
    listener.push(frame, RTC_RATE, playing(t), played(t) * dbfs(-20));
  }
  const key = (c) => `${c.subarray(0, 32)}|${c.subarray(-8)}`;
  const index = new Map(all.map((c, i) => [key(c), i]));
  return { sent: sent.map((c) => index.get(key(c))), sentAt, interruptedAt };
}

/** Les paquets qui contiennent la phrase du client, quand elle commence à `fromMs`. */
const speech = (fromMs, levels = CLIENT) => {
  const out = [];
  for (let i = chunkAt(fromMs); i <= chunkAt(fromMs + levels.length * 10 - 1); i++) out.push(i);
  return out;
};
/** Ce qui manque de la phrase du client, en ms depuis le début de l'appel. */
const missing = (result, expected) => expected.filter((i) => !result.sent.includes(i)).map((i) => `${i * 100} ms`);
const inOrder = (result) => {
  assert.deepEqual(result.sent, [...result.sent].sort((a, b) => a - b), "paquets dans le désordre");
  assert.equal(new Set(result.sent).size, result.sent.length, "paquet envoyé deux fois");
};

describe("l'oreille du PC", () => {
  it("transmet aussitôt le son du client quand Wakil se tait", () => {
    const result = call({ clientDb: -26, clientMs: 500, wakilMs: 0 });
    assert.deepEqual(result.sent, result.sent.map((_, i) => i));
    // Chaque paquet de 100 ms part dès sa dernière trame reçue.
    result.sentAt.forEach((t, i) => assert.equal(t, i * 100 + 90));
  });

  it("garde le début de la phrase quand le client parle juste avant la fin de la voix de Wakil", () => {
    // « trois » était perdu : ce qui arrivait pendant la voix de Wakil était jeté quand elle s'arrêtait.
    const result = call({ clientDb: -26, clientMs: WAKIL_MS - 300 });
    assert.deepEqual(missing(result, speech(WAKIL_MS - 300)), []);
    inOrder(result);
  });

  it("garde la phrase d'un client qui parle doucement pendant la fin de la voix de Wakil", () => {
    const result = call({ clientDb: -34, clientMs: WAKIL_MS - 1500 });
    assert.deepEqual(missing(result, speech(WAKIL_MS - 1500)), []);
    inOrder(result);
  });

  it("se laisse couper la parole par un client qui parle à voix normale, et lui transmet sa phrase entière", () => {
    const result = call({ clientDb: -26, clientMs: 1000, wakilMs: 8000 });
    assert.notEqual(result.interruptedAt, null, "Wakil ne s'est pas tu");
    // Au bout de 0,8 s de parole (moins, c'est un mot glissé : voir plus bas), et sans attendre la fin de la phrase.
    assert.ok(result.interruptedAt - 1000 <= 1200, `Wakil s'est tu ${result.interruptedAt - 1000} ms après le début du client`);
    assert.deepEqual(missing(result, speech(1000)), []);
    inOrder(result);
  });

  it("se laisse couper la parole par un client qui commence à parler peu après Wakil, même quand rien d'autre ne varie", () => {
    // Le début du client suit celui de Wakil du retard qu'aurait un écho : ce n'est pas une preuve d'écho.
    // Ici, les deux voix sont des sons continus (comme dans les tests de bout en bout) : leurs débuts sont tout ce qui varie.
    const wakilLevels = [...Array(18).fill(0), ...Array(600).fill(1)]; // la voix du PC commence par 180 ms de silence
    for (const clientMs of [200, 400, 700]) {
      const result = call({ clientDb: -20, clientMs, clientLevels: Array(300).fill(1), wakilLevels });
      assert.notEqual(result.interruptedAt, null, `client à ${clientMs} ms : Wakil ne s'est pas tu`);
      assert.ok(result.interruptedAt - clientMs <= 1200, `client à ${clientMs} ms : Wakil s'est tu ${result.interruptedAt - clientMs} ms après`);
    }
  });

  it("laisse Wakil finir quand le client glisse un mot court pendant qu'il parle, même fort", () => {
    // « Allô ? » d'un client qui décroche pendant l'accueil, « Oui. » pendant une réponse : ce n'est pas une coupure de parole.
    for (const [word, clientLevels] of [["Allô ?", ALLO], ["Oui.", OUI]]) {
      for (const clientMs of [200, 1000]) {
        for (const clientDb of [-26, -22, -18]) {
          const result = call({ clientDb, clientMs, clientLevels });
          const where = `« ${word} » à ${clientDb} dBFS, ${clientMs} ms après le début de la voix de Wakil`;
          assert.equal(result.interruptedAt, null, `${where} : Wakil coupé`);
          // Wakil va au bout de ce qu'il dit : le mot glissé n'appelle pas de réponse, il n'est pas envoyé.
          assert.deepEqual(result.sent.filter((i) => i < chunkAt(WAKIL_MS)), [], `${where} : mot envoyé`);
        }
      }
    }
  });

  it("n'envoie pas à Wakil l'écho de sa propre voix, même fort, ni pendant qu'il parle ni juste après", () => {
    // Sinon Wakil se répondrait à lui-même (téléphone en haut-parleur, annulation d'écho ratée).
    // À -27 dBFS, l'écho est assez fort pour couper la parole s'il était pris pour le client.
    for (const echoDb of [-33, -27]) {
      for (const echoDelayMs of [150, 400]) {
        const result = call({ echoDb, echoDelayMs });
        assert.equal(result.interruptedAt, null, `coupé par son propre écho (${echoDb} dBFS, ${echoDelayMs} ms)`);
        assert.deepEqual(result.sent.filter((i) => i < chunkAt(WAKIL_MS + 500)), [], `écho envoyé (${echoDb} dBFS, ${echoDelayMs} ms)`);
      }
    }
  });

  it("entend le client qui parle par-dessus l'écho de Wakil", () => {
    const result = call({ clientDb: -26, clientMs: WAKIL_MS - 300, echoDb: -36 });
    assert.deepEqual(missing(result, speech(WAKIL_MS - 300)), []);
    inOrder(result);
  });

  it("ne coupe pas la parole et n'envoie rien pour le bruit d'un endroit animé", () => {
    const result = call({ noiseDb: -33, listenMs: 2000 });
    assert.equal(result.interruptedAt, null);
    assert.deepEqual(result.sent.filter((i) => i >= chunkAt(2000) && i < chunkAt(2000 + WAKIL_MS + 500)), []);
  });
});
