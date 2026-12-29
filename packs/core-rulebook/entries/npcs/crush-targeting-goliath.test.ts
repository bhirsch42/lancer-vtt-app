/**
 * Entry test — `npcf_crush_targeting_goliath` (Goliath, System, Recharge 4+, Quick Tech), Core p.300.
 *
 * See the entry module's doc comment for the full authoring writeup, including the
 * PDF-vs-fixture Difficulty/Bonus disambiguation. RAW (v3 fixture's own structured text, which
 * corrects the PDF's OCR'd icon): "[rules text omitted]
 *
 * ."
 *
 * This entry authors only the GRANT (planting the "Crush Targeting Target" marker); the -3
 * attacker-accuracy penalty itself is proven by the companion status's own entry test
 * (`entries/statuses/crush-targeting-target.test.ts`) and, engine-side, by
 * `packages/rules/src/encounter/resolve.hasStatusFromActor.test.ts`.
 *
 * Four arms: reachability (real spawn, `verifyEntryCarrier`), the frozen affordance record
 * (Recharge 4+, Sensors-frozen `actionRanges`, `decisions/0176`'s record shape), the grant itself
 * (a real `resolveActivate` plants the marker with the right expiry and source), and the Recharge
 * 4+ gate being genuinely enforced (legal, discharged, then refused) — the same shape
 * `npcf_avalanche_charge_berserker`'s entry test uses for its own recharge gate.
 *
 * The live Range-25/Sensors + line-of-sight reach wall (`checkActivateUnitReach`, closed by Phase
 * 16.1) runs at the BACKEND gate-ladder tier, not inside `resolveActivate` — proven live at the
 * CLI tier (`cli/proofs/prove-npc-features.test.ts` §17), not re-proven here.
 */
import { describe, expect, test } from "bun:test";
import { activeAttack, applyEncounter, findAffordance, freshActivation, grantedAffordanceKeys, squareCell, type Combatant, type EncounterState, type StatusAddStep } from "@lancer-vtt/domain";
import {
  checkGrantedActionLegality,
  diceInputSource,
  refereeCommand,
  refereeIntent,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestFullTech } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_crush_targeting_goliath";
const ACTION_ID = `${ENTITY_ID}:0`;
const MARKER = "Crush Targeting Target";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Goliath (tier 1) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealGoliath(combatantId = "goliath"): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const goliathClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_goliath");
  if (!goliathClass) throw new Error("npcc_goliath not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: goliathClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_goliath: ${r.error}`);
  return r.value;
}

describe("npcf_crush_targeting_goliath — the Goliath plants the Crush Targeting Target marker on a real activation", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a Quick Tech action granting Crush Targeting Target, expiring at the start of the Goliath's next turn", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick_tech",
          effect: [{ op: "add_status", status: MARKER, target: "target", until: { kind: "turn", edge: "start", who: "source" } }],
        },
      ],
    });
  });

  test("reachability: a REAL spawned Goliath carries the feature in base.npcFeatureEffectIds (type: Tech — never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const goliath = spawnRealGoliath();
    expect(goliath.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(goliath.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    const state = arena(goliath);
    expect(verifyEntryCarrier({ state, combatantId: "goliath", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("the frozen affordance record carries the tg_recharge target (4), and actionRanges freezes Sensors (10) for the composite id", () => {
    const goliath = spawnRealGoliath();
    expect(grantedAffordanceKeys(goliath.base.affordances)).toContain(ACTION_ID);
    // `decisions/0176`: the target rides the RECORD; `base.actionRecharge` was deleted.
    expect(findAffordance(goliath.base.affordances, ACTION_ID)).toEqual({
      key: ACTION_ID,
      source: { kind: "granted", itemId: ENTITY_ID, index: 0 },
      name: "Crush Targeting",
      recharge: 4,
    });
    expect(goliath.base.actionRanges?.[ACTION_ID]).toEqual([{ kind: "range", val: 10 }]); // T1 Sensors, frozen because the action declares no range of its own
    expect(goliath.base.sensors).toBe(10);
  });

  test("a real activation plants the marker on the target, sourced to the Goliath, expiring at the start of the Goliath's next turn", () => {
    const goliath = spawnRealGoliath();
    const target = combatant("hostile", { allegiance: "pc" });
    const state = arena(goliath, target);
    const intent: RequestActivate = { type: "request_activate", actor: "goliath", action: ACTION_ID, target: "hostile" };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }));

    const grant = r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.status === MARKER);
    expect(grant).toEqual({ op: "status_add", target: "hostile", status: MARKER, expiry: { kind: "turn", edge: "start", who: "source" }, source: "goliath", appliedTurn: 0 });

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["hostile"]!.statuses).toEqual([{ name: MARKER, source: "goliath", expiry: { kind: "turn", edge: "start", who: "source" }, appliedTurn: 0 }]);
  });

  test("the Recharge 4+ gate is REAL: legal before the activation, discharged into the affordance ledger by it, and REJECTED after", () => {
    const goliath = spawnRealGoliath();
    const target = combatant("hostile", { allegiance: "pc" });
    const state = arena(goliath, target);
    expect(checkGrantedActionLegality({ state, actor: "goliath", action: ACTION_ID, overlay })).toEqual({ ok: true, value: undefined });

    const intent: RequestActivate = { type: "request_activate", actor: "goliath", action: ACTION_ID, target: "hostile" };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay, interactive: true } }));
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants["goliath"]!.current.affordanceState).toEqual({ [ACTION_ID]: { discharged: true } });

    const after = checkGrantedActionLegality({ state: applied, actor: "goliath", action: ACTION_ID, overlay });
    expect(after.ok).toBe(false);
    expect(after.ok === false && after.error).toContain("discharged (Recharge 4+)");
  });

  test("control: without the entry in the overlay, activating is refused outright", () => {
    const goliath = spawnRealGoliath();
    const target = combatant("hostile", { allegiance: "pc" });
    const state = arena(goliath, target);
    const intent: RequestActivate = { type: "request_activate", actor: "goliath", action: ACTION_ID, target: "hostile" };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });
});

