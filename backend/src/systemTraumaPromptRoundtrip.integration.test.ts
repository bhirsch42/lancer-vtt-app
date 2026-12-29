/**
 * The System Trauma "of your choice" **prompt round-trip** — mirrors
 * `promptRoundtrip.integration.test.ts`'s Brace case, proving the SAME transport carries a
 * DIFFERENT interception point (mid structure-damage cascade, not the pre-commit reaction
 * window): an unanswered "of your choice" pick returns `needs_decision{who: target}`; the
 * answered re-submit records the choice and re-resolves to destroy the CHOSEN item — not the
 * deterministic auto-pick — proving the choice is honored.
 *
 * `who = target` here is the degenerate same-actor case in this single-socket test (the acting
 * socket owns both combatants, so the cross-actor GM/defender-slot routing never engages) — the
 * routing itself is generic (`encounterRoom.ts`'s `result.who === resolutionSource(intent)`
 * branch), so it needs no new plumbing here; a bare test room with no roles falls back to the
 * acting socket regardless (see that file's own comment).
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, systemTraumaPromptId } from "@lancer-vtt/rules";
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

const plainWeapon = (id: string, instanceId: string) => ({
  id,
  instanceId,
  name: id,
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const },
  ap: false,
  overkill: false,
  reliable: 0,
});

/** An unarmed attacker (no loadout — the FALLBACK_WEAPON unarmed strike is enough). */
function attacker(id: string): Combatant {
  return {
    id, kind: "mech", name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
    current: { hp: 20, heat: 0 }, statuses: [],
  };
}

/** A mech carrying TWO real frozen weapons on two DIFFERENT mounts — the System Trauma target set. */
function twoMountMech(id: string): Combatant {
  return {
    id, kind: "mech", name: id,
    base: {
      maxHp: 3, maxHeat: 6, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 3, maxStress: 4,
      weapons: [plainWeapon("wpn_a", "0:0"), plainWeapon("wpn_b", "1:0")],
      mounts: [
        { type: "Aux", slots: [{ weaponInstanceId: "0:0" }] },
        { type: "Aux", slots: [{ weaponInstanceId: "1:0" }] },
      ],
    },
    current: { hp: 3, heat: 0, structure: 3, stress: 4 },
    statuses: [],
  };
}

describe("System Trauma prompt round-trip (system-trauma-destruction Phase 4)", () => {
  test("an unanswered 'of your choice' pick prompts (who = target); the answered re-submit destroys the CHOSEN mount, not the deterministic default", () => {
    // Dice: d20=8 (hit vs evasion 1), dmg 1d6=4 (3 HP → 0, 1 excess), structure-check 1d6=3
    // (lowest in 2-4 → System Trauma), category 1d6=2 (≤3 → mount). Trailing 99s are a re-draw
    // tripwire — any draw past this recorded prefix would surface them.
    const room = new EncounterRoom({
      encounterId: "enc-trauma",
      initial: emptyEncounter("enc-trauma", "enc-trauma"),
      dice: scriptedDiceSource([8, 4, 3, 2, 99, 99]),
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [attacker("A"), twoMountMech("B")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    // ── leg 1: the attack cascades into a System Trauma row and pauses on the mount choice ──
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 },
    });

    const promptId = systemTraumaPromptId("B", 2); // remainingStructure = 2 after the just-taken point
    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.who).toBe("B"); // the DEFENDER's own choice — a cross-actor `who`
    expect(prompt!.prompt.promptId).toBe(promptId);
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["mount:0", "mount:1"]);
    // Damage was already rolled/recorded but nothing committed yet.
    expect((prompt!.prompt.intent as { recordedDice?: number[] }).recordedDice).toEqual([8, 4, 3, 2]);
    expect(room.state.combatants["B"]!.current.hp).toBe(3);
    expect(room.state.combatants["B"]!.current.structure).toBe(3);

    // ── leg 2: answer 'mount:1' — the SECOND valid mount, NOT the deterministic 'mount:0' the
    // auto-pick would take — proving the CHOICE is honored, not the fallback ──
    const answered = { ...prompt!.prompt.intent, choices: { [promptId]: "mount:1" } };
    room.handle(aid, { type: "encounter_intent", intent: answered });

    // Replayed the recorded dice (never re-rolled): hp cascades 3 → 0 → reset to 3 → minus the
    // 1 excess → 2; structure 3 → 2.
    expect(room.state.combatants["B"]!.current.hp).toBe(2);
    expect(room.state.combatants["B"]!.current.structure).toBe(2);
    // mount:1's weapon (key "1:0") was destroyed — mount:0's weapon ("0:0", the deterministic
    // default) is untouched.
    expect(room.state.combatants["B"]!.current.resources?.["destroyed:1:0"]).toBe(1);
    expect(room.state.combatants["B"]!.current.resources?.["destroyed:0:0"]).toBeUndefined();

    // Auto-dismiss: the resolution BROADCAST carries the answered System Trauma prompt id — the
    // field the frontend's stale-modal auto-dismiss keys on, mirroring how Brace's own roundtrip
    // asserts its own id rides the broadcast's `promptIds` (`promptRoundtrip.integration.test.ts`).
    const change = a.last("encounter_change")!;
    expect(change.resolution!.promptIds).toEqual([promptId]);

    // ── undo reverts the WHOLE resolution (hp, structure, AND the destroyed item) in one step ──
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["B"]!.current.hp).toBe(3);
    expect(room.state.combatants["B"]!.current.structure).toBe(3);
    expect(room.state.combatants["B"]!.current.resources?.["destroyed:1:0"]).toBeUndefined();
  });

  test("a pre-declared choice resolves in ONE round-trip (no prompt) — same as every other `choose`", () => {
    const promptId = systemTraumaPromptId("B", 2);
    const room = new EncounterRoom({
      encounterId: "enc-trauma-pre",
      initial: emptyEncounter("enc-trauma-pre", "enc-trauma-pre"),
      dice: scriptedDiceSource([8, 4, 3, 2]),
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [attacker("A"), twoMountMech("B")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, choices: { [promptId]: "mount:1" } },
    });

    expect(a.last("encounter_prompt")).toBeUndefined();
    expect(room.state.combatants["B"]!.current.resources?.["destroyed:1:0"]).toBe(1);
    expect(room.state.combatants["B"]!.current.resources?.["destroyed:0:0"]).toBeUndefined();
  });
});
