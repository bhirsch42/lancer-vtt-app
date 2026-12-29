/**
 * `promptPolicy` proofs. Two tiers, mirroring `ev.test.ts`'s split:
 *   1. The three pure per-class decisions ({@link decideInterceptionOffer},
 *      {@link decideOverwatchCheckpoint}, {@link decideVariableDamageType}) against real
 *      `EncounterState` fixtures — no `MatchHandle` involved.
 *   2. {@link answerPrompt}'s async drive over a scripted fake `MatchHandle` (mirrors
 *      `autoplay.test.ts`'s `FakeMatchHandle` precedent) — proving the Brace-shaped single
 *      resubmit, the Overwatch checkpoint's two-submission "interleaving contract" (sibling
 *      attack, THEN the answered move resubmit), and the unhandled-prompt halt.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, WEAPON_SIZE_SUPERHEAVY, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap, type EncounterIntent, type PromptRequest, type RequestAttack, type RequestGmDamage, type RequestMove } from "@lancer-vtt/shared";
import {
  moveCheckpointPromptId,
  damageTypePromptId,
  gatherMoveCheckpoint,
  AUTHORED_MOVE_REACTION_ID,
  COVERING_FIRE_SPLIT_ID,
  MOVE_REACTION_TAKE_OPTION,
  MOVE_REACTION_DECLINE_OPTION,
  OVERWATCH_CHECKPOINT_ID,
  OVERWATCH_TAKE_OPTION,
  OVERWATCH_DECLINE_OPTION,
  DECLINE_OPTION,
  VARIABLE_DAMAGE_TYPE_OPTIONS,
  SEED_OVERLAY,
  NeedsDecisionSignal,
  firstValidSystemTraumaOption,
  resolveStructureDamage,
  scriptedDiceSource,
  structureInterceptPromptId,
  systemTraumaPromptId,
  INTERCEPT_SAVE_OPTION,
  INTERCEPT_USE_OPTION,
  type LoadedOverlay,
  type OverlayEntry,
  type MoveCheckpointContext,
} from "@lancer-vtt/rules";
import { answerPrompt, decideInterceptionOffer, decideMoveReactionOffer, decideOverwatchCheckpoint, decidePromptAnswer, decideVariableDamageType, withRecordedChoice } from "./promptPolicy";
import { DirectRefereeHandle } from "./directRefereeHandle";
import type { MatchHandle, MatchObservation, MatchOp } from "./matchHandle";

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = squareCell(0, 0)): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const RIFLE: WeaponProfile = {
  id: "rifle",
  name: "Rifle",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

const ORDNANCE_LAUNCHER: WeaponProfile = { ...RIFLE, id: "launcher", name: "Launcher", ordnance: true };

const VARIABLE_RIFLE: WeaponProfile = {
  id: "var-rifle",
  name: "Variable Rifle",
  damage: { count: 3, sides: 6, bonus: 0, type: "variable" },
  range: [{ kind: "range", val: 10 }],
  ap: false,
  overkill: false,
  reliable: 0,
};

describe("decideInterceptionOffer — pure, off already-rolled incomingDamage (no EV toolkit call needed)", () => {
  const options = [
    { id: "brace", label: "Brace" },
    { id: "decline", label: "Decline" },
  ];
  const attackIntent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "rifle", accuracy: 0 };
  function prompt(incomingDamage: PromptRequest["incomingDamage"]): PromptRequest {
    return { who: "def", promptId: "brace:def", prompt: "Brace?", options, incomingDamage, intent: attackIntent };
  }

  test("takes the reaction when it strictly reduces the final damage", () => {
    expect(decideInterceptionOffer(prompt({ type: "kinetic", rolled: 10, ifDeclined: 10, ifReacted: 5 }))).toBe("brace");
  });

  test("declines a wash (no benefit) — preserves the reaction rather than spending it for nothing", () => {
    expect(decideInterceptionOffer(prompt({ type: "kinetic", rolled: 10, ifDeclined: 5, ifReacted: 5 }))).toBe("decline");
  });

  test("declines when reacting would somehow be worse (defensive)", () => {
    expect(decideInterceptionOffer(prompt({ type: "kinetic", rolled: 10, ifDeclined: 5, ifReacted: 8 }))).toBe("decline");
  });

  test("picks whichever option isn't `decline`, not a hardcoded id — an authored offer's `use`", () => {
    const authoredOptions = [
      { id: "use", label: "Use" },
      { id: "decline", label: "Decline" },
    ];
    const p: PromptRequest = { who: "def", promptId: "Aegis#0:def", prompt: "Use?", options: authoredOptions, incomingDamage: { type: "kinetic", rolled: 10, ifDeclined: 10, ifReacted: 4 }, intent: attackIntent };
    expect(decideInterceptionOffer(p)).toBe("use");
  });

  test("defensive fallback: declines if somehow called with no incomingDamage", () => {
    expect(decideInterceptionOffer({ ...prompt(undefined), incomingDamage: undefined })).toBe(DECLINE_OPTION);
  });
});

describe("decideOverwatchCheckpoint — take iff EV-positive, over the watcher's live in-range weapons", () => {
  function checkpointPrompt(watcherId: string, moverId: string): PromptRequest {
    const promptId = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, watcherId);
    const moveIntent: RequestMove = { type: "request_move", combatantId: moverId, to: squareCell(3, 0) };
    return { who: watcherId, promptId, prompt: "take the shot?", options: [{ id: OVERWATCH_TAKE_OPTION, label: "Take" }, { id: OVERWATCH_DECLINE_OPTION, label: "Decline" }], intent: moveIntent };
  }

  test("takes: an armed watcher adjacent to the mover, EV > 0", () => {
    const state = arena(
      mech("watcher", { weapons: [RIFLE] }, squareCell(1, 0)),
      mech("mover", {}, squareCell(0, 0)),
    );
    const decision = decideOverwatchCheckpoint({ state, prompt: checkpointPrompt("watcher", "mover") });
    expect(decision.kind).toBe("take");
    if (decision.kind !== "take") throw new Error("unreachable");
    expect(decision.watcherAttack).toEqual({
      type: "request_attack",
      attacker: "watcher",
      target: { kind: "unit", id: "mover" },
      weapon: "rifle",
      accuracy: 0,
      reaction: true,
    });
    expect(decision.expectedDamage).toBeGreaterThan(0);
  });

  test("declines: the watcher's only weapon is out of threat range (default threat 1, mover 5 away)", () => {
    const state = arena(
      mech("watcher", { weapons: [RIFLE] }, squareCell(5, 0)),
      mech("mover", {}, squareCell(0, 0)),
    );
    const decision = decideOverwatchCheckpoint({ state, prompt: checkpointPrompt("watcher", "mover") });
    expect(decision.kind).toBe("decline");
  });

  test("declines: the watcher's only live weapon is Ordnance (can never fire Overwatch, RAW p.105)", () => {
    const state = arena(
      mech("watcher", { weapons: [ORDNANCE_LAUNCHER] }, squareCell(1, 0)),
      mech("mover", {}, squareCell(0, 0)),
    );
    const decision = decideOverwatchCheckpoint({ state, prompt: checkpointPrompt("watcher", "mover") });
    expect(decision.kind).toBe("decline");
  });

  test("takes with the in-threat blade, never the higher-EV Superheavy hammer (Barrage only, Core p.70)", () => {
    // The referee refuses a Superheavy `request_attack {reaction: true}` (`checkSuperheavySkirmish`,
    // verb "overwatch"). The hammer out-EVs the blade by a wide margin, so an argmax that still
    // counted it would pick it and submit an illegal shot.
    const HAMMER: WeaponProfile = { ...RIFLE, id: "hammer", name: "Hammer", mount: WEAPON_SIZE_SUPERHEAVY, damage: { count: 4, sides: 6, bonus: 5, type: "kinetic" } };
    const BLADE: WeaponProfile = { ...RIFLE, id: "blade", name: "Blade", damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" } };
    const state = arena(
      mech("watcher", { weapons: [HAMMER, BLADE] }, squareCell(1, 0)),
      mech("mover", {}, squareCell(0, 0)),
    );
    const decision = decideOverwatchCheckpoint({ state, prompt: checkpointPrompt("watcher", "mover") });
    expect(decision.kind).toBe("take");
    if (decision.kind !== "take") throw new Error("unreachable");
    expect(decision.watcherAttack.weapon).toBe("blade");
  });

  test("declines: a genuinely weaponless watcher (documented v1 gap — no unarmed-strike fallback)", () => {
    const state = arena(
      mech("watcher", { weapons: [] }, squareCell(1, 0)),
      mech("mover", {}, squareCell(0, 0)),
    );
    const decision = decideOverwatchCheckpoint({ state, prompt: checkpointPrompt("watcher", "mover") });
    expect(decision.kind).toBe("decline");
  });

  test("declines: a malformed prompt (intent isn't the mover's request_move)", () => {
    const state = arena(mech("watcher", { weapons: [RIFLE] }, squareCell(1, 0)), mech("mover", {}, squareCell(0, 0)));
    const badIntent: RequestAttack = { type: "request_attack", attacker: "mover", target: { kind: "unit", id: "watcher" }, weapon: "rifle", accuracy: 0 };
    const p: PromptRequest = { who: "watcher", promptId: moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "watcher"), prompt: "?", options: [], intent: badIntent };
    expect(decideOverwatchCheckpoint({ state, prompt: p }).kind).toBe("decline");
  });
});

describe("decideVariableDamageType — argmax evaluateAttackEv over the offered types, folding the target's own Resistance", () => {
  const RESIST_KINETIC: OverlayEntry = { id: "Resist Kinetic", effects: [{ kind: "modifier", mod: { resistance: ["kinetic"] } }] };
  const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [RESIST_KINETIC.id]: RESIST_KINETIC };

  function variableAttackPrompt(): PromptRequest {
    const intent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "var-rifle", accuracy: 0 };
    return {
      who: "atk",
      promptId: damageTypePromptId("var-rifle"),
      prompt: "Choose damage type",
      options: VARIABLE_DAMAGE_TYPE_OPTIONS.map((o) => ({ id: o, label: o })),
      intent,
    };
  }

  test("steers away from the target's resisted type", () => {
    const state = arena(
      mech("atk", { weapons: [VARIABLE_RIFLE] }, squareCell(0, 0)),
      mech("def", { armor: 2 }, squareCell(1, 0)),
    );
    const resistant: EncounterState = { ...state, combatants: { ...state.combatants, def: { ...state.combatants.def!, statuses: [{ name: RESIST_KINETIC.id, expiry: { kind: "until_removed" } }] } } };
    const chosen = decideVariableDamageType({ prompt: variableAttackPrompt(), state: resistant, overlay: OVERLAY });
    expect(chosen).not.toBe("kinetic");
    expect(VARIABLE_DAMAGE_TYPE_OPTIONS as readonly string[]).toContain(chosen);
  });

  test("falls back to the first option when the intent isn't the echoed request_attack", () => {
    const state = arena(mech("atk", { weapons: [VARIABLE_RIFLE] }, squareCell(0, 0)), mech("def", {}, squareCell(1, 0)));
    const moveIntent: RequestMove = { type: "request_move", combatantId: "atk", to: squareCell(2, 0) };
    const p: PromptRequest = { ...variableAttackPrompt(), intent: moveIntent };
    expect(decideVariableDamageType({ prompt: p, state })).toBe(VARIABLE_DAMAGE_TYPE_OPTIONS[0]);
  });
});

describe("decidePromptAnswer — classification dispatch", () => {
  test("routes a move_checkpoint promptId to the checkpoint decision", () => {
    const state = arena(mech("watcher", { weapons: [RIFLE] }, squareCell(1, 0)), mech("mover", {}, squareCell(0, 0)));
    const moveIntent: RequestMove = { type: "request_move", combatantId: "mover", to: squareCell(3, 0) };
    const p: PromptRequest = { who: "watcher", promptId: moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "watcher"), prompt: "?", options: [{ id: OVERWATCH_TAKE_OPTION, label: "Take" }, { id: OVERWATCH_DECLINE_OPTION, label: "Decline" }], intent: moveIntent };
    const decision = decidePromptAnswer({ prompt: p, state });
    expect(decision.kind === "checkpoint-take" || decision.kind === "checkpoint-decline").toBe(true);
  });

  test("routes an incomingDamage prompt to the interception decision", () => {
    const state = arena(mech("def", {}, squareCell(0, 0)));
    const intent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "rifle", accuracy: 0 };
    const p: PromptRequest = { who: "def", promptId: "brace:def", prompt: "Brace?", options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }], incomingDamage: { type: "kinetic", rolled: 10, ifDeclined: 10, ifReacted: 5 }, intent };
    expect(decidePromptAnswer({ prompt: p, state })).toEqual({ kind: "answer", optionId: "brace" });
  });

  test("routes a damage_type promptId to the variable-damage decision", () => {
    const state = arena(mech("atk", { weapons: [VARIABLE_RIFLE] }, squareCell(0, 0)), mech("def", {}, squareCell(1, 0)));
    const intent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "var-rifle", accuracy: 0 };
    const p: PromptRequest = { who: "atk", promptId: damageTypePromptId("var-rifle"), prompt: "?", options: VARIABLE_DAMAGE_TYPE_OPTIONS.map((o) => ({ id: o, label: o })), intent };
    const decision = decidePromptAnswer({ prompt: p, state });
    expect(decision.kind).toBe("answer");
  });

  test("an unrecognized prompt shape is unhandled — never guessed", () => {
    const state = arena(mech("atk", {}, squareCell(0, 0)));
    const intent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "atk" }, weapon: "rifle", accuracy: 0 };
    const p: PromptRequest = { who: "atk", promptId: "some_other_choose:0", prompt: "?", options: [{ id: "a", label: "A" }], intent };
    expect(decidePromptAnswer({ prompt: p, state })).toEqual({ kind: "unhandled" });
  });
});

describe("move-checkpoint consumer-id routing (move-checkpoint-offer-ai-policy) — the fix", () => {
  /** A shared fixture: `caster` (armed with `RIFLE`, range 10) 3 cells from `mover` — beyond the default THREAT range (1) but well inside the weapon's normal range. This is the exact geometry an Overwatch-style THREAT-range read wrongly rejects. */
  function rangeButNotThreatState(): EncounterState {
    return arena(mech("caster", { weapons: [RIFLE] }, squareCell(3, 0)), mech("mover", {}, squareCell(0, 0)));
  }
  const RANGE_BUT_NOT_THREAT_MOVE: RequestMove = { type: "request_move", combatantId: "mover", to: squareCell(3, 3) };
  function authoredPrompt(promptId: string, intent: RequestMove = RANGE_BUT_NOT_THREAT_MOVE): PromptRequest {
    return {
      who: "caster",
      promptId,
      prompt: "take the shot?",
      options: [{ id: MOVE_REACTION_TAKE_OPTION, label: "Take" }, { id: MOVE_REACTION_DECLINE_OPTION, label: "Decline" }],
      intent,
    };
  }

  test("threat-vs-range regression (the honesty check): the authored offer takes a shot the SAME state fed to the Overwatch (threat) read declines", () => {
    const state = rangeButNotThreatState();
    const prompt = authoredPrompt(moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, "caster"));

    const decision = decidePromptAnswer({ prompt, state });
    expect(decision).toEqual({
      kind: "checkpoint-take",
      optionId: MOVE_REACTION_TAKE_OPTION,
      watcherAttack: { type: "request_attack", attacker: "caster", target: { kind: "unit", id: "mover" }, weapon: "rifle", accuracy: 0, reaction: true },
    });

    // The bug fix, made observable: the SAME state/geometry fed to the Overwatch (threat) read
    // still declines — proving this isn't a change to Overwatch's own eligibility, only a fix to
    // what the authored offer was wrongly routed through.
    const overwatchPrompt = authoredPrompt(moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "caster"));
    expect(decideOverwatchCheckpoint({ state, prompt: overwatchPrompt }).kind).toBe("decline");
  });

  test("reachability (required): the prompt id is derived from the REAL compile path — gatherMoveCheckpoint over the unmodified MOVE_CHECKPOINT_CONSUMERS default, not a hand-built string", () => {
    // Mirrors `checkpointRegistry.ts`'s own `moveReactionCheckpoint.test.ts` fixture shape: a
    // mover carrying an authored, optional `on_move` mark sourced from `caster`.
    const overlay: LoadedOverlay = {
      Marked: {
        id: "Marked",
        effects: [
          {
            kind: "triggered",
            on: "move",
            optional: true,
            name: "covering_fire",
            match: { family: "move", distance: { ">": 1 } },
            effect: [],
          },
        ],
      },
    };
    const mover: Combatant = { ...mech("mover", {}, squareCell(0, 0)), statuses: [{ name: "Marked", expiry: { kind: "until_removed" }, source: "caster" }] };
    const caster = mech("caster", { weapons: [RIFLE] }, squareCell(3, 0));
    let state = arena(mover, caster);
    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: "mover" })).state;
    const declaredMove = { moverId: "mover", from: squareCell(0, 0), to: squareCell(3, 3) }; // distance > 1 — the mark's own condition.
    const gatherCtx: MoveCheckpointContext = { state, declaredMove, choices: undefined, interactive: true, dice: scriptedDiceSource([]), overlay };

    let signal: NeedsDecisionSignal | undefined;
    try {
      gatherMoveCheckpoint(gatherCtx); // no injected consumers — the REAL production default.
    } catch (err) {
      if (err instanceof NeedsDecisionSignal) signal = err;
      else throw err;
    }
    expect(signal).toBeDefined();
    // Sanity: this really is the authored consumer's real prompt id shape, not a synthetic guess.
    expect(signal!.promptId).toBe(moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, "caster"));

    const prompt: PromptRequest = {
      who: signal!.who ?? "caster",
      promptId: signal!.promptId,
      prompt: signal!.prompt,
      options: signal!.options,
      intent: { type: "request_move", combatantId: "mover", to: declaredMove.to },
    };
    const decision = decidePromptAnswer({ prompt, state });
    expect(decision.kind).toBe("checkpoint-take"); // routes as the authored consumer, not unhandled.
    if (decision.kind !== "checkpoint-take") throw new Error("unreachable");
    expect(decision.optionId).toBe(MOVE_REACTION_TAKE_OPTION);
    expect(decision.watcherAttack.attacker).toBe("caster");
  });

  test("Overwatch unchanged (regression guard): routing an Overwatch-consumer prompt through decidePromptAnswer is byte-identical to calling decideOverwatchCheckpoint directly — the shared-core refactor changed no Overwatch behavior", () => {
    const state = arena(mech("watcher", { weapons: [RIFLE] }, squareCell(1, 0)), mech("mover", {}, squareCell(0, 0)));
    const moveIntent: RequestMove = { type: "request_move", combatantId: "mover", to: squareCell(3, 0) };
    const prompt: PromptRequest = {
      who: "watcher",
      promptId: moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "watcher"),
      prompt: "?",
      options: [{ id: OVERWATCH_TAKE_OPTION, label: "Take" }, { id: OVERWATCH_DECLINE_OPTION, label: "Decline" }],
      intent: moveIntent,
    };
    const direct = decideOverwatchCheckpoint({ state, prompt });
    const routed = decidePromptAnswer({ prompt, state });
    expect(direct.kind).toBe("take");
    expect(routed.kind).toBe("checkpoint-take");
    if (direct.kind !== "take" || routed.kind !== "checkpoint-take") throw new Error("unreachable");
    expect(routed.optionId).toBe(OVERWATCH_TAKE_OPTION);
    expect(routed.watcherAttack).toEqual(direct.watcherAttack);
  });

  test("caster out of weapon range (authored offer) → checkpoint-decline: best-in-range finds nothing", () => {
    const state = arena(mech("caster", { weapons: [RIFLE] }, squareCell(20, 0)), mech("mover", {}, squareCell(0, 0)));
    const moveIntent: RequestMove = { type: "request_move", combatantId: "mover", to: squareCell(3, 0) };
    const prompt = authoredPrompt(moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, "caster"), moveIntent);
    expect(decideMoveReactionOffer({ state, prompt }).kind).toBe("decline");
    expect(decidePromptAnswer({ prompt, state })).toEqual({ kind: "checkpoint-decline", optionId: MOVE_REACTION_DECLINE_OPTION });
  });

  test("a Covering Fire split's \"take the shot now\" prompt reads as the authored offer at the held cell: take with the in-range shot", () => {
    const state = rangeButNotThreatState();
    const prompt = authoredPrompt(moveCheckpointPromptId(COVERING_FIRE_SPLIT_ID, "caster"));
    expect(decidePromptAnswer({ prompt, state })).toEqual({
      kind: "checkpoint-take",
      optionId: MOVE_REACTION_TAKE_OPTION,
      watcherAttack: { type: "request_attack", attacker: "caster", target: { kind: "unit", id: "mover" }, weapon: "rifle", accuracy: 0, reaction: true },
    });
  });

  test("unknown checkpoint consumer → unhandled (decision 2's forward-safety): a move_checkpoint-shaped prompt whose consumer id isn't in the allow-list halts rather than guessing", () => {
    const state = arena(mech("watcher", { weapons: [RIFLE] }, squareCell(1, 0)), mech("mover", {}, squareCell(0, 0)));
    const moveIntent: RequestMove = { type: "request_move", combatantId: "mover", to: squareCell(3, 0) };
    const prompt: PromptRequest = {
      who: "watcher",
      promptId: moveCheckpointPromptId("some_future_consumer", "watcher"),
      prompt: "?",
      options: [{ id: "take", label: "Take" }, { id: "decline", label: "Decline" }],
      intent: moveIntent,
    };
    expect(decidePromptAnswer({ prompt, state })).toEqual({ kind: "unhandled" });
  });
});

