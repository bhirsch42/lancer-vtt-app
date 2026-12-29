/**
 * The drone-aura fire sites (`ll1-drones` 4.2, `decisions/0201` D4), off a synthetic Hive-shaped
 * entry: turn start through the real `activate_unit`, entry through real `move_token`s, the
 * once-per-round entry cap, path entry versus the endpoint fallback, and "does not stack". The
 * authored Hive and Lotus are proven in their entry tests.
 *
 * The scene is one row on a square grid: Balor's (`pc1`) drone `D` at (6,0) with a Burst 2 field
 * covering x 4..8, and a hostile Goblin.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, destroyedItemResourceKey, emptyEncounter, grantedAffordance, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { aurasEntered } from "../aura";
import { SEED_OVERLAY, interpretEffect, parseOverlayEntry, type LoadedOverlay, type OverlayEntry } from "../effects";
import { auraEnterCapKey } from "../resolve";
import { auraArrivalInto } from "./auraFollowups";
import { refereeCommand, type RefereeCommandCtx } from "./refereeCommand";
import { refereeIntent, type GenericResolutionIntent } from "./refereeIntent";
import { createScratchExecutor } from "./scratchExecutor";

const HIVE = "test_hive";
const MARKER = "test_marker";
const ENTRY: OverlayEntry = {
  id: HIVE,
  effects: [
    {
      kind: "triggered",
      on: "aura",
      match: { family: "aura", moment: ["turn_start", "enter"] },
      condition: { op: "hostile_to", who: "target", relativeTo: "self" },
      effect: [{ op: "damage", amount: 1, dtype: "kinetic", ap: true, target: "target" }],
    },
  ],
};
const ARRIVE: OverlayEntry = {
  id: MARKER,
  effects: [{ kind: "triggered", on: "aura", match: { family: "aura", moment: "arrive" }, effect: [{ op: "add_status", status: "Marked", target: "target" }] }],
};
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [HIVE]: ENTRY, [MARKER]: ARRIVE };
const CTX: RefereeCommandCtx = { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY };

function unit(id: string, side: "pc" | "npc", pos: Cell): Combatant {
  return {
    id,
    kind: side === "pc" ? "mech" : "npc",
    name: id,
    pos,
    base: { allegiance: side, maxHp: 20, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 20, size: 1, attackBonus: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function drone(id: string, opts: { deployer: string; side: "pc" | "npc"; pos: Cell; entryId?: string }): Combatant {
  return {
    id,
    kind: "drone",
    name: "Hive Drone",
    pos: opts.pos,
    base: { maxHp: 5, armor: 0, evasion: 10, edef: 10, speed: 0, size: 0.5, allegiance: opts.side },
    current: { hp: 5 },
    statuses: [],
    auraProfile: { radius: 2 },
    deployedFrom: { combatantId: opts.deployer, entryId: opts.entryId ?? HIVE },
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function run(state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState {
  const plan = refereeCommand(state, command, CTX);
  if (plan.rejection) throw new Error(`${command.type} rejected: ${plan.rejection.message}`);
  return plan.finalState;
}

const startTurn = (s: EncounterState, id: string) => run(s, { type: "activate_unit", actorId: "gm", combatantId: id });
const endTurn = (s: EncounterState, id: string) => run(s, { type: "end_turn", actorId: "gm", combatantId: id });
const moveTo = (s: EncounterState, id: string, to: Cell) => run(s, { type: "move_token", actorId: "gm", combatantId: id, to });
const hp = (s: EncounterState, id: string) => s.combatants[id]!.current.hp;

/** Balor at (0,5), the Goblin at (5,0) inside the field, Balor's turn spent so the Goblin's is next. */
function goblinTurn(...extra: Combatant[]): EncounterState {
  let s = arena(unit("balor", "pc", squareCell(0, 5)), unit("goblin", "npc", squareCell(5, 0)), drone("D", { deployer: "balor", side: "pc", pos: squareCell(6, 0) }), ...extra);
  s = endTurn(startTurn(s, "balor"), "balor");
  return startTurn(s, "goblin");
}

