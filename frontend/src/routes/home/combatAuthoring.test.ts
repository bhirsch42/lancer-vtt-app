/**
 * Unit coverage for the square terrain authoring model. Both authoring gestures are proven
 * without a canvas:
 * the **freehand tile stroke** (sample → deduped cells, direction-at-press, one-batch with
 * no-ops/off-board dropped) and the **rubber-band wall run** (vertex snap, dominant-axis edge
 * enumeration, toggle-at-press, one-batch with no-ops dropped + off-board handling). The
 * on-canvas pointer event itself is not harness-automatable; every decision beneath it
 * is unit-tested here, including reducer round-trips proving one undo reverts a whole gesture.
 */
import { describe, expect, test } from "bun:test";
import type { EdgeMap, EncounterCommand, Room, RoomId, SquareCell, TerrainCell, TerrainMap } from "@lancer-vtt/domain";
import { customTerrainCell, applyEncounter, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { edgeKey, squareKey, squareSpace } from "@lancer-vtt/space";
import { CELL } from "./combatCells";
import {
  boxCells,
  strokeCells,
  strokeDirection,
  strokeTarget,
  tileBoxCommand,
  tileStrokeCommand,
  vertexAt,
  wallRunCommand,
  wallRunDirection,
  wallRunEdges,
  wallRunEndpoint,
  nextRoomName,
  nextNameDraft,
  resolveNameCommit,
  roomBoxCommand,
  roomEraseCommand,
  roomForStartCell,
  roomRectFromCells,
  roomWallEdges,
  BRUSHES,
  HAZARD_TYPES,
  brushLabel,
} from "./combatAuthoring";

const ACTOR = "gm-slot";

/** A custom cell carrying `properties` — what the Advanced mechanic brushes write. */
const C = customTerrainCell;
/** The cell every clear writes. */
const OPEN: TerrainCell = { tile: "open-ground" };

// ── Freehand tile strokes ─────────────────────────────────────────────────────────
// The on-canvas pointer event isn't harness-automatable; the decisions beneath it
// (which cells a sample list covers, the dedupe, the paint-vs-clear-at-press direction,
// the resulting one-batch command with no-ops dropped) are all unit-tested here.

/** A world-space point at the centre of cell (cx, cy) — the natural pointer sample for it. */
const at = (cx: number, cy: number) => ({ x: (cx + 0.5) * CELL, y: (cy + 0.5) * CELL });

describe("brush vocabulary (dangerous-terrain Phase 1)", () => {
  test("BRUSHES includes dangerous, and brushLabel names it", () => {
    expect(BRUSHES).toContain("dangerous");
    expect(brushLabel("dangerous")).toBe("Dangerous");
  });

  test("HAZARD_TYPES is exactly the four damage types the BOOK names, kinetic first", () => {
    // Core p.62: dangerous terrain deals "5 damage – kinetic, energy, explosive, or burn, depending
    // on the hazard". Read off the book, in the book's order — the list used to be derived by
    // SUBTRACTION from the `DamageType` union ("every type except `variable`"), which quietly added a
    // fifth option, `heat`, that Core p.67 rules out in as many words: "[rules text omitted]
    //  as damage." `decisions/0170` carries the ruling.
    expect(HAZARD_TYPES).toEqual(["kinetic", "energy", "explosive", "burn"]);
    expect(HAZARD_TYPES).not.toContain("heat");
    expect(HAZARD_TYPES).not.toContain("variable");
    expect(HAZARD_TYPES[0]).toBe("kinetic");
  });

  test("BRUSHES includes pit, and brushLabel names it (flight-relevant-terrain Phase 2.1)", () => {
    expect(BRUSHES).toContain("pit");
    expect(brushLabel("pit")).toBe("Pit");
  });
});

describe("strokeCells (sample → deduped cells)", () => {
  test("floors each sample to its cell, press first, in order", () => {
    const cells = strokeCells([at(0, 0), at(1, 0), at(2, 0)]);
    expect(cells).toEqual([squareCell(0, 0), squareCell(1, 0), squareCell(2, 0)]);
  });

  test("multiple samples within one cell collapse to a single cell", () => {
    // Two points inside cell (3,4) plus a move into (4,4): the cell isn't double-listed.
    const cells = strokeCells([
      { x: 3.1 * CELL, y: 4.2 * CELL },
      { x: 3.8 * CELL, y: 4.6 * CELL },
      at(4, 4),
    ]);
    expect(cells).toEqual([squareCell(3, 4), squareCell(4, 4)]);
  });

  test("re-crossing an earlier cell is skipped (never revisited)", () => {
    // Out to (2,0) and back across (1,0),(0,0): each cell appears exactly once.
    const cells = strokeCells([at(0, 0), at(1, 0), at(2, 0), at(1, 0), at(0, 0)]);
    expect(cells).toEqual([squareCell(0, 0), squareCell(1, 0), squareCell(2, 0)]);
  });

  test("a single sample (a click) is a one-cell stroke", () => {
    expect(strokeCells([at(5, 5)])).toEqual([squareCell(5, 5)]);
  });

  test("no samples → no cells", () => {
    expect(strokeCells([])).toEqual([]);
  });
});

describe("strokeTarget (direction decided at press)", () => {
  test("solid on open ground paints solid", () => {
    expect(strokeTarget("solid", undefined)).toEqual(C({ blocksMovement: true, blocksSight: true }));
  });

  test("solid on an already-solid press cell clears the whole stroke", () => {
    expect(strokeTarget("solid", C({ blocksMovement: true, blocksSight: true }))).toEqual(OPEN);
  });

  test("solid on a differently-painted press cell paints (replace, not clear)", () => {
    expect(strokeTarget("solid", C({ cover: "hard" }))).toEqual(C({ blocksMovement: true, blocksSight: true }));
  });

  test("cover toggles on the press cell (default hard)", () => {
    expect(strokeTarget("cover", undefined)).toEqual(C({ cover: "hard" }));
    expect(strokeTarget("cover", C({ cover: "hard" }))).toEqual(OPEN);
  });

  test("cover honors the soft/hard grade (Phase 3.2)", () => {
    // Soft cover is now authorable — paint soft, toggle-clear soft, repaint hard→soft (flags differ).
    expect(strokeTarget("cover", undefined, { coverGrade: "soft" })).toEqual(C({ cover: "soft" }));
    expect(strokeTarget("cover", C({ cover: "soft" }), { coverGrade: "soft" })).toEqual(OPEN);
    expect(strokeTarget("cover", C({ cover: "hard" }), { coverGrade: "soft" })).toEqual(C({ cover: "soft" }));
    // And hard explicitly.
    expect(strokeTarget("cover", C({ cover: "soft" }), { coverGrade: "hard" })).toEqual(C({ cover: "hard" }));
  });

  test("difficult paints double move cost and toggles clear (Phase 3.2)", () => {
    expect(strokeTarget("difficult", undefined)).toEqual(C({ moveCost: 2 }));
    expect(strokeTarget("difficult", C({ moveCost: 2 }))).toEqual(OPEN);
    // Pressing difficult on a differently-painted cell repaints (replace, not clear).
    expect(strokeTarget("difficult", C({ cover: "hard" }))).toEqual(C({ moveCost: 2 }));
  });

  test("erase always clears, whatever the press cell holds", () => {
    expect(strokeTarget("erase", undefined)).toEqual(OPEN);
    expect(strokeTarget("erase", C({ blocksMovement: true }))).toEqual(OPEN);
  });

  test("dangerous paints kinetic by default and toggles clear (dangerous-terrain Phase 1)", () => {
    expect(strokeTarget("dangerous", undefined)).toEqual(C({ dangerous: true, hazard: "kinetic" }));
    expect(strokeTarget("dangerous", C({ dangerous: true }))).toEqual(OPEN); // kinetic default reads the same as absent hazard
    // Pressing dangerous on a differently-painted cell repaints (replace, not clear).
    expect(strokeTarget("dangerous", C({ moveCost: 2 }))).toEqual(C({ dangerous: true, hazard: "kinetic" }));
  });

  test("dangerous honors the hazard-type option and is orthogonal to movement/cover", () => {
    expect(strokeTarget("dangerous", undefined, { hazard: "burn" })).toEqual(C({ dangerous: true, hazard: "burn" }));
    expect(strokeTarget("dangerous", C({ dangerous: true, hazard: "burn" }), { hazard: "burn" })).toEqual(OPEN); // toggle-clear
    // Repainting with a DIFFERENT hazard type is a repaint (flags differ), not a clear.
    expect(strokeTarget("dangerous", C({ dangerous: true, hazard: "burn" }), { hazard: "energy" })).toEqual(C({ dangerous: true, hazard: "energy" }));
    // Dangerous never touches moveCost/blocksMovement — a difficult cell painted dangerous
    // REPLACES (the paint tool is single-brush replace, matching solid/cover/difficult).
    expect(strokeTarget("dangerous", C({ moveCost: 3, blocksMovement: true }))).toEqual(C({ dangerous: true, hazard: "kinetic" }));
  });

  test("pit blocks movement only (no blocksSight) and toggles clear (flight-relevant-terrain Phase 2.1, D2)", () => {
    expect(strokeTarget("pit", undefined)).toEqual(C({ blocksMovement: true }));
    expect(strokeTarget("pit", C({ blocksMovement: true }))).toEqual(OPEN); // toggle-clear on an exact re-press
    // Pit is distinct from solid — pressing pit on an already-SOLID cell repaints (replace), it
    // never reads as the pit's own target (solid also carries blocksSight, pit doesn't).
    expect(strokeTarget("pit", C({ blocksMovement: true, blocksSight: true }))).toEqual(C({ blocksMovement: true }));
    // And the reverse: solid on an already-pit cell repaints to solid, not a clear.
    expect(strokeTarget("solid", C({ blocksMovement: true }))).toEqual(C({ blocksMovement: true, blocksSight: true }));
  });
});

describe("the tile brush writes tile references (terrain-tile-types Phase 4)", () => {
  const TB: TerrainCell = { tile: "thick-brush" };

  test("a tile on open ground paints the tile reference, not its flags", () => {
    expect(strokeTarget("tile", undefined, { tile: "thick-brush" })).toEqual(TB);
  });

  test("painting the same tile again toggles it off", () => {
    expect(strokeTarget("tile", TB, { tile: "thick-brush" })).toEqual(OPEN);
    expect(strokeDirection(strokeTarget("tile", TB, { tile: "thick-brush" }))).toBe("remove");
  });

  test("tiles compare by id, not by mechanics: trees over boulders repaints", () => {
    // Both carry exactly `cover: "hard"`; they are still different tiles, so this is a replace.
    expect(strokeTarget("tile", { tile: "boulders" }, { tile: "trees" })).toEqual({ tile: "trees" });
  });

  test("a catalogue tile never equals a custom cell with the same properties", () => {
    // The tile over a custom cell carrying its exact mechanics replaces it with the tile…
    expect(strokeTarget("tile", C({ moveCost: 2, cover: "soft" }), { tile: "thick-brush" })).toEqual(TB);
    // …and the mechanic brush over a tile with its exact mechanics replaces it with a custom cell.
    expect(strokeTarget("cover", { tile: "boulders" }, { coverGrade: "hard" })).toEqual(C({ cover: "hard" }));
  });

  test("open ground clears whatever the press cell holds, and reads as a remove", () => {
    expect(strokeTarget("tile", TB, { tile: "open-ground" })).toEqual(OPEN);
    expect(strokeTarget("tile", undefined, { tile: "open-ground" })).toEqual(OPEN);
    expect(strokeDirection(strokeTarget("tile", C({ cover: "soft" }), { tile: "open-ground" }))).toBe("remove");
  });

  test("a tile box writes { tile } cells, skips cells already holding it, and one undo reverts it", () => {
    const s0 = { ...emptyEncounter("e", "Arena", "2d-square"), terrain: { [squareKey(squareCell(1, 0))]: TB } as TerrainMap };
    const cmd = tileBoxCommand({ actorId: ACTOR, brush: "tile", tile: "thick-brush", start: squareCell(0, 0), end: squareCell(1, 1), terrain: s0.terrain, cols: 10, rows: 10 });
    // (1,0) already holds thick brush, so the box writes three children, each the bare reference.
    expect(cmd?.commands.map((c) => (c.type === "set_terrain" ? [c.cell, c.terrain] : null))).toEqual([
      [squareCell(0, 0), TB],
      [squareCell(0, 1), TB],
      [squareCell(1, 1), TB],
    ]);
    const fwd = unwrap(applyEncounter(s0, cmd!));
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) expect(fwd.state.terrain[squareKey(squareCell(x, y))]).toEqual(TB);
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });

  test("a tile box pressed on the same tile clears the box (the toggle-off), and undo restores it", () => {
    const terrain: TerrainMap = { [squareKey(squareCell(0, 0))]: TB, [squareKey(squareCell(1, 0))]: { tile: "scrub" } };
    const s0 = { ...emptyEncounter("e", "Arena", "2d-square"), terrain };
    const cmd = tileBoxCommand({ actorId: ACTOR, brush: "tile", tile: "thick-brush", start: squareCell(0, 0), end: squareCell(1, 0), terrain, cols: 10, rows: 10 });
    const fwd = unwrap(applyEncounter(s0, cmd!));
    expect(fwd.state.terrain).toEqual({});
    expect(unwrap(applyEncounter(fwd.state, fwd.inverse)).state).toEqual(s0);
  });

  test("a freehand tile stroke writes the reference too", () => {
    const cmd = tileStrokeCommand({ actorId: ACTOR, brush: "tile", tile: "lava-field", samples: [at(2, 2), at(3, 2)], terrain: {}, cols: 10, rows: 10 });
    expect(cmd?.commands.map((c) => (c.type === "set_terrain" ? c.terrain : null))).toEqual([{ tile: "lava-field" }, { tile: "lava-field" }]);
  });

  test("the Alt-erase box clears tiled cells", () => {
    const terrain: TerrainMap = { [squareKey(squareCell(0, 0))]: TB };
    const cmd = tileBoxCommand({ actorId: ACTOR, brush: "tile", tile: "scrub", erase: true, start: squareCell(0, 0), end: squareCell(1, 0), terrain, cols: 10, rows: 10 });
    expect(cmd?.commands).toEqual([{ type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: OPEN }]);
  });

  test("the Advanced mechanic brushes still write custom cells", () => {
    const cmd = tileBoxCommand({ actorId: ACTOR, brush: "difficult", tile: "scrub", start: squareCell(0, 0), end: squareCell(0, 0), terrain: {}, cols: 10, rows: 10 });
    expect(cmd?.commands.map((c) => (c.type === "set_terrain" ? c.terrain : null))).toEqual([C({ moveCost: 2 })]);
  });
});

