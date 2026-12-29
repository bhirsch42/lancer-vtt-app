/**
 * Render proof for talent-granted gear on the MECH sheet in EDIT (`MechSheetEdit.tsx`). Drives the
 * REAL `MechBuildSheet` against a REAL `LocalRosterController` (`sheetEditHarness.fixtures.ts`).
 * Ported from the retired `BrutalistMechEditor.talentGranted.test.tsx` (`pilot-mech-pages` 3.3);
 * the sheet lists a talent's granted system in SYSTEMS (its `talentsystem:N` row) rather than in a
 * section of its own (driver pick (n)).
 *
 * Pins the "auto-appear on the mech" half of talent-integrated gear: a Walking-Armory pilot's sheet
 * shows the Ammo Case row with no ✕ (the reducer hard-blocks unequipping it, and there is nothing
 * to unequip), a talentless pilot's shows no such row, and the row disappears the instant the rank
 * is dropped (a pure derivation, no sweep, a re-render only).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `GmSlots.flow.test.tsx`'s header for why (`frontend/src/domRealmContainment.pin.test.ts` enforces it).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import type { PilotData, RosterCommand } from "@lancer-vtt/domain";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import type { Root } from "react-dom/client";

// Deferred: `react-dom` feature-detects `window` at module-load time.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const harness = await import("./sheetEditHarness.fixtures");

const compendium: Compendium = loadCoreCompendium();
const ACTOR = "alice";
const EVEREST = "mf_standard_pattern_i_everest"; // GMS starter frame, license-free
const AMMO_CASE_1_NAME = "Ammo Case I"; // ms_walking_armory_1's display name (verified against core pack)
const WALKING_ARMORY = "t_walking_armory";
const P = { actorId: ACTOR, pilotId: "p1" };

function makeController(): LocalRosterController {
  const c = new LocalRosterController(compendium, ACTOR);
  for (const cmd of [
    { type: "create_pilot", ...P, callsign: "ROOK", name: "", owner: ACTOR },
    { type: "set_level", ...P, level: 1 },
    { type: "create_mech", ...P, mechId: "m1", loadoutId: "l1", name: "Everest" },
    { type: "select_frame", ...P, mechId: "m1", frameId: EVEREST },
  ] as RosterCommand[]) {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}`);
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

function mount(controller: LocalRosterController) {
  act(() => {
    root.render(<harness.EditingSheet compendium={compendium} controller={controller} actorId={ACTOR} pilotId="p1" mechId="m1" />);
  });
}
function apply(controller: LocalRosterController, cmd: RosterCommand) {
  act(() => {
    controller.dispatch(cmd);
    harness.rerenderSheet();
  });
}
const grantedRows = () => Array.from(container.querySelectorAll<HTMLElement>('.unit-sheet-lrow[data-row^="talentsystem:"]'));

describe("MECH sheet EDIT — talent-granted systems (talent-integrated-gear-auto-grant Phase 2, D4)", () => {
  test("a talentless pilot's sheet shows no talent-granted row", () => {
    mount(makeController());
    // Positive witness: EDIT is on and SYSTEMS rendered.
    expect(container.querySelector('[aria-label="Add system"]')).not.toBeNull();
    expect(grantedRows()).toHaveLength(0);
    expect(container.textContent).not.toContain(AMMO_CASE_1_NAME);
  });

  test("a Walking-Armory-r1 pilot's sheet shows the Ammo Case I row with no ✕", () => {
    const controller = makeController();
    apply(controller, { type: "set_talent_rank", ...P, talentId: WALKING_ARMORY, rank: 1 });
    mount(controller);
    const rows = grantedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain(AMMO_CASE_1_NAME);
    expect(rows[0]!.querySelector(".unit-sheet-lrow-edit")).toBeNull();
    expect(container.querySelector(`[aria-label="uninstall ${AMMO_CASE_1_NAME}"]`)).toBeNull();
    // Never lands in the real systems list either: a derived display, not a loadout write.
    const mech = (controller.getSnapshot().state.pilots["p1"] as PilotData).mechs[0]!;
    expect(mech.loadouts[mech.activeLoadoutIndex]!.systems ?? []).not.toContain("ms_walking_armory_1");
  });

  test("dropping the rank back to 0 removes the row live — no re-freeze, no command, just re-render (G3)", () => {
    const controller = makeController();
    apply(controller, { type: "set_talent_rank", ...P, talentId: WALKING_ARMORY, rank: 1 });
    mount(controller);
    expect(grantedRows()).toHaveLength(1);
    apply(controller, { type: "set_talent_rank", ...P, talentId: WALKING_ARMORY, rank: 0 });
    expect(grantedRows()).toHaveLength(0);
  });

  test("Walking-Armory-r3 shows Ammo Case III ONLY — I and II are absent (D2 exclusive-skip)", () => {
    const controller = makeController();
    apply(controller, { type: "set_level", ...P, level: 3 });
    apply(controller, { type: "set_talent_rank", ...P, talentId: WALKING_ARMORY, rank: 3 });
    mount(controller);
    const rows = grantedRows();
    expect(rows).toHaveLength(1);
    // Exact match on the name node: "Ammo Case III" contains "Ammo Case II" as a substring.
    expect(rows[0]!.querySelector(".unit-sheet-lrow-label")!.textContent).toBe("Ammo Case III");
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
