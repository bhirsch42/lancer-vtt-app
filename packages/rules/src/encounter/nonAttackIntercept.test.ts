/**
 * `interceptNonAttackDamage` (`ll1-granted-reactions` S5): the gates it shares with the attack
 * window's `compileProtectorOffers`, the source it measures line of sight to, its prompt and
 * answers, and the live-HP read an emitter needs when the protector takes two shares of one blast.
 * The goldens through each emitter's real path live in the pack
 * (`packs/core-rulebook/entries/talents/bonded.2.non-attack.test.ts`); these use a bare Bondmate
 * clause so the seam is tested on its own.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, applyResolved, customTerrainCell, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { NeedsDecisionSignal, SEED_OVERLAY, recordedChoices, type LoadedOverlay, type OverlayEntry } from "./effects";
import { interceptNonAttackDamage, type InterceptNonAttackDamageArgs } from "./nonAttackIntercept";
import { resolveMineDetonation } from "./mine";
import { spawnMine } from "./spawn";
import { refereeIntent } from "./referee/refereeIntent";
import { refereeGmDamage } from "./referee/refereeGmDamage";

const INTERCEDE: OverlayEntry = {
  id: "Bondmate",
  effects: [{ kind: "triggered", name: "intercede", on: "damage", optional: true, protector: true, effect: [{ op: "redirect_pending_damage" }] }],
};
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, Bondmate: INTERCEDE };

function unit(id: string, pos: Cell, over: { statuses?: Combatant["statuses"]; kind?: Combatant["kind"]; hp?: number } = {}): Combatant {
  return {
    id,
    kind: over.kind ?? "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc", weapons: [] },
    current: { hp: over.hp ?? 20, heat: 0 },
    statuses: over.statuses ?? [],
    pos,
  };
}

const bondmateTo = (partner: string): Combatant["statuses"] => [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner }];

/** B (the target) at 0,0; C (B's protector) at 1,0; S (the source) at 4,0; S acting. */
function scene(opts: { cPos?: Cell; cStatuses?: Combatant["statuses"]; extra?: Combatant[]; acting?: boolean } = {}): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of [unit("B", squareCell(0, 0)), unit("C", opts.cPos ?? squareCell(1, 0), { statuses: opts.cStatuses ?? bondmateTo("B") }), unit("S", squareCell(4, 0)), ...(opts.extra ?? [])]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  if (opts.acting === false) return s;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "S" })).state;
}

function args(state: EncounterState, over: Partial<InterceptNonAttackDamageArgs> = {}): InterceptNonAttackDamageArgs {
  return { state, target: state.combatants.B!, source: { combatant: "S" }, emitter: "test", amount: 6, dtype: "kinetic", choices: undefined, interactive: true, dice: scriptedDiceSource([]), overlay: OVERLAY, ...over };
}

const PROMPT = "C#test#0:C";

function haltOf(fn: () => unknown): NeedsDecisionSignal {
  try {
    fn();
  } catch (sig) {
    if (sig instanceof NeedsDecisionSignal) return sig;
    throw sig;
  }
  throw new Error("expected a NeedsDecisionSignal");
}

describe("interceptNonAttackDamage — the offer", () => {
  test("unanswered and interactive: halts on the protector's own prompt, titled Intercede, keyed by the emitter", () => {
    const sig = haltOf(() => interceptNonAttackDamage(args(scene())));
    expect(sig.promptId).toBe(PROMPT);
    expect(sig.who).toBe("C");
    expect(sig.title).toBe("Intercede");
    expect(sig.options.map((o) => o.id)).toEqual(["use", "decline"]);
    expect(sig.prompt).toBe("C may Intercede — take B's 6 kinetic damage instead?");
  });

  test("Use: the protector takes it, and the spend names its intercede key", () => {
    const r = interceptNonAttackDamage(args(scene(), { choices: { [PROMPT]: "use" } }));
    expect(r).toEqual({ protectorId: "C", spend: { combatantId: "C", name: "intercede" }, steps: [], warnings: ["C intercedes, taking B's 6 kinetic damage."] });
  });

  test("Decline, and non-interactive with no answer: nothing", () => {
    expect(interceptNonAttackDamage(args(scene(), { choices: { [PROMPT]: "decline" } }))).toBeUndefined();
    expect(interceptNonAttackDamage(args(scene(), { interactive: false }))).toBeUndefined();
  });

  test("an effect context's ChoiceSource answers it like a choices map", () => {
    const r = interceptNonAttackDamage(args(scene(), { choices: recordedChoices({ [PROMPT]: "use" }) }));
    expect(r?.protectorId).toBe("C");
  });

  test("after end_turn has set the turn idle (a meltdown, an end-of-turn hazard): still sequenced combat", () => {
    const ended = unwrap(applyEncounter(scene(), { type: "end_turn", actorId: "gm", combatantId: "S" })).state;
    expect(ended.activation.turn.phase).toBe("idle");
    expect(interceptNonAttackDamage(args(ended, { choices: { [PROMPT]: "use" } }))?.protectorId).toBe("C");
  });

  test("a cell source measures line of sight to the cell", () => {
    expect(interceptNonAttackDamage(args(scene(), { source: { cell: squareCell(0, 0) }, choices: { "C#test#0:C": "use" } }))?.protectorId).toBe("C");
  });
});

