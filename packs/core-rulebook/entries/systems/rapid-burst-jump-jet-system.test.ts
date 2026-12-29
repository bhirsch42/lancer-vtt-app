/**
 * Entry test — `ms_rapid_burst_jump_jet_system`: "You can fly when you Boost; however, you must end
 * the movement on the ground or another solid surface, or else immediately begin falling."
 *
 * The clause rides the action-observation seam (`decisions/0087`): `on_action_taken` fires from
 * `EncounterRoom.fireActionTaken` after the Boost command commits. `packs/core-rulebook` has no
 * `backend` dependency, so this test drives `resolveActionTakenTrigger` directly (the pure function
 * the room calls). The room-level wiring proof lives in `backend/src/actionTakenTrigger.test.ts`.
 *
 * **Reachability** (`decisions/0083`): the fixture carries the entry in `base.equippedSystems`,
 * verified by `verifyEntryCarrier`, with a control proving a `pilotEffectIds` injection is
 * rejected.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import type { LoadedOverlay } from "@lancer-vtt/rules";
import { diceInputSource, isResolutionBroadcastRider, refereeCommand, refereeMove, resolveActionTakenTrigger, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_rapid_burst_jump_jet_system";
const SYSTEM_NAME = "Rapid Burst Jump Jet System";

function systemCarrier(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: [],
      equippedSystems: [{ id: ENTITY_ID, instanceId: "system:0", name: SYSTEM_NAME }],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A hostile NPC standing in the way: a ground mover can't pass through its space, a flier can. */
