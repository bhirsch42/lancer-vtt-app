/**
 * Tests for the per-turn **attack-ordinal** counter — the `first_attack_this_turn` predicate's
 * state cell. Built ON the fired lifecycle trigger points, not a bespoke turn state machine: the
 * ordinal RESETS at the fired `turn_start` (`EncounterRoom.resetAttackOrdinal`, called beside
 * `fireLifecycleTrigger` in `applyActivation`) and INCREMENTS at the fired `on_attack_declared`
 * (`resolve/attack.ts`'s `fireAttackDeclared`, unconditional on any authored content existing — this is
 * engine bookkeeping, not a gathered handler's consequence).
 *
 * This file proves, end to end through a real `EncounterRoom`:
 *   (a) the first attack of a turn satisfies `first_attack_this_turn`, the second does not;
 *   (b) after a fresh `turn_start` fire, the ordinal resets and the gate is satisfied again;
 *   (c) the reset+increment sequence is REPLAY-SAFE by construction — because both ride the
 *       fired points (real, ordered `apply_resolved` log entries), `room.replay()` reproduces
 *       the SAME final ordinal state, mirroring `lifecycleTriggers.test.ts`'s own
 *       replay-determinism rider.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry, type LoadedOverlay } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  send(_data: string): void {}
}

/** A minimal placed-nowhere mech fixture, mirroring `lifecycleTriggers.test.ts`'s own `mech()`.
 * Carries `actionAllowances: { skirmish: 2 }` so this file can issue TWO plain `request_attack`s
 * in the same turn (the once-per-turn "skirmish" ledger id — `economy.ts`'s `actionIdForIntent`
 * — otherwise caps a bare attack to one use/turn; that action-economy gate is orthogonal to what
 * this file is testing, so the fixture opens it rather than reaching for a different synthetic
 * weapon id per attack). */
function mech(id: string, name: string, pilotEffectIds?: string[]): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      allegiance: "pc",
      actionAllowances: { skirmish: 2 },
      ...(pilotEffectIds ? { pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** `mech()`, restamped NPC-side (`allegiance: "npc"`) — needed for a legal round/turn structure. */
function npcMech(id: string, name: string): Combatant {
  const m = mech(id, name);
  return { ...m, kind: "npc", base: { ...m.base, allegiance: "npc" } };
}

type NewRoomArgs = {
  encounterId: string;
  overlay: LoadedOverlay;
  dice?: number[];
};
function newRoom(args: NewRoomArgs): { room: EncounterRoom; aid: string } {
  const { encounterId, overlay, dice = [] } = args;
  const room = new EncounterRoom({
    encounterId,
    initial: emptyEncounter(encounterId, encounterId),
    dice: scriptedDiceSource(dice),
    overlay,
  });
  const a = new FakeSocket();
  const aid = room.join(a, "a");
  return { room, aid };
}

function addAll(room: EncounterRoom, aid: string, combatants: Combatant[]): void {
  for (const c of combatants) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
}

/** A native attack-family `match.firstAttackThisTurn`-gated MODIFIER — a `+1 attackerAccuracy`
 * bonus that folds into the `to_hit` step's `accuracy` field ONLY when the fact holds (a
 * `kind: "modifier"` pilot effect, `match`-gated, folded via `foldModifiers`/
 * `attackPredicateContext` — the S3 fold in `resolve/attackModifiers.ts`). The shipped "first …
 * on your turn" talents use `on_turn` + a `per: "own_turn"` cap instead (`firstAttackOnYourTurn.test.ts`). */
const FX_FIRST_ATTACK: OverlayEntry = {
  id: "fx_test_first_attack_this_turn",
  effects: [{ kind: "modifier", match: { family: "attack", firstAttackThisTurn: true }, mod: { attackerAccuracy: 1 } }],
};

function attackIntent(attacker: string, target: string) {
  return {
    type: "encounter_intent" as const,
    intent: { type: "request_attack" as const, attacker, target: { kind: "unit" as const, id: target }, accuracy: 0 },
  };
}

describe("attack-ordinal counter — first_attack_this_turn gates correctly (ll0-dsl-primitives-2 Phase D, decisions/0085)", () => {
  test("first declared attack of the turn satisfies the gate; the second does not; a fresh turn_start re-satisfies it", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_FIRST_ATTACK.id]: FX_FIRST_ATTACK };
    const atk = mech("atk", "Duelist", [FX_FIRST_ATTACK.id]);
    const foe = npcMech("foe", "Hostile");
    // Lancer's accuracy mechanic draws an EXTRA d6 (magnitude) whenever net accuracy != 0
    // (`dice.ts`'s `roll` — `accuracy` folds a same-source d6 draw into the d20 result), so a
    // gate-holding attack consumes 3 dice (d20, accuracy-d6, damage-d6) and a gate-failing one
    // consumes 2 (d20, damage-d6). Three attacks total: gate holds, fails, then holds again
    // (after the turn_start reset) -> [15,3,4 | 15,4 | 15,3,4]. d20=15 always hits (Evasion 8).
    const { room, aid } = newRoom({ encounterId: "enc-ordinal-gate", overlay, dice: [15, 3, 4, 15, 4, 15, 3, 4] });
    addAll(room, aid, [atk, foe]);

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } }); // turn_start (reset — already 0, no-op)
    expect(room.state.combatants["atk"]!.current.resources?.["attack_ordinal_this_turn"] ?? 0).toBe(0);

    // Attack #1 of the turn: ordinal reads 0 pre-attack -> first_attack_this_turn TRUE -> the
    // modifier's +1 attackerAccuracy folds into the to_hit step. Read `statusAccuracy.attacker`
    // (the RECORDED modifier contribution) rather than the net `accuracy` field — the latter is
    // an accuracy-DIE draw magnitude (1-6, RNG), not a flat delta.
    room.handle(aid, attackIntent("atk", "foe"));
    expect(room.state.combatants["atk"]!.current.resources?.["attack_ordinal_this_turn"]).toBe(1);
    let resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
    const toHit1 = resolutions[0]!.steps.find((s) => s.op === "to_hit") as { statusAccuracy?: { attacker: number } } | undefined;
    expect(toHit1?.statusAccuracy?.attacker).toBe(1); // gate held: +1 accuracy folded
    expect(resolutions[0]!.steps.map((s) => s.op)).toContain("resource_delta"); // the ordinal's own increment step

    // Attack #2 of the SAME turn: ordinal reads 1 pre-attack -> first_attack_this_turn FALSE ->
    // no accuracy bonus.
    room.handle(aid, attackIntent("atk", "foe"));
    expect(room.state.combatants["atk"]!.current.resources?.["attack_ordinal_this_turn"]).toBe(2);
    resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(2); // one apply_resolved per declared attack
    const toHit2 = resolutions[1]!.steps.find((s) => s.op === "to_hit") as { statusAccuracy?: { attacker: number } } | undefined;
    expect(toHit2?.statusAccuracy?.attacker).toBe(0); // gate failed: no bonus
    expect(resolutions[1]!.steps.map((s) => s.op)).toContain("resource_delta"); // ordinal still ticks regardless

    // End atk's turn, let foe act, close the round, and start atk's NEXT turn — the fired
    // `turn_start` resets the ordinal back to 0.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } }); // turn_start — RESET fires

    expect(room.state.combatants["atk"]!.current.resources?.["attack_ordinal_this_turn"] ?? 0).toBe(0);
    expect(room.retainedLog().map((e) => e.kind)).toContain("attack_ordinal_reset");

    // Attack #1 of the NEW turn: ordinal is 0 again -> first_attack_this_turn TRUE -> the +1
    // accuracy bonus applies again.
    room.handle(aid, attackIntent("atk", "foe"));
    const secondTurnResolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    const toHit3 = secondTurnResolutions.at(-1)!.steps.find((s) => s.op === "to_hit") as { statusAccuracy?: { attacker: number } } | undefined;
    expect(toHit3?.statusAccuracy?.attacker).toBe(1);
  });
});

