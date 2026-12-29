/**
 * Entry test — `mw_kraul_rifle` (Kraul Rifle, Long Rim, Atlas LL1): Main CQB, Range 8, 1d6 Kinetic,
 * Inaccurate. "On hit: your target is impaled by this weapon's harpoon-like projectile. Any time
 * after your target takes any action or movement during their next turn, you can reel in the line
 * and boost as a reaction, moving toward that target by the most direct route possible. They must
 * then pass a HULL save or be knocked PRONE; succeed or fail, this effect ends. The line snaps if
 * your target teleports."
 *
 * The scene runs through `refereeIntent`/`refereeCommand`: Whiz (W, at 0,0) carries the rifle,
 * frozen from long-rim-data's shape, and Ronin (R, at 6,0) is the target. Whiz hits on its own turn;
 * on Ronin's next turn, after Ronin moves, Whiz reels in (`Kraul Line#Reel In`), boosts 4 toward
 * Ronin, and Ronin saves Hull or falls Prone. Each wrong carrier (not yet acted, the wrong turn,
 * another attacker's impale, an expired impale, an impale landed this turn) is refused.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  KRAUL_IMPALED_STATUS,
  KRAUL_LINE_STATUS,
  squareCell,
  type Combatant,
  type EncounterCommand,
  type EncounterState,
  type ResolvedStep,
  type StatusInstance,
  type WeaponProfile,
  weaponInstanceKey,
} from "@lancer-vtt/domain";
import type { GenericResolutionIntent, OverlayEntry, RawWeapon, RefereePlan } from "@lancer-vtt/rules";
import { checkBudget, enumerateActions, freezeWeaponProfile, intentCost, refereeCommand, refereeIntent, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_kraul_rifle";
const REEL_IN = `${KRAUL_LINE_STATUS}#Reel In`;
const BLINK = "test_blink";

/** long-rim-data's `mw_kraul_rifle`, the fields the freeze reads. */
const KRAUL_RAW: RawWeapon = {
  id: ENTITY_ID,
  name: "Kraul Rifle",
  mount: "Main",
  type: "CQB",
  damage: [{ type: "Kinetic", val: "1d6" }],
  range: [{ type: "Range", val: 8 }],
  tags: [{ id: "tg_inaccurate" }],
};
const KRAUL: WeaponProfile = freezeWeaponProfile(KRAUL_RAW, "fallback", "mount:0");

const W = "whiz";
const R = "ronin";
const X = "xeno";

const overlay: Record<string, OverlayEntry> = {
  ...SEED_OVERLAY,
  [ENTITY_ID]: loadEntry(ENTITY_ID),
  [KRAUL_IMPALED_STATUS]: loadEntry(KRAUL_IMPALED_STATUS),
  [KRAUL_LINE_STATUS]: loadEntry(KRAUL_LINE_STATUS),
  // A teleport atom for the snap case: Ronin's own free blink.
  [BLINK]: { id: BLINK, effects: [{ kind: "action", activation: "free", effect: [{ op: "teleport", dist: 3 }] }] },
};

const apply = (s: EncounterState, cmd: EncounterCommand): EncounterState => unwrap(applyEncounter(s, cmd)).state;
const ctx = (dice: number[] = []) => ({ actorId: "authority", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] });

const settled = (plan: RefereePlan): EncounterState => {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
};

/** Whiz (PC), Ronin (NPC: Hull 0, a blink, teleport 3) and Xeno (an NPC with its own rifle), with no turn yet. */
function arenaOf(): EncounterState {
  const ronin: Combatant = combatant(R, { allegiance: "npc", pos: squareCell(6, 0), pilotEffectIds: [BLINK] });
  return arena(
    combatant(W, { weapons: [KRAUL], pos: squareCell(0, 0) }),
    { ...ronin, base: { ...ronin.base, hull: 0, teleport: { range: 3 } } },
    combatant(X, { allegiance: "npc", weapons: [KRAUL], pos: squareCell(0, 3) }),
  );
}

/** `attacker` fires the rifle at Ronin; `dice` is d20, Inaccurate's d6, then the 1d6 damage. */
function fire(state: EncounterState, args: { dice: number[]; attacker?: string; reaction?: true }): RefereePlan {
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: args.attacker ?? W,
    target: { kind: "unit", id: R },
    weapon: weaponInstanceKey(KRAUL),
    accuracy: 0,
    ...(args.reaction ? { reaction: true } : {}),
    choices: { [`brace:${R}`]: "decline" },
  };
  return refereeIntent(state, intent as GenericResolutionIntent, ctx(args.dice));
}

/** Whiz takes its turn and ends it without attacking, so an NPC may go. */
const afterWhizPasses = (): EncounterState =>
  apply(apply(arenaOf(), { type: "activate_unit", actorId: "gm", combatantId: W }), { type: "end_turn", actorId: "gm", combatantId: W });

