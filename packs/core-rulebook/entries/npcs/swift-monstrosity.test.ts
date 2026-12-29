/**
 * Entry test — `npcf_swift_monstrosity` (Monstrosity, Trait, Free Action, 1/round), Core p.325.
 *
 * RAW, verified verbatim in `reference/lancer-core-book.txt` (the SWIFT block on the p.325 spread,
 * between BURROWER and TEMPERED HIDE): "[rules text omitted]
 * ." The purchased v3 fixture agrees (`npcf_swift_monstrosity`: `type: "Trait"`,
 * NO `base: true` — an OPTIONAL mutation, no tags, one `actions[]` entry `{activation: "Free",
 * frequency: "1/round"}`, which `spawn/npc.ts` freezes as a round cap on the minted row; the row has
 * no body, so that cap gates nothing and the turn-start clause's own cap is the one that works).
 *
 * Three things this file is built to discriminate, each of which had a live way to be wrong:
 *
 * 1. **TWO atoms, not one.** RAW's "as a free action" is TWO facts in this engine and the namespaces
 *    are deliberately un-merged: `grant_free_action_use` zeroes the COST, `grant_action_allowance`
 *    defeats the once-per-turn USE wall (Core p.65: "characters can only BOOST once per turn by
 *    default, but some systems or talents might grant a second BOOST as a free action"). With the
 *    earmark alone, a Monstrosity that had already Boosted this turn is REFUSED its Swift Boost —
 *    the exact case the rule exists for. The `applyBoost` arms below drive both gates separately.
 * 2. **The 1/round cap is real, and the case that proves it is real published content.** A stock
 *    Monstrosity takes one turn per round, so an entry test that never fields a multi-activation carrier
 *    cannot see a missing `consumeResourceOnApply` at all. `npct_ultra` is spawned here for exactly
 *    that reason — `npcf_shock_and_awe_ultra` gives it `extraActivations: 1`, two turn_starts in one
 *    round, and both the earmark and the allowance namespaces are swept clean at EVERY turn_start.
 *    Without the cap the Ultra gets TWO free Boosts a round where RAW gives it one.
 * 3. **The turn edge, and the hook ORDER inside it.** `driveActivation` runs the earmark/allowance
 *    brooms BEFORE firing the turn_start triggers; reversing that order silently sweeps this grant
 *    away. Every teeth arm below goes through the REAL `refereeCommand` activation, not an isolated
 *    `resolveLifecycleTrigger` fire, so that ordering is under test rather than assumed.
 *
 * **Real carrier, not an injection.** Swift is an OPTIONAL mutation, so it fields only via
 * `optionalFeatureIds`; a bare spawn must NOT carry it. Asserted below in both directions, with
 * `verifyEntryCarrier` accepting the real vector and REJECTING the named false-clear shape
 * (`pilotEffectIds: [<npc-feature-id>]`). No such injection appears anywhere in this file.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  findAffordance,
  freeActionUses,
  freeActionUseKey,
  grantedActionAllowanceBonus,
  grantedActionAllowanceKey,
  grantedAffordanceKeys,
  maxActivations,
  pcCountFor,
  resourceCapKey,
  type Combatant,
  type EncounterState,
  type ResourceDeltaStep,
  type TurnBudget,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  refereeCommand,
  resolveActivate,
  resolveLifecycleTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type LoadedOverlay,
  type NpcClassBlock,
  type RefereeCommandCtx,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_swift_monstrosity";
const ACTION_ID = `${ENTITY_ID}:0`;
const CAP_KEY = resourceCapKey(ENTITY_ID);
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/**
 * Spawn a REAL Monstrosity off the purchased v3 fixture. Swift is an OPTIONAL mutation, so it
 * fields only with `optionalFeatureIds`; `templateIds` fields the real `npct_ultra` template when
 * the multi-turn case is under test.
 */
function spawnRealMonstrosity(combatantId: string, opts: { swift?: boolean; ultra?: boolean } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const monstrosityClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!monstrosityClass) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId,
    npcClass: monstrosityClass,
    tier: 1,
    compendium,
    ...(opts.swift ? { optionalFeatureIds: [ENTITY_ID] } : {}),
    ...(opts.ultra ? { templateIds: ["npct_ultra"] } : {}),
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  return r.value;
}

