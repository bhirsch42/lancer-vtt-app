/**
 * `resolveContest` + `compareContestRolls` — the two-roll contested-check resolution. Mirrors
 * `bolster.test.ts`'s shape (the closest existing analogue: a dice-rolling resolver
 * over `EncounterState` that folds overlay modifiers). No Search/Grapple wiring here —
 * these tests exercise the standalone primitive: winner/loser/tie, both
 * rolls recorded, the record-only step's inverse, the Bolster fold, and a full
 * resolution's undo→redo round-trip through `EncounterHistory`.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  invertStep,
  EncounterHistory,
  hasStatus,
  type ApplyResolvedCommand,
  type Combatant,
  type EncounterState,
  type ResolvedStep,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolveContest, compareContestRolls } from "./contest";
import { clearHiddenSteps } from "./hide";

const ACTOR = "gm";

function mech(id: string, statuses: Combatant["statuses"] = []): Combatant {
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
      attackBonus: 0,
    },
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function arena(a: Combatant, b: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [a, b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

function cmd(steps: ResolvedStep[]): ApplyResolvedCommand {
  return { type: "apply_resolved", actorId: ACTOR, steps, kind: "contest" };
}

// ── the pure comparison helper ─────────────────────────────────────────────────────

describe("compareContestRolls (the pure draw-two-rolls comparison, decoupled from the intent plumbing)", () => {
  test("higher total wins — challenger", () => {
    expect(compareContestRolls(15, 10)).toEqual({ winner: "challenger", tie: false });
  });

  test("higher total wins — defender", () => {
    expect(compareContestRolls(8, 12)).toEqual({ winner: "defender", tie: false });
  });

  test("a tie resolves to the challenger (RAW: the initiator wins ties)", () => {
    expect(compareContestRolls(11, 11)).toEqual({ winner: "challenger", tie: true });
  });
});

// ── resolveContest ──────────────────────────────────────────────────────────────────

describe("resolveContest — the two-roll opposed-check resolution", () => {
  test("challenger wins: higher total, both rolls recorded on the ContestStep", () => {
    const state = arena(mech("A"), mech("B"));
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 2,
      defenderBonus: 1,
      challengerAxis: "systems",
      defenderAxis: "agility",
      dice: scriptedDiceSource([10, 5]), // A: d20=10 -> 12; B: d20=5 -> 6
    });

    expect(outcome.winner).toBe("challenger");
    expect(outcome.tie).toBe(false);
    expect(outcome.winnerId).toBe("A");
    expect(outcome.loserId).toBe("B");

    expect(outcome.step).toMatchObject({
      op: "contest",
      challenger: "A",
      defender: "B",
      challengerAxis: "systems",
      defenderAxis: "agility",
      challengerRoll: { d20: 10, accuracy: 0, bonus: 2, total: 12 },
      defenderRoll: { d20: 5, accuracy: 0, bonus: 1, total: 6 },
      winner: "challenger",
      tie: false,
    });
    // The step is the first entry of the returned step list.
    expect(outcome.steps[0]).toBe(outcome.step);
  });

  test("defender wins: higher total flips the outcome", () => {
    const state = arena(mech("A"), mech("B"));
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "hull",
      defenderAxis: "hull",
      dice: scriptedDiceSource([3, 15]), // A total 3, B total 15
    });

    expect(outcome.winner).toBe("defender");
    expect(outcome.tie).toBe(false);
    expect(outcome.winnerId).toBe("B");
    expect(outcome.loserId).toBe("A");
    expect(outcome.step.challengerRoll.total).toBe(3);
    expect(outcome.step.defenderRoll.total).toBe(15);
  });

  test("a tie: the challenger (initiator) wins per RAW, not the defender", () => {
    const state = arena(mech("A"), mech("B"));
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 2,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "agility",
      dice: scriptedDiceSource([8, 10]), // A: 8+2=10; B: 10+0=10 -> tie
    });

    expect(outcome.step.challengerRoll.total).toBe(10);
    expect(outcome.step.defenderRoll.total).toBe(10);
    expect(outcome.tie).toBe(true);
    expect(outcome.winner).toBe("challenger");
    expect(outcome.winnerId).toBe("A");
    expect(outcome.loserId).toBe("B");
  });

  test("the record-only ContestStep inverts to null (like to_hit/save)", () => {
    const state = arena(mech("A"), mech("B"));
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "agility",
      dice: scriptedDiceSource([10, 5]),
    });
    expect(invertStep(outcome.step)).toBeNull();
  });

  test("a Bolstered challenger folds +accuracy into their roll (and consumes the boon)", () => {
    // Mirrors bolster.test.ts's rollSave fixture: d20=8, acc d6 [3, 6] -> keep-highest 6,
    // so the boosted roll is 8 + bonus(0) + 6 = 14. The defender rolls plain (d20=9, no acc).
    const bolstered = mech("A", [{ name: "Bolster", expiry: { kind: "turn", edge: "end", who: "target" } }]);
    const state = arena(bolstered, mech("B"));
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "agility",
      dice: scriptedDiceSource([8, 3, 6, 9]), // A: d20 + 2 acc d6, then B: d20
    });

    expect(outcome.step.challengerRoll).toMatchObject({ d20: 8, accuracy: 6, bonus: 0, total: 14 });
    expect(outcome.step.defenderRoll).toMatchObject({ d20: 9, accuracy: 0, bonus: 0, total: 9 });
    expect(outcome.winner).toBe("challenger");

    // Bolster is consumed on use, regardless of outcome — a status_remove rides the steps.
    const consume = outcome.steps.find((s) => s.op === "status_remove" && s.status === "Bolster");
    expect(consume).toMatchObject({ op: "status_remove", target: "A", status: "Bolster" });

    const applied = unwrap(applyEncounter(state, cmd(outcome.steps))).state;
    expect(hasStatus(applied.combatants.A!.statuses, "Bolster")).toBe(false);
  });

  test("a non-Bolstered contest folds no accuracy and emits no consume step", () => {
    const state = arena(mech("A"), mech("B"));
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "systems",
      defenderAxis: "agility",
      dice: scriptedDiceSource([8, 9]),
    });
    expect(outcome.step.challengerRoll.accuracy).toBe(0);
    expect(outcome.steps.find((s) => s.op === "status_remove")).toBeUndefined();
  });

  // ── Stunned's auto-fail HULL/AGI (RAW Core p.78) ──

  test("a Stunned defender auto-fails a HULL contest (Grapple-break) even with a bonus that would otherwise win — outcome flip, no die drawn", () => {
    // Defender's bonus alone (10) would beat the challenger's rolled total (3) under a
    // naive total comparison — proving the auto-fail forces a loss REGARDLESS of totals,
    // not just a low roll. Only ONE die is scripted: if the interpreter drew a second die
    // for the auto-failed defender, `scriptedDiceSource` would throw (exhausted).
    const defender = mech("B", [{ name: "Stunned", expiry: { kind: "until_removed" } }]);
    const state = arena(mech("A"), defender);
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 10,
      challengerAxis: "hull",
      defenderAxis: "hull",
      dice: scriptedDiceSource([3]), // A: d20=3 -> total 3; B: auto-fails, no draw.
    });

    expect(outcome.step.defenderRoll).toEqual({ d20: 0, accuracy: 0, bonus: 10, total: 10 });
    expect(outcome.step.challengerRoll).toEqual({ d20: 3, accuracy: 0, bonus: 0, total: 3 });
    expect(outcome.step.defenderAutoFailed).toBe(true);
    expect(outcome.step.challengerAutoFailed).toBeUndefined();
    // Despite the defender's recorded total (10) beating the challenger's (3), the
    // auto-fail forces the challenger to win — the recorded totals are NOT what decided it.
    expect(outcome.winner).toBe("challenger");
    expect(outcome.winnerId).toBe("A");
    expect(outcome.loserId).toBe("B");
  });

  test("a non-Stunned defender on the SAME contest wins normally (the flip's baseline)", () => {
    const state = arena(mech("A"), mech("B"));
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 10,
      challengerAxis: "hull",
      defenderAxis: "hull",
      dice: scriptedDiceSource([3, 1]), // A: 3; B: d20=1 + 10 = 11 -> still beats 3.
    });
    expect(outcome.winner).toBe("defender");
    expect(outcome.step.defenderAutoFailed).toBeUndefined();
  });

  test("when BOTH sides auto-fail, the ordinary tie-goes-to-the-challenger rule decides", () => {
    const a = mech("A", [{ name: "Stunned", expiry: { kind: "until_removed" } }]);
    const b = mech("B", [{ name: "Stunned", expiry: { kind: "until_removed" } }]);
    const state = arena(a, b);
    const outcome = resolveContest({
      state,
      challenger: "A",
      defender: "B",
      challengerBonus: 0,
      defenderBonus: 0,
      challengerAxis: "agility",
      defenderAxis: "agility",
      dice: scriptedDiceSource([]), // neither side draws.
    });
    expect(outcome.step.challengerAutoFailed).toBe(true);
    expect(outcome.step.defenderAutoFailed).toBe(true);
    expect(outcome.winner).toBe("challenger");
    expect(outcome.tie).toBe(true);
  });

  test("a full resolution's undo -> redo is byte-identical (round-trips through EncounterHistory)", () => {
    // Model a consumer wrapping the contest with its own consequence step (attached to
    // the LOSER — a real Search-style reveal, built via the
    // SAME shared `clearHiddenSteps` builder the room composes for Search, so it carries
    // the Option B undo-restore facts a hand-rolled `status_remove` wouldn't) into one
    // apply_resolved command.
    const b = mech("B", [{ name: "Hidden", expiry: { kind: "until_removed" } }]);
    const h = new EncounterHistory({ state: arena(mech("A"), b) });
    const initial = h.state;

    const outcome = resolveContest({
      state: initial,
      challenger: "A",
      defender: "B",
      challengerBonus: 2,
      defenderBonus: 1,
      challengerAxis: "systems",
      defenderAxis: "agility",
      dice: scriptedDiceSource([10, 5]), // A wins: 12 vs 6
    });
    expect(outcome.winner).toBe("challenger");

    const consequence: ResolvedStep = clearHiddenSteps(initial.combatants.B!)[0]!;
    const steps = [...outcome.steps, consequence];

    h.applyCommand(cmd(steps), ACTOR);
    const afterApply = h.state;
    expect(hasStatus(afterApply.combatants.B!.statuses, "Hidden")).toBe(false);

    h.undo(ACTOR);
    // Undo of a Hidden-reveal is byte-identical, exactly like every other command.
    expect(h.state).toEqual(initial);

    h.redo(ACTOR);
    expect(h.state).toEqual(afterApply);

    const replayed = h.replay(initial);
    expect(replayed).toEqual(afterApply);
  });
});
