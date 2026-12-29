/**
 * **Cross-actor attribution when the attacker is a GM-controlled NPC.**
 *
 * The chain, all in `backend/src/encounterRoom.ts`'s `encounter_intent` case:
 *
 *  1. Answering a cross-actor reaction re-submits the ATTACKER's intent, so the room calls
 *     `resolutionAttribution(msg.intent, id)` to redirect attribution off the answering socket
 *     and onto the attacker.
 *  2. `resolutionAttribution` ends at `state.combatants[source]?.controllerSlotId ?? senderSlot`
 *     — the fallback its own comment describes as "a GM-owned/NPC source — keep the original
 *     GM-driven attribution".
 *  3. A GM-controlled NPC attacker has **no** `controllerSlotId`, so that fallback hands back the
 *     ANSWERING PLAYER's slot rather than the GM's.
 *  4. `canResolveIntent` then runs with the player as actor, `controls(state, attacker, player)`
 *     is false, and the room logs `denied intent from <slot> (not attacker's controller)` and
 *     `break`s — a silent no-op, with NO rejection message sent back to the client. A VERIFIED
 *     answer (one the server itself raised, tracked in the `PendingDecisionLedger`) skips that
 *     re-check; an unverified one does not, which is what the SECURITY case pins.
 *
 * Everything is held fixed across the three cases so the attribution axis is the only variable:
 * the SAME room shape, the SAME activation (the defender is the acting unit — the real Overwatch
 * shape, where an NPC shoots a player mid-move), the SAME dice, the GM fires the shot in every
 * case, and the answered intent is the byte-identical echoed payload with the byte-identical
 * `choices`.
 *
 *  - **SUBJECT** — NPC attacker, the DEFENDER'S PLAYER answers.
 *  - **CONTROL A (identical-mechanism)** — NPC attacker, the **GM** answers the same payload.
 *    Only the answering socket differs from the subject. Must be ALLOWED (`isGm` ⇒ the gate
 *    passes), or the defect is somewhere other than attribution and this whole file is measuring
 *    the wrong thing.
 *  - **CONTROL B (root-cause discriminator)** — a PLAYER-controlled mech attacker owned by a
 *    DIFFERENT player slot (the `brace-reaction.e2e.ts` shape), the defender's player answers.
 *    Must be ALLOWED, because `resolutionSource`'s combatant HAS a `controllerSlotId` to redirect
 *    to. This is what proves the defect is specifically "the attacker has no slot", and not
 *    "players can never answer a Brace".
 *
 * Every absence assertion is preceded by the positive witness that establishes its window: the
 * Brace prompt is proven raised (and the pre-answer HP proven un-decremented) before any "the
 * answer did nothing" claim, and both controls prove damage DOES land through the identical path.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket recording every decoded message (mirrors `promptRoundtrip.integration.test.ts`). */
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

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

const RIFLE = {
  id: "mw_plain",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A player-controlled PC mech (`controllerSlotId` set — the shape that HAS a slot to redirect to). */
function playerMech(id: string, slot: string): Combatant {
  return {
    id, kind: "mech", name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: slot,
  };
}

/**
 * A GM-driven NPC — deliberately **no** `controllerSlotId` (that absence is the whole subject of
 * this file) and `kind: "npc"` so it is a genuine GM-owned unit, not a mech with the field elided.
 */
function gmNpc(id: string): Combatant {
  return {
    id, kind: "npc", name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 }, statuses: [],
  };
}

/**
 * A gated room. `attacker` is either the GM-owned NPC ("npc") or alice's player mech ("player");
 * the defender is always bob's mech `bmech`. The DEFENDER is the acting unit in every case — the
 * real Overwatch shape (an NPC shoots the player who is currently moving) and, more importantly,
 * one fixed activation across subject and both controls.
 */
function setupRoom(attacker: "npc" | "player") {
  const room = new EncounterRoom({
    encounterId: "npc-brace", initial: emptyEncounter("npc-brace", "npc-brace"),
    dice: scriptedDiceSource([15, 4, 99, 99]), roleOf,
  });
  const gm = new FakeSocket(), alice = new FakeSocket(), bob = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  const bobId = room.join(bob, "bob");
  const attackerCombatant = attacker === "npc" ? gmNpc("foe") : playerMech("amech", "alice");
  for (const c of [attackerCombatant, playerMech("bmech", "bob")]) {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
  }
  // Sequence the fight so the ATTACKER is the acting unit — an ordinary (non-reaction) attack is
  // hard-rejected out of turn (`economy.ts`'s `checkBudget`), and `gatherReaction` returns
  // NO_REACTION unless `activation.turn.phase === "acting"`. The SAME three-command sequence runs
  // for both attacker shapes: the defender takes the opening (pc) turn and ends it, then the
  // attacker activates. In the NPC room `end_turn` flips `activeSide` to "npc" (an able npc
  // exists); in the player-attacker room there is no npc side, so it stays "pc" — either way the
  // attacker is next up, and the defender's own reaction slot is untouched.
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "bmech" } });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmid, combatantId: "bmech" } });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: attackerCombatant.id } });
  return { room, gm, alice, bob, gmid, aliceId, bobId, attackerId: attackerCombatant.id };
}

