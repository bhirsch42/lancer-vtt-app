/**
 * The **damage-scope mitigate no-op** + the **unified resistant read** — the two reserved
 * read-sites built on top of the Brace/immunity facet:
 *
 *  (a) A target immune to `dtype` (Stay of Execution, etc.) never takes an `hp_delta` —
 *      the `damage` step still records what WOULD have been dealt (`immune: true` — a note,
 *      not a zero), but no `hp_delta`/cascade/`burn_set` step lands.
 *  (b) `resistant = builtin outcome (Brace) ∨ folded target resistance facet`
 *      — Brace stays the permanent built-in; a folded `resistance` grant (Argonaut
 *      Shield, etc.) halves through the SAME mitigate call even with no Brace answer.
 *  (c) Shredded gates that whole disjunction shut, on BOTH damage branches — the last
 *      suite in this file, which doubles as the seam pin for the `ignoreTargetArmor`
 *      thread each branch carries (see its own doc comment).
 *
 * The room-level end-to-end proof (GM `apply_status` → attack → undo) lives in
 * `backend/src/encounterRoom.test.ts`'s "Stay of Execution" suite; this file is the pure
 * resolver-tier floor, driving `resolve()` directly against a synthetic overlay.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";
import { SEED_OVERLAY, type LoadedOverlay } from "./effects";

const KINETIC_2D6: WeaponProfile = {
  id: "w_kinetic",
  name: "Kinetic 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function unit(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = [KINETIC_2D6]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(attacker: Combatant, target: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [attacker, target]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function dmgStep(r: Resolved): DamageStep {
  const d = r.steps.find((s) => s.op === "damage");
  if (!d || d.op !== "damage") throw new Error("no damage step");
  return d;
}

/** A synthetic overlay entry granting damage-scope immunity (all types). */
const IMMUNE_OVERLAY: LoadedOverlay = {
  "All-Immune": { id: "All-Immune", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "damage" }] } }] },
};

/** A synthetic overlay entry granting Resistance to all damage (Argonaut-Shield-shaped). */
const RESISTANT_OVERLAY: LoadedOverlay = {
  "All-Resistant": { id: "All-Resistant", effects: [{ kind: "modifier", mod: { resistance: "all" } }] },
};

describe("the mitigate read-site: damage-scope Immunity suppresses hp_delta ENTIRELY (decision 8)", () => {
  test("an immune target takes NO hp_delta at all — a no-op, not a mitigated zero", () => {
    const target = unit("B", {}, [KINETIC_2D6]);
    target.statuses = [{ name: "All-Immune", expiry: { kind: "until_removed" } }];
    const state = arena(unit("A"), target);
    const r = resolved(
      resolve({
        state,
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([15, 4, 4])), // to-hit 15 (hit), damage 4+4=8
        effects: { overlay: IMMUNE_OVERLAY },
      }),
    );
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(false);
    const d = dmgStep(r);
    expect(d.immune).toBe(true);
    expect(d.preMitigation).toBe(8); // the roll is still recorded (audit trail)...
    // ...but nothing was applied to HP.
    expect(r.warnings.some((w) => w.includes("IMMUNE"))).toBe(true);
  });

  test("a NON-immune target of the same attack takes the ordinary hp_delta (contrast)", () => {
    const state = arena(unit("A"), unit("B"));
    const r = resolved(
      resolve({
        state,
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([15, 4, 4])),
        effects: { overlay: IMMUNE_OVERLAY }, // the overlay exists but B carries no status
      }),
    );
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(true);
    expect(dmgStep(r).immune).toBeUndefined();
  });

  test("a Reliable weapon's floor damage against an immune target is ALSO suppressed (the reliable-miss mitigate path)", () => {
    const reliableWeapon: WeaponProfile = { ...KINETIC_2D6, id: "w_reliable", reliable: 3 };
    const target = unit("B", {}, [KINETIC_2D6]);
    target.statuses = [{ name: "All-Immune", expiry: { kind: "until_removed" } }];
    const state = arena(unit("A", {}, [reliableWeapon]), target);
    const r = resolved(
      resolve({
        state,
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([1])), // to-hit d20=1 → a guaranteed MISS
        effects: { overlay: IMMUNE_OVERLAY },
      }),
    );
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(false);
    expect(dmgStep(r).immune).toBe(true);
  });
});

