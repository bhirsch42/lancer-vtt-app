/**
 * **Overshield at every damage site** (RAW Core p.105: "Damage is dealt to OVERSHIELD first, then
 * HP"). Each case is a ledger entry in the workspace's `projects/event-engine/behaviour-changes.md`,
 * owned by `event-engine-damage`, which routes every site through one damage pipeline
 * (`resolve/damagePacket.ts`).
 *
 * These were **CHARACTERIZATION** pins of behaviour that was wrong: each site dealt damage straight
 * to HP with the target's Overshield untouched. When a site raised the damage packet, its case
 * moved to "fixed": the shield absorbs first and HP takes the rest. Don't "fix" a
 * case here before its site changes (`event-engine-baseline` 1.2). Every case is fixed now: BC-001 to
 * BC-005 (`event-engine-damage` 1.2), BC-006 and BC-008 (1.3) and BC-007 (rider-fix), so no case
 * pins a bypass any more.
 *
 * Every target holds Overshield {@link SHIELD} and 20 HP, so a bypass would read as the full damage
 * off HP and the shield still {@link SHIELD}. The control at the bottom runs a weapon hit against the
 * same target and shows the shield absorbing, so the fixture's shield is live.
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
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { bulldozeSweep } from "./bulldoze";
import { interpretEffect } from "./effects/interpret";
import { SEED_OVERLAY } from "./effects";
import { jockeyAttachSteps } from "./jockey";
import { resolveMeltdownBlast } from "./meltdown";
import { MELTDOWN_RESOURCE } from "./tables";
import { resolveMineDetonation } from "./mine";
import { refereeIdentityAction } from "./referee/refereeIdentityAction";
import { diceInputSource, resolve } from "./resolve";
import { resolveDangerousTerrainCheck } from "./resolve/dangerousTerrain";
import { spawnMine } from "./spawn";

const SHIELD = 5;

function shielded(id: string, over: { pos?: Cell; base?: Partial<Combatant["base"]> } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    ...(over.pos !== undefined ? { pos: over.pos } : {}),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, maxStructure: 4, maxStress: 4, allegiance: "npc", ...over.base },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, resources: { [OVERSHIELD_RESOURCE]: SHIELD } },
    statuses: [],
  };
}

function arena(grid: "2d-hex" | "2d-square", cs: Combatant[]): EncounterState {
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", grid), mapRadius: 20 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** `T`'s HP and Overshield after `steps`, and whether any step touched the shield. */
function outcome(state: EncounterState, steps: readonly ResolvedStep[]): { hp: number; shield: number; shieldSteps: number } {
  const after = applyResolved(state, [...steps]).combatants["T"]!;
  return {
    hp: after.current.hp,
    shield: after.current.resources?.[OVERSHIELD_RESOURCE] ?? 0,
    shieldSteps: steps.filter((s) => s.op === "resource_delta" && s.key === OVERSHIELD_RESOURCE).length,
  };
}

/** RAW's shape: the shield takes `dealt` first, in one drain, and HP takes the rest. */
const ABSORBED = (dealt: number) => ({ hp: 20 - Math.max(0, dealt - SHIELD), shield: Math.max(0, SHIELD - dealt), shieldSteps: 1 });

