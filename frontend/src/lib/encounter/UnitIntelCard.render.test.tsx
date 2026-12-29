/**
 * The **rendered** hover intel card (`projects/hover-intel.md` 2.4): each disclosure tier × viewer,
 * through the real `projectForDisplay`, so the card can only show what the projection kept.
 *
 * Every helper returns text, a count or a boolean, never a node: a failed assertion on a live
 * happy-DOM element hangs the run (`agents/memories/dom-node-assertions-hang-on-failure.md`).
 * Mirrors `TargetForecastPanel.render.test.tsx`'s happy-dom discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import {
  applyEncounter,
  destroyedItemResourceKey,
  emptyEncounter,
  projectForDisplay,
  squareCell,
  type ActorRole,
  type Combatant,
  type DisclosureLevel,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { UnitSheetIdentity } from "./combatWindows/UnitSheet";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { UnitIntelCard, SCAN_HINT } = await import("./UnitIntelCard");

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

const NPC: Combatant = {
  id: "npc",
  kind: "npc",
  name: "Assault",
  base: { allegiance: "npc", maxHp: 12, maxHeat: 8, maxStructure: 1, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, sensors: 10, saveTarget: 11, weapons: [weapon("rifle", 10), weapon("pistol", 5)] },
  current: { hp: 9, heat: 2, resources: { [destroyedItemResourceKey("pistol")]: 1 } },
  statuses: [{ name: "Lock On", expiry: { kind: "until_removed" } }],
  pos: null,
};
const MECH: Combatant = {
  id: "mine",
  kind: "mech",
  name: "Everest",
  controllerSlotId: ALICE,
  base: { allegiance: "pc", maxHp: 10, maxHeat: 6, maxStructure: 4, maxStress: 4, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons: [weapon("sword", 1)] },
  current: { hp: 10, heat: 0 },
  statuses: [],
  pos: null,
};

function arena(opts: { disclosure?: DisclosureLevel; showEnemyHp?: boolean } = {}): EncounterState {
  let s = emptyEncounter("enc-1", "Arena", "2d-square");
  for (const [c, x] of [[NPC, 10], [MECH, 2]] as const) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: GM, combatantId: c.id, to: squareCell(x, 2) })).state;
  }
  if (opts.disclosure) s = unwrap(applyEncounter(s, { type: "set_disclosure", actorId: GM, combatantId: "npc", disclosure: opts.disclosure })).state;
  if (opts.showEnemyHp !== undefined) s = unwrap(applyEncounter(s, { type: "set_hp_disclosure", actorId: GM, showEnemyHp: opts.showEnemyHp })).state;
  return s;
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

/** Render the card for `id` as `role` sees it; returns the host, whose reads below yield text only. */
function mount(state: EncounterState, id: string, role: ActorRole): HTMLDivElement {
  return mountWith(state, { id, role });
}

/** {@link mount} with the card's panel variants. */
function mountWith(state: EncounterState, args: { id: string; role: ActorRole; preview?: boolean }): HTMLDivElement {
  const { id, role, ...opts } = args;
  const c = state.combatants[id]!;
  const combatant = projectForDisplay({ combatant: c, viewerSlot: role === "gm" ? null : ALICE, role, state });
  const identity: UnitSheetIdentity = { name: c.name, kindLine: [], templates: [], side: c.base.allegiance, hidden: false };
  host = document.createElement("div");
  host.className = "combat-app";
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(UnitIntelCard, { combatant, identity, ...opts })));
  return host;
}

const text = (h: HTMLElement, sel: string) => h.querySelector(sel)?.textContent ?? null;
const stats = (h: HTMLElement) => Object.fromEntries([...h.querySelectorAll(".unit-sheet-stat")].map((s) => [s.querySelector(".unit-sheet-stat-label")!.textContent, s.querySelector(".unit-sheet-stat-value")!.textContent]));
const hp = (h: HTMLElement) => text(h, '[data-vital="hp"] .unit-sheet-vital-num')?.replace(/\s+/g, " ").trim() ?? null;
const weapons = (h: HTMLElement) => [...h.querySelectorAll(".uic-weapon")].map((w) => w.textContent);
const hint = (h: HTMLElement) => text(h, ".uic-hint");

