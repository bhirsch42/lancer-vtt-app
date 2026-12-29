/**
 * The shared encounter undo stack + GM full rewind, PLUS the player
 * top-of-own-stack-within-activation exception, driven through the real `EncounterRoom`
 * over a GATED room (GM + two players, `roleOf` wired) with FakeSockets — no real
 * websocket is needed to exercise the room's real gate/history/broadcast plumbing.
 *
 *   - **shared GM rewind**: commands issued by MULTIPLE actors (GM + two players) walk
 *     back as ONE linear history via a single GM undo stream, coherent at every step —
 *     not per-actor splinters.
 *   - **annotation isolation**: a player's annotation undo reverses only their OWN
 *     annotation and never touches the shared gameplay stack; a GM gameplay undo never
 *     touches annotations.
 *   - **the player-cannot-gameplay-undo wall, specifically the not-in-an-activation
 *     case**: in two of the tests below neither player ever activates a unit
 *     (`activation.turn` stays `idle` throughout), so under the predicate ("top entry is
 *     theirs AND within their CURRENT activation") they are refused on the activation
 *     branch specifically, not by a blanket GM-only wall.
 *   - a player undoes their OWN just-issued action (shared stack top, theirs, their
 *     activation open) → **succeeds**, redo symmetric.
 *   - the SAME player is **refused** once a LATER command (here, the GM's) sits on the
 *     shared stack's top — and, load-bearing, their own EARLIER action stays exactly as
 *     they left it (no reach-through to a deeper entry that IS theirs — the LIFO-purity
 *     proof: only the top is ever even consulted).
 *   - the SAME player is **refused** once their OWN activation ends (`end_turn`), even
 *     though the shared stack's top is by then their OWN `end_turn` inverse — the
 *     activation-open check is a SEPARATE, independent gate from top-ownership.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type Annotation } from "@lancer-vtt/domain";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoleOf, type RoomSocket } from "./encounterRoom";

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
}

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

/** A plain mech controlled by `slot` (or GM-owned/uncontrolled when `null`). */
function owned(id: string, slot: string | null): Combatant {
  return {
    id, kind: "mech", name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
  };
}

/** A minimal freehand stroke authored by `slot`. */
function stroke(id: string, slot: string): Annotation {
  return { id, kind: "freehand", points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], color: "cyan", authorSlotId: slot };
}

/** A gated room: GM + alice (owns amech) + bob (owns bmech). */
function setupRoom() {
  const room = new EncounterRoom({ encounterId: "shared", initial: emptyEncounter("shared", "shared"), roleOf });
  const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  const bobId = room.join(bob, "bob");
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("amech", "alice") } });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("bmech", "bob") } });
  return { room, gm, alice, bob, gmid, aliceId, bobId };
}