/** Every `resource_delta` step a lifecycle fire at `point` emits for the Monstrosity. */
function resourceDeltasAt(mon: Combatant, point: "turn_start" | "turn_end", overlay: LoadedOverlay): ResourceDeltaStep[] {
  const state = arena(mon);
  const fired = resolveLifecycleTrigger({ state, point, carriers: [mon.id], input: diceInputSource(scriptedDiceSource([])), overlay });
  if (!fired) return [];
  return fired.steps.filter((s): s is ResourceDeltaStep => s.op === "resource_delta");
}

describe("npcf_swift_monstrosity — the Monstrosity's own turn opens holding ONE free BOOST (zero cost AND a bonus use), once per ROUND", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a turn-start clause granting BOTH the boost earmark and the boost allowance, capped 1/round", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "start_turn",
          consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          effect: [
            { op: "grant_free_action_use", verb: "boost" },
            { op: "grant_action_allowance", actionId: "boost" },
          ],
        },
      ],
    });
  });

  // ── reachability ───────────────────────────────────────────────────────────────────────────

  test("reachability: Swift is an OPTIONAL mutation — a base-spawned Monstrosity carries neither the feature nor its affordance row", () => {
    const bare = spawnRealMonstrosity("mon");
    expect(bare.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(grantedAffordanceKeys(bare.base.affordances)).not.toContain(ACTION_ID);
  });

  test("reachability: fielded WITH optionalFeatureIds, a real Monstrosity carries Swift in npcFeatureEffectIds (Trait — never equippedSystems) and verifyEntryCarrier ACCEPTS it", () => {
    const mon = spawnRealMonstrosity("mon", { swift: true });
    expect(mon.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(mon.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).not.toBe(true);
    expect(mon.base.pilotEffectIds ?? []).not.toContain(ENTITY_ID); // never a pilot-effect injection
    const state = arena(mon);
    expect(verifyEntryCarrier({ state, combatantId: "mon", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("reachability CONTROL: the pilotEffectIds shortcut FAILS — verifyEntryCarrier rejects it (the named ms_type_i_flight_system false-clear shape)", () => {
    const fake = combatant("fake", { allegiance: "npc", pilotEffectIds: [ENTITY_ID] });
    const verdict = verifyEntryCarrier({ state: arena(fake), combatantId: "fake", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    expect(verdict.kind).toBe("npc_feature");
    expect(verdict.ok === false && verdict.reason).toContain("is not carried by combatant");
  });

  test("the compendium action mints an affordance row this entry deliberately gives NO activation body — the row is advisory, and firing it is refused (demand passive_grant_row_disposition)", () => {
    const mon = spawnRealMonstrosity("mon", { swift: true });
    // `spawn/npc.ts` mints one record per merged feature action unconditionally, so the row exists
    // whatever the overlay authors, carrying the fixture's 1/round. No `tg_recharge` on Swift, so no
    // recharge target rides it.
    expect(findAffordance(mon.base.affordances, ACTION_ID)).toEqual({
      key: ACTION_ID,
      source: { kind: "granted", itemId: ENTITY_ID, index: 0 },
      cap: { grain: "round", max: 1 },
      name: "Swift",
    });
    // …and it has no body, because RAW makes Swift automatic rather than something the GM fires.
    // `enumerateActions` derives `resolvable` as `gatherActions(...).length > 0`, which walks only
    // `kind:"action"` clauses — so this renders as the non-fireable "GM adjudicates" row. If a
    // later author adds a `kind:"action"` clause here, THIS arm reddens and forces the re-think.
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ACTION_ID };
    expect(() =>
      resolveActivate({ state: arena(mon), intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    ).toThrow(/has no overlay action/);
  });

  // ── the fire point, in isolation ───────────────────────────────────────────────────────────

  test("turn_start emits EXACTLY the two resource grants onto the Monstrosity itself — the cost earmark and the bonus use — and nothing else", () => {
    const deltas = resourceDeltasAt(spawnRealMonstrosity("mon", { swift: true }), "turn_start", overlay);
    expect(deltas).toEqual([
      { op: "resource_delta", target: "mon", key: freeActionUseKey("boost"), delta: 1 },
      { op: "resource_delta", target: "mon", key: grantedActionAllowanceKey("boost"), delta: 1 },
    ]);
  });

  test("the 1/round cap spend is reported separately, on the resourceCapConsumeSteps channel refereeCommand folds into the applied command", () => {
    const state = arena(spawnRealMonstrosity("mon", { swift: true }));
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["mon"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (!fired) throw new Error("expected turn_start to fire for a Monstrosity carrying Swift");
    expect(fired.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "mon", key: CAP_KEY, delta: 1 }]);
  });

  test("THE EDGE DISCRIMINATOR: turn_END grants nothing — the free Boost is held from the OPENING of the turn, not handed over as it closes", () => {
    expect(resourceDeltasAt(spawnRealMonstrosity("mon", { swift: true }), "turn_end", overlay)).toEqual([]);
  });

  test("control: without the entry in the overlay, turn_start grants nothing (honest degrade — no free-floating engine behavior)", () => {
    expect(resourceDeltasAt(spawnRealMonstrosity("mon", { swift: true }), "turn_start", SEED_OVERLAY)).toEqual([]);
  });

  test("control: a Monstrosity fielded WITHOUT Swift gets no grant at its turn start, even with the entry live in the overlay", () => {
    expect(resourceDeltasAt(spawnRealMonstrosity("mon"), "turn_start", overlay)).toEqual([]);
  });

  // ── the REAL turn cycle, and the teeth ─────────────────────────────────────────────────────
  //
  // `driveActivation` runs `resetGrantedActionAllowancesInto` → `resetFreeActionUsesInto` →
  // `fireLifecycleTriggerInto({point:"turn_start"})`. The brooms clear LAST turn's leftovers and
  // must run BEFORE the trigger; reversing them sweeps this clause's grant away with nothing red
  // anywhere below the referee. These arms drive the genuine `activate_unit`/`end_turn`/`end_round`
  // chain so that ordering, and the cap's round-boundary reset, are actually under test.

  const CTX: RefereeCommandCtx = { actorId: "gm", dice: scriptedDiceSource(Array(64).fill(3)), overlay };

  function drive(state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState {
    const plan = refereeCommand(state, command, CTX);
    if (plan.rejection) throw new Error(`referee rejected ${command.type}: ${plan.rejection.message}`);
    return plan.finalState;
  }

  /** The acting combatant's live turn budget. */
  function acting(s: EncounterState): TurnBudget {
    const t = s.activation.turn;
    if (t.phase !== "acting") throw new Error(`expected someone to be mid-turn, phase is ${t.phase}`);
    return t.budget;
  }

  const res = (s: EncounterState, id: string) => s.combatants[id]!.current.resources;

  /** A started encounter holding the Monstrosity and one PC, with the PC's turn already spent. */
  function startedFight(mon: Combatant): EncounterState {
    let s = emptyEncounter("enc", "Arena");
    for (const c of [mon, combatant("pc1", { allegiance: "pc" })]) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    }
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    return drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
  }

  test("REAL TURN CYCLE: activating the Monstrosity plants BOTH halves and spends the 1/round cap — while leaving the raw action budget untouched, so nothing generic is lying around to buy a Skirmish", () => {
    const mon = spawnRealMonstrosity("mon", { swift: true });
    let s = startedFight(mon);
    expect(freeActionUses(res(s, "mon"), "boost")).toBe(0); // before its turn: nothing held.

    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(freeActionUses(res(s, "mon"), "boost")).toBe(1); // the zero-COST half
    expect(grantedActionAllowanceBonus(res(s, "mon"), "boost")).toBe(1); // the bonus-USE half
    expect(res(s, "mon")?.[CAP_KEY]).toBe(1); // the 1/round cap really was charged
    expect(acting(s).actions).toBe(2); // …and the raw budget was NOT inflated
  });

  test("TEETH: the grant pays for a real BOOST — full SPEED of movement for zero action points — and only for a Boost", () => {
    const mon = spawnRealMonstrosity("mon", { swift: true });
    let s = startedFight(mon);
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    const pointsBefore = acting(s).actions;
    const moveBefore = acting(s).move;

    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "mon" })).state;
    expect(acting(s).move).toBe(moveBefore + mon.base.speed); // real movement granted
    expect(acting(s).actions).toBe(pointsBefore); // …charged to nothing
    expect(freeActionUses(res(s, "mon"), "boost")).toBe(0); // the earmark was consumed, exactly once
  });

  test("TEETH, the ALLOWANCE half in isolation: the SECOND Boost of the same turn is admitted at all (RAW p.65) and costs a full action point; a THIRD is refused", () => {
    const mon = spawnRealMonstrosity("mon", { swift: true });
    let s = startedFight(mon);
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "mon" })).state; // free
    const pointsAfterFree = acting(s).actions;

    // Without `grant_action_allowance` this second Boost is REFUSED outright ("has already used
    // BOOST this turn") — the once-per-turn wall is a different gate from the cost earmark, and
    // this arm is the one that discriminates the two-atom clause from a one-atom one.
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "mon" })).state;
    expect(acting(s).actions).toBe(pointsAfterFree - 1); // paid for, because the earmark bought one use

    // The allowance was ONE bonus use, not unlimited.
    expect(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "mon" }).ok).toBe(false);
  });

  test("control: a Monstrosity fielded WITHOUT Swift pays a full action point for its first Boost and is refused a second — the whole delta above is this clause's", () => {
    const mon = spawnRealMonstrosity("mon");
    let s = startedFight(mon);
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    const pointsBefore = acting(s).actions;
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "mon" })).state;
    expect(acting(s).actions).toBe(pointsBefore - 1);
    expect(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "mon" }).ok).toBe(false);
  });

  // ── THE 1/ROUND ARM ────────────────────────────────────────────────────────────────────────

  test("premise check: a stock Monstrosity takes ONE turn a round and an npct_ultra one takes TWO — real published content, not a fixture hack, and the reason the cap can be observed at all", () => {
    const stock = spawnRealMonstrosity("mon", { swift: true });
    const ultra = spawnRealMonstrosity("mon", { swift: true, ultra: true });
    const s = arena(ultra, combatant("pc1", { allegiance: "pc" }));
    expect(pcCountFor(s)).toBe(1); // below `npcf_shock_and_awe_ultra`'s five-hostile third-turn threshold
    expect(ultra.base.extraActivations).toBe(1); // from `npcf_shock_and_awe_ultra`'s `activations` bonus
    expect(maxActivations(s, ultra)).toBe(2);
    expect(maxActivations(s, stock)).toBe(1);
  });

  test("THE 1/ROUND CAP: an ULTRA Monstrosity takes two turns in one round and gets ONE free Boost across BOTH — the second turn_start re-grants NOTHING, so that Boost costs a full action point", () => {
    const mon = spawnRealMonstrosity("mon", { swift: true, ultra: true });
    let s = startedFight(mon);

    // ── turn one of the round: granted, and spent.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(freeActionUses(res(s, "mon"), "boost")).toBe(1);
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "mon" })).state;
    expect(freeActionUses(res(s, "mon"), "boost")).toBe(0);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });

    // ── turn two of the SAME round. `resolveFreeActionUseReset` and the allowance broom both wipe
    // their namespaces at every turn_start, so the ONLY thing standing between this turn and a
    // second free Boost is `consumeResourceOnApply` — whose reset rides `end_round`, not this edge.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    // THE ARM, asserted FIRST so a missing cap reddens on the double-grant itself rather than
    // short-circuiting on the cap's own bookkeeping key one line earlier.
    expect(freeActionUses(res(s, "mon"), "boost")).toBe(0); // no second earmark
    expect(grantedActionAllowanceBonus(res(s, "mon"), "boost")).toBe(0); // …and no second allowance
    expect(res(s, "mon")?.[CAP_KEY]).toBe(1); // still spent — no round boundary has passed

    // …which is visible at the table as a Boost that costs the Monstrosity a real action point.
    const pointsBefore = acting(s).actions;
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "mon" })).state;
    expect(acting(s).actions).toBe(pointsBefore - 1);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });

    // ── the round boundary resets the cap, and the NEXT round re-grants: the cap is a cadence,
    // not a one-shot. (`resolveResourceCapReset` rides `driveEndRound`.)
    s = drive(s, { type: "end_round", actorId: "gm" });
    expect(res(s, "mon")?.[CAP_KEY] ?? 0).toBe(0);
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(freeActionUses(res(s, "mon"), "boost")).toBe(1);
    expect(grantedActionAllowanceBonus(res(s, "mon"), "boost")).toBe(1);
  });
});
