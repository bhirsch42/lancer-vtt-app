/**
 * **The auto-activation fold, proven at the room** (`projects/pre-activation-affordances.md`
 * Phase 1, D8 row 1).
 *
 * The seam is `EncounterRoom.handle` over `FakeSocket`s in a **gated** room
 * (`roleOf: (id) => id === "gm" ? "gm" : "player"`), and it is the highest boundary that can see
 * this at all: the role distinction **does not exist below the room** (`packages/rules` and
 * `packages/domain` have no notion of a caller), and none of it needs a browser. Precedent:
 * `activateCarrierOwnershipWall.integration.test.ts`, a wall proven at exactly this tier with a
 * player-attributed caller. `lvtt-player-credential` gave the CLI a real player credential
 * (`--as <slotId>` / `LVTT_AS`, resolved by `resolveCredential` in `cli/src/wsRoundTrip.ts`), so a
 * proof script covering the player half is no longer physically impossible — see
 * `cli/proofs/player-credential.test.ts` for the CLI-driven proof of the credential itself. No proof
 * script yet drives this file's specific fixtures (the drone/non-actor gap, the GM-carve-out arm
 * order) through a real server; that gap was out of `lvtt-player-credential`'s own scope (D6),
 * so this room-level file stays the only proof of them for now.
 *
 * ## What is being proven
 *
 * Before this project the RAW two-phase activation model was enforced for MOVEMENT and not for
 * ACTIONS: with nobody activated, `checkBudget` took its `turn.phase !== "acting"` bypass, every
 * referee family's `const acting = turn.phase === "acting"` was false, and `gatherReaction`
 * returned `NO_REACTION` outright. So a mech could attack repeatedly, spend nothing, record no
 * activation, and deal damage **nobody could Brace against**. The client's greyed-out ability bar
 * was the only wall.
 *
 * The room now decides three ways for an off-activation intent, and the fold is what closes it.
 * Both headline consequences the rot-check measured are pinned below: Skirmish's once-per-turn cap
 * now applies to a previously-unactivated attacker, and Brace is now genuinely offered.
 *
 * ## Non-circularity
 *
 * Every "now allowed" assertion is paired with a "still refused" from the SAME fixture — a ready
 * unit's action auto-activates AND an off-side / already-acted / non-actor unit's is still
 * rejected; a player is walled AND the GM still passes; a fold happens on a resolving action AND
 * does NOT happen on a rejected one. A file asserting only the first halves would pass against a
 * disposition hardcoded to `activate`, which is precisely the shape this must not have.
 *
 * ## The arm ORDER is pinned here, and it was not always
 *
 * `activationDisposition` shipped on 2026-08-28 with the GM arm checked FIRST, justified by "a GM
 * controls every unit". That is false — `controlsCombatant` is strict identity — and the suite as
 * first written was green under BOTH orderings, so nothing caught it. The pair that discriminates
 * them is "the GM does not control the unit ⇒ pass" beside "the GM's OWN slot controls the unit ⇒
 * activate"; only the second changes verdict when the arms are swapped. If you reorder the arms,
 * that test is what should go red. It was red-witnessed on landing.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { MELTDOWN_RESOURCE, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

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

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

type MechOpts = {
  slot?: string | null;
  side?: "pc" | "npc";
  x?: number;
  kind?: Combatant["kind"];
  /** Seed `current.resources` — the meltdown countdown the 3.1 block reads as its hook-chain witness. */
  resources?: Record<string, number>;
};

/**
 * The default defender: an **NPC-kind** target. Deliberate, and load-bearing for every test here
 * that is not about Brace — `REACTION_OFFERS`' Brace is eligible only when
 * `ctx.target.kind === "mech"`, so an NPC target keeps the resolution a single pass instead of
 * halting on a reaction round-trip. That it halts at all for a MECH target is the point of the
 * "BRACE is now offered" test below, which uses a mech defender on purpose.
 */
