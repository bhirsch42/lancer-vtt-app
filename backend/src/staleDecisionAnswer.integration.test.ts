/**
 * **The stuck Brace card** (`stuck-brace`, the developer's 2026-09-28 play session). The GM
 * spam-clicked a Skirmish at a PC ally: the first click hit and parked on the ally's Brace, the
 * second click re-resolved the same attack from scratch with fresh dice, missed, and committed the
 * Skirmish. The parked Brace could then never be answered — its re-submit hit "already used this
 * action this turn" — yet nothing tore it down, and the rejection went to the attacker's player
 * rather than the GM who clicked. The COMMS card stayed up with buttons that did nothing.
 *
 * Two guards, one describe each:
 *  - a repeat of an attack that is already parked on a decision re-offers that decision instead of
 *    rolling the attack again;
 *  - an answer to a decision whose resolution can no longer go through withdraws the decision
 *    everywhere (card, prompt window, ledger) and tells the answerer why.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import { type EncounterFeedBridge } from "./encounterRoomSeams";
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
  all<T extends EncounterServerMessage["type"]>(type: T) {
    return this.received.filter((m) => m.type === type) as Extract<EncounterServerMessage, { type: T }>[];
  }
}

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
const owned = (id: string, slot: string): Combatant => ({
  id, kind: "mech", name: id,
  base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
  current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
});

/** GM + the attacker's player (cass) + the defender's player (cade, unless `defenderSlot` says otherwise); cass's mech is acting. */
function setup(dice: number[], defenderSlot = "cade") {
  const resolved: string[] = [];
  const outcomes: string[] = [];
  const feed: EncounterFeedBridge = {
    resolution: () => {},
    command: () => {},
    decision: () => {},
    decisionResolved: (promptId) => void resolved.push(promptId),
    decisionOutcome: (o) => void outcomes.push(o.text),
  };
  const room = new EncounterRoom({ encounterId: "s", initial: emptyEncounter("s", "s"), dice: scriptedDiceSource(dice), roleOf, feed });
  const gm = new FakeSocket(), cass = new FakeSocket(), cade = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const cassId = room.join(cass, "cass");
  const cadeId = room.join(cade, "cade");
  for (const c of [owned("starfighter", "cass"), owned("beakman", defenderSlot)]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
  }
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "starfighter" } });
  return { room, gm, cass, cade, gmid, cassId, cadeId, resolved, outcomes };
}

const ledgerOf = (room: EncounterRoom): PendingDecisionLedger =>
  (room as unknown as { pendingDecisions: PendingDecisionLedger }).pendingDecisions;

const skirmish = (accuracy = 0): EncounterIntent => ({
  type: "request_attack", attacker: "starfighter", target: { kind: "unit", id: "beakman" }, accuracy,
});
const skirmishUses = (room: EncounterRoom) => room.state.activation.turn.phase === "acting"
  ? (room.state.activation.turn.budget.actionUses?.["skirmish"] ?? 0)
  : 0;

