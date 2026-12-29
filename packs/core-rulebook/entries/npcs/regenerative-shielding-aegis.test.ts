/**
 * Entry test — `npcf_regenerative_shielding_aegis` (Aegis, Trait, BASE), Core p.287:
 * "[rules text omitted]."
 *
 * Two things this file is responsible for proving, and it proves both against a REAL `spawnNpc`'d Aegis
 * driven through a REAL `resolve()` — never a hand-built stand-in and never a direct
 * `interpretEffect` shortcut:
 *
 * 1. **The Immunity half works, end to end, and it is THIS entry that makes it work.** The
 *    status block happens at emission inside `interpret.ts`'s `add_status` handler, via
 *    `statusBlockedByImmunity`. That read-site only reaches a Trait-carried
 *    (`base.npcFeatureEffectIds`) grant because `statusBlockedByImmunity` folds through
 *    `foldWide` (`packages/rules/src/encounter/effects/seed.ts`) rather than a status-only
 *    walk — so **the two `statusBlockedByImmunity` arms below are that fold's red witness**:
 *    narrow it back to statuses only and exactly those arms go red while every other arm in
 *    this file stays green.
 * 2. **The no-crit half does NOT work, and is not silently pretended away.** The entry
 *    authors no clause for it and raises the `suppressCrit` demand instead. The "the no-crit
 *    half" block below proves the gap is real rather than asserting it: a real attack DOES
 *    critically hit a real spawned Aegis, while the same `base.noCrits` flag that looks
 *    like it satisfies the clause is shown working correctly in its ACTUAL direction (the
 *    Aegis's own attacks cannot crit). A GM must still waive crits against an Aegis by hand.
 *
 * **Real appliers, not test-local clauses.** Every status this file tries to land on the
 * Aegis is applied by another SHIPPED sidecar entry driven through a real attack:
 * `mw_barbarossa_integrated`'s Charge-Rail-2 on-hit rider (Shredded + Impaired from ONE
 * clause — which is what makes the scope arm airtight: the same clause's Shredded lands
 * while its Impaired is dropped, so a failure can never be "the trigger didn't fire") and
 * `t_infiltrator:2`'s Hidden ambush (Slowed + Impaired off a failed Hull save).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type ResourceSetStep,
  type SaveStep,
  type StatusAddStep,
  type ToHitStep,
  type WeaponProfile,
  weaponInstanceKey,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  hasBlanketImmunity,
  immuneToDamage,
  immuneToTechAction,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  statusBlockedByImmunity,
  verifyEntryCarrier,
  type NpcClassBlock,
  type OverlayEntry,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_regenerative_shielding_aegis";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/**
 * Spawn a REAL tier-1 Aegis off the purchased v3 fixture — never a synthetic stand-in.
 * Probed values it brings with it, all read off the spawn rather than assumed here:
 * HP 14, Armor 2, Evasion 7, E-Def 10, Save Target 10, Hull +0, `noCrits: true`,
 * `npcFeatureEffectIds: ["npcf_regenerative_shielding_aegis"]`,
 * `equippedSystems: ["npcf_defense_net_aegis"]`.
 */
