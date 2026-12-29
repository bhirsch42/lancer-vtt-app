/**
 * The GM override's lift on the command menu (`decisions/0209`, `gm-override-mode` 1.3): Little Red
 * Bus, its turn taken (DONE) and its Anti-Materiel Rifle (Loading) spent. Without the override every
 * attack row is walled and the rifle's mount is greyed; with it, the Attack group, Skirmish, the
 * rifle's mount (its weapon armable) and the fire card's rifle are all live, and rows off the attack
 * path keep their verdicts, the unit wall included.
 */
import { describe, expect, test } from "bun:test";
import { activeAttack, weaponInstanceKey } from "@lancer-vtt/domain";
import { commandMenuTree } from "./commandMenu";
import type { CommandMenuState } from "./commandMenuActions";
import { LITTLE_RED_BUS, PLAYER, apply, compendium, overlay, placed } from "./commandMenuFixtures";
import { unitActionData } from "./combatWindows/useUnitActionModel";

const DONE: CommandMenuState = { kind: "explore", headline: "DONE", reason: "Acts again next round" };

/** Little Red Bus after its turn (DONE), its Anti-Materiel Rifle spent. */
function spentRifleBus() {
  const done = apply(apply(placed(LITTLE_RED_BUS), { type: "activate_unit", actorId: PLAYER, combatantId: "m" }), { type: "end_turn", actorId: PLAYER, combatantId: "m" });
  const state = done;
  const rifle = state.combatants["m"]!.base.weapons!.find((w) => w.id === "mw_anti_materiel_rifle")!;
  const key = weaponInstanceKey(rifle);
  const m = state.combatants["m"]!;
  const spent = { ...state, combatants: { ...state.combatants, m: { ...m, current: { ...m.current, resources: { ...m.current.resources, [`loaded:${key}`]: 0 } } } } };
  return { state: spent, key };
}

function tree(args: { override: boolean; commitMount?: string }) {
  const { state } = spentRifleBus();
  const combatant = state.combatants["m"]!;
  const model = unitActionData({ combatant, state, compendium, overlay, loadingOverlay: false, isGm: true, actorId: PLAYER, canControl: true });
  return commandMenuTree({
    model,
    combatant,
    state,
    menuState: args.override ? { kind: "enabled", headline: "OVERRIDE" } : DONE,
    lock: activeAttack(state.activation),
    commit: args.commitMount ? { action: "skirmish", mounts: [args.commitMount] } : null,
    override: args.override,
  });
}

describe("the GM override lifts the attack path's gates", () => {
  test("after its turn with the rifle spent: walled without the override, live with it", () => {
    const { key } = spentRifleBus();
    const walled = tree({ override: false });
    expect(walled.unitLine).toBe("Acts again next round");
    expect(walled.compact).toBe("done");
    expect(walled.screens.root!.rows).toEqual([]);
    expect(walled.screens.attack!.rows.find((r) => r.id === "skirmish")!.available).toBe(false);
    const rifleMount = (t: typeof walled) => t.screens.skirmish!.rows.find((r) => r.weapons?.some((w) => w.key === key))!;
    expect(rifleMount(walled).available).toBe(false);

    const lifted = tree({ override: true });
    expect(lifted.compact).toBeUndefined();
    expect(lifted.unitLine).toBe("GM override · rules off");
    expect(lifted.screens.root!.rows.find((r) => r.id === "attack")!.available).toBe(true);
    expect(lifted.screens.attack!.rows.find((r) => r.id === "skirmish")!.available).toBe(true);
    expect(rifleMount(lifted).available).toBe(true);
    expect(rifleMount(lifted).weapons!.find((w) => w.key === key)!.state).toBe("armable");
    // Every forceable row lifts (Barrage, Stabilize, Hide); the unforceable keep the wall (Boost, Prepare).
    expect(["barrage"].map((id) => lifted.screens.attack!.rows.find((r) => r.id === id)!.available)).toEqual([true]);
    const anyRow = (t: typeof lifted, id: string) => Object.values(t.screens).flatMap((sc) => sc?.rows ?? []).find((r) => r.id === id);
    expect([anyRow(lifted, "stabilize")?.available, anyRow(lifted, "hide")?.available]).toEqual([true, true]);
    expect([anyRow(lifted, "boost")?.available, anyRow(lifted, "prepare")?.available]).toEqual([false, false]);
  });

  test("the fire card's spent rifle is fireable under the override, and greyed without it", () => {
    const { key } = spentRifleBus();
    const mount = tree({ override: true }).screens.skirmish!.rows.find((r) => r.weapons?.some((w) => w.key === key))!.id;
    const card = (override: boolean) => tree({ override, commitMount: mount }).screens.fire!;
    expect(card(false).rows.find((r) => r.id === key)!.available).toBe(false);
    expect(card(true).rows.find((r) => r.id === key)!.available).toBe(true);
    expect(card(true).fire!.fireable).toContain(key);
  });
});
