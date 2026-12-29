/**
 * Entry test — `mw_prototype_1` (Prototype Weapon I, Engineer rank 1's talent-integrated weapon):
 * Main [Special], 1d6+2 Variable, Threat 1 / Range 10, Limited [1d6+2], Overkill. "When you
 * install it, or during a Full Repair, you may choose a new weapon type, damage type, and either
 * Threat 1 (melee) or Range 10 (all other types). Additionally, each time you perform a Full
 * Repair, reroll 1d6+2 to determine this weapon's Limited uses." Core adds: "counts as an
 * integrated mount and does not require a mount."
 *
 * **This entry ships `effects: []`** — every mechanical clause is ENGINE-NATIVE (Overkill, Limited,
 * the variable damage-type pick, the integrated auto-grant) or roster-lane (the Full Repair
 * re-pick / reroll). An empty-effects overlay is a no-op, so this test pins the actual ENGINE
 * behaviour, off a REAL `spawnMech` of a REAL Engineer-r1 pilot built through the REAL roster
 * reducer (the `t_black_thumb:1` reachability shape) — never a hand-frozen profile or a
 * `pilotEffectIds` injection.
 *
 * Mechanisms traced and pinned below:
 *   - reachability: `spawnMech`'s talent-integrated grant freezes the weapon into `base.weapons`
 *     under `integrated:0` (`spawn/mech.ts`); `verifyEntryCarrier` accepts that vector and
 *     rejects the `pilotEffectIds` hack.
 *   - Overkill: `WeaponProfile.overkill: true` → `rollOverkill` (`resolve/damage.ts`) rerolls 1s and
 *     each reroll is 1 Heat to the WIELDER (a `heat_delta` step).
 *   - variable damage type: `resolveVariableDamageType` (`resolve/attackPreRoll.ts`) raises
 *     `damage_type:mw_prototype_1` to the attacker interactively, honours a recorded choice, and
 *     defaults to kinetic non-interactively.
 *   - Limited: a `limited` weapon cost (`weaponFireCosts`, settled in `events/gameEvents.ts`) spends one charge per fire on the
 *     `integrated:0` ledger key; `checkLimited` (`economy/weaponState.ts`) refuses the next fire.
 *
 * **The one known engine limit, pinned BY NAME so a fix reddens here:** `tagVal`
 * (`weaponProfile.ts`) truncates the string val `"1d6+2"` via `parseInt` → `limited: 1`. RAW rolls
 * 3–8 once per Full Repair (`tgReliableTierNotation.test.ts`'s "sibling dice-expression defect is
 * NOT absorbed" block). When it is fixed, update the two `limited`/`tg_limited` expectations and
 * the "second fire refused" arm deliberately.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyResolved,
  applyRoster,
  emptyRoster,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type HeatDeltaStep,
  type PilotData,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { EffectsConfig, OverlayEntry } from "@lancer-vtt/rules";
import {
  checkLimited,
  damageTypePromptId,
  diceInputSource,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMech,
  VARIABLE_DAMAGE_TYPE_OPTIONS,
  verifyEntryCarrier,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_prototype_1";
const EVEREST = "mf_standard_pattern_i_everest";
const ATK = "atk";
const TGT = "T";

const compendium = loadCoreCompendium();

/** A real pilot built through the real roster reducer — Engineer rank 1 (or none, for the control) flying an Everest. */
function engineerPilot(rank: 0 | 1): PilotData {
  let r = emptyRoster();
  r = unwrap(applyRoster(r, { type: "create_pilot", actorId: "gm", pilotId: "p1", name: "Mesa Rownett", callsign: "Tinker", owner: null }, { compendium })).state;
  if (rank === 1) {
    r = unwrap(applyRoster(r, { type: "set_talent_rank", actorId: "gm", pilotId: "p1", talentId: "t_engineer", rank: 1 }, { compendium })).state;
  }
  r = unwrap(applyRoster(r, { type: "create_mech", actorId: "gm", pilotId: "p1", mechId: "m1", loadoutId: "l1", name: "Everest One" }, { compendium })).state;
  r = unwrap(applyRoster(r, { type: "select_frame", actorId: "gm", pilotId: "p1", mechId: "m1", frameId: EVEREST }, { compendium })).state;
  return r.pilots["p1"]!;
}

