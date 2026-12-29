/**
 * Action-economy tests: the pure cost + budget-gate rules the room enforces.
 * `intentCost` maps an intent to its action-point / reaction cost;
 * `checkBudget` is the verdict the room reads to reject an out-of-turn / over-budget
 * resolution intent before any dice are drawn.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  emptyEncounter,
  applyEncounter,
  hexCell,
  squareCell,
  ACTIONS_PER_TURN,
  freeActionUseKey,
  grantedAffordance,
  effectAffordance,
  type Affordance,
  type EarmarkVerb,
  type Cell,
  type Combatant,
  type EncounterState,
  type PilotData,
  type WeaponProfile,
  customTerrainCell,
  destroyedItemResourceKey,
} from "@lancer-vtt/domain";
import type { EncounterIntent } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import {
  intentCost,
  checkBudget,
  checkAttackRange,
  checkAttackLoS,
  checkAttackCellLoS,
  checkAttackCellRange,
  checkTechRange,
  checkOverwatchRange,
  checkWeaponRecharge,
  checkLoaded,
  checkLimited,
  checkOrdnanceWindow,
  checkOrdnance,
  checkOrdnanceEngagement,
  checkActorStatusLegality,
  checkReactionStatusLegality,
  checkJammedBenefitLegality,
  checkActionAvailable,
  checkAttackWeapon,
  checkSuperheavySkirmish,
  matchesEarmarkedVerb,
} from "./economy";
import { overwatchWeaponThreats } from "./overwatchReach";
import { SEED_OVERLAY } from "./effects/seed";
import { spawnMech } from "./spawn";
import { CORE_ACTION_CATALOG } from "./coreActionCatalog";
import { CORE_ACTION_COST, INTENT_PRICING } from "./economy/cost";

function mech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1},
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** An NPC fixture (the enemy side) — for a round-boundary test that needs BOTH sides represented. */
function npc(id: string): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { allegiance: "npc", maxHp: 8, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1},
    current: { hp: 8, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** An on-foot pilot fixture — Biological, no heat track. */
function pilot(id: string): Combatant {
  return {
    id,
    kind: "pilot",
    name: id,
    base: { allegiance: "pc", maxHp: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 0.5},
    current: { hp: 6, heat: 0 },
    statuses: [],
    pos: null,
  };
}

/** A state carrying just the given pilot combatant, `intentCost`/`actionIdForIntent`'s `state`-lookup fixture. */
function pilotState(id: string): EncounterState {
  return unwrap(applyEncounter(emptyEncounter("e", "e"), { type: "add_combatant", actorId: "gm", combatant: pilot(id) })).state;
}

/**
 * An encounter with `ids` deployed; if `active` is given, that unit is activated (its turn
 * started — the RAW play path), binding the budget to it. All ids are mechs (PC side), so
 * activating any is legal at round open. Omit `active` for the setup phase (no turn sequenced,
 * `turnBudget.actor === null`).
 */
function arena(ids: string[], active?: string): EncounterState {
  let s = emptyEncounter("e", "e");
  for (const id of ids) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech(id) })).state;
  }
  if (active !== undefined) {
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: active })).state;
  }
  return s;
}

const attack = (attacker: string, target: string): EncounterIntent => ({
  type: "request_attack",
  attacker,
  target: { kind: "unit", id: target },
  accuracy: 0,
});

const forceAttack = (attacker: string, target: string): EncounterIntent => ({
  type: "gm_force",
  intent: { type: "request_attack", attacker, target: { kind: "unit", id: target }, accuracy: 0 },
});

describe("intentCost (A5)", () => {
  test("an attack is a Quick action (1 point, not a reaction)", () => {
    const c = intentCost(attack("a", "b"));
    expect(c).toEqual({ actor: "a", points: 1, reaction: false, label: "quick (attack)" });
  });

  test("an activation with no matching overlay action costs nothing (the resolver rejects it)", () => {
    const c = intentCost({ type: "request_activate", actor: "a", action: "nonexistent" });
    expect(c.points).toBe(0);
    expect(c.reaction).toBe(false);
  });

  test("a gm_force attack costs what the attack it wraps costs (decisions/0209)", () => {
    const c = intentCost(forceAttack("a", "b"));
    expect(c).toEqual({ actor: "a", points: 1, reaction: false, label: "quick (attack)" });
  });

  test("an Overwatch reaction attack carries reactionId: 'overwatch' (reaction-refresh-cadence)", () => {
    const c = intentCost({ type: "request_attack", attacker: "a", target: { kind: "unit", id: "b" }, accuracy: 0, reaction: true });
    expect(c).toEqual({ actor: "a", points: 0, reaction: true, reactionId: "overwatch", label: "reaction (overwatch)" });
  });

  test("a Stabilize is a Full action (2 points, project mech-stabilize)", () => {
    const c = intentCost({ type: "request_stabilize", actor: "a", primary: "cool" });
    expect(c).toEqual({ actor: "a", points: 2, reaction: false, label: "full (stabilize)" });
  });

  test("a Full Tech pick (the opener) is a Full action (2 points, project tech-action-menu; sequential per-pick, decisions/0099)", () => {
    const c = intentCost({ type: "request_full_tech", actor: "a", option: "invade", target: "b", accuracy: 0 });
    expect(c).toEqual({ actor: "a", points: 2, reaction: false, label: "full (full tech)" });
  });

  test("a Disengage is a Full action (2 points, project movement-engagement)", () => {
    const c = intentCost({ type: "request_disengage", actor: "a" });
    expect(c).toEqual({ actor: "a", points: 2, reaction: false, label: "full (disengage)" });
  });

  test("a Shut Down is a Quick action (1 point, project shutdown-bootup-selfdestruct)", () => {
    const c = intentCost({ type: "request_shutdown", actor: "a" });
    expect(c).toEqual({ actor: "a", points: 1, reaction: false, label: "quick (shut down)" });
  });

  test("a Boot Up is a Full action (2 points, project shutdown-bootup-selfdestruct)", () => {
    const c = intentCost({ type: "request_boot_up", actor: "a" });
    expect(c).toEqual({ actor: "a", points: 2, reaction: false, label: "full (boot up)" });
  });

  test("Engage COMP/CON is a protocol (0 points, project ai-cascade-subsystem P3, R6)", () => {
    const c = intentCost({ type: "request_engage_compcon", actor: "a" });
    expect(c).toEqual({ actor: "a", points: 0, reaction: false, label: "protocol (engage compcon)", freeAction: true });
  });

  test("a Self-Destruct is a Quick action (1 point, project shutdown-bootup-selfdestruct Phase 3)", () => {
    const c = intentCost({ type: "request_self_destruct", actor: "a", countdown: 1 });
    expect(c).toEqual({ actor: "a", points: 1, reaction: false, label: "quick (self-destruct)" });
  });

  test("a Reload is a Quick action (1 point, project pilots-on-foot-combat Phase 5.1)", () => {
    const c = intentCost({ type: "request_reload", actor: "a" });
    expect(c).toEqual({ actor: "a", points: 1, reaction: false, label: "quick (reload)" });
  });

  // ── deploy/detect/disarm are all Quick actions ──
  test("a Deploy Drone is a Quick action (1 point)", () => {
    const c = intentCost({ type: "request_deploy_drone", actor: "a", mintedId: "d1", name: "Drone", at: { grid: "hex", q: 0, r: 0, s: 0 } });
    expect(c).toEqual({ actor: "a", points: 1, reaction: false, label: "quick (deploy drone)" });
  });

  test("a Deploy Mine is a Quick action (1 point)", () => {
    const c = intentCost({
      type: "request_deploy_mine",
      actor: "a",
      mintedId: "m1",
      name: "Mine",
      at: { grid: "hex", q: 0, r: 0, s: 0 },
      burstRadius: 1,
      damage: 5,
      damageType: "kinetic",
    });
    expect(c).toEqual({ actor: "a", points: 1, reaction: false, label: "quick (deploy mine)" });
  });

  test("a Detect Mine is a Quick action (1 point)", () => {
    const c = intentCost({ type: "request_detect_mine", actor: "a" });
    expect(c).toEqual({ actor: "a", points: 1, reaction: false, label: "quick (detect mine)" });
  });

  test("a Disarm Mine is a Quick action (1 point)", () => {
    const c = intentCost({ type: "request_disarm_mine", actor: "a", target: "m1" });
    expect(c).toEqual({ actor: "a", points: 1, reaction: false, label: "quick (disarm mine)" });
  });

  // ── a pilot's weapon attack IS Fight — Full, not Quick ──
  test("a pilot-kind attacker's weapon attack is a FULL action (2 points) — Fight, RAW p.75, not Skirmish", () => {
    const c = intentCost(attack("p", "b"), undefined, pilotState("p"));
    expect(c).toEqual({ actor: "p", points: 2, reaction: false, label: "full (fight)" });
  });
  test("a pilot-kind gm_force attack is also Full (2 points) — the wrapper prices the wrapped attack", () => {
    const c = intentCost(forceAttack("p", "b"), undefined, pilotState("p"));
    expect(c).toEqual({ actor: "p", points: 2, reaction: false, label: "full (fight)" });
  });
  test("omitting `state` degrades to the mech-default Quick cost — never a crash", () => {
    const c = intentCost(attack("p", "b")); // no state supplied
    expect(c).toEqual({ actor: "p", points: 1, reaction: false, label: "quick (attack)" });
  });
  test("a mech-kind attacker is unaffected even when `state` IS supplied (only a pilot kind flips the cost)", () => {
    const s = arena(["a", "b"]);
    const c = intentCost(attack("a", "b"), undefined, s);
    expect(c).toEqual({ actor: "a", points: 1, reaction: false, label: "quick (attack)" });
  });
  test("a pilot's Overwatch reaction attack is STILL a reaction (0 points) — the reaction branch is checked before the kind branch", () => {
    const c = intentCost(
      { type: "request_attack", attacker: "p", target: { kind: "unit", id: "b" }, accuracy: 0, reaction: true },
      undefined,
      pilotState("p"),
    );
    expect(c).toEqual({ actor: "p", points: 0, reaction: true, reactionId: "overwatch", label: "reaction (overwatch)" });
  });

  // ── Sidearm makes Fight a QUICK action ──
  const SIDEARM_WEAPON: WeaponProfile = { id: "w1", name: "Sidearm", damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, sidearm: true };
  const PLAIN_WEAPON: WeaponProfile = { id: "w2", name: "Plain", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  function pilotWithWeaponsState(weapons: WeaponProfile[]): EncounterState {
    const c: Combatant = { ...pilot("p"), base: { ...pilot("p").base, weapons } };
    return unwrap(applyEncounter(emptyEncounter("e", "e"), { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }

  test("a Sidearm-tagged pilot weapon's Fight is a QUICK action (1 point), not Full", () => {
    const s = pilotWithWeaponsState([SIDEARM_WEAPON]);
    const c = intentCost({ type: "request_attack", attacker: "p", target: { kind: "unit", id: "b" }, weapon: "w1", accuracy: 0 }, undefined, s);
    expect(c).toEqual({ actor: "p", points: 1, reaction: false, label: "quick (fight — sidearm)" });
  });
  test("a Sidearm-tagged gm_force attack (GM override) is also QUICK (1 point)", () => {
    const s = pilotWithWeaponsState([SIDEARM_WEAPON]);
    const c = intentCost({ type: "gm_force", intent: { type: "request_attack", attacker: "p", target: { kind: "unit", id: "b" }, weapon: "w1", accuracy: 0 } }, undefined, s);
    expect(c).toEqual({ actor: "p", points: 1, reaction: false, label: "quick (fight — sidearm)" });
  });
  test("firing the pilot's PLAIN (non-Sidearm) weapon by name is still Full (2 points) — reads the SELECTED weapon, not just kind", () => {
    const s = pilotWithWeaponsState([SIDEARM_WEAPON, PLAIN_WEAPON]);
    const c = intentCost({ type: "request_attack", attacker: "p", target: { kind: "unit", id: "b" }, weapon: "w2", accuracy: 0 }, undefined, s);
    expect(c).toEqual({ actor: "p", points: 2, reaction: false, label: "full (fight)" });
  });
  test("omitting `weapon` falls back to the attacker's FIRST frozen weapon (selectWeapon's own fallback) — Sidearm first, cost 1", () => {
    const s = pilotWithWeaponsState([SIDEARM_WEAPON, PLAIN_WEAPON]);
    const c = intentCost({ type: "request_attack", attacker: "p", target: { kind: "unit", id: "b" }, accuracy: 0 }, undefined, s);
    expect(c).toEqual({ actor: "p", points: 1, reaction: false, label: "quick (fight — sidearm)" });
  });
  test("naming a weapon System Trauma destroyed is priced as a plain Full Fight, never a throw (the room's checkAttackWeapon rejects it after pricing)", () => {
    const c0: Combatant = { ...pilot("p"), base: { ...pilot("p").base, weapons: [PLAIN_WEAPON, SIDEARM_WEAPON] } };
    const c1: Combatant = { ...c0, current: { ...c0.current, resources: { ...c0.current.resources, [destroyedItemResourceKey("w2")]: 1 } } };
    const s = unwrap(applyEncounter(emptyEncounter("e", "e"), { type: "add_combatant", actorId: "gm", combatant: c1 })).state;
    const c = intentCost({ type: "request_attack", attacker: "p", target: { kind: "unit", id: "b" }, weapon: "w2", accuracy: 0 }, undefined, s);
    expect(c).toEqual({ actor: "p", points: 2, reaction: false, label: "full (fight)" });
  });
  test("a pilot with NO frozen weapons falls back to the synthetic FALLBACK_WEAPON, never Sidearm — still Full", () => {
    const s = pilotState("p"); // the plain fixture, no `base.weapons`
    const c = intentCost({ type: "request_attack", attacker: "p", target: { kind: "unit", id: "b" }, accuracy: 0 }, undefined, s);
    expect(c).toEqual({ actor: "p", points: 2, reaction: false, label: "full (fight)" });
  });
});

describe("checkBudget (A5)", () => {
  test("inert before the first turn is sequenced (actor === null) — setup resolves freely", () => {
    const s = arena(["a", "b"]); // no advance → turnBudget.actor null
    expect(checkBudget(s, intentCost(attack("a", "b")))).toEqual({ ok: true, value: undefined });
  });

  test("the active combatant's attack is allowed", () => {
    const s = arena(["a", "b"], "b"); // → b's turn
    expect(checkBudget(s, intentCost(attack("b", "a")))).toEqual({ ok: true, value: undefined });
  });

  test("an out-of-turn standard action is REJECTED", () => {
    const s = arena(["a", "b"], "b"); // → b's turn
    const v = checkBudget(s, intentCost(attack("a", "b"))); // a acts, but it's b's turn
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("out of turn");
  });

  test("an over-budget action is REJECTED (no points left)", () => {
    let s = arena(["a", "b"], "b"); // → b's turn, 2 points
    // Spend both points (two Quick actions' worth).
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 2 })).state;
    const v = checkBudget(s, intentCost(attack("b", "a")));
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("over budget");
  });

  test("a reaction is allowed out of turn (any combatant) while a reaction remains", () => {
    const s = arena(["a", "b"], "b"); // → b's turn
    // A synthetic reaction cost (Overwatch is a reaction in the room; here we model the cost).
    const reactionCost = { actor: "a", points: 0, reaction: true, label: "reaction" };
    expect(checkBudget(s, reactionCost)).toEqual({ ok: true, value: undefined });
  });

  test("a reaction is REJECTED once its global slot is spent this round", () => {
    let s = arena(["a", "b"], "b"); // → b's turn
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 0, reactionBy: "a" })).state;
    const reactionCost = { actor: "a", points: 0, reaction: true, label: "reaction" };
    const v = checkBudget(s, reactionCost);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no reaction available");
  });

  // ── the global slot refreshes at OWN-turn start, not end_round ──
  test("a reaction is allowed AGAIN mid-round once the reactor's OWN turn refreshes its slot (the RAW fix)", () => {
    let s = arena(["a", "b"], "b"); // → b's turn
    // a Overwatches on b's turn — a's slot is spent.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 0, reactionBy: "a" })).state;
    const reactionCost = { actor: "a", points: 0, reaction: true, label: "reaction" };
    expect(checkBudget(s, reactionCost).ok).toBe(false);
    // b ends its turn; a's OWN turn starts — a's slot refreshes immediately, mid-round.
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "b" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
    // a can react again right away — the exact legal sequence the old flat 1/round ledger rejected.
    expect(checkBudget(s, reactionCost)).toEqual({ ok: true, value: undefined });
  });

  test("the named-reaction cap REJECTS a second use after the slot reopens, until the reactor's own turn starts", () => {
    let s = arena(["a", "b", "c"], "b"); // → b's turn
    const owCost = { actor: "a", points: 0, reaction: true, reactionId: "overwatch", label: "reaction (overwatch)" };
    // a Overwatches once on b's turn (spends the slot + records the "overwatch" named use).
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 0, reactionBy: "a" })).state;
    // c's turn starts — a's slot reopens...
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "b" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "c" })).state;
    // ...but a second Overwatch is still rejected by the named cap (Core p.73).
    const v = checkBudget(s, owCost);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("overwatch");
      expect(v.error).toContain("already used");
    }
    // a's own turn starts — the named use refreshes.
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "c" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
    expect(checkBudget(s, owCost).ok).toBe(true);
  });
});

