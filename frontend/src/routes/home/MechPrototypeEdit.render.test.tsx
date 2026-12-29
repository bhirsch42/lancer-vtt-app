/**
 * The MECH sheet's PROTOTYPE WEAPON block in EDIT (`MechPrototypeEdit.tsx`, `ll1-readiness` 1.9).
 * Drives the REAL `MechBuildSheet` against a REAL `LocalRosterController`
 * (`sheetEditHarness.fixtures.ts`): a click dispatches `set_mech_prototype`, the real reducer
 * applies it, and the sheet re-renders off the new record.
 *
 * Pins: the block shows only for an Engineer; the Limited stepper and ROLL (the host's COMMS roll,
 * stubbed here) set `limitedUses` without dropping the Revisions; Revisions need two picks before
 * anything is sent, and the held pair reaches the weapon row's frozen chips; rank 3 rolls 2d6.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file, and
// `GmSlots.flow.test.tsx`'s header for why (`frontend/src/domRealmContainment.pin.test.ts` enforces it).
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium, type Compendium } from "@lancer-vtt/compendium";
import type { MechData, PilotData, RosterCommand } from "@lancer-vtt/domain";
import { LocalRosterController } from "../../lib/roster/localRosterController";
import type { Root } from "react-dom/client";
import type { RollDice } from "./MechPrototypeEdit";

// Deferred: `react-dom` feature-detects `window` at module-load time.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const harness = await import("./sheetEditHarness.fixtures");

const compendium: Compendium = loadCoreCompendium();
const ACTOR = "alice";
const P = { actorId: ACTOR, pilotId: "p1" };

function makeController({ engineer, level = 3 }: { engineer: number; level?: number }): LocalRosterController {
  const c = new LocalRosterController(compendium, ACTOR);
  const cmds: RosterCommand[] = [
    { type: "create_pilot", ...P, callsign: "ROOK", name: "", owner: ACTOR },
    { type: "set_level", ...P, level },
    { type: "create_mech", ...P, mechId: "m1", loadoutId: "l1", name: "Everest" },
    { type: "select_frame", ...P, mechId: "m1", frameId: "mf_standard_pattern_i_everest" },
    ...(engineer > 0 ? [{ type: "set_talent_rank", ...P, talentId: "t_engineer", rank: engineer } as RosterCommand] : []),
  ];
  for (const cmd of cmds) {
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

function mount(controller: LocalRosterController, log: { dispatched: RosterCommand[] }, opts: { rollDice?: RollDice; editing?: boolean; onEditing?: (on: boolean) => void } = {}) {
  act(() => {
    root.render(<harness.EditingSheet compendium={compendium} controller={controller} actorId={ACTOR} pilotId="p1" mechId="m1" log={log} {...opts} />);
  });
}
const mechOf = (c: LocalRosterController): MechData => (c.getSnapshot().state.pilots["p1"] as PilotData).mechs[0]!;
const block = () => container.querySelector<HTMLElement>('section[aria-label="prototype weapon"]');
const button = (name: string) => Array.from(block()!.querySelectorAll("button")).find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
const click = (name: string) => {
  const b = button(name);
  if (!b) throw new Error(`no button "${name}"`);
  act(() => b.click());
};

describe("MECH sheet EDIT — PROTOTYPE WEAPON (ll1-readiness 1.9)", () => {
  test("no Engineer, no block", () => {
    mount(makeController({ engineer: 0 }), { dispatched: [] });
    // Positive witness: EDIT is on.
    expect(container.querySelector('[aria-label="Add system"]')).not.toBeNull();
    expect(block()).toBeNull();
  });

  test("rank 1: unrolled reads 1 use; + starts at the roll's floor; no Revisions offered", () => {
    const c = makeController({ engineer: 1, level: 1 });
    const log = { dispatched: [] as RosterCommand[] };
    mount(c, log);
    expect(block()!.textContent).toContain("LIMITED · 1D6+2");
    expect(block()!.textContent).toContain("NOT ROLLED · 1 USE IN PLAY");
    expect(block()!.querySelector('[aria-label="Revisions"]')).toBeNull();
    click("increment Limited uses");
    expect(log.dispatched).toEqual([{ type: "set_mech_prototype", ...P, mechId: "m1", prototype: { limitedUses: 3 } }]);
    expect(mechOf(c).prototype).toEqual({ limitedUses: 3 });
    expect(block()!.textContent).not.toContain("NOT ROLLED");
  });

  test("ROLL posts the rank's notation and sets the card's total, keeping the Revisions", async () => {
    const c = makeController({ engineer: 2 });
    act(() => void c.dispatch({ type: "set_mech_prototype", ...P, mechId: "m1", prototype: { revisions: ["optics", "computer"] } }));
    const rolled: [string, string][] = [];
    const rollDice: RollDice = async (notation, label) => {
      rolled.push([notation, label]);
      return 7;
    };
    const log = { dispatched: [] as RosterCommand[] };
    mount(c, log, { rollDice });
    await act(async () => button("ROLL 1D6+2")!.click());
    expect(rolled).toEqual([["1d6+2", "PROTOTYPE LIMITED · EVEREST"]]);
    expect(mechOf(c).prototype).toEqual({ revisions: ["optics", "computer"], limitedUses: 7 });
    expect(block()!.querySelector(".be-stepval")!.textContent).toBe("7");
  });

  test("a roll that does not come back says so and changes nothing", async () => {
    const c = makeController({ engineer: 1, level: 1 });
    const log = { dispatched: [] as RosterCommand[] };
    mount(c, log, { rollDice: async () => null });
    await act(async () => button("ROLL 1D6+2")!.click());
    expect(log.dispatched).toEqual([]);
    expect(block()!.textContent).toContain("The roll did not come back");
  });

  test("Revisions: one pick is a draft, the second sends the pair, and the weapon row shows them", () => {
    const c = makeController({ engineer: 2 });
    act(() => void c.dispatch({ type: "set_mech_prototype", ...P, mechId: "m1", prototype: { limitedUses: 5 } }));
    const log = { dispatched: [] as RosterCommand[] };
    mount(c, log);
    click("TWEAKED COMPUTER");
    expect(log.dispatched).toEqual([]);
    expect(block()!.textContent).toContain("PICK ONE MORE");
    click("TWEAKED OPTICS");
    // Rulebook order, whatever order they were clicked in.
    expect(log.dispatched).toEqual([{ type: "set_mech_prototype", ...P, mechId: "m1", prototype: { revisions: ["optics", "computer"], limitedUses: 5 } }]);
    expect(mechOf(c).prototype).toEqual({ revisions: ["optics", "computer"], limitedUses: 5 });
    expect(button("TWEAKED OPTICS")!.getAttribute("aria-pressed")).toBe("true");
    // The frozen weapon carries them: Prototype Weapon II's row shows the Optics and Computer chips.
    const row = Array.from(container.querySelectorAll<HTMLElement>(".unit-sheet-lrow")).find((r) => r.textContent?.includes("Prototype Weapon II"));
    expect(row?.textContent).toContain("+1 ACCURACY");
    expect(row?.textContent).toContain("SMART");
  });

  test("unpicking one of a held pair drops the record's Revisions and leaves the other as the draft", () => {
    const c = makeController({ engineer: 2 });
    act(() => void c.dispatch({ type: "set_mech_prototype", ...P, mechId: "m1", prototype: { revisions: ["optics", "shielding"], limitedUses: 4 } }));
    const log = { dispatched: [] as RosterCommand[] };
    mount(c, log);
    click("TWEAKED OPTICS");
    expect(mechOf(c).prototype).toEqual({ limitedUses: 4 });
    expect(button("STRIPPED SHIELDING")!.className).toContain("is-draft");
    click("TWEAKED COMPUTER");
    expect(mechOf(c).prototype).toEqual({ revisions: ["computer", "shielding"], limitedUses: 4 });
  });

  test("TYPE and DAMAGE: a pick is sent with the rest of the record, the held chip unpicks, and the row's reach follows", () => {
    const c = makeController({ engineer: 1, level: 1 });
    act(() => void c.dispatch({ type: "set_mech_prototype", ...P, mechId: "m1", prototype: { limitedUses: 6 } }));
    mount(c, { dispatched: [] });
    expect(block()!.textContent).toContain("TYPE · THREAT 1 AND RANGE 10");
    expect(block()!.textContent).toContain("DAMAGE · VARIABLE, PICKED PER ATTACK");
    click("MELEE");
    click("ENERGY");
    expect(mechOf(c).prototype).toEqual({ weaponType: "Melee", damageType: "energy", limitedUses: 6 });
    expect(block()!.textContent).toContain("TYPE · THREAT 1");
    const row = () => Array.from(container.querySelectorAll<HTMLElement>(".unit-sheet-lrow")).find((r) => r.textContent?.includes("Prototype Weapon I"))!;
    expect(row().querySelector(".unit-sheet-lrow-meta")!.textContent).toContain("Threat 1");
    expect(row().querySelector(".unit-sheet-lrow-meta")!.textContent).not.toContain("Range 10");
    click("RIFLE");
    expect(mechOf(c).prototype?.weaponType).toBe("Rifle");
    expect(row().querySelector(".unit-sheet-lrow-meta")!.textContent).toContain("Range 10");
    expect(row().querySelector(".unit-sheet-lrow-meta")!.textContent).not.toContain("Threat 1");
    click("ENERGY");
    expect(mechOf(c).prototype).toEqual({ weaponType: "Rifle", limitedUses: 6 });
  });

  test("rank 3 rolls 2d6 and the stepper stops at 12", () => {
    const c = makeController({ engineer: 3, level: 5 });
    act(() => void c.dispatch({ type: "set_mech_prototype", ...P, mechId: "m1", prototype: { limitedUses: 12 } }));
    mount(c, { dispatched: [] }, { rollDice: async () => 9 });
    expect(button("ROLL 2D6")).toBeDefined();
    expect(button("increment Limited uses")!.disabled).toBe(true);
  });
});

describe("MECH sheet — the prototype re-roll prompt (ll1-readiness 3.4)", () => {
  const band = () => container.querySelector<HTMLElement>('[aria-label="Prototype re-roll"]');
  const bandButton = (name: string) => Array.from(band()!.querySelectorAll("button")).find((b) => b.textContent === name);
  const fullRepair = (c: LocalRosterController) =>
    act(() => {
      const res = c.dispatch({ type: "full_repair", ...P, mechId: "m1" });
      if (!res.ok) throw new Error(res.error);
      harness.rerenderSheet();
    });

  test("a Full Repair marks the roll due: the band shows out of EDIT, and ROLL sets the uses and clears it, Revisions kept", async () => {
    const c = makeController({ engineer: 2 });
    act(() => void c.dispatch({ type: "apply_printed_mech_state", ...P, mechId: "m1", hp: 3 }));
    act(() => void c.dispatch({ type: "set_mech_prototype", ...P, mechId: "m1", prototype: { revisions: ["optics", "computer"], limitedUses: 6 } }));
    const reviews: boolean[] = [];
    mount(c, { dispatched: [] }, { rollDice: async () => 4, editing: false, onEditing: (on) => reviews.push(on) });
    // Positive witness first: the sheet is up, and no roll is owed yet.
    expect(container.querySelector(".unit-sheet-build")).not.toBeNull();
    expect(band()).toBeNull();
    fullRepair(c);
    expect(band()!.textContent).toContain("FULL REPAIR · RE-ROLL THE PROTOTYPE'S LIMITED (NOW 6)");
    act(() => bandButton("REVIEW")!.click());
    expect(reviews).toEqual([true]);
    await act(async () => bandButton("ROLL 1D6+2")!.click());
    expect(mechOf(c).prototype).toEqual({ revisions: ["optics", "computer"], limitedUses: 4 });
    expect(band()).toBeNull();
  });

  test("an edit other than the Limited keeps the roll due", () => {
    const c = makeController({ engineer: 1, level: 1 });
    act(() => void c.dispatch({ type: "set_mech_prototype", ...P, mechId: "m1", prototype: { limitedUses: 5 } }));
    act(() => void c.dispatch({ type: "apply_printed_mech_state", ...P, mechId: "m1", hp: 3 }));
    mount(c, { dispatched: [] });
    fullRepair(c);
    expect(block()!.textContent).toContain("RE-ROLL DUE · FULL REPAIR");
    click("MELEE");
    expect(mechOf(c).prototype).toEqual({ weaponType: "Melee", limitedUses: 5, rerollDue: true });
    // In EDIT the band has no REVIEW: the block is already open.
    expect(band()).not.toBeNull();
    expect(bandButton("REVIEW")).toBeUndefined();
    click("increment Limited uses");
    expect(mechOf(c).prototype).toEqual({ weaponType: "Melee", limitedUses: 6 });
  });

  test("never rolled: the band asks for the first roll; no Engineer, no band", () => {
    mount(makeController({ engineer: 1, level: 1 }), { dispatched: [] }, { editing: false });
    expect(band()!.textContent).toContain("PROTOTYPE · ROLL ITS LIMITED USES (1 UNTIL ROLLED)");
    mount(makeController({ engineer: 0 }), { dispatched: [] }, { editing: false });
    expect(container.querySelector(".unit-sheet-build")).not.toBeNull();
    expect(band()).toBeNull();
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
