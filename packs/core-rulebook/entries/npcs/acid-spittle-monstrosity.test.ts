/**
 * Entry test — `npcf_acid_spittle_monstrosity` (Monstrosity, OPTIONAL MUTATIONS, **Acid Spittle**),
 * Core p.325.
 *
 * RAW, verbatim from `reference/lancer-core-book.txt` (the Optional Mutations spread facing the
 * p.324 Monstrosity stat block, whose footer stamps `[325]`):
 *
 *   > Acid Spittle
 *   > Main Cannon, +1/+2/+3
 *   > [10][3/4/5]
 *   > [rules text omitted].
 *
 * SHREDDED is Core p.78: "SHREDDED characters don't benefit from ARMOR or RESISTANCE."
 *
 * Numbers cross-checked against the purchased v3 compendium (`decisions/0122`: the data outranks
 * the book on numbers, and here the two agree) — `npcf_acid_spittle_monstrosity` is
 * `type: "Weapon"`, `weapon_type: "Main Cannon"`, `attack_bonus [1,2,3]`,
 * `damage [{ Energy, [3,4,5] }]`, `range [{ Range, 10 }]`,
 * `on_hit.add_status [{ id: "shredded", duration: "next_turn_end_target" }]`.
 *
 * **The authored clause is the on-hit rider, and nothing else.** The to-hit bonus, the flat tier
 * energy damage and the Range 10 band are already frozen by `spawnNpc`/`freezeNpcWeapon` off the
 * compendium item — they need no overlay. What the overlay has to carry is the on-hit SHREDDED,
 * because the compendium weapon's own `on_hit.add_status` block is **inert display data** that no
 * engine code reads (the workspace `agents/memories/pack-authoring.md`, Trap 3; `npcf_prowl_specter`'s
 * worked precedent, `npcf_chain_axe_berserker`'s Weapon-typed one).
 *
 * **The carrier is a WEAPON, not a Trait/System.** `type: "Weapon"` ⇒ `spawnNpc` freezes it into
 * `base.weapons` (`freezeNpcWeapon` sets `WeaponProfile.id = feature.id`) and deliberately leaves
 * it OUT of `base.npcFeatureEffectIds` and `base.equippedSystems`. The attack pipeline gathers a
 * firing weapon's triggered handlers off the weapon's own BASE id (`gatherHandlers` →
 * `overlay[weapon.id]` at the attack family's fire points), which is exactly
 * `npcf_acid_spittle_monstrosity` — so this entry test fires the clause through a real `resolve()` of
 * a real `base.weapons` profile, never by injection. Putting the id into `npcFeatureEffectIds`
 * would be a fake carrier AND wrong: `spawnNpc` excludes Weapon features from that list by
 * construction.
 *
 * **Acid Spittle is an OPTIONAL mutation.** The v3 fixture flags only `Unique Physiology` and
 * `Claws` `base: true`; every other Monstrosity feature is a GM pick (`optionalClassMin/Max: 1`,
 * the book's "BASE MUTATIONS" / "OPTIONAL MUTATIONS" split). So every spawn below passes
 * `optionalFeatureIds: ["npcf_acid_spittle_monstrosity"]`, and the weapon's frozen instance key is
 * read off the spawned profile rather than hardcoded — it is `npc:2` on a plain Monstrosity and
 * `npc:4` on a Veteran one, because the key is the feature's index in the MERGED feature list and
 * the Veteran template inserts its own two features first.
 *
 * **`hit: true`, not `crit: true`, and that is the load-bearing choice.** RAW prints "On Hit", and
 * a crit IS a hit (the resolved attack event sets `hit: true, crit: true`; `evaluateAttackMatch`
 * compares the two independently), so `{ hit: true }` fires on ordinary hits AND crits. A
 * `crit`-gated mis-author would be DEAD on an ordinary Monstrosity — Core p.281, "NPCs can't
 * perform critical hits," encoded as `base.noCrits: true` unless a `npct_veteran`/`npct_ultra`
 * template clears it — and would still have looked fine in any entry test that only ever spawned a
 * Veteran. The ORDINARY-HIT arm below is the one that discriminates; the Veteran-crit arm proves
 * the other direction (a crit is not excluded).
 *
 * `decisions/0172` is not engaged here: the rider is a status, not damage dice, so there is
 * nothing an NPC crit could have doubled — and the 3/4/5 energy is flat (`count: 0, sides: 0`)
 * anyway, so a spittle attack draws exactly one die, the d20.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type StatusAddStep,
  type StatusRemoveStep,
  type ToHitStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  statusCleanupSteps,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type OverlayEntry,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_acid_spittle_monstrosity";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/**
 * Spawn a REAL Monstrosity (tier 1) off the purchased v3 fixture with the Acid Spittle **optional
 * mutation** chosen, placed at the origin. `templateIds: ["npct_veteran"]` is the RAW p.281 crit
 * exception — the only way this Monstrosity can ever crit at all.
 */
