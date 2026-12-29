/**
 * Map setup's Ground picker (`terrain-tile-art` 6.1), over the real `MapSetupBody`. The tile
 * palette it used to hold moved to the rail's BUILD section (`buildTools.flow.test.tsx`).
 *
 * Same happy-dom module-load-order discipline as `protocolBadge.render.test.tsx`.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MapSetupBody } = await import("./MapSetupBody");

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

function board(): EncounterState {
  let s = emptyEncounter("pal", "Palette Deck", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 10 })).state;
  return s;
}

function mount(state: EncounterState, dispatch: (c: EncounterCommand) => unknown = () => undefined): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(MapSetupBody, { extent: gridExtent(state), state, actorId: "gm", disabled: false, dispatch })));
}

const click = (el: HTMLElement) => act(() => el.click());

describe("Map setup Ground picker (terrain-tile-art 6.1)", () => {
  test("shows the encounter's ground, and picking another dispatches set_ground once", () => {
    const sent: EncounterCommand[] = [];
    const state = unwrap(applyEncounter(board(), { type: "set_ground", actorId: "gm", ground: "dust" })).state;
    mount(state, (c) => sent.push(c));
    const chip = (g: string) => host!.querySelector<HTMLButtonElement>(`button[data-ground="${g}"]`)!;
    expect([...host!.querySelectorAll("button[data-ground]")].map((b) => b.getAttribute("data-ground"))).toEqual(["forest-floor", "dust", "deck"]);
    expect(chip("dust").getAttribute("aria-pressed")).toBe("true");
    click(chip("dust")); // the current ground: no command
    click(chip("deck"));
    expect(sent).toEqual([{ type: "set_ground", actorId: "gm", ground: "deck" }]);
  });

  test("an encounter with no ground shows forest floor", () => {
    mount(board());
    expect(host!.querySelector('button[data-ground="forest-floor"]')?.getAttribute("aria-pressed")).toBe("true");
  });
});
