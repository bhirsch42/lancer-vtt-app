/**
 * Entry test — `ms_grounding_charges`. The Gravity Grenade row (`:0`): a failed Agility save is
 * Slowed until the end of a full turn of the target's own without a voluntary move.
 * The Grounding Mine row (`:1`). The mine never goes off by
 * proximity; its deployer blows it with the real Detonate Mine intent (`refereeDeployAction`),
 * which asks which single character within range 5 it catches. That character makes a Hull save
 * against the deployer's save target: a fail lands it if it flies (no fall damage), pulls it toward
 * the mine as far as the walk gets, and knocks it Prone; a pass leaves it as it was. The wrong
 * carriers fail: a `pilotEffectIds` injection, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type EncounterState, type SpawnObjectStep } from "@lancer-vtt/domain";
import { diceInputSource, refereeCommand, refereeDeployAction, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type LoadedOverlay } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";
import { deployArmedMine, turnAndWalk, walkInto } from "../_helpers/mine-golden";

const ENTITY_ID = "ms_grounding_charges";
const SYSTEMS = [{ id: ENTITY_ID, instanceId: "system:0", name: "Grounding Charges" }];

const deployer = (): Combatant => {
  const c = combatant("A", { pos: squareCell(0, 0), equippedSystems: SYSTEMS });
  return { ...c, base: { ...c.base, saveTarget: 12 } };
};
const flyer = (id: string, at: [number, number]): Combatant => combatant(id, { allegiance: "npc", pos: squareCell(...at), statuses: [{ name: "Flying", expiry: { kind: "until_removed" } }] });
const names = (s: EncounterState, id: string) => s.combatants[id]!.statuses.map((x) => x.name);

describe("ms_grounding_charges — the Grounding Mine", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
  const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay };

  /** A's turn: the mine goes down at (1,0). */
  function deployed(...others: Combatant[]): { state: EncounterState; mineId: string } {
    let state = refereeCommand(arena(deployer(), ...others), { type: "activate_unit", actorId: "gm", combatantId: "A" }, ctx).finalState;
    const r = resolvedOrThrow(resolveActivate({ state, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:1`, sites: [squareCell(1, 0)] }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } }));
    state = unwrap(applyEncounter(state, r.command)).state;
    const mine = r.steps.find((s): s is SpawnObjectStep => s.op === "spawn_object")!.combatant;
    expect(mine.mineProfile).toMatchObject({ trigger: "remote", singleTarget: true, burstRadius: 5, saveAxis: "hull", clauses: true });
    return { state, mineId: mine.id };
  }
  const detonate = (state: EncounterState, mineId: string, args: { dice: number[]; choices?: Record<string, string> }) =>
    refereeDeployAction(state, { type: "request_detonate_mine", actor: "A", target: mineId, ...(args.choices ? { choices: args.choices } : {}) }, { actorId: "gm", dice: scriptedDiceSource(args.dice), overlay });

  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: arena(deployer()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("Detonate Mine asks which character within range 5 it catches; a failed Hull save lands, pulls and knocks it Prone", () => {
    const { state, mineId } = deployed(flyer("B", [1, 4]), combatant("C", { allegiance: "npc", pos: squareCell(4, 0) }), combatant("FAR", { allegiance: "npc", pos: squareCell(1, 8) }));
    const asked = detonate(state, mineId, { dice: [] });
    expect(asked.needsDecision?.answerKind).toBe("combatant");
    expect(asked.needsDecision?.options.map((o) => o.id)).toEqual(["A", "B", "C"]); // FAR is 8 away
    const plan = detonate(state, mineId, { dice: [1], choices: { [asked.needsDecision!.promptId]: "B" } });
    expect(plan.rejection).toBeUndefined();
    const after = plan.finalState;
    expect(after.combatants[mineId]).toBeUndefined();
    expect(names(after, "B")).toEqual(["Prone"]); // landed, then Prone
    expect(after.combatants.B!.pos).toEqual(squareCell(1, 0)); // pulled 4 onto the spent mine's own space, as far as possible
    expect(after.combatants.B!.current.hp).toBe(20); // the landing counts as a fall without damage
    expect(names(after, "C")).toEqual([]);
    expect(after.combatants.C!.pos).toEqual(squareCell(4, 0));
  });

  test("a passed Hull save leaves the caught character as it was", () => {
    const { state, mineId } = deployed(flyer("B", [1, 4]));
    const after = detonate(state, mineId, { dice: [20], choices: { [`mine_target:${mineId}`]: "B" } }).finalState;
    expect(names(after, "B")).toEqual(["Flying"]);
    expect(after.combatants.B!.pos).toEqual(squareCell(1, 4));
  });

  test("it never goes off by proximity: a character walking adjacent to the armed mine leaves it standing", () => {
    const start = arena(deployer(), combatant("B", { allegiance: "npc", pos: squareCell(3, 3) }));
    const { state, mineId } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: squareCell(1, 0), away: squareCell(0, 3), overlay });
    const after = turnAndWalk({ state, mover: "B", to: squareCell(2, 0), overlay, dice: [1] }).finalState;
    expect(after.combatants[mineId]).toBeDefined();
    expect(names(after, "B")).toEqual([]);
  });

  test("CONTROL — the entity out of the overlay: the row is refused, and a detonation runs no clause", () => {
    expect(() => resolveActivate({ state: arena(deployer()), intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:1`, sites: [squareCell(1, 0)] }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } })).toThrow(ResolveError);
    const { state, mineId } = deployed(flyer("B", [1, 4]));
    const after = refereeDeployAction(state, { type: "request_detonate_mine", actor: "A", target: mineId, choices: { [`mine_target:${mineId}`]: "B" } }, { actorId: "gm", dice: scriptedDiceSource([1]), overlay: SEED_OVERLAY }).finalState;
    expect(names(after, "B")).toEqual(["Flying"]);
  });
});