describe("a repeated intent while its resolution is parked on a decision", () => {
  test("re-offers the parked decision instead of rolling the attack again", () => {
    // d20 15 hits for 4; a second roll would be a 1 (a miss that commits the Skirmish).
    const { room, gm, cass, gmid, cassId } = setup([15, 4, 1, 1, 99, 99]);
    room.handle(gmid, { type: "encounter_intent", intent: skirmish() });
    expect(gm.last("encounter_prompt")!.prompt.promptId).toBe("brace:beakman");
    const promptsBefore = gm.all("encounter_prompt").length;

    // The spam: the same attack again, from the GM and from the attacker's own player.
    room.handle(gmid, { type: "encounter_intent", intent: skirmish() });
    room.handle(cassId, { type: "encounter_intent", intent: skirmish() });

    expect(skirmishUses(room)).toBe(0);
    expect(room.state.combatants["beakman"]!.current.hp).toBe(20);
    // The GM holds the re-offered prompt, still carrying the first roll…
    expect(gm.all("encounter_prompt").length).toBe(promptsBefore + 1);
    // …while the attacker's player, who may not answer Beakman's Brace, is told why instead.
    expect(cass.all("encounter_prompt")).toEqual([]);
    expect(cass.last("encounter_command_rejected")?.reason).toBe("starfighter's attack is waiting on beakman's Brace — answer or dismiss that card first");

    // …so the Brace still answers, against the original hit.
    const held = gm.last("encounter_prompt")!.prompt;
    room.handle(gmid, { type: "encounter_intent", intent: { ...held.intent, choices: { "brace:beakman": "brace" } } as EncounterIntent });
    expect(room.state.combatants["beakman"]!.current.hp).toBe(18);
    expect(skirmishUses(room)).toBe(1);
  });

  test("re-offers it to a player who controls the decider too, since they may answer it", () => {
    // Cass flies both mechs, so Beakman's Brace is Cass's to answer.
    const { room, cass, gmid, cassId } = setup([15, 4, 1, 1, 99, 99], "cass");
    room.handle(gmid, { type: "encounter_intent", intent: skirmish() });
    const promptsBefore = cass.all("encounter_prompt").length;

    room.handle(cassId, { type: "encounter_intent", intent: skirmish() });

    expect(skirmishUses(room)).toBe(0);
    expect(room.state.combatants["beakman"]!.current.hp).toBe(20);
    expect(cass.all("encounter_prompt").length).toBe(promptsBefore + 1);
    expect(cass.last("encounter_prompt")!.prompt.promptId).toBe("brace:beakman");
    expect(cass.all("encounter_command_rejected")).toEqual([]);
  });
});

describe("a different intent from the unit while its resolution is parked", () => {
  test("is refused, naming the decision it waits on; the parked Brace still answers", () => {
    const { room, gm, gmid } = setup([15, 4, 1, 1, 99, 99]);
    room.handle(gmid, { type: "encounter_intent", intent: skirmish(0) });
    room.handle(gmid, { type: "encounter_intent", intent: skirmish(1) });
    expect(gm.last("encounter_command_rejected")?.reason).toBe("starfighter's attack is waiting on beakman's Brace — answer or dismiss that card first");
    expect(skirmishUses(room)).toBe(0);
    const held = gm.last("encounter_prompt")!.prompt;
    room.handle(gmid, { type: "encounter_intent", intent: { ...held.intent, choices: { "brace:beakman": "brace" } } as EncounterIntent });
    expect(room.state.combatants["beakman"]!.current.hp).toBe(18);
  });
});

