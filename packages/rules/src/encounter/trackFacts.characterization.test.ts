/**
 * **CHARACTERIZATION — the track-fact matrix** (`event-engine-cascades` 1.1). Each producer of a
 * track fact is driven through the referee entry point the table reaches it by, against combatants
 * that all carry four probe clauses:
 *   - `probe_structure` on `track_damage { track: "structure" }`;
 *   - `probe_stress` on `track_damage { track: "stress" }`;
 *   - `probe_cleared` on `heat { cleared: true }`;
 *   - `probe_destruction` on `destruction`.
 * Each probe adds 1 to a resource named for itself on its carrier. The cell pins which probes fired,
 * on whom, in plan order, and the plan's entry order (`apply_resolved` entries by `kind`, batches by
 * their inner commands).
 *
 * Today the one fire site is the referee's track observer (`referee/trackObserver.ts`), which diffs
 * the plan's final state against its starting state. Two Befores ride on that:
 *   - heat an overheat clears and then partly re-takes reads as Stress taken, never as heat cleared
 *     (every overheat cell fires `probe_stress` alone);
 *   - `destruction` never fires (no `probe_destruction` in any cell, the destroyed ones included).
 * And Shut Down goes through `refereeSelfAction`, which has no observer, so its cleared heat fires
 * nothing.
 *
 * `event-engine-cascades` raises the track events and retires the observer. Every cell here stays
 * the same or flips with a ruled ledger entry in the workspace's
 * `projects/event-engine/behaviour-changes.md` (R2, R4, R7, R8, R10 are the planned ones).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  customTerrainCell,
  emptyEncounter,
  squareCell,
  TERRAFORMING_STATUS,
  type Combatant,
  type EncounterCommand,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type EffectAtom, type LoadedOverlay, type OverlayEntry } from "./effects";
import { jockeyAttachSteps } from "./jockey";
import { refereeDeployAction } from "./referee/refereeDeployAction";
import { refereeEndTurn } from "./referee/refereeEndTurn";
import { refereeGmDamage } from "./referee/refereeGmDamage";
import { refereeIdentityAction } from "./referee/refereeIdentityAction";
import { refereeIntent } from "./referee/refereeIntent";
import { refereeMove } from "./referee/refereeMove";
import { refereeSelfAction } from "./referee/refereeSelfAction";
import type { RefereePlan } from "./referee/types";
import { spawnMine } from "./spawn";
import { MELTDOWN_RESOURCE } from "./tables";

/** A probe: on its fact, 1 more of the resource named for it, on its carrier. */
const bump = (id: string): EffectAtom[] => [{ op: "add_resource", key: id, delta: 1, target: "self" }];
const PROBE_ENTRIES: OverlayEntry[] = [
  { id: "probe_structure", effects: [{ kind: "triggered", on: "track_damage", match: { family: "track_damage", track: "structure" }, effect: bump("probe_structure") }] },
  { id: "probe_stress", effects: [{ kind: "triggered", on: "track_damage", match: { family: "track_damage", track: "stress" }, effect: bump("probe_stress") }] },
  { id: "probe_cleared", effects: [{ kind: "triggered", on: "heat", match: { family: "heat", cleared: true }, effect: bump("probe_cleared") }] },
  { id: "probe_destruction", effects: [{ kind: "triggered", on: "destruction", match: { family: "destruction" }, effect: bump("probe_destruction") }] },
];

const RIDER: OverlayEntry = { id: "tf_rider", effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target" }] }] };
const MARK: OverlayEntry = { id: "tf_mark", effects: [{ kind: "modifier", mod: { substituteStructureDamage: true } }] };
const action = (id: string, effect: EffectAtom[]): OverlayEntry => ({ id, effects: [{ kind: "action", activation: "quick", effect }] });
const DAMAGE_SELF = action("tf_damage_self", [{ op: "damage", amount: 6, dtype: "kinetic", target: "self" }]);
const HEAT_SELF = action("tf_heat_self", [{ op: "add_heat", amount: 2, target: "self" }]);
const COOL_SELF = action("tf_cool_self", [{ op: "add_heat", amount: -3, target: "self" }]);

const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  ...Object.fromEntries(PROBE_ENTRIES.map((e) => [e.id, e])),
  [RIDER.id]: RIDER,
  [MARK.id]: MARK,
  [DAMAGE_SELF.id]: DAMAGE_SELF,
  [HEAT_SELF.id]: HEAT_SELF,
  [COOL_SELF.id]: COOL_SELF,
};

