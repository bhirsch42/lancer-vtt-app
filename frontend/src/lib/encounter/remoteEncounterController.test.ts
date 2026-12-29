/**
 * Unit tests for {@link RemoteEncounterController} — the optimistic-apply +
 * last-write-wins reconcile logic, driven against a **fake connection** so they
 * are synchronous and transport-free. The real-ws round-trip lives in
 * `remoteEncounter.integration.test.ts`.
 *
 * We assert the three load-bearing behaviours:
 *   - the controller sends the explicit `encounter_join` handshake on `sendJoin`
 *     (NOT join-on-open — the per-room seam) and is not `connected` until welcome;
 *   - a `dispatch` applies optimistically (local state changes before any
 *     reconcile) AND emits an `encounter_command` on the wire;
 *   - an `encounter_change` snaps local state to the server's authoritative state
 *     (LWW) — even when it disagrees with the optimistic apply.
 */
import { describe, expect, test } from "bun:test";
import {
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  decode,
  type EncounterClientMessage,
  type EncounterWelcomeMessage,
  type Participant,
} from "@lancer-vtt/shared";
import type { MoveCheckpointConsumer } from "@lancer-vtt/rules";
import {
  RemoteEncounterController,
  predictsMoveHalt,
  type EncounterConnection,
} from "./remoteEncounterController";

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

/** A fake connection that records everything sent (decoded) and never opens a real socket. */
function fakeConn(): { conn: EncounterConnection; sent: EncounterClientMessage[] } {
  const sent: EncounterClientMessage[] = [];
  return {
    sent,
    conn: {
      send: (data) => sent.push(decode<EncounterClientMessage>(data)),
      close: () => {},
      // The connection carries the identity token (roster-slot-identity, Decision 0016).
      token: "test-token",
    },
  };
}

const YOU: Participant = { id: "actor-1", name: "Tester" };

/** A `welcome` message seeding the controller with `state` and our identity. */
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

describe("RemoteEncounterController — handshake", () => {
  test("sendJoin emits encounter_join with the encounterId; not connected until welcome", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);

    expect(c.connected).toBe(false);
    expect(c.actorId).toBeNull();

    c.sendJoin();
    expect(sent).toEqual([{ type: "encounter_join", encounterId: "enc-1", token: "test-token" }]);
    // Still not connected — the join is sent, but the welcome hasn't arrived.
    expect(c.connected).toBe(false);

    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    expect(c.connected).toBe(true);
    expect(c.actorId).toBe("actor-1");
    expect(c.joinedEncounterId).toBe("enc-1");
  });
});

describe("RemoteEncounterController — optimistic apply", () => {
  test("dispatch applies locally AND sends encounter_command", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0; // drop the implicit nothing-so-far; we only opened via handle here

    const ever = mech("c1", "Everest", 10);
    expect(c.dispatch({ type: "add_combatant", actorId: YOU.id, combatant: ever })).toEqual({
      ok: true,
      value: undefined,
    });
    // Optimistic: local state already has the combatant, before any reconcile.
    expect(c.getSnapshot().state.combatants["c1"]?.name).toBe("Everest");
    // And the raw command went on the wire — identity is server-authoritative (Decision
    // 0016): no `actorId` envelope field. The optimistic apply still stamps the command's
    // own `actorId` under our verified id (`you.id`), but the controller adds none.
    expect(sent).toEqual([
      { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: "actor-1", combatant: ever } },
    ]);
  });

  test("a locally-rejected command is surfaced and NOT sent", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;

    // set_hp on an unknown combatant — the reducer rejects (bounds/sanity).
    const res = c.dispatch({ type: "set_hp", actorId: YOU.id, combatantId: "nope", hp: 5 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.length).toBeGreaterThan(0);
    // Nothing went on the wire — the server would reject identically.
    expect(sent).toEqual([]);
  });

  test("dispatch before connected is a no-op rejection", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    const res = c.dispatch({ type: "add_combatant", actorId: "x", combatant: mech("c1", "X") });
    expect(res.ok).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("RemoteEncounterController — LWW reconcile", () => {
  test("encounter_change snaps local state to the server's authoritative state", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));

    // Optimistically add c1 at hp 10.
    c.dispatch({ type: "add_combatant", actorId: YOU.id, combatant: mech("c1", "Everest", 10) });
    expect(c.getSnapshot().state.combatants["c1"]?.current.hp).toBe(10);

    // Server broadcasts a DIFFERENT authoritative state (c1 at hp 4) — LWW snap.
    const server = emptyEncounter("enc-1", "Fight");
    server.combatants["c1"] = mech("c1", "Everest", 10);
    server.combatants["c1"]!.current.hp = 4;
    server.order = ["c1"];
    c.handle({ type: "encounter_change", watermark: 0, state: server, events: [] });

    expect(c.getSnapshot().state.combatants["c1"]?.current.hp).toBe(4);
  });

  test("a move_token event's chosen path is kept for the remote walk; a pathless move leaves it alone", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    const path = [squareCell(2, 5), squareCell(3, 5), squareCell(4, 5)];
    c.handle({ type: "encounter_change", watermark: 0, state: emptyEncounter("enc-1", "Fight"), events: [{ type: "encounter_changed", combatantId: "prince", path }] });
    expect(c.committedMovePath("prince")).toEqual(path);
    c.handle({ type: "encounter_change", watermark: 0, state: emptyEncounter("enc-1", "Fight"), events: [{ type: "encounter_changed", combatantId: "prince" }] });
    expect(c.committedMovePath("prince")).toEqual(path);
    expect(c.committedMovePath("armiger")).toBeUndefined();
  });

  test("undo_state is recorded from the server (reliable — one long-lived conn)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    expect(c.undoState().canUndo).toBe(false);

    c.handle({ type: "undo_state", canUndo: true, canRedo: false, undoLabel: "set_hp", redoLabel: null });
    expect(c.undoState()).toEqual({ canUndo: true, canRedo: false, undoLabel: "set_hp", redoLabel: null });
  });

  test("undo/redo send the actor's request to the server (no optimistic undo)", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;

    expect(c.undo()).toBe(true);
    expect(c.redo()).toBe(true);
    expect(sent).toEqual([
      { type: "encounter_undo" },
      { type: "encounter_redo" },
    ]);
  });
});

