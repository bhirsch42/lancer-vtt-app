/**
 * The **prompt round-trip** end-to-end proof, plus the **result-card broadcast** and
 * **resolution undo**, driven through the real authoritative `EncounterRoom` across two
 * synced clients.
 *
 * The load-bearing transport seam: when an `encounter_intent` hits a `choose` with no
 * recorded answer, the authority returns a `PromptRequest` to the **originating client
 * only** (an `encounter_prompt`, NOT a broadcast); the client answers by re-sending the
 * intent with the choice recorded, and the re-resolve completes and broadcasts. This
 * test fires the actual `ms_custom_paint_job` activation (the seed's `choose` fixture)
 * and walks both legs of the round-trip, asserting:
 *   - leg 1: only the acting socket gets the prompt; no broadcast, no state change;
 *   - leg 2: the answered re-submit broadcasts the resolution to BOTH clients, carries
 *     the recorded `steps` on the change (the result-card feed), and is undoable as ONE
 *     command off the actor's stack.
 *
 * Deterministic by construction: a `scriptedDiceSource` pins the d6 the 'use' branch
 * rolls (6 → set HP to 1), exactly like the other encounter acceptance proofs.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import { type PendingDecisionLedger } from "./pendingDecisionLedger";
import { type EncounterFeedBridge } from "./encounterRoomSeams";

/**
 * A local literal rather than the `packs/core-rulebook` entry of the same id, so this test
 * stays hermetic: it exercises the ENGINE `choose` transport, not content faithfulness —
 * that's the pack's own entry tests' job.
 */
const CUSTOM_PAINT_JOB_ENTRY: OverlayEntry = {
  id: "ms_custom_paint_job",
  effects: [
    {
      kind: "action",
      activation: "reaction",
      condition: { op: "resource", who: "self", key: "custom_paint_job", cmp: ">=", value: 1 },
      effect: [
        {
          op: "choose",
          prompt: "custom_paint_job",
          options: [
            {
              id: "use",
              label: "Scratch the paint (spend the charge, roll 1d6)",
              effect: [
                { op: "add_resource", key: "custom_paint_job", delta: -1, target: "self" },
                { op: "roll", count: 1, sides: 6, cmp: "==", threshold: 6, on_hit: [{ op: "set_hp", val: 1, target: "self" }] },
              ],
            },
            { id: "save", label: "Save it", effect: [] },
          ],
        },
      ],
    },
  ],
};
const OVERLAY_WITH_CUSTOM_PAINT_JOB = { ...SEED_OVERLAY, [CUSTOM_PAINT_JOB_ENTRY.id]: CUSTOM_PAINT_JOB_ENTRY };

/** A fake socket recording every decoded message (mirrors npcEncounter.integration.test.ts). */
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

/**
 * A mech carrying the Custom Paint Job charge so the action's condition (charge ≥ 1) is met —
 * AND genuinely equipping the system: the carrier-ownership wall (`isActivateActionLegal`)
 * refuses a `request_activate` from a non-carrier before the
 * `choose` transport under test is ever reached. Custom Paint Job has no compendium `actions[]`,
 * so possession is exactly `equippedSystems` membership (the enumerate-time overlay mint).
 */
function painted(id: string, hp: number): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, allegiance: "pc",
      equippedSystems: [{ id: "ms_custom_paint_job", instanceId: "system:0", name: "Custom Paint Job" }],
    },
    current: { hp, heat: 0, resources: { custom_paint_job: 1 } },
    statuses: [],
  };
}

describe("the prompt round-trip (step 4) + result-card broadcast (step 1) + undo (step 5)", () => {
  test("an unanswered `choose` prompts only the acting client; the answered re-submit broadcasts + is undoable", () => {
    // d6 = 6 so the 'use' branch sets HP to 1 (deterministic).
    const room = new EncounterRoom({ encounterId: "enc-prompt", initial: emptyEncounter("enc-prompt", "enc-prompt"), dice: scriptedDiceSource([6]), overlay: OVERLAY_WITH_CUSTOM_PAINT_JOB });
    const a = new FakeSocket();
    const b = new FakeSocket();
    const aid = room.join(a, "a");
    room.join(b, "b");

    // Deploy the painted mech (at 8 HP) — A activates its own Custom Paint Job.
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: aid, combatant: painted("A", 8) },
    });

    const changesBefore = { a: a.count("encounter_change"), b: b.count("encounter_change") };

    // ── leg 1: the intent with NO recorded choice → prompt the acting client only ──
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "A", action: "ms_custom_paint_job" },
    });

    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.who).toBe("A");
    expect(prompt!.prompt.promptId).toBe("custom_paint_job");
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["use", "save"]);
    // The intent is echoed back so the client can re-submit it with the answer.
    expect(prompt!.prompt.intent).toMatchObject({ type: "request_activate", action: "ms_custom_paint_job" });

    // It went to the ACTING client only — B never saw a prompt.
    expect(b.last("encounter_prompt")).toBeUndefined();
    // And it was NOT a state change: no new broadcast, HP unchanged.
    expect(a.count("encounter_change")).toBe(changesBefore.a);
    expect(b.count("encounter_change")).toBe(changesBefore.b);
    expect(room.state.combatants["A"]!.current.hp).toBe(8);

    // ── leg 2: the client answers (records 'use' into the intent) and re-submits ──
    const answered = { ...prompt!.prompt.intent, choices: { custom_paint_job: "use" } };
    room.handle(aid, { type: "encounter_intent", intent: answered });

    // The resolution applied: HP set to 1 (6 rolled), charge consumed.
    expect(room.state.combatants["A"]!.current.hp).toBe(1);
    expect(room.state.combatants["A"]!.current.resources?.custom_paint_job).toBe(0);

    // BOTH clients got the broadcast, and it carried the recorded steps (the result-card
    // feed) — the witness a client renders the card off without re-deriving.
    for (const s of [a, b]) {
      const change = s.last("encounter_change")!;
      expect(change.resolution).toBeDefined();
      expect(change.resolution!.actorId).toBe(aid);
      expect(change.resolution!.kind).toBe("action");
      const ops = (change.resolution!.steps as { op: string }[]).map((x) => x.op);
      expect(ops).toEqual(["resource_delta", "hp_delta"]);
    }

    // ── the resolution is ONE undoable command on A's stack ──
    expect(a.last("undo_state")!.canUndo).toBe(true);
    room.handle(aid, { type: "encounter_undo" });
    // Undo reverts the whole resolution in one step: HP back to 8, charge restored.
    expect(room.state.combatants["A"]!.current.hp).toBe(8);
    expect(room.state.combatants["A"]!.current.resources?.custom_paint_job).toBe(1);
  });

  test("a pre-declared choice resolves in ONE round-trip (no prompt)", () => {
    const room = new EncounterRoom({ encounterId: "enc-pre", initial: emptyEncounter("enc-pre", "enc-pre"), dice: scriptedDiceSource([6]), overlay: OVERLAY_WITH_CUSTOM_PAINT_JOB });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: aid, combatant: painted("A", 8) },
    });

    // The choice is recorded up front → no prompt, resolves immediately.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "A", action: "ms_custom_paint_job", choices: { custom_paint_job: "use" } },
    });

    expect(a.last("encounter_prompt")).toBeUndefined();
    expect(room.state.combatants["A"]!.current.hp).toBe(1);
    expect(a.last("encounter_change")!.resolution).toBeDefined();
  });

  test("a PRE-ROLL prompt (Lock On consume) pauses before any dice, and the answered re-submit rolls once — 'keep' forgoes the +1 and keeps the lock", () => {
    // Lock On's consume/keep choice is asked before the roll (RAW p.70: the +1 is the price of
    // consuming it). So the room draws NOTHING before the pause; the answered re-run draws
    // [d20=14, dmg-d6=5] — no accuracy die, because keeping forgoes the +1. (The post-dice replay
    // seam this test used to exercise is covered by the System Trauma and GM damage round-trips.)
    const room = new EncounterRoom({ encounterId: "enc-lockon", initial: emptyEncounter("enc-lockon", "enc-lockon"), dice: scriptedDiceSource([14, 5, 99, 99, 99]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const attacker: Combatant = {
      id: "A", kind: "mech", name: "A",
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
      current: { hp: 20, heat: 0 }, statuses: [],
    };
    const target: Combatant = {
      id: "B", kind: "mech", name: "B",
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
      current: { hp: 20, heat: 0 }, statuses: [{ name: "Lock On", expiry: { kind: "until_removed" } }],
    };
    for (const c of [attacker, target]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    // ── leg 1: the attack pauses on the Lock On consume/keep prompt, before any dice ──
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 },
    });
    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.promptId).toBe("consume:Lock On");
    const echoed = prompt!.prompt.intent as { recordedDice?: number[] };
    expect(echoed.recordedDice ?? []).toEqual([]);
    expect(room.state.combatants["B"]!.current.hp).toBe(20);

    // ── leg 2: answer 'keep' and re-submit the echoed intent ──
    const answered = { ...prompt!.prompt.intent, choices: { "consume:Lock On": "keep" } };
    room.handle(aid, { type: "encounter_intent", intent: answered });

    const change = a.last("encounter_change")!;
    expect(change.resolution).toBeDefined();
    const toHit = (change.resolution!.steps as { op: string; d20?: number; accuracy?: number }[]).find((s) => s.op === "to_hit")!;
    expect(toHit.d20).toBe(14);
    expect(toHit.accuracy ?? 0).toBe(0); // no +1 accuracy die: 'keep' forgoes it
    expect(room.state.combatants["B"]!.current.hp).toBe(15); // the second draw (5) was the damage die
    expect(room.state.combatants["B"]!.statuses.some((s) => s.name === "Lock On")).toBe(true);
  });

  test("an attack resolution also broadcasts its steps for the result card (step 1)", () => {
    // d20=18 (hit vs evasion 8), then ample dice for the strike + any overlay draws.
    const room = new EncounterRoom({ encounterId: "enc-atk", initial: emptyEncounter("enc-atk", "enc-atk"), dice: scriptedDiceSource([18, 5, 5, 5, 5, 5]) });
    const a = new FakeSocket();
    const b = new FakeSocket();
    const aid = room.join(a, "a");
    room.join(b, "b");
    // Plain mechs (no paint charge) — keep the attack clear of action overlays.
    const plain = (id: string): Combatant => ({
      id, kind: "mech", name: id,
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, allegiance: "pc" },
      current: { hp: 20, heat: 0 }, statuses: [],
    });
    for (const c of [plain("A"), plain("B")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 },
    });
    const change = b.last("encounter_change")!;
    expect(change.resolution!.kind).toBe("attack");
    const ops = (change.resolution!.steps as { op: string }[]).map((x) => x.op);
    expect(ops).toContain("to_hit");
    expect(ops).toContain("hp_delta");
  });

  test("Brace: a post-dice defender prompt halves the hit, applies the status, spends the reaction, and undo refunds it", () => {
    // The FULL room path: an attack pauses on the Brace interception (who = the TARGET), the
    // answered re-submit lands halved damage + the Braced status, the room folds
    // `spend_reaction` as a sibling in the attacker's batch, and undoing the attack reverses
    // ALL of it (HP, status, reaction) in one step. (Cross-actor routing to a SECOND client +
    // the GM backstop are covered further down; here the acting socket answers.)
    // Dice: [d20=8 hit vs evasion 8, dmg-d6=4]; trailing 99s are a re-draw tripwire.
    const room = new EncounterRoom({ encounterId: "enc-brace", initial: emptyEncounter("enc-brace", "enc-brace"), dice: scriptedDiceSource([8, 4, 99, 99]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const plain = (id: string): Combatant => ({
      id, kind: "mech", name: id,
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
      current: { hp: 20, heat: 0 }, statuses: [],
    });
    for (const c of [plain("A"), plain("B")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // Reactions fire only during sequenced combat — start the attacker's turn.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "A" } });

    // ── leg 1: the attack pauses on the Brace interception (post-dice) ──
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 },
    });
    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.who).toBe("B"); // the DEFENDER answers (the new cross-actor `who`)
    expect(prompt!.prompt.promptId).toBe("brace:B");
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["brace", "decline"]);
    // The damage was already rolled — the drawn dice rode back on the echoed intent.
    expect((prompt!.prompt.intent as { recordedDice?: number[] }).recordedDice).toEqual([8, 4]);
    // …and that rolled damage is surfaced on the prompt so the decider can weigh it: the d6=4
    // (armor 0) lands 4 if declined, Resistance halves it to 2 if braced.
    expect(prompt!.prompt.incomingDamage).toEqual({ type: "kinetic", rolled: 4, ifDeclined: 4, ifReacted: 2 });
    expect(room.state.combatants["B"]!.current.hp).toBe(20); // no state change yet

    // ── leg 2: answer 'brace' and re-submit (replays [8,4], never the 99 tripwire) ──
    const answered = { ...prompt!.prompt.intent, choices: { "brace:B": "brace" } };
    room.handle(aid, { type: "encounter_intent", intent: answered });

    // Resistance halved the 4 → 2 (round up): 20 − 2 = 18.
    expect(room.state.combatants["B"]!.current.hp).toBe(18);
    // The durational +1-Difficulty status landed on the bracer.
    expect(room.state.combatants["B"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    // The defender's reaction was spent (the sibling spend_reaction).
    expect(room.state.activation.reactionSlot["B"]).toBe(0);

    // ── undo: ONE step reverses the whole batch — HP, status, AND the reaction refund ──
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["B"]!.current.hp).toBe(20);
    expect(room.state.combatants["B"]!.statuses.some((s) => s.name === "Braced")).toBe(false);
    expect(room.state.activation.reactionSlot["B"] ?? 1).toBe(1); // Brace refunded
  });
});

