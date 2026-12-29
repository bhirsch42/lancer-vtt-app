/**
 * The miss-side Valiant Aid reroll, driven
 * end-to-end through `resolve()`, mirroring `resolve.toHitReaction.test.ts`'s shape (Phase
 * 1's own resolve-level proof for the SAME window). Proves:
 *   - the TWO-prompt halt chain: the Exemplar's offer halts first (`who` = the
 *     Exemplar), then — once recorded "use" — the ally's own reroll offer halts SECOND
 *     (`who` = the attacker, an ordinary same-actor prompt);
 *   - the reroll is **applied in place**: the already-pushed `to_hit` step's
 *     `d20`/`total`/`result` reflect the SECOND draw, not the first, and the rest of the
 *     resolution (damage rolling, on-hit dispatch) proceeds on the BOUND result;
 *   - **the double-fire guard**: a miss that rerolls into a
 *     hit fires the HIT path only — a fixture NON-OPTIONAL on-miss clause (unrelated to
 *     Valiant Aid, attacker-owned, mirrors a RAW "consolation" on-miss rider) must NOT fire
 *     for the discarded first (missed) result, proven against a live control where the SAME
 *     clause DOES fire on an ordinary (non-rerolled) miss — so the negative isn't a false
 *     green off an inert fixture;
 *   - the reaction is spent on the Exemplar's ACCEPT, not the ally's answer (the
 *     spend-on-accept semantic, pinned again at this integration layer);
 *   - undo reverses the whole batch (the spent reaction + whatever the bound result applied)
 *     in one step.
 *
 * Fixture overlay (see `toHitReactionRegistry.test.ts`'s header note): this is NOT the real
 * `t_exemplar:1` Exemplar's Mark entry — a later pack-half session owns authoring that + its
 * entry test + the `carrierVectorReach.pin.test.ts` fire-site entry that actually proves the
 * real content reaches this window. A green run here is atom-function, not reachability.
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
import { resolve, diceInputSource, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const EXEMPLAR_MARK_STATUS = "Exemplar's Mark";
const KINETIC_WEAPON_ID = "w_kinetic";

/** The synthetic stand-in for the not-yet-authored Exemplar's Mark clause. */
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

/**
 * A fixture NON-OPTIONAL, attacker-owned on-miss clause — deliberately UNRELATED to Valiant
 * Aid (a homebrew "consolation" rider: 9 Energy on a miss), living on the ATTACKER's own
 * weapon so the production on_miss trigger bus (`resolve/attackTriggerFires.ts`) gathers + auto-fires it
 * whenever `!isHit` at that point, exactly like any other authored on-miss content. This is
 * the double-fire guard's probe: it must fire on an ORDINARY miss (the control) but NOT when
 * Valiant Aid rerolls that same miss into a hit (the guarded case).
 */
const ON_MISS_CONSOLATION_ENTRY: OverlayEntry = {
  id: KINETIC_WEAPON_ID,
  effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: false }, effect: [{ op: "extra_damage", amount: 9, dtype: "energy" }] }],
};

const OVERLAY = { ...SEED_OVERLAY, [EXEMPLAR_MARK_STATUS]: EXEMPLAR_MARK_ENTRY, [KINETIC_WEAPON_ID]: ON_MISS_CONSOLATION_ENTRY };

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
  opts: {
    x?: number;
    y?: number;
    kind?: Combatant["kind"];
    base?: Partial<Combatant["base"]>;
    statuses?: Combatant["statuses"];
    weapons?: WeaponProfile[];
  } = {},
): Combatant {
  const { x, y, kind = "mech", base = {}, statuses = [], weapons = [KINETIC_2D6] } = opts;
  return {
    id,
    kind,
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc", ...base },
    current: { hp: 20, heat: 0 },
    statuses,
    ...(x !== undefined && y !== undefined ? { pos: squareCell(x, y) } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function combat(activeId: string, ...cs: Combatant[]): EncounterState {
  const s = arena(...cs);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: activeId })).state;
}

