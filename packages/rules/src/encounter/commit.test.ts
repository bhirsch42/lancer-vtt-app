/**
 * Commit-extractor tests. The encounter→roster crossing:
 * a post-fight combatant → the sparse `apply_printed_mech_state` payload (or a typed skip).
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import type { Combatant, EncounterState, PilotData, RosterState } from "@lancer-vtt/domain";
import { applyEncounter, applyRoster, emptyEncounter, findAffordance, grantedAffordance } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { spawnMech, spawnPilot } from "./spawn";
import { extractPrintedMechState, planCommit, printedMechMaxes } from "./commit";

const compendium = loadCoreCompendium();
const EVEREST = "mf_standard_pattern_i_everest";

function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Everest One", frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: "actor-1",
  };
}

function rosterOf(pilot: PilotData): RosterState {
  return { schemaVersion: 6, pilots: { [pilot.id]: pilot } };
}

/** Spawn a real Everest combatant (carries breadcrumbs + the repair_cap resource). */
/**
 * A Limited-`N` weapon frozen at `instanceId`, plus the `current` overlay a fight that spent
 * `used` of its charges leaves behind — BOTH ledgers, because `limitedConsumeStep` writes both in
 * one step pair (`affordance-table` Phase 2.1): the `limited:<key>` `resource_set` and its
 * `current.affordanceState[<key>].uses` twin. `limitedUsedCounts` reads the ledger and
 * discriminates on the FROZEN `weapon.limited` marker, so a fixture that seeds a count for a
 * weapon the mech does not carry (or that declares no Limited tag) models a state no fire can
 * reach and would correctly commit nothing.
 */
function limitedWeapon(instanceId: string, limited: number) {
  return {
    id: `mw_limited_${instanceId.replace(":", "_")}`,
    name: `Limited ${instanceId}`,
    instanceId,
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
    ap: false,
    overkill: false,
    reliable: 0,
    limited,
    range: [{ kind: "range" as const, val: 5 }],
  };
}

/** Layers `limitedWeapon` frozen weapons + their spent charges onto a spawned combatant. */
function withLimitedSpent(c: Combatant, spent: Record<string, number>): Combatant {
  return {
    ...c,
    base: { ...c.base, weapons: Object.keys(spent).map((k) => limitedWeapon(k, 3)) },
    current: {
      ...c.current,
      affordanceState: { ...c.current.affordanceState, ...Object.fromEntries(Object.entries(spent).map(([k, n]) => [k, { uses: n }])) },
    },
  };
}