const GUN: WeaponProfile = { id: "w_gun", name: "gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] };

type UnitOver = { x: number; y?: number; base?: Partial<Combatant["base"]>; current?: Partial<Combatant["current"]>; statuses?: string[]; effects?: string[]; systems?: string[] };

/** A probe-carrying mech: 20 HP, 4 Structure, 4 Stress, Heat Cap 6. */
function unit(id: string, over: UnitOver): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: squareCell(over.x, over.y ?? 0),
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, attackBonus: 0, maxStructure: 4, maxStress: 4,
      engineering: 0, agility: 0, hull: 0, systems: 0, destructionOutcome: "wreck", allegiance: id === "A" ? "pc" : "npc", weapons: [GUN],
      pilotEffectIds: [...PROBE_ENTRIES.map((e) => e.id), ...(over.effects ?? [])],
      ...(over.systems !== undefined ? { equippedSystems: over.systems.map((s, i) => ({ id: s, instanceId: `system:${i}`, name: s })) } : {}),
      ...over.base,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, ...over.current },
    statuses: (over.statuses ?? []).map((name) => ({ name, expiry: { kind: "until_removed" } })),
  };
}

function arena(cs: Combatant[], active?: string): EncounterState {
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 20 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = { ...s, activation: { ...s.activation, round: 1 } };
  return active === undefined ? s : unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: active })).state;
}

type Cell = { fires: string[]; entries: string[] };

const label = (c: EncounterCommand): string => (c.type === "apply_resolved" ? `apply_resolved:${c.kind ?? ""}` : c.type === "batch" ? `batch[${c.commands.map(label).join(", ")}]` : c.type);
function probeFires(c: EncounterCommand): string[] {
  if (c.type === "batch") return c.commands.flatMap(probeFires);
  if (c.type !== "apply_resolved") return [];
  return c.steps.flatMap((s) => (s.op === "resource_delta" && s.key.startsWith("probe_") ? [`${s.target}:${s.key}`] : []));
}
function cellOf(plan: RefereePlan): Cell {
  if (plan.rejection !== undefined) throw new Error(`rejected: ${plan.rejection.message}`);
  if (plan.needsDecision !== undefined) throw new Error(`halted: ${plan.needsDecision.promptId}`);
  return { fires: plan.entries.flatMap((e) => probeFires(e.command)), entries: plan.entries.map((e) => label(e.command)) };
}

const ctx = (dice: number[]) => ({ actorId: "gm", dice: scriptedDiceSource(dice), overlay: OVERLAY, checkpointConsumers: [] });

function attack(state: EncounterState, dice: number[], target = "T"): RefereePlan {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: target }, weapon: GUN.id, accuracy: 0, choices: { [`brace:${target}`]: "decline" } };
  return refereeIntent(state, intent, ctx(dice));
}
const activate = (state: EncounterState, system: string, dice: number[] = []) => refereeIntent(state, { type: "request_activate", actor: "A", action: `${system}:0` }, ctx(dice));
const gmDamage = (state: EncounterState, hit: { amount: number; damageType: "kinetic" | "heat" }, dice: number[]) => refereeGmDamage(state, { type: "request_gm_damage", target: "T", ...hit }, ctx(dice));
const endTurn = (state: EncounterState, who: string, dice: number[]) => refereeEndTurn(state, { type: "request_end_turn", combatantId: who }, ctx(dice));

/** `rider` jockeying `T` on its own turn. */
function jockeyed(t: Combatant): EncounterState {
  const rider: Combatant = { ...unit("rider", { x: 0 }), kind: "pilot", base: { ...unit("rider", { x: 0 }).base, maxHp: 7, size: 0.5, maxHeat: undefined, maxStructure: undefined, maxStress: undefined, allegiance: "pc" }, current: { hp: 7 } };
  let s = arena([rider, t]);
  s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: "gm", steps: jockeyAttachSteps(s, "rider", "T"), kind: "jockey" })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "rider" })).state;
}
const jockeyMenu = (state: EncounterState, choice: "damage" | "shred", dice: number[] = []) => refereeIdentityAction(state, { type: "request_jockey_menu", actor: "rider", choice }, ctx(dice));

