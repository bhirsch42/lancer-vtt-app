/**
 * `<Term>` rendered (`projects/combat-glossary.md` 2.1): hover, keyboard focus and tap open the
 * popover; Esc and an outside press close it; one popover is open at a time; an `inline` term's click
 * never reaches its host control; a key nothing answers renders plain. Placement is pinned through
 * `termPlacement`; the look is owed to the browser tier.
 *
 * Mirrors `TokenCommandMenu.render.test.tsx`'s happy-dom discipline: register the DOM globals before
 * any hoisted react import, and unregister in a matched pair.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

const { act, createElement, useEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Term, termPlacement } = await import("./Term");
const { EscLayersContext, useEscEntry, useEscLayers } = await import("../encounter/escLayers");
const { isTextEntry } = await import("../../routes/home/combatApp/predicates");

/** `createElement(Term, …)` with the children in the props, where `Term`'s type requires them. */
const T = (props: Omit<Parameters<typeof Term>[0], "children">, children: ReactNode) => createElement(Term, { ...props, children });

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

function mount(node: ReturnType<typeof createElement>): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

const pop = () => document.body.querySelector<HTMLElement>(".term-pop");
const term = (k: string) => document.body.querySelector<HTMLElement>(`[data-term="${k}"]`)!;
const pointer = (el: Element, type: "pointerover" | "pointerout", pointerType = "mouse") =>
  act(() => {
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, relatedTarget: type === "pointerover" ? null : document.body }));
  });
const click = (el: Element) => act(() => (el as HTMLElement).click());
const key = (k: string) => act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

