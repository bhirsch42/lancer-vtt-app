/**
 * The AI makes every attack of an NPC multi-attack weapon (`npc-gaps` 1.3). A tier-3 Goliath's Drum
 * Shotgun "can make three attacks at a time" (Core p.299): its first attack opens the attack lock,
 * and autoplay fires the remaining two at the same target while it stands, rather than leaving the
 * lock open with attacks unmade. Over a real {@link DirectRefereeHandle}.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { activeAttack, applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource, spawnNpc, type NpcClassBlock, type NpcTier } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { autoplayActivation } from "./autoplay";
import { DirectRefereeHandle } from "./directRefereeHandle";

const GM = "gm";
const compendium = loadCoreCompendium();
const V3_LCP = join(import.meta.dir, "..", "..", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

function goliath(tier: NpcTier): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_goliath")!;
  return { ...unwrap(spawnNpc({ combatantId: "gol", npcClass, tier, compendium: new Compendium([pack]) })), pos: squareCell(1, 1) };
}

/** A reaction-free PC-side target with room for three hits. */
const mark: Combatant = {
  id: "pc", kind: "npc", name: "pc", pos: squareCell(5, 1),
  base: { allegiance: "pc", maxHp: 40, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
  current: { hp: 40, heat: 0 },
  statuses: [],
};

function field(tier: NpcTier): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [goliath(tier), mark]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  s = unwrap(applyEncounter(s, { type: "set_activation", actorId: GM, activation: freshActivation("npc") })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: "gol" })).state;
}

describe("autoplayActivation — a multi-attack weapon makes all its attacks", () => {
  test.each([
    [3, 3],
    [1, 1],
  ] as const)("a tier-%i Goliath fires its Drum Shotgun %i time(s) and completes the activation", async (tier, attacks) => {
    const handle = new DirectRefereeHandle({ state: field(tier), dice: scriptedDiceSource([18, 18, 18, 18, 18, 18]), compendium, actorId: GM });
    const outcome = await autoplayActivation({ handle, unitId: "gol", compendium });

    expect(outcome.kind).toBe("completed");
    for (const step of outcome.steps) expect(step.observation.rejection).toBeNull();
    const shots = outcome.steps.filter((s) => s.op === "attack");
    expect(shots).toHaveLength(attacks);
    const final = outcome.steps[outcome.steps.length - 1]!.observation.state;
    expect(final.combatants.pc!.current.hp).toBe(40 - 5 * attacks);
    expect(activeAttack(final.activation)).toBeNull();
  });
});
