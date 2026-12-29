/**
 * **Core Power persists between encounters** (Core p.32; p.263: "able to use their CORE SYSTEM only
 * once between FULL REPAIRS"). A mech's core activation spends its 1 CP, which comes back only on a
 * Full Repair or as a GM boon.
 *
 * The Everest's Power Up used to freeze a plain `{grain:"scene", max:1}` cap off lancer-data's
 * `frequency: "1/scene"`, which the commit extractor never persists, so every redeploy got Power Up
 * back. Every frame's core activation now freezes a Limited pool `{max: 1, pool: CORE_POWER_POOL}`
 * (`CORE_POWER_LIMITED` in `packages/rules/src/encounter/spawn/effectFreeze.ts`, `decisions/0202`).
 *
 * Driven end to end off the real Everest (`loadCoreCompendium`) and the shipped Power Up entry, in a
 * real `EncounterRoom`: activate → commit extracts the spent CP → redeploy refuses Power Up → the
 * 2-Repair Limited replenish refuses to restore CP → Full Repair → redeploy accepts it.
 *
 * **Red witnesses (measured).** Freezing Core Power as a scene rate instead of a `limited` pool reddens the round
 * trip at the commit (`limitedSystemUsed` is `undefined`, so the next encounter gets Power Up back).
 * Letting `applySpendRepairs` count the `CORE_POWER_POOL` slot as a Limited charge reddens it at the
 * rest (`spend_repairs track:"limited"` is accepted).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyRoster, CORE_POWER_POOL, emptyEncounter, hasStatus, type Combatant, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { extractPrintedMechState, parseOverlayEntry, printedMechMaxes, scriptedDiceSource, SEED_OVERLAY, spawnMech, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

function loadShipped(slug: string): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay", `${slug}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")));
  if (!gated.success) throw new Error(`shipped sidecar entry ${slug} failed the schema gate: ${gated.error}`);
  return gated.data;
}

const GM = "gm";
const POWER_UP_ID = "everest_hyperspec_fuel_injector";
const compendium = loadCoreCompendium();
const overlay = { ...SEED_OVERLAY, [POWER_UP_ID]: loadShipped(POWER_UP_ID) };

function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Everest One", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: "actor-1",
  };
}

function spawnFrom(roster: RosterState): Combatant {
  const r = spawnMech({ combatantId: "m", pilotData: roster.pilots["p1"]!, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return r.value;
}

/** A room holding the spawned mech, on its turn, after one attempt at Power Up. */
function fightAndPowerUp(combatant: Combatant): { room: EncounterRoom; a: FakeSocket } {
  const room = new EncounterRoom({ encounterId: `enc-cp-${Math.random().toString(36).slice(2)}`, initial: emptyEncounter("enc-cp", "enc-cp"), dice: scriptedDiceSource([]), overlay });
  const a = new FakeSocket();
  const aid = room.join(a, GM);
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant } });
  room.handle(aid, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
  room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "m", action: POWER_UP_ID } });
  return { room, a };
}

const poweredUp = (room: EncounterRoom) => hasStatus(room.state.combatants["m"]!.statuses, "Power Up");

describe("Core Power persists until Full Repair (Everest Power Up, real chassis + shipped entry)", () => {
  test("the Everest's core activation freezes the Core Power cap", () => {
    const c = spawnFrom({ schemaVersion: 6, pilots: { p1: everestPilot() } });
    expect(c.base.affordances?.find((x) => x.key === POWER_UP_ID)?.limited).toEqual({ max: 1, pool: CORE_POWER_POOL });
  });

  test("activate → commit captures the spent CP → redeploy refuses Power Up → Limited replenish can't restore it → Full Repair does", () => {
    let roster: RosterState = { schemaVersion: 6, pilots: { p1: everestPilot() } };

    // Encounter 1: Power Up lands and spends the CP.
    const first = fightAndPowerUp(spawnFrom(roster));
    expect(poweredUp(first.room)).toBe(true);
    const fought = first.room.state.combatants["m"]!;
    expect(fought.current.affordanceState?.[CORE_POWER_POOL]?.uses).toBe(1);

    // Commit captures the spent CP.
    const outcome = extractPrintedMechState({ combatant: fought, roster, compendium });
    expect(outcome.committed).toBe(true);
    if (!outcome.committed) return;
    expect(outcome.limitedSystemUsed).toEqual({ [CORE_POWER_POOL]: 1 });
    roster = unwrap(applyRoster(roster, { type: "apply_printed_mech_state", actorId: GM, pilotId: "p1", mechId: "m1", limitedSystemUsed: outcome.limitedSystemUsed })).state;

    // Encounter 2, no Full Repair: Power Up is refused.
    const second = fightAndPowerUp(spawnFrom(roster));
    expect(poweredUp(second.room)).toBe(false);
    expect(second.a.last("encounter_command_rejected")?.reason).toContain("no Core Power left");

    // The 2-Repair Limited replenish restores Limited weapons and systems, not CP.
    const maxes = printedMechMaxes({ pilot: roster.pilots["p1"]!, mechId: "m1", compendium });
    if (!maxes) throw new Error("no maxes for m1");
    const rest = applyRoster(roster, { type: "spend_repairs", actorId: GM, pilotId: "p1", mechId: "m1", track: "limited", ...maxes });
    expect(rest.ok).toBe(false);

    // Full Repair restores it.
    roster = unwrap(applyRoster(roster, { type: "full_repair", actorId: GM, pilotId: "p1", mechId: "m1" })).state;
    const third = fightAndPowerUp(spawnFrom(roster));
    expect(poweredUp(third.room)).toBe(true);
  });
});