describe("encounter-shared-undo Phase 2 — shared GM rewind", () => {
  test("commands from the GM + two players walk back as ONE linear history via a single GM undo stream, coherent at every step", () => {
    const { room, gm, gmid, aliceId, bobId } = setupRoom();

    // GM sets amech's HP.
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: gmid, combatantId: "amech", hp: 15 } });
    expect(room.state.combatants["amech"]!.current.hp).toBe(15);

    // Alice (owns amech) sets her OWN mech's heat — allowed by the gate (she controls it).
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "set_heat", actorId: aliceId, combatantId: "amech", heat: 3 } });
    expect(room.state.combatants["amech"]!.current.heat).toBe(3);

    // Bob (owns bmech) sets his OWN mech's HP.
    room.handle(bobId, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: bobId, combatantId: "bmech", hp: 10 } });
    expect(room.state.combatants["bmech"]!.current.hp).toBe(10);

    // The GM's single undo stream walks the WHOLE cross-actor sequence back, in reverse
    // order, coherent at every step — proving one shared history, not per-actor splinters.
    room.handle(gmid, { type: "encounter_undo" }); // undoes bob's set_hp
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
    expect(room.state.combatants["amech"]!.current.heat).toBe(3); // untouched yet
    expect(room.state.combatants["amech"]!.current.hp).toBe(15); // untouched yet

    room.handle(gmid, { type: "encounter_undo" }); // undoes alice's set_heat
    expect(room.state.combatants["amech"]!.current.heat).toBe(0);
    expect(room.state.combatants["amech"]!.current.hp).toBe(15); // untouched yet

    room.handle(gmid, { type: "encounter_undo" }); // undoes the GM's own set_hp
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);
    // The GM's `undo_state` still says more can be undone — the setup's own two
    // `add_combatant`s are still further down the SAME shared stack (proof there is
    // truly one continuous history, not a scope that emptied after 3 entries).
    expect(gm.last("undo_state")!.canUndo).toBe(true);

    // Redo walks it all back forward, in the SAME reverse-of-reverse order.
    room.handle(gmid, { type: "encounter_redo" });
    expect(room.state.combatants["amech"]!.current.hp).toBe(15);
    room.handle(gmid, { type: "encounter_redo" });
    expect(room.state.combatants["amech"]!.current.heat).toBe(3);
    room.handle(gmid, { type: "encounter_redo" });
    expect(room.state.combatants["bmech"]!.current.hp).toBe(10);
  });
});

describe("encounter-shared-undo Phase 2 — annotation isolation", () => {
  test("a player's annotation undo reverses only their OWN annotation, never the shared gameplay stack", () => {
    const { room, aliceId, bobId } = setupRoom();

    // A gameplay command lands on the shared stack first.
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aliceId, combatantId: "amech", hp: 12 } });
    expect(room.state.combatants["amech"]!.current.hp).toBe(12);

    // Alice draws her own annotation.
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "add_annotation", actorId: aliceId, annotation: stroke("a1", "alice") } });
    expect(room.state.annotations!["a1"]).toBeDefined();

    // Bob draws his own annotation too.
    room.handle(bobId, { type: "encounter_command", seq: 1, command: { type: "add_annotation", actorId: bobId, annotation: stroke("b1", "bob") } });
    expect(room.state.annotations!["b1"]).toBeDefined();

    // Alice undoes — reverses ONLY her own annotation. Bob's annotation and the earlier
    // shared gameplay set_hp are both untouched.
    room.handle(aliceId, { type: "encounter_undo" });
    expect(room.state.annotations!["a1"]).toBeUndefined();
    expect(room.state.annotations!["b1"]).toBeDefined();
    expect(room.state.combatants["amech"]!.current.hp).toBe(12);

    // Bob undoes — reverses ONLY his own annotation.
    room.handle(bobId, { type: "encounter_undo" });
    expect(room.state.annotations!["b1"]).toBeUndefined();
    expect(room.state.combatants["amech"]!.current.hp).toBe(12);
  });

  test("a GM gameplay undo never touches a live annotation", () => {
    const { room, gmid, aliceId } = setupRoom();

    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: gmid, combatantId: "amech", hp: 15 } });
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "add_annotation", actorId: aliceId, annotation: stroke("a1", "alice") } });
    expect(room.state.annotations!["a1"]).toBeDefined();

    // The GM's gameplay undo pops the shared stack's top (its own set_hp) — the
    // annotation, on its own separate `annotation:alice` scope, is untouched.
    room.handle(gmid, { type: "encounter_undo" });
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);
    expect(room.state.annotations!["a1"]).toBeDefined();
  });
});

