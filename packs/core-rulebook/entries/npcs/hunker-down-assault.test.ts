/**
 * Entry test — `npcf_hunker_down_assault` (Assault, Reaction, 1/round, Core p.290).
 *
 * RAW: "Trigger: [rules text omitted]
 *  attack." Mechanized as an empty-`effect` `triggered` clause at
 * the attack-outcome reactions (`on: "attack", match: { family: "attack", hit: true }, optional:
 * true`) — `compileHitOffers` (`toHitReactionRegistry.ts`) never interprets a clause's `effect` at
 * this window at all; the offer's own `outcome` sets `resistant: true` directly on accept.
 *
 * The engine mechanism (the to-hit-window offer compiler + the `resistant` bridge into the damage
 * step) is proven against a REAL Assault + a TEST-LOCAL overlay entry of this identical shape by
 * `backend/src/npcFeatureHunkerDownReaction.integration.test.ts` — four tests covering accept/decline/miss/1-per-round. This entry test re-proves the
 * SHIPPED entry (not a test-local copy) against a real spawn and `resolve()` directly.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, squareCell, type Combatant, type DamageStep, type EncounterState, type ToHitStep } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type NpcClassBlock, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena as bareArena, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

/**
 * `Resolved.reactionSpentBy` is deliberately NOT folded into `r.command` — the room applies it
 * as a sibling `spend_reaction` command per entry (`refereeIntent.ts`'s own `siblings.push`
 * shape). An entry test driving `resolve()` directly (bypassing `EncounterRoom`) has to do the same
 * fold by hand or `activation.reactionSlot`/`reactionUses` never move.
 */
function applyResolved(state: EncounterState, r: Resolved): EncounterState {
  let s = unwrap(applyEncounter(state, r.command)).state;
  for (const spent of r.reactionSpentBy ?? []) {
    s = unwrap(applyEncounter(s, { type: "spend_reaction", actorId: "authority", combatantId: spent.combatantId, name: spent.name })).state;
  }
  return s;
}

const ENTITY_ID = "npcf_hunker_down_assault";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Assault (tier 1) off the purchased v3 fixture, at `pos`. Hunker Down is a BASE feature — no optionalFeatureIds needed. */
function spawnRealAssault(combatantId: string, pos?: Combatant["pos"]): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const assaultClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_assault");
  if (!assaultClass) throw new Error("npcc_assault not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: assaultClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_assault: ${r.error}`);
  return pos !== undefined ? { ...r.value, pos } : r.value;
}

/** A hostile mech with NO weapons at all — the unarmed-strike fallback, keeping the dice budget to one d20 + one d6. */
function unarmedHostile(id: string, pos: ReturnType<typeof squareCell>): Combatant {
  return {
    id, kind: "mech", name: id,
    base: { allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos,
  };
}

/** Arena + activate the ATTACKER's turn — reactions gate on `activation.turn.phase === "acting"` (`reactionRegistry.ts`/`toHitReactionRegistry.ts`), which `_helpers`' plain `arena()` never sets. */
function arena(attackerId: string, ...cs: Combatant[]) {
  return unwrap(applyEncounter(bareArena(...cs), { type: "activate_unit", actorId: "gm", combatantId: attackerId })).state;
}

describe("npcf_hunker_down_assault — the to-hit-window offer, no effect interpretation, resistant set directly", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as the empty-effect to-hit offer", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [{ kind: "triggered", on: "attack", optional: true, match: { family: "attack", hit: true }, effect: [] }],
    });
  });

  test("reachability: a real Assault carries Hunker Down in npcFeatureEffectIds (Reaction, never equippedSystems — the double-gather exclusion), and verifyEntryCarrier ACCEPTS it", () => {
    const assault = spawnRealAssault("assault");
    expect(assault.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(assault.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    const state = bareArena(assault);
    const verdict = verifyEntryCarrier({ state, combatantId: "assault", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a hit offers Hunker Down BEFORE damage is rolled; ACCEPT resists (halved damage) and spends the reaction", () => {
    const raw = spawnRealAssault("assault");
    const assault = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: squareCell(0, 0) };
    const hostile = unarmedHostile("hostile", squareCell(1, 0));
    const state = arena(hostile.id, assault, hostile);
    const promptId = `${assault.id}#0:${assault.id}`;
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: hostile.id,
      target: { kind: "unit", id: assault.id },
      accuracy: 0,
      choices: { [promptId]: "use" },
    };
    // d20=10 (hit vs evasion 0), unarmed dmg d6=5 — mirrors backend/src/npcFeatureHunkerDownReaction.integration.test.ts.
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));

    const toHitIdx = r.steps.findIndex((s): s is ToHitStep => s.op === "to_hit");
    const damageIdx = r.steps.findIndex((s): s is DamageStep => s.op === "damage");
    expect(toHitIdx).toBeGreaterThanOrEqual(0);
    expect(damageIdx).toBeGreaterThan(toHitIdx); // the offer fires before any damage step exists — RAW: "damage hasn't been rolled yet".

    const damage = r.steps[damageIdx] as DamageStep;
    expect(damage.resisted).toBe(true);
    expect(damage.preMitigation).toBe(5);
    expect(damage.final).toBe(3); // ceil((5 - armor 0) / 2) = 3.

    const applied = applyResolved(state, r);
    expect(applied.combatants[assault.id]!.current.hp).toBe(assault.base.maxHp - 3);
    expect(applied.activation.reactionSlot[assault.id]).toBe(0);
    expect(applied.activation.reactionUses[assault.id]?.[ENTITY_ID]).toBe(1);
  });

  test("DECLINE takes the hit in full and spends no reaction", () => {
    const raw = spawnRealAssault("assault");
    const assault = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: squareCell(0, 0) };
    const hostile = unarmedHostile("hostile", squareCell(1, 0));
    const state = arena(hostile.id, assault, hostile);
    const promptId = `${assault.id}#0:${assault.id}`;
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: hostile.id,
      target: { kind: "unit", id: assault.id },
      accuracy: 0,
      choices: { [promptId]: "decline" },
    };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));
    const damage = r.steps.find((s): s is DamageStep => s.op === "damage")!;
    expect(damage.resisted).toBe(false);
    expect(damage.final).toBe(5);
    const applied = applyResolved(state, r);
    expect(applied.activation.reactionSlot[assault.id] ?? 1).toBe(1);
    expect(applied.activation.reactionUses[assault.id]?.[ENTITY_ID]).toBeUndefined();
  });

  test("a MISS never offers Hunker Down at all — the match: { family: \"attack\", hit: true } gate", () => {
    const assault = spawnRealAssault("assault", squareCell(0, 0)); // real (un-zeroed) evasion — a zeroed target never misses.
    const hostile = unarmedHostile("hostile", squareCell(1, 0));
    const state = arena(hostile.id, assault, hostile);
    const intent: RequestAttack = { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: assault.id }, accuracy: 0 };
    // A missed to-hit vs the real evasion (8) — no dmg draw at all if a reaction offer wrongly consumed one.
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([1])), actorId: "authority", effects: { interactive: false, overlay } }));
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.result).toBe("miss");
    expect(r.steps.some((s) => s.op === "damage")).toBe(false); // no Reliable floor on this weaponless attacker.
    const applied = applyResolved(state, r);
    expect(applied.activation.reactionSlot[assault.id] ?? 1).toBe(1);
  });
});
