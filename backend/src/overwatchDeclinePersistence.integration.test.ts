/**
 * `overwatch-mid-move` Phases 1-2: a declined Overwatch holds for the rest of the mover's turn,
 * per watcher (developer ruling Q2 = (ii), 2026-09-24), and the RAW start-of-move trigger stays
 * exactly as it was (Q1 = (a)).
 *
 * Built from the live game-night loadouts (2026-09-23): Little Red Bus carries a Shotgun (Threat
 * 3) and a Charged Blade (Threat 1); the Ronin swings a Threat-2 sword; the Goliath carries a
 * Threat-3 shotgun and is GM-owned but granted to Kit's slot (the `unit-control-assignment`
 * grant path that routed the real prompts). Everything runs against the PRODUCTION checkpoint
 * consumer list, through a real gated room, so the decline record is exercised from the
 * watcher's granted slot and from the GM backstop alike.
 *
 * Geometry (square grid, Chebyshev distance): Ronin at (10,0), Goliath at (10,5). Every cell on
 * row y=2 with 8 <= x <= 12 is exactly 2 from the Ronin and 3 from the Goliath, so every move
 * Little Red Bus starts on that row starts inside BOTH threats, and none of them is adjacent to
 * either watcher (no engagement stop).
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Cell, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { moveCheckpointPromptId, OVERWATCH_CHECKPOINT_ID } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage, type RequestMove } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import { type EncounterFeedBridge } from "./encounterRoomSeams";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  prompts(): Extract<EncounterServerMessage, { type: "encounter_prompt" }>[] {
    return this.received.filter((m): m is Extract<EncounterServerMessage, { type: "encounter_prompt" }> => m.type === "encounter_prompt");
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

const SHOTGUN: WeaponProfile = {
  id: "shotgun",
  name: "Shotgun",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }],
};
const CHARGED_BLADE: WeaponProfile = {
  id: "charged_blade",
  name: "Charged Blade",
  damage: { count: 1, sides: 3, bonus: 0, type: "energy" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 1 }],
};
const SWORD: WeaponProfile = {
  id: "sword",
  name: "Carbon Fiber Sword",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 2 }],
};
const DRUM_SHOTGUN: WeaponProfile = { ...SHOTGUN, id: "drum_shotgun", name: "Drum Shotgun" };

function unit(args: { id: string; name: string; side: "pc" | "npc"; pos: Cell; weapons: WeaponProfile[]; slot?: string }): Combatant {
  return {
    id: args.id,
    kind: "mech",
    name: args.name,
    pos: args.pos,
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 6, size: 1, attackBonus: 0, saveTarget: 11, allegiance: args.side, weapons: args.weapons },
    current: { hp: 30, heat: 0 },
    statuses: [],
    ...(args.slot !== undefined ? { controllerSlotId: args.slot } : {}),
  };
}

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
const RONIN_PROMPT = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "ronin");
const GOLIATH_PROMPT = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "goliath");

/** The table from game night: GM, Brin (Little Red Bus), Kit (granted the GM's Goliath). */
function gameNight(feed?: EncounterFeedBridge) {
  const room = new EncounterRoom({ encounterId: "lz", initial: emptyEncounter("lz", "Landing Zone", "2d-square"), roleOf, ...(feed ? { feed } : {}) });
  const gm = new FakeSocket(), brin = new FakeSocket(), kit = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const brinId = room.join(brin, "brin");
  const kitId = room.join(kit, "kit");
  const cmd = (command: Record<string, unknown>) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...command } as never });
  cmd({ type: "add_combatant", combatant: unit({ id: "lrb", name: "Little Red Bus", side: "pc", pos: sq(8, 2), weapons: [SHOTGUN, CHARGED_BLADE], slot: "brin" }) });
  cmd({ type: "add_combatant", combatant: unit({ id: "ronin", name: "Ronin", side: "npc", pos: sq(10, 0), weapons: [SWORD] }) });
  cmd({ type: "add_combatant", combatant: unit({ id: "goliath", name: "Goliath", side: "npc", pos: sq(10, 5), weapons: [DRUM_SHOTGUN] }) });
  // The grant: GM stays owner of record, Kit's slot may drive (and so answers its prompts).
  cmd({ type: "set_controller", combatantId: "goliath", controllerSlotId: null, coControllerSlotIds: ["kit"] });
  cmd({ type: "activate_unit", combatantId: "lrb" });
  return { room, gm, brin, kit, gmId, brinId, kitId, cmd };
}

