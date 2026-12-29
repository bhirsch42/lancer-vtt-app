/**
 * Component-tier proof for `TerrainLegendBody` — the LEGEND window's body.
 *
 * `terrainLegend.test.ts` already pins the *contents* (which tiles and walls a board earns, and that
 * absent ones are genuinely absent) with no DOM at all. What only a rendered DOM can prove is the half
 * that lives in this component: that the presence-driven lists reach the screen as rows, each with a
 * swatch frame. The swatch pictures themselves are the terrain painter's (`terrainArt/swatches.ts`);
 * this realm has no `OffscreenCanvas`, so the frames stay empty here and the pictures are checked in
 * the browser (`combat-windows.e2e.ts`).
 *
 * Follows `RoomInspector.flow.test.tsx`/`GmSlots.flow.test.tsx`'s idiom verbatim —
 * `@happy-dom/global-registrator` with the `isRegistered` guard, `IS_REACT_ACT_ENVIRONMENT`, and
 * react/react-dom as dynamic imports below the type-only ones (react-dom feature-detects `window` at
 * module-load time, so it must load AFTER `GlobalRegistrator.register()` runs).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * **This file MUST hand the process back the way it found it — see the `afterAll` below.**
 *
 * `GlobalRegistrator.register()` is process-global and permanent: it `defineProperty`s happy-DOM's
 * versions of ~every DOM global (`Response`, `Request`, `Headers`, `fetch`, `WebSocket`, …) onto
 * `globalThis`, and a whole shard is ONE `bun test` process, so an unpaired registration is inherited
 * by every file that runs after it. The damage is cross-realm `Response`, NOT `WebSocket`: a test
 * that re-serves the backend through `Bun.serve` returns `new Response(...)` resolved off the global,
 * and Bun rejects happy-DOM's as foreign — an error that names the right class, still fails, and
 * points nowhere near here.
 *
 * This file sits under `lib/`, beside the real-ws integration tests, and `TerrainLegend` sorts before
 * `remoteEncounter` in bun's path walk — so containment here is load-bearing, not theoretical. The
 * `REGISTERED_BY_THIS_FILE` ownership guard is equally load-bearing: `unregister()` restores the
 * descriptors captured at register time, so an unguarded unregister would tear down a realm an
 * earlier file may still be using. Enforced by `frontend/src/domRealmContainment.pin.test.ts`.
 */
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { TerrainProperties, EdgeTerrain, EncounterState } from "@lancer-vtt/domain";
import type { Root } from "react-dom/client";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { customTerrainCell, emptyEncounter } = await import("@lancer-vtt/domain");
const { TerrainLegendBody } = await import("./CombatWindows");

function board(layers: { terrain?: Record<string, TerrainProperties>; edges?: Record<string, EdgeTerrain> }): EncounterState {
  const s = emptyEncounter("enc", "Legend", "2d-square");
  return { ...s, // Each fixture cell is a custom cell carrying the flags under test (`decisions/0185`).
    terrain: Object.fromEntries(Object.entries(layers.terrain ?? {}).map(([k, f]) => [k, customTerrainCell(f)])), edges: layers.edges ?? {} };
}

/** Every class the rendered legend is currently listing, in render order. */
const rendered = (container: HTMLElement): string[] =>
  Array.from(container.querySelectorAll("[data-legend-class]")).map((el) => el.getAttribute("data-legend-class") ?? "");

describe("<TerrainLegendBody>", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  function mount(state: EncounterState) {
    act(() => {
      root.render(<TerrainLegendBody state={state} />);
    });
  }

  const tileRows = () => Array.from(container.querySelectorAll("[data-legend-tile]"));

  test("a bare board renders no rows, and says so", () => {
    mount(board({}));
    expect(rendered(container)).toEqual([]);
    expect(tileRows()).toEqual([]);
    expect(container.textContent).toContain("every cell is open ground");
  });

  test("the tiles painted on the map are listed by name, with a swatch, count and chips", () => {
    const state: EncounterState = { ...board({}), terrain: { "0,0": { tile: "boulders" }, "1,0": { tile: "boulders" }, "2,0": customTerrainCell({ moveCost: 2 }) } };
    mount(state);
    expect(tileRows().map((el) => el.getAttribute("data-legend-tile"))).toEqual(["boulders", "custom"]);
    expect(tileRows().map((el) => el.querySelector(".cw-legend-text")?.textContent)).toEqual(["Boulders×2hard cover", "Custom terrain×1difficult"]);
    for (const row of tileRows()) expect(row.querySelector('[role="img"]')?.getAttribute("aria-label")).toMatch(/ swatch$/);
    expect(container.textContent).not.toContain("every cell is open ground");
  });

  test("only the walls, objects and clouds on THIS board reach the screen", () => {
    mount(board({ terrain: { "0,0": { cover: "hard" } }, edges: { "0,0|1,0": { blocksMovement: true } } }));
    expect(rendered(container)).toEqual(["wall-low"]);
    expect(container.textContent).toContain("Low wall");
    for (const absent of ["wall-full", "wall-low-soft", "wall-low-hard", "object", "area"]) {
      expect(container.querySelector(`[data-legend-class="${absent}"]`)).toBeNull();
    }
    // The per-mark rows are gone: a cover cell is a tile row now, not a "Hard cover" mark row.
    expect(container.querySelector('[data-legend-class="hard"]')).toBeNull();
  });

  test("the three low walls each earn their own row with their own copy", () => {
    mount(
      board({
        edges: {
          "0,0|1,0": { blocksMovement: true },
          "0,1|1,1": { blocksMovement: true, cover: "soft" },
          "0,2|1,2": { blocksMovement: true, cover: "hard" },
        },
      }),
    );
    expect(rendered(container)).toEqual(["wall-low", "wall-low-soft", "wall-low-hard"]);
    const details = ["wall-low", "wall-low-soft", "wall-low-hard"].map((id) => container.querySelector(`[data-legend-class="${id}"] .cw-legend-detail`)?.textContent);
    expect(new Set(details).size).toBe(3);
    expect(details[2]).toContain("+2 Difficulty");
  });

  test("the list is driven only by the state prop — a re-render with new terrain re-derives it", () => {
    mount(board({}));
    expect(tileRows()).toEqual([]);
    // No local state, no memo of its own: the same mounted component, handed a board with a pit,
    // lists it. This is what keeps the window honest while the GM paints behind it.
    mount({ ...board({}), terrain: { "0,0": { tile: "chasm" } } });
    expect(tileRows().map((el) => el.getAttribute("data-legend-tile"))).toEqual(["chasm"]);
  });
});

// Hand the process back as we found it — `unregister()` restores the property DESCRIPTORS captured
// at register time, so `Response`/`fetch`/`WebSocket` return to Bun's natives for every file that
// runs after this one. Guarded so only the file that registered may unregister.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