describe("strokeDirection (preview add-vs-remove read)", () => {
  test("a paint target reads as an add", () => {
    expect(strokeDirection(C({ blocksMovement: true, blocksSight: true }))).toBe("add");
    expect(strokeDirection(C({ cover: "hard" }))).toBe("add");
  });

  test("a clear target (open ground) reads as a remove", () => {
    expect(strokeDirection(OPEN)).toBe("remove");
  });

  test("matches the direction the press-cell toggle resolves to", () => {
    // Press on open ground with solid → add; press on an already-solid cell with solid → remove.
    expect(strokeDirection(strokeTarget("solid", undefined))).toBe("add");
    expect(strokeDirection(strokeTarget("solid", C({ blocksMovement: true, blocksSight: true })))).toBe("remove");
    // The eraser always reads as a remove, whatever the press cell holds.
    expect(strokeDirection(strokeTarget("erase", C({ cover: "hard" })))).toBe("remove");
  });
});

describe("tileStrokeCommand (one atomic batch)", () => {
  const empty: TerrainMap = {};

  test("an N-cell stroke paints every cell as one batch of N children", () => {
    const cmd = tileStrokeCommand({
      actorId: ACTOR,
      brush: "solid",
      samples: [at(0, 0), at(1, 0), at(2, 0)],
      terrain: empty,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.type).toBe("batch");
    expect(cmd?.commands).toEqual([
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: customTerrainCell({ blocksMovement: true, blocksSight: true }) },
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(1, 0), terrain: customTerrainCell({ blocksMovement: true, blocksSight: true }) },
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(2, 0), terrain: customTerrainCell({ blocksMovement: true, blocksSight: true }) },
    ]);
  });

  test("re-crossing a cell does not produce a second (double-toggling) child", () => {
    const cmd = tileStrokeCommand({
      actorId: ACTOR,
      brush: "solid",
      samples: [at(0, 0), at(1, 0), at(0, 0)], // back over the press cell
      terrain: empty,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.commands).toHaveLength(2);
  });

  test("direction is fixed by the press cell — pressing on solid clears the run", () => {
    // Press cell (0,0) is solid; the stroke crosses (0,0) and (1,0) (also solid). The whole
    // stroke clears: both already-solid cells become `{}`.
    const terrain: TerrainMap = {
      [squareKey(squareCell(0, 0))]: customTerrainCell({ blocksMovement: true, blocksSight: true }),
      [squareKey(squareCell(1, 0))]: customTerrainCell({ blocksMovement: true, blocksSight: true }),
    };
    const cmd = tileStrokeCommand({
      actorId: ACTOR,
      brush: "solid",
      samples: [at(0, 0), at(1, 0)],
      terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.commands).toEqual([
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: { tile: "open-ground" } },
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(1, 0), terrain: { tile: "open-ground" } },
    ]);
  });

  test("no-op children (cells already in the target state) are dropped", () => {
    // (1,0) is already solid; a solid paint stroke skips it but still paints the open (0,0)/(2,0).
    const terrain: TerrainMap = { [squareKey(squareCell(1, 0))]: customTerrainCell({ blocksMovement: true, blocksSight: true }) };
    const cmd = tileStrokeCommand({
      actorId: ACTOR,
      brush: "solid",
      samples: [at(0, 0), at(1, 0), at(2, 0)],
      terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.commands).toEqual([
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: customTerrainCell({ blocksMovement: true, blocksSight: true }) },
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(2, 0), terrain: customTerrainCell({ blocksMovement: true, blocksSight: true }) },
    ]);
  });

  test("off-board cells are dropped (no terrain past the grid bounds)", () => {
    // A 2×2 board; the stroke runs off its right edge into (2,0)/(3,0), which are dropped.
    const cmd = tileStrokeCommand({
      actorId: ACTOR,
      brush: "solid",
      samples: [at(0, 0), at(1, 0), at(2, 0), at(3, 0)],
      terrain: empty,
      cols: 2,
      rows: 2,
    });
    expect(cmd?.commands.map((c) => (c.type === "set_terrain" ? c.cell : null))).toEqual([
      squareCell(0, 0),
      squareCell(1, 0),
    ]);
  });

  test("a single-cell click commits a one-child batch", () => {
    const cmd = tileStrokeCommand({
      actorId: ACTOR,
      brush: "cover",
      samples: [at(4, 4)],
      terrain: empty,
      cols: 10,
      rows: 10,
    });
    expect(cmd).toEqual({
      type: "batch",
      commands: [{ type: "set_terrain", actorId: ACTOR, cell: squareCell(4, 4), terrain: customTerrainCell({ cover: "hard" }) }],
    });
  });

  test("a wholly-redundant stroke (every cell already in target) issues nothing", () => {
    // Erase over open ground: the target is already `{}` for every cell, so all children drop.
    const cmd = tileStrokeCommand({
      actorId: ACTOR,
      brush: "erase",
      samples: [at(0, 0), at(1, 0)],
      terrain: empty,
      cols: 10,
      rows: 10,
    });
    expect(cmd).toBeNull();
  });

  test("an empty sample list issues nothing", () => {
    expect(
      tileStrokeCommand({ actorId: ACTOR, brush: "solid", samples: [], terrain: empty, cols: 10, rows: 10 }),
    ).toBeNull();
  });

  test("the batch's inverse round-trips through the real reducer (one undo reverts the whole stroke)", () => {
    // Build a real square encounter, paint a 3-cell stroke through the reducer, then apply the
    // batch's inverse and assert the state is byte-for-byte the pre-stroke state — i.e. one undo.
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const cmd = tileStrokeCommand({
      actorId: ACTOR,
      brush: "solid",
      samples: [at(0, 0), at(1, 0), at(2, 0)],
      terrain: s0.terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd).not.toBeNull();
    const fwd = unwrap(applyEncounter(s0, cmd!));
    // All three cells are painted solid after the stroke.
    for (const c of [squareCell(0, 0), squareCell(1, 0), squareCell(2, 0)]) {
      expect(fwd.state.terrain[squareKey(c)]).toEqual(customTerrainCell({ blocksMovement: true, blocksSight: true }));
    }
    // One undo (the batch inverse) reverts the entire stroke at once.
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });

  test("a dangerous stroke paints the chosen hazard type as one atomic batch, and round-trips (dangerous-terrain Phase 1)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const cmd = tileStrokeCommand({
      actorId: ACTOR,
      brush: "dangerous",
      samples: [at(0, 0), at(1, 0)],
      hazard: "explosive",
      terrain: s0.terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd).toEqual({
      type: "batch",
      commands: [
        { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: customTerrainCell({ dangerous: true, hazard: "explosive" }) },
        { type: "set_terrain", actorId: ACTOR, cell: squareCell(1, 0), terrain: customTerrainCell({ dangerous: true, hazard: "explosive" }) },
      ],
    });
    const fwd = unwrap(applyEncounter(s0, cmd!));
    expect(fwd.state.terrain[squareKey(squareCell(0, 0))]).toEqual(customTerrainCell({ dangerous: true, hazard: "explosive" }));
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });
});

