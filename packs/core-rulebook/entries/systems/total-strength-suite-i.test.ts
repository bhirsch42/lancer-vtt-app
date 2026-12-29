/**
 * Entry test — `ms_total_strength_suite_i` (Long Rim): "Your target must pass an Agility save or take
 * 1d6 kinetic damage and be knocked back 1 space directly away from you. After you take this action,
 * place a Size 1 piece of terrain that grants hard cover in a free space adjacent to your target,
 * even if they passed the save. The terrain has 10 HP and Evasion 5."
 *
 * A failed save: 1d6 kinetic, B pushed from (3,0) to (4,0), and the terrain asked for beside where B
 * landed. A pass: no damage, no push, the terrain beside (3,0). Either way the piece is a Size 1,
 * 10 HP hard-cover object. The action is no directed deploy, so it targets a unit. The wrong
 * carriers fail: a `pilotEffectIds` injection, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState } from "@lancer-vtt/domain";
import { deployObjectSitePromptId, diceInputSource, directedDeployRequirement, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_total_strength_suite_i";
const ACTION = `${ENTITY_ID}:0`;
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const SITE = deployObjectSitePromptId("total_strength_terrain", 0);

/** A, the carrier, at (0,0) on its turn; B at (3,0). */
function field(): EncounterState {
  const s = arena(combatant("A", { pos: squareCell(0, 0), equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Total Strength Suite I" }] }), combatant("B", { allegiance: "npc", pos: squareCell(3, 0) }));
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}
const hurl = (args: { dice: number[]; site?: string; overlay?: Record<string, OverlayEntry> }) =>
  resolveActivate({
    state: field(),
    intent: { type: "request_activate", actor: "A", action: ACTION, target: "B", ...(args.site ? { choices: { [SITE]: args.site } } : {}) },
    input: diceInputSource(scriptedDiceSource(args.dice)),
    effects: { overlay: args.overlay ?? OVERLAY, interactive: true },
  });
const after = (r: ReturnType<typeof hurl>) => {
  if (r.kind !== "resolved") throw new Error(r.kind);
  return unwrap(applyEncounter(field(), r.command)).state;
};
const terrain = (s: EncounterState) => Object.values(s.combatants).filter((c) => c.id.startsWith("A:total_strength_terrain"));

describe("ms_total_strength_suite_i — hurl the environment, leave hard cover", () => {
  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: field(), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("it is no directed deploy, so the row targets a unit and the room asks for no sites up front", () => {
    expect(directedDeployRequirement({ ownerId: "A", id: ACTION, overlay: OVERLAY, state: field() })).toBeUndefined();
  });

  test("a failed save: the terrain is asked for beside where the push left B", () => {
    const r = hurl({ dice: [1, 4] });
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe(SITE);
    expect(r.answerKind).toBe("cell");
    const ids = r.options.map((o) => o.id);
    expect(ids).toContain("5,0");
    expect(ids).toContain("3,0");
    expect(ids).not.toContain("4,0");
    expect(ids).not.toContain("2,0");
  });

  test("answered: 4 kinetic, B on (4,0), and a Size 1, 10 HP hard-cover object on the pick", () => {
    const s = after(hurl({ dice: [1, 4], site: "5,0" }));
    expect(20 - s.combatants.B!.current.hp).toBe(4);
    expect(s.combatants.B!.pos).toEqual(squareCell(4, 0));
    const [piece, ...rest] = terrain(s);
    expect(rest).toEqual([]);
    expect(piece!.pos).toEqual(squareCell(5, 0));
    expect(piece!.base).toMatchObject({ size: 1, maxHp: 10, evasion: 5 });
    expect(piece!.base.objectProfile?.cover).toBe("hard");
  });

  test("a passed save: no damage, no push, the terrain still goes beside B", () => {
    const s = after(hurl({ dice: [20], site: "2,0" }));
    expect(s.combatants.B!.current.hp).toBe(20);
    expect(s.combatants.B!.pos).toEqual(squareCell(3, 0));
    expect(terrain(s).map((c) => c.pos)).toEqual([squareCell(2, 0)]);
  });

  test("CONTROL — the entity out of the overlay refuses the throw", () => {
    expect(() => hurl({ dice: [1, 4], overlay: SEED_OVERLAY })).toThrow(ResolveError);
  });
});
