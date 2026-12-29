/**
 * Entry test — `npcf_avalanche_charge_berserker` (Berserker, Trait, Recharge 5+, Quick Action, Core p.293).
 *
 * See the entry module's doc comment for the full authoring writeup. RAW: "[rules text omitted]
 *
 *  is
 * a BASE Berserker feature (`base: true` in the v3 fixture) — unlike the Cataphract's Charge it
 * needs no `optionalFeatureIds`, so a plain `spawnNpc` already carries it.
 *
 * **Re-authored in `npc-features-fielded-roster` Phase 13.3 — the random Chain Axe attack is now
 * REAL, not an earmarked free Skirmish plus an advisory.** Mechanized as
 * `move_self_toward_target {stat:"speed"} toward:"chosen"` →
 * `choose_random { in: {shape:"disk", size:1, origin:"site", select:"character"}, as:"target",
 * effect:[forced_attack{weapon: npcf_chain_axe_berserker}] }`. The trailing `grant_free_action_use`
 * + `advisory` pair from the Phase 9 shape are GONE: `choose_random`/`forced_attack` (Phase 13.2)
 * perform the actual random pick and queue a genuine nested Chain Axe attack the referee resolves
 * after this resolution settles. `origin: "site"` — not `"self"` — is load-bearing: it anchors the
 * pick on the Berserker's LANDING cell, the one value the preceding `move_self_toward_target`
 * actually updates mid-effect-list (`ctx.site`); `"self"` would have read the FROZEN pre-charge
 * position instead (the entry module's doc comment carries the measured proof). This file proves the
 * DSL-level shape — the queued `forcedAttacks` request and the pick's warning — the same ceiling
 * `npcf_aggression_berserker`'s entry test proves; the swing actually landing is proven at the referee
 * tier (`backend/src/npcForcedAttack.integration.test.ts`) and the CLI tier (`cli/proofs/prove-npc-features.test.ts`
 * §13d).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  findAffordance,
  grantedAffordanceKeys,
  squareCell,
  type Combatant,
  type ForcedMoveStep,
} from "@lancer-vtt/domain";
import {
  checkGrantedActionLegality,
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

const ENTITY_ID = "npcf_avalanche_charge_berserker";
const ACTION_ID = `${ENTITY_ID}:0`;
const CHAIN_AXE = "npcf_chain_axe_berserker";
/** The activation that queued the swing, as the link step names it. */
const FEATURE = { name: "Avalanche Charge", carrier: "bers" };
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Berserker off the purchased v3 fixture, at `pos`. Avalanche Charge is a BASE feature — no optionalFeatureIds needed. */
function spawnRealBerserker(combatantId: string, opts: { tier?: 1 | 2 | 3; pos?: Combatant["pos"] } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const berserkerClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_berserker");
  if (!berserkerClass) throw new Error("npcc_berserker not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: berserkerClass, tier: opts.tier ?? 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_berserker: ${r.error}`);
  return opts.pos !== undefined ? { ...r.value, pos: opts.pos } : r.value;
}

describe("npcf_avalanche_charge_berserker — moves Speed toward a chosen heading, then queues a REAL random Chain Axe attack anchored on the LANDING cell", () => {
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
            {
              op: "choose_random",
              in: { shape: "disk", size: 1, origin: "site", select: "character" },
              as: "target",
              effect: [{ op: "forced_attack", weapon: CHAIN_AXE }],
            },
          ],
        },
      ],
    });
  });

  test("reachability: a real Berserker carries Avalanche Charge in npcFeatureEffectIds (Trait — Q1 pin 1, never equippedSystems), needs no optionalFeatureIds, and verifyEntryCarrier ACCEPTS it", () => {
    const bers = spawnRealBerserker("bers");
    expect(bers.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(bers.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).not.toBe(true);
    const state = arena(bers);
    expect(verifyEntryCarrier({ state, combatantId: "bers", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("reachability CONTROL: the pilotEffectIds shortcut FAILS — verifyEntryCarrier rejects it and it mints no affordance, so it could never activate", () => {
    // The named false-clear shape (`ms_type_i_flight_system`'s own shipped mistake): an
    // `npcf_*` entry injected via `pilotEffectIds` instead of the vector it really rides.
    const fake = combatant("fake", { allegiance: "npc", pilotEffectIds: [ENTITY_ID] });
    const state = arena(fake);
    const verdict = verifyEntryCarrier({ state, combatantId: "fake", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    expect(verdict.kind).toBe("npc_feature");
    expect(verdict.ok === false && verdict.reason).toContain("is not carried by combatant");
    expect(grantedAffordanceKeys(fake.base.affordances)).not.toContain(ACTION_ID);
  });

  test("the frozen affordance record carries the tg_recharge target (5) at EVERY tier, and the Berserker's Speed is 5 and its only weapon is the Chain Axe (what makes a side-blind random pick well-defined)", () => {
    for (const tier of [1, 2, 3] as const) {
      const bers = spawnRealBerserker("bers", { tier });
      expect(grantedAffordanceKeys(bers.base.affordances)).toContain(ACTION_ID);
      // `decisions/0176`: the target rides the RECORD; `base.actionRecharge` was deleted.
      expect(findAffordance(bers.base.affordances, ACTION_ID)).toEqual({
        key: ACTION_ID,
        source: { kind: "granted", itemId: ENTITY_ID, index: 0 },
        name: "Avalanche Charge",
        recharge: 5,
      });
      expect(bers.base.speed).toBe(5);
      expect(bers.base.weapons?.map((w) => w.id)).toEqual([CHAIN_AXE]);
    }
  });

  test("interactive activation with no answer halts on a DIRECTION prompt naming the mover", () => {
    const bers = spawnRealBerserker("bers", { pos: squareCell(0, 0) });
    const state = arena(bers);
    const intent: RequestActivate = { type: "request_activate", actor: "bers", action: ACTION_ID };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.who).toBe("bers");
    expect(r.answerKind).toBe("direction");
  });

  test("answered re-submit: the Berserker walks its full Speed (5) with no Disengaged (RAW scopes the engagement exemption to the charge itself) toward the chosen heading, and a REAL forced Chain Axe attack is queued against a RANDOMLY-drawn character adjacent to the LANDING cell (RAW: hostile or allied) — with no attack step in THIS resolution", () => {
    const bers = spawnRealBerserker("bers", { pos: squareCell(0, 0) });
    // An ally and a hostile, both adjacent to the LANDING cell (5,0) — id order [ally, foe], so a
    // scripted d2 face of 1 draws the ally.
    const buddy = { ...combatant("ally", { allegiance: "npc", pos: squareCell(5, 1) }), id: "ally" };
    const foe = { ...combatant("foe", { allegiance: "pc", pos: squareCell(6, 0) }), id: "foe" };
    const state = arena(bers, buddy, foe);
    const intent: RequestActivate = { type: "request_activate", actor: "bers", action: ACTION_ID, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([1])), actorId: "authority", effects: { overlay, interactive: true } }),
    );

    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);

    const move = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move")!;
    expect(move.from).toEqual(squareCell(0, 0));
    expect(move.to).toEqual(squareCell(5, 0)); // Speed 5 at every tier, capped by dist toward the far heading
    expect(move.distance).toBe(5);

    // The random pick — genuinely queued, not merely advised — and its (allied) target.
    expect(r.forcedAttacks).toEqual([{ attacker: "bers", target: "ally", weapon: CHAIN_AXE, feature: FEATURE, pick: { from: ["ally", "foe"], roll: 1 } }]);
    expect(r.warnings.some((w) => w.startsWith("random pick:"))).toBe(false);

    // Nothing attacks, damages or hp-deltas inside THIS resolution: the referee resolves the
    // queued forced attack afterward, as a nested resolution against the post-activation state.
    expect(r.steps.some((s) => s.op === "to_hit" || s.op === "damage" || s.op === "hp_delta")).toBe(false);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["bers"]!.pos).toEqual(squareCell(5, 0));
    expect(applied.combatants["bers"]!.statuses.map((s) => s.name)).not.toContain("Disengaged");
    expect(applied.combatants["ally"]!.pos).toEqual(squareCell(5, 1));
    expect(applied.combatants["foe"]!.pos).toEqual(squareCell(6, 0));
  });

  test("the pick anchors on the LANDING cell, not the pre-charge cell: a character adjacent to the START is NOT a candidate, and one adjacent only to the ENDPOINT is drawn without a die (sole candidate)", () => {
    const bers = spawnRealBerserker("bers", { pos: squareCell(0, 0) });
    // Adjacent to the START (0,0), four spaces short of the (5,0) landing cell — never a candidate.
    const nearStart = { ...combatant("nearStart", { allegiance: "npc", pos: squareCell(1, 0) }), id: "nearStart" };
    // Adjacent only to the LANDING cell (5,0) — the sole candidate once the charge lands.
    const nearEnd = { ...combatant("nearEnd", { allegiance: "pc", pos: squareCell(6, 0) }), id: "nearEnd" };
    const state = arena(bers, nearStart, nearEnd);
    const intent: RequestActivate = { type: "request_activate", actor: "bers", action: ACTION_ID, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }),
    );
    expect(r.forcedAttacks).toEqual([{ attacker: "bers", target: "nearEnd", weapon: CHAIN_AXE, feature: FEATURE, pick: { from: ["nearEnd"] } }]);
  });

  test("the Recharge 5+ gate is REAL: legal before the activation, discharged into the affordance ledger by it, and REJECTED after — the checkWeaponRecharge-style wording", () => {
    const bers = spawnRealBerserker("bers", { pos: squareCell(0, 0) });
    const state = arena(bers);
    expect(checkGrantedActionLegality({ state, actor: "bers", action: ACTION_ID, overlay })).toEqual({ ok: true, value: undefined });

    const intent: RequestActivate = { type: "request_activate", actor: "bers", action: ACTION_ID, toward: squareCell(20, 0) };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }),
    );
    const applied = unwrap(applyEncounter(state, r.command)).state;
    // `decisions/0176` ruling 1: the one per-affordance ledger, keyed by the record's own `key`.
    expect(applied.combatants["bers"]!.current.affordanceState).toEqual({ [ACTION_ID]: { discharged: true } });

    const after = checkGrantedActionLegality({ state: applied, actor: "bers", action: ACTION_ID, overlay });
    expect(after.ok).toBe(false);
    expect(after.ok === false && after.error).toContain("discharged (Recharge 5+)");
  });

  test("control: without the entry in the overlay, activating is refused outright", () => {
    const bers = spawnRealBerserker("bers", { pos: squareCell(0, 0) });
    const state = arena(bers);
    const intent: RequestActivate = { type: "request_activate", actor: "bers", action: ACTION_ID };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});