describe("checkAttackRange (range-enforcement Phase 1)", () => {
  // A weapon with explicit range bands; `primaryReach` collapses to the max Range/Threat (5).
  const rifle: WeaponProfile = {
    id: "rifle",
    name: "Rifle",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "range", val: 5 }, { kind: "blast", val: 2 }],
  };

  function gunner(id: string, pos: Combatant["pos"], weapons: WeaponProfile[] = [rifle]): Combatant {
    return {
      id,
      kind: "mech",
      name: id,
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos,
    };
  }

  /** A bare hex arena with two placed combatants (no reducer — the gate reads state directly). */
  function placed(a: Combatant, b: Combatant): EncounterState {
    const s = emptyEncounter("enc", "Arena", "2d-hex");
    return { ...s, combatants: { [a.id]: a, [b.id]: b }, order: [a.id, b.id] };
  }

  test("a target within the weapon's reach is ALLOWED", () => {
    const s = placed(gunner("a", hexCell(0, 0, 0)), gunner("b", hexCell(3, 0, -3)));
    expect(checkAttackRange({ state: s, attacker: "a", target: "b", weapon: "rifle" })).toEqual({ ok: true, value: undefined });
  });

  test("a target at exactly the max reach is ALLOWED (boundary)", () => {
    const s = placed(gunner("a", hexCell(0, 0, 0)), gunner("b", hexCell(5, 0, -5)));
    expect(checkAttackRange({ state: s, attacker: "a", target: "b", weapon: "rifle" }).ok).toBe(true);
  });

  test("a target beyond the weapon's reach is REJECTED", () => {
    const s = placed(gunner("a", hexCell(0, 0, 0)), gunner("b", hexCell(6, 0, -6)));
    const v = checkAttackRange({ state: s, attacker: "a", target: "b", weapon: "rifle" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("outside");
  });

  test("an unplaced target is REJECTED (can't measure range)", () => {
    const s = placed(gunner("a", hexCell(0, 0, 0)), gunner("b", null));
    const v = checkAttackRange({ state: s, attacker: "a", target: "b", weapon: "rifle" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not placed");
  });

  test("a weapon with no range data is NOT gated (the fallback strike — range unknown, not zero)", () => {
    // No weapons frozen ⇒ resolver uses the fallback 1d6 strike (reach 0). A far target still passes.
    const a = gunner("a", hexCell(0, 0, 0), []);
    const b = gunner("b", hexCell(9, 0, -9), []);
    const s = placed(a, b);
    expect(checkAttackRange({ state: s, attacker: "a", target: "b" })).toEqual({ ok: true, value: undefined });
  });

  test("range bands collapse to the max reach — the Blast 2 entry does not shrink the wall", () => {
    // Reach is 5 (the Range band), not 2 (the Blast band): a target at 5 is in, at 6 is out.
    const inRange = placed(gunner("a", hexCell(0, 0, 0)), gunner("b", hexCell(5, 0, -5)));
    const outRange = placed(gunner("a", hexCell(0, 0, 0)), gunner("b", hexCell(6, 0, -6)));
    expect(checkAttackRange({ state: inRange, attacker: "a", target: "b", weapon: "rifle" }).ok).toBe(true);
    expect(checkAttackRange({ state: outRange, attacker: "a", target: "b", weapon: "rifle" }).ok).toBe(false);
  });

  describe("tag_extends_reach — Thrown{N} extends a melee weapon's reach (authorable-tag-facets Phase 3)", () => {
    // A Threat-1 melee weapon (the RAW default) carrying `tg_thrown` val 3 — mirrors mw_tactical_knife.
    const thrownKnife: WeaponProfile = {
      id: "thrown_knife",
      name: "Thrown Knife",
      damage: { count: 1, sides: 3, bonus: 0, type: "kinetic" },
      ap: false,
      overkill: false,
      reliable: 0,
      range: [{ kind: "threat", val: 1 }],
      tags: [{ id: "tg_thrown", val: 3 }],
    };

    test("a range-3 throw is LEGAL — Thrown{3} extends past the Threat-1 melee reach", () => {
      const s = placed(gunner("a", hexCell(0, 0, 0), [thrownKnife]), gunner("b", hexCell(3, 0, -3)));
      expect(checkAttackRange({ state: s, attacker: "a", target: "b", weapon: "thrown_knife" })).toEqual({ ok: true, value: undefined });
    });

    test("a range-4 throw is REJECTED — past Thrown{3}", () => {
      const s = placed(gunner("a", hexCell(0, 0, 0), [thrownKnife]), gunner("b", hexCell(4, 0, -4)));
      const v = checkAttackRange({ state: s, attacker: "a", target: "b", weapon: "thrown_knife" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("outside");
    });

    test("adjacent (range 1) still legal — Thrown does not shrink the underlying melee Threat", () => {
      const s = placed(gunner("a", hexCell(0, 0, 0), [thrownKnife]), gunner("b", hexCell(1, 0, -1)));
      expect(checkAttackRange({ state: s, attacker: "a", target: "b", weapon: "thrown_knife" }).ok).toBe(true);
    });
  });

  describe("checkOverwatchRange — weapon-driven THREAT (raw-fidelity-sweep item 5)", () => {
    // A reach weapon with an EXPLICIT Threat 2 band (a polearm) — distinct from `rifle`'s plain
    // Range 5 (no Threat tag), which should thus threaten only the RAW default of 1.
    const polearm: WeaponProfile = {
      id: "polearm",
      name: "Polearm",
      damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
      ap: false,
      overkill: false,
      reliable: 0,
      range: [{ kind: "threat", val: 2 }],
    };

    test("a Threat-2 weapon threatens 2 spaces — a target at 2 is IN, at 3 is OUT (the RAW fix: no longer clamped to 1)", () => {
      const inThreat = placed(gunner("a", hexCell(0, 0, 0), [polearm]), gunner("b", hexCell(2, 0, -2)));
      const outThreat = placed(gunner("a", hexCell(0, 0, 0), [polearm]), gunner("b", hexCell(3, 0, -3)));
      expect(checkOverwatchRange({ state: inThreat, attacker: "a", target: "b", weapon: "polearm" })).toEqual({ ok: true, value: undefined });
      const v = checkOverwatchRange({ state: outThreat, attacker: "a", target: "b", weapon: "polearm" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("threat range (2)");
    });

    test("a weapon with NO explicit Threat band (a plain Rifle, Range 5) defaults to 1 — NOT its firing range", () => {
      // A target at 2 would be well within the Rifle's Range 5, but Overwatch threat defaults to
      // 1 (RAW: "Threat … if unspecified, this value is 1") — the pre-fix hardcoded value, still
      // correct for the untagged common case (the bug was only ever the reach-weapon case above).
      const s = placed(gunner("a", hexCell(0, 0, 0), [rifle]), gunner("b", hexCell(2, 0, -2)));
      const v = checkOverwatchRange({ state: s, attacker: "a", target: "b", weapon: "rifle" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("threat range (1)");
    });

    test("adjacent (1 space) is IN threat for a no-Threat-tag weapon", () => {
      const s = placed(gunner("a", hexCell(0, 0, 0), [rifle]), gunner("b", hexCell(1, 0, -1)));
      expect(checkOverwatchRange({ state: s, attacker: "a", target: "b", weapon: "rifle" }).ok).toBe(true);
    });

    test("no --weapon named ⇒ selects the attacker's first frozen weapon (the same selectWeapon fallback checkAttackRange uses)", () => {
      const s = placed(gunner("a", hexCell(0, 0, 0), [polearm]), gunner("b", hexCell(2, 0, -2)));
      expect(checkOverwatchRange({ state: s, attacker: "a", target: "b" }).ok).toBe(true); // polearm's Threat 2
    });

    test("an unplaced target is REJECTED (can't measure threat range)", () => {
      const s = placed(gunner("a", hexCell(0, 0, 0), [rifle]), gunner("b", null, [rifle]));
      const v = checkOverwatchRange({ state: s, attacker: "a", target: "b", weapon: "rifle" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("not placed");
    });

    // Ordnance no-Overwatch (RAW Core p.105: "cannot be used for OVERWATCH") — never
    // offered/legal, independent of range.
    describe("Ordnance is never legal for Overwatch (decision 9)", () => {
      const ordnanceRifle: WeaponProfile = {
        id: "ordnance_rifle",
        name: "Railgun",
        damage: { count: 1, sides: 6, bonus: 4, type: "kinetic" },
        ap: true,
        overkill: false,
        reliable: 0,
        ordnance: true,
        range: [{ kind: "threat", val: 2 }],
      };

      test("REJECTED even when the target is well within the weapon's own Threat band", () => {
        const s = placed(gunner("a", hexCell(0, 0, 0), [ordnanceRifle]), gunner("b", hexCell(1, 0, -1)));
        const v = checkOverwatchRange({ state: s, attacker: "a", target: "b", weapon: "ordnance_rifle" });
        expect(v.ok).toBe(false);
        if (!v.ok) {
          expect(v.error).toContain("Ordnance");
          expect(v.error).toContain("Overwatch");
        }
      });

      test("REJECTED for the adjacent (Threat-1-equivalent) case too — a flat ban, not a range check", () => {
        const s = placed(gunner("a", hexCell(0, 0, 0), [ordnanceRifle]), gunner("b", hexCell(1, 0, -1)));
        expect(checkOverwatchRange({ state: s, attacker: "a", target: "b" }).ok).toBe(false); // no --weapon named, falls back to the same Ordnance weapon
      });

      test("a non-Ordnance weapon at the SAME stats still Overwatches normally (the ban is Ordnance-specific, not blanket)", () => {
        const s = placed(gunner("a", hexCell(0, 0, 0), [rifle]), gunner("b", hexCell(1, 0, -1)));
        expect(checkOverwatchRange({ state: s, attacker: "a", target: "b", weapon: "rifle" }).ok).toBe(true);
      });
    });
  });

  describe("Neurolink Targeting (+3 Range) integration (core-bonus-construction-wiring Phase 1, decisions/0107 D2)", () => {
    // Real compendium spawn (not a hand-built fixture) — proves the gate reads what
    // `spawnMech`/`freezeWeapons` actually freeze, end to end. An Everest with a real
    // Assault Rifle (Range 10) in its Main mount; the only variable is whether the
    // pilot holds `cb_neurolink_targeting`.
    const realCompendium = loadCoreCompendium();

    function neurolinkGunner(id: string, pos: Combatant["pos"], holdsNeurolink: boolean): Combatant {
      const pilot: PilotData = {
        id: `pilot-${id}`,
        callsign: id,
        name: id,
        level: 2,
        mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
        skills: {},
        talents: {},
        licenses: [],
        coreBonuses: holdsNeurolink ? ["cb_neurolink_targeting"] : [],
        gear: [],
        printedMechs: {},
        mechs: [
          {
            id: "m1",
            name: id,
            frameId: "mf_standard_pattern_i_everest",
            activeLoadoutIndex: 0,
            loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }] }],
          },
        ],
        owner: null,
      };
      const spawned = unwrap(spawnMech({ combatantId: id, pilotData: pilot, mechIdx: 0, compendium: realCompendium }));
      return { ...spawned, pos };
    }

    test("a target at native-range+2 (Range 10 -> 12) is REJECTED without Neurolink — the pre-existing wall", () => {
      const s = placed(neurolinkGunner("a", hexCell(0, 0, 0), false), neurolinkGunner("b", hexCell(12, 0, -12), false));
      const v = checkAttackRange({ state: s, attacker: "a", target: "b", weapon: "0:0" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("outside");
    });

    test("the SAME target at native+2 now RESOLVES when the attacker's pilot holds Neurolink Targeting", () => {
      const s = placed(neurolinkGunner("a", hexCell(0, 0, 0), true), neurolinkGunner("b", hexCell(12, 0, -12), false));
      expect(checkAttackRange({ state: s, attacker: "a", target: "b", weapon: "0:0" }).ok).toBe(true);
    });

    test("native+3 (13, the exact extended max) still passes; native+4 (14) is rejected even with Neurolink", () => {
      const atMax = placed(neurolinkGunner("a", hexCell(0, 0, 0), true), neurolinkGunner("b", hexCell(13, 0, -13), false));
      const pastMax = placed(neurolinkGunner("a", hexCell(0, 0, 0), true), neurolinkGunner("b", hexCell(14, 0, -14), false));
      expect(checkAttackRange({ state: atMax, attacker: "a", target: "b", weapon: "0:0" }).ok).toBe(true);
      expect(checkAttackRange({ state: pastMax, attacker: "a", target: "b", weapon: "0:0" }).ok).toBe(false);
    });
  });
});

describe("checkAttackLoS (los-attack-hard-enforcement Phase 1, decisions/0103)", () => {
  const rifleLos: WeaponProfile = {
    id: "rifle_los",
    name: "Rifle",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "range", val: 10 }],
  };
  const seekingRifle: WeaponProfile = { ...rifleLos, id: "seeking_rifle", name: "Seeking Rifle", tags: [{ id: "tg_seeking" }] };
  const arcingMortar: WeaponProfile = { ...rifleLos, id: "arcing_mortar", name: "Arcing Mortar", tags: [{ id: "tg_arcing" }] };
  const meleeLos: WeaponProfile = {
    id: "melee_los",
    name: "Melee",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "threat", val: 1 }],
  };

  function gunnerLos(id: string, pos: Combatant["pos"], weapons: WeaponProfile[] = [rifleLos]): Combatant {
    return {
      id,
      kind: "mech",
      name: id,
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos,
    };
  }

  /** A bare hex arena with two placed combatants (no reducer needed for placement). */
  function placedLos(a: Combatant, b: Combatant): EncounterState {
    const s = emptyEncounter("enc", "Arena", "2d-hex");
    return { ...s, combatants: { [a.id]: a, [b.id]: b }, order: [a.id, b.id] };
  }

  /** Wall a single cell sight-blocking, via the real `set_terrain` command (through the reducer). */
  function wallCell(s: EncounterState, cell: Cell): EncounterState {
    return unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell, terrain: customTerrainCell({ blocksSight: true }) })).state;
  }

  test("a clear sightline is ALLOWED", () => {
    const s = placedLos(gunnerLos("a", hexCell(0, 0, 0)), gunnerLos("b", hexCell(3, 0, -3)));
    expect(checkAttackLoS({ state: s, attacker: "a", target: "b", weapon: "rifle_los" })).toEqual({ ok: true, value: undefined });
  });

  test("a fully blocked sightline is REJECTED", () => {
    const s = wallCell(placedLos(gunnerLos("a", hexCell(0, 0, 0)), gunnerLos("b", hexCell(3, 0, -3))), hexCell(1, 0, -1));
    const v = checkAttackLoS({ state: s, attacker: "a", target: "b", weapon: "rifle_los" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("line of sight");
  });

  test("a Seeking weapon is EXEMPT — lands even through a full wall (RAW p.65: ignores cover AND line of sight)", () => {
    const s = wallCell(placedLos(gunnerLos("a", hexCell(0, 0, 0), [seekingRifle]), gunnerLos("b", hexCell(3, 0, -3))), hexCell(1, 0, -1));
    expect(checkAttackLoS({ state: s, attacker: "a", target: "b", weapon: "seeking_rifle" })).toEqual({ ok: true, value: undefined });
  });

  test("an Arcing weapon is EXEMPT — lands even through a full wall (the decisions/0083 pin this project discharges)", () => {
    const s = wallCell(placedLos(gunnerLos("a", hexCell(0, 0, 0), [arcingMortar]), gunnerLos("b", hexCell(3, 0, -3))), hexCell(1, 0, -1));
    expect(checkAttackLoS({ state: s, attacker: "a", target: "b", weapon: "arcing_mortar" })).toEqual({ ok: true, value: undefined });
  });

  test("a weapon with no range data is NOT gated (mirrors checkAttackRange's reach-unknown carve-out)", () => {
    const a = gunnerLos("a", hexCell(0, 0, 0), []);
    const b = gunnerLos("b", hexCell(3, 0, -3), []);
    const s = wallCell(placedLos(a, b), hexCell(1, 0, -1));
    expect(checkAttackLoS({ state: s, attacker: "a", target: "b" })).toEqual({ ok: true, value: undefined });
  });

  test("an unplaced attacker or target is REJECTED (can't measure line of sight) — off-map carve-out", () => {
    const noAtk = placedLos(gunnerLos("a", null), gunnerLos("b", hexCell(3, 0, -3)));
    expect(checkAttackLoS({ state: noAtk, attacker: "a", target: "b", weapon: "rifle_los" }).ok).toBe(false);
    const noTgt = placedLos(gunnerLos("a", hexCell(0, 0, 0)), gunnerLos("b", null));
    expect(checkAttackLoS({ state: noTgt, attacker: "a", target: "b", weapon: "rifle_los" }).ok).toBe(false);
  });

  test("melee is gated too — an edge wall between adjacent cells REJECTS (RAW p.64: melee also needs line of sight)", () => {
    let s = placedLos(gunnerLos("a", hexCell(0, 0, 0), [meleeLos]), gunnerLos("b", hexCell(1, 0, -1), [meleeLos]));
    s = unwrap(applyEncounter(s, { type: "set_edge", actorId: "gm", a: hexCell(0, 0, 0), b: hexCell(1, 0, -1), edge: { blocksSight: true } })).state;
    const v = checkAttackLoS({ state: s, attacker: "a", target: "b", weapon: "melee_los" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("line of sight");
  });
});

describe("checkAttackCellRange (range-enforcement Phase 2.3 — the AoE / cell-origin gate)", () => {
  // A square-grid weapon: Range 5 (+ a Blast 2 band that must NOT shrink the placement reach).
  const blaster: WeaponProfile = {
    id: "blaster",
    name: "Blaster",
    damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "range", val: 5 }, { kind: "blast", val: 2 }],
  };

  function sqGunner(id: string, pos: Combatant["pos"], weapons: WeaponProfile[] = [blaster]): Combatant {
    return {
      id,
      kind: "mech",
      name: id,
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos,
    };
  }

  function placedSquare(a: Combatant): EncounterState {
    const s = emptyEncounter("enc", "Arena", "2d-square");
    return { ...s, combatants: { [a.id]: a }, order: [a.id] };
  }

  const sq = (x: number, y: number): Combatant["pos"] => ({ grid: "square", x, y });
  const cell = (x: number, y: number) => ({ grid: "square" as const, x, y });

  test("an origin cell within the weapon's reach is ALLOWED", () => {
    const s = placedSquare(sqGunner("a", sq(0, 0)));
    expect(checkAttackCellRange({ state: s, attacker: "a", cell: cell(3, 0), weapon: "blaster" })).toEqual({ ok: true, value: undefined });
  });

  test("an origin cell at exactly the max reach is ALLOWED (boundary)", () => {
    const s = placedSquare(sqGunner("a", sq(0, 0)));
    expect(checkAttackCellRange({ state: s, attacker: "a", cell: cell(5, 0), weapon: "blaster" }).ok).toBe(true);
  });

  test("an origin cell beyond the weapon's reach is REJECTED", () => {
    const s = placedSquare(sqGunner("a", sq(0, 0)));
    const v = checkAttackCellRange({ state: s, attacker: "a", cell: cell(8, 0), weapon: "blaster" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("outside");
  });

  test("an unplaced attacker is REJECTED (can't measure range)", () => {
    const s = placedSquare(sqGunner("a", null));
    const v = checkAttackCellRange({ state: s, attacker: "a", cell: cell(1, 0), weapon: "blaster" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not placed");
  });

  test("a weapon with no range data is NOT gated (the fallback strike)", () => {
    const s = placedSquare(sqGunner("a", sq(0, 0), []));
    expect(checkAttackCellRange({ state: s, attacker: "a", cell: cell(20, 0) })).toEqual({ ok: true, value: undefined });
  });
});

describe("checkAttackCellLoS (los-attack-hard-enforcement Phase 2 — the Blast/area-origin LoS gate, decisions/0103)", () => {
  const blasterLos: WeaponProfile = {
    id: "blaster_los",
    name: "Blaster",
    damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
    ap: false,
    overkill: false,
    reliable: 0,
    range: [{ kind: "range", val: 5 }, { kind: "blast", val: 2 }],
  };
  const seekingBlaster: WeaponProfile = { ...blasterLos, id: "seeking_blaster", name: "Seeking Blaster", tags: [{ id: "tg_seeking" }] };
  const arcingBlaster: WeaponProfile = { ...blasterLos, id: "arcing_blaster", name: "Arcing Blaster", tags: [{ id: "tg_arcing" }] };

  function sqGunnerLos(id: string, pos: Combatant["pos"], weapons: WeaponProfile[] = [blasterLos]): Combatant {
    return {
      id,
      kind: "mech",
      name: id,
      base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos,
    };
  }

  function placedSquareLos(a: Combatant): EncounterState {
    const s = emptyEncounter("enc", "Arena", "2d-square");
    return { ...s, combatants: { [a.id]: a }, order: [a.id] };
  }

  const sqLos = (x: number, y: number): Combatant["pos"] => ({ grid: "square", x, y });
  const cellLos = (x: number, y: number) => ({ grid: "square" as const, x, y });

  /** Wall a single cell sight-blocking, via the real `set_terrain` command (through the reducer). */
  function wallCellLos(s: EncounterState, cell: Cell): EncounterState {
    return unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell, terrain: customTerrainCell({ blocksSight: true }) })).state;
  }

  test("a clear sightline to the origin cell is ALLOWED", () => {
    const s = placedSquareLos(sqGunnerLos("a", sqLos(0, 0)));
    expect(checkAttackCellLoS({ state: s, attacker: "a", cell: cellLos(3, 0), weapon: "blaster_los" })).toEqual({ ok: true, value: undefined });
  });

  test("a fully blocked sightline to the origin cell is REJECTED", () => {
    const s = wallCellLos(placedSquareLos(sqGunnerLos("a", sqLos(0, 0))), cellLos(1, 0));
    const v = checkAttackCellLoS({ state: s, attacker: "a", cell: cellLos(3, 0), weapon: "blaster_los" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("line of sight");
  });

  test("a Seeking weapon is EXEMPT — the origin lands even through a full wall", () => {
    const s = wallCellLos(placedSquareLos(sqGunnerLos("a", sqLos(0, 0), [seekingBlaster])), cellLos(1, 0));
    expect(checkAttackCellLoS({ state: s, attacker: "a", cell: cellLos(3, 0), weapon: "seeking_blaster" })).toEqual({ ok: true, value: undefined });
  });

  test("an Arcing weapon is EXEMPT — the origin lands even through a full wall", () => {
    const s = wallCellLos(placedSquareLos(sqGunnerLos("a", sqLos(0, 0), [arcingBlaster])), cellLos(1, 0));
    expect(checkAttackCellLoS({ state: s, attacker: "a", cell: cellLos(3, 0), weapon: "arcing_blaster" })).toEqual({ ok: true, value: undefined });
  });

  test("a weapon with no range data is NOT gated (mirrors checkAttackCellRange's reach-unknown carve-out)", () => {
    const s = wallCellLos(placedSquareLos(sqGunnerLos("a", sqLos(0, 0), [])), cellLos(1, 0));
    expect(checkAttackCellLoS({ state: s, attacker: "a", cell: cellLos(3, 0) })).toEqual({ ok: true, value: undefined });
  });

  test("an unplaced attacker is REJECTED (can't measure line of sight)", () => {
    const s = placedSquareLos(sqGunnerLos("a", null));
    const v = checkAttackCellLoS({ state: s, attacker: "a", cell: cellLos(3, 0), weapon: "blaster_los" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not placed");
  });
});

describe("checkTechRange (range-enforcement Phase 2.2 — gated on Sensors, not weapon reach)", () => {
  function techMech(id: string, pos: Combatant["pos"], sensors: number | undefined): Combatant {
    const base: Combatant["base"] = { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1};
    if (sensors !== undefined) base.sensors = sensors;
    return { id, kind: "mech", name: id, base, current: { hp: 10, heat: 0 }, statuses: [], pos };
  }

  function placed(a: Combatant, b: Combatant): EncounterState {
    const s = emptyEncounter("enc", "Arena", "2d-square");
    return { ...s, combatants: { [a.id]: a, [b.id]: b }, order: [a.id, b.id] };
  }

  const sq = (x: number): Combatant["pos"] => ({ grid: "square", x, y: 0 });
  const unit = (id: string) => ({ kind: "unit" as const, id });

  test("a unit target within Sensors range is ALLOWED", () => {
    const s = placed(techMech("a", sq(0), 10), techMech("b", sq(6), undefined));
    expect(checkTechRange({ state: s, attacker: "a", target: unit("b") })).toEqual({ ok: true, value: undefined });
  });

  test("a unit target beyond Sensors range is REJECTED", () => {
    const s = placed(techMech("a", sq(0), 10), techMech("b", sq(12), undefined));
    const v = checkTechRange({ state: s, attacker: "a", target: unit("b") });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("Sensors range");
  });

  test("gates on Sensors (10), NOT a weapon's reach — a Range-5 weapon is irrelevant to tech", () => {
    // Distance 8 is beyond a Range-5 weapon but within Sensors 10 → a tech attack reaches it.
    const a = techMech("a", sq(0), 10);
    a.base.weapons = [{ id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] }];
    const s = placed(a, techMech("b", sq(8), undefined));
    expect(checkTechRange({ state: s, attacker: "a", target: unit("b") }).ok).toBe(true);
  });

  test("an attacker with NO frozen Sensors is NOT gated (range unknown, not zero)", () => {
    const s = placed(techMech("a", sq(0), undefined), techMech("b", sq(99), undefined));
    expect(checkTechRange({ state: s, attacker: "a", target: unit("b") })).toEqual({ ok: true, value: undefined });
  });

  test("a cell target is measured to the cell against Sensors range", () => {
    const s = placed(techMech("a", sq(0), 10), techMech("b", sq(99), undefined));
    expect(checkTechRange({ state: s, attacker: "a", target: { kind: "cell", cell: { grid: "square", x: 6, y: 0 } } }).ok).toBe(true);
    const v = checkTechRange({ state: s, attacker: "a", target: { kind: "cell", cell: { grid: "square", x: 12, y: 0 } } });
    expect(v.ok).toBe(false);
  });

  test("an unplaced target is REJECTED when Sensors are known", () => {
    const s = placed(techMech("a", sq(0), 10), techMech("b", null, undefined));
    const v = checkTechRange({ state: s, attacker: "a", target: unit("b") });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not placed");
  });
});

// ── Barrage per-shot legality ─────────────────────────────────────────────────────────
//
// Legality is PER SHOT — opener vs continuation off the FROZEN loadout (never re-derived), plus
// the auto-close predicate. Per-shot RANGE is a separate room gate.

import { checkBarrageOpener, checkBarrageContinuation, hasLegalBarrageContinuation, checkFullTechOpener, checkFullTechContinuation } from "./economy";
import type { RequestAttack, RequestBarrage } from "@lancer-vtt/shared";
import type { WeaponProfile as WP } from "@lancer-vtt/domain";

function wp(id: string, over: Partial<WP> = {}): WP {
  return { id, name: id, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, ...over };
}

/** An arena with one attacker carrying `weapons` and a dummy target, both deployed. */
function loadout(weapons: WP[]): EncounterState {
  let s = emptyEncounter("e", "e");
  const a: Combatant = { ...mech("a"), base: { ...mech("a").base, weapons } };
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: a })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("t") })).state;
  return s;
}

const barrage = (weapon: string): RequestBarrage => ({ type: "request_barrage", attacker: "a", weapon, target: { kind: "unit", id: "t" }, accuracy: 0 });

/** Patch a combatant's `current.resources` in-place (a small post-build override, mirroring `checkActionUseLegality`'s own in-test state patches). */
/** Seed consumed-use counts on combatant `id`'s per-affordance ledger. */
function withUses(s: EncounterState, id: string, uses: Record<string, number>): EncounterState {
  const c = s.combatants[id]!;
  const affordanceState = { ...c.current.affordanceState, ...Object.fromEntries(Object.entries(uses).map(([k, n]) => [k, { uses: n }])) };
  return { ...s, combatants: { ...s.combatants, [id]: { ...c, current: { ...c.current, affordanceState } } } };
}

function withResources(s: EncounterState, id: string, resources: Record<string, number>): EncounterState {
  const c = s.combatants[id]!;
  return { ...s, combatants: { ...s.combatants, [id]: { ...c, current: { ...c.current, resources } } } };
}

describe("intentCost (barrage)", () => {
  test("a Barrage shot is a Full action (2 points — charged on the opener; the room zeroes a continuation)", () => {
    expect(intentCost(barrage("w1"))).toEqual({ actor: "a", points: 2, reaction: false, label: "full (barrage)" });
  });
  test("end_attack is free (0 points — the Full was charged on the opener)", () => {
    expect(intentCost({ type: "end_attack", attacker: "a" })).toEqual({ actor: "a", points: 0, reaction: false, label: "free (end attack)" });
  });
});

describe("checkBarrageOpener (barrage)", () => {
  test("a weapon on the frozen loadout opens legally", () => {
    expect(checkBarrageOpener(loadout([wp("w1"), wp("w2")]), "a", "w1")).toEqual({ ok: true, value: undefined });
  });
  test("a Superheavy opens legally (it then fires alone — auto-closed)", () => {
    expect(checkBarrageOpener(loadout([wp("sh", { mount: "Superheavy" })]), "a", "sh").ok).toBe(true);
  });
  test("a WEAPONLESS mech opens legally (the resolver's single fallback strike)", () => {
    expect(checkBarrageOpener(loadout([]), "a", "__fallback__").ok).toBe(true);
  });
  test("a weapon not on the loadout is REJECTED", () => {
    const v = checkBarrageOpener(loadout([wp("w1")]), "a", "ghost");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no weapon");
  });
  test("an unknown attacker is REJECTED", () => {
    expect(checkBarrageOpener(loadout([wp("w1")]), "ghost", "w1").ok).toBe(false);
  });
});

describe("checkBarrageContinuation (barrage)", () => {
  test("a second, distinct, non-Superheavy weapon continues legally", () => {
    expect(checkBarrageContinuation({ state: loadout([wp("w1"), wp("w2")]), attackerId: "a", weapon: "w2", fired: ["w1"], mounts: ["w1", "w2"] }).ok).toBe(true);
  });
  test("re-firing an already-fired weapon is REJECTED", () => {
    const v = checkBarrageContinuation({ state: loadout([wp("w1"), wp("w2")]), attackerId: "a", weapon: "w1", fired: ["w1"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already fired");
  });
  test("adding a Superheavy to an in-progress Barrage is REJECTED (it fires alone)", () => {
    const v = checkBarrageContinuation({ state: loadout([wp("w1"), wp("sh", { mount: "Superheavy" })]), attackerId: "a", weapon: "sh", fired: ["w1"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("alone");
  });
  test("continuing after a Superheavy fired is REJECTED (a Superheavy Barrage fires alone)", () => {
    const v = checkBarrageContinuation({ state: loadout([wp("sh", { mount: "Superheavy" }), wp("w2")]), attackerId: "a", weapon: "w2", fired: ["sh"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("Superheavy already fired");
  });
  test("a third weapon, off the two committed mounts, is REJECTED", () => {
    const v = checkBarrageContinuation({ state: loadout([wp("w1"), wp("w2"), wp("w3")]), attackerId: "a", weapon: "w3", fired: ["w1", "w2"], mounts: ["w1", "w2"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not on a committed mount");
  });
});

describe("checkFullTechOpener / checkFullTechContinuation (tech-board-targeting Phase 5, decisions/0099)", () => {
  test("a known Quick Tech option opens legally", () => {
    for (const id of ["scan", "lock_on", "invade", "bolster"]) {
      expect(checkFullTechOpener(id)).toEqual({ ok: true, value: undefined });
    }
  });
  test("an unknown option id is REJECTED on the opener", () => {
    const v = checkFullTechOpener("nope");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("unknown");
  });
  const carrier = (kind: "mech" | "npc") => {
    const a: Combatant = { ...mech("a"), kind, name: "Goliath" };
    return { state: unwrap(applyEncounter(emptyEncounter("e", "e"), { type: "add_combatant", actorId: "gm", combatant: a })).state, actor: "a", overlay: SEED_OVERLAY };
  };
  test("a mech REPEATING the same option is legal on the continuation — no 'already fired' wall (RAW Core p.71)", () => {
    expect(checkFullTechContinuation("bolster", ["bolster"], carrier("mech"))).toEqual({ ok: true, value: undefined });
  });
  test("an NPC repeating its first pick is REJECTED (Core p.280: two different Quick Tech actions); a different pick is legal", () => {
    expect(checkFullTechContinuation("lock_on", ["lock_on"], carrier("npc"))).toEqual({ ok: false, error: "full tech: Goliath already used Lock On this Full Tech, and an NPC's two Quick Techs must be different" });
    expect(checkFullTechContinuation("invade", ["lock_on"], carrier("npc"))).toEqual({ ok: true, value: undefined });
  });
  test("an unknown option id is REJECTED on the continuation too", () => {
    expect(checkFullTechContinuation("nope", ["scan"], carrier("mech")).ok).toBe(false);
  });
});

describe("hasLegalBarrageContinuation — the auto-close predicate (barrage)", () => {
  test("a two-weapon mech after one shot still has a legal continuation (stays open)", () => {
    expect(hasLegalBarrageContinuation(loadout([wp("w1"), wp("w2")]), "a", { weapons: ["w1"], mounts: ["w1", "w2"] })).toBe(true);
  });
  test("after two weapons fired, none remains (auto-close)", () => {
    expect(hasLegalBarrageContinuation(loadout([wp("w1"), wp("w2")]), "a", { weapons: ["w1", "w2"] })).toBe(false);
  });
  test("after a Superheavy fired, none remains — it fires alone (auto-close)", () => {
    expect(hasLegalBarrageContinuation(loadout([wp("sh", { mount: "Superheavy" }), wp("w2")]), "a", { weapons: ["sh"] })).toBe(false);
  });
  test("a ONE-weapon mech after its single shot has no continuation (auto-close)", () => {
    expect(hasLegalBarrageContinuation(loadout([wp("w1")]), "a", { weapons: ["w1"] })).toBe(false);
  });
  test("a WEAPONLESS mech after its fallback strike has no continuation (auto-close)", () => {
    expect(hasLegalBarrageContinuation(loadout([]), "a", { weapons: ["__fallback__"] })).toBe(false);
  });
  test("a Superheavy can never be the auto-offered continuation (it fires alone)", () => {
    expect(hasLegalBarrageContinuation(loadout([wp("w1"), wp("sh", { mount: "Superheavy" })]), "a", { weapons: ["w1"] })).toBe(false);
  });
});

// ── the same weapon in two mounts Barrages independently ─────────────────────────────
//
// Two mounts carrying the SAME compendium weapon (`id` "mw_rifle") freeze two `WeaponProfile`
// entries sharing that `id` but with DISTINCT `instanceId`s. The Barrage walls key on the instance
// key (`weaponInstanceKey`: `instanceId` ?? `id`), so the two are tracked apart. Key on the
// compendium id instead and these tests fail: `barrageLoadout`'s `byId` collapses both "mw_rifle"
// entries into ONE map slot, `byId.has("1:0")` is false, and the legal continuation below is
// rejected as "no such weapon on loadout".
describe("Barrage — same compendium weapon in two mounts (instance identity)", () => {
  // Two Rifles, distinct mounts: shared compendium `id`, distinct instance keys (the `${mount}:${slot}` scheme).
  const twoMounts = () => loadout([wp("mw_rifle", { instanceId: "0:0" }), wp("mw_rifle", { instanceId: "1:0" })]);

  test("either mount is a legal opener (both instance keys resolve on the loadout)", () => {
    expect(checkBarrageOpener(twoMounts(), "a", "0:0").ok).toBe(true);
    expect(checkBarrageOpener(twoMounts(), "a", "1:0").ok).toBe(true);
  });

  test("LEGAL (was broken): firing mount 0:0 does NOT block continuing with mount 1:0", () => {
    const v = checkBarrageContinuation({ state: twoMounts(), attackerId: "a", weapon: "1:0", fired: ["0:0"], mounts: ["0:0", "1:0"] });
    expect(v.ok).toBe(true);
  });

  test("ILLEGAL (still rejected): the SAME physical copy can't fire twice", () => {
    const v = checkBarrageContinuation({ state: twoMounts(), attackerId: "a", weapon: "0:0", fired: ["0:0"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already fired");
  });

  test("auto-close predicate keeps the Barrage open after one mount — the other is a legal remaining weapon", () => {
    expect(hasLegalBarrageContinuation(twoMounts(), "a", { weapons: ["0:0"], mounts: ["0:0", "1:0"] })).toBe(true);
  });

  test("auto-close predicate closes once both distinct mounts have fired", () => {
    expect(hasLegalBarrageContinuation(twoMounts(), "a", { weapons: ["0:0", "1:0"] })).toBe(false);
  });
});

// ── the Auxiliary-on-fired-mount rider ───────────────────────────────────────────────
//
// Core p.71: "…attack with an AUXILIARY weapon on each mount that was fired, so long as the
// AUXILIARY weapon hasn't yet been fired this action." `base.mounts` supplies the mount GROUPING;
// aux-ness is the weapon's own frozen SIZE (`WeaponProfile.mount === "Auxiliary"`), never the
// `FrozenMount.type` — that distinction is what this whole suite exists to pin.
import { lockPairingBlock } from "./economy";
import type { FrozenMount } from "@lancer-vtt/domain";

/** Like `loadout`, but also freezes `base.mounts` — the slot-resolved mount structure a rider reads. */
function loadoutWithMounts(weapons: WP[], mounts: FrozenMount[]): EncounterState {
  const s = loadout(weapons);
  const a = s.combatants["a"]!;
  return { ...s, combatants: { ...s.combatants, a: { ...a, base: { ...a.base, mounts } } } };
}

// Mount 0: Main "w1". Mount 1 (Aux/Aux): "aux1" + "aux2", both Auxiliary. Mount 2 (Main/Aux):
// "main2" (Main) + "aux3" (Auxiliary).
const AUX_RIDER_MOUNTS: FrozenMount[] = [
  { type: "Main", slots: [{ weaponInstanceId: "w1" }] },
  { type: "Aux/Aux", slots: [{ weaponInstanceId: "aux1" }, { weaponInstanceId: "aux2" }] },
  { type: "Main/Aux", slots: [{ weaponInstanceId: "main2" }, { weaponInstanceId: "aux3" }] },
];
const auxRiderLoadout = () =>
  loadoutWithMounts(
    [wp("w1"), wp("aux1", { mount: "Auxiliary" }), wp("aux2", { mount: "Auxiliary" }), wp("main2"), wp("aux3", { mount: "Auxiliary" })],
    AUX_RIDER_MOUNTS,
  );

describe("checkBarrageContinuation — Aux rider on an already-fired mount (barrage-aux-rider)", () => {
  test("an unfired Aux on the SAME mount as the just-fired primary is a LEGAL rider (bypasses the two-primary cap)", () => {
    const v = checkBarrageContinuation({ state: auxRiderLoadout(), attackerId: "a", weapon: "aux2", fired: ["aux1"] });
    expect(v.ok).toBe(true);
  });

  test("the rider is legal even as a THIRD shot — two primaries already fired on OTHER mounts", () => {
    // w1 (mount 0) and main2 (mount 2) are the two primaries; aux3 rides main2's mount (mount 2).
    const v = checkBarrageContinuation({ state: auxRiderLoadout(), attackerId: "a", weapon: "aux3", fired: ["w1", "main2"] });
    expect(v.ok).toBe(true);
  });

  test("the Main after its mount's Aux is LEGAL — fire order is free (decisions/0049, 2026-09-24 amendment)", () => {
    // aux3 fires first; main2 then fires as mount 2's primary, making aux3 the rider (decisions/0049, 2026-09-25).
    const v = checkBarrageContinuation({ state: auxRiderLoadout(), attackerId: "a", weapon: "main2", fired: ["aux3"] });
    expect(v.ok).toBe(true);
  });

  test("firing a THIRD, uncommitted mount when two primaries already fired is REJECTED (a Barrage commits two mounts)", () => {
    const v = checkBarrageContinuation({ state: auxRiderLoadout(), attackerId: "a", weapon: "aux1", fired: ["w1", "main2"], mounts: ["mount:0", "mount:2"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not on a committed mount");
  });

  test("a primary that shares a mount with an ALREADY-fired primary is impossible — that mount is already spent (one primary per mount)", () => {
    // aux1 already fired as mount 1's primary; aux2 is the only other weapon on mount 1, and it's
    // Auxiliary-sized, so it's a legal rider, not a rejected second primary — covered above. This
    // test instead pins that firing a distinct, unfired mount (mount 2's "main2") stays legal
    // alongside an open rider slot elsewhere.
    const v = checkBarrageContinuation({ state: auxRiderLoadout(), attackerId: "a", weapon: "main2", fired: ["w1"], mounts: ["mount:0", "mount:2"] });
    expect(v.ok).toBe(true);
  });
});

describe("hasLegalBarrageContinuation — the Aux rider keeps a Barrage open past the two-primary cap", () => {
  test("after two primaries fired, an eligible rider on one of them keeps the Barrage open", () => {
    expect(hasLegalBarrageContinuation(auxRiderLoadout(), "a", { weapons: ["w1", "main2"] })).toBe(true); // aux3 still eligible on mount 2
  });

  test("once the rider ALSO fires, the mount's slate is full — no legal continuation remains", () => {
    expect(hasLegalBarrageContinuation(auxRiderLoadout(), "a", { weapons: ["w1", "main2", "aux3"] })).toBe(false);
  });

  test("an already-fired Aux is never re-offered as a further rider", () => {
    // aux1 (primary) + aux2 (rider) both fired on mount 1; w1/main2 still open elsewhere, so the
    // Barrage stays open on THOSE mounts, but neither aux1 nor aux2 is ever offered again.
    expect(hasLegalBarrageContinuation(auxRiderLoadout(), "a", { weapons: ["aux1", "aux2"], mounts: ["mount:1", "mount:0"] })).toBe(true); // w1 still a legal primary
    // Every weapon on both committed mounts fired — nothing remains.
    expect(hasLegalBarrageContinuation(auxRiderLoadout(), "a", { weapons: ["aux1", "aux2", "w1"], mounts: ["mount:1", "mount:0"] })).toBe(false);
  });
});

describe("lockPairingBlock — a committed mount fires one primary plus one Aux, in any order (token-command-menu 3.2)", () => {
  const withMount = (weapons: WP[], mount: FrozenMount) => loadoutWithMounts(weapons, [mount]);

  test("one rider per mount: after a primary and its rider fired, a third Aux on the mount is blocked", () => {
    const s = withMount(
      [wp("aux1", { mount: "Auxiliary" }), wp("aux2", { mount: "Auxiliary" }), wp("aux2b", { mount: "Auxiliary" })],
      { type: "Flex", slots: [{ weaponInstanceId: "aux1" }, { weaponInstanceId: "aux2" }, { weaponInstanceId: "aux2b" }] },
    );
    const lock = { action: "skirmish" as const, mounts: ["mount:0"] };
    expect(lockPairingBlock({ state: s, attackerId: "a", weapon: "aux2", lock: { ...lock, weapons: ["aux1"] } })).toBeUndefined();
    expect(lockPairingBlock({ state: s, attackerId: "a", weapon: "aux2b", lock: { ...lock, weapons: ["aux1", "aux2"] } })).toContain("primary and rider");
  });

  test("aux-ness is the weapon's own size: two Main-sized weapons never pair, whatever the mount's type", () => {
    const s = withMount([wp("m1"), wp("m2")], { type: "Aux/Aux", slots: [{ weaponInstanceId: "m1" }, { weaponInstanceId: "m2" }] });
    expect(lockPairingBlock({ state: s, attackerId: "a", weapon: "m2", lock: { action: "skirmish", weapons: ["m1"], mounts: ["mount:0"] } })).toContain("primary and rider");
  });

  test("a Barrage lock reads the continuation wall: a weapon off the committed mounts is blocked", () => {
    const v = lockPairingBlock({ state: auxRiderLoadout(), attackerId: "a", weapon: "aux1", lock: { action: "barrage", weapons: ["w1"], mounts: ["mount:0", "mount:2"] } });
    expect(v).toContain("not on a committed mount");
  });
});

// ── hasEligibleSkirmishRider — the Skirmish conditional-open gate ────────────────────
//
// Core p.70: "you may also attack with a DIFFERENT AUXILIARY weapon on the SAME mount." Simulates
// ONE shot ahead of the Skirmish primary (`fired: [firedWeapon]`) against every OTHER loadout
// weapon, with the same one-primary-plus-one-Aux pairing rule Barrage's continuation reads.
import { hasEligibleSkirmishRider, isAttackLockContinuation } from "./economy";

describe("hasEligibleSkirmishRider — the Skirmish conditional-open gate (barrage-aux-rider Phase 2)", () => {
  test("firing the Aux/Aux mount's primary (aux1) offers aux2 as an eligible rider", () => {
    expect(hasEligibleSkirmishRider(auxRiderLoadout(), "a", "aux1")).toBe(true);
  });

  test("firing a lone-mount weapon (w1, mount 0 — no sibling) offers NO rider", () => {
    expect(hasEligibleSkirmishRider(auxRiderLoadout(), "a", "w1")).toBe(false);
  });

  test("firing the Main half of a Main/Aux mount (main2) offers its Aux sibling (aux3) as a rider", () => {
    // RAW's rider gate reads the RIDER's own size, never the primary's — a Main primary can still
    // free up an Aux sibling on the SAME mount.
    expect(hasEligibleSkirmishRider(auxRiderLoadout(), "a", "main2")).toBe(true);
  });

  test("firing the Aux half of a Main/Aux mount (aux3) first still opens the lock — its Main (main2) may follow (decisions/0049, 2026-09-24 amendment)", () => {
    expect(hasEligibleSkirmishRider(auxRiderLoadout(), "a", "aux3")).toBe(true);
  });

  test("undefined mounts (graceful degradation — pre-freeze / non-mech) never offers a rider", () => {
    expect(hasEligibleSkirmishRider(loadout([wp("w1"), wp("w2", { mount: "Auxiliary" })]), "a", "w1")).toBe(false);
  });
});

// ── isAttackLockContinuation — the shared opener-vs-continuation disambiguation ─────────────────
// Covers Barrage plus a Skirmish's eligible Aux-rider shot as a continuation of its own
// lock-open primary.
describe("isAttackLockContinuation — Barrage + Skirmish share one disambiguation (barrage-aux-rider Phase 2)", () => {
  test("no lock open ⇒ never a continuation", () => {
    const s = activatedLoadout([wp("w1")]);
    expect(isAttackLockContinuation({ state: s, intent: barrage("w1"), lock: null })).toBe(false);
  });

  test("a request_barrage from the lock's own actor is a continuation regardless of weapon (per-shot legality is a separate wall)", () => {
    const s = activatedLoadout([wp("w1"), wp("w2")]);
    expect(isAttackLockContinuation({ state: s, intent: barrage("w2"), lock: { action: "barrage", weapons: ["w1"] } })).toBe(true);
  });

  test("a Skirmish naming the eligible Aux rider IS a continuation of its own lock-open primary", () => {
    const s = activatedLoadout([wp("aux1", { mount: "Auxiliary" }), wp("aux2", { mount: "Auxiliary" })]);
    const withMounts: EncounterState = {
      ...s,
      combatants: { ...s.combatants, a: { ...s.combatants["a"]!, base: { ...s.combatants["a"]!.base, mounts: [{ type: "Aux/Aux", slots: [{ weaponInstanceId: "aux1" }, { weaponInstanceId: "aux2" }] }] } } },
    };
    const intent: RequestAttack = { type: "request_attack", attacker: "a", weapon: "aux2", target: { kind: "unit", id: "t" }, accuracy: 0 };
    expect(isAttackLockContinuation({ state: withMounts, intent, lock: { action: "skirmish", weapons: ["aux1"] } })).toBe(true);
  });

  test("a Skirmish naming a DIFFERENT (ineligible) weapon while a Skirmish lock is open is NOT a continuation", () => {
    const s = activatedLoadout([wp("aux1", { mount: "Auxiliary" }), wp("aux2", { mount: "Auxiliary" }), wp("w3")]);
    const withMounts: EncounterState = {
      ...s,
      combatants: { ...s.combatants, a: { ...s.combatants["a"]!, base: { ...s.combatants["a"]!.base, mounts: [{ type: "Aux/Aux", slots: [{ weaponInstanceId: "aux1" }, { weaponInstanceId: "aux2" }] }] } } },
    };
    const intent: RequestAttack = { type: "request_attack", attacker: "a", weapon: "w3", target: { kind: "unit", id: "t" }, accuracy: 0 };
    expect(isAttackLockContinuation({ state: withMounts, intent, lock: { action: "skirmish", weapons: ["aux1"] } })).toBe(false);
  });

  test("an Overwatch reaction is never a continuation, even mid-lock", () => {
    const s = activatedLoadout([wp("w1")]);
    const reaction: RequestAttack = { type: "request_attack", attacker: "a", weapon: "w1", target: { kind: "unit", id: "t" }, accuracy: 0, reaction: true };
    expect(isAttackLockContinuation({ state: s, intent: reaction, lock: { action: "skirmish", weapons: ["w1"] } })).toBe(false);
  });

  test("a different actor's request_barrage never continues THIS actor's lock", () => {
    const s = activatedLoadout([wp("w1")]);
    const other: EncounterIntent = { type: "request_barrage", attacker: "someone-else", weapon: "w1", target: { kind: "unit", id: "t" }, accuracy: 0 };
    expect(isAttackLockContinuation({ state: s, intent: other, lock: { action: "barrage", weapons: ["w1"] } })).toBe(false);
  });

  test("idle turn (nobody acting) is never a continuation", () => {
    const s = loadout([wp("w1")]); // never activated — turn stays idle
    expect(isAttackLockContinuation({ state: s, intent: barrage("w1"), lock: { action: "barrage", weapons: ["w1"] } })).toBe(false);
  });

  test("a request_full_tech from the lock's own actor is a continuation, ANY known option — even repeating the fired one (tech-board-targeting Phase 5, decisions/0099)", () => {
    const s = activatedLoadout([wp("w1")]);
    const repeat: EncounterIntent = { type: "request_full_tech", actor: "a", option: "bolster", target: "t", accuracy: 0 };
    expect(isAttackLockContinuation({ state: s, intent: repeat, lock: { action: "full_tech", weapons: ["bolster"] } })).toBe(true);
  });

  test("a request_full_tech is NOT a continuation of a Barrage/Skirmish lock (wrong action tag)", () => {
    const s = activatedLoadout([wp("w1")]);
    const fullTech: EncounterIntent = { type: "request_full_tech", actor: "a", option: "scan", target: "t", accuracy: 0 };
    expect(isAttackLockContinuation({ state: s, intent: fullTech, lock: { action: "barrage", weapons: ["w1"] } })).toBe(false);
  });

  test("a different actor's request_full_tech never continues THIS actor's full_tech lock", () => {
    const s = activatedLoadout([wp("w1")]);
    const other: EncounterIntent = { type: "request_full_tech", actor: "someone-else", option: "scan", target: "t", accuracy: 0 };
    expect(isAttackLockContinuation({ state: s, intent: other, lock: { action: "full_tech", weapons: ["scan"] } })).toBe(false);
  });
});

// ── once-per-turn action enforcement — actionIdForIntent + checkActionUseLegality ────
import { actionIdForIntent, checkActionUseLegality, quickTechOptionLedgerId } from "./economy";

describe("actionIdForIntent — the once-per-turn RAW verb id derivation (decisions/0052 point 6)", () => {
  test("a plain request_attack is skirmish", () => {
    expect(actionIdForIntent(attack("a", "b"))).toBe("skirmish");
  });
  test("a gm_force attack derives the same ledger id as the attack it wraps", () => {
    expect(actionIdForIntent(forceAttack("a", "b"))).toBe("skirmish");
  });
  test("weapon act_ram is ram, not skirmish", () => {
    const ram: EncounterIntent = { type: "request_attack", attacker: "a", target: { kind: "unit", id: "b" }, accuracy: 0, weapon: "act_ram" };
    expect(actionIdForIntent(ram)).toBe("ram");
  });
  test("a tech attack through Invade (weapon act_invade) is quick_tech, not skirmish", () => {
    const invade: EncounterIntent = { type: "request_attack", attacker: "a", target: { kind: "unit", id: "b" }, accuracy: 0, tech: true, weapon: "act_invade" };
    expect(actionIdForIntent(invade)).toBe("quick_tech");
  });
  test("an Overwatch reaction attack derives no id — reactions have their own per-round ledger", () => {
    const ow: EncounterIntent = { type: "request_attack", attacker: "a", target: { kind: "unit", id: "b" }, accuracy: 0, reaction: true };
    expect(actionIdForIntent(ow)).toBeNull();
  });
  test("request_activate against Scan / Lock On / Bolster collapses to quick_tech", () => {
    expect(actionIdForIntent({ type: "request_activate", actor: "a", action: "act_scan" })).toBe("quick_tech");
    expect(actionIdForIntent({ type: "request_activate", actor: "a", action: "act_lock_on" })).toBe("quick_tech");
    expect(actionIdForIntent({ type: "request_activate", actor: "a", action: "act_bolster", target: "b" })).toBe("quick_tech");
  });
  test("a non-Protocol granted-action request_activate derives ITS OWN composite id as the once-per-turn ledger key (`granted-action-usage-limits` Phase 2 — widened off decisions/0072 decision 4's turn-grain-cap-only check: a granted action rides this wall regardless of whether, or at what grain, a frequency cap is ALSO frozen for it)", () => {
    expect(actionIdForIntent({ type: "request_activate", actor: "a", action: "some_granted_system_action" })).toBe("some_granted_system_action");
  });
  describe("a granted activate resolves through the door, so a bare and a composite fire name ONE slot (`once-per-turn-wall-bare-composite-slots` D1)", () => {
    /** An acting arena whose "a" carries `affordances`. */
    const carrying = (...affordances: Affordance[]): EncounterState => {
      const s = arena(["a", "b"], "a");
      return { ...s, combatants: { ...s.combatants, a: { ...s.combatants["a"]!, base: { ...s.combatants["a"]!.base, affordances } } } };
    };
    const activate = (action: string): EncounterIntent => ({ type: "request_activate", actor: "a", action });

    test("bare and composite both derive the record's composite key", () => {
      const s = carrying(grantedAffordance("sys", 0));
      expect(actionIdForIntent(activate("sys"), { state: s })).toBe("sys:0");
      expect(actionIdForIntent(activate("sys:0"), { state: s })).toBe("sys:0");
    });
    test("an ambiguous bare id (two records from one entry) keeps the raw id — checkGrantedActionLegality rejects it by name", () => {
      const s = carrying(grantedAffordance("sys", 0), grantedAffordance("sys", 1));
      expect(actionIdForIntent(activate("sys"), { state: s })).toBe("sys");
      expect(actionIdForIntent(activate("sys:1"), { state: s })).toBe("sys:1");
    });
    test("an id the carrier does not hold resolves to itself", () => {
      expect(actionIdForIntent(activate("stranger"), { state: carrying(grantedAffordance("sys", 0)) })).toBe("stranger");
    });
    test("without `state` the arm returns the id as named (unit-test only)", () => {
      expect(actionIdForIntent(activate("sys"))).toBe("sys");
    });
    test("a Protocol still derives null, in either shape, ahead of the resolution", () => {
      const overlay = { ...SEED_OVERLAY, proto: { id: "proto", effects: [{ kind: "action" as const, activation: "protocol" as const, effect: [] }] } };
      const s = carrying(grantedAffordance("proto", 0));
      expect(actionIdForIntent(activate("proto"), { state: s, overlay })).toBeNull();
      expect(actionIdForIntent(activate("proto:0"), { state: s, overlay })).toBeNull();
    });
    test("a Quick Tech builtin still collapses to quick_tech with `state` present", () => {
      expect(actionIdForIntent(activate("act_scan"), { state: carrying() })).toBe("quick_tech");
    });
  });
  test("request_barrage is barrage on the OPENER only — a continuation derives no id", () => {
    const barrage: EncounterIntent = { type: "request_barrage", attacker: "a", weapon: "w1", target: { kind: "unit", id: "b" }, accuracy: 0 };
    expect(actionIdForIntent(barrage)).toBe("barrage");
    expect(actionIdForIntent(barrage, { midAttack: true })).toBeNull();
  });
  test("a Skirmish's Aux-rider continuation (`midAttack`) derives no id either (`barrage-aux-rider` Phase 2)", () => {
    const skirmish: EncounterIntent = { type: "request_attack", attacker: "a", weapon: "aux2", target: { kind: "unit", id: "b" }, accuracy: 0 };
    expect(actionIdForIntent(skirmish)).toBe("skirmish");
    expect(actionIdForIntent(skirmish, { midAttack: true })).toBeNull();
  });
  test("request_stabilize maps one-to-one with the catalog id", () => {
    expect(actionIdForIntent({ type: "request_stabilize", actor: "a", primary: "cool" })).toBe("stabilize");
  });
  test("a Full Tech opener is \"full_tech\"; a continuation (`midAttack`) derives no id (tech-board-targeting Phase 5, decisions/0099, mirroring request_barrage)", () => {
    const fullTech: EncounterIntent = { type: "request_full_tech", actor: "a", option: "invade", target: "b", accuracy: 0 };
    expect(actionIdForIntent(fullTech)).toBe("full_tech");
    expect(actionIdForIntent(fullTech, { midAttack: true })).toBeNull();
  });
  test("request_overcharge derives NO id here (weapon-addressing-ergonomics Phase 4a) — checkOverchargeLegality owns that ledger id exclusively", () => {
    expect(actionIdForIntent({ type: "request_overcharge", actor: "a" })).toBeNull();
  });
  test("end_attack / request_hide / request_disengage derive no id (not yet wired to this ledger)", () => {
    expect(actionIdForIntent({ type: "end_attack", attacker: "a" })).toBeNull();
    expect(actionIdForIntent({ type: "request_hide", actor: "a" })).toBeNull();
    expect(actionIdForIntent({ type: "request_disengage", actor: "a" })).toBeNull();
  });

  // ── a pilot's plain weapon attack derives "fight" ──
  test("a pilot-kind attacker's plain weapon attack derives 'fight', not 'skirmish' — a distinct once-per-turn ledger entry", () => {
    expect(actionIdForIntent(attack("p", "b"), { state: pilotState("p") })).toBe("fight");
  });
  test("a pilot-kind gm_force attack also derives 'fight'", () => {
    expect(actionIdForIntent(forceAttack("p", "b"), { state: pilotState("p") })).toBe("fight");
  });
  test("Ram/Grapple/Improvised/Invade still win over the pilot-kind branch (checked first)", () => {
    const ram: EncounterIntent = { type: "request_attack", attacker: "p", target: { kind: "unit", id: "b" }, accuracy: 0, weapon: "act_ram" };
    expect(actionIdForIntent(ram, { state: pilotState("p") })).toBe("ram");
  });
  test("no `state` supplied keeps the mech-default 'skirmish' derivation — never a crash", () => {
    expect(actionIdForIntent(attack("p", "b"))).toBe("skirmish");
  });
  test("a pilot's Overwatch reaction attack still derives no id (checked before the kind branch)", () => {
    const ow: EncounterIntent = { type: "request_attack", attacker: "p", target: { kind: "unit", id: "b" }, accuracy: 0, reaction: true };
    expect(actionIdForIntent(ow, { state: pilotState("p") })).toBeNull();
  });

  // ── Reload reaches the generic seam for real ──
  test("request_reload derives the bare 'reload' catalog id (matches PILOT_ACTIONS, not the act_* bridge-id convention)", () => {
    expect(actionIdForIntent({ type: "request_reload", actor: "a" })).toBe("reload");
  });
});

// ── the attack-shaped-only prepare scope: preparable === releasable, plus the rule
// closing the weaponless-Skirmish → Ordnance-at-release bypass ──────────────────────
import { isAttackShapedHeld, checkPreparableHold, PREPARABLE_ACTION_IDS } from "./economy";

describe("isAttackShapedHeld / PREPARABLE_ACTION_IDS — preparable === releasable (decisions/0069 decision 7, amended)", () => {
  test("Skirmish is attack-shaped by id, WITH or WITHOUT a named weapon (a weaponless hold IS releasable — but see checkPreparableHold, which forbids preparing it)", () => {
    expect(isAttackShapedHeld({ readiedActionId: "skirmish" })).toBe(true);
    expect(isAttackShapedHeld({ readiedActionId: "skirmish", weapon: "manual:0" })).toBe(true);
  });
  test("Ram / Grapple / Improvised Attack are attack-shaped by id alone — weapon presence is irrelevant", () => {
    expect(isAttackShapedHeld({ readiedActionId: "ram" })).toBe(true);
    expect(isAttackShapedHeld({ readiedActionId: "grapple" })).toBe(true);
    expect(isAttackShapedHeld({ readiedActionId: "improvised_attack" })).toBe(true);
  });
  test("Quick Tech is attack-shaped ONLY via the Invade flavor (weapon === act_invade) — a non-invade weapon could never satisfy the release-time id-match, so it's a dead-end", () => {
    expect(isAttackShapedHeld({ readiedActionId: "quick_tech", weapon: "act_invade" })).toBe(true);
    expect(isAttackShapedHeld({ readiedActionId: "quick_tech" })).toBe(false); // Scan/Lock On/Bolster
    expect(isAttackShapedHeld({ readiedActionId: "quick_tech", weapon: "mw_railgun" })).toBe(false); // not Invade
  });
  test("Boost / Hide / Search are never attack-shaped — no RequestAttack shape to release through", () => {
    expect(isAttackShapedHeld({ readiedActionId: "boost" })).toBe(false);
    expect(isAttackShapedHeld({ readiedActionId: "hide" })).toBe(false);
    expect(isAttackShapedHeld({ readiedActionId: "search" })).toBe(false);
  });
  test("an unknown/granted-action id is never attack-shaped", () => {
    expect(isAttackShapedHeld({ readiedActionId: "some_granted_system_action" })).toBe(false);
  });
  test("PREPARABLE_ACTION_IDS is exactly the RequestAttack-derivable ids (quick_tech included — isAttackShapedHeld narrows it further by weapon)", () => {
    expect(PREPARABLE_ACTION_IDS).toEqual(new Set(["skirmish", "ram", "grapple", "improvised_attack", "quick_tech"]));
  });
});

describe("checkPreparableHold — the full prepare-scope gate (attack-shape + Skirmish-needs-a-weapon, decisions/0069 decision 7 amended)", () => {
  test("a weaponless Skirmish is REJECTED — it would bypass the prepare-time Ordnance/Loading gate AND accept an arbitrary weapon at release (the closed bypass)", () => {
    const v = checkPreparableHold({ readiedActionId: "skirmish" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(/Skirmish requires naming the weapon/);
  });
  test("a Skirmish naming a weapon is ALLOWED (Ordnance/Loading now bite at prepare)", () => {
    expect(checkPreparableHold({ readiedActionId: "skirmish", weapon: "manual:0" })).toEqual({ ok: true, value: undefined });
  });
  test("Ram / Grapple / Improvised Attack are ALLOWED weaponless — synthetic-weapon verbs, no real loadout weapon to name, no Ordnance risk", () => {
    expect(checkPreparableHold({ readiedActionId: "ram" })).toEqual({ ok: true, value: undefined });
    expect(checkPreparableHold({ readiedActionId: "grapple" })).toEqual({ ok: true, value: undefined });
    expect(checkPreparableHold({ readiedActionId: "improvised_attack" })).toEqual({ ok: true, value: undefined });
  });
  test("Quick Tech is ALLOWED only as --weapon act_invade; rejected weaponless or with a non-invade weapon", () => {
    expect(checkPreparableHold({ readiedActionId: "quick_tech", weapon: "act_invade" })).toEqual({ ok: true, value: undefined });
    const noWeapon = checkPreparableHold({ readiedActionId: "quick_tech" });
    expect(noWeapon.ok).toBe(false);
    if (!noWeapon.ok) expect(noWeapon.error).toMatch(/not releasable/);
  });
  test("Boost / a non-attack verb is REJECTED as not releasable (naming the v1 attack-only limit)", () => {
    const v = checkPreparableHold({ readiedActionId: "boost" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(/not releasable/);
  });
});

describe("checkActionUseLegality — the room-facing once-per-turn gate (decisions/0052)", () => {
  test("inert before the first turn is sequenced (mirrors checkBudget's idle allowance)", () => {
    const s = arena(["a", "b"]); // no turn sequenced
    expect(checkActionUseLegality({ state: s, intent: attack("a", "b"), actor: "a" })).toEqual({ ok: true, value: undefined });
  });

  test("a first Skirmish this turn is allowed", () => {
    const s = arena(["a", "b"], "a");
    expect(checkActionUseLegality({ state: s, intent: attack("a", "b"), actor: "a" })).toEqual({ ok: true, value: undefined });
  });

  test("a SECOND Skirmish this turn is REJECTED (once per turn)", () => {
    let s = arena(["a", "b"], "a");
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    const v = checkActionUseLegality({ state: s, intent: attack("a", "b"), actor: "a" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already used this action this turn");
  });

  test("a DIFFERENT second action (Skirmish then Ram) is legal — orthogonal ledger entries", () => {
    let s = arena(["a", "b"], "a");
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    const ram: EncounterIntent = { type: "request_attack", attacker: "a", target: { kind: "unit", id: "b" }, accuracy: 0, weapon: "act_ram" };
    expect(checkActionUseLegality({ state: s, intent: ram, actor: "a" })).toEqual({ ok: true, value: undefined });
  });

  test("a Barrage continuation is never blocked by its own opener's recorded use", () => {
    let s = arena(["a", "b"], "a");
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 2, actionId: "barrage" })).state;
    const barrage: EncounterIntent = { type: "request_barrage", attacker: "a", weapon: "w2", target: { kind: "unit", id: "b" }, accuracy: 0 };
    expect(checkActionUseLegality({ state: s, intent: barrage, actor: "a", midAttack: true })).toEqual({ ok: true, value: undefined });
  });

  test("a synthetic actionAllowances override lets a second Skirmish through", () => {
    let s = arena(["a", "b"], "a");
    s = { ...s, combatants: { ...s.combatants, a: { ...s.combatants["a"]!, base: { ...s.combatants["a"]!.base, actionAllowances: { skirmish: 2 } } } } };
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    expect(checkActionUseLegality({ state: s, intent: attack("a", "b"), actor: "a" })).toEqual({ ok: true, value: undefined });
  });

  test("Overcharge is genuinely NOT re-gated here (weapon-addressing-ergonomics Phase 4a) — a second same-turn Overcharge is a no-op ok, not a rejection", () => {
    // Deriving "overcharge" here would shadow checkOverchargeLegality's dedicated, more specific
    // message at the room's dispatch site (it runs first). actionIdForIntent maps
    // request_overcharge -> null, so this generic seam stands down entirely and the dedicated
    // check (below/overcharge.test.ts) is the ONLY place a second same-turn Overcharge gets
    // rejected.
    let s = arena(["a"], "a");
    s = unwrap(applyEncounter(s, { type: "grant_overcharge", actorId: "gm", combatantId: "a" })).state;
    const v = checkActionUseLegality({ state: s, intent: { type: "request_overcharge", actor: "a" }, actor: "a" });
    expect(v).toEqual({ ok: true, value: undefined });
  });

  test("Phase 4 (decisions/0072 decision 4): a granted 1/turn action rides actionUses too — allowance falls back to the frozen affordance's cap.max", () => {
    let s = arena(["a", "b"], "a");
    s = { ...s, combatants: { ...s.combatants, a: { ...s.combatants["a"]!, base: { ...s.combatants["a"]!.base, affordances: [grantedAffordance("sys", 0, { cap: { grain: "turn", max: 2 } })] } } } };
    const activate1: EncounterIntent = { type: "request_activate", actor: "a", action: "sys:0" };
    // actionIdForIntent derives the composite id itself (a granted turn-grain, non-Protocol
    // action) — riding the SAME once-per-turn wall a core verb does.
    expect(actionIdForIntent(activate1, { state: s })).toBe("sys:0");
    expect(checkActionUseLegality({ state: s, intent: activate1, actor: "a" })).toEqual({ ok: true, value: undefined });
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "sys:0" })).state;
    // still within the frozen allowance (max 2, used once) — legal.
    expect(checkActionUseLegality({ state: s, intent: activate1, actor: "a" })).toEqual({ ok: true, value: undefined });
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "sys:0" })).state;
    // now at the cap (2 uses) — rejected.
    const v = checkActionUseLegality({ state: s, intent: activate1, actor: "a" });
    expect(v.ok).toBe(false);
  });

  test("a granted action's bare and composite fires read ONE slot: both legal on a fresh turn, both refused once either is spent (`once-per-turn-wall-bare-composite-slots` D4)", () => {
    let s = arena(["a", "b"], "a");
    s = { ...s, combatants: { ...s.combatants, a: { ...s.combatants["a"]!, base: { ...s.combatants["a"]!.base, affordances: [grantedAffordance("sys", 0)] } } } };
    const bare: EncounterIntent = { type: "request_activate", actor: "a", action: "sys" };
    const composite: EncounterIntent = { type: "request_activate", actor: "a", action: "sys:0" };
    expect(checkActionUseLegality({ state: s, intent: bare, actor: "a" })).toEqual({ ok: true, value: undefined });
    expect(checkActionUseLegality({ state: s, intent: composite, actor: "a" })).toEqual({ ok: true, value: undefined });
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "sys:0" })).state;
    for (const intent of [bare, composite]) {
      const v = checkActionUseLegality({ state: s, intent, actor: "a" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("already used this action this turn");
    }
  });

  test("a new round's first turn resets the ledger (activate seeds an empty actionUses)", () => {
    // Both sides represented (R5 alternation needs an npc unacted to flip to, and back) —
    // pc "a" acts and Skirmishes, npc "n" closes out the round, then round 2 opens on pc
    // again (`openingSide` — the side that did NOT act last) and "a" gets a fresh ledger.
    let s = emptyEncounter("e", "e");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a") })).state;
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc("n") })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "a" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "n" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "n" })).state; // all able units acted
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: "gm" })).state; // closes the round, refills the ledger
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state; // a fresh turn next round
    expect(checkActionUseLegality({ state: s, intent: attack("a", "n"), actor: "a" })).toEqual({ ok: true, value: undefined });
  });

  describe("Quick Tech: a different option each time (Core p.69), the attack-shaped Invade route", () => {
    const scan: EncounterIntent = { type: "request_activate", actor: "a", action: "act_scan" };
    const invade: EncounterIntent = { type: "request_attack", attacker: "a", target: { kind: "unit", id: "b" }, accuracy: 0, tech: true, weapon: "act_invade" };
    /** Stamp the ledger the way the referee does for a Quick Tech use: the `quick_tech` spend plus its zero-point per-option slot. */
    const stampQuickTech = (s: EncounterState, intent: EncounterIntent): EncounterState => {
      s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "quick_tech" })).state;
      const optionKey = quickTechOptionLedgerId(intent, "quick_tech");
      if (optionKey !== undefined) s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 0, actionId: optionKey })).state;
      return s;
    };

    test("Scan then Invade is legal (two different options)", () => {
      const s = stampQuickTech(arena(["a", "b"], "a"), scan);
      expect(checkActionUseLegality({ state: s, intent: invade, actor: "a" })).toEqual({ ok: true, value: undefined });
    });

    test("Invade then Invade is refused (the same option twice)", () => {
      const s = stampQuickTech(arena(["a", "b"], "a"), invade);
      const v = checkActionUseLegality({ state: s, intent: invade, actor: "a" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("Quick Tech option");
    });
  });
});

describe("checkActionAvailable — the single shared usability predicate for action-usage grains (action-usage-limits Phase 2, decisions/0072)", () => {
  test("turn grain: delegates to the SAME once-per-turn ledger checkActionUseLegality reads", () => {
    let s = arena(["a", "b"], "a");
    expect(checkActionAvailable({ state: s, actor: "a", actionId: "skirmish", grain: "turn" })).toEqual({ ok: true, value: undefined });
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    const v = checkActionAvailable({ state: s, actor: "a", actionId: "skirmish", grain: "turn" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already used this action this turn");
  });

  test("turn grain: inert when nobody is acting / a different actor is acting (mirrors checkBudget's idle allowance)", () => {
    const s = arena(["a", "b"]); // no turn sequenced
    expect(checkActionAvailable({ state: s, actor: "a", actionId: "x", grain: "turn" })).toEqual({ ok: true, value: undefined });
  });

  test("round grain: legal on the 1st use, REJECTED on the 2nd — reads activation.actionRoundUses", () => {
    let s = arena(["a", "b"]);
    expect(checkActionAvailable({ state: s, actor: "a", actionId: "x", grain: "round" })).toEqual({ ok: true, value: undefined });
    s = unwrap(applyEncounter(s, { type: "spend_action_use", actorId: "gm", combatantId: "a", actionId: "x", grain: "round" })).state;
    const v = checkActionAvailable({ state: s, actor: "a", actionId: "x", grain: "round" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already used this action this round");
  });

  test("round grain: a synthetic max lifts the cap", () => {
    let s = arena(["a"]);
    s = unwrap(applyEncounter(s, { type: "spend_action_use", actorId: "gm", combatantId: "a", actionId: "x", grain: "round" })).state;
    expect(checkActionAvailable({ state: s, actor: "a", actionId: "x", grain: "round", max: 2 })).toEqual({ ok: true, value: undefined });
  });

  test("scene grain: legal on the 1st use, REJECTED on the 2nd — reads current.resources", () => {
    let s = arena(["a"]);
    expect(checkActionAvailable({ state: s, actor: "a", actionId: "x", grain: "scene" })).toEqual({ ok: true, value: undefined });
    s = unwrap(applyEncounter(s, { type: "spend_action_use", actorId: "gm", combatantId: "a", actionId: "x", grain: "scene" })).state;
    const v = checkActionAvailable({ state: s, actor: "a", actionId: "x", grain: "scene" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("already spent this action for the encounter");
  });

  test("round grain is cleared by end_round; scene grain is NOT (scene = encounter, no in-encounter reset)", () => {
    let s = emptyEncounter("e", "e");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a") })).state;
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc("n") })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action_use", actorId: "gm", combatantId: "a", actionId: "x", grain: "round" })).state;
    s = unwrap(applyEncounter(s, { type: "spend_action_use", actorId: "gm", combatantId: "a", actionId: "y", grain: "scene" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "a" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "n" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "n" })).state; // all able units acted
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: "gm" })).state; // closes the round
    expect(checkActionAvailable({ state: s, actor: "a", actionId: "x", grain: "round" })).toEqual({ ok: true, value: undefined });
    const scene = checkActionAvailable({ state: s, actor: "a", actionId: "y", grain: "scene" });
    expect(scene.ok).toBe(false);
  });

  test("an unknown actor reads as full (absent = 0 consumed) for round/scene grains", () => {
    const s = arena(["a"]);
    expect(checkActionAvailable({ state: s, actor: "ghost", actionId: "x", grain: "round" })).toEqual({ ok: true, value: undefined });
    expect(checkActionAvailable({ state: s, actor: "ghost", actionId: "x", grain: "scene" })).toEqual({ ok: true, value: undefined });
  });

  // The `"limited"` grain: the SAME `current.affordanceState`-backed consumed-count read as
  // `"scene"`, and since `affordance-table` Phase 3.1 the same flat table too — the two key
  // schemes (weapon instance keys vs. affordance keys) are disjoint, so the grains stay distinct
  // at the CALLER rather than in the storage. `checkLimited` is the pre-dice-ladder wrapper a real
  // weapon gate calls; these lower-level tests exercise the grain itself directly.
  test("limited grain: legal below the cap, REJECTED at/above it — the SAME ledger `scene` reads, keyed by a weapon instance key", () => {
    let s = arena(["a"]);
    expect(checkActionAvailable({ state: s, actor: "a", actionId: "m:0", grain: "limited", max: 3 })).toEqual({ ok: true, value: undefined });
    s = withUses(s, "a", { "m:0": 2 });
    expect(checkActionAvailable({ state: s, actor: "a", actionId: "m:0", grain: "limited", max: 3 })).toEqual({ ok: true, value: undefined });
    s = withUses(s, "a", { "m:0": 3 });
    const v = checkActionAvailable({ state: s, actor: "a", actionId: "m:0", grain: "limited", max: 3 });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("out of charges");
    // `affordance-table` Phase 3.1 collapsed the two prefixed `current.resources` namespaces into
    // ONE flat `current.affordanceState` table, so the SAME key now answers both grains — the
    // grains stay distinct at the CALLER (which fact is being counted), not in the storage. The
    // key schemes are disjoint in practice: `m:0` is a weapon instance key and could never also
    // be a granted affordance key.
    expect(checkActionAvailable({ state: s, actor: "a", actionId: "m:0", grain: "scene", max: 3 })).toEqual({ ok: false, error: expect.stringContaining("already spent") });
  });

  test("limited grain: round-boundary is irrelevant — it is NOT cleared by end_round (scene = encounter)", () => {
    let s = emptyEncounter("e", "e");
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a") })).state;
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc("n") })).state;
    s = withUses(s, "a", { "m:0": 1 });
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "a" })).state;
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "n" })).state;
    s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "n" })).state;
    s = unwrap(applyEncounter(s, { type: "end_round", actorId: "gm" })).state;
    const v = checkActionAvailable({ state: s, actor: "a", actionId: "m:0", grain: "limited", max: 1 });
    expect(v.ok).toBe(false);
  });
});

