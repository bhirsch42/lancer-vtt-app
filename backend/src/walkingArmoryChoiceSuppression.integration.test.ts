/**
 * The engine-tier POSITIVE twin of
 * `walkingArmoryPrompt.integration.test.ts`. That file pins the negative space: firing with
 * NO recorded ammo choice raises `encounter_prompt` for `walking_armory:ammo` and resolution
 * halts (no damage). This file pins the flip side — preselecting is nothing
 * more than populating that map before dispatch: a `request_attack` carrying
 * `choices["walking_armory:ammo"] = "shock"` up front
 *   - suppresses the mid-resolution prompt entirely (no `encounter_prompt`, no
 *     `NeedsDecisionSignal` — `interpretChoose` finds the recorded answer and never halts), and
 *   - actually drives the chosen ammo's effect through resolution: the primary hit's damage
 *     TYPE is recolored to "energy" (Shock's `override_attack_damage_type`), not the weapon's
 *     native "kinetic" — proving the preselected choice reaches the SAME interpreter branch
 *     the live prompt's answer would have.
 *
 * **The ammo pick sits BEHIND an opt-in gate.** `t_walking_armory:1`'s `effects[0]` (the
 * `on_attack_declared` clause carrying the
 * `choose`) is `requiresOptIn: true` / `name: "walking_armory_expend"` / `optInDefault: false`:
 * RAW is "you MAY expend one charge to apply one of the following", so the
 * ammo pick is conditioned on a SEPARATE recorded answer,
 * `choices["optIn:walking_armory_expend"] = "true"`, checked in `triggerBus.ts`'s `fireTrigger`
 * BEFORE the `consumeResourceOnApply` cap check. The accepted-path test below records that key
 * alongside the ammo pick — the ammo pick alone is not enough to drive resolution. The
 * declined-path test after it fires the SAME ammo answer with the opt-in key OMITTED and proves
 * the whole clause is inert: damage type stays the weapon's native "kinetic" AND the 1/turn
 * charge (`resourceCapKey(resourceCapRawKey({ key: "t_walking_armory:1", per: "turn" }))`) is never spent — declining costs nothing, per
 * RAW's "you MAY expend."
 *
 * Modeled directly on `walkingArmoryPrompt.integration.test.ts`'s room construction (a bare
 * `EncounterRoom`, no `roleOf` wired — ownership-gate-free, single actor drives everything,
 * exactly like that file) so the only variable between the two tests is the recorded choice.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { emptyEncounter, resourceCapKey, resourceCapRawKey, type Combatant } from "@lancer-vtt/domain";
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

/** A mech carrying Walking Armory (pilotEffectIds) + a MAIN ranged weapon (the RAW gate) — byte-identical fixture to `walkingArmoryPrompt.integration.test.ts`'s `armed`. */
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

describe("walking_armory ammo choice suppression + damage-type drive (ammo-preselect-inspector Phase 1(ii))", () => {
  test("firing with a PRE-RECORDED ammo choice AND the opt-in accepted suppresses the prompt and drives the chosen ammo's damage type through resolution", () => {
    const room = new EncounterRoom({ encounterId: "wa-suppressed", initial: emptyEncounter("wa-suppressed", "wa-suppressed"), dice: scriptedDiceSource([15, 3]), overlay: OVERLAY });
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
        choices: {
          // The ammo pick is inert unless the opt-in itself is also accepted.
          "optIn:walking_armory_expend": "true",
          "walking_armory:ammo": "shock",
          // B's own separate Brace reaction offer (an unrelated defender-side decision this
          // same hit raises once damage is rolled) — pre-declined so the whole resolution
          // completes in one round-trip; not itself part of what this test proves.
          "brace:B": "decline",
        },
      },
    });

    // No prompt at all — the negative-space twin's `encounter_prompt` never fires here.
    expect(a.last("encounter_prompt")).toBeUndefined();

    // The resolution actually completed: damage landed.
    expect(room.state.combatants["B"]!.current.hp).toBeLessThan(hpBefore);

    // The chosen ammo's effect really drove resolution: the primary hit's damage type was
    // recolored from the weapon's native "kinetic" to Shock's "energy" — proving the
    // preselected choice reached the SAME `override_attack_damage_type` modifier the live
    // prompt's answer would have.
    const change = a.last("encounter_change")!;
    const damageStep = (change.resolution!.steps as { op: string; dtype?: string }[]).find((s) => s.op === "damage")!;
    expect(damageStep.dtype).toBe("energy");

    // And the 1/turn charge was actually spent — the accepted path pays RAW's printed cost.
    expect(room.state.combatants["A"]!.current.resources?.[resourceCapKey(resourceCapRawKey({ key: "t_walking_armory:1", per: "turn" }))]).toBe(1);
  });

  test("firing with the SAME pre-recorded ammo choice but NO opt-in acceptance: the ammo answer is inert — damage stays the weapon's native type and the charge is NOT spent", () => {
    const room = new EncounterRoom({ encounterId: "wa-declined", initial: emptyEncounter("wa-declined", "wa-declined"), dice: scriptedDiceSource([15, 3]), overlay: OVERLAY });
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
        choices: {
          // Deliberately NO "optIn:walking_armory_expend" key — RAW's default is declining ("you
          // MAY expend"), and `optInDefault: false` means an absent answer must decline, not
          // assume acceptance. This ammo answer is recorded exactly as the accepted-path test
          // above records it — the ONLY variable across the two tests is the opt-in key.
          "walking_armory:ammo": "shock",
          "brace:B": "decline",
        },
      },
    });

    // Resolution still completes in one round-trip (Brace was pre-declined) — damage lands.
    expect(a.last("encounter_prompt")).toBeUndefined();
    expect(room.state.combatants["B"]!.current.hp).toBeLessThan(hpBefore);

    // The ammo answer is inert: the recorded "walking_armory:ammo" = "shock" never reaches the
    // ledger (the `choose` that would write it never ran), so the modifier clauses reading
    // `chose("walking_armory:ammo", ...)` all read false — damage stays the weapon's native
    // "kinetic", not Shock's "energy".
    const change = a.last("encounter_change")!;
    const damageStep = (change.resolution!.steps as { op: string; dtype?: string }[]).find((s) => s.op === "damage")!;
    expect(damageStep.dtype).toBe("kinetic");

    // Declining costs nothing — the opt-in gate sits above `consumeResourceOnApply` in
    // `fireTrigger`, so the 1/turn charge was never spent. Read the cap through `resourceCapKey`,
    // never `current.resources[id]` directly: the raw (un-prefixed) key silently reads
    // `undefined` off a resources map that stores the PREFIXED key, which would make this
    // assertion pass whether or not the charge was actually spent.
    expect(room.state.combatants["A"]!.current.resources?.[resourceCapKey(resourceCapRawKey({ key: "t_walking_armory:1", per: "turn" }))]).toBeUndefined();
  });
});
