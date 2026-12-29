/**
 * **The unit panel, expanded** (`projects/unit-panel.md` 2.5): the collapsed card's expand control
 * (none on a hover preview), the expanded sheet with its collapse control, and the real
 * `InspectorBody` routing inside it: a player's masked NPC reads the dossier
 * (`PlayerNpcInspectorBody`), the GM's NPC carries the GM strip (`NpcInspectorBody`), and a mech
 * carries the REACTION column (`MechInspectorBody`). Mounted under the two contexts the sheet reads,
 * as `GmStrip.render.test.tsx` does.
 *
 * Every read returns text, a count or a boolean, never a node
 * (`agents/memories/dom-node-assertions-hang-on-failure.md`).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, projectForDisplay, squareCell, type Combatant, type DisclosureLevel, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import { SEED_OVERLAY } from "@lancer-vtt/rules";
import type { UseEncounter } from "./useEncounter";
import type { UseRoster } from "../roster/useRemoteRoster";
import type { AutoplayBotControls } from "./autoplayBot";
import type { CompendiumState } from "../compendium";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { UnitPanel } = await import("./UnitPanel");
const { InspectorBody } = await import("./combatWindows/InspectorBody");
const { CompendiumContext } = await import("../CompendiumProvider");
const { GameSessionContext } = await import("../game/GameSessionProvider");

const compendium = loadCoreCompendium();
const COMPENDIUM_STATE = { compendium, loadingPersisted: false, errors: [], overlay: SEED_OVERLAY, loadingOverlay: false } as unknown as CompendiumState;
const SESSION = { savedRulings: [], saveRuling: () => {} } as never;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function render(element: React.ReactElement): HTMLDivElement {
  if (!host) {
    host = document.createElement("div");
    host.className = "combat-app";
    document.body.appendChild(host);
    root = createRoot(host);
  }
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

const NPC: Combatant = {
  id: "npc",
  kind: "npc",
  name: "Berserker",
  tier: 1,
  base: { maxHp: 12, maxHeat: 6, armor: 1, evasion: 8, edef: 6, speed: 5, size: 1, allegiance: "npc" },
  current: { hp: 12, heat: 0 },
  statuses: [],
  pos: squareCell(3, 3),
  controllerSlotId: null,
};
const MECH: Combatant = {
  id: "mech",
  kind: "mech",
  name: "Everest",
  base: { maxHp: 10, maxHeat: 6, maxStructure: 4, maxStress: 4, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
  current: { hp: 10, heat: 0 },
  statuses: [],
  pos: squareCell(1, 1),
  controllerSlotId: "p1",
};

function arena(disclosure: DisclosureLevel): EncounterState {
  let s = emptyEncounter("e", "e", "2d-square");
  for (const c of [NPC, MECH]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "set_disclosure", actorId: "gm", combatantId: NPC.id, disclosure })).state;
}

/** The panel for `id` as `viewer` sees it: collapsed, or expanded into the real sheet. */
function panel(args: { id: string; viewer: "gm" | "p1"; expanded: boolean; preview?: boolean; onExpand?: () => void; onCollapse?: () => void }) {
  const state = arena("class");
  const isGm = args.viewer === "gm";
  const c = state.combatants[args.id]!;
  const combatant = projectForDisplay({ combatant: c, viewerSlot: args.viewer, role: isGm ? "gm" : "player", state });
  const sheet = args.expanded
    ? createElement(InspectorBody, {
        combatant,
        state,
        actorId: args.viewer,
        encounter: { isGm, dispatch: (_: EncounterCommand) => ({ ok: true }), sendIntent: () => true } as unknown as UseEncounter,
        roster: { state: null, dispatch: () => ({ ok: true }) } as unknown as UseRoster,
        aim: null,
        setAim: () => {},
        onSelfActivate: () => {},
        fireAt: () => {},
        onError: () => {},
        error: null,
        canControl: isGm || c.controllerSlotId === args.viewer,
        canEditBase: isGm,
        canConceal: isGm,
        isGm,
        bot: { state: { phase: "idle" }, busy: false, playActivation: () => {}, playSide: () => {}, resume: () => {}, dismiss: () => {} } as AutoplayBotControls,
        onOpenDice: null,
        slots: [{ id: "gm", name: "GM", role: "gm" }, { id: "p1", name: "Cade", role: "player" }],
      })
    : null;
  return render(
    createElement(
      CompendiumContext.Provider,
      { value: COMPENDIUM_STATE },
      createElement(
        GameSessionContext.Provider,
        { value: SESSION },
        createElement(UnitPanel, {
          combatant,
          identity: { name: c.name, kindLine: [], templates: [], side: c.base.allegiance, hidden: false },
          preview: args.preview ?? false,
          sheet,
          onExpand: args.onExpand,
          onCollapse: args.onCollapse ?? (() => {}),
        }),
      ),
    ),
  );
}

const control = (el: Element) => {
  const b = el.querySelector<HTMLButtonElement>(".uic-expand");
  return b ? { expanded: b.getAttribute("aria-expanded"), label: b.getAttribute("aria-label") } : null;
};

describe("UnitPanel — collapsed card and expanded sheet", () => {
  test("the selection's card carries the expand control, and a click calls onExpand", () => {
    let expands = 0;
    const el = panel({ id: NPC.id, viewer: "gm", expanded: false, onExpand: () => expands++ });
    expect(control(el)).toEqual({ expanded: "false", label: "Expand Berserker's sheet" });
    act(() => el.querySelector<HTMLButtonElement>(".uic-expand")!.click());
    expect(expands).toBe(1);
    expect(el.querySelector(".uic.is-sheet") === null).toBe(true);
  });

  test("a hover preview has no expand control", () => {
    const el = panel({ id: NPC.id, viewer: "gm", expanded: false, preview: true });
    expect(control(el)).toBeNull();
  });

  test("expanded, the sheet carries the collapse control, and a click calls onCollapse", () => {
    let collapses = 0;
    const el = panel({ id: NPC.id, viewer: "gm", expanded: true, onCollapse: () => collapses++ });
    expect(el.querySelector(".uic.is-sheet") !== null).toBe(true);
    expect(el.querySelector("[data-testid='unit-intel-card']") === null).toBe(true);
    expect(control(el)).toEqual({ expanded: "true", label: "Collapse Berserker's sheet" });
    act(() => el.querySelector<HTMLButtonElement>(".uic-expand")!.click());
    expect(collapses).toBe(1);
  });

  test("the GM's NPC expands to its sheet with the GM strip, and no player dossier", () => {
    const el = panel({ id: NPC.id, viewer: "gm", expanded: true });
    expect(el.querySelectorAll(".uic-sheet-body .unit-sheet-gm-btn").length).toBeGreaterThan(0);
    expect(el.querySelectorAll(".uic-sheet-body .unit-sheet-dossier").length).toBe(0);
  });

  test("a player's masked NPC expands to the player's dossier, with no GM strip", () => {
    const el = panel({ id: NPC.id, viewer: "p1", expanded: true });
    expect(el.querySelectorAll(".uic-sheet-body .unit-sheet-dossier").length).toBeGreaterThan(0);
    expect(el.querySelectorAll(".uic-sheet-body .unit-sheet-gm-btn").length).toBe(0);
  });

  test("a mech expands to its sheet with the REACTION column", () => {
    const el = panel({ id: MECH.id, viewer: "p1", expanded: true });
    expect((el.querySelector(".uic-sheet-body")?.textContent ?? "").includes("REACTION")).toBe(true);
  });
});
