/**
 * **The `{TARGET_COUNT}` binding** (`npc-features-fielded-roster`, the area fan-out tock) — the
 * area fan-out's settled target count, exposed to authored content two ways:
 *
 *   - as a **magnitude binding** — `TargetCountScaledAmount`, the third `MagnitudeValue` variant
 *     beside `StatScaledAmount`/`TierScaledAmount`, authored as
 *     `{ targetCount: "all" | "beyond_first", mult?, add? }` and resolved at INTERPRET time by
 *     `resolveMagnitude` off `EffectContext.targetCount`;
 *   - as a **match fact** — `AttackMatch.targetCount` (a `MatchScalar`) against
 *     `AttackEvent.targetCount`.
 *
 * The content this exists for is the Bombard's **Cluster Munitions** (`npcf_cluster_munitions_
 * bombard`, Core p.294): *"[rules text omitted]
 * ."* That is the PRODUCT of two bindings, which is why `mult` accepts a
 * `TierScaledAmount` — `{ targetCount: "beyond_first", mult: { tier: [2, 3, 4] } }`.
 *
 * **Every proof here runs the REAL vector** — `resolve()` over a real Blast weapon whose overlay
 * entry carries the clause, fanning out over real placed combatants — never a hand-built
 * `EffectContext`. The discriminating half matters as much as the positive one: each scaling
 * test is paired with a shape where the count differs, so a clause that ignored the binding and
 * emitted a constant would fail.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Cell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved } from "./resolve";
import { parseOverlayEntry, type OverlayEntry } from "./effects";

/** A Blast 2 weapon — 1d6 explosive, Range 10. The fan-out carrier for every scaling proof. */
const CLUSTER_MORTAR: WeaponProfile = {
  id: "mw_cluster_mortar",
  name: "Cluster Mortar",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }],
};

/** The same weapon with NO area template — the single-target spine's control. */
const CLUSTER_RIFLE: WeaponProfile = {
  ...CLUSTER_MORTAR,
  id: "mw_cluster_rifle",
  name: "Cluster Rifle",
  range: [{ kind: "range", val: 10 }],
};

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

/** A placed Size-1 combatant: attackBonus 0 (the d20 face IS the to-hit total) vs evasion 8, armor 0. */
function placed(id: string, pos: Cell, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: {
      maxHp: 30,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      saveTarget: 11,
      attackBonus: 0,
      weapons,
      allegiance: "pc",
    },
    current: { hp: 30, heat: 0 },
    statuses: [],
  };
}

/**
 * The attacker, as a TIER-2 NPC — always `"A"`, the one attacker every case in this file fields.
 * Tier is a top-level `Combatant` field (captured at spawn), and it is what
 * `{ mult: { tier: [2, 3, 4] } }` indexes — tier 2 ⇒ the multiplier is 3. (The id is fixed rather
 * than a parameter to stay inside `CODE_STYLE.md`'s hard-gated `max-params` rule; every call site
 * passed `"A"`.)
 */
function npcAttacker(pos: Cell, weapons: WeaponProfile[], tier: 1 | 2 | 3 = 2): Combatant {
  const c = placed("A", pos, weapons);
  return { ...c, kind: "npc", tier, base: { ...c.base, allegiance: "npc" } };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** Wall a cell sight-blocking, so the LoS exclusion drops a target the template still catches. */
function wallCell(s: EncounterState, cell: Cell): EncounterState {
  return unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell, terrain: customTerrainCell({ blocksSight: true }) })).state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

/** The ids the resolution actually rolled a to-hit against — the fan-out's true target set. */
function toHitTargets(r: Resolved): string[] {
  return r.steps.filter((s): s is ToHitStep => s.op === "to_hit").map((s) => s.target);
}

/**
 * Every `damage` step attributed to one target, in step order: the weapon's own instance first,
 * then any rider an on-hit trigger fired. A `damage` step carries no `target` of its own, so the
 * enclosing `to_hit` is what says whose damage it is (the fan-out emits one contiguous run per
 * caught target) — the same attribution `resolve.aoe.test.ts` uses.
 */
