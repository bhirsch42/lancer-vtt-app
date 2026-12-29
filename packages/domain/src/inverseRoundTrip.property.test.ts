/**
 * The inverse round-trip **property**, generically.
 *
 * The single load-bearing law of the whole command stack: for any command `c`
 * legal against state `s`,
 *
 *     apply(s, apply(s, c).inverse).state  deep-equals  s
 *
 * Every per-domain reducer test already asserts this command-by-command. What was
 * missing is one *generic* property runner that takes a domain's `apply` and a
 * representative **corpus** of `{ state, command }` pairs and proves the law over
 * all of them through a single assertion — the same harness for roster, encounter,
 * game, and presence. That uniformity is what converts the Phase-3 `History`
 * extraction from "scary core refactor" into "refactor behind a proof": the proof
 * lives here, parameterized exactly the way `History<S, Cmd, Evt>` will be.
 *
 * The corpus per domain is built to be *representative*, not exhaustive — every
 * leaf command type that has a non-trivial inverse, plus a multi-command batch,
 * plus the interesting edge cases (lossless restore of a built subtree, a clamped
 * set whose inverse must restore the true prior value, a turn-pointer shift, a
 * no-op move). Add a command type → add a corpus entry here and the law covers it
 * for free.
 */

import { describe, expect, test } from "bun:test";
import {
  apply as applyPresence,
  unwrap,
  type ApplyCtx,
  type ApplyResult,
  type CommandError,
  type Command as PresenceCommand,
  type PresenceState,
  type Result,
} from "@lancer-vtt/shared";
import { Compendium, loadCoreCompendium } from "@lancer-vtt/compendium";
import { hexCell } from "./encounter/types";

import { applyRoster } from "./reducer";
import { emptyRoster } from "./migrate";
import type { RosterCommand, RosterState } from "./index";

import { applyEncounter } from "./encounter/reducer";
import { emptyEncounter } from "./encounter/migrate";
import type { Combatant, EncounterState } from "./encounter/types";
import type { EncounterCommand } from "./encounter/commands";

import { applyGame } from "./game/reducer";
import { emptyGame } from "./game/migrate";
import type { CapturedRoom, CapturedWorld, GameCommand } from "./game/commands";
import type { GameState } from "./game/types";
import { customTerrainCell } from "./encounter/terrain";

// ── The generic property runner ────────────────────────────────────────────────

/** One corpus entry: a command to fire against a given starting state. */
type RoundTripCase<State, Cmd> = {
  /** A label for the failing-test message. */
  readonly name: string;
  /** The state the command is legal against. */
  readonly state: State;
  /** The command to apply (and then invert). */
  readonly command: Cmd;
}

/** A domain plugged into the generic runner: its bound `apply` + a corpus. */
type DomainCorpus<State, Cmd extends { type: string }, Event> = {
  readonly domain: string;
  readonly apply: (
    state: State,
    command: Cmd,
    ctx?: ApplyCtx,
  ) => Result<ApplyResult<State, Cmd, Event>, CommandError>;
  /** Optional read-only context (the compendium) threaded into every apply. */
  readonly ctx?: ApplyCtx;
  readonly cases: ReadonlyArray<RoundTripCase<State, Cmd>>;
}

/**
 * Register the inverse round-trip property for one domain: for every corpus case,
 * `apply(s, apply(s, c).inverse).state` deep-equals `s`. This is the generic core
 * — the *only* thing that varies between domains is the `apply` binding and the
 * corpus, exactly the seam the `History` generic will parameterize.
 */
function runInverseRoundTrip<State, Cmd extends { type: string }, Event>(
  spec: DomainCorpus<State, Cmd, Event>,
): void {
  describe(`inverse round-trip property — ${spec.domain}`, () => {
    test("the corpus is non-trivial (guards against an empty proof)", () => {
      expect(spec.cases.length).toBeGreaterThanOrEqual(4);
    });
    for (const c of spec.cases) {
      test(c.name, () => {
        const fwd = unwrap(spec.apply(c.state, c.command, spec.ctx));
        const back = unwrap(spec.apply(fwd.state, fwd.inverse, spec.ctx));
        expect(back.state).toEqual(c.state);
      });
    }
  });
}

// ── Roster corpus ──────────────────────────────────────────────────────────────

const compendium: Compendium = loadCoreCompendium();
const rosterCtx: ApplyCtx = { compendium };
const A = "actor-1";

const EVEREST = "mf_standard_pattern_i_everest";
const W_MAIN = "mw_assault_rifle"; // size Main, type Rifle
const W_HEAVY = "mw_anti_materiel_rifle"; // size Heavy
const SYS_SP1 = "ms_custom_paint_job"; // a system with sp 1 (within an Everest's budget)
const MOD_RIFLE = "wm_nanocomposite_adaptation"; // sp 2, allowed_types includes "Rifle"

function rosterRun(state: RosterState, cmds: RosterCommand[]): RosterState {
  let s = state;
  for (const cmd of cmds) s = unwrap(applyRoster(s, cmd, rosterCtx)).state;
  return s;
}

