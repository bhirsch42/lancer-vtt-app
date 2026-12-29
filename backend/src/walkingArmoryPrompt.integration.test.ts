/**
 * Firing a Skirmish with a MAIN ranged weapon on a mech carrying `t_walking_armory:1` must
 * PROMPT for the ammo choice (thumper/shock/mag) pre-roll — the same `choose` transport Brace /
 * variable-damage-type ride. A CLI run can look healthy while the browser shows no prompt at all,
 * because the CLI supplies a scripted ammo choice which the `choose` consumes, never exercising
 * the unanswered→prompt path.
 *
 * This drives the REAL authoritative `EncounterRoom` interactively (the room always resolves
 * with `interactive: true`), firing `request_attack` with NO recorded ammo choice, and asserts
 * an `encounter_prompt` for `walking_armory:ammo` reaches the acting socket.
 *
 * **The ammo pick sits BEHIND an opt-in gate.** `t_walking_armory:1`'s `effects[0]` (the
 * `on_attack_declared` clause carrying this `choose`) is `requiresOptIn: true` / `name:
 * "walking_armory_expend"` / `optInDefault: false`, because RAW is "you MAY expend one charge to
 * apply one of the following". So the whole clause — including the ammo prompt this file pins —
 * is conditioned on a SEPARATE recorded answer, `choices["optIn:walking_armory_expend"] =
 * "true"`, checked in `triggerBus.ts`'s `fireTrigger` before the clause's `effect` (the `choose`)
 * ever runs. The first test records that opt-in acceptance so the ammo prompt still fires (RAW's
 * ammo choice is still unanswered, so it still needs a prompt); the second fires with NO choices
 * at all — the RAW-correct default — and proves the walking-armory ammo prompt specifically never
 * raises (resolution proceeds to whatever the NEXT decision point is, e.g. the defender's own
 * Brace offer, an unrelated mechanism this file doesn't pin the identity of).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

function loadWalkingArmory(): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay/t_walking_armory-1.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`walking_armory entry failed the schema gate: ${gated.error}`);
  return gated.data;
}

const OVERLAY = { ...SEED_OVERLAY, "t_walking_armory:1": loadWalkingArmory() };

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

/** A mech carrying Walking Armory (pilotEffectIds) + a MAIN ranged weapon (the RAW gate). */
function armed(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, allegiance: "pc",
      weapons: [{ id: "mw_rifle", name: "Assault Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 }],
      pilotEffectIds: ["t_walking_armory:1"],
      // Ammo Case I as spawn freezes it (`freezeLimitedSystemPools`): the talent offers a round only while the Case holds charges.
      equippedSystems: [{ id: "ms_walking_armory_1", instanceId: "talentsystem:0", name: "Ammo Case", tags: [{ id: "tg_limited", val: 6 }] }],
      affordances: [{ key: "ms_walking_armory_1", source: { kind: "effect", entityId: "ms_walking_armory_1" }, limited: { max: 6, pool: "ms_walking_armory_1" } }],
    },
    pos: { grid: "square", x: 0, y: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function plainTarget(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc" },
    pos: { grid: "square", x: 3, y: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

describe("walking_armory ammo prompt (Session A item 4a repro)", () => {
  test("firing a MAIN ranged attack with the opt-in ACCEPTED but no recorded ammo choice prompts the acting client pre-roll", () => {
    const room = new EncounterRoom({ encounterId: "wa", initial: emptyEncounter("wa", "wa"), dice: scriptedDiceSource([15, 3]), overlay: OVERLAY });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [armed("A"), plainTarget("B")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "A" } });

    const hpBefore = room.state.combatants["B"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "A",
        target: { kind: "unit", id: "B" },
        weapon: "mw_rifle",
        accuracy: 0,
        // The whole clause (including this prompt) is gated behind the opt-in — accept it here
        // so the still-unanswered ammo `choose` reaches the prompt.
        choices: { "optIn:walking_armory_expend": "true" },
      },
    });

    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.promptId).toBe("walking_armory:ammo");
    expect(prompt!.prompt.options.map((o) => o.id)).toEqual(["thumper", "shock", "mag"]);
    // It must be a prompt, NOT a silent resolution: no damage landed yet.
    expect(room.state.combatants["B"]!.current.hp).toBe(hpBefore);
  });

  test("firing with NO choices at all (the RAW-correct default, optInDefault: false): the walking-armory ammo prompt never raises", () => {
    const room = new EncounterRoom({ encounterId: "wa-decline", initial: emptyEncounter("wa-decline", "wa-decline"), dice: scriptedDiceSource([15, 3]), overlay: OVERLAY });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [armed("A"), plainTarget("B")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "A" } });

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "mw_rifle", accuracy: 0 },
    });

    // A prompt for something else (e.g. the defender's own Brace offer) may still legitimately
    // fire — that establishes resolution genuinely reached a decision point, not a silent no-op.
    // What must NOT happen, specifically, is the walking-armory ammo prompt: assert the thing
    // this test is actually about, not the identity of whichever unrelated prompt happens to be
    // next (pinning that would break the moment that OTHER mechanism legitimately changes).
    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.promptId).not.toBe("walking_armory:ammo");
  });
});
