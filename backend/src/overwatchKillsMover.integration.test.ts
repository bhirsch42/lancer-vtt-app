/**
 * **An Overwatch shot that destroys the mover** (`session-stable` 1.4, found by the 1.x rehearsal).
 * The move is held on the watcher's `move_checkpoint:overwatch` offer; the watcher takes the shot,
 * and the shot destroys the mover. The browser then auto-sends "take" on the held offer
 * (`CombatApp.tsx`'s Overwatch ack), which used to resume the move with the mover gone from the
 * board: the room read it as a first placement and put the wreck's NPC at the move's destination,
 * and the table-wide "waiting on a reaction" notice was never cleared.
 *
 * The held move is withdrawn the moment its mover is destroyed (the notice clears with it), and
 * the late "take" is dropped without a rejection toast, since the client already heard why.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, freshActivation, type Cell, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { moveCheckpointPromptId, OVERWATCH_CHECKPOINT_ID, scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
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
  all<T extends EncounterServerMessage["type"]>(type: T) {
    return this.received.filter((m) => m.type === type) as Extract<EncounterServerMessage, { type: T }>[];
  }
}

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

const SHOTGUN: WeaponProfile = {
  id: "shotgun", name: "Shotgun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0,
  range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }],
};

/** Brin's mech, the watcher. */
const littleRedBus: Combatant = {
  id: "lrb", kind: "mech", name: "Little Red Bus", pos: sq(8, 2), controllerSlotId: "brin",
  base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 6, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc", weapons: [SHOTGUN] },
  current: { hp: 30, heat: 0 }, statuses: [],
};

/** The GM's Assault at 1 HP, its last structure: any hit destroys it. */
const assault: Combatant = {
  id: "asl", kind: "npc", name: "Assault", pos: sq(9, 2),
  base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 6, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc", maxStructure: 1 },
  current: { hp: 1, heat: 0, structure: 1 }, statuses: [],
};

const PROMPT = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "lrb");
const DEST = sq(10, 2);

/** The Assault starts a move inside Little Red Bus's threat; Brin's Overwatch shot (d20 15, d6 4) destroys it. */
function overwatchKillsMover() {
  const room = new EncounterRoom({
    encounterId: "lz", initial: emptyEncounter("lz", "Landing Zone", "2d-square"),
    roleOf: (s) => (s === "gm" ? "gm" : "player"), dice: scriptedDiceSource([15, 4, 99, 99]),
  });
  const gm = new FakeSocket(), brin = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const brinId = room.join(brin, "brin");
  const cmd = (command: Record<string, unknown>) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...command } as never });
  cmd({ type: "add_combatant", combatant: littleRedBus });
  cmd({ type: "add_combatant", combatant: assault });
  cmd({ type: "set_activation", activation: freshActivation("npc") });
  cmd({ type: "activate_unit", combatantId: "asl" });
  room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "asl", to: DEST } });
  const held = brin.last("encounter_prompt")!.prompt;
  expect(held.promptId).toBe(PROMPT);
  expect(gm.last("encounter_move_paused_event")?.combatantId).toBe("asl");

  room.handle(brinId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "lrb", target: { kind: "unit", id: "asl" }, weapon: "shotgun", accuracy: 0, reaction: true } });
  expect(room.state.combatants.asl?.statuses.some((s) => s.name === "Destroyed") ?? true).toBe(true);
  /** The browser's Overwatch ack: "take" on the held offer, once the shot's resolution lands. */
  const take = () => room.handle(brinId, { type: "encounter_intent", intent: { ...held.intent, choices: { [PROMPT]: "take" } } as EncounterIntent });
  return { room, gm, brin, take };
}

const ledgerOf = (room: EncounterRoom): PendingDecisionLedger =>
  (room as unknown as { pendingDecisions: PendingDecisionLedger }).pendingDecisions;

describe("an Overwatch shot that destroys the mover", () => {
  test("withdraws the held move and clears the pause notice at once", () => {
    const { room, gm, brin } = overwatchKillsMover();
    expect(brin.last("encounter_prompt_withdrawn")?.promptIds).toEqual([PROMPT]);
    expect(gm.last("encounter_move_paused_event")?.combatantId).toBeNull();
    expect(ledgerOf(room).pendingCount).toBe(0);
  });

  test("the late take resumes nothing: the destroyed Assault is not placed at the destination", () => {
    const { room, take } = overwatchKillsMover();
    const before = room.state.combatants.asl?.pos;
    take();
    expect(room.state.combatants.asl?.pos).toEqual(before);
    expect(room.state.combatants.asl?.pos).not.toEqual(DEST);
  });

  test("the late take is dropped quietly: no rejection toast for the watcher", () => {
    const { brin, take } = overwatchKillsMover();
    const rejectionsBefore = brin.all("encounter_command_rejected").length;
    take();
    expect(brin.all("encounter_command_rejected").length).toBe(rejectionsBefore);
  });
});