function damageStepsFor(r: Resolved, target: string): DamageStep[] {
  const out: DamageStep[] = [];
  let seen = false;
  for (const s of r.steps) {
    if (s.op === "to_hit") seen = (s as ToHitStep).target === target;
    if (s.op === "damage" && seen) out.push(s as DamageStep);
  }
  return out;
}

/** The signed HP change a target took across the whole resolution. */
function hpDelta(r: Resolved, target: string): number {
  return r.steps
    .filter((s) => s.op === "hp_delta" && (s as { target: string }).target === target)
    .reduce((a, s) => a + (s as { delta: number }).delta, 0);
}

/** The rider's `final` for one target, or `undefined` when the clause emitted no rider at all. */
function riderFinalFor(r: Resolved, target: string): number | undefined {
  return damageStepsFor(r, target)[1]?.final;
}

const blastAt = (x: number, y: number, weapon = "mw_cluster_mortar"): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "cell", cell: sq(x, y) },
  weapon,
  accuracy: 0,
});

/** An on-hit rider whose flat magnitude is the named `{TARGET_COUNT}` shape. */
function riderOverlay(weaponId: string, amount: unknown): Record<string, OverlayEntry> {
  return {
    [weaponId]: {
      id: weaponId,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          effect: [{ op: "extra_damage", amount, dtype: "explosive", target: "target" } as never],
        },
      ],
    } as OverlayEntry,
  };
}

/** Cluster Munitions' own shape: `+{2/3/4} … for each target beyond the first`. */
const CLUSTER_MUNITIONS_AMOUNT = { targetCount: "beyond_first", mult: { tier: [2, 3, 4] } };

// Shared pool for a 1d6 weapon = 1 base draw + 1 crit-extension draw, taken ONCE upfront; then
// one d20 per caught target, in id order. The riders here are flat (no `dice`), so they draw none.
const dice = (...faces: number[]) => diceInputSource(scriptedDiceSource(faces));