// ── the attack-side weapon-on-loadout wall, mirroring checkBarrageOpener. Reuses the
// `loadout`/`wp` fixtures the Barrage tests above already built (a 2-combatant arena, "a"/"t").

describe("checkAttackWeapon — the attack-side weapon-on-loadout wall (resolved decisions 1+3)", () => {
  test("a named weapon on the frozen loadout is ALLOWED", () => {
    expect(checkAttackWeapon({ state: loadout([wp("w1"), wp("w2")]), attacker: "a", weapon: "w1" })).toEqual({ ok: true, value: undefined });
  });

  test("an unknown weapon key is REJECTED — hard reject, before any dice", () => {
    const v = checkAttackWeapon({ state: loadout([wp("w1")]), attacker: "a", weapon: "ghost" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no weapon");
  });

  test("the unknown-key reject carries the candidate list (key-discovery)", () => {
    const twoMounts = loadout([wp("mw_rifle", { instanceId: "0:0" }), wp("mw_rifle", { instanceId: "1:0" })]);
    const v = checkAttackWeapon({ state: twoMounts, attacker: "a", weapon: "mw_rifle" });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("no weapon");
      expect(v.error).toContain("0:0 (mw_rifle, mount 1 slot 1)");
      expect(v.error).toContain("1:0 (mw_rifle, mount 2 slot 1)");
    }
  });

  test("a WEAPONLESS mech naming any key is ALLOWED (the resolver's fallback strike still resolves)", () => {
    expect(checkAttackWeapon({ state: loadout([]), attacker: "a", weapon: "__fallback__" }).ok).toBe(true);
  });

  test("a built-in melee-action id (Ram) is ALLOWED even though it's not a loadout entry", () => {
    expect(checkAttackWeapon({ state: loadout([wp("w1"), wp("w2")]), attacker: "a", weapon: "act_ram" }).ok).toBe(true);
  });

  test("OMITTED --weapon on a WEAPONLESS mech is ALLOWED (selectWeapon's FALLBACK_WEAPON strike)", () => {
    expect(checkAttackWeapon({ state: loadout([]), attacker: "a" })).toEqual({ ok: true, value: undefined });
  });

  test("OMITTED --weapon on a SOLE-weapon mech is ALLOWED (selectWeapon auto-selects it)", () => {
    expect(checkAttackWeapon({ state: loadout([wp("w1")]), attacker: "a" })).toEqual({ ok: true, value: undefined });
  });

  test("OMITTED --weapon on a 2+-weapon mech is REJECTED — never 'whichever is first'", () => {
    const v = checkAttackWeapon({ state: loadout([wp("w1"), wp("w2")]), attacker: "a" });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("2 weapons");
      expect(v.error).toContain("--weapon");
    }
  });

  test("the multi-weapon-omitted reject carries the candidate list (key-discovery)", () => {
    const twoMounts = loadout([wp("mw_rifle", { instanceId: "0:0" }), wp("mw_rifle", { instanceId: "1:0" })]);
    const v = checkAttackWeapon({ state: twoMounts, attacker: "a" });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("0:0 (mw_rifle, mount 1 slot 1)");
      expect(v.error).toContain("1:0 (mw_rifle, mount 2 slot 1)");
    }
  });

  test("an unknown attacker is NOT gated here (a missing-combatant reject belongs to the range wall alongside it)", () => {
    expect(checkAttackWeapon({ state: loadout([wp("w1"), wp("w2")]), attacker: "ghost" })).toEqual({ ok: true, value: undefined });
  });

  // An EXPLICIT ref to a destroyed weapon must hard-reject before any dice — it must not
  // silently fall through to
  // `selectWeapon`'s live-sibling/FALLBACK swap. Scoped to the named-ref branch ONLY; the
  // unnamed auto-select/fallback path is untouched (still silently skips destroyed weapons).
  test("a NAMED destroyed weapon is REJECTED — hard reject naming the weapon and 'destroyed'", () => {
    let s = loadout([wp("w1"), wp("w2")]);
    s = withResources(s, "a", { "destroyed:w1": 1 });
    const v = checkAttackWeapon({ state: s, attacker: "a", weapon: "w1" });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("w1");
      expect(v.error).toContain("destroyed");
    }
  });

  test("a NAMED live sibling of a destroyed weapon is still ALLOWED", () => {
    let s = loadout([wp("w1"), wp("w2")]);
    s = withResources(s, "a", { "destroyed:w1": 1 });
    expect(checkAttackWeapon({ state: s, attacker: "a", weapon: "w2" })).toEqual({ ok: true, value: undefined });
  });

  test("OMITTED --weapon on a SOLE (now-destroyed) weapon is UNCHANGED — still ALLOWED (selectWeapon's own exclusion/fallback is the only thing that can skip it, not this wall)", () => {
    let s = loadout([wp("w1")]);
    s = withResources(s, "a", { "destroyed:w1": 1 });
    expect(checkAttackWeapon({ state: s, attacker: "a" })).toEqual({ ok: true, value: undefined });
  });
});