/** A minimal scripted `MatchHandle` — plays back a fixed queue of responses in submission order, mirroring `autoplay.test.ts`'s `FakeMatchHandle` precedent (no real rules math; that's proven above and in `ev.test.ts`). */
class ScriptedHandle implements MatchHandle {
  readonly actorId = "gm";
  readonly submissions: MatchOp[] = [];
  constructor(private readonly state: EncounterState, private readonly responses: MatchObservation[]) {}
  async getState(): Promise<EncounterState> {
    return this.state;
  }
  async submit(op: MatchOp): Promise<MatchObservation> {
    const i = this.submissions.length;
    this.submissions.push(op);
    return this.responses[i] ?? { state: this.state, resolutionSteps: [], prompt: null, rejection: null };
  }
}

describe("answerPrompt — composes MatchHandle.submit(), no new seam method", () => {
  test("Brace-shaped offer: a single resubmit with choices[promptId] merged in", async () => {
    const state = arena(mech("def", {}, squareCell(0, 0)));
    const intent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "rifle", accuracy: 0 };
    const prompt: PromptRequest = { who: "def", promptId: "brace:def", prompt: "Brace?", options: [{ id: "brace", label: "Brace" }, { id: "decline", label: "Decline" }], incomingDamage: { type: "kinetic", rolled: 10, ifDeclined: 10, ifReacted: 5 }, intent };
    const observation: MatchObservation = { state, resolutionSteps: [], prompt, rejection: null };
    const handle = new ScriptedHandle(state, [{ state, resolutionSteps: [], prompt: null, rejection: null }]);

    const outcome = await answerPrompt({ handle, observation });

    expect(outcome.kind).toBe("resolved");
    expect(handle.submissions.length).toBe(1);
    const sent = handle.submissions[0]!;
    expect(sent.kind).toBe("intent");
    if (sent.kind !== "intent") throw new Error("unreachable");
    expect(sent.intent).toEqual({ ...intent, choices: { "brace:def": "brace" } });
  });

  test("Overwatch checkpoint take: the sibling attack fires FIRST, then the move re-submits with the recorded 'take' answer", async () => {
    const state = arena(mech("watcher", { weapons: [RIFLE] }, squareCell(1, 0)), mech("mover", {}, squareCell(0, 0)));
    const promptId = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "watcher");
    const moveIntent: RequestMove = { type: "request_move", combatantId: "mover", to: squareCell(3, 0) };
    const prompt: PromptRequest = { who: "watcher", promptId, prompt: "take the shot?", options: [{ id: OVERWATCH_TAKE_OPTION, label: "Take" }, { id: OVERWATCH_DECLINE_OPTION, label: "Decline" }], intent: moveIntent };
    const observation: MatchObservation = { state, resolutionSteps: [], prompt, rejection: null };
    const handle = new ScriptedHandle(state, [
      { state, resolutionSteps: [], prompt: null, rejection: null }, // the sibling attack resolves clean
      { state, resolutionSteps: [], prompt: null, rejection: null }, // the re-submitted move applies
    ]);

    const outcome = await answerPrompt({ handle, observation });

    expect(outcome.kind).toBe("resolved");
    expect(handle.submissions.length).toBe(2);
    const [siblingOp, moveOp] = handle.submissions;
    expect(siblingOp!.kind).toBe("intent");
    if (siblingOp!.kind !== "intent" || siblingOp!.intent.type !== "request_attack") throw new Error("unreachable");
    expect(siblingOp!.intent.attacker).toBe("watcher");
    expect(siblingOp!.intent.reaction).toBe(true);
    expect(moveOp!.kind).toBe("intent");
    if (moveOp!.kind !== "intent") throw new Error("unreachable");
    expect(moveOp!.intent).toEqual({ ...moveIntent, choices: { [promptId]: OVERWATCH_TAKE_OPTION } });
  });

  test("an unhandled prompt class halts without any submission", async () => {
    const state = arena(mech("atk", {}, squareCell(0, 0)));
    const intent: RequestAttack = { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "atk" }, weapon: "rifle", accuracy: 0 };
    const prompt: PromptRequest = { who: "atk", promptId: "some_other_choose:0", prompt: "?", options: [{ id: "a", label: "A" }], intent };
    const observation: MatchObservation = { state, resolutionSteps: [], prompt, rejection: null };
    const handle = new ScriptedHandle(state, []);

    const outcome = await answerPrompt({ handle, observation });

    expect(outcome).toEqual({ kind: "unhandled", prompt });
    expect(handle.submissions.length).toBe(0);
  });

  test("search-path convergence: the SAME two-submission shape (sibling attack fires FIRST, then the move re-submits) also fires for the authored move-reaction offer's option ids — proving the generic mechanism `resolveSyncPrompts` rides works for both consumers, not just Overwatch", async () => {
    const state = arena(mech("caster", { weapons: [RIFLE] }, squareCell(3, 0)), mech("mover", {}, squareCell(0, 0)));
    const promptId = moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, "caster");
    const moveIntent: RequestMove = { type: "request_move", combatantId: "mover", to: squareCell(3, 3) };
    const prompt: PromptRequest = {
      who: "caster",
      promptId,
      prompt: "take the shot?",
      options: [{ id: MOVE_REACTION_TAKE_OPTION, label: "Take" }, { id: MOVE_REACTION_DECLINE_OPTION, label: "Decline" }],
      intent: moveIntent,
    };
    const observation: MatchObservation = { state, resolutionSteps: [], prompt, rejection: null };
    const handle = new ScriptedHandle(state, [
      { state, resolutionSteps: [], prompt: null, rejection: null }, // the sibling attack resolves clean
      { state, resolutionSteps: [], prompt: null, rejection: null }, // the re-submitted move applies
    ]);

    const outcome = await answerPrompt({ handle, observation });

    expect(outcome.kind).toBe("resolved");
    expect(handle.submissions.length).toBe(2);
    const [siblingOp, moveOp] = handle.submissions;
    expect(siblingOp!.kind).toBe("intent");
    if (siblingOp!.kind !== "intent" || siblingOp!.intent.type !== "request_attack") throw new Error("unreachable");
    expect(siblingOp!.intent.attacker).toBe("caster");
    expect(siblingOp!.intent.reaction).toBe(true);
    expect(moveOp!.kind).toBe("intent");
    if (moveOp!.kind !== "intent") throw new Error("unreachable");
    expect(moveOp!.intent).toEqual({ ...moveIntent, choices: { [promptId]: MOVE_REACTION_TAKE_OPTION } });
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The structure cascade's two prompt classes, over the REAL referee — not a scripted fake.
//
// Fixture mirrors `backend/src/systemTraumaPromptRoundtrip.integration.test.ts` verbatim, so the
// two tiers pin the SAME cascade: an unarmed attacker, a 3-HP / 3-STRUCTURE mech carrying two
// weapons on two DIFFERENT mounts, and the scripted dice prefix `[8, 4, 3, 2]` — d20=8 hits
// evasion 1; the unarmed strike's 1d6=4 takes 3 HP to 0 with 1 excess; the structure check's
// 1d6=3 lands the 2-4 System Trauma band; the category 1d6=2 is <=3, so it is a MOUNT pick.
// Trailing 99s are a re-draw tripwire — a draw past the recorded prefix would surface them.
// ─────────────────────────────────────────────────────────────────────────────────────────────

const plainWeapon = (id: string, instanceId: string): WeaponProfile => ({
  id,
  instanceId,
  name: id,
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  range: [{ kind: "threat", val: 1 }],
  ap: false,
  overkill: false,
  reliable: 0,
});

/** An unarmed attacker — the `FALLBACK_WEAPON` unarmed strike is enough to blow 3 HP. */
function unarmedAttacker(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(0, 0),
  };
}

