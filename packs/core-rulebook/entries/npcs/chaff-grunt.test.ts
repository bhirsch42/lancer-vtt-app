/**
 * Entry test — `npcf_chaff_grunt` (Grunt template, base Trait), Core p.322: "[rules text omitted]
 *
 * ."
 *
 * The carrier is a REAL Grunt Assault off the purchased v3 fixture; the Trait rides
 * `npcFeatureEffectIds`. Two save paths deal damage on a pass, and both are driven:
 *   1. a `force_save` whose `on_pass` deals damage (the Hex/BB Charges' half-damage shape), fired
 *      by a hand-built mech system, since the clause under test is the Grunt's, not the forcer's;
 *   2. a real mine detonation, whose passed save halves the damage for anyone else.
 * Each runs beside a control, the plain Assault, which takes the damage.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { diceInputSource, resolveActivate, resolveMineDetonation, scriptedDiceSource, SEED_OVERLAY, spawnMine, spawnNpc, verifyEntryCarrier, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap, type RequestActivate } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_chaff_grunt";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const v3 = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
const assaultClass = (v3.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_assault")!;

const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

/** A real tier-1 Assault at `x`, a Grunt when `grunt`, its HP raised so a hit can show. */
function assault(id: string, x: number, grunt: boolean): Combatant {
  const r = spawnNpc({ combatantId: id, npcClass: assaultClass, tier: 1, compendium: new Compendium([v3]), templateIds: grunt ? ["npct_grunt"] : [] });
  if (!r.ok) throw new Error(r.error);
  return { ...r.value, pos: squareCell(x, 0) };
}

/** A test mech system: Quick, every character within Burst 3 makes an AGILITY save (DC 1, so it passes): 2 kinetic on a pass, 5 on a fail. */
const FORCER = "ms_test_chaff_forcer";
const forcerEntry: OverlayEntry = {
  id: FORCER,
  effects: [
    {
      kind: "action",
      activation: "quick",
      effect: [
        {
          op: "for_each",
          as: "target",
          in: { shape: "disk", size: 3, origin: "self", select: "character", exclude_origin: true },
          effect: [{ op: "force_save", stat: "agility", dc: 1, actor: "target", on_pass: [{ op: "damage", amount: 2, dtype: "kinetic", ap: true, target: "target" }], on_fail: [{ op: "damage", amount: 5, dtype: "kinetic", ap: true, target: "target" }] }],
        },
      ],
    },
  ],
};

const hpLoss = (steps: readonly ResolvedStep[], id: string): number => steps.reduce((sum, s) => (s.op === "hp_delta" && s.target === id ? sum - s.delta : sum), 0);

describe("npcf_chaff_grunt — a Grunt that succeeds on a save takes no damage", () => {
  test("reachability: a real Grunt Assault carries the Trait in npcFeatureEffectIds, and its 1 HP folds at spawn", () => {
    const grunt = assault("grunt", 1, true);
    expect(grunt.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(grunt.base.maxHp).toBe(1);
    expect(verifyEntryCarrier({ state: arena(grunt), combatantId: "grunt", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a passed force_save's on_pass damage: the Grunt takes none, the plain Assault takes it", () => {
    const mech = combatant("A", { equippedSystems: [{ id: FORCER, instanceId: "system:0", name: "Forcer" }], pos: squareCell(0, 0) });
    const state = arena(mech, assault("grunt", 1, true), assault("plain", 2, false));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: FORCER };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([10, 10])), actorId: "authority", effects: { overlay: { ...overlay, [FORCER]: forcerEntry } } }));
    const saves = r.steps.filter((s) => s.op === "save");
    expect(saves.map((s) => s.op === "save" && [s.actor, s.result])).toEqual([["grunt", "pass"], ["plain", "pass"]]);
    expect(hpLoss(r.steps, "grunt")).toBe(0);
    expect(r.steps.some((s) => s.op === "damage" && s.target === "grunt")).toBe(false);
    expect(hpLoss(r.steps, "plain")).toBe(2);
    expect(r.warnings.filter((w) => w.includes("a Chaff Grunt takes no damage"))).toEqual(["Assault: a Chaff Grunt takes no damage when it succeeds on a save."]);
  });

  test("a failed save still deals damage normally ('otherwise take damage normally')", () => {
    const failing: OverlayEntry = JSON.parse(JSON.stringify(forcerEntry).replace('"dc":1', '"dc":30'));
    const mech = combatant("A", { equippedSystems: [{ id: FORCER, instanceId: "system:0", name: "Forcer" }], pos: squareCell(0, 0) });
    const state = arena(mech, assault("grunt", 1, true));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: FORCER };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([2])), actorId: "authority", effects: { overlay: { ...overlay, [FORCER]: failing } } }));
    expect(r.steps.find((s) => s.op === "save")).toMatchObject({ actor: "grunt", result: "fail" });
    expect(hpLoss(r.steps, "grunt")).toBe(1); // 5 kinetic against its 1 HP.
  });

  test("a mine: the Grunt that passes the save takes nothing, where the plain Assault takes half", () => {
    const spawned = spawnMine({ combatantId: "mine", name: "Test Mine", burstRadius: 2, damage: 6, damageType: "kinetic", ap: true, saveAxis: "agility", saveDc: 1, armNow: true });
    if (!spawned.ok) throw new Error(spawned.error);
    let state: EncounterState = arena(assault("grunt", 1, true), assault("plain", 2, false));
    state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: { ...spawned.value, pos: squareCell(0, 0) } })).state;
    const r = resolveMineDetonation({ state, mineId: "mine", dice: scriptedDiceSource([10, 10]), overlay });
    expect(hpLoss(r.steps, "grunt")).toBe(0);
    expect(hpLoss(r.steps, "plain")).toBe(3);
    expect(r.warnings.filter((w) => w.includes("a Chaff Grunt takes no damage on a successful save"))).toHaveLength(1);
  });
});
