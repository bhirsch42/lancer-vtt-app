/**
 * Entry test — `ms_roller_directed_payload_charges`. The Roller Grenade row (`:0`): the thrower picks
 * a direction, and the first character the Line 10 roll comes on or beside makes an Agility save: a
 * fail takes 1d6+3 explosive and is pushed 3 away, a pass takes half and stays; a character the roll
 * reaches later is untouched.
 *
 * The Bouncing Mine row (`:1`), deployed from a
 * carrier with the system in `equippedSystems` and armed. Only a flying character sets it off (the
 * real proximity trigger): a ground character walking adjacent leaves it standing. Every character
 * in its Burst 1 makes a Systems save against 2d6 explosive: a fail takes it all, lands (no fall
 * damage) and is Grounded until the end of its next turn, so content can't make it fly; a pass
 * takes half and keeps flying. The wrong carriers fail: a `pilotEffectIds` injection, and the
 * entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { aimPromptId, diceInputSource, refereeCommand, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type LoadedOverlay } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";
import { deployArmedMine, planWarnings, turnAndWalk } from "../_helpers/mine-golden";

const ENTITY_ID = "ms_roller_directed_payload_charges";
const RBJJ = "ms_rapid_burst_jump_jet_system";

const deployer = (): Combatant => {
  const c = combatant("A", { pos: squareCell(0, 0), equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Roller Charges" }] });
  return { ...c, base: { ...c.base, saveTarget: 12 } };
};
const foe = (id: string, at: [number, number], opts: { systems?: number; flying?: boolean } = {}): Combatant => {
  const c = combatant(id, { allegiance: "npc", pos: squareCell(...at), statuses: opts.flying ? [{ name: "Flying", expiry: { kind: "until_removed" } }] : [] });
  return { ...c, base: { ...c.base, systems: opts.systems ?? 0 } };
};
const names = (s: EncounterState, id: string) => s.combatants[id]!.statuses.map((x) => x.name);

describe("ms_roller_directed_payload_charges — the Bouncing Mine", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), [RBJJ]: loadEntry(RBJJ) };

  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: arena(deployer()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("a flyer passing adjacent sets it off: a fail takes 2d6, lands and is Grounded; a pass takes half and keeps flying", () => {
    // The mine at (1,0). B flies in to (2,0); C, flying at (1,1), is in the Burst and passes.
    const start = arena(deployer(), foe("B", [2, 4], { flying: true }), foe("C", [1, 1], { flying: true, systems: 20 }));
    const { state, mineId } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: squareCell(1, 0), away: squareCell(0, 6), overlay });
    // The 2d6 (4, 3) once, then the saves in id order: B rolls 1 (fails 12), C rolls 1 + 20 (passes).
    const after = turnAndWalk({ state, mover: "B", to: squareCell(2, 0), overlay, dice: [4, 3, 1, 1] }).finalState;
    expect(after.combatants[mineId]).toBeUndefined();
    expect(20 - after.combatants.B!.current.hp).toBe(7);
    expect(names(after, "B")).toEqual(["Grounded"]);
    expect(after.combatants.B!.statuses[0]!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(20 - after.combatants.C!.current.hp).toBe(4);
    expect(names(after, "C")).toEqual(["Flying"]);
  });

  test("a ground character walking adjacent leaves it standing", () => {
    const start = arena(deployer(), foe("B", [2, 4]));
    const { state, mineId } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: squareCell(1, 0), away: squareCell(0, 6), overlay });
    const after = turnAndWalk({ state, mover: "B", to: squareCell(2, 0), overlay, dice: [] }).finalState;
    expect(after.combatants[mineId]).toBeDefined();
    expect(after.combatants.B!.current.hp).toBe(20);
  });

  test("Grounded: a Rapid Burst Jump Jet Boost doesn't make the character fly, and does once Grounded is gone", () => {
    const start = arena(deployer(), foe("B", [2, 4], { flying: true }));
    const { state } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: squareCell(1, 0), away: squareCell(0, 6), overlay });
    const landed = turnAndWalk({ state, mover: "B", to: squareCell(2, 0), overlay, dice: [4, 3, 1] }).finalState;
    const withJets = (s: EncounterState): EncounterState => ({ ...s, combatants: { ...s.combatants, B: { ...s.combatants.B!, base: { ...s.combatants.B!.base, equippedSystems: [{ id: RBJJ, instanceId: "system:0", name: "Jump Jets" }] } } } });
    const boost = (s: EncounterState) => refereeCommand(s, { type: "boost", actorId: "gm", combatantId: "B", choices: { "optIn:rapid_burst_jump_jet_fly": "true" } }, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    const grounded = boost(withJets(landed));
    expect(grounded.rejection).toBeUndefined();
    expect(names(grounded.finalState, "B")).toEqual(["Grounded"]);
    // The paired control: the same Boost with Grounded gone flies.
    const cleared = withJets({ ...landed, combatants: { ...landed.combatants, B: { ...landed.combatants.B!, statuses: [] } } });
    expect(names(boost(cleared).finalState, "B")).toEqual(["Flying"]);
  });

  test("CONTROL — the entity out of the overlay: the row is refused, and a mine already down runs no clause", () => {
    const start = arena(deployer(), foe("B", [2, 4], { flying: true }));
    expect(() => resolveActivate({ state: start, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:1`, sites: [squareCell(1, 0)] }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } })).toThrow(ResolveError);
    const { state } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: squareCell(1, 0), away: squareCell(0, 6), overlay });
    const plan = turnAndWalk({ state, mover: "B", to: squareCell(2, 0), overlay: SEED_OVERLAY, dice: [4, 3, 1] });
    expect(names(plan.finalState, "B")).toEqual(["Flying"]); // the damage lands; the landing and Grounded do not
    expect(planWarnings(plan).length).toBeGreaterThan(0);
  });
});

describe("ms_roller_directed_payload_charges — the Roller Grenade", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
  const agile = (id: string, at: [number, number], agility = 0): Combatant => {
    const c = foe(id, at);
    return { ...c, base: { ...c.base, agility } };
  };
  /** A at (0,0) rolls east. B at (4,1) is beside the roll at (3,0); C at (6,0) is on it, but later. */
  const field = () => arena(deployer(), agile("B", [4, 1]), agile("C", [6, 0]));
  const roll = (args: { dice: number[]; toward?: [number, number]; fx?: LoadedOverlay; state?: EncounterState; interactive?: boolean }) =>
    resolveActivate({
      state: args.state ?? field(),
      intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, ...(args.toward ? { toward: squareCell(...args.toward) } : {}) },
      input: diceInputSource(scriptedDiceSource(args.dice)),
      effects: { overlay: args.fx ?? overlay, ...(args.interactive ? { interactive: true } : {}) },
    });
  const after = (r: ReturnType<typeof roll>, state = field()) => {
    if (r.kind !== "resolved") throw new Error(r.kind);
    return unwrap(applyEncounter(state, r.command)).state;
  };

  test("unaimed and interactive, the thrower is asked for a direction", () => {
    const r = roll({ dice: [], interactive: true });
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe(aimPromptId("A"));
    expect(r.answerKind).toBe("direction");
    expect(r.who).toBe("A");
  });

  test("the first character beside the roll fails its save: 1d6+3 explosive and pushed 3 away; the later one is untouched", () => {
    // B's Agility save rolls 1 (fails 12), then the 1d6 rolls 4: 7 damage.
    const s = after(roll({ dice: [1, 4], toward: [10, 0] }));
    expect(20 - s.combatants.B!.current.hp).toBe(7);
    expect(s.combatants.B!.pos).toEqual(squareCell(7, 1)); // 3 away from A
    expect(s.combatants.C!.current.hp).toBe(20);
  });

  test("a pass takes half and is not pushed", () => {
    const s = after(roll({ dice: [20, 4], toward: [10, 0] }));
    expect(20 - s.combatants.B!.current.hp).toBe(4);
    expect(s.combatants.B!.pos).toEqual(squareCell(4, 1));
  });

  test("rolled the other way, the roll finds no one", () => {
    const s = after(roll({ dice: [1, 4], toward: [0, 10] }));
    expect(s.combatants.B!.current.hp).toBe(20);
    expect(s.combatants.C!.current.hp).toBe(20);
  });

  test("CONTROL — the entity out of the overlay refuses the roll", () => {
    expect(() => roll({ dice: [1, 4], toward: [10, 0], fx: SEED_OVERLAY })).toThrow(ResolveError);
  });
});
