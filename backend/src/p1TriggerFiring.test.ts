/**
 * Room-level tests for the `on_miss` and `forced_save_declared` trigger fires. Mirrors
 * `lifecycleTriggers.test.ts`'s shape:
 *   (a) a POSITIVE-path proof per point (an authored clause a real combatant carries
 *       actually fires through the real room, not just off the INERT list);
 *   (b) a replay-determinism rider for BOTH new points together — replay determinism has
 *       to be proven for any new trigger point, not assumed.
 *
 * `on_miss` fires from `packages/rules/src/encounter/resolve/attackTriggerFires.ts`'s
 * `fireMissTriggers` (same module/mechanism as on_hit/on_crit's `fireHitTriggers` — folded into
 * the SAME `apply_resolved` "attack" resolution). `forced_save_declared` fires from
 * `effects/interpret.ts`'s `interpretForceSave`, reached through an on_hit rider's own
 * `force_save` atom — so its positive-path proof rides an attack that HITS and forces a
 * save (Concussion-Missiles-shaped), same as `forced_save_declared` fires for real.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type OverlayEntry, type LoadedOverlay } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  send(_data: string): void {}
}

function mech(id: string, name: string, over: Partial<Combatant["base"]> = {}): Combatant {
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
      ...over,
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function npcMech(id: string, name: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return mech(id, name, { ...over, allegiance: "npc" });
}

type NewRoomArgs = { encounterId: string; overlay: LoadedOverlay; dice?: number[] };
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

const FX_ON_MISS_WEAPON: OverlayEntry = {
  id: "w_test_p1_on_miss",
  effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: false }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] }],
};

const FX_ON_HIT_FORCE_SAVE_WEAPON: OverlayEntry = {
  id: "w_test_p1_force_save",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      effect: [{ op: "force_save", stat: "hull", dc: 11, actor: "target", on_fail: [{ op: "add_status", status: "Impaired", target: "target" }] }],
    },
  ],
};

const FX_FORCED_SAVE_DECLARED_PILOT: OverlayEntry = {
  id: "fx_test_p1_forced_save_declared_pilot",
  effects: [{ kind: "triggered", on: "save", match: { family: "save", phase: "declared" }, effect: [{ op: "add_status", status: "Exposed", target: "self" }] }],
};

describe("trigger firing — on_miss (LL0 DSL Primitives III, P1, decisions/0085)", () => {
  test("an authored on_miss clause a real combatant's weapon carries fires on a genuine miss, folded into the SAME attack resolution", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, [FX_ON_MISS_WEAPON.id]: FX_ON_MISS_WEAPON };
    const atk = mech("atk", "Attacker", { weapons: [{ id: FX_ON_MISS_WEAPON.id, name: "Test Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }] });
    const def = mech("def", "Defender", { evasion: 20 });
    // d20=1 → total 1 < evasion 20 → miss.
    const { room, aid } = newRoom({ encounterId: "enc-p1-on-miss", overlay, dice: [1] });
    addAll(room, aid, [atk, def]);

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", weapon: FX_ON_MISS_WEAPON.id, target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Bolster"]);
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1); // ONE resolution — folded into the attack itself, not a second one.
    // `resource_delta` trails — the room's attack-ordinal counter (`ordinalIncrement`), folded
    // onto every committed attack resolution as a sibling addition, unrelated to on_miss.
    expect(resolutions[0]!.steps.map((s) => s.op)).toEqual(["to_hit", "status_add", "resource_delta"]);
  });
});

describe("trigger firing — forced_save_declared (LL0 DSL Primitives III, P1, decisions/0085)", () => {
  test("an authored forced_save_declared clause on the COMPELLING actor's pilot effects fires the moment an on-hit rider forces a save — BEFORE the save roll", () => {
    const overlay: LoadedOverlay = {
      ...SEED_OVERLAY,
      [FX_ON_HIT_FORCE_SAVE_WEAPON.id]: FX_ON_HIT_FORCE_SAVE_WEAPON,
      [FX_FORCED_SAVE_DECLARED_PILOT.id]: FX_FORCED_SAVE_DECLARED_PILOT,
    };
    const atk = mech("atk", "Attacker", {
      pilotEffectIds: [FX_FORCED_SAVE_DECLARED_PILOT.id],
      weapons: [{ id: FX_ON_HIT_FORCE_SAVE_WEAPON.id, name: "Test Force-Save Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
    });
    const def = mech("def", "Defender", { evasion: 0});
    // to-hit d20=10 → hit; damage d6=3; the forced HULL save then rolls d20=7 → 7 < dc 11 → fail → Impaired.
    const { room, aid } = newRoom({ encounterId: "enc-p1-forced-save-declared", overlay, dice: [10, 3, 7] });
    addAll(room, aid, [atk, def]);

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", weapon: FX_ON_HIT_FORCE_SAVE_WEAPON.id, target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    // Exposed (forced_save_declared's own marker) landed on the ATTACKER, before the save resolved.
    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Exposed"]);
    expect(room.state.combatants["def"]!.statuses.map((s) => s.name)).toEqual(["Impaired"]);

    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
    const ops = resolutions[0]!.steps.map((s) => s.op);
    // Exposed lands BEFORE the save record (fired at the moment the save is DECLARED, ahead of the roll).
    expect(ops.indexOf("status_add")).toBeLessThan(ops.indexOf("save"));
    // `resource_delta` trails — the room's attack-ordinal counter, same as above.
    expect(ops).toEqual(["to_hit", "damage", "hp_delta", "status_add", "save", "status_add", "resource_delta"]);
  });
});

describe("replay determinism — on_miss + forced_save_declared (decisions/0085 Consequences — the required rider)", () => {
  test("a sequence exercising both new P1 points replays to the SAME final state", () => {
    const overlay: LoadedOverlay = {
      ...SEED_OVERLAY,
      [FX_ON_MISS_WEAPON.id]: FX_ON_MISS_WEAPON,
      [FX_ON_HIT_FORCE_SAVE_WEAPON.id]: FX_ON_HIT_FORCE_SAVE_WEAPON,
      [FX_FORCED_SAVE_DECLARED_PILOT.id]: FX_FORCED_SAVE_DECLARED_PILOT,
    };
    const atk = mech("atk", "PC", {
      pilotEffectIds: [FX_FORCED_SAVE_DECLARED_PILOT.id],
      weapons: [
        { id: FX_ON_MISS_WEAPON.id, name: "Miss Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 },
        { id: FX_ON_HIT_FORCE_SAVE_WEAPON.id, name: "Save Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 },
      ],
    });
    // Two targets, not one: attack 1 needs a guaranteed MISS (high evasion), attack 2 needs a
    // guaranteed HIT that then forces a save (zero evasion) — one fixed evasion can't do both.
    const foe = npcMech("foe", "NPC", { evasion: 20});
    const foe2 = npcMech("foe2", "NPC2", { evasion: 0});
    // Attack 1 (Miss Rifle vs foe): d20=1 → total 1 < evasion 20 → miss → on_miss fires (1 die).
    // Attack 2 (Save Rifle vs foe2): to-hit d20=10 → total 10 >= evasion 0 → hit; damage d6=3;
    // the on-hit rider forces a HULL save (forced_save_declared fires first, no die), then the
    // save itself rolls d20=7 → 7 < dc 11 → fail → Impaired (3 dice).
    const { room, aid } = newRoom({ encounterId: "enc-p1-replay", overlay, dice: [1, 10, 3, 7] });
    addAll(room, aid, [atk, foe, foe2]);
    const preSequence = room.state; // full HP, before ANY hook fires

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", weapon: FX_ON_MISS_WEAPON.id, target: { kind: "unit", id: "foe" }, accuracy: 0 },
    }); // on_miss
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", weapon: FX_ON_HIT_FORCE_SAVE_WEAPON.id, target: { kind: "unit", id: "foe2" }, accuracy: 0 },
    }); // on_hit → forced_save_declared → save (fail) → Impaired

    // Sanity: both new points left a mark before checking replay.
    expect(room.state.combatants["atk"]!.statuses.map((s) => s.name)).toEqual(["Bolster", "Exposed"]);
    expect(room.state.combatants["foe2"]!.statuses.map((s) => s.name)).toEqual(["Impaired"]);

    const replayed = room.replay(preSequence);
    expect(replayed.combatants).toEqual(room.state.combatants);
  });
});
