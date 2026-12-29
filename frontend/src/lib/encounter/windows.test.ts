/**
 * Unit tests for the pure **window-registry model** — the open/close/focus/move/resize
 * transitions behind COMBAT.app's floating windows. The registry is a pure value, so its
 * behaviour is provable here with no React or DOM. The `useCombatWindows` hook is the thin
 * `useState` wrapper around exactly these functions (plus a live-workspace listener for reflow);
 * the drag/resize gestures are covered by `combat-windows.e2e.ts`.
 *
 * `WindowRegistry.geometry` is **%-of-workspace**, not raw px —
 * every pure transition takes a `Viewport` and converts at the px↔% boundary via the SAME codec
 * `windowGeometry.ts` pins (`pctToPx`/`posToPct`/`sizeToPct`/`expandSpec`).
 * These tests assert against the codec's own conversions rather than re-deriving the
 * math, so a codec change can't silently desync the two suites.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { expandSpec, pctToPx, posToPct, pxToPct, sizeToPct, type Viewport } from "../../routes/home/windowGeometry";
import {
  closeWindow,
  combatStorageKey,
  emptyModeRegistries,
  emptyRegistry,
  focusWindow,
  hydrateModeRegistries,
  isOpen,
  moveWindow,
  openWindow,
  resizeWindow,
  setWindowGeometry,
  stableGeometry,
  updateMode,
  zOf,
  type CombatWindowSpec,
  type WindowRegistry,
} from "./windows";

const A: CombatWindowSpec = { id: "a", defaultPos: { x: 10, y: 20 }, defaultSize: { w: 400, h: 300 } };
const B: CombatWindowSpec = { id: "b", defaultPos: { x: 50, y: 60 }, defaultSize: { w: 500, h: 350 } };

// A round viewport (px→% divides cleanly) with no clamp/min-size interference for A/B's
// modest defaults — keeps the arithmetic legible while still exercising the real codec.
const VP: Viewport = { w: 1000, h: 1000 };
const VP2: Viewport = { w: 2000, h: 1500 };

describe("open / isOpen — nothing auto-opens", () => {
  test("the empty registry has nothing open", () => {
    const reg = emptyRegistry();
    expect(reg.order).toEqual([]);
    expect(isOpen(reg, "a")).toBe(false);
  });

  test("opening seeds % geometry from the spec's px default (expandSpec) and marks the window open", () => {
    const reg = openWindow(emptyRegistry(), A, VP);
    expect(isOpen(reg, "a")).toBe(true);
    const expected = expandSpec({ kind: "px", x: A.defaultPos.x, y: A.defaultPos.y, w: A.defaultSize.w, h: A.defaultSize.h }, VP);
    expect(reg.geometry["a"]).toEqual(expected);
    // Concretely: 400/1000 wide, 300/1000 tall, at (10/1000, 20/1000).
    expect(reg.geometry["a"]).toEqual({ x: 0.01, y: 0.02, w: 0.4, h: 0.3 });
  });

  test("reopening is idempotent on the open set (no duplicate id)", () => {
    const reg = openWindow(openWindow(emptyRegistry(), A, VP), A, VP);
    expect(reg.order).toEqual(["a"]);
  });
});

describe("z-order — back-most first, front-most last, [40,60)", () => {
  test("a later-opened window stacks above an earlier one", () => {
    const reg = openWindow(openWindow(emptyRegistry(), A, VP), B, VP);
    expect(reg.order).toEqual(["a", "b"]);
    expect(zOf(reg, "a")).toBe(40);
    expect(zOf(reg, "b")).toBe(41);
  });

  test("focus lifts a back window to the front", () => {
    const reg = focusWindow(openWindow(openWindow(emptyRegistry(), A, VP), B, VP), "a");
    expect(reg.order).toEqual(["b", "a"]);
    expect(zOf(reg, "a")).toBe(41);
    expect(zOf(reg, "b")).toBe(40);
  });

  test("focusing the already-frontmost window is a no-op (same reference)", () => {
    const reg = openWindow(openWindow(emptyRegistry(), A, VP), B, VP);
    expect(focusWindow(reg, "b")).toBe(reg);
  });

  test("opening an already-open back window raises it (open doubles as focus)", () => {
    const reg = openWindow(openWindow(openWindow(emptyRegistry(), A, VP), B, VP), A, VP);
    expect(reg.order).toEqual(["b", "a"]);
  });

  test("zOf is the base 40 for a closed window", () => {
    expect(zOf(emptyRegistry(), "ghost")).toBe(40);
  });
});

describe("close — drops from order, keeps geometry for reopen", () => {
  test("closing removes the window from the open set but retains its geometry", () => {
    const opened = moveWindow({ reg: openWindow(emptyRegistry(), A, VP), id: "a", pos: { x: 99, y: 88 }, vp: VP });
    const closed = closeWindow(opened, "a");
    expect(isOpen(closed, "a")).toBe(false);
    expect(closed.geometry["a"]).toEqual({ x: 0.099, y: 0.088, w: 0.4, h: 0.3 });
  });

  test("reopening a moved-then-closed window restores its last placement (not the spec default)", () => {
    const moved = moveWindow({ reg: openWindow(emptyRegistry(), A, VP), id: "a", pos: { x: 99, y: 88 }, vp: VP });
    const reopened = openWindow(closeWindow(moved, "a"), A, VP);
    expect(reopened.geometry["a"]!.x).toBeCloseTo(0.099);
    expect(reopened.geometry["a"]!.y).toBeCloseTo(0.088);
  });

  test("closing a window that isn't open is a no-op (same reference)", () => {
    const reg = openWindow(emptyRegistry(), A, VP);
    expect(closeWindow(reg, "b")).toBe(reg);
  });
});

describe("move / resize — geometry edits, gated on an existing window, px→% at the boundary", () => {
  test("move updates only the position (converted to % via posToPct)", () => {
    const reg = moveWindow({ reg: openWindow(emptyRegistry(), A, VP), id: "a", pos: { x: 1, y: 2 }, vp: VP });
    expect(reg.geometry["a"]).toEqual({ ...posToPct({ x: 1, y: 2 }, VP), w: 0.4, h: 0.3 });
  });

  test("resize updates only the size (converted to % via sizeToPct)", () => {
    const reg = resizeWindow({ reg: openWindow(emptyRegistry(), A, VP), id: "a", size: { w: 640, h: 480 }, vp: VP });
    expect(reg.geometry["a"]).toEqual({ x: 0.01, y: 0.02, ...sizeToPct({ w: 640, h: 480 }, VP) });
  });

  test("move/resize on a window with no geometry is a no-op (same reference)", () => {
    const reg = emptyRegistry();
    expect(moveWindow({ reg, id: "a", pos: { x: 1, y: 2 }, vp: VP })).toBe(reg);
    expect(resizeWindow({ reg, id: "a", size: { w: 1, h: 2 }, vp: VP })).toBe(reg);
  });
});

describe("setWindowGeometry — pos AND size together, px→% at the boundary (combat-window-snap Phase 1)", () => {
  test("lands both pos and size from one gesture (the west/north-handle resize case)", () => {
    const reg = setWindowGeometry({
      reg: openWindow(emptyRegistry(), A, VP),
      id: "a",
      geo: { pos: { x: 111, y: 222 }, size: { w: 333, h: 444 } },
      vp: VP,
    });
    expect(reg.geometry["a"]).toEqual(pxToPct({ pos: { x: 111, y: 222 }, size: { w: 333, h: 444 } }, VP));
  });

  test("on a window with no geometry is a no-op (same reference)", () => {
    const reg = emptyRegistry();
    expect(setWindowGeometry({ reg, id: "a", geo: { pos: { x: 1, y: 2 }, size: { w: 3, h: 4 } }, vp: VP })).toBe(reg);
  });
});

describe("%↔px round-trip — the stored % survives a px→%→px conversion", () => {
  test("a moved/resized window's derived px matches what was reported in, against the SAME viewport", () => {
    const moved = moveWindow({ reg: openWindow(emptyRegistry(), A, VP), id: "a", pos: { x: 123, y: 45 }, vp: VP });
    const reg = resizeWindow({ reg: moved, id: "a", size: { w: 500, h: 260 }, vp: VP });
    const derived = pctToPx(reg.geometry["a"]!, VP);
    expect(derived.pos).toEqual({ x: 123, y: 45 });
    expect(derived.size).toEqual({ w: 500, h: 260 });
  });

  test("first-open px-spec seeding round-trips: expand to % then back to px reproduces the spec's px rect", () => {
    const reg = openWindow(emptyRegistry(), B, VP);
    const derived = pctToPx(reg.geometry["b"]!, VP);
    expect(derived).toEqual({ pos: B.defaultPos, size: B.defaultSize });
  });
});

describe("reflow — the SAME stored % geometry derives proportionally different px on a changed viewport", () => {
  test("resizing the viewport scales the derived px by the viewport ratio (no store mutation)", () => {
    const reg = openWindow(emptyRegistry(), A, VP);
    const atVp1 = pctToPx(reg.geometry["a"]!, VP);
    const atVp2 = pctToPx(reg.geometry["a"]!, VP2);
    // The % geometry itself never changes across a reflow — only the derived px does.
    expect(reg.geometry["a"]).toEqual({ x: 0.01, y: 0.02, w: 0.4, h: 0.3 });
    // VP2 is 2x wide / 1.5x tall — the derived px scales with it, proportionally, not 1:1 with VP1's.
    expect(atVp2.pos.x).toBeCloseTo(atVp1.pos.x * 2);
    expect(atVp2.pos.y).toBeCloseTo(atVp1.pos.y * 1.5);
    expect(atVp2.size.w).toBeCloseTo(atVp1.size.w * 2);
    expect(atVp2.size.h).toBeCloseTo(atVp1.size.h * 1.5);
    expect(atVp2).not.toEqual(atVp1);
  });
});

describe("per-mode registries — each desktop parks independently (decision 0030)", () => {
  test("the empty per-mode registries have nothing open on either desktop", () => {
    const regs = emptyModeRegistries();
    expect(regs.edit.order).toEqual([]);
    expect(regs.play.order).toEqual([]);
  });

  test("updateMode edits only the named mode, leaving the other referentially untouched", () => {
    const regs = emptyModeRegistries();
    const next = updateMode(regs, "play", (r) => openWindow(r, A, VP));
    expect(isOpen(next.play, "a")).toBe(true);
    expect(isOpen(next.edit, "a")).toBe(false);
    // The parked (untouched) desktop keeps its exact reference — a flip never disturbs it.
    expect(next.edit).toBe(regs.edit);
  });

  test("opening the same id on each desktop yields independent open-state (the both-desktops Log)", () => {
    let regs = updateMode(emptyModeRegistries(), "edit", (r) => openWindow(r, A, VP));
    regs = updateMode(regs, "play", (r) => openWindow(r, A, VP));
    // Both open A; closing A on EDIT leaves PLAY's A open — separate per-mode entries.
    regs = updateMode(regs, "edit", (r) => closeWindow(r, "a"));
    expect(isOpen(regs.edit, "a")).toBe(false);
    expect(isOpen(regs.play, "a")).toBe(true);
  });

  test("a no-op transition returns the same per-mode registries reference", () => {
    const regs = emptyModeRegistries();
    // closeWindow on an absent id is a no-op, so updateMode short-circuits to the same object.
    expect(updateMode(regs, "play", (r) => closeWindow(r, "ghost"))).toBe(regs);
  });
});

/**
 * Per-mode localStorage persistence, STABLE-id windows only — {@link hydrateModeRegistries}
 * (the mount-time seed) and
 * {@link stableGeometry} (the write-side filter `useCombatWindows`' debounced effect calls
 * before `localStorage.setItem`). Bun's test env has no DOM `localStorage`, so a throwaway
 * in-memory `Storage` is installed as the global for the duration (the idiom
 * `selectedPilot.test.ts` already uses — `getItem`/`setItem` is the whole surface these
 * functions touch).
 */