describe("turn start and entry — the Hive worked example", () => {
  test("1 AP at turn start, 1 on the first re-entry this round, 0 on the second", () => {
    let s = goblinTurn();
    expect(hp(s, "goblin")).toBe(19); // AP: armor 1 ignored.
    s = moveTo(s, "goblin", squareCell(2, 0));
    expect(hp(s, "goblin")).toBe(19); // leaving is not entering.
    s = moveTo(s, "goblin", squareCell(5, 0));
    expect(hp(s, "goblin")).toBe(18);
    expect(s.combatants["goblin"]!.current.resources?.[auraEnterCapKey(HIVE)]).toBe(s.activation.round);
    s = moveTo(moveTo(s, "goblin", squareCell(2, 0)), "goblin", squareCell(5, 0));
    expect(hp(s, "goblin")).toBe(18);
  });

  test("an ally starting its turn in the field takes nothing", () => {
    let s = arena(unit("balor", "pc", squareCell(5, 0)), drone("D", { deployer: "balor", side: "pc", pos: squareCell(6, 0) }));
    s = startTurn(s, "balor");
    expect(hp(s, "balor")).toBe(20);
  });

  test("a field whose deploying system has been destroyed fires nothing", () => {
    const balor: Combatant = { ...unit("balor", "pc", squareCell(0, 5)), current: { hp: 20, heat: 0, resources: { [destroyedItemResourceKey("system:hive")]: 1 } } };
    const d: Combatant = { ...drone("D", { deployer: "balor", side: "pc", pos: squareCell(6, 0) }), deployedFrom: { combatantId: "balor", entryId: HIVE, itemKey: "system:hive" } };
    let s = arena(balor, unit("goblin", "npc", squareCell(5, 0)), d);
    s = startTurn(endTurn(startTurn(s, "balor"), "balor"), "goblin");
    expect(hp(s, "goblin")).toBe(20);
  });

  test("turn end is not a Hive moment: ending the turn in the field deals nothing", () => {
    const s = endTurn(goblinTurn(), "goblin");
    expect(hp(s, "goblin")).toBe(19);
  });
});

