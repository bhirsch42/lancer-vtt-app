/**
 * Tests for **`modifier_consume_resource_on_apply`**'s per-cadence usage cap — the shared
 * "1/round" frequency-cap primitive the vanguard/centimane/tactician/hunter demand cluster
 * needs. Built ON the fired lifecycle trigger points, not a bespoke cadence state machine:
 * the cap RESETS at the fired `round_start` (`EncounterRoom.resetResourceCaps`, called
 * beside `fireLifecycleTrigger` in `applyEndRound`) and is CONSUMED when a capped modifier
 * actually folds into a resolution (`resolve/attack.ts`'s `resolveSingleTarget`, unconditional on
 * the facet's mere presence — see `foldModifiers`).
 *
 * This file proves, end to end through a real `EncounterRoom`:
 *   (a) the first capped application in a round succeeds (the modifier's bonus folds);
 *   (b) the second application in the SAME round is REFUSED (no bonus — the (max+1)th
 *       application, not a partial fold);
 *   (c) after a fresh `round_start` fire (via `end_round`), the cap resets and the gate is
 *       satisfied again;
 *   (d) the reset+consume sequence is REPLAY-SAFE by construction — because both ride the
 *       fired points (real, ordered `apply_resolved` log entries), `room.replay()`
 *       reproduces the SAME final cap state, mirroring `attackOrdinal.test.ts`'s own rider.
 *
 * The pure unit-test floor for the gate/consume logic in isolation (`foldModifiers`/
 * `fireTrigger`, no room) lives in `packages/rules/src/encounter/effects/resourceCap.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, grantedActionAllowanceKey, resourceCapKey, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry, type LoadedOverlay } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  send(_data: string): void {}
}

/** Mirrors `attackOrdinal.test.ts`'s own `mech()` fixture — `actionAllowances: { skirmish: 2 }`
 * opens TWO plain `request_attack`s in the same turn, so this file can prove refusal within one
 * round without a second unrelated attack-economy gate getting in the way. */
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

/** A `modifier_consume_resource_on_apply`-capped MODIFIER — a `+1 attackerAccuracy` bonus that
 * folds into the `to_hit` step's `accuracy` field, capped to ONE application per round. This is
 * the shape vanguard's real "+1 Accuracy … Frequency: 1/round" clause will actually take (a
 * `kind: "modifier"` pilot effect carrying `mod.consumeResourceOnApply` — `foldModifiers`,
 * `modifiers.ts`) — no `condition` here (the CQB/Range-3 gate is the `weapon_type` predicate,
 * orthogonal to what THIS file is testing: the cap mechanism alone). */
const FX_CAPPED_ACCURACY: OverlayEntry = {
  id: "fx_test_capped_accuracy",
  effects: [{ kind: "modifier", mod: { attackerAccuracy: 1, consumeResourceOnApply: { key: "fx_test_cap", max: 1 } } }],
};

function attackIntent(attacker: string, target: string) {
  return {
    type: "encounter_intent" as const,
    intent: { type: "request_attack" as const, attacker, target: { kind: "unit" as const, id: target }, accuracy: 0 },
  };
}