describe("BC-001..006, BC-008 fixed (event-engine-damage 1.2, 1.3): the non-attack sites absorb into Overshield", () => {
  test("BC-001 mine detonation: the shield takes 5 of 10 kinetic", () => {
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "mine1", burstRadius: 2, damage: 10, damageType: "kinetic", deployedBy: "deployer" }));
    const s = arena("2d-hex", [{ ...m, pos: hexCell(0, 0, 0), mineProfile: { ...m.mineProfile!, armed: true } }, shielded("T", { pos: hexCell(1, 0, -1) })]);
    const r = resolveMineDetonation({ state: s, mineId: "mine1", dice: scriptedDiceSource([]) });
    expect(outcome(s, r.steps)).toEqual(ABSORBED(10));
  });

  test("BC-002 bulldoze run-over: the shield takes 5 of 2d6 = 9 kinetic", () => {
    const rig: Combatant = { ...shielded("rig", { pos: squareCell(6, 0), base: { size: 4, speed: 12, maxHp: 60, allegiance: "pc" } }), current: { hp: 60, heat: 0 }, statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }] };
    const s = arena("2d-square", [rig, shielded("T", { pos: squareCell(2, 1) })]);
    const path = [0, 1, 2, 3, 4, 5, 6].map((x) => squareCell(x, 0));
    const sweep = bulldozeSweep({ state: s, moverId: "rig", path, dice: scriptedDiceSource([4, 5]) })!;
    expect(outcome(s, sweep.steps)).toEqual(ABSORBED(9));
  });

  test("BC-003 dangerous terrain, failed save: the shield takes all 5 kinetic", () => {
    let s = arena("2d-hex", [shielded("T", { pos: hexCell(0, 0, 0), base: { engineering: 0 } })]);
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: hexCell(0, 0, 0), terrain: customTerrainCell({ dangerous: true }) })).state;
    s = { ...s, activation: { ...s.activation, round: 1 } };
    const r = resolveDangerousTerrainCheck({ state: s, combatantId: "T", input: diceInputSource(scriptedDiceSource([1])) })!;
    expect(outcome(s, r.command.steps)).toEqual(ABSORBED(5));
  });

  test("BC-004 reactor meltdown blast, failed save: the shield takes 5 of 4d6 = 12 explosive", () => {
    const melting: Combatant = { ...shielded("M", { pos: hexCell(0, 0, 0), base: { allegiance: "pc" } }), current: { hp: 20, heat: 0, structure: 4, stress: 4, resources: { [MELTDOWN_RESOURCE]: 0 } } };
    const s = arena("2d-hex", [melting, shielded("T", { pos: hexCell(2, 0, -2), base: { agility: 0 } })]);
    const r = resolveMeltdownBlast({ state: s, combatantId: "M", dice: scriptedDiceSource([1, 3, 3, 3, 3]) });
    expect(outcome(s, r.steps)).toEqual(ABSORBED(12));
  });

  test("BC-005 Jockey Menu Damage: the carrier's shield takes all 4 kinetic", () => {
    const rider: Combatant = {
      id: "rider",
      kind: "pilot",
      name: "rider",
      pos: squareCell(0, 0),
      base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, hull: 3, allegiance: "pc" },
      current: { hp: 7, heat: 0, structure: 0, stress: 0 },
      statuses: [],
    };
    let s = arena("2d-square", [rider, shielded("T", { pos: squareCell(1, 0) })]);
    s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: "gm", steps: jockeyAttachSteps(s, "rider", "T"), kind: "jockey" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "rider" })).state;
    const plan = refereeIdentityAction(s, { type: "request_jockey_menu", actor: "rider", choice: "damage" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: SEED_OVERLAY });
    expect(plan.rejection).toBeUndefined();
    const t = plan.finalState.combatants["T"]!;
    expect({ hp: t.current.hp, shield: t.current.resources?.[OVERSHIELD_RESOURCE] }).toEqual({ hp: 20, shield: 1 });
  });


  test("BC-006 the `damage` atom (Trample): the shield takes 5 of 6 kinetic", () => {
    const s = arena("2d-hex", [shielded("A"), shielded("T")]);
    const r = interpretEffect([{ op: "damage", amount: 6, dtype: "kinetic", target: "target" }], { state: s, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]) });
    expect(outcome(s, r.steps)).toEqual(ABSORBED(6));
  });

  test("BC-008 heat-as-energy (heat into a target with no heat track): the shield takes all 4 energy", () => {
    const bio: Combatant = { ...shielded("T"), base: { ...shielded("T").base, maxHeat: undefined, maxStress: undefined } };
    const s = arena("2d-hex", [shielded("A"), bio]);
    const r = interpretEffect([{ op: "add_heat", amount: 4, target: "target" }], { state: s, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]) });
    expect(outcome(s, r.steps)).toEqual(ABSORBED(4));
  });
});

// BC-007, fixed by rider-fix (BC-016): an `extra_damage` rider now drains Overshield first.
describe("BC-007 fixed: an `extra_damage` rider absorbs into Overshield", () => {
  test("3 explosive drains 3 of the 5 shield and leaves HP whole", () => {
    const s = arena("2d-hex", [shielded("A"), shielded("T")]);
    const r = interpretEffect([{ op: "extra_damage", amount: 3, dtype: "explosive", target: "target" }], { state: s, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]) });
    expect(outcome(s, r.steps)).toEqual({ hp: 20, shield: 2, shieldSteps: 1 });
  });
});

describe("control: the attack spine absorbs into the same target's Overshield", () => {
  test("a 6-damage hit drains the 5 shield and takes 1 HP", () => {
    const attacker: Combatant = { ...shielded("A", { base: { attackBonus: 0, allegiance: "pc", weapons: [{ id: "w", name: "w", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }] } }) };
    const s = arena("2d-hex", [attacker, shielded("T")]);
    const r = resolve({ state: s, intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "T" }, accuracy: 0 }, input: diceInputSource(scriptedDiceSource([8, 3, 3])) });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(outcome(s, r.steps)).toEqual({ hp: 19, shield: 0, shieldSteps: 1 });
  });
});
