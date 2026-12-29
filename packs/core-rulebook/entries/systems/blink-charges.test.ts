/**
 * Entry test — `ms_blink_charges` (Long Rim). The Blink Mine row (`:1`), deployed from a carrier
 * with the system in `equippedSystems`, armed, and set off by a character walking adjacent to it
 * (the real proximity trigger through `refereeMove`): the deployer is asked for a space within 5
 * of the mine, the walker is teleported there, and a failed Engineering save also Jams it until
 * the end of its next turn. A bystander in the Burst is untouched. The Warp Grenade row (`:0`):
 * the thrower picks a character in the Blast 3 and a free space in it; a hostile target saves
 * first, an ally does not. The wrong carriers fail: a `pilotEffectIds` injection, and the entity
 * out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { diceInputSource, refereeCommand, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, teleportPromptId, verifyEntryCarrier, type LoadedOverlay } from "@lancer-vtt/rules";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";
import { deployArmedMine, turnAndWalk } from "../_helpers/mine-golden";

const ENTITY_ID = "ms_blink_charges";

/** The deployer, with a frozen save target of 12 (the DC its saves roll against). */
const deployer = (): Combatant => {
  const c = combatant("A", { pos: squareCell(0, 0), equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Blink Charges" }] });
  return { ...c, base: { ...c.base, saveTarget: 12 } };
};
const unit = (id: string, at: [number, number], opts: { engineering?: number; allegiance?: "pc" | "npc" } = {}): Combatant => {
  const c = combatant(id, { allegiance: opts.allegiance ?? "npc", pos: squareCell(at[0], at[1]) });
  return { ...c, base: { ...c.base, engineering: opts.engineering ?? 0 } };
};
const names = (s: EncounterState, id: string) => s.combatants[id]!.statuses.map((x) => x.name);

describe("ms_blink_charges — the Blink Mine", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
  const MINE = squareCell(1, 0);
  /** The mine at (1,0), armed; B walks to (2,0), adjacent. C stands at (1,1), also adjacent. */
  function armed(): EncounterState {
    const start = arena(deployer(), unit("B", [4, 0]), unit("C", [1, 1], { engineering: 20 }));
    return deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: MINE, away: squareCell(0, 6), overlay }).state;
  }

  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: arena(deployer()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("walking adjacent asks the deployer for a space within 5 of the mine", () => {
    const plan = turnAndWalk({ state: armed(), mover: "B", to: squareCell(2, 0), overlay, dice: [1] });
    const ask = plan.needsDecision!;
    expect(ask.promptId).toBe(teleportPromptId("B"));
    expect(ask.who).toBe("A");
    expect(ask.answerKind).toBe("cell");
    const ids = ask.options.map((o) => o.id);
    expect(ids).toContain("6,0");
    expect(ids).toContain("1,5");
    expect(ids).not.toContain("7,0");
    expect(ids).not.toContain("1,1"); // C stands there
  });

  test("a failed Engineering save: teleported to the deployer's pick and Jammed until the end of its next turn; C, also adjacent, is untouched", () => {
    const after = turnAndWalk({ state: armed(), mover: "B", to: squareCell(2, 0), overlay, dice: [1], choices: { [teleportPromptId("B")]: "5,3" } }).finalState;
    expect(after.combatants.B!.pos).toEqual(squareCell(5, 3));
    expect(after.combatants.B!.statuses.find((s) => s.name === "Jammed")!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(after.combatants.C!.pos).toEqual(squareCell(1, 1));
    expect(names(after, "C")).toEqual([]);
  });

  test("a passed save still teleports, but does not Jam", () => {
    const after = turnAndWalk({ state: armed(), mover: "B", to: squareCell(2, 0), overlay, dice: [20], choices: { [teleportPromptId("B")]: "5,3" } }).finalState;
    expect(after.combatants.B!.pos).toEqual(squareCell(5, 3));
    expect(names(after, "B")).not.toContain("Jammed");
  });

  test("CONTROL — the entity out of the overlay: the row is refused, and a mine already down runs no clause", () => {
    const start = arena(deployer(), unit("B", [4, 0]));
    expect(() => resolveActivate({ state: start, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:1`, sites: [MINE] }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay: SEED_OVERLAY } })).toThrow(ResolveError);
    const { state } = deployArmedMine({ state: start, actor: "A", action: `${ENTITY_ID}:1`, site: MINE, away: squareCell(0, 6), overlay });
    const plan = turnAndWalk({ state, mover: "B", to: squareCell(2, 0), overlay: SEED_OVERLAY, dice: [1] });
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants.B!.pos).toEqual(squareCell(2, 0));
    expect(names(plan.finalState, "B")).not.toContain("Jammed");
  });
});

describe("ms_blink_charges — the Warp Grenade", () => {
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
  const SITE = squareCell(4, 0);
  /** A acting; hostile B and allied D inside the Blast 3 around (4,0). */
  function acting(fx: LoadedOverlay = overlay): EncounterState {
    const s = arena(deployer(), unit("B", [5, 0]), unit("D", [3, 1], { allegiance: "pc" }));
    return refereeCommand(s, { type: "activate_unit", actorId: "gm", combatantId: "A" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: fx }).finalState;
  }
  const throwAt = (args: { pick: string; to?: string; dice: number[]; fx?: LoadedOverlay; interactive?: boolean }) => {
    const intent: RequestActivate = {
      type: "request_activate",
      actor: "A",
      action: `${ENTITY_ID}:0`,
      site: SITE,
      choices: { warp_grenade: args.pick, ...(args.to !== undefined ? { [teleportPromptId(args.pick)]: args.to } : {}) },
    };
    return resolveActivate({ state: acting(args.fx), intent, input: diceInputSource(scriptedDiceSource(args.dice)), effects: { overlay: args.fx ?? overlay, ...(args.interactive ? { interactive: true } : {}) } });
  };
  const land = (r: ReturnType<typeof throwAt>, id: string) => {
    if (r.kind !== "resolved") throw new Error(r.kind);
    return unwrap(applyEncounter(acting(), r.command)).state.combatants[id]!.pos;
  };

  test("the thrower is asked for a free space inside the Blast 3", () => {
    const r = throwAt({ pick: "B", dice: [1], interactive: true });
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe(teleportPromptId("B"));
    const ids = r.options.map((o) => o.id);
    expect(ids).toContain("7,0");
    expect(ids).toContain("1,0");
    expect(ids).not.toContain("8,0");
  });

  test("a hostile target that fails its Engineering save is teleported; one that passes stays", () => {
    expect(land(throwAt({ pick: "B", to: "4,3", dice: [1] }), "B")).toEqual(squareCell(4, 3));
    expect(land(throwAt({ pick: "B", to: "4,3", dice: [20] }), "B")).toEqual(squareCell(5, 0));
  });

  test("an ally is teleported without a save", () => {
    expect(land(throwAt({ pick: "D", to: "2,2", dice: [] }), "D")).toEqual(squareCell(2, 2));
  });

  test("CONTROL — the entity out of the overlay refuses the throw", () => {
    expect(() => throwAt({ pick: "B", to: "4,3", dice: [1], fx: SEED_OVERLAY })).toThrow(ResolveError);
  });
});