describe("ms_grounding_charges — the Gravity Grenade", () => {
  const GRAVITY = "Gravity Grenade";
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), [GRAVITY]: loadEntry(GRAVITY) };
  const run = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]) => {
    const plan = refereeCommand(state, command, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };
  const nextRound = (state: EncounterState) => run(state, { type: "end_round", actorId: "gm" });
  const turn = (state: EncounterState, id: string) => run(state, { type: "activate_unit", actorId: "gm", combatantId: id });
  const endTurn = (state: EncounterState, id: string) => run(state, { type: "end_turn", actorId: "gm", combatantId: id });
  /** A throws the grenade at B (Agility save, d20 `face`) on A's turn, and ends it. */
  function thrown(face: number, fx: LoadedOverlay = overlay): EncounterState {
    const state = turn(arena(deployer(), combatant("B", { allegiance: "npc", pos: squareCell(4, 0) })), "A");
    const r = resolveActivate({ state, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, target: "B" }, input: diceInputSource(scriptedDiceSource([face])), effects: { overlay: fx } });
    if (r.kind !== "resolved") throw new Error(r.kind);
    return endTurn(unwrap(applyEncounter(state, r.command)).state, "A");
  }

  test("a failed Agility save: Slowed until a turn of B's own in which it does not move", () => {
    let s = thrown(1);
    expect(names(s, "B")).toEqual(["Slowed", GRAVITY]);
    // B moves on its turn: still Slowed after it.
    s = turn(s, "B");
    s = walkInto({ state: s, mover: "B", to: squareCell(5, 0), overlay, dice: [] }).finalState;
    s = endTurn(s, "B");
    expect(names(s, "B")).toEqual(["Slowed", GRAVITY]);
    // Next round, B holds still for a whole turn: both lift at its end.
    s = endTurn(turn(endTurn(turn(nextRound(s), "A"), "A"), "B"), "B");
    expect(names(s, "B")).toEqual([]);
  });

  test("a passed save leaves B as it was", () => {
    expect(names(thrown(20), "B")).toEqual([]);
  });

  test("CONTROL — the entity out of the overlay refuses the throw", () => {
    expect(() => thrown(1, SEED_OVERLAY)).toThrow(ResolveError);
  });
});
