/**
 * Entry test — `npcf_siege_armor_bombard` (Bombard, Trait), Core p.294. RAW: "[rules text omitted]
 * ." Proves the shipped clause
 * resists a hit from beyond range 3 and does NOT resist a hit at exactly range 3 (RAW's own
 * boundary), through a real `resolve()` attack against a real Bombard spawned from the purchased
 * v3 fixture.
 *
 * **Real carrier, not an injection.** The feature is `type: "Trait"` in the v3 fixture, so a
 * spawned Bombard carries it in `base.npcFeatureEffectIds`, checked directly and through
 * `verifyEntryCarrier`.
 *
 * Needs live hex geometry (`range_to` reads `combatantRange`), so this file carries its own
 * hex-placed helpers rather than the shared `_helpers/test-helpers.ts` `arena()` (square grid, no
 * positions), mirroring `interpret.test.ts`'s `hexArena`/`placedMech` idiom and
 * `backend/src/npcFeatureResistanceFold.integration.test.ts`.
 *
 * The fixture Bombard's tier-1 armor is 0 (pinned below), so the halving is a plain
 * `ceil(preMitigation / 2)`.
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

const ENTITY_ID = "npcf_siege_armor_bombard";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Bombard (tier 1) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealBombard(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const bombardClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_bombard");
  if (!bombardClass) throw new Error("npcc_bombard not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: bombardClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_bombard: ${r.error}`);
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

describe("npcf_siege_armor_bombard — Resistance to all damage from beyond range 3, and only from beyond range 3", () => {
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

  test("reachability convention: a REAL spawned Bombard carries the feature in base.npcFeatureEffectIds (never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const bombard = spawnRealBombard("bombard");
    expect(bombard.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(bombard.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(bombard.base.armor).toBe(0); // pinned against the real tier-1 spawn, not assumed
    const state = hexArena(bombard);
    expect(verifyEntryCarrier({ state, combatantId: "bombard", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("hit from BEYOND range 3 (range 5): resisted: true, damage halved (ceil, golden rule II)", () => {
    const raw = spawnRealBombard("bombard");
    const bombard: Combatant = { ...raw, base: { ...raw.base, evasion: 0 }, pos: hexCell(0, 0, 0) };
    const attacker = hostileMech("attacker", hexCell(5, 0, -5));
    const state = hexArena(bombard, attacker);
    const startHp = bombard.current.hp;

    const intent: RequestAttack = { type: "request_attack", attacker: attacker.id, target: { kind: "unit", id: bombard.id }, accuracy: 0 };
    // d20=10 (hits evasion 0, non-crit), fallback 1d6=5 (odd — halving is visible).
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(true);
    expect(damage!.preMitigation).toBe(5);
    expect(damage!.final).toBe(3); // ceil((5 - armor 0) / 2) = 3, rounded UP.

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants[bombard.id]!.current.hp).toBe(startHp - 3);
  });

  test("hit AT range 3 (RAW's own boundary — 'beyond range 3' excludes exactly 3): resisted: false, full damage", () => {
    const raw = spawnRealBombard("bombard");
    const bombard: Combatant = { ...raw, base: { ...raw.base, evasion: 0 }, pos: hexCell(0, 0, 0) };
    const attacker = hostileMech("attacker", hexCell(3, 0, -3));
    const state = hexArena(bombard, attacker);
    const startHp = bombard.current.hp;

    const intent: RequestAttack = { type: "request_attack", attacker: attacker.id, target: { kind: "unit", id: bombard.id }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(false);
    expect(damage!.final).toBe(5); // unmitigated (armor 0, no resistance) — full damage.

    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants[bombard.id]!.current.hp).toBe(startHp - 5);
  });

  test("control: without the entry in the overlay, the same beyond-range-3 hit is NOT resisted", () => {
    const raw = spawnRealBombard("bombard");
    const bombard: Combatant = { ...raw, base: { ...raw.base, evasion: 0 }, pos: hexCell(0, 0, 0) };
    const attacker = hostileMech("attacker", hexCell(5, 0, -5));
    const state = hexArena(bombard, attacker);

    const intent: RequestAttack = { type: "request_attack", attacker: attacker.id, target: { kind: "unit", id: bombard.id }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay: SEED_OVERLAY } }));

    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.resisted).toBe(false);
    expect(damage!.final).toBe(5);
  });
});