/** The GM fires the attacker's rifle at bmech → the resolution pauses on the Brace interception. */
function fireAttack(room: EncounterRoom, gmid: string, attackerId: string) {
  room.handle(gmid, {
    type: "encounter_intent",
    intent: { type: "request_attack", attacker: attackerId, target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0 },
  });
}

/** Run `fn` with `console.warn` captured, returning every warning line it emitted. */
function captureWarnings(fn: () => void): string[] {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  try { fn(); } finally { console.warn = original; }
  return lines;
}

describe("a GM-controlled NPC attacker's Brace prompt — cross-actor attribution", () => {
  test("SUBJECT (fixed 2026-07-30, Phase 2.0): the defending PLAYER answers an NPC attacker's Brace prompt — ALLOWED, damage lands", () => {
    const { room, gm, bob, gmid, bobId, attackerId } = setupRoom("npc");
    expect(attackerId).toBe("foe");
    // Positive witness #0 — the attacker really has no controlling slot (the whole premise).
    expect(room.state.combatants["foe"]!.controllerSlotId).toBeUndefined();
    expect(room.state.combatants["bmech"]!.controllerSlotId).toBe("bob");

    fireAttack(room, gmid, "foe");

    // ── Positive witnesses: the Brace window really opened, keyed to bob's mech, and the shot
    // ── is genuinely PAUSED (damage not yet applied). Without these the "the answer worked"
    // ── assertions below would be true for the wrong reason.
    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.promptId).toBe("brace:bmech");
    expect(p!.prompt.who).toBe("bmech");
    expect(p!.prompt.whoSlotIds).toEqual(["bob"]);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);

    // ── THE SUBJECT: bob (who controls the DEFENDER, and received the prompt) answers "brace".
    const answered = { ...p!.prompt.intent, choices: { "brace:bmech": "brace" } };
    const warnings = captureWarnings(() => {
      room.handle(bobId, { type: "encounter_intent", intent: answered });
    });

    // Not denied — the attacker-control re-check is skipped for a VERIFIED answer.
    expect(warnings.filter((w) => w.includes("denied intent"))).toEqual([]);

    // Braced ⇒ Resistance halves the 4 → 2. Damage LANDED, the status landed, the reaction spent —
    // the SAME outcome Control A (the GM answering the byte-identical payload) already produces.
    expect(room.state.combatants["bmech"]!.current.hp).toBe(18);
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(room.state.activation.reactionSlot["bmech"]).toBe(0);
    expect(gm.last("encounter_change")!.resolution!.promptIds).toEqual(["brace:bmech"]);
  });

  test("CONTROL A (identical mechanism): the GM answers the byte-identical payload in the same room — ALLOWED, damage lands", () => {
    const { room, gm, bob, gmid, bobId, attackerId } = setupRoom("npc");
    expect(attackerId).toBe("foe");
    fireAttack(room, gmid, "foe");

    // Same positive witnesses as the subject — same prompt, same paused shot.
    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.promptId).toBe("brace:bmech");
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);

    // The payload is byte-identical to the subject's (built off the DEFENDER's own received
    // prompt copy, exactly as the subject does) — the ONLY difference is which socket sends it.
    const answered = { ...p!.prompt.intent, choices: { "brace:bmech": "brace" } };
    const warnings = captureWarnings(() => {
      room.handle(gmid, { type: "encounter_intent", intent: answered });
    });
    expect(warnings.filter((w) => w.includes("denied intent"))).toEqual([]);
    void bobId;

    // Braced ⇒ Resistance halves the 4 → 2. Damage LANDED, the status landed, the reaction spent.
    expect(room.state.combatants["bmech"]!.current.hp).toBe(18);
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(room.state.activation.reactionSlot["bmech"]).toBe(0);
    // The resolution broadcast rode the prompt id (so a stale client copy auto-dismisses).
    expect(gm.last("encounter_change")!.resolution!.promptIds).toEqual(["brace:bmech"]);
  });

  test("CONTROL B (root cause): with a PLAYER-controlled attacker owned by a DIFFERENT slot, the defender's player answering is ALLOWED", () => {
    const { room, gm, bob, gmid, bobId, attackerId } = setupRoom("player");
    expect(attackerId).toBe("amech");
    // The discriminating difference from the subject: this attacker HAS a controlling slot for
    // `resolutionAttribution` to redirect to.
    expect(room.state.combatants["amech"]!.controllerSlotId).toBe("alice");

    fireAttack(room, gmid, "amech");

    const p = bob.last("encounter_prompt");
    expect(p).toBeDefined();
    expect(p!.prompt.promptId).toBe("brace:bmech");
    expect(room.state.combatants["bmech"]!.current.hp).toBe(20);

    // The SAME sender (bob) and the SAME choices as the subject — only the attacker's ownership
    // differs, and here the answer goes through.
    const answered = { ...p!.prompt.intent, choices: { "brace:bmech": "brace" } };
    const warnings = captureWarnings(() => {
      room.handle(bobId, { type: "encounter_intent", intent: answered });
    });
    expect(warnings.filter((w) => w.includes("denied intent"))).toEqual([]);

    expect(room.state.combatants["bmech"]!.current.hp).toBe(18);
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(room.state.activation.reactionSlot["bmech"]).toBe(0);
    // Attributed to the ATTACKER's controlling slot, which is what the NPC case cannot produce.
    expect(gm.last("encounter_change")!.resolution!.actorId).toBe("alice");
  });

  test("SECURITY (Phase 2.0): a forged choices key for a prompt the server NEVER raised must NOT skip the attacker-control gate — DENIED", () => {
    const { room, gm, bob, gmid, bobId, attackerId } = setupRoom("npc");
    expect(attackerId).toBe("foe");
    expect(room.state.combatants["foe"]!.controllerSlotId).toBeUndefined();
    expect(room.state.combatants["bmech"]!.controllerSlotId).toBe("bob");

    // ── Positive witness first (this establishes the window: the room/attribution/dice
    // ── machinery genuinely works end to end for a LEGITIMATE answer, so a subsequent denial
    // ── can't be blamed on some unrelated breakage). Fire the real attack and let bob answer it
    // ── legitimately via the real, server-issued prompt — the exact SUBJECT flow above.
    fireAttack(room, gmid, "foe");
    const real = bob.last("encounter_prompt");
    expect(real).toBeDefined();
    expect(real!.prompt.promptId).toBe("brace:bmech");
    const legitAnswer = { ...real!.prompt.intent, choices: { "brace:bmech": "brace" } };
    const legitWarnings = captureWarnings(() => {
      room.handle(bobId, { type: "encounter_intent", intent: legitAnswer });
    });
    expect(legitWarnings.filter((w) => w.includes("denied intent"))).toEqual([]);
    expect(room.state.combatants["bmech"]!.current.hp).toBe(18); // Braced halved 4 -> 2
    expect(room.state.combatants["bmech"]!.statuses.some((s) => s.name === "Braced")).toBe(true);

    // ── THE ATTACK: bob (who does NOT control "foe") hand-crafts a FRESH `request_attack` intent
    // ── — never echoed off any real `encounter_prompt` the server sent — naming "foe" as attacker
    // ── (the slotless GM/NPC) and forging a `choices` key, `"brace:bmech"`, shaped EXACTLY like a
    // ── real Brace answer and naming a decider (bmech) bob genuinely controls. The key
    // ── PATTERN-MATCHES `isReactionPromptId`/`reactionDefenderId` — the same forgeable leg
    // ── `resolutionAttribution`'s own `entitled` uses — but the server never actually raised
    // ── THIS promptId for THIS resolution (the real one from above already resolved and was torn
    // ── down by `teardownAnsweredDecisions`, so the `PendingDecisionLedger` holds nothing for it).
    // ── If `isVerifiedAnswer` mistakenly trusted the pattern-matched leg instead of the
    // ── ledger, this would skip the attacker-control gate and let bob fire
    // ── "foe"'s weapon under his own attribution — a privilege escalation.
    const forged = {
      type: "request_attack" as const,
      attacker: "foe",
      target: { kind: "unit" as const, id: "bmech" },
      weapon: "mw_plain",
      accuracy: 0,
      choices: { "brace:bmech": "brace" },
    };
    const before = {
      hp: room.state.combatants["bmech"]!.current.hp,
      reactionSlot: room.state.activation.reactionSlot["bmech"] ?? 1,
      bobMessages: bob.received.length,
      gmChanges: gm.count("encounter_change"),
    };
    const warnings = captureWarnings(() => {
      room.handle(bobId, { type: "encounter_intent", intent: forged });
    });

    // DENIED — the attacker-control gate holds, and logs exactly why.
    expect(warnings.some((w) => w.includes("denied intent from bob (not attacker's controller)"))).toBe(true);

    // Nothing moved: no further damage, no new resolution — bob hears back only the
    // `permission` rejection frame naming the denial.
    expect(room.state.combatants["bmech"]!.current.hp).toBe(before.hp);
    expect(room.state.activation.reactionSlot["bmech"] ?? 1).toBe(before.reactionSlot);
    expect(gm.count("encounter_change")).toBe(before.gmChanges);
    expect(bob.received.length).toBe(before.bobMessages + 1);
    expect(bob.received.at(-1)).toMatchObject({ type: "encounter_command_rejected", category: "permission" });
  });
});
