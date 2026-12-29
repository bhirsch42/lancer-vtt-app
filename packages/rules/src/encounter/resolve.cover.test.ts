/**
 * **Cover folded into the to-hit roll** (Core p.66). The engine already
 * *computed* soft/hard cover degrees (`terrainVisibility`, the browser's per-cell advisory) —
 * these tests prove the to-hit fold itself: `netAcc` includes the target's cover
 * degree for a **ranged** attack (soft = -1 Difficulty, hard = -2), sourced from the SAME
 * visibility seam `hide.ts`/`spatialAnswerer.ts` already read (never a parallel geometry), and
 * folded PRE-DRAW so replay/undo stay byte-stable (no extra dice beyond the ordinary accuracy/
 * difficulty mechanic itself already draws).
 *
 * Covered here:
 *   - No terrain ⇒ no cover, net accuracy unaffected.
 *   - A soft-cover cell on the line ⇒ -1 Difficulty (draws one accuracy d6, exactly like any
 *     other Difficulty source) — same shot, with vs. without the cover cell, rolls differently.
 *   - A hard-cover cell adjacent to the target ⇒ -2 Difficulty.
 *   - Melee (a threat-only weapon) is unaffected, even with the identical cover cell in play.
 *   - A tech attack (`intent.tech`) is unaffected (RAW: tech ignores cover).
 *   - A Seeking-tagged weapon is unaffected (RAW: "ignores cover ... doesn't require line of
 *     sight").
 *   - A Blast weapon measures cover from the **template's origin cell**, not the attacker's own
 *     footprint (the `measureFrom` anchor — the same one the spatial LoS
 *     answerer already uses).
 *   - Undo round-trips a cover-affected resolution back to the pre-attack state (the `to_hit`
 *     step is record-only; its `cover` field carries no delta of its own to invert).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  invertSteps,
  squareCell,
  type AreaEffect,
  type Cell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";

const GM = "gm";

/** A plain Range-10 rifle — single-target ranged, no tags. */
const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** A melee blade — threat-1 reach, the shape every compendium `type:"Melee"` weapon carries. */
const BLADE: WeaponProfile = {
  id: "w_blade",
  name: "Blade",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 1 }],
};

/** A Range-10 weapon carrying `tg_seeking` — RAW: ignores cover entirely. */
const SEEKER: WeaponProfile = {
  id: "w_seeker",
  name: "Seeking Missile",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 20 }],
  tags: [{ id: "tg_seeking" }],
};

/** A threat-only melee weapon carrying `tg_thrown` — RAW: thrown attacks ARE affected by cover
 *  (the carve-out back IN from the melee-ignores-cover default, mirroring mw_tactical_knife). */
const THROWN_KNIFE: WeaponProfile = {
  id: "w_thrown_knife",
  name: "Thrown Knife",
  damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 1 }],
  tags: [{ id: "tg_thrown", val: 3 }],
};

/** A zero-damage Blast weapon (no dice to script) — isolates the cover-origin geometry. */
const BLAST_ZERO: WeaponProfile = {
  id: "w_blast_zero",
  name: "Test Blast",
  damage: { count: 0, sides: 0, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }],
};

/** A placed Size-1 mech: attackBonus 0 (the d20 face IS the to-hit total pre-accuracy) vs evasion 8, edef 8. */
function placed(id: string, pos: Cell, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A square arena with the given combatants + terrain (`{cell, cover}` pairs, replace-semantics). */
function arena(cs: Combatant[], terrain: Array<{ cell: Cell; cover: "soft" | "hard" }> = []): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  for (const t of terrain) {
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: t.cell, terrain: customTerrainCell({ cover: t.cover }) })).state;
  }
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function toHit(r: Resolved, target = "B"): ToHitStep {
  const s = r.steps.find((x): x is ToHitStep => x.op === "to_hit" && x.target === target);
  if (!s) throw new Error(`no to_hit step against ${target}`);
  return s;
}

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
  ...over,
});

