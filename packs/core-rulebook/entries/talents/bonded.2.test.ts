/**
 * Entry test — `t_bonded:2` (Bonded rank 2, "Sundance"): "Gain the following reaction: Intercede —
 * [rules text omitted] mech) and they take damage
 * from a source within [rules text omitted]."
 *
 * ENGINE-NATIVE — this entry ships `effects: []` (the `tg_grenade` precedent). Every mechanical
 * clause of Intercede is carried by the pack's `Bondmate` STATUS entry (a `protector: true`
 * optional `on: "damage"` clause named `intercede` with `redirect_pending_damage`) and consumed
 * by `reactionRegistry.ts`'s `compileProtectorOffers`, which is deliberately STATUS-ONLY (it
 * needs `Handler.partner`, which only the status vector threads). A clause authored onto this
 * talent id and gathered via `pilotEffectIds` would be a dead clause, so none is authored.
 *
 * What this test proves, over a carrier that REALLY holds `t_bonded:2` in `base.pilotEffectIds`
 * (the talent lane — `verifyEntryCarrier` kind "talent") plus its `Bondmate` designation:
 *   1. the entry is `{ id, effects: [] }`;
 *   2. the empty entry is INERT — the same attack resolves to identical steps with and without it;
 *   3. POSITIVE: interactive + unanswered halts on the PROTECTOR's own prompt (`C#0:C`, who = C —
 *      the offer reaches the rank-2 carrier, not the attacker or target); on Use the FULL
 *      pre-mitigation damage moves to the carrier and the Bondmate takes nothing; the
 *      `intercede` reaction is spent;
 *   4. NEGATIVES: Decline → target takes it all; 1/round cap already spent → no offer; not adjacent
 *      → no offer; LoS to the source blocked → no offer; talent held but NO Bondmate designated →
 *      no offer (the talent id alone contributes nothing — the status is the carrier);
 *   5. RANK GATE: a protector carrying `Bondmate` with only `t_bonded:1` (the live table's two
 *      Bonded pilots) gets no offer; the `Bondmate` clause's `has_effect_id` condition requires
 *      `t_bonded:2`.
 */
import { describe, expect, test } from "bun:test";
import { customTerrainCell, applyEncounter, squareCell, type Combatant, type DamageStep, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, refereeGmDamage, resolve, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "t_bonded:2";
const COMPANION_STATUS = "Bondmate";
/** The protector-gathered offer's prompt id: `<carrierId>#<clauseIndex>:<protectorId>` (`compileProtectorOffers`). */
const INTERCEDE_PROMPT = "C#0:C";

const KINETIC_2D6: WeaponProfile = { id: "w_kinetic", name: "Kinetic 2d6", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

const bondmateTo = (partner: string): Combatant["statuses"] => [{ name: COMPANION_STATUS, expiry: { kind: "until_removed" }, partner }];

/**
 * A(attacker, 5,0) hits B(the Bondmate/target, 0,0); C(the rank-2 carrier, 1,0) is adjacent to B
 * with LoS to A. `A` is activated so the reaction window is open (`phase === "acting"`).
 */
function scene(opts: { cPos?: Combatant["pos"]; cTalents?: string[]; cStatuses?: Combatant["statuses"] } = {}): EncounterState {
  const { cPos = squareCell(1, 0), cTalents = ["t_bonded:1", ENTITY_ID], cStatuses = bondmateTo("B") } = opts;
  const s = arena(
    combatant("A", { weapons: [KINETIC_2D6], attackBonus: 0, pos: squareCell(5, 0) }),
    combatant("B", { attackBonus: 0, pos: squareCell(0, 0) }),
    combatant("C", { attackBonus: 0, pos: cPos, statuses: cStatuses, ...(cTalents.length > 0 ? { pilotEffectIds: cTalents } : {}) }),
  );
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

function attack(state: EncounterState, args: { choices: Record<string, string>; interactive?: boolean; overlay: Record<string, OverlayEntry> }) {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, choices: args.choices };
  return resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([8, 3, 4])), // d20=8 hits evasion 8 exactly (no crit); 3+4 = 7 pre-mitigation
    actorId: "authority",
    effects: { interactive: args.interactive === true, overlay: args.overlay },
  });
}

const dmgSteps = (steps: readonly { op: string }[]): DamageStep[] => steps.filter((s): s is DamageStep => s.op === "damage");