/** T at 3 HP: any hit of 3 or more takes a Structure. */
const LOW = { current: { hp: 3 } };
/** T at 3 HP and its last Structure: a hit of 3 or more destroys it. */
const LAST = { current: { hp: 3, structure: 1 } };

/** The side whose turn opens the round, for a combatant that ends its own turn. */
const PC = { allegiance: "pc" } as const;

/** Every producer: a name and its driver. The dice are in draw order. */
const CELLS: readonly { cell: string; run: () => RefereePlan }[] = [
  // d20 10 hits; 1d6 = 4; the structure check rolls 6 (Glancing Blow).
  { cell: "attack hit × structure", run: () => attack(arena([unit("A", { x: 0 }), unit("T", { x: 3, ...LOW })], "A"), [10, 4, 6]) },
  { cell: "attack hit × destroyed", run: () => attack(arena([unit("A", { x: 0 }), unit("T", { x: 3, ...LAST })], "A"), [10, 4, 6, 6, 6, 6]) },
  // The 1d6 = 1 leaves T at 2 HP; the 5 explosive rider takes the Structure.
  { cell: "on-hit rider × structure", run: () => attack(arena([unit("A", { x: 0, effects: [RIDER.id] }), unit("T", { x: 3, ...LOW })], "A"), [10, 1, 6]) },
  { cell: "GM damage × structure", run: () => gmDamage(arena([unit("T", { x: 3, ...LOW })]), { amount: 6, damageType: "kinetic" }, [6]) },
  { cell: "GM damage × destroyed", run: () => gmDamage(arena([unit("T", { x: 3, ...LAST })]), { amount: 6, damageType: "kinetic" }, [6, 6, 6, 6]) },
  // Heat Cap 6 at 6: 1 heat overheats; the check rolls 6 (Emergency Shunt).
  { cell: "GM heat × stress", run: () => gmDamage(arena([unit("T", { x: 3, current: { heat: 6 } })]), { amount: 1, damageType: "heat" }, [6]) },
  // The no-heat-track target takes the heat as energy.
  { cell: "heat-as-energy × structure", run: () => gmDamage(arena([unit("T", { x: 3, base: { maxHeat: undefined, maxStress: undefined }, current: { hp: 3, heat: undefined, stress: undefined } })]), { amount: 6, damageType: "heat" }, [6]) },
  // T ends its turn burning 6: the ENGINEERING check fails on a 1, the 6 burn lands, the structure check rolls 6.
  { cell: "burn tick × structure", run: () => endTurn(arena([unit("T", { x: 3, base: PC, current: { hp: 3, burn: 6 } })], "T"), "T", [1, 6]) },
  {
    cell: "dangerous terrain × structure",
    run: () => {
      let s = arena([unit("T", { x: 3, base: PC, ...LOW })], "T");
      s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: squareCell(3, 0), terrain: customTerrainCell({ dangerous: true }) })).state;
      return endTurn(s, "T", [1, 6]);
    },
  },
  {
    cell: "mine detonation × structure",
    run: () => {
      const m = unwrap(spawnMine({ combatantId: "mine1", name: "mine1", burstRadius: 2, damage: 10, damageType: "kinetic", deployedBy: "A" }));
      const mine: Combatant = { ...m, pos: squareCell(3, 1), mineProfile: { ...m.mineProfile!, armed: true } };
      return refereeDeployAction(arena([unit("A", { x: 0 }), mine, unit("T", { x: 3, ...LOW })], "A"), { type: "request_detonate_mine", actor: "A", target: "mine1" }, ctx([6]));
    },
  },
  {
    cell: "bulldoze run-over × structure",
    run: () => {
      const rig: Combatant = { ...unit("A", { x: 0 }), base: { ...unit("A", { x: 0 }).base, size: 2, speed: 12 }, statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }] };
      const s = arena([rig, unit("T", { x: 3, ...LOW })], "A");
      const path = [0, 1, 2, 3, 4, 5, 6].map((x) => squareCell(x, 0));
      return refereeMove(s, { type: "request_move", combatantId: "A", to: squareCell(6, 0), path }, ctx([4, 5, 6]));
    },
  },
  // M melts down at the end of its turn; T, 2 away, fails the AGILITY save (1) and takes 4d6 = 12.
  { cell: "meltdown blast × structure and destroyed", run: () => endTurn(arena([unit("M", { x: 0, base: PC, current: { resources: { [MELTDOWN_RESOURCE]: 0 } } }), unit("T", { x: 2, ...LOW })], "M"), "M", [1, 3, 3, 3, 3, 6]) },
  { cell: "Jockey damage × structure", run: () => jockeyMenu(jockeyed(unit("T", { x: 1, ...LOW })), "damage", [6]) },
  // A hits itself with its own system's `damage` atom.
  { cell: "the damage atom × structure", run: () => activate(arena([unit("A", { x: 0, ...LOW, systems: [DAMAGE_SELF.id] })], "A"), DAMAGE_SELF.id, [6]) },
  // A's gun has Heat 2 (self) and A sits at its cap.
  { cell: "attack self-heat × stress", run: () => attack(arena([unit("A", { x: 0, current: { heat: 6 }, base: { weapons: [{ ...GUN, selfHeat: 2 }] } }), unit("T", { x: 3 })], "A"), [10, 4, 6]) },
  { cell: "Overcharge × stress", run: () => refereeIntent(arena([unit("A", { x: 0, current: { heat: 6 } })], "A"), { type: "request_overcharge", actor: "A" }, ctx([6])) },
  { cell: "add_heat × stress", run: () => activate(arena([unit("A", { x: 0, current: { heat: 6 }, systems: [HEAT_SELF.id] })], "A"), HEAT_SELF.id, [6]) },
  { cell: "Shred × stress", run: () => jockeyMenu(jockeyed(unit("T", { x: 1, current: { heat: 6 } })), "shred", [6]) },
  { cell: "Stabilize (cool) × cleared", run: () => refereeIntent(arena([unit("A", { x: 0, current: { heat: 3 } })], "A"), { type: "request_stabilize", actor: "A", primary: "cool" }, ctx([])) },
  { cell: "Shut Down × cleared", run: () => refereeSelfAction(arena([unit("A", { x: 0, current: { heat: 3 } })], "A"), { type: "request_shutdown", actor: "A" }, { actorId: "gm" }) },
  { cell: "cooling add_heat × cleared", run: () => activate(arena([unit("A", { x: 0, current: { heat: 3 }, systems: [COOL_SELF.id] })], "A"), COOL_SELF.id) },
  // Sniper's Mark: the hit draws no damage die; the 6 is the structure check.
  { cell: "Sniper's Mark × structure", run: () => attack(arena([unit("A", { x: 0 }), unit("T", { x: 3, statuses: [MARK.id] })], "A"), [10, 6]) },
];

