import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import type { Combatant } from "@lancer-vtt/domain";
import { applyEncounter, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { evaluatePredicate } from "./predicate";
import { predicateContextFrom } from "./interpret";
import { scriptedDiceSource } from "../../dice";

function mech(id: string, x: number, sensors?: number): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(x, 0),
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc", ...(sensors !== undefined ? { sensors } : {}) },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

describe("range_to max: \"sensors\" reads relativeTo's Sensors", () => {
  const within = (selfSensors: number | undefined, targetX: number) => {
    let s = emptyEncounter("enc", "Arena", "2d-square");
    for (const c of [mech("A", 0, selfSensors), mech("B", targetX)]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    return evaluatePredicate({ op: "range_to", who: "target", relativeTo: "self", max: "sensors" }, predicateContextFrom({ state: s, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) }));
  };

  test("inside, at the edge, and beyond", () => {
    expect(within(10, 5)).toBe(true);
    expect(within(10, 10)).toBe(true);
    expect(within(10, 11)).toBe(false);
  });

  test("no Sensors reads false", () => {
    expect(within(undefined, 1)).toBe(false);
  });
});
