/**
 * Entry test — `t_spaceborn:2` (Sea Legs): "1/round, when your mech is involuntarily moved by another
 * character's attack or by failing a save forced by another character, you can choose the direction
 * you move. Additionally, when your mech clears Prone, you may move 2 spaces in any direction as a
 * free action. This movement ignores engagement and doesn't provoke reactions."
 *
 * - A Knockback 2 hit on the carrier asks it where it lands: the spaces 2 away in each direction and
 *   where the push would put it. A different pick lands there and spends the round's use, so a
 *   second push that round goes as authored; picking the pushed space spends nothing.
 * - Standing up from Prone leaves `Sea Legs`, whose free action moves it 2, past engagement.
 * - The wrong carriers do neither: rank 1 only, and the entity out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, involuntaryHeadingPromptId, moveSpacesPromptId, refereeCommand, resolve, resolveActivate, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_spaceborn:2";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), "Sea Legs": loadEntry("Sea Legs") };
const RAM_RIFLE: WeaponProfile = { id: "mw_rifle", name: "Rifle", type: "Rifle", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], tags: [{ id: "tg_knockback", val: 2 }], ap: false, overkill: false, reliable: 0 };

/** A (mid-turn, Knockback 2 rifle) at (0,5) shoots B (the carrier, an NPC so it isn't offered Brace) at (4,5). */
function shot(pilot: string[] = [ENTITY_ID]): EncounterState {
  const s = arena(combatant("A", { pos: squareCell(0, 5), weapons: [RAM_RIFLE] }), combatant("B", { allegiance: "npc", pos: squareCell(4, 5), evasion: 5, pilotEffectIds: pilot }));
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

function fire(state: EncounterState, args: { choices?: Record<string, string>; overlay?: Record<string, OverlayEntry> } = {}) {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: RAM_RIFLE.id, accuracy: 0, ...(args.choices ? { choices: args.choices } : {}) };
  return resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "A", effects: { overlay: args.overlay ?? OVERLAY, interactive: true } });
}
const land = (state: EncounterState, r: ReturnType<typeof fire>) => {
  if (r.kind !== "resolved") throw new Error(r.kind);
  return unwrap(applyEncounter(state, r.command)).state;
};

describe("t_spaceborn:2 — Sea Legs picks where a push lands, 1/round", () => {
  test("a Knockback 2 hit asks B where it lands: 2 away in each direction, the pushed space marked", () => {
    const r = fire(shot());
    if (r.kind !== "needs_decision") throw new Error(r.kind);
    expect(r.promptId).toBe(involuntaryHeadingPromptId("B"));
    expect(r.who).toBe("B");
    expect(r.answerKind).toBe("cell");
    const byId = new Map(r.options.map((o) => [o.id, o.label]));
    expect(byId.get("6,5")).toBe("6,5 (as pushed)");
    expect(byId.has("2,5")).toBe(true); // back toward the attacker
    expect(byId.has("4,3")).toBe(true);
    expect(byId.has("5,5")).toBe(false);
  });

  test("a different pick lands B there and spends the round's use; the next push that round goes as authored", () => {
    const first = land(shot(), fire(shot(), { choices: { [involuntaryHeadingPromptId("B")]: "4,3" } }));
    expect(first.combatants.B!.pos).toEqual(squareCell(4, 3));
    const second = fire(first);
    expect(second.kind).toBe("resolved");
    expect(land(first, second).combatants.B!.pos).toEqual(squareCell(6, 3)); // Knockback 2 away from A, unasked
  });

  test("picking the pushed space spends nothing", () => {
    const s = land(shot(), fire(shot(), { choices: { [involuntaryHeadingPromptId("B")]: "6,5" } }));
    expect(s.combatants.B!.pos).toEqual(squareCell(6, 5));
    expect(fire(s).kind).toBe("needs_decision");
  });

  test("rank 1 only, or the entity out of the overlay: no ask, the push goes as authored", () => {
    expect(land(shot([]), fire(shot([]))).combatants.B!.pos).toEqual(squareCell(6, 5));
    expect(land(shot(), fire(shot(), { overlay: SEED_OVERLAY })).combatants.B!.pos).toEqual(squareCell(6, 5));
  });
});

describe("t_spaceborn:2 — standing up from Prone leaves a free 2-space move", () => {
  /** B, Prone on its own turn at (0,0), engaged by hostile E at (1,0). */
  function proneTurn(pilot: string[] = [ENTITY_ID]): EncounterState {
    const s = arena(
      combatant("B", { pos: squareCell(0, 0), pilotEffectIds: pilot, statuses: [{ name: "Prone", expiry: { kind: "until_removed" } }] }),
      combatant("E", { allegiance: "npc", pos: squareCell(1, 0) }),
    );
    return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "B" })).state;
  }
  const standUp = (state: EncounterState, overlay: Record<string, OverlayEntry> = OVERLAY) => {
    const plan = refereeCommand(state, { type: "stand_up", actorId: "gm", combatantId: "B" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    if (plan.rejection !== undefined) throw new Error(plan.rejection.message);
    return plan.finalState;
  };
  const names = (s: EncounterState) => s.combatants.B!.statuses.map((x) => x.name);

  test("standing up leaves Sea Legs until the turn ends", () => {
    const s = standUp(proneTurn());
    expect(names(s)).toEqual(["Sea Legs"]);
    expect(s.combatants.B!.statuses[0]!.expiry).toEqual({ kind: "this_turn" });
  });

  test("its free action moves B 2, past E's engagement, and takes the marker off", () => {
    const s = standUp(proneTurn());
    const r = resolveActivate({
      state: s,
      intent: { type: "request_activate", actor: "B", action: "Sea Legs#Sea Legs", choices: { [moveSpacesPromptId("B")]: "2,1" } },
      input: diceInputSource(scriptedDiceSource([])),
      effects: { overlay: OVERLAY, interactive: true },
    });
    if (r.kind !== "resolved") throw new Error(r.kind);
    const after = unwrap(applyEncounter(s, r.command)).state;
    expect(after.combatants.B!.pos).toEqual(squareCell(2, 1));
    expect(names(after)).toEqual([]);
  });

  test("rank 1 only, or the entity out of the overlay: standing up leaves nothing", () => {
    expect(names(standUp(proneTurn([])))).toEqual([]);
    expect(names(standUp(proneTurn(), SEED_OVERLAY))).toEqual([]);
  });
});
