/**
 * Lifecycle/declaration trigger firing: the room's `turn_start`/`turn_end`/`round_start`/
 * `round_end` hook chain (`EncounterRoom.applyActivation`/`applyEndTurn`/`applyEndRound`, wired
 * beside the `expireAtLifecycle` calls) plus `resolve`'s `on_attack_declared` fire
 * (`fireAttackDeclared`, called once at the top of `resolve`, before dispatching to the
 * single-target/area spine).
 *
 * This file is:
 *   (a) the POSITIVE-path counterpart to `inertTriggers.test.ts` — an authored clause a real
 *       combatant carries actually running, not just the trigger point dropping off the INERT
 *       list;
 *   (b) the FireContext-binding proof: lifecycle points center on the carrier,
 *       `on_attack_declared` centers on attacker+target, and swapping the two silently mis-binds
 *       authored effects — so several tests assert WHICH combatant an effect landed on, not just
 *       THAT something landed;
 *   (c) the once-per-declaration proof for `on_attack_declared` — an AoE fans out to N to-hit
 *       sub-resolutions, but the attack itself is declared once; and
 *   (d) the replay-determinism rider — `room.replay(from)` is a rules-free fold of the retained
 *       log's recorded steps, so a fire only reproduces if it's recorded as its own
 *       `apply_resolved` resolution, which `fireLifecycleTrigger`/`fireAttackDeclared` both do.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry, type LoadedOverlay } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  send(_data: string): void {}
}

/** A minimal placed-nowhere mech fixture. */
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
      ...(pilotEffectIds ? { pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** `mech()`, restamped NPC-side (`allegiance: "npc"`) — R5 cross-round alternation needs a hostile to alternate with. */
function npcMech(id: string, name: string, pilotEffectIds?: string[]): Combatant {
  const m = mech(id, name, pilotEffectIds);
  return { ...m, kind: "npc", base: { ...m.base, allegiance: "npc" } };
}

type NewRoomArgs = {
  encounterId: string;
  overlay: LoadedOverlay;
  dice?: number[];
  gridMode?: Parameters<typeof emptyEncounter>[2];
};
function newRoom(args: NewRoomArgs): { room: EncounterRoom; aid: string } {
  const { encounterId, overlay, dice = [], gridMode } = args;
  const room = new EncounterRoom({
    encounterId,
    initial: emptyEncounter(encounterId, encounterId, gridMode),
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

describe("lifecycle trigger firing — turn_start (ll0-dsl-primitives-2 Phase A, decisions/0085)", () => {
  test("an authored turn_start clause a real combatant's pilot effects carry actually fires — fx_turn_start_demo, the INERT-bucket fixture's positive-path proof (`inertTriggers.test.ts` cross-reference)", () => {
    // `fx_turn_start_demo` (seedEntries.ts) is SEED_OVERLAY's own deliberate turn_start
    // fixture — never gathered by any real combatant in production (nothing carries its id),
    // so this test is the one place it's deliberately attached to a real combatant's
    // pilotEffectIds to PROVE the point actually reaches an authored clause, not just that
    // the point dropped off the INERT report.
    const atk = mech("atk", "Activator", ["fx_turn_start_demo"]);
    const foe = npcMech("foe", "Hostile");
    const { room, aid } = newRoom({ encounterId: "enc-lifecycle-turn-start", overlay: SEED_OVERLAY });
    addAll(room, aid, [atk, foe]);

    expect(room.state.combatants["atk"]!.statuses).toEqual([]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });

    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Impaired"]);
    expect(room.retainedLog().map((e) => e.kind)).toContain("lifecycle_trigger");
  });
});

describe("lifecycle trigger firing — turn_end", () => {
  const FX_TURN_END: OverlayEntry = {
    id: "fx_test_turn_end",
    effects: [{ kind: "triggered", on: "end_turn", effect: [{ op: "add_status", status: "Shredded", target: "self" }] }],
  };

  test("an authored turn_end clause fires when the carrier's OWN turn ends — not before", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_TURN_END.id]: FX_TURN_END };
    const atk = mech("atk", "Ender", [FX_TURN_END.id]);
    const foe = npcMech("foe", "Hostile");
    const { room, aid } = newRoom({ encounterId: "enc-lifecycle-turn-end", overlay });
    addAll(room, aid, [atk, foe]);

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    expect(room.state.combatants["atk"]!.statuses).toEqual([]); // turn_start fired, not turn_end — no Shredded yet

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Shredded"]);
  });
});

describe("lifecycle trigger firing — round_start / round_end", () => {
  const FX_ROUND_END: OverlayEntry = {
    id: "fx_test_round_end",
    effects: [{ kind: "triggered", on: "end_round", effect: [{ op: "add_status", status: "Exposed", target: "self" }] }],
  };
  const FX_ROUND_START: OverlayEntry = {
    id: "fx_test_round_start",
    effects: [{ kind: "triggered", on: "start_round", effect: [{ op: "add_status", status: "Jammed", target: "self" }] }],
  };

  test("both fire for EVERY combatant in the encounter (a round boundary isn't carrier-specific), round_end before round_start (`end_round` closes-then-opens in one transition)", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_ROUND_END.id]: FX_ROUND_END, [FX_ROUND_START.id]: FX_ROUND_START };
    const atk = mech("atk", "PC", [FX_ROUND_END.id, FX_ROUND_START.id]);
    const foe = npcMech("foe", "NPC", [FX_ROUND_END.id, FX_ROUND_START.id]);
    const { room, aid } = newRoom({ encounterId: "enc-lifecycle-round", overlay });
    addAll(room, aid, [atk, foe]);

    // Both sides act (R5 requires every able unit to act before end_round is legal).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "foe" } });
    expect(room.state.combatants["atk"]!.statuses).toEqual([]); // round hasn't ended yet

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } });

    for (const id of ["atk", "foe"]) {
      // Exposed (round_end) landed BEFORE Jammed (round_start) — the fixed hook order.
      expect(room.state.combatants[id]!.statuses.map((s) => s.name)).toEqual(["Exposed", "Jammed"]);
    }
  });
});