describe("the {TARGET_COUNT} magnitude binding — `beyond_first` (Cluster Munitions' own shape)", () => {
  test("a 3-target Blast scales the rider by 2 (targets beyond the first) × the T2 bracket value", () => {
    const state = arena(
      npcAttacker(sq(0, 0), [CLUSTER_MORTAR]),
      placed("V1", sq(5, 5)),
      placed("V2", sq(6, 5)),
      placed("V3", sq(7, 5)),
    );
    const r = resolved(
      resolve({
        state,
        intent: blastAt(6, 5),
        input: dice(3, 1, 12, 12, 12),
        effects: { overlay: riderOverlay("mw_cluster_mortar", CLUSTER_MUNITIONS_AMOUNT) },
      }),
    );
    expect(new Set(toHitTargets(r))).toEqual(new Set(["V1", "V2", "V3"]));
    // tier 2 ⇒ mult 3; count 3 ⇒ 2 targets beyond the first ⇒ 3 × 2 = 6, to EVERY target
    // ("+X [rules text omitted]" — not a per-target ramp).
    expect(riderFinalFor(r, "V1")).toBe(6);
    expect(riderFinalFor(r, "V2")).toBe(6);
    expect(riderFinalFor(r, "V3")).toBe(6);
  });

  test("DISCRIMINATION: the SAME clause on a 2-target Blast scales by 1, not 2", () => {
    const state = arena(npcAttacker(sq(0, 0), [CLUSTER_MORTAR]), placed("V1", sq(5, 5)), placed("V2", sq(6, 5)));
    const r = resolved(
      resolve({
        state,
        intent: blastAt(6, 5),
        input: dice(3, 1, 12, 12),
        effects: { overlay: riderOverlay("mw_cluster_mortar", CLUSTER_MUNITIONS_AMOUNT) },
      }),
    );
    expect(toHitTargets(r).length).toBe(2);
    expect(riderFinalFor(r, "V1")).toBe(3); // 3 × 1
    expect(riderFinalFor(r, "V2")).toBe(3);
  });

  test("DISCRIMINATION: a 1-target Blast emits NO rider at all — zero targets beyond the first", () => {
    const state = arena(npcAttacker(sq(0, 0), [CLUSTER_MORTAR]), placed("V1", sq(5, 5)));
    const r = resolved(
      resolve({
        state,
        intent: blastAt(5, 5),
        input: dice(3, 1, 12),
        effects: { overlay: riderOverlay("mw_cluster_mortar", CLUSTER_MUNITIONS_AMOUNT) },
      }),
    );
    expect(toHitTargets(r)).toEqual(["V1"]);
    expect(damageStepsFor(r, "V1").length).toBe(1); // the weapon's own instance, and nothing else
    expect(riderFinalFor(r, "V1")).toBeUndefined();
  });

  test("DISCRIMINATION: the single-target spine reads a count of 1 — the same clause on a Range-only weapon is silent", () => {
    const state = arena(npcAttacker(sq(0, 0), [CLUSTER_RIFLE]), placed("V1", sq(5, 5)));
    const r = resolved(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "V1" }, weapon: "mw_cluster_rifle", accuracy: 0 },
        input: dice(12, 3),
        effects: { overlay: riderOverlay("mw_cluster_rifle", CLUSTER_MUNITIONS_AMOUNT) },
      }),
    );
    expect(damageStepsFor(r, "V1").length).toBe(1);
  });

  test("POSITIVE CONTROL for the test above: the single-target vector DOES reach the clause — `all` × 2 lands 2", () => {
    // Without this, "no rider on the single-target spine" would read green even if the rifle's
    // overlay entry were never gathered at all — the silent-fixture failure this file exists to
    // avoid. Same weapon, same vector, only the counting rule changes.
    const state = arena(npcAttacker(sq(0, 0), [CLUSTER_RIFLE]), placed("V1", sq(5, 5)));
    const r = resolved(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "V1" }, weapon: "mw_cluster_rifle", accuracy: 0 },
        input: dice(12, 3),
        effects: { overlay: riderOverlay("mw_cluster_rifle", { targetCount: "all", mult: 2 }) },
      }),
    );
    expect(riderFinalFor(r, "V1")).toBe(2);
  });

  test("the TIER half discriminates too: the identical fan-out on a T3 carrier scales by 4, not 3", () => {
    const state = arena(
      npcAttacker(sq(0, 0), [CLUSTER_MORTAR], 3),
      placed("V1", sq(5, 5)),
      placed("V2", sq(6, 5)),
      placed("V3", sq(7, 5)),
    );
    const r = resolved(
      resolve({
        state,
        intent: blastAt(6, 5),
        input: dice(3, 1, 12, 12, 12),
        effects: { overlay: riderOverlay("mw_cluster_mortar", CLUSTER_MUNITIONS_AMOUNT) },
      }),
    );
    expect(riderFinalFor(r, "V1")).toBe(8); // tier 3 ⇒ mult 4; 4 × 2
  });
});

