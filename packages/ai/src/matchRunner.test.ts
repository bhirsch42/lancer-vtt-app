/**
 * `runMatch` proofs — the match-runner core's ORCHESTRATION, not adjudication: side alternation across a round boundary, the three-category
 * outcome taxonomy (decided/inconclusive/aborted), and `sitrepTerminationCheck`'s thin-adapter
 * wiring. Drives the real `autoplaySide`/`autoplayActivation` loop and the real reducer
 * (`applyEncounter`) against a hand-rolled `FakeMatchHandle` — mirrors `autoplay.test.ts`'s
 * precedent: real `activate_unit`/`end_turn`/`end_round` commands go through the actual reducer
 * (so round transitions/side alternation under test are the engine's own), while attack intents
 * get a minimal deterministic bookkeeping stub (a fixed HP delta, never real to-hit/damage) so
 * outcomes are non-flaky and don't require a referee.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, sideOf, squareCell, type Combatant, type EncounterCommand, type EncounterState, type Side } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { EncounterIntent, PromptRequest } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { intentCost } from "@lancer-vtt/rules";
import { runMatch, sitrepTerminationCheck } from "./matchRunner";
import type { MatchHandle, MatchObservation, MatchOp } from "./matchHandle";
import { argmaxMoveSelector, type MoveSelector, type MoveSelectorContext } from "./moveSelector";

const GM = "gm";
const compendium = loadCoreCompendium();

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [], ...over },
    current: { hp: over.maxHp ?? 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function npc(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", weapons: [], ...over },
    current: { hp: over.maxHp ?? 10, heat: 0 },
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

/**
 * A test-local `MatchHandle` — see file header. Applies REAL reducer commands
 * (`activate_unit`/`end_turn`/`end_round`, all `command`-shaped ops) via `applyEncounter`, and a
 * fixed, unconditional HP delta for `request_attack` intents (`attackDamage`, default 5 — never
 * real to-hit/damage). `promptOn`/`rejectOn` script a one-shot halt at a given submission index,
 * exactly like `autoplay.test.ts`'s fake.
 */
class FakeMatchHandle implements MatchHandle {
  readonly actorId = GM;
  state: EncounterState;
  readonly submissions: MatchOp[] = [];
  private readonly promptOn: number | undefined;
  private readonly rejectOn: number | undefined;
  private readonly attackDamage: number;

  constructor(state: EncounterState, opts: { promptOn?: number; rejectOn?: number; attackDamage?: number } = {}) {
    this.state = state;
    this.promptOn = opts.promptOn;
    this.rejectOn = opts.rejectOn;
    this.attackDamage = opts.attackDamage ?? 5;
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

    const intent = op.intent as EncounterIntent;
    if (intent.type === "request_attack" && intent.target.kind === "unit") {
      const target = this.state.combatants[intent.target.id];
      if (target) {
        this.state = { ...this.state, combatants: { ...this.state.combatants, [intent.target.id]: { ...target, current: { ...target.current, hp: target.current.hp - this.attackDamage } } } };
      }
      // Deduct the real action-cost from the acting combatant's turn budget (mirrors
      // `autoplay.test.ts`'s fake) — without this, the SAME attack stays legal every iteration
      // and `autoplayActivation` spins to its `max_steps` ceiling instead of ever reaching
      // `end_turn`.
      const turn = this.state.activation.turn;
      if (turn.phase === "acting") {
        const cost = intentCost(intent);
        this.state = { ...this.state, activation: { ...this.state.activation, turn: { ...turn, budget: { ...turn.budget, actions: Math.max(0, turn.budget.actions - cost.points) } } } };
      }
    }
    return { state: this.state, resolutionSteps: [], prompt: null, rejection: null };
  }
}

