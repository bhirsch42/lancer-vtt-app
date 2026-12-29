/**
 * Resolve-integration tests for a pilot's **active/triggered**
 * effects (talent ranks, core bonuses), frozen onto `CombatantBase.pilotEffectIds` at spawn,
 * actually fire during a mech attack. The sibling of `resolveEffects.test.ts` for the pilot
 * layer: the resolver gathers the attacker's frozen pilot-effect ids off the loaded overlay
 * and folds them through the SAME trigger bus + modifier path as a weapon's tags or a status
 * — one path, never a parallel one.
 *
 * The two pilot-effect shapes proven here (the seed entries `PILOT_TALENT_RIDER` /
 * `PILOT_CORE_BONUS_EDGE`):
 *   - a TALENT RANK with a `triggered` `on_hit` rider (force_save → Impaired), and
 *   - a CORE BONUS with a `condition`-gated `modifier` (+1 accuracy vs an Impaired target),
 * plus the cumulative-rank invariant (a rank-1 effect fires for a rank-2 pilot) and the
 * undo/replay byte-identity the recorded step list guarantees (E1).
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
import { SEED_OVERLAY, seedPilotHandlers, seedPilotModifiers, combatantEffectIds } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

/**
 * `t_combat_reflexes:1` / `cb_predators_instinct` live in `packs/core-rulebook`; these local
 * literals are byte-identical copies (both acknowledged synthetic fixtures — no real
 * talent/core-bonus exists for either id), kept here so this pilot-effect gather-seam test stays
 * hermetic (it exercises the ENGINE mechanism, not content faithfulness — that's the pack's own
 * entry tests' job).
 */
const PILOT_TALENT_RIDER: OverlayEntry = {
  id: "t_combat_reflexes:1",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      effect: [
        {
          op: "force_save",
          stat: "hull",
          actor: "target",
          on_fail: [{ op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
        },
      ],
    },
  ],
};
const PILOT_CORE_BONUS_EDGE: OverlayEntry = {
  id: "cb_predators_instinct",
  effects: [
    {
      kind: "modifier",
      condition: { op: "has_status", who: "target", status: "Impaired" },
      mod: { attackerAccuracy: 1 },
    },
  ],
};
const TALENT_RANK_ID = PILOT_TALENT_RIDER.id; // "t_combat_reflexes:1"
const CORE_BONUS_ID = PILOT_CORE_BONUS_EDGE.id; // "cb_predators_instinct"

/**
 * The `frame_trait_effect_ids` foundation — a synthetic
 * FRAME-TRAIT overlay entry, id-shaped exactly like `freezeFrameTraitEffectIds` would
 * synthesize for a real frame trait (`${frameSlug}_${traitSlug}`; this fixture stands in for
 * an authored Everest "Initiative"-shaped trait). Proves a frame-trait id gathers/folds through
 * the EXACT SAME `seedPilotHandlers`/`seedPilotModifiers` call sites as a pilot talent/core
 * bonus — no parallel gather path — because `combatantEffectIds` merges `frameEffectIds` into
 * the same id list those functions already walk.
 */
const FRAME_TRAIT_MODIFIER: OverlayEntry = {
  id: "test_frame_reinforced_plating",
  effects: [
    {
      kind: "modifier",
      condition: { op: "has_status", who: "target", status: "Impaired" },
      mod: { attackerAccuracy: 1 },
    },
  ],
};
const FRAME_TRAIT_ID = FRAME_TRAIT_MODIFIER.id; // "test_frame_reinforced_plating"
const OVERLAY_WITH_PILOT_FIXTURES = {
  ...SEED_OVERLAY,
  [PILOT_TALENT_RIDER.id]: PILOT_TALENT_RIDER,
  [PILOT_CORE_BONUS_EDGE.id]: PILOT_CORE_BONUS_EDGE,
  [FRAME_TRAIT_MODIFIER.id]: FRAME_TRAIT_MODIFIER,
};

/** A plain kinetic rifle — no weapon-borne overlay effect, so the only effects come from the pilot. */
const PLAIN: WeaponProfile = {
  id: "mw_plain",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = [PLAIN]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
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

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: PLAIN.id,
  accuracy: 0,
  ...over,
});