describe("the {TARGET_COUNT} magnitude binding — the counting rule + the arithmetic", () => {
  test("`all` counts every target, where `beyond_first` counts one fewer", () => {
    const state = arena(
      npcAttacker(sq(0, 0), [CLUSTER_MORTAR]),
      placed("V1", sq(5, 5)),
      placed("V2", sq(6, 5)),
      placed("V3", sq(7, 5)),
    );
    const r = resolved(
      resolve({
        state,
        intent: blastAt(6, 5),
        input: dice(3, 1, 12, 12, 12),
        effects: { overlay: riderOverlay("mw_cluster_mortar", { targetCount: "all", mult: 2 }) },
      }),
    );
    expect(riderFinalFor(r, "V1")).toBe(6); // 3 targets × 2 — where `beyond_first` would give 4
  });

  test("`add` lands after the multiplication, and a fractional product rounds UP (Golden Rule II)", () => {
    const state = arena(npcAttacker(sq(0, 0), [CLUSTER_MORTAR]), placed("V1", sq(5, 5)), placed("V2", sq(6, 5)), placed("V3", sq(7, 5)));
    const r = resolved(
      resolve({
        state,
        intent: blastAt(6, 5),
        input: dice(3, 1, 12, 12, 12),
        effects: { overlay: riderOverlay("mw_cluster_mortar", { targetCount: "all", mult: 0.5, add: 1 }) },
      }),
    );
    expect(riderFinalFor(r, "V1")).toBe(3); // ceil(3 × 0.5 + 1) = ceil(2.5) = 3
  });

  test("the count is the POST-LoS-EXCLUSION set: a target the blast center can't see doesn't scale it", () => {
    // V3 sits behind a sight-blocking wall from the template center — `resolveAreaAttack` drops it
    // BEFORE the per-target loop, so three caught characters resolve as two.
    let state = arena(
      npcAttacker(sq(0, 0), [CLUSTER_MORTAR]),
      placed("V1", sq(5, 5)),
      placed("V2", sq(6, 5)),
      placed("V3", sq(8, 5)),
    );
    state = wallCell(state, sq(7, 5));
    const r = resolved(
      resolve({
        state,
        intent: blastAt(6, 5),
        input: dice(3, 1, 12, 12, 12),
        effects: { overlay: riderOverlay("mw_cluster_mortar", CLUSTER_MUNITIONS_AMOUNT) },
      }),
    );
    expect(toHitTargets(r)).not.toContain("V3");
    // Two resolving targets ⇒ ONE beyond the first ⇒ 3, not the 6 the raw catch set would give.
    expect(riderFinalFor(r, "V1")).toBe(3);
    expect(riderFinalFor(r, "V2")).toBe(3);
  });
});

describe("the AttackMatch.targetCount gate", () => {
  const gated = (weaponId: string): Record<string, OverlayEntry> => ({
    [weaponId]: {
      id: weaponId,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, targetCount: { ">": 1 } },
          effect: [{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target" }],
        },
      ],
    } as OverlayEntry,
  });

  test("`{ '>': 1 }` fires on a 2-target Blast", () => {
    const state = arena(npcAttacker(sq(0, 0), [CLUSTER_MORTAR]), placed("V1", sq(5, 5)), placed("V2", sq(6, 5)));
    const r = resolved(
      resolve({ state, intent: blastAt(6, 5), input: dice(3, 1, 12, 12), effects: { overlay: gated("mw_cluster_mortar") } }),
    );
    expect(riderFinalFor(r, "V1")).toBe(5);
  });

  test("DISCRIMINATION: the SAME gate stays dark on a 1-target Blast — which still fans out (areaAttack: true, targetCount: 1)", () => {
    const state = arena(npcAttacker(sq(0, 0), [CLUSTER_MORTAR]), placed("V1", sq(5, 5)));
    const r = resolved(
      resolve({ state, intent: blastAt(5, 5), input: dice(3, 1, 12), effects: { overlay: gated("mw_cluster_mortar") } }),
    );
    expect(damageStepsFor(r, "V1").length).toBe(1);
  });
});

