/**
 * Unit tests for {@link BrowserMatchHandle} — driven against a
 * **fake `RemoteConnection`** so they are synchronous and transport-free, mirroring
 * `remoteEncounterController.test.ts`'s own precedent (`fakeConn`/`welcome` helpers, copied
 * here rather than imported to keep this file's fixtures self-contained and independently
 * readable — the two files' `welcome` shapes are already byte-identical by construction).
 *
 * The load-bearing property every "resolves on ITS OWN…" test proves: an unrelated broadcast
 * that lands on the SAME connection (someone else's concurrent traffic — the real risk a
 * long-lived, shared connection faces that a fresh-per-submission CLI round trip never does)
 * must NOT satisfy the await. Each test drives the fake connection through an unrelated message
 * FIRST, asserts the handle is still pending, THEN drives the real, correlated one and asserts
 * it resolves — a test that only ever sent the correlated message would pass even if `submit()`
 * naively resolved on "the next broadcast," so the unrelated message is the discriminating part.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { moveCheckpointPromptId, OVERWATCH_CHECKPOINT_ID, OVERWATCH_TAKE_OPTION } from "@lancer-vtt/rules";
import {
  decode,
  unwrap,
  type EncounterClientMessage,
  type EncounterWelcomeMessage,
  type Participant,
  type PromptRequest,
  type RequestAttack,
  type RequestMove,
} from "@lancer-vtt/shared";
import type { MatchHandle, MatchObservation, MatchOp } from "@lancer-vtt/ai";
import { RemoteEncounterController, type EncounterConnection } from "./remoteEncounterController";
import { BrowserMatchHandle, SUBMIT_TIMEOUT_MS, browserPromptPolicy, isOwnControlledPrompt } from "./browserMatchHandle";

function mech(id: string, name: string, maxHp = 10): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp: maxHp, heat: 0 },
    statuses: [],
  };
}

/** A fake connection that records everything sent (decoded) and never opens a real socket — `remoteEncounterController.test.ts`'s own `fakeConn` precedent. */
function fakeConn(): { conn: EncounterConnection; sent: EncounterClientMessage[] } {
  const sent: EncounterClientMessage[] = [];
  return {
    sent,
    conn: {
      send: (data) => sent.push(decode<EncounterClientMessage>(data)),
      close: () => {},
      token: "test-token",
    },
  };
}

const YOU: Participant = { id: "actor-1", name: "Tester" };

function welcome(state: EncounterState, encounterId = "enc-1"): EncounterWelcomeMessage {
  return {
    type: "encounter_welcome",
    protocol: 1,
    you: YOU,
    encounterId,
    state,
    packs: [{ id: "core", version: "1" }],
  };
}

/** Flush the microtask queue a few times — enough for a chain of `await`s inside `submit()`'s internals to settle without a real timer. */
async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

function connectedController(): { c: RemoteEncounterController; sent: EncounterClientMessage[] } {
  const { conn, sent } = fakeConn();
  const c = new RemoteEncounterController("enc-1", conn);
  c.handle(welcome(emptyEncounter("enc-1", "Fight")));
  sent.length = 0;
  return { c, sent };
}

