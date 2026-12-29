/**
 * The **rendered** FULL REPAIR SQUAD control on the GM's ROSTER page: it arms a confirm listing
 * each lancer (never a GM-built pilot), the confirm dispatches ONE `full_repair_squad` naming the
 * lancers, an encounter on the table warns in the confirm, UNDO walks the `squad-repair` scope,
 * and a squad with nothing to repair leaves the button off with the reason.
 *
 * Mirrors `MechWearBlock.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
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
import { applyRoster, emptyRoster, squadRepairScope, type RosterCommand, type RosterState } from "@lancer-vtt/domain";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SquadRepairBar, SQUAD_REPAIR_LIVE_WARNING } = await import("./SquadRepairBar");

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

const GM = "gm";

function run(cmds: RosterCommand[]): RosterState {
  let s = emptyRoster();
  for (const c of cmds) s = unwrap(applyRoster(s, c)).state;
  return s;
}

/** Two lancers (alice's ROOK hurt, bob's GHOST fine) and a GM-built AURELIO, hurt. */
function roster(hurt = true): RosterState {
  return run([
    { type: "create_pilot", actorId: GM, pilotId: "p1", callsign: "Rook", name: "A", owner: "alice" },
    { type: "create_mech", actorId: GM, pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Bus" },
    ...(hurt ? [{ type: "apply_printed_mech_state", actorId: GM, pilotId: "p1", mechId: "m1", hp: 3 } satisfies RosterCommand] : []),
    { type: "create_pilot", actorId: GM, pilotId: "p2", callsign: "Ghost", name: "B", owner: "bob" },
    { type: "create_pilot", actorId: GM, pilotId: "p3", callsign: "Aurelio", name: "C", owner: null },
    { type: "set_pilot_hp", actorId: GM, pilotId: "p3", hp: 1 },
  ]);
}

type Calls = { sent: RosterCommand[]; undone: string[]; banners: string[] };

function mount(state: RosterState, activeEncounterId: string | null = null): { el: HTMLDivElement; calls: Calls } {
  const calls: Calls = { sent: [], undone: [], banners: [] };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(SquadRepairBar, {
        roster: {
          state,
          dispatch: (c: RosterCommand) => {
            calls.sent.push(c);
            return ok(undefined);
          },
          undo: (scope?: string) => {
            calls.undone.push(scope ?? "");
            return true;
          },
          undoState: () => ({ canUndo: true, canRedo: false, undoLabel: "full_repair_squad", redoLabel: null }),
        },
        actorId: GM,
        playerSlotIds: new Set(["alice", "bob"]),
        activeEncounterId,
        onRepaired: (sub: string) => calls.banners.push(sub),
      }),
    ),
  );
  return { el: host, calls };
}

const text = (el: Element | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const control = (el: HTMLElement, key: string) => el.querySelector<HTMLButtonElement>(`[data-control="${key}"]`);
const click = (b: HTMLButtonElement | null) => act(() => b!.click());

describe("FULL REPAIR SQUAD", () => {
  test("the confirm lists each lancer, and confirming dispatches ONE command naming them", () => {
    const { el, calls } = mount(roster());
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    click(control(el, "squad-repair"));
    const lines = [...el.querySelectorAll("[data-pilot]")].map(text);
    expect(lines).toEqual(["GHOST: no mech; pilot HP full", "ROOK: Bus repaired; pilot HP full"]);
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(calls.sent).toEqual([]);
    click(control(el, "squad-repair-confirm"));
    expect(calls.sent).toEqual([{ type: "full_repair_squad", actorId: GM, pilotIds: ["p2", "p1"] }]);
    expect(calls.banners).toEqual(["SQUAD · 2 PILOTS"]);
    expect(el.querySelector('[role="dialog"]')).toBeNull();
  });

  // ll1-readiness 3.8: a Full Repair marks a rolled prototype's Limited for a re-roll (Core p.98),
  // so the confirm names the mechs that will owe one.
  test("the confirm names a mech whose prototype will owe its Limited re-roll", () => {
    const state = unwrap(applyRoster(roster(), { type: "set_mech_prototype", actorId: GM, pilotId: "p1", mechId: "m1", prototype: { weaponType: "Rifle", limitedUses: 5 } })).state;
    const { el } = mount(state);
    click(control(el, "squad-repair"));
    const lines = [...el.querySelectorAll("[data-pilot]")].map(text);
    expect(lines).toEqual(["GHOST: no mech; pilot HP full", "ROOK: Bus repaired, owes its prototype re-roll; pilot HP full"]);
  });

  test("an encounter on the table warns in the confirm", () => {
    const { el } = mount(roster(), "enc-1");
    click(control(el, "squad-repair"));
    expect(text(el.querySelector('[role="alert"]'))).toBe(SQUAD_REPAIR_LIVE_WARNING);
    expect(text(control(el, "squad-repair-confirm"))).toBe("REPAIR ANYWAY");
  });

  test("UNDO walks the squad-repair scope", () => {
    const { el, calls } = mount(roster());
    click(control(el, "squad-repair-undo"));
    expect(calls.undone).toEqual([squadRepairScope()]);
  });

  test("a squad with nothing to repair leaves the button off, though a GM-built pilot is hurt", () => {
    const { el } = mount(roster(false));
    expect(control(el, "squad-repair")!.disabled).toBe(true);
    expect(text(el.querySelector(".gms-squad-repair-hint"))).toBe("The squad is already fully repaired");
  });
});