describe("checkWeaponRecharge (`npc-turn-control` Phase 3 — the resolve-path half of the shared usability predicate)", () => {
  const RECHARGE_RIFLE: WeaponProfile = {
    id: "w_recharge_rifle",
    name: "Recharge Rifle",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    recharge: 4,
    instanceId: "npc:0",
  };

  const PLAIN_RIFLE: WeaponProfile = {
    id: "w_plain_rifle",
    name: "Plain Rifle",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    instanceId: "npc:1",
  };

  function gunner(id: string, weapons: WeaponProfile[], discharged?: Record<string, true>): Combatant {
    return {
      id,
      kind: "npc",
      name: id,
      base: { allegiance: "npc", maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, weapons },
      // Seeds BOTH discharge ledgers — the map and its `current.affordanceState` twin — because
      // `applyResolved`'s `discharge_set` case writes both in one step (`affordance-table` Phase
      // 1.4); a fixture with only one half models a state no fire can reach, and
      // `checkWeaponRecharge` reads the ledger as of Phase 2.1.
      current: {
        hp: 10,
        heat: 0,
        ...(discharged !== undefined
          ? { discharged, affordanceState: Object.fromEntries(Object.keys(discharged).map((k) => [k, { discharged: true }])) }
          : {}),
      },
      statuses: [],
      pos: null,
    };
  }

  function arenaOf(a: Combatant): EncounterState {
    const s = emptyEncounter("enc", "Arena", "2d-hex");
    return { ...s, combatants: { [a.id]: a }, order: [a.id] };
  }

  test("a Recharge-tagged weapon NOT discharged is ALLOWED", () => {
    const s = arenaOf(gunner("a", [RECHARGE_RIFLE]));
    expect(checkWeaponRecharge({ state: s, attacker: "a", weapon: "npc:0" })).toEqual({ ok: true, value: undefined });
  });

  test("a Recharge-tagged weapon that IS discharged is REJECTED", () => {
    const s = arenaOf(gunner("a", [RECHARGE_RIFLE], { "npc:0": true }));
    const v = checkWeaponRecharge({ state: s, attacker: "a", weapon: "npc:0" });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("discharged");
      expect(v.error).toContain("Recharge 4+");
    }
  });

  test("a weapon carrying no Recharge tag is NEVER gated, even if (implausibly) its key is marked discharged", () => {
    const s = arenaOf(gunner("a", [PLAIN_RIFLE], { "npc:1": true }));
    expect(checkWeaponRecharge({ state: s, attacker: "a", weapon: "npc:1" })).toEqual({ ok: true, value: undefined });
  });

  test("no --weapon named ⇒ selects the attacker's first frozen weapon (the same selectWeapon fallback the range gates use)", () => {
    const s = arenaOf(gunner("a", [RECHARGE_RIFLE], { "npc:0": true }));
    expect(checkWeaponRecharge({ state: s, attacker: "a" }).ok).toBe(false);
  });

  test("an unknown attacker is NOT gated here (a missing-combatant reject belongs to the range wall alongside it)", () => {
    const s = emptyEncounter("enc", "Arena", "2d-hex");
    expect(checkWeaponRecharge({ state: s, attacker: "ghost", weapon: "npc:0" })).toEqual({ ok: true, value: undefined });
  });
});

