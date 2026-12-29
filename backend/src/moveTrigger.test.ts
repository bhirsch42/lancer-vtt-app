/**
 * Tests for the room-level `on_move` fire. `on_move` joins `on_action_taken` as a `TriggerPoint`
 * fired from the ROOM rather than from inside `resolve()`/`interpret.ts`:
 * `EncounterRoom.fireMoveTrigger` fires it at `applyMoveIntent`'s pre-move checkpoint — a SIBLING
 * to the built-in Overwatch offer, both hung off the same declared-move interception point.
 *
 * Modeled on `actionTakenTrigger.test.ts` (the room-level proof for `on_action_taken`, the twin
 * point fired the same way) for the "fires and lands a real status" shape, and on
 * `haltableMovementCheckpoint.test.ts` (the checkpoint's own room tests) for the `request_move`
 * intent driving shape (`activate_unit` first — checkpoints/reactions only fire during sequenced
 * combat) and the deploy/no-op skip convention.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Cell, type Combatant } from "@lancer-vtt/domain";
import {
  moveCheckpointPromptId,
  SEED_OVERLAY,
  type LoadedOverlay,
  type MoveCheckpointConsumer,
  type MoveCheckpointContext,
  type MoveCheckpointOffer,
  type OverlayEntry,
} from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** Mirrors `haltableMovementCheckpoint.test.ts`'s own `FakeSocket`. */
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

const HERE: Cell = { grid: "square", x: 0, y: 0 };
const THERE: Cell = { grid: "square", x: 3, y: 0 };

/** A minimal mech fixture — `pilotEffectIds` carries the synthetic `on_move` handler, mirroring `actionTakenTrigger.test.ts`'s own `mech()`. */
function mech(id: string, pos: Cell | undefined, pilotEffectIds?: string[]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    ...(pos !== undefined ? { pos } : {}),
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      allegiance: "pc",
      ...(pilotEffectIds ? { pilotEffectIds } : {}),
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

const FX_ON_MOVE: OverlayEntry = {
  id: "fx_on_move_test",
  effects: [{ kind: "triggered", on: "move", effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
};
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [FX_ON_MOVE.id]: FX_ON_MOVE };

describe("on_move firing at the movement checkpoint (reaction-interrupt-window Phase 2)", () => {
  test("a synthetic on_move handler fires once the checkpoint clears, and the move still applies", () => {
    const room = new EncounterRoom({
      encounterId: "on-move",
      initial: emptyEncounter("on-move", "on-move", "2d-square"),
      overlay: OVERLAY,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mech("mover", HERE, [FX_ON_MOVE.id]) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "mover" } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "mover", to: THERE } });

    expect(room.state.combatants["mover"]!.statuses.map((s) => s.name)).toEqual(["Bolster"]);
    expect(room.state.combatants["mover"]!.pos).toEqual(THERE);
    expect(room.retainedLog().map((e) => e.kind)).toContain("move_trigger");
  });

  test("a deploy (no prior pos) never fires on_move — the same skip the checkpoint gather itself gets", () => {
    const room = new EncounterRoom({
      encounterId: "on-move-deploy",
      initial: emptyEncounter("on-move-deploy", "on-move-deploy", "2d-square"),
      overlay: OVERLAY,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mech("mover", undefined, [FX_ON_MOVE.id]) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "mover" } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "mover", to: HERE } });

    expect(room.state.combatants["mover"]!.statuses).toEqual([]);
    expect(room.state.combatants["mover"]!.pos).toEqual(HERE);
  });

  test("a same-cell declared move never fires on_move either", () => {
    const room = new EncounterRoom({
      encounterId: "on-move-noop",
      initial: emptyEncounter("on-move-noop", "on-move-noop", "2d-square"),
      overlay: OVERLAY,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mech("mover", HERE, [FX_ON_MOVE.id]) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "mover" } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "mover", to: HERE } });

    expect(room.state.combatants["mover"]!.statuses).toEqual([]);
  });

  /** A synthetic checkpoint consumer that unconditionally offers ONE decision to `watcherId` — mirrors `haltableMovementCheckpoint.test.ts`'s own `alwaysOffers`. */
  function alwaysOffers(consumerId: string, watcherId: string): MoveCheckpointConsumer {
    return {
      id: consumerId,
      compile: (_ctx: MoveCheckpointContext): MoveCheckpointOffer[] => [
        {
          id: `${consumerId}:${watcherId}`,
          watcherId,
          who: () => watcherId,
          promptId: () => moveCheckpointPromptId(consumerId, watcherId),
          prompt: () => `${watcherId}: react to the declared move?`,
          options: [
            { id: "take", label: "Take it" },
            { id: "decline", label: "Decline" },
          ],
        },
      ],
    };
  }

  test("a halt-and-resubmit round trip fires on_move EXACTLY ONCE — not once per re-submission (the ordering this project's driver settled: fire AFTER the checkpoint gather clears, never inside it)", () => {
    const room = new EncounterRoom({
      encounterId: "on-move-halt",
      initial: emptyEncounter("on-move-halt", "on-move-halt", "2d-square"),
      overlay: OVERLAY,
      moveCheckpointConsumers: [alwaysOffers("test", "watcher")],
    });
    // A single, roleless actor — no `roleOf` wired, so the cross-actor prompt's routing falls
    // back to the acting socket itself (`sendDecisionPrompt`'s documented bare/test-room
    // fallback), the same shape `haltableMovementCheckpoint.test.ts`'s simplest cases use.
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mech("mover", HERE, [FX_ON_MOVE.id]) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mech("watcher", { grid: "square", x: 1, y: 0 }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "mover" } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "mover", to: THERE } });

    // Halted — the checkpoint hasn't cleared yet, so on_move must NOT have fired (still parked,
    // no Bolster) — this is the negative half of the "fires after, not during" ordering proof.
    expect(room.state.combatants["mover"]!.pos).toEqual(HERE);
    expect(room.state.combatants["mover"]!.statuses).toEqual([]);

    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    const answered = { ...prompt!.prompt.intent, choices: { [moveCheckpointPromptId("test", "watcher")]: "decline" } };
    room.handle(aid, { type: "encounter_intent", intent: answered });

    // Cleared — on_move fires exactly once (a single Bolster, not two from a double-fire across
    // the halt + resubmit), and the move applies.
    expect(room.state.combatants["mover"]!.statuses.map((s) => s.name)).toEqual(["Bolster"]);
    expect(room.state.combatants["mover"]!.pos).toEqual(THERE);
  });
});