/**
 * A(attacker/ally, 4,0) attacks E(enemy/npc, 10,0, evasion 15 — high enough that the FIRST
 * d20 misses but a REROLLED higher d20 hits); X(the Exemplar, 0,0) is A's ally and applied
 * E's mark.
 */
function scene(): EncounterState {
  return combat(
    "A",
    unit("A", { x: 4, y: 0 }),
    unit("E", { x: 10, y: 0, kind: "npc", base: { allegiance: "npc", evasion: 15 }, statuses: [{ name: EXEMPLAR_MARK_STATUS, expiry: { kind: "until_removed" }, source: "X" }] }),
    unit("X", { x: 0, y: 0 }),
  );
}

function attackIntent(attacker: string, target: string, over: Partial<RequestAttack> = {}): RequestAttack {
  return { type: "request_attack", attacker, target: { kind: "unit", id: target }, accuracy: 0, ...over };
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function dmgSteps(r: Resolved): DamageStep[] {
  return r.steps.filter((s): s is DamageStep => s.op === "damage");
}

function toHitStep(r: Resolved): ToHitStep {
  return r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
}

type HitArgs = { state: EncounterState; choices: Record<string, string>; dice?: readonly number[]; interactive?: boolean };

/** d20=5 misses (evasion 15); a scripted reroll of 16 hits. Damage dice (3,4) only consumed on the FINAL hit. */
const MISS_THEN_HIT_DRAWS = [5, 16, 3, 4] as const;
/** d20=5 misses, and (absent a reroll) stays a miss — no damage dice consumed. */
const PLAIN_MISS_DRAWS = [5] as const;

function attack(args: HitArgs) {
  const { state, choices, dice, interactive } = args;
  return resolve({
    state,
    intent: attackIntent("A", "E", { choices }),
    input: diceInputSource(scriptedDiceSource([...(dice ?? MISS_THEN_HIT_DRAWS)])),
    effects: { interactive: interactive === true, overlay: OVERLAY },
  });
}

describe("resolve() — Valiant Aid's bound to-hit reroll (D4/D6/D7)", () => {
  test("interactive + unanswered: halts on the EXEMPLAR's prompt first (D7's first prompt)", () => {
    const r = attack({ state: scene(), choices: {}, interactive: true });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("X");
  });

  test("Exemplar recorded 'use': halts SECOND on the ALLY's own reroll prompt (an ordinary same-actor prompt)", () => {
    const state = scene();
    const first = attack({ state, choices: {}, interactive: true });
    if (first.kind !== "needs_decision") throw new Error("expected needs_decision");
    const r = attack({ state, choices: { [first.promptId]: "use" }, interactive: true });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("A");
    expect(r.promptId).not.toBe(first.promptId);
  });

  test("both accept: the reroll is APPLIED IN PLACE — the to_hit step's d20/total/result reflect the SECOND draw, the resolution proceeds as a HIT, and the double-fire guard holds (the unrelated on-miss consolation rider does NOT fire)", () => {
    const state = scene();
    const first = attack({ state, choices: {}, interactive: true });
    if (first.kind !== "needs_decision") throw new Error("expected needs_decision");
    const second = attack({ state, choices: { [first.promptId]: "use" }, interactive: true });
    if (second.kind !== "needs_decision") throw new Error("expected needs_decision");

    const r = resolved(attack({ state, choices: { [first.promptId]: "use", [second.promptId]: "use" } }));
    const toHit = toHitStep(r);
    expect(toHit.d20).toBe(16); // the BOUND reroll, not the discarded first draw (5).
    expect(toHit.total).toBe(16); // bonus 0, no accuracy — total is just the d20.
    expect(toHit.result).toBe("hit");

    const steps = dmgSteps(r);
    expect(steps).toHaveLength(1); // ONLY the attacker's own 2d6 hit damage —
    expect(steps[0]).toEqual({ op: "damage", dtype: "kinetic", dice: [3, 4], sides: 6, bonus: 0, preMitigation: 7, ap: false, armor: 0, resisted: false, final: 7, crit: false, target: "E", source: { kind: "weapon", name: "Kinetic 2d6", id: "w_kinetic" } });
    // the double-fire guard: the unrelated 9-Energy on-miss consolation rider did NOT fire —
    // if it had, a second damage step (dtype "energy") would be present here.
    expect(steps.some((s) => s.dtype === "energy")).toBe(false);

    expect(r.reactionSpentBy).toEqual([{ combatantId: "X", name: "valiant_aid" }]);
  });

  test("CONTROL — the SAME on-miss consolation rider DOES fire on an ORDINARY (non-rerolled) miss, proving the guard above is a real double-fire prevention, not a false green off an inert fixture", () => {
    const state = scene();
    // No mark answer recorded at all (non-interactive default: Valiant Aid's Exemplar offer
    // defaults to decline) — the attack simply misses and stays missed.
    const r = resolved(attack({ state, choices: {}, dice: PLAIN_MISS_DRAWS }));
    const toHit = toHitStep(r);
    expect(toHit.result).toBe("miss");
    const steps = dmgSteps(r);
    expect(steps).toHaveLength(1); // the consolation rider's own 9 Energy — no primary weapon damage on a miss.
    expect(steps[0]).toEqual({ op: "damage", dtype: "energy", dice: [], bonus: 9, preMitigation: 9, ap: false, armor: 0, resisted: false, final: 9, crit: false, target: "E" });
  });

  test("Exemplar accepts, ally DECLINES: the reaction is still spent (D7's spend-on-accept semantic) but the miss stands — no reroll, no primary damage, the on-miss rider still fires normally", () => {
    const state = scene();
    const first = attack({ state, choices: {}, interactive: true });
    if (first.kind !== "needs_decision") throw new Error("expected needs_decision");
    const second = attack({ state, choices: { [first.promptId]: "use" }, interactive: true });
    if (second.kind !== "needs_decision") throw new Error("expected needs_decision");

    const r = resolved(
      attack({ state, choices: { [first.promptId]: "use", [second.promptId]: "decline" }, dice: PLAIN_MISS_DRAWS }),
    );
    expect(toHitStep(r).result).toBe("miss");
    expect(r.reactionSpentBy).toEqual([{ combatantId: "X", name: "valiant_aid" }]); // spent despite the decline.
    const steps = dmgSteps(r);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.dtype).toBe("energy"); // the miss stood — the ordinary on-miss rider still fires.
  });

  test("undo reverses the WHOLE thing (the bound hit's damage + the spent reaction) in ONE step", () => {
    const state = scene();
    const first = attack({ state, choices: {}, interactive: true });
    if (first.kind !== "needs_decision") throw new Error("expected needs_decision");
    const second = attack({ state, choices: { [first.promptId]: "use" }, interactive: true });
    if (second.kind !== "needs_decision") throw new Error("expected needs_decision");
    const r = resolved(attack({ state, choices: { [first.promptId]: "use", [second.promptId]: "use" } }));
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.E!.current.hp).toBe(20 - 7);
    const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
    expect(undone).toEqual(state);
  });
});