describe("UnitIntelCard — a player's view of a hostile", () => {
  test("class tier: every stat ?? but SIZE, HP ?? / ??, a weapon count, statuses, and the Scan hint", () => {
    const h = mount(arena({ disclosure: "class" }), "npc", "player");
    expect(stats(h)).toEqual({ EVA: "??", "E-DEF": "??", SPD: "??", ARM: "??", SIZE: "1", SENSORS: "??", "SAVE TGT": "??" });
    expect(hp(h)).toBe("?? / ??");
    expect(text(h, ".uic-section")).toBe("WEAPONS · 2 · ??");
    expect(weapons(h)).toEqual([]);
    expect(text(h, ".unit-sheet-status-list")).toContain("Lock On");
    expect(hint(h)).toBe(SCAN_HINT);
  });

  test("class tier with a weapon revealed by use (decisions/0207): that weapon whole, the rest a locked count", () => {
    const base = arena({ disclosure: "class" });
    const s = { ...base, combatants: { ...base.combatants, npc: { ...base.combatants.npc!, revealedFeatureIds: ["rifle"] } } };
    const h = mount(s, "npc", "player");
    expect(text(h, ".uic-section")).toBe("WEAPONS · 1 · +1 ??");
    expect(weapons(h)).toEqual(["RIFLERange 101d6+2 KIN"]);
    expect(stats(h).EVA).toBe("??");
    expect(hint(h)).toBe(SCAN_HINT);
  });

  test("loadout tier: the weapons with their range, stats still masked, and the hint", () => {
    const h = mount(arena({ disclosure: "loadout" }), "npc", "player");
    // The destroyed pistol reads intact: a loadout-tier player sees the loadout, not its state.
    expect(weapons(h)).toEqual(["RIFLERange 101d6+2 KIN", "PISTOLRange 51d6+2 KIN"]);
    expect(stats(h).EVA).toBe("??");
    expect(hp(h)).toBe("?? / ??");
    expect(hint(h)).toBe(SCAN_HINT);
  });

  test("full tier with enemy HP hidden: the stat block, HP ?? / max, and no hint (a Scan won't reveal HP)", () => {
    const h = mount(arena({ disclosure: "full", showEnemyHp: false }), "npc", "player");
    expect(stats(h)).toEqual({ EVA: "8", "E-DEF": "8", SPD: "4", ARM: "1", SIZE: "1", SENSORS: "10", "SAVE TGT": "11" });
    expect(hp(h)).toBe("?? / 12");
    expect(weapons(h)[1]).toBe("PISTOLDESTROYED1d6+2 KIN");
    expect(hint(h)).toBeNull();
  });

  test("full tier with enemy HP shown: the live HP", () => {
    const h = mount(arena({ disclosure: "full", showEnemyHp: true }), "npc", "player");
    expect(hp(h)).toBe("9 / 12");
    expect(hint(h)).toBeNull();
  });
});

describe("UnitIntelCard — the GM and the player's own unit", () => {
  test("the GM sees an undisclosed hostile whole, with no hint", () => {
    const h = mount(arena({ disclosure: "class" }), "npc", "gm");
    expect(stats(h).SPD).toBe("4");
    expect(hp(h)).toBe("9 / 12");
    expect(weapons(h)).toEqual(["RIFLERange 101d6+2 KIN", "PISTOLDESTROYED1d6+2 KIN"]);
    expect(hint(h)).toBeNull();
    expect(h.querySelector(".uic")?.classList.contains("is-hostile")).toBe(true);
  });

  test("a player's own mech is never masked", () => {
    const h = mount(arena(), "mine", "player");
    expect(stats(h).SPD).toBe("4");
    expect(hp(h)).toBe("10 / 10");
    expect(hint(h)).toBeNull();
    expect(h.querySelector(".uic")?.classList.contains("is-hostile")).toBe(false);
  });
});

describe("UnitIntelCard — the unit panel's variants (`projects/unit-panel.md` 1.7)", () => {
  test("a preview: dashed (`is-preview`) and tagged HOVER beside the name", () => {
    const h = mountWith(arena(), { id: "mine", role: "player", preview: true });
    expect(h.querySelector(".uic")?.classList.contains("is-preview")).toBe(true);
    expect(text(h, ".uic-name-line .uic-tag")).toBe("HOVER");
    expect(text(h, ".uic-name")).toBe("Everest");
  });

  test("not a preview: no tag", () => {
    const h = mount(arena(), "mine", "player");
    expect(h.querySelector(".uic")?.classList.contains("is-preview")).toBe(false);
    expect(text(h, ".uic-tag")).toBeNull();
  });
});
