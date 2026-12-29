/**
 * Unit coverage for the square render-fence + token geometry. The footprint-box math is
 * load-bearing: the stage draws a token over exactly the cells `move_token` validates, so a
 * drift here would let a token render off its validated footprint. The expected values are
 * hand-derived from the domain rule in `packages/space/src/square.ts` (`footprint`): odd Size N
 * is centre-anchored with reach-back `(N-1)/2`; even N is min-corner-anchored.
 */
import { describe, expect, test } from "bun:test";
import { DEFAULT_MAPGEN, generateTerrain, squareCell, terrainPropertyEntries } from "@lancer-vtt/domain";
import type { TerrainProperties, Combatant, CombatantKind, Side } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { edgeKey, squareKey, squareSpace } from "@lancer-vtt/space";
import {
  CELL,
  anchorFromMinCorner,
  animateMoveBudget,
  asSquareCell,
  cellChannels,
  edgeSegment,
  footprintBox,
  nameGlyph,
  tokenLook,
  parseEdgeCells,
  parseTileKey,
  pickToken,
} from "./combatCells";

describe("asSquareCell (render fence)", () => {
  test("passes a tagged square cell through", () => {
    const c = squareCell(3, 4);
    expect(asSquareCell(c)).toEqual(c);
  });

  test("is tolerant of an untagged {x,y} cell (geometry cell)", () => {
    const untagged = { x: 1, y: 2 } as unknown as Parameters<typeof asSquareCell>[0];
    expect(asSquareCell(untagged)).toEqual({ x: 1, y: 2 } as ReturnType<typeof asSquareCell>);
  });

  test("throws loudly on a hex cell reaching the square surface", () => {
    const hex = { grid: "hex", q: 0, r: 0, s: 0 } as unknown as Parameters<typeof asSquareCell>[0];
    expect(() => asSquareCell(hex)).toThrow(/hex cell reached/);
  });
});

describe("footprintBox", () => {
  test("size 1 — single cell anchored at itself", () => {
    expect(footprintBox(squareCell(5, 7), 1)).toEqual({ minX: 5, minY: 7, n: 1 });
  });

  test("size 0.5 collapses to a single cell", () => {
    expect(footprintBox(squareCell(2, 2), 0.5)).toEqual({ minX: 2, minY: 2, n: 1 });
  });

  test("size 2 (even) — anchor is the min-corner of a 2x2 block", () => {
    expect(footprintBox(squareCell(4, 4), 2)).toEqual({ minX: 4, minY: 4, n: 2 });
  });

  test("size 3 (odd) — anchor is the centre of a 3x3 block", () => {
    expect(footprintBox(squareCell(5, 5), 3)).toEqual({ minX: 4, minY: 4, n: 3 });
  });
});

describe("anchorFromMinCorner", () => {
  test("round-trips a size-1 drop (offset 0)", () => {
    const cell = squareCell(3, 3);
    const box = footprintBox(cell, 1);
    const off = { x: cell.x - box.minX, y: cell.y - box.minY };
    expect(anchorFromMinCorner({ col: 9, row: 9 }, off)).toEqual(squareCell(9, 9));
  });

  test("re-centres an odd-size drop by the anchor offset", () => {
    const cell = squareCell(5, 5);
    const box = footprintBox(cell, 3); // minX=4, minY=4 → offset (1,1)
    const off = { x: cell.x - box.minX, y: cell.y - box.minY };
    // Drop the box min-corner at (10,10): the anchor lands at the centre (11,11).
    expect(anchorFromMinCorner({ col: 10, row: 10 }, off)).toEqual(squareCell(11, 11));
  });
});

