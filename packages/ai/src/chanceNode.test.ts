/**
 * `chanceNode.ts` proofs. Two independent halves, kept separate as an honesty check:
 *
 * 1. **Correctness** (`buildAttackChanceNode — correctness`): on a fixture with NO branching
 *    reactions/consequences (an NPC target, which can never Brace — `reactionRegistry.ts`'s
 *    `BRACE_OFFER.eligible` gates on `target.kind === "mech"` — and no third unit to raise an
 *    Overwatch checkpoint), the chance node's probability-weighted `evaluateState` value matches
 *    an INDEPENDENT closed-form cross-check: `hitCritProbabilities`/`topNDiceSumDistribution`/
 *    `expectedValue`/`damageDicePool` (`probability.ts`) called DIRECTLY (not read off
 *    `buildAttackChanceNode`'s own output) to derive the bucket weights + forced damage faces by
 *    hand, then `evaluateState` (an already-validated pure function) on HAND-BUILT post-bucket
 *    states (B's HP patched directly, never read off the realized states) — not the search's own
 *    numbers re-read back at itself.
 * 2. **Value-add** (the "chance-node value-add" block in `search.test.ts`): a fixture where a
 *    hit/crit's REAL destruction of the target removes its own counter-attack at ply 2 — a
 *    consequence a folded-leaf approach structurally cannot see, since it never applies the
 *    attack at all.
 *
 * Also unit-level primitive checks: `pickToHitDice` genuinely searches (throws rather than
 * fabricating a d20 for an impossible bucket) and `computeDamageFace` reflects a crit's higher
 * expectation once the dice pool is large enough for integer rounding to distinguish it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { SEED_OVERLAY, type LoadedOverlay } from "@lancer-vtt/rules";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { buildAttackChanceNode, computeDamageFace, pickToHitDice } from "./chanceNode";
import { generateMacroMoves } from "./generator";
import { damageDicePool, expectedValue, hitCritProbabilities, topNDiceSumDistribution } from "./probability";
import { DEATHMATCH_TERMS, evaluateState } from "./evaluator";

const GM = "gm";
const compendium = loadCoreCompendium();

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [], ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function npc(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 8, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", weapons: [], ...over },
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function activate(s: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: id })).state;
}

const RIFLE3D6 = { id: "rifle3d6", name: "Rifle", damage: { count: 3, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

describe("buildAttackChanceNode — Phase 4.2c: the widened overlay fold now realizes Impaired correctly (fold-provenance, not a regression)", () => {
  test("an attacker carrying a real mid-fight Impaired status now realizes the SAME bucket ev.ts intended — no degrade", () => {
    // bonus=2, defense=8, cover/base netAcc=0. WITHOUT the overlay-modifier fold this is exactly
    // the mismatch/degrade shape: `pickToHitDice`'s "hit" bucket would pick the minimal hitting
    // d20 (6: total = 6+2 = 8), unaware of Impaired's real -1 accuracy, so the REAL resolution
    // lands as "miss" and the bucket degrades. `toHitInputsFor` folds Impaired's
    // `attackerAccuracy: -1` via the resolver's own `foldModifiers` (`effects/modifiers.ts`), so `pickToHitDice` picks a
    // d20 accounting for the real -1 (7: total = 7+2-1 = 8), the realized bucket matches, and the
    // state genuinely advances (B takes damage) instead of degrading to the pre-attack fallback.
    let state = arena(mech("A", { weapons: [RIFLE3D6] }, squareCell(0, 0)), npc("B", { evasion: 8, edef: 8 }, squareCell(2, 0)));
    state = activate(state, "A");
    const a = state.combatants["A"]!;
    state = { ...state, combatants: { ...state.combatants, A: { ...a, statuses: [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" } as const }] } } };

    const moves = generateMacroMoves({ state, actorId: "A", compendium, maxDestinations: 10 });
    const stay = moves.find((m) => m.attack && !m.moved);
    if (!stay) throw new Error("expected a stay-and-attack macro-move in this fixture");

    const node = buildAttackChanceNode({ state, actorId: "A", move: stay, compendium, overlay: SEED_OVERLAY });
    expect(node).not.toBeNull();
    const hitBucket = node!.buckets.find((b) => b.bucket === "hit");
    expect(hitBucket).toBeDefined();
    // NOT degraded: B's hp actually dropped — the "hit" bucket's realization matched the real
    // referee's own Impaired-aware to-hit total.
    expect(hitBucket!.state.combatants["B"]!.current.hp).toBeLessThan(state.combatants["B"]!.current.hp);
  });
});

describe("buildAttackChanceNode — a mismatched bucket degrades to the pre-attack state, never throws (Phase 4.2 finding, still-real post-4.2c)", () => {
  test("an advantage replacement (still out of the overlay-accuracy fold's v1 scope — a second-d20-draw fact, not a net-accuracy delta) can shift a bucket's realized to-hit off what pickToHitDice intended — degrades that one bucket instead of crashing the whole search", () => {
    // bonus=10 (attacker.base.attackBonus), defense=11 (target evasion) — every d20 face hits
    // (11-10=1), so this fixture has weight ONLY on "hit" (d20 1-9, total 11-19) and "crit"
    // (d20 10-20, total >=20), never "miss". `pickToHitDice`'s "hit" bucket picks the MINIMAL
    // hitting d20 (1: total = 1+10 = 11). `ev.ts`'s fold doesn't model advantage
    // (documented out of scope — a second-d20-draw mechanic, not a net-accuracy delta) — the REAL
    // referee draws TWO base d20s and keeps the higher (`rollD20`'s `keep:1` advantage semantics).
    // The scripted bucket dice source forces the FIRST d20 draw to the intended pick (1) and the
    // SECOND (unanticipated) draw falls through to the bucket's forced damage face (a 1d20 weapon's
    // E[1d20]=10.5, rounds to 11) — kept = max(1, 11) = 11, total = 11+10 = 21 >= 20, a CRIT, not
    // the intended "hit". Exactly the unmodeled-modifier mismatch the non-throwing degrade exists
    // for, reached here through a fact deliberately left outside the fold's scope.
    const RAYGUN = { id: "raygun", name: "Raygun", damage: { count: 1, sides: 20, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, Spotted: { id: "Spotted", effects: [{ kind: "replacement", name: "Spotted", on: "roll", roll: "attack", instead: { op: "advantage" } }] } };
    let state = arena(mech("A", { weapons: [RAYGUN], attackBonus: 10 }, squareCell(0, 0)), npc("B", { evasion: 11, edef: 11 }, squareCell(2, 0)));
    state = activate(state, "A");
    const a = state.combatants["A"]!;
    state = { ...state, combatants: { ...state.combatants, A: { ...a, statuses: [{ name: "Spotted", expiry: { kind: "until_removed" } as const }] } } };

    const moves = generateMacroMoves({ state, actorId: "A", compendium, maxDestinations: 10 });
    const stay = moves.find((m) => m.attack && !m.moved);
    if (!stay) throw new Error("expected a stay-and-attack macro-move in this fixture");

    // Must not throw — the mismatched "hit" bucket degrades rather than crashing.
    const node = buildAttackChanceNode({ state, actorId: "A", move: stay, compendium, overlay });
    expect(node).not.toBeNull();
    const hitBucket = node!.buckets.find((b) => b.bucket === "hit");
    expect(hitBucket).toBeDefined();
    // Degraded: B's hp is UNCHANGED (the pre-attack state), proving the bucket fell back rather
    // than either crashing or silently keeping an unsound "hit" realization.
    expect(hitBucket!.state.combatants["B"]!.current.hp).toBe(state.combatants["B"]!.current.hp);
  });
});

describe("pickToHitDice — genuinely searches, never fabricates", () => {
  test("finds a d20 for each real bucket, and each satisfies resolve/toHit.ts's own hit/crit formula", () => {
    const bonus = 2;
    const defense = 8;
    for (const bucket of ["miss", "hit", "crit"] as const) {
      const { d20, accMagnitude } = pickToHitDice({ bonus, netAcc: 0, defense, noCrits: false, bucket });
      expect(accMagnitude).toBe(0);
      const total = d20 + bonus;
      const isHit = total >= defense;
      const isCrit = isHit && total >= 20;
      const got = !isHit ? "miss" : isCrit ? "crit" : "hit";
      expect(got).toBe(bucket);
    }
  });

  test("throws rather than fabricating a d20 for an impossible bucket (noCrits attacker, asked for crit)", () => {
    expect(() => pickToHitDice({ bonus: 2, netAcc: 0, defense: 8, noCrits: true, bucket: "crit" })).toThrow();
  });
});

describe("computeDamageFace — reflects a crit's higher expectation once the pool is large enough", () => {
  test("a 4d6 pool: the crit's forced face is >= the plain hit's (order-statistic bump, not degenerate at this pool size)", () => {
    const hitFace = computeDamageFace({ count: 4, sides: 6, isCrit: false, overkill: false });
    const critFace = computeDamageFace({ count: 4, sides: 6, isCrit: true, overkill: false });
    expect(critFace).toBeGreaterThanOrEqual(hitFace);
  });

  test("always within the die's legal face range", () => {
    expect(computeDamageFace({ count: 1, sides: 6, isCrit: false, overkill: false })).toBeGreaterThanOrEqual(1);
    expect(computeDamageFace({ count: 1, sides: 6, isCrit: false, overkill: false })).toBeLessThanOrEqual(6);
    expect(computeDamageFace({ count: 1, sides: 6, isCrit: true, overkill: true })).toBeGreaterThanOrEqual(2); // Overkill's loFace
  });
});

describe("buildAttackChanceNode — correctness: matches an independent closed-form cross-check", () => {
  test("miss/hit/crit weights and post-bucket evaluateState values match hand-derived arithmetic (not read off the node's own output)", () => {
    // A (pc, bonus +2) vs B (npc, evasion 8, armor 0, maxHp 30 — comfortably survives every
    // bucket, so this fixture stays purely about VALUE arithmetic, not destruction; the
    // destruction consequence is `search.test.ts`'s separate value-add proof).
    let state = arena(mech("A", { weapons: [RIFLE3D6], attackBonus: 2 }, squareCell(0, 0)), npc("B", { evasion: 8, maxHp: 30 }, squareCell(3, 0)));
    state = { ...state, combatants: { ...state.combatants, B: { ...state.combatants["B"]!, current: { ...state.combatants["B"]!.current, hp: 30 } } } };
    state = activate(state, "A");

    const moves = generateMacroMoves({ state, actorId: "A", compendium, maxDestinations: 5 });
    const move = moves.find((m) => !m.moved && m.attack?.target.id === "B");
    expect(move).toBeDefined();

    const node = buildAttackChanceNode({ state, actorId: "A", move: move!, compendium, overlay: SEED_OVERLAY });
    expect(node).not.toBeNull();
    expect(node!.buckets.map((b) => b.bucket).sort()).toEqual(["crit", "hit", "miss"]);

    // ── The independent oracle: hitCritProbabilities/topNDiceSumDistribution/expectedValue, ──
    // ── called DIRECTLY here — never read off `node`'s own weights. ──
    const { pHit, pCrit } = hitCritProbabilities({ bonus: 2, netAcc: 0, defense: 8 });
    const pMiss = 1 - pHit;
    const pHitNotCrit = pHit - pCrit;
    // Hand-derived: hit iff `d20 + 2 >= 8` (`d20 >= 6`, 15/20 faces = 0.75); crit iff
    // `d20 + 2 >= max(8, 20) = 20` (`d20 >= 18`, 3/20 faces = 0.15) — RAW is "total >= 20", not a
    // natural-20 roll, so 3 faces (18/19/20) clear it here, not 1.
    expect(pMiss).toBeCloseTo(0.25, 9);
    expect(pCrit).toBeCloseTo(0.15, 9);
    expect(pHitNotCrit).toBeCloseTo(0.6, 9);

    function handForcedFace(isCrit: boolean): number {
      const { pool, loFace } = damageDicePool(3, isCrit, false);
      const dist = topNDiceSumDistribution({ m: pool, n: 3, loFace, hiFace: 6 });
      return Math.max(loFace, Math.min(6, Math.round(expectedValue(dist) / 3)));
    }
    const faceHit = handForcedFace(false);
    const faceCrit = handForcedFace(true);

    function withBHp(hp: number): EncounterState {
      return { ...state, combatants: { ...state.combatants, B: { ...state.combatants["B"]!, current: { ...state.combatants["B"]!.current, hp: Math.max(0, hp) } } } };
    }
    const missValue = evaluateState({ state: withBHp(30), side: "pc", overlay: SEED_OVERLAY }, DEATHMATCH_TERMS).total;
    const hitValue = evaluateState({ state: withBHp(30 - 3 * faceHit), side: "pc", overlay: SEED_OVERLAY }, DEATHMATCH_TERMS).total;
    const critValue = evaluateState({ state: withBHp(30 - 3 * faceCrit), side: "pc", overlay: SEED_OVERLAY }, DEATHMATCH_TERMS).total;
    const expectedTotal = pMiss * missValue + pHitNotCrit * hitValue + pCrit * critValue;

    // ── The actual side: the node's OWN realized buckets, weighted-summed with `evaluateState` ──
    // ── (the same already-validated pure evaluator, never re-derived) — nothing here reads the ──
    // ── hand-derived numbers above back into itself. ──
    const actualTotal = node!.buckets.reduce((sum, b) => sum + b.weight * evaluateState({ state: b.state, side: "pc", overlay: SEED_OVERLAY }, DEATHMATCH_TERMS).total, 0);

    for (const b of node!.buckets) {
      const expectedWeight = b.bucket === "miss" ? pMiss : b.bucket === "hit" ? pHitNotCrit : pCrit;
      expect(b.weight).toBeCloseTo(expectedWeight, 9);
    }
    expect(state.combatants["B"]!.current.hp).toBe(30); // the fixture's own starting state is untouched — buildAttackChanceNode clones, never mutates.
    expect(actualTotal).toBeCloseTo(expectedTotal, 9);

    // Each bucket's B-hp is exactly what the SAME hand-derived face predicts — confirms the
    // referee's real mitigation (armor 0 here) agrees with the forced-face arithmetic, not just
    // the weighted total by coincidence.
    const missBucket = node!.buckets.find((b) => b.bucket === "miss")!;
    const hitBucket = node!.buckets.find((b) => b.bucket === "hit")!;
    const critBucket = node!.buckets.find((b) => b.bucket === "crit")!;
    expect(missBucket.state.combatants["B"]!.current.hp).toBe(30);
    expect(hitBucket.state.combatants["B"]!.current.hp).toBe(30 - 3 * faceHit);
    expect(critBucket.state.combatants["B"]!.current.hp).toBe(30 - 3 * faceCrit);
  });

  test("returns null for a melee-action synthetic attack (Ram) — v1 scope boundary, not silently guessed", () => {
    let state = arena(mech("A", { weapons: [], coreActionIds: ["mech:ram"] }, squareCell(0, 0)), npc("B", { evasion: 6 }, squareCell(1, 0)));
    state = activate(state, "A");
    const moves = generateMacroMoves({ state, actorId: "A", compendium, maxDestinations: 5 });
    const ramMove = moves.find((m) => m.attack?.weapon === "act_ram");
    expect(ramMove).toBeDefined();
    const node = buildAttackChanceNode({ state, actorId: "A", move: ramMove!, compendium, overlay: SEED_OVERLAY });
    expect(node).toBeNull();
  });
});
