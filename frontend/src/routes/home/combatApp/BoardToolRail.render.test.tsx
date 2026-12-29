/**
 * The board tool rail (`board-tool-rail` 3.1-3.2): the registry's keys and modes, and the rail's
 * render: one button per tool, the armed one pressed, and the stroke colour strip shown only beside
 * an armed Line or Draw. Then the retired top bar's controls in their rail sections (`website-shell`
 * 4.3): TABLE's undo/redo, VIEW's toggles and the GM section, which a player's rail never has.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { emptyEncounter, type AnnotationColor } from "@lancer-vtt/domain";
import type { Root } from "react-dom/client";
import type { DrawTool } from "../combatStage/types";
import type { RailContext, RailGm, RailScene, RailTable } from "./BoardToolRail";
import type { ViewContext } from "./viewRows";
import type { BuildContext } from "./BuildTools";
import type { AuthoringToolbar } from "./useAuthoringToolbar";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { BoardToolRail, RAIL_TOOLS, railKeyAction, railKeys, railToolForKey, railToolTip, railToolsFor } = await import("./BoardToolRail");
const { useAuthoringToolbar } = await import("./useAuthoringToolbar");
const { PEN_PREF_KEYS } = await import("./penPrefs");

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

/** A BUILD context with nothing armed; the BUILD tools themselves are driven in `buildTools.flow.test.tsx`. */
const idleBuild = (): BuildContext => ({
  toolbar: { brush: null, tool: "select", eraseMode: false } as AuthoringToolbar,
  state: emptyEncounter("rail", "Rail", "2d-square"),
  actorId: "gm",
  disabled: false,
  dispatch: () => undefined,
});

/** A context over plain variables, recording what the rail asked for. */
function makeCtx(init: { drawTool?: DrawTool; terrainArmed?: boolean; measureArmed?: boolean; inspectArmed?: boolean } = {}) {
  const calls: string[] = [];
  const state = { drawTool: init.drawTool ?? null, drawColor: "green" as AnnotationColor, penMode: "freehand" as "freehand" | "polyline", terrainArmed: init.terrainArmed ?? false, measureArmed: init.measureArmed ?? false, inspectArmed: init.inspectArmed ?? false };
  const ctx = (): RailContext => ({
    drawTool: state.drawTool,
    pickDrawTool: (d) => {
      calls.push(`draw:${d}`);
      state.drawTool = d;
      if (d === "freehand" || d === "polyline") state.penMode = d;
    },
    drawColor: state.drawColor,
    setDrawColor: (c) => {
      calls.push(`color:${c}`);
      state.drawColor = c;
    },
    penMode: state.penMode,
    terrainArmed: state.terrainArmed,
    disarmTerrain: () => {
      calls.push("terrain:off");
      state.terrainArmed = false;
    },
    measureArmed: state.measureArmed,
    setMeasureArmed: (armed) => {
      calls.push(`measure:${armed}`);
      state.measureArmed = armed;
    },
    inspectArmed: state.inspectArmed,
    setInspectArmed: (armed) => {
      calls.push(`inspect:${armed}`);
      state.inspectArmed = armed;
    },
    build: idleBuild(),
  });
  return { ctx, calls, state };
}

function mount(ctx: RailContext, mode: "edit" | "play" = "play") {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(BoardToolRail, { mode, ctx, disabled: false })));
}
const button = (label: string) => host!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const pressed = () => Array.from(host!.querySelectorAll<HTMLButtonElement>(".combat-tool-btn[aria-pressed='true']"), (b) => b.getAttribute("aria-label"));

