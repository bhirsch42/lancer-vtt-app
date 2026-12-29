/**
 * Entry test — `ms_synthetic_muscle_netting`: "You may Ram targets larger than you … When you Grapple
 * or Ram opponents of the same Size or smaller, you count as at least one Size larger."
 *
 * Through the room's gates, a Size 1 carrier may Ram a Size 2 target, which the same mech without the
 * system is refused, and that Ram knocks a Size 2 Heavy Frame Prone and pushes it. A Grapple hit on a
 * same-Size target leaves the carrier dominant with nothing to contest; on a larger target the pair
 * counts as the same Size (no one drags, either may contest). The wrong carriers fail: a
 * `pilotEffectIds` injection, and the entity out of the overlay. (`ll1-readiness` 2.6.)
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, grappleDominantOf, hasStatus, squareCell, type EncounterState } from "@lancer-vtt/domain";
import { checkGrappleContestLegality, diceInputSource, grappleReleaseSteps, refereeIntent, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_synthetic_muscle_netting";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const NETTING = [{ id: ENTITY_ID, instanceId: "system:0", name: "Synthetic Muscle Netting" }];

/** A (Size 1, the carrier unless `bare`) at (0,0) on its turn; B (Size `size`) adjacent at (1,0). */
function field(size: number, bare = false): EncounterState {
  const s = arena(combatant("A", { pos: squareCell(0, 0), ...(bare ? {} : { equippedSystems: NETTING }) }), combatant("B", { allegiance: "npc", pos: squareCell(1, 0), size, evasion: 5 }));
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}
const intent = (weapon: string): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon, accuracy: 0 });
const ramRefusal = (state: EncounterState, overlay = OVERLAY) =>
  refereeIntent(state, intent("act_ram"), { actorId: "gm", dice: scriptedDiceSource(Array.from({ length: 8 }, () => 15)), overlay, checkpointConsumers: [] }).rejection?.message ?? "";
const grappled = (state: EncounterState, overlay = OVERLAY) => {
  const r = resolve({ state, intent: intent("act_grapple"), input: diceInputSource(scriptedDiceSource([15])), actorId: "A", effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(r.kind);
  return unwrap(applyEncounter(state, r.command)).state;
};

describe("ms_synthetic_muscle_netting — Ram up a Size, Grapple as the larger", () => {
  test("reachability: the system rides equippedSystems, and a pilotEffectIds injection is refused", () => {
    expect(verifyEntryCarrier({ state: field(1), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
    expect(verifyEntryCarrier({ state: arena(combatant("A", { pilotEffectIds: [ENTITY_ID] })), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("a Size 1 carrier may Ram a Size 2 target; without the system it may not", () => {
    expect(ramRefusal(field(2))).not.toContain("larger than");
    expect(ramRefusal(field(2, true))).toContain("is larger than A");
    expect(ramRefusal(field(2), SEED_OVERLAY)).toContain("is larger than A");
  });

  test("a Grapple hit on a same-Size target leaves the carrier dominant; without the system neither side is", () => {
    expect(grappleDominantOf(grappled(field(1)), "A", "B")).toBe("A");
    expect(grappleDominantOf(grappled(field(1, true)), "A", "B")).toBeUndefined();
    expect(grappleDominantOf(grappled(field(1), SEED_OVERLAY), "A", "B")).toBeUndefined();
  });
});

describe("ms_synthetic_muscle_netting — counting as the opponent's Size (ll1-readiness 2.6)", () => {
  /** Ends A's turn and opens B's, so B may try the turn-start contest. */
  const toBTurn = (s: EncounterState) =>
    unwrap(applyEncounter(unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "A" })).state, { type: "activate_unit", actorId: "gm", combatantId: "B" })).state;

  test("a same-Size target can't contest the carrier's grapple; without the system it can", () => {
    expect(checkGrappleContestLegality(toBTurn(grappled(field(1))), "B").ok).toBe(false);
    const bareDominant = grappled(field(1), SEED_OVERLAY);
    expect(checkGrappleContestLegality(toBTurn(bareDominant), "B").ok).toBe(true);
  });

  test("on a larger target the pair counts as the same Size: no one drags, and the target may contest; without the system the larger target drags", () => {
    const s = grappled(field(2));
    expect(grappleDominantOf(s, "A", "B")).toBeUndefined();
    expect(hasStatus(s.combatants.A!.statuses, "Immobilized")).toBe(false);
    expect(checkGrappleContestLegality(toBTurn(s), "B").ok).toBe(true);
    expect(grappleDominantOf(grappled(field(2, true)), "A", "B")).toBe("B");
  });

  test("grapple end clears the Size claim", () => {
    const s = grappled(field(1));
    expect(s.combatants.A!.statuses.map((x) => x.name)).toContain("Grapple Size Edge");
    const released = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: "gm", steps: grappleReleaseSteps(s, "A"), kind: "grapple_release" })).state;
    expect(released.combatants.A!.statuses.map((x) => x.name)).not.toContain("Grapple Size Edge");
    expect(released.combatants.A!.statuses.map((x) => x.name)).not.toContain("Grappled");
  });

  test("the carrier's Ram knocks a larger Heavy Frame Prone and pushes it; without the system Heavy Frame vetoes both", () => {
    const HEAVY: OverlayEntry = { id: "test_heavy_frame", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "forced_move", from: "smaller_character" }, { kind: "status", name: "Prone", from: "smaller_character" }] } }] };
    const ram = (bare: boolean) => {
      const s0 = arena(
        combatant("A", { pos: squareCell(0, 0), ...(bare ? {} : { equippedSystems: NETTING }) }),
        combatant("B", { allegiance: "npc", pos: squareCell(1, 0), size: 2, evasion: 5, pilotEffectIds: ["test_heavy_frame"] }),
      );
      const s = unwrap(applyEncounter(s0, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
      const r = resolve({ state: s, intent: { ...intent("act_ram"), choices: { ram_push: "push" } }, input: diceInputSource(scriptedDiceSource([15])), actorId: "A", effects: { overlay: { ...OVERLAY, test_heavy_frame: HEAVY } } });
      if (r.kind !== "resolved") throw new Error(r.kind);
      return unwrap(applyEncounter(s, r.command)).state.combatants.B!;
    };
    const netted = ram(false);
    expect(hasStatus(netted.statuses, "Prone")).toBe(true);
    expect(netted.pos).toMatchObject({ x: 2, y: 0 });
    const bare = ram(true);
    expect(hasStatus(bare.statuses, "Prone")).toBe(false);
    expect(bare.pos).toMatchObject({ x: 1, y: 0 });
  });
});
