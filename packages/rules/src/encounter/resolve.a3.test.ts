/**
 * Resolver-integration tests. Drives the full `resolve` pass (not just the table module) to
 * prove:
 *   - **variable damage-type** — a `variable` weapon prompts (interactive) and
 *     honors a recorded `damage_type:<weaponId>` choice; the deterministic default is
 *     kinetic.
 *   - **Lock-On "may consume"** — a hit prompts (interactive) consume/keep, honors
 *     a recorded `consume:Lock On` choice, and defaults to consume (the v1 behavior preserved
 *     for replay).
 *   - **structure cascade** — an attack reducing a mech to 0 HP rolls on the Structure
 *     Damage table, decrements structure, resets HP, and (catastrophic) destroys.
 *   - **Exposed** — the Exposed status doubles physical damage against the carrier.
 *   - **overheating via overkill** — overkill heat that exceeds the wielder's cap rolls
 *     on the Overheating table.
 * Mech-vs-mech, the effects engine on (the seed overlay).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";

const KINETIC_2D6: WeaponProfile = {
  id: "w_kinetic",
  name: "Kinetic 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

type MechArgs = {
  id: string;
  over?: Partial<Combatant["base"]>;
  cur?: Partial<Combatant["current"]>;
  weapons?: WeaponProfile[];
  statuses?: Combatant["statuses"];
};
function mech(args: MechArgs): Combatant {
  const { id, over = {}, cur = {}, weapons = [KINETIC_2D6], statuses = [] } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 11,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      weapons,
      allegiance: "pc",
      ...over,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, ...cur },
    statuses,
  };
}

function arena(a: Combatant, b: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [a, b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 0,
  ...over,
});

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

// ── variable damage-type ───────────────────────────────────────────────────────────

describe("A2-finish variable damage-type", () => {
  const VARIABLE = (): WeaponProfile => ({
    id: "w_var",
    name: "Variable Cannon",
    damage: { count: 1, sides: 6, bonus: 0, type: "variable" },
    ap: false,
    overkill: false,
    reliable: 0,
  });

  test("interactive + no recorded choice → needs_decision (prompt the attacker)", () => {
    const state = arena(mech({ id: "A", over: {}, cur: {}, weapons: [VARIABLE()] }), mech({ id: "B" }));
    const r = resolve({ state, intent: ATTACK({ weapon: "w_var" }), input: diceInputSource(scriptedDiceSource([8, 3])), actorId: "A", effects: {
      interactive: true,
    } });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") return;
    expect(r.promptId).toBe("damage_type:w_var");
    expect(r.options.map((o) => o.id)).toEqual(["kinetic", "energy", "explosive"]);
  });

  test("a recorded choice resolves with the chosen type", () => {
    const state = arena(mech({ id: "A", over: {}, cur: {}, weapons: [VARIABLE()] }), mech({ id: "B" }));
    const r = resolved(
      resolve({ state, intent: ATTACK({ weapon: "w_var", choices: { "damage_type:w_var": "energy" } }), input: diceInputSource(scriptedDiceSource([8, 3])), actorId: "A", effects: { interactive: true } }),
    );
    const dmg = r.steps.find((s) => s.op === "damage")!;
    expect(dmg.op === "damage" && dmg.dtype).toBe("energy");
  });

  test("non-interactive default → kinetic (replay / CLI)", () => {
    const state = arena(mech({ id: "A", over: {}, cur: {}, weapons: [VARIABLE()] }), mech({ id: "B" }));
    const r = resolved(resolve({ state, intent: ATTACK({ weapon: "w_var" }), input: diceInputSource(scriptedDiceSource([8, 3])) }));
    const dmg = r.steps.find((s) => s.op === "damage")!;
    expect(dmg.op === "damage" && dmg.dtype).toBe("kinetic");
  });
});

// ── Lock-On "may consume" ───────────────────────────────────────────────────────────

describe("A2-finish Lock-On may consume", () => {
  const lockedTarget = () => mech({ id: "B", over: {}, cur: {}, weapons: [KINETIC_2D6], statuses: [{ name: "Lock On", expiry: { kind: "until_removed" } }] });

  test("interactive + no recorded choice → needs_decision (consume/keep)", () => {
    const state = arena(mech({ id: "A" }), lockedTarget());
    // d20=7 + Lock On +1 acc → the +1 is on the accuracy die, not the d20; script the acc die.
    const r = resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 1, 3, 4])), actorId: "A", effects: { interactive: true } });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") return;
    expect(r.promptId).toBe("consume:Lock On");
    expect(r.options.map((o) => o.id)).toEqual(["consume", "keep"]);
  });

  test("recorded keep → Lock On is NOT consumed", () => {
    const state = arena(mech({ id: "A" }), lockedTarget());
    const r = resolved(
      resolve({ state, intent: ATTACK({ choices: { "consume:Lock On": "keep" } }), input: diceInputSource(scriptedDiceSource([8, 1, 3, 4])), actorId: "A", effects: { interactive: true } }),
    );
    expect(r.steps.find((s) => s.op === "status_remove")).toBeUndefined();
    const after = applyResolved(state, r.steps);
    expect(after.combatants.B!.statuses.some((s) => s.name === "Lock On")).toBe(true);
  });

  test("recorded consume → Lock On removed", () => {
    const state = arena(mech({ id: "A" }), lockedTarget());
    const r = resolved(
      resolve({ state, intent: ATTACK({ choices: { "consume:Lock On": "consume" } }), input: diceInputSource(scriptedDiceSource([8, 1, 3, 4])), actorId: "A", effects: { interactive: true } }),
    );
    expect(r.steps.find((s) => s.op === "status_remove")).toMatchObject({ status: "Lock On" });
  });

  test("non-interactive default → consume (v1 behavior preserved)", () => {
    const state = arena(mech({ id: "A" }), lockedTarget());
    // Effects on (default seed overlay), interactive off → the deterministic consume default.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 1, 3, 4])), actorId: "A", effects: {} }));
    expect(r.steps.find((s) => s.op === "status_remove")).toMatchObject({ status: "Lock On" });
  });
});

// ── attack cascading into structure damage ──────────────────────────────────────────

describe("A3 attack → structure damage cascade", () => {
  test("a hit reducing a mech to 0 HP rolls the Structure table, decrements structure", () => {
    // B has 5 HP. A big hit (2d6 = 6+6 = 12) → 0 HP, take 1 structure, roll 6 → Glancing
    // Blow (survive), reset HP to full (5), take excess 7 → -2 → another 0 HP? No: excess
    // 12-5=7 > 5 so it cascades again. Keep it simple: B has 12 HP, hit = 12 exactly → 0 HP,
    // one structure check.
    const state = arena(mech({ id: "A" }), mech({ id: "B", over: { maxHp: 12 }, cur: { hp: 12 } }));
    // d20=8 hit; damage 6+6=12 → 0 HP; structure check 2d6 (marked 1 → 1d6) = [6] → Glancing.
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 6, 6, /*struct*/ 6])) }));
    const tc = r.steps.find((s) => s.op === "table_check")!;
    expect(tc.op === "table_check" && tc.kind).toBe("structure_damage");
    expect(r.steps.find((s) => s.op === "structure_delta")).toMatchObject({ delta: -1 });
    const after = applyResolved(state, r.command.steps);
    expect(after.combatants.B!.current.structure).toBe(3);
    expect(after.combatants.B!.current.hp).toBe(12); // reset to full (Glancing survived).
  });

  test("a structure check at 1 STRUCTURE rolling a 1 destroys the mech", () => {
    // B: 12 HP, 1 STRUCTURE. Hit for 12 → 0 HP, take 1 structure (→0), Direct Hit table
    // (marked = 4-0 = ... but base maxStructure 4, current structure 1 → after -1 = 0). At
    // 0 structure the cascade destroys. Use maxStructure 1 so marked=1 and the 1 → destroyed.
    const state = arena(mech({ id: "A" }), mech({ id: "B", over: { maxHp: 12, maxStructure: 1 }, cur: { hp: 12, structure: 1 } }));
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 6, 6, /*struct*/ 1])) }));
    expect(r.steps.find((s) => s.op === "destroy")).toMatchObject({ destroyed: true });
    const after = applyResolved(state, r.command.steps);
    expect(after.combatants.B!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
  });
});