describe("<Term>", () => {
  test("hover opens the rule, leaving closes it", () => {
    mount(T({ k: "roll:difficulty" }, "DIFF"));
    expect(term("roll:difficulty").classList.contains("term")).toBe(true);
    expect(pop()).toBeNull();
    pointer(term("roll:difficulty"), "pointerover");
    expect(pop()!.querySelector(".term-pop-title")!.textContent).toBe("Difficulty");
    expect(pop()!.querySelector(".term-pop-kind")!.textContent).toBe("Roll");
    expect(pop()!.textContent).toContain("subtract only the highest die");
    expect(term("roll:difficulty").getAttribute("aria-describedby")).toBe(pop()!.id);
    pointer(term("roll:difficulty"), "pointerout");
    expect(pop()).toBeNull();
  });

  test("keyboard focus opens it, blur closes it", () => {
    mount(T({ k: "stat:evasion" }, "EVA"));
    expect(term("stat:evasion").tabIndex).toBe(0);
    act(() => term("stat:evasion").focus());
    expect(pop()!.querySelector(".term-pop-title")!.textContent).toBe("Evasion");
    act(() => term("stat:evasion").blur());
    expect(pop()).toBeNull();
  });

  test("a tap toggles it (a touch pointer's enter does not open it on its own)", () => {
    mount(T({ k: "type:protocol" }, "PROTOCOL"));
    pointer(term("type:protocol"), "pointerover", "touch");
    expect(pop()).toBeNull();
    click(term("type:protocol"));
    expect(pop()!.querySelector(".term-pop-title")!.textContent).toBe("Protocol");
    click(term("type:protocol"));
    expect(pop()).toBeNull();
  });

  test("a real first tap pins it: the focus the tap brings does not turn the click into a close", () => {
    mount(T({ k: "type:protocol" }, "PROTOCOL"));
    const el = term("type:protocol");
    act(() => void el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" })));
    act(() => el.focus());
    click(el);
    expect(pop()!.querySelector(".term-pop-title")!.textContent).toBe("Protocol");
    click(el);
    expect(pop()).toBeNull();
  });

  test("a mouse click on a hovered term pins it: it stays open after the pointer leaves", () => {
    mount(T({ k: "stat:evasion" }, "EVA"));
    const el = term("stat:evasion");
    pointer(el, "pointerover");
    act(() => el.focus());
    click(el);
    expect(pop()).not.toBeNull();
    pointer(el, "pointerout");
    expect(pop()!.querySelector(".term-pop-title")!.textContent).toBe("Evasion");
    click(el);
    expect(pop()).toBeNull();
  });

  test("Esc closes it, and the surface underneath never sees that Esc", () => {
    let underneath = 0;
    const onKey = () => underneath++;
    document.addEventListener("keydown", onKey);
    mount(T({ k: "type:quick" }, "QUICK"));
    click(term("type:quick"));
    expect(pop()).not.toBeNull();
    key("Escape");
    expect(pop()).toBeNull();
    expect(underneath).toBe(0);
    key("Escape"); // with nothing open, Esc goes through
    expect(underneath).toBe(1);
    document.removeEventListener("keydown", onKey);
  });

  test("a press outside closes it; a press on the term itself does not", () => {
    mount(createElement("div", null, T({ k: "stat:hp" }, "HP"), createElement("button", { id: "elsewhere" }, "x")));
    click(term("stat:hp"));
    act(() => void term("stat:hp").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(pop()).not.toBeNull();
    act(() => void document.getElementById("elsewhere")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    expect(pop()).toBeNull();
  });

  test("one popover at a time: opening a second closes the first", () => {
    mount(createElement("div", null, T({ k: "stat:hp" }, "HP"), T({ k: "stat:heat" }, "HEAT")));
    click(term("stat:hp"));
    click(term("stat:heat"));
    const open = document.body.querySelectorAll(".term-pop");
    expect(open.length).toBe(1);
    expect(open[0]!.querySelector(".term-pop-title")!.textContent).toBe("Heat");
    expect(term("stat:hp").getAttribute("aria-expanded")).toBe("false");
  });

  test("an inline term inside a button: its click toggles the popover and never reaches the button; the host's focus opens it", () => {
    let pressed = 0;
    const render = (open: boolean) =>
      createElement("button", { type: "button", onClick: () => pressed++ }, "Stabilize ", T({ k: "type:full", inline: true, open }, "i"));
    mount(render(false));
    expect(term("type:full").tabIndex).toBe(-1);
    click(term("type:full"));
    expect(pressed).toBe(0);
    expect(pop()).not.toBeNull();
    click(term("type:full"));
    expect(pop()).toBeNull();
    act(() => root!.render(render(true)));
    expect(pop()).not.toBeNull();
    key("Escape"); // Esc dismisses it while the host still has focus
    expect(pop()).toBeNull();
  });

  test("an inline term the host holds open: a click closes it, and the host reopens it on its next open", () => {
    const render = (open: boolean) => T({ k: "type:full", inline: true, open }, "i");
    mount(render(true));
    expect(pop()).not.toBeNull();
    click(term("type:full"));
    expect(pop()).toBeNull();
    act(() => root!.render(render(false)));
    expect(pop()).toBeNull();
    act(() => root!.render(render(true)));
    expect(pop()).not.toBeNull();
  });

  test("a hoverOnly term inside an actionable row: hover opens it, a click goes to the row and pins nothing", () => {
    let pressed = 0;
    mount(createElement("button", { type: "button", onClick: () => pressed++ }, "Rifle ", T({ k: "type:full", hoverOnly: true }, "FULL")));
    expect(term("type:full").tabIndex).toBe(-1);
    click(term("type:full"));
    expect(pressed).toBe(1);
    expect(pop()).toBeNull();
    pointer(term("type:full"), "pointerover");
    expect(pop()!.querySelector(".term-pop-title")!.textContent).toBe("Full action");
    pointer(term("type:full"), "pointerout");
    expect(pop()).toBeNull();
  });

  test("a key nothing answers renders its children plain: no underline class, no popover", () => {
    mount(T({ k: "status:Homebrew Glow" }, "Homebrew Glow"));
    expect(document.body.querySelector("[data-term]")).toBeNull();
    expect(host!.textContent).toBe("Homebrew Glow");
  });

  test("a host's fallback, badges and note show when the registry has no entry", () => {
    mount(T({ k: "status:Homebrew Glow", badges: ["GM ruling"], note: createElement("p", { className: "term-pop-note" }, "the GM says so"), fallback: { title: "Homebrew Glow", kind: "Status", text: "" } }, "Homebrew Glow"));
    click(term("status:Homebrew Glow"));
    expect(pop()!.querySelector(".term-pop-badge")!.textContent).toBe("GM ruling");
    expect(pop()!.querySelector(".term-pop-note")!.textContent).toBe("the GM says so");
    expect(pop()!.querySelector(".term-pop-text")).toBeNull();
  });
});

describe("<Term> inside COMBAT.app's Esc layers (decisions/0189)", () => {
  /** A registry with an armed entry under the term, and a root listener standing in for `useCombatKeyboard`'s. */
  function Combat({ onDisarm, children }: { onDisarm: () => void; children: ReactNode }) {
    const esc = useEscLayers();
    useEscEntry(esc, { layer: "armed", id: "aim", active: true, onDismiss: onDisarm });
    useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape" && !isTextEntry(e.target)) esc.dismissTop();
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [esc]);
    return createElement(EscLayersContext.Provider, { value: esc }, children);
  }

  test("the open popover is layer 1: one Esc closes it, and the next reaches the armed entry under it", () => {
    let disarmed = 0;
    mount(createElement(Combat, { onDisarm: () => disarmed++, children: T({ k: "type:quick" }, "QUICK") }));
    click(term("type:quick"));
    expect(pop()).not.toBeNull();
    key("Escape");
    expect(pop()).toBeNull();
    expect(disarmed).toBe(0);
    key("Escape");
    expect(disarmed).toBe(1);
  });

  test("layer 0 sits above it: Esc typed into a field reaches the field and leaves the popover open", () => {
    let cancelled = 0;
    const field = createElement("input", {
      id: "reason",
      onKeyDown: (e: { key: string }) => {
        if (e.key === "Escape") cancelled++;
      },
    });
    mount(createElement(Combat, { onDisarm: () => {}, children: createElement("div", null, T({ k: "type:quick" }, "QUICK"), field) }));
    click(term("type:quick"));
    const input = document.getElementById("reason")!;
    act(() => input.focus());
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(cancelled).toBe(1);
    expect(pop()).not.toBeNull();
  });
});

describe("termPlacement", () => {
  const vw = 1000;
  const vh = 800;
  test("below the term, left-aligned with it", () => {
    expect(termPlacement({ rect: { left: 100, top: 100, bottom: 120 }, w: 300, h: 120, vw, vh })).toEqual({ left: 100, top: 126, flipped: false });
  });
  test("flips above the term at the bottom edge", () => {
    expect(termPlacement({ rect: { left: 100, top: 700, bottom: 720 }, w: 300, h: 120, vw, vh })).toEqual({ left: 100, top: 574, flipped: true });
  });
  test("clamps inside the right edge", () => {
    expect(termPlacement({ rect: { left: 900, top: 100, bottom: 120 }, w: 300, h: 120, vw, vh }).left).toBe(692);
  });
  test("stays below when there is no room above either", () => {
    expect(termPlacement({ rect: { left: 0, top: 50, bottom: 70 }, w: 300, h: 760, vw, vh }).flipped).toBe(false);
  });
  test("slides up over the term to end inside the bottom edge when it fits on neither side", () => {
    expect(termPlacement({ rect: { left: 100, top: 378, bottom: 390 }, w: 440, h: 535, vw, vh })).toEqual({ left: 100, top: 257, flipped: false });
  });
});
