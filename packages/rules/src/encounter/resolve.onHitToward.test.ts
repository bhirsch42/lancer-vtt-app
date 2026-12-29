/**
 * `on_hit`/`on_crit` **spatial** decision round-trip — mirrors `resolve.onMissToward.test.ts`'s
 * on_miss carrier vector exactly, but proves the SAME
 * `move_self_toward_target{toward:"chosen"}` halt/resume works off the on_hit/on_crit fire
 * point too. Were `resolveSingleTarget`'s on_hit/on_crit `fireCtx` to thread neither
 * `toward` nor `interactive` (as only the on_miss `fireCtx` once did), an on_hit-fired push/reposition
 * atom wanting an attacker-chosen direction would silently no-op (a null-position `forced_move`)
 * instead of halting for an answer. The fixture fires off the ATTACKER's own frozen pilot effect
 * on a HIT (mirrors a Hunter's-Lunge-shaped on-hit reposition, `who: "self"` = the handler's
 * owner = the attacker — `fireTrigger`'s `ctx.actors.self = h.source`), so the unanswered halt's
 * `who` is the attacker, not the target.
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

/** The attacker-owned pilot-effect fixture: on a HIT, fly toward a chosen cell (self = attacker). */
const FX_TEST_ONHIT_REPOSITION: OverlayEntry = {
  id: "fx_test_onhit_reposition",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      effect: [{ op: "move_self_toward_target", dist: 3, who: "self", toward: "chosen" }],
    },
  ],
};

const PLAIN_WEAPON: WeaponProfile = {
  id: "mw_plain_onhit_toward",
  name: "Rifle",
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

/** A hit vs B's evasion 0 (d20=15, total 17 hits). */
const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: PLAIN_WEAPON.id,
  accuracy: 0,
  ...over,
});

const EFFECTS = (interactive: boolean): EffectsConfig => ({
  overlay: { ...SEED_OVERLAY, [FX_TEST_ONHIT_REPOSITION.id]: FX_TEST_ONHIT_REPOSITION },
  interactive,
});

function buildArena(): EncounterState {
  return arena(
    mech({ id: "A", pos: squareCell(0, 0), weapons: [PLAIN_WEAPON], over: { pilotEffectIds: [FX_TEST_ONHIT_REPOSITION.id] } }),
    mech({ id: "B", pos: squareCell(10, 10), over: { evasion: 0} }),
  );
}

describe("on_hit spatial decision (ll0-dsl-primitives-6 gap b3) — attacker reposition carrier vector", () => {
  test("interactive + no recorded reactionToward — halts with a SPATIAL needs_decision (who = the ATTACKER)", () => {
    const s = buildArena();
    const r = needsDecision(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: EFFECTS(true) }),
    );
    expect(r.who).toBe("A");
    expect(r.promptId).toBe("move_toward:A");
    expect(r.answerKind).toBe("direction");
    expect(r.options).toEqual([]);
  });

  test("non-interactive (the CLI/replay default) — the SAME hit resolves with the pre-existing silent no-op, never halts", () => {
    const s = buildArena();
    const r = resolved(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: EFFECTS(false) }),
    );
    const moved = r.steps.find((x) => x.op === "forced_move");
    // `to: null` ⇒ travelled distance 0, not the authored `dist:3`.
    expect(moved).toEqual({ op: "forced_move", target: "A", from: squareCell(0, 0), to: null, distance: 0 });
    expect(r.warnings.some((w) => w.includes("move_self_toward_target"))).toBe(true);
  });

  test("the answered re-submit (intent.reactionToward) lands in ctx.toward and completes — A flies toward the recorded cell", () => {
    const s = buildArena();
    const answered = ATTACK({ reactionToward: squareCell(3, 0) });
    const r = resolved(
      resolve({ state: s, intent: answered, input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "atk", effects: EFFECTS(true) }),
    );
    const moved = r.steps.find((x) => x.op === "forced_move");
    // Straight line from (0,0) toward (3,0), dist 3, nothing in the way — lands exactly on it.
    expect(moved).toEqual({ op: "forced_move", target: "A", from: squareCell(0, 0), to: squareCell(3, 0), distance: 3 });
  });

  test("a MISS never fires the on_hit reposition (mutually exclusive with on_hit, same as every other on_hit fixture)", () => {
    const s = arena(
      mech({ id: "A", pos: squareCell(0, 0), weapons: [PLAIN_WEAPON], over: { pilotEffectIds: [FX_TEST_ONHIT_REPOSITION.id] } }),
      mech({ id: "B", pos: squareCell(10, 10), over: { evasion: 20} }),
    );
    // d20=1 → total 3 < 20 evasion → MISS.
    const r = resolved(
      resolve({ state: s, intent: ATTACK(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: EFFECTS(true) }),
    );
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
  });
});
