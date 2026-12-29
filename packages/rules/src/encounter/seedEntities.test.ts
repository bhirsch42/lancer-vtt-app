/**
 * Seed-entity integration tests — the hand-modeled seed set running end-to-end through the DATA
 * path. Each test drives the FULL `resolve` path with the LOADED seed overlay and asserts the
 * emitted grounded steps + the round-trip invariant. Covers Power Knuckles (on_crit save→Prone),
 * Shredded (target-side armor-ignore modifier), the Accurate {VAL} tag (per-weapon `{VAL}`
 * binding into the to-hit math), the Sledgehammer conditional modifier, and Auto-Stabilizing
 * Hardpoints (build-choice modifier).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  invertSteps,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

/**
 * `mw_power_knuckles` / `cb_auto_stabilizing_hardpoints` live in `packs/core-rulebook`; these
 * are byte-identical local literals, kept here so this seed-integration test stays hermetic. It
 * exercises the ENGINE mechanism, not content faithfulness — that's the pack's own entry tests' job.
 */
const POWER_KNUCKLES_ENTRY: OverlayEntry = {
  id: "mw_power_knuckles",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", crit: true },
      effect: [
        {
          op: "force_save",
          stat: "hull",
          actor: "target",
          on_fail: [{ op: "add_status", status: "Prone", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
        },
      ],
    },
  ],
};
const AUTO_STABILIZING_HARDPOINTS_ENTRY: OverlayEntry = {
  id: "cb_auto_stabilizing_hardpoints",
  effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }],
};
const EFFECTS: EffectsConfig = {
  overlay: {
    ...SEED_OVERLAY,
    [POWER_KNUCKLES_ENTRY.id]: POWER_KNUCKLES_ENTRY,
    [AUTO_STABILIZING_HARDPOINTS_ENTRY.id]: AUTO_STABILIZING_HARDPOINTS_ENTRY,
  },
};

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, weapons, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const attack = (over: Partial<RequestAttack>): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 0,
  ...over,
});

describe("E3 Power Knuckles — on_crit force_save → Prone (through the loaded overlay)", () => {
  const PK: WeaponProfile = { id: "mw_power_knuckles", name: "Power Knuckles", damage: { count: 1, sides: 3, bonus: 1, type: "explosive" }, ap: false, overkill: false, reliable: 0 };

  test("a CRIT fires on_crit; a FAILED Hull save lands Prone", () => {
    // A (atk bonus +2, saveTarget 13) vs B (evasion 8, save 0). to-hit d20=20 → total
    // 22 ≥ 8 AND ≥ 20 → CRIT. Crit doubles the damage pool (1d3 → 2 dice, keep 1): two
    // draws (3,1) → keep 3, +1 bonus = 4. Then on_crit save d20=1 → 1 + 0 = 1 < 13 → fail → Prone.
    const s = arena(mech("A", {}, [PK]), mech("B"));
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "mw_power_knuckles" }), input: diceInputSource(scriptedDiceSource([20, 3, 1, 1])), actorId: "atk", effects: EFFECTS }));
    const ops = r.steps.map((x) => x.op);
    expect(ops).toEqual(["to_hit", "damage", "hp_delta", "save", "status_add"]);
    expect(r.steps.find((x) => x.op === "save")).toMatchObject({ against: "hull", result: "fail" });
    expect(r.steps.find((x) => x.op === "status_add")).toMatchObject({ status: "Prone", expiry: { kind: "turn", edge: "end", who: "target" }, target: "B" });
  });

  test("a plain HIT (not a crit) fires NO on_crit save", () => {
    const s = arena(mech("A", {}, [PK]), mech("B"));
    // to-hit d20=10 → total 12 ≥ 8, < 20 → hit not crit. damage d3=2 (+1=3). No on_hit rider on PK → no save.
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "mw_power_knuckles" }), input: diceInputSource(scriptedDiceSource([10, 2])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });

  test("the on_crit step list round-trips (apply → undo → redo byte-identical)", () => {
    const s = arena(mech("A", {}, [PK]), mech("B"));
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "mw_power_knuckles" }), input: diceInputSource(scriptedDiceSource([20, 3, 1, 1])), actorId: "atk", effects: EFFECTS }));
    const after = applyResolved(s, r.steps);
    expect(after.combatants.B!.statuses).toEqual([{ name: "Prone", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" }]);
    expect(applyResolved(after, invertSteps(r.steps))).toEqual(s); // undo
    expect(applyResolved(applyResolved(after, invertSteps(r.steps)), r.steps)).toEqual(after); // redo
  });
});

describe("E3 Shredded — a target-side modifier ignores the carrier's armor", () => {
  const RIFLE: WeaponProfile = { id: "mw_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

  test("a Shredded target takes full (un-armored) damage", () => {
    const b = mech("B", { armor: 3 }, []);
    b.statuses = [{ name: "Shredded", expiry: { kind: "until_removed" } }];
    const s = arena(mech("A", {}, [RIFLE]), b);
    // to-hit d20=10 → 12 hit; damage d6=5. Armor 3 normally → 2; Shredded ignores → 5.
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "mw_rifle" }), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    const dmg = r.steps.find((x) => x.op === "damage");
    expect(dmg).toMatchObject({ op: "damage", armor: 0, final: 5 });
    expect(r.steps.find((x) => x.op === "hp_delta")).toMatchObject({ delta: -5 });
  });

  test("WITHOUT Shredded the same attack is mitigated by armor (control)", () => {
    const s = arena(mech("A", {}, [RIFLE]), mech("B", { armor: 3 }));
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "mw_rifle" }), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.find((x) => x.op === "damage")).toMatchObject({ armor: 3, final: 2 });
  });
});

