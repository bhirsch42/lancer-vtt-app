/**
 * Mutable-combatant-base tests. Covers the `edit_combatant_base` manual-tier command: the
 * wholesale base replace, the `current` re-clamp, the lossless inverse round-trip (base +
 * current), the forward-log `baseEdit` entry, and the load-bearing invariant — **replay reproduces
 * the edited base** (the base is "frozen *except* via logged edits").
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter } from "./reducer";
import { unwrap } from "@lancer-vtt/shared";
import { EncounterHistory } from "./history";
import { emptyEncounter } from "./migrate";
import type { Combatant, CombatantBase, EncounterState } from "./types";
import type { EditCombatantBaseCommand } from "./commands";

const ACTOR = "gm";

function mech(id: string, hp = 10): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: [],
      allegiance: "pc",
    },
    current: { hp, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  }
  return s;
}

/** A combat-only weapon — the canonical mid-fight equip. */
const COMBAT_WEAPON = {
  id: "combat-only-rifle",
  name: "Salvaged Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** Build an `edit_combatant_base` setting `id`'s base to `base`. */
function editBase(id: string, base: CombatantBase): EditCombatantBaseCommand {
  return { type: "edit_combatant_base", actorId: ACTOR, combatantId: id, base };
}

describe("edit_combatant_base — wholesale base replace + re-clamp", () => {
  test("equip a combat-only weapon → the combatant's base gains it (live change)", () => {
    const s = arena(mech("A"));
    const newBase: CombatantBase = { ...s.combatants.A!.base, weapons: [COMBAT_WEAPON] };
    const { state } = unwrap(applyEncounter(s, editBase("A", newBase)));
    expect(state.combatants.A!.base.weapons).toEqual([COMBAT_WEAPON]);
  });

  test("shrinking maxHp below current hp lops the excess (current re-clamped)", () => {
    const s = arena(mech("A", 10));
    const newBase: CombatantBase = { ...s.combatants.A!.base, maxHp: 4 };
    const { state } = unwrap(applyEncounter(s, editBase("A", newBase)));
    expect(state.combatants.A!.base.maxHp).toBe(4);
    expect(state.combatants.A!.current.hp).toBe(4); // clamped from 10
  });

  test("dropping the heat track (base.maxHeat omitted) clears current.heat", () => {
    let s = arena(mech("A"));
    s = unwrap(applyEncounter(s, { type: "set_heat", actorId: ACTOR, combatantId: "A", heat: 3 })).state;
    expect(s.combatants.A!.current.heat).toBe(3);
    const { maxHeat: _dropped, ...baseWithoutHeat } = s.combatants.A!.base;
    const newBase: CombatantBase = baseWithoutHeat;
    const { state } = unwrap(applyEncounter(s, editBase("A", newBase)));
    expect(state.combatants.A!.current.heat).toBeUndefined();
  });

  test("dropping the structure/stress tracks (base.maxStructure/maxStress omitted) clears current.structure/stress (Phase 2.2, mirrors heat)", () => {
    const withTracks = mech("A");
    withTracks.base.maxStructure = 4;
    withTracks.base.maxStress = 4;
    withTracks.current.structure = 4;
    withTracks.current.stress = 4;
    const s = arena(withTracks);
    const { maxStructure: _dropS, maxStress: _dropT, ...baseWithoutTracks } = s.combatants.A!.base;
    const newBase: CombatantBase = baseWithoutTracks;
    const { state } = unwrap(applyEncounter(s, editBase("A", newBase)));
    expect(state.combatants.A!.current.structure).toBeUndefined();
    expect(state.combatants.A!.current.stress).toBeUndefined();
    expect("structure" in state.combatants.A!.current).toBe(false);
    expect("stress" in state.combatants.A!.current).toBe(false);
  });

  test("adding the structure/stress tracks (base gains maxStructure/maxStress) seeds current at 0, clamped", () => {
    const s = arena(mech("A"));
    const newBase: CombatantBase = { ...s.combatants.A!.base, maxStructure: 4, maxStress: 4 };
    const { state } = unwrap(applyEncounter(s, editBase("A", newBase)));
    expect(state.combatants.A!.current.structure).toBe(0);
    expect(state.combatants.A!.current.stress).toBe(0);
  });

  test("unknown combatant id is rejected", () => {
    const s = arena(mech("A"));
    expect(() => unwrap(applyEncounter(s, editBase("ZZZ", s.combatants.A!.base)))).toThrow();
  });
});

describe("edit_combatant_base — lossless inverse round-trip", () => {
  test("apply → invert restores base + current EXACTLY (even when current was clamped)", () => {
    const s = arena(mech("A", 10));
    const newBase: CombatantBase = { ...s.combatants.A!.base, maxHp: 4, weapons: [COMBAT_WEAPON] };
    const forward = unwrap(applyEncounter(s, editBase("A", newBase)));
    expect(forward.state.combatants.A!.current.hp).toBe(4); // clamped

    // The inverse is restore_combatant_base carrying the prior base + current.
    expect(forward.inverse.type).toBe("restore_combatant_base");
    const back = unwrap(applyEncounter(forward.state, forward.inverse));
    // Round-trip: base AND the clamped-away current.hp (10) come back exactly.
    expect(back.state).toEqual(s);
  });

  test("undo then redo round-trips both ways via the history", () => {
    const h = new EncounterHistory({ state: arena(mech("A", 10)) });
    const before = h.state;
    const newBase: CombatantBase = { ...before.combatants.A!.base, maxHp: 4, weapons: [COMBAT_WEAPON] };
    h.applyCommand(editBase("A", newBase), ACTOR);
    expect(h.state.combatants.A!.base.maxHp).toBe(4);
    expect(h.state.combatants.A!.current.hp).toBe(4);

    h.undo(ACTOR);
    expect(h.state).toEqual(before); // base + clamped current restored

    h.redo(ACTOR);
    expect(h.state.combatants.A!.base.maxHp).toBe(4);
    expect(h.state.combatants.A!.base.weapons).toEqual([COMBAT_WEAPON]);
    expect(h.state.combatants.A!.current.hp).toBe(4);
  });
});

describe("edit_combatant_base — forward log + replay (Decision 6 invariant)", () => {
  test("the edit logs a manual entry carrying the edited base (no resolved steps)", () => {
    const h = new EncounterHistory({ state: arena(mech("A")) });
    const newBase: CombatantBase = { ...h.state.combatants.A!.base, weapons: [COMBAT_WEAPON] };
    h.applyCommand(editBase("A", newBase), ACTOR);
    const log = h.resolvedLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ tier: "manual", kind: "edit_combatant_base", actorId: ACTOR });
    expect(log[0]!.steps).toHaveLength(0);
    expect(log[0]!.baseEdit).toEqual({ combatantId: "A", base: newBase });
  });

  test("the internal inverse (restore_combatant_base) is NOT logged", () => {
    const h = new EncounterHistory({ state: arena(mech("A")) });
    const newBase: CombatantBase = { ...h.state.combatants.A!.base, weapons: [COMBAT_WEAPON] };
    h.applyCommand(editBase("A", newBase), ACTOR); // logs the manual base edit
    h.undo(ACTOR); // applies restore_combatant_base internally — must not log
    expect(h.resolvedLog()).toHaveLength(1);
  });

  test("REPLAY reproduces the edited base — base frozen between logged edits", () => {
    const h = new EncounterHistory({ state: arena(mech("A", 10)) });
    const initial = h.state; // A at full HP, no weapon
    const newBase: CombatantBase = { ...initial.combatants.A!.base, maxHp: 4, weapons: [COMBAT_WEAPON] };
    h.applyCommand(editBase("A", newBase), ACTOR);

    const replayed = h.replay(initial);
    // The replay walks the log and re-applies the base edit → same edited base AND
    // the same re-clamped current as the live state.
    expect(replayed.combatants.A!.base).toEqual(newBase);
    expect(replayed.combatants.A!.current.hp).toBe(4);
    expect(replayed).toEqual(h.state);
  });

  test("replay interleaves base edits with resolutions in log order, deterministically", () => {
    const h = new EncounterHistory({ state: arena(mech("A", 10)) });
    const initial = h.state;
    // 1) edit base to add the combat weapon, 2) shrink maxHp later.
    const withWeapon: CombatantBase = { ...initial.combatants.A!.base, weapons: [COMBAT_WEAPON] };
    h.applyCommand(editBase("A", withWeapon), ACTOR);
    const shrunk: CombatantBase = { ...withWeapon, maxHp: 4 };
    h.applyCommand(editBase("A", shrunk), ACTOR);

    const replayed = h.replay(initial);
    expect(replayed.combatants.A!.base).toEqual(shrunk);
    expect(replayed.combatants.A!.current.hp).toBe(4);
    expect(replayed).toEqual(h.state);
  });
});
