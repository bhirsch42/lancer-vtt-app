/**
 * Entry test — `npcf_supreme_melee_ultra` (Ultra template, optional Trait): "+[rules text omitted]
 *
 * ." This entry carries the Accuracy (`npc-gaps` 1.4); the free action is
 * unauthored and its row reads "GM adjudicates", pinned below. The drive is
 * `../_helpers/npc-roll-accuracy.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { squareCell, weaponInstanceKey, type WeaponProfile } from "@lancer-vtt/domain";
import { enumerateActions, verifyEntryCarrier } from "@lancer-vtt/rules";
import { RIFLE, TECH_PROBE, attackToHit, contributionOf, overlayWith, spawnRealNpc } from "../_helpers/npc-roll-accuracy";
import { arena, combatant } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_supreme_melee_ultra";
const SPAWN = { classId: "npcc_berserker", templateIds: ["npct_ultra"], optional: [ENTITY_ID] };
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

describe(ENTITY_ID, () => {
  const loaded = overlayWith([ENTITY_ID]);

  test("reachability: a real Ultra Berserker carries Supreme Melee in npcFeatureEffectIds", () => {
    const ultra = spawnRealNpc(SPAWN);
    expect(ultra.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(verifyEntryCarrier({ state: arena(ultra), combatantId: "npc", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("the Chain Axe (its real melee weapon) takes +1 Accuracy; a ranged and a tech attack do not; without the entry, the axe does not", () => {
    const ultra = spawnRealNpc(SPAWN, [RIFLE, TECH_PROBE]);
    const axe = { id: weaponInstanceKey((ultra.base.weapons as WeaponProfile[]).find((w) => w.id === "npcf_chain_axe_berserker")!) };
    const state = arena(ultra, combatant("pc", { pos: squareCell(1, 0) }));
    expect(contributionOf(attackToHit({ state, attacker: "npc", target: "pc", weapon: axe.id, overlay: loaded }), ENTITY_ID)).toBe(1);
    expect(contributionOf(attackToHit({ state, attacker: "npc", target: "pc", weapon: RIFLE.id, overlay: loaded }), ENTITY_ID)).toBe(0);
    expect(contributionOf(attackToHit({ state, attacker: "npc", target: "pc", weapon: TECH_PROBE.id, tech: true, overlay: loaded }), ENTITY_ID)).toBe(0);
    expect(contributionOf(attackToHit({ state, attacker: "npc", target: "pc", weapon: axe.id, overlay: overlayWith([]) }), ENTITY_ID)).toBe(0);
  });

  test("not automated: the free Grapple/Ram/melee attack row has no body, so it reads GM adjudicates", () => {
    const compendium = new Compendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
    const row = enumerateActions({ combatant: spawnRealNpc(SPAWN), compendium, overlay: loaded }).find((r) => r.id === `${ENTITY_ID}:0`);
    expect(row?.resolvable).toBe(false);
  });
});
