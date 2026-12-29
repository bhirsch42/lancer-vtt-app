/**
 * Entry test — `npcf_heavy_frame_goliath` (Goliath, Trait), Core p.300.
 *
 * See the entry module's doc comment for the full authoring writeup and Open fork F5. RAW:
 * "[rules text omitted] by smaller characters."
 *
 * This test proves the SHIPPED clause against a real spawned Goliath at the DSL-atom level
 * (`interpretEffect`, the same seam `smallerCharacterImmunity`'s own read sites use) — a smaller
 * acting character's push and Prone application are vetoed; an equal-or-larger one's are not. The
 * full engine-integration coverage (Ram, Knockback, Impale, bulldoze, a real `EncounterRoom`) is
 * proven by `backend/src/npcGoliathHeavyFrameGuardian.integration.test.ts` (Phase 17.3), which this
 * test does not duplicate — it re-proves reachability and the SHIPPED entry's own shape.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { squareCell, type Combatant } from "@lancer-vtt/domain";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { interpretEffect, scriptedDiceSource, SEED_OVERLAY, spawnNpc, verifyEntryCarrier, type NpcClassBlock } from "@lancer-vtt/rules";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_heavy_frame_goliath";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Goliath (tier 1, Size 3) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealGoliath(combatantId = "goliath", pos = squareCell(5, 1)): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const goliathClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_goliath");
  if (!goliathClass) throw new Error("npcc_goliath not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: goliathClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_goliath: ${r.error}`);
  return { ...r.value, pos };
}

describe("npcf_heavy_frame_goliath — a real Goliath can't be pushed or knocked Prone by a smaller character", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as gated immunity to forced_move and Prone, both from: smaller_character", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          mod: {
            immunity: [
              { kind: "forced_move", from: "smaller_character" },
              { kind: "status", name: "Prone", from: "smaller_character" },
            ],
          },
        },
      ],
    });
  });

  test("reachability: a REAL spawned Goliath (Size 3) carries the feature in base.npcFeatureEffectIds (type: Trait — never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const goliath = spawnRealGoliath();
    expect(goliath.base.size).toBe(3);
    expect(goliath.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(goliath.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    const state = arena(goliath);
    expect(verifyEntryCarrier({ state, combatantId: "goliath", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("a Size-1 acting character's push is vetoed: no forced_move step, a named Heavy Frame warning", () => {
    const goliath = spawnRealGoliath();
    const small = { ...combatant("small", { size: 1 }), pos: squareCell(3, 1) };
    const state = arena(goliath, small);
    const r = interpretEffect([{ op: "forced_move", dist: 2, target: "target", away_from: "attacker" }], {
      state,
      actors: { self: "small", attacker: "small", target: "goliath" },
      dice: scriptedDiceSource([]),
      overlay,
    });
    expect(r.steps).toEqual([]);
    expect(r.warnings).toEqual([
      "Goliath: can't be moved by a smaller character (npcf_heavy_frame_goliath) — small is Size 1, Goliath is Size 3; not applied.",
    ]);
  });

  test("a Size-3 (equal) acting character's push is NOT vetoed", () => {
    const goliath = spawnRealGoliath();
    const big = { ...combatant("big", { size: 3 }), pos: squareCell(2, 1) };
    const state = arena(goliath, big);
    const r = interpretEffect([{ op: "forced_move", dist: 2, target: "target", away_from: "attacker" }], {
      state,
      actors: { self: "big", attacker: "big", target: "goliath" },
      dice: scriptedDiceSource([]),
      overlay,
    });
    expect(r.steps).toEqual([expect.objectContaining({ op: "forced_move", target: "goliath" })]);
    expect(r.warnings).toEqual([]);
  });

  test("a Size-1 acting character's Prone application is vetoed: no status_add step, a named Heavy Frame warning", () => {
    const goliath = spawnRealGoliath();
    const small = { ...combatant("small", { size: 1 }), pos: squareCell(4, 1) };
    const state = arena(goliath, small);
    const r = interpretEffect([{ op: "add_status", status: "Prone", target: "target", until: { kind: "until_removed" } }], {
      state,
      actors: { self: "small", attacker: "small", target: "goliath" },
      dice: scriptedDiceSource([]),
      overlay,
    });
    expect(r.steps).toEqual([]);
    expect(r.warnings).toEqual([
      "Goliath: can't be knocked Prone by a smaller character (npcf_heavy_frame_goliath) — small is Size 1, Goliath is Size 3; not applied.",
    ]);
  });

  test("control: without the entry in the overlay, the same Size-1 push and Prone both apply", () => {
    const goliath = spawnRealGoliath();
    const small = { ...combatant("small", { size: 1 }), pos: squareCell(3, 1) };
    const state = arena(goliath, small);
    const push = interpretEffect([{ op: "forced_move", dist: 2, target: "target", away_from: "attacker" }], {
      state,
      actors: { self: "small", attacker: "small", target: "goliath" },
      dice: scriptedDiceSource([]),
      overlay: SEED_OVERLAY,
    });
    expect(push.steps).toEqual([expect.objectContaining({ op: "forced_move", target: "goliath" })]);
    const prone = interpretEffect([{ op: "add_status", status: "Prone", target: "target", until: { kind: "until_removed" } }], {
      state,
      actors: { self: "small", attacker: "small", target: "goliath" },
      dice: scriptedDiceSource([]),
      overlay: SEED_OVERLAY,
    });
    expect(prone.steps).toEqual([expect.objectContaining({ op: "status_add", target: "goliath", status: "Prone" })]);
  });
});
