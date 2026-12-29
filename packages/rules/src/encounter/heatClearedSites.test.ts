/**
 * `heat_cleared` at the vents (`event-engine-cascades` 2.3, R4): Stabilize's Cool, Shut Down and a
 * cooling `add_heat` raise it into the intent's loop when they take heat to 0 from above, and not
 * when there was no heat to clear. Nothing listens yet; the steps are unchanged (the track-fact
 * matrix pins those).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects";
import { interpretEffect } from "./effects/interpret";
import { createEventLoop, type EventLoop } from "./events/loop";
import { resolveSelfAction } from "./referee/refereeSelfAction";
import { resolveStabilize } from "./stabilize";

function arena(heat: number): EncounterState {
  const m: Combatant = {
    id: "M",
    kind: "mech",
    name: "M",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, maxStructure: 4, maxStress: 4, allegiance: "pc" },
    current: { hp: 20, heat, structure: 4, stress: 4 },
    statuses: [],
  };
  return unwrap(applyEncounter(emptyEncounter("enc", "A"), { type: "add_combatant", actorId: "gm", combatant: m })).state;
}

const cleared = (loop: EventLoop) => loop.log.filter((h) => h.event.kind === "heat_cleared").map((h) => h.event);
const freshLoop = () => createEventLoop({ dice: scriptedDiceSource([]) });

const SITES: { site: string; vent: (state: EncounterState, loop: EventLoop) => void }[] = [
  { site: "Stabilize (Cool)", vent: (state, loop) => void resolveStabilize({ state, intent: { type: "request_stabilize", actor: "M", primary: "cool" }, loop }) },
  { site: "Shut Down", vent: (state, loop) => void resolveSelfAction({ state, intent: { type: "request_shutdown", actor: "M" }, ctx: { actorId: "gm" }, policy: { kind: "rules" }, loop }) },
  { site: "cooling add_heat", vent: (state, loop) => void interpretEffect([{ op: "add_heat", amount: -6, target: "self" }], { state, actors: { self: "M" }, dice: scriptedDiceSource([]), overlay: SEED_OVERLAY, loop }) },
];

describe("heat_cleared at the vents (R4)", () => {
  for (const { site, vent } of SITES) {
    test(`${site}: 3 heat to 0 raises heat_cleared; 0 heat raises nothing`, () => {
      const hot = freshLoop();
      vent(arena(3), hot);
      expect(cleared(hot)).toEqual([{ kind: "heat_cleared", combatant: "M" }]);
      const cold = freshLoop();
      vent(arena(0), cold);
      expect(cleared(cold)).toEqual([]);
    });
  }

  test("a cooling add_heat that leaves heat above 0 raises nothing", () => {
    const loop = freshLoop();
    interpretEffect([{ op: "add_heat", amount: -1, target: "self" }], { state: arena(3), actors: { self: "M" }, dice: scriptedDiceSource([]), overlay: SEED_OVERLAY, loop });
    expect(cleared(loop)).toEqual([]);
  });
});
