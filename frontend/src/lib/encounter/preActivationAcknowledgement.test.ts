/**
 * **The auto-activation acknowledgement, at the controller** — `projects/pre-activation-affordances.md`
 * 4.1, over the Phase 4 ruling (transient, non-blocking, no dismissal, **auto-activations only**).
 *
 * ## Why this tier, and what only it can see
 *
 * The repo has no jsdom/headless React renderer (see `combatWindows/inspectorEconomy.test.ts`'s
 * header for the convention), so the "component tier" the tracker asks for is the exact functions
 * the browser calls — {@link RemoteEncounterController.sendIntent} / {@link
 * RemoteEncounterController.dispatchMove} / {@link RemoteEncounterController.dispatchGesture}, and
 * the `encounter_change` reconcile — driven against a **fake connection**.
 *
 * `./autoActivationNotice.test.ts` pins what *"the fold landed"* means, purely. It cannot see the
 * claim this file exists for, because a folded `activate_unit` and an explicitly pressed one leave
 * the state **identical**: the only difference is which call site armed the acknowledgement. That
 * is the tracker's own paired opposite —
 *
 * > *it **fires** on the folded activation and **does not fire** on an explicit one. That pairing is
 * > the whole test; a version asserting only "it fires" passes against a component hardcoded to
 * > always fire.*
 *
 * — and it is asserted for each of the three auto-activating channels beside the explicit press
 * they must stay silent for.
 *
 * ## The other refusals asserted here
 *
 * - **A rejected gesture acknowledges nothing** (D3: a rejected or no-op action must not commit the
 *   activation). Announcing a turn the room declined to open would be worse than saying nothing.
 * - **A drag the fold declines sends nothing and arms nothing** — the D7 branch, where a stale
 *   candidate would later fire on an unrelated change.
 * - **A candidate survives an unrelated change** (`hold`), so the acknowledgement is not lost to
 *   another client's traffic arriving first.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import {
  decode,
  unwrap,
  type EncounterChangeMessage,
  type EncounterClientMessage,
  type EncounterWelcomeMessage,
  type Participant,
} from "@lancer-vtt/shared";
import { RemoteEncounterController, type EncounterConnection } from "./remoteEncounterController";
import { withLeadingActivation } from "./activationPreview";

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
    pos: squareCell(1, 1),
    ...over,
  };
}

/**
 * Two PC mechs on MY slot (one of which the fixtures spend), one on the other player's slot, and an
 * NPC-side body — built through the real reducer, so `activation` is whatever `add_combatant`
 * actually produces rather than a hand-rolled literal.
 */
