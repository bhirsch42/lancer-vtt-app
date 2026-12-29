/**
 * **Heat-as-energy is energy damage.** RAW Core p.67: "[rules text omitted]
 *  characters and DRONES) would take heat, they instead take an equivalent amount of
 * energy damage." That damage is energy damage like any other, so energy Resistance halves it and
 * damage Immunity cancels it (Core p.78). `heatAsEnergyDamage` (`tables.ts`) once subtracted Armor
 * itself and read neither; it raises an energy damage packet now (`event-engine-damage` 1.3), and
 * its Overshield case is BC-008 in `overshieldBypass.characterization.test.ts`.
 *
 * Ledger: BC-009 (Resistance) and BC-010 (Immunity) in the workspace's
 * `projects/event-engine/behaviour-changes.md`. These were CHARACTERIZATION pins of 4 and 4
 * (`event-engine-baseline` 1.4); they flipped to RAW's 2 and 0 with the packet.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyResolved, emptyEncounter, OVERSHIELD_RESOURCE, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";
import { interpretEffect } from "./effects/interpret";
import { refereeGmDamage } from "./referee/refereeGmDamage";

const ENERGY_RESIST: OverlayEntry = { id: "Test Energy Resistance", effects: [{ kind: "modifier", mod: { resistance: ["energy"] } }] };
const DAMAGE_IMMUNE: OverlayEntry = { id: "Test Damage Immunity", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "damage" }] } }] };
const OVERLAY = { ...SEED_OVERLAY, [ENERGY_RESIST.id]: ENERGY_RESIST, [DAMAGE_IMMUNE.id]: DAMAGE_IMMUNE };

/** A character with no heat track (the Biological signature): heat lands as energy damage. */
function biological(status: string): Combatant {
  return {
    id: "T",
    kind: "npc",
    name: "T",
    base: { maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [{ name: status, expiry: { kind: "until_removed" } }],
  };
}

function arena(target: Combatant): EncounterState {
  const a: Combatant = { ...target, id: "A", name: "A", statuses: [], base: { ...target.base, maxHeat: 6, allegiance: "pc" } };
  let s = emptyEncounter("enc", "Arena");
  for (const c of [a, target]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** HP `T` loses to 4 heat from an `add_heat` atom (INVADE's "2 Heat damage" shape). */
function hpLost(target: Combatant): number {
  const s = arena(target);
  const r = interpretEffect([{ op: "add_heat", amount: 4, target: "target" }], { state: s, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY });
  return 20 - applyResolved(s, r.steps).combatants["T"]!.current.hp;
}

describe("BC-009, BC-010 fixed (event-engine-damage 1.3): heat-as-energy reads Resistance and Immunity", () => {
  test("BC-009 energy Resistance: 4 heat lands as 2 energy", () => {
    expect(hpLost(biological(ENERGY_RESIST.id))).toBe(2);
  });

  test("BC-010 damage Immunity: 4 heat lands as nothing, with an `immune` witness", () => {
    expect(hpLost(biological(DAMAGE_IMMUNE.id))).toBe(0);
    const s = arena(biological(DAMAGE_IMMUNE.id));
    const r = interpretEffect([{ op: "add_heat", amount: 4, target: "target" }], { state: s, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY });
    expect(r.steps).toEqual([expect.objectContaining({ op: "damage", dtype: "energy", target: "T", immune: true })]);
  });
});

describe("control: the same statuses do resist and cancel 4 energy from an `extra_damage`", () => {
  function riderHpLost(target: Combatant): number {
    const s = arena(target);
    const r = interpretEffect([{ op: "extra_damage", amount: 4, dtype: "energy", target: "target" }], { state: s, actors: { self: "A", target: "T", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY });
    return 20 - applyResolved(s, r.steps).combatants["T"]!.current.hp;
  }

  test("energy Resistance halves it to 2", () => expect(riderHpLost(biological(ENERGY_RESIST.id))).toBe(2));
  test("damage Immunity cancels it", () => expect(riderHpLost(biological(DAMAGE_IMMUNE.id))).toBe(0));
});

describe("heat the GM or an attack already mitigated as heat lands as one energy packet", () => {
  const RESIST_ALL: OverlayEntry = { id: "Test Resist All", effects: [{ kind: "modifier", mod: { resistance: "all" } }] };
  const GM_OVERLAY = { ...OVERLAY, [RESIST_ALL.id]: RESIST_ALL };

  function gmHeat(target: Combatant): Combatant {
    const s = arena(target);
    const plan = refereeGmDamage(s, { type: "request_gm_damage", target: "T", amount: 4, damageType: "heat" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay: GM_OVERLAY });
    return plan.finalState.combatants["T"]!;
  }

  test("Resistance halves it once, as heat, not again as energy: 4 heat on a resist-all target lands 2", () => {
    expect(20 - gmHeat(biological(RESIST_ALL.id)).current.hp).toBe(2);
  });

  test("Overshield takes it first (BC-008)", () => {
    const t = gmHeat({ ...biological(ENERGY_RESIST.id), statuses: [], current: { hp: 20, heat: 0, resources: { [OVERSHIELD_RESOURCE]: 5 } } });
    expect({ hp: t.current.hp, shield: t.current.resources?.[OVERSHIELD_RESOURCE] }).toEqual({ hp: 20, shield: 1 });
  });
});
