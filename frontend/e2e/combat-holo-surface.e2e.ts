/**
 * Flow — **the terrain-art render pin** (`projects/terrain-tile-art.md` 6.3). The COMBAT.app board
 * paints terrain as tile art (`decisions/0184`, `0192`); this flow puts EVERY catalogue tile on one
 * board, beside custom cells carrying every property, all four wall classes, a room, a standing
 * area-effect cloud and tokens of every silhouette (a mech, a foe, live and destroyed objects, a
 * deployable), and screenshots it in PLAY and EDIT. The screenshots are the pin the Pixi terrain
 * render has, and what the developer's eyeball item reads.
 *
 * Layout: the original 12×12 holo seed (custom cells, walls, room, tokens, cloud) stays in columns
 * 0–11, where the TILE case below hovers it. The catalogue sits to its right, columns 12–29, one
 * 2×2 patch per tile in catalogue order, six to a row with a one-cell gap, so each tile is seen as a
 * merged region with its own edges.
 *
 * The same seed drives a second case: the **Map key**'s legend over this board. Because the legend is
 * presence-driven, the seed's coverage IS the expected row list — every catalogue tile, then one row
 * per custom property set, each with its painted swatch (`terrain-tile-art` 5.3), then the walls,
 * object and cloud — so this flow is the one place where "what is painted" and "what the key claims
 * is painted" meet in a real browser.
 *
 * A third case drives the **Map key**'s hovered-tile section over the same board, and it is
 * the only tier where the pane's whole premise is testable end to end. The seed carries one cell that
 * is BOTH soft cover and difficult (7,3). It was seeded as the one square where the two surfaces
 * legitimately DISAGREED: `cellTreatment` was mutually exclusive, so the board painted it `soft` and
 * drew no difficulty at all while the pane reported both. `terrain-legibility` Phase 3a split the
 * render into channels, so the board now draws the stipple over the hatch and the two AGREE — the
 * case still earns its keep, because hovering it in a real browser proves the fold reached the screen
 * through the real hover path, the real window and the real renderer's live transform.
 *
 * Screenshots: `HOLO_PLAY_SHOT`, `HOLO_EDIT_SHOT`, `HOLO_LEGEND_SHOT`, `HOLO_TILE_SHOT`. SKIPs cleanly
 * on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { OPEN_GROUND_TILE, TILE_TYPE_IDS, customTerrainCell, applyEncounter, emptyEncounter, squareCell, type AreaEffect, type Combatant, type EdgeTerrain, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsGm, mapKey, openMapKey, roundReadout, waitForImgDecoded, setBoardMode } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "holo";
const SHOT_DIR = shotDir();
const HOLO_PLAY_SHOT = process.env.HOLO_PLAY_SHOT ?? `${SHOT_DIR}/combat-holo-play.png`;
const HOLO_EDIT_SHOT = process.env.HOLO_EDIT_SHOT ?? `${SHOT_DIR}/combat-holo-edit.png`;
const HOLO_LEGEND_SHOT = process.env.HOLO_LEGEND_SHOT ?? `${SHOT_DIR}/combat-holo-legend.png`;
const HOLO_TILE_SHOT = process.env.HOLO_TILE_SHOT ?? `${SHOT_DIR}/combat-holo-tile.png`;

/** A pilot flying an Everest (frame resolves → the spawned combatant draws as a real token). */
function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    // Always present, `{}` for a pilot whose mechs are all pristine (`PilotData.printedMechs`,
    // `packages/domain/src/types.ts:448`) — this fixture deploys straight from a fresh blueprint,
    // so nothing has diverged from Full Repair and the empty map IS the right value.
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: "gm",
  };
}

/**
 * A bare placed combatant of a given kind — exercises the faction silhouettes (npc → foe triangle,
 * object/deployable → neutral diamond) without needing a real spawn adapter. `destroyed` stamps the
 * SAME `Destroyed` status/0-HP shape `resolveDamageCascade`'s kind-gated 0-HP branch lands on a real
 * attack (proven end-to-end over the CLI by `cli/proofs/destructible-objects.test.ts`) — this flow seeds
 * the terminal state directly, like every other token/terrain treatment here, because it validates
 * the RENDER, not the attack path.
 */
