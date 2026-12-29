/**
 * **After an intent-resolved attack, every client's `undo_state` says it can be undone**
 * (`projects/target-mini-forecasts.md` 2.2: a misclicked attack is recovered with the menubar UNDO).
 *
 * The room resolves an intent as a referee plan and pushes the whole walk's inverses as ONE
 * composite undo entry (`commitCompositeUndo`) only after the walk's last broadcast. The
 * `undo_state` fan-out rides `broadcastChange` / `broadcastResolution`, so it went out BEFORE the
 * push and described the stack without the attack. On a freshly seeded room (nothing else on the
 * stack) both the player's and the GM's Undo stayed disabled after a shot, and the client gates
 * both the menubar button and Ctrl+Z on that flag. The e2e `target-hover-forecast` mini-forecast
 * test found it.
 *
 * Seeded the way the e2e seeds it: the room starts from a snapshot whose mech is already acting,
 * so the undo stack is empty when the player fires. Gated (`roleOf` wired), the player controls
 * the mech.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoleOf, type RoomSocket } from "./encounterRoom";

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

const PLAYER = "p1";
const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

function unit(id: string, allegiance: "pc" | "npc", controllerSlotId: string | null): Combatant {
  return {
    id,
    kind: allegiance === "pc" ? "mech" : "npc",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId,
  };
}

/** The snapshot: the player's mech already acting (as the e2e seeds it), one hostile. */
function seeded(): EncounterState {
  let s = emptyEncounter("seeded", "seeded");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: unit("hawk", "pc", PLAYER) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: unit("h1", "npc", null) })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "hawk" })).state;
}

function actions(room: EncounterRoom): number | null {
  const turn = room.state.activation.turn;
  return turn.phase === "acting" ? turn.budget.actions : null;
}

describe("undo_state after an intent-resolved attack", () => {
  test("the player and the GM both see canUndo, and the player's Undo returns the action", () => {
    // d20 1: a miss. The action is spent whatever the roll, which is what the undo must give back.
    const room = new EncounterRoom({ encounterId: "seeded", initial: seeded(), roleOf, dice: scriptedDiceSource([1, 1, 1, 1]), overlay: SEED_OVERLAY });
    const gm = new FakeSocket();
    const player = new FakeSocket();
    room.join(gm, "gm");
    room.join(player, PLAYER);
    expect(player.last("undo_state")!.canUndo).toBe(false);
    expect(gm.last("undo_state")!.canUndo).toBe(false);
    const before = actions(room)!;

    room.handle(PLAYER, { type: "encounter_intent", intent: { type: "request_attack", attacker: "hawk", target: { kind: "unit", id: "h1" }, accuracy: 0 } });
    expect(actions(room)).toBe(before - 1);

    // The LAST undo_state each client heard is the one its Undo button shows.
    expect(player.last("undo_state")!.canUndo).toBe(true);
    expect(gm.last("undo_state")!.canUndo).toBe(true);

    room.handle(PLAYER, { type: "encounter_undo" });
    expect(actions(room)).toBe(before);
    expect(player.last("undo_state")!.canUndo).toBe(false);
  });
});
