/**
 * **BC-011: a capped modifier spends its cap outside attacks too** (`event-engine-costs` 1.3).
 * Before, only the attack path turned a fold's `consumedResourceCaps` into spends; a save or check
 * folded a capped boon, refused it once spent, and never spent it, so a "1/round" save boon rode
 * every save. Each roll site now spends what its fold counted, after a rolled save (an auto-fail or
 * a concession uses no modifier, as with Bolster), and a later roll in the same resolution folds
 * without it. (The post-roll to-hit maximize fold this file also pinned is gone: maximize is a
 * damage-roll replacement since `event-engine-to-hit` 2.3, and a replacement clause carries no cap.)
 *
 * The boon is test-only: no shipped capped modifier reaches a non-attack fold (every one matches
 * `family: "attack"`).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyResolved, emptyEncounter, type Combatant, type EncounterState, type ResolvedStep, type SaveStep } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { interpretEffect, SEED_OVERLAY, type EffectAtom, type OverlayEntry } from "./effects";
import { resolveSaveEnds } from "./saves";
import { resolveContest } from "./contest";
import { rollSelfCheck, selfCheckContext } from "./selfCheck";

const CAP = { key: "test_steady", max: 1 };
const STEADY: OverlayEntry = { id: "t_test_steady:1", effects: [{ kind: "modifier", mod: { saveCheckBonus: 1, consumeResourceOnApply: CAP } }] };
const OVERLAY = { ...SEED_OVERLAY, [STEADY.id]: STEADY };
const SPEND: ResolvedStep = { op: "resource_delta", target: "B", key: "consume_cap:test_steady", delta: 1 };

function mech(id: string, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, maxStructure: 4, maxStress: 4, pilotEffectIds: [STEADY.id] },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    ...over,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const saves = (steps: readonly ResolvedStep[]) => steps.filter((s): s is SaveStep => s.op === "save");

describe("a capped save boon is spent once per round outside attacks (BC-011)", () => {
  const FORCE: EffectAtom = { op: "force_save", stat: "hull", dc: 11, actor: "target", on_fail: [] };
  const forced = (state: EncounterState, dice: number[]) => interpretEffect([FORCE], { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource(dice), overlay: OVERLAY });

  test("two forced saves in one round: the first gets the boon and spends the cap, the second rolls without it", () => {
    let state = arena(mech("A"), mech("B"));
    const first = forced(state, [8, 4]);
    expect(saves(first.steps)[0]!.accuracy).toBe(4);
    expect(first.steps).toContainEqual(SPEND);
    state = applyResolved(state, first.steps);
    const second = forced(state, [8]);
    expect(saves(second.steps)[0]!.accuracy).toBe(0);
    expect(second.steps).not.toContainEqual(SPEND);
  });

  test("a self-check spends the cap, and a second roll in the same resolution folds without it", () => {
    const state = arena(mech("B"));
    const ctx = selfCheckContext(state, OVERLAY);
    const roll = (dice: number[]) => rollSelfCheck({ ctx, dice: scriptedDiceSource(dice), combatant: state.combatants.B!, against: "hull", bonus: 0, dc: 10, roll: "check" });
    const first = roll([12, 3]);
    expect(first.save.accuracy).toBe(3);
    expect(first.steps).toEqual([first.save, SPEND]);
    const second = roll([12]);
    expect(second.save.accuracy).toBe(0);
    expect(second.steps).toEqual([second.save]);
  });

  test("turn-start re-saves: the boon rides the first and is spent once", () => {
    const b = mech("B", {
      statuses: [
        { name: "Test Snare", expiry: { kind: "save_ends" } },
        { name: "Test Net", expiry: { kind: "save_ends" } },
      ],
    });
    const r = resolveSaveEnds({ state: arena(b), combatantId: "B", dice: scriptedDiceSource([5, 2, 5]), overlay: OVERLAY })!;
    expect(saves(r.steps).map((s) => s.accuracy)).toEqual([2, 0]);
    expect(r.steps.filter((s) => s.op === "resource_delta")).toEqual([SPEND]);
  });

  test("an opposed check spends the cap with its roll", () => {
    const state = arena(mech("A", { base: { ...mech("A").base, pilotEffectIds: [] } }), mech("B"));
    const r = resolveContest({ state, challenger: "A", defender: "B", challengerBonus: 0, defenderBonus: 0, challengerAxis: "systems", defenderAxis: "agility", dice: scriptedDiceSource([10, 10, 6]), overlay: OVERLAY });
    expect(r.steps).toContainEqual(SPEND);
  });
});