function bareCombatant(c: {
  id: string;
  kind: Combatant["kind"];
  name: string;
  x: number;
  y: number;
  destroyed?: boolean;
  /** The spatial contribution that makes this a real obstacle carrier. **Omitting it is not
   *  cosmetic**: `contributesToTerrain` is `base.objectProfile !== undefined`
   *  (`packages/domain/src/encounter/model/capabilities.ts:198`), so a profile-less object draws its
   *  diamond on the board but contributes nothing to movement, sight or cover — and the TILE pane
   *  correctly reports no carrier for it. */
  objectProfile?: Combatant["base"]["objectProfile"];
}): Combatant {
  return {
    id: c.id,
    kind: c.kind,
    name: c.name,
    base: {
      maxHp: 10,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      // The side the real spawn adapters stamp for this kind — `sideOf`'s contract
      // (`packages/domain/src/encounter/model/capabilities.ts:47` and its doc): mech/pilot are
      // PC-side, npc is NPC-side, and `object`/`deployable` take their DEPLOYER's side, falling
      // back to `"npc"` for authored scenery with no deployer — which is what this helper mints.
      // Load-bearing for the `npc` caller only: `tokenLook` (`combatCells.ts:559`) reads `sideOf`
      // for a character's silhouette colour and ignores it for scenery, so a wrong stamp here
      // would repaint the "Hostile" token friendly in the screenshot pin.
      allegiance: c.kind === "mech" || c.kind === "pilot" ? "pc" : "npc",
      ...(c.kind === "mech" ? { maxHeat: 6 } : {}),
      ...(c.objectProfile ? { objectProfile: c.objectProfile } : {}),
    },
    current: { hp: c.destroyed ? 0 : 10, ...(c.kind === "mech" ? { heat: 0 } : {}) },
    statuses: c.destroyed ? [{ name: "Destroyed", expiry: { kind: "scene" } as const }] : [],
    pos: squareCell(c.x, c.y),
  };
}

/** Every stored catalogue tile, in catalogue order: the render pin's right-hand block. */
const CATALOGUE = TILE_TYPE_IDS.filter((id) => id !== OPEN_GROUND_TILE);