describe("terrain/edge render geometry (Phase 2)", () => {
  test("parseTileKey inverts a square cell key", () => {
    expect(parseTileKey(squareKey(squareCell(3, -2)))).toEqual({ x: 3, y: -2 });
  });

  test("parseEdgeCells inverts a canonical edge key to its two cells", () => {
    const a = squareCell(1, 1);
    const b = squareCell(2, 1);
    const [pa, pb] = parseEdgeCells(edgeKey(squareSpace, a, b));
    // Canonical order sorts the cell keys, so the set is the two cells regardless of input order.
    expect(new Set([squareKey(pa), squareKey(pb)])).toEqual(new Set([squareKey(a), squareKey(b)]));
  });

  test("edgeSegment of a horizontal pair is the vertical boundary at their shared column", () => {
    // (1,3) and (2,3) share the grid line x=2; the segment spans row 3.
    expect(edgeSegment({ x: 1, y: 3 }, { x: 2, y: 3 })).toEqual({
      x1: 2 * CELL,
      y1: 3 * CELL,
      x2: 2 * CELL,
      y2: 4 * CELL,
    });
  });

  test("edgeSegment of a vertical pair is the horizontal boundary at their shared row", () => {
    // (4,0) and (4,1) share the grid line y=1; the segment spans column 4.
    expect(edgeSegment({ x: 4, y: 0 }, { x: 4, y: 1 })).toEqual({
      x1: 4 * CELL,
      y1: 1 * CELL,
      x2: 5 * CELL,
      y2: 1 * CELL,
    });
  });

  test("edgeSegment is order-independent (same boundary either way)", () => {
    expect(edgeSegment({ x: 2, y: 3 }, { x: 1, y: 3 })).toEqual(edgeSegment({ x: 1, y: 3 }, { x: 2, y: 3 }));
  });

  test("edgeSegment of a diagonal (corner-only) pair is null — no boundary to draw", () => {
    expect(edgeSegment({ x: 1, y: 1 }, { x: 2, y: 2 })).toBeNull();
  });
});

describe("animateMoveBudget (combatant-information-disclosure Phase 4 fix)", () => {
  const extent = { width: 12, height: 20 };

  test("passes a real declared Speed through unchanged (the GM/own-unit path)", () => {
    expect(animateMoveBudget(4, extent)).toBe(4);
  });

  test("a real Speed of 0 is NOT treated as unknown (nullish, not falsy)", () => {
    // Speed 0 is a legitimate (if immobile) declared value, distinct from a masked
    // `undefined` — `??` must not coalesce it away.
    expect(animateMoveBudget(0, extent)).toBe(0);
  });

  test("falls back to width + height when the Speed is unknown (a masked hostile)", () => {
    expect(animateMoveBudget(undefined, extent)).toBe(32);
  });
});

/**
 * Token identity + faction read: the glyph is the NAME's initial, the colour is the SIDE.
 *
 * The case that forces the split is the LAST test here: an `npc`-KIND unit on the PC SIDE. The
 * terraforming rig spawns from an `npc_class` and is then handed to a player slot, so it is
 * simultaneously `kind: "npc"` and `allegiance: "pc"` — it activates with the lance, so a
 * kind-keyed colour would draw it hostile. Any owned NPC hits this.
 */
describe("nameGlyph (the token's identity letter)", () => {
  test("is the name's first letter, uppercased — not a per-kind symbol", () => {
    expect(nameGlyph("Terraforming Rig")).toBe("T");
    expect(nameGlyph("beakman")).toBe("B");
    expect(nameGlyph("Sniper")).toBe("S");
  });

  test("skips a decorative prefix to the first LETTER OR DIGIT, so punctuation never becomes the glyph", () => {
    expect(nameGlyph("«Vanguard»")).toBe("V");
    expect(nameGlyph("— unnamed")).toBe("U");
    expect(nameGlyph("  Ronin")).toBe("R");
    expect(nameGlyph("3rd Squad")).toBe("3");
  });

  test("falls back to \"?\" only when the name carries no alphanumeric at all — never an empty glyph", () => {
    expect(nameGlyph("")).toBe("?");
    expect(nameGlyph("!!!")).toBe("?");
  });

  test("stays ONE code point for an astral first character and for a multi-char uppercasing", () => {
    expect([...nameGlyph("\u{1F916} Autoloader")]).toHaveLength(1);
    expect([...nameGlyph("\u00DFehemoth")]).toHaveLength(1); // "ß".toUpperCase() === "SS"
  });

  test("COLLISIONS ARE ACCEPTED — two units sharing an initial share a glyph, and the name label disambiguates", () => {
    expect(nameGlyph("Assault Alpha")).toBe(nameGlyph("Assault Bravo"));
  });
});

