/**
 * `fireLifecycleTriggerInto`'s warnings reach the table. A turn/round-edge clause's advisory rides
 * the `lifecycle_trigger` entry's resolution rider, the same convention as the damage trigger
 * (`fireDamageTakenWarnings.test.ts`). The carrier is Regenerator (Monstrosity)'s shipped turn-end
 * heal with a test-local advisory appended (the shipped entry carries none since `npc-gaps` 2.6 made
 * its energy-damage suppression real), so the arm keeps a real turn-edge clause without depending on
 * shipped copy. A lifecycle fire with no warnings carries no rider.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { SEED_OVERLAY, parseOverlayEntry, type LoadedOverlay, type OverlayEntry } from "../effects";
import { refereeCommand, type RefereeCommandCtx } from "./refereeCommand";
import { isResolutionBroadcastRider } from "./refereeIntent";

const REGENERATOR = "npcf_regenerator_monstrosity";
const LOUD = "test_loud_regenerator";

function loadShipped(id: string): OverlayEntry {
  const path = join(import.meta.dir, "../../../../../packs/core-rulebook/sidecar/overlay", `${id}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")));
  if (!gated.success) throw new Error(`shipped sidecar entry ${id} failed the schema gate: ${gated.error}`);
  return gated.data;
}

const shipped = loadShipped(REGENERATOR);
/** The shipped clauses with an advisory appended to the turn-end heal: same heal, same edge, plus a line. */
const loud: OverlayEntry = {
  id: LOUD,
  effects: shipped.effects.map((e) => ("on" in e && e.on === "end_turn" ? { ...e, effect: [...e.effect, { op: "advisory", message: "REGENERATOR — test advisory" }] } : e)),
} as OverlayEntry;
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [REGENERATOR]: shipped, [LOUD]: loud };
const CTX: RefereeCommandCtx = { actorId: "gm", dice: scriptedDiceSource([]), overlay: OVERLAY };

const PC: Combatant = {
  id: "pc1",
  kind: "mech",
  name: "pc1",
  base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
  current: { hp: 10, heat: 0 },
  statuses: [],
};

function monstrosity(featureId: string): Combatant {
  return {
    id: "mon",
    kind: "npc",
    name: "Monstrosity",
    base: { allegiance: "npc", maxHp: 14, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], npcFeatureEffectIds: [featureId] },
    current: { hp: 2, heat: 0 },
    statuses: [],
  };
}

/** The PC's turn spent, the Monstrosity mid-turn, then its turn ended through the referee's real end-turn path. */
function endTurn(featureId: string) {
  let s: EncounterState = emptyEncounter("enc", "Arena");
  for (const c of [monstrosity(featureId), PC]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" })).state;
  s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" })).state;
  const plan = refereeCommand(s, { type: "end_turn", actorId: "gm", combatantId: "mon" }, CTX);
  if (plan.rejection) throw new Error(`end_turn rejected: ${plan.rejection.message}`);
  return plan;
}

describe("fireLifecycleTriggerInto — a turn-edge fire's warnings ride its entry", () => {
  test("a turn-end heal with an advisory carries it on a lifecycle_trigger rider", () => {
    const plan = endTurn(LOUD);
    expect(plan.finalState.combatants["mon"]!.current.hp).toBe(6);
    const riders = plan.entries.map((e) => e.broadcastRider).filter(isResolutionBroadcastRider);
    const lifecycle = riders.filter((r) => r.resolution.kind === "lifecycle_trigger");
    expect(lifecycle).toHaveLength(1);
    expect(lifecycle[0]!.resolution.actorId).toBe("gm");
    expect(lifecycle[0]!.resolution.steps.some((s) => s.op === "hp_delta" && s.target === "mon" && s.delta === 4)).toBe(true);
    expect(lifecycle[0]!.resolution.warnings?.some((w) => w.startsWith("REGENERATOR"))).toBe(true);
  });

  test("the shipped heal, which has no advisory, carries no rider", () => {
    const plan = endTurn(REGENERATOR);
    expect(plan.finalState.combatants["mon"]!.current.hp).toBe(6);
    expect(plan.entries.map((e) => e.broadcastRider).filter(isResolutionBroadcastRider).filter((r) => r.resolution.kind === "lifecycle_trigger")).toEqual([]);
  });
});
