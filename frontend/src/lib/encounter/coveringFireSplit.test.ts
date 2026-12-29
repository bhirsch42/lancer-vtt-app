/**
 * The browser's Covering Fire split pick (`landing-zone-full-automation` 5.2), driven off an offer the
 * engine's own checkpoint compiler builds, so the option format can't drift from what the room sends.
 */
import { describe, expect, test } from "bun:test";
import { customTerrainCell, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { compileMoveCheckpointOffers, scriptedDiceSource, SEED_OVERLAY, type LoadedOverlay, type MoveCheckpointContext } from "@lancer-vtt/rules";
import type { PromptRequest } from "@lancer-vtt/shared";
import { PICK_ALONG_PATH_OPTION, promptButtonOptions, splitAnswerAt, splitPickFor, splitPickSightlines } from "./coveringFireSplit";

function unit(id: string, at: { x: number; y: number; side: "pc" | "npc" }): Combatant {
  const { x, y, side } = at;
  return {
    id,
    kind: "mech",
    name: id === "beak" ? "Beakman" : "Assault",
    pos: squareCell(x, y),
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 6, size: 1, allegiance: side },
    current: { hp: 10, heat: 0 },
    statuses: id === "assault" ? [{ name: "Covering Fire Mark", source: "beak", expiry: { kind: "until_removed" } }] : [],
  };
}

/** The Mark's offer clause, as the core-rulebook entry authors it. */
const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  "Covering Fire Mark": {
    id: "Covering Fire Mark",
    effects: [{ kind: "triggered", name: "covering_fire", on: "move", match: { family: "move", distance: { ">": 1 } }, optional: true, effect: [] }],
  },
};

const PATH = [squareCell(10, 4), squareCell(11, 4), squareCell(12, 4), squareCell(13, 4)];

function fight(): EncounterState {
  const s = emptyEncounter("e", "e", "2d-square");
  return {
    ...s,
    combatants: { assault: unit("assault", { x: 10, y: 4, side: "npc" }), beak: unit("beak", { x: 12, y: 8, side: "pc" }) },
    activation: { ...s.activation, turn: { phase: "acting", actor: "assault", budget: { actions: 2, move: 6, spent: [] } as never } },
  };
}

/** The offer the room would send Beakman for the Assault's move along {@link PATH}. */
function offer(state: EncounterState): PromptRequest {
  const ctx: MoveCheckpointContext = {
    state,
    declaredMove: { moverId: "assault", from: PATH[0]!, to: PATH[3]!, path: PATH, spaces: 3 },
    choices: undefined,
    interactive: true,
    dice: scriptedDiceSource([]),
    overlay: OVERLAY,
  };
  const [o] = compileMoveCheckpointOffers(ctx);
  if (!o) throw new Error("no Covering Fire offer compiled");
  return { who: o.who(ctx), promptId: o.promptId(ctx), prompt: o.prompt(ctx), options: o.options, intent: { type: "request_move", combatantId: "assault", to: PATH[3]! } };
}

describe("the Covering Fire split pick", () => {
  test("the window folds the path cells into one pick button, and the pick is those cells in path order", () => {
    const state = fight();
    const p = offer(state);
    expect(promptButtonOptions(p.options).map((o) => o.id)).toEqual(["take", "decline", PICK_ALONG_PATH_OPTION]);
    expect(splitPickFor(p)).toEqual({ promptId: p.promptId, shooterId: "beak", moverId: "assault", cells: PATH.slice(1) });
  });

  test("a click on a path cell answers with an option the offer carries; a click off the path answers nothing", () => {
    const state = fight();
    const p = offer(state);
    const pick = splitPickFor(p)!;
    const answer = splitAnswerAt(state, pick, squareCell(12, 4));
    expect(answer).toBe("at:12,4");
    expect(p.options.map((o) => o.id)).toContain(answer!);
    expect(splitAnswerAt(state, pick, squareCell(12, 5))).toBeNull();
    expect(splitAnswerAt(state, pick, PATH[0]!)).toBeNull(); // the start is "take the shot"
  });

  test("each path cell is marked by what Beakman sees there: a wall between them hides that cell", () => {
    const open = fight();
    // A wall along y=5 from x=10 to x=12, just in front of the path: every line from Beakman (12,8)
    // to (11,4) crosses it, and (13,4) is seen past its end.
    const wall = customTerrainCell({ blocksSight: true, blocksMovement: true });
    const walled: EncounterState = { ...open, terrain: Object.fromEntries([10, 11, 12].map((x) => [`${x},5`, wall])) };
    const pick = splitPickFor(offer(open))!;
    const seen = (s: EncounterState) => Object.fromEntries(splitPickSightlines({ state: s, pick, overlay: OVERLAY }).map((l) => [l.key, l.visible]));
    expect(seen(open)).toEqual({ "11,4": true, "12,4": true, "13,4": true });
    expect(seen(walled)["11,4"]).toBe(false);
    expect(seen(walled)["13,4"]).toBe(true);
  });

  test("an offer with no path cells (any other prompt) opens no pick and keeps its buttons", () => {
    const plain: PromptRequest = { who: "x", promptId: "p", prompt: "?", options: [{ id: "a", label: "A" }], intent: { type: "request_move", combatantId: "x", to: squareCell(0, 0) } };
    expect(splitPickFor(plain)).toBeNull();
    expect(promptButtonOptions(plain.options)).toEqual(plain.options);
  });
});
