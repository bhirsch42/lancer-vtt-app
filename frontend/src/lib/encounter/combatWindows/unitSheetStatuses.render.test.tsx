/**
 * The PLAY unit sheet's statuses row (`UnitSheetStatuses`) as the GM's status editor: the GM gets
 * a remove × on every chip and the shared add form on every unit sheet (mech, NPC, pilot), a
 * player gets the read-only chips. The round-trip case drives the real `applyEncounter` reducer:
 * each gesture dispatches exactly one command, and that command's inverse restores the state, so
 * every add and remove is one undo step.
 *
 * Mirrors `UnitSheet.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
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
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterCommand,
  type EncounterState,
} from "@lancer-vtt/domain";
import type { LoadedOverlay } from "@lancer-vtt/rules";
import type { UseEncounter } from "../useEncounter";
import type { UnitSheetIdentity } from "./UnitSheet";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MechInspectorBody } = await import("./MechInspectorBody");
const { NpcInspectorBody } = await import("./NpcInspectorBody");
const { PilotInspectorBody } = await import("./PilotInspectorBody");

const REPO = join(import.meta.dir, "..", "..", "..", "..", "..");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(join(REPO, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp"))));
const compendium = loadCoreCompendium([v3]);

const PRONE = { name: "Prone", expiry: { kind: "until_removed" } } as const;

function mech(): Combatant {
  return {
    id: "M",
    kind: "mech",
    name: "Beakman",
    sourceRef: "mf_standard_pattern_i_everest",
    base: { maxHp: 12, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: 9, heat: 2 },
    statuses: [PRONE],
    pos: squareCell(0, 0),
    controllerSlotId: "p1",
  };
}

function npc(): Combatant {
  return {
    id: "N",
    kind: "npc",
    name: "Berserker",
    sourceRef: "npcc_berserker",
    tier: 1,
    base: { maxHp: 12, armor: 1, evasion: 8, edef: 6, speed: 5, size: 1, allegiance: "npc" },
    current: { hp: 12 },
    statuses: [PRONE],
    pos: squareCell(3, 3),
    controllerSlotId: null,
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
    statuses: [PRONE],
    pos: squareCell(1, 1),
    controllerSlotId: "p1",
  };
}

function arena(c: Combatant): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("e", "e", "2d-square"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
}

const IDENTITY: UnitSheetIdentity = { name: "Unit", kindLine: [], templates: [], side: "pc", hidden: false };

/**
 * A stand-in `UseEncounter` whose `dispatch` runs the REAL reducer against `box.state` and logs
 * each accepted command with its inverse.
 */
function liveEncounter(isGm: boolean, box: { state: EncounterState; log: { command: EncounterCommand; inverse: EncounterCommand }[] }) {
  return {
    isGm,
    sendIntent: () => true,
    dispatch: (command: EncounterCommand) => {
      const res = applyEncounter(box.state, command);
      if (!res.ok) return { ok: false, error: res.error.message };
      box.state = res.value.state;
      box.log.push({ command, inverse: res.value.inverse });
      return { ok: true, value: undefined };
    },
  } as unknown as UseEncounter;
}

function bodyProps(actorId: string, encounter: UseEncounter, state: EncounterState) {
  return {
    identity: IDENTITY,
    state,
    actorId,
    encounter,
    aim: null,
    setAim: () => {},
    onSelfActivate: () => {},
    fireAt: () => {},
    // A player controls their own mech and pilot: the gate is the GM, not control.
    canControl: true,
    error: null,
    compendium,
    overlay: {} as LoadedOverlay,
    loadingOverlay: false,
    onOpenDice: null,
  };
}

type Kind = "mech" | "npc" | "pilot";
const FIXTURES: Record<Kind, () => Combatant> = { mech, npc, pilot };

