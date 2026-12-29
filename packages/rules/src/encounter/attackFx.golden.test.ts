/**
 * **The attack fx golden** (`attack-animations` 1.2): every weapon in the base packs (lancer-data,
 * Long Rim, the pilot-gear weapons) and the core NPC packs (v3 over v2 by id) mapped to the family
 * the map draws, at its default firing profile and its default resolved mode. 158 weapons; the
 * table is `attackFx.golden.json` (`<family>` plus `+blast` where a Blast detonation rides on top).
 *
 * Reconciled against the research's coverage table (`projects/attack-animations/research.md` §4,
 * strike 38 / tracer 27 / volley 20 / heavy 19 / lobbed 15 / missile 13 / spray 10 / beam 9 /
 * swarm 7, 16 Blasts) on 2026-10-10. Every difference is a ruling or the resolver's own mode:
 *
 * - Nexus beats Cone (ruled): Seeker Cloud moves spray → swarm.
 * - The override map (ruled): the Pistol volley → tracer; the Heavy Machine Gun heavy → volley; the
 *   Archer's Light Machine Gun tracer → volley; the Oracle LMG-I lobbed → volley.
 * - Prototype Weapon I to III print `[Threat 1, Range 10]`, which the resolver reads as melee
 *   (`isRangedAttack` keys on the first entry), so the map swings them: tracer → strike. The golden reads the
 *   no-distance default (`isRangedAttack`); in play, ll1-readiness 2.11 makes a shot beyond Threat 1
 *   ranged (`isRangedWeaponAttack`), so the resolver stamps a tracer there and a strike only adjacent.
 * - The Apocalypse Rail's default profile is the spent `N/A` Charge Rail 4, so it reads as a plain
 *   ranged Spool weapon: tracer, where the research counted a heavy.
 *
 * That gives strike 41 / tracer 25 / volley 22 / heavy 17 / lobbed 14 / missile 13 / spray 9 /
 * beam 9 / swarm 8, and the same 16 Blasts. A change to the rule or the data shows up here as a
 * named weapon moving, which is the point: decide whether the move is wanted, then update the json.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadBasePacks, loadPackFromZip } from "@lancer-vtt/compendium";
import { isRangedAttack, type WeaponProfile } from "@lancer-vtt/domain";
import { attackFx } from "./attackFx";
import { freezeNpcWeapon, freezeWeaponProfile, isNpcWeaponFeature, type RawNpcFeature, type RawWeapon } from "./weaponProfile";

const GOLDEN = JSON.parse(readFileSync(join(import.meta.dir, "attackFx.golden.json"), "utf8")) as Record<string, string>;
const FIXTURES = join(import.meta.dir, "../../../compendium/test/fixtures");

/** The family as the golden spells it, at the weapon's default mode (no tech, no throw). */
function goldenFamily(p: WeaponProfile): string {
  const fx = attackFx({ profile: p, weapon: p, tech: false, ranged: isRangedAttack(p.range) });
  return fx.area?.kind === "blast" ? `${fx.family}+blast` : fx.family;
}

/** Every weapon the golden covers, frozen the way spawn freezes it. */
function everyWeapon(): Map<string, WeaponProfile> {
  const out = new Map<string, WeaponProfile>();
  for (const pack of loadBasePacks()) {
    for (const w of pack.items.weapon) out.set(w.id, freezeWeaponProfile(w as RawWeapon, w.id));
    for (const g of pack.items.pilot_gear) {
      if ((g as { type?: unknown }).type === "Weapon") out.set(g.id, freezeWeaponProfile(g as RawWeapon, g.id));
    }
  }
  // v3 first, so a v2 feature only fills an id the v3 pack doesn't carry (v3 wins over v2).
  for (const file of ["lancer-npc-data-v3.lcp", "lancer-core-npcs-v2.lcp"]) {
    const pack = loadPackFromZip(new Uint8Array(readFileSync(join(FIXTURES, file))));
    for (const f of pack.items.npc_feature ?? []) {
      const feature = f as RawNpcFeature;
      if (isNpcWeaponFeature(feature) && !out.has(f.id)) out.set(f.id, freezeNpcWeapon(feature, 1));
    }
  }
  return out;
}

describe("attack fx golden — every compendium weapon's family", () => {
  const weapons = everyWeapon();

  test("the golden and the sources name the same 158 weapons", () => {
    expect([...weapons.keys()].sort()).toEqual(Object.keys(GOLDEN).sort());
    expect(weapons.size).toBe(158);
  });

  test("each weapon plays its golden family", () => {
    const actual = Object.fromEntries([...weapons].map(([id, p]) => [id, goldenFamily(p)]));
    expect(actual).toEqual(GOLDEN);
  });

  test("the per-family counts match the reconciliation in this file's header", () => {
    const counts: Record<string, number> = {};
    for (const v of Object.values(GOLDEN)) counts[v.replace("+blast", "")] = (counts[v.replace("+blast", "")] ?? 0) + 1;
    expect(counts).toEqual({ strike: 41, tracer: 25, volley: 22, heavy: 17, lobbed: 14, missile: 13, spray: 9, beam: 9, swarm: 8 });
    expect(Object.values(GOLDEN).filter((v) => v.endsWith("+blast"))).toHaveLength(16);
  });
});