function rosterWithMech(): RosterState {
  return rosterRun(emptyRoster(), [
    { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
    { type: "create_mech", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", name: "Mech-1" },
  ]);
}

/**
 * A pilot levelled past LL0, for the talent/trigger round-trip cases. Concentrated ranks
 * (II/III in a single key) are only legal from LL1 up — the LL0 shape wall pins every
 * talent and trigger to rank I — and these cases are about the *inverse*, not the shape,
 * so they level first rather than shrink to rank I and stop exercising a rank change.
 */
function rosterLevelled(): RosterState {
  return rosterRun(rosterWithMech(), [
    { type: "set_level", actorId: A, pilotId: "PID", level: 3 },
  ]);
}

function rosterWithFrame(): RosterState {
  // Earn balor rank 2 (level 2 → budget 2) so the MOD_RIFLE corpus cases pass the
  // Phase-2 equip gate; the granted license is part of the state and round-trips
  // cleanly. GMS weapons/SYS_SP1 are license-free, so this is harmless for them.
  return rosterRun(rosterWithMech(), [
    { type: "set_level", actorId: A, pilotId: "PID", level: 2 },
    { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "balor", rank: 2 },
    { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
  ]);
}

function rosterWithWeapon(): RosterState {
  return rosterRun(rosterWithFrame(), [
    { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
  ]);
}

function rosterWithSystem(): RosterState {
  return rosterRun(rosterWithFrame(), [
    { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1 },
  ]);
}

/** A roster with a mod attached to the equipped weapon (mount 0 / slot 0). */
function rosterWithMod(): RosterState {
  return rosterRun(rosterWithWeapon(), [
    { type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, modId: MOD_RIFLE },
  ]);
}

/** A frame loadout carrying BOTH a system and a weapon-with-mod. */
function rosterWithSystemAndMod(): RosterState {
  return rosterRun(rosterWithMod(), [
    { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1 },
  ]);
}

// printed-mech-state: plausible blueprint-derived maxima (the reducer reads them off the
// command; their exactness doesn't matter to the round-trip law, only the command's legality).
const PM_MAX = { maxHp: 10, maxStructure: 4, maxStress: 4, repairCapMax: 5 };

/** A roster whose mech "MID" carries a non-pristine printed-mech record (damaged + spent cap). */
function rosterWithPrintedMech(): RosterState {
  return rosterRun(rosterWithMech(), [
    { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 4, structure: 3, repairsRemaining: 2 },
  ]);
}

// A second (and third) pilot's mech, so the pooled restore's
// cross-pilot contribution is a genuine round-trip case, and a wreck-marked destroyed "MID".
function rosterWithSecondPilot(): RosterState {
  return rosterRun(rosterWithMech(), [
    { type: "create_pilot", actorId: A, pilotId: "PID2", callsign: "GHOST", name: "Nyx", owner: A },
    { type: "create_mech", actorId: A, pilotId: "PID2", mechId: "MID2", loadoutId: "LID2", name: "Mech-2" },
  ]);
}

function rosterWithThirdPilot(): RosterState {
  return rosterRun(rosterWithSecondPilot(), [
    { type: "create_pilot", actorId: A, pilotId: "PID3", callsign: "WISP", name: "Kade", owner: A },
    { type: "create_mech", actorId: A, pilotId: "PID3", mechId: "MID3", loadoutId: "LID3", name: "Mech-3" },
  ]);
}

/** "MID" carries a destroyed wreck marker, with a second pilot's mech available to contribute. */
function rosterWithDestroyedWreck(): RosterState {
  return rosterRun(rosterWithSecondPilot(), [
    { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "wreck" },
  ]);
}

/** "MID" carries a destroyed wreck marker; a THIRD pilot is also available to contribute. */
function rosterWithDestroyedWreckThreePilots(): RosterState {
  return rosterRun(rosterWithThirdPilot(), [
    { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "wreck" },
  ]);
}

/** "MID" carries a destroyed vaporized marker. */
function rosterWithVaporized(): RosterState {
  return rosterRun(rosterWithMech(), [
    { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "vaporized" },
  ]);
}

const rosterCases: ReadonlyArray<RoundTripCase<RosterState, RosterCommand>> = [
  {
    name: "create_pilot ↔ delete_pilot",
    state: emptyRoster(),
    command: { type: "create_pilot", actorId: A, pilotId: "PID", callsign: "ROOK", name: "Ada", owner: A },
  },
  {
    name: "delete_pilot ↔ restore_pilot (lossless: built subtree with a weapon)",
    state: rosterWithWeapon(),
    command: { type: "delete_pilot", actorId: A, pilotId: "PID" },
  },
  {
    name: "set_pilot_text ↔ set_pilot_text",
    state: rosterWithMech(),
    command: { type: "set_pilot_text", actorId: A, pilotId: "PID", field: "callsign", value: "BISHOP" },
  },
  {
    // Base state already carries a REAL prior `notes` value (not absent) — an absent→set
    // transition can't round-trip by exact equality (its inverse restores "" per the
    // documented optional-field convention, not the absent key), same caveat as every other
    // optional string field in this corpus. See `reducer.test.ts`'s `set_mech_notes` test for
    // the absent-case coverage.
    name: "set_mech_notes ↔ set_mech_notes",
    state: rosterRun(rosterWithMech(), [
      { type: "set_mech_notes", actorId: A, pilotId: "PID", mechId: "MID", notes: "Prior notes." },
    ]),
    command: { type: "set_mech_notes", actorId: A, pilotId: "PID", mechId: "MID", notes: "Field notes." },
  },
  {
    // Absent → set → absent round-trips exactly: the inverse omits `prototype` when there was none.
    name: "set_mech_prototype ↔ set_mech_prototype",
    state: rosterWithMech(),
    command: { type: "set_mech_prototype", actorId: A, pilotId: "PID", mechId: "MID", prototype: { revisions: ["optics", "shielding"], limitedUses: 5 } },
  },
  {
    // Absent → picked → absent: the inverse omits `damageType` when none was picked.
    name: "set_pilot_gear_damage_type ↔ set_pilot_gear_damage_type",
    state: rosterRun(rosterWithMech(), [{ type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: "pg_light_signature" }]),
    command: { type: "set_pilot_gear_damage_type", actorId: A, pilotId: "PID", gearId: "pg_light_signature", damageType: "explosive" },
  },
  {
    name: "set_level ↔ set_level",
    state: rosterWithMech(),
    command: { type: "set_level", actorId: A, pilotId: "PID", level: 5 },
  },
  {
    name: "set_mech_skill ↔ set_mech_skill",
    state: rosterRun(rosterWithMech(), [{ type: "set_level", actorId: A, pilotId: "PID", level: 6 }]),
    command: { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "hull", value: 3 },
  },
  {
    name: "set_skill_trigger (add) ↔ set_skill_trigger (back to 0)",
    state: rosterLevelled(),
    command: { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: "sk_act_unseen_or_unheard", rank: 3 },
  },
  {
    name: "set_skill_trigger (change rank) ↔ set_skill_trigger (restore prior rank)",
    state: rosterRun(rosterLevelled(), [
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: "sk_act_unseen_or_unheard", rank: 1 },
    ]),
    command: { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: "sk_act_unseen_or_unheard", rank: 3 },
  },
  {
    name: "set_skill_trigger (remove) ↔ set_skill_trigger (restore)",
    state: rosterRun(rosterLevelled(), [
      { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: "sk_act_unseen_or_unheard", rank: 2 },
    ]),
    command: { type: "set_skill_trigger", actorId: A, pilotId: "PID", skillId: "sk_act_unseen_or_unheard", rank: 0 },
  },
  {
    name: "set_talent_rank (add) ↔ set_talent_rank (back to 0)",
    state: rosterLevelled(),
    command: { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: "t_ace", rank: 2 },
  },
  {
    name: "set_talent_rank (change rank) ↔ set_talent_rank (restore prior rank)",
    state: rosterRun(rosterLevelled(), [
      { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: "t_ace", rank: 1 },
    ]),
    command: { type: "set_talent_rank", actorId: A, pilotId: "PID", talentId: "t_ace", rank: 3 },
  },
  {
    name: "set_license_rank (add) ↔ set_license_rank (back to 0)",
    state: rosterRun(rosterWithMech(), [{ type: "set_level", actorId: A, pilotId: "PID", level: 3 }]),
    command: { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "blackbeard", rank: 3 },
  },
  {
    name: "set_license_rank (change rank) ↔ set_license_rank (restore prior rank)",
    state: rosterRun(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "blackbeard", rank: 1 },
    ]),
    command: { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "blackbeard", rank: 3 },
  },
  {
    name: "set_core_bonus (take GMS) ↔ set_core_bonus (clear)",
    state: rosterRun(rosterWithMech(), [{ type: "set_level", actorId: A, pilotId: "PID", level: 3 }]),
    command: { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: "cb_overpower_caliber", taken: true },
  },
  {
    name: "set_core_bonus (clear a held bonus) ↔ set_core_bonus (re-take)",
    state: rosterRun(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 3 },
      { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: "cb_overpower_caliber", taken: true },
    ]),
    command: { type: "set_core_bonus", actorId: A, pilotId: "PID", bonusId: "cb_overpower_caliber", taken: false },
  },
  {
    name: "set_license_rank (remove) ↔ set_license_rank (restore)",
    state: rosterRun(rosterWithMech(), [
      { type: "set_level", actorId: A, pilotId: "PID", level: 2 },
      { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "blackbeard", rank: 2 },
    ]),
    command: { type: "set_license_rank", actorId: A, pilotId: "PID", licenseId: "blackbeard", rank: 0 },
  },
  {
    name: "add_pilot_gear ↔ remove_pilot_gear",
    state: rosterWithMech(),
    command: { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: "pg_light_hardsuit" },
  },
  {
    name: "remove_pilot_gear (a held id) ↔ add_pilot_gear (re-add)",
    state: rosterRun(rosterWithMech(), [
      { type: "add_pilot_gear", actorId: A, pilotId: "PID", gearId: "pg_light_hardsuit" },
    ]),
    command: { type: "remove_pilot_gear", actorId: A, pilotId: "PID", gearId: "pg_light_hardsuit" },
  },
  {
    name: "create_mech ↔ delete_mech",
    state: rosterWithMech(),
    command: { type: "create_mech", actorId: A, pilotId: "PID", mechId: "M2", loadoutId: "L2", name: "Mech-2" },
  },
  {
    name: "delete_mech ↔ restore_mech (lossless: mech with a weapon)",
    state: rosterWithWeapon(),
    command: { type: "delete_mech", actorId: A, pilotId: "PID", mechId: "MID" },
  },
  {
    name: "select_frame ↔ restore_loadout (from frameless)",
    state: rosterWithMech(),
    command: { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
  },
  {
    name: "select_frame ↔ restore_loadout (frame re-select preserves prior weapons on undo)",
    state: rosterWithWeapon(),
    command: { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
  },
  {
    name: "equip_weapon ↔ unequip_weapon",
    state: rosterWithFrame(),
    command: { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, weaponId: W_MAIN },
  },
  {
    name: "unequip_weapon ↔ equip_weapon (re-equips the displaced weapon)",
    state: rosterWithWeapon(),
    command: { type: "unequip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0 },
  },
  {
    name: "unequip on an empty slot round-trips as a no-op",
    state: rosterWithFrame(),
    command: { type: "unequip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 1, slotIdx: 0 },
  },
  {
    name: "equip_system ↔ unequip_system",
    state: rosterWithFrame(),
    command: { type: "equip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1 },
  },
  {
    name: "unequip_system ↔ equip_system (re-equips the removed system)",
    state: rosterWithSystem(),
    command: { type: "unequip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1 },
  },
  {
    name: "unequip_system on an absent id round-trips as a no-op",
    state: rosterWithFrame(),
    command: { type: "unequip_system", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", systemId: SYS_SP1 },
  },
  {
    name: "attach_mod ↔ detach_mod",
    state: rosterWithWeapon(),
    command: { type: "attach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0, modId: MOD_RIFLE },
  },
  {
    name: "detach_mod ↔ attach_mod (re-attaches the removed mod)",
    state: rosterWithMod(),
    command: { type: "detach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0 },
  },
  {
    name: "detach_mod on an unmodded weapon round-trips as a no-op",
    state: rosterWithWeapon(),
    command: { type: "detach_mod", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0 },
  },
  {
    name: "unequip_weapon on a MODDED weapon ↔ batch[equip_weapon, attach_mod] (mod survives)",
    state: rosterWithMod(),
    command: { type: "unequip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 0, slotIdx: 0 },
  },
  {
    name: "select_frame ↔ restore_loadout — a loadout with a SYSTEM survives the round-trip (Phase 3.3)",
    state: rosterWithSystem(),
    command: { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
  },
  {
    name: "select_frame ↔ restore_loadout — a WEAPON-WITH-MOD survives the round-trip (Phase 3.3)",
    state: rosterWithSystemAndMod(),
    command: { type: "select_frame", actorId: A, pilotId: "PID", mechId: "MID", frameId: EVEREST },
  },
  {
    name: "spend_repairs (hp, from pristine) ↔ restore_printed_mech_state (deletes the freshly-minted key)",
    state: rosterWithMech(),
    command: { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "hp", ...PM_MAX },
  },
  {
    name: "spend_repairs (structure, over an existing record) ↔ restore_printed_mech_state (prior record)",
    state: rosterWithPrintedMech(),
    command: { type: "spend_repairs", actorId: A, pilotId: "PID", mechId: "MID", track: "structure", ...PM_MAX },
  },
  {
    name: "full_repair (an existing record) ↔ restore_printed_mech_state (splices it back)",
    state: rosterWithPrintedMech(),
    command: { type: "full_repair", actorId: A, pilotId: "PID", mechId: "MID" },
  },
  {
    name: "full_repair (no record — no-op) ↔ restore_printed_mech_state (no-op)",
    state: rosterWithMech(),
    command: { type: "full_repair", actorId: A, pilotId: "PID", mechId: "MID" },
  },
  {
    // A rolled prototype is marked `rerollDue` (ll1-readiness 3.4): the inverse is a batch that also restores the unmarked record.
    name: "full_repair (a rolled prototype) ↔ batch of restore_printed_mech_state and set_mech_prototype",
    state: unwrap(applyRoster(rosterWithPrintedMech(), { type: "set_mech_prototype", actorId: A, pilotId: "PID", mechId: "MID", prototype: { limitedUses: 6 } })).state,
    command: { type: "full_repair", actorId: A, pilotId: "PID", mechId: "MID" },
  },
  {
    name: "rest (half HP back) ↔ set_pilot_hp (the prior HP)",
    state: unwrap(applyRoster(rosterWithMech(), { type: "set_pilot_hp", actorId: A, pilotId: "PID", hp: 1 })).state,
    command: { type: "rest", actorId: A, pilotId: "PID", maxHp: 6 },
  },
  {
    name: "full_repair_squad (active mech record) ↔ batch of restore_printed_mech_state",
    state: rosterWithPrintedMech(),
    command: { type: "full_repair_squad", actorId: A, pilotIds: ["PID"] },
  },
  {
    name: "apply_printed_mech_state (over absent) ↔ restore_printed_mech_state (deletes)",
    state: rosterWithMech(),
    command: { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 6, repairsRemaining: 3 },
  },
  {
    name: "apply_printed_mech_state (over an existing record) ↔ restore_printed_mech_state (prior)",
    state: rosterWithPrintedMech(),
    command: { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", hp: 1, stress: 2 },
  },
  {
    name: "apply_printed_mech_state (all-pristine payload deletes the key) ↔ restore_printed_mech_state",
    state: rosterWithPrintedMech(),
    command: { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID" },
  },
  {
    name: "apply_printed_mech_state (destroyed: wreck marker) ↔ restore_printed_mech_state (deletes)",
    state: rosterWithMech(),
    command: { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "wreck" },
  },
  {
    name: "apply_printed_mech_state (destroyed: vaporized marker) ↔ restore_printed_mech_state (deletes)",
    state: rosterWithMech(),
    command: { type: "apply_printed_mech_state", actorId: A, pilotId: "PID", mechId: "MID", destroyed: "vaporized" },
  },
  {
    // A single-contributor pooled restore — the inverse is a `batch` of
    // one restore_printed_mech_state per touched pilot/mech (here: the target only, since the
    // contributor draws its own pristine cap and the resulting record is empty either way for
    // the round-trip law to hold across BOTH touched keys).
    name: "restore_destroyed_mech (single contributor) ↔ batch(restore_printed_mech_state × touched keys)",
    state: rosterWithDestroyedWreck(),
    command: {
      type: "restore_destroyed_mech", actorId: A, pilotId: "PID", mechId: "MID",
      contributions: [{ pilotId: "PID2", mechId: "MID2", repairs: 4, repairCapMax: 5 }],
    },
  },
  {
    // Cross-pilot pooling across TWO DIFFERENT contributors — proves the batch inverse
    // restores every distinct touched key (target + both contributors).
    name: "restore_destroyed_mech (pooled across 2 DIFFERENT contributors) ↔ batch(restore_printed_mech_state × touched keys)",
    state: rosterWithDestroyedWreckThreePilots(),
    command: {
      type: "restore_destroyed_mech", actorId: A, pilotId: "PID", mechId: "MID",
      contributions: [
        { pilotId: "PID2", mechId: "MID2", repairs: 3, repairCapMax: 5 },
        { pilotId: "PID3", mechId: "MID3", repairs: 1, repairCapMax: 5 },
      ],
    },
  },
  {
    name: "reprint (a wreck record) ↔ restore_printed_mech_state (splices it back)",
    state: rosterWithDestroyedWreck(),
    command: { type: "reprint", actorId: A, pilotId: "PID", mechId: "MID" },
  },
  {
    name: "reprint (a vaporized record) ↔ restore_printed_mech_state (splices it back)",
    state: rosterWithVaporized(),
    command: { type: "reprint", actorId: A, pilotId: "PID", mechId: "MID" },
  },
  {
    name: "record_encounter_commit (first record) ↔ record_encounter_commit null (field absent again)",
    state: rosterWithMech(),
    command: { type: "record_encounter_commit", actorId: A, encounterId: "fight-a", at: "2026-09-26T00:00:00.000Z" },
  },
  {
    name: "record_encounter_commit (re-commit) ↔ record_encounter_commit (the prior time)",
    state: { ...rosterWithMech(), encounterCommits: { "fight-a": "2026-09-22T00:00:00.000Z", "fight-b": "2026-09-23T00:00:00.000Z" } },
    command: { type: "record_encounter_commit", actorId: A, encounterId: "fight-a", at: "2026-09-26T00:00:00.000Z" },
  },
  {
    name: "apply_npc_wear (first seed) ↔ clear_npc_wear (field absent again)",
    state: rosterWithMech(),
    command: { type: "apply_npc_wear", actorId: A, key: "rocket", wear: { hp: 27 } },
  },
  {
    name: "apply_npc_wear (replace) ↔ apply_npc_wear (the prior entry)",
    state: { ...rosterWithMech(), npcWear: { rocket: { hp: 27, stress: 1 }, mule: { destroyed: true } } },
    command: { type: "apply_npc_wear", actorId: A, key: "rocket", wear: { hp: 18 } },
  },
  {
    name: "clear_npc_wear ↔ apply_npc_wear (the prior entry)",
    state: { ...rosterWithMech(), npcWear: { rocket: { hp: 27 } } },
    command: { type: "clear_npc_wear", actorId: A, key: "rocket" },
  },
  {
    name: "a multi-command batch round-trips atomically",
    state: rosterWithFrame(),
    command: {
      type: "batch",
      commands: [
        { type: "set_level", actorId: A, pilotId: "PID", level: 4 },
        { type: "set_mech_skill", actorId: A, pilotId: "PID", skill: "hull", value: 2 },
        { type: "equip_weapon", actorId: A, pilotId: "PID", mechId: "MID", loadoutId: "LID", mountIdx: 2, slotIdx: 0, weaponId: W_HEAVY },
      ],
    },
  },
];

// ── Encounter corpus ─────────────────────────────────────────────────────────────

const ENC_ACTOR = "actor-1";

function mech(id: string, name = id): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** An NPC combatant fixture (the `"npc"` side, no heat track). */
function npc(id: string, name = id): Combatant {
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 8, armor: 1, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc" },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos: null,
  };
}

function encWith(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-1", "Test Encounter", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ENC_ACTOR, combatant: c })).state;
  return s;
}

/** An encounter with three placed combatants, mid-round (one PC has taken its turn). */
function encPlacedAdvanced(): EncounterState {
  let s = encWith(mech("m1"), mech("m2"), mech("m3"));
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: ENC_ACTOR, combatantId: "m1", to: hexCell(0, 0) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "m1" })).state;
  s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ENC_ACTOR, combatantId: "m1" })).state;
  return s;
}

/** An encounter with one placed, statused combatant (a rich subtree to restore). */
function encRich(): EncounterState {
  let s = encWith(mech("m1"));
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: ENC_ACTOR, combatantId: "m1", to: hexCell(1, 0) })).state;
  s = unwrap(applyEncounter(s, { type: "apply_status", actorId: ENC_ACTOR, combatantId: "m1", status: "Lock On" })).state;
  s = unwrap(applyEncounter(s, { type: "set_hp", actorId: ENC_ACTOR, combatantId: "m1", hp: 4 })).state;
  return s;
}

const encounterCases: ReadonlyArray<RoundTripCase<EncounterState, EncounterCommand>> = [
  {
    name: "add_combatant ↔ remove_combatant",
    state: emptyEncounter("e", "n", "2d-hex"),
    command: { type: "add_combatant", actorId: ENC_ACTOR, combatant: mech("m1") },
  },
  {
    name: "remove_combatant (rich subtree) ↔ restore_combatant",
    state: encRich(),
    command: { type: "remove_combatant", actorId: ENC_ACTOR, combatantId: "m1" },
  },
  {
    name: "remove_combatant (mid-round, the unit has already acted) restores state exactly",
    state: encPlacedAdvanced(),
    command: { type: "remove_combatant", actorId: ENC_ACTOR, combatantId: "m1" },
  },
  {
    name: "set_hp ↔ set_hp (clamped: inverse restores the true prior value)",
    state: unwrap(applyEncounter(encWith(mech("m1")), { type: "set_hp", actorId: ENC_ACTOR, combatantId: "m1", hp: 3 })).state,
    command: { type: "set_hp", actorId: ENC_ACTOR, combatantId: "m1", hp: 999 },
  },
  {
    name: "set_heat ↔ set_heat",
    state: encWith(mech("m1")),
    command: { type: "set_heat", actorId: ENC_ACTOR, combatantId: "m1", heat: 3 },
  },
  {
    name: "apply_status ↔ remove_status",
    state: encWith(mech("m1")),
    command: { type: "apply_status", actorId: ENC_ACTOR, combatantId: "m1", status: "Impaired" },
  },
  {
    name: "remove_status ↔ apply_status",
    state: unwrap(applyEncounter(encWith(mech("m1")), { type: "apply_status", actorId: ENC_ACTOR, combatantId: "m1", status: "Prone" })).state,
    command: { type: "remove_status", actorId: ENC_ACTOR, combatantId: "m1", status: "Prone" },
  },
  {
    name: "set_combatant_name ↔ set_combatant_name",
    state: encWith(mech("m1", "Old")),
    command: { type: "set_combatant_name", actorId: ENC_ACTOR, combatantId: "m1", name: "New" },
  },
  {
    name: "set_token_image ↔ set_token_image (first set inverts to a clear)",
    state: encWith(mech("m1")),
    command: { type: "set_token_image", actorId: ENC_ACTOR, combatantId: "m1", image: "/api/uploads/token-images/m1.png?v=1" },
  },
  {
    name: "set_token_image clear ↔ set_token_image (restores the removed image)",
    state: unwrap(applyEncounter(encWith(mech("m1")), { type: "set_token_image", actorId: ENC_ACTOR, combatantId: "m1", image: "/api/uploads/token-images/m1.png?v=1" })).state,
    command: { type: "set_token_image", actorId: ENC_ACTOR, combatantId: "m1" },
  },
  {
    name: "order_combatants ↔ order_combatants (restores prior order)",
    state: encWith(mech("m1"), mech("m2"), mech("m3")),
    command: { type: "order_combatants", actorId: ENC_ACTOR, order: ["m3", "m1", "m2"] },
  },
  {
    name: "move_token first placement (null → cell) ↔ restore_pos to null",
    state: encWith(mech("m1")),
    command: { type: "move_token", actorId: ENC_ACTOR, combatantId: "m1", to: hexCell(0, 0) },
  },
  {
    name: "move_token within speed ↔ restore_pos",
    // m1 placed, then activated — a real PLAY move is legal only during the unit's own turn
    // (`mayPlayMove`); the activation half is exercised separately by the activation cases below.
    state: (() => {
      const s = unwrap(applyEncounter(encWith(mech("m1")), { type: "move_token", actorId: ENC_ACTOR, combatantId: "m1", to: hexCell(0, 0) })).state;
      return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "m1" })).state;
    })(),
    command: { type: "move_token", actorId: ENC_ACTOR, combatantId: "m1", to: hexCell(3, 0) },
  },
  {
    name: "walk_token past the move budget on its own turn ↔ restore_pos (activation restored)",
    state: (() => {
      const s = unwrap(applyEncounter(encWith(mech("m1")), { type: "move_token", actorId: ENC_ACTOR, combatantId: "m1", to: hexCell(0, 0) })).state;
      return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "m1" })).state;
    })(),
    command: { type: "walk_token", actorId: ENC_ACTOR, combatantId: "m1", path: [0, 1, 2, 3, 4, 5, 6, 7].map((q) => hexCell(q, 0)) },
  },
  {
    name: "walk_token off its turn ↔ restore_pos",
    state: encPlacedAdvanced(),
    command: { type: "walk_token", actorId: ENC_ACTOR, combatantId: "m1", path: [0, 1, 2].map((q) => hexCell(q, 0)) },
  },
  {
    name: "move_token consuming the per-activation budget ↔ restore_pos (pos + budget)",
    // m1 placed, then activated so its move budget is tracked — the budget-consuming move
    // captures BOTH pos and the prior budget in its inverse (raw-movement-enforcement).
    state: (() => {
      let s = unwrap(applyEncounter(encWith(mech("m1")), { type: "move_token", actorId: ENC_ACTOR, combatantId: "m1", to: hexCell(0, 0) })).state;
      return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "m1" })).state;
    })(),
    command: { type: "move_token", actorId: ENC_ACTOR, combatantId: "m1", to: hexCell(3, 0) },
  },
  {
    name: "activate_unit (start a turn) ↔ set_activation",
    state: encWith(mech("m1"), npc("n1")),
    command: { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "m1" },
  },
  {
    name: "boost (+Speed of move budget, a Quick action) ↔ restore_budget (move + actions)",
    // m1 placed, then activated so its budget is tracked — Boost charges a Quick action AND
    // grants +Speed of move; its inverse restores the whole prior budget (raw-movement-enforcement).
    state: (() => {
      let s = unwrap(applyEncounter(encWith(mech("m1")), { type: "move_token", actorId: ENC_ACTOR, combatantId: "m1", to: hexCell(0, 0) })).state;
      return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "m1" })).state;
    })(),
    command: { type: "boost", actorId: ENC_ACTOR, combatantId: "m1" },
  },
  {
    name: "boost with recorded optIn choices ↔ restore_budget (optional-effect-prompts Phase 4 Slice 1 — the reducer ignores `choices` entirely, so the round trip is unaffected by its presence)",
    state: (() => {
      let s = unwrap(applyEncounter(encWith(mech("m1")), { type: "move_token", actorId: ENC_ACTOR, combatantId: "m1", to: hexCell(0, 0) })).state;
      return unwrap(applyEncounter(s, { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "m1" })).state;
    })(),
    command: { type: "boost", actorId: ENC_ACTOR, combatantId: "m1", choices: { "optIn:test_rider": "true" } },
  },
  {
    name: "end_turn (flip the side) ↔ set_activation",
    state: unwrap(applyEncounter(encWith(mech("m1"), npc("n1")), { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "m1" })).state,
    command: { type: "end_turn", actorId: ENC_ACTOR, combatantId: "m1" },
  },
  {
    name: "end_round (round complete, R5 open) ↔ set_activation",
    // m1 (pc) then n1 (npc) both take a turn → round complete; end_round opens R5.
    state: (() => {
      let s = encWith(mech("m1"), npc("n1"));
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "m1" })).state;
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ENC_ACTOR, combatantId: "m1" })).state;
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "n1" })).state;
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: ENC_ACTOR, combatantId: "n1" })).state;
      return s;
    })(),
    command: { type: "end_round", actorId: ENC_ACTOR },
  },
  {
    name: "set_terrain ↔ set_terrain",
    state: encWith(mech("m1")),
    command: { type: "set_terrain", actorId: ENC_ACTOR, cell: hexCell(2, 0), terrain: customTerrainCell({ moveCost: 2, cover: "hard" }) },
  },
  {
    name: "set_terrain (catalogue tile on open ground) ↔ set_terrain (open-ground clears)",
    state: encWith(mech("m1")),
    command: { type: "set_terrain", actorId: ENC_ACTOR, cell: hexCell(2, 0), terrain: { tile: "thick-brush" } },
  },
  {
    name: "set_terrain (catalogue tile over a custom cell) ↔ set_terrain (restores the custom cell)",
    state: unwrap(applyEncounter(encWith(mech("m1")), {
      type: "set_terrain",
      actorId: ENC_ACTOR,
      cell: hexCell(2, 0),
      terrain: customTerrainCell({ dangerous: true, hazard: "burn" }),
    })).state,
    command: { type: "set_terrain", actorId: ENC_ACTOR, cell: hexCell(2, 0), terrain: { tile: "boulders" } },
  },
  {
    name: "set_terrain (open-ground clears a tile) ↔ set_terrain (restores the tile)",
    state: unwrap(applyEncounter(encWith(mech("m1")), { type: "set_terrain", actorId: ENC_ACTOR, cell: hexCell(2, 0), terrain: { tile: "lava-field" } })).state,
    command: { type: "set_terrain", actorId: ENC_ACTOR, cell: hexCell(2, 0), terrain: { tile: "open-ground" } },
  },
  {
    name: "apply_terrain_map (tiles + custom cells) ↔ apply_terrain_map",
    state: unwrap(applyEncounter(encWith(mech("m1")), { type: "set_terrain", actorId: ENC_ACTOR, cell: hexCell(0, 0), terrain: { tile: "rock-outcrop" } })).state,
    command: {
      type: "apply_terrain_map",
      actorId: ENC_ACTOR,
      terrain: { "1,0": { tile: "scree" }, "2,0": customTerrainCell({ moveCost: 3, cover: "soft" }) },
      edges: {},
      mapRadius: 4,
    },
  },
  {
    name: "set_edge ↔ set_edge",
    state: encWith(mech("m1")),
    command: { type: "set_edge", actorId: ENC_ACTOR, a: hexCell(0, 0), b: hexCell(1, 0), edge: { blocksMovement: true } },
  },
  {
    name: "apply_terrain_map ↔ apply_terrain_map (whole-map replace)",
    state: unwrap(applyEncounter(encWith(mech("m1")), {
      type: "set_terrain",
      actorId: ENC_ACTOR,
      cell: hexCell(0, 0),
      terrain: customTerrainCell({ blocksMovement: true }),
    })).state,
    command: {
      type: "apply_terrain_map",
      actorId: ENC_ACTOR,
      terrain: { "1,0": customTerrainCell({ moveCost: 2 }), "2,0": customTerrainCell({ blocksSight: true }) },
      edges: { "0,0|0,1": { blocksMovement: true } },
      mapRadius: 4,
    },
  },
  {
    name: "add_annotation (create) ↔ remove_annotation",
    state: emptyEncounter("e", "n", "2d-hex"),
    command: {
      type: "add_annotation",
      actorId: ENC_ACTOR,
      annotation: { id: "anno-1", kind: "polyline", points: [{ x: 0, y: 0 }, { x: 40, y: 0 }], color: "cyan", authorSlotId: "alice" },
    },
  },
  {
    name: "remove_annotation ↔ add_annotation (re-adds the captured annotation)",
    state: unwrap(applyEncounter(emptyEncounter("e", "n", "2d-hex"), {
      type: "add_annotation",
      actorId: ENC_ACTOR,
      annotation: { id: "anno-1", kind: "freehand", points: [{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 20, y: 0 }], color: "green", authorSlotId: "alice" },
    })).state,
    command: { type: "remove_annotation", actorId: ENC_ACTOR, annotationId: "anno-1" },
  },
  {
    name: "set_annotation (recolor) ↔ set_annotation (restores the prior color) — set↔set-prior",
    state: unwrap(applyEncounter(emptyEncounter("e", "n", "2d-hex"), {
      type: "add_annotation",
      actorId: ENC_ACTOR,
      annotation: { id: "anno-1", kind: "polyline", points: [{ x: 0, y: 0 }], color: "cyan", authorSlotId: "alice" },
    })).state,
    command: {
      type: "set_annotation",
      actorId: ENC_ACTOR,
      annotation: { id: "anno-1", kind: "polyline", points: [{ x: 0, y: 0 }], color: "pink", authorSlotId: "alice" },
    },
  },
  {
    name: "apply_resolved (an hp_delta step) ↔ apply_resolved (negated step)",
    state: encWith(mech("m1")),
    command: { type: "apply_resolved", actorId: ENC_ACTOR, steps: [{ op: "hp_delta", target: "m1", delta: -3 }] },
  },
  {
    // decisions/0207: the room's reveal-on-use step. The first reveal's inverse must remove the
    // field entirely (sparse), not leave `revealedFeatureIds: []` behind.
    name: "apply_resolved (features_revealed, first reveal) ↔ apply_resolved (features_revealed back to absent)",
    state: encWith(mech("m1")),
    command: { type: "apply_resolved", actorId: ENC_ACTOR, steps: [{ op: "features_revealed", target: "m1", ids: ["npcf_a"], prev: undefined }] },
  },
  {
    // area_add/area_remove are a new ResolvedStep
    // pair (the structural mirror of spawn_object/despawn_object); the corpus entry this
    // file's header comment asks for on every new command/step type.
    name: "apply_resolved (area_add, a standing smoke cloud) ↔ apply_resolved (area_remove)",
    state: encWith(mech("m1")),
    command: {
      type: "apply_resolved",
      actorId: ENC_ACTOR,
      steps: [{
        op: "area_add",
        area: { id: "cloud-1", origin: hexCell(0, 0), shape: "disk", size: 2, grants: "soft_cover", source: "m1", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0 },
      }],
    },
  },
  {
    // `intercept` is a RECORD-ONLY step (`resolution-narration` 3.3 — the structure-loss
    // interception window's d6, or a decline). Its inverse is `null`, so `invertSteps` drops it and
    // the inverse command carries only the grounded steps beside it — here the two
    // `structure_delta`s. The law still has to hold with one in the list, which is exactly what a
    // record-only step's first corpus entry is for.
    name: "apply_resolved (a structure_delta + its intercept witness) ↔ apply_resolved (the deltas negated, the witness dropped)",
    state: encWith(mech("m1")),
    command: {
      type: "apply_resolved",
      actorId: ENC_ACTOR,
      steps: [
        { op: "structure_delta", target: "m1", delta: -1 },
        {
          op: "intercept",
          target: "m1",
          source: { name: "Custom Paint Job", id: "ms_custom_paint_job" },
          sides: 6,
          threshold: 6,
          roll: 6,
          ignored: true,
        },
        { op: "structure_delta", target: "m1", delta: 1 },
      ],
    },
  },
  {
    name: "a multi-command batch round-trips atomically",
    state: encWith(mech("m1"), mech("m2")),
    command: {
      type: "batch",
      commands: [
        { type: "set_hp", actorId: ENC_ACTOR, combatantId: "m1", hp: 5 },
        { type: "apply_status", actorId: ENC_ACTOR, combatantId: "m2", status: "Lock On" },
        { type: "activate_unit", actorId: ENC_ACTOR, combatantId: "m1" },
      ],
    },
  },
];