describe("BrowserMatchHandle — command submission (the true seq/watermark correlation)", () => {
  test("submit resolves on the reconcile carrying ITS OWN seq — not an earlier/unrelated broadcast on the same connection", async () => {
    const { c } = connectedController();
    const handle = new BrowserMatchHandle(c);

    let resolved = false;
    const promise = handle
      .submit({ kind: "command", command: { type: "end_round", actorId: "actor-1" } })
      .then((obs) => {
        resolved = true;
        return obs;
      });
    await flush();
    expect(resolved).toBe(false); // sent, but the server hasn't echoed our seq back yet.

    // An UNRELATED broadcast lands on this SAME connection (another participant's command
    // applied elsewhere in the room) — watermark is per-socket, so THIS
    // socket's own watermark is untouched by someone else's traffic; it must stay 0, below
    // our seq (1), and must NOT satisfy the await.
    c.handle({ type: "encounter_change", watermark: 0, state: emptyEncounter("enc-1", "Fight"), events: [] });
    await flush();
    expect(resolved).toBe(false);

    // The REAL settlement of OUR OWN command — this connection's first-ever seq is 1, and the
    // server echoes watermark 1 once it's processed.
    c.handle({ type: "encounter_change", watermark: 1, state: emptyEncounter("enc-1", "Fight"), events: [] });
    const obs = await promise;
    expect(resolved).toBe(true);
    expect(obs.rejection).toBeNull();
    expect(obs.prompt).toBeNull();
    expect(obs.resolutionSteps).toEqual([]);
  });

  test("a command rejected server-side is surfaced as a rejection once ITS OWN watermark lands, not an earlier unrelated one", async () => {
    const { c } = connectedController();
    const handle = new BrowserMatchHandle(c);

    let resolved = false;
    const promise = handle
      .submit({ kind: "command", command: { type: "end_round", actorId: "actor-1" } })
      .then((obs) => {
        resolved = true;
        return obs;
      });
    await flush();
    expect(resolved).toBe(false);

    // An unrelated rejection lands FIRST, at a watermark below ours — must not resolve us.
    c.handle({ type: "encounter_command_rejected", watermark: 0, reason: "someone else's problem", category: "permission" });
    await flush();
    expect(resolved).toBe(false);

    // OUR rejection, at our own seq's watermark.
    c.handle({ type: "encounter_command_rejected", watermark: 1, reason: "out of turn", category: "economy" });
    const obs = await promise;
    expect(resolved).toBe(true);
    expect(obs.rejection).toEqual({ reason: "out of turn", category: "economy" });
  });

  test("a command that fails the LOCAL reducer check (never sent) surfaces its rejection immediately, no wait", async () => {
    const { c, sent } = connectedController();
    const handle = new BrowserMatchHandle(c);
    // `end_turn` for a combatant that doesn't exist/isn't acting is a genuine local reducer
    // reject — mirrors `WsMatchHandle`'s own "never infer, always read the field" discipline.
    const obs = await handle.submit({ kind: "command", command: { type: "end_turn", actorId: "actor-1", combatantId: "ghost" } });
    expect(obs.rejection).not.toBeNull();
    expect(sent).toEqual([]); // never sent — the local check caught it before the wire.
  });
});

describe("BrowserMatchHandle — end_turn command submission (rerouted onto request_end_turn, decisions/0164 D2)", () => {
  /** A single mid-turn mech — the LOCAL dry-run precondition a legal `end_turn` needs. */
  function activeMechState(): EncounterState {
    let s = emptyEncounter("enc-1", "Fight");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("m1", "Mover") })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "actor-1", combatantId: "m1" })).state;
    return s;
  }

  test("a clean end_turn is SENT as the intent, not the raw command, and settles once the active actor genuinely changes — not on an unrelated broadcast, and not instantly off a stale watermark", async () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(activeMechState()));
    sent.length = 0;
    const handle = new BrowserMatchHandle(c);

    let resolved = false;
    const promise = handle
      .submit({ kind: "command", command: { type: "end_turn", actorId: "actor-1", combatantId: "m1" } })
      .then((obs) => {
        resolved = true;
        return obs;
      });
    await flush();
    // Sent as an INTENT — the whole point of `RemoteEncounterController.dispatch`'s reroute.
    expect(sent).toEqual([{ type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "m1" } }]);
    // If `submitCommand`'s ordinary seq/watermark wait had run unmodified here, `watermark >= 0`
    // would already be true (no seq was ever stamped) and this would read `true` before the
    // server has said anything at all — the exact bug this reroute exists to avoid.
    expect(resolved).toBe(false);

    // An unrelated broadcast where "m1" is STILL the active actor (someone else's concurrent
    // traffic, or a sibling echo) must not satisfy the wait.
    c.handle({ type: "encounter_change", watermark: 0, state: activeMechState(), events: [] });
    await flush();
    expect(resolved).toBe(false);

    // The genuine settlement: the broadcast state no longer has "m1" active (its own end_turn
    // applied cleanly, through the REAL reducer — never hand-rolled).
    const ended = unwrap(applyEncounter(activeMechState(), { type: "end_turn", actorId: "actor-1", combatantId: "m1" })).state;
    c.handle({ type: "encounter_change", watermark: 0, state: ended, events: [] });
    const obs = await promise;
    expect(resolved).toBe(true);
    expect(obs.rejection).toBeNull();
    expect(obs.prompt).toBeNull();
  });

  test("an end_turn that halts for a hazard prompt surfaces the prompt — never a spurious settle off the active-actor check", async () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(activeMechState()));
    const handle = new BrowserMatchHandle(c);

    let resolved = false;
    const promise = handle
      .submit({ kind: "command", command: { type: "end_turn", actorId: "actor-1", combatantId: "m1" } })
      .then((obs) => {
        resolved = true;
        return obs;
      });
    await flush();
    expect(resolved).toBe(false);

    // The halted plan applies NOTHING — "m1" stays the active actor while the prompt is
    // outstanding, so the active-actor check alone would never settle this (by design).
    const prompt: PromptRequest = {
      who: "m1",
      promptId: "structure:m1",
      prompt: "Structure damage — pick a system to destroy",
      options: [{ id: "system:0", label: "System A" }],
      intent: { type: "request_end_turn", combatantId: "m1" },
    };
    c.handle({ type: "encounter_prompt", prompt });
    const obs = await promise;
    expect(resolved).toBe(true);
    expect(obs.prompt).toEqual(prompt);
    expect(obs.rejection).toBeNull();
  });
});

