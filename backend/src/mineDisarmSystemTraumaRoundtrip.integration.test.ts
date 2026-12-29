/**
 * **A failed disarm asks the blast VICTIM's owner which system dies — not the disarmer's**
 * (`projects/mine-detect-disarm.md` 2.2).
 *
 * `mineSystemTraumaRoundtrip.integration.test.ts` is the sibling this mirrors (the proximity
 * trigger); read it first. Core p.106: on a failed disarm "the mine detonates as normal", so the
 * burst's System Trauma pick (Core p.80, "of your choice") must reach the damaged mech's owner the
 * same way a trigger's does. Before this project `resolveMineDisarm` ran the burst non-interactive
 * and the engine picked the first valid system silently.
 *
 *   - the disarmer `D` is **alice's**, adjacent to the mine and inside its burst; it saves and
 *     takes half, so it is in the blast and still not the decider;
 *   - the victim `V` is **bob's**; its failed save is exactly lethal, so it loses a structure point
 *     and the System Trauma row halts on the system pick;
 *   - the `encounter_prompt` reaches bob and the GM only, never alice, whose intent it was;
 *   - bob answers alice's echoed intent, and the room accepts it off the pending-decision ledger.
 *
 * The recorded prefix starts with the DISARM check itself, then the burst, so the answered
 * re-submit replays the failed check rather than re-rolling it (a re-roll would draw a `99`, pass,
 * and remove the mine cleanly).
 *
 * **Measured non-vacuity** (2026-09-25): changing `interactive: true` to `false` on the
 * `resolveMineDisarm` call in `packages/rules/src/encounter/referee/refereeDeployAction.ts` takes
 * this file to 1 pass / 3 fail (the three round-trip cases find no prompt); the pass-control stays
 * green. Reverted.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource, spawnMine, systemTraumaPromptId } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
  count(type: EncounterServerMessage["type"]): number {
    return this.received.filter((m) => m.type === type).length;
  }
}

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

function actingBudget(state: EncounterState) {
  if (state.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
  return state.activation.turn.budget;
}

/** Square grid, BURST 2 from the mine: the disarmer adjacent on one side, the victim adjacent on the other. */
const D_CELL: Cell = { grid: "square", x: 0, y: 0 };
const MINE_CELL: Cell = { grid: "square", x: 1, y: 0 };
const V_CELL: Cell = { grid: "square", x: 2, y: 0 };

const V_PROMPT = systemTraumaPromptId("V", 2);

/** The disarmer — alice's, Systems 0, 20 HP: it half-saves the burst and never cascades. */
function disarmer(): Combatant {
  return {
    id: "D",
    kind: "mech",
    name: "Sapper",
    controllerSlotId: "alice",
    pos: D_CELL,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, systems: 0, allegiance: "pc", maxStructure: 3, maxStress: 4 },
    current: { hp: 20, heat: 0, structure: 3, stress: 4 },
    statuses: [],
  };
}

/** The victim — bob's, exactly 5 HP against the burst's 5 with 0 armor, three ordinary systems. */
function victim(): Combatant {
  return {
    id: "V",
    kind: "mech",
    name: "Bystander",
    controllerSlotId: "bob",
    pos: V_CELL,
    base: {
      maxHp: 5, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      maxStructure: 3, maxStress: 4,
      equippedSystems: [
        { id: "ms_type_i_flight_system", instanceId: "system:0", name: "Type-I Flight System" },
        { id: "ms_expanded_compartment", instanceId: "system:1", name: "Expanded Compartment" },
        { id: "ms_personalizations", instanceId: "system:2", name: "Personalizations" },
      ],
    },
    current: { hp: 5, heat: 0, structure: 3, stress: 4 },
    statuses: [],
  };
}

/** A gated room with the mine placed, both mechs pre-placed (no `move_token`, which would trigger it), and the disarmer acting. */
function arena(encounterId: string, dice: number[]) {
  const room = new EncounterRoom({ encounterId, initial: emptyEncounter(encounterId, encounterId, "2d-square"), roleOf, dice: scriptedDiceSource(dice) });
  const gm = new FakeSocket();
  const alice = new FakeSocket();
  const bob = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  const bobId = room.join(bob, "bob");
  const add = (combatant: Combatant): void => {
    room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant } });
  };
  add(disarmer());
  add(victim());
  // `damage` is a dice spec so the burst rolls once, after the disarm check.
  const mine = unwrap(spawnMine({ combatantId: "mine1", name: "Bouncer", burstRadius: 2, damage: { count: 1, sides: 6 }, damageType: "kinetic", saveAxis: "systems", saveDc: 10 }));
  add({ ...mine, pos: MINE_CELL });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmid, combatantId: "D" } });
  return { room, gm, alice, bob, aliceId, bobId };
}