/** A mech carrying TWO real frozen weapons on two DIFFERENT mounts — the System Trauma target set. */
function twoMountMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 3, maxHeat: 6, armor: 0, evasion: 1, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc",
      maxStructure: 3, maxStress: 4,
      weapons: [plainWeapon("wpn_a", "0:0"), plainWeapon("wpn_b", "1:0")],
      mounts: [
        { type: "Aux", slots: [{ weaponInstanceId: "0:0" }] },
        { type: "Aux", slots: [{ weaponInstanceId: "1:0" }] },
      ],
    },
    current: { hp: 3, heat: 0, structure: 3, stress: 4 },
    statuses: [],
    pos: squareCell(1, 0),
  };
}

const STRUCTURE_BLOWING_ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 };

function structureCascadeHandle(): DirectRefereeHandle {
  return new DirectRefereeHandle({
    state: arena(unarmedAttacker("A"), twoMountMech("B")),
    dice: scriptedDiceSource([8, 4, 3, 2, 99, 99, 99, 99]),
  });
}

describe("the structure cascade's prompt classes (silent-equipment-autopick Phase 1)", () => {
  test("an attack that blows a mech's structure is answered end-to-end — no `unhandled` prompt (the Phase 1 AI-tier validation item)", async () => {
    const handle = structureCascadeHandle();
    const observation = await handle.submit({ kind: "intent", intent: STRUCTURE_BLOWING_ATTACK });
    // The halt is real, and it is the one this project is about.
    expect(observation.prompt?.promptId).toBe(systemTraumaPromptId("B", 2));

    const outcome = await answerPrompt({ handle, observation });

    // Named rather than a bare kind check, so a red run prints WHICH prompt went unanswered.
    expect(outcome.kind === "unhandled" ? outcome.prompt.promptId : null).toBeNull();
    expect(outcome.kind).toBe("resolved");
  });

  test("a structure-loss interception offer resolves to the engine's own non-interactive default (`save`), never `unhandled`", () => {
    const state = arena(unarmedAttacker("A"), twoMountMech("B"));
    const promptId = structureInterceptPromptId("custom_paint_job", "B", 2);
    const prompt: PromptRequest = {
      who: "B",
      promptId,
      prompt: "Custom Paint Job?",
      options: [
        { id: INTERCEPT_USE_OPTION, label: "Scratch the paint" },
        { id: INTERCEPT_SAVE_OPTION, label: "Save it" },
      ],
      intent: STRUCTURE_BLOWING_ATTACK,
    };

    expect(decidePromptAnswer({ prompt, state })).toEqual({ kind: "answer", optionId: INTERCEPT_SAVE_OPTION });
  });

  test("`withRecordedChoice` merges into a `request_gm_damage` — returning it unchanged is an infinite re-submit loop, not a no-op", () => {
    const promptId = systemTraumaPromptId("B", 2);
    const intent: RequestGmDamage = { type: "request_gm_damage", target: "B", amount: 5, damageType: "kinetic" };

    expect(withRecordedChoice(intent, promptId, "mount:1")).toEqual({ ...intent, choices: { [promptId]: "mount:1" } });
  });
});