describe("cover-to-hit-fold — Phase 1: the ranged fold", () => {
  test("no terrain ⇒ no cover, net accuracy untouched (no accuracy die drawn)", () => {
    const s = arena([placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))]);
    // d20=12 (12 >= evasion 8, hit, not a crit); damage d6=4. No accuracy d6 — netAcc is 0.
    const r = resolved(resolve({ state: s, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const t = toHit(r);
    expect(t.cover).toBeUndefined();
    expect(t.statusAccuracy?.cover).toBeUndefined();
    expect(t.accuracy).toBe(0);
    expect(t.total).toBe(12);
    expect(t.result).toBe("hit");
  });

  test("a soft-cover cell on the line ⇒ -1 Difficulty — the SAME shot flips from hit to miss", () => {
    // Cover cell (1,0) sits on the straight line between A(0,0) and B(2,0).
    const withoutCover = arena([placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))]);
    const withCover = arena(
      [placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "soft" }],
    );
    // Same d20=12 face both times. Without cover: 12 >= 8 ⇒ HIT. With cover: one difficulty d6
    // drawn (face 5) subtracts 5 ⇒ 12-5=7 < 8 ⇒ MISS. The interposing cell alone flips the result.
    const rBase = resolved(resolve({ state: withoutCover, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const rCover = resolved(resolve({ state: withCover, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) }));

    const base = toHit(rBase);
    expect(base.cover).toBeUndefined();
    expect(base.total).toBe(12);
    expect(base.result).toBe("hit");

    const covered = toHit(rCover);
    expect(covered.cover).toBe("soft");
    expect(covered.statusAccuracy?.cover).toBe(-1);
    expect(covered.accuracy).toBe(-5);
    expect(covered.total).toBe(7);
    expect(covered.result).toBe("miss");
  });

  test("a hard-cover cell ADJACENT to the target ⇒ -2 Difficulty (two accuracy d6, keep worst-for-attacker)", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "hard" }], // adjacent to B(2,0) — RAW's hard-cover adjacency clause.
    );
    // d20=15; two accuracy d6 drawn [3, 6] — keep the highest (6) ⇒ -6. total = 15-6 = 9 (still ≥ 8, a hit).
    const r = resolved(resolve({ state: s, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([15, 3, 6, 4])) }));
    const t = toHit(r);
    expect(t.cover).toBe("hard");
    expect(t.statusAccuracy?.cover).toBe(-2);
    expect(t.accuracy).toBe(-6);
    expect(t.total).toBe(9);
    expect(t.result).toBe("hit");
  });

  test("a hard-cover cell NOT adjacent to the target degrades to soft (RAW adjacency clause)", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(4, 0))],
      [{ cell: squareCell(1, 0), cover: "hard" }], // distance 3 from B — not adjacent.
    );
    const r = resolved(resolve({ state: s, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) }));
    const t = toHit(r);
    expect(t.cover).toBe("soft");
    expect(t.statusAccuracy?.cover).toBe(-1);
  });
});

