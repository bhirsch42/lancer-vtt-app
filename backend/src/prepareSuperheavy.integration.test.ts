/**
 * `rv2-prepare-superheavy`: Prepare must refuse a readied Skirmish whose weapon is Superheavy.
 * Core p.70: "SUPERHEAVY weapons are too cumbersome to use in a SKIRMISH, and can only be fired as
 * part of a BARRAGE". The release path's `skirmish` request_attack already refuses one
 * (`checkSuperheavySkirmish`), so a prepare gate that accepted it spent the Quick action on a hold
 * that could never fire. Proven through the real room, like `selectWeaponUnmatchedId`.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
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

function cannon(mount: string): WeaponProfile {
  return {
    id: "w_big_cannon",
    instanceId: "0:0",
    name: "Big Cannon",
    mount,
    damage: { count: 3, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "range", val: 10 }],
  };
}

function unit(args: { id: string; x: number; allegiance: "pc" | "npc"; weapons?: WeaponProfile[] }): Combatant {
  const { id, x, allegiance, weapons = [] } = args;
  return {
    id,
    kind: "mech",
    name: id,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, sensors: 10, allegiance, weapons },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function prepareSkirmish(mount: string) {
  const room = new EncounterRoom({ encounterId: "enc-shv", initial: emptyEncounter("enc-shv", "enc-shv", "2d-square"), dice: scriptedDiceSource([]) });
  const gm = new FakeSocket();
  const gmid = room.join(gm, "gm");
  for (const c of [unit({ id: "atk", x: 0, allegiance: "pc", weapons: [cannon(mount)] }), unit({ id: "def", x: 3, allegiance: "npc" })]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
  }
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
  const held = { readiedActionId: "skirmish", weapon: "0:0", triggerText: "when def moves, shoot it" };
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: gmid, combatantId: "atk", held } });
  return { room, gm, held };
}

describe("prepare refuses a readied Skirmish with a Superheavy weapon", () => {
  test("a Superheavy weapon is rejected at prepare, citing Barrage; no hold is stored", () => {
    const { room, gm } = prepareSkirmish("Superheavy");
    const reason = gm.last("encounter_command_rejected")?.reason;
    expect(reason).toContain("prepare:");
    expect(reason).toContain("Barrage");
    expect(room.state.activation.heldActions["atk"]).toBeUndefined();
  });

  test("control: a Heavy weapon still prepares", () => {
    const { room, gm, held } = prepareSkirmish("Heavy");
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.activation.heldActions["atk"]).toEqual(held);
  });
});
