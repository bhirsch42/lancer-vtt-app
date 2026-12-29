/**
 * Confer generalization for t_bonded:1 ("I'm Your Huckleberry"): a bound partner's mech skill
 * checks and saves gain the Bondmate's boon.
 *
 * The three engine gaps this suite pins:
 *
 * 1. **`confer_reaches_save_check_folds`** — `gatherConferredModifiers` was invoked ONLY from
 *    `resolve/attackModifiers.ts`'s attack-accuracy folds; the three save/check fold
 *    sites (`interpretForceSaveRoll`, `saves.ts` save_ends, `contest.ts` opposed check)
 *    gathered the carrier's OWN modifiers only, so a confer'd `saveCheckBonus` validated
 *    against the schema but reached no runtime fold. All three now fold in the conferred
 *    modifiers. Proven end-to-end through `resolveContest` (a real production driver).
 * 2. **`confer_bound_partner_only`** — a fourth `confer` mode (`"bound_partner"`) re-emits
 *    onto EXACTLY the carrier's designated Bondmate (`StatusInstance.partner`,
 *    the relationship pointer), never every footprint-adjacent squadmate. RAW's Bonded boon is a
 *    pairwise bond, not a squad-wide aura. Proven directly at `gatherConferredModifiers`.
 *    Adjacency (footprint range 1) is still enforced by the gather itself.
 * 3. **`thread_spatial_into_save_check_folds`** — the self-benefit's own "while you are
 *    adjacent [to your Bondmate]" gate. Closed via a NEW pairwise `adjacent_to` predicate
 *    (`predicate.ts` — reads REAL map geometry via `combatantRange`, never the `spatial`
 *    op's recorded-input seam, so it needs no new plumbing threaded into the three fold
 *    sites' `attackPredicateContext`) PLUS a new `bondmatePartner(state, actorId)` reader
 *    threaded onto `seedPilotModifiers`'s `partner` kwarg at all three fold sites —
 *    mirroring `grapplePartner`'s existing `pilot_modifier_partner_binding` precedent
 *    exactly — a shipped seam reused rather than new vocabulary. Proven end-to-end through
 *    `resolveContest`, `interpretEffect`
 *    (`force_save`), and `resolveSaveEnds` — the three real fold sites the demand named.
 *
 * Synthetic fixtures only — the pack re-author of t_bonded:1 is a separate gated window.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolveContest } from "./contest";
import { resolveSaveEnds } from "./saves";
import { SEED_OVERLAY, gatherConferredModifiers, interpretEffect, type EffectAtom, type EffectContext } from "./effects";
import type { OverlayEntry } from "./effects";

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

// t_bonded:1's full shape: a SELF clause (gated on "adjacent to my Bondmate") plus the
// reciprocal half — the carrier confers +1 Accuracy on its bound Bondmate's checks and
// saves. `confer: "bound_partner"` re-emits onto the ONE designated partner only; no
// `saveScope` (RAW: ANY mech skill check or save). Ally-exclusive — the confer clause never
// folds into the carrier's own gather (`modifiersFromRefs`'s ally-exclusive skip), so the
// self clause is the ONLY source of the carrier's own +1.
const BONDED: OverlayEntry = {
  id: "Test Bonded Huckleberry",
  effects: [
    { kind: "modifier", condition: { op: "adjacent_to", who: "self", relativeTo: "partner" }, mod: { saveCheckBonus: 1 } },
    { kind: "modifier", confer: "bound_partner", mod: { saveCheckBonus: 1 } },
  ],
};
const OVERLAY = { ...SEED_OVERLAY, [BONDED.id]: BONDED };

// A carrier X holding the Bonded talent + a Bondmate status bound to `partnerId`.
function bondedCarrier(id: string, partnerId: string, pos: Combatant["pos"]): Combatant {
  const c = placed(mech(id, { pilotEffectIds: [BONDED.id] }), pos);
  c.statuses = [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner: partnerId }];
  return c;
}

describe("Family 3 — confer_bound_partner_only (gatherConferredModifiers scoping)", () => {
  test("re-emits ONLY onto the carrier's designated Bondmate, not a third adjacent ally", () => {
    const x = bondedCarrier("X", "Y", squareCell(1, 0));
    const y = placed(mech("Y"), squareCell(0, 0)); // the bound partner, adjacent
    const z = placed(mech("Z"), squareCell(2, 0)); // a NON-partner ally, also adjacent to X
    const s = arena(x, y, z);

    // Y (the bound partner) receives the conferred saveCheckBonus.
    const toY = gatherConferredModifiers(s, "Y", OVERLAY);
    expect(toY.filter((m) => m.effect.confer === "bound_partner").length).toBe(1);

    // Z (adjacent same-side, but NOT the bound partner) receives nothing — the pairwise
    // bond does not leak onto a squadmate.
    const toZ = gatherConferredModifiers(s, "Z", OVERLAY);
    expect(toZ.filter((m) => m.effect.confer === "bound_partner").length).toBe(0);
  });

  test("adjacency still gates it — a non-adjacent Bondmate receives nothing", () => {
    const x = bondedCarrier("X", "Y", squareCell(9, 9)); // far from Y
    const y = placed(mech("Y"), squareCell(0, 0));
    const s = arena(x, y);
    const toY = gatherConferredModifiers(s, "Y", OVERLAY);
    expect(toY.filter((m) => m.effect.confer === "bound_partner").length).toBe(0);
  });

  test("the carrier's OWN fold never sees its bound_partner boon (ally-exclusive)", () => {
    const x = bondedCarrier("X", "Y", squareCell(1, 0));
    const y = placed(mech("Y"), squareCell(0, 0));
    const s = arena(x, y);
    // gatherConferredModifiers(state, X) asks what X's neighborhood confers onto X — Y holds
    // no conferring talent, so X gets nothing. (X's own ordinary gather also skips the
    // ally-exclusive clause; that's the `modifiersFromRefs` filter, exercised via the fold below.)
    expect(gatherConferredModifiers(s, "X", OVERLAY).length).toBe(0);
  });
});

describe("Family 3 — confer_reaches_save_check_folds (resolveContest end-to-end)", () => {
  // The bound Bondmate Y makes an opposed check against an opponent D; X (adjacent, bonded to
  // Y) confers +1. The conferred saveCheckBonus must now land as challenger accuracy.
  function setup(xPos: Combatant["pos"], bondTo: string) {
    const x = bondedCarrier("X", bondTo, xPos);
    const y = placed(mech("Y"), squareCell(0, 0));
    const d = placed(mech("D", { allegiance: "npc" }), squareCell(5, 5));
    return arena({ ...x }, y, { ...d, kind: "npc" });
  }

  test("a conferred saveCheckBonus reaches the opposed-check fold as challenger accuracy (+1 → one accuracy die)", () => {
    const s = setup(squareCell(1, 0), "Y"); // X adjacent to Y, bonded to Y
    const outcome = resolveContest({
      state: s,
      challenger: "Y",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 1, 5]), // Y: d20=10 + accuracy die=1 → 11; D: d20=5
      overlay: OVERLAY,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(1);
    expect(outcome.step.challengerRoll.total).toBe(11);
  });

  test("no bonus when the carrier is NOT adjacent — the conferred boon never reaches the fold", () => {
    const s = setup(squareCell(9, 9), "Y"); // X far from Y
    const outcome = resolveContest({
      state: s,
      challenger: "Y",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      // No accuracy die drawn — a stray die would exhaust the scripted source and throw.
      dice: scriptedDiceSource([10, 5]),
      overlay: OVERLAY,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(0);
    expect(outcome.step.challengerRoll.total).toBe(10);
  });

  test("no bonus when the carrier is bonded to SOMEONE ELSE — bound_partner scoping holds at the fold", () => {
    const s = setup(squareCell(1, 0), "someone-else"); // X adjacent to Y but bonded elsewhere
    const outcome = resolveContest({
      state: s,
      challenger: "Y",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 5]),
      overlay: OVERLAY,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(0);
    expect(outcome.step.challengerRoll.total).toBe(10);
  });
});

// t_bonded:1's self half: the carrier's OWN mech skill checks/saves gain +1 while adjacent
// to its designated Bondmate. Closes `thread_spatial_into_save_check_folds` — proven at all
// three real save/check fold sites the demand named (`contest.ts`, `interpret.ts`'s
// `interpretForceSaveRoll`, `saves.ts`'s `resolveSaveEnds`), via the NEW `adjacent_to`
// predicate (`who:"self", relativeTo:"partner"`) + `bondmatePartner` threaded onto
// `seedPilotModifiers`'s `partner` kwarg — mirroring `grapplePartner`'s shipped
// `pilot_modifier_partner_binding` precedent, never new `ctx.spatial` plumbing.

describe("Family 3 — thread_spatial_into_save_check_folds (self-benefit, resolveContest end-to-end)", () => {
  function setup(xPos: Combatant["pos"]) {
    const x = bondedCarrier("X", "Y", xPos);
    const y = placed(mech("Y"), squareCell(0, 0));
    const d = placed(mech("D", { allegiance: "npc" }), squareCell(5, 5));
    return arena(x, y, { ...d, kind: "npc" });
  }

  test("the carrier's OWN opposed check gets +1 while adjacent to its bound Bondmate", () => {
    const s = setup(squareCell(1, 0)); // X adjacent to Y
    const outcome = resolveContest({
      state: s,
      challenger: "X",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 1, 5]), // X: d20=10 + accuracy die=1 → 11; D: d20=5
      overlay: OVERLAY,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(1);
    expect(outcome.step.challengerRoll.total).toBe(11);
  });

  test("no self bonus when the carrier is NOT adjacent to its bound Bondmate", () => {
    const s = setup(squareCell(9, 9)); // X far from Y
    const outcome = resolveContest({
      state: s,
      challenger: "X",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 5]),
      overlay: OVERLAY,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(0);
    expect(outcome.step.challengerRoll.total).toBe(10);
  });

  test("no self bonus when the carrier holds the talent but no Bondmate status at all", () => {
    const xNoBond = placed(mech("X", { pilotEffectIds: [BONDED.id] }), squareCell(1, 0));
    const y = placed(mech("Y"), squareCell(0, 0));
    const d = placed(mech("D", { allegiance: "npc" }), squareCell(5, 5));
    const s = arena(xNoBond, y, { ...d, kind: "npc" });
    const outcome = resolveContest({
      state: s,
      challenger: "X",
      defender: "D",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "systems",
      dice: scriptedDiceSource([10, 5]),
      overlay: OVERLAY,
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(0);
    expect(outcome.step.challengerRoll.total).toBe(10);
  });
});

describe("Family 3 — thread_spatial_into_save_check_folds (self-benefit, interpretForceSaveRoll end-to-end)", () => {
  test("a forced save gets +1 while the carrier is adjacent to its bound Bondmate", () => {
    const x = bondedCarrier("X", "Y", squareCell(1, 0));
    const y = placed(mech("Y"), squareCell(0, 0));
    const s = arena(x, y);
    const r = interpretEffect(
      [{ op: "force_save", stat: "hull", actor: "self" } satisfies EffectAtom],
      { state: s, actors: { self: "X", target: "X" }, dice: scriptedDiceSource([1, 1]), overlay: OVERLAY } satisfies EffectContext,
    );
    const saveStep = r.steps.find((st) => st.op === "save") as { accuracy: number } | undefined;
    expect(saveStep?.accuracy).toBe(1);
  });

  test("no bonus when the carrier is NOT adjacent to its bound Bondmate", () => {
    const x = bondedCarrier("X", "Y", squareCell(9, 9));
    const y = placed(mech("Y"), squareCell(0, 0));
    const s = arena(x, y);
    const r = interpretEffect(
      [{ op: "force_save", stat: "hull", actor: "self" } satisfies EffectAtom],
      { state: s, actors: { self: "X", target: "X" }, dice: scriptedDiceSource([1]), overlay: OVERLAY } satisfies EffectContext,
    );
    const saveStep = r.steps.find((st) => st.op === "save") as { accuracy: number } | undefined;
    expect(saveStep?.accuracy).toBe(0);
  });
});

describe("Family 3 — thread_spatial_into_save_check_folds (self-benefit, resolveSaveEnds end-to-end)", () => {
  // A save_ends-expiry marker with NO overlay entry of its own (unlike the seeded
  // "Impaired," which itself carries a `saveCheckBonus: -1` that would confound this
  // fold's own self-modifier) — purely a "something to re-save" fixture.
  function carrierWithSaveEnds(id: string, bondTo: string, pos: Combatant["pos"]): Combatant {
    const c = bondedCarrier(id, bondTo, pos);
    c.statuses = [...c.statuses, { name: "Test Save Ends Marker", expiry: { kind: "save_ends" } }];
    return c;
  }

  test("the save_ends re-save gets +1 while the carrier is adjacent to its bound Bondmate", () => {
    const x = carrierWithSaveEnds("X", "Y", squareCell(1, 0));
    const y = placed(mech("Y"), squareCell(0, 0));
    const s = arena(x, y);
    const result = resolveSaveEnds({ state: s, combatantId: "X", dice: scriptedDiceSource([5, 1]), overlay: OVERLAY });
    if (!result) throw new Error("expected a save_ends re-save to fire");
    const saveStep = result.steps.find((st) => st.op === "save") as { accuracy: number } | undefined;
    expect(saveStep?.accuracy).toBe(1);
  });

  test("no bonus when the carrier is NOT adjacent to its bound Bondmate", () => {
    const x = carrierWithSaveEnds("X", "Y", squareCell(9, 9));
    const y = placed(mech("Y"), squareCell(0, 0));
    const s = arena(x, y);
    const result = resolveSaveEnds({ state: s, combatantId: "X", dice: scriptedDiceSource([5]), overlay: OVERLAY });
    if (!result) throw new Error("expected a save_ends re-save to fire");
    const saveStep = result.steps.find((st) => st.op === "save") as { accuracy: number } | undefined;
    expect(saveStep?.accuracy).toBe(0);
  });
});
