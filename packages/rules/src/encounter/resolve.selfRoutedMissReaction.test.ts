/**
 * The self-routed miss-side reaction (Ace Pilot's
 * Acrobatics shape) driven end-to-end through `resolve()`, mirroring `resolve.toHitReaction
 * .test.ts`/`resolve.valiantAid.test.ts`'s own shape for the SAME window's other two carriers.
 * Proves:
 *   - the offer is miss-side only (a hit never offers it);
 *   - the TWO-prompt halt chain this carrier's own `outcome` triggers (a discrete accept/
 *     decline options prompt, `who` = the missed TARGET, THEN — once recorded "use" — a spatial
 *     direction prompt, `answerKind: "direction"`);
 *   - the direction round-trip completes the 2-space reposition and spends the target's
 *     reaction;
 *   - declining costs nothing (no steps, no spend, no move);
 *   - the round-scoped reaction cap withholds a SECOND offer in the same round — the regression
 *     proof: an uncapped clause grants a second free reposition on a second miss in the same
 *     round, and this test must fail against that ungated behavior;
 *   - non-interactive (replay/CLI) with no recorded answer defaults to decline, no halt;
 *   - the load-bearing ORDERING fix: a miss that Valiant Aid reroll turns into a HIT offers
 *     this reaction NOT AT ALL (the second, post-reroll consult sees the bound `isHit`), plus a
 *     replay-determinism proof through that same reroll.
 *
 * Fixture overlay (see `toHitReactionRegistry.test.ts`'s header note): this is NOT the real
 * `t_ace:1` Acrobatics entry — re-authoring the real pack entry onto this window is a later
 * pack-half slice. A green run here is atom-function, not reachability.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type Resolved, type NeedsDecision } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const ACE_ACROBATICS_ID = "fx_test_ace_acrobatics";
const FLYING: Combatant["statuses"][number] = { name: "Flying", expiry: { kind: "until_removed" } };

/** The synthetic stand-in for the not-yet-authored Acrobatics reaction clause. */
const ACE_ACROBATICS_ENTRY: OverlayEntry = {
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
};

const PLAIN_WEAPON: WeaponProfile = {
  id: "mw_plain_sr",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

type PlacedMechArgs = {
  id: string;
  pos: Combatant["pos"];
  kind?: Combatant["kind"];
  over?: Partial<Combatant["base"]>;
  statuses?: Combatant["statuses"];
  weapons?: WeaponProfile[];
};

/**
 * `kind` defaults to `"npc"` for the DEFENDER role in this file's own tests (deliberately, not
 * `"mech"`) — a mech target is ALSO Brace-eligible on the SEPARATE damage-interception window
 * (`reactionRegistry.ts`), which would interpose an unrelated SECOND interactive halt on every
 * hit and corrupt this file's own halt-sequence assertions, exactly the same dodge
 * `resolve.toHitReaction.test.ts`'s own `scene()` comment documents for its `E`.
 */
function mech(args: PlacedMechArgs): Combatant {
  const { id, pos, kind = "npc", over = {}, statuses = [], weapons = [] } = args;
  return {
    id,
    kind,
    name: id,
    pos,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** `gatherSelfRoutedMissReaction`'s round-scoped reaction gate only fires during "acting". */
function combat(activeId: string, ...cs: Combatant[]): EncounterState {
  const s = arena(...cs);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: activeId })).state;
}

/** Override the round-scoped reaction ledger (to test "already used this round → no offer"). */
function withReactionUses(s: EncounterState, reactionUses: Record<string, Record<string, number>>): EncounterState {
  return { ...s, activation: { ...s.activation, reactionUses } };
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function needsDecision(r: ReturnType<typeof resolve>): NeedsDecision {
  if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
  return r;
}

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: PLAIN_WEAPON.id,
  accuracy: 0,
  ...over,
});

function effects(interactive: boolean) {
  return { overlay: { ...SEED_OVERLAY, [ACE_ACROBATICS_ID]: ACE_ACROBATICS_ENTRY }, interactive };
}

/** A(attacker, 10,10) attacks B(defender, 0,0, Flying + the fixture pilot effect). */
function buildArena(overEvasion: number): EncounterState {
  return combat(
    "A",
    mech({ id: "A", pos: squareCell(10, 10), kind: "mech", weapons: [PLAIN_WEAPON] }),
    mech({ id: "B", pos: squareCell(0, 0), kind: "npc", over: { evasion: overEvasion, pilotEffectIds: [ACE_ACROBATICS_ID] }, statuses: [FLYING] }),
  );
}

