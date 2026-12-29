/**
 * **Measure on touch** (`useMeasureTouch`, developer 2026-09-28): real `PointerEvent`s on a host
 * element drive the real `useMeasureTool`, as `CombatStage` wires it. Proves: a finger press-drag
 * shows the ruler and the lift dismisses it; a tap, tap shows the second tap's line, frozen for
 * `MEASURE_TOUCH_LINGER_MS`, then nothing; a cancelled pointer dismisses; and a mouse's pointer
 * events, or a touch while Measure is unarmed, measure nothing (the mouse keeps its own path).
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
import { applyEncounter, emptyEncounter, squareCell } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";
import type { MeasureTool } from "../combatApp/useMeasureTool";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useEscLayers } = await import("../../../lib/encounter/escLayers");
const { useMeasureTool } = await import("../combatApp/useMeasureTool");
const { useMeasureTouch } = await import("./useMeasureTouch");
const { MEASURE_TOUCH_LINGER_MS } = await import("../combatApp/measureTool");

const STATE = unwrap(applyEncounter(emptyEncounter("enc", "Arena", "2d-square"), { type: "resize_grid", actorId: "gm", width: 10, height: 10 })).state;
/** 50 screen px per cell. */
const CELL = 50;

let tool!: MeasureTool;
let host!: HTMLDivElement;

function Harness() {
  const esc = useEscLayers();
  tool = useMeasureTool({ esc, state: STATE, overlay: undefined });
  useMeasureTouch({
    host,
    armed: tool.armed,
    endAt: (e) => ({ cell: squareCell(Math.floor(e.clientX / CELL), Math.floor(e.clientY / CELL)) }),
    onPointer: tool.onPointer,
  });
  return null;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  host.remove();
});

afterAll(() => {
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.unregister();
});

/** A pointer event at `cell`'s centre (plus `nudge` px), from a finger unless `pointerType` says otherwise. */
function fire(type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel", cell: [number, number], opts: { pointerType?: string; nudge?: number } = {}) {
  const at = (c: number) => c * CELL + CELL / 2 + (opts.nudge ?? 0);
  const e = new PointerEvent(type, { pointerId: 7, pointerType: opts.pointerType ?? "touch", isPrimary: true, button: 0, clientX: at(cell[0]), clientY: at(cell[1]), bubbles: true, cancelable: true });
  act(() => {
    host.dispatchEvent(e);
  });
  return e;
}
const local = () => tool.debugRef.current.local;
const arm = () => act(() => tool.setArmed(true));

describe("touch measures through pointer events", () => {
  test("a press-drag shows the ruler while the finger is down, and the lift dismisses it", () => {
    arm();
    const down = fire("pointerdown", [1, 1]);
    expect(down.defaultPrevented).toBe(true);
    fire("pointermove", [3, 1]);
    fire("pointermove", [5, 4]);
    expect(local()?.counted.at(-1)).toBe("5,4");
    expect(local()?.distance).toBe(4);
    expect(tool.render).toHaveLength(1);
    fire("pointerup", [5, 4]);
    expect(local()).toBeNull();
    expect(tool.render).toEqual([]);
  });

  test("tap, tap: the second tap's line shows, stays frozen for the linger, then nothing is left", async () => {
    arm();
    fire("pointerdown", [1, 1]);
    fire("pointerup", [1, 1], { nudge: 2 });
    expect(local()?.distance).toBe(0);
    fire("pointerdown", [6, 3]);
    expect(local()?.counted.at(-1)).toBe("6,3");
    expect(local()?.distance).toBe(5);
    fire("pointerup", [6, 3]);
    expect(local()?.distance).toBe(5);
    await act(async () => {
      await new Promise((r) => setTimeout(r, MEASURE_TOUCH_LINGER_MS + 100));
    });
    expect(local()).toBeNull();
    expect(tool.render).toEqual([]);
  });

  test("a cancelled pointer dismisses the ruler", () => {
    arm();
    fire("pointerdown", [1, 1]);
    fire("pointermove", [4, 4]);
    expect(local()).not.toBeNull();
    fire("pointercancel", [4, 4]);
    expect(local()).toBeNull();
  });

  test("a mouse's pointer events and an unarmed touch measure nothing", () => {
    arm();
    const down = fire("pointerdown", [1, 1], { pointerType: "mouse" });
    fire("pointermove", [4, 4], { pointerType: "mouse" });
    expect(down.defaultPrevented).toBe(false);
    expect(local()).toBeNull();
    act(() => tool.setArmed(false));
    fire("pointerdown", [1, 1]);
    fire("pointermove", [4, 4]);
    expect(local()).toBeNull();
  });
});