describe("modifier_consume_resource_on_apply — the 1/round cap gates correctly (ll0-dsl-primitives-2 Phase E, decisions/0085)", () => {
  test("the first application of the round succeeds; the second is REFUSED; a fresh round_start re-satisfies it", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_CAPPED_ACCURACY.id]: FX_CAPPED_ACCURACY };
    const atk = mech("atk", "Vanguard", [FX_CAPPED_ACCURACY.id]);
    const foe = npcMech("foe", "Hostile");
    // Same dice accounting as `attackOrdinal.test.ts`: a gate-holding attack draws 3 dice (d20,
    // accuracy-d6, damage-d6); a gate-refused attack draws 2 (d20, damage-d6). Three attacks:
    // cap available (holds), cap exhausted (refused), then holds again after the round resets.
    // d20=15 always hits (Evasion 8).
    const { room, aid } = newRoom({ encounterId: "enc-cap-gate", overlay, dice: [15, 3, 4, 15, 4, 15, 3, 4] });
    addAll(room, aid, [atk, foe]);

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    expect(room.state.combatants["atk"]!.current.resources?.["consume_cap:fx_test_cap"] ?? 0).toBe(0);

    // Application #1 of the round: cap reads 0/1 pre-attack -> available -> the modifier's +1
    // attackerAccuracy folds into the to_hit step, and the cap is spent (0 -> 1).
    room.handle(aid, attackIntent("atk", "foe"));
    expect(room.state.combatants["atk"]!.current.resources?.["consume_cap:fx_test_cap"]).toBe(1);
    let resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
    const toHit1 = resolutions[0]!.steps.find((s) => s.op === "to_hit") as { statusAccuracy?: { attacker: number } } | undefined;
    expect(toHit1?.statusAccuracy?.attacker).toBe(1); // cap available: +1 accuracy folded
    // The cap's own consume step landed (distinguished from the UNRELATED attack-ordinal
    // `resource_delta` — both share the `resource_delta` op, so key on the resource key).
    expect(resolutions[0]!.steps).toEqual(
      expect.arrayContaining([expect.objectContaining({ op: "resource_delta", key: "consume_cap:fx_test_cap", delta: 1 })]),
    );

    // Application #2 of the SAME round: cap reads 1/1 pre-attack -> EXHAUSTED -> refused
    // entirely (not a partial fold) -> no accuracy bonus, and NOTHING further is consumed
    // (the counter stays at 1, it does not overshoot to 2).
    room.handle(aid, attackIntent("atk", "foe"));
    expect(room.state.combatants["atk"]!.current.resources?.["consume_cap:fx_test_cap"]).toBe(1);
    resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(2); // one apply_resolved per declared attack
    const toHit2 = resolutions[1]!.steps.find((s) => s.op === "to_hit") as { statusAccuracy?: { attacker: number } } | undefined;
    expect(toHit2?.statusAccuracy?.attacker).toBe(0); // gate refused: no bonus
    // Nothing consumed on a refusal — no `consume_cap:fx_test_cap` resource_delta this time
    // (the UNRELATED attack-ordinal resource_delta still ticks regardless).
    expect(
      resolutions[1]!.steps.some((s) => s.op === "resource_delta" && "key" in s && s.key === "consume_cap:fx_test_cap"),
    ).toBe(false);

    // Close the round (end atk's turn, let foe act, end_round) — `end_round` fires round_end
    // THEN round_start for every combatant, and `resetResourceCaps` rides right beside it.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } });

    expect(room.state.combatants["atk"]!.current.resources?.["consume_cap:fx_test_cap"] ?? 0).toBe(0);
    expect(room.retainedLog().map((e) => e.kind)).toContain("resource_cap_reset");

    // Application #1 of the NEW round: cap is 0/1 again -> available -> the +1 accuracy bonus
    // applies again.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, attackIntent("atk", "foe"));
    const secondRoundResolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    const toHit3 = secondRoundResolutions.at(-1)!.steps.find((s) => s.op === "to_hit") as { statusAccuracy?: { attacker: number } } | undefined;
    expect(toHit3?.statusAccuracy?.attacker).toBe(1);
  });
});

describe("modifier_consume_resource_on_apply — replay determinism (rides the Phase-A fired points, decisions/0085)", () => {
  test("reset (round_start) + consume (on-fold) reproduce identically on room.replay()", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_CAPPED_ACCURACY.id]: FX_CAPPED_ACCURACY };
    const atk = mech("atk", "Vanguard", [FX_CAPPED_ACCURACY.id]);
    const foe = npcMech("foe", "Hostile");
    // Attack #1 (cap available, net accuracy != 0): d20, accuracy-d6, damage-d6. Attack #2 (cap
    // exhausted, net accuracy 0 — no accuracy die drawn): d20, damage-d6. See the sibling
    // describe block above for the full accounting.
    const { room, aid } = newRoom({ encounterId: "enc-cap-replay", overlay, dice: [15, 3, 4, 15, 4] });
    addAll(room, aid, [atk, foe]);
    const preSequence = room.state; // both full HP, before ANY hook fires

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, attackIntent("atk", "foe")); // consume #1 (0 -> 1)
    room.handle(aid, attackIntent("atk", "foe")); // refused — cap stays at 1
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } }); // round_start reset (1 -> 0)

    expect(room.state.combatants["atk"]!.current.resources?.["consume_cap:fx_test_cap"] ?? 0).toBe(0);

    // `room.replay(from)` is a rules-free fold of the retained log's `resolution`-tier steps
    // (`lifecycleTriggers.test.ts`'s own replay-determinism rider) — the consume and the reset
    // are each real `apply_resolved` resolutions in that log, so replay reproduces the cap's
    // final (absent/reset) state exactly.
    const replayed = room.replay(preSequence);
    expect(replayed.combatants["atk"]!.current.resources).toEqual(room.state.combatants["atk"]!.current.resources);
    expect(replayed.combatants).toEqual(room.state.combatants);
  });
});

