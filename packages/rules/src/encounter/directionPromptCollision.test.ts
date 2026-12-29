/**
 * The single-slot `RequestAttack.reactionToward`
 * collision. `reactionToward` is ONE scalar {@link import("@lancer-vtt/domain").Cell} per intent,
 * but a single `resolve()` call can raise (across two separate round-trips) and then, on the
 * ANSWERED pass, silently satisfy TWO independent `"chosen"`-direction movers with DIFFERENT
 * movers — the declared-phase self-lunge (mover = the ATTACKER, `lungeDeclaredHalt.test.ts`) and
 * the on_miss reposition (mover = the TARGET, `resolve.onMissToward.test.ts`'s Ace vector) — when
 * BOTH clauses are authored on the two combatants in a single attack.
 *
 * Concretely: A carries a declared-phase self-lunge; B carries an Ace-style on_miss reaction. A
 * attacks, halts for ITS OWN direction (the FIRST prompt raised — `fireAttackDeclared` always
 * fires before the to-hit roll, so this ordering is deterministic). The controller answers with a
 * cell for A's lunge. On the re-submit, A's clause consumes `intent.reactionToward` correctly and
 * moves — but the SAME field independently reaches the on_miss fire site
 * (`resolve/attackTriggerFires.ts`'s `...(intent.reactionToward !== undefined ? { toward: … } : {})` spread, present
 * at every fire point), so if the attack then MISSES, B's Ace-style clause ALSO sees `ctx.toward`
 * already defined and — pre-guard — silently walks B toward A's lunge cell too. Nobody ever asked
 * B's controller anything.
 *
 * **The guard** (`interpret.ts`'s `interpretMoveSelfTowardTarget`/`interpretForcedMove`): the
 * FIRST `"chosen"`-mode consumer in a `resolve()` pass to read a defined `ctx.toward` stamps
 * {@link import("./effects/resolutionLedger").ResolutionLedger.answeredDirectionPromptId} with
 * ITS OWN promptId. A LATER consumer in the SAME pass, for a DIFFERENT
 * promptId, checks that stamp first: if it's already set to someone else's promptId, the answer
 * is not legitimately this mover's — refuse the silent reuse (record an honest `to: null` no-op +
 * a loud warning, exactly {@link import("./effects/interpret").interpretMoveSelfTowardTarget}'s
 * existing "no answer" no-op shape) rather than moving the second mover to a cell nobody chose for
 * it. The ledger keeps the FIRST (genuinely-answered) promptId — never overwritten by the refused
 * second attempt — so `Resolved.answeredDirectionPromptId` still correctly names which decision
 * this pass actually answered.
 *
 * **Why "refuse," not "re-halt the second mover":** re-raising a fresh `needs_decision` for B
 * would just ask the SAME single-slot `reactionToward` field for a THIRD answer — and on that
 * third `resolve()` call, A's declared-phase clause (still the FIRST consumer, ledger fresh each
 * call) would consume THAT answer instead, moving A to the cell meant for B. Two consumers can't
 * be serviced by one wire slot without widening the transport (deferred) — the guard's job is
 * only to stop the SILENT wrong move, not to
 * complete the round-trip correctly.
 *
 * **The positive control** (the hollow-absence trap): a `to: null` assertion on B proves nothing
 * if B's on_miss reaction machinery was never live to begin with. The "no collision" describe
 * block below uses the IDENTICAL arena/fixtures with A's lunge clause simply omitted — B's own
 * `reactionToward` answer, with nothing else contending for the slot, DOES move B exactly where
 * asked. That's the same live reaction path `resolve.onMissToward.test.ts` already proves; this
 * file re-derives it locally so the collision test's negative reads against a control built from
 * the SAME setup, not a different file's fixture.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved, type NeedsDecision } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";
import { moveTowardPromptId } from "./effects/interpret";

const GM = "gm";

/** The ATTACKER-mover declared-phase self-lunge (`lungeDeclaredHalt.test.ts`'s fixture). */
const FX_LUNGE: OverlayEntry = {
  id: "fx_test_collision_lunge",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", phase: "declared" },
      effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "chosen" }],
    },
  ],
};

/** The DEFENDER-mover on_miss reaction (`resolve.onMissToward.test.ts`'s Ace-style fixture). */
const FX_ACE: OverlayEntry = {
  id: "fx_test_collision_ace",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: false },
      effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "chosen" }],
    },
  ],
};

