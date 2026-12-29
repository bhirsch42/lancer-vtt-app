/**
 * Dice-replay stability across the prompt round-trip.
 *
 * The combat-resolution-ui prompt round-trip is **iterate-pure**: an unanswered `choose`
 * returns `needs_decision`, the client records one more answer, and the authority re-runs
 * the whole resolution from the top. Recording only `choices` was enough while every
 * prompt sat *before* any dice — but Brace's defender reaction fires *after* damage is
 * rolled, so a naive re-run would **re-draw** those dice
 * and land different numbers. The {@link recordingDiceSource} closes that: the dice drawn
 * before the pause are recorded, ride back in the intent, and are **replayed** on the
 * answered re-run.
 *
 * These tests pin that property at the resolver seam, with Brace as the post-dice
 * prompt (Lock On's consume prompt was the example until it moved before the roll): a paused-then-answered resolution lands the SAME to-hit + damage it paused on,
 * even when the answered re-run's underlying fresh dice are completely different. The
 * "without replay" contrast in the first test shows the exact defect the seam removes.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
  type DamageStep,
  type ToHitStep,
  type ResolvedStep,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource, recordingDiceSource } from "../dice";
import { resolve, diceInputSource } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

// A 1d6 kinetic weapon — keeps the draw count minimal + hand-checkable.
const KINETIC_1D6: WeaponProfile = {
  id: "w_1d6",
  name: "Kinetic 1d6",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function mech(id: string, over: Partial<Combatant["base"]> = {}, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
      saveTarget: 11, attackBonus: 0, maxStructure: 4, maxStress: 4, weapons: [KINETIC_1D6],
      allegiance: "pc",
      ...over,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses,
  };
}

function arena(a: Combatant, b: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [a, b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

// A always hits B (evasion 1, attackBonus 0) and never crits with d20 ≤ 16, mid-turn so B can
// react: Brace's offer fires AFTER the to-hit + damage are rolled — exactly the post-dice
// prompt the seam must stabilize.
function braceArena(): EncounterState {
  const s = arena(mech("A"), mech("B", { evasion: 1 }));
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

const ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 0,
  weapon: "w_1d6",
  ...over,
});

const BRACED = (steps: readonly ResolvedStep[]) => steps.some((s) => s.op === "status_add" && s.status === "Braced");

// Draw order before the Brace prompt: [d20, damage-d6]. d20=14 → hit (not crit); damage d6=5.
const PAUSE_DRAWS = [14, 5] as const;

describe("dice-replay stability across the prompt round-trip (step 1.1)", () => {
  test("leg 1: a post-dice Brace prompt pauses with needs_decision after drawing the to-hit + damage", () => {
    const rec = recordingDiceSource([], scriptedDiceSource([...PAUSE_DRAWS]));
    const leg1 = resolve({
      state: braceArena(),
      intent: ATTACK(),
      input: diceInputSource(rec),
      actorId: "A",
      effects: { interactive: true },
    });
    expect(leg1.kind).toBe("needs_decision");
    if (leg1.kind !== "needs_decision") return;
    expect(leg1.promptId).toBe("brace:B");
    // The dice-so-far were drawn and recorded — the log the authority rides back in the intent.
    expect(rec.log()).toEqual([...PAUSE_DRAWS]);
  });

  test("leg 2: the answered re-run REPLAYS the recorded dice — same to-hit + damage despite a different fresh source", () => {
    // Capture the pause draws (leg 1).
    const rec1 = recordingDiceSource([], scriptedDiceSource([...PAUSE_DRAWS]));
    const leg1 = resolve({ state: braceArena(), intent: ATTACK(), input: diceInputSource(rec1), actorId: "A", effects: { interactive: true } });
    expect(leg1.kind).toBe("needs_decision");
    const recordedDice = rec1.log();

    // Re-run with the answer recorded AND the dice replayed over a COMPLETELY different
    // fresh stream (99s). The recorded prefix wins, so the numbers match the pause.
    const rec2 = recordingDiceSource(recordedDice, scriptedDiceSource([99, 99, 99, 99]));
    const leg2 = resolve({
      state: braceArena(),
      intent: ATTACK({ choices: { "brace:B": "decline" }, recordedDice }),
      input: diceInputSource(rec2),
      actorId: "A",
      effects: { interactive: true },
    });
    expect(leg2.kind).toBe("resolved");
    if (leg2.kind !== "resolved") return;

    const toHit = leg2.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    const damage = leg2.steps.find((s): s is DamageStep => s.op === "damage")!;
    expect(toHit.d20).toBe(14); // replayed, NOT the fresh 99
    expect(toHit.result).toBe("hit");
    expect(damage.dice).toEqual([5]); // replayed damage die
    expect(BRACED(leg2.steps)).toBe(false); // "decline" was recorded.
  });

  test("contrast: WITHOUT the recorded prefix, the re-run re-rolls — the exact defect the seam removes", () => {
    // Same answered intent, but the dice source starts empty (no replay) over a different
    // stream → the to-hit is re-drawn and lands a DIFFERENT number. This is what the old
    // choices-only round-trip did.
    const reRolled = recordingDiceSource([], scriptedDiceSource([2, 6]));
    const r = resolve({
      state: braceArena(),
      intent: ATTACK({ choices: { "brace:B": "decline" } }),
      input: diceInputSource(reRolled),
      actorId: "A",
      effects: { interactive: true },
    });
    expect(r.kind).toBe("resolved");
    if (r.kind !== "resolved") return;
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.d20).toBe(2); // re-rolled — proves replay (the other test) is load-bearing
  });

  test("the other answer is recorded too: 'brace' reproduces the same dice AND braces", () => {
    const rec1 = recordingDiceSource([], scriptedDiceSource([...PAUSE_DRAWS]));
    const leg1 = resolve({ state: braceArena(), intent: ATTACK(), input: diceInputSource(rec1), actorId: "A", effects: { interactive: true } });
    expect(leg1.kind).toBe("needs_decision");
    const recordedDice = rec1.log();

    const rec2 = recordingDiceSource(recordedDice, scriptedDiceSource([99, 99, 99]));
    const leg2 = resolve({
      state: braceArena(),
      intent: ATTACK({ choices: { "brace:B": "brace" }, recordedDice }),
      input: diceInputSource(rec2),
      actorId: "A",
      effects: { interactive: true },
    });
    expect(leg2.kind).toBe("resolved");
    if (leg2.kind !== "resolved") return;
    const toHit = leg2.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.d20).toBe(14); // same numbers
    expect(BRACED(leg2.steps)).toBe(true);
  });
});

// ── Valiant Aid's reroll — the SAME replay-stability property, with a SECOND base d20 draw
// instead of a post-dice choose/consume prompt. The load-bearing claim: a reroll APPENDS its
// second draw rather than removing the first from the echoed `recordedDice`. The whole to-hit
// reaction window rests on that holding.

const EXEMPLAR_MARK_STATUS = "Exemplar's Mark";
/** The synthetic stand-in for the not-yet-authored Exemplar's Mark clause. */
const EXEMPLAR_MARK_ENTRY: OverlayEntry = {
  id: EXEMPLAR_MARK_STATUS,
  effects: [{ kind: "triggered", on: "attack", optional: true, name: "valiant_aid", match: { family: "attack", hit: false }, effect: [] }],
};
const OVERLAY_WITH_MARK = { ...SEED_OVERLAY, [EXEMPLAR_MARK_STATUS]: EXEMPLAR_MARK_ENTRY };

