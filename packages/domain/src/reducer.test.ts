/**
 * Roster reducer tests.
 *
 * Three pillars:
 *   1. Every command's inverse round-trips: apply → apply(inverse) returns the
 *      original RAW state (deep-equal).
 *   2. Illegal commands are rejected with a `CommandError` (HASE over budget,
 *      oversized weapon, double-occupied slot, out-of-range skill/level, unknown
 *      ids, missing content).
 *   3. The reference-dependent rules are exercised against the REAL compendium
 *      (Everest + known weapons), so size-fit genuinely runs.
 */

import { describe, expect, test } from "bun:test";
import { CommandError, unwrap, type ApplyCtx, type Result } from "@lancer-vtt/shared";
import { Compendium, MissingContentError, loadCoreCompendium, parsePack } from "@lancer-vtt/compendium";
import { emptyRoster, migrate } from "./migrate";
import { resolveActiveMechId } from "./activeMech";
import { applyRoster } from "./reducer";
import { checkLoadoutInvariants, flexSlot1Locked, loadoutViolations, superheavyBraceState } from "./loadoutInvariants";
import { computeSpUsed } from "./sp";
import { composedMounts } from "./composedMounts";
import { isIntegratedTalentItem } from "./talentIntegratedGear";
import type { ChosenDamageType, MechData, PrototypeConfig, RosterCommand, RosterState } from "./index";

// ── Fixtures ────────────────────────────────────────────────────────────────

/**
 * Assert an `applyRoster` result is an *expected rejection* (`ok: false`) carrying
 * a `CommandError` — the Result-channel equivalent of `.toThrow(CommandError)`. Don't
 * `unwrap` an expected rejection; branch on `!ok`.
 */
function expectRejected<V>(r: Result<V, CommandError>): CommandError {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error("expected a rejection, got ok");
  expect(r.error).toBeInstanceOf(CommandError);
  return r.error;
}

const compendium: Compendium = loadCoreCompendium();
const ctx: ApplyCtx = { compendium };

const EVEREST = "mf_standard_pattern_i_everest";
const BALOR = "mf_balor"; // HORUS, license "balor", mounts [Main, Heavy] — 2 native, under the Improved Armament <3 cap
const W_MAIN = "mw_assault_rifle"; // size Main
const W_HEAVY = "mw_anti_materiel_rifle"; // size Heavy
const W_AUX = "mw_missile_rack"; // size Auxiliary
const W_SUPER = "mw_cyclone_pulse_rifle"; // size Superheavy

// Systems. These carry their own licenses, so the
// SP/mod-gate fixtures below earn those ranks (see `rosterWithFrameLicensed`) and
// run at level 6, where Everest's SP budget is 9 (frame.sp 6 + grit 3 + sys 0).
const SYS_SP4 = "ms_deep_well_heat_sink"; // sp 4, license tokugawa@2
const SYS_SP1 = "ms_custom_paint_job"; // sp 1, GMS (license-free)

// Weapon mods. `mw_assault_rifle` is type "Rifle".
const MOD_RIFLE = "wm_nanocomposite_adaptation"; // sp 2, allowed includes "Rifle", license balor@2
const MOD_MELEE = "wm_thermal_charge"; // sp 2, allowed ["Melee"] — does NOT fit a Rifle, license nelson@2

// The licenses the SP/mod fixtures must earn so the equip gate passes and the
// SP/type/budget gates under test are the ones actually exercised (level 6 → 6 ranks
// afford tokugawa 2 + balor 2 + nelson 2 = 6, the budget exactly).
const FIXTURE_LICENSES: { id: string; rank: number }[] = [
  { id: "tokugawa", rank: 2 },
  { id: "balor", rank: 2 },
  { id: "nelson", rank: 2 },
];

const A = "actor-1"; // issuing actor

/** Apply a sequence of commands; return the final state. */
function run(state: RosterState, cmds: RosterCommand[], c: ApplyCtx = ctx): RosterState {
  let s = state;
  for (const cmd of cmds) s = unwrap(applyRoster(s, cmd, c)).state;
  return s;
}

