/**
 * Entry test — `ms_technophile_2` (the Student-Class NHP, Technophile rank 2): "1/round, with the
 * assistance of your NHP, you may reroll any mech skill check or save. You must keep the new result,
 * even if it's worse."
 *
 * A Mesmer Beacon forces a Systems save on B, who carries the NHP: a fail asks B keep-or-reroll, and
 * a reroll's new result stands (a pass leaves B free) and spends the round's use. Once the round's
 * use is spent nothing is asked. Without the system nothing is asked. The wrong carriers fail: a
 * `pilotEffectIds` injection, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, resourceCapKey, squareCell, type EncounterState } from "@lancer-vtt/domain";
import { diceInputSource, rerollPromptId, resolveActivate, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_technophile_2";
const BEACON = "ms_mesmer_charges";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), [BEACON]: loadEntry(BEACON) };
const PROMPT = rerollPromptId({ source: "ms_technophile_2", roller: "B", stat: "systems" });

/** A throws the beacon (save target 12) at B, who carries the NHP unless `bare`. */
function field(opts: { bare?: boolean; spent?: boolean } = {}): EncounterState {
  const a = combatant("A", { pos: squareCell(0, 0), equippedSystems: [{ id: BEACON, instanceId: "system:0", name: "Mesmer Charges" }] });
  const b = combatant("B", { allegiance: "npc", pos: squareCell(3, 0), ...(opts.bare ? {} : { equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Student-Class NHP" }] }), ...(opts.spent ? { resources: { [resourceCapKey(ENTITY_ID)]: 1 } } : {}) });
  const s = arena({ ...a, base: { ...a.base, saveTarget: 12 } }, b);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}
const beacon = (args: { state: EncounterState; dice: number[]; choices?: Record<string, string>; overlay?: Record<string, OverlayEntry> }) =>
  resolveActivate({ state: args.state, intent: { type: "request_activate", actor: "A", action: `${BEACON}:0`, target: "B", ...(args.choices ? { choices: args.choices } : {}) }, input: diceInputSource(scriptedDiceSource(args.dice)), effects: { overlay: args.overlay ?? OVERLAY, interactive: true } });
const after = (state: EncounterState, r: ReturnType<typeof beacon>) => {
  if (r.kind !== "resolved") throw new Error(r.kind);
  return unwrap(applyEncounter(state, r.command)).state;
};
const mesmerized = (s: EncounterState) => s.combatants.B!.statuses.some((x) => x.name === "Mesmerized");

describe("ms_technophile_2 — 1/round, reroll a failed save; the new roll stands", () => {
  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: field(), combatantId: "B", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("B", { pilotEffectIds: [ENTITY_ID] })), combatantId: "B", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("a failed Systems save asks B keep-or-reroll", () => {
    const r = beacon({ state: field(), dice: [1] });
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe(PROMPT);
    expect(r.who).toBe("B");
  });

  test("reroll: the 20 stands (no Mesmerized) and the round's use is spent; keep: Mesmerized", () => {
    const rerolled = after(field(), beacon({ state: field(), dice: [1, 20], choices: { [PROMPT]: "reroll" } }));
    expect(mesmerized(rerolled)).toBe(false);
    expect(rerolled.combatants.B!.current.resources?.[resourceCapKey(ENTITY_ID)]).toBe(1);
    expect(mesmerized(after(field(), beacon({ state: field(), dice: [1], choices: { [PROMPT]: "keep" } })))).toBe(true);
  });

  test("the round's use spent, no system, or the entity out of the overlay: nothing is asked", () => {
    expect(mesmerized(after(field({ spent: true }), beacon({ state: field({ spent: true }), dice: [1] })))).toBe(true);
    expect(mesmerized(after(field({ bare: true }), beacon({ state: field({ bare: true }), dice: [1] })))).toBe(true);
    expect(mesmerized(after(field(), beacon({ state: field(), dice: [1], overlay: { ...OVERLAY, [ENTITY_ID]: { id: ENTITY_ID, effects: [] } } })))).toBe(true);
  });
});
