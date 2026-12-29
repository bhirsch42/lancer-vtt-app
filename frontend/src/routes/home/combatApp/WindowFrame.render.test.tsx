/**
 * The **rendered** window open/close under each motion preference (`window-motion-reduced` 1.2).
 * Under `prefers-reduced-motion: reduce` the window's first committed frame is at rest (no fade, no
 * scale) and a close removes it within a few frames; with full motion it still mounts at the
 * "power-on" start (faded, scaled to 0.94) and a close is held for the exit animation.
 *
 * Mirrors `combatApp/TurnBanner.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { faXmark } from "@fortawesome/free-solid-svg-icons";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AnimatePresence } = await import("motion/react");
const { WindowFrame } = await import("./WindowFrame");

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const originalMatchMedia = window.matchMedia;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  window.matchMedia = originalMatchMedia;
});

afterAll(() => {
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.unregister();
});

function emulateReducedMotion(reduce: boolean): void {
  window.matchMedia = ((q: string) => ({ matches: reduce && q.includes("reduce"), media: q })) as unknown as typeof window.matchMedia;
}

function render(open: boolean): void {
  const win = open
    ? createElement(
        WindowFrame,
        { key: "w", glyph: faXmark, title: "TEST.app", pos: { x: 0, y: 0 }, onPos: () => {}, size: { w: 400, h: 300 }, onSize: () => {}, z: 1, onFocus: () => {}, onClose: () => {}, windowId: "test", children: "body" },
      )
    : null;
  act(() => root!.render(createElement(AnimatePresence, null, win)));
}

/** Mount the window open, capturing its inline style as of the first commit. */
function mountOpen(): string {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  render(true);
  const el = host.querySelector<HTMLElement>(".gms-window");
  if (!el) throw new Error("the window did not mount");
  return el.getAttribute("style") ?? "";
}

const frames = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("WindowFrame open/close motion", () => {
  test("under reduced motion the first frame is at rest and a close removes the window", async () => {
    emulateReducedMotion(true);
    const style = mountOpen();
    expect(style).toContain("opacity: 1");
    expect(style).not.toContain("scale(");
    render(false);
    await act(() => frames(100));
    // A boolean, not the element: a failing `toBe(null)` on a live node hangs serializing it.
    expect(host!.querySelector(".gms-window") === null).toBe(true);
  });

  test("with full motion it mounts at the power-on start and a close is held for the exit", async () => {
    emulateReducedMotion(false);
    const style = mountOpen();
    expect(style).toContain("opacity: 0");
    expect(style).toContain("scale(0.94)");
    render(false);
    expect(host!.querySelector(".gms-window")).not.toBe(null);
  });
});