/** A roster with one pilot (PID) and one frameless mech (MID/LID). */
function rosterWithMech(): RosterState {
  return run(emptyRoster(), [
    { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
    { type: "create_mech", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", name: "Mech-1" },
  ]);
}

/** A roster whose mech has Everest selected (mounts materialized). */
function rosterWithFrame(): RosterState {
  return run(rosterWithMech(), [
    { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
  ]);
}

/** A roster whose mech has an assault rifle equipped in mount 0 / slot 0 (Main). */
function rosterWithWeapon(): RosterState {
  return run(rosterWithFrame(), [
    { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
  ]);
}

/**
 * A roster whose Everest mech is held by a level-6 pilot who has EARNED the licenses
 * the SP/mod fixtures equip (tokugawa/balor/nelson, rank 2 each — the whole level-6
 * budget). The Phase-2 equip gate passes, so the SP/type/budget gates below are the
 * ones actually under test. SP budget here is 9 (frame.sp 6 + grit 3).
 */
function rosterWithFrameLicensed(): RosterState {
  return run(rosterWithMech(), [
    { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
    ...FIXTURE_LICENSES.map((l) => ({
      type: "set_license_rank" as const, actorId: A, pilotId: "PID", licenseId: l.id, rank: l.rank,
    })),
    { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
  ]);
}

/** `rosterWithFrameLicensed` with the GMS assault rifle equipped in mount 0 / slot 0. */
function rosterWithWeaponLicensed(): RosterState {
  return run(rosterWithFrameLicensed(), [
    { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
  ]);
}

/**
 * Distinct, NON-unique SP-2 mech systems, each from a different rank-1 license, used to
 * FILL the SP budget without tripping the Unique invariant (unique-tag-enforcement).
 * The old SP-budget fixtures stacked the same SP-4 system (`ms_deep_well_heat_sink`,
 * which is `tg_unique`) — now illegal — so they fill with these instead. Four give 8 SP
 * (≤ the level-6 Everest budget of 9); a fifth pushes used to 10 (> 9). None is `tg_ai`.
 */
const SP_FILLERS: { sys: string; lic: string }[] = [
  { sys: "ms_ferrous_lash", lic: "black-witch" }, // sp 2
  { sys: "ms_tracking_bug", lic: "death-s-head" }, // sp 2
  { sys: "ms_lotus_projector", lic: "swallowtail" }, // sp 2
  { sys: "ms_sentinel_drone", lic: "gorgon" }, // sp 2
  { sys: "ms_hive_drone", lic: "balor" }, // sp 2
];

/** Equip the first `n` SP-fillers (each sp 2) onto a loadout. */
function equipFillers(n: number): RosterCommand[] {
  return SP_FILLERS.slice(0, n).map((f) => ({
    type: "equip_system" as const, actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: f.sys,
  }));
}

/** Earn rank 1 in the first `n` SP-fillers' licenses (1 rank each). */
function earnFillerLicenses(n: number): RosterCommand[] {
  return SP_FILLERS.slice(0, n).map((f) => ({
    type: "set_license_rank" as const, actorId: A, pilotId: "PID", licenseId: f.lic, rank: 1,
  }));
}

/** Assert that `cmd` against `state` round-trips: apply then apply(inverse) === state. */
function expectRoundTrip(state: RosterState, cmd: RosterCommand, c: ApplyCtx = ctx): void {
  const fwd = unwrap(applyRoster(state, cmd, c));
  const back = unwrap(applyRoster(fwd.state, fwd.inverse, c));
  expect(back.state).toEqual(state);
}

// ── 1. Round-trips ──────────────────────────────────────────────────────────

describe("inverse round-trips", () => {
  test("create_pilot ↔ delete_pilot", () => {
    expectRoundTrip(emptyRoster(), {
      type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A,
    });
  });

  test("delete_pilot ↔ restore_pilot (lossless, with built mech)", () => {
    const s = rosterWithFrame();
    // equip a weapon so the captured subtree is non-trivial
    const built = unwrap(applyRoster(s, {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_MAIN,
    }, ctx)).state;
    expectRoundTrip(built, { type: "delete_pilot", actorId: A, pilotId: "PID" });
  });

  test("set_pilot_text ↔ set_pilot_text", () => {
    const s = rosterWithMech();
    expectRoundTrip(s, { type: "set_pilot_text", actorId: A, pilotId: "PID", field: "callsign", value: "BISHOP" });
    expectRoundTrip(s, { type: "set_pilot_text", actorId: A, pilotId: "PID", field: "name", value: "Beth" });
  });

  test("set_pilot_text sets/clears freeform `notes` (freeform-notes Phase 1)", () => {
    const s = rosterWithMech();
    expect(s.pilots.PID!.notes).toBeUndefined();
    // Setting notes on a pilot that had none writes the value onto the record; its inverse
    // clears back to "" (the documented "unset" equivalent for an optional text field,
    // mirroring `image`/`background` — that's why an absent→set round-trip can't be exact-
    // equality tested).
    const set = unwrap(applyRoster(s, { type: "set_pilot_text", actorId: A, pilotId: "PID", field: "notes", value: "Remember: don't trust the broker." }));
    expect(set.state.pilots.PID!.notes).toBe("Remember: don't trust the broker.");
    expect(set.inverse).toEqual({ type: "set_pilot_text", actorId: A, pilotId: "PID", field: "notes", value: "" });
    const cleared = unwrap(applyRoster(set.state, set.inverse));
    expect(cleared.state.pilots.PID!.notes).toBe("");
    // From a state that already carries notes, replacing them round-trips exactly (prev is a
    // real string) — including a multi-line value, since notes are the one field that carries
    // real `\n`s (rendered via `UserText`'s `white-space: pre-wrap`, never `RulesText`).
    expectRoundTrip(set.state, { type: "set_pilot_text", actorId: A, pilotId: "PID", field: "notes", value: "Multi-line.\nSecond line." });
  });

  test("set_pilot_background preserves selected-pack provenance and custom values", () => {
    const s = rosterWithMech();
    const selected = { type: "set_pilot_background" as const, actorId: A, pilotId: "PID", name: "Colonist", ref: { id: "bg_colonist", packId: "Lancer Core Book@4.0.5" } };
    const selectedState = unwrap(applyRoster(s, selected)).state;
    expect(selectedState.pilots.PID!.background).toBe("Colonist");
    expect(selectedState.pilots.PID!.backgroundRef).toEqual(selected.ref);
    expectRoundTrip(s, selected);

    // A legacy/free-text name has no ref and is intentionally retained as a custom origin.
    const custom = unwrap(applyRoster(selectedState, { type: "set_pilot_background", actorId: A, pilotId: "PID", name: "Station archivist" }));
    expect(custom.state.pilots.PID!.background).toBe("Station archivist");
    expect(custom.state.pilots.PID!.backgroundRef).toBeUndefined();
  });

  test("set_pilot_bondmate names another pilot, round-trips, clears, and refuses itself or a stranger", () => {
    const s = unwrap(applyRoster(rosterWithMech(), { type: "create_pilot", actorId: A, pilotId: "MATE", callsign: "LRB", name: "Bus", owner: A })).state;
    const named = unwrap(applyRoster(s, { type: "set_pilot_bondmate", actorId: A, pilotId: "PID", bondmate: "MATE" }));
    expect(named.state.pilots.PID!.bondmate).toBe("MATE");
    expectRoundTrip(s, { type: "set_pilot_bondmate", actorId: A, pilotId: "PID", bondmate: "MATE" });
    expectRoundTrip(named.state, { type: "set_pilot_bondmate", actorId: A, pilotId: "PID" });
    expect(unwrap(applyRoster(named.state, { type: "set_pilot_bondmate", actorId: A, pilotId: "PID" })).state.pilots.PID!.bondmate).toBeUndefined();
    expectRejected(applyRoster(s, { type: "set_pilot_bondmate", actorId: A, pilotId: "PID", bondmate: "PID" }));
    expectRejected(applyRoster(s, { type: "set_pilot_bondmate", actorId: A, pilotId: "PID", bondmate: "NOBODY" }));
  });

  test("set_pilot_hp carries a pilot's HP, round-trips, clears, and refuses a non-whole or negative value", () => {
    const s = rosterWithMech();
    const hurt = unwrap(applyRoster(s, { type: "set_pilot_hp", actorId: A, pilotId: "PID", hp: 5 }));
    expect(hurt.state.pilots.PID!.currentHp).toBe(5);
    expectRoundTrip(s, { type: "set_pilot_hp", actorId: A, pilotId: "PID", hp: 5 });
    expectRoundTrip(hurt.state, { type: "set_pilot_hp", actorId: A, pilotId: "PID" });
    expect(unwrap(applyRoster(hurt.state, { type: "set_pilot_hp", actorId: A, pilotId: "PID" })).state.pilots.PID!.currentHp).toBeUndefined();
    expect(unwrap(applyRoster(s, { type: "set_pilot_hp", actorId: A, pilotId: "PID", hp: 0 })).state.pilots.PID!.currentHp).toBe(0);
    expectRejected(applyRoster(s, { type: "set_pilot_hp", actorId: A, pilotId: "PID", hp: -1 }));
    expectRejected(applyRoster(s, { type: "set_pilot_hp", actorId: A, pilotId: "PID", hp: 2.5 }));
    expectRejected(applyRoster(s, { type: "set_pilot_hp", actorId: A, pilotId: "NOBODY", hp: 5 }));
  });

  test("set_pilot_text sets/clears the portrait `image` field (file-uploading Phase 2)", () => {
    const s = rosterWithMech();
    const url = "/api/uploads/pilot-portraits/PID.png";
    // Setting the image on a pilot that had none writes the server-relative URL onto the record;
    // its inverse clears back to "" (the documented "unset" equivalent for an optional text field,
    // mirroring `background` — that's why an absent→set round-trip can't be exact-equality tested).
    const set = unwrap(applyRoster(s, { type: "set_pilot_text", actorId: A, pilotId: "PID", field: "image", value: url }));
    expect(set.state.pilots.PID!.image).toBe(url);
    expect(set.inverse).toEqual({ type: "set_pilot_text", actorId: A, pilotId: "PID", field: "image", value: "" });
    const cleared = unwrap(applyRoster(set.state, set.inverse));
    expect(cleared.state.pilots.PID!.image).toBe("");
    // From a state that already carries an image, replacing it round-trips exactly (prev is a real string).
    expectRoundTrip(set.state, { type: "set_pilot_text", actorId: A, pilotId: "PID", field: "image", value: "/api/uploads/pilot-portraits/PID.webp" });
  });

  test("set_level ↔ set_level", () => {
    const s = rosterWithMech();
    expectRoundTrip(s, { type: "set_level", actorId: A, pilotId: "PID", level: 5 });
  });

  test("set_mech_skill ↔ set_mech_skill", () => {
    const s = run(rosterWithMech(), [{ type: "set_level", actorId: A, pilotId: "PID", level: 6 }]);
    expectRoundTrip(s, { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "hull", value: 3 });
  });

  test("create_mech ↔ delete_mech", () => {
    const s = run(emptyRoster(), [
      { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "R", name: "A", owner: A },
    ]);
    expectRoundTrip(s, {
      type: "create_mech", actorId: A, pilotId: "PID", mechId: "M2", loadoutId: "L2", name: "M",
    });
  });

  test("delete_mech ↔ restore_mech (lossless, with weapon)", () => {
    const built = unwrap(applyRoster(rosterWithFrame(), {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 2, slotIdx: 0, weaponId: W_HEAVY,
    }, ctx)).state;
    expectRoundTrip(built, { type: "delete_mech", actorId: A, pilotId: "PID", mechId: "MID" });
  });

  test("rename_mech ↔ rename_mech", () => {
    expectRoundTrip(rosterWithMech(), {
      type: "rename_mech", actorId: A, pilotId: "PID", mechId: "MID", name: "Daisy",
    });
  });

  test("set_mech_image applies, clears via inverse, and round-trips from a real prior value", () => {
    const s = rosterWithMech();
    const url = "/api/uploads/mech-portraits/MID.png";
    // Setting the image on a mech that had none writes the server-relative URL onto the record;
    // its inverse clears back to "" (the documented "unset" equivalent for an optional field,
    // mirroring `set_pilot_text`'s `image` field — that's why an absent→set round-trip can't be
    // exact-equality tested).
    const set = unwrap(applyRoster(s, { type: "set_mech_image", actorId: A, pilotId: "PID", mechId: "MID", image: url }));
    expect(set.state.pilots.PID!.mechs[0]!.image).toBe(url);
    expect(set.inverse).toEqual({ type: "set_mech_image", actorId: A, pilotId: "PID", mechId: "MID", image: "" });
    const cleared = unwrap(applyRoster(set.state, set.inverse));
    expect(cleared.state.pilots.PID!.mechs[0]!.image).toBe("");
    // From a state that already carries an image, replacing it round-trips exactly (prev is a real string).
    expectRoundTrip(set.state, { type: "set_mech_image", actorId: A, pilotId: "PID", mechId: "MID", image: "/api/uploads/mech-portraits/MID.webp" });
  });

  test("set_mech_notes sets/clears freeform notes and round-trips exactly from a real prior value", () => {
    const s = rosterWithMech();
    expect(s.pilots.PID!.mechs[0]!.notes).toBeUndefined();
    // Setting notes on a mech that had none writes the value onto the record; its inverse
    // clears back to "" (the documented "unset" equivalent for an optional field, mirroring
    // `set_mech_image`/`set_pilot_text` — that's why an absent→set round-trip can't be
    // exact-equality tested).
    const set = unwrap(applyRoster(s, { type: "set_mech_notes", actorId: A, pilotId: "PID", mechId: "MID", notes: "Remember: don't trust the broker." }));
    expect(set.state.pilots.PID!.mechs[0]!.notes).toBe("Remember: don't trust the broker.");
    expect(set.inverse).toEqual({ type: "set_mech_notes", actorId: A, pilotId: "PID", mechId: "MID", notes: "" });
    const cleared = unwrap(applyRoster(set.state, set.inverse));
    expect(cleared.state.pilots.PID!.mechs[0]!.notes).toBe("");
    // From a state that already carries notes, replacing them round-trips exactly (prev is a
    // real string) — including a multi-line value (rendered via `UserText`'s
    // `white-space: pre-wrap`, never `RulesText`).
    expectRoundTrip(set.state, { type: "set_mech_notes", actorId: A, pilotId: "PID", mechId: "MID", notes: "Multi-line.\nSecond line." });
  });

  test("set_mech_prototype sets, replaces and clears the Engineer's settings; undo is the prior value; a bad shape is refused", () => {
    const s = rosterWithMech();
    const set = unwrap(applyRoster(s, { type: "set_mech_prototype", actorId: A, pilotId: "PID", mechId: "MID", prototype: { revisions: ["optics", "computer"], limitedUses: 6 } }));
    expect(set.state.pilots.PID!.mechs[0]!.prototype).toEqual({ revisions: ["optics", "computer"], limitedUses: 6 });
    expect(set.inverse).toEqual({ type: "set_mech_prototype", actorId: A, pilotId: "PID", mechId: "MID" });
    expect(unwrap(applyRoster(set.state, set.inverse)).state).toEqual(s);
    expectRoundTrip(set.state, { type: "set_mech_prototype", actorId: A, pilotId: "PID", mechId: "MID", prototype: { revisions: ["computer", "shielding"] } });
    expectRoundTrip(set.state, { type: "set_mech_prototype", actorId: A, pilotId: "PID", mechId: "MID" });
    expectRoundTrip(set.state, { type: "set_mech_prototype", actorId: A, pilotId: "PID", mechId: "MID", prototype: { weaponType: "Melee", damageType: "energy", limitedUses: 4 } });
    for (const prototype of [{ revisions: ["optics" as const] }, { revisions: ["optics" as const, "optics" as const] }, { limitedUses: 0 }, { limitedUses: 2.5 }]) {
      expect(applyRoster(s, { type: "set_mech_prototype", actorId: A, pilotId: "PID", mechId: "MID", prototype }).ok).toBe(false);
    }
    // Off-list types (a wire payload is untyped JSON).
    for (const prototype of [{ weaponType: "Special" }, { damageType: "variable" }, { damageType: "burn" }] as unknown as PrototypeConfig[]) {
      expect(applyRoster(s, { type: "set_mech_prototype", actorId: A, pilotId: "PID", mechId: "MID", prototype }).ok).toBe(false);
    }
  });

  test("set_pilot_gear_damage_type picks, replaces and clears a held Signature's type; undo is the prior value; unheld gear and off-list types are refused", () => {
    const s = unwrap(applyRoster(rosterWithMech(), { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: "pg_light_signature" }, ctx)).state;
    const set = unwrap(applyRoster(s, { type: "set_pilot_gear_damage_type", actorId: A, pilotId: "PID", gearId: "pg_light_signature", damageType: "energy" }));
    expect(set.state.pilots.PID!.gearDamageTypes).toEqual({ pg_light_signature: "energy" });
    expect(set.inverse).toEqual({ type: "set_pilot_gear_damage_type", actorId: A, pilotId: "PID", gearId: "pg_light_signature" });
    expect(unwrap(applyRoster(set.state, set.inverse)).state).toEqual(s);
    expectRoundTrip(set.state, { type: "set_pilot_gear_damage_type", actorId: A, pilotId: "PID", gearId: "pg_light_signature", damageType: "kinetic" });
    expectRoundTrip(set.state, { type: "set_pilot_gear_damage_type", actorId: A, pilotId: "PID", gearId: "pg_light_signature" });
    expect(applyRoster(s, { type: "set_pilot_gear_damage_type", actorId: A, pilotId: "PID", gearId: "pg_medium_signature", damageType: "energy" }).ok).toBe(false);
    expect(applyRoster(s, { type: "set_pilot_gear_damage_type", actorId: A, pilotId: "PID", gearId: "pg_light_signature", damageType: "burn" as ChosenDamageType }).ok).toBe(false);
  });

  test("set_active_mech ↔ set_active_mech (from an explicit prior)", () => {
    // Two mechs, MID explicitly active; switching to M2 inverts back to MID exactly.
    const s = run(rosterWithMech(), [
      { type: "create_mech", actorId: A, pilotId: "PID", mechId: "M2", loadoutId: "L2", name: "Mech-2" },
      { type: "set_active_mech", actorId: A, pilotId: "PID", mechId: "MID" },
    ]);
    expectRoundTrip(s, { type: "set_active_mech", actorId: A, pilotId: "PID", mechId: "M2" });
  });

  test("select_frame ↔ restore_loadout (from frameless)", () => {
    expectRoundTrip(rosterWithMech(), {
      type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST,
    });
  });

  test("select_frame ↔ restore_loadout (frame change preserves prior weapons on undo)", () => {
    const built = unwrap(applyRoster(rosterWithFrame(), {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_MAIN,
    }, ctx)).state;
    // re-selecting the same frame clears weapons; undo must restore them
    expectRoundTrip(built, {
      type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST,
    });
  });

  test("equip_weapon ↔ unequip_weapon", () => {
    expectRoundTrip(rosterWithFrame(), {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_MAIN,
    });
  });

  test("unequip_weapon ↔ equip_weapon (re-equips displaced weapon)", () => {
    const equipped = unwrap(applyRoster(rosterWithFrame(), {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 2, slotIdx: 0, weaponId: W_SUPER,
    }, ctx)).state;
    expectRoundTrip(equipped, {
      type: "unequip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 2, slotIdx: 0,
    });
  });

  test("unequip on an empty slot round-trips as a no-op", () => {
    expectRoundTrip(rosterWithFrame(), {
      type: "unequip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0,
    });
  });

  test("a batch round-trips atomically", () => {
    const s = rosterWithFrame();
    const batch: RosterCommand = {
      type: "batch",
      commands: [
        { type: "set_level", actorId: A, pilotId: "PID", level: 4 },
        { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "hull", value: 2 },
        { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
      ],
    };
    expectRoundTrip(s, batch);
  });
});

describe("active mech", () => {
  test("resolveActiveMechId falls back to the first mech when unset", () => {
    expect(resolveActiveMechId(rosterWithMech().pilots["PID"]!)).toBe("MID");
  });

  test("set_active_mech points the resolver at the chosen mech", () => {
    const s = run(rosterWithMech(), [
      { type: "create_mech", actorId: A, pilotId: "PID", mechId: "M2", loadoutId: "L2", name: "Mech-2" },
      { type: "set_active_mech", actorId: A, pilotId: "PID", mechId: "M2" },
    ]);
    expect(resolveActiveMechId(s.pilots["PID"]!)).toBe("M2");
  });

  test("a deleted active mech falls back (no dangling), and undo restores it", () => {
    const active = run(rosterWithMech(), [
      { type: "create_mech", actorId: A, pilotId: "PID", mechId: "M2", loadoutId: "L2", name: "Mech-2" },
      { type: "set_active_mech", actorId: A, pilotId: "PID", mechId: "M2" },
    ]);
    const afterDelete = run(active, [{ type: "delete_mech", actorId: A, pilotId: "PID", mechId: "M2" }]);
    expect(resolveActiveMechId(afterDelete.pilots["PID"]!)).toBe("MID"); // dangling M2 → fallback
  });

  test("rejects activating a mech the pilot doesn't own", () => {
    expectRejected(applyRoster(rosterWithMech(), {
      type: "set_active_mech", actorId: A, pilotId: "PID", mechId: "nope",
    }, ctx));
  });
});

// ── 2. Rule enforcement (rejections) ──────────────────────────────────────────

describe("HASE budget (raw-only, no ctx)", () => {
  test("rejects allocation over 2 + level", () => {
    // level 0 → budget 2. Set hull=1, agi=1 (sum 2, ok), then sys=1 → 3 > 2.
    const s = run(rosterWithMech(), [
      { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "hull", value: 1 },
      { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "agi", value: 1 },
    ]);
    expectRejected(
      applyRoster(s, { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "sys", value: 1 }),
    );
  });

  test("allows allocation exactly at budget", () => {
    const s = run(rosterWithMech(), [{ type: "set_level", actorId: A, pilotId: "PID", level: 1 }]);
    // budget = 3: hull1 agi1 sys1 = 3
    const ok = run(s, [
      { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "hull", value: 1 },
      { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "agi", value: 1 },
      { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "sys", value: 1 },
    ]);
    expect(ok.pilots.PID!.mechSkills).toEqual({ hull: 1, agi: 1, sys: 1, eng: 0 });
  });

  test("rejects a skill above 6 or below 0", () => {
    const s = run(rosterWithMech(), [{ type: "set_level", actorId: A, pilotId: "PID", level: 12 }]);
    expectRejected(applyRoster(s, { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "hull", value: 7 }));
    expectRejected(applyRoster(s, { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "hull", value: -1 }));
  });
});

describe("level bounds + budget interaction", () => {
  test("rejects level out of 0–12", () => {
    const s = rosterWithMech();
    expectRejected(applyRoster(s, { type: "set_level", actorId: A, pilotId: "PID", level: 13 }));
    expectRejected(applyRoster(s, { type: "set_level", actorId: A, pilotId: "PID", level: -1 }));
  });

  test("rejects lowering level below what the current HASE allocation needs", () => {
    // level 6 (budget 9), allocate 5; dropping to level 1 (budget 4) would orphan it.
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "hull", value: 5 },
    ]);
    expectRejected(applyRoster(s, { type: "set_level", actorId: A, pilotId: "PID", level: 1 }));
  });
});

describe("equip: size-fit (reference-dependent, real compendium)", () => {
  test("a Main weapon fits a Main slot", () => {
    const r = unwrap(applyRoster(rosterWithFrame(), {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_MAIN,
    }, ctx));
    expect(r.state.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!.weaponId).toBe(W_MAIN);
  });

  test("a Heavy weapon does NOT fit a Main slot", () => {
    expectRejected(
      applyRoster(rosterWithFrame(), {
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
        mountIdx: 0, slotIdx: 0, weaponId: W_HEAVY,
      }, ctx),
    );
  });

  test("a Superheavy weapon fits a Heavy slot but a Main weapon-sized rule still gates a Main slot", () => {
    // Superheavy into the Everest Heavy mount (index 2) is allowed.
    const r = unwrap(applyRoster(rosterWithFrame(), {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 2, slotIdx: 0, weaponId: W_SUPER,
    }, ctx));
    expect(r.state.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[2]!.slots[0]!.weaponId).toBe(W_SUPER);
  });

  test("an Aux weapon fits the Flex slot", () => {
    const r = unwrap(applyRoster(rosterWithFrame(), {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 1, slotIdx: 0, weaponId: W_AUX,
    }, ctx));
    expect(r.state.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[0]!.weaponId).toBe(W_AUX);
  });
});

describe("equip: slot occupancy (raw-only)", () => {
  test("rejects equipping into an already-occupied slot", () => {
    const occupied = unwrap(applyRoster(rosterWithFrame(), {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_MAIN,
    }, ctx)).state;
    expectRejected(
      applyRoster(occupied, {
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
        mountIdx: 0, slotIdx: 0, weaponId: W_AUX,
      }, ctx),
    );
  });
});

describe("equip: missing content + missing ctx", () => {
  test("equip with no frame picked rejects (no mount at index)", () => {
    expectRejected(
      applyRoster(rosterWithMech(), {
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
        mountIdx: 0, slotIdx: 0, weaponId: W_MAIN,
      }, ctx),
    );
  });

  test("equip an unknown weapon id raises MissingContentError", () => {
    expect(() =>
      unwrap(applyRoster(rosterWithFrame(), {
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
        mountIdx: 0, slotIdx: 0, weaponId: "mw_does_not_exist",
      }, ctx)),
    ).toThrow(MissingContentError);
  });

  test("select an unknown frame id raises MissingContentError", () => {
    expect(() =>
      unwrap(applyRoster(rosterWithMech(), {
        type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: "mf_nope",
      }, ctx)),
    ).toThrow(MissingContentError);
  });

  test("a reference-dependent command with NO ctx.compendium is a CommandError (programming error)", () => {
    expectRejected(
      applyRoster(rosterWithMech(), {
        type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST,
      }, {}),
    );
  });
});

describe("unknown ids", () => {
  test("commands against an unknown pilot reject", () => {
    expectRejected(applyRoster(emptyRoster(), { type: "set_level", actorId: A, pilotId: "ghost", level: 3 }));
  });
  test("an unknown command type rejects", () => {
    expectRejected(applyRoster(emptyRoster(), { type: "frobnicate" } as unknown as RosterCommand));
  });
});

// ── 2b. Skill triggers (budget-gated allocation, 4 + level) ───────────────────

const SK1 = "sk_act_unseen_or_unheard"; // real core skill
const SK2 = "sk_apply_fists_to_faces";
const SK3 = "sk_assault";
const SK4 = "sk_blow_something_up";
const SK5 = "sk_charm";

/**
 * A roster whose pilot sits at `level`. Concentrated ranks (II/III in one key) are only
 * legal from LL1 up — at LL0 the shape wall pins every talent/trigger to rank I — so a
 * test about the *budget* rather than the LL0 shape levels the pilot first.
 */
function rosterWithMechAtLevel(level: number): RosterState {
  return run(rosterWithMech(), [{ type: "set_level", actorId: A, pilotId: "PID", level }]);
}

describe("skill triggers", () => {
  test("set_skill_trigger ↔ set_skill_trigger round-trips (add, change, remove)", () => {
    const s = rosterWithMechAtLevel(3);
    expectRoundTrip(s, { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 3 });
    const withOne = run(s, [{ type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 1 }]);
    expectRoundTrip(withOne, { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 3 });
    expectRoundTrip(withOne, { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 0 });
  });

  test("rank 0 removes the key (not stored as 0)", () => {
    const withOne = run(rosterWithMechAtLevel(3), [{ type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 2 }]);
    expect(withOne.pilots.PID!.skills).toEqual({ [SK1]: 2 });
    const removed = run(withOne, [{ type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 0 }]);
    expect(removed.pilots.PID!.skills).toEqual({});
  });

  test("rejects total ranks over 4 + level", () => {
    // level 0 → skill budget 4, and each key capped at rank I: four distinct triggers
    // fill it exactly (the RAW LL0 shape), so a fifth is 5 > 4.
    const s = run(rosterWithMech(), [
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 1 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK2, rank: 1 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK3, rank: 1 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK4, rank: 1 },
    ]);
    expectRejected(applyRoster(s, { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK5, rank: 1 }));
  });

  test("allows total ranks exactly at 4 + level", () => {
    // At LL1 the budget is 5 and concentration is legal: SK1=3 + SK2=2 = 5.
    const ok = run(rosterWithMechAtLevel(1), [
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 3 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK2, rank: 2 },
    ]);
    expect(ok.pilots.PID!.skills).toEqual({ [SK1]: 3, [SK2]: 2 });
  });

  test("rejects a rank above 3 or below 0", () => {
    const s = rosterWithMech();
    expectRejected(applyRoster(s, { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 4 }));
    expectRejected(applyRoster(s, { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: -1 }));
  });
});

// ── 2c. Talents (budget-gated, ranks 1..ranks.length, 3 + level) ──────────────

const T1 = "t_ace"; // real core talent, 3 ranks
const T2 = "t_brawler"; // real core talent, 3 ranks
const T3 = "t_brutal";
const T4 = "t_crack_shot";

describe("talents", () => {
  test("set_talent_rank ↔ set_talent_rank round-trips (add, change, remove)", () => {
    const s = rosterWithMechAtLevel(3);
    expectRoundTrip(s, { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 2 });
    const withOne = run(s, [{ type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 1 }], ctx);
    expectRoundTrip(withOne, { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 3 });
    expectRoundTrip(withOne, { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 0 });
  });

  test("rank 0 removes the key", () => {
    const withOne = run(rosterWithMechAtLevel(3), [{ type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 2 }], ctx);
    expect(withOne.pilots.PID!.talents).toEqual({ [T1]: 2 });
    const removed = run(withOne, [{ type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 0 }], ctx);
    expect(removed.pilots.PID!.talents).toEqual({});
  });

  test("rejects rank > talent.ranks.length", () => {
    // core talents have 3 ranks; rank 4 must be rejected against the compendium.
    // Levelled past LL0 so the rejection can only be the ranks.length ceiling, not the
    // LL0 shape wall (which would reject rank 4 for an unrelated reason).
    expectRejected(applyRoster(rosterWithMechAtLevel(6), { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 4 }, ctx));
  });

  test("rejects total ranks over 3 + level", () => {
    // level 0 → talent budget 3, each key capped at rank I: three distinct talents fill
    // it exactly (the RAW LL0 shape), so a fourth is 4 > 3.
    const s = run(rosterWithMech(), [
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 1 },
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T2, rank: 1 },
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T3, rank: 1 },
    ], ctx);
    expectRejected(applyRoster(s, { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T4, rank: 1 }, ctx));
  });

  test("allows total ranks exactly at 3 + level", () => {
    // At LL1 the budget is 4 and concentration is legal: T1=3 + T2=1 = 4.
    const ok = run(rosterWithMechAtLevel(1), [
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 3 },
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T2, rank: 1 },
    ], ctx);
    expect(ok.pilots.PID!.talents).toEqual({ [T1]: 3, [T2]: 1 });
  });

  test("adding an unknown talent id raises MissingContentError", () => {
    expect(() =>
      unwrap(applyRoster(rosterWithMech(), { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: "t_nope", rank: 1 }, ctx)),
    ).toThrow(MissingContentError);
  });

  test("a non-zero set_talent_rank with NO ctx.compendium is a CommandError", () => {
    expectRejected(applyRoster(rosterWithMech(), { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 1 }, {}));
  });

  test("a removal (rank 0) needs no compendium", () => {
    const withOne = run(rosterWithMech(), [{ type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 1 }], ctx);
    // No ctx passed — removal must still succeed.
    const removed = run(withOne, [{ type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 0 }], {});
    expect(removed.pilots.PID!.talents).toEqual({});
  });
});

