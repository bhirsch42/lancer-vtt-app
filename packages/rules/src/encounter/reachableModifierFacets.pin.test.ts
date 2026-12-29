/**
 * The **modifier-facet reachability pin** — proves `coverage.ts`'s `REACHABLE_MODIFIER_FACETS` is
 * TRUE of the real engine, not merely asserted. Sibling to `actorBindingReach.pin.test.ts` (same
 * idiom: drive the REAL production fire path — `resolve()`, `resolveSaveEnds()`,
 * `resolveContest()` — never a hand-built `EffectContext`/a `pilotEffectIds`-injection shortcut)
 * but proves a different thing — that file proves WHICH combatant an actor ref resolves to once a
 * clause fires; this file proves WHETHER a `modifier` clause's authored facet reaches a real fold
 * AT ALL, for a mech-SYSTEM carrier specifically: the fold gap, and the coverage-gate gap that hid
 * it.
 *
 * **Every assertion below reads its expectation FROM the table**
 * (`assertReachable(facet, landed)` compares `landed` against
 * `REACHABLE_MODIFIER_FACETS.system.includes(facet)`), not from a hardcoded literal — so a
 * corrupted table entry that no longer matches real engine behavior fails HERE, not silently.
 *
 * **Non-circularity, demonstrated twice (not merely asserted):**
 *
 * 1. **Corrupt the TABLE, rerun, revert.** Temporarily removed `"attackerAccuracy"` from
 *    `REACHABLE_MODIFIER_FACETS.system` (`coverage.ts`) and reran this file: the "atkMods —
 *    attackerAccuracy" test went RED (`assertReachable` computed `claimed = false` but the real
 *    fold still produced `landed = true`, so `expect(true).toBe(false)` failed) while every
 *    other test in the file stayed green. Restored the table entry; reran; back to fully green.
 *    This proves the assertion is reading the table, not a hardcoded truth that happens to
 *    agree with it.
 * 2. **Corrupt the WIRING, rerun, revert.** Temporarily removed the `...seedSystemModifiers(state,
 *    c.id, overlay)` line from `saves.ts`'s `resolveSaveEnds` carrier-mods fold and reran: the
 *    "save_ends — saveCheckBonus" test went RED (the real re-save's recorded `accuracy` came back
 *    `0`, not `1` — `assertReachable` then compared `landed = false` against `claimed = true` and
 *    failed) while the atkMods/tgtMods/contest tests (which don't touch `saves.ts`) stayed green.
 *    Restored the line; reran; back to fully green. This proves the save_ends test is driving the
 *    REAL `saves.ts` fold, not a fixture that would pass regardless of whether that fold's system
 *    arm actually landed.
 *
 * **What this file does NOT independently re-pin (disclosed, not silently assumed):**
 *
 * - **`resistance` — NOW independently re-pinned below (Gap B, `npc-features-fielded-roster`
 *   Phase 2, `decisions/0171`).** `foldedResistance` (`seed.ts`) widened off the narrow
 *   `foldSelf`/`gatherModifiers` (status-borne only) to the composed `foldWide`/
 *   `gatherModifiersAt` (`STATUS_VECTOR` + `PILOT_EFFECT_VECTOR` + `SYSTEM_VECTOR`), so a
 *   system-carried AND an npc-feature-carried `modifier { resistance: … }` clause now folds
 *   through a real attack's mitigation — see the two "damage-mitigation fold" describes below.
 *   A *talent*-carried case is not separately proven here: it rides the identical
 *   `PILOT_EFFECT_VECTOR` as the npc-feature case (same `gatherModifiersAt` composition, no
 *   talent-specific wiring), and the shipped real-carrier proof for that shape is the
 *   Point-Defense Shield entry test, `backend/src/npcFeatureResistanceFold.integration.test.ts`
 *   (System-typed, so it separately proves the system arm end-to-end through a real spawn +
 *   room + attacker-relative `is_closest_hostile` condition).
 * - **`immunity` — NOW independently re-pinned below (the `immunity-foldwide` widening), and ON
 *   `REACHABLE_MODIFIER_FACETS.system`/`.npc_feature`/`.talent`/`.core_bonus`/`.pilot_gear`.**
 *   `ModifierContribution.immunity` is ONE array read by FOUR different predicates (`seed.ts`),
 *   and Gap B widened only `immuneToDamage`, leaving `immuneToTechAction`/
 *   `statusBlockedByImmunity`/`hasBlanketImmunity` on the narrow status-only fold — so the facet
 *   was deliberately withheld from every row rather than overclaim for 3 of its 4 read sites
 *   (this table has no per-scope granularity: it can only say "the whole facet is reachable for
 *   this carrier kind" or not). All four now read the SAME `foldWide`/`gatherModifiersAt`
 *   composition (`STATUS_VECTOR` + `PILOT_EFFECT_VECTOR` + `SYSTEM_VECTOR`), the narrow `foldSelf`
 *   is retired, and there is no scope carve-out left to state — so the rows carry the facet and
 *   the "a system-carried status Immunity blocks a REAL status application" describe below drives
 *   the widened read through the production `interpretEffect` `add_status` handler, not a bespoke
 *   predicate call. The npc-feature carrier's own end-to-end proof is the Regenerative Shielding
 *   entry test (`packs/core-rulebook/sidecar`, `npcf_regenerative_shielding_aegis`); the unit floor
 *   for all three widened predicates across both non-status vectors is
 *   `effects/immunity.test.ts`'s "the immunity read-sites reach a non-status carrier" block.
 * - **`weapon` row** — empty: `gatherWeaponModifiers` never reads a weapon's own overlay entry.
 * - **`tag`/`talent`/`core_bonus`/`pilot_gear` rows** — their gather vectors
 *   (`seedWeaponModifiers`/`seedPilotModifiers`) were already fully wired. Their rows are traced
 *   from the same fold source this file reads, and cross-checked against already-shipped runtime
 *   proofs elsewhere: `pilotModifierSaveCheckGather.test.ts` (talent/core_bonus/pilot_gear reaching
 *   `resolveSaveEnds`/`resolveContest`/`interpretForceSaveRoll`), `resolve.p2Primitives.test.ts`
 *   (a status-carried roll replacement maximizing the damage roll), `resolvePilotEffects.test.ts`
 *   (pilot effects reaching the attack fold). This mirrors `actorBindingReach.pin.test.ts`'s own
 *   disclosed `damage`-row limit — "traced, not runtime-pinned" as an honest, stated position
 *   rather than a silent gap.
 * - **Live-map geometry conditions** — this file's `attackerAccuracy` fixture (and every other
 *   fixture below) is an UNCONDITIONED `modifier` (no `condition` at all), so none of these tests
 *   prove a geometry `condition` (`adjacent_to`/`range_to`) reads real map positions. That's
 *   proven live-map for a system-carried modifier (`ms_scanner_swarm`) by
 *   `systemModifierLiveGeometry.test.ts` (a sibling file), not here — don't read this file's
 *   green as covering it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type DamageStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { resolveSaveEnds } from "./saves";
import { resolveContest } from "./contest";
import { SEED_OVERLAY, REACHABLE_MODIFIER_FACETS, interpretEffect, type EffectAtom, type ModifierContribution, type OverlayEntry, type ReachabilityKind } from "./effects";

const GM = "gm";

/**
 * Assert an observed reachability outcome against the table's claim for `facet` on `"system"` —
 * the load-bearing indirection that makes this a real pin (see the header's corruption proofs).
 */
