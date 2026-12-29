/**
 * `StatusChip` — a RAW `Hidden` chip carries the holo-ghost class (`status-holo`) that matches the
 * board token's look (`decisions/0188`); every other status keeps only its caller's class.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { HIDDEN_STATUS, type StatusInstance } from "@lancer-vtt/domain";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { StatusChip } = await import("./StatusChip");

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

function chipFor(name: string): Element {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const status: StatusInstance = { name, expiry: { kind: "until_removed" } };
  act(() => root!.render(createElement(StatusChip, { status, className: "unit-sheet-status" })));
  return host.querySelector(".unit-sheet-status")!;
}

describe("StatusChip — the Hidden holo mark", () => {
  test("a Hidden chip carries status-holo beside its caller's class", () => {
    expect(chipFor(HIDDEN_STATUS).classList.contains("status-holo")).toBe(true);
  });

  test("any other status does not", () => {
    expect(chipFor("Exposed").classList.contains("status-holo")).toBe(false);
  });
});
