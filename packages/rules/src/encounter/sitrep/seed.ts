/**
 * **Seeded standard sitreps** (Core pp. 267–273) — a pure helper that, given a sitrep
 * `type` + map dimensions, emits a RAW-placed default {@link SitrepConfig}: enough zone
 * geometry + round limit to script a fight from the CLI (`lvtt encounter sitrep set
 * <type>`) without a GM hand-authoring zones first. **Placement is not pixel-perfect** —
 * RAW's printed zone sizes/positions vary by scenario and table; this picks reasonable,
 * deterministic defaults over the given map extent (`sitrep set` also accepts
 * `--round-limit`/explicit map dims to override).
 *
 * Round limits are RAW-fixed per type (Core pp. 267–273): Control 6, Holdout 6,
 * Gauntlet 8, Recon 6, Escort 8, Extraction 10 — see {@link SITREP_ROUND_LIMITS}.
 *
 * Zone layout per type:
 *   - **Clear** (homebrew) — one `clear`-kind landing zone (`lz`) centered on the map
 *     at ~1/3 the map extent each way. No round limit is meaningful here; see
 *     {@link SITREP_ROUND_LIMITS}. No rig is linked — `objectiveId` stays unset until
 *     `lvtt encounter sitrep link-objective <combatantId>` points it at the
 *     already-spawned terraformer.
 *   - **Control / Recon** — four ~1/6-map-extent Control Zones, one centered in each
 *     quadrant (`cz-nw`/`cz-ne`/`cz-sw`/`cz-se`). Recon additionally flags ONE of the
 *     four as the secret **True CZ** (`SitrepZone.hidden`) — deterministically the
 *     `trueCzIndex`-th quadrant in NW/NE/SW/SE order, **default NW (index 0)**. A
 *     seedable index rather than a random pick keeps `seedSitrep` pure (no RNG
 *     threading) while still letting a caller vary it; a real table should re-author
 *     the True CZ's *position* via a follow-up `set_sitrep` if NW is too predictable.
 *   - **Holdout** — one centered Control Zone, RAW's printed ~10×5 footprint (clamped
 *     to the map extent on a smaller board).
 *   - **Gauntlet** — one EDZ-fortified Control Zone: a band across the top of the map
 *     (the enemy deployment zone's natural footprint), covering the full width and
 *     ~1/4 the height.
 *   - **Escort / Extraction** — an `objective`-kind zone near one edge (where the
 *     Escort/Extraction objective starts) and an `extraction`-kind zone near the
 *     opposite edge (the EZ the objective must reach). **No objective *entity* is
 *     spawned here** — this emits zone config only, and `objectiveId` stays unset.
 */
import type { RoomRect, SitrepConfig, SitrepZone } from "@lancer-vtt/domain";

/**
 * RAW round limit per sitrep type (Core pp. 267–273).
 *
 * **`clear`'s entry is nominal and NEVER READ**: the homebrew `clear` sitrep has no
 * round cap — enemy waves are endless until the
 * zone is flat, and `clearStatus` is the whole clock. The field is required by
 * {@link SitrepConfig}, so a value has to exist; it is set deliberately high so that
 * anything which *does* read `roundLimit` generically (a future UI countdown, an
 * autoresolve safety bound) reads "effectively no limit" rather than a short fuse.
 */
export const SITREP_ROUND_LIMITS: Record<SitrepConfig["type"], number> = {
  clear: 99,
  control: 6,
  holdout: 6,
  gauntlet: 8,
  recon: 6,
  escort: 8,
  extraction: 10,
};

export type SeedSitrepArgs = {
  type: SitrepConfig["type"];
  /** The 2d-square map's extent in cells (see `gridExtent`/`EncounterState.gridWidth`/`gridHeight`). */
  mapWidth: number;
  mapHeight: number;
  /**
   * Recon only: which of the four quadrant CZs (0 = NW, 1 = NE, 2 = SW, 3 = SE) is
   * the secretly-designated True CZ. Default 0 (NW) — a fixed, deterministic choice
   * (see the module doc comment). Ignored for every other type.
   */
  trueCzIndex?: 0 | 1 | 2 | 3;
};

type CenteredRectArgs = {
  cx: number;
  cy: number;
  w: number;
  h: number;
  mapWidth: number;
  mapHeight: number;
};

/**
 * A `w`×`h` rect centered on `(cx, cy)`, clamped to fit inside `[0, mapWidth) ×
 * [0, mapHeight)` (never spills off a small map, never smaller than 1×1).
 */
