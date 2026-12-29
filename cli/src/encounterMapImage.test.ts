/**
 * Tests for the live-encounter → render-spec adapter (`./encounterMapImage`).
 *
 * The drawing itself is `mapImage.test.ts`'s problem. What is tested here is the
 * *translation*: that a hex board is refused rather than drawn on a lattice it does not
 * live on, that a unit's anchor and Size survive the trip, and — the one with teeth — that
 * a `clear` sitrep's zones come back carrying the rules layer's real obstruction read while
 * every other sitrep type's come back carrying none.
 */
import { describe, expect, test } from "bun:test";
import { customTerrainCell, applyEncounter, emptyEncounter, type Cell, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { encounterMapImageSpec } from "./encounterMapImage";

const ACTOR = "gm";
const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

/** A 20×12 square board with a couple of painted cells. */
function board(): EncounterState {
  let s = emptyEncounter("enc", "Test Board", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: ACTOR, width: 20, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: sq(3, 3), terrain: customTerrainCell({ cover: "hard" }) })).state;
  s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: ACTOR, cell: sq(4, 3), terrain: customTerrainCell({ moveCost: 2 }) })).state;
  return s;
}

/** Add a placed combatant of `size` at `(x, y)`. */
function withUnit(state: EncounterState, args: { id: string; size: number; x: number; y: number }): EncounterState {
  const added = unwrap(applyEncounter(state, {
    type: "add_combatant",
    actorId: ACTOR,
    combatant: {
      id: args.id,
      kind: "mech",
      name: "Rig Alpha",
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 5, size: args.size, allegiance: "pc" },
      current: { hp: 20, heat: 0 },
      statuses: [],
      pos: null,
    },
  })).state;
  return unwrap(applyEncounter(added, { type: "place_token", actorId: ACTOR, combatantId: args.id, to: sq(args.x, args.y) })).state;
}

const clearSitrep = (rects: { x: number; y: number; w: number; h: number }[]) => ({
  type: "clear" as const,
  zones: [{ id: "lz", kind: "clear" as const, rects }],
  roundLimit: 99,
});

describe("encounterMapImageSpec — the board", () => {
  test("a square encounter yields its extent and terrain", () => {
    const spec = encounterMapImageSpec(board());
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    expect(spec.value.width).toBe(20);
    expect(spec.value.height).toBe(12);
    expect(spec.value.terrain["3,3"]).toEqual(customTerrainCell({ cover: "hard" }));
  });

  test("a hex encounter is REFUSED, not drawn on a square lattice", () => {
    // The failure this prevents is a quiet one: hex cells have no faithful square-lattice
    // rendering, so the image would come back looking perfectly plausible with every token
    // in the wrong place. An expected rejection, so it is a Result and names the grid mode.
    const hex = emptyEncounter("hex", "Hex", "2d-hex");
    const spec = encounterMapImageSpec(hex);
    expect(spec.ok).toBe(false);
    if (spec.ok) return;
    expect(spec.error).toContain("2d-square");
    expect(spec.error).toContain("2d-hex");
  });
});

describe("encounterMapImageSpec — units", () => {
  test("a placed unit carries its anchor and Size through unchanged", () => {
    const spec = encounterMapImageSpec(withUnit(board(), { id: "rig-a", size: 4, x: 5, y: 6 }));
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    expect(spec.value.units).toEqual([{ x: 5, y: 6, size: 4, label: "RA", side: "pc", destroyed: false }]);
  });

  test("an UNPLACED combatant is omitted — it is not standing anywhere to draw", () => {
    const s = unwrap(applyEncounter(board(), {
      type: "add_combatant",
      actorId: ACTOR,
      combatant: {
        id: "reserve",
        kind: "mech",
        name: "Reserve",
        base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
        current: { hp: 10, heat: 0 },
        statuses: [],
        pos: null,
      },
    })).state;
    const spec = encounterMapImageSpec(s);
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    expect(spec.value.units).toEqual([]);
  });

  test("--no-units drops them entirely (the terrain-only view)", () => {
    const spec = encounterMapImageSpec(withUnit(board(), { id: "rig-a", size: 4, x: 5, y: 6 }), { hideUnits: true });
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    expect(spec.value.units).toEqual([]);
  });

  test("units come back in a stable order, so the same state renders identically", () => {
    let s = withUnit(board(), { id: "zulu", size: 1, x: 1, y: 1 });
    s = withUnit(s, { id: "alpha", size: 1, x: 2, y: 2 });
    const spec = encounterMapImageSpec(s);
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    // Sorted by id, NOT by insertion order — otherwise two overlapping tokens could swap
    // draw order between runs and the "same state ⇒ same pixels" property the renderer's
    // tests rely on would quietly stop holding.
    expect(spec.value.units?.map((u) => u.x)).toEqual([2, 1]);
  });
});