describe("the mitigate read-site: resistant = Brace's built-in outcome ∨ the folded resistance facet (decision 5)", () => {
  test("a folded resistance grant halves damage even with NO Brace answer (decline/no offer)", () => {
    const target = unit("B", {}, [KINETIC_2D6]);
    target.statuses = [{ name: "All-Resistant", expiry: { kind: "until_removed" } }];
    const state = arena(unit("A"), target);
    // No turn in progress → Brace is never even offered (gatherReaction's own gate); the
    // resistance facet is the ONLY source of `resistant` here.
    const r = resolved(
      resolve({
        state,
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([15, 3, 4])), // to-hit 15 (hit), damage 3+4=7
        effects: { overlay: RESISTANT_OVERLAY },
      }),
    );
    const d = dmgStep(r);
    expect(d.resisted).toBe(true);
    expect(d.final).toBe(4); // ceil(7/2) = 4 (Golden Rule II — round up)
  });

  test("a Reliable weapon's floor damage is ALSO resisted by the folded facet", () => {
    const reliableWeapon: WeaponProfile = { ...KINETIC_2D6, id: "w_reliable", reliable: 5 };
    const target = unit("B", {}, [KINETIC_2D6]);
    target.statuses = [{ name: "All-Resistant", expiry: { kind: "until_removed" } }];
    const state = arena(unit("A", {}, [reliableWeapon]), target);
    const r = resolved(
      resolve({
        state,
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([1])), // guaranteed miss → the Reliable floor (5) applies
        effects: { overlay: RESISTANT_OVERLAY },
      }),
    );
    const d = dmgStep(r);
    expect(d.resisted).toBe(true);
    expect(d.final).toBe(3); // ceil(5/2) = 3
  });

  test("no resistance facet + no Brace ⇒ full damage (the baseline, unaffected)", () => {
    const state = arena(unit("A"), unit("B"));
    const r = resolved(
      resolve({
        state,
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([15, 3, 4])),
        effects: { overlay: RESISTANT_OVERLAY }, // overlay exists but B carries no status
      }),
    );
    const d = dmgStep(r);
    expect(d.resisted).toBe(false);
    expect(d.final).toBe(7);
  });
});

// ── Shredded gates the WHOLE resistant disjunction shut, at both damage seams ──────────────

/**
 * The seed overlay (for Shredded's `ignoreTargetArmor` modifier) PLUS the synthetic
 * all-types resistance grant. A caller-supplied `overlay` REPLACES the seed rather than
 * merging with it, so a fixture that needs both has to spread them together.
 */
const SHREDDED_PLUS_RESISTANT: LoadedOverlay = { ...SEED_OVERLAY, ...RESISTANT_OVERLAY };

const SHREDDED = { name: "Shredded", expiry: { kind: "until_removed" } } as const;
const ALL_RESISTANT = { name: "All-Resistant", expiry: { kind: "until_removed" } } as const;

/**
 * Shredded (RAW Core p.78 — "don't benefit from ARMOR or RESISTANCE") suppresses Resistance
 * from **every** source, not just Brace's built-in one, and each damage branch reads that
 * suppression through its own thread of the same S3 facet:
 *
 *  - the **hit** branch passes it across the stage seam as `applyHitDamage`'s
 *    `ignoreTargetArmor` option, which reaches `applyDamageInstance`'s
 *    `!ignoreTargetArmor && (reaction.resistant || foldedResistance(…))`;
 *  - the **Reliable-floor miss** branch reads the same facet in its own
 *    `!ignoreTargetArmor && foldedResistance(…)`.
 *
 * `resolve.brace.test.ts` covers the FIRST disjunct of the hit branch's gate (Shredded ×
 * Brace's built-in `resistant`). These two pin the SECOND disjunct — the folded grant — on
 * both branches, which is what makes the suppression measurable when no reaction window is
 * even open. **They are also the deliberate seam pins for the threading itself**: dropping or
 * inverting the value between `resolveSingleTarget` and the damage application turns them red,
 * which is the regression the differential corpus of the `resolve-single-target-decomposition`
 * refactor was measured to be blind to (no corpus case crosses Shredded with a live Resistance
 * source).
 */
describe("Shredded suppresses the FOLDED resistance grant too, on both damage branches (RAW Core p.78)", () => {
  test("a HIT on a Shredded target ignores its folded resistance grant: 7 lands unhalved", () => {
    const target = unit("B", {}, [KINETIC_2D6]);
    target.statuses = [SHREDDED, ALL_RESISTANT];
    const state = arena(unit("A"), target);
    // Same fixture as "a folded resistance grant halves damage even with NO Brace answer"
    // above (7 → 4) with Shredded added: here the SAME grant produces no halving at all.
    const r = resolved(
      resolve({
        state,
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([15, 3, 4])), // to-hit 15 (hit), damage 3+4=7
        effects: { overlay: SHREDDED_PLUS_RESISTANT },
      }),
    );
    const d = dmgStep(r);
    expect(d.resisted).toBe(false);
    expect(d.final).toBe(7);
  });

  test("a Reliable-floor MISS on a Shredded target ignores it too: the floor of 5 lands unhalved", () => {
    const reliableWeapon: WeaponProfile = { ...KINETIC_2D6, id: "w_reliable", reliable: 5 };
    const target = unit("B", {}, [KINETIC_2D6]);
    target.statuses = [SHREDDED, ALL_RESISTANT];
    const state = arena(unit("A", {}, [reliableWeapon]), target);
    // Same fixture as "a Reliable weapon's floor damage is ALSO resisted by the folded facet"
    // above (5 → 3) with Shredded added.
    const r = resolved(
      resolve({
        state,
        intent: ATTACK,
        input: diceInputSource(scriptedDiceSource([1])), // guaranteed miss → the Reliable floor (5)
        effects: { overlay: SHREDDED_PLUS_RESISTANT },
      }),
    );
    const d = dmgStep(r);
    expect(d.resisted).toBe(false);
    expect(d.final).toBe(5);
  });
});
