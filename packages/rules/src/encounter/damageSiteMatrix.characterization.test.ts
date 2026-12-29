/**
 * **CHARACTERIZATION — the damage-site matrix** (`event-engine-baseline` 2.2). Each production
 * damage site is driven against one target in five conditions, and the cell pins what the engine
 * does today: the target's HP, structure and Overshield after the steps apply, and the op sequence of
 * the steps. Since `event-engine-damage` 1.5 every site that raises the damage packet records a
 * `damage` witness for its taker (BC-070), so its op list carries one. These are the tests
 * `event-engine-damage` is judged against when it unifies the sites
 * into one pipeline. A cell that disagrees with RAW is a ledger entry in the workspace's
 * `projects/event-engine/behaviour-changes.md`, named in {@link KNOWN}; when the owning child flips
 * it, update the cell and cite the id. Every other cell must not move.
 *
 * The target `T` is a mech with 20 HP (40 when Exposed), 4 structure and no armor, in one of these conditions:
 *   - `plain`: nothing.
 *   - `armored`: Armor 2.
 *   - `resistant`: a status granting Resistance to all damage.
 *   - `overshielded`: Overshield 5.
 *   - `exposed`: Exposed, with 40 HP so a doubled hit stays clear of 0 HP (`event-engine-damage` 1.4
 *     for the non-attack sites, 3.2 for the attack sites).
 *   - `braced`: it answers the attack's Brace offer with `brace`. Attack sites only; a non-attack
 *     site has no Brace window, so the cell is absent.
 *
 * Sites that are not here, and why: a protector's split or redirected share and Monstrosity
 * Dismemberment need fixtures this file does not build (`coverage.md` lists them as gaps); Sniper's
 * Mark substitutes structure damage and never reaches HP mitigation. The GM damage site is here; it
 * routes through the same `routeFinalDamage` as the attack hit.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  customTerrainCell,
  emptyEncounter,
  hexCell,
  OVERSHIELD_RESOURCE,
  squareCell,
  TERRAFORMING_STATUS,
  type Cell,
  type Combatant,
  type EncounterState,
  type ResolvedStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { bulldozeSweep } from "./bulldoze";
import { SEED_OVERLAY, type LoadedOverlay, type OverlayEntry } from "./effects";
import { interpretEffect } from "./effects/interpret";
import { jockeyAttachSteps } from "./jockey";
import { resolveMeltdownBlast } from "./meltdown";
import { resolveMineDetonation } from "./mine";
import { refereeGmDamage } from "./referee/refereeGmDamage";
import { refereeIdentityAction } from "./referee/refereeIdentityAction";
import { diceInputSource, resolve } from "./resolve";
import { resolveBurnTick } from "./resolve/burn";
import { resolveDangerousTerrainCheck } from "./resolve/dangerousTerrain";
import { spawnMine } from "./spawn";
import { MELTDOWN_RESOURCE } from "./tables";

type Condition = "plain" | "armored" | "resistant" | "overshielded" | "exposed" | "braced";
const NON_ATTACK: readonly Condition[] = ["plain", "armored", "resistant", "overshielded", "exposed"];
const ATTACK: readonly Condition[] = ["plain", "armored", "resistant", "overshielded", "exposed", "braced"];

const RESIST: OverlayEntry = { id: "Matrix Resist All", effects: [{ kind: "modifier", mod: { resistance: "all" } }] };
const RIDER: OverlayEntry = { id: "t_matrix_rider", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target" }] }] };
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [RESIST.id]: RESIST, [RIDER.id]: RIDER };

/** The target in `cond`. `braced` is a plain target; the Brace is its answer, not its state. */
function target(cond: Condition, over: { pos?: Cell; base?: Partial<Combatant["base"]>; current?: Partial<Combatant["current"]> } = {}): Combatant {
  return {
    id: "T",
    kind: "mech",
    name: "T",
    ...(over.pos !== undefined ? { pos: over.pos } : {}),
    base: { maxHp: cond === "exposed" ? 40 : 20, maxHeat: 6, armor: cond === "armored" ? 2 : 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, maxStructure: 4, maxStress: 4, allegiance: "npc", engineering: 0, agility: 0, ...over.base },
    current: { hp: cond === "exposed" ? 40 : 20, heat: 0, structure: 4, stress: 4, ...(cond === "overshielded" ? { resources: { [OVERSHIELD_RESOURCE]: 5 } } : {}), ...over.current },
    statuses: cond === "resistant" ? [{ name: RESIST.id, expiry: { kind: "until_removed" } }] : cond === "exposed" ? [{ name: "Exposed", expiry: { kind: "until_removed" } }] : [],
  };
}

