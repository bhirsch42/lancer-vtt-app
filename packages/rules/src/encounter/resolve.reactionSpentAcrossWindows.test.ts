/**
 * **BC-059: one reaction per attack across its windows** (Core p.73: "You can only take one
 * reaction per turn"). A target that takes a to-hit outcome reaction (a Hunker-Down-shaped
 * replacement) is not then offered Brace in the same attack's damage window: every gate reads the
 * reactors with a `reaction_use` pending on the attack's ledger (`reactorsUsed`), not only the ones
 * spent before the attack started.
 *
 * Red-witnessed (2026-10-11) against the damage windows reading the reactors spent at the
 * sub-resolution's start (the pre-`955e2c96e` gate): Brace was offered after Hunker Down.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY, type LoadedOverlay } from "./effects";
import { TO_HIT_DECLINE_OPTION } from "./toHitReactionRegistry";
import { diceInputSource, resolve } from "./resolve";

const GM = "gm";
const HUNKER = "bc059_hunker";
const overlay: LoadedOverlay = {
  ...SEED_OVERLAY,
  [HUNKER]: { id: HUNKER, effects: [{ kind: "triggered", on: "attack", optional: true, name: "hunker_down", match: { family: "attack", hit: true }, effect: [] }] },
};
const GUN: WeaponProfile = { id: "mw_gun", name: "Gun", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };

function unit(id: string, x: number, base: Partial<Combatant["base"]> = {}): Combatant {
  return { id, kind: "mech", name: id, base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", ...base }, current: { hp: 20, heat: 0 }, statuses: [], pos: squareCell(x, 0) };
}

function arena(): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [unit("A", 0, { weapons: [GUN] }), unit("B", 5, { pilotEffectIds: [HUNKER] })]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "A" })).state;
}

/** A hit on B, answering the to-hit prompt with `toHit` and every later prompt with its first option; the prompts asked and the settled spends. */
function run(toHit: (options: string[]) => string) {
  const state = arena();
  const asked: string[] = [];
  const choices: Record<string, string> = {};
  for (let i = 0; i < 6; i++) {
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: GUN.id, accuracy: 0, choices };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 3])), effects: { overlay, interactive: true } });
    if (r.kind !== "needs_decision") return { asked, spent: r.kind === "resolved" ? r.reactionSpentBy : undefined };
    asked.push(r.promptId);
    const options = r.options.map((o) => o.id);
    choices[r.promptId] = asked.length === 1 ? toHit(options) : options[0]!;
  }
  throw new Error("the attack never settled");
}

describe("BC-059: a reactor spent in the to-hit window is not offered a damage-window reaction", () => {
  test("Hunker Down taken: no Brace offer; one reaction spent", () => {
    const { asked, spent } = run((options) => options.find((o) => o !== TO_HIT_DECLINE_OPTION)!);
    expect(asked).toEqual(["B#0:B"]);
    expect(spent).toEqual([{ combatantId: "B", name: "hunker_down" }]);
  });

  test("Hunker Down declined: Brace is still offered", () => {
    const { asked } = run(() => TO_HIT_DECLINE_OPTION);
    expect(asked).toEqual(["B#0:B", "brace:B"]);
  });
});