describe("runMatch — decided by elimination", () => {
  test("a lethal mech vs. a fragile npc resolves to a pc win without ever hitting the round cap", async () => {
    // B's maxHp (3) dies to A's very first attack (fixed -5 dmg) — decided fires the moment
    // `sitrepStatus` sees npc eliminated, right after A's activation, before npc ever gets a turn.
    const state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { maxHp: 3, evasion: -10 }, squareCell(2, 0)));
    const handle = new FakeMatchHandle(state);

    const outcome = await runMatch({ handle, compendium, roundCap: 10 });

    expect(outcome).toEqual({ kind: "decided", winner: "pc" });
    expect(handle.state.activation.round).toBe(1); // never even reached end_round
  });
});

describe("runMatch — side alternation across a round boundary", () => {
  test("both sides activate every round; end_round fires at each boundary; the cap trips before either dies", async () => {
    // Large HP pools relative to the fixed -5/-attack damage (at most 2 attacks/activation) —
    // two full rounds of mutual combat (well under the cap) can't come close to eliminating
    // either side, so this proves round-over-round alternation + the round-cap backstop, not
    // termination.
    const state = arena(mech("A", { maxHp: 500, weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { maxHp: 500, evasion: -10, weapons: [RIFLE] }, squareCell(2, 0)));
    const handle = new FakeMatchHandle(state);

    const outcome = await runMatch({ handle, compendium, roundCap: 2 });

    expect(outcome).toEqual({ kind: "inconclusive", reason: "round_cap" });
    // The cap trips right after the 2nd end_round bumps `round` past it.
    expect(handle.state.activation.round).toBe(3);
    // Both sides actually took damage across the two rounds — proof both alternated in, not
    // just one side spinning.
    expect(handle.state.combatants["A"]!.current.hp).toBeLessThan(500);
    expect(handle.state.combatants["B"]!.current.hp).toBeLessThan(500);
    const endRounds = handle.submissions.filter((op) => op.kind === "command" && op.command.type === "end_round");
    expect(endRounds.length).toBe(2);
  });
});

describe("runMatch — aborted: watchdog (rejected command)", () => {
  test("a rejected submission surfaces as an immediate hard failure, never a tolerated result", async () => {
    const state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    // Submission 0 is `pickActivation`'s own `activate_unit` — rejecting it immediately halts
    // `autoplaySide` before any activation runs.
    const handle = new FakeMatchHandle(state, { rejectOn: 0 });

    const outcome = await runMatch({ handle, compendium, roundCap: 10 });

    expect(outcome.kind).toBe("aborted");
    if (outcome.kind !== "aborted") throw new Error("unreachable");
    expect(outcome.reason).toBe("watchdog");
    expect(outcome.detail).toContain("rejected");
  });
});

describe("runMatch — aborted: watchdog (unresolved prompt)", () => {
  test("an unanswered prompt the policy can't classify is a hard failure, not a silent guess", async () => {
    const state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { evasion: -10 }, squareCell(2, 0)));
    // Submission 0 is `activate_unit`; submission 1 is the FIRST real intent inside the ensuing
    // activation (its opening attack) — `answerPrompt` can't classify this generic fake prompt,
    // so it stays unhandled and `autoplaySide` halts.
    const handle = new FakeMatchHandle(state, { promptOn: 1 });

    const outcome = await runMatch({ handle, compendium, roundCap: 10 });

    expect(outcome.kind).toBe("aborted");
    if (outcome.kind !== "aborted") throw new Error("unreachable");
    expect(outcome.reason).toBe("watchdog");
    expect(outcome.detail).toContain("unanswered prompt");
  });
});

describe("runMatch — aborted: watchdog (zero state delta across a full round)", () => {
  test("two immobile, weaponless combatants never change the battlefield — a hard failure, not an inconclusive draw-out", async () => {
    // speed: 0 + no weapons ⇒ every activation has zero legal macro-moves, so both units just
    // `end_turn` immediately with no intent ever submitted. The round completes having changed
    // literally nothing — this is the class of bug the watchdog exists to catch, distinct from
    // a genuinely-contested-but-slow fight (`round_cap`, above).
    const state = arena(mech("A", { speed: 0 }, squareCell(0, 0)), npc("B", { speed: 0 }, squareCell(2, 0)));
    const handle = new FakeMatchHandle(state);

    const outcome = await runMatch({ handle, compendium, roundCap: 10 });

    expect(outcome.kind).toBe("aborted");
    if (outcome.kind !== "aborted") throw new Error("unreachable");
    expect(outcome.reason).toBe("watchdog");
    expect(outcome.detail).toContain("zero state delta");
  });
});