// ── Loading — the resolve-path fire gate ─────────────────────────────────────────────

describe("checkLoaded — the Loading fire gate (`weapon-tag-mechanics` Phase 1)", () => {
  const LOADING_RIFLE: WP = { id: "w_loading_rifle", name: "Thumper Cannon", damage: { count: 2, sides: 6, bonus: 0, type: "explosive" }, ap: false, overkill: false, reliable: 0, loading: true, instanceId: "m:0" };
  const PLAIN_RIFLE_2: WP = { id: "w_plain_rifle_2", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, instanceId: "m:1" };

  test("a Loading weapon with ABSENT resource state is loaded (decisions/0036 sparse-delta convention)", () => {
    const s = loadout([LOADING_RIFLE]);
    expect(checkLoaded({ state: s, attacker: "a", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });

  test("a Loading weapon explicitly unloaded (loaded:<key> = 0) is REJECTED", () => {
    const s = withResources(loadout([LOADING_RIFLE]), "a", { "loaded:m:0": 0 });
    const v = checkLoaded({ state: s, attacker: "a", weapon: "m:0" });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("not loaded");
      expect(v.error).toContain("Stabilize");
    }
  });

  test("a Loading weapon reloaded (loaded:<key> = 1) is allowed again", () => {
    const s = withResources(loadout([LOADING_RIFLE]), "a", { "loaded:m:0": 1 });
    expect(checkLoaded({ state: s, attacker: "a", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });

  test("a weapon carrying no Loading tag is NEVER gated, even if (implausibly) its key reads unloaded", () => {
    const s = withResources(loadout([PLAIN_RIFLE_2]), "a", { "loaded:m:1": 0 });
    expect(checkLoaded({ state: s, attacker: "a", weapon: "m:1" })).toEqual({ ok: true, value: undefined });
  });

  test("an unknown attacker is NOT gated here (a missing-combatant reject belongs to the range wall alongside it)", () => {
    const s = emptyEncounter("enc", "Arena", "2d-hex");
    expect(checkLoaded({ state: s, attacker: "ghost", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });
});

// ── Limited — the resolve-path fire gate, twin of checkLoaded/checkWeaponRecharge,
// delegating to `checkActionAvailable`'s "limited" grain. REAL content: `mw_fuel_rod_gun`
// (GMS, Main — Range 3/Threat 3, 1d3+2 Energy, `Limited {3}`), which ships in
// `@massif/lancer-data` (the same real weapon the CLI proof and `weaponProfile.test.ts` use).

describe("checkLimited — the Limited {N} fire gate (`action-usage-limits` Phase 3)", () => {
  const FUEL_ROD_GUN: WP = { id: "mw_fuel_rod_gun", name: "Fuel Rod Gun", damage: { count: 1, sides: 3, bonus: 2, type: "energy" }, ap: false, overkill: false, reliable: 0, limited: 3, instanceId: "m:0" };
  const PLAIN_RIFLE_3: WP = { id: "w_plain_rifle_3", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, instanceId: "m:1" };

  test("a Limited {3} weapon with ABSENT resource state has all 3 charges (decisions/0036 sparse-delta convention)", () => {
    const s = loadout([FUEL_ROD_GUN]);
    expect(checkLimited({ state: s, attacker: "a", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });

  test("a Limited {3} weapon with 2 of 3 charges spent (limited:<key> = 2) is still ALLOWED", () => {
    const s = withUses(loadout([FUEL_ROD_GUN]), "a", { "m:0": 2 });
    expect(checkLimited({ state: s, attacker: "a", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });

  test("a Limited {3} weapon with all 3 charges spent (limited:<key> = 3) is REJECTED", () => {
    const s = withUses(loadout([FUEL_ROD_GUN]), "a", { "m:0": 3 });
    const v = checkLimited({ state: s, attacker: "a", weapon: "m:0" });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("out of charges");
      expect(v.error).toContain("Limited 3");
    }
  });

  test("a weapon carrying no Limited tag is NEVER gated, even if (implausibly) its key reads spent", () => {
    const s = withUses(loadout([PLAIN_RIFLE_3]), "a", { "m:1": 99 });
    expect(checkLimited({ state: s, attacker: "a", weapon: "m:1" })).toEqual({ ok: true, value: undefined });
  });

  test("an unknown attacker is NOT gated here (a missing-combatant reject belongs to the range wall alongside it)", () => {
    const s = emptyEncounter("enc", "Arena", "2d-hex");
    expect(checkLimited({ state: s, attacker: "ghost", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });
});

describe("Barrage × Loading (`weapon-tag-mechanics` Phase 1, decision 1.5) — unloaded weapons never open, continue, or auto-offer", () => {
  test("checkBarrageOpener REJECTS opening with an unloaded Loading weapon", () => {
    const s = withResources(loadout([wp("w1", { loading: true }), wp("w2")]), "a", { "loaded:w1": 0 });
    const v = checkBarrageOpener(s, "a", "w1");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not loaded");
  });

  test("checkBarrageOpener ALLOWS opening with an unloaded weapon's sibling that IS loaded", () => {
    const s = withResources(loadout([wp("w1", { loading: true }), wp("w2")]), "a", { "loaded:w1": 0 });
    expect(checkBarrageOpener(s, "a", "w2").ok).toBe(true);
  });

  test("checkBarrageContinuation REJECTS continuing with a weapon left unloaded from a PAST turn (never fired THIS Barrage)", () => {
    const s = withResources(loadout([wp("w1"), wp("w2", { loading: true })]), "a", { "loaded:w2": 0 });
    const v = checkBarrageContinuation({ state: s, attackerId: "a", weapon: "w2", fired: ["w1"], mounts: ["w1", "w2"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not loaded");
  });

  test("hasLegalBarrageContinuation never offers an unloaded Loading weapon as the legal remaining shot (auto-close)", () => {
    const s = withResources(loadout([wp("w1"), wp("w2", { loading: true })]), "a", { "loaded:w2": 0 });
    // Both mounts committed, so only Loading keeps w2 out: no legal continuation, so the room auto-closes.
    expect(hasLegalBarrageContinuation(s, "a", { weapons: ["w1"], mounts: ["w1", "w2"] })).toBe(false);
  });

  test("hasLegalBarrageContinuation DOES offer a still-loaded Loading weapon", () => {
    const s = loadout([wp("w1"), wp("w2", { loading: true })]); // w2 absent ⇒ loaded (decisions/0036)
    expect(hasLegalBarrageContinuation(s, "a", { weapons: ["w1"], mounts: ["w1", "w2"] })).toBe(true);
  });
});

// ── Barrage × destroyed weapons ──────────────────────────────────────────────────────
//
// A weapon System Trauma destroyed can't be a Barrage primary OR a rider — excluded from the
// SAME `barrageLoadout` lookup all three Barrage walls share, exactly like an unloaded Loading
// weapon above.

describe("Barrage × destroyed weapons (`system-trauma-destruction` Phase 2) — a destroyed weapon can't be a primary or rider", () => {
  test("checkBarrageOpener REJECTS opening with a destroyed weapon (named explicitly, another weapon still on the loadout)", () => {
    const s = withResources(loadout([wp("w1"), wp("w2")]), "a", { "destroyed:w1": 1 });
    const v = checkBarrageOpener(s, "a", "w1");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no weapon");
  });

  test("checkBarrageOpener ALLOWS opening with a destroyed weapon's still-live sibling", () => {
    const s = withResources(loadout([wp("w1"), wp("w2")]), "a", { "destroyed:w1": 1 });
    expect(checkBarrageOpener(s, "a", "w2").ok).toBe(true);
  });

  test("checkBarrageContinuation REJECTS continuing with a weapon destroyed by System Trauma mid-fight", () => {
    const s = withResources(loadout([wp("w1"), wp("w2"), wp("w3")]), "a", { "destroyed:w2": 1 });
    const v = checkBarrageContinuation({ state: s, attackerId: "a", weapon: "w2", fired: ["w1"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no weapon");
  });

  test("hasLegalBarrageContinuation never offers a destroyed weapon as the legal remaining shot (auto-close)", () => {
    const s = withResources(loadout([wp("w1"), wp("w2")]), "a", { "destroyed:w2": 1 });
    // Only w2 remains un-fired, but it's destroyed — no legal continuation, so the room auto-closes.
    expect(hasLegalBarrageContinuation(s, "a", { weapons: ["w1"] })).toBe(false);
  });

  test("hasLegalBarrageContinuation DOES offer a still-intact weapon", () => {
    const s = loadout([wp("w1"), wp("w2")]);
    expect(hasLegalBarrageContinuation(s, "a", { weapons: ["w1"], mounts: ["w1", "w2"] })).toBe(true);
  });

  test("a mech whose ONLY weapon is destroyed reads as weaponless — falls into the pre-existing weaponless-fallback path", () => {
    const s = withResources(loadout([wp("w1")]), "a", { "destroyed:w1": 1 });
    expect(checkBarrageOpener(s, "a", "__fallback__").ok).toBe(true);
  });
});

// ── Ordnance ─────────────────────────────────────────────────────────────────────────

/** An activated `loadout` — `a` is placed mid-turn (a fresh, virgin `activate`-reset budget). */
function activatedLoadout(weapons: WeaponProfile[]): EncounterState {
  let s = loadout(weapons);
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
  return s;
}

describe("checkOrdnanceWindow — the derived turn-virgin predicate (decision 6)", () => {
  test("a fresh turn (right after activate) is virgin — window OPEN", () => {
    const s = arena(["a"], "a");
    expect(checkOrdnanceWindow(s, "a")).toBe(true);
  });

  test("any action-point spend (a Skirmish's spend_action) CLOSES the window", () => {
    let s = arena(["a"], "a");
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    expect(checkOrdnanceWindow(s, "a")).toBe(false);
  });

  test("Boost (spends move + ledgers 'boost') CLOSES the window", () => {
    let s = arena(["a"], "a");
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "a" })).state;
    expect(checkOrdnanceWindow(s, "a")).toBe(false);
  });

  // ── The COST-KEYED flips (`action-ordering-audit` Phase 1.3, tracker D1/D4) ─────────
  // Each "now open" below is paired with a "still closed" off the SAME fixture — a predicate
  // hardcoded to `true` passes the first half of every one of these and fails the second.

  test("Overcharge LEAVES the window open — it costs heat, not an action (D1) — but a Skirmish after it still CLOSES it", () => {
    let s = arena(["a"], "a");
    s = unwrap(applyEncounter(s, { type: "grant_overcharge", actorId: "gm", combatantId: "a" })).state;
    // Sanity: Overcharge GRANTS a point, it never spends one. Under the old equality test that
    // raised `actions` to 3 and the `actionUses` stamp closed the window; both legs are gone.
    expect(s.activation.turn.phase === "acting" ? s.activation.turn.budget.actions : -1).toBe(ACTIONS_PER_TURN + 1);
    expect(s.activation.turn.phase === "acting" ? s.activation.turn.budget.actionUses : undefined).toEqual({ overcharge: 1 });
    expect(checkOrdnanceWindow(s, "a")).toBe(true);
    // …and the paired refusal, from the same fixture: the grant ABSORBS the following spend
    // (`actions` returns to ACTIONS_PER_TURN, byte-identical to pristine — D2's whole argument),
    // so only the spend counter can still see it.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    expect(s.activation.turn.phase === "acting" ? s.activation.turn.budget.actions : -1).toBe(ACTIONS_PER_TURN);
    expect(checkOrdnanceWindow(s, "a")).toBe(false);
  });

  test("a zero-point grant-only request_activate (Everest's Initiative shape) LEAVES the window open — but the Quick action it grants CLOSES it when actually spent", () => {
    let s = arena(["a"], "a");
    // The room's fold for a non-Protocol granted `request_activate`: a 0-point `spend_action`
    // carrying the composite ledger id. Before D4 this stamped `actionUses` and closed the
    // window on a row that spent nothing — the reported "a protocol blocks my Howitzer" bug.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 0, actionId: "everest_initiative" })).state;
    expect(s.activation.turn.phase === "acting" ? s.activation.turn.budget.actionUses : undefined).toEqual({ "everest_initiative": 1 });
    expect(checkOrdnanceWindow(s, "a")).toBe(true); // `actionUses` is stamped and DELIBERATELY unread (D4)
    // Paired refusal: spending the granted point closes it like any other spend.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    expect(checkOrdnanceWindow(s, "a")).toBe(false);
  });

  test("an earmarked FREE Boost leaves the window open; a PAID Boost closes it (D1's knowing divergence, both halves)", () => {
    // Plant the earmark through the same key helper the engine writes (`grant_free_action_use`).
    const earmarked = unwrap(
      applyEncounter(arena(["a"], "a"), {
        type: "apply_resolved",
        actorId: "gm",
        steps: [{ op: "resource_delta", target: "a", key: freeActionUseKey("boost"), delta: 1 }],
        kind: "test_seed",
      }),
    ).state;
    const free = unwrap(applyEncounter(earmarked, { type: "boost", actorId: "gm", combatantId: "a" })).state;
    expect(checkOrdnanceWindow(free, "a")).toBe(true);
    const paid = unwrap(applyEncounter(arena(["a"], "a"), { type: "boost", actorId: "gm", combatantId: "a" })).state;
    expect(checkOrdnanceWindow(paid, "a")).toBe(false);
  });

  test("nobody acting (idle / pre-A5) reads as OPEN — mirrors checkBudget's inert stance", () => {
    const s = arena(["a"]); // no `active` — turn.phase is idle
    expect(checkOrdnanceWindow(s, "a")).toBe(true);
  });

  test("Ordnance protocols-pinning — the load-bearing actionIdForIntent-null coincidence (decision 6): FAILS BY NAME (as Ordnance) if protocols are ever ledgered", () => {
    const s = arena(["a"], "a");
    // A protocol is modelled as a granted `request_activate` NOT in `QUICK_TECH_ACTIVATE_IDS` —
    // RAW's "excepting protocols" rides on `actionIdForIntent`'s EXPLICIT `isProtocolAction`
    // overlay lookup (so the room folds NO `spend_action` sibling, and the turn stays virgin).
    // The generic granted-activate case derives a non-null id BY DEFAULT, so an
    // unauthored/synthetic action id does NOT coincidentally read as a Protocol — it must
    // actually BE flagged protocol-activation in the overlay `isProtocolAction` consults, hence
    // `PROTOCOL_OVERLAY` here. Pin BOTH halves so a future change to either breaks THIS test,
    // screaming Ordnance:
    const protocolIntent: EncounterIntent = { type: "request_activate", actor: "a", action: "test_protocol_action" };
    expect(actionIdForIntent(protocolIntent, { overlay: PROTOCOL_OVERLAY })).toBeNull();
    expect(checkOrdnanceWindow(s, "a")).toBe(true); // therefore Ordnance's window survives a protocol untouched
  });
});

describe("checkOrdnance — the Ordnance fire gate (`weapon-tag-mechanics` Phase 3)", () => {
  const RAILGUN: WeaponProfile = {
    id: "mw_railgun",
    name: "Railgun",
    damage: { count: 1, sides: 6, bonus: 4, type: "kinetic" },
    ap: true,
    overkill: false,
    reliable: 0,
    ordnance: true,
    instanceId: "m:0",
  };
  const PLAIN_RIFLE_3: WeaponProfile = {
    id: "w_plain_rifle_3",
    name: "Rifle",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    instanceId: "m:1",
  };

  test("an Ordnance weapon fires on a fresh (virgin) turn", () => {
    const s = activatedLoadout([RAILGUN]);
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });

  test("an Ordnance weapon is REJECTED after ANY action-point spend this turn (a Skirmish)", () => {
    let s = activatedLoadout([RAILGUN]);
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    const v = checkOrdnance({ state: s, attacker: "a", weapon: "m:0" });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("Ordnance");
      expect(v.error).toContain("moves or takes any other action");
    }
  });

  test("an Ordnance weapon is REJECTED after a move (Boost)", () => {
    let s = activatedLoadout([RAILGUN]);
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "a" })).state;
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "m:0" }).ok).toBe(false);
  });

  test("an Ordnance weapon FIRES after Overcharge (which costs heat, not an action — D1) — and is still REJECTED once a Skirmish spends a point after it", () => {
    let s = activatedLoadout([RAILGUN]);
    s = unwrap(applyEncounter(s, { type: "grant_overcharge", actorId: "gm", combatantId: "a" })).state;
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "m:0" }).ok).toBe(true);
    // The paired refusal off the same fixture — the Overcharge grant absorbs the Skirmish's
    // point, so the remaining budget reads pristine and only `spent` still sees the spend.
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    const v = checkOrdnance({ state: s, attacker: "a", weapon: "m:0" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("Ordnance");
  });

  test("an Ordnance weapon fires as the turn's first action even via a Barrage-opener path (a bare virgin check, no Barrage state needed)", () => {
    const s = activatedLoadout([RAILGUN]);
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "m:0", midAttack: false }).ok).toBe(true);
  });

  test("a weapon carrying no Ordnance tag is NEVER gated, even mid-turn after other actions", () => {
    let s = activatedLoadout([PLAIN_RIFLE_3]);
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "a" })).state;
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "m:1" })).toEqual({ ok: true, value: undefined });
  });

  test("an unknown attacker is NOT gated here (mirrors checkLoaded's stance)", () => {
    const s = emptyEncounter("enc", "Arena", "2d-hex");
    expect(checkOrdnance({ state: s, attacker: "ghost", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });
});

describe("Barrage × Ordnance (`weapon-tag-mechanics` Phase 3, decision 7) — opener reads the turn LIVE; continuation reads the lock's SNAPSHOT", () => {
  test("checkOrdnance ALLOWS opening an Ordnance weapon on a virgin turn", () => {
    const s = activatedLoadout([wp("rail", { ordnance: true })]);
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "rail" }).ok).toBe(true);
  });

  test("checkOrdnance REJECTS opening an Ordnance weapon once the turn is dirty (a Skirmish already spent a point)", () => {
    let s = activatedLoadout([wp("rail", { ordnance: true })]);
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "rail" }).ok).toBe(false);
  });

  test("a CONTINUATION shot stays LEGAL via the snapshot even though the opener's Full action already closed the live window", () => {
    let s = activatedLoadout([wp("w1"), wp("rail", { ordnance: true })]);
    const ordnanceWindow = checkOrdnanceWindow(s, "a"); // true — captured BEFORE the Full charge, exactly as the room does
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 2, actionId: "barrage" })).state;
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: "gm", combatantId: "a", action: "barrage", weapon: "w1", ordnanceWindow })).state;
    expect(checkOrdnanceWindow(s, "a")).toBe(false); // sanity: the LIVE window is indeed closed now
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "rail", midAttack: true }).ok).toBe(true);
  });

  test("a CONTINUATION shot is REJECTED when the Barrage itself opened on an already-dirty turn (the snapshot is honest, not a rubber stamp)", () => {
    let s = activatedLoadout([wp("w1"), wp("rail", { ordnance: true })]);
    s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "a" })).state; // dirty BEFORE the Barrage opens
    const ordnanceWindow = checkOrdnanceWindow(s, "a"); // false — captured honestly
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 2, actionId: "barrage" })).state;
    s = unwrap(applyEncounter(s, { type: "open_attack", actorId: "gm", combatantId: "a", action: "barrage", weapon: "w1", ordnanceWindow })).state;
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "rail", midAttack: true }).ok).toBe(false);
  });

  test("a NON-continuation call still reads the LIVE window, not any stale snapshot", () => {
    let s = activatedLoadout([wp("rail", { ordnance: true })]);
    s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "rail" }).ok).toBe(false); // midAttack omitted ⇒ live check
  });
});

