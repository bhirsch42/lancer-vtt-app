/**
 * The granted-action Recharge gate (`npc-features-fielded-roster` Phase 3.1, RAW Core p.281) —
 * proven through a REAL room, a REAL Cataphract spawned off the purchased v3 fixture, and a
 * test-local `kind:"action"` overlay clause keyed on the real feature id
 * (`npcf_impale_cataphract`), so the activation this test drives is genuinely resolvable rather
 * than the advisory "GM adjudicates" row `resolveActivate` would otherwise throw on.
 *
 * `npcf_impale_cataphract` (System, `tg_recharge` 6, Full) is the real Cataphract base feature
 * this closes the loop on. No authored production clause exists for it yet (that's Phase 6's
 * job) — this test's overlay entry is deliberately minimal (`effect: []`) because the gate under
 * test is the Recharge discharge/legality machinery around `resolveActivate`, not Impale's own
 * move-and-grapple body.
 *
 * Proves: (1) a first activation succeeds and discharges the action; (2) a second activation in
 * the same "turn" (no turn boundary at all, even) is REJECTED with the same wording
 * `checkWeaponRecharge` uses; (3) at the combatant's next `activate_unit` (RAW start-of-turn),
 * ONE scripted d6 of 6 clears it and a scripted 1 does not — the SAME single-draw Recharge tick a
 * discharged weapon rides (`recharge.ts`); (4) a mech's ordinary Loading/Limited gates are
 * untouched (control) — this gate reads only the frozen record's `recharge` and the ledger's `discharged`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { findAffordance, grantedAffordanceKeys, emptyEncounter, freshActivation, type Combatant } from "@lancer-vtt/domain";
import { SEED_OVERLAY, loadOverlay, scriptedDiceSource, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket recording every decoded message (mirrors the ownership-wall test). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const FIXTURES = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures");
const V3_LCP = join(FIXTURES, "lancer-npc-data-v3.lcp");
const IMPALE_ID = "npcf_impale_cataphract";
const IMPALE_ACTION = `${IMPALE_ID}:0`;

/** A test-local overlay entry giving Impale a resolvable (but deliberately inert) action body — the same "one `kind:"action"` clause" shape `economy.test.ts`'s `PROTOCOL_OVERLAY` uses. */
const OVERLAY_WITH_IMPALE = { ...SEED_OVERLAY, ...loadOverlay([{ id: IMPALE_ID, effects: [{ kind: "action", activation: "full", effect: [] }] }]) };

/** Spawn the REAL Cataphract off the purchased v3 fixture at tier 1 — `npcf_impale_cataphract` is a BASE feature, so no `optionalFeatureIds` needed. */
function spawnRealCataphract(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cataphractClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cataphractClass) throw new Error("npcc_cataphract not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: cataphractClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_cataphract: ${r.error}`);
  return r.value;
}

describe("granted-action Recharge gate — a real Cataphract's Impale, through a real room", () => {
  test("non-vacuity: the real fixture's Impale is a Full System with tg_recharge 6, and freezes onto its affordance record", () => {
    const cataphract = spawnRealCataphract("boss-1");
    expect(grantedAffordanceKeys(cataphract.base.affordances)).toContain(IMPALE_ACTION);
    // The Recharge target rides the frozen record itself — `base.actionRecharge` was deleted in
    // `affordance-table` Phase 3.1 (`decisions/0176`); the target and the key it is keyed by are
    // one object, so they cannot disagree.
    expect(findAffordance(cataphract.base.affordances, IMPALE_ACTION)?.recharge).toBe(6);
    expect(cataphract.current.affordanceState).toBeUndefined();
  });

  test("first activation succeeds and discharges Impale; a second activation is REJECTED with the checkWeaponRecharge-style wording", () => {
    const cataphract = spawnRealCataphract("boss-1");
    const room = new EncounterRoom({
      encounterId: "recharge-gate-demo",
      initial: emptyEncounter("recharge-gate-demo", "recharge-gate-demo"),
      dice: scriptedDiceSource([]), // Impale's own body draws no dice (empty test-local effect)
      overlay: OVERLAY_WITH_IMPALE,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: cataphract } });

    // First activation: not rejected, and the action is now discharged.
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: cataphract.id, action: IMPALE_ACTION } });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.combatants[cataphract.id]!.current.affordanceState).toEqual({ [IMPALE_ACTION]: { discharged: true } });

    // Second activation, no turn boundary crossed: REJECTED before any dice, state unchanged.
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: cataphract.id, action: IMPALE_ACTION } });
    const rej = gm.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("discharged (Recharge 6+)");
    // Still discharged — exactly once, not double-marked or cleared by the rejected attempt.
    expect(room.state.combatants[cataphract.id]!.current.affordanceState).toEqual({ [IMPALE_ACTION]: { discharged: true } });
  });

  test("at the next NPC turn start, a scripted 6 clears the discharge (the SAME single d6 a weapon's own Recharge rides)", () => {
    const cataphract = spawnRealCataphract("boss-1");
    const room = new EncounterRoom({
      encounterId: "recharge-gate-demo",
      initial: emptyEncounter("recharge-gate-demo", "recharge-gate-demo"),
      // ONE scripted draw total: Impale's own activation (empty effect, draws nothing) +
      // the start-of-turn Recharge roll (the only other dice consumer in this flow, since a
      // freshly-spawned Cataphract carries no save-ends/meltdown state for the OTHER
      // `activate_unit` hooks to draw for).
      dice: scriptedDiceSource([6]),
      overlay: OVERLAY_WITH_IMPALE,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: cataphract } });
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: cataphract.id, action: IMPALE_ACTION } });
    expect(room.state.combatants[cataphract.id]!.current.affordanceState).toEqual({ [IMPALE_ACTION]: { discharged: true } });

    // Flip to the npc side (the CLI's `set-activation --side npc` wire sibling — see
    // `npcFeatureCarrierVector.integration.test.ts`'s worked note), then the real driver:
    // `activate_unit` composes `refereeCommand`'s start-of-turn hook chain, which includes the
    // Recharge tick.
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: cataphract.id } });

    // Sparse-absent: clearing the last flag drops the table (`affordance-table` Phase 3.1).
    expect(room.state.combatants[cataphract.id]!.current.affordanceState).toBeUndefined();
    // Cleared: the action is legal again with no further roll needed.
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: cataphract.id, action: IMPALE_ACTION } });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
  });

  test("at the next NPC turn start, a scripted 1 does NOT clear the discharge", () => {
    const cataphract = spawnRealCataphract("boss-1");
    const room = new EncounterRoom({
      encounterId: "recharge-gate-demo",
      initial: emptyEncounter("recharge-gate-demo", "recharge-gate-demo"),
      dice: scriptedDiceSource([1]),
      overlay: OVERLAY_WITH_IMPALE,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: cataphract } });
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: cataphract.id, action: IMPALE_ACTION } });

    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: cataphract.id } });

    expect(room.state.combatants[cataphract.id]!.current.affordanceState).toEqual({ [IMPALE_ACTION]: { discharged: true } });
  });

  // The control ("a mech's Loading/Limited gates are unaffected by this gate") is proven at the
  // rules tier instead of here — `economy.test.ts`'s "checkGrantedActionLegality — the
  // granted-action Recharge gate" describe block has both the direct control (a discharged key
  // with no frozen `recharge` target is untouched) and an explicit statement that Loading/Limited
  // are a wholly separate wall (`checkLoaded`/`checkLimited`, weapon-keyed) this function never
  // reads. A real-room Loading-weapon attack adds geometry/footprint setup that tests nothing
  // this gate touches.
});
