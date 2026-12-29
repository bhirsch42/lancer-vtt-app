/**
 * `measureBetween` and `losBetween` — the one measure/sight fold `lvtt encounter measure`, `lvtt
 * encounter los` and the board's Measure tool share (`projects/measurement-tool.md` Phase 2).
 *
 * Proves: the distance is the engine's range count (it equals `combatantRange` /
 * `combatantCellRange` for every pair on a Size ½/1/2/3 field, and on open ground the cells within
 * Speed are the unit's movement reach); the counted cells number exactly the distance; the nearest
 * pair is deterministic on a tie; and the sight readout counts the Goliath's Guardian ("Allied
 * characters can use the Goliath for hard cover", Core p.300) the way the attack's to-hit does
 * (`alliedCoverCells`), so `los` never reports soft/no cover for a shot the resolver applies hard
 * cover to. `packages/ai/src/ev.guardian.test.ts` pins the resolver on the same field.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, reachableCells, squareCell, tagCell, worldFor, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadOverlay } from "./loader";
import { SEED_OVERLAY } from "./seed";
import type { LoadedOverlay } from "./loader";
import { losBetween, measureBetween } from "./measure";
import { combatantCellRange, combatantRange, footprintCells } from "./spatialAnswerer";

const GUARDIAN_ID = "npcf_guardian_goliath";
const WITH_GUARDIAN: LoadedOverlay = { ...SEED_OVERLAY, ...loadOverlay([{ id: GUARDIAN_ID, effects: [{ kind: "modifier", mod: { coverToAllies: "hard" } }] }]) };
const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 0, sides: 0, bonus: 2, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 15 }] };

function unit(id: string, opts: { x: number; y: number; side: "pc" | "npc"; size?: number; features?: string[] }): Combatant {
  return {
    id,
    kind: opts.side === "pc" ? "mech" : "npc",
    name: id,
    base: {
      allegiance: opts.side, maxHp: 30, maxHeat: 8, armor: 0, evasion: 5, edef: 8, speed: 4, size: opts.size ?? 1, attackBonus: 0, saveTarget: 10, weapons: [RIFLE],
      ...(opts.features ? { npcFeatureEffectIds: opts.features } : {}),
    },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(opts.x, opts.y),
  };
}

function encounterWith(units: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 20, height: 20 })).state;
  for (const c of units) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function allCells(): Cell[] {
  const out: Cell[] = [];
  for (let x = 0; x < 20; x++) for (let y = 0; y < 20; y++) out.push(squareCell(x, y));
  return out;
}

/** The Goliath covers x 4..6, y 0..2; `ally` (npc) and `pc2` stand adjacent to its far side. */
function guardianField(): EncounterState {
  return encounterWith([
    unit("goliath", { x: 5, y: 1, side: "npc", size: 3, features: [GUARDIAN_ID] }),
    unit("pc", { x: 0, y: 1, side: "pc" }),
    unit("ally", { x: 7, y: 1, side: "npc" }),
    unit("npcShooter", { x: 0, y: 2, side: "npc" }),
    unit("pc2", { x: 7, y: 2, side: "pc" }),
  ]);
}

/** Size ½, 1, 2 and 3 units scattered so pairs sit orthogonal, diagonal and off-axis to each other. */
function sizedField(): EncounterState {
  return encounterWith([
    unit("half", { x: 2, y: 3, side: "pc", size: 0.5 }),
    unit("one", { x: 11, y: 4, side: "npc" }),
    unit("two", { x: 6, y: 12, side: "pc", size: 2 }),
    unit("three", { x: 15, y: 15, side: "npc", size: 3 }),
    unit("unplaced", { x: 0, y: 0, side: "npc" }),
  ]);
}

describe("los counts the Goliath's Guardian", () => {
  const state = guardianField();
  const c = state.combatants;

  test("an ally of the Goliath behind it reads hard cover", () => {
    expect(losBetween({ state, from: c["pc"]!, to: c["ally"]!, overlay: WITH_GUARDIAN })).toMatchObject({ visible: true, cover: "hard" });
  });

  test("without the Guardian entry the same line reads no cover (the Goliath alone is not cover)", () => {
    expect(losBetween({ state, from: c["pc"]!, to: c["ally"]!, overlay: SEED_OVERLAY })).toMatchObject({ visible: true, cover: "none" });
  });

  test("a hostile of the Goliath behind it gets nothing (Guardian covers allies only)", () => {
    expect(losBetween({ state, from: c["npcShooter"]!, to: c["pc2"]!, overlay: WITH_GUARDIAN })).toMatchObject({ visible: true, cover: "none" });
  });

  test("measure's sight equals los for every unit pair, with and without the Guardian", () => {
    for (const overlay of [WITH_GUARDIAN, SEED_OVERLAY]) {
      for (const a of Object.values(c)) {
        for (const b of Object.values(c)) {
          if (a.id === b.id) continue;
          expect(measureBetween({ state, from: { unit: a.id }, to: { unit: b.id }, overlay })!.sight).toEqual(losBetween({ state, from: a, to: b, overlay }));
        }
      }
    }
  });
});