function assertReachable(facet: keyof ModifierContribution, landed: boolean): void {
  const claimed = REACHABLE_MODIFIER_FACETS.system.includes(facet);
  expect(landed).toBe(claimed);
}

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** Args for {@link mechWithSystem} (`CODE_STYLE.md` max-params-3). */
type MechWithSystemArgs = {
  id: string;
  entryId: string;
  over?: Partial<Combatant["base"]>;
  weapons?: WeaponProfile[];
};

/** A combatant carrying `entryId` via `base.equippedSystems` — WHERE A MECH SYSTEM REALLY LIVES (never a status/pilotEffectIds hack). */
function mechWithSystem(args: MechWithSystemArgs): Combatant {
  const { id, entryId, over = {}, weapons = [] } = args;
  return mech(id, { equippedSystems: [{ id: entryId, instanceId: "system:0", name: entryId }], ...over }, weapons);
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

const ATTACK = (weapon: string, over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon,
  accuracy: 0,
  ...over,
});

const toHit = (steps: readonly { op: string }[]) =>
  steps.find((s) => s.op === "to_hit") as { statusAccuracy?: { attacker: number; target: number } } | undefined;
const damageStep = (steps: readonly { op: string }[]): DamageStep => steps.find((s) => s.op === "damage") as DamageStep;

