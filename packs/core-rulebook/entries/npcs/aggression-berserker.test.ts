/**
 * Entry test — `npcf_aggression_berserker` (Aggression, Berserker, Trait, Core p.293).
 *
 * RAW: "[rules text omitted]
 * ."
 *
 * **Re-authored in `npc-features-fielded-roster` Phase 13.3 — the forced Chain Axe attack is now a
 * REAL nested resolution, not an advisory.** Phase 9's shape mechanized the trigger + the per-round
 * cap and left the attack itself as a GM-facing `advisory` (no atom in the vocabulary could resolve
 * an attack or pick one random member of a live set). Phase 13.2 built both: `choose_random` (a
 * dice-drawn pick over an `AreaSelector`, self excluded) and `forced_attack` (queues a genuine
 * nested weapon-attack resolution the referee runs after this resolution settles, folding its
 * to-hit, damage, and the Chain Axe's own `on_crit` Shredded rider into the SAME resolution). This
 * test proves the DSL-level shape a real `resolve()` call produces: the clause fires, the latch
 * caps it, and the pick is drawn and queued — `r.forcedAttacks` and `r.warnings` are the pack-level
 * ceiling; the swing actually landing is proven at the referee tier (`backend/src/
 * npcForcedAttack.integration.test.ts`, `npcForcedAttackNonAttackSites.integration.test.ts`) and at
 * the CLI tier (`cli/proofs/prove-npc-features.test.ts` §13c/§13d).
 *
 * `match: { family: "damage", dealt: true }` (Open fork F3) is genuinely narrower than Phase 9's
 * bare `{ family: "damage" }` in one respect and wider in another the last session closed: the
 * clause now runs in the SETTLED-damage pass, after mitigation, so a hit Armor/Resistance reduces
 * to 0 final damage no longer burns the latch or queues an attack (Phase 9 did fire on it — a
 * genuine over-grant against RAW's "after TAKING damage" that `dealt` corrects). Per Phase 13.3a,
 * this same clause now also fires at every non-attack damage site (burn, terrain, mine, bulldoze,
 * GM damage) through `resolveDamageTrigger`'s identical `dealt` gate — proven against this SHIPPED entry in
 * `backend/src/npcForcedAttackNonAttackSites.integration.test.ts`, not repeated
 * here; this file only drives the attack path, as it always has.
 *
 * The `consumeResourceOnApply` per-round cap facet gates and spends at every damage-family fire
 * site, the attack path's settled-damage pass included (BC-012, `event-engine-costs` 1.5), and this
 * entry caps on it (`event-engine-costs` 6.2): the "latch" is the `consume_cap:aggression` counter
 * on the Berserker, ticked once by the firing and cleared by the round sweep. No marker status.
 */
import { resolutionNote } from "@lancer-vtt/shared";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  squareCell,
  type Combatant,
  resourceCapKey,
  type DamageStep,
  type EncounterState,
  type ResourceDeltaStep,
  type ToHitStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolveResourceCapReset,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena as bareArena, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_aggression_berserker";
const CHAIN_AXE = "npcf_chain_axe_berserker";
const LATCH = resourceCapKey("aggression");
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Berserker (tier 1) off the purchased v3 fixture. Aggression is a BASE Trait — no optionalFeatureIds needed. */
function spawnRealBerserker(combatantId: string, pos?: Combatant["pos"]): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_berserker");
  if (!cls) throw new Error("npcc_berserker not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: cls, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_berserker: ${r.error}`);
  return pos !== undefined ? { ...r.value, pos } : r.value;
}

/** A hostile mech with a genuinely RANGED weapon — Aggression's trigger is any damage, so the vector is deliberately arbitrary. */
function hostile(id: string, pos: Combatant["pos"] = squareCell(3, 0)): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [{ id: "mw_test_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos,
  };
}

/** An allied NPC — a valid Aggression candidate (RAW is side-blind: "hostile or allied"). */
function ally(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { allegiance: "npc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos,
  };
}

/**
 * A Berserker with Stampede Defense's Resistance stripped out of the way — this test is about
 * the Aggression latch and pick, not mitigation math, and the shipped Stampede entry is NOT in this
 * overlay anyway (only `SEED_OVERLAY` + this entry are). Zeroed evasion so the scripted d20 always
 * hits; `armor` is overridable per-test (0 by default, exact damage math).
 */
function berserker(opts: { armor?: number } = {}): Combatant {
  const raw = spawnRealBerserker("bers");
  return { ...raw, base: { ...raw.base, evasion: 0, armor: opts.armor ?? 0 }, pos: squareCell(0, 0) };
}

