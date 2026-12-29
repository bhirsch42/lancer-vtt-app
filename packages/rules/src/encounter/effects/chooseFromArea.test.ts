/**
 * `choose_from_area`, the `passed_through` selector and `place_adjacent` at the interpreter
 * (`npc-features-fielded-roster` Phase 15.1). The real-spawn, real-room proof (a v3 Cataphract's
 * Impale, the CLI drive round trip) is `backend/src/npcImpalePickAndDrag.integration.test.ts`.
 */
import { resolutionNote } from "@lancer-vtt/shared";
import { describe, expect, test } from "bun:test";
import { emptyEncounter, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { interpretEffect, NeedsDecisionSignal, placeAdjacentPromptId, promptingChoices, recordedChoices, type EffectContext } from "./interpret";
import type { ChooseFromAreaAtom, EffectAtom } from "./atoms";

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

/** B (Trampling) at (0,0); H1 on its row at (2,0); A1, an ally, at (6,1); FAR out of reach. */
function state(): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-square");
  const b = { ...unit("B", squareCell(0, 0), "npc"), statuses: [{ name: "Trampling", expiry: { kind: "until_removed" as const } }] };
  const cs = [b, unit("H1", squareCell(2, 0), "pc"), unit("A1", squareCell(6, 1), "npc"), unit("FAR", squareCell(0, 6), "pc")];
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])), order: cs.map((c) => c.id) };
}

const ctx = (s: EncounterState, extra?: Partial<EffectContext>): EffectContext => ({
  state: s,
  actors: { self: "B", target: "B", attacker: "B" },
  dice: scriptedDiceSource([]),
  toward: squareCell(5, 0),
  ...extra,
});

const MOVE: EffectAtom = { op: "move_self_toward_target", dist: 8, toward: "chosen" };
const pick = (passedThrough: boolean): ChooseFromAreaAtom => ({
  op: "choose_from_area",
  prompt: "p",
  in: { shape: "disk", size: 1, origin: "site", select: "character", ...(passedThrough ? { passed_through: true } : {}) },
  as: "target",
  effect: [{ op: "add_status", status: "Marked", target: "target" }],
});
const marked = (r: ReturnType<typeof interpretEffect>) => r.steps.flatMap((s) => (s.op === "status_add" ? [s.target] : []));

function thrown(fn: () => unknown): NeedsDecisionSignal {
  try {
    fn();
  } catch (e) {
    if (e instanceof NeedsDecisionSignal) return e;
    throw e;
  }
  throw new Error("expected a NeedsDecisionSignal");
}

describe("choose_from_area over a passed_through selector", () => {
  test("unanswered and interactive: a combatant prompt offering the passed-through H1 and the endpoint-adjacent ally A1", () => {
    const sig = thrown(() => interpretEffect([MOVE, pick(true)], ctx(state(), { choices: promptingChoices(undefined) })));
    expect(sig.promptId).toBe("p");
    expect(sig.answerKind).toBe("combatant");
    expect(sig.options).toEqual([
      { id: "A1", label: "A1" },
      { id: "H1", label: "H1" },
    ]);
  });

  test("answered: the body runs against the pick only, and the pick is recorded", () => {
    const r = interpretEffect([MOVE, pick(true)], ctx(state(), { choices: promptingChoices({ p: "H1" }) }));
    expect(marked(r)).toEqual(["H1"]);
    expect(r.warnings).toContain("pick: H1 (from A1, H1)");
  });

  test("an answer naming a non-candidate reads as unanswered", () => {
    expect(thrown(() => interpretEffect([MOVE, pick(true)], ctx(state(), { choices: promptingChoices({ p: "FAR" }) }))).promptId).toBe("p");
  });

  test("without passed_through the path half is gone: A1 is the only candidate and is taken without asking", () => {
    const r = interpretEffect([MOVE, pick(false)], ctx(state(), { choices: promptingChoices(undefined) }));
    expect(marked(r)).toEqual(["A1"]);
    expect(r.warnings).toContain("pick: A1 (the only candidate)");
  });

  test("with no move earlier in the list there is no path: passed_through adds nothing", () => {
    const r = interpretEffect([pick(true)], ctx(state(), { site: squareCell(5, 0), choices: recordedChoices(undefined) }));
    expect(marked(r)).toEqual(["A1"]);
  });

  test("unanswered and not interactive: the first candidate, with a warning", () => {
    const r = interpretEffect([MOVE, pick(true)], ctx(state()));
    expect(marked(r)).toEqual(["A1"]);
    expect(r.warnings).toContain("pick: A1 (unanswered — took the first of A1, H1)");
  });

  test("an empty set is a no-op with an advisory", () => {
    const r = interpretEffect([pick(true)], ctx(state(), { site: squareCell(0, 12) }));
    expect(r.steps).toEqual([]);
    // No clause fired it here, so the line names only the actor.
    expect(r.warnings).toContain(resolutionNote("B: no one in the area, nothing happens"));
  });
});

