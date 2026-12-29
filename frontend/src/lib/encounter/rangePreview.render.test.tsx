/**
 * The board's hover preview outside the command menu (`rangePreview.tsx`, range-hover): the shared
 * hook's rules, and the two surfaces wired through it, rendered — the unit sheet's loadout rows
 * (a real Little Red Bus through `mechLoadout`) and the weapon card the fixed-target Skirmish and
 * Prepare choosers share. The provider records what the board would be handed.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { weaponInstanceKey } from "@lancer-vtt/domain";
import type { ActionDraft } from "./combatInspector";
import { LITTLE_RED_BUS, compendium, placed } from "./commandMenuFixtures";
import { mechLoadout } from "./unitLoadout";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { RangePreviewContext, useRangeHover, useRangePreviewSource } = await import("./rangePreview");
const { UnitLoadout } = await import("./combatWindows/UnitLoadout");
const { WeaponCard } = await import("./combatWindows/WeaponCard");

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

const RAM: ActionDraft = { attackerId: "m", mode: "ram", push: false };
const GRAPPLE: ActionDraft = { attackerId: "m", mode: "grapple" };

/** Mounts `children` under a real {@link useRangePreviewSource} and records every preview it sets. */
function mount(children: () => ReturnType<typeof createElement>) {
  const shown: (ActionDraft | null)[] = [];
  function Board() {
    const source = useRangePreviewSource((a) => shown.push(a));
    return createElement(RangePreviewContext.Provider, { value: source }, children());
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(Board)));
  return { shown, rerender: () => act(() => root!.render(createElement(Board))) };
}

function Probe({ aim, id }: { aim: ActionDraft | null; id: string }) {
  return createElement("div", { "data-probe": id, tabIndex: 0, ...useRangeHover(aim) });
}

const probe = (id: string) => host!.querySelector<HTMLElement>(`[data-probe="${id}"]`)!;
const enter = (el: Element, pointerType = "mouse") => act(() => el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType, relatedTarget: null })));
const leave = (el: Element) => act(() => el.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body })));

describe("useRangeHover", () => {
  test("a mouse entering shows the row's aim and leaving clears it; a finger shows nothing", () => {
    const view = mount(() => createElement(Probe, { aim: RAM, id: "a" }));
    enter(probe("a"));
    expect(view.shown).toEqual([RAM]);
    leave(probe("a"));
    expect(view.shown).toEqual([RAM, null]);
    enter(probe("a"), "touch");
    expect(view.shown).toEqual([RAM, null]);
  });

  test("a row leaving late never clears the next row's preview", () => {
    const view = mount(() => createElement("div", null, createElement(Probe, { aim: RAM, id: "a" }), createElement(Probe, { aim: GRAPPLE, id: "b" })));
    enter(probe("a"));
    enter(probe("b"));
    leave(probe("a"));
    expect(view.shown).toEqual([RAM, GRAPPLE]);
    leave(probe("b"));
    expect(view.shown).toEqual([RAM, GRAPPLE, null]);
  });

  test("a row with no aim shows nothing, and a row unmounted while shown takes its preview with it", () => {
    let show = true;
    const view = mount(() => createElement("div", null, createElement(Probe, { aim: null, id: "none" }), show ? createElement(Probe, { aim: RAM, id: "a" }) : null));
    enter(probe("none"));
    expect(view.shown).toEqual([]);
    enter(probe("a"));
    show = false;
    view.rerender();
    expect(view.shown).toEqual([RAM, null]);
  });

  test("keyboard focus shows the aim and blur clears it", () => {
    const view = mount(() => createElement(Probe, { aim: RAM, id: "a" }));
    act(() => probe("a").focus());
    expect(view.shown).toEqual([RAM]);
    act(() => probe("a").blur());
    expect(view.shown).toEqual([RAM, null]);
  });
});

describe("the unit sheet's loadout rows", () => {
  test("a weapon row previews a Skirmish with that weapon; a row with no reach previews nothing", () => {
    const state = placed(LITTLE_RED_BUS);
    const m = state.combatants["m"]!;
    const groups = mechLoadout({ combatant: m, state, compendium });
    const view = mount(() => createElement(UnitLoadout, { groups }));
    const rifle = m.base.weapons!.find((w) => w.id === "mw_anti_materiel_rifle")!;
    const row = host!.querySelector<HTMLElement>(`.unit-sheet-lrow[data-row="${weaponInstanceKey(rifle)}"]`)!;
    enter(row);
    expect(view.shown).toEqual([{ attackerId: "m", mode: "skirmish", weaponId: weaponInstanceKey(rifle), profileId: "", accuracy: 0 }]);
    leave(row);
    expect(view.shown.at(-1)).toBeNull();
    const trait = host!.querySelector<HTMLElement>(".unit-sheet-lgroup[aria-label='core · talents · traits'] .unit-sheet-lrow")!;
    const before = view.shown.length;
    enter(trait);
    expect(view.shown.length).toBe(before);
  });
});

describe("the choosers' weapon card", () => {
  test("hovering a card previews its aim, greyed or not", () => {
    const state = placed(LITTLE_RED_BUS);
    const m = state.combatants["m"]!;
    const w = m.base.weapons![0]!;
    const aim: ActionDraft = { attackerId: "m", mode: "skirmish", weaponId: weaponInstanceKey(w), profileId: "", accuracy: 0 };
    const view = mount(() =>
      createElement("div", null, createElement(WeaponCard, { weapon: w, combatant: m, state: "armable", selected: false, preview: aim, onToggle: () => {} }), createElement(WeaponCard, { weapon: w, combatant: m, state: "unloaded", selected: false, preview: { ...aim, accuracy: 1 }, onToggle: () => {} })),
    );
    const [armable, unloaded] = [...host!.querySelectorAll<HTMLElement>(".skirmish-hud-wpn")];
    enter(armable!);
    leave(armable!);
    enter(unloaded!);
    expect(view.shown).toEqual([aim, null, { ...aim, accuracy: 1 }]);
  });
});