// ── Rubber-band box fill ──────────────────────────────────────────────────────────
// The box is the tile brushes' primary gesture (the freehand stroke above is now a Shift
// modifier). The on-canvas drag isn't harness-automatable; the decisions beneath it — the
// clamped row-major cell list two corners bound, the press-cell direction (and the Alt-erase
// override), and the resulting one-batch command — are all unit-tested here.

describe("boxCells (two corners → clamped row-major cells)", () => {
  test("a single cell (click, no drag) is a one-cell box", () => {
    expect(boxCells(squareCell(2, 3), squareCell(2, 3), { cols: 10, rows: 10 })).toEqual([squareCell(2, 3)]);
  });

  test("fills the whole rectangle, row-major (top-to-bottom, left-to-right)", () => {
    expect(boxCells(squareCell(1, 1), squareCell(2, 2), { cols: 10, rows: 10 })).toEqual([
      squareCell(1, 1),
      squareCell(2, 1),
      squareCell(1, 2),
      squareCell(2, 2),
    ]);
  });

  test("normalizes corner order (drag up-left vs down-right) to the same cell set", () => {
    const a = boxCells(squareCell(1, 1), squareCell(2, 2), { cols: 10, rows: 10 });
    const b = boxCells(squareCell(2, 2), squareCell(1, 1), { cols: 10, rows: 10 });
    expect(b).toEqual(a);
  });

  test("clamps to the board; a partly-off-board drag yields only the on-board cells", () => {
    expect(boxCells(squareCell(-1, -1), squareCell(0, 0), { cols: 5, rows: 5 })).toEqual([squareCell(0, 0)]);
  });

  test("a wholly off-board box yields no cells", () => {
    expect(boxCells(squareCell(20, 20), squareCell(25, 25), { cols: 5, rows: 5 })).toEqual([]);
  });
});

describe("tileBoxCommand (one atomic batch over a box)", () => {
  const empty: TerrainMap = {};

  test("fills every box cell as one batch, row-major", () => {
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "solid",
      start: squareCell(0, 0),
      end: squareCell(1, 1),
      terrain: empty,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.type).toBe("batch");
    expect(cmd?.commands.map((c) => (c.type === "set_terrain" ? c.cell : null))).toEqual([
      squareCell(0, 0),
      squareCell(1, 0),
      squareCell(0, 1),
      squareCell(1, 1),
    ]);
    for (const c of cmd!.commands) {
      expect(c.type === "set_terrain" && c.terrain).toEqual(customTerrainCell({ blocksMovement: true, blocksSight: true }));
    }
  });

  test("direction is fixed by the press (start) cell — pressing on solid clears the whole box", () => {
    // The press cell (0,0) is already solid, so a solid box over it CLEARS every covered cell.
    const terrain: TerrainMap = {
      [squareKey(squareCell(0, 0))]: customTerrainCell({ blocksMovement: true, blocksSight: true }),
      [squareKey(squareCell(1, 0))]: customTerrainCell({ blocksMovement: true, blocksSight: true }),
    };
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "solid",
      start: squareCell(0, 0),
      end: squareCell(1, 0),
      terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.commands).toEqual([
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: { tile: "open-ground" } },
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(1, 0), terrain: { tile: "open-ground" } },
    ]);
  });

  test("the Alt-held erase modifier clears the box regardless of the press cell's state", () => {
    // Press cell is OPEN ground (no solid), so without `erase` a solid box would PAINT. With
    // `erase` it instead clears: the one already-solid cell becomes `{}`, the open cells drop.
    const terrain: TerrainMap = { [squareKey(squareCell(1, 0))]: customTerrainCell({ blocksMovement: true, blocksSight: true }) };
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "solid",
      start: squareCell(0, 0),
      end: squareCell(2, 0),
      erase: true,
      terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.commands).toEqual([
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(1, 0), terrain: { tile: "open-ground" } },
    ]);
  });

  test("no-op cells (already in the target state) are dropped", () => {
    const terrain: TerrainMap = { [squareKey(squareCell(1, 0))]: customTerrainCell({ blocksMovement: true, blocksSight: true }) };
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "solid",
      start: squareCell(0, 0),
      end: squareCell(2, 0),
      terrain,
      cols: 10,
      rows: 10,
    });
    // (1,0) is already solid → dropped; (0,0) and (2,0) paint.
    expect(cmd?.commands.map((c) => (c.type === "set_terrain" ? c.cell : null))).toEqual([squareCell(0, 0), squareCell(2, 0)]);
  });

  test("off-board cells are dropped (the box is clamped to the grid)", () => {
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "solid",
      start: squareCell(0, 0),
      end: squareCell(3, 0),
      terrain: empty,
      cols: 2,
      rows: 2,
    });
    expect(cmd?.commands.map((c) => (c.type === "set_terrain" ? c.cell : null))).toEqual([squareCell(0, 0), squareCell(1, 0)]);
  });

  test("a single-cell box (click) commits a one-child batch", () => {
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "cover",
      start: squareCell(4, 4),
      end: squareCell(4, 4),
      terrain: empty,
      cols: 10,
      rows: 10,
    });
    expect(cmd).toEqual({
      type: "batch",
      commands: [{ type: "set_terrain", actorId: ACTOR, cell: squareCell(4, 4), terrain: customTerrainCell({ cover: "hard" }) }],
    });
  });

  test("the difficult brush fills a box with double move cost (Phase 3.2)", () => {
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "difficult",
      start: squareCell(0, 0),
      end: squareCell(1, 0),
      terrain: empty,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.commands).toEqual([
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: customTerrainCell({ moveCost: 2 }) },
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(1, 0), terrain: customTerrainCell({ moveCost: 2 }) },
    ]);
  });

  test("a difficult box over already-difficult terrain toggle-clears it (Phase 3.2)", () => {
    const terrain: TerrainMap = {
      [squareKey(squareCell(0, 0))]: customTerrainCell({ moveCost: 2 }),
      [squareKey(squareCell(1, 0))]: customTerrainCell({ moveCost: 2 }),
    };
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "difficult",
      start: squareCell(0, 0),
      end: squareCell(1, 0),
      terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.commands).toEqual([
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: { tile: "open-ground" } },
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(1, 0), terrain: { tile: "open-ground" } },
    ]);
  });

  test("a difficult box drops already-difficult cells as no-ops (Phase 3.2)", () => {
    // (0,0)/(1,0) are already difficult; pressing on the OPEN (2,0) paints difficult, so the box
    // [(0,0),(1,0),(2,0)] drops the two no-ops and writes only (2,0).
    const terrain: TerrainMap = {
      [squareKey(squareCell(0, 0))]: customTerrainCell({ moveCost: 2 }),
      [squareKey(squareCell(1, 0))]: customTerrainCell({ moveCost: 2 }),
    };
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "difficult",
      start: squareCell(2, 0),
      end: squareCell(0, 0),
      terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.commands).toEqual([
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(2, 0), terrain: customTerrainCell({ moveCost: 2 }) },
    ]);
  });

  test("the cover brush honors the soft grade across a box (Phase 3.2)", () => {
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "cover",
      coverGrade: "soft",
      start: squareCell(0, 0),
      end: squareCell(1, 0),
      terrain: empty,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.commands).toEqual([
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: customTerrainCell({ cover: "soft" }) },
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(1, 0), terrain: customTerrainCell({ cover: "soft" }) },
    ]);
  });

  test("a wholly-redundant box (every cell already in target) issues nothing", () => {
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "erase",
      start: squareCell(0, 0),
      end: squareCell(1, 1),
      terrain: empty,
      cols: 10,
      rows: 10,
    });
    expect(cmd).toBeNull();
  });

  test("a wholly off-board box issues nothing", () => {
    expect(
      tileBoxCommand({
        actorId: ACTOR,
        brush: "solid",
        start: squareCell(50, 50),
        end: squareCell(55, 55),
        terrain: empty,
        cols: 10,
        rows: 10,
      }),
    ).toBeNull();
  });

  test("the batch's inverse round-trips through the real reducer (one undo reverts the whole box)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "solid",
      start: squareCell(0, 0),
      end: squareCell(2, 2),
      terrain: s0.terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd).not.toBeNull();
    const fwd = unwrap(applyEncounter(s0, cmd!));
    // All nine cells of the 3×3 box are solid after the fill.
    for (let y = 0; y <= 2; y++) {
      for (let x = 0; x <= 2; x++) {
        expect(fwd.state.terrain[squareKey(squareCell(x, y))]).toEqual(customTerrainCell({ blocksMovement: true, blocksSight: true }));
      }
    }
    // One undo (the batch inverse) reverts the entire box at once.
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });

  test("a dangerous box fills the hazard type, orthogonal to a difficult cell it overlaps (dangerous-terrain Phase 1)", () => {
    // (0,0) starts difficult (moveCost 2); the dangerous box REPLACES it (single-brush replace,
    // matching solid/cover/difficult) — proving the paint tool round-trips the new brush exactly
    // like the others, not that composition is possible through one gesture (see `strokeTarget`).
    const terrain: TerrainMap = { [squareKey(squareCell(0, 0))]: customTerrainCell({ moveCost: 2 }) };
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "dangerous",
      start: squareCell(0, 0),
      end: squareCell(1, 0),
      hazard: "heat",
      terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd?.commands).toEqual([
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: customTerrainCell({ dangerous: true, hazard: "heat" }) },
      { type: "set_terrain", actorId: ACTOR, cell: squareCell(1, 0), terrain: customTerrainCell({ dangerous: true, hazard: "heat" }) },
    ]);
  });

  test("a pit box fills blocksMovement-only across the box, and round-trips (flight-relevant-terrain Phase 2.1)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const cmd = tileBoxCommand({
      actorId: ACTOR,
      brush: "pit",
      start: squareCell(0, 0),
      end: squareCell(1, 0),
      terrain: s0.terrain,
      cols: 10,
      rows: 10,
    });
    expect(cmd).toEqual({
      type: "batch",
      commands: [
        { type: "set_terrain", actorId: ACTOR, cell: squareCell(0, 0), terrain: customTerrainCell({ blocksMovement: true }) },
        { type: "set_terrain", actorId: ACTOR, cell: squareCell(1, 0), terrain: customTerrainCell({ blocksMovement: true }) },
      ],
    });
    const fwd = unwrap(applyEncounter(s0, cmd!));
    expect(fwd.state.terrain[squareKey(squareCell(0, 0))]).toEqual(customTerrainCell({ blocksMovement: true }));
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });
});

