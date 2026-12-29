/**
 * Attack-range geometry tests — the pure cell-key composition behind the red reach wash,
 * the hovered AoE template, and (the resolver-facing) cell → affected-combatants bridge.
 * The square primitives (`chebyshevDisk`/`ray`/`cone`) are proven in `@lancer-vtt/space`;
 * here we test the weapon-range → cell-set composition and the footprint-intersection that
 * turns a targeted cell into the multi-target resolution set.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { square, squareKey } from "@lancer-vtt/space";
import { emptyEncounter } from "./migrate";
import { applyEncounter } from "./reducer";
import type { Combatant, EncounterState } from "./types";
import { squareCell } from "./types";
import { partialCombatant } from "../testing/partialCombatant";
import {
  attackAffectedCells,
  attackAffectedCombatantKeys,
  attackAffectedCombatants,
  attackReachCells,
  combatantInReach,
  isAreaRange,
  isRangedAttackAt,
  primaryReach,
} from "./attackRange";
import { customTerrainCell } from "./terrain";

const ACTOR = "gm";

/** A minimal placed combatant — these helpers read only `id`, `pos`, `base.size`, `base.weapons`. */
function unit(id: string, pos: { x: number; y: number } | null, size = 1): Combatant {
  return partialCombatant({
    id,
    kind: "mech",
    pos: pos ? { grid: "square", x: pos.x, y: pos.y } : null,
    base: { size, allegiance: "pc" },
    statuses: [],
  });
}

const has = (set: Set<string>, x: number, y: number) => set.has(squareKey(square(x, y)));

describe("primaryReach", () => {
  test("prefers Range/Threat as the targeting distance", () => {
    expect(primaryReach([{ kind: "range", val: 10 }, { kind: "blast", val: 2 }])).toBe(10);
    expect(primaryReach([{ kind: "threat", val: 3 }])).toBe(3);
  });
  test("falls back to a projected (Line/Cone) then area (Blast/Burst) value", () => {
    expect(primaryReach([{ kind: "line", val: 5 }])).toBe(5);
    expect(primaryReach([{ kind: "blast", val: 2 }])).toBe(2);
  });
  test("no usable range → 0", () => {
    expect(primaryReach([])).toBe(0);
  });
});

describe("isAreaRange", () => {
  test("true for any Blast/Burst/Line/Cone, false for plain Range/Threat", () => {
    expect(isAreaRange([{ kind: "range", val: 10 }])).toBe(false);
    expect(isAreaRange([{ kind: "threat", val: 1 }])).toBe(false);
    expect(isAreaRange([{ kind: "range", val: 10 }, { kind: "blast", val: 1 }])).toBe(true);
    expect(isAreaRange([{ kind: "line", val: 5 }])).toBe(true);
    expect(isAreaRange([{ kind: "cone", val: 3 }])).toBe(true);
    expect(isAreaRange([{ kind: "burst", val: 2 }])).toBe(true);
  });
});

describe("attackReachCells", () => {
  test("a Range-10 Size-1 attacker washes the Chebyshev disk around its cell", () => {
    const a = unit("a", { x: 5, y: 5 });
    const cells = attackReachCells(a, [{ kind: "range", val: 10 }])!;
    expect(cells).not.toBeNull();
    expect(has(cells, 5, 5)).toBe(true); // own cell
    expect(has(cells, 15, 5)).toBe(true); // 10 east — in reach
    expect(has(cells, 16, 5)).toBe(false); // 11 east — out of reach
    expect(has(cells, 15, 15)).toBe(true); // 10 diagonal (Chebyshev) — in reach
  });

  test("a Size-2 attacker's reach unions over its whole footprint", () => {
    const a = unit("a", { x: 0, y: 0 }, 2);
    const cells = attackReachCells(a, [{ kind: "threat", val: 1 }])!;
    expect(has(cells, 2, 1)).toBe(true);
    expect(has(cells, 2, 2)).toBe(true); // diagonal off the (1,1) corner
    expect(has(cells, 3, 1)).toBe(false); // two out from the nearest footprint cell
  });

  test("unplaced attacker or no range → null", () => {
    expect(attackReachCells(unit("a", null), [{ kind: "range", val: 5 }])).toBeNull();
    expect(attackReachCells(unit("a", { x: 0, y: 0 }), [])).toBeNull();
  });
});