function spawnRealMonstrosity(templateIds: string[] = []): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!cls) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId: "mon", npcClass: cls, tier: 1, compendium, templateIds, optionalFeatureIds: [ENTITY_ID] });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

/**
 * The Acid Spittle's frozen INSTANCE key on THIS spawn — what a `request_attack` names. Read off
 * the spawned profile, never hardcoded: it is `npc:<index in the merged feature list>`, so the
 * Veteran template shifts it (`npc:2` plain → `npc:4` Veteran).
 */
function spittleKey(mon: Combatant): string {
  const w = mon.base.weapons?.find((x) => x.id === ENTITY_ID);
  if (!w?.instanceId) throw new Error(`${ENTITY_ID} is not in base.weapons — the optional mutation was not picked`);
  return w.instanceId;
}

/** The victim: a full-HP mech 5 spaces off (inside Range 10) with `evasion: 8`, so the scripted d20 alone settles hit/miss. */
function victim(): Combatant {
  return {
    id: "tgt",
    kind: "mech",
    name: "tgt",
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, maxStructure: 4, maxStress: 4 },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(5, 0),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

type SpitArgs = { mon: Combatant; state: EncounterState; overlay: Record<string, OverlayEntry>; d20: number };

/** The Monstrosity's real Acid Spittle shot at `tgt`, through the real `resolve()`. Flat 3 energy ⇒ the d20 is the only die drawn. */
function spit(args: SpitArgs): Resolved {
  const { mon, state, overlay, d20 } = args;
  const intent: RequestAttack = { type: "request_attack", attacker: "mon", target: { kind: "unit", id: "tgt" }, weapon: spittleKey(mon), accuracy: 0 };
  return resolvedOrThrow(
    resolve({ state, intent, input: diceInputSource(scriptedDiceSource([d20])), actorId: "authority", effects: { interactive: false, overlay } }),
  );
}

function shreddedAdd(r: Resolved): StatusAddStep | undefined {
  return r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.status === "Shredded");
}

