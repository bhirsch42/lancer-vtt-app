/**
 * The unit sheet's shell (`unit-sheet-redesign` Phase 2): the header per kind, the state line, and
 * the banners. `unitSheetIdentity` is tested pure against the real compendium (core plus the v3 NPC
 * pack); the rendered cases mount the real bodies through the shell.
 *
 * Mirrors `TurnControls.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  HIDDEN_STATUS,
  applyEncounter,
  emptyEncounter,
  projectForDisplay,
  squareCell,
  type Combatant,
  type EncounterCommand,
  type EncounterState,
  type FrozenPilotBlock,
  type PilotData,
} from "@lancer-vtt/domain";
import type { LoadedOverlay } from "@lancer-vtt/rules";
import type { UseEncounter } from "../useEncounter";
import type { AutoplayBotControls } from "../autoplayBot";
import type { ControlPanelSlot } from "./ControlPanel";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { unitSheetIdentity } = await import("./UnitSheet");
const { MechInspectorBody } = await import("./MechInspectorBody");
const { PilotInspectorBody } = await import("./PilotInspectorBody");
const { PlayerNpcInspectorBody } = await import("./PlayerNpcInspectorBody");

const REPO = join(import.meta.dir, "..", "..", "..", "..", "..");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(join(REPO, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))));
const compendium = loadCoreCompendium([v3]);

const SLOTS: ControlPanelSlot[] = [
  { id: "gm", name: "GM", role: "gm" },
  { id: "p1", name: "Cade", role: "player" },
];

const PILOT_BLOCK: FrozenPilotBlock = {
  callsign: "Warbler",
  name: "Terry Hornswoggler",
  size: 0.5,
  hp: 6,
  armor: 0,
  evasion: 10,
  edef: 10,
  speed: 4,
  sensorRange: 5,
  save: 10,
  attackBonus: 0,
  weapons: [],
};

const PILOTS: Record<string, PilotData> = {
  pilot_1: { id: "pilot_1", callsign: "Warbler", name: "Terry Hornswoggler", level: 2 } as PilotData,
};

function mech(owner: string | null, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id: "M",
    kind: "mech",
    name: "Beakman",
    sourceRef: "mf_standard_pattern_i_everest",
    base: { maxHp: 12, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc", pilotBlock: PILOT_BLOCK },
    current: { hp: 9, heat: 2 },
    statuses,
    pos: squareCell(0, 0),
    controllerSlotId: owner,
  };
}

function berserker(disclosure: Combatant["disclosure"]): Combatant {
  return {
    id: "N",
    kind: "npc",
    name: "Berserker",
    sourceRef: "npcc_berserker",
    tier: 1,
    templateIds: ["npct_elite"],
    base: { maxHp: 12, armor: 1, evasion: 8, edef: 6, speed: 5, size: 1, allegiance: "npc" },
    current: { hp: 12 },
    statuses: [],
    pos: squareCell(3, 3),
    controllerSlotId: null,
    disclosure,
  };
}

function pilot(): Combatant {
  return {
    id: "P",
    kind: "pilot",
    name: "Warbler",
    sourceRef: "pilot_1",
    base: { maxHp: 6, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, allegiance: "pc" },
    current: { hp: 6 },
    statuses: [],
    pos: squareCell(1, 1),
    controllerSlotId: "p1",
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** The GM's projection: identity for every unit, branded as the `DisplayCombatant` the sheet takes. */
const asGm = (c: Combatant) => projectForDisplay({ combatant: c, viewerSlot: "gm", role: "gm", state: arena(c) });

const encounterFor = (isGm: boolean, sent: EncounterCommand[] = []) =>
  ({ isGm, dispatch: (c: EncounterCommand) => sent.push(c), sendIntent: () => true }) as unknown as UseEncounter;

/** The body props the shell's cases don't exercise. `isGm: false` keeps the GM tools (and their session context) out. */
function bodyProps(actorId: string) {
  return {
    actorId,
    encounter: encounterFor(false),
    aim: null,
    setAim: () => {},
    onSelfActivate: () => {},
    fireAt: () => {},
    canControl: true,
    canConceal: false,
    isGm: false,
    bot: { state: { phase: "idle" }, busy: false, playActivation: () => {}, playSide: () => {}, resume: () => {}, dismiss: () => {} } as AutoplayBotControls,
    error: null,
    compendium,
    overlay: {} as LoadedOverlay,
    loadingOverlay: false,
    onOpenDice: null,
  };
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function mount(element: React.ReactElement): HTMLDivElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(element));
  return host;
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

afterAll(() => {
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.unregister();
});

const text = (el: Element, sel: string) => el.querySelector(sel)?.textContent ?? null;