describe("attackAffectedCells", () => {
  const attacker = unit("a", { x: 0, y: 0 });

  test("a plain Range weapon highlights only the aimed cell", () => {
    const cells = attackAffectedCells(attacker, square(5, 0), [{ kind: "range", val: 10 }]);
    expect(cells).toEqual(new Set([squareKey(square(5, 0))]));
  });

  test("a Blast adds the disk around the target", () => {
    const cells = attackAffectedCells(attacker, square(5, 0), [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }]);
    expect(has(cells, 5, 0)).toBe(true); // target
    expect(has(cells, 6, 1)).toBe(true); // within Blast 1 of target
    expect(has(cells, 7, 0)).toBe(false); // outside Blast 1
  });

  test("a Line projects a ray of its length from the attacker toward the cursor", () => {
    const cells = attackAffectedCells(attacker, square(3, 0), [{ kind: "line", val: 4 }]);
    expect(has(cells, 1, 0)).toBe(true);
    expect(has(cells, 4, 0)).toBe(true); // full length 4, past the cursor cell
    expect(has(cells, 5, 0)).toBe(false);
  });

  test("a Cone fans the wedge from the attacker toward the cursor", () => {
    const cells = attackAffectedCells(attacker, square(2, 0), [{ kind: "cone", val: 2 }]);
    expect(has(cells, 1, 0)).toBe(true);
    expect(has(cells, 2, 2)).toBe(true); // edge of the east cone at length 2
    expect(has(cells, 0, 0)).toBe(false); // apex excluded
  });
});

describe("attackAffectedCombatants", () => {
  /** Build an EncounterState carrying just the given placed combatants (no walls) — a real
   *  `emptyEncounter` base (`terrain`/`edges`/`mapRadius` all present) so the LoS filter's
   *  `worldFor(state)` read below doesn't trip on a bare cast missing required fields. */
  function stateOf(...cs: Combatant[]): EncounterState {
    const combatants: Record<string, Combatant> = {};
    for (const c of cs) combatants[c.id] = c;
    return { ...emptyEncounter("t", "T", "2d-square"), combatants };
  }

  test("a single-target weapon hits only the occupant of the aimed cell, never the attacker", () => {
    const attacker = unit("a", { x: 0, y: 0 });
    const victim = unit("v", { x: 5, y: 0 });
    const bystander = unit("b", { x: 5, y: 3 });
    const state = stateOf(attacker, victim, bystander);
    const hit = attackAffectedCombatants({ state, attacker, target: square(5, 0), range: [{ kind: "range", val: 10 }] });
    expect(hit).toEqual(["v"]);
  });

  test("a Blast at a cell catches every combatant whose footprint intersects the disk", () => {
    const attacker = unit("a", { x: 0, y: 0 });
    const v1 = unit("v1", { x: 5, y: 0 }); // the aimed cell
    const v2 = unit("v2", { x: 6, y: 1 }); // within Blast 1
    const far = unit("far", { x: 9, y: 9 }); // outside
    const state = stateOf(attacker, v1, v2, far);
    const hit = attackAffectedCombatants({ state, attacker, target: square(5, 0), range: [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }] });
    expect(new Set(hit)).toEqual(new Set(["v1", "v2"]));
    expect(hit).not.toContain("far");
  });

  test("a Line from the attacker hits everyone along the ray", () => {
    const attacker = unit("a", { x: 0, y: 0 });
    const onLine = unit("on", { x: 3, y: 0 });
    const offLine = unit("off", { x: 3, y: 2 });
    const state = stateOf(attacker, onLine, offLine);
    const hit = attackAffectedCombatants({ state, attacker, target: square(5, 0), range: [{ kind: "line", val: 5 }] });
    expect(hit).toEqual(["on"]);
  });

  test("a Size-2 victim is caught when ANY of its footprint cells is in the template", () => {
    const attacker = unit("a", { x: 0, y: 0 });
    // Anchor (5,0) Size-2 → footprint {(5,0),(6,0),(5,1),(6,1)}. Aim the bare cell (6,1).
    const big = unit("big", { x: 5, y: 0 }, 2);
    const state = stateOf(attacker, big);
    const hit = attackAffectedCombatants({ state, attacker, target: square(6, 1), range: [{ kind: "range", val: 10 }] });
    expect(hit).toEqual(["big"]);
  });
});