/** Whiz's turn: Whiz hits Ronin (d20 18, Inaccurate 1, damage 3), and Whiz ends its turn. */
function impaledAfterWhizTurn(): EncounterState {
  let s = apply(arenaOf(), { type: "activate_unit", actorId: "gm", combatantId: W });
  s = settled(fire(s, { dice: [18, 1, 3] }));
  return apply(s, { type: "end_turn", actorId: "gm", combatantId: W });
}

/** Ronin's next turn, after Ronin has moved one space (to 7,0). */
function roninActed(): EncounterState {
  let s = apply(impaledAfterWhizTurn(), { type: "activate_unit", actorId: "gm", combatantId: R });
  s = apply(s, { type: "move_token", actorId: "gm", combatantId: R, to: squareCell(7, 0) });
  return s;
}

const reelIn = (state: EncounterState, dice: number[], actor = W): RefereePlan =>
  refereeIntent(state, { type: "request_activate", actor, action: REEL_IN, target: R } as RequestActivate as GenericResolutionIntent, ctx(dice));

const statusOf = (state: EncounterState, id: string, name: string): StatusInstance | undefined => state.combatants[id]!.statuses.find((s) => s.name === name);
const stepsOf = (c: EncounterCommand): ResolvedStep[] => (c.type === "apply_resolved" ? c.steps : c.type === "batch" ? c.commands.flatMap(stepsOf) : []);