describe("System Trauma — the AI's pick and the engine's are the SAME pick, not two that agree", () => {
  test("the answered run destroys the item the non-interactive engine destroys, and leaves the other mount alive", async () => {
    const handle = structureCascadeHandle();
    const observation = await handle.submit({ kind: "intent", intent: STRUCTURE_BLOWING_ATTACK });
    const prompt = observation.prompt!;

    // Half 1 — the AI's answer IS `firstValidSystemTraumaOption` over the prompt's own option
    // list, the export `resolveStructureDamage`'s non-interactive leg also resolves through.
    expect(decidePromptAnswer({ prompt, state: observation.state })).toEqual({
      kind: "answer",
      optionId: firstValidSystemTraumaOption(prompt.options)!,
    });

    const outcome = await answerPrompt({ handle, observation });
    expect(outcome.kind).toBe("resolved");
    const after = await handle.getState();

    // Half 2 — the non-interactive engine, same combatant, same category roll (structure-check
    // 1d6=3 → System Trauma, category 1d6=2 → mount), destroys that same key.
    const fresh = arena(unarmedAttacker("A"), twoMountMech("B")).combatants["B"]!;
    const engine = resolveStructureDamage({ combatant: fresh, marked: 1, remainingStructure: 2, dice: scriptedDiceSource([3, 2]), turnOrdinal: 0 });
    const engineKeys = engine.steps.flatMap((s) => (s.op === "destroy_item" ? [s.key] : []));
    expect(engineKeys).toEqual(["0:0"]);

    for (const key of engineKeys) expect(after.combatants["B"]!.current.resources?.[`destroyed:${key}`]).toBe(1);
    // The assertion that goes red the moment the AI answers anything but the first valid option.
    expect(after.combatants["B"]!.current.resources?.["destroyed:1:0"]).toBeUndefined();
  });

  test("forward-safety: an id that merely LOOKS like one of the two new classes still halts", () => {
    const state = arena(unarmedAttacker("A"), twoMountMech("B"));
    for (const promptId of ["system_traumatic:B:2", "structure_interception:custom_paint_job:B:2", "system_trauma_pick:B:2"]) {
      const prompt: PromptRequest = { who: "B", promptId, prompt: "?", options: [{ id: "mount:0", label: "Mount 0" }], intent: STRUCTURE_BLOWING_ATTACK };
      expect(decidePromptAnswer({ prompt, state })).toEqual({ kind: "unhandled" });
    }
  });

  test("forward-safety: an empty System Trauma option list, and an interception offer with no `save`, both halt rather than guessing", () => {
    const state = arena(unarmedAttacker("A"), twoMountMech("B"));
    const empty: PromptRequest = { who: "B", promptId: systemTraumaPromptId("B", 2), prompt: "?", options: [], intent: STRUCTURE_BLOWING_ATTACK };
    expect(decidePromptAnswer({ prompt: empty, state })).toEqual({ kind: "unhandled" });

    const noSave: PromptRequest = {
      who: "B",
      promptId: structureInterceptPromptId("some_future_offer", "B", 2),
      prompt: "?",
      options: [{ id: INTERCEPT_USE_OPTION, label: "Use" }, { id: "vent", label: "Vent instead" }],
      intent: STRUCTURE_BLOWING_ATTACK,
    };
    expect(decidePromptAnswer({ prompt: noSave, state })).toEqual({ kind: "unhandled" });
  });
});

