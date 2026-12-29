/**
 * **The v24 fold reads an old encounter identically** (`decisions/0202`, `npc-frequency-caps` 2.2).
 * A v23 record carried a Limited pool as `cap: {grain: "scene", max, limited: true, pool}`; v24 moves
 * it into `limited: {max, pool}`. The fixture is a REAL spawn (Smoke Charges, Limited 3, pooled across
 * its grenade and its mine, plus the Core Power pool) rewritten back into the v23 shape, with two
 * charges already spent on the pool slot. Loaded forward, every read the economy takes — the gate,
 * the row state, the commit extractor — answers as it did before the split.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { CURRENT_ENCOUNTER_SCHEMA_VERSION, applyEncounter, emptyEncounter, limitedSystemUsedCounts, loadEncounter, type Affordance, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { spawnMech } from "./spawn";
import { checkGrantedActionLegality } from "./economy/carriedActions";
import { featureState } from "./economy/featureState";

const SMOKE = "ms_pattern_a_smoke_charges";
const compendium = loadCoreCompendium();

function pilot(): PilotData {
  return {
    id: "p1",
    callsign: "HAZE",
    name: "Test Pilot",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: ["pg_patch"],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Haze", frameId: "mf_blackbeard", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [SMOKE] }] }],
    owner: "actor-1",
  };
}

/** The v23 spelling of a record: a Limited pool rode `cap` with the `limited: true` marker. */
function toV23(a: Affordance): unknown {
  if (!a.limited) return a;
  const { limited, ...rest } = a;
  return { ...rest, cap: { grain: "scene", max: limited.max, limited: true, ...(limited.pool !== undefined ? { pool: limited.pool } : {}) } };
}

function spentEncounter(): EncounterState {
  const spawned = spawnMech({ combatantId: "c1", pilotData: pilot(), mechIdx: 0, compendium });
  if (!spawned.ok) throw new Error(spawned.error);
  let s = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: spawned.value })).state;
  for (const actionId of [`${SMOKE}:0`, `${SMOKE}:1`]) {
    s = unwrap(applyEncounter(s, { type: "spend_action_use", actorId: "gm", combatantId: "c1", actionId, grain: "scene", max: 3, pool: SMOKE })).state;
  }
  return s;
}

function asV23(s: EncounterState): unknown {
  const c = s.combatants["c1"]!;
  const block = c.base.pilotBlock;
  const base = {
    ...c.base,
    affordances: c.base.affordances?.map(toV23),
    ...(block ? { pilotBlock: { ...block, affordances: block.affordances?.map(toV23) } } : {}),
  };
  return JSON.parse(JSON.stringify({ ...s, schemaVersion: 23, combatants: { c1: { ...c, base } } }));
}

describe("v24 fold — a v23 Limited cap becomes a `limited` pool and reads identically", () => {
  test("premise: the v23 fixture really carries the old shape", () => {
    const old = asV23(spentEncounter()) as { combatants: { c1: { base: { affordances: { key: string; cap?: unknown }[] } } } };
    expect(old.combatants.c1.base.affordances.find((a) => a.key === `${SMOKE}:0`)?.cap).toEqual({ grain: "scene", max: 3, limited: true, pool: SMOKE });
  });

  test("loading folds every record (base and pilot block) to the live v24 shape — byte-identical to a fresh v24 save", () => {
    const fresh = spentEncounter();
    const loaded = unwrap(loadEncounter(asV23(fresh), "enc"));
    expect(loaded.schemaVersion).toBe(CURRENT_ENCOUNTER_SCHEMA_VERSION);
    expect(loaded.combatants["c1"]!.base).toEqual(fresh.combatants["c1"]!.base);
    expect(loaded.combatants["c1"]!.current.affordanceState).toEqual({ [SMOKE]: { uses: 2 } });
  });

  test("the folded encounter reads as before: one charge left on both ids, the gate open, the commit persists the pool", () => {
    let loaded = unwrap(loadEncounter(asV23(spentEncounter()), "enc"));
    const c = () => loaded.combatants["c1"]!;
    for (const key of [`${SMOKE}:0`, `${SMOKE}:1`]) {
      expect(featureState({ combatant: c(), state: loaded, key }).uses).toEqual({ left: 1, max: 3, per: "scene" });
    }
    expect(limitedSystemUsedCounts(c().current.affordanceState, c().base.affordances)).toEqual({ [SMOKE]: 2 });
    expect(checkGrantedActionLegality({ state: loaded, actor: "c1", action: `${SMOKE}:1` }).ok).toBe(true);
    loaded = unwrap(applyEncounter(loaded, { type: "spend_action_use", actorId: "gm", combatantId: "c1", actionId: `${SMOKE}:1`, grain: "scene", max: 3, pool: SMOKE })).state;
    expect(checkGrantedActionLegality({ state: loaded, actor: "c1", action: `${SMOKE}:0` }).ok).toBe(false);
  });

  test("the fold is idempotent: loading a v24 save returns the same records", () => {
    const fresh = spentEncounter();
    const once = unwrap(loadEncounter(JSON.parse(JSON.stringify(fresh)), "enc"));
    expect(once.combatants["c1"]!.base).toEqual(fresh.combatants["c1"]!.base);
  });
});
