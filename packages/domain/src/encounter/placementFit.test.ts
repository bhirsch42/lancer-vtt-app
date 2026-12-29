/**
 * `placementFit.ts`'s cause arm ({@link placementFailure}) and the endpoint reject messages it
 * feeds (`move_token` deploy, `place_token`, `teleport_token`) — projects/cli-invalid-action-errors
 * Phase 3b, D6 (sensitivity split) and D8 (the `move` deploy reject's place_token pointer).
 *
 * Board: a 10x10 square grid, solid terrain at 5,5, `alpha` (Size 1, pc) at 1,1, `big` (Size 2,
 * npc) at 7,1 covering 7..8 x 1..2.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import { emptyEncounter } from "./migrate";
import { FLYING_STATUS, TERRAFORMING_STATUS } from "./movement";
import { placementFailure, placementFits } from "./placementFit";
import { applyEncounter } from "./reducer";
import { squareCell, type Cell, type Combatant, type EncounterState } from "./types";
import { worldFor } from "./world";
import { customTerrainCell } from "./terrain";

const ACTOR = "gm";

function unit(id: string, opts: { size?: number; allegiance?: "pc" | "npc"; teleport?: number; statuses?: string[] } = {}): Combatant {
  const { size = 1, allegiance = "pc", teleport, statuses = [] } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size, allegiance,
      ...(teleport !== undefined ? { teleport: { range: teleport } } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: statuses.map((name) => ({ name })) as Combatant["statuses"],
    pos: null,
  };
}

function apply(s: EncounterState, cmd: Parameters<typeof applyEncounter>[1]): EncounterState {
  return unwrap(applyEncounter(s, cmd)).state;
}

/** The fixture board, plus `extra` combatants added unplaced. */
function board(...extra: Combatant[]): EncounterState {
  let s = emptyEncounter("enc-1", "Fit", "2d-square");
  s = apply(s, { type: "resize_grid", actorId: ACTOR, width: 10, height: 10 });
  s = apply(s, { type: "set_terrain", actorId: ACTOR, cell: squareCell(5, 5), terrain: customTerrainCell({ blocksMovement: true }) });
  for (const c of [unit("alpha"), unit("big", { size: 2, allegiance: "npc" }), ...extra]) {
    s = apply(s, { type: "add_combatant", actorId: ACTOR, combatant: c });
  }
  s = apply(s, { type: "place_token", actorId: ACTOR, combatantId: "alpha", to: squareCell(1, 1) });
  s = apply(s, { type: "place_token", actorId: ACTOR, combatantId: "big", to: squareCell(7, 1) });
  return s;
}

/** A failure with its cell flattened to a key (footprint cells come back untagged). */
function failureAt(s: EncounterState, args: Parameters<typeof placementFailure>[1]) {
  const f = placementFailure(s, args);
  if (!f) return null;
  return { ...f, cell: worldFor(s).key(f.cell) };
}

function rejectReason(s: EncounterState, cmd: Parameters<typeof applyEncounter>[1]): string {
  const r = applyEncounter(s, cmd);
  if (r.ok) throw new Error(`expected ${cmd.type} to reject`);
  return r.error.message;
}