/** Today's cell for every producer. */
const EXPECTED: Record<string, Cell> = {
  "attack hit \u00d7 structure": { fires: ["T:probe_structure"], entries: ["batch[apply_resolved:attack, spend_action]", "apply_resolved:track_damage_trigger"] },
  "attack hit \u00d7 destroyed": { fires: ["T:probe_structure"], entries: ["batch[apply_resolved:attack, spend_action]", "batch[apply_resolved:wreck_unplace, add_combatant]", "apply_resolved:track_damage_trigger"] },
  "on-hit rider \u00d7 structure": { fires: ["T:probe_structure"], entries: ["batch[apply_resolved:attack, spend_action]", "apply_resolved:track_damage_trigger"] },
  "GM damage \u00d7 structure": { fires: ["T:probe_structure"], entries: ["apply_resolved:gm_damage", "apply_resolved:track_damage_trigger"] },
  "GM damage \u00d7 destroyed": { fires: ["T:probe_structure"], entries: ["apply_resolved:gm_damage", "batch[apply_resolved:wreck_unplace, add_combatant]", "apply_resolved:track_damage_trigger"] },
  "GM heat \u00d7 stress": { fires: ["T:probe_stress"], entries: ["apply_resolved:gm_damage", "apply_resolved:track_damage_trigger"] },
  "heat-as-energy \u00d7 structure": { fires: ["T:probe_structure"], entries: ["apply_resolved:gm_damage", "apply_resolved:track_damage_trigger"] },
  "burn tick \u00d7 structure": { fires: ["T:probe_structure"], entries: ["end_turn", "apply_resolved:burn_tick", "apply_resolved:track_damage_trigger"] },
  "dangerous terrain \u00d7 structure": { fires: ["T:probe_structure"], entries: ["end_turn", "apply_resolved:dangerous_terrain", "apply_resolved:track_damage_trigger"] },
  "mine detonation \u00d7 structure": { fires: ["T:probe_structure"], entries: ["batch[apply_resolved:mine_detonation, remove_combatant, spend_action]", "apply_resolved:track_damage_trigger"] },
  "bulldoze run-over \u00d7 structure": { fires: ["T:probe_structure"], entries: ["move_token", "batch[apply_resolved:bulldoze_sweep]", "apply_resolved:track_damage_trigger"] },
  "meltdown blast \u00d7 structure and destroyed": { fires: ["T:probe_structure"], entries: ["end_turn", "apply_resolved:meltdown_blast", "batch[apply_resolved:wreck_unplace]", "apply_resolved:track_damage_trigger"] },
  "Jockey damage \u00d7 structure": { fires: ["T:probe_structure"], entries: ["batch[apply_resolved:jockey_damage, spend_action]", "apply_resolved:track_damage_trigger"] },
  "the damage atom \u00d7 structure": { fires: ["A:probe_structure"], entries: ["batch[apply_resolved:action, spend_action]", "apply_resolved:track_damage_trigger"] },
  "attack self-heat \u00d7 stress": { fires: ["A:probe_stress"], entries: ["batch[apply_resolved:attack, spend_action]", "apply_resolved:track_damage_trigger"] },
  "Overcharge \u00d7 stress": { fires: ["A:probe_stress"], entries: ["batch[apply_resolved:overcharge, grant_overcharge]", "apply_resolved:track_damage_trigger"] },
  "add_heat \u00d7 stress": { fires: ["A:probe_stress"], entries: ["batch[apply_resolved:action, spend_action]", "apply_resolved:track_damage_trigger"] },
  "Shred \u00d7 stress": { fires: ["T:probe_stress"], entries: ["batch[apply_resolved:jockey_shred, spend_action]", "apply_resolved:track_damage_trigger"] },
  "Stabilize (cool) \u00d7 cleared": { fires: ["A:probe_cleared"], entries: ["batch[apply_resolved:stabilize, spend_action]", "apply_resolved:heat_trigger"] },
  "Shut Down \u00d7 cleared": { fires: [], entries: ["batch[apply_resolved:shutdown, spend_action]"] },
  "cooling add_heat \u00d7 cleared": { fires: ["A:probe_cleared"], entries: ["batch[apply_resolved:action, spend_action]", "apply_resolved:heat_trigger"] },
  "Sniper's Mark \u00d7 structure": { fires: ["T:probe_structure"], entries: ["batch[apply_resolved:attack, spend_action]", "apply_resolved:track_damage_trigger"] },
};

