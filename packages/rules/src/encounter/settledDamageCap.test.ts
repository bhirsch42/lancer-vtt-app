/**
 * **BC-012: the attack path's settled-damage pass checks and spends clause caps** (`event-engine-costs`
 * 1.5). `gatherSettledDamageOutcome` runs `on: "damage"`, `dealt: true` clauses outside the trigger
 * bus, and before this fix it neither checked nor spent a clause's `consumeResourceOnApply`, while
 * the non-attack fire (`resolveDamageTrigger`) honoured it. Now it gates on the same affordable check
 * and hands the use to the attack, which raises it with its own caps.
 *
 * The clause is test-only; Aggression still caps with its marker status until 6.2 migrates it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyResolved, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";
import { diceInputSource, resolve, type Resolved } from "./resolve";

const ENTRY: OverlayEntry = {
  id: "t_test_first_wound:1",
  effects: [{ kind: "triggered", on: "damage", match: { family: "damage", dealt: true }, consumeResourceOnApply: { key: "test_first_wound", max: 1 }, effect: [{ op: "add_resource", key: "test_fired", delta: 1 }] }],
};
const OVERLAY = { ...SEED_OVERLAY, [ENTRY.id]: ENTRY };
const fires = (steps: readonly ResolvedStep[]) => steps.filter((s) => s.op === "resource_delta" && s.key === "test_fired").length;

function mech(id: string, over: Partial<Combatant["base"]>, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc", maxHp: 30, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [{ id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 }],
      ...over,
    },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos,
  };
}

function acting(): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [mech("H", {}, squareCell(0, 0)), mech("B", { pilotEffectIds: [ENTRY.id] }, squareCell(3, 0))]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "H" })).state;
}

function hit(state: EncounterState): Resolved {
  const r = resolve({ state, intent: { type: "request_attack", attacker: "H", target: { kind: "unit", id: "B" }, weapon: "w_rifle", accuracy: 0 }, input: diceInputSource(scriptedDiceSource([10, 4])), effects: { interactive: false, overlay: OVERLAY } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

describe("a capped settled-damage clause fires once per round off attack hits (BC-012)", () => {
  test("the first hit fires it and spends the cap", () => {
    const r = hit(acting());
    expect(fires(r.steps)).toBe(1);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "B", key: "consume_cap:test_first_wound", delta: 1 }]);
  });

  test("a second hit in the same round, on the state the first left, does not fire it", () => {
    const first = hit(acting());
    const after = applyResolved(acting(), [...first.steps, ...(first.resourceCapConsumeSteps ?? [])]);
    expect(fires(hit(after).steps)).toBe(0);
  });
});