describe("BrowserMatchHandle — intent submission (attribution/content correlation, no wire seq)", () => {
  test("an attack intent resolves on the resolution whose to-hit step names ITS OWN attacking combatant — not an unrelated resolution for a DIFFERENT attacker, even one sharing the SAME issuing actorId", async () => {
    const { c } = connectedController();
    const handle = new BrowserMatchHandle(c);

    let resolved = false;
    const promise = handle
      .submit({ kind: "intent", intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 } })
      .then((obs) => {
        resolved = true;
        return obs;
      });
    await flush();
    expect(resolved).toBe(false);

    // Someone ELSE's concurrent attack resolves first — a fresh resolution log entry whose
    // to-hit step names a DIFFERENT attacking combatant ("C", not our "A"). `resolution.actorId`
    // is the ISSUING SLOT (`resolutionAttribution`, `encounterRoom.ts`) — deliberately the SAME
    // "actor-1" as our own submission below (one GM-authenticated handle can drive many GM-owned
    // combatants), proving the discrimination genuinely comes from the to-hit step's `attacker`,
    // not the (here identical, and so USELESS for discrimination) actorId. Must not satisfy the await.
    c.handle({
      type: "encounter_change",
      watermark: 0,
      state: emptyEncounter("enc-1", "Fight"),
      events: [],
      resolution: {
        id: "r-hit",
        steps: [
          { op: "to_hit", attacker: "C", target: "D", d20: 15, accuracy: 0, bonus: 0, total: 15, vs: "evasion", defense: 8, result: "hit" },
          { op: "hp_delta", target: "D", delta: -3 },
        ],
        kind: "attack",
        actorId: "actor-1",
      },
    });
    await flush();
    expect(resolved).toBe(false);

    // OUR attack's own resolution lands — its to-hit step names "A" as the attacker.
    c.handle({
      type: "encounter_change",
      watermark: 0,
      state: emptyEncounter("enc-1", "Fight"),
      events: [],
      resolution: {
        id: "r-hit",
        steps: [
          { op: "to_hit", attacker: "A", target: "B", d20: 18, accuracy: 0, bonus: 0, total: 18, vs: "evasion", defense: 8, result: "hit" },
          { op: "hp_delta", target: "B", delta: -6 },
        ],
        kind: "attack",
        actorId: "actor-1",
      },
    });
    const obs = await promise;
    expect(resolved).toBe(true);
    expect(obs.rejection).toBeNull();
    expect(obs.prompt).toBeNull();
    expect(obs.resolutionSteps).toEqual([
      { op: "to_hit", attacker: "A", target: "B", d20: 18, accuracy: 0, bonus: 0, total: 18, vs: "evasion", defense: 8, result: "hit" },
      { op: "hp_delta", target: "B", delta: -6 },
    ]);
  });

  test("an attack intent whose resolution steps carry NO to-hit record (an unrecognized/degenerate shape) never satisfies the wait — falls through to the timeout, doesn't resolve on a guess", async () => {
    const { c } = connectedController();
    const handle = new BrowserMatchHandle(c);
    const promise = handle.submit({ kind: "intent", intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 } });
    let resolved = false;
    void promise.then(() => {
      resolved = true;
    });
    await flush();
    // A resolution with no to_hit/miss_chance step at all (`resolutionAttacker` returns `null`,
    // never coincidentally equal to a real combatant id) must not satisfy the await.
    c.handle({
      type: "encounter_change",
      watermark: 0,
      state: emptyEncounter("enc-1", "Fight"),
      events: [],
      resolution: { id: "r-burn", steps: [{ op: "hp_delta", target: "B", delta: -1 }], kind: "burn_tick", actorId: "actor-1" },
    });
    await flush();
    expect(resolved).toBe(false);
  });

  test("a move intent (no resolution rider) resolves once the state shows the mover at ITS OWN intended destination — not an unrelated combatant's move", async () => {
    const { c } = connectedController();
    const handle = new BrowserMatchHandle(c);

    let resolved = false;
    const to = { grid: "square" as const, x: 3, y: 3 };
    const promise = handle
      .submit({ kind: "intent", intent: { type: "request_move", combatantId: "A", to } })
      .then((obs) => {
        resolved = true;
        return obs;
      });
    await flush();
    expect(resolved).toBe(false);

    // An unrelated combatant ("Z") moves — a plain encounter_change with no attribution and no
    // effect on "A"'s own position. Must not satisfy the await.
    const unrelated = emptyEncounter("enc-1", "Fight");
    unrelated.combatants["A"] = { ...mech("A", "Alpha"), pos: { grid: "square", x: 0, y: 0 } };
    unrelated.combatants["Z"] = { ...mech("Z", "Zulu"), pos: { grid: "square", x: 9, y: 9 } };
    c.handle({ type: "encounter_change", watermark: 0, state: unrelated, events: [] });
    await flush();
    expect(resolved).toBe(false);

    // OUR mover ("A") now sits at the intended destination.
    const settled = emptyEncounter("enc-1", "Fight");
    settled.combatants["A"] = { ...mech("A", "Alpha"), pos: to };
    settled.combatants["Z"] = { ...mech("Z", "Zulu"), pos: { grid: "square", x: 9, y: 9 } };
    c.handle({ type: "encounter_change", watermark: 0, state: settled, events: [] });
    const obs = await promise;
    expect(resolved).toBe(true);
    expect(obs.rejection).toBeNull();
    expect(obs.prompt).toBeNull();
    expect(obs.state.combatants["A"]?.pos).toEqual(to);
  });

  test("an intent rejected server-side is surfaced as a rejection (per-socket-exclusive — a rejection can never be about someone else's submission)", async () => {
    const { c } = connectedController();
    const handle = new BrowserMatchHandle(c);
    const promise = handle.submit({ kind: "intent", intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 } });
    await flush();
    c.handle({ type: "encounter_command_rejected", watermark: 0, reason: "no line of sight", category: "range" });
    const obs = await promise;
    expect(obs.rejection).toEqual({ reason: "no line of sight", category: "range" });
  });

  test("an intent that raises a prompt surfaces it as an observation (a fresh promptId, not a stale pre-existing one)", async () => {
    const { c } = connectedController();
    const handle = new BrowserMatchHandle(c);
    const promise = handle.submit({ kind: "intent", intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 } });
    await flush();
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "B",
        promptId: "brace:B",
        prompt: "Brace?",
        options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 },
        whoSlotIds: ["player-1"],
      },
    });
    const obs = await promise;
    expect(obs.prompt?.promptId).toBe("brace:B");
    expect(obs.rejection).toBeNull();
  });
});

