/**
 * **The unit column, rendered** (`projects/unit-panel.md` 1.7): the unit panel follows the selection
 * and previews a hovered unit, the menu shows only for a unit the viewer controls, and the panel
 * masks through the real `projectForDisplay`. The harness wires the column the way `CombatApp.tsx`
 * does: `unitPanelFor` for the panel, `commandMenuUnitFor` over `commandMenuStateFor` for the menu
 * (a stand-in element, since the real menu has its own tests).
 *
 * Every read returns text, a count or a boolean, never a node: a failed assertion on a live
 * happy-DOM element hangs the run (`agents/memories/dom-node-assertions-hang-on-failure.md`).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { applyEncounter, controlsCombatant, emptyEncounter, squareCell, type ActorRole, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { commandMenuStateFor, commandMenuUnitFor } from "../../../lib/encounter/commandMenuActions";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { UnitColumn, unitPanelFor, PANEL_LEAVE_MS } = await import("./UnitColumn");
const { SCAN_HINT } = await import("../../../lib/encounter/UnitIntelCard");
const { MENU_ENTER_PASSTHROUGH_MS } = await import("../../../lib/encounter/CommandMenuPresence");

const ALICE = "alice";
const GM = "gm";

const weapon = (id: string, val: number): WeaponProfile => ({
  id,
  name: id.toUpperCase(),
  damage: { count: 1, sides: 6, bonus: 2, type: "kinetic" },
  range: [{ kind: "range", val }],
  ap: false,
  overkill: false,
  reliable: 0,
});

const MECH: Combatant = {
  id: "mine",
  kind: "mech",
  name: "Everest",
  controllerSlotId: ALICE,
  base: { allegiance: "pc", maxHp: 10, maxHeat: 6, maxStructure: 4, maxStress: 4, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons: [weapon("rifle", 10), weapon("sword", 1)] },
  current: { hp: 10, heat: 0 },
  statuses: [],
  pos: null,
};
const NPC: Combatant = {
  id: "npc",
  kind: "npc",
  name: "Assault",
  controllerSlotId: null,
  base: { allegiance: "npc", maxHp: 12, maxHeat: 8, maxStructure: 1, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, sensors: 10, saveTarget: 11, weapons: [weapon("carbine", 5)] },
  current: { hp: 12, heat: 0 },
  statuses: [],
  pos: null,
};

/** The mech placed and acting (its menu enabled for Alice), the NPC placed and never disclosed. */
function arena(): EncounterState {
  let s = emptyEncounter("enc-1", "Arena", "2d-square");
  for (const [c, x] of [[MECH, 2], [NPC, 10]] as const) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: GM, combatantId: c.id, to: squareCell(x, 2) })).state;
  }
  s = unwrap(applyEncounter(s, { type: "set_disclosure", actorId: GM, combatantId: NPC.id, disclosure: "class" })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: MECH.id })).state;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

type View = { state: EncounterState; role: ActorRole; selectedId: string | null; hoverId: string | null };

/** The column as `CombatApp` wires it, for one viewer. */
function Column({ state, role, selectedId, hoverId }: View) {
  const viewerSlot = role === "gm" ? null : ALICE;
  const menu = commandMenuUnitFor({
    state,
    selectedId,
    stateOf: (c) => commandMenuStateFor({ combatant: c, state, canControl: role === "gm" || controlsCombatant(c, ALICE), viewer: { actorId: viewerSlot, isGm: role === "gm" } }),
  });
  const menuUnitId = menu?.unit.id ?? null;
  const panel = unitPanelFor({
    state,
    anchor: { hoverId, selectedId },
    viewer: { viewerSlot, role, identityOf: (c) => ({ name: c.name, kindLine: [], templates: [], side: c.base.allegiance, hidden: false }) },
  });
  return createElement(UnitColumn, { slotRef: () => {}, panel, menu: menuUnitId && createElement("div", { className: "tcm", "data-unit-id": menuUnitId }) });
}

function mount(view: View): (next: Partial<View>) => void {
  host = document.createElement("div");
  host.className = "combat-app";
  document.body.appendChild(host);
  root = createRoot(host);
  let current = view;
  act(() => root!.render(createElement(Column, current)));
  return (next) => {
    current = { ...current, ...next };
    act(() => root!.render(createElement(Column, current)));
  };
}

const h = () => host!;
const cards = () => [...h().querySelectorAll<HTMLElement>(".unit-column-panel:not(.is-leaving) > .uic")];
/** The shown card: its unit, whether it is marked a preview, and whether it lets the pointer through. */
const shown = () => {
  const [c] = cards();
  return c ? { unit: c.dataset.unitId ?? null, preview: c.classList.contains("is-preview"), tag: c.querySelector(".uic-tag")?.textContent ?? null, hover: c.closest(".unit-column-panel")!.classList.contains("is-hover") } : null;
};
const menuUnit = () => h().querySelector<HTMLElement>(".unit-column-menu .tcm")?.dataset.unitId ?? null;
const text = (sel: string) => h().querySelector(sel)?.textContent ?? null;
const order = () => [...h().querySelector(".unit-column")!.children].map((c) => c.className.split(" ")[0]);

