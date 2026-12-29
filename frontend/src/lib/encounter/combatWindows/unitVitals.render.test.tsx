/**
 * The unit sheet's vitals block (`unit-sheet-redesign` 3.1). The heat track's (i)
 * (`projects/heat-info-card.md` 1.3): a vital with `info` shows a visible (i) beside its label, a
 * click opens the `card:heat` explainer, and inside COMBAT.app's Esc layers one Esc closes it before
 * the next reaches the layer under it (`decisions/0189`). Then the block's own cases: steppers only
 * for a viewer who may correct the unit, a hidden HP with none, and the pips row.
 *
 * Same happy-dom discipline as `Term.render.test.tsx`: register the DOM globals before any hoisted
 * react import, and unregister in a matched pair.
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
const { resourcePools, SheetVital, UnitSheetVitals } = await import("./unitVitals");
const { EscLayersContext, useEscEntry, useEscLayers } = await import("../escLayers");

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

/** A registry with an armed entry under the vital, and a root listener standing in for `useCombatKeyboard`'s. */
function Combat({ onDisarm, children }: { onDisarm: () => void; children: ReactNode }) {
  const esc = useEscLayers();
  useEscEntry(esc, { layer: "armed", id: "aim", active: true, onDismiss: onDisarm });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") esc.dismissTop();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [esc]);
  return createElement(EscLayersContext.Provider, { value: esc }, children);
}

function mount(onDisarm: () => void) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const vital = (label: string, info?: "card:heat") =>
    createElement(SheetVital, { label, ...(info ? { info } : {}), track: { value: 3, max: 6 }, max: 6, tone: "heat", disabled: false, onSet: () => {} });
  act(() => root!.render(createElement(Combat, { onDisarm, children: createElement("div", null, vital("HP"), vital("HEAT", "card:heat")) })));
}

const pop = () => document.body.querySelector<HTMLElement>(".term-pop");
const info = () => document.body.querySelectorAll<HTMLElement>(".term-info");
const key = (k: string) => act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

describe("the heat track's (i)", () => {
  test("only the vital given `info` shows an (i), labelled for a screen reader", () => {
    mount(() => {});
    expect(info()).toHaveLength(1);
    expect(info()[0]!.getAttribute("data-term")).toBe("card:heat");
    expect(info()[0]!.getAttribute("aria-label")).toBe("About heat");
    expect(info()[0]!.closest(".unit-sheet-vital-name")!.querySelector(".unit-sheet-label")!.textContent).toBe("HEAT");
  });

  test("a click opens the heat card, and Esc closes it before reaching the layer under it", () => {
    let disarmed = 0;
    mount(() => disarmed++);
    act(() => info()[0]!.click());
    expect(pop()!.querySelector(".term-pop-title")!.textContent).toBe("Heat");
    expect(pop()!.querySelector(".term-pop-kind")!.textContent).toBe("How heat works");
    const text = pop()!.querySelector(".term-pop-text")!.textContent!;
    for (const lead of ["Gaining heat.", "Heat Cap.", "Danger Zone.", "Overheating.", "The roll.", "NPCs.", "Shedding heat."]) expect(text).toContain(lead);
    expect(text).toContain("half the Heat Cap or more");
    key("Escape");
    expect(pop()).toBeNull();
    expect(disarmed).toBe(0);
    key("Escape");
    expect(disarmed).toBe(1);
  });
});

type VitalsProps = Parameters<typeof UnitSheetVitals>[0];
const BASE_VITALS: VitalsProps = { hp: 9, maxHp: 12, heat: { value: 2, max: 6 }, exposed: false, shield: 0, burn: 0, onSetTrack: () => {}, disabled: false };

function mountVitals(props: Partial<VitalsProps>): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(UnitSheetVitals, { ...BASE_VITALS, ...props })));
  return host;
}

const steppers = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>(".unit-sheet-step")].map((b) => b.getAttribute("aria-label"));

