/**
 * Component-tier proof for `TileInfoBody` — the TILE window's body.
 *
 * `terrainCellDescription.test.ts` already pins every word this pane says, with no DOM at all. What
 * only a rendered DOM can prove is `terrain-legibility` D5's **structural** claim, which is the one
 * design decision in this pane that is about the reader's eye rather than about the rules:
 *
 * > the authored region never changes shape when the resolved region appears.
 *
 * The argument behind it is that mode-dependent content which rewrites *in place* reads as flicker,
 * while content that arrives in *its own region* reads as additive. That is easy to assert loosely
 * and easy to get wrong quietly — a shared `<ul>`, a conditional wrapper, an early return that swaps
 * one tree for another all still "render both regions" while destroying and rebuilding the authored
 * rows underneath. So this file asserts it the only way that cannot be satisfied by accident: by
 * **node identity**. React preserves a DOM node across a re-render exactly when the element's
 * position and type in the tree are unchanged, so if the same four channel `<li>` nodes come back
 * identical after arming an attack, the authored region provably did not re-mount. (Compared through
 * {@link sameNodes} rather than `toBe` — see its note for why that matters here.)
 *
 * The complementary half is asserted too — the resolved region must genuinely have appeared, or the
 * identity check above is a hollow negative that would pass just as happily against a component that
 * ignores `armed` entirely.
 *
 * Follows `TerrainLegend.flow.test.tsx`'s idiom verbatim — `@happy-dom/global-registrator` with the
 * `isRegistered` ownership guard, `IS_REACT_ACT_ENVIRONMENT`, and react/react-dom as dynamic imports
 * below the type-only ones (react-dom feature-detects `window` at module-load time, so it must load
 * AFTER `GlobalRegistrator.register()` runs).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * **This file MUST hand the process back the way it found it — see the `afterAll` below.**
 *
 * `GlobalRegistrator.register()` is process-global and permanent, and a whole shard is ONE `bun test`
 * process, so an unpaired registration is inherited by every file that runs after it. The damage is
 * cross-realm `Response`, not `WebSocket`: a test that re-serves the backend through `Bun.serve`
 * returns a `Response` resolved off the global, and Bun rejects happy-DOM's as foreign — an error
 * that names the right class and points nowhere near here. This file sits under `lib/`, beside the
 * real-ws integration tests, so containment is load-bearing rather than theoretical. The
 * `REGISTERED_BY_THIS_FILE` ownership guard is equally load-bearing: `unregister()` restores the
 * descriptors captured at register time, so an unguarded unregister would tear down a realm an
 * earlier file may still be using. Enforced by `frontend/src/domRealmContainment.pin.test.ts`.
 */
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Cell, Combatant, EncounterState, WeaponProfile } from "@lancer-vtt/domain";
import type { Root } from "react-dom/client";
import { customTerrainCell } from "@lancer-vtt/domain";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { emptyEncounter, squareCell } = await import("@lancer-vtt/domain");
const { TileInfoBody } = await import("./CombatWindows");

/** A plain Range-10 rifle — no tags, so nothing is exempted and cover reports in full. */
const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function mech(id: string, pos: Cell): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [RIFLE], allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A board carrying one loaded cell at (0,0) plus an attacker two squares away. */
function board(): EncounterState {
  const s = emptyEncounter("enc", "Tile", "2d-square");
  const attacker = mech("kodiak", squareCell(2, 0));
  return {
    ...s,
    terrain: { "0,0": customTerrainCell({ cover: "hard", moveCost: 2, dangerous: true, hazard: "burn" }) },
    combatants: { kodiak: attacker },
    order: ["kodiak"],
  };
}

/** The four channel rows currently in the DOM, as nodes — identity is the subject, not the text. */
const channelNodes = (c: HTMLElement): Element[] => Array.from(c.querySelectorAll("[data-tile-channel]"));

const region = (c: HTMLElement, name: "authored" | "resolved") => c.querySelector(`[data-tile-region="${name}"]`);

/**
 * Positionwise node identity, as a boolean vector.
 *
 * **Never `expect(nodeA).toBe(nodeB)` on DOM nodes here.** bun's matcher serializes both operands on
 * failure, and a happy-DOM element's object graph reaches the window and back — the dump runs for a
 * minute and trips the 5s test timeout, so a genuine regression would surface as a timeout with
 * megabytes of noise instead of the one-line diff it deserves. Comparing identity ourselves and
 * asserting the resulting booleans keeps the failure readable: `[true, false, true, true]` names the
 * row that re-mounted.
 */
const sameNodes = (after: Element[], before: Element[]): boolean[] => before.map((node, i) => after[i] === node);

