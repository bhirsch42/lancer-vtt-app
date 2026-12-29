/**
 * The armed wash's move onto the shared sightline pass (`sightlinesFrom`,
 * `projects/range-preview-cover.md` 1.1-1.4): output parity with the per-cell `terrainVisibility`
 * loop it replaced, the {@link coverAppliesTo} predicate, the melee/Blast hatch change, and a
 * perf pin on a board shaped like landing-zone (44×26, ~240 terrain cells, a dozen cover objects).
 */
import { describe, expect, test } from "bun:test";
import {
  attackReachCellList,
  customTerrainCell,
  emptyEncounter,
  isCharacter,
  setEdgeTerrain,
  squareCell,
  terrainVisibility,
  worldFor,
  type Combatant,
  type CombatantId,
  type EncounterState,
  type ReachCell,
  type TerrainCell,
  type WeaponProfile,
  type WeaponRange,
} from "@lancer-vtt/domain";
import { armedCellSightlines, coverAppliesTo, type CellSightline, type CoverWeapon } from "./combatInspector";

/** `armedCellSightlines` as it stood before the re-point: one `terrainVisibility` per reach cell. */
function legacySightlines(args: { state: EncounterState; attacker: Combatant; reachCells: ReachCell[]; weapon: CoverWeapon | null }): CellSightline[] {
  const { state, attacker, reachCells, weapon } = args;
  const tagged = (id: string) => weapon?.tags?.some((t) => t.id === id) === true;
  const isSeeking = tagged("tg_seeking");
  const ignoresLos = isSeeking || tagged("tg_arcing");
  const space = worldFor(state);
  const from = space.footprint(attacker.pos!, attacker.base.size).cells();
  const occupantByKey = new Map<string, CombatantId>();
  const objectFallbackByKey = new Map<string, CombatantId>();
  for (const c of Object.values(state.combatants)) {
    if (!c.pos) continue;
    for (const cell of space.footprint(c.pos, c.base.size).cells()) {
      const key = space.key(cell);
      if (isCharacter(c)) occupantByKey.set(key, c.id);
      else if (!objectFallbackByKey.has(key)) objectFallbackByKey.set(key, c.id);
    }
  }
  for (const [key, id] of objectFallbackByKey) if (!occupantByKey.has(key)) occupantByKey.set(key, id);
  return reachCells.map(({ key, cell }) => {
    const sight = terrainVisibility({
      space,
      terrain: state.terrain,
      from,
      to: [cell],
      edges: state.edges,
      combatants: state.combatants,
      excludeCoverFrom: occupantByKey.get(key),
      areaEffects: state.areaEffects,
    });
    return { key, visible: sight.visible || ignoresLos, cover: isSeeking ? ("none" as const) : sight.cover };
  });
}

/** A deterministic PRNG, so the fixture is the same board on every run. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weapon(id: string, range: WeaponRange[], tags: string[] = []): WeaponProfile {
  return {
    id,
    name: id,
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    range,
    ...(tags.length > 0 ? { tags: tags.map((t) => ({ id: t })) } : {}),
  };
}

const SNIPER_RIFLE = weapon("rifle", [{ kind: "range", val: 25 }]);
const MORTAR = weapon("mortar", [{ kind: "range", val: 15 }], ["tg_arcing"]);
const SEEKER = weapon("seeker", [{ kind: "range", val: 15 }], ["tg_seeking"]);
const SWORD = weapon("sword", [{ kind: "threat", val: 1 }]);
const LAUNCHER = weapon("launcher", [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }]);

function mech(id: string, at: [number, number], size = 1): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(...at),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size, attackBonus: 0, weapons: [SNIPER_RIFLE, MORTAR, SEEKER, SWORD, LAUNCHER], allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function prop(id: string, at: [number, number], profile: { size: number; blocksSight?: boolean; cover?: "soft" | "hard"; blocksMovement?: boolean }): Combatant {
  const { size, ...objectProfile } = profile;
  return {
    id,
    kind: "object",
    name: id,
    pos: squareCell(...at),
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size, maxStructure: undefined, maxStress: undefined, objectProfile, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/**
 * A 44×26 board shaped like landing-zone: ~240 catalogue terrain cells, a dozen cover objects
 * (hard wrecks, sight-blocking trees, a passable soft-cover hedge a mech stands on), a few low
 * walls, and two smoke clouds, one of which the sniper stands in.
 */