// ── Rubber-band wall runs ─────────────────────────────────────────────────────────
// The on-canvas vertex gesture isn't harness-automatable; the decisions beneath it (the
// vertex snap, the dominant-axis edge enumeration, the toggle-at-press direction, the
// one-batch command with no-ops + fully-off-board edges dropped) are all unit-tested here.

// The default (full-height) wall also carries `blocksFlight`.
const BARRIER = { blocksMovement: true, blocksSight: true, blocksFlight: true };
// A low wall also carries its cover grade — soft by default, a SEPARATE state from the cover
// brush's `coverGrade`, which stays hard.
const LOW_BARRIER = { blocksMovement: true, cover: "soft" as const };
const LOW_BARRIER_HARD = { blocksMovement: true, cover: "hard" as const };

describe("vertexAt (world → nearest grid vertex)", () => {
  test("snaps each axis to the nearest integer cell corner", () => {
    expect(vertexAt({ x: 1.9 * CELL, y: 3.1 * CELL })).toEqual({ x: 2, y: 3 });
    expect(vertexAt({ x: 0.4 * CELL, y: 4.6 * CELL })).toEqual({ x: 0, y: 5 });
  });
});

describe("wallRunEndpoint (dominant-axis projection)", () => {
  test("horizontal when |dx| >= |dy| (the run reaches b.x, holds a.y)", () => {
    expect(wallRunEndpoint({ x: 0, y: 0 }, { x: 5, y: 2 })).toEqual({ x: 5, y: 0 });
  });
  test("vertical when |dy| > |dx| (the run reaches b.y, holds a.x)", () => {
    expect(wallRunEndpoint({ x: 0, y: 0 }, { x: 2, y: 5 })).toEqual({ x: 0, y: 5 });
  });
  test("a tie resolves to horizontal", () => {
    expect(wallRunEndpoint({ x: 0, y: 0 }, { x: 3, y: 3 })).toEqual({ x: 3, y: 0 });
  });
});

describe("wallRunEdges (vertex pair → ordered unit edges)", () => {
  test("a rightward horizontal run straddles above/below the grid line, edge[0] adjacent to the press", () => {
    expect(wallRunEdges({ x: 2, y: 3 }, { x: 5, y: 3 })).toEqual([
      { a: squareCell(2, 2), b: squareCell(2, 3) },
      { a: squareCell(3, 2), b: squareCell(3, 3) },
      { a: squareCell(4, 2), b: squareCell(4, 3) },
    ]);
  });

  test("a leftward horizontal run still starts at the edge adjacent to the press vertex", () => {
    expect(wallRunEdges({ x: 5, y: 3 }, { x: 2, y: 3 })).toEqual([
      { a: squareCell(4, 2), b: squareCell(4, 3) },
      { a: squareCell(3, 2), b: squareCell(3, 3) },
      { a: squareCell(2, 2), b: squareCell(2, 3) },
    ]);
  });

  test("a downward vertical run straddles left/right of the grid line", () => {
    expect(wallRunEdges({ x: 3, y: 2 }, { x: 3, y: 5 })).toEqual([
      { a: squareCell(2, 2), b: squareCell(3, 2) },
      { a: squareCell(2, 3), b: squareCell(3, 3) },
      { a: squareCell(2, 4), b: squareCell(3, 4) },
    ]);
  });

  test("an upward vertical run starts at the edge adjacent to the press vertex", () => {
    expect(wallRunEdges({ x: 3, y: 5 }, { x: 3, y: 2 })).toEqual([
      { a: squareCell(2, 4), b: squareCell(3, 4) },
      { a: squareCell(2, 3), b: squareCell(3, 3) },
      { a: squareCell(2, 2), b: squareCell(3, 2) },
    ]);
  });

  test("a diagonal drag resolves to its longer (here horizontal) axis", () => {
    const edges = wallRunEdges({ x: 0, y: 0 }, { x: 4, y: 1 });
    expect(edges).toHaveLength(4);
    // Horizontal run on row 0: every edge is a vertical-pair (same x, y differs by 1).
    for (const e of edges) expect(e.a.x).toBe(e.b.x);
  });

  test("a zero-length run (no drag) yields no edges", () => {
    expect(wallRunEdges({ x: 2, y: 2 }, { x: 2, y: 2 })).toEqual([]);
  });
});

describe("wallRunDirection (preview set-vs-clear read)", () => {
  test("a run whose first edge is open reads as an add (set)", () => {
    expect(wallRunDirection({ x: 0, y: 2 }, { x: 3, y: 2 }, { edges: {} })).toBe("add");
  });

  test("a run whose first edge is already walled reads as a remove (clear)", () => {
    const edges: EdgeMap = {
      [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: BARRIER,
    };
    expect(wallRunDirection({ x: 0, y: 2 }, { x: 3, y: 2 }, { edges })).toBe("remove");
  });

  test("the first edge is the one adjacent to the press vertex (direction-dependent)", () => {
    // Wall only the edge LEFT of vertex (3,2); a leftward run presses on it (remove), a rightward
    // run presses on the open edge to the right (add). Mirrors which edge wallRunCommand toggles on.
    const edges: EdgeMap = {
      [edgeKey(squareSpace, squareCell(2, 1), squareCell(2, 2))]: BARRIER,
    };
    expect(wallRunDirection({ x: 3, y: 2 }, { x: 0, y: 2 }, { edges })).toBe("remove");
    expect(wallRunDirection({ x: 3, y: 2 }, { x: 6, y: 2 }, { edges })).toBe("add");
  });

  test("a zero-length run (no drag yet) has no direction", () => {
    expect(wallRunDirection({ x: 2, y: 2 }, { x: 2, y: 2 }, { edges: {} })).toBeNull();
  });

  describe("wall height (flight-relevant-terrain Phase 2.1, D4)", () => {
    test("a low-armed run over open ground reads add, same as full", () => {
      expect(wallRunDirection({ x: 0, y: 2 }, { x: 3, y: 2 }, { edges: {}, height: "low" })).toBe("add");
    });

    test("a low-armed run over an EXISTING LOW wall reads remove (same-height toggle-clear)", () => {
      const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: LOW_BARRIER };
      expect(wallRunDirection({ x: 0, y: 2 }, { x: 3, y: 2 }, { edges, height: "low" })).toBe("remove");
    });

    test("a low-armed run over an existing FULL wall reads add (cross-height replace, not clear)", () => {
      const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: BARRIER };
      expect(wallRunDirection({ x: 0, y: 2 }, { x: 3, y: 2 }, { edges, height: "low" })).toBe("add");
    });

    test("a full-armed run over an existing LOW wall reads add (cross-height replace, the mirror case)", () => {
      const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: LOW_BARRIER };
      expect(wallRunDirection({ x: 0, y: 2 }, { x: 3, y: 2 }, { edges, height: "full" })).toBe("add");
    });
  });

  describe("wall cover grade (flight-relevant-terrain Phase 3.2, D3 — authoring half)", () => {
    test("a low-armed run over open ground reads add regardless of grade", () => {
      expect(wallRunDirection({ x: 0, y: 2 }, { x: 3, y: 2 }, { edges: {}, height: "low", coverGrade: "soft" })).toBe("add");
    });

    test("pressing low+soft over an existing low+soft wall reads remove (same-grade toggle-clear)", () => {
      const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: LOW_BARRIER };
      expect(wallRunDirection({ x: 0, y: 2 }, { x: 3, y: 2 }, { edges, height: "low", coverGrade: "soft" })).toBe("remove");
    });

    test("pressing low+soft over an existing low+HARD wall reads add — a grade change is a REPLACE, not a no-op", () => {
      const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: LOW_BARRIER_HARD };
      expect(wallRunDirection({ x: 0, y: 2 }, { x: 3, y: 2 }, { edges, height: "low", coverGrade: "soft" })).toBe("add");
    });

    test("pressing low+hard over an existing low+soft wall reads add (the mirror grade-change case)", () => {
      const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: LOW_BARRIER };
      expect(wallRunDirection({ x: 0, y: 2 }, { x: 3, y: 2 }, { edges, height: "low", coverGrade: "hard" })).toBe("add");
    });
  });
});