function npcTarget(id: string, x: number): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    tier: 1,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 3, size: 1, attackBonus: 0, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: null,
  };
}

function mech(id: string, opts: MechOpts = {}): Combatant {
  const { slot = null, side = "pc", x = 0, kind = "mech", resources } = opts;
  return {
    id,
    kind,
    name: id,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: side },
    current: { hp: 20, heat: 0, ...(resources ? { resources } : {}) },
    statuses: [],
    controllerSlotId: slot,
  };
}

/** A gated room with a GM socket and two player sockets (alice, bob). `dice` feeds every draw. */
function room(dice: number[], ...cs: Combatant[]) {
  const r = new EncounterRoom({
    encounterId: `fold-${Math.random()}`,
    initial: emptyEncounter("enc", "enc"),
    dice: scriptedDiceSource(dice),
    roleOf,
    overlay: SEED_OVERLAY,
  });
  const gm = new FakeSocket();
  const gmid = r.join(gm, "gm");
  const alice = new FakeSocket();
  const aliceId = r.join(alice, "alice");
  const bob = new FakeSocket();
  const bobId = r.join(bob, "bob");
  for (const c of cs) r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
  return { r, gm, gmid, alice, aliceId, bob, bobId };
}

/** A plain weaponless strike (the resolver's fallback 1d6 kinetic) from `atk` at `def`. */
function strike(r: EncounterRoom, callerId: string, atk = "atk"): void {
  r.handle(callerId, {
    type: "encounter_intent",
    intent: { type: "request_attack", attacker: atk, target: { kind: "unit", id: "def" }, accuracy: 0 },
  });
}

/**
 * An **Improvised Attack** (RAW Core p.71) — the melee action attack, which unlike the weaponless
 * fallback strike (reach 0, so a far target still passes) carries a real adjacency requirement.
 * That is what makes it the honest vehicle for D3's "an out-of-range attack rejects without
 * burning the unit's turn".
 */
function improvised(r: EncounterRoom, callerId: string, atk = "atk"): void {
  r.handle(callerId, {
    type: "encounter_intent",
    intent: { type: "request_attack", attacker: atk, target: { kind: "unit", id: "def" }, weapon: "act_improvised_attack", accuracy: 0 },
  });
}

// A d20 of 15 beats evasion 8; the fallback weapon then rolls 1d6 for damage. A FUNCTION, not a
// shared array — `scriptedDiceSource` consumes its stream, so a module-level constant would be
// drained by the first test and leave every later one rolling nothing.
const HIT = (): number[] => [15, 4, 15, 4, 15, 4];