/** A 30×14 square encounter: the holo seed in columns 0–11 (custom cells, walls, a room, a token of
 *  each faction kind, a cloud) and every catalogue tile as a 2×2 patch in columns 12–29. */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Holo Deck", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 30, height: 14 })).state;

  // The catalogue block: six patches to a row, a one-cell gap between patches.
  CATALOGUE.forEach((tile, i) => {
    const x0 = 12 + (i % 6) * 3;
    const y0 = Math.floor(i / 6) * 3;
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(x0 + dx, y0 + dy), terrain: { tile } })).state;
      }
    }
  });

  // Terrain spread (each treatment present so the screenshot proves no regression on the holo board).
  // Every cell class `cellChannels` can produce, plus the additive `dangerous` overlay, is seeded
  // here, so the two screenshots are a complete render pin over the terrain palette (they are the
  // ONLY pin the Pixi terrain render has — see `projects/terrain-legibility.md` Phase 1). A bare
  // `blocksMovement` cell reads as a PIT, not a block, since `flight-relevant-terrain` Phase 2.2
  // split the two, so the block arm needs its own sight-blocking pair — which, since Phase 3a, also
  // draws the sight veil over its panel (the two solids used to be pixel-identical).
  const terrain = [
    { cell: squareCell(2, 2), terrain: { blocksMovement: true } }, // pit
    { cell: squareCell(3, 2), terrain: { blocksMovement: true } }, // pit
    { cell: squareCell(2, 4), terrain: { blocksMovement: true, blocksSight: true } }, // block
    { cell: squareCell(3, 4), terrain: { blocksMovement: true, blocksSight: true } }, // block
    { cell: squareCell(5, 3), terrain: { cover: "hard" as const } },
    { cell: squareCell(6, 3), terrain: { cover: "soft" as const } },
    { cell: squareCell(8, 5), terrain: { blocksSight: true } }, // sight-only veil
    { cell: squareCell(4, 7), terrain: { moveCost: 2 } }, // difficult
    // The hazard channel: the amber rim plus its type glyph. FOUR adjacent cells, one per damage
    // type Core p.62 names, so the screenshot puts the whole glyph set side by side at board scale —
    // the only way to judge whether four marks in one hue actually read apart, which is `terrain-
    // legibility` D2's owed developer eyeball. (6,7) stays untyped on purpose: it is the cell the
    // TILE case hovers, and an absent `hazard` must keep defaulting to kinetic.
    { cell: squareCell(6, 7), terrain: { dangerous: true } }, // dangerous overlay on open ground → kinetic glyph
    { cell: squareCell(5, 7), terrain: { dangerous: true, hazard: "energy" as const } },
    { cell: squareCell(5, 6), terrain: { dangerous: true, hazard: "explosive" as const } },
    { cell: squareCell(6, 6), terrain: { dangerous: true, hazard: "burn" as const } },
    // **Soft cover AND difficult on one cell — the project's headline defect, made hoverable.**
    // Seeded when `cellTreatment` was mutually exclusive: the BOARD painted this `soft` and drew no
    // difficulty at all while the TILE pane reported both. Phase 3a's channel split closed that, so
    // the board now stipples it as well and the two agree. It still adds NO new legend row (both
    // `soft` and `difficult` are already earned elsewhere by (6,3) and (4,7)), so the presence-driven
    // row list below is unaffected — verified against `legendFor`, not assumed.
    { cell: squareCell(7, 3), terrain: { cover: "soft" as const, moveCost: 2 } },
  ];
  for (const t of terrain) s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: t.cell, terrain: customTerrainCell(t.terrain) })).state;

  // Edge walls shaped so the render-proof exercises every wall-vertex
  // node kind: an L gives a CORNER (at corner 8,8) plus two free TERMINALS (8,7 and 7,8); a separate
  // T-cross gives a JUNCTION (degree-3 at corner 4,9) plus three more terminals. These are all bare
  // `{blocksMovement}` edges, i.e. UNGRADED low walls — the `wall-low` class.
  const wallEdges: [ReturnType<typeof squareCell>, ReturnType<typeof squareCell>][] = [
    [squareCell(7, 7), squareCell(8, 7)], // L arm → corner (8,8) + terminal (8,7)
    [squareCell(7, 7), squareCell(7, 8)], // L arm → corner (8,8) + terminal (7,8)
    [squareCell(3, 8), squareCell(4, 8)], // T arm → junction (4,9) + terminal (4,8)
    [squareCell(3, 9), squareCell(4, 9)], // T arm → junction (4,9) + terminal (4,10)
    [squareCell(4, 8), squareCell(4, 9)], // T stem → junction (4,9) + terminal (5,9)
  ];
  for (const [a, b] of wallEdges) {
    s = unwrap(applyEncounter(s, { type: "set_edge", actorId: "gm", a, b, edge: { blocksMovement: true } })).state;
  }

  // **The wall comparison strip** — four parallel vertical runs across the empty top-left rows, one
  // per `edgeTreatment` class, so the screenshot puts full-vs-low AND the three low-wall cover grades
  // side by side at board scale. The grades drew PIXEL-IDENTICALLY until `terrain-legibility` Phase
  // 3b (`CAPABILITIES.md`'s own named gap), so this strip is the artifact that shows whether the new
  // dotted/dashed/solid ordering actually reads — the developer's owed eyeball.
  //
  // Each run is TWO cells long on purpose: a wall-vertex node is capped at every free END, and on a
  // single 40px segment the two caps eat most of the stroke, leaving too little line for a dash
  // pattern to be judged. A straight two-segment run has a degree-2 COLLINEAR middle vertex, which
  // `wallNodes` deliberately does not node, so the middle 40px is clean stroke.
  const wallStrip: { x: number; edge: EdgeTerrain }[] = [
    // A FULL wall: the browser's own full-height shape (`combatAuthoring.ts`'s `edgeFlagsFor`).
    { x: 0, edge: { blocksMovement: true, blocksSight: true, blocksFlight: true } },
    { x: 2, edge: { blocksMovement: true } }, // low, ungraded → dotted
    { x: 4, edge: { blocksMovement: true, cover: "soft" } }, // → dashed
    { x: 6, edge: { blocksMovement: true, cover: "hard" } }, // → solid
  ];
  for (const { x, edge } of wallStrip) {
    for (const y of [0, 1]) {
      s = unwrap(applyEncounter(s, { type: "set_edge", actorId: "gm", a: squareCell(x, y), b: squareCell(x + 1, y), edge })).state;
    }
  }

  // An authored room: an L of two rects in the open top-right area, so
  // the render-proof exercises the glowing floor (drawn UNDER terrain/walls/tokens) + the `N□ · V m³`
  // label (8 distinct floor cells × 27 m³ = 216 m³). Stored via the real `set_room` command so the
  // seed drives the same model path the authoring tool does.
  s = unwrap(
    applyEncounter(s, {
      type: "set_room",
      actorId: "gm",
      room: {
        id: "r1",
        name: "ROOM 1",
        rects: [
          { x: 8, y: 0, w: 3, h: 2 },
          { x: 8, y: 2, w: 2, h: 1 },
        ],
      },
    }),
  ).state;

  // One placed mech token (friend hexagon, via the real spawn adapter).
  const d = deployMech({ actorId: "gm", pilot: everestPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "c1", to: { grid: "square", x: 5, y: 5 } })).state;
  // A foe (npc → triangle) and two neutrals (object + deployable → diamond) so the render-proof
  // exercises every silhouette, not just the friend hexagon.
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: bareCombatant({ id: "c2", kind: "npc", name: "Hostile", x: 9, y: 5 }) })).state;
  // The Crate carries a REAL `objectProfile`, so it is an actual obstacle carrier rather than a bare
  // silhouette — hard cover you can't walk through, the ordinary shape of a crate on a battle map.
  // The TILE case below reads it as an object carrier, which a profile-less token would not be.
  s = unwrap(
    applyEncounter(s, {
      type: "add_combatant",
      actorId: "gm",
      combatant: bareCombatant({ id: "c3", kind: "object", name: "Crate", x: 6, y: 9, objectProfile: { cover: "hard", blocksMovement: true } }),
    }),
  ).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: bareCombatant({ id: "c4", kind: "deployable", name: "Turret", x: 9, y: 9 }) })).state;
  // A DESTROYED object, right beside the live "Crate" (c3) — same cell-neighborhood as a live
  // neutral diamond so the screenshot reads as a direct visual contrast: duller rubble accent, no
  // glow, dimmed, `×` glyph instead of `O`.
  s = unwrap(
    applyEncounter(s, {
      type: "add_combatant",
      actorId: "gm",
      combatant: bareCombatant({ id: "c5", kind: "object", name: "Wrecked Wall", x: 7, y: 10, destroyed: true }),
    }),
  ).state;

  // **The fourth carrier: a standing area-effect cloud.** Seeded onto the state DIRECTLY rather than
  // through a command, because there is no plain `AreaEffect` command to drive — a cloud is created
  // by a resolution step (`applyResolved.ts`, a thrown Smoke Grenade), and staging a full throw here
  // would validate the effects engine rather than the render this flow exists to pin. Same reasoning
  // as `bareCombatant` above, which seeds a terminal `Destroyed` state directly for the same reason.
  // It sits clear of every token so the blurred grey wash reads against the deck, not against a
  // silhouette.
  //
  // **(10,10) is load-bearing, not arbitrary: a size-1 disk covers its whole 3x3 neighbourhood, and
  // the TILE case's bare-cell control is (11,6).** The first placement here was (10,7), whose disk
  // reached (11,6) and turned that control's "no carriers at all" into one carrier — a red no unit
  // test could see, because the assertion lives only in the browser flow. If you move this cloud,
  // keep its neighbourhood clear of (11,6), or move the control and say why there.
  const cloud: AreaEffect = {
    id: "cloud-1",
    origin: squareCell(10, 10),
    shape: "disk",
    size: 1,
    grants: "soft_cover",
    source: "c1",
    expiry: { kind: "turn", edge: "end", who: "source" },
    appliedTurn: 1,
  };
  return { ...s, areaEffects: { [cloud.id]: cloud } };
}

