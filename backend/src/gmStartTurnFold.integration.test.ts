/**
 * **The GM starts a ready unit's turn only when the intent asks** (`projects/token-command-menu.md`
 * 2c.1, option B; every unit since 2026-09-28). `activationDisposition`'s ready arm folds
 * `activate_unit` for the GM on any ready unit, a PC's included, when the intent carries
 * `startTurn: true`, which the browser sets on every GM intent. Without it the GM's action waves through as before, which is what keeps the
 * CLI, the CLI proofs and GM adjudication unchanged. Room level, over real `EncounterRoom.handle`.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, perUnitState, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");

function mech(id: string, slot: string | null, x = 0): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: slot,
  };
}

function npcTarget(x: number): Combatant {
  return {
    id: "def",
    kind: "npc",
    name: "def",
    tier: 1,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 3, size: 1, attackBonus: 0, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: null,
  };
}

function room(...cs: Combatant[]) {
  const r = new EncounterRoom({
    encounterId: `gm-start-turn-${Math.random()}`,
    initial: emptyEncounter("enc", "enc"),
    dice: scriptedDiceSource([15, 4, 15, 4]),
    roleOf,
    overlay: SEED_OVERLAY,
  });
  const gm = new FakeSocket();
  const gmid = r.join(gm, "gm");
  const alice = new FakeSocket();
  const aliceId = r.join(alice, "alice");
  for (const c of cs) r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
  return { r, gm, gmid, alice, aliceId };
}

const strike = (startTurn: boolean, weapon?: string): EncounterIntent => ({
  type: "request_attack",
  attacker: "atk",
  target: { kind: "unit", id: "def" },
  accuracy: 0,
  ...(weapon ? { weapon } : {}),
  ...(startTurn ? { startTurn: true as const } : {}),
});

describe("the GM's startTurn fold on a GM-owned ready unit (token-command-menu 2c.1, option B)", () => {
  test("with startTurn, a GM strike through a GM-owned ready mech folds activate_unit and is costed", () => {
    const { r, gm, gmid } = room(mech("atk", null), npcTarget(1));
    const ordinal = r.state.activation.turnOrdinal;
    r.handle(gmid, { type: "encounter_intent", intent: strike(true) });
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { actions: 1 } });
    expect(r.state.activation.turnOrdinal).toBe(ordinal + 1);
    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20);
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
  });

  test("without startTurn the same strike waves through as before: it resolves, and nothing is activated", () => {
    const { r, gmid } = room(mech("atk", null), npcTarget(1));
    r.handle(gmid, { type: "encounter_intent", intent: strike(false) });
    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20);
    expect(r.state.activation.turn.phase).toBe("idle");
    expect(r.state.activation.activated).toEqual([]);
  });

  test("a GM action from a PC-owned ready unit's menu starts its turn, like its player's first action would", () => {
    const { r, gm, gmid } = room(mech("atk", "alice"), npcTarget(1));
    r.handle(gmid, { type: "encounter_intent", intent: strike(true) });
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { actions: 1 } });
    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20);
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
  });

  test("once the GM's gesture starts a PC-owned mech's turn, its player's other ready mech is locked out", () => {
    // `pre-activation-affordances` ^gmas (developer, 2026-10-01): the GM's gesture is the same fold
    // the player's own first action is, so it closes the side's other units exactly as that would.
    const { r, gmid, alice, aliceId } = room(mech("atk", "alice"), mech("sib", "alice", 2), npcTarget(1));
    r.handle(gmid, { type: "encounter_intent", intent: strike(true) });
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
    expect(perUnitState(r.state)["sib"]).toBe("on_deck");
    const hp = r.state.combatants["def"]!.current.hp;

    r.handle(aliceId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "sib", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    expect(alice.last("encounter_command_rejected")!.reason).toContain("sib cannot act right now");
    expect(r.state.combatants["def"]!.current.hp).toBe(hp);
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
  });

  test("a GM drag of the same PC-owned ready unit starts its turn too, and spends the move", () => {
    // The browser stamps `startTurn` on every GM intent, the drag's `request_move` included.
    const { r, gm, gmid } = room(mech("atk", "alice"), npcTarget(6));
    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "atk", to: { grid: "square", x: 0, y: 2 }, startTurn: true } });
    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 2 });
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { move: 2 } });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
  });

  // One gesture, one undo (developer, 2026-09-28): the room merges the folded `activate_unit` and
  // the action into one step on the shared stack (`EncounterRoom.mergeFoldUndo`).
  test("one undo reverts an accidental GM drag-start: the move and the folded activation, back to ready", () => {
    const { r, gmid } = room(mech("atk", "alice"), npcTarget(6));
    const ordinal = r.state.activation.turnOrdinal;
    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "atk", to: { grid: "square", x: 0, y: 2 }, startTurn: true } });
    expect(r.state.activation.turn.phase).toBe("acting");
    r.handle(gmid, { type: "encounter_undo" });
    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
    expect(r.state.activation.turn.phase).toBe("idle");
    expect(r.state.activation.turnOrdinal).toBe(ordinal);
    expect(perUnitState(r.state)["atk"]).toBe("ready");
  });

  test("one undo reverts an accidental GM menu strike the same way: the damage and the activation", () => {
    const { r, gmid } = room(mech("atk", "alice"), npcTarget(1));
    r.handle(gmid, { type: "encounter_intent", intent: strike(true) });
    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20);
    r.handle(gmid, { type: "encounter_undo" });
    expect(r.state.combatants["def"]!.current.hp).toBe(20);
    expect(r.state.activation.turn.phase).toBe("idle");
    expect(perUnitState(r.state)["atk"]).toBe("ready");
  });

  test("with an async persist (production's write-through), the fold and the action still merge into one undo", async () => {
    const r = new EncounterRoom({
      encounterId: `gm-start-turn-persist-${Math.random()}`,
      initial: emptyEncounter("enc", "enc"),
      dice: scriptedDiceSource([15, 4, 15, 4]),
      roleOf,
      overlay: SEED_OVERLAY,
      persist: { snapshot: async () => {}, appendLog: async () => {} },
    });
    const gmid = r.join(new FakeSocket(), "gm");
    for (const c of [mech("atk", "alice"), npcTarget(6)]) await r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    await r.handle(gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "atk", to: { grid: "square", x: 0, y: 2 }, startTurn: true } });
    expect(r.state.activation.turn.phase).toBe("acting");
    await r.handle(gmid, { type: "encounter_undo" });
    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
    expect(perUnitState(r.state)["atk"]).toBe("ready");
  });

  test("one redo re-applies both: the unit is mid-turn again with the move spent", () => {
    const { r, gmid } = room(mech("atk", "alice"), npcTarget(6));
    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "atk", to: { grid: "square", x: 0, y: 2 }, startTurn: true } });
    const after = r.state;
    r.handle(gmid, { type: "encounter_undo" });
    r.handle(gmid, { type: "encounter_redo" });
    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 2 });
    expect(r.state.activation).toEqual(after.activation);
  });

  test("a player's own folded first action is one undo too, and the player may take it (their own activation's top entry)", () => {
    const { r, aliceId } = room(mech("atk", "alice"), npcTarget(6));
    r.handle(aliceId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "atk", to: { grid: "square", x: 0, y: 2 } } });
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
    r.handle(aliceId, { type: "encounter_undo" });
    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
    expect(perUnitState(r.state)["atk"]).toBe("ready");
  });

  test("a menu Boost on a ready unit is one undo: the client's leading activate_unit (foldLead) merges with the boost", () => {
    // `withLeadingActivation` sends `[activate_unit{foldLead}, boost]` as two commands.
    for (const who of ["gm", "alice"] as const) {
      const { r, gmid, aliceId } = room(mech("atk", "alice"), npcTarget(6));
      const id = who === "gm" ? gmid : aliceId;
      r.handle(id, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: id, combatantId: "atk", foldLead: true } });
      r.handle(id, { type: "encounter_command", seq: 3, command: { type: "boost", actorId: id, combatantId: "atk" } });
      expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { actions: 1 } });
      r.handle(id, { type: "encounter_undo" });
      expect(perUnitState(r.state)["atk"]).toBe("ready");
      expect(r.state.activation.turn.phase).toBe("idle");
      r.handle(id, { type: "encounter_redo" });
      // The GM's redo re-applies both as one step. A player's redo reaches the shared stack only
      // inside their own open activation (`playerOwnsSharedTop`), and the undo just closed it.
      if (who === "gm") expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { actions: 1 } });
      else expect(perUnitState(r.state)["atk"]).toBe("ready");
    }
  });

  test("the menu Boost's one undo holds under an async persist, with the two commands sent back to back", async () => {
    const r = new EncounterRoom({
      encounterId: `gm-start-turn-boost-persist-${Math.random()}`,
      initial: emptyEncounter("enc", "enc"),
      dice: scriptedDiceSource([15, 4]),
      roleOf,
      overlay: SEED_OVERLAY,
      persist: { snapshot: async () => {}, appendLog: async () => {} },
    });
    const aliceId = r.join(new FakeSocket(), "alice");
    const gmid = r.join(new FakeSocket(), "gm");
    for (const c of [mech("atk", "alice"), npcTarget(6)]) await r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    // Not awaited between them: the client's gesture sends both before either settles.
    const a = r.handle(aliceId, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: aliceId, combatantId: "atk", foldLead: true } });
    const b = r.handle(aliceId, { type: "encounter_command", seq: 3, command: { type: "boost", actorId: aliceId, combatantId: "atk" } });
    await Promise.all([a, b]);
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { actions: 1 } });
    await r.handle(aliceId, { type: "encounter_undo" });
    expect(perUnitState(r.state)["atk"]).toBe("ready");
  });

  test("an explicit activate_unit (START TURN) stays its own step: undoing the action after it leaves the turn open", () => {
    const { r, gmid } = room(mech("atk", "alice"), npcTarget(6));
    r.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "atk", to: { grid: "square", x: 0, y: 2 }, startTurn: true } });
    r.handle(gmid, { type: "encounter_undo" });
    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });
    r.handle(gmid, { type: "encounter_undo" });
    expect(perUnitState(r.state)["atk"]).toBe("ready");
  });

  test("a GM Boost from a PC-owned ready unit's menu: the client's leading activate_unit is accepted and the Boost costs its turn", () => {
    // `withLeadingActivation` sends `[activate_unit, boost]` as two commands (see its doc for why not a batch).
    const { r, gm, gmid } = room(mech("atk", "alice"), npcTarget(6));
    r.handle(gmid, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: gmid, combatantId: "atk" } });
    r.handle(gmid, { type: "encounter_command", seq: 3, command: { type: "boost", actorId: gmid, combatantId: "atk" } });
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { actions: 1 } });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
  });

  test("a PC-owned unit without startTurn (the CLI, GM adjudication) still waves through", () => {
    const { r, gmid } = room(mech("atk", "alice"), npcTarget(1));
    r.handle(gmid, { type: "encounter_intent", intent: strike(false) });
    expect(r.state.combatants["def"]!.current.hp).toBeLessThan(20);
    expect(r.state.activation.turn.phase).toBe("idle");
  });

  test("players are unchanged: a player's own ready unit folds with or without the flag, and the flag gives no reach into a GM-owned unit", () => {
    const own = room(mech("atk", "alice"), npcTarget(1));
    own.r.handle(own.aliceId, { type: "encounter_intent", intent: strike(false) });
    expect(own.r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk" });

    const flagged = room(mech("atk", "alice"), npcTarget(1));
    flagged.r.handle(flagged.aliceId, { type: "encounter_intent", intent: strike(true) });
    expect(flagged.r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { actions: 1 } });

    const gmOwned = room(mech("atk", null), npcTarget(1));
    gmOwned.r.handle(gmOwned.aliceId, { type: "encounter_intent", intent: strike(true) });
    expect(gmOwned.r.state.activation.turn.phase).toBe("idle");
    expect(gmOwned.r.state.combatants["def"]!.current.hp).toBe(20);
  });

  test("a rejected plan with startTurn does not burn the turn: an out-of-reach Improvised Attack leaves the unit ready", () => {
    // Improvised Attack needs adjacency; the target is four cells off.
    const { r, gm, gmid } = room(mech("atk", null), npcTarget(4));
    r.handle(gmid, { type: "encounter_intent", intent: strike(true, "act_improvised_attack") });
    expect(r.state.activation.turn.phase).toBe("idle");
    expect(r.state.activation.activated).toEqual([]);
    expect(r.state.combatants["def"]!.current.hp).toBe(20);
    expect(gm.last("encounter_command_rejected")).toBeDefined();
  });

  test("a GM move with startTurn on a GM-owned ready mech starts its turn and spends the move", () => {
    const { r, gmid } = room(mech("atk", null), npcTarget(6));
    r.handle(gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "atk", to: { grid: "square", x: 0, y: 2 }, startTurn: true } });
    expect(r.state.activation.turn).toMatchObject({ phase: "acting", actor: "atk", budget: { move: 2 } });
    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 2 });
  });
});

/**
 * **The fold survives a PLAYER answering the prompt** (`rv-gm-startturn-lost`). A GM `startTurn`
 * strike or move through a ready, slotless GM-owned unit that halts on a cross-actor prompt (Brace,
 * an on-miss direction, an Overwatch checkpoint) is re-submitted by whoever answers it. For a
 * slotless source `resolutionAttribution` attributes that re-submit to the ANSWERING slot, so when
 * bob answered, his own disposition was evaluated, never folded, and the NPC's action landed with
 * its turn unstarted, unpriced, and the unit still `ready`. The GM answering was always fine: that
 * is the control each case carries. The fold now rides the prompt's ledger record.
 */
