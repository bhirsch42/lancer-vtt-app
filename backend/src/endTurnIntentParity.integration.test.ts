/**
 * **`request_end_turn` vs. the raw `end_turn` command — the auto-activation disposition, and the
 * defect the driver found reviewing `20fb2356`** (`projects/silent-equipment-autopick.md` Phase 4,
 * item 0; `decisions/0164`).
 *
 * ## The defect, verified before it was fixed
 *
 * `handle`'s `encounter_intent` case (`encounterRoomCore.ts`) runs `this.disposition(msg.intent,
 * attribution)` — `activationDisposition` (`./encounterActivationFold.ts`) — for EVERY intent,
 * `request_end_turn` included, before routing to `applyEndTurnIntent`. Read literally,
 * `activationDisposition` had no arm that excluded `request_end_turn` ahead of its
 * `intentCost(intent, overlay, state).reaction` call (the guard that already exists for
 * `request_move`, the one other shape `intentCost`'s trailing `RequestActivate` cast cannot
 * describe). `RequestEndTurn` has no `.action` field, so that cast reads `act.action` as
 * `undefined` at runtime; `intentCost` → `baseIntentCost` → `gatherActions({ entityId: undefined,
 * ... })` → `bareGrantedId(undefined)` dereferences it unconditionally
 * (`packages/rules/src/encounter/effects/loader.ts`'s `id.lastIndexOf(":")`) and throws a bare
 * `TypeError` — measured directly against `intentCost` before this file existed:
 *
 * ```
 * TypeError: undefined is not an object (evaluating 'id.lastIndexOf')
 *     at bareGrantedId (packages/rules/src/encounter/effects/loader.ts:863:17)
 *     at gatherActions (packages/rules/src/encounter/effects/loader.ts:928:16)
 *     at baseIntentCost (packages/rules/src/encounter/economy/cost.ts:361:19)
 *     at intentCost (packages/rules/src/encounter/economy/cost.ts:82:16)
 * ```
 *
 * **This throw fires BEFORE the `ready ∧ controls` check ever runs**, so it does not distinguish
 * "this would go on to fold an activation" from "this would not" — it hits identically for a
 * player's own `ready`, not-yet-activated unit AND a GM's own `ready`, not-yet-activated NPC (both
 * reach the `ready` check only after surviving the `intentCost` call, and neither survives it).
 * It does NOT hit the ordinary case (the ACTING unit ending its own turn), because
 * `turn.phase === "acting" && turn.actor === source` returns `PASS` two lines earlier — which is
 * exactly why this defect shipped invisibly in `20fb2356`'s own room-boundary proof (every fixture
 * there activates its mover first).
 *
 * **The throw escapes `handle` uncaught** — the same failure class `decisions/0164`'s R3 names for
 * an unhandled `NeedsDecisionSignal`, but arrived at by a different route (a plain `TypeError` in
 * the disposition gate, not a `NeedsDecisionSignal` past `applyHookedPlanTail`): no rejection
 * frame reaches the sender, and per `backend/src/index.ts`'s `onHandleError` doc, an in-process
 * test harness survives it (log and move on) but the REAL entrypoint's synchronous throw
 * terminates the whole process — one `request_end_turn` from one ready unit's owner kills the
 * server for every connected client. `wsSyncThrowContainment.integration.test.ts` pins the general
 * mechanism; this file pins the specific trigger.
 *
 * ## The fix
 *
 * `activationDisposition` now returns `PASS` for `request_end_turn` before `intentCost` is ever
 * called on it (mirroring the existing `request_move` exclusion) — ending a turn can never
 * legitimately START one, so there is nothing to fold. The intent then reaches
 * `refereeEndTurn`/`refereeCommand` on the ROOM's real (non-preview) state, whose own reducer
 * legality (`applyEndTurn`'s `endTurn` helper, `packages/domain/src/encounter/handlers/turns.ts`)
 * rejects a non-active combatant exactly as it does for the raw command — same message, same
 * category, `plan.rejection` → `rejectIntent`. Case A/B below pin that; Case C pins the untouched
 * parity path (nothing halting) the fix must not disturb.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket, type EncounterFeedBridge } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";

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

/** A spy feed bridge recording only the `command` activity line — the half Case C needs. */
function spyFeed(): EncounterFeedBridge & { commands: Array<{ actorId: string; label: string; detail?: string }> } {
  const commands: Array<{ actorId: string; label: string; detail?: string }> = [];
  return {
    commands,
    resolution: () => {},
    command: (c) => commands.push(c),
    decision: () => {},
    decisionResolved: () => {},
    decisionOutcome: () => {},
  };
}

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