// ── Record completeness ────────────────────────────────────────────────────────────────

test("REACHABLE_MODIFIER_FACETS covers every ReachabilityKind (Record completeness)", () => {
  const kinds: ReachabilityKind[] = ["weapon", "tag", "talent", "core_bonus", "pilot_gear", "system", "npc_feature"];
  expect(Object.keys(REACHABLE_MODIFIER_FACETS).sort()).toEqual([...kinds].sort());
});

// ── npc_feature row — Gap A (`npc-features-fielded-roster` Phase 1) ─────────────────────────
//
// `npc_feature` rides the SAME `seedPilotModifiers` vector as `talent`/`core_bonus`/`pilot_gear`
// (merged in by `combatantEffectIds`), so its row is IDENTICAL to theirs — no new fold wiring to pin here, unlike `system`'s own dedicated section
// above. This one live-fire proof (mirroring the attacker-side `attackerAccuracy` proof above,
// over an `npcFeatureEffectIds`-carried entry rather than `equippedSystems`) is enough to show
// the row is reachable in practice, not just equal to an already-proven sibling row by table
// construction.
describe("the attacker-side fold (foldAttackModifiers, resolve/attackModifiers.ts) — an NPC-feature-carried attackerAccuracy", () => {
  const WEAPON: WeaponProfile = { id: "mw_test_reach_npcf_atk", name: "Test Reach NPC Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const SYSTEM: OverlayEntry = { id: "npcf_test_reach_atk_acc", effects: [{ kind: "modifier", mod: { attackerAccuracy: 2 } }] };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [SYSTEM.id]: SYSTEM } };

  test("the NPC feature's +2 attackerAccuracy shows up in the REAL to_hit step's statusAccuracy.attacker", () => {
    const a = mech("A", { npcFeatureEffectIds: [SYSTEM.id] }, [WEAPON]);
    const s = arena(a, mech("B", { evasion: 5 }));
    // Same dice/arithmetic shape as the mech-system attackerAccuracy proof above.
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 3, 5, 4])), actorId: "atk", effects: EFFECTS }));
    const landed = toHit(r.steps)?.statusAccuracy?.attacker === 2;
    const claimed = REACHABLE_MODIFIER_FACETS.npc_feature.includes("attackerAccuracy");
    expect(landed).toBe(claimed);
    expect(landed).toBe(true); // pin the concrete value too, not just non-zero-ness
  });
});

