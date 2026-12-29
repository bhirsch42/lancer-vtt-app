/**
 * Entry test — `npcf_missile_pods_rainmaker` (Rainmaker, base Weapon), Core p.309: "[rules text omitted]
 * ."
 *
 * Off a REAL tier-1 `spawnNpc` Rainmaker, through `refereeIntent`: one attack names B and, with
 * `alsoTargets`, C and D. Each takes its own attack roll (three d20s in the script) and the one
 * flat damage roll (4 explosive at T1) lands on all three. A fourth target is refused, the weapon
 * opens no attack lock (one attack, not three), and the entity out of the overlay refuses any extra
 * target. The weapon freezing no `attacks` count is pinned in `packages/rules/src/encounter/npcMultiAttack.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { activeAttack, applyEncounter, freshActivation, squareCell, weaponInstanceKey, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type GenericResolutionIntent, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_missile_pods_rainmaker";
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

function spawnRainmaker(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_rainmaker");
  if (!npcClass) throw new Error("npcc_rainmaker not in the v3 fixture");
  return unwrap(spawnNpc({ combatantId: "R", npcClass, tier: 1, compendium: new Compendium([pack]) }));
}

/** The Rainmaker at 0,0 on its turn; reaction-free targets B, C, D, E within Range 20. */
function field(): { state: EncounterState; pods: string } {
  const r = { ...spawnRainmaker(), pos: squareCell(0, 0) };
  const foe = (id: string, x: number) => combatant(id, { kind: "object", pos: squareCell(x, 4), evasion: 5 });
  let s = arena(r, foe("B", 0), foe("C", 2), foe("D", 4), foe("E", 6));
  s = unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "R" })).state;
  return { state: s, pods: weaponInstanceKey(r.base.weapons!.find((w) => w.id === ENTITY_ID)!) };
}

function fire(alsoTargets: string[], overlay = OVERLAY) {
  const { state, pods } = field();
  const intent: RequestAttack = { type: "request_attack", attacker: "R", target: { kind: "unit", id: "B" }, weapon: pods, accuracy: 0, alsoTargets };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "gm", dice: scriptedDiceSource([15, 15, 15]), overlay, checkpointConsumers: [] });
}

describe("npcf_missile_pods_rainmaker — 1-3 characters at a time", () => {
  test("carrier vector: the id rides the real Rainmaker's base.weapons", () => {
    const { state } = field();
    expect(verifyEntryCarrier({ state, combatantId: "R", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("B, C and D each take an attack roll and the one 4-explosive damage roll; no attack lock opens", () => {
    const plan = fire(["C", "D"]);
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    const s = plan.finalState;
    expect(["B", "C", "D", "E"].map((id) => s.combatants[id]!.current.hp)).toEqual([16, 16, 16, 20]);
    expect(activeAttack(s.activation)).toBeNull();
  });

  test("a fourth target, and the entity out of the overlay, are refused", () => {
    expect(fire(["C", "D", "E"]).rejection?.message).toContain("at most 3 targets");
    expect(fire(["C"], SEED_OVERLAY).rejection?.message).toContain("one target at a time");
  });
});