describe("interceptNonAttackDamage — the gates (no offer, so no halt even when interactive)", () => {
  test("no source (ruling 5: GM damage, burn, heat)", () => {
    expect(interceptNonAttackDamage(args(scene(), { source: undefined }))).toBeUndefined();
  });

  test("no damage to take", () => {
    expect(interceptNonAttackDamage(args(scene(), { amount: 0 }))).toBeUndefined();
  });

  test("outside sequenced combat: no turn in progress and none taken yet", () => {
    expect(interceptNonAttackDamage(args(scene({ acting: false })))).toBeUndefined();
  });

  test("the protector is not adjacent to the target", () => {
    expect(interceptNonAttackDamage(args(scene({ cPos: squareCell(2, 0) })))).toBeUndefined();
  });

  test("the bond points at someone else", () => {
    expect(interceptNonAttackDamage(args(scene({ cStatuses: bondmateTo("S") })))).toBeUndefined();
  });

  test("a wall blocks the protector's sight of the source combatant", () => {
    const state = unwrap(applyEncounter(scene(), { type: "set_terrain", actorId: "gm", cell: squareCell(3, 0), terrain: customTerrainCell({ blocksSight: true }) })).state;
    expect(interceptNonAttackDamage(args(state))).toBeUndefined();
  });

  test("a wall blocks the protector's sight of the source cell", () => {
    const state = unwrap(applyEncounter(scene({ cPos: squareCell(0, 1) }), { type: "set_terrain", actorId: "gm", cell: squareCell(0, 3), terrain: customTerrainCell({ blocksSight: true }) })).state;
    expect(interceptNonAttackDamage(args(state, { source: { cell: squareCell(0, 5) } }))).toBeUndefined();
    expect(interceptNonAttackDamage(args(state, { source: { cell: squareCell(0, 0) }, choices: { [PROMPT]: "use" } }))?.protectorId).toBe("C");
  });

  test("the protector already used Intercede this round, or spent its reaction earlier in this resolution", () => {
    const base = scene();
    const used: EncounterState = { ...base, activation: { ...base.activation, reactionUses: { C: { intercede: 1 } } } };
    expect(interceptNonAttackDamage(args(used))).toBeUndefined();
    expect(interceptNonAttackDamage(args(base, { spentReactions: new Set(["C"]) }))).toBeUndefined();
  });

  test("a protector clause with no redirect is not offered here", () => {
    const overlay: LoadedOverlay = { ...SEED_OVERLAY, Bondmate: { id: "Bondmate", effects: [{ kind: "triggered", name: "intercede", on: "damage", optional: true, protector: true, effect: [{ op: "resist_pending_damage" }] }] } };
    expect(interceptNonAttackDamage(args(scene(), { overlay }))).toBeUndefined();
  });
});

describe("an emitter reads the protector live when it takes two shares (resolveMineDetonation)", () => {
  // A burst-1 mine at 0,1 catches B (0,0) and C (1,0). C is a pilot at 8 HP: B's 6 takes it to 2,
  // and its own 6 must start from 2, landing Down and Out. Read from its entry HP, the second share
  // would start from 8 again and the status would never land.
  function mineScene(): EncounterState {
    const mine = unwrap(spawnMine({ combatantId: "M", name: "M", burstRadius: 1, damage: 6, damageType: "kinetic", deployedBy: "S" }));
    return scene({ extra: [{ ...mine, pos: squareCell(0, 1), mineProfile: { ...mine.mineProfile!, armed: true } }] });
  }

  test("Use: C takes both shares from its running HP", () => {
    const base = mineScene();
    const state: EncounterState = { ...base, combatants: { ...base.combatants, C: { ...base.combatants.C!, kind: "pilot", base: { ...base.combatants.C!.base, destructionOutcome: "downAndOut" }, current: { ...base.combatants.C!.current, hp: 8 } } } };
    const r = resolveMineDetonation({ state, mineId: "M", dice: scriptedDiceSource([]), choices: { "C#mine.M#0:C": "use" }, interactive: true, overlay: OVERLAY });
    expect(r.damaged).toEqual([
      { id: "C", final: 6, dtype: "kinetic" },
      { id: "C", final: 6, dtype: "kinetic" },
    ]);
    expect(r.reactionSpentBy).toEqual([{ combatantId: "C", name: "intercede" }]);
    const after = applyResolved(state, r.steps);
    expect(after.combatants.B!.current.hp).toBe(20);
    expect(after.combatants.C!.current.hp).toBe(0);
    expect(after.combatants.C!.statuses.some((s) => s.name === "Down and Out")).toBe(true);
  });

  test("Use, the protector swept first: A's own share lands, then B's share starts from A's running HP", () => {
    // A (the protector, an 8-HP pilot) sorts before B, so its own hit comes first this time.
    const base = mineScene();
    const a: Combatant = { ...unit("A", squareCell(1, 1), { statuses: bondmateTo("B"), kind: "pilot", hp: 8 }), base: { ...base.combatants.C!.base, destructionOutcome: "downAndOut" } };
    const state: EncounterState = { ...base, combatants: { ...base.combatants, A: a } };
    const r = resolveMineDetonation({ state, mineId: "M", dice: scriptedDiceSource([]), choices: { "A#mine.M#0:A": "use", "C#mine.M#0:C": "decline" }, interactive: true, overlay: OVERLAY });
    const after = applyResolved(state, r.steps);
    expect(after.combatants.B!.current.hp).toBe(20);
    expect(after.combatants.A!.current.hp).toBe(0);
    expect(after.combatants.A!.statuses.some((s) => s.name === "Down and Out")).toBe(true);
  });
});

