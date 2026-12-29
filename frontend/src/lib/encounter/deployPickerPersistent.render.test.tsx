/**
 * The DEPLOY picker's GM-only **Persistent as** field (`between-encounter-flow` 3.2,
 * `decisions/0196`): a keyed allied NPC spawns from the roster's `npcWear` ledger and carries the
 * key for the END COMBAT commit. Mirrors `deployPickerOverlayHold.render.test.tsx`'s realm pair.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import type { EncounterCommand, NpcWear } from "@lancer-vtt/domain";
import type { Root } from "react-dom/client";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { DeployPickerBody } = await import("./combatWindows/DeployPickerBody");

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(join(ROOT, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))))]);

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

/** Mount the NPC picker, with or without the GM's ledger, and return the DOM plus what it dispatched. */
function mountPicker(npcWear?: Record<string, NpcWear>) {
  const dispatched: EncounterCommand[] = [];
  const cleared: string[] = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(DeployPickerBody, {
        kind: "npc" as const,
        compendium,
        loadingOverlay: false,
        pilots: [],
        rosterLoading: false,
        actorId: "gm",
        disabled: false,
        canConceal: false,
        ...(npcWear ? { npcWear, onClearNpcWear: (key: string) => { cleared.push(key); return null; } } : {}),
        dispatch: (c: EncounterCommand) => { dispatched.push(c); return undefined; },
        onClose: () => {},
      }),
    ),
  );
  const h = host;
  const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  // Stage the Assault class, which expands its config panel.
  const assault = [...h.querySelectorAll("button.cw-pick")].find((b) => b.textContent?.includes("Assault"))!;
  click(assault);
  return {
    dispatched,
    cleared,
    clearButton: () => [...h.querySelectorAll("button")].find((b) => b.textContent === "CLEAR") ?? null,
    click,
    input: () => h.querySelector<HTMLInputElement>('input[aria-label="persistent as"]'),
    text: () => h.textContent ?? "",
    type(value: string) {
      const el = this.input()!;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      act(() => { setter.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
    },
    deploy: () => click(h.querySelector("button.cw-deploy-confirm")!),
  };
}

function deployed(dispatched: EncounterCommand[]) {
  expect(dispatched).toHaveLength(1);
  const add = dispatched[0]!;
  if (add.type !== "add_combatant") throw new Error(`expected add_combatant, got ${add.type}`);
  return add.combatant;
}

describe("DEPLOY picker — Persistent as", () => {
  test("a keyed deploy spawns at the carried HP and stamps the key", () => {
    const p = mountPicker({ rocket: { hp: 5 } });
    p.type("rocket");
    expect(p.text()).toContain("rocket: HP 5");
    p.deploy();
    const c = deployed(p.dispatched);
    expect(c.current.hp).toBe(5);
    expect(c.persistentNpcKey).toBe("rocket");
  });

  test("a blank key deploys an ordinary NPC at full HP (the control)", () => {
    const p = mountPicker({ rocket: { hp: 5 } });
    expect(p.input()).not.toBeNull();
    p.deploy();
    const c = deployed(p.dispatched);
    expect(c.current.hp).toBe(c.base.maxHp);
    expect(c.current.hp).not.toBe(5);
    expect("persistentNpcKey" in c).toBe(false);
  });

  test("a destroyed key is refused inline and nothing deploys", () => {
    const p = mountPicker({ rocket: { destroyed: true } });
    p.type("rocket");
    expect(p.text()).toContain("rocket: DESTROYED");
    p.deploy();
    expect(p.dispatched).toHaveLength(0);
    expect(p.text()).toContain('"rocket" is destroyed');
  });

  test("CLEAR is offered only for a key that carries wear, and clears that key", () => {
    const p = mountPicker({ rocket: { hp: 5 } });
    p.type("mule");
    expect(p.clearButton()).toBeNull();
    p.type("rocket");
    p.click(p.clearButton()!);
    expect(p.cleared).toEqual(["rocket"]);
    expect(p.dispatched).toHaveLength(0);
  });

  test("without the GM's ledger there is no field", () => {
    const p = mountPicker();
    expect(p.input()).toBeNull();
    p.deploy();
    expect(deployed(p.dispatched).current.hp).toBeGreaterThan(0);
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