// ── 2c-ii. The LL0 shape wall (per-key rank ceiling) ──────────────────────────
//
// RAW p.18: an LL0 pilot takes three *distinct* rank-I talents and four *distinct* +2
// triggers. The Σ budgets alone can't express that — 3 talent ranks would happily be one
// rank-III talent — so the reducer carries a per-key ceiling that applies at LL0 ONLY.
// It deliberately does not generalize: from LL1 up, reallocation (p.18) makes a
// concentrated rank legally reachable.

describe("LL0 shape wall — per-key rank ceiling", () => {
  test("rejects a rank-II talent at LL0, accepts the same command at LL1", () => {
    expectRejected(applyRoster(rosterWithMech(), { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 2 }, ctx));
    const atLl1 = run(rosterWithMechAtLevel(1), [{ type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 2 }], ctx);
    expect(atLl1.pilots.PID!.talents).toEqual({ [T1]: 2 });
  });

  test("rejects a rank-II trigger at LL0, accepts the same command at LL1", () => {
    expectRejected(applyRoster(rosterWithMech(), { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 2 }));
    const atLl1 = run(rosterWithMechAtLevel(1), [{ type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 2 }]);
    expect(atLl1.pilots.PID!.skills).toEqual({ [SK1]: 2 });
  });

  test("the RAW LL0 shape itself is accepted: 3 distinct rank-I talents + 4 distinct rank-I triggers", () => {
    const built = run(rosterWithMech(), [
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 1 },
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T2, rank: 1 },
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T3, rank: 1 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 1 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK2, rank: 1 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK3, rank: 1 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK4, rank: 1 },
    ], ctx);
    expect(built.pilots.PID!.talents).toEqual({ [T1]: 1, [T2]: 1, [T3]: 1 });
    expect(built.pilots.PID!.skills).toEqual({ [SK1]: 1, [SK2]: 1, [SK3]: 1, [SK4]: 1 });
  });

  // ── the back door ───────────────────────────────────────────────────────────
  // Every Σ budget below fits at LL0, so without a per-key check on `set_level` the wall
  // would be one round-trip from useless: level up, concentrate, level back down.

  test("set_level to 0 is rejected while a rank-II talent is held", () => {
    // A rank-II talent is 2 ranks — inside LL0's talent budget of 3, so only the per-key
    // ceiling can catch this. Without the guard the pilot lands at LL0 holding rank II.
    const concentrated = run(rosterWithMechAtLevel(1), [
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 2 },
    ], ctx);
    expectRejected(applyRoster(concentrated, { type: "set_level", actorId: A, pilotId: "PID", level: 0 }, ctx));
    // …and it IS allowed once that talent is back to rank I.
    const flattened = run(concentrated, [
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 1 },
    ], ctx);
    const down = run(flattened, [{ type: "set_level", actorId: A, pilotId: "PID", level: 0 }], ctx);
    expect(down.pilots.PID!.level).toBe(0);
  });

  test("set_level to 0 is rejected while a rank-II skill trigger is held", () => {
    const concentrated = run(rosterWithMechAtLevel(1), [
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 2 },
    ]);
    expectRejected(applyRoster(concentrated, { type: "set_level", actorId: A, pilotId: "PID", level: 0 }));
  });

  test("levelling DOWN to a non-zero level leaves concentrated ranks alone", () => {
    // The ceiling is an LL0-only rule: dropping 3 → 1 with a rank-III talent held is legal
    // (the talent budget at LL1 is 4, and reallocation makes rank III reachable there).
    const concentrated = run(rosterWithMechAtLevel(3), [
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 3 },
    ], ctx);
    const down = run(concentrated, [{ type: "set_level", actorId: A, pilotId: "PID", level: 1 }], ctx);
    expect(down.pilots.PID!.level).toBe(1);
    expect(down.pilots.PID!.talents).toEqual({ [T1]: 3 });
  });
});

// ── 2c-bis. license ranks (raw-only, snapshot invariant) ──────────────────────

const LIC_BB = "blackbeard"; // a non-GMS license id (IPS-N) — raw-only, no resolution
const LIC_NELSON = "nelson"; // another non-GMS license id

describe("license ranks (raw-only, per-LL budget; GMS seeded + free)", () => {
  test("create_pilot seeds a max-rank GMS license", () => {
    const s = rosterWithMech();
    expect(s.pilots.PID!.licenses).toEqual([{ id: "gms", rank: 3 }]);
  });

  test("set_license_rank ↔ set_license_rank round-trips (add, change, remove)", () => {
    // level 3 → budget 3, so these allocations fit.
    const s = run(rosterWithMech(), [{ type: "set_level", actorId: A, pilotId: "PID", level: 3 }]);
    expectRoundTrip(s, { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 2 });
    const withOne = run(s, [{ type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 1 }]);
    expectRoundTrip(withOne, { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 3 });
    expectRoundTrip(withOne, { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 0 });
  });

  test("rank 0 removes the license entry (GMS stays)", () => {
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 2 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 2 },
    ]);
    expect(s.pilots.PID!.licenses).toEqual([{ id: "gms", rank: 3 }, { id: LIC_BB, rank: 2 }]);
    const removed = run(s, [{ type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 0 }]);
    expect(removed.pilots.PID!.licenses).toEqual([{ id: "gms", rank: 3 }]);
  });

  test("rejects rank out of range (rank > 3 and rank < 0)", () => {
    const s = run(rosterWithMech(), [{ type: "set_level", actorId: A, pilotId: "PID", level: 12 }]);
    expectRejected(applyRoster(s, { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 4 }));
    expectRejected(applyRoster(s, { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: -1 }));
  });

  test("rejects total non-GMS ranks over the per-LL budget (overspend)", () => {
    // level 3 → budget 3. BB=3 (ok, total 3), then NELSON=1 → total 4 > 3.
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 3 },
    ]);
    expectRejected(applyRoster(s, { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_NELSON, rank: 1 }));
  });

  test("allows total non-GMS ranks exactly at the per-LL budget", () => {
    // level 3 → budget 3: BB=2 + NELSON=1 = 3.
    const ok = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 2 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_NELSON, rank: 1 },
    ]);
    expect(ok.pilots.PID!.licenses).toEqual([
      { id: "gms", rank: 3 },
      { id: LIC_BB, rank: 2 },
      { id: LIC_NELSON, rank: 1 },
    ]);
  });

  test("a level-0 pilot has budget 0: any non-GMS rank is rejected, GMS still works", () => {
    const s = rosterWithMech(); // level 0
    expectRejected(applyRoster(s, { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 1 }));
    // Re-setting the free GMS license (already rank 3) does not overflow the budget.
    const ok = run(s, [{ type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "gms", rank: 3 }]);
    expect(ok.pilots.PID!.licenses).toEqual([{ id: "gms", rank: 3 }]);
  });

  test("set_license_rank needs no ctx.compendium (raw-only)", () => {
    const s = run(rosterWithMech(), [{ type: "set_level", actorId: A, pilotId: "PID", level: 2 }], {});
    const ok = run(s, [{ type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 2 }], {});
    expect(ok.pilots.PID!.licenses).toEqual([{ id: "gms", rank: 3 }, { id: LIC_BB, rank: 2 }]);
  });

  test("set_level decrease respects the license budget too", () => {
    // level 3, BB=3 (uses the whole budget); drop to level 1 (budget 1) → rejected.
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 3 },
    ]);
    expectRejected(applyRoster(s, { type: "set_level", actorId: A, pilotId: "PID", level: 1 }));
  });
});

// ── 2c-bis. set_core_bonus (budget + per-manufacturer prereq, both gated) ───────
//
// Real core bonuses from the core compendium: a GMS bonus (always available) and an
// IPS-N (Big-Four) bonus that needs 3 IPS-N license ranks. The budget is floor(LL/3).

const CB_GMS = "cb_overpower_caliber"; // GMS — always available (budget permitting)
const CB_IPSN = "cb_briareos_frame"; // IPS-N — needs 3 IPS-N license ranks
const CB_IPSN2 = "cb_fomorian_frame"; // a 2nd IPS-N bonus — needs 6 IPS-N ranks

/** A roster with one level-`level` pilot (PID), no mech needed. */
function rosterAtLevel(level: number): RosterState {
  return run(emptyRoster(), [
    { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
    { type: "set_level", actorId: A, pilotId: "PID", level },
  ]);
}

describe("set_core_bonus (budget + manufacturer prereq)", () => {
  test("take ↔ clear round-trips (GMS bonus at LL3, budget 1)", () => {
    const s = rosterAtLevel(3);
    expectRoundTrip(s, { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_GMS, taken: true });
    const withOne = run(s, [{ type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_GMS, taken: true }]);
    expect(withOne.pilots.PID!.coreBonuses).toEqual([CB_GMS]);
    // Clearing it round-trips back to held.
    expectRoundTrip(withOne, { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_GMS, taken: false });
  });

  test("a GMS bonus is always available regardless of license ranks", () => {
    const s = rosterAtLevel(3); // GMS seeded, no Big-Four ranks
    const ok = run(s, [{ type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_GMS, taken: true }]);
    expect(ok.pilots.PID!.coreBonuses).toEqual([CB_GMS]);
  });

  test("rejects over budget: LL2 has budget 0; even GMS is rejected", () => {
    const s = rosterAtLevel(2);
    expectRejected(applyRoster(s, { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_GMS, taken: true }, ctx));
  });

  test("rejects a 2nd bonus over the LL3 budget of 1", () => {
    const s = run(rosterAtLevel(3), [{ type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_GMS, taken: true }]);
    // A 2nd GMS bonus at LL3 (budget 1) overflows.
    expectRejected(applyRoster(s, { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: "cb_improved_armament", taken: true }, ctx));
  });

  test("rejects a Big-Four bonus without the manufacturer ranks", () => {
    const s = rosterAtLevel(3); // budget 1, but 0 IPS-N ranks
    expectRejected(applyRoster(s, { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IPSN, taken: true }, ctx));
  });

  test("3 IPS-N ranks unlock the 1st IPS-N bonus", () => {
    const s = run(rosterAtLevel(3), [
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_NELSON, rank: 3 },
    ]);
    const ok = run(s, [{ type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IPSN, taken: true }], ctx);
    expect(ok.pilots.PID!.coreBonuses).toEqual([CB_IPSN]);
  });

  test("a 2nd IPS-N bonus needs 6 IPS-N ranks (cumulative); 3 isn't enough", () => {
    // LL6: budget 2. 3 IPS-N ranks (nelson) afford the 1st IPS-N bonus but not the 2nd.
    const s = run(rosterAtLevel(6), [
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_NELSON, rank: 3 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IPSN, taken: true },
    ]);
    expectRejected(applyRoster(s, { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IPSN2, taken: true }, ctx));
    // Earn 6 IPS-N ranks (nelson 3 + blackbeard 3) → the 2nd unlocks.
    const s6 = run(s, [{ type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank: 3 }]);
    const ok = run(s6, [{ type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IPSN2, taken: true }], ctx);
    expect(ok.pilots.PID!.coreBonuses).toEqual([CB_IPSN, CB_IPSN2]);
  });

  test("an unknown bonus id on a take throws MissingContentError", () => {
    const s = rosterAtLevel(3);
    expect(() =>
      unwrap(applyRoster(s, { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: "cb_nope", taken: true }, ctx)),
    ).toThrow(MissingContentError);
  });

  test("a take with NO ctx.compendium is a CommandError", () => {
    const s = rosterAtLevel(3);
    expectRejected(applyRoster(s, { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_GMS, taken: true }, {}));
  });

  test("a clear is raw-only — needs no compendium, and clearing an unheld id round-trips", () => {
    const s = rosterAtLevel(3);
    // Clearing an unheld bonus is a no-op that still round-trips (inverse restores prev=false).
    expectRoundTrip(s, { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_GMS, taken: false }, {});
    const withOne = run(s, [{ type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_GMS, taken: true }], ctx);
    const cleared = run(withOne, [{ type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_GMS, taken: false }], {});
    expect(cleared.pilots.PID!.coreBonuses).toEqual([]);
  });
});

// ── 2c-quater. add_pilot_gear / remove_pilot_gear (per-category limit, derived) ──
//
// Real pilot-gear ids from the core compendium, one per category. The limits are
// 2 weapon / 1 armor / 3 gear (read off rules.json via `pilotGear.ts`); the category
// is derived off each item's `type` at gate time, never stored. No LL/license gate.

const PG_WEAPON_1 = "pg_archaic_melee"; // type Weapon
const PG_WEAPON_2 = "pg_archaic_ranged"; // type Weapon
const PG_WEAPON_3 = "pg_light_a_c"; // type Weapon (the over-limit 3rd)
const PG_ARMOR_1 = "pg_light_hardsuit"; // type Armor
const PG_ARMOR_2 = "pg_assault_hardsuit"; // type Armor (the over-limit 2nd)
const PG_GEAR_1 = "pg_corrective"; // type Gear
const PG_GEAR_2 = "pg_frag_grenades"; // type Gear
const PG_GEAR_3 = "pg_patch"; // type Gear
const PG_GEAR_4 = "pg_stims"; // type Gear (the over-limit 4th)