describe("resolve() — the self-routed miss-side reaction (Ace's Acrobatics carrier vector, optional-effect-prompts Phase 5)", () => {
  test("a MISS offers it: interactive + unanswered halts on an OPTIONS decision, who = the DEFENDER", () => {
    const s = buildArena(20); // evasion 20 ⇒ d20=1 misses cleanly.
    const r = needsDecision(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: effects(true) }),
    );
    expect(r.who).toBe("B");
    expect(r.answerKind).toBe("options");
    expect(r.options.map((o) => o.id)).toEqual(["use", "decline"]);
  });

  test("a HIT never offers it: no halt at all, resolves straight through", () => {
    const s = buildArena(0); // evasion 0 ⇒ d20=15 hits cleanly.
    const r = resolved(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: effects(true) }),
    );
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("the TWO-prompt sequence: recording the accept on the options prompt raises a SECOND, spatial 'direction' halt", () => {
    const s = buildArena(20);
    const first = needsDecision(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: effects(true) }),
    );
    const second = needsDecision(
      resolve({
        state: s,
        intent: ATTACK({ choices: { [first.promptId]: "use" } }),
        input: diceInputSource(scriptedDiceSource([1])),
        actorId: "atk",
        effects: effects(true),
      }),
    );
    expect(second.answerKind).toBe("direction");
    expect(second.who).toBe("B");
    expect(second.promptId).not.toBe(first.promptId);
    expect(second.options).toEqual([]);
  });

  test("the direction round-trip: the answered re-submit (intent.reactionToward) completes the 2-space reposition and spends the reaction", () => {
    const s = buildArena(20);
    const first = needsDecision(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: effects(true) }),
    );
    const answered = ATTACK({ choices: { [first.promptId]: "use" }, reactionToward: squareCell(2, 0) });
    const r = resolved(
      resolve({ state: s, intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: effects(true) }),
    );
    const moved = r.steps.find((x) => x.op === "forced_move");
    expect(moved).toEqual({ op: "forced_move", target: "B", from: squareCell(0, 0), to: squareCell(2, 0), distance: 2 });
    expect(r.reactionSpentBy).toEqual([{ combatantId: "B", name: "ace_acrobatics" }]);
  });

  test("declining costs nothing: no steps, no spend, B has not moved", () => {
    const s = buildArena(20);
    const first = needsDecision(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: effects(true) }),
    );
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK({ choices: { [first.promptId]: "decline" } }),
        input: diceInputSource(scriptedDiceSource([1])),
        actorId: "atk",
        effects: effects(true),
      }),
    );
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
    expect(r.reactionSpentBy).toBeUndefined();
    const applied = unwrap(applyEncounter(s, r.command)).state;
    expect(applied.combatants.B!.pos).toEqual(squareCell(0, 0));
  });

  test("REGRESSION — a second offer in the same round is withheld (the shipped defect's own regression proof): B's reaction is already spent this round", () => {
    const spent = withReactionUses(buildArena(20), { B: { ace_acrobatics: 1 } });
    // Interactive + no recorded answer: if the offer were (wrongly) still eligible, this would
    // halt with a needs_decision. It must not — the cap withholds the offer entirely.
    const r = resolved(
      resolve({ state: spent, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: effects(true) }),
    );
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  /**
   * **A THIRD behaviour change this gate makes, distinct from consent and the cap, and worth
   * pinning because nothing else covers it.** Routing the clause through the reaction window
   * subjects it to that window's round-scoped gate (`activation.turn.phase !== "acting"` →
   * no offers at all, mirroring `gatherReaction`'s own gate for Brace/Intercede). The
   * *ungated* clause had no such gate: it rode the unprompted on_miss production bus, which
   * fires regardless of phase, so it repositioned even outside sequenced combat.
   *
   * The narrowing is correct — RAW makes this a **Reaction**, and the reaction economy it
   * spends only exists inside sequenced combat, so a reaction firing outside one was always
   * the anomaly. But it IS a behaviour change on shipped content, so it gets an assertion
   * rather than being left as an emergent side effect of the routing.
   *
   * The `arena()` (non-activated) vs `combat()` (activated) pair is the whole test: the same
   * attack, the same carrier, the same Flying status — only the phase differs.
   */
  test("PHASE — outside sequenced combat the offer never compiles at all, where the same arena mid-combat does offer", () => {
    const idle = arena(
      mech({ id: "A", pos: squareCell(10, 10), kind: "mech", weapons: [PLAIN_WEAPON] }),
      mech({ id: "B", pos: squareCell(0, 0), kind: "npc", over: { evasion: 20, pilotEffectIds: [ACE_ACROBATICS_ID] }, statuses: [FLYING] }),
    );
    const r = resolved(
      resolve({ state: idle, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: effects(true) }),
    );
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
    expect(r.reactionSpentBy).toBeUndefined();

    // The positive control that makes the absence above mean something: the SAME arena, the only
    // difference being an activated unit, genuinely raises the offer.
    const active = buildArena(20);
    expect(
      needsDecision(resolve({ state: active, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: effects(true) })).who,
    ).toBe("B");
  });

  test("non-interactive (replay/CLI) with no recorded answer defaults to decline: no halt, no move, no spend", () => {
    const s = buildArena(20);
    const r = resolved(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: effects(false) }),
    );
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
    expect(r.reactionSpentBy).toBeUndefined();
  });
});

