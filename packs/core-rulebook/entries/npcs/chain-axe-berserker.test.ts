/**
 * Entry test — `npcf_chain_axe_berserker` (Berserker, BASE SYSTEMS, **Chain Axe**), Core p.293.
 *
 * RAW, verbatim from `reference/lancer-core-book.txt` (the Berserker spread, whose footer stamps
 * `[293]` and whose index entry reads "BERSERKER 293"):
 *
 *   > Chain Axe
 *   > Heavy Melee, +1/+2/+3 | [1][7/9/11]
 *   > [rules text omitted] turn.
 *
 * Numbers cross-checked against the purchased v3 compendium (`decisions/0122`: the data outranks
 * the book on numbers, and here the two agree) — `npcf_chain_axe_berserker` is
 * `type: "Weapon"`, `weapon_type: "Heavy Melee"`, `attack_bonus [1,2,3]`, `damage 7/9/11 Kinetic`,
 * `range [{Threat,1}]`, `on_crit.add_status [{ id: "shredded", duration: "next_turn_end_target" }]`.
 *
 * **The authored clause is the crit rider, and nothing else.** The to-hit bonus, the flat tier
 * damage and the Threat 1 band are already frozen by `spawnNpc`/`freezeNpcWeapon` off the
 * compendium item — they need no overlay. What the overlay has to carry is the on-crit Shredded,
 * because the compendium action/weapon's own `on_crit.add_status` block is **inert display data**
 * that no engine code reads (`docs/agents/memories/pack-authoring.md`, Trap 3;
 * `npcf_prowl_specter`'s worked precedent).
 *
 * **The carrier is a WEAPON, not a Trait/System.** `type: "Weapon"` ⇒ `spawnNpc` freezes it into
 * `base.weapons` (instance key `npc:0`) and deliberately leaves it OUT of
 * `base.npcFeatureEffectIds` and `base.equippedSystems`. The attack pipeline gathers a firing
 * weapon's triggered handlers off the weapon's own BASE id (`resolve.ts` → `seedHandlers`), which
 * is exactly `npcf_chain_axe_berserker` — so the clause is reachable through the real
 * `resolve()` and this entry test fires it that way, never by injection.
 *
 * **A plain Berserker can never fire this clause, and that is RAW, not a bug.** Core p.281: "[rules text omitted]
 *  hits."
 * `spawnNpc` encodes that as `base.noCrits: true` unless an applied template id is `npct_veteran`
 * or `npct_ultra` (`NOCRIT_CLEAR_TEMPLATES`), and `toHit.ts` reads it. So the positive arm spawns
 * a **Veteran** Berserker — a real, spawnable configuration — and the third arm proves the plain
 * one rolls a natural 20, HITS, and takes no Shredded.
 *
 * `decisions/0172` is not engaged here: the rider is a status, not damage dice, so there is
 * nothing an NPC crit could have doubled.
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

const ENTITY_ID = "npcf_chain_axe_berserker";
/** The Chain Axe's frozen INSTANCE key — what a `request_attack` names (`weaponInstanceKey`, `npc:${index}`). */
const AXE_KEY = "npc:0";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/**
 * Spawn a REAL Berserker (tier 1) off the purchased v3 fixture, placed at the origin.
 * `templateIds: ["npct_veteran"]` is the RAW p.281 crit exception — the ONLY way a Berserker's
 * own Chain Axe crit rider can ever fire.
 */
