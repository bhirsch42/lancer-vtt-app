/**
 * Seeded standard sitreps — each of the six sitrep types emits a well-formed
 * `SitrepConfig`: the right RAW round limit, the right zone kinds/count, and (Recon)
 * exactly one hidden True CZ. Pure, no server, no dice.
 */
import { describe, expect, test } from "bun:test";
import { rectContainsCell, type SitrepConfig, type SitrepZoneKind } from "@lancer-vtt/domain";
import { seedSitrep, SITREP_ROUND_LIMITS } from "./seed";

const MAP_W = 24;
const MAP_H = 18;

function kinds(config: SitrepConfig): SitrepZoneKind[] {
  return config.zones.map((z) => z.kind);
}

/** Every zone's rects fall entirely inside the map extent. */
function allZonesInBounds(config: SitrepConfig, mapWidth: number, mapHeight: number): boolean {
  return config.zones.every((z) =>
    z.rects.every((r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= mapWidth && r.y + r.h <= mapHeight && r.w >= 1 && r.h >= 1),
  );
}

describe("seedSitrep", () => {
  test("clear: one centered clear-kind landing zone, no round cap in practice, rig unlinked", () => {
    const c = seedSitrep({ type: "clear", mapWidth: MAP_W, mapHeight: MAP_H });
    expect(c.type).toBe("clear");
    expect(kinds(c)).toEqual(["clear"]);
    expect(c.zones.map((z) => z.id)).toEqual(["lz"]);
    expect(allZonesInBounds(c, MAP_W, MAP_H)).toBe(true);
    // ~1/3 the map each way, centered.
    expect(c.zones[0]!.rects).toEqual([{ x: 8, y: 6, w: 8, h: 6 }]);
    // No round cap. The value is nominal and `clearStatus` never reads it — this pins that
    // it is set high enough that a generic reader can't mistake it for a short fuse.
    expect(c.roundLimit).toBe(SITREP_ROUND_LIMITS.clear);
    expect(c.roundLimit).toBeGreaterThanOrEqual(99);
    // The rig is an already-spawned NPC linked via `sitrep link-objective`, never seeded.
    expect(c.objectiveId).toBeUndefined();
  });

  test("clear: clamps to a tiny map rather than spilling off it", () => {
    const c = seedSitrep({ type: "clear", mapWidth: 2, mapHeight: 1 });
    expect(allZonesInBounds(c, 2, 1)).toBe(true);
    expect(c.zones[0]!.rects[0]!.w).toBeGreaterThanOrEqual(1);
    expect(c.zones[0]!.rects[0]!.h).toBeGreaterThanOrEqual(1);
  });

  test("control: 4 control zones, round limit 6, no objective/extraction unset", () => {
    const c = seedSitrep({ type: "control", mapWidth: MAP_W, mapHeight: MAP_H });
    expect(c.type).toBe("control");
    expect(c.roundLimit).toBe(6);
    expect(SITREP_ROUND_LIMITS.control).toBe(6);
    expect(c.zones).toHaveLength(4);
    expect(kinds(c)).toEqual(["control", "control", "control", "control"]);
    expect(c.zones.every((z) => z.hidden === undefined)).toBe(true);
    expect(c.objectiveId).toBeUndefined();
    expect(allZonesInBounds(c, MAP_W, MAP_H)).toBe(true);
    // Ids are stable/deterministic.
    expect(c.zones.map((z) => z.id)).toEqual(["cz-nw", "cz-ne", "cz-sw", "cz-se"]);
  });

  test("recon: 4 control zones, round limit 6, exactly ONE hidden True CZ (default NW)", () => {
    const r = seedSitrep({ type: "recon", mapWidth: MAP_W, mapHeight: MAP_H });
    expect(r.roundLimit).toBe(6);
    expect(r.zones).toHaveLength(4);
    expect(kinds(r)).toEqual(["control", "control", "control", "control"]);
    const hidden = r.zones.filter((z) => z.hidden === true);
    expect(hidden).toHaveLength(1);
    expect(hidden[0]!.id).toBe("cz-nw");
    expect(allZonesInBounds(r, MAP_W, MAP_H)).toBe(true);
  });

  test("recon: trueCzIndex selects a different quadrant as the True CZ", () => {
    const r = seedSitrep({ type: "recon", mapWidth: MAP_W, mapHeight: MAP_H, trueCzIndex: 2 });
    const hidden = r.zones.filter((z) => z.hidden === true);
    expect(hidden).toHaveLength(1);
    expect(hidden[0]!.id).toBe("cz-sw");
  });

  test("holdout: one centered control zone (~10x5, clamped to the map), round limit 6", () => {
    const h = seedSitrep({ type: "holdout", mapWidth: MAP_W, mapHeight: MAP_H });
    expect(h.roundLimit).toBe(6);
    expect(h.zones).toHaveLength(1);
    expect(kinds(h)).toEqual(["control"]);
    const rect = h.zones[0]!.rects[0]!;
    expect(rect.w).toBeLessThanOrEqual(10);
    expect(rect.h).toBeLessThanOrEqual(5);
    expect(allZonesInBounds(h, MAP_W, MAP_H)).toBe(true);
    // Roughly centered.
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    expect(Math.abs(cx - MAP_W / 2)).toBeLessThan(2);
    expect(Math.abs(cy - MAP_H / 2)).toBeLessThan(2);
  });

  test("holdout on a smaller-than-10x5 map clamps without spilling off the board", () => {
    const h = seedSitrep({ type: "holdout", mapWidth: 6, mapHeight: 4 });
    expect(allZonesInBounds(h, 6, 4)).toBe(true);
  });

  test("gauntlet: one EDZ-fortified control zone spanning the top band, round limit 8", () => {
    const g = seedSitrep({ type: "gauntlet", mapWidth: MAP_W, mapHeight: MAP_H });
    expect(g.roundLimit).toBe(8);
    expect(g.zones).toHaveLength(1);
    expect(kinds(g)).toEqual(["control"]);
    const rect = g.zones[0]!.rects[0]!;
    expect(rect.x).toBe(0);
    expect(rect.y).toBe(0);
    expect(rect.w).toBe(MAP_W);
    expect(allZonesInBounds(g, MAP_W, MAP_H)).toBe(true);
  });

  test("escort: an objective zone + an extraction zone, round limit 8", () => {
    const e = seedSitrep({ type: "escort", mapWidth: MAP_W, mapHeight: MAP_H });
    expect(e.roundLimit).toBe(8);
    expect(e.zones).toHaveLength(2);
    expect(kinds(e).sort()).toEqual(["extraction", "objective"]);
    expect(e.objectiveId).toBeUndefined();
    expect(allZonesInBounds(e, MAP_W, MAP_H)).toBe(true);
  });

  test("extraction: an objective zone + an extraction zone, round limit 10", () => {
    const e = seedSitrep({ type: "extraction", mapWidth: MAP_W, mapHeight: MAP_H });
    expect(e.roundLimit).toBe(10);
    expect(e.zones).toHaveLength(2);
    expect(kinds(e).sort()).toEqual(["extraction", "objective"]);
    expect(allZonesInBounds(e, MAP_W, MAP_H)).toBe(true);
  });

  test("escort/extraction: the objective zone and extraction zone don't overlap", () => {
    const e = seedSitrep({ type: "extraction", mapWidth: MAP_W, mapHeight: MAP_H });
    const obj = e.zones.find((z) => z.kind === "objective")!;
    const ez = e.zones.find((z) => z.kind === "extraction")!;
    const objRect = obj.rects[0]!;
    const ezRect = ez.rects[0]!;
    // No corner of one rect's footprint falls inside the other.
    const corners = [
      [objRect.x, objRect.y],
      [objRect.x + objRect.w - 1, objRect.y + objRect.h - 1],
    ];
    for (const [x, y] of corners) {
      expect(rectContainsCell(ezRect, x!, y!)).toBe(false);
    }
  });

  test("every seeded config's zone ids are unique", () => {
    for (const type of ["control", "escort", "extraction", "gauntlet", "holdout", "recon"] as const) {
      const c = seedSitrep({ type, mapWidth: MAP_W, mapHeight: MAP_H });
      const ids = c.zones.map((z) => z.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});
