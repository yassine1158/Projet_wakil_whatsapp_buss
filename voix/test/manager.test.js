// Ordres du Worker au serveur vocal : la raison d'un raccrochage s'affiche (par exemple un refus de Meta).
import { it } from "node:test";
import assert from "node:assert/strict";
import { CallManager } from "../src/manager.js";

it("affiche pourquoi Wakil raccroche", async () => {
  const lines = [];
  const manager = new CallManager({ iceServers: [] }, (message) => lines.push(message), () => {});
  await manager.handle({ type: "hangup", callId: "wacid.X", reason: "Meta a refusé de décrocher : Invalid parameter (HTTP 400, code 100)" });
  await manager.handle({ type: "hangup", callId: "wacid.Y" });
  assert.deepEqual(lines, ["Appel wacid.X : Meta a refusé de décrocher : Invalid parameter (HTTP 400, code 100)"]);
});