describe("npcf_acid_spittle_monstrosity — an Acid Spittle HIT leaves the target Shredded until the end of the TARGET's next turn", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as the hit-scoped Shredded rider", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          // `family` is spelled out in FULL alongside `hit`. A bare `{ hit: true }` typechecks and
          // `evaluateMatch` reads it `false` in silence, firing nothing, with no error anywhere —
          // the failure mode Sniper's Mark's entry test pins for the modifier kind.
          //
          // `hit`, NOT `crit`: RAW prints "On Hit", and the ordinary-hit arm below is dead the
          // moment this reads `crit` (a plain Monstrosity has `noCrits: true`, Core p.281).
          match: { family: "attack", hit: true },
          effect: [
            {
              op: "add_status",
              status: "Shredded",
              target: "target",
              // RAW "until the end of ITS next turn" — the TARGET's. `who: "target"`, not
              // `"source"`; the expiry arm below proves the difference is real, not decorative.
              until: { kind: "turn", edge: "end", who: "target" },
            },
          ],
        },
      ],
    });
  });

  test("carrier + numbers: a REAL spawned Monstrosity carries Acid Spittle in base.weapons (never npcFeatureEffectIds/equippedSystems), at the book's tier-1 numbers", () => {
    const mon = spawnRealMonstrosity();
    const spittle = mon.base.weapons?.find((w) => w.id === ENTITY_ID);
    expect(spittle).toBeDefined(); // non-vacuity: the whole clause hangs off THIS weapon's id
    expect(spittle!.instanceId).toBe("npc:2"); // merged-feature-list index: Unique Physiology(0), Claws(1), the chosen Acid Spittle(2)
    // Core p.325 tier 1: Main Cannon +1, Range 10, 3 Energy — flat, so a hit draws ZERO damage dice.
    expect(spittle!.attackBonus).toBe(1);
    expect(spittle!.damage).toEqual({ count: 0, sides: 0, bonus: 3, type: "energy" });
    expect(spittle!.range).toEqual([{ kind: "range", val: 10 }]);
    // A `type: "Weapon"` NPC feature rides `base.weapons` ALONE — `spawnNpc` excludes it from both
    // other carrier fields by construction (`displayFeatures` drops Weapon features; the
    // `equippedSystems` freeze is `f.type === "System"` only). The Monstrosity's ONLY entry in
    // `npcFeatureEffectIds` is its base Trait, which is a different entry entirely.
    expect(mon.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(mon.base.npcFeatureEffectIds).toEqual(["npcf_unique_physiology_monstrosity"]);
    expect(mon.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();

    // `verifyEntryCarrier`'s `npc_feature` arm accepts exactly one of
    // `npcFeatureEffectIds` / `equippedSystems` / `base.weapons`; this entry is the third leg,
    // the one `npcf_chain_axe_berserker` had to have added for the first Weapon-typed NPC feature.
    expect(verifyEntryCarrier({ state: arena(mon), combatantId: "mon", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("ON HIT: a PLAIN Monstrosity's ordinary hit lands Shredded, expiring at the END of the TARGET's next turn", () => {
    const mon = spawnRealMonstrosity();
    // The discriminator against a `crit`-gated mis-author: this Monstrosity can NEVER crit
    // (Core p.281), so the only thing that can fire the rider is the plain `hit`.
    expect(mon.base.noCrits).toBe(true);
    const state = arena(mon, victim());
    const r = spit({ mon, state, overlay, d20: 10 }); // 10 + 1 = 11 vs evasion 8 ⇒ hit, not crit

    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.result).toBe("hit");

    const add = shreddedAdd(r);
    expect(add).toBeDefined();
    expect(add!.target).toBe("tgt");
    expect(add!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(add!.source).toBe("mon");

    // Apply for real: the status lands in the target's own statuses array, and the 3 flat energy
    // lands alongside it — the rider is in ADDITION to the damage, not instead of it.
    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.tgt!.statuses.map((s) => s.name)).toEqual(["Shredded"]);
    expect(after.combatants.tgt!.current.hp).toBe(17);

    // The expiry is REAL, and `who: "target"` is load-bearing: the SOURCE's next turn end does
    // not clear it; the TARGET's does.
    expect(statusCleanupSteps(after, { kind: "turn_end", combatant: "mon", turnOrdinal: 1 })).toHaveLength(0);
    expect(statusCleanupSteps(after, { kind: "turn_end", combatant: "tgt", turnOrdinal: 0 })).toHaveLength(0); // same turn, not "next"
    const removed = statusCleanupSteps(after, { kind: "turn_end", combatant: "tgt", turnOrdinal: 1 }) as StatusRemoveStep[];
    expect(removed.map((s) => s.status)).toEqual(["Shredded"]);
    expect(removed[0]!.target).toBe("tgt");
  });

  test("ON HIT ⊇ CRIT: a VETERAN Monstrosity's natural 20 crits and STILL lands Shredded — `hit: true` is not excluded by a crit", () => {
    const mon = spawnRealMonstrosity(["npct_veteran"]);
    expect(mon.base.noCrits).toBeFalsy(); // the p.281 exception; NOCRIT_CLEAR_TEMPLATES
    expect(spittleKey(mon)).toBe("npc:4"); // the Veteran's own two features shift the merged index
    const state = arena(mon, victim());
    const r = spit({ mon, state, overlay, d20: 20 });

    expect(r.steps.find((s): s is ToHitStep => s.op === "to_hit")!.result).toBe("crit");
    const add = shreddedAdd(r);
    expect(add).toBeDefined();
    expect(add!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
  });

  test("NEGATIVE (miss): the same shot that misses lands neither damage nor Shredded", () => {
    const mon = spawnRealMonstrosity();
    const state = arena(mon, victim());
    const r = spit({ mon, state, overlay, d20: 2 }); // 2 + 1 = 3 vs evasion 8 ⇒ miss

    expect(r.steps.find((s): s is ToHitStep => s.op === "to_hit")!.result).toBe("miss");
    expect(shreddedAdd(r)).toBeUndefined();
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit"]);
  });

  test("CONTROL: the SAME hit with the entry ABSENT from the overlay emits no status at all — the Shredded is this entry's, not free-floating engine behavior", () => {
    const mon = spawnRealMonstrosity();
    const state = arena(mon, victim());
    const r = spit({ mon, state, overlay: SEED_OVERLAY, d20: 10 });
    expect(r.steps.find((s): s is ToHitStep => s.op === "to_hit")!.result).toBe("hit");
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });
});