/**
 * **The area fan-out spends the cap ONCE, and the spend actually persists** —
 * `area-attack-resource-cap-consume` Phase 1, `decisions/0173`.
 *
 * `resolveAreaAttack` calls `resolveSingleTarget` once per caught target and used to keep only
 * `command.steps`/`warnings`, dropping every sub-resolution's `resourceCapConsumeSteps`. The gate
 * was read and never written, so a printed 1/round rider re-fired at full budget on every Blast,
 * every round, forever.
 *
 * **A test that pre-seeds `consume_cap:` cannot see that defect** and never could: the gate half
 * was live the whole time, so a seeded counter refused the re-fire exactly as it does now (this
 * is why `ms_hunter_lock`'s entry test stayed green through the entire bug). The only witness is a
 * test that fires twice and expects the SECOND to be shut off by the FIRST shot's own committed
 * spend — so nothing below is seeded, and the counter's only source is the first Blast itself.
 *
 * Two shots in one turn use the established vehicle from `encounterRoom.test.ts`'s Lunge block:
 * a real mid-turn `grant_action_allowance{actionId:"skirmish"}` fired `on_hit` by the first shot
 * (Skirmish is once-per-turn by default; `actionAllowances` is the exception seam,
 * `decisions/0052`), NOT a pre-seeded allowance — `resolveGrantedActionAllowanceReset` zeroes
 * `granted_allowance:` resources at `activate_unit`, so a spawn-time bonus never survives.
 *
 * The counter is read through `resourceCapKey(...)`, never the bare id
 * (`docs/agents/memories/e2e-validation.md:92` — the naive read makes the decline half pass
 * forever for the wrong reason).
 */