describe("runMatch — a zero-NET-damage round is NOT a watchdog stall", () => {
  test("real attacks submitted every activation, but a fixed 0 damage nets an unchanged fingerprint — round_cap, never aborted", async () => {
    // Both sides genuinely armed and already in range (no move leg needed) — every activation
    // submits a REAL `request_attack` intent (dice would really roll over a live handle), but
    // this fake's fixed damage is 0, so the battlefield fingerprint never changes despite real
    // submissions happening every single round. This is exactly the false positive the live-room
    // integration proof flushed (`backend/src/autoresolve-cli.integration.test.ts`): a miss with
    // no reliable clause, or a hit reduced to 0 by resistance, nets zero delta in a REAL fight
    // too — the watchdog must tell that apart from the genuine "nothing was ever submitted"
    // stall (the sibling test above) and let the match run to its round-cap backstop instead.
    const state = arena(mech("A", { maxHp: 500, weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { maxHp: 500, evasion: -10, weapons: [RIFLE] }, squareCell(2, 0)));
    const handle = new FakeMatchHandle(state, { attackDamage: 0 });

    const outcome = await runMatch({ handle, compendium, roundCap: 2 });

    expect(outcome).toEqual({ kind: "inconclusive", reason: "round_cap" });
    // Real attacks WERE submitted (never zero) — proves the fixture actually exercised the
    // "real submission, net-zero result" path rather than accidentally finding no legal moves.
    const attacks = handle.submissions.filter((op) => op.kind === "intent" && op.intent.type === "request_attack");
    expect(attacks.length).toBeGreaterThan(0);
  });
});

describe("runMatch — aborted: watchdog (activation bookkeeping stuck outside a round boundary)", () => {
  test("activeSide points at a side with no able un-acted unit while the round isn't complete", async () => {
    // A hand-crafted inconsistent state — this should never arise from real reducer transitions
    // (the engine's own uneven-sides carve-out keeps `activeSide` pointed at whoever has actual
    // work), so it's built by directly overriding `activation` rather than driving it through
    // commands, purely to exercise the runner's own defensive check. N is alive (so npc is NOT
    // eliminated — `terminationCheck` must stay silent) but already `activated` this round, so
    // `ableUnactedOnSide(state, "npc")` is empty while pc's A still has work — `roundComplete`
    // reads false, yet `activeSide` is forced to point at npc anyway.
    const base = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("N", {}, squareCell(2, 0)));
    const state: EncounterState = { ...base, activation: { ...base.activation, activeSide: "npc", activated: ["N"] } };
    const handle = new FakeMatchHandle(state);

    const outcome = await runMatch({ handle, compendium, roundCap: 10 });

    expect(outcome.kind).toBe("aborted");
    if (outcome.kind !== "aborted") throw new Error("unreachable");
    expect(outcome.reason).toBe("watchdog");
    expect(outcome.detail).toContain("nothing to activate but the round is not complete");
    expect(handle.submissions.length).toBe(0); // autoplaySide correctly submitted nothing for a side with no able unacted unit
  });
});