describe("cover-to-hit-fold — Phase 2: melee/tech/Seeking exemptions + area-origin sourcing", () => {
  test("melee (a threat-only weapon) ignores cover, even with the identical cover cell in play", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [BLADE]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "hard" }],
    );
    const r = resolved(resolve({ state: s, intent: ATTACK("w_blade"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const t = toHit(r);
    expect(t.cover).toBeUndefined();
    expect(t.accuracy).toBe(0);
    expect(t.total).toBe(12);
  });

  test("a tech attack ignores cover (RAW) — vs E-Defense, no cover term", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "hard" }],
    );
    const r = resolved(resolve({ state: s, intent: ATTACK("w_rifle", { tech: true }), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const t = toHit(r);
    expect(t.cover).toBeUndefined();
    expect(t.accuracy).toBe(0);
    expect(t.vs).toBe("edef");
  });

  test("a Seeking weapon ignores cover entirely (RAW: 'ignores cover and doesn't require line of sight')", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [SEEKER]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "hard" }],
    );
    const r = resolved(resolve({ state: s, intent: ATTACK("w_seeker"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const t = toHit(r);
    expect(t.cover).toBeUndefined();
    expect(t.accuracy).toBe(0);
  });

  test("tag_forces_cover: a thrown melee weapon (tg_thrown) DOES fold cover (RAW carve-out from the melee default)", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [THROWN_KNIFE]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "soft" }],
    );
    const r = resolved(resolve({ state: s, intent: ATTACK("w_thrown_knife"), input: diceInputSource(scriptedDiceSource([12, 5])) }));
    const t = toHit(r);
    expect(t.cover).toBe("soft");
    expect(t.statusAccuracy?.cover).toBe(-1);
    expect(t.accuracy).toBe(-5);
  });

  test("tag_forces_cover: a hard-cover cell adjacent to the target folds -2 Difficulty on a thrown melee weapon", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [THROWN_KNIFE]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "hard" }],
    );
    // d20 to-hit 15, two Difficulty d6s (3, 6), then the knife's 1d3 damage.
    const r = resolved(resolve({ state: s, intent: ATTACK("w_thrown_knife"), input: diceInputSource(scriptedDiceSource([15, 3, 6, 2])) }));
    const t = toHit(r);
    expect(t.cover).toBe("hard");
    expect(t.statusAccuracy?.cover).toBe(-2);
  });

  test("a plain melee weapon (no tg_thrown) still ignores cover, even next to the thrown fixture's cell", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [BLADE]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "hard" }],
    );
    const r = resolved(resolve({ state: s, intent: ATTACK("w_blade"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const t = toHit(r);
    expect(t.cover).toBeUndefined();
    expect(t.accuracy).toBe(0);
  });

  const blastAtCell = (x: number, y: number): RequestAttack => ({
    type: "request_attack",
    attacker: "A",
    target: { kind: "cell", cell: squareCell(x, y) },
    weapon: "w_blast_zero",
    accuracy: 0,
  });

  test("a Blast weapon measures cover from the template's ORIGIN cell, not the attacker's footprint", () => {
    // Origin (10,0); V within Blast 2 at (12,0). A cover cell at (1,0) sits on the attacker(0,0)
    // → V(12,0) line but nowhere near the origin(10,0) → V(12,0) line — if cover were (wrongly)
    // measured from the attacker, V would show soft cover; measured from the origin, it shows none.
    const s = arena(
      [placed("A", squareCell(0, 0), [BLAST_ZERO]), placed("V", squareCell(12, 0))],
      [{ cell: squareCell(1, 0), cover: "soft" }],
    );
    const r = resolved(resolve({ state: s, intent: blastAtCell(10, 0), input: diceInputSource(scriptedDiceSource([12])) }));
    const t = toHit(r, "V");
    expect(t.cover).toBeUndefined();
  });

  test("...and DOES apply when the cover cell sits between the Blast origin and the target", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [BLAST_ZERO]), placed("V", squareCell(12, 0))],
      [{ cell: squareCell(11, 0), cover: "soft" }], // between origin (10,0) and V (12,0).
    );
    const r = resolved(resolve({ state: s, intent: blastAtCell(10, 0), input: diceInputSource(scriptedDiceSource([12, 5])) }));
    const t = toHit(r, "V");
    expect(t.cover).toBe("soft");
    expect(t.statusAccuracy?.cover).toBe(-1);
  });
});

describe("cover-to-hit-fold — undo round-trips a cover-affected resolution", () => {
  test("invertSteps + applyResolved returns the pre-attack state (the to_hit/damage record carries no delta of its own)", () => {
    const s = arena(
      [placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))],
      [{ cell: squareCell(1, 0), cover: "soft" }],
    );
    // d20=15, accuracy d6=3 ⇒ total = 15-3 = 12, still a hit despite the -1 Difficulty; damage d6=4.
    const r = resolved(resolve({ state: s, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([15, 3, 4])) }));
    const t = toHit(r);
    expect(t.cover).toBe("soft"); // sanity: this resolution actually exercised the fold.
    expect(t.result).toBe("hit");
    const fwd = applyResolved(s, r.steps);
    expect(fwd.combatants["B"]!.current.hp).toBe(s.combatants["B"]!.current.hp - 4); // the hit actually landed
    const back = applyResolved(fwd, invertSteps(r.steps));
    expect(back).toEqual(s);
  });
});

