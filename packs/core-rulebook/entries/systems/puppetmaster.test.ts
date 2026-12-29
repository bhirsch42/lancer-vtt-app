/**
 * Entry test — `ms_puppetmaster` (PUPPETMASTER, Hydra LL1), two Quick Tech actions.
 *
 * Guide the Flock: "Move any number of drones within Sensors – including those belonging to other
 * characters – up to 4 spaces in any direction."
 *
 * Electropulse: "Characters of your choice within Sensors adjacent to any Drone or Deployable, even
 * those they own, take 2 energy damage."
 *
 * Every activation runs through `refereeIntent` on the Hydra's (H, Sensors 8) own turn. H's hive
 * drone stands at (5,0) and an enemy drone at (0,5); a third drone at (12,0) is outside Sensors.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Cell, type Combatant, type EncounterCommand, type EncounterState } from "@lancer-vtt/domain";
import { refereeCommand, refereeIntent, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type GenericResolutionIntent, type OverlayEntry, type RefereePlan } from "@lancer-vtt/rules";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_puppetmaster";
const GUIDE = `${ENTITY_ID}:0`;
const PULSE = `${ENTITY_ID}:1`;
const PULSE_PROMPT = "ms_puppetmaster#electropulse";
const shipped = loadEntry(ENTITY_ID);
const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, ms_hive_drone: loadEntry("ms_hive_drone") };

function hydra(systems = [{ id: ENTITY_ID, instanceId: "system:0", name: "PUPPETMASTER" }]): Combatant {
  const c = combatant("H", { equippedSystems: systems, pos: squareCell(0, 0) });
  return { ...c, base: { ...c.base, sensors: 8 } };
}

function drone(id: string, pos: Cell, over: { side?: "pc" | "npc"; hive?: true } = {}): Combatant {
  const c = combatant(id, { allegiance: over.side ?? "pc", pos, maxHp: 5, size: 0.5 });
  return {
    ...c,
    kind: "drone",
    ...(over.hive ? { auraProfile: { radius: 2, facets: ["ally_soft_cover" as const] }, deployedFrom: { combatantId: "H", entryId: "ms_hive_drone" } } : {}),
  };
}

const HIVE = drone("hive", squareCell(5, 0), { hive: true });
const ENEMY_DRONE = drone("edrone", squareCell(0, 5), { side: "npc" });
const FAR_DRONE = drone("far", squareCell(12, 0), { side: "npc" });

const act = (state: EncounterState, cmd: EncounterCommand) => unwrap(applyEncounter(state, cmd)).state;
const onTurn = (state: EncounterState, id = "H") => act(state, { type: "activate_unit", actorId: "gm", combatantId: id });

function activate(state: EncounterState, action: string, choices: Record<string, string> = {}): RefereePlan {
  const intent: RequestActivate = { type: "request_activate", actor: "H", action, choices };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
}

const settled = (plan: RefereePlan): EncounterState => {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
};
const hp = (state: EncounterState, id: string) => state.combatants[id]!.current.hp;

describe("ms_puppetmaster — Guide the Flock and Electropulse", () => {
  test("the entry: two quick_tech actions, a drone for_each within Sensors and an any-count pick of characters next to a drone or deployable", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick_tech",
          effect: [{ op: "for_each", in: { shape: "disk", size: 0, size_from: "sensors", origin: "self", select: "drone" }, as: "target", effect: [{ op: "move_up_to", target: "target", dist: 4 }] }],
        },
        {
          kind: "action",
          activation: "quick_tech",
          effect: [
            {
              op: "choose_from_area",
              prompt: PULSE_PROMPT,
              in: { shape: "disk", size: 0, size_from: "sensors", origin: "self", select: "character", where: { op: "adjacent_to_deployed", who: "target" } },
              as: "target",
              include_self: true,
              count: "any",
              effect: [{ op: "damage", amount: 2, dtype: "energy", target: "target" }],
            },
          ],
        },
      ],
    });
  });

  test("reachability: the fixture carries the system in base.equippedSystems", () => {
    expect(verifyEntryCarrier({ state: arena(hydra()), combatantId: "H", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  describe("Guide the Flock", () => {
    test("asks once per drone within Sensors, the enemy's included, each on the board", () => {
      const state = onTurn(arena(hydra(), HIVE, ENEMY_DRONE, FAR_DRONE));
      const first = activate(state, GUIDE);
      expect(first.needsDecision).toMatchObject({ promptId: "move_up_to:edrone", answerKind: "cell" });
      const second = activate(state, GUIDE, { "move_up_to:edrone": "0,8" });
      expect(second.needsDecision).toMatchObject({ promptId: "move_up_to:hive", answerKind: "cell" });
    });

    test("moves its own drone and an enemy drone; the drone outside Sensors and the mech in range are never asked", () => {
      const goblin = combatant("G", { allegiance: "npc", pos: squareCell(3, 3) });
      const state = onTurn(arena(hydra(), HIVE, ENEMY_DRONE, FAR_DRONE, goblin));
      const after = settled(activate(state, GUIDE, { "move_up_to:edrone": "0,8", "move_up_to:hive": "8,1" }));
      expect(after.combatants.edrone!.pos).toEqual(squareCell(0, 8));
      expect(after.combatants.hive!.pos).toEqual(squareCell(8, 1));
      expect(after.combatants.far!.pos).toEqual(squareCell(12, 0));
      expect(after.combatants.G!.pos).toEqual(squareCell(3, 3));
    });

    test("a drone's own space leaves it, and a space 5 away is refused for the board pick", () => {
      const state = onTurn(arena(hydra(), HIVE, ENEMY_DRONE));
      const stays = settled(activate(state, GUIDE, { "move_up_to:edrone": "0,5", "move_up_to:hive": "5,0" }));
      expect(stays.combatants.edrone!.pos).toEqual(squareCell(0, 5));
      expect(stays.combatants.hive!.pos).toEqual(squareCell(5, 0));
      const tooFar = activate(state, GUIDE, { "move_up_to:edrone": "0,10" });
      expect(tooFar.needsDecision).toMatchObject({ promptId: "move_up_to:edrone" });
    });

    test("a hive moved onto a hostile takes its field along: nothing on arrival, 1 AP at the hostile's turn start", () => {
      const goblin = combatant("G", { allegiance: "npc", armor: 1, pos: squareCell(8, 3) });
      let state = onTurn(arena(hydra(), HIVE, goblin));
      state = settled(activate(state, GUIDE, { "move_up_to:hive": "8,1" }));
      expect(hp(state, "G")).toBe(20);
      const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay };
      for (const command of [
        { type: "end_turn", actorId: "gm", combatantId: "H" },
        { type: "activate_unit", actorId: "gm", combatantId: "G" },
      ] as const) {
        const plan = refereeCommand(state, command, ctx);
        expect(plan.rejection).toBeUndefined();
        state = plan.finalState;
      }
      expect(hp(state, "G")).toBe(19);
    });

    test("wrong carrier: a mech without PUPPETMASTER is refused", () => {
      const state = onTurn(arena(hydra([]), HIVE));
      expect(activate(state, GUIDE, { "move_up_to:hive": "8,1" }).rejection).toBeDefined();
    });
  });

  describe("Electropulse", () => {
    // Goblin (6,0) and Ronin (4,0) flank H's hive; Whiz (5,1) is under it. A mine at (0,6) has Cara
    // (1,6) next to it, and Xeno (13,0) sits beside the drone outside Sensors.
    const mine: Combatant = { ...combatant("mine", { kind: "deployable", allegiance: "npc", pos: squareCell(0, 6) }), mineProfile: { armed: true, burstRadius: 1 }, deployedFrom: { combatantId: "G", entryId: "ms_hex_charges" } };
    const scene = () =>
      onTurn(
        arena(
          hydra(),
          HIVE,
          FAR_DRONE,
          mine,
          combatant("G", { allegiance: "npc", pos: squareCell(6, 0) }),
          combatant("R", { allegiance: "npc", pos: squareCell(4, 0) }),
          combatant("W", { pos: squareCell(5, 1) }),
          combatant("C", { allegiance: "npc", pos: squareCell(1, 6) }),
          combatant("X", { allegiance: "npc", pos: squareCell(13, 0) }),
        ),
      );

    test("the worked example: three are eligible, the Hydra picks Goblin and Ronin on the board, each takes 2 energy", () => {
      const state = scene();
      const ask = activate(state, PULSE);
      expect(ask.needsDecision).toMatchObject({ promptId: PULSE_PROMPT, answerKind: "combatants" });
      expect(ask.needsDecision!.options.map((o) => o.id)).toEqual(["G", "R", "W"]);
      const after = settled(activate(state, PULSE, { [PULSE_PROMPT]: "G,R" }));
      expect([hp(after, "G"), hp(after, "R"), hp(after, "W")]).toEqual([18, 18, 20]);
    });

    test("a character adjacent to its own drone counts: the Hydra next to its hive is offered", () => {
      const state = onTurn(arena(hydra(), drone("hive", squareCell(1, 0), { hive: true })));
      expect(activate(state, PULSE).needsDecision!.options.map((o) => o.id)).toEqual(["H"]);
    });

    test("picking none deals nothing", () => {
      const after = settled(activate(scene(), PULSE, { [PULSE_PROMPT]: "" }));
      expect([hp(after, "G"), hp(after, "R"), hp(after, "W")]).toEqual([20, 20, 20]);
    });

    test("wrong carrier: a character next to only a mine, or next to a drone outside Sensors, is not offered; a mech without the system is refused", () => {
      const options = activate(scene(), PULSE).needsDecision!.options.map((o) => o.id);
      expect(options).not.toContain("C");
      expect(options).not.toContain("X");
      expect(activate(onTurn(arena(hydra([]), HIVE, combatant("G", { allegiance: "npc", pos: squareCell(6, 0) }))), PULSE).rejection).toBeDefined();
    });
  });
});
