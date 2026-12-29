/**
 * A GM-applied status whose RAW duration is fixed expires on that duration, through the real
 * `EncounterRoom.handle`. Game night 2026-09-23: the GM applied Braced to Little Red Bus by hand
 * after resolving the Goliath's attack, and it was still on the mech a round later, because a
 * manual `apply_status` with no `expiry` defaulted to `until_removed`.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

function mech(id: string, allegiance: "pc" | "npc"): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: null,
  };
}

function table() {
  const room = new EncounterRoom({ encounterId: `gm-status-expiry-${Math.random()}`, initial: emptyEncounter("enc", "enc"), roleOf: (s) => (s === "gm" ? "gm" : "player") });
  const gm = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const cmd = (command: Record<string, unknown>) => room.handle(gmid, { type: "encounter_command", seq: 1, command: { actorId: gmid, ...command } as never });
  cmd({ type: "add_combatant", combatant: mech("lrb", "pc") });
  cmd({ type: "add_combatant", combatant: mech("goliath", "npc") });
  const statusOf = (id: string, name: string) => room.state.combatants[id]!.statuses.find((s) => s.name === name);
  const rejected = () => gm.received.filter((m) => m.type === "encounter_command_rejected");
  return { room, cmd, statusOf, rejected };
}

describe("GM-applied statuses take their RAW duration when the GM names none", () => {
  test("Braced applied on the Goliath's turn is gone at the end of the bracer's next turn", () => {
    const t = table();
    t.cmd({ type: "activate_unit", combatantId: "lrb" });
    t.cmd({ type: "end_turn", combatantId: "lrb" });
    t.cmd({ type: "activate_unit", combatantId: "goliath" });
    t.cmd({ type: "apply_status", combatantId: "lrb", status: "Braced" });
    expect(t.statusOf("lrb", "Braced")?.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    t.cmd({ type: "end_turn", combatantId: "goliath" });

    t.cmd({ type: "end_round" });
    t.cmd({ type: "activate_unit", combatantId: "lrb" });
    expect(t.statusOf("lrb", "Braced")).toBeDefined();
    t.cmd({ type: "end_turn", combatantId: "lrb" });
    expect(t.statusOf("lrb", "Braced")).toBeUndefined();
    expect(t.rejected()).toEqual([]);
  });

  test("Braced applied during the bracer's own turn survives that turn and ends with its next one", () => {
    const t = table();
    t.cmd({ type: "activate_unit", combatantId: "lrb" });
    t.cmd({ type: "apply_status", combatantId: "lrb", status: "Braced" });
    t.cmd({ type: "end_turn", combatantId: "lrb" });
    expect(t.statusOf("lrb", "Braced")).toBeDefined();

    t.cmd({ type: "activate_unit", combatantId: "goliath" });
    t.cmd({ type: "end_turn", combatantId: "goliath" });
    t.cmd({ type: "end_round" });
    t.cmd({ type: "activate_unit", combatantId: "lrb" });
    t.cmd({ type: "end_turn", combatantId: "lrb" });
    expect(t.statusOf("lrb", "Braced")).toBeUndefined();
    expect(t.rejected()).toEqual([]);
  });

  test("Power Up lasts the scene; a status with no fixed RAW duration stays until removed; an explicit expiry wins", () => {
    const t = table();
    t.cmd({ type: "apply_status", combatantId: "lrb", status: "Power Up" });
    t.cmd({ type: "apply_status", combatantId: "lrb", status: "Impaired" });
    t.cmd({ type: "apply_status", combatantId: "goliath", status: "Braced", expiry: { kind: "until_removed" } });
    expect(t.statusOf("lrb", "Power Up")?.expiry).toEqual({ kind: "scene" });
    expect(t.statusOf("lrb", "Impaired")?.expiry).toEqual({ kind: "until_removed" });
    expect(t.statusOf("goliath", "Braced")?.expiry).toEqual({ kind: "until_removed" });
  });

  test("undo and redo of a defaulted Braced round-trip the same instance", () => {
    const t = table();
    t.cmd({ type: "activate_unit", combatantId: "lrb" });
    t.cmd({ type: "apply_status", combatantId: "lrb", status: "Braced" });
    const applied = t.statusOf("lrb", "Braced");
    t.room.handle("gm", { type: "encounter_undo" });
    expect(t.statusOf("lrb", "Braced")).toBeUndefined();
    t.room.handle("gm", { type: "encounter_redo" });
    expect(t.statusOf("lrb", "Braced")).toEqual(applied);
  });
});
