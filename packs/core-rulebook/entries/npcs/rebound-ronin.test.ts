/**
 * Entry test — `npcf_rebound_ronin` (Ronin, System, Shield, Reaction, 1/round, Core p.310).
 *
 * RAW: "Trigger: The Ronin takes damage from a ranged attack. Effect: [rules text omitted]
 *
 * ." Mechanized as a `triggered` clause at the DAMAGE window (`on: "damage", match: {
 * family: "damage", ranged: true }, optional: true`) → `roll 1d6 → on_hit [resist_pending_damage,
 * forced_attack]`.
 *
 * **Re-authored in `npc-features-fielded-roster` Phase 11.2 against the Phase 11.1 vocabulary —
 * the reflection is now a REAL nested attack, not advisory.** Phase 11.1 built the repeat form of
 * `forced_attack` (`weapon: "triggering"`) and its referee-side executor
 * (`referee/forcedAttacks.ts`'s `resolveForcedAttacks`): it re-resolves the ORIGINAL intent — same
 * weapon, profile, mode, tech flag, declared accuracy and damage scale — as a fresh single-target
 * roll against `attacker`'s own defense, through the full damage pipeline, with no reaction window
 * and no Loading/Limited/Recharge cost (`reactions: false, consume: false`). This entry's shipped
 * `advisory` is DROPPED — see the entry module's doc comment for the full authoring writeup.
 *
 * **Two tiers, deliberately.** `resolve()` alone only QUEUES a `forced_attack` onto
 * `Resolved.forcedAttacks` — it never executes it (`referee/forcedAttacks.ts`'s own header: "the
 * nested attack must read the state the triggering resolution produced ... reading post-apply
 * state is the referee's job"). The reflection's hit/miss arms are therefore driven through
 * `refereeIntent` (exported from `@lancer-vtt/rules`, called directly here exactly as
 * `packages/rules/src/encounter/referee/resolutionWarningsRider.test.ts` does — no `EncounterRoom`,
 * no backend), whose generic resolution path folds `resolveForcedAttacks`'s nested steps into the
 * SAME resolution and always returns a fully-resolved `finalState`. The Reaction-offer round trip
 * (accept/decline) still stays at the `resolve()` tier for the control cases below, matching the
 * SHAPE `npcFeatureReboundReaction.integration.test.ts` (Phase 7.1+7.2) proved for the resist half.
 *
 * The referee-tier mechanism (a REAL Ronin, a REAL PC Drake, six cases across four weapons) is
 * separately proven by `backend/src/npcFeatureReboundReflection.integration.test.ts` (Phase 11.1) —
 * this test re-proves the SHIPPED entry (not a test-local copy) against a real spawn.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, squareCell, type Combatant, type DamageStep, type EncounterState, type ToHitStep } from "@lancer-vtt/domain";
import {
  diceInputSource,
  isResolutionBroadcastRider,
  refereeIntent,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type GenericResolutionIntent,
  type NpcClassBlock,
  type RefereeIntentCtx,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena as bareArena, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

/**
 * `Resolved.reactionSpentBy` is deliberately NOT folded into `r.command` — the room applies it
 * as a sibling `spend_reaction` command per entry (`refereeIntent.ts`'s own `siblings.push`
 * shape). A test driving `resolve()` directly (bypassing `EncounterRoom`) has to do the same
 * fold by hand or `activation.reactionSlot`/`reactionUses` never move.
 */
function applyResolved(state: EncounterState, r: Resolved): EncounterState {
  let s = unwrap(applyEncounter(state, r.command)).state;
  for (const spent of r.reactionSpentBy ?? []) {
    s = unwrap(applyEncounter(s, { type: "spend_reaction", actorId: "authority", combatantId: spent.combatantId, name: spent.name })).state;
  }
  return s;
}