describe("wallRunCommand (one atomic batch)", () => {
  test("an N-edge run sets a full barrier on every edge as one batch", () => {
    const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 3, y: 2 }, edges: {}, cols: 10, rows: 10 });
    expect(cmd?.type).toBe("batch");
    expect(cmd?.commands).toEqual([
      { type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: BARRIER },
      { type: "set_edge", actorId: ACTOR, a: squareCell(1, 1), b: squareCell(1, 2), edge: BARRIER },
      { type: "set_edge", actorId: ACTOR, a: squareCell(2, 1), b: squareCell(2, 2), edge: BARRIER },
    ]);
  });

  test("toggle-at-press: pressing where the first edge is already walled clears the whole run (no-ops dropped)", () => {
    // The first two edges are walled; the press edge (the first) is walled, so the run CLEARS.
    // The third edge is already open, so its clear is a no-op and is dropped.
    const edges: EdgeMap = {
      [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: BARRIER,
      [edgeKey(squareSpace, squareCell(1, 1), squareCell(1, 2))]: BARRIER,
    };
    const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 3, y: 2 }, edges, cols: 10, rows: 10 });
    expect(cmd?.commands).toEqual([
      { type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: {} },
      { type: "set_edge", actorId: ACTOR, a: squareCell(1, 1), b: squareCell(1, 2), edge: {} },
    ]);
  });

  test("setting a run drops a mid-run edge that already carries the barrier (no-op)", () => {
    // Press edge open ⇒ the run SETS; the middle edge is already a barrier, so it is dropped.
    const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(1, 1), squareCell(1, 2))]: BARRIER };
    const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 3, y: 2 }, edges, cols: 10, rows: 10 });
    expect(cmd?.commands).toEqual([
      { type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: BARRIER },
      { type: "set_edge", actorId: ACTOR, a: squareCell(2, 1), b: squareCell(2, 2), edge: BARRIER },
    ]);
  });

  test("an outer-border run (one cell off-board) is committed — the off-board side is legitimate", () => {
    // A run along the top grid line (y=0): each edge straddles (x,-1) off-board and (x,0) on-board.
    const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 0 }, to: { x: 2, y: 0 }, edges: {}, cols: 10, rows: 10 });
    expect(cmd?.commands).toEqual([
      { type: "set_edge", actorId: ACTOR, a: squareCell(0, -1), b: squareCell(0, 0), edge: BARRIER },
      { type: "set_edge", actorId: ACTOR, a: squareCell(1, -1), b: squareCell(1, 0), edge: BARRIER },
    ]);
  });

  test("an edge with BOTH cells off the board is dropped (a run running off the map)", () => {
    // A 2×2 board; the run extends to column 3, but columns 2,3 have no on-board cell on row 1.
    const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 1 }, to: { x: 4, y: 1 }, edges: {}, cols: 2, rows: 2 });
    expect(cmd?.commands.map((c) => (c.type === "set_edge" ? c.a : null))).toEqual([squareCell(0, 0), squareCell(1, 0)]);
  });

  test("a zero-length run issues nothing", () => {
    expect(
      wallRunCommand({ actorId: ACTOR, from: { x: 2, y: 2 }, to: { x: 2, y: 2 }, edges: {}, cols: 10, rows: 10 }),
    ).toBeNull();
  });

  test("the Alt-held erase modifier clears the run even when the press edge is open (no toggle to set)", () => {
    // The press edge is OPEN, so without `erase` the run would SET walls. With `erase` it instead
    // clears: the one already-walled edge becomes `{}`, the open edges drop as no-ops.
    const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(1, 1), squareCell(1, 2))]: BARRIER };
    const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 3, y: 2 }, edges, erase: true, cols: 10, rows: 10 });
    expect(cmd?.commands).toEqual([
      { type: "set_edge", actorId: ACTOR, a: squareCell(1, 1), b: squareCell(1, 2), edge: {} },
    ]);
  });

  test("a run whose every edge is dropped (all off-board) issues nothing", () => {
    // A 1×1 board; a run along the right side (x=2 vertices) straddles only off-board columns.
    expect(
      wallRunCommand({ actorId: ACTOR, from: { x: 5, y: 5 }, to: { x: 6, y: 5 }, edges: {}, cols: 2, rows: 2 }),
    ).toBeNull();
  });

  test("the batch's inverse round-trips through the real reducer (one undo reverts the whole wall run)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 3, y: 2 }, edges: s0.edges, cols: 10, rows: 10 });
    expect(cmd).not.toBeNull();
    const fwd = unwrap(applyEncounter(s0, cmd!));
    // All three edges carry a barrier after the run (canonical-keyed).
    for (const [a, b] of [
      [squareCell(0, 1), squareCell(0, 2)],
      [squareCell(1, 1), squareCell(1, 2)],
      [squareCell(2, 1), squareCell(2, 2)],
    ] as const) {
      expect(fwd.state.edges[edgeKey(squareSpace, a, b)]).toEqual(BARRIER);
    }
    // One undo (the batch inverse) reverts the entire run at once.
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });

  describe("wall height (flight-relevant-terrain Phase 2.1, D4)", () => {
    test("height: 'low' sets a movement-only barrier (no blocksSight/blocksFlight)", () => {
      const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 2, y: 2 }, edges: {}, height: "low", cols: 10, rows: 10 });
      expect(cmd?.commands).toEqual([
        { type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: LOW_BARRIER },
        { type: "set_edge", actorId: ACTOR, a: squareCell(1, 1), b: squareCell(1, 2), edge: LOW_BARRIER },
      ]);
    });

    test("height omitted defaults to full (blocksMovement + blocksSight + blocksFlight)", () => {
      const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 1, y: 2 }, edges: {}, cols: 10, rows: 10 });
      expect(cmd?.commands).toEqual([{ type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: BARRIER }]);
    });

    test("pressing low over an existing FULL wall REPLACES it with low, in one stroke (no clear-then-repaint)", () => {
      const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: BARRIER };
      const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 1, y: 2 }, edges, height: "low", cols: 10, rows: 10 });
      expect(cmd?.commands).toEqual([{ type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: LOW_BARRIER }]);
    });

    test("pressing full over an existing LOW wall REPLACES it with full (the mirror case)", () => {
      const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: LOW_BARRIER };
      const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 1, y: 2 }, edges, height: "full", cols: 10, rows: 10 });
      expect(cmd?.commands).toEqual([{ type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: BARRIER }]);
    });

    test("pressing low over an existing LOW wall clears it (same-height toggle, one undo restores it)", () => {
      const s0 = emptyEncounter("e", "Arena", "2d-square");
      const low = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 1, y: 2 }, edges: s0.edges, height: "low", cols: 10, rows: 10 })!;
      const s1 = unwrap(applyEncounter(s0, low)).state;
      expect(s1.edges[edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]).toEqual(LOW_BARRIER);
      const clear = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 1, y: 2 }, edges: s1.edges, height: "low", cols: 10, rows: 10 })!;
      const s2 = unwrap(applyEncounter(s1, clear));
      expect(s2.state.edges[edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]).toBeUndefined();
      const back = unwrap(applyEncounter(s2.state, s2.inverse));
      expect(back.state).toEqual(s1);
    });
  });

  describe("wall cover grade (flight-relevant-terrain Phase 3.2, D3 — authoring half)", () => {
    test("height 'low' with no coverGrade defaults to soft (D3 — a SEPARATE default from the cover brush's hard)", () => {
      const cmd = wallRunCommand({ actorId: ACTOR, from: { x: 0, y: 2 }, to: { x: 1, y: 2 }, edges: {}, height: "low", cols: 10, rows: 10 });
      expect(cmd?.commands).toEqual([{ type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: LOW_BARRIER }]);
    });

    test("height 'low' with coverGrade 'hard' writes the hard grade", () => {
      const cmd = wallRunCommand({
        actorId: ACTOR,
        from: { x: 0, y: 2 },
        to: { x: 1, y: 2 },
        edges: {},
        height: "low",
        coverGrade: "hard",
        cols: 10,
        rows: 10,
      });
      expect(cmd?.commands).toEqual([{ type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: LOW_BARRIER_HARD }]);
    });

    test("height 'full' never carries a cover grade, even if one is passed (a floor-to-ceiling wall has no cover — it blocks LoS outright)", () => {
      const cmd = wallRunCommand({
        actorId: ACTOR,
        from: { x: 0, y: 2 },
        to: { x: 1, y: 2 },
        edges: {},
        height: "full",
        coverGrade: "hard",
        cols: 10,
        rows: 10,
      });
      expect(cmd?.commands).toEqual([{ type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: BARRIER }]);
    });

    test("a grade change over an EXISTING low wall of the OTHER grade REPLACES it — not a silent no-op", () => {
      const edges: EdgeMap = { [edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]: LOW_BARRIER_HARD };
      const cmd = wallRunCommand({
        actorId: ACTOR,
        from: { x: 0, y: 2 },
        to: { x: 1, y: 2 },
        edges,
        height: "low",
        coverGrade: "soft",
        cols: 10,
        rows: 10,
      });
      // If `sameEdgeFlags` ignored `cover`, this press would misread as "already in target state"
      // and the batch would be null/empty — the grade change would silently do nothing.
      expect(cmd?.commands).toEqual([{ type: "set_edge", actorId: ACTOR, a: squareCell(0, 1), b: squareCell(0, 2), edge: LOW_BARRIER }]);
    });

    test("pressing the SAME grade over an existing low wall of that grade clears it (the genuine toggle-off case)", () => {
      const s0 = emptyEncounter("e", "Arena", "2d-square");
      const low = wallRunCommand({
        actorId: ACTOR,
        from: { x: 0, y: 2 },
        to: { x: 1, y: 2 },
        edges: s0.edges,
        height: "low",
        coverGrade: "hard",
        cols: 10,
        rows: 10,
      })!;
      const s1 = unwrap(applyEncounter(s0, low)).state;
      expect(s1.edges[edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]).toEqual(LOW_BARRIER_HARD);
      const clear = wallRunCommand({
        actorId: ACTOR,
        from: { x: 0, y: 2 },
        to: { x: 1, y: 2 },
        edges: s1.edges,
        height: "low",
        coverGrade: "hard",
        cols: 10,
        rows: 10,
      })!;
      const s2 = unwrap(applyEncounter(s1, clear));
      expect(s2.state.edges[edgeKey(squareSpace, squareCell(0, 1), squareCell(0, 2))]).toBeUndefined();
      const back = unwrap(applyEncounter(s2.state, s2.inverse));
      expect(back.state).toEqual(s1);
    });
  });
});

