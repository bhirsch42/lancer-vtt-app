/**
 * Entry test — `t_bonded:1` (Bonded rank 1, "I'm Your Huckleberry"). FULLY MECHANIZED as of
 * `ll0-dsl-primitives-7` (two sessions): the pairwise bond is realized as two `modifier`
 * clauses, both keyed off the carrier's own "Bondmate" status instance (`StatusInstance.partner`,
 * `decisions/0054`):
 *   - a SELF clause — `saveCheckBonus: 1` gated on `{op:"adjacent_to", who:"self",
 *     relativeTo:"partner"}` — the carrier's own checks/saves gain +1 while adjacent to its
 *     designated Bondmate;
 *   - a RECIPROCAL clause — `confer: "bound_partner"` `saveCheckBonus: 1` — re-emitted onto
 *     EXACTLY the carrier's designated Bondmate (never a third adjacent squadmate).
 *
 * This entry test loads the shipped entry and proves, through the REAL talent gather path
 * (`pilotEffectIds`) and the REAL save/check fold sites (never a synthetic test-only overlay
 * entity), that:
 *   - the schema shape (self clause + confer clause);
 *   - REACHABILITY: `resolveContest`'s opposed-check fold applies the self clause's +1 ONLY
 *     while the carrier is adjacent to its bound Bondmate (`thread_spatial_into_save_check_folds`
 *     + the `adjacent_to` predicate);
 *   - REACHABILITY: the same fold applies the confer'd +1 to the Bondmate's OWN opposed check,
 *     never to a third adjacent ally (`confer_bound_partner_only` + `confer_reaches_save_check_folds`);
 *   - RAW's "+2 if both have the talent" falls out for free — two independent partner-scoped
 *     +1s summing to +2 with no separate stacking logic.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { SEED_OVERLAY, scriptedDiceSource, resolveContest } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_bonded:1";
const GM = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function placed(c: Combatant, pos: Combatant["pos"]): Combatant {
  return { ...c, pos };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

/** A carrier holding the REAL shipped `t_bonded:1` (via `pilotEffectIds` — the talent lane a
 * spawned pilot actually rides) plus a "Bondmate" status naming its bound partner. */
function bondedCarrier(id: string, partnerId: string, pos: Combatant["pos"]): Combatant {
  const c = placed(mech(id, { pilotEffectIds: [ENTITY_ID] }), pos);
  c.statuses = [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner: partnerId }];
  return c;
}

