/**
 * Entry test — `Sniper's Mark` (the status the Sniper's SNIPER'S MARK Full action plants), Core p.309.
 *
 * RAW, from the marked character's own side: "[rules text omitted]
 *
 *
 * ."
 *
 * Four arms, one per RAW sentence, plus the weapon discriminator:
 *
 *   1. **open** — a real AMR hit on a marked, uncovered, standing target emits `structure_delta -1`
 *      and NO `hp_delta`/`damage` step at all.
 *   2. **cover** — the same hit with soft cover under the target deals ordinary damage.
 *   3. **Prone** — the same hit against a Prone target deals ordinary damage.
 *   4. **wrong weapon** — a different attacker's weapon against the same marked target deals
 *      ordinary damage (`match.actionId` is the AMR's own frozen weapon id, not "any attack").
 *
 *   5. the free **Drop Prone** action resolves for real by id.
 *
 *   6. **two Snipers** (`npc-features-fielded-roster` Phase 16.2b) — a mark PLANTED BY Sniper A
 *      does not substitute for Sniper B's own AMR shot (ordinary damage); Sniper A's own shot on
 *      the SAME mark still substitutes. Closes the "any Sniper's Mark, any source" over-grant via
 *      `has_status { who: "target", status: "Sniper's Mark", source: { actor: "attacker" } }`.
 *
 * Everything is real: a Sniper spawned off the purchased v3 fixture with its real AMR profile, the
 * SHIPPED entry (`loadEntry`), real terrain, and a real `resolve()`/`resolveActivate()`.
 *
 * The engine half (the `substituteStructureDamage` facet's target-side fold, the `applyHitDamage`
 * substitution arm, `resolveDamageCascade`'s `substituteStructurePoint` mode) is proven through a
 * real `EncounterRoom` round trip against a TEST-LOCAL copy of this clause by
 * `backend/src/npcFeatureSnipersMarkStructure.integration.test.ts` (`npc-features-fielded-roster`
 * Phase 8.1 part 2). This entry test re-proves the SHIPPED entry.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type StatusAddStep,
  type StructureDeltaStep,
  type ToHitStep,
  customTerrainCell,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  type NpcClassBlock,
  type OverlayEntry,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { resolvedOrThrow } from "../_helpers/test-helpers";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "Sniper's Mark";
const AMR = "npcf_anti_materiel_rifle_sniper";
/** The AMR's frozen INSTANCE key — what a `request_attack` names (`weaponInstanceKey`, `npc:${index}`). */
const AMR_KEY = "npc:0";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Sniper (tier 1) off the purchased v3 fixture, placed, with its real AMR asserted present. */
function spawnRealSniper(combatantId = "sniper", pos: Cell = squareCell(0, 0)): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const sniperClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_sniper");
  if (!sniperClass) throw new Error("npcc_sniper not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: sniperClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_sniper: ${r.error}`);
  const amr = r.value.base.weapons?.find((w) => w.id === AMR);
  expect(amr).toBeDefined(); // non-vacuity: the substitution is gated on THIS weapon's id
  expect(amr!.damage.bonus).toBe(10); // tier 1's flat 10 kinetic — a hit draws ZERO damage dice
  expect(amr!.damage.count).toBe(0);
  expect(amr!.instanceId).toBe(AMR_KEY);
  return { ...r.value, pos };
}

/** Args for {@link markedMech} (`CODE_STYLE.md`'s oxlint max-params-3). */
type MarkedMechArgs = { marked: boolean; prone?: boolean; markedBy?: string };

/**
 * The target: an ordinary 4-structure mech at FULL HP with `evasion: 0` so the scripted d20 always
 * hits regardless of the accuracy pool. Full HP is the point — the substitution takes a structure
 * point without the HP track ever reaching 0.
 */
function markedMech(args: MarkedMechArgs): Combatant {
  const { marked, prone = false, markedBy = "sniper" } = args;
  const statuses: Combatant["statuses"] = [];
  if (marked) statuses.push({ name: ENTITY_ID, source: markedBy, expiry: { kind: "until_removed" } });
  if (prone) statuses.push({ name: "Prone", source: "gm", expiry: { kind: "until_removed" } });
  return {
    id: "mark",
    kind: "mech",
    name: "mark",
    base: {
      allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11,
      maxStructure: 4, maxStress: 4,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses,
    pos: squareCell(3, 0),
  };
}

/** A square arena with terrain — `attackModifierEventFacts.test.ts`'s own shape. */
function arena(cs: Combatant[], terrain: Array<{ cell: Cell; cover: "soft" | "hard" }> = []): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  for (const t of terrain) s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: t.cell, terrain: customTerrainCell({ cover: t.cover }) })).state;
  return s;
}