// ── Drag-a-box rooms ──────────────────────────────────────────────────────────────
// The on-canvas drag isn't harness-automatable; the decisions beneath it — the clamped
// rect two corner cells bound, start-cell union-vs-create membership, the next ROOM N
// name, and the resulting one `set_room` command — are all unit-tested here, plus a
// reducer round-trip proving one undo reverts the whole gesture.

/** A rooms map keyed by id (the EncounterState.rooms shape) from a list of rooms. */
function roomsMap(...rooms: Room[]): Record<RoomId, Room> {
  return Object.fromEntries(rooms.map((r) => [r.id, r]));
}

describe("roomRectFromCells (two corners → clamped cell rect)", () => {
  test("inclusive both corners; a single cell is a 1×1 rect", () => {
    expect(roomRectFromCells(squareCell(2, 3), squareCell(2, 3), { cols: 10, rows: 10 })).toEqual({ x: 2, y: 3, w: 1, h: 1 });
  });
  test("normalizes corner order (drag up-left vs down-right) to the same box", () => {
    const a = roomRectFromCells(squareCell(1, 1), squareCell(3, 4), { cols: 10, rows: 10 });
    const b = roomRectFromCells(squareCell(3, 4), squareCell(1, 1), { cols: 10, rows: 10 });
    expect(a).toEqual({ x: 1, y: 1, w: 3, h: 4 });
    expect(b).toEqual(a);
  });
  test("clamps to the board; a partly-off-board drag yields the on-board intersection", () => {
    expect(roomRectFromCells(squareCell(-2, -2), squareCell(1, 1), { cols: 5, rows: 5 })).toEqual({ x: 0, y: 0, w: 2, h: 2 });
  });
  test("a wholly off-board box is null (no room rect authored)", () => {
    expect(roomRectFromCells(squareCell(20, 20), squareCell(25, 25), { cols: 5, rows: 5 })).toBeNull();
  });
});

describe("nextRoomName (auto-name ROOM N)", () => {
  test("first room is ROOM 1", () => {
    expect(nextRoomName({})).toBe("ROOM 1");
  });
  test("one past the highest existing number (gaps don't collide)", () => {
    const rooms = roomsMap(
      { id: "a", name: "ROOM 1", rects: [] },
      { id: "c", name: "ROOM 3", rects: [] },
    );
    expect(nextRoomName(rooms)).toBe("ROOM 4");
  });
  test("renamed (non-pattern) rooms don't perturb the sequence", () => {
    const rooms = roomsMap(
      { id: "a", name: "Bridge", rects: [] },
      { id: "b", name: "ROOM 2", rects: [] },
    );
    expect(nextRoomName(rooms)).toBe("ROOM 3");
  });
});

describe("roomForStartCell (start-cell membership)", () => {
  const r1: Room = { id: "r1", name: "ROOM 1", rects: [{ x: 0, y: 0, w: 3, h: 3 }] };
  const r2: Room = { id: "r2", name: "ROOM 2", rects: [{ x: 10, y: 10, w: 2, h: 2 }] };
  test("returns the room whose union contains the cell", () => {
    expect(roomForStartCell(roomsMap(r1, r2), 1, 1)?.id).toBe("r1");
    expect(roomForStartCell(roomsMap(r1, r2), 11, 11)?.id).toBe("r2");
  });
  test("undefined when no room contains the cell", () => {
    expect(roomForStartCell(roomsMap(r1, r2), 5, 5)).toBeUndefined();
  });
});

describe("roomBoxCommand (union vs create, one batch; no-overlap carve — Phase 2.2)", () => {
  /** The lone `set_room` carrying the new/extended room — the last child of the box's batch. */
  const newRoomOf = (batch: { commands: EncounterCommand[] }): Room => {
    const last = batch.commands[batch.commands.length - 1]!;
    if (last.type !== "set_room") throw new Error("expected the new room as the batch's last child");
    return last.room;
  };

  test("start cell outside all rooms → CREATE a new room (batch wrapping one set_room)", () => {
    const cmd = roomBoxCommand({
      actorId: ACTOR, start: squareCell(5, 5), end: squareCell(6, 7), rooms: {}, newId: "new-id", cols: 20, rows: 20,
    });
    expect(cmd).toEqual({
      type: "batch",
      commands: [
        { type: "set_room", actorId: ACTOR, room: { id: "new-id", name: "ROOM 1", rects: [{ x: 5, y: 5, w: 2, h: 3 }] } },
      ],
    });
  });

  test("start cell INSIDE an existing room → UNION (append the rect to that room, same id+name)", () => {
    const host: Room = { id: "host", name: "ROOM 1", rects: [{ x: 0, y: 0, w: 3, h: 3 }] };
    const cmd = roomBoxCommand({
      actorId: ACTOR, start: squareCell(1, 1), end: squareCell(4, 4), rooms: roomsMap(host), newId: "unused", cols: 20, rows: 20,
    })!;
    expect(newRoomOf(cmd)).toEqual({ id: "host", name: "ROOM 1", rects: [{ x: 0, y: 0, w: 3, h: 3 }, { x: 1, y: 1, w: 4, h: 4 }] });
    expect(cmd.commands).toHaveLength(1); // no other room to carve
  });

  test("a wholly off-board drag commits nothing (null)", () => {
    const cmd = roomBoxCommand({
      actorId: ACTOR, start: squareCell(50, 50), end: squareCell(55, 55), rooms: {}, newId: "x", cols: 10, rows: 10,
    });
    expect(cmd).toBeNull();
  });

  test("the create round-trips through the real reducer (one undo reverts it)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const cmd = roomBoxCommand({
      actorId: ACTOR, start: squareCell(2, 2), end: squareCell(4, 5), rooms: s0.rooms ?? {}, newId: "room-x", cols: 16, rows: 16,
    });
    expect(cmd).not.toBeNull();
    const fwd = unwrap(applyEncounter(s0, cmd!));
    expect(fwd.state.rooms!["room-x"]).toEqual({ id: "room-x", name: "ROOM 1", rects: [{ x: 2, y: 2, w: 3, h: 4 }] });
    const back = unwrap(applyEncounter(fwd.state, fwd.inverse));
    expect(back.state).toEqual(s0);
  });

  test("a second box starting inside the first room unions, and undoes in one step", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const create = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(2, 2), rooms: s0.rooms ?? {}, newId: "r1", cols: 16, rows: 16,
    })!;
    const s1 = unwrap(applyEncounter(s0, create)).state;
    // Second drag starts at (1,1) — inside r1 — so it unions into r1, not a new room.
    const union = roomBoxCommand({
      actorId: ACTOR, start: squareCell(1, 1), end: squareCell(5, 5), rooms: s1.rooms ?? {}, newId: "would-be-new", cols: 16, rows: 16,
    })!;
    expect(newRoomOf(union).id).toBe("r1");
    const s2 = unwrap(applyEncounter(s1, union));
    expect(Object.keys(s2.state.rooms!)).toEqual(["r1"]); // still one room
    expect(s2.state.rooms!["r1"]!.rects).toHaveLength(2);
    // One undo reverts only the union, leaving the original room.
    const back = unwrap(applyEncounter(s2.state, s2.inverse));
    expect(back.state).toEqual(s1);
  });

  test("no-overlap — box B over part of room A carves A's contested cells (never two rooms on one cell); one undo restores both", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    // Room A: a 4×2 block at (0,0)..(3,1).
    const aCmd = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(3, 1), rooms: s0.rooms ?? {}, newId: "A", cols: 16, rows: 16,
    })!;
    const s1 = unwrap(applyEncounter(s0, aCmd)).state;
    // Room B: starts OUTSIDE A (at (2,2)) but its box overlaps A's bottom-right two cells (2,1),(3,1).
    const bCmd = roomBoxCommand({
      actorId: ACTOR, start: squareCell(2, 2), end: squareCell(3, 1), rooms: s1.rooms ?? {}, newId: "B", cols: 16, rows: 16,
    })!;
    const s2 = unwrap(applyEncounter(s1, bCmd));
    const rooms = s2.state.rooms!;
    expect(Object.keys(rooms).sort()).toEqual(["A", "B"]);
    // No cell belongs to both rooms: A and B's covered cells are disjoint.
    const cellsOf = (room: Room): Set<string> => {
      const set = new Set<string>();
      for (const r of room.rects) for (let dy = 0; dy < r.h; dy++) for (let dx = 0; dx < r.w; dx++) set.add(`${r.x + dx},${r.y + dy}`);
      return set;
    };
    const aCells = cellsOf(rooms["A"]!);
    const bCells = cellsOf(rooms["B"]!);
    expect([...aCells].some((c) => bCells.has(c))).toBe(false); // disjoint — one room per cell
    expect(aCells.has("2,1")).toBe(false); // A lost the contested cells to B
    expect(aCells.has("3,1")).toBe(false);
    expect(bCells.has("2,1")).toBe(true);
    // One undo restores A whole AND removes B (a batch, one step).
    const back = unwrap(applyEncounter(s2.state, s2.inverse));
    expect(back.state).toEqual(s1);
  });

  test("no-overlap — a box swallowing a whole room removes it (carved to zero) in the same batch", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const small = roomBoxCommand({
      actorId: ACTOR, start: squareCell(5, 5), end: squareCell(6, 6), rooms: s0.rooms ?? {}, newId: "small", cols: 16, rows: 16,
    })!;
    const s1 = unwrap(applyEncounter(s0, small)).state;
    // A big box starting outside `small` that fully covers it.
    const big = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(10, 10), rooms: s1.rooms ?? {}, newId: "big", cols: 16, rows: 16,
    })!;
    const s2 = unwrap(applyEncounter(s1, big));
    expect(Object.keys(s2.state.rooms!)).toEqual(["big"]); // `small` was carved to zero ⇒ removed
    const back = unwrap(applyEncounter(s2.state, s2.inverse));
    expect(back.state).toEqual(s1); // one undo restores `small` and removes `big`
  });
});

