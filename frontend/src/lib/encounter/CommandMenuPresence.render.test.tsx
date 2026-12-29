/**
 * `CommandMenuPresence` (the dev-feedback unit): the docked menu enters on select, leaves on
 * deselect, and a switch between units keeps the old menu as a leaving copy (the same instance)
 * while the new one mounts at once. The motion itself is CSS; this pins the roles the CSS hangs
 * it on and the lifetimes.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";

const { act, createElement, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CommandMenuPresence } = await import("./CommandMenuPresence");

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

/** A stand-in menu with its own state, so a test can tell whether an instance survived. */
function Menu({ id }: { id: string }) {
  const [clicks, setClicks] = useState(0);
  return createElement("button", { className: "menu", "data-id": id, onClick: () => setClicks(clicks + 1) }, `${id}:${clicks}`);
}

const LEAVE = 30;
const ENTER = 20;

function render(unitId: string | null) {
  act(() => root!.render(createElement(CommandMenuPresence, { unitId, leaveMs: LEAVE, enterMs: ENTER, children: unitId ? createElement(Menu, { id: unitId }) : null })));
}
function mount(unitId: string | null) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  render(unitId);
}
const wrappers = () => Array.from(host!.querySelectorAll<HTMLElement>(".tcm-presence")).map((w) => `${w.dataset.unitId}:${w.className.replace("tcm-presence ", "")}`);
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

describe("the menu's enter and leave", () => {
  test("select enters (pointer-transparent through the double-click window), then settles", async () => {
    mount(null);
    expect(wrappers()).toEqual([]);
    render("a");
    expect(wrappers()).toEqual(["a:is-entering"]);
    await wait(ENTER + 20);
    expect(wrappers()).toEqual(["a:is-shown"]);
  });

  test("deselect leaves: the menu stays as an inert leaving copy, then goes", async () => {
    mount("a");
    await wait(ENTER + 20);
    render(null);
    expect(wrappers()).toEqual(["a:is-leaving"]);
    expect(host!.querySelector(".tcm-presence.is-leaving")!.hasAttribute("inert")).toBe(true);
    await wait(LEAVE + 20);
    expect(wrappers()).toEqual([]);
  });

  test("a switch shows the new unit at once while the old one leaves, keeping its instance", async () => {
    mount("a");
    act(() => host!.querySelector<HTMLElement>(".menu")!.click());
    expect(host!.querySelector(".menu")!.textContent).toBe("a:1");
    render("b");
    expect(wrappers()).toEqual(["a:is-leaving", "b:is-entering"]);
    // The leaving copy is the same instance (its state survived), not a fresh mount.
    expect(host!.querySelector(".tcm-presence.is-leaving .menu")!.textContent).toBe("a:1");
    await wait(LEAVE + 20);
    expect(wrappers()).toEqual(["b:is-shown"]);
  });

  test("switching straight back shows the unit again, not a leaving copy of it", async () => {
    mount("a");
    render("b");
    render("a");
    expect(wrappers()).toEqual(["b:is-leaving", "a:is-entering"]);
    await wait(LEAVE + 20);
    expect(wrappers()).toEqual(["a:is-shown"]);
  });
});
