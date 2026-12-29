/**
 * **Ram** — the melee control action resolved
 * through the attack spine (the `act_invade` pattern, melee analogue). `request_attack
 * { weapon: "act_ram" }` rolls d20 + attack bonus vs **Evasion** (non-tech), emits **no weapon
 * damage**, and on a hit fires its on-hit overlay consequence:
 *
 *   1. **Prone is automatic** — `status_add` Prone, NO save (RAW Ram grants none).
 *   2. **The 1-space push is optional** — a `choose` round-trip whose recorded `ram_push`
 *      answer drives it: `push` emits a `forced_move dist:1 away_from:attacker`; the default
 *      (no recorded answer → first option `no_push`) emits nothing. RAW "may also choose" → off.
 *   3. **No weapon-damage step** — Ram is positional/status, not damage (like a tech attack).
 *
 * Plus the two pre-roll gates the room runs (the economy verdicts, before any dice):
 *   4. **Size** (`checkRamSize`) — RAW "the same SIZE or smaller": a larger target is rejected.
 *   5. **Adjacency** (`checkAttackRange`) — Ram's synthetic threat-1 reach gates "an adjacent
 *      character" through the SHARED range gate (no bespoke adjacency check).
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
import { checkRamSize, checkAttackRange } from "./economy";

const GM = "gm";
const EFFECTS: EffectsConfig = {}; // the default seed overlay, non-interactive (recorded choices).

type MechArgs = {
  id: string;
  pos: Combatant["pos"];
  size?: number;
  evasion?: number;
};
function mech(args: MechArgs): Combatant {
  const { id, pos, size = 1, evasion = 8 } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion, edef: 8, speed: 4, size, saveTarget: 13, attackBonus: 2, weapons: [], allegiance: "pc" },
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

const RAM = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: "act_ram",
  accuracy: 0,
  ...over,
});

// to-hit d20=10 → 10 + attackBonus 2 = 12 ≥ evasion 8 → HIT. Ram emits NO damage and Prone
// needs NO save, so the to-hit die is the ONLY draw — keeps the script deterministic.
const DICE_HIT = () => diceInputSource(scriptedDiceSource([10]));
// to-hit d20=2 → 2 + 2 = 4 < evasion 8 → MISS.
const DICE_MISS = () => diceInputSource(scriptedDiceSource([2]));

describe("Ram — the attack spine, vs Evasion, no weapon damage", () => {
  test("a hit knocks the target PRONE — automatic, no save, NO damage step", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(resolve({ state: s, intent: RAM(), input: DICE_HIT(), actorId: "atk", effects: EFFECTS }));
    const ops = r.steps.map((x) => x.op);
    // to_hit + the Prone apply; NO `damage`/`hp_delta` (Ram is positional/status), NO `save`.
    expect(ops).toEqual(["to_hit", "status_add"]);
    expect(r.steps.find((x) => x.op === "status_add")).toMatchObject({ status: "Prone", target: "B" });
    expect(r.steps.some((x) => x.op === "damage")).toBe(false);
    // The to-hit was checked vs Evasion (a melee attack), not E-DEFENSE.
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ vs: "evasion", result: "hit" });
  });

  test("--push (ram_push=push) adds a 1-space forced_move directly away from the attacker", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(
      resolve({ state: s, intent: RAM({ choices: { ram_push: "push" } }), input: DICE_HIT(), actorId: "atk", effects: EFFECTS }),
    );
    const ops = r.steps.map((x) => x.op);
    expect(ops).toEqual(["to_hit", "status_add", "forced_move"]);
    // B is one cell east of A → a 1-space push lands it one further cell east (away from A).
    expect(r.steps.find((x) => x.op === "forced_move")).toMatchObject({
      op: "forced_move",
      target: "B",
      from: hexCell(1, 0, -1),
      to: hexCell(2, 0, -2),
      distance: 1,
    });
  });

  test("no push choice → default OFF (first option no_push): Prone only, no forced_move", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(resolve({ state: s, intent: RAM(), input: DICE_HIT(), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
  });

  test("a miss applies nothing — no Prone, no push", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(
      resolve({ state: s, intent: RAM({ choices: { ram_push: "push" } }), input: DICE_MISS(), actorId: "atk", effects: EFFECTS }),
    );
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit"]);
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss" });
  });
});

describe("Ram — the pre-roll gates (the economy verdicts the room runs before any dice)", () => {
  test("Size gate: a LARGER target (Size 2 > attacker Size 1) is rejected", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0), size: 1 }), mech({ id: "B", pos: hexCell(1, 0, -1), size: 2 }));
    const v = checkRamSize({ state: s, attacker: "A", target: "B" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("same Size or smaller");
  });

  test("Size gate: an equal/smaller target is allowed", () => {
    const equal = arena(mech({ id: "A", pos: hexCell(0, 0, 0), size: 2 }), mech({ id: "B", pos: hexCell(1, 0, -1), size: 2 }));
    expect(checkRamSize({ state: equal, attacker: "A", target: "B" }).ok).toBe(true);
    const smaller = arena(mech({ id: "A", pos: hexCell(0, 0, 0), size: 2 }), mech({ id: "B", pos: hexCell(1, 0, -1), size: 1 }));
    expect(checkRamSize({ state: smaller, attacker: "A", target: "B" }).ok).toBe(true);
  });

  test("Adjacency gate: a NON-adjacent target is rejected (Ram's threat-1 reach via checkAttackRange)", () => {
    // B three cells east of A → range 3 > Ram's reach 1 → rejected.
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(3, 0, -3) }));
    const v = checkAttackRange({ state: s, attacker: "A", target: "B", weapon: "act_ram" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("outside");
  });

  test("Adjacency gate: an adjacent target passes", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    expect(checkAttackRange({ state: s, attacker: "A", target: "B", weapon: "act_ram" }).ok).toBe(true);
  });
});