describe("measureBetween counts as the engine counts range", () => {
  const state = sizedField();
  state.combatants["unplaced"]!.pos = null;
  const placed = Object.values(state.combatants).filter((u) => u.pos);
  const world = worldFor(state);

  test("every unit pair equals combatantRange, and the counted cells number the distance", () => {
    for (const a of placed) {
      for (const b of placed) {
        const m = measureBetween({ state, from: { unit: a.id }, to: { unit: b.id } })!;
        expect({ pair: [a.id, b.id], d: m.distance }).toEqual({ pair: [a.id, b.id], d: combatantRange(state, a.id, b.id)! });
        expect(m.counted.length).toBe(m.distance);
        expect(world.distance(m.nearest[0], m.nearest[1])).toBe(m.distance);
      }
    }
  });

  test("every unit–cell pair equals combatantCellRange, both ways round", () => {
    for (const a of placed) {
      for (const cell of allCells()) {
        const want = combatantCellRange(state, a.id, cell)!;
        const out = measureBetween({ state, from: { unit: a.id }, to: { cell } })!;
        const back = measureBetween({ state, from: { cell }, to: { unit: a.id } })!;
        expect([out.distance, back.distance, out.counted.length]).toEqual([want, want, want]);
      }
    }
  });

  test("a diagonal step counts one (Core p.62): 3,3 to 7,7 is 4, with a pip on each diagonal cell", () => {
    const m = measureBetween({ state, from: { cell: squareCell(3, 3) }, to: { cell: squareCell(7, 7) } })!;
    expect(m.distance).toBe(4);
    expect(m.counted).toEqual([squareCell(4, 4), squareCell(5, 5), squareCell(6, 6), squareCell(7, 7)]);
  });

  test("a Size-2 unit measures from its nearest edge; the counted line ends on the far end", () => {
    const m = measureBetween({ state, from: { unit: "two" }, to: { unit: "one" } })!;
    expect(m.fromCells).toHaveLength(4);
    expect(m.fromCells).toContainEqual(m.nearest[0]);
    expect(m.counted.at(-1)).toEqual(m.nearest[1]);
  });

  test("the nearest pair is deterministic on a tie: the lowest key pair wins, either direction", () => {
    const tied = encounterWith([unit("big", { x: 5, y: 5, side: "npc", size: 3 })]);
    // From 5,0 the Size-3 block (4..6 × 4..6) is 4 away at 4,4, 5,4 and 6,4.
    expect(measureBetween({ state: tied, from: { cell: squareCell(5, 0) }, to: { unit: "big" } })!.nearest).toEqual([squareCell(5, 0), squareCell(4, 4)]);
    expect(measureBetween({ state: tied, from: { unit: "big" }, to: { cell: squareCell(5, 0) } })!.nearest).toEqual([squareCell(4, 4), squareCell(5, 0)]);
  });

  test("a measure to your own footprint is 0 with nothing counted", () => {
    const m = measureBetween({ state, from: { unit: "three" }, to: { cell: squareCell(15, 15) } })!;
    expect([m.distance, m.counted]).toEqual([0, []]);
  });

  test("an unplaced or unknown unit gives null", () => {
    expect(measureBetween({ state, from: { unit: "unplaced" }, to: { unit: "one" } })).toBeNull();
    expect(measureBetween({ state, from: { cell: squareCell(1, 1) }, to: { unit: "nobody" } })).toBeNull();
  });
});

describe("a unit end pointed at one of its cells (`at`) anchors the ruler there", () => {
  const state = sizedField();
  const world = worldFor(state);
  const footprint = footprintCells(world, state.combatants["two"]!);
  const start = squareCell(15, 3);

  test("the Size-2 footprint has four cells", () => {
    expect(footprint).toHaveLength(4);
  });

  for (const [i, at] of footprint.map((c, i) => [i, tagCell("2d-square", c)] as const)) {
    test(`footprint cell ${i}: the ruler ends on the pointed cell, and \`range\` is still the footprint's`, () => {
      const m = measureBetween({ state, from: { cell: start }, to: { unit: "two", at } })!;
      expect(m.nearest[1]).toEqual(at);
      expect(m.distance).toBe(world.distance(start, at));
      expect(m.counted.length).toBe(m.distance);
      expect(m.counted.at(-1)).toEqual(at);
      expect(m.toCells).toHaveLength(4);
      expect(m.range).toBe(combatantCellRange(state, "two", start)!);
    });
  }

  test("a pointed start anchors the start the same way, and sight is still the footprints'", () => {
    const at = tagCell("2d-square", footprint[0]!);
    const m = measureBetween({ state, from: { unit: "two", at }, to: { unit: "one" } })!;
    const bound = measureBetween({ state, from: { unit: "two" }, to: { unit: "one" } })!;
    expect(m.nearest[0]).toEqual(at);
    expect(m.range).toBe(combatantRange(state, "two", "one")!);
    expect(m.sight).toEqual(bound.sight);
  });

  test("without `at`, range equals distance", () => {
    const m = measureBetween({ state, from: { unit: "two" }, to: { unit: "one" } })!;
    expect(m.range).toBe(m.distance);
  });
});

describe("on open ground, measure agrees with the movement reach", () => {
  for (const size of [1, 2]) {
    test(`Size ${size}: the cells within Speed are the cells its footprint can reach`, () => {
      let state = encounterWith([unit("mover", { x: 9, y: 9, side: "pc", size })]);
      state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "mover" })).state;
      const world = worldFor(state);
      const reach = reachableCells(state, state.combatants["mover"]!)!;
      const within = allCells()
        .filter((cell) => measureBetween({ state, from: { unit: "mover" }, to: { cell } })!.distance <= 4)
        .map((cell) => world.key(cell));
      expect(new Set(within)).toEqual(reach);
    });
  }
});
