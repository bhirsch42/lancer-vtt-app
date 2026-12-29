/**
 * `weaponRangeForAim` tests — the frontend bridge from an armed `ActionDraft` to the frozen
 * `WeaponProfile.range`. The pure geometry it feeds (reach wash, AoE templates, affected
 * combatants) is proven in `@lancer-vtt/domain`'s `attackRange.test.ts`; here we cover only
 * the aim → range resolution that stays frontend-side.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, EJECT_LOCKOUT_RESOURCE, UNPILOTED_STATUS, type Combatant, type EncounterState, type FrozenPilotBlock, type WeaponProfile, type WeaponRange } from "@lancer-vtt/domain";
import type { ActionDraft } from "./combatInspector";
import { partialCombatant } from "@lancer-vtt/domain/testing";
import { legalPilotBridgeCells, weaponRangeForAim } from "./attackRange";

/** A minimal placed combatant — `weaponRangeForAim` reads only `base.weapons`. */
function unit(weapons: WeaponProfile[] = []): Combatant {
  return partialCombatant({
    id: "u",
    kind: "mech",
    pos: { grid: "square", x: 0, y: 0 },
    base: { size: 1, weapons, allegiance: "pc" },
  });
}

describe("weaponRangeForAim", () => {
  const rifle: WeaponProfile = {
    id: "w_rifle",
    name: "Rifle",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "range", val: 10 }],
  };
  const aim = (weaponId: string, profileId = ""): ActionDraft => ({
    attackerId: "u",
    mode: "skirmish",
    weaponId,
    profileId,
    accuracy: 0,
  });

  test("resolves the chosen weapon's range", () => {
    expect(weaponRangeForAim(unit([rifle]), aim("w_rifle"))).toEqual([{ kind: "range", val: 10 }] as WeaponRange[]);
  });

  test("an unspecified weapon falls back to the unit's first weapon", () => {
    expect(weaponRangeForAim(unit([rifle]), aim(""))).toEqual([{ kind: "range", val: 10 }] as WeaponRange[]);
  });

  test("a weaponless unit (or a weapon with no range) yields null", () => {
    expect(weaponRangeForAim(unit([]), aim(""))).toBeNull();
    const noRange: WeaponProfile = { ...rifle, range: undefined };
    expect(weaponRangeForAim(unit([noRange]), aim("w_rifle"))).toBeNull();
  });

  // Real spawn output (`freezeWeapons`) stamps every frozen weapon with an `instanceId`
  // (`${mountIndex}:${slotIndex}`), and every chooser sets
  // `aim.weaponId` to `weaponInstanceKey(w)` — `instanceId ?? id`. These fixtures mirror that
  // shape (two mounted copies of the SAME compendium weapon, distinguished only by instanceId)
  // to prove `weaponRangeForAim` keys on the instance, not the raw compendium id.
  const pistol: WeaponProfile = { ...rifle, instanceId: "0:0", range: [{ kind: "range", val: 5 }] };
  const cannon: WeaponProfile = { ...rifle, instanceId: "0:1", range: [{ kind: "range", val: 15 }] };

  const barrageAim = (weaponId: string): ActionDraft => ({
    attackerId: "u",
    mode: "barrage",
    weaponId,
    profileId: "",
    accuracy: 0,
  });

  test("barrage: an armed second-weapon instance resolves to THAT weapon's range (no first-weapon fallback)", () => {
    expect(weaponRangeForAim(unit([pistol, cannon]), barrageAim("0:1"))).toEqual([
      { kind: "range", val: 15 },
    ] as WeaponRange[]);
  });

  test("barrage: no armed weapon yields null (never falls back to the first weapon)", () => {
    expect(weaponRangeForAim(unit([pistol, cannon]), barrageAim(""))).toBeNull();
  });

  test("skirmish: a selected second-weapon instance resolves to THAT weapon's range, not the first", () => {
    expect(weaponRangeForAim(unit([pistol, cannon]), aim("0:1"))).toEqual([{ kind: "range", val: 15 }] as WeaponRange[]);
  });

  test("skirmish: no selection still falls back to the unit's first weapon", () => {
    expect(weaponRangeForAim(unit([pistol, cannon]), aim(""))).toEqual([{ kind: "range", val: 5 }] as WeaponRange[]);
  });

  test("legacy fixture with no instanceId still resolves by falling back to the compendium id", () => {
    expect(weaponRangeForAim(unit([rifle]), aim("w_rifle"))).toEqual([{ kind: "range", val: 10 }] as WeaponRange[]);
  });
});

