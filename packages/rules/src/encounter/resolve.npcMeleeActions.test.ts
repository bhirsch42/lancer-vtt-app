/**
 * **NPC-flavored melee-action params** — Grapple, Ram, and
 * Improvised Attack are the SAME shipped attack-spine mechanics an NPC and a PC both fire through
 * (`resolve.grapple.test.ts` / `resolve.ram.test.ts` / `resolve.improvisedAttack.test.ts` cover the
 * shared behavior); this file only proves the NPC-specific parameterization `selectWeapon`'s
 * `npcMeleeActionProfile` stamps on at select-time:
 *
 *   1. An NPC attacker's to-hit uses the RAW flat **tier accuracy bonus** (`+1/2/3`, Core p.280) on
 *      `attackBonus` — NOT its own `base.attackBonus` (weapon Accuracy, a different RAW figure) and
 *      NOT added on top of it.
 *   2. Improvised Attack deals the RAW flat **tier damage** (`3/4/6`) for an NPC attacker instead of
 *      the PC's rolled 1d6 — a single `damage` step with no extra dice draw (the shipped zero-count
 *      flat-bonus path, same as any other frozen NPC weapon).
 *   3. Ram/Grapple keep their no-damage shape for an NPC attacker too (only `attackBonus` changes).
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

const GM = "gm";
const EFFECTS: EffectsConfig = {};

type NpcArgs = {
  id: string;
  pos: Combatant["pos"];
  tier?: 1 | 2 | 3;
  /** A deliberately large weapon-Accuracy figure — proves it's NOT what lands on the melee action. */
  attackBonus?: number;
  evasion?: number;
};
function npc(args: NpcArgs): Combatant {
  const { id, pos, tier = 1, attackBonus = 99, evasion = 8 } = args;
  return {
    id,
    kind: "npc",
    name: id,
    tier,
    base: {
      maxHp: 10, armor: 0,
      evasion,
      edef: 8,
      speed: 3,
      size: 1,
      // Mirrors `spawnNpc`: the imposed DC is the class's own printed per-tier Save
      // Target — the class block's own `stats.save` — never the deleted `10 + tier` formula
      // (`decisions/0163`).
      saveTarget: 8,
      attackBonus,
      maxStructure: 1,
      maxStress: 1,
      noCrits: true,
      allegiance: "npc",
    },
    current: { hp: 10, heat: 0, structure: 1, stress: 1 },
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

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
  ...over,
});

describe("NPC Grapple/Ram — the flat tier accuracy bonus (+1/2/3), never the NPC's own weapon Accuracy", () => {
  test("tier 1 NPC: d20=7 + tier-bonus(+1) = 8 == evasion 8 → HIT (its base.attackBonus 99 is ignored)", () => {
    const s = arena(npc({ id: "A", pos: hexCell(0, 0, 0), tier: 1 }), npc({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(
      resolve({ state: s, intent: ATTACK("act_grapple"), input: diceInputSource(scriptedDiceSource([7])), actorId: "gm", effects: EFFECTS }),
    );
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "hit", total: 8 });
  });

  test("tier 3 NPC: d20=5 + tier-bonus(+3) = 8 == evasion 8 → HIT", () => {
    const s = arena(npc({ id: "A", pos: hexCell(0, 0, 0), tier: 3 }), npc({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(
      resolve({ state: s, intent: ATTACK("act_ram"), input: diceInputSource(scriptedDiceSource([5])), actorId: "gm", effects: EFFECTS }),
    );
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "hit", total: 8 });
  });

  test("tier 2 NPC: d20=7 + tier-bonus(+2) = 9 < evasion 10 → MISS (proves the bonus is +2, not the 99 weapon Accuracy)", () => {
    const s = arena(
      npc({ id: "A", pos: hexCell(0, 0, 0), tier: 2 }),
      npc({ id: "B", pos: hexCell(1, 0, -1), evasion: 10 }),
    );
    const r = resolved(
      resolve({ state: s, intent: ATTACK("act_grapple"), input: diceInputSource(scriptedDiceSource([7])), actorId: "gm", effects: EFFECTS }),
    );
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss", total: 9 });
  });

  test("Ram/Grapple still deal NO weapon damage for an NPC attacker — only attackBonus changed", () => {
    const s = arena(npc({ id: "A", pos: hexCell(0, 0, 0), tier: 2 }), npc({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(
      resolve({ state: s, intent: ATTACK("act_grapple"), input: diceInputSource(scriptedDiceSource([10])), actorId: "gm", effects: EFFECTS }),
    );
    expect(r.steps.some((x) => x.op === "damage")).toBe(false);
  });
});

describe("NPC Improvised Attack — the flat RAW tier damage (3/4/6), not the PC's rolled 1d6", () => {
  test("tier 1 NPC hit deals a flat 3 kinetic damage, no extra dice draw", () => {
    const s = arena(npc({ id: "A", pos: hexCell(0, 0, 0), tier: 1 }), npc({ id: "B", pos: hexCell(1, 0, -1) }));
    // Only ONE scripted value: the to-hit roll. A rolled-damage path would need a second draw and
    // `scriptedDiceSource` throws on running out — proving the flat path draws no damage dice.
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK("act_improvised_attack"),
        input: diceInputSource(scriptedDiceSource([15])),
        actorId: "gm",
        effects: EFFECTS,
      }),
    );
    const dmg = r.steps.find((x) => x.op === "damage");
    expect(dmg).toMatchObject({ final: 3, dtype: "kinetic" });
  });

  test("tier 2 NPC hit deals a flat 4", () => {
    const s = arena(npc({ id: "A", pos: hexCell(0, 0, 0), tier: 2 }), npc({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK("act_improvised_attack"),
        input: diceInputSource(scriptedDiceSource([15])),
        actorId: "gm",
        effects: EFFECTS,
      }),
    );
    expect(r.steps.find((x) => x.op === "damage")).toMatchObject({ final: 4, dtype: "kinetic" });
  });

  test("tier 3 NPC hit deals a flat 6", () => {
    const s = arena(npc({ id: "A", pos: hexCell(0, 0, 0), tier: 3 }), npc({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK("act_improvised_attack"),
        input: diceInputSource(scriptedDiceSource([15])),
        actorId: "gm",
        effects: EFFECTS,
      }),
    );
    expect(r.steps.find((x) => x.op === "damage")).toMatchObject({ final: 6, dtype: "kinetic" });
  });

  test("a PC attacker through the same weapon id still rolls 1d6 (unaffected — the branch is NPC-only)", () => {
    const mechA: Combatant = {
      id: "A",
      kind: "mech",
      name: "A",
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 13, attackBonus: 2, weapons: [], allegiance: "pc" },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos: hexCell(0, 0, 0),
    };
    const mechB: Combatant = { ...mechA, id: "B", pos: hexCell(1, 0, -1) };
    const s = arena(mechA, mechB);
    // to-hit d20=10 (+2 = 12 ≥ evasion 8 → HIT), then a damage die draw (1d6=4).
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK("act_improvised_attack"),
        input: diceInputSource(scriptedDiceSource([10, 4])),
        actorId: "gm",
        effects: EFFECTS,
      }),
    );
    expect(r.steps.find((x) => x.op === "damage")).toMatchObject({ final: 4, dtype: "kinetic" });
  });
});