describe("checkOrdnanceEngagement — pairwise, never the Engaged STATUS (decision 8)", () => {
  const RAIL2: WeaponProfile = {
    id: "mw_railgun",
    name: "Railgun",
    damage: { count: 1, sides: 6, bonus: 4, type: "kinetic" },
    ap: true,
    overkill: false,
    reliable: 0,
    ordnance: true,
    instanceId: "m:0",
  };
  const PLAIN2: WeaponProfile = {
    id: "w_plain",
    name: "Rifle",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
    ap: false,
    overkill: false,
    reliable: 0,
    instanceId: "m:1",
  };

  /** A square-grid arena: attacker `a` (pc) at (0,0), `adjacent` (npc, hostile) at (1,0) — Chebyshev-adjacent — and `distant` (npc, hostile) at (5,0) — not adjacent. */
  function engagementArena(weapons: WeaponProfile[]): EncounterState {
    let s: EncounterState = emptyEncounter("e", "e", "2d-square");
    const attacker: Combatant = { ...mech("a"), base: { ...mech("a").base, weapons }, pos: squareCell(0, 0) };
    const adjacent = { ...npc("adjacent"), pos: squareCell(1, 0) };
    const distant = { ...npc("distant"), pos: squareCell(5, 0) };
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attacker })).state;
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: adjacent })).state;
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: distant })).state;
    return s;
  }

  test("an Ordnance weapon REJECTS targeting a unit adjacent+hostile to the attacker", () => {
    const s = engagementArena([RAIL2]);
    const v = checkOrdnanceEngagement({ state: s, attacker: "a", target: "adjacent", weapon: "m:0" });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("Ordnance");
      expect(v.error).toContain("engagement");
    }
  });

  test("an Ordnance weapon ALLOWS targeting a hostile that is NOT adjacent to the attacker", () => {
    const s = engagementArena([RAIL2]);
    expect(checkOrdnanceEngagement({ state: s, attacker: "a", target: "distant", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });

  test("a weapon carrying no Ordnance tag is never gated by engagement", () => {
    const s = engagementArena([PLAIN2]);
    expect(checkOrdnanceEngagement({ state: s, attacker: "a", target: "adjacent", weapon: "m:1" })).toEqual({ ok: true, value: undefined });
  });

  test("engagement is PAIRWISE, never the Engaged STATUS: the attacker IS Engaged (by `adjacent`) but firing at the non-adjacent `distant` target is still legal", () => {
    // If this gate ever regressed to reading a blanket `Engaged` status off the attacker
    // instead of the pairwise attacker↔target fact, this would wrongly reject (decision 8).
    const s = engagementArena([RAIL2]);
    expect(checkOrdnanceEngagement({ state: s, attacker: "a", target: "distant", weapon: "m:0" }).ok).toBe(true);
  });

  test("an unknown attacker is NOT gated here (mirrors checkLoaded's stance)", () => {
    const s = emptyEncounter("enc", "Arena", "2d-square");
    expect(checkOrdnanceEngagement({ state: s, attacker: "ghost", target: "t", weapon: "m:0" })).toEqual({ ok: true, value: undefined });
  });
});

// ── granted-action frequency + Protocol timing ───────────────────────────────────────

import { checkGrantedActionLegality, isProtocolAction, isTurnVirgin } from "./economy";
import { loadOverlay } from "./effects/loader";
import { spawnPilot } from "./spawn";

/** A single synthetic Protocol-tagged overlay entry — the SAME proof pattern the Ordnance
 * fixtures use (a hand-built fixture, no compendium/SEED_OVERLAY involvement), because no live
 * Protocol action exists in shipped data. */
const PROTOCOL_OVERLAY = loadOverlay([{ id: "test_protocol_action", effects: [{ kind: "action", activation: "protocol", effect: [] }] }]);

/**
 * Stamp frozen {@link Affordance} records onto combatant `id`'s base — the record-table successor
 * to the deleted `base.actionUsageCaps` map. Callers build the records with
 * `grantedAffordance`/`effectAffordance`, so the key is `affordanceKey`'s output by construction
 * and a fixture cannot disagree with the engine about how an id is spelled (`decisions/0176`).
 */
function withAffordances(s: EncounterState, id: string, affordances: readonly Affordance[]): EncounterState {
  const c = s.combatants[id]!;
  return { ...s, combatants: { ...s.combatants, [id]: { ...c, base: { ...c.base, affordances: [...affordances] } } } };
}

describe("isProtocolAction — Protocol-ness reads off the OVERLAY at gate time (decisions/0072 decision 5)", () => {
  test("an action with an authored Protocol effect reads true", () => {
    expect(isProtocolAction("a", "test_protocol_action", PROTOCOL_OVERLAY)).toBe(true);
  });
  test("an unauthored action id reads false — never a throw (unlike resolveActivate)", () => {
    expect(isProtocolAction("a", "no_such_action", PROTOCOL_OVERLAY)).toBe(false);
  });
  test("a real Quick-Tech action (act_scan) is not Protocol-activation", () => {
    expect(isProtocolAction("a", "act_scan")).toBe(false); // defaults to SEED_OVERLAY
  });
});

describe("checkGrantedActionLegality — the granted-request_activate sibling of checkActionUseLegality (decisions/0072 decisions 3/5/6)", () => {
  test("a granted action with no frozen cap and no Protocol overlay is unrestricted", () => {
    const s = arena(["a", "b"], "a");
    expect(checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" })).toEqual({ ok: true, value: undefined });
  });

  describe("round grain — routes to the shared checkActionAvailable predicate (decision 1)", () => {
    test("granted 1/round activate: legal for the first use this round", () => {
      let s = arena(["a", "b"], "a");
      s = withAffordances(s, "a", [grantedAffordance("sys", 0, { cap: { grain: "round", max: 1 } })]);
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" })).toEqual({ ok: true, value: undefined });
    });

    test("granted 1/round activate: rejected on a 2nd use in a round, legal after endRound", () => {
      // The guardian test: proves the round-grain frozen cap actually gates a SECOND use within
      // the same round, and that `endRound` reopens it — the round-grain contract, driven by a
      // granted action's OWN frozen descriptor.
      let s = emptyEncounter("e", "e");
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a") })).state;
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc("n") })).state;
      s = withAffordances(s, "a", [grantedAffordance("sys", 0, { cap: { grain: "round", max: 1 } })]);
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" })).toEqual({ ok: true, value: undefined });
      // Spend the granted action's round-grain use (the self-enforcing command, reading the SAME
      // frozen `max` both the gate and the stamp must read).
      s = unwrap(applyEncounter(s, { type: "spend_action_use", actorId: "gm", combatantId: "a", actionId: "sys:0", grain: "round", max: 1 })).state;
      const v = checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("already used");
      // End the turn/round — the round-grain ledger clears, reopening the granted action.
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "a" })).state;
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "n" })).state;
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "n" })).state;
      s = unwrap(applyEncounter(s, { type: "end_round", actorId: "gm" })).state;
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" })).toEqual({ ok: true, value: undefined });
    });
  });

  describe("scene grain — routes to the shared checkActionAvailable predicate, persists across endRound (scene = encounter)", () => {
    test("rejected on a 2nd use, and STILL rejected after endRound (no in-encounter reset)", () => {
      let s = arena(["a", "b"], "a");
      s = withAffordances(s, "a", [grantedAffordance("sys", 0, { cap: { grain: "scene", max: 1 } })]);
      s = unwrap(applyEncounter(s, { type: "spend_action_use", actorId: "gm", combatantId: "a", actionId: "sys:0", grain: "scene", max: 1 })).state;
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" }).ok).toBe(false);
    });
  });

  // A Limited pool sourced from the item-level `Limited N` carries `pool`,
  // and `checkGrantedActionLegality` must read the consumed-count resource off `pool ?? action`,
  // NOT the literal `action` id, or a pooled item's two ids would each independently read as
  // "fresh" even though the shared counter is exhausted.
  describe("charge pooling (`decisions/0123` D4) — the read side of the shared-counter guarantee", () => {
    test("a Limited pool with `pool` reads the SAME consumed count another id sharing that pool already spent", () => {
      let s = arena(["a", "b"], "a");
      // Two DISTINCT composite ids, one shared pool, mirroring Smoke Charges' grenade (`:0`) and
      // offset mine (`:1`) ids sharing one `Limited 3` counter.
      s = withAffordances(s, "a", [
        grantedAffordance("ms_pattern_a_smoke_charges", 0, { limited: { max: 3, pool: "ms_pattern_a_smoke_charges" } }),
        grantedAffordance("ms_pattern_a_smoke_charges", 1, { limited: { max: 3, pool: "ms_pattern_a_smoke_charges" } }),
      ]);
      // Spend the pool to its max via the FIRST id only.
      for (let i = 0; i < 3; i++) {
        s = unwrap(
          applyEncounter(s, {
            type: "spend_action_use",
            actorId: "gm",
            combatantId: "a",
            actionId: "ms_pattern_a_smoke_charges:0",
            grain: "scene",
            max: 3,
            pool: "ms_pattern_a_smoke_charges",
          }),
        ).state;
      }
      // The DISCRIMINATING read: the SECOND id (never itself spent) is ALSO rejected, because it
      // reads the SAME pooled counter. An unpooled/broken read would see this id's own key as
      // untouched (0/3) and wrongly allow it.
      const v = checkGrantedActionLegality({ state: s, actor: "a", action: "ms_pattern_a_smoke_charges:1" });
      expect(v.ok).toBe(false);
    });

    test("NEGATIVE TWIN: two ids with NO `pool` stay independent — spending one never blocks the other", () => {
      let s = arena(["a", "b"], "a");
      s = withAffordances(s, "a", [
        grantedAffordance("ms_stasis_bolt", 0, { cap: { grain: "scene", max: 1 } }),
        grantedAffordance("ms_stasis_bolt", 1, { cap: { grain: "scene", max: 1 } }),
      ]);
      s = unwrap(
        applyEncounter(s, { type: "spend_action_use", actorId: "gm", combatantId: "a", actionId: "ms_stasis_bolt:0", grain: "scene", max: 1 }),
      ).state;
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "ms_stasis_bolt:0" }).ok).toBe(false); // its own counter is spent
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "ms_stasis_bolt:1" }).ok).toBe(true); // the OTHER id's counter is untouched
    });
  });

  describe("Protocol start-of-turn timing (decision 5) — gated independent of any frequency cap", () => {
    test("legal on a fresh (virgin) turn, even with no cap at all", () => {
      const s = arena(["a", "b"], "a");
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "test_protocol_action", overlay: PROTOCOL_OVERLAY })).toEqual({
        ok: true,
        value: undefined,
      });
    });
    test("rejected after ANY point-costing action this turn (a Skirmish)", () => {
      let s = arena(["a", "b"], "a");
      s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
      const v = checkGrantedActionLegality({ state: s, actor: "a", action: "test_protocol_action", overlay: PROTOCOL_OVERLAY });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("Protocol");
    });
    test("rejected after a move (Boost)", () => {
      let s = arena(["a", "b"], "a");
      s = unwrap(applyEncounter(s, { type: "boost", actorId: "gm", combatantId: "a" })).state;
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "test_protocol_action", overlay: PROTOCOL_OVERLAY }).ok).toBe(false);
    });
    test("a NON-Protocol granted action is never gated by this window", () => {
      let s = arena(["a", "b"], "a");
      s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" })).toEqual({ ok: true, value: undefined });
    });

    // ── The reported defect, both ends (`action-ordering-audit` rot-check items 3 + 4b) ──
    // Pressing Everest's Initiative — a grant-only row that spends NOTHING — used to close the
    // Protocol window through the `actionUses` leg, so "Initiative, then Power Up" was refused.
    test("a zero-point grant-only activation before it (Initiative → Power Up) is now LEGAL — and a Skirmish before it is STILL refused", () => {
      let s = arena(["a", "b"], "a");
      s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 0, actionId: "everest_initiative" })).state;
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "test_protocol_action", overlay: PROTOCOL_OVERLAY })).toEqual({
        ok: true,
        value: undefined,
      });
      // Paired refusal, same fixture: a real point-costing action still closes the window even
      // though the grant already dirtied `actionUses`.
      s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 1, actionId: "skirmish" })).state;
      const v = checkGrantedActionLegality({ state: s, actor: "a", action: "test_protocol_action", overlay: PROTOCOL_OVERLAY });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("Protocol");
    });
  });

  describe("Protocol 1/turn carve-out (decision 6) — the protocol-safe sibling counter, never actionUses", () => {
    test("a Protocol's 1/turn cap: legal first use, REJECTED on a 2nd use the same turn", () => {
      let s = arena(["a", "b"], "a");
      s = withAffordances(s, "a", [effectAffordance("test_protocol_action", { cap: { grain: "turn", max: 1 } })]);
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "test_protocol_action", overlay: PROTOCOL_OVERLAY })).toEqual({
        ok: true,
        value: undefined,
      });
      // The room's protocol-safe fold: a 0-point spend_action carrying `protocolActionId`
      // (NEVER `actionId` — decision 6's carve-out).
      s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 0, protocolActionId: "test_protocol_action" })).state;
      const v = checkGrantedActionLegality({ state: s, actor: "a", action: "test_protocol_action", overlay: PROTOCOL_OVERLAY });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("already used this Protocol");
    });

    test("the protocol-safe spend does NOT touch actionUses — the turn-virgin window survives it", () => {
      let s = arena(["a", "b"], "a");
      s = withAffordances(s, "a", [effectAffordance("test_protocol_action", { cap: { grain: "turn", max: 1 } })]);
      s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 0, protocolActionId: "test_protocol_action" })).state;
      expect(isTurnVirgin(s, "a")).toBe(true);
      const budget = s.activation.turn.phase === "acting" ? s.activation.turn.budget : undefined;
      expect(Object.keys(budget?.actionUses ?? {})).toEqual([]); // untouched
      expect(budget?.protocolUses).toEqual({ test_protocol_action: 1 }); // the SIBLING ledger bumped instead
    });

    test("resets on the next activate (npc-multi-activation composition, decision 6)", () => {
      let s = emptyEncounter("e", "e");
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a") })).state;
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc("n") })).state;
      s = withAffordances(s, "a", [effectAffordance("test_protocol_action", { cap: { grain: "turn", max: 1 } })]);
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
      s = unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 0, protocolActionId: "test_protocol_action" })).state;
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "a" })).state;
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "n" })).state;
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "n" })).state;
      s = unwrap(applyEncounter(s, { type: "end_round", actorId: "gm" })).state;
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state; // a's fresh turn next round
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "test_protocol_action", overlay: PROTOCOL_OVERLAY })).toEqual({
        ok: true,
        value: undefined,
      });
    });
  });

  describe("every Protocol is once per turn, capped or not (RAW Core p.62, `protocol-ledger-raw-gaps` D1)", () => {
    // `ms_type_3_projected_shield`'s shape: a targeted Protocol with NO frozen cap — the case every
    // shipped Protocol is in, and which used to be repeatable without limit.
    const SHIELD = loadOverlay([
      { id: "ms_type_3_projected_shield", effects: [{ kind: "action", activation: "protocol", effect: [{ op: "add_status", status: "Shielded", target: "target" }] }] },
      // `ms_expanded_compartment`'s shape: one Protocol whose branches are a `choose`.
      { id: "ms_expanded_compartment", effects: [{ kind: "action", activation: "protocol", effect: [{ op: "choose", prompt: "compartment", options: [{ id: "hand_over", effect: [] }, { id: "take_back", effect: [] }] }] }] },
    ]);
    const carrying = () => withAffordances(arena(["a", "b"], "a"), "a", [grantedAffordance("ms_type_3_projected_shield", 0), grantedAffordance("ms_expanded_compartment", 0)]);
    const spendProtocol = (s: EncounterState, key: string) => unwrap(applyEncounter(s, { type: "spend_action", actorId: "gm", points: 0, protocolActionId: key })).state;

    test("uncapped: legal first, REFUSED after one use this turn, in either id shape", () => {
      let s = carrying();
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "ms_type_3_projected_shield:0", overlay: SHIELD })).toEqual({ ok: true, value: undefined });
      s = spendProtocol(s, "ms_type_3_projected_shield:0");
      for (const action of ["ms_type_3_projected_shield:0", "ms_type_3_projected_shield"]) {
        const v = checkGrantedActionLegality({ state: s, actor: "a", action, overlay: SHIELD });
        expect(v.ok).toBe(false);
        if (!v.ok) expect(v.error).toContain("already used this Protocol this turn (once per turn)");
      }
    });

    test("paired: a fresh turn accepts it again", () => {
      let s = emptyEncounter("e", "e");
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("a") })).state;
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc("n") })).state;
      s = withAffordances(s, "a", [grantedAffordance("ms_type_3_projected_shield", 0)]);
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
      s = spendProtocol(s, "ms_type_3_projected_shield:0");
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "a" })).state;
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "n" })).state;
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "n" })).state;
      s = unwrap(applyEncounter(s, { type: "end_round", actorId: "gm" })).state;
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "ms_type_3_projected_shield:0", overlay: SHIELD })).toEqual({ ok: true, value: undefined });
    });

    test("between turns mid-combat a Protocol is refused; before combat starts, and on its own turn, it is accepted (RAW Core p.62; game-night's off-turn Power Up)", () => {
      let s = withAffordances(arena(["a", "b"]), "a", [grantedAffordance("ms_type_3_projected_shield", 0)]);
      // Before combat: no unit has activated yet, so the idle tier is out-of-combat and open.
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "ms_type_3_projected_shield:0", overlay: SHIELD })).toEqual({ ok: true, value: undefined });
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "a" })).state;
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "ms_type_3_projected_shield:0", overlay: SHIELD })).toEqual({ ok: true, value: undefined });
      s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: "a" })).state;
      const v = checkGrantedActionLegality({ state: s, actor: "a", action: "ms_type_3_projected_shield:0", overlay: SHIELD });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("start of its own turn — no turn is open");
    });

    test("a choose-shaped Protocol's branches share one slot: hand over, then take back, is refused this turn", () => {
      const s = spendProtocol(carrying(), "ms_expanded_compartment:0");
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "ms_expanded_compartment:0", overlay: SHIELD }).ok).toBe(false);
    });

    test("an authored turn cap above 1 still raises the allowance", () => {
      let s = withAffordances(arena(["a", "b"], "a"), "a", [grantedAffordance("ms_type_3_projected_shield", 0, { cap: { grain: "turn", max: 2 } })]);
      s = spendProtocol(s, "ms_type_3_projected_shield:0");
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "ms_type_3_projected_shield:0", overlay: SHIELD }).ok).toBe(true);
      s = spendProtocol(s, "ms_type_3_projected_shield:0");
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "ms_type_3_projected_shield:0", overlay: SHIELD }).ok).toBe(false);
    });
  });

  test("Protocol-then-Ordnance guardian (decisions/0072 decisions 5/6): activate a Protocol, then fire an Ordnance weapon as the first point-costing action — still legal", () => {
    // A Protocol activation must never dirty the turn-virgin window Ordnance's firing window
    // depends on, even though Protocols are themselves hard-gated/ledgered.
    const s = activatedLoadout([wp("m", { ordnance: true })]);
    // 1. Legal to activate the Protocol on a fresh (virgin) turn.
    expect(checkGrantedActionLegality({ state: s, actor: "a", action: "test_protocol_action", overlay: PROTOCOL_OVERLAY })).toEqual({
      ok: true,
      value: undefined,
    });
    // 2. `actionIdForIntent` derives NO once-per-turn id for it (this synthetic fixture freezes
    //    no cap at all) — so the room folds no `spend_action` sibling against `actionUses`.
    const intent: EncounterIntent = { type: "request_activate", actor: "a", action: "test_protocol_action" };
    expect(actionIdForIntent(intent, { state: s, overlay: PROTOCOL_OVERLAY })).toBeNull();
    // 3. Therefore the turn stays virgin, and firing the Ordnance weapon as the FIRST
    //    point-costing action of the turn is still legal.
    expect(isTurnVirgin(s, "a")).toBe(true);
    expect(checkOrdnance({ state: s, attacker: "a", weapon: "m" })).toEqual({ ok: true, value: undefined });
  });

  // Pilot-gear's Limited charge cap rides this SAME wall — no new enforcement mechanism, just
  // `spawnPilot` freezing the item's own `tg_limited` onto the affordance record's `cap`
  // (`spawn/pilot.ts`'s `freezePilotGearActionCaps`). Proven end to end here with the REAL `pg_patch` compendium
  // item (Limited 1) — not a synthetic `withAffordances` stub — through a genuine
  // `spawnPilot` freeze, mirroring the round-grain "guardian" test above but for the pilot-gear
  // seam.
  describe("pilot-gear Limited charge cap (LL0 `authorable-tag-facets` Phase 2a) — the SAME wall, freeze-only extension", () => {
    const compendium = loadCoreCompendium();

    function footPilotWithGear(gear: string[]): PilotData {
      return {
        id: "p1",
        callsign: "GHOST",
        name: "On-Foot Pilot",
        level: 1,
        mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
        skills: {},
        talents: {},
        licenses: [],
        coreBonuses: [],
        gear,
        printedMechs: {},
        mechs: [],
        owner: "actor-1",
      };
    }

    test("spawnPilot freezes pg_patch's real Limited-1 cap onto pg_patch:0, and the gate reflects it live", () => {
      const spawned = spawnPilot({ combatantId: "a", pilotData: footPilotWithGear(["pg_patch"]), compendium });
      expect(spawned.ok).toBe(true);
      if (!spawned.ok) return;
      expect(spawned.value.base.affordances).toEqual([grantedAffordance("pg_patch", 0, { limited: { max: 1 }, name: "Patch" })]);

      let s = unwrap(applyEncounter(emptyEncounter("e", "e"), { type: "add_combatant", actorId: "gm", combatant: spawned.value })).state;
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npc("b") })).state;

      // First activation: legal (the frozen scene-grain cap has a fresh charge).
      expect(checkGrantedActionLegality({ state: s, actor: "a", action: "pg_patch:0" })).toEqual({ ok: true, value: undefined });

      // The room's live-activation fold (mirrored directly here): a scene-grain use spends via
      // the SAME self-enforcing `spend_action_use` command a mech's granted Limited action rides.
      s = unwrap(applyEncounter(s, { type: "spend_action_use", actorId: "gm", combatantId: "a", actionId: "pg_patch:0", grain: "scene", max: 1 })).state;

      // A SECOND activation (the "6th of a Limited-1" case, generalized: the 2nd use of a
      // Limited-1 item is already over cap) is hard-REJECTED — scene-grain has no in-encounter
      // reset, matching every other Limited cap (proven generically above).
      const v = checkGrantedActionLegality({ state: s, actor: "a", action: "pg_patch:0" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("pg_patch:0");
    });

    test("pg_stims (Limited 3) freezes max 3 — a distinct real item's cap value is read off ITS OWN tag, not hardcoded", () => {
      const spawned = spawnPilot({ combatantId: "a", pilotData: footPilotWithGear(["pg_stims"]), compendium });
      expect(spawned.ok).toBe(true);
      if (!spawned.ok) return;
      expect(spawned.value.base.affordances).toEqual([grantedAffordance("pg_stims", 0, { limited: { max: 3 }, name: "Stims" })]);
    });
  });
});


