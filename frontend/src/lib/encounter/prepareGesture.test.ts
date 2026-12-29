/**
 * **The Prepare gesture, client-side** — `projects/prepare-hold-browser-arming.md` D7 (submit is
 * the Boost gesture: two ordinary commands, never a `batch`), over Phase 1's Validation
 * "Component tier, wire bytes".
 *
 * ## Why this tier
 *
 * The repo has no jsdom/headless React renderer for this kind of assertion (see
 * `combatWindows/inspectorEconomy.test.ts`'s header for the convention), so the "component tier"
 * the tracker asks for is the exact functions `MechInspectorBody`/`NpcInspectorBody` call from
 * their `firePrepare` closures — {@link withLeadingActivation} and
 * {@link RemoteEncounterController.dispatchGesture} — driven against a **fake connection**, so what
 * is asserted is literally the bytes the browser would put on the wire, `held` payload included.
 *
 * The direct mirror of `preActivationBoostGesture.test.ts`: `boost` and `prepare` are the only two
 * command-channel members of the pre-activation gesture, and `withLeadingActivation` named both
 * from the start. Read that file's header for the shared rationale; this one covers only what is
 * Prepare-specific — the `held` record on the wire, and the two refusals `applyPrepare` owns that
 * Boost has no analogue for (already holding; not the active actor while another unit acts).
 *
 * The room-side half lives in `backend/src/preActivationFold.integration.test.ts` (Phase 1.7's
 * block, beside the 3.1 Boost one): that file proves the two commands run `activate_unit`'s
 * start-of-turn hook chain and a collapsed `batch` does **not**. Neither half is sufficient alone.
 *
 * ## Non-circularity
 *
 * Every "now works" pairs with a "still refused" from the same fixture: a ready, controlled mech's
 * Prepare leads with `activate_unit` **and** a mech that is not the active actor still sends
 * nothing at all; the acting mech sends `prepare` alone **and** an already-holding one sends
 * nothing. Asserting only the first halves would pass against a client that leads unconditionally
 * and a controller that never runs its local dry-run.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type HeldAction } from "@lancer-vtt/domain";
import {
  decode,
  unwrap,
  type EncounterClientMessage,
  type EncounterCommandMessage,
  type EncounterWelcomeMessage,
  type Participant,
} from "@lancer-vtt/shared";
import { RemoteEncounterController, type EncounterConnection } from "./remoteEncounterController";
import { withLeadingActivation } from "./activationPreview";

const ME = "actor-1";
const THEM = "actor-2";
const YOU: Participant = { id: ME, name: "Tester" };

/**
 * The hold the composer builds for a readied Skirmish — `weapon` is a `weaponInstanceKey`
 * (`"<mountIdx>:<slotIdx>"`, the same key `SkirmishChooser`'s cards carry and the same one the
 * `prepare-release` e2e seed uses), NOT a compendium id. `mount` is deliberately absent: no gate
 * reads it and the composer omits it.
 */
const HELD: HeldAction = { readiedActionId: "skirmish", weapon: "0:0", triggerText: "When a hostile moves adjacent, I shoot it" };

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
 * literal. The same arena `preActivationBoostGesture.test.ts` uses, so the two gestures are
 * compared against identical fixtures.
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

/** The command messages on the wire, in order. */
const wireCommands = (sent: EncounterClientMessage[]): EncounterCommandMessage[] =>
  sent.filter((m): m is EncounterCommandMessage => m.type === "encounter_command");

/**
 * The command TYPES on the wire, in order. `EncounterCommandMessage.command` is deliberately
 * `unknown` in `shared/` (the wire shape is fixed; the domain narrows it), so read the leaf type
 * through one cast here rather than at every assertion.
 */
const wireTypes = (sent: EncounterClientMessage[]): string[] =>
  wireCommands(sent).map((m) => (m.command as { type: string }).type);

/** The `seq` each command message carried, in order. */
const wireSeqs = (sent: EncounterClientMessage[]): number[] => wireCommands(sent).map((m) => m.seq);

const prepareFor = (id: string, held: HeldAction = HELD) =>
  ({ type: "prepare", actorId: ME, combatantId: id, held }) as const;

/** `state` with `who` mid-turn — driven through the real reducer, never a hand-built `turn`. */
const acting = (s: EncounterState, who: string): EncounterState =>
  unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: who })).state;