describe("RemoteEncounterController — dispatchMove (haltable-movement Phase 2: a PURE legality dry-run, not an optimistic apply)", () => {
  test("a legal move sends request_move AND returns ok, but does NOT mutate local state (unlike dispatch)", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    // A deploy (no prior pos) is legal regardless of turn state — the simplest legal `move_token`.
    c.dispatch({ type: "add_combatant", actorId: YOU.id, combatant: mech("c1", "Everest", 10) });
    sent.length = 0;
    expect(c.getSnapshot().state.combatants["c1"]?.pos).toBeUndefined();

    const to = { grid: "square" as const, x: 2, y: 2 };
    const result = c.dispatchMove("c1", to);
    expect(result).toEqual({ ok: true, value: undefined });

    // The intent (not a command) went on the wire — this is the checkpoint-gather seam.
    expect(sent).toEqual([{ type: "encounter_intent", intent: { type: "request_move", combatantId: "c1", to } }]);
    // Load-bearing: local state is UNCHANGED — a mutating optimistic apply would show the
    // token already at `to`; the pure dry-run leaves `this.history` untouched so the mover's
    // own client never shows stale truth if the checkpoint gather halts this move server-side.
    expect(c.getSnapshot().state.combatants["c1"]?.pos).toBeUndefined();
  });

  test("a drop's Boost opt-in answers ride the intent as `choices`; without them the intent carries no `choices` key", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.dispatch({ type: "add_combatant", actorId: YOU.id, combatant: mech("c1", "Everest", 10) });
    const to = { grid: "square" as const, x: 2, y: 2 };

    sent.length = 0;
    c.dispatchMove("c1", to, { choices: { "optIn:rapid_burst_jump_jet_fly": "true" } });
    expect(sent).toEqual([{ type: "encounter_intent", intent: { type: "request_move", combatantId: "c1", to, choices: { "optIn:rapid_burst_jump_jet_fly": "true" } } }]);

    sent.length = 0;
    c.dispatchMove("c1", to);
    expect(sent).toEqual([{ type: "encounter_intent", intent: { type: "request_move", combatantId: "c1", to } }]);
    expect(Object.keys((sent[0] as { intent: object }).intent)).not.toContain("choices");
  });

  test("the move becomes visible ONLY once the server's encounter_change broadcast lands (the same LWW reconcile every resolution intent uses)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.dispatch({ type: "add_combatant", actorId: YOU.id, combatant: mech("c1", "Everest", 10) });

    const to = { grid: "square" as const, x: 2, y: 2 };
    c.dispatchMove("c1", to);
    expect(c.getSnapshot().state.combatants["c1"]?.pos).toBeUndefined(); // still parked locally

    // The server confirms (silent pass-through — production's empty checkpoint registry).
    const server = c.getSnapshot().state;
    const confirmed: EncounterState = { ...server, combatants: { ...server.combatants, c1: { ...server.combatants["c1"]!, pos: to } } };
    c.handle({ type: "encounter_change", watermark: 0, state: confirmed, events: [] });

    expect(c.getSnapshot().state.combatants["c1"]?.pos).toEqual(to);
  });

  test("an illegal move (unknown combatant) is rejected locally and NOT sent — mirrors dispatch's own local-reject-not-sent contract", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;

    const res = c.dispatchMove("nope", { grid: "square", x: 0, y: 0 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.length).toBeGreaterThan(0);
    expect(sent).toEqual([]);
  });

  test("a drop only a Boost reaches is dry-run through the folded Boost and sent as one plain request_move the room folds (move-auto-boost)", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.dispatch({ type: "add_combatant", actorId: YOU.id, combatant: { ...mech("c1", "Everest", 10), pos: { grid: "square", x: 0, y: 0 } } });
    c.dispatch({ type: "activate_unit", actorId: YOU.id, combatantId: "c1" });
    sent.length = 0;

    const to = { grid: "square" as const, x: 6, y: 0 };
    expect(c.dispatchMove("c1", to)).toEqual({ ok: true, value: undefined });
    expect(sent).toEqual([{ type: "encounter_intent", intent: { type: "request_move", combatantId: "c1", to } }]);

    // A standard move sends the same shape.
    sent.length = 0;
    const near = { grid: "square" as const, x: 3, y: 0 };
    c.dispatchMove("c1", near);
    expect(sent).toEqual([{ type: "encounter_intent", intent: { type: "request_move", combatantId: "c1", to: near } }]);

    // Both actions spent: the Boost is refused, so the drop is refused locally and nothing is sent.
    c.dispatch({ type: "spend_action", actorId: YOU.id, points: 2 });
    sent.length = 0;
    const refused = c.dispatchMove("c1", to);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatch(/only a Boost reaches there.*no Quick action left/);
    expect(sent).toEqual([]);
  });

  test("dispatchMove before connected is a no-op rejection", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    const res = c.dispatchMove("c1", { grid: "square", x: 0, y: 0 });
    expect(res.ok).toBe(false);
    expect(sent).toEqual([]);
  });

  test("a solo mover (no hostile watcher present) never halts against the real production MOVE_CHECKPOINT_CONSUMERS — pendingMove/isMoveHeld stay null/false after a legal dispatchMove (Phase 3.3)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.dispatch({ type: "add_combatant", actorId: YOU.id, combatant: { ...mech("c1", "Everest", 10), pos: { grid: "square", x: 0, y: 0 } } });
    c.dispatch({ type: "activate_unit", actorId: YOU.id, combatantId: "c1" });

    c.dispatchMove("c1", { grid: "square", x: 2, y: 2 });
    expect(c.pendingMove).toBeNull();
  });

  test("dispatchMove PUBLISHES when the production Overwatch consumer predicts a genuine halt — closes the `haltable-movement` gotcha (`dispatchMove` set `pendingMove_` without a `publish()`, so `MoveHoldBanner` never re-rendered under a real halt; the sibling `awaitReaction` always published)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));

    const rifle: WeaponProfile = {
      id: "rifle",
      name: "Rifle",
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      ap: false,
      overkill: false,
      reliable: 0,
      range: [{ kind: "range", val: 10 }], // no explicit Threat tag ⇒ defaults to 1.
    };
    const watcher: Combatant = {
      id: "watcher",
      kind: "mech",
      name: "Watcher",
      pos: { grid: "square", x: 1, y: 0 },
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc", weapons: [rifle] },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    c.dispatch({
      type: "add_combatant",
      actorId: YOU.id,
      combatant: { ...mech("mover", "Mover", 10), pos: { grid: "square", x: 0, y: 0 } },
    });
    c.dispatch({ type: "add_combatant", actorId: YOU.id, combatant: watcher });
    c.dispatch({ type: "activate_unit", actorId: YOU.id, combatantId: "mover" });

    let notified = 0;
    c.subscribe(() => {
      notified += 1;
    });

    const result = c.dispatchMove("mover", { grid: "square", x: 2, y: 2 });
    expect(result).toEqual({ ok: true, value: undefined });
    // The load-bearing pair: the checkpoint gather genuinely predicts a halt (the watcher is
    // hostile, placed, and the Rifle's default Threat-1 range covers the mover's declared
    // `from` at (0,0)) — AND the subscribed listener WAS notified, so a `useSyncExternalStore`-
    // bound `MoveHoldBanner` actually re-renders instead of staying hidden until the eventual
    // apply/reject (the gap `predictsMoveHalt` alone could not prove — it never touched
    // `publish()`).
    expect(c.pendingMove).toEqual({ combatantId: "mover", seq: 1 });
    expect(notified).toBeGreaterThan(0);
  });
});