/** Arena + activate the ATTACKER's turn — `gatherReaction`/`gatherSettledDamageOutcome` early-return unless `activation.turn.phase === "acting"`. */
function arena(attackerId: string, ...cs: Combatant[]): EncounterState {
  return unwrap(applyEncounter(bareArena(...cs), { type: "activate_unit", actorId: "gm", combatantId: attackerId })).state;
}

/** One ranged hit on the Berserker, dice scripted: [to-hit d20, damage d6, ...any choose_random pick die]. */
function hitTheBerserker(state: EncounterState, overlay: Record<string, unknown>, dice: number[] = [10, 5]): Resolved {
  const intent: RequestAttack = { type: "request_attack", attacker: "hostile", target: { kind: "unit", id: "bers" }, accuracy: 0 };
  return resolvedOrThrow(
    resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { interactive: false, overlay: overlay as never } }),
  );
}

/** The cap uses this resolution spent on the Aggression latch (`resourceCapConsumeSteps`, settled at the attack's end). */
function latchAdds(r: Resolved): ResourceDeltaStep[] {
  return (r.resourceCapConsumeSteps ?? []).filter((s) => s.key === LATCH);
}

/** The latch's counter on the Berserker. */
function latched(state: EncounterState): number {
  return state.combatants.bers!.current.resources?.[LATCH] ?? 0;
}

/** Apply a resolution with its cap steps, as the referee folds them (`refereeIntent.ts`). */
function applyHit(state: EncounterState, r: Resolved): EncounterState {
  return unwrap(applyEncounter(state, { ...r.command, steps: [...r.command.steps, ...(r.resourceCapConsumeSteps ?? [])] })).state;
}

/** The referee's own round-boundary cap sweep (`resolveResourceCapReset`), by hand. */
function endTheRound(state: EncounterState): EncounterState {
  const reset = resolveResourceCapReset({ state, carriers: Object.keys(state.combatants) });
  return reset === null ? state : unwrap(applyEncounter(state, reset.command)).state;
}