describe("cover-to-hit-fold — expiring-cell-effects Phase 2.2 gap-fix: a live `state.areaEffects` cloud reaches THIS to-hit fold", () => {
  // The gap this pins: `areaEffects` is wired into `terrainVisibility` and `areaContributions`,
  // and the MECHANISM is unit-tested by handing `areaEffects` straight into `terrainVisibility`
  // itself. None of those tests drive the REAL carrier — `resolve()`'s to-hit cover fold at
  // `foldAttackCover` in `resolve/attackModifiers.ts` — so they could not catch a missing
  // `areaEffects: state.areaEffects` at that call site; removing that threading reds this exact
  // test. No terrain, no `objectProfile` cover, no "Soft Cover" status — the ONLY source of cover
  // here is a live area effect, built the real way (an `area_add` step through the reducer, not a
  // hand-assigned `state.areaEffects` slice) so the test also proves the step layer composes with
  // the fold, not just the type.
  function smokeCloud(id: string, overrides: Partial<AreaEffect> = {}): AreaEffect {
    return { id, origin: squareCell(2, 0), shape: "disk", size: 2, grants: "soft_cover", source: "thrower", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0, ...overrides };
  }

  function arenaWithCloud(cloud: AreaEffect): EncounterState {
    let s = arena([placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))]);
    s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: GM, steps: [{ op: "area_add", area: cloud }] })).state;
    return s;
  }

  test("no cloud ⇒ no cover (control — same arena, same dice, minus the area)", () => {
    const s = arena([placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))]);
    const r = resolved(resolve({ state: s, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const t = toHit(r);
    expect(t.cover).toBeUndefined();
    expect(t.result).toBe("hit");
  });

  test("a target standing INSIDE a live area effect (built via `area_add` through the reducer) folds -1 Difficulty into the SAME shot", () => {
    const s = arenaWithCloud(smokeCloud("cloud-1"));
    expect(s.areaEffects).toEqual({ "cloud-1": smokeCloud("cloud-1") }); // sanity: the step actually landed.
    // Same d20=12 as the no-cloud control above. Without the cloud: 12 >= evasion 8 ⇒ HIT (proven
    // just above). With the cloud: one Difficulty d6 (face 5) subtracts 5 ⇒ 12-5=7 < 8 ⇒ MISS —
    // the live area alone flips the result, exactly like the terrain-cover fixture earlier in
    // this file, but sourced from `state.areaEffects` instead of `state.terrain`.
    const r = resolved(resolve({ state: s, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) }));
    const t = toHit(r);
    expect(t.cover).toBe("soft");
    expect(t.statusAccuracy?.cover).toBe(-1);
    expect(t.accuracy).toBe(-5);
    expect(t.total).toBe(7);
    expect(t.result).toBe("miss");
  });

  test("walking OUT of the cloud drops the cover on the very next resolve() — no stale grant (D4)", () => {
    // A single-cell cloud (`size: 0` — disk radius 0, just the origin cell) at (2,0), so its
    // ONLY footprint is that one cell — nothing to walk through on a line, only to stand on.
    // B ADJACENT to A in both cases (distance 1 ⇒ zero intermediate spine cells, so the occupancy
    // floor is the ONLY thing that can grant cover to an adjacent target), so the sole variable
    // between walk-in and walk-out is whether B's OWN cell is the cloud cell.
    const singleCellCloud = smokeCloud("cloud-1", { size: 0 });
    let sIn = arena([placed("A", squareCell(1, 0), [RIFLE]), placed("B", squareCell(2, 0))]);
    sIn = unwrap(applyEncounter(sIn, { type: "apply_resolved", actorId: GM, steps: [{ op: "area_add", area: singleCellCloud }] })).state;
    const rIn = resolved(resolve({ state: sIn, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) }));
    expect(toHit(rIn).cover).toBe("soft"); // walk-IN: B stands on the cloud's one cell.

    // Same A, same cloud, B moved one cell off it — a DIFFERENT `state.areaEffects` read, same
    // `resolve()` call shape, proving the fold isn't a one-shot grant that outlives the move.
    let sOut = arena([placed("A", squareCell(1, 0), [RIFLE]), placed("B", squareCell(1, 1))]);
    sOut = unwrap(applyEncounter(sOut, { type: "apply_resolved", actorId: GM, steps: [{ op: "area_add", area: singleCellCloud }] })).state;
    const rOut = resolved(resolve({ state: sOut, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const tOut = toHit(rOut);
    expect(tOut.cover).toBeUndefined(); // walk-OUT: B is off the cloud's one cell — no cover, no stale grant.
    expect(tOut.result).toBe("hit");
  });
});