function arena(): EncounterState {
  let s = emptyEncounter("enc-1", "Fight");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  for (const c of [
    unit("mine", { controllerSlotId: ME, pos: squareCell(2, 2) }),
    unit("second", { controllerSlotId: ME, pos: squareCell(4, 4) }),
    unit("theirs", { controllerSlotId: THEM, pos: squareCell(6, 6) }),
    unit("hostile", { pos: squareCell(8, 8), base: { ...unit("x").base, allegiance: "npc" } }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

const play = (s: EncounterState, type: "activate_unit" | "end_turn", combatantId: string): EncounterState =>
  unwrap(applyEncounter(s, { type, actorId: "gm", combatantId })).state;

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

/** The authoritative broadcast the server would send after `state` became the room's truth. */
const change = (state: EncounterState, watermark = 1): EncounterChangeMessage => ({
  type: "encounter_change",
  state,
  events: [],
  watermark,
});

/** The intent channel's representative gesture: firing a weapon (`resolutionSource` → `attacker`). */
const fireIntent = (attacker: string) =>
  ({ type: "request_attack", attacker, target: { kind: "unit", id: "hostile" }, weapon: "mw_assault_rifle", accuracy: 0 }) as const;

const boostFor = (id: string) => ({ type: "boost", actorId: ME, combatantId: id }) as const;

describe("the auto-activation acknowledgement fires on a FOLDED activation (4.1)", () => {
  test("the INTENT channel: firing a ready mech I control acknowledges the turn the room opened", () => {
    const { c } = booted(arena());

    c.sendIntent(fireIntent("mine"));
    expect(c.autoActivation).toBeNull(); // nothing is claimed until the SERVER says the turn opened

    c.handle(change(play(arena(), "activate_unit", "mine")));

    expect(c.autoActivation?.combatantId).toBe("mine");
  });

  test("the DRAG channel: a pre-activation move acknowledges the fold the server ran for it", () => {
    const { c } = booted(arena());

    expect(c.dispatchMove("mine", squareCell(3, 2)).ok).toBe(true);
    c.handle(change(play(arena(), "activate_unit", "mine")));

    expect(c.autoActivation?.combatantId).toBe("mine");
  });

  test("the COMMAND channel: the D6 Boost pair acknowledges, because the player pressed BOOST and not ACTIVATE TURN", () => {
    const s = arena();
    const { c } = booted(s);

    const gesture = withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: boostFor("mine") });
    expect(gesture.map((g) => g.type)).toEqual(["activate_unit", "boost"]); // the fixture is the real pair
    expect(c.dispatchGesture(gesture).ok).toBe(true);
    c.handle(change(play(arena(), "activate_unit", "mine"), 2));

    expect(c.autoActivation?.combatantId).toBe("mine");
  });

  test("a REPEAT auto-activation mints a fresh notice with a higher seq, so the card re-shows", () => {
    // An ELITE/ULTRA's second activation, or the same mech again next round: the renderer keys its
    // dwell timer on the notice OBJECT, so a stale one would never replay.
    const { c } = booted(arena());

    c.sendIntent(fireIntent("mine"));
    c.handle(change(play(arena(), "activate_unit", "mine")));
    const first = c.autoActivation;
    c.handle(change(arena(), 2)); // the turn closed again
    c.sendIntent(fireIntent("mine"));
    c.handle(change(play(arena(), "activate_unit", "mine"), 3));

    expect(first).not.toBeNull();
    expect(c.autoActivation?.seq).toBeGreaterThan(first!.seq);
  });

  test("a candidate SURVIVES an unrelated change and still acknowledges when our own resolution lands", () => {
    // Between the click and the resolution broadcast, any other client's change can arrive first.
    // Consuming the candidate on the first change to land would lose the acknowledgement for the
    // gesture that earned it.
    const { c } = booted(arena());

    c.sendIntent(fireIntent("mine"));
    c.handle(change(arena(), 1)); // somebody else moved; `mine` is still `"ready"`
    expect(c.autoActivation).toBeNull();
    c.handle(change(play(arena(), "activate_unit", "mine"), 2));

    expect(c.autoActivation?.combatantId).toBe("mine");
  });
});

describe("…and STAYS SILENT on an activation the player asked for, or one that never happened (4.1)", () => {
  test("THE PAIRED OPPOSITE — an EXPLICIT `activate_unit` acknowledges NOTHING, though the state it lands is identical", () => {
    // The inspector header's START TURN and PASS call `dispatch`, never `sendIntent` /
    // `dispatchMove` / `dispatchGesture`. Nothing on the wire or in the resulting state
    // distinguishes this from the folded case above — only the call site does. Without this test,
    // a controller that acknowledged every activation would pass every assertion in the block above.
    const { c } = booted(arena());

    expect(c.dispatch({ type: "activate_unit", actorId: ME, combatantId: "mine" }).ok).toBe(true);
    c.handle(change(play(arena(), "activate_unit", "mine")));

    expect(c.autoActivation).toBeNull();
  });

  test("a REJECTED gesture acknowledges nothing — D3: a refused action must not commit the activation", () => {
    const s = arena();
    const { c } = booted(s);

    const gesture = withLeadingActivation({ isGm: false, state: s, combatant: s.combatants["mine"]!, actorId: ME, command: boostFor("mine") });
    c.dispatchGesture(gesture);
    // The race was lost: the room refused the lead, so no turn opened and there is nothing to say.
    c.handle({ type: "encounter_command_rejected", reason: "second is mid-turn", category: "economy", watermark: 1 });
    c.handle(change(play(arena(), "activate_unit", "second"), 2));
    expect(c.autoActivation).toBeNull();

  });

  test("a rejection with NO broadcast behind it still disarms — the candidate must not outlive its own gesture", () => {
    // The narrow, real sequence that the change-path's own `drop` arm cannot cover: a refused
    // intent produces `encounter_command_rejected` and **no** `encounter_change` at all (the base
    // controller's own note: the reject is the only signal that ever advances the queue for a lone
    // rejection with zero subsequent traffic). D3's out-of-range case is exactly this — the unit is
    // still `"ready"` and the turn is still idle afterwards. If the player then gives up and presses
    // ACTIVATE TURN deliberately, a candidate that survived its own rejection would acknowledge a
    // press they just made — the one thing the ruling rules out.
    const { c } = booted(arena());

    c.sendIntent(fireIntent("mine"));
    c.handle({ type: "encounter_command_rejected", reason: "target out of range", category: "range", watermark: 1 });
    c.dispatch({ type: "activate_unit", actorId: ME, combatantId: "mine" });
    c.handle(change(play(arena(), "activate_unit", "mine"), 2));

    expect(c.autoActivation).toBeNull();
  });

  test("a drag the fold DECLINES sends nothing and arms nothing — the D7 branch", () => {
    // `second` already took its turn, so `previewIfControlled` declines to preview it and
    // `dispatchMove`'s dry-run refuses locally. A candidate armed here would fire later, on an
    // unrelated change, for a gesture that never reached the wire.
    const spent = play(play(arena(), "activate_unit", "second"), "end_turn", "second");
    const { c, sent } = booted(spent);

    expect(c.dispatchMove("second", squareCell(5, 4)).ok).toBe(false);
    expect(sent).toEqual([]);
    // Any unrelated authoritative change: after the half-round the pick sits with the NPC side, so
    // this is a real one the reducer will produce rather than a hand-forced state.
    c.handle(change(play(spent, "activate_unit", "hostile"), 1));

    expect(c.autoActivation).toBeNull();
  });

  test("a drag refused while it is the OTHER side's turn disarms too — the candidate must not survive into the next round", () => {
    // The `dispatchMove` counterpart of the lone-rejection case above, and the one that is easy to
    // get wrong: this refusal is CLIENT-side (the D7 branch, nothing reaches the wire), so no
    // rejection message ever arrives to clean up after it. The very next change is the NPC ending
    // its turn — which makes `mine` `"ready"` again, i.e. `hold`, not `drop` — so a candidate armed
    // on the refused drag survives into the player's own deliberate ACTIVATE TURN press and
    // acknowledges it.
    // Reached by playing real turns, not by state fiat: one PC acts and ends, which alternates the
    // pick to the NPC side, and the NPC activates. `mine` is `on_deck` for the whole of that.
    const npcTurn = play(play(play(arena(), "activate_unit", "second"), "end_turn", "second"), "activate_unit", "hostile");
    const { c, sent } = booted(npcTurn);

    expect(c.dispatchMove("mine", squareCell(3, 2)).ok).toBe(false);
    expect(sent).toEqual([]);
    const handedBack = play(npcTurn, "end_turn", "hostile");
    c.handle(change(handedBack, 1));
    c.dispatch({ type: "activate_unit", actorId: ME, combatantId: "mine" });
    c.handle(change(play(handedBack, "activate_unit", "mine"), 2));

    expect(c.autoActivation).toBeNull();
  });

  test("acting through a unit I do NOT control arms nothing — `controlsCombatant`, never the GM-inclusive `canControl`", () => {
    // The same strict-identity gate every other pre-activation affordance uses (D4). A viewer who
    // does not control the unit is not the client whose gesture folded anything, so it must not be
    // told the turn opened "for it" — this is also what keeps the acknowledgement local to the
    // acting client in the two-client e2e.
    const { c } = booted(arena());

    c.sendIntent(fireIntent("theirs"));
    c.handle(change(play(arena(), "activate_unit", "theirs")));

    expect(c.autoActivation).toBeNull();
  });

  test("a ONE-command `dispatchGesture` is just a dispatch, so a lone `activate_unit` through it arms nothing either", () => {
    // `dispatchGesture`'s own contract: *"a one-command gesture is just a dispatch."* What makes an
    // `activate_unit` an AUTO-activation is that it LEADS something — it is the activation the room
    // would have folded in front of a real action. On its own it is an explicit press however it
    // was routed, and must stay as silent as one made through `dispatch`.
    const { c } = booted(arena());

    expect(c.dispatchGesture([{ type: "activate_unit", actorId: ME, combatantId: "mine" }]).ok).toBe(true);
    c.handle(change(play(arena(), "activate_unit", "mine")));

    expect(c.autoActivation).toBeNull();
  });

  test("a fresh welcome clears both the candidate and a landed acknowledgement — a new socket is a new session", () => {
    const { c } = booted(arena());

    c.sendIntent(fireIntent("mine"));
    c.handle(change(play(arena(), "activate_unit", "mine")));
    expect(c.autoActivation).not.toBeNull();

    c.handle(welcome(arena()));

    expect(c.autoActivation).toBeNull();
  });
});