describe("the rail registry", () => {
  test("Select, Measure, Inspect, Pen and Erase, in both modes, on V, M, I, D and E; EDIT adds BUILD", () => {
    expect(railToolsFor("play").map((t) => `${t.id}:${t.key}`)).toEqual(["select:v", "measure:m", "inspect:i", "pen:d", "erase:e"]);
    expect(railToolsFor("edit").map((t) => `${t.id}:${t.key}`)).toEqual([
      "select:v",
      "measure:m",
      "inspect:i",
      "pen:d",
      "erase:e",
      "wall:6",
      "room:7",
      "object:8",
      "tile:t",
      "erase-direction:x",
    ]);
    expect(railToolForKey("t", "play")).toBeUndefined();
  });

  test("M is a hold key: a key press arms nothing, and the tooltip says hold M", () => {
    expect(railToolForKey("m", "play")).toBeUndefined();
    expect(railToolForKey("M", "edit")).toBeUndefined();
    const measure = RAIL_TOOLS.find((t) => t.id === "measure")!;
    expect(railToolTip(measure)).toEqual({ "data-tip": "Measure", "data-tip-key": "hold M", "data-tip-hint": "measure distance in spaces: press a cell or unit, then drag or click the end", "data-tip-side": "left" });
    expect(railToolTip(RAIL_TOOLS.find((t) => t.id === "pen")!)["data-tip-key"]).toBe("D");
  });

  test("pressing Measure arms it, and pressing it again disarms it", () => {
    const { ctx, state } = makeCtx();
    const measure = RAIL_TOOLS.find((t) => t.id === "measure")!;
    measure.press(ctx());
    expect(state.measureArmed).toBe(true);
    expect(measure.isArmed(ctx())).toBe(true);
    measure.press(ctx());
    expect(state.measureArmed).toBe(false);
  });

  test("I arms Inspect in both modes, and I again puts it down", () => {
    const { ctx, state } = makeCtx();
    expect(railToolForKey("I", "edit")?.id).toBe("inspect");
    railKeyAction("i", "play")!.press(ctx());
    expect(state.inspectArmed).toBe(true);
    expect(RAIL_TOOLS.find((t) => t.id === "inspect")!.isArmed(ctx())).toBe(true);
    railKeyAction("i", "play")!.press(ctx());
    expect(state.inspectArmed).toBe(false);
  });

  test("keys are case-insensitive, and an unbound key arms nothing", () => {
    expect(railToolForKey("L", "play")?.id).toBe("pen");
    expect(railToolForKey("d", "edit")?.id).toBe("pen");
    expect(railToolForKey("q", "play")).toBeUndefined();
  });

  test("every key the rail answers is distinct, extra keys included", () => {
    const keys = railKeys();
    expect(keys).toContain("l");
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("L arms the Pen in Polygon; L again puts it down", () => {
    const { ctx, state } = makeCtx();
    railKeyAction("l", "play")!.press(ctx());
    expect(state.drawTool).toBe("polyline");
    railKeyAction("l", "play")!.press(ctx());
    expect(state.drawTool).toBeNull();
  });

  test("D arms the Pen in its last-used mode, and D again puts it down", () => {
    const { ctx, state } = makeCtx();
    railKeyAction("d", "play")!.press(ctx());
    expect(state.drawTool).toBe("freehand");
    railKeyAction("l", "play")!.press(ctx()); // switch to Polygon while armed
    expect(state.drawTool).toBe("polyline");
    railKeyAction("d", "play")!.press(ctx());
    expect(state.drawTool).toBeNull();
    railKeyAction("d", "play")!.press(ctx());
    expect(state.drawTool).toBe("polyline");
  });

  test("Select disarms Draw, an armed terrain tool, Measure and Inspect", () => {
    const { ctx, calls } = makeCtx({ drawTool: "freehand", terrainArmed: true, measureArmed: true, inspectArmed: true });
    railToolForKey("v", "edit")!.press(ctx());
    expect(calls).toEqual(["draw:null", "terrain:off", "measure:false", "inspect:false"]);
  });
});

describe("the rail's render", () => {
  test("with nothing armed, Select is pressed and no strip shows", () => {
    mount(makeCtx().ctx());
    expect(pressed()).toEqual(["Select"]);
    expect(host!.querySelector(".combat-tool-strip")).toBeNull();
  });

  test("an armed Pen shows its strip: the mode pair with the armed mode pressed, then the colours", () => {
    const { ctx, calls } = makeCtx({ drawTool: "polyline" });
    mount(ctx());
    expect(pressed()).toEqual(["Pen"]);
    const strip = host!.querySelector('[data-tool-id="pen"] .combat-tool-strip');
    expect(strip).not.toBeNull();
    expect(host!.querySelectorAll(".combat-tool-strip").length).toBe(1);
    const modes = Array.from(strip!.querySelectorAll<HTMLButtonElement>("[data-pen-mode]"), (b) => `${b.dataset.penMode}:${b.getAttribute("aria-pressed")}:${b.dataset.tipKey}`);
    expect(modes).toEqual(["freehand:false:D", "polyline:true:L"]);
    act(() => host!.querySelector<HTMLButtonElement>('[data-pen-mode="freehand"]')!.click());
    act(() => host!.querySelector<HTMLButtonElement>('button[aria-label="cyan stroke"]')!.click());
    expect(calls).toEqual(["draw:freehand", "color:cyan"]);
  });

  test("an armed Measure is pressed under Select, with the hold hint on its button", () => {
    mount(makeCtx({ measureArmed: true }).ctx());
    expect(pressed()).toEqual(["Measure"]);
    const ids = Array.from(host!.querySelectorAll(".combat-tool-slot"), (el) => el.getAttribute("data-tool-id"));
    expect(ids.slice(0, 2)).toEqual(["select", "measure"]);
    expect(button("Measure").dataset.tipKey).toBe("hold M");
    expect(button("Measure").title).toBe("");
  });

  test("an armed Inspect is pressed, with I on its button", () => {
    mount(makeCtx({ inspectArmed: true }).ctx());
    expect(pressed()).toEqual(["Inspect"]);
    expect(button("Inspect").dataset.tipKey).toBe("I");
  });

  test("Erase has no strip", () => {
    mount(makeCtx({ drawTool: "eraser" }).ctx());
    expect(pressed()).toEqual(["Erase"]);
    expect(host!.querySelector(".combat-tool-strip")).toBeNull();
  });

  test("a button press goes through the entry", () => {
    const { ctx, state } = makeCtx();
    mount(ctx());
    act(() => button("Pen").click());
    expect(state.drawTool).toBe("freehand");
  });
});

describe("the Pen over the real toolbar state", () => {
  function Harness({ out }: { out: { t: ReturnType<typeof useAuthoringToolbar> | null } }) {
    const t = useAuthoringToolbar();
    out.t = t;
    return null;
  }
  function mountHook() {
    const out: { t: ReturnType<typeof useAuthoringToolbar> | null } = { t: null };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(Harness, { out })));
    const railCtx = (): RailContext => ({ ...makeCtx().ctx(), drawTool: out.t!.drawTool, pickDrawTool: out.t!.pickDrawTool, drawColor: out.t!.drawColor, setDrawColor: out.t!.setDrawColor, penMode: out.t!.penMode });
    return { out, railCtx };
  }

  test("the mode and colour survive a remount (per viewer, in localStorage)", () => {
    localStorage.removeItem(PEN_PREF_KEYS.mode);
    localStorage.removeItem(PEN_PREF_KEYS.color);
    const first = mountHook();
    expect(first.out.t!.penMode).toBe("freehand");
    act(() => railKeyAction("l", "play")!.press(first.railCtx()));
    act(() => first.out.t!.setDrawColor("pink"));
    act(() => railKeyAction("d", "play")!.press(first.railCtx())); // put the Pen down
    expect(first.out.t!.drawTool).toBeNull();
    act(() => root!.unmount());
    host!.remove();

    const second = mountHook();
    expect(second.out.t!.penMode).toBe("polyline");
    expect(second.out.t!.drawColor).toBe("pink");
    act(() => railKeyAction("d", "play")!.press(second.railCtx()));
    expect(second.out.t!.drawTool).toBe("polyline");
  });
});