/** Args for {@link fireAmr} (max-params-3). */
type FireArgs = { state: EncounterState; overlay: Record<string, OverlayEntry>; dice: number[]; attacker?: string };

/** The Sniper's real AMR shot at `mark`, through the real `resolve()`. */
function fireAmr(args: FireArgs): Resolved {
  const { state, overlay, dice, attacker = "sniper" } = args;
  const intent: RequestAttack = { type: "request_attack", attacker, target: { kind: "unit", id: "mark" }, weapon: AMR_KEY, accuracy: 0 };
  return resolvedOrThrow(
    resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { interactive: false, overlay } }),
  );
}

function structureDelta(r: Resolved): StructureDeltaStep | undefined {
  return r.steps.find((s): s is StructureDeltaStep => s.op === "structure_delta");
}

describe("Sniper's Mark — the AMR substitutes 1 structure for its damage, unless the target is in cover or Prone", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as the gated substitution modifier + the free Drop Prone action", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          match: { family: "attack", cover: "none", actionId: AMR },
          condition: {
            op: "and",
            preds: [
              { op: "not", pred: { op: "has_status", who: "target", status: "Prone" } },
              { op: "has_status", who: "target", status: ENTITY_ID, source: { actor: "attacker" } },
            ],
          },
          mod: { substituteStructureDamage: true },
        },
        {
          kind: "action",
          activation: "free",
          name: "Drop Prone",
          effect: [{ op: "add_status", status: "Prone", target: "self", until: { kind: "until_removed" } }],
        },
      ],
    });
    // The `family` discriminant is spelled out in FULL — a bare `{ cover: "none", … }` typechecks
    // and `evaluateMatch` reads it `false` silently, folding nothing, with no error anywhere.
    const mod = shipped.effects[0] as Extract<OverlayEntry["effects"][number], { kind: "modifier" }>;
    expect(mod.match?.family).toBe("attack");
  });

  test("OPEN: a marked, uncovered, standing target takes 1 structure instead of the AMR's 10 damage", () => {
    const state = arena([spawnRealSniper(), markedMech({ marked: true })]);
    // d20 = 10 (hits evasion 0); two accuracy d6 for the AMR's innate `accuracy: 2`; one d6 for the
    // Structure Damage table (a 6 = Glancing Blow, which raises no interception/System Trauma pick).
    const r = fireAmr({ state, overlay, dice: [10, 1, 1, 6] });

    const delta = structureDelta(r);
    expect(delta).toBeDefined();
    expect(delta!.target).toBe("mark");
    expect(delta!.delta).toBe(-1);
    expect(r.steps.some((s) => s.op === "damage")).toBe(false); // no damage instance at all
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(false); // the HP track is untouched
    expect(r.steps.some((s) => s.op === "table_check")).toBe(true); // the Structure Damage table IS reached

    const applied = unwrap(applyEncounter(state, r.command)).state.combatants.mark!;
    expect(applied.current.hp).toBe(20);
    expect(applied.current.structure).toBe(3);
  });

  test("COVER: soft cover under the target stands the substitution down — ordinary damage lands", () => {
    const state = arena([spawnRealSniper(), markedMech({ marked: true })], [{ cell: squareCell(3, 0), cover: "soft" }]);
    // Soft cover is −1 accuracy against the AMR's innate +2 ⇒ net +1 ⇒ ONE accuracy d6. The AMR's
    // damage is flat (`count: 0`), so a hit draws no damage die at all.
    const r = fireAmr({ state, overlay, dice: [10, 1] });

    const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit")!;
    expect(toHit.result).toBe("hit");
    expect(structureDelta(r)).toBeUndefined();
    expect(r.steps.some((s) => s.op === "damage")).toBe(true);

    const applied = unwrap(applyEncounter(state, r.command)).state.combatants.mark!;
    expect(applied.current.hp).toBe(10); // 20 − the AMR's flat 10 kinetic, armor 0
    expect(applied.current.structure).toBe(4);
  });

  test("PRONE: a Prone marked target stands the substitution down too — the `not(has_status(target, Prone))` condition", () => {
    const state = arena([spawnRealSniper(), markedMech({ marked: true, prone: true })]);
    // Prone contributes `targetAccuracy: 1` (the seed catalog entry) on top of the AMR's innate +2
    // ⇒ net +3 ⇒ THREE accuracy d6.
    const r = fireAmr({ state, overlay, dice: [10, 1, 1, 1] });

    expect(structureDelta(r)).toBeUndefined();
    const applied = unwrap(applyEncounter(state, r.command)).state.combatants.mark!;
    expect(applied.current.hp).toBe(10);
    expect(applied.current.structure).toBe(4);
  });

  test("UNMARKED control: the same Sniper, the same AMR, no mark — ordinary damage (the fold is the mark's, not the weapon's)", () => {
    const state = arena([spawnRealSniper(), markedMech({ marked: false })]);
    const r = fireAmr({ state, overlay, dice: [10, 1, 1] });
    expect(structureDelta(r)).toBeUndefined();
    expect(unwrap(applyEncounter(state, r.command)).state.combatants.mark!.current.hp).toBe(10);
  });

  test("WRONG WEAPON: an unarmed strike from a different attacker against the SAME marked target deals ordinary damage — the match.actionId gate", () => {
    const other: Combatant = {
      id: "other", kind: "mech", name: "other",
      base: { allegiance: "npc", maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
      current: { hp: 15, heat: 0 },
      statuses: [],
      pos: squareCell(4, 0),
    };
    const state = arena([spawnRealSniper(), markedMech({ marked: true }), other]);
    const intent: RequestAttack = { type: "request_attack", attacker: "other", target: { kind: "unit", id: "mark" }, accuracy: 0 };
    // No weapons ⇒ the unarmed fallback 1d6 strike: one d20 + one damage d6, no accuracy pool.
    const r = resolvedOrThrow(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(structureDelta(r)).toBeUndefined();
    expect(unwrap(applyEncounter(state, r.command)).state.combatants.mark!.current.hp).toBe(15);
  });

  test("TWO SNIPERS: a mark planted by Sniper A does not substitute for Sniper B's own AMR shot; Sniper A's own shot on the SAME mark still substitutes (`has_status` with `source: { actor }`, 16.2b)", () => {
    const sniperA = spawnRealSniper("sniperA", squareCell(0, 0));
    const sniperB = spawnRealSniper("sniperB", squareCell(1, 0));
    // The mark's `source` names sniperA — the Sniper who planted it.
    const state = arena([sniperA, sniperB, markedMech({ marked: true, markedBy: "sniperA" })]);

    // Sniper B's own AMR hit on a target marked by Sniper A deals ORDINARY damage.
    const fromB = fireAmr({ state, overlay, dice: [10, 1, 1], attacker: "sniperB" });
    expect(structureDelta(fromB)).toBeUndefined();
    expect(fromB.steps.some((s) => s.op === "damage")).toBe(true);
    expect(unwrap(applyEncounter(state, fromB.command)).state.combatants.mark!.current.hp).toBe(10); // 20 − flat 10, armor 0

    // Sniper A's own AMR hit on its OWN mark still substitutes.
    const fromA = fireAmr({ state, overlay, dice: [10, 1, 1, 6], attacker: "sniperA" });
    const delta = structureDelta(fromA);
    expect(delta).toBeDefined();
    expect(delta!.delta).toBe(-1);
    expect(fromA.steps.some((s) => s.op === "damage")).toBe(false);
    expect(unwrap(applyEncounter(state, fromA.command)).state.combatants.mark!.current.hp).toBe(20); // untouched — structure, not HP
  });

  test("the free Drop Prone action resolves by id against the marked character itself", () => {
    const state = arena([spawnRealSniper(), markedMech({ marked: true })]);
    const intent: RequestActivate = { type: "request_activate", actor: "mark", action: `${ENTITY_ID}#Drop Prone` };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    const adds = r.steps.filter((s): s is StatusAddStep => s.op === "status_add");
    expect(adds).toHaveLength(1);
    expect(adds[0]!.status).toBe("Prone");
    expect(adds[0]!.target).toBe("mark");
    expect(adds[0]!.expiry).toEqual({ kind: "until_removed" });

    const applied = unwrap(applyEncounter(state, r.command)).state.combatants.mark!;
    expect(applied.statuses.map((s) => s.name).sort()).toEqual(["Prone", ENTITY_ID]);
  });
});