/**
 * Cross-actor prompt routing + GM window + stateless attribution, driven through the real
 * `EncounterRoom` with a wired `roleOf` (the ownership/attribution gate ON) over THREE synced
 * sockets: a GM, the attacker's owner (alice), and the defender's owner (bob). A Brace prompt
 * (`who` = the defender, not the acting source) reaches the DEFENDER's `encounter_prompt` window
 * AND the GM's — never a non-GM bystander (alice, who controls neither side as decider).
 *
 * **B2** below names the rule that the WIRE recipients are decider + GM. Narrowing them to the
 * decider slot alone starves the GM's own `RemoteEncounterController.prompt_` and makes its
 * COMMS-card click a silent no-op. Whether the GM's floating `PromptModal` actually RENDERS that
 * wire message (vs. staying hidden in favor of the COMMS card) is a CLIENT-side concern
 * (`CombatApp.tsx`'s `suppressModal`), out of scope for this server-tier suite —
 * `decisionCard.integration.test.ts` covers the card's own recipient set. The ownership gate lets
 * the GM answer ANY prompt unconditionally (`isGm ⇒ true`) regardless of who else also holds a
 * copy of it. The answer re-submits the attacker's intent, is attributed back to the attacker (so
 * undo lands on the attacker's stack), and rides its prompt id on the broadcast for stale-modal
 * auto-dismiss. The same-actor path (Lock On — `who` = the acting source) stays single-socket:
 * only the acting socket.
 */
describe("reactive-defenses 1.4 — cross-actor Brace routing, GM backstop, stateless attribution", () => {
  const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
  const owned = (id: string, slot: string): Combatant => ({
    id, kind: "mech", name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
  });

  /** A gated room with the attacker (alice) + defender (bob) deployed and alice's turn started. */
  function setupBraceRoom(dice: number[]) {
    const room = new EncounterRoom({ encounterId: "x", initial: emptyEncounter("x", "x"), dice: scriptedDiceSource(dice), roleOf });
    const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const bobId = room.join(bob, "bob");
    for (const c of [owned("amech", "alice"), owned("bmech", "bob")]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    // Start alice's turn (GM is unrestricted) so the reaction registry is live (`acting` phase).
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    return { room, gm, alice, bob, gmid, aliceId, bobId };
  }

  /** Fire alice's attack on bmech → it pauses on the Brace interception. */
  function fireAttack(room: EncounterRoom, aliceId: string) {
    room.handle(aliceId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });
  }

  test("the Brace prompt WINDOW routes to the DEFENDER + GM — never a non-GM bystander (B2)", () => {
    const { room, gm, alice, bob, aliceId } = setupBraceRoom([15, 4, 99, 99]);
    fireAttack(room, aliceId);

    // The defender (bob) sees the prompt — keyed to the defender (`who = bmech`), carrying
    // `whoSlotIds: ["bob"]` (the client-side render gate's key).
    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.who).toBe("bmech");
    expect(p!.prompt.promptId).toBe("brace:bmech");
    expect(p!.prompt.whoSlotIds).toEqual(["bob"]);
    // The GM's socket receives the SAME wire message (B2 — its own `prompt_` must populate for
    // the COMMS card's `answerPrompt` to work), also carrying `whoSlotIds: ["bob"]` so a GM client
    // can tell it isn't the decider and hide its own floating window.
    const gp = gm.last("encounter_prompt");
    expect(gp).toBeDefined();
    expect(gp!.prompt.who).toBe("bmech");
    expect(gp!.prompt.whoSlotIds).toEqual(["bob"]);
    // The ATTACKER's owner (alice) — a non-GM bystander — never gets a copy.
    expect(alice.last("encounter_prompt")).toBeUndefined();
    // It is not a state change (the prompt only; no damage yet).
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
  });

  test("the DEFENDER answers brace: halved + status + reaction spent, attributed to the attacker (undo on the GM's shared stack); the GM's stale modal is auto-dismissed", () => {
    const { room, gm, bob, aliceId, bobId, gmid } = setupBraceRoom([15, 4, 99, 99]);
    fireAttack(room, aliceId);

    // Bob (the defender) answers brace — re-submits the echoed intent (carries recordedDice).
    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, choices: { "brace:bmech": "brace" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    // Resistance halved the 4 → 2: 20 − 2 = 18; the Braced status landed; the reaction was spent.
    expect(room.state.combatants["bmech"]!.current.hp).toBe(18);
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(room.state.activation.reactionSlot["bmech"]).toBe(0);

    // Auto-dismiss: the resolution broadcast (received by every connected socket, GM included —
    // this is the general `encounter_change`, not the narrowed prompt window) carries the
    // answered prompt id, so any client still holding a stale copy of it clears. It is
    // attributed to the ATTACKER.
    const change = gm.last("encounter_change")!;
    expect(change.resolution!.promptIds).toEqual(["brace:bmech"]);
    expect(change.resolution!.actorId).toBe("alice");

    // Encounter undo is ONE shared gameplay stack the GM rewinds — a player (alice, even the
    // attacker of record) cannot gameplay-undo at all (see
    // `encounterSharedUndo.integration.test.ts`'s wall pin). The GM's undo refunds the Brace
    // even though bob (the defender) answered and alice (the attacker) is the resolution's
    // attributed actor — attribution still lands the batch on the shared stack (feed/log
    // correctness); the REWIND AUTHORITY is the GM's.
    room.handle(gmid, { type: "encounter_undo" });
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(false);
    expect(room.state.activation.reactionSlot["bmech"] ?? 1).toBe(1);
  });

  test("the GM may answer the defender's prompt (passes the gate unconditionally), even using its OWN received copy (B2)", () => {
    const { room, gm, bob, gmid, aliceId } = setupBraceRoom([15, 4, 99, 99]);
    fireAttack(room, aliceId);

    // The GM DOES receive its own copy of the wire prompt now (B2) — confirm that, then answer
    // using it directly (not bob's), submitted over the GM's own socket. The gate passes on
    // ownership (`isGm ⇒ true`) regardless of which recipient's copy is used.
    const gmPrompt = gm.last("encounter_prompt");
    expect(gmPrompt).toBeDefined();
    expect(gmPrompt!.prompt.who).toBe("bmech");
    const answered = { ...gmPrompt!.prompt.intent, choices: { "brace:bmech": "brace" } };
    room.handle(gmid, { type: "encounter_intent", intent: answered });

    expect(room.state.combatants["bmech"]!.current.hp).toBe(18);
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(room.state.activation.reactionSlot["bmech"]).toBe(0);
  });

  test("DECLINE lands full damage but still auto-dismisses (the prompt id rides the broadcast)", () => {
    const { room, gm, bob, aliceId, bobId } = setupBraceRoom([15, 4, 99, 99]);
    fireAttack(room, aliceId);

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, choices: { "brace:bmech": "decline" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    // No mitigation: the full 4 lands (20 − 4 = 16); no Braced; no reaction spent.
    expect(room.state.combatants["bmech"]!.current.hp).toBe(16);
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(false);
    // The decline still answered the prompt → the broadcast carries the id so both modals clear.
    expect(gm.last("encounter_change")!.resolution!.promptIds).toEqual(["brace:bmech"]);
  });

  test("a bystander player (controls neither the attacker nor the defender) can NOT answer the prompt — DENIED no-op", () => {
    const { room, bob, aliceId } = setupBraceRoom([15, 4, 99, 99]);
    // A third player slot that owns nothing in this fight.
    const mallory = new FakeSocket();
    const malloryId = room.join(mallory, "mallory");
    fireAttack(room, aliceId);

    // Mallory submits the brace answer — she controls neither bmech nor amech, and isn't GM. The
    // attribution stays her own slot, and the gate denies it (she doesn't control the attacker).
    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, choices: { "brace:bmech": "brace" } };
    room.handle(malloryId, { type: "encounter_intent", intent: answered });

    // Nothing happened: no damage, no status, the reaction intact.
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(false);
  });

  test("same-actor prompts are UNCHANGED: a Lock On consume goes only to the acting socket, not the GM", () => {
    // Lock On's consume/keep prompt has `who` = the ACTING attacker (the source itself), so it
    // must stay a single-socket prompt — the GM is NOT a backstop for the attacker's own choice.
    // NB: bmech's reaction slot is spent up front so its Brace is not eligible — that is what
    // isolates the Lock On consume prompt (the same-actor case) without a Brace prompt confounding
    // it. This USED to be achieved by leaving the turn IDLE, which suppressed the whole reaction
    // registry; since `pre-activation-affordances` Phase 1 the room folds an `activate_unit` in
    // front of alice's action, so the attack resolves on a real turn and the Brace offer is
    // genuinely live. Suppressing reactions by never activating was the defect that project
    // closed, not a fixture to lean on. The target carries Lock On + evasion 1 (always hit); the
    // consume/keep prompt fires before the roll.
    const { room, gm, alice, aliceId, gmid } = (() => {
      const room = new EncounterRoom({ encounterId: "lo", initial: emptyEncounter("lo", "lo"), dice: scriptedDiceSource([14, 3, 5, 99, 99]), roleOf });
      const gm = new FakeSocket(), alice = new FakeSocket();
      const gmid = room.join(gm, "gm");
      const aliceId = room.join(alice, "alice");
      const atk = owned("amech", "alice");
      const tgt: Combatant = { ...owned("bmech", "bob"), base: { ...owned("bmech", "bob").base, evasion: 1 }, statuses: [{ name: "Lock On", expiry: { kind: "until_removed" } }] };
      for (const c of [atk, tgt]) room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmid, activation: { ...room.state.activation, reactionUses: { bmech: { brace: 1 } } } } });
      return { room, gm, alice, aliceId, gmid };
    })();

    room.handle(aliceId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });
    // The attacker (alice) gets the Lock On prompt; the GM does NOT (same-actor, no backstop).
    const p = alice.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.promptId).toBe("consume:Lock On");
    expect(p!.prompt.who).toBe("amech");
    expect(gm.last("encounter_prompt")).toBeUndefined();
  });
});

