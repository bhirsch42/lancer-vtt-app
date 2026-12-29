/**
 * **The pre-activation Boost gesture, client-side** — `projects/pre-activation-affordances.md`
 * 3.1 (the two ordinary commands) and 3.2 (gesture-scoped rejection coalescing), over D6/D7.
 *
 * ## Why this tier
 *
 * The repo has no jsdom/headless React renderer (see `combatWindows/inspectorEconomy.test.ts`'s
 * header for the convention), so the "component tier" the tracker asks for is the exact functions
 * the three inspector bodies call — {@link withLeadingActivation} and
 * {@link RemoteEncounterController.dispatchGesture} — driven against a **fake connection**, so what
 * is asserted is literally the bytes the browser would put on the wire.
 *
 * The room-side half lives in `backend/src/preActivationFold.integration.test.ts` ("3.1 — the
 * pre-activation Boost gesture at the room" / "3.2 — two ready units race"): that file proves the
 * two commands run `activate_unit`'s start-of-turn hook chain and a collapsed `batch` does **not**,
 * and it pins the two rejection reasons this file coalesces. Neither half is sufficient alone.
 *
 * ## Non-circularity
 *
 * Every "now works" pairs with a "still refused" from the same fixture: a ready, controlled unit's
 * Boost leads with `activate_unit` **and** an off-side one still sends nothing at all; a coalesced
 * gesture shows the real cause **and** an ordinary lone rejection still surfaces and still
 * clobbers. Asserting only the first halves would pass against a client that leads unconditionally
 * and a slot that never overwrites.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import {
  decode,
  unwrap,
  type EncounterClientMessage,
  type EncounterCommandMessage,
  type EncounterCommandRejectedMessage,
  type EncounterWelcomeMessage,
  type Participant,
} from "@lancer-vtt/shared";
import { RemoteEncounterController, type EncounterConnection } from "./remoteEncounterController";
import { withLeadingActivation, wouldFoldActivation } from "./activationPreview";

const ME = "actor-1";
const THEM = "actor-2";
const YOU: Participant = { id: ME, name: "Tester" };

function unit(id: string, over: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
    ...over,
  };
}

/**
 * Two PC-side mechs on MY slot and one on the other side, nobody activated — built through the
 * real reducer so `activation` is whatever `add_combatant` actually produces, never a hand-rolled
 * literal.
 */
function arena(): EncounterState {
  let s = emptyEncounter("enc-1", "Fight");
  for (const c of [
    unit("mine", { controllerSlotId: ME }),
    unit("theirs", { controllerSlotId: THEM }),
    unit("hostile", { controllerSlotId: ME, base: { ...unit("x").base, allegiance: "npc" } }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

function fakeConn(): { conn: EncounterConnection; sent: EncounterClientMessage[] } {
  const sent: EncounterClientMessage[] = [];
  return { sent, conn: { send: (data) => sent.push(decode<EncounterClientMessage>(data)), close: () => {}, token: "t" } };
}

function welcome(state: EncounterState): EncounterWelcomeMessage {
  return { type: "encounter_welcome", protocol: 1, you: YOU, encounterId: "enc-1", state, packs: [{ id: "core", version: "1" }] };
}

/** A booted controller seeded with `state`, plus the wire log. */
function booted(state: EncounterState) {
  const { conn, sent } = fakeConn();
  const c = new RemoteEncounterController("enc-1", conn);
  c.handle(welcome(state));
  sent.length = 0; // drop the join handshake noise
  return { c, sent };
}

/**
 * The command TYPES on the wire, in order. `EncounterCommandMessage.command` is deliberately
 * `unknown` in `shared/` (the wire shape is fixed; the domain narrows it), so read the leaf type
 * through one cast here rather than at every assertion.
 */
const wireTypes = (sent: EncounterClientMessage[]): string[] =>
  sent
    .filter((m): m is EncounterCommandMessage => m.type === "encounter_command")
    .map((m) => (m.command as { type: string }).type);

/** The `seq` each command message carried, in order. */
const wireSeqs = (sent: EncounterClientMessage[]): number[] =>
  sent.filter((m): m is EncounterCommandMessage => m.type === "encounter_command").map((m) => m.seq);

const boostFor = (id: string) => ({ type: "boost", actorId: ME, combatantId: id }) as const;

function reject(reason: string, watermark: number): EncounterCommandRejectedMessage {
  return { type: "encounter_command_rejected", reason, category: "economy", watermark };
}

describe("withLeadingActivation — the D6 gesture builder (3.1)", () => {
  test("a ready unit I control leads with a real `activate_unit`, and the pair is TWO ordinary commands", () => {
    const s = arena();
    const gesture = withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: boostFor("mine") });

    expect(gesture.map((g) => g.type)).toEqual(["activate_unit", "boost"]);
    expect(gesture[0]).toEqual({ type: "activate_unit", actorId: ME, combatantId: "mine", foldLead: true });
    // THE GOTCHA, at this tier: the builder must never emit a wrapper. The room routes by leaf
    // `command.type`, and a `batch` skips both hook chains — see the backend file for the proof
    // that it really does.
    expect(gesture.some((g) => g.type === "batch")).toBe(false);
  });

  test("STILL BARE — a unit the room would NOT fold for gets the command alone, no invented activation", () => {
    const s = arena();
    // Off side, someone else's, and (below) a unit already mid-turn: none of these is `ready ∧
    // controls`, so leading with `activate_unit` would be a command the server refuses anyway.
    expect(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["hostile"]!, actorId: ME, command: boostFor("hostile") }).map((g) => g.type)).toEqual(["boost"]);
    expect(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["theirs"]!, actorId: ME, command: boostFor("theirs") }).map((g) => g.type)).toEqual(["boost"]);
  });

  test("STILL BARE — a unit already mid-turn is not folded twice", () => {
    let s = arena();
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "mine" })).state;
    expect(wouldFoldActivation(s, s.combatants["mine"]!, { actorId: ME, isGm: false })).toBe(false);
    expect(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: boostFor("mine") }).map((g) => g.type)).toEqual(["boost"]);
  });
});