describe("encounter-shared-undo Phase 2/3 — the player-cannot-gameplay-undo wall, the not-in-an-activation branch", () => {
  test("a player's gameplay undo is REFUSED while she has no open activation — Phase 3's activation-open predicate is false throughout (no `activate_unit` was ever issued)", () => {
    const { room, aliceId } = setupRoom();

    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aliceId, combatantId: "amech", hp: 12 } });
    expect(room.state.combatants["amech"]!.current.hp).toBe(12);

    // Alice's OWN `encounter_undo` request: the shared stack's top IS hers (the set_hp
    // she just issued), but she has no open activation (`activation.turn` is still
    // `idle` — nobody has activated), so Phase 3's exception doesn't apply. She
    // resolves to HER annotation scope (empty — she hasn't drawn anything): a no-op.
    // Her gameplay edit stays applied, unreversed — this IS the wall, not a bug.
    room.handle(aliceId, { type: "encounter_undo" });
    expect(room.state.combatants["amech"]!.current.hp).toBe(12);
  });

  test("a player's gameplay undo stays refused (still no open activation) even after the player draws (and could undo) their own annotation", () => {
    const { room, aliceId } = setupRoom();

    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aliceId, combatantId: "amech", hp: 12 } });
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "add_annotation", actorId: aliceId, annotation: stroke("a1", "alice") } });

    // First undo: her own annotation scope's top — the annotation — reverses.
    room.handle(aliceId, { type: "encounter_undo" });
    expect(room.state.annotations!["a1"]).toBeUndefined();

    // A second undo from the SAME player still resolves to her (now-empty) annotation
    // scope — never the shared gameplay stack (no open activation). The gameplay edit
    // is still refused.
    room.handle(aliceId, { type: "encounter_undo" });
    expect(room.state.combatants["amech"]!.current.hp).toBe(12);
  });
});

