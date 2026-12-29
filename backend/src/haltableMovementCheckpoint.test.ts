/**
 * The `request_move` checkpoint gather wired into the room
 * (`applyMoveIntent`), proven end-to-end with a **synthetic checkpoint consumer** injected
 * through the room's `moveCheckpointConsumers` constructor arg — the SAME injection seam the
 * real consumers use.
 *
 * This is a FUNCTION proof (the halt/round-trip loop works), not a reachability proof:
 * production's `MOVE_CHECKPOINT_CONSUMERS` carries `OVERWATCH_CHECKPOINT_CONSUMER` +
 * `AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER`, and `checkpointRegistry.test.ts` is what pins
 * that list. The synthetic-consumer path is exercised here so the loop needn't depend on a real
 * hostile-Overwatch setup.
 *
 * Mirrors `promptRoundtrip.integration.test.ts`'s cross-actor Brace
 * suite almost exactly: the point is reusing that SAME echo/`recordedDice`/
 * cross-actor `who`-routing/GM-backstop machinery for a DIFFERENT interception window (a
 * declared move, not a triggering attack).
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Cell, type Combatant } from "@lancer-vtt/domain";
import {
  moveCheckpointPromptId,
  type MoveCheckpointConsumer,
  type MoveCheckpointContext,
  type MoveCheckpointOffer,
} from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket recording every decoded message (mirrors promptRoundtrip.integration.test.ts). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
  count(type: EncounterServerMessage["type"]): number {
    return this.received.filter((m) => m.type === type).length;
  }
}

const HERE: Cell = { grid: "square", x: 0, y: 0 };
const THERE: Cell = { grid: "square", x: 3, y: 0 };

/** A synthetic checkpoint consumer that unconditionally offers ONE decision per id in `watcherIds`. */
function alwaysOffers(consumerId: string, watcherIds: string[]): MoveCheckpointConsumer {
  return {
    id: consumerId,
    compile: (_ctx: MoveCheckpointContext): MoveCheckpointOffer[] =>
      watcherIds.map((watcherId) => ({
        id: `${consumerId}:${watcherId}`,
        watcherId,
        who: () => watcherId,
        promptId: () => moveCheckpointPromptId(consumerId, watcherId),
        prompt: () => `${watcherId}: react to the declared move?`,
        options: [
          { id: "take", label: "Take it" },
          { id: "decline", label: "Decline" },
        ],
      })),
  };
}

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
const owned = (id: string, slot: string, pos?: Cell): Combatant => ({
  id, kind: "mech", name: id,
  ...(pos !== undefined ? { pos } : {}),
  base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
  current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
});

describe("haltable-movement Phase 2 — the request_move checkpoint gather (deploy/no-op skip)", () => {
  test("deploy (no prior pos) skips the checkpoint gather — even with an unconditionally-eligible consumer", () => {
    const room = new EncounterRoom({ encounterId: "deploy", initial: emptyEncounter("deploy", "deploy", "2d-square"), moveCheckpointConsumers: [alwaysOffers("test", ["watcher"])] });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: owned("mover", "a") } }); // no pos
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: owned("watcher", "a") } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "mover", to: HERE } });

    expect(a.last("encounter_prompt")).toBeUndefined();
    expect(room.state.combatants["mover"]!.pos).toEqual(HERE);
  });

  test("a no-op move (to === current pos) skips the checkpoint gather", () => {
    const room = new EncounterRoom({ encounterId: "noop", initial: emptyEncounter("noop", "noop", "2d-square"), moveCheckpointConsumers: [alwaysOffers("test", ["watcher"])] });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: owned("mover", "a", HERE) } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "mover", to: HERE } });

    expect(a.last("encounter_prompt")).toBeUndefined();
    expect(room.state.combatants["mover"]!.pos).toEqual(HERE);
  });
});

