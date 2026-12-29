/**
 * The **rendered** side-change banner (`turn-presence` 2.3): it shows when the picking side changes,
 * not on mount, a re-render or a unit activating on the same side, lapses after 1.5 s, and never
 * renders under reduced motion.
 *
 * Mirrors `RoundHeader.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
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
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TurnBanner, TURN_BANNER_MS } = await import("./TurnBanner");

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

function unit(id: string, side: "pc" | "npc", x: number): Combatant {
  return {
    id,
    kind: side === "pc" ? "mech" : "npc",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: side },
    current: { hp: 10 },
    statuses: [],
    pos: squareCell(x, 0),
    controllerSlotId: side === "pc" ? "p1" : null,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const apply = (s: EncounterState, command: Parameters<typeof applyEncounter>[1]) => unwrap(applyEncounter(s, command)).state;

function mount(state: EncounterState): (next: EncounterState) => void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(TurnBanner, { state })));
  return (next) => act(() => root!.render(createElement(TurnBanner, { state: next })));
}

const banner = () => host!.querySelector('[data-testid="turn-banner"]');

const withSide = (s: EncounterState, side: "pc" | "npc"): EncounterState => ({ ...s, activation: { ...s.activation, activeSide: side } });

describe("TurnBanner", () => {
  test("the picking side changing shows SIDE' TURN on its side; mounting and re-rendering show nothing new", () => {
    const s = withSide(arena(unit("Ada", "pc", 0), unit("Raider", "npc", 5)), "pc");
    const rerender = mount(s);
    expect(banner()).toBeNull();
    const hostiles = withSide(s, "npc");
    rerender(hostiles);
    expect(banner()!.textContent).toBe("HOSTILES' TURN");
    expect(banner()!.classList.contains("is-npc")).toBe(true);
    act(() => root!.unmount());
    root = undefined;
    mount(hostiles);
    expect(banner()).toBeNull();
  });

  test("a unit activating on the side already picking shows nothing", () => {
    const s = withSide(arena(unit("Ada", "pc", 0), unit("Raider", "npc", 5)), "pc");
    const rerender = mount(s);
    rerender(apply(s, { type: "activate_unit", actorId: "gm", combatantId: "Ada" }));
    expect(banner()).toBeNull();
  });

  test("it lapses after 1.5 s and a re-render of the same side does not bring it back", () => {
    jest.useFakeTimers();
    try {
      const s = withSide(arena(unit("Ada", "pc", 0), unit("Raider", "npc", 5)), "npc");
      const rerender = mount(s);
      const lancers = withSide(s, "pc");
      rerender(lancers);
      expect(banner()!.textContent).toBe("LANCERS' TURN");
      act(() => jest.advanceTimersByTime(TURN_BANNER_MS - 100));
      expect(banner()).not.toBeNull();
      act(() => jest.advanceTimersByTime(200));
      expect(banner()).toBeNull();
      rerender({ ...lancers });
      expect(banner()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("under reduced motion it never renders", () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce"), media: q })) as unknown as typeof window.matchMedia;
    try {
      const s = withSide(arena(unit("Ada", "pc", 0)), "pc");
      const rerender = mount(s);
      rerender(withSide(s, "npc"));
      expect(banner()).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });
});