describe("t_bonded:1 — the pairwise bond via a self clause + a bound_partner confer clause", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as a self clause + a bound_partner confer clause", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        { kind: "modifier", condition: { op: "adjacent_to", who: "self", relativeTo: "partner" }, mod: { saveCheckBonus: 1 } },
        { kind: "modifier", confer: "bound_partner", mod: { saveCheckBonus: 1 } },
      ],
    });
  });

  test("REACHABILITY (thread_spatial_into_save_check_folds): the carrier's OWN opposed check gets +1 through the TALENT lane while adjacent to its bound Bondmate", () => {
    const x = bondedCarrier("X", "Y", squareCell(1, 0)); // adjacent to Y
    const y = placed(mech("Y"), squareCell(0, 0));
    const d = placed(mech("D", { allegiance: "npc" }), squareCell(5, 5));
    const s = arena(x, y, { ...d, kind: "npc" });
    const outcome = resolveContest({
      state: s,
      challenger: "X",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 1, 5]), // X: d20=10 + accuracy die=1 -> 11
      overlay,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(1);
    expect(outcome.step.challengerRoll.total).toBe(11);
  });

  test("no self bonus through the talent lane when the carrier is NOT adjacent to its bound Bondmate", () => {
    const x = bondedCarrier("X", "Y", squareCell(9, 9)); // far from Y
    const y = placed(mech("Y"), squareCell(0, 0));
    const d = placed(mech("D", { allegiance: "npc" }), squareCell(5, 5));
    const s = arena(x, y, { ...d, kind: "npc" });
    const outcome = resolveContest({
      state: s,
      challenger: "X",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 5]), // no accuracy die drawn — a stray die would throw
      overlay,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(0);
    expect(outcome.step.challengerRoll.total).toBe(10);
  });

  test("REACHABILITY (confer_bound_partner_only + confer_reaches_save_check_folds): the Bondmate's OWN opposed check gets the reciprocal +1 through the TALENT lane, never a third adjacent ally", () => {
    const x = bondedCarrier("X", "Y", squareCell(1, 0)); // X (the talent-holder) adjacent to Y (its bound Bondmate)
    const y = placed(mech("Y"), squareCell(0, 0));
    const z = placed(mech("Z"), squareCell(2, 0)); // a NON-partner ally, also adjacent to X
    const d = placed(mech("D", { allegiance: "npc" }), squareCell(5, 5));
    const s = arena(x, y, z, { ...d, kind: "npc" });

    // Y (the bound Bondmate) receives the confer'd +1 on ITS OWN opposed check.
    const yOutcome = resolveContest({
      state: s,
      challenger: "Y",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 1, 5]),
      overlay,
    });
    expect(yOutcome.step.challengerRoll.accuracy).toBe(1);

    // Z (adjacent to X, but NOT the designated Bondmate) receives nothing.
    const zOutcome = resolveContest({
      state: s,
      challenger: "Z",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 5]),
      overlay,
    });
    expect(zOutcome.step.challengerRoll.accuracy).toBe(0);
  });

  test("REGRESSION (confer/self-gate agreement): a carrier ALSO protecting a third combatant via an unrelated partner-bearing status (Projected-Shield-style) does NOT confer the Bondmate bonus onto that protected combatant — only the true Bondmate qualifies", () => {
    // X is bonded to Y (its real Bondmate) AND separately protecting Z via a status that
    // reuses the SAME `StatusInstance.partner` field for an unrelated relationship (the
    // shared-field design, `decisions/0054`) — mirrors the third-party-reactions protector
    // statuses (Projected Shield / Argonaut Shield, `reactionRegistry.ts`), which also stamp
    // `partner` with the protected ally's id. X, Y, Z, and a hostile D are all placed;
    // X-Y and X-Z are both footprint-adjacent so the confer gather's own same-side +
    // adjacency filters don't exclude Z on their own — only the Bondmate-identity check may.
    const x = bondedCarrier("X", "Y", squareCell(1, 0));
    x.statuses.push({ name: "Projected Shield", expiry: { kind: "until_removed" }, partner: "Z" });
    const y = placed(mech("Y"), squareCell(0, 0));
    const z = placed(mech("Z"), squareCell(2, 0)); // adjacent to X, protected by X, but NOT X's Bondmate
    const d = placed(mech("D", { allegiance: "npc" }), squareCell(5, 5));
    const s = arena(x, y, z, { ...d, kind: "npc" });

    // Z must NOT receive the confer'd bonus — Z is not X's Bondmate, just X's protectee.
    const zOutcome = resolveContest({
      state: s,
      challenger: "Z",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      // A correctly-gated resolution draws no accuracy die (Z gets none), so only [10, 5]
      // (d20 + the defender's own draw) should ever be consumed; the spare [6] is there so
      // an over-granting bug reads as a clean wrong-value assertion failure (accuracy 1,
      // total 16) instead of an opaque "scriptedDiceSource exhausted" throw.
      dice: scriptedDiceSource([10, 6, 5]),
      overlay,
    });
    expect(zOutcome.step.challengerRoll.accuracy).toBe(0);
    expect(zOutcome.step.challengerRoll.total).toBe(10);

    // Sibling check: Y (the REAL Bondmate) still receives the confer'd bonus with the
    // extra protector status in play — the fix must not collaterally break the true case.
    const yOutcome = resolveContest({
      state: s,
      challenger: "Y",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 1, 5]),
      overlay,
    });
    expect(yOutcome.step.challengerRoll.accuracy).toBe(1);
  });

  test("RAW's '+2 if both have the talent' falls out for free — two independent partner-scoped +1s fold into ONE combined saveCheckBonus, no separate stacking logic", () => {
    // BOTH X and Y hold t_bonded:1 and are bonded to each other, adjacent — so X's own fold
    // combines (a) X's own self clause (+1, adjacent to its Bondmate Y) and (b) Y's
    // reciprocal bound_partner confer (+1) into ONE saveCheckBonus of 2, not two separate
    // facets a caller has to add together.
    const x = bondedCarrier("X", "Y", squareCell(1, 0));
    const y = placed(bondedCarrier("Y", "X", squareCell(0, 0)), squareCell(0, 0));
    const d = placed(mech("D", { allegiance: "npc" }), squareCell(5, 5));
    const s = arena(x, y, { ...d, kind: "npc" });

    // Lancer's Accuracy die mechanic (`dice.ts`'s `roll`) draws ONE d6 PER POINT of
    // accuracy and keeps the SINGLE HIGHEST as the modifier — it is not a sum of
    // per-source dice. A saveCheckBonus of 1 (one contributing source) draws exactly one
    // d6; a saveCheckBonus of 2 (two contributing sources, this test) draws exactly two.
    // Ordering the scripted d6 draws small-then-large (1, 6) makes the two cases
    // unambiguous: a single-source fold could only ever read the first d6 (1, total 11);
    // reading the SECOND, larger d6 (6, total 16) is only possible if BOTH the self
    // clause AND the confer clause actually folded — proving the combine, not just one.
    const outcome = resolveContest({
      state: s,
      challenger: "X",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 1, 6, 5]),
      overlay,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(6);
    expect(outcome.step.challengerRoll.total).toBe(16);
  });
});