type Table = ReturnType<typeof gameNight>;

/**
 * Brin drags Little Red Bus to `to`, and every Overwatch prompt that comes up is declined — the
 * Ronin's by the GM (backstop path), the Goliath's by Kit (granted slot). Returns how many prompts
 * each watcher raised for this one drag. `redragBeforeAnswering` reproduces the game-night
 * re-drag: once the move is held on the SECOND watcher, Brin re-declares the same drag instead
 * of waiting, and the whole gather starts over from a fresh intent.
 */
function dragDecliningAll(t: Table, to: Cell, opts: { redragBeforeAnswering?: boolean } = {}): { ronin: number; goliath: number } {
  const before = { ronin: countPrompts(t, "ronin"), goliath: countPrompts(t, "goliath") };
  let seen = t.gm.prompts().length;
  t.room.handle(t.brinId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "lrb", to } });
  let redragged = false;
  for (let i = 0; i < 12; i++) {
    const all = t.gm.prompts();
    if (all.length === seen) break; // no new prompt: the move committed (or was rejected).
    seen = all.length;
    const pending = all[all.length - 1]!;
    const who = pending.prompt.who;
    if (opts.redragBeforeAnswering && !redragged && who === "goliath") {
      redragged = true;
      t.room.handle(t.brinId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "lrb", to } });
      continue;
    }
    const intent = pending.prompt.intent as RequestMove;
    const answered: RequestMove = { ...intent, choices: { ...(intent.choices ?? {}), [pending.prompt.promptId]: "decline" } };
    t.room.handle(who === "goliath" ? t.kitId : t.gmId, { type: "encounter_intent", intent: answered });
  }
  return { ronin: countPrompts(t, "ronin") - before.ronin, goliath: countPrompts(t, "goliath") - before.goliath };
}

function countPrompts(t: Table, who: string): number {
  return t.gm.prompts().filter((p) => p.prompt.who === who).length;
}

describe("overwatch-mid-move 1.1 — a decline holds for the rest of the mover's turn, per watcher", () => {
  test("three drags plus a re-declare while held: once a watcher declines, it is never asked again that turn", () => {
    const t = gameNight();

    const drag1 = dragDecliningAll(t, sq(9, 2), { redragBeforeAnswering: true });
    expect(t.room.state.combatants["lrb"]!.pos).toEqual(sq(9, 2));
    const drag2 = dragDecliningAll(t, sq(11, 2));
    expect(t.room.state.combatants["lrb"]!.pos).toEqual(sq(11, 2));
    const drag3 = dragDecliningAll(t, sq(12, 2));
    expect(t.room.state.combatants["lrb"]!.pos).toEqual(sq(12, 2));

    // Drag 1: the Ronin is asked and declines; the move holds on the Goliath; Brin re-drags
    // before Kit answers. The re-drag skips the Ronin (declined) and re-raises the Goliath, which
    // has not answered yet — that second Goliath prompt replaces the first, it is not a re-ask
    // after a decline. Once each watcher has declined, nothing asks again this turn.
    expect({ drag1, drag2, drag3 }).toEqual({
      drag1: { ronin: 1, goliath: 2 },
      drag2: { ronin: 0, goliath: 0 },
      drag3: { ronin: 0, goliath: 0 },
    });
    // The Goliath's prompts reached Kit's granted slot, not only the GM.
    expect(t.kit.prompts().filter((p) => p.prompt.who === "goliath").length).toBe(2);
    // Both declines are on record in EncounterState: the Ronin's from the GM backstop, the
    // Goliath's from Kit's granted slot.
    expect(t.room.state.activation.moveReactionDeclines).toEqual([
      { watcherId: "ronin", moverId: "lrb", consumerId: OVERWATCH_CHECKPOINT_ID },
      { watcherId: "goliath", moverId: "lrb", consumerId: OVERWATCH_CHECKPOINT_ID },
    ]);
    // Declining never spends the 1/round Overwatch cap or the reaction slot.
    expect(t.room.state.activation.reactionUses["ronin"]?.["overwatch"]).toBeUndefined();
    expect(t.room.state.activation.reactionUses["goliath"]?.["overwatch"]).toBeUndefined();
  });

  test("the decline is scoped to the mover's turn: after it ends, the next turn asks again", () => {
    const t = gameNight();
    dragDecliningAll(t, sq(9, 2));
    expect(t.room.state.activation.moveReactionDeclines).toHaveLength(2);
    t.cmd({ type: "end_turn", combatantId: "lrb" });
    expect(t.room.state.activation.moveReactionDeclines).toBeUndefined(); // the mover's end_turn clears them.
    t.cmd({ type: "activate_unit", combatantId: "ronin" });
    t.cmd({ type: "end_turn", combatantId: "ronin" });
    t.cmd({ type: "activate_unit", combatantId: "goliath" });
    t.cmd({ type: "end_turn", combatantId: "goliath" });
    t.cmd({ type: "end_round" });
    t.cmd({ type: "activate_unit", combatantId: "lrb" });

    expect(dragDecliningAll(t, sq(10, 2))).toEqual({ ronin: 1, goliath: 1 });
  });

  test("a watcher who declined can still fire manual Overwatch later in the same turn (the cap is untouched)", () => {
    const t = gameNight();
    dragDecliningAll(t, sq(9, 2));
    t.room.handle(t.gmId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "ronin", target: { kind: "unit", id: "lrb" }, weapon: "sword", accuracy: 0, reaction: true, choices: { "brace:lrb": "decline" } } });
    expect(t.room.state.activation.reactionUses["ronin"]?.["overwatch"]).toBe(1);
  });
});

