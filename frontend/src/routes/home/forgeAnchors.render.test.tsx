/**
 * Every FORGE anchor is on its sheet in EDIT (`forgeGuide.ts`'s `ANCHOR_PAGE`, `decisions/0204`):
 * the PILOT sheet carries the callsign and each pilot section, the MECH sheet FRAME, WEAPONS and
 * SYSTEMS. Each anchor holds a control a jump can focus. And the MECH sheet paints the Loadout
 * signals on its own heads, as the PILOT sheet does its sections (`forge-fab` 2.2).
 *
 * The sheets run over the real reducer (`EditingSheet`), so the flags are the advisor's answers.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `GmSlots.flow.test.tsx`'s header for why (`frontend/src/domRealmContainment.pin.test.ts` enforces it).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { RosterCommand } from "@lancer-vtt/domain";
import type { Root } from "react-dom/client";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import { ANCHOR_ATTR, ANCHOR_PAGE, type BuildAnchor } from "./forgeGuide";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EditingSheet } = await import("./sheetEditHarness.fixtures");
const { anchorFocusTarget } = await import("./forgeJump");

const compendium = loadCoreCompendium();
const ACTOR = "alice";
const L = { actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1" };

function controller({ frame, active = true }: { frame: boolean; active?: boolean }): LocalRosterController {
  const c = new LocalRosterController(compendium, ACTOR);
  const apply = (cmd: RosterCommand) => {
    const res = c.dispatch(cmd);
    if (!res.ok) throw new Error(`fixture: ${cmd.type}: ${res.error}`);
  };
  apply({ type: "create_pilot", actorId: ACTOR, pilotId: "p1", callsign: "", name: "", owner: ACTOR });
  apply({ type: "set_level", actorId: ACTOR, pilotId: "p1", level: 3 });
  apply({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Mech 1" });
  if (frame) {
    apply({ type: "select_frame", ...L, frameId: "mf_standard_pattern_i_everest" });
    // Main filled; Flex and Heavy empty; no systems: SP and mounts left.
    apply({ type: "equip_weapon", ...L, mountIdx: 0, slotIdx: 0, weaponId: "mw_assault_rifle" });
  }
  if (!active) {
    apply({ type: "create_mech", actorId: ACTOR, pilotId: "p1", mechId: "m2", loadoutId: "l2", name: "Mech 2" });
    apply({ type: "set_active_mech", actorId: ACTOR, pilotId: "p1", mechId: "m2" });
  }
  return c;
}

describe("FORGE anchors on the sheets in EDIT", () => {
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

  const render = (c: LocalRosterController, mechId?: string) =>
    act(() => {
      root.render(<EditingSheet compendium={compendium} controller={c} actorId={ACTOR} pilotId="p1" {...(mechId !== undefined ? { mechId } : {})} />);
    });

  const anchors = (): string[] => [...container.querySelectorAll(`[${ANCHOR_ATTR}]`)].map((el) => el.getAttribute(ANCHOR_ATTR)!).sort();
  const expected = (page: "pilot" | "mech") =>
    (Object.keys(ANCHOR_PAGE) as BuildAnchor[]).filter((a) => ANCHOR_PAGE[a] === page).sort();

  /** The control a jump focuses: the anchor's marked control, else its first enabled one. */
  const focusTarget = (anchor: BuildAnchor) => {
    const el = container.querySelector(`[${ANCHOR_ATTR}="${anchor}"]`);
    return el ? anchorFocusTarget(el) : null;
  };

  test("the PILOT sheet carries the callsign and every pilot section, each with a control to focus", () => {
    render(controller({ frame: false }));
    expect(anchors()).toEqual(expected("pilot"));
    expect(focusTarget("callsign")?.getAttribute("aria-label")).toBe("Callsign");
    // HULL at 0: decrement is disabled, so the first control a jump can focus is increment.
    expect(focusTarget("hase")?.getAttribute("aria-label")).toBe("increment Hull");
    // A section with an ＋ ADD focuses it, not a held row's ✕.
    expect(focusTarget("triggers")?.getAttribute("aria-label")).toBe("Add skill trigger");
    expect(focusTarget("pilot-gear")?.getAttribute("aria-label")).toBe("Add weapon");
    for (const anchor of expected("pilot")) expect(focusTarget(anchor)).toBeTruthy();
  });

  test("the MECH sheet carries FRAME, WEAPONS and SYSTEMS, each with a control to focus", () => {
    render(controller({ frame: true }), "m1");
    expect(anchors()).toEqual(expected("mech"));
    expect(focusTarget("mech-frame")?.textContent).toBe("CHANGE FRAME");
    expect(focusTarget("mech-systems")?.getAttribute("aria-label")).toBe("Add system");
    expect(focusTarget("mech-weapons")?.textContent).toContain("EQUIP");
  });

  test("a frameless mech still carries FRAME, on SELECT FRAME", () => {
    render(controller({ frame: false }), "m1");
    expect(focusTarget("mech-frame")?.textContent).toBe("SELECT FRAME");
  });

  /** A MECH head's flag: `[severity, ...reasons]`, or `[]`. */
  function headFlag(title: string): string[] {
    const head = [...container.querySelectorAll(".unit-sheet-lgroup-head")].find((h) => h.querySelector(".unit-sheet-lgroup-title")?.textContent === title);
    if (!head) throw new Error(`no ${title} head`);
    const severity = head.classList.contains("is-flag-warn") ? "warn" : head.classList.contains("is-flag-todo") ? "todo" : null;
    return severity === null ? [] : [severity, ...(head.getAttribute("title") ?? "").split("\n")];
  }

  test("the MECH sheet flags its Loadout work on WEAPONS and SYSTEMS", () => {
    render(controller({ frame: true }), "m1");
    // Everest (core p.104): Main filled, Flex and Heavy empty; SP is the frame's 6 plus GRIT (+2 at
    // LL3), and no system is installed.
    expect(headFlag("WEAPONS")).toEqual(["todo", "▲ 2 empty mounts"]);
    expect(headFlag("SYSTEMS")).toEqual(["todo", "▲ 8 unspent system points (0/8 SP)"]);
  });

  test("a mech that is not the active one carries no Loadout flags: the advisor reads the active mech", () => {
    render(controller({ frame: true, active: false }), "m1");
    expect(headFlag("WEAPONS")).toEqual([]);
    expect(headFlag("SYSTEMS")).toEqual([]);
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