describe("an answer to a decision whose resolution can no longer go through", () => {
  /** Park a hit on Beakman's Brace, then Stun Starfighter under it (a GM ruling mid-window). */
  function parkThenStun() {
    const s = setup([15, 4, 1, 1, 99, 99]);
    s.room.handle(s.gmid, { type: "encounter_intent", intent: skirmish(0) });
    s.room.handle(s.gmid, { type: "encounter_command", seq: 2, command: { type: "apply_status", actorId: s.gmid, combatantId: "starfighter", status: "Stunned" } });
    expect(s.room.state.combatants["starfighter"]!.statuses.some((st) => st.name === "Stunned")).toBe(true);
    return s;
  }

  test("withdraws the decision: card torn down, prompt windows told, ledger emptied", () => {
    const { room, gm, cade, gmid, resolved, outcomes } = parkThenStun();
    const held = gm.last("encounter_prompt")!.prompt;
    expect(held.promptId).toBe("brace:beakman");

    room.handle(gmid, { type: "encounter_intent", intent: { ...held.intent, choices: { "brace:beakman": "brace" } } as EncounterIntent });

    expect(room.state.combatants["beakman"]!.current.hp).toBe(20);
    expect(resolved).toEqual(["brace:beakman"]);
    expect(outcomes.at(-1)).toBe("beakman · Brace: withdrawn — starfighter's attack can no longer go through");
    expect(ledgerOf(room).pendingCount).toBe(0);
    for (const sock of [gm, cade]) {
      expect(sock.last("encounter_prompt_withdrawn")?.promptIds).toEqual(["brace:beakman"]);
    }
  });

  test("tells the answerer why in table words, not just the attacker's player", () => {
    const { room, gm, gmid } = parkThenStun();
    const held = gm.last("encounter_prompt")!.prompt;
    room.handle(gmid, { type: "encounter_intent", intent: { ...held.intent, choices: { "brace:beakman": "decline" } } as EncounterIntent });
    expect(gm.last("encounter_command_rejected")?.reason).toStartWith("Brace withdrawn: starfighter's attack can no longer go through (");
  });

  test("the defender's own answer withdraws it too", () => {
    const { room, cade, cadeId, resolved } = parkThenStun();
    const held = cade.last("encounter_prompt")!.prompt;
    room.handle(cadeId, { type: "encounter_intent", intent: { ...held.intent, choices: { "brace:beakman": "brace" } } as EncounterIntent });
    expect(resolved).toEqual(["brace:beakman"]);
    expect(cade.last("encounter_command_rejected")?.reason).toStartWith("Brace withdrawn:");
  });
});

describe("a decision parked on an earlier turn", () => {
  test("an answer to it is withdrawn rather than resuming the attack in a new turn", () => {
    const { room, gm, gmid, resolved } = setup([15, 4, 99, 99]);
    room.handle(gmid, { type: "encounter_intent", intent: skirmish(0) });
    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "end_turn", actorId: gmid, combatantId: "starfighter" } });
    const held = gm.last("encounter_prompt")!.prompt;
    room.handle(gmid, { type: "encounter_intent", intent: { ...held.intent, choices: { "brace:beakman": "brace" } } as EncounterIntent });
    expect(room.state.combatants["beakman"]!.current.hp).toBe(20);
    expect(resolved).toEqual(["brace:beakman"]);
    expect(gm.last("encounter_command_rejected")?.reason).toBe("Brace withdrawn: starfighter's attack can no longer go through (its turn is over)");
  });

  test("is withdrawn when the unit acts again after its turn, and no longer holds it up", () => {
    const { room, gm, gmid, resolved } = setup([15, 4, 15, 4, 4, 99, 99]);
    room.handle(gmid, { type: "encounter_intent", intent: skirmish(0) });
    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "end_turn", actorId: gmid, combatantId: "starfighter" } });
    // The GM drives Starfighter again (0190: the GM's intent starts the unit's turn).
    room.handle(gmid, { type: "encounter_intent", intent: skirmish(1) });
    expect(resolved).toEqual(["brace:beakman"]);
    expect(gm.last("encounter_prompt_withdrawn")?.reason).toBe("Brace withdrawn: starfighter's attack can no longer go through (its turn is over)");
    expect(gm.all("encounter_command_rejected").some((r) => r.reason.includes("waiting on"))).toBe(false);
    // The new attack resolved rather than being held up by the old window.
    expect(room.state.combatants["beakman"]!.current.hp).toBeLessThan(20);
  });
});

describe("a GM answering a card the server no longer has (a restart, or an answer already spent)", () => {
  test("clears that GM's card and prompt window, and says why", () => {
    // A fresh room: the server restarted and its ledger is empty, but the GM's client kept the card.
    const { room, gm, gmid, resolved } = setup([99]);
    room.handle(gmid, { type: "encounter_force_decision", promptId: "brace:beakman", optionId: "brace" });
    expect(resolved).toEqual(["brace:beakman"]);
    expect(gm.last("encounter_prompt_withdrawn")?.promptIds).toEqual(["brace:beakman"]);
    expect(gm.last("encounter_command_rejected")?.reason).toContain("no longer open");
  });
});
