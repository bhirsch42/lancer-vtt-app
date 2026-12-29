/**
 * Entry test — `npcf_charge_cataphract` (Cataphract, Trait, Recharge 5+, Quick Action, Core p.297).
 * RAW: "[rules text omitted]
 * ." Charge is an OPTIONAL
 * Cataphract feature, fielded only on the Prince via `optionalFeatureIds`.
 *
 * Mechanized as: `move_self_toward_target {stat:"speed"} toward:"chosen"` →
 * `grant_free_action_use {verb:"skirmish"}`. "Ignoring reactions and engagement" is scoped to the
 * charge move and needs no atom: the walk never stops for engagement or offers Overwatch. No
 * `Disengaged` is planted, which would also cover the rest of the turn (an over-grant). The recharge gate
 * needs no authoring: spawn freezes `recharge: 5` onto the `npcf_charge_cataphract:0` affordance
 * and every activation goes through `checkGrantedActionLegality`/`resolveActivate`'s
 * `discharge_set` (proven by `npcGrantedActionRecharge.integration.test.ts`). This file proves only
 * that Charge's own clause activates through it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { findAffordance, grantedAffordanceKeys, squareCell, type Combatant, type ForcedMoveStep, type ResourceDeltaStep } from "@lancer-vtt/domain";
import { applyEncounter, freeActionUseKey } from "@lancer-vtt/domain";
import {
  diceInputSource,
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

const ENTITY_ID = "npcf_charge_cataphract";
const ACTION_ID = `${ENTITY_ID}:0`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Cataphract (tier 1) off the purchased v3 fixture, at `pos`. Charge only fields with `optionalFeatureIds`. */
function spawnRealCataphract(combatantId: string, opts: { pos?: Combatant["pos"]; charge?: boolean } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cataphractClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cataphractClass) throw new Error("npcc_cataphract not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId,
    npcClass: cataphractClass,
    tier: 1,
    compendium,
    ...(opts.charge ? { optionalFeatureIds: [ENTITY_ID] } : {}),
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_cataphract: ${r.error}`);
  return opts.pos !== undefined ? { ...r.value, pos: opts.pos } : r.value;
}

describe("npcf_charge_cataphract — Charge moves Speed toward a chosen heading then earmarks a free Skirmish", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as the authored Quick action", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            { op: "move_self_toward_target", dist: { stat: "speed" }, toward: "chosen", upTo: true },
            { op: "grant_free_action_use", verb: "skirmish" },
          ],
        },
      ],
    });
  });

  test("reachability: Charge is OPTIONAL — a base-spawned Prince carries neither the feature nor the action without optionalFeatureIds", () => {
    const bare = spawnRealCataphract("boss");
    expect(bare.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(grantedAffordanceKeys(bare.base.affordances)).not.toContain(ACTION_ID);
  });

  test("reachability: fielded WITH optionalFeatureIds, a real Prince carries Charge in npcFeatureEffectIds (Trait, never equippedSystems) and verifyEntryCarrier ACCEPTS it", () => {
    const boss = spawnRealCataphract("boss", { charge: true });
    expect(boss.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(boss.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).not.toBe(true);
    expect(grantedAffordanceKeys(boss.base.affordances)).toContain(ACTION_ID);
    expect(findAffordance(boss.base.affordances, ACTION_ID)?.recharge).toBe(5);
    const state = arena(boss);
    const verdict = verifyEntryCarrier({ state, combatantId: "boss", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("interactive activation with no answer halts on a DIRECTION prompt naming the mover", () => {
    const boss = spawnRealCataphract("boss", { pos: squareCell(0, 0), charge: true });
    const state = arena(boss);
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.who).toBe("boss");
    expect(r.answerKind).toBe("direction");
  });

  test("answered re-submit: the Prince walks the full Speed (8) toward the chosen heading, and earmarks a free Skirmish — all in one activation", () => {
    const boss = spawnRealCataphract("boss", { pos: squareCell(0, 0), charge: true });
    const state = arena(boss);
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }),
    );

    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);

    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")!;
    expect(move.from).toEqual(squareCell(0, 0));
    expect(move.to).toEqual(squareCell(8, 0)); // Speed 8, capped by dist toward the far heading
    expect(move.distance).toBe(8);

    const earmark = r.steps.find((s): s is ResourceDeltaStep => s.op === "resource_delta" && s.key === freeActionUseKey("skirmish"));
    expect(earmark).toEqual({ op: "resource_delta", target: "boss", key: freeActionUseKey("skirmish"), delta: 1 });

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["boss"]!.pos).toEqual(squareCell(8, 0));
    expect(applied.combatants["boss"]!.statuses.map((s) => s.name)).not.toContain("Disengaged");
    expect(applied.combatants["boss"]!.current.resources?.[freeActionUseKey("skirmish")]).toBe(1);
    expect(applied.combatants["boss"]!.current.affordanceState).toEqual({ [ACTION_ID]: { discharged: true } });
  });

  test("RAW scopes 'ignoring reactions and engagement' to the charge: an ENGAGED Prince (a hostile adjacent) still walks its full Speed, and ends the charge WITHOUT Disengaged, so a later ordinary move this turn respects engagement", () => {
    const boss = spawnRealCataphract("boss", { pos: squareCell(0, 0), charge: true });
    const state = arena(boss, combatant("foe", { pos: squareCell(0, 1) }));
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }),
    );
    expect(r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")).toMatchObject({ to: squareCell(8, 0), distance: 8 });
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["boss"]!.statuses.map((s) => s.name)).not.toContain("Disengaged");
  });

  test("control: without the entry in the overlay, activating is refused outright", () => {
    const boss = spawnRealCataphract("boss", { pos: squareCell(0, 0), charge: true });
    const state = arena(boss);
    const intent: RequestActivate = { type: "request_activate", actor: "boss", action: ACTION_ID };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});