// A(attacker/ally) attacks B (evasion 15 — high enough that d20=5 misses but a rerolled
// d20=16 hits); X (the Exemplar, A's ally) applied B's mark. B is `kind: "npc"` (NOT
// `"mech"`) deliberately — Brace-ineligible (`reactionRegistry.ts`'s own `BRACE_OFFER.
// eligible` gate), so the EXISTING damage-interception window never interposes a SECOND,
// unrelated halt once the reroll turns the miss into a hit (mirrors `resolve.toHitReaction.
// test.ts`'s identical workaround for the SAME reason). A turn must be "acting"
// (the outcome offers' own gate) — `mech`/`arena` alone don't activate one, so this
// scene does it explicitly.
function valiantAidArena(): EncounterState {
  const b: Combatant = { ...mech("B", { evasion: 15 }, [{ name: EXEMPLAR_MARK_STATUS, expiry: { kind: "until_removed" }, source: "X" }]), kind: "npc" };
  let s = arena(mech("A"), b);
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("X") })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  return s;
}

const VA_ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 0,
  weapon: "w_1d6",
  ...over,
});

// d20=5 misses (evasion 15); the reroll draws 16 (hits); the 1d6 damage die draws 4.
const VA_DRAWS = [5, 16, 4] as const;

describe("Valiant Aid's bound reroll — dice-replay stability across the TWO-prompt round-trip (D6)", () => {
  test("leg 1: the Exemplar's offer pauses with needs_decision after drawing ONLY the first (missed) d20", () => {
    const rec = recordingDiceSource([], scriptedDiceSource([...VA_DRAWS]));
    const leg1 = resolve({ state: valiantAidArena(), intent: VA_ATTACK(), input: diceInputSource(rec), actorId: "A", effects: { interactive: true, overlay: OVERLAY_WITH_MARK } });
    expect(leg1.kind).toBe("needs_decision");
    if (leg1.kind !== "needs_decision") return;
    expect(leg1.who).toBe("X");
    expect(rec.log()).toEqual([5]); // ONLY the base d20 so far — the reroll hasn't been offered yet.
  });

  test("leg 2: once the Exemplar accepts, the ally's OWN reroll offer pauses next — STILL no second draw", () => {
    const rec1 = recordingDiceSource([], scriptedDiceSource([...VA_DRAWS]));
    const leg1 = resolve({ state: valiantAidArena(), intent: VA_ATTACK(), input: diceInputSource(rec1), actorId: "A", effects: { interactive: true, overlay: OVERLAY_WITH_MARK } });
    if (leg1.kind !== "needs_decision") throw new Error("expected needs_decision");
    const recordedDice = rec1.log();

    const rec2 = recordingDiceSource(recordedDice, scriptedDiceSource([16, 4]));
    const leg2 = resolve({
      state: valiantAidArena(),
      intent: VA_ATTACK({ choices: { [leg1.promptId]: "use" }, recordedDice }),
      input: diceInputSource(rec2),
      actorId: "A",
      effects: { interactive: true, overlay: OVERLAY_WITH_MARK },
    });
    expect(leg2.kind).toBe("needs_decision");
    if (leg2.kind !== "needs_decision") return;
    expect(leg2.who).toBe("A"); // the acting attacker — an ordinary same-actor prompt.
    expect(rec2.log()).toEqual([5]); // STILL just the replayed prefix — the ally hasn't answered yet.
  });

  test("THE CRITICAL PIN — leg 3 resolves (both accept), and a FRESH re-run fed its own recordedDice reproduces an IDENTICAL forward step log despite a COMPLETELY DIFFERENT fresh dice stream", () => {
    const rec1 = recordingDiceSource([], scriptedDiceSource([...VA_DRAWS]));
    const leg1 = resolve({ state: valiantAidArena(), intent: VA_ATTACK(), input: diceInputSource(rec1), actorId: "A", effects: { interactive: true, overlay: OVERLAY_WITH_MARK } });
    if (leg1.kind !== "needs_decision") throw new Error("expected needs_decision");
    const recordedDice1 = rec1.log();

    const rec2 = recordingDiceSource(recordedDice1, scriptedDiceSource([16, 4]));
    const leg2 = resolve({
      state: valiantAidArena(),
      intent: VA_ATTACK({ choices: { [leg1.promptId]: "use" }, recordedDice: recordedDice1 }),
      input: diceInputSource(rec2),
      actorId: "A",
      effects: { interactive: true, overlay: OVERLAY_WITH_MARK },
    });
    if (leg2.kind !== "needs_decision") throw new Error("expected needs_decision");
    const recordedDice2 = rec2.log(); // still just [5] — the reroll draw hasn't happened yet.

    // leg 3: BOTH answered now — this is the run that actually draws the reroll + damage dice.
    const rec3 = recordingDiceSource(recordedDice2, scriptedDiceSource([16, 4]));
    const leg3 = resolve({
      state: valiantAidArena(),
      intent: VA_ATTACK({ choices: { [leg1.promptId]: "use", [leg2.promptId]: "use" }, recordedDice: recordedDice2 }),
      input: diceInputSource(rec3),
      actorId: "A",
      effects: { interactive: true, overlay: OVERLAY_WITH_MARK },
    });
    expect(leg3.kind).toBe("resolved");
    if (leg3.kind !== "resolved") return;
    const recordedDice3 = rec3.log();
    expect(recordedDice3).toEqual([5, 16, 4]); // append-only: the ORIGINAL miss is never removed, the reroll is APPENDED.

    // THE PIN: re-run the SAME (choices + recordedDice) intent from scratch, but over a
    // TOTALLY different fresh stream — every draw this resolution needs is already covered
    // by the recorded prefix, so the fresh 99s must never be touched, and the forward step
    // log must come out byte-identical.
    const recPin = recordingDiceSource(recordedDice3, scriptedDiceSource([99, 99, 99, 99]));
    const legPin = resolve({
      state: valiantAidArena(),
      intent: VA_ATTACK({ choices: { [leg1.promptId]: "use", [leg2.promptId]: "use" }, recordedDice: recordedDice3 }),
      input: diceInputSource(recPin),
      actorId: "A",
      effects: { interactive: true, overlay: OVERLAY_WITH_MARK },
    });
    expect(legPin.kind).toBe("resolved");
    if (legPin.kind !== "resolved") return;
    expect(legPin.steps).toEqual(leg3.steps); // byte-identical forward log.
    const toHit = legPin.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.d20).toBe(16); // the BOUND reroll (the second, appended draw) — not the discarded first (5).
    expect(toHit.result).toBe("hit");
  });

  test("contrast: WITHOUT the recorded prefix, the re-run re-rolls BOTH d20s — the exact defect the seam removes", () => {
    const reRolled = recordingDiceSource([], scriptedDiceSource([2, 1, 6]));
    const r = resolve({
      state: valiantAidArena(),
      intent: VA_ATTACK({ choices: { "B#A#0:X": "use", "B#A#reroll#0:A": "use" } }),
      input: diceInputSource(reRolled),
      actorId: "A",
      effects: { interactive: true, overlay: OVERLAY_WITH_MARK },
    });
    expect(r.kind).toBe("resolved");
    if (r.kind !== "resolved") return;
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.d20).toBe(1); // re-rolled to a DIFFERENT face than the pinned run's bound 16 — proves replay (above) is load-bearing.
  });

  test("NON-CIRCULARITY — corrupting the recorded draw ORDER changes the resolution (the pin isn't tautological)", () => {
    // The pin's own recorded log, order-swapped: the base d20 now replays as 16 (already a
    // HIT), so Valiant Aid's own compiler never even offers (RAW: "misses" only) — the
    // Exemplar's/ally's recorded "use" answers are simply never consulted, no reaction is
    // spent, and the damage roll draws whatever's left in a completely different order. A
    // genuinely tautological pin (one that would pass no matter what) could not tell this
    // apart from the correctly-ordered replay; this one does.
    const corrupted = [16, 5, 4] as const; // swapped vs. the real [5, 16, 4].
    const rec = recordingDiceSource([...corrupted], scriptedDiceSource([99, 99, 99, 99]));
    const r = resolve({
      state: valiantAidArena(),
      intent: VA_ATTACK({ choices: { "B#A#0:X": "use", "B#A#reroll#0:A": "use" }, recordedDice: [...corrupted] }),
      input: diceInputSource(rec),
      actorId: "A",
      effects: { interactive: true, overlay: OVERLAY_WITH_MARK },
    });
    expect(r.kind).toBe("resolved"); // no halt at all — the offer chain never compiled (isHit was already true).
    if (r.kind !== "resolved") return;
    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.d20).toBe(16); // the FIRST replayed draw — a hit from the start, not a bound reroll.
    expect(r.reactionSpentBy).toBeUndefined(); // never spent — the Exemplar's offer was never even reached.
  });
});