/** A bare roster with one pilot (PID), no mech needed. Pilot gear is LL/license-free. */
function rosterWithPilot(): RosterState {
  return run(emptyRoster(), [
    { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
  ]);
}

describe("add_pilot_gear / remove_pilot_gear (per-category limit)", () => {
  test("add ↔ remove round-trips", () => {
    const s = rosterWithPilot();
    expectRoundTrip(s, { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 });
    const withOne = run(s, [{ type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 }]);
    expect(withOne.pilots.PID!.gear).toEqual([PG_WEAPON_1]);
    // Removing it round-trips back to present.
    expectRoundTrip(withOne, { type: "remove_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 });
  });

  test("a re-add of a held id is a no-op (no duplicates) and round-trips", () => {
    const s = run(rosterWithPilot(), [{ type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_GEAR_1 }]);
    expectRoundTrip(s, { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_GEAR_1 });
    const again = run(s, [{ type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_GEAR_1 }]);
    expect(again.pilots.PID!.gear).toEqual([PG_GEAR_1]);
  });

  test("two weapons fit; the 3rd is rejected (limit 2)", () => {
    const s = run(rosterWithPilot(), [
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 },
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_2 },
    ]);
    expect(s.pilots.PID!.gear).toEqual([PG_WEAPON_1, PG_WEAPON_2]);
    expectRejected(applyRoster(s, { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_3 }, ctx));
  });

  test("one armor fits; the 2nd is rejected (limit 1)", () => {
    const s = run(rosterWithPilot(), [{ type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_ARMOR_1 }]);
    expectRejected(applyRoster(s, { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_ARMOR_2 }, ctx));
  });

  test("three gear fit; the 4th is rejected (limit 3)", () => {
    const s = run(rosterWithPilot(), [
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_GEAR_1 },
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_GEAR_2 },
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_GEAR_3 },
    ]);
    expectRejected(applyRoster(s, { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_GEAR_4 }, ctx));
  });

  test("the categories are independent: a full weapon bucket doesn't block armor/gear", () => {
    const s = run(rosterWithPilot(), [
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 },
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_2 },
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_ARMOR_1 },
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_GEAR_1 },
    ]);
    expect(s.pilots.PID!.gear).toEqual([PG_WEAPON_1, PG_WEAPON_2, PG_ARMOR_1, PG_GEAR_1]);
  });

  test("removing a weapon frees a slot for another", () => {
    const full = run(rosterWithPilot(), [
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 },
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_2 },
    ]);
    // 3rd rejected while full…
    expectRejected(applyRoster(full, { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_3 }, ctx));
    // …remove one, then the (formerly 3rd) weapon fits.
    const freed = run(full, [{ type: "remove_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 }]);
    const ok = run(freed, [{ type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_3 }]);
    expect(ok.pilots.PID!.gear).toEqual([PG_WEAPON_2, PG_WEAPON_3]);
  });

  test("an unknown gear id on an add throws MissingContentError", () => {
    const s = rosterWithPilot();
    expect(() =>
      unwrap(applyRoster(s, { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: "pg_nope" }, ctx)),
    ).toThrow(MissingContentError);
  });

  test("an add with NO ctx.compendium is a CommandError (reference-dependent)", () => {
    const s = rosterWithPilot();
    expectRejected(applyRoster(s, { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 }, {}));
  });

  test("a remove is raw-only — needs no compendium, and removing an unheld id round-trips", () => {
    const s = rosterWithPilot();
    expectRoundTrip(s, { type: "remove_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 }, {});
    const withOne = run(s, [{ type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 }], ctx);
    const removed = run(withOne, [{ type: "remove_pilot_gear", actorId: A, pilotId: "PID", gearId: PG_WEAPON_1 }], {});
    expect(removed.pilots.PID!.gear).toEqual([]);
  });
});

// ── 2c-ter. equip gate: license rank ≥ the item's license_level ───────────────
//
// The reducer hard-rejects equipping an item above the pilot's earned rank, reading
// the required `(license, license_level)` off the real compendium item. Earning the
// rank (via set_license_rank) unblocks the same equip. GMS gear always passes via the
// seeded rank; the chain axe / muscle netting are Blackbeard-licensed (IPS-N, rank 1),
// and the Blackbeard frame itself is rank 2 — all from the real core compendium.

const FRAME_BB = "mf_blackbeard"; // IPS-N frame, license `blackbeard` rank 2
const W_BB = "mw_chain_axe"; // size Main, license `blackbeard` rank 1
const SYS_BB = "ms_synthetic_muscle_netting"; // sp 2, license `blackbeard` rank 1

/** Grant the pilot `rank` in the Blackbeard license (after raising the level to afford it). */
function withBbRank(state: RosterState, rank: number): RosterState {
  return run(state, [
    { type: "set_level", actorId: A, pilotId: "PID", level: Math.max(state.pilots.PID!.level, rank) },
    { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: LIC_BB, rank },
  ]);
}

describe("equip gate: license rank ≥ item license_level (reference-dependent)", () => {
  test("select_frame rejects a frame above earned rank, then allows it once earned", () => {
    const s = rosterWithMech(); // level 0, no blackbeard rank
    const cmd: RosterCommand = { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: FRAME_BB };
    const rejected = applyRoster(s, cmd, ctx);
    expect(expectRejected(rejected).message).toContain("requires license blackbeard rank 2");

    // Earn blackbeard rank 2 → the same select_frame succeeds.
    const earned = withBbRank(s, 2);
    const ok = run(earned, [cmd]);
    expect(ok.pilots.PID!.mechs[0]!.frameId).toBe(FRAME_BB);
  });

  test("equip_weapon rejects a license-locked weapon, then allows it once the rank is earned", () => {
    // Everest (GMS) gives the mounts; the chain axe is a Main weapon that fits mount 0/slot 0.
    const base = rosterWithFrame(); // level 0, GMS frame, no blackbeard rank
    const cmd: RosterCommand = {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_BB,
    };
    const rejected = applyRoster(base, cmd, ctx);
    expect(expectRejected(rejected).message).toContain("requires license blackbeard rank 1");

    const earned = withBbRank(base, 1);
    const ok = run(earned, [cmd]);
    const slot = ok.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!;
    expect(slot.weaponId).toBe(W_BB);
  });

  test("equip_system rejects a license-locked system, then allows it once the rank is earned", () => {
    const base = rosterWithFrame(); // Everest's SP budget (6) covers the netting's sp 2
    const cmd: RosterCommand = {
      type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_BB,
    };
    const rejected = applyRoster(base, cmd, ctx);
    expect(expectRejected(rejected).message).toContain("requires license blackbeard rank 1");

    const earned = withBbRank(base, 1);
    const ok = run(earned, [cmd]);
    expect(ok.pilots.PID!.mechs[0]!.loadouts[0]!.systems).toContain(SYS_BB);
  });

  test("GMS gear is always allowed at level 0 (seeded rank covers it, no special case)", () => {
    // A level-0 pilot with no earned non-GMS rank still equips a GMS weapon AND frame.
    const s = rosterWithFrame(); // selecting the GMS Everest already passed the gate
    expect(s.pilots.PID!.mechs[0]!.frameId).toBe(EVEREST);
    const ok = run(s, [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
    ]);
    expect(ok.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!.weaponId).toBe(W_MAIN);
  });

  test("rank 1 is NOT enough for a rank-2 requirement (boundary)", () => {
    // Blackbeard frame needs rank 2; rank 1 is still rejected.
    const s = withBbRank(rosterWithMech(), 1);
    expectRejected(applyRoster(s, { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: FRAME_BB }, ctx));
  });
});

// ── 2c-bis. Talent-exclusive gear gate ───────────────────────────────────────
//
// All 10 talent-gear items in lancer-data 4.0.5 are GMS `license_level: 0`, so
// the license gate above always passes them — this gate is the genuinely new
// wall. `ms_technophile_1` (Technophile r1) and `mw_prototype_1` (Engineer r1)
// are the systems/weapon exemplars.

const SYS_TECHNOPHILE_1 = "ms_technophile_1"; // Servant-Class NHP, needs t_technophile r1
const W_PROTOTYPE_1 = "mw_prototype_1"; // Prototype Weapon I, needs t_engineer r1

/** Grant the pilot `rank` in a talent (after raising the level to afford it). */
function withTalentRank(state: RosterState, talentId: string, rank: number): RosterState {
  return run(state, [
    { type: "set_level", actorId: A, pilotId: "PID", level: Math.max(state.pilots.PID!.level, rank) },
    { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId, rank },
  ], ctx);
}

describe("equip gate: talent rank ≥ item talent_rank (reference-dependent)", () => {
  test("equip_system rejects ms_technophile_1 for a pilot without Technophile, accepts at rank 1", () => {
    const s = rosterWithFrame(); // Everest's SP budget (6) covers the NHP's sp 0
    const cmd: RosterCommand = {
      type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_TECHNOPHILE_1,
    };
    const rejected = applyRoster(s, cmd, ctx);
    expect(expectRejected(rejected).message).toContain("requires talent t_technophile rank 1");

    const earned = withTalentRank(s, "t_technophile", 1);
    const ok = run(earned, [cmd], ctx);
    expect(ok.pilots.PID!.mechs[0]!.loadouts[0]!.systems).toContain(SYS_TECHNOPHILE_1);
  });

  test("equip_weapon rejects mw_prototype_1 for a pilot without Engineer (talent-rank gate)", () => {
    const s = rosterWithFrame();
    const cmd: RosterCommand = {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_PROTOTYPE_1,
    };
    const rejected = applyRoster(s, cmd, ctx);
    expect(expectRejected(rejected).message).toContain("requires talent t_engineer rank 1");
  });

  test("non-talent gear is unaffected — GMS assault rifle equips freely at level 0", () => {
    const s = rosterWithFrame();
    const ok = run(s, [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
    ], ctx);
    expect(ok.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!.weaponId).toBe(W_MAIN);
  });
});

// ── 2c-ter. Talent-**integrated** gear block ────────────────────────────────────
//
// `mw_prototype_1` (Engineer r1) is `integrated`, not `special_equipment` — RAW it auto-arms at
// spawn (`spawn.ts`'s merged `integratedWeaponIds`) and must NEVER also be manually equippable,
// or a talent-holder could double-grant it and (wrongly) consume a real mount slot. Distinct
// from the talent-RANK gate one section up (which rejects it for a pilot who hasn't earned
// Engineer at all): this wall keeps it rejected even once the pilot HAS earned the rank.

describe("equip gate: talent-integrated gear is never manually equippable (D3)", () => {
  test("equip_weapon hard-rejects mw_prototype_1 even for an Engineer-r1 pilot (auto-granted, not manually equippable)", () => {
    const s = rosterWithFrame();
    const cmd: RosterCommand = {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_PROTOTYPE_1,
    };
    const earned = withTalentRank(s, "t_engineer", 1);
    const rejected = applyRoster(earned, cmd, ctx);
    const err = expectRejected(rejected);
    expect(err.message).toContain("talent-integrated");
    expect(earned.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!.weaponId).toBeNull();
  });

  test("a non-integrated weapon still equips normally (the gate doesn't over-catch)", () => {
    const s = rosterWithFrame();
    const ok = run(s, [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
    ], ctx);
    expect(ok.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!.weaponId).toBe(W_MAIN);
  });
});

// ── 2c-quater. Talent-**integrated** SYSTEMS block — mirrors the weapon-side describe above
// exactly. `ms_walking_armory_1` (Ammo Case I, Walking Armory r1) is `integrated`;
// `ms_technophile_1` (Servant-Class NHP, Technophile r1) is `special_equipment` — the carve-out
// this describe's whole point is to prove: the block keys strictly on the talent's
// `integrated[]` array and must NEVER catch the NHP.

const SYS_WALKING_ARMORY_1 = "ms_walking_armory_1"; // Ammo Case I, INTEGRATED — Walking Armory r1

describe("equip gate: talent-integrated SYSTEMS are never manually equippable (D3, Phase 2)", () => {
  test("equip_system hard-rejects ms_walking_armory_1 even for a Walking-Armory-r1 pilot (auto-granted, not manually equippable)", () => {
    const s = rosterWithFrame();
    const cmd: RosterCommand = {
      type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_WALKING_ARMORY_1,
    };
    const earned = withTalentRank(s, "t_walking_armory", 1);
    const rejected = applyRoster(earned, cmd, ctx);
    const err = expectRejected(rejected);
    expect(err.message).toContain("talent-integrated");
    expect(earned.pilots.PID!.mechs[0]!.loadouts[0]!.systems ?? []).not.toContain(SYS_WALKING_ARMORY_1);
  });

  // The load-bearing G4 proof: `ms_technophile_1` is `special_equipment`, NOT `integrated` — it
  // MUST stay manually equippable under the pre-existing talent-rank gate, exactly as it did
  // before this phase touched `applyEquipSystem` at all. Two independent checks: the predicate
  // itself returns `false` (never even reaches the reject branch), AND the full reducer round-trip
  // still lands the system in the loadout.
  test("ms_technophile_1 (special_equipment NHP) is NOT caught by the integrated block — it still equips at Technophile r1 (G4 carve-out)", () => {
    expect(isIntegratedTalentItem(compendium.getById("system", SYS_TECHNOPHILE_1)!, compendium)).toBe(false);

    const s = rosterWithFrame();
    const cmd: RosterCommand = {
      type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_TECHNOPHILE_1,
    };
    const earned = withTalentRank(s, "t_technophile", 1);
    const ok = run(earned, [cmd], ctx);
    expect(ok.pilots.PID!.mechs[0]!.loadouts[0]!.systems).toContain(SYS_TECHNOPHILE_1);
  });

  test("a non-integrated system still equips normally (the gate doesn't over-catch)", () => {
    const s = rosterWithFrame();
    const ok = run(s, [
      { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1 },
    ], ctx);
    expect(ok.pilots.PID!.mechs[0]!.loadouts[0]!.systems).toContain(SYS_SP1);
  });
});

// ── 2c-quinquies. FRAME-**integrated** gear block ─────────────────────────────
//
// The frame-side twin of the two describes above. `mw_sherman_integrated` (ZF4 SOLIDCORE) is
// hard-mounted by the Sherman's core system: it carries NO `source`, NO `license` and NO
// `talent_id`, so before this gate existed EVERY check in `applyEquipWeapon` passed it and any
// pilot could bolt it onto a GMS Everest. RAW it arms at spawn from the frame
// (`spawn.ts`'s `frameIntegratedWeaponIds`, in its own `integrated:` namespace outside
// `base.mounts`), slot- and SP-exempt — so it must never be manually equippable, on ANY chassis.

const W_SHERMAN_INTEGRATED = "mw_sherman_integrated"; // ZF4 SOLIDCORE — size Main, hard-mounted by mf_sherman

describe("equip gate: frame-integrated gear is never manually equippable", () => {
  test("equip_weapon hard-rejects mw_sherman_integrated on a GMS Everest (the reported picker leak)", () => {
    const s = rosterWithFrame();
    const cmd: RosterCommand = {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_SHERMAN_INTEGRATED,
    };
    const rejected = applyRoster(s, cmd, ctx);
    const err = expectRejected(rejected);
    expect(err.message).toContain("frame-integrated");
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!.weaponId).toBeNull();
  });

  // The gate is chassis-independent: flying the Sherman doesn't make its own hard-mount equippable
  // either, because the frame already arms it — a manual equip would double-grant it AND burn a
  // real Main slot. (`mf_sherman` is IPS-N Sherman 2 licensed; the license gate would also bite, so
  // the pilot is given the license to prove it's THIS gate rejecting, not that one.)
  test("still rejected on the Sherman itself — the frame arms it, the mount never does", () => {
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "sherman", rank: 2 },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: "mf_sherman" },
    ]);
    const cmd: RosterCommand = {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_SHERMAN_INTEGRATED,
    };
    expect(expectRejected(applyRoster(s, cmd, ctx)).message).toContain("frame-integrated");
  });

  test("an open-market Main weapon still equips normally (the gate doesn't over-catch)", () => {
    const s = rosterWithFrame();
    const ok = run(s, [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
    ], ctx);
    expect(ok.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!.weaponId).toBe(W_MAIN);
  });

  // No CORE frame integrates a system, so the `applyEquipSystem` half can only be proven against a
  // synthetic pack — which is exactly the case it exists for (`frame.integrated[]` is kind-agnostic
  // and an LCP may name a system). A one-frame pack merged after core re-points `mf_sherman`'s
  // integrated list at a real core system; the reducer must then refuse to equip it.
  test("equip_system hard-rejects a system an LCP frame integrates", () => {
    const lcp = parsePack({
      manifest: { name: "test-integrating-frame", author: "test", version: "1.0.0" },
      items: {
        frame: [{
          id: "mf_sherman", name: "Sherman", source: "IPS-N", license_level: 2,
          stats: { size: 3, structure: 4, stress: 4, armor: 1, hp: 20, evasion: 6, edef: 8, heatcap: 6, repcap: 5, sensor_range: 10, tech_attack: 0, save: 10, speed: 3, sp: 5 },
          core_system: { name: "test", integrated: [SYS_SP1] },
        }],
      },
    });
    const lcpCtx: ApplyCtx = { compendium: loadCoreCompendium([lcp]) };
    const cmd: RosterCommand = {
      type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1,
    };
    const rejected = applyRoster(rosterWithFrame(), cmd, lcpCtx);
    expect(expectRejected(rejected).message).toContain("frame-integrated");

    // Control: the SAME system on the SAME roster equips fine under the unmodified core compendium,
    // so the rejection above is attributable to the frame's integrated list and nothing else.
    const ok = run(rosterWithFrame(), [cmd], ctx);
    expect(ok.pilots.PID!.mechs[0]!.loadouts[0]!.systems).toContain(SYS_SP1);
  });
});