describe("a GM startTurn resolution halted on a player's prompt still starts the unit's turn when the player answers", () => {
  const RIFLE = { id: "mw_plain", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, ap: false, overkill: false, reliable: 0 };
  const ACE_ID = "t_ace:1";
  const OVERLAY = {
    ...SEED_OVERLAY,
    [ACE_ID]: {
      id: ACE_ID,
      effects: [{ kind: "triggered" as const, on: "attack" as const, match: { family: "attack" as const, hit: false }, effect: [{ op: "move_self_toward_target" as const, dist: 3, who: "self" as const, toward: "chosen" as const }] }],
    },
  } as typeof SEED_OVERLAY;

  /** The GM-owned NPC: no `controllerSlotId` at all, the table's real shape. */
  const foe = (x: number): Combatant => ({
    id: "foe", kind: "npc", name: "foe", tier: 1,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc", weapons: [RIFLE] },
    current: { hp: 20, heat: 0 }, statuses: [],
  });
  /** Bob's mech. `ace` gives it evasion 20 and the on-miss reposition, so a d20 of 1 raises a direction prompt. */
  const bmech = (x: number, ace = false): Combatant => ({
    id: "bmech", kind: "mech", name: "bmech",
    pos: { grid: "square", x, y: 0 },
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: ace ? 20 : 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      weapons: [RIFLE], ...(ace ? { pilotEffectIds: [ACE_ID] } : {}),
    },
    current: { hp: 20, heat: 0 }, statuses: [], controllerSlotId: "bob",
  });

  /** Bob's mech takes the pc turn and ends it, so the npc side is up and `foe` is `ready`. */
  function setup(dice: number[], ...cs: Combatant[]) {
    const r = new EncounterRoom({ encounterId: `gm-start-answer-${Math.random()}`, initial: emptyEncounter("enc", "enc"), dice: scriptedDiceSource(dice), roleOf, overlay: OVERLAY });
    const gm = new FakeSocket(), bob = new FakeSocket();
    const gmid = r.join(gm, "gm");
    const bobId = r.join(bob, "bob");
    for (const c of cs) r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: c } });
    r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "bmech" } });
    r.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmid, combatantId: "bmech" } });
    expect(r.state.activation.turn.phase).toBe("idle");
    return { r, gm, bob, gmid, bobId };
  }

  const shoot = (startTurn: boolean): EncounterIntent => ({
    type: "request_attack", attacker: "foe", target: { kind: "unit", id: "bmech" }, weapon: "mw_plain", accuracy: 0,
    ...(startTurn ? { startTurn: true as const } : {}),
  });

  /** Halt: the prompt is up for bob, and nothing has committed yet (`foe` still idle and ready). */
  function halted(t: ReturnType<typeof setup>, promptId: string) {
    const p = t.bob.last("encounter_prompt");
    expect(p?.prompt.promptId).toBe(promptId);
    expect(t.r.state.activation.turn.phase).toBe("idle");
    return p!.prompt.intent;
  }

  function expectFoeStarted(t: ReturnType<typeof setup>) {
    expect(t.r.state.activation.turn).toMatchObject({ phase: "acting", actor: "foe" });
  }

  for (const answerer of ["bob", "gm"] as const) {
    test(`Brace, answered by ${answerer}: the strike lands AND foe's turn starts with its action spent`, () => {
      const t = setup([15, 4, 99, 99], foe(0), bmech(1));
      t.r.handle(t.gmid, { type: "encounter_intent", intent: shoot(true) });
      const echoed = halted(t, "brace:bmech");
      t.r.handle(answerer === "bob" ? t.bobId : t.gmid, { type: "encounter_intent", intent: { ...echoed, choices: { "brace:bmech": "decline" } } as EncounterIntent });
      expect(t.r.state.combatants["bmech"]!.current.hp).toBe(16);
      expectFoeStarted(t);
      expect(t.r.state.activation.turn).toMatchObject({ budget: { spent: { actions: 1 } } });
    });
  }

  test("an on-miss direction answered by bob: the reposition lands AND foe's turn starts", () => {
    const t = setup([1, 99, 99], foe(10), bmech(0, true));
    t.r.handle(t.gmid, { type: "encounter_intent", intent: shoot(true) });
    const echoed = halted(t, "move_toward:bmech");
    t.r.handle(t.bobId, { type: "encounter_intent", intent: { ...echoed, reactionToward: { grid: "square", x: 3, y: 0 } } as EncounterIntent });
    expect(t.r.state.combatants["bmech"]!.pos).toEqual({ grid: "square", x: 3, y: 0 });
    expectFoeStarted(t);
  });

  test("the same shot WITHOUT startTurn while the first is parked is refused (stuck-brace), so the parked raise keeps its fold and bob's answer starts foe's turn", () => {
    // The GM's startTurn shot raises move_toward:bmech with fold foe; the GM then tries the same
    // shot without startTurn. A different intent from a unit parked on a decision is refused, so no
    // re-raise replaces the fold (the ledger's replace-never-inherit rule, rv2-ledger-fold-reraise,
    // is pinned in pendingDecisionLedger.test.ts).
    const t = setup([1, 1, 1, 1, 1, 1], foe(10), bmech(0, true));
    t.r.handle(t.gmid, { type: "encounter_intent", intent: shoot(true) });
    const echoed = halted(t, "move_toward:bmech");
    t.r.handle(t.gmid, { type: "encounter_intent", intent: shoot(false) });
    expect(t.gm.last("encounter_command_rejected")?.reason).toContain("is waiting on");
    t.r.handle(t.bobId, { type: "encounter_intent", intent: { ...echoed, reactionToward: { grid: "square", x: 3, y: 0 } } as EncounterIntent });
    expect(t.r.state.combatants["bmech"]!.pos).toEqual({ grid: "square", x: 3, y: 0 });
    expectFoeStarted(t);
  });

  test("an Overwatch checkpoint on a startTurn move, declined by bob: foe arrives AND its turn starts with the move spent", () => {
    const t = setup([50, 50, 50, 50], foe(0), bmech(1));
    t.r.handle(t.gmid, { type: "encounter_intent", intent: { type: "request_move", combatantId: "foe", to: { grid: "square", x: 0, y: 3 }, startTurn: true } });
    const echoed = halted(t, "move_checkpoint:overwatch:bmech");
    t.r.handle(t.bobId, { type: "encounter_intent", intent: { ...echoed, choices: { "move_checkpoint:overwatch:bmech": "decline" } } as EncounterIntent });
    expect(t.r.state.combatants["foe"]!.pos).toEqual({ grid: "square", x: 0, y: 3 });
    expectFoeStarted(t);
    expect(t.r.state.activation.turn).toMatchObject({ budget: { spent: { move: 3 } } });
  });
});
