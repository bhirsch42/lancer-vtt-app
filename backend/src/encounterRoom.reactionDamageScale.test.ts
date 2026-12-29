/**
 * The room-level proof for the shared ×0.5 damage-scaling op: `RequestAttack.damageScale` is
 * **server-stamped, never client-trusted** (`EncounterRoom.stampReactionDamageScale`). A
 * `request_attack{reaction:true}` whose target carries a "Covering Fire Mark" status SOURCED
 * FROM the attacker is exactly the granted Covering Fire shot — the server derives the stamp
 * from live state and unconditionally overwrites whatever `damageScale` the client sent (or
 * omitted).
 *
 * Two cases, isolating the gate from the rest of the reaction-offer machinery
 * (`checkpointRegistry.ts`'s move-checkpoint offer/take round-trip is a separate,
 * already-covered seam — `moveReactionCheckpoint.test.ts`; this file proves only the
 * stamp/drop the subsequent `request_attack` gets):
 *
 *  - A **plain** reaction attack (no Mark on the target from this attacker) — a
 *    client-forged `damageScale: "half"` is DROPPED; full damage lands, exactly like an
 *    ordinary manual/built-in Overwatch shot always has.
 *  - A **genuinely marked** reaction attack (the target carries the Mark, sourced from
 *    this attacker) — the server stamps `damageScale: "half"` itself, regardless of what
 *    (if anything) the client sent, and the resolved damage is halved (rounded up).
 *
 * Reuses `encounterRoom.test.ts`'s own `positionedArena`/Overwatch-reaction shape (a
 * fallback-strike mech, no frozen weapons — the resolver's 1d6 kinetic default) so the
 * dice script and distance/threat-range setup mirror the existing, already-proven
 * Overwatch integration tests exactly. The Covering Fire shot needs a Heavy ranged weapon
 * (`reactionShotGrant`), so the marked cases arm `def` with one (also 1d6 kinetic); the
 * real-Beakman proof is `coveringFireReaction.integration.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A no-op socket — these tests read `room.state` directly, never a broadcast payload. */
class FakeSocket implements RoomSocket {
  send(_data: string): void {
    // intentionally inert
  }
}

/** A minimal valid mech fixture — no frozen weapons, so the resolver falls back to its 1d6 kinetic strike. */
function mech(id: string, name: string): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 15, heat: 0 },
    statuses: [],
  };
}

const COVERING_FIRE_MARK = "Covering Fire Mark";

/** `def` armed with a Heavy ranged weapon, the only kind Covering Fire's reaction may fire. */
function heavyGunner(id: string, name: string): Combatant {
  const m = mech(id, name);
  return {
    ...m,
    base: {
      ...m.base,
      weapons: [{ id: "hv", name: "Heavy Rifle", mount: "Heavy", type: "Rifle", range: [{ kind: "range", val: 10 }], damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
    },
  };
}

/**
 * `atk` at origin, `def` at footprint distance 1 (in melee threat, mirrors
 * `encounterRoom.test.ts`'s `positionedArena`). `markedFromDef` optionally plants the
 * Covering Fire Mark on `atk`, sourced from `def` — the live-state fact
 * `stampReactionDamageScale` reads. `atk`'s turn is started so `def`'s subsequent
 * `request_attack{reaction:true}` is a genuine OUT-OF-TURN reaction, exactly like the
 * existing Overwatch proofs.
 */
function markedArena(dice: number[], markedFromDef: boolean, heavy = markedFromDef): { room: EncounterRoom; aid: string } {
  const room = new EncounterRoom({ encounterId: "enc-cf-scale", initial: emptyEncounter("enc-cf-scale", "enc-cf-scale", "2d-hex"), dice: scriptedDiceSource(dice) });
  const a = new FakeSocket();
  const aid = room.join(a, "a");
  const atk: Combatant = markedFromDef
    ? { ...mech("atk", "Attacker"), statuses: [{ name: COVERING_FIRE_MARK, source: "def", expiry: { kind: "until_removed" } }] }
    : mech("atk", "Attacker");
  for (const c of [atk, heavy ? heavyGunner("def", "Defender") : mech("def", "Defender")]) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { q: 1, r: 0, s: -1 } } });
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
  return { room, aid };
}

describe("EncounterRoom — the shared ×0.5 op's room gate (RequestAttack.damageScale, decisions/0108 §1)", () => {
  test("a client-forged damageScale on a PLAIN reaction (no Mark) is DROPPED — full damage lands", () => {
    const { room, aid } = markedArena([15, 4], /* markedFromDef */ false);
    const atkHp = room.state.combatants["atk"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "def",
        target: { kind: "unit", id: "atk" },
        accuracy: 0,
        reaction: true,
        damageScale: "half", // forged by the client — this attack was never granted a scale.
        choices: { "brace:atk": "decline" },
      },
    });
    // d20=15 hits (evasion 8), 1d6=4 — UNHALVED (the forged flag never reaches resolve()).
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp - 4);
  });

  test("a client OMITTING damageScale on a genuinely marked reaction still gets it halved — the SERVER stamps it, not the client", () => {
    const { room, aid } = markedArena([15, 4], /* markedFromDef */ true);
    const atkHp = room.state.combatants["atk"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "def",
        target: { kind: "unit", id: "atk" },
        accuracy: 0,
        reaction: true,
        // No damageScale on the wire at all — a client that OMITS the field would
        // un-halve its own damage if the server didn't derive + stamp it independently.
        choices: { "brace:atk": "decline" },
      },
    });
    // d20=15 hits, 1d6=4 → halved rounded up = ceil(4/2) = 2.
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp - 2);
  });

  test("a client-forged damageScale on a genuinely marked reaction is harmless — the server's own derivation wins either way", () => {
    const { room, aid } = markedArena([15, 4], /* markedFromDef */ true);
    const atkHp = room.state.combatants["atk"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "def",
        target: { kind: "unit", id: "atk" },
        accuracy: 0,
        reaction: true,
        damageScale: "half", // matches what the server would derive anyway — not a meaningful forge.
        choices: { "brace:atk": "decline" },
      },
    });
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp - 2);
  });

  test("a marked reaction with a NON-Heavy weapon is an ordinary Overwatch — full damage, even with a forged damageScale", () => {
    const { room, aid } = markedArena([15, 4], /* markedFromDef */ true, /* heavy */ false);
    const atkHp = room.state.combatants["atk"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, accuracy: 0, reaction: true, damageScale: "half", choices: { "brace:atk": "decline" } },
    });
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp - 4);
  });

  test("a Mark sourced from a DIFFERENT combatant than the attacker does NOT grant the halve", () => {
    // The Mark exists but is sourced from someone other than `def` — `def`'s own reaction
    // shot is an ordinary (unrelated) Overwatch-shaped attack, not Covering Fire's.
    const room = new EncounterRoom({ encounterId: "enc-cf-scale-2", initial: emptyEncounter("enc-cf-scale-2", "enc-cf-scale-2", "2d-hex"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk: Combatant = { ...mech("atk", "Attacker"), statuses: [{ name: COVERING_FIRE_MARK, source: "someone-else", expiry: { kind: "until_removed" } }] };
    for (const c of [atk, mech("def", "Defender")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { q: 1, r: 0, s: -1 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    const atkHp = room.state.combatants["atk"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "def",
        target: { kind: "unit", id: "atk" },
        accuracy: 0,
        reaction: true,
        damageScale: "half", // forged — the Mark on the target isn't sourced from THIS attacker.
        choices: { "brace:atk": "decline" },
      },
    });
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp - 4); // unhalved
  });
});