// ── 2d. set_level guards all three budgets ────────────────────────────────────

describe("set_level decrease respects all three budgets", () => {
  test("rejects a decrease that would strand a skill-trigger allocation", () => {
    // level 6 → skill budget 10; allocate 5 ranks, then drop to level 0 (budget 4).
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 3 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK2, rank: 2 },
    ]);
    expectRejected(applyRoster(s, { type: "set_level", actorId: A, pilotId: "PID", level: 0 }));
  });

  test("rejects a decrease that would strand a talent allocation", () => {
    // level 6 → talent budget 9; allocate 5, then drop to level 1 (budget 4).
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 3 },
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T2, rank: 2 },
    ], ctx);
    expectRejected(applyRoster(s, { type: "set_level", actorId: A, pilotId: "PID", level: 1 }));
  });

  test("allows a decrease that leaves all three budgets satisfied", () => {
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "hull", value: 3 },
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: SK1, rank: 2 },
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: T1, rank: 2 },
    ], ctx);
    // dropping to level 3: HASE budget 5 (used 3), skill budget 7 (used 2),
    // talent budget 6 (used 2) — all fit.
    const ok = run(s, [{ type: "set_level", actorId: A, pilotId: "PID", level: 3 }], ctx);
    expect(ok.pilots.PID!.level).toBe(3);
  });
});

// ── systems: equip/unequip + SP budget ────────────────────────────────────────

describe("systems: equip/unequip + SP budget (reference-dependent)", () => {
  /** Read a mech's active loadout's systems list. */
  function systemsOf(state: RosterState): string[] {
    const mech = state.pilots.PID!.mechs[0]!;
    return mech.loadouts[mech.activeLoadoutIndex]!.systems ?? [];
  }

  test("equip_system appends within SP budget", () => {
    const s = run(rosterWithFrameLicensed(), [
      { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP4 },
    ]);
    expect(systemsOf(s)).toEqual([SYS_SP4]);
  });

  test("equip_system ↔ unequip_system round-trips", () => {
    expectRoundTrip(rosterWithFrameLicensed(), {
      type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP4,
    });
  });

  test("unequip_system ↔ equip_system re-equips the removed system", () => {
    const withSys = run(rosterWithFrameLicensed(), [
      { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1 },
    ]);
    expectRoundTrip(withSys, {
      type: "unequip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1,
    });
  });

  test("unequip_system on an absent id round-trips as a no-op", () => {
    expectRoundTrip(rosterWithFrameLicensed(), {
      type: "unequip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1,
    });
  });

  test("equip_system over SP budget is hard-rejected (2×5 > 9 on a level-6 Everest)", () => {
    // Distinct non-unique SP-2 systems (can't stack a Unique one any more): four fit
    // (8 ≤ 9); the fifth would push used to 10 > budget 9.
    const base = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      ...earnFillerLicenses(5),
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
    ]);
    const withFour = run(base, equipFillers(4));
    const err = expectRejected(
      applyRoster(withFour, {
        type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SP_FILLERS[4]!.sys,
      }, ctx),
    );
    expect(err.message).toContain("exceed budget");
    // The rejected command is a no-op: still just the four systems.
    expect(systemsOf(withFour)).toEqual(SP_FILLERS.slice(0, 4).map((f) => f.sys));
  });

  test("equip an unknown system id raises MissingContentError", () => {
    expect(() =>
      unwrap(applyRoster(rosterWithFrameLicensed(), {
        type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: "ms_nope",
      }, ctx)),
    ).toThrow(MissingContentError);
  });

  test("equip_system with NO ctx.compendium is a CommandError (programming error)", () => {
    expectRejected(
      applyRoster(rosterWithFrameLicensed(), {
        type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1,
      }, {}),
    );
  });
});

// ── weapon mods: attach/detach + 4 gates + SP-through-host ────────────────────

describe("weapon mods: attach/detach + the four gates (reference-dependent)", () => {
  /** Read the mod id riding mount 0 / slot 0. */
  function modOf(state: RosterState): string | null | undefined {
    const mech = state.pilots.PID!.mechs[0]!;
    return mech.loadouts[mech.activeLoadoutIndex]!.mounts[0]!.slots[0]!.modId;
  }
  function attach(modId: string): RosterCommand {
    return { type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, modId };
  }

  test("attach_mod sets modId on a weapon-holding slot (within budget)", () => {
    const s = run(rosterWithWeaponLicensed(), [attach(MOD_RIFLE)]);
    expect(modOf(s)).toBe(MOD_RIFLE);
  });

  test("attach_mod ↔ detach_mod round-trips", () => {
    expectRoundTrip(rosterWithWeaponLicensed(), attach(MOD_RIFLE));
  });

  test("detach_mod ↔ attach_mod re-attaches the removed mod", () => {
    const withMod = run(rosterWithWeaponLicensed(), [attach(MOD_RIFLE)]);
    expectRoundTrip(withMod, {
      type: "detach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0,
    });
  });

  test("detach_mod on an unmodded slot round-trips as a no-op", () => {
    expectRoundTrip(rosterWithWeaponLicensed(), {
      type: "detach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0,
    });
  });

  test("GATE 1: attach_mod on an EMPTY slot is rejected (slot must hold a weapon)", () => {
    // mount 1 / slot 0 (Flex) is empty on a fresh Everest loadout.
    const err = expectRejected(
      applyRoster(rosterWithWeaponLicensed(), {
        type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, modId: MOD_RIFLE,
      }, ctx),
    );
    expect(err.message).toContain("is empty");
  });

  test("GATE 2: a SECOND mod on an already-modded weapon is rejected (one per weapon)", () => {
    const withMod = run(rosterWithWeaponLicensed(), [attach(MOD_RIFLE)]);
    const err = expectRejected(applyRoster(withMod, attach(MOD_RIFLE), ctx));
    expect(err.message).toContain("already holds mod");
    // No-op: still the one mod.
    expect(modOf(withMod)).toBe(MOD_RIFLE);
  });

  test("GATE 3: a type-incompatible mod is rejected (Melee mod on a Rifle)", () => {
    const err = expectRejected(applyRoster(rosterWithWeaponLicensed(), attach(MOD_MELEE), ctx));
    expect(err.message).toContain("does not fit");
    // No-op: the slot stays unmodded.
    expect(modOf(run(rosterWithWeaponLicensed(), []))).toBeNull();
  });

  test("GATE 4: a mod that pushes SP over budget is hard-rejected", () => {
    // Fill SP to 8 with four distinct non-unique SP-2 systems (can't stack a Unique
    // one), then a 2-sp mod would push used to 10 > 9. The level-6 budget of 6 ranks
    // covers balor@2 (for MOD_RIFLE) + four filler licenses @1.
    const filled = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      ...earnFillerLicenses(4),
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
      ...equipFillers(4),
    ]);
    expect(computeSpUsed(filled.pilots.PID!.mechs[0]!, filled.pilots.PID!, compendium)).toBe(8);
    const err = expectRejected(applyRoster(filled, attach(MOD_RIFLE), ctx));
    expect(err.message).toContain("exceed budget");
    // No-op: the slot stays unmodded and SP stays 8.
    expect(filled.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!.modId).toBeNull();
  });

  test("a mod's SP is charged THROUGH its host weapon (computeSpUsed reflects it)", () => {
    const s0 = rosterWithWeaponLicensed();
    const before = computeSpUsed(s0.pilots.PID!.mechs[0]!, s0.pilots.PID!, compendium);
    const after = run(rosterWithWeaponLicensed(), [attach(MOD_RIFLE)]);
    const afterSp = computeSpUsed(after.pilots.PID!.mechs[0]!, after.pilots.PID!, compendium);
    // The assault rifle carries no SP, so the only SP is the mod's 2 (charged through it).
    expect(afterSp - before).toBe(2);
  });

  test("attach an unknown mod id raises MissingContentError", () => {
    expect(() =>
      unwrap(applyRoster(rosterWithWeaponLicensed(), attach("wm_nope"), ctx)),
    ).toThrow(MissingContentError);
  });

  test("attach_mod with NO ctx.compendium is a CommandError (programming error)", () => {
    expectRejected(applyRoster(rosterWithWeaponLicensed(), attach(MOD_RIFLE), {}));
  });

  test("unequipping a modded weapon round-trips (mod restored on undo)", () => {
    // The host weapon carries a mod; unequip_weapon clears both, its inverse must
    // restore the weapon AND the mod (the batch inverse) — losslessly.
    const withMod = run(rosterWithWeaponLicensed(), [attach(MOD_RIFLE)]);
    expectRoundTrip(withMod, {
      type: "unequip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0,
    });
  });
});

// ── core-bonus composed-mount addressing: `equip_weapon`/`unequip_weapon`/`attach_mod`
// all address the COMPOSED array (native mounts + the Improved Armament Flex tail),
// never `loadout.mounts` directly. These are the command-level gate — not just
// `composedMounts.test.ts`'s pure helper unit tests.

describe("core-bonus composed mounts: equip_weapon/unequip_weapon/attach_mod address the COMPOSED array", () => {
  const CB_IMPROVED_ARMAMENT = "cb_improved_armament"; // GMS, add_mount flex, max 3 — GMS is prereq-exempt

  /** A pilot (via `rosterWithMech`'s frameless mech — 0 native mounts) holding Improved Armament. */
  function withImprovedArmament(level = 3): RosterState {
    return run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level }, // budget floor(level/3)
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
    ]);
  }

  test("equip_weapon addresses the Flex bonus mount by composed index (0 native mounts, under the <3 cap)", () => {
    const s = withImprovedArmament();
    // The frameless mech has 0 native mounts, so composed index 0 IS the Flex tail —
    // this is the SAME index a native mount 0 would occupy on a mech with ≥1 mounts,
    // proving the reducer resolves through `composedMounts`, not `loadout.mounts[0]`.
    const r = unwrap(applyRoster(s, {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_MAIN,
    }, ctx));
    const loadout = r.state.pilots.PID!.mechs[0]!.loadouts[0]!;
    expect(loadout.mounts).toEqual([]); // native storage untouched — the weapon landed in dedicated storage
    // Two slots: a Flex bonus mount composes and
    // WRITES with the current 2-slot Flex table, so slot 1 lands in storage
    // empty alongside the equipped slot 0.
    expect(loadout.improvedArmamentMount).toEqual({
      type: "Flex",
      slots: [{ weaponId: W_MAIN, modId: null }, { weaponId: null }],
    });
  });

  test("the <3 native-mount cap: at 3 native mounts (Everest) the Flex mount isn't addressable — equip rejects", () => {
    const s = run(withImprovedArmament(), [
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST }, // 3 native mounts — AT the cap
    ]);
    // composedMounts() length is 3 here (native-only — the cap excludes the Flex tail
    // even though the bonus is held); index 3 has no mount to resolve. This IS the cap
    // enforcement — the reducer doesn't re-derive `<3` separately.
    expectRejected(applyRoster(s, {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 3, slotIdx: 0, weaponId: W_MAIN,
    }, ctx));
  });

  test("toggle-off/on round-trip: a weapon in the Flex mount survives untake+retake of the core bonus (decisions/0107 acceptance property)", () => {
    const equipped = run(withImprovedArmament(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
    ]);
    const untaken = run(equipped, [
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: false },
    ]);
    // `set_core_bonus` never touches the mech — the dedicated storage survives even
    // while the bonus mount is un-composed (the bonus isn't held, so it wouldn't show
    // up in `composedMounts()`'s output right now, but the underlying storage is untouched).
    // Two slots — see the equip test above.
    expect(untaken.pilots.PID!.mechs[0]!.loadouts[0]!.improvedArmamentMount).toEqual({
      type: "Flex", slots: [{ weaponId: W_MAIN, modId: null }, { weaponId: null }],
    });
    const retaken = run(untaken, [
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
    ]);
    expect(retaken.pilots.PID!.mechs[0]!.loadouts[0]!.improvedArmamentMount!.slots[0]!.weaponId).toBe(W_MAIN);
  });

  test("attach_mod addresses the Flex bonus mount by composed index", () => {
    // `mf_balor` (2 native mounts, SP 6+grit) rather than the frameless 0-SP mech: a
    // frameless mech's spMax is 0 (`computeSpMax`'s floor), and MOD_RIFLE's SP-2 cost
    // is now correctly counted through a Flex-mounted host (session C closed that gap),
    // so a real budget is needed for the attach to legally land — the Flex mount is
    // composed at index 2 here (native mounts 0/1 precede it, under the <3 cap).
    const licensed = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 }, // core-bonus budget 2, license budget covers balor@2
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_MAIN },
    ]);
    const r = unwrap(applyRoster(licensed, {
      type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, modId: MOD_RIFLE,
    }, ctx));
    expect(r.state.pilots.PID!.mechs[0]!.loadouts[0]!.improvedArmamentMount!.slots[0]!.modId).toBe(MOD_RIFLE);
  });

  test("attach_mod ↔ detach_mod round-trips on a Flex-mount weapon", () => {
    const licensed = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_MAIN },
    ]);
    expectRoundTrip(licensed, {
      type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, modId: MOD_RIFLE,
    });
  });

  test("unequip_weapon addresses the Flex bonus mount by composed index and round-trips", () => {
    const equipped = run(withImprovedArmament(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
    ]);
    expectRoundTrip(equipped, {
      type: "unequip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0,
    });
    const r = unwrap(applyRoster(equipped, {
      type: "unequip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0,
    }, ctx));
    expect(r.state.pilots.PID!.mechs[0]!.loadouts[0]!.improvedArmamentMount!.slots[0]!.weaponId).toBeNull();
  });
});

// ── core-bonus composed mounts: SP/Unique/Superheavy visibility ────────────────
// `computeSpUsed`/`checkLoadoutInvariants` must walk `composedMounts`, not
// `loadout.mounts`: otherwise a weapon/mod in the Improved Armament Flex mount dodges
// the SP budget, a `tg_unique` item can be duplicated one-native/one-Flex, and Superheavy
// bracing can't see a Flex mount as an available brace. This block proves each hole closed.

