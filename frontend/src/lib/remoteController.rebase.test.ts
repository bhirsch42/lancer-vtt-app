/**
 * Client-optimistic rebase — the latency-burst gate.
 *
 * Drives `RemoteRosterController` DIRECTLY — no React input, no real websocket. A
 * second, in-process `RosterHistory` plays the **server**'s role: it applies the
 * same commands the client dispatches, so the "authoritative state"/"watermark"
 * fed back through `handle()` are the exact values a real server would echo, not
 * hand-fabricated JSON.
 *
 * The scenario: type "Ben" into a callsign field at real RTT. Three optimistic
 * `set_pilot_text` dispatches fire back to back (seq N, N+1, N+2); the server's
 * echo of the FIRST keystroke arrives while the other two are still unacked. A
 * pure-LWW reconcile (`this.history.state = c.state; this.publish()`) snaps the
 * controlled view back to "B", clobbering the two still-in-flight keystrokes — the
 * rewind. The rebase (unacked queue, drop `seq <= watermark`, replay the remainder
 * on top of the new authoritative state) is what stops that, and is what this pins.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { RosterHistory, emptyRoster, type RosterState } from "@lancer-vtt/domain";
import { decode, ok, err, CommandError, type Participant, type Result } from "@lancer-vtt/shared";
import { RemoteRosterController, type RosterConnection } from "./roster/remoteRosterController";
import { RemoteController, type RemoteConnection, type RemoteProtocol, type RemoteHistory } from "./remoteController";

const compendium = loadCoreCompendium();
const ACTOR = "alice";
const PILOT = "p1";

function callsignOf(state: RosterState, pilotId: string): string {
  return (state.pilots[pilotId] as { callsign: string }).callsign;
}

describe("RemoteController rebase — the latency-burst gate (fail-first, client-optimistic-rebase Phase 2 core)", () => {
  test("a burst of unacked set_pilot_text commands survives a stale early-echo reconcile — no rewind", () => {
    // The "server": a genuine RosterHistory the test drives in lockstep with the
    // client's dispatches, so every echoed state/watermark below is exactly what a
    // real CommandRoom would compute — never hand-fabricated JSON.
    const server = new RosterHistory(emptyRoster(), compendium);

    const sent: string[] = [];
    const conn: RosterConnection = { send: (d) => void sent.push(d), close: () => {}, token: "t" };
    const client = new RemoteRosterController(compendium, conn);
    const you: Participant = { id: ACTOR, name: ACTOR };
    client.handle({ type: "roster_welcome", protocol: 1, you, state: emptyRoster() } as never);

    // Seed a pilot and let it fully ack first (seq 1) — isolates the burst below to one
    // field, matching the real editor's onChange pattern (one command per keystroke, not
    // per burst).
    expect(
      client.dispatch({ type: "create_pilot", actorId: ACTOR, pilotId: PILOT, callsign: "", name: "", owner: ACTOR }, ACTOR).ok,
    ).toBe(true);
    const createResult = server.applyCommand({ type: "create_pilot", actorId: ACTOR, pilotId: PILOT, callsign: "", name: "", owner: ACTOR }, ACTOR);
    expect(createResult.ok).toBe(true);
    client.handle({ type: "roster_change", state: server.state, events: [], watermark: 1 } as never);
    expect(callsignOf(client.getSnapshot().state, PILOT)).toBe("");

    // The burst: typing "Ben" fires one `set_pilot_text` per keystroke, each
    // carrying the FULL current value (an unbuffered controlled-input
    // `onChange`), seq 2/3/4. All three apply optimistically and
    // are still unacked when we take the snapshot below.
    const snapshots: string[] = [];
    const unsubscribe = client.subscribe(() => {
      snapshots.push(callsignOf(client.getSnapshot().state, PILOT));
    });
    for (const value of ["B", "Be", "Ben"]) {
      const result = client.dispatch({ type: "set_pilot_text", actorId: ACTOR, pilotId: PILOT, field: "callsign", value }, ACTOR);
      expect(result.ok).toBe(true);
    }
    expect(callsignOf(client.getSnapshot().state, PILOT)).toBe("Ben");

    // The "server" only processes the FIRST keystroke (seq 2) so far — its echo is
    // the stale, early one the wire delivers while "Be"/"Ben" (seq 3, 4) are still
    // in flight.
    const firstKeystroke = server.applyCommand(
      { type: "set_pilot_text", actorId: ACTOR, pilotId: PILOT, field: "callsign", value: "B" },
      ACTOR,
    );
    expect(firstKeystroke.ok).toBe(true);
    expect(callsignOf(server.state, PILOT)).toBe("B");

    // Feed the stale echo: state = "B" (only seq 2 processed), watermark = 2 (seq 3
    // and 4 are NOT yet covered). A pure-LWW reconcile would snap straight to "B",
    // discarding "Be"/"Ben" — the defect this project exists to fix.
    client.handle({ type: "roster_change", state: server.state, events: [], watermark: 2 } as never);

    // THE LOAD-BEARING ASSERTION: the burst survives. The published state still
    // reflects all three keystrokes ("Ben"), not the stale first-keystroke echo.
    expect(callsignOf(client.getSnapshot().state, PILOT)).toBe("Ben");

    // No published intermediate snapshot ever rewound past a locally-applied
    // prefix: once "Be"/"Ben" was shown, a shorter value never re-appeared later in
    // the sequence (the stale echo's publish is the very last entry here, and it
    // must be "Ben", not a regression to "B" or "Be").
    const lengths = snapshots.map((s) => s.length);
    for (let i = 1; i < lengths.length; i++) {
      // A same-or-longer run is allowed to plateau, but a genuine rewind (a shorter
      // value appearing STRICTLY after a longer one was already shown) is exactly
      // the bug: assert every subsequent snapshot's length is at least the running
      // max seen so far.
      const runningMax = Math.max(...lengths.slice(0, i));
      expect(lengths[i]!).toBeGreaterThanOrEqual(runningMax);
    }
    expect(snapshots[snapshots.length - 1]).toBe("Ben");

    unsubscribe();

    // Draining the rest (seq 3, 4) leaves a stable "Ben" and an empty unacked queue
    // — proven indirectly via undo/redo's empty-queue gate: once the server catches
    // up, undo/redo stop being deferred (a further reconcile behavior, not asserted
    // in detail here — the queue-drain + gate mechanism has its own coverage in
    // `remoteController`'s other suites).
    const secondKeystroke = server.applyCommand(
      { type: "set_pilot_text", actorId: ACTOR, pilotId: PILOT, field: "callsign", value: "Be" },
      ACTOR,
    );
    expect(secondKeystroke.ok).toBe(true);
    const thirdKeystroke = server.applyCommand(
      { type: "set_pilot_text", actorId: ACTOR, pilotId: PILOT, field: "callsign", value: "Ben" },
      ACTOR,
    );
    expect(thirdKeystroke.ok).toBe(true);
    client.handle({ type: "roster_change", state: server.state, events: [], watermark: 4 } as never);
    expect(callsignOf(client.getSnapshot().state, PILOT)).toBe("Ben");
  });
});

// ── The silent-swallow diagnostic ───────────────────────────────────────────────
//
// `RemoteController` is abstract with exactly one abstract member
// (`notConnectedError`), so a local subclass over a deliberately-throwing
// `RemoteHistory` fake is injectable here with no production seam added — the
// highest architectural point that observes BOTH throw sites (`dispatch` and
// `rebase`) without a browser or a real domain reducer.

type FakeState = { log: string[] };

type FakeCmd =
  | { type: "record"; value: string }
  | { type: "onlyIfEmpty"; value: string }
  | { type: "throw" };

/**
 * A minimal `RemoteHistory` fake whose behaviour is fully controlled by the test:
 * `"record"` always applies; `"onlyIfEmpty"` applies only when the current log is
 * empty (else a plain `err` rejection, NO throw — this is what keeps the
 * `!result.ok` branch distinct from the throw-handling below); `"throw"` always
 * throws, simulating a genuine reducer bug.
 */
