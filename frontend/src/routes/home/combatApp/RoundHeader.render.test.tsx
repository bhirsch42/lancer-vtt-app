/**
 * The **rendered** round header (`turn-state-on-the-map` 1.5): the Wings row for GM and player, the
 * GM-only NEXT ROUND tab in both of its states, the "to act" list and its rows, and the SITREP row in
 * PLAY and EDIT. Each absence is paired with the presence that makes it mean something.
 *
 * Mirrors `protocolBadge.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { unwrap } from "@lancer-vtt/shared";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterCommand, type EncounterState, type SitrepConfig } from "@lancer-vtt/domain";
import type { EscEntry, EscLayers } from "../../../lib/encounter/escLayers";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { RoundHeader } = await import("./RoundHeader");
const { EscLayersContext } = await import("../../../lib/encounter/escLayers");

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

const SITREP: SitrepConfig = { type: "clear", roundLimit: 99, zones: [{ id: "lz", kind: "clear", rects: [{ x: 2, y: 2, w: 3, h: 3 }] }] };

/** An Esc registry that records what is registered. */
function recordingEsc(): EscLayers & { entries: EscEntry[] } {
  const entries: EscEntry[] = [];
  return {
    entries,
    register: (e) => entries.push(e),
    unregister: (id) => {
      const i = entries.findIndex((e) => e.id === id);
      if (i >= 0) entries.splice(i, 1);
    },
    raise: () => {},
    dismissTop: () => null,
    dismissIn: () => null,
  };
}

type Opts = { viewMode?: "edit" | "play"; isGm?: boolean; esc?: EscLayers; sent?: EncounterCommand[]; found?: string[]; panned?: string[] };

function mount(state: EncounterState, opts: Opts = {}): HTMLDivElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(
        EscLayersContext.Provider,
        { value: opts.esc ?? recordingEsc() },
        createElement(RoundHeader, {
        state,
        viewMode: opts.viewMode ?? "play",
        isGm: opts.isGm ?? true,
        actorId: opts.isGm === false ? "p1" : "gm",
        dispatch: (c: EncounterCommand) => opts.sent?.push(c),
        clearance: null,
        onFindUnit: (id: string) => opts.found?.push(id),
        onPanTo: (id: string) => opts.panned?.push(id),
        }),
      ),
    ),
  );
  return host;
}