// ── The on_miss double-fire regression pin. The REAL `t_exemplar:1` clause ships `effect: []`
// (the whole Valiant Aid consequence rides `ToHitReactionOutcome.reroll`, a bare signal
// `compileValiantAidOffers` never runs `interpretEffect` over) — so a pin that mirrors it
// byte-for-byte has NOTHING to observe: dropping `resolve/attackTriggerFires.ts`'s on_miss
// `.filter((h) => h.effect.optional !== true)` does not redden anything for that exact clause,
// real or fixture, because there is no atom to double-apply. Measured directly: removing all
// three "attack"-family production filters and re-running `bun test packages/rules` failed
// EXACTLY the turret's on_hit REGRESSION case (`resolve.toHitReaction.test.ts`) — zero
// on_miss-side or on_attack_declared-side failures. So the pin below asserts the GENERAL
// mechanism instead, using an "orphaned" optional on-miss STATUS clause
// (`gatherStatusHandlers(state, target.id, overlay)` is the EXACT line Valiant Aid's own gather
// rides) with a non-empty, OBSERVABLE effect standing in for "any future optional on-miss status
// clause with real content" — Valiant Aid's own real clause included, the day it (or a sibling)
// ever grows a non-empty `effect`. It has no `source`, so `compileValiantAidOffers`'s own "no
// source, no offer" gate guarantees the ONLY path that could ever apply this clause's effect is
// the production on_miss dispatch itself — isolating exactly the mechanism under test. Verified
// non-tautological: deleting the on_miss filter turns this RED (`expect(steps).toHaveLength(0)`
// → `1`, `extra_damage` 11 explosive appears unprompted); restoring it turns it back GREEN.
const ORPHAN_OPTIONAL_ON_MISS_ID = "Test Orphan Optional On-Miss Rider";
/**
 * An `optional: true`, `on: "attack"`, `match: { hit: false }` status clause — the SAME shape
 * as the real Exemplar's Mark clause, except this one carries a non-empty `effect` so a
 * double-fire is actually observable. Deliberately has no `source` on the `StatusInstance`
 * that carries it (see `scene` below), so `compileValiantAidOffers` never offers it as a
 * reaction — it is reachable ONLY through the production on_miss dispatch's own gather.
 */