describe("mw_kraul_rifle — the impale, the reel-in, the snap", () => {
  test("the entries: the hit plants both ends; the line carries the reel-in", () => {
    expect(loadEntry(ENTITY_ID)).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true },
          effect: [
            { op: "add_status", status: KRAUL_IMPALED_STATUS, target: "target", until: { kind: "turn", edge: "end", who: "target" } },
            { op: "add_status", status: KRAUL_LINE_STATUS, target: "self", until: { kind: "turn", edge: "end", who: "partner" }, partner: "target" },
          ],
        },
      ],
    });
    expect(loadEntry(KRAUL_IMPALED_STATUS)).toEqual({ id: KRAUL_IMPALED_STATUS, effects: [] });
    expect(loadEntry(KRAUL_LINE_STATUS)).toEqual({
      id: KRAUL_LINE_STATUS,
      effects: [
        {
          kind: "action",
          activation: "reaction",
          name: "Reel In",
          condition: {
            op: "and",
            preds: [
              { op: "has_status", who: "target", status: KRAUL_IMPALED_STATUS, source: { actor: "self" }, appliedBefore: "this_turn" },
              { op: "acted_this_turn", who: "target" },
            ],
          },
          effect: [
            { op: "move_self_toward_target", dist: { stat: "speed" }, toward: "target", provokesReactions: true },
            { op: "force_save", actor: "target", stat: "hull", on_fail: [{ op: "add_status", status: "Prone", target: "target", until: { kind: "until_removed" } }] },
            { op: "remove_status", status: KRAUL_IMPALED_STATUS, target: "target" },
            { op: "remove_status", status: KRAUL_LINE_STATUS, target: "self" },
          ],
        },
      ],
    });
  });

  test("the freeze carries long-rim-data's numbers, and the carrier convention holds", () => {
    expect(KRAUL).toMatchObject({ id: ENTITY_ID, damage: { count: 1, sides: 6, type: "kinetic" }, range: [{ kind: "range", val: 8 }] });
    expect(verifyEntryCarrier({ state: arenaOf(), combatantId: W, entryId: ENTITY_ID })).toEqual({ ok: true, kind: "weapon" });
  });

  describe("10.2 the impale", () => {
    test("a hit impales Ronin (sourced by Whiz) and ties the line to Whiz (partnered to Ronin)", () => {
      const s = apply(arenaOf(), { type: "activate_unit", actorId: "gm", combatantId: W });
      const after = settled(fire(s, { dice: [18, 1, 3] }));
      expect(statusOf(after, R, KRAUL_IMPALED_STATUS)).toMatchObject({ source: W, expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: s.activation.turnOrdinal });
      expect(statusOf(after, W, KRAUL_LINE_STATUS)).toMatchObject({ partner: R, expiry: { kind: "turn", edge: "end", who: "partner" } });
    });

    test("a miss impales nothing", () => {
      const s = apply(arenaOf(), { type: "activate_unit", actorId: "gm", combatantId: W });
      const after = settled(fire(s, { dice: [2, 1] }));
      expect(statusOf(after, R, KRAUL_IMPALED_STATUS)).toBeUndefined();
      expect(statusOf(after, W, KRAUL_LINE_STATUS)).toBeUndefined();
    });

    test("it survives Whiz's turn end and comes off, both ends, at the end of Ronin's next turn", () => {
      let s = impaledAfterWhizTurn();
      expect(statusOf(s, R, KRAUL_IMPALED_STATUS)).toBeDefined();
      s = apply(s, { type: "activate_unit", actorId: "gm", combatantId: R });
      s = settled(refereeCommand(s, { type: "end_turn", actorId: "gm", combatantId: R }, ctx()));
      expect(statusOf(s, R, KRAUL_IMPALED_STATUS)).toBeUndefined();
      expect(statusOf(s, W, KRAUL_LINE_STATUS)).toBeUndefined();
    });

    test("an impale landed on Ronin's own turn (an Overwatch shot) lasts through that turn's end", () => {
      // Ronin walks into Whiz's threat (CQB, 1) and Whiz Overwatches it.
      let s = apply(afterWhizPasses(), { type: "activate_unit", actorId: "gm", combatantId: R });
      s = apply(s, { type: "place_token", actorId: "gm", combatantId: R, to: squareCell(1, 0) });
      s = settled(fire(s, { dice: [18, 1, 3], reaction: true }));
      expect(statusOf(s, R, KRAUL_IMPALED_STATUS)).toBeDefined();
      s = settled(refereeCommand(s, { type: "end_turn", actorId: "gm", combatantId: R }, ctx()));
      expect(statusOf(s, R, KRAUL_IMPALED_STATUS)).toBeDefined();
      expect(statusOf(s, W, KRAUL_LINE_STATUS)).toBeDefined();
    });

    test("a teleport atom by Ronin snaps the line: both ends come off", () => {
      let s = apply(impaledAfterWhizTurn(), { type: "activate_unit", actorId: "gm", combatantId: R });
      const blink: RequestActivate = { type: "request_activate", actor: R, action: BLINK, choices: { [`teleport:${R}`]: "9,0" } };
      s = settled(refereeIntent(s, blink as GenericResolutionIntent, ctx()));
      expect(s.combatants[R]!.pos).toMatchObject({ x: 9, y: 0 });
      expect(statusOf(s, R, KRAUL_IMPALED_STATUS)).toBeUndefined();
      expect(statusOf(s, W, KRAUL_LINE_STATUS)).toBeUndefined();
    });

    test("a frame teleport (teleport_token) by Ronin snaps it too; each removal carries its instance for the undo", () => {
      const before = apply(impaledAfterWhizTurn(), { type: "activate_unit", actorId: "gm", combatantId: R });
      const plan = refereeCommand(before, { type: "teleport_token", actorId: "gm", combatantId: R, to: squareCell(9, 0) }, ctx());
      const s = settled(plan);
      expect(statusOf(s, R, KRAUL_IMPALED_STATUS)).toBeUndefined();
      expect(statusOf(s, W, KRAUL_LINE_STATUS)).toBeUndefined();
      const snap = plan.entries.flatMap((e) => stepsOf(e.command)).filter((st) => st.op === "status_remove");
      expect(snap.map((st) => st.op === "status_remove" && [st.target, st.status, st.source ?? st.partner])).toEqual([
        [R, KRAUL_IMPALED_STATUS, W],
        [W, KRAUL_LINE_STATUS, W],
      ]);
    });

    test("GM placement (place_token) is not a teleport: the line holds", () => {
      const before = apply(impaledAfterWhizTurn(), { type: "activate_unit", actorId: "gm", combatantId: R });
      const s = settled(refereeCommand(before, { type: "place_token", actorId: "gm", combatantId: R, to: squareCell(9, 0) }, ctx()));
      expect(statusOf(s, R, KRAUL_IMPALED_STATUS)).toBeDefined();
    });
  });

  describe("10.3 the reel-in", () => {
    test("on Ronin's next turn, after it moves, Whiz may take it as a reaction (1/round, named)", () => {
      const cost = intentCost({ type: "request_activate", actor: W, action: REEL_IN, target: R }, overlay);
      expect(cost).toMatchObject({ reaction: true, reactionId: REEL_IN });
      expect(checkBudget(roninActed(), cost).ok).toBe(true);
    });

    test("the row: a STATUS reaction under Kraul Line, routed as a reaction, that picks its target on the board", () => {
      const s = roninActed();
      const row = enumerateActions({ combatant: s.combatants[W]!, compendium: loadCoreCompendium(), overlay, state: s }).find((r) => r.id === REEL_IN);
      expect(row).toMatchObject({ name: "Reel In", sourceName: KRAUL_LINE_STATUS, cost: "Reaction", route: "reaction", targeting: "single", resolvable: true });
    });

    test("FAILED save: Whiz boosts its Speed toward Ronin, Ronin falls Prone, and both ends come off", () => {
      const plan = reelIn(roninActed(), [1]);
      const after = settled(plan);
      expect(after.combatants[W]!.pos).toMatchObject({ x: 4, y: 0 });
      expect(statusOf(after, R, "Prone")).toBeDefined();
      expect(statusOf(after, R, KRAUL_IMPALED_STATUS)).toBeUndefined();
      expect(statusOf(after, W, KRAUL_LINE_STATUS)).toBeUndefined();
      expect(after.activation.reactionSlot[W]).toBe(0);
      expect(after.activation.reactionUses[W]).toMatchObject({ [REEL_IN]: 1 });
    });

    test("PASSED save: Whiz still boosts, Ronin stays up, and the effect ends all the same", () => {
      const after = settled(reelIn(roninActed(), [20]));
      expect(after.combatants[W]!.pos).toMatchObject({ x: 4, y: 0 });
      expect(statusOf(after, R, "Prone")).toBeUndefined();
      expect(statusOf(after, R, KRAUL_IMPALED_STATUS)).toBeUndefined();
      expect(statusOf(after, W, KRAUL_LINE_STATUS)).toBeUndefined();
    });

    describe("wrong carrier: refused, nothing moves", () => {
      const refused = (plan: RefereePlan) => {
        expect(plan.rejection?.message).toContain("can't use this now");
        expect(plan.entries).toHaveLength(0);
      };

      test("Ronin has not yet acted or moved", () => {
        refused(reelIn(apply(impaledAfterWhizTurn(), { type: "activate_unit", actorId: "gm", combatantId: R }), [1]));
      });

      test("the wrong turn: Xeno's, after Xeno moves", () => {
        let s = apply(impaledAfterWhizTurn(), { type: "activate_unit", actorId: "gm", combatantId: X });
        s = apply(s, { type: "move_token", actorId: "gm", combatantId: X, to: squareCell(1, 3) });
        refused(reelIn(s, [1]));
      });

      test("another attacker's impale: Xeno hit Ronin, Whiz carries a line of its own to nobody", () => {
        let s = apply(afterWhizPasses(), { type: "activate_unit", actorId: "gm", combatantId: X });
        s = settled(fire(s, { dice: [18, 1, 3], attacker: X }));
        s = apply(s, { type: "end_turn", actorId: "gm", combatantId: X });
        const strayLine: StatusInstance = { name: KRAUL_LINE_STATUS, expiry: { kind: "until_removed" }, source: W, partner: R };
        s = { ...s, combatants: { ...s.combatants, [W]: { ...s.combatants[W]!, statuses: [strayLine] } } };
        s = apply(s, { type: "activate_unit", actorId: "gm", combatantId: R });
        s = apply(s, { type: "move_token", actorId: "gm", combatantId: R, to: squareCell(7, 0) });
        refused(reelIn(s, [1]));
        // Xeno's own line is the one that reels.
        expect(settled(reelIn(s, [1], X)).combatants[R]!.statuses.some((st) => st.name === "Prone")).toBe(true);
      });

      test("an impale landed this turn (Overwatch on Ronin's own turn) waits for its following turn", () => {
        let s = apply(afterWhizPasses(), { type: "activate_unit", actorId: "gm", combatantId: R });
        s = apply(s, { type: "move_token", actorId: "gm", combatantId: R, to: squareCell(5, 0) });
        s = apply(s, { type: "place_token", actorId: "gm", combatantId: R, to: squareCell(1, 0) });
        s = settled(fire(s, { dice: [18, 1, 3], reaction: true }));
        refused(reelIn(s, [1]));
        // Ronin's following turn, after it moves, the line reels.
        s = settled(refereeCommand(s, { type: "end_turn", actorId: "gm", combatantId: R }, ctx()));
        for (const id of [X, "round", W]) {
          if (id === "round") s = settled(refereeCommand(s, { type: "end_round", actorId: "gm" }, ctx()));
          else {
            s = apply(s, { type: "activate_unit", actorId: "gm", combatantId: id });
            s = settled(refereeCommand(s, { type: "end_turn", actorId: "gm", combatantId: id }, ctx()));
          }
        }
        s = apply(s, { type: "activate_unit", actorId: "gm", combatantId: R });
        s = apply(s, { type: "move_token", actorId: "gm", combatantId: R, to: squareCell(2, 0) });
        expect(settled(reelIn(s, [1])).combatants[R]!.statuses.some((st) => st.name === "Prone")).toBe(true);
      });

      test("an expired impale: after Ronin's next turn ends, Whiz has no line to reel", () => {
        let s = roninActed();
        s = settled(refereeCommand(s, { type: "end_turn", actorId: "gm", combatantId: R }, ctx()));
        const plan = reelIn(s, [1]);
        expect(plan.rejection?.message).toContain(`does not carry "${REEL_IN}"`);
      });
    });
  });
});
