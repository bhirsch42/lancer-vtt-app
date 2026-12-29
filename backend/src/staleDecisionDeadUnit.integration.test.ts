/**
 * **A pending decision the table moved on from** (`session-stable` 1.1, game night 2026-09-30, prod
 * feed line 813). A Barrage shot halted on the Elite Cataphract's System Trauma pick: the Berserker's
 * Aggression swung at the Cataphract inside the shot. The GM then undid the shot before it, the next
 * shot destroyed the Cataphract, and 20 s later its player answered the still-pending pick. The
 * parked shot re-ran against the new board, never reached the Cataphract, and committed with a
 * "System Trauma: Point-Defense Shield" line for a unit that was already a wreck.
 *
 * A halted resolution re-runs from its recorded dice against the board as it is when the answer
 * arrives, so a decision is only good while the board it was asked on stands. Two ways the board
 * moves under it, one describe each: its decider is destroyed or removed, and an undo or redo
 * rewinds what the halted pass resolved against. Either way the decision is withdrawn at once
 * (card, prompt windows, ledger), so a late answer finds nothing to resume.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, squareCell, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnNpc, systemTraumaPromptId, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import { type EncounterFeedBridge } from "./encounterRoomSeams";
import { type PendingDecisionLedger } from "./pendingDecisionLedger";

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

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const AGGRESSION_ID = "npcf_aggression_berserker";
const CHAIN_AXE = "npcf_chain_axe_berserker";
const LATCH = "Aggression Spent";

/** The shipped Aggression shape: a damaging hit latches it and swings the Chain Axe at a random adjacent character. */
const AGGRESSION: OverlayEntry = {
  id: AGGRESSION_ID,
  effects: [
    {
      kind: "triggered",
      on: "damage",
      match: { family: "damage", dealt: true },
      condition: { op: "not", pred: { op: "has_status", who: "self", status: LATCH } },
      effect: [
        { op: "add_status", status: LATCH, target: "self", until: { kind: "end_of_round" } },
        { op: "choose_random", in: { shape: "disk", size: 1, origin: "self", select: "character" }, as: "target", effect: [{ op: "forced_attack", weapon: CHAIN_AXE }] },
      ],
    },
  ],
};

function berserker(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_berserker")!;
  const r = spawnNpc({ combatantId: "bers", npcClass: cls, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, base: { ...r.value.base, evasion: 0 }, pos: squareCell(0, 0) };
}

/** Brin's mech: a 1d6 axe, adjacent to the Berserker. */
const littleRedBus: Combatant = {
  id: "pc1", kind: "mech", name: "Little Red Bus", controllerSlotId: "brin",
  base: {
    allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 30, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11,
    weapons: [{ id: "mw_test_axe", name: "Axe", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 }],
  },
  current: { hp: 20, heat: 0 }, statuses: [], pos: squareCell(1, 0),
};

const blade = (id: string, instanceId: string) => ({ id, instanceId, name: id, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, ap: false, overkill: false, reliable: 0 });

/**
 * Kit's Cataphract: an NPC under Kit's control with two mounted weapons (the System Trauma
 * target set), adjacent to the Berserker. Ids sort `cata` before `pc1`, so Aggression's pick d2 = 1 swings at it.
 */
function cataphract(hp: number): Combatant {
  return {
    id: "cata", kind: "npc", name: "Elite Cataphract", controllerSlotId: "kit",
    base: {
      allegiance: "npc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11,
      maxStructure: 3, maxStress: 4,
      weapons: [blade("wpn_a", "0:0"), blade("wpn_b", "1:0")],
      mounts: [{ type: "Aux", slots: [{ weaponInstanceId: "0:0" }] }, { type: "Aux", slots: [{ weaponInstanceId: "1:0" }] }],
    },
    current: { hp, heat: 0, structure: 3, stress: 4 },
    statuses: [], pos: squareCell(-1, 0),
  };
}

const roleOf = (slot: string): "gm" | "player" => (slot === "gm" ? "gm" : "player");
const TRAUMA = systemTraumaPromptId("cata", 2);

/**
 * Brin's axe hits the Berserker (d20 10, d6 5: 4 through its armor), Aggression picks the
 * Cataphract (d2 1), the Chain Axe hits it (d20 10) for 7: 3 HP to 0 and 4 over, one structure
 * lost, the check rolls 3 (System Trauma) and the category 2 (a mount). The pick is Kit's, so the
 * swing halts there with nothing applied. Trailing 99s trip any draw past the recorded prefix.
 */
function parkOnTrauma(after: number[] = [99, 99]) {
  const outcomes: string[] = [];
  const feed: EncounterFeedBridge = {
    resolution: () => {},
    command: () => {},
    decision: () => {},
    decisionResolved: () => {},
    decisionOutcome: (o) => void outcomes.push(o.text),
  };
  const room = new EncounterRoom({
    encounterId: "lz", initial: emptyEncounter("lz", "lz"), dice: scriptedDiceSource([10, 5, 1, 10, 3, 2, ...after]),
    overlay: { ...SEED_OVERLAY, [AGGRESSION_ID]: AGGRESSION }, roleOf, feed,
  });
  const gm = new FakeSocket(), brin = new FakeSocket(), kit = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const brinId = room.join(brin, "brin");
  const kitId = room.join(kit, "kit");
  for (const c of [berserker(), littleRedBus, cataphract(10)]) {
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  }
  room.handle(gmId, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: gmId, combatantId: "pc1" } });
  // The GM's last gameplay command, so an undo takes exactly this back.
  room.handle(gmId, { type: "encounter_command", seq: 3, command: { type: "set_hp", actorId: gmId, combatantId: "cata", hp: 3 } });
  room.handle(brinId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "pc1", target: { kind: "unit", id: "bers" }, weapon: "mw_test_axe", accuracy: 0 } });

  const held = kit.last("encounter_prompt")!.prompt;
  expect(held.promptId).toBe(TRAUMA);
  expect(room.state.combatants.bers!.current.hp).toBe(12); // halted: nothing applied
  /** Kit answers the pick late, from the prompt he still holds. */
  const kitAnswers = () => room.handle(kitId, { type: "encounter_intent", intent: { ...held.intent, choices: { [TRAUMA]: "mount:1" } } as EncounterIntent });
  return { room, gm, brin, kit, gmId, brinId, outcomes, kitAnswers };
}