// ── Exposed doubles physical damage ─────────────────────────────────────────────────

describe("A3 Exposed", () => {
  test("Exposed doubles kinetic damage against the carrier", () => {
    const target = mech({ id: "B", over: {}, cur: {}, weapons: [KINETIC_2D6], statuses: [{ name: "Exposed", expiry: { kind: "until_removed" } }] });
    const state = arena(mech({ id: "A" }), target);
    const r = resolved(resolve({ state, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([8, 3, 4])), actorId: "A", effects: {} }));
    const dmg = r.steps.find((s) => s.op === "damage")!;
    // 3+4 = 7, doubled → 14.
    expect(dmg.op === "damage" && dmg.preMitigation).toBe(14);
    expect(dmg.op === "damage" && dmg.final).toBe(14);
  });

  test("Exposed does NOT double burn damage", () => {
    const burnWeapon: WeaponProfile = { ...KINETIC_2D6, id: "w_burn", damage: { count: 2, sides: 6, bonus: 0, type: "burn" } };
    const target = mech({ id: "B", over: {}, cur: {}, weapons: [KINETIC_2D6], statuses: [{ name: "Exposed", expiry: { kind: "until_removed" } }] });
    const state = arena(mech({ id: "A", over: {}, cur: {}, weapons: [burnWeapon] }), target);
    const r = resolved(resolve({ state, intent: ATTACK({ weapon: "w_burn" }), input: diceInputSource(scriptedDiceSource([8, 3, 4])), actorId: "A", effects: {} }));
    const dmg = r.steps.find((s) => s.op === "damage")!;
    expect(dmg.op === "damage" && dmg.preMitigation).toBe(7); // not doubled.
  });
});

// ── overkill heat cascading into overheating ────────────────────────────────────────

describe("A3 overheating via overkill", () => {
  test("overkill heat that exceeds the wielder's cap rolls the Overheating table", () => {
    // A at heat 6 (the cap), overkill weapon. Overkill rerolls 1s → heat. With heat already
    // at the cap, any overkill heat exceeds it → overheating check.
    const overkillW: WeaponProfile = { ...KINETIC_2D6, id: "w_ok", overkill: true };
    const state = arena(mech({ id: "A", over: {}, cur: { heat: 6 }, weapons: [overkillW] }), mech({ id: "B" }));
    // d20=8 hit; overkill rolls 2d6 — script a 1 (reroll → heat) then its reroll (5), plus
    // the second die (4): overkill draws [1, 5, 4] → one reroll → 1 heat. Heat 6 over cap 6
    // → take 1 stress, overheating check (1d6 = 5 → Emergency Shunt/Impaired on A).
    const r = resolved(resolve({ state, intent: ATTACK({ weapon: "w_ok" }), input: diceInputSource(scriptedDiceSource([8, 1, 5, 4, /*overheat*/ 5])) }));
    const tc = r.steps.find((s) => s.op === "table_check");
    expect(tc && tc.op === "table_check" && tc.kind).toBe("overheating");
    expect(r.steps.find((s) => s.op === "stress_delta")).toMatchObject({ target: "A", delta: -1 });
  });
});
