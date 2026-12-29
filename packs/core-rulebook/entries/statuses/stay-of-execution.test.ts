/**
 * Entry test — "Stay of Execution" (status marker, migrated from seedEntries.ts's
 * STAY_OF_EXECUTION const — `sidecar-runtime-loading` Phase 2). HORUS Lich LL3
 * (`ms_stay_of_execution`, Long Rim), RAW: "Your target gains Immunity to all damage
 * and effects from external sources until the end of their next turn, at which point
 * they become STUNNED until the end of their following turn. Nothing can prevent or
 * clear this condition." Modeled as an Immunity facet PLUS an `on_status_lost` clause
 * that lands Stunned once this marker itself expires.
 *
 * FAITHFULNESS FIX (`ll0-dsl-primitives-7`, LL0-content survey half): the immunity facet
 * moved off the prior finite 10-scope hand list ({kind:"damage"} + 9 named statuses),
 * which could only ever approximate RAW's unenumerable "all effects."
 *
 * RE-SETTLED (`ll0-dsl-primitives-7` follow-up session, `decisions/0126`): the prior
 * session's first-cut fix landed `{kind:"all"}` (Stasis's own blanket) and DISCLOSED that
 * this also grants movement/targeting immunity RAW never states here — an over-grant, not
 * a faithful close. This session settles the question against the core rulebook PDF (see
 * `decisions/0126` for the citations) and lands the narrower `{kind:"damage_and_effects"}`
 * arm instead: blocks every damage type/named status/tech action (closing the real
 * enumerability gap, same as `all`) but does NOT gate `interpretForcedMove`/`refereeIntent`
 * — a Stay-of-Execution'd target stays force-movable and targetable, unlike a Stasis'd one.
 * The differential tests below prove that split directly against Stasis's own shipped
 * entry, not just against this entry's own read-sites in isolation.
 *
 * KNOWN GAP (not closed in this migration — see the tracker's follow-up note): there is
 * no `ms_stay_of_execution`-id-keyed action entry that plants this status; it's applied
 * manually (GM `apply_status`) in this entry test, exactly as the CLI/production path does
 * today (`decisions/0060`'s P1 fallback).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import {
  hasBlanketImmunity,
  immuneToDamage,
  immuneToTechAction,
  interpretEffect,
  refereeCommand,
  refereeIntent,
  scriptedDiceSource,
  statusBlockedByImmunity,
  SEED_OVERLAY,
  type GenericResolutionIntent,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

function mech(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe('entry test: "Stay of Execution" — Immunity to all damage/effects/named statuses, then Stunned on expiry (movement/targeting stay free — differs from Stasis)', () => {
  const shipped = loadEntry("Stay of Execution");
  // Loaded for the differential proofs below — Stasis's own shipped entry, same mechanism
  // (`decisions/0126`'s worked contrast: `{kind:"all"}` vs `{kind:"damage_and_effects"}`).
  const stasisShipped = loadEntry("Stasis");

  test("the shipped entry schema-validates and is the damage_and_effects-immunity + on_status_lost pair", () => {
    expect(shipped).toEqual({
      id: "Stay of Execution",
      effects: [
        {
          kind: "modifier",
          mod: {
            immunity: [{ kind: "damage_and_effects" }],
          },
        },
        {
          kind: "triggered",
          on: "status",
          match: { family: "status", change: "lost", reason: "expired" },
          effect: [{ op: "add_status", status: "Stunned", until: { kind: "turn", edge: "end", who: "target" }, target: "self" }],
        },
      ],
    });
  });

  test("blocks EVERY damage type (the {kind:\"damage_and_effects\"} blanket, not a per-type scope)", () => {
    const s = arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    const overlay = { ...SEED_OVERLAY, "Stay of Execution": shipped };
    for (const dtype of ["kinetic", "energy", "explosive", "burn", "heat"] as const) {
      expect(immuneToDamage({ state: s, targetId: "def", dtype, overlay })).toBe(true);
    }
  });

  test("blocks EVERY named status — including one absent from the old hand list (Bolster, a homebrew name) — the faithfulness fix's whole point", () => {
    const s = arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    const overlay = { ...SEED_OVERLAY, "Stay of Execution": shipped };
    for (const name of ["Impaired", "Stunned", "Lock On", "Bolster", "Some Homebrew Status"]) {
      expect(statusBlockedByImmunity({ state: s, targetId: "def", name, overlay })).toBe(true);
    }
  });

  test("blocks every tech action id (the same content-axis blanket Stasis's own read-site sweep proves)", () => {
    const s = arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    const overlay = { ...SEED_OVERLAY, "Stay of Execution": shipped };
    for (const action of ["act_invade", "act_scan", "act_lock_on", "act_bolster"]) {
      expect(immuneToTechAction({ state: s, targetId: "def", actionId: action, overlay })).toBe(true);
    }
  });

  test("hasBlanketImmunity is FALSE off the shipped entry — `damage_and_effects` is deliberately not `all` (`decisions/0126`)", () => {
    const s = arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    const overlay = { ...SEED_OVERLAY, "Stay of Execution": shipped };
    expect(hasBlanketImmunity({ state: s, targetId: "def", overlay })).toBe(false);
  });

  test("'can't be moved' does NOT apply — a forced_move against the marked target still lands (RAW never states Stasis's movement addendum)", () => {
    const s = arena(mech("atk"), mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    const overlay = { ...SEED_OVERLAY, "Stay of Execution": shipped };
    const move = interpretEffect(
      [{ op: "forced_move", dist: 3, target: "target" }],
      { state: s, actors: { self: "atk", target: "def", attacker: "atk" }, dice: scriptedDiceSource([]), overlay },
    );
    expect(move.steps.length).toBe(1);
    expect((move.steps[0] as { op: string }).op).toBe("forced_move");
  });

  test("'can't be targeted' does NOT apply — a direct attack on the marked target is NOT rejected (targeting and content-immunity are independent RAW axes)", () => {
    const s = arena(mech("atk"), mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    const overlay = { ...SEED_OVERLAY, "Stay of Execution": shipped };
    const attack: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 };
    const plan = refereeIntent(s, attack as GenericResolutionIntent, {
      actorId: "atk",
      dice: scriptedDiceSource([15, 4, 4]),
      overlay,
      checkpointConsumers: [],
    });
    expect(plan.rejection).toBeUndefined();
    expect(plan.entries.length).toBeGreaterThan(0);
  });

  test("DIFFERENTIAL: the shipped Stasis entry (`{kind:\"all\"}`) rejects the SAME attack shape the shipped Stay of Execution entry (`{kind:\"damage_and_effects\"}`) does not", () => {
    const overlay = { ...SEED_OVERLAY, "Stay of Execution": shipped, Stasis: stasisShipped };
    const attack: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 };

    const soeState = arena(mech("atk"), mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    const soePlan = refereeIntent(soeState, attack as GenericResolutionIntent, { actorId: "atk", dice: scriptedDiceSource([15, 4, 4]), overlay, checkpointConsumers: [] });
    expect(soePlan.rejection).toBeUndefined();

    const stasisState = arena(mech("atk"), mech("def", [{ name: "Stasis", expiry: { kind: "turn", edge: "end", who: "target" } }]));
    const stasisPlan = refereeIntent(stasisState, attack as GenericResolutionIntent, { actorId: "atk", dice: scriptedDiceSource([15, 4, 4]), overlay, checkpointConsumers: [] });
    expect(stasisPlan.rejection).toBeDefined();
    expect(stasisPlan.rejection!.message).toContain("can't be targeted");
  });

  test("control: an unmarked combatant is neither damage-immune nor status-blocked nor blanket-immune", () => {
    const s = arena(mech("def"));
    const overlay = { ...SEED_OVERLAY, "Stay of Execution": shipped };
    expect(immuneToDamage({ state: s, targetId: "def", dtype: "kinetic", overlay })).toBe(false);
    expect(statusBlockedByImmunity({ state: s, targetId: "def", name: "Impaired", overlay })).toBe(false);
    expect(hasBlanketImmunity({ state: s, targetId: "def", overlay })).toBe(false);
  });

  test("REFEREE: a lost status's handler fires on the combatant that CARRIED it, not on whoever's turn ended — a source-keyed expiry at the source's turn end Stuns the carrier", () => {
    const overlay = { ...SEED_OVERLAY, "Stay of Execution": shipped };
    const foe: Combatant = { ...mech("foe"), kind: "npc", base: { ...mech("foe").base, allegiance: "npc" } };
    let s = arena(mech("def", [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "source" }, source: "foe" }]), mech("pc2"), foe);
    const drive = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]) => {
      const plan = refereeCommand(state, command, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
      if (plan.rejection) throw new Error(plan.rejection.message);
      return plan.finalState;
    };
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc2" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc2" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "foe" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "foe" });
    expect(s.combatants.def!.statuses.map((x) => x.name)).toEqual(["Stunned"]);
    expect(s.combatants.foe!.statuses.map((x) => x.name)).toEqual([]);
  });
});
