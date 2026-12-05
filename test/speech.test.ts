import { describe, expect, it } from "vitest";
import { bridgeSpeaker, speakerFor } from "../src/speech";
import type { Env } from "../src/types";

describe("bridgeSpeaker", () => {
  it("fait fabriquer la voix par le serveur vocal du PC", async () => {
    const asked: unknown[] = [];
    const bridge = { command: async (c: unknown) => (asked.push(c), { audio: "T2dnUw==" }) };
    expect(await bridgeSpeaker(bridge, "ogg")("Bonjour")).toBe("T2dnUw==");
    expect(asked).toEqual([{ type: "speak", text: "Bonjour", format: "ogg" }]);
  });

  it("rend null, sans planter, quand le PC est éteint ou ne rend pas de son", async () => {
    const logs: string[] = [];
    const down = {
      command: async () => {
        throw new Error("Serveur vocal déconnecté");
      },
    };
    expect(await bridgeSpeaker(down, "mp3", (m) => logs.push(m))("Bonjour")).toBeNull();
    expect(logs).toHaveLength(1);
    expect(await bridgeSpeaker({ command: async () => ({}) })("Bonjour")).toBeNull();
  });
});

describe("speakerFor", () => {
  it("passe par la liaison unique avec le PC, en MP3", async () => {
    const used: string[] = [];
    const asked: unknown[] = [];
    const env = {
      VOICE_BRIDGE: {
        idFromName: (name: string) => name,
        get: (id: string) => (used.push(id), { command: async (c: unknown) => (asked.push(c), { audio: "QQ==" }) }),
      },
    } as unknown as Env;
    expect(await speakerFor(env)("Bonjour")).toBe("QQ==");
    expect(used).toEqual(["bridge"]);
    expect(asked).toEqual([{ type: "speak", text: "Bonjour", format: "mp3" }]);
  });
});