describe("CHARACTERIZATION: the track-fact matrix (event-engine-cascades 1.1)", () => {
  for (const { cell, run } of CELLS) {
    test(cell, () => {
      const got = cellOf(run());
      if (process.env.TRACK_FACTS_OBSERVE === "1") console.log(JSON.stringify({ [cell]: got }));
      expect(got).toEqual(EXPECTED[cell]!);
    });
  }

  const run = (cell: string) => CELLS.find((c) => c.cell === cell)!.run();
  const stepsOf = (plan: RefereePlan) => plan.entries.flatMap((e) => (e.command.type === "batch" ? e.command.commands : [e.command])).flatMap((c) => (c.type === "apply_resolved" ? c.steps : []));

  test("Before: heat an overheat clears and then re-takes fires Stress taken, not heat cleared", () => {
    const plan = run("GM heat × stress");
    const heat = stepsOf(plan).flatMap((s) => (s.op === "heat_delta" && s.target === "T" ? [s.delta] : []));
    // At the cap (6), 1 more: the heat clears to 0 and the 1 over is re-taken.
    expect(heat).toEqual([-6, 1]);
    expect(cellOf(plan).fires).toEqual(["T:probe_stress"]);
  });

  test("Before: `destruction` never fires, though each destroyed cell lands a destroy", () => {
    for (const cell of ["attack hit × destroyed", "GM damage × destroyed", "meltdown blast × structure and destroyed"]) {
      const plan = run(cell);
      expect(stepsOf(plan).some((s) => s.op === "destroy")).toBe(true);
      expect(cellOf(plan).fires.filter((f) => f.endsWith(":probe_destruction"))).toEqual([]);
    }
  });

  test("the matrix pins every cell it drives, and nothing else", () => {
    expect(Object.keys(EXPECTED)).toEqual(CELLS.map((c) => c.cell));
  });
});
