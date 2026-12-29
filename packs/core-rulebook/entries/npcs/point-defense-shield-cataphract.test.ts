/**
 * Entry test — `npcf_point_defense_shield_cataphract` (Cataphract, System, Shield), Core p.297.
 *
 * This is the developer's own captured measurement, reversed: a real Cataphract hit for 6 by the closest
 * hostile went 15 → 9 with `"resisted": false` on the live box because no overlay entry
 * existed. This entry test proves the SHIPPED clause resists the closest hostile, does not resist
 * a farther one, and does not resist on a tie — driven through a real `resolve()` attack
 * against a REAL Cataphract spawned from the purchased v3 fixture.
 *
 * **Real carrier, not an injection.** `npcf_point_defense_shield_cataphract` is `type:
 * "System"` in the purchased v3 fixture, so a real `spawnNpc`'d Cataphract carries it in
 * `base.equippedSystems` — verified directly and through `verifyEntryCarrier`.
 *
 * Needs live hex geometry (`is_closest_hostile` reads `combatantRange`), so this file carries
 * its own small hex-placed helpers rather than the shared `_helpers/test-helpers.ts` `arena()`
 * (square grid, no positions) — mirrors `interpret.test.ts`'s `hexArena`/`placedMech` idiom and
 * `backend/src/npcFeatureResistanceFold.integration.test.ts`'s worked precedent (a test-local
 * copy of this exact clause).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_point_defense_shield_cataphract";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Cataphract (tier 1) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealCataphract(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cataphractClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cataphractClass) throw new Error("npcc_cataphract not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: cataphractClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_cataphract: ${r.error}`);
  return r.value;
}

/** A bare hostile (pc-side) mech with no weapons — the fallback-1d6-strike shape (see this pack's own gotcha catalog / `pack-authoring.md`). */
function hostileMech(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos,
  };
}

function hexArena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("npcf_point_defense_shield_cataphract — Resistance to all damage from the closest hostile only", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as is_closest_hostile(attacker, self, unique) -> resistance: all", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          condition: { op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: true },
          mod: { resistance: "all" },
        },
      ],
    });
  });

  test("reachability convention: a REAL spawned Cataphract carries the feature in base.equippedSystems (never npcFeatureEffectIds), and verifyEntryCarrier ACCEPTS it", () => {
    const cataphract = spawnRealCataphract("prince");
    expect(cataphract.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(cataphract.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    const state = hexArena(cataphract);
    expect(verifyEntryCarrier({ state, combatantId: "prince", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("hit by the CLOSEST hostile: resisted: true, damage halved (ceil, golden rule II)", () => {
    const raw = spawnRealCataphract("prince");
    const cataphract: Combatant = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: hexCell(0, 0, 0) };
    const closest = hostileMech("closest-hostile", hexCell(1, 0, -1)); // distance 1
    const farther = hostileMech("farther-hostile", hexCell(3, 0, -3)); // distance 3
    const state = hexArena(cataphract, closest, farther);
    const startHp = cataphract.current.hp;

    const intent: RequestAttack = { type: "request_attack", attacker: closest.id, target: { kind: "unit", id: cataphract.id }, accuracy: 0 };
    // d20=10 (hits evasion 0, non-crit), fallback 1d6=5 (odd — halving is visible).
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(true);
    expect(damage!.preMitigation).toBe(5);
    expect(damage!.final).toBe(3); // ceil((5 - armor 0) / 2) = 3, rounded UP.

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants[cataphract.id]!.current.hp).toBe(startHp - 3);
  });

  test("hit by a FARTHER hostile, with the closer one still on the field: resisted: false, full damage", () => {
    const raw = spawnRealCataphract("prince");
    const cataphract: Combatant = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: hexCell(0, 0, 0) };
    const closest = hostileMech("closest-hostile", hexCell(1, 0, -1));
    const farther = hostileMech("farther-hostile", hexCell(3, 0, -3));
    const state = hexArena(cataphract, closest, farther);
    const startHp = cataphract.current.hp;

    const intent: RequestAttack = { type: "request_attack", attacker: farther.id, target: { kind: "unit", id: cataphract.id }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(false);
    expect(damage!.final).toBe(5); // unmitigated — full damage.

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants[cataphract.id]!.current.hp).toBe(startHp - 5);
  });

  test("tie arm — two hostiles equally close: RAW's own exclusion means neither resists", () => {
    const raw = spawnRealCataphract("prince");
    const cataphract: Combatant = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: hexCell(0, 0, 0) };
    const tiedA = hostileMech("tied-a", hexCell(1, 0, -1)); // distance 1
    const tiedB = hostileMech("tied-b", hexCell(0, 1, -1)); // also distance 1
    const state = hexArena(cataphract, tiedA, tiedB);

    const intent: RequestAttack = { type: "request_attack", attacker: tiedA.id, target: { kind: "unit", id: cataphract.id }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(false); // no UNIQUE closest hostile -> "this effect does not apply"
    expect(damage!.final).toBe(5);
  });

  test("control: without the entry in the overlay, the same closest-hostile hit is NOT resisted", () => {
    const raw = spawnRealCataphract("prince");
    const cataphract: Combatant = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: hexCell(0, 0, 0) };
    const closest = hostileMech("closest-hostile", hexCell(1, 0, -1));
    const state = hexArena(cataphract, closest);

    const intent: RequestAttack = { type: "request_attack", attacker: closest.id, target: { kind: "unit", id: cataphract.id }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay: SEED_OVERLAY } }));

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(false);
    expect(damage!.final).toBe(5);
  });
});
