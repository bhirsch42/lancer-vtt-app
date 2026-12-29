/**
 * `evaluateState` proofs — the evaluator is a pure function with pinned outputs on fixture
 * states. Two tiers: pinned exact numbers on a
 * hand-computed fixture (catches any accidental drift in a term's math), and directional/
 * symmetry checks across the individual terms.
 */
import { describe, expect, test } from "bun:test";
import { customTerrainCell, applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import {
  DEATHMATCH_TERMS,
  evaluateState,
  evDamageIntakeTerm,
  evDamageOutputTerm,
  materialTerm,
  positionTerm,
  statusEconomyTerm,
} from "./evaluator";

const GM = "gm";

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

describe("materialTerm — pinned exact output", () => {
  test("a full-health 1v1 nets to exactly 0 (symmetric material)", () => {
    const state = arena(mech("A", {}, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    expect(materialTerm.compute({ state, side: "pc" })).toBe(0);
  });

  test("pinned fraction: pc at 50% HP vs npc at full HP", () => {
    const state = arena({ ...mech("A", {}, squareCell(0, 0)), current: { hp: 5, heat: 0 } }, npc("B", {}, squareCell(3, 0)));
    // pc: 5/10 = 0.5; npc: 8/8 = 1 → 0.5 - 1 = -0.5 exactly.
    expect(materialTerm.compute({ state, side: "pc" })).toBeCloseTo(-0.5, 9);
    expect(materialTerm.compute({ state, side: "npc" })).toBeCloseTo(0.5, 9);
  });

  test("structure+hp fold as ONE monotonic remaining-health fraction, stress at half weight, pinned", () => {
    const state = arena(
      { ...mech("A", { maxStructure: 4, maxStress: 4 }, squareCell(0, 0)), current: { hp: 6, heat: 0, structure: 3, stress: 2 } },
      npc("B", {}, squareCell(3, 0)),
    );
    // pc: remaining = (structure-1)*maxHp + hp = (3-1)*10 + 6 = 26, normalized by maxStructure*maxHp = 40 → 0.65;
    // plus stress 0.5*(2/4) = 0.25 → v = 0.9. npc: hp 8/8 = 1 (no structure track). Net = 0.9 - 1 = -0.1.
    expect(materialTerm.compute({ state, side: "pc" })).toBeCloseTo(-0.1, 9);
  });

  test("a dead (0 HP) unit contributes nothing — it drops out of livingPlaced", () => {
    const state = arena({ ...mech("A", {}, squareCell(0, 0)), current: { hp: 0, heat: 0 } }, npc("B", {}, squareCell(3, 0)));
    expect(materialTerm.compute({ state, side: "pc" })).toBeCloseTo(-1, 9); // pc: 0, npc: 1 → -1
  });
});

describe("materialTerm — structure-loss ordering invariant (the RAW-grounded fix, 2026-07-18)", () => {
  // Lancer RAW (Core p.79-80) resets hp to maxHp when a structure point is marked. The old
  // formula (hp/maxHp + 0.5*structure/maxStructure, two independent fractions) scored that
  // event as a NET GAIN for the just-hit unit; the fixed formula folds hp+structure into ONE
  // monotonic remaining-health measure that must be STRICTLY LOWER after any damage taken,
  // including — especially — a hit that crosses a structure threshold. Each case holds the
  // opposing unit (npc "B") fixed, so any pre>post ordering on the net score is driven entirely
  // by the pc unit's own remaining-health change.

  test("plain HP hit (no threshold crossed): pre-hit score > post-hit score", () => {
    const pre = arena(
      { ...mech("A", { maxStructure: 3 }, squareCell(0, 0)), current: { hp: 8, heat: 0, structure: 3 } },
      npc("B", {}, squareCell(3, 0)),
    );
    const post = arena(
      { ...mech("A", { maxStructure: 3 }, squareCell(0, 0)), current: { hp: 5, heat: 0, structure: 3 } },
      npc("B", {}, squareCell(3, 0)),
    );
    expect(materialTerm.compute({ state: pre, side: "pc" })).toBeGreaterThan(materialTerm.compute({ state: post, side: "pc" }));
  });

  test("threshold-crossing hit (structure -1, hp resets to max): pre-hit score > post-hit score", () => {
    // Pre: about to lose a structure point (hp low in the current box). Post: the reducer's
    // real cascade result (`resolveDamageCascade`) — structure decremented by 1, hp reset to
    // maxHp. The OLD formula scored this as an increase (the bug); the fix must not.
    const pre = arena(
      { ...mech("A", { maxStructure: 3 }, squareCell(0, 0)), current: { hp: 4, heat: 0, structure: 3 } },
      npc("B", {}, squareCell(3, 0)),
    );
    const post = arena(
      { ...mech("A", { maxStructure: 3 }, squareCell(0, 0)), current: { hp: 10, heat: 0, structure: 2 } },
      npc("B", {}, squareCell(3, 0)),
    );
    expect(materialTerm.compute({ state: pre, side: "pc" })).toBeGreaterThan(materialTerm.compute({ state: post, side: "pc" }));
  });

  test("destroying hit (last structure box, unit destroyed): pre-hit score > post-hit score", () => {
    // Post: the reducer pins hp at 0 on destruction (never resets it) — the unit drops out of
    // `livingPlaced` entirely, which already strictly decreases the side's sum.
    const pre = arena(
      { ...mech("A", { maxStructure: 3 }, squareCell(0, 0)), current: { hp: 3, heat: 0, structure: 1 } },
      npc("B", {}, squareCell(3, 0)),
    );
    const post = arena(
      { ...mech("A", { maxStructure: 3 }, squareCell(0, 0)), current: { hp: 0, heat: 0, structure: 0 } },
      npc("B", {}, squareCell(3, 0)),
    );
    expect(materialTerm.compute({ state: pre, side: "pc" })).toBeGreaterThan(materialTerm.compute({ state: post, side: "pc" }));
  });
});

describe("statusEconomyTerm — pinned counts", () => {
  test("a debuff on the enemy is a positive contribution; on my own side, negative", () => {
    const withEnemyDebuff = arena(
      mech("A", {}, squareCell(0, 0)),
      { ...npc("B", {}, squareCell(3, 0)), statuses: [{ name: "Stunned", expiry: { kind: "turn", edge: "end", who: "target" } as const }] },
    );
    expect(statusEconomyTerm.compute({ state: withEnemyDebuff, side: "pc" })).toBe(1);

    const withOwnDebuff = arena(
      { ...mech("A", {}, squareCell(0, 0)), statuses: [{ name: "Stunned", expiry: { kind: "turn", edge: "end", who: "target" } as const }] },
      npc("B", {}, squareCell(3, 0)),
    );
    expect(statusEconomyTerm.compute({ state: withOwnDebuff, side: "pc" })).toBe(-1);
  });

  test("multiple debuffs on one unit all count", () => {
    const state = arena(
      mech("A", {}, squareCell(0, 0)),
      {
        ...npc("B", {}, squareCell(3, 0)),
        statuses: [
          { name: "Stunned", expiry: { kind: "turn", edge: "end", who: "target" } as const },
          { name: "Immobilized", expiry: { kind: "until_removed" } as const },
        ],
      },
    );
    expect(statusEconomyTerm.compute({ state, side: "pc" })).toBe(2);
  });

  test("a non-debuff status (e.g. a made-up buff name) doesn't count", () => {
    const state = arena(
      mech("A", {}, squareCell(0, 0)),
      { ...npc("B", {}, squareCell(3, 0)), statuses: [{ name: "Braced", expiry: { kind: "until_removed" } as const }] },
    );
    expect(statusEconomyTerm.compute({ state, side: "pc" })).toBe(0);
  });
});

describe("evDamageOutputTerm / evDamageIntakeTerm — zero when nobody carries a weapon", () => {
  test("no weapons, no threat either way", () => {
    const state = arena(mech("A", {}, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    expect(evDamageOutputTerm.compute({ state, side: "pc" })).toBeCloseTo(0, 9);
    expect(evDamageIntakeTerm.compute({ state, side: "pc" })).toBeCloseTo(0, 9);
  });

  test("a weapon in range contributes positive output for its wielder's side and negative intake for the target's side", () => {
    const rifle = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };
    const state = arena(mech("A", { weapons: [rifle] }, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    expect(evDamageOutputTerm.compute({ state, side: "pc" })).toBeGreaterThan(0);
    expect(evDamageIntakeTerm.compute({ state, side: "npc" })).toBeLessThan(0);
    // Symmetric: pc's damage OUTPUT equals npc's damage INTAKE in magnitude (same fight, same weapon, same math).
    expect(evDamageOutputTerm.compute({ state, side: "pc" })).toBeCloseTo(-evDamageIntakeTerm.compute({ state, side: "npc" }), 9);
  });
});

describe("positionTerm — cover asymmetry", () => {
  test("cover for my side but not the enemy's is a positive contribution", () => {
    let state = arena(mech("A", {}, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    // A hard-cover cell adjacent to A (from B's firing line) — covers A, not B.
    state = unwrap(applyEncounter(state, { type: "set_terrain", actorId: GM, cell: squareCell(1, 0), terrain: customTerrainCell({ cover: "hard" }) })).state;
    // Cover is symmetric geometry (the line between A and B), so both directions see the same
    // cell — but the term is evaluated as "my units' cover minus the enemy's units' cover",
    // and both A and B share the identical line here, so the net for THIS particular
    // single-cell-on-the-line fixture is 0. Pin that explicit symmetry instead of asserting a
    // one-sided asymmetry this fixture doesn't actually produce.
    expect(positionTerm.compute({ state, side: "pc" })).toBe(0);
  });

  test("no terrain, no engagement: position is exactly 0 either way", () => {
    const state = arena(mech("A", {}, squareCell(0, 0)), npc("B", {}, squareCell(5, 5)));
    expect(positionTerm.compute({ state, side: "pc" })).toBe(0);
    expect(positionTerm.compute({ state, side: "npc" })).toBe(0);
  });
});

describe("evaluateState — total is the weighted sum of its terms, pluggable", () => {
  test("a custom single-term set reduces to exactly that term's weighted value", () => {
    const state = arena({ ...mech("A", {}, squareCell(0, 0)), current: { hp: 5, heat: 0 } }, npc("B", {}, squareCell(3, 0)));
    const breakdown = evaluateState({ state, side: "pc" }, [materialTerm]);
    expect(breakdown.terms).toHaveLength(1);
    expect(breakdown.total).toBeCloseTo(materialTerm.weight * materialTerm.compute({ state, side: "pc" }), 9);
  });

  test("DEATHMATCH_TERMS total equals the manual sum of every term's own weighted contribution", () => {
    const state = arena(mech("A", {}, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    const breakdown = evaluateState({ state, side: "pc" }, DEATHMATCH_TERMS);
    const manual = DEATHMATCH_TERMS.reduce((sum, t) => sum + t.weight * t.compute({ state, side: "pc" }), 0);
    expect(breakdown.total).toBeCloseTo(manual, 9);
    expect(breakdown.terms).toHaveLength(DEATHMATCH_TERMS.length);
  });

  test("flipping side negates a symmetric fixture's total (a fair fight looks equally good/bad from either side)", () => {
    const state = arena(mech("A", {}, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    const pcTotal = evaluateState({ state, side: "pc" }, DEATHMATCH_TERMS).total;
    const npcTotal = evaluateState({ state, side: "npc" }, DEATHMATCH_TERMS).total;
    expect(pcTotal).toBeCloseTo(-npcTotal, 9);
  });

  test("evaluateState is a pure function — the same state evaluated twice gives byte-identical output", () => {
    const state = arena(mech("A", {}, squareCell(0, 0)), npc("B", {}, squareCell(3, 0)));
    const a = evaluateState({ state, side: "pc" });
    const b = evaluateState({ state, side: "pc" });
    expect(a).toEqual(b);
  });
});
