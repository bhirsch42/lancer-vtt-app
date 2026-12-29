/**
 * The PILOT sheet's held-gear rows in EDIT (`PilotSheetEdit.tsx`) surface each item's stat profile inline, reusing the SAME
 * `pilotGearProfile` formatter the COMPENDIUM card renders (`compendiumData.ts`) — no second
 * compute, no copy-pasted bonus/sign logic.
 *
 * Pins the caption's distinguishing properties against the ON FOOT strip's already-folded
 * numbers: it reads "GRANTS …" (this item's own contribution), replace/overwrite bonuses render
 * `=N` (never a naive `+N` that would misrepresent a SET as an ADD), and a gear item with no
 * damage/range/bonuses renders no caption at all rather than an empty one. Ported from the retired
 * `BrutalistPilotEditor.gearProfile.test.tsx` (`pilot-mech-pages` 3.3).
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

function buildPilot(gearIds: string[]): PilotData {
  const c = new LocalRosterController(compendium, ACTOR);
  const apply = (cmd: RosterCommand) => {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture setup failed: ${cmd.type}: ${res.error}`);
  };
  apply({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "ROOK", name: "", owner: ACTOR });
  for (const gearId of gearIds) apply({ type: "add_pilot_gear", actorId: ACTOR, pilotId: "p1", gearId });
  return c.getSnapshot().state.pilots["p1"] as PilotData;
}

describe("PILOT sheet EDIT — held pilot-gear rows surface their stat profile (Phase 2.2)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  function render(pilot: PilotData) {
    act(() => {
      root.render(<PilotSheetInEdit compendium={compendium} pilot={pilot} actorId={ACTOR} log={{ dispatched: [] }} />);
    });
  }

  /** The caption on the held-gear row named `name`, or `null` when it renders none. */
  function gearCaption(name: string): string | null {
    const row = [...container.querySelectorAll(".unit-sheet-lrow")].find((el) => el.querySelector(".unit-sheet-lrow-label")?.textContent === name);
    if (!row) throw new Error(`no held-gear row named "${name}"`);
    return row.querySelector(".unit-sheet-gear-grants")?.textContent ?? null;
  }

  test("armor's replace-mode bonuses render as set values (=N), additive HP as +N", () => {
    render(buildPilot(["pg_light_hardsuit"]));
    expect(gearCaption("Light Hardsuit")).toBe("GRANTS HP +3 · EVASION =10 · E-DEF =10 · SPEED =4");
  });

  test("a weapon's damage/range profile renders too, not just armor bonuses", () => {
    render(buildPilot(["pg_archaic_melee"]));
    expect(gearCaption("Archaic Melee")).toBe("GRANTS KINETIC 1 · THREAT 1");
  });

  test("plain description-only gear (no damage/range/bonuses) renders no caption", () => {
    render(buildPilot(["pg_camo_cloth"]));
    expect(gearCaption("Camo Cloth")).toBeNull();
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