function landingZoneLike(): EncounterState {
  const rand = mulberry32(42);
  const s = emptyEncounter("lz", "LZ", "2d-square");
  s.gridWidth = 44;
  s.gridHeight = 26;
  const tiles = ["scrub", "thick-brush", "deadfall", "trees", "giant-trunk", "mud"];
  const terrain: Record<string, TerrainCell> = {};
  while (Object.keys(terrain).length < 240) {
    const x = Math.floor(rand() * 44);
    const y = 2 + Math.floor(rand() * 22);
    terrain[`${x},${y}`] = { tile: tiles[Math.floor(rand() * tiles.length)]! } as TerrainCell;
  }
  terrain["30,6"] = customTerrainCell({ blocksSight: true });
  s.terrain = terrain;
  const space = worldFor(s);
  for (let x = 18; x < 24; x++) s.edges = setEdgeTerrain({ space, edges: s.edges, a: squareCell(x, 4), b: squareCell(x, 5), flags: { cover: x % 2 === 0 ? "hard" : "soft" } });
  s.edges = setEdgeTerrain({ space, edges: s.edges, a: squareCell(10, 10), b: squareCell(11, 10), flags: { blocksSight: true, blocksMovement: true } });
  const combatants: Combatant[] = [
    mech("sniper", [24, 0]),
    mech("rig", [35, 13], 4),
    mech("lrb", [11, 20]),
    mech("on-hedge", [16, 9]),
    prop("wreck-1", [26, 10], { size: 2, cover: "hard", blocksMovement: true }),
    prop("wreck-2", [14, 15], { size: 2, cover: "hard", blocksMovement: true }),
    prop("wreck-3", [6, 6], { size: 3, cover: "hard", blocksMovement: true }),
    prop("hedge", [16, 9], { size: 1, cover: "soft" }),
    prop("hedge-2", [17, 9], { size: 1, cover: "soft" }),
  ];
  for (let i = 0; i < 8; i++) combatants.push(prop(`tree-${i}`, [3 + i * 5, 12 + (i % 3) * 3], { size: 1, blocksSight: true, cover: "soft", blocksMovement: true }));
  s.combatants = Object.fromEntries(combatants.map((c) => [c.id, c]));
  s.areaEffects = {
    "smoke-near": { id: "smoke-near", origin: squareCell(24, 1), shape: "disk", size: 1, grants: "soft_cover", source: "sniper", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0 },
    "smoke-far": { id: "smoke-far", origin: squareCell(20, 14), shape: "disk", size: 2, grants: "soft_cover", source: "sniper", expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0 },
  };
  return s;
}

function onBoard(state: EncounterState, reach: ReachCell[]): ReachCell[] {
  const world = worldFor(state);
  return reach.filter((r) => world.inBounds(r.cell));
}