describe.skipIf(chrome === null)("COMBAT.app holo grid surface + cell treatments (Phases 1+3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the terrain art renders every tile, custom cell, wall class, room, cloud and token in PLAY and EDIT", async () => {
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 2200, height: 1000 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

      // PLAY is the default desktop — screenshot the board (no tool window opened, so the surface is clear).
      // The round header's round readout renders in PLAY only, so waiting on it proves PLAY mounted.
      await roundReadout(page).waitFor({ timeout: 8000 });
      // The terrain layer paints its chunks asynchronously: wait until every chunk is on screen.
      await page.waitForFunction(() => window.__combatBoardDebug !== undefined, undefined, { timeout: 8000 });
      await page.waitForFunction(() => { const b = window.__combatBoardDebug!.getTerrainBuild(); return b.chunks > 0 && !b.busy; }, undefined, { timeout: 30000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: HOLO_PLAY_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[combat-holo-surface] PLAY screenshot → ${HOLO_PLAY_SHOT}`);

      // Flip to EDIT — the holo surface must render here too (the look matters in both desktops).
      await setBoardMode(page, "edit");
      await page.locator('.combat-tool-rail [data-tool-id="wall"]').waitFor({ timeout: 10000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: HOLO_EDIT_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[combat-holo-surface] EDIT screenshot → ${HOLO_EDIT_SHOT}`);

      // The canvas surface is present in both modes (a sanity assertion; the visual read is the screenshots).
      expect(await page.locator(".combat-stage-wrap").count()).toBe(1);
    } finally {
      await page.close();
    }
  }, 30000);

  test("the Map key's legend lists the tiles and walls this board draws, each tile with its painted swatch", async () => {
    const page = await stack.browser.newPage();
    try {
      await page.setViewportSize({ width: 2200, height: 1000 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      // PLAY is the default desktop, and PLAY is the mode the legend is FOR — a GM reading the board
      // mid-encounter. Opening it here also proves the toggle is outside the EDIT gate.
      await roundReadout(page).waitFor({ timeout: 8000 });
      await openMapKey(page);
      await page.locator("[data-legend-tile]").first().waitFor({ timeout: 8000 });

      // Since `terrain-tile-art` 5.3 the key lists TILES: every catalogue tile in catalogue order,
      // then the custom cells — the seed carries eleven distinct property sets (pit, block, hard,
      // soft, sight, difficult, the four hazard types, soft + difficult), so eleven custom rows, one
      // per set, never one per cell.
      const tiles = await page.locator("[data-legend-tile]").evaluateAll((els) => els.map((el) => el.getAttribute("data-legend-tile")));
      expect(tiles).toEqual([...CATALOGUE, ...Array.from({ length: 11 }, () => "custom")]);
      // Each tile row shows the painter's own swatch, and it actually decoded — the whole point of
      // 5.2, and the half a DOM-less component test cannot see.
      const swatch = await waitForImgDecoded(page, "[data-legend-tile] .cw-legend-swatch img", { timeoutMs: 15000 });
      expect(swatch.naturalWidth).toBeGreaterThan(0);
      // Every row's swatch is painted, the last one included (the list scrolls; images still load).
      await page.waitForFunction((n) => document.querySelectorAll("[data-legend-tile] .cw-legend-swatch img").length === n, CATALOGUE.length + 11, { timeout: 20000 });

      // Then the non-tile carriers, presence-driven: all four wall classes, the object, the cloud.
      const listed = await page.locator("[data-legend-class]").evaluateAll((els) => els.map((el) => el.getAttribute("data-legend-class")));
      expect(listed).toEqual(["wall-full", "wall-low", "wall-low-soft", "wall-low-hard", "object", "area"]);
      // The per-mark rows are gone with the marks.
      expect(await page.locator('[data-legend-class="hard"], [data-legend-class="dangerous"], [data-legend-class="open"]').count()).toBe(0);

      // The wording reaches the screen, and it is the RIGHT wording: cover is Difficulty, never a
      // flat modifier (this assertion once carried "−2 to attacks" itself; see git history).
      await page.getByText(/\+2 Difficulty/).first().waitFor({ timeout: 8000 });
      expect(await page.getByText(/[−-]2 to attacks/).count()).toBe(0);

      await page.screenshot({ path: HOLO_LEGEND_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[combat-holo-surface] LEGEND screenshot → ${HOLO_LEGEND_SHOT}`);
    } finally {
      await page.close();
    }
  }, 30000);

  test("the Map key's tile populates from a real hover — and reports the difficulty the board does not draw", async () => {
    const page = await stack.browser.newPage();
    try {
      // WIDE (2400px): the Map key docks at the stage's bottom right (`MapKeyPanel.tsx`), which at
      // 1440 sat over the board's right half, where the hovered cells below are. At 2400 the centred
      // board is clear of it.
      await page.setViewportSize({ width: 2400, height: 1000 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
      await roundReadout(page).waitFor({ timeout: 8000 });
      // PLAY, like the legend case: it is the mode the pane is for, and opening it here also proves
      // the toggle is outside the EDIT gate.
      await openMapKey(page);
      await page.locator(".cw-tile").waitFor({ timeout: 8000 });

      // Nothing hovered yet — the pane says so rather than rendering an empty shell. This is the
      // positive control that makes the populated assertions below mean something: it establishes
      // that the rows appear BECAUSE of the hover, not because they were always there.
      expect(await page.locator("[data-tile-channel]").count()).toBe(0);

      // Let the board finish its first ResizeObserver measure + centre, or `getCellScreenPos` reads a
      // transform that is about to change under us.
      await page.waitForTimeout(300);
      const at = async (key: string) => {
        const p = await page.evaluate((k) => window.__combatBoardDebug?.getCellScreenPos(k) ?? null, key);
        if (!p) throw new Error(`no screen position for cell ${key} — is the board mounted?`);
        return p;
      };
      const canvas = await page.locator(".combat-stage-wrap canvas").boundingBox();
      if (!canvas) throw new Error("no canvas bounding box");
      // `getCellScreenPos` is CANVAS-relative (it is `world.toGlobal`, i.e. the view transform
      // applied); the mouse wants PAGE coordinates, so the canvas origin is added here rather than
      // inside the accessor — the same split `getTokenScreenPos`' consumers use.
      // The Map key docks over the stage's bottom right, so a target cell could sit UNDER it — and an
      // occluded hover fails as a bare `waitFor` timeout that names the cell, not the cause. Checking
      // it here turns that into a sentence.
      const paneBox = await mapKey(page).boundingBox();
      const hover = async (key: string) => {
        const p = await at(key);
        const px = canvas.x + p.x;
        const py = canvas.y + p.y;
        if (paneBox && px >= paneBox.x && px <= paneBox.x + paneBox.width && py >= paneBox.y && py <= paneBox.y + paneBox.height) {
          throw new Error(`cell ${key} renders UNDER the Map key — pick a cell clear of the panel`);
        }
        await page.mouse.move(px, py);
      };

      // (7,3) is the cover+difficult cell — the square that carried this project's headline defect,
      // and the whole reason this case exists.
      await hover("7,3");
      await page.locator('[data-tile-key="7,3"]').waitFor({ timeout: 8000 });

      // The authored register: all four channels, always, in pane order.
      const channels = await page
        .locator("[data-tile-channel]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-tile-channel")));
      expect(channels).toEqual(["floor", "cover", "sight", "hazard"]);

      // **Both facts, proven in a real browser.** This cell is soft cover AND difficult; the pane
      // reports both, as it did even while the board was still flattening it to the hatch alone.
      // Reading the two channel values is what makes this more than a re-run of the unit test — it
      // proves the fold reached the screen through the real hover path, the real window, and the
      // real renderer's own state.
      const valueOf = (ch: string) => page.locator(`[data-tile-channel="${ch}"] .cw-tile-ch-value`).innerText();
      expect((await valueOf("cover")).trim()).toBe("Soft");
      expect((await valueOf("floor")).trim()).toBe("Difficult (costs 2)");

      // With nothing armed there is no resolved register (D6) — asserted inside a window that is
      // provably populated, so the absence is meaningful rather than hollow.
      expect(await page.locator('[data-tile-region="resolved"]').count()).toBe(0);
      expect(await page.locator('[data-tile-region="authored"]').count()).toBe(1);

      // Move to a DIFFERENT cell and the pane follows. (6,7) is dangerous on open ground, so this
      // also proves the hazard channel names the damage type IN WORDS. The board marks the type with
      // a glyph inside the rim since Phase 3b, but only for the four Core p.62 names — the pane is
      // what reads a stored type the board has no mark for (a pre-2026-08-31 `heat` cell, a
      // CLI-written `variable`), so it stays the surface of record for "which hazard is this".
      await hover("6,7");
      await page.locator('[data-tile-key="6,7"]').waitFor({ timeout: 8000 });
      expect((await valueOf("hazard")).trim()).toMatch(/^Dangerous \(/);
      expect((await valueOf("cover")).trim()).toBe("None");

      // A carrier, not a channel: (6,9) holds the "Crate" object. Presence-driven, so it appears
      // here and nowhere else.
      await hover("6,9");
      await page.locator('[data-tile-key="6,9"]').waitFor({ timeout: 8000 });
      expect(await page.locator('[data-tile-carrier="object"]').count()).toBe(1);

      // …and an empty cell earns no carriers at all, while still answering all four questions.
      // (11,6) is deliberately far right: empty of terrain, outside ROOM 1's rects, and clear of
      // every token and wall, so "no carriers" is a real absence rather than a mis-aimed hover.
      await hover("11,6");
      await page.locator('[data-tile-key="11,6"]').waitFor({ timeout: 8000 });
      expect(await page.locator("[data-tile-carrier]").count()).toBe(0);
      expect(await page.locator("[data-tile-channel]").count()).toBe(4);

      await page.screenshot({ path: HOLO_TILE_SHOT, fullPage: false });
      // eslint-disable-next-line no-console
      console.log(`[combat-holo-surface] TILE screenshot → ${HOLO_TILE_SHOT}`);
    } finally {
      await page.close();
    }
  }, 30000);
});