const ORPHAN_OPTIONAL_ON_MISS_ENTRY: OverlayEntry = {
  id: ORPHAN_OPTIONAL_ON_MISS_ID,
  effects: [
    {
      kind: "triggered",
      on: "attack",
      optional: true,
      name: "orphan_optional_on_miss",
      match: { family: "attack", hit: false },
      effect: [{ op: "extra_damage", amount: 11, dtype: "explosive" }],
    },
  ],
};
const OVERLAY_WITH_ORPHAN = { ...SEED_OVERLAY, [ORPHAN_OPTIONAL_ON_MISS_ID]: ORPHAN_OPTIONAL_ON_MISS_ENTRY };

/** A(attacker, 4,0) attacks E(target, 10,0, evasion 15 so d20=5 misses cleanly); E carries the
 * orphaned optional on-miss clause with NO `source` — nobody to route a reaction offer to. */
function orphanScene(): EncounterState {
  return combat(
    "A",
    unit("A", { x: 4, y: 0 }),
    unit("E", { x: 10, y: 0, kind: "npc", base: { allegiance: "npc", evasion: 15 }, statuses: [{ name: ORPHAN_OPTIONAL_ON_MISS_ID, expiry: { kind: "until_removed" } }] }),
  );
}

describe("resolve() — the on_miss production dispatch excludes `optional: true` status clauses (the STRUCTURAL sibling of the turret's on_hit REGRESSION case, for the vector Valiant Aid rides)", () => {
  test("REGRESSION — an orphaned optional on-miss status clause (non-empty effect, no `source` so no reaction can ever claim it) does NOT auto-fire through resolve/attackTriggerFires.ts's production on_miss bus", () => {
    const r = resolved(
      resolve({
        state: orphanScene(),
        intent: attackIntent("A", "E"),
        input: diceInputSource(scriptedDiceSource([...PLAIN_MISS_DRAWS])),
        effects: { interactive: false, overlay: OVERLAY_WITH_ORPHAN },
      }),
    );
    expect(toHitStep(r).result).toBe("miss");
    const steps = dmgSteps(r);
    expect(steps).toHaveLength(0); // no primary damage (a miss) AND no spurious "orphan_optional_on_miss" rider.
    expect(r.reactionSpentBy).toBeUndefined();
  });
});

// ── The reroll ALSO redraws the accuracy/difficulty pool, not just the base d20 — "redraw the
// faces, keep the count." Every test above uses `accuracy: 0` (no pool at all), so none of them
// can tell a reused `accuracyMod` apart from a redrawn pool — these do.

/** E carries the mark AND (deliberately) nothing else — the +accuracy comes from the
 * intent itself (`RequestAttack.accuracy`), the simplest live source of net accuracy, so
 * `netAcc` is exactly `intent.accuracy` with no other contributions to account for.
 * Evasion 18 (NOT 20): a hit here (total >= 18) can land BELOW the total >= 20 crit
 * threshold, so the reroll's hit stays an ordinary hit — a crit would double the weapon's
 * damage dice (crit's own "roll double, keep the better half"), which is a different fact
 * this test isn't about. */
