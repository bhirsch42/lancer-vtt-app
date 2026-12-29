/**
 * **Reliable tier notation** (`{2/3/4}`) on real NPC weapons — the freeze must resolve it
 * against the spawning NPC's TIER, not `parseInt` it into `NaN`.
 *
 * Three core NPC classes encode `tg_reliable`'s magnitude as the **tier notation string** the
 * printed statblock uses — Assault's Heavy Assault Rifle `"{2/3/4}"`, Archer's Light Machine
 * Gun `"{3/4/5}"`, Rainmaker's Missile Pods `"{2/3/3}"` (the ONLY three tier-notation tag vals
 * in the official NPC `.lcp`, both the v2 and v3 layouts) — meaning *2 at Tier 1, 3 at Tier 2,
 * 4 at Tier 3*. Every other NPC tag val in that data is a plain number.
 *
 * **The defect this file pins:** `tagVal` (`weaponProfile.ts`) ran `parseInt("{2/3/4}", 10)` →
 * `NaN`, which fell through to `0`, so a spawned Assault froze `reliable: 0` and its frozen
 * `TagRef` dropped its `val` entirely. RAW's floor-damage-on-a-miss silently vanished: a Tier-1
 * Assault Grunt's misses dealt nothing where they should deal 2. One-directional — it only ever
 * made NPCs weaker than the printed statblock.
 *
 * **Why the tier dimension is asserted, not just Tier 1:** a fix that hardcoded `2` (or that
 * read the tier-1 slot regardless of tier) passes a Tier-1-only test. Each class is therefore
 * spawned at all three tiers and pinned against its printed per-tier triple, and the two
 * classes whose triples *differ in shape* (Assault's strictly-increasing `2/3/4` vs Rainmaker's
 * flat-topped `2/3/3`) are both covered so "index the tier" can't be confused with "add tier−1".
 *
 * Real content, real spawn: the official Massif NPC `.lcp` fixture through the real
 * `spawnNpc` — never a hand-built `WeaponProfile`, which would bypass the freeze the defect
 * lives in. The last case fires a real MISS through `resolve` and reads the chip damage that
 * actually lands on the target's HP, so the pin covers the whole path from data to hit points.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { diceInputSource, resolve } from "./resolve";
import { spawnNpc, type NpcClassBlock, type NpcTier } from "./spawn";
import { freezeWeaponProfile, type RawWeapon } from "./weaponProfile";

const NPC_FIXTURES = join(import.meta.dir, "..", "..", "..", "compendium", "test", "fixtures");

/** Both official pack layouts carry the same three tier-notation vals — pin the freeze on both. */
const PACKS = {
  v3: "lancer-npc-data-v3.lcp",
  v2: "lancer-core-npcs-v2.lcp",
} as const;

function compendiumFor(file: string): { compendium: Compendium; classes: NpcClassBlock[] } {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(join(NPC_FIXTURES, file))));
  return { compendium: new Compendium([pack]), classes: pack.items.npc_class as NpcClassBlock[] };
}

const V3 = compendiumFor(PACKS.v3);
const V2 = compendiumFor(PACKS.v2);

type FrozenWeaponArgs = {
  loaded: { compendium: Compendium; classes: NpcClassBlock[] };
  classId: string;
  weaponFeatureId: string;
  tier: NpcTier;
};

/** Spawn a real NPC class at a tier and return the named frozen weapon profile. */
function frozenWeapon(args: FrozenWeaponArgs): WeaponProfile {
  const { loaded, classId, weaponFeatureId, tier } = args;
  const npcClass = loaded.classes.find((c) => c.id === classId);
  if (!npcClass) throw new Error(`fixture has no ${classId}`);
  const r = spawnNpc({ combatantId: "n1", npcClass, tier, compendium: loaded.compendium });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  const w = (r.value.base.weapons ?? []).find((x) => x.id === weaponFeatureId);
  if (!w) throw new Error(`spawned ${classId} has no frozen weapon ${weaponFeatureId}`);
  return w;
}

/** The three real tier-notation carriers, with the triple their printed statblock shows. */
const CARRIERS = [
  { classId: "npcc_assault", weapon: "npcf_heavy_assault_rifle_assault", notation: "{2/3/4}", perTier: [2, 3, 4] },
  { classId: "npcc_archer", weapon: "npcf_light_machine_gun_archer", notation: "{3/4/5}", perTier: [3, 4, 5] },
  { classId: "npcc_rainmaker", weapon: "npcf_missile_pods_rainmaker", notation: "{2/3/3}", perTier: [2, 3, 3] },
] as const;