describe("attack-ordinal counter — replay determinism (rides the Phase-A fired points, decisions/0085)", () => {
  test("reset (turn_start) + increment (on_attack_declared) reproduce identically on room.replay()", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_FIRST_ATTACK.id]: FX_FIRST_ATTACK };
    const atk = mech("atk", "Duelist", [FX_FIRST_ATTACK.id]);
    const foe = npcMech("foe", "Hostile");
    // Attack #1 (gate holds, net accuracy != 0): d20, accuracy-d6, damage-d6. Attack #2 (gate
    // fails, net accuracy 0 — no accuracy die drawn): d20, damage-d6. See the sibling describe
    // block above for the full accounting.
    const { room, aid } = newRoom({ encounterId: "enc-ordinal-replay", overlay, dice: [15, 3, 4, 15, 4] });
    addAll(room, aid, [atk, foe]);
    const preSequence = room.state; // both full HP, before ANY hook fires

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } }); // turn_start
    room.handle(aid, attackIntent("atk", "foe")); // on_attack_declared #1 (ordinal 0 -> 1)
    room.handle(aid, attackIntent("atk", "foe")); // on_attack_declared #2 (ordinal 1 -> 2)

    expect(room.state.combatants["atk"]!.current.resources?.["attack_ordinal_this_turn"]).toBe(2);

    // `room.replay(from)` is a rules-free fold of the retained log's `resolution`-tier steps
    // (`lifecycleTriggers.test.ts`'s own replay-determinism rider) — the reset and both
    // increments are each real `apply_resolved` resolutions in that log, so replay reproduces
    // the ordinal's final value exactly.
    const replayed = room.replay(preSequence);
    expect(replayed.combatants["atk"]!.current.resources).toEqual(room.state.combatants["atk"]!.current.resources);
    expect(replayed.combatants).toEqual(room.state.combatants);
  });
});
