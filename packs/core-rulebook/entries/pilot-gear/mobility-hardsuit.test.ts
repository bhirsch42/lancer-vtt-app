/**
 * Entry test — `pg_mobility_hardsuit` (Mobility Hardsuit): "These hardsuits have integrated
 * flight systems, allowing pilots to fly when they move or Boost."
 *
 * **LL0 DSL Primitives VI, P2 pack-writer window (2026-07-22) — FULL CLEAR** of the
 * `pilot_gear_effect_gather_vector` demand. The engine half (already shipped, this
 * worktree) built `CombatantBase.pilotGearEffectIds` — `freezePilotGearEffectIds(pilot)`
 * in `spawn.ts` freezes `pilot.gear` VERBATIM (pilot-gear ids are native `pg_…`
 * compendium ids, no synthesis) into `spawnMech`'s frozen `base`, and `combatantEffectIds`
 * (`loader.ts`) merges it into the SAME 3-way gather every `talent`/`system` clause already
 * rides — including `resolveActionTakenTrigger`'s `on_action_taken` point, exactly what
 * this clause needs. `reachabilityKindOf`/`verifyEntryCarrier` also gained a `"pilot_gear"`
 * classification arm for the `pg_` prefix.
 *
 * With the vector shipped, this entry's Boost-gated Flying grant reuses the IDENTICAL
 * clause shape `ms_rapid_burst_jump_jet_system` (LL0 DSL Primitives V, P3) already proved:
 * a `triggered` clause bound to `on_action_taken`, gated `action_identity:"boost"`,
 * granting `Flying` to `self`, here for `this_turn` (RAW's land-at-turn-end rider). This file
 * mirrors that entry test's structure, swapping only the carrier shape. The second clause, the
 * free Fly action on the pilot's bar, is driven end to end by `cli/proofs/mobility-hardsuit-fly.test.ts`.
 *
 * **Reachability convention** (`decisions/0083`): the fixture carries the entry in
 * `base.pilotGearEffectIds` — WHERE PILOT GEAR REALLY LIVES post-vector — verified by
 * `verifyEntryCarrier`, with a control proving the `pilotEffectIds`-hack shape (the
 * TALENT/core-bonus field) is REJECTED for a pilot-gear id (the exact false-clear shape
 * this tooling exists to catch).
 *
 * **`session-one-combat-readiness` Phase 3.1 (D2) re-author: the fixture is now a `kind:
 * "pilot"` carrier, not a mech.** Pre-3.1, `spawnMech` was the ONLY carrier that ever froze
 * `pilotGearEffectIds`, so a `kind: "mech"` fixture was a faithful mirror of the real (if
 * inverted) shipped behaviour. Phase 3.1 moved the freeze onto `spawnPilot`/
 * `spawnDismountedPilot` — `spawnMech` no longer sets this field at all — so a mech fixture
 * would now document a carrier shape a real `spawnMech`'d combatant can never have. This
 * entry test's whole job is fidelity to "where it really lives" (the file's own convention
 * quoted above); re-authoring the fixture to `kind: "pilot"` is what keeps that true. The
 * DSL clause + `verifyEntryCarrier`'s classification logic are both carrier-shape-agnostic
 * (`carriesAsPilotEffect` only reads `base.pilotGearEffectIds`, never `kind`), so this is a
 * fixture-fidelity change only — none of the four tests' assertions changed shape.
 *
 * **Why this fixture builds `base.pilotGearEffectIds` directly rather than calling
 * `spawnPilot`:** this was written when `packs/core-rulebook` had no `@lancer-vtt/compendium`
 * dependency; it has one since 2fb59e48 (`package.json`), so a new test may call
 * `loadCoreCompendium()`/`spawnPilot` — the fixture is kept for the same reason
 * `pg_stealth_hardsuit`'s and `t_grease_monkey:1`'s own entry tests exercise the engine
 * mechanism through a hand-built fixture rather than a real spawn. The sibling template
 * this entry test mirrors (`ms_rapid_burst_jump_jet_system`) follows the exact same convention
 * — its own `systemCarrier()` fixture builds `base.equippedSystems` directly, it never
 * calls `spawnMech` either. The proof that a REAL `spawnPilot`'d pilot with this gear in
 * `pilot.gear` actually freezes into `base.pilotGearEffectIds` (verbatim, no synthesis, and
 * NEVER onto a `spawnMech`'d mech) already lives at the engine layer:
 * `packages/rules/src/encounter/spawn.test.ts` ("spawnPilot — freezes the pilot's
 * gear-effect ids" + "spawnMech — does NOT freeze the pilot's gear-effect ids") and
 * `packages/rules/src/encounter/pilotGearVectorMove.test.ts` (the Phase 3.1 real-spawn
 * `enumerateActions`/fire-site proofs, including this exact item's mech-negative/pilot-
 * positive Boost pair) and `packages/rules/src/encounter/effects/
 * entryReachability.test.ts` ("pilot-gear carrier" describe block, which spawns a real
 * on-foot pilot with `pg_mobility_hardsuit` in `gear` via `spawnPilot` and asserts
 * `verifyEntryCarrier` returns `{ ok: true, kind: "pilot_gear" }`). This pack-level entry test
 * picks up exactly where that engine proof leaves off: given the field is real, prove the
 * CLAUSE fires correctly off it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import type { LoadedOverlay } from "@lancer-vtt/rules";
import { diceInputSource, resolveActionTakenTrigger, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "pg_mobility_hardsuit";

/**
 * An on-foot PILOT carrying the Mobility Hardsuit in `base.pilotGearEffectIds` —
 * `session-one-combat-readiness` Phase 3.1 (D2): the real post-move frozen field a real
 * `spawnPilot`'d (or Dismount/Eject-minted) pilot with this gear equipped carries. NO
 * `maxHeat`/`heat` — an on-foot pilot has no heat track (mirrors `spawnPilot`'s own frozen
 * shape, `packages/rules/src/encounter/spawn.ts`).
 */
