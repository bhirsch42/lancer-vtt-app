/**
 * The **rendered** END COMBAT panel (`between-encounter-flow` 1.3): `planCommit`'s before → after
 * rows, the re-commit warning, and the three choices. Commit and end dispatches the one roster
 * batch (filed under `encounterCommitScope`, the scope "Undo commit" walks) and ends the fight;
 * a rejection keeps the panel open and names it; End without committing and Cancel never write.
 *
 * Mirrors `RoundHeader.render.test.tsx`'s happy-dom / react-dom module-load-order discipline.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// Register/unregister in a MATCHED PAIR — see the `afterAll` below and
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { err, ok, unwrap, type Result } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  applyRoster,
  emptyEncounter,
  encounterCommitScope,
  scopeOfRosterCommand,
  type Combatant,
  type EncounterState,
  type PilotData,
  type RosterCommand,
  type RosterState,
} from "@lancer-vtt/domain";
import { printedMechMaxes, spawnMech, spawnPilot } from "@lancer-vtt/rules";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EndCombatPanel } = await import("./EndCombatPanel");

let root: Root | undefined;
let host: HTMLDivElement | undefined;
/** What the panel's `onEnd` (the `end_combat` dispatch) answers; a test overrides it to reject. */
let endReply: () => Result<void> = () => ok(undefined);
/** Mount the panel as COMMIT WEAR (the fight already over, no `onEnd`). */
let fightOver = false;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  endReply = () => ok(undefined);
  fightOver = false;
});

afterAll(() => {
  if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.unregister();
});

const compendium = loadCoreCompendium();

function pilot(): PilotData {
  return {
    id: "p1",
    callsign: "GUVNA",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: { m1: { repairsRemaining: 4 } },
    mechs: [{ id: "m1", name: "Everest One", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: "p-slot",
  };
}

/** A fight where GUVNA's mech ended at Structure 2 with 3 Repairs left. */
function fight(p: PilotData): EncounterState {
  const spawned = spawnMech({ combatantId: "c1", pilotData: p, mechIdx: 0, compendium });
  if (!spawned.ok) throw new Error(spawned.error);
  const c: Combatant = { ...spawned.value, name: "GUVNA", current: { ...spawned.value.current, structure: 2, resources: { ...spawned.value.current.resources, repair_cap: 3 } } };
  const s = emptyEncounter("fight-a", "Fight A", "2d-hex");
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
}

type Calls = { sent: RosterCommand[]; ended: number; cancelled: number };

function mount(roster: RosterState, reply: (c: RosterCommand) => Result<void> = () => ok(undefined), state: EncounterState = fight(roster.pilots.p1!)): { el: HTMLDivElement; calls: Calls } {
  const calls: Calls = { sent: [], ended: 0, cancelled: 0 };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(EndCombatPanel, {
        state,
        roster,
        compendium,
        encounterId: "fight-a",
        actorId: "gm",
        dispatch: (c: RosterCommand) => {
          calls.sent.push(c);
          return reply(c);
        },
        ...(fightOver
          ? {}
          : {
              onEnd: () => {
                calls.ended++;
                return endReply();
              },
            }),
        onClose: () => calls.cancelled++,
      }),
    ),
  );
  return { el: host, calls };
}