/**
 * `projects/pre-activation-affordances.md` **2.4 / D7** — the one place in Phase 2 where the
 * client's own legality check can kill the feature outright.
 *
 * Every other auto-activating gesture rides {@link RemoteEncounterController.sendIntent}, which
 * runs no local check at all, so an ungreyed row reaches the room regardless. `dispatchMove` is
 * different: it runs `applyEncounter` as a **discarded dry-run** and returns `err` *without
 * sending*. So unless that dry-run composes against `previewIfControlled` (the client mirror of the
 * room's fold arm), a movement affordance lit up pre-activation is a drag that does nothing at all.
 *
 * **Non-circularity**, D8's load-bearing rule: every "now sends" below is paired with a "still
 * refused, still sends nothing" from the same fixture.
 */
describe("RemoteEncounterController — dispatchMove pre-activation (2.4 / D7)", () => {
  const OURS = YOU.id; // the slot the welcome bound this controller to

  /** A hostile with a Threat-1 Rifle — the production Overwatch consumer's only eligible offerer. */
  function watcher(): Combatant {
    const rifle: WeaponProfile = {
      id: "rifle",
      name: "Rifle",
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      ap: false,
      overkill: false,
      reliable: 0,
      range: [{ kind: "range", val: 10 }],
    };
    return {
      id: "watcher",
      kind: "mech",
      name: "Watcher",
      pos: { grid: "square", x: 1, y: 0 },
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc", weapons: [rifle] },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
  }

  /** A connected controller holding one placed, un-activated PC mover owned by `slot`. */
  function seated(slot: string | null): { c: RemoteEncounterController; sent: EncounterClientMessage[] } {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.dispatch({
      type: "add_combatant",
      actorId: OURS,
      combatant: { ...mech("mover", "Mover", 10), pos: { grid: "square", x: 0, y: 0 }, controllerSlotId: slot },
    });
    sent.length = 0;
    return { c, sent };
  }

  test("a ready mover this client CONTROLS moves with nobody activated — the intent reaches the wire", () => {
    const { c, sent } = seated(OURS);
    // Precondition, stated rather than assumed: the real turn is idle. Before 2.4 the dry-run ran
    // against exactly this state, `mayPlayMove` refused, and nothing was ever sent.
    expect(c.getSnapshot().state.activation.turn.phase).toBe("idle");

    const res = c.dispatchMove("mover", { grid: "square", x: 2, y: 2 });
    expect(res).toEqual({ ok: true, value: undefined });
    expect(sent).toEqual([
      { type: "encounter_intent", intent: { type: "request_move", combatantId: "mover", to: { grid: "square", x: 2, y: 2 } } },
    ]);
    // The never-commit invariant: the dry-run's preview never reached the history.
    expect(c.getSnapshot().state.activation.turn.phase).toBe("idle");
    expect(c.getSnapshot().state.combatants["mover"]?.pos).toEqual({ grid: "square", x: 0, y: 0 });
  });

  test("a chosen path (a Trampler's drag trail) rides the intent; one over even a Boost's reach is refused unsent", () => {
    const { c, sent } = seated(OURS);
    const at = (x: number, y: number) => ({ grid: "square" as const, x, y });
    const detour = [at(0, 0), at(0, 1), at(1, 1), at(2, 1), at(2, 0)];
    expect(c.dispatchMove("mover", at(2, 0), { path: detour })).toEqual({ ok: true, value: undefined });
    expect(sent).toEqual([{ type: "encounter_intent", intent: { type: "request_move", combatantId: "mover", to: at(2, 0), path: detour } }]);

    sent.length = 0;
    const tooFar = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((x) => at(x, 0));
    expect(c.dispatchMove("mover", at(9, 0), { path: tooFar }).ok).toBe(false);
    expect(sent).toEqual([]);
  });

  test("STILL REFUSED, STILL UNSENT — the same ready mover owned by somebody else's slot", () => {
    const { c, sent } = seated("someone-else");
    const res = c.dispatchMove("mover", { grid: "square", x: 2, y: 2 });
    expect(res.ok).toBe(false);
    expect(sent).toEqual([]);
  });

  test("STILL REFUSED, STILL UNSENT — our own mover while somebody ELSE is genuinely mid-turn", () => {
    const { c, sent } = seated(OURS);
    c.dispatch({
      type: "add_combatant",
      actorId: OURS,
      combatant: { ...mech("other", "Other", 10), pos: { grid: "square", x: 5, y: 5 }, controllerSlotId: OURS },
    });
    c.dispatch({ type: "activate_unit", actorId: OURS, combatantId: "other" });
    sent.length = 0;

    const res = c.dispatchMove("mover", { grid: "square", x: 2, y: 2 });
    expect(res.ok).toBe(false);
    expect(sent).toEqual([]);
  });

  test("STILL REFUSED, STILL UNSENT — a destination past the previewed move budget", () => {
    // The budget half of the wall is UNTOUCHED (D4): the preview mints Speed 4, not infinity.
    const { c, sent } = seated(OURS);
    const res = c.dispatchMove("mover", { grid: "square", x: 9, y: 0 });
    expect(res.ok).toBe(false);
    expect(sent).toEqual([]);
  });

  test("the halt prediction runs against the preview too — a pre-activation move under a real Overwatch threat sets pendingMove", () => {
    // The second half of the D7 fix, and the one that is invisible until it misbehaves at the
    // table: `gatherReaction` short-circuits to NO_REACTION while `turn.phase !== "acting"`, so a
    // prediction against the RAW idle state answers "no halt" for every pre-activation move — while
    // the server, gathering against its own `resolutionState` preview, genuinely halts. The
    // presentation-commit gate would then paint the mover at `to` for exactly the case it exists to
    // hold back.
    const { c } = seated(OURS);
    c.dispatch({ type: "add_combatant", actorId: OURS, combatant: watcher() });

    expect(c.dispatchMove("mover", { grid: "square", x: 2, y: 2 })).toEqual({ ok: true, value: undefined });
    expect(c.pendingMove).toEqual({ combatantId: "mover", seq: 1 });
  });

  test("STILL NO HOLD — the same threatened board, but the mover is not ours, so nothing is dispatched at all", () => {
    const { c, sent } = seated("someone-else");
    c.dispatch({ type: "add_combatant", actorId: OURS, combatant: watcher() });
    sent.length = 0;

    expect(c.dispatchMove("mover", { grid: "square", x: 2, y: 2 }).ok).toBe(false);
    expect(c.pendingMove).toBeNull();
    expect(sent).toEqual([]);
  });
});

describe("RemoteEncounterController — predictsMoveHalt (haltable-movement Phase 3.3, the presentation-commit gate's prediction)", () => {
  function stateWithMover(): EncounterState {
    let s = emptyEncounter("enc-1", "Fight");
    const c: Combatant = { ...mech("mover", "Mover", 10), pos: { grid: "square", x: 0, y: 0 }, controllerSlotId: null };
    s = { ...s, combatants: { ...s.combatants, mover: c }, order: ["mover"] };
    return { ...s, activation: { ...s.activation, turn: { phase: "acting", actor: "mover", budget: { actions: 2, move: 4, actionUses: {}, protocolUses: {} } } } };
  }

  /** A synthetic consumer that unconditionally offers ONE decision — mirrors `checkpointRegistry.
   *  test.ts`'s injection shape, used here ONLY through `predictsMoveHalt`'s own optional
   *  `consumers` param (never rewiring the module's production default). */
  function alwaysOffers(): MoveCheckpointConsumer {
    return {
      id: "test",
      compile: () => [
        {
          id: "test:watcher",
          watcherId: "watcher",
          who: () => "watcher",
          promptId: () => "move_checkpoint:test:watcher",
          prompt: () => "react?",
          options: [{ id: "take", label: "Take" }, { id: "decline", label: "Decline" }],
        },
      ],
    };
  }

  test("with the REAL production MOVE_CHECKPOINT_CONSUMERS but no watcher on the map, this is false — the real Overwatch consumer has nothing to threaten with", () => {
    const state = stateWithMover();
    expect(predictsMoveHalt({ state, combatantId: "mover", to: { grid: "square", x: 3, y: 0 } })).toBe(false);
  });

  test("an injected eligible consumer predicts a genuine halt — the SAME gather the server's applyMoveIntent runs", () => {
    const state = stateWithMover();
    expect(
      predictsMoveHalt({ state, combatantId: "mover", to: { grid: "square", x: 3, y: 0 }, consumers: [alwaysOffers()] }),
    ).toBe(true);
  });

  test("deploy (no prior pos) never predicts a halt, even with an eligible consumer — mirrors applyMoveIntent's own skip", () => {
    let state = stateWithMover();
    state = { ...state, combatants: { ...state.combatants, mover: { ...state.combatants["mover"]!, pos: undefined } } };
    expect(
      predictsMoveHalt({ state, combatantId: "mover", to: { grid: "square", x: 3, y: 0 }, consumers: [alwaysOffers()] }),
    ).toBe(false);
  });

  test("a no-op move (to === current pos) never predicts a halt, even with an eligible consumer — mirrors applyMoveIntent's own skip", () => {
    const state = stateWithMover();
    expect(
      predictsMoveHalt({ state, combatantId: "mover", to: { grid: "square", x: 0, y: 0 }, consumers: [alwaysOffers()] }),
    ).toBe(false);
  });
});

describe("RemoteEncounterController — command rejection (the non-broadcast snap-back)", () => {
  test("a rejected optimistic dispatch snaps local state back AND exposes the reason", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    expect(c.rejection).toBeNull();

    // Optimistically add c1 — local state now (wrongly) shows it before the server weighs in.
    c.dispatch({ type: "add_combatant", actorId: YOU.id, combatant: mech("c1", "Everest", 10) });
    expect(c.getSnapshot().state.combatants["c1"]?.name).toBe("Everest");

    // The server rejects it and broadcasts NOTHING (originating-socket-only). Real server
    // behavior advances the watermark to cover the rejected command's own seq (a rejected
    // command's seq is always <= the watermark it carries), which is what lets
    // the base's rebase drop it from the unacked queue rather than replay it. The phantom
    // optimistic apply must revert to the last authoritative state (the empty encounter)…
    c.handle({ type: "encounter_command_rejected", watermark: 1, reason: "not your unit", category: "permission" });
    expect(c.getSnapshot().state.combatants).toEqual({});
    // …and the categorized reason is surfaced for the UI.
    expect(c.rejection?.reason).toBe("not your unit");
    expect(c.rejection?.category).toBe("permission");
    expect(c.rejection?.seq).toBe(1);
  });

  test("the rejection clears on the next successful change", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));

    c.dispatch({ type: "add_combatant", actorId: YOU.id, combatant: mech("c1", "Everest", 10) });
    // watermark: 1 covers this client's own seq-1 command (see the test above) so the base's
    // rebase drops it rather than replaying it.
    c.handle({ type: "encounter_command_rejected", watermark: 1, reason: "out of range", category: "range" });
    expect(c.rejection?.category).toBe("range");

    // A subsequent successful command (its `encounter_change` broadcast) clears the rejection.
    const server = emptyEncounter("enc-1", "Fight");
    server.combatants["c2"] = mech("c2", "Bandit", 8);
    server.order = ["c2"];
    c.handle({ type: "encounter_change", watermark: 1, state: server, events: [] });
    expect(c.rejection).toBeNull();
    // And the snap-back target advanced — a later rejection reverts to THIS state, not the seed.
    expect(c.getSnapshot().state.combatants["c2"]?.name).toBe("Bandit");
  });

  test("a repeat identical rejection still bumps the seq (drives a re-show)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));

    c.handle({ type: "encounter_command_rejected", watermark: 0, reason: "out of turn", category: "economy" });
    expect(c.rejection?.seq).toBe(1);
    c.handle({ type: "encounter_command_rejected", watermark: 0, reason: "out of turn", category: "economy" });
    expect(c.rejection?.seq).toBe(2);
  });
});