function spawnRealBerserker(templateIds: string[] = []): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_berserker");
  if (!cls) throw new Error("npcc_berserker not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId: "zerk", npcClass: cls, tier: 1, compendium, templateIds });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_berserker: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

/** The victim: an adjacent (Threat 1) full-HP mech with `evasion: 0` so the scripted d20 settles the hit/crit question alone. */
function victim(): Combatant {
  return {
    id: "tgt",
    kind: "mech",
    name: "tgt",
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, maxStructure: 4, maxStress: 4 },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(1, 0),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

type SwingArgs = { state: EncounterState; overlay: Record<string, OverlayEntry>; d20: number };

/** The Berserker's real Chain Axe swing at `tgt`, through the real `resolve()`. Flat 7 kinetic ⇒ the d20 is the only die drawn. */
function swing(args: SwingArgs): Resolved {
  const { state, overlay, d20 } = args;
  const intent: RequestAttack = { type: "request_attack", attacker: "zerk", target: { kind: "unit", id: "tgt" }, weapon: AXE_KEY, accuracy: 0 };
  return resolvedOrThrow(
    resolve({ state, intent, input: diceInputSource(scriptedDiceSource([d20])), actorId: "authority", effects: { interactive: false, overlay } }),
  );
}

function shreddedAdd(r: Resolved): StatusAddStep | undefined {
  return r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.status === "Shredded");
}

describe("npcf_chain_axe_berserker — a Chain Axe CRIT leaves the target Shredded until the end of the TARGET's next turn", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as the crit-scoped Shredded rider", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          // `family` is spelled out in FULL alongside `crit`. A bare `{ crit: true }` typechecks
          // and `evaluateMatch` reads it `false` in silence, firing nothing, with no error
          // anywhere — the failure mode Sniper's Mark's entry test pins for the modifier kind.
          match: { family: "attack", crit: true },
          effect: [
            {
              op: "add_status",
              status: "Shredded",
              target: "target",
              // RAW "until the end of THEIR next turn" — `who: "target"`, not `"source"`. The
              // expiry arm below proves the difference is real and not decorative.
              until: { kind: "turn", edge: "end", who: "target" },
            },
          ],
        },
      ],
    });
  });

  test("carrier + numbers: a REAL spawned Berserker carries the Chain Axe in base.weapons (never npcFeatureEffectIds/equippedSystems), at the book's tier-1 numbers", () => {
    const zerk = spawnRealBerserker();
    const axe = zerk.base.weapons?.find((w) => w.id === ENTITY_ID);
    expect(axe).toBeDefined(); // non-vacuity: the whole clause hangs off THIS weapon's id
    expect(axe!.instanceId).toBe(AXE_KEY);
    // Core p.293 tier 1: Heavy Melee +1, Threat 1, 7 Kinetic — flat, so a hit draws ZERO damage dice.
    expect(axe!.attackBonus).toBe(1);
    expect(axe!.damage).toEqual({ count: 0, sides: 0, bonus: 7, type: "kinetic" });
    expect(axe!.range).toEqual([{ kind: "threat", val: 1 }]);
    // A `type: "Weapon"` NPC feature rides `base.weapons` ALONE — `spawnNpc` excludes it from both
    // other carrier fields by construction (`displayFeatures` drops Weapon features; the
    // `equippedSystems` freeze is `f.type === "System"` only).
    expect(zerk.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(zerk.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();

    // `verifyEntryCarrier`'s `npc_feature` arm accepts the `base.weapons` leg, keeping its
    // exactly-one-of double-gather rejection. The direct field assertions above are the primary check.
    const verdict = verifyEntryCarrier({ state: arena(zerk), combatantId: "zerk", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("CRIT: a Veteran Berserker's natural 20 lands Shredded on the target, expiring at the END of the TARGET's next turn", () => {
    const state = arena(spawnRealBerserker(["npct_veteran"]), victim());
    const r = swing({ state, overlay, d20: 20 });

    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.result).toBe("crit"); // 20 + 1 = 21, and the Veteran template cleared `noCrits`

    const add = shreddedAdd(r);
    expect(add).toBeDefined();
    expect(add!.target).toBe("tgt");
    expect(add!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(add!.source).toBe("zerk");

    // Apply for real: the status lands in the target's own statuses array, and the 7 flat kinetic
    // still lands alongside it (the rider REPLACES crit doubling for an NPC, p.281 — it does not
    // replace the damage).
    const after = unwrap(applyEncounter(state, r.command)).state;
    expect(after.combatants.tgt!.statuses.map((s) => s.name)).toEqual(["Shredded"]);
    expect(after.combatants.tgt!.current.hp).toBe(13);

    // The expiry is REAL, and `who: "target"` is load-bearing: the SOURCE's next turn end does
    // not clear it; the TARGET's does.
    expect(statusCleanupSteps(after, { kind: "turn_end", combatant: "zerk", turnOrdinal: 1 })).toHaveLength(0);
    expect(statusCleanupSteps(after, { kind: "turn_end", combatant: "tgt", turnOrdinal: 0 })).toHaveLength(0); // same turn, not "next"
    const removed = statusCleanupSteps(after, { kind: "turn_end", combatant: "tgt", turnOrdinal: 1 }) as StatusRemoveStep[];
    expect(removed.map((s) => s.status)).toEqual(["Shredded"]);
    expect(removed[0]!.target).toBe("tgt");
  });

  test("NEGATIVE (non-crit): the SAME Veteran Berserker, same weapon, an ordinary hit — damage lands, Shredded does not", () => {
    const state = arena(spawnRealBerserker(["npct_veteran"]), victim());
    const r = swing({ state, overlay, d20: 10 }); // 10 + 1 = 11 vs evasion 0 ⇒ hit, not crit

    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.result).toBe("hit");
    expect(shreddedAdd(r)).toBeUndefined();
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });

  test("NEGATIVE (p.281 no-crit gate): a PLAIN Berserker rolls a natural 20, HITS rather than crits, and the rider stays dormant", () => {
    const plain = spawnRealBerserker();
    expect(plain.base.noCrits).toBe(true); // RAW p.281 — cleared only by npct_veteran / npct_ultra
    const state = arena(plain, victim());
    const r = swing({ state, overlay, d20: 20 });

    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.result).toBe("hit"); // NOT "crit"
    expect(shreddedAdd(r)).toBeUndefined();
  });

  test("CONTROL: the SAME Veteran crit with the entry ABSENT from the overlay emits no status at all — the Shredded is this entry's, not free-floating engine behavior", () => {
    const state = arena(spawnRealBerserker(["npct_veteran"]), victim());
    const r = swing({ state, overlay: SEED_OVERLAY, d20: 20 });
    expect(r.steps.find((s): s is ToHitStep => s.op === "to_hit")!.result).toBe("crit");
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });
});
