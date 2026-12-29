/**
 * The COMMS undo line (`comms-undo-entry`): an encounter undo/redo posts a durable
 * `"X undid <action>"` feed line through the bridge, naming the resolution cards the walked undo
 * unit bridged so the client can strike them — proven through the real room, because the card ↔
 * undo-unit pairing only exists across its walk → `pushInverse` → undo/redo sequencing.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type EncounterFeedBridge, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

type Bridged = { resolutionIds: string[]; undo: Array<Parameters<NonNullable<EncounterFeedBridge["undo"]>>[0]> };

function recordingFeed(b: Bridged): EncounterFeedBridge {
  return {
    resolution: (r) => b.resolutionIds.push(r.resolutionId),
    command: () => {},
    decision: () => {},
    decisionResolved: () => {},
    decisionOutcome: () => {},
    undo: (u) => b.undo.push(u),
  };
}

const RIFLE: WeaponProfile = {
  id: "w1",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }],
};

function unit(id: string, x: number, weapons?: WeaponProfile[]): Combatant {
  const allegiance = weapons === undefined ? "npc" : "pc";
  return {
    id,
    kind: allegiance === "pc" ? "mech" : "npc",
    name: id === "atk" ? "Carapace" : "Drone",
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance, weapons: weapons ?? [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function setup() {
  const bridged: Bridged = { resolutionIds: [], undo: [] };
  const room = new EncounterRoom({
    encounterId: "enc-undo-feed",
    initial: emptyEncounter("enc-undo-feed", "enc-undo-feed", "2d-square"),
    dice: scriptedDiceSource([15, 4]),
    feed: recordingFeed(bridged),
  });
  const aid = room.join(new FakeSocket(), "a");
  for (const c of [unit("atk", 0, [RIFLE]), unit("d1", 3)]) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
  return { room, aid, bridged };
}

describe("COMMS undo line (comms-undo-entry)", () => {
  test("undoing an attack names its card; redo and a second undo keep naming the same card", () => {
    const { room, aid, bridged } = setup();
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", weapon: "w1", target: { kind: "unit", id: "d1" }, accuracy: 0 } });
    expect(bridged.resolutionIds).toHaveLength(1);
    const card = bridged.resolutionIds[0]!;
    expect(room.state.combatants["d1"]!.current.hp).toBe(16);

    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["d1"]!.current.hp).toBe(20);
    room.handle(aid, { type: "encounter_redo" });
    room.handle(aid, { type: "encounter_undo" });

    expect(bridged.undo).toEqual([
      { actorId: aid, direction: "undo", label: "Carapace's Rifle", resolutionIds: [card] },
      { actorId: aid, direction: "redo", label: "Carapace's Rifle", resolutionIds: [card] },
      { actorId: aid, direction: "undo", label: "Carapace's Rifle", resolutionIds: [card] },
    ]);
  });

  test("undoing a manual edit names the edit and strikes no card", () => {
    const { room, aid, bridged } = setup();
    room.handle(aid, { type: "encounter_command", seq: 2, command: { type: "set_hp", actorId: aid, combatantId: "d1", hp: 5 } });
    room.handle(aid, { type: "encounter_undo" });
    expect(bridged.undo).toEqual([{ actorId: aid, direction: "undo", label: "Set HP — Drone → 5", resolutionIds: [] }]);
  });

  test("an undo touching a concealed combatant posts nothing (the onApplied fog rule)", () => {
    const { room, aid, bridged } = setup();
    room.handle(aid, { type: "encounter_command", seq: 2, command: { type: "set_concealed", actorId: aid, combatantId: "d1", concealed: true } });
    room.handle(aid, { type: "encounter_command", seq: 3, command: { type: "set_hp", actorId: aid, combatantId: "d1", hp: 5 } });
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["d1"]!.current.hp).toBe(20);
    expect(bridged.undo).toEqual([]);
  });

  test("an undo with nothing to undo posts nothing", () => {
    const bridged: Bridged = { resolutionIds: [], undo: [] };
    const room = new EncounterRoom({ encounterId: "e", initial: emptyEncounter("e", "e", "2d-square"), feed: recordingFeed(bridged) });
    const aid = room.join(new FakeSocket(), "a");
    room.handle(aid, { type: "encounter_undo" });
    expect(bridged.undo).toEqual([]);
  });
});