describe("RemoteEncounterController — resolution intents + prompt round-trip (steps 1 & 4)", () => {
  test("sendIntent emits encounter_intent attributed to our actor id", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;

    expect(c.sendIntent({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 1 })).toBe(true);
    expect(sent).toEqual([
      { type: "encounter_intent", intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 1 } },
    ]);
  });

  test("an encounter_prompt is held; answering re-submits the SAME intent with the choice recorded", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;

    expect(c.prompt).toBeNull();
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "A",
        promptId: "custom_paint_job",
        prompt: "custom_paint_job",
        options: [{ id: "use", label: "Use" }, { id: "save", label: "Save" }],
        intent: { type: "request_activate", actor: "A", action: "ms_custom_paint_job" },
      },
    });
    expect(c.prompt?.promptId).toBe("custom_paint_job");

    // Answering 'use' clears the prompt and re-sends the intent with choices recorded.
    expect(c.answerPrompt("use")).toBe(true);
    expect(c.prompt).toBeNull();
    expect(sent).toEqual([
      {
        type: "encounter_intent",
        intent: { type: "request_activate", actor: "A", action: "ms_custom_paint_job", choices: { custom_paint_job: "use" } },
      },
    ]);
  });

  test("answerPrompt merges with the intent's pre-existing choices, never clobbering them", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;

    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "A",
        promptId: "second_choice",
        prompt: "second_choice",
        options: [{ id: "x", label: "X" }],
        // The intent already carried one answered choice (a multi-choose iterate-pure round-trip).
        intent: { type: "request_activate", actor: "A", action: "act", choices: { first_choice: "y" } },
      },
    });
    c.answerPrompt("x");
    const msg = sent[0] as { intent: { choices: Record<string, string> } };
    expect(msg.intent.choices).toEqual({ first_choice: "y", second_choice: "x" });
  });

  test("dismissPrompt clears the prompt without sending anything", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.handle({
      type: "encounter_prompt",
      prompt: { who: "A", promptId: "p", prompt: "p", options: [{ id: "o", label: "O" }], intent: { type: "request_activate", actor: "A", action: "act" } },
    });
    sent.length = 0;
    c.dismissPrompt();
    expect(c.prompt).toBeNull();
    expect(sent).toEqual([]);
  });

  test("a DIRECTION encounter_prompt is held; answering with a cell re-submits the SAME intent with reactionToward recorded (fire-context-map-click Phase 2)", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;

    expect(c.prompt).toBeNull();
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "A",
        promptId: "move_toward:A",
        prompt: "Acrobatics: pick a direction",
        options: [],
        answerKind: "direction",
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 },
      },
    });
    expect(c.prompt?.answerKind).toBe("direction");

    // Answering with a board cell clears the prompt and re-sends the intent with `reactionToward`
    // filled — the spatial twin of `choices[promptId]`.
    expect(c.answerPromptDirection({ grid: "square", x: 3, y: 4 })).toBe(true);
    expect(c.prompt).toBeNull();
    expect(sent).toEqual([
      {
        type: "encounter_intent",
        intent: {
          type: "request_attack",
          attacker: "A",
          target: { kind: "unit", id: "B" },
          accuracy: 0,
          reactionToward: { grid: "square", x: 3, y: 4 },
        },
      },
    ]);
  });

  test("answerPromptDirection is a no-op with no pending prompt", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;

    expect(c.answerPromptDirection({ grid: "square", x: 0, y: 0 })).toBe(false);
    expect(sent).toEqual([]);
  });

  test("answerPromptDirection is a no-op against a discrete (answerKind: 'options') prompt", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "A",
        promptId: "p",
        prompt: "p",
        options: [{ id: "o", label: "O" }],
        intent: { type: "request_activate", actor: "A", action: "act" },
      },
    });
    sent.length = 0;

    expect(c.answerPromptDirection({ grid: "square", x: 0, y: 0 })).toBe(false);
    // The discrete prompt is untouched — still there, waiting for `answerPrompt`.
    expect(c.prompt?.promptId).toBe("p");
    expect(sent).toEqual([]);
  });

  test("a DIRECTION prompt echoing a request_barrage is answerable too — t_hunter:1's Lunge fired inside a Barrage (granted-movement-allowances Phase 3 addendum)", () => {
    // The map-click gesture keys on `answerKind`, not the intent shape, so before the addendum
    // this refusal left the modal up with NO way to answer it: a permanent mid-encounter hang for
    // an utterly ordinary table action (an Auxiliary melee weapon fired in a Barrage).
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "A",
        promptId: "move_toward:A",
        prompt: "A: choose how far to move",
        options: [],
        answerKind: "direction",
        intent: { type: "request_barrage", attacker: "A", weapon: "w1", target: { kind: "unit", id: "B" }, accuracy: 0 },
      },
    });
    sent.length = 0;

    expect(c.answerPromptDirection({ grid: "square", x: 1, y: 0 })).toBe(true);
    expect(c.prompt).toBeNull();
    expect(sent).toEqual([
      {
        type: "encounter_intent",
        intent: {
          type: "request_barrage",
          attacker: "A",
          weapon: "w1",
          target: { kind: "unit", id: "B" },
          accuracy: 0,
          reactionToward: { grid: "square", x: 1, y: 0 },
        },
      },
    ]);
  });

  test("a DIRECTION prompt echoing a request_activate is answerable by recording `toward` (NOT `reactionToward` — RequestActivate has no such slot; npc-features-fielded-roster Phase 6.3), the same field the CLI's --toward sets and resolveActivate reads back", () => {
    // Before Phase 6.3 this fell through to `false`: `request_activate` is `directionAnswerable`
    // unconditionally on the server (`refereeIntent.ts`), so Charge/Impale's `move_self_toward_target`
    // halt DOES raise a real board prompt — but the client had no branch that could ever satisfy it,
    // so clicking a cell was a silent no-op and the prompt re-raised forever.
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "A",
        promptId: "move_toward:A",
        prompt: "pick a direction",
        options: [],
        answerKind: "direction",
        intent: { type: "request_activate", actor: "A", action: "npcf_charge_cataphract:0" },
      },
    });
    sent.length = 0;

    expect(c.answerPromptDirection({ grid: "square", x: 20, y: 0 })).toBe(true);
    expect(c.prompt).toBeNull();
    expect(sent).toEqual([
      {
        type: "encounter_intent",
        intent: {
          type: "request_activate",
          actor: "A",
          action: "npcf_charge_cataphract:0",
          toward: { grid: "square", x: 20, y: 0 },
        },
      },
    ]);
  });

  test("a resolution rider on encounter_change feeds the result-card log (step 1) AND reconciles state", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    expect(c.resolutions).toEqual([]);
    expect(c.latestResolution).toBeNull();

    const server = emptyEncounter("enc-1", "Fight");
    server.combatants["B"] = mech("B", "Bandit", 10);
    server.combatants["B"]!.current.hp = 4;
    server.order = ["B"];
    c.handle({
      type: "encounter_change", watermark: 0,
      state: server,
      events: [],
      resolution: { id: "r-1", steps: [{ op: "hp_delta", target: "B", delta: -6 }], kind: "attack", actorId: "actor-1" },
    });

    // State reconciled (the base handler still ran)…
    expect(c.getSnapshot().state.combatants["B"]?.current.hp).toBe(4);
    // …and the resolution landed in the feed with a seq.
    expect(c.resolutions).toHaveLength(1);
    expect(c.latestResolution?.kind).toBe("attack");
    expect(c.latestResolution?.steps).toEqual([{ op: "hp_delta", target: "B", delta: -6 }]);
    expect(c.latestResolution?.seq).toBe(1);
  });

  test("a plain encounter_change (no resolution) reconciles but does NOT touch the feed", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.handle({ type: "encounter_change", watermark: 0, state: emptyEncounter("enc-1", "Fight"), events: [] });
    expect(c.resolutions).toEqual([]);
  });
});