describe("encounter-shared-undo Phase 3 — player activation-scoped undo (top-of-own-stack-within-activation)", () => {
  test("a player undoes her OWN just-issued action — shared stack top, hers, her activation open — SUCCEEDS, and redo is symmetric", () => {
    const { room, aliceId } = setupRoom();

    // Alice activates her own mech — opens her activation (`activation.turn.phase === "acting"`,
    // actor amech, controller alice).
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aliceId, combatantId: "amech" } });
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "amech" });

    // Her own gameplay action, on top of the shared stack now.
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aliceId, combatantId: "amech", hp: 12 } });
    expect(room.state.combatants["amech"]!.current.hp).toBe(12);

    // Her undo reaches the shared stack's top (it's hers, and she's still in her own
    // activation) — the set_hp reverses.
    room.handle(aliceId, { type: "encounter_undo" });
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);
    // Her activation is untouched by this undo (the set_hp inverse doesn't touch it).
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "amech" });

    // Redo mirrors it — the shared stack's redo top is her own restore, still within
    // her open activation.
    room.handle(aliceId, { type: "encounter_redo" });
    expect(room.state.combatants["amech"]!.current.hp).toBe(12);
  });

  test("the SAME player is REFUSED once a LATER command (the GM's) sits on the shared stack's top — and her own earlier action is untouched (LIFO-purity: only the top is ever consulted)", () => {
    const { room, gmid, aliceId } = setupRoom();

    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aliceId, combatantId: "amech" } });
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aliceId, combatantId: "amech", hp: 12 } });
    expect(room.state.combatants["amech"]!.current.hp).toBe(12);

    // The GM lands a command on top of the shared stack — now the top is the GM's, not
    // Alice's.
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: gmid, combatantId: "bmech", hp: 5 } });
    expect(room.state.combatants["bmech"]!.current.hp).toBe(5);

    // Alice's undo can't reach her own (now-buried) set_hp — the top isn't hers, so she
    // falls through to her (empty) annotation scope: a no-op. LIFO-purity means there is
    // no "search down for MY entry" path that could reach it either.
    room.handle(aliceId, { type: "encounter_undo" });
    expect(room.state.combatants["amech"]!.current.hp).toBe(12); // her own action: untouched, not silently reversed
    expect(room.state.combatants["bmech"]!.current.hp).toBe(5); // the GM's later action: also untouched (she can't pop it either)
  });

  test("the SAME player is REFUSED once her OWN activation ends — the activation-open check is independent of top-ownership", () => {
    const { room, aliceId } = setupRoom();

    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aliceId, combatantId: "amech" } });
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aliceId, combatantId: "amech", hp: 12 } });
    expect(room.state.combatants["amech"]!.current.hp).toBe(12);

    // Alice ends her own turn — the shared stack's top is now HER OWN end_turn inverse
    // (top-ownership alone would pass), but her activation has closed.
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aliceId, combatantId: "amech" } });
    expect(room.state.activation.turn.phase).not.toBe("acting");

    // Her undo is refused — not because the top isn't hers, but because she's no
    // longer in an open activation. Falls through to her (empty) annotation scope.
    room.handle(aliceId, { type: "encounter_undo" });
    expect(room.state.activation.turn.phase).not.toBe("acting"); // the end_turn stays applied, unreversed
    expect(room.state.combatants["amech"]!.current.hp).toBe(12); // her earlier set_hp also stays applied
  });

  // `callerHasOpenActivation` reads `controllerSlotId` LIVE off state, not a value frozen when
  // the activation opened — `set_controller` can reassign it mid-activation, which moves the
  // undo window WITH it, to whoever controls the acting unit NOW.
  test("invariant #2 — a mid-activation set_controller reassignment moves the undo window to the NEW controller, live", () => {
    const { room, gmid, aliceId, bobId } = setupRoom();

    // Alice activates her own mech — opens HER activation.
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aliceId, combatantId: "amech" } });
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "amech" });

    // BEFORE-state control check: her own action lands on top and she can undo it — the
    // ordinary Phase 3 behavior, reconfirmed here as the baseline this test reassigns away from.
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aliceId, combatantId: "amech", hp: 12 } });
    room.handle(aliceId, { type: "encounter_undo" });
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);

    // The GM reassigns amech's controller to Bob, MID-activation — the activation itself
    // (turn.actor === "amech", phase "acting") is completely untouched; only who controls
    // the currently-acting unit changes.
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "set_controller", actorId: gmid, combatantId: "amech", controllerSlotId: "bob" } });
    expect(room.state.combatants["amech"]!.controllerSlotId).toBe("bob");
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "amech" });

    // Bob — who never activated amech himself — now controls the CURRENTLY-acting unit. His
    // own command lands on the shared stack's new top.
    room.handle(bobId, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: bobId, combatantId: "amech", hp: 7 } });
    expect(room.state.combatants["amech"]!.current.hp).toBe(7);

    // Bob's undo reaches it — proving `callerHasOpenActivation` read the LIVE
    // `controllerSlotId`, not a value frozen when the activation opened under Alice.
    room.handle(bobId, { type: "encounter_undo" });
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);

    // Redo mirrors it — the shared stack's redo top is still Bob's, still within the SAME
    // open activation (reassignment didn't touch `activation.turn`).
    room.handle(bobId, { type: "encounter_redo" });
    expect(room.state.combatants["amech"]!.current.hp).toBe(7);
  });
});