describe("the vitals block", () => {
  test("a viewer who may correct the unit gets −/+ on HP and HEAT; each dispatches its track", () => {
    const sent: [string, number][] = [];
    const el = mountVitals({ onSetTrack: (kind, value) => sent.push([kind, value]) });
    expect(steppers(el)).toEqual(["decrement HP", "increment HP", "decrement HEAT", "increment HEAT"]);
    act(() => el.querySelector<HTMLButtonElement>('[aria-label="increment HEAT"]')!.click());
    act(() => el.querySelector<HTMLButtonElement>('[aria-label="decrement HP"]')!.click());
    expect(sent).toEqual([["heat", 3], ["hp", 8]]);
  });

  test("a viewer who may not gets the bars and no steppers at all", () => {
    const el = mountVitals({ onSetTrack: null });
    expect(el.querySelectorAll(".unit-sheet-bar").length).toBe(2);
    expect(steppers(el)).toEqual([]);
  });

  test("a hidden HP reads ?? / max on a hatched bar and never gets a stepper, even for a viewer who could correct", () => {
    const el = mountVitals({ hp: null });
    const hp = el.querySelector('[data-vital="hp"]')!;
    expect(hp.querySelector(".unit-sheet-vital-num")!.textContent).toBe("?? / 12");
    expect(hp.querySelector(".unit-sheet-bar.is-hatched")).not.toBeNull();
    expect(hp.querySelector(".unit-sheet-bar-fill")).toBeNull();
    // The HEAT bar beside it keeps its steppers: the absence is HP's own.
    expect(steppers(el)).toEqual(["decrement HEAT", "increment HEAT"]);
  });

  test("Exposed takes the accent tone on the HEAT fill", () => {
    const el = mountVitals({ exposed: true });
    expect(el.querySelector('[data-vital="heat"] .unit-sheet-bar-fill')!.classList.contains("is-accent")).toBe(true);
  });

  test("the pips row: STRUCT and STRESS pips, REPAIR n / m, and OVERSHIELD and BURN chips only when non-zero", () => {
    const quiet = mountVitals({ structure: { value: 3, max: 4 }, stress: { value: 4, max: 4 }, repair: { value: 2, max: 5 } });
    expect(quiet.querySelector('[aria-label="structure 3 of 4"]')!.querySelectorAll(".unit-sheet-pip.is-on").length).toBe(3);
    expect(quiet.querySelector('[aria-label="stress 4 of 4"]')).not.toBeNull();
    expect(quiet.querySelector('[aria-label="repair cap 2 of 5"]')!.textContent).toBe("2 / 5");
    expect(quiet.querySelector(".unit-sheet-chip")).toBeNull();
    act(() => root!.unmount());
    host!.remove();

    const hot = mountVitals({ structure: { value: 3, max: 4 }, shield: 3, burn: 2 });
    expect(hot.querySelector('[aria-label="overshield 3"]')!.textContent).toBe("OVERSHIELD 3");
    expect(hot.querySelector('[aria-label="burn 2 marked"]')!.textContent).toBe("BURN 2");
    // Burn is a mark, not a track: it sits on the pips row, never beside the HEAT bar.
    expect(hot.querySelector(".unit-sheet-chip.is-burn")!.closest(".unit-sheet-pips")).not.toBeNull();
  });

  test("a talent pool: the Blademaster dice as count over cap, absent until first gained, shown at 0 once spent", () => {
    expect(resourcePools(undefined)).toEqual([]);
    expect(resourcePools({ attack_ordinal_this_turn: 1 })).toEqual([]);
    expect(resourcePools({ blademaster_dice: 0 })).toMatchObject([{ label: "BLADEMASTER", value: 0, max: 3 }]);
    const el = mountVitals({ heat: undefined, pools: resourcePools({ blademaster_dice: 2 }) });
    expect(el.querySelector('[aria-label="blademaster 2 of 3"]')!.textContent).toBe("BLADEMASTER 2/3");
    expect(el.querySelector(".unit-sheet-chip.is-pool")!.closest(".unit-sheet-pips")).not.toBeNull();
  });

  test("a pilot on foot with no burn has HP alone and no pips row", () => {
    const el = mountVitals({ heat: undefined });
    expect(el.querySelector(".unit-sheet-vitals.is-single")).not.toBeNull();
    expect(el.querySelector(".unit-sheet-pips")).toBeNull();
    expect(el.querySelectorAll(".unit-sheet-vital").length).toBe(1);
  });
});