function sceneWithAccuracy(): EncounterState {
  return combat(
    "A",
    unit("A", { x: 4, y: 0 }),
    unit("E", { x: 10, y: 0, kind: "npc", base: { allegiance: "npc", evasion: 18 }, statuses: [{ name: EXEMPLAR_MARK_STATUS, expiry: { kind: "until_removed" }, source: "X" }] }),
    unit("X", { x: 0, y: 0 }),
  );
}

/**
 * netAcc = 2 (from `intent.accuracy`) → TWO accuracy d6 are drawn each time (`|2|`), the
 * single highest kept — a count large enough that "same count, new faces" is unambiguous
 * (not confusable with "at least one die"). Draw order per `rollD20`: `[d20, accD6, accD6]`.
 * Original: d20=5, acc=[2,1] (kept 2, mod +2) → total 7, miss (evasion 18).
 * Reroll:   d20=14, acc=[4,3] (kept 4, mod +4) → total 18, hit, NOT a crit (evasion 18,
 * total < 20) — a DIFFERENT accuracy face (2 → 4) than the original, proving a genuine
 * redraw, with the SAME count (two dice, both times) proving the allowance isn't
 * re-derived or re-spent. The final two draws (3, 4) are the attacker's default weapon's
 * 2d6 damage, consumed only on the FINAL hit.
 */
const ACC_MISS_THEN_HIT_DRAWS = [5, 2, 1, 14, 4, 3, 3, 4] as const;

function attackAcc(args: HitArgs) {
  const { state, choices, dice, interactive } = args;
  return resolve({
    state,
    intent: attackIntent("A", "E", { choices, accuracy: 2 }),
    input: diceInputSource(scriptedDiceSource([...(dice ?? ACC_MISS_THEN_HIT_DRAWS)])),
    effects: { interactive: interactive === true, overlay: OVERLAY },
  });
}

describe("resolve() — the reroll ALSO redraws the accuracy/difficulty pool (D6, corrected 2026-07-25 — 'redraw the faces, keep the count')", () => {
  test("the accuracy face is genuinely REDRAWN (a different value than the original) and the COUNT stays the same (2 d6 both times) — toHit.accuracy binds the NEW draw", () => {
    const state = sceneWithAccuracy();
    const first = attackAcc({ state, choices: {}, interactive: true });
    if (first.kind !== "needs_decision") throw new Error("expected needs_decision");
    const second = attackAcc({ state, choices: { [first.promptId]: "use" }, interactive: true });
    if (second.kind !== "needs_decision") throw new Error("expected needs_decision");

    const r = resolved(attackAcc({ state, choices: { [first.promptId]: "use", [second.promptId]: "use" } }));
    const toHit = toHitStep(r);
    expect(toHit.d20).toBe(14); // the bound reroll's base face.
    // The REDRAWN accuracy modifier (kept-highest of the reroll's OWN [4,3] pair = 4), not
    // the original's (kept-highest of [2,1] = 2). Under a reused `accuracyMod` this would read
    // 2 and `total` would be 16 — still a MISS (evasion 18) despite the ally having
    // "successfully" rerolled.
    expect(toHit.accuracy).toBe(4);
    expect(toHit.total).toBe(18);
    expect(toHit.result).toBe("hit");
  });

  test("the Exemplar declining still leaves the original accuracy face bound (no reroll happened at all)", () => {
    const state = sceneWithAccuracy();
    const first = attackAcc({ state, choices: {}, interactive: true });
    if (first.kind !== "needs_decision") throw new Error("expected needs_decision");
    const r = resolved(attackAcc({ state, choices: { [first.promptId]: "decline" }, dice: [5, 2, 1] }));
    const toHit = toHitStep(r);
    expect(toHit.d20).toBe(5);
    expect(toHit.accuracy).toBe(2); // the ORIGINAL accuracy face — untouched, no reroll ever ran.
    expect(toHit.result).toBe("miss");
  });
});

// ── The advantage case (`grant_attack_advantage`) — "reroll the attack" redraws the WHOLE
// rolled expression, so an advantaged reroll draws TWO base
// d20s again (keep-highest) and updates `advantageDrop`, applied with the identical
// "redraw the faces, keep the count" reasoning as the accuracy pool above.