// ── Game corpus ──────────────────────────────────────────────────────────────────

const GM = "gm";

function gameWithSlot(): GameState {
  return unwrap(applyGame(emptyGame(), { type: "define_slot", actorId: GM, slotId: "s1", name: "Alice", role: "player" })).state;
}

/**
 * A game with a second gm slot ("s0") already defined, plus "s1" as a plain player
 * slot — so promoting "s1" to gm and then (via round-trip) demoting it back never
 * trips the reducer's last-GM-slot guard (s0 always remains).
 */
function gameRichSlotAsPlayer(): GameState {
  const s = unwrap(applyGame(emptyGame(), { type: "define_slot", actorId: GM, slotId: "s0", name: "Other GM", role: "gm" })).state;
  return unwrap(applyGame(s, { type: "define_slot", actorId: GM, slotId: "s1", name: "Alice", role: "player" })).state;
}

/**
 * A slot that carries a non-default role AND a non-default view-state (a lossy
 * inverse would show). A second gm slot ("s0") is defined first so removing "s1"
 * in the round-trip case below doesn't trip the last-GM-slot reducer guard.
 */
function gameRichSlot(): GameState {
  let s = unwrap(applyGame(emptyGame(), { type: "define_slot", actorId: GM, slotId: "s0", name: "Other GM", role: "gm" })).state;
  s = unwrap(applyGame(s, { type: "define_slot", actorId: GM, slotId: "s1", name: "Boss", role: "gm" })).state;
  s = unwrap(applyGame(s, {
    type: "set_slot_view",
    actorId: GM,
    slotId: "s1",
    viewState: { activeBanner: { text: "Fight!" } },
  })).state;
  return s;
}