describe("attackAffectedCombatants — LoS exclusion (los-attack-area-exclusion Phase 2)", () => {
  // A Blast lands at (0,0), radius 2. `sheltered` sits at (2,0) — straight-line behind a wall at
  // (1,0) — and `exposed` sits at (0,2), an equal distance from the center with nothing in the way.
  // Both are within the Blast-2 disk; only the wall should tell them apart. The attacker sits well
  // outside the template (its position is irrelevant to a Blast's anchor — the aimed cell is).
  const BLAST: { kind: "blast"; val: number }[] = [{ kind: "blast", val: 2 }];

  /** Build a real (reducer-driven) EncounterState: the given placed combatants, plus a `blocksSight`
   *  wall cell if given — the real `set_terrain` command, mirroring `combatInspector.test.ts`'s
   *  `attackTargetLosBlocked` fixtures rather than hand-rolling terrain into a bare object literal. */
  function walledState(cs: Combatant[], wall?: { x: number; y: number }): EncounterState {
    let s = emptyEncounter("los-area-t", "LoS Area Test", "2d-square");
    for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
    if (wall) s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(wall.x, wall.y), terrain: customTerrainCell({ blocksSight: true }) })).state;
    return s;
  }

  test("a walled-off target is dropped from the hit set; an exposed target in the SAME template is retained", () => {
    const attacker = unit("a", { x: 10, y: 10 });
    const sheltered = unit("sheltered", { x: 2, y: 0 });
    const exposed = unit("exposed", { x: 0, y: 2 });
    const state = walledState([attacker, sheltered, exposed], { x: 1, y: 0 });
    const hit = attackAffectedCombatants({ state, attacker, target: square(0, 0), range: BLAST });
    expect(hit).toContain("exposed");
    expect(hit).not.toContain("sheltered");
  });

  test("no wall ⇒ both are hit (the wall, not the geometry, is what excludes)", () => {
    const attacker = unit("a", { x: 10, y: 10 });
    const sheltered = unit("sheltered", { x: 2, y: 0 });
    const exposed = unit("exposed", { x: 0, y: 2 });
    const state = walledState([attacker, sheltered, exposed]); // no wall
    const hit = attackAffectedCombatants({ state, attacker, target: square(0, 0), range: BLAST });
    expect(new Set(hit)).toEqual(new Set(["sheltered", "exposed"]));
  });

  test("a Seeking weapon is EXEMPT — the walled target is retained (RAW p.65)", () => {
    const attacker = unit("a", { x: 10, y: 10 });
    const sheltered = unit("sheltered", { x: 2, y: 0 });
    const state = walledState([attacker, sheltered], { x: 1, y: 0 });
    const hit = attackAffectedCombatants({ state, attacker, target: square(0, 0), range: BLAST, tags: [{ id: "tg_seeking" }] });
    expect(hit).toContain("sheltered");
  });

  test("an Arcing weapon is EXEMPT — the walled target is retained (RAW p.65)", () => {
    const attacker = unit("a", { x: 10, y: 10 });
    const sheltered = unit("sheltered", { x: 2, y: 0 });
    const state = walledState([attacker, sheltered], { x: 1, y: 0 });
    const hit = attackAffectedCombatants({ state, attacker, target: square(0, 0), range: BLAST, tags: [{ id: "tg_arcing" }] });
    expect(hit).toContain("sheltered");
  });

  test("a single-target (non-area) weapon is ungated here — LoS is the initiation gate's job", () => {
    // Same wall, but the occupant of the aimed cell has no area shape to filter through.
    const attacker = unit("a", { x: 10, y: 10 });
    const sheltered = unit("sheltered", { x: 2, y: 0 });
    const state = walledState([attacker, sheltered], { x: 1, y: 0 });
    const hit = attackAffectedCombatants({ state, attacker, target: square(2, 0), range: [{ kind: "range", val: 20 }] });
    expect(hit).toEqual(["sheltered"]);
  });

  test("attackAffectedCombatantKeys (the grid-agnostic PORT twin) stays in lockstep on the SAME scenario", () => {
    const attacker = unit("a", { x: 10, y: 10 });
    const sheltered = unit("sheltered", { x: 2, y: 0 });
    const exposed = unit("exposed", { x: 0, y: 2 });
    const state = walledState([attacker, sheltered, exposed], { x: 1, y: 0 });
    const squareHit = attackAffectedCombatants({ state, attacker, target: square(0, 0), range: BLAST });
    const portHit = attackAffectedCombatantKeys({ state, attacker, aim: squareCell(0, 0), range: BLAST });
    expect(new Set(portHit)).toEqual(new Set(squareHit));
    expect(portHit).toContain("exposed");
    expect(portHit).not.toContain("sheltered");
  });

  test("sparesAllies (the Veil Rifle) drops the wielder's own side from the hit set; a hostile in the SAME template stays", () => {
    const attacker = unit("a", { x: 10, y: 10 });
    const ally = unit("ally", { x: 0, y: 1 });
    const pc = unit("hostile", { x: 1, y: 0 });
    const hostile: Combatant = { ...pc, base: { ...pc.base, allegiance: "npc" } };
    const state = walledState([attacker, ally, hostile]);
    expect(new Set(attackAffectedCombatantKeys({ state, attacker, aim: squareCell(0, 0), range: BLAST }))).toEqual(new Set(["ally", "hostile"]));
    expect(attackAffectedCombatantKeys({ state, attacker, aim: squareCell(0, 0), range: BLAST, sparesAllies: true })).toEqual(["hostile"]);
  });
});

