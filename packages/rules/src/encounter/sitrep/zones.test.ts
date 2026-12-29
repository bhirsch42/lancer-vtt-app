/**
 * Sitrep zone-geometry primitives — `unitsInZone`/`controlOf` on small fixture boards.
 * Pure, no server, no dice.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  squareCell,
  emptyEncounter,
  applyEncounter,
  type Cell,
  type Combatant,
  type EncounterState,
  type SitrepZone,
} from "@lancer-vtt/domain";
import { unitsInZone, controlOf } from "./zones";

type UnitArgs = { id: string; kind?: Combatant["kind"]; allegiance?: "pc" | "npc"; pos: Cell | null };
function unit(args: UnitArgs): Combatant {
  const { id, kind = "mech", allegiance = kind === "mech" || kind === "pilot" ? "pc" : "npc", pos } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      allegiance,
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** A 4x4 Control Zone at the origin. */
const CZ: SitrepZone = { id: "z1", kind: "control", rects: [{ x: 0, y: 0, w: 4, h: 4 }] };

describe("unitsInZone", () => {
  test("returns units whose footprint intersects the zone rects", () => {
    const inside = unit({ id: "m1", pos: squareCell(1, 1) });
    const outside = unit({ id: "m2", pos: squareCell(10, 10) });
    const s = arena([inside, outside]);
    expect(unitsInZone(s, CZ).map((c) => c.id)).toEqual(["m1"]);
  });

  test("a unit on the zone's far (exclusive) edge does not count", () => {
    // CZ spans [0,4)x[0,4) — cell (4,4) is just outside.
    const edge = unit({ id: "m1", pos: squareCell(4, 4) });
    const s = arena([edge]);
    expect(unitsInZone(s, CZ)).toEqual([]);
  });

  test("an unplaced unit (pos: null) never counts", () => {
    const unplaced = unit({ id: "m1", pos: null });
    const s = arena([unplaced]);
    expect(unitsInZone(s, CZ)).toEqual([]);
  });

  test("is kind-agnostic — an object counts too", () => {
    const obj = unit({ id: "o1", kind: "object", allegiance: "npc", pos: squareCell(2, 2) });
    const s = arena([obj]);
    expect(unitsInZone(s, CZ).map((c) => c.id)).toEqual(["o1"]);
  });

  test("a Size>1 footprint counts if ANY covered cell intersects the zone", () => {
    // Size 2 mech anchored at (3,3) covers a 2x2 block starting there; (3,3) is inside
    // the CZ ([0,4)x[0,4)) even though the mech's other covered cells spill outside it.
    const base = unit({ id: "m1", pos: squareCell(3, 3) });
    const big: Combatant = { ...base, base: { ...base.base, size: 2 } };
    const s = arena([big]);
    expect(unitsInZone(s, CZ).map((c) => c.id)).toEqual(["m1"]);
  });
});

describe("controlOf", () => {
  test("null when the zone is empty", () => {
    const s = arena([]);
    expect(controlOf(s, CZ)).toBeNull();
  });

  test("the lone side when only one side's characters are present", () => {
    const pc = unit({ id: "m1", allegiance: "pc", pos: squareCell(1, 1) });
    const s = arena([pc]);
    expect(controlOf(s, CZ)).toBe("pc");
  });

  test("contested when 2+ sides' characters are both present", () => {
    const pc = unit({ id: "m1", allegiance: "pc", pos: squareCell(1, 1) });
    const npc = unit({ id: "n1", kind: "npc", allegiance: "npc", pos: squareCell(2, 2) });
    const s = arena([pc, npc]);
    expect(controlOf(s, CZ)).toBe("contested");
  });

  test("an object in the zone does not contest control — objects don't count", () => {
    const pc = unit({ id: "m1", allegiance: "pc", pos: squareCell(1, 1) });
    const obj = unit({ id: "o1", kind: "object", allegiance: "npc", pos: squareCell(2, 2) });
    const s = arena([pc, obj]);
    expect(controlOf(s, CZ)).toBe("pc");
  });

  test("still null when only an object (no character) sits in the zone", () => {
    const obj = unit({ id: "o1", kind: "object", allegiance: "npc", pos: squareCell(2, 2) });
    const s = arena([obj]);
    expect(controlOf(s, CZ)).toBeNull();
  });

  test("a unit outside the zone never contributes", () => {
    const far = unit({ id: "m1", allegiance: "pc", pos: squareCell(20, 20) });
    const s = arena([far]);
    expect(controlOf(s, CZ)).toBeNull();
  });
});