const text = (el: Element | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const q = (el: HTMLElement, id: string) => el.querySelector(`[data-testid="${id}"]`);

describe("the Wings row", () => {
  test("GM and player both read LANCERS count · ROUND · HOSTILES count, with PICK on the active side", () => {
    const s = arena(unit("A", "pc", 0), unit("B", "pc", 1), unit("N", "npc", 5));
    for (const isGm of [true, false]) {
      const el = mount(s, { isGm });
      expect(text(q(el, "round-header-round"))).toBe("ROUND1");
      expect(text(q(el, "round-header-pc"))).toBe("LANCERS PICK0/2");
      expect(text(q(el, "round-header-npc"))).toBe("0/1 HOSTILES");
      act(() => root!.unmount());
      root = undefined;
    }
  });

  test("the player's header has the round but no NEXT ROUND tab; the GM's has both", () => {
    const s = arena(unit("A", "pc", 0));
    const player = mount(s, { isGm: false });
    expect(q(player, "round-header-round")).not.toBeNull();
    expect(q(player, "round-header-next")).toBeNull();
    act(() => root!.unmount());
    root = undefined;
    const gm = mount(s, { isGm: true });
    expect(q(gm, "round-header-next")).not.toBeNull();
  });
});

describe("the lit wing", () => {
  const lit = (el: HTMLElement) => [...(q(el, "round-header-plate")?.classList ?? [])].filter((c) => c.startsWith("is-lit-"));

  test("the picking side's half lights: LANCERS while pc picks, HOSTILES while npc picks", () => {
    const s = arena(unit("A", "pc", 0), unit("N", "npc", 5));
    expect(lit(mount(s))).toEqual(["is-lit-pc"]);
    act(() => root!.unmount());
    root = undefined;
    expect(lit(mount({ ...s, activation: { ...s.activation, activeSide: "npc" } }))).toEqual(["is-lit-npc"]);
  });

  test("a unit mid-turn keeps its side lit even when it is the last to act", () => {
    const s = unwrap(applyEncounter(arena(unit("A", "pc", 0)), { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
    expect(lit(mount(s))).toEqual(["is-lit-pc"]);
  });

  test("once the round can open, neither side is lit although activeSide still holds a value", () => {
    let s = arena(unit("A", "pc", 0));
    s = { ...s, activation: { ...s.activation, activated: ["A"], activationsUsed: { A: 1 } } };
    const el = mount(s);
    expect(s.activation.activeSide).toBe("pc");
    expect(text(q(el, "round-header-next"))).toBe("NEXT ROUND");
    expect(lit(el)).toEqual([]);
  });

  test("EDIT with a sitrep shows the plate with no wings and no lit class", () => {
    const withSitrep = unwrap(applyEncounter(arena(unit("A", "pc", 0)), { type: "set_sitrep", actorId: "gm", sitrep: SITREP })).state;
    const el = mount(withSitrep, { viewMode: "edit" });
    expect(q(el, "round-header-sitrep")).not.toBeNull();
    expect(q(el, "round-header-round")).toBeNull();
    expect(lit(el)).toEqual([]);
  });
});

describe("the active unit in the lit wing (Decision 1 C)", () => {
  const acting = (s: EncounterState, id: string) => unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: id })).state;

  test("the mid-turn unit is named in its side's wing; a click pans to it and does nothing else", () => {
    const panned: string[] = [];
    const found: string[] = [];
    const s = arena(unit("A", "pc", 0), unit("N", "npc", 5));
    const el = mount(acting({ ...s, activation: { ...s.activation, activeSide: "npc" } }, "N"), { panned, found });
    const name = q(el, "round-header-active") as HTMLButtonElement;
    expect(text(name)).toBe("▶ N");
    expect(q(el, "round-header-npc")!.contains(name)).toBe(true);
    act(() => name.click());
    expect(panned).toEqual(["N"]);
    expect(found).toEqual([]);
  });

  test("no unit is named while the side is only picking", () => {
    const el = mount(arena(unit("A", "pc", 0)));
    expect(q(el, "round-header-pc")).not.toBeNull();
    expect(q(el, "round-header-active")).toBeNull();
  });

  test("a unit absent from the viewer's frame reads ACTING, never its id, and is not a button", () => {
    const s = acting(arena(unit("A", "pc", 0), unit("secret-npc", "npc", 5)), "A");
    const { A: _gone, ...rest } = s.combatants;
    const el = mount({ ...s, combatants: rest }, { isGm: false });
    const name = q(el, "round-header-active")!;
    expect(text(name)).toBe("▶ ACTING");
    expect(name.tagName).toBe("SPAN");
  });
});

describe("NEXT ROUND and the to-act list", () => {
  test("with units still to act the tab reads `n TO ACT`, and a click lists them and registers an Esc layer-1 entry", () => {
    const esc = recordingEsc();
    const found: string[] = [];
    const s = arena(unit("A", "pc", 0), unit("N", "npc", 5));
    const el = mount(s, { esc, found });
    const tab = q(el, "round-header-next") as HTMLButtonElement;
    expect(text(tab)).toBe("2 TO ACT");
    expect(q(el, "round-header-toact")).toBeNull();
    act(() => tab.click());
    const rows = [...el.querySelectorAll('[data-testid="round-header-toact"] [role="menuitem"]')];
    expect(rows.map((r) => r.getAttribute("data-combatant-id"))).toEqual(["A", "N"]);
    expect(esc.entries.map((e) => [e.layer, e.id])).toEqual([["popover", "round-header-to-act"]]);
    act(() => (rows[1] as HTMLButtonElement).click());
    expect(found).toEqual(["N"]);
    expect(q(el, "round-header-toact")).toBeNull();
    expect(esc.entries).toEqual([]);
  });

  test("with every unit done the tab reads NEXT ROUND and a press sends end_round", () => {
    let s = arena(unit("A", "pc", 0));
    s = { ...s, activation: { ...s.activation, activated: ["A"], activationsUsed: { A: 1 } } };
    const sent: EncounterCommand[] = [];
    const el = mount(s, { sent });
    const tab = q(el, "round-header-next") as HTMLButtonElement;
    expect(text(tab)).toBe("NEXT ROUND");
    act(() => tab.click());
    expect(sent).toEqual([{ type: "end_round", actorId: "gm" }]);
  });
});

describe("the SITREP row", () => {
  test("PLAY shows it under the Wings row; with no sitrep it is absent and the Wings row stays", () => {
    const withSitrep = unwrap(applyEncounter(arena(unit("A", "pc", 0)), { type: "set_sitrep", actorId: "gm", sitrep: SITREP })).state;
    const el = mount(withSitrep);
    expect(text(q(el, "round-header-sitrep"))).toContain("SITREP · CLEAR THE LZ");
    expect(q(el, "round-header-round")).not.toBeNull();
    act(() => root!.unmount());
    root = undefined;
    const bare = mount(arena(unit("A", "pc", 0)));
    expect(q(bare, "round-header-round")).not.toBeNull();
    expect(q(bare, "round-header-sitrep")).toBeNull();
  });

  test("EDIT shows the SITREP row alone, and nothing at all without a sitrep", () => {
    const withSitrep = unwrap(applyEncounter(arena(unit("A", "pc", 0)), { type: "set_sitrep", actorId: "gm", sitrep: SITREP })).state;
    const el = mount(withSitrep, { viewMode: "edit" });
    expect(q(el, "round-header-sitrep")).not.toBeNull();
    expect(q(el, "round-header-round")).toBeNull();
    expect(q(el, "round-header-next")).toBeNull();
    act(() => root!.unmount());
    root = undefined;
    const bare = mount(arena(unit("A", "pc", 0)), { viewMode: "edit" });
    expect(q(bare, "round-header")).toBeNull();
  });
});

describe("COMBAT OVER (end_combat)", () => {
  test("the plate reads COMBAT OVER, nothing is lit, and the GM has no NEXT ROUND", () => {
    const live = arena(unit("A", "pc", 0), unit("N", "npc", 5));
    const ended = unwrap(applyEncounter(live, { type: "end_combat", actorId: "gm", at: "2026-10-04T20:00:00.000Z" })).state;
    for (const isGm of [true, false]) {
      const el = mount(ended, { isGm });
      expect(text(q(el, "round-header-round"))).toBe("COMBAT OVERAFTER ROUND 1");
      expect(q(el, "round-header-pc")).toBeNull();
      expect(q(el, "round-header-next")).toBeNull();
      expect(q(el, "round-header-plate")!.className).not.toContain("is-lit");
      act(() => root!.unmount());
      root = undefined;
    }
    // The same fight, live: the GM's header still offers the round flow.
    const el = mount(live, { isGm: true });
    expect(q(el, "round-header-next")).not.toBeNull();
    expect(q(el, "round-header-over")).toBeNull();
  });
});
