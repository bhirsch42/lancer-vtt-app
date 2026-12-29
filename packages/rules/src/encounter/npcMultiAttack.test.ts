/**
 * NPC multi-attack weapons (`npc-gaps` 1.3). An NPC weapon's per-tier `attacks` field is RAW's
 * "[rules text omitted]
 * " (the Drum Shotgun, Core p.299): each
 * attack is its own attack roll and damage, all inside one Skirmish or Barrage.
 *
 * `freezeNpcWeapon` freezes the tier's count as `WeaponProfile.attacks`, and the attack lock lets
 * the weapon fire that many times: the first attack charges the action and opens the lock, each
 * later one is a free continuation, and the last closes the lock. Everything here runs off REAL
 * `spawnNpc` units from the purchased v3 fixture. The gate ladder that rejects a fourth attack
 * runs room-side and is proven at the CLI tier (`cli/proofs/npc-multi-attack.test.ts`); this file
 * proves the freeze, the lock walls it reads, and the referee's open/close fold.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  activeAttack,
  applyEncounter,
  emptyEncounter,
  freshActivation,
  squareCell,
  weaponInstanceKey,
  type AttackLock,
  type Combatant,
  type DamageStep,
  type EncounterCommand,
  type EncounterState,
  type ToHitStep,
} from "@lancer-vtt/domain";
import { unwrap, type RequestAttack, type RequestBarrage } from "@lancer-vtt/shared";
import { spawnNpc, type NpcClassBlock, type NpcTier } from "./spawn";
import { refereeIntent, type GenericResolutionIntent } from "./referee/refereeIntent";
import { isAttackLockContinuation, lockPairingBlock, checkBarrageContinuation, hasLegalSkirmishContinuation, mountKeyOf } from "./economy";
import { scriptedDiceSource } from "../dice";
import { loadSidecarChain, mergeOverlays, parseSidecar, SEED_OVERLAY, type LoadedOverlay, type SidecarFiles } from "./effects";

const V3_LCP = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const compendium = new Compendium([pack]);

function realOverlay(): LoadedOverlay {
  const root = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar");
  const files: SidecarFiles = { "manifest.json": readFileSync(join(root, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(root, "overlay"))) {
    if (name.endsWith(".json")) files[`overlay/${name}`] = readFileSync(join(root, "overlay", name), "utf8");
  }
  return mergeOverlays(SEED_OVERLAY, loadSidecarChain([parseSidecar(files)]));
}
const overlay = realOverlay();

function spawn(args: { classId: string; tier: NpcTier; id: string; templateIds?: string[] }): Combatant {
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === args.classId);
  if (!npcClass) throw new Error(`${args.classId} not in the v3 fixture`);
  const r = spawnNpc({ combatantId: args.id, npcClass, tier: args.tier, compendium, ...(args.templateIds ? { templateIds: args.templateIds } : {}) });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

const weaponOf = (c: Combatant, id: string) => c.base.weapons!.find((w) => w.id === id)!;

/** A reaction-free target at `x,0`: Evasion 5, 30 HP. */
function target(id: string, x: number): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 30, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos: squareCell(x, 0),
  };
}

/** `attacker` at 0,0 on its own turn, with targets B (3,0) and C (4,0). */
function field(attacker: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [{ ...attacker, pos: squareCell(0, 0) }, target("B", 3), target("C", 4)]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  s = unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: attacker.id })).state;
}

function fire(state: EncounterState, intent: RequestAttack | RequestBarrage, dice: number[]) {
  // The targets are mechs, which may Brace; they decline.
  const declined = { ...intent, choices: { "brace:B": "decline", "brace:C": "decline" } };
  const plan = refereeIntent(state, declined as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] });
  if (plan.rejection) throw new Error(`rejected: ${plan.rejection.message}`);
  if (plan.needsDecision) throw new Error(`needs a decision: ${JSON.stringify(plan.needsDecision).slice(0, 400)}`);
  return plan;
}

const stepsOf = (plan: ReturnType<typeof fire>) =>
  plan.entries.flatMap((e) => flatten(e.command)).flatMap((c) => (c.type === "apply_resolved" ? c.steps : []));
function flatten(c: EncounterCommand): EncounterCommand[] {
  return c.type === "batch" ? c.commands.flatMap(flatten) : [c];
}

describe("freezeNpcWeapon freezes the tier's attack count", () => {
  test("the Drum Shotgun makes 1 / 2 / 3 attacks at T1 / T2 / T3; the Dual Shotguns' scalar 2 holds at T1", () => {
    const counts = ([1, 2, 3] as const).map((tier) => weaponOf(spawn({ classId: "npcc_goliath", tier, id: "G" }), "npcf_drum_shotgun_goliath").attacks);
    expect(counts).toEqual([undefined, 2, 3]);
    expect(weaponOf(spawn({ classId: "npcc_breacher", tier: 1, id: "X" }), "npcf_dual_shotguns_breacher").attacks).toBe(2);
  });

  test("the Missile Pods' [3,3,3] counts targets of one attack, so it freezes no attack count", () => {
    expect(weaponOf(spawn({ classId: "npcc_rainmaker", tier: 1, id: "R" }), "npcf_missile_pods_rainmaker").attacks).toBeUndefined();
  });
});