function spawnedEverest(pilot: PilotData): Combatant {
  const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

describe("extractPrintedMechState", () => {
  test("a full, undamaged combatant commits an all-pristine (empty) payload", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const out = extractPrintedMechState({ combatant: c, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.pilotId).toBe("p1");
    expect(out.mechId).toBe("m1");
    // No diverged fields → the apply will delete the key (pristine).
    expect(out.hp).toBeUndefined();
    expect(out.structure).toBeUndefined();
    expect(out.repairsRemaining).toBeUndefined();
  });

  test("a damaged combatant commits a sparse payload (only diverged tracks)", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    // Mutate the live combatant as a fight would: take HP + structure damage, spend cap.
    const damaged: Combatant = {
      ...c,
      current: { ...c.current, hp: 4, structure: 2, resources: { repair_cap: 1 } },
    };
    const out = extractPrintedMechState({ combatant: damaged, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.hp).toBe(4);
    expect(out.structure).toBe(2);
    expect(out.repairsRemaining).toBe(1);
    // stress was full → dropped (sparse).
    expect(out.stress).toBeUndefined();
  });

  test("pilots-on-foot-combat D9.5: a combatant carrying the live Eject-lockout resource commits ejectSpent: true, independent of the track fields", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const ejected: Combatant = {
      ...c,
      current: { ...c.current, hp: 5, resources: { ...c.current.resources, eject_lockout: 1 } },
    };
    const out = extractPrintedMechState({ combatant: ejected, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.ejectSpent).toBe(true);
    expect(out.hp).toBe(5); // ordinary attrition still commits alongside it
  });

  test("no Eject-lockout resource → ejectSpent omitted entirely", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const out = extractPrintedMechState({ combatant: c, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.ejectSpent).toBeUndefined();
  });

  test("system-trauma-destruction Phase 3: a combatant carrying destroyed:<key> resource markers commits destroyedItems (the bare keys)", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const damaged: Combatant = {
      ...c,
      current: { ...c.current, resources: { ...c.current.resources, "destroyed:0:0": 1, "destroyed:system:1": 1 } },
    };
    const out = extractPrintedMechState({ combatant: damaged, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.destroyedItems).toBeDefined();
    expect(out.destroyedItems?.sort()).toEqual(["0:0", "system:1"]);
  });

  test("system-trauma-destruction Phase 3: no destroyed:<key> markers → destroyedItems omitted entirely (sparse)", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const out = extractPrintedMechState({ combatant: c, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.destroyedItems).toBeUndefined();
  });

  test("skips an NPC (ephemeral)", () => {
    const npc: Combatant = {
      id: "n1", kind: "npc", name: "Grunt",
      base: { allegiance: "npc", maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1},
      current: { hp: 3, heat: 0 }, statuses: [], pos: null,
    };
    const out = extractPrintedMechState({ combatant: npc, roster: rosterOf(everestPilot()), compendium });
    expect(out.committed).toBe(false);
  });

  test("mech-destruction D9: a destroyed (non-vaporized) combatant commits a wreck marker, dropping the track fields", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const dead: Combatant = {
      ...c,
      // Even with mid-fight damage on the frozen combatant, the destroyed marker wins —
      // hp/structure/stress/repairsRemaining are meaningless mid-destruction and dropped.
      current: { ...c.current, hp: 4, structure: 2, resources: { repair_cap: 1 } },
      statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }],
    };
    const out = extractPrintedMechState({ combatant: dead, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.pilotId).toBe("p1");
    expect(out.mechId).toBe("m1");
    expect(out.destroyed).toBe("wreck");
    expect(out.hp).toBeUndefined();
    expect(out.structure).toBeUndefined();
    expect(out.stress).toBeUndefined();
    expect(out.repairsRemaining).toBeUndefined();
  });

  test("system-trauma-destruction Phase 3 x mech-destruction D9: a wreck-commit drops destroyedItems too — a wrecked mech's items are moot", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const dead: Combatant = {
      ...c,
      // The mech carried a destroyed weapon BEFORE it was finished off — the wreck marker
      // still wins, and destroyedItems is never populated alongside `destroyed`.
      current: { ...c.current, resources: { ...c.current.resources, "destroyed:0:0": 1 } },
      statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }],
    };
    const out = extractPrintedMechState({ combatant: dead, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.destroyed).toBe("wreck");
    expect(out.destroyedItems).toBeUndefined();
  });

  test("LL0 DSL Primitives III, P5: a combatant carrying limited:<key> resource markers commits limitedUsed (bare keys → consumed counts)", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const damaged = withLimitedSpent(c, { "0:0": 2, "1:0": 1 });
    const out = extractPrintedMechState({ combatant: damaged, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.limitedUsed).toEqual({ "0:0": 2, "1:0": 1 });
  });

  test("the charge commits off current.affordanceState, keyed by the weapon's instance key", () => {
    // Written in Phase 2.1 as the discriminating arm — back when `limitedConsumeStep` wrote both
    // ledgers, this was the only one that could say WHICH the extractor read, and it reddened when
    // `limitedUsedCounts` was pointed back at the `limited:` prefix scan (measured). Phase 3.1
    // deleted that prefix, so every arm here is now ledger-only and this one no longer
    // discriminates; it is kept as the hand-seeded (rather than fire-earned) fixture arm.
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const ledgerOnly: Combatant = {
      ...c,
      base: { ...c.base, weapons: [limitedWeapon("0:0", 3)] },
      current: { ...c.current, affordanceState: { "0:0": { uses: 2 } } },
    };
    expect(ledgerOnly.current.resources?.["limited:0:0"]).toBeUndefined(); // the deleted prefix really is gone
    const out = extractPrintedMechState({ combatant: ledgerOnly, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.limitedUsed).toEqual({ "0:0": 2 });
  });

  test("a consumed count for a weapon the mech does NOT carry commits nothing — the frozen `weapon.limited` marker is the discriminator now that the ledger has no prefixes", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const stray: Combatant = { ...c, current: { ...c.current, affordanceState: { "9:9": { uses: 1 } } } };
    const out = extractPrintedMechState({ combatant: stray, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.limitedUsed).toBeUndefined();
  });

  test("LL0 DSL Primitives III, P5: no limited:<key> markers → limitedUsed omitted entirely (sparse)", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const out = extractPrintedMechState({ combatant: c, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.limitedUsed).toBeUndefined();
  });

  test("LL0 DSL Primitives III, P5 x mech-destruction D9: a wreck-commit drops limitedUsed too — a wrecked mech's charges are moot", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const spent = withLimitedSpent(c, { "0:0": 1 });
    const dead: Combatant = { ...spent, statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }] };
    const out = extractPrintedMechState({ combatant: dead, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.destroyed).toBe("wreck");
    expect(out.limitedUsed).toBeUndefined();
  });

  test("LL0 DSL Primitives IV, P4, limited_system_charge_namespace: a combatant carrying a MARKED-Limited ledger entry commits limitedSystemUsed", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const damaged: Combatant = {
      ...c,
      base: { ...c.base, affordances: [grantedAffordance("ms_sys_a", 0, { limited: { max: 1 } })] },
      current: { ...c.current, affordanceState: { ...c.current.affordanceState, "ms_sys_a:0": { uses: 1 } } },
    };
    const out = extractPrintedMechState({ combatant: damaged, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.limitedSystemUsed).toEqual({ "ms_sys_a:0": 1 });
  });

  // Every shipped Limited system freezes a POOLED cap, so the spend lands on the pool slot (the
  // bare item id), not on either affordance key. Spending through both of Smoke Charges' ids is
  // what shows the capture reads that one slot, once.
  test("pooled-limited-charge-redeploy: REAL ms_pattern_a_smoke_charges, one charge spent through each of its two ids, commits limitedSystemUsed under the pool key", () => {
    const pilot = everestPilot();
    pilot.mechs[0]!.loadouts[0]!.systems = ["ms_pattern_a_smoke_charges"];
    const c = spawnedEverest(pilot);
    let enc = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
    for (const actionId of ["ms_pattern_a_smoke_charges:0", "ms_pattern_a_smoke_charges:1"]) {
      const limited = findAffordance(c.base.affordances, actionId)!.limited!;
      enc = unwrap(applyEncounter(enc, { type: "spend_action_use", actorId: "gm", combatantId: "c1", actionId, grain: "scene", max: limited.max, pool: limited.pool })).state;
    }
    const out = extractPrintedMechState({ combatant: enc.combatants["c1"]!, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.limitedSystemUsed).toEqual({ ms_pattern_a_smoke_charges: 2 });
  });

  test("LL0 DSL Primitives IV, P4: an UNMARKED (ordinary RAW '1/scene') ledger entry is NEVER captured into limitedSystemUsed — the load-bearing distinction this primitive threads", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const damaged: Combatant = {
      ...c,
      // A scene-grain `cap` rate and no `limited` pool — the ordinary RAW "1/scene" ability case.
      base: { ...c.base, affordances: [grantedAffordance("ms_sys_ordinary", 0, { cap: { grain: "scene", max: 2 } })] },
      current: { ...c.current, affordanceState: { ...c.current.affordanceState, "ms_sys_ordinary:0": { uses: 2 } } },
    };
    const out = extractPrintedMechState({ combatant: damaged, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.limitedSystemUsed).toBeUndefined();
  });

  test("LL0 DSL Primitives IV, P4: a marked AND an unmarked ledger entry on the SAME combatant split correctly — only the marked one commits", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const damaged: Combatant = {
      ...c,
      base: {
        ...c.base,
        affordances: [
          grantedAffordance("ms_sys_a", 0, { limited: { max: 1 } }),
          grantedAffordance("ms_sys_ordinary", 0, { cap: { grain: "scene", max: 2 } }),
        ],
      },
      current: {
        ...c.current,
        affordanceState: { ...c.current.affordanceState, "ms_sys_a:0": { uses: 1 }, "ms_sys_ordinary:0": { uses: 2 } },
      },
    };
    const out = extractPrintedMechState({ combatant: damaged, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.limitedSystemUsed).toEqual({ "ms_sys_a:0": 1 });
  });

  test("LL0 DSL Primitives IV, P4: no Limited-marked affordances → limitedSystemUsed omitted entirely (sparse)", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const out = extractPrintedMechState({ combatant: c, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.limitedSystemUsed).toBeUndefined();
  });

  test("LL0 DSL Primitives IV, P4 x mech-destruction D9: a wreck-commit drops limitedSystemUsed too — a wrecked mech's charges are moot", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const dead: Combatant = {
      ...c,
      base: { ...c.base, affordances: [grantedAffordance("ms_sys_a", 0, { limited: { max: 1 } })] },
      current: { ...c.current, affordanceState: { ...c.current.affordanceState, "ms_sys_a:0": { uses: 1 } } },
      statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }],
    };
    const out = extractPrintedMechState({ combatant: dead, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.destroyed).toBe("wreck");
    expect(out.limitedSystemUsed).toBeUndefined();
  });

  test("mech-destruction D9: a Vaporized combatant commits a vaporized marker (the meltdown-annihilated case)", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const vaporized: Combatant = {
      ...c,
      statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }, { name: "Vaporized", expiry: { kind: "scene" } }],
    };
    const out = extractPrintedMechState({ combatant: vaporized, roster: rosterOf(pilot), compendium });
    expect(out.committed).toBe(true);
    if (!out.committed) return;
    expect(out.destroyed).toBe("vaporized");
  });

  test("mech-destruction D9: still tolerates a dangling ref on a destroyed combatant — skips, never faults", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const dead: Combatant = { ...c, statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }] };
    const empty: RosterState = { schemaVersion: 6, pilots: {} };
    const out = extractPrintedMechState({ combatant: dead, roster: empty, compendium });
    expect(out.committed).toBe(false);
  });

  test("tolerates a dangling mech ref (mech deleted/reprinted mid-fight) — skips, never faults", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    // The roster no longer has mech m1 (deleted between deploy and commit).
    const rosterMissingMech: RosterState = { schemaVersion: 6, pilots: { p1: { ...pilot, mechs: [] } } };
    const out = extractPrintedMechState({ combatant: c, roster: rosterMissingMech, compendium });
    expect(out.committed).toBe(false);
    if (out.committed) return;
    expect(out.reason).toContain("dangling");
  });

  test("tolerates a dangling pilot ref (pilot deleted) — skips, never faults", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const empty: RosterState = { schemaVersion: 6, pilots: {} };
    const out = extractPrintedMechState({ combatant: c, roster: empty, compendium });
    expect(out.committed).toBe(false);
  });
});