describe("consumeResourceOnApply through an AREA attack — one spend per (carrier, key) per Blast (decisions/0173)", () => {
  const AREA_CAP = "test_area_room_cap";
  const AREA_CAP_KEY = resourceCapKey(AREA_CAP);
  const GRANT_ID = "fx_test_area_bonus_skirmish";

  /** The capped rider: on ANY hit, Bolster the target. Landing it on the TARGET (not `self`)
   *  is what makes "it fired on BOTH caught targets" directly observable per combatant. */
  const FX_CAPPED_AREA_RIDER: OverlayEntry = {
    id: "fx_test_area_rider",
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, consumeResourceOnApply: { key: AREA_CAP, max: 1 }, effect: [{ op: "add_status", status: "Bolster", target: "target" }] }],
  };
  /** UNCAPPED, and deliberately so — it is the vehicle that makes a second Skirmish legal in the
   *  same turn, not part of what is under test. */
  const FX_GRANT_SKIRMISH: OverlayEntry = {
    id: GRANT_ID,
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "grant_action_allowance", actionId: "skirmish" }] }],
  };
  const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_CAPPED_AREA_RIDER.id]: FX_CAPPED_AREA_RIDER, [FX_GRANT_SKIRMISH.id]: FX_GRANT_SKIRMISH };

  /** A Main-mount Blast 2 launcher — the template catches BOTH defenders below. */
  const BLAST_WEAPON: WeaponProfile = { id: "w_area_cap_blast", name: "Test Cap Mortar", type: "Launcher", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }] };

  const blastAttacker = (id: string): Combatant =>
    ({
      id, kind: "mech", name: id, pos: { grid: "square", x: 0, y: 0 },
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        pilotEffectIds: [FX_CAPPED_AREA_RIDER.id, GRANT_ID],
        weapons: [BLAST_WEAPON],
      },
      current: { hp: 20, heat: 0 }, statuses: [],
    });

  const defender = (id: string, x: number): Combatant =>
    ({
      id, kind: "npc", name: id, pos: { grid: "square", x, y: 0 },
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
      current: { hp: 20, heat: 0 }, statuses: [],
    });

  // Per Blast: the shared pool is rolled ONCE upfront (1d6 base + its crit extension = 2 draws),
  // then ONE d20 to-hit per caught target. d20=15 + attackBonus 0 >= evasion 8 -> both hit, and
  // 15 < 20 -> neither crits. Three Blasts' worth, plus slack.
  const BLAST_DICE = [3, 3, 15, 15, 3, 3, 15, 15, 3, 3, 15, 15, 3, 3, 15, 15];

  function blastRoom() {
    const room = new EncounterRoom({
      encounterId: `enc-area-cap-${Math.random().toString(36).slice(2)}`,
      initial: emptyEncounter("enc-area-cap", "enc-area-cap", "2d-square"),
      dice: scriptedDiceSource(BLAST_DICE),
      overlay,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [blastAttacker("atk"), defender("d1", 4), defender("d2", 5)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    return { room, aid };
  }
  /** Aimed at d1; a Blast weapon fans out from the target's own cell, catching d2 as well. */
  const blast = () => ({ type: "encounter_intent" as const, intent: { type: "request_attack" as const, attacker: "atk", weapon: BLAST_WEAPON.id, target: { kind: "unit" as const, id: "d1" }, accuracy: 0 } });
  const capOf = (room: EncounterRoom): number => room.state.combatants["atk"]!.current.resources?.[AREA_CAP_KEY] ?? 0;
  const bolstered = (room: EncounterRoom, id: string): boolean => room.state.combatants[id]!.statuses.some((s) => s.name === "Bolster");
  const resolutions = (room: EncounterRoom) => room.retainedLog().filter((e) => e.tier === "resolution");
  const capDeltas = (steps: readonly { op: string }[]) => steps.filter((s) => s.op === "resource_delta" && "key" in s && (s as { key: string }).key === AREA_CAP_KEY);

  test("the first Blast fires the rider on BOTH caught targets but drives the persisted counter 0 -> 1, not 0 -> 2", () => {
    const { room, aid } = blastRoom();
    expect(capOf(room)).toBe(0); // nothing seeded — the counter's only source is the shot below
    room.handle(aid, blast());
    // Both caught targets really did fire the clause — without this the counter assertion would
    // be satisfied by a fan-out that quietly caught only one character.
    expect(bolstered(room, "d1")).toBe(true);
    expect(bolstered(room, "d2")).toBe(true);
    expect(capOf(room)).toBe(1); // decisions/0173 D1: one use of the ability, one spend
    expect(capDeltas(resolutions(room)[0]!.steps)).toHaveLength(1); // ...and one committed step, not two
  });

  test("a SECOND Blast the SAME round finds the cap spent and fires on NEITHER target", () => {
    const { room, aid } = blastRoom();
    room.handle(aid, blast());
    expect(capOf(room)).toBe(1);
    // The first shot's hits granted the bonus Skirmish that makes this second shot legal.
    expect(room.state.combatants["atk"]!.current.resources?.[grantedActionAllowanceKey("skirmish")]).toBeGreaterThan(0);
    room.handle(aid, blast());
    const second = resolutions(room)[1]!;
    // The attack itself happened (both targets took a to_hit) — the rider is what was refused.
    expect(second.steps.filter((s) => s.op === "to_hit")).toHaveLength(2);
    expect(second.steps.some((s) => s.op === "status_add" && (s as { status?: string }).status === "Bolster")).toBe(false);
    expect(capDeltas(second.steps)).toHaveLength(0);
    expect(capOf(room)).toBe(1); // unchanged — no overshoot
  });

  test("end_round resets the cap and a third Blast fires the rider again", () => {
    const { room, aid } = blastRoom();
    room.handle(aid, blast());
    room.handle(aid, blast());
    expect(capOf(room)).toBe(1);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "d1" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "d1" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "d2" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "d2" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    expect(capOf(room)).toBe(0); // `resetResourceCaps` swept it at the round edge
    room.handle(aid, blast());
    expect(capDeltas(resolutions(room).at(-1)!.steps)).toHaveLength(1);
    expect(capOf(room)).toBe(1);
  });

  test("undo REFUNDS the fan-out's single spend, and redo re-spends it exactly once", () => {
    // The cap step rides inside the same `apply_resolved` batch as the damage, so its inverse
    // rides the batch's inverse — asserted here rather than assumed (the tracker's risk list).
    const { room, aid } = blastRoom();
    room.handle(aid, blast());
    expect(capOf(room)).toBe(1);
    room.handle(aid, { type: "encounter_undo" });
    expect(capOf(room)).toBe(0);
    expect(bolstered(room, "d1")).toBe(false); // the whole batch came back out, not just the counter
    room.handle(aid, { type: "encounter_redo" });
    expect(capOf(room)).toBe(1); // exactly one, not two
    expect(bolstered(room, "d1")).toBe(true);
  });
});
