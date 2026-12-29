/**
 * `resolveRecharge` (RAW Core p.281) — the start-of-turn tick
 * that clears a discharged `tg_recharge`-tagged weapon. Proves: the no-op gate (a mech, or
 * an NPC with nothing discharged, draws no die and returns `null`), ONE d6 covering every
 * discharged item on the NPC (the RAW "one roll... even with multiple Recharge systems"
 * clause), a mixed 4+/5+ pair resolving differently off that ONE roll, and the round-trip
 * through `applyResolved`/`invertSteps`.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  grantedAffordance,
  invertSteps,
  type Affordance,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolveRecharge } from "./recharge";

const RIFLE_4PLUS: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  recharge: 4,
  instanceId: "npc:0",
};

const CANNON_5PLUS: WeaponProfile = {
  id: "w_cannon",
  name: "Cannon",
  damage: { count: 2, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  recharge: 5,
  instanceId: "npc:1",
};

const PLAIN_PISTOL: WeaponProfile = {
  id: "w_pistol",
  name: "Pistol",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  instanceId: "npc:2",
};

type NpcArgs = {
  id: string;
  kind?: "npc" | "mech";
  weapons?: WeaponProfile[];
  discharged?: Record<string, true>;
  /** Frozen granted affordances, each carrying its own `tg_recharge` target inline. */
  affordances?: readonly Affordance[];
};
function npc(args: NpcArgs): Combatant {
  const { id, kind = "npc", weapons = [], discharged, affordances } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 3, size: 1,
      maxStructure: 1, maxStress: 1, weapons,
      allegiance: kind === "mech" ? "pc" : "npc",
      ...(affordances !== undefined ? { affordances: [...affordances] } : {}),
    },
    // Seeds `current.affordanceState`, the ONE discharge ledger since `affordance-table` Phase 3.1
    // (`current.discharged` is deleted). `args.discharged` stays a key set for fixture brevity.
    current: {
      hp: 10,
      heat: 0,
      structure: 1,
      stress: 1,
      ...(discharged !== undefined
        ? { affordanceState: Object.fromEntries(Object.keys(discharged).map((k) => [k, { discharged: true }])) }
        : {}),
    },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("resolveRecharge — the no-op gate", () => {
  test("a mech (never Recharge-gated) is a no-op regardless of anything discharged", () => {
    const s = arena(npc({ id: "M", kind: "mech", weapons: [RIFLE_4PLUS], discharged: { "npc:0": true } }));
    expect(resolveRecharge(s, "M", scriptedDiceSource([]))).toBeNull();
  });

  test("an NPC with nothing discharged is a no-op — no die drawn", () => {
    const s = arena(npc({ id: "N", weapons: [RIFLE_4PLUS] }));
    expect(resolveRecharge(s, "N", scriptedDiceSource([]))).toBeNull();
  });

  test("an NPC whose discharged weapon carries no Recharge tag (a stale/edited entry) is a no-op", () => {
    const s = arena(npc({ id: "N", weapons: [PLAIN_PISTOL], discharged: { "npc:2": true } }));
    expect(resolveRecharge(s, "N", scriptedDiceSource([]))).toBeNull();
  });

  test("an unknown combatant id is a no-op", () => {
    const s = arena(npc({ id: "N", weapons: [RIFLE_4PLUS], discharged: { "npc:0": true } }));
    expect(resolveRecharge(s, "ghost", scriptedDiceSource([]))).toBeNull();
  });
});