describe("overwatch-mid-move 2.x — the decline record is logged and undoable", () => {
  test("a decline recorded while the move halts on the next watcher is its own undo step; undoing it re-asks that watcher", () => {
    const t = gameNight();
    t.room.handle(t.brinId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "lrb", to: sq(9, 2) } });
    const ronin = t.gm.last("encounter_prompt")!;
    expect(ronin.prompt.who).toBe("ronin");
    const intent = ronin.prompt.intent as RequestMove;
    t.room.handle(t.gmId, { type: "encounter_intent", intent: { ...intent, choices: { [RONIN_PROMPT]: "decline" } } });
    // Halted on the Goliath, yet the Ronin's decline already committed.
    expect(t.gm.last("encounter_prompt")!.prompt.who).toBe("goliath");
    expect(t.room.state.combatants["lrb"]!.pos).toEqual(sq(8, 2));
    expect(t.room.state.activation.moveReactionDeclines).toEqual([{ watcherId: "ronin", moverId: "lrb", consumerId: OVERWATCH_CHECKPOINT_ID }]);

    t.room.handle(t.gmId, { type: "encounter_undo" });
    expect(t.room.state.activation.moveReactionDeclines ?? []).toEqual([]);
    const before = countPrompts(t, "ronin");
    t.room.handle(t.brinId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "lrb", to: sq(9, 2) } });
    expect(countPrompts(t, "ronin")).toBe(before + 1);
  });

  test("a committed move's declines undo together with the move", () => {
    const t = gameNight();
    dragDecliningAll(t, sq(9, 2));
    expect(t.room.state.activation.moveReactionDeclines).toHaveLength(2);
    // The Goliath's decline rode the committed move's batch; the Ronin's was its own step at the halt.
    t.room.handle(t.gmId, { type: "encounter_undo" });
    expect(t.room.state.combatants["lrb"]!.pos).toEqual(sq(8, 2));
    expect(t.room.state.activation.moveReactionDeclines).toEqual([{ watcherId: "ronin", moverId: "lrb", consumerId: OVERWATCH_CHECKPOINT_ID }]);
  });

  test("a Disengaged mover provokes nothing, decline or not (the gate stays ahead of the decline check)", () => {
    const t = gameNight();
    t.cmd({ type: "apply_status", combatantId: "lrb", status: "Disengaged", expiry: { kind: "until_removed" } });
    t.room.handle(t.brinId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "lrb", to: sq(9, 2) } });
    expect(t.gm.prompts()).toHaveLength(0);
    expect(t.room.state.combatants["lrb"]!.pos).toEqual(sq(9, 2));
    expect(t.room.state.activation.moveReactionDeclines).toBeUndefined();
  });
});

