/**
 * Entry test — `mw_unraveler`: "If an attack from this weapon would not deal enough damage to
 * destroy its target or cause it to take at least 1 structure damage, it instead only deals
 * RELIABLE 2 damage, even on a hit."
 *
 * A hits B (20 HP, 4 Structure) for 2d6 = 12: not enough to take a Structure, so B takes 2. At 10
 * HP the same 12 takes a Structure and lands whole (B ends at 18 on its next Structure). A miss still
 * deals the frozen Reliable 2. The wrong carrier, the entity out of the overlay, deals the 12.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_unraveler";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const UNRAVELER: WeaponProfile = { id: ENTITY_ID, name: "Unraveler", damage: { count: 2, sides: 6, bonus: 0, type: "energy" }, ap: false, overkill: false, reliable: 2, tags: [{ id: "tg_reliable", val: 2 }] };
const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: ENTITY_ID, accuracy: 0 };

/** A fires at B (`hp` of 20, 4 Structure); B's HP and Structure after. `d20` 15 hits, 1 misses; the 2d6 roll 6 and 6. */
function fire(args: { hp: number; d20: number; overlay?: Record<string, OverlayEntry> }): { hp: number; structure: number | undefined } {
  const b = combatant("B", { allegiance: "npc", hp: args.hp });
  const state = arena(combatant("A", { weapons: [UNRAVELER] }), { ...b, base: { ...b.base, maxStructure: 4 }, current: { ...b.current, structure: 4 } });
  const r = resolvedOrThrow(resolve({ state, intent: ATTACK, input: diceInputSource(scriptedDiceSource([args.d20, 6, 6, 6])), actorId: "authority", effects: { overlay: args.overlay ?? OVERLAY } }));
  const after: EncounterState = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "authority", steps: r.steps })).state;
  return { hp: after.combatants.B!.current.hp, structure: after.combatants.B!.current.structure };
}

describe("mw_unraveler — a hit that takes no Structure deals only Reliable 2", () => {
  test("12 against 20 HP takes no Structure: B takes 2", () => {
    expect(fire({ hp: 20, d20: 15 })).toEqual({ hp: 18, structure: 4 });
  });

  test("12 against 10 HP takes a Structure: the hit lands whole", () => {
    expect(fire({ hp: 10, d20: 15 })).toEqual({ hp: 18, structure: 3 });
  });

  test("a miss deals the frozen Reliable 2", () => {
    expect(fire({ hp: 20, d20: 1 })).toEqual({ hp: 18, structure: 4 });
  });

  test("with the entity out of the overlay, the hit deals its 12", () => {
    expect(fire({ hp: 20, d20: 15, overlay: SEED_OVERLAY })).toEqual({ hp: 8, structure: 4 });
  });
});

describe("mw_unraveler — a Brace taken against the discarded hit stays taken (ll1-readiness 2.8)", () => {
  /** A fires at mech B (20 HP), which answers the hit's Brace offer with `answer`. */
  function braced(answer: "brace" | "decline") {
    const b = combatant("B", { allegiance: "npc", kind: "mech" });
    const state = unwrap(applyEncounter(arena(combatant("A", { weapons: [UNRAVELER] }), { ...b, base: { ...b.base, maxStructure: 4 }, current: { ...b.current, structure: 4 } }), { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    const r = resolvedOrThrow(resolve({ state, intent: { ...ATTACK, choices: { "brace:B": answer } }, input: diceInputSource(scriptedDiceSource([15, 6, 6, 6])), actorId: "authority", effects: { overlay: OVERLAY } }));
    const after = unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "authority", steps: r.steps })).state.combatants.B!;
    return { hp: after.current.hp, braced: after.statuses.some((s) => s.name === "Braced"), spent: (r.reactionSpentBy ?? []).map((x) => x.combatantId) };
  }

  test("braced: the floor's Reliable 2 is resisted to 1, B is Braced, and B's reaction is spent", () => {
    expect(braced("brace")).toEqual({ hp: 19, braced: true, spent: ["B"] });
  });

  test("declined: B takes the full floor, isn't Braced, and spends nothing", () => {
    expect(braced("decline")).toEqual({ hp: 18, braced: false, spent: [] });
  });
});