describe("path entry", () => {
  test("a move whose path crosses the field and ends past it enters it", () => {
    let s = arena(unit("balor", "pc", squareCell(0, 5)), unit("goblin", "npc", squareCell(1, 0)), drone("D", { deployer: "balor", side: "pc", pos: squareCell(6, 0) }));
    s = endTurn(startTurn(s, "balor"), "balor");
    s = startTurn(s, "goblin");
    expect(hp(s, "goblin")).toBe(20);
    s = moveTo(s, "goblin", squareCell(11, 0));
    expect(hp(s, "goblin")).toBe(19);
  });

  test("an activation's own move (a Charge) walks its path through the field", () => {
    const charge: OverlayEntry = { id: "test_charge", effects: [{ kind: "action", activation: "quick", effect: [{ op: "move_self_toward_target", dist: 10, toward: "chosen", upTo: true }] }] };
    const goblin: Combatant = { ...unit("goblin", "npc", squareCell(1, 0)), base: { ...unit("goblin", "npc", squareCell(1, 0)).base, npcFeatureEffectIds: ["test_charge"], affordances: [grantedAffordance("test_charge", 0)] } };
    let s = arena(unit("balor", "pc", squareCell(0, 5)), goblin, drone("D", { deployer: "balor", side: "pc", pos: squareCell(6, 0) }));
    s = startTurn(endTurn(startTurn(s, "balor"), "balor"), "goblin");
    const intent = { type: "request_activate", actor: "goblin", action: "test_charge:0", toward: squareCell(11, 0) } as GenericResolutionIntent;
    const plan = refereeIntent(s, intent, { actorId: "gm", dice: scriptedDiceSource([]), overlay: { ...OVERLAY, test_charge: charge }, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants["goblin"]!.pos).toEqual(squareCell(11, 0));
    expect(hp(plan.finalState, "goblin")).toBe(19);
  });

  test("the endpoint fallback (no path) does not see a pass-through", () => {
    const s = arena(unit("goblin", "npc", squareCell(11, 0)), drone("D", { deployer: "balor", side: "pc", pos: squareCell(6, 0) }));
    const goblin = s.combatants["goblin"]!;
    expect(aurasEntered(s, goblin, { from: squareCell(1, 0), path: undefined })).toEqual([]);
    expect(aurasEntered(s, goblin, { from: squareCell(1, 0), path: [squareCell(1, 0), squareCell(6, 1), squareCell(11, 0)] }).map((a) => a.drone.id)).toEqual(["D"]);
  });

  test("a field that held the mover at the start and never let go is not entered", () => {
    const s = arena(unit("goblin", "npc", squareCell(5, 0)), drone("D", { deployer: "balor", side: "pc", pos: squareCell(6, 0) }));
    expect(aurasEntered(s, s.combatants["goblin"]!, { from: squareCell(4, 0), path: undefined })).toEqual([]);
  });
});

describe("does not stack", () => {
  test("two hives off one entry, both holding the Goblin, tick once at turn start", () => {
    const s = goblinTurn(unit("gorgon", "pc", squareCell(0, 6)), drone("E", { deployer: "gorgon", side: "pc", pos: squareCell(5, 1) }));
    expect(hp(s, "goblin")).toBe(19);
  });

  test("a friendly hive earlier in id order does not shadow the hostile one", () => {
    // `C` is the Goblin side's own hive: its clause skips the Goblin, so `D` is the one that applies.
    const s = goblinTurn(unit("hydra", "npc", squareCell(9, 9)), drone("C", { deployer: "hydra", side: "npc", pos: squareCell(5, 1) }));
    expect(hp(s, "goblin")).toBe(19);
  });

  test("a different entry's field is a separate field and stacks", () => {
    const overlay: LoadedOverlay = { ...OVERLAY, test_hive_two: { ...ENTRY, id: "test_hive_two" } };
    let s = arena(unit("balor", "pc", squareCell(0, 5)), unit("goblin", "npc", squareCell(5, 0)), drone("D", { deployer: "balor", side: "pc", pos: squareCell(6, 0) }), drone("E", { deployer: "balor", side: "pc", pos: squareCell(5, 1), entryId: "test_hive_two" }));
    const go = (st: EncounterState, command: Parameters<typeof refereeCommand>[1]) => refereeCommand(st, command, { ...CTX, overlay }).finalState;
    s = go(go(s, { type: "activate_unit", actorId: "gm", combatantId: "balor" }), { type: "end_turn", actorId: "gm", combatantId: "balor" });
    s = go(s, { type: "activate_unit", actorId: "gm", combatantId: "goblin" });
    expect(hp(s, "goblin")).toBe(18);
  });
});

describe("arrive", () => {
  test("a landing field acts on every character in it, both sides, and not on the drone itself", () => {
    const s = arena(unit("balor", "pc", squareCell(5, 0)), unit("goblin", "npc", squareCell(7, 0)), unit("far", "npc", squareCell(12, 0)), drone("D", { deployer: "balor", side: "pc", pos: squareCell(6, 0), entryId: MARKER }));
    const exec = createScratchExecutor(s);
    auraArrivalInto(exec, CTX, "D");
    const marked = Object.values(exec.state.combatants).filter((c) => c.statuses.some((st) => st.name === "Marked")).map((c) => c.id);
    expect(marked.sort()).toEqual(["balor", "goblin"]);
  });

  test("Hive's clause names no arrive moment, so a landing field deals nothing", () => {
    const s = arena(unit("balor", "pc", squareCell(0, 5)), unit("goblin", "npc", squareCell(7, 0)), drone("D", { deployer: "balor", side: "pc", pos: squareCell(6, 0) }));
    const exec = createScratchExecutor(s);
    auraArrivalInto(exec, CTX, "D");
    expect(hp(exec.state, "goblin")).toBe(20);
  });
});

describe("authoring edges", () => {
  test("an on:\"aura\" clause without a moment is refused at the schema gate", () => {
    const bare = { id: "x", effects: [{ kind: "triggered", on: "aura", effect: [{ op: "add_heat", amount: 1 }] }] };
    expect(parseOverlayEntry(bare).success).toBe(false);
    expect(parseOverlayEntry(ENTRY).success).toBe(true);
  });

  test("reveal raises disclosure and never lowers it", () => {
    const s = arena({ ...unit("goblin", "npc", squareCell(5, 0)), disclosure: "loadout" });
    const at = (level: "class" | "full") => interpretEffect([{ op: "reveal", level, target: "target" }], { state: s, actors: { self: "goblin", target: "goblin" }, dice: scriptedDiceSource([]) }).steps;
    expect(at("full")).toEqual([{ op: "disclosure_set", target: "goblin", disclosure: "full", prev: "loadout" }]);
    expect(at("class")).toEqual([]);
  });
});
