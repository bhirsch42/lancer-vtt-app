/**
 * Entry test — `ms_reactive_weave`: "When you Brace, you become Invisible until the end of your next
 * turn and may immediately move spaces equal to your Speed."
 *
 * A hit on a mech carrying the system in `equippedSystems`: bracing asks the bracer where to move
 * (spaces a Speed 3 move reaches), then leaves it Braced, Invisible until the end of its next turn
 * and moved. The wrong carriers fail: declining the Brace, a `pilotEffectIds` injection, and the
 * entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, moveSpacesPromptId, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_reactive_weave";
const RIFLE: WeaponProfile = { id: "mw_rifle", name: "Rifle", type: "Rifle", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };

/**
 * A, mid-turn, shoots B (a Speed 3 hostile mech carrying the weave) at (5,0). Brace is offered only
 * to a mech, and only on someone's turn.
 */
function fixture(): EncounterState {
  const b = combatant("B", { kind: "mech", allegiance: "npc", pos: squareCell(5, 0), evasion: 5, speed: 3, equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Reactive Weave" }] });
  const s = arena(combatant("A", { pos: squareCell(0, 0), weapons: [RIFLE], attackBonus: 2 }), b);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

function attack(args: { choices: Record<string, string>; overlay?: Record<string, OverlayEntry> }) {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RIFLE.id, accuracy: 0, choices: args.choices };
  return resolve({ state: fixture(), intent, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "A", effects: { overlay: args.overlay ?? { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) }, interactive: true } });
}
const after = (r: ReturnType<typeof attack>) => {
  if (r.kind !== "resolved") throw new Error(r.kind);
  return unwrap(applyEncounter(fixture(), r.command)).state;
};
const names = (s: EncounterState) => s.combatants.B!.statuses.map((x) => x.name).sort();

describe("ms_reactive_weave — Brace turns Invisible and moves Speed", () => {
  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: fixture(), combatantId: "B", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("B", { pilotEffectIds: [ENTITY_ID] })), combatantId: "B", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("bracing asks B where to move: spaces a Speed 3 move reaches, and its own", () => {
    const r = attack({ choices: { "brace:B": "brace" } });
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe(moveSpacesPromptId("B"));
    expect(r.who).toBe("B");
    const ids = r.options.map((o) => o.id);
    expect(ids).toContain("5,0");
    expect(ids).toContain("8,0");
    expect(ids).not.toContain("9,0");
  });

  test("answered: B is Braced, Invisible until the end of its next turn, and moved", () => {
    const s = after(attack({ choices: { "brace:B": "brace", [moveSpacesPromptId("B")]: "7,2" } }));
    expect(names(s)).toEqual(["Braced", "Invisible"]);
    expect(s.combatants.B!.statuses.find((x) => x.name === "Invisible")!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(s.combatants.B!.pos).toEqual(squareCell(7, 2));
  });

  test("declining the Brace does neither", () => {
    const s = after(attack({ choices: { "brace:B": "decline" } }));
    expect(names(s)).toEqual([]);
    expect(s.combatants.B!.pos).toEqual(squareCell(5, 0));
  });

  test("CONTROL — the entity out of the overlay: Braced only, no prompt, no move", () => {
    const s = after(attack({ choices: { "brace:B": "brace" }, overlay: SEED_OVERLAY }));
    expect(names(s)).toEqual(["Braced"]);
    expect(s.combatants.B!.pos).toEqual(squareCell(5, 0));
  });
});