describe("core-bonus composed mounts: SP/Unique/Superheavy invariants now see the Flex mount", () => {
  const CB_IMPROVED_ARMAMENT = "cb_improved_armament";

  test("SP: a mod on a Flex-mounted weapon dodging a 0-SP frameless budget is now hard-rejected", () => {
    // A frameless mech has spMax === 0 (`computeSpMax`'s documented floor). Before this
    // session, `computeSpUsed` walked `loadout.mounts` only (empty here — the weapon
    // lives in `improvedArmamentMount`), so this attach would have wrongly PASSED
    // against a 0 budget. It must now reject.
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
    ]);
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.improvedArmamentMount!.slots[0]!.weaponId).toBe(W_MAIN);
    const err = expectRejected(
      applyRoster(s, {
        type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, modId: MOD_RIFLE,
      }, ctx),
    );
    expect(err.message).toContain("exceed budget");
    // No-op: the Flex-mount weapon stays unmodded.
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.improvedArmamentMount!.slots[0]!.modId ?? null).toBeNull();
  });

  test("SP: computeSpUsed charges a Flex-mounted mod's SP identically to a native-mount mod (the delta proof)", () => {
    // mf_balor: 2 native mounts (Main, Heavy) — under the <3 cap, so Improved Armament
    // composes in a Flex tail at composed index 2.
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_MAIN },
    ]);
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.improvedArmamentMount!.slots[0]!.weaponId).toBe(W_MAIN);

    const before = computeSpUsed(s.pilots.PID!.mechs[0]!, s.pilots.PID!, compendium);
    const after = unwrap(
      applyRoster(s, {
        type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, modId: MOD_RIFLE,
      }, ctx),
    ).state;
    const afterSp = computeSpUsed(after.pilots.PID!.mechs[0]!, after.pilots.PID!, compendium);
    // Same delta a native-mount mod attach charges ("a mod's SP is charged THROUGH its
    // host weapon" above) — MOD_RIFLE's sp 2, now counted through the Flex-mounted host.
    expect(afterSp - before).toBe(2);
  });

  test("no-bonus parity: computeSpUsed is unchanged when the pilot holds no bonus mount", () => {
    // No core bonus taken anywhere in this fixture — `composedMounts` degenerates to
    // `loadout.mounts` verbatim, so this must land on the exact pre-session number.
    const withMod = run(rosterWithWeaponLicensed(), [
      { type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, modId: MOD_RIFLE },
    ]);
    expect(withMod.pilots.PID!.coreBonuses).toEqual([]);
    expect(computeSpUsed(withMod.pilots.PID!.mechs[0]!, withMod.pilots.PID!, compendium)).toBe(2);
  });

  test("Unique: a 2nd copy of a Unique weapon in the Flex bonus mount is hard-rejected (previously invisible)", () => {
    // mw_autopod (tg_unique, Goblin@1, mount Main) — NOT talent-gear (unlike the OLD
    // fixture weapon mw_fuel_rod_gun, which is talent-**integrated** and hard-blocked
    // from manual equip entirely by the talent-integrated gate, so it
    // can no longer serve as a "manually equip a Unique weapon" fixture — swapped to the
    // other core `tg_unique` weapon so the Unique invariant stays the one under test).
    const W_UNIQUE = "mw_autopod";
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "goblin", rank: 1 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR }, // 2 native mounts — Flex composes at index 2
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_UNIQUE }, // native Main mount
    ]);
    const err = expectRejected(
      applyRoster(s, {
        // composed index 2 IS the Flex bonus mount here (2 native mounts precede it).
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_UNIQUE,
      }, ctx),
    );
    expect(err.message).toContain("Unique");
    // No-op: the Flex mount stays empty; only the native copy exists.
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.improvedArmamentMount ?? null).toBeNull();
  });

  test("Superheavy bracing: an empty Flex bonus mount counts as an available brace (previously invisible)", () => {
    // mf_balor's Main mount is FILLED, leaving no empty NATIVE mount — pre-session,
    // `superheavyBraceState`/the invariant walked `loadout.mounts` only, so this would
    // have wrongly rejected (0 free native mounts < 1 required). The empty Flex bonus
    // mount is the real available brace and must now be counted.
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN }, // fills Main
    ]);
    const r = unwrap(
      applyRoster(s, {
        // Heavy mount (native index 1) — the only other mount, taken by the Superheavy itself.
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_SUPER,
      }, ctx),
    );
    const mech = r.state.pilots.PID!.mechs[0]!;
    const pilot = r.state.pilots.PID!;
    expect(mech.loadouts[0]!.mounts[1]!.slots[0]!.weaponId).toBe(W_SUPER);
    const brace = superheavyBraceState(mech, pilot, compendium);
    // The Flex tail (composed index 2) is the ONE free mount counted — proving the
    // bracing math walked the composed array, not just the two (now-full) native mounts.
    expect(brace).toEqual({ required: 1, freeMounts: 1, superheavyIds: [W_SUPER] });
  });
});

// ── core-bonus composed mounts: Integrated Weapon mount ───────────────────────
// `cb_integrated_weapon` grants an `add_mount`/`val:"aux"` bonus mount — NO cap
// (unlike Improved Armament's `<3`), tail-ordered AFTER Improved Armament
// (`composedMountProvenance` disambiguates which tail index is which). This block
// proves the composed-index addressing/disambiguation through `equip_weapon`/
// `unequip_weapon`, the toggle round-trip, and — separately below — the `no_mods`
// gate (RAW: "It can't be modified").

describe("core-bonus composed mounts: Integrated Weapon mount (Phase 3)", () => {
  const CB_IMPROVED_ARMAMENT = "cb_improved_armament";
  const CB_INTEGRATED_WEAPON = "cb_integrated_weapon"; // GMS, add_mount aux (no cap) + no_mods

  /** A pilot (via `rosterWithMech`'s frameless mech — 0 native mounts) holding ONLY Integrated Weapon. */
  function withIntegratedWeaponOnly(level = 3): RosterState {
    return run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level }, // budget floor(level/3)
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_INTEGRATED_WEAPON, taken: true },
    ]);
  }

  test("equip_weapon addresses the Integrated Aux mount by composed index (0 native mounts, no cap)", () => {
    const s = withIntegratedWeaponOnly();
    // 0 native mounts, Improved Armament not held: composed index 0 IS the
    // Integrated tail.
    const r = unwrap(applyRoster(s, {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 0, slotIdx: 0, weaponId: W_AUX,
    }, ctx));
    const loadout = r.state.pilots.PID!.mechs[0]!.loadouts[0]!;
    expect(loadout.mounts).toEqual([]); // native storage untouched
    expect(loadout.improvedArmamentMount).toBeUndefined();
    expect(loadout.integratedWeaponMount).toEqual({ type: "Aux", slots: [{ weaponId: W_AUX, modId: null }] });
  });

  test("both bonuses held: Flex composes at native.length, Integrated at native.length+1 — disambiguation proof", () => {
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 }, // core-bonus budget 2 — covers both
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_INTEGRATED_WEAPON, taken: true },
      // 0 native mounts: Flex composes at index 0 (pinned order — Improved
      // Armament before Integrated Weapon), Integrated at index 1.
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_AUX },
    ]);
    const loadout = s.pilots.PID!.mechs[0]!.loadouts[0]!;
    // Each weapon landed in the RIGHT dedicated storage field — proves
    // `writeComposedSlot` routed by provenance, not "every tail is Improved Armament".
    // The Flex mount carries two slots; the Aux (Integrated Weapon) mount's
    // table is unaffected by the Flex fix and stays one slot.
    expect(loadout.improvedArmamentMount).toEqual({
      type: "Flex",
      slots: [{ weaponId: W_MAIN, modId: null }, { weaponId: null }],
    });
    expect(loadout.integratedWeaponMount).toEqual({ type: "Aux", slots: [{ weaponId: W_AUX, modId: null }] });
  });

  test("Integrated Weapon has NO native-mount cap — composes in on the Everest even though its 3 mounts exclude Improved Armament", () => {
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_INTEGRATED_WEAPON, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST }, // 3 native mounts — AT the (Improved-Armament-only) <3 cap
    ]);
    // composed index 3 = the Integrated tail (no Improved Armament held, so no
    // intervening Flex tail) — proving `add_mount aux` composes in unconditionally.
    const r = unwrap(applyRoster(s, {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 3, slotIdx: 0, weaponId: W_AUX,
    }, ctx));
    expect(r.state.pilots.PID!.mechs[0]!.loadouts[0]!.integratedWeaponMount!.slots[0]!.weaponId).toBe(W_AUX);
  });

  test("toggle-off/on round-trip: a weapon in the Integrated mount survives untake+retake of the core bonus", () => {
    const equipped = run(withIntegratedWeaponOnly(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_AUX },
    ]);
    const untaken = run(equipped, [
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_INTEGRATED_WEAPON, taken: false },
    ]);
    // `set_core_bonus` never touches the mech — dedicated storage survives.
    expect(untaken.pilots.PID!.mechs[0]!.loadouts[0]!.integratedWeaponMount).toEqual({
      type: "Aux", slots: [{ weaponId: W_AUX, modId: null }],
    });
    const retaken = run(untaken, [
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_INTEGRATED_WEAPON, taken: true },
    ]);
    expect(retaken.pilots.PID!.mechs[0]!.loadouts[0]!.integratedWeaponMount!.slots[0]!.weaponId).toBe(W_AUX);
  });

  test("unequip_weapon addresses the Integrated Aux mount by composed index and round-trips", () => {
    const equipped = run(withIntegratedWeaponOnly(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_AUX },
    ]);
    expectRoundTrip(equipped, {
      type: "unequip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0,
    });
    const r = unwrap(applyRoster(equipped, {
      type: "unequip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0,
    }, ctx));
    expect(r.state.pilots.PID!.mechs[0]!.loadouts[0]!.integratedWeaponMount!.slots[0]!.weaponId).toBeNull();
  });
});

// ── Superheavy bracing vs. the Integrated Weapon bonus mount ───────────────────
// An empty Integrated Weapon bonus mount does
// NOT satisfy a Superheavy's second-mount requirement, even though an empty
// Improved Armament Flex bonus mount does (pinned above, unmodified, at "Superheavy
// bracing: an empty Flex bonus mount counts as an available brace"). See
// `loadoutInvariants.ts`'s `superheavyBraceState` doc comment for the RAW basis
// (p.118's Improved Armament cap counts mounts "excluding integrated mounts") and
// the COMP/CON precedent it mirrors.

describe("core-bonus composed mounts: Superheavy bracing excludes the Integrated Weapon mount (D5, Phase 3)", () => {
  const CB_IMPROVED_ARMAMENT = "cb_improved_armament";
  const CB_INTEGRATED_WEAPON = "cb_integrated_weapon";

  test("both bonus mounts wholly empty: only the Flex one counts as a brace — the Integrated one does not (both directions in one assertion)", () => {
    // mf_balor's 2 native mounts (Main, Heavy) are both FILLED below, so the only
    // two composed candidates for a free brace are the bonus-mount tail: the
    // Improved Armament Flex mount (composed index 2) and the Integrated Weapon
    // mount (composed index 3) — both wholly empty going in. If a fix excluded
    // BOTH bonus mounts, `freeMounts` would read 0 here (and the equip below would
    // hard-reject); if it excluded NEITHER, `freeMounts` would read 2. Landing on
    // exactly 1 is only possible from the correct rule: exclude Integrated, keep
    // counting Flex.
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_INTEGRATED_WEAPON, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN }, // fills native Main
    ]);
    const r = unwrap(
      applyRoster(s, {
        // Native Heavy mount (index 1) — the only other native mount, taken by the Superheavy itself.
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_SUPER,
      }, ctx),
    );
    const mech = r.state.pilots.PID!.mechs[0]!;
    const pilot = r.state.pilots.PID!;
    const loadout = mech.loadouts[0]!;
    // Sanity: both bonus mounts really do compose into wholly-empty tail entries
    // going in — neither weapon has landed in either, so the assertion below isn't
    // accidentally passing because one tail mount was never reachable at all.
    const composed = composedMounts(loadout, pilot, compendium);
    expect(composed).toHaveLength(4); // 2 native + Flex tail + Integrated tail
    expect(composed[2]).toEqual({ type: "Flex", slots: [{ weaponId: null }, { weaponId: null }] });
    expect(composed[3]).toEqual({ type: "Aux", slots: [{ weaponId: null }] });
    const brace = superheavyBraceState(mech, pilot, compendium);
    expect(brace).toEqual({ required: 1, freeMounts: 1, superheavyIds: [W_SUPER] });
  });

  test("Integrated Weapon mount alone (no Improved Armament) does NOT satisfy the brace — hard-rejects", () => {
    // No Improved Armament here — the Integrated Weapon mount is the ONLY wholly-
    // empty composed mount available as a brace candidate. Counting it would wrongly
    // PASS; the rule says it must reject, naming the fix, exactly like having no spare
    // mount at all.
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_INTEGRATED_WEAPON, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN }, // fills native Main
    ]);
    const err = expectRejected(
      applyRoster(s, {
        // Native Heavy mount (index 1) is the only other native mount — filling it
        // with the Superheavy leaves 0 free NATIVE mounts. The Integrated Weapon
        // tail (composed index 2) is empty but must not count.
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_SUPER,
      }, ctx),
    );
    expect(err.message).toContain("bracing");
    // No-op: the Heavy mount stays empty — the Superheavy never landed.
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[0]!.weaponId).toBeNull();
  });
});

// ── attach_mod: no_mods gate ─────────────────────────────────────────────────
// `cb_integrated_weapon`'s RAW: "It can't be modified." A hard-reject targeted at
// the SPECIFIC mount whose provenance carries `no_mods: true` — NOT a blanket
// "no mods on any bonus mount" rule. The Flex mount (Improved Armament, no
// `no_mods` row) must still accept the identical mod, proving the gate is targeted.

describe("attach_mod: no_mods gate on the Integrated Weapon mount (Phase 3, RAW \"It can't be modified\")", () => {
  const CB_IMPROVED_ARMAMENT = "cb_improved_armament";
  const CB_INTEGRATED_WEAPON = "cb_integrated_weapon";

  test("attach_mod on the Integrated-mount weapon hard-rejects (no_mods)", () => {
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_INTEGRATED_WEAPON, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR }, // 2 native mounts — Integrated composes at index 2
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_AUX },
    ]);
    const err = expectRejected(
      applyRoster(s, {
        type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, modId: MOD_RIFLE,
      }, ctx),
    );
    expect(err.message).toContain("no_mods");
    // No-op: the Integrated-mount weapon stays unmodded.
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.integratedWeaponMount!.slots[0]!.modId ?? null).toBeNull();
  });

  test("the SAME mod on a Flex-mounted weapon still succeeds (the gate is targeted, not blanket)", () => {
    const s = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR }, // Flex composes at index 2
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_AUX },
    ]);
    const r = unwrap(applyRoster(s, {
      type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, modId: MOD_RIFLE,
    }, ctx));
    expect(r.state.pilots.PID!.mechs[0]!.loadouts[0]!.improvedArmamentMount!.slots[0]!.modId).toBe(MOD_RIFLE);
  });
});

// ── retrofit_mount / un_retrofit_mount ─────────────────────────────────────────
// `cb_mount_retrofitting` (GMS, RAW: "Replace one mount with a Main/Aux mount") is
// a player CHOICE with no lancer-data `bonuses` row — a dedicated command, hard-
// gated on holding the bonus by a literal id check. Unlike the bonus-mount TAIL
// (Improved Armament/Integrated Weapon), the type-swap is a COMPOSED override on
// an EXISTING native mount: `loadout.retrofit` names which
// mount, and `composedMounts` swaps its presented type only while the bonus is
// held. The weapon-drop (a weapon that no longer fits the Main/Aux shape) IS a
// real, permanent storage mutation, captured wholesale in the inverse.

