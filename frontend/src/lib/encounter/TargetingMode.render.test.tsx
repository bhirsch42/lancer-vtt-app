/**
 * The **rendered** targeting banner (`TargetingMode.tsx`; dev feedback 2026-09-24, "don't like all
 * the line wrapping"). The layout (nowrap, ellipsis, content width) is CSS and owed to the browser
 * tier; this pins the structure it hangs on: the full title in one ellipsizable span (with the
 * whole text as its `title`), a menu-armed Full Tech's step in its own chip outside it, and the
 * CANCEL button as a sibling that never shares the title's span.
 *
 * Mirrors `TokenCommandMenu.render.test.tsx`'s happy-dom discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { ActionDraft } from "./combatInspector";
import { LITTLE_RED_BUS, placed } from "./commandMenuFixtures";
import type { TargetingBanner } from "./TargetingMode";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TargetingMode, targetingBanner } = await import("./TargetingMode");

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

function render(banner: TargetingBanner): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(TargetingMode, { banner, onCancel: () => {}, hoverTarget: null })));
  return host;
}

describe("TargetingMode banner", () => {
  test("the glow and the banner's dock; the panel slot is the unit column's (`UnitColumn.render.test.tsx`)", () => {
    const el = render({ kind: "attack", title: "Select target for Shotgun", sub: "ATTACK" });
    expect([...el.children].map((c) => c.className)).toEqual(["tcm-tgt-glow", "tcm-tgt-dock"]);
    expect(el.querySelector(".tcm-tgt-dock > .tcm-tgt-banner")).not.toBeNull();
  });

  test("the longest real weapon title sits whole in one ellipsizable span, CANCEL beside it", () => {
    // ANDROMEDA-Pattern Heavy Laser Rifle: the longest weapon name in lancer-data (35 characters).
    const title = "Select target for ANDROMEDA-Pattern Heavy Laser Rifle";
    const el = render({ kind: "attack", title, sub: "ATTACK · RANGE 20 · 1 IN RANGE" });
    const span = el.querySelector(".tcm-tgt-title")!;
    expect(span.textContent?.trim()).toBe(title);
    expect(span.getAttribute("title")).toBe(title);
    expect(el.querySelector(".tcm-tgt-step")).toBeNull();
    const cancel = el.querySelector(".tcm-tgt-cancel")!;
    expect(cancel.textContent).toBe("CANCEL · ESC");
    expect(span.contains(cancel)).toBe(false);
  });

  test("cancel={false} drops the banner's CANCEL (the command menu's fire card carries its own)", () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const banner: TargetingBanner = { kind: "attack", title: "Select target for Shotgun", sub: "ATTACK" };
    act(() => root!.render(createElement(TargetingMode, { banner, onCancel: () => {}, hoverTarget: null, cancel: false })));
    expect(host.querySelector(".tcm-tgt-banner")).not.toBeNull();
    expect(host.querySelector(".tcm-tgt-cancel")).toBeNull();
  });

  test("a menu-armed Full Tech's step is its own chip, never part of the title an ellipsis can cut", () => {
    const state = placed(LITTLE_RED_BUS);
    const unitId = Object.keys(state.combatants)[0]!;
    const first: ActionDraft = { attackerId: unitId, mode: "full_tech", optionId: "invade", accuracy: 0, queue: ["scan"] };
    const second: ActionDraft = { ...first, queue: [] };
    const b1 = targetingBanner({ state, aim: first, legalCount: 1 })!;
    expect(b1).toMatchObject({ title: "Select target to invade", step: "1 of 2" });
    expect(targetingBanner({ state, aim: second, legalCount: 1 })?.step).toBe("2 of 2");
    // A sheet-armed Full Tech has no queue and no step.
    const { queue: _q, ...sheetArmed } = first;
    expect(targetingBanner({ state, aim: sheetArmed, legalCount: 1 })?.step).toBeUndefined();

    const el = render(b1);
    expect(el.querySelector(".tcm-tgt-title")!.textContent?.trim()).toBe("Select target to invade");
    expect(el.querySelector(".tcm-tgt-step")!.textContent).toBe("1 of 2");
  });

  test("a cell pick (3.2) says what to click, its reach, and how many spaces are legal; a chooser aim has no banner", () => {
    const state = placed(LITTLE_RED_BUS);
    const unitId = Object.keys(state.combatants)[0]!;
    expect(targetingBanner({ state, aim: { attackerId: unitId, mode: "dismount" }, legalCount: 0, legalCells: 3 })).toEqual({
      kind: "attack",
      title: "Select a space to dismount into",
      sub: "DISMOUNT · ADJACENT SPACE · 3 SPACES",
    });
    expect(targetingBanner({ state, aim: { attackerId: unitId, mode: "eject" }, legalCount: 0, legalCells: 1 })?.sub).toBe("EJECT · FLY 6 · 1 SPACE");
    // A locked-out Eject has no legal space; the banner says so (the room's toast says why).
    expect(targetingBanner({ state, aim: { attackerId: unitId, mode: "eject" }, legalCount: 0, legalCells: 0 })?.sub).toBe("EJECT · FLY 6 · NO LEGAL SPACE");
    // A directed deploy counts its picks.
    const sites: ActionDraft = { attackerId: unitId, mode: "activate_sites", actionId: "x", count: 2, size: 1, picks: [] };
    expect(targetingBanner({ state, aim: sites, legalCount: 0, legalCells: 4 })).toMatchObject({ title: "Select a space to deploy", step: "1 of 2", sub: "DEPLOY · 4 SPACES" });
    expect(targetingBanner({ state, aim: { attackerId: unitId, mode: "stabilize" }, legalCount: 0 })).toBeNull();
  });
});