function centeredRect(args: CenteredRectArgs): RoomRect {
  const { cx, cy, w, h, mapWidth, mapHeight } = args;
  const cw = Math.max(1, Math.min(Math.round(w), Math.max(1, mapWidth)));
  const ch = Math.max(1, Math.min(Math.round(h), Math.max(1, mapHeight)));
  const x = Math.max(0, Math.min(mapWidth - cw, Math.round(cx - cw / 2)));
  const y = Math.max(0, Math.min(mapHeight - ch, Math.round(cy - ch / 2)));
  return { x, y, w: cw, h: ch };
}

const QUADRANT_IDS = ["cz-nw", "cz-ne", "cz-sw", "cz-se"] as const;

/** The four quadrant Control Zones shared by Control and Recon. */
function quadrantZones(mapWidth: number, mapHeight: number): SitrepZone[] {
  const zw = Math.max(1, Math.floor(mapWidth / 6));
  const zh = Math.max(1, Math.floor(mapHeight / 6));
  const centers: readonly [number, number][] = [
    [mapWidth / 4, mapHeight / 4], // NW
    [(3 * mapWidth) / 4, mapHeight / 4], // NE
    [mapWidth / 4, (3 * mapHeight) / 4], // SW
    [(3 * mapWidth) / 4, (3 * mapHeight) / 4], // SE
  ];
  return centers.map(([cx, cy], i) => ({
    id: QUADRANT_IDS[i]!,
    kind: "control",
    rects: [centeredRect({ cx, cy, w: zw, h: zh, mapWidth, mapHeight })],
  }));
}

/** Emit a RAW-placed default {@link SitrepConfig} for `type` over a `mapWidth`×`mapHeight` map. */
export function seedSitrep(args: SeedSitrepArgs): SitrepConfig {
  const { type, mapWidth, mapHeight } = args;
  const roundLimit = SITREP_ROUND_LIMITS[type];
  switch (type) {
    case "clear": {
      // One centered landing zone — a third of the map each way, the size a size-4 rig
      // needs several passes to flatten. Deliberately NOT the whole map: the fight is
      // "clear THIS ground while hostiles pour in", not "bulldoze everything".
      const rect = centeredRect({
        cx: mapWidth / 2,
        cy: mapHeight / 2,
        w: Math.max(1, Math.floor(mapWidth / 3)),
        h: Math.max(1, Math.floor(mapHeight / 3)),
        mapWidth,
        mapHeight,
      });
      return { type, zones: [{ id: "lz", kind: "clear", rects: [rect] }], roundLimit };
    }

    case "control":
      return { type, zones: quadrantZones(mapWidth, mapHeight), roundLimit };

    case "recon": {
      const zones = quadrantZones(mapWidth, mapHeight);
      const trueIdx = args.trueCzIndex ?? 0;
      const trueZone = zones[trueIdx];
      if (trueZone) trueZone.hidden = true;
      return { type, zones, roundLimit };
    }

    case "holdout": {
      const rect = centeredRect({ cx: mapWidth / 2, cy: mapHeight / 2, w: 10, h: 5, mapWidth, mapHeight });
      return { type, zones: [{ id: "cz-holdout", kind: "control", rects: [rect] }], roundLimit };
    }

    case "gauntlet": {
      const edzHeight = Math.max(1, Math.min(mapHeight, Math.floor(mapHeight / 4)));
      const rect: RoomRect = { x: 0, y: 0, w: mapWidth, h: edzHeight };
      return { type, zones: [{ id: "cz-edz", kind: "control", rects: [rect] }], roundLimit };
    }

    case "escort":
    case "extraction": {
      const zoneW = Math.max(1, Math.floor(mapWidth / 8));
      const zoneH = Math.max(1, Math.floor(mapHeight / 6));
      const objRect = centeredRect({ cx: mapWidth / 8, cy: mapHeight / 2, w: zoneW, h: zoneH, mapWidth, mapHeight });
      const ezRect = centeredRect({ cx: (7 * mapWidth) / 8, cy: mapHeight / 2, w: zoneW, h: zoneH, mapWidth, mapHeight });
      return {
        type,
        zones: [
          { id: "objective-start", kind: "objective", rects: [objRect] },
          { id: "extraction-zone", kind: "extraction", rects: [ezRect] },
        ],
        roundLimit,
      };
    }
  }
}
