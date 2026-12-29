/**
 * Entry test — `npcf_weak_grunt` (Grunt template, base Trait), Core p.322: "[rules text omitted]
 *
 * ."
 *
 * The carrier is a REAL Grunt Assault off the purchased v3 fixture; the Trait rides
 * `npcFeatureEffectIds`. Every place heat is dealt to a target is driven: an attack's Heat damage,
 * the GM's Heat damage, another combatant's `add_heat`, and a Jockey's Shred. The negatives: the
 * Grunt's own `add_heat` on itself, and the same heat on a plain Assault.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { JOCKEYED_STATUS, JOCKEYING_STATUS, squareCell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  refereeGmDamage,
  refereeIdentityAction,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type OverlayEntry,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_weak_grunt";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const assaultClass = (v3.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_assault")!;

/** A test system whose Quick action adds 1 heat to its target, or to its carrier. */
const HEATER = "ms_test_weak_heater";
const heater = (target: "self" | "target"): OverlayEntry => ({ id: HEATER, effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_heat", amount: 1, target }] }] });
const overlayWith = (extra: OverlayEntry[] = []): Record<string, OverlayEntry> => ({ ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), ...Object.fromEntries(extra.map((e) => [e.id, e])) });

/** A real tier-1 Assault at (1,0), a Grunt when `grunt`. */
function assault(grunt: boolean, systems: Combatant["base"]["equippedSystems"] = undefined): Combatant {
  const r = spawnNpc({ combatantId: "npc", npcClass: assaultClass, tier: 1, compendium: new Compendium([v3]), templateIds: grunt ? ["npct_grunt"] : [] });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: squareCell(1, 0), base: { ...r.value.base, ...(systems ? { equippedSystems: systems } : {}) } };
}

const destroys = (steps: readonly ResolvedStep[]): boolean => steps.some((s) => s.op === "destroy" && s.target === "npc" && s.destroyed);

const HEAT_GUN: WeaponProfile = { id: "w_heat_gun", name: "Heat Gun", damage: { count: 0, sides: 6, bonus: 1, type: "heat" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] };

describe("npcf_weak_grunt — heat from any other source destroys a Grunt", () => {
  test("reachability: a real Grunt Assault carries the Trait in npcFeatureEffectIds, at 1 Structure and 1 Stress", () => {
    const grunt = assault(true);
    expect(grunt.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect([grunt.base.maxStructure, grunt.base.maxStress]).toEqual([1, 1]);
    expect(verifyEntryCarrier({ state: arena(grunt), combatantId: "npc", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("an attack's 1 Heat damage destroys the Grunt; the plain Assault only takes the heat", () => {
    const fire = (target: Combatant) => {
      const state = arena(combatant("pc", { weapons: [HEAT_GUN], pos: squareCell(0, 0), attackBonus: 20 }), target);
      const intent: RequestAttack = { type: "request_attack", attacker: "pc", target: { kind: "unit", id: "npc" }, weapon: HEAT_GUN.id, accuracy: 0 };
      return resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 3, 3])), actorId: "authority", effects: { overlay: overlayWith() } }));
    };
    const onGrunt = fire(assault(true));
    expect(onGrunt.steps.some((s) => s.op === "heat_delta" && s.target === "npc")).toBe(true);
    expect(destroys(onGrunt.steps)).toBe(true);
    expect(destroys(fire(assault(false)).steps)).toBe(false);
  });

  test("the GM's 1 Heat damage destroys the Grunt", () => {
    const plan = refereeGmDamage(arena(assault(true)), { type: "request_gm_damage", target: "npc", amount: 1, damageType: "heat" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: overlayWith() });
    if (plan.rejection || plan.needsDecision) throw new Error("expected an applied plan");
    const steps = plan.entries.flatMap((e) => (e.command.type === "apply_resolved" ? e.command.steps : []));
    expect(destroys(steps)).toBe(true);
    expect(plan.finalState.combatants["npc"]!.statuses.map((s) => s.name)).toContain("Destroyed");
  });

  test("another mech's add_heat destroys the Grunt; the Grunt's own system heating itself does not", () => {
    const system = [{ id: HEATER, instanceId: "system:0", name: "Heater" }];
    const foreign = arena(combatant("pc", { equippedSystems: system, pos: squareCell(0, 0) }), assault(true));
    const fromPc: RequestActivate = { type: "request_activate", actor: "pc", action: HEATER, target: "npc" };
    const r1 = resolvedOrThrow(resolveActivate({ state: foreign, intent: fromPc, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: overlayWith([heater("target")]) } }));
    expect(destroys(r1.steps)).toBe(true);

    const own = arena(assault(true, system));
    const fromSelf: RequestActivate = { type: "request_activate", actor: "npc", action: HEATER };
    const r2 = resolvedOrThrow(resolveActivate({ state: own, intent: fromSelf, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: overlayWith([heater("self")]) } }));
    expect(r2.steps.some((s) => s.op === "heat_delta" && s.target === "npc")).toBe(true);
    expect(destroys(r2.steps)).toBe(false);
  });

  test("a Jockey's Shred (2 heat) destroys the Grunt", () => {
    const grunt = { ...assault(true), statuses: [{ name: JOCKEYED_STATUS, expiry: { kind: "until_removed" as const }, partner: "p1" }] };
    const rider: Combatant = { ...combatant("p1", { kind: "pilot", pos: squareCell(1, 0) }), statuses: [{ name: JOCKEYING_STATUS, expiry: { kind: "until_removed" }, partner: "npc" }] };
    const state: EncounterState = arena(rider, grunt);
    const plan = refereeIdentityAction(state, { type: "request_jockey_menu", actor: "p1", choice: "shred" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: overlayWith() });
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants["npc"]!.statuses.map((s) => s.name)).toContain("Destroyed");
  });
});