/**
 * **An area attack prompts EVERY caught mech, one at a time** — `area-attack-reaction-offers`
 * Phase 1.4, the socket tier under the rules-tier chain pinned in
 * `packages/rules/src/encounter/resolve.brace.test.ts`'s area describe.
 *
 * `resolveAreaAttack` used to force `interactive: false` onto every sub-resolution and `continue`
 * past any `needs_decision` one returned, so a character caught in a Blast was declined for
 * silently — no prompt, no feed line, full damage, and no way to know a choice had been made for
 * them. RAW lets them Brace (Core p.73: the trigger is "you are hit by an attack and damage has
 * been rolled" — any attack). Since Phase 1.1 the halt propagates out of the fan-out, and this
 * describe is the proof that the ROOM then round-trips it correctly across four real sockets.
 *
 * **D1 (the settled shape): sequential prompts, one caught target at a time, in the fan-out's own
 * id order, each answer re-running the whole pure resolution.** There is no batched
 * "everyone answer now" message; `decisions/0094`'s two-modes invariant forbids a third decision
 * mode. So the observable chain is: halt on d1 → d1's controller answers → halt on d2 → d2's
 * controller answers → commit. Bracer 2 cannot answer before bracer 1 has; that cost is recorded
 * in the tracker, not worked around here.
 *
 * FOUR sockets, because the routing claim is about who does and does not receive each prompt: the
 * attacker's owner (alice), defender 1's owner (bob), defender 2's owner (carol), and the GM
 * backstop. The rule (B2, named in the cross-actor Brace describe above) is that each prompt's
 * wire recipients are its own decider **plus** the GM — so bob must not receive d2's prompt, carol
 * must not receive d1's, and alice must receive neither.
 *
 * **Phase 2 extended this describe** with the two surface residues it owns: the card teardown
 * timing at the re-halt (2.1/D3 — d1's answered decision is torn down when the room re-halts on
 * d2, not held until the attack commits) and `promptIds` on the resolution broadcast (2.2/D4 —
 * the broadcast names EVERY answered cross-actor key, not just the first).
 */