// ── legalPilotBridgeCells ────────────────────────────────────────────────────────────────────
//
// The Dismount/Eject landing-cell wash — built off the REAL exported wall predicates
// (`checkDismountLegality`/`checkEjectLegality`), never a hand-rolled distance check. Fixtures
// mirror `packages/rules/src/encounter/pilotBridge.test.ts`'s own `mech()`/`arena()` shape, just
// on the frontend's square grid.
describe("legalPilotBridgeCells", () => {
  const PILOT_BLOCK: FrozenPilotBlock = {
    callsign: "Ghost",
    name: "On-Foot Ghost",
    size: 0.5,
    hp: 7,
    armor: 0,
    evasion: 10,
    edef: 10,
    speed: 4,
    sensorRange: 5,
    save: 11,
    attackBonus: 1,
    weapons: [],
  };

  /** A mech with a frozen `pilotBlock`, placed at (5,5) on a square arena, no reducer. */
  function mechAt(args: { id?: string; statuses?: Combatant["statuses"]; resources?: Record<string, number>; pos?: Combatant["pos"] } = {}): Combatant {
    const { id = "mech1", statuses = [], resources, pos = { grid: "square", x: 5, y: 5 } } = args;
    return {
      id,
      kind: "mech",
      name: id,
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc", pilotBlock: PILOT_BLOCK },
      current: { hp: 10, heat: 0, structure: 4, stress: 4, ...(resources ? { resources } : {}) },
      statuses,
      pos,
    };
  }

  /** A bare square arena with the given combatants — no reducer, the gates read state directly. */
  function arena(...cs: Combatant[]): EncounterState {
    const s = emptyEncounter("e", "E", "2d-square");
    const combatants = Object.fromEntries(cs.map((c) => [c.id, c]));
    return { ...s, combatants, order: cs.map((c) => c.id) };
  }

  test("dismount: only the 8 strictly-adjacent cells are legal, never the mech's own footprint", () => {
    const legal = legalPilotBridgeCells({ state: arena(mechAt()), mechId: "mech1", mode: "dismount" });
    expect(legal).not.toBeNull();
    expect(legal!.has("5,5")).toBe(false); // the mech's own cell — distance 0, rejected
    expect(legal!.has("6,5")).toBe(true); // adjacent
    expect(legal!.has("4,4")).toBe(true); // adjacent (diagonal)
    expect(legal!.has("7,5")).toBe(false); // distance 2 — out of Dismount's adjacency reach
  });

  test("eject: every cell within fly 6 is legal, nothing beyond", () => {
    const legal = legalPilotBridgeCells({ state: arena(mechAt()), mechId: "mech1", mode: "eject" });
    expect(legal).not.toBeNull();
    expect(legal!.has("5,5")).toBe(false); // distance 0 — Eject requires dist >= 1
    expect(legal!.has("11,5")).toBe(true); // distance 6
    expect(legal!.has("12,5")).toBe(false); // distance 7 — beyond fly 6
  });

  test("a cell already occupied by another placed combatant is excluded (no free Size-0.5 space)", () => {
    const blocker = mechAt({ id: "blocker", pos: { grid: "square", x: 6, y: 5 } });
    const legal = legalPilotBridgeCells({ state: arena(mechAt(), blocker), mechId: "mech1", mode: "dismount" });
    expect(legal!.has("6,5")).toBe(false);
    expect(legal!.has("4,5")).toBe(true);
  });

  test("an Eject-locked-out mech has NO legal landing cell — the wash mirrors the WHOLE wall, not just position (an empty Set, not null)", () => {
    const locked = mechAt({ resources: { [EJECT_LOCKOUT_RESOURCE]: 1 } });
    const legal = legalPilotBridgeCells({ state: arena(locked), mechId: "mech1", mode: "eject" });
    expect(legal).not.toBeNull();
    expect(legal!.size).toBe(0);
  });

  test("an already-Unpiloted mech has no legal Dismount cell either", () => {
    const unpiloted = mechAt({ statuses: [{ name: UNPILOTED_STATUS, expiry: { kind: "until_removed" }, partner: "someone" }] });
    const legal = legalPilotBridgeCells({ state: arena(unpiloted), mechId: "mech1", mode: "dismount" });
    expect(legal!.size).toBe(0);
  });

  test("an unplaced mech yields null (no wash to draw)", () => {
    const unplaced = mechAt({ pos: null });
    expect(legalPilotBridgeCells({ state: arena(unplaced), mechId: "mech1", mode: "eject" })).toBeNull();
  });

  test("an unknown mech id yields null", () => {
    expect(legalPilotBridgeCells({ state: arena(mechAt()), mechId: "ghost", mode: "eject" })).toBeNull();
  });
});