describe("the room's three-way disposition — activate / reject / wave through (D2)", () => {
  test("READY ∧ CONTROLS ⇒ the room folds a real `activate_unit` and then resolves, in one gesture", () => {
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice" }), npcTarget("def", 1));
    expect(r.state.activation.turn.phase).toBe("idle"); // nobody has activated — the pre-state
    const ordinalBefore = r.state.activation.turnOrdinal;

    strike(r, aliceId);

    // The activation is REAL and recorded identically for every observer, not a client fiction.
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
    expect(r.state.activation.turnOrdinal).toBe(ordinalBefore + 1);
    // …and the action itself resolved.
    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20);
    expect(alice.last("encounter_command_rejected")).toBeUndefined();
    // The fold spends from the freshly minted budget — the activation is not decorative.
    expect(r.state.activation.turn).toMatchObject({ budget: { actions: 1 } });
  });

  test("PAIRED REFUSAL — a PLAYER acting through an OFF-SIDE unit is rejected: no activation, no damage", () => {
    // Same fixture shape, one field different: alice's unit is on the npc side while the pc side
    // holds the turn, so `perUnitState` reads `on_deck`, not `ready`.
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice", side: "npc" }), npcTarget("def", 1));
    strike(r, aliceId);

    expect(r.state.activation.turn.phase).toBe("idle");
    expect(r.state.activation.activated).toEqual([]);
    expect(r.state.combatants["def"]!.current.hp).toBe(20);
    const rejected = alice.last("encounter_command_rejected");
    expect(rejected).toBeDefined();
    expect(rejected!.category).toBe("economy");
    // Keyed on the DISPOSITION's own wording, not just "some rejection happened": a fold that
    // reached the reducer and was refused there would also relay a rejection, so a looser
    // assertion would stay green against a disposition hardcoded to `activate`.
    expect(rejected!.reason).toContain("atk cannot act right now");
  });

  test("PAIRED REFUSAL — a PLAYER acting through an ALREADY-ACTED unit is rejected", () => {
    const { r, alice, aliceId, gmid } = room(HIT(), mech("atk", { slot: "alice" }), npcTarget("def", 1));
    r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
    r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmid, combatantId: "atk" } });
    expect(r.state.activation.activated).toEqual(["atk"]);

    strike(r, aliceId);

    expect(r.state.combatants["def"]!.current.hp).toBe(20);
    expect(alice.last("encounter_command_rejected")!.reason).toContain("atk cannot act right now");
    // The refusal did NOT quietly re-activate the spent unit.
    expect(r.state.activation.turn.phase).toBe("idle");
  });

  test("PAIRED REFUSAL — a PLAYER acting through a NON-ACTOR it controls is rejected (the drone/object gap, closed server-side)", () => {
    // A `drone` is a character but never an actor, so `perUnitState` gives it no entry at all and
    // it can never read `ready`. This is what closes the generic `InspectorActionBar`'s ungated
    // Skirmish/Activate buttons from the server side — recorded as latent, not live: no shipped
    // drone carries a weapon today.
    const { r, alice, aliceId } = room(HIT(), mech("drone", { slot: "alice", kind: "drone" }), npcTarget("def", 1));
    strike(r, aliceId, "drone");

    expect(r.state.combatants["def"]!.current.hp).toBe(20);
    expect(alice.last("encounter_command_rejected")!.reason).toContain("drone cannot act right now");
    expect(r.state.activation.turn.phase).toBe("idle");
  });

  test("THE GM CARVE-OUT — an off-activation strike through a unit the GM does NOT control is waved through UNCHANGED: it resolves, and nothing is activated", () => {
    // This arm is why the 33 committed proof scripts that resolve attacks with nobody activated
    // stay green and untouched: those scripts invoke `lvtt` without `--as`/`LVTT_AS`, so they
    // authenticate as the GM by default (a player credential exists since `lvtt-player-credential`,
    // but none of those 33 opts into it), and those scripts' attackers are not assigned to the GM's
    // own slot. Note what this fixture pins and what it CANNOT pin — `atk` belongs to `alice`, so
    // `controls` is false for the GM here and this test would pass with the GM arm in either
    // position. The discriminating case is the next test.
    const { r, gm, gmid } = room(HIT(), mech("atk", { slot: "alice" }), npcTarget("def", 1));
    strike(r, gmid);

    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20); // it resolved
    expect(r.state.activation.turn.phase).toBe("idle"); // …and nothing was activated
    expect(r.state.activation.activated).toEqual([]);
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
  });

  test("ARM ORDER — a GM acting through a unit assigned to its OWN slot takes the `ready ∧ controls` arm and ACTIVATES", () => {
    // THE DISCRIMINATING CASE, and the whole reason it exists: D2's ladder puts `ready ∧ controls`
    // FIRST and the GM carve-out LAST, and until this fixture landed the suite was green under
    // both orderings — nothing pinned the order at all. The one-word difference from the test
    // above is `slot: "gm"`.
    //
    // Why this is the right behavior and not a leak in the carve-out: `controlsCombatant` is
    // strict identity (`controllerSlotId === actorId`, or a co-driver entry), so a GM does NOT
    // control every unit — it controls the units assigned to its own slot. A GM driving one of
    // THOSE is playing a unit, not adjudicating one, and RAW's two-phase model applies to it like
    // anybody else. The carve-out is for the units the GM is reaching into from outside.
    const { r, gm, gmid } = room(HIT(), mech("atk", { slot: "gm" }), npcTarget("def", 1));
    const ordinalBefore = r.state.activation.turnOrdinal;

    strike(r, gmid);

    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
    expect(r.state.activation.turnOrdinal).toBe(ordinalBefore + 1);
    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20);
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
  });

  test("PAIRED — an UN-GATED room does NOT fold even when the caller controls a ready unit, because the un-gated pass is its own arm above the ladder", () => {
    // The companion to the ordering test, and the reason `role === undefined` is written as a
    // separate early pass rather than folded into the GM check. D2 states the safety property as
    // "an un-gated room treats every caller as GM" — but with the GM arm in its correct LAST
    // position that framing no longer delivers it: an un-gated caller driving a unit it controls
    // would take `ready ∧ controls` and fold. Every direct-construction test in the repo depends
    // on it not doing that, so the early pass carries the property explicitly.
    const r = new EncounterRoom({
      encounterId: "fold-ungated-controlled",
      initial: emptyEncounter("enc", "enc"),
      dice: scriptedDiceSource(HIT()),
      overlay: SEED_OVERLAY,
    });
    const sock = new FakeSocket();
    const id = r.join(sock, "solo");
    for (const c of [mech("atk", { slot: "solo" }), npcTarget("def", 1)]) {
      r.handle(id, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: id, combatant: c } });
    }
    strike(r, id);

    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20); // it resolved
    expect(r.state.activation.turn.phase).toBe("idle"); // …and nothing was activated
    expect(r.state.activation.activated).toEqual([]);
  });

  test("PAIRED — an UN-GATED room (no `roleOf`) treats every caller as GM, so nothing changes for the direct-construction tier", () => {
    const r = new EncounterRoom({
      encounterId: "fold-ungated",
      initial: emptyEncounter("enc", "enc"),
      dice: scriptedDiceSource(HIT()),
      overlay: SEED_OVERLAY,
    });
    const sock = new FakeSocket();
    const id = r.join(sock, "anyone");
    for (const c of [mech("atk", { slot: "alice" }), npcTarget("def", 1)]) {
      r.handle(id, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: id, combatant: c } });
    }
    strike(r, id);

    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20);
    expect(r.state.activation.turn.phase).toBe("idle");
  });
});

