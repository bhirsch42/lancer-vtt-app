/**
 * The authored move-checkpoint reaction-offer compiler (`checkpointRegistry.ts`'s
 * `AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER`/`compileAuthoredMoveReactionOffers`), the SECOND
 * real member of `MOVE_CHECKPOINT_CONSUMERS` (`overwatchCheckpoint.test.ts` proved the first).
 * Mirrors that file's shape exactly: a synthetic marked-mover fixture (a status carrying an
 * authored, `optional: true` `on_move` clause gated on the native move-family `match.distance`)
 * proves the compiler's own eligibility rules, then a second describe block proves it's actually
 * WIRED into the unmodified default `MOVE_CHECKPOINT_CONSUMERS` list (the reachability half of the
 * carrier-reachability lesson).
 *
 * **Routing is the load-bearing difference from Overwatch**: the offer goes to the mark's own
 * `source` (a THIRD PARTY — the caster, e.g. `t_heavy_gunner:1`'s Covering Fire shooter), never
 * the mover and never a watcher-by-threat-range. That routing is a `StatusInstance.source` compare
 * (`Handler.carrierSource`), deliberately not a fourth `EffectContext.actors` slot — the actor set
 * is closed.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, DISENGAGED_STATUS, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { NeedsDecisionSignal } from "./effects/interpret";
import type { LoadedOverlay } from "./effects";
import {
  gatherMoveCheckpoint,
  moveCheckpointPromptId,
  MOVE_CHECKPOINT_CONSUMERS,
  AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER,
  AUTHORED_MOVE_REACTION_ID,
  MOVE_REACTION_TAKE_OPTION,
  MOVE_REACTION_DECLINE_OPTION,
  type MoveCheckpointContext,
} from "./checkpointRegistry";

const HERE: Cell = { grid: "square", x: 0, y: 0 };

function at(x: number, y: number): Cell {
  return { grid: "square", x, y };
}

/** A synthetic status carrying an authored, OPTIONAL `on_move` reaction-offer clause, gated
 * on the native move-family `match.distance` fact (mirrors `t_heavy_gunner:1`'s Covering
 * Fire Mark shape — a DIFFERENT clause than that status's own non-optional auto-clear one). */
const SYNTHETIC_OVERLAY: LoadedOverlay = {
  "Marked": {
    id: "Marked",
    effects: [
      {
        kind: "triggered",
        on: "move",
        optional: true,
        name: "covering_fire",
        match: { family: "move", distance: { ">": 1 } },
        effect: [],
      },
    ],
  },
};

/** An authored on_move clause with NO condition — fires unconditionally (the engine default). */
const UNCONDITIONAL_OVERLAY: LoadedOverlay = {
  "Marked": {
    id: "Marked",
    effects: [{ kind: "triggered", on: "move", optional: true, effect: [] }],
  },
};

function combatant(id: string, opts: { pos?: Cell; statuses?: Combatant["statuses"] } = {}): Combatant {
  const { pos, statuses = [] } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    ...(pos !== undefined ? { pos } : {}),
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses,
  };
}

/** Add every combatant, then activate `moverId` (⇒ `activation.turn.phase === "acting"`). */
function encounterWith(combatants: Combatant[], moverId: string): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: moverId })).state;
}

function ctx(state: EncounterState, over: Partial<MoveCheckpointContext> = {}): MoveCheckpointContext {
  return {
    state,
    declaredMove: { moverId: "mover", from: HERE, to: at(5, 0) }, // distance 5 by default (>1).
    choices: undefined,
    interactive: false,
    dice: scriptedDiceSource([]),
    overlay: SYNTHETIC_OVERLAY,
    ...over,
  };
}

/** The decider ids the compiler currently offers against `c`. */
function offeredDeciders(c: MoveCheckpointContext): string[] {
  return AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER.compile(c).map((o) => o.watcherId);
}

/** A mover carrying the synthetic mark, sourced from `caster`. */
function markedMover(caster: string, moverPos: Cell = at(0, 0)): Combatant {
  return combatant("mover", { pos: moverPos, statuses: [{ name: "Marked", expiry: { kind: "until_removed" }, source: caster }] });
}

