/**
 * The command menu's advisory diet (`projects/menu-advisory-diet.md` 1.5): a reason that holds for
 * the whole unit is said once, as the tree's `unitLine`, and a row repeats it nowhere; a row shows
 * a reason only when it is its own, and a turn-scoped one only while the turn is open. Driven on
 * Little Red Bus through the real reducer and the one unit action model, as `commandMenu.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { heldAction, loadedResourceKey, squareCell, type EncounterState, type StatusInstance } from "@lancer-vtt/domain";
import { NOTHING_TO_USE, UNIT_LINE, heldLine, reactionLine, type CommandMenuRow, type CommandMenuTree } from "./commandMenu";
import { MENU_REASON_DONE, commandMenuStateFor, type CommandMenuState } from "./commandMenuActions";
import { LITTLE_RED_BUS, PLAYER, activated, apply, placed, rowOf, screen, treeFor } from "./commandMenuFixtures";

const DONE: CommandMenuState = { kind: "explore", headline: "DONE", reason: MENU_REASON_DONE };

/** Every row on every screen. */
function allRows(tree: CommandMenuTree): CommandMenuRow[] {
  return Object.values(tree.screens).flatMap((s) => s?.rows ?? []);
}

function done(): EncounterState {
  return apply(activated(LITTLE_RED_BUS), { type: "end_turn", actorId: PLAYER, combatantId: "m" });
}

/** Little Red Bus `ready` while a second unit, Brute, is mid-turn. */
function waiting(resources: Record<string, number> = {}): EncounterState {
  let state = placed(LITTLE_RED_BUS, resources);
  const m = state.combatants["m"]!;
  state = apply(state, { type: "add_combatant", actorId: "gm", combatant: { ...m, id: "brute", name: "Brute", controllerSlotId: "actor-2" } });
  state = apply(state, { type: "place_token", actorId: "gm", combatantId: "brute", to: squareCell(3, 3) });
  return apply(state, { type: "activate_unit", actorId: "gm", combatantId: "brute" });
}

function menuStateOf(state: EncounterState): CommandMenuState {
  const s = commandMenuStateFor({ combatant: state.combatants["m"]!, state, canControl: true, viewer: { actorId: PLAYER, isGm: false } });
  if (!s) throw new Error("the menu opens on m");
  return s;
}

function withStatus(state: EncounterState, name: string): EncounterState {
  const m = state.combatants["m"]!;
  const status: StatusInstance = { name, expiry: { kind: "until_removed" } };
  return { ...state, combatants: { ...state.combatants, m: { ...m, statuses: [...m.statuses, status] } } };
}

describe("DONE: a compact menu (F1)", () => {
  test("no rows, one line, the reaction line, no END TURN and no counters", () => {
    const state = done();
    expect(menuStateOf(state)).toEqual(DONE);
    const tree = treeFor(state, undefined, DONE);
    expect(tree.compact).toBe("done");
    expect(screen(tree, "root").rows).toEqual([]);
    expect(tree.unitLine).toBe("Acts again next round");
    // The bus carries Custom Paint Job, a reaction taken by hand, so the line names it too.
    expect(tree.reaction).toEqual({ open: true, names: ["Overwatch", "Brace", "Custom Paint Job"] });
    expect(reactionLine(tree.reaction!)).toBe("REACTION OPEN · Overwatch, Brace, Custom Paint Job");
    expect(tree.endTurn).toBe(false);
    expect(tree.counters).toBe(false);
    expect(tree.protocolLegendCount).toBe(0);
  });

  test("once its reaction is spent the line says so", () => {
    const state = done();
    const spent = { ...state, activation: { ...state.activation, reactionSlot: { ...state.activation.reactionSlot, m: 0 } } };
    const tree = treeFor(spent, undefined, DONE);
    expect(tree.reaction?.open).toBe(false);
    expect(reactionLine(tree.reaction!)).toBe("REACTION SPENT");
  });
});

describe("WAITING: another unit is acting (R1, R3, R5, R8)", () => {
  test("the full tree, one line naming the actor, and every row greyed by the wall alone", () => {
    const state = waiting();
    const menuState = menuStateOf(state);
    expect(menuState).toEqual({ kind: "explore", headline: "WAITING", reason: "Brute's turn" });
    const tree = treeFor(state, undefined, menuState);
    expect(tree.compact).toBeUndefined();
    expect(tree.unitLine).toBe("Brute's turn");
    expect(tree.endTurn).toBe(false);
    expect(tree.counters).toBe(false);
    expect(tree.reaction?.open).toBe(true);
    // The groups are greyed and silent: no line under any of them. Mech System mixes the wall with
    // Boot Up's own "Only while shut down", so it is silent for mixed children.
    for (const g of screen(tree, "root").rows) expect(g).toMatchObject({ available: false, blockedBy: g.id === "system" ? "children" : "unit" });
    // Boost reads like every other row, and nothing reads struck off-turn.
    expect(rowOf(tree, "maneuver", "boost")).toMatchObject({ available: false, blockedBy: "unit", reason: "Brute's turn" });
    for (const r of allRows(tree)) {
      expect(r.usedThisTurn).toBe(false);
      expect(r.reason).not.toBe("You don't command this unit");
      // A reason the row would show is its own, never the wall's.
      if (!r.blockedBy && r.reason !== undefined && !r.cantAfford) expect(r.reason).not.toBe(tree.unitLine);
    }
  });

  test("an Unloaded mount keeps its own reason under the wall (the precedence fix)", () => {
    const amrKey = placed(LITTLE_RED_BUS).combatants["m"]!.base.mounts![2]!.slots[0]!.weaponInstanceId;
    const state = waiting({ [loadedResourceKey(amrKey)]: 0 });
    const tree = treeFor(state, undefined, menuStateOf(state));
    const amr = rowOf(tree, "skirmish", "mount:2");
    expect(amr.blockedBy).toBeUndefined();
    expect(amr.reasonShort).toBe("Unloaded · Stabilize to reload");
    // Its neighbour has no reason of its own: the wall greys it, and it shows its reach.
    expect(rowOf(tree, "skirmish", "mount:0")).toMatchObject({ available: false, blockedBy: "unit" });
  });
});