describe("RemoteEncounterController — map ping (ephemeral)", () => {
  test("sendPing emits encounter_ping with no client-asserted id; no-op before welcome", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    // Before the welcome there is no verified identity — a ping is a no-op.
    expect(c.sendPing({ x: 1, y: 2 })).toBe(false);
    expect(sent).toEqual([]);

    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;
    expect(c.sendPing({ x: 120, y: 80 })).toBe(true);
    // Identity is server-authoritative (Decision 0016): the wire carries no `by`/actor id.
    expect(sent).toEqual([{ type: "encounter_ping", at: { x: 120, y: 80 } }]);
  });

  test("an encounter_ping_event surfaces as latestPing with a bumped seq (never touches state)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    expect(c.latestPing).toBeNull();

    c.handle({ type: "encounter_ping_event", at: { x: 120, y: 80 }, by: "actor-2" });
    expect(c.latestPing).toEqual({ at: { x: 120, y: 80 }, by: "actor-2", seq: 1 });

    // A repeat at the SAME spot still bumps the seq (so a downstream animation re-fires).
    c.handle({ type: "encounter_ping_event", at: { x: 120, y: 80 }, by: "actor-2" });
    expect(c.latestPing?.seq).toBe(2);

    // It is ephemeral — no combatants, no order, nothing reconciled into state.
    expect(c.getSnapshot().state.combatants).toEqual({});
  });
});