describe("dispatchGesture — what actually reaches the wire (3.1 / D7)", () => {
  test("the ready unit's Boost sends TWO `encounter_command` messages, in order, and no `batch`", () => {
    const s = arena();
    const { c, sent } = booted(s);

    const result = c.dispatchGesture(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: boostFor("mine") }));

    expect(result.ok).toBe(true);
    expect(wireTypes(sent)).toEqual(["activate_unit", "boost"]);
    // Each carries its own seq — they are two settlements server-side, which is exactly why 3.2
    // has something to coalesce.
    expect(wireSeqs(sent)).toEqual([1, 2]);
    expect(wireTypes(sent)).not.toContain("batch");
    // …and the optimistic local view already shows the turn open and the Boost paid for.
    expect(c.getSnapshot().state.activation.turn).toMatchObject({ phase: "acting", actor: "mine", budget: { move: 8 } });
  });

  test("STILL REFUSED — the off-side unit's bare Boost is rejected locally and NOTHING is sent (D7)", () => {
    // The whole reason 3.1 exists: `RemoteController.dispatch` surfaces a local reducer rejection
    // and does not send it. Without the leading `activate_unit` this is what EVERY pre-activation
    // Boost looked like — a button that did nothing at all.
    const s = arena();
    const { c, sent } = booted(s);

    const result = c.dispatchGesture(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["hostile"]!, actorId: ME, command: boostFor("hostile") }));

    expect(result.ok).toBe(false);
    expect(wireTypes(sent)).toEqual([]);
    expect(c.getSnapshot().state.activation.turn.phase).toBe("idle");
  });
});

describe("rejection coalescing — the lost race reports its CAUSE (3.2)", () => {
  // The two reasons the room really relays, in this order, pinned by
  // `backend/src/preActivationFold.integration.test.ts`'s "3.2 — two ready units race".
  const CAUSE = "activate_unit: A is mid-turn; end its turn before activating mine";
  const CONSEQUENCE = "boost: combatant mine is not the active actor (A)";

  test("both commands of the gesture are rejected — the player is told the cause, not the consequence", () => {
    const s = arena();
    const { c } = booted(s);
    c.dispatchGesture(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: boostFor("mine") }));

    c.handle(reject(CAUSE, 1));
    c.handle(reject(CONSEQUENCE, 2));

    expect(c.rejection?.reason).toBe(CAUSE);
  });

  test("PAIRED — with the coalescing window closed, the SAME two messages are latest-wins", () => {
    // The control: dispatched as two independent commands rather than as one gesture, nothing
    // groups them, and the second reason wins exactly as it did before 3.2. This is what the
    // player used to see.
    const s = arena();
    const { c } = booted(s);
    c.dispatch({ type: "activate_unit", actorId: ME, combatantId: "mine" });
    c.dispatch(boostFor("mine"));

    c.handle(reject(CAUSE, 1));
    c.handle(reject(CONSEQUENCE, 2));

    expect(c.rejection?.reason).toBe(CONSEQUENCE);
  });

  test("PAIRED — an ordinary LONE rejection still surfaces normally", () => {
    const s = arena();
    const { c } = booted(s);
    c.dispatch({ type: "activate_unit", actorId: ME, combatantId: "mine" });

    c.handle(reject(CAUSE, 1));

    expect(c.rejection?.reason).toBe(CAUSE);
  });

  test("PAIRED — a LATER, unrelated rejection after the gesture has settled still clobbers", () => {
    // The window is scoped to the gesture's own seq span and closes the moment the watermark
    // covers it, so coalescing can never swallow the next thing that goes wrong.
    const s = arena();
    const { c } = booted(s);
    c.dispatchGesture(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: boostFor("mine") }));
    c.handle(reject(CAUSE, 1));
    c.handle(reject(CONSEQUENCE, 2));

    c.dispatch({ type: "boost", actorId: ME, combatantId: "mine" });
    c.handle(reject("something else entirely", 3));

    expect(c.rejection?.reason).toBe("something else entirely");
  });

  test("only the FIRST rejection in a gesture is coalesced-away — a gesture whose LEAD succeeded reports its own failure", () => {
    // The `activate_unit` is accepted (a change lands for it) and only the `boost` is refused, so
    // there is no earlier cause to prefer and the boost's own reason is the real one.
    const s = arena();
    const { c } = booted(s);
    c.dispatchGesture(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: boostFor("mine") }));

    c.handle({ type: "encounter_change", state: c.getSnapshot().state, events: [], watermark: 1 });
    c.handle(reject("boost: combatant mine cannot Boost mid-attack", 2));

    expect(c.rejection?.reason).toBe("boost: combatant mine cannot Boost mid-attack");
  });
});