describe("area-attack-reaction-offers 1.4 — a Blast prompts EACH caught mech in sequence, over real sockets", () => {
  const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

  /** A Main-mount Blast 2 launcher — aimed at d1, the template also catches d2 one square over. */
  const BLAST_WEAPON: WeaponProfile = {
    id: "w_area_brace_blast",
    name: "Test Brace Mortar",
    type: "Launcher",
    mount: "Main",
    damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
  };

  /** `attackBonus: 10` so the to-hit never depends on which d20 the script is up to. */
  const blastAttacker = (id: string, slot: string): Combatant =>
    ({
      id, kind: "mech", name: id, pos: { grid: "square", x: 0, y: 0 },
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 11,
        attackBonus: 10, allegiance: "pc", weapons: [BLAST_WEAPON],
      },
      current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
    });

  /** **`kind: "mech"` is load-bearing** — the registry offers Brace to mechs only (NPCs cannot). */
  const caught = (id: string, slot: string, x: number): Combatant =>
    ({
      id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 11, attackBonus: 0, allegiance: "pc", weapons: [] },
      current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
    });

  /**
   * The area spine's dice order: the shared damage pool's base die, then its crit extension (drawn
   * even though nobody crits), then one d20 per caught target in id order — d1, then d2. The
   * values are deliberately DISTINCT rather than a uniform script, so the `recordedDice` case
   * below can tell a replayed position from a re-rolled one. Trailing 99s are a re-draw tripwire:
   * a 99 reaching a damage roll would show up as a 99-point hit, and reaching a d20 would crit.
   */
  const DICE = [5, 2, 14, 15, 99, 99, 99, 99];
  /** Pool 5, armor 0 ⇒ 5 lands if declined; Brace's Resistance halves it to ceil(5/2) = 3. */
  const FULL = 5, HALVED = 3;

  /**
   * A recording {@link EncounterFeedBridge} — the COMMS-card channel is where D3's teardown is
   * OBSERVABLE from outside the room. `game_decision_resolved` is fire-and-forget through this
   * seam (`teardownDecision` → `feed.decisionResolved`), so a recorder is the whole instrument;
   * the real bridge (`world/rooms.ts`) just forwards the same two calls onto `/ws/game`.
   * `outcomes` records the DURABLE `event: "decision"` line, which D3's accepted cost is about.
   */
  function recordingFeed() {
    const resolved: string[] = [];
    const outcomes: string[] = [];
    const raised: string[] = [];
    const feed: EncounterFeedBridge = {
      resolution: () => {},
      command: () => {},
      decision: (d) => void raised.push(d.promptId),
      decisionResolved: (promptId) => void resolved.push(promptId),
      decisionOutcome: (o) => void outcomes.push(o.text),
    };
    return { feed, resolved, outcomes, raised };
  }

  function setupAreaBraceRoom() {
    const rec = recordingFeed();
    const room = new EncounterRoom({
      encounterId: "area-brace",
      initial: emptyEncounter("area-brace", "area-brace", "2d-square"),
      dice: scriptedDiceSource(DICE),
      roleOf,
      feed: rec.feed,
    });
    const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket(), carol = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const bobId = room.join(bob, "bob");
    const carolId = room.join(carol, "carol");
    for (const c of [blastAttacker("atk", "alice"), caught("d1", "bob", 4), caught("d2", "carol", 5)]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    // Reactions fire only during sequenced combat (`turn.phase === "acting"`) — without this every
    // assertion below goes vacuous, because no offer is ever compiled.
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
    return { room, gm, alice, bob, carol, gmid, aliceId, bobId, carolId, ...rec };
  }

  /** The room's private {@link PendingDecisionLedger} — the live-card registry D3 tears entries out of. */
  const ledgerOf = (room: EncounterRoom): PendingDecisionLedger =>
    (room as unknown as { pendingDecisions: PendingDecisionLedger }).pendingDecisions;

  /** alice fires the Blast at d1; the template catches d2 as well. No answers recorded. */
  function fireBlast(room: EncounterRoom, aliceId: string): void {
    room.handle(aliceId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", weapon: BLAST_WEAPON.id, target: { kind: "unit", id: "d1" }, accuracy: 0 },
    });
  }

  /**
   * Answer the prompt `holder` is holding, re-submitting its echoed intent (which carries the
   * dice), sent over `sender`'s socket — the two are separate because the bystander case sends
   * one player's held prompt from a DIFFERENT player's socket. One options object rather than
   * four positional parameters, per the repo's `max-params: 3` lint.
   */
  function answer(opts: { room: EncounterRoom; holder: FakeSocket; sender: string; choices: Record<string, string> }): void {
    const { room, holder: sock, sender: senderId, choices } = opts;
    const held = sock.last("encounter_prompt")!;
    const prior = (held.prompt.intent as { choices?: Record<string, string> }).choices;
    // Answers ACCUMULATE on the echoed intent: the second decider re-submits the first's answer
    // along with its own, which is what lets the re-run replay target 1 before halting on target 2.
    const answered = { ...held.prompt.intent, choices: { ...prior, ...choices } };
    room.handle(senderId, { type: "encounter_intent", intent: answered });
  }

  const hpOf = (room: EncounterRoom, id: string) => room.state.combatants[id]!.current.hp;
  const braced = (room: EncounterRoom, id: string) => room.state.combatants[id]!.statuses.some((s) => s.name === "Braced");
  const slotOf = (room: EncounterRoom, id: string) => room.state.activation.reactionSlot[id] ?? 1;
  const bracesUsed = (room: EncounterRoom, id: string) => room.state.activation.reactionUses[id]?.["brace"] ?? 0;

  test("the FIRST prompt reaches defender 1 and the GM — never defender 2, never the attacker's player", () => {
    const { room, gm, alice, bob, carol, aliceId } = setupAreaBraceRoom();
    fireBlast(room, aliceId);

    // Defender 1's own socket holds it, keyed to d1 and carrying d1's slot as the render gate.
    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.who).toBe("d1");
    expect(p!.prompt.promptId).toBe("brace:d1");
    expect(p!.prompt.whoSlotIds).toEqual(["bob"]);
    expect(p!.prompt.options.map((o) => o.id)).toEqual(["brace", "decline"]);
    // The damage is already rolled when the window opens (Core p.73), so the decider can weigh it.
    expect(p!.prompt.incomingDamage).toEqual({ type: "explosive", rolled: FULL, ifDeclined: FULL, ifReacted: HALVED });
    // The short title + one-line cost the prompt window renders in place of the sentence, threaded
    // through the area fan-out (`sendDecisionPrompt` → `encounter_prompt`).
    expect(p!.prompt.title).toBe("Brace");
    expect(p!.prompt.summary).toBe("Uses your reaction · next turn: 1 quick action, no reactions");
    // The GM backstop receives the same wire message (B2).
    expect(gm.last("encounter_prompt")!.prompt.promptId).toBe("brace:d1");
    // Defender 2 is NOT asked yet — D1's sequential shape, not a batched fan-out of prompts.
    expect(carol.last("encounter_prompt")).toBeUndefined();
    // The attacker's own player is a bystander to a defender's choice.
    expect(alice.last("encounter_prompt")).toBeUndefined();
    // Nothing has been applied: the whole fan-out is halted, including d1's own damage.
    expect(hpOf(room, "d1")).toBe(20);
    expect(hpOf(room, "d2")).toBe(20);
  });

  test("defender 1's answer does NOT commit the attack — it re-halts on defender 2, who is asked next", () => {
    // **The load-bearing case.** Before Phase 1.1 there was no first prompt at all and a Blast
    // resolved in one shot with every caught mech declined for; with only the `:210` drop
    // repaired but the halt still swallowed, d1's answer would commit the attack and d2 would
    // never be asked. The whole claim of this project is the SECOND prompt's existence.
    const { room, gm, alice, bob, carol, aliceId, bobId } = setupAreaBraceRoom();
    fireBlast(room, aliceId);
    answer({ room, holder: bob, sender: bobId, choices: { "brace:d1": "brace" } });

    const p2 = carol.last("encounter_prompt");
    expect(p2).toBeDefined();
    expect(p2!.prompt.who).toBe("d2");
    expect(p2!.prompt.promptId).toBe("brace:d2");
    expect(p2!.prompt.whoSlotIds).toEqual(["carol"]);
    // Defender 1 is not re-asked and is not handed defender 2's prompt: one prompt each, to its
    // own decider. (Whether d1's ANSWERED card is torn down at this re-halt is Phase 2.1/D3.)
    expect(bob.count("encounter_prompt")).toBe(1);
    expect(bob.last("encounter_prompt")!.prompt.promptId).toBe("brace:d1");
    // The attacker's player still sees no prompt; the GM backstop has now seen both, in order.
    expect(alice.count("encounter_prompt")).toBe(0);
    expect(gm.received.filter((m) => m.type === "encounter_prompt").map((m) => m.prompt.promptId)).toEqual(["brace:d1", "brace:d2"]);
    // Still nothing committed — an answered first bracer is not a resolved attack.
    expect(hpOf(room, "d1")).toBe(20);
    expect(hpOf(room, "d2")).toBe(20);
    expect(braced(room, "d1")).toBe(false);
    expect(slotOf(room, "d1")).toBe(1);
  });

  test("the second prompt's echoed intent REPLAYS the first run's dice and only extends it by the new target's roll", () => {
    // The re-run is a whole fresh `resolve()` of the same intent (mode 2, `decisions/0094`), so
    // without the recorded dice riding back on the echoed intent the shared damage pool and d1's
    // to-hit would be re-rolled between the two prompts and the table would watch the numbers
    // change under it. The rules tier pins the byte-equality of the replay
    // (`resolve.brace.test.ts`'s re-entry pin); this is the transport half of it.
    const { room, bob, carol, aliceId, bobId } = setupAreaBraceRoom();
    fireBlast(room, aliceId);
    const first = (bob.last("encounter_prompt")!.prompt.intent as { recordedDice?: number[] }).recordedDice;
    // Pool base 5, its crit extension 2, then d1's d20 of 14 — the halt is inside d1's damage window.
    expect(first).toEqual([5, 2, 14]);

    answer({ room, holder: bob, sender: bobId, choices: { "brace:d1": "brace" } });
    const second = (carol.last("encounter_prompt")!.prompt.intent as { recordedDice?: number[] }).recordedDice;
    // The same three positions, replayed, plus the ONE new draw the re-run reached: d2's d20.
    expect(second).toEqual([5, 2, 14, 15]);
  });

  test("both answers commit ONE resolution: each defender halved + Braced + reaction spent, attributed to the attacker's slot", () => {
    const { room, gm, alice, bob, carol, aliceId, bobId, carolId } = setupAreaBraceRoom();
    fireBlast(room, aliceId);
    answer({ room, holder: bob, sender: bobId, choices: { "brace:d1": "brace" } });
    answer({ room, holder: carol, sender: carolId, choices: { "brace:d2": "brace" } });

    // Both Braces genuinely fired: the durational status landed and Resistance halved each hit.
    expect(braced(room, "d1")).toBe(true);
    expect(braced(room, "d2")).toBe(true);
    expect(hpOf(room, "d1")).toBe(20 - HALVED);
    expect(hpOf(room, "d2")).toBe(20 - HALVED);
    // Two `spend_reaction` siblings, one per defender — the per-reactor concat, not a collapse.
    expect(slotOf(room, "d1")).toBe(0);
    expect(slotOf(room, "d2")).toBe(0);
    expect(bracesUsed(room, "d1")).toBe(1);
    expect(bracesUsed(room, "d2")).toBe(1);
    // The resolution is attributed to the ATTACKER's slot even though two OTHER players answered
    // it — the batch lands on the attacker's side of the feed/log, as a single commit.
    const change = gm.last("encounter_change")!;
    expect(change.resolution!.actorId).toBe("alice");
    expect(change.resolution!.steps.filter((s) => (s as { op: string }).op === "to_hit")).toHaveLength(2);
    // Everyone sees the committed resolution, including the attacker's player who was never
    // prompted and the defenders who were.
    for (const sock of [alice, bob, carol]) expect(sock.last("encounter_change")!.resolution!.actorId).toBe("alice");
  });

  test("ONE undo refunds BOTH reactions — the two spends ride the same batch as the damage", () => {
    const { room, gm, bob, carol, aliceId, bobId, carolId, gmid } = setupAreaBraceRoom();
    fireBlast(room, aliceId);
    answer({ room, holder: bob, sender: bobId, choices: { "brace:d1": "brace" } });
    answer({ room, holder: carol, sender: carolId, choices: { "brace:d2": "brace" } });
    expect(slotOf(room, "d1")).toBe(0);
    expect(slotOf(room, "d2")).toBe(0);

    // A single GM rewind of the shared gameplay stack. If the two spends had landed as separate
    // commands (or if only one had), this one step would leave a defender short a reaction.
    room.handle(gmid, { type: "encounter_undo" });
    expect(hpOf(room, "d1")).toBe(20);
    expect(hpOf(room, "d2")).toBe(20);
    expect(braced(room, "d1")).toBe(false);
    expect(braced(room, "d2")).toBe(false);
    expect(slotOf(room, "d1")).toBe(1);
    expect(slotOf(room, "d2")).toBe(1);
    expect(bracesUsed(room, "d1")).toBe(0);
    expect(bracesUsed(room, "d2")).toBe(0);
    void gm;
  });

  test("a bystander player can answer NEITHER prompt in the chain — DENIED no-op both times", () => {
    // The gate that matters once a fan-out raises several prompts: each one is answerable by its
    // OWN decider (or the GM), and holding a copy of the intent is not entitlement. Mallory
    // controls nothing in this fight.
    const { room, bob, carol, aliceId, bobId } = setupAreaBraceRoom();
    const mallory = new FakeSocket();
    const malloryId = room.join(mallory, "mallory");
    fireBlast(room, aliceId);

    // Leg 1: mallory answers d1's prompt off bob's copy. Denied — nothing resolves, and the
    // chain does not advance (d2 is not asked, because d1 is still unanswered).
    answer({ room, holder: bob, sender: malloryId, choices: { "brace:d1": "brace" } });
    expect(hpOf(room, "d1")).toBe(20);
    expect(braced(room, "d1")).toBe(false);
    expect(carol.last("encounter_prompt")).toBeUndefined();

    // Leg 2: bob answers for real, the room re-halts on d2, and mallory tries THAT one — this
    // time the intent she copies already carries d1's legitimate answer, so the denial cannot be
    // coming from an empty `choices` map.
    answer({ room, holder: bob, sender: bobId, choices: { "brace:d1": "brace" } });
    expect(carol.last("encounter_prompt")!.prompt.promptId).toBe("brace:d2");
    answer({ room, holder: carol, sender: malloryId, choices: { "brace:d2": "brace" } });
    expect(hpOf(room, "d1")).toBe(20);
    expect(hpOf(room, "d2")).toBe(20);
    expect(braced(room, "d2")).toBe(false);
    expect(slotOf(room, "d2")).toBe(1);
  });

  test("2.1/D3 — defender 1's card is torn down at the RE-HALT, and defender 2's answer still verifies", () => {
    // The residue Phase 1 left behind (rot-check 4a): `teardownAnsweredDecisions` ran only on the
    // COMMIT arm, so between "d1 answered" and "the attack commits" — an interval that now spans a
    // whole second round trip — d1's COMMS card stayed pinned at the table with the answer already
    // taken. D3 moves the call ahead of `sendDecisionPrompt` at the `needsDecision` arm.
    const { room, bob, carol, resolved, outcomes, aliceId, bobId, carolId } = setupAreaBraceRoom();
    const ledger = ledgerOf(room);
    fireBlast(room, aliceId);

    // Positive witness that the card was genuinely live first — an absence check with no live
    // entry proves nothing (the same discipline the direction-prompt "site C" test above uses).
    expect(ledger.deciderFor("brace:d1")).toBe("d1");
    expect(resolved).toEqual([]);

    answer({ room, holder: bob, sender: bobId, choices: { "brace:d1": "brace" } });

    // THE ASSERTION THAT MATTERS: the re-halt on d2 resolved d1's card, without committing.
    expect(resolved).toEqual(["brace:d1"]);
    expect(ledger.deciderFor("brace:d1")).toBeUndefined();
    expect(hpOf(room, "d1")).toBe(20);
    // D3's ACCEPTED COST, pinned so nobody "fixes" it back into the pinned-card defect: the
    // durable `event: "decision"` outcome line is written here, BEFORE the attack commits. An
    // abandoned chain (d2 never answers) therefore leaves a decision line with no resolution after
    // it. `teardownAnsweredDecisions`'s own doc already accepts exactly this for mode 3. See the
    // tracker's Gotchas.
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toBe("d1 · Brace: Brace");

    // d2's card is live and is NOT torn down by d1's answer — one decision resolved, one raised.
    expect(ledger.deciderFor("brace:d2")).toBe("d2");
    expect(ledger.pendingCount).toBe(1);

    // And the entitlement gate still passes for d2: `isVerifiedAnswer` scans the re-submitted
    // intent's `choices` with `.some()`, so carol's answer verifies on the LIVE `brace:d2` key even
    // though the accumulated `brace:d1` key is now torn down and looks up to `undefined`. Carol
    // controls neither the attacker nor d1, so nothing else in the ladder would let this through.
    answer({ room, holder: carol, sender: carolId, choices: { "brace:d2": "brace" } });
    expect(braced(room, "d2")).toBe(true);
    expect(hpOf(room, "d2")).toBe(20 - HALVED);
    expect(resolved).toEqual(["brace:d1", "brace:d2"]);
    expect(ledger.pendingCount).toBe(0);
  });

  test("2.2/D4 — the committed resolution names BOTH answered prompt ids, so neither stale copy is left up", () => {
    // Residue 4b: the broadcast used to carry ONE `promptId` (`.find(isCrossActorAnsweredPrompt)`),
    // so with two answered keys the second recipient's stale GM-side copy never auto-dismissed.
    // The field is now `promptIds: string[]` — a rename, no sibling field, no dual-read
    // (`docs/agents/memories/standing-directives.md`, no backward compatibility).
    const { room, gm, bob, carol, aliceId, bobId, carolId } = setupAreaBraceRoom();
    fireBlast(room, aliceId);
    answer({ room, holder: bob, sender: bobId, choices: { "brace:d1": "brace" } });
    answer({ room, holder: carol, sender: carolId, choices: { "brace:d2": "decline" } });

    // Both keys, in the fan-out's own id order. `decline` on d2 deliberately: the id rides the
    // broadcast because the prompt was ANSWERED, not because the reaction fired.
    const change = gm.last("encounter_change")!;
    expect(change.resolution!.promptIds).toEqual(["brace:d1", "brace:d2"]);
    expect(braced(room, "d1")).toBe(true);
    expect(braced(room, "d2")).toBe(false);
    // Every socket sees the same list — the auto-dismiss is client-side and needs the full set.
    for (const sock of [bob, carol]) expect(sock.last("encounter_change")!.resolution!.promptIds).toEqual(["brace:d1", "brace:d2"]);
  });
});

