import { describe, expect, it } from "vitest";
import { binaryMessage, CALL_SAMPLE_RATE, pcm16ToWav, rms } from "../src/call/audio";
import { Endpointer } from "../src/call/endpointer";
import { speechChunks } from "../src/call/chunks";
import { CallSession, type CallDeps, type ServerMessage } from "../src/call/session";

const FRAME = CALL_SAMPLE_RATE / 50; // 20 ms

/** `ms` millisecondes de son : une voix simulée (sinus fort) ou un bruit de fond faible. */
function tone(ms: number, amplitude = 6000): Int16Array {
  const n = (CALL_SAMPLE_RATE * ms) / 1000;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(amplitude * Math.sin((2 * Math.PI * 220 * i) / CALL_SAMPLE_RATE));
  return out;
}
const quiet = (ms: number) => tone(ms, 40);

/** Envoie le son par paquets de 100 ms, comme le navigateur. */
function feed(target: { audio?: (c: Int16Array) => void; push?: (c: Int16Array) => unknown }, samples: Int16Array) {
  const step = CALL_SAMPLE_RATE / 10;
  const events: unknown[] = [];
  for (let i = 0; i < samples.length; i += step) {
    const chunk = samples.subarray(i, i + step);
    if (target.push) events.push(...(target.push(chunk) as unknown[]));
    else target.audio!(chunk);
  }
  return events;
}

const concat = (...parts: Int16Array[]) => {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
};

/** Niveau efficace d'un son à `db` dBFS. */
const dbfs = (db: number) => 32768 * 10 ** (db / 20);

/**
 * « Trois cents sacs. » dit par la voix du PC : niveau relevé toutes les 20 ms (1 = niveau moyen de la parole).
 * Les syllabes et les creux entre elles sont ceux d'une vraie voix, pas ceux d'un sinus continu.
 */
const TROIS_CENTS_SACS = [
  0.167, 0.284, 0.236, 0.162, 0.176, 1.345, 3.087, 1.382, 2.389, 1.35, 0.414, 0.521, 0.388, 0.32, 0.228, 0.989,
  1.113, 1.093, 0.976, 0.6, 0.34, 0.355, 0.301, 0.273, 0.16, 0.69, 1.146, 1.382, 1.135, 0.831, 0.579, 0.246,
];

/** Une phrase aux niveaux relevés, dite à `db` dBFS. */
function spoken(levels: number[], db: number): Int16Array {
  const out = new Int16Array(levels.length * FRAME);
  for (let i = 0; i < out.length; i++) {
    const amplitude = levels[Math.floor(i / FRAME)] * dbfs(db) * Math.SQRT2;
    out[i] = Math.round(amplitude * Math.sin((2 * Math.PI * 250 * i) / CALL_SAMPLE_RATE));
  }
  return out;
}

/** Ajoute un bruit de fond régulier (bruit blanc, toujours le même) de `db` dBFS. */
function withNoise(samples: Int16Array, db: number): Int16Array {
  let seed = 1;
  const peak = dbfs(db) * Math.sqrt(3);
  return samples.map((s) => Math.max(-32768, Math.min(32767, Math.round(s + ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * peak))));
}

const silence = (ms: number) => new Int16Array((CALL_SAMPLE_RATE * ms) / 1000);
/** Le client répond « Trois cents sacs. » à `db` dBFS, entre deux silences. */
const shortAnswer = (db: number) => concat(silence(800), spoken(TROIS_CENTS_SACS, db), silence(1500));

describe("audio", () => {
  it("emballe du PCM 16 bits en WAV lisible", () => {
    const wav = pcm16ToWav(new Int16Array([0, 1000, -1000]));
    const view = new DataView(wav.buffer);
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(wav.slice(8, 12))).toBe("WAVE");
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(6);
    expect(view.getInt16(46, true)).toBe(1000);
    expect(wav.length).toBe(44 + 6);
  });

  it("lit le son d'un message WebSocket, en ArrayBuffer comme en Blob", async () => {
    const bytes = new Uint8Array([1, 0, 2, 0]);
    expect(new Uint8Array((await binaryMessage(bytes.buffer))!)).toEqual(bytes);
    expect(new Uint8Array((await binaryMessage(new Blob([bytes])))!)).toEqual(bytes);
    expect(new Uint8Array((await binaryMessage(new Uint8Array([9, 1, 0, 2, 0]).subarray(1)))!)).toEqual(bytes);
    expect(await binaryMessage('{"type":"bye"}')).toBeNull();
  });

  it("mesure le niveau sonore", () => {
    expect(rms(new Int16Array(FRAME))).toBe(0);
    expect(rms(tone(20))).toBeGreaterThan(3000);
  });
});

