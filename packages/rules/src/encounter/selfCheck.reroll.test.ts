/**
 * **Reroll replacements on a check** (`event-engine-to-hit` 2.2, 2.4; R6, R7). A `force_save`'s
 * failed save is a `check` event; each `on: "check"` replacement the saver carries is offered in the
 * F2a order under its own source-qualified prompt id, a reroll's new result stands, and a later
 * source sees that new result. The spend a `perRound` source makes is recorded after the save.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, resourceCapKey, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { interpretEffect, NeedsDecisionSignal, promptingChoices, SEED_OVERLAY, type EffectAtom, type OverlayEntry } from "./effects";
import { rerollPromptId } from "./selfCheck";

const NHP: OverlayEntry = { id: "t_test_nhp:1", effects: [{ kind: "replacement", name: "Test NHP", on: "check", check: "save_check", instead: { op: "reroll", perRound: true } }] };
const LUCK: OverlayEntry = { id: "Test Luck", effects: [{ kind: "replacement", name: "Test Luck", on: "check", check: "save_check", instead: { op: "reroll" } }] };
const OVERLAY = { ...SEED_OVERLAY, [NHP.id]: NHP, [LUCK.id]: LUCK };
const SAVE: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };

/** B saves HULL 10 against DC 15, carrying the NHP as a talent and, when `luck`, a second source as a status. */
function board(opts: { luck?: boolean } = {}): EncounterState {
  const unit = (id: string, over: Partial<Combatant> = {}): Combatant => ({
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, hull: 10, agility: 10, systems: 10, engineering: 10, attackBonus: 0, ...over.base },
    current: { hp: 10, heat: 0 },
    statuses: over.statuses ?? [],
  });
  let s = emptyEncounter("enc", "Arena");
  const b = unit("B", { base: { ...unit("x").base, pilotEffectIds: [NHP.id] }, statuses: opts.luck ? [{ name: LUCK.id, expiry: { kind: "until_removed" } }] : [] });
  for (const c of [unit("A"), b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

const NHP_PROMPT = rerollPromptId({ source: NHP.id, roller: "B", stat: "hull" });
const LUCK_PROMPT = rerollPromptId({ source: LUCK.id, roller: "B", stat: "hull" });

function save(state: EncounterState, dice: number[], choices: Record<string, string>) {
  return interpretEffect([SAVE], { state, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource(dice), overlay: OVERLAY, choices: promptingChoices(choices) });
}

/** The prompt id a halted save asks under. */
function asked(run: () => unknown): string {
  try {
    run();
  } catch (sig) {
    if (sig instanceof NeedsDecisionSignal) return sig.promptId;
    throw sig;
  }
  throw new Error("expected a reroll prompt");
}

describe("a force_save's reroll replacements", () => {
  test("R7: the save is recorded before the round's spend", () => {
    const r = save(board(), [4, 16], { [NHP_PROMPT]: "reroll" });
    expect(r.steps.map((s) => s.op)).toEqual(["save", "resource_delta"]);
    expect(r.steps[0]).toMatchObject({ op: "save", d20: 16, result: "pass" });
    expect(r.steps[1]).toEqual({ op: "resource_delta", target: "B", key: resourceCapKey(NHP.id), delta: 1 });
  });

  test("2.4: two sources are both offered, each under its own prompt id, the talent's before the status's", () => {
    const state = board({ luck: true });
    expect(asked(() => save(state, [4], {}))).toBe(NHP_PROMPT);
    expect(asked(() => save(state, [4, 3], { [NHP_PROMPT]: "reroll" }))).toBe(LUCK_PROMPT);
    const r = save(state, [4, 3, 16], { [NHP_PROMPT]: "reroll", [LUCK_PROMPT]: "reroll" });
    expect(r.steps.map((s) => s.op)).toEqual(["save", "resource_delta"]);
    expect(r.steps[0]).toMatchObject({ d20: 16, result: "pass" });
  });

  test("2.4: neither source applies twice — two rerolls at most, then the last roll stands", () => {
    // A third d20 would exhaust the scripted dice and throw.
    const r = save(board({ luck: true }), [4, 3, 2], { [NHP_PROMPT]: "reroll", [LUCK_PROMPT]: "reroll" });
    expect(r.steps[0]).toMatchObject({ d20: 2, result: "fail" });
  });

  test("a pass is offered nothing", () => {
    const r = save(board({ luck: true }), [16], {});
    expect(r.steps).toEqual([expect.objectContaining({ op: "save", d20: 16, result: "pass" })]);
  });
});
