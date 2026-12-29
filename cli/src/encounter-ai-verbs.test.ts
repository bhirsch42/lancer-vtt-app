/** `planVerbs` prints the verb that executes a plan: a Superheavy plan is a Barrage (Core p.70), not an `attack`. */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, squareCell, worldFor } from "@lancer-vtt/domain";
import type { MacroMove } from "@lancer-vtt/ai";
import { planVerbs } from "./encounter-ai-verbs";

const world = worldFor(emptyEncounter("enc", "Arena"));
const base = { id: "stay+attack", actor: "sniper", destination: squareCell(0, 0), moved: false, moveCost: 0, moveIntent: null, label: "attack" } as const;

describe("planVerbs", () => {
  test("a request_barrage attack leg prints the barrage verb with its committed mount", () => {
    const move: MacroMove = {
      ...base,
      attack: { weapon: "npc:0", weaponName: "Anti-Materiel Rifle", target: { id: "pc", name: "pc" }, intent: { type: "request_barrage", attacker: "sniper", weapon: "npc:0", mounts: ["mount:0"], target: { kind: "unit", id: "pc" }, accuracy: 0 } },
    };
    expect(planVerbs("e1", world, move)).toEqual(["lvtt encounter barrage sniper --weapon npc:0 --target pc --mounts mount:0 --encounter e1"]);
  });

  test("a request_attack leg still prints the attack verb", () => {
    const move: MacroMove = {
      ...base,
      attack: { weapon: "rifle", weaponName: "Rifle", target: { id: "pc", name: "pc" }, intent: { type: "request_attack", attacker: "sniper", weapon: "rifle", target: { kind: "unit", id: "pc" }, accuracy: 0 } },
    };
    expect(planVerbs("e1", world, move)).toEqual(["lvtt encounter attack sniper pc --weapon rifle --encounter e1"]);
  });
});
