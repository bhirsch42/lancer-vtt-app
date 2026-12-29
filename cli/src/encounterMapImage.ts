/**
 * **The adapter from a live encounter to a picture** — `EncounterState` in, a
 * {@link MapImageSpec} out. `lvtt encounter render` is the surface; `./mapImage` does the
 * drawing.
 *
 * This lives apart from `./mapImage` on purpose. The renderer takes plain data and knows
 * nothing about encounters, which is what lets `terrain generate --dry-run --png` render a
 * board that has never touched a server. Everything that *is* encounter-shaped — reading
 * allegiance off a combatant, asking the rules layer which zone cells still read as
 * obstructed, refusing a hex board — collects here instead of leaking into the renderer.
 *
 * @module
 */
import {
  encounterGridMode,
  gridExtent,
  hasStatus,
  isAble,
  isCharacter,
  sideOf,
  type EncounterState,
} from "@lancer-vtt/domain";
import { sitrepClearance } from "@lancer-vtt/rules";
import { err, ok, type Result } from "@lancer-vtt/shared";
import type { MapImageSpec, MapImageUnit, MapImageZone, UnitSide } from "./mapImage";

/** Options a caller can vary per render. */
export type EncounterMapImageOptions = {
  cellSize?: number;
  title?: string;
  subtitle?: string;
  /** Omit sitrep zone overlays (default: draw them when the encounter has a sitrep). */
  hideZones?: boolean;
  /** Omit placed units — the terrain-only view (default: draw them). */
  hideUnits?: boolean;
};

/** A short, legible token label: initials-ish, derived from the display name. */
function unitLabel(name: string, id: string, firstWordChars = 1): string {
  const source = name.trim().length > 0 ? name.trim() : id;
  const words = source.split(/[\s_-]+/).filter((w) => w.length > 0);
  // Multi-word names collapse to initials ("Terraforming Rig A" → "TRA"), which is what fits
  // in a Size-1 token; a single word just gets truncated by the renderer.
  if (words.length <= 1) return source.slice(0, 8);
  return (words[0]!.slice(0, firstWordChars) + words.slice(1).map((w) => w[0]!).join("")).slice(0, 4);
}

/**
 * Labels for every drawn unit, keyed by combatant id, with **distinct names kept distinct**.
 * Bare initials collide easily ("Cargo Container" and "Centimane Cutout" both read "CC"), and
 * a picture where a crate and a hostile share a label is a picture that lies. A collision
 * between different names widens the first word's prefix ("CaC" / "CeC") until the group
 * separates; units that share a *name* (three "Cargo Container"s) keep sharing a label.
 */
function unitLabels(units: readonly { id: string; name: string }[]): Map<string, string> {
  const namesByLabel = new Map<string, Set<string>>();
  for (const u of units) {
    const label = unitLabel(u.name, u.id);
    const names = namesByLabel.get(label) ?? new Set<string>();
    names.add(u.name.trim().length > 0 ? u.name.trim() : u.id);
    namesByLabel.set(label, names);
  }
  const out = new Map<string, string>();
  for (const u of units) {
    const base = unitLabel(u.name, u.id);
    const rivals = [...namesByLabel.get(base)!];
    let label = base;
    if (rivals.length > 1) {
      for (let k = 2; k <= 4; k++) {
        const widened = rivals.map((n) => unitLabel(n, n, k));
        if (new Set(widened).size === rivals.length) {
          label = unitLabel(u.name, u.id, k);
          break;
        }
      }
    }
    out.set(u.id, label);
  }
  return out;
}

/**
 * Map a combatant onto the three colours the renderer draws. Mirrors the board's `tokenLook`
 * (`frontend/src/routes/home/combatCells.ts`): **colour is side for characters, neutral for
 * everything else**. `spawnObject` stamps `allegiance: "npc"` on every crate and wall
 * section as a default nobody chose, so reading scenery's side would paint it hostile.
 */
function sideFor(state: EncounterState, id: string): UnitSide {
  const c = state.combatants[id]!;
  if (!isCharacter(c)) return "neutral";
  return sideOf(c) === "pc" ? "pc" : "npc";
}

/**
 * Build the render spec for `state`.
 *
 * Rejects a non-`2d-square` encounter rather than drawing one: hex cells have no faithful
 * square-lattice rendering, sitrep zone rects are a square concept to begin with
 * (`clearance.ts` says so and reports `total: 0` on hex), and an image that quietly
 * misplaces every token is worse than no image at all. An expected rejection, so it comes
 * back as a `Result` rather than a throw.
 */
export function encounterMapImageSpec(
  state: EncounterState,
  options: EncounterMapImageOptions = {},
): Result<MapImageSpec, string> {
  const mode = encounterGridMode(state);
  if (mode !== "2d-square") {
    return err(`render: only 2d-square encounters can be rendered (this one is "${mode}")`);
  }
  const { width, height } = gridExtent(state);

  const units: MapImageUnit[] = [];
  if (options.hideUnits !== true) {
    // Sorted by id so the same state always renders byte-identically — two units overlapping
    // (a rider on its mount, say) must not swap draw order between runs.
    const placed = Object.keys(state.combatants)
      .sort()
      .map((id) => state.combatants[id]!)
      .filter((c) => c.pos != null && "x" in c.pos && "y" in c.pos);
    const labels = unitLabels(placed);
    for (const c of placed) {
      const pos = c.pos as { x: number; y: number };
      const id = c.id;
      units.push({
        x: pos.x,
        y: pos.y,
        size: c.base.size,
        label: labels.get(id)!,
        side: sideFor(state, id),
        // "Destroyed" covers the wreck an object leaves and a downed mech alike; `isAble` also
        // catches the other out-of-action statuses, and both should read as struck through.
        destroyed: hasStatus(c.statuses, "Destroyed") || !isAble(c),
      });
    }
  }

  const zones: MapImageZone[] = [];
  const sitrep = state.sitrep;
  if (options.hideZones !== true && sitrep) {
    // Clearance is only defined for the `clear` sitrep; every other type scores by occupancy,
    // so its zones get an outline and no progress pips (rather than pips that would mean
    // nothing). Computed once for the whole sitrep and indexed by zone id.
    const clearance = sitrep.type === "clear" ? sitrepClearance(state, sitrep) : undefined;
    const byZone = new Map(clearance?.zones.map((z) => [z.zoneId, z.obstructedCells]) ?? []);
    for (const zone of sitrep.zones) {
      zones.push({ id: zone.id, rects: zone.rects, obstructedCells: byZone.get(zone.id) });
    }
  }

  return ok({
    width,
    height,
    terrain: state.terrain,
    edges: state.edges,
    units,
    zones,
    cellSize: options.cellSize,
    title: options.title,
    subtitle: options.subtitle,
  });
}
