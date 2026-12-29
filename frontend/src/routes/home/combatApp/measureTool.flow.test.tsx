/**
 * **The Measure tool, composed** (`projects/measurement-tool.md` Phase 3): the real
 * `useMeasureTool` over the real `useEscLayers` registry and the real `useCombatKeyboard` root
 * listener, with an armed-aim entry registered as `CombatApp` registers it. The stage's pointer feed
 * is driven through `onPointer`, as `CombatStage` calls it. Proves: the rail ruler's press, drag,
 * pin and new press, its two-Esc walk (ruler, then tool), and that the distance and counted cells are
 * the engine's; hold-M starts on keydown, follows the pointer, ends on keyup, blur or Esc, and never
 * disarms the aim.
 *
 * The containment pair (`REGISTERED_BY_THIS_FILE` + the guarded `afterAll`) is mandatory and pinned
 * by `frontend/src/domRealmContainment.pin.test.ts`; `GmSlots.flow.test.tsx`'s header carries the
 * full mechanism.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { combatantCellRange, combatantRange } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";
import type { MeasureTool } from "./useMeasureTool";
import type { MeasureEnd } from "./measureTool";
import type { WireMeasureEnd } from "@lancer-vtt/shared";
import type { MeasureEvent } from "../../../lib/encounter/remoteEncounterController";

const { act, useCallback, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useEscEntry, useEscLayers } = await import("../../../lib/encounter/escLayers");
const { useCombatKeyboard } = await import("./useCombatKeyboard");
const { useMeasureTool } = await import("./useMeasureTool");
const { measureEndFor } = await import("./measureTool");

function unit(id: string, opts: { x: number; y: number; size?: number }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 30, maxHeat: 8, armor: 0, evasion: 5, edef: 8, speed: 4, size: opts.size ?? 1, attackBonus: 0, saveTarget: 10, weapons: [] },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(opts.x, opts.y),
  };
}

/** The tracker's counting example, shifted one cell: a Size-2 Barbarossa over 3..4 × 4..5 and a Ronin at 8,9. */
function field(): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 14 })).state;
  for (const c of [unit("barb", { x: 3, y: 4, size: 2 }), unit("ronin", { x: 8, y: 9 })]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}
const STATE = field();

const cell = (x: number, y: number): MeasureEnd => ({ cell: squareCell(x, y) });

let tool!: MeasureTool;
let aimArmed!: () => boolean;
let armAim!: () => void;
/** What the hook streamed to the room, in order. */
let sent: ({ from: WireMeasureEnd; to: WireMeasureEnd } | null)[] = [];
let setRemote!: (r: MeasureEvent[]) => void;

