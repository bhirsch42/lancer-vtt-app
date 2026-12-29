/**
 * Entry test — `t_skirmisher:[rules text omitted]
 * , e.g. from Overwatch), you may move 2 spaces. This movement ignores engagement and
 * doesn't provoke reactions."
 *
 * A Skirmish declared by the carrier asks `lockbreaker` (no move / before / after). "before"
 * moves the attacker to a picked space a 2-space move reaches, past the engaging B, ahead of the roll; "after" once the attack
 * has resolved, "no" not at all. The wrong carriers ask nothing: an Improvised Attack, a carrier
 * with only rank 1, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { squareCell, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, moveSpacesPromptId, resolve, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const RIFLE: WeaponProfile = { id: "mw_rifle", name: "Rifle", type: "Rifle", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };

/** A (both ranks) at (0,0), engaged by B at (1,0); the target C at (5,0). */
function fixture(pilotEffectIds: string[] = ["t_skirmisher:1", "t_skirmisher:2"]) {
  return arena(
    combatant("A", { pos: squareCell(0, 0), weapons: [RIFLE], attackBonus: 2, pilotEffectIds }),
    combatant("B", { allegiance: "npc", pos: squareCell(1, 0) }),
    combatant("C", { allegiance: "npc", pos: squareCell(5, 0), evasion: 5 }),
  );
}

const overlayWith = (...ids: string[]): Record<string, OverlayEntry> => ({ ...SEED_OVERLAY, ...Object.fromEntries(ids.map((id) => [id, loadEntry(id)])) });
const OVERLAY = overlayWith("t_skirmisher:1", "t_skirmisher:2");

function attack(args: { choices?: Record<string, string>; to?: string; improvised?: boolean; pilot?: string[]; overlay?: Record<string, OverlayEntry> }) {
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "A",
    target: { kind: "unit", id: args.improvised ? "B" : "C" },
    weapon: args.improvised ? "act_improvised_attack" : RIFLE.id,
    accuracy: 0,
    ...(args.choices || args.to ? { choices: { ...args.choices, ...(args.to ? { [moveSpacesPromptId("A")]: args.to } : {}) } } : {}),
  };
  return resolve({ state: fixture(args.pilot), intent, input: diceInputSource(scriptedDiceSource([15, 3, 15, 3])), actorId: "A", effects: { overlay: args.overlay ?? OVERLAY, interactive: true } });
}

const moves = (steps: readonly ResolvedStep[]) => steps.filter((s) => s.op === "move" && s.target === "A");
const indexOf = (steps: readonly ResolvedStep[], op: string) => steps.findIndex((s) => s.op === op);

describe("t_skirmisher:2 — Lockbreaker's move 2 before or after a Skirmish", () => {
  test("declaring a Skirmish asks the lockbreaker choice", () => {
    const r = attack({});
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe("lockbreaker");
    expect(r.options.map((o) => o.id)).toEqual(["no", "before", "after"]);
  });

  test("before: A walks 2 off B, past engagement, ahead of the roll", () => {
    const asked = attack({ choices: { lockbreaker: "before" } });
    if (asked.kind !== "needs_decision") throw new Error(asked.kind);
    expect(asked.answerKind).toBe("cell");
    const r = resolvedOrThrow(attack({ choices: { lockbreaker: "before" }, to: "0,2" }));
    expect(moves(r.command.steps)).toEqual([{ op: "move", target: "A", from: squareCell(0, 0), to: squareCell(0, 2) }]);
    expect(indexOf(r.command.steps, "move")).toBeLessThan(indexOf(r.command.steps, "to_hit"));
  });

  test("after: the move lands once the attack has resolved", () => {
    const r = resolvedOrThrow(attack({ choices: { lockbreaker: "after" }, to: "0,1" }));
    expect(moves(r.command.steps)).toEqual([{ op: "move", target: "A", from: squareCell(0, 0), to: squareCell(0, 1) }]);
    expect(indexOf(r.command.steps, "move")).toBeGreaterThan(indexOf(r.command.steps, "to_hit"));
  });

  test("no: nothing moves", () => {
    expect(moves(resolvedOrThrow(attack({ choices: { lockbreaker: "no" }, to: "0,2" })).command.steps)).toEqual([]);
  });

  test("an Improvised Attack is not a Skirmish, so it asks nothing", () => {
    const r = resolvedOrThrow(attack({ improvised: true, to: "0,2" }));
    expect(moves(r.command.steps)).toEqual([]);
  });

  test("a carrier with only rank 1 asks nothing", () => {
    const r = resolvedOrThrow(attack({ pilot: ["t_skirmisher:1"], choices: { lockbreaker: "before" }, to: "0,2" }));
    expect(moves(r.command.steps)).toEqual([]);
  });

  test("CONTROL — the entity out of the overlay asks nothing and moves nothing", () => {
    const r = resolvedOrThrow(attack({ overlay: overlayWith("t_skirmisher:1"), choices: { lockbreaker: "before" }, to: "0,2" }));
    expect(moves(r.command.steps)).toEqual([]);
  });
});