describe("D3 — a rejected action must NOT commit the activation", () => {
  test("an OUT-OF-RANGE strike from a ready, controlled unit rejects and the unit keeps its turn", () => {
    // Same caller, same unit, same disposition as the accepting case above — the ONLY difference
    // is that the target is out of the fallback weapon's reach, so `refereeIntent` rejects.
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice" }), npcTarget("def", 25));
    const ordinalBefore = r.state.activation.turnOrdinal;

    improvised(r, aliceId);

    expect(alice.last("encounter_command_rejected")).toBeDefined();
    // THE ASSERTION THAT MATTERS: nothing was activated, and no turn was burned.
    expect(r.state.activation.turn.phase).toBe("idle");
    expect(r.state.activation.turnOrdinal).toBe(ordinalBefore);
    expect(r.state.activation.activated).toEqual([]);
  });

  test("PAIRED — the SAME verb, the SAME unit, the SAME caller, an ADJACENT target: the fold commits", () => {
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice" }), npcTarget("def", 1));
    improvised(r, aliceId);
    expect(alice.last("encounter_command_rejected")).toBeUndefined();
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
  });

  test("a rejected attack leaves NO history entry — the reject is a clean no-op, not a fold plus a rollback", () => {
    const { r, aliceId } = room(HIT(), mech("atk", { slot: "alice" }), npcTarget("def", 25));
    const before = r.retainedLog().length;
    improvised(r, aliceId);
    expect(r.retainedLog().length).toBe(before);
  });
});

