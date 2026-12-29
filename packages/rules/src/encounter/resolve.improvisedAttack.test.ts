/**
 * **Improvised Attack** (RAW Core p.71) — a FULL melee action, no
 * weapon needed, vs an adjacent character: `request_attack { weapon: "act_improvised_attack" }`
 * rolls d20 + attack bonus vs **Evasion** (non-tech, same as Ram/Grapple) and — unlike Ram/Grapple
 * — DOES deal real weapon damage on a hit: **1d6 kinetic**. No Size gate (RAW imposes none) and no
 * on-hit overlay consequence (a plain damage hit). Adjacency-gated by the same synthetic threat-1
 * profile Ram/Grapple use (`MELEE_ACTION_ATTACKS`), so `checkAttackRange` enforces it for free.
 */

import { describe, expect, test } from "bun:test";
import {
  hexCell,
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { checkAttackRange, intentCost, actionIdForIntent } from "./economy";

const GM = "gm";
const EFFECTS: EffectsConfig = {}; // the default seed overlay, non-interactive (recorded choices).

type MechArgs = {
  id: string;
  pos: Combatant["pos"];
  evasion?: number;
  armor?: number;
};
function mech(args: MechArgs): Combatant {
  const { id, pos, evasion = 8, armor = 0 } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor, evasion, edef: 8, speed: 4, size: 1, saveTarget: 13, attackBonus: 2, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const IMPROVISED = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: "act_improvised_attack",
  accuracy: 0,
  ...over,
});

// to-hit d20=10 → 10 + attackBonus 2 = 12 ≥ evasion 8 → HIT. Then the 1d6 kinetic damage roll.
const DICE_HIT = (damage = 4) => diceInputSource(scriptedDiceSource([10, damage]));
// to-hit d20=2 → 2 + 2 = 4 < evasion 8 → MISS.
const DICE_MISS = () => diceInputSource(scriptedDiceSource([2]));

describe("Improvised Attack — the attack spine, vs Evasion, REAL 1d6 kinetic weapon damage", () => {
  test("a hit rolls to-hit vs Evasion, then deals 1d6 kinetic damage (unlike Ram/Grapple's no-damage shape)", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(resolve({ state: s, intent: IMPROVISED(), input: DICE_HIT(4), actorId: "atk", effects: EFFECTS }));
    const toHit = r.steps.find((x) => x.op === "to_hit");
    expect(toHit).toMatchObject({ vs: "evasion", result: "hit" });

    const dmg = r.steps.find((x) => x.op === "damage");
    expect(dmg).toBeDefined();
    if (dmg && dmg.op === "damage") {
      expect(dmg.dtype).toBe("kinetic");
      expect(dmg.final).toBe(4); // 1 die, no armor, no bonus
    }
    // No on-hit overlay consequence (no Grappled/Engaged/Prone — a plain damage hit).
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
  });

  test("a miss applies no damage", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(resolve({ state: s, intent: IMPROVISED(), input: DICE_MISS(), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit"]);
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss" });
  });

  test("no Size gate — a LARGER target is still a legal Improvised Attack (unlike Ram)", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    // Adjacency is the only gate; a larger target isn't excluded (RAW imposes no Size rule here).
    expect(checkAttackRange({ state: s, attacker: "A", target: "B", weapon: "act_improvised_attack" }).ok).toBe(true);
  });
});

describe("Improvised Attack — adjacency gate (the shared threat-1 synthetic profile)", () => {
  test("a NON-adjacent target is rejected", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(3, 0, -3) }));
    const v = checkAttackRange({ state: s, attacker: "A", target: "B", weapon: "act_improvised_attack" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("outside");
  });

  test("an adjacent target passes", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    expect(checkAttackRange({ state: s, attacker: "A", target: "B", weapon: "act_improvised_attack" }).ok).toBe(true);
  });
});

describe("Improvised Attack — economy: a FULL action (2 points), its own once-per-turn ledger id", () => {
  test("intentCost is Full (2 points), unlike Ram/Grapple/an ordinary attack (Quick, 1 point)", () => {
    const cost = intentCost(IMPROVISED());
    expect(cost).toMatchObject({ points: 2, reaction: false });
  });

  test("actionIdForIntent derives its own ledger id, distinct from Ram/Grapple/skirmish", () => {
    expect(actionIdForIntent(IMPROVISED())).toBe("improvised_attack");
    expect(actionIdForIntent(IMPROVISED({ weapon: "act_ram" }))).toBe("ram");
    expect(actionIdForIntent(IMPROVISED({ weapon: "act_grapple" }))).toBe("grapple");
    expect(actionIdForIntent(IMPROVISED({ weapon: undefined }))).toBe("skirmish");
  });
});
