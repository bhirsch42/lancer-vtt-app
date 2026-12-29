/**
 * `autoplayActivation` proofs — the receding-horizon policy
 * loop's control flow: submit the advisor's top plan, replan against the observed authoritative
 * state, terminate at `end_turn`, and halt (never guess) on a prompt/rejection/safety valve.
 *
 * These tests drive the policy against a hand-rolled `FakeMatchHandle`, NOT a real ws server or
 * the shipped referee — deliberate, and NOT the "shadow referee" `@lancer-vtt/ai` production
 * code must never grow: the fake is test-local, applies only the two
 * plain-data bookkeeping updates needed to make repeated `rankMacroMoves` calls converge (a
 * position write for `request_move`, an `intentCost`-sized action-budget deduction for
 * `request_attack` — `intentCost` itself is the SAME already-exported `@lancer-vtt/rules`
 * primitive `legality.ts` composes, not a re-derivation), and never computes to-hit/damage
 * (real combat math is proven elsewhere — `ev.test.ts`/`advisor.test.ts`). What's under test
 * here is the LOOP, not the rules.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { EncounterIntent, PromptRequest } from "@lancer-vtt/shared";
import { intentCost } from "@lancer-vtt/rules";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { autoplayActivation, autoplaySide } from "./autoplay";
import type { MatchHandle, MatchObservation, MatchOp } from "./matchHandle";

const GM = "gm";
const compendium = loadCoreCompendium();

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [], ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

function npc(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 30, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", weapons: [], ...over },
    current: { hp: 30, heat: 0 },
    statuses: [],
    pos,
  };
}

const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function activate(s: EncounterState, id: string): EncounterState {
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: id })).state;
}

/**
 * A test-local `MatchHandle`: holds a mutable `EncounterState`, applies REAL reducer commands
 * (`applyEncounter`, `@lancer-vtt/domain`) for command-shaped ops (`end_turn`), and a minimal
 * scripted bookkeeping update for intents (position for `request_move`, an `intentCost`-sized
 * action-budget deduction + a fixed HP delta for `request_attack` — never real to-hit/damage).
 * Options let individual tests script a halt (prompt/rejection) or disable the budget
 * deduction (to exercise the `max_steps` safety valve).
 */
class FakeMatchHandle implements MatchHandle {
  readonly actorId = GM;
  state: EncounterState;
  readonly submissions: MatchOp[] = [];
  private readonly promptOn: number | undefined;
  private readonly rejectOn: number | undefined;
  private readonly deductBudget: boolean;

  constructor(state: EncounterState, opts: { promptOn?: number; rejectOn?: number; deductBudget?: boolean } = {}) {
    this.state = state;
    this.promptOn = opts.promptOn;
    this.rejectOn = opts.rejectOn;
    this.deductBudget = opts.deductBudget ?? true;
  }

  async getState(): Promise<EncounterState> {
    return this.state;
  }

  async submit(op: MatchOp): Promise<MatchObservation> {
    const index = this.submissions.length;
    this.submissions.push(op);

    if (this.promptOn === index && op.kind === "intent") {
      const prompt: PromptRequest = {
        who: this.state.activation.turn.phase === "acting" ? this.state.activation.turn.actor : "",
        promptId: "fake-prompt",
        prompt: "pick one",
        options: [{ id: "a", label: "A" }],
        intent: op.intent,
      };
      return { state: this.state, resolutionSteps: [], prompt, rejection: null };
    }
    if (this.rejectOn === index) {
      return { state: this.state, resolutionSteps: [], prompt: null, rejection: { reason: "fake rejection", category: "test" } };
    }

    if (op.kind === "command") {
      this.state = unwrap(applyEncounter(this.state, op.command as EncounterCommand)).state;
      return { state: this.state, resolutionSteps: [], prompt: null, rejection: null };
    }

    // Intent — minimal scripted bookkeeping, never real to-hit/damage (see file header).
    const intent = op.intent as EncounterIntent;
    if (intent.type === "request_move") {
      const actor = this.state.combatants[intent.combatantId];
      if (actor) {
        this.state = { ...this.state, combatants: { ...this.state.combatants, [intent.combatantId]: { ...actor, pos: intent.to } } };
      }
    } else if (intent.type === "request_attack" && intent.target.kind === "unit") {
      const target = this.state.combatants[intent.target.id];
      if (target) {
        this.state = { ...this.state, combatants: { ...this.state.combatants, [intent.target.id]: { ...target, current: { ...target.current, hp: target.current.hp - 5 } } } };
      }
      if (this.deductBudget) {
        const turn = this.state.activation.turn;
        if (turn.phase === "acting") {
          const cost = intentCost(intent);
          this.state = { ...this.state, activation: { ...this.state.activation, turn: { ...turn, budget: { ...turn.budget, actions: Math.max(0, turn.budget.actions - cost.points) } } } };
        }
      }
    }
    return { state: this.state, resolutionSteps: [], prompt: null, rejection: null };
  }
}