describe("the top bar's controls in the rail (`website-shell` 4.3)", () => {
  const sections = () => Array.from(host!.querySelectorAll(".combat-tool-section-label"), (el) => el.textContent);
  function table(over: Partial<RailTable> = {}) {
    const calls: string[] = [];
    const t: RailTable = { canUndo: true, canRedo: false, undoLabel: "move Ronin", redoLabel: null, undo: () => calls.push("undo"), redo: () => calls.push("redo"), ...over };
    return { t, calls };
  }
  function view() {
    const on = { grid: false, mapKey: true, terrainMechanics: false };
    const toggle = (k: keyof typeof on) => ({ on: on[k], set: (v: boolean) => (on[k] = v), toggle: () => (on[k] = !on[k]) });
    const v = (): ViewContext => ({ grid: toggle("grid"), mapKey: toggle("mapKey"), terrainMechanics: toggle("terrainMechanics") });
    return { v, on };
  }
  function gm(over: Partial<RailGm> = {}) {
    const calls: string[] = [];
    const g: RailGm = { mode: "play", setMode: (m) => calls.push(`mode:${m}`), ...over };
    return { g, calls };
  }

  function scene(open: RailScene["open"] = null) {
    const calls: string[] = [];
    const sc: RailScene = { open, toggle: (p) => calls.push(`scene:${p}`), body: open ? createElement("p", { className: "probe-body" }, `body of ${open}`) : null };
    return { sc, calls };
  }

  test("the GM's rail: TABLE, VIEW, TOOLS, SCENE, GM in PLAY; BUILD joins before SCENE in EDIT", () => {
    const { ctx } = makeCtx();
    mount({ ...ctx(), table: table().t, view: view().v(), scene: scene().sc, gm: gm().g }, "play");
    expect(sections()).toEqual(["TABLE", "VIEW", "TOOLS", "SCENE", "GM"]);
    act(() => root!.unmount());
    host!.remove();
    mount({ ...ctx(), table: table().t, view: view().v(), scene: scene().sc, gm: gm({ mode: "edit" }).g }, "edit");
    expect(sections()).toEqual(["TABLE", "VIEW", "TOOLS", "BUILD", "SCENE", "GM"]);
  });

  test("SCENE: Units and Map setup toggle their panel, which docks beside the rail with the panel's body", () => {
    const { ctx } = makeCtx();
    const closed = scene();
    mount({ ...ctx(), scene: closed.sc }, "play");
    expect(host!.querySelector(".combat-scene-panel")).toBeNull();
    act(() => button("Units").click());
    act(() => button("Map setup").click());
    expect(closed.calls).toEqual(["scene:units", "scene:map-setup"]);
    act(() => root!.unmount());
    host!.remove();
    const open = scene("units");
    mount({ ...ctx(), scene: open.sc }, "play");
    expect(button("Units").getAttribute("aria-pressed")).toBe("true");
    expect(button("Map setup").getAttribute("aria-pressed")).toBe("false");
    const panel = host!.querySelector<HTMLElement>(".combat-scene-panel")!;
    expect(panel.dataset.scenePanel).toBe("units");
    expect(panel.querySelector(".probe-body")!.textContent).toBe("body of units");
    act(() => button("Close Units").click());
    expect(open.calls).toEqual(["scene:units"]);
  });

  test("a player's rail has TABLE, VIEW and TOOLS, and no GM control", () => {
    const { ctx } = makeCtx();
    mount({ ...ctx(), table: table().t, view: view().v() }, "play");
    expect(sections()).toEqual(["TABLE", "VIEW", "TOOLS"]);
    for (const gmOnly of ["Edit map", "End combat", "Undo commit", "Units", "Map setup"]) expect(button(gmOnly)).toBeNull();
  });

  test("TABLE: undo and redo carry the next command's label, disable when empty, and press through", () => {
    const { ctx } = makeCtx();
    const { t, calls } = table();
    mount({ ...ctx(), table: t }, "play");
    expect(button("Undo move Ronin").disabled).toBe(false);
    expect(button("Redo").disabled).toBe(true);
    act(() => button("Undo move Ronin").click());
    expect(calls).toEqual(["undo"]);
  });

  test("VIEW: G, O and K are toggle buttons in PLAY (G is PLAY-only), pressed while on", () => {
    const { ctx } = makeCtx();
    const { v, on } = view();
    mount({ ...ctx(), view: v() }, "play");
    const rows = Array.from(host!.querySelectorAll<HTMLButtonElement>("[data-view-row]"), (b) => `${b.dataset.viewRow}:${b.getAttribute("aria-pressed")}`);
    expect(rows).toEqual(["grid:false", "terrain-mechanics:false", "map-key:true"]);
    act(() => button("Grid").click());
    expect(on.grid).toBe(true);
    act(() => root!.unmount());
    host!.remove();
    mount({ ...ctx(), view: v() }, "edit");
    expect(button("Grid")).toBeNull();
    expect(button("Map key")).not.toBeNull();
  });

  test("GM: one Edit map toggle, pressed in EDIT, flips the mode; Undo commit and END COMBAT show only when offered", () => {
    const { ctx } = makeCtx();
    const { g, calls } = gm();
    mount({ ...ctx(), gm: g }, "play");
    expect(button("Edit map").getAttribute("aria-pressed")).toBe("false");
    expect(button("Edit map").dataset.tip).toBe("Edit map");
    expect(button("Play")).toBeNull();
    expect(button("End combat")).toBeNull();
    expect(button("Undo commit")).toBeNull();
    act(() => button("Edit map").click());
    expect(calls).toEqual(["mode:edit"]);
    act(() => root!.unmount());
    host!.remove();
    mount({ ...ctx(), gm: { ...g, mode: "edit" } }, "edit");
    expect(button("Edit map").getAttribute("aria-pressed")).toBe("true");
    expect(button("Edit map").dataset.tip).toBe("Done editing");
    expect(button("Edit map").dataset.tipHint).toBe("back to play");
    act(() => button("Edit map").click());
    expect(calls).toEqual(["mode:edit", "mode:play"]);
    act(() => root!.unmount());
    host!.remove();
    mount({ ...ctx(), gm: { ...g, endCombat: () => calls.push("end"), undoCommit: () => calls.push("undo-commit") } }, "play");
    act(() => button("End combat").click());
    act(() => button("Undo commit").click());
    expect(calls).toEqual(["mode:edit", "mode:play", "end", "undo-commit"]);
  });
});