function blocker(id: string, pos: Cell): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    pos,
    base: { allegiance: "npc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 20 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("ms_rapid_burst_jump_jet_system — Boost grants Flying via on_action_taken", () => {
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
          name: "rapid_burst_jump_jet_fly",
          optInDefault: false,
          effect: [
            { op: "add_status", status: "Flying", until: { kind: "movement" }, target: "self" },
          ],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier ACCEPTS it", () => {
    const state = arena(systemCarrier("A"));
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "system" });
  });

  test("control: the pilotEffectIds-hack shape is REJECTED by verifyEntryCarrier — never the fixture for a system carrier", () => {
    const hacked: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], pilotEffectIds: [ENTITY_ID] },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const state = arena(hacked);
    const verdict = verifyEntryCarrier({ state, combatantId: "A", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("firing on_action_taken(\"boost\") for the system carrier grants Flying for one movement", () => {
    const state = arena(systemCarrier("atk"));
    const r = resolveActionTakenTrigger({
      state,
      carrierId: "atk",
      actionId: "boost",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      choices: { "optIn:rapid_burst_jump_jet_fly": "true" },
    });
    if (r === null) throw new Error("expected a fired resolution, got null");
    expect(r.steps).toEqual([{ op: "status_add", target: "atk", status: "Flying", expiry: { kind: "movement" }, source: "atk" }]);
    expect(r.warnings).toEqual([]);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["atk"]!.statuses).toEqual([{ name: "Flying", expiry: { kind: "movement" }, source: "atk" }]);
  });

  test("the gate DECLINES without a recorded opt-in — no Flying (D5 fail-closed)", () => {
    // Once every positive test above records an accepted opt-in answer, nothing else covers
    // the declined path — which is now the RAW default: this entry ships `optInDefault: false`
    // (applying the rider moves the carrier's own unit and carries a fall hazard). No `choices`
    // means the gate's fail-closed default declines the clause and nothing fires.
    const state = arena(systemCarrier("atk"));
    const r = resolveActionTakenTrigger({ state, carrierId: "atk", actionId: "boost", input: diceInputSource(scriptedDiceSource([])), overlay });
    expect(r).toBeNull();
  });

  test("control: action_identity_predicate correctly gates OUT a DIFFERENT taken action (\"overcharge\") — no Flying granted", () => {
    // Accepted opt-in answer supplied so the ONLY surviving reason for `null` is the actionId
    // mismatch, not the (now separately-tested) opt-in gate.
    const state = arena(systemCarrier("atk"));
    const r = resolveActionTakenTrigger({
      state,
      carrierId: "atk",
      actionId: "overcharge",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      choices: { "optIn:rapid_burst_jump_jet_fly": "true" },
    });
    expect(r).toBeNull();
  });

  test("control: without the system in the overlay, firing on_action_taken(\"boost\") grants NOTHING (no phantom Flying)", () => {
    // Accepted opt-in answer supplied so the ONLY surviving reason for `null` is overlay
    // absence, not the (now separately-tested) opt-in gate.
    const state = arena(systemCarrier("atk"));
    const r = resolveActionTakenTrigger({
      state,
      carrierId: "atk",
      actionId: "boost",
      input: diceInputSource(scriptedDiceSource([])),
      overlay: SEED_OVERLAY,
      choices: { "optIn:rapid_burst_jump_jet_fly": "true" },
    });
    expect(r).toBeNull();
  });

  const OPT_IN = { "optIn:rapid_burst_jump_jet_fly": "true" };
  const cell = (x: number, y: number) => squareCell(x, y);
  const row = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => cell(from + i, 0));
  const moveCtx = { actorId: "gm", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] };

  /** The carrier at (0,0) on its own turn, with hostiles at (1,0) and (3,0) in its row. */
  function onTurn(): EncounterState {
    const carrier = { ...systemCarrier("atk"), pos: cell(0, 0) };
    return unwrap(applyEncounter(arena(carrier, blocker("n1", cell(1, 0)), blocker("n2", cell(3, 0))), { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  }

  const flying = (s: EncounterState) => s.combatants["atk"]!.statuses.some((x) => x.name === "Flying");

  /** Each applied command's type, with the Flying status steps an `apply_resolved` carries. */
  function flightTimeline(entries: readonly { command: EncounterCommand }[]): string[] {
    return entries.flatMap(({ command: c }) => {
      if (c.type !== "apply_resolved") return [c.type];
      const flight = c.steps.filter((x) => (x.op === "status_add" || x.op === "status_remove") && x.status === "Flying").map((x) => `${x.op} Flying`);
      return flight.length > 0 ? flight : [];
    });
  }

  test("RAW p.121: a Boost folded into a drag flies that drag, and Flying comes off when it ends", () => {
    const plan = refereeMove(onTurn(), { type: "request_move", combatantId: "atk", to: cell(0, 6), choices: OPT_IN }, moveCtx);
    expect(plan.rejection).toBeUndefined();
    expect(flightTimeline(plan.entries)).toEqual(["boost", "status_add Flying", "move_token", "status_remove Flying"]);
    expect(plan.finalState.combatants["atk"]!.pos).toEqual(cell(0, 6));
    expect(flying(plan.finalState)).toBe(false);
  });

  test("a Boost pressed first flies the next drag only; a second drag that turn is on the ground", () => {
    const boosted = refereeCommand(onTurn(), { type: "boost", actorId: "gm", combatantId: "atk", choices: OPT_IN }, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    expect(boosted.rejection).toBeUndefined();
    expect(flying(boosted.finalState)).toBe(true);
    const first = refereeMove(boosted.finalState, { type: "request_move", combatantId: "atk", to: cell(2, 0), path: row(0, 2) }, moveCtx);
    expect(first.rejection).toBeUndefined();
    expect(flying(first.finalState)).toBe(false);
    const second = refereeMove(first.finalState, { type: "request_move", combatantId: "atk", to: cell(4, 0), path: row(2, 4) }, moveCtx);
    expect(second.rejection).toBeDefined();
    expect(second.finalState.combatants["atk"]!.pos).toEqual(cell(2, 0));
  });

  test("the Boost's own result carries no GM warning", () => {
    const plan = refereeCommand(onTurn(), { type: "boost", actorId: "gm", combatantId: "atk", choices: OPT_IN }, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    expect(flying(plan.finalState)).toBe(true);
    const warnings = plan.entries.map((e) => e.broadcastRider).filter(isResolutionBroadcastRider).flatMap((r) => r.resolution.warnings);
    expect(warnings).toEqual([]);
  });

  test("paired: a Boost without the opt-in fires nothing", () => {
    const plan = refereeCommand(onTurn(), { type: "boost", actorId: "gm", combatantId: "atk" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    expect(flying(plan.finalState)).toBe(false);
    expect(plan.entries.map((e) => e.broadcastRider).filter(isResolutionBroadcastRider)).toEqual([]);
  });
});