/** Stamp discharge flags onto combatant `id`'s per-affordance ledger — the ONE home for the flag. */
function withDischarged(s: EncounterState, id: string, keys: readonly string[]): EncounterState {
  const c = s.combatants[id]!;
  const affordanceState = { ...c.current.affordanceState, ...Object.fromEntries(keys.map((k) => [k, { discharged: true as const }])) };
  return { ...s, combatants: { ...s.combatants, [id]: { ...c, current: { ...c.current, affordanceState } } } };
}

describe("checkGrantedActionLegality — the granted-action Recharge gate (npc-features-fielded-roster Phase 3.1, RAW Core p.281)", () => {
  test("a Recharge-tagged granted action that is NOT discharged is legal", () => {
    let s = arena(["a", "b"], "a");
    s = withAffordances(s, "a", [grantedAffordance("sys", 0, { recharge: 6 })]);
    expect(checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" })).toEqual({ ok: true, value: undefined });
  });

  test("a Recharge-tagged granted action that IS discharged is REJECTED with the checkWeaponRecharge-style verdict text", () => {
    let s = arena(["a", "b"], "a");
    s = withAffordances(s, "a", [grantedAffordance("sys", 0, { recharge: 6 })]);
    s = withDischarged(s, "a", ["sys:0"]);
    const v = checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error).toContain("discharged (Recharge 6+)");
    }
  });

  test("discharged-but-no-recharge-target (an ordinary non-Recharge granted action) is untouched by this gate", () => {
    let s = arena(["a", "b"], "a");
    // "a" carries no frozen `recharge` at all — a discharged key with nothing to match it must
    // never trip this gate (it isn't a Recharge-tagged action in the first place).
    s = withDischarged(s, "a", ["sys:0"]);
    expect(checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" })).toEqual({ ok: true, value: undefined });
  });

  test("a mech's Loading/Limited gates are UNAFFECTED by this gate (control) — checkLoaded/checkLimited own those, not this function", () => {
    let s = arena(["a", "b"], "a");
    s = withAffordances(s, "a", [grantedAffordance("sys", 0, { recharge: 6 })]); // recharge-tagged, but not discharged
    // Loading/Limited legality is a SEPARATE wall (`checkLoaded`/`checkLimited`, weapon-keyed);
    // this gate only ever reads the record's `recharge` + the ledger's `discharged`, so an ordinary legal granted
    // action stays legal regardless of what those other walls would say about a weapon.
    expect(checkGrantedActionLegality({ state: s, actor: "a", action: "sys:0" })).toEqual({ ok: true, value: undefined });
  });
});

// ── Status-keyed action legality ─────────────────────────────────────────────────────

/** Stamp `name` onto `id`'s status list in `s` (fixture helper — mirrors every other
 * `{...combatant, statuses:[...]}` test fixture pattern in this suite). */
function withStatus(s: EncounterState, id: string, name: string): EncounterState {
  const c = s.combatants[id]!;
  return { ...s, combatants: { ...s.combatants, [id]: { ...c, statuses: [{ name, expiry: { kind: "until_removed" } as const }] } } };
}

describe("checkActorStatusLegality — the actor-side wall (Jammed legal-attack-set/tech, Stunned/Down-and-Out can't-act)", () => {
  test("an unstatused actor is unblocked for any shape", () => {
    const s = arena(["a", "b"], "a");
    expect(checkActorStatusLegality({ state: s, actor: "a", isAttack: true, weapon: "rifle" })).toEqual({ ok: true, value: undefined });
  });

  describe("Jammed", () => {
    test("Ram/Grapple/Improvised Attack stay legal (RAW's carved-out attack set)", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Jammed");
      for (const weapon of ["act_ram", "act_grapple", "act_improvised_attack"]) {
        expect(checkActorStatusLegality({ state: s, actor: "a", isAttack: true, weapon })).toEqual({ ok: true, value: undefined });
      }
    });

    test("any OTHER attack (a standard weapon shot, e.g. a rifle Skirmish) is rejected", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Jammed");
      const v = checkActorStatusLegality({ state: s, actor: "a", isAttack: true, weapon: "rifle" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("Improvised Attack, Grapple, or Ram");
    });

    test("a weapon-less attack (no --weapon named) is rejected too — Jammed's legal set is an allow-list, not a deny-list", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Jammed");
      expect(checkActorStatusLegality({ state: s, actor: "a", isAttack: true }).ok).toBe(false);
    });

    test("any TECH action is rejected outright, even Ram's weapon id (tech trumps the attack-set carve-out)", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Jammed");
      const v = checkActorStatusLegality({ state: s, actor: "a", isAttack: true, weapon: "act_ram", tech: true });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("tech actions");
    });

    test("a non-attack, non-tech verb (Stabilize) is NOT gated by Jammed", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Jammed");
      expect(checkActorStatusLegality({ state: s, actor: "a" })).toEqual({ ok: true, value: undefined });
    });
  });

  describe("Stunned / Down and Out — all actions rejected except the pinned Boot-Up exception", () => {
    test("Stunned rejects a standard attack", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Stunned");
      const v = checkActorStatusLegality({ state: s, actor: "a", isAttack: true, weapon: "rifle" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("Stunned");
    });

    test("Shut Down (the composite) ALSO rejects — isStunned(), never the literal 'Stunned' name", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Shut Down");
      expect(checkActorStatusLegality({ state: s, actor: "a", isAttack: true, weapon: "rifle" }).ok).toBe(false);
    });

    test("Down and Out rejects too", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Down and Out");
      expect(checkActorStatusLegality({ state: s, actor: "a" }).ok).toBe(false);
    });

    test("act_boot_up is EXCEPTED by pinned action id (the shutdown-bootup-selfdestruct contract)", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Stunned");
      expect(checkActorStatusLegality({ state: s, actor: "a", actionId: "act_boot_up" })).toEqual({ ok: true, value: undefined });
    });

    test("a DIFFERENT action id is still rejected while Stunned (the exception is narrow)", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Stunned");
      expect(checkActorStatusLegality({ state: s, actor: "a", actionId: "overcharge" }).ok).toBe(false);
    });

    // The exception set is pinned to EXACTLY these three ids: act_boot_up (covered above),
    // act_dismount, act_eject — RAW p.78's "pilots of Stunned mechs may still Mount, Dismount,
    // or Eject". act_mount gets NO exception: it is dispatched by the ON-FOOT pilot, never by
    // the Stunned mech actor this wall gates, so it never reaches this seam.
    test("act_dismount is EXCEPTED while Stunned (pilots-on-foot-combat's pinned id)", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Stunned");
      expect(checkActorStatusLegality({ state: s, actor: "a", actionId: "act_dismount" })).toEqual({ ok: true, value: undefined });
    });

    test("act_eject is EXCEPTED while Stunned (pilots-on-foot-combat's pinned id)", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Stunned");
      expect(checkActorStatusLegality({ state: s, actor: "a", actionId: "act_eject" })).toEqual({ ok: true, value: undefined });
    });

    test("act_mount is NOT excepted while Stunned — it is dispatched by the on-foot pilot, never this actor", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Stunned");
      expect(checkActorStatusLegality({ state: s, actor: "a", actionId: "act_mount" }).ok).toBe(false);
    });

    test("a representative non-excepted action id (Overcharge) rejects while Stunned, confirming the set isn't just 'any actionId'", () => {
      let s = arena(["a", "b"], "a");
      s = withStatus(s, "a", "Stunned");
      const v = checkActorStatusLegality({ state: s, actor: "a", actionId: "overcharge" });
      expect(v.ok).toBe(false);
      if (!v.ok) expect(v.error).toContain("Stunned");
    });
  });

  test("an unknown actor is unblocked (the caller's own existence check owns that message)", () => {
    const s = arena(["a"], "a");
    expect(checkActorStatusLegality({ state: s, actor: "ghost", isAttack: true, weapon: "rifle" })).toEqual({ ok: true, value: undefined });
  });
});

describe("checkReactionStatusLegality — the ONE reaction-status gate (Overwatch + Brace + content reactions)", () => {
  test("an unstatused actor may react", () => {
    const s = arena(["a", "b"], "a");
    expect(checkReactionStatusLegality(s, "a")).toEqual({ ok: true, value: undefined });
  });

  test("Jammed forbids all reactions", () => {
    let s = arena(["a", "b"], "a");
    s = withStatus(s, "a", "Jammed");
    const v = checkReactionStatusLegality(s, "a");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("no reactions");
  });

  test("Grappled forbids all reactions (decisions/0054's no-react half)", () => {
    let s = arena(["a", "b"], "a");
    s = withStatus(s, "a", "Grappled");
    expect(checkReactionStatusLegality(s, "a").ok).toBe(false);
  });

  test("Stunned forbids reactions too (RAW p.78: 'no actions or reactions')", () => {
    let s = arena(["a", "b"], "a");
    s = withStatus(s, "a", "Stunned");
    expect(checkReactionStatusLegality(s, "a").ok).toBe(false);
  });

  test("Braced forbids reactions (RAW p.73: 'you cannot take reactions until the end of your next turn')", () => {
    let s = arena(["a", "b"], "a");
    s = withStatus(s, "a", "Braced");
    const v = checkReactionStatusLegality(s, "a");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("Braced");
  });

  test("Slowed does NOT forbid reactions (only Boost is gated for Slowed)", () => {
    let s = arena(["a", "b"], "a");
    s = withStatus(s, "a", "Slowed");
    expect(checkReactionStatusLegality(s, "a")).toEqual({ ok: true, value: undefined });
  });
});

describe("checkJammedBenefitLegality — the target-side wall (beneficial tech, e.g. Bolster, can't reach a Jammed unit)", () => {
  test("a beneficial tech action targeting a Jammed unit is rejected, even from an ally", () => {
    let s = arena(["a", "b"], "a");
    s = withStatus(s, "b", "Jammed");
    const v = checkJammedBenefitLegality(s, "b");
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("Jammed");
  });

  test("an unstatused target is unblocked", () => {
    const s = arena(["a", "b"], "a");
    expect(checkJammedBenefitLegality(s, "b")).toEqual({ ok: true, value: undefined });
  });

  test("an unknown target is unblocked (the caller's own existence check owns that message)", () => {
    const s = arena(["a"], "a");
    expect(checkJammedBenefitLegality(s, "ghost")).toEqual({ ok: true, value: undefined });
  });
});

// ── the per-attacker tech-attack legality wall + the economy reading the frozen tech-attack
// activation. `legalTechAttackWeaponIds`/`actionIdForAttackLike` are imported right here,
// mirroring the file's own pattern of importing a symbol beside the describe block that
// exercises it. ─────────────────────────────────────────────────────────────────────
import { legalTechAttackWeaponIds, actionIdForAttackLike } from "./economy";

/** A mech `Combatant` carrying a frozen `techAttackActions` map. */
function techMech(id: string, techAttackActions: Record<string, { activation: "quick_tech" | "full_tech" }>): Combatant {
  const m = mech(id);
  return { ...m, base: { ...m.base, techAttackActions } };
}

/** One mech carrying Markerlight's frozen `full_tech` action, one bystander mech that carries none. */
function techArena(): EncounterState {
  let s = emptyEncounter("e", "e");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: techMech("carrier", { "ms_markerlight:0": { activation: "full_tech" } }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech("bystander") })).state;
  return s;
}

describe("legalTechAttackWeaponIds — widened to builtins ∪ the frozen techAttackActions keys, per-attacker (`system-granted-tech-attacks` D4)", () => {
  test("the builtin act_invade is admitted for every attacker, frozen or not", () => {
    const s = techArena();
    expect(legalTechAttackWeaponIds(s, "carrier").has("act_invade")).toBe(true);
    expect(legalTechAttackWeaponIds(s, "bystander").has("act_invade")).toBe(true);
  });

  test("a carrier's OWN frozen tech-attack id is admitted", () => {
    const s = techArena();
    expect(legalTechAttackWeaponIds(s, "carrier").has("ms_markerlight:0")).toBe(true);
  });

  // The anti-forgery direction is the whole point of the wall — a test that only proves
  // admission would pass even if the wall admitted everything.
  test("anti-forgery negative: a DIFFERENT attacker who does NOT carry the id is REJECTED", () => {
    const s = techArena();
    expect(legalTechAttackWeaponIds(s, "bystander").has("ms_markerlight:0")).toBe(false);
  });

  test("an attacker with no frozen techAttackActions at all admits ONLY the builtin set", () => {
    const s = arena(["a"]);
    const ids = legalTechAttackWeaponIds(s, "a");
    expect(ids.has("act_invade")).toBe(true);
    expect(ids.has("ms_markerlight:0")).toBe(false);
    expect(ids.size).toBe(1);
  });
});

describe("actionIdForAttackLike — a system-granted tech attack routes through the frozen activation, not the act_invade-only hardcode (`system-granted-tech-attacks` D6)", () => {
  test("a Full Tech system-granted tech attack derives 'full_tech', not the default 'skirmish'", () => {
    expect(actionIdForAttackLike({ weapon: "ms_markerlight:0", tech: true, techActivation: "full_tech" })).toBe("full_tech");
  });

  test("a Quick Tech system-granted tech attack derives 'quick_tech'", () => {
    expect(actionIdForAttackLike({ weapon: "ms_tracking_bug:0", tech: true, techActivation: "quick_tech" })).toBe("quick_tech");
  });

  // Positive control: the hardcoded Invade branch is untouched by the frozen-activation one.
  test("act_invade still derives 'quick_tech' via its own branch, even with no techActivation frozen (builtins are never frozen)", () => {
    expect(actionIdForAttackLike({ weapon: "act_invade", tech: true })).toBe("quick_tech");
  });

  test("tech: false ignores a present techActivation (defensive — shouldn't happen past the legality wall, but the derivation itself must not misfire)", () => {
    expect(actionIdForAttackLike({ weapon: "ms_markerlight:0", tech: false, techActivation: "full_tech" })).toBe("skirmish");
  });
});

describe("intentCost / actionIdForIntent — a Full Tech system-granted tech attack costs 2 points and stamps the full_tech ledger id (`system-granted-tech-attacks` D6)", () => {
  test("Markerlight (frozen full_tech) costs 2 points, labeled 'full (full tech)'", () => {
    const s = techArena();
    const intent: EncounterIntent = { type: "request_attack", attacker: "carrier", target: { kind: "unit", id: "bystander" }, accuracy: 0, tech: true, weapon: "ms_markerlight:0" };
    expect(intentCost(intent, undefined, s)).toEqual({ actor: "carrier", points: 2, reaction: false, label: "full (full tech)" });
  });

  test("gm_force mirrors the same 2-point cost (the GM override costs what it wraps)", () => {
    const s = techArena();
    const intent: EncounterIntent = { type: "gm_force", intent: { type: "request_attack", attacker: "carrier", target: { kind: "unit", id: "bystander" }, accuracy: 0, tech: true, weapon: "ms_markerlight:0" } };
    expect(intentCost(intent, undefined, s)).toEqual({ actor: "carrier", points: 2, reaction: false, label: "full (full tech)" });
  });

  test("Markerlight stamps 'full_tech' as the once-per-turn ledger id", () => {
    const s = techArena();
    const intent: EncounterIntent = { type: "request_attack", attacker: "carrier", target: { kind: "unit", id: "bystander" }, accuracy: 0, tech: true, weapon: "ms_markerlight:0" };
    expect(actionIdForIntent(intent, { state: s })).toBe("full_tech");
  });

  // Positive control (both cost and ledger id): without this, a change that broke ALL tech
  // attacks — e.g. routing everything through `full_tech` regardless of activation — would pass
  // every assertion above.
  test("positive control: act_invade (builtin Quick Tech) still costs 1 point and stamps 'quick_tech'", () => {
    const s = techArena();
    const intent: EncounterIntent = { type: "request_attack", attacker: "carrier", target: { kind: "unit", id: "bystander" }, accuracy: 0, tech: true, weapon: "act_invade" };
    expect(intentCost(intent, undefined, s)).toEqual({ actor: "carrier", points: 1, reaction: false, label: "quick (attack)" });
    expect(actionIdForIntent(intent, { state: s })).toBe("quick_tech");
  });
});

/**
 * The **cost earmark** (`grant_free_action_use`) — pricing side.
 *
 * **Every test here asserts a REFUSAL beside its grant, and that pairing is the whole point.**
 * A test that only asserts "the earmarked verb was free" would also pass against an unearmarked
 * sentinel handing out a raw +1 Quick point spendable on anything, so on its own it proves
 * nothing. The proof is "verb X free ∧ verb Y still charged, from the same single grant."
 */
