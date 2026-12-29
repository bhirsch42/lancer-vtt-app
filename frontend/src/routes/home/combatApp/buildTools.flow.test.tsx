/**
 * The rail's BUILD section (`board-tool-rail` Phase 5), driven as a GM drives it: the real
 * `BoardToolRail` in EDIT over the real `useAuthoringToolbar` state. Tile (T) opens the tile palette
 * beside the rail, a palette click arms the tile brush, the stage's own commit (`tileBoxCommand`,
 * what `useAuthoringGestures` calls on release) turns that armed state into a command, and the real
 * reducer applies it and its inverse (one undo). The ADVANCED fold holds the custom-cell brushes.
 *
 * The on-canvas press itself isn't reachable without a canvas; everything between the button and
 * the reducer is.
 *
 * Same happy-dom module-load-order discipline as `protocolBadge.render.test.tsx`.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { MAP_ASSETS, MAP_ASSET_IDS, applyEncounter, emptyEncounter, gridExtent, squareCell, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import { spawnAsset } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { squareKey } from "@lancer-vtt/space";
import type { AuthoringToolbar } from "./useAuthoringToolbar";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { BoardToolRail } = await import("./BoardToolRail");
const { useAuthoringToolbar } = await import("./useAuthoringToolbar");
const { tileBoxCommand } = await import("../combatAuthoring");
const { objectPlacementCommand } = await import("../objectAuthoring");

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

function board(): EncounterState {
  let s = emptyEncounter("pal", "Palette Deck", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 10 })).state;
  return s;
}

/** The live toolbar, read back out of the mounted harness after every interaction. */
type Live = { toolbar: AuthoringToolbar | null };

function mount(state: EncounterState, dispatch: (c: EncounterCommand) => unknown = () => undefined): Live {
  const live: Live = { toolbar: null };
  function Harness() {
    const t = useAuthoringToolbar();
    live.toolbar = t;
    return createElement(BoardToolRail, {
      mode: "edit",
      disabled: false,
      ctx: {
        drawTool: t.drawTool,
        pickDrawTool: t.pickDrawTool,
        drawColor: t.drawColor,
        setDrawColor: t.setDrawColor,
        penMode: t.penMode,
        terrainArmed: t.brush !== null || t.tool !== "select",
        disarmTerrain: () => {
          t.setBrush(null);
          t.setTool("select");
          t.setEraseMode(false);
        },
        measureArmed: false,
        setMeasureArmed: () => {},
        inspectArmed: false,
        setInspectArmed: () => {},
        build: { toolbar: t, state, actorId: "gm", disabled: false, dispatch },
      },
    });
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(Harness)));
  return live;
}

const railButton = (id: string): HTMLButtonElement => host!.querySelector<HTMLButtonElement>(`[data-tool-id="${id}"] > button`)!;
const panel = () => host!.querySelector(".combat-tool-panel");
/** Mount with the Tile tool pressed, so the palette shows. */
function mountTile(state: EncounterState, dispatch?: (c: EncounterCommand) => unknown): Live {
  const live = mount(state, dispatch);
  click(railButton("tile"));
  return live;
}

const tileButton = (id: string): HTMLButtonElement => {
  const el = host!.querySelector<HTMLButtonElement>(`button[data-tile-id="${id}"]`);
  if (!el) throw new Error(`no palette button for ${id}`);
  return el;
};
const buttonByText = (re: RegExp): HTMLButtonElement | undefined => [...host!.querySelectorAll("button")].find((b) => re.test(b.textContent ?? ""));
const click = (el: HTMLElement) => act(() => el.click());

/**
 * What releasing a one-box gesture from `start` to `end` commits, with the toolbar exactly as the
 * window left it — the same call `useAuthoringGestures.finishBox` makes.
 */
function commitBox(live: Live, state: EncounterState, box: { start: [number, number]; end: [number, number] }) {
  const { start, end } = box;
  const t = live.toolbar!;
  if (!t.brush) throw new Error("no brush armed");
  const ext = gridExtent(state);
  return tileBoxCommand({
    actorId: "gm",
    brush: t.brush,
    tile: t.tile,
    coverGrade: t.coverGrade,
    hazard: t.hazard,
    start: squareCell(...start),
    end: squareCell(...end),
    terrain: state.terrain,
    cols: ext.width,
    rows: ext.height,
  });
}