function spawnRealAegis(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const aegisClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_aegis");
  if (!aegisClass) throw new Error("npcc_aegis not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: aegisClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_aegis: ${r.error}`);
  return { ...r.value, pos: squareCell(3, 0) };
}

/** The Apocalypse Rail as a frozen multi-profile weapon — copied from `mw_barbarossa_integrated`'s own entry test. */
const APOC_RAIL: WeaponProfile = {
  id: "mw_barbarossa_integrated",
  name: "Apocalypse Rail",
  damage: { count: 0, sides: 0, bonus: 0, type: "explosive" },
  ap: true,
  overkill: false,
  reliable: 0,
  profiles: [
    { id: "mw_barbarossa_integrated__charge_rail_3", name: "Charge Rail: 3", damage: { count: 2, sides: 6, bonus: 0, type: "explosive" }, ap: true, overkill: false, reliable: 0 },
    { id: "mw_barbarossa_integrated__charge_rail_2", name: "Charge Rail: 2", damage: { count: 3, sides: 6, bonus: 0, type: "explosive" }, ap: true, overkill: false, reliable: 0 },
    { id: "mw_barbarossa_integrated__charge_rail_1", name: "Charge Rail: 1", damage: { count: 4, sides: 6, bonus: 0, type: "explosive" }, ap: true, overkill: false, reliable: 0 },
  ],
};

/** A plain 1d6 kinetic rifle — the neutral carrier for the crit arms (no riders of its own). */
const TEST_RIFLE: WeaponProfile = {
  id: "mw_test_regen_shielding",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

type PilotOpts = { weapons?: WeaponProfile[]; pilotEffectIds?: string[]; statuses?: Combatant["statuses"]; resources?: Record<string, number> };

/** A PC-side attacker at (0,0) with +2 to hit — the shooter in every real-resolve arm below. */
function pilot(id: string, opts: PilotOpts = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      saveTarget: 10,
      weapons: opts.weapons ?? [TEST_RIFLE],
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 20, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: opts.statuses ?? [],
    pos: squareCell(0, 0),
  };
}

function arenaOf(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

const statusAdds = (r: { steps: readonly { op: string }[] }): StatusAddStep[] =>
  r.steps.filter((s): s is StatusAddStep => s.op === "status_add");

describe("npcf_regenerative_shielding_aegis — Immunity to Impaired and Slowed on a real spawned Aegis", () => {
  const shipped = loadEntry(ENTITY_ID);
  const barbarossa = loadEntry("mw_barbarossa_integrated");
  const infiltrator2 = loadEntry("t_infiltrator:2");

  /** The shipped overlay, with this entry live. */
  const overlay: Record<string, OverlayEntry> = {
    ...SEED_OVERLAY,
    [ENTITY_ID]: shipped,
    [barbarossa.id]: barbarossa,
    [infiltrator2.id]: infiltrator2,
  };
  /** The SAME overlay with only THIS entry removed — the discriminating control for every arm. */
  const withoutRegen: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [barbarossa.id]: barbarossa, [infiltrator2.id]: infiltrator2 };

  test("the shipped overlay entry schema-validates as one unconditional carrier-self modifier granting exactly two status immunities", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          mod: {
            immunity: [
              { kind: "status", name: "Impaired" },
              { kind: "status", name: "Slowed" },
            ],
          },
        },
      ],
    });
  });

  // ── reachability: the entry rides the vector it really lives on ─────────────────────

  test("reachability convention: a REAL spawned Aegis carries this BASE Trait in base.npcFeatureEffectIds, and verifyEntryCarrier ACCEPTS it", () => {
    const aegis = spawnRealAegis("aegis");
    expect(aegis.base.npcFeatureEffectIds ?? []).toContain(ENTITY_ID);
    // The Aegis's OTHER base feature (Defense Net) is System-typed and rides the other vector —
    // proof that `spawnNpc` really is routing by `type` here, not dumping everything in one field.
    expect((aegis.base.equippedSystems ?? []).map((s) => s.id)).toEqual(["npcf_defense_net_aegis"]);
    expect((aegis.base.weapons ?? []).map((w) => w.id)).not.toContain(ENTITY_ID);
    const state = arenaOf(aegis);
    expect(verifyEntryCarrier({ state, combatantId: "aegis", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("the WRONG vector is REJECTED: the pilotEffectIds-injection shortcut fails verifyEntryCarrier even though the fold would happily read it", () => {
    // `combatantEffectIds` folds pilotEffectIds and npcFeatureEffectIds into the SAME
    // PILOT_EFFECT_VECTOR, so an entry test that injected this id via `pilotEffectIds` would still
    // see the immunity work — and would prove nothing about a real spawned Aegis. That is the
    // named false-clear shape (`ms_type_i_flight_system`); `verifyEntryCarrier` is what stops it.
    const faker = pilot("faker", { pilotEffectIds: [ENTITY_ID] });
    const state = arenaOf(faker);
    expect(statusBlockedByImmunity({ state, targetId: "faker", name: "Impaired", overlay })).toBe(true); // the fold is fooled…
    const verdict = verifyEntryCarrier({ state, combatantId: "faker", entryId: ENTITY_ID }); // …the carrier check is not.
    expect(verdict.ok).toBe(false);
    expect(verdict).toMatchObject({ kind: "npc_feature" });
  });

  test("the DOUBLE-carry shape is also rejected — the same id on two vectors at once is the Q1 double-gather failure, not a pass", () => {
    const aegis = spawnRealAegis("aegis");
    const doubled: Combatant = {
      ...aegis,
      base: { ...aegis.base, equippedSystems: [...(aegis.base.equippedSystems ?? []), { id: ENTITY_ID, instanceId: "system:9", name: "Regenerative Shielding" }] },
    };
    const verdict = verifyEntryCarrier({ state: arenaOf(doubled), combatantId: "aegis", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("MORE THAN ONE");
  });

  // ── the justification: a REAL resolve, a REAL applier, the status dropped at emission ──

  test("RED WITNESS — Apocalypse Rail (Charge Rail 2) hits the real Aegis: its Shredded lands, its Impaired is DROPPED at emission with the RAW p.68 warning", () => {
    // ONE shipped clause grants Shredded + Impaired together, so this arm cannot pass by the
    // trigger failing to fire: the Shredded add and the die reset both prove it fired.
    const state = arenaOf(pilot("A", { weapons: [APOC_RAIL], resources: { apocalypse_die: 2 } }), spawnRealAegis("aegis"));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "aegis" }, weapon: APOC_RAIL.id, accuracy: 0 };
    // d20=10 -> total 12 >= evasion 7, hit not crit. Charge Rail 2 damage = 3d6 -> 1,1,1.
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 1, 1, 1])), actorId: "authority", effects: { interactive: false, overlay } }));

    expect(r.steps.some((s): s is ResourceSetStep => s.op === "resource_set" && s.key === "apocalypse_die")).toBe(true);
    const added = statusAdds(r);
    expect(added.map((s) => s.status)).toEqual(["Shredded"]);
    expect(added[0]).toMatchObject({ target: "aegis" });
    expect(r.warnings.some((w) => w.includes("IMMUNE to Impaired"))).toBe(true);

    // …and the drop is real all the way to applied state, not just a missing step.
    const applied = unwrap(applyEncounter(state, r.command));
    const names = applied.state.combatants.aegis!.statuses.map((s) => s.name);
    expect(names).toContain("Shredded");
    expect(names).not.toContain("Impaired");
  });

  test("CONTROL for the red witness — the identical attack with THIS entry removed from the overlay lands BOTH Shredded and Impaired", () => {
    const state = arenaOf(pilot("A", { weapons: [APOC_RAIL], resources: { apocalypse_die: 2 } }), spawnRealAegis("aegis"));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "aegis" }, weapon: APOC_RAIL.id, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 1, 1, 1])), actorId: "authority", effects: { interactive: false, overlay: withoutRegen } }));

    expect(statusAdds(r).map((s) => s.status).sort()).toEqual(["Impaired", "Shredded"]);
    expect(r.warnings.some((w) => w.includes("IMMUNE to"))).toBe(false);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.aegis!.statuses.map((s) => s.name).sort()).toEqual(["Impaired", "Shredded"]);
  });

  test("RED WITNESS (the Slowed half) — an Infiltrator's Hidden ambush fails the Aegis's Hull save and BOTH Slowed and Impaired are dropped", () => {
    const attacker = pilot("A", { pilotEffectIds: ["t_infiltrator:2"], statuses: [{ name: "Hidden", expiry: { kind: "until_removed" } }] });
    const state = arenaOf(attacker, spawnRealAegis("aegis"));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "aegis" }, weapon: TEST_RIFLE.id, accuracy: 0 };
    // d20=10 -> total 12 >= evasion 7, hit not crit. Damage 1d6=3. Hull save d20=1 -> 1 + hull 0 = 1 < save target 10 -> fail.
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "authority", effects: { interactive: false, overlay } }));

    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "hull", actor: "aegis", result: "fail" }); // the rider really did fire
    // Only Ambush's Reeling lands: the immunity covers Impaired and Slowed, not "unable to take reactions".
    expect(statusAdds(r).map((s) => s.status)).toEqual(["Reeling"]);
    expect(r.warnings.some((w) => w.includes("IMMUNE to Slowed"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("IMMUNE to Impaired"))).toBe(true);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.aegis!.statuses.map((s) => s.name)).toEqual(["Reeling"]);
  });

  test("CONTROL for the Slowed half — the identical ambush with THIS entry removed lands both Slowed and Impaired on the same real Aegis", () => {
    const attacker = pilot("A", { pilotEffectIds: ["t_infiltrator:2"], statuses: [{ name: "Hidden", expiry: { kind: "until_removed" } }] });
    const state = arenaOf(attacker, spawnRealAegis("aegis"));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "aegis" }, weapon: TEST_RIFLE.id, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "authority", effects: { interactive: false, overlay: withoutRegen } }));

    expect(statusAdds(r).map((s) => s.status).sort()).toEqual(["Impaired", "Reeling", "Slowed"]);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.aegis!.statuses.map((s) => s.name).sort()).toEqual(["Impaired", "Reeling", "Slowed"]);
  });

  // ── scope: exactly two statuses, and nothing else ───────────────────────────────────

  test("the grant is SCOPED — no blanket / damage / tech immunity spills out of a two-status grant, and an unnamed status is not blocked", () => {
    const state = arenaOf(spawnRealAegis("aegis"));
    expect(statusBlockedByImmunity({ state, targetId: "aegis", name: "Impaired", overlay })).toBe(true);
    expect(statusBlockedByImmunity({ state, targetId: "aegis", name: "Slowed", overlay })).toBe(true);
    for (const name of ["Stunned", "Shredded", "Jammed", "Prone", "Immobilized", "Lock On"]) {
      expect(statusBlockedByImmunity({ state, targetId: "aegis", name, overlay })).toBe(false);
    }
    expect(hasBlanketImmunity({ state, targetId: "aegis", overlay })).toBe(false);
    expect(immuneToTechAction({ state, targetId: "aegis", actionId: "act_invade", overlay })).toBe(false);
    for (const dtype of ["kinetic", "energy", "explosive", "burn", "heat", "variable"] as const) {
      expect(immuneToDamage({ state, targetId: "aegis", dtype, overlay })).toBe(false);
    }
  });

  test("the Aegis still takes ordinary damage from the very attack whose status rider it shrugged off — an immunity to two statuses is not a shield", () => {
    const state = arenaOf(pilot("A", { weapons: [APOC_RAIL], resources: { apocalypse_die: 2 } }), spawnRealAegis("aegis"));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "aegis" }, weapon: APOC_RAIL.id, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 1, 1, 1])), actorId: "authority", effects: { interactive: false, overlay } }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.aegis!.current.hp).toBeLessThan(state.combatants.aegis!.current.hp);
  });

  test("the discriminating negative — a bystander sharing the arena is not immune to either status", () => {
    const state = arenaOf(pilot("bystander"), spawnRealAegis("aegis"));
    expect(statusBlockedByImmunity({ state, targetId: "bystander", name: "Impaired", overlay })).toBe(false);
    expect(statusBlockedByImmunity({ state, targetId: "bystander", name: "Slowed", overlay })).toBe(false);
  });

  test("control: with THIS entry out of the overlay, the same real Aegis is immune to neither status (the block is not free-floating engine behavior)", () => {
    const state = arenaOf(spawnRealAegis("aegis"));
    expect(statusBlockedByImmunity({ state, targetId: "aegis", name: "Impaired", overlay: withoutRegen })).toBe(false);
    expect(statusBlockedByImmunity({ state, targetId: "aegis", name: "Slowed", overlay: withoutRegen })).toBe(false);
  });

  // ── the no-crit half: NOT authored, because it is NOT satisfied ─────────────────────
  //
  // The entry raises `suppressCrit` as a demand instead of authoring a clause. These two
  // arms are that demand's evidence: `base.noCrits` is an ATTACKER-side flag (`resolve/toHit.ts`
  // passes `noCrits: attacker.base.noCrits` to `rollToHit`, which uses it as
  // `isCrit = isHit && total >= 20 && !noCrits`), encoding RAW p.281's "NPCs can't PERFORM
  // critical hits" — a different clause from "can't be critically hit", which has no seam.

  test("THE UNMECHANIZED HALF — a real attack CRITICALLY HITS the real spawned Aegis, even though its own base.noCrits is true", () => {
    const aegis = spawnRealAegis("aegis");
    expect(aegis.base.noCrits).toBe(true); // the flag that looks like it covers this clause…
    const state = arenaOf(pilot("A"), aegis);
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "aegis" }, weapon: TEST_RIFLE.id, accuracy: 0 };
    // d20=20 -> total 22 >= evasion 7 AND >= 20; the ATTACKER is a mech with no noCrits flag.
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([20, 4, 6])), actorId: "authority", effects: { interactive: false, overlay } }));
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
    expect(toHit?.result).toBe("crit"); // …does not stop it. RAW p.287 says this crit should not exist.
  });

  test("the same flag working in its REAL direction — the Aegis's own natural-20 attack resolves as a plain hit, never a crit (RAW p.281)", () => {
    const aegis = spawnRealAegis("aegis");
    const state = arenaOf(pilot("A"), aegis);
    const laser = weaponInstanceKey(aegis.base.weapons!.find((w) => w.id === "npcf_light_laser_aegis")!);
    const intent: RequestAttack = { type: "request_attack", attacker: "aegis", target: { kind: "unit", id: "A" }, weapon: laser, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([20, 3, 3, 3, 3])), actorId: "authority", effects: { interactive: false, overlay } }));
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
    expect(toHit?.total).toBeGreaterThanOrEqual(20);
    expect(toHit?.result).toBe("hit");
  });
});