/**
 * The halt/round-trip loop over a REAL, GATED, three-socket room (GM + the mover's controller +
 * the watcher's controller) — mirrors `promptRoundtrip.integration.test.ts`'s Brace suite
 * structurally: a cross-actor prompt (`who` = the watcher, not the mover) reaches
 * the watcher + the GM — never the mover, never a non-GM bystander. Narrowing the wire
 * recipients to the watcher slot alone starves the GM's own
 * `RemoteEncounterController.prompt_` and makes its COMMS-card click a silent no-op. Either the
 * watcher or the GM may answer via the ownership gate, which passes unconditionally regardless of
 * which recipient's copy of the prompt is used. The answer re-submits the MOVER's echoed intent
 * and is attributed back to the mover (undo lands on the mover's stack).
 */
describe("haltable-movement Phase 2 — cross-actor checkpoint routing, GM backstop, attribution", () => {
  function setupRoom(consumers: MoveCheckpointConsumer[]) {
    const room = new EncounterRoom({ encounterId: "cp", initial: emptyEncounter("cp", "cp", "2d-square"), roleOf, moveCheckpointConsumers: consumers });
    const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const bobId = room.join(bob, "bob");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("amech", "alice", HERE) } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("bmech", "bob", { grid: "square", x: 1, y: 0 }) } });
    // Reactions/checkpoints only fire during sequenced combat — start alice's turn.
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    return { room, gm, alice, bob, gmid, aliceId, bobId };
  }

  /** Alice's mech (amech) declares a move → the synthetic offer (keyed to bmech) halts the gather. */
  function declareMove(room: EncounterRoom, aliceId: string) {
    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "amech", to: THERE } });
  }

  test("the checkpoint prompt WINDOW routes to the WATCHER + GM — never the mover, never a non-GM bystander (B2)", () => {
    const { room, gm, alice, bob, aliceId } = setupRoom([alwaysOffers("test", ["bmech"])]);
    declareMove(room, aliceId);

    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.who).toBe("bmech");
    expect(p!.prompt.promptId).toBe(moveCheckpointPromptId("test", "bmech"));
    expect(p!.prompt.options.map((o) => o.id)).toEqual(["take", "decline"]);
    expect(p!.prompt.whoSlotIds).toEqual(["bob"]);
    // The GM's socket receives the SAME wire message too — its own `prompt_` must populate
    // so the COMMS card's `answerPrompt` works from the GM's client.
    const gp = gm.last("encounter_prompt");
    expect(gp).toBeDefined();
    expect(gp!.prompt.who).toBe("bmech");
    // The MOVER (alice) — a non-GM bystander here — does NOT see a prompt; it isn't theirs to answer.
    expect(alice.last("encounter_prompt")).toBeUndefined();
    // Not a state change yet — the token hasn't moved.
    expect(room.state.combatants["amech"]!.pos).toEqual(HERE);
  });

  test("the WATCHER declines: the mover's move applies, attributed to the MOVER; undo on the GM's shared stack reverts it even though the watcher answered", () => {
    const { room, bob, aliceId, bobId, gmid } = setupRoom([alwaysOffers("test", ["bmech"])]);
    declareMove(room, aliceId);

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, choices: { [moveCheckpointPromptId("test", "bmech")]: "decline" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    expect(room.state.combatants["amech"]!.pos).toEqual(THERE);

    // Attributed to the MOVER (alice), but encounter undo is ONE shared gameplay stack the GM
    // rewinds — a player can't gameplay-undo, so the GM (not alice) issues the undo here;
    // attribution still landed the batch on the shared stack.
    room.handle(gmid, { type: "encounter_undo" });
    expect(room.state.combatants["amech"]!.pos).toEqual(HERE);
  });

  test("a recorded TAKE answer is honored identically — the gather clears and the move applies (the sibling attack's own consequences are out of this seam's scope)", () => {
    const { room, bob, aliceId, bobId } = setupRoom([alwaysOffers("test", ["bmech"])]);
    declareMove(room, aliceId);

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, choices: { [moveCheckpointPromptId("test", "bmech")]: "take" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    expect(room.state.combatants["amech"]!.pos).toEqual(THERE);
  });

  test("the GM may answer the watcher's checkpoint prompt using its OWN received copy (B2)", () => {
    const { room, gm, gmid, aliceId } = setupRoom([alwaysOffers("test", ["bmech"])]);
    declareMove(room, aliceId);

    // The GM DOES receive its own copy of the wire prompt — answer using it directly,
    // submitted over the GM's own socket; the gate passes on ownership alone.
    const gmPrompt = gm.last("encounter_prompt");
    expect(gmPrompt).toBeDefined();
    const answered = { ...gmPrompt!.prompt.intent, choices: { [moveCheckpointPromptId("test", "bmech")]: "decline" } };
    room.handle(gmid, { type: "encounter_intent", intent: answered });

    expect(room.state.combatants["amech"]!.pos).toEqual(THERE);
  });

  test("a bystander (controls neither mover nor watcher) can NOT answer — denied no-op", () => {
    const { room, bob, aliceId } = setupRoom([alwaysOffers("test", ["bmech"])]);
    const mallory = new FakeSocket();
    const malloryId = room.join(mallory, "mallory");
    declareMove(room, aliceId);

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, choices: { [moveCheckpointPromptId("test", "bmech")]: "decline" } };
    room.handle(malloryId, { type: "encounter_intent", intent: answered });

    // Denied: the move never applied.
    expect(room.state.combatants["amech"]!.pos).toEqual(HERE);
  });

  test("two watchers halt one at a time, in deterministic (initiative) order — the mover never sees more than one prompt in flight", () => {
    // amech (mover) added first, then bmech, then cmech — `state.order` is add order.
    const room = new EncounterRoom({ encounterId: "multi", initial: emptyEncounter("multi", "multi", "2d-square"), roleOf, moveCheckpointConsumers: [alwaysOffers("test", ["cmech", "bmech"])] });
    const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket(), carol = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const bobId = room.join(bob, "bob");
    room.join(carol, "carol");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("amech", "alice", HERE) } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("bmech", "bob", { grid: "square", x: 1, y: 0 }) } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("cmech", "carol", { grid: "square", x: 2, y: 0 }) } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });

    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "amech", to: THERE } });

    // bmech precedes cmech in `state.order` — the FIRST halt is keyed to bmech, not cmech, even
    // though the synthetic consumer compiled cmech first.
    const p1 = bob.last("encounter_prompt");
    expect(p1).toBeDefined();
    expect(p1!.prompt.who).toBe("bmech");
    expect(room.state.combatants["amech"]!.pos).toEqual(HERE); // still parked

    // bob declines → the gather re-runs from scratch and halts on cmech next.
    const answered1 = { ...p1!.prompt.intent, choices: { [moveCheckpointPromptId("test", "bmech")]: "decline" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered1 });
    expect(room.state.combatants["amech"]!.pos).toEqual(HERE); // STILL parked — one prompt at a time

    const p2 = carol.last("encounter_prompt");
    expect(p2).toBeDefined();
    expect(p2!.prompt.who).toBe("cmech");

    // carol declines → both offers answered, the move finally applies.
    const answered2 = { ...p2!.prompt.intent, choices: { [moveCheckpointPromptId("test", "bmech")]: "decline", [moveCheckpointPromptId("test", "cmech")]: "decline" } };
    room.handle("carol", { type: "encounter_intent", intent: answered2 });
    expect(room.state.combatants["amech"]!.pos).toEqual(THERE);
  });

  test("a mover destroyed/status-walled by an intervening reaction re-validates FRESH on re-submit — an honest reject, not a silent drop", () => {
    // The re-submit's FRESH reducer validation, provable without a real consumer that
    // destroys/statuses the mover mid-gather: a status wall applied to the mover BETWEEN the
    // halt and the answered re-submit must reject the re-submitted move, exactly like an
    // ordinary illegal move_token would.
    const { room, bob, aliceId, bobId, gmid } = setupRoom([alwaysOffers("test", ["bmech"])]);
    declareMove(room, aliceId);
    const prompt = bob.last("encounter_prompt")!;

    // The GM stuns the mover WHILE its move is parked, un-applied.
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: gmid, combatantId: "amech", status: "Stunned", expiry: { kind: "until_removed" } } });

    const answered = { ...prompt.prompt.intent, choices: { [moveCheckpointPromptId("test", "bmech")]: "decline" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    // Rejected — Stunned mechs can't move; the token never displaced.
    expect(room.state.combatants["amech"]!.pos).toEqual(HERE);
  });
});