describe("a `damage` atom in an activation (resolveActivate → refereeIntent)", () => {
  // S's quick action deals 6 kinetic to its target. Activated against B, C may take it.
  const STRIKE: OverlayEntry = { id: "x_strike", effects: [{ kind: "action", activation: "quick", effect: [{ op: "damage", target: "target", amount: 6, dtype: "kinetic" }] }] };
  const overlay: LoadedOverlay = { ...OVERLAY, x_strike: STRIKE };
  function strikeScene(): EncounterState {
    const s = scene();
    return { ...s, combatants: { ...s.combatants, S: { ...s.combatants.S!, base: { ...s.combatants.S!.base, pilotEffectIds: ["x_strike"] } } } };
  }
  const strike = (choices?: Record<string, string>) =>
    refereeIntent(strikeScene(), { type: "request_activate", actor: "S", action: "x_strike", target: "B", ...(choices ? { choices } : {}) }, { actorId: "gm", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
  const PROMPT_S = "C#damage.S#0:C";

  test("unanswered: halts on C's prompt", () => {
    expect(strike().needsDecision).toMatchObject({ who: "C", promptId: PROMPT_S });
  });

  test("Use: C takes the 6, B nothing, and the plan spends C's intercede", () => {
    const plan = strike({ [PROMPT_S]: "use" });
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants.B!.current.hp).toBe(20);
    expect(plan.finalState.combatants.C!.current.hp).toBe(14);
    expect(plan.finalState.activation.reactionUses.C).toEqual({ intercede: 1 });
  });

  test("Decline: B takes the 6", () => {
    const plan = strike({ [PROMPT_S]: "decline" });
    expect(plan.finalState.combatants.B!.current.hp).toBe(14);
    expect(plan.finalState.activation.reactionUses.C).toBeUndefined();
  });
});

describe("a `damage` atom fired by the damage notification (resolveDamageTrigger)", () => {
  // GM damage names no source, so it offers nothing; B's own on-damage clause then deals B 3 more,
  // sourced at B, and that hit C may take.
  const RECOIL: OverlayEntry = { id: "Recoil", effects: [{ kind: "triggered", on: "damage", effect: [{ op: "damage", target: "self", amount: 3, dtype: "kinetic" }] }] };
  const overlay: LoadedOverlay = { ...OVERLAY, Recoil: RECOIL };
  function recoilScene(): EncounterState {
    const s = scene();
    return { ...s, combatants: { ...s.combatants, B: { ...s.combatants.B!, statuses: [{ name: "Recoil", expiry: { kind: "until_removed" } }] } } };
  }
  const gm = (choices?: Record<string, string>) =>
    refereeGmDamage(recoilScene(), { type: "request_gm_damage", target: "B", amount: 2, damageType: "kinetic", ...(choices ? { choices } : {}) }, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
  const PROMPT_B = "C#damage.B#0:C";

  test("unanswered: halts on C's prompt for the recoil, not for the GM's 2", () => {
    expect(gm().needsDecision).toMatchObject({ who: "C", promptId: PROMPT_B });
  });

  test("Use: B takes the GM's 2, C takes the recoil's 3, C's intercede spent", () => {
    const plan = gm({ [PROMPT_B]: "use" });
    expect(plan.finalState.combatants.B!.current.hp).toBe(18);
    expect(plan.finalState.combatants.C!.current.hp).toBe(17);
    expect(plan.finalState.activation.reactionUses.C).toEqual({ intercede: 1 });
  });
});