describe("map-cleanup-tools Phase 2 — GM annotation undo repair", () => {
  test("GM adds a stroke, GM undo removes THAT stroke and leaves state.combatants untouched", () => {
    const { room, gmid } = setupRoom();

    // Positive witness FIRST (the repo's hollow-negative discipline — CLAUDE.md
    // "Assertion races"): establish the stroke exists before claiming it's gone.
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_annotation", actorId: gmid, annotation: stroke("g1", "gm") } });
    expect(room.state.annotations!["g1"]).toBeDefined();
    // The unrelated-canary witness: combatants exist and are at their spawned HP,
    // so a later "untouched" claim is checking a REAL value, not absence-of-error.
    expect(room.state.combatants["amech"]).toBeDefined();
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);
    expect(room.state.combatants["bmech"]).toBeDefined();

    // The GM's Ctrl+Z should undo the annotation it JUST drew — not silently rewind
    // gameplay (the pre-fix defect: the stroke stayed and a combatant vanished).
    room.handle(gmid, { type: "encounter_undo" });

    // Both halves, per the tracker: the annotation is gone AND combatants are unchanged.
    expect(room.state.annotations!["g1"]).toBeUndefined();
    expect(room.state.combatants["amech"]).toBeDefined();
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);
    expect(room.state.combatants["bmech"]).toBeDefined();
  });

  test("GM erases a player's stroke, GM undo restores it", () => {
    const { room, gmid, aliceId } = setupRoom();

    // Alice draws her own stroke.
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "add_annotation", actorId: aliceId, annotation: stroke("a1", "alice") } });
    expect(room.state.annotations!["a1"]).toBeDefined(); // positive witness

    // The GM erases it — the ownership gate allows a GM to erase anyone's stroke
    // (`ownershipGate.integration.test.ts`).
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "remove_annotation", actorId: gmid, annotationId: "a1" } });
    expect(room.state.annotations!["a1"]).toBeUndefined(); // positive witness: the erase itself landed
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);

    // The GM's undo should restore the erased stroke, not touch gameplay.
    room.handle(gmid, { type: "encounter_undo" });

    expect(room.state.annotations!["a1"]).toBeDefined();
    expect(room.state.annotations!["a1"]!.authorSlotId).toBe("alice"); // restored intact, still Alice's
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
  });

  test("a GM's multi-stroke erase batch undoes as ONE unit", () => {
    const { room, gmid, aliceId, bobId } = setupRoom();

    // Three strokes: Alice's, Bob's, and the GM's own.
    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "add_annotation", actorId: aliceId, annotation: stroke("a1", "alice") } });
    room.handle(bobId, { type: "encounter_command", seq: 1, command: { type: "add_annotation", actorId: bobId, annotation: stroke("b1", "bob") } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_annotation", actorId: gmid, annotation: stroke("g1", "gm") } });
    // Positive witness: all three exist before the erase.
    expect(room.state.annotations!["a1"]).toBeDefined();
    expect(room.state.annotations!["b1"]).toBeDefined();
    expect(room.state.annotations!["g1"]).toBeDefined();
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);

    // The GM drag-erases all three in ONE batch — one erase gesture is one batch, built
    // by hand here rather than through the gesture.
    room.handle(gmid, {
      type: "encounter_command",
      seq: 1,
      command: {
        type: "batch",
        commands: [
          { type: "remove_annotation", actorId: gmid, annotationId: "a1" },
          { type: "remove_annotation", actorId: gmid, annotationId: "b1" },
          { type: "remove_annotation", actorId: gmid, annotationId: "g1" },
        ],
      },
    });
    // Positive witness the batch itself landed, all three gone.
    expect(room.state.annotations!["a1"]).toBeUndefined();
    expect(room.state.annotations!["b1"]).toBeUndefined();
    expect(room.state.annotations!["g1"]).toBeUndefined();

    // ONE undo restores all three — the batch is a single undo unit, not three
    // separate stack entries (a per-command push would restore only the LAST
    // erased stroke on one undo, leaving the other two still gone).
    room.handle(gmid, { type: "encounter_undo" });
    expect(room.state.annotations!["a1"]).toBeDefined();
    expect(room.state.annotations!["b1"]).toBeDefined();
    expect(room.state.annotations!["g1"]).toBeDefined();
    // Gameplay stayed untouched throughout.
    expect(room.state.combatants["amech"]!.current.hp).toBe(20);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);

    // Redo mirrors it — ONE redo re-erases all three, symmetric with the undo.
    room.handle(gmid, { type: "encounter_redo" });
    expect(room.state.annotations!["a1"]).toBeUndefined();
    expect(room.state.annotations!["b1"]).toBeUndefined();
    expect(room.state.annotations!["g1"]).toBeUndefined();
  });
});