class FakeHistory implements RemoteHistory<FakeState, FakeCmd> {
  state: FakeState;
  constructor(state: FakeState) {
    this.state = state;
  }
  applyCommand(command: FakeCmd, actorId: string): Result<unknown, CommandError> {
    if (command.type === "throw") {
      throw new Error(`fake reducer bug (actor ${actorId})`);
    }
    if (command.type === "onlyIfEmpty" && this.state.log.length > 0) {
      return err(new CommandError(`fake: onlyIfEmpty rejected — log not empty`));
    }
    this.state = { log: [...this.state.log, `${actorId}:${command.value}`] };
    return ok({});
  }
}

const FAKE_PROTOCOL: RemoteProtocol = {
  command: "fake_command",
  undo: "fake_undo",
  redo: "fake_redo",
  welcome: "fake_welcome",
  change: "fake_change",
  rejected: "fake_command_rejected",
};

/** The only abstract member — nothing else needs overriding for this seam. */
class TestController extends RemoteController<FakeState, FakeCmd> {
  protected notConnectedError(): string {
    return "fake room not connected";
  }
}

const FAKE_ACTOR = "alice";

function makeFakeController(initialState: FakeState = { log: [] }) {
  const sent: string[] = [];
  const conn: RemoteConnection = { send: (d) => void sent.push(d), close: () => {}, token: "t" };
  const controller = new TestController({
    conn,
    protocol: FAKE_PROTOCOL,
    initial: new FakeHistory(initialState),
    reseed: (state) => new FakeHistory(state),
  });
  return { controller, sent };
}

