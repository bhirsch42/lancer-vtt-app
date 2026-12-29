/**
 * The reachability test for `t_grease_monkey:1`'s Limited-SYSTEM half of "replenish 1 use of all
 * Limited weapons AND SYSTEMS" — lives here (an engine-layer test), NOT in the pack's own
 * `packs/core-rulebook/entries/talents/grease-monkey.1.test.ts`, because proving
 * reachability needs a REAL `spawnMech` against a REAL `Compendium` (`packages/rules` depends on
 * `@lancer-vtt/compendium`; the pack package deliberately does not). The pack's own entry test stays
 * scoped to the roster-reducer mechanics (no compendium needed); this file is what actually spawns
 * a mech carrying a real Limited SYSTEM in `base.equippedSystems` and proves the whole
 * persist→Rest→redeploy round-trip.
 *
 * **The gap this closes**: `spend_repairs track:"limited"` could reach a Limited WEAPON
 * (`PrintedMechState.limitedUsed`) but not a Limited SYSTEM. A granted action's `Limited {N}` now
 * freezes as its record's own `limited` pool, apart from an ordinary RAW "1/scene" `cap` rate
 * (`decisions/0202`; `spawn/actionFreeze.ts`'s `actionLimited` vs. `parseActionFrequency`), and a
 * parallel `PrintedMechState.limitedSystemUsed` bag, read off that field alone at every
 * persistence boundary (`limitedSystemUsedCounts`), is what closes it.
 *
 * **On shipped content:** no core-rulebook system authors a Limited system in the `actions[].tags`
 * shape this file's synthetic fixture exercises. It DOES exist at the item level: a data grep of
 * `@massif/lancer-data`'s `systems.json` finds 27 core systems carrying `tg_limited` on the SYSTEM
 * ITEM's own `tags` (RAW's actual shape — "Expend a charge" reads as one charge pool for the whole
 * item), zero of which carry `frequency` or an action-level `tg_limited`.
 * `freezeActionCaps`/`actionLimited` carry that item-level arm, so real
 * content exercises this exact reachability shape end to end (the REAL-compendium proof lives in
 * `spawn.test.ts`'s "REAL content, item-level Limited (ms_pattern_a_smoke_charges)" test, plus the
 * deploy-only sibling for a system with no `actions[]` of its own). That item-level arm always
 * POOLS the charges under the bare item id, so the REAL-content round trip below persists and
 * replenishes the pool key, not an affordance key. This file's SYNTHETIC fixture
 * is a deliberate non-vacuity CONTROL — proving `ORDINARY_SCENE_SYS`'s "2/scene" rate is
 * never swept into `limitedSystemUsed` — not a reachability claim.
 */
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium, parsePack } from "@lancer-vtt/compendium";
import { findAffordance, applyEncounter, applyRoster, emptyEncounter, emptyRoster, type Combatant, type EncounterState, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { spawnMech } from "./spawn";
import { extractPrintedMechState } from "./commit";

const GM = "gm";
const BLACKBEARD = "mf_blackbeard"; // a non-Everest frame — carries no frame-trait capped affordance of its own, keeping the assertions below scoped to just the two synthetic systems.

// A synthetic system carrying a granted action with its OWN `Limited {N}` tag (no `frequency`
// string) — the real shape `actionLimited` reads. No shipped core-rulebook system exercises
// this yet (see file header), so this mirrors `spawn.test.ts`'s own synthetic-system precedent.
const LIMITED_SYS = {
  id: "ms_test_limited_sys",
  name: "Test Limited System",
  actions: [{ name: "Overcharge Reactor", activation: "Quick", tags: [{ id: "tg_limited", val: 1 }] }],
};

// A synthetic system carrying an ORDINARY RAW "2/scene" granted action — the SAME
// `{grain:"scene", max}` cap shape the Limited system above freezes, but sourced from
// `frequency`, never `tg_limited`. This is the cap that must NEVER be captured into
// `limitedSystemUsed` — the control this whole file is built to exercise.
const ORDINARY_SCENE_SYS = {
  id: "ms_test_ordinary_scene_sys",
  name: "Test Ordinary Scene System",
  actions: [{ name: "Ping Sensors", activation: "Quick", frequency: "2/scene" }],
};

const baseCompendium = loadCoreCompendium();
const compendium = new Compendium([
  ...baseCompendium.packs,
  parsePack({
    manifest: { name: "synthetic-limited-system-namespace", author: "test", version: "0.0.1" },
    items: { system: [LIMITED_SYS, ORDINARY_SCENE_SYS] },
  }),
]);

function pilotWithBothSystems(): PilotData {
  return {
    id: "p1",
    callsign: "WRENCH",
    name: "Grease Monkey",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 2, eng: 1 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Wrench's Mech",
        frameId: BLACKBEARD,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [LIMITED_SYS.id, ORDINARY_SCENE_SYS.id] }],
      },
    ],
    owner: "actor-1",
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