describe("RemoteEncounterController — live cursors (ephemeral)", () => {
  test("sendCursor emits encounter_cursor with no client-asserted id; no-op before welcome", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    // Before the welcome there is no verified identity — a cursor is a no-op.
    expect(c.sendCursor({ x: 1, y: 2 })).toBe(false);
    expect(sent).toEqual([]);

    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;
    expect(c.sendCursor({ x: 30, y: 40 })).toBe(true);
    expect(c.sendCursor(null)).toBe(true);
    // Identity is server-authoritative (Decision 0016): the wire carries no `by`/actor id.
    expect(sent).toEqual([
      { type: "encounter_cursor", at: { x: 30, y: 40 } },
      { type: "encounter_cursor", at: null },
    ]);
  });

  test("encounter_cursor_event upserts/clears per-user cursors (never touches state)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    expect(c.cursors).toEqual([]);

    c.handle({ type: "encounter_cursor_event", at: { x: 10, y: 20 }, by: "actor-2" });
    c.handle({ type: "encounter_cursor_event", at: { x: 5, y: 5 }, by: "actor-3" });
    expect(c.cursors).toEqual([
      { by: "actor-2", at: { x: 10, y: 20 } },
      { by: "actor-3", at: { x: 5, y: 5 } },
    ]);

    // A later position for the same user replaces (not appends) — it's a live stream.
    c.handle({ type: "encounter_cursor_event", at: { x: 99, y: 99 }, by: "actor-2" });
    expect(c.cursors.find((x) => x.by === "actor-2")?.at).toEqual({ x: 99, y: 99 });
    expect(c.cursors).toHaveLength(2);

    // A null clear drops that user's cursor (left the board / disconnected).
    c.handle({ type: "encounter_cursor_event", at: null, by: "actor-2" });
    expect(c.cursors).toEqual([{ by: "actor-3", at: { x: 5, y: 5 } }]);

    // It is ephemeral — nothing reconciled into state.
    expect(c.getSnapshot().state.combatants).toEqual({});
  });
});

describe("RemoteEncounterController — live move-path previews (ephemeral)", () => {
  test("sendMovePreview emits encounter_move_preview with no client-asserted id; no-op before welcome", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    // Before the welcome there is no verified identity — a preview is a no-op.
    expect(c.sendMovePreview({ cells: ["1,1"] })).toBe(false);
    expect(sent).toEqual([]);

    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;
    expect(c.sendMovePreview({ cells: ["1,1", "2,1", "3,1"] })).toBe(true);
    expect(c.sendMovePreview(null)).toBe(true);
    // Identity is server-authoritative (Decision 0016): the wire carries no `by`/actor id.
    expect(sent).toEqual([
      { type: "encounter_move_preview", preview: { cells: ["1,1", "2,1", "3,1"] } },
      { type: "encounter_move_preview", preview: null },
    ]);
  });

  test("encounter_move_preview_event upserts/clears per-user trails (never touches state)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    expect(c.movePreviews).toEqual([]);

    c.handle({ type: "encounter_move_preview_event", preview: { cells: ["1,1", "2,1"] }, by: "actor-2" });
    c.handle({ type: "encounter_move_preview_event", preview: { cells: ["5,5"] }, by: "actor-3" });
    expect(c.movePreviews).toEqual([
      { by: "actor-2", cells: ["1,1", "2,1"] },
      { by: "actor-3", cells: ["5,5"] },
    ]);

    // A later trail for the same user replaces (not appends) — it's a live stream.
    c.handle({ type: "encounter_move_preview_event", preview: { cells: ["9,9"] }, by: "actor-2" });
    expect(c.movePreviews.find((x) => x.by === "actor-2")?.cells).toEqual(["9,9"]);
    expect(c.movePreviews).toHaveLength(2);

    // A null clear drops that user's trail (drag dropped / disconnected).
    c.handle({ type: "encounter_move_preview_event", preview: null, by: "actor-2" });
    expect(c.movePreviews).toEqual([{ by: "actor-3", cells: ["5,5"] }]);

    // It is ephemeral — nothing reconciled into state.
    expect(c.getSnapshot().state.combatants).toEqual({});
  });
});

describe("RemoteEncounterController — shared Measure rulers (ephemeral, measurement-tool Phase 4)", () => {
  test("sendMeasure emits encounter_measure with no client-asserted id; no-op before welcome", () => {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    expect(c.sendMeasure({ from: { unit: "a" }, to: { unit: "b" } })).toBe(false);
    expect(sent).toEqual([]);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    sent.length = 0;
    expect(c.sendMeasure({ from: { unit: "a" }, to: { cell: { grid: "square", x: 3, y: 4 } } })).toBe(true);
    expect(c.sendMeasure(null)).toBe(true);
    expect(sent).toEqual([
      { type: "encounter_measure", measure: { from: { unit: "a" }, to: { cell: { grid: "square", x: 3, y: 4 } } } },
      { type: "encounter_measure", measure: null },
    ]);
  });

  test("encounter_measure_event upserts and clears per-user rulers (never touches state)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.handle({ type: "encounter_measure_event", measure: { from: { unit: "a" }, to: { unit: "b" } }, by: "p1" });
    c.handle({ type: "encounter_measure_event", measure: { from: { unit: "a" }, to: { unit: "c" } }, by: "p1" });
    c.handle({ type: "encounter_measure_event", measure: { from: { unit: "x" }, to: { unit: "y" } }, by: "p2" });
    expect(c.measures).toEqual([
      { by: "p1", from: { unit: "a" }, to: { unit: "c" } },
      { by: "p2", from: { unit: "x" }, to: { unit: "y" } },
    ]);
    c.handle({ type: "encounter_measure_event", measure: null, by: "p1" });
    expect(c.measures).toEqual([{ by: "p2", from: { unit: "x" }, to: { unit: "y" } }]);
    expect(c.getSnapshot().state.combatants).toEqual({});
  });
});