describe("retrofit_mount / un_retrofit_mount (Phase 4)", () => {
  const CB_MOUNT_RETROFITTING = "cb_mount_retrofitting"; // GMS, player choice, no bonuses row
  const CB_IMPROVED_ARMAMENT = "cb_improved_armament";

  /** A pilot holding ONLY Mount Retrofitting, mech on EVEREST ([Main, Flex, Heavy] — mount 1 is Flex). */
  function withRetrofittingOnEverest(): RosterState {
    return run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 }, // budget floor(3/3) = 1; GMS is license-exempt
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
    ]);
  }

  /** A pilot holding ONLY Mount Retrofitting, mech on BALOR ([Main, Heavy] — 2 native mounts). */
  function withRetrofittingOnBalor(): RosterState {
    return run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 }, // budget floor(3/3) = 1; license budget 3
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR },
    ]);
  }

  describe("the gate", () => {
    test("rejected when the pilot does NOT hold cb_mount_retrofitting", () => {
      const s = run(rosterWithMech(), [
        { type: "set_level", actorId: A, pilotId: "PID", level: 3 },
        { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
        { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR },
      ]);
      const e = expectRejected(applyRoster(s, {
        type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1,
      }, ctx));
      expect(e.message).toContain(CB_MOUNT_RETROFITTING);
      // No-op: mount untouched.
      expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]).toEqual({
        type: "Heavy",
        slots: [{ weaponId: null, modId: null }],
      });
    });

    test("rejected on a bonus-mount index (retrofit targets native mounts only)", () => {
      const s = run(rosterWithMech(), [
        { type: "set_level", actorId: A, pilotId: "PID", level: 6 }, // budget 2 — covers both bonuses
        { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: true },
        { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
        // 0 native mounts (frameless): the Flex bonus mount composes at index 0 — a
        // bonus-mount tail index, not a native one.
      ]);
      const e = expectRejected(applyRoster(s, {
        type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0,
      }, ctx));
      expect(e.message).toContain("not a native mount");
    });

    test("rejected on a 2nd retrofit (RAW allows exactly one)", () => {
      const s = run(withRetrofittingOnBalor(), [
        { type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1 },
      ]);
      const e = expectRejected(applyRoster(s, {
        type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0,
      }, ctx));
      expect(e.message).toContain("already has a retrofit");
    });
  });

  test("type swap through composition: composedMounts presents the retrofitted mount as Main/Aux, and its new second slot is now addressable (couldn't be before)", () => {
    const withBonus = withRetrofittingOnBalor();

    // Before retrofit: mount 1 (Heavy) has exactly ONE slot — slotIdx 1 doesn't exist.
    const before = expectRejected(applyRoster(withBonus, {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX,
    }, ctx));
    expect(before.message).toContain("no slot 1");

    const retrofitted = run(withBonus, [
      { type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1 },
    ]);
    const loadout = retrofitted.pilots.PID!.mechs[0]!.loadouts[0]!;
    expect(composedMounts(loadout, retrofitted.pilots.PID!, compendium)[1]!.type).toBe("Main/Aux");

    // slotIdx 1 is now a real, addressable Auxiliary-fitting slot — equip via the
    // composed-index path (`equip_weapon`'s composed wiring), where it couldn't before.
    const equipped = unwrap(applyRoster(retrofitted, {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX,
    }, ctx));
    expect(equipped.state.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[1]!.weaponId).toBe(W_AUX);
  });

  describe("weapon-drop on fit-invalidation", () => {
    test("a Heavy weapon in the mount before retrofit is dropped (no longer fits Main/Aux)", () => {
      const s = run(withRetrofittingOnBalor(), [
        { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_HEAVY },
      ]);
      const retrofitted = run(s, [
        { type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1 },
      ]);
      const mount = retrofitted.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!;
      expect(mount.slots[0]!.weaponId).toBeNull();
      expect(mount.slots[1]).toEqual({ weaponId: null }); // the new slot, empty
    });

    test("a weapon that DOES fit the new Main/Aux shape is kept", () => {
      const s = run(withRetrofittingOnBalor(), [
        { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_MAIN },
      ]);
      const retrofitted = run(s, [
        { type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1 },
      ]);
      const mount = retrofitted.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!;
      expect(mount.slots[0]!.weaponId).toBe(W_MAIN);
    });
  });

  test("inverse round-trip: undo restores the original mount type AND re-equips the dropped weapon", () => {
    const s = run(withRetrofittingOnBalor(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_HEAVY },
    ]);
    expectRoundTrip(s, {
      type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1,
    });
  });

  test("toggle: untaking cb_mount_retrofitting reverts composedMounts to the original stored type; retaking re-applies the swap", () => {
    const retrofitted = run(withRetrofittingOnBalor(), [
      { type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1 },
    ]);
    const loadout = retrofitted.pilots.PID!.mechs[0]!.loadouts[0]!;
    expect(composedMounts(loadout, retrofitted.pilots.PID!, compendium)[1]!.type).toBe("Main/Aux");

    const untaken = run(retrofitted, [
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: false },
    ]);
    // `set_core_bonus` never touches the mech — the retrofit pointer + reshaped
    // storage are untouched; only the PRESENTED type reverts.
    expect(composedMounts(untaken.pilots.PID!.mechs[0]!.loadouts[0]!, untaken.pilots.PID!, compendium)[1]!.type).toBe("Heavy");

    const retaken = run(untaken, [
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: true },
    ]);
    expect(composedMounts(retaken.pilots.PID!.mechs[0]!.loadouts[0]!, retaken.pilots.PID!, compendium)[1]!.type).toBe("Main/Aux");
  });

  describe("Flex mount retrofit (mount-model-fidelity Phase 1A, F1/F5)", () => {
    test("F5: retrofitting a Flex mount holding two Auxiliary weapons keeps both (slot 0's Main fitting still accepts Aux, slot 1 stays Auxiliary)", () => {
      const twoAux = run(withRetrofittingOnEverest(), [
        { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_AUX },
        { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX },
      ]);
      const retrofitted = run(twoAux, [
        { type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1 },
      ]);
      const mount = retrofitted.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!;
      expect(mount.slots[0]!.weaponId).toBe(W_AUX);
      expect(mount.slots[1]!.weaponId).toBe(W_AUX);
      expect(composedMounts(retrofitted.pilots.PID!.mechs[0]!.loadouts[0]!, retrofitted.pilots.PID!, compendium)[1]!.type).toBe("Main/Aux");
    });

    test("F5: un_retrofit_mount round-trip restores the pre-retrofit two-Aux Flex mount losslessly", () => {
      const twoAux = run(withRetrofittingOnEverest(), [
        { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_AUX },
        { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX },
      ]);
      expectRoundTrip(twoAux, {
        type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1,
      });
    });

    test("F1: equipping through the composed native write path never persists the retrofit's presented type into storage — untake reverts the presentation to Flex", () => {
      const retrofitted = run(withRetrofittingOnEverest(), [
        { type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1 },
      ]);
      // Equip through the now-2-slot Main/Aux presentation (slot 1 is the newly
      // addressable slot) — exercises `writeComposedSlot`'s native branch, the
      // exact write path F1 warns can silently persist the composed override.
      const equipped = run(retrofitted, [
        { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX },
      ]);
      const untaken = run(equipped, [
        { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: false },
      ]);
      const loadout = untaken.pilots.PID!.mechs[0]!.loadouts[0]!;
      // The presented type reverts to Flex — proves the native write path kept
      // the STORED mount's own type ("Flex"), never the composed "Main/Aux"
      // override, when it wrote the new slot.
      expect(composedMounts(loadout, untaken.pilots.PID!, compendium)[1]!.type).toBe("Flex");
      // The weapon equipped through the write path survives — it's a real storage
      // mutation, not lost alongside the presentation revert.
      expect(loadout.mounts[1]!.slots[1]!.weaponId).toBe(W_AUX);
    });
  });
});

// ── select_frame clears systems + mods ───────────────────────────────────────

describe("select_frame clears systems + mods (mods die with their weapons)", () => {
  test("re-selecting a frame clears equipped systems, weapons, and mods", () => {
    const built = run(rosterWithWeaponLicensed(), [
      { type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, modId: MOD_RIFLE },
      { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP4 },
    ]);
    const reselected = run(built, [
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
    ]);
    const loadout = reselected.pilots.PID!.mechs[0]!.loadouts[0]!;
    expect(loadout.systems).toEqual([]);
    expect(loadout.mounts[0]!.slots[0]!.weaponId).toBeNull();
    expect(loadout.mounts[0]!.slots[0]!.modId).toBeNull();
  });

  test("select_frame ↔ restore_loadout brings systems + the modded weapon back on undo", () => {
    const built = run(rosterWithWeaponLicensed(), [
      { type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, modId: MOD_RIFLE },
      { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP4 },
    ]);
    expectRoundTrip(built, { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST });
  });
});

// ── loadout invariants: Unique + AI (unique-tag-enforcement) ──────────────────

describe("loadout invariants: Unique tag (≤1 copy per surface)", () => {
  // mw_autopod: Goblin@1 (license, earned below), mount Main, sp 1, tg_unique. Fits
  // mount 0 (Main) and mount 1 (Flex) of a fresh Everest.
  // NOT talent-gear — deliberately swapped from the OLD fixture weapon
  // mw_fuel_rod_gun, which the talent-integrated gate hard-blocks
  // from manual equip entirely (it's talent-**integrated**, auto-granted at spawn), so it
  // can no longer serve as a "manually equip a Unique weapon" fixture regardless of
  // talent rank. mw_autopod is the only other core `tg_unique` weapon and carries no
  // talent link at all, so a license rank (not a talent rank) is what's granted below.
  const W_UNIQUE = "mw_autopod";
  // ms_personalizations: GMS, sp 1, tg_unique (NOT tg_ai), NOT talent-gear — isolates the Unique tenant.
  const SYS_UNIQUE = "ms_personalizations";
  // wm_throughbolt_rounds: Tortuga@3, sp 2, allowed [CQB,Cannon,Rifle], tg_unique, NOT talent-gear.
  const MOD_UNIQUE = "wm_throughbolt_rounds";

  /** `rosterWithFrame()` plus the Goblin rank `mw_autopod` needs. */
  function rosterWithGoblinLicense(): RosterState {
    return run(rosterWithFrame(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 1 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "goblin", rank: 1 },
    ]);
  }

  test("a 2nd copy of a Unique weapon is hard-rejected (across mount slots)", () => {
    const oneCopy = run(rosterWithGoblinLicense(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_UNIQUE },
    ]);
    const err = expectRejected(
      applyRoster(oneCopy, {
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_UNIQUE,
      }, ctx),
    );
    expect(err.message).toContain("Unique");
    // No-op: still only the first copy.
    const m = oneCopy.pilots.PID!.mechs[0]!.loadouts[0]!;
    expect(m.mounts[0]!.slots[0]!.weaponId).toBe(W_UNIQUE);
    expect(m.mounts[1]!.slots[0]!.weaponId).toBeNull();
  });

  test("a 2nd copy of a Unique system is hard-rejected", () => {
    const oneCopy = run(rosterWithFrame(), [
      { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_UNIQUE },
    ]);
    const err = expectRejected(
      applyRoster(oneCopy, {
        type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_UNIQUE,
      }, ctx),
    );
    expect(err.message).toContain("Unique");
    expect(oneCopy.pilots.PID!.mechs[0]!.loadouts[0]!.systems).toEqual([SYS_UNIQUE]);
  });

  test("a 2nd copy of a Unique mod (on a different weapon) is hard-rejected", () => {
    // Level-6 pilot with Tortuga 3 earned; two GMS assault rifles (Rifle type) so the
    // Unique mod type-fits each. Attach the mod to the first (ok), the second rejects.
    const twoRifles = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 6 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "tortuga", rank: 3 },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_MAIN },
    ]);
    const oneMod = run(twoRifles, [
      { type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, modId: MOD_UNIQUE },
    ]);
    const err = expectRejected(
      applyRoster(oneMod, {
        type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, modId: MOD_UNIQUE,
      }, ctx),
    );
    expect(err.message).toContain("Unique");
    const slots = oneMod.pilots.PID!.mechs[0]!.loadouts[0]!.mounts;
    expect(slots[0]!.slots[0]!.modId).toBe(MOD_UNIQUE);
    expect(slots[2]!.slots[0]!.modId).toBeNull();
  });

  test("a single Unique item is fine (one copy passes)", () => {
    const s = run(rosterWithGoblinLicense(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_UNIQUE },
      { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_UNIQUE },
    ]);
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[0]!.slots[0]!.weaponId).toBe(W_UNIQUE);
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.systems).toEqual([SYS_UNIQUE]);
  });
});

describe("loadout invariants: AI tag (≤1 AI system per mech, systems-only)", () => {
  // Two DIFFERENT GMS AI systems (sp 0, tg_ai + tg_unique). Different ids, so the
  // Unique tenant does NOT fire — the AI tenant is what bites the second. Both are
  // ALSO talent-gear (Technophile r1/r2, talent-gear-gating) — each fixture below
  // grants Technophile r2 (covers both AI_1's r1 and AI_2's r2 requirement) up
  // front, so the AI invariant (not the talent gate) is the one under test.
  const AI_1 = "ms_technophile_1"; // needs t_technophile r1
  const AI_2 = "ms_technophile_2"; // needs t_technophile r2

  /** `rosterWithFrame()` plus Technophile r2 (covers AI_1 and AI_2 both). */
  function rosterWithTechnophile(): RosterState {
    return withTalentRank(rosterWithFrame(), "t_technophile", 2);
  }

  test("a 2nd (different) AI system is hard-rejected", () => {
    const oneAi = run(rosterWithTechnophile(), [
      { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: AI_1 },
    ]);
    const err = expectRejected(
      applyRoster(oneAi, {
        type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: AI_2,
      }, ctx),
    );
    expect(err.message).toContain("AI");
    // No-op: still just the one AI system.
    expect(oneAi.pilots.PID!.mechs[0]!.loadouts[0]!.systems).toEqual([AI_1]);
  });

  test("one AI system alone is fine", () => {
    const s = run(rosterWithTechnophile(), [
      { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: AI_1 },
    ]);
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.systems).toEqual([AI_1]);
  });
});

describe("loadout invariants: Superheavy bracing (RAW: Heavy mount + 1 other mount empty)", () => {
  // Everest mounts are [Main(0), Flex(1), Heavy(2)]. A Superheavy (W_SUPER) only fits the
  // Heavy mount (2); bracing then requires one of the other two mounts left empty.
  test("a Superheavy with at least one other mount empty is fine (the brace)", () => {
    const s = run(rosterWithFrame(), [
      // Fill Main (0); leave Flex (1) empty as the brace; mount the Superheavy in Heavy (2).
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_SUPER },
    ]);
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[2]!.slots[0]!.weaponId).toBe(W_SUPER);
  });

  test("a Superheavy with every other mount full is hard-rejected (no mount to brace)", () => {
    // Fill Main (0) and Flex (1) first, leaving no spare; the Superheavy in Heavy (2) rejects.
    const noSpare = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_AUX },
    ]);
    const err = expectRejected(
      applyRoster(noSpare, {
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_SUPER,
      }, ctx),
    );
    expect(err.message).toContain("bracing");
    // No-op: the Heavy mount stays empty.
    expect(noSpare.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[2]!.slots[0]!.weaponId).toBeNull();
  });

  test("filling the last spare mount while a Superheavy is mounted is rejected (it consumes the brace)", () => {
    // Superheavy in Heavy (2) with Main (0) and Flex (1) both empty — legal (two spares).
    const withSuper = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_SUPER },
    ]);
    // Fill Main (0) — Flex (1) still free as the brace, so this is allowed.
    const oneSpare = run(withSuper, [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
    ]);
    // Filling the last free mount (Flex) would leave the Superheavy unbraced → reject.
    const err = expectRejected(
      applyRoster(oneSpare, {
        type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_AUX,
      }, ctx),
    );
    expect(err.message).toContain("bracing");
    expect(oneSpare.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[0]!.weaponId).toBeNull();
  });

  // superheavyBraceState is the shared bracing math the UI reads to mark a forced-brace
  // mount. freeMounts === required means "no slack" — every empty mount is now a brace.
  const mechOf = (s: RosterState) => s.pilots.PID!.mechs[0]!;
  const pilotOf = (s: RosterState) => s.pilots.PID!;
  test("superheavyBraceState: null with no Superheavy mounted", () => {
    const s = rosterWithFrame();
    expect(superheavyBraceState(mechOf(s), pilotOf(s), compendium)).toBeNull();
  });

  test("superheavyBraceState: two free mounts is slack (not yet reserved)", () => {
    // Superheavy in Heavy (2); Main (0) + Flex (1) both empty.
    const s = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_SUPER },
    ]);
    const brace = superheavyBraceState(mechOf(s), pilotOf(s), compendium);
    expect(brace).toEqual({ required: 1, freeMounts: 2, superheavyIds: [W_SUPER] });
    expect(brace!.freeMounts > brace!.required).toBe(true); // slack — UI offers equip
  });

  test("superheavyBraceState: one free mount is the reserved brace (no slack)", () => {
    // Superheavy in Heavy (2), Main (0) filled — only Flex (1) free, the brace.
    const s = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_SUPER },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
    ]);
    const brace = superheavyBraceState(mechOf(s), pilotOf(s), compendium);
    expect(brace).toEqual({ required: 1, freeMounts: 1, superheavyIds: [W_SUPER] });
    expect(brace!.freeMounts <= brace!.required).toBe(true); // no slack — UI marks RESERVED
  });
});

