/**
 * The deployed-action source (`ll1-drones` 6.1, `decisions/0201` D6), off a synthetic Restock-shaped
 * entry: a drone some entry deployed offers that entry's `usableBy` clause to characters on its
 * side within reach, as a `DEPLOYED` row (`enumerateActions`) and through the `request_activate`
 * walls (`refereeIntent`). The authored Restock Drone is proven in its entry tests.
 *
 * The scene is one row on a square grid: Lancaster's (`owner`) drone `D` at (5,0).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, hasStatus, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { Compendium } from "@lancer-vtt/compendium";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { enumerateActions } from "../actionRegistry";
import { carriedGrantedActionIds, isActivateActionLegal } from "../economy";
import { parseOverlayEntry, SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "../effects";
import { refereeIntent, type GenericResolutionIntent } from "./refereeIntent";

const ENTRY_ID = "test_restock";
const USE = `${ENTRY_ID}#Use`;
const ENTRY: OverlayEntry = {
  id: ENTRY_ID,
  effects: [
    { kind: "action", activation: "quick", effect: [{ op: "add_heat", amount: 1, target: "self" }] },
    {
      kind: "action",
      activation: "quick",
      name: "Use",
      usableBy: { side: "ally", within: 1 },
      condition: { op: "not", pred: { op: "has_status", who: "target", status: "Priming" } },
      effect: [{ op: "add_status", status: "Bolster", target: "self" }],
    },
  ],
};
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [ENTRY_ID]: ENTRY };
const compendium = new Compendium([]);

function unit(id: string, side: "pc" | "npc", pos: Cell): Combatant {
  return {
    id,
    kind: side === "pc" ? "mech" : "npc",
    name: id,
    pos,
    base: { allegiance: side, maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

const owner = (pos: Cell): Combatant => {
  const u = unit("owner", "pc", pos);
  return { ...u, base: { ...u.base, equippedSystems: [{ id: ENTRY_ID, instanceId: "system:0", name: "Test Restock" }] } };
};

function drone(opts: { priming?: true; destroyed?: true } = {}): Combatant {
  const statuses = [...(opts.priming ? ["Priming"] : []), ...(opts.destroyed ? ["Destroyed"] : [])].map((name) => ({ name, expiry: { kind: "until_removed" as const } }));
  return {
    id: "D",
    kind: "drone",
    name: "Restock Drone",
    pos: squareCell(5, 0),
    base: { maxHp: 5, armor: 0, evasion: 10, edef: 10, speed: 0, size: 0.5, allegiance: "pc" },
    current: { hp: 5 },
    statuses,
    deployedFrom: { combatantId: "owner", entryId: ENTRY_ID, itemKey: "system:0" },
  };
}

function scene(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const rowsFor = (state: EncounterState, id: string) => enumerateActions({ combatant: state.combatants[id]!, compendium, overlay: OVERLAY, state }).filter((r) => r.category === "DEPLOYED");

function activate(state: EncounterState, actor: string, target?: string) {
  const intent: RequestActivate = { type: "request_activate", actor, action: USE, ...(target !== undefined ? { target } : {}) };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
}

describe("the deployed source — who is offered the drone's action", () => {
  test("an adjacent ally gets one DEPLOYED row naming the drone; a hostile adjacent and an ally 2 away get none", () => {
    const s = scene(owner(squareCell(0, 0)), drone(), unit("ally", "pc", squareCell(6, 0)), unit("foe", "npc", squareCell(4, 0)), unit("far", "pc", squareCell(7, 0)));
    expect(rowsFor(s, "ally")).toEqual([expect.objectContaining({ id: USE, name: "Use", sourceName: "Restock Drone", carrierId: "D", targeting: "single", conditionUnmet: false })]);
    expect(rowsFor(s, "foe")).toEqual([]);
    expect(rowsFor(s, "far")).toEqual([]);
  });

  test("the owner is an allied character: offered when adjacent, not when far, and never as its own granted row", () => {
    expect(rowsFor(scene(owner(squareCell(4, 0)), drone()), "owner").map((r) => r.id)).toEqual([USE]);
    const far = scene(owner(squareCell(0, 0)), drone());
    expect(rowsFor(far, "owner")).toEqual([]);
    expect([...carriedGrantedActionIds(far.combatants.owner!, OVERLAY)]).toEqual(["test_restock:0"]);
    expect(isActivateActionLegal({ state: far, actorId: "owner", queriedId: USE, overlay: OVERLAY })).toBe(false);
  });

  test("a destroyed drone offers nothing; a Priming one offers the row with its condition unmet", () => {
    expect(rowsFor(scene(owner(squareCell(0, 0)), drone({ destroyed: true }), unit("ally", "pc", squareCell(6, 0))), "ally")).toEqual([]);
    expect(rowsFor(scene(owner(squareCell(0, 0)), drone({ priming: true }), unit("ally", "pc", squareCell(6, 0))), "ally")[0]?.conditionUnmet).toBe(true);
  });

  test("a usableBy clause without a name is refused at the schema gate", () => {
    const bare = { id: "x", effects: [{ kind: "action", activation: "quick", usableBy: { side: "ally", within: 1 }, effect: [] }] };
    expect(parseOverlayEntry(bare).success).toBe(false);
  });
});

describe("the deployed source — the activate walls", () => {
  const base = () => scene(owner(squareCell(0, 0)), drone(), unit("ally", "pc", squareCell(6, 0)), unit("far", "pc", squareCell(7, 0)), unit("foe", "npc", squareCell(4, 0)));

  test("an adjacent ally naming the drone activates it: self is the activator", () => {
    const plan = activate(base(), "ally", "D");
    expect(plan.rejection).toBeUndefined();
    expect(hasStatus(plan.finalState.combatants.ally!.statuses, "Bolster")).toBe(true);
    expect(plan.finalState.combatants.owner!.current.heat).toBe(0);
  });

  test("on the ally's turn it spends the ally's own Quick action", () => {
    const onTurn = unwrap(applyEncounter(base(), { type: "activate_unit", actorId: "gm", combatantId: "ally" })).state;
    const plan = activate(onTurn, "ally", "D");
    expect(plan.rejection).toBeUndefined();
    const turn = plan.finalState.activation.turn;
    expect(turn.phase === "acting" ? turn.budget.spent?.actions : undefined).toBe(1);
    expect(turn.phase === "acting" ? turn.budget.actionUses?.[USE] : undefined).toBe(1);
  });

  test("refused: no target, a target that is not the drone, an ally 2 away, a hostile, and a Priming drone", () => {
    expect(activate(base(), "ally").rejection?.message).toContain("name it as the target (D)");
    expect(activate(base(), "ally", "owner").rejection).toBeDefined();
    expect(activate(base(), "far", "D").rejection?.message).toContain("does not carry");
    expect(activate(base(), "foe", "D").rejection?.message).toContain("does not carry");
    const priming = scene(owner(squareCell(0, 0)), drone({ priming: true }), unit("ally", "pc", squareCell(6, 0)));
    expect(activate(priming, "ally", "D").rejection?.message).toContain("not available");
  });
});