function Harness() {
  const esc = useEscLayers();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [aim, setAim] = useState(false);
  const [remote, setRemoteState] = useState<MeasureEvent[]>([]);
  setRemote = setRemoteState;
  const noop = useCallback(() => {}, []);
  useEscEntry(esc, { layer: "armed", id: "armed-action", active: aim, onDismiss: () => setAim(false) });
  const { holdMeasureRef } = useCombatKeyboard({ esc, selectedId, setSelectedId, setBrush: noop, setTool: noop, pickBrush: noop });
  const send = useCallback((m: { from: WireMeasureEnd; to: WireMeasureEnd } | null) => void sent.push(m), []);
  tool = useMeasureTool({ esc, state: STATE, overlay: undefined, send, remote, nameOf: (slot) => `name:${slot}` });
  holdMeasureRef.current = { start: tool.startHold, end: tool.endHold };
  aimArmed = () => aim;
  armAim = () => setAim(true);
  return <input data-testid="field" />;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  sent = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

afterAll(() => {
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.unregister();
});

const key = (type: "keydown" | "keyup", k: string, opts: { repeat?: boolean; target?: EventTarget } = {}) =>
  act(() => {
    (opts.target ?? document.body).dispatchEvent(new KeyboardEvent(type, { key: k, repeat: opts.repeat ?? false, bubbles: true, cancelable: true }));
  });
const pointer = (phase: "press" | "move", end: MeasureEnd) => act(() => tool.onPointer(phase === "press" ? { phase, end } : { phase, end }));
const release = (dragged: boolean) => act(() => tool.onPointer({ phase: "release", dragged }));
const local = () => tool.debugRef.current.local;

describe("the rail ruler (developer, 2026-09-28: it shows only while a gesture is live)", () => {
  test("press a Size-2 unit and drag: the engine's distance while held; the release dismisses it and nothing is left", () => {
    act(() => tool.setArmed(true));
    pointer("move", { unit: "barb" });
    pointer("press", { unit: "barb" });
    pointer("move", cell(9, 4));
    expect(local()?.distance).toBe(combatantCellRange(STATE, "barb", squareCell(9, 4))!);
    expect(local()?.distance).toBe(5);
    expect(local()?.counted).toEqual(["5,4", "6,4", "7,4", "8,4", "9,4"]);
    expect(tool.render.at(-1)?.footprints).toHaveLength(1);
    expect(tool.render.at(-1)?.label).toBe("5 spaces · line of sight · no cover");
    release(true);
    expect(local()).toBeNull();
    expect(tool.render).toEqual([]);
    // Nothing comes back when the pointer moves on, and the tool stays armed for the next gesture.
    pointer("move", cell(1, 1));
    expect(local()).toBeNull();
    expect(tool.armed).toBe(true);
    expect(sent.at(-1)).toBeNull();
  });

  test("click, move, click: the end follows the pointer; the second click dismisses it and nothing is left", () => {
    act(() => tool.setArmed(true));
    pointer("press", { unit: "barb" });
    release(false);
    pointer("move", { unit: "ronin" });
    expect(local()?.distance).toBe(combatantRange(STATE, "barb", "ronin")!);
    expect(local()?.distance).toBe(4);
    expect(local()?.counted).toHaveLength(4);
    expect(tool.render.at(-1)?.footprints).toHaveLength(2);
    pointer("move", cell(2, 4));
    expect(local()?.to).toEqual(cell(2, 4));
    pointer("press", cell(2, 4));
    expect(local()).toBeNull();
    release(false);
    pointer("move", cell(6, 6));
    expect(local()).toBeNull();
    expect(tool.render).toEqual([]);
  });

  test("Esc dismisses a live ruler with the tool still armed; Esc again disarms", () => {
    act(() => tool.setArmed(true));
    pointer("press", cell(0, 0));
    release(false);
    pointer("move", cell(2, 0));
    expect(local()?.distance).toBe(2);
    key("keydown", "Escape");
    expect(local()).toBeNull();
    expect(tool.armed).toBe(true);
    key("keydown", "Escape");
    expect(tool.armed).toBe(false);
  });

  test("switching tools (disarming) dismisses a live ruler", () => {
    act(() => tool.setArmed(true));
    pointer("press", cell(0, 0));
    pointer("move", cell(3, 3));
    expect(local()).not.toBeNull();
    act(() => tool.setArmed(false));
    expect(local()).toBeNull();
  });
});

describe("a Size-2 unit under the pointer (developer, 2026-09-28)", () => {
  // Barbarossa covers 3..4 × 4..5. Each footprint cell the pointer is on is the ruler's end, not the
  // footprint's nearest cell; the readout still names the engine's range to the unit.
  const barbCells = [squareCell(3, 4), squareCell(4, 4), squareCell(3, 5), squareCell(4, 5)];
  for (const at of barbCells) {
    test(`hovering ${at.x},${at.y} ends the ruler on ${at.x},${at.y}`, () => {
      pointer("move", cell(9, 4));
      key("keydown", "m");
      pointer("move", measureEndFor("barb", at));
      const m = local()!;
      expect(m.to).toEqual({ unit: "barb", at });
      expect(m.counted.at(-1)).toBe(`${at.x},${at.y}`);
      expect(m.distance).toBe(9 - at.x);
      expect(m.counted).toHaveLength(m.distance);
      expect(m.range).toBe(combatantCellRange(STATE, "barb", squareCell(9, 4))!);
      expect(tool.render.at(-1)?.footprints).toHaveLength(1);
      const range = m.distance === m.range ? "" : ` · range ${m.range}`;
      expect(tool.render.at(-1)?.label).toBe(`${m.distance} spaces${range} · line of sight · no cover`);
      key("keyup", "m");
    });
  }

  test("a start on a unit anchors on the pressed cell", () => {
    act(() => tool.setArmed(true));
    pointer("press", measureEndFor("barb", squareCell(4, 4)));
    pointer("move", cell(3, 9));
    // From 4,4, not the footprint's nearest cell 3,5.
    expect(local()?.distance).toBe(5);
    expect(local()?.counted.at(-1)).toBe("3,9");
    expect(local()?.range).toBe(4);
  });
});

describe("hold-M", () => {
  test("keydown binds the unit under the pointer, the end follows, keyup clears; the aim stays armed", () => {
    act(() => armAim());
    pointer("move", { unit: "barb" });
    key("keydown", "m");
    expect(local()?.from).toEqual({ unit: "barb" });
    pointer("move", { unit: "ronin" });
    expect(local()?.distance).toBe(4);
    key("keydown", "m", { repeat: true });
    expect(local()?.from).toEqual({ unit: "barb" });
    key("keyup", "m");
    expect(local()).toBeNull();
    expect(aimArmed()).toBe(true);
    expect(tool.armed).toBe(false);
  });

  test("Esc ends the hold (layer 2) before it reaches the aim (layer 3), even an aim armed during the hold", () => {
    pointer("move", cell(2, 2));
    key("keydown", "M");
    act(() => armAim());
    expect(local()).not.toBeNull();
    key("keydown", "Escape");
    expect(local()).toBeNull();
    expect(aimArmed()).toBe(true);
    key("keydown", "Escape");
    expect(aimArmed()).toBe(false);
  });

  test("a window blur ends a hold whose keyup never arrives", () => {
    pointer("move", cell(2, 2));
    key("keydown", "m");
    expect(local()).not.toBeNull();
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(local()).toBeNull();
  });

  test("M typed into a field, or with a modifier, measures nothing", () => {
    pointer("move", cell(2, 2));
    const input = container.querySelector<HTMLInputElement>('[data-testid="field"]')!;
    key("keydown", "m", { target: input });
    expect(local()).toBeNull();
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "m", ctrlKey: true, bubbles: true }));
    });
    expect(local()).toBeNull();
  });

  test("the hold draws over an open rail ruler and gives it back on release", () => {
    act(() => tool.setArmed(true));
    pointer("press", cell(0, 0));
    release(false);
    pointer("move", cell(3, 0));
    key("keydown", "m");
    expect(local()?.from).toEqual(cell(3, 0));
    pointer("move", cell(3, 6));
    expect(local()?.distance).toBe(6);
    key("keyup", "m");
    expect(local()?.from).toEqual(cell(0, 0));
    expect(local()?.distance).toBe(6);
  });
});

