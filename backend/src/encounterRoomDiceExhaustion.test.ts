/**
 * An under-scripted `LVTT_DICE` stream (`index.ts`'s `makeDiceFactory` hands every room one shared
 * `scriptedDiceSource`) runs dry mid-resolution. Before `dice-exhaustion-surfaced` the throw escaped
 * `EncounterRoom.handle`, the websocket layer logged it, and the sender heard nothing: the CLI settled
 * on its ping barrier and printed `NO RESOLUTION (resolved to no steps)`, which reads like a gameplay
 * gate (action spent, recharge) rather than a fixture that scripted too few dice.
 *
 * The room now catches the exhaustion at its resolve site and relays it as a named
 * `encounter_command_rejected`, so the CLI prints the real cause.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode(data) as EncounterServerMessage);
  }
}

function mech(id: string, name: string): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 15, heat: 0 },
    statuses: [],
  };
}

describe("EncounterRoom — an exhausted scripted dice stream", () => {
  test("is relayed to the sender as a named rejection, not a silent no-op", () => {
    // One die scripted: the d20 lands (15 vs Evasion 8, a hit) and the damage roll finds the stream dry.
    const room = new EncounterRoom({ encounterId: "enc-dry", initial: emptyEncounter("enc-dry", "enc-dry"), dice: scriptedDiceSource([15]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [mech("atk", "Attacker"), mech("def", "Defender")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    const rejections = a.received.filter((m) => m.type === "encounter_command_rejected");
    expect(rejections).toHaveLength(1);
    const rej = rejections[0]!;
    if (rej.type !== "encounter_command_rejected") throw new Error("unreachable");
    expect(rej.category).toBe("unresolvable");
    expect(rej.reason).toContain("scripted dice ran out");
    expect(rej.reason).toContain("exhausted after 1 draw(s)");
    // Nothing applied.
    expect(room.state.combatants["def"]!.current.hp).toBe(15);
  });
});