// ── damageApply.ts's mitigation fold — an NPC-feature-carried resistance (Gap B) ────────────
//
// `npcFeatureEffectIds` rides the SAME `PILOT_EFFECT_VECTOR` `gatherModifiersAt` composes —
// this is the legitimate real-carrier shape for a Trait-typed NPC feature (Stampede Defense,
// Siege Armor) granting Resistance, distinct from a *talent*'s own `pilotEffectIds` shape on the
// identical vector (`docs/agents/memories/pack-authoring.md` "Reachability by carrier kind" —
// an entry test for a non-talent carrier must spawn it where it really lives, never inject via
// `pilotEffectIds`).
describe("the damage-mitigation fold (foldedResistance, resolve/damageApply.ts) — an NPC-feature-carried resistance", () => {
  const WEAPON: WeaponProfile = { id: "mw_test_reach_resistance_npcf", name: "Test Reach Resistance Rifle (NPC)", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const ENTRY: OverlayEntry = { id: "npcf_test_reach_resistance", effects: [{ kind: "modifier", mod: { resistance: "all" } }] };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [ENTRY.id]: ENTRY } };

  test("the DEFENDING NPC's npcFeatureEffectIds-carried Resistance halves a REAL hit's damage (Gap B: foldedResistance now reads gatherModifiersAt, which folds PILOT_EFFECT_VECTOR)", () => {
    const a = mech("A", {}, [WEAPON]);
    const b = mech("B", { npcFeatureEffectIds: [ENTRY.id], evasion: 0, armor: 0 });
    const s = arena(a, b);
    // d20=10, no accuracy mods -> total 10+2(attackBonus)=12 >= 0 evasion -> hit, not a crit.
    // Damage die scripted 5 (odd, so halving is visible): resisted -> ceil(5/2)=3.
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    const dmg = damageStep(r.steps);
    const landed = dmg.resisted === true && dmg.final === 3;
    const claimed = REACHABLE_MODIFIER_FACETS.npc_feature.includes("resistance");
    expect(landed).toBe(claimed);
    expect(landed).toBe(true); // pin the concrete value too, not just non-zero-ness
  });

  test("the SAME clause does NOT protect a DIFFERENT combatant with no such NPC feature — the discriminating negative", () => {
    const a = mech("A", {}, [WEAPON]);
    const b = mech("B", { evasion: 0, armor: 0 });
    const s = arena(a, b);
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    const dmg = damageStep(r.steps);
    expect(dmg.resisted).toBe(false);
    expect(dmg.final).toBe(5);
  });
});

// ── the attacker-side fold — a system-carried attackerAccuracy reaches the attacker's own to_hit ──

describe("the attacker-side fold (foldAttackModifiers, resolve/attackModifiers.ts) — a system-carried attackerAccuracy", () => {
  const WEAPON: WeaponProfile = { id: "mw_test_reach_atk", name: "Test Reach Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const SYSTEM: OverlayEntry = { id: "ms_test_reach_atk_acc", effects: [{ kind: "modifier", mod: { attackerAccuracy: 2 } }] };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [SYSTEM.id]: SYSTEM } };

  test("the system's +2 attackerAccuracy shows up in the REAL to_hit step's statusAccuracy.attacker", () => {
    const a = mechWithSystem({ id: "A", entryId: SYSTEM.id, weapons: [WEAPON] });
    const s = arena(a, mech("B", { evasion: 5 }));
    // d20=10; netAcc=2 draws 2 accuracy d6 (keep highest of [3,5] -> 5); total = 10+5+2(attackBonus)
    // = 17 >= 5 evasion -> hit, not a crit (17<20) -> 1 damage die drawn.
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 3, 5, 4])), actorId: "atk", effects: EFFECTS }));
    const landed = toHit(r.steps)?.statusAccuracy?.attacker === 2;
    assertReachable("attackerAccuracy", landed);
    expect(landed).toBe(true); // pin the concrete value too, not just non-zero-ness
  });
});

// ── the attacker-side fold — a system-carried, RAM-scoped attackScope ─────────────────────────