const text = (el: Element | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (el: HTMLElement, label: string) => [...el.querySelectorAll("button")].find((b) => text(b) === label)!;
const rosterOf = (p: PilotData, commits?: Record<string, string>): RosterState => ({ schemaVersion: 10, pilots: { p1: p }, ...(commits ? { encounterCommits: commits } : {}) });

describe("the rows", () => {
  test("each committed mech reads its before → after", () => {
    const p = pilot();
    const maxStructure = printedMechMaxes({ pilot: p, mechId: "m1", compendium })!.maxStructure;
    const { el } = mount(rosterOf(p));
    const row = el.querySelector('[data-combatant="c1"]');
    expect(text(row!.querySelector(".ecp-name"))).toBe("GUVNA");
    expect(text(row!.querySelector(".ecp-changes"))).toBe(`Structure ${maxStructure}→2, Repairs 4→3`);
  });

  test("the re-commit warning shows only when the encounter was committed before", () => {
    const fresh = mount(rosterOf(pilot()));
    expect(fresh.el.querySelector(".ecp-warn")).toBeNull();
    expect(fresh.el.querySelector('[data-combatant="c1"]')).not.toBeNull();
    act(() => root!.unmount());
    root = undefined;
    const again = mount(rosterOf(pilot(), { "fight-a": "2026-09-22T00:00:00.000Z" }));
    expect(text(again.el.querySelector(".ecp-warn"))).toBe(
      "Already committed at 2026-09-22T00:00:00.000Z; committing again overwrites any Repairs spent since.",
    );
  });
});

describe("a keyed allied NPC (3.3)", () => {
  test("gets a row naming its key, and Commit and end writes its wear in the same batch", () => {
    const p = pilot();
    const rocket: Combatant = {
      id: "r1", kind: "npc", name: "ROCKET", persistentNpcKey: "rocket",
      base: { allegiance: "pc", maxHp: 40, maxStructure: 2, maxStress: 2, armor: 0, evasion: 8, edef: 8, speed: 4, size: 2 },
      current: { hp: 18, structure: 2, stress: 2 }, statuses: [], pos: null,
    };
    const state = unwrap(applyEncounter(fight(p), { type: "add_combatant", actorId: "gm", combatant: rocket })).state;
    const roster: RosterState = { ...rosterOf(p), npcWear: { rocket: { hp: 27 } } };
    const { el, calls } = mount(roster, undefined, state);
    const row = el.querySelector('[data-combatant="r1"]');
    expect(text(row!.querySelector(".ecp-name"))).toBe("ROCKET (rocket)");
    expect(text(row!.querySelector(".ecp-changes"))).toBe("HP 27→18");
    act(() => button(el, "Commit and end").click());
    const batch = calls.sent[0]!;
    expect(batch.type === "batch" && batch.commands.some((c) => c.type === "apply_npc_wear" && c.key === "rocket" && c.wear.hp === 18)).toBe(true);
  });
});

describe("a roster pilot on foot (pilot-wear)", () => {
  test("gets a row with its HP, and Commit and end writes it in the same batch", () => {
    const p = pilot();
    const prince: PilotData = { ...pilot(), id: "p2", callsign: "AURELIO", mechs: [], printedMechs: {} };
    const spawned = spawnPilot({ combatantId: "a1", pilotData: prince, compendium });
    if (!spawned.ok) throw new Error(spawned.error);
    const onFoot: Combatant = { ...spawned.value, current: { hp: 5 } };
    const state = unwrap(applyEncounter(fight(p), { type: "add_combatant", actorId: "gm", combatant: onFoot })).state;
    const { el, calls } = mount({ ...rosterOf(p), pilots: { p1: p, p2: prince } }, undefined, state);
    const row = el.querySelector('[data-combatant="a1"]');
    expect(text(row!.querySelector(".ecp-name"))).toBe("AURELIO");
    expect(text(row!.querySelector(".ecp-changes"))).toBe(`HP ${spawned.value.base.maxHp}→5`);
    act(() => button(el, "Commit and end").click());
    const batch = calls.sent[0]!;
    expect(batch.type === "batch" && batch.commands.some((c) => c.type === "set_pilot_hp" && c.pilotId === "p2" && c.hp === 5)).toBe(true);
  });
});

describe("the three choices", () => {
  test("Commit and end dispatches the one commit batch, filed under the encounter's commit scope, then ends", () => {
    const roster = rosterOf(pilot());
    const { el, calls } = mount(roster);
    act(() => button(el, "Commit and end").click());
    expect(calls.sent).toHaveLength(1);
    const batch = calls.sent[0]!;
    expect(scopeOfRosterCommand(batch)).toBe(encounterCommitScope("fight-a"));
    // The batch writes the row's wear, and its one inverse reverts all of it.
    const applied = unwrap(applyRoster(roster, batch, { compendium }));
    expect(applied.state.pilots.p1!.printedMechs.m1).toEqual({ structure: 2, repairsRemaining: 3 });
    expect(unwrap(applyRoster(applied.state, applied.inverse, { compendium })).state).toEqual(roster);
    expect(calls.ended).toBe(1);
  });

  test("a rejected commit keeps the panel open, names the error, and does not end", () => {
    const { el, calls } = mount(rosterOf(pilot()), () => err("roster room not connected"));
    act(() => button(el, "Commit and end").click());
    expect(calls.sent).toHaveLength(1);
    expect(text(el.querySelector(".ecp-error"))).toBe("Commit rejected: roster room not connected");
    expect(calls.ended).toBe(0);
  });

  test("a rejected end keeps the panel open and names it; the commit already landed", () => {
    endReply = () => err("end_combat: the fight already ended at 2026-10-04T20:00:00.000Z");
    const { el, calls } = mount(rosterOf(pilot()));
    act(() => button(el, "Commit and end").click());
    expect(calls.sent).toHaveLength(1);
    expect(calls.ended).toBe(1);
    expect(text(el.querySelector(".ecp-error"))).toBe("End rejected: end_combat: the fight already ended at 2026-10-04T20:00:00.000Z");
  });

  test("End without committing ends and writes nothing; Cancel does neither", () => {
    const a = mount(rosterOf(pilot()));
    act(() => button(a.el, "End without committing").click());
    expect(a.calls).toEqual({ sent: [], ended: 1, cancelled: 0 });
    act(() => root!.unmount());
    root = undefined;
    const b = mount(rosterOf(pilot()));
    act(() => button(b.el, "Cancel").click());
    expect(b.calls).toEqual({ sent: [], ended: 0, cancelled: 1 });
  });
});

describe("COMMIT WEAR (the fight already over)", () => {
  test("the same rows; Commit wear dispatches the one batch and closes, with no end and no End without committing", () => {
    fightOver = true;
    const { el, calls } = mount(rosterOf(pilot()));
    expect(el.querySelector('[role="dialog"]')!.getAttribute("aria-label")).toBe("Commit wear");
    expect(el.querySelector('[data-combatant="c1"]')).not.toBeNull();
    expect(button(el, "End without committing")).toBeUndefined();
    act(() => button(el, "Commit wear").click());
    expect(calls.sent).toHaveLength(1);
    expect(scopeOfRosterCommand(calls.sent[0]!)).toBe(encounterCommitScope("fight-a"));
    expect(calls).toMatchObject({ ended: 0, cancelled: 1 });
  });

  test("a rejected commit keeps it open and names the error", () => {
    fightOver = true;
    const { el, calls } = mount(rosterOf(pilot()), () => err("roster room not connected"));
    act(() => button(el, "Commit wear").click());
    expect(text(el.querySelector(".ecp-error"))).toBe("Commit rejected: roster room not connected");
    expect(calls.cancelled).toBe(0);
  });
});