describe("a T3 Drum Shotgun Skirmish resolves three attacks; a T1 one resolves one", () => {
  const goliath = (tier: NpcTier) => spawn({ classId: "npcc_goliath", tier, id: "G" });
  const shotgun = (g: Combatant) => weaponInstanceKey(weaponOf(g, "npcf_drum_shotgun_goliath"));
  const attack = (g: Combatant, at: string): RequestAttack => ({ type: "request_attack", attacker: "G", target: { kind: "unit", id: at }, weapon: shotgun(g), accuracy: 0 });

  test("T3: one Quick action, three attack rolls (two at B, one at C), and the lock closes on the last", () => {
    const g = goliath(3);
    let state = field(g);
    const actions = state.activation.turn.phase === "acting" ? state.activation.turn.budget.actions : -1;
    const hits: string[] = [];
    for (const [i, at] of (["B", "B", "C"] as const).entries()) {
      const plan = fire(state, attack(g, at), [15]);
      const toHit = stepsOf(plan).filter((s): s is ToHitStep => s.op === "to_hit");
      expect(toHit).toHaveLength(1);
      hits.push(toHit[0]!.target);
      state = plan.finalState;
      const lock = activeAttack(state.activation);
      // Open after attacks 1 and 2, holding one entry per attack made; closed after the third.
      expect(lock?.weapons ?? null).toEqual(i < 2 ? Array(i + 1).fill(shotgun(g)) : null);
      // Only the first attack spends the action.
      expect(state.activation.turn.phase === "acting" ? state.activation.turn.budget.actions : -1).toBe(actions - 1);
    }
    expect(hits).toEqual(["B", "B", "C"]);
    // 5 kinetic per hit: B took two, C one.
    expect([state.combatants.B!.current.hp, state.combatants.C!.current.hp]).toEqual([20, 25]);
  });

  test("T1: the one attack opens no lock", () => {
    const g = goliath(1);
    const plan = fire(field(g), attack(g, "B"), [15]);
    expect(activeAttack(plan.finalState.activation)).toBeNull();
    expect(plan.finalState.combatants.B!.current.hp).toBe(25);
  });
});

describe("the lock walls count attacks, not weapons", () => {
  const g = spawn({ classId: "npcc_goliath", tier: 2, id: "G" });
  const key = weaponInstanceKey(weaponOf(g, "npcf_drum_shotgun_goliath"));
  const state = field(g);
  const mount = mountKeyOf(g.base.mounts, key);
  const skirmish = (weapons: string[]): AttackLock => ({ action: "skirmish", weapons, mounts: [mount] });
  const again: RequestAttack = { type: "request_attack", attacker: "G", target: { kind: "unit", id: "C" }, weapon: key, accuracy: 0 };

  test("T2 Skirmish: the second attack is a continuation, a third is not", () => {
    expect(isAttackLockContinuation({ state, intent: again, lock: skirmish([key]) })).toBe(true);
    expect(isAttackLockContinuation({ state, intent: again, lock: skirmish([key, key]) })).toBe(false);
    expect(lockPairingBlock({ state, attackerId: "G", weapon: key, lock: skirmish([key]) })).toBeUndefined();
    expect(lockPairingBlock({ state, attackerId: "G", weapon: key, lock: skirmish([key, key]) })).toContain("already fired");
    expect(hasLegalSkirmishContinuation(state, "G", { weapons: [key] })).toBe(true);
    expect(hasLegalSkirmishContinuation(state, "G", { weapons: [key, key] })).toBe(false);
  });

  test("T2 Barrage: the weapon fires twice, never a third time", () => {
    expect(checkBarrageContinuation({ state, attackerId: "G", weapon: key, fired: [key], mounts: [mount] }).ok).toBe(true);
    const third = checkBarrageContinuation({ state, attackerId: "G", weapon: key, fired: [key, key], mounts: [mount] });
    expect(third.ok ? "" : third.error).toContain("already fired");
  });
});

describe("Carbon Fiber Sword: the crit rider fires on each of a T3 Veteran Ronin's three attacks", () => {
  test("three crits, three +1d6 kinetic riders", () => {
    const ronin = spawn({ classId: "npcc_ronin", tier: 3, id: "G", templateIds: ["npct_veteran"] });
    const key = weaponInstanceKey(weaponOf(ronin, "npcf_carbon_fiber_sword_ronin"));
    expect(weaponOf(ronin, "npcf_carbon_fiber_sword_ronin").attacks).toBe(3);
    // Adjacent targets: the sword is Threat 2.
    let state = field(ronin);
    state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "B", to: squareCell(1, 0) })).state;
    state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "C", to: squareCell(0, 1) })).state;
    const riders: number[][] = [];
    for (const at of ["B", "C", "B"]) {
      // d20 = 20 (a crit), the sword's +1 Accuracy die, then the rider's 1d6.
      const plan = fire(state, { type: "request_attack", attacker: "G", target: { kind: "unit", id: at }, weapon: key, accuracy: 0 }, [20, 4, 3]);
      const steps = stepsOf(plan);
      expect(steps.find((s): s is ToHitStep => s.op === "to_hit")!.result).toBe("crit");
      const damage = steps.filter((s): s is DamageStep => s.op === "damage");
      expect(damage).toHaveLength(2);
      riders.push(damage[1]!.dice);
      state = plan.finalState;
    }
    expect(riders).toEqual([[3], [3], [3]]);
    expect(activeAttack(state.activation)).toBeNull();
  });
});