describe("tokenLook (colour is SIDE)", () => {
  function unit(kind: CombatantKind, allegiance: Side): Combatant {
    return {
      id: "u", kind, name: "U", statuses: [], pos: null,
      base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance },
      current: { hp: 10, heat: 0 },
    };
  }

  test("the two sides get DIFFERENT accents, and a mech's colour follows its side rather than its kind", () => {
    const friend = tokenLook(unit("mech", "pc"), false);
    const foe = tokenLook(unit("mech", "npc"), false);
    expect(friend.accent).not.toBe(foe.accent);
    expect(foe.accent).toBe(tokenLook(unit("npc", "npc"), false).accent);
  });

  test("a DRONE inherits its owner's colour — it is a character, so a player's drone reads friendly", () => {
    expect(tokenLook(unit("drone", "pc"), false).accent).toBe(tokenLook(unit("mech", "pc"), false).accent);
  });

  test("SCENERY STAYS NEUTRAL despite its side — spawnObject stamps allegiance npc on every crate, and colouring that would say something false", () => {
    const crate = tokenLook(unit("object", "npc"), false);
    expect(crate.accent).not.toBe(tokenLook(unit("npc", "npc"), false).accent);
    expect(crate.accent).toBe(tokenLook(unit("deployable", "pc"), false).accent);
  });

  test("a destroyed object still overrides to the rubble treatment", () => {
    expect(tokenLook(unit("object", "npc"), true).accent).not.toBe(tokenLook(unit("object", "npc"), false).accent);
  });

  test("THE RIG: an npc-KIND unit on the PC SIDE reads FRIENDLY — the case the kind-keyed colour got wrong", () => {
    expect(tokenLook(unit("npc", "pc"), false).accent).toBe(tokenLook(unit("mech", "pc"), false).accent);
    expect(tokenLook(unit("npc", "pc"), false).accent).not.toBe(tokenLook(unit("npc", "npc"), false).accent);
  });
});