describe("the honest absence at the DECLARED fire", () => {
  /** A declared-phase clause whose magnitude reads the count, landing on the attacker itself. */
  const declaredOverlay = (weaponId: string): Record<string, OverlayEntry> => ({
    [weaponId]: {
      id: weaponId,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared" },
          effect: [{ op: "extra_damage", amount: { targetCount: "all", mult: 1 }, dtype: "explosive", target: "self" } as never],
        },
      ],
    } as OverlayEntry,
  });

  test("an AREA attack's declared fire carries NO count — the magnitude degrades to one target AND says so", () => {
    const state = arena(npcAttacker(sq(0, 0), [CLUSTER_MORTAR]), placed("V1", sq(5, 5)), placed("V2", sq(6, 5)), placed("V3", sq(7, 5)));
    const r = resolved(
      resolve({
        state,
        intent: blastAt(6, 5),
        input: dice(3, 1, 12, 12, 12),
        effects: { overlay: declaredOverlay("mw_cluster_mortar") },
      }),
    );
    // The template hasn't been enumerated yet at declare, so the count genuinely doesn't exist:
    // it reads 1 (never the 3 the fan-out will settle on) and records the advisory.
    // The declared fire's steps are PREPENDED, ahead of any `to_hit`, so read the attacker's own
    // HP change rather than the per-target damage-run attribution.
    expect(hpDelta(r, "A")).toBe(-1);
    expect(r.warnings.some((w) => w.includes("target_count_magnitude"))).toBe(true);
  });

  test("a NON-area attack's declared fire DOES carry the count (known to be 1) — no advisory", () => {
    const state = arena(npcAttacker(sq(0, 0), [CLUSTER_RIFLE]), placed("V1", sq(5, 5)));
    const r = resolved(
      resolve({
        state,
        intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "V1" }, weapon: "mw_cluster_rifle", accuracy: 0 },
        input: dice(12, 3),
        effects: { overlay: declaredOverlay("mw_cluster_rifle") },
      }),
    );
    expect(r.warnings.some((w) => w.includes("target_count_magnitude"))).toBe(false);
  });
});

describe("the authoring gate — the schema mirror of the binding", () => {
  const entry = (amount: unknown, match: unknown = { family: "attack", hit: true }): unknown => ({
    id: "npcf_probe",
    effects: [{ kind: "triggered", on: "attack", match, effect: [{ op: "extra_damage", amount, dtype: "explosive", target: "target" }] }],
  });

  test("Cluster Munitions' own authored shape parses", () => {
    expect(parseOverlayEntry(entry({ targetCount: "beyond_first", mult: { tier: [2, 3, 4] } })).success).toBe(true);
  });

  test("`all`, a plain numeric `mult`, and `add` all parse", () => {
    expect(parseOverlayEntry(entry({ targetCount: "all" })).success).toBe(true);
    expect(parseOverlayEntry(entry({ targetCount: "all", mult: 2, add: 1 })).success).toBe(true);
  });

  test("a mistyped counting rule is REJECTED at the gate, not silently never-scaled", () => {
    expect(parseOverlayEntry(entry({ targetCount: "beyondFirst", mult: 2 })).success).toBe(false);
    expect(parseOverlayEntry(entry({ targetCount: true, mult: 2 })).success).toBe(false);
  });

  test("`mult` nests exactly one level — a stat-scaled or self-nested multiplier is REJECTED", () => {
    expect(parseOverlayEntry(entry({ targetCount: "all", mult: { stat: "size" } })).success).toBe(false);
    expect(parseOverlayEntry(entry({ targetCount: "all", mult: { targetCount: "all" } })).success).toBe(false);
  });

  test("an unknown key on the shape is REJECTED (the object is strict)", () => {
    expect(parseOverlayEntry(entry({ targetCount: "all", multiplier: 2 })).success).toBe(false);
  });

  test("the `match.targetCount` scalar parses as a literal AND as a comparator object", () => {
    expect(parseOverlayEntry(entry(1, { family: "attack", hit: true, targetCount: 3 })).success).toBe(true);
    expect(parseOverlayEntry(entry(1, { family: "attack", hit: true, targetCount: { ">": 1 } })).success).toBe(true);
    expect(parseOverlayEntry(entry(1, { family: "attack", hit: true, targetCount: "many" })).success).toBe(false);
    // Wrong-family: `targetCount` is attack-only, and every match arm is strict.
    expect(parseOverlayEntry(entry(1, { family: "start_turn", targetCount: 2 })).success).toBe(false);
  });

  test("the tier/stat magnitudes still parse on `extra_damage` — the widening is additive", () => {
    expect(parseOverlayEntry(entry({ tier: [2, 3, 4] })).success).toBe(true);
    expect(parseOverlayEntry(entry({ stat: "size", add: 1 })).success).toBe(true);
    expect(parseOverlayEntry(entry(3)).success).toBe(true);
  });
});