/** A `ready`, not-yet-activated unit on the (default-active) pc side, controlled by `slot`. */
function mech(id: string, slot: string, opts: { kind?: Combatant["kind"] } = {}): Combatant {
  return {
    id,
    kind: opts.kind ?? "mech",
    name: id,
    controllerSlotId: slot,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(encounterId: string, feed?: EncounterFeedBridge) {
  const room = new EncounterRoom({
    encounterId,
    initial: emptyEncounter(encounterId, encounterId, "2d-square"),
    roleOf,
    dice: scriptedDiceSource([]),
    feed,
  });
  const gm = new FakeSocket();
  const alice = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  return { room, gm, alice, gmid, aliceId };
}

const REJECTED_MESSAGE = "end_turn: no turn is in progress (nobody is activating)";

describe("Case A — a ready, not-yet-activated PLAYER unit's request_end_turn", () => {
  test("the intent path rejects — no throw, no fold, nothing applied", () => {
    const { room, alice, aliceId, gmid } = arena("end-turn-parity-a-intent");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: mech("atk", "alice") } });

    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "atk" } });

    const rejected = alice.last("encounter_command_rejected");
    expect(rejected).toBeDefined();
    expect(rejected!.category).toBe("illegal");
    expect(rejected!.reason).toBe(REJECTED_MESSAGE);
    // Nothing folded and nothing applied — the unit is still `ready`, exactly as it was.
    expect(room.state.activation.turn.phase).toBe("idle");
    expect(room.state.activation.activated).toEqual([]);
  });

  test("the raw end_turn COMMAND on the identical fixture rejects the same way — the parity this pin is for", () => {
    const { room, alice, aliceId } = arena("end-turn-parity-a-command");
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aliceId, combatant: mech("atk", "alice") } });

    room.handle(aliceId, { type: "encounter_command", seq: 2, command: { type: "end_turn", actorId: aliceId, combatantId: "atk" } });

    const rejected = alice.last("encounter_command_rejected");
    expect(rejected).toBeDefined();
    expect(rejected!.category).toBe("illegal");
    expect(rejected!.reason).toBe(REJECTED_MESSAGE);
    expect(room.state.activation.turn.phase).toBe("idle");
    expect(room.state.activation.activated).toEqual([]);
  });
});

describe("Case B — a ready, not-yet-activated GM-owned NPC's request_end_turn", () => {
  // `controlsCombatant` is strict identity, so a GM-owned unit takes the SAME `ready ∧ controls`
  // arm a player-owned one does (the GM carve-out is last in the ladder and never reached here) —
  // the defect and the fix are identical regardless of who owns the unit.
  test("the intent path rejects — no throw, no fold, nothing applied", () => {
    const { room, gm, gmid } = arena("end-turn-parity-b-intent");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: mech("npc1", "gm", { kind: "npc" }) } });

    room.handle(gmid, { type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "npc1" } });

    const rejected = gm.last("encounter_command_rejected");
    expect(rejected).toBeDefined();
    expect(rejected!.category).toBe("illegal");
    expect(rejected!.reason).toBe(REJECTED_MESSAGE);
    expect(room.state.activation.turn.phase).toBe("idle");
    expect(room.state.activation.activated).toEqual([]);
  });

  test("the raw end_turn COMMAND on the identical fixture rejects the same way", () => {
    const { room, gm, gmid } = arena("end-turn-parity-b-command");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: mech("npc1", "gm", { kind: "npc" }) } });

    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "end_turn", actorId: gmid, combatantId: "npc1" } });

    const rejected = gm.last("encounter_command_rejected");
    expect(rejected).toBeDefined();
    expect(rejected!.category).toBe("illegal");
    expect(rejected!.reason).toBe(REJECTED_MESSAGE);
    expect(room.state.activation.turn.phase).toBe("idle");
    expect(room.state.activation.activated).toEqual([]);
  });
});

/**
 * **Case C — the parity `applyHookedPlanTail` was factored for, pinned for the first time.**
 * Nothing halts (no hazard, no prompt): the ACTING unit ends its own turn via the intent, and it
 * must be observably identical to the raw command — same activation outcome, ONE composite undo
 * entry, and the SAME "Ended turn" feed line `onApplied`/`commandLabel` produce for the raw
 * command tier (`applyHookedPlanTail`'s own doc: routing through the generic
 * `applyRefereePlanEntries` instead would apply and undo identically but silently drop this line).
 */
describe("Case C — the ACTING unit's request_end_turn with nothing to halt applies identically to the raw command", () => {
  test("the intent path: turn advances, ONE undo reverts it whole, and the feed line is the raw command's own", () => {
    const feed = spyFeed();
    const { room, alice, aliceId, gmid } = arena("end-turn-parity-c-intent", feed);
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: mech("atk", "alice") } });
    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
    feed.commands.length = 0; // drop the "Activated unit" line — only end_turn's own line matters here

    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "atk" } });

    expect(alice.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.activation.turn.phase).not.toBe("acting");
    expect(room.state.activation.activated).toEqual(["atk"]);
    // The feed line `applyHookedPlanTail`'s doc says the generic intent tail would have dropped.
    expect(feed.commands).toEqual([{ actorId: "alice", label: "Ended turn", detail: "atk" }]);

    // ONE undo reverses the WHOLE hook-chain walk — back to mid-turn, `activated` empty again.
    // The GM issues it (not alice): a player's undo window closes WITH their activation
    // (`playerOwnsSharedTop`'s `callerHasOpenActivation`), which is exactly the "acting" phase
    // this end_turn just left — pre-existing, unrelated to this fix, and orthogonal to what this
    // test pins (that the undo is ONE composite entry, not that alice may pop it).
    room.handle(gmid, { type: "encounter_undo" });
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
    expect(room.state.activation.activated).toEqual([]);
  });

  test("the raw end_turn COMMAND on the identical fixture: the same activation outcome and the same feed line", () => {
    const feed = spyFeed();
    const { room, alice, gmid } = arena("end-turn-parity-c-command", feed);
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: mech("atk", "alice") } });
    room.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
    feed.commands.length = 0;

    room.handle(gmid, { type: "encounter_command", seq: 3, command: { type: "end_turn", actorId: gmid, combatantId: "atk" } });

    expect(alice.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.activation.turn.phase).not.toBe("acting");
    expect(room.state.activation.activated).toEqual(["atk"]);
    expect(feed.commands).toEqual([{ actorId: "gm", label: "Ended turn", detail: "atk" }]);

    room.handle(gmid, { type: "encounter_undo" });
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
    expect(room.state.activation.activated).toEqual([]);
  });
});
