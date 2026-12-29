/**
 * `fireDamageTakenInto`'s warnings reach the table. At a non-attack damage site (burn, bulldoze,
 * a mine, terrain, GM damage) the fire's `forced_attack` is resolved there since 13.3a
 * (`resolveForcedAttacks`); here the carrier has no such weapon, so the executor skips it with a
 * warning. That warning, and any advisory the fire emits, rides the `damage_trigger` entry's
 * resolution rider. A fire with no warnings carries no rider. The swing itself is proven in
 * `backend/src/npcForcedAttackNonAttackSites.integration.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, squareCell, type Cell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY, type LoadedOverlay } from "../effects";
import { fireDamageTakenInto, isResolutionBroadcastRider } from "./refereeIntent";
import { createScratchExecutor } from "./scratchExecutor";

const LATCH = "Test Latch";

function unit(id: string, pos: Cell, featureIds: string[]): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], npcFeatureEffectIds: featureIds },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  const s = emptyEncounter("enc", "Arena", "2d-square");
  return { ...s, combatants: Object.fromEntries(cs.map((c) => [c.id, c])), order: cs.map((c) => c.id) };
}

const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  test_forced: {
    id: "test_forced",
    effects: [
      {
        kind: "triggered",
        on: "damage",
        match: { family: "damage" },
        effect: [
          { op: "add_status", status: LATCH, target: "self", until: { kind: "end_of_round" } },
          { op: "forced_attack", target: "self", weapon: "npcf_chain_axe_berserker" },
        ],
      },
    ],
  },
  test_quiet: {
    id: "test_quiet",
    effects: [{ kind: "triggered", on: "damage", match: { family: "damage" }, effect: [{ op: "add_status", status: LATCH, target: "self", until: { kind: "end_of_round" } }] }],
  },
} as LoadedOverlay;

function fire(featureId: string) {
  const exec = createScratchExecutor(arena(unit("V", squareCell(0, 0), [featureId])));
  fireDamageTakenInto(exec, { actorId: "gm", dice: scriptedDiceSource([99]), overlay: OVERLAY }, [{ id: "V", final: 3, dtype: "kinetic" }]);
  return exec.finish();
}

describe("fireDamageTakenInto — the fire's warnings ride its entry", () => {
  test("a forced_attack the carrier cannot make is skipped with a warning on the damage_trigger entry", () => {
    const out = fire("test_forced");
    expect(out.entries).toHaveLength(1);
    expect(out.finalState.combatants["V"]!.statuses.some((s) => s.name === LATCH)).toBe(true);
    const rider = out.entries[0]!.broadcastRider;
    expect(isResolutionBroadcastRider(rider)).toBe(true);
    if (!isResolutionBroadcastRider(rider)) return;
    expect(rider.resolution.kind).toBe("damage_trigger");
    expect(rider.resolution.warnings?.some((w) => w === "forced attack by V: it has no npcf_chain_axe_berserker on its loadout — no attack")).toBe(true);
  });

  test("a fire with no warnings carries no rider", () => {
    const out = fire("test_quiet");
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]!.broadcastRider).toBeUndefined();
  });
});