/**
 * Cross-actor DIRECTION-prompt attribution — the direction-answer twin of the Brace block above.
 * A spatial `needs_decision` (`answerKind: "direction"`, Ace's Acrobatics on-miss reaction move)
 * is the SAME cross-actor shape as Brace (`who` = the target/mover, not the attacker) — but the
 * answer fills `reactionToward`, not `choices`, so `resolutionAttribution`'s `choices`-scanning
 * `defenders` list never picks it up on its own. Without folding `intent.target.id` into
 * `defenders` whenever the intent carries a `reactionToward`, a player-controlled mover answering
 * an attack fired by a DIFFERENT player's mech is denied — "not attacker's controller" — even
 * though the SAME shape works for Brace (which self-describes its decider in the `choices` KEY).
 */
describe("fire-context-map-click Phase 2 — cross-actor direction-prompt routing + attribution", () => {
  const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
  const ACE_ID = "t_ace:1";
  const ACE_ENTRY: OverlayEntry = {
    id: ACE_ID,
    effects: [
      { kind: "triggered", on: "attack", match: { family: "attack", hit: false }, effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "chosen" }] },
    ],
  };
  const OVERLAY_WITH_ACE = { ...SEED_OVERLAY, [ACE_ENTRY.id]: ACE_ENTRY };

  const owned = (id: string, slot: string, opts: { evasion: number; pos: { x: number; y: number }; ace?: boolean } ): Combatant => ({
    id, kind: "mech", name: id,
    pos: { grid: "square", x: opts.pos.x, y: opts.pos.y },
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: opts.evasion, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      weapons: [{ id: "mw_plain", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
      ...(opts.ace ? { pilotEffectIds: [ACE_ID] } : {}),
    },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
  });

  /** A gated room: alice owns the attacker (amech), bob owns the Ace-carrier defender (bmech, evasion 20 so d20=1 always misses). */
  function setupDirectionRoom(dice: number[]) {
    const room = new EncounterRoom({ encounterId: "y", initial: emptyEncounter("y", "y"), dice: scriptedDiceSource(dice), roleOf, overlay: OVERLAY_WITH_ACE });
    const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const bobId = room.join(bob, "bob");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("amech", "alice", { evasion: 8, pos: { x: 10, y: 10 } }) } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("bmech", "bob", { evasion: 20, pos: { x: 0, y: 0 }, ace: true }) } });
    return { room, gm, alice, bob, gmid, aliceId, bobId };
  }

  /** Alice fires amech's rifle at bob's bmech → a guaranteed miss (d20=1 vs evasion 20) fires the Acrobatics reaction. */
  function fireAttack(room: EncounterRoom, aliceId: string) {
    room.handle(aliceId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
    });
  }

  test("the direction prompt WINDOW routes to the DEFENDER (mover) + GM — never a non-GM bystander (B2)", () => {
    const { room, gm, alice, bob, aliceId } = setupDirectionRoom([1]);
    fireAttack(room, aliceId);

    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.who).toBe("bmech");
    expect(p!.prompt.answerKind).toBe("direction");
    expect(p!.prompt.whoSlotIds).toEqual(["bob"]);
    // The GM's socket gets the SAME wire message too (B2 — direction-type never suppresses the
    // GM's floating window client-side either, since the card can't yet host a click-a-cell
    // affordance).
    const gp = gm.last("encounter_prompt");
    expect(gp).toBeDefined();
    expect(gp!.prompt.who).toBe("bmech");
    // The ATTACKER's owner (alice) — a non-GM bystander — never gets a copy.
    expect(alice.last("encounter_prompt")).toBeUndefined();
    expect(room.state.combatants["bmech"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
  });

  test("the DEFENDER (a DIFFERENT player from the attacker's controller) answers with reactionToward — resolves, attributed to the attacker; undo on the GM's shared stack", () => {
    const { room, bob, aliceId, bobId, gmid } = setupDirectionRoom([1]);
    fireAttack(room, aliceId);

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, reactionToward: { grid: "square" as const, x: 3, y: 0 } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    // The reaction move landed (a straight 3-space flight from the origin toward (3,0)).
    expect(room.state.combatants["bmech"]!.pos).toEqual({ grid: "square", x: 3, y: 0 });

    // Attributed to the ATTACKER (alice), like Brace. Encounter undo is ONE shared gameplay stack
    // the GM rewinds — a player cannot gameplay-undo, so the GM (not alice) issues the undo;
    // attribution still landed the batch on the shared stack.
    room.handle(gmid, { type: "encounter_undo" });
    expect(room.state.combatants["bmech"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
  });

  test("the resolution broadcast rides the direction prompt's id so any stale client-side copy auto-dismisses (mirrors Brace's auto-dismiss)", () => {
    const { room, gm, bob, aliceId, bobId } = setupDirectionRoom([1]);
    fireAttack(room, aliceId);
    // The GM holds its OWN copy of the wire prompt too (B2) — the defender's own prompt id is
    // what a stale copy on EITHER client would match on.
    expect(gm.last("encounter_prompt")!.prompt.promptId).toBe("move_toward:bmech");
    expect(bob.last("encounter_prompt")!.prompt.promptId).toBe("move_toward:bmech");

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, reactionToward: { grid: "square" as const, x: 3, y: 0 } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    // The general resolution broadcast (received table-wide, GM included) carries the SAME id.
    const change = gm.last("encounter_change")!;
    expect(change.resolution!.promptIds).toEqual(["move_toward:bmech"]);
    expect(change.resolution!.actorId).toBe("alice");
  });

  test("the GM may answer the defender's direction prompt using its OWN received copy (B2)", () => {
    const { room, gm, gmid, aliceId } = setupDirectionRoom([1]);
    fireAttack(room, aliceId);

    const gmPrompt = gm.last("encounter_prompt");
    expect(gmPrompt).toBeDefined();
    const answered = { ...gmPrompt!.prompt.intent, reactionToward: { grid: "square" as const, x: 3, y: 0 } };
    room.handle(gmid, { type: "encounter_intent", intent: answered });

    expect(room.state.combatants["bmech"]!.pos).toEqual({ grid: "square", x: 3, y: 0 });
  });

  test("a bystander (controls neither mech) can NOT answer — DENIED no-op", () => {
    const { room, bob, aliceId } = setupDirectionRoom([1]);
    const mallory = new FakeSocket();
    const malloryId = room.join(mallory, "mallory");
    fireAttack(room, aliceId);

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, reactionToward: { grid: "square" as const, x: 3, y: 0 } };
    room.handle(malloryId, { type: "encounter_intent", intent: answered });

    expect(room.state.combatants["bmech"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
  });
});

/**
 * The ATTACKER-MOVER twin of the direction-prompt suite above. That suite's Ace carrier is a
 * target-mover (the DEFENDER repositions on a miss); here the mover is the ATTACKER itself —
 * Siege Specialist's Impact and Hunter's Lunge both ship exactly this shape:
 * `move_self_toward_target{who:"self" (⇒ the attacker), toward:"chosen"}` fired at
 * `on_attack_declared`.
 *
 * **This is structurally same-actor, NOT cross-actor**, which is easy to get wrong from the
 * prompt-id mismatch alone (`move_toward:<attacker>` ≠ `move_toward:<target>`) without walking
 * through `sendDecisionPrompt`'s own routing rule. That rule is:
 * `decision.who === resolutionSource(echoedIntent)` ⇒ deliver ONLY to the acting socket, and —
 * load-bearing for this suite — **never record anything in the `PendingDecisionLedger` at all**
 * (the early `return` in `sendDecisionPrompt` precedes its `record()` call). For a self-lunge, the mover
 * ("self" ⇒ the attacker, since `fireAttackDeclared`'s gather is entirely attacker-sourced) is
 * BY CONSTRUCTION the same combatant `resolutionSource` returns for `request_attack`/
 * `gm_force` (`intent.attacker`) — so this is a same-actor prompt EVERY time, regardless of
 * who sent the intent. Consequence: sites A (`resolutionAttribution`), B (`isVerifiedAnswer`),
 * and C (`teardownAnsweredDecisions`) have NOTHING to act on here — the `PendingDecisionLedger`
 * never gains an entry, so there is nothing to redirect, verify, or leak. **Only site D**
 * (`refereeIntent.ts`'s `answeredPrompts` auto-dismiss ids) is live for this exact shape: it fires
 * unconditionally off the intent's own `reactionToward` field, with no `sendDecisionPrompt`
 * routing distinction at all — so hand-reconstructing that id as
 * `move_toward:${intent.target.id}` is wrong here too, with a narrower, same-client symptom (the
 * ANSWERING client's own modal, not "another client's").
 *
 * The genuinely cross-actor `forced_move_toward:` twin — which DOES exercise sites A/B/C, and
 * is the real analogue of the target-mover Ace suite above — is the next describe block down.
 */
describe("fire-context-map-click Phase 2, attacker-mover self-lunge twin (granted-movement-allowances Phase 1.2, D3, site D) — same-actor by construction", () => {
  const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
  const LUNGER_ID = "t_test_lunger:1";
  /** Mirrors the REAL shipped `t_siege_specialist:2`'s Impact clause shape (minus its
   *  for_each/condition/cap, irrelevant to this transport-only suite): a declared-phase
   *  self-lunge, `who` defaulted to `"self"` (⇒ the attacker). */
  const LUNGER_ENTRY: OverlayEntry = {
    id: LUNGER_ID,
    effects: [
      { kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "chosen" }] },
    ],
  };
  const OVERLAY_WITH_LUNGER = { ...SEED_OVERLAY, [LUNGER_ID]: LUNGER_ENTRY };

  const owned = (id: string, slot: string, opts: { evasion: number; pos: { x: number; y: number }; lunger?: boolean }): Combatant => ({
    id, kind: "mech", name: id,
    pos: { grid: "square", x: opts.pos.x, y: opts.pos.y },
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: opts.evasion, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      weapons: [{ id: "mw_plain", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
      ...(opts.lunger ? { pilotEffectIds: [LUNGER_ID] } : {}),
    },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
  });

  /** A gated room: alice owns the lunging attacker (amech), bob owns a plain target (bmech). */
  function setupLungeRoom(dice: number[]) {
    const room = new EncounterRoom({ encounterId: "lunge", initial: emptyEncounter("lunge", "lunge"), dice: scriptedDiceSource(dice), roleOf, overlay: OVERLAY_WITH_LUNGER });
    const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const bobId = room.join(bob, "bob");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("amech", "alice", { evasion: 8, pos: { x: 10, y: 10 }, lunger: true }) } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("bmech", "bob", { evasion: 8, pos: { x: 0, y: 0 } }) } });
    // **bmech's reaction slot is spent up front** so its Brace is not eligible and THIS block's
    // own halt is the one that surfaces. Load-bearing since `pre-activation-affordances` Phase 1:
    // the room now folds an `activate_unit` in front of a ready, controlled unit's action, so
    // alice's attack resolves on a real turn — which means `gatherReaction` is live and bob would
    // genuinely be offered a Brace, where before it was silently suppressed by the idle-phase
    // short-circuit. That suppression was the defect this project closed, not a property to lean
    // on. Using up Brace's once-per-round cap (rather than pre-declining via `choices`; the reaction
    // slot would reopen at the folded activation, `decisions/0056`) keeps the fixture out of
    // `refereeIntent`'s `answeredPrompts` derivation, which collects EVERY cross-actor key in
    // `choices` — a pre-declined Brace there would add a second auto-dismiss id to this block's
    // own, and the assertions below pin the list exactly.
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmid, activation: { ...room.state.activation, reactionUses: { bmech: { brace: 1 } } } } });
    return { room, gm, alice, bob, gmid, aliceId, bobId };
  }

  /** Alice fires amech's rifle at bob's bmech — the DECLARED-phase lunge halts before any dice. */
  function fireAttack(room: EncounterRoom, aliceId: string) {
    room.handle(aliceId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
    });
  }

  test("the direction prompt goes ONLY to the acting client (alice) — same-actor, no GM/bystander copy", () => {
    const { room, gm, alice, bob, aliceId } = setupLungeRoom([10, 5, 5]);
    fireAttack(room, aliceId);

    const p = alice.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.who).toBe("amech");
    expect(p!.prompt.promptId).toBe("move_toward:amech"); // mover = attacker, NOT target
    expect(p!.prompt.answerKind).toBe("direction");
    // Same-actor: neither the GM nor bob (the target's controller) receives a copy.
    expect(gm.last("encounter_prompt")).toBeUndefined();
    expect(bob.last("encounter_prompt")).toBeUndefined();
    expect(room.state.combatants["amech"]!.pos).toEqual({ grid: "square", x: 10, y: 10 }); // no state change yet
  });

  test("the answered re-submit lands the lunge AND the resolution's auto-dismiss id is the ATTACKER's prompt id, not a hand-reconstructed target id (site D)", () => {
    const { room, alice, aliceId } = setupLungeRoom([10, 5, 5]);
    fireAttack(room, aliceId);

    const p = alice.last("encounter_prompt")!;
    const answered = { ...p.prompt.intent, reactionToward: { grid: "square" as const, x: 8, y: 10 } };
    room.handle(aliceId, { type: "encounter_intent", intent: answered });

    // The lunge landed 2 spaces short of the authored dist:3 (attacker chose a nearer cell).
    expect(room.state.combatants["amech"]!.pos).toEqual({ grid: "square", x: 8, y: 10 });

    // THE ASSERTION THAT MATTERS (site D): the resolution's `promptIds` is what the ANSWERING
    // client's own modal needs to match to clear itself. Hand-reconstructing it in
    // `refereeIntent.ts` as `move_toward:${intent.target.id}` gives `move_toward:bmech` here —
    // WRONG (the mover is amech, not bmech) — so alice's own modal (opened against
    // `move_toward:amech`) would never see a matching id on the broadcast and would hang open
    // forever.
    const change = alice.last("encounter_change")!;
    expect(change.resolution!.promptIds).toEqual(["move_toward:amech"]);
    expect(change.resolution!.actorId).toBe("alice");
  });
});