describe("t_bonded:2 — Sundance's Intercede is engine-native via the Bondmate status; this entry is empty and the Bondmate status gates on it", () => {
  const shipped = loadEntry(ENTITY_ID);
  const bondmate = loadEntry(COMPANION_STATUS);
  const overlay = { ...SEED_OVERLAY, [COMPANION_STATUS]: bondmate, [ENTITY_ID]: shipped };
  const overlayWithoutEntry = { ...SEED_OVERLAY, [COMPANION_STATUS]: bondmate };
  const USE = { "brace:B": "decline", [INTERCEDE_PROMPT]: "use" };
  const DECLINE = { "brace:B": "decline", [INTERCEDE_PROMPT]: "decline" };

  test("the entry is EMPTY (engine-native)", () => {
    expect(shipped).toEqual({ id: ENTITY_ID, effects: [] });
  });

  test("the companion Bondmate status is the real Intercede carrier: a protector-class optional on-damage clause named 'intercede' with redirect_pending_damage", () => {
    expect(bondmate.effects).toHaveLength(1);
    expect(bondmate.effects[0]).toMatchObject({ kind: "triggered", on: "damage", optional: true, protector: true, name: "intercede" });
  });

  test("reachability convention: the fixture carries the talent in base.pilotEffectIds and verifyEntryCarrier ACCEPTS it as kind 'talent'", () => {
    const state = scene();
    expect(verifyEntryCarrier({ state, combatantId: "C", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "talent" });
  });

  test("CONTROL — the empty entry is INERT: the same Use resolution yields byte-identical steps with and without t_bonded:2 in the overlay", () => {
    const state = scene();
    const withEntry = resolvedOrThrow(attack(state, { choices: USE, overlay }));
    const without = resolvedOrThrow(attack(state, { choices: USE, overlay: overlayWithoutEntry }));
    expect(withEntry.steps).toEqual(without.steps);
  });

  test("CONTROL — the empty entry is INERT on the CARRIER's OWN folds too: A attacking C (the rank-2 holder) resolves to byte-identical steps with and without t_bonded:2", () => {
    const state = scene();
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "C" }, accuracy: 0, choices: { "brace:C": "decline" } };
    const run = (ov: Record<string, OverlayEntry>) =>
      resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([8, 3, 4])), actorId: "authority", effects: { interactive: false, overlay: ov } }));
    const withEntry = run(overlay);
    const without = run(overlayWithoutEntry);
    expect(withEntry.steps).toEqual(without.steps);
    expect(dmgSteps(withEntry.steps)[0]!.final).toBe(7);
  });

  test("POSITIVE — interactive + unanswered: the offer halts on the rank-2 CARRIER's own prompt (who = C, promptId C#0:C), never the attacker's or target's", () => {
    const r = attack(scene(), { choices: { "brace:B": "decline" }, interactive: true, overlay });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("C");
    expect(r.promptId).toBe(INTERCEDE_PROMPT);
    expect(r.options.map((o) => o.id)).toEqual(["use", "decline"]);
  });

  test("POSITIVE — Use: the FULL pre-mitigation 7 moves to the carrier (never a split), the Bondmate takes NOTHING, and the 'intercede' reaction is spent", () => {
    const state = scene();
    const r = resolvedOrThrow(attack(state, { choices: USE, overlay }));
    const [targetDamage, protectorDamage] = dmgSteps(r.steps);
    expect(targetDamage?.preMitigation).toBe(0);
    expect(protectorDamage?.preMitigation).toBe(7);
    expect(protectorDamage?.final).toBe(7);
    expect(r.reactionSpentBy).toEqual([{ combatantId: "C", name: "intercede" }]);
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(20);
    expect(applied.combatants.C!.current.hp).toBe(13);
  });

  test("NEGATIVE — Decline: the Bondmate takes the hit in full, the carrier is untouched, no reaction spent", () => {
    const state = scene();
    const r = resolvedOrThrow(attack(state, { choices: DECLINE, overlay }));
    expect(dmgSteps(r.steps)).toHaveLength(1);
    expect(dmgSteps(r.steps)[0]!.final).toBe(7);
    expect(r.reactionSpentBy).toBeUndefined();
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.B!.current.hp).toBe(13);
    expect(applied.combatants.C!.current.hp).toBe(20);
  });

  test("NEGATIVE — 1/round: the carrier already spent 'intercede' this round ⇒ no offer at all (a recorded 'use' is never consulted)", () => {
    const base = scene();
    const state: EncounterState = { ...base, activation: { ...base.activation, reactionUses: { C: { intercede: 1 } } } };
    const r = resolvedOrThrow(attack(state, { choices: USE, overlay }));
    expect(dmgSteps(r.steps)).toHaveLength(1);
    expect(dmgSteps(r.steps)[0]!.final).toBe(7);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("NEGATIVE — trigger gate 'adjacent your BONDMATE': the carrier two cells away ⇒ no offer at all", () => {
    const r = resolvedOrThrow(attack(scene({ cPos: squareCell(2, 0) }), { choices: USE, overlay }));
    expect(dmgSteps(r.steps)).toHaveLength(1);
    expect(dmgSteps(r.steps)[0]!.final).toBe(7);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("NEGATIVE — trigger gate 'a source within your line of sight': sight-blocking terrain between the carrier and the attacker ⇒ no offer at all", () => {
    const open = scene();
    // A wall on (3,0) blocks the sightline A(5,0) → C(1,0); B(0,0) is still adjacent to C.
    const state = unwrap(applyEncounter(open, { type: "set_terrain", actorId: "gm", cell: squareCell(3, 0), terrain: customTerrainCell({ blocksSight: true }) })).state;
    const r = resolvedOrThrow(attack(state, { choices: USE, overlay }));
    expect(dmgSteps(r.steps)).toHaveLength(1);
    expect(dmgSteps(r.steps)[0]!.final).toBe(7);
    expect(r.reactionSpentBy).toBeUndefined();
  });

  test("NEGATIVE — the talent id alone grants nothing: rank 2 held but NO Bondmate designated ⇒ no offer (the status is the carrier, the talent is inert)", () => {
    const r = attack(scene({ cStatuses: [] }), { choices: { "brace:B": "decline" }, interactive: true, overlay });
    expect(r.kind).toBe("resolved"); // no halt — nothing to offer
    const resolved = resolvedOrThrow(r);
    expect(dmgSteps(resolved.steps)).toHaveLength(1);
    expect(dmgSteps(resolved.steps)[0]!.final).toBe(7);
    expect(resolved.reactionSpentBy).toBeUndefined();
  });

  test("NEGATIVE — rank gate: a protector carrying Bondmate with only t_bonded:1 gets no offer (Intercede is rank 2, Core p.90); the Bondmate takes the hit in full", () => {
    const state = scene({ cTalents: ["t_bonded:1"] });
    expect(verifyEntryCarrier({ state, combatantId: "C", entryId: ENTITY_ID })).toMatchObject({ ok: false });
    const r = attack(state, { choices: { "brace:B": "decline" }, interactive: true, overlay });
    expect(r.kind).toBe("resolved"); // no halt: nothing to offer
    const resolved = resolvedOrThrow(r);
    expect(dmgSteps(resolved.steps)).toHaveLength(1);
    expect(dmgSteps(resolved.steps)[0]!.final).toBe(7);
    expect(resolved.reactionSpentBy).toBeUndefined();
  });

  test("the Bondmate clause carries the rank gate: has_effect_id(self, t_bonded:2)", () => {
    expect(bondmate.effects[0]).toMatchObject({ condition: { op: "has_effect_id", who: "self", id: ENTITY_ID } });
  });

  test("ruling 5 — GM damage names no source, so it offers no Intercede: it lands on B in full, C is untouched and spends nothing (the sourced non-attack emitters are `bonded.2.non-attack.test.ts`)", () => {
    const state = scene();
    const plan = refereeGmDamage(state, { type: "request_gm_damage", target: "B", amount: 3, damageType: "kinetic" }, { actorId: "gm", dice: scriptedDiceSource([]), overlay });
    if (plan.rejection) throw new Error(`gm damage rejected: ${plan.rejection.message}`);
    expect(plan.finalState.combatants.B!.current.hp).toBe(state.combatants.B!.current.hp - 3);
    expect(plan.finalState.combatants.C!.current.hp).toBe(state.combatants.C!.current.hp);
    expect(plan.finalState.activation.reactionSlot?.C).toBeUndefined();
  });
});