// ── The post-reroll ordering fix — a miss that
// Valiant Aid's bound reroll turns into a HIT must offer the self-routed reaction NOT AT ALL.
// This is the test that fails under a naive single (pre-reroll-only) consult design.

const EXEMPLAR_MARK_STATUS = "Exemplar's Mark";
const KINETIC_WEAPON_ID = "w_kinetic_sr2";

const EXEMPLAR_MARK_ENTRY: OverlayEntry = {
  id: EXEMPLAR_MARK_STATUS,
  effects: [
    {
      kind: "triggered",
      on: "attack",
      optional: true,
      name: "valiant_aid",
      match: { family: "attack", hit: false },
      effect: [],
    },
  ],
};

const OVERLAY_WITH_BOTH = { ...SEED_OVERLAY, [ACE_ACROBATICS_ID]: ACE_ACROBATICS_ENTRY, [EXEMPLAR_MARK_STATUS]: EXEMPLAR_MARK_ENTRY };

const KINETIC_2D6: WeaponProfile = {
  id: KINETIC_WEAPON_ID,
  name: "Kinetic 2d6",
  damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function unit(
  id: string,
  opts: { x?: number; y?: number; kind?: Combatant["kind"]; base?: Partial<Combatant["base"]>; statuses?: Combatant["statuses"] } = {},
): Combatant {
  const { x, y, kind = "mech", base = {}, statuses = [] } = opts;
  return {
    id,
    kind,
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [KINETIC_2D6], allegiance: "pc", ...base },
    current: { hp: 20, heat: 0 },
    statuses,
    ...(x !== undefined && y !== undefined ? { pos: squareCell(x, y) } : {}),
  };
}

/**
 * A(attacker/ally, 4,0) attacks E(enemy/npc, 10,0, evasion 15 — the FIRST d20 misses, a
 * REROLLED higher d20 hits); X(the Exemplar, 0,0) applied E's mark. E ALSO carries Flying +
 * the self-routed reaction's pilot-effect fixture — the exact double-carrier collision the
 * ordering fix guards against.
 */
function postRerollScene(): EncounterState {
  return combat(
    "A",
    unit("A", { x: 4, y: 0 }),
    unit("E", {
      x: 10,
      y: 0,
      kind: "npc",
      base: { allegiance: "npc", evasion: 15, pilotEffectIds: [ACE_ACROBATICS_ID] },
      statuses: [
        { name: EXEMPLAR_MARK_STATUS, expiry: { kind: "until_removed" }, source: "X" },
        FLYING,
      ],
    }),
    unit("X", { x: 0, y: 0 }),
  );
}

function attackIntent(attacker: string, target: string, over: Partial<RequestAttack> = {}): RequestAttack {
  return { type: "request_attack", attacker, target: { kind: "unit", id: target }, accuracy: 0, ...over };
}

function toHitStep(r: Resolved): ToHitStep {
  return r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
}

function dmgSteps(r: Resolved): DamageStep[] {
  return r.steps.filter((s): s is DamageStep => s.op === "damage");
}

