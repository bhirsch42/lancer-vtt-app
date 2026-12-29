/**
 * Entry test — `ms_forge_clamps` (Long Rim): "You sink the jaws of your clamp into an adjacent object
 * or piece of terrain of Size 1 or larger. You become Immobilized but gain Immunity to Knockback and
 * Prone. This effect ends if the thing you're clamped onto is destroyed or if you release the clamp
 * as a protocol."
 *
 * Clamping leaves B Forge Clamped and Immobilized; a Ram that takes its push then neither knocks B
 * Prone nor moves it, where the same Ram on an unclamped B does both. Release clamp takes both
 * statuses off. The wrong carriers fail: a `pilotEffectIds` injection, and the entity out of the
 * overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState } from "@lancer-vtt/domain";
import { diceInputSource, resolve, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_forge_clamps";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), "Forge Clamped": loadEntry("Forge Clamped") };

/** A at (0,0) and B, the clamps carrier, adjacent at (1,0); B on its turn. */
function field(): EncounterState {
  const s = arena(combatant("A", { allegiance: "npc", pos: squareCell(0, 0) }), combatant("B", { pos: squareCell(1, 0), evasion: 5, equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Forge Clamps" }] }));
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "B" })).state;
}
const activate = (state: EncounterState, action: string, overlay = OVERLAY) => {
  const r = resolveActivate({ state, intent: { type: "request_activate", actor: "B", action }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(r.kind);
  return unwrap(applyEncounter(state, r.command)).state;
};
/** A Rams B and takes the push. */
const ram = (state: EncounterState) => {
  const r = resolve({ state, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "act_ram", accuracy: 0, choices: { ram_push: "push", "brace:B": "decline" } }, input: diceInputSource(scriptedDiceSource([15])), actorId: "A", effects: { overlay: OVERLAY } });
  if (r.kind !== "resolved") throw new Error(r.kind);
  return unwrap(applyEncounter(state, r.command)).state;
};
const names = (s: EncounterState) => s.combatants.B!.statuses.map((x) => x.name).sort();

describe("ms_forge_clamps — clamp in: Immobilized, no Knockback, no Prone", () => {
  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: field(), combatantId: "B", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("B", { pilotEffectIds: [ENTITY_ID] })), combatantId: "B", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("clamping leaves B Forge Clamped and Immobilized", () => {
    expect(names(activate(field(), `${ENTITY_ID}:0`))).toEqual(["Forge Clamped", "Immobilized"]);
  });

  test("a Ram with its push leaves a clamped B in place and standing; an unclamped B is pushed and Prone", () => {
    const clamped = ram(activate(field(), `${ENTITY_ID}:0`));
    expect(clamped.combatants.B!.pos).toEqual(squareCell(1, 0));
    expect(names(clamped)).toEqual(["Forge Clamped", "Immobilized"]);
    const free = ram(field());
    expect(free.combatants.B!.pos).toEqual(squareCell(2, 0));
    expect(names(free)).toEqual(["Prone"]);
  });

  test("Release clamp takes both off", () => {
    expect(names(activate(activate(field(), `${ENTITY_ID}:0`), "Forge Clamped#Release clamp"))).toEqual([]);
  });

  test("CONTROL — the entity out of the overlay refuses the clamp", () => {
    expect(() => activate(field(), `${ENTITY_ID}:0`, SEED_OVERLAY)).toThrow(ResolveError);
  });
});
