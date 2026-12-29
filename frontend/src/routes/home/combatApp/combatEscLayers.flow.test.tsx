/**
 * **COMBAT.app's one Esc route, composed** (`decisions/0189`, `board-modes-and-esc` Phase 2): the
 * real `useCombatKeyboard` root listener over the real `useEscLayers` registry, with real
 * `CombatWindow`s from `useCombatWindows` and an armed-aim entry registered exactly as `CombatApp`
 * registers it. `escLayers.test.ts` proves the pure ordering; this file proves the wiring that feeds
 * it: a window raises within layer 5 when it comes to the front by keyboard focus or a reopen, the
 * aim sits above every window whenever it was armed, and an Esc typed into a field never reaches
 * the registry.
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
import { faSquare } from "@fortawesome/free-solid-svg-icons";
import type { Root } from "react-dom/client";
import type { CombatWindowSpec } from "../../../lib/encounter/windows";

const { act, useCallback, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useCombatWindows } = await import("../../../lib/encounter/windows");
const { useEscEntry, useEscLayers } = await import("../../../lib/encounter/escLayers");
const { CombatWindow } = await import("./CombatWindow");
const { useCombatKeyboard } = await import("./useCombatKeyboard");

const spec = (id: string): CombatWindowSpec => ({ id, defaultPos: { x: 0, y: 0 }, defaultSize: { w: 400, h: 300 } });
const A = spec("esc-test-a");
const B = spec("esc-test-b");

/** Reaches into the mounted harness, so a test can open windows and arm the aim the way the app does. */
let driver!: { open: (s: CombatWindowSpec) => void; arm: () => void; select: (id: string) => void };
let readSelected!: () => string | null;
let readArmed!: () => boolean;

function Harness() {
  const windows = useCombatWindows("play");
  const esc = useEscLayers();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const noop = useCallback(() => {}, []);
  useEscEntry(esc, { layer: "armed", id: "armed-action", active: armed, onDismiss: () => setArmed(false) });
  useCombatKeyboard({ esc, selectedId, setSelectedId, setBrush: noop, setTool: noop, pickBrush: noop });
  driver = { open: windows.open, arm: () => setArmed(true), select: setSelectedId };
  readSelected = () => selectedId;
  readArmed = () => armed;
  return (
    <>
      {[A, B].map((s) => (
        <CombatWindow key={s.id} windows={windows} esc={esc} spec={s} glyph={faSquare} title={s.id}>
          <button type="button" data-testid={`${s.id}-button`}>
            focus me
          </button>
          <input data-testid={`${s.id}-input`} />
        </CombatWindow>
      ))}
    </>
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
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

const openIds = (): string[] => Array.from(container.querySelectorAll("[data-gms-window]")).map((el) => el.getAttribute("data-gms-window") ?? "");
const el = (testId: string): HTMLElement => {
  const found = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!found) throw new Error(`no ${testId}`);
  return found;
};
const esc = (target: EventTarget = document.body) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });

describe("the Esc route walks the layers, one thing per press", () => {
  test("the tracker's Phase 2 walk: a keyboard-focused window closes before the one opened after it", () => {
    act(() => {
      driver.select("unit-1");
      driver.open(A);
    });
    act(() => driver.arm());
    act(() => driver.open(B));
    // Keyboard focus inside A (no mousedown) brings it to the front, and so to the top of layer 5.
    act(() => el(`${A.id}-button`).focus());

    esc();
    expect(readArmed()).toBe(false);
    expect(openIds().sort()).toEqual([A.id, B.id].sort());
    esc();
    expect(openIds()).toEqual([B.id]);
    esc();
    expect(openIds()).toEqual([]);
    expect(readSelected()).toBe("unit-1");
    esc();
    expect(readSelected()).toBeNull();
  });

  test("an aim armed before a window opened still disarms first", () => {
    act(() => driver.arm());
    act(() => driver.open(A));
    esc();
    expect(readArmed()).toBe(false);
    expect(openIds()).toEqual([A.id]);
  });

  test("reopening an open window raises it within layer 5", () => {
    act(() => driver.open(A));
    act(() => driver.open(B));
    act(() => driver.open(A));
    esc();
    expect(openIds()).toEqual([B.id]);
  });
});

describe("layer 0: an Esc typed into a field stays with the field", () => {
  test("Esc in a window's input dismisses nothing", () => {
    act(() => {
      driver.select("unit-1");
      driver.open(A);
    });
    act(() => driver.arm());
    const input = el(`${A.id}-input`);
    act(() => input.focus());
    esc(input);
    expect(readArmed()).toBe(true);
    expect(openIds()).toEqual([A.id]);
    expect(readSelected()).toBe("unit-1");
  });

  test("a focused checkbox is not text entry, so Esc still walks the layers", () => {
    act(() => driver.open(A));
    const box = document.createElement("input");
    box.type = "checkbox";
    el(`${A.id}-button`).after(box);
    esc(box);
    expect(openIds()).toEqual([]);
  });
});