describe("cellChannels — one visual channel per mechanical question (terrain-legibility D1, Phase 3a)", () => {
  const NOTHING = { floor: null, cover: null, sight: null, hazard: null };

  test("open ground fills no channel at all", () => {
    expect(cellChannels({})).toEqual(NOTHING);
  });

  // ── The floor channel — the ONE cascade that survives, with its original predicates ────────────
  //
  // A cell is genuinely one kind of floor, so these three stay mutually exclusive with each other.
  // Every predicate below is the retired `cellTreatment`'s, unchanged; what changed is that cover
  // and sight no longer compete with them.

  test("blocksMovement + blocksSight is the full solid floor (unchanged from before Phase 2)", () => {
    expect(cellChannels({ blocksMovement: true, blocksSight: true }).floor).toBe("block");
  });

  test("blocksMovement ALONE is the pit floor — the trench class (flight-relevant-terrain D2)", () => {
    expect(cellChannels({ blocksMovement: true }).floor).toBe("pit");
  });

  test("a full-height cell (blocksMovement + blocksFlight, no blocksSight) is 'block', NOT 'pit' — a flight-blocking barrier is not a hole a flyer expects to cross (flight-relevant-terrain D1/D4, CLI `terrain set --solid --blocks-flight`)", () => {
    expect(cellChannels({ blocksMovement: true, blocksFlight: true }).floor).toBe("block");
  });

  test("moveCost >= 2 on otherwise-enterable ground is the difficult floor", () => {
    expect(cellChannels({ moveCost: 2 }).floor).toBe("difficult");
    expect(cellChannels({ moveCost: 7 }).floor).toBe("difficult"); // all magnitudes look alike (D10)
  });

  test("a movement-blocked cell reports its BLOCK, not its move cost — a cost is meaningless on a square ground movement cannot enter", () => {
    expect(cellChannels({ blocksMovement: true, moveCost: 2 }).floor).toBe("pit");
    expect(cellChannels({ blocksMovement: true, blocksSight: true, moveCost: 2 }).floor).toBe("block");
  });

  test("a sight-only blocker leaves the FLOOR empty — it is not a floor kind at all", () => {
    expect(cellChannels({ blocksSight: true }).floor).toBeNull();
  });

  // ── The composition — this is the defect this project was filed against ───────────────────────
  //
  // Every one of these cells rendered as EXACTLY ONE treatment before Phase 3a, silently discarding
  // the rest. The old test file asserted that loss as the intended behaviour.

  test("THE HEADLINE: a soft-cover DIFFICULT cell reports BOTH — the 65.6% of difficult terrain the old fold never drew", () => {
    expect(cellChannels({ cover: "soft", moveCost: 2 })).toEqual({
      floor: "difficult",
      cover: "soft",
      sight: null,
      hazard: null,
    });
  });

  test("cover survives alongside a pit and alongside a solid block — it used to suppress the pit and be suppressed by the block", () => {
    // Old fold: `{blocksMovement, cover}` → "hard"/"soft", the pit lost. Now both are reported.
    expect(cellChannels({ blocksMovement: true, cover: "hard" })).toMatchObject({ floor: "pit", cover: "hard" });
    expect(cellChannels({ blocksMovement: true, cover: "soft" })).toMatchObject({ floor: "pit", cover: "soft" });
    // Old fold: `{blocksMovement, blocksSight, cover}` → "block", the cover lost. This is the shape
    // every mapgen `solid` cell has (the solid band is nested inside the hard-cover band).
    expect(cellChannels({ blocksMovement: true, blocksSight: true, cover: "hard" })).toMatchObject({
      floor: "block",
      cover: "hard",
    });
  });

  test("sight survives alongside cover — a smoke-filled thicket is both", () => {
    expect(cellChannels({ cover: "soft", blocksSight: true })).toMatchObject({ cover: "soft", sight: "sight" });
  });

  test("A DISCRIMINATION THE OLD FOLD COULD NOT EXPRESS: a sight-blocking solid draws the veil TOO, a flight-blocking one does not — the two were pixel-identical", () => {
    const opaque = cellChannels({ blocksMovement: true, blocksSight: true });
    const fullHeight = cellChannels({ blocksMovement: true, blocksFlight: true });
    expect(opaque.floor).toBe(fullHeight.floor); // same floor…
    expect(opaque.sight).toBe("sight"); // …different sight channel, which is the point
    expect(fullHeight.sight).toBeNull();
  });

  test("the hazard channel composes with everything and carries the damage type (D10 — the rim is shared, the glyph inside it is per type)", () => {
    expect(cellChannels({ dangerous: true })).toEqual({ floor: null, cover: null, sight: null, hazard: { type: "kinetic" } });
    expect(cellChannels({ dangerous: true, hazard: "burn" }).hazard).toEqual({ type: "burn" });
    // Sparsified away at the kinetic default, so an absent `hazard` on a dangerous cell is kinetic.
    expect(cellChannels({ dangerous: true, cover: "hard", moveCost: 2, blocksSight: true })).toEqual({
      floor: "difficult",
      cover: "hard",
      sight: "sight",
      hazard: { type: "kinetic" },
    });
  });

  test("the hazard channel carries the FULL DamageType, not the four the rail can paint", () => {
    // **The authoring palette and the read path are different sets on purpose.** `HAZARD_TYPES`
    // narrowed to the book's four on 2026-08-31 (`decisions/0170`), but `heat` was paintable before
    // that and the load-time encounter migrator carries `terrain` verbatim, folding no cell,
    // so a stored cell can still carry it — and CLI
    // authoring can write any `DamageType` today. Such a cell must keep its hazard through the fold:
    // dropping it here would be silent data loss on a board the developer already painted, which
    // `decisions/0144` explicitly does NOT deprioritise.
    expect(cellChannels({ dangerous: true, hazard: "heat" }).hazard).toEqual({ type: "heat" });
    expect(cellChannels({ dangerous: true, hazard: "variable" }).hazard).toEqual({ type: "variable" });
    // What the BOARD draws for such a type is the terrain painter's (`terrainArt/tileArt.ts`'s
    // `HAZARD_RIM`), not this fold's.
  });

  test("`dangerous` alone never fills the other three — the amber rim is orthogonal to the ground under it", () => {
    const { floor, cover, sight } = cellChannels({ dangerous: true, hazard: "energy" });
    expect({ floor, cover, sight }).toEqual({ floor: null, cover: null, sight: null });
  });

  test("cover: 'none' is not cover — the domain allows the explicit value, and it must read as an empty channel", () => {
    expect(cellChannels({ cover: "none" })).toEqual(NOTHING);
  });
});