/** Spawn the real Blackbeard+both-systems combatant, or throw (test setup, not the thing under test). */
function spawnedCombatant(pilot: PilotData): Combatant {
  const r = spawnMech({ combatantId: "c1", pilotData: pilot, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn setup failed: ${r.error}`);
  return r.value;
}

const LIMITED_ACTION_ID = `${LIMITED_SYS.id}:0`;
const ORDINARY_ACTION_ID = `${ORDINARY_SCENE_SYS.id}:0`;

const MAX = { maxHp: 10, maxStructure: 4, maxStress: 4, repairCapMax: 5 };

function rosterWithPilot(pilot: PilotData): RosterState {
  return { schemaVersion: 6, pilots: { [pilot.id]: pilot } };
}

describe("limited_system_charge_namespace (LL0 DSL Primitives IV, P4) — reachability test", () => {
  test("the systems really live in base.equippedSystems, NOT pilotEffectIds (the reachability convention this entry test itself must honor)", () => {
    const c = spawnedCombatant(pilotWithBothSystems());
    expect(c.base.equippedSystems?.map((s) => s.id)).toEqual(expect.arrayContaining([LIMITED_SYS.id, ORDINARY_SCENE_SYS.id]));
    expect(c.base.pilotEffectIds ?? []).not.toContain(LIMITED_SYS.id);
  });

  test("the Limited system's granted action freezes a `limited` pool and no rate; the ordinary system's freezes a scene rate and no pool", () => {
    const c = spawnedCombatant(pilotWithBothSystems());
    expect(findAffordance(c.base.affordances, LIMITED_ACTION_ID)?.limited).toEqual({ max: 1 });
    expect(findAffordance(c.base.affordances, LIMITED_ACTION_ID)?.cap).toBeUndefined();
    expect(findAffordance(c.base.affordances, ORDINARY_ACTION_ID)?.cap).toEqual({ grain: "scene", max: 2 });
    expect(findAffordance(c.base.affordances, ORDINARY_ACTION_ID)?.limited).toBeUndefined();
  });

  test("end to end: consume both actions → commit → Rest replenishes the Limited system's charge on redeploy, WITHOUT ever touching the ordinary ability (which is never persisted at all — it always resets fresh, Rest or no Rest)", () => {
    const pilot = pilotWithBothSystems();
    const spawned = spawnedCombatant(pilot);
    let enc = arena(spawned);

    // Consume the Limited system's lone charge, and fully exhaust the ordinary "2/scene"
    // ability (both uses) — maximizing the visible blast radius if the extractor were ever
    // to blindly capture an unmarked scene-grain ledger slot.
    enc = unwrap(applyEncounter(enc, { type: "spend_action_use", actorId: GM, combatantId: "c1", actionId: LIMITED_ACTION_ID, grain: "scene", max: 1 })).state;
    enc = unwrap(applyEncounter(enc, { type: "spend_action_use", actorId: GM, combatantId: "c1", actionId: ORDINARY_ACTION_ID, grain: "scene", max: 2 })).state;
    enc = unwrap(applyEncounter(enc, { type: "spend_action_use", actorId: GM, combatantId: "c1", actionId: ORDINARY_ACTION_ID, grain: "scene", max: 2 })).state;
    const fought = enc.combatants["c1"]!;
    expect(fought.current.affordanceState?.[LIMITED_ACTION_ID]?.uses).toBe(1);
    expect(fought.current.affordanceState?.[ORDINARY_ACTION_ID]?.uses).toBe(2);

    // Commit: only the MARKED Limited system's consumed charge extracts into limitedSystemUsed.
    let roster = rosterWithPilot(pilot);
    const outcome = extractPrintedMechState({ combatant: fought, roster, compendium });
    expect(outcome.committed).toBe(true);
    if (!outcome.committed) return;
    expect(outcome.limitedSystemUsed).toEqual({ [LIMITED_ACTION_ID]: 1 });
    expect(outcome.limitedUsed).toBeUndefined(); // no Limited WEAPON was touched — separate bag, separate namespace.

    roster = unwrap(
      applyRoster(roster, {
        type: "apply_printed_mech_state",
        actorId: GM,
        pilotId: "p1",
        mechId: "m1",
        limitedSystemUsed: outcome.limitedSystemUsed,
      }),
    ).state;
    expect(roster.pilots["p1"]!.printedMechs["m1"]).toEqual({ limitedSystemUsed: { [LIMITED_ACTION_ID]: 1 } });

    // Redeploy WITHOUT Rest: the Limited system's charge stays consumed (without this it would
    // silently reset to full for free, which is not RAW). The ordinary ability was never
    // captured, so it's fresh regardless.
    const redeployedNoRest = arena(spawnMechFor(roster)).combatants["c1"]!;
    expect(redeployedNoRest.current.affordanceState?.[LIMITED_ACTION_ID]?.uses).toBe(1);
    expect(redeployedNoRest.current.affordanceState?.[ORDINARY_ACTION_ID]?.uses).toBeUndefined();

    // Rest: `spend_repairs track:"limited"` (2 Repairs) replenishes the Limited system's
    // charge — the SAME blanket spend `t_grease_monkey:1` mechanizes.
    roster = unwrap(
      applyRoster(roster, { type: "spend_repairs", actorId: GM, pilotId: "p1", mechId: "m1", track: "limited", ...MAX }),
    ).state;
    // The lone Limited-system charge fully replenishes and drops out (sparse); repairsRemaining
    // itself stays diverged (3 of the roster's 5 Repair Cap — the 2-Repair spend itself).
    expect(roster.pilots["p1"]!.printedMechs["m1"]).toEqual({ repairsRemaining: 3 });

    // Redeploy AFTER Rest: the Limited system's charge is now fully available (no `uses` count
    // at all — pristine == absent). The ordinary ability's redeploy state is IDENTICAL
    // to the no-Rest case above — proving Rest never leaked into the unmarked namespace, the
    // whole point of the `limited` marker/filter.
    const redeployedAfterRest = spawnMechFor(roster);
    expect(redeployedAfterRest.current.affordanceState?.[LIMITED_ACTION_ID]?.uses).toBeUndefined();
    expect(redeployedAfterRest.current.affordanceState?.[ORDINARY_ACTION_ID]?.uses).toBeUndefined();
  });

  // Every shipped Limited system freezes a POOLED cap (`pool: itemId`), so its spent count lives
  // under the pool name, not under any affordance key. This is the round trip on real content:
  // without the pool-keyed capture the commit persisted nothing, the redeploy gave both charges
  // back, and the Rest below was rejected as "nothing to replenish".
  test("REAL pooled system (ms_pattern_a_smoke_charges, Limited 3): spend 2 → commit → redeploy keeps both spent → Rest replenishes 1 → redeploy shows 1 spent → Rest again clears it", () => {
    const POOL = "ms_pattern_a_smoke_charges";
    const pilot = pilotWithBothSystems();
    pilot.mechs[0]!.loadouts[0]!.systems = [POOL];
    const spawned = spawnedCombatant(pilot);
    let enc = arena(spawned);
    for (const actionId of [`${POOL}:0`, `${POOL}:1`]) {
      const limited = findAffordance(spawned.base.affordances, actionId)!.limited!;
      expect(limited).toEqual({ max: 3, pool: POOL });
      enc = unwrap(applyEncounter(enc, { type: "spend_action_use", actorId: GM, combatantId: "c1", actionId, grain: "scene", max: limited.max, pool: limited.pool })).state;
    }

    let roster = rosterWithPilot(pilot);
    const outcome = extractPrintedMechState({ combatant: enc.combatants["c1"]!, roster, compendium });
    expect(outcome.committed).toBe(true);
    if (!outcome.committed) return;
    expect(outcome.limitedSystemUsed).toEqual({ [POOL]: 2 });
    roster = unwrap(
      applyRoster(roster, { type: "apply_printed_mech_state", actorId: GM, pilotId: "p1", mechId: "m1", limitedSystemUsed: outcome.limitedSystemUsed }),
    ).state;

    // Redeploy without Rest: both charges stay spent, and a second commit carries them forward
    // unchanged, so the count survives any number of encounters until a Rest clears it.
    const redeployed = spawnMechFor(roster);
    expect(redeployed.current.affordanceState?.[POOL]?.uses).toBe(2);
    const recommit = extractPrintedMechState({ combatant: redeployed, roster, compendium });
    expect(recommit.committed && recommit.limitedSystemUsed).toEqual({ [POOL]: 2 });

    // Rest: `spend_repairs track:"limited"`, the blanket spend `t_grease_monkey:1` mechanizes,
    // accepts a mech whose only spent charges are a system's, and replenishes 1 on the pool key.
    roster = unwrap(
      applyRoster(roster, { type: "spend_repairs", actorId: GM, pilotId: "p1", mechId: "m1", track: "limited", ...MAX }),
    ).state;
    expect(roster.pilots["p1"]!.printedMechs["m1"]).toEqual({ repairsRemaining: 3, limitedSystemUsed: { [POOL]: 1 } });

    const afterRest = spawnMechFor(roster);
    expect(afterRest.current.affordanceState?.[POOL]?.uses).toBe(1);

    // A second replenish clears the pool; the next redeploy has all 3 charges back.
    roster = unwrap(
      applyRoster(roster, { type: "spend_repairs", actorId: GM, pilotId: "p1", mechId: "m1", track: "limited", ...MAX }),
    ).state;
    expect(roster.pilots["p1"]!.printedMechs["m1"]).toEqual({ repairsRemaining: 1 });
    expect(spawnMechFor(roster).current.affordanceState?.[POOL]).toBeUndefined();
  });

  function spawnMechFor(roster: RosterState): Combatant {
    const r = spawnMech({ combatantId: "c1", pilotData: roster.pilots["p1"]!, mechIdx: 0, compendium });
    if (!r.ok) throw new Error(`redeploy setup failed: ${r.error}`);
    return r.value;
  }
});