describe("overwatch-mid-move 1.2 — the RAW start-of-move trigger (green before and after)", () => {
  test("a move that starts outside every threat and ends inside raises no offer", () => {
    const t = gameNight();
    // Put Little Red Bus well outside both threats first (a GM reposition, not a move).
    t.cmd({ type: "place_token", combatantId: "lrb", to: sq(3, 2) });
    expect(t.room.state.combatants["lrb"]!.pos).toEqual(sq(3, 2));
    t.room.handle(t.brinId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "lrb", to: sq(8, 2) } });
    expect(t.gm.prompts()).toHaveLength(0);
    expect(t.room.state.combatants["lrb"]!.pos).toEqual(sq(8, 2));
  });

  test("an NPC starting exactly 3 from Little Red Bus raises one offer; the Charged Blade can't take it, the Shotgun can", () => {
    const room = new EncounterRoom({ encounterId: "raw", initial: emptyEncounter("raw", "raw", "2d-square"), roleOf });
    const gm = new FakeSocket(), brin = new FakeSocket();
    const gmId = room.join(gm, "gm");
    const brinId = room.join(brin, "brin");
    const cmd = (command: Record<string, unknown>) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...command } as never });
    cmd({ type: "add_combatant", combatant: unit({ id: "lrb", name: "Little Red Bus", side: "pc", pos: sq(0, 0), weapons: [SHOTGUN, CHARGED_BLADE], slot: "brin" }) });
    cmd({ type: "add_combatant", combatant: unit({ id: "assault", name: "Assault", side: "npc", pos: sq(3, 0), weapons: [SWORD] }) });
    // The fight opens on the pc side; Little Red Bus passes so the Assault can act.
    cmd({ type: "activate_unit", combatantId: "lrb" });
    cmd({ type: "end_turn", combatantId: "lrb" });
    cmd({ type: "activate_unit", combatantId: "assault" });
    expect(room.state.activation.turn).toMatchObject({ phase: "acting", actor: "assault" });

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "assault", to: sq(6, 0) } });
    const offers = brin.prompts();
    expect(offers).toHaveLength(1);
    expect(offers[0]!.prompt.promptId).toBe(moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "lrb"));
    expect(room.state.combatants["assault"]!.pos).toEqual(sq(3, 0)); // RAW: before it moves.

    room.handle(brinId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "lrb", target: { kind: "unit", id: "assault" }, weapon: "charged_blade", accuracy: 0, reaction: true } });
    const rejected = brin.last("encounter_command_rejected");
    expect(rejected?.reason).toContain("3 away");
    expect(rejected?.reason).toContain("threat range (1)");
    expect(room.state.activation.reactionUses["lrb"]?.["overwatch"]).toBeUndefined();

    room.handle(brinId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "lrb", target: { kind: "unit", id: "assault" }, weapon: "shotgun", accuracy: 0, reaction: true, choices: { "brace:assault": "decline" } } });
    expect(room.state.activation.reactionUses["lrb"]?.["overwatch"]).toBe(1);
  });
});

describe("overwatch-mid-move 3.1 — the offer says what reaches, and the feed line inherits it", () => {
  test("each prompt names the distance and the reaching weapon; the COMMS card names the mover as source; the decision line names the watcher and Overwatch", () => {
    const decisions: { who: string; source?: string; kind: string }[] = [];
    const outcomes: string[] = [];
    const feed: EncounterFeedBridge = {
      resolution: () => {},
      command: () => {},
      decision: (d) => void decisions.push({ who: d.who, ...(d.source !== undefined ? { source: d.source } : {}), kind: d.kind }),
      decisionResolved: () => {},
      decisionOutcome: (o) => void outcomes.push(o.text),
    };
    const t = gameNight(feed);
    dragDecliningAll(t, sq(9, 2));
    expect(t.room.state.combatants["lrb"]!.pos).toEqual(sq(9, 2)); // witness: both prompts were raised and declined.

    const ronin = "Ronin may fire Overwatch at Little Red Bus (2 away; Carbon Fiber Sword, Threat 2) before it moves — take the shot?";
    const goliath = "Goliath may fire Overwatch at Little Red Bus (3 away; Drum Shotgun, Threat 3) before it moves — take the shot?";
    expect(t.gm.prompts().map((p) => p.prompt.prompt)).toEqual([ronin, goliath]);
    // The hold banners (3.3) read `who` + `source` off this card.
    expect(decisions).toEqual([
      { who: "ronin", source: "lrb", kind: ronin },
      { who: "goliath", source: "lrb", kind: goliath },
    ]);
    // The outcome line is `<unit> · <title>: <option>` (`comms-attack-reaction-cards` settled item
    // 7) — the reach detail lives in the prompt, not repeated one entry later.
    expect(outcomes).toEqual(["Ronin · Overwatch: Decline", "Goliath · Overwatch: Decline"]);
  });
});
