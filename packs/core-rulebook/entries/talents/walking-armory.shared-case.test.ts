/**
 * Golden — Walking Armory's one Ammo Case (`walking-armory-rank2-shared-pool`). RAW: rank 2
 * (Expanded Portfolio) adds three ammunition types to the SAME Ammo Case, and the Case applies
 * "one of the following effects" "1/turn". A rank-2 pilot carries `t_walking_armory:1` and
 * `t_walking_armory:2`, and gets one opt-in and one ammo prompt offering all six rounds. A
 * rank-1 pilot is offered only THUMPER, SHOCK and MAG. The Case is "1/turn", any turn: a use on
 * the pilot's own turn leaves an Overwatch on the next unit's turn its own use.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type DamageStep, type EncounterState, type ForcedMoveStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, refereeCommand, resolve, scriptedDiceSource, SEED_OVERLAY, type EffectsConfig } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, ammoCase } from "../_helpers/test-helpers";

const RIFLE: WeaponProfile = {
  id: "mw_test_rifle",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  mount: "Main",
  ap: false,
  overkill: false,
  reliable: 0,
};

const OVERLAY = { ...SEED_OVERLAY, "t_walking_armory:1": loadEntry("t_walking_armory:1"), "t_walking_armory:2": loadEntry("t_walking_armory:2") };
const EFFECTS: EffectsConfig = { overlay: OVERLAY };

function attack(pilotEffectIds: string[], choices: Record<string, string>, dice: number[]) {
  const state = arena(combatant("A", { weapons: [RIFLE], pilotEffectIds, ...ammoCase(pilotEffectIds.includes("t_walking_armory:2") ? "ms_walking_armory_2" : "ms_walking_armory_1") }), combatant("B", { allegiance: "npc", save: 0 }));
  return resolvedOrThrow(
    resolve({
      state,
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RIFLE.id, accuracy: 0, choices } as RequestAttack,
      input: diceInputSource(scriptedDiceSource(dice)),
      actorId: "atk",
      effects: EFFECTS,
    }),
  );
}

const pushes = (steps: readonly { op: string }[]) => steps.filter((s): s is ForcedMoveStep => s.op === "forced_move").map((s) => s.distance);
const dtype = (steps: readonly { op: string }[]) => (steps.find((s) => s.op === "damage") as DamageStep).dtype;

describe("Walking Armory: one Ammo Case, one ammo effect per attack", () => {
  const RANK2 = ["t_walking_armory:1", "t_walking_armory:2"];

  test("a rank-2 pilot picks JAGER from the one ammo prompt: explosive, knockback 2, a Hull save", () => {
    const r = attack(RANK2, { "walking_armory:ammo": "jager", "optIn:walking_armory_expend": "true" }, [15, 3, 1]);
    expect(dtype(r.steps)).toBe("explosive");
    expect(pushes(r.steps)).toEqual([2]);
    expect(r.steps.some((s) => s.op === "save")).toBe(true);
  });

  test("a rank-2 pilot answering every ammo key still gets one ammo effect", () => {
    const r = attack(
      RANK2,
      {
        "walking_armory:ammo": "thumper",
        "walking_armory:ammo2": "jager",
        "optIn:walking_armory_expend": "true",
        "optIn:walking_armory_expend2": "true",
      },
      [15, 3, 1],
    );
    expect(pushes(r.steps)).toEqual([1]);
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
  });

  test("control: a rank-1 pilot is not offered JAGER", () => {
    const r = attack(["t_walking_armory:1"], { "walking_armory:ammo": "jager", "optIn:walking_armory_expend": "true" }, [15, 3, 1]);
    expect(pushes(r.steps)).not.toContain(2);
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
  });
});

describe("Walking Armory: the Ammo Case is 1/turn, every turn", () => {
  const THUMPER = { "walking_armory:ammo": "thumper", "optIn:walking_armory_expend": "true" };
  const command = (state: EncounterState, cmd: Parameters<typeof refereeCommand>[1]) => {
    const plan = refereeCommand(state, cmd, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };
  const fire = (state: EncounterState) =>
    resolvedOrThrow(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RIFLE.id, accuracy: 0, choices: THUMPER } as RequestAttack,
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );

  test("one use on the pilot's own turn; the next unit's turn (an Overwatch) has its own", () => {
    let state = arena(
      combatant("A", { weapons: [RIFLE], pilotEffectIds: ["t_walking_armory:1"], ...ammoCase(), pos: squareCell(0, 0) }),
      combatant("B", { allegiance: "npc", hp: 100, maxHp: 100, pos: squareCell(3, 0) }),
    );
    state = command(state, { type: "activate_unit", actorId: "gm", combatantId: "A" });
    const first = fire(state);
    expect(pushes(first.steps)).toEqual([1]);
    // The room commits the cap's spend with the resolution (`refereeIntent.ts`).
    state = unwrap(applyEncounter(state, { ...first.command, steps: [...first.command.steps, ...(first.resourceCapConsumeSteps ?? [])] })).state;
    expect(pushes(fire(state).steps)).toEqual([]);

    state = command(state, { type: "end_turn", actorId: "gm", combatantId: "A" });
    state = command(state, { type: "activate_unit", actorId: "gm", combatantId: "B" });
    expect(pushes(fire(state).steps)).toEqual([1]);
  });
});
