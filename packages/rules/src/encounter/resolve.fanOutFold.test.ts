/**
 * BC-023 (`event-engine-damage` 3.1, D5): an area fan-out lands each caught target's damage on the
 * state the earlier targets' sub-resolutions left. A Blast catching a target and its Argonaut
 * protector hands the protector damage twice in one attack: its split share in the target's
 * sub-resolution, then its own hit. The second sizes off the HP the first left, so overflow past 0
 * HP costs structure as one larger hit would (Core p.80, STRUCTURE).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

/** The pack's Argonaut Shield status, local so the test exercises the engine alone (as `resolve.overshield.test.ts` does). */
const ARGONAUT_SHIELD: OverlayEntry = {
  id: "Argonaut Shield",
  effects: [
    { kind: "modifier", mod: { resistance: "all" } },
    { kind: "triggered", on: "damage", effect: [{ op: "split_pending_damage" }] },
  ],
};
const OVERLAY = { ...SEED_OVERLAY, [ARGONAUT_SHIELD.id]: ARGONAUT_SHIELD };

const BLAST_2D6: WeaponProfile = {
  id: "w_blast",
  name: "Blast 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [
    { kind: "range", val: 10 },
    { kind: "blast", val: 1 },
  ],
};

function mech(id: string, x: number, opts: { hp?: number; statuses?: Combatant["statuses"] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, maxStructure: 4, maxStress: 4, weapons: [BLAST_2D6] },
    current: { hp: opts.hp ?? 20, heat: 0, structure: 4, stress: 4 },
    statuses: opts.statuses ?? [],
    pos: squareCell(x, 0),
  };
}

function combat(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

describe("BC-023: an area fan-out folds each caught target's damage", () => {
  test("the protector's own hit lands on the HP its split share left", () => {
    // A Blast 1 at B catches B and D; B's Argonaut Shield splits onto D. Shared pool 2d6 = [3,4]
    // → 7 per target (the crit extension [1,1] unused); both d20s are 8 against Evasion 8. B's
    // sub-resolution hands D ceil(7/2) = 4: 10 → 6 HP. D's own hit is 7 on those 6 HP, one past 0,
    // so D loses a structure point (its table die 5, Glancing Blow) and resets to full HP less the
    // 1 excess (Core p.80).
    const state = combat(mech("A", 0), mech("B", 5, { statuses: [{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "D" }] }), mech("D", 6, { hp: 10 }));
    const r = resolve({
      state,
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, weapon: "w_blast", choices: { "brace:B": "decline", "brace:D": "decline" } },
      input: diceInputSource(scriptedDiceSource([3, 4, 1, 1, 8, 8, 5])),
      effects: { interactive: false, overlay: OVERLAY },
    });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    expect(r.steps.filter((s) => s.op === "structure_delta" && s.target === "D")).toHaveLength(1);
    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.D!.current.structure).toBe(3);
    expect(after.combatants.D!.current.hp).toBe(19);
    expect(after.combatants.B!.current.hp).toBe(18); // the 3 B keeps, halved by its Argonaut Resistance
  });
});
