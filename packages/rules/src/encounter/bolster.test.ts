/**
 * Bolster — the BOLSTER quick tech action + the save/check modifier dimension, end-to-end
 * through the DATA path:
 *
 *   1. **The action** (`act_bolster`) — `resolveActivate` lands the **Bolster** buff on the
 *      bound target (RAW Core p. 69: "choose a character within SENSORS … +2◆ on the next
 *      skill check or save … until the end of their next turn"). The status lasts
 *      `target_next_turn_end`.
 *   2. **The modifier dimension** — a combatant carrying **Bolster** folds a `saveCheckBonus`
 *      of +2 and a `consumeOnSaveCheck` of `["Bolster"]` (the carrier-self save/check facets,
 *      accumulated side-agnostically).
 *   3. **The save** — a bolstered carrier's `save_ends` turn-start re-save (`resolveSaveEnds`)
 *      rolls with the +2 Accuracy and **consumes** Bolster on use (a `status_remove` step),
 *      regardless of pass/fail. The non-bolstered baseline rolls at +0 with no consume.
 *
 * The Sensors-range gate (the room rejects an out-of-Sensors `act_bolster`, mirroring INVADE)
 * is exercised by the CLI proof (`cli/proofs/bolster.test.ts`) + the room integration tests, not
 * here — this file is the pure-resolver layer.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  hasStatus,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolveActivate, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { resolveSaveEnds } from "./saves";
import { foldModifiers, attackPredicateContext } from "./effects/modifiers";
import { seedModifiers } from "./effects/seed";

const EFFECTS: EffectsConfig = {}; // opt in with the loaded seed overlay

function mech(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 11,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      sensors: 10,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses,
  };
}

function arena(a: Combatant, b: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [a, b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const BOLSTER = (over: Partial<RequestActivate> = {}): RequestActivate => ({
  type: "request_activate",
  actor: "A",
  action: "act_bolster",
  target: "B",
  ...over,
});

function resolved(r: ReturnType<typeof resolveActivate>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const BOLSTERED: Combatant["statuses"] = [{ name: "Bolster", expiry: { kind: "turn", edge: "end", who: "target" } }];

describe("act_bolster — the BOLSTER quick tech action", () => {
  test("lands the Bolster buff on the bound target, lasting target_next_turn_end", () => {
    const state = arena(mech("A"), mech("B"));
    const r = resolved(
      resolveActivate({ state, intent: BOLSTER(), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }),
    );
    const add = r.steps.find((s) => s.op === "status_add");
    expect(add).toMatchObject({ op: "status_add", target: "B", status: "Bolster", expiry: { kind: "turn", edge: "end", who: "target" } });
    const applied = unwrap(applyEncounter(state, r.command));
    expect(hasStatus(applied.state.combatants.B!.statuses, "Bolster")).toBe(true);
    // The bolsterer (A) is unaffected — the buff is on the ally only.
    expect(hasStatus(applied.state.combatants.A!.statuses, "Bolster")).toBe(false);
  });

  test("shutdown-bootup-selfdestruct decision 5: stamps `cause: \"tech\"` on the landed Bolster (a tech-activate)", () => {
    const state = arena(mech("A"), mech("B"));
    const r = resolved(
      resolveActivate({ state, intent: BOLSTER(), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }),
    );
    const add = r.steps.find((s) => s.op === "status_add");
    expect(add).toMatchObject({ cause: "tech" });
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.statuses.find((s) => s.name === "Bolster")?.cause).toBe("tech");
  });
});

describe("the Bolster save/check modifier dimension", () => {
  test("a carrier of Bolster folds saveCheckBonus +2 and consumeOnSaveCheck", () => {
    const state = arena(mech("A"), mech("B", BOLSTERED));
    const sum = foldModifiers(
      seedModifiers(state, "B"),
      "attacker",
      attackPredicateContext({ state, attacker: "B", target: "B" }),
    );
    expect(sum.saveCheckBonus).toBe(2);
    expect(sum.consumeOnSaveCheck).toEqual(["Bolster"]);
  });

  test("a combatant without Bolster folds no save/check boon", () => {
    const state = arena(mech("A"), mech("B"));
    const sum = foldModifiers(
      seedModifiers(state, "B"),
      "attacker",
      attackPredicateContext({ state, attacker: "B", target: "B" }),
    );
    expect(sum.saveCheckBonus).toBe(0);
    expect(sum.consumeOnSaveCheck).toEqual([]);
  });
});

describe("a bolstered save_ends re-save spends the +2◆ boon", () => {
  // The carrier carries BOTH a save_ends status (the save to roll) AND Bolster (the boon).
  const carrier = (saveEndsName = "Stunned"): Combatant =>
    mech("B", [{ name: saveEndsName, expiry: { kind: "save_ends" } }, ...BOLSTERED]);

  test("the re-save rolls with +2 Accuracy (extra d6 kept) and records it on the save step", () => {
    const state = arena(mech("A"), carrier());
    // Draw order for the bolstered first re-save: d20, then 2 accuracy d6 (keep highest).
    // d20=8, acc d6 = max(3, 6) = 6 → accuracy 6, total = 8 + save 0 + 6 = 14 ≥ DC 10 → pass.
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([8, 3, 6]) })!;
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save.op === "save" && save.accuracy).toBe(6);
    expect(save.op === "save" && save.d20).toBe(8);
    expect(save.op === "save" && save.total).toBe(14);
  });

  test("Bolster is consumed on the re-save (a status_remove), regardless of pass/fail", () => {
    const state = arena(mech("A"), carrier());
    // A FAILING save: d20=1, acc d6 [2, 2] → accuracy 2, total = 1 + 0 + 2 = 3 < DC 10 → fail.
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([1, 2, 2]) })!;
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save.op === "save" && save.result).toBe("fail");
    // Even on the fail the boon is spent: a status_remove for Bolster is emitted.
    const consume = r.steps.find((s) => s.op === "status_remove" && s.status === "Bolster");
    expect(consume).toMatchObject({ op: "status_remove", target: "B", status: "Bolster" });
    const applied = applyResolved(state, r.steps);
    expect(hasStatus(applied.combatants.B!.statuses, "Bolster")).toBe(false);
    // The failed save_ends status persists (not removed).
    expect(hasStatus(applied.combatants.B!.statuses, "Stunned")).toBe(true);
  });

  test("a non-bolstered carrier's re-save rolls at +0 and removes no Bolster", () => {
    const state = arena(mech("A"), mech("B", [{ name: "Stunned", expiry: { kind: "save_ends" } }]));
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([12]) })!;
    const save = r.steps.find((s) => s.op === "save")!;
    expect(save.op === "save" && save.accuracy).toBe(0);
    expect(r.steps.find((s) => s.op === "status_remove" && s.status === "Bolster")).toBeUndefined();
  });

  test("the boon rides only the FIRST re-save — a second save_ends save rolls at +0", () => {
    const state = arena(
      mech("A"),
      mech("B", [
        { name: "Stunned", expiry: { kind: "save_ends" } },
        { name: "Slowed", expiry: { kind: "save_ends" } },
        ...BOLSTERED,
      ]),
    );
    // First save (bolstered): d20=5, acc d6 [4, 4] → accuracy 4. Second save: just d20=9, +0.
    const r = resolveSaveEnds({ state, combatantId: "B", dice: scriptedDiceSource([5, 4, 4, 9]) })!;
    const saves = r.steps.filter((s) => s.op === "save");
    expect(saves.length).toBe(2);
    expect(saves[0]!.op === "save" && saves[0]!.accuracy).toBe(4);
    expect(saves[1]!.op === "save" && saves[1]!.accuracy).toBe(0);
    // Bolster consumed exactly once.
    expect(r.steps.filter((s) => s.op === "status_remove" && s.status === "Bolster").length).toBe(1);
  });
});