/** Unconditional attacker-side advantage (`grant_attack_advantage`) — no `confer`, so this
 * status applies only to ITS OWN carrier's attack (carrier-only, the schema default). */
const ADVANTAGE_STATUS = "Test Valiant Advantage";
const ADVANTAGE_ENTRY: OverlayEntry = {
  id: ADVANTAGE_STATUS,
  effects: [{ kind: "replacement", name: "Test Advantage", on: "roll", roll: "attack", instead: { op: "advantage" } }],
};
const OVERLAY_WITH_ADVANTAGE = { ...OVERLAY, [ADVANTAGE_STATUS]: ADVANTAGE_ENTRY };

/** A carries the unconditional advantage status; E carries the mark. */
function sceneWithAdvantage(): EncounterState {
  return combat(
    "A",
    unit("A", { x: 4, y: 0, statuses: [{ name: ADVANTAGE_STATUS, expiry: { kind: "until_removed" } }] }),
    unit("E", { x: 10, y: 0, kind: "npc", base: { allegiance: "npc", evasion: 15 }, statuses: [{ name: EXEMPLAR_MARK_STATUS, expiry: { kind: "until_removed" }, source: "X" }] }),
    unit("X", { x: 0, y: 0 }),
  );
}

/**
 * With advantage, EVERY `rollD20` call draws TWO base d20s and keeps the higher.
 * Original: [9, 5] → kept 9 (advantageDrop 5) → total 9, miss (evasion 15).
 * Reroll:   [12, 18] → kept 18 (advantageDrop 12) → total 18, hit (evasion 15) — a
 * DIFFERENT kept face AND a different dropped face than the original, proving the reroll
 * redrew BOTH base d20s, not just one.
 */
const ADV_MISS_THEN_HIT_DRAWS = [9, 5, 12, 18, 3, 4] as const;

function attackAdv(args: HitArgs) {
  const { state, choices, dice, interactive } = args;
  return resolve({
    state,
    intent: attackIntent("A", "E", { choices }),
    input: diceInputSource(scriptedDiceSource([...(dice ?? ADV_MISS_THEN_HIT_DRAWS)])),
    effects: { interactive: interactive === true, overlay: OVERLAY_WITH_ADVANTAGE },
  });
}

describe("resolve() — an ADVANTAGED reroll draws TWO base d20s again (keep-highest), updating advantageDrop (the tracker's own explicit call, applied consistently with D6)", () => {
  test("both accept: the reroll redraws BOTH base d20s — a new kept face AND a new advantageDrop", () => {
    const state = sceneWithAdvantage();
    const first = attackAdv({ state, choices: {}, interactive: true });
    if (first.kind !== "needs_decision") throw new Error("expected needs_decision");
    const second = attackAdv({ state, choices: { [first.promptId]: "use" }, interactive: true });
    if (second.kind !== "needs_decision") throw new Error("expected needs_decision");

    const r = resolved(attackAdv({ state, choices: { [first.promptId]: "use", [second.promptId]: "use" } }));
    const toHit = toHitStep(r);
    expect(toHit.d20).toBe(18); // the reroll's own kept (higher) face — NOT the original's kept face (9).
    expect(toHit.advantageDrop).toBe(12); // the reroll's own dropped face — NOT the original's (5).
    expect(toHit.total).toBe(18);
    expect(toHit.result).toBe("hit");
  });

  test("the Exemplar declines: the ORIGINAL advantage roll stands untouched (kept 9, dropped 5)", () => {
    const state = sceneWithAdvantage();
    const first = attackAdv({ state, choices: {}, interactive: true });
    if (first.kind !== "needs_decision") throw new Error("expected needs_decision");
    const r = resolved(attackAdv({ state, choices: { [first.promptId]: "decline" }, dice: [9, 5] }));
    const toHit = toHitStep(r);
    expect(toHit.d20).toBe(9);
    expect(toHit.advantageDrop).toBe(5);
    expect(toHit.result).toBe("miss");
  });
});
