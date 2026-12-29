/**
 * The `grant_ruling` PRE-apply gates, driven through the real `refereeCommand` entry point.
 *
 * **Why the gate rings here and not in the reducer.** Two binding reasons: the reducer lives in
 * `@lancer-vtt/domain` and cannot import either reserved-name list from `@lancer-vtt/rules`
 * (the dependency runs rules → domain); and `refereeCommand` is the one function BOTH
 * `backend/src/encounterRoom.ts`'s `handle` and `packages/ai/src/directRefereeHandle.ts` call,
 * so a gate placed here walls the AI funnel for free where a room-side gate would leave it open.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type RulingSpec } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY, type LoadedOverlay } from "../effects";
import { refereeCommand, type RefereeCommandCtx } from "./refereeCommand";

const GM = "gm-1";
const OVERLAY: LoadedOverlay = SEED_OVERLAY;
const CTX: RefereeCommandCtx = { actorId: GM, dice: scriptedDiceSource([]), overlay: OVERLAY };
const RULING: RulingSpec = { reason: "great idea with the smoke", accuracy: 1 };

function mech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

function arena(): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: mech("u1") })).state;
  return s;
}

/** Drive a `grant_ruling` through the real referee and return its plan. */
function grant(status: string, ruling: RulingSpec = RULING) {
  return refereeCommand(arena(), { type: "grant_ruling", actorId: GM, combatantId: "u1", status, ruling }, CTX);
}

describe("the reserved-status-name gate", () => {
  test("a free name is accepted and the ruling lands", () => {
    const plan = grant("GM Ruling: Called Shot");
    expect(plan.rejection).toBeUndefined();
    expect(plan.entries).toHaveLength(1);
  });

  test("an INTRINSIC status name is rejected, exactly", () => {
    const plan = grant("Impaired");
    expect(plan.rejection?.message).toContain("reserved status name");
    expect(plan.entries).toEqual([]);
  });

  test("a HARDCODED engine status name is rejected, exactly", () => {
    // `Destroyed` is applied and read directly by `applyResolved.ts`, on a path no authored
    // entry can reach — a ruling wearing that name would be clobbered or would change a rule.
    const plan = grant("Destroyed");
    expect(plan.rejection?.message).toContain("reserved status name");
  });

  test("an AUTHORED overlay status name is rejected", () => {
    // Shadowing an authored status silently replaces its mechanics for that one instance —
    // the gather site prefers a `ruling` over the overlay lookup.
    const plan = grant("Lock On");
    expect(plan.rejection?.message).toContain("reserved status name");
  });

  test("a NORMALIZED variant is rejected too — case and whitespace", () => {
    // This is the case a single-mode check misses, and it is not hypothetical: the overlay
    // lookup normalizes case/whitespace while `hasStatus` and every `s.name === "Destroyed"`
    // site compares exactly, so `"destroyed "` would be intrinsic to one matcher and free to
    // the other, behaving differently depending on which one read it.
    for (const variant of ["impaired", "IMPAIRED", "  Impaired  ", "destroyed ", "lock on"]) {
      const plan = grant(variant);
      expect(plan.rejection?.message).toContain("reserved status name");
    }
  });

  test("an empty or whitespace-only name is rejected", () => {
    expect(grant("").rejection?.message).toContain("needs a status name");
    expect(grant("   ").rejection?.message).toContain("needs a status name");
  });

  test("a name that merely CONTAINS a reserved word is fine — the match is whole-name", () => {
    // "Impaired Judgement" is not "Impaired"; over-rejecting would make the palette unusable.
    expect(grant("Impaired Judgement").rejection).toBeUndefined();
  });
});

describe("the reachability gate", () => {
  test("extraDamage is ACCEPTED since 2.1 — the hit/crit gather it waited on takes status handlers now", () => {
    expect(grant("GM Ruling: Heavy Hit", { reason: "big swing", extraDamage: { dice: { count: 1, sides: 6 } } }).rejection).toBeUndefined();
  });

  test("an EMPTY extraDamage is still refused — it would fire and add zero", () => {
    const plan = grant("GM Ruling: Nothing", { reason: "oops", extraDamage: {} });
    expect(plan.rejection?.message).toContain("grants nothing");
    expect(plan.entries).toEqual([]);
  });

  test("verb + consumeOnAttack is ACCEPTED since 2.4 — the seam it waited on exists now", () => {
    expect(grant("GM Ruling: Ram Bonus", { reason: "downhill", accuracy: 1, verb: "ram", consumeOnAttack: true }).rejection).toBeUndefined();
  });

  test("verb WITHOUT a trigger facet is accepted — attackScope handles the modifier correctly", () => {
    expect(grant("GM Ruling: Ram Bonus", { reason: "downhill", accuracy: 1, verb: "ram" }).rejection).toBeUndefined();
  });

  test("a plain consumeOnAttack ruling is accepted", () => {
    expect(grant("GM Ruling: One Shot", { reason: "one good shot", accuracy: 1, consumeOnAttack: true }).rejection).toBeUndefined();
  });
});

describe("the grant_action_allowance acting-unit gate (2.2)", () => {
  /** An arena with `u1` mid-activation, or idle when `acting` is false. */
  function arenaActing(acting: boolean, actor = "u1"): EncounterState {
    let s = emptyEncounter("enc", "Arena");
    for (const id of ["u1", "u2"]) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: mech(id) })).state;
    }
    if (!acting) return s;
    return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: actor })).state;
  }

  function grantAction(state: EncounterState, combatantId: string) {
    return refereeCommand(state, { type: "grant_action_allowance", actorId: GM, combatantId }, CTX);
  }

  test("granted to the ACTING unit, it lands", () => {
    const plan = grantAction(arenaActing(true, "u1"), "u1");
    expect(plan.rejection).toBeUndefined();
    expect(plan.entries).toHaveLength(1);
  });

  test("nobody acting → refused, not a successful no-op", () => {
    // The reducer would return the activation unchanged and report success — the exact
    // silent-no-op shape this gate exists to refuse.
    const plan = grantAction(arenaActing(false), "u1");
    expect(plan.rejection?.message).toContain("nobody is taking a turn");
    expect(plan.entries).toEqual([]);
  });

  test("aimed at a NON-acting unit → refused, naming who would actually have got it", () => {
    // The sharper of the two: the reducer ignores `combatantId` and writes the ACTING unit's
    // budget, so an ungated grant helps the wrong unit and the GM has no reason to look.
    const plan = grantAction(arenaActing(true, "u1"), "u2");
    expect(plan.rejection?.message).toContain("not the acting unit");
    expect(plan.rejection?.message).toContain("u1");
    expect(plan.entries).toEqual([]);
  });

  test("the grant actually reaches the budget — the gate is not the whole behaviour", () => {
    // Guards against a gate that passes while the command does nothing: assert the acting
    // unit's action budget really went up by one.
    const before = arenaActing(true, "u1");
    const budgetBefore = before.activation.turn.phase === "acting" ? before.activation.turn.budget.actions : -1;
    const plan = grantAction(before, "u1");
    const after = unwrap(applyEncounter(before, plan.entries[0]!.command)).state;
    const budgetAfter = after.activation.turn.phase === "acting" ? after.activation.turn.budget.actions : -1;
    expect(budgetAfter).toBe(budgetBefore + 1);
  });
});