describe("unitSheetIdentity", () => {
  test("a mech: the frame, the pilot's callsign and the controlling player; ALLY", () => {
    const id = unitSheetIdentity({ combatant: asGm(mech("p1")), compendium, pilots: {}, slots: SLOTS });
    expect(id.name).toBe("Beakman");
    expect(id.kindLine).toEqual(["Everest", "Warbler", "Cade"]);
    expect(id.side).toBe("pc");
    expect(id.tier).toBeUndefined();
    expect(id.hidden).toBe(false);
  });

  test("a GM-controlled mech names no player", () => {
    expect(unitSheetIdentity({ combatant: asGm(mech("gm")), compendium, pilots: {}, slots: SLOTS }).kindLine).toEqual(["Everest", "Warbler"]);
  });

  test("an NPC: class and role, tier, templates and the terse line; HOSTILE", () => {
    const id = unitSheetIdentity({ combatant: asGm(berserker("full")), compendium, pilots: {}, slots: SLOTS });
    expect(id.kindLine).toEqual(["Berserker", "striker"]);
    expect(id.tier).toBe(1);
    expect(id.templates).toEqual([{ id: "npct_elite", name: "Elite" }]);
    expect(id.terse).toContain("Powerful melee striker");
    expect(id.side).toBe("npc");
  });

  test("an NPC a template tags (`npc-gaps` 2.4): the tag ends the kind line", () => {
    const raw = berserker("full");
    const vehicle: Combatant = { ...raw, templateIds: ["npct_vehicle"], base: { ...raw.base, npcTag: "vehicle" } };
    expect(unitSheetIdentity({ combatant: asGm(vehicle), compendium, pilots: {}, slots: SLOTS }).kindLine).toEqual(["Berserker", "striker", "VEHICLE"]);
  });

  test("a masked NPC at the class tier keeps the whole public header (RAW p.283)", () => {
    const raw = berserker("class");
    const masked = projectForDisplay({ combatant: raw, viewerSlot: "p1", role: "player", state: arena(raw) });
    const id = unitSheetIdentity({ combatant: masked, compendium, pilots: {}, slots: SLOTS });
    expect(id.kindLine).toEqual(["Berserker", "striker"]);
    expect(id.tier).toBe(1);
    expect(id.templates.map((t) => t.name)).toEqual(["Elite"]);
    expect(id.terse).toContain("Powerful melee striker");
  });

  test("a pilot: the roster pilot's name, PILOT · callsign · player, and its license level", () => {
    const id = unitSheetIdentity({ combatant: asGm(pilot()), compendium, pilots: PILOTS, slots: SLOTS });
    expect(id.name).toBe("Terry Hornswoggler");
    expect(id.kindLine).toEqual(["PILOT", "Warbler", "Cade"]);
    expect(id.level).toBe(2);
  });

  test("a pilot whose roster entry this client lacks falls back to the combatant's own name and drops LL", () => {
    const id = unitSheetIdentity({ combatant: asGm(pilot()), compendium, pilots: {}, slots: SLOTS });
    expect(id.name).toBe("Warbler");
    expect(id.kindLine).toEqual(["PILOT", "Warbler", "Cade"]);
    expect(id.level).toBeUndefined();
  });

  test("the RAW Hidden status sets `hidden`", () => {
    const hidden = mech("p1", [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }]);
    expect(unitSheetIdentity({ combatant: asGm(hidden), compendium, pilots: {}, slots: SLOTS }).hidden).toBe(true);
  });
});