/** d20=5 misses (evasion 15); a scripted reroll of 16 hits. Damage dice (3,4) only consumed on the FINAL hit. */
const MISS_THEN_HIT_DRAWS = [5, 16, 3, 4] as const;

function attackPostReroll(state: EncounterState, choices: Record<string, string>, opts: { interactive?: boolean; dice?: readonly number[] } = {}) {
  return resolve({
    state,
    intent: attackIntent("A", "E", { choices }),
    input: diceInputSource(scriptedDiceSource([...(opts.dice ?? MISS_THEN_HIT_DRAWS)])),
    effects: { interactive: opts.interactive === true, overlay: OVERLAY_WITH_BOTH },
  });
}

/**
 * The graduated pair's own runner: the fully-answered, NON-interactive shape (the replay/CLI
 * path), carrying the `reactionToward` answer so an accepted spatial atom can complete without a
 * second halt. `directionAnswerable` is set for the same reason the room sets it when the intent
 * carries a direction (`referee/refereeIntent.ts`).
 */
function attackWithAccepts(state: EncounterState, choices: Record<string, string>, opts: { dice: readonly number[] }) {
  return resolve({
    state,
    intent: attackIntent("A", "E", { choices, reactionToward: squareCell(10, 4) }),
    input: diceInputSource(scriptedDiceSource([...opts.dice])),
    effects: { interactive: false, directionAnswerable: true, overlay: OVERLAY_WITH_BOTH },
  });
}

/**
 * The three prompt ids, READ OFF real interactive halts rather than hand-typed: the Exemplar's
 * Valiant Aid offer, the ally's reroll offer, and the self-routed miss offer. Walked on the
 * miss-that-stays-a-miss dice (`[5, 6]`), which is the only draw under which all three are
 * genuinely raised — a hand-typed id that matched nothing would make the graduated negative
 * below hollow, and the CONTROL that shares this map is what proves it doesn't.
 */
function recordedAccepts(state: EncounterState): Record<string, string> {
  const stillMiss = { interactive: true, dice: [5, 6] as const };
  const exemplar = needsDecision(attackPostReroll(state, {}, stillMiss));
  const ally = needsDecision(attackPostReroll(state, { [exemplar.promptId]: "use" }, stillMiss));
  const accepted = { [exemplar.promptId]: "use", [ally.promptId]: "use" };
  const selfRouted = needsDecision(attackPostReroll(state, accepted, stillMiss));
  return { ...accepted, [selfRouted.promptId]: "use" };
}