describe("tg_reliable tier notation — the frozen profile", () => {
  for (const [layout, loaded] of [["v3", V3], ["v2", V2]] as const) {
    for (const c of CARRIERS) {
      test(`${layout}: ${c.classId} freezes reliable ${c.notation} as ${c.perTier.join("/")} across tiers 1-3`, () => {
        const got = ([1, 2, 3] as const).map(
          (t) => frozenWeapon({ loaded, classId: c.classId, weaponFeatureId: c.weapon, tier: t }).reliable,
        );
        expect(got).toEqual([...c.perTier]);
      });
    }
  }

  test("the frozen TagRef carries the tier-resolved val too (the effects-engine's {VAL} binding reads it)", () => {
    // `gatherWeaponModifiers`/`gatherHandlers` (`effects/loader.ts`) bind a tag template's
    // `{VAL}` off the FROZEN `TagRef.val`, not the raw compendium tag — so a dropped val
    // silently unbinds TAG_RELIABLE there as well as zeroing `WeaponProfile.reliable`.
    for (const tier of [1, 2, 3] as const) {
      const w = frozenWeapon({ loaded: V3, classId: "npcc_assault", weaponFeatureId: "npcf_heavy_assault_rifle_assault", tier });
      const ref = (w.tags ?? []).find((t) => t.id === "tg_reliable");
      expect(ref).toEqual({ id: "tg_reliable", val: [2, 3, 4][tier - 1]! });
    }
  });

  test("a plain-numeric tag val on the SAME weapon is untouched by the tier-notation path", () => {
    // Guard against a fix that widened past `{a/b/c}`: Rainmaker's Missile Pods carries the
    // tier-notation `tg_reliable {2/3/3}` and a plain-numeric `tg_knockback 1` side by side,
    // so one weapon proves both that the notation resolves AND that a number stays
    // tier-INVARIANT rather than being re-read as a per-tier slot.
    for (const tier of [1, 2, 3] as const) {
      const w = frozenWeapon({ loaded: V3, classId: "npcc_rainmaker", weaponFeatureId: "npcf_missile_pods_rainmaker", tier });
      expect((w.tags ?? []).find((t) => t.id === "tg_knockback")).toEqual({ id: "tg_knockback", val: 1 });
    }
  });
});

describe("tg_reliable tier notation — the sibling dice-expression defect is NOT absorbed", () => {
  // `tg_limited` on the Nuclear Cavalier's Prototype Weapons carries a DICE EXPRESSION
  // (`"1d6+2"`, `"2d6"`) — RAW's variable, once-rolled Limited charge pool. `tagVal` truncates
  // it via `parseInt` (→ 1 and 2), which is a real but SEPARATE defect with its own scope:
  // fixing it means rolling a pool at freeze time, not indexing a printed triple. This pin
  // exists so that widening the tier-notation matcher to "any non-numeric string val" would
  // turn RED here rather than silently changing a second mechanic's behaviour.
  const core = loadCoreCompendium();
  for (const [id, truncated] of [["mw_prototype_1", 1], ["mw_prototype_2", 1], ["mw_prototype_3", 2]] as const) {
    test(`${id} still freezes limited ${truncated} (unchanged parseInt truncation, not tier-resolved)`, () => {
      const raw = core.getById("weapon", id) as RawWeapon | undefined;
      if (!raw) throw new Error(`core compendium has no ${id}`);
      expect(freezeWeaponProfile(raw, id).limited).toBe(truncated);
    });
  }
});

// ── the reliable floor actually landing on a real target's HP ─────────────────────────

function dummy(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 20, edef: 20, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("tg_reliable tier notation — a real Assault miss deals its tier's chip damage", () => {
  for (const [tier, expected] of [[1, 2], [2, 3], [3, 4]] as const) {
    test(`Tier ${tier} Assault: a missed Heavy Assault Rifle attack still takes ${expected} HP`, () => {
      const npcClass = V3.classes.find((c) => c.id === "npcc_assault")!;
      const spawned = spawnNpc({ combatantId: "A", npcClass, tier, compendium: V3.compendium });
      if (!spawned.ok) throw new Error(`spawnNpc failed: ${spawned.error}`);
      const attacker = spawned.value;
      const rifle = (attacker.base.weapons ?? []).find((w) => w.id === "npcf_heavy_assault_rifle_assault")!;
      const state = arena(attacker, dummy("B"));
      const intent: RequestAttack = {
        type: "request_attack",
        attacker: "A",
        target: { kind: "unit", id: "B" },
        weapon: rifle.instanceId ?? rifle.id,
        accuracy: 0,
      };
      // d20 = 1 against evasion 20 — a guaranteed miss at every tier's attack bonus, so the
      // only damage that can land is the Reliable floor.
      const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([1])) });
      if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
      const toHit = r.steps.find((s) => s.op === "to_hit");
      if (!toHit || toHit.op !== "to_hit") throw new Error("no to_hit step");
      expect(toHit.result).toBe("miss"); // the window: the chip damage below is a MISS's floor
      const applied = unwrap(applyEncounter(state, r.command));
      expect(applied.state.combatants.B!.current.hp).toBe(20 - expected);
    });
  }
});
