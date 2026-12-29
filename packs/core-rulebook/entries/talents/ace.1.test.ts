/**
 * Entry test — `t_ace:1` (Ace rank 1, "Acrobatics") — FULL CLEAR + GATED REACTION
 * (`optional-effect-prompts` Phase 5, 2026-08-05; mechanized `fire-context-map-click` Phase 3).
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_ace.ranks[0]): "While flying, you get the
 * following benefits: You make all Agility checks and saves with +1 Accuracy. Any time an attack
 * misses you, you may fly up to 2 spaces in any direction as a reaction." The rank's own
 * `actions[0]` entry: `activation: "Reaction"`, `trigger: "While flying, an attack misses you."`,
 * `detail: "You may fly up to 2 spaces in any direction."` — the Flying gate binds the WHOLE
 * reaction, not just the parent rank's intro sentence, and "you MAY … as a reaction" is an
 * offered choice with a real reaction cost, not a forced, free, unlimited reposition.
 *
 * Two clauses mechanize both halves:
 *   1. `modifier`, `has_status(self, "Flying")` → `{ saveCheckBonus: 1, saveScope: { stat: "agility" } }`
 *      (unchanged in effect from LL0 DSL Primitives IV/P1 — see its own doc below; re-authored
 *      onto the converged `saveScope` shape by `dsl-vocabulary-convergence` Phase 2, a pure
 *      vocabulary rename from the standalone `saveStatScope` string facet).
 *   2. `triggered`, `on: "attack"`, `optional: true`, `name: "Acrobatics"`, gated
 *      `has_status(self, "Flying")` → `move_self_toward_target{ dist: 2, who: "self", toward: "chosen" }`.
 *      `dist: 2` matches print exactly. The two bolded fields (`optional`/`name`) are what turn
 *      this from an ungated auto-fire into a real reaction: `optional: true` routes the clause OFF
 *      the unprompted `resolve.ts` on_miss production bus (which filters `.optional !== true`) and
 *      ONTO the attack outcome's reactions as a **self-routed offer**
 *      (`compileSelfRoutedMissReactionOffers`, `toHitReactionRegistry.ts`) whose decider is the
 *      missed TARGET itself; `name: "Acrobatics"` is the offer's cap key against the target's
 *      own ordinary 1/round `reactionAvailable` gate. A live interactive resolution now
 *      round-trips TWICE: a discrete accept/decline options prompt to the defender, then — only on
 *      accept — the pre-existing spatial direction prompt. Declining, or the cap already being
 *      spent, costs nothing at all: no move, no reaction spend. Accepting spends the reaction
 *      unconditionally (RAW spends it to USE the ability, not to cover a minimum distance) and the
 *      resolver surfaces it via `Resolved.reactionSpentBy`. The non-interactive (CLI/replay)
 *      default is now a clean decline — no `forced_move` step at all, no warning — where the
 *      shipped pre-gate behavior emitted a bogus `forced_move {to: null, distance: 0}` plus a
 *      warning on every such miss.
 *
 * **Reachability (not just atom function):** the reaction-move tests below drive the FULL
 * `resolve()` pipeline (not a hand-crafted single-atom `interpretEffect` call) with B carrying
 * `pilotEffectIds: [ENTITY_ID]` — the same "a talent really lives in `base.pilotEffectIds`" bar
 * the save/check tests already honor, and with a unit activated (`activate_unit`) so
 * `compileSelfRoutedMissReactionOffers`'s round-scoped gate (`activation.turn.phase === "acting"`)
 * is actually live rather than trivially idle. `compileSelfRoutedMissReactionOffers` gathers the
 * DEFENDER's own pilot-effect-borne `on: "attack"` handlers (`gatherPilotHandlers({ carrierId:
 * target.id, … })`) and stamps `source: target.id`, so `ctx.actors.self`/`who` resolve to the
 * missed defender — proven end-to-end here against the shipped entry, mirroring
 * `resolve.selfRoutedMissReaction.test.ts`'s fixture-driven proof of the same seam (this file's job
 * is the real pack entry; that file's job is the atom/engine function).
 *
 * **Save-scope rider** (see the module doc): every save/check site applies `scopeSaveModifiers`
 * against the roll's own stat (the `save_ends` re-save against its instance's `expiry.stat`).
 *
 * Mechanized (LL0 DSL Primitives IV, P1, save/check half): `seedPilotModifiers` folds a talent's
 * (`pilotEffectIds`-borne) modifiers at every save/check call site. This entry test exercises
 * `interpretForceSaveRoll`'s `force_save` path, where a real stat reaches `scopeSaveModifiers`,
 * proving BOTH that the boon reaches an Agility save AND that
 * it correctly EXCLUDES a non-Agility save.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { EffectAtom, EffectsConfig, NeedsDecision, Resolved } from "@lancer-vtt/rules";
import { diceInputSource, interpretEffect, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_ace:1";
const GM = "gm";

// ── save/check half fixtures (unchanged from the partial-clear entry) ────────────────

/** A combatant carrying the talent WHERE A TALENT REALLY LIVES — `base.pilotEffectIds` — never a status hack. */
function mechWithAce(id: string, opts: { flying?: boolean; pilotEffectIds?: string[] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      // The save ROLL bonus is the HASE axis the atom names (`decisions/0163`); a fixture that
      // wants "adds 10 to its saves" has to say it on the axes, not on the deleted flat `save`.
      hull: 10, agility: 10, systems: 10, engineering: 10,
      attackBonus: 0,
      maxStructure: 4,
      maxStress: 4,
      pilotEffectIds: opts.pilotEffectIds ?? [ENTITY_ID],
    },
    current: { hp: 10, heat: 0, structure: 4, stress: 4 },
    statuses: opts.flying ? [{ name: "Flying", expiry: { kind: "until_removed" } }] : [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

// ── reaction-move half fixtures (new this session — real resolve() pipeline) ─────────

const PLAIN_WEAPON: WeaponProfile = {
  id: "mw_plain_toward",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

type PlacedMechArgs = { id: string; pos: Combatant["pos"]; over?: Partial<Combatant["base"]>; weapons?: WeaponProfile[]; flying?: boolean };

function placedMech(args: PlacedMechArgs): Combatant {
  const { id, pos, over = {}, weapons = [], flying = false } = args;
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: flying ? [{ name: "Flying", expiry: { kind: "until_removed" } as const }] : [],
  };
}

/** A miss vs B's evasion 20 (d20=1, accuracy 0). */
const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: PLAIN_WEAPON.id,
  accuracy: 0,
  ...over,
});

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function needsDecision(r: ReturnType<typeof resolve>): NeedsDecision {
  if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
  return r;
}