/** A minimal but non-trivial captured room — enough that a lossy `delete_room`/`restore_room` inverse would show. */
function capturedRoomFixture(id: string): CapturedRoom {
  return {
    state: { ...emptyEncounter(id, "The Fight", "2d-square"), mapRadius: 12 },
    log: [{ tier: "manual", actorId: GM, kind: "set_hp", steps: [] }],
  };
}

/** A game with one GM slot and one player slot — the base every `reset_world` case starts from. */
function gameWithGm(): GameState {
  let s = unwrap(applyGame(emptyGame(), { type: "define_slot", actorId: GM, slotId: "gm", name: "GM", role: "gm" })).state;
  s = unwrap(applyGame(s, { type: "define_slot", actorId: GM, slotId: "alice", name: "Alice", role: "player" })).state;
  return s;
}

/** A minimal but non-trivial captured world — a real roster
 * pilot (via `applyRoster`) + a real captured room — enough that a lossy `reset_world`/
 * `restore_world` inverse would show. */
function capturedWorldFixture(): CapturedWorld {
  const roster = unwrap(
    applyRoster(emptyRoster(), { type: "create_pilot", actorId: GM, pilotId: "p1", callsign: "RAVEN", name: "Ada", owner: GM }),
  ).state;
  return { roster, rooms: { fight: capturedRoomFixture("fight") } };
}

