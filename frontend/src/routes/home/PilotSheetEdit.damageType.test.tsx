/**
 * The PILOT sheet's damage-type pick on a Set Damage Type weapon in EDIT (`PilotSheetEdit.tsx`,
 * developer ruling 2026-10-10: the Signatures' damage type is picked when editing the pilot). Drives
 * the REAL `PilotBuildSheet` over a REAL `LocalRosterController` (`sheetEditHarness.fixtures.ts`).
 *
 * Pins: the pick shows on a Signature's row and on no other weapon's; choosing a type sends
 * `set_pilot_gear_damage_type`, and the row's damage reads the type; PER ATTACK clears it.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `GmSlots.flow.test.tsx`'s header for why (`frontend/src/domRealmContainment.pin.test.ts` enforces it).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { PilotData, RosterCommand } from "@lancer-vtt/domain";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import type { Root } from "react-dom/client";

// Deferred: `react-dom` feature-detects `window` at module-load time.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const harness = await import("./sheetEditHarness.fixtures");

const compendium = loadCoreCompendium();
const ACTOR = "alice";
const P = { actorId: ACTOR, pilotId: "p1" };

function makeController(): LocalRosterController {
  const c = new LocalRosterController(compendium, ACTOR);
  for (const cmd of [
    { type: "create_pilot", ...P, callsign: "ROOK", name: "", owner: ACTOR },
    { type: "add_pilot_gear", ...P, gearId: "pg_light_signature" },
    { type: "add_pilot_gear", ...P, gearId: "pg_archaic_melee" },
  ] as RosterCommand[]) {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}: ${res.error}`);
  }
  return c;
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const rowNamed = (name: string) => [...container.querySelectorAll<HTMLElement>(".unit-sheet-lrow")].find((el) => el.querySelector(".unit-sheet-lrow-label")?.textContent === name)!;
const pick = () => container.querySelector<HTMLSelectElement>('select[aria-label="Light Signature damage type"]')!;
function choose(value: string) {
  act(() => {
    const select = pick();
    // React tracks the value through the native setter; set it there so onChange sees the new value.
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

test("a Signature's row carries the pick; another weapon's does not", () => {
  act(() => root.render(<harness.EditingSheet compendium={compendium} controller={makeController()} actorId={ACTOR} pilotId="p1" />));
  expect(pick()).not.toBeNull();
  expect(pick().value).toBe("");
  expect([...pick().options].map((o) => o.textContent)).toEqual(["DAMAGE · PER ATTACK", "KINETIC", "ENERGY", "EXPLOSIVE"]);
  expect(rowNamed("Archaic Melee").querySelector("select")).toBeNull();
});

test("choosing a type sends the command and the row's damage reads it; PER ATTACK clears it", () => {
  const c = makeController();
  const log = { dispatched: [] as RosterCommand[] };
  act(() => root.render(<harness.EditingSheet compendium={compendium} controller={c} actorId={ACTOR} pilotId="p1" log={log} />));
  const meta = () => rowNamed("Light Signature").querySelector(".unit-sheet-lrow-meta")!.textContent!.toLowerCase();
  expect(meta()).toContain("1 var");
  choose("energy");
  expect(log.dispatched).toEqual([{ type: "set_pilot_gear_damage_type", ...P, gearId: "pg_light_signature", damageType: "energy" }]);
  expect((c.getSnapshot().state.pilots["p1"] as PilotData).gearDamageTypes).toEqual({ pg_light_signature: "energy" });
  expect(meta()).toContain("1 nrg");
  expect(rowNamed("Light Signature").querySelector(".unit-sheet-gear-grants")!.textContent).toBe("GRANTS ENERGY 1 · RANGE 3");
  expect(meta()).not.toContain("var");
  choose("");
  expect((c.getSnapshot().state.pilots["p1"] as PilotData).gearDamageTypes).toBeUndefined();
  expect(meta()).toContain("1 var");
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
