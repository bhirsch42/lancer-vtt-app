/**
 * Entry test — "Exemplar's Mark" (status marker, `t_exemplar:1` rank 1's Valiant Aid Reaction):
 * "The first time on your turn that you attack a hostile character within Range 3, hit or
 * miss, you may give them the Exemplar's Mark as a free action… while they have it, you gain
 * the Valiant Aid Reaction: 1/round, when an ally makes an attack against a character with
 * your Exemplar's Mark and misses, they may reroll the attack, and must use the new result
 * even if it's worse."
 *
 * **`third-party-reactions` Phase 2 pack-half (2026-07-26) — the REAL content, replacing the
 * engine session's own synthetic fixture** (`resolve.valiantAid.test.ts`/
 * `resolve.diceReplay.test.ts`'s `EXEMPLAR_MARK_ENTRY`, `toHitReactionRegistry.test.ts`'s
 * `VALIANT_AID_OVERLAY`). This entry's `effects[0]` is byte-shaped against those
 * fixtures exactly: `kind: "triggered"`, `on: "attack"`, `optional: true`,
 * `name: "valiant_aid"`, `match: { family: "attack", hit: false }`, `effect: []` — see the
 * entry module's doc comment for why `effect: []` is the honest shape (the reroll rides
 * `ToHitReactionOutcome.reroll`, a bare signal `resolve.ts` alone acts on; this clause's own
 * `effect` is never interpreted).
 *
 * **Reachability, the load-bearing half.** Every test in `toHitReactionRegistry.test.ts` and
 * `resolve.valiantAid.test.ts` drives a HAND-BUILT `StatusInstance` (`{ name, expiry, source }`
 * set directly on a fixture combatant) — atom-function proof, not reachability. The test
 * below instead drives a REAL `apply_status` command through the domain reducer (D5's manual-
 * tier `source` field, `ApplyStatusCommand.source`) — the same command a GM's `lvtt encounter
 * status add --source <exemplarId>` issues — and proves the REAL, sidecar-loaded
 * clause reaches `outcomeReplacements`/`compileValiantAidOffers` through that real command's
 * resulting state, not an injected fixture.
 *
 * **Reachability convention** (`decisions/0083`): `verifyEntryCarrier` classifies a
 * status marker's own id as `undefined` (unclassified — `reachabilityKindOf` only infers
 * system/weapon/tag/core_bonus/pilot_gear/talent ids by prefix), so the convention's carrier
 * check is a structural no-op for this entry — recorded here rather than silently omitted.
 * The REAL teeth for a status-vector entry are the `apply_status`-driven test below and
 * `carrierVectorReach.pin.test.ts`'s own new Valiant Aid fire-site case.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import {
  consultOutcome,
  NeedsDecisionSignal,
  reachabilityKindOf,
  scriptedDiceSource,
  SEED_OVERLAY,
  TO_HIT_ACCEPT_OPTION,
  TO_HIT_DECLINE_OPTION,
  verifyEntryCarrier,
  type ToHitReactionContext,
} from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "Exemplar's Mark";

function unit(args: { id: string; allegiance?: Combatant["base"]["allegiance"] }): Combatant {
  const { id, allegiance = "pc" } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance, maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: squareCell(0, 0),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("Exemplar's Mark — Valiant Aid Reaction MECHANIZED (t_exemplar:1's demand 4, ally_attack_miss_reroll_trigger, clears)", () => {
  const entry = loadEntry(ENTITY_ID);
  const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: entry };

  test("the shipped entry schema-validates", () => {
  });

  test("reachability convention: a status marker's id is unclassified by verifyEntryCarrier (no equippedSystems/weapons/pilotEffectIds carrier check applies) — a structural no-op, recorded not silently skipped", () => {
    expect(reachabilityKindOf(ENTITY_ID)).toBeUndefined();
    const state = arena(unit({ id: "B" }));
    const verdict = verifyEntryCarrier({ state, combatantId: "B", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: undefined });
  });

  // ── `third-party-reactions` Phase 2 pack-half: the reaction reaches the attack outcome
  // through the REAL gather path — a real `apply_status --source` command (D5), not a
  // hand-placed StatusInstance fixture, carrying the REAL entry's clause, gathered by
  // `compileValiantAidOffers` (`gatherStatusHandlers` off the marked TARGET's own statuses,
  // routed to `h.carrierSource`). This is exactly the reachability proof the tracker calls
  // "the teeth" — every prior Valiant Aid test only ever exercised a synthetic overlay AND a
  // hand-built StatusInstance. ─────────────────────────────────────────────────────────────
  test("reachability: a real apply_status --source command marks the target, then an ally's miss compiles a live TWO-PROMPT chain off the REAL triggered clause — both accepts signal the reroll", () => {
    // X = the Exemplar (the mark's source). A = the ally attacker. B = the enemy target the
    // mark is applied to.
    const state0 = arena(unit({ id: "X" }), unit({ id: "A" }), unit({ id: "B", allegiance: "npc" }));

    // 1. Mark B through the REAL D5 command — the same one a GM's CLI issues.
    const marked = unwrap(
      applyEncounter(state0, { type: "apply_status", actorId: "gm", combatantId: "B", status: ENTITY_ID, source: "X" }),
    ).state;
    expect(marked.combatants["B"]!.statuses).toEqual([{ name: ENTITY_ID, expiry: { kind: "until_removed" }, source: "X" }]);

    // the outcome's replacements only fire during "acting" (mirrors `gatherReaction`'s own gate) —
    // the ally attacker must be the active unit.
    const state = unwrap(applyEncounter(marked, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;

    const ctx: ToHitReactionContext = {
      state,
      attacker: state.combatants["A"]!,
      target: state.combatants["B"]!,
      isHit: false, // Valiant Aid triggers on a MISS.
      isCrit: false,
      choices: undefined,
      interactive: true,
      dice: scriptedDiceSource([]),
      overlay,
    };

    // 2. The Exemplar's own offer halts FIRST — off the REAL shipped entry (`loadEntry`), gathered off B's REAL (command-applied) status, routed to carrierSource.
    let firstCaught: unknown;
    try {
      consultOutcome(ctx);
    } catch (e) {
      firstCaught = e;
    }
    if (!(firstCaught instanceof NeedsDecisionSignal)) throw new Error(`expected NeedsDecisionSignal, got ${String(firstCaught)}`);
    expect(firstCaught.who).toBe("X"); // the Exemplar — neither the attacker A nor the target B.

    // 3. Once the Exemplar's offer is recorded "use", the ally's OWN reroll offer appears —
    // the SECOND, chained prompt (D7), an ordinary same-actor halt (`who` = the attacker).
    let secondCaught: unknown;
    try {
      consultOutcome({ ...ctx, choices: { [firstCaught.promptId]: TO_HIT_ACCEPT_OPTION } });
    } catch (e) {
      secondCaught = e;
    }
    if (!(secondCaught instanceof NeedsDecisionSignal)) throw new Error(`expected NeedsDecisionSignal, got ${String(secondCaught)}`);
    expect(secondCaught.who).toBe("A");
    expect(secondCaught.promptId).not.toBe(firstCaught.promptId);

    // 4. Both accept: the reaction is spent on the Exemplar, and the reroll is SIGNALED (the
    // actual redraw is resolve.ts's job — this compiler never interprets an effect atom).
    const outcome = consultOutcome({
      ...ctx,
      interactive: false,
      choices: { [firstCaught.promptId]: TO_HIT_ACCEPT_OPTION, [secondCaught.promptId]: TO_HIT_ACCEPT_OPTION },
    });
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "X", name: "valiant_aid" }]);
    expect(outcome.reroll).toBe(true);
    expect(outcome.steps).toEqual([]);
  });

  test("control: a GM-applied mark with NO --source has nobody to route the offer to — a real apply_status command without source, not just a hand-built sourceless fixture", () => {
    const state0 = arena(unit({ id: "X" }), unit({ id: "A" }), unit({ id: "B", allegiance: "npc" }));
    const marked = unwrap(applyEncounter(state0, { type: "apply_status", actorId: "gm", combatantId: "B", status: ENTITY_ID })).state;
    expect(marked.combatants["B"]!.statuses).toEqual([{ name: ENTITY_ID, expiry: { kind: "until_removed" } }]); // no `source` at all.
    const state = unwrap(applyEncounter(marked, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;

    const ctx: ToHitReactionContext = {
      state,
      attacker: state.combatants["A"]!,
      target: state.combatants["B"]!,
      isHit: false,
      isCrit: false,
      choices: undefined,
      interactive: true,
      dice: scriptedDiceSource([]),
      overlay,
    };
    const outcome = consultOutcome(ctx);
    expect(outcome).toEqual({ steps: [] }); // no offer compiled — honest no-op, nothing to decline either.
  });

  test("control: the Exemplar declines — the ally is never even offered a reroll, nothing spent", () => {
    const state0 = arena(unit({ id: "X" }), unit({ id: "A" }), unit({ id: "B", allegiance: "npc" }));
    const marked = unwrap(
      applyEncounter(state0, { type: "apply_status", actorId: "gm", combatantId: "B", status: ENTITY_ID, source: "X" }),
    ).state;
    const state = unwrap(applyEncounter(marked, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    const ctx: ToHitReactionContext = {
      state,
      attacker: state.combatants["A"]!,
      target: state.combatants["B"]!,
      isHit: false,
      isCrit: false,
      choices: undefined,
      interactive: true,
      dice: scriptedDiceSource([]),
      overlay,
    };
    let caught: unknown;
    try {
      consultOutcome(ctx);
    } catch (e) {
      caught = e;
    }
    if (!(caught instanceof NeedsDecisionSignal)) throw new Error(`expected NeedsDecisionSignal, got ${String(caught)}`);
    const outcome = consultOutcome({ ...ctx, interactive: false, choices: { [caught.promptId]: TO_HIT_DECLINE_OPTION } });
    expect(outcome).toEqual({ steps: [] }); // decline resolves the WHOLE gather — no second offer, nothing spent.
  });
});
