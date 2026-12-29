/**
 * Entry test — `mw_veil_rifle` (Dusk Wing LL1, Main Rifle, Line 10, 1d3+1 Energy, Accurate): "This
 * weapon does not attack allied characters caught in its area of effect; instead, it shrouds them in
 * a field of coruscating energy that throws off targeting systems, giving them soft cover until the
 * end of their next turn."
 *
 * The weapon is frozen off the real compendium entry and fired through `refereeIntent`. A Line from
 * the wielder catches an ENEMY and, further along, an ALLY; OFFLINE_ALLY is off the Line. The
 * discriminating case: the ALLY gets no attack roll and loses no HP, while the ENEMY in the same Line
 * is attacked and hit.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, squareCell, weaponInstanceKey, type EncounterCommand, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import type { GenericResolutionIntent, OverlayEntry, RawWeapon, RefereePlan } from "@lancer-vtt/rules";
import { freezeWeaponProfile, refereeIntent, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_veil_rifle";
const VEIL_RIFLE = freezeWeaponProfile(loadCoreCompendium().getById("weapon", ENTITY_ID) as RawWeapon, ENTITY_ID, "0:0");

const withEntry: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID) };

/** A fires along the Line toward ENEMY (adjacent); ALLY stands further along the same Line; OFFLINE_ALLY is off it. A's turn is open. */
function setup(): EncounterState {
  const s = arena(
    combatant("A", { weapons: [VEIL_RIFLE], pos: squareCell(5, 5), allegiance: "pc", attackBonus: 2 }),
    combatant("ENEMY", { pos: squareCell(5, 6), allegiance: "npc", evasion: 5 }),
    combatant("ALLY", { pos: squareCell(5, 7), allegiance: "pc", evasion: 5 }),
    combatant("OFFLINE_ALLY", { pos: squareCell(20, 20), allegiance: "pc", evasion: 5 }),
  );
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

/** Dice: the shared pool's base and crit-extension d3s, then one d20 per attacked character in id order, then Accurate's d6s. */
function fire(state: EncounterState, overlay: Record<string, OverlayEntry>, dice: number[]): RefereePlan {
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "ENEMY" }, weapon: weaponInstanceKey(VEIL_RIFLE), accuracy: 0, choices: { "brace:ALLY": "decline" } };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] });
}

const stepsOf = (c: EncounterCommand): ResolvedStep[] => (c.type === "apply_resolved" ? c.steps : c.type === "batch" ? c.commands.flatMap(stepsOf) : []);
const toHitTargets = (plan: RefereePlan): string[] => plan.entries.flatMap((e) => stepsOf(e.command)).flatMap((st) => (st.op === "to_hit" ? [st.target] : []));
const softCover = (s: EncounterState, id: string) => s.combatants[id]!.statuses.find((x) => x.name === "Soft Cover");

describe("mw_veil_rifle — allies caught in the Line aren't attacked; each gets Soft Cover instead", () => {
  test("the shipped entry is the weapon-own sparesAllies facet granting Soft Cover until the end of the ally's next turn", () => {
    expect(loadEntry(ENTITY_ID)).toEqual({
      id: ENTITY_ID,
      effects: [{ kind: "modifier", mod: { sparesAllies: { effect: [{ op: "add_status", status: "Soft Cover", target: "target", until: { kind: "turn", edge: "end", who: "target" } }] } } }],
    });
    expect(VEIL_RIFLE.range).toEqual([{ kind: "line", val: 10 }]);
    expect(verifyEntryCarrier({ state: setup(), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "weapon" });
  });

  test("the ENEMY is attacked and hit; the ALLY in the same Line gets no attack roll, loses no HP, and gains Soft Cover; OFFLINE_ALLY gets nothing", () => {
    const plan = fire(setup(), withEntry, [2, 3, 15, 1]);
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    const after = plan.finalState;
    expect(toHitTargets(plan)).toEqual(["ENEMY"]);
    expect(after.combatants.ENEMY!.current.hp).toBeLessThan(20);
    expect(after.combatants.ALLY!.current.hp).toBe(20);
    expect(softCover(after, "ALLY")).toMatchObject({ source: "A", expiry: { kind: "turn", edge: "end", who: "target" } });
    expect(softCover(after, "ENEMY")).toBeUndefined();
    expect(softCover(after, "OFFLINE_ALLY")).toBeUndefined();
  });

  test("control: without the entry, the same Line attacks the ALLY too and grants no Soft Cover", () => {
    const plan = fire(setup(), SEED_OVERLAY, [2, 3, 15, 1, 15, 1]);
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    expect(toHitTargets(plan)).toEqual(["ALLY", "ENEMY"]);
    expect(plan.finalState.combatants.ALLY!.current.hp).toBeLessThan(20);
    expect(softCover(plan.finalState, "ALLY")).toBeUndefined();
  });
});