describe("RemoteEncounterController — cross-actor reaction (Brace) auto-dismiss (reactive-defenses 1.5; the `pendingReaction`/`awaitReaction` waiting-state tests that used to live here retired in `npc-target-reaction-waiting-affordance` Phase 2 — see `resolutionWait.test.ts`)", () => {
  /** A held cross-actor Brace prompt routed to THIS client (the defender or the GM backstop). */
  function holdBracePrompt(c: RemoteEncounterController, defender = "def") {
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: defender,
        promptId: `brace:${defender}`,
        prompt: `brace:${defender}`,
        options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
        intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: defender }, accuracy: 0 },
      },
    });
  }

  test("a still-open matching prompt auto-dismisses when an encounter_change rides resolution.promptIds (the OTHER recipient answered)", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));

    // This client (say, the GM backstop) holds the Brace prompt for `def`…
    holdBracePrompt(c, "def");
    expect(c.prompt?.promptId).toBe("brace:def");

    // …and the DEFENDER answers first → the completed resolution broadcasts the answered promptId.
    // Our stale modal must clear (it's already resolved on the server).
    c.handle({
      type: "encounter_change", watermark: 0,
      state: emptyEncounter("enc-1", "Fight"),
      events: [],
      resolution: { id: "r-def", steps: [{ op: "hp_delta", target: "def", delta: -3 }], kind: "attack", actorId: "atk", promptIds: ["brace:def"] },
    });
    expect(c.prompt).toBeNull();
    // The resolution still fed the result-card feed, carrying the answered id list.
    expect(c.latestResolution?.promptIds).toEqual(["brace:def"]);
  });

  test("auto-dismiss is keyed on the promptIds — a resolution for a DIFFERENT prompt leaves our modal up", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    holdBracePrompt(c, "def");

    // A resolution for some other attack (other promptId) must NOT clear our pending Brace prompt.
    c.handle({
      type: "encounter_change", watermark: 0,
      state: emptyEncounter("enc-1", "Fight"),
      events: [],
      resolution: { id: "r-other", steps: [{ op: "hp_delta", target: "other", delta: -6 }], kind: "attack", actorId: "x", promptIds: ["brace:other"] },
    });
    expect(c.prompt?.promptId).toBe("brace:def");
  });

  test("an area fan-out's resolution drops EVERY id it names — a GM holding both caught mechs' Brace copies is left with neither (D4)", () => {
    // `area-attack-reaction-offers` 2.2. The GM backstop receives a copy of each caught mech's
    // Brace prompt, so mid-chain it holds two unanswered prompts at once; both are answered by
    // their own players, and ONE resolution commits naming both ids. With the pre-D4 single
    // `promptId` field the second copy had no id to match and stayed up on the GM's screen with
    // the fight already resolved. The loop is what this case pins — a `.delete(ids[0])` passes the
    // single-prompt case above and fails here.
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));

    holdBracePrompt(c, "d1");
    holdBracePrompt(c, "d2");
    expect(c.promptFor("brace:d1")?.promptId).toBe("brace:d1");
    expect(c.promptFor("brace:d2")?.promptId).toBe("brace:d2");

    c.handle({
      type: "encounter_change", watermark: 0,
      state: emptyEncounter("enc-1", "Fight"),
      events: [],
      resolution: {
        id: "r-area",
        steps: [{ op: "hp_delta", target: "d1", delta: -3 }, { op: "hp_delta", target: "d2", delta: -5 }],
        kind: "attack", actorId: "atk", promptIds: ["brace:d1", "brace:d2"],
      },
    });

    expect(c.promptFor("brace:d1")).toBeNull();
    expect(c.promptFor("brace:d2")).toBeNull();
    expect(c.prompt).toBeNull();
    expect(c.latestResolution?.promptIds).toEqual(["brace:d1", "brace:d2"]);
  });
});

describe("RemoteEncounterController — overwatch-brace-interaction-audit Phase 1 (RED-first, no fix yet)", () => {
  /**
   * The take-flow contract (`checkpointRegistry.ts`, `CombatApp.tsx`) needs the held
   * `move_checkpoint:` prompt to survive a SIBLING cross-actor prompt landing on the same client
   * before the checkpoint is answered — e.g. a GM holding its own NPC watcher's Overwatch
   * checkpoint while the sibling shot's Brace prompt (a DIFFERENT decision) is backstop-routed to
   * that same GM socket. A single mutable prompt slot silently destroys the first prompt; survival
   * is checked via `promptFor(...)` rather than the head getter — see that assertion's own comment.
   */
  test("a second encounter_prompt must NOT destroy an unanswered move_checkpoint: prompt", () => {
    const { conn } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));

    // The GM holds its own NPC watcher's move-checkpoint prompt (the Overwatch take offer).
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "watcher",
        promptId: "move_checkpoint:watcher:overwatch",
        prompt: "move_checkpoint:watcher:overwatch",
        options: [{ id: "take", label: "Take" }, { id: "decline", label: "Decline" }],
        intent: { type: "request_move", combatantId: "mover", to: { grid: "square", x: 3, y: 3 } },
      },
    });
    expect(c.prompt?.promptId).toBe("move_checkpoint:watcher:overwatch");

    // The GM takes it, firing the sibling Overwatch shot; that shot's Brace prompt is cross-actor
    // (decider = the mover's own controller slot) and backstop-routed to the same GM socket —
    // a genuinely DIFFERENT decision landing on this client while the checkpoint is still open.
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "mover",
        promptId: "brace:mover",
        prompt: "brace:mover",
        whoSlotIds: ["player-1"],
        options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
        intent: { type: "request_attack", attacker: "watcher", target: { kind: "unit", id: "mover" }, accuracy: 0 },
      },
    });

    // The invariant this pin defends is "a second prompt must not DESTROY the first," not "the
    // checkpoint must stay the head." Survival is expressed by `promptFor(...)`; demanding the
    // checkpoint be `c.prompt` (the head) would conflate survival with position. Most-recent-head
    // is deliberate (see `prompt`'s own doc). Assert BOTH halves: the checkpoint survived
    // (reachable by id) AND the new prompt became the head — i.e. both prompts are held
    // SIMULTANEOUSLY.
    expect(c.promptFor("move_checkpoint:watcher:overwatch")?.promptId).toBe("move_checkpoint:watcher:overwatch");
    expect(c.prompt?.promptId).toBe("brace:mover");
  });

  // The related invariant — a GM bystander whose own unit is the halted resolution's source keeps
  // seeing the wait — lives in `resolutionWait.test.ts` ("GM backstop bystander whose own unit is
  // the source → banner PERSISTS"), proven directly against the derivation rather than against
  // prompt-arrival side effects.
});

