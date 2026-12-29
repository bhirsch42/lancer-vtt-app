/**
 * The tech cards' "Invade ›" rows (`ll1-invade-options` 2.3): one row per invade option the unit
 * carries, after the built-ins, on the Quick Tech card, the Full Tech pick-two and the live Full
 * Tech card. A row arms the option's own id, and the board click sends Invade with that option
 * pre-answered. Little Red Bus through the real spawn, carrying a synthetic talent rank on its real
 * pilot-effect vector; the real `act_invade` comes from the shipped overlay.
 */
import { describe, expect, test } from "bun:test";
import { activeAttack, type EncounterState } from "@lancer-vtt/domain";
import type { LoadedOverlay, OverlayEntry } from "@lancer-vtt/rules";
import { commandMenuTree, type CommandMenuScreenId, type CommandMenuTree } from "./commandMenu";
import { commandMenuAimFor, commandMenuConfirmEffect } from "./commandMenuActions";
import { LITTLE_RED_BUS, PLAYER, activated, compendium, overlay, rowOf, screen, techShot, withUnits } from "./commandMenuFixtures";
import { unitActionData } from "./combatWindows/useUnitActionModel";
import type { ActionDraft } from "./combatInspector";
import { fullTechPickIntent, quickTechPickIntent } from "../../routes/home/combatApp/attackIntentForAim";

const TALENT: OverlayEntry = {
  id: "t_test_invader:1",
  effects: [
    { kind: "invade_option", key: "jam", label: "Jam", effect: [] },
    { kind: "invade_option", key: "spike", label: "Spike", effect: [] },
  ],
};
const JAM = "t_test_invader:1#jam";
const SPIKE = "t_test_invader:1#spike";
const WITH_TALENT: LoadedOverlay = { ...overlay, [TALENT.id]: TALENT };

/** `state` with the mech carrying the talent rank on its frozen pilot effects. */
function carrying(state: EncounterState): EncounterState {
  const m = state.combatants["m"]!;
  return { ...state, combatants: { ...state.combatants, m: { ...m, base: { ...m.base, pilotEffectIds: [...(m.base.pilotEffectIds ?? []), TALENT.id] } } } };
}

function tree(state: EncounterState, lock = false): CommandMenuTree {
  const combatant = state.combatants["m"]!;
  const model = unitActionData({ combatant, state, compendium, overlay: WITH_TALENT, loadingOverlay: false, isGm: false, actorId: PLAYER, canControl: true });
  return commandMenuTree({ model, combatant, state, ...(lock ? { lock: activeAttack(state.activation) } : {}) });
}

const ids = (t: CommandMenuTree, s: CommandMenuScreenId) => screen(t, s).rows.map((r) => r.id);

describe("Invade › rows", () => {
  test("the Quick Tech and Full Tech cards list each carried option after the built-ins, labelled Invade ›", () => {
    const t = tree(carrying(activated(LITTLE_RED_BUS)));
    for (const s of ["quick_tech", "full_tech"] as const) {
      expect(ids(t, s).slice(0, 6)).toEqual(["scan", "lock_on", "invade", "bolster", JAM, SPIKE]);
      expect(rowOf(t, s, JAM)).toMatchObject({ kind: "option", label: "Invade › Jam", actionId: JAM });
    }
  });

  test("a unit carrying no invade option sees the four built-ins only", () => {
    expect(ids(tree(activated(LITTLE_RED_BUS)), "quick_tech")).toEqual(["scan", "lock_on", "invade", "bolster"]);
  });

  test("a spent Quick Tech greys every Invade row with Invade's own reason", () => {
    const state = carrying(activated(LITTLE_RED_BUS));
    const turn = state.activation.turn;
    if (turn.phase !== "acting") throw new Error("the unit acts");
    const spent = { ...state, activation: { ...state.activation, turn: { ...turn, budget: { ...turn.budget, actionUses: { ...turn.budget.actionUses, quick_tech: 1 } } } } };
    const t = tree(spent);
    const invade = rowOf(t, "quick_tech", "invade");
    expect(invade.available).toBe(false);
    for (const id of [JAM, SPIKE]) expect(rowOf(t, "quick_tech", id)).toMatchObject({ available: invade.available, reason: invade.reason });
  });

  test("the live Full Tech card lists them as continuing picks", () => {
    const t = tree(techShot(carrying(activated(LITTLE_RED_BUS)), "scan"), true);
    expect(rowOf(t, "full_tech", SPIKE)).toMatchObject({ continuation: true, diamonds: 0, available: true });
  });
});

describe("an Invade › pick on the board", () => {
  const state = withUnits(carrying(activated(LITTLE_RED_BUS)), { hostiles: [[3, 0]] });

  test("Quick Tech: the row arms its own id and the click sends Invade with the option pre-answered", () => {
    const t = tree(state);
    const aim = commandMenuAimFor({ row: rowOf(t, "quick_tech", JAM), screen: "quick_tech", model: { grantedViews: [], backswingWeaponId: undefined }, unitId: "m" });
    expect(aim).toEqual({ attackerId: "m", mode: "quick_tech", optionId: JAM, accuracy: 0 });
    expect(quickTechPickIntent(aim as Extract<ActionDraft, { mode: "quick_tech" }>, "h0")).toEqual({
      type: "request_attack",
      attacker: "m",
      target: { kind: "unit", id: "h0" },
      accuracy: 0,
      tech: true,
      weapon: "act_invade",
      choices: { invade_option: JAM },
    });
  });

  test("Full Tech: Run both queues the option, and its pick sends a request_full_tech Invade with the option pre-answered", () => {
    const aims: (ActionDraft | null)[] = [];
    const effect = commandMenuConfirmEffect({ screen: "full_tech", picks: ["scan", SPIKE], unitId: "m", setAim: (a) => aims.push(a) });
    if (effect.kind !== "none") effect.run();
    expect(aims).toEqual([{ attackerId: "m", mode: "full_tech", optionId: "scan", accuracy: 0, queue: [SPIKE] }]);
    expect(fullTechPickIntent({ attackerId: "m", optionId: SPIKE, accuracy: 0 }, "h0")).toEqual({
      type: "request_full_tech",
      actor: "m",
      option: "invade",
      target: "h0",
      accuracy: 0,
      choices: { invade_option: SPIKE },
    });
  });
});