describe("withRecordedChoice — the allow-list is every choices-bearing wire shape", () => {
  const promptId = systemTraumaPromptId("B", 2);
  const CHOICE_CARRYING: EncounterIntent[] = [
    { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 },
    { type: "request_activate", actor: "A", action: "act_stabilize" },
    { type: "request_barrage", attacker: "A", weapon: "wpn_a", target: { kind: "unit", id: "B" }, accuracy: 0 },
    { type: "request_full_tech", actor: "A", option: "invade", target: "B" },
    { type: "request_move", combatantId: "A", to: squareCell(2, 0) },
    { type: "request_gm_damage", target: "B", amount: 5, damageType: "kinetic" },
  ];

  /** Compared as plain records: `{ ...intent, choices }` over the `EncounterIntent` UNION is an excess-property error against the members that carry no `choices`, which is exactly the set this merge declines to touch. */
  function expectMerged(intent: EncounterIntent, expectedChoices: Record<string, string>): void {
    const merged = withRecordedChoice(intent, promptId, "mount:0") as Record<string, unknown>;
    expect(merged).toEqual({ ...(intent as Record<string, unknown>), choices: expectedChoices });
  }

  test("each shape comes back with the answer merged — mutating one back out of the list re-opens the re-submit loop", () => {
    for (const intent of CHOICE_CARRYING) expectMerged(intent, { [promptId]: "mount:0" });
  });

  test("a `gm_force` echo records the answer inside the wrapped intent and stays wrapped", () => {
    const intent: EncounterIntent = { type: "gm_force", intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 } };
    expect(withRecordedChoice(intent, promptId, "mount:0")).toEqual({
      type: "gm_force",
      intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, choices: { [promptId]: "mount:0" } },
    });
  });

  test("an existing `choices` map is merged into, not replaced", () => {
    const intent: RequestGmDamage = { type: "request_gm_damage", target: "B", amount: 5, damageType: "kinetic", choices: { "brace:B": "decline" } };
    expectMerged(intent, { "brace:B": "decline", [promptId]: "mount:0" });
  });

  test("a shape with no `choices` field is returned unchanged — nothing to merge into", () => {
    const intent: EncounterIntent = { type: "request_stabilize", actor: "A", primary: "cool" };
    expect(withRecordedChoice(intent, promptId, "mount:0")).toBe(intent);
  });

  test("answerPrompt re-submits a `request_gm_damage` System Trauma prompt WITH the answer (the loop the widening closes)", async () => {
    const state = arena(unarmedAttacker("A"), twoMountMech("B"));
    const intent: RequestGmDamage = { type: "request_gm_damage", target: "B", amount: 5, damageType: "kinetic" };
    const prompt: PromptRequest = {
      who: "B",
      promptId,
      prompt: "System Trauma: choose a mount to destroy on B.",
      options: [{ id: "mount:0", label: "Mount 0" }, { id: "mount:1", label: "Mount 1" }],
      intent,
    };
    const handle = new ScriptedHandle(state, [{ state, resolutionSteps: [], prompt: null, rejection: null }]);

    const outcome = await answerPrompt({ handle, observation: { state, resolutionSteps: [], prompt, rejection: null } });

    expect(outcome.kind).toBe("resolved");
    expect(handle.submissions).toEqual([{ kind: "intent", intent: { ...intent, choices: { [promptId]: "mount:0" } } }]);
  });
});
