/**
 * **Grapple** — the melee control action
 * resolved through the attack spine, the exact `act_ram` shape minus its Size gate and damage.
 * `request_attack { weapon: "act_grapple" }` rolls d20 + attack bonus vs **Evasion** (non-tech),
 * emits **no weapon damage**, and on a hit binds both parties:
 *
 *   1. **Both get a `Grappled` marker, mutually partner-stamped** — the target's marker carries
 *      `partner: "A"` (the attacker), the attacker's marker carries `partner: "B"` (the target).
 *   2. **Both get real `Engaged`** — free math via the already-shipped `ENGAGED` overlay entry.
 *   3. **No weapon-damage step** — Grapple is positional/status, not damage.
 *   4. **No Size gate** — unlike Ram, a larger (or smaller) target is still a legal Grapple.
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
import { checkAttackRange } from "./economy";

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

const GRAPPLE = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: "act_grapple",
  accuracy: 0,
  ...over,
});

// to-hit d20=10 → 10 + attackBonus 2 = 12 ≥ evasion 8 → HIT. Grapple emits no damage/save, so
// the to-hit die is the ONLY draw — keeps the script deterministic.
const DICE_HIT = () => diceInputSource(scriptedDiceSource([10]));
// to-hit d20=2 → 2 + 2 = 4 < evasion 8 → MISS.
const DICE_MISS = () => diceInputSource(scriptedDiceSource([2]));

describe("Grapple — the attack spine, vs Evasion, no weapon damage", () => {
  test("a hit binds both: Grappled (partner-stamped) + Engaged on attacker AND target", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(resolve({ state: s, intent: GRAPPLE(), input: DICE_HIT(), actorId: "atk", effects: EFFECTS }));
    const ops = r.steps.map((x) => x.op);
    expect(ops).toEqual(["to_hit", "status_add", "status_add", "status_add", "status_add"]);
    expect(r.steps.some((x) => x.op === "damage" || x.op === "hp_delta")).toBe(false);
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ vs: "evasion", result: "hit" });

    const adds = r.steps.filter((x) => x.op === "status_add");
    const targetGrapple = adds.find((x) => x.status === "Grappled" && "target" in x && x.target === "B");
    const attackerGrapple = adds.find((x) => x.status === "Grappled" && "target" in x && x.target === "A");
    expect(targetGrapple).toMatchObject({ status: "Grappled", target: "B", partner: "A" });
    expect(attackerGrapple).toMatchObject({ status: "Grappled", target: "A", partner: "B" });

    const targetEngaged = adds.find((x) => x.status === "Engaged" && "target" in x && x.target === "B");
    const attackerEngaged = adds.find((x) => x.status === "Engaged" && "target" in x && x.target === "A");
    expect(targetEngaged).toMatchObject({ status: "Engaged", target: "B" });
    expect(attackerEngaged).toMatchObject({ status: "Engaged", target: "A" });
  });

  test("a miss applies nothing — no Grappled, no Engaged", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    const r = resolved(resolve({ state: s, intent: GRAPPLE(), input: DICE_MISS(), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit"]);
    expect(r.steps.find((x) => x.op === "to_hit")).toMatchObject({ result: "miss" });
  });
});

describe("Grapple — the pre-roll gates (no Size gate, unlike Ram)", () => {
  test("a LARGER target is still a legal Grapple (no Size gate)", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0), size: 1 }), mech({ id: "B", pos: hexCell(1, 0, -1), size: 2 }));
    const r = resolved(resolve({ state: s, intent: GRAPPLE(), input: DICE_HIT(), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.some((x) => x.op === "status_add" && x.status === "Grappled")).toBe(true);
  });

  test("Adjacency gate: a NON-adjacent target is rejected (Grapple's threat-1 reach via checkAttackRange)", () => {
    // B three cells east of A → range 3 > Grapple's reach 1 → rejected.
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(3, 0, -3) }));
    const v = checkAttackRange({ state: s, attacker: "A", target: "B", weapon: "act_grapple" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("outside");
  });

  test("Adjacency gate: an adjacent target passes", () => {
    const s = arena(mech({ id: "A", pos: hexCell(0, 0, 0) }), mech({ id: "B", pos: hexCell(1, 0, -1) }));
    expect(checkAttackRange({ state: s, attacker: "A", target: "B", weapon: "act_grapple" }).ok).toBe(true);
  });
});
