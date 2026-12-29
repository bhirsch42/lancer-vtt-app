/**
 * The **rendered** inspector turn controls (`turn-state-on-the-map` 3.3): the state line, END TURN
 * (which passes a READY unit, `turn-presence` Phase 3) for a unit's controllers and the GM, its
 * confirm while actions are left, and the GM's START TURN on a player-owned unit only. Every absence
 * is paired with the presence beside it that proves the header rendered.
 *
 * Mirrors `protocolBadge.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, jest, test } from "bun:test";
import type { Root } from "react-dom/client";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import type { UseEncounter } from "../useEncounter";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TurnControls } = await import("./TurnControls");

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

function unit(id: string, side: "pc" | "npc", owner: string | null): Combatant {
  return {
    id,
    kind: side === "pc" ? "mech" : "npc",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: side },
    current: { hp: 10 },
    statuses: [],
    pos: squareCell(0, 0),
    controllerSlotId: owner,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

type Viewer = { actorId: string; isGm: boolean };
const GM: Viewer = { actorId: "gm", isGm: true };
const P1: Viewer = { actorId: "p1", isGm: false };

function mount(state: EncounterState, id: string, opts: Viewer & { sent?: EncounterCommand[]; onEndTurn?: () => void }): HTMLDivElement {
  const { sent = [], onEndTurn = () => {}, ...viewer } = opts;
  const encounter = { isGm: viewer.isGm, dispatch: (c: EncounterCommand) => sent.push(c) } as unknown as UseEncounter;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(TurnControls, { combatantId: id, state, actorId: viewer.actorId, encounter, canControl: true, isActiveActor: state.activation.turn.phase === "acting" && state.activation.turn.actor === id, onEndTurn, noun: "mech" }),
    ),
  );
  return host;
}

const buttons = (el: HTMLElement): string[] => [...el.querySelectorAll("button")].map((b) => b.textContent ?? "");
const stateLine = (el: HTMLElement): string => el.querySelector('[data-testid="inspector-turn-state"]')?.textContent ?? "";

describe("TurnControls", () => {
  test("a player sees READY and END TURN on their own mech; it confirms, then sends activate_unit then end_turn", () => {
    const sent: EncounterCommand[] = [];
    const el = mount(arena(unit("A", "pc", "p1")), "A", { ...P1, sent });
    expect(stateLine(el)).toBe("READY");
    expect(buttons(el)).toEqual(["END TURN"]);
    act(() => el.querySelector("button")!.click());
    expect(sent).toEqual([]);
    expect(buttons(el)).toEqual(["ARE YOU SURE? YOU HAVE ACTIONS LEFT"]);
    act(() => el.querySelector("button")!.click());
    expect(sent).toEqual([
      { type: "activate_unit", actorId: "p1", combatantId: "A" },
      { type: "end_turn", actorId: "p1", combatantId: "A" },
    ]);
  });

  test("a player sees the state line but no END TURN on a mech someone else owns", () => {
    const el = mount(arena(unit("A", "pc", "p1"), unit("B", "pc", "p2")), "B", P1);
    expect(stateLine(el)).toBe("READY");
    expect(buttons(el)).toEqual([]);
  });

  test("the GM gets START TURN and END TURN on a player-owned READY mech", () => {
    const sent: EncounterCommand[] = [];
    const el = mount(arena(unit("A", "pc", "p1")), "A", { ...GM, sent });
    expect(buttons(el)).toEqual(["START TURN", "END TURN"]);
    act(() => el.querySelector("button")!.click());
    expect(sent).toEqual([{ type: "activate_unit", actorId: "gm", combatantId: "A" }]);
  });

  test("the GM gets END TURN but no START TURN on a GM-owned unit (acting starts its turn)", () => {
    const s = arena(unit("A", "pc", "p1"), unit("N", "npc", null));
    const el = mount({ ...s, activation: { ...s.activation, activeSide: "npc" } }, "N", GM);
    expect(stateLine(el)).toBe("READY");
    expect(buttons(el)).toEqual(["END TURN"]);
  });

  test("ACTIVE: END TURN confirms while actions are left and ends in one click once none are", () => {
    let ends = 0;
    const acting = unwrap(applyEncounter(arena(unit("A", "pc", "p1")), { type: "activate_unit", actorId: "p1", combatantId: "A" })).state;
    const el = mount(acting, "A", { ...P1, onEndTurn: () => ends++ });
    expect(stateLine(el)).toBe("ACTIVE");
    act(() => el.querySelector("button")!.click());
    expect([ends, buttons(el)]).toEqual([0, ["ARE YOU SURE? YOU HAVE ACTIONS LEFT"]]);
    act(() => el.querySelector("button")!.click());
    expect(ends).toBe(1);
    act(() => root!.unmount());
    root = undefined;
    const turn = acting.activation.turn;
    if (turn.phase !== "acting") throw new Error("not acting");
    const spent: EncounterState = { ...acting, activation: { ...acting.activation, turn: { ...turn, budget: { ...turn.budget, actions: 0 } } } };
    const el2 = mount(spent, "A", { ...P1, onEndTurn: () => ends++ });
    act(() => el2.querySelector("button")!.click());
    expect(ends).toBe(2);
  });

  test("the arm lapses after 4 s", () => {
    jest.useFakeTimers();
    try {
      const sent: EncounterCommand[] = [];
      const el = mount(arena(unit("A", "pc", "p1")), "A", { ...P1, sent });
      act(() => el.querySelector("button")!.click());
      act(() => jest.advanceTimersByTime(4100));
      expect(buttons(el)).toEqual(["END TURN"]);
      act(() => el.querySelector("button")!.click());
      expect(sent).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  test("ON DECK offers nothing; an ELITE's line carries TURN n/m", () => {
    const elite = unit("N", "npc", null);
    elite.base.extraActivations = 1;
    const s = arena(unit("A", "pc", "p1"), elite);
    const el = mount(s, "N", GM);
    expect(stateLine(el)).toBe("ON DECK · TURN 1/2");
    expect(buttons(el)).toEqual([]);
  });
});
