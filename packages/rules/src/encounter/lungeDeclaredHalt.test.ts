/**
 * The declared-phase spatial halt must reach a real client. `fireAttackDeclared`'s own
 * `fireTrigger` call (`resolve/attack.ts`) has to thread `toward`/`interactive` onto the fired
 * `FireContext` the way the on_hit/on_crit and on_miss sites do (`fireHitTriggers` /
 * `fireMissTriggers` in `resolve/attackTriggerFires.ts` — both thread
 * `intent.reactionToward` → `ctx.toward` and `effects?.interactive` → `ctx.interactive`). Without
 * that, a declared-phase `move_self_toward_target{toward:"chosen"}` clause on the ATTACKER (the
 * mover is `self` — `fireAttackDeclared`'s gather is entirely attacker-sourced, so
 * `ctx.actors.self` resolves to the attacker) can never raise the interactive direction halt
 * `interpretMoveSelfTowardTarget` (`interpret.ts`) is capable of: it falls through to the silent
 * `to: null` no-op even with a live interactive caller and a recorded `reactionToward` answer in
 * hand.
 *
 * This is the ATTACKER-mover case, not the DEFENDER-mover case `resolve.onMissToward.test.ts`
 * already proves (Ace's Acrobatics, on_miss, mover = target). Mirrors that file's structure.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved, type NeedsDecision } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

/** A synthetic declared-phase carrier on the ATTACKER: "before rolling, you may lunge up to 3
 * spaces toward a chosen direction" — the shape `t_hunter:1` needs once it is re-authored
 * (`toward:"target"` today; this fixture uses `toward:"chosen"` directly, testing the routing/halt
 * independent of the ray-clamp work). */
const FX_TEST_LUNGE: OverlayEntry = {
  id: "fx_test_declared_lunge",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", phase: "declared" },
      effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "chosen" }],
    },
  ],
};

const AUX_MELEE: WeaponProfile = {
  id: "mw_test_declared_lunge",
  name: "Test Lunge Blade",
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

/** A at (0,0) with the lunge talent + AUX_MELEE, B far away with evasion 20 (guarantees a miss
 * off a d20=1 draw, so the primary attack never consumes a damage roll). */
function buildArena(): EncounterState {
  return arena(
    mech({ id: "A", pos: squareCell(0, 0), weapons: [AUX_MELEE], over: { pilotEffectIds: [FX_TEST_LUNGE.id] } }),
    mech({ id: "B", pos: squareCell(10, 10), over: { evasion: 20} }),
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
  overlay: { ...SEED_OVERLAY, [FX_TEST_LUNGE.id]: FX_TEST_LUNGE },
  interactive,
});

describe("declared-phase spatial halt (granted-movement-allowances Phase 1.1) — the ATTACKER-mover carrier vector", () => {
  test("interactive + no recorded reactionToward — halts with a SPATIAL needs_decision, who = the ATTACKER (not the target)", () => {
    const s = buildArena();
    const r = needsDecision(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    expect(r.who).toBe("A");
    expect(r.promptId).toBe("move_toward:A");
    expect(r.answerKind).toBe("direction");
    expect(r.options).toEqual([]);
  });

  test("the answered re-submit (intent.reactionToward, a NEARER cell than the authored dist:3) lands the attacker exactly there", () => {
    const s = buildArena();
    // (1,0) is 1 space from A's (0,0) origin — nearer than the authored dist:3, so this also
    // proves the walk isn't silently using the authored distance instead of the answered cell.
    const nearerCell = squareCell(1, 0);
    const answered = ATTACK({ reactionToward: nearerCell });
    const r = resolved(
      resolve({ state: s, intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    const moved = r.steps.find((x) => x.op === "forced_move" && x.target === "A");
    // `distance` (travelled, not authored) is 1 here, matching `nearerCell` — pinning the authored
    // `3` instead would not discriminate on the very field this test exists to prove.
    expect(moved).toEqual({ op: "forced_move", target: "A", from: squareCell(0, 0), to: nearerCell, distance: 1 });
  });
});