describe("UnitColumn — the panel follows the selection", () => {
  test("the selection's card stays with nothing hovered, under its menu, in column order", () => {
    mount({ state: arena(), role: "player", selectedId: MECH.id, hoverId: null });
    expect(shown()).toEqual({ unit: MECH.id, preview: false, tag: null, hover: false });
    expect(menuUnit()).toBe(MECH.id);
    expect(order()).toEqual(["unit-column-menu", "tcm-tgt-slot", "unit-column-panel"]);
  });

  test("a hovered unit shows as a marked preview, and leaving it brings the selection back", () => {
    const set = mount({ state: arena(), role: "player", selectedId: MECH.id, hoverId: null });
    set({ hoverId: NPC.id });
    expect(shown()).toEqual({ unit: NPC.id, preview: true, tag: "HOVER", hover: true });
    // The menu stays the selection's during a preview, and so does its place: the selection's card,
    // hidden and inert, holds the panel's height under the preview.
    expect(menuUnit()).toBe(MECH.id);
    const hold = h().querySelector<HTMLElement>(".unit-column-panel.is-over > .unit-column-hold[inert] > .uic");
    expect(hold?.dataset.unitId).toBe(MECH.id);
    set({ hoverId: null });
    expect(shown()).toEqual({ unit: MECH.id, preview: false, tag: null, hover: false });
    expect(h().querySelector(".unit-column-hold")).toBeNull();
  });

  test("a card that just came up lets the pointer through for the menu's enter window, so a double-click reaches the token", async () => {
    const set = mount({ state: arena(), role: "player", selectedId: null, hoverId: null });
    set({ selectedId: MECH.id });
    expect(h().querySelector(".unit-column-panel")?.classList.contains("is-entering")).toBe(true);
    await act(async () => {
      await new Promise((r) => setTimeout(r, MENU_ENTER_PASSTHROUGH_MS + 50));
    });
    expect(h().querySelector(".unit-column-panel")?.classList.contains("is-entering")).toBe(false);
  });

  test("hovering the selected unit itself is no preview", () => {
    mount({ state: arena(), role: "player", selectedId: MECH.id, hoverId: MECH.id });
    expect(shown()).toEqual({ unit: MECH.id, preview: false, tag: null, hover: false });
  });

  test("with nothing selected, a hover shows its card unmarked, still pointer-transparent", () => {
    mount({ state: arena(), role: "player", selectedId: null, hoverId: NPC.id });
    expect(shown()).toEqual({ unit: NPC.id, preview: false, tag: null, hover: true });
    expect(menuUnit()).toBeNull();
    expect(h().querySelector(".unit-column-hold")).toBeNull();
  });

  test("a deselect leaves the card as an inert leaving copy, gone after the leave", async () => {
    const set = mount({ state: arena(), role: "player", selectedId: MECH.id, hoverId: null });
    set({ selectedId: null });
    expect(cards().length).toBe(0);
    expect(h().querySelectorAll(".unit-column-panel.is-leaving[inert]").length).toBe(1);
    await act(() => new Promise((r) => setTimeout(r, PANEL_LEAVE_MS + 50)));
    expect(h().querySelectorAll(".unit-column-panel").length).toBe(0);
  });
});

describe("UnitColumn — the menu, the weapons line and disclosure", () => {
  test("a player's own mech: the menu, and the card keeps its full weapon list", () => {
    mount({ state: arena(), role: "player", selectedId: MECH.id, hoverId: null });
    expect(menuUnit()).toBe(MECH.id);
    expect(text(".uic-section")).toBe("WEAPONS · 2");
    expect(h().querySelectorAll(".uic-weapon").length).toBe(2);
  });

  test("a previewed unit shows its own weapon list under another unit's menu", () => {
    mount({ state: arena(), role: "gm", selectedId: MECH.id, hoverId: NPC.id });
    expect(menuUnit()).toBe(MECH.id);
    expect([...h().querySelectorAll(".unit-column-panel > .uic .uic-weapon-name")].map((w) => w.textContent)).toEqual(["CARBINE"]);
  });

  test("a player's selected class-tier hostile: no menu, the card reads ?? with the Scan hint", () => {
    mount({ state: arena(), role: "player", selectedId: NPC.id, hoverId: null });
    expect(menuUnit()).toBeNull();
    expect(shown()?.unit).toBe(NPC.id);
    expect(text(".uic-section")).toBe("WEAPONS · 1 · ??");
    expect(text(".uic-hint")).toBe(SCAN_HINT);
  });

  test("the GM's selected hostile: its menu, the card whole with no hint", () => {
    mount({ state: arena(), role: "gm", selectedId: NPC.id, hoverId: null });
    expect(menuUnit()).toBe(NPC.id);
    expect(text(".uic-hint")).toBeNull();
    expect(text(".uic-section")).toBe("WEAPONS · 1");
  });
});