describe("lifecycle trigger firing — on_attack_declared", () => {
  const FX_DECLARED_TARGETS_TARGET: OverlayEntry = {
    id: "fx_test_declared_targets_target",
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: [{ op: "add_status", status: "Lock On", target: "target" }] }],
  };
  const FX_DECLARED_TARGETS_SELF: OverlayEntry = {
    id: "fx_test_declared_targets_self",
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
  };
  const FX_WEAPON_DECLARED: OverlayEntry = {
    id: "w_test_declared",
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: [{ op: "add_status", status: "Exposed", target: "self" }] }],
  };

  test("FireContext centers on ATTACKER + TARGET (the Phase-A gotcha) — a clause targeting \"target\" lands on the DEFENDER, not the declaring attacker", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_DECLARED_TARGETS_TARGET.id]: FX_DECLARED_TARGETS_TARGET };
    const atk = mech("atk", "Attacker", [FX_DECLARED_TARGETS_TARGET.id]);
    const def = mech("def", "Defender");
    // d20=15 (hit, not crit), fallback 1d6=4 damage — the attack itself is incidental; the
    // declared-clause binding is what this test proves.
    const { room, aid } = newRoom({ encounterId: "enc-lifecycle-declared-binding", overlay, dice: [15, 4] });
    addAll(room, aid, [atk, def]);

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    expect(room.state.combatants["def"]!.statuses.map((s) => s.name)).toEqual(["Lock On"]);
    expect(room.state.combatants["atk"]!.statuses).toEqual([]); // NOT on the attacker — a swapped binding would land it here instead.

    // ONE resolution — the declared step folded into the SAME apply_resolved as the
    // attack's own to_hit/damage steps (not a second, separate resolution).
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
    const ops = resolutions[0]!.steps.map((s) => s.op);
    expect(ops[0]).toBe("status_add"); // declared fires BEFORE to_hit
    expect(ops).toContain("to_hit");
  });

  test("gathers the attacker's PILOT-EFFECT-borne handlers", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_DECLARED_TARGETS_SELF.id]: FX_DECLARED_TARGETS_SELF };
    const atk = mech("atk", "Attacker", [FX_DECLARED_TARGETS_SELF.id]);
    const def = mech("def", "Defender");
    const { room, aid } = newRoom({ encounterId: "enc-lifecycle-declared-pilot", overlay, dice: [15, 4] });
    addAll(room, aid, [atk, def]);

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Bolster"]);
  });

  test("gathers the attacker's WEAPON-borne handlers too (gatherHandlers, not just pilot effects)", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_WEAPON_DECLARED.id]: FX_WEAPON_DECLARED };
    // A ranged weapon needs both combatants placed on the map (range-enforcement measures
    // footprint distance before any dice draw) — unlike the fallback-weapon tests above, which
    // skip the range gate entirely.
    const atk: Combatant = {
      ...mech("atk", "Attacker"),
      pos: { grid: "square", x: 0, y: 0 },
      base: {
        ...mech("atk", "Attacker").base,
        weapons: [
          {
            id: "w_test_declared",
            name: "Test Rifle",
            damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
            ap: false,
            overkill: false,
            reliable: 0,
            range: [{ kind: "range", val: 10 }],
          },
        ],
      },
    };
    const def: Combatant = { ...mech("def", "Defender"), pos: { grid: "square", x: 1, y: 0 } };
    const { room, aid } = newRoom({ encounterId: "enc-lifecycle-declared-weapon", overlay, dice: [15, 4], gridMode: "2d-square" });
    addAll(room, aid, [atk, def]);

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", weapon: "w_test_declared", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Exposed"]);
  });

  test("fires EXACTLY ONCE for a declared attack, even when its area template catches multiple targets (a Blast must not fire N times for N caught targets)", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_DECLARED_TARGETS_SELF.id]: FX_DECLARED_TARGETS_SELF };
    const blastMech = (args: { id: string; x: number; y: number; withWeapon: boolean }): Combatant => ({
      id: args.id,
      kind: "mech",
      name: args.id,
      pos: { grid: "square", x: args.x, y: args.y },
      base: {
        maxHp: 20,
        maxHeat: 6,
        armor: 0,
        evasion: 8,
        edef: 8,
        speed: 4,
        size: 1,
        attackBonus: 0,
        allegiance: "pc",
        ...(args.withWeapon ? { pilotEffectIds: [FX_DECLARED_TARGETS_SELF.id] } : {}),
        weapons: args.withWeapon
          ? [
              {
                id: "w_mortar",
                name: "Mortar",
                damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
                ap: false,
                overkill: false,
                reliable: 0,
                range: [
                  { kind: "range", val: 10 },
                  { kind: "blast", val: 1 },
                ],
              },
            ]
          : [],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    });
    // Shared pool base 1d6=3 (unused crit-ext 1), then a to-hit per caught target (12, 14 — both hit).
    const { room, aid } = newRoom({ encounterId: "enc-lifecycle-declared-aoe", overlay, dice: [3, 1, 12, 14], gridMode: "2d-square" });
    addAll(room, aid, [
      blastMech({ id: "atk", x: 0, y: 0, withWeapon: true }),
      blastMech({ id: "def1", x: 5, y: 5, withWeapon: false }),
      blastMech({ id: "def2", x: 6, y: 5, withWeapon: false }),
    ]);

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", weapon: "w_mortar", target: { kind: "cell", cell: { grid: "square", x: 5, y: 5 } }, accuracy: 0 },
    });

    // Both defenders were caught by the Blast (two to-hit rolls) — but the declared clause
    // (self-targeted, on the ATTACKER) landed exactly once, not twice.
    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Bolster"]);
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
    expect(resolutions[0]!.steps.filter((s) => s.op === "status_add")).toHaveLength(1);
    expect(resolutions[0]!.steps.filter((s) => s.op === "to_hit")).toHaveLength(2);
  });
});