describe("encounterMapImageSpec — sitrep zones", () => {
  test("a clear sitrep's zone carries the rules layer's real obstruction read", () => {
    // (3,3) is hard cover and (4,3) is difficult; both obstruct. (5,3) is bare ground inside
    // the same zone and must NOT appear — that asymmetry is the whole value of the overlay.
    const s = { ...board(), sitrep: clearSitrep([{ x: 3, y: 3, w: 4, h: 2 }]) };
    const spec = encounterMapImageSpec(s);
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    const zone = spec.value.zones?.[0];
    expect(zone?.id).toBe("lz");
    expect(zone?.obstructedCells).toEqual([{ x: 3, y: 3 }, { x: 4, y: 3 }]);
  });

  test("a non-clear sitrep's zones carry NO clearance at all", () => {
    // Control scores by occupancy, so there is no such thing as an obstructed cell for it.
    // Emitting an empty list instead of `undefined` would render every cell as *cleared* —
    // an objective drawn as finished on the strength of a question that was never asked.
    const s: EncounterState = {
      ...board(),
      sitrep: { type: "control", zones: [{ id: "cz", kind: "control", rects: [{ x: 3, y: 3, w: 4, h: 2 }] }], roundLimit: 6 },
    };
    const spec = encounterMapImageSpec(s);
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    expect(spec.value.zones?.[0]?.obstructedCells).toBeUndefined();
  });

  test("--no-zones drops the overlay, and no sitrep means no zones", () => {
    const s = { ...board(), sitrep: clearSitrep([{ x: 3, y: 3, w: 4, h: 2 }]) };
    expect(unwrapSpec(encounterMapImageSpec(s, { hideZones: true })).zones).toEqual([]);
    expect(unwrapSpec(encounterMapImageSpec(board())).zones).toEqual([]);
  });
});

/** Narrow a successful spec, failing loudly if it rejected. */
function unwrapSpec(r: ReturnType<typeof encounterMapImageSpec>) {
  if (!r.ok) throw new Error(`unexpected rejection: ${r.error}`);
  return r.value;
}

describe("encounterMapImageSpec — scenery and labels", () => {
  /** Add a placed combatant of `kind` named `name` at `(x, y)`, allegiance `npc` (spawnObject's default). */
  function withNamed(state: EncounterState, args: { id: string; name: string; kind: "object" | "npc"; x: number; y: number }): EncounterState {
    const added = unwrap(applyEncounter(state, {
      type: "add_combatant",
      actorId: ACTOR,
      combatant: {
        id: args.id,
        kind: args.kind,
        name: args.name,
        base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, allegiance: "npc" },
        current: { hp: 10 },
        statuses: [],
        pos: null,
      },
    })).state;
    return unwrap(applyEncounter(added, { type: "place_token", actorId: ACTOR, combatantId: args.id, to: sq(args.x, args.y) })).state;
  }

  test("an object reads NEUTRAL despite spawnObject's npc allegiance; a hostile NPC stays npc", () => {
    // `add --object` scenery carries allegiance "npc" as a default nobody chose; the board's
    // `tokenLook` paints it neutral slate, and the render must say the same thing.
    let s = withNamed(board(), { id: "crate", name: "Cargo Container", kind: "object", x: 1, y: 1 });
    s = withNamed(s, { id: "foe", name: "Centimane Cutout", kind: "npc", x: 8, y: 8 });
    const spec = unwrap(encounterMapImageSpec(s));
    const byLabel = Object.fromEntries(spec.units!.map((u) => [u.label, u.side]));
    expect(spec.units!.find((u) => u.x === 1)!.side).toBe("neutral");
    expect(spec.units!.find((u) => u.x === 8)!.side).toBe("npc");
    // Different names whose initials collide ("CC") come back with distinct labels.
    expect(Object.keys(byLabel)).toHaveLength(2);
    expect(spec.units!.map((u) => u.label).sort()).toEqual(["CaC", "CeC"]);
  });

  test("units sharing a NAME keep sharing a label; no collision leaves initials alone", () => {
    let s = withNamed(board(), { id: "c1", name: "Cargo Container", kind: "object", x: 1, y: 1 });
    s = withNamed(s, { id: "c2", name: "Cargo Container", kind: "object", x: 2, y: 1 });
    s = withNamed(s, { id: "r", name: "Terraforming Rig A", kind: "npc", x: 5, y: 5 });
    const spec = unwrap(encounterMapImageSpec(s));
    expect(spec.units!.map((u) => u.label)).toEqual(["CC", "CC", "TRA"]);
  });
});