/**
 * The wire twin of `spatialAnswerer.test.ts`'s `travelReachableCells` unit coverage: proves the
 * ENTIRE server-side chain (atom throw site → `resolve()`'s `NeedsDecision` → `refereeIntent.ts`'s
 * `needsDecisionPlan` → `EncounterRoom`'s `sendDecisionPrompt`) actually lands
 * `PromptRequest.reachableCells` on the wire `encounter_prompt` message a real browser session
 * would receive. `HUNTER_ENTRY` mirrors the REAL shipped `t_hunter:1` clause shape
 * (`toward:"target"` + `upTo:true` + `as:"flying"`) rather than reusing the `toward:"chosen"`
 * `LUNGER_ENTRY` above — the FIXED-direction shape is the only one `reachableCells` is ever
 * computed for (see `NeedsDecisionSignal.reachableCells`'s own doc); the companion test below
 * re-fires `LUNGER_ENTRY` itself as the positive-control contrast proving the field stays
 * genuinely absent for the OTHER shipped shape, not just unasserted.
 */
describe("granted-movement-allowances Phase 3.3 — PromptRequest.reachableCells reaches the wire for the FIXED-direction magnitude pick", () => {
  const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
  const HUNTER_ID = "t_test_hunter:1";
  const HUNTER_ENTRY: OverlayEntry = {
    id: HUNTER_ID,
    effects: [
      {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", phase: "declared" },
        effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "target", upTo: true, as: "flying" }],
      },
    ],
  };
  const OVERLAY_WITH_HUNTER = { ...SEED_OVERLAY, [HUNTER_ID]: HUNTER_ENTRY };

  const CHOSEN_ID = "t_test_chosen_lunge:1";
  const CHOSEN_ENTRY: OverlayEntry = {
    id: CHOSEN_ID,
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: [{ op: "move_self_toward_target", dist: 1, who: "self", toward: "chosen" }] }],
  };

  const owned = (id: string, slot: string, opts: { pos: { x: number; y: number }; effectId?: string }): Combatant => ({
    id,
    kind: "mech",
    name: id,
    pos: { grid: "square", x: opts.pos.x, y: opts.pos.y },
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      saveTarget: 11,
      allegiance: "pc",
      weapons: [{ id: "mw_plain", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
      ...(opts.effectId ? { pilotEffectIds: [opts.effectId] } : {}),
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: slot,
  });

  function setupRoom(overlay: Record<string, OverlayEntry>, attackerEffectId: string) {
    const room = new EncounterRoom({ encounterId: "hunter-reach", initial: emptyEncounter("hunter-reach", "hunter-reach"), dice: scriptedDiceSource([10, 5, 5]), roleOf, overlay });
    const alice = new FakeSocket();
    const aliceId = room.join(alice, "alice");
    const gmid = room.join(new FakeSocket(), "gm");
    // Straight vertical line, 5 cells apart — the ray's first 3 cells (dist:3) are (10,9)/(10,8)/(10,7).
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("amech", "alice", { pos: { x: 10, y: 10 }, effectId: attackerEffectId }) } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("bmech", "bob", { pos: { x: 10, y: 5 } }) } });
    return { room, alice, aliceId };
  }

  function fireAttack(room: EncounterRoom, aliceId: string): void {
    room.handle(aliceId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
    });
  }

  test("the FIXED-direction (Hunter-shaped) halt carries reachableCells — the exact ray-clamped, flight-aware set the engine would accept", () => {
    const { room, alice, aliceId } = setupRoom(OVERLAY_WITH_HUNTER, HUNTER_ID);
    fireAttack(room, aliceId);

    const p = alice.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.answerKind).toBe("direction");
    // Exactly the 3 ray cells the mover→target line offers, nearest-first — the SAME set
    // `travelReachableCells` (unit-proven separately) computes, reached end-to-end over the wire.
    expect(p!.prompt.reachableCells).toEqual([
      { grid: "square", x: 10, y: 9 },
      { grid: "square", x: 10, y: 8 },
      { grid: "square", x: 10, y: 7 },
    ]);
  });

  test("positive control: the SAME transport for a toward:\"chosen\" halt (Siege-Specialist-shaped) carries NO reachableCells — proves the field isn't just always present", () => {
    const { room, alice, aliceId } = setupRoom({ ...SEED_OVERLAY, [CHOSEN_ID]: CHOSEN_ENTRY }, CHOSEN_ID);
    fireAttack(room, aliceId);

    const p = alice.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.answerKind).toBe("direction");
    expect(p!.prompt.reachableCells).toBeUndefined();
  });
});