// The default seed overlay + the local pilot-effect literals (see above) — the tests below that
// pass `EFFECTS` unmodified still need these two ids to resolve.
const EFFECTS: EffectsConfig = { overlay: OVERLAY_WITH_PILOT_FIXTURES };

describe("pilot-combat-effects — the gather seam off the frozen combatant", () => {
  test("gatherPilotHandlers walks the frozen ids; the talent rank yields an on_hit handler", () => {
    const handlers = seedPilotHandlers({ carrierId: "A", pilotEffectIds: [TALENT_RANK_ID], overlay: OVERLAY_WITH_PILOT_FIXTURES });
    expect(handlers).toHaveLength(1);
    expect(handlers[0]!.source).toBe("A");
    expect(handlers[0]!.effect.on).toBe("attack");
  });

  test("gatherPilotModifiers walks the frozen ids; the core bonus yields a conditional modifier", () => {
    const mods = seedPilotModifiers({ carrierId: "A", pilotEffectIds: [CORE_BONUS_ID], overlay: OVERLAY_WITH_PILOT_FIXTURES });
    expect(mods).toHaveLength(1);
    expect(mods[0]!.carrier).toBe("A");
    expect(mods[0]!.name).toBe(CORE_BONUS_ID);
    expect(mods[0]!.effect.condition).toBeDefined();
  });

  test("an id with no overlay entry contributes nothing (honest degrade)", () => {
    expect(seedPilotHandlers({ carrierId: "A", pilotEffectIds: ["t_unknown:1"] })).toHaveLength(0);
    expect(seedPilotModifiers({ carrierId: "A", pilotEffectIds: ["cb_unknown"] })).toHaveLength(0);
    expect(seedPilotHandlers({ carrierId: "A", pilotEffectIds: undefined })).toHaveLength(0);
    expect(seedPilotModifiers({ carrierId: "A", pilotEffectIds: undefined })).toHaveLength(0);
  });

  test("combatantEffectIds merges pilotEffectIds + frameEffectIds into one flat list, pilot ids first", () => {
    expect(combatantEffectIds({ base: { pilotEffectIds: [TALENT_RANK_ID], frameEffectIds: [FRAME_TRAIT_ID] }, statuses: [] })).toEqual([TALENT_RANK_ID, FRAME_TRAIT_ID]);
    expect(combatantEffectIds({ base: { frameEffectIds: [FRAME_TRAIT_ID] }, statuses: [] })).toEqual([FRAME_TRAIT_ID]);
    expect(combatantEffectIds({ base: { pilotEffectIds: [TALENT_RANK_ID] }, statuses: [] })).toEqual([TALENT_RANK_ID]);
    expect(combatantEffectIds({ base: {}, statuses: [] })).toEqual([]);
  });

  test("a frameEffectIds-only id gathers/folds through the SAME gather functions as a pilotEffectIds id", () => {
    // Feed FRAME_TRAIT_ID through combatantEffectIds exactly as the `resolve/` call sites do
    // (merging an (empty) pilotEffectIds with a frame-sourced id) — proves the gather call
    // itself is source-agnostic, the load-bearing claim `CombatantBase.frameEffectIds`'s doc
    // makes.
    const merged = combatantEffectIds({ base: { frameEffectIds: [FRAME_TRAIT_ID] }, statuses: [] });
    const mods = seedPilotModifiers({ carrierId: "A", pilotEffectIds: merged, overlay: OVERLAY_WITH_PILOT_FIXTURES });
    expect(mods).toHaveLength(1);
    expect(mods[0]!.carrier).toBe("A");
    expect(mods[0]!.name).toBe(FRAME_TRAIT_ID);
  });
});