function sheet({ kind, actorId, encounter, state, c }: { kind: Kind; actorId: string; encounter: UseEncounter; state: EncounterState; c: Combatant }) {
  const props = { ...bodyProps(actorId, encounter, state), combatant: c };
  if (kind === "mech") return createElement(MechInspectorBody, props);
  if (kind === "npc") return createElement(NpcInspectorBody, props);
  return createElement(PilotInspectorBody, { ...props, gearIds: [] });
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

function setInput(el: HTMLInputElement, value: string): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (setValue === undefined) throw new Error("no native value setter to drive");
  act(() => {
    setValue.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the PLAY unit sheet's statuses row", () => {
  for (const kind of ["mech", "npc", "pilot"] as const) {
    test(`the GM's ${kind} sheet: a remove × on each chip and the add form`, () => {
      const c = FIXTURES[kind]();
      const box = { state: arena(c), log: [] };
      const el = mount(sheet({ kind, actorId: "gm", encounter: liveEncounter(true, box), state: box.state, c }));
      const row = el.querySelector(".unit-sheet-statuses");
      expect(row).not.toBeNull();
      const x = row!.querySelector<HTMLButtonElement>('button[aria-label="remove Prone"]');
      expect(x).not.toBeNull();
      expect(x!.getAttribute("data-tip")).toBe("Remove Prone");
      expect(row!.querySelector('form.cw-status-form input[aria-label="status name"]')).not.toBeNull();
    });
  }

  test("the GM's sheet keeps the add form on a unit with no statuses", () => {
    const c = { ...mech(), statuses: [] };
    const box = { state: arena(c), log: [] };
    const el = mount(sheet({ kind: "mech", actorId: "gm", encounter: liveEncounter(true, box), state: box.state, c }));
    expect(el.querySelector('.unit-sheet-statuses input[aria-label="status name"]')).not.toBeNull();
  });

  for (const kind of ["mech", "pilot"] as const) {
    test(`a player's own ${kind} sheet stays read-only`, () => {
      const c = FIXTURES[kind]();
      const box = { state: arena(c), log: [] };
      const el = mount(sheet({ kind, actorId: "p1", encounter: liveEncounter(false, box), state: box.state, c }));
      const row = el.querySelector(".unit-sheet-statuses");
      expect(row?.textContent).toContain("Prone");
      expect(row!.querySelector("button[aria-label^='remove']")).toBeNull();
      expect(row!.querySelector("form")).toBeNull();
    });
  }

  test("add then remove round-trips through the command path, one undoable command each", () => {
    const c = { ...npc(), statuses: [] };
    const box: { state: EncounterState; log: { command: EncounterCommand; inverse: EncounterCommand }[] } = { state: arena(c), log: [] };
    const encounter = liveEncounter(true, box);
    const rerender = () => act(() => root!.render(sheet({ kind: "npc", actorId: "gm", encounter, state: box.state, c: box.state.combatants["N"]! })));
    const el = mount(sheet({ kind: "npc", actorId: "gm", encounter, state: box.state, c }));
    const before = box.state;

    setInput(el.querySelector<HTMLInputElement>('.unit-sheet-statuses input[aria-label="status name"]')!, "Impaired");
    act(() => el.querySelector<HTMLButtonElement>('.unit-sheet-statuses form button[type="submit"]')!.click());
    rerender();
    expect(box.log.map((e) => e.command.type)).toEqual(["apply_status"]);
    expect(box.state.combatants["N"]!.statuses.map((s) => s.name)).toEqual(["Impaired"]);
    const added = box.state;
    // The add's inverse is the undo step: it restores the pre-add statuses.
    expect(unwrap(applyEncounter(added, box.log[0]!.inverse)).state.combatants["N"]!.statuses).toEqual(before.combatants["N"]!.statuses);

    act(() => el.querySelector<HTMLButtonElement>('.unit-sheet-statuses button[aria-label="remove Impaired"]')!.click());
    rerender();
    expect(box.log.map((e) => e.command.type)).toEqual(["apply_status", "remove_status"]);
    expect(box.state.combatants["N"]!.statuses).toEqual([]);
    expect(el.querySelector('.unit-sheet-statuses button[aria-label="remove Impaired"]')).toBeNull();
    expect(unwrap(applyEncounter(box.state, box.log[1]!.inverse)).state.combatants["N"]!.statuses).toEqual(added.combatants["N"]!.statuses);
  });
});