// ── Extending the pin to an ACCURACY-BEARING reroll ────────────────────────────────────────
// Every test above uses `accuracy: 0` — `netAcc` is 0 for this fixture scene, so `rollD20`
// draws only ONE die (the base d20) both times, and a reused `accuracyMod` is INDISTINGUISHABLE
// from a redrawn pool at netAcc=0: `[5, 16, 4]` is correct under either reading. This block adds
// a netAcc != 0 scene so the pool is genuinely exercised on BOTH draws, with the append-only
// property proven over the now-longer dice log.

/** B's evasion is 18 (not 15) so a hit (total >= 18) can land BELOW the total >= 20 crit
 * threshold — a crit would double the weapon's damage draws, an unrelated fact this scene
 * isn't testing. */
function valiantAidArenaWithAccuracy(): EncounterState {
  const b: Combatant = { ...mech("B", { evasion: 18 }, [{ name: EXEMPLAR_MARK_STATUS, expiry: { kind: "until_removed" }, source: "X" }]), kind: "npc" };
  let s = arena(mech("A"), b);
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("X") })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
  return s;
}

const VA_ACC_ATTACK = (over: Partial<RequestAttack> = {}): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 2,
  weapon: "w_1d6",
  ...over,
});

/**
 * `netAcc = 2` (from `intent.accuracy`) → TWO accuracy d6 drawn per `rollD20` call, kept-
 * highest. Draw order per roll: `[d20, accD6, accD6]`.
 * Original: d20=5, acc=[2,1] (kept 2) → total 7, miss (evasion 18).
 * Reroll:   d20=14, acc=[4,3] (kept 4) → total 18, hit, NOT a crit (evasion 18, total < 20)
 * — a DIFFERENT accuracy face (2 → 4) than the original, same COUNT (2 dice) both times.
 * The final draw (4) is the 1d6 weapon's damage, consumed only on the FINAL hit.
 */