describe("E3 Accurate {VAL} tag — per-weapon binding into the to-hit math", () => {
  test("a weapon's tg_accurate val folds +VAL accuracy into the attacker's to_hit", () => {
    // The frozen weapon carries the tag ref; the loader binds {VAL} from val=2 → +2 acc.
    const accurateWeapon: WeaponProfile = {
      id: "mw_accurate", name: "Accurate Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      ap: false, overkill: false, reliable: 0, tags: [{ id: "tg_accurate", val: 2 }],
    };
    const s = arena(mech("A", {}, [accurateWeapon]), mech("B"));
    // net accuracy +2 → 2 accuracy dice rolled. d20=10, acc dice 4,1 → +4. total = 10 + 2(bonus) + 4 = 16.
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "mw_accurate" }), input: diceInputSource(scriptedDiceSource([10, 4, 1, 5])), actorId: "atk", effects: EFFECTS }));
    const toHit = r.steps.find((x) => x.op === "to_hit");
    expect(toHit).toMatchObject({ op: "to_hit" });
    if (toHit && toHit.op === "to_hit") expect(toHit.accuracy).toBe(4); // +2 net → kept-highest of 2 accuracy dice
  });
});

describe("E3 Sledgehammer — a has_status-gated conditional modifier", () => {
  const SLEDGE: WeaponProfile = { id: "mw_sledgehammer", name: "Sledgehammer", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

  test("the +1 accuracy applies only when the TARGET is Impaired", () => {
    // The conditional-modifier MECHANISM: an attacker-side `modifier` gated on a
    // `has_status` predicate over the target. Modeled on a status the attacker carries
    // (the same gather path the real Brawler buff would take once its id is modeled).
    // The +1 holds because the target B is Impaired.
    const sledgeStatus = "SledgeBuff";
    const b = mech("B");
    b.statuses = [{ name: "Impaired", expiry: { kind: "until_removed" } }];
    const a = mech("A", {}, [SLEDGE]);
    a.statuses = [{ name: sledgeStatus, expiry: { kind: "until_removed" } }];
    const overlay = {
      [sledgeStatus]: {
        id: sledgeStatus,
        effects: [{ kind: "modifier" as const, condition: { op: "has_status" as const, who: "target" as const, status: "Impaired" }, mod: { attackerAccuracy: 1 } }],
      },
    };
    const s = arena(a, b);
    // Net attacker accuracy +1 (the gate holds) → one accuracy die rolled alongside the d20.
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "mw_sledgehammer" }), input: diceInputSource(scriptedDiceSource([10, 4, 3])), actorId: "atk", effects: { overlay } }));
    const toHit = r.steps.find((x) => x.op === "to_hit");
    if (toHit && toHit.op === "to_hit") expect(toHit.accuracy).toBe(4); // an accuracy die was rolled (+1 net)
  });

  test("the gate FAILS (no bonus) when the target is NOT Impaired", () => {
    const sledgeStatus = "SledgeBuff";
    const a = mech("A", {}, []);
    a.statuses = [{ name: sledgeStatus, expiry: { kind: "until_removed" } }];
    const overlay = {
      [sledgeStatus]: {
        id: sledgeStatus,
        effects: [{ kind: "modifier" as const, condition: { op: "has_status" as const, who: "target" as const, status: "Impaired" }, mod: { attackerAccuracy: 1 } }],
      },
    };
    const s = arena(a, mech("B")); // B not Impaired
    const r = resolved(resolve({ state: s, intent: attack({}), input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "atk", effects: { overlay } }));
    const toHit = r.steps.find((x) => x.op === "to_hit");
    if (toHit && toHit.op === "to_hit") expect(toHit.accuracy).toBe(0); // no accuracy die — gate failed
  });
});

describe("E3 Auto-Stabilizing Hardpoints — an unconditional build-choice modifier", () => {
  test("the +1 accuracy folds unconditionally when the carrier holds the status", () => {
    const a = mech("A", {}, []);
    a.statuses = [{ name: "cb_auto_stabilizing_hardpoints", expiry: { kind: "until_removed" } }];
    const s = arena(a, mech("B"));
    // The seed overlay models cb_auto_stabilizing_hardpoints as +1 attacker accuracy.
    const r = resolved(resolve({ state: s, intent: attack({}), input: diceInputSource(scriptedDiceSource([10, 4, 3])), actorId: "atk", effects: EFFECTS }));
    const toHit = r.steps.find((x) => x.op === "to_hit");
    if (toHit && toHit.op === "to_hit") expect(toHit.accuracy).toBe(4); // +1 → an accuracy die rolled
  });
});