describe("withLeadingActivation — Prepare is the gesture builder's SECOND member (D7)", () => {
  test("a ready mech I control leads with a real `activate_unit`, and the pair is TWO ordinary commands", () => {
    const s = arena();
    const gesture = withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: prepareFor("mine") });

    expect(gesture.map((g) => g.type)).toEqual(["activate_unit", "prepare"]);
    expect(gesture[0]).toEqual({ type: "activate_unit", actorId: ME, combatantId: "mine", foldLead: true });
    // THE GOTCHA, at this tier: the builder must never emit a wrapper. The room routes by leaf
    // `command.type`, and a `batch` is not in `HOOKED_COMMAND_TYPE_RECORD`, so it skips BOTH hook
    // chains — `activate_unit`'s start-of-turn chain and `prepare`'s own `on_action_taken` hook.
    // See the backend file for the proof that it really does.
    expect(gesture.some((g) => g.type === "batch")).toBe(false);
  });

  test("STILL BARE — the acting mech is not folded twice; its Prepare goes alone", () => {
    const s = acting(arena(), "mine");
    expect(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: prepareFor("mine") }).map((g) => g.type)).toEqual(["prepare"]);
  });
});

describe("dispatchGesture — what actually reaches the wire (D7)", () => {
  test("the READY mech's Prepare sends TWO `encounter_command` messages, in order, seqs 1 and 2, and no `batch`", () => {
    const s = arena();
    const { c, sent } = booted(s);

    const result = c.dispatchGesture(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: prepareFor("mine") }));

    expect(result.ok).toBe(true);
    expect(wireTypes(sent)).toEqual(["activate_unit", "prepare"]);
    // Each carries its own seq — they are two settlements server-side, exactly as Boost's are.
    expect(wireSeqs(sent)).toEqual([1, 2]);
    expect(wireTypes(sent)).not.toContain("batch");
    // The `held` record reaches the wire verbatim — the composer's whole output, byte for byte.
    // `mount` is absent, not empty-string: the composer omits it and no gate reads it.
    expect(wireCommands(sent)[1]!.command).toEqual({ type: "prepare", actorId: ME, combatantId: "mine", held: HELD });
    // …and the optimistic local view already shows the turn open, the hold landed, and the Quick
    // action charged (`ACTIONS_PER_TURN` is 2, so one Prepare leaves one).
    expect(c.getSnapshot().state.activation.turn).toMatchObject({ phase: "acting", actor: "mine", budget: { actions: 1 } });
    expect(c.getSnapshot().state.activation.heldActions?.["mine"]).toEqual(HELD);
  });

  test("the ACTING mech's Prepare sends exactly ONE `encounter_command` — no invented activation", () => {
    const s = acting(arena(), "mine");
    const { c, sent } = booted(s);

    const result = c.dispatchGesture(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: prepareFor("mine") }));

    expect(result.ok).toBe(true);
    expect(wireTypes(sent)).toEqual(["prepare"]);
    expect(wireSeqs(sent)).toEqual([1]);
    expect(c.getSnapshot().state.activation.heldActions?.["mine"]).toEqual(HELD);
  });
});

describe("STILL REFUSED — the two walls `applyPrepare` owns, refused locally with NOTHING sent (D7)", () => {
  // The whole reason the lead exists is that `RemoteController.dispatch` surfaces a local reducer
  // rejection and does NOT send it. These two pin that the lead did not turn the composer into a
  // button that sends an illegal command and lets the server sort it out.

  test("an already-holding mech sends nothing — the hold is armed, and a second Prepare is refused before the wire", () => {
    // Seeded through the REAL reducer: activate, then land a hold. This is the state the composer
    // could still be mounted over if a player raced their own PREPARE press.
    let s = acting(arena(), "mine");
    s = unwrap(applyEncounter(s, prepareFor("mine"))).state;
    expect(s.activation.heldActions?.["mine"]).toEqual(HELD);
    const { c, sent } = booted(s);

    const result = c.dispatchGesture(withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: prepareFor("mine", { ...HELD, readiedActionId: "ram", weapon: undefined }) }));

    expect(result.ok).toBe(false);
    expect(wireTypes(sent)).toEqual([]);
    // The ORIGINAL hold is untouched — a refused re-Prepare must not clobber what is already held.
    expect(c.getSnapshot().state.activation.heldActions?.["mine"]).toEqual(HELD);
  });

  test("a mech that is NOT the active actor sends nothing, and is not handed an invented `activate_unit` either", () => {
    // `theirs` is mid-turn; `hostile` is on the other side, so `previewActivation` declines to
    // preview it and the gesture stays a bare `prepare` — which the domain reducer then refuses.
    const s = acting(arena(), "theirs");
    const { c, sent } = booted(s);

    const gesture = withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["hostile"]!, actorId: ME, command: prepareFor("hostile") });
    expect(gesture.map((g) => g.type)).toEqual(["prepare"]);

    const result = c.dispatchGesture(gesture);

    expect(result.ok).toBe(false);
    expect(wireTypes(sent)).toEqual([]);
    expect(c.getSnapshot().state.activation.heldActions?.["hostile"]).toBeUndefined();
    // …and `theirs` is still the active actor: a refused gesture changes nothing at all.
    expect(c.getSnapshot().state.activation.turn).toMatchObject({ phase: "acting", actor: "theirs" });
  });
});