describe("roomEraseCommand (Alt-drag shrink / carve / auto-delete — Phase 2.3)", () => {
  test("erasing part of a room shrinks it (the room survives, minus the box's cells)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const make = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(3, 3), rooms: s0.rooms ?? {}, newId: "A", cols: 16, rows: 16,
    })!;
    const s1 = unwrap(applyEncounter(s0, make)).state;
    // Erase the right two columns (2..3) of the 4×4 room.
    const erase = roomEraseCommand({
      actorId: ACTOR, start: squareCell(2, 0), end: squareCell(3, 3), rooms: s1.rooms ?? {}, cols: 16, rows: 16,
    })!;
    const s2 = unwrap(applyEncounter(s1, erase));
    expect(s2.state.rooms!["A"]).toEqual({ id: "A", name: "ROOM 1", rects: [{ x: 0, y: 0, w: 2, h: 4 }] });
    const back = unwrap(applyEncounter(s2.state, s2.inverse));
    expect(back.state).toEqual(s1); // one undo restores the full room
  });

  test("erasing the middle of a room carves a hole (splits it into multiple rects)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const make = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(2, 2), rooms: s0.rooms ?? {}, newId: "A", cols: 16, rows: 16,
    })!;
    const s1 = unwrap(applyEncounter(s0, make)).state;
    const erase = roomEraseCommand({
      actorId: ACTOR, start: squareCell(1, 1), end: squareCell(1, 1), rooms: s1.rooms ?? {}, cols: 16, rows: 16,
    })!;
    const s2 = unwrap(applyEncounter(s1, erase));
    const room = s2.state.rooms!["A"]!;
    expect(room.rects.length).toBeGreaterThan(1); // the hole split the single rect
    // The hole cell (1,1) is gone; the other 8 survive.
    const cells = new Set<string>();
    for (const r of room.rects) for (let dy = 0; dy < r.h; dy++) for (let dx = 0; dx < r.w; dx++) cells.add(`${r.x + dx},${r.y + dy}`);
    expect(cells.has("1,1")).toBe(false);
    expect(cells.size).toBe(8);
    const back = unwrap(applyEncounter(s2.state, s2.inverse));
    expect(back.state).toEqual(s1);
  });

  test("erasing all of a room deletes it (auto-delete-on-zero)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const make = roomBoxCommand({
      actorId: ACTOR, start: squareCell(4, 4), end: squareCell(5, 5), rooms: s0.rooms ?? {}, newId: "A", cols: 16, rows: 16,
    })!;
    const s1 = unwrap(applyEncounter(s0, make)).state;
    const erase = roomEraseCommand({
      actorId: ACTOR, start: squareCell(3, 3), end: squareCell(7, 7), rooms: s1.rooms ?? {}, cols: 16, rows: 16,
    })!;
    const s2 = unwrap(applyEncounter(s1, erase));
    expect(s2.state.rooms ?? {}).toEqual({}); // room removed entirely
    const back = unwrap(applyEncounter(s2.state, s2.inverse));
    expect(back.state).toEqual(s1);
  });

  test("erasing over open floor (no room) commits nothing (null)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const erase = roomEraseCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(2, 2), rooms: s0.rooms ?? {}, cols: 16, rows: 16,
    });
    expect(erase).toBeNull();
  });
});

// ── Auto-wall mode ────────────────────────────────────────────────────────────────
// The on-canvas drag isn't harness-automatable; the decisions beneath auto-wall — which edges a
// footprint walls (perimeter) vs clears (interior), the multi-room/carve + remove fold, the
// set-wins-over-clear conflict, the clear-on-extend "wall moves out", and the one-batch undo
// atomicity (room + walls revert together) — are all unit-tested here, including reducer round-trips.

/** The cell keys a room footprint covers, from rects, for building a `roomWallEdges` input set. */
const footprintOf = (...cells: [number, number][]): Set<string> => new Set(cells.map(([x, y]) => `${x},${y}`));
/** A canonical-key set from a list of `{a,b}` edge pairs (for membership assertions). */
const edgeKeySet = (edges: { a: SquareCell; b: SquareCell }[]): Set<string> =>
  new Set(edges.map((e) => edgeKey(squareSpace, e.a, e.b)));
/** Whether `state.edges` carries a full barrier on the edge straddling cells `(ax,ay)`/`(bx,by)`. */
const isWalled = (edges: EdgeMap, a: [number, number], b: [number, number]): boolean => {
  const f = edges[edgeKey(squareSpace, squareCell(a[0], a[1]), squareCell(b[0], b[1]))];
  return (f?.blocksMovement ?? false) && (f?.blocksSight ?? false);
};
/** Every `set_edge` child of a batch (the auto-wall edge fold). */
const setEdges = (batch: { commands: EncounterCommand[] }) => batch.commands.filter((c) => c.type === "set_edge");

describe("roomWallEdges (perimeter SET / interior CLEAR geometry)", () => {
  test("a 2×2 footprint walls all 8 perimeter edges and clears its 4 interior edges", () => {
    const { set, clear } = roomWallEdges(footprintOf([0, 0], [1, 0], [0, 1], [1, 1]));
    expect(set).toHaveLength(8); // perimeter (incl. board-boundary-style edges to off-footprint cells)
    expect(clear).toHaveLength(4); // the 4 shared interior edges between the 4 cells
    // No edge is both set and cleared.
    const setKeys = edgeKeySet(set);
    for (const k of edgeKeySet(clear)) expect(setKeys.has(k)).toBe(false);
  });

  test("a 1×1 footprint is all-perimeter (4 walls, no interior)", () => {
    const { set, clear } = roomWallEdges(footprintOf([5, 5]));
    expect(set).toHaveLength(4);
    expect(clear).toHaveLength(0);
  });

  test("an L-shaped union's shared edges are INTERIOR (cleared, never walled)", () => {
    // L = {(0,0),(1,0),(0,1)}: the (0,0)-(1,0) and (0,0)-(0,1) edges are shared interior.
    const { set, clear } = roomWallEdges(footprintOf([0, 0], [1, 0], [0, 1]));
    const setKeys = edgeKeySet(set);
    const clearKeys = edgeKeySet(clear);
    const shared1 = edgeKey(squareSpace, squareCell(0, 0), squareCell(1, 0));
    const shared2 = edgeKey(squareSpace, squareCell(0, 0), squareCell(0, 1));
    expect(clearKeys.has(shared1)).toBe(true);
    expect(clearKeys.has(shared2)).toBe(true);
    expect(setKeys.has(shared1)).toBe(false); // interior shared edge never walled
    expect(setKeys.has(shared2)).toBe(false);
    expect(clear).toHaveLength(2);
  });
});