describe("combatantInReach (the UI hard-disable predicate, range-enforcement Phase 4)", () => {
  // The reach wash a Range-5 attacker at (0,0) paints: every cell within Chebyshev 5 of its footprint.
  const reach = attackReachCells(unit("a", { x: 0, y: 0 }), [{ kind: "range", val: 5 }])!;

  test("a target inside the wash is in reach; one beyond it is not (matches checkAttackRange)", () => {
    expect(combatantInReach(unit("near", { x: 5, y: 0 }), reach)).toBe(true); // distance 5 = reach
    expect(combatantInReach(unit("far", { x: 6, y: 0 }), reach)).toBe(false); // distance 6 > reach
  });

  test("a Size-2 target is in reach when ANY footprint cell touches the wash (boundary-hugging)", () => {
    // Anchor (6,0) Size-2 → footprint {(6,0),(7,0),(6,1),(7,1)} — none within 5 of (0,0)'s footprint.
    expect(combatantInReach(unit("bigFar", { x: 6, y: 0 }, 2), reach)).toBe(false);
    // Anchor (5,0) Size-2 → footprint includes (5,0), which is exactly at reach 5 ⇒ in reach.
    expect(combatantInReach(unit("bigNear", { x: 5, y: 0 }, 2), reach)).toBe(true);
  });

  test("an unplaced / off-square target is never 'in reach' (no footprint cell to test)", () => {
    expect(combatantInReach(unit("unplaced", null), reach)).toBe(false);
  });
});

describe("isRangedAttackAt (ll1-readiness 2.11)", () => {
  const PROTOTYPE = [{ kind: "threat" as const, val: 1 }, { kind: "range" as const, val: 10 }];
  const CQB = [{ kind: "range" as const, val: 5 }, { kind: "threat" as const, val: 3 }];

  test("a Threat-first weapon with a Range is melee within its Threat and ranged beyond it", () => {
    expect(isRangedAttackAt(PROTOTYPE, 1)).toBe(false);
    expect(isRangedAttackAt(PROTOTYPE, 2)).toBe(true);
    expect(isRangedAttackAt(PROTOTYPE, null)).toBe(true);
  });

  test("a CQB weapon [Range 5, Threat 3] stays ranged adjacent; a plain melee weapon stays melee", () => {
    expect(isRangedAttackAt(CQB, 1)).toBe(true);
    expect(isRangedAttackAt([{ kind: "threat", val: 1 }], 5)).toBe(false);
  });
});
