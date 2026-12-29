/**
 * **Roll it, at the room** (`chained-resolution-sequence` 3.1-3.2, `decisions/0210` items 3-5). A
 * held roll is released by the GM or by the controller of the unit making it; the room checks who
 * sent the release and re-broadcasts it to every socket. "Hold next" is the GM's alone. Neither is
 * a command: nothing in encounter state changes, and nothing reaches the log.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, squareCell, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  of<T extends EncounterServerMessage["type"]>(type: T) {
    return this.received.filter((m) => m.type === type) as Extract<EncounterServerMessage, { type: T }>[];
  }
}

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

/** The Elite Cataphract, controlled by kit (as on game night). */
function cataphract(): Combatant {
  return {
    id: "boss-prince",
    kind: "npc",
    name: "Elite Cataphract",
    controllerSlotId: "kit",
    base: { allegiance: "npc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 10, edef: 8, speed: 8, size: 1, attackBonus: 0, maxStructure: 2, maxStress: 2 },
    current: { hp: 1, heat: 0, structure: 2, stress: 2 },
    statuses: [],
    pos: squareCell(1, 1),
  };
}

function table() {
  const room = new EncounterRoom({ encounterId: "lz", initial: emptyEncounter("lz", "lz", "2d-square"), roleOf, dice: scriptedDiceSource([]) });
  const gm = new FakeSocket();
  const kit = new FakeSocket();
  const brin = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const kitId = room.join(kit, "kit");
  const brinId = room.join(brin, "brin");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: cataphract() } });
  return { room, gm, kit, brin, gmId, kitId, brinId };
}

const KEY = "res-1#hold#2";

describe("Roll it: the room releases a held roll for the GM or the rolling unit's controller", () => {
  test("kit controls the Cataphract making the check: his release reaches every socket, stamped with his slot", () => {
    const { room, gm, kit, brin, kitId } = table();
    const logBefore = room.retainedLog().length;
    room.handle(kitId, { type: "encounter_sequence_release", key: KEY, roller: "boss-prince" });
    for (const socket of [gm, kit, brin]) expect(socket.of("encounter_sequence_release_event")).toEqual([{ type: "encounter_sequence_release_event", key: KEY, by: "kit" }]);
    expect(room.retainedLog().length).toBe(logBefore);
  });

  test("the GM may release any hold", () => {
    const { gm, brin, room, gmId } = table();
    room.handle(gmId, { type: "encounter_sequence_release", key: KEY, roller: "boss-prince" });
    expect(brin.of("encounter_sequence_release_event")).toHaveLength(1);
    expect(gm.of("encounter_sequence_release_event")[0]?.by).toBe("gm");
  });

  test("brin controls nothing in the roll: his release is dropped and nobody's board moves", () => {
    const { gm, kit, brin, room, brinId } = table();
    room.handle(brinId, { type: "encounter_sequence_release", key: KEY, roller: "boss-prince" });
    for (const socket of [gm, kit, brin]) expect(socket.of("encounter_sequence_release_event")).toEqual([]);
  });

});

/** A gunner and a target for a resolution to broadcast, the gunner activated. */
function shootingTable() {
  const room = new EncounterRoom({ encounterId: "lz", initial: emptyEncounter("lz", "lz", "2d-square"), roleOf, dice: scriptedDiceSource([15, 3, 15, 3, 15, 3]) });
  const gm = new FakeSocket();
  const kit = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const kitId = room.join(kit, "kit");
  const unit = (id: string, x: number): Combatant => ({
    id,
    // The mark is an NPC, so the shot offers no Brace and resolves at once.
    kind: id === "gunner" ? "mech" : "npc",
    name: id,
    base: {
      allegiance: id === "gunner" ? "pc" : "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [{ id: "mw_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(x, 0),
  });
  for (const c of [unit("gunner", 0), unit("mark", 3)]) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "gunner" } });
  // The GM's damage: a resolution the room broadcasts with a rider, as often as the test needs.
  const fire = () => room.handle(gmId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "mark", amount: 1, damageType: "kinetic" } });
  const lastHolds = () => kit.of("encounter_change").filter((m) => m.resolution !== undefined).at(-1)?.resolution?.holds;
  return { room, gm, kit, gmId, kitId, fire, lastHolds };
}

describe("the room keeps the holds, so every board cuts the same ones (`chained-resolution-sequence` 4.4)", () => {
  test("auto-hold is on by default and stamped on every resolution; the GM turns it off for the encounter, a player cannot", () => {
    const { room, gmId, kitId, fire, lastHolds } = shootingTable();
    fire();
    expect(lastHolds()).toEqual({ checks: true, start: false });
    room.handle(kitId, { type: "encounter_sequence_auto_hold", on: false });
    fire();
    expect(lastHolds()).toEqual({ checks: true, start: false });
    room.handle(gmId, { type: "encounter_sequence_auto_hold", on: false });
    fire();
    expect(lastHolds()).toBeUndefined();
  });

  test("\"hold next\" is the GM's alone; the next resolution carries it and the room disarms", () => {
    const { room, kit, gmId, kitId, fire, lastHolds } = shootingTable();
    room.handle(kitId, { type: "encounter_sequence_hold_next", armed: true });
    expect(kit.of("encounter_sequence_state").at(-1)?.holdNext).toBe(false);
    room.handle(gmId, { type: "encounter_sequence_hold_next", armed: true });
    expect(kit.of("encounter_sequence_state").at(-1)).toEqual({ type: "encounter_sequence_state", autoHold: true, holdNext: true, gmOnBoard: true });
    fire();
    expect(lastHolds()).toEqual({ checks: true, start: true });
    expect(kit.of("encounter_sequence_state").at(-1)?.holdNext).toBe(false);
    fire();
    expect(lastHolds()).toEqual({ checks: true, start: false });
  });

  test("a late joiner reads the armed hold and the auto-hold on joining", () => {
    const { room, gmId } = shootingTable();
    room.handle(gmId, { type: "encounter_sequence_auto_hold", on: false });
    room.handle(gmId, { type: "encounter_sequence_hold_next", armed: true });
    const late = new FakeSocket();
    room.join(late, "brin");
    expect(late.of("encounter_sequence_state")).toEqual([{ type: "encounter_sequence_state", autoHold: false, holdNext: true, gmOnBoard: true }]);
  });

  test("with no GM on the board every board learns it, and learns when a GM is back", () => {
    const { room, kit, gmId } = shootingTable();
    room.leave(gmId);
    expect(kit.of("encounter_sequence_state").at(-1)?.gmOnBoard).toBe(false);
    room.join(new FakeSocket(), "gm");
    expect(kit.of("encounter_sequence_state").at(-1)?.gmOnBoard).toBe(true);
  });
});