describe("resolve() — the self-routed miss reaction is consulted POST-reroll, not pre-reroll (the ordering fix)", () => {
  test("a miss that Valiant Aid reroll turns into a HIT offers the self-routed reaction NOT AT ALL — resolves straight through after the TWO Valiant Aid prompts, no third halt", () => {
    const state = postRerollScene();
    const first = needsDecision(attackPostReroll(state, {}, { interactive: true }));
    expect(first.who).toBe("X"); // the Exemplar's own offer — the FIRST thing this window ever raises.
    const second = needsDecision(attackPostReroll(state, { [first.promptId]: "use" }, { interactive: true }));
    expect(second.who).toBe("A"); // the ally's own reroll offer.

    // Both accept: the reroll binds a HIT. `interactive: true` here is LOAD-BEARING for this
    // assertion to mean anything — a naive pre-reroll-only consult would (wrongly) compile the
    // self-routed offer against the ORIGINAL miss, and a NON-interactive final call would just
    // silently default-decline it (masking the bug: same `resolved` outcome either way). Only
    // with `interactive: true` does the wrongly-compiled offer actually halt a THIRD time (an
    // options prompt, who = "E") instead of resolving straight through — proving this assertion
    // discriminates the ordering fix rather than being a hollow negative (measured: with this
    // call left non-interactive, reverting the ordering fix left the test GREEN).
    const r = resolved(attackPostReroll(state, { [first.promptId]: "use", [second.promptId]: "use" }, { interactive: true }));
    expect(toHitStep(r).result).toBe("hit");
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false); // E never moved.
    expect(r.reactionSpentBy).toEqual([{ combatantId: "X", name: "valiant_aid" }]); // ONLY the Exemplar's — E's ace_acrobatics untouched.
  });

  test("CONTROL — the SAME clause DOES offer on an ORDINARY (non-rerolled) miss, proving the guard above is a real ordering fix, not an inert fixture", () => {
    const state = postRerollScene();
    const plainMiss = () =>
      diceInputSource(scriptedDiceSource([5])); // plain miss (evasion 15), no reroll ever drawn.
    // The Exemplar's OWN offer is still first in line (pass 1) — decline it (the miss stands,
    // no reroll happens, `isHit` never flips) so the self-routed reaction's pass-2 offer is the
    // NEXT thing this window can raise.
    const first = needsDecision(
      resolve({ state, intent: attackIntent("A", "E"), input: plainMiss(), effects: { interactive: true, overlay: OVERLAY_WITH_BOTH } }),
    );
    expect(first.who).toBe("X");
    const r = needsDecision(
      resolve({
        state,
        intent: attackIntent("A", "E", { choices: { [first.promptId]: "decline" } }),
        input: plainMiss(),
        effects: { interactive: true, overlay: OVERLAY_WITH_BOTH },
      }),
    );
    expect(r.who).toBe("E");
    expect(r.answerKind).toBe("options");
  });

  /**
   * **GRADUATED DIFFERENTIAL CASE — `decisions/0158`'s graduation clause, `resolve-single-target-
   * decomposition` Phase 6.** This pair is corpus case `h01-valiantaid-reroll-crosses-selfrouted-
   * miss-window-riders-armor-onhit`, made permanent. The decomposition project ran a temporary
   * differential corpus alongside the extractions and the clause says any case whose diff ever
   * went non-empty becomes a named test before the corpus dies; `h01` is one of exactly two.
   *
   * **The mutation it catches**, measured twice (Phase 3 diagnosis, Phase 4 witness): moving
   * the old `settleToHit`'s `if (toHitReaction.reroll) { … }` block from
   * BETWEEN its two to-hit consults to AFTER the second one (today: the outcome's replacements, then its reactions). The reroll's whole
   * correctness argument is its position — the first window compiles Valiant Aid's offers, the
   * reroll rebinds `isHit` in place, and the second (self-routed miss) window must therefore see
   * the POST-reroll verdict.
   *
   * **Why it is not a restatement of the ordering test above.** That test drives the mutation out
   * through a THIRD interactive halt, and its own comment records the measurement that makes this
   * one necessary: with its final call left non-interactive, reverting the ordering fix left it
   * GREEN, because an unanswered offer silently default-declines. So the replay/CLI path — a
   * fully-answered intent resolved with `interactive: false`, which is how the room re-runs every
   * resolution and how `applyResolved` replays one — was pinned by nothing at all. Here the
   * self-routed accept is RECORDED in `choices`, so nothing default-declines it: under correct
   * ordering the offer is never raised and the recorded answer is inert; under the mutation the
   * second window compiles the offer against the discarded pre-reroll miss, this accept fires it,
   * and the defender flies 2 cells off an attack that HIT. Before this pair, that whole axis was
   * ONE assertion deep in the repo.
   *
   * The prompt ids are read off real interactive halts rather than hand-typed, and the CONTROL
   * below re-uses the identical answer map to prove the accept is live rather than a typo that
   * matches nothing — the failure mode that would make the negative hollow.
   */
  test("GRADUATED — a RECORDED accept for the self-routed offer stays INERT through a reroll-into-hit, on the non-interactive replay path", () => {
    const state = postRerollScene();
    const accepts = recordedAccepts(state);
    // [5, 16, …]: 5 misses vs evasion 15, the Valiant Aid reroll of 16 hits, then 2d6 damage.
    const r = resolved(attackWithAccepts(state, accepts, { dice: [5, 16, 3, 4] }));
    expect(toHitStep(r).result).toBe("hit");
    // E never repositioned — the second window saw the bound HIT and compiled nothing, so the
    // recorded `use` for its offer had nothing to answer.
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
    // …and only the Exemplar's reaction was spent. An `ace_acrobatics` entry here is the other
    // half of the same regression.
    expect(r.reactionSpentBy).toEqual([{ combatantId: "X", name: "valiant_aid" }]);
  });

  test("GRADUATED CONTROL — the SAME recorded accept map DOES fly E when the reroll leaves the miss standing, proving the accept above is live and not an inert answer", () => {
    const state = postRerollScene();
    const accepts = recordedAccepts(state);
    // [5, 6]: 5 misses, and the reroll of 6 still misses — so the post-reroll `isHit` is FALSE
    // and the second window legitimately raises the offer this same map accepts.
    const r = resolved(attackWithAccepts(state, accepts, { dice: [5, 6] }));
    expect(toHitStep(r).result).toBe("miss");
    expect(r.steps.find((x) => x.op === "forced_move")).toEqual({
      op: "forced_move",
      target: "E",
      from: squareCell(10, 0),
      to: squareCell(10, 2),
      distance: 2,
    });
    expect(r.reactionSpentBy).toEqual([
      { combatantId: "X", name: "valiant_aid" },
      { combatantId: "E", name: "ace_acrobatics" },
    ]);
  });

  /**
   * **The double-consult's own hazard, and the reason this test exists separately from the
   * ordering test above.** The attack outcome is consulted TWICE per resolution (its replacements, then its reactions). The
   * ordering test proves the SECOND pass sees the right `isHit`; this one proves the second
   * pass does not re-consult what the FIRST pass already offered — the failure mode where a
   * new path is tested while the *unchanged* path quietly grows a duplicate.
   *
   * The observable is concrete rather than structural: a re-consulted Valiant Aid offer whose
   * accept is ALREADY recorded in `ctx.choices` would silently take its `outcome` branch a
   * second time and push a SECOND `spendReactionBy` entry — the Exemplar's one reaction spent
   * twice for one attack. So the assertion is an EXACT array equality (not a `.some`/
   * `.toContain`), which is what makes a duplicate fail rather than pass.
   *
   * Dice `[5, 6]`: 5 misses (evasion 15), and the rerolled 6 STILL misses — deliberately, so
   * both carriers are live in the same resolution (Valiant Aid spent on pass 1, the self-routed
   * offer raised on pass 2). A reroll-into-a-hit would end the resolution before pass 2 could
   * offer anything, and this test would prove nothing about the interleaving.
   */
  test("EXACTLY ONCE — a Valiant Aid offer live on pass 1 is consulted once, not twice, even though the window is now consulted twice", () => {
    const state = postRerollScene();
    const missThenStillMiss = { interactive: true, dice: [5, 6] as const };

    const exemplar = needsDecision(attackPostReroll(state, {}, missThenStillMiss));
    expect(exemplar.who).toBe("X");
    const ally = needsDecision(attackPostReroll(state, { [exemplar.promptId]: "use" }, missThenStillMiss));
    expect(ally.who).toBe("A");

    // Both Valiant Aid prompts accepted; the reroll is drawn and STILL misses — so pass 2 now
    // raises the self-routed offer. That third halt is the positive witness that pass 2 really
    // ran (without it, "spent once" could just mean pass 2 never happened at all).
    const accepted = { [exemplar.promptId]: "use", [ally.promptId]: "use" };
    const selfRouted = needsDecision(attackPostReroll(state, accepted, missThenStillMiss));
    expect(selfRouted.who).toBe("E");
    expect(selfRouted.answerKind).toBe("options");

    const r = resolved(attackPostReroll(state, { ...accepted, [selfRouted.promptId]: "decline" }, missThenStillMiss));
    expect(toHitStep(r).result).toBe("miss"); // the reroll did not save it — both passes were live.
    // The load-bearing assertion: ONE entry, not two. A pass-2 re-consult of the Exemplar's
    // already-accepted offer would append a duplicate here.
    expect(r.reactionSpentBy).toEqual([{ combatantId: "X", name: "valiant_aid" }]);
    expect(r.reactionSpentBy!.filter((s) => s.name === "valiant_aid")).toHaveLength(1);
  });

  test("replay determinism — the SAME fully-answered intent (through the reroll) resolved twice against a fresh arena yields byte-identical steps", () => {
    const first = needsDecision(attackPostReroll(postRerollScene(), {}, { interactive: true }));
    const second = needsDecision(attackPostReroll(postRerollScene(), { [first.promptId]: "use" }, { interactive: true }));
    const answered = { [first.promptId]: "use", [second.promptId]: "use" };
    const r1 = resolved(attackPostReroll(postRerollScene(), answered));
    const r2 = resolved(attackPostReroll(postRerollScene(), answered));
    expect(r2.steps).toEqual(r1.steps);
    expect(dmgSteps(r1).length).toBeGreaterThan(0);
  });
});
