/**
 * Engaged re-syncs when a hostile leaves the board without anyone moving (session-stable 1.6,
 * rehearsal 2026-10-10 finding 4): killing the only adjacent hostile, or the GM removing it, clears
 * the survivor's Engaged. Before the fix only a move re-ran the engagement sweep, so the attacker
 * kept a stale Engaged (+1 Difficulty on its next ranged attack) until somebody moved.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, hasStatus, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { SEED_OVERLAY } from "./effects";
import { refereeCommand } from "./referee/refereeCommand";
import { refereeGmDamage } from "./referee/refereeGmDamage";
import { ENGAGED_STATUS } from "./spatialRecompute";

function unit(id: string, over: { kind?: Combatant["kind"]; allegiance?: "pc" | "npc"; hp?: number; destructionOutcome?: "corpse" } = {}): Combatant {
  const hp = over.hp ?? 10;
  return {
    id,
    kind: over.kind ?? "mech",
    name: id,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, attackBonus: 0,
      maxStructure: 1, maxStress: 1, sensors: 10, weapons: [], allegiance: over.allegiance ?? "pc",
      ...(over.destructionOutcome ? { destructionOutcome: over.destructionOutcome } : {}),
    },
    current: { hp, heat: 0, structure: 1, stress: 1 },
    statuses: [{ name: ENGAGED_STATUS, expiry: { kind: "until_removed" } }],
  };
}

/** `a` and `b` adjacent at (0,0)/(1,0), both already carrying Engaged. */
function arena(a: Combatant, b: Combatant): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of [a, b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: a.id, to: squareCell(0, 0) })).state;
  return unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: b.id, to: squareCell(1, 0) })).state;
}

const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay: SEED_OVERLAY };
const engaged = (s: EncounterState, id: string) => hasStatus(s.combatants[id]!.statuses, ENGAGED_STATUS);

describe("Engaged re-syncs when the only adjacent hostile leaves the board", () => {
  test("a kill that wrecks the hostile clears the survivor's Engaged", () => {
    const plan = refereeGmDamage(arena(unit("pc"), unit("npc", { kind: "npc", allegiance: "npc", hp: 1 })), { type: "request_gm_damage", target: "npc", amount: 5, damageType: "kinetic" }, ctx);
    expect(plan.rejection).toBeUndefined();
    expect(hasStatus(plan.finalState.combatants.npc!.statuses, "Destroyed")).toBe(true);
    expect(engaged(plan.finalState, "pc")).toBe(false);
  });

  test("a corpse left in place engages no one", () => {
    const plan = refereeGmDamage(arena(unit("pc"), unit("npc", { kind: "npc", allegiance: "npc", hp: 1, destructionOutcome: "corpse" })), { type: "request_gm_damage", target: "npc", amount: 5, damageType: "kinetic" }, ctx);
    expect(plan.finalState.combatants.npc!.pos).not.toBeNull();
    expect(engaged(plan.finalState, "pc")).toBe(false);
  });

  test("the GM removing the hostile clears the survivor's Engaged", () => {
    const plan = refereeCommand(arena(unit("pc"), unit("npc", { kind: "npc", allegiance: "npc" })), { type: "remove_combatant", actorId: "gm", combatantId: "npc" }, ctx);
    expect(plan.rejection).toBeUndefined();
    expect(engaged(plan.finalState, "pc")).toBe(false);
  });

  test("a second hostile still adjacent keeps Engaged", () => {
    let s = arena(unit("pc"), unit("npc", { kind: "npc", allegiance: "npc", hp: 1 }));
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: unit("npc2", { kind: "npc", allegiance: "npc" }) })).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "npc2", to: squareCell(0, 1) })).state;
    const plan = refereeGmDamage(s, { type: "request_gm_damage", target: "npc", amount: 5, damageType: "kinetic" }, ctx);
    expect(engaged(plan.finalState, "pc")).toBe(true);
  });
});