describe("the channel split closes a MEASURED loss on real generated maps", () => {
  // **The defect this project was filed against, graduated from a scratch script into a gate.**
  //
  // `mapgen` writes `cover` and `moveCost` onto the same cell BY DESIGN — its own module doc calls
  // difficult ground "scree skirting the outcrops, undergrowth skirting the thickets" — so the
  // collision the old mutually-exclusive fold lost was the common case, not an edge case. Measured
  // over these exact eight seeds at 40x40 with `DEFAULT_MAPGEN`:
  //
  //   BEFORE (cellTreatment)   difficult drawn   991 / 2882  (65.6% of difficult terrain invisible)
  //                            cover    drawn  2888 / 3216  (10.2% of cover cells lost their grade
  //                                                          to the `block` that outranked them)
  //   AFTER  (cellChannels)    difficult drawn  2882 / 2882
  //                            cover    drawn  3216 / 3216
  //
  // The difficult claim is scoped to ENTERABLE cells on purpose: a move cost is meaningless on a
  // square ground movement cannot enter, so the floor channel reports the block instead. `DEFAULT_MAPGEN`
  // never writes a cost onto a blocked cell (asserted below, so the scoping cannot quietly widen),
  // but CLI authoring can, and the assertion must stay true of what the board SHOULD draw.
  const SEEDS = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;

  const generated = SEEDS.map((seed) => unwrap(generateTerrain({ ...DEFAULT_MAPGEN, width: 40, height: 40, seed })).terrain);
  const cells: TerrainProperties[] = generated.flatMap((t) => terrainPropertyEntries(t).map(([, p]) => p));

  test("the fixture is the real generator and is big enough to mean something", () => {
    expect(cells.length).toBeGreaterThan(4000);
  });

  test("EVERY enterable difficult cell reports the difficult floor — this is the test that would have caught the defect the day mapgen shipped", () => {
    const difficult = cells.filter((f) => (f.moveCost ?? 1) >= 2 && f.blocksMovement !== true);
    expect(difficult.length).toBe(2882);
    expect(difficult.filter((f) => cellChannels(f).floor === "difficult").length).toBe(difficult.length);
  });

  test("`DEFAULT_MAPGEN` puts no move cost on a movement-blocked cell, so the 'enterable' scoping above loses nothing", () => {
    expect(cells.filter((f) => (f.moveCost ?? 1) >= 2 && f.blocksMovement === true).length).toBe(0);
  });

  test("EVERY cover cell reports its cover grade", () => {
    const cover = cells.filter((f) => f.cover === "soft" || f.cover === "hard");
    // Includes the 328 solid cells: mapgen's solid core is the "rock outcrop" tile, which keeps
    // the hard cover the pre-v20 solid cells carried (`tiles.ts` module doc).
    expect(cover.length).toBe(3216);
    expect(cover.filter((f) => cellChannels(f).cover === f.cover).length).toBe(cover.length);
    expect(cover.filter((f) => f.blocksMovement === true).length).toBe(328);
  });

  test("a solid cell that DOES carry cover still reports it — the `block` floor never swallows the grade", () => {
    // The 328 generated rock-outcrop cells above exercise this too; pinned directly: a cell can
    // be solid and hard cover at once, and the channel split must draw both.
    const solidCover: TerrainProperties = { blocksMovement: true, blocksSight: true, cover: "hard" };
    expect(cellChannels(solidCover).floor).toBe("block");
    expect(cellChannels(solidCover).cover).toBe("hard");
  });

  test("the collision is the COMMON case, not an edge case — which is why one slot was never enough", () => {
    const cover = cells.filter((f) => f.cover === "soft" || f.cover === "hard");
    const alsoDifficult = cover.filter((f) => (f.moveCost ?? 1) >= 2);
    expect(alsoDifficult.length).toBe(1891);
    expect(alsoDifficult.length / cover.length).toBeGreaterThan(0.55);
  });
});


describe("pickToken (a shared cell: a rider on its carrier, pilot-command-menu 2.3)", () => {
  function at(id: string, kind: CombatantKind, size: number): Combatant {
    return {
      id, kind, name: id, statuses: [], pos: squareCell(2, 2),
      base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size, allegiance: "pc" },
      current: { hp: 10, heat: 0 },
    };
  }
  // The carrier drawn first, the rider (added later, as an ejected pilot is) on top.
  const stack = [at("carrier", "mech", 1), at("rider", "pilot", 0.5), at("elsewhere", "mech", 1)].map((c) => (c.id === "elsewhere" ? { ...c, pos: squareCell(6, 6) } : c));
  const cell = { x: 2 * CELL + CELL / 2, y: 2 * CELL + CELL / 2 };
  const pick = (selectedId: string | null, cycle = true) => pickToken(stack, cell, { selectedId, cycle })?.id;

  test("with neither selected, the topmost; a lone press on the selected one steps down, wrapping", () => {
    expect(pick(null)).toBe("rider");
    expect(pick("elsewhere")).toBe("rider");
    expect(pick("rider")).toBe("carrier");
    expect(pick("carrier")).toBe("rider");
  });

  test("a double-click's second press and the double-click itself keep the selection", () => {
    expect(pick("carrier", false)).toBe("carrier");
    expect(pick("rider", false)).toBe("rider");
  });

  test("a lone token never steps away from itself", () => {
    expect(pickToken(stack, { x: 6 * CELL + 1, y: 6 * CELL + 1 }, { selectedId: "elsewhere", cycle: true })?.id).toBe("elsewhere");
    expect(pickToken(stack, { x: 0, y: 0 }, { selectedId: null, cycle: true })).toBeNull();
  });
});