describe("the attacker-side fold (foldAttackModifiers, resolve/attackModifiers.ts) — a system-carried attackScope-gated attackerAccuracy", () => {
  const WEAPON: WeaponProfile = { id: "mw_test_reach_atkscope", name: "Test Reach Ram Fist", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const SYSTEM: OverlayEntry = { id: "ms_test_reach_atkscope", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1, attackScope: { verb: "ram" } } }] };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [SYSTEM.id]: SYSTEM } };

  test("the system's Ram-scoped +1 attackerAccuracy shows up on a REAL Ram (act_ram)'s to_hit step", () => {
    const a = mechWithSystem({ id: "A", entryId: SYSTEM.id, weapons: [WEAPON] });
    const s = arena(a, mech("B", { evasion: 5 }));
    // Ram is a melee action attack (no weapon-driven damage) — d20=10; netAcc=1 draws 1
    // accuracy die (5); total = 10+5+2(attackBonus) = 17 >= 5 evasion -> hit.
    const r = resolved(resolve({ state: s, intent: ATTACK("act_ram"), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    const landed = toHit(r.steps)?.statusAccuracy?.attacker === 1;
    assertReachable("attackScope", landed);
    expect(landed).toBe(true); // pin the concrete value too, not just non-zero-ness
  });

  test("the SAME system's Ram-scoped +1 does NOT apply to an ordinary (non-Ram) attack by the same combatant — the discriminating negative", () => {
    const a = mechWithSystem({ id: "A", entryId: SYSTEM.id, weapons: [WEAPON] });
    const s = arena(a, mech("B", { evasion: 5 }));
    // A plain Skirmish with the same weapon: d20=10, no accuracy dice drawn (net 0);
    // total = 10+2(attackBonus) = 12 >= 5 evasion -> hit.
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects: EFFECTS }));
    expect(toHit(r.steps)?.statusAccuracy?.attacker).toBe(0);
  });
});

// ── the target-side fold — a system-carried targetAccuracy reaches the defender's own to_hit ──

describe("the target-side fold (foldAttackModifiers, resolve/attackModifiers.ts) — a system-carried targetAccuracy", () => {
  const WEAPON: WeaponProfile = { id: "mw_test_reach_tgt", name: "Test Reach Rifle 2", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const SYSTEM: OverlayEntry = { id: "ms_test_reach_tgt_acc", effects: [{ kind: "modifier", mod: { targetAccuracy: 3 } }] };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [SYSTEM.id]: SYSTEM } };

  test("the DEFENDING mech's +3 targetAccuracy (against attackers) shows up in the REAL to_hit step's statusAccuracy.target", () => {
    const a = mech("A", {}, [WEAPON]);
    const b = mechWithSystem({ id: "B", entryId: SYSTEM.id, over: { evasion: 5 } });
    const s = arena(a, b);
    // d20=10; netAcc=3 draws 3 accuracy d6 (keep highest of [3,5,2] -> 5); total = 10+5+2
    // (attackBonus) = 17 >= 5 evasion -> hit, not a crit -> 1 damage die drawn.
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 3, 5, 2, 4])), actorId: "atk", effects: EFFECTS }));
    const landed = toHit(r.steps)?.statusAccuracy?.target === 3;
    assertReachable("targetAccuracy", landed);
    expect(landed).toBe(true);
  });
});

// ── the target-side fold → S9b's substitution arm — a carried substituteStructureDamage ──────
//
// `npc-features-fielded-roster` Phase 8.1 part 2 (Sniper's Mark). The facet is TARGET-side, so it
// rides the identical `tgtMods` gather the six older target-side facets do — no new vector — and
// this section proves that end to end through a real `resolve()` rather than asserting the table
// against itself: the hit emits `structure_delta -1` and the Structure Damage table's own
// `table_check` witness, and NO `hp_delta` at all.

const structureDelta = (steps: readonly { op: string }[]) =>
  steps.find((s) => s.op === "structure_delta") as { delta: number } | undefined;

/** A 4-structure defender — the substitution needs a real structure track to take a point from. */
function structuredMech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return { ...mech(id, { maxStructure: 4, evasion: 0, armor: 0, ...over }), current: { hp: 20, heat: 0, structure: 4 } };
}

