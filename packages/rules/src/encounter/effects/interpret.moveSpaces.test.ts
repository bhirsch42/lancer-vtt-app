/**
 * The `move_spaces` atom (`ll1-features` 6.2): "you may move N spaces", a board pick of where an
 * N-space move under the movement rules can end, with no engagement stop. The carriers' goldens are
 * `t_skirmisher:2`, `ms_reactive_weave` and `t_spaceborn:2` in `packs/core-rulebook/entries`.
 */
import { describe, expect, test } from "bun:test";
import { applyResolved, emptyEncounter, invertSteps, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, moveSpacesPromptId, NeedsDecisionSignal, promptingChoices, recordedChoices, type EffectContext } from "./interpret";
import type { EffectAtom } from "./atoms";

function unit(id: string, pos: Cell, allegiance: "pc" | "npc"): Combatant {
  return {
    id,
    kind: allegiance === "pc" ? "mech" : "npc",
    name: id,
    base: { allegiance, maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

function field(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-square");
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])), order: cs.map((c) => c.id) };
}

/** A at (0,0), engaged by hostile B at (1,0). */
const engaged = () => field(unit("A", squareCell(0, 0), "pc"), unit("B", squareCell(1, 0), "npc"));
const ctx = (s: EncounterState, extra?: Partial<EffectContext>): EffectContext => ({ state: s, actors: { self: "A", target: "A", attacker: "A" }, dice: scriptedDiceSource([]), ...extra });

function thrown(fn: () => unknown): NeedsDecisionSignal {
  try {
    fn();
  } catch (e) {
    if (e instanceof NeedsDecisionSignal) return e;
    throw e;
  }
  throw new Error("expected a NeedsDecisionSignal");
}

const TWO: EffectAtom = { op: "move_spaces", dist: 2 };

describe("move_spaces — a picked landing a granted move reaches", () => {
  test("engaged, A is still offered spaces 2 away past B, never B's own, and its own space to stay", () => {
    const sig = thrown(() => interpretEffect([TWO], ctx(engaged(), { choices: promptingChoices(undefined) })));
    expect(sig.promptId).toBe(moveSpacesPromptId("A"));
    expect(sig.answerKind).toBe("cell");
    const ids = sig.options.map((o) => o.id);
    expect(ids).toContain("0,0");
    expect(ids).toContain("2,1");
    expect(ids).toContain("0,2");
    expect(ids).not.toContain("1,0");
    expect(ids).not.toContain("3,0");
  });

  test("the answer lands as a move step that playback applies and the inverse undoes; staying moves nothing", () => {
    const state = engaged();
    const r = interpretEffect([TWO], ctx(state, { choices: promptingChoices({ [moveSpacesPromptId("A")]: "2,1" }) }));
    expect(r.steps).toEqual([{ op: "move", target: "A", from: squareCell(0, 0), to: squareCell(2, 1) }]);
    const applied = applyResolved(state, r.steps);
    expect(applied.combatants.A!.pos).toEqual(squareCell(2, 1));
    expect(applyResolved(applied, invertSteps(r.steps))).toEqual(state);
    expect(interpretEffect([TWO], ctx(state, { choices: promptingChoices({ [moveSpacesPromptId("A")]: "0,0" }) })).steps).toEqual([]);
  });

  test("walls hold: boxed in by equal-size hostiles, only staying is offered", () => {
    const boxed = field(unit("A", squareCell(0, 0), "pc"), unit("B", squareCell(1, 0), "npc"), unit("C", squareCell(0, 1), "npc"), unit("D", squareCell(1, 1), "npc"));
    const sig = thrown(() => interpretEffect([TWO], ctx(boxed, { choices: promptingChoices(undefined) })));
    expect(sig.options.map((o) => o.id)).toEqual(["0,0"]);
  });

  test("engagement: stops ends the move where it first becomes Engaged; without it the move runs on", () => {
    // B at (2,0): every first step east engages A, and the long way round to (4,0) is 6 spaces.
    const s = field(unit("A", squareCell(0, 0), "pc"), unit("B", squareCell(2, 0), "npc"));
    const offered = (atom: EffectAtom) => thrown(() => interpretEffect([atom], ctx(s, { choices: promptingChoices(undefined) }))).options.map((o) => o.id);
    expect(offered({ op: "move_spaces", dist: 4 })).toContain("4,0");
    const stopping = offered({ op: "move_spaces", dist: 4, engagement: "stops" });
    expect(stopping).not.toContain("4,0");
    expect(stopping).toContain("1,1"); // where it becomes Engaged is still a landing
  });

  test("{ stat: speed } reads the mover's Speed", () => {
    const sig = thrown(() => interpretEffect([{ op: "move_spaces", dist: { stat: "speed" } }], ctx(engaged(), { choices: promptingChoices(undefined) })));
    expect(sig.options.map((o) => o.id)).toContain("0,4");
    expect(sig.options.map((o) => o.id)).not.toContain("0,5");
  });

  test("Immobilized bars it; unanswered and not interactive, nobody moves", () => {
    const stuck = engaged();
    stuck.combatants.A = { ...stuck.combatants.A!, statuses: [{ name: "Immobilized", expiry: { kind: "until_removed" } }] };
    const r1 = interpretEffect([TWO], ctx(stuck, { choices: recordedChoices({ [moveSpacesPromptId("A")]: "2,1" }) }));
    expect(r1.steps).toEqual([]);
    expect(r1.warnings[0]).toStartWith("A can't move: Immobilized");
    const r2 = interpretEffect([TWO], ctx(engaged()));
    expect(r2.steps).toEqual([]);
    expect(r2.warnings).toContain("move_spaces: no space picked for A — not moved");
  });
});