describe("npcf_crush_targeting_goliath — a Quick Tech, so a Full Tech may take it (Core p.69)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  /** The Goliath (Size 2) at (5,5) on its own turn, a hostile PC 3 spaces off its edge. */
  function goliathTurn(): EncounterState {
    let state = arena(spawnRealGoliath(), combatant("hostile", { allegiance: "pc" }));
    state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "goliath", to: squareCell(5, 5) })).state;
    state = unwrap(applyEncounter(state, { type: "place_token", actorId: "gm", combatantId: "hostile", to: squareCell(9, 5) })).state;
    state = unwrap(applyEncounter(state, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
    const plan = refereeCommand(state, { type: "activate_unit", actorId: "gm", combatantId: "goliath" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    if (plan.rejection) throw new Error(plan.rejection.message);
    return plan.finalState;
  }

  const pick = (state: EncounterState, option: string, opts: { dice?: number[]; choices?: Record<string, string> } = {}) =>
    refereeIntent(
      state,
      { type: "request_full_tech", actor: "goliath", option, target: "hostile", ...(opts.choices ? { choices: opts.choices } : {}) } satisfies RequestFullTech,
      { actorId: "gm", dice: scriptedDiceSource(opts.dice ?? []), overlay, checkpointConsumers: [] },
    );

  test("Crush Targeting opens a Full Tech and Invade finishes it: the marker lands, the Recharge discharges, the lock closes after two", () => {
    const first = pick(goliathTurn(), ACTION_ID);
    expect(first.rejection).toBeUndefined();
    const marked = first.finalState;
    expect(marked.combatants["hostile"]!.statuses.map((x) => x.name)).toContain(MARKER);
    expect(marked.combatants["goliath"]!.current.affordanceState?.[ACTION_ID]).toEqual({ discharged: true });
    expect(activeAttack(marked.activation)?.action).toBe("full_tech");
    const second = pick(marked, "invade", { dice: [20], choices: { invade_option: "fragment_signal" } });
    expect(second.rejection).toBeUndefined();
    expect(second.needsDecision).toBeUndefined();
    expect(activeAttack(second.finalState.activation)).toBeNull();
    expect(second.finalState.combatants["hostile"]!.statuses.map((x) => x.name)).toEqual(expect.arrayContaining([MARKER, "Impaired", "Slowed"]));
  });

  test("the bare feature id names the same pick (the CLI's `--tech` form, which can't carry the composite's colon)", () => {
    const first = pick(goliathTurn(), ENTITY_ID);
    expect(first.rejection).toBeUndefined();
    expect(first.finalState.combatants["goliath"]!.current.affordanceState?.[ACTION_ID]).toEqual({ discharged: true });
  });

  test("a discharged Crush Targeting can't be a Full Tech pick, and a stranger's can't either", () => {
    const fresh = goliathTurn();
    const gol = fresh.combatants["goliath"]!;
    const discharged = { ...fresh, combatants: { ...fresh.combatants, goliath: { ...gol, current: { ...gol.current, affordanceState: { [ACTION_ID]: { discharged: true as const } } } } } };
    expect(pick(discharged, ACTION_ID).rejection?.message).toContain("discharged (Recharge 4+)");
    // Taken again within the same Full Tech, the NPC rule refuses it first (Core p.280).
    const again = pick(pick(fresh, ACTION_ID).finalState, ACTION_ID);
    expect(again.rejection?.message).toContain("an NPC's two Quick Techs must be different");
    const noFeature = { ...goliathTurn() };
    const g = noFeature.combatants["goliath"]!;
    noFeature.combatants = { ...noFeature.combatants, goliath: { ...g, base: { ...g.base, npcFeatureEffectIds: [], affordances: [] } } };
    expect(pick(noFeature, ACTION_ID).rejection?.message).toContain("unknown Quick Tech option");
  });
});