describe("replay determinism (decisions/0085 Consequences — the required rider)", () => {
  test("a sequence exercising all five lifecycle/declaration points replays to the SAME final state (room.replay is a rules-free fold of the retained log — each fire must be its own recorded resolution)", () => {
    const FX_TURN_START: OverlayEntry = {
      id: "fx_replay_turn_start",
      effects: [{ kind: "triggered", on: "start_turn", effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
    };
    const FX_TURN_END: OverlayEntry = {
      id: "fx_replay_turn_end",
      effects: [{ kind: "triggered", on: "end_turn", effect: [{ op: "add_status", status: "Shredded", target: "self" }] }],
    };
    const FX_ROUND_END: OverlayEntry = {
      id: "fx_replay_round_end",
      effects: [{ kind: "triggered", on: "end_round", effect: [{ op: "add_status", status: "Exposed", target: "self" }] }],
    };
    const FX_ROUND_START: OverlayEntry = {
      id: "fx_replay_round_start",
      effects: [{ kind: "triggered", on: "start_round", effect: [{ op: "add_status", status: "Jammed", target: "self" }] }],
    };
    const FX_ATTACK_DECLARED: OverlayEntry = {
      id: "fx_replay_attack_declared",
      effects: [{ kind: "triggered", on: "attack", match: { family: "attack", phase: "declared" }, effect: [{ op: "add_status", status: "Lock On", target: "target" }] }],
    };
    const overlay: LoadedOverlay = {
      ...SEED_OVERLAY,
      [FX_TURN_START.id]: FX_TURN_START,
      [FX_TURN_END.id]: FX_TURN_END,
      [FX_ROUND_END.id]: FX_ROUND_END,
      [FX_ROUND_START.id]: FX_ROUND_START,
      [FX_ATTACK_DECLARED.id]: FX_ATTACK_DECLARED,
    };
    const atk = mech("atk", "PC", [FX_TURN_START.id, FX_TURN_END.id, FX_ROUND_END.id, FX_ROUND_START.id, FX_ATTACK_DECLARED.id]);
    const foe = npcMech("foe", "NPC");
    // d20=15 (hit), fallback damage 1d6=4 for the mid-sequence attack.
    const { room, aid } = newRoom({ encounterId: "enc-lifecycle-replay", overlay, dice: [15, 4] });
    addAll(room, aid, [atk, foe]);
    const preSequence = room.state; // both full HP, before ANY hook fires

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } }); // turn_start
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "foe" }, accuracy: 0 },
    }); // on_attack_declared
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } }); // turn_end
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } }); // round_end + round_start

    // Sanity: every one of the five points actually left a mark before checking replay.
    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Bolster", "Shredded", "Exposed", "Jammed"]);
    expect(room.state.combatants["foe"]!.statuses.map((s) => s.name)).toEqual(["Lock On"]);

    // `room.replay(from)` folds ONLY the retained log's `resolution`-tier steps — the
    // `activate_unit`/`end_turn`/`end_round` commands are `manual` (audit breadcrumbs, per
    // `history.ts`), so replay never reproduces round/turn/activation bookkeeping. What it does
    // reproduce is every status mutation, because `fireLifecycleTrigger`/`fireAttackDeclared`
    // land their OWN `resolution`-tier `apply_resolved` entries (`lifecycle_trigger` / folded
    // into `attack`). That scope — lifecycle-fired triggers replaying identically — is what this
    // rider asserts.
    const replayed = room.replay(preSequence);
    expect(replayed.combatants).toEqual(room.state.combatants);
  });
});