const AUX_MELEE: WeaponProfile = {
  id: "mw_test_collision_lunge",
  name: "Test Collision Blade",
  type: "Melee",
  mount: "Auxiliary",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

type PlacedMechArgs = {
  id: string;
  pos: Combatant["pos"];
  over?: Partial<Combatant["base"]>;
  weapons?: WeaponProfile[];
};

function mech(args: PlacedMechArgs): Combatant {
  const { id, pos, over = {}, weapons = [] } = args;
  return {
    id,
    kind: "mech",
    name: id,
    pos,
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

function needsDecision(r: ReturnType<typeof resolve>): NeedsDecision {
  if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
  return r;
}

/** A at (0,0) with the lunge talent, B at (10,10) with evasion 20 (d20=1 guarantees a MISS, so
 * on_miss always fires) and the Ace-style reaction. */
function collisionArena(): EncounterState {
  return arena(
    mech({ id: "A", pos: squareCell(0, 0), weapons: [AUX_MELEE], over: { pilotEffectIds: [FX_LUNGE.id] } }),
    mech({ id: "B", pos: squareCell(10, 10), over: { evasion: 20, pilotEffectIds: [FX_ACE.id] } }),
  );
}

/** IDENTICAL to `collisionArena` except A carries no lunge clause — B's own answer is the ONLY
 * thing contending for the slot (the positive control). */
function noCollisionArena(): EncounterState {
  return arena(
    mech({ id: "A", pos: squareCell(0, 0), weapons: [AUX_MELEE] }),
    mech({ id: "B", pos: squareCell(10, 10), over: { evasion: 20, pilotEffectIds: [FX_ACE.id] } }),
  );
}

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: AUX_MELEE.id,
  accuracy: 0,
  ...over,
});

const EFFECTS = (interactive: boolean): EffectsConfig => ({
  overlay: { ...SEED_OVERLAY, [FX_LUNGE.id]: FX_LUNGE, [FX_ACE.id]: FX_ACE },
  interactive,
});

describe("D4 single-slot reactionToward collision — two chosen-direction movers, one resolve() pass", () => {
  test("setup sanity: the FIRST prompt raised is the ATTACKER's declared-phase lunge (fireAttackDeclared always precedes the to-hit roll)", () => {
    const r = needsDecision(
      resolve({ state: collisionArena(), intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    expect(r.who).toBe("A");
    expect(r.promptId).toBe(moveTowardPromptId("A"));
    expect(r.answerKind).toBe("direction");
  });

  test("GUARD: the answered re-submit moves A to the answered cell, but REFUSES to silently reuse it for B's unrelated on_miss reaction — B does not move, and a warning names the refusal", () => {
    const lungeCell = squareCell(1, 0);
    const answered = ATTACK({ reactionToward: lungeCell });
    const r = resolved(
      resolve({ state: collisionArena(), intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    const movedA = r.steps.find((x) => x.op === "forced_move" && x.target === "A");
    const movedB = r.steps.find((x) => x.op === "forced_move" && x.target === "B");
    // A's own genuinely-answered lunge lands correctly. `lungeCell` is 1 space from A's start —
    // NEARER than the authored `dist:3` — so `distance` (travelled, not authored) is 1.
    expect(movedA).toEqual({ op: "forced_move", target: "A", from: squareCell(0, 0), to: lungeCell, distance: 1 });
    // B never moves — the collision is refused, not silently satisfied off A's answer. `to: null`
    // ⇒ travelled distance 0, not the authored `dist:3`.
    expect(movedB).toEqual({ op: "forced_move", target: "B", from: squareCell(10, 10), to: null, distance: 0 });
    expect(r.warnings.some((w) => /refus/i.test(w) || /collision/i.test(w))).toBe(true);
    // The ledger keeps the decision that was ACTUALLY answered (A's), not clobbered by B's
    // refused reuse attempt.
    expect(r.answeredDirectionPromptId).toBe(moveTowardPromptId("A"));
  });

  test("POSITIVE CONTROL — same setup minus A's lunge clause: B's OWN genuine reactionToward answer DOES move it (the on_miss reaction machinery is alive; the guard test's `to: null` isn't just dead machinery)", () => {
    const bCell = squareCell(13, 10);
    const answered = ATTACK({ reactionToward: bCell });
    const r = resolved(
      resolve({ state: noCollisionArena(), intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    const movedB = r.steps.find((x) => x.op === "forced_move" && x.target === "B");
    expect(movedB).toEqual({ op: "forced_move", target: "B", from: squareCell(10, 10), to: bCell, distance: 3 });
    expect(r.answeredDirectionPromptId).toBe(moveTowardPromptId("B"));
  });
});