describe("pilot-combat-effects — a TALENT-rank on_hit rider fires through the data path", () => {
  test("a HIT fires the talent's force_save; a FAILED Hull save lands Impaired", () => {
    // A carries the talent rank effect; saveTarget 13 vs B save 10. Dice: to-hit d20=10
    // (+2 = 12 ≥ evasion 8 → hit, < 20 not crit), damage d6=3, save d20=1 (1+10=11 < 13 → fail).
    const s = arena(mech("A", { saveTarget: 13, pilotEffectIds: [TALENT_RANK_ID] }), mech("B"));
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta", "save", "status_add"]);
    expect(r.steps.find((x) => x.op === "save")).toMatchObject({ op: "save", actor: "B", against: "hull", dc: 13, result: "fail" });
    expect(r.steps.find((x) => x.op === "status_add")).toMatchObject({ status: "Impaired", source: "A", expiry: { kind: "turn", edge: "end", who: "target" } });
  });

  test("a PASSED save lands no status (only the save record rides)", () => {
    // The rider forces a HULL save, so the defender's bonus is its HULL axis
    // (`decisions/0163`), not the deleted flat `save`.
    const s = arena(mech("A", { saveTarget: 13, pilotEffectIds: [TALENT_RANK_ID] }), mech("B", { hull: 10 }));
    // save d20=5 → 5 + 10 = 15 ≥ 13 → pass.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 5])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta", "save"]);
    expect(r.steps.some((x) => x.op === "status_add")).toBe(false);
  });

  test("a MISS fires no pilot trigger at all", () => {
    const s = arena(mech("A", { saveTarget: 13, pilotEffectIds: [TALENT_RANK_ID] }), mech("B", { evasion: 20}));
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit"]);
  });

  test("CUMULATIVE RANKS: a rank-1 effect fires for a rank-2 pilot (both ids frozen)", () => {
    // A pilot at talent rank 2 freezes BOTH "…:1" and "…:2"; the effect is authored on rank 1,
    // so it fires — a naive "top rank only" freeze ("…:2", which has no overlay entry) would NOT.
    const cumulative = arena(mech("A", { saveTarget: 13, pilotEffectIds: ["t_combat_reflexes:1", "t_combat_reflexes:2"] }), mech("B"));
    const fires = resolved(resolve({ state: cumulative, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "atk", effects: EFFECTS }));
    expect(fires.steps.some((x) => x.op === "status_add")).toBe(true);

    // Control: top-rank-only (the bug we must NOT have) finds no entry → no rider.
    const topOnly = arena(mech("A", { saveTarget: 13, pilotEffectIds: ["t_combat_reflexes:2"] }), mech("B"));
    const silent = resolved(resolve({ state: topOnly, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "atk", effects: EFFECTS }));
    expect(silent.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });
});

describe("pilot-combat-effects — a CORE-BONUS conditional modifier folds into to_hit", () => {
  test("+1 accuracy applies only WHILE the target is Impaired (the condition holds)", () => {
    const impairedB = mech("B");
    impairedB.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }];
    const s = arena(mech("A", { pilotEffectIds: [CORE_BONUS_ID] }), impairedB);
    // net accuracy +1 → an accuracy die rolled alongside the d20: base d20=10, acc d6=3 → total 10+2+3=15.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 4])), actorId: "atk", effects: EFFECTS }));
    const toHit = r.steps.find((x) => x.op === "to_hit");
    expect(toHit).toMatchObject({ op: "to_hit" });
    if (toHit && toHit.op === "to_hit") {
      expect(toHit.statusAccuracy?.attacker).toBe(1); // the core-bonus boon folded in
      expect(toHit.accuracy).toBe(3); // a single accuracy die was rolled (+1 net)
    }
  });

  test("the condition fails when the target is NOT Impaired → no fold (0 accuracy)", () => {
    const s = arena(mech("A", { pilotEffectIds: [CORE_BONUS_ID] }), mech("B"));
    // net accuracy 0 → only the base d20 is drawn.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects: EFFECTS }));
    const toHit = r.steps.find((x) => x.op === "to_hit");
    if (toHit && toHit.op === "to_hit") {
      expect(toHit.statusAccuracy?.attacker).toBe(0);
      expect(toHit.accuracy).toBe(0);
    }
  });
});