/** The REAL spawned mech — the weapon lives where `spawnMech` actually puts it. */
function spawnEngineerMech(rank: 0 | 1): Combatant {
  const r = spawnMech({ combatantId: ATK, pilotData: engineerPilot(rank), mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawnMech failed: ${String(r.error)}`);
  return r.value;
}

/** The spawned Engineer-r1 mech beside a plain NPC target (EVA 8, no armor). */
function setup(): EncounterState {
  return arena(spawnEngineerMech(1), combatant(TGT, { allegiance: "npc", evasion: 8 }));
}

/** The integrated weapon's instance key (`spawn/mech.ts`) — what an attack names. */
const WEAPON_KEY = "integrated:0";
const INTENT: RequestAttack = { type: "request_attack", attacker: ATK, target: { kind: "unit", id: TGT }, weapon: WEAPON_KEY, accuracy: 0 };
const PROMPT_ID = damageTypePromptId(ENTITY_ID); // "damage_type:mw_prototype_1"

function effectsWith(entry: OverlayEntry, interactive?: boolean): EffectsConfig {
  return { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: entry }, ...(interactive === undefined ? {} : { interactive }) };
}

const damageStepOf = (steps: readonly { op: string }[]) => steps.find((s): s is DamageStep => s.op === "damage");
const heatStepsTo = (steps: readonly { op: string }[], target: string) =>
  steps.filter((s): s is HeatDeltaStep => s.op === "heat_delta" && (s as HeatDeltaStep).target === target);

describe("mw_prototype_1 — Prototype Weapon I (empty-effects marker; every clause engine-native or roster-lane)", () => {
  const entry = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as effects: [] — nothing rides the overlay", () => {
    expect(entry).toEqual({ id: ENTITY_ID, effects: [] });
  });

  test("control: with the shipped entry in the overlay, a real attack resolves byte-identically to the seed overlay alone — the empty entry is a genuine no-op, not a silent fold", () => {
    const state = setup();
    const withEntry = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "gm", effects: effectsWith(entry) }));
    const seedOnly = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "gm", effects: { overlay: SEED_OVERLAY } }));
    expect(withEntry.steps).toEqual(seedOnly.steps);
    // And the seed-only run is the plain engine-native shape: hit, Limited spend, damage, HP. Where
    // the spend sits carries no rules meaning (BC-027), so the ops are compared as a set.
    expect(seedOnly.steps.map((s) => s.op).sort()).toEqual(["affordance_use_set", "damage", "hp_delta", "to_hit"]);
  });
});

describe("mw_prototype_1 — reachability: the REAL set_talent_rank → spawnMech talent-integrated grant", () => {
  test("an Engineer-r1 pilot's mech carries the weapon in base.weapons under integrated:0 — verifyEntryCarrier ACCEPTS the real vector", () => {
    const state = setup();
    const w = (state.combatants[ATK]!.base.weapons ?? []).find((x) => x.id === ENTITY_ID);
    expect(w?.instanceId).toBe("integrated:0");
    expect(verifyEntryCarrier({ state, combatantId: ATK, entryId: ENTITY_ID })).toEqual({ ok: true, kind: "weapon" });
  });

  test("verifyEntryCarrier REJECTS the pilotEffectIds-injection hack for this weapon id — a future fixture cannot regress to the fake vector", () => {
    const state = arena(combatant("hack", { pilotEffectIds: [ENTITY_ID] }));
    const verdict = verifyEntryCarrier({ state, combatantId: "hack", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.kind).toBe("weapon");
    expect(verdict.reason).toContain("pilotEffectIds");
  });

  test("control: a talentless pilot's mech carries NO Prototype Weapon I — the grant is the talent's, not the frame's", () => {
    const m = spawnEngineerMech(0);
    expect((m.base.weapons ?? []).some((w) => w.id === ENTITY_ID)).toBe(false);
  });

  test("the frozen profile: Main [Special], 1d6+2 VARIABLE, Overkill, Threat 1 / Range 10 — and the DISCLOSED Limited truncation (RAW 1d6+2 → engine 1)", () => {
    const w = (spawnEngineerMech(1).base.weapons ?? []).find((x) => x.id === ENTITY_ID) as WeaponProfile;
    expect(w).toEqual({
      id: ENTITY_ID,
      name: "Prototype Weapon I",
      damage: { count: 1, sides: 6, bonus: 2, type: "variable" },
      ap: false,
      overkill: true,
      reliable: 0,
      instanceId: "integrated:0",
      range: [
        { kind: "threat", val: 1 },
        { kind: "range", val: 10 },
      ],
      tags: [
        // KNOWN DEFECT, pinned on purpose: `tagVal` parseInt-truncates "1d6+2" to 1. RAW's pool is
        // 3–8, rolled once per Full Repair. Update this line (and `limited` below) when it's fixed.
        { id: "tg_limited", val: 1 },
        { id: "tg_overkill" },
        { id: "tg_set_max_uses" },
        { id: "tg_set_damage_type" },
      ],
      limited: 1,
      mount: "Main",
      type: "Special",
    });
  });
});

describe("mw_prototype_1 — variable damage type: the engine's own choose-at-fire-time gate reaches this weapon", () => {
  test("POSITIVE: an interactive attack with no recorded choice halts on `damage_type:mw_prototype_1`, routed to the ATTACKER, offering kinetic/energy/explosive", () => {
    const state = setup();
    const r = resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "gm", effects: { overlay: SEED_OVERLAY, interactive: true } });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") return;
    expect(r.who).toBe(ATK);
    expect(r.promptId).toBe(PROMPT_ID);
    expect(r.options.map((o) => o.id)).toEqual([...VARIABLE_DAMAGE_TYPE_OPTIONS]);
  });

  test("a recorded choice of `energy` resolves the attack and the damage step is typed energy (1d6+2 → [4]+2 = 6 vs no armor)", () => {
    const state = setup();
    const r = resolvedOrThrow(
      resolve({ state, intent: { ...INTENT, choices: { [PROMPT_ID]: "energy" } }, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "gm", effects: { overlay: SEED_OVERLAY, interactive: true } }),
    );
    const dmg = damageStepOf(r.steps);
    expect(dmg).toMatchObject({ dtype: "energy", dice: [4], bonus: 2, preMitigation: 6, final: 6, target: TGT });
  });

  test("a NON-interactive resolve with no choice takes the deterministic kinetic default (replay / CLI path)", () => {
    const state = setup();
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "gm", effects: { overlay: SEED_OVERLAY } }));
    expect(damageStepOf(r.steps)?.dtype).toBe("kinetic");
  });

  test("NEGATIVE: a fixed-type weapon on an otherwise-identical interactive attack raises NO damage-type prompt — the gate is the frozen `variable` type, nothing else", () => {
    const fixed: WeaponProfile = { id: "mw_fixed_control", name: "Fixed Control", damage: { count: 1, sides: 6, bonus: 2, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
    const state = arena(combatant("ctl", { weapons: [fixed], attackBonus: 0 }), combatant(TGT, { allegiance: "npc", evasion: 8 }));
    const r = resolve({ state, intent: { ...INTENT, attacker: "ctl", weapon: fixed.id }, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "gm", effects: { overlay: SEED_OVERLAY, interactive: true } });
    expect(r.kind).toBe("resolved");
  });
});

describe("mw_prototype_1 — Overkill rides the frozen profile: rerolled 1s are Heat to the WIELDER", () => {
  test("POSITIVE: two 1s rerolled → the kept die is the settled face, and the wielder takes exactly 2 Heat (one per reroll)", () => {
    const state = setup();
    // d20 15 (hit vs EVA 8) · damage d6 draws 1, 1, 5 — Overkill rerolls each 1.
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([15, 1, 1, 5])), actorId: "gm", effects: { overlay: SEED_OVERLAY } }));
    expect(damageStepOf(r.steps)).toMatchObject({ dice: [5], bonus: 2, preMitigation: 7, final: 7 });
    expect(heatStepsTo(r.steps, ATK)).toEqual([{ op: "heat_delta", target: ATK, delta: 2 }]);
    expect(heatStepsTo(r.steps, TGT)).toHaveLength(0); // "take Heat" → the wielder, never the target.
  });

  test("NEGATIVE: no 1 rolled → no reroll, no Heat at all", () => {
    const state = setup();
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "gm", effects: { overlay: SEED_OVERLAY } }));
    expect(damageStepOf(r.steps)).toMatchObject({ dice: [4] });
    expect(r.steps.some((s) => s.op === "heat_delta")).toBe(false);
  });
});

describe("mw_prototype_1 — Limited rides the frozen profile: one charge per fire on the integrated:0 ledger", () => {
  test("before any fire the Limited wall passes; the first fire spends one charge as an `affordance_use_set` on integrated:0 (no prev — a pristine ledger)", () => {
    const state = setup();
    expect(checkLimited({ state, attacker: ATK, weapon: WEAPON_KEY }).ok).toBe(true);
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "gm", effects: { overlay: SEED_OVERLAY } }));
    expect(r.steps.filter((s) => s.op === "affordance_use_set")).toEqual([{ op: "affordance_use_set", target: ATK, key: "integrated:0", uses: 1 }]);
  });

  test("the Limited spend is unconditional on hit or miss — a MISS still burns the charge", () => {
    const state = setup();
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([2])), actorId: "gm", effects: { overlay: SEED_OVERLAY } }));
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
    expect(toHit?.result).toBe("miss");
    expect(r.steps.filter((s) => s.op === "affordance_use_set")).toEqual([{ op: "affordance_use_set", target: ATK, key: "integrated:0", uses: 1 }]);
  });

  test("DISCLOSED LIMIT, pinned: after ONE fire the wall refuses the next (Limited 1) — RAW's rolled 1d6+2 pool (min 3) is NOT what the engine freezes today", () => {
    const state = setup();
    const r = resolvedOrThrow(resolve({ state, intent: INTENT, input: diceInputSource(scriptedDiceSource([15, 4])), actorId: "gm", effects: { overlay: SEED_OVERLAY } }));
    const after = applyResolved(state, r.steps);
    const verdict = checkLimited({ state: after, attacker: ATK, weapon: WEAPON_KEY });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.error).toContain("out of charges (Limited 1)");
  });
});

describe("mw_prototype_1 — with no weapon type recorded, [Threat 1, Range 10] is melee only within Threat 1 (ll1-readiness 2.11)", () => {
  /** The real spawned prototype at (0,0); the target at `x` spaces, standing in a Soft Cover status. */
  function coverAt(x: number): ToHitStep["cover"] {
    const state = arena(
      { ...spawnEngineerMech(1), pos: { grid: "square", x: 0, y: 0 } },
      combatant(TGT, { allegiance: "npc", evasion: 8, pos: { grid: "square", x, y: 0 }, statuses: [{ name: "Soft Cover", expiry: { kind: "until_removed" } }] }),
    );
    const r = resolvedOrThrow(resolve({ state, intent: { ...INTENT, choices: { [PROMPT_ID]: "kinetic" } }, input: diceInputSource(scriptedDiceSource([15, 4, 4, 4])), actorId: "gm", effects: { overlay: SEED_OVERLAY } }));
    return r.steps.find((s): s is ToHitStep => s.op === "to_hit")?.cover;
  }

  test("adjacent (within Threat 1) the attack is melee: the target's soft cover doesn't count", () => {
    expect(coverAt(1)).toBeUndefined();
  });

  test("5 spaces off (beyond Threat, within Range 10) the attack is ranged: the target's soft cover counts", () => {
    expect(coverAt(5)).toBe("soft");
  });
});
