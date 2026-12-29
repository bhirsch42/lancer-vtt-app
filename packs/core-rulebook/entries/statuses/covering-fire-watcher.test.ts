/**
 * Entry test — "Covering Fire Watcher" (status marker, engine-internal, `covering-fire-reaction-
 * completion` Phase 2 — the self-clear half of `t_heavy_gunner:1`'s Covering Fire, "...and it
 * immediately ends if your target damages you"). See the entry module's doc comment (and git at `4a83ea50`) for the full
 * design record (why a SEPARATE caster-sourced marker rather than a clause hung directly on
 * "Covering Fire Mark", the source-scoping rationale, and the per-handler `carrierSource`
 * threading this clause depends on).
 *
 * **Real gather-path reachability (the load-bearing proof, no `pilotEffectIds`/fixture
 * injection anywhere):** this entry's `on_damage_taken` clause is reached via a REAL attack
 * resolution (`resolve()`) — the marked mover actually attacks and hits the caster, which
 * drives `resolveSingleTarget`'s own reaction-interception window (`reactionRegistry.ts`'s
 * `gatherReaction` → `compileAutomaticOutcome`), the SAME unmodified path every other
 * automatic `on_damage_taken` consequence (Argonaut Shield's split) already rides. No status
 * handler is constructed or invoked directly — combatants simply CARRY the shipped statuses
 * (mirroring "Covering Fire Mark"'s own entry test, which carries its marker directly rather than
 * deriving it from a cast) and a genuine `resolve()` attack composes the rest.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, type Combatant, type DamageStep, type EncounterState, type StatusRemoveStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena as arenaHelper, combatant, resolvedOrThrow, loadEntry } from "../_helpers/test-helpers";

/** `arena()` + activate the ATTACKER's turn — `gatherReaction`'s interception window only
 * consults during **sequenced combat** (`ctx.state.activation.turn.phase === "acting"`,
 * `reactionRegistry.ts`'s own doc), mirroring `talents/heavy-gunner.1.test.ts`'s own
 * `activatedArena` helper. */
function arena(cs: Combatant[], attackerId: string): EncounterState {
  const s = arenaHelper(...cs);
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: attackerId })).state;
}

const ENTITY_ID = "Covering Fire Watcher";
const MARK_ID = "Covering Fire Mark";

const WEAPON: WeaponProfile = {
  id: "mw_test_rifle",
  name: "Test Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** `attacker` (the marked mover) attacks `defender` (the caster/watcher-carrier) for real. d20=15 + attackBonus 2 = 17 >= evasion 8 — a clean hit, not a crit. */
function attackFrom(attackerId: string, defenderId: string): RequestAttack {
  return { type: "request_attack", attacker: attackerId, target: { kind: "unit", id: defenderId }, weapon: WEAPON.id, accuracy: 0 };
}

/** d20 + damage die, with a couple of buffer draws (mirrors `tg_inaccurate`'s own entry test). Fresh per call — a scripted source is a consumed queue, never shared across resolutions. */
function hitDice() {
  return diceInputSource(scriptedDiceSource([15, 4, 3, 3]));
}

describe('entry test: "Covering Fire Watcher" — the source-scoped self-clear on the caster\'s on_damage_taken', () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the single non-optional on_damage_taken self-clear clause", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "damage",
          condition: { op: "has_status", who: "attacker", status: "Covering Fire Mark", source: "carrier" },
          effect: [
            { op: "remove_status_from_source", status: "Covering Fire Mark" },
            { op: "remove_status_from_source", status: "Covering Fire Watcher" },
          ],
        },
      ],
    });
  });

  test("reachable off a REAL attack (no injection): the marked mover damaging the caster clears BOTH the Mark and the Watcher", () => {
    const caster = combatant("A", { weapons: [WEAPON], statuses: [{ name: ENTITY_ID, expiry: { kind: "until_removed" }, source: "A" }] });
    const mover = combatant("B", { weapons: [WEAPON], statuses: [{ name: MARK_ID, expiry: { kind: "until_removed" }, source: "A" }] });
    const state = arena([caster, mover], "B");
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

    // B (the marked mover) attacks A (the caster) — a genuine hit landing damage on A.
    const r = resolvedOrThrow(resolve({ state, intent: attackFrom("B", "A"), input: hitDice(), effects: { overlay } }));

    const dmg = r.steps.find((s): s is DamageStep => s.op === "damage");
    if (!dmg) throw new Error("expected the attack to actually deal damage");
    const removed = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removed.map((s) => ({ target: s.target, status: s.status })).sort((x, y) => x.status.localeCompare(y.status))).toEqual([
      { target: "B", status: MARK_ID },
      { target: "A", status: ENTITY_ID },
    ].sort((x, y) => x.status.localeCompare(y.status)));
  });

  test("control: the marked mover's mark is sourced from a DIFFERENT caster — the Watcher does NOT fire (the source-scoping proof)", () => {
    const caster = combatant("A", { weapons: [WEAPON], statuses: [{ name: ENTITY_ID, expiry: { kind: "until_removed" }, source: "A" }] });
    // B carries a REAL "Covering Fire Mark" — but sourced from "OTHER", not "A".
    const mover = combatant("B", { weapons: [WEAPON], statuses: [{ name: MARK_ID, expiry: { kind: "until_removed" }, source: "OTHER" }] });
    const state = arena([caster, mover], "B");
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

    const r = resolvedOrThrow(resolve({ state, intent: attackFrom("B", "A"), input: hitDice(), effects: { overlay } }));
    const removed = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removed).toEqual([]); // neither the (unrelated) mark nor the watcher clears.
  });

  test("control: the attacker carries no mark at all — the Watcher does not fire", () => {
    const caster = combatant("A", { weapons: [WEAPON], statuses: [{ name: ENTITY_ID, expiry: { kind: "until_removed" }, source: "A" }] });
    const mover = combatant("B", { weapons: [WEAPON], statuses: [] });
    const state = arena([caster, mover], "B");
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

    const r = resolvedOrThrow(resolve({ state, intent: attackFrom("B", "A"), input: hitDice(), effects: { overlay } }));
    const removed = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removed).toEqual([]);
  });

  test("control: the SAME arena/attack, but WITHOUT the shipped entry in the overlay, clears nothing (not free-floating engine behavior)", () => {
    const caster = combatant("A", { weapons: [WEAPON], statuses: [{ name: ENTITY_ID, expiry: { kind: "until_removed" }, source: "A" }] });
    const mover = combatant("B", { weapons: [WEAPON], statuses: [{ name: MARK_ID, expiry: { kind: "until_removed" }, source: "A" }] });
    const state = arena([caster, mover], "B");

    const r = resolvedOrThrow(resolve({ state, intent: attackFrom("B", "A"), input: hitDice(), effects: { overlay: SEED_OVERLAY } }));
    const removed = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removed).toEqual([]);
  });
});
