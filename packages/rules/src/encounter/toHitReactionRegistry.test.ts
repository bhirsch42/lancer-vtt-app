/**
 * The attack-outcome reactions' **turret offer compiler**, in `reactionRegistry.test.ts`'s
 * sibling shape: direct `consultOutcome(ctx(...))` calls against a hand-built
 * {@link ToHitReactionContext}, over a synthetic fixture overlay standing in for the unauthored
 * `ms_turret_drones` Turret Attack clause.
 *
 * **Fixture overlay, not the real `ms_turret_drones` entry — an honest limitation.** These
 * tests prove the compiler's own eligibility gates and outcome-composition are correct
 * against ANY clause shaped like Turret Attack (`on: "attack"`, `optional: true`,
 * `match: { hit: true }`). They do NOT prove the real `ms_turret_drones` overlay entry actually
 * reaches this window end-to-end — that is `carrierVectorReach.pin.test.ts`'s job and the
 * entry test. A green run here is atom-function, not reachability (this codebase's
 * own scar tissue).
 */
import { describe, expect, test } from "bun:test";
import { customTerrainCell, applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import {
  TO_HIT_ACCEPT_OPTION,
  TO_HIT_DECLINE_OPTION,
  type ToHitReactionContext,
} from "./toHitReactionRegistry";
import { consultOutcome, consultReactions } from "./outcomeListeners.testing";
import { isReactionPromptId, reactionDefenderId } from "./reactionRegistry";
import { NeedsDecisionSignal } from "./effects/interpret";
import type { LoadedOverlay } from "./effects";

const TURRET_SYSTEM_ID = "ms_turret_drones";

/** The synthetic stand-in for the unauthored Turret Attack clause (see this file's header doc). */
const TURRET_OVERLAY: LoadedOverlay = {
  [TURRET_SYSTEM_ID]: {
    id: TURRET_SYSTEM_ID,
    effects: [
      {
        kind: "triggered",
        on: "attack",
        optional: true,
        name: "turret_attack",
        match: { family: "attack", hit: true },
        effect: [{ op: "extra_damage", amount: 3, dtype: "kinetic" }],
      },
    ],
  },
};

type CombatantArgs = {
  id: string;
  x?: number;
  y?: number;
  kind?: Combatant["kind"];
  allegiance?: Combatant["base"]["allegiance"];
  statuses?: Combatant["statuses"];
  equippedSystems?: Combatant["base"]["equippedSystems"];
  objectGroupId?: string;
  /** The self-routed miss-reaction compiler's own carrier vector (`compileSelfRoutedMissReactionOffers`). */
  pilotEffectIds?: string[];
};

/** A mech/object fixture (base fields are kind-agnostic). */
function unit(args: CombatantArgs): Combatant {
  const { id, x, y, kind = "mech", allegiance = "pc", statuses = [], equippedSystems, objectGroupId, pilotEffectIds } = args;
  return {
    id,
    kind,
    name: id,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      allegiance,
      ...(equippedSystems !== undefined ? { equippedSystems } : {}),
      ...(pilotEffectIds !== undefined ? { pilotEffectIds } : {}),
    },
    current: { hp: 20, heat: 0 },
    statuses,
    ...(x !== undefined && y !== undefined ? { pos: squareCell(x, y) } : {}),
    ...(objectGroupId !== undefined ? { objectGroupId } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** An arena with `activeId` mid-turn — the outcome's offers open only during "acting". */
function combat(activeId: string, ...cs: Combatant[]): EncounterState {
  const s = arena(...cs);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: activeId })).state;
}

/** Override the round-scoped reaction ledger (to test "already used this round → no offer"). */
function withReactionUses(s: EncounterState, reactionUses: Record<string, Record<string, number>>): EncounterState {
  return { ...s, activation: { ...s.activation, reactionUses } };
}

const DEPLOYER: CombatantArgs = { id: "D", x: 0, y: 0, equippedSystems: [{ id: TURRET_SYSTEM_ID, instanceId: "system:0", name: "Turret Drones" }] };
const DRONE = (over: Partial<CombatantArgs> = {}): CombatantArgs => ({ id: "T", x: 2, y: 0, kind: "object", objectGroupId: "D:turret_drones", ...over });

/** A(attacker/ally, 4,0) hits E(enemy, 10,0); D(deployer, 0,0) has a live drone T(2,0) — within Range 10 of A, LoS to E. */
function scene(over: { attacker?: Partial<CombatantArgs>; drone?: Partial<CombatantArgs>; deployer?: Partial<CombatantArgs>; enemyX?: number } = {}): EncounterState {
  return combat(
    "A",
    unit({ id: "A", x: 4, y: 0, ...over.attacker }),
    unit({ id: "E", x: over.enemyX ?? 10, y: 0, allegiance: "npc" }),
    unit({ ...DEPLOYER, ...over.deployer }),
    unit({ ...DRONE(), ...over.drone }),
  );
}

