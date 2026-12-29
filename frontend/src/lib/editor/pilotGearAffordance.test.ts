/**
 * Pilot-gear kit affordance proof — the PILOT sheet's EDIT mode
 * (`PilotSheetEdit.tsx`) renders this, and it MIRRORS the reducer wall
 * (`add_pilot_gear`) rather than re-enforcing it.
 *
 * Two halves, both pinned to the SAME single-source helpers in `@lancer-vtt/domain` the
 * reducer uses (`canAddPilotGear` + `PILOT_GEAR_LIMITS` + `pilotGearCounts`):
 *
 *   - **the affordance states** — `pilotGearAffordance` is asserted to track the reducer's
 *     one gate exactly: an item whose category has room is `available`, a held item is
 *     `held`, and an unheld item whose category is at its RAW limit (2 weapons / 1 armor /
 *     3 gear) is `locked` with a reason naming the full category. Categories are independent.
 *   - **the reducer is the wall behind it** — driven through the `LocalRosterController`
 *     (the kit's in-memory backing): an add the affordance greys is hard-rejected; one it
 *     marks `available` succeeds; dropping a held item frees its slot.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { PILOT_GEAR_LIMITS, type PilotData, type RosterCommand } from "@lancer-vtt/domain";
import { LocalRosterController } from "../roster/localRosterController";
import { pilotGearAffordance, type PilotGearStatus } from "./pilotGearAffordance";

const compendium = loadCoreCompendium();
const ACTOR = "alice";

// Concrete fixtures verified against the core pack (37 pilot-gear items, 8/5/24).
const WEAPONS = ["pg_archaic_melee", "pg_archaic_ranged", "pg_light_a_c"] as const; // 3 → busts the 2-weapon cap
const ARMOR = ["pg_light_hardsuit", "pg_assault_hardsuit"] as const; // 2 → busts the 1-armor cap
const GEAR = ["pg_corrective", "pg_frag_grenades", "pg_patch", "pg_stims"] as const; // 4 → busts the 3-gear cap

/** A level-N pilot holding the given gear ids. */
function pilotWith(gear: string[]): PilotData {
  return {
    id: "p1",
    callsign: "ROOK",
    name: "",
    level: 0,
    owner: ACTOR,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [{ id: "gms", rank: 0 }],
    coreBonuses: [],
    gear,
    mechs: [],
  } as unknown as PilotData;
}

const statusOf = (pilot: PilotData, id: string): PilotGearStatus =>
  pilotGearAffordance(pilot, compendium).rows.find((r) => r.id === id)!.status;

describe("pilotGearAffordance — the 2.1 pick affordance mirrors the reducer's per-category limit", () => {
  test("RAW limits are the canonical 2/1/3, surfaced in the category tallies", () => {
    expect(PILOT_GEAR_LIMITS).toEqual({ weapon: 2, armor: 1, gear: 3 });
    const aff = pilotGearAffordance(pilotWith([]), compendium);
    expect(aff.categories.map((c) => [c.category, c.limit])).toEqual([
      ["weapon", 2],
      ["armor", 1],
      ["gear", 3],
    ]);
    // Every item is available on an empty loadout; tallies start at 0.
    expect(aff.categories.every((c) => c.used === 0 && !c.atLimit)).toBe(true);
    expect(aff.rows.length).toBe(37);
    expect(aff.rows.every((r) => r.status.state === "available")).toBe(true);
  });

  test("a held item reads held; its category tally counts it", () => {
    const p = pilotWith([WEAPONS[0]]);
    expect(statusOf(p, WEAPONS[0]).state).toBe("held");
    const weapon = pilotGearAffordance(p, compendium).categories.find((c) => c.category === "weapon")!;
    expect(weapon.used).toBe(1);
    expect(weapon.atLimit).toBe(false);
  });

  test("an unheld item in a full category is locked with a reason naming the category", () => {
    // Two weapons taken → the 1-armor and 3-gear caps untouched, but the weapon cap is full.
    const p = pilotWith([WEAPONS[0], WEAPONS[1]]);
    const weapon = pilotGearAffordance(p, compendium).categories.find((c) => c.category === "weapon")!;
    expect(weapon.used).toBe(2);
    expect(weapon.atLimit).toBe(true);
    const lock = statusOf(p, WEAPONS[2]);
    expect(lock.state).toBe("locked");
    expect((lock as { reason: string }).reason).toContain("Weapons full");
    expect((lock as { reason: string }).reason).toContain("2/2");
  });

  test("armor's 1-cap and gear's 3-cap lock independently of each other", () => {
    // 1 armor → armor full; gear untouched.
    const armorFull = pilotWith([ARMOR[0]]);
    expect(statusOf(armorFull, ARMOR[1]).state).toBe("locked");
    expect((statusOf(armorFull, ARMOR[1]) as { reason: string }).reason).toContain("Armor full");
    // gear still open
    expect(statusOf(armorFull, GEAR[0]).state).toBe("available");

    // 3 gear → gear full; armor untouched.
    const gearFull = pilotWith([GEAR[0], GEAR[1], GEAR[2]]);
    expect(statusOf(gearFull, GEAR[3]).state).toBe("locked");
    expect((statusOf(gearFull, GEAR[3]) as { reason: string }).reason).toContain("Gear full — 3/3");
    expect(statusOf(gearFull, ARMOR[0]).state).toBe("available");
  });
});

describe("the reducer is the wall behind the affordance (2.1)", () => {
  function seed(): LocalRosterController {
    const c = new LocalRosterController(compendium, ACTOR);
    expect(c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR }).ok).toBe(true);
    return c;
  }
  const add = (c: LocalRosterController, id: string) =>
    c.dispatch({ type: "add_pilot_gear", actorId: ACTOR, pilotId: "p1", gearId: id } as RosterCommand);
  const remove = (c: LocalRosterController, id: string) =>
    c.dispatch({ type: "remove_pilot_gear", actorId: ACTOR, pilotId: "p1", gearId: id } as RosterCommand);

  test("an over-limit add (the row the affordance greys) is rejected; categories are independent", () => {
    const c = seed();
    expect(add(c, WEAPONS[0]).ok).toBe(true);
    expect(add(c, WEAPONS[1]).ok).toBe(true);
    expect(add(c, WEAPONS[2]).ok).toBe(false); // 3rd weapon busts the 2-cap — the locked row
    // Armor and gear are unaffected by a full weapon bucket.
    expect(add(c, ARMOR[0]).ok).toBe(true);
    expect(add(c, GEAR[0]).ok).toBe(true);
  });

  test("dropping a held item frees its slot so the affordance reopens it", () => {
    const c = seed();
    expect(add(c, ARMOR[0]).ok).toBe(true);
    let pilot = c.getSnapshot().state.pilots["p1"] as PilotData;
    expect(statusOf(pilot, ARMOR[1]).state).toBe("locked"); // armor full at 1
    expect(remove(c, ARMOR[0]).ok).toBe(true);
    pilot = c.getSnapshot().state.pilots["p1"] as PilotData;
    expect(statusOf(pilot, ARMOR[1]).state).toBe("available"); // slot freed
  });
});
