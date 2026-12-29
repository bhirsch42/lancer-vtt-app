/** The Inspect tool's readout fold (`inspectCell.ts`): a tile, a unit, an asset, zones, groups and fog. */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, projectEncounterFor, squareCell, type Cell, type Combatant, type EncounterState, type SitrepZone, type TerrainMap } from "@lancer-vtt/domain";
import { zoneClearance } from "@lancer-vtt/rules";
import { tokenChromeFor } from "../../lib/encounter/tokenChrome";
import { OPEN_GROUND, inspectCell } from "./inspectCell";

const BOARD = { width: 12, height: 8 };

function mech(id: string, name: string, pos: Cell): Combatant {
  return {
    id,
    kind: "mech",
    name,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 14, heat: 0 },
    statuses: [],
  };
}

/** A Scale tree as `spawnAsset` makes it: a Size 3 object carrying the catalogue's profile. */
function scaleTree(pos: Cell): Combatant {
  return {
    id: "tree",
    kind: "object",
    name: "Scale tree",
    pos,
    base: { maxHp: 30, armor: 1, evasion: 5, edef: 0, speed: 0, size: 3, allegiance: "npc", objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard", rooted: true } },
    current: { hp: 22, heat: 0 },
    statuses: [],
  };
}

function encounter(layers: { terrain?: TerrainMap; combatants?: Combatant[]; zones?: SitrepZone[] } = {}): EncounterState {
  const s = emptyEncounter("enc", "Inspect", "2d-square");
  const combatants = layers.combatants ?? [];
  return {
    ...s,
    gridWidth: BOARD.width,
    gridHeight: BOARD.height,
    terrain: layers.terrain ?? {},
    combatants: Object.fromEntries(combatants.map((c) => [c.id, c])),
    order: combatants.map((c) => c.id),
    ...(layers.zones ? { sitrep: { type: "clear" as const, zones: layers.zones, roundLimit: 6 } } : {}),
  };
}

const gmChrome = (state: EncounterState) => tokenChromeFor(state, {}, { viewerSlot: null, role: "gm" });

describe("inspectCell", () => {
  test("a tile: its name, one sentence per property, and the group outlined around it", () => {
    const state = encounter({ terrain: { "2,2": { tile: "thick-brush" }, "3,2": { tile: "thick-brush" }, "4,2": { tile: "mud" } } });
    const r = inspectCell({ state, cell: squareCell(2, 2), board: BOARD });
    expect(r.key).toBe("2,2");
    expect(r.name).toBe("Thick brush");
    expect(r.lines).toEqual([
      "Difficult terrain: costs 2 spaces of movement to enter.",
      "Soft cover: +1 Difficulty on ranged attacks against a target in it or behind it.",
    ]);
    expect(r.regions).toEqual(["DIFFICULT · SOFT COVER"]);
    expect(inspectCell({ state, cell: squareCell(4, 2), board: BOARD }).regions).toEqual(["DIFFICULT"]);
  });

  test("open ground says so, and sits in no group", () => {
    const r = inspectCell({ state: encounter({ terrain: { "2,2": { tile: "mud" } } }), cell: squareCell(8, 6), board: BOARD });
    expect(r.name).toBe(OPEN_GROUND);
    expect(r.lines).toEqual([]);
    expect(r.regions).toEqual([]);
    expect(r.units).toEqual([]);
  });

  test("a unit standing on the cell, with the HP the viewer's token shows", () => {
    const state = encounter({ combatants: [mech("m1", "Kodiak", squareCell(5, 5))] });
    const r = inspectCell({ state, cell: squareCell(5, 5), board: BOARD, chrome: gmChrome(state) });
    expect(r.units).toEqual([{ id: "m1", name: "Kodiak", hp: "HP 14/20", detail: null }]);
    // Without the viewer's vitals, no HP is claimed.
    expect(inspectCell({ state, cell: squareCell(5, 5), board: BOARD }).units[0]!.hp).toBeNull();
  });

  test("a map asset on any cell of its footprint: name, HP and what it does to the ground", () => {
    // Anchored at its centre, so it covers 1..3 on both axes.
    const state = encounter({ combatants: [scaleTree(squareCell(2, 2))] });
    const r = inspectCell({ state, cell: squareCell(3, 3), board: BOARD, chrome: gmChrome(state) });
    expect(r.units).toEqual([
      { id: "tree", name: "Scale tree", hp: "HP 22/30", detail: "Blocks ground movement (flyable), blocks sight, grants hard cover (+2 Difficulty on ranged attacks). Destroying it removes all of that." },
    ]);
    // The object is reported once, as a unit, not again as a carrier.
    expect(r.carriers).toEqual([]);
    expect(inspectCell({ state, cell: squareCell(4, 3), board: BOARD }).units).toEqual([]);
  });

  test("zone membership: the landing zone's clearance and whether this cell still needs clearing", () => {
    const zone: SitrepZone = { id: "lz", kind: "clear", rects: [{ x: 0, y: 0, w: 4, h: 2 }] };
    const state = encounter({ terrain: { "1,1": { tile: "trees" } }, zones: [zone] });
    const zones = [{ zone, clearance: zoneClearance(state, zone) }];
    expect(inspectCell({ state, cell: squareCell(1, 1), board: BOARD, zones }).zones).toEqual(["LANDING ZONE · 7/8 CLEAR (87%) · this cell still obstructed"]);
    expect(inspectCell({ state, cell: squareCell(0, 0), board: BOARD, zones }).zones).toEqual(["LANDING ZONE · 7/8 CLEAR (87%)"]);
    expect(inspectCell({ state, cell: squareCell(6, 6), board: BOARD, zones }).zones).toEqual([]);
  });

  test("fog: a player's readout never names a unit concealed from them", () => {
    const base = mech("npc1", "Ambusher", squareCell(7, 3));
    const ambusher: Combatant = { ...base, concealed: true, base: { ...base.base, allegiance: "npc" } };
    const full = encounter({ combatants: [ambusher] });
    const gm = inspectCell({ state: full, cell: squareCell(7, 3), board: BOARD, chrome: gmChrome(full) });
    expect(gm.units.map((u) => u.name)).toEqual(["Ambusher"]);
    // The player's client holds the server's projection; the readout reads that state.
    const seen = projectEncounterFor(full, "slot-a", "player") as EncounterState;
    const player = inspectCell({ state: seen, cell: squareCell(7, 3), board: BOARD, chrome: tokenChromeFor(seen, {}, { viewerSlot: "slot-a", role: "player" }) });
    expect(player.units).toEqual([]);
    expect(JSON.stringify(player)).not.toContain("Ambusher");
  });

  test("fog: a player sees a visible hostile's name but not HP their token hides", () => {
    const base = mech("npc2", "Brute", squareCell(2, 6));
    const hostile: Combatant = { ...base, base: { ...base.base, allegiance: "npc" } };
    const state = encounter({ combatants: [hostile] });
    const chrome = tokenChromeFor(state, {}, { viewerSlot: "slot-a", role: "player" });
    expect(chrome.npc2!.hp).toBeNull();
    expect(inspectCell({ state, cell: squareCell(2, 6), board: BOARD, chrome }).units).toEqual([{ id: "npc2", name: "Brute", hp: null, detail: null }]);
  });
});