function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

const GEOM_A = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
const GEOM_B = { x: 0.5, y: 0.6, w: 0.1, h: 0.1 };

describe("combatStorageKey — per-mode namespacing (D3)", () => {
  test("each mode gets its own key under the combat: surface", () => {
    expect(combatStorageKey("edit")).toBe("lvtt:windows:combat:edit");
    expect(combatStorageKey("play")).toBe("lvtt:windows:combat:play");
  });
});

describe("stableGeometry — the write-side stable-only filter (D2)", () => {
  test("keeps stable-id entries and drops dynamic inspector:/room-inspector: entries", () => {
    const reg: WindowRegistry = {
      order: [],
      geometry: {
        units: GEOM_A,
        terrain: GEOM_B,
        "inspector:c1": GEOM_A,
        "room-inspector:r1": GEOM_B,
      },
    };
    expect(stableGeometry(reg)).toEqual({ units: GEOM_A, terrain: GEOM_B });
  });

  test("a registry with ONLY dynamic windows serializes to an empty object", () => {
    const reg: WindowRegistry = { order: [], geometry: { "inspector:c1": GEOM_A } };
    expect(stableGeometry(reg)).toEqual({});
  });
});

/**
 * Install a `localStorage` stand-in as the global and return its restore function.
 *
 * **Why not a bare `(globalThis as {…}).localStorage = fake`.** That form throws
 * `TypeError: Attempted to assign to readonly property` the moment any sibling test file in the
 * same process registers a DOM environment (`@happy-dom/global-registrator` defines these globals
 * as accessors). `bun test` runs a whole shard in ONE process, so the bare form is green when the
 * file runs alone and red only once the two files meet — a merge-only failure neither side can see.
 *
 * And restore the captured DESCRIPTOR rather than `delete`ing: a `delete` teardown removes a
 * host-provided `localStorage` from every test that runs afterwards, which converts a contained
 * problem into one that surfaces somewhere else entirely.
 */
