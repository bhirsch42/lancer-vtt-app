/**
 * Entry test — `ms_restock_drone` (Lancaster LL1, Limited 2, Unique): "Expend a charge to deploy a
 * restock drone to any free, adjacent space, where it primes at the end of your turn." The drone:
 * "While adjacent to this drone, allied characters can activate it as a quick action, clearing 1d6
 * heat and one condition, and reloading one Loading weapon. After being activated, the drone
 * immediately disintegrates."
 *
 * **Scope** (`ll1-drones` 6.3): the clause content off a hand-built `equippedSystems` carrier through
 * the referee — the Priming deploy, the activation's heat, condition pick and reload, and the wrong
 * carriers. The real `spawnMech` mint and the Limited 2 pool live in
 * `packages/rules/src/encounter/restockDroneRealSpawn.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { hasStatus, isWeaponLoaded, loadedResourceKey, squareCell, weaponInstanceKey, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { refereeCommand, refereeIntent, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier, type OverlayEntry } from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_restock_drone";
const RESTOCK = `${ENTITY_ID}#Restock`;
const CONDITION_PROMPT = `${ENTITY_ID}#condition`;
const DRONE = "A:restock_drone:0:0";
const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const CANNON: WeaponProfile = { id: "w_cannon", name: "Cannon", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, loading: true };

const carrier = (systems = [{ id: ENTITY_ID, instanceId: "system:0", name: "Restock Drone" }]): Combatant => combatant("A", { equippedSystems: systems, pos: squareCell(2, 2) });

/** An ally at `pos` with `heat`, the named conditions, and an unloaded Loading cannon. */
function ally(id: string, pos: Cell, opts: { conditions?: string[]; side?: "pc" | "npc"; heat?: number } = {}): Combatant {
  const c = combatant(id, { pos, weapons: [CANNON], heat: opts.heat ?? 5, allegiance: opts.side ?? "pc", resources: { [loadedResourceKey(weaponInstanceKey(CANNON))]: 0 } });
  return { ...c, statuses: (opts.conditions ?? ["Jammed"]).map((name) => ({ name, expiry: { kind: "until_removed" as const } })) };
}

const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay };
const run = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState => {
  const plan = refereeCommand(state, command, ctx);
  expect(plan.rejection).toBeUndefined();
  return plan.finalState;
};
const activate = (state: EncounterState, intent: RequestActivate, dice: number[] = []) => refereeIntent(state, intent, { ...ctx, dice: scriptedDiceSource(dice), checkpointConsumers: [] });

/** A deploys the drone at (3,2) on its turn. With `primed`, A's turn then ends and the drone primes. */
function deployed(opts: { primed?: true }, ...others: Combatant[]): EncounterState {
  let s = run(arena(carrier(), ...others), { type: "activate_unit", actorId: "gm", combatantId: "A" });
  const plan = activate(s, { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, sites: [squareCell(3, 2)] });
  expect(plan.rejection).toBeUndefined();
  s = plan.finalState;
  return opts.primed ? run(s, { type: "end_turn", actorId: "gm", combatantId: "A" }) : s;
}
const restock = (actor: string, choices: Record<string, string> = {}): RequestActivate => ({ type: "request_activate", actor, action: RESTOCK, target: DRONE, choices });

describe("ms_restock_drone — deploy and activation (ll1-drones 6.3)", () => {
  test("reachability: the carrier holds the system in equippedSystems", () => {
    expect(verifyEntryCarrier({ state: arena(carrier()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("deploy to a free adjacent space: a Priming Size-½ drone, 5 HP, 10/10; a space 2 away is refused", () => {
    const drone = deployed({}).combatants[DRONE]!;
    expect(drone).toMatchObject({ kind: "drone", pos: squareCell(3, 2), current: { hp: 5 } });
    expect(drone.base).toMatchObject({ size: 0.5, maxHp: 5, evasion: 10, edef: 10, allegiance: "pc" });
    expect(hasStatus(drone.statuses, "Priming")).toBe(true);
    const far = activate(run(arena(carrier()), { type: "activate_unit", actorId: "gm", combatantId: "A" }), { type: "request_activate", actor: "A", action: `${ENTITY_ID}:0`, sites: [squareCell(4, 2)] });
    expect(Object.keys(far.finalState.combatants)).not.toContain(DRONE);
  });

  test("primed, an adjacent ally clears 1d6 heat, the condition it picks, and reloads; the drone disintegrates", () => {
    const s = deployed({ primed: true }, ally("B", squareCell(4, 2), { conditions: ["Jammed", "Shredded"] }));
    const plan = activate(s, restock("B", { [CONDITION_PROMPT]: "Shredded" }), [3]);
    expect(plan.rejection).toBeUndefined();
    const b = plan.finalState.combatants.B!;
    expect(b.current.heat).toBe(2);
    expect(hasStatus(b.statuses, "Shredded")).toBe(false);
    expect(hasStatus(b.statuses, "Jammed")).toBe(true);
    expect(isWeaponLoaded(b.current.resources, weaponInstanceKey(CANNON))).toBe(true);
    expect(plan.finalState.combatants[DRONE]).toBeUndefined();
  });

  test("an unanswered condition pick asks the activator, offering only the conditions it carries", () => {
    const plan = activate(deployed({ primed: true }, ally("B", squareCell(4, 2), { conditions: ["Jammed", "Slowed", "Prone"] })), restock("B"), [3]);
    expect(plan.needsDecision?.promptId).toBe(CONDITION_PROMPT);
    expect(plan.needsDecision!.options.map((o) => o.id)).toEqual(["Jammed", "Slowed"]);
  });

  test("the deployer adjacent to its own primed drone is an allied character and may use it", () => {
    const s = deployed({ primed: true });
    const plan = activate(s, restock("A"), [2]);
    expect(plan.rejection).toBeUndefined();
    expect(plan.finalState.combatants[DRONE]).toBeUndefined();
  });

  test("wrong carrier: before it primes, from 2 away, and by a hostile, it is refused", () => {
    expect(activate(deployed({}, ally("B", squareCell(4, 2))), restock("B"), [3]).rejection?.message).toContain("not available");
    expect(activate(deployed({ primed: true }, ally("F", squareCell(5, 2))), restock("F"), [3]).rejection?.message).toContain("does not carry");
    expect(activate(deployed({ primed: true }, ally("H", squareCell(4, 2), { side: "npc" })), restock("H"), [3]).rejection?.message).toContain("does not carry");
  });
});