describe("cover-to-hit-fold — flight-relevant-terrain Phase 3.3: a LOW WALL (EdgeTerrain.cover) reaches the SAME fold", () => {
  // The engine-tier proof that the edge-cover fold (`terrainVisibility`'s
  // `softEdge`/`hardEdge` closures, `packages/domain/src/encounter/terrain.ts`)
  // is actually wired all the way through to a real resolved attack — not just
  // proven at the geometry layer (`terrain.test.ts`). Mirrors the cell-cover suite
  // above exactly (same RIFLE/BLADE fixtures, same dice discipline), swapping a
  // `set_terrain` cover CELL for a `set_edge` cover EDGE on the boundary the shot
  // crosses. The load-bearing half is the DISCRIMINATING NEGATIVE in the first
  // test: the identical arena, same dice, with the edge's cover flag simply absent
  // — if the fold were unconditional (or wired to the wrong field) that arena would
  // ALSO show cover, and the negative would fail to discriminate.
  function arenaWithEdgeCover(cs: Combatant[], edge: { a: Cell; b: Cell; cover: "soft" | "hard" }): EncounterState {
    let s = emptyEncounter("enc", "Arena", "2d-square");
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
    s = unwrap(applyEncounter(s, { type: "set_edge", actorId: GM, a: edge.a, b: edge.b, edge: { cover: edge.cover } })).state;
    return s;
  }

  test("a soft-cover edge (low wall) crossed by the shot ⇒ -1 Difficulty, statusAccuracy.cover === -1 — DISCRIMINATING NEGATIVE: the SAME arena minus the edge's cover stays a plain hit", () => {
    // Edge (1,0)|(2,0) sits on the straight A(0,0)→B(2,0) line, flush against B —
    // the same geometry the cell-cover test above uses a cover CELL at (1,0) for.
    const withoutEdgeCover = arena([placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))]);
    const withEdgeCover = arenaWithEdgeCover(
      [placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))],
      { a: squareCell(1, 0), b: squareCell(2, 0), cover: "soft" },
    );
    // Same d20=12 face both times. Without edge cover: 12 >= evasion 8 ⇒ HIT. With
    // it: one Difficulty d6 (face 5) subtracts 5 ⇒ 12-5=7 < 8 ⇒ MISS — the edge
    // alone flips the result, exactly like the cell-cover fixture above.
    const rBase = resolved(resolve({ state: withoutEdgeCover, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const rCover = resolved(resolve({ state: withEdgeCover, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) }));

    // The discriminating negative: no edge cover ⇒ no contribution at all, not just a zero one.
    const base = toHit(rBase);
    expect(base.cover).toBeUndefined();
    expect(base.statusAccuracy?.cover).toBeUndefined();
    expect(base.accuracy).toBe(0);
    expect(base.total).toBe(12);
    expect(base.result).toBe("hit");

    // The positive: a NAMED, SIGNED contribution — `statusAccuracy.cover === -1` (the
    // actual field the engine folds edge cover into; `ToHitStep.cover` names the
    // degree). This is the real carrier — see this file's header for why it is
    // `statusAccuracy.cover`/`.cover`, not `accuracyContributions` (that array is
    // populated exclusively by the status/tag modifier system, never by the cover
    // fold, which computes independently in `resolve/attackModifiers.ts`'s `foldAttackCover`).
    const covered = toHit(rCover);
    expect(covered.cover).toBe("soft");
    expect(covered.statusAccuracy?.cover).toBe(-1);
    expect(covered.accuracy).toBe(-5);
    expect(covered.total).toBe(7);
    expect(covered.result).toBe("miss");
  });

  test("a hard-cover edge on the boundary of the target's cell ⇒ -2 Difficulty (edge-layer adjacency, the RAW hard-cover clause)", () => {
    const s = arenaWithEdgeCover(
      [placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(2, 0))],
      { a: squareCell(1, 0), b: squareCell(2, 0), cover: "hard" },
    );
    const r = resolved(resolve({ state: s, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([15, 3, 6, 4])) }));
    const t = toHit(r);
    expect(t.cover).toBe("hard");
    expect(t.statusAccuracy?.cover).toBe(-2);
  });

  test("a hard-cover edge NOT touching the target's cell degrades to soft (same RAW adjacency clause as the cell layer)", () => {
    const s = arenaWithEdgeCover(
      [placed("A", squareCell(0, 0), [RIFLE]), placed("B", squareCell(4, 0))],
      { a: squareCell(1, 0), b: squareCell(2, 0), cover: "hard" }, // on the line, not adjacent to B(4,0)
    );
    const r = resolved(resolve({ state: s, intent: ATTACK("w_rifle"), input: diceInputSource(scriptedDiceSource([12, 5])) }));
    const t = toHit(r);
    expect(t.cover).toBe("soft");
    expect(t.statusAccuracy?.cover).toBe(-1);
  });

  test("melee ignores edge cover too, same exemption as cell cover", () => {
    const s = arenaWithEdgeCover(
      [placed("A", squareCell(0, 0), [BLADE]), placed("B", squareCell(2, 0))],
      { a: squareCell(1, 0), b: squareCell(2, 0), cover: "hard" },
    );
    const r = resolved(resolve({ state: s, intent: ATTACK("w_blade"), input: diceInputSource(scriptedDiceSource([12, 4])) }));
    const t = toHit(r);
    expect(t.cover).toBeUndefined();
    expect(t.accuracy).toBe(0);
  });
});