describe("compileAuthoredMoveReactionOffers — the eligibility compiler (third-party-reaction-offer Phase 2)", () => {
  test("a marked mover's declared move >1 space offers the mark's SOURCE (the caster), not the mover", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    expect(offeredDeciders(ctx(state))).toEqual(["caster"]);
  });

  test("a Covering Fire offer can land at any cell along the path after the first (Core p.97, Q5); another authored offer can't", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    const path = [HERE, at(1, 0), at(2, 0), at(1, 0), at(3, 0)];
    const declaredMove = { moverId: "mover", from: HERE, to: at(3, 0), path, spaces: 4 };
    const cfCtx = ctx(state, { declaredMove });
    const [cf] = AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER.compile(cfCtx);
    expect(cf?.prompt(cfCtx)).toBe("caster may fire a reaction attack against mover's move — take the shot now, or pick a cell along the path to shoot from there?");
    // The start is "take the shot"; a cell the path crosses twice is offered once.
    expect(cf?.options.map((o) => o.id)).toEqual(["take", "decline", "at:1,0", "at:2,0", "at:3,0"]);
    const plainCtx = ctx(state, { declaredMove, overlay: UNCONDITIONAL_OVERLAY });
    const [plain] = AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER.compile(plainCtx);
    expect(plain?.prompt(plainCtx)).toBe("caster may fire a reaction attack against mover's move — take the shot?");
    expect(plain?.options.map((o) => o.id)).toEqual(["take", "decline"]);
  });

  test("a declared move of exactly 1 space does NOT offer — the declared_move_distance '>1' gate", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    expect(offeredDeciders(ctx(state, { declaredMove: { moverId: "mover", from: HERE, to: at(1, 0) } }))).toEqual([]);
  });

  test("a declared move of 0 spaces does NOT offer", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    expect(offeredDeciders(ctx(state, { declaredMove: { moverId: "mover", from: HERE, to: HERE } }))).toEqual([]);
  });

  test("an unmarked mover offers nothing", () => {
    const state = encounterWith([combatant("mover", { pos: at(0, 0) }), combatant("caster", { pos: at(2, 2) })], "mover");
    expect(offeredDeciders(ctx(state))).toEqual([]);
  });

  test("a source-less instance (GM-applied, no caster) offers nothing — nobody to route to", () => {
    const state = encounterWith(
      [combatant("mover", { pos: at(0, 0), statuses: [{ name: "Marked", expiry: { kind: "until_removed" } }] })],
      "mover",
    );
    expect(offeredDeciders(ctx(state))).toEqual([]);
  });

  test("a since-removed caster (source names a combatant no longer in the encounter) offers nothing (defensive)", () => {
    const state = encounterWith([markedMover("ghost")], "mover");
    expect(offeredDeciders(ctx(state))).toEqual([]);
  });

  test("a Disengaged MOVER provokes no reaction offers at all (RAW: Disengaged movement does not provoke reactions)", () => {
    const state = encounterWith(
      [
        combatant("mover", {
          pos: at(0, 0),
          statuses: [
            { name: "Marked", expiry: { kind: "until_removed" }, source: "caster" },
            { name: DISENGAGED_STATUS, expiry: { kind: "turn", edge: "end", who: "target" } },
          ],
        }),
        combatant("caster", { pos: at(2, 2) }),
      ],
      "mover",
    );
    expect(offeredDeciders(ctx(state))).toEqual([]);
  });

  test("a caster who already spent the named reaction cap this round is NOT offered — the self-suppression gate", () => {
    const state0 = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    const state = { ...state0, activation: { ...state0.activation, reactionUses: { caster: { covering_fire: 1 } } } };
    expect(offeredDeciders(ctx(state))).toEqual([]);
  });

  test("a caster whose global reaction slot is spent is NOT offered", () => {
    const state0 = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    const state = { ...state0, activation: { ...state0.activation, reactionSlot: { caster: 0 } } };
    expect(offeredDeciders(ctx(state))).toEqual([]);
  });

  test("a clause with no condition fires unconditionally (the engine default, mirrors TriggeredEffect.condition's own doc)", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    expect(
      offeredDeciders(ctx(state, { overlay: UNCONDITIONAL_OVERLAY, declaredMove: { moverId: "mover", from: HERE, to: at(1, 0) } })),
    ).toEqual(["caster"]);
  });

  test("the offer's promptId/who/options follow the module's shared conventions", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    const [offer] = AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER.compile(ctx(state));
    expect(offer).toBeDefined();
    expect(offer!.who(ctx(state))).toBe("caster");
    expect(offer!.promptId(ctx(state))).toBe(moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, "caster"));
    expect(offer!.options.map((o) => o.id).sort()).toEqual([MOVE_REACTION_DECLINE_OPTION, MOVE_REACTION_TAKE_OPTION].sort());
  });

  test("pure over (state, declaredMove) — the SAME ctx re-compiled twice yields identical offers (replay determinism)", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    const c = ctx(state);
    const shapeOf = (offers: ReturnType<typeof AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER.compile>) =>
      offers.map((o) => ({ id: o.id, watcherId: o.watcherId, who: o.who(c), promptId: o.promptId(c), prompt: o.prompt(c), options: o.options }));
    expect(shapeOf(AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER.compile(c))).toEqual(shapeOf(AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER.compile(c)));
  });
});