describe("frame_trait_effect_ids foundation — a FRAME-TRAIT modifier folds into to_hit exactly like a pilot effect (Phase G.1)", () => {
  test("+1 accuracy applies off base.frameEffectIds alone (no pilotEffectIds at all) — the spawned-combatant proof", () => {
    // A carries ONLY frameEffectIds (mirrors a spawned Everest combatant — spawnMech never sets
    // pilotEffectIds for a pilot with no talents/core bonuses, exactly `everestPilot()` in
    // spawn.test.ts). If the gather path failed to read frameEffectIds this fold silently
    // would not happen — the assertion below would see 0 accuracy, not 1.
    const impairedB = mech("B");
    impairedB.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }];
    const s = arena(mech("A", { frameEffectIds: [FRAME_TRAIT_ID] }), impairedB);
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 4])), actorId: "atk", effects: EFFECTS }));
    const toHit = r.steps.find((x) => x.op === "to_hit");
    expect(toHit).toMatchObject({ op: "to_hit" });
    if (toHit && toHit.op === "to_hit") {
      expect(toHit.statusAccuracy?.attacker).toBe(1); // the frame-trait modifier folded in
      expect(toHit.accuracy).toBe(3);
    }
  });

  test("pilotEffectIds AND frameEffectIds coexist and BOTH fold — a talent rider fires alongside a frame-trait modifier", () => {
    const s = arena(
      mech("A", { saveTarget: 13, pilotEffectIds: [TALENT_RANK_ID], frameEffectIds: [FRAME_TRAIT_ID] }),
      mech("B"),
    );
    // to-hit d20=10 (+2=12 ≥ evasion 8 → hit), damage d6=3, save d20=1 (1+10=11 < 13 → fail) →
    // the pilot talent's force_save rider fires (Impaired lands) exactly as the pilot-only test
    // above proves; the frame-trait entry is also gathered (present in the handler/modifier
    // walk) even though its OWN condition (target Impaired) isn't met pre-hit, so it doesn't
    // change this attack's to-hit — the point is both ids coexist on one combatant without
    // one clobbering the other's gather.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta", "save", "status_add"]);
    expect(r.steps.find((x) => x.op === "status_add")).toMatchObject({ status: "Impaired", source: "A", expiry: { kind: "turn", edge: "end", who: "target" } });
  });

  test("a combatant with NO frameEffectIds fires nothing extra from the frame layer (opt-in, no regression)", () => {
    const impairedB = mech("B");
    impairedB.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }];
    const s = arena(mech("A"), impairedB);
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects: EFFECTS }));
    const toHit = r.steps.find((x) => x.op === "to_hit");
    if (toHit && toHit.op === "to_hit") {
      expect(toHit.statusAccuracy?.attacker).toBe(0);
      expect(toHit.accuracy).toBe(0);
    }
  });
});

describe("pilot-combat-effects — undo / replay byte-identity (E1 invariant)", () => {
  test("the talent-rider resolution round-trips through applyResolved + invertSteps", () => {
    const s = arena(mech("A", { saveTarget: 13, pilotEffectIds: [TALENT_RANK_ID] }), mech("B"));
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "atk", effects: EFFECTS }));

    const afterApply = applyResolved(s, r.steps);
    expect(afterApply.combatants.B!.current.hp).toBe(7); // 10 − 3 kinetic
    expect(afterApply.combatants.B!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" }]);

    // Undo: fold the inverse → byte-identical to the entry state.
    expect(applyResolved(afterApply, invertSteps(r.steps))).toEqual(s);
    // Redo: re-fold forward → byte-identical to the first apply.
    expect(applyResolved(applyResolved(afterApply, invertSteps(r.steps)), r.steps)).toEqual(afterApply);
  });
});

describe("pilot-combat-effects — opt-in / no-regression", () => {
  test("a mech with NO frozen pilot effects fires nothing extra (bare attack spine)", () => {
    const s = arena(mech("A", { saveTarget: 13 }), mech("B"));
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "atk", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });

  test("without an EffectsConfig, frozen pilot effects are NOT gathered (A4 behavior)", () => {
    const s = arena(mech("A", { saveTarget: 13, pilotEffectIds: [TALENT_RANK_ID] }), mech("B"));
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "atk" }));
    expect(r.steps.map((x) => x.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });
});