describe("1.4 — a reaction is NEVER a fold trigger", () => {
  test("an out-of-turn REACTION attack does not activate its own unit", () => {
    // `intentCost` prices `reaction: true` as a reaction (it spends the global reaction slot, not
    // an action point), and `checkBudget` branches that arm ahead of its actor check. A reaction is
    // out-of-turn BY DEFINITION, so folding an activation for it would consume the unit's own turn
    // for responding to somebody else's.
    const { r, aliceId } = room(HIT(), mech("atk", { slot: "alice" }), npcTarget("def", 1));
    r.handle(aliceId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, reaction: true },
    });
    expect(r.state.activation.turn.phase).toBe("idle");
    expect(r.state.activation.turnOrdinal).toBe(0);
  });

  test("PAIRED — the SAME intent without `reaction: true` DOES fold, so the exemption is the flag and not the fixture", () => {
    const { r, aliceId } = room(HIT(), mech("atk", { slot: "alice" }), npcTarget("def", 1));
    strike(r, aliceId);
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
  });
});

describe("the two headline consequences the rot-check measured", () => {
  test("Skirmish's ONCE-PER-TURN cap now applies to a previously-unactivated attacker", () => {
    // Reproduced verbatim against a real ws server before this project: two mechs placed, nobody
    // activated, and the SAME attacker landed two Skirmishes in a row — indefinitely — because the
    // once-per-turn ledger lives inside `activation.turn`'s `acting` arm and did not exist while
    // idle.
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice" }), npcTarget("def", 1));
    strike(r, aliceId);
    const hpAfterFirst = r.state.combatants["def"]!.current.hp;
    expect(hpAfterFirst).toBeLessThan(20); // the first shot genuinely landed

    strike(r, aliceId);

    expect(r.state.combatants["def"]!.current.hp).toBe(hpAfterFirst); // the second did not
    expect(alice.last("encounter_command_rejected")!.reason).toContain("once per turn");
  });

  test("BRACE is now offered on damage that previously silently skipped it", () => {
    // `gatherReaction` returns NO_REACTION outright while `turn.phase !== "acting"`, so before the
    // fold a mech attacking without activating dealt damage nobody could Brace against — a player
    // could lose a defensive reaction they were entitled to and never know it happened.
    const { r, bob, aliceId } = room(HIT(), mech("atk", { slot: "alice" }), mech("def", { slot: "bob", side: "npc", x: 1 }));
    strike(r, aliceId);

    const prompt = bob.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.promptId).toBe("brace:def");
    expect(prompt!.prompt.who).toBe("def");
    // Halted for the round-trip: no damage has landed while the defender decides.
    expect(r.state.combatants["def"]!.current.hp).toBe(20);
  });

  test("PAIRED — the GM firing the SAME strike raises NO Brace offer and the damage lands immediately (the carve-out's cost, stated)", () => {
    // The GM arm waves through, so the resolution still runs on an idle turn and `gatherReaction`
    // is still inert for it. That is the documented, deliberate cost of the carve-out — not an
    // oversight — and pinning it here is what makes the previous test's green mean something.
    const { r, bob, gmid } = room(HIT(), mech("atk", { slot: "alice" }), mech("def", { slot: "bob", side: "npc", x: 1 }));
    strike(r, gmid);

    expect(bob.last("encounter_prompt")).toBeUndefined();
    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20);
  });
});

/**
 * **3.1 / 3.2 — the two COMMAND-channel members, and the `batch` trap.**
 *
 * Boost does not reach the room as an intent, so `activationDisposition` never sees it: it rides in
 * as an `encounter_command`, and `RemoteController.dispatch` refuses a locally-illegal one WITHOUT
 * sending it. The client therefore emits the activation the room would have folded, as **two
 * ordinary commands** (`frontend/src/lib/encounter/activationPreview.ts`'s `withLeadingActivation`
 * → `RemoteController.dispatchGesture`). This block is the room-side half of that claim: it drives
 * the room with the exact pair the client sends, and pins the reason the pair must stay a pair.
 */