describe("resolveRecharge — ONE d6 covers every discharged item (RAW Core p.281)", () => {
  test("roll >= the single discharged item's target clears it", () => {
    const s = arena(npc({ id: "N", weapons: [RIFLE_4PLUS], discharged: { "npc:0": true } }));
    const r = resolveRecharge(s, "N", scriptedDiceSource([4]));
    expect(r).not.toBeNull();
    expect(r!.steps).toEqual([{ op: "discharge_set", target: "N", key: "npc:0", discharged: false }]);
  });

  test("roll < the single discharged item's target leaves it discharged (zero steps, but still resolved — the roll happened)", () => {
    const s = arena(npc({ id: "N", weapons: [RIFLE_4PLUS], discharged: { "npc:0": true } }));
    const r = resolveRecharge(s, "N", scriptedDiceSource([3]));
    expect(r).not.toBeNull();
    expect(r!.steps).toEqual([]);
    expect(r!.warnings[0]).toContain("still discharged");
  });

  test("a mixed 4+/5+ pair: ONE roll of 4 clears the 4+ item but NOT the 5+ item (only ONE d6 draw total)", () => {
    const s = arena(npc({ id: "N", weapons: [RIFLE_4PLUS, CANNON_5PLUS], discharged: { "npc:0": true, "npc:1": true } }));
    const dice = scriptedDiceSource([4]); // exactly one draw — a second draw would throw (under-scripted).
    const r = resolveRecharge(s, "N", dice);
    expect(r).not.toBeNull();
    expect(r!.steps).toEqual([{ op: "discharge_set", target: "N", key: "npc:0", discharged: false }]);
    expect(r!.warnings[0]).toContain("recharged");
    expect(r!.warnings[0]).toContain("still discharged");
  });

  test("a mixed 4+/5+ pair: ONE roll of 5 clears BOTH off the same single draw", () => {
    const s = arena(npc({ id: "N", weapons: [RIFLE_4PLUS, CANNON_5PLUS], discharged: { "npc:0": true, "npc:1": true } }));
    const r = resolveRecharge(s, "N", scriptedDiceSource([5]));
    expect(r).not.toBeNull();
    expect(new Set(r!.steps)).toEqual(
      new Set([
        { op: "discharge_set", target: "N", key: "npc:0", discharged: false },
        { op: "discharge_set", target: "N", key: "npc:1", discharged: false },
      ]),
    );
  });

  test("only the ACTUALLY-discharged weapon is considered — an undischarged Recharge weapon on the same NPC is untouched", () => {
    const s = arena(npc({ id: "N", weapons: [RIFLE_4PLUS, CANNON_5PLUS], discharged: { "npc:0": true } }));
    const r = resolveRecharge(s, "N", scriptedDiceSource([6]));
    expect(r).not.toBeNull();
    expect(r!.steps).toEqual([{ op: "discharge_set", target: "N", key: "npc:0", discharged: false }]);
  });
});

/** The two real Cataphract feature affordances these arms use — records first, keys derived. */
const IMPALE = grantedAffordance("npcf_impale_cataphract", 0, { recharge: 6 });
const CHARGE = grantedAffordance("npcf_charge_cataphract", 0, { recharge: 5 });

describe("resolveRecharge — granted-action recharge targets ride the SAME ledger and roll (Phase 3.1)", () => {
  test("a discharged granted action alone: roll >= its target clears it", () => {
    const s = arena(
      npc({ id: "N", affordances: [IMPALE], discharged: { [IMPALE.key]: true } }),
    );
    const r = resolveRecharge(s, "N", scriptedDiceSource([6]));
    expect(r).not.toBeNull();
    expect(r!.steps).toEqual([{ op: "discharge_set", target: "N", key: IMPALE.key, discharged: false }]);
  });

  test("a discharged granted action alone: roll < its target leaves it discharged", () => {
    const s = arena(
      npc({ id: "N", affordances: [IMPALE], discharged: { [IMPALE.key]: true } }),
    );
    const r = resolveRecharge(s, "N", scriptedDiceSource([5]));
    expect(r).not.toBeNull();
    expect(r!.steps).toEqual([]);
    expect(r!.warnings[0]).toContain("still discharged");
  });

  test("a Cataphract with a discharged Ram-Cannon-style weapon AND a discharged Impale draws EXACTLY ONE d6", () => {
    const s = arena(
      npc({
        id: "N",
        weapons: [RIFLE_4PLUS],
        affordances: [IMPALE],
        discharged: { "npc:0": true, [IMPALE.key]: true },
      }),
    );
    // Exactly one scripted draw — a second draw would throw (under-scripted dice source).
    const dice = scriptedDiceSource([6]);
    const r = resolveRecharge(s, "N", dice);
    expect(r).not.toBeNull();
    expect(new Set(r!.steps)).toEqual(
      new Set([
        { op: "discharge_set", target: "N", key: "npc:0", discharged: false },
        { op: "discharge_set", target: "N", key: IMPALE.key, discharged: false },
      ]),
    );
  });

  test("a discharged key with no matching frozen recharge target (a stale/edited entry) is untouched", () => {
    const s = arena(npc({ id: "N", affordances: [IMPALE], discharged: { [CHARGE.key]: true } }));
    expect(resolveRecharge(s, "N", scriptedDiceSource([]))).toBeNull();
  });
});

describe("resolveRecharge — round-trips through applyResolved + invertSteps", () => {
  test("apply clears the discharge; the inverse re-discharges it", () => {
    const s = arena(npc({ id: "N", weapons: [RIFLE_4PLUS], discharged: { "npc:0": true } }));
    const r = resolveRecharge(s, "N", scriptedDiceSource([6]))!;
    const after = applyResolved(s, r.steps);
    // The sparse-absent convention: clearing the last flag drops the whole table, not a `{}` residue.
    expect(after.combatants.N!.current.affordanceState).toBeUndefined();
    const back = applyResolved(after, invertSteps(r.steps));
    expect(back.combatants.N!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });
  });
});
