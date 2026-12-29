/**
 * The browser's `"cell"` prompt pick (`board-pick-prompts` 2.1/2.2), driven off prompts the engine's own
 * area deploy raises, so the option and section shapes can't drift from what the room sends.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { deployObjectSitePromptId, interpretEffect, NeedsDecisionSignal, promptingChoices, scriptedDiceSource, type EffectAtom } from "@lancer-vtt/rules";
import type { PromptRequest, WireCell } from "@lancer-vtt/shared";
import { cellPickAnswerAt, cellPickFor, cellPickGhosts, cellPickKeys, cellPickNeedsConfirm, optionHighlight } from "./cellPick";

function unit(id: string, at: { x: number; y: number }): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    pos: squareCell(at.x, at.y),
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function fight(): EncounterState {
  const s = emptyEncounter("e", "e", "2d-square");
  return { ...s, combatants: { boss: unit("boss", { x: 0, y: 0 }), tgt: unit("tgt", { x: 5, y: 5 }) }, order: ["boss", "tgt"] };
}

/** Two Size-1 sections anywhere free in Burst 1 of the target, Earthshaker's shape. */
const DEBRIS: EffectAtom = {
  op: "deploy_object",
  name: "Debris",
  sectionCount: 2,
  kind: "object",
  armor: 0,
  objectProfile: { blocksMovement: true, blocksSight: false, cover: "hard" },
  groupId: "debris",
  within: { shape: "disk", size: 1, origin: "target" },
};

/** The prompt the room would send for the next unanswered section, given the answers so far. */
function promptFor(state: EncounterState, answers: Record<string, string>): PromptRequest {
  try {
    interpretEffect([DEBRIS], { state, actors: { self: "boss", attacker: "boss", target: "tgt" }, dice: scriptedDiceSource([]), choices: promptingChoices(answers) });
  } catch (sig) {
    if (!(sig instanceof NeedsDecisionSignal)) throw sig;
    return {
      who: sig.who ?? "boss",
      promptId: sig.promptId,
      prompt: sig.prompt,
      options: sig.options.map((o) => ({ id: o.id, label: o.label, ...(o.cell ? { cell: o.cell as WireCell } : {}) })),
      answerKind: sig.answerKind,
      ...(sig.section ? { section: { ...sig.section, placed: sig.section.placed as WireCell[] } } : {}),
      intent: { type: "request_activate", actor: "boss", action: "x" },
    };
  }
  throw new Error("expected a prompt");
}

describe("a cell prompt's board pick", () => {
  test("arms over exactly the prompt's legal spaces; a click on one answers with its option id, anywhere else answers nothing", () => {
    const state = fight();
    const pick = cellPickFor(promptFor(state, {}))!;
    expect(pick.promptId).toBe(deployObjectSitePromptId("debris", 0));
    expect(cellPickKeys(state, pick).size).toBe(8); // Burst 1 around (5,5), less the target's space
    expect(cellPickKeys(state, pick).has("5,5")).toBe(false);
    expect(cellPickAnswerAt(state, pick, { x: 4, y: 4 })).toBe("4,4");
    expect(cellPickAnswerAt(state, pick, { x: 5, y: 5 })).toBeNull(); // occupied
    expect(cellPickAnswerAt(state, pick, { x: 8, y: 8 })).toBeNull(); // outside the area
  });

  test("the first section answers on its click; the last stages for a confirm, ghosted beside the first", () => {
    const state = fight();
    const first = cellPickFor(promptFor(state, {}))!;
    expect(cellPickNeedsConfirm(first)).toBe(false);
    expect(cellPickGhosts(state, first, null)).toBeNull();

    const last = cellPickFor(promptFor(state, { [deployObjectSitePromptId("debris", 0)]: "4,4" }))!;
    expect(last.promptId).toBe(deployObjectSitePromptId("debris", 1));
    expect(cellPickNeedsConfirm(last)).toBe(true);
    expect(cellPickAnswerAt(state, last, { x: 4, y: 4 })).toBeNull(); // the first section's space is taken
    expect(cellPickGhosts(state, last, null)).toEqual({ cells: ["4,4"], size: 1 });
    const staged = { promptId: last.promptId, optionId: "6,6", cell: squareCell(6, 6) };
    expect(cellPickGhosts(state, last, staged)).toEqual({ cells: ["4,4", "6,6"], size: 1 });
    // A stale staging from an earlier prompt ghosts nothing.
    expect(cellPickGhosts(state, last, { ...staged, promptId: "old" })).toEqual({ cells: ["4,4"], size: 1 });
  });

  test("a single-cell prompt with no section (a place_adjacent tie) answers on the click", () => {
    const prompt: PromptRequest = {
      who: "boss",
      promptId: "place_adjacent:tgt",
      prompt: "Place tgt adjacent to boss",
      options: [{ id: "1,0", label: "1,0", cell: squareCell(1, 0) }, { id: "1,1", label: "1,1", cell: squareCell(1, 1) }],
      answerKind: "cell",
      intent: { type: "request_activate", actor: "boss", action: "x" },
    };
    const pick = cellPickFor(prompt)!;
    expect(cellPickNeedsConfirm(pick)).toBe(false);
    expect(cellPickAnswerAt(fight(), pick, { x: 1, y: 1 })).toBe("1,1");
  });

  test("any other answer kind arms nothing", () => {
    const prompt: PromptRequest = { who: "boss", promptId: "p", prompt: "pick", options: [{ id: "a", label: "a" }], intent: { type: "request_activate", actor: "boss", action: "x" } };
    expect(cellPickFor(prompt)).toBeNull();
    expect(cellPickFor({ ...prompt, answerKind: "combatant" })).toBeNull();
  });
});

describe("a decision-card option's board highlight", () => {
  test("a cell option ghosts its space, a combatant option rings its unit, anything else highlights nothing", () => {
    expect(optionHighlight("cell", { id: "4,4", label: "4,4", cell: squareCell(4, 4) })).toEqual({ cell: squareCell(4, 4) });
    expect(optionHighlight("combatant", { id: "grunt", label: "Grunt" })).toEqual({ unitId: "grunt" });
    expect(optionHighlight(undefined, { id: "brace", label: "Brace" })).toBeNull();
    expect(optionHighlight("direction", { id: "x", label: "x" })).toBeNull();
  });
});
