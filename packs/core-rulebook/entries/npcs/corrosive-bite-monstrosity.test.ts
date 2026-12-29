/**
 * Entry test — `npcf_corrosive_bite_monstrosity` (Monstrosity, Trait, Recharge 5+, Full Action),
 * Core p.325.
 *
 * RAW, verified verbatim against `reference/lancer-core-book.txt` (p.325, the Monstrosity's
 * OPTIONAL MUTATIONS block): "[rules text omitted]
 * ."
 *
 * **This entry is an HONEST PARTIAL and this file is written to prove exactly which half is
 * which.** Three things are real and enforced: the HULL save against the Monstrosity's own
 * frozen save target; the immediate, ARMOR-IGNORING 4/5/6-by-tier burn damage RAW deals
 * (Core p.66: burn is "immediately take[n] … ignoring ARMOR, and then they mark down the
 * burn"), marked as it lands (the `damage` atom's `burn_set`, `ll1-features` 8.3); and SHREDDED,
 * planted SUCCEED OR FAIL. One thing is not: RAW's "until they regain any HP" expiry (no
 * `StatusExpiry` token expresses it — demand `status_expiry_on_hp_regain`), named by an
 * `advisory` atom, and the advisory-text tests below are first-class assertions, not decoration.
 *
 * Everything here is real: a Monstrosity spawned off the purchased v3 fixture with the
 * OPTIONAL feature selected, the SHIPPED sidecar entry (`loadEntry`), a real `resolveActivate`, and real duration-bus turn/scene edges.
 *
 * Aimed red witnesses (history in git at `4a83ea50`): flipping Shredded's recipient to `self`,
 * moving it inside `on_fail`, or flipping `dtype` to `kinetic` each reddens the arms named for it
 * (schema, the failed-save, succeed-or-fail, turn-edge and tier-magnitude tests).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import type { Combatant, DamageStep, SaveStep, StatusAddStep } from "@lancer-vtt/domain";
import { applyEncounter, findAffordance, grantedAffordanceKeys, squareCell } from "@lancer-vtt/domain";
import {
  diceInputSource,
  enumerateActions,
  statusCleanupSteps,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_corrosive_bite_monstrosity";
const ACTION_ID = `${ENTITY_ID}:0`;
const SHREDDED = "Shredded";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** The purchased v3 NPC fixture as a real `Compendium`. */
function v3Compendium(): Compendium {
  return new Compendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
}

/**
 * Spawn a REAL Monstrosity off the purchased v3 fixture with Corrosive Bite selected.
 * Corrosive Bite is an **OPTIONAL** feature (`npcc_monstrosity` declares
 * `optionalClassMin/Max: 1`, and the fixture feature carries no `base` key), so
 * `optionalFeatureIds` is required — `npcf_pause_engine_bastion`'s own precedent.
 */
function spawnRealMonstrosity(combatantId: string, tier: 1 | 2 | 3 = 1, opts: { withBite?: boolean } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!cls) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId,
    npcClass: cls,
    tier,
    compendium,
    optionalFeatureIds: opts.withBite === false ? [] : [ENTITY_ID],
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

/** The victim: ARMOR 3 on purpose — burn ignores ARMOR, and that is what discriminates a correct hit from a mitigated one. */
function armoredVictim(): Combatant {
  return combatant("tgt", { pos: squareCell(1, 0), armor: 3, maxHp: 20 });
}