/** An encounter holding `combatants`, added through the reducer. */
function encounterOf(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("fight-a", "Fight A", "2d-hex");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** A second Everest pilot, so a plan can span two pilots. */
function secondPilot(): PilotData {
  const p = everestPilot();
  return { ...p, id: "p2", callsign: "WREN", mechs: [{ ...p.mechs[0]!, id: "m2", name: "Everest Two" }] };
}

const NOW = "2026-09-26T20:00:00.000Z";

describe("planCommit", () => {
  test("a row carries the roster's before and the commit's after, resolved to full values", () => {
    const pilot: PilotData = { ...everestPilot(), printedMechs: { m1: { hp: 10, repairsRemaining: 3 } } };
    const maxes = printedMechMaxes({ pilot, mechId: "m1", compendium })!;
    const c = spawnedEverest(pilot);
    const fought: Combatant = { ...c, current: { ...c.current, hp: 4, structure: 2, resources: { ...c.current.resources, repair_cap: 2, "destroyed:0:0": 1 } } };
    const plan = planCommit({ state: encounterOf(fought), roster: rosterOf(pilot), compendium, encounterId: "fight-a", now: NOW, actorId: "gm" });
    expect(plan.skipped).toEqual([]);
    expect(plan.rows).toHaveLength(1);
    const row = plan.rows[0]!;
    expect(row).toMatchObject({ combatantId: "c1", combatantName: c.name, pilotId: "p1", mechId: "m1" });
    expect(row.before).toEqual({ hp: 10, structure: maxes.maxStructure, stress: maxes.maxStress, repairsRemaining: 3, destroyedItems: [] });
    expect(row.after).toEqual({ hp: 4, structure: 2, stress: maxes.maxStress, repairsRemaining: 2, destroyedItems: ["0:0"] });
  });

  test("a destroyed mech's row carries the wreck marker", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const dead: Combatant = { ...c, statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }] };
    const plan = planCommit({ state: encounterOf(dead), roster: rosterOf(pilot), compendium, encounterId: "fight-a", now: NOW, actorId: "gm" });
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]!.before.destroyed).toBeUndefined();
    expect(plan.rows[0]!.after.destroyed).toBe("wreck");
    expect(plan.batch.commands[1]).toEqual({ type: "apply_printed_mech_state", actorId: "gm", pilotId: "p1", mechId: "m1", destroyed: "wreck" });
  });

  test("a dangling breadcrumb is skipped, an NPC is not a candidate", () => {
    const pilot = everestPilot();
    const c = spawnedEverest(pilot);
    const npc: Combatant = {
      id: "n1", kind: "npc", name: "Grunt",
      base: { allegiance: "npc", maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 },
      current: { hp: 3, heat: 0 }, statuses: [], pos: null,
    };
    // The pilot was deleted mid-fight: the roster no longer holds p1.
    const plan = planCommit({ state: encounterOf(c, npc), roster: { schemaVersion: 9, pilots: {} }, compendium, encounterId: "fight-a", now: NOW, actorId: "gm" });
    expect(plan.rows).toEqual([]);
    expect(plan.skipped).toEqual([{ combatantId: "c1", reason: expect.stringContaining("dangling") }]);
    expect(plan.batch.commands).toEqual([{ type: "record_encounter_commit", actorId: "gm", encounterId: "fight-a", at: NOW }]);
  });

  test("the batch records the commit, then writes each mech, and applies as one command", () => {
    const p1 = everestPilot();
    const p2 = secondPilot();
    const a = spawnedEverest(p1);
    const b0 = spawnMech({ combatantId: "c2", pilotData: p2, mechIdx: 0, compendium });
    if (!b0.ok) throw new Error(b0.error);
    const b: Combatant = { ...b0.value, current: { ...b0.value.current, hp: 7 } };
    const roster: RosterState = { schemaVersion: 9, pilots: { p1, p2 }, encounterCommits: { "fight-a": "2026-09-22T00:00:00.000Z" } };
    const plan = planCommit({ state: encounterOf(a, b), roster, compendium, encounterId: "fight-a", now: NOW, actorId: "gm" });
    expect(plan.priorCommitAt).toBe("2026-09-22T00:00:00.000Z");
    expect(plan.batch).toEqual({
      type: "batch",
      commands: [
        { type: "record_encounter_commit", actorId: "gm", encounterId: "fight-a", at: NOW },
        { type: "apply_printed_mech_state", actorId: "gm", pilotId: "p1", mechId: "m1" },
        { type: "apply_printed_mech_state", actorId: "gm", pilotId: "p2", mechId: "m2", hp: 7 },
      ],
    });
    // One command: it writes both mechs and the record, and its one inverse reverts all of it.
    const applied = unwrap(applyRoster(roster, plan.batch, { compendium }));
    expect(applied.state.pilots.p2!.printedMechs).toEqual({ m2: { hp: 7 } });
    expect(applied.state.encounterCommits).toEqual({ "fight-a": NOW });
    expect(unwrap(applyRoster(applied.state, applied.inverse, { compendium })).state).toEqual(roster);
  });

  // `between-encounter-flow` 3.3: a keyed allied NPC commits into `npcWear` (`decisions/0196`).
  describe("a keyed allied NPC", () => {
    const rig = (id: string, current: Combatant["current"], extra: Partial<Combatant> = {}): Combatant => ({
      id, kind: "npc", name: "ROCKET",
      base: { allegiance: "pc", maxHp: 40, maxStructure: 2, maxStress: 2, armor: 0, evasion: 8, edef: 8, speed: 4, size: 2 },
      current, statuses: [], pos: null, persistentNpcKey: "rocket", ...extra,
    });

    test("its row reads the ledger's before and the fight's after, and the batch writes apply_npc_wear", () => {
      const roster: RosterState = { schemaVersion: 10, pilots: {}, npcWear: { rocket: { hp: 27 } } };
      const plan = planCommit({ state: encounterOf(rig("r1", { hp: 18, structure: 1, stress: 2 })), roster, compendium, encounterId: "fight-a", now: NOW, actorId: "gm" });
      expect(plan.skipped).toEqual([]);
      expect(plan.npcRows).toEqual([{
        combatantId: "r1", combatantName: "ROCKET", key: "rocket",
        before: { hp: 27, structure: 2, stress: 2, destroyed: false },
        after: { hp: 18, structure: 1, stress: 2, destroyed: false },
        wear: { hp: 18, structure: 1 },
      }]);
      expect(plan.batch.commands[1]).toEqual({ type: "apply_npc_wear", actorId: "gm", key: "rocket", wear: { hp: 18, structure: 1 } });
      // Applied as one command with the record, and one inverse reverts both.
      const applied = unwrap(applyRoster(roster, plan.batch, { compendium }));
      expect(applied.state.npcWear).toEqual({ rocket: { hp: 18, structure: 1 } });
      expect(unwrap(applyRoster(applied.state, applied.inverse, { compendium })).state).toEqual(roster);
    });

    test("a destroyed keyed NPC commits the destroyed marker; a pristine one clears its entry", () => {
      const dead = planCommit({ state: encounterOf(rig("r1", { hp: 0 }, { statuses: [{ name: "Destroyed", expiry: { kind: "scene" } }] })), roster: { schemaVersion: 10, pilots: {} }, compendium, encounterId: "f", now: NOW, actorId: "gm" });
      expect(dead.npcRows[0]!.wear).toEqual({ destroyed: true });
      const fresh = planCommit({ state: encounterOf(rig("r1", { hp: 40, structure: 2, stress: 2 })), roster: { schemaVersion: 10, pilots: {}, npcWear: { rocket: { hp: 27 } } }, compendium, encounterId: "f", now: NOW, actorId: "gm" });
      expect(fresh.npcRows[0]!.wear).toEqual({});
      expect("npcWear" in unwrap(applyRoster({ schemaVersion: 10, pilots: {}, npcWear: { rocket: { hp: 27 } } }, fresh.batch, { compendium })).state).toBe(false);
    });

    test("an unkeyed NPC is not a candidate, and a second combatant on the same key is skipped", () => {
      const { persistentNpcKey: _k, ...unkeyed } = rig("n1", { hp: 3 });
      const plan = planCommit({ state: encounterOf(rig("r1", { hp: 18 }), rig("r2", { hp: 5 }), { ...unkeyed, id: "n1" }), roster: { schemaVersion: 10, pilots: {} }, compendium, encounterId: "f", now: NOW, actorId: "gm" });
      expect(plan.npcRows.map((r) => r.combatantId)).toEqual(["r1"]);
      expect(plan.skipped).toEqual([{ combatantId: "r2", reason: expect.stringContaining('"rocket" is already committed from ROCKET') }]);
    });
  });

  // `pilot-wear`: a roster pilot on foot carries its HP into `PilotData.currentHp`.
  describe("a pilot on foot", () => {
    const onFoot = (pilot: PilotData, hp: number, extra: Partial<Combatant> = {}): Combatant => {
      const r = spawnPilot({ combatantId: "pc1", pilotData: pilot, compendium });
      if (!r.ok) throw new Error(r.error);
      return { ...r.value, current: { ...r.value.current, hp }, ...extra };
    };

    test("its row reads the roster's before and the fight's after, and the batch writes set_pilot_hp", () => {
      const pilot: PilotData = { ...everestPilot(), mechs: [] };
      const c = onFoot(pilot, 5);
      const roster = rosterOf(pilot);
      const plan = planCommit({ state: encounterOf(c), roster, compendium, encounterId: "fight-a", now: NOW, actorId: "gm" });
      expect(plan.skipped).toEqual([]);
      expect(plan.pilotRows).toEqual([{ combatantId: "pc1", combatantName: "RAVEN", pilotId: "p1", maxHp: c.base.maxHp, before: c.base.maxHp, after: 5 }]);
      expect(plan.batch.commands[1]).toEqual({ type: "set_pilot_hp", actorId: "gm", pilotId: "p1", hp: 5 });
      const applied = unwrap(applyRoster(roster, plan.batch, { compendium }));
      expect(applied.state.pilots.p1!.currentHp).toBe(5);
      expect(unwrap(applyRoster(applied.state, applied.inverse, { compendium })).state).toEqual(roster);
    });

    test("a pilot back at full clears the carried HP; a pilot no longer on the roster is skipped", () => {
      const pilot: PilotData = { ...everestPilot(), mechs: [], currentHp: 3 };
      const healed = onFoot(pilot, 999);
      const full = planCommit({ state: encounterOf({ ...healed, current: { hp: healed.base.maxHp } }), roster: rosterOf(pilot), compendium, encounterId: "f", now: NOW, actorId: "gm" });
      expect(full.pilotRows[0]!).toMatchObject({ before: 3, after: healed.base.maxHp });
      expect(full.batch.commands[1]).toEqual({ type: "set_pilot_hp", actorId: "gm", pilotId: "p1" });
      const gone = planCommit({ state: encounterOf(onFoot(pilot, 2)), roster: { schemaVersion: 12, pilots: {} }, compendium, encounterId: "f", now: NOW, actorId: "gm" });
      expect(gone.pilotRows).toEqual([]);
      expect(gone.skipped).toEqual([{ combatantId: "pc1", reason: expect.stringContaining("no longer exists") }]);
      const twice = planCommit({ state: encounterOf(onFoot(pilot, 2), onFoot(pilot, 4, { id: "pc2" })), roster: rosterOf(pilot), compendium, encounterId: "f", now: NOW, actorId: "gm" });
      expect(twice.pilotRows.map((r) => r.combatantId)).toEqual(["pc1"]);
      expect(twice.skipped).toEqual([{ combatantId: "pc2", reason: expect.stringContaining("already committed") }]);
    });
  });

  test("combatantIds narrows the candidates to the named combatants", () => {
    const p1 = everestPilot();
    const p2 = secondPilot();
    const a = spawnedEverest(p1);
    const b0 = spawnMech({ combatantId: "c2", pilotData: p2, mechIdx: 0, compendium });
    if (!b0.ok) throw new Error(b0.error);
    const plan = planCommit({ state: encounterOf(a, b0.value), roster: { schemaVersion: 9, pilots: { p1, p2 } }, compendium, encounterId: "fight-a", now: NOW, actorId: "gm", combatantIds: ["c2"] });
    expect(plan.rows.map((r) => r.combatantId)).toEqual(["c2"]);
    expect(plan.priorCommitAt).toBeUndefined();
  });
});