const VA_ACC_DRAWS = [5, 2, 1, 14, 4, 3, 4] as const;

describe("Valiant Aid's reroll ALSO redraws the accuracy/difficulty pool — replay stability holds with the pool present (D6, corrected 2026-07-25)", () => {
  test("THE CRITICAL PIN (accuracy-bearing): leg 3 resolves, a fresh re-run over a totally different stream reproduces an IDENTICAL forward step log, and the bound to_hit reflects the REDRAWN pool", () => {
    const rec1 = recordingDiceSource([], scriptedDiceSource([...VA_ACC_DRAWS]));
    const leg1 = resolve({ state: valiantAidArenaWithAccuracy(), intent: VA_ACC_ATTACK(), input: diceInputSource(rec1), actorId: "A", effects: { interactive: true, overlay: OVERLAY_WITH_MARK } });
    if (leg1.kind !== "needs_decision") throw new Error("expected needs_decision");
    // The ORIGINAL roll's base d20 AND both of its accuracy d6 — all drawn before the window
    // even opens, exactly like the base-only case above, just with the pool along for the ride.
    expect(rec1.log()).toEqual([5, 2, 1]);
    const recordedDice1 = rec1.log();

    const rec2 = recordingDiceSource(recordedDice1, scriptedDiceSource([14, 4, 3, 4]));
    const leg2 = resolve({
      state: valiantAidArenaWithAccuracy(),
      intent: VA_ACC_ATTACK({ choices: { [leg1.promptId]: "use" }, recordedDice: recordedDice1 }),
      input: diceInputSource(rec2),
      actorId: "A",
      effects: { interactive: true, overlay: OVERLAY_WITH_MARK },
    });
    if (leg2.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(rec2.log()).toEqual([5, 2, 1]); // still just the replayed prefix — the reroll hasn't drawn yet.
    const recordedDice2 = rec2.log();

    // leg 3: BOTH answered — this is the run that actually draws the reroll's pool + damage die.
    const rec3 = recordingDiceSource(recordedDice2, scriptedDiceSource([14, 4, 3, 4]));
    const leg3 = resolve({
      state: valiantAidArenaWithAccuracy(),
      intent: VA_ACC_ATTACK({ choices: { [leg1.promptId]: "use", [leg2.promptId]: "use" }, recordedDice: recordedDice2 }),
      input: diceInputSource(rec3),
      actorId: "A",
      effects: { interactive: true, overlay: OVERLAY_WITH_MARK },
    });
    expect(leg3.kind).toBe("resolved");
    if (leg3.kind !== "resolved") return;
    const recordedDice3 = rec3.log();
    // Append-only, with the pool now in the log twice: [origD20, origAcc, origAcc, rerollD20,
    // rerollAcc, rerollAcc, dmg] — the original miss's OWN accuracy draws are never removed.
    expect(recordedDice3).toEqual([...VA_ACC_DRAWS]);

    const recPin = recordingDiceSource(recordedDice3, scriptedDiceSource([99, 99, 99, 99, 99, 99, 99]));
    const legPin = resolve({
      state: valiantAidArenaWithAccuracy(),
      intent: VA_ACC_ATTACK({ choices: { [leg1.promptId]: "use", [leg2.promptId]: "use" }, recordedDice: recordedDice3 }),
      input: diceInputSource(recPin),
      actorId: "A",
      effects: { interactive: true, overlay: OVERLAY_WITH_MARK },
    });
    expect(legPin.kind).toBe("resolved");
    if (legPin.kind !== "resolved") return;
    expect(legPin.steps).toEqual(leg3.steps); // byte-identical forward log, pool included.

    const toHit = legPin.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.d20).toBe(14); // the bound reroll's base face.
    expect(toHit.accuracy).toBe(4); // the REDRAWN accuracy face — not the original's (2).
    expect(toHit.total).toBe(18);
    expect(toHit.result).toBe("hit");
  });
});