describe("roomBoxCommand auto-wall (create / extend; one-batch undo)", () => {
  test("auto-wall OFF (default) appends NO edge children — exactly today's batch", () => {
    const cmd = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(1, 1), rooms: {}, newId: "A", cols: 16, rows: 16,
    })!;
    expect(setEdges(cmd)).toHaveLength(0);
    expect(cmd.commands).toHaveLength(1); // just the set_room
  });

  test("auto-wall ON walls a created room's perimeter (8 edges for a 2×2), not its interior", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const cmd = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(1, 1), rooms: s0.rooms ?? {}, newId: "A",
      cols: 16, rows: 16, autoWall: true, edges: s0.edges,
    })!;
    const walls = setEdges(cmd);
    expect(walls).toHaveLength(8); // 8 perimeter edges (interior open already → no-op clears dropped)
    for (const w of walls) expect(w.type === "set_edge" && w.edge).toEqual(BARRIER);
    // Apply through the reducer: every perimeter edge is walled, the interior (0,0)|(1,0) edge is not.
    const s1 = unwrap(applyEncounter(s0, cmd)).state;
    expect(isWalled(s1.edges, [0, 0], [1, 0])).toBe(false); // interior shared edge never walled
    expect(isWalled(s1.edges, [0, 0], [-1, 0])).toBe(true); // a left perimeter (off-board side, legitimate)
    expect(isWalled(s1.edges, [1, 1], [2, 1])).toBe(true); // a right perimeter
  });

  test("clear-on-extend: an absorbed old perimeter becomes interior and is CLEARED; new perimeter walled; one undo reverts both", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    // Create a 1×1 room at (0,0) — auto-wall walls its 4 perimeter edges, incl. the right edge (0,0)|(1,0).
    const create = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(0, 0), rooms: s0.rooms ?? {}, newId: "A",
      cols: 16, rows: 16, autoWall: true, edges: s0.edges,
    })!;
    const s1 = unwrap(applyEncounter(s0, create)).state;
    expect(isWalled(s1.edges, [0, 0], [1, 0])).toBe(true); // old right perimeter is walled
    expect(isWalled(s1.edges, [1, 0], [2, 0])).toBe(false);
    // Extend A rightward: start INSIDE A at (0,0), drag to (1,0) → unions cell (1,0). The (0,0)|(1,0)
    // edge is now interior (both cells in A) → cleared; the new right perimeter (1,0)|(2,0) → walled.
    const extend = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(1, 0), rooms: s1.rooms ?? {}, newId: "unused",
      cols: 16, rows: 16, autoWall: true, edges: s1.edges,
    })!;
    const s2 = unwrap(applyEncounter(s1, extend));
    expect(isWalled(s2.state.edges, [0, 0], [1, 0])).toBe(false); // absorbed perimeter cleared — "wall moves out"
    expect(isWalled(s2.state.edges, [1, 0], [2, 0])).toBe(true); // new perimeter walled
    // ONE undo reverts the extension AND its wall changes together (room + edges).
    const back = unwrap(applyEncounter(s2.state, s2.inverse));
    expect(back.state).toEqual(s1);
  });

  test("set-wins-over-clear: a removed room's former perimeter that the host now occupies stays walled", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    // Room R: a 2×2 at (5,5)..(6,6), auto-walled.
    const makeR = roomBoxCommand({
      actorId: ACTOR, start: squareCell(5, 5), end: squareCell(6, 6), rooms: s0.rooms ?? {}, newId: "R",
      cols: 16, rows: 16, autoWall: true, edges: s0.edges,
    })!;
    const s1 = unwrap(applyEncounter(s0, makeR)).state;
    expect(isWalled(s1.edges, [5, 6], [5, 7])).toBe(true); // R's bottom perimeter
    expect(isWalled(s1.edges, [5, 5], [5, 4])).toBe(true); // R's top perimeter
    // Host box (5,4)..(6,6) starting OUTSIDE R at (5,4) swallows R entirely (R removed) and creates
    // a host covering R's old footprint + the (·,4) row.
    const host = roomBoxCommand({
      actorId: ACTOR, start: squareCell(5, 4), end: squareCell(6, 6), rooms: s1.rooms ?? {}, newId: "H",
      cols: 16, rows: 16, autoWall: true, edges: s1.edges,
    })!;
    const s2 = unwrap(applyEncounter(s1, host));
    expect(Object.keys(s2.state.rooms!)).toEqual(["H"]); // R carved to zero → removed
    // (5,6)|(5,7): R's former perimeter, but now the HOST's perimeter too → SET wins, stays walled.
    expect(isWalled(s2.state.edges, [5, 6], [5, 7])).toBe(true);
    // (5,5)|(5,4): R's former perimeter, now host INTERIOR (both cells in host) → cleared.
    expect(isWalled(s2.state.edges, [5, 5], [5, 4])).toBe(false);
    const back = unwrap(applyEncounter(s2.state, s2.inverse));
    expect(back.state).toEqual(s1); // one undo restores R and all its walls
  });
});

describe("roomEraseCommand auto-wall (shrink re-walls; remove clears former walls)", () => {
  test("erase-shrink re-derives the shrunk room's new perimeter; one undo reverts room + walls", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    // A 3×1 room (0,0)..(2,0), auto-walled. The (1,0)|(2,0) edge is interior (open).
    const make = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(2, 0), rooms: s0.rooms ?? {}, newId: "A",
      cols: 16, rows: 16, autoWall: true, edges: s0.edges,
    })!;
    const s1 = unwrap(applyEncounter(s0, make)).state;
    expect(isWalled(s1.edges, [1, 0], [2, 0])).toBe(false); // interior, cleared
    expect(isWalled(s1.edges, [2, 0], [3, 0])).toBe(true); // old right perimeter
    // Erase the rightmost cell (2,0): A shrinks to {(0,0),(1,0)}. (1,0)|(2,0) becomes the new perimeter.
    const erase = roomEraseCommand({
      actorId: ACTOR, start: squareCell(2, 0), end: squareCell(2, 0), rooms: s1.rooms ?? {},
      cols: 16, rows: 16, autoWall: true, edges: s1.edges,
    })!;
    const s2 = unwrap(applyEncounter(s1, erase));
    expect(s2.state.rooms!["A"]!.rects).toEqual([{ x: 0, y: 0, w: 2, h: 1 }]); // shrunk
    expect(isWalled(s2.state.edges, [1, 0], [2, 0])).toBe(true); // new perimeter walled
    const back = unwrap(applyEncounter(s2.state, s2.inverse));
    expect(back.state).toEqual(s1); // one undo restores the full room and its old walls
  });

  test("erasing a whole room clears its former perimeter walls (in the same batch / one undo)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const make = roomBoxCommand({
      actorId: ACTOR, start: squareCell(5, 5), end: squareCell(5, 5), rooms: s0.rooms ?? {}, newId: "A",
      cols: 16, rows: 16, autoWall: true, edges: s0.edges,
    })!;
    const s1 = unwrap(applyEncounter(s0, make)).state;
    expect(isWalled(s1.edges, [5, 5], [6, 5])).toBe(true); // a perimeter wall of the 1×1 room
    const erase = roomEraseCommand({
      actorId: ACTOR, start: squareCell(4, 4), end: squareCell(6, 6), rooms: s1.rooms ?? {},
      cols: 16, rows: 16, autoWall: true, edges: s1.edges,
    })!;
    const s2 = unwrap(applyEncounter(s1, erase));
    expect(s2.state.rooms ?? {}).toEqual({}); // room removed
    expect(isWalled(s2.state.edges, [5, 5], [6, 5])).toBe(false); // former perimeter cleared
    const back = unwrap(applyEncounter(s2.state, s2.inverse));
    expect(back.state).toEqual(s1); // one undo restores the room and its walls
  });

  test("auto-wall OFF erase appends no edge children (exactly today's behavior)", () => {
    const s0 = emptyEncounter("e", "Arena", "2d-square");
    const make = roomBoxCommand({
      actorId: ACTOR, start: squareCell(0, 0), end: squareCell(2, 0), rooms: s0.rooms ?? {}, newId: "A", cols: 16, rows: 16,
    })!;
    const s1 = unwrap(applyEncounter(s0, make)).state;
    const erase = roomEraseCommand({
      actorId: ACTOR, start: squareCell(2, 0), end: squareCell(2, 0), rooms: s1.rooms ?? {}, cols: 16, rows: 16,
    })!;
    expect(setEdges(erase)).toHaveLength(0);
  });
});

// ── Inline name editing ───────────────────────────────────────────────────────────
describe("nextNameDraft (focus-guarded external sync)", () => {
  test("while editing (focused), keeps the in-progress draft — no clobber", () => {
    // A sync broadcast / undo lands a different external name mid-edit; the draft must survive.
    expect(nextNameDraft("ROOM 1", true, "Engine Roo")).toBe("Engine Roo");
  });

  test("while idle, adopts the external name (reflects an undo / another actor's rename)", () => {
    expect(nextNameDraft("Bridge", false, "ROOM 1")).toBe("Bridge");
  });

  test("idle with an unchanged external name is a no-op (same value)", () => {
    expect(nextNameDraft("ROOM 1", false, "ROOM 1")).toBe("ROOM 1");
  });
});

describe("resolveNameCommit (commit vs snap-back)", () => {
  test("a changed, non-empty draft commits the trimmed value", () => {
    expect(resolveNameCommit("  Engine Room  ", "ROOM 1")).toEqual({ commit: "Engine Room" });
  });

  test("an empty / whitespace-only draft snaps back, no command", () => {
    expect(resolveNameCommit("   ", "ROOM 1")).toEqual({ snapBack: "ROOM 1" });
  });

  test("an unchanged draft (equals the committed name after trim) snaps back, no command", () => {
    expect(resolveNameCommit("  ROOM 1  ", "ROOM 1")).toEqual({ snapBack: "ROOM 1" });
  });
});
