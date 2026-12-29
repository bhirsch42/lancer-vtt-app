/**
 * I/O-free unit tests for the roster CLI's pure core: command construction
 * (`roster-commands`), the in-memory `RosterHistory` driver (apply / per-actor
 * undo / redo / reject-stale, no filesystem), and the computed-stat view. There is no
 * local-authority roster file — the CLI is a ws client of the authoritative
 * server (proven by `backend/src/roster-cli.integration.test.ts`). These cover
 * everything that's a deterministic function of its inputs.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { parseArgs } from "./args";
import { runRoster } from "./roster-cli";
import { emptyRoster, RosterHistory } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { LoadedOverlay, OverlayEntry } from "@lancer-vtt/rules";
import {
  CLI_ACTOR,
  addPilotGear,
  createMech,
  createPilot,
  equipSystem,
  equipWeapon,
  selectFrame,
  setCoreBonus,
  setLevel,
  setLicenseRank,
  setMechSkill,
  setPilotText,
  setTalentRank,
  unequipWeapon,
} from "./roster-commands";
import { findPilot, pilotView, renderPilotView } from "./roster-view";

const EVEREST = "mf_standard_pattern_i_everest";
const BALOR = "mf_balor"; // HORUS, license "balor" — native mounts [Main(0), Heavy(1)]

describe("roster-commands construction", () => {
  test("createPilot defaults actor=cli and owner=null", () => {
    expect(createPilot({ pilotId: "p1", callsign: "Reaper", name: "Jane" })).toEqual({
      type: "create_pilot",
      actorId: CLI_ACTOR,
      pilotId: "p1",
      callsign: "Reaper",
      name: "Jane",
      owner: null,
    });
  });
  test("setLevel", () => {
    expect(setLevel("p1", 3)).toEqual({ type: "set_level", actorId: "cli", pilotId: "p1", level: 3 });
  });
  test("setMechSkill", () => {
    expect(setMechSkill({ pilotId: "p1", skill: "hull", value: 2 })).toEqual({
      type: "set_mech_skill",
      actorId: "cli",
      pilotId: "p1",
      skill: "hull",
      value: 2,
    });
  });
  test("setPilotText", () => {
    expect(setPilotText({ pilotId: "p1", field: "callsign", value: "X" })).toEqual({
      type: "set_pilot_text",
      actorId: "cli",
      pilotId: "p1",
      field: "callsign",
      value: "X",
    });
  });
  test("setLicenseRank", () => {
    expect(setLicenseRank({ pilotId: "p1", licenseId: "blackbeard", rank: 2 })).toEqual({
      type: "set_license_rank",
      actorId: "cli",
      pilotId: "p1",
      licenseId: "blackbeard",
      rank: 2,
    });
  });
  test("setCoreBonus (take, then clear)", () => {
    expect(setCoreBonus({ pilotId: "p1", bonusId: "cb_overpower_caliber", taken: true })).toEqual({
      type: "set_core_bonus",
      actorId: "cli",
      pilotId: "p1",
      bonusId: "cb_overpower_caliber",
      taken: true,
    });
    expect(setCoreBonus({ pilotId: "p1", bonusId: "cb_overpower_caliber", taken: false })).toEqual({
      type: "set_core_bonus",
      actorId: "cli",
      pilotId: "p1",
      bonusId: "cb_overpower_caliber",
      taken: false,
    });
  });
  test("equipWeapon carries the full slot address", () => {
    expect(
      equipWeapon({ pilotId: "p1", mechId: "m1", loadoutId: "l1", mountIdx: 2, slotIdx: 0, weaponId: "w" }),
    ).toEqual({
      type: "equip_weapon",
      actorId: "cli",
      pilotId: "p1",
      mechId: "m1",
      loadoutId: "l1",
      mountIdx: 2,
      slotIdx: 0,
      weaponId: "w",
    });
  });
});

// A single shared compendium for the driver tests (loading is the only "I/O",
// and it's in-process, deterministic, no filesystem of ours).
const compendium = loadCoreCompendium();

describe("RosterHistory — apply / guardrails", () => {
  test("a full legal build lands and computes stats", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "Reaper", name: "Jane" }), CLI_ACTOR);
    h.applyCommand(setLevel("p", 2), CLI_ACTOR);
    h.applyCommand(setMechSkill({ pilotId: "p", skill: "hull", value: 2 }), CLI_ACTOR);
    h.applyCommand(createMech({ pilotId: "p", mechId: "m", loadoutId: "l", name: "Steve" }), CLI_ACTOR);
    h.applyCommand(selectFrame({ pilotId: "p", mechId: "m", frameId: EVEREST }), CLI_ACTOR);
    h.applyCommand(
      equipWeapon({ pilotId: "p", mechId: "m", loadoutId: "l", mountIdx: 2, slotIdx: 0, weaponId: "mw_heavy_machine_gun" }),
      CLI_ACTOR,
    );

    const view = pilotView(h.state.pilots["p"]!, compendium);
    expect(view.mechs).toHaveLength(1);
    // Everest hp 10 + grit 1 + hull*2 (4) = 15.
    expect(view.mechs[0]!.stats!.hp).toBe(15);
    expect(view.mechs[0]!.frameName).toBe("Everest");
  });

  test("HASE over budget is rejected (reducer guardrail surfaces as throw)", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    h.applyCommand(setLevel("p", 0), CLI_ACTOR); // budget 2
    h.applyCommand(setMechSkill({ pilotId: "p", skill: "hull", value: 2 }), CLI_ACTOR); // sum 2 == budget
    expect(() =>
      unwrap(h.applyCommand(setMechSkill({ pilotId: "p", skill: "agi", value: 1 }), CLI_ACTOR)),
    ).toThrow(/exceed budget/);
  });

  test("license rank lands, respects the per-LL budget, and the inverse untakes", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    h.applyCommand(setLevel("p", 2), CLI_ACTOR); // license budget 2
    // GMS is seeded at creation; the budget gates only non-GMS ranks.
    expect(h.state.pilots["p"]!.licenses).toEqual([{ id: "gms", rank: 3 }]);
    h.applyCommand(setLicenseRank({ pilotId: "p", licenseId: "blackbeard", rank: 2 }), CLI_ACTOR);
    expect(h.state.pilots["p"]!.licenses).toEqual([{ id: "gms", rank: 3 }, { id: "blackbeard", rank: 2 }]);
    // The inverse (undo) cleanly untakes the license back to the seeded GMS only.
    // `set_license_rank` is a pilot-record edit → the `pilot:<id>` undo scope.
    h.undo(CLI_ACTOR, "pilot:p");
    expect(h.state.pilots["p"]!.licenses).toEqual([{ id: "gms", rank: 3 }]);
  });

  test("license overspend is rejected (per-LL budget guardrail)", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    h.applyCommand(setLevel("p", 2), CLI_ACTOR); // budget 2
    h.applyCommand(setLicenseRank({ pilotId: "p", licenseId: "blackbeard", rank: 2 }), CLI_ACTOR); // uses 2
    expect(() =>
      unwrap(h.applyCommand(setLicenseRank({ pilotId: "p", licenseId: "nelson", rank: 1 }), CLI_ACTOR)),
    ).toThrow(/exceed budget/);
  });

  test("a license rank above 3 is rejected", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    h.applyCommand(setLevel("p", 12), CLI_ACTOR);
    expect(() =>
      unwrap(h.applyCommand(setLicenseRank({ pilotId: "p", licenseId: "blackbeard", rank: 4 }), CLI_ACTOR)),
    ).toThrow(/out of range/);
  });

  test("an oversized weapon is rejected (size-fit guardrail)", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    h.applyCommand(createMech({ pilotId: "p", mechId: "m", loadoutId: "l", name: "S" }), CLI_ACTOR);
    h.applyCommand(selectFrame({ pilotId: "p", mechId: "m", frameId: EVEREST }), CLI_ACTOR);
    // mount 0 is the Everest's Main mount — a Heavy weapon doesn't fit.
    expect(() =>
      unwrap(h.applyCommand(
        equipWeapon({ pilotId: "p", mechId: "m", loadoutId: "l", mountIdx: 0, slotIdx: 0, weaponId: "mw_heavy_machine_gun" }),
        CLI_ACTOR,
      )),
    ).toThrow(/does not fit/);
  });

  test("core bonus untake → persisted-invalid loadout, surfaced by pilotView/renderPilotView (core-bonus-untake-invalid-loadout, allow-and-flag)", () => {
    // Balor + Improved Armament + a Superheavy braced by the bonus Flex mount, then
    // untake — the CLI's own command-construction + `RosterHistory` path (not the raw
    // `@lancer-vtt/domain` reducer this mirrors in `packages/domain/src/reducer.test.ts`),
    // proving the flag surfaces through `pilotView`/`renderPilotView` exactly like the
    // live `roster show` that `cli/proofs/core-bonus-untake-invalid-loadout.test.ts` drives.
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    h.applyCommand(setLevel("p", 3), CLI_ACTOR); // core-bonus budget floor(3/3)=1; license budget 3
    h.applyCommand(setLicenseRank({ pilotId: "p", licenseId: "balor", rank: 2 }), CLI_ACTOR);
    h.applyCommand(setCoreBonus({ pilotId: "p", bonusId: "cb_improved_armament", taken: true }), CLI_ACTOR);
    h.applyCommand(createMech({ pilotId: "p", mechId: "m", loadoutId: "l", name: "Workhorse" }), CLI_ACTOR);
    h.applyCommand(selectFrame({ pilotId: "p", mechId: "m", frameId: BALOR }), CLI_ACTOR);
    h.applyCommand(
      equipWeapon({ pilotId: "p", mechId: "m", loadoutId: "l", mountIdx: 0, slotIdx: 0, weaponId: "mw_assault_rifle" }),
      CLI_ACTOR,
    );
    h.applyCommand(
      equipWeapon({ pilotId: "p", mechId: "m", loadoutId: "l", mountIdx: 1, slotIdx: 0, weaponId: "mw_cyclone_pulse_rifle" }),
      CLI_ACTOR,
    );

    const before = pilotView(h.state.pilots["p"]!, compendium);
    expect(before.mechs[0]!.violations).toEqual([]);
    expect(renderPilotView(before)).not.toContain("INVALID");

    // Untake — unwrap to prove it's genuinely `ok`, not silently swallowed: `set_core_bonus`
    // never touches the mech, so nothing here can reject.
    unwrap(h.applyCommand(setCoreBonus({ pilotId: "p", bonusId: "cb_improved_armament", taken: false }), CLI_ACTOR));

    const after = pilotView(h.state.pilots["p"]!, compendium);
    expect(after.mechs[0]!.violations).toHaveLength(1);
    expect(after.mechs[0]!.violations[0]!.kind).toBe("superheavy");
    expect(renderPilotView(after)).toContain("⚠ INVALID (superheavy)");
    // Allow-and-flag, never auto-unequip: the Superheavy is still equipped.
    expect(after.mechs[0]!.mounts[1]!.slots[0]!.weaponId).toBe("mw_cyclone_pulse_rifle");

    // Retake clears it.
    unwrap(h.applyCommand(setCoreBonus({ pilotId: "p", bonusId: "cb_improved_armament", taken: true }), CLI_ACTOR));
    const retaken = pilotView(h.state.pilots["p"]!, compendium);
    expect(retaken.mechs[0]!.violations).toEqual([]);
    expect(renderPilotView(retaken)).not.toContain("INVALID");
  });
});

describe("RosterHistory — per-actor undo/redo", () => {
  // Roster undo is sub-partitioned by *scope* within an actor:
  // a pilot-record edit (`set_level`, …) lives in `pilot:<id>`, a mech build edit
  // (`equip_weapon`, …) in `mech:<id>`. The undo/redo/undoState calls name the scope.
  const PILOT_P = "pilot:p";
  const MECH_M = "mech:m";

  test("undo reverts the last command; redo re-applies it", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    h.applyCommand(setLevel("p", 5), CLI_ACTOR);
    expect(h.state.pilots["p"]!.level).toBe(5);

    // undo/redo return the reducer events to broadcast (non-empty = changed).
    expect(unwrap(h.undo(CLI_ACTOR, PILOT_P)).length).toBeGreaterThan(0);
    expect(h.state.pilots["p"]!.level).toBe(0);

    expect(unwrap(h.redo(CLI_ACTOR, PILOT_P)).length).toBeGreaterThan(0);
    expect(h.state.pilots["p"]!.level).toBe(5);
  });

  test("undo with nothing to undo is a no-op (empty events)", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    expect(unwrap(h.undo(CLI_ACTOR, PILOT_P))).toEqual([]);
    // The default (unscoped) stack is likewise empty — roster edits never land there.
    expect(unwrap(h.undo(CLI_ACTOR))).toEqual([]);
  });

  test("a new command clears the redo future", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    h.applyCommand(setLevel("p", 5), CLI_ACTOR);
    h.undo(CLI_ACTOR, PILOT_P);
    expect(h.undoState(CLI_ACTOR, PILOT_P).canRedo).toBe(true);
    h.applyCommand(setLevel("p", 3), CLI_ACTOR); // a fresh command
    expect(h.undoState(CLI_ACTOR, PILOT_P).canRedo).toBe(false);
  });

  test("undo/redo is partitioned per actor", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), "alice");
    h.applyCommand(setLevel("p", 4), "bob");
    // bob undoes his own edit; alice's create stays. Both are pilot-scoped.
    expect(unwrap(h.undo("bob", PILOT_P)).length).toBeGreaterThan(0);
    expect(h.state.pilots["p"]!.level).toBe(0);
    expect(h.state.pilots["p"]).toBeDefined();
    // alice has her own stack (the create's inverse — a delete), independent of bob.
    expect(h.undoState("alice", PILOT_P).canUndo).toBe(true);
    expect(h.undoState("alice", PILOT_P).undoLabel).toBe("delete_pilot"); // inverse of create_pilot
    expect(h.undoState("bob", PILOT_P).canUndo).toBe(false);
  });

  test("equip ↔ unequip round-trips through undo", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    h.applyCommand(createMech({ pilotId: "p", mechId: "m", loadoutId: "l", name: "S" }), CLI_ACTOR);
    h.applyCommand(selectFrame({ pilotId: "p", mechId: "m", frameId: EVEREST }), CLI_ACTOR);
    h.applyCommand(
      equipWeapon({ pilotId: "p", mechId: "m", loadoutId: "l", mountIdx: 2, slotIdx: 0, weaponId: "mw_heavy_machine_gun" }),
      CLI_ACTOR,
    );
    const equipped = () => h.state.pilots["p"]!.mechs[0]!.loadouts[0]!.mounts[2]!.slots[0]!.weaponId;
    expect(equipped()).toBe("mw_heavy_machine_gun");
    // equip_weapon is a mech build edit → the `mech:<id>` scope.
    h.undo(CLI_ACTOR, MECH_M);
    expect(equipped()).toBeNull();
    h.redo(CLI_ACTOR, MECH_M);
    expect(equipped()).toBe("mw_heavy_machine_gun");
    // unequip command also clears it.
    h.applyCommand(unequipWeapon({ pilotId: "p", mechId: "m", loadoutId: "l", mountIdx: 2, slotIdx: 0 }), CLI_ACTOR);
    expect(equipped()).toBeNull();
  });

  test("scope isolation: a mech-scoped undo leaves an intervening pilot edit intact (and vice-versa)", () => {
    // The scope gate at the domain layer: equip a weapon on mech `m`, rename the
    // pilot, then a MECH-scoped UNDO un-equips the weapon WITHOUT reverting the
    // rename; a subsequent PILOT-scoped UNDO reverses the rename.
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "ROOK", name: "J" }), CLI_ACTOR);
    h.applyCommand(createMech({ pilotId: "p", mechId: "m", loadoutId: "l", name: "S" }), CLI_ACTOR);
    h.applyCommand(selectFrame({ pilotId: "p", mechId: "m", frameId: EVEREST }), CLI_ACTOR);
    h.applyCommand(
      equipWeapon({ pilotId: "p", mechId: "m", loadoutId: "l", mountIdx: 2, slotIdx: 0, weaponId: "mw_heavy_machine_gun" }),
      CLI_ACTOR,
    ); // mech:m
    h.applyCommand(setPilotText({ pilotId: "p", field: "callsign", value: "BISHOP" }), CLI_ACTOR); // pilot:p

    const equipped = () => h.state.pilots["p"]!.mechs[0]!.loadouts[0]!.mounts[2]!.slots[0]!.weaponId;
    expect(equipped()).toBe("mw_heavy_machine_gun");
    expect(h.state.pilots["p"]!.callsign).toBe("BISHOP");

    // Mech-scoped undo: un-equips the weapon, the (later) pilot rename is untouched.
    expect(unwrap(h.undo(CLI_ACTOR, MECH_M)).length).toBeGreaterThan(0);
    expect(equipped()).toBeNull();
    expect(h.state.pilots["p"]!.callsign).toBe("BISHOP"); // rename survives the mech undo

    // Pilot-scoped undo: now reverses the rename.
    expect(unwrap(h.undo(CLI_ACTOR, PILOT_P)).length).toBeGreaterThan(0);
    expect(h.state.pilots["p"]!.callsign).toBe("ROOK");
    expect(equipped()).toBeNull(); // mech stays un-equipped (its undo already ran)
  });
});

describe("roster-view — findPilot", () => {
  test("resolves by id and by callsign/name substring", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p1", callsign: "Reaper", name: "Jane Doe" }), CLI_ACTOR);
    expect(findPilot(h.state, "p1")?.id).toBe("p1");
    expect(findPilot(h.state, "reap")?.id).toBe("p1");
    expect(findPilot(h.state, "jane")?.id).toBe("p1");
    expect(findPilot(h.state, "nope")).toBeUndefined();
  });
});

/**
 * **A test-local, in-memory overlay: the FIXTURE pins the verdicts, never the shipped pack.**
 *
 * These tests prove the ⚠ marker MECHANISM renders truthfully — that `pilotView` asks
 * `mechanizationDetail` per item and that `renderPilotView` puts the suffix on exactly the
 * flagged rows. They do not need, and must not depend on, real shipped content: every entity
 * that is `unmechanized` is by definition a candidate for authoring, so any assertion
 * pinning a real entity's verdict is falsified by the ordinary act of authoring it — which has
 * already happened to `pg_thermite_charge` and `ms_manipulators`.
 *
 * So the overlay below is built in memory and carries exactly what the fixture says it carries.
 * The entity ids are still REAL (their RAW mechanical content comes from `lancer-data` via
 * `loadCoreCompendium`, which no pack authoring can move), so the `unmechanized` half is a real
 * classifier verdict over real content — only the overlay side is fixture-controlled.
 *
 * The one place in this repo deliberately allowed to redden when content is authored is
 * `packages/rules/src/encounter/effects/mechanizationCensus.pin.test.ts` — the intentional
 * canary. A marker test is not that place.
 */