describe("RemoteEncounterController — overwatch-brace-interaction-audit Phase 2.1a (the prompt map)", () => {
  /** Seed the GM's controller with the checkpoint prompt, then a sibling backstop-routed Brace — the same setup the pins above use. */
  function heldPair(): { conn: EncounterConnection; sent: EncounterClientMessage[]; c: RemoteEncounterController } {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "watcher",
        promptId: "move_checkpoint:watcher:overwatch",
        prompt: "move_checkpoint:watcher:overwatch",
        options: [{ id: "take", label: "Take" }, { id: "decline", label: "Decline" }],
        intent: { type: "request_move", combatantId: "mover", to: { grid: "square", x: 3, y: 3 } },
      },
    });
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "mover",
        promptId: "brace:mover",
        prompt: "brace:mover",
        whoSlotIds: ["player-1"],
        options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
        intent: { type: "request_attack", attacker: "watcher", target: { kind: "unit", id: "mover" }, accuracy: 0 },
      },
    });
    return { conn, sent, c };
  }

  test("promptFor(id) reaches a held prompt that is NOT the head", () => {
    const { c } = heldPair();
    // The head is the most-recently-arrived Brace prompt (see `prompt`'s own doc — a GM's COMMS
    // card `answerPrompt` needs the head to be the LATEST cross-actor prompt, and `browserMatchHandle`'s
    // fresh-prompt watermark needs a NEW arrival to change the head, or the AI autoplay policy's
    // checkpoint-take flow would hang waiting for a prompt that never appears to change).
    expect(c.prompt?.promptId).toBe("brace:mover");
    // But the checkpoint prompt is NOT gone — it's still held, reachable by its own id, for the
    // take flow to re-submit once the sibling Brace resolves.
    expect(c.promptFor("move_checkpoint:watcher:overwatch")?.promptId).toBe("move_checkpoint:watcher:overwatch");
    expect(c.promptFor("move_checkpoint:watcher:overwatch")?.intent).toEqual({
      type: "request_move",
      combatantId: "mover",
      to: { grid: "square", x: 3, y: 3 },
    });
    // A never-held id is simply absent.
    expect(c.promptFor("nonexistent")).toBeNull();
  });

  test("answering the head removes only that id — the sibling prompt survives and becomes the new head", () => {
    const { sent, c } = heldPair();
    expect(c.prompt?.promptId).toBe("brace:mover");

    expect(c.answerPrompt("brace")).toBe(true);

    // The Brace prompt is gone...
    expect(c.promptFor("brace:mover")).toBeNull();
    // ...but the checkpoint prompt was untouched, and is now the new head.
    expect(c.promptFor("move_checkpoint:watcher:overwatch")?.promptId).toBe("move_checkpoint:watcher:overwatch");
    expect(c.prompt?.promptId).toBe("move_checkpoint:watcher:overwatch");
    // The re-submitted intent carries the recorded choice under the ANSWERED prompt's own id.
    expect(sent.at(-1)).toEqual({
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "watcher", target: { kind: "unit", id: "mover" }, accuracy: 0, choices: { "brace:mover": "brace" } },
    });
  });

  test("an encounter_change auto-dismiss by promptId removes only that entry — a sibling held prompt is untouched", () => {
    const { c } = heldPair();
    expect(c.prompt?.promptId).toBe("brace:mover");

    // The Brace round-trip resolves (the OTHER recipient — the player — answered it); the
    // resolution's `promptIds` names exactly that one prompt.
    c.handle({
      type: "encounter_change", watermark: 0,
      state: emptyEncounter("enc-1", "Fight"),
      events: [],
      resolution: { id: "r-mover", steps: [{ op: "hp_delta", target: "mover", delta: -3 }], kind: "attack", actorId: "gm", promptIds: ["brace:mover"] },
    });

    expect(c.promptFor("brace:mover")).toBeNull();
    // The unrelated, still-unanswered checkpoint prompt survived the auto-dismiss and is now the head.
    expect(c.promptFor("move_checkpoint:watcher:overwatch")?.promptId).toBe("move_checkpoint:watcher:overwatch");
    expect(c.prompt?.promptId).toBe("move_checkpoint:watcher:overwatch");
  });
});

describe("RemoteEncounterController — overwatch-brace-interaction-audit Phase 2.1b (id-explicit answer + checkpoint decline-on-dismiss)", () => {
  /** The checkpoint held while a sibling Brace is head — same setup as the sibling suite's `heldPair()`. */
  function heldPair(): { conn: EncounterConnection; sent: EncounterClientMessage[]; c: RemoteEncounterController } {
    const { conn, sent } = fakeConn();
    const c = new RemoteEncounterController("enc-1", conn);
    c.handle(welcome(emptyEncounter("enc-1", "Fight")));
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "watcher",
        promptId: "move_checkpoint:watcher:overwatch",
        prompt: "move_checkpoint:watcher:overwatch",
        options: [{ id: "take", label: "Take" }, { id: "decline", label: "Decline" }],
        intent: { type: "request_move", combatantId: "mover", to: { grid: "square", x: 3, y: 3 } },
      },
    });
    c.handle({
      type: "encounter_prompt",
      prompt: {
        who: "mover",
        promptId: "brace:mover",
        prompt: "brace:mover",
        whoSlotIds: ["player-1"],
        options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }],
        intent: { type: "request_attack", attacker: "watcher", target: { kind: "unit", id: "mover" }, accuracy: 0 },
      },
    });
    return { conn, sent, c };
  }

  test("answerPromptById answers a held prompt that is NOT the head, by id — the head survives untouched", () => {
    const { sent, c } = heldPair();
    expect(c.prompt?.promptId).toBe("brace:mover"); // the head is the sibling, not the checkpoint

    // Answer the CHECKPOINT prompt explicitly by id, exactly the take-flow's re-submit shape —
    // never re-reading `c.prompt` (which is the unrelated Brace prompt right now).
    expect(c.answerPromptById("move_checkpoint:watcher:overwatch", "take")).toBe(true);

    // The checkpoint prompt is gone...
    expect(c.promptFor("move_checkpoint:watcher:overwatch")).toBeNull();
    // ...but the sibling Brace prompt was untouched and is still the head.
    expect(c.prompt?.promptId).toBe("brace:mover");
    expect(sent.at(-1)).toEqual({
      type: "encounter_intent",
      intent: { type: "request_move", combatantId: "mover", to: { grid: "square", x: 3, y: 3 }, choices: { "move_checkpoint:watcher:overwatch": "take" } },
    });
  });

  test("answerPromptById is a no-op when we no longer hold a prompt with that id", () => {
    const { sent, c } = heldPair();
    // Answer (and remove) the checkpoint prompt first via the ordinary head-answering path.
    expect(c.answerPromptById("move_checkpoint:watcher:overwatch", "take")).toBe(true);
    sent.length = 0;

    // A second attempt at the same (now-gone) id is a no-op — nothing sent, nothing thrown.
    expect(c.answerPromptById("move_checkpoint:watcher:overwatch", "take")).toBe(false);
    expect(sent).toEqual([]);
  });

  test("dismissing a held move_checkpoint: prompt (the ✕) RE-SUBMITS a decline — it must not silently drop the parked move", () => {
    const { sent, c } = heldPair();
    // Make the checkpoint the head so `dismissPrompt()` (which always dismisses the head) targets it.
    expect(c.answerPromptById("brace:mover", "decline")).toBe(true);
    expect(c.prompt?.promptId).toBe("move_checkpoint:watcher:overwatch");
    sent.length = 0;

    c.dismissPrompt();

    // The prompt is cleared locally...
    expect(c.promptFor("move_checkpoint:watcher:overwatch")).toBeNull();
    expect(c.prompt).toBeNull();
    // ...but — the load-bearing assertion — a DECLINE intent was actually SENT, not just dropped.
    // Asserting on the fake connection's sent messages (not merely "the map shrank") is what
    // distinguishes this from the original black-hole defect: a shrinking map is consistent with
    // BOTH a genuine decline-and-resume AND a silent local-only drop, but only a sent message
    // proves the parked move can re-gather.
    expect(sent).toEqual([
      {
        type: "encounter_intent",
        intent: { type: "request_move", combatantId: "mover", to: { grid: "square", x: 3, y: 3 }, choices: { "move_checkpoint:watcher:overwatch": "decline" } },
      },
    ]);
  });

  test("dismissing a NON-checkpoint prompt keeps the local-only drop — no re-submit", () => {
    const { sent, c } = heldPair();
    // The head is the Brace prompt (not a move_checkpoint: prompt) — dismissing it must NOT
    // re-submit anything; only a held checkpoint's ✕ gets decline semantics.
    expect(c.prompt?.promptId).toBe("brace:mover");
    sent.length = 0;

    c.dismissPrompt();

    expect(c.promptFor("brace:mover")).toBeNull();
    expect(sent).toEqual([]);
    // The unrelated checkpoint prompt is untouched and is now the head.
    expect(c.prompt?.promptId).toBe("move_checkpoint:watcher:overwatch");
  });
});