function welcome(controller: TestController, state: FakeState = { log: [] }) {
  controller.handle({
    type: "fake_welcome",
    protocol: 1,
    you: { id: FAKE_ACTOR, name: FAKE_ACTOR } satisfies Participant,
    state,
  } as never);
}

/** Captures `console.error` calls for the duration of `fn`, then restores it. */
function captureConsoleError<T>(fn: () => T): { result: T; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void calls.push(args);
  try {
    return { result: fn(), calls };
  } finally {
    console.error = original;
  }
}

describe("RemoteController dispatch — the silent-swallow diagnostic, site 1 (masking-display-only Phase 1)", () => {
  test("a throwing optimistic apply still reaches send with its seq, and dispatch returns ok (fail-open)", () => {
    const { controller, sent } = makeFakeController();
    welcome(controller);

    const { result, calls } = captureConsoleError(() => controller.dispatch({ type: "throw" }, FAKE_ACTOR));

    // THE LOAD-BEARING ASSERTION: the command still went out, carrying a seq. An
    // unhandled throw propagates out of `dispatch` and `send` is never reached at all
    // (`sent` would stay empty).
    expect(sent.length).toBe(1);
    const frame = decode<{ type: string; command: FakeCmd; seq: number }>(sent[0]!);
    expect(frame).toMatchObject({ type: "fake_command", seq: 1, command: { type: "throw" } });

    // From the caller's view the command WAS sent — `err` would surface a
    // rejection for a command that in fact succeeded.
    expect(result.ok).toBe(true);

    // The diagnostic fired, naming the command's type and carrying the error.
    expect(calls.length).toBeGreaterThan(0);
    const [message, err_] = calls[0]!;
    expect(String(message)).toContain("throw");
    expect(err_).toBeInstanceOf(Error);
  });

  test("a plain reducer rejection (not a throw) stays unsent, distinct from the fail-open throw path", () => {
    const { controller, sent } = makeFakeController({ log: ["someone:already"] });
    welcome(controller, { log: ["someone:already"] });

    const result = controller.dispatch({ type: "onlyIfEmpty", value: "x" }, FAKE_ACTOR);

    // An EXPECTED rejection — surfaced as `err`, never sent, never
    // enqueued. Must not collapse into the throw path's fail-open behaviour.
    expect(result.ok).toBe(false);
    expect(sent.length).toBe(0);
  });
});