function gearCarrier(id: string): Combatant {
  return {
    id,
    kind: "pilot",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 8,
      armor: 0,
      evasion: 10,
      edef: 10,
      speed: 4,
      size: 0.5,
      attackBonus: 2,
      weapons: [],
      pilotGearEffectIds: [ENTITY_ID],
    },
    current: { hp: 8 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("pg_mobility_hardsuit — Boost grants Flying via the pilot-gear effect-gather vector (LL0 DSL Primitives VI, P2)", () => {
  const entry = loadEntry(ENTITY_ID);
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: entry };

  test("the shipped entry schema-validates as the boost-gated Flying grant", () => {
    expect(entry).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "action",
          match: { family: "action", actionId: "boost" },
          requiresOptIn: true,
          name: "mobility_hardsuit_fly",
          optInDefault: false,
          effect: [{ op: "add_status", status: "Flying", until: { kind: "this_turn" }, target: "self" }],
        },
        { kind: "action", activation: "free", effect: [{ op: "add_status", status: "Flying", until: { kind: "this_turn" }, target: "self" }] },
      ],
    });
  });

  test("reachability convention: the fixture carries the gear in base.pilotGearEffectIds and verifyEntryCarrier ACCEPTS it as pilot_gear", () => {
    const state = arena(gearCarrier("A"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "pilot_gear" });
  });

  test("control: a wrong-gather-mechanism placement (in base.equippedSystems, the SYSTEM field) is REJECTED by verifyEntryCarrier for a pilot-gear id", () => {
    // NOTE: `verifyEntryCarrier` deliberately treats `pilotEffectIds`/`frameEffectIds`/
    // `pilotGearEffectIds` as ONE merged pool for a "pilot_gear"-kind entry (`carriesAsPilotEffect`,
    // `entryReachability.ts`) — they genuinely share the SAME real gather call site
    // (`combatantEffectIds` merges all three before `gatherPilotHandlers` reads them), so an id
    // in any of the three is NOT a false clear (unlike the system/weapon/tag "different gather
    // mechanism" hack ms_rapid_burst_jump_jet_system's own control tests). The genuine
    // wrong-mechanism hack for a pilot_gear id is placing it in `base.equippedSystems` instead —
    // a DIFFERENT gather path (`gatherSystemHandlers`) a pilot-gear-kind check never consults.
    const hacked: Combatant = {
      id: "A",
      kind: "pilot",
      name: "A",
      base: {
        allegiance: "pc", maxHp: 8, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, attackBonus: 2, weapons: [],
        equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: ENTITY_ID }],
      },
      current: { hp: 8 },
      statuses: [],
    };
    const state = arena(hacked);
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotGearEffectIds");
  });

  test("firing on_action_taken(\"boost\") for the gear carrier grants Flying for this turn", () => {
    const state = arena(gearCarrier("atk"));
    const r = resolveActionTakenTrigger({
      state,
      carrierId: "atk",
      actionId: "boost",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      choices: { "optIn:mobility_hardsuit_fly": "true" },
    });
    if (r === null) throw new Error("expected a fired resolution, got null");
    expect(r.steps).toEqual([{ op: "status_add", target: "atk", status: "Flying", expiry: { kind: "this_turn" }, appliedTurn: 0, source: "atk" }]);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["atk"]!.statuses).toEqual([{ name: "Flying", expiry: { kind: "this_turn" }, appliedTurn: 0, source: "atk" }]);
  });

  test("the gate DECLINES without a recorded opt-in — no Flying (D5 fail-closed)", () => {
    // Once every positive test above records an accepted opt-in answer, nothing else covers
    // the declined path — which is now the RAW default: this entry ships `optInDefault: false`
    // (applying the rider moves the carrier's own unit and carries a fall hazard). No `choices`
    // means the gate's fail-closed default declines the clause and nothing fires.
    const state = arena(gearCarrier("atk"));
    const r = resolveActionTakenTrigger({ state, carrierId: "atk", actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(r).toBeNull();
  });

  test("control: action_identity_predicate correctly gates OUT a DIFFERENT taken action (\"overcharge\") — no Flying granted", () => {
    // Accepted opt-in answer supplied so the ONLY surviving reason for `null` is the actionId
    // mismatch, not the (now separately-tested) opt-in gate.
    const state = arena(gearCarrier("atk"));
    const r = resolveActionTakenTrigger({
      state,
      carrierId: "atk",
      actionId: "overcharge",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      choices: { "optIn:mobility_hardsuit_fly": "true" },
    });
    expect(r).toBeNull();
  });

  test("control: without the gear in the overlay, firing on_action_taken(\"boost\") grants NOTHING (no phantom Flying)", () => {
    // Accepted opt-in answer supplied so the ONLY surviving reason for `null` is overlay
    // absence, not the (now separately-tested) opt-in gate.
    const state = arena(gearCarrier("atk"));
    const r = resolveActionTakenTrigger({
      state,
      carrierId: "atk",
      actionId: "boost",
      input: diceInputSource(scriptedDiceSource([])),
      overlay: SEED_OVERLAY,
      choices: { "optIn:mobility_hardsuit_fly": "true" },
    });
    expect(r).toBeNull();
  });
});