describe("the target-side fold → the S9b substitution arm — a system-carried substituteStructureDamage", () => {
  const WEAPON: WeaponProfile = { id: "mw_test_reach_substitute", name: "Test Reach Marksman Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const SYSTEM: OverlayEntry = { id: "ms_test_reach_substitute", effects: [{ kind: "modifier", mod: { substituteStructureDamage: true } }] };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [SYSTEM.id]: SYSTEM } };

  test("the DEFENDING mech's own carried facet turns a REAL hit into 1 structure damage — structure_delta -1, the table check, and no hp_delta", () => {
    const a = mech("A", {}, [WEAPON]);
    const b = mechWithSystem({ id: "B", entryId: SYSTEM.id, over: { maxStructure: 4, evasion: 0, armor: 0 } });
    const s = arena(a, { ...b, current: { hp: 20, heat: 0, structure: 4 } });
    // d20=10 -> hit (evasion 0). NO damage die is drawn at all (the substitution runs ahead of the
    // up-front draw), so the next scripted value is the Structure Damage table's own d6: 5 ->
    // "Glancing Blow". A 4 here would land System Trauma and need a loadout to destroy.
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    const landed = structureDelta(r.steps)?.delta === -1 && !r.steps.some((st) => st.op === "hp_delta") && !r.steps.some((st) => st.op === "damage");
    assertReachable("substituteStructureDamage", landed);
    expect(landed).toBe(true); // pin the concrete shape too, not just non-zero-ness
    expect(r.steps.some((st) => st.op === "table_check")).toBe(true); // the structure check really ran
  });

  test("the SAME clause does NOT substitute for a DIFFERENT defender without it — the discriminating negative", () => {
    const a = mech("A", {}, [WEAPON]);
    const s = arena(a, structuredMech("B"));
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    expect(structureDelta(r.steps)).toBeUndefined();
    expect(damageStep(r.steps).final).toBe(5); // the ordinary HP damage path, 1d6 = 5 unmitigated
    expect(r.steps.some((st) => st.op === "hp_delta")).toBe(true);
  });

  test("a defender with NO structure track never substitutes — the hit deals its damage normally, with a warning naming why", () => {
    const a = mech("A", {}, [WEAPON]);
    // Same carried clause, but the defender has no `maxStructure` at all (the `mech` helper's
    // default) — there is no structure point to take, so the substitution refuses rather than
    // silently dealing nothing.
    const b = mechWithSystem({ id: "B", entryId: SYSTEM.id, over: { evasion: 0, armor: 0 } });
    const s = arena(a, b);
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    expect(structureDelta(r.steps)).toBeUndefined();
    expect(damageStep(r.steps).final).toBe(5);
    expect(r.warnings.some((w) => w.includes("no STRUCTURE track"))).toBe(true);
  });

  test("an NPC-feature-carried clause reaches the same arm — the npc_feature row, on its own vector", () => {
    const a = mech("A", {}, [WEAPON]);
    const b = structuredMech("B", { npcFeatureEffectIds: [SYSTEM.id] });
    const s = arena(a, b);
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    const landed = structureDelta(r.steps)?.delta === -1;
    const claimed = REACHABLE_MODIFIER_FACETS.npc_feature.includes("substituteStructureDamage");
    expect(landed).toBe(claimed);
    expect(landed).toBe(true);
  });
});

// ── saves.ts's save_ends re-save — a system-carried saveCheckBonus ───────────────────────────

describe("save_ends (saves.ts, resolveSaveEnds) — a system-carried saveCheckBonus", () => {
  const SYSTEM: OverlayEntry = { id: "ms_test_reach_save_ends", effects: [{ kind: "modifier", mod: { saveCheckBonus: 1 } }] };
  const OVERLAY = { ...SEED_OVERLAY, [SYSTEM.id]: SYSTEM };

  test("the system's +1 saveCheckBonus is non-zero on the REAL turn-start re-save's recorded accuracy", () => {
    const b = mechWithSystem({ id: "B", entryId: SYSTEM.id });
    // A neutral status name (not a real SEED_OVERLAY entry) — resolveSaveEnds only cares about
    // `expiry === "save_ends"`, never whether the name matches an overlay entry.
    b.statuses = [{ name: "Test Save Ends Marker", expiry: { kind: "save_ends" } }];
    const s = arena(b);
    const r = resolveSaveEnds({ state: s, combatantId: "B", dice: scriptedDiceSource([1, 1]), overlay: OVERLAY })!;
    expect(r).not.toBeNull();
    const save = r.steps.find((st) => st.op === "save") as { accuracy: number } | undefined;
    const landed = save?.accuracy === 1;
    assertReachable("saveCheckBonus", landed);
    expect(landed).toBe(true);
  });

  test("without the system equipped, the re-save's accuracy stays 0 — the control", () => {
    const b = mech("B");
    b.statuses = [{ name: "Test Save Ends Marker", expiry: { kind: "save_ends" } }];
    const s = arena(b);
    const r = resolveSaveEnds({ state: s, combatantId: "B", dice: scriptedDiceSource([1]), overlay: OVERLAY })!;
    expect(r).not.toBeNull();
    const save = r.steps.find((st) => st.op === "save") as { accuracy: number } | undefined;
    expect(save?.accuracy).toBe(0);
  });
});

// ── contest.ts's opposed check — a system-carried saveCheckBonus + autoFailChecks ────────────

describe("contest (contest.ts, resolveContest) — a system-carried saveCheckBonus + autoFailChecks", () => {
  const BONUS_SYSTEM: OverlayEntry = { id: "ms_test_reach_contest_bonus", effects: [{ kind: "modifier", mod: { saveCheckBonus: 1 } }] };
  const AUTOFAIL_SYSTEM: OverlayEntry = { id: "ms_test_reach_contest_autofail", effects: [{ kind: "modifier", mod: { autoFailChecks: ["hull"] } }] };
  const OVERLAY = { ...SEED_OVERLAY, [BONUS_SYSTEM.id]: BONUS_SYSTEM, [AUTOFAIL_SYSTEM.id]: AUTOFAIL_SYSTEM };

  test("the challenger's system-carried saveCheckBonus is non-zero on the REAL contest roll", () => {
    const a = mechWithSystem({ id: "A", entryId: BONUS_SYSTEM.id });
    const b = mech("B");
    const s = arena(a, b);
    const outcome = resolveContest({
      state: s,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "agility",
      dice: scriptedDiceSource([10, 1, 5]), // A: d20=10, +1 accuracy die -> 11; B: d20=5 -> 5
      overlay: OVERLAY,
    });
    const landed = outcome.step.challengerRoll.accuracy === 1;
    assertReachable("saveCheckBonus", landed);
    expect(landed).toBe(true);
  });

  test("a system-carried autoFailChecks (hull) forces the carrying side to auto-fail a hull-axis contest, losing regardless of the roll", () => {
    const a = mechWithSystem({ id: "A", entryId: AUTOFAIL_SYSTEM.id });
    const b = mech("B");
    const s = arena(a, b);
    const outcome = resolveContest({
      state: s,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "hull",
      defenderAxis: "agility",
      dice: scriptedDiceSource([20, 1]), // A would draw a natural 20 if it rolled at all — it must not.
      overlay: OVERLAY,
    });
    const landed = outcome.step.challengerAutoFailed === true && outcome.step.challengerRoll.d20 === 0 && outcome.winner === "defender";
    assertReachable("autoFailChecks", landed);
    expect(landed).toBe(true);
  });
});

// ── damageApply.ts's mitigation fold — a system-carried resistance (Gap B) ──────────────────
//
// Before Gap B, `foldedResistance` read the narrow `foldSelf`/`gatherModifiers` (status-borne
// only), so a mech-SYSTEM-carried `modifier { resistance: … }` clause — e.g. Point-Defense
// Shield, `type: "System"` in the purchased data — read `mechanized` here but folded nothing at
// a real attack. `foldedResistance` now reads `foldWide`/`gatherModifiersAt`, which composes
// `SYSTEM_VECTOR` alongside `STATUS_VECTOR`/`PILOT_EFFECT_VECTOR`.
describe("the damage-mitigation fold (foldedResistance, resolve/damageApply.ts) — a system-carried resistance", () => {
  const WEAPON: WeaponProfile = { id: "mw_test_reach_resistance_sys", name: "Test Reach Resistance Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const SYSTEM: OverlayEntry = { id: "ms_test_reach_resistance", effects: [{ kind: "modifier", mod: { resistance: "all" } }] };
  const EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [SYSTEM.id]: SYSTEM } };

  test("the DEFENDING mech's system-carried Resistance halves a REAL hit's damage (Gap B: foldedResistance now reads gatherModifiersAt, not the narrow foldSelf)", () => {
    const a = mech("A", {}, [WEAPON]);
    const b = mechWithSystem({ id: "B", entryId: SYSTEM.id, over: { evasion: 0, armor: 0 } });
    const s = arena(a, b);
    // d20=10, no accuracy mods -> total 10+2(attackBonus)=12 >= 0 evasion -> hit, not a crit.
    // Damage die scripted 5 (odd, so halving is visible): resisted -> ceil(5/2)=3.
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    const dmg = damageStep(r.steps);
    const landed = dmg.resisted === true && dmg.final === 3;
    assertReachable("resistance", landed);
    expect(landed).toBe(true); // pin the concrete value too, not just non-zero-ness
  });

  test("the SAME clause does NOT protect a DIFFERENT combatant with no such system — the discriminating negative", () => {
    const a = mech("A", {}, [WEAPON]);
    const b = mech("B", { evasion: 0, armor: 0 });
    const s = arena(a, b);
    const r = resolved(resolve({ state: s, intent: ATTACK(WEAPON.id), input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "atk", effects: EFFECTS }));
    const dmg = damageStep(r.steps);
    expect(dmg.resisted).toBe(false);
    expect(dmg.final).toBe(5);
  });
});

