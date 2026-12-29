/**
 * The **rendered** WEAR & REPAIRS block (`between-encounter-flow` 2.1–2.3's component half): who
 * sees it (the owner and the GM, never another player), what the GM alone sees (Full Repair,
 * restore-wreck, reprint), the spend each control dispatches, the reasons a control is off (short
 * Repairs, and any live encounter closing the Rest), and the owner's Undo naming the pilot scope.
 * Each absence is paired with the presence that makes it mean something.
 *
 * Mirrors `combatApp/RoundHeader.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { ok, unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyRoster, pilotScope, type PilotData, type PrintedMechState, type RosterCommand, type RosterState } from "@lancer-vtt/domain";
import { printedMechMaxes } from "@lancer-vtt/rules";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { FULL_REPAIR_HINT, MechWearBlock, REST_LIVE_FIGHT_REASON } = await import("./MechWearBlock");

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

afterAll(() => {
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.unregister();
});

const compendium = loadCoreCompendium();
const OWNER = "alice";

function pilot(printed?: PrintedMechState): PilotData {
  return {
    id: "p1",
    callsign: "WHIZ",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: printed ? { m1: printed } : {},
    mechs: [{ id: "m1", name: "Everest One", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: OWNER,
  };
}

type Viewer = { actorId: string; isGm?: boolean; activeEncounterId?: string | null; pilotMaxHp?: number };
type Calls = { sent: RosterCommand[]; undone: string[]; banners: number };

function mount(p: PilotData, viewer: Viewer): { el: HTMLDivElement; calls: Calls } {
  const calls: Calls = { sent: [], undone: [], banners: 0 };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(MechWearBlock, {
        pilot: p,
        mechId: "m1",
        compendium,
        roster: {
          dispatch: (c: RosterCommand) => {
            calls.sent.push(c);
            return ok(undefined);
          },
          undo: (scope?: string) => {
            calls.undone.push(scope ?? "");
            return true;
          },
          undoState: () => ({ canUndo: true, canRedo: false, undoLabel: "spend_repairs", redoLabel: null }),
        },
        actorId: viewer.actorId,
        isGm: viewer.isGm ?? false,
        activeEncounterId: viewer.activeEncounterId ?? null,
        pilotMaxHp: viewer.pilotMaxHp ?? 6,
        onFullRepair: () => {
          calls.banners += 1;
        },
      }),
    ),
  );
  return { el: host, calls };
}

const text = (el: Element | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const control = (el: HTMLElement, key: string) => el.querySelector<HTMLButtonElement>(`[data-control="${key}"]`);
const wear = (el: HTMLElement) => el.querySelector('[data-testid="mech-wear"]');

describe("who sees the block", () => {
  test("the owner sees the wear and the spend controls; another player sees neither", () => {
    const worn = pilot({ hp: 10, stress: 3, repairsRemaining: 4 });
    const maxes = printedMechMaxes({ pilot: worn, mechId: "m1", compendium })!;
    const owner = mount(worn, { actorId: OWNER });
    expect(text(wear(owner.el)!.querySelector('[data-track="HP"]'))).toBe(`10/${maxes.maxHp}HP`);
    expect(text(wear(owner.el)!.querySelector('[data-track="REPAIRS"]'))).toBe(`4/${maxes.repairCapMax}REPAIRS`);
    expect(control(owner.el, "hp")!.disabled).toBe(false);
    act(() => root!.unmount());
    root = undefined;
    const other = mount(worn, { actorId: "bob" });
    expect(wear(other.el)).toBeNull();
    expect(other.el.querySelectorAll("button")).toHaveLength(0);
  });

  test("the GM sees Full Repair; the owner does not", () => {
    const worn = pilot({ hp: 10 });
    const owner = mount(worn, { actorId: OWNER });
    expect(control(owner.el, "hp")).not.toBeNull();
    expect(control(owner.el, "full")).toBeNull();
    act(() => root!.unmount());
    root = undefined;
    const gm = mount(worn, { actorId: "gm", isGm: true });
    expect(control(gm.el, "full")!.disabled).toBe(false);
    // RAW's term stays (Core p.82), with what it takes and what it restores beside it.
    expect(text(control(gm.el, "full"))).toBe("FULL REPAIR");
    expect(text(gm.el.querySelector('[data-section="full-repair"] .mwb-hint'))).toBe(FULL_REPAIR_HINT);
  });

  test("on a wreck the GM gets Restore wreck and Reprint, and the track spends are off", () => {
    const gm = mount(pilot({ destroyed: "wreck", repairsRemaining: 4 }), { actorId: "gm", isGm: true });
    expect(text(gm.el.querySelector(".mwb-destroyed"))).toBe("DESTROYED — WRECK");
    expect(control(gm.el, "restore")!.disabled).toBe(false);
    expect(control(gm.el, "reprint")!.disabled).toBe(false);
    expect(control(gm.el, "hp")!.title).toBe("Destroyed — restore or reprint it first");
  });
});

describe("the spends", () => {
  test("Restore HP dispatches the spend the reducer applies, and Undo walks the pilot scope", () => {
    const worn = pilot({ hp: 10, repairsRemaining: 4 });
    const { el, calls } = mount(worn, { actorId: OWNER });
    act(() => control(el, "hp")!.click());
    expect(calls.sent).toHaveLength(1);
    const roster: RosterState = { schemaVersion: 10, pilots: { p1: worn } };
    const applied = unwrap(applyRoster(roster, calls.sent[0]!, { compendium }));
    expect(applied.state.pilots.p1!.printedMechs.m1).toEqual({ repairsRemaining: 3 });
    act(() => [...el.querySelectorAll("button")].find((b) => text(b) === "Undo")!.click());
    expect(calls.undone).toEqual([pilotScope("p1")]);
  });

  test("a spend the Repairs cannot cover is off and says why", () => {
    const { el } = mount(pilot({ hp: 10, stress: 2, repairsRemaining: 1 }), { actorId: OWNER });
    expect(control(el, "stress")!.disabled).toBe(true);
    expect(control(el, "stress")!.title).toBe("Needs 2 Repairs, 1 left");
    // The 1-Repair HP spend is still affordable at the same count.
    expect(control(el, "hp")!.disabled).toBe(false);
  });
});

describe("the Rest gate", () => {
  test("every control is off while an encounter is active, and on without one", () => {
    const worn = pilot({ hp: 10, stress: 3, repairsRemaining: 4 });
    const rest = mount(worn, { actorId: "gm", isGm: true });
    expect(control(rest.el, "hp")!.disabled).toBe(false);
    expect(control(rest.el, "full")!.disabled).toBe(false);
    act(() => root!.unmount());
    root = undefined;
    const live = mount(worn, { actorId: "gm", isGm: true, activeEncounterId: "fight-a" });
    const controls = [...live.el.querySelectorAll<HTMLButtonElement>("[data-control]")];
    expect(controls.length).toBeGreaterThanOrEqual(4);
    for (const b of controls) {
      expect(b.disabled).toBe(true);
      expect(b.title).toBe(REST_LIVE_FIGHT_REASON);
    }
    expect(text(live.el.querySelector(".mwb-note"))).toBe(REST_LIVE_FIGHT_REASON);
  });
});

describe("REST and FULL REPAIR are their own sections", () => {
  const section = (el: HTMLElement, key: string) => el.querySelector<HTMLElement>(`[data-section="${key}"]`);

  test("REST holds the Rest and every Repair spend; FULL REPAIR holds the GM's one big button", () => {
    const worn = { ...pilot({ hp: 10, stress: 3, repairsRemaining: 4 }), currentHp: 1 };
    const gm = mount(worn, { actorId: "gm", isGm: true });
    const rest = section(gm.el, "rest")!;
    for (const key of ["rest", "hp", "structure", "stress"]) expect(rest.querySelector(`[data-control="${key}"]`)).not.toBeNull();
    expect(rest.querySelector('[data-control="full"]')).toBeNull();
    const full = section(gm.el, "full-repair")!;
    expect(full.querySelectorAll("[data-control]")).toHaveLength(1);
    expect(text(full.querySelector('[data-control="full"]'))).toBe("FULL REPAIR");
    expect(text(full.querySelector(".mwb-hint"))).toBe(FULL_REPAIR_HINT);
    act(() => root!.unmount());
    root = undefined;
    const owner = mount(worn, { actorId: OWNER });
    expect(section(owner.el, "rest")).not.toBeNull();
    expect(section(owner.el, "full-repair")).toBeNull();
  });

  test("Rest restores half the pilot's HP and says what it will be", () => {
    const worn = { ...pilot(), currentHp: 1 };
    const { el, calls } = mount(worn, { actorId: OWNER, pilotMaxHp: 7 });
    expect(text(control(el, "rest"))).toBe("Rest · pilot HP 1/7 → 5/7");
    act(() => control(el, "rest")!.click());
    expect(calls.sent).toEqual([{ type: "rest", actorId: OWNER, pilotId: "p1", maxHp: 7 }]);
  });

  test("Rest is off for a pilot at full HP", () => {
    const { el } = mount(pilot({ hp: 10 }), { actorId: OWNER });
    expect(control(el, "rest")!.disabled).toBe(true);
    expect(control(el, "rest")!.title).toBe("Pilot HP is full");
  });

  test("FULL REPAIR mends the mech AND the pilot's HP in one undo step, and plays the banner", () => {
    const worn = { ...pilot({ hp: 10 }), currentHp: 2 };
    const { el, calls } = mount(worn, { actorId: "gm", isGm: true });
    act(() => control(el, "full")!.click());
    expect(calls.sent).toEqual([
      {
        type: "batch",
        commands: [
          { type: "full_repair", actorId: "gm", pilotId: "p1", mechId: "m1" },
          { type: "set_pilot_hp", actorId: "gm", pilotId: "p1" },
        ],
      },
    ]);
    expect(calls.banners).toBe(1);
  });
});