/**
 * The genuinely CROSS-ACTOR attacker-mover scenario, and the real analogue of the target-mover
 * Ace suite above (five parallel cases). Unlike the self-lunge twin just above (same-actor,
 * site D only), this exercises sites A (`resolutionAttribution`), C
 * (`teardownAnsweredDecisions`), and D together, AND covers the `forced_move_toward:` namespace
 * `t_hacker:1` mints (`interpret.ts`'s `interpretForcedMove`, `atom.toward === "chosen"`) — a
 * namespace a call site that only builds `move_toward:*` never recognizes.
 *
 * The carrier: `forced_move{target:"attacker", chooser:"target", toward:"chosen"}` on an
 * ON-HIT clause carried by the ATTACKER's own overlay (on-hit gather is attacker-sourced only
 * — `resolve/attackTriggerFires.ts`'s `seedHandlers`/`seedPilotHandlers`/`gatherSystemHandlers` all key off
 * `attacker.id` — so a `chooser:"target"` override is what makes the DECIDER a different
 * combatant from the attacker; this is the RAW-plausible "the target chooses to shove the
 * attacker back" shape, structurally identical to `t_hacker:1`'s own `chooser` field, just
 * pointed at `"target"` instead of the shipped default `"attacker"`). `chooser: "target"`
 * resolves via `ctx.actors.target` (the fire context's `primaryTarget`), which is NEVER the
 * same combatant as `resolutionSource(intent)` (`intent.attacker`) — genuinely cross-actor, so
 * the `PendingDecisionLedger` gains a REAL `forced_move_toward:<target.id>` entry, unlike the
 * self-lunge twin above.
 */