describe("UnitSheet, rendered through the bodies", () => {
  test("a player's own mech: name, kind line, ALLY, and TurnControls on the state line", () => {
    const c = mech("p1");
    const identity = unitSheetIdentity({ combatant: asGm(c), compendium, pilots: {}, slots: SLOTS });
    const el = mount(createElement(MechInspectorBody, { ...bodyProps("p1"), combatant: c, identity, state: arena(c) }));
    expect(text(el, ".unit-sheet-name")).toBe("Beakman");
    expect(text(el, ".unit-sheet-kindline")).toBe("Everest · Warbler · Cade");
    expect(text(el, ".unit-sheet-side")).toBe("ALLY");
    const line = el.querySelector(".unit-sheet-state")!;
    expect(text(line, '[data-testid="inspector-turn-state"]')).toBe("READY");
    expect([...line.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["END TURN"]);
    // Not hidden: the holo chip is absent while the line itself rendered above.
    expect(line.querySelector(".unit-sheet-hidden")).toBeNull();
    // The sections the later phases replace still render under the shell.
    expect(el.querySelector(".unit-sheet .unit-sheet-vitals")).not.toBeNull();
  });

  test("a Hidden unit's state line carries the holo chip, beside the Hidden status chip", () => {
    const c = mech("p1", [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }]);
    const identity = unitSheetIdentity({ combatant: asGm(c), compendium, pilots: {}, slots: SLOTS });
    const el = mount(createElement(MechInspectorBody, { ...bodyProps("p1"), combatant: c, identity, state: arena(c) }));
    const chip = el.querySelector(".unit-sheet-state .unit-sheet-hidden");
    expect(chip?.textContent?.trim()).toBe("HIDDEN");
    expect(chip?.classList.contains("status-holo")).toBe(true);
  });

  test("the rejection line sits under the header", () => {
    const c = mech("p1");
    const identity = unitSheetIdentity({ combatant: asGm(c), compendium, pilots: {}, slots: SLOTS });
    const el = mount(createElement(MechInspectorBody, { ...bodyProps("p1"), error: "out of range", combatant: c, identity, state: arena(c) }));
    expect(text(el, ".unit-sheet-error")).toBe("Rejected: out of range");
  });

  test("a pilot on foot: the full name, PILOT line and LL badge", () => {
    const c = pilot();
    const identity = unitSheetIdentity({ combatant: asGm(c), compendium, pilots: PILOTS, slots: SLOTS });
    const el = mount(createElement(PilotInspectorBody, { ...bodyProps("p1"), gearIds: [], combatant: c, identity, state: arena(c) }));
    expect(text(el, ".unit-sheet-name")).toBe("Terry Hornswoggler");
    expect(text(el, ".unit-sheet-kindline")).toBe("PILOT · Warbler · Cade");
    expect(text(el, ".unit-sheet-level")).toBe("LL 2");
    expect(text(el, ".unit-sheet-state [data-testid=\"inspector-turn-state\"]")).toBe("READY");
  });

  test("a pilot's sheet has no action rows, and its hold is read-only for its controller", () => {
    // The command menu is a pilot's one action surface (`pilot-command-menu` Phase 3): its root
    // carries Release and Drop, so the sheet shows the hold's badge and trigger with no buttons.
    const c = pilot();
    const s = arena(c);
    const holding: EncounterState = { ...s, activation: { ...s.activation, heldActions: { P: { readiedActionId: "boost", triggerText: "When they move, then boost" } } } };
    const identity = unitSheetIdentity({ combatant: asGm(c), compendium, pilots: PILOTS, slots: SLOTS });
    const el = mount(createElement(PilotInspectorBody, { ...bodyProps("p1"), gearIds: [], combatant: c, identity, state: holding }));
    expect(el.querySelectorAll(".unit-sheet-arow").length).toBe(0);
    expect(text(el, ".unit-sheet-hold-badge")).toBe("PREPARED");
    expect(el.querySelectorAll(".unit-sheet-hold-btn").length).toBe(0);
  });

  test("a player's masked NPC: HOSTILE, tier, template and terse line; the state line has no buttons", () => {
    const raw = berserker("class");
    const s = arena(mech("p1"), raw);
    const masked = projectForDisplay({ combatant: raw, viewerSlot: "p1", role: "player", state: s });
    const identity = unitSheetIdentity({ combatant: masked, compendium, pilots: {}, slots: SLOTS });
    const el = mount(createElement(PlayerNpcInspectorBody, { combatant: masked, identity, state: s, compendium, granted: null }));
    expect(text(el, ".unit-sheet-side")).toBe("HOSTILE");
    expect(text(el, ".unit-sheet-kindline")).toBe("Berserker · striker");
    expect(text(el, ".unit-sheet-tier")).toBe("T1");
    expect(text(el, ".unit-sheet-tmpl")).toBe("Elite");
    expect(el.querySelector(".unit-sheet-terse")?.textContent).toContain("Powerful melee striker");
    const line = el.querySelector(".unit-sheet-state")!;
    expect(text(line, '[data-testid="inspector-turn-state"]')).not.toBeNull();
    expect(line.querySelectorAll("button").length).toBe(0);
    expect(line.querySelector('[aria-label="granted turn"]')).toBeNull();
  });

  test("a player driving an NPC without EYES gets the granted-turn fold on the state line", () => {
    // A CTRL grant without EYES (`decisions/0179`): p1 co-controls a GM NPC it still sees masked.
    const raw: Combatant = { ...berserker("class"), coControllerSlotIds: ["p1"] };
    const s = arena(mech("p1"), raw);
    const shown = projectForDisplay({ combatant: raw, viewerSlot: "p1", role: "player", state: s });
    expect(shown.disclosure).toBe("class");
    const identity = unitSheetIdentity({ combatant: shown, compendium, pilots: {}, slots: SLOTS });
    const sent: EncounterCommand[] = [];
    const el = mount(
      createElement(PlayerNpcInspectorBody, { combatant: shown, identity, state: s, compendium, granted: { actorId: "p1", encounter: encounterFor(false, sent) } }),
    );
    const fold = el.querySelector('.unit-sheet-state [aria-label="granted turn"]');
    expect(fold).not.toBeNull();
    expect(fold!.textContent).toContain("its sheet is not disclosed to you");
    // Nothing else sits above the header: the fold is the state line's, not a strip over the sheet.
    expect(el.querySelector(".unit-sheet")!.firstElementChild!.classList.contains("unit-sheet-head")).toBe(true);
  });
});