const DISARM = { type: "request_disarm_mine", actor: "D", target: "mine1" } as const;
const recordedDiceOf = (prompt: { intent: unknown }) => (prompt.intent as { recordedDice?: number[] }).recordedDice;

/**
 * Draw order: the disarm check d20 `1` (+0 vs DC 10, fail) → the burst `1d6` `5` → targets in id
 * order: `D`'s save `20` (pass, 3 damage) → `V`'s save `1` (fail, 5, lethal) → `V`'s structure pool
 * `3` (System Trauma) → category `5` (a system) ⇒ the halt. The `99`s are the tripwire.
 */
const SCRIPT = [1, 5, 20, 1, 3, 5, 99, 99];
const PREFIX = [1, 5, 20, 1, 3, 5];

describe("a failed disarm raises the System Trauma pick to the blast victim's owner", () => {
  test("the prompt's decider is the victim, reaching its controller and the GM, never the disarmer's", () => {
    const { room, gm, alice, bob, aliceId } = arena("disarm-trauma-offer", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: DISARM });

    const prompt = bob.last("encounter_prompt")!.prompt;
    expect(prompt.who).toBe("V");
    expect(prompt.promptId).toBe(V_PROMPT);
    expect(prompt.whoSlotIds).toEqual(["bob"]);
    expect(bob.count("encounter_prompt")).toBe(1);
    expect(gm.count("encounter_prompt")).toBe(1);
    expect(alice.count("encounter_prompt")).toBe(0);
    expect(prompt.options.map((o) => o.id)).toEqual(["system:0", "system:1", "system:2"]);
    expect(recordedDiceOf(prompt)).toEqual(PREFIX);

    // A whole-resolution halt: nothing applied, not the mine's removal, not the Quick action.
    expect(room.state.combatants["mine1"]).toBeDefined();
    expect(room.state.combatants["D"]!.current.hp).toBe(20);
    expect(room.state.combatants["V"]!.current.structure).toBe(3);
    expect(actingBudget(room.state).actions).toBe(2);
  });

  test("the answered re-submit destroys the CHOSEN system, spends the mine and the disarmer's one Quick action", () => {
    const { room, bob, aliceId, bobId } = arena("disarm-trauma-answer", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: DISARM });
    const prompt = bob.last("encounter_prompt")!.prompt;
    const answered = { ...prompt.intent, choices: { [V_PROMPT]: "system:2" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });

    const v = room.state.combatants["V"]!;
    expect(v.current.resources?.["destroyed:system:2"]).toBe(1);
    expect(v.current.resources?.["destroyed:system:0"]).toBeUndefined();
    expect(v.current.structure).toBe(2);
    expect(room.state.combatants["mine1"]).toBeUndefined();
    // The disarmer half-saved: 20 - ceil(5/2) = 17. One Quick action, charged once.
    expect(room.state.combatants["D"]!.current.hp).toBe(17);
    expect(actingBudget(room.state).actions).toBe(1);
  });

  test("the re-submit replays the failed disarm check rather than re-rolling it", () => {
    // A re-roll would draw a 99: the check passes and the mine is removed with no burst at all.
    const { room, bob, aliceId, bobId } = arena("disarm-trauma-replay", SCRIPT);
    room.handle(aliceId, { type: "encounter_intent", intent: DISARM });
    const prompt = bob.last("encounter_prompt")!.prompt;
    // Hoisted: an inline literal loses to excess-property checking against the `EncounterIntent` union.
    const answered = { ...prompt.intent, choices: { [V_PROMPT]: "system:1" } };
    room.handle(bobId, { type: "encounter_intent", intent: answered });
    expect(room.state.combatants["V"]!.current.structure).toBe(2);
    expect(room.state.combatants["V"]!.current.resources?.["destroyed:system:1"]).toBe(1);
  });
});

describe("control", () => {
  test("a passed disarm draws one die, raises nothing and removes the mine", () => {
    const { room, gm, bob, aliceId } = arena("disarm-trauma-pass", [15, 99]);
    room.handle(aliceId, { type: "encounter_intent", intent: DISARM });
    expect(bob.count("encounter_prompt")).toBe(0);
    expect(gm.count("encounter_prompt")).toBe(0);
    expect(room.state.combatants["mine1"]).toBeUndefined();
    expect(room.state.combatants["V"]!.current.hp).toBe(5);
    expect(actingBudget(room.state).actions).toBe(1);
  });
});
