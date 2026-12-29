/**
 * Entry test — `pg_assault_hardsuit` (Assault Hardsuit, pilot gear).
 *
 * **This entity ships `effects: []`** (see the entry module's doc comment) — its full
 * mechanization already lives one layer down, in the compendium/roster build,
 * NOT in overlay/combat-resolution content. There is no sidecar overlay entry
 * worth reading (an empty-effects overlay is a no-op), so this entry test does NOT
 * load `sidecar/overlay/pg_assault_hardsuit.json` — it pins the actual ENGINE
 * behavior the prose describes, which is what an author needs to trust before
 * shipping the empty-marker. Per `TESTING.md`: "An entry test over engine behavior
 * (compute/resolver, no overlay read) must be green NOW."
 *
 * Mechanism traced (`packages/rules/src/compute.ts`):
 *   - `collectPilotGearBonuses` reads `pilot.gear` against the `pilot_gear`
 *     compendium and structurally pulls each equipped item's `bonuses` array
 *     (same `.passthrough()` pattern as mech bonuses).
 *   - `computePilotStats` folds those bonuses (`makeBonusApplier`) onto the
 *     pilot's on-foot base stats (Core p. 28/48): `pilot_hp` (additive),
 *     `pilot_armor` (additive, base 0), `pilot_evasion`/`pilot_edef`/
 *     `pilot_speed` (all `replace`-mode per this item's data, NOT additive).
 *
 * This pack (`packs/core-rulebook`) does not depend on `@lancer-vtt/compendium`
 * directly (only `@lancer-vtt/{domain,rules,shared,cli}` — see its
 * `package.json`), and this entry's write scope is its own directory only, so
 * this entry test can't `loadCoreCompendium()` the way `packages/rules`' own tests
 * do. Instead it exercises the REAL `compute()`/`collectPilotGearBonuses`
 * pipeline (imported from `@lancer-vtt/rules`, which resolves
 * `@lancer-vtt/compendium` fine from its OWN node_modules — the transitive
 * runtime dependency is real) against a hand-built fixture "compendium" whose
 * `getById("pilot_gear", "pg_assault_hardsuit")` returns the item's REAL
 * `bonuses` array transcribed verbatim from
 * `reference/lancer-data/lib/pilot_gear.json` — the same "hand-built fixture,
 * no vendored LCP" precedent as the seed corpus's `mw_sledgehammer` and
 * `tg_heat_self`'s hand-frozen `WeaponProfile` (`TESTING.md`).
 *
 * Setup + end-state assertion (DH3 shape, adapted for a no-overlay entity):
 * a fixture pilot with the Assault Hardsuit equipped vs. an unequipped control,
 * both run through the real `compute()` — proving the item's bonuses land
 * exactly once, with `replace` (not naive-sum) semantics on evasion/edef/speed.
 */
import { describe, expect, test } from "bun:test";
import type { PilotData } from "@lancer-vtt/domain";
import { compute, type Bonus } from "@lancer-vtt/rules";

const ASSAULT_HARDSUIT = "pg_assault_hardsuit";

/** Verbatim from `reference/lancer-data/lib/pilot_gear.json`'s `pg_assault_hardsuit`. */
const ASSAULT_HARDSUIT_BONUSES: Bonus[] = [
  { id: "pilot_hp", val: 3 },
  { id: "pilot_armor", val: 1 },
  { id: "pilot_evasion", val: 8, replace: true },
  { id: "pilot_edef", val: 8, replace: true },
  { id: "pilot_speed", val: 4, replace: true },
];

const PILOT_GEAR_ITEMS: Record<string, { bonuses: Bonus[] }> = {
  [ASSAULT_HARDSUIT]: { bonuses: ASSAULT_HARDSUIT_BONUSES },
};

// Minimal fixture standing in for `@lancer-vtt/compendium`'s `Compendium`
// class (this pack has no direct dependency on that package — see header).
// `compute()`'s `collectPilotGearBonuses` only ever calls
// `compendium.getById("pilot_gear", id)`, so a structurally-matching fixture
// exercises the exact same runtime code path.
type CompendiumArg = Parameters<typeof compute>[1];

function fixtureCompendium(): CompendiumArg {
  return {
    getById: (_type: string, id: string) => PILOT_GEAR_ITEMS[id],
  } as unknown as CompendiumArg;
}

function fixturePilot(gear: string[]): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear,
    printedMechs: {},
    mechs: [],
    owner: "actor-1",
  };
}

describe("pg_assault_hardsuit — engine-native pilot gear bonuses (no overlay footprint)", () => {
  const compendium = fixtureCompendium();

  test("control: bare pilot (no gear) sits at bare on-foot bases", () => {
    const { pilot } = compute(fixturePilot([]), compendium);
    expect(pilot.combat.hp).toBe(6); // 6 + grit(0)
    expect(pilot.combat.armor).toBe(0);
    expect(pilot.combat.evasion).toBe(10);
    expect(pilot.combat.edef).toBe(10);
    expect(pilot.combat.speed).toBe(4);
  });

  test("Assault Hardsuit equipped: hp+3, armor+1, evasion/edef/speed REPLACE to 8/8/4", () => {
    const { pilot } = compute(fixturePilot([ASSAULT_HARDSUIT]), compendium);
    expect(pilot.combat.hp).toBe(9); // 6 + grit(0) + 3
    expect(pilot.combat.armor).toBe(1); // additive onto base-0 armor
    // The gotcha this pins: pilot_evasion/edef/speed are `replace`-mode on this
    // item's data (8/8/4), NOT additive onto the base (10/10/4) — a naive-sum
    // bug would read 18/18/8 (evasion/edef) instead.
    expect(pilot.combat.evasion).toBe(8);
    expect(pilot.combat.edef).toBe(8);
    expect(pilot.combat.speed).toBe(4);
  });

  test("isolation: with the gear absent, none of its bonuses leak in", () => {
    const bare = compute(fixturePilot([]), compendium).pilot;
    const equipped = compute(fixturePilot([ASSAULT_HARDSUIT]), compendium).pilot;
    expect(equipped.combat.hp).not.toBe(bare.combat.hp);
    expect(equipped.combat.armor).not.toBe(bare.combat.armor);
    expect(equipped.combat.evasion).not.toBe(bare.combat.evasion);
    expect(equipped.combat.edef).not.toBe(bare.combat.edef);
  });
});
