/**
 * The app-wide tooltip layer (`tooltip.ts`): where a tip goes ({@link placeTip}), and the delegated
 * layer's show/hide rules over a real (happy-dom) document.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();

import { afterAll, afterEach, describe, expect, test } from "bun:test";

const { installTooltips, placeTip, tipAttrs } = await import("./tooltip");

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

const VIEW = { width: 1000, height: 800 };
const TIP = { width: 200, height: 40 };

describe("placeTip", () => {
  test("opens on the asked side, centred along it", () => {
    expect(placeTip({ anchor: { left: 500, top: 100, width: 40, height: 40 }, tip: TIP, viewport: VIEW, side: "bottom" })).toEqual({ left: 420, top: 148, side: "bottom" });
    expect(placeTip({ anchor: { left: 900, top: 300, width: 40, height: 40 }, tip: TIP, viewport: VIEW, side: "left" })).toEqual({ left: 692, top: 300, side: "left" });
  });

  test("flips to the opposite side when the asked side has no room", () => {
    expect(placeTip({ anchor: { left: 500, top: 760, width: 40, height: 30 }, tip: TIP, viewport: VIEW, side: "bottom" }).side).toBe("top");
    expect(placeTip({ anchor: { left: 10, top: 300, width: 40, height: 40 }, tip: TIP, viewport: VIEW, side: "left" }).side).toBe("right");
  });

  test("slides along its side to stay inside the viewport", () => {
    const at = placeTip({ anchor: { left: 960, top: 100, width: 36, height: 36 }, tip: TIP, viewport: VIEW, side: "bottom" });
    expect(at.left).toBe(VIEW.width - TIP.width - 6);
  });
});

describe("tipAttrs", () => {
  test("omits what it was not given", () => {
    expect(tipAttrs({ label: "Close window" })).toEqual({ "data-tip": "Close window" });
  });
});

describe("installTooltips", () => {
  let uninstall: (() => void) | null = null;
  afterEach(() => {
    uninstall?.();
    uninstall = null;
    document.body.replaceChildren();
  });

  function button(attrs: Record<string, string>): HTMLButtonElement {
    const b = document.createElement("button");
    for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
    b.appendChild(document.createElement("span"));
    document.body.appendChild(b);
    return b;
  }
  const tip = () => document.getElementById("app-tip") as HTMLDivElement | null;
  const over = (el: Element, pointerType = "mouse") => el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType }));
  const out = (el: Element, to: Element | null = document.body) => el.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: to }));

  test("hovering a control shows its label, key and hint, and names the tip in aria-describedby", () => {
    uninstall = installTooltips(document, { delayMs: 0 });
    const b = button(tipAttrs({ label: "Measure", key: "hold M", hint: "drag to measure" }) as Record<string, string>);
    over(b.firstChild as Element);
    expect(tip()?.hidden).toBe(false);
    expect(tip()?.textContent).toBe("Measurehold Mdrag to measure");
    expect(tip()?.getAttribute("role")).toBe("tooltip");
    expect(b.getAttribute("aria-describedby")).toBe("app-tip");
    out(b);
    expect(tip()?.hidden).toBe(true);
    expect(b.hasAttribute("aria-describedby")).toBe(false);
  });

  test("moving within the control keeps the tip", () => {
    uninstall = installTooltips(document, { delayMs: 0 });
    const b = button({ "data-tip": "Draw" });
    over(b);
    out(b, b.firstChild as Element);
    expect(tip()?.hidden).toBe(false);
  });

  test("touch never shows a tip", () => {
    uninstall = installTooltips(document, { delayMs: 0 });
    const b = button({ "data-tip": "Draw" });
    over(b, "touch");
    expect(tip()).toBeNull();
  });

  test("a press hides the tip until the pointer leaves the control", () => {
    uninstall = installTooltips(document, { delayMs: 0 });
    const b = button({ "data-tip": "Line" });
    over(b);
    b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(tip()?.hidden).toBe(true);
    over(b);
    expect(tip()?.hidden).toBe(true);
    out(b);
    over(b);
    expect(tip()?.hidden).toBe(false);
  });

  test("keyboard focus shows it and Esc hides it without consuming the key", () => {
    uninstall = installTooltips(document, { delayMs: 0 });
    const b = button({ "data-tip": "Select", "aria-describedby": "other" });
    b.focus();
    expect(tip()?.hidden).toBe(false);
    expect(b.getAttribute("aria-describedby")).toBe("other app-tip");
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    b.dispatchEvent(esc);
    expect(tip()?.hidden).toBe(true);
    expect(esc.defaultPrevented).toBe(false);
    expect(b.getAttribute("aria-describedby")).toBe("other");
  });

  test("the hover delay holds the tip back, and leaving first cancels it", async () => {
    uninstall = installTooltips(document, { delayMs: 20 });
    const b = button({ "data-tip": "Erase" });
    over(b);
    expect(tip()).toBeNull();
    out(b);
    await Bun.sleep(40);
    expect(tip()).toBeNull();
    over(b);
    await Bun.sleep(40);
    expect(tip()?.hidden).toBe(false);
  });
});