// ── the status-application gate — a system-carried status Immunity (immunity-foldwide) ─────
//
// Gap B widened `immuneToDamage` alone; `statusBlockedByImmunity` stayed on the narrow status-only
// fold, so `immunity` was deliberately withheld from every row of the table (the facet is one
// array read by four predicates, and this table has no per-scope granularity to say "reachable
// for the damage scope only"). The `immunity-foldwide` widening moved the remaining three
// predicates onto the SAME `foldWide`/`gatherModifiersAt` composition, which is what puts
// `immunity` on the rows — so it has to be pinned at runtime like `resistance` is, not asserted.
// Driven through the PRODUCTION `add_status` handler (`interpret.ts`), never a bare predicate
// call: the read-site's own gate is what has to move, not just the fold underneath it.
describe("the status-application gate (statusBlockedByImmunity, interpret.ts's add_status handler) — a system-carried status immunity", () => {
  const SYSTEM: OverlayEntry = {
    id: "ms_test_reach_status_immunity",
    effects: [{ kind: "modifier", mod: { immunity: [{ kind: "status", name: "Impaired" }] } }],
  };
  const OVERLAY = { ...SEED_OVERLAY, [SYSTEM.id]: SYSTEM };
  const IMPAIR: EffectAtom[] = [{ op: "add_status", status: "Impaired", target: "target", until: { kind: "until_removed" } }];

  test("the DEFENDING mech's system-carried status Immunity suppresses a REAL add_status step (immunity-foldwide: statusBlockedByImmunity now reads gatherModifiersAt, not the narrow foldSelf)", () => {
    const s = arena(mech("A"), mechWithSystem({ id: "B", entryId: SYSTEM.id }));
    const out = interpretEffect(IMPAIR, { state: s, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]), overlay: OVERLAY });
    const landed = out.steps.every((st) => st.op !== "status_add") && out.warnings.some((w) => w.includes("IMMUNE to Impaired"));
    assertReachable("immunity", landed);
    expect(landed).toBe(true); // pin the concrete outcome too, not just agreement with the table
  });

  test("the SAME clause does NOT protect a DIFFERENT combatant with no such system — the discriminating negative", () => {
    const s = arena(mech("A"), mech("B"));
    const out = interpretEffect(IMPAIR, { state: s, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]), overlay: OVERLAY });
    expect(out.steps.filter((st) => st.op === "status_add").length).toBe(1);
    expect(out.warnings.some((w) => w.includes("IMMUNE"))).toBe(false);
  });
});
