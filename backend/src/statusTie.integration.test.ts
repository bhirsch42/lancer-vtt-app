/**
 * `ll1-readiness` 3.7 through the real room: a status tied to another (`{ kind: "while_status" }`,
 * Markerlit to the Lock On) ends when the GM clears that status with a plain `remove_status`.
 * The room must route `remove_status` through the referee, where `observeTrackChanges`' status-tie
 * sweep runs; a plain apply would leave the mark behind (the browser flow `markerlight-tech` caught
 * exactly that).
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

const marked: Combatant = {
  id: "tgt",
  kind: "mech",
  name: "Target",
  base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc" },
  current: { hp: 10, heat: 0 },
  statuses: [
    { name: "Lock On", expiry: { kind: "until_removed" } },
    { name: "Markerlit", expiry: { kind: "while_status", status: "Lock On" }, source: "atk" },
    { name: "Impaired", expiry: { kind: "until_removed" } },
  ],
  pos: { grid: "square", x: 0, y: 0 },
};

function room() {
  const r = new EncounterRoom({ encounterId: "tie", initial: emptyEncounter("tie", "tie"), dice: scriptedDiceSource([]), overlay: SEED_OVERLAY });
  const gm = new FakeSocket();
  const id = r.join(gm, "gm");
  r.handle(id, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: id, combatant: marked } });
  return { r, id };
}
const names = (r: EncounterRoom) => r.state.combatants.tgt!.statuses.map((s) => s.name);

describe("a GM's remove_status ends what was tied to it", () => {
  test("removing the Lock On removes the Markerlit tied to it, and nothing else", () => {
    const { r, id } = room();
    r.handle(id, { type: "encounter_command", seq: 2, command: { type: "remove_status", actorId: id, combatantId: "tgt", status: "Lock On" } });
    expect(names(r)).toEqual(["Impaired"]);
  });

  test("control: removing an untied status leaves the tie alone", () => {
    const { r, id } = room();
    r.handle(id, { type: "encounter_command", seq: 2, command: { type: "remove_status", actorId: id, combatantId: "tgt", status: "Impaired" } });
    expect(names(r)).toEqual(["Lock On", "Markerlit"]);
  });
});