describe("Stunned or Shut Down: a compact menu of what it can still do (F3)", () => {
  test("Stunned on its own turn: Dismount and Eject, flat on the root, and END TURN", () => {
    const tree = treeFor(withStatus(activated(LITTLE_RED_BUS), "Stunned"));
    expect(tree.compact).toBe("wall");
    expect(tree.unitLine).toBe(UNIT_LINE.stunned);
    expect(screen(tree, "root").rows.map((r) => r.id)).toEqual(["dismount", "eject"]);
    expect(screen(tree, "root").rows.every((r) => r.available && r.section === undefined)).toBe(true);
    expect(tree.endTurn).toBe(true);
    expect(tree.reaction).toBeUndefined();
  });

  test("Shut Down adds Boot Up", () => {
    const tree = treeFor(withStatus(activated(LITTLE_RED_BUS), "Shut Down"));
    expect(tree.compact).toBe("wall");
    expect(tree.unitLine).toBe(UNIT_LINE.shutDown);
    expect(screen(tree, "root").rows.map((r) => r.id)).toEqual(["boot_up", "dismount", "eject"]);
  });

  test("off its turn a Stunned unit shows the line and nothing it could take now", () => {
    const state = withStatus(waiting(), "Stunned");
    const tree = treeFor(state, undefined, menuStateOf(state));
    expect(tree.unitLine).toBe(UNIT_LINE.stunned);
    expect(screen(tree, "root").rows).toEqual([]);
    expect(tree.reaction?.open).toBe(false);
  });
});

describe("holding a prepared action: a compact menu (F3)", () => {
  test("the line names the held action; a mech keeps END TURN and no rows", () => {
    const state = activated(LITTLE_RED_BUS);
    const weapon = state.combatants["m"]!.base.mounts![0]!.slots[0]!.weaponInstanceId;
    const holding = apply(state, { type: "prepare", actorId: PLAYER, combatantId: "m", held: { readiedActionId: "skirmish", weapon, triggerText: "an enemy moves adjacent" } });
    expect(heldAction(holding.activation, "m")).not.toBeNull();
    const tree = treeFor(holding);
    expect(tree.compact).toBe("wall");
    expect(tree.unitLine).toBe(heldLine("Skirmish"));
    expect(screen(tree, "root").rows).toEqual([]);
    expect(tree.endTurn).toBe(true);
  });
});

describe("mid-turn, one action left (R3, R4, R5)", () => {
  test("no unit line; a used row is struck with no line; a Full row is diamonds-only; a mixed group is silent", () => {
    const boosted = apply(activated(LITTLE_RED_BUS), { type: "boost", actorId: PLAYER, combatantId: "m" });
    const turn = boosted.activation.turn;
    if (turn.phase !== "acting") throw new Error("the unit acts");
    // Quick Tech used as well (its ledger mark), leaving Full Tech unaffordable.
    const state = { ...boosted, activation: { ...boosted.activation, turn: { ...turn, budget: { ...turn.budget, actionUses: { ...turn.budget.actionUses, quick_tech: 1 } } } } };
    const tree = treeFor(state);
    expect(tree.unitLine).toBeUndefined();
    expect(tree.counters).toBe(true);
    expect(tree.reaction).toBeUndefined();
    const boost = rowOf(tree, "maneuver", "boost");
    expect(boost).toMatchObject({ available: false, usedThisTurn: true, reason: "Already used this turn" });
    expect(rowOf(tree, "attack", "barrage")).toMatchObject({ available: false, cantAfford: true });
    // Hack: Quick Tech used, Full Tech unaffordable — greyed for different reasons, so no line.
    expect(rowOf(tree, "hack", "quick_tech")).toMatchObject({ available: false, usedThisTurn: true });
    expect(rowOf(tree, "hack", "full_tech")).toMatchObject({ available: false, cantAfford: true });
    expect(rowOf(tree, "root", "hack")).toMatchObject({ available: false, blockedBy: "children" });
  });
});

describe("one wording for an empty group, and no dead reasons (R5, R9)", () => {
  test("no row in any fixture says You don't command this unit or the old empty-group lines", () => {
    for (const state of [activated(LITTLE_RED_BUS), placed(LITTLE_RED_BUS), done(), waiting()]) {
      for (const r of allRows(treeFor(state, undefined, menuStateOf(state)))) {
        expect(r.reason).not.toBe("You don't command this unit");
        expect(r.reason).not.toBe("Nothing to use here");
      }
    }
    expect(NOTHING_TO_USE).toBe("Nothing to use");
  });
});