describe("autoplayActivation — completes a simple attack-only activation", () => {
  test("attacks until the action budget is spent, then end-turns — zero rejections/prompts", async () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { evasion: -10 }, squareCell(2, 0)));
    state = activate(state, "A");
    const handle = new FakeMatchHandle(state);

    const outcome = await autoplayActivation({ handle, unitId: "A", compendium });

    expect(outcome.kind).toBe("completed");
    expect(outcome.steps.length).toBeGreaterThan(0);
    // Every step but the last is an attack (no move needed — B is already in Range 10); the
    // last step is the closing end_turn.
    const ops = outcome.steps.map((s) => s.op);
    expect(ops[ops.length - 1]).toBe("end_turn");
    expect(ops.slice(0, -1).every((o) => o === "attack")).toBe(true);
    // Two Quick-action attacks (A5's 2-action budget, a plain 1-point Skirmish each) fit in one activation.
    expect(ops.filter((o) => o === "attack").length).toBe(2);
    // Zero rejections/prompts along the way.
    for (const step of outcome.steps) {
      expect(step.observation.rejection).toBeNull();
      expect(step.observation.prompt).toBeNull();
    }
    // The turn actually ended: no longer A's acting turn.
    const finalState = outcome.steps[outcome.steps.length - 1]!.observation.state;
    expect(finalState.activation.turn.phase === "acting" && finalState.activation.turn.actor === "A").toBe(false);
  });
});

describe("autoplayActivation — not this unit's activation", () => {
  test("returns not_acting with zero submissions when unitId isn't the acting combatant", async () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), mech("C", {}, squareCell(5, 5)));
    state = activate(state, "C");
    const handle = new FakeMatchHandle(state);

    const outcome = await autoplayActivation({ handle, unitId: "A", compendium });

    expect(outcome.kind).toBe("not_acting");
    expect(outcome.steps.length).toBe(0);
    expect(handle.submissions.length).toBe(0);
  });
});

describe("autoplayActivation — halts on an unanswered prompt", () => {
  test("stops immediately, surfaces the prompt, and submits nothing further", async () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { evasion: -10 }, squareCell(2, 0)));
    state = activate(state, "A");
    const handle = new FakeMatchHandle(state, { promptOn: 0 });

    const outcome = await autoplayActivation({ handle, unitId: "A", compendium });

    expect(outcome.kind).toBe("prompted");
    if (outcome.kind !== "prompted") throw new Error("unreachable");
    expect(outcome.prompt.promptId).toBe("fake-prompt");
    expect(outcome.steps.length).toBe(1);
    expect(handle.submissions.length).toBe(1);
  });
});

describe("autoplayActivation — halts on a rejected submission", () => {
  test("stops immediately and surfaces the rejection (this should never legitimately happen)", async () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { evasion: -10 }, squareCell(2, 0)));
    state = activate(state, "A");
    const handle = new FakeMatchHandle(state, { rejectOn: 0 });

    const outcome = await autoplayActivation({ handle, unitId: "A", compendium });

    expect(outcome.kind).toBe("rejected");
    if (outcome.kind !== "rejected") throw new Error("unreachable");
    expect(outcome.rejection.reason).toBe("fake rejection");
    expect(outcome.steps.length).toBe(1);
    expect(handle.submissions.length).toBe(1);
  });
});

describe("autoplayActivation — the max_steps safety valve", () => {
  test("trips rather than looping forever when the budget never depletes", async () => {
    let state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { evasion: -10 }, squareCell(2, 0)));
    state = activate(state, "A");
    // Budget deduction disabled — the SAME attack stays legal every iteration, so a real
    // termination bug would spin forever without the ceiling.
    const handle = new FakeMatchHandle(state, { deductBudget: false });

    const outcome = await autoplayActivation({ handle, unitId: "A", compendium, maxSteps: 5 });

    expect(outcome.kind).toBe("max_steps");
    expect(outcome.steps.length).toBe(5);
    expect(handle.submissions.length).toBe(5);
  });
});

/**
 * `autoplaySide` proofs — the activation-pick loop wiring:
 * `pickActivation`'s own argmax correctness is `activationPick.test.ts`'s job; these tests
 * check the LOOP — activate-pick-play repeats for a whole side, stops when control genuinely
 * passes away, and propagates a halt from either an `activate_unit` submission or a nested
 * `autoplayActivation` call. `FakeMatchHandle` applies `activate_unit`/`end_turn` through the
 * REAL reducer (`applyEncounter`, a `command`-shaped op) — never re-derived — so the
 * side-flip-on-`end_turn` behavior under test is the engine's own.
 */