const ENTITY_ID = "npcf_rebound_ronin";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Ronin (tier 1) off the purchased v3 fixture, at `pos`. Rebound is a BASE feature — no optionalFeatureIds needed. */
function spawnRealRonin(combatantId: string, pos?: Combatant["pos"]): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const roninClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_ronin");
  if (!roninClass) throw new Error("npcc_ronin not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: roninClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_ronin: ${r.error}`);
  return pos !== undefined ? { ...r.value, pos } : r.value;
}

/** A hostile mech carrying a genuinely RANGED weapon (range 10) — Rebound's own RAW trigger gate. `evasion` controllable for the reflection's own hit/miss arm. */
function rangedHostile(id: string, opts: { evasion?: number; reliable?: number } = {}): Combatant {
  return {
    id, kind: "mech", name: id,
    base: {
      allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: opts.evasion ?? 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [{ id: "mw_test_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: opts.reliable ?? 0 }],
    },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos: squareCell(3, 0),
  };
}

/** A hostile mech with NO weapons at all — the unarmed-strike fallback, which is melee. */
function meleeHostile(id: string): Combatant {
  return {
    id, kind: "mech", name: id,
    base: { allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos: squareCell(1, 0),
  };
}

/** Arena + activate the ATTACKER's turn — reactions gate on `activation.turn.phase === "acting"`, which `_helpers`' plain `arena()` never sets. */
function arena(attackerId: string, ...cs: Combatant[]) {
  return unwrap(applyEncounter(bareArena(...cs), { type: "activate_unit", actorId: "gm", combatantId: attackerId })).state;
}

describe("npcf_rebound_ronin — the damage-window offer, roll 1d6, on 4+ resist + a REAL reflected attack", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as roll -> on_hit [resist_pending_damage, forced_attack(triggering, self-targeted, no reaction/consume)]", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "damage",
          optional: true,
          name: "Rebound",
          match: { family: "damage", ranged: true },
          effect: [
            {
              op: "roll",
              count: 1,
              sides: 6,
              cmp: ">=",
              threshold: 4,
              on_hit: [
                { op: "resist_pending_damage" },
                { op: "forced_attack", weapon: "triggering", attacker: "attacker", target: "attacker", reactions: false, consume: false },
              ],
            },
          ],
        },
      ],
    });
  });

  test("reachability: a real Ronin carries Rebound in npcFeatureEffectIds (Reaction — Q1 pin 1, never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const ronin = spawnRealRonin("ronin");
    expect(ronin.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(ronin.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    const state = bareArena(ronin);
    const verdict = verifyEntryCarrier({ state, combatantId: "ronin", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a ranged hit offers Rebound; ACCEPT + a 4+ roll resists (halved damage) AND the reflection HITS — a real second attack, fresh roll, real damage, through refereeIntent's forced-attack fold", () => {
    const raw = spawnRealRonin("ronin");
    const ronin = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: squareCell(0, 0) };
    // evasion 0 so the reflection (the hostile attacking ITSELF) always connects too.
    const hostile = rangedHostile("hostile", { evasion: 0 });
    const state = arena(hostile.id, ronin, hostile);
    const promptId = `${ronin.id}#0:${ronin.id}`;
    const intent: RequestAttack = { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0, choices: { [promptId]: "use" } };
    // Draw order: orig d20=10 (hits ronin, evasion 0), orig dmg d6=5, Rebound's own d6=4 (resists +
    // queues the reflection), the reflection's own d20=10 (hits the hostile, evasion 0), the
    // reflection's own dmg d6=6.
    const ctx: RefereeIntentCtx = { actorId: "authority", dice: scriptedDiceSource([10, 5, 4, 10, 6]), overlay, checkpointConsumers: [] };
    const plan = refereeIntent(state, intent as GenericResolutionIntent, ctx);
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();

    const rider = plan.entries[0]?.broadcastRider;
    if (!isResolutionBroadcastRider(rider)) throw new Error("expected a resolution broadcast rider");
    const steps = rider.resolution.steps;
    const toHits = steps.filter((s): s is ToHitStep => s.op === "to_hit");
    const damages = steps.filter((s): s is DamageStep => s.op === "damage");
    // Non-vacuity: TWO attacks really happened — the original (hostile -> ronin) and the
    // reflection (hostile -> hostile), not one attack read twice.
    expect(toHits).toHaveLength(2);
    expect(damages).toHaveLength(2);
    expect(toHits[0]!.attacker).toBe(hostile.id);
    expect(toHits[0]!.target).toBe(ronin.id);
    expect(toHits[1]!.attacker).toBe(hostile.id);
    expect(toHits[1]!.target).toBe(hostile.id); // the attacker repeats the attack AGAINST THEMSELVES.
    expect(damages[0]!.resisted).toBe(true);
    expect(damages[0]!.final).toBe(3); // ceil((5 - armor 0) / 2) = 3.
    expect(damages[1]!.final).toBe(6); // the reflection's OWN fresh damage roll — not a replay of the original's 5.
    // The reflection rides a repeat `link` step on the attacker itself (`decisions/0210`), not a prose warning.
    expect(rider.resolution.steps.find((s) => s.op === "link")).toMatchObject({ op: "link", cause: "forced_attack", actor: hostile.id, target: hostile.id, repeat: true });

    const finalState = plan.finalState!;
    expect(finalState.combatants[ronin.id]!.current.hp).toBe(ronin.base.maxHp - 3);
    expect(finalState.combatants[hostile.id]!.current.hp).toBe(hostile.base.maxHp - 6); // the reflection landed on the SAME combatant that fired it.
    expect(finalState.activation.reactionSlot[ronin.id]).toBe(0);
    expect(finalState.activation.reactionUses[ronin.id]?.[ENTITY_ID]).toBe(1);
  });

  test("a ranged hit offers Rebound; ACCEPT + a 4+ roll resists AND the reflection MISSES — a real second to-hit roll that fails, no second damage instance, but the resist and the reaction spend still stand", () => {
    const raw = spawnRealRonin("ronin");
    const ronin = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: squareCell(0, 0) };
    // A very high evasion so the reflection's own to-hit (a low scripted d20) cannot possibly connect.
    const hostile = rangedHostile("hostile", { evasion: 30 });
    const state = arena(hostile.id, ronin, hostile);
    const promptId = `${ronin.id}#0:${ronin.id}`;
    const intent: RequestAttack = { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0, choices: { [promptId]: "use" } };
    // Draw order: orig d20=10, orig dmg d6=5, Rebound d6=4 (resists + queues), the reflection's own
    // d20=1 (misses evasion 30) — a miss draws no damage die (this weapon has no Reliable floor).
    const ctx: RefereeIntentCtx = { actorId: "authority", dice: scriptedDiceSource([10, 5, 4, 1]), overlay, checkpointConsumers: [] };
    const plan = refereeIntent(state, intent as GenericResolutionIntent, ctx);
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();

    const rider = plan.entries[0]?.broadcastRider;
    if (!isResolutionBroadcastRider(rider)) throw new Error("expected a resolution broadcast rider");
    const steps = rider.resolution.steps;
    const toHits = steps.filter((s): s is ToHitStep => s.op === "to_hit");
    const damages = steps.filter((s): s is DamageStep => s.op === "damage");
    // The reflection really was ATTEMPTED (a second to_hit exists) — this is not the no-reflection
    // control below misread as a miss.
    expect(toHits).toHaveLength(2);
    expect(toHits[1]!.attacker).toBe(hostile.id);
    expect(toHits[1]!.target).toBe(hostile.id);
    expect(toHits[1]!.result).toBe("miss");
    // Only the ORIGINAL hit dealt damage — the reflection's miss produced no second damage step.
    expect(damages).toHaveLength(1);
    expect(damages[0]!.resisted).toBe(true);
    expect(damages[0]!.final).toBe(3);
    // The reflection rides a repeat `link` step on the attacker itself (`decisions/0210`), not a prose warning.
    expect(rider.resolution.steps.find((s) => s.op === "link")).toMatchObject({ op: "link", cause: "forced_attack", actor: hostile.id, target: hostile.id, repeat: true });

    const finalState = plan.finalState!;
    expect(finalState.combatants[ronin.id]!.current.hp).toBe(ronin.base.maxHp - 3);
    expect(finalState.combatants[hostile.id]!.current.hp).toBe(hostile.base.maxHp); // the missed reflection did no damage to itself.
    expect(finalState.activation.reactionSlot[ronin.id]).toBe(0);
    expect(finalState.activation.reactionUses[ronin.id]?.[ENTITY_ID]).toBe(1);
  });

  test("ACCEPT + a sub-4 roll (the 1-3 control) does not resist and does NOT queue any reflection, but the reaction is still spent", () => {
    const raw = spawnRealRonin("ronin");
    const ronin = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: squareCell(0, 0) };
    const hostile = rangedHostile("hostile");
    const state = arena(hostile.id, ronin, hostile);
    const promptId = `${ronin.id}#0:${ronin.id}`;
    const intent: RequestAttack = { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0, choices: { [promptId]: "use" } };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5, 2])), actorId: "authority", effects: { interactive: false, overlay } }));
    const damage = r.steps.find((s): s is DamageStep => s.op === "damage")!;
    expect(damage.resisted).toBe(false);
    expect(damage.final).toBe(5);
    expect(r.forcedAttacks ?? []).toHaveLength(0); // the sub-4 branch never fired — no reflection queued.
    expect(r.steps.filter((s): s is ToHitStep => s.op === "to_hit")).toHaveLength(1); // one attack, full stop.
    const applied = applyResolved(state, r);
    expect(applied.activation.reactionSlot[ronin.id]).toBe(0); // spent regardless of the roll's outcome.
    expect(applied.activation.reactionUses[ronin.id]?.[ENTITY_ID]).toBe(1);
  });

  test("DECLINE resists nothing, queues no reflection, and spends no reaction", () => {
    const raw = spawnRealRonin("ronin");
    const ronin = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: squareCell(0, 0) };
    const hostile = rangedHostile("hostile");
    const state = arena(hostile.id, ronin, hostile);
    const promptId = `${ronin.id}#0:${ronin.id}`;
    const intent: RequestAttack = { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0, choices: { [promptId]: "decline" } };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));
    const damage = r.steps.find((s): s is DamageStep => s.op === "damage")!;
    expect(damage.resisted).toBe(false);
    expect(damage.final).toBe(5);
    expect(r.forcedAttacks ?? []).toHaveLength(0);
    const applied = applyResolved(state, r);
    expect(applied.activation.reactionSlot[ronin.id] ?? 1).toBe(1);
    expect(applied.activation.reactionUses[ronin.id]?.[ENTITY_ID]).toBeUndefined();
  });

  // Reliable X "always does X damage, even if it misses" (Core p.105), and Rebound's trigger is
  // "takes damage from a ranged attack" — so a Reliable floor on a miss offers it too.
  test("a ranged MISS whose Reliable 2 floor lands offers Rebound, titled and worded as Rebound", () => {
    const raw = spawnRealRonin("ronin");
    const ronin = { ...raw, base: { ...raw.base, evasion: 30, armor: 0 }, pos: squareCell(0, 0) };
    const hostile = rangedHostile("hostile", { reliable: 2 });
    const state = arena(hostile.id, ronin, hostile);
    const intent: RequestAttack = { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0 };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([5])), actorId: "authority", effects: { interactive: true, overlay } });
    if (r.kind !== "needs_decision") throw new Error(`expected the Rebound offer, got ${r.kind}`);
    expect(r.promptId).toBe(`${ronin.id}#0:${ronin.id}`);
    expect(r.who).toBe(ronin.id);
    expect(r.title).toBe("Rebound");
    expect(r.prompt).toContain("Rebound");
    expect(r.incomingDamage).toMatchObject({ rolled: 2, ifDeclined: 2, ifReacted: 1 });
  });

  test("a ranged MISS with a Reliable 2 floor: ACCEPT + a 4+ resists the floor (2 → 1) AND the reflection hits, through refereeIntent's forced-attack fold", () => {
    const raw = spawnRealRonin("ronin");
    const ronin = { ...raw, base: { ...raw.base, evasion: 30, armor: 0 }, pos: squareCell(0, 0) };
    const hostile = rangedHostile("hostile", { evasion: 0, reliable: 2 });
    const state = arena(hostile.id, ronin, hostile);
    const promptId = `${ronin.id}#0:${ronin.id}`;
    const intent: RequestAttack = { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0, choices: { [promptId]: "use" } };
    // Draw order: orig d20=5 (misses evasion 30; the floor draws no die), Rebound's d6=4, the
    // reflection's d20=10 (hits the hostile, evasion 0), the reflection's dmg d6=6.
    const ctx: RefereeIntentCtx = { actorId: "authority", dice: scriptedDiceSource([5, 4, 10, 6]), overlay, checkpointConsumers: [] };
    const plan = refereeIntent(state, intent as GenericResolutionIntent, ctx);
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    const rider = plan.entries[0]?.broadcastRider;
    if (!isResolutionBroadcastRider(rider)) throw new Error("expected a resolution broadcast rider");
    const toHits = rider.resolution.steps.filter((s): s is ToHitStep => s.op === "to_hit");
    const damages = rider.resolution.steps.filter((s): s is DamageStep => s.op === "damage");
    expect(toHits.map((t) => [t.target, t.result])).toEqual([[ronin.id, "miss"], [hostile.id, "hit"]]);
    expect(damages[0]).toMatchObject({ target: ronin.id, preMitigation: 2, resisted: true, final: 1 });
    expect(damages[1]).toMatchObject({ target: hostile.id, final: 6 });
    const finalState = plan.finalState!;
    expect(finalState.combatants[ronin.id]!.current.hp).toBe(ronin.base.maxHp - 1);
    expect(finalState.combatants[hostile.id]!.current.hp).toBe(hostile.base.maxHp - 6);
    expect(finalState.activation.reactionSlot[ronin.id]).toBe(0);
    expect(finalState.activation.reactionUses[ronin.id]?.[ENTITY_ID]).toBe(1); // still budgeted by the feature id, not the title.
  });

  test("control: a ranged MISS with NO Reliable floor deals no damage and offers nothing", () => {
    const raw = spawnRealRonin("ronin");
    const ronin = { ...raw, base: { ...raw.base, evasion: 30, armor: 0 }, pos: squareCell(0, 0) };
    const hostile = rangedHostile("hostile");
    const state = arena(hostile.id, ronin, hostile);
    const intent: RequestAttack = { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([5])), actorId: "authority", effects: { interactive: true, overlay } }));
    expect(r.steps.some((s) => s.op === "damage")).toBe(false);
  });

  test("a MELEE attack never offers Rebound at all — the match: { family: \"damage\", ranged: true } gate", () => {
    const raw = spawnRealRonin("ronin");
    const ronin = { ...raw, base: { ...raw.base, evasion: 0, armor: 0 }, pos: squareCell(0, 0) };
    const hostile = meleeHostile("hostile");
    const state = arena(hostile.id, ronin, hostile);
    const intent: RequestAttack = { type: "request_attack", attacker: hostile.id, target: { kind: "unit", id: ronin.id }, accuracy: 0 };
    // No third draw scripted — a Rebound offer consulted at all would exhaust the dice source.
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }));
    const damage = r.steps.find((s): s is DamageStep => s.op === "damage")!;
    expect(damage.resisted).toBe(false);
    expect(damage.final).toBe(5);
    expect(r.forcedAttacks ?? []).toHaveLength(0);
  });
});