describe("BrowserMatchHandle — waitUntil's bounded timeout (a correlation signal that never arrives)", () => {
  test("a submission whose correlation signal never arrives resolves as a timeout rejection, never hangs, and tears down its subscription (not a leaked listener)", async () => {
    const { c } = connectedController();
    const handle = new BrowserMatchHandle(c);

    // Wrap `subscribe` so we can count how many times ITS OWN returned `unsubscribe` gets
    // called — the discriminating proof that the timeout path tears the subscription down,
    // not just that the returned promise eventually settles.
    const realSubscribe = c.subscribe.bind(c);
    let unsubscribeCalls = 0;
    c.subscribe = (listener: () => void) => {
      const unsub = realSubscribe(listener);
      return () => {
        unsubscribeCalls++;
        unsub();
      };
    };

    // Intercept the timer so the test doesn't burn the real 15s budget — capture the scheduled
    // callback instead of letting a real clock fire it. A mutable object (not bare `let`s) —
    // TS's control-flow narrowing otherwise pins a closure-only-assigned `let` to its initial
    // literal at every later read, which fights the intentional reassignment here.
    const originalSetTimeout = globalThis.setTimeout;
    const captured: { callback: (() => void) | null; delay: number | null } = { callback: null, delay: null };
    globalThis.setTimeout = ((cb: () => void, delay?: number) => {
      captured.callback = cb;
      captured.delay = delay ?? null;
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;

    try {
      // Nobody ever drives the fake connection for this submission — the attack's correlation
      // signal (a fresh resolution attributed to "A") never arrives, mirroring a dropped
      // broadcast / an unrecognized future shape, not any scripted failure.
      const promise = handle.submit({
        kind: "intent",
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 },
      });
      await flush();
      expect(captured.callback).not.toBeNull();
      expect(captured.delay).toBe(SUBMIT_TIMEOUT_MS); // the grounded budget, not an ad hoc number
      expect(unsubscribeCalls).toBe(0); // still pending — subscription still live

      // The budget expires.
      captured.callback!();
      const obs = await promise;

      expect(obs.rejection).not.toBeNull();
      expect(obs.rejection?.category).toBe("timeout");
      expect(obs.rejection?.reason).toContain(`${SUBMIT_TIMEOUT_MS}ms`);
      expect(obs.prompt).toBeNull();
      expect(obs.resolutionSteps).toEqual([]);
      expect(unsubscribeCalls).toBe(1); // torn down exactly once, on the timeout path

      // A LATE broadcast landing after the timeout must not throw or do anything surprising —
      // proves the listener is genuinely gone, not merely logically ignored.
      expect(() =>
        c.handle({
          type: "encounter_change",
          watermark: 0,
          state: emptyEncounter("enc-1", "Fight"),
          events: [],
          resolution: { id: "r-atk", steps: [{ op: "hp_delta", target: "B", delta: -6 }], kind: "attack", actorId: "A" },
        }),
      ).not.toThrow();
      expect(unsubscribeCalls).toBe(1); // no second unsubscribe — nothing left to tear down
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
  });

  test("a settled correlation signal still resolves normally when it arrives well within budget (the timeout machinery doesn't interfere with the happy path)", async () => {
    const { c } = connectedController();
    const handle = new BrowserMatchHandle(c);
    const promise = handle.submit({ kind: "command", command: { type: "end_round", actorId: "actor-1" } });
    await flush();
    c.handle({ type: "encounter_change", watermark: 1, state: emptyEncounter("enc-1", "Fight"), events: [] });
    const obs = await promise;
    expect(obs.rejection).toBeNull();
  });
});

describe("BrowserMatchHandle — getState / actorId", () => {
  test("getState reads the current authoritative snapshot; actorId mirrors the controller's bound identity", async () => {
    const { c } = connectedController();
    const handle = new BrowserMatchHandle(c);
    expect(handle.actorId).toBe("actor-1");
    const state = await handle.getState();
    expect(state).toBe(c.getSnapshot().state);
  });

  test("actorId throws before the controller has connected (no bound identity yet)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    const handle = new BrowserMatchHandle(c);
    expect(() => handle.actorId).toThrow();
  });
});

describe("isOwnControlledPrompt (decisions/0114 §3's own-vs-cross-actor gate)", () => {
  test("owns a decider with no controller slot (a bare NPC — GM-controlled by default)", () => {
    expect(isOwnControlledPrompt({ whoSlotIds: undefined }, "gm-1")).toBe(true);
  });

  test("owns a decider whose controller slot IS the driving actor", () => {
    expect(isOwnControlledPrompt({ whoSlotIds: ["gm-1"] }, "gm-1")).toBe(true);
  });

  test("does NOT own a decider controlled by a different human", () => {
    expect(isOwnControlledPrompt({ whoSlotIds: ["player-1"] }, "gm-1")).toBe(false);
  });
});

/** A scripted fake `MatchHandle` — `packages/ai/src/promptPolicy.test.ts`'s own `ScriptedHandle` precedent, reproduced here (not imported — that file lives in a different package and this is a small, self-contained fixture) so `browserPromptPolicy` can be driven without any real transport. */
class ScriptedHandle implements MatchHandle {
  readonly actorId: string;
  readonly submissions: MatchOp[] = [];
  constructor(actorId: string, private readonly state: EncounterState, private readonly responses: MatchObservation[]) {
    this.actorId = actorId;
  }
  async getState(): Promise<EncounterState> {
    return this.state;
  }
  async submit(op: MatchOp): Promise<MatchObservation> {
    const i = this.submissions.length;
    this.submissions.push(op);
    return this.responses[i] ?? { state: this.state, resolutionSteps: [], prompt: null, rejection: null };
  }
}

describe("browserPromptPolicy — the narrower own-vs-cross-actor gate over decidePromptAnswer (decisions/0114 §3)", () => {
  const attackIntent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "rifle", accuracy: 0 };
  function bracePrompt(whoSlotId: string | undefined): PromptRequest {
    return {
      who: "def",
      promptId: "brace:def",
      prompt: "Brace?",
      options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
      incomingDamage: { type: "kinetic", rolled: 10, ifDeclined: 10, ifReacted: 5 },
      intent: attackIntent,
      whoSlotIds: whoSlotId === undefined ? undefined : [whoSlotId],
    };
  }

  test("answers an own-controlled prompt (whoSlotId absent — a bare NPC decider) by composing decidePromptAnswer, exactly like the shipped answerPrompt would", async () => {
    const state = emptyEncounter("enc", "Arena");
    const prompt = bracePrompt(undefined);
    const observation: MatchObservation = { state, resolutionSteps: [], prompt, rejection: null };
    const handle = new ScriptedHandle("gm", state, [{ state, resolutionSteps: [], prompt: null, rejection: null }]);

    const outcome = await browserPromptPolicy({ handle, observation });

    expect(outcome.kind).toBe("resolved");
    expect(handle.submissions.length).toBe(1);
    const sent = handle.submissions[0]!;
    expect(sent.kind).toBe("intent");
    if (sent.kind !== "intent") throw new Error("unreachable");
    // ifReacted (5) < ifDeclined (10) — decideInterceptionOffer takes the reaction, same
    // decision the shipped CLI-facing `answerPrompt` would reach (never re-derived here).
    expect(sent.intent).toEqual({ ...attackIntent, choices: { "brace:def": "brace" } });
  });

  test("answers an own-controlled prompt whose whoSlotId IS the driving actor (an NPC-side decider the GM literally owns)", async () => {
    const state = emptyEncounter("enc", "Arena");
    const prompt = bracePrompt("gm");
    const observation: MatchObservation = { state, resolutionSteps: [], prompt, rejection: null };
    const handle = new ScriptedHandle("gm", state, [{ state, resolutionSteps: [], prompt: null, rejection: null }]);

    const outcome = await browserPromptPolicy({ handle, observation });

    expect(outcome.kind).toBe("resolved");
    expect(handle.submissions.length).toBe(1);
  });

  test("HALTS on a foreign whoSlotId (a different human's decision) — zero submissions, never guesses, never answers on the human's behalf", async () => {
    const state = emptyEncounter("enc", "Arena");
    const prompt = bracePrompt("player-1");
    const observation: MatchObservation = { state, resolutionSteps: [], prompt, rejection: null };
    const handle = new ScriptedHandle("gm", state, []);

    const outcome = await browserPromptPolicy({ handle, observation });

    expect(outcome).toEqual({ kind: "unhandled", prompt });
    expect(handle.submissions.length).toBe(0);
  });

  const RIFLE: WeaponProfile = {
    id: "rifle",
    name: "Rifle",
    damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
    range: [{ kind: "range", val: 10 }],
    ap: false,
    overkill: false,
    reliable: 0,
  };

  function overwatchArena(): EncounterState {
    let s = emptyEncounter("enc", "Arena");
    const watcher: Combatant = {
      id: "watcher",
      kind: "npc",
      name: "watcher",
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "npc", weapons: [RIFLE] },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos: squareCell(1, 0),
    };
    const mover: Combatant = {
      id: "mover",
      kind: "mech",
      name: "mover",
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos: squareCell(0, 0),
    };
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: watcher })).state;
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mover })).state;
    return s;
  }

  test("a checkpoint-take's sibling attack raising a FURTHER prompt is re-gated INDEPENDENTLY — a foreign sibling prompt halts the WHOLE chain even though the checkpoint prompt itself was own-controlled (unlike the shipped answerPrompt, which would answer it unconditionally)", async () => {
    // Mirrors `packages/ai/src/promptPolicy.test.ts`'s own real "Overwatch checkpoint take"
    // fixture (a watcher takes iff EV-positive over a real rifle) — the checkpoint prompt's OWN
    // decider (the watcher, `whoSlotId` absent — a bare NPC) is own-controlled, so
    // `decidePromptAnswer` genuinely returns `checkpoint-take` here (never mocked/re-derived).
    // The sibling attack that "take" fires provokes the MOVER's own Brace decision — and the
    // mover belongs to a DIFFERENT human (`whoSlotIds: ["player-1"]`) — so the chain must halt at
    // that sibling prompt, never reach the move re-submit.
    const state = overwatchArena();
    const promptId = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "watcher");
    const moveIntent: RequestMove = { type: "request_move", combatantId: "mover", to: squareCell(3, 0) };
    const checkpointPrompt: PromptRequest = {
      who: "watcher",
      promptId,
      prompt: "take the shot?",
      options: [{ id: OVERWATCH_TAKE_OPTION, label: "Take" }, { id: "decline", label: "Decline" }],
      intent: moveIntent,
      whoSlotIds: undefined,
    };
    const siblingBracePrompt: PromptRequest = {
      who: "mover",
      promptId: "brace:mover",
      prompt: "Brace?",
      options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
      incomingDamage: { type: "kinetic", rolled: 8, ifDeclined: 8, ifReacted: 3 },
      intent: { type: "request_attack", attacker: "watcher", target: { kind: "unit", id: "mover" }, accuracy: 0, reaction: true },
      whoSlotIds: ["player-1"],
    };
    const observation: MatchObservation = { state, resolutionSteps: [], prompt: checkpointPrompt, rejection: null };
    // Scripted responses: submission 1 (the sibling attack) halts on the mover's OWN Brace
    // prompt instead of resolving clean — this is what a real Brace-eligible defender would do.
    const handle = new ScriptedHandle("gm", state, [{ state, resolutionSteps: [], prompt: siblingBracePrompt, rejection: null }]);

    const outcome = await browserPromptPolicy({ handle, observation });

    // Exactly ONE submission (the sibling attack) — the move re-submit with the recorded "take"
    // answer never happens, because the sibling's OWN prompt is foreign and halts the chain.
    expect(handle.submissions.length).toBe(1);
    const sent = handle.submissions[0]!;
    expect(sent.kind).toBe("intent");
    if (sent.kind !== "intent" || sent.intent.type !== "request_attack") throw new Error("unreachable");
    expect(sent.intent.attacker).toBe("watcher");
    expect(sent.intent.reaction).toBe(true);
    // The whole chain halts at the SIBLING's prompt, not the original checkpoint prompt — proving
    // the re-gate runs on EVERY prompt in the chain, not just the entry one.
    expect(outcome).toEqual({ kind: "unhandled", prompt: siblingBracePrompt });
  });
});