describe("place_adjacent after the move", () => {
  const DRAG: EffectAtom = { op: "place_adjacent", target: "target", to: "self" };

  test("H1, passed through at (2,0), is offered the tied nearest spaces beside the (5,0) endpoint, and lands on the answer as a forced_move", () => {
    // (4,0) and (4,1) tie at 2 from (2,0); row -1 is off the map.
    const sig = thrown(() => interpretEffect([MOVE, { ...pick(true), effect: [DRAG] }], ctx(state(), { choices: promptingChoices({ p: "H1" }) })));
    expect(sig.promptId).toBe(placeAdjacentPromptId("H1"));
    expect(sig.answerKind).toBe("cell");
    expect(sig.options).toEqual([
      { id: "4,0", label: "4,0", cell: squareCell(4, 0) },
      { id: "4,1", label: "4,1", cell: squareCell(4, 1) },
    ]);
    const answered = interpretEffect([MOVE, { ...pick(true), effect: [DRAG] }], ctx(state(), { choices: promptingChoices({ p: "H1", [placeAdjacentPromptId("H1")]: "4,1" }) }));
    expect(answered.steps.at(-1)).toEqual({ op: "forced_move", target: "H1", from: squareCell(2, 0), to: squareCell(4, 1), distance: 2 });
  });

  test("unanswered and not interactive, a tie takes the lowest key, with a warning", () => {
    const r = interpretEffect([MOVE, { ...pick(true), effect: [DRAG] }], ctx(state(), { choices: recordedChoices({ p: "H1" }) }));
    expect(r.steps.at(-1)).toEqual({ op: "forced_move", target: "H1", from: squareCell(2, 0), to: squareCell(4, 0), distance: 2 });
    expect(r.warnings).toContain("place_adjacent: 2 spaces tie for H1 — took 4,0");
  });

  test("a pick already adjacent to the endpoint does not move", () => {
    const r = interpretEffect([MOVE, { ...pick(true), effect: [DRAG] }], ctx(state(), { choices: promptingChoices({ p: "A1" }) }));
    expect(r.steps.filter((s) => s.op === "forced_move").map((s) => (s.op === "forced_move" ? s.target : ""))).toEqual(["B"]);
  });
});

describe("choose_from_area count: \"any\" (`ll1-invade-options` 5.1, Logic Bomb)", () => {
  /** Every character within 6 of B's own cell: H1, A1 and FAR. */
  const many: ChooseFromAreaAtom = {
    op: "choose_from_area",
    prompt: "many",
    in: { shape: "disk", size: 6, origin: "self", select: "character" },
    as: "target",
    count: "any",
    effect: [{ op: "add_status", status: "Marked", target: "target" }],
  };

  test("unanswered in interactive mode, it asks for any set of the candidates", () => {
    const sig = thrown(() => interpretEffect([many], ctx(state(), { choices: promptingChoices(undefined) })));
    expect(sig.answerKind).toBe("combatants");
    expect(sig.options.map((o) => o.id)).toEqual(["A1", "FAR", "H1"]);
  });

  test("the body runs once per pick, in candidate order; an id outside the pool is dropped", () => {
    expect(marked(interpretEffect([many], ctx(state(), { choices: recordedChoices({ many: "H1,A1,NOPE" }) })))).toEqual(["A1", "H1"]);
  });

  test("an empty answer picks none, and so does no answer outside interactive mode", () => {
    expect(marked(interpretEffect([many], ctx(state(), { choices: recordedChoices({ many: "" }) })))).toEqual([]);
    expect(marked(interpretEffect([many], ctx(state())))).toEqual([]);
  });
});
