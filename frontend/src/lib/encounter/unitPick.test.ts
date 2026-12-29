/**
 * The browser's `"combatant"` prompt pick (`board-pick-prompts` 3.1), driven off a prompt the engine's
 * own `choose_from_area` raises, so the option shape can't drift from what the room sends.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { interpretEffect, NeedsDecisionSignal, promptingChoices, scriptedDiceSource, type EffectAtom } from "@lancer-vtt/rules";
import type { PromptRequest } from "@lancer-vtt/shared";
import { togglePicked, unitPickAnswer, unitPickBanner, unitPickDimmed, unitPickFor } from "./unitPick";

function unit(id: string, at: { x: number; y: number }, allegiance: "pc" | "npc"): Combatant {
  return {
    id,
    kind: allegiance === "pc" ? "mech" : "npc",
    name: id,
    pos: squareCell(at.x, at.y),
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** The picker at (0,0); A and B adjacent to (5,5); FAR out of reach. */
function fight(): EncounterState {
  const s = emptyEncounter("e", "e", "2d-square");
  const cs = [unit("boss", { x: 0, y: 0 }, "npc"), unit("A", { x: 5, y: 4 }, "pc"), unit("B", { x: 6, y: 5 }, "pc"), unit("FAR", { x: 12, y: 12 }, "pc")];
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])), order: cs.map((c) => c.id) };
}

const PICK: EffectAtom = {
  op: "choose_from_area",
  prompt: "victim",
  in: { shape: "disk", size: 1, origin: "site", select: "character" },
  as: "target",
  effect: [{ op: "add_status", status: "Marked", target: "target" }],
};

function promptFor(state: EncounterState, atom: EffectAtom = PICK): PromptRequest {
  try {
    interpretEffect([atom], { state, actors: { self: "boss", attacker: "boss", target: "boss" }, site: squareCell(5, 5), dice: scriptedDiceSource([]), choices: promptingChoices(undefined) });
  } catch (sig) {
    if (!(sig instanceof NeedsDecisionSignal)) throw sig;
    return { who: "boss", promptId: sig.promptId, prompt: sig.prompt, options: sig.options, answerKind: sig.answerKind, intent: { type: "request_activate", actor: "boss", action: "x" } };
  }
  throw new Error("expected a prompt");
}

describe("a combatant prompt's board pick", () => {
  test("rings exactly the candidates and dims every other unit, the picker included", () => {
    const state = fight();
    const pick = unitPickFor(promptFor(state))!;
    expect(pick).toEqual({ promptId: "victim", ids: ["A", "B"], multi: false });
    expect([...unitPickDimmed(state, pick)].sort()).toEqual(["FAR", "boss"]);
  });

  test("any other answer kind arms nothing", () => {
    const prompt: PromptRequest = { who: "boss", promptId: "p", prompt: "pick", options: [{ id: "a", label: "a" }], intent: { type: "request_activate", actor: "boss", action: "x" } };
    expect(unitPickFor(prompt)).toBeNull();
    expect(unitPickFor({ ...prompt, answerKind: "cell" })).toBeNull();
  });
});

describe("a combatants prompt's multi-pick (`count: \"any\"`, Logic Bomb)", () => {
  const MULTI: EffectAtom = { ...(PICK as Extract<EffectAtom, { op: "choose_from_area" }>), count: "any" };

  test("arms a multi pick over the same candidates", () => {
    expect(unitPickFor(promptFor(fight(), MULTI))).toEqual({ promptId: "victim", ids: ["A", "B"], multi: true });
  });

  test("a click toggles a unit, kept in candidate order, and the answer joins them", () => {
    const pick = unitPickFor(promptFor(fight(), MULTI))!;
    const both = togglePicked(pick, togglePicked(pick, [], "B"), "A");
    expect(both).toEqual(["A", "B"]);
    expect(togglePicked(pick, both, "A")).toEqual(["B"]);
    expect(unitPickAnswer(both)).toBe("A,B");
    expect(unitPickAnswer([])).toBe("");
  });

  test("the banner names the picks so far", () => {
    const pick = unitPickFor(promptFor(fight(), MULTI))!;
    expect(unitPickBanner({ pick, title: "t", names: ["Ronin"] }).sub).toContain("PICKED: RONIN");
    expect(unitPickBanner({ pick, title: "t" }).sub).toContain("PICKED: NONE");
  });

  test("the answer replays: each picked unit, and only those, runs the body", () => {
    const r = interpretEffect([MULTI], {
      state: fight(),
      actors: { self: "boss", attacker: "boss", target: "boss" },
      site: squareCell(5, 5),
      dice: scriptedDiceSource([]),
      choices: promptingChoices({ victim: unitPickAnswer(["B"]) }),
    });
    expect(r.steps.filter((s) => s.op === "status_add").map((s) => (s as { target: string }).target)).toEqual(["B"]);
  });
});
