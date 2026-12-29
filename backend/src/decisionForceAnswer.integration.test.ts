/**
 * **A resolution parked on a decider nobody is listening for can be recovered by the GM**
 * (`parked-prompt-no-decider`). The Brace prompt goes to the defender's socket and the GM's sockets
 * connected at raise time, and nowhere else. When the defender's client drops and the GM refreshes,
 * no live client holds the echoed intent, so nothing could ever re-submit it — the attack stayed
 * parked forever. `encounter_list_decisions` hands a (re)connected GM the outstanding prompts from
 * the server's own ledger, and `encounter_force_decision` answers one (decline by default) through
 * the ordinary answer path.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import { type PendingDecisionLedger } from "./pendingDecisionLedger";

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

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
const owned = (id: string, slot: string): Combatant => ({
  id, kind: "mech", name: id,
  base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
  current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
});

/**
 * alice attacks bob's mech (d20 15 hits, 4 damage) and the attack parks on bob's Brace prompt.
 * Then bob's client drops and the GM's page reloads: the only sockets that ever saw the prompt are
 * gone. Since `connection-grace` 2.4 the returned `gm` is re-offered the prompt on join (flagged
 * `reoffer`); the list and force-answer below stay the recovery for a client that cannot hold it
 * (the CLI ignores re-offers) or a decider who never comes back.
 */
function parkedBraceWithNoDecider() {
  const room = new EncounterRoom({ encounterId: "x", initial: emptyEncounter("x", "x"), dice: scriptedDiceSource([15, 4, 99, 99]), roleOf });
  const oldGm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
  room.join(oldGm, "gm");
  const aliceId = room.join(alice, "alice");
  const bobId = room.join(bob, "bob");
  for (const c of [owned("amech", "alice"), owned("bmech", "bob")]) {
    room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: "gm", combatant: c } });
  }
  room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: "gm", combatantId: "amech" } });
  room.handle(aliceId, {
    type: "encounter_intent",
    intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
  });
  // Positive witness the attack genuinely parked on bob's Brace before anyone left.
  expect(bob.last("encounter_prompt")!.prompt.promptId).toBe("brace:bmech");
  room.leave(bobId, bob);
  room.leave("gm", oldGm);
  const gm = new FakeSocket();
  room.join(gm, "gm");
  expect(gm.last("encounter_prompt")).toMatchObject({ reoffer: true, prompt: { promptId: "brace:bmech" } });
  const ledger = (room as unknown as { pendingDecisions: PendingDecisionLedger }).pendingDecisions;
  return { room, gm, alice, aliceId, ledger };
}

const hp = (room: EncounterRoom) => room.state.combatants["bmech"]!.current.hp;
const braced = (room: EncounterRoom) => room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced");

describe("parked-prompt-no-decider — GM lists and force-answers an outstanding decision", () => {
  test("a reconnected GM lists the parked Brace, echoed intent included", () => {
    const { room, gm } = parkedBraceWithNoDecider();
    room.handle("gm", { type: "encounter_list_decisions" });
    const list = gm.last("encounter_decisions");
    expect(list).toBeDefined();
    expect(list!.prompts.map((p) => p.promptId)).toEqual(["brace:bmech"]);
    expect(list!.prompts[0]!.who).toBe("bmech");
    expect(list!.prompts[0]!.intent).toMatchObject({ type: "request_attack", attacker: "amech" });
  });

  test("force-answer with no option declines: full damage lands, the ledger empties, and the GM can undo it", () => {
    const { room, gm, ledger } = parkedBraceWithNoDecider();
    expect(hp(room)).toBe(20);
    room.handle("gm", { type: "encounter_force_decision", promptId: "brace:bmech" });

    // Declined Brace: the full 4 lands, no Braced, the reaction is not spent.
    expect(hp(room)).toBe(16);
    expect(braced(room)).toBe(false);
    expect(gm.last("encounter_change")!.resolution!.promptIds).toEqual(["brace:bmech"]);
    expect(ledger.pendingCount).toBe(0);
    room.handle("gm", { type: "encounter_list_decisions" });
    expect(gm.last("encounter_decisions")!.prompts).toEqual([]);

    room.handle("gm", { type: "encounter_undo" });
    expect(hp(room)).toBe(20);
  });

  test("force-answer honours an explicit option the prompt lists", () => {
    const { room } = parkedBraceWithNoDecider();
    room.handle("gm", { type: "encounter_force_decision", promptId: "brace:bmech", optionId: "brace" });
    expect(hp(room)).toBe(18);
    expect(braced(room)).toBe(true);
  });

  test("refusals: a player may neither list nor force; unknown prompt and unknown option are rejected", () => {
    const { room, gm, alice, aliceId, ledger } = parkedBraceWithNoDecider();

    room.handle(aliceId, { type: "encounter_list_decisions" });
    expect(alice.last("encounter_decisions")).toBeUndefined();
    expect(alice.last("encounter_command_rejected")!.category).toBe("permission");

    room.handle(aliceId, { type: "encounter_force_decision", promptId: "brace:bmech" });
    expect(alice.last("encounter_command_rejected")!.category).toBe("permission");

    room.handle("gm", { type: "encounter_force_decision", promptId: "brace:nobody" });
    expect(gm.last("encounter_command_rejected")!.reason).toContain("no outstanding decision");

    room.handle("gm", { type: "encounter_force_decision", promptId: "brace:bmech", optionId: "explode" });
    expect(gm.last("encounter_command_rejected")!.reason).toContain(`has no option "explode"`);

    // Nothing applied, and the decision is still there to answer.
    expect(hp(room)).toBe(20);
    expect(ledger.pendingCount).toBe(1);
  });
});