describe("RemoteController rebase — the silent-swallow diagnostic, site 2, the worse one (masking-display-only Phase 1)", () => {
  test("a throwing rebase replay drops that entry, keeps the surviving others, and still reconciles (assigns history + publishes)", () => {
    const { controller, sent } = makeFakeController();
    welcome(controller);

    // Three commands dispatched back to back; the middle one is a deliberate
    // reducer bug. Per site 1, it still sends (fail-open) and is still enqueued
    // onto the unacked queue — every SENT command belongs there.
    expect(controller.dispatch({ type: "record", value: "one" }, FAKE_ACTOR).ok).toBe(true);
    captureConsoleError(() => controller.dispatch({ type: "throw" }, FAKE_ACTOR));
    expect(controller.dispatch({ type: "record", value: "two" }, FAKE_ACTOR).ok).toBe(true);
    expect(sent.length).toBe(3);

    const published: FakeState[] = [];
    const unsubscribe = controller.subscribe(() => published.push(controller.getSnapshot().state));

    // Reconcile: nothing acked yet (watermark 0), so all THREE unacked entries
    // survive the seq filter and are replayed, in order, against a freshly
    // reseeded authoritative state — this is what makes "keeps the rest"
    // non-vacuous: there are two genuine survivors either side of the throw.
    controller.handle({ type: "fake_change", state: { log: [] }, watermark: 0, events: [] } as never);

    // THE LOAD-BEARING ASSERTION: the throwing entry (seq 2) is dropped; the two
    // `record` entries (seq 1, seq 3) survive the rebase and land, in order, in
    // the rebuilt history.
    expect(controller.getSnapshot().state.log).toEqual([`${FAKE_ACTOR}:one`, `${FAKE_ACTOR}:two`]);

    // `history` was reassigned and `publish()` ran (the caller's `handle`, exactly
    // as the pre-existing `!result.ok` drop path does) — a subscriber fired and
    // the published snapshot reflects the rebuilt state, not stale pre-reconcile
    // data. Pre-fix, a throw here would abort the loop before either the
    // reassignment or the caller's `publish()`, so the client would freeze on the
    // OLD snapshot with zero listener notification.
    expect(published.length).toBeGreaterThan(0);
    expect(published[published.length - 1]!.log).toEqual([`${FAKE_ACTOR}:one`, `${FAKE_ACTOR}:two`]);
    unsubscribe();
  });

  test("a plain (non-throwing) failed replay during rebase still drops via the pre-existing !result.ok branch, distinct from a thrown one", () => {
    const { controller } = makeFakeController();
    welcome(controller);

    // Dispatched while local state is empty — `onlyIfEmpty` applies cleanly and
    // is enqueued; a sibling `record` is enqueued right after it.
    expect(controller.dispatch({ type: "onlyIfEmpty", value: "first" }, FAKE_ACTOR).ok).toBe(true);
    expect(controller.dispatch({ type: "record", value: "other" }, FAKE_ACTOR).ok).toBe(true);

    // Reconcile onto an authoritative state that is NOT empty (some other actor's
    // command landed first, server-side) — the `onlyIfEmpty` replay now returns a
    // plain `err` (NO throw), which must still hit the untouched `!result.ok` arm
    // one line above the new try/catch, not the throw-handling this project adds.
    controller.handle({ type: "fake_change", state: { log: ["bob:already"] }, watermark: 0, events: [] } as never);

    // The `onlyIfEmpty` entry is dropped (rejected, not thrown); the plain
    // `record` entry survives and applies on top of the new authoritative state.
    expect(controller.getSnapshot().state.log).toEqual(["bob:already", `${FAKE_ACTOR}:other`]);
  });
});