function mechanizedEntry(id: string): OverlayEntry {
  // `mechanizationDetail` keys on `effects.length` alone, so one minimal, schema-shaped
  // modifier clause is the whole declaration. Its content is never read here.
  return { id, effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] };
}

/** An overlay in which EXACTLY `mechanizedIds` carry a non-empty entry, and nothing else does. */
function fixtureOverlay(mechanizedIds: readonly string[]): LoadedOverlay {
  const overlay: LoadedOverlay = {};
  for (const id of mechanizedIds) overlay[id] = mechanizedEntry(id);
  return overlay;
}

// The discrimination pair, driven from the fixture in BOTH directions below.
const MARKED_TALENT = "t_black_thumb"; // rank 1 carries real `active_effects` and no `integrated`
const MARKED_SYSTEM = "ms_manipulators"; // carries a real non-blank `effect` and no `bonuses`
// The third, independent control: mechanized through the construction-lane `bonuses[]` vector,
// which reads the compendium and never consults the overlay — so it stays `false` under BOTH
// halves of the pair, proving the fixture isn't simply flipping every row at once.
const VECTOR_GEAR = "pg_light_hardsuit";

describe("pilotView / renderPilotView — the unmechanized-content-diagnostic per-item ⚠ fiction-only marker (talents/systems/gear, D3/D6)", () => {
  test("no `overlay` argument → every mark is null and NOTHING renders — pilotView/renderPilotView behave exactly as before this project touched the file", () => {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    unwrap(h.applyCommand(setTalentRank({ pilotId: "p", talentId: "t_black_thumb", rank: 1 }), CLI_ACTOR));
    unwrap(h.applyCommand(addPilotGear({ pilotId: "p", gearId: "pg_thermite_charge" }), CLI_ACTOR));

    const view = pilotView(h.state.pilots["p"]!, compendium); // no overlay
    expect(view.talents).toHaveLength(1);
    expect(view.talents[0]!.fictionOnly).toBeNull();
    expect(view.gear).toHaveLength(1);
    expect(view.gear[0]!.fictionOnly).toBeNull();
    expect(renderPilotView(view)).not.toContain("fiction-only");
  });

  /** The pilot both halves of the discrimination pair run against — one talent rank, one gear item, one mech system. */
  function fixturePilot(): RosterHistory {
    const h = new RosterHistory(emptyRoster(), compendium);
    h.applyCommand(createPilot({ pilotId: "p", callsign: "R", name: "J" }), CLI_ACTOR);
    h.applyCommand(createMech({ pilotId: "p", mechId: "m", loadoutId: "l", name: "Rig" }), CLI_ACTOR);
    unwrap(h.applyCommand(selectFrame({ pilotId: "p", mechId: "m", frameId: EVEREST }), CLI_ACTOR));
    unwrap(h.applyCommand(setTalentRank({ pilotId: "p", talentId: MARKED_TALENT, rank: 1 }), CLI_ACTOR));
    unwrap(h.applyCommand(equipSystem({ pilotId: "p", mechId: "m", loadoutId: "l", systemId: MARKED_SYSTEM }), CLI_ACTOR));
    unwrap(h.applyCommand(addPilotGear({ pilotId: "p", gearId: VECTOR_GEAR }), CLI_ACTOR));
    return h;
  }

  test("the fixture leaves the pair UNMECHANIZED → the marker is TRUE on the talent rank and the system, and the rendered rows carry the suffix", () => {
    const h = fixturePilot();
    const view = pilotView(h.state.pilots["p"]!, compendium, fixtureOverlay([]));

    expect(view.talents.find((t) => t.talentId === MARKED_TALENT && t.rank === 1)?.fictionOnly).toBe(true);
    expect(view.mechs[0]!.systems.find((s) => s.id === MARKED_SYSTEM)?.fictionOnly).toBe(true);
    // The vector control is FALSE even here — mechanized off the compendium's `bonuses[]`, with
    // no overlay entry at all — so "true" above is not simply "the overlay is empty".
    expect(view.gear.find((g) => g.id === VECTOR_GEAR)?.fictionOnly).toBe(false);

    const rendered = renderPilotView(view);
    expect(rendered).toContain("⚠ fiction-only in this client");
    // The suffix lands on the FLAGGED rows and on nothing else.
    const lineFor = (needle: string) => rendered.split("\n").find((l) => l.includes(needle));
    // Guard the NEGATIVE first: a `find` that matched nothing returns undefined, and
    // `expect(undefined).not.toContain(...)` would pass vacuously with the row absent entirely.
    expect(lineFor("Light Hardsuit")).toBeDefined();
    expect(lineFor("Black Thumb")).toContain("⚠ fiction-only in this client");
    expect(lineFor("Manipulators")).toContain("⚠ fiction-only in this client");
    expect(lineFor("Light Hardsuit")).not.toContain("fiction-only");
  });

  test("the fixture MECHANIZES the same pair (a non-empty in-memory overlay entry each) → the marker flips to FALSE and NOTHING renders the suffix — the marker-false half of the pair", () => {
    const h = fixturePilot();
    const view = pilotView(h.state.pilots["p"]!, compendium, fixtureOverlay([`${MARKED_TALENT}:1`, MARKED_SYSTEM]));

    expect(view.talents.find((t) => t.talentId === MARKED_TALENT && t.rank === 1)?.fictionOnly).toBe(false);
    expect(view.mechs[0]!.systems.find((s) => s.id === MARKED_SYSTEM)?.fictionOnly).toBe(false);
    expect(view.gear.find((g) => g.id === VECTOR_GEAR)?.fictionOnly).toBe(false);

    // Not `null` — the marks are computed (an overlay WAS passed), they just came out false.
    for (const mark of [
      view.talents[0]!.fictionOnly,
      view.mechs[0]!.systems[0]!.fictionOnly,
      view.gear[0]!.fictionOnly,
    ]) {
      expect(mark).toBe(false);
    }
    expect(renderPilotView(view)).not.toContain("fiction-only");
  });
});

// player-credential Phase 2.1/2.4: `resolveCredential` runs before `WsRosterDriver.connect`
// opens anything, so a malformed --as/--host-key combination is a usage error even
// against an unreachable server (no live backend needed for this test).
describe("runRoster — a malformed --as/--host-key combination is a usage error, never a transport error", () => {
  test("--as and --host-key together -> EXIT.usage (2), before any connection is attempted", async () => {
    const code = await runRoster(
      parseArgs(["roster", "ls", "--as", "alice", "--host-key", "gm", "--server", "ws://localhost:1"]),
      true,
      {},
    );
    expect(code).toBe(2);
  });
});