function ctx(over: Partial<ToHitReactionContext> & { state: EncounterState }): ToHitReactionContext {
  const { state } = over;
  return {
    attacker: state.combatants["A"]!,
    target: state.combatants["E"]!,
    isHit: true,
    isCrit: false,
    choices: undefined,
    interactive: false,
    dice: scriptedDiceSource([]),
    overlay: TURRET_OVERLAY,
    ...over,
  };
}

describe("outcomeReactions — the turret offer compiler (compileTurretOffers)", () => {
  test("a hit within range, LoS, and ally gates: the offer is eligible (non-interactive default declines, no steps)", () => {
    const outcome = consultOutcome(ctx({ state: scene() }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("interactive + unanswered: throws NeedsDecisionSignal, who = the DEPLOYER (neither attacker nor target)", () => {
    let caught: NeedsDecisionSignal | undefined;
    try {
      consultOutcome(ctx({ state: scene(), interactive: true }));
    } catch (e) {
      caught = e as NeedsDecisionSignal;
    }
    expect(caught).toBeInstanceOf(NeedsDecisionSignal);
    expect(caught!.who).toBe("D");
    expect(caught!.promptId).toBe("D#E#0:D"); // <offerId>:<deciderId>, offerId = <source>#<targetId>#<clauseIndex>
  });

  test("D2 (review pin) — the compiled promptId IS a recognized reaction prompt, and reactionDefenderId reads back the DEPLOYER (neither attacker nor target)", () => {
    // Derived from the compiler's REAL thrown signal, not a hand-written literal — a hand-copied
    // string would be a tautological pin of nothing but itself.
    let caught: NeedsDecisionSignal | undefined;
    try {
      consultOutcome(ctx({ state: scene(), interactive: true }));
    } catch (e) {
      caught = e as NeedsDecisionSignal;
    }
    expect(caught).toBeInstanceOf(NeedsDecisionSignal);
    const promptId = caught!.promptId;
    expect(isReactionPromptId(promptId)).toBe(true);
    expect(reactionDefenderId(promptId)).toBe("D");
  });

  test("a recorded ACCEPT answer interprets the authored effect atoms (3 Kinetic to the ATTACKER's target) and spends the deployer's reaction", () => {
    const state = scene();
    const outcome = consultOutcome(ctx({ state, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } }));
    expect(outcome.steps).toEqual([
      { op: "damage", dtype: "kinetic", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "E" },
      { op: "hp_delta", target: "E", delta: -3 },
    ]);
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "D", name: "turret_attack" }]);
  });

  test("a recorded DECLINE answer is inert (no steps, nothing spent)", () => {
    const outcome = consultOutcome(ctx({ state: scene(), choices: { "D#E#0:D": TO_HIT_DECLINE_OPTION } }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("a MISS never offers Turret Attack (RAW: 'makes a successful attack')", () => {
    const outcome = consultOutcome(ctx({ state: scene(), isHit: false, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("per-target namespacing: the SAME deployer/drone compiles a DIFFERENT prompt id for a different target", () => {
    const state = combat(
      "A",
      unit({ id: "A", x: 4, y: 0 }),
      unit({ id: "E1", x: 10, y: 0, allegiance: "npc" }),
      unit({ id: "E2", x: -6, y: 0, allegiance: "npc" }), // also within LoS/range of the drone
      unit({ ...DEPLOYER }),
      unit({ ...DRONE() }),
    );
    let promptId1: string | undefined;
    let promptId2: string | undefined;
    try {
      consultOutcome({ ...ctx({ state }), target: state.combatants["E1"]!, interactive: true });
    } catch (e) {
      promptId1 = (e as NeedsDecisionSignal).promptId;
    }
    try {
      consultOutcome({ ...ctx({ state }), target: state.combatants["E2"]!, interactive: true });
    } catch (e) {
      promptId2 = (e as NeedsDecisionSignal).promptId;
    }
    expect(promptId1).toBeDefined();
    expect(promptId2).toBeDefined();
    expect(promptId1).not.toBe(promptId2);
  });

  // ── every eligibility gate gets a negative case ──

  test("GATE — no deployed turret group at all: no offer", () => {
    const state = combat("A", unit({ id: "A", x: 4, y: 0 }), unit({ id: "E", x: 10, y: 0, allegiance: "npc" }), unit({ ...DEPLOYER }));
    const outcome = consultOutcome(ctx({ state, interactive: true, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } }));
    expect(outcome).toEqual({ steps: [] }); // no drone in state ⇒ no offer, never even reaches the recorded answer.
  });

  test("GATE — a deployed group with the WRONG groupId suffix (not a turret) is never mistaken for one", () => {
    const state = scene({ drone: { objectGroupId: "D:jericho_cover" } });
    const outcome = consultOutcome(ctx({ state, interactive: true, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — a Destroyed drone can't fire: no offer", () => {
    const state = scene({ drone: { statuses: [{ name: "Destroyed", expiry: { kind: "until_removed" } }] } });
    const outcome = consultOutcome(ctx({ state, interactive: true, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — the deployer must be the attacker's ALLY: an enemy deployer's turret never offers", () => {
    const state = scene({ deployer: { allegiance: "npc" } });
    const outcome = consultOutcome(ctx({ state, interactive: true, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — Range 10 from the ATTACKER holds at exactly 10, fails at 11", () => {
    // Drone at (2,0); attacker at (12,0) ⇒ range 10 (exactly in range).
    const inRange = scene({ attacker: { x: 12 } });
    expect(consultOutcome(ctx({ state: inRange, interactive: true, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } })).steps.length).toBeGreaterThan(0);

    // Drone at (2,0); attacker at (13,0) ⇒ range 11 (just out of range).
    const outOfRange = scene({ attacker: { x: 13 }, enemyX: 20 });
    const outcome = consultOutcome(ctx({ state: outOfRange, interactive: true, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — line of sight from the DRONE to the target: blocked by intervening terrain ⇒ no offer", () => {
    const base = scene();
    const blocked = unwrap(
      applyEncounter(base, { type: "set_terrain", actorId: "gm", cell: squareCell(6, 0), terrain: customTerrainCell({ blocksSight: true }) }),
    ).state;
    const outcome = consultOutcome(ctx({ state: blocked, interactive: true, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — the deployer's own reaction availability: Jammed forbids the reaction (RAW p.78, checkReactionStatusLegality)", () => {
    const state = scene({ deployer: { statuses: [{ name: "Jammed", expiry: { kind: "until_removed" } }] } });
    const outcome = consultOutcome(ctx({ state, interactive: true, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — the allowance is derived from LIVE group members (1 drone ⇒ 1/round): a second use in the same round is refused", () => {
    const state = withReactionUses(scene(), { D: { turret_attack: 1 } });
    const outcome = consultOutcome(ctx({ state, interactive: true, choices: { "D#E#0:D": TO_HIT_ACCEPT_OPTION } }));
    expect(outcome).toEqual({ steps: [] }); // the offer was never even eligible — the recorded answer is never consulted.
  });

  test("GATE — a clause with no `optional: true` is an automatic on-hit rider, not a reaction offer, and is never gathered here", () => {
    const automaticOverlay: LoadedOverlay = {
      [TURRET_SYSTEM_ID]: {
        id: TURRET_SYSTEM_ID,
        effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "extra_damage", amount: 3, dtype: "kinetic" }] }],
      },
    };
    const outcome = consultOutcome(ctx({ state: scene(), overlay: automaticOverlay, interactive: true }));
    expect(outcome).toEqual({ steps: [] }); // never even offered — not interactive-halted either, since it isn't a compiled offer at all.
  });
});

// ── the miss-side Valiant Aid compiler (compileValiantAidOffers) ──
// A fixture status overlay standing in for the unauthored Exemplar's Mark entry (the pack
// owns the real `t_exemplar:1` content; a green run here is atom-function, not reachability).

const EXEMPLAR_MARK_STATUS = "Exemplar's Mark";

/** The synthetic stand-in for the unauthored Exemplar's Mark clause. */
const VALIANT_AID_OVERLAY: LoadedOverlay = {
  [EXEMPLAR_MARK_STATUS]: {
    id: EXEMPLAR_MARK_STATUS,
    effects: [
      {
        kind: "triggered",
        on: "attack",
        optional: true,
        name: "valiant_aid",
        match: { family: "attack", hit: false },
        // Valiant Aid's own consequence (the reroll) rides `ToHitReactionOutcome.reroll`, not
        // an interpreted effect atom — this clause carries none, mirroring the real entry's
        // shape.
        effect: [],
      },
    ],
  },
};

/** A(attacker/ally) misses E(enemy, marked by X the Exemplar — an ally of A). */
function valiantAidScene(over: {
  attacker?: Partial<CombatantArgs>;
  target?: Partial<CombatantArgs>;
  exemplar?: Partial<CombatantArgs>;
  /** `"sourced"` (default) — the mark carries `source: "X"`. `"sourceless"` — a GM-applied mark with no `source` at all. `"none"` — no mark whatsoever. */
  mark?: "sourced" | "sourceless" | "none";
} = {}): EncounterState {
  const mark = over.mark ?? "sourced";
  const statuses: Combatant["statuses"] =
    mark === "none"
      ? []
      : mark === "sourceless"
        ? [{ name: EXEMPLAR_MARK_STATUS, expiry: { kind: "until_removed" } }]
        : [{ name: EXEMPLAR_MARK_STATUS, expiry: { kind: "until_removed" }, source: "X" }];
  return combat(
    "A",
    unit({ id: "A", x: 0, y: 0, ...over.attacker }),
    unit({ id: "E", x: 5, y: 0, allegiance: "npc", statuses, ...over.target }),
    unit({ id: "X", x: 0, y: 0, ...over.exemplar }),
  );
}

function vaCtx(over: Partial<ToHitReactionContext> & { state: EncounterState }): ToHitReactionContext {
  const { state } = over;
  return {
    attacker: state.combatants["A"]!,
    target: state.combatants["E"]!,
    isHit: false, // Valiant Aid triggers on a MISS.
    isCrit: false,
    choices: undefined,
    interactive: false,
    dice: scriptedDiceSource([]),
    overlay: VALIANT_AID_OVERLAY,
    ...over,
  };
}

describe("outcomeReplacements — the Valiant Aid compiler (compileValiantAidOffers, D4/D6/D7)", () => {
  test("a miss with a source-scoped mark: interactive + unanswered throws NeedsDecisionSignal, who = the EXEMPLAR (D7's FIRST prompt)", () => {
    let caught: NeedsDecisionSignal | undefined;
    try {
      consultOutcome(vaCtx({ state: valiantAidScene(), interactive: true }));
    } catch (e) {
      caught = e as NeedsDecisionSignal;
    }
    expect(caught).toBeInstanceOf(NeedsDecisionSignal);
    expect(caught!.who).toBe("X");
    expect(isReactionPromptId(caught!.promptId)).toBe(true);
    expect(reactionDefenderId(caught!.promptId)).toBe("X");
  });

  test("the Exemplar recorded 'use': the ally's reroll offer NOW appears — interactive + unanswered throws NeedsDecisionSignal who = the ALLY (D7's SECOND, chained prompt)", () => {
    const state = valiantAidScene();
    // Derive the Exemplar's own promptId from the FIRST halt, non-tautologically.
    let firstPromptId: string | undefined;
    try {
      consultOutcome(vaCtx({ state, interactive: true }));
    } catch (e) {
      firstPromptId = (e as NeedsDecisionSignal).promptId;
    }
    expect(firstPromptId).toBeDefined();
    let caught: NeedsDecisionSignal | undefined;
    try {
      consultOutcome(vaCtx({ state, interactive: true, choices: { [firstPromptId!]: TO_HIT_ACCEPT_OPTION } }));
    } catch (e) {
      caught = e as NeedsDecisionSignal;
    }
    expect(caught).toBeInstanceOf(NeedsDecisionSignal);
    expect(caught!.who).toBe("A"); // the acting attacker — an ORDINARY same-actor prompt.
    expect(caught!.promptId).not.toBe(firstPromptId);
  });

  test("the Exemplar declines: the ally is NEVER even offered a reroll (no second prompt, nothing spent)", () => {
    const state = valiantAidScene();
    let firstPromptId: string | undefined;
    try {
      consultOutcome(vaCtx({ state, interactive: true }));
    } catch (e) {
      firstPromptId = (e as NeedsDecisionSignal).promptId;
    }
    const outcome = consultOutcome(vaCtx({ state, interactive: true, choices: { [firstPromptId!]: TO_HIT_DECLINE_OPTION } }));
    expect(outcome).toEqual({ steps: [] }); // no halt — the decline resolved the WHOLE gather, no second offer compiled.
  });

  test("both accept: the reaction is spent AND the reroll is SIGNALED (D6, corrected) — the actual redraw is resolve/toHit.ts's job, not this compiler's, since only resolve/toHit.ts holds netAcc/the advantage flag", () => {
    const state = valiantAidScene();
    let firstPromptId: string | undefined;
    try {
      consultOutcome(vaCtx({ state, interactive: true }));
    } catch (e) {
      firstPromptId = (e as NeedsDecisionSignal).promptId;
    }
    let secondPromptId: string | undefined;
    try {
      consultOutcome(vaCtx({ state, interactive: true, choices: { [firstPromptId!]: TO_HIT_ACCEPT_OPTION } }));
    } catch (e) {
      secondPromptId = (e as NeedsDecisionSignal).promptId;
    }
    const outcome = consultOutcome(
      vaCtx({
        state,
        // Deliberately NOT scripted with a face this offer would draw — proving (below) that
        // this compiler draws NOTHING itself; the dice source is left untouched.
        dice: scriptedDiceSource([]),
        choices: { [firstPromptId!]: TO_HIT_ACCEPT_OPTION, [secondPromptId!]: TO_HIT_ACCEPT_OPTION },
      }),
    );
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "X", name: "valiant_aid" }]);
    expect(outcome.reroll).toBe(true);
    expect(outcome.steps).toEqual([]);
  });

  test("D7's spend-on-accept semantic: the Exemplar's reaction is spent even when the ALLY declines the reroll (a declining ally still consumed the offered aid)", () => {
    const state = valiantAidScene();
    let firstPromptId: string | undefined;
    try {
      consultOutcome(vaCtx({ state, interactive: true }));
    } catch (e) {
      firstPromptId = (e as NeedsDecisionSignal).promptId;
    }
    let secondPromptId: string | undefined;
    try {
      consultOutcome(vaCtx({ state, interactive: true, choices: { [firstPromptId!]: TO_HIT_ACCEPT_OPTION } }));
    } catch (e) {
      secondPromptId = (e as NeedsDecisionSignal).promptId;
    }
    const outcome = consultOutcome(
      vaCtx({ state, choices: { [firstPromptId!]: TO_HIT_ACCEPT_OPTION, [secondPromptId!]: TO_HIT_DECLINE_OPTION } }),
    );
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "X", name: "valiant_aid" }]);
    expect(outcome.reroll).toBeUndefined();
  });

  test("a HIT never offers Valiant Aid (RAW: 'misses')", () => {
    const outcome = consultOutcome(vaCtx({ state: valiantAidScene(), isHit: true, interactive: true }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — a source-less (GM-applied, no --source) mark has nobody to route the offer to: no offer", () => {
    const outcome = consultOutcome(vaCtx({ state: valiantAidScene({ mark: "sourceless" }), interactive: true }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — the Exemplar's own reaction availability: an already-used Valiant Aid this round refuses a second offer", () => {
    const state = withReactionUses(valiantAidScene(), { X: { valiant_aid: 1 } });
    const outcome = consultOutcome(vaCtx({ state, interactive: true }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — no mark at all: no offer", () => {
    const outcome = consultOutcome(vaCtx({ state: valiantAidScene({ mark: "none" }), interactive: true }));
    expect(outcome).toEqual({ steps: [] });
  });
});

// ── the self-routed miss-side reaction compiler
// (compileSelfRoutedMissReactionOffers, consulted by outcomeReactions on a miss) ──
// A fixture pilot-effect overlay standing in for the unauthored `t_ace:1` Acrobatics
// clause (the pack owns the real entry — see this file's header note on
// what these tests do NOT prove). Deliberately gated on the carrier's own Flying status (a
// synthetic addition, not part of RAW's actual trigger) purely so `actors.self` resolving to
// the TARGET, not the attacker, is independently provable (below).

const ACE_ACROBATICS_ID = "fx_test_ace_acrobatics";

/** The synthetic stand-in for the unauthored Acrobatics reaction clause. */
const ACE_ACROBATICS_OVERLAY: LoadedOverlay = {
  [ACE_ACROBATICS_ID]: {
    id: ACE_ACROBATICS_ID,
    effects: [
      {
        kind: "triggered",
        on: "attack",
        optional: true,
        name: "ace_acrobatics",
        match: { family: "attack", hit: false },
        condition: { op: "has_status", who: "self", status: "Flying" },
        effect: [{ op: "move_self_toward_target", dist: 2, who: "self", toward: "chosen" }],
      },
    ],
  },
};

/** A(attacker, 0,0) misses E(target, 5,0) — E carries Flying + the fixture pilot effect. */
function selfRoutedMissScene(over: {
  attacker?: Partial<CombatantArgs>;
  target?: Partial<CombatantArgs>;
  targetFlying?: boolean;
  attackerFlying?: boolean;
} = {}): EncounterState {
  const targetFlying = over.targetFlying ?? true;
  const attackerFlying = over.attackerFlying ?? false;
  const targetStatuses: Combatant["statuses"] = targetFlying ? [{ name: "Flying", expiry: { kind: "until_removed" } }] : [];
  const attackerStatuses: Combatant["statuses"] = attackerFlying ? [{ name: "Flying", expiry: { kind: "until_removed" } }] : [];
  return combat(
    "A",
    unit({ id: "A", x: 0, y: 0, statuses: attackerStatuses, ...over.attacker }),
    unit({ id: "E", x: 5, y: 0, allegiance: "npc", statuses: targetStatuses, pilotEffectIds: [ACE_ACROBATICS_ID], ...over.target }),
  );
}

function srCtx(over: Partial<ToHitReactionContext> & { state: EncounterState }): ToHitReactionContext {
  const { state } = over;
  return {
    attacker: state.combatants["A"]!,
    target: state.combatants["E"]!,
    isHit: false, // the self-routed miss reaction only ever triggers on a MISS.
    isCrit: false,
    choices: undefined,
    interactive: false,
    dice: scriptedDiceSource([]),
    overlay: ACE_ACROBATICS_OVERLAY,
    ...over,
  };
}

describe("gatherSelfRoutedMissReaction — the self-routed miss-side compiler (compileSelfRoutedMissReactionOffers)", () => {
  test("a miss with Flying: interactive + unanswered throws NeedsDecisionSignal, who = the TARGET (the decider IS the missed defender)", () => {
    let caught: NeedsDecisionSignal | undefined;
    try {
      consultReactions(srCtx({ state: selfRoutedMissScene(), interactive: true }));
    } catch (e) {
      caught = e as NeedsDecisionSignal;
    }
    expect(caught).toBeInstanceOf(NeedsDecisionSignal);
    expect(caught!.who).toBe("E");
    expect(caught!.answerKind).toBe("options"); // the accept/decline offer prompt — not the spatial halt yet.
    expect(isReactionPromptId(caught!.promptId)).toBe(true);
    expect(reactionDefenderId(caught!.promptId)).toBe("E");
  });

  test("the outcome's replacements never include this offer: it is a reaction to the landed outcome", () => {
    // Even interactive + a miss + Flying: the replacements are only the target's hit-side offers and
    // Valiant Aid. Acrobatics is asked after the outcome lands, on its final verdict.
    const outcome = consultOutcome(srCtx({ state: selfRoutedMissScene(), interactive: true }), "replacements");
    expect(outcome).toEqual({ steps: [] });
  });

  test("recorded ACCEPT with no recorded direction yet: throws a SECOND NeedsDecisionSignal — answerKind 'direction', who = the TARGET, no listed options", () => {
    const state = selfRoutedMissScene();
    let firstPromptId: string | undefined;
    try {
      consultReactions(srCtx({ state, interactive: true }));
    } catch (e) {
      firstPromptId = (e as NeedsDecisionSignal).promptId;
    }
    expect(firstPromptId).toBeDefined();
    let caught: NeedsDecisionSignal | undefined;
    try {
      consultReactions(srCtx({ state, interactive: true, choices: { [firstPromptId!]: TO_HIT_ACCEPT_OPTION } }));
    } catch (e) {
      caught = e as NeedsDecisionSignal;
    }
    expect(caught).toBeInstanceOf(NeedsDecisionSignal);
    expect(caught!.answerKind).toBe("direction");
    expect(caught!.who).toBe("E");
    expect(caught!.options).toEqual([]);
    expect(caught!.promptId).toBe("move_toward:E");
  });

  test("recorded ACCEPT + a recorded direction (ctx.toward): completes the move and spends the reaction — the direction round-trip", () => {
    const state = selfRoutedMissScene();
    let firstPromptId: string | undefined;
    try {
      consultReactions(srCtx({ state, interactive: true }));
    } catch (e) {
      firstPromptId = (e as NeedsDecisionSignal).promptId;
    }
    const outcome = consultReactions(
      srCtx({
        state,
        interactive: true,
        toward: squareCell(7, 0),
        choices: { [firstPromptId!]: TO_HIT_ACCEPT_OPTION },
      }),
    );
    expect(outcome.steps).toEqual([{ op: "forced_move", target: "E", from: squareCell(5, 0), to: squareCell(7, 0), distance: 2 }]);
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "E", name: "ace_acrobatics" }]);
  });

  test("recorded DECLINE is inert: no steps, nothing spent (declining costs nothing)", () => {
    const state = selfRoutedMissScene();
    let firstPromptId: string | undefined;
    try {
      consultReactions(srCtx({ state, interactive: true }));
    } catch (e) {
      firstPromptId = (e as NeedsDecisionSignal).promptId;
    }
    const outcome = consultReactions(srCtx({ state, choices: { [firstPromptId!]: TO_HIT_DECLINE_OPTION } }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("a HIT never offers the reaction (RAW: 'any time an attack misses you')", () => {
    const outcome = consultReactions(srCtx({ state: selfRoutedMissScene(), isHit: true, interactive: true }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("non-interactive (replay/CLI) with no recorded answer defaults to DECLINE — no halt at all", () => {
    const outcome = consultReactions(srCtx({ state: selfRoutedMissScene(), interactive: false }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — the target's own reaction availability: an already-used reaction this round refuses a second offer", () => {
    const state = withReactionUses(selfRoutedMissScene(), { E: { ace_acrobatics: 1 } });
    const outcome = consultReactions(srCtx({ state, interactive: true }));
    expect(outcome).toEqual({ steps: [] }); // never even eligible — the recorded answer is never consulted.
  });

  test("GATE — actors.self resolves to the TARGET, not the attacker: the attacker's OWN Flying status does not satisfy the target's condition", () => {
    // The attacker is Flying, the TARGET is not — if `actors.self` were mis-bound to the
    // attacker (the bug this design point guards against), this would wrongly compile an
    // offer. It must not.
    const outcome = consultReactions(
      srCtx({ state: selfRoutedMissScene({ targetFlying: false, attackerFlying: true }), interactive: true }),
    );
    expect(outcome).toEqual({ steps: [] });
  });

  test("CONTROL — the SAME scene with the TARGET (not the attacker) Flying DOES compile the offer, proving the gate above discriminates on the real condition, not a structural absence", () => {
    const state = selfRoutedMissScene({ targetFlying: true, attackerFlying: false });
    let firstPromptId: string | undefined;
    try {
      consultReactions(srCtx({ state, interactive: true }));
    } catch (e) {
      firstPromptId = (e as NeedsDecisionSignal).promptId;
    }
    expect(firstPromptId).toBeDefined();
    const outcome = consultReactions(srCtx({ state, choices: { [firstPromptId!]: TO_HIT_ACCEPT_OPTION } }));
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "E", name: "ace_acrobatics" }]);
  });

  test("GATE — the top-level isHit check ALSO independently withholds the offer on a hit, even for a clause with NO `match` field to fall back on", () => {
    // Every other test's fixture carries `match: { hit: false }`, so `evaluateMatch` alone
    // already filters a hit out — this fixture omits `match` entirely, isolating the top-level
    // `if (ctx.isHit) return []` gate as the ONLY thing standing between a hit and a spurious
    // offer (mutation-tested: deleting that one line reddens ONLY this test, nothing else in
    // this describe block).
    const matchlessOverlay: LoadedOverlay = {
      [ACE_ACROBATICS_ID]: {
        id: ACE_ACROBATICS_ID,
        effects: [
          {
            kind: "triggered",
            on: "attack",
            optional: true,
            name: "ace_acrobatics",
            effect: [{ op: "move_self_toward_target", dist: 2, who: "self", toward: "chosen" }],
          },
        ],
      },
    };
    const outcome = consultReactions(
      srCtx({ state: selfRoutedMissScene(), overlay: matchlessOverlay, isHit: true, interactive: true }),
    );
    expect(outcome).toEqual({ steps: [] });
  });

  test("GATE — a clause with no `optional: true` is an automatic on-miss rider, not a reaction offer, and is never gathered here", () => {
    const automaticOverlay: LoadedOverlay = {
      [ACE_ACROBATICS_ID]: {
        id: ACE_ACROBATICS_ID,
        effects: [
          {
            kind: "triggered",
            on: "attack",
            match: { family: "attack", hit: false },
            condition: { op: "has_status", who: "self", status: "Flying" },
            effect: [{ op: "move_self_toward_target", dist: 2, who: "self", toward: "chosen" }],
          },
        ],
      },
    };
    const outcome = consultReactions(srCtx({ state: selfRoutedMissScene(), overlay: automaticOverlay, interactive: true }));
    expect(outcome).toEqual({ steps: [] });
  });

  test("the offer id is namespaced against the ATTACKER, not just the target — two different attackers missing the SAME defender compile DIFFERENT prompt ids", () => {
    const state = combat(
      "A1",
      unit({ id: "A1", x: 0, y: 0 }),
      unit({ id: "A2", x: -5, y: 0 }),
      unit({ id: "E", x: 5, y: 0, allegiance: "npc", statuses: [{ name: "Flying", expiry: { kind: "until_removed" } }], pilotEffectIds: [ACE_ACROBATICS_ID] }),
    );
    let promptId1: string | undefined;
    let promptId2: string | undefined;
    try {
      consultReactions({ ...srCtx({ state }), attacker: state.combatants["A1"]!, interactive: true });
    } catch (e) {
      promptId1 = (e as NeedsDecisionSignal).promptId;
    }
    try {
      consultReactions({ ...srCtx({ state }), attacker: state.combatants["A2"]!, interactive: true });
    } catch (e) {
      promptId2 = (e as NeedsDecisionSignal).promptId;
    }
    expect(promptId1).toBeDefined();
    expect(promptId2).toBeDefined();
    expect(promptId1).not.toBe(promptId2);
  });
});

// ── Colon-bearing ids on the attack outcome (`reactionPromptId`'s own doc) ──
// A deployed object's id (`spawnObjectGroup` mints `<deployer>:<system>:<n>`) can be the
// attacker's TARGET, and every to-hit offer id folds in the target or attacker id. Each test below
// gathers the compiler's REAL thrown signal against a colon-bearing id and asserts it still routes,
// so reverting any one to-hit site to the hand-built `${offerId}:${deciderId}` template fails here.

/** The colon-bearing combatant id `spawnObjectGroup` mints for a deployed turret-drone section. */
const COLON_TARGET = "X:turret_drones:0";

function caughtSignal(run: () => unknown): NeedsDecisionSignal {
  try {
    run();
  } catch (e) {
    if (e instanceof NeedsDecisionSignal) return e;
    throw e;
  }
  throw new Error("expected a NeedsDecisionSignal");
}

/** A synthetic optional on-HIT pilot-effect clause, standing in for Hunker Down (`compileHitOffers`). */
const HIT_REACTION_ID = "fx_test_hunker_down";
const HIT_REACTION_OVERLAY: LoadedOverlay = {
  [HIT_REACTION_ID]: {
    id: HIT_REACTION_ID,
    effects: [{ kind: "triggered", on: "attack", optional: true, name: "hunker_down", match: { family: "attack", hit: true }, effect: [] }],
  },
};

describe("to-hit reaction prompt ids — a colon-bearing target or attacker id still routes to the decider", () => {
  test("turret (compileTurretOffers): a hit on a deployed object — the offer id folds in the colon-bearing target id", () => {
    const state = combat(
      "A",
      unit({ id: "A", x: 4, y: 0 }),
      unit({ id: COLON_TARGET, x: 10, y: 0, kind: "object", allegiance: "npc" }),
      unit({ ...DEPLOYER }),
      unit({ ...DRONE() }),
    );
    const signal = caughtSignal(() => consultOutcome({ ...ctx({ state }), target: state.combatants[COLON_TARGET]!, interactive: true }));
    expect(signal.who).toBe("D");
    expect(signal.promptId).toBe("D#X%3Aturret_drones%3A0#0:D");
    expect(isReactionPromptId(signal.promptId)).toBe(true);
    expect(reactionDefenderId(signal.promptId)).toBe("D");
    // The recorded answer keyed by that prompt id is found again on the resubmit.
    const outcome = consultOutcome({ ...ctx({ state }), target: state.combatants[COLON_TARGET]!, choices: { [signal.promptId]: TO_HIT_ACCEPT_OPTION } });
    expect(outcome.spendReactionBy).toEqual([{ combatantId: "D", name: "turret_attack" }]);
  });

  test("Valiant Aid (compileValiantAidOffers): both the Exemplar's prompt and the chained reroll prompt route when the missed target's id carries colons", () => {
    const state = valiantAidScene({ target: { id: COLON_TARGET } });
    const run = (choices?: Record<string, string>) =>
      consultOutcome(vaCtx({ state, target: state.combatants[COLON_TARGET]!, interactive: true, ...(choices ? { choices } : {}) }));
    const first = caughtSignal(() => run());
    expect(first.who).toBe("X");
    expect(isReactionPromptId(first.promptId)).toBe(true);
    expect(reactionDefenderId(first.promptId)).toBe("X");
    const second = caughtSignal(() => run({ [first.promptId]: TO_HIT_ACCEPT_OPTION }));
    expect(second.who).toBe("A");
    expect(isReactionPromptId(second.promptId)).toBe(true);
    expect(reactionDefenderId(second.promptId)).toBe("A");
  });

  test("Valiant Aid reroll (compileValiantAidOffers): a colon-bearing ATTACKER id (the reroll's decider and part of both offer ids) still routes", () => {
    const attackerId = "A:jericho:0";
    const state = combat(
      attackerId,
      unit({ id: attackerId, x: 0, y: 0 }),
      unit({ id: "E", x: 5, y: 0, allegiance: "npc", statuses: [{ name: EXEMPLAR_MARK_STATUS, expiry: { kind: "until_removed" }, source: "X" }] }),
      unit({ id: "X", x: 0, y: 0 }),
    );
    const run = (choices?: Record<string, string>) =>
      consultOutcome(vaCtx({ state, attacker: state.combatants[attackerId]!, interactive: true, ...(choices ? { choices } : {}) }));
    const first = caughtSignal(() => run());
    expect(isReactionPromptId(first.promptId)).toBe(true);
    expect(reactionDefenderId(first.promptId)).toBe("X");
    const second = caughtSignal(() => run({ [first.promptId]: TO_HIT_ACCEPT_OPTION }));
    expect(second.who).toBe(attackerId);
    expect(isReactionPromptId(second.promptId)).toBe(true);
    expect(reactionDefenderId(second.promptId)).toBe(attackerId);
  });

  test("hit-side self-routed (compileHitOffers): the offer id is the colon-bearing target's own id", () => {
    const state = combat(
      "A",
      unit({ id: "A", x: 0, y: 0 }),
      unit({ id: COLON_TARGET, x: 5, y: 0, allegiance: "npc", pilotEffectIds: [HIT_REACTION_ID] }),
    );
    const signal = caughtSignal(() =>
      consultOutcome({ ...ctx({ state }), target: state.combatants[COLON_TARGET]!, overlay: HIT_REACTION_OVERLAY, interactive: true }),
    );
    expect(signal.who).toBe(COLON_TARGET);
    expect(isReactionPromptId(signal.promptId)).toBe(true);
    expect(reactionDefenderId(signal.promptId)).toBe(COLON_TARGET);
  });

  test("miss-side self-routed (compileSelfRoutedMissReactionOffers): the offer id is the colon-bearing target's own id", () => {
    const state = selfRoutedMissScene({ target: { id: COLON_TARGET } });
    const signal = caughtSignal(() => consultReactions(srCtx({ state, target: state.combatants[COLON_TARGET]!, interactive: true })));
    expect(signal.who).toBe(COLON_TARGET);
    expect(signal.answerKind).toBe("options");
    expect(isReactionPromptId(signal.promptId)).toBe(true);
    expect(reactionDefenderId(signal.promptId)).toBe(COLON_TARGET);
  });
});