describe("placementFailure — the cause arm", () => {
  const s = board(unit("bravo"), unit("wide", { size: 2 }));
  const key = (c: Cell) => worldFor(s).key(c);

  test("names each cause and its offending cell", () => {
    expect(placementFailure(s, { mover: "bravo", size: 1, anchor: squareCell(3, 3) })).toBeNull();
    expect(failureAt(s, { mover: "bravo", size: 1, anchor: squareCell(50, 50) })).toEqual({ cause: "off-map", cell: "50,50" });
    expect(failureAt(s, { mover: "bravo", size: 1, anchor: squareCell(-1, -1) })).toEqual({ cause: "off-map", cell: "-1,-1" });
    expect(failureAt(s, { mover: "bravo", size: 1, anchor: squareCell(5, 5) })).toEqual({ cause: "solid-terrain", cell: "5,5" });
    expect(failureAt(s, { mover: "bravo", size: 1, anchor: squareCell(1, 1) })).toEqual({ cause: "occupied", cell: "1,1", occupantId: "alpha" });
    // An ally is passable mid-path (`noStop`) but still bars an endpoint — and is named.
    expect(placementFailure(s, { mover: "bravo", size: 1, anchor: squareCell(8, 2) })).toMatchObject({ cause: "occupied", occupantId: "big" });
  });

  test("a multi-cell footprint straddling the edge is off-map at the first cell past it", () => {
    const f = placementFailure(s, { mover: "wide", size: 2, anchor: squareCell(9, 3) });
    expect(f?.cause).toBe("off-map");
    expect(key(f!.cell)).toBe(key(squareCell(10, 3)));
  });

  test("a multi-cell footprint overlapping terrain AND a token reports the public cause (terrain)", () => {
    let t = board(unit("wide", { size: 2 }), unit("rock-neighbour"));
    t = apply(t, { type: "place_token", actorId: ACTOR, combatantId: "rock-neighbour", to: squareCell(4, 4) });
    expect(failureAt(t, { mover: "wide", size: 2, anchor: squareCell(4, 4) })).toEqual({ cause: "solid-terrain", cell: "5,5" });
  });

  test("a mover never blocks itself", () => {
    expect(placementFailure(s, { mover: "alpha", size: 1, anchor: squareCell(1, 1) })).toBeNull();
  });

  test("a Terraforming mover ignores solid terrain; a Flying one still may not end on it", () => {
    const t = board(unit("rig", { statuses: [TERRAFORMING_STATUS] }), unit("flyer", { statuses: [FLYING_STATUS] }));
    expect(placementFailure(t, { mover: "rig", size: 1, anchor: squareCell(5, 5) })).toBeNull();
    expect(placementFailure(t, { mover: "flyer", size: 1, anchor: squareCell(5, 5) })?.cause).toBe("solid-terrain");
  });

  test("a brand-new spawn sentinel sees every placed token as occupied", () => {
    expect(failureAt(s, { mover: "__spawn__", size: 1, anchor: squareCell(1, 1) })).toEqual({ cause: "occupied", cell: "1,1", occupantId: "alpha" });
  });

  test("consistency: cause === null iff the boolean arm fits, over every anchor and mover", () => {
    const t = board(unit("bravo"), unit("wide", { size: 2 }), unit("rig", { size: 2, statuses: [TERRAFORMING_STATUS] }), unit("flyer", { statuses: [FLYING_STATUS] }));
    const movers: Array<[string, number]> = [["bravo", 1], ["wide", 2], ["rig", 2], ["flyer", 1], ["alpha", 1], ["big", 2], ["__spawn__", 1], ["__spawn__", 3]];
    let checked = 0;
    let failures = 0;
    for (const [mover, size] of movers) {
      for (let x = -2; x <= 11; x++) {
        for (let y = -2; y <= 11; y++) {
          const args = { mover, size, anchor: squareCell(x, y) };
          const fits = placementFits(t, args);
          const failure = placementFailure(t, args);
          expect({ mover, size, x, y, fits, failed: failure !== null }).toEqual({ mover, size, x, y, fits, failed: !fits });
          checked++;
          if (failure) failures++;
        }
      }
    }
    // The spread genuinely exercises both sides.
    expect(failures).toBeGreaterThan(0);
    expect(failures).toBeLessThan(checked);
  });
});

describe("endpoint reject messages — verb x cause (D6, D8)", () => {
  const s = board(unit("bravo"));

  describe("move_token deploy: off-map and terrain named, occupied generic, place_token pointer always", () => {
    const move = (to: Cell) => rejectReason(s, { type: "move_token", actorId: ACTOR, combatantId: "bravo", to });
    const pointer = "; deploy it to a clear cell, or place it out of turn via place_token, whose --nearest picks the closest clear cell)";

    test("off-map", () => {
      expect(move(squareCell(50, 50))).toBe(`move_token: combatant bravo cannot be placed at 50,50 (footprint off-map at 50,50${pointer}`);
    });
    test("solid terrain", () => {
      expect(move(squareCell(5, 5))).toBe(`move_token: combatant bravo cannot be placed at 5,5 (solid terrain at 5,5${pointer}`);
    });
    test("occupied — never names the occupant", () => {
      const reason = move(squareCell(1, 1));
      expect(reason).toBe(`move_token: combatant bravo cannot be placed at 1,1 (overlapping another token${pointer}`);
      expect(reason).not.toContain("alpha");
    });
  });

  describe("place_token (GM-only): every cause named, the occupant included", () => {
    const place = (to: Cell) => rejectReason(s, { type: "place_token", actorId: ACTOR, combatantId: "bravo", to });

    test("off-map", () => {
      expect(place(squareCell(50, 50))).toBe("place_token: combatant bravo cannot be placed at 50,50 (footprint off-map at 50,50)");
    });
    test("solid terrain", () => {
      expect(place(squareCell(5, 5))).toBe("place_token: combatant bravo cannot be placed at 5,5 (solid terrain at 5,5)");
    });
    test("occupied", () => {
      expect(place(squareCell(1, 1))).toBe("place_token: combatant bravo cannot be placed at 1,1 (occupied by alpha at 1,1)");
    });
  });

  describe("teleport_token: off-map and terrain named, occupied generic", () => {
    let t = board(unit("porter", { teleport: 99 }));
    t = apply(t, { type: "place_token", actorId: ACTOR, combatantId: "porter", to: squareCell(3, 3) });
    t = apply(t, { type: "activate_unit", actorId: ACTOR, combatantId: "porter" });
    const teleport = (to: Cell) => rejectReason(t, { type: "teleport_token", actorId: ACTOR, combatantId: "porter", to });

    test("off-map", () => {
      expect(teleport(squareCell(10, 3))).toBe("teleport_token: combatant porter cannot teleport to 10,3 (footprint off-map at 10,3)");
    });
    test("solid terrain", () => {
      expect(teleport(squareCell(5, 5))).toBe("teleport_token: combatant porter cannot teleport to 5,5 (solid terrain at 5,5)");
    });
    test("occupied — never names the occupant", () => {
      const reason = teleport(squareCell(1, 1));
      expect(reason).toBe("teleport_token: combatant porter cannot teleport to 1,1 (occupied)");
      expect(reason).not.toContain("alpha");
    });
  });
});