describe("Endpointer", () => {
  it("repère une phrase et la rend après un silence", () => {
    const ep = new Endpointer();
    const events = feed(ep, concat(quiet(500), tone(1200), quiet(1000))) as { type: string; audio?: Int16Array }[];
    expect(events.map((e) => e.type)).toEqual(["start", "end"]);
    const audio = events[1].audio!;
    // La phrase entière, avec un peu de marge avant (le début des mots n'est pas coupé).
    expect(audio.length / CALL_SAMPLE_RATE).toBeGreaterThan(1.2);
    expect(audio.length / CALL_SAMPLE_RATE).toBeLessThan(2.4);
  });

  it("ignore le bruit de fond et les clics trop courts", () => {
    const ep = new Endpointer();
    expect(feed(ep, concat(quiet(2000), tone(60), quiet(1500)))).toEqual([]);
  });

  it("garde une courte pause à l'intérieur d'une phrase", () => {
    const ep = new Endpointer();
    const events = feed(ep, concat(tone(800), quiet(300), tone(800), quiet(1000))) as { type: string }[];
    expect(events.map((e) => e.type)).toEqual(["start", "end"]);
  });

  it("entend une réponse courte dite un peu bas, dans une pièce calme", () => {
    // Avant : le seuil montait avec les creux de la phrase elle-même, et la réponse entière était perdue.
    const events = feed(new Endpointer(), withNoise(shortAnswer(-30), -50)) as { type: string; audio?: Int16Array }[];
    expect(events.map((e) => e.type)).toEqual(["start", "end"]);
    expect(events[1].audio!.length).toBeGreaterThanOrEqual(TROIS_CENTS_SACS.length * FRAME);
  });

  it("entend une réponse courte d'un client qui parle doucement", () => {
    const events = feed(new Endpointer(), shortAnswer(-36)) as { type: string }[];
    expect(events.map((e) => e.type)).toEqual(["start", "end"]);
  });

  it("entend une réponse courte malgré un bruit de fond marqué", () => {
    const events = feed(new Endpointer(), withNoise(shortAnswer(-26), -42)) as { type: string }[];
    expect(events.map((e) => e.type)).toEqual(["start", "end"]);
  });

  it("garde le tout début de la réponse (« trois »), avant même qu'elle soit repérée", () => {
    const answer = withNoise(shortAnswer(-30), -50);
    const events = feed(new Endpointer(), answer) as { type: string; audio?: Int16Array }[];
    const audio = events.find((e) => e.type === "end")?.audio;
    // La phrase rendue commence avant la première syllabe : on retrouve son début tel quel dans l'enregistrement.
    const head = audio?.subarray(0, 64);
    const start = head ? answer.findIndex((_, i) => head.every((s, k) => answer[i + k] === s)) : -1;
    expect(start).toBeGreaterThanOrEqual(0);
    expect(start).toBeLessThanOrEqual((CALL_SAMPLE_RATE * 800) / 1000);
  });

  it("n'entend rien dans un bruit de fond continu, même marqué", () => {
    expect(feed(new Endpointer(), withNoise(silence(5000), -42))).toEqual([]);
    expect(feed(new Endpointer(), withNoise(silence(5000), -50))).toEqual([]);
  });

  it("coupe une phrase trop longue", () => {
    const ep = new Endpointer({ maxUtteranceMs: 3000 });
    const events = feed(ep, tone(4000)) as { type: string; audio?: Int16Array }[];
    expect(events.map((e) => e.type)).toEqual(["start", "end", "start"]);
    expect(events[1].audio!.length).toBeLessThanOrEqual(3 * CALL_SAMPLE_RATE + FRAME);
  });
});

describe("speechChunks", () => {
  it("découpe en phrases, la première courte pour parler vite", () => {
    const chunks = speechChunks("Bonjour ! Le gravier 5/15 est à 25 000 FCFA la tonne. Je vous le livre à Yopougon demain ? Dites-moi la quantité.");
    expect(chunks[0]).toBe("Bonjour !");
    expect(chunks.join(" ")).toContain("25000 francs CFA");
    expect(chunks.every((c) => c.length <= 220)).toBe(true);
  });

  it("rend une liste vide pour un texte vide", () => {
    expect(speechChunks("  👍 ")).toEqual([]);
  });

  it("laisse de côté les phrases en lettres arabes, que la voix française épellerait", () => {
    expect(speechChunks("مرحبا بيك! Le sac coûte 25 dinars. شنوة تحب؟")).toEqual(["Le sac coûte 25 dinars."]);
    expect(speechChunks("مرحبا بيك، شنوة تحب؟")).toEqual([]);
  });
});

function session(overrides: Partial<CallDeps> = {}, options = {}) {
  const sent: ServerMessage[] = [];
  const asked: string[] = [];
  let clock = 0;
  const deps: CallDeps = {
    transcribe: async () => "Je veux 100 poussins",
    think: async (text) => {
      asked.push(text);
      return [
        { type: "text", text: "Très bien ! Pour quelle date ? Je note votre commande." },
        { type: "image", url: "https://x/p.jpg" },
      ];
    },
    speak: async (text) => `mp3:${text}`,
    send: (m) => sent.push(m),
    now: () => clock,
    ...overrides,
  };
  const call = new CallSession(deps, options);
  return { call, sent, asked, advance: (ms: number) => (clock += ms) };
}