describe("npcf_aggression_berserker — the settled-damage trigger, the once-per-round latch, and a REAL forced Chain Axe attack", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a settled-damage trigger -> choose_random -> forced_attack(Chain Axe), capped 1/round", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "damage",
          match: { family: "damage", dealt: true },
          consumeResourceOnApply: { key: "aggression", max: 1 },
          effect: [
            {
              op: "choose_random",
              in: { shape: "disk", size: 1, origin: "self", select: "character" },
              as: "target",
              effect: [{ op: "forced_attack", weapon: CHAIN_AXE }],
            },
          ],
        },
      ],
    });
    // The clause is NON-optional by ABSENCE, not by `optional: false` — `compileAuthoredOffers`
    // keys on `optional !== true`, and an explicit `false` would read identically but invite a
    // future reader to think a prompt was considered and declined. Pinned so it stays absent.
    const clause = shipped.effects[0] as { optional?: unknown; protector?: unknown };
    expect(clause.optional).toBeUndefined();
    expect(clause.protector).toBeUndefined();
  });

  test("reachability: a real Berserker carries Aggression in npcFeatureEffectIds (Trait — never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const bers = spawnRealBerserker("bers");
    expect(bers.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(bers.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    const verdict = verifyEntryCarrier({ state: bareArena(bers), combatantId: "bers", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("the WRONG carrier vector FAILS reachability — the same Berserker with Aggression moved to pilotEffectIds is rejected", () => {
    const raw = spawnRealBerserker("bers");
    const miscarried: Combatant = {
      ...raw,
      base: {
        ...raw.base,
        npcFeatureEffectIds: (raw.base.npcFeatureEffectIds ?? []).filter((id) => id !== ENTITY_ID),
        pilotEffectIds: [ENTITY_ID],
      },
    };
    const verdict = verifyEntryCarrier({ state: bareArena(miscarried), combatantId: "bers", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error("unreachable — narrowing for the reason string below");
    expect(verdict.kind).toBe("npc_feature");
    expect(verdict.reason).toContain("npcFeatureEffectIds");

    // **And this is exactly why `verifyEntryCarrier` has to be the gate.** The lying fixture
    // still FIRES: `combatantEffectIds` unions `pilotEffectIds`/`frameEffectIds`/
    // `pilotGearEffectIds`/`npcFeatureEffectIds` into ONE list before the settled-damage gather
    // runs, so a test that injected this id via `pilotEffectIds` would read green while proving
    // nothing whatsoever about a real spawned Berserker. Pinned, not hidden — a `pilotEffectIds:
    // [<npc-feature-id>]` fixture is a red flag precisely because it does not fail on its own.
    const state = arena("hostile", miscarried, hostile("hostile"));
    expect(latchAdds(hitTheBerserker(state, overlay))).toHaveLength(1);
  });

  test("real damage with ONE adjacent ally as the sole candidate: the FIRST hit of the round fires Aggression — the latch lands, the pick draws NO die (one candidate), and a genuine forced Chain Axe attack is queued against the ally (RAW is side-blind: hostile OR allied)", () => {
    const buddy = ally("ally", squareCell(1, 0)); // adjacent to bers(0,0); hostile stays at range (3,0) — not a candidate
    const state = arena("hostile", berserker(), hostile("hostile"), buddy);
    const r = hitTheBerserker(state, overlay);

    // The damage really landed (this is a genuine damage event, not a synthetic fire).
    const damage = r.steps.find((s): s is DamageStep => s.op === "damage")!;
    expect(damage.final).toBe(5);

    expect(latchAdds(r)).toEqual([{ op: "resource_delta", target: "bers", key: LATCH, delta: 1 }]);

    // The pick and the clause that fired ride the queued attack; the referee records them on its `link` step.
    expect(r.forcedAttacks).toEqual([{ attacker: "bers", target: "ally", weapon: CHAIN_AXE, feature: { name: ENTITY_ID, carrier: "bers" }, pick: { from: ["ally"] } }]);

    expect(latched(applyHit(state, r))).toBe(1);
  });

  test("MELEE damage fires it too, and the side-blind pick can retaliate against the ATTACKER — the deliberately ABSENT `ranged` gate on `match`, discriminated behaviourally", () => {
    // RAW is unqualified ("After taking damage for the first time each round"), so `match` is
    // `{ family: \"damage\", dealt: true }` and `ranged` is DELIBERATELY absent — unlike
    // `npcf_rebound_ronin`, whose Reaction is ranged-only. The brawler stands adjacent (a Threat 1
    // weapon needs to be in reach), which makes it the SOLE Aggression candidate too: nothing in
    // `select: \"character\"` exempts the attacker itself.
    const brawler: Combatant = {
      ...hostile("hostile", squareCell(1, 0)),
      base: {
        ...hostile("hostile").base,
        weapons: [{ id: "mw_test_axe", name: "Axe", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 }],
      },
    };
    const state = arena("hostile", berserker(), brawler);
    const r = hitTheBerserker(state, overlay);

    // Non-vacuity: the swing really was MELEE and really connected, so a green here cannot come
    // from an empty resolution or from the arm silently firing a ranged attack after all.
    const toHit = r.steps.find((st): st is ToHitStep => st.op === "to_hit")!;
    expect(toHit.target).toBe("bers");
    expect(state.combatants.hostile!.base.weapons![0]!.range).toEqual([{ kind: "threat", val: 1 }]);
    expect(r.steps.find((st): st is DamageStep => st.op === "damage")!.final).toBe(5);

    expect(latchAdds(r)).toHaveLength(1);
    expect(r.forcedAttacks).toEqual([{ attacker: "bers", target: "hostile", weapon: CHAIN_AXE, feature: { name: ENTITY_ID, carrier: "bers" }, pick: { from: ["hostile"] } }]);
  });

  test("a RELIABLE MISS still deals damage, so it fires Aggression: the floor gets past Armor 0, the latch lands, the forced Chain Axe attack is queued", () => {
    // `damage-family-attack-path-holes`: the Reliable floor opens no reaction window, but its
    // settled pass reads `dealt` off the floor exactly as a hit does. Before that project a
    // missed Reliable shot dealt 2 and Aggression stayed silent.
    const reliableShooter: Combatant = {
      ...hostile("hostile"),
      base: {
        ...hostile("hostile").base,
        weapons: [{ id: "mw_test_rifle", name: "Reliable Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 2 }],
      },
    };
    const raw = berserker();
    const dodgy: Combatant = { ...raw, base: { ...raw.base, evasion: 30 } };
    const state = arena("hostile", dodgy, reliableShooter, ally("ally", squareCell(1, 0)));
    const r = hitTheBerserker(state, overlay, [10]); // d20 10 misses evasion 30; the floor draws no die

    expect(r.steps.find((st): st is ToHitStep => st.op === "to_hit")!.result).toBe("miss");
    expect(r.steps.find((st): st is DamageStep => st.op === "damage")!.final).toBe(2);
    expect(latchAdds(r)).toHaveLength(1);
    expect(r.forcedAttacks).toEqual([{ attacker: "bers", target: "ally", weapon: CHAIN_AXE, feature: { name: ENTITY_ID, carrier: "bers" }, pick: { from: ["ally"] } }]);
  });

  test("fully-soaked damage: Armor reduces the hit to 0 final — the settled-damage `match.dealt` gate does NOT fire the clause at all (no latch, no pick, no forced attack)", () => {
    // 1d6 = 1, minus Armor 1 = 0 final. `dealt` reads false, so the WHOLE clause is skipped —
    // this is Open fork F3's ruling, and a genuine narrowing versus the Phase 9 shape (which fired
    // even on a fully-absorbed hit, an over-grant against RAW's \"after TAKING damage\").
    const state = arena("hostile", berserker({ armor: 1 }), hostile("hostile"));
    const r = hitTheBerserker(state, overlay, [10, 1]);
    expect(r.steps.find((s): s is DamageStep => s.op === "damage")!.final).toBe(0);
    expect(latchAdds(r)).toHaveLength(0);
    expect(r.forcedAttacks ?? []).toHaveLength(0);
  });

  test("no adjacent character at all: the latch STILL burns (RAW keys the cap on taking damage, not on an attack happening) but choose_random finds no candidate — no forced attack, an honest no-op warning, nothing thrown", () => {
    const state = arena("hostile", berserker(), hostile("hostile")); // hostile at range (3,0); nobody adjacent to bers
    const r = hitTheBerserker(state, overlay);
    expect(latchAdds(r)).toHaveLength(1);
    expect(r.forcedAttacks ?? []).toHaveLength(0);
    expect(r.warnings).toContain(resolutionNote("Berserker · Aggression: no one adjacent, no attack"));
  });

  test("the per-round cap CAPS: a SECOND hit in the same round does not re-fire (no second latch, no second pick, no second forced attack)", () => {
    const buddy = ally("ally", squareCell(1, 0));
    const state = arena("hostile", berserker(), hostile("hostile"), buddy);
    const first = hitTheBerserker(state, overlay);
    expect(latchAdds(first)).toHaveLength(1);
    expect(first.forcedAttacks).toHaveLength(1);
    const afterFirst = applyHit(state, first);

    const second = hitTheBerserker(afterFirst, overlay);
    // The second hit still lands — only Aggression is capped, not the damage.
    expect(second.steps.find((s): s is DamageStep => s.op === "damage")!.final).toBe(5);
    expect(latchAdds(second)).toHaveLength(0);
    expect(second.forcedAttacks ?? []).toHaveLength(0);

    const afterSecond = applyHit(afterFirst, second);
    expect(latched(afterSecond)).toBe(1);
    expect(afterSecond.combatants.bers!.current.hp).toBe(afterFirst.combatants.bers!.current.hp - 5);
  });

  /**
   * **Mechanism pin: the cap is the only gate.** With `consumeResourceOnApply` stripped, the second
   * hit of the round fires Aggression again; nothing else (no marker, no idempotent status) holds it.
   */
  test("mechanism pin: with the cap stripped, a second hit in the round re-fires — the cap alone carries \"first time each round\"", () => {
    const uncapped = { ...shipped, effects: [{ ...(shipped.effects[0] as object) }] } as typeof shipped;
    delete (uncapped.effects[0] as { consumeResourceOnApply?: unknown }).consumeResourceOnApply;
    const uncappedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: uncapped };

    const state = arena("hostile", berserker(), hostile("hostile"), ally("ally", squareCell(1, 0)));
    const first = hitTheBerserker(state, uncappedOverlay);
    expect(first.forcedAttacks).toHaveLength(1);
    expect(hitTheBerserker(applyHit(state, first), uncappedOverlay).forcedAttacks).toHaveLength(1);
  });

  test("NEGATIVE ARM across the round boundary: the round sweep clears the latch and the NEXT round's first hit re-fires Aggression", () => {
    const state = arena("hostile", berserker(), hostile("hostile"));
    const first = hitTheBerserker(state, overlay);
    const afterFirst = applyHit(state, first);
    expect(latched(afterFirst)).toBe(1);

    // Still capped, one instant before the boundary.
    expect(latchAdds(hitTheBerserker(afterFirst, overlay))).toHaveLength(0);

    const nextRound = endTheRound(afterFirst);
    expect(latched(nextRound)).toBe(0);

    // Re-armed: the first hit of the NEW round fires again.
    const third = hitTheBerserker(nextRound, overlay);
    expect(latchAdds(third)).toHaveLength(1);
  });

  test("envelope: OUTSIDE sequenced combat (no turn in the acting phase) the damage window never runs at all — Aggression does not fire", () => {
    // `bareArena` never activates anyone, so `activation.turn.phase !== "acting"` and both
    // `gatherReaction`/`gatherSettledDamageOutcome` early-return. This is the Q2/coverage envelope
    // stated in the entry module's doc comment: attack damage during sequenced combat only (non-attack sites are
    // proven separately, `npcForcedAttackNonAttackSites.integration.test.ts`).
    const state = bareArena(berserker(), hostile("hostile"));
    const r = hitTheBerserker(state, overlay);
    expect(r.steps.find((s): s is DamageStep => s.op === "damage")!.final).toBe(5);
    expect(latchAdds(r)).toHaveLength(0);
  });
});