describe("t_ace:1 — Acrobatics (FULL CLEAR + GATED REACTION: Agility-scoped save/check +1, AND a consent-gated, 1/round-capped on-miss reposition offer, both While Flying)", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as BOTH clauses", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          condition: { op: "has_status", who: "self", status: "Flying" },
          mod: { saveCheckBonus: 1, saveScope: { stat: "agility" } },
        },
        {
          kind: "triggered",
          on: "attack",
          optional: true,
          name: "Acrobatics",
          match: { family: "attack", hit: false },
          condition: { op: "has_status", who: "self", status: "Flying" },
          effect: [{ op: "move_self_toward_target", dist: 2, who: "self", toward: "chosen" }],
        },
      ],
    });
  });

  // ── save/check half ──────────────────────────────────────────────────────────────

  function agilitySave(state: EncounterState, targetId: string, dice: number[]) {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const atom: EffectAtom = { op: "force_save", stat: "agility", dc: 15, actor: "target", on_fail: [] };
    return interpretEffect(
      [atom],
      { state, actors: { self: targetId, target: targetId, attacker: targetId }, dice: scriptedDiceSource(dice), overlay },
    );
  }

  test("Flying + t_ace:1: an Agility force_save is now non-zero — flips a would-be fail to a pass", () => {
    const state = arena(mechWithAce("B", { flying: true }));
    const r = agilitySave(state, "B", [4, 1]);
    // `save-source-attribution` Phase 1: the stat-scoped flight boon names itself on the step.
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "agility",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: "t_ace:1", carrier: "B", value: 1 }],
        bonus: 10,
        total: 15,
        dc: 15,
        result: "pass",
      },
    ]);
  });

  test("control: NOT Flying (condition unmet) — the same Agility save stays a fail, accuracy 0", () => {
    const state = arena(mechWithAce("B", { flying: false }));
    const r = agilitySave(state, "B", [4]);
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "agility", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  test("control: Flying but WITHOUT the talent — the same Agility save stays a fail, accuracy 0", () => {
    const state = arena(mechWithAce("B", { flying: true, pilotEffectIds: [] }));
    const r = agilitySave(state, "B", [4]);
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "agility", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  test("RAW-correctness proof: Flying + t_ace:1, but the save is a DIFFERENT stat (hull) — saveScope.stat correctly EXCLUDES it, accuracy 0", () => {
    const state = arena(mechWithAce("B", { flying: true }));
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect(
      [atom],
      { state, actors: { self: "B", target: "B", attacker: "B" }, dice: scriptedDiceSource([4]), overlay },
    );
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  test("control: without the entity in the overlay, Flying alone grants no bonus (honest degrade)", () => {
    const state = arena(mechWithAce("B", { flying: true }));
    const atom: EffectAtom = { op: "force_save", stat: "agility", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], { state, actors: { self: "B", target: "B", attacker: "B" }, dice: scriptedDiceSource([4]), overlay: SEED_OVERLAY });
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "agility", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  // ── reaction-move half (NEW) — real resolve() pipeline, real pack entry ───────────

  function acrobaticsArena(bFlying: boolean): EncounterState {
    const s = arena(
      placedMech({ id: "A", pos: squareCell(10, 10), weapons: [PLAIN_WEAPON] }),
      placedMech({ id: "B", pos: squareCell(0, 0), over: { evasion: 20, pilotEffectIds: [ENTITY_ID] }, flying: bFlying }),
    );
    // `compileSelfRoutedMissReactionOffers`'s round-scoped reaction gate
    // (`toHitReactionRegistry.ts`) only fires during "acting" — mirrors
    // `resolve.selfRoutedMissReaction.test.ts`'s own `combat()` helper. Without this, the offer
    // silently never compiles (idle phase), and every test below would pass vacuously regardless
    // of whether the gate itself works.
    return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "A" })).state;
  }

  /** Override the round-scoped reaction ledger — used by the cap test below (mirrors
   * `resolve.selfRoutedMissReaction.test.ts`'s identically-named helper). */
  function withReactionUses(s: EncounterState, reactionUses: Record<string, Record<string, number>>): EncounterState {
    return { ...s, activation: { ...s.activation, reactionUses } };
  }

  const EFFECTS = (interactive: boolean): EffectsConfig => ({ overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, interactive });

  test("interactive + Flying + a MISS + nothing recorded — halts with a CONSENT needs_decision (who = the DEFENDER, an options offer, not the spatial prompt)", () => {
    const s = acrobaticsArena(true);
    const r = needsDecision(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r.who).toBe("B");
    expect(r.answerKind).toBe("options");
    expect(r.options).toEqual([
      { id: "use", label: "Use" },
      { id: "decline", label: "Decline" },
    ]);
    // Titled and worded by the clause's own name, never the raw id.
    expect(r.title).toBe("Acrobatics");
    expect(r.prompt).toBe("B may react to A's missed attack — use Acrobatics?");
    // Pin the offer-id shape itself against this entry test's own arena — `${targetId}#${attackerId}#${idx}:${deciderId}`
    // (`toHitReactionRegistry.ts`'s `compileSelfRoutedMissReactionOffers` doc). This one literal
    // is the point of this assertion; every OTHER test below threads `r.promptId`/`first.promptId`
    // instead of hardcoding it.
    expect(r.promptId).toBe("B#A#0:B");
  });

  test("accepting the consent offer raises a SECOND, spatial needs_decision — the two-prompt sequence this session's gate adds", () => {
    const s = acrobaticsArena(true);
    const first = needsDecision(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    const second = needsDecision(
      resolve({
        state: s,
        intent: ATTACK({ choices: { [first.promptId]: "use" } }),
        input: diceInputSource(scriptedDiceSource([1])),
        actorId: "atk",
        effects: EFFECTS(true),
      }),
    );
    expect(second.who).toBe("B");
    expect(second.promptId).toBe("move_toward:B");
    expect(second.answerKind).toBe("direction");
    expect(second.options).toEqual([]);
  });

  test("the answered re-submit (accept recorded + intent.reactionToward) completes — B flies 2 spaces toward the chosen cell (RAW distance) and spends the reaction", () => {
    const s = acrobaticsArena(true);
    const first = needsDecision(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    const answered = ATTACK({ choices: { [first.promptId]: "use" }, reactionToward: squareCell(2, 0) });
    const r = resolved(resolve({ state: s, intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    const moved = r.steps.find((x) => x.op === "forced_move");
    expect(moved).toEqual({ op: "forced_move", target: "B", from: squareCell(0, 0), to: squareCell(2, 0), distance: 2 });
    expect(r.reactionSpentBy).toEqual([{ combatantId: "B", name: "Acrobatics" }]);
  });

  test("declining costs nothing: no forced_move, no reaction spend, B's position unchanged after applying the resulting command", () => {
    const s = acrobaticsArena(true);
    // Positive witness first — the SAME arena's offer is genuinely live (a real needs_decision),
    // so the absence below is measured against a window that was actually open, not a dead one.
    const first = needsDecision(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    const r = resolved(
      resolve({
        state: s,
        intent: ATTACK({ choices: { [first.promptId]: "decline" } }),
        input: diceInputSource(scriptedDiceSource([1])),
        actorId: "atk",
        effects: EFFECTS(true),
      }),
    );
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
    expect(r.reactionSpentBy).toBeUndefined();
    const applied = unwrap(applyEncounter(s, r.command)).state;
    expect(applied.combatants.B!.pos).toEqual(squareCell(0, 0));
  });

  test("cap: B's reaction already spent this round withholds the offer entirely (no halt, no move, no spend) — paired against the SAME unspent arena, which DOES offer", () => {
    const s = acrobaticsArena(true);
    // Positive control: the unspent arena's offer is live (real regression proof for the shipped
    // defect — before this gate, nothing capped this reaction at all).
    const unspent = needsDecision(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    expect(unspent.who).toBe("B");

    const spent = withReactionUses(s, { B: { Acrobatics: 1 } });
    const r = resolved(resolve({ state: spent, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("replay determinism — resolving the SAME fully-answered (accept + direction) intent twice against a fresh arena yields byte-identical steps", () => {
    const first = needsDecision(
      resolve({ state: acrobaticsArena(true), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    const answered = ATTACK({ choices: { [first.promptId]: "use" }, reactionToward: squareCell(2, 0) });
    const r1 = resolved(resolve({ state: acrobaticsArena(true), intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    const r2 = resolved(resolve({ state: acrobaticsArena(true), intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r2.steps).toEqual(r1.steps);
  });

  test("non-interactive (the CLI/replay default) — the SAME Flying miss resolves as a CLEAN DECLINE: no forced_move step at all, no warning, no reaction spend", () => {
    const s = acrobaticsArena(true);
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(false) }));
    // Before this gate, the shipped clause auto-fired unconditionally off the on_miss production
    // bus, and a non-interactive resolution with `toward` unset landed a bogus
    // `forced_move {to: null, distance: 0}` plus a `move_self_toward_target` warning on EVERY
    // such miss (`granted-movement-allowances` Phase 2.3's honest no-op). `optional: true` now
    // routes the clause off that bus entirely, so a non-interactive resolution never reaches it —
    // there is no forced_move step, no warning, and no reaction spend, not even the null-move one.
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
    expect(r.warnings.some((w) => w.includes("move_self_toward_target"))).toBe(false);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("RAW-correctness proof: NOT Flying + a MISS — the reaction's own Flying gate correctly refuses to fire (no forced_move at all, no halt)", () => {
    const s = acrobaticsArena(false);
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
  });

  test("a HIT never fires the reaction (mutually exclusive with on_miss), even while Flying", () => {
    const s = arena(
      placedMech({ id: "A", pos: squareCell(10, 10), weapons: [PLAIN_WEAPON] }),
      placedMech({ id: "B", pos: squareCell(0, 0), over: { evasion: 0, pilotEffectIds: [ENTITY_ID] }, flying: true }),
    );
    // d20=15 -> total 17 >= 0 evasion -> HIT; damage d6=3.
    const r = resolved(resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: EFFECTS(true) }));
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
  });

  test("control: without the entity in the overlay, a Flying miss fires no reaction at all", () => {
    const s = arena(
      placedMech({ id: "A", pos: squareCell(10, 10), weapons: [PLAIN_WEAPON] }),
      placedMech({ id: "B", pos: squareCell(0, 0), over: { evasion: 20}, flying: true }),
    );
    const r = resolved(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: { overlay: SEED_OVERLAY, interactive: true } }),
    );
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
  });
});
