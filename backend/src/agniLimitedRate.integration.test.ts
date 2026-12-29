/**
 * **AGNI-Class NHP keeps its Limited charge beside its 1/scene** (`decisions/0202`). `ms_agni_class_nhp`
 * is `tg_limited 1` and its AGNI Protocol is `frequency: "1/scene"`. When a record held one cap the
 * frequency won, the Limited marker was dropped, and the commit extractor never persisted the spent
 * charge, so AGNI came back free every encounter instead of on a Full Repair.
 *
 * Driven off the real compendium in a real `EncounterRoom`: activate → the pool slot holds the spend
 * → commit extracts it into `limitedSystemUsed`. The overlay entry is test-local and inert: the gates
 * and the spend fold sit around `resolveActivate`, not the heat vent.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { emptyEncounter, findAffordance, type Combatant, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { extractPrintedMechState, loadOverlay, scriptedDiceSource, SEED_OVERLAY, spawnMech } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  rejections() {
    return this.received.filter((m) => m.type === "encounter_command_rejected");
  }
}

const GM = "gm";
const AGNI = "ms_agni_class_nhp";
const AGNI_PROTOCOL = `${AGNI}:0`;
const compendium = loadCoreCompendium();
const overlay = { ...SEED_OVERLAY, ...loadOverlay([{ id: AGNI, effects: [{ kind: "action", activation: "protocol", effect: [] }] }]) };

function agniPilot(): PilotData {
  return {
    id: "p1",
    callsign: "EMBER",
    name: "Test Pilot",
    level: 0,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Genghis", frameId: "mf_genghis", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [AGNI] }] }],
    owner: "actor-1",
  };
}

const roster = (): RosterState => ({ schemaVersion: 6, pilots: { p1: agniPilot() } });

function spawn(): Combatant {
  const r = spawnMech({ combatantId: "m", pilotData: agniPilot(), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return r.value;
}

describe("AGNI-Class NHP: a 1/scene rate and a Limited 1 pool on one record", () => {
  test("the freeze stamps both facts", () => {
    const agni = findAffordance(spawn().base.affordances, AGNI_PROTOCOL);
    expect(agni?.cap).toEqual({ grain: "scene", max: 1 });
    expect(agni?.limited).toEqual({ max: 1, pool: AGNI });
  });

  test("activating AGNI spends the pool, and the commit persists the spent charge in limitedSystemUsed", () => {
    const room = new EncounterRoom({ encounterId: "agni", initial: emptyEncounter("agni", "agni"), dice: scriptedDiceSource([]), overlay });
    const gm = new FakeSocket();
    const gmId = room.join(gm, GM);
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: spawn() } });
    room.handle(gmId, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: gmId, combatantId: "m" } });
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "m", action: AGNI_PROTOCOL } });
    expect(gm.rejections()).toEqual([]);

    const fought = room.state.combatants["m"]!;
    expect(fought.current.affordanceState?.[AGNI]?.uses).toBe(1);
    const outcome = extractPrintedMechState({ combatant: fought, roster: roster(), compendium });
    expect(outcome.committed).toBe(true);
    if (!outcome.committed) return;
    expect(outcome.limitedSystemUsed).toEqual({ [AGNI]: 1 });
  });
});
