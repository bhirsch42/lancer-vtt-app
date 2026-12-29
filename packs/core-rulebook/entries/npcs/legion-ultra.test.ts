/**
 * Entry test — `npcf_legion_ultra` (Ultra template, optional Trait): "+[rules text omitted]
 * ." The E-Defense folds at spawn; this entry carries the
 * Accuracy on the carrier's own tech attacks (`npc-gaps` 1.4). The drive is
 * `../_helpers/npc-roll-accuracy.ts`.
 */
import { describe, expect, test } from "bun:test";
import { squareCell } from "@lancer-vtt/domain";
import { verifyEntryCarrier } from "@lancer-vtt/rules";
import { RIFLE, TECH_PROBE, attackToHit, contributionOf, overlayWith, spawnRealNpc } from "../_helpers/npc-roll-accuracy";
import { arena, combatant } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_legion_ultra";
const SPAWN = { classId: "npcc_assault", templateIds: ["npct_ultra"], optional: [ENTITY_ID] };

describe(ENTITY_ID, () => {
  test("reachability: a real Ultra carries Legion in npcFeatureEffectIds, and its +4 E-Defense folds at spawn", () => {
    const ultra = spawnRealNpc(SPAWN);
    const plain = spawnRealNpc({ classId: "npcc_assault", templateIds: ["npct_ultra"] });
    expect(ultra.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(verifyEntryCarrier({ state: arena(ultra), combatantId: "npc", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
    expect(ultra.base.edef).toBe(plain.base.edef + 4);
  });

  test("the Ultra's tech attack takes +1 Accuracy; its ranged attack does not; without the entry, neither does", () => {
    const state = arena(spawnRealNpc(SPAWN, [TECH_PROBE, RIFLE]), combatant("pc", { pos: squareCell(3, 0) }));
    const loaded = overlayWith([ENTITY_ID]);
    expect(contributionOf(attackToHit({ state, attacker: "npc", target: "pc", weapon: TECH_PROBE.id, tech: true, overlay: loaded }), ENTITY_ID)).toBe(1);
    expect(contributionOf(attackToHit({ state, attacker: "npc", target: "pc", weapon: RIFLE.id, overlay: loaded }), ENTITY_ID)).toBe(0);
    expect(contributionOf(attackToHit({ state, attacker: "npc", target: "pc", weapon: TECH_PROBE.id, tech: true, overlay: overlayWith([]) }), ENTITY_ID)).toBe(0);
  });
});
