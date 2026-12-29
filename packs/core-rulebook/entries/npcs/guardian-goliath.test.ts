/**
 * Entry test — `npcf_guardian_goliath` (Goliath, Trait), Core p.300.
 *
 * See the entry module's doc comment for the full authoring writeup. RAW: "[rules text omitted]
 * ."
 *
 * This test proves the SHIPPED clause against a real spawned Goliath through a real
 * `resolve()` attack: an ally on the Goliath's own side, adjacent to its far side, gets hard cover
 * (-2 accuracy) against a hostile's shot; a non-allied character gets none; the Goliath grants
 * itself no cover. The full engine-integration coverage (a real `EncounterRoom`, the soft-cover
 * distance falloff, AI's `coverBetween`) is proven by
 * `backend/src/npcGoliathHeavyFrameGuardian.integration.test.ts` (Phase 17.4), which this test
 * does not duplicate — it re-proves reachability and the SHIPPED entry's own shape.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { squareCell, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type NpcClassBlock } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_guardian_goliath";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 0, sides: 0, bonus: 2, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 15 }] };

/** Spawn a REAL Goliath (tier 1, Size 3, npc side) off the purchased v3 fixture, footprint x4-6/y0-2 at (5,1). */
function spawnRealGoliath(pos = squareCell(5, 1)): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const goliathClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_goliath");
  if (!goliathClass) throw new Error("npcc_goliath not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId: "goliath", npcClass: goliathClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_goliath: ${r.error}`);
  return { ...r.value, pos };
}

describe("npcf_guardian_goliath — a real Goliath is hard cover for its allies only", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as an unconditional coverToAllies: hard", () => {
    expect(shipped).toEqual({ id: ENTITY_ID, effects: [{ kind: "modifier", mod: { coverToAllies: "hard" } }] });
  });

  test("reachability: a REAL spawned Goliath carries the feature in base.npcFeatureEffectIds (type: Trait — never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const goliath = spawnRealGoliath();
    expect(goliath.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(goliath.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    const state = arena(goliath);
    expect(verifyEntryCarrier({ state, combatantId: "goliath", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("an allied (npc-side) character adjacent behind the Goliath has hard cover (-2 accuracy) against a pc's shot", () => {
    const goliath = spawnRealGoliath();
    const attacker = { ...combatant("pc", { allegiance: "pc", weapons: [RIFLE] }), pos: squareCell(0, 1) };
    const ally = { ...combatant("ally", { allegiance: "npc", weapons: [RIFLE] }), pos: squareCell(7, 1) };
    const state = arena(goliath, attacker, ally);
    const intent: RequestAttack = { type: "request_attack", attacker: "pc", target: { kind: "unit", id: "ally" }, weapon: "w_rifle", accuracy: 0 };
    // d20=15 + attackBonus 2, two Difficulty d6 [3,3] (hard cover -2, kept highest negated), no damage dice (flat bonus).
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 3, 3])), actorId: "authority", effects: { interactive: false, overlay } }));
    expect(toHitStepOf(r).statusAccuracy?.cover).toBe(-2);
  });

  test("non-vacuity: without the Guardian entry in the overlay, the same ally has no cover", () => {
    const goliath = spawnRealGoliath();
    const attacker = { ...combatant("pc", { allegiance: "pc", weapons: [RIFLE] }), pos: squareCell(0, 1) };
    const ally = { ...combatant("ally", { allegiance: "npc", weapons: [RIFLE] }), pos: squareCell(7, 1) };
    const state = arena(goliath, attacker, ally);
    const intent: RequestAttack = { type: "request_attack", attacker: "pc", target: { kind: "unit", id: "ally" }, weapon: "w_rifle", accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15])), actorId: "authority", effects: { interactive: false, overlay: SEED_OVERLAY } }));
    expect(toHitStepOf(r).statusAccuracy?.cover).toBeUndefined();
  });

  test("a pc behind the Goliath has NO cover from it against an npc's shot (allied to the ATTACKER's side, not the target's)", () => {
    const goliath = spawnRealGoliath();
    const npcShooter = { ...combatant("npcShooter", { allegiance: "npc", weapons: [RIFLE] }), pos: squareCell(0, 1) };
    const pc = { ...combatant("pc", { allegiance: "pc", weapons: [RIFLE] }), pos: squareCell(7, 1) };
    const state = arena(goliath, npcShooter, pc);
    const intent: RequestAttack = { type: "request_attack", attacker: "npcShooter", target: { kind: "unit", id: "pc" }, weapon: "w_rifle", accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15])), actorId: "authority", effects: { interactive: false, overlay } }));
    expect(toHitStepOf(r).statusAccuracy?.cover).toBeUndefined();
  });

  test("the Goliath gets no cover from itself", () => {
    const goliath = spawnRealGoliath();
    const attacker = { ...combatant("pc", { allegiance: "pc", weapons: [RIFLE] }), pos: squareCell(0, 1) };
    const state = arena(goliath, attacker);
    const intent: RequestAttack = { type: "request_attack", attacker: "pc", target: { kind: "unit", id: "goliath" }, weapon: "w_rifle", accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15])), actorId: "authority", effects: { interactive: false, overlay } }));
    expect(toHitStepOf(r).statusAccuracy?.cover).toBeUndefined();
  });
});