const ledgerOf = (room: EncounterRoom): PendingDecisionLedger =>
  (room as unknown as { pendingDecisions: PendingDecisionLedger }).pendingDecisions;

describe("a pending decision whose decider is destroyed under it", () => {
  test("is withdrawn the moment the unit is destroyed, and a late answer resumes nothing", () => {
    const { room, gm, kit, gmId, outcomes, kitAnswers } = parkOnTrauma();

    room.handle(gmId, { type: "encounter_command", seq: 4, command: { type: "apply_status", actorId: gmId, combatantId: "cata", status: "Destroyed" } });

    for (const sock of [gm, kit]) {
      expect(sock.last("encounter_prompt_withdrawn")?.promptIds).toEqual([TRAUMA]);
      expect(sock.last("encounter_prompt_withdrawn")?.reason).toBe("Decision withdrawn: Little Red Bus's attack can no longer go through (Elite Cataphract is destroyed)");
    }
    expect(ledgerOf(room).pendingCount).toBe(0);
    expect(outcomes).toEqual(["Elite Cataphract · System Trauma: choose a mount to destroy on Elite Cataphract.: withdrawn — Little Red Bus's attack can no longer go through"]);

    kitAnswers();
    expect(room.state.combatants.bers!.current.hp).toBe(12);
    expect(outcomes.some((o) => o.endsWith(": Mount 1 (wpn_b)"))).toBe(false);
  });

  test("is withdrawn when the unit is removed from the encounter", () => {
    const { room, kit, gmId } = parkOnTrauma();
    room.handle(gmId, { type: "encounter_command", seq: 4, command: { type: "remove_combatant", actorId: gmId, combatantId: "cata" } });
    expect(kit.last("encounter_prompt_withdrawn")?.reason).toBe("Decision withdrawn: Little Red Bus's attack can no longer go through (Elite Cataphract is gone)");
    expect(ledgerOf(room).pendingCount).toBe(0);
  });

  test("an unrelated change leaves it pending, and the answer still lands", () => {
    const { room, kit, gmId, kitAnswers } = parkOnTrauma();
    room.handle(gmId, { type: "encounter_command", seq: 4, command: { type: "set_hp", actorId: gmId, combatantId: "pc1", hp: 19 } });
    expect(kit.last("encounter_prompt_withdrawn")).toBeUndefined();
    kitAnswers();
    expect(room.state.combatants.cata!.current.resources?.["destroyed:1:0"]).toBe(1);
    expect(room.state.combatants.bers!.current.hp).toBe(8);
  });
});

describe("a pending decision whose board is undone under it", () => {
  test("is withdrawn by the undo, so the late answer cannot commit a pass that no longer reaches it", () => {
    // The halted pass needed the Cataphract at 3 HP; the GM's undo puts it back at 10, where the
    // Chain Axe's 7 takes no structure and the System Trauma pick never comes up.
    const { room, gm, kit, gmId, outcomes, kitAnswers } = parkOnTrauma();
    room.handle(gmId, { type: "encounter_undo" });
    expect(room.state.combatants.cata!.current.hp).toBe(10);

    for (const sock of [gm, kit]) {
      expect(sock.last("encounter_prompt_withdrawn")?.promptIds).toEqual([TRAUMA]);
      expect(sock.last("encounter_prompt_withdrawn")?.reason).toBe("Decision withdrawn: Little Red Bus's attack can no longer go through (the table was undone under it)");
    }
    expect(ledgerOf(room).pendingCount).toBe(0);

    kitAnswers();
    expect(room.state.combatants.bers!.current.hp).toBe(12);
    expect(room.state.combatants.cata!.current.hp).toBe(10);
    expect(outcomes.some((o) => o.endsWith(": Mount 1 (wpn_b)"))).toBe(false);
  });

  test("an undo that touches none of its units leaves it pending, and the answer still lands", () => {
    const { room, kit, gmId, kitAnswers } = parkOnTrauma();
    const bystander: Combatant = { ...cataphract(10), id: "bystander", name: "Bystander", controllerSlotId: undefined, pos: squareCell(5, 5) };
    room.handle(gmId, { type: "encounter_command", seq: 4, command: { type: "add_combatant", actorId: gmId, combatant: bystander } });
    room.handle(gmId, { type: "encounter_undo" });
    expect(room.state.combatants.bystander).toBeUndefined();
    expect(kit.last("encounter_prompt_withdrawn")).toBeUndefined();
    kitAnswers();
    expect(room.state.combatants.cata!.current.resources?.["destroyed:1:0"]).toBe(1);
  });

  test("frees the unit: its next attack resolves instead of waiting on the withdrawn pick", () => {
    // The fresh swing hits (d20 10, d6 5), Aggression picks the Cataphract again (d2 1) and the Chain Axe misses it (d20 1).
    const { room, brin, gmId, brinId } = parkOnTrauma([10, 5, 1, 1]);
    room.handle(gmId, { type: "encounter_undo" });
    room.handle(brinId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "pc1", target: { kind: "unit", id: "bers" }, weapon: "mw_test_axe", accuracy: 0 } });
    expect(brin.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.combatants.bers!.current.hp).toBe(8);
  });
});