describe("Authored move-reaction offer — wired into MOVE_CHECKPOINT_CONSUMERS (the reachability proof)", () => {
  test("MOVE_CHECKPOINT_CONSUMERS carries the authored-move-reaction consumer", () => {
    expect(MOVE_CHECKPOINT_CONSUMERS).toContain(AUTHORED_MOVE_REACTION_CHECKPOINT_CONSUMER);
  });

  test("gatherMoveCheckpoint (default consumers, no injection) halts for real, routed to the caster", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    let signal: NeedsDecisionSignal | undefined;
    try {
      gatherMoveCheckpoint(ctx(state, { interactive: true })); // no second arg — the REAL default list.
    } catch (err) {
      if (err instanceof NeedsDecisionSignal) signal = err;
      else throw err;
    }
    expect(signal).toBeDefined();
    expect(signal!.who).toBe("caster");
    expect(signal!.promptId).toBe(moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, "caster"));
    expect(signal!.options?.map((o) => o.id).sort()).toEqual([MOVE_REACTION_DECLINE_OPTION, MOVE_REACTION_TAKE_OPTION].sort());
  });

  test("gatherMoveCheckpoint (default consumers) never halts when the move is <=1 space — zero added latency for the common case", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    expect(() =>
      gatherMoveCheckpoint(ctx(state, { interactive: true, declaredMove: { moverId: "mover", from: HERE, to: at(1, 0) } })),
    ).not.toThrow();
  });

  test("a recorded 'decline' answer resolves the gather without halting", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    const promptId = moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, "caster");
    expect(() =>
      gatherMoveCheckpoint(ctx(state, { interactive: true, choices: { [promptId]: MOVE_REACTION_DECLINE_OPTION } })),
    ).not.toThrow();
  });

  test("a recorded 'take' answer ALSO resolves the gather without halting — take's real consequence lives off-gather, in the sibling attack", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    const promptId = moveCheckpointPromptId(AUTHORED_MOVE_REACTION_ID, "caster");
    expect(() =>
      gatherMoveCheckpoint(ctx(state, { interactive: true, choices: { [promptId]: MOVE_REACTION_TAKE_OPTION } })),
    ).not.toThrow();
  });

  test("after the caster's named reaction cap is spent (the sibling attack's real consequence), a re-gather from scratch no longer offers — 'take' self-suppresses on a LATER declared move", () => {
    const state0 = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    const spent = { ...state0, activation: { ...state0.activation, reactionUses: { caster: { covering_fire: 1 } } } };
    expect(() => gatherMoveCheckpoint(ctx(spent, { interactive: true }))).not.toThrow();
  });

  test("non-interactive with no recorded answer defaults to decline (replay / CLI default) — never halts", () => {
    const state = encounterWith([markedMover("caster"), combatant("caster", { pos: at(2, 2) })], "mover");
    expect(() => gatherMoveCheckpoint(ctx(state, { interactive: false }))).not.toThrow();
  });
});