const gameCases: ReadonlyArray<RoundTripCase<GameState, GameCommand>> = [
  {
    name: "define_slot ↔ remove_slot",
    state: emptyGame(),
    command: { type: "define_slot", actorId: GM, slotId: "s1", name: "Alice", role: "player" },
  },
  {
    // A second gm slot ("s0") is defined first so the round-trip's inverse (demoting
    // s1 back to "player") doesn't trip the reducer's last-GM-slot guard
    // (gm-slot-admin-ui — set_slot_role gained the same guard remove_slot already had).
    name: "set_slot_role ↔ set_slot_role",
    state: gameRichSlotAsPlayer(),
    command: { type: "set_slot_role", actorId: GM, slotId: "s1", role: "gm" },
  },
  {
    name: "remove_slot (rich slot) ↔ restore_slot (role + view preserved)",
    state: gameRichSlot(),
    command: { type: "remove_slot", actorId: GM, slotId: "s1" },
  },
  {
    name: "set_room_password (null → hash) ↔ set_room_password",
    state: emptyGame(),
    command: { type: "set_room_password", actorId: GM, passwordHash: "$argon2id$abc" },
  },
  {
    name: "set_room_password (hash → null) ↔ set_room_password",
    state: unwrap(applyGame(emptyGame(), { type: "set_room_password", actorId: GM, passwordHash: "$argon2id$abc" })).state,
    command: { type: "set_room_password", actorId: GM, passwordHash: null },
  },
  {
    name: "set_slot_view ↔ set_slot_view",
    state: gameWithSlot(),
    command: {
      type: "set_slot_view",
      actorId: GM,
      slotId: "s1",
      viewState: { activeBanner: { text: "hi", image: "u.png" } },
    },
  },
  {
    name: "a multi-command batch round-trips atomically",
    state: emptyGame(),
    command: {
      type: "batch",
      commands: [
        { type: "define_slot", actorId: GM, slotId: "s1", name: "A", role: "player" },
        { type: "define_slot", actorId: GM, slotId: "s2", name: "B", role: "player" },
        { type: "set_room_password", actorId: GM, passwordHash: "h" },
      ],
    },
  },
  {
    name: "delete_room ↔ restore_room (not active — captured room preserved verbatim)",
    state: emptyGame(),
    command: { type: "delete_room", actorId: GM, encounterId: "fight", captured: capturedRoomFixture("fight") },
  },
  {
    name: "delete_room ↔ restore_room (WAS active — table scene round-trips too)",
    state: unwrap(applyGame(emptyGame(), { type: "set_table_scene", actorId: GM, scene: { kind: "encounter", encounterId: "fight" } })).state,
    command: { type: "delete_room", actorId: GM, encounterId: "fight", captured: capturedRoomFixture("fight") },
  },
  {
    name: "restore_room (the delete_room inverse) round-trips on its own",
    state: emptyGame(),
    command: {
      type: "restore_room",
      actorId: GM,
      encounterId: "fight",
      captured: capturedRoomFixture("fight"),
      reactivate: false,
    },
  },
  {
    name: "reset_world ↔ restore_world (no active encounter — non-GM slot cleared, GM preserved)",
    state: gameWithGm(),
    command: { type: "reset_world", actorId: GM, captured: capturedWorldFixture() },
  },
  {
    name: "reset_world ↔ restore_world (WAS active — table scene round-trips too)",
    state: unwrap(applyGame(gameWithGm(), { type: "set_table_scene", actorId: GM, scene: { kind: "encounter", encounterId: "fight" } })).state,
    command: { type: "reset_world", actorId: GM, captured: capturedWorldFixture() },
  },
];