describe("3.1 — the pre-activation Boost gesture at the room, and why it is never a `batch`", () => {
  /** The two ordinary commands `withLeadingActivation` produces, each as its own `encounter_command`. */
  function boostGesture(r: EncounterRoom, callerId: string, id = "atk"): void {
    r.handle(callerId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: callerId, combatantId: id } });
    r.handle(callerId, { type: "encounter_command", seq: 2, command: { type: "boost", actorId: callerId, combatantId: id } });
  }

  test("a PLAYER's two-command gesture on a ready unit activates, Boosts, AND runs `activate_unit`'s start-of-turn hook chain", () => {
    // The meltdown countdown is the chain's cheapest dice-free witness: `refereeCommand`'s
    // `activate_unit` chain ticks it by 1 at the start of the melting-down mech's turn. Nothing
    // else in this fixture touches it.
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice", resources: { [MELTDOWN_RESOURCE]: 3 } }), npcTarget("def", 1));
    expect(r.state.activation.turn.phase).toBe("idle");

    boostGesture(r, aliceId);

    expect(alice.last("encounter_command_rejected")).toBeUndefined();
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
    // The Boost landed: a Quick action spent out of the freshly minted budget, +SPEED of move.
    expect(r.state.activation.turn).toMatchObject({ budget: { actions: 1, move: 8 } });
    // THE ASSERTION THE GOTCHA IS ABOUT — the start-of-turn chain actually ran.
    expect(r.state.combatants["atk"]!.current.resources?.[MELTDOWN_RESOURCE]).toBe(2);
  });

  test("THE GOTCHA, PROVEN — the SAME two commands collapsed into a `batch` still apply, and SILENTLY SKIP the hook chain", () => {
    // The room's `handle` routes by leaf `command.type`. `batch` is not a member of
    // `HOOKED_COMMAND_TYPE_RECORD`, so it falls through to plain `applyCommand`: the state moves
    // exactly as above, nothing is rejected, the suite would be green — and `activate_unit`'s
    // start-of-turn chain never runs. That is why `dispatchGesture` sends ordinary commands and
    // why nobody may "tidy" them into one. If this test ever goes green on the countdown, either
    // the room learned to walk a batch's children through their hooks (delete this test) or
    // somebody collapsed the gesture (do not).
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice", resources: { [MELTDOWN_RESOURCE]: 3 } }), npcTarget("def", 1));

    r.handle(aliceId, {
      type: "encounter_command",
      seq: 1,
      command: {
        type: "batch",
        commands: [
          { type: "activate_unit", actorId: aliceId, combatantId: "atk" },
          { type: "boost", actorId: aliceId, combatantId: "atk" },
        ],
      },
    });

    // It applied — this is not a permission refusal dressed up as a skipped hook.
    expect(alice.last("encounter_command_rejected")).toBeUndefined();
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { actions: 1, move: 8 } });
    // …and the countdown never ticked.
    expect(r.state.combatants["atk"]!.current.resources?.[MELTDOWN_RESOURCE]).toBe(3);
  });

  test("PAIRED REFUSAL — the same gesture on an OFF-SIDE unit is refused at BOTH commands, and nothing moves", () => {
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice", side: "npc", resources: { [MELTDOWN_RESOURCE]: 3 } }), npcTarget("def", 1));

    boostGesture(r, aliceId);

    expect(r.state.activation.turn.phase).toBe("idle");
    expect(r.state.combatants["atk"]!.current.resources?.[MELTDOWN_RESOURCE]).toBe(3);
    const rejections = alice.received.filter((m) => m.type === "encounter_command_rejected");
    expect(rejections.length).toBe(2);
  });
});

