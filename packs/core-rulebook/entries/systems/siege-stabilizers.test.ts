/**
 * Entry test — `ms_siege_stabilizers`: "Your mech's stabilizers extend (or retract). While they are
 * extended, your ranged attacks gain +5 range, but you become Immobilized, can't make melee attacks,
 * and can't make ranged attacks against or centered on characters, objects, or spaces within range 5."
 *
 * Through the room's attack gates (`refereeIntent`): extended, a Range 10 rifle reaches a target 12
 * away and is refused one 4 away, and a knife and a Ram are refused; retracted, the same 12-away shot
 * is out of range and the knife swings. The toggle plants and lifts Immobilized. The wrong carriers
 * fail: a `pilotEffectIds` injection, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, refereeIntent, resolveActivate, ResolveError, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_siege_stabilizers";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), "Siege Stabilizers": loadEntry("Siege Stabilizers") };
const RIFLE: WeaponProfile = { id: "mw_rifle", name: "Rifle", type: "Rifle", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };
const KNIFE: WeaponProfile = { id: "mw_knife", name: "Knife", type: "Melee", mount: "Auxiliary", damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };

/** A (both weapons) at (0,0) on its turn; FAR at (12,0), NEAR at (4,0), ADJ at (0,1). */
function field(): EncounterState {
  const s = arena(
    combatant("A", { pos: squareCell(0, 0), weapons: [RIFLE, KNIFE], equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: "Siege Stabilizers" }] }),
    combatant("FAR", { allegiance: "npc", pos: squareCell(12, 0) }),
    combatant("NEAR", { allegiance: "npc", pos: squareCell(4, 0) }),
    combatant("ADJ", { allegiance: "npc", pos: squareCell(0, 1) }),
  );
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}
const toggle = (state: EncounterState, overlay = OVERLAY) => {
  const r = resolveActivate({ state, intent: { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0` }, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(r.kind);
  return unwrap(applyEncounter(state, r.command)).state;
};
/** The room's refusal of A attacking `target` with `weapon`, or "" when the gates pass. */
const refusal = (state: EncounterState, target: string, weapon: string) => {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: target }, weapon, accuracy: 0 };
  return refereeIntent(state, intent, { actorId: "gm", dice: scriptedDiceSource(Array.from({ length: 8 }, () => 3)), overlay: OVERLAY, checkpointConsumers: [] }).rejection?.message ?? "";
};
const names = (s: EncounterState) => s.combatants.A!.statuses.map((x) => x.name).sort();

describe("ms_siege_stabilizers — extended: +5 range, nothing within 5, no melee", () => {
  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: field(), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("the toggle extends (marker and Immobilized) and retracts (both off)", () => {
    const out = toggle(field());
    expect(names(out)).toEqual(["Immobilized", "Siege Stabilizers"]);
    expect(names(toggle(out))).toEqual([]);
  });

  test("extended: the rifle reaches 12 away, is refused 4 away, and the knife and a Ram are refused", () => {
    const out = toggle(field());
    expect(refusal(out, "FAR", RIFLE.id)).toBe("");
    expect(refusal(out, "NEAR", RIFLE.id)).toContain("can't make ranged attacks within range 5");
    expect(refusal(out, "ADJ", KNIFE.id)).toContain("can't make melee attacks");
    expect(refusal(out, "ADJ", "act_ram")).toContain("can't make melee attacks");
  });

  test("retracted (or never extended): 12 away is out of the rifle's reach, and the knife swings", () => {
    const back = toggle(toggle(field()));
    expect(refusal(back, "FAR", RIFLE.id)).toContain("outside A's weapon reach (10)");
    expect(refusal(back, "NEAR", RIFLE.id)).toBe("");
    expect(refusal(field(), "ADJ", KNIFE.id)).toBe("");
  });

  test("CONTROL — the entity out of the overlay refuses the toggle", () => {
    expect(() => toggle(field(), SEED_OVERLAY)).toThrow(ResolveError);
  });
});