describe("shared live (Phase 4)", () => {
  test("the showing ruler streams its ends, the final ends always go, and a clear goes at once", async () => {
    pointer("move", { unit: "barb" });
    key("keydown", "m");
    // Crossing several ends inside one throttle window sends the first at once and the latest after.
    pointer("move", cell(5, 5));
    pointer("move", cell(6, 6));
    pointer("move", { unit: "ronin" });
    expect(sent).toEqual([{ from: { unit: "barb" }, to: { unit: "barb" } }]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    expect(sent.at(-1)).toEqual({ from: { unit: "barb" }, to: { unit: "ronin" } });
    const count = sent.length;
    key("keyup", "m");
    expect(sent).toHaveLength(count + 1);
    expect(sent.at(-1)).toBeNull();
  });

  test("nothing is sent while no ruler shows, and unmounting with a ruler clears it", () => {
    pointer("move", cell(1, 1));
    expect(sent).toEqual([]);
    key("keydown", "m");
    expect(sent).toHaveLength(1);
    act(() => root.unmount());
    expect(sent.at(-1)).toBeNull();
    // afterEach unmounts again; give it a fresh root so that is a no-op.
    root = createRoot(container);
  });

  test("a remote ruler is measured against this viewer's state and drawn in the sender's colour with their name", () => {
    act(() => setRemote([{ by: "pilot-1", from: { unit: "barb" }, to: { unit: "ronin" } }]));
    const r = tool.debugRef.current.remote;
    expect(r).toHaveLength(1);
    expect(r[0]!.by).toBe("pilot-1");
    expect(r[0]!.distance).toBe(combatantRange(STATE, "barb", "ronin")!);
    expect(tool.render).toHaveLength(1);
    expect(tool.render[0]!.by).toBe("pilot-1");
    expect(tool.render[0]!.label).toBe("name:pilot-1 · 4 spaces · line of sight · no cover");
    expect(local()).toBeNull();
    // This viewer's own ruler draws on top, uncoloured.
    pointer("move", cell(0, 0));
    key("keydown", "m");
    expect(tool.render).toHaveLength(2);
    expect(tool.render[1]!.by).toBeUndefined();
  });

  test("a remote end on a unit this viewer cannot see draws nothing", () => {
    act(() => setRemote([{ by: "gm", from: { unit: "hidden-scout" }, to: { cell: { grid: "square", x: 1, y: 1 } } }]));
    expect(tool.debugRef.current.remote).toEqual([]);
    expect(tool.render).toEqual([]);
  });
});
