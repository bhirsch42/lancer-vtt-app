/**
 * The roster hex (`projects/roster-hex-tokens.md`): a pilot with a portrait shows it, through the
 * board's `tokenImageFor` pilot rung; a pilot without one, or whose portrait fails to load, shows
 * the callsign letter.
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

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { RosterAvatar } = await import("./RosterAvatar");

const PORTRAIT = "/api/uploads/pilot-portraits/p1.png?v=1";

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

function mount(image?: string): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const pilot = { id: "p1", callsign: "warbler", mechs: [], ...(image !== undefined ? { image } : {}) };
  act(() => root!.render(createElement(RosterAvatar, { pilot })));
  return host.querySelector(".gms-roster-avatar") as HTMLElement;
}

describe("RosterAvatar", () => {
  test("a pilot with a portrait shows it inside the hex, with no letter", () => {
    const hex = mount(PORTRAIT);
    expect(hex.querySelector("img")?.getAttribute("src") ?? "").toBe(PORTRAIT);
    expect(hex.textContent).toBe("");
  });

  test("a pilot without a portrait shows the callsign letter and no image", () => {
    const hex = mount();
    expect(hex.querySelectorAll("img").length).toBe(0);
    expect(hex.textContent).toBe("W");
  });

  test("a portrait that fails to load falls back to the letter", () => {
    const hex = mount(PORTRAIT);
    expect(hex.querySelectorAll("img").length).toBe(1);
    act(() => {
      hex.querySelector("img")?.dispatchEvent(new Event("error"));
    });
    expect(hex.querySelectorAll("img").length).toBe(0);
    expect(hex.textContent).toBe("W");
  });
});