describe("loadout invariants: Flex mount exclusivity (D1, core p.32 — one Main weapon OR up to two Auxiliary)", () => {
  // Everest mount 1 is Flex, slot-count-normalized to 2 slots: slot 0 (Flex fitting, accepts
  // Main|Aux), slot 1 (Auxiliary fitting, accepts Aux only). Four legal configurations
  // plus both illegal-combination reject directions, proven through the real reducer
  // wall, not just the RAW table.

  test("Main alone in slot 0, slot 1 empty — legal", () => {
    const s = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_MAIN },
    ]);
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[0]!.weaponId).toBe(W_MAIN);
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[1]!.weaponId).toBeNull();
  });

  test("Aux alone in slot 0, slot 1 empty — legal (slot 0's Flex fitting also accepts Auxiliary)", () => {
    const s = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_AUX },
    ]);
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[0]!.weaponId).toBe(W_AUX);
  });

  test("Aux alone in slot 1, slot 0 empty — legal", () => {
    const s = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX },
    ]);
    expect(s.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[1]!.weaponId).toBe(W_AUX);
  });

  test("Aux + Aux, both slots — legal (the headline capability this project restores)", () => {
    const s = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_AUX },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX },
    ]);
    const mount = s.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!;
    expect(mount.slots[0]!.weaponId).toBe(W_AUX);
    expect(mount.slots[1]!.weaponId).toBe(W_AUX);
  });

  test("Main in slot 0 THEN Aux into slot 1 — rejected", () => {
    const withMain = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_MAIN },
    ]);
    const err = expectRejected(applyRoster(withMain, {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX,
    }, ctx));
    expect(err.message).toContain("Flex");
    expect(err.message).toContain("unequip");
    // No-op: the wall never silently drops the player's weapon — slot 1 stays
    // empty and the Main in slot 0 is untouched.
    expect(withMain.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[1]!.weaponId).toBeNull();
    expect(withMain.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[0]!.weaponId).toBe(W_MAIN);
  });

  test("Aux in slot 1 THEN Main into slot 0 — rejected (the mirror direction)", () => {
    const withAux = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX },
    ]);
    const err = expectRejected(applyRoster(withAux, {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_MAIN,
    }, ctx));
    expect(err.message).toContain("Flex");
    expect(err.message).toContain("unequip");
    // No-op: the player's Aux in slot 1 is never silently unequipped.
    expect(withAux.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[1]!.weaponId).toBe(W_AUX);
    expect(withAux.pilots.PID!.mechs[0]!.loadouts[0]!.mounts[1]!.slots[0]!.weaponId).toBeNull();
  });
});

// ── loadoutViolations — the all-violations selector ───────────────────────────
// `checkLoadoutInvariants` is `loadoutViolations(...)[0] ?? null` — this block pins that
// the two stay identical on the first-violation question (so every pin above stays
// correct) while also proving the widening is REAL: a later tenant is not shielded by an
// earlier one short-circuiting first.

describe("loadoutViolations — the equivalence contract with checkLoadoutInvariants", () => {
  test("equivalence, not tautology: both functions react to the SAME hand-corrupted mount, each checked against its own concrete literal (not against the other function's output)", () => {
    const s = run(rosterWithFrame(), []);
    const pilot = s.pilots.PID!;
    const mech = pilot.mechs[0]!;

    // Legal baseline: Everest's Flex mount (1) holding a Main alone in slot 0.
    const legalMech: MechData = {
      ...mech,
      loadouts: mech.loadouts.map((l, li) =>
        li !== mech.activeLoadoutIndex
          ? l
          : { ...l, mounts: l.mounts.map((m, i) => (i === 1 ? { ...m, slots: [{ weaponId: W_MAIN, modId: null }, { weaponId: null, modId: null }] } : m)) },
      ),
    };
    expect(checkLoadoutInvariants(legalMech, pilot, compendium)).toBeNull();
    expect(loadoutViolations(legalMech, pilot, compendium)).toEqual([]);

    // Corrupt: fill slot 1 with an Auxiliary alongside the Main still in slot 0 — the
    // Flex-exclusivity tenant's exact violation (core p.32).
    const corruptedMech: MechData = {
      ...legalMech,
      loadouts: legalMech.loadouts.map((l, li) =>
        li !== legalMech.activeLoadoutIndex
          ? l
          : { ...l, mounts: l.mounts.map((m, i) => (i === 1 ? { ...m, slots: [m.slots[0]!, { weaponId: W_AUX, modId: null }] } : m)) },
      ),
    };
    // Each assertion names a concrete expected kind — neither compares one function's
    // result to the other's, so this can't be a tautological "expected === formula
    // under test" false green; it fails if either tenant walk stops detecting the
    // corruption independently of the other.
    expect(checkLoadoutInvariants(corruptedMech, pilot, compendium)?.kind).toBe("flex");
    expect(loadoutViolations(corruptedMech, pilot, compendium).map((v) => v.kind)).toEqual(["flex"]);
  });

  test("multi-violation ordering: an over-SP AND flex-invalid mech reports the SP tenant first (tenant order unchanged) but the flex tenant STILL runs and is reported too — proving it is no longer shielded by the SP tenant's earlier short-circuit", () => {
    const s = run(rosterWithFrame(), []);
    const pilot = s.pilots.PID!;
    const mech = pilot.mechs[0]!;

    // Hand-build a mech that is simultaneously (a) over SP budget — 10 copies of a
    // non-unique, non-AI GMS-costed system pushed directly onto `loadout.systems`
    // (bypassing `equip_system`'s wall, which would hard-reject this one-at-a-time) —
    // and (b) Flex-invalid via the same corruption as above. `ms_ferrous_lash` is one
    // of the SP_FILLERS below the top-of-file fixture comment names as deliberately
    // NOT tg_unique/tg_ai, so repeating it trips only the SP tenant, not Unique/AI.
    const illegalMech: MechData = {
      ...mech,
      loadouts: mech.loadouts.map((l, li) =>
        li !== mech.activeLoadoutIndex
          ? l
          : {
              ...l,
              systems: Array.from({ length: 10 }, () => "ms_ferrous_lash"), // sp 2 × 10 = 20, over any Everest budget
              mounts: l.mounts.map((m, i) => (i === 1 ? { ...m, slots: [{ weaponId: W_MAIN, modId: null }, { weaponId: W_AUX, modId: null }] } : m)),
            },
      ),
    };

    const first = checkLoadoutInvariants(illegalMech, pilot, compendium);
    expect(first?.kind).toBe("sp"); // tenant order is unchanged: SP still wins first-violation

    const all = loadoutViolations(illegalMech, pilot, compendium);
    expect(all[0]!.kind).toBe("sp");
    // The flex tenant ran and reported DESPITE the SP tenant already having violated —
    // this is exactly the "no longer shielded" behavior `loadoutViolations` depends on
    // (composedMounts/superheavyBraceState/flexExclusivityViolation don't rely on the SP
    // tenant having passed first, so widening to all-violations is safe).
    expect(all.map((v) => v.kind)).toEqual(["sp", "flex"]);
  });
});

// ── core bonus untake produces a persisted-invalid loadout, never a rejected command ──
// `set_core_bonus` (and `un_retrofit_mount`, which shares the discipline) never call
// `checkLoadoutInvariants`/`loadoutViolations` — by design, since they never mutate a
// mech — so untaking a bonus that a mount's legality was depending on can leave the
// mech's COMPOSED presentation illegal with every command in the sequence accepted.
// Allow-and-flag: these stay accepted; the invalidity is surfaced by the derived selector
// instead. Both fixtures below are live repros driven through the real reducer (not
// hand-built mech state) so the "every command in the sequence comes back ok" claim is
// actually witnessed, not assumed.

describe("core bonus untake → persisted-invalid loadout (allow-and-flag, decisions/0107 amendment)", () => {
  const CB_MOUNT_RETROFITTING = "cb_mount_retrofitting";
  const CB_IMPROVED_ARMAMENT = "cb_improved_armament";

  test("Everest + cb_mount_retrofitting: retrofit the Flex mount to Main/Aux, equip Main+Aux (legal), untake — every command is accepted, and the persisted mount now presents as Flex holding an illegal Main+Aux pair (kind \"flex\"); retaking clears it", () => {
    const withMainAux = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 }, // budget floor(3/3) = 1; GMS is license-exempt
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
      { type: "retrofit_mount", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1 },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_MAIN },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX },
    ]);
    // Legal at this point — the retrofitted mount's Main/Aux fitting accepts both.
    expect(loadoutViolations(withMainAux.pilots.PID!.mechs[0]!, withMainAux.pilots.PID!, compendium)).toEqual([]);

    // Untake — a real `applyRoster` call, asserted `ok` (not inferred from a lack of
    // throw): `set_core_bonus` never touches the mech, so nothing here can reject.
    const untakeResult = applyRoster(withMainAux, {
      type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: false,
    }, ctx);
    expect(untakeResult.ok).toBe(true);
    const untaken = unwrap(untakeResult).state;

    // The mount now presents as Flex (the retrofit reverted) while its STORAGE still
    // holds the Main+Aux pair the retrofit's Main/Aux fitting had accepted — exactly
    // the rot-check §2(a) repro.
    const mount1 = composedMounts(
      untaken.pilots.PID!.mechs[0]!.loadouts[0]!,
      untaken.pilots.PID!,
      compendium,
    )[1]!;
    expect(mount1.type).toBe("Flex");
    expect(mount1.slots[0]!.weaponId).toBe(W_MAIN);
    expect(mount1.slots[1]!.weaponId).toBe(W_AUX);

    const violations = loadoutViolations(untaken.pilots.PID!.mechs[0]!, untaken.pilots.PID!, compendium);
    expect(violations).toHaveLength(1);
    expect(violations[0]!.kind).toBe("flex");
    expect(checkLoadoutInvariants(untaken.pilots.PID!.mechs[0]!, untaken.pilots.PID!, compendium)?.kind).toBe("flex");

    // Recovery: retaking the bonus is also accepted and clears the flag (the retrofit
    // presentation comes back, so the Main+Aux pair is legal again).
    const retakeResult = applyRoster(untaken, {
      type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_MOUNT_RETROFITTING, taken: true,
    }, ctx);
    expect(retakeResult.ok).toBe(true);
    const retaken = unwrap(retakeResult).state;
    expect(loadoutViolations(retaken.pilots.PID!.mechs[0]!, retaken.pilots.PID!, compendium)).toEqual([]);
  });

  test("Balor + cb_improved_armament: fill the Main mount, equip the Cyclone Pulse Rifle (Superheavy) in the Heavy mount braced by the bonus Flex mount (legal), untake — every command is accepted, and the persisted result loses its brace (kind \"superheavy\"); retaking clears it", () => {
    const withSuperheavy = run(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 }, // budget floor(3/3) = 1; license budget 3 covers balor@2
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true },
      { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: BALOR }, // native [Main(0), Heavy(1)]; Flex bonus tail composes at 2
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_SUPER },
    ]);
    // Legal at this point — the empty Improved Armament Flex mount (composed index 2)
    // is the one free mount bracing the Superheavy in Heavy.
    expect(loadoutViolations(withSuperheavy.pilots.PID!.mechs[0]!, withSuperheavy.pilots.PID!, compendium)).toEqual([]);

    // Untake — a real `applyRoster` call, asserted `ok`: `set_core_bonus` never touches
    // the mech (or the bonus-mount tail computation reruns from a clean `pilot.coreBonuses`
    // read), so nothing here can reject.
    const untakeResult = applyRoster(withSuperheavy, {
      type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: false,
    }, ctx);
    expect(untakeResult.ok).toBe(true);
    const untaken = unwrap(untakeResult).state;

    // The Flex bonus mount is gone from the composed array — the Superheavy's brace
    // vanished with it — exactly the rot-check §2(b) repro.
    expect(composedMounts(untaken.pilots.PID!.mechs[0]!.loadouts[0]!, untaken.pilots.PID!, compendium)).toHaveLength(2);
    const brace = superheavyBraceState(untaken.pilots.PID!.mechs[0]!, untaken.pilots.PID!, compendium);
    expect(brace).toEqual({ required: 1, freeMounts: 0, superheavyIds: [W_SUPER] });

    const violations = loadoutViolations(untaken.pilots.PID!.mechs[0]!, untaken.pilots.PID!, compendium);
    expect(violations).toHaveLength(1);
    expect(violations[0]!.kind).toBe("superheavy");
    expect(checkLoadoutInvariants(untaken.pilots.PID!.mechs[0]!, untaken.pilots.PID!, compendium)?.kind).toBe("superheavy");

    // Recovery: retaking the bonus is also accepted and clears the flag (the Flex
    // bonus mount reappears as the brace).
    const retakeResult = applyRoster(untaken, {
      type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: CB_IMPROVED_ARMAMENT, taken: true,
    }, ctx);
    expect(retakeResult.ok).toBe(true);
    const retaken = unwrap(retakeResult).state;
    expect(loadoutViolations(retaken.pilots.PID!.mechs[0]!, retaken.pilots.PID!, compendium)).toEqual([]);
  });
});

describe("flexSlot1Locked — the single shared predicate the \"flex\" tenant AND the editor's slot-1 lock affordance both read (mount-model-fidelity Phase 1B/1C)", () => {
  // Pins the no-drift guarantee: the wall's tenant and the display-only affordance
  // can't diverge because there is exactly one derivation between them.

  test("Main in slot 0 — locked=true, and checkLoadoutInvariants names it a \"flex\" violation if slot 1 is also filled", () => {
    const s = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_MAIN },
    ]);
    const pilot = s.pilots.PID!;
    const mech = pilot.mechs[0]!;
    const loadout = mech.loadouts[mech.activeLoadoutIndex]!;
    const flexMount = composedMounts(loadout, pilot, compendium)[1]!;
    expect(flexMount.type).toBe("Flex");
    expect(flexSlot1Locked(flexMount, compendium)).toBe(true);

    // The wall itself never lets slot 1 get filled here (that's the tenant working) —
    // so hand-build the resulting mech `checkLoadoutInvariants` would see if it did,
    // to prove the tenant calls the SAME predicate rather than a second copy of it.
    const illegalMech: MechData = {
      ...mech,
      loadouts: mech.loadouts.map((l, li) =>
        li !== mech.activeLoadoutIndex
          ? l
          : {
              ...l,
              mounts: l.mounts.map((m, i) =>
                i === 1 ? { ...m, slots: [{ weaponId: W_MAIN, modId: null }, { weaponId: W_AUX, modId: null }] } : m,
              ),
            },
      ),
    };
    expect(checkLoadoutInvariants(illegalMech, pilot, compendium)?.kind).toBe("flex");
  });

  test("Aux in slot 0 — locked=false, and two Aux (both slots) stays legal", () => {
    const s = run(rosterWithFrame(), [
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0, weaponId: W_AUX },
      { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 1, weaponId: W_AUX },
    ]);
    const pilot = s.pilots.PID!;
    const mech = pilot.mechs[0]!;
    const loadout = mech.loadouts[mech.activeLoadoutIndex]!;
    const flexMount = composedMounts(loadout, pilot, compendium)[1]!;
    expect(flexSlot1Locked(flexMount, compendium)).toBe(false);
    expect(checkLoadoutInvariants(mech, pilot, compendium)).toBeNull();
  });
});

// ── 3. Migration pipeline still applies cleanly ───────────────────────────────

describe("migration", () => {
  test("migrate(round-tripped built roster) === the roster", () => {
    const built = unwrap(applyRoster(rosterWithFrame(), {
      type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID",
      mountIdx: 2, slotIdx: 0, weaponId: W_HEAVY,
    }, ctx)).state;
    const json = JSON.parse(JSON.stringify(built));
    expect(migrate(json)).toEqual(built);
  });
});
