/**
 * Component-tier proof for **stacked rulings**: firing the "+1 Accuracy · next attack" preset
 * (Inspired) twice from the real `<RulingPalette>` stacks one chip to "Inspired 2" rather than
 * replacing it, the GM's `−` on that chip lowers it to one level, and the `×` drops the stack.
 * Every gesture is one command through the REAL `applyEncounter` reducer, and each command's
 * inverse restores the state before it (one undo step). The damage preset still replaces.
 *
 * Follows `RulingPaletteDamage.flow.test.tsx`'s registrator idiom and fake session.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";
import type { EncounterDispatch } from "./StatusEditor";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { RulingPalette } = await import("./RulingPalette");
const { UnitSheetStatuses } = await import("./combatWindows/UnitSheet");
const { GameSessionContext } = await import("../game/GameSessionProvider");

function fakeSession() {
  return {
    status: "authenticated", reclaiming: false, slotList: null, actorId: "gm",
    selectedPilotId: null, token: "tok", role: "gm", hostKey: null, viewState: null,
    slots: [], tableScene: { kind: "narrative" }, activeEncounterId: null, passwordSet: false,
    savedRulings: [], saveRuling: () => {}, deleteSavedRuling: () => {},
    rejectReason: null, kickReason: null, feed: [], feedBaselineTs: 0, decisions: {},
    postChat: () => {}, selectPilot: () => {}, deselectPilot: () => {}, joinSlot: () => {},
    joinAsGm: () => {}, setTableScene: () => true, defineSlot: () => null,
    setSlotRole: () => {}, removeSlot: () => {}, setRoomPassword: () => {},
    sendFx: () => {}, setView: () => {}, forget: () => {},
  } as never;
}

const UNIT: Combatant = {
  id: "A",
  kind: "mech",
  name: "Bulwark",
  base: { maxHp: 10, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
  current: { hp: 10, heat: 0 },
  statuses: [],
};

let host: HTMLDivElement;
let root: Root;
let state: EncounterState;
let log: { command: EncounterCommand; before: EncounterState; inverse: EncounterCommand }[];

const dispatch: EncounterDispatch = (command) => {
  const res = applyEncounter(state, command);
  if (!res.ok) return { ok: false, error: res.error.message };
  log.push({ command, before: state, inverse: res.value.inverse });
  state = res.value.state;
  render();
  return { ok: true, value: undefined };
};

function render(): void {
  const c = state.combatants["A"]!;
  root.render(
    <GameSessionContext.Provider value={fakeSession()}>
      <RulingPalette combatant={c} state={state} actorId="gm" dispatch={dispatch} />
      <UnitSheetStatuses combatant={c} edit={{ state, actorId: "gm", dispatch }} />
    </GameSessionContext.Provider>,
  );
}

beforeEach(() => {
  state = unwrap(applyEncounter(emptyEncounter("e", "E"), { type: "add_combatant", actorId: "gm", combatant: UNIT })).state;
  log = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => render());
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

function click(selector: string): void {
  const el = host.querySelector<HTMLButtonElement>(selector);
  if (el === null) throw new Error(`nothing rendered for ${selector}`);
  act(() => el.click());
}

function fire(presetLabel: string): void {
  click(`button[aria-label="${presetLabel}"]`);
  click(".unit-sheet-ruling-grant");
}

const statuses = () => state.combatants["A"]!.statuses;
const chipText = (name: string) => host.querySelector(`.unit-sheet-status[data-term="status:${name}"]`)?.textContent ?? null;
const undoRestoresBefore = (i: number) =>
  expect(unwrap(applyEncounter(state, log[i]!.inverse)).state.combatants["A"]!.statuses).toEqual(log[i]!.before.combatants["A"]!.statuses);

describe("stacked rulings from the palette", () => {
  test("Inspired fired twice is one chip reading 'Inspired 2', and the second grant undoes to one", () => {
    fire("+1 Accuracy · next attack");
    fire("+1 Accuracy · next attack");
    expect(statuses().map((s) => s.name)).toEqual(["Inspired"]);
    expect(statuses()[0]!.ruling?.stacks).toBe(2);
    expect(chipText("Inspired")).toBe("Inspired 2");
    expect(log.map((e) => e.command.type)).toEqual(["grant_ruling", "grant_ruling"]);
    undoRestoresBefore(1);
  });

  test("Rattled beside Inspired stays its own chip", () => {
    fire("+1 Accuracy · next attack");
    fire("+1 Difficulty · next attack");
    expect(statuses().map((s) => s.name)).toEqual(["Inspired", "Rattled"]);
  });

  test("the − lowers a stack by one in one undoable command, and the × drops the whole stack", () => {
    fire("+1 Difficulty · until end of turn");
    fire("+1 Difficulty · until end of turn");
    fire("+1 Difficulty · until end of turn");
    expect(chipText("Off Balance")).toBe("Off Balance 3");

    click('button[aria-label="lower Off Balance"]');
    expect(statuses()[0]!.ruling?.stacks).toBe(2);
    expect(statuses()[0]!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    undoRestoresBefore(3);
    click('button[aria-label="lower Off Balance"]');
    expect(statuses()[0]!.ruling?.stacks).toBeUndefined();
    expect(chipText("Off Balance")).toBe("Off Balance");
    // A single level has nothing to lower; the × is what removes it.
    expect(host.querySelector('button[aria-label="lower Off Balance"]')).toBeNull();

    fire("+1 Difficulty · until end of turn");
    click('button[aria-label="remove Off Balance"]');
    expect(statuses()).toEqual([]);
    expect(log.at(-1)!.command.type).toBe("remove_status");
    undoRestoresBefore(log.length - 1);
  });

  test("the damage preset still replaces rather than stacks", () => {
    fire("+1d6 damage · next attack");
    fire("+1d6 damage · next attack");
    expect(statuses().map((s) => s.name)).toEqual(["Solid Hit"]);
    expect(statuses()[0]!.ruling?.stacks).toBeUndefined();
  });
});