describe("CallSession", () => {
  it("au téléphone, envoie au PC le texte de chaque phrase, accueil compris, sans fabriquer de son", async () => {
    const spoken: string[] = [];
    const { call, sent } = session({ speak: async (t) => (spoken.push(t), "mp3") }, { localVoice: true, greeting: "Bonjour, ici Wakil." });
    call.start();
    feed(call, concat(tone(1000), quiet(1000)));
    await call.idle();
    const said = sent.filter((m) => m.type === "say").map((m) => (m as { text: string }).text);
    expect(said).toEqual(["Bonjour, ici Wakil.", "Très bien !", "Pour quelle date ? Je note votre commande."]);
    expect(spoken).toEqual([]);
    expect(sent.some((m) => m.type === "audio")).toBe(false);
    expect(sent.find((m) => m.type === "timing")).toMatchObject({ firstAudio: expect.any(Number) });
  });

  it("écoute, comprend, répond et parle, phrase par phrase", async () => {
    const { call, sent, asked } = session();
    call.start();
    feed(call, concat(quiet(300), tone(1000), quiet(1000)));
    await call.idle();

    expect(asked).toEqual(["Je veux 100 poussins"]);
    const types = sent.map((m) => m.type);
    expect(types[0]).toBe("ready");
    expect(sent).toContainEqual({ type: "heard", text: "Je veux 100 poussins" });
    expect(sent).toContainEqual({ type: "replies", replies: expect.arrayContaining([{ type: "image", url: "https://x/p.jpg" }]) });
    const audio = sent.filter((m) => m.type === "audio") as { data: string }[];
    expect(audio.map((a) => a.data)).toEqual(["mp3:Très bien !", "mp3:Pour quelle date ? Je note votre commande."]);
    expect(types.indexOf("spoken")).toBeGreaterThan(types.lastIndexOf("audio"));
    expect(sent.find((m) => m.type === "timing")).toMatchObject({ stt: expect.any(Number), brain: expect.any(Number) });
  });

  it("affiche ce que l'oreille a retenu, et passe les deux écoutes à Wakil", async () => {
    const both = "نحب تلاث مية كيس\n[Autre oreille] Nous habitons la mie qui suit";
    const { call, sent, asked } = session({ transcribe: async () => ({ text: both, shown: "نحب تلاث مية كيس" }) });
    call.start();
    feed(call, concat(tone(1000), quiet(1000)));
    await call.idle();
    expect(asked).toEqual([both]);
    expect(sent).toContainEqual({ type: "heard", text: "نحب تلاث مية كيس" });
  });

  it("n'appelle pas le modèle quand la transcription est vide", async () => {
    const { call, sent, asked } = session({ transcribe: async () => "  " });
    call.start();
    feed(call, concat(tone(1000), quiet(1000)));
    await call.idle();
    expect(asked).toEqual([]);
    expect(sent.at(-1)).toEqual({ type: "state", state: "listening" });
  });

  it("demande de répéter quand la transcription échoue", async () => {
    const { call, sent, asked } = session({
      transcribe: async () => {
        throw new Error("Whisper indisponible");
      },
    });
    call.start();
    feed(call, concat(tone(1000), quiet(1000)));
    await call.idle();
    expect(asked).toEqual([]);
    const audio = sent.filter((m) => m.type === "audio") as { data: string }[];
    expect(audio[0].data).toMatch(/^mp3:Je n'ai pas bien entendu/);
  });

  it("se tait dès que le client l'interrompt", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const spoken: string[] = [];
    const { call, sent } = session({
      speak: async (text) => {
        spoken.push(text);
        if (spoken.length === 1) await gate;
        return `mp3:${text}`;
      },
    });
    call.start();
    feed(call, concat(tone(1000), quiet(1000)));
    await new Promise((r) => setTimeout(r, 0));
    call.control({ type: "interrupt" });
    release();
    await call.idle();
    expect(sent.filter((m) => m.type === "audio")).toEqual([]);
    expect(spoken).toHaveLength(1);
    expect(sent.at(-1)).toEqual({ type: "state", state: "listening" });
  });

  it("raccroche après un long silence et après le nombre maximal d'échanges", async () => {
    const quietCall = session({}, { idleMs: 5000 });
    quietCall.call.start();
    quietCall.advance(6000);
    feed(quietCall.call, quiet(200));
    expect(quietCall.sent.at(-1)).toEqual({ type: "end", reason: "silence" });

    const busy = session({}, { maxTurns: 1 });
    busy.call.start();
    feed(busy.call, concat(tone(1000), quiet(1000)));
    await busy.call.idle();
    expect(busy.sent.at(-1)).toEqual({ type: "end", reason: "turns" });
    feed(busy.call, concat(tone(1000), quiet(1000)));
    await busy.call.idle();
    expect(busy.asked).toHaveLength(1);
  });

  it("continue de parler même si une phrase ne se synthétise pas", async () => {
    let n = 0;
    const { call, sent } = session({
      speak: async (text) => (n++ === 0 ? null : `mp3:${text}`),
    });
    call.start();
    feed(call, concat(tone(1000), quiet(1000)));
    await call.idle();
    expect((sent.filter((m) => m.type === "audio") as { data: string }[]).map((a) => a.data)).toEqual([
      "mp3:Pour quelle date ? Je note votre commande.",
    ]);
  });
});
