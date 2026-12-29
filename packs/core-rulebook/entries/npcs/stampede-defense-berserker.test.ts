/**
 * Entry test — `npcf_stampede_defense_berserker` (Berserker, Trait), Core p.293. Proves the
 * shipped clause resists while clean, does not resist while carrying any of the six excluded
 * statuses, and is unaffected by a non-excluded status (Prone), through a real `resolve()` attack
 * against a real Berserker spawned from the purchased v3 fixture.
 *
 * **Real carrier, not an injection.** The feature is `type: "Trait"` in the v3 fixture, so a
 * spawned Berserker carries it in `base.npcFeatureEffectIds`, checked directly and through
 * `verifyEntryCarrier`.
 *
 * The fixture Berserker's tier-1 armor is 1, so the halving is `ceil((preMitigation - 1) / 2)`:
 * Armor subtracted first, then halved and rounded up (`resolve/damage.ts`'s `mitigate`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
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
  type LoadedOverlay,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_stampede_defense_berserker";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const EXCLUDED_STATUSES = ["Impaired", "Stunned", "Immobilized", "Shredded", "Slowed", "Exposed"] as const;

/** Spawn a REAL Berserker (tier 1) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealBerserker(combatantId: string, statuses: Combatant["statuses"] = []): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const berserkerClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_berserker");
  if (!berserkerClass) throw new Error("npcc_berserker not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: berserkerClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_berserker: ${r.error}`);
  return { ...r.value, statuses };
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

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/**
 * Attack the given Berserker with a scripted hit and return the resolved damage step.
 * `dice` defaults to the plain [d20, damage-d6] budget — the fallback-unarmed-strike shape.
 * A defender status that itself grants the attacker net Accuracy (e.g. Prone's
 * `targetAccuracy: 1`) draws an EXTRA accuracy d6 before the damage d6, so such a case must
 * pass a 3-entry budget ([d20, accuracy-d6, damage-d6]) or the dice source throws "exhausted".
 */
function attackBerserker(berserker: Combatant, overlay: LoadedOverlay, dice: number[] = [10, 5]): DamageStep {
  const attacker = hostileMech("attacker", squareCell(5, 0));
  const defender: Combatant = { ...berserker, base: { ...berserker.base, evasion: 0 }, pos: squareCell(0, 0) };
  const state = arena(defender, attacker);
  const intent: RequestAttack = { type: "request_attack", attacker: attacker.id, target: { kind: "unit", id: defender.id }, accuracy: 0 };
  const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { interactive: false, overlay } }));
  const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
  if (!damage) throw new Error("no damage step in resolved steps");
  return damage;
}

describe("npcf_stampede_defense_berserker — Resistance to all damage unless carrying one of six named statuses", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as not(or(has_status self <the six>)) -> resistance: all", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          condition: {
            op: "not",
            pred: { op: "or", preds: EXCLUDED_STATUSES.map((status) => ({ op: "has_status", who: "self", status })) },
          },
          mod: { resistance: "all" },
        },
      ],
    });
  });

  test("reachability convention: a REAL spawned Berserker carries the feature in base.npcFeatureEffectIds (never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const berserker = spawnRealBerserker("beast");
    expect(berserker.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(berserker.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    const state = arena(berserker);
    expect(verifyEntryCarrier({ state, combatantId: "beast", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("resists when clean (no status carried): resisted: true, damage halved (armor 1 subtracted first, then ceil)", () => {
    const berserker = spawnRealBerserker("beast");
    expect(berserker.base.armor).toBe(1); // pinned against the real tier-1 spawn, not assumed
    const damage = attackBerserker(berserker, overlay);
    expect(damage.resisted).toBe(true);
    expect(damage.preMitigation).toBe(5);
    expect(damage.final).toBe(2); // ceil((5 - armor 1) / 2) = ceil(4/2) = 2.
  });

  // Shredded and Exposed carry their OWN shipped seed-overlay modifiers (ignoreTargetArmor,
  // doubleDamage respectively — see `effects/seedEntries.ts`) that independently change the
  // final number; the point pinned here is `resisted: false` for all six, with the final
  // number computed against whichever OTHER modifier is also live for that specific status.
  const EXPECTED_FINAL_UNRESISTED: Record<(typeof EXCLUDED_STATUSES)[number], number> = {
    Impaired: 4, // 5 - armor 1 = 4, unhalved, no other modifier.
    Stunned: 4,
    Immobilized: 4,
    Shredded: 5, // ignoreTargetArmor: true (Shredded's own seed modifier) -> armor never subtracted.
    Slowed: 4,
    Exposed: 9, // doubleDamage: true (Exposed's own seed modifier) -> preMit 10, - armor 1 = 9.
  };

  for (const status of EXCLUDED_STATUSES) {
    test(`does NOT resist while carrying ${status}: resisted: false`, () => {
      const berserker = spawnRealBerserker("beast", [{ name: status, expiry: { kind: "until_removed" } }]);
      const damage = attackBerserker(berserker, overlay);
      expect(damage.resisted).toBe(false);
      expect(damage.final).toBe(EXPECTED_FINAL_UNRESISTED[status]);
    });
  }

  test("control: a status NOT in the excluded six (Prone) does not suppress the Resistance", () => {
    const berserker = spawnRealBerserker("beast", [{ name: "Prone", expiry: { kind: "until_removed" } }]);
    // Prone's own seed modifier grants the ATTACKER +1 net Accuracy (targetAccuracy: 1), which
    // draws an extra accuracy d6 before the damage d6 — a 3-entry dice budget, not 2.
    const damage = attackBerserker(berserker, overlay, [10, 1, 5]);
    expect(damage.resisted).toBe(true);
    expect(damage.final).toBe(2);
  });

  test("control: without the entry in the overlay, the same clean hit is NOT resisted", () => {
    const berserker = spawnRealBerserker("beast");
    const damage = attackBerserker(berserker, SEED_OVERLAY);
    expect(damage.resisted).toBe(false);
    expect(damage.final).toBe(4);
  });

  test("applied for real: HP drops by exactly the resisted amount", () => {
    const berserker = spawnRealBerserker("beast");
    const attacker = hostileMech("attacker", squareCell(5, 0));
    const defender: Combatant = { ...berserker, base: { ...berserker.base, evasion: 0 }, pos: squareCell(0, 0) };
    const state = arena(defender, attacker);
    const intent: RequestAttack = { type: "request_attack", attacker: attacker.id, target: { kind: "unit", id: defender.id }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants[defender.id]!.current.hp).toBe(defender.current.hp - 2);
  });
});
