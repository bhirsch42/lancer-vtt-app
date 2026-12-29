/**
 * BONDMATE on the PILOT sheet in EDIT (`PilotSheetEdit.tsx`): Bonded (core p.90) names another
 * pilot. Ported from the retired `BrutalistPilotEditor.bondmate.test.tsx` (`pilot-mech-pages` 3.3).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `GmSlots.flow.test.tsx`'s header for why (`frontend/src/domRealmContainment.pin.test.ts` enforces it).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData, RosterCommand } from "@lancer-vtt/domain";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import type { Root } from "react-dom/client";

// Deferred: `react-dom` feature-detects `window` at module-load time.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PilotSheetInEdit } = await import("./sheetEditHarness.fixtures");

const compendium = loadCoreCompendium();
const ACTOR = "alice";
const OTHERS = [{ id: "p2", callsign: "LITTLE RED BUS" }];

function makePilot(talents: Record<string, number>): PilotData {
  const c = new LocalRosterController(compendium, ACTOR);
  const res = c.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "BEAKMAN", name: "", owner: ACTOR });
  if (!res.ok) throw new Error("fixture setup failed: create_pilot rejected");
  return { ...(c.getSnapshot().state.pilots["p1"] as PilotData), talents };
}

describe("PILOT sheet EDIT — BONDMATE", () => {
  let container: HTMLDivElement;
  let root: Root;
  let log: { dispatched: RosterCommand[] };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    log = { dispatched: [] };
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function mount(pilot: PilotData) {
    act(() => root.render(<PilotSheetInEdit compendium={compendium} pilot={pilot} actorId={ACTOR} log={log} otherPilots={OTHERS} />));
  }

  const picker = () => container.querySelector<HTMLSelectElement>('select[aria-label="Bondmate"]');

  function pick(value: string) {
    const el = picker()!;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  test("a Bonded pilot picks another pilot, and '— none —' clears it", () => {
    mount(makePilot({ t_bonded: 1 }));
    expect([...picker()!.options].map((o) => o.textContent)).toEqual(["— none —", "LITTLE RED BUS"]);
    pick("p2");
    expect(log.dispatched).toEqual([{ type: "set_pilot_bondmate", actorId: ACTOR, pilotId: "p1", bondmate: "p2" }]);
    mount({ ...makePilot({ t_bonded: 1 }), bondmate: "p2" });
    expect(picker()!.value).toBe("p2");
    pick("");
    expect(log.dispatched.at(-1)).toEqual({ type: "set_pilot_bondmate", actorId: ACTOR, pilotId: "p1" });
  });

  test("control: a pilot without Bonded gets no row", () => {
    mount(makePilot({}));
    // Positive witness: EDIT is on.
    expect(container.querySelector(".unit-sheet-editbar")).not.toBeNull();
    expect(picker()).toBeNull();
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