describe("<TileInfoBody>", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  afterAll(async () => {
    if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
  });

  test("with no cell hovered it says so, rather than rendering an empty shell", () => {
    const state = board();
    act(() => root.render(<TileInfoBody state={state} cell={null} />));
    expect(container.textContent).toContain("Hover a square");
    expect(channelNodes(container)).toHaveLength(0);
  });

  test("a hovered cell renders the authored region and, with nothing armed, no resolved region (D6)", () => {
    const state = board();
    act(() => root.render(<TileInfoBody state={state} cell={squareCell(0, 0)} />));
    expect(region(container, "authored")).not.toBeNull();
    expect(region(container, "resolved")).toBeNull();
    // All four channels, always — a fixed shape the reader learns once.
    expect(channelNodes(container).map((n) => n.getAttribute("data-tile-channel"))).toEqual(["floor", "cover", "sight", "hazard"]);
  });

  test("a channel at its open-ground default still renders a row, marked plain rather than removed", () => {
    // "Cover: None" has to be a real answer. A pane that dropped default rows would change length per
    // tile, and a reader comparing two squares would be re-finding the rows instead of reading them.
    const state = emptyEncounter("enc", "Tile", "2d-square");
    act(() => root.render(<TileInfoBody state={state} cell={squareCell(4, 4)} />));
    const nodes = channelNodes(container);
    expect(nodes).toHaveLength(4);
    expect(nodes.every((n) => n.getAttribute("data-tile-plain") === "true")).toBe(true);
  });

  test("D5: arming an attack ADDS the resolved region without re-mounting the authored one", () => {
    const state = board();
    act(() => root.render(<TileInfoBody state={state} cell={squareCell(0, 0)} armed={null} />));

    // Capture the authored region and its four rows as NODES. React preserves a DOM node across a
    // re-render exactly when its position and type in the tree are unchanged, so re-finding the same
    // objects afterwards is proof the subtree was not destroyed and rebuilt — which is what a shared
    // wrapper, a conditional parent, or an early return that swaps trees would all have done.
    const authoredBefore = region(container, "authored");
    const rowsBefore = channelNodes(container);
    expect(rowsBefore).toHaveLength(4);
    expect(region(container, "resolved")).toBeNull();

    const attacker = state.combatants["kodiak"]!;
    act(() => root.render(<TileInfoBody state={state} cell={squareCell(0, 0)} armed={{ attacker, weapon: RIFLE }} />));

    // The positive half — the resolved region genuinely arrived. Without this the identity check
    // below would pass just as happily against a component that ignores `armed` entirely.
    const resolved = region(container, "resolved");
    expect(resolved).not.toBeNull();
    expect(resolved?.textContent).toContain("Against kodiak, firing Rifle");

    // The structural half — same region node, same four row nodes, same order.
    expect(region(container, "authored") === authoredBefore).toBe(true);
    const rowsAfter = channelNodes(container);
    expect(rowsAfter).toHaveLength(4);
    expect(sameNodes(rowsAfter, rowsBefore)).toEqual([true, true, true, true]);
  });

  test("D5 holds in the other direction too — disarming REMOVES the resolved region and leaves the rest alone", () => {
    // The asymmetric case matters on its own: a GM arms and disarms repeatedly over one hovered tile,
    // and a pane that survives the arm but rebuilds on the disarm flickers just as badly.
    const state = board();
    const attacker = state.combatants["kodiak"]!;
    act(() => root.render(<TileInfoBody state={state} cell={squareCell(0, 0)} armed={{ attacker, weapon: RIFLE }} />));
    const rowsBefore = channelNodes(container);
    expect(region(container, "resolved")).not.toBeNull();

    act(() => root.render(<TileInfoBody state={state} cell={squareCell(0, 0)} armed={null} />));
    expect(region(container, "resolved")).toBeNull();
    expect(sameNodes(channelNodes(container), rowsBefore)).toEqual([true, true, true, true]);
  });

  test("the carrier rows are presence-driven, unlike the channels", () => {
    // The asymmetry is deliberate: a channel is a question every square answers, while a wall or an
    // object is a thing that is either here or is not, and its absence needs no row to say so.
    const state: EncounterState = { ...board(), edges: { "0,0|1,0": { blocksSight: true } } };
    act(() => root.render(<TileInfoBody state={state} cell={squareCell(0, 0)} />));
    expect(container.querySelectorAll("[data-tile-carrier]")).toHaveLength(1);

    act(() => root.render(<TileInfoBody state={state} cell={squareCell(5, 5)} />));
    expect(container.querySelectorAll("[data-tile-carrier]")).toHaveLength(0);
    // …and the channels are still all four, on the tile that earned no carriers at all.
    expect(channelNodes(container)).toHaveLength(4);
  });

  test("a painted tile leads the authored region with its name and one line per property; open ground has no heading", () => {
    const state: EncounterState = { ...board(), terrain: { "0,0": { tile: "thick-brush" }, "1,0": customTerrainCell({ moveCost: 2 }) } };
    act(() => root.render(<TileInfoBody state={state} cell={squareCell(0, 0)} />));
    const authored = region(container, "authored")!;
    // The heading comes before the channel rows.
    expect(authored.firstElementChild?.className).toBe("cw-tile-identity");
    expect(authored.querySelector(".cw-tile-name")?.textContent).toBe("Thick brush");
    expect(Array.from(authored.querySelectorAll("[data-tile-prop]")).map((li) => li.textContent)).toEqual([
      "Difficult terrain: costs 2 spaces of movement to enter.",
      "Soft cover: +1 Difficulty on ranged attacks against a target in it or behind it.",
    ]);

    act(() => root.render(<TileInfoBody state={state} cell={squareCell(1, 0)} />));
    expect(container.querySelector(".cw-tile-name")?.textContent).toBe("Custom terrain");

    act(() => root.render(<TileInfoBody state={state} cell={squareCell(5, 5)} />));
    expect(container.querySelector(".cw-tile-identity")).toBeNull();
    expect(channelNodes(container)).toHaveLength(4);
  });
});