describe("armedCellSightlines on sightlinesFrom — parity with the per-cell loop it replaced", () => {
  const state = landingZoneLike();
  for (const [attackerId, w] of [
    ["sniper", SNIPER_RIFLE],
    ["sniper", MORTAR],
    ["sniper", SEEKER],
    ["rig", MORTAR],
    ["lrb", SNIPER_RIFLE],
    ["on-hedge", SNIPER_RIFLE],
  ] as const) {
    test(`${attackerId} with ${w.id}: every on-board cell matches, and off-board cells are dropped`, () => {
      const attacker = state.combatants[attackerId]!;
      const reach = attackReachCellList(state, attacker, w.range!)!;
      const next = armedCellSightlines({ state, attacker, reachCells: reach, weapon: w });
      const legacy = legacySightlines({ state, attacker, reachCells: onBoard(state, reach), weapon: w });
      expect(next).toEqual(legacy);
      expect(next.length).toBeLessThan(reach.length);
      // The fixture exercises every grade, or parity would prove little.
      if (w === SNIPER_RIFLE && attackerId === "sniper") {
        expect(next.some((c) => !c.visible)).toBe(true);
        expect(next.some((c) => c.visible && c.cover === "soft")).toBe(true);
        expect(next.some((c) => c.visible && c.cover === "hard")).toBe(true);
      }
    });
  }

  test("a cover object's own cell excludes its own cover, and a mech on a hedge counts the hedge", () => {
    const attacker = state.combatants["lrb"]!;
    const cells = [
      { key: "26,10", cell: squareCell(26, 10) },
      { key: "16,9", cell: squareCell(16, 9) },
    ];
    expect(armedCellSightlines({ state, attacker, reachCells: cells, weapon: SNIPER_RIFLE })).toEqual(legacySightlines({ state, attacker, reachCells: cells, weapon: SNIPER_RIFLE }));
  });
});

describe("coverAppliesTo — cover hatches only where it changes the to-hit roll", () => {
  const cases: Array<[string, CoverWeapon | null, boolean]> = [
    ["Range", { range: [{ kind: "range", val: 10 }] }, true],
    ["Line", { range: [{ kind: "line", val: 5 }] }, true],
    ["Cone", { range: [{ kind: "cone", val: 3 }] }, true],
    ["Burst", { range: [{ kind: "burst", val: 2 }] }, true],
    ["Arcing", { range: [{ kind: "range", val: 15 }], tags: [{ id: "tg_arcing" }] }, true],
    ["Range + Threat (a Shotgun)", { range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }] }, true],
    ["Threat only", { range: [{ kind: "threat", val: 1 }] }, false],
    ["Thrown melee", { range: [{ kind: "threat", val: 1 }], tags: [{ id: "tg_thrown", val: 5 }] }, true],
    ["Blast", { range: [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }] }, false],
    ["Seeking", { range: [{ kind: "range", val: 15 }], tags: [{ id: "tg_seeking" }] }, false],
    ["no weapon resolved", null, true],
  ];
  for (const [name, w, want] of cases) test(`${name} → ${want}`, () => expect(coverAppliesTo(w)).toBe(want));
});

describe("melee and Blast washes keep the clip and lose the hatch", () => {
  const state = landingZoneLike();
  const attacker = state.combatants["sniper"]!;
  for (const w of [SWORD, LAUNCHER]) {
    test(w.id, () => {
      const reach = attackReachCellList(state, attacker, w.range!)!;
      const next = armedCellSightlines({ state, attacker, reachCells: reach, weapon: w });
      const ranged = armedCellSightlines({ state, attacker, reachCells: reach, weapon: { range: [{ kind: "range", val: w.range![0]!.val }] } });
      expect(next.map((c) => c.visible)).toEqual(ranged.map((c) => c.visible));
      expect(ranged.some((c) => c.cover !== "none")).toBe(true);
      expect(next.every((c) => c.cover === "none")).toBe(true);
    });
  }
});

describe("perf pin: one Range 25 pass on a landing-zone-shaped board", () => {
  test("median under 60 ms (bun measures ~5-10 ms; the margin is for a loaded CI box)", () => {
    const state = landingZoneLike();
    const attacker = state.combatants["sniper"]!;
    const reach = attackReachCellList(state, attacker, SNIPER_RIFLE.range!)!;
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t0 = performance.now();
      armedCellSightlines({ state, attacker, reachCells: reach, weapon: SNIPER_RIFLE });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[3]!).toBeLessThan(60);
  });
});