describe("fire-context-map-click Phase 2, cross-actor forced_move_toward twin (granted-movement-allowances Phase 1.2, D3, sites A/C/D) — the TARGET chooses to shove the ATTACKER back", () => {
  const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
  const SHOVER_ID = "t_test_shover:1";
  const SHOVER_ENTRY: OverlayEntry = {
    id: SHOVER_ID,
    effects: [
      { kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "forced_move", target: "attacker", chooser: "target", toward: "chosen", dist: 3 }] },
    ],
  };
  const OVERLAY_WITH_SHOVER = { ...SEED_OVERLAY, [SHOVER_ID]: SHOVER_ENTRY };

  const owned = (id: string, slot: string, opts: { evasion: number; pos: { x: number; y: number }; shover?: boolean }): Combatant => ({
    id, kind: "mech", name: id,
    pos: { grid: "square", x: opts.pos.x, y: opts.pos.y },
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: opts.evasion, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      weapons: [{ id: "mw_plain", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
      ...(opts.shover ? { pilotEffectIds: [SHOVER_ID] } : {}),
    },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
  });

  /** A gated room: alice owns the SHOVER-carrying attacker (amech), bob owns the target (bmech,
   *  evasion 8 so a scripted d20=20 always hits/crits and the on-hit clause fires). */
  function setupShoverRoom(dice: number[]) {
    const room = new EncounterRoom({ encounterId: "shove", initial: emptyEncounter("shove", "shove"), dice: scriptedDiceSource(dice), roleOf, overlay: OVERLAY_WITH_SHOVER });
    const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const bobId = room.join(bob, "bob");
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("amech", "alice", { evasion: 8, pos: { x: 10, y: 10 }, shover: true }) } });
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: owned("bmech", "bob", { evasion: 8, pos: { x: 0, y: 0 } }) } });
    // **bmech's reaction slot is spent up front** so its Brace is not eligible and THIS block's
    // own halt is the one that surfaces. Load-bearing since `pre-activation-affordances` Phase 1:
    // the room now folds an `activate_unit` in front of a ready, controlled unit's action, so
    // alice's attack resolves on a real turn — which means `gatherReaction` is live and bob would
    // genuinely be offered a Brace, where before it was silently suppressed by the idle-phase
    // short-circuit. That suppression was the defect this project closed, not a property to lean
    // on. Using up Brace's once-per-round cap (rather than pre-declining via `choices`; the reaction
    // slot would reopen at the folded activation, `decisions/0056`) keeps the fixture out of
    // `refereeIntent`'s `answeredPrompts` derivation, which collects EVERY cross-actor key in
    // `choices` — a pre-declined Brace there would add a second auto-dismiss id to this block's
    // own, and the assertions below pin the list exactly.
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmid, activation: { ...room.state.activation, reactionUses: { bmech: { brace: 1 } } } } });
    return { room, gm, alice, bob, gmid, aliceId, bobId };
  }

  function fireAttack(room: EncounterRoom, aliceId: string) {
    room.handle(aliceId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
    });
  }

  test("the direction prompt WINDOW routes to the DEFENDER (chooser, bob) + GM — never a non-GM bystander (mirrors Ace's B2)", () => {
    const { room, gm, alice, bob, aliceId } = setupShoverRoom([20, 5, 5, 5, 5, 5]);
    fireAttack(room, aliceId);

    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.who).toBe("bmech");
    expect(p!.prompt.promptId).toBe("forced_move_toward:bmech"); // the OTHER namespace
    expect(p!.prompt.answerKind).toBe("direction");
    expect(p!.prompt.whoSlotIds).toEqual(["bob"]);
    const gp = gm.last("encounter_prompt");
    expect(gp).toBeDefined();
    expect(gp!.prompt.promptId).toBe("forced_move_toward:bmech");
    // The attacker's owner (alice) — a non-GM bystander for THIS decision — never gets a copy.
    expect(alice.last("encounter_prompt")).toBeUndefined();
    expect(room.state.combatants["amech"]!.pos).toEqual({ grid: "square", x: 10, y: 10 }); // no state change yet
  });

  test("the DEFENDER (a DIFFERENT player from the attacker's controller) answers with reactionToward — resolves, attributed to the ATTACKER (site A); undo on the GM's shared stack", () => {
    const { room, bob, aliceId, bobId, gmid } = setupShoverRoom([20, 5, 5, 5, 5, 5]);
    fireAttack(room, aliceId);

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, reactionToward: { grid: "square" as const, x: 8, y: 10 } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    // The shove landed — amech pushed 2 spaces toward bob's chosen cell.
    expect(room.state.combatants["amech"]!.pos).toEqual({ grid: "square", x: 8, y: 10 });

    // Attributed to the ATTACKER (alice), exactly like Brace/Ace — THIS is site A's
    // `pendingDirectionDecision` widened corroboration doing real work: a `towardDefender` that
    // only tried `move_toward:${intent.target.id}` = `move_toward:bmech` looks up a DIFFERENT
    // STRING from the real key `forced_move_toward:bmech` — the lookup misses entirely,
    // `defenders` stays empty, and attribution falls back to the SENDER (bob) instead of the
    // attacker (alice).
    const change = bob.last("encounter_change")!;
    expect(change.resolution!.actorId).toBe("alice");

    room.handle(gmid, { type: "encounter_undo" });
    expect(room.state.combatants["amech"]!.pos).toEqual({ grid: "square", x: 10, y: 10 });
  });

  test("teardown actually clears the pending decision — no leak (site C)", () => {
    const { room, bob, aliceId, bobId } = setupShoverRoom([20, 5, 5, 5, 5, 5]);
    fireAttack(room, aliceId);

    // Positive witness the halt genuinely registered a pending decision before answering it —
    // an absence check with no live window proves nothing.
    const ledger = (room as unknown as { pendingDecisions: PendingDecisionLedger }).pendingDecisions;
    expect(ledger.deciderFor("forced_move_toward:bmech")).toBe("bmech");

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, reactionToward: { grid: "square" as const, x: 8, y: 10 } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    // THE ASSERTION THAT MATTERS (site C): the entry is gone — not left dangling forever. A
    // `teardownAnsweredDecisions` that only tore down `move_toward:${intent.target.id}` =
    // `move_toward:bmech` targets a key that was never in the map to begin with (the real key is
    // `forced_move_toward:bmech`) — so the genuine entry leaks permanently and the decision card
    // never resolves.
    expect(ledger.deciderFor("forced_move_toward:bmech")).toBeUndefined();
    expect(ledger.pendingCount).toBe(0);
  });

  test("the resolution broadcast rides the FORCED_MOVE_TOWARD prompt's id so any stale client-side copy auto-dismisses (site D, other-namespace twin)", () => {
    const { room, gm, bob, aliceId, bobId } = setupShoverRoom([20, 5, 5, 5, 5, 5]);
    fireAttack(room, aliceId);
    expect(gm.last("encounter_prompt")!.prompt.promptId).toBe("forced_move_toward:bmech");

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, reactionToward: { grid: "square" as const, x: 8, y: 10 } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    const change = gm.last("encounter_change")!;
    expect(change.resolution!.promptIds).toEqual(["forced_move_toward:bmech"]);
    expect(change.resolution!.actorId).toBe("alice");
  });

  test("the GM may answer the defender's direction prompt using its OWN received copy (B2)", () => {
    const { room, gm, gmid, aliceId } = setupShoverRoom([20, 5, 5, 5, 5, 5]);
    fireAttack(room, aliceId);

    const gmPrompt = gm.last("encounter_prompt");
    expect(gmPrompt).toBeDefined();
    const answered = { ...gmPrompt!.prompt.intent, reactionToward: { grid: "square" as const, x: 8, y: 10 } };
    room.handle(gmid, { type: "encounter_intent", intent: answered });

    expect(room.state.combatants["amech"]!.pos).toEqual({ grid: "square", x: 8, y: 10 });
  });

  test("a bystander (controls neither mech) can NOT answer — DENIED no-op", () => {
    const { room, bob, aliceId } = setupShoverRoom([20, 5, 5, 5, 5, 5]);
    const mallory = new FakeSocket();
    const malloryId = room.join(mallory, "mallory");
    fireAttack(room, aliceId);

    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, reactionToward: { grid: "square" as const, x: 8, y: 10 } };
    room.handle(malloryId, { type: "encounter_intent", intent: answered });

    expect(room.state.combatants["amech"]!.pos).toEqual({ grid: "square", x: 10, y: 10 });
  });
});

/**
 * **A pending decision fans out to EVERY controller, and the first answer wins.**
 *
 * Two things are proven here that a reading of the code cannot establish. The fan-out
 * (C2.1/C2.2) is a widening of `sendDecisionPrompt`'s recipient set, so its risk is that a
 * co-driver silently never receives their own unit's prompt — a defect that renders as "the game
 * is stuck" at the table, with nothing in a log to explain it.
 *
 * The second (C2.3): a second controller answering the same prompt should be a harmless no-op,
 * because `teardownDecision` deletes the promptId from the `PendingDecisionLedger` when the first
 * answer resolves, so the second finds no recorded decider and falls through to the ordinary
 * gate. That reasoning is correct on inspection — and inspection is exactly what a race is good
 * at defeating, so it is asserted here rather than assumed.
 */
describe("unit-control-assignment C2 — a decision fans out to every controller; first answer wins", () => {
  const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
  const shared = (id: string, owner: string, co: string[]): Combatant => ({
    id, kind: "mech", name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: owner, coControllerSlotIds: co,
  });
  const owned = (id: string, slot: string): Combatant => ({ ...shared(id, slot, []), coControllerSlotIds: [] });

  /** alice attacks; the defender `bmech` is owned by bob and CO-DRIVEN by carol. */
  function setupSharedDefenderRoom(dice: number[]) {
    const room = new EncounterRoom({ encounterId: "co", initial: emptyEncounter("co", "co"), dice: scriptedDiceSource(dice), roleOf });
    const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket(), carol = new FakeSocket();
    const gmid = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");
    const bobId = room.join(bob, "bob");
    const carolId = room.join(carol, "carol");
    for (const c of [owned("amech", "alice"), shared("bmech", "bob", ["carol"])]) {
      room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    }
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "amech" } });
    room.handle(aliceId, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });
    return { room, gm, alice, bob, carol, gmid, aliceId, bobId, carolId };
  }

  test("C2.1/C2.2 — the prompt reaches the owner of record AND the co-driver, and still never a bystander", () => {
    const { room, gm, alice, bob, carol } = setupSharedDefenderRoom([15, 4, 99, 99]);

    // The owner of record still gets it, exactly as before shared control.
    const bp = bob.last("encounter_prompt");
    expect(bp).toBeDefined();
    expect(bp!.prompt.promptId).toBe("brace:bmech");
    // THE WIDENING: the co-driver gets their own copy. Without this, carol's own unit's
    // Brace decision would be invisible to her and the table would simply stall.
    const cp = carol.last("encounter_prompt");
    expect(cp).toBeDefined();
    expect(cp!.prompt.promptId).toBe("brace:bmech");
    // The wire field is a LIST carrying BOTH controllers — deliberately not a scalar, because
    // all four of its consumers are membership tests. Owner of record first.
    expect(bp!.prompt.whoSlotIds).toEqual(["bob", "carol"]);
    expect(cp!.prompt.whoSlotIds).toEqual(["bob", "carol"]);
    // The GM backstop is unchanged.
    expect(gm.last("encounter_prompt")!.prompt.whoSlotIds).toEqual(["bob", "carol"]);
    // THE CONTROL: widening the recipient set must not widen it to EVERYONE. Alice — the
    // attacker's owner, a non-GM bystander who controls neither side as decider — still
    // gets nothing, exactly as before.
    expect(alice.last("encounter_prompt")).toBeUndefined();
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);
  });

  test("C2.1 — a CO-DRIVER can actually answer their own unit's prompt, and the resolution lands", () => {
    const { room, carol, carolId } = setupSharedDefenderRoom([15, 4, 99, 99]);
    const answered = { ...carol.last("encounter_prompt")!.prompt.intent, choices: { "brace:bmech": "brace" } };
    room.handle(carolId, { type: "encounter_intent", intent: answered });

    // Braced: the 4 damage is halved to 2 (20 → 18) and the Braced status lands. If the
    // co-driver's answer had been rejected, HP would still be 20 — the prompt would simply
    // never resolve, which is the "stuck table" failure this widening exists to prevent.
    expect(room.state.combatants["bmech"]!.current.hp).toBe(18);
  });

  /**
   * C2.3. Both controllers legitimately hold the same prompt, so both can legitimately click —
   * whoever gets there first decides, same as whoever picks up the dice. The second click must
   * not re-apply the reaction.
   */
  test("C2.3 — the SECOND controller's answer to an already-resolved prompt is a no-op, not a double-apply", () => {
    const { room, bob, bobId, carolId } = setupSharedDefenderRoom([15, 4, 99, 99]);
    const answered = { ...bob.last("encounter_prompt")!.prompt.intent, choices: { "brace:bmech": "brace" } };

    // Carol answers first — the reaction fires, damage is halved.
    room.handle(carolId, { type: "encounter_intent", intent: answered });
    const hpAfterFirst = room.state.combatants["bmech"]!.current.hp;
    expect(hpAfterFirst).toBe(18);

    // Bob answers the SAME, now-torn-down prompt a moment later. The promptId is gone from
    // the `PendingDecisionLedger`, so the entitlement lookup misses and this falls through to
    // the ordinary gate rather than re-running the interception.
    room.handle(bobId, { type: "encounter_intent", intent: answered });
    expect(room.state.combatants["bmech"]!.current.hp).toBe(hpAfterFirst);
  });
});
