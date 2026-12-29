/**
 * Entry test — `npcf_siege_armor_goliath` (Goliath, Trait), Core p.300.
 *
 * See the entry module's doc comment for the full authoring writeup. RAW: "[rules text omitted]
 * ." This test proves the
 * SHIPPED clause resists a hit from beyond range 3 and does NOT resist a hit at exactly range 3
 * (RAW's own boundary) — driven through a real `resolve()` attack against a REAL Goliath spawned
 * from the purchased v3 fixture. Byte-identical shape to `npcf_siege_armor_bombard`'s own entry test
 * (Phase 4) — same RAW sentence, same trait name, different carrier and numbers.
 *
 * **Real carrier, not an injection.** `npcf_siege_armor_goliath` is `type: "Trait"` in the
 * purchased v3 fixture, so a real `spawnNpc`'d Goliath carries it in `base.npcFeatureEffectIds`
 * (Phase 1's Gap A) — verified directly and through `verifyEntryCarrier`.
 *
 * Needs live hex geometry (`range_to` reads `combatantRange`), so this file carries its own small
 * hex-placed helpers rather than the shared `_helpers/test-helpers.ts` `arena()` (square grid, no
 * positions) — mirrors `siege-armor-bombard.test.ts`'s worked precedent.
 *
 * The fixture Goliath's own tier-1 armor is 0, evasion 6 (confirmed by probe, Phase 17 session),
 * so the halving arithmetic is a plain `ceil(preMitigation / 2)`.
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
  type HpDeltaStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolve,
  resolveMineDetonation,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMine,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_siege_armor_goliath";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Goliath (tier 1) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealGoliath(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const goliathClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_goliath");
  if (!goliathClass) throw new Error("npcc_goliath not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: goliathClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_goliath: ${r.error}`);
  return r.value;
}

/** A bare hostile (pc-side) mech with no weapons — the fallback-1d6-strike shape. */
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

describe("npcf_siege_armor_goliath — Resistance to all damage from beyond range 3, and only from beyond range 3", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as match(attack) + range_to(attacker, self, min: 4) -> resistance: all", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          match: { family: "attack" },
          condition: { op: "range_to", who: "attacker", relativeTo: "self", min: 4 },
          mod: { resistance: "all" },
        },
      ],
    });
  });

  test("reachability convention: a REAL spawned Goliath carries the feature in base.npcFeatureEffectIds (never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const goliath = spawnRealGoliath("goliath");
    expect(goliath.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(goliath.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(goliath.base.armor).toBe(0); // pinned against the real tier-1 spawn, not assumed
    expect(goliath.base.evasion).toBe(6);
    expect(goliath.base.size).toBe(3);
    const state = hexArena(goliath);
    expect(verifyEntryCarrier({ state, combatantId: "goliath", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("hit from BEYOND range 3 (range 5): resisted: true, damage halved (rounded up)", () => {
    const raw = spawnRealGoliath("goliath");
    const goliath: Combatant = { ...raw, base: { ...raw.base, evasion: 0 }, pos: hexCell(0, 0, 0) };
    const attacker = hostileMech("attacker", hexCell(5, 0, -5));
    const state = hexArena(goliath, attacker);
    const startHp = goliath.current.hp;

    const intent: RequestAttack = { type: "request_attack", attacker: attacker.id, target: { kind: "unit", id: goliath.id }, accuracy: 0 };
    // d20=10 (hits evasion 0, non-crit), fallback 1d6=5 (odd — halving is visible).
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(true);
    expect(damage!.preMitigation).toBe(5);
    expect(damage!.final).toBe(3); // ceil((5 - armor 0) / 2) = 3, rounded UP.

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants[goliath.id]!.current.hp).toBe(startHp - 3);
  });

  test("hit AT range 3 (RAW's own boundary — 'beyond range 3' excludes exactly 3): resisted: false, full damage", () => {
    const raw = spawnRealGoliath("goliath");
    const goliath: Combatant = { ...raw, base: { ...raw.base, evasion: 0 }, pos: hexCell(0, 0, 0) };
    const attacker = hostileMech("attacker", hexCell(3, 0, -3));
    const state = hexArena(goliath, attacker);
    const startHp = goliath.current.hp;

    const intent: RequestAttack = { type: "request_attack", attacker: attacker.id, target: { kind: "unit", id: goliath.id }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(false);
    expect(damage!.final).toBe(5); // unmitigated (armor 0, no resistance) — full damage.

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants[goliath.id]!.current.hp).toBe(startHp - 5);
  });

  test("control: without the entry in the overlay, the same beyond-range-3 hit is NOT resisted", () => {
    const raw = spawnRealGoliath("goliath");
    const goliath: Combatant = { ...raw, base: { ...raw.base, evasion: 0 }, pos: hexCell(0, 0, 0) };
    const attacker = hostileMech("attacker", hexCell(5, 0, -5));
    const state = hexArena(goliath, attacker);

    const intent: RequestAttack = { type: "request_attack", attacker: attacker.id, target: { kind: "unit", id: goliath.id }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay: SEED_OVERLAY } }));

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(false);
    expect(damage!.final).toBe(5);
  });

  test("a mine laid by a deployer 5 spaces away is NOT halved — RAW 'from attacks', and a mine is not an attack", () => {
    const goliath: Combatant = { ...spawnRealGoliath("goliath"), pos: hexCell(0, 0, 0) };
    const deployer = hostileMech("deployer", hexCell(5, 0, -5));
    const mine: Combatant = {
      ...unwrap(spawnMine({ combatantId: "mine1", name: "mine1", burstRadius: 2, damage: 9, damageType: "kinetic", deployedBy: "deployer" })),
      pos: hexCell(2, 0, -2),
    };
    const armedMine: Combatant = { ...mine, mineProfile: { ...mine.mineProfile!, armed: true } };
    const state = hexArena(goliath, deployer, armedMine);
    const r = resolveMineDetonation({ state, mineId: "mine1", dice: scriptedDiceSource([]), overlay });
    // A flat-damage mine records no damage step; the mitigated amount is the Goliath's hp_delta.
    const hpDelta = r.steps.find((s): s is HpDeltaStep => s.op === "hp_delta" && s.target === "goliath");
    expect(hpDelta?.delta).toBe(-9);
    // Control: the same detonation without the entry also deals the full 9.
    const bare = resolveMineDetonation({ state, mineId: "mine1", dice: scriptedDiceSource([]), overlay: SEED_OVERLAY });
    expect(bare.steps.find((s): s is HpDeltaStep => s.op === "hp_delta" && s.target === "goliath")?.delta).toBe(-9);
  });
});