describe("BUILD Tile: the tile palette", () => {
  test("lists every catalogue tile once, grouped, with its name and property chips", () => {
    mountTile(board());
    const ids = [...host!.querySelectorAll("button[data-tile-id]")].map((b) => b.getAttribute("data-tile-id"));
    expect(ids.length).toBe(25);
    expect(new Set(ids).size).toBe(25);
    expect([...host!.querySelectorAll("[data-tile-group]")].map((g) => g.getAttribute("aria-label"))).toEqual(["Cover", "Difficult ground", "Impassable", "Dangerous"]);

    const chips = (id: string) => [...tileButton(id).querySelectorAll(".cw-palette-chip")].map((c) => c.textContent);
    expect(tileButton("thick-brush").querySelector(".cw-palette-name")?.textContent).toBe("Thick brush");
    expect(chips("thick-brush")).toEqual(["difficult", "soft cover"]);
    expect(chips("lava-field")).toEqual(["difficult", "dangerous: burn"]);
    expect(chips("bulkhead")).toEqual(["impassable", "blocks flight", "blocks sight"]);
    expect(chips("rock-wall")).toEqual(chips("bulkhead"));
    // Same-mechanics pairs read the same, side by side in one group.
    expect(chips("trees")).toEqual(chips("boulders"));
    expect(tileButton("thick-brush").closest("[data-tile-group]")?.getAttribute("data-tile-group")).toBe("difficult");
  });

  test("every tile button carries a swatch frame beside its name", () => {
    // The painted picture needs `OffscreenCanvas`, which this realm lacks, so the frame stays empty
    // here; the picture itself is checked in the browser (`combat-windows.e2e.ts`).
    mountTile(board());
    for (const b of host!.querySelectorAll("button[data-tile-id]")) {
      const swatch = b.querySelector(".cw-palette-swatch");
      expect(swatch?.getAttribute("aria-hidden")).toBe("true");
      expect(swatch?.nextElementSibling?.className).toBe("cw-palette-name");
    }
  });

  test("picking a tile arms the tile brush with it; painting writes { tile } cells; one undo reverts", () => {
    const s0 = board();
    const live = mountTile(s0);
    click(tileButton("mud"));
    expect(live.toolbar!.brush).toBe("tile");
    expect(live.toolbar!.tile).toBe("mud");
    expect(tileButton("mud").getAttribute("aria-pressed")).toBe("true");

    const cmd = commitBox(live, s0, { start: [2, 2], end: [3, 2] });
    expect(cmd?.commands.map((c) => (c.type === "set_terrain" ? c.terrain : null))).toEqual([{ tile: "mud" }, { tile: "mud" }]);
    const fwd = unwrap(applyEncounter(s0, cmd!));
    expect(fwd.state.terrain[squareKey(squareCell(2, 2))]).toEqual({ tile: "mud" });
    expect(unwrap(applyEncounter(fwd.state, fwd.inverse)).state).toEqual(s0);
  });

  test("painting the same tile again toggles it off", () => {
    const s0 = board();
    const live = mountTile(s0);
    click(tileButton("scrub"));
    const painted = unwrap(applyEncounter(s0, commitBox(live, s0, { start: [0, 0], end: [1, 1] })!)).state;
    expect(Object.values(painted.terrain)).toEqual([{ tile: "scrub" }, { tile: "scrub" }, { tile: "scrub" }, { tile: "scrub" }]);
    const cleared = unwrap(applyEncounter(painted, commitBox(live, painted, { start: [0, 0], end: [1, 1] })!)).state;
    expect(cleared.terrain).toEqual({});
  });

  test("the open-ground tile clears a painted cell", () => {
    const s0 = { ...board(), terrain: { [squareKey(squareCell(4, 4))]: { tile: "boulders" as const } } };
    const live = mountTile(s0);
    click(tileButton("open-ground"));
    const cmd = commitBox(live, s0, { start: [4, 4], end: [4, 4] });
    expect(unwrap(applyEncounter(s0, cmd!)).state.terrain).toEqual({});
  });

  test("picking the armed tile again disarms it", () => {
    const live = mountTile(board());
    click(tileButton("minefield"));
    expect(live.toolbar!.brush).toBe("tile");
    click(tileButton("minefield"));
    expect(live.toolbar!.brush).toBe(null);
  });
});

describe("BUILD Tile: the ADVANCED fold", () => {
  test("is collapsed by default; expanding it shows the mechanic brushes, which still write custom cells", () => {
    const s0 = board();
    const live = mountTile(s0);
    const toggle = buttonByText(/Advanced/)!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(buttonByText(/Solid/)).toBeUndefined();

    click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    click(buttonByText(/Difficult$/)!);
    expect(live.toolbar!.brush).toBe("difficult");
    // Arming a mechanic brush leaves no palette tile pressed.
    expect(host!.querySelectorAll('button[data-tile-id][aria-pressed="true"]').length).toBe(0);

    const cmd = commitBox(live, s0, { start: [1, 1], end: [1, 1] });
    expect(cmd?.commands).toEqual([{ type: "set_terrain", actorId: "gm", cell: squareCell(1, 1), terrain: { tile: "custom", properties: { moveCost: 2 } } }]);
    const fwd = unwrap(applyEncounter(s0, cmd!));
    expect(unwrap(applyEncounter(fwd.state, fwd.inverse)).state).toEqual(s0);
  });

  test("a mechanic brush armed from the keyboard opens the Tile panel on the fold; collapsing it returns to the palette's tile", () => {
    const live = mount(board());
    expect(panel()).toBeNull();
    // What the `2` key does (`useCombatKeyboard`): pickBrush("solid") with nothing open.
    act(() => live.toolbar!.pickBrush("solid"));
    expect(panel()?.getAttribute("data-panel-for")).toBe("tile");
    const toggle = buttonByText(/Advanced/)!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(buttonByText(/Solid/)?.getAttribute("aria-pressed")).toBe("true");

    click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(live.toolbar!.brush).toBe("tile");
  });

});