describe("runMatch — per-side moveSelectorFor (Phase 4.2)", () => {
  /** A `MoveSelector` spy — records the side (derived off `ctx.actorId` via `sideOf`) it was called for on every invocation, then delegates to the argmax so the match still plays out normally. */
  function spySelector(calls: Side[]): MoveSelector {
    return (ctx: MoveSelectorContext) => {
      const actor = ctx.state?.combatants[ctx.actorId ?? ""];
      if (actor) calls.push(sideOf(actor));
      return argmaxMoveSelector(ctx);
    };
  }

  test("each side's autoplaySide calls receive ITS OWN selector, never the other side's", async () => {
    const state = arena(mech("A", { maxHp: 500, weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { maxHp: 500, evasion: -10, weapons: [RIFLE] }, squareCell(2, 0)));
    const handle = new FakeMatchHandle(state);

    const pcCalls: Side[] = [];
    const npcCalls: Side[] = [];
    const outcome = await runMatch({
      handle,
      compendium,
      roundCap: 2,
      moveSelectorFor: (side) => (side === "pc" ? spySelector(pcCalls) : spySelector(npcCalls)),
    });

    expect(outcome).toEqual({ kind: "inconclusive", reason: "round_cap" });
    expect(pcCalls.length).toBeGreaterThan(0);
    expect(npcCalls.length).toBeGreaterThan(0);
    // The pc-side selector was NEVER invoked for an npc actor, and vice versa.
    expect(pcCalls.every((s) => s === "pc")).toBe(true);
    expect(npcCalls.every((s) => s === "npc")).toBe(true);
  });

  test("moveSelectorFor returning undefined for a side falls back to the plain moveSelector field (a partial map is legitimate)", async () => {
    const state = arena(mech("A", { maxHp: 500, weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { maxHp: 500, evasion: -10, weapons: [RIFLE] }, squareCell(2, 0)));
    const handle = new FakeMatchHandle(state);

    const pcCalls: Side[] = [];
    const fallbackCalls: Side[] = [];
    const outcome = await runMatch({
      handle,
      compendium,
      roundCap: 2,
      moveSelector: spySelector(fallbackCalls),
      moveSelectorFor: (side) => (side === "pc" ? spySelector(pcCalls) : undefined),
    });

    expect(outcome).toEqual({ kind: "inconclusive", reason: "round_cap" });
    expect(pcCalls.every((s) => s === "pc")).toBe(true);
    // npc's turns fell back to the shared `moveSelector` — the fallback spy saw npc calls.
    expect(fallbackCalls.length).toBeGreaterThan(0);
    expect(fallbackCalls.every((s) => s === "npc")).toBe(true);
  });

  test("omitting moveSelectorFor entirely is byte-identical to the pre-4.2 single-moveSelector path", async () => {
    const buildState = () => arena(mech("A", { maxHp: 500, weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { maxHp: 500, evasion: -10, weapons: [RIFLE] }, squareCell(2, 0)));

    const withoutSelectorFor = await runMatch({ handle: new FakeMatchHandle(buildState()), compendium, roundCap: 2, moveSelector: argmaxMoveSelector });
    const withSelectorForReturningSame = await runMatch({
      handle: new FakeMatchHandle(buildState()),
      compendium,
      roundCap: 2,
      moveSelector: argmaxMoveSelector,
      moveSelectorFor: undefined,
    });

    expect(withSelectorForReturningSame).toEqual(withoutSelectorFor);
  });
});

describe("sitrepTerminationCheck — thin adapter over @lancer-vtt/rules' sitrepStatus", () => {
  test("active fight (both sides alive) reads null", () => {
    const state = arena(mech("A", {}, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    expect(sitrepTerminationCheck(state)).toBeNull();
  });

  test("one side eliminated reads decided with the surviving side as winner", () => {
    let state = arena(mech("A", {}, squareCell(0, 0)), npc("B", { maxHp: 1 }, squareCell(2, 0)));
    const b = state.combatants["B"]!;
    state = { ...state, combatants: { ...state.combatants, B: { ...b, current: { ...b.current, hp: 0 } } } };
    expect(sitrepTerminationCheck(state)).toEqual({ winner: "pc" });
  });

  test("both sides eliminated at once reads decided as a first-class draw", () => {
    let state = arena(mech("A", { maxHp: 1 }, squareCell(0, 0)), npc("B", { maxHp: 1 }, squareCell(2, 0)));
    const a = state.combatants["A"]!;
    const b = state.combatants["B"]!;
    state = {
      ...state,
      combatants: { ...state.combatants, A: { ...a, current: { ...a.current, hp: 0 } }, B: { ...b, current: { ...b.current, hp: 0 } } },
    };
    expect(sitrepTerminationCheck(state)).toEqual({ winner: "draw" });
  });
});