function installLocalStorage(value: Storage): () => void {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value, configurable: true, writable: true });
  return () => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else delete (globalThis as Record<string, unknown>).localStorage;
  };
}

describe("hydrateModeRegistries — mount-time seed (D2/D3)", () => {
  let restoreStorage: () => void = () => {};
  beforeEach(() => {
    restoreStorage = installLocalStorage(fakeStorage());
  });
  afterEach(() => {
    restoreStorage();
  });

  test("no stored blob for either mode → all-defaults (empty geometry, nothing open)", () => {
    const regs = hydrateModeRegistries();
    expect(regs.edit).toEqual({ order: [], geometry: {} });
    expect(regs.play).toEqual({ order: [], geometry: {} });
  });

  test("a malformed (unparseable) blob degrades to empty geometry rather than throwing", () => {
    localStorage.setItem(combatStorageKey("edit"), "{not json");
    expect(() => hydrateModeRegistries()).not.toThrow();
    expect(hydrateModeRegistries().edit.geometry).toEqual({});
  });

  test("a valid blob restores each stable window's geometry, with order staying empty (no auto-open)", () => {
    localStorage.setItem(combatStorageKey("edit"), JSON.stringify({ units: GEOM_A, terrain: GEOM_B }));
    const regs = hydrateModeRegistries();
    expect(regs.edit).toEqual({ order: [], geometry: { units: GEOM_A, terrain: GEOM_B } });
  });

  test("a dynamic inspector:/room-inspector: key in the stored blob is dropped on hydrate", () => {
    localStorage.setItem(
      combatStorageKey("edit"),
      JSON.stringify({ units: GEOM_A, "inspector:c1": GEOM_B, "room-inspector:r1": GEOM_B }),
    );
    const regs = hydrateModeRegistries();
    expect(regs.edit.geometry).toEqual({ units: GEOM_A });
  });

  test("a garbage (non-%-geometry) value for a stable key is dropped, not applied", () => {
    localStorage.setItem(combatStorageKey("edit"), JSON.stringify({ units: "not a geometry", terrain: GEOM_B }));
    const regs = hydrateModeRegistries();
    expect(regs.edit.geometry).toEqual({ terrain: GEOM_B });
  });

  test("per-mode key isolation — an EDIT blob never bleeds into PLAY", () => {
    localStorage.setItem(combatStorageKey("edit"), JSON.stringify({ units: GEOM_A }));
    localStorage.setItem(combatStorageKey("play"), JSON.stringify({ units: GEOM_B }));
    const regs = hydrateModeRegistries();
    expect(regs.edit.geometry).toEqual({ units: GEOM_A });
    expect(regs.play.geometry).toEqual({ units: GEOM_B });
  });

  test("PLAY has no persisted geometry when only EDIT ever wrote (the common case, no bleed either direction)", () => {
    localStorage.setItem(combatStorageKey("edit"), JSON.stringify({ units: GEOM_A }));
    const regs = hydrateModeRegistries();
    expect(regs.play.geometry).toEqual({});
  });
});

describe("serialize → hydrate round trip (the real localStorage↔registry wiring, stable-only)", () => {
  let restoreStorage: () => void = () => {};
  beforeEach(() => {
    restoreStorage = installLocalStorage(fakeStorage());
  });
  afterEach(() => {
    restoreStorage();
  });

  test("a mixed stable+dynamic registry round-trips to exactly its stable subset", () => {
    const reg: WindowRegistry = {
      order: ["units", "inspector:c1"],
      geometry: { units: GEOM_A, "inspector:c1": GEOM_B },
    };
    // What `useCombatWindows`' write-back effect does (minus the setTimeout debounce + try/catch).
    localStorage.setItem(combatStorageKey("edit"), JSON.stringify(stableGeometry(reg)));
    const regs = hydrateModeRegistries();
    expect(regs.edit.geometry).toEqual({ units: GEOM_A });
    expect(regs.edit.geometry["inspector:c1"]).toBeUndefined();
  });
});