function arena(grid: "2d-hex" | "2d-square", cs: Combatant[]): EncounterState {
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", grid), mapRadius: 20 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

type Outcome = { hp: number; structure: number; shield: number; ops: string[] };

function cellOf(after: EncounterState, steps: readonly ResolvedStep[]): Outcome {
  const t = after.combatants["T"]!;
  return {
    hp: t.current.hp,
    structure: t.current.structure ?? 0,
    shield: t.current.resources?.[OVERSHIELD_RESOURCE] ?? 0,
    ops: steps.filter((s) => "target" in s && s.target === "T").map((s) => s.op),
  };
}

function applied(state: EncounterState, steps: readonly ResolvedStep[]): Outcome {
  return cellOf(applyResolved(state, [...steps]), steps);
}

const KINETIC_2D6: WeaponProfile = { id: "w", name: "w", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

function attacker(weapon: WeaponProfile, effects: string[] = []): Combatant {
  return {
    id: "A",
    kind: "mech",
    name: "A",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [weapon], ...(effects.length > 0 ? { pilotEffectIds: effects } : {}) },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** `A` attacks `T` mid-turn (so the Brace window opens), answering the offer by condition. */
function attack(cond: Condition, args: { weapon: WeaponProfile; dice: number[]; effects?: string[] }): Outcome {
  let s = arena("2d-hex", [attacker(args.weapon, args.effects), target(cond)]);
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  const r = resolve({
    state: s,
    intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "T" }, accuracy: 0, choices: { "brace:T": cond === "braced" ? "brace" : "decline" } },
    input: diceInputSource(scriptedDiceSource(args.dice)),
    effects: { overlay: OVERLAY },
  });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return applied(s, r.steps);
}

/** Every site: a name, the conditions it takes, and a driver from condition to cell. */
const SITES: readonly { site: string; conds: readonly Condition[]; run: (cond: Condition) => Outcome }[] = [
  // d20 8 hits evasion 8; 2d6 = 3 + 3 = 6 kinetic.
  { site: "attack hit (6 kinetic)", conds: ATTACK, run: (c) => attack(c, { weapon: KINETIC_2D6, dice: [8, 3, 3] }) },
  // d20 1 misses; Reliable 3 deals its floor.
  { site: "Reliable floor on a miss (3 kinetic)", conds: ATTACK, run: (c) => attack(c, { weapon: { ...KINETIC_2D6, reliable: 3 }, dice: [1, 3, 3] }) },
  // The hit's 6 kinetic plus an on-hit 5 explosive `extra_damage`.
  { site: "attack hit + on-hit extra_damage rider (6 kinetic + 5 explosive)", conds: ATTACK, run: (c) => attack(c, { weapon: KINETIC_2D6, dice: [8, 3, 3], effects: [RIDER.id] }) },
  {
    site: "GM damage (6 kinetic)",
    conds: NON_ATTACK,
    run: (c) => {
      const s = arena("2d-hex", [target(c)]);
      const plan = refereeGmDamage(s, { type: "request_gm_damage", target: "T", amount: 6, damageType: "kinetic" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY });
      return cellOf(plan.finalState, plan.entries.flatMap((e) => ("steps" in e.command ? (e.command.steps as ResolvedStep[]) : [])));
    },
  },
  {
    site: "burn tick, failed check (6 burn marked)",
    conds: NON_ATTACK,
    run: (c) => {
      const s = arena("2d-hex", [target(c, { current: { burn: 6 } })]);
      const r = resolveBurnTick({ state: s, combatantId: "T", input: diceInputSource(scriptedDiceSource([1])), overlay: OVERLAY })!;
      return applied(s, r.command.steps);
    },
  },
  {
    site: "dangerous terrain, failed check (5 kinetic)",
    conds: NON_ATTACK,
    run: (c) => {
      let s = arena("2d-hex", [target(c, { pos: hexCell(0, 0, 0) })]);
      s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: hexCell(0, 0, 0), terrain: customTerrainCell({ dangerous: true }) })).state;
      s = { ...s, activation: { ...s.activation, round: 1 } };
      const r = resolveDangerousTerrainCheck({ state: s, combatantId: "T", input: diceInputSource(scriptedDiceSource([1])), overlay: OVERLAY })!;
      return applied(s, r.command.steps);
    },
  },
  {
    site: "mine detonation (10 kinetic)",
    conds: NON_ATTACK,
    run: (c) => {
      const m = unwrap(spawnMine({ combatantId: "mine1", name: "mine1", burstRadius: 2, damage: 10, damageType: "kinetic", deployedBy: "deployer" }));
      const s = arena("2d-hex", [{ ...m, pos: hexCell(0, 0, 0), mineProfile: { ...m.mineProfile!, armed: true } }, target(c, { pos: hexCell(1, 0, -1) })]);
      return applied(s, resolveMineDetonation({ state: s, mineId: "mine1", dice: scriptedDiceSource([]), overlay: OVERLAY }).steps);
    },
  },
  {
    site: "bulldoze run-over (2d6 = 9 kinetic)",
    conds: NON_ATTACK,
    run: (c) => {
      const rig: Combatant = {
        id: "rig",
        kind: "mech",
        name: "rig",
        pos: squareCell(6, 0),
        base: { maxHp: 60, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 12, size: 4, allegiance: "pc" },
        current: { hp: 60, heat: 0 },
        statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }],
      };
      const s = arena("2d-square", [rig, target(c, { pos: squareCell(2, 1) })]);
      const path = [0, 1, 2, 3, 4, 5, 6].map((x) => squareCell(x, 0));
      return applied(s, bulldozeSweep({ state: s, moverId: "rig", path, dice: scriptedDiceSource([4, 5]), overlay: OVERLAY })!.steps);
    },
  },
  {
    site: "meltdown blast, failed save (4d6 = 12 explosive)",
    conds: NON_ATTACK,
    run: (c) => {
      const melting: Combatant = { ...target("plain", { pos: hexCell(0, 0, 0), base: { allegiance: "pc" } }), id: "M", name: "M", current: { hp: 20, heat: 0, structure: 4, stress: 4, resources: { [MELTDOWN_RESOURCE]: 0 } } };
      const s = arena("2d-hex", [melting, target(c, { pos: hexCell(2, 0, -2) })]);
      return applied(s, resolveMeltdownBlast({ state: s, combatantId: "M", dice: scriptedDiceSource([1, 3, 3, 3, 3]), overlay: OVERLAY }).steps);
    },
  },
  {
    site: "Jockey Menu Damage (4 kinetic)",
    conds: NON_ATTACK,
    run: (c) => {
      const rider: Combatant = {
        id: "rider",
        kind: "pilot",
        name: "rider",
        pos: squareCell(0, 0),
        base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, hull: 3, allegiance: "pc" },
        current: { hp: 7, heat: 0, structure: 0, stress: 0 },
        statuses: [],
      };
      let s = arena("2d-square", [rider, target(c, { pos: squareCell(1, 0) })]);
      s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: "gm", steps: jockeyAttachSteps(s, "rider", "T"), kind: "jockey" })).state;
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "rider" })).state;
      const plan = refereeIdentityAction(s, { type: "request_jockey_menu", actor: "rider", choice: "damage" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY });
      return cellOf(plan.finalState, plan.entries.flatMap((e) => ("steps" in e.command ? (e.command.steps as ResolvedStep[]) : e.command.type === "batch" ? e.command.commands.flatMap((x) => ("steps" in x ? (x.steps as ResolvedStep[]) : [])) : [])));
    },
  },
  {
    site: "the `damage` atom (6 kinetic)",
    conds: NON_ATTACK,
    run: (c) => {
      const s = arena("2d-hex", [attacker(KINETIC_2D6), target(c)]);
      return applied(s, interpretEffect([{ op: "damage", amount: 6, dtype: "kinetic", target: "target" }], { state: s, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY }).steps);
    },
  },
  {
    site: "an `extra_damage` rider outside an attack (5 explosive)",
    conds: NON_ATTACK,
    run: (c) => {
      const s = arena("2d-hex", [attacker(KINETIC_2D6), target(c)]);
      return applied(s, interpretEffect([{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target" }], { state: s, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY }).steps);
    },
  },
  {
    site: "heat-as-energy (4 heat into a target with no heat track)",
    conds: NON_ATTACK,
    run: (c) => {
      const s = arena("2d-hex", [attacker(KINETIC_2D6), target(c, { base: { maxHeat: undefined, maxStress: undefined } })]);
      return applied(s, interpretEffect([{ op: "add_heat", amount: 4, target: "target" }], { state: s, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY }).steps);
    },
  },
];

/**
 * Today's cell for every site and condition. Each was checked by hand against the damage arithmetic
 * (armor once per source, Resistance halving after armor and rounding up, Overshield before HP),
 * so a value here that RAW disagrees with is listed in {@link KNOWN}, not hidden.
 */
const EXPECTED: Record<string, Partial<Record<Condition, Outcome>>> = {
  "attack hit (6 kinetic)": {
    plain: { hp: 14, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta"] },
    armored: { hp: 16, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta"] },
    resistant: { hp: 17, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta"] },
    overshielded: { hp: 19, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "resource_delta",  "hp_delta"] },
    exposed: { hp: 28, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta"] },
    braced: { hp: 17, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta",  "status_add"] },
  },
  "Reliable floor on a miss (3 kinetic)": {
    plain: { hp: 17, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta"] },
    armored: { hp: 19, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta"] },
    resistant: { hp: 18, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta"] },
    overshielded: { hp: 20, structure: 4, shield: 2, ops: ["to_hit",  "damage",  "resource_delta"] },
    exposed: { hp: 34, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta"] },
    braced: { hp: 17, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta"] },
  },
  "attack hit + on-hit extra_damage rider (6 kinetic + 5 explosive)": {
    plain: { hp: 9, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta",  "damage",  "hp_delta"] },
    armored: { hp: 11, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta",  "damage",  "hp_delta"] },
    resistant: { hp: 14, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta",  "damage",  "hp_delta"] },
    overshielded: { hp: 14, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "resource_delta",  "hp_delta",  "damage",  "hp_delta"] },
    // BC-069, fixed by event-engine-damage 3.2: the rider doubles with the hit, 12 + 10.
    exposed: { hp: 18, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta",  "damage",  "hp_delta"] },
    braced: { hp: 14, structure: 4, shield: 0, ops: ["to_hit",  "damage",  "hp_delta",  "status_add",  "damage",  "hp_delta"] },
  },
  "GM damage (6 kinetic)": {
    plain: { hp: 14, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    armored: { hp: 16, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    resistant: { hp: 17, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    overshielded: { hp: 19, structure: 4, shield: 0, ops: ["damage",  "resource_delta",  "hp_delta"] },
    // BC-069, fixed by event-engine-damage 2.3: GM damage is a damage packet, so Exposed doubles it to 12.
    exposed: { hp: 28, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
  },
  "burn tick, failed check (6 burn marked)": {
    plain: { hp: 14, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    armored: { hp: 14, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    resistant: { hp: 17, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    overshielded: { hp: 19, structure: 4, shield: 0, ops: ["damage",  "resource_delta",  "hp_delta"] },
    exposed: { hp: 34, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
  },
  "dangerous terrain, failed check (5 kinetic)": {
    plain: { hp: 15, structure: 4, shield: 0, ops: ["resource_set",  "damage",  "hp_delta"] },
    armored: { hp: 17, structure: 4, shield: 0, ops: ["resource_set",  "damage",  "hp_delta"] },
    resistant: { hp: 17, structure: 4, shield: 0, ops: ["resource_set",  "damage",  "hp_delta"] },
    // BC-003, fixed by event-engine-damage 1.2: the shield absorbs all 5.
    overshielded: { hp: 20, structure: 4, shield: 0, ops: ["resource_set",  "damage",  "resource_delta"] },
    // BC-068, fixed by event-engine-damage 1.2: Exposed doubles it to 10.
    exposed: { hp: 30, structure: 4, shield: 0, ops: ["resource_set",  "damage",  "hp_delta"] },
  },
  "mine detonation (10 kinetic)": {
    plain: { hp: 10, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    armored: { hp: 12, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    resistant: { hp: 15, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    // BC-001, fixed by event-engine-damage 1.2: the shield absorbs 5, HP takes 5.
    overshielded: { hp: 15, structure: 4, shield: 0, ops: ["damage",  "resource_delta",  "hp_delta"] },
    // BC-068: doubled to 20.
    exposed: { hp: 20, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
  },
  "bulldoze run-over (2d6 = 9 kinetic)": {
    plain: { hp: 11, structure: 4, shield: 0, ops: ["damage",  "hp_delta",  "forced_move"] },
    armored: { hp: 13, structure: 4, shield: 0, ops: ["damage",  "hp_delta",  "forced_move"] },
    resistant: { hp: 15, structure: 4, shield: 0, ops: ["damage",  "hp_delta",  "forced_move"] },
    // BC-002, fixed by event-engine-damage 1.2: the shield absorbs 5, HP takes 4.
    overshielded: { hp: 16, structure: 4, shield: 0, ops: ["damage",  "resource_delta",  "hp_delta",  "forced_move"] },
    // BC-068: doubled to 18.
    exposed: { hp: 22, structure: 4, shield: 0, ops: ["damage",  "hp_delta",  "forced_move"] },
  },
  "meltdown blast, failed save (4d6 = 12 explosive)": {
    plain: { hp: 8, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    armored: { hp: 10, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    resistant: { hp: 14, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    // BC-004, fixed by event-engine-damage 1.2: the shield absorbs 5, HP takes 7.
    overshielded: { hp: 13, structure: 4, shield: 0, ops: ["damage",  "resource_delta",  "hp_delta"] },
    // BC-068: doubled to 24.
    exposed: { hp: 16, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
  },
  "Jockey Menu Damage (4 kinetic)": {
    plain: { hp: 16, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    armored: { hp: 18, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    resistant: { hp: 18, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    // BC-005, fixed by event-engine-damage 1.2: the shield absorbs all 4.
    overshielded: { hp: 20, structure: 4, shield: 1, ops: ["damage",  "resource_delta"] },
    // BC-068: doubled to 8.
    exposed: { hp: 32, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
  },
  "the `damage` atom (6 kinetic)": {
    plain: { hp: 14, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    armored: { hp: 16, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    resistant: { hp: 17, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
// BC-006, fixed by event-engine-damage 1.3: the shield absorbs 5, HP takes 1.
    overshielded: { hp: 19, structure: 4, shield: 0, ops: ["damage",  "resource_delta",  "hp_delta"] },
// BC-068: doubled to 12.
    exposed: { hp: 28, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
  },
  "an `extra_damage` rider outside an attack (5 explosive)": {
    plain: { hp: 15, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    // BC-019, fixed by rider-fix: standalone damage pays Armor 2.
    armored: { hp: 17, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    resistant: { hp: 17, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    // BC-007, fixed by rider-fix (BC-016): the shield absorbs all 5.
    overshielded: { hp: 20, structure: 4, shield: 0, ops: ["damage",  "resource_delta"] },
    // BC-069, fixed by event-engine-damage 3.2: doubled to 10.
    exposed: { hp: 30, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
  },
  "heat-as-energy (4 heat into a target with no heat track)": {
    plain: { hp: 16, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
    armored: { hp: 18, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
// BC-009, fixed by event-engine-damage 1.3: energy Resistance halves it to 2.
    resistant: { hp: 18, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
// BC-008, fixed by event-engine-damage 1.3: the shield absorbs all 4.
    overshielded: { hp: 20, structure: 4, shield: 1, ops: ["damage",  "resource_delta"] },
// BC-068: energy, so doubled to 8.
    exposed: { hp: 32, structure: 4, shield: 0, ops: ["damage",  "hp_delta"] },
  },
};

/**
 * The cells RAW disagrees with today, by ledger id (`projects/event-engine/behaviour-changes.md`).
 * Every other cell matches RAW and must not move when the sites are unified.
 */
const KNOWN: Record<string, Partial<Record<Condition, string>>> = {};

describe("CHARACTERIZATION: the damage-site matrix (event-engine-baseline 2.2)", () => {
  for (const { site, conds, run } of SITES) {
    for (const cond of conds) {
      const known = KNOWN[site]?.[cond];
      test(`${site} × ${cond}${known !== undefined ? ` (today's behaviour; RAW differs, ${known})` : ""}`, () => {
        expect(run(cond)).toEqual(EXPECTED[site]![cond]!);
      });
    }
  }

  test("the matrix covers every site and condition it declares, and nothing else", () => {
    expect(Object.keys(EXPECTED)).toEqual(SITES.map((s) => s.site));
    for (const { site, conds } of SITES) expect(Object.keys(EXPECTED[site]!)).toEqual([...conds]);
  });
});
