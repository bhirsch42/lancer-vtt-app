/**
 * The painter's scene decisions, checked without a canvas: cover props partition cleanly across
 * chunks (each drawn by exactly one chunk's plan, the same as the whole board's), regions paint
 * calm before rough before liquid, props are placed clear of each other and of impassable ground,
 * and a raised region stands at one height.
 */
import { describe, expect, test } from "bun:test";
import { terrainCellProblem, type TerrainMap } from "@lancer-vtt/domain";
import landingZone from "./fixtures/landing-zone.json";
import { CELL } from "../combatCells";
import { CHUNK, boardRect, chunkRect, clusterPlan, maskCells, maskHas } from "./geometry";
import { type PropDraw, coverProps, prepareScene, propFootprint, wallHeight } from "./scene";

const lz = prepareScene({ board: { width: landingZone.width, height: landingZone.height }, terrain: landingZone.terrain as TerrainMap, edges: {} });

describe("scene", () => {
  test("the landing-zone fixture is valid stored terrain", () => {
    const cells = Object.values(landingZone.terrain);
    expect(cells.length).toBe(521);
    expect(cells.filter((c) => terrainCellProblem(c) !== null)).toEqual([]);
  });

  test("cover props partition across chunks: every prop comes from exactly one chunk, as on the whole board", () => {
    const key = (p: object) => JSON.stringify(p);
    const whole = coverProps(lz, boardRect(lz.board)).map(key).sort();
    const parts: string[] = [];
    for (let cy = 0; cy * CHUNK < lz.board.height; cy++) {
      for (let cx = 0; cx * CHUNK < lz.board.width; cx++) parts.push(...coverProps(lz, chunkRect(lz.board, cx, cy)).map(key));
    }
    expect(parts.sort()).toEqual(whole);
    expect(whole.length).toBeGreaterThan(500);
  });

  test("props sort top to bottom, and each tile's props carry its grade's shadow", () => {
    const props = coverProps(lz, boardRect(lz.board));
    for (let k = 1; k < props.length; k++) expect(props[k]!.cy).toBeGreaterThanOrEqual(props[k - 1]!.cy);
    const kinds = new Map(props.map((p) => [p.kind, p.shadow]));
    expect(Object.fromEntries(kinds)).toEqual({ "dead-stalk": "short", shrub: "short", trunk: "long", log: "long" });
    // Trees don't cluster: one trunk per cell.
    const trees = lz.regions.find((r) => r.key === "trees")!;
    expect(props.filter((p) => p.kind === "trunk").length).toBe(maskCells(trees.mask, boardRect(lz.board)).length);
  });

  test("surfaces paint calm, then rough, then liquid; regions without a surface last", () => {
    const scene = prepareScene({
      board: { width: 8, height: 2 },
      terrain: { "0,0": { tile: "acid-pool" }, "1,0": { tile: "mud" }, "2,0": { tile: "scrub" }, "3,0": { tile: "chasm" }, "4,0": { tile: "boulders" } },
      edges: {},
    });
    expect(scene.regions.map((r) => r.key)).toEqual(["boulders", "scrub", "mud", "acid-pool", "chasm"]);
  });

  test("a raised region stands at one height, one of three steps in its tile's range", () => {
    const seen = new Set<number>();
    for (let seed = 0; seed < 200; seed++) seen.add(wallHeight({ range: [14, 22], seed }));
    expect([...seen].sort((a, b) => a - b)).toEqual([14, 18, 22]);
    expect(wallHeight({ range: [15, 15], seed: 5 })).toBe(15);
    // The height is the region's, so it can't differ between two cells of one run (4.9).
    expect(wallHeight({ range: [6, 12], seed: 42 })).toBe(wallHeight({ range: [6, 12], seed: 42 }));
  });

  describe("prop placement (4.11)", () => {
    const props = coverProps(lz, boardRect(lz.board));
    const hard = props.filter((d) => d.shadow === "long");
    const MIN = 0.66;
    const meet = (a: PropDraw, b: PropDraw) =>
      propFootprint(a, a.scale).some((p) => propFootprint(b, b.scale).some((q) => Math.hypot(p.x - q.x, p.y - q.y) < p.r + q.r - 1));
    const crossesBlocked = (d: PropDraw) =>
      propFootprint(d, d.scale).some((c) =>
        lz.regions
          .filter((r) => r.layers.impassable)
          .some((r) =>
            maskCells(r.mask, boardRect(lz.board)).some(([x, y]) => {
              const nx = Math.max(x * CELL, Math.min(c.x, (x + 1) * CELL));
              const ny = Math.max(y * CELL, Math.min(c.y, (y + 1) * CELL));
              return Math.hypot(c.x - nx, c.y - ny) < c.r - 1;
            }),
          ),
      );

    test("every hard prop stays (it is the cover mark), shrunk only as far as it must", () => {
      const planned = lz.regions
        .filter((r) => r.layers.cover?.grade === "hard")
        .reduce((n, r) => n + clusterPlan(r.mask, boardRect(lz.board), { salt: r.seed % 100000, clustered: r.layers.cover?.grade === "hard" && r.layers.cover.clustered }).length, 0);
      expect(hard.length).toBe(planned);
      expect(hard.every((d) => [1, 0.82, MIN].includes(d.scale))).toBe(true);
      expect(hard.some((d) => d.scale < 1)).toBe(true);
    });

    test("no hard prop crosses another or impassable ground, unless it is already at its smallest", () => {
      const stuck: string[] = [];
      for (let i = 0; i < hard.length; i++) {
        const a = hard[i]!;
        const collides = crossesBlocked(a) || hard.some((b, j) => j !== i && meet(a, b));
        if (collides && a.scale !== MIN) {
          // A pair that meets is fine only if the one that yielded is already at its smallest.
          const partner = hard.find((b, j) => j !== i && meet(a, b));
          if (!partner || partner.scale !== MIN) stuck.push(`${a.kind}@${a.cx.toFixed(0)},${a.cy.toFixed(0)}`);
        }
      }
      expect(stuck).toEqual([]);
    });

    test("a hard prop stays on its own tile's cells unless it is already at its smallest", () => {
      const own = (d: PropDraw) => lz.regions.find((r) => r.layers.cover?.grade === "hard" && maskHas(r.mask, Math.floor(d.cx / CELL), Math.floor(d.cy / CELL)))!;
      const spills = hard.filter((d) => {
        const region = own(d);
        return (
          d.scale !== MIN &&
          propFootprint(d, d.scale).some((c) => {
            for (let y = Math.floor((c.y - c.r) / CELL); y <= Math.floor((c.y + c.r) / CELL); y++) {
              for (let x = Math.floor((c.x - c.r) / CELL); x <= Math.floor((c.x + c.r) / CELL); x++) {
                const nx = Math.max(x * CELL, Math.min(c.x, (x + 1) * CELL));
                const ny = Math.max(y * CELL, Math.min(c.y, (y + 1) * CELL));
                if (!maskHas(region.mask, x, y) && Math.hypot(c.x - nx, c.y - ny) < c.r - 1) return true;
              }
            }
            return false;
          })
        );
      });
      expect(spills).toEqual([]);
    });

    test("no soft prop touches a hard prop or impassable ground", () => {
      const soft = props.filter((d) => d.shadow === "short");
      expect(soft.length).toBeGreaterThan(0);
      expect(soft.filter((d) => crossesBlocked(d) || hard.some((h) => meet(d, { ...h, scale: 1 })))).toEqual([]);
    });

    test("no prop sits on impassable ground at all", () => {
      const blocked = lz.regions.filter((r) => r.layers.impassable);
      expect(props.filter((d) => blocked.some((r) => maskHas(r.mask, Math.floor(d.cx / CELL), Math.floor(d.cy / CELL))))).toEqual([]);
    });
  });
});