/**
 * **The PREPARE gesture at the room** (`projects/prepare-hold-browser-arming.md` Phase 1, D7).
 *
 * The browser's new PREPARE composer commits through the SAME two-command gesture the Boost block
 * above pins — `withLeadingActivation` → `dispatchGesture`, an `activate_unit` followed by an
 * ordinary `prepare`, never a `batch`. `prepare` is a command, not an intent, so (exactly like
 * Boost) `activationDisposition` never sees it and the client has to emit the activation the room
 * would otherwise have folded. `frontend/src/lib/encounter/prepareGesture.test.ts` pins the wire
 * bytes the client emits; this block is the room-side half — that those bytes land the hold, charge
 * the Quick, and run the start-of-turn chain — plus the `batch` collapse that silently does not.
 *
 * The hold is a **Ram**: it is the preparable verb that names no weapon (`act_ram` is implied by the
 * id), and this file's `mech()` fixture freezes no `base.weapons`, so a Skirmish hold would be
 * refused by `checkPreparableHold`'s weapon-required rule for reasons that have nothing to do with
 * the gesture under test.
 */
describe("3.3 — the pre-activation PREPARE gesture at the room, and the same `batch` trap", () => {
  const HELD = { readiedActionId: "ram", triggerText: "When it steps adjacent, then ram it" };

  /** The two ordinary commands `withLeadingActivation` produces for a PREPARE commit. */
  function prepareGesture(r: EncounterRoom, callerId: string, id = "atk"): void {
    r.handle(callerId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: callerId, combatantId: id } });
    r.handle(callerId, { type: "encounter_command", seq: 2, command: { type: "prepare", actorId: callerId, combatantId: id, held: HELD } });
  }

  test("a PLAYER's two-command gesture on a ready unit activates, lands the hold, charges a Quick, AND runs the start-of-turn hook chain", () => {
    // Same dice-free witness the Boost block uses: `refereeCommand`'s `activate_unit` chain ticks
    // the meltdown countdown by 1 at the start of the melting-down mech's turn, and nothing else in
    // this fixture touches it.
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice", resources: { [MELTDOWN_RESOURCE]: 3 } }), npcTarget("def", 1));
    expect(r.state.activation.turn.phase).toBe("idle");
    expect(r.state.activation.heldActions["atk"]).toBeUndefined();

    prepareGesture(r, aliceId);

    expect(alice.last("encounter_command_rejected")).toBeUndefined();
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
    // The hold landed, verbatim — this is the record `PreparedHoldPanel` renders and `resolveRelease`
    // id-matches against.
    expect(r.state.activation.heldActions["atk"]).toEqual(HELD);
    // One Quick charged out of the freshly minted budget, and movement untouched (a hold is not a
    // Boost — the pair above spends the same Quick and moves, this one must not).
    expect(r.state.activation.turn).toMatchObject({ budget: { actions: 1, move: 4 } });
    // THE ASSERTION THE GOTCHA IS ABOUT — the start-of-turn chain actually ran.
    expect(r.state.combatants["atk"]!.current.resources?.[MELTDOWN_RESOURCE]).toBe(2);
  });

  test("THE GOTCHA, PROVEN — the SAME two commands collapsed into a `batch` still land the hold, and SILENTLY SKIP the hook chain", () => {
    // `batch` is not in `HOOKED_COMMAND_TYPE_RECORD`, so the room routes it to plain `applyCommand`:
    // the hold appears, the Quick is charged, nothing is rejected, a suite reading only those would
    // be green — and neither `activate_unit`'s start-of-turn chain nor `prepare`'s own
    // `on_action_taken` hook for the readied id ever runs. That is why the composer dispatches two
    // ordinary commands and why nobody may "tidy" them into one.
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice", resources: { [MELTDOWN_RESOURCE]: 3 } }), npcTarget("def", 1));

    r.handle(aliceId, {
      type: "encounter_command",
      seq: 1,
      command: {
        type: "batch",
        commands: [
          { type: "activate_unit", actorId: aliceId, combatantId: "atk" },
          { type: "prepare", actorId: aliceId, combatantId: "atk", held: HELD },
        ],
      },
    });

    // It applied — this is not a permission refusal dressed up as a skipped hook.
    expect(alice.last("encounter_command_rejected")).toBeUndefined();
    expect(r.state.activation.heldActions["atk"]).toEqual(HELD);
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { actions: 1, move: 4 } });
    // …and the countdown never ticked.
    expect(r.state.combatants["atk"]!.current.resources?.[MELTDOWN_RESOURCE]).toBe(3);
  });

  test("PAIRED REFUSAL — the same gesture on an OFF-SIDE unit is refused at BOTH commands, and no hold is armed", () => {
    const { r, alice, aliceId } = room(HIT(), mech("atk", { slot: "alice", side: "npc", resources: { [MELTDOWN_RESOURCE]: 3 } }), npcTarget("def", 1));

    prepareGesture(r, aliceId);

    expect(r.state.activation.turn.phase).toBe("idle");
    expect(r.state.activation.heldActions["atk"]).toBeUndefined();
    expect(r.state.combatants["atk"]!.current.resources?.[MELTDOWN_RESOURCE]).toBe(3);
    const rejections = alice.received.filter((m) => m.type === "encounter_command_rejected");
    expect(rejections.length).toBe(2);
  });
});