describe("BUILD tools", () => {
  test("Wall, Room and Objects arm their pointer tool and open their options; pressing again returns to Select", () => {
    const live = mount(board());
    for (const id of ["wall", "room", "object"] as const) {
      click(railButton(id));
      expect(live.toolbar!.tool).toBe(id);
      expect(panel()?.getAttribute("data-panel-for")).toBe(id);
    }
    click(railButton("object"));
    expect(live.toolbar!.tool).toBe("select");
    expect(panel()).toBeNull();
  });

  test("Wall's options set the height, and a low wall's cover grade", () => {
    const live = mount(board());
    click(railButton("wall"));
    expect(host!.querySelector('[aria-label="wall cover grade"]')).toBeNull();
    click(host!.querySelector<HTMLButtonElement>('[aria-label="wall height"] button:nth-of-type(2)')!);
    expect(live.toolbar!.wallHeight).toBe("low");
    click(host!.querySelector<HTMLButtonElement>('[aria-label="wall cover grade"] button:nth-of-type(2)')!);
    expect(live.toolbar!.wallCoverGrade).toBe("hard");
  });

  test("T arms the tile brush with the last tile, and a second press disarms it", () => {
    const live = mount(board());
    click(railButton("tile"));
    expect(live.toolbar!.brush).toBe("tile");
    expect(tileButton(live.toolbar!.tile).getAttribute("aria-pressed")).toBe("true");
    click(railButton("tile"));
    expect(live.toolbar!.brush).toBe(null);
    expect(panel()).toBeNull();
  });

  test("X flips the erase direction without disarming the armed tool", () => {
    const live = mount(board());
    click(railButton("wall"));
    click(railButton("erase-direction"));
    expect(live.toolbar!.eraseMode).toBe(true);
    expect(live.toolbar!.tool).toBe("wall");
    expect(railButton("erase-direction").getAttribute("aria-pressed")).toBe("true");
  });

  test("Objects lists the map-asset catalogue; a pick shows only the steppers its asset takes and places spawnAsset's batch", () => {
    const live = mount(board());
    click(railButton("object"));
    const assetChips = [...host!.querySelectorAll<HTMLButtonElement>('[aria-label="map asset"] button')];
    expect(assetChips.map((b) => b.textContent)).toEqual(MAP_ASSET_IDS.map((id) => MAP_ASSETS[id].name));
    const stepper = (label: string) => host!.querySelector(`[aria-label="increase ${label}"]`);

    click(buttonByText(/^Fallen trunk$/)!);
    expect(live.toolbar!.objectPreset).toBe("fallen-trunk");
    expect(live.toolbar!.objectSectionCount).toBe(3);
    expect(stepper("Sections")).not.toBeNull();
    expect(stepper("Armor")).toBeNull();
    click(host!.querySelector<HTMLButtonElement>('[aria-label="object orientation"] button:nth-of-type(2)')!);

    // The plan CombatApp hands the stage, built from the live toolbar, against the CLI's `add --asset` call.
    const t = live.toolbar!;
    const plan = { preset: t.objectPreset, sectionCount: t.objectSectionCount, armor: t.objectArmor, orientation: t.objectOrientation, height: t.objectHeight };
    const browser = unwrap(objectPlacementCommand({ ...plan, actorId: "gm", anchor: squareCell(2, 2), groupId: "log" }));
    expect(browser).toEqual(unwrap(spawnAsset({ assetId: "fallen-trunk", id: "log", axis: "v", sections: 3, actorId: "gm", at: squareCell(2, 2) })).command);

    click(buttonByText(/^Great tree$/)!);
    expect(live.toolbar!.objectPreset).toBe("scale-tree");
    expect(stepper("Sections")).toBeNull();
    expect(stepper("Armor")).toBeNull();
    expect(panel()!.textContent).toContain("Click the board to place a Great tree.");

    click(buttonByText(/^Wall$/)!);
    expect(stepper("Sections")).not.toBeNull();
    expect(stepper("Armor")).not.toBeNull();
  });

  test("the palette closes with its tool when Select is pressed", () => {
    const live = mount(board());
    click(railButton("tile"));
    click(railButton("select"));
    expect(live.toolbar!.brush).toBe(null);
    expect(panel()).toBeNull();
  });
});