describe("npcf_corrosive_bite_monstrosity — HULL save or armor-ignoring 4/5/6 burn damage, SHREDDED either way, and it says out loud what it does not do", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as the authored Full action: force_save → damage, then SHREDDED, then the standing advisory", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "full",
          effect: [
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              cause: "corrosive_bite",
              on_fail: [
                { op: "damage", dtype: "burn", amount: { tier: [4, 5, 6] }, target: "target" },
              ],
            },
            { op: "add_status", status: SHREDDED, target: "target", until: { kind: "scene" } },
            { op: "advisory", message: expect.stringContaining("status_expiry_on_hp_regain") },
          ],
        },
      ],
    });
    // Structural, and load-bearing: SHREDDED is the SECOND top-level atom, OUTSIDE the
    // force_save's `on_fail` — RAW's "Succeed or fail, they become SHREDDED".
    const clause = shipped.effects[0] as { effect: { op: string }[] };
    expect(clause.effect.map((a) => a.op)).toEqual(["force_save", "add_status", "advisory"]);
  });

  test("reachability: a real Monstrosity carries Corrosive Bite in base.npcFeatureEffectIds (type 'Trait' — NEVER equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const boss = spawnRealMonstrosity("boss");
    expect(boss.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(boss.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).not.toBe(true);
    expect(grantedAffordanceKeys(boss.base.affordances)).toContain(ACTION_ID);
    const verdict = verifyEntryCarrier({ state: arena(boss), combatantId: "boss", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("control: Corrosive Bite is an OPTIONAL feature — a Monstrosity spawned WITHOUT it carries neither the effect id nor the granted-action row", () => {
    const plain = spawnRealMonstrosity("plain", 1, { withBite: false });
    expect(plain.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(grantedAffordanceKeys(plain.base.affordances)).not.toContain(ACTION_ID);
  });

  test("the Recharge 5+ gate is FROZEN on the affordance record at every tier, not re-authored in the clause (decisions/0176 — base.actionRecharge was deleted)", () => {
    for (const tier of [1, 2, 3] as const) {
      expect(findAffordance(spawnRealMonstrosity("boss", tier).base.affordances, ACTION_ID)?.recharge).toBe(5);
    }
    expect(JSON.stringify(shipped)).not.toContain("recharge");
  });

  test("the bar row ROUTES 'activate' and is resolvable — a Full action with no top-level `attack` field", () => {
    const boss = spawnRealMonstrosity("boss");
    const row = enumerateActions({ combatant: boss, compendium: v3Compendium(), overlay }).find((x) => x.id === ACTION_ID);
    expect(row).toBeDefined();
    expect(row).toMatchObject({ source: "granted", route: "activate", resolvable: true });
    expect(row!.cost).toBe("Full");
  });

  test("a FAILED Hull save (d20=3 vs the Monstrosity's own tier-1 save target 10): 4 burn lands IGNORING the target's ARMOR 3, SHREDDED is planted, the standing advisory fires, the action discharges", () => {
    const boss = spawnRealMonstrosity("boss");
    const state = arena(boss, armoredVictim());
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, target: "tgt" };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([3])), actorId: "authority", effects: { overlay } }),
    );

    const save = r.steps.find((s): s is SaveStep => s.op === "save")!;
    // `dc` is the ACTIVATING actor's own frozen `saveTarget` — `npcc_monstrosity.stats.save` is
    // [10, 12, 15]; tier 1 is 10, never the bare 10-fallback by coincidence of the same number
    // (the tier-3 arm below pins that it really tracks the spawn).
    expect(save).toMatchObject({ actor: "tgt", against: "hull", d20: 3, result: "fail" });

    const dmg = r.steps.find((s): s is DamageStep => s.op === "damage")!;
    // THE DISCRIMINATOR: the victim carries ARMOR 3. Burn ignores ARMOR (Core p.66;
    // `resolve/damage.ts`'s `ignoresArmor`), so `armor` folds to 0 and all 4 lands.
    expect(dmg).toMatchObject({ dtype: "burn", preMitigation: 4, armor: 0, final: 4, ap: false, target: "tgt" });

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.tgt!.current.hp).toBe(16);

    const add = r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.status === SHREDDED)!;
    expect(add).toMatchObject({ target: "tgt", status: SHREDDED, expiry: { kind: "scene" } });

    expect(r.warnings.some((w) => w.includes("CORROSIVE BITE — two GM adjudications"))).toBe(true);

    expect(applied.combatants.boss!.current.affordanceState).toEqual({ [ACTION_ID]: { discharged: true } });
  });

  test("THE SUCCEED-OR-FAIL PIN: a PASSED Hull save (d20=18) still plants SHREDDED — and deals NO damage and fires NO burn advisory", () => {
    const boss = spawnRealMonstrosity("boss");
    const state = arena(boss, armoredVictim());
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, target: "tgt" };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([18])), actorId: "authority", effects: { overlay } }),
    );

    expect(r.steps.find((s): s is SaveStep => s.op === "save")).toMatchObject({ actor: "tgt", result: "pass" });
    // The fail branch did not run at all.
    expect(r.steps.some((s) => s.op === "damage")).toBe(false);
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(false);
    expect(r.warnings.some((w) => w.includes("CORROSIVE BITE, burn half"))).toBe(false);

    // …but SHREDDED lands anyway, which is the whole point of authoring it OUTSIDE `on_fail`.
    const add = r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.status === SHREDDED)!;
    expect(add).toMatchObject({ target: "tgt", status: SHREDDED, expiry: { kind: "scene" } });
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.tgt!.statuses.map((s) => s.name)).toEqual([SHREDDED]);
    expect(applied.combatants.tgt!.current.hp).toBe(20);
    // The standing advisory is unconditional — it narrates the SHREDDED half, which always lands.
    expect(r.warnings.some((w) => w.includes("CORROSIVE BITE — two GM adjudications"))).toBe(true);
  });

  test("the burn magnitude tracks the CARRIER's frozen tier, and the DC tracks its frozen save target: tier 3 is 6 burn vs DC 15", () => {
    const boss = spawnRealMonstrosity("boss", 3);
    const state = arena(boss, armoredVictim());
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, target: "tgt" };
    const r = resolvedOrThrow(
      // d20=14 would PASS a DC-10 save and FAIL a DC-15 one — so this roll discriminates the DC.
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([14])), actorId: "authority", effects: { overlay } }),
    );
    expect(r.steps.find((s): s is SaveStep => s.op === "save")).toMatchObject({ actor: "tgt", d20: 14, result: "fail" });
    expect(r.steps.find((s): s is DamageStep => s.op === "damage")).toMatchObject({ dtype: "burn", preMitigation: 6, armor: 0, final: 6 });
    // No `npc_tier_magnitude` degrade warning — the tier really resolved off the spawn.
    expect(r.warnings.some((w) => w.includes("npc_tier_magnitude"))).toBe(false);
  });

  test("THE BURN MARK: a landed 4-burn hit marks 4 burn on the target", () => {
    const boss = spawnRealMonstrosity("boss");
    const state = arena(boss, armoredVictim());
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, target: "tgt" };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([3])), actorId: "authority", effects: { overlay } }),
    );
    expect(r.steps.filter((s) => s.op === "burn_set")).toEqual([{ op: "burn_set", target: "tgt", burn: 4, prev: 0 }]);
    expect(unwrap(applyEncounter(state, r.command)).state.combatants.tgt!.current.burn).toBe(4);
  });

  test("RESISTANCE to burn halves the hit automatically, and SHREDDED denies it: the GM halves nothing by hand", () => {
    const RESIST = "TEST-LOCAL burn resistance";
    const resistOverlay = { ...overlay, [RESIST]: { id: RESIST, effects: [{ kind: "modifier" as const, mod: { resistance: ["burn" as const] } }] } };
    const resistant = (extra: Combatant["statuses"] = []) =>
      combatant("tgt", { pos: squareCell(1, 0), armor: 3, maxHp: 20, statuses: [{ name: RESIST, expiry: { kind: "until_removed" } }, ...extra] });
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, target: "tgt" };
    const hit = (victim: Combatant) =>
      resolvedOrThrow(
        resolveActivate({
          state: arena(spawnRealMonstrosity("boss"), victim),
          intent,
          input: diceInputSource(scriptedDiceSource([3])),
          actorId: "authority",
          effects: { overlay: resistOverlay },
        }),
      ).steps.find((s): s is DamageStep => s.op === "damage");

    expect(hit(resistant())).toMatchObject({ dtype: "burn", preMitigation: 4, final: 2 });
    expect(hit(resistant([{ name: SHREDDED, expiry: { kind: "until_removed" } }]))).toMatchObject({ dtype: "burn", preMitigation: 4, final: 4 });
  });

  test("THE TURN-EDGE PIN: the SHREDDED instance is scene-scoped — it survives BOTH combatants' turn ends and a round end, and is cleared only at scene end", () => {
    const boss = spawnRealMonstrosity("boss");
    const state = arena(boss, armoredVictim());
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, target: "tgt" };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([3])), actorId: "authority", effects: { overlay } }),
    );
    const applied = unwrap(applyEncounter(state, r.command)).state;
    const ordinal = applied.activation.turnOrdinal;

    // Every turn edge the duration bus can fire, on BOTH sides, at the turn it was applied on
    // and at a later one. A `turn`-scoped expiry (the wrong authoring for this RAW) would be
    // removed by one of these; a scene-scoped one is removed by none.
    for (const combatantId of ["boss", "tgt"]) {
      for (const kind of ["turn_end", "turn_start"] as const) {
        for (const turnOrdinal of [ordinal, ordinal + 1, ordinal + 2]) {
          expect(statusCleanupSteps(applied, { kind, combatant: combatantId, turnOrdinal })).toEqual([]);
        }
      }
    }
    expect(statusCleanupSteps(applied, { kind: "round_end" })).toEqual([]);

    // Scene end is the ONE edge that clears it — the honest stand-in for RAW's "until they
    // regain any HP" (demand: status_expiry_on_hp_regain).
    const atSceneEnd = statusCleanupSteps(applied, { kind: "scene_end" });
    expect(atSceneEnd.map((s) => [s.target, s.status])).toEqual([["tgt", SHREDDED]]);
  });

  test("THE HONESTY ASSERTION: the standing advisory names BOTH GM adjudications — the unchecked adjacency and the SHREDDED expiry — plus the demand", () => {
    const boss = spawnRealMonstrosity("boss");
    const state = arena(boss, armoredVictim());
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, target: "tgt" };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([18])), actorId: "authority", effects: { overlay } }),
    );
    const warn = r.warnings.find((w) => w.includes("CORROSIVE BITE — two GM adjudications"))!;
    expect(warn).toContain("ADJACENT");
    expect(warn).toContain("does NOT check adjacency");
    expect(warn).toContain("until they regain any HP");
    expect(warn).toContain("status_expiry_on_hp_regain");
  });

  test("the bare-id form resolves to the same clause (gatherActions' bare-id fallback — npcf_prowl_specter's precedent)", () => {
    const boss = spawnRealMonstrosity("boss");
    const state = arena(boss, armoredVictim());
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ENTITY_ID, target: "tgt" };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([18])), actorId: "authority", effects: { overlay } }),
    );
    expect(r.steps.filter((s) => s.op === "status_add").map((s) => (s as StatusAddStep).status)).toEqual([SHREDDED]);
  });

  test("control: without the entry in the overlay, activating is refused outright — the compendium action's own `damage`/`add_status` data does NOTHING on its own (Trap 3)", () => {
    const boss = spawnRealMonstrosity("boss");
    const state = arena(boss, armoredVictim());
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, target: "tgt" };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([3])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});
