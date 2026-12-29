/**
 * Component-tier guard for `<TrackBar>`'s direct-set input: **clearing the field must commit
 * nothing.**
 *
 * The input is controlled and commits on every `change`, and `Number("")` is `0` — so backspacing
 * a value out in order to retype it used to fire a real `set_hp 0` at the authoritative server.
 * Every commit is a broadcast command, so that mid-edit zero lands a phantom "Set HP → 0" line in
 * the shared COMMS feed and a phantom entry on the shared undo stack the GM then has to step back
 * past. Reaching 0 stays available, but only as a deliberate gesture — a typed literal `0`, or the
 * `−` stepper, which disables at 0.
 *
 * The test drives the real component through a real DOM rather than unit-testing the handler,
 * because the bug lives in the *interaction* — what a controlled number input reports mid-edit —
 * not in any function's arithmetic. Both directions are asserted off ONE mounted component: an
 * empty field commits nothing, a typed `"0"` still commits.
 *
 * Follows `RoomInspector.flow.test.tsx`'s registrator idiom verbatim (see its header for why the
 * `isRegistered` ownership guard + matching `afterAll` unregister are mandatory, not decoration).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TrackBar } = await import("./TrackBar");

let host: HTMLDivElement;
let root: Root;
let committed: number[];

beforeEach(() => {
  committed = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

/** Mount one HP bar at 12/12 recording every committed value. */
async function mountHp(): Promise<HTMLInputElement> {
  await act(async () => {
    root.render(
      <TrackBar label="HP" value={12} max={12} tone="hp" disabled={false} onSet={(n) => committed.push(n)} />,
    );
  });
  const input = host.querySelector<HTMLInputElement>('input[aria-label="set HP"]');
  if (input === null) throw new Error("TrackBar rendered no direct-set input");
  return input;
}

/**
 * Type `text` into the controlled input the way a real keystroke delivers it.
 *
 * The value goes through the **prototype's native setter**, not `input.value = …`: React installs
 * its own value tracker on the element, and a direct assignment updates that tracker too, so the
 * subsequent event is deduped as "no change" and `onChange` never fires. Calling the prototype
 * setter writes the DOM value while leaving React's tracker stale, which is exactly what a real
 * keystroke looks like to React.
 */
async function type(input: HTMLInputElement, text: string): Promise<void> {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (setValue === undefined) throw new Error("no native HTMLInputElement value setter to drive");
  await act(async () => {
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("<TrackBar> direct-set input", () => {
  test("clearing the field commits NOTHING — an empty box is a mid-edit state, not a zero", async () => {
    const input = await mountHp();
    await type(input, "");
    expect(committed).toEqual([]);
  });

  test("a typed literal 0 still commits — the guard rejects emptiness, not the value zero", async () => {
    const input = await mountHp();
    await type(input, "0");
    expect(committed).toEqual([0]);
  });

  test("backspacing 12 down to nothing and retyping 5 commits only the real values", async () => {
    // The exact gesture that used to emit a phantom zero: "12" → "1" → "" → "5".
    const input = await mountHp();
    await type(input, "1");
    await type(input, "");
    await type(input, "5");
    expect(committed).toEqual([1, 5]);
  });

  test("the − stepper is disabled at 0, so the stepper cannot reach 0 by accident either", async () => {
    await act(async () => {
      root.render(
        <TrackBar label="HP" value={0} max={12} tone="hp" disabled={false} onSet={(n) => committed.push(n)} />,
      );
    });
    const dec = host.querySelector<HTMLButtonElement>('button[aria-label="decrement HP"]');
    expect(dec?.disabled).toBe(true);
  });
});
