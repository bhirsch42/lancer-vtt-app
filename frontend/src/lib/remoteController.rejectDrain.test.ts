/**
 * Client-optimistic rebase — the **lone-rejection drain test**.
 *
 * `remoteController.rebase.test.ts` proves the `*_change` half of the mechanism
 * (a stale echo doesn't clobber unacked work). This file proves the OTHER half:
 * **watermark-on-reject**. A rejected command produces NO broadcast — the
 * originating socket's `*_command_rejected` message is the *only* signal that
 * ever reaches the client, so a LONE rejection with zero subsequent traffic must,
 * by itself, (a) revert the phantom optimistic apply and (b) drain the unacked
 * queue enough to un-wedge undo/redo. A `handle` that ignored
 * `roster_command_rejected`/`encounter_command_rejected` would leave the rejected
 * entry riding the queue until some UNRELATED later `*_change` covered it — and
 * wedged forever if no such traffic ever arrives.
 *
 * The scenario is an ownership-gated edit — a player (`bob`) issuing
 * `set_pilot_text` against a pilot he does not
 * own (`alice`'s). The pure `RosterHistory` reducer has no ownership concept
 * (that gate lives server-side, in `canIssueRoster` at the room's `applyCommand`
 * chokepoint, never the reducer) — so `bob`'s optimistic dispatch applies
 * cleanly and instantly on his own client, exactly as it would locally rewrite
 * the field. Only the (simulated) server rejects it. We feed the rejection
 * directly, with the watermark a real server would compute (it advances the
 * per-socket watermark on reject too, at intake, so a rejected command's own
 * `seq` is always covered — see `ARCHITECTURE.md`'s seq-watermark section). The
 * deterministic version, in preference to a full real-ws ownership-gate round-trip.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { RosterHistory, emptyRoster, type RosterState } from "@lancer-vtt/domain";
import { decode, type Participant, type RosterClientMessage } from "@lancer-vtt/shared";
import { RemoteRosterController, type RosterConnection } from "./roster/remoteRosterController";

const compendium = loadCoreCompendium();
const ALICE = "alice";
const BOB = "bob";
const PILOT = "p1";

function callsignOf(state: RosterState, pilotId: string): string {
  return (state.pilots[pilotId] as { callsign: string }).callsign;
}

describe("RemoteController reject-drain — the lone-rejection gate (client-optimistic-rebase Phase 2, decisions/0105)", () => {
  test("a lone server-rejected command reverts the phantom apply and un-wedges undo/redo, with NO other traffic", () => {
    // The "server": alice already owns a pilot, created directly against the server
    // history (never through bob's client) — this is the pre-existing world state
    // bob's client is welcomed into.
    const server = new RosterHistory(emptyRoster(), compendium);
    const createResult = server.applyCommand(
      { type: "create_pilot", actorId: ALICE, pilotId: PILOT, callsign: "Alice One", name: "Alice", owner: ALICE },
      ALICE,
    );
    expect(createResult.ok).toBe(true);

    const sent: string[] = [];
    const conn: RosterConnection = { send: (d) => void sent.push(d), close: () => {}, token: "t" };
    const client = new RemoteRosterController(compendium, conn);
    const bob: Participant = { id: BOB, name: "bob" };
    client.handle({ type: "roster_welcome", protocol: 1, you: bob, state: server.state } as never);
    expect(callsignOf(client.getSnapshot().state, PILOT)).toBe("Alice One");

    // bob optimistically edits alice's pilot. The pure reducer doesn't gate
    // ownership (only the room's pre-apply `canIssueRoster` check does, server-side)
    // so this applies cleanly and instantly on bob's own client — the phantom.
    const editResult = client.dispatch(
      { type: "set_pilot_text", actorId: BOB, pilotId: PILOT, field: "callsign", value: "Hijacked" },
      BOB,
    );
    expect(editResult.ok).toBe(true);
    expect(callsignOf(client.getSnapshot().state, PILOT)).toBe("Hijacked");

    // THE OBSERVABLE GATE, part 1: undo is DEFERRED while this lone command is
    // unacked — it returns true (the intent is held, not lost) but sends NOTHING.
    const sentBeforeUndo = sent.length;
    expect(client.undo()).toBe(true);
    expect(sent.length).toBe(sentBeforeUndo);

    // The server rejects bob's edit (ownership gate, real deployment) and relays
    // ONLY the reject message — no `roster_change` ever broadcasts for it, and we
    // feed NO other traffic at all. `watermark: 1` is exactly what a real server
    // would send: the socket's per-connection watermark advances on reject too, at
    // intake, so it always covers the just-rejected command's own `seq` (bob's
    // first-ever dispatch on this connection, seq 1).
    client.handle({
      type: "roster_command_rejected",
      reason: "not your pilot",
      category: "permission",
      watermark: 1,
    } as never);

    // (a) THE PHANTOM IS REVERTED — with zero other traffic, local state is back to
    // the last authoritative value, not bob's rejected edit.
    expect(callsignOf(client.getSnapshot().state, PILOT)).toBe("Alice One");

    // (b) THE QUEUE DRAINED AND UNDO UN-WEDGED — the deferred undo from part 1
    // flushes automatically the instant the reject lands (no further caller
    // action): a `roster_undo` reaches the wire right here, driven purely by the
    // reject message's watermark.
    expect(sent.length).toBe(sentBeforeUndo + 1);
    expect(decode<RosterClientMessage>(sent[sent.length - 1]!)).toMatchObject({ type: "roster_undo" });

    // And undo/redo are no longer gated going forward: a FRESH call (the queue is
    // now genuinely empty, nothing pending) sends immediately too.
    const sentBeforeSecondUndo = sent.length;
    expect(client.undo()).toBe(true);
    expect(sent.length).toBe(sentBeforeSecondUndo + 1);
    expect(decode<RosterClientMessage>(sent[sent.length - 1]!)).toMatchObject({ type: "roster_undo" });
  });
});