describe("autoplaySide — drives a whole side's activations to completion", () => {
  test("activates every able PC unit in turn, zero rejections, then stops once nothing's left to pick", async () => {
    // Two PC units, deliberately NO npc combatant at all — R4's strict alternation
    // (`EndTurnCommand`'s doc, `packages/domain/src/encounter/commands.ts`) flips `activeSide`
    // to the OTHER side after every single `end_turn` UNLESS that side has no able un-acted
    // units left, in which case it stays put. With zero npcs, `ableUnactedOnSide(state,"npc")`
    // is always empty, so `activeSide` never leaves "pc" — exactly what lets `autoplaySide`
    // drive BOTH PCs in a row rather than yielding after the first (the common two-npc case is
    // covered by the "halts on a nested activation's prompt" test below, which only needs ONE
    // activation to exercise the halt path). A fresh encounter opens idle, players-first
    // (`emptyEncounter`/`freshActivation`) — no `activate()` call needed; `autoplaySide` does
    // the picking itself. With no target, each unit's top plan is "stay" — a clean one-step
    // (`end_turn`-only) activation.
    const state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), mech("C", { weapons: [RIFLE] }, squareCell(4, 0)));
    const handle = new FakeMatchHandle(state);

    const outcome = await autoplaySide({ handle, side: "pc", compendium });

    expect(outcome.kind).toBe("completed");
    expect(outcome.activations.length).toBe(2);
    for (const activation of outcome.activations) {
      expect(activation.kind).toBe("completed");
      for (const step of activation.steps) {
        expect(step.observation.rejection).toBeNull();
        expect(step.observation.prompt).toBeNull();
      }
    }
    // Both PC units actually got activated (order is `pickActivation`'s own concern, proven
    // in `activationPick.test.ts` — not re-asserted here); `activeSide` stayed "pc" the whole
    // way (nothing on npc to ever flip to), and the loop stopped only once `pickActivation`
    // found nobody left.
    expect(new Set(handle.state.activation.activated)).toEqual(new Set(["A", "C"]));
    expect(handle.state.activation.activeSide).toBe("pc");
    expect(handle.state.activation.turn.phase).toBe("idle");
  });
});

describe("autoplaySide — not this side's turn", () => {
  test("returns not_acting with zero activations when the named side has nothing to activate", async () => {
    // Fresh encounter opens on "pc" — npc has no able un-acted unit to pick, and it isn't
    // even npc's activeSide yet.
    const state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    const handle = new FakeMatchHandle(state);

    const outcome = await autoplaySide({ handle, side: "npc", compendium });

    expect(outcome.kind).toBe("not_acting");
    expect(outcome.activations.length).toBe(0);
    expect(handle.submissions.length).toBe(0);
  });
});

describe("autoplaySide — halts on a nested activation's prompt", () => {
  test("surfaces the halting activation as `cause`, keeping any prior completed activations", async () => {
    const state = arena(
      mech("A", { weapons: [RIFLE] }, squareCell(0, 0)),
      mech("C", { weapons: [RIFLE] }, squareCell(4, 0)),
      npc("B", { evasion: -10 }, squareCell(2, 0)),
    );
    // Submission index 0 is `pickActivation`'s first `activate_unit` — promptOn 1 is the FIRST
    // real intent inside that unit's own `autoplayActivation` call (its opening attack), so
    // this activation halts immediately without completing, and the second PC is never reached.
    const handle = new FakeMatchHandle(state, { promptOn: 1 });

    const outcome = await autoplaySide({ handle, side: "pc", compendium });

    expect(outcome.kind).toBe("halted");
    if (outcome.kind !== "halted") throw new Error("unreachable");
    expect(outcome.cause.kind).toBe("prompted");
    // The halting activation itself is recorded (it made one submission before halting); no
    // OTHER activation completed before it.
    expect(outcome.activations.length).toBe(1);
    expect(outcome.activations[0]!.kind).toBe("prompted");
  });
});

describe("autoplaySide — the max_activations safety valve", () => {
  test("trips once more PC units are available than maxActivations allows, without misreporting completion", async () => {
    // Four able PC units and (as in the "drives a whole side" test above) deliberately no npc,
    // so `activeSide` never leaves "pc" between activations — every one of the four WOULD
    // complete cleanly given enough iterations (`ableUnactedOnSide` strictly shrinks each
    // `end_turn`, so a real fight always terminates on its own), but capping `maxActivations`
    // at 2 stops the loop after the second clean activation instead of continuing to the third
    // and fourth.
    const state = arena(
      mech("A", { weapons: [RIFLE] }, squareCell(0, 0)),
      mech("C", { weapons: [RIFLE] }, squareCell(2, 0)),
      mech("D", { weapons: [RIFLE] }, squareCell(4, 0)),
      mech("E", { weapons: [RIFLE] }, squareCell(6, 0)),
    );
    const handle = new FakeMatchHandle(state);

    const outcome = await autoplaySide({ handle, side: "pc", compendium, maxActivations: 2 });

    expect(outcome.kind).toBe("max_activations");
    expect(outcome.activations.length).toBe(2);
    for (const activation of outcome.activations) expect(activation.kind).toBe("completed");
    // Only two of the four PCs actually got activated — the loop genuinely stopped, not
    // silently finished early.
    expect(handle.state.activation.activated.length).toBe(2);
    expect(handle.state.activation.turn.phase).toBe("idle");
  });
});
