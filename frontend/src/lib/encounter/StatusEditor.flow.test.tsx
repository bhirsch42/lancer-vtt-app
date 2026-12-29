/**
 * Component-tier proof for `<StatusEditor>`'s expiry picker: the GM's only browser path to a
 * `save_ends` status (with its HASE re-save axis) or an explicit `until_removed`. The editor's
 * dispatch runs the REAL `applyEncounter` reducer, so each assertion reads the instance the
 * command actually minted. Registrator idiom and the `afterAll` unregister follow
 * `RoomInspector.flow.test.tsx` (see its header for why the unregister is required).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Root } from "react-dom/client";
import { deployMech } from "./deploy";
import type { EncounterDispatch } from "./StatusEditor";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { StatusEditor } = await import("./StatusEditor");

const compendium = loadCoreCompendium();
const ACTOR = "gm";

function everestPilot(talents: Record<string, number> = {}): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents,
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Everest One", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: ACTOR,
  };
}

function encounter(talents: Record<string, number> = {}): EncounterState {
  const deploy = deployMech({ actorId: ACTOR, pilot: everestPilot(talents), mechIdx: 0, compendium, combatantId: "c1" });
  if (!deploy.ok) throw new Error(deploy.error);
  return unwrap(applyEncounter(emptyEncounter("e", "E", "2d-square"), deploy.value)).state;
}

let container: HTMLDivElement;
let root: Root;
let state: EncounterState;

const dispatch: EncounterDispatch = (command) => {
  const res = applyEncounter(state, command);
  if (!res.ok) return { ok: false, error: res.error.message };
  state = res.value.state;
  return { ok: true, value: undefined };
};

function mount(): void {
  const c = state.combatants["c1"];
  if (c === undefined) throw new Error("no c1");
  act(() => {
    root.render(<StatusEditor combatant={c} state={state} actorId={ACTOR} dispatch={dispatch} />);
  });
}

function q<T extends HTMLElement>(selector: string): T {
  const el = container.querySelector<T>(selector);
  if (el === null) throw new Error(`the status editor rendered no ${selector}`);
  return el;
}

function setField(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setValue = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setValue === undefined) throw new Error("no native value setter to drive");
  act(() => {
    setValue.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

function add(status: string): void {
  setField(q<HTMLInputElement>(".cw-status-form input"), status);
  act(() => q<HTMLButtonElement>('.cw-status-form button[type="submit"]').click());
}

function instance(name: string) {
  return state.combatants["c1"]?.statuses.find((s) => s.name === name);
}

beforeEach(() => {
  state = encounter();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mount();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("<StatusEditor> — the expiry picker", () => {
  test("save ends + an axis mints a save_ends instance carrying that stat", () => {
    expect(container.querySelector('select[aria-label="save stat"]')).toBeNull();
    setField(q<HTMLSelectElement>('select[aria-label="status expiry"]'), "save_ends");
    setField(q<HTMLSelectElement>('select[aria-label="save stat"]'), "agility");
    add("Slowed");
    expect(instance("Slowed")?.expiry).toEqual({ kind: "save_ends", stat: "agility" });
  });

  test("save ends with no axis mints a bare save_ends (never an invented axis)", () => {
    setField(q<HTMLSelectElement>('select[aria-label="status expiry"]'), "save_ends");
    add("Impaired");
    expect(instance("Impaired")?.expiry).toEqual({ kind: "save_ends" });
  });

  test("until removed overrides a RAW default: an explicit Braced stays until removed", () => {
    setField(q<HTMLSelectElement>('select[aria-label="status expiry"]'), "until_removed");
    add("Braced");
    expect(instance("Braced")?.expiry).toEqual({ kind: "until_removed" });
  });

  test("the default pick sends no expiry, so the engine's RAW default still applies", () => {
    add("Braced");
    expect(instance("Braced")?.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
  });

  test("a successful add resets the picker to default", () => {
    setField(q<HTMLSelectElement>('select[aria-label="status expiry"]'), "save_ends");
    add("Slowed");
    mount();
    expect(q<HTMLSelectElement>('select[aria-label="status expiry"]').value).toBe("default");
    expect(container.querySelector('select[aria-label="save stat"]')).toBeNull();
  });
});

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