// ── Presence corpus ──────────────────────────────────────────────────────────────

function presenceWith(...participants: Array<{ id: string; name: string }>): PresenceState {
  return { participants };
}

const presenceCases: ReadonlyArray<RoundTripCase<PresenceState, PresenceCommand>> = [
  {
    name: "set_name ↔ set_name",
    state: presenceWith({ id: "p1", name: "Alice" }),
    command: { type: "set_name", actorId: "p1", name: "Bob" },
  },
  {
    name: "set_name to the empty string (clamped to prior) round-trips",
    state: presenceWith({ id: "p1", name: "Alice" }),
    command: { type: "set_name", actorId: "p1", name: "" },
  },
  {
    name: "set_name over the 40-char clamp round-trips",
    state: presenceWith({ id: "p1", name: "Alice" }),
    command: { type: "set_name", actorId: "p1", name: "x".repeat(80) },
  },
  {
    name: "set_name on one of several participants leaves the others untouched",
    state: presenceWith({ id: "p1", name: "Alice" }, { id: "p2", name: "Bob" }, { id: "p3", name: "Cara" }),
    command: { type: "set_name", actorId: "p2", name: "Roberto" },
  },
  {
    name: "a multi-command batch round-trips atomically",
    state: presenceWith({ id: "p1", name: "Alice" }, { id: "p2", name: "Bob" }),
    command: {
      type: "batch",
      commands: [
        { type: "set_name", actorId: "p1", name: "Ada" },
        { type: "set_name", actorId: "p2", name: "Boris" },
      ],
    },
  },
];

// ── Drive every domain through the one generic property ───────────────────────────

runInverseRoundTrip({ domain: "roster", apply: applyRoster, ctx: rosterCtx, cases: rosterCases });
runInverseRoundTrip({ domain: "encounter", apply: applyEncounter, cases: encounterCases });
runInverseRoundTrip({ domain: "game", apply: applyGame, cases: gameCases });
runInverseRoundTrip({ domain: "presence", apply: applyPresence, cases: presenceCases });