/**
 * **3.2 — the race the client-side rejection coalescing exists for.**
 *
 * This is the fixture, not the fix: the fix is client-side (`RemoteController.coalesceRejection`,
 * proven in `frontend/src/lib/encounter/preActivationBoostGesture.test.ts`, which quotes the two
 * reasons this test pins). What is proven HERE is that the room genuinely relays them in this
 * order, so the client's single latest-wins rejection slot really would show the player the
 * consequence instead of the cause.
 */
describe("3.2 — two ready units race for the same activation", () => {
  test("the loser is rejected TWICE, cause first and consequence second", () => {
    // Both mechs are PC-side, un-acted, and controlled by DIFFERENT players — so both are `ready`
    // and both bars are live at once. That is the state this whole project creates, and the race
    // is its direct consequence.
    const { r, bob, aliceId, bobId } = room(HIT(), mech("A", { slot: "alice" }), mech("B", { slot: "bob", x: 2 }));

    // Interleaved exactly as two clients that have not yet seen each other's broadcast would send.
    r.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aliceId, combatantId: "A" } });
    r.handle(bobId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: bobId, combatantId: "B" } });
    r.handle(aliceId, { type: "encounter_command", seq: 2, command: { type: "boost", actorId: aliceId, combatantId: "A" } });
    r.handle(bobId, { type: "encounter_command", seq: 2, command: { type: "boost", actorId: bobId, combatantId: "B" } });

    // Alice won outright.
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "A", budget: { actions: 1, move: 8 } });

    const rejections = bob.received.filter((m) => m.type === "encounter_command_rejected");
    expect(rejections.length).toBe(2);
    // The CAUSE — somebody else got the activation.
    expect(rejections[0]!.reason).toContain("A is mid-turn");
    // The CONSEQUENCE — a restatement, and the one a latest-wins slot would show the player.
    expect(rejections[1]!.reason).toContain("is not the active actor");
  });

  test("PAIRED — the WINNER is rejected not at all, so the pair above is the race and not the fixture", () => {
    const { r, alice, aliceId, bobId } = room(HIT(), mech("A", { slot: "alice" }), mech("B", { slot: "bob", x: 2 }));
    r.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aliceId, combatantId: "A" } });
    r.handle(bobId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: bobId, combatantId: "B" } });
    r.handle(aliceId, { type: "encounter_command", seq: 2, command: { type: "boost", actorId: aliceId, combatantId: "A" } });
    expect(alice.received.filter((m) => m.type === "encounter_command_rejected").length).toBe(0);
  });
});
