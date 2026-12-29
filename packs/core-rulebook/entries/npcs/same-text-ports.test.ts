/**
 * Entry tests — the same-text ports (`npc-gaps` 2.7): five NPC features that print the same text as
 * an already-authored one and ship its clauses verbatim. Each arm spawns the REAL carrier off the
 * purchased v3 fixture and drives the behaviour once; the source entry's own test carries the full
 * matrix.
 *
 *   - Guardian (Sentinel, Bastion) ← `npcf_guardian_goliath`: an ally behind it has hard cover.
 *   - Heavy Frame (Demolisher, Size 2) ← `npcf_heavy_frame_goliath`: a Size 1 push is vetoed, a
 *     Size 2 one is not.
 *   - Siege Armor (Pyro) ← `npcf_siege_armor_goliath`: a hit from beyond range 3 is resisted.
 *   - Regenerator (Exotic template) ← `npcf_regenerator_monstrosity`: a quarter of max HP at its own
 *     turn end, none while Regenerator Suppressed.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type Combatant, type DamageStep, type EncounterState, type HpDeltaStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, interpretEffect, resolve, resolveLifecycleTrigger, scriptedDiceSource, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { overlayOf } from "../_helpers/npc-on-hit";
import { spawnRealNpc, type NpcSpawn } from "../_helpers/npc-roll-accuracy";
import { arena, combatant, loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";
import { REGENERATOR_SUPPRESSED } from "./regenerator-monstrosity";

const RIFLE: WeaponProfile = { id: "w_rifle", instanceId: "rifle", name: "Rifle", damage: { count: 0, sides: 0, bonus: 6, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 15 }] };

function at(spawn: NpcSpawn, x: number, y: number): Combatant {
  return { ...spawnRealNpc(spawn), pos: squareCell(x, y) };
}

function shoot(args: { state: EncounterState; attacker: string; target: string; dice: number[]; overlay: ReturnType<typeof overlayOf> }) {
  const { state, attacker, target, dice, overlay } = args;
  const intent: RequestAttack = { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: "rifle", accuracy: 0 };
  return resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { interactive: false, overlay } }));
}

function carrierArm(id: string, spawn: NpcSpawn) {
  test(`${id}: ships the source entry's clauses and rides a real spawn's npcFeatureEffectIds`, () => {
    const npc = at(spawn, 0, 0);
    expect(npc.base.npcFeatureEffectIds).toContain(id);
    expect(verifyEntryCarrier({ state: arena(npc), combatantId: "npc", entryId: id })).toEqual({ ok: true, kind: "npc_feature" });
  });
}

describe("Guardian (Sentinel, Bastion): allies behind it have hard cover", () => {
  for (const [id, classId, source] of [
    ["npcf_guardian_sentinel", "npcc_sentinel", "npcf_guardian_goliath"],
    ["npcf_guardian_bastion", "npcc_bastion", "npcf_guardian_goliath"],
  ] as const) {
    carrierArm(id, { classId });
    test(`${id}: the same clauses as ${source}; an npc-side ally adjacent behind it has hard cover from a pc's shot, and none without the entry`, () => {
      expect(loadEntry(id).effects).toEqual(loadEntry(source).effects);
      const npc = at({ classId }, 5, 1);
      const pc = { ...combatant("pc", { allegiance: "pc", weapons: [RIFLE] }), pos: squareCell(0, 1) };
      const ally = { ...combatant("ally", { allegiance: "npc" }), pos: squareCell(5 + npc.base.size, 1) };
      const state = arena(npc, pc, ally);
      expect(toHitStepOf(shoot({ state, attacker: "pc", target: "ally", dice: [15, 3, 3], overlay: overlayOf(id) })).statusAccuracy?.cover).toBe(-2);
      expect(toHitStepOf(shoot({ state, attacker: "pc", target: "ally", dice: [15], overlay: overlayOf() })).statusAccuracy?.cover).toBeUndefined();
    });
  }
});

describe("Heavy Frame (Demolisher): no push from a smaller character", () => {
  const ID = "npcf_heavy_frame_demolisher";
  carrierArm(ID, { classId: "npcc_demolisher" });

  test("the same clauses as npcf_heavy_frame_goliath; a Size 1 pusher is vetoed, a Size 2 one is not", () => {
    expect(loadEntry(ID).effects).toEqual(loadEntry("npcf_heavy_frame_goliath").effects);
    const demolisher = at({ classId: "npcc_demolisher" }, 5, 1);
    expect(demolisher.base.size).toBe(2);
    const push = (size: number) => {
      const pusher = { ...combatant("p", { size }), pos: squareCell(3, 1) };
      return interpretEffect([{ op: "forced_move", dist: 2, target: "target", away_from: "attacker" }], {
        state: arena(demolisher, pusher),
        actors: { self: "p", attacker: "p", target: "npc" },
        dice: scriptedDiceSource([]),
        overlay: overlayOf(ID),
      });
    };
    expect(push(1).steps).toEqual([]);
    expect(push(2).steps).toEqual([expect.objectContaining({ op: "forced_move", target: "npc" })]);
  });
});

describe("Siege Armor (Pyro): Resistance to attacks from beyond range 3", () => {
  const ID = "npcf_siege_armor_pyro";
  carrierArm(ID, { classId: "npcc_pyro", optional: [ID] });

  test("the same clauses as npcf_siege_armor_goliath; a hit from range 5 is halved, one from range 3 is not", () => {
    expect(loadEntry(ID).effects).toEqual(loadEntry("npcf_siege_armor_goliath").effects);
    const pyro = at({ classId: "npcc_pyro", optional: [ID] }, 0, 0);
    const damageFrom = (x: number) => {
      const pc = { ...combatant("pc", { allegiance: "pc", weapons: [RIFLE] }), pos: squareCell(x, 0) };
      return shoot({ state: arena(pyro, pc), attacker: "pc", target: "npc", dice: [18, 1, 1, 1], overlay: overlayOf(ID) }).steps.find((s): s is DamageStep => s.op === "damage")!;
    };
    expect(damageFrom(5).resisted).toBe(true);
    expect(damageFrom(3).resisted).toBe(false);
  });
});

describe("Regenerator (Exotic template): a quarter of max HP at its own turn end, unless suppressed", () => {
  const ID = "npcf_regenerator_exotic";
  const spawn: NpcSpawn = { classId: "npcc_assault", templateIds: ["npct_exotic"], optional: [ID] };
  carrierArm(ID, spawn);

  test("the same clauses as npcf_regenerator_monstrosity; heals ceil(maxHp / 4) at turn end, and nothing while Regenerator Suppressed", () => {
    expect(loadEntry(ID).effects).toEqual(loadEntry("npcf_regenerator_monstrosity").effects);
    const exotic = at(spawn, 0, 0);
    const wounded = { ...exotic, current: { ...exotic.current, hp: 2 } };
    const heal = (c: Combatant) =>
      (resolveLifecycleTrigger({ state: arena(c), point: "turn_end", carriers: ["npc"], input: diceInputSource(scriptedDiceSource([])), overlay: overlayOf(ID) })?.steps ?? []).filter((s): s is HpDeltaStep => s.op === "hp_delta").map((s) => s.delta);
    expect(heal(wounded)).toEqual([Math.ceil(exotic.base.maxHp / 4)]);
    expect(heal({ ...wounded, statuses: [...wounded.statuses, { name: REGENERATOR_SUPPRESSED, expiry: { kind: "end_of_round" } }] })).toEqual([]);
  });
});