describe("intentCost — cost earmarks (decisions/0119)", () => {
  /** Plant `n` earmarks of `verb` on `id`, through the same key helper the engine writes. */
  function withEarmark(args: { s: EncounterState; id: string; verb: EarmarkVerb; n?: number }): EncounterState {
    const { s, id, verb, n = 1 } = args;
    return unwrap(
      applyEncounter(s, {
        type: "apply_resolved",
        actorId: "gm",
        steps: [{ op: "resource_delta", target: id, key: freeActionUseKey(verb), delta: n }],
        kind: "test_seed",
      }),
    ).state;
  }

  test("a held `skirmish` earmark zeroes a plain weapon attack — AND leaves Stabilize charged", () => {
    const s = withEarmark({ s: arena(["a", "b"], "a"), id: "a", verb: "skirmish" });
    // The grant: the earmarked verb prices free, and NAMES the verb it burned.
    expect(intentCost(attack("a", "b"), undefined, s)).toMatchObject({
      actor: "a",
      points: 0,
      reaction: false,
      freeUseVerb: "skirmish",
    });
    // The refusal, from the SAME single grant: a different verb is untouched, and carries no
    // `freeUseVerb`, so nothing downstream will burn the earmark for it.
    const stabilize = intentCost({ type: "request_stabilize", actor: "a", primary: "cool" }, undefined, s);
    expect(stabilize.points).toBe(2);
    expect(stabilize.freeUseVerb).toBeUndefined();
  });

  test("with NO earmark held, the same attack is charged normally — the fixture is discriminating", () => {
    // Guards against the whole describe passing because `intentCost` went free for some
    // unrelated reason: identical intent, identical state minus the earmark.
    const cost = intentCost(attack("a", "b"), undefined, arena(["a", "b"], "a"));
    expect(cost.points).toBe(1);
    expect(cost.freeUseVerb).toBeUndefined();
  });

  test("an earmark belonging to ANOTHER combatant never discounts this one", () => {
    const s = withEarmark({ s: arena(["a", "b"], "a"), id: "b", verb: "skirmish" });
    expect(intentCost(attack("a", "b"), undefined, s).points).toBe(1);
  });

  test("a `ram` earmark frees Ram and leaves Grapple charged — the two are distinct verbs", () => {
    const s = withEarmark({ s: arena(["a", "b"], "a"), id: "a", verb: "ram" });
    const ram: EncounterIntent = { ...attack("a", "b"), weapon: "act_ram" } as EncounterIntent;
    const grapple: EncounterIntent = { ...attack("a", "b"), weapon: "act_grapple" } as EncounterIntent;
    expect(intentCost(ram, undefined, s)).toMatchObject({ points: 0, freeUseVerb: "ram" });
    expect(intentCost(grapple, undefined, s).points).toBe(1);
    expect(intentCost(grapple, undefined, s).freeUseVerb).toBeUndefined();
  });
});

/**
 * **The divergent-verb pin** — the load-bearing test of this whole primitive, and the one no
 * shipped carrier can produce.
 *
 * The earmark keys on the RAW VERB. The once-per-turn LEDGER id is a different space that
 * COLLAPSES Scan / Lock On / Bolster into a single `"quick_tech"`. Keying the earmark on the
 * ledger would mean a talent granting a free **Lock On** silently also pays for a **Scan**, a
 * **Bolster**, or an **Invade** — the exact over-grant the earmark exists to remove, one level
 * down.
 *
 * **Boost is the one verb where the two ids coincide**, so the flagship carrier (Everest's
 * Hyperspec Fuel Injector) hides this defect completely: a one-carrier implementation ships it
 * with every test in the repo green. This pin is what makes the divergence fail loudly instead,
 * and it asserts the CONSUMPTION path (`matchesEarmarkedVerb`, the one door), not merely the
 * schema enum.
 */
describe("matchesEarmarkedVerb — the verb/ledger divergence pin (decisions/0119 §3)", () => {
  const activate = (action: string): EncounterIntent => ({ type: "request_activate", actor: "a", action });

  test("`lock_on` matches ONLY Lock On — never its ledger-collapsed siblings Scan/Bolster", () => {
    expect(matchesEarmarkedVerb("lock_on", activate("act_lock_on"))).toBe(true);
    // The three refusals that ARE the point. All three collapse to `quick_tech` in the ledger,
    // so a ledger-keyed earmark would return true for every one of them.
    expect(matchesEarmarkedVerb("lock_on", activate("act_scan"))).toBe(false);
    expect(matchesEarmarkedVerb("lock_on", activate("act_bolster"))).toBe(false);
  });

  test("…and never Invade, which reaches the SAME `quick_tech` ledger id by the attack route", () => {
    const invade: EncounterIntent = { type: "request_attack", attacker: "a", target: { kind: "unit", id: "b" }, accuracy: 0, tech: true, weapon: "act_invade" };
    expect(matchesEarmarkedVerb("lock_on", invade)).toBe(false);
  });

  test("the collapse this pin guards against is REAL — all four intents share one ledger id", () => {
    // Without this, the pin above could pass vacuously (if the ids never collapsed, matching on
    // the ledger would have been harmless and there'd be nothing to guard). Measured, not assumed.
    const s = arena(["a", "b"], "a");
    expect(actionIdForIntent(activate("act_lock_on"), { state: s })).toBe("quick_tech");
    expect(actionIdForIntent(activate("act_scan"), { state: s })).toBe("quick_tech");
    expect(actionIdForIntent(activate("act_bolster"), { state: s })).toBe("quick_tech");
    expect(
      actionIdForIntent({ type: "request_attack", attacker: "a", target: { kind: "unit", id: "b" }, accuracy: 0, tech: true, weapon: "act_invade" }, { state: s }),
    ).toBe("quick_tech");
  });

  test("scan/bolster each match their own intent and no other — the divergence is symmetric", () => {
    expect(matchesEarmarkedVerb("scan", activate("act_scan"))).toBe(true);
    expect(matchesEarmarkedVerb("scan", activate("act_lock_on"))).toBe(false);
    expect(matchesEarmarkedVerb("bolster", activate("act_bolster"))).toBe(true);
    expect(matchesEarmarkedVerb("bolster", activate("act_scan"))).toBe(false);
  });

  test("`boost` matches NO intent — Boost is a domain command, consumed in the reducer", () => {
    // Documented behaviour, not an oversight: Boost never reaches `intentCost`. A reader tempted
    // to "fix" this by adding a Boost arm here would be adding a second, dead consumption site —
    // the live one is the `boost` reducer case.
    expect(matchesEarmarkedVerb("boost", activate("act_lock_on"))).toBe(false);
    expect(matchesEarmarkedVerb("boost", { type: "request_stabilize", actor: "a", primary: "cool" })).toBe(false);
  });

  test("a pricing-level end-to-end: a held `lock_on` earmark frees Lock On but NOT Scan", () => {
    // The matcher pin above is unit-level; this proves the same divergence survives all the way
    // through `intentCost`, which is where the discount is actually applied.
    let s = arena(["a", "b"], "a");
    s = unwrap(
      applyEncounter(s, {
        type: "apply_resolved",
        actorId: "gm",
        steps: [{ op: "resource_delta", target: "a", key: freeActionUseKey("lock_on"), delta: 1 }],
        kind: "test_seed",
      }),
    ).state;
    expect(intentCost(activate("act_lock_on"), undefined, s)).toMatchObject({ points: 0, freeUseVerb: "lock_on" });
    const scan = intentCost(activate("act_scan"), undefined, s);
    expect(scan.points).toBe(1);
    expect(scan.freeUseVerb).toBeUndefined();
  });
});

// ── Committed mounts, any-order fire, role-keyed rider (decisions/0049, 2026-09-24 amendment) ──
import { attackMounts, checkBarrageCommit, isRiderShot, mountKeyOf, pairedAuxRiderOf, weaponFireBlock } from "./economy";

describe("committed mounts — mountKeyOf / attackMounts / checkBarrageCommit", () => {
  test("mountKeyOf keys a slotted weapon by its mount index, an unmounted weapon by itself", () => {
    expect(mountKeyOf(AUX_RIDER_MOUNTS, "aux2")).toBe("mount:1");
    expect(mountKeyOf(AUX_RIDER_MOUNTS, "integrated:0")).toBe("integrated:0");
    expect(mountKeyOf(undefined, "w1")).toBe("w1");
  });

  test("attackMounts groups the loadout by mount key", () => {
    expect(attackMounts(auxRiderLoadout(), "a").map((m) => [m.key, m.weapons.map((w) => w.id)])).toEqual([
      ["mount:0", ["w1"]],
      ["mount:1", ["aux1", "aux2"]],
      ["mount:2", ["main2", "aux3"]],
    ]);
  });

  test("two mounts, the opener on one of them, commit legally", () => {
    expect(checkBarrageCommit({ state: auxRiderLoadout(), attackerId: "a", weapon: "aux3", mounts: ["mount:2", "mount:0"] }).ok).toBe(true);
  });

  test("the opener must sit on a committed mount", () => {
    const v = checkBarrageCommit({ state: auxRiderLoadout(), attackerId: "a", weapon: "w1", mounts: ["mount:1", "mount:2"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not on a committed mount");
  });

  test("zero, three, duplicate or unknown mounts are rejected", () => {
    const s = auxRiderLoadout();
    expect(checkBarrageCommit({ state: s, attackerId: "a", weapon: "w1", mounts: [] }).ok).toBe(false);
    expect(checkBarrageCommit({ state: s, attackerId: "a", weapon: "w1", mounts: ["mount:0", "mount:1", "mount:2"] }).ok).toBe(false);
    expect(checkBarrageCommit({ state: s, attackerId: "a", weapon: "w1", mounts: ["mount:0", "mount:0"] }).ok).toBe(false);
    expect(checkBarrageCommit({ state: s, attackerId: "a", weapon: "w1", mounts: ["mount:0", "mount:9"] }).ok).toBe(false);
  });

  test("a Superheavy's mount is committed alone, and the Superheavy opens", () => {
    const mounts: FrozenMount[] = [
      { type: "Heavy", slots: [{ weaponInstanceId: "sh" }] },
      { type: "Main", slots: [{ weaponInstanceId: "w1" }] },
    ];
    const s = loadoutWithMounts([wp("sh", { mount: "Superheavy" }), wp("w1")], mounts);
    expect(checkBarrageCommit({ state: s, attackerId: "a", weapon: "sh", mounts: ["mount:0"] }).ok).toBe(true);
    expect(checkBarrageCommit({ state: s, attackerId: "a", weapon: "sh", mounts: ["mount:0", "mount:1"] }).ok).toBe(false);
  });

  test("a mount whose every weapon is blocked (unloaded) can't be committed", () => {
    const mounts: FrozenMount[] = [
      { type: "Main", slots: [{ weaponInstanceId: "w1" }] },
      { type: "Main", slots: [{ weaponInstanceId: "ld" }] },
    ];
    let s = loadoutWithMounts([wp("w1"), wp("ld", { loading: true })], mounts);
    s = withResources(s, "a", { "loaded:ld": 0 });
    expect(weaponFireBlock({ state: s, attackerId: "a", weapon: "ld", ordnanceWindow: true })).toContain("not loaded");
    const v = checkBarrageCommit({ state: s, attackerId: "a", weapon: "w1", mounts: ["mount:0", "mount:1"] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("can fire");
  });
});

describe("declared-mount continuation and auto-close", () => {
  const declared: { mounts: string[] } = { mounts: ["mount:0", "mount:2"] };

  test("a weapon off the committed mounts is rejected even with a mount slot free", () => {
    const v = checkBarrageContinuation({ state: auxRiderLoadout(), attackerId: "a", weapon: "aux1", fired: ["w1"], ...declared });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("not on a committed mount");
  });

  test("the lock stays open until every fireable weapon on the committed mounts fired, in any order", () => {
    const s = auxRiderLoadout();
    expect(hasLegalBarrageContinuation(s, "a", { weapons: ["aux3"], ...declared })).toBe(true);
    expect(hasLegalBarrageContinuation(s, "a", { weapons: ["aux3", "w1"], ...declared })).toBe(true);
    expect(hasLegalBarrageContinuation(s, "a", { weapons: ["aux3", "w1", "main2"], ...declared })).toBe(false);
  });

  test("a blocked weapon doesn't hold the lock open", () => {
    let s = loadoutWithMounts(
      [wp("w1"), wp("main2", { loading: true }), wp("aux3", { mount: "Auxiliary" })],
      [
        { type: "Main", slots: [{ weaponInstanceId: "w1" }] },
        { type: "Main/Aux", slots: [{ weaponInstanceId: "main2" }, { weaponInstanceId: "aux3" }] },
      ],
    );
    s = withResources(s, "a", { "loaded:main2": 0 });
    const lock: { mounts: string[] } = { mounts: ["mount:0", "mount:1"] };
    expect(hasLegalBarrageContinuation(s, "a", { weapons: ["w1"], ...lock })).toBe(true); // aux3 can fire
    expect(hasLegalBarrageContinuation(s, "a", { weapons: ["w1", "aux3"], ...lock })).toBe(false); // main2 is unloaded
  });
});

describe("isRiderShot / pairedAuxRiderOf — the Aux is the rider when its Main also fires (Core p.70/p.71)", () => {
  const s = auxRiderLoadout();
  test("a Main is never the rider", () => {
    expect(isRiderShot({ state: s, attackerId: "a", fired: [], weaponKey: "main2" })).toBe(false);
    expect(isRiderShot({ state: s, attackerId: "a", fired: ["aux3"], weaponKey: "main2" })).toBe(false);
  });
  test("an Aux fired first is not stamped: the pairing isn't known until its Main fires", () => {
    expect(isRiderShot({ state: s, attackerId: "a", fired: [], weaponKey: "aux3" })).toBe(false);
    expect(pairedAuxRiderOf({ state: s, attackerId: "a", fired: [], weaponKey: "aux3" })).toBeUndefined();
  });
  test("a Main fired after its mount's Aux names that Aux as the rider", () => {
    expect(pairedAuxRiderOf({ state: s, attackerId: "a", fired: ["aux3"], weaponKey: "main2" })).toBe("aux3");
  });
  test("a Main fired first is the primary and its Aux the rider", () => {
    expect(pairedAuxRiderOf({ state: s, attackerId: "a", fired: [], weaponKey: "main2" })).toBeUndefined();
    expect(isRiderShot({ state: s, attackerId: "a", fired: ["main2"], weaponKey: "aux3" })).toBe(true);
    expect(pairedAuxRiderOf({ state: s, attackerId: "a", fired: ["main2"], weaponKey: "aux3" })).toBeUndefined();
  });
  test("on a two-Aux mount the first fired is the primary, the second the rider", () => {
    expect(isRiderShot({ state: s, attackerId: "a", fired: [], weaponKey: "aux2" })).toBe(false);
    expect(isRiderShot({ state: s, attackerId: "a", fired: ["aux2"], weaponKey: "aux1" })).toBe(true);
  });
  test("a shot on another mount doesn't pair with this one", () => {
    expect(isRiderShot({ state: s, attackerId: "a", fired: ["aux2"], weaponKey: "aux3" })).toBe(false);
    expect(pairedAuxRiderOf({ state: s, attackerId: "a", fired: ["aux2"], weaponKey: "main2" })).toBeUndefined();
  });
  test("an Aux whose Main can't fire (unloaded) fires alone as the primary", () => {
    let t = loadoutWithMounts(
      [wp("main2", { loading: true }), wp("aux3", { mount: "Auxiliary" })],
      [{ type: "Main/Aux", slots: [{ weaponInstanceId: "main2" }, { weaponInstanceId: "aux3" }] }],
    );
    t = withResources(t, "a", { "loaded:main2": 0 });
    expect(weaponFireBlock({ state: t, attackerId: "a", weapon: "main2", ordnanceWindow: true })).toBeDefined();
    expect(isRiderShot({ state: t, attackerId: "a", fired: [], weaponKey: "aux3" })).toBe(false);
  });
});

describe("intentCost reads the RAW core-action catalog (`intent-derived-tables` Phase 2)", () => {
  test("no bare core-action id disagrees on `cost` across the mech / npc / pilot tables — the premise a provenance-free price rests on", () => {
    const costs = new Map<string, Set<string>>();
    for (const [composite, action] of CORE_ACTION_CATALOG) {
      const bare = composite.slice(composite.indexOf(":") + 1);
      costs.set(bare, (costs.get(bare) ?? new Set()).add(action.cost));
    }
    const disagreeing = [...costs].filter(([, set]) => set.size > 1).map(([id]) => id);
    expect(disagreeing).toEqual([]);
  });

  test("every catalog-priced intent names a real catalog row", () => {
    for (const pricing of Object.values(INTENT_PRICING)) {
      if (pricing !== "hand") expect(CORE_ACTION_COST.has(pricing.id)).toBe(true);
    }
  });

  test("gm_force with Improvised Attack costs Full, like request_attack (developer ruling 2026-09-24)", () => {
    const force: EncounterIntent = { type: "gm_force", intent: { type: "request_attack", attacker: "a", target: { kind: "unit", id: "b" }, accuracy: 0, weapon: "act_improvised_attack" } };
    expect(intentCost(force)).toEqual({ actor: "a", points: 2, reaction: false, label: "full (improvised attack)" });
  });
});

describe("Superheavy Skirmish gate: the Leviathan Heavy Assault Cannon (Core p.134)", () => {
  // Real compendium spawn: the gate must read lancer-data's per-profile `skirmish: true` through
  // the freeze, not a hand-set fixture flag.
  const realCompendium = loadCoreCompendium();

  function drake(id: string, weaponId: string): Combatant {
    const pilot: PilotData = {
      id: `pilot-${id}`,
      callsign: id,
      name: id,
      level: 3,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {},
      talents: {},
      licenses: [{ id: "mf_drake", rank: 3 }],
      coreBonuses: [],
      gear: [],
      printedMechs: {},
      mechs: [
        {
          id: "m1",
          name: id,
          frameId: "mf_drake",
          activeLoadoutIndex: 0,
          loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Superheavy", slots: [{ weaponId }] }] }],
        },
      ],
      owner: null,
    };
    return { ...unwrap(spawnMech({ combatantId: id, pilotData: pilot, mechIdx: 0, compendium: realCompendium })), pos: hexCell(0, 0, 0) };
  }

  function arena(c: Combatant): EncounterState {
    return { ...emptyEncounter("enc", "Arena", "2d-hex"), combatants: { [c.id]: c }, order: [c.id] };
  }

  test("the Standard profile may Skirmish and Overwatch", () => {
    const s = arena(drake("a", "mw_leviathan_heavy_assault_cannon"));
    expect(checkSuperheavySkirmish({ state: s, attacker: "a", weapon: "0:0", verb: "skirmish" }).ok).toBe(true);
    expect(checkSuperheavySkirmish({ state: s, attacker: "a", weapon: "0:0", verb: "overwatch" }).ok).toBe(true);
    expect(checkSuperheavySkirmish({ state: s, attacker: "a", weapon: "0:0", profile: "mw_leviathan_heavy_assault_cannon__standard", verb: "skirmish" }).ok).toBe(true);
    expect(overwatchWeaponThreats(s.combatants.a!).map((w) => w.name)).toEqual(["Leviathan Heavy Assault Cannon"]);
  });

  test("the Spin-Up profile may not ('can no longer use the Leviathan with SKIRMISH')", () => {
    const s = arena(drake("a", "mw_leviathan_heavy_assault_cannon"));
    const v = checkSuperheavySkirmish({ state: s, attacker: "a", weapon: "0:0", profile: "mw_leviathan_heavy_assault_cannon__spin_up_mode", verb: "skirmish" });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toContain("only be fired as part of a Barrage");
  });

  test("another Superheavy (the Siege Cannon) is still refused both", () => {
    const s = arena(drake("a", "mw_siege_cannon"));
    expect(checkSuperheavySkirmish({ state: s, attacker: "a", weapon: "0:0", verb: "skirmish" }).ok).toBe(false);
    expect(checkSuperheavySkirmish({ state: s, attacker: "a", weapon: "0:0", verb: "overwatch" }).ok).toBe(false);
    expect(overwatchWeaponThreats(s.combatants.a!)).toEqual([]);
  });
});

import { refereeIntent, type GenericResolutionIntent, type RefereeIntentCtx } from "./referee/refereeIntent";
import { scriptedDiceSource } from "../dice";
import { freshActivation } from "@lancer-vtt/domain";

describe("Superheavy Skirmish gate through the real referee: the Leviathan's firing profile (Core p.134)", () => {
  // The gate helper alone can't prove the referee threads the intent's `profile`: these drive
  // `refereeIntent` with a real-compendium Drake so a dropped `profile:` lets Spin-Up through.
  const realCompendium = loadCoreCompendium();
  const STANDARD = "mw_leviathan_heavy_assault_cannon__standard";
  const SPIN_UP = "mw_leviathan_heavy_assault_cannon__spin_up_mode";

  function drake(): Combatant {
    const pilot: PilotData = {
      id: "pilot-a", callsign: "a", name: "a", level: 3,
      mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
      skills: {}, talents: {}, licenses: [{ id: "mf_drake", rank: 3 }], coreBonuses: [], gear: [], printedMechs: {},
      mechs: [{ id: "m1", name: "a", frameId: "mf_drake", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Superheavy", slots: [{ weaponId: "mw_leviathan_heavy_assault_cannon" }] }] }] }],
      owner: null,
    };
    return { ...unwrap(spawnMech({ combatantId: "a", pilotData: pilot, mechIdx: 0, compendium: realCompendium })), pos: squareCell(0, 0) };
  }

  function foe(): Combatant {
    return {
      id: "b", kind: "mech", name: "b", pos: squareCell(1, 0),
      base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc" },
      current: { hp: 30, heat: 0 },
      statuses: [],
    };
  }

  /** Both placed; `turnOf` is the live activated unit (the Drake to Skirmish, the foe for the Drake's Overwatch). */
  function arenaOn(turnOf: "a" | "b"): EncounterState {
    let s = emptyEncounter("enc", "Arena");
    for (const c of [drake(), foe()]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    s = unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation(turnOf === "a" ? "pc" : "npc") })).state;
    return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: turnOf })).state;
  }

  const ctx = (): RefereeIntentCtx => ({ actorId: "gm", dice: scriptedDiceSource([15, 4, 4, 4, 4, 4, 4]), overlay: SEED_OVERLAY, checkpointConsumers: [] });
  const shot = (profile: string, reaction: boolean): GenericResolutionIntent => ({
    type: "request_attack", attacker: "a", target: { kind: "unit", id: "b" }, weapon: "0:0", profile, accuracy: 0, ...(reaction ? { reaction: true } : {}),
  });

  test("a Skirmish with the Spin-Up profile is rejected illegal; the Standard profile resolves", () => {
    const spin = refereeIntent(arenaOn("a"), shot(SPIN_UP, false), ctx());
    expect(spin.rejection?.category).toBe("illegal");
    expect(spin.rejection?.message).toContain("only be fired as part of a Barrage");
    const standard = refereeIntent(arenaOn("a"), shot(STANDARD, false), ctx());
    expect(standard.rejection).toBeUndefined();
  });

  test("an Overwatch with the Spin-Up profile is rejected illegal; the Standard profile resolves", () => {
    const spin = refereeIntent(arenaOn("b"), shot(SPIN_UP, true), ctx());
    expect(spin.rejection?.category).toBe("illegal");
    expect(spin.rejection?.message).toContain("only be fired as part of a Barrage");
    const standard = refereeIntent(arenaOn("b"), shot(STANDARD, true), ctx());
    expect(standard.rejection).toBeUndefined();
  });

  test("a Skirmish naming no profile fires the Standard numbers, not a 0-damage rangeless base", () => {
    const base = drake().base.weapons![0]!;
    const standard = base.profiles!.find((p) => p.id === STANDARD)!;
    expect(base.damage).toEqual(standard.damage);
    expect(base.range).toEqual(standard.range);
    expect(base.damage.count).toBeGreaterThan(0);
  });
});
