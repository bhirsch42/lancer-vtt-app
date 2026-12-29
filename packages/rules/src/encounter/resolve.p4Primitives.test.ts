/**
 * Resolve-integration tests for the three primitives that
 * need the FULL `resolve`/`resolveActivate` path over REAL map geometry (not a bare
 * `interpretEffect`/`evaluatePredicate` unit): `confer_modifier_to_adjacent_allies`
 * (t_combined_arms:1's ally cover half + t_spotter:1's ally advantage half),
 * `grant_attack_advantage` (t_spotter:1's "roll twice, choose either result"), and
 * `grant_ally_move` (t_drone_commander:1's Shepherd Protocol). Mirrors
 * `resolve.p2Primitives.test.ts`/`resolve.onMiss.test.ts`'s fixture shape — synthetic
 * overlay entries only, never a pack entry.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, resolveActivate, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function npc(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return { ...mech(id, { allegiance: "npc", ...over }, weapons), kind: "npc" };
}

function placed(c: Combatant, pos: Combatant["pos"]): Combatant {
  return { ...c, pos };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}
function activated(r: ReturnType<typeof resolveActivate>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const toHitStep = (steps: readonly { op: string }[]): ToHitStep => steps.find((s) => s.op === "to_hit") as ToHitStep;

// ── confer_modifier_to_adjacent_allies — target-side (t_combined_arms:1's Shield of Blades) ──

const WEAPON: WeaponProfile = { id: "mw_test_p4", name: "Test Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
const ENEMY_WEAPON: WeaponProfile = { ...WEAPON, id: "mw_test_p4_enemy" };

type AttackArgs = { attacker: string; target: string; weapon: string; over?: Partial<RequestAttack> };
const ATTACK = ({ attacker, target, weapon, over = {} }: AttackArgs): RequestAttack => ({
  type: "request_attack",
  attacker,
  target: { kind: "unit", id: target },
  weapon,
  accuracy: 0,
  ...over,
});

/** t_combined_arms:1's ally-cover half: while the CARRIER is Engaged, an adjacent ally under attack gets -1 net accuracy against its attacker. */
const SHIELD_OF_BLADES: OverlayEntry = {
  id: "Test Shield of Blades",
  effects: [
    {
      kind: "modifier",
      confer: "adjacent_allies",
      condition: { op: "has_status", who: "partner", status: "Engaged" },
      mod: { targetAccuracy: -1 },
    },
  ],
};
const SHIELD_EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [SHIELD_OF_BLADES.id]: SHIELD_OF_BLADES } };

describe("confer_modifier_to_adjacent_allies — target-side (Shield of Blades ally cover)", () => {
  test("an adjacent, Engaged carrier confers its cover onto an ally under attack (real footprint-adjacency geometry)", () => {
    const carrier = placed(mech("S", {}, []), squareCell(1, 0));
    carrier.statuses = [{ name: SHIELD_OF_BLADES.id, expiry: { kind: "until_removed" } }, { name: "Engaged", expiry: { kind: "until_removed" } }];
    const ally = placed(mech("T", { evasion: 50 }), squareCell(0, 0));
    const enemy = placed(npc("E", {}, [ENEMY_WEAPON]), squareCell(0, 5));
    const s = arena(carrier, ally, enemy);
    // netAcc = -1 (the confer'd targetAccuracy) draws ONE extra difficulty d6 alongside the base d20.
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "E", target: "T", weapon: ENEMY_WEAPON.id }), input: diceInputSource(scriptedDiceSource([15, 3])), actorId: "gm", effects: SHIELD_EFFECTS }));
    expect(toHitStep(r.steps).statusAccuracy?.target).toBe(-1);
  });

  test("the SAME carrier NOT Engaged confers nothing — condition reads the CARRIER's own status, not the ally-under-attack's", () => {
    const carrier = placed(mech("S", {}, []), squareCell(1, 0));
    carrier.statuses = [{ name: SHIELD_OF_BLADES.id, expiry: { kind: "until_removed" } }]; // no Engaged
    const ally = placed(mech("T", { evasion: 50 }), squareCell(0, 0));
    const enemy = placed(npc("E", {}, [ENEMY_WEAPON]), squareCell(0, 5));
    const s = arena(carrier, ally, enemy);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "E", target: "T", weapon: ENEMY_WEAPON.id }), input: diceInputSource(scriptedDiceSource([15])), actorId: "gm", effects: SHIELD_EFFECTS }));
    expect(toHitStep(r.steps).statusAccuracy?.target ?? 0).toBe(0);
  });

  test("an Engaged carrier NOT adjacent to the ally under attack confers nothing — real geometry gates it, not just the condition", () => {
    const carrier = placed(mech("S", {}, []), squareCell(9, 9)); // far away
    carrier.statuses = [{ name: SHIELD_OF_BLADES.id, expiry: { kind: "until_removed" } }, { name: "Engaged", expiry: { kind: "until_removed" } }];
    const ally = placed(mech("T", { evasion: 50 }), squareCell(0, 0));
    const enemy = placed(npc("E", {}, [ENEMY_WEAPON]), squareCell(0, 5));
    const s = arena(carrier, ally, enemy);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "E", target: "T", weapon: ENEMY_WEAPON.id }), input: diceInputSource(scriptedDiceSource([15])), actorId: "gm", effects: SHIELD_EFFECTS }));
    expect(toHitStep(r.steps).statusAccuracy?.target ?? 0).toBe(0);
  });

  test("an ENEMY adjacent to the ally under attack does NOT confer (allegiance filter, mirrors exists_ally)", () => {
    const hostile = placed(npc("HOSTILE", {}, []), squareCell(1, 0));
    hostile.statuses = [{ name: SHIELD_OF_BLADES.id, expiry: { kind: "until_removed" } }, { name: "Engaged", expiry: { kind: "until_removed" } }];
    const ally = placed(mech("T", { evasion: 50 }), squareCell(0, 0));
    const enemy = placed(npc("E", {}, [ENEMY_WEAPON]), squareCell(0, 5));
    const s = arena(hostile, ally, enemy);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "E", target: "T", weapon: ENEMY_WEAPON.id }), input: diceInputSource(scriptedDiceSource([15])), actorId: "gm", effects: SHIELD_EFFECTS }));
    expect(toHitStep(r.steps).statusAccuracy?.target ?? 0).toBe(0);
  });
});

// ── confer_modifier_to_adjacent_allies (attacker-side) + grant_attack_advantage (t_spotter:1) ──

/** t_spotter:1's Particularize: an adjacent ally attacking a Lock-On'd target may roll the attack's d20 with advantage. */
const PARTICULARIZE: OverlayEntry = {
  id: "Test Particularize",
  effects: [
    {
      kind: "replacement",
      name: "Test Particularize",
      on: "roll",
      roll: "attack",
      confer: "adjacent_allies",
      condition: { op: "has_status", who: "target", status: "Lock On" },
      instead: { op: "advantage" },
    },
  ],
};
const SPOTTER_EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [PARTICULARIZE.id]: PARTICULARIZE } };

describe("confer_modifier_to_adjacent_allies (attacker-side) + grant_attack_advantage — Particularize", () => {
  test("an adjacent Spotter confers advantage onto an ally attacking a Lock-On'd target — TWO d20s drawn, the higher kept", () => {
    const spotter = placed(mech("S", {}, []), squareCell(1, 0));
    spotter.statuses = [{ name: PARTICULARIZE.id, expiry: { kind: "until_removed" } }];
    const ally = placed(mech("A", {}, [WEAPON]), squareCell(0, 0));
    const target = placed(npc("EN", { evasion: 50 }), squareCell(0, 5));
    target.statuses = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const s = arena(spotter, ally, target);
    // Two base d20 draws (10, 18) — advantage keeps the higher (18); the lower (10) is witnessed
    // as advantageDrop. A THIRD scripted die (1) is the seeded "Lock On" status's own real +1
    // targetAccuracy contribution (SEED_OVERLAY) drawing its net-accuracy d6, independent of advantage.
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "A", target: "EN", weapon: WEAPON.id }), input: diceInputSource(scriptedDiceSource([10, 18, 1])), actorId: "gm", effects: SPOTTER_EFFECTS }));
    const th = toHitStep(r.steps);
    expect(th.d20).toBe(18);
    expect(th.advantageDrop).toBe(10);
    expect(th.total).toBe(19); // attackBonus 0 + accuracyMod +1 (Lock On's real accuracy bonus)
  });

  test("the SAME ally attacking a target WITHOUT Lock On rolls a single d20 — no advantage", () => {
    const spotter = placed(mech("S", {}, []), squareCell(1, 0));
    spotter.statuses = [{ name: PARTICULARIZE.id, expiry: { kind: "until_removed" } }];
    const ally = placed(mech("A", {}, [WEAPON]), squareCell(0, 0));
    const target = placed(npc("EN", { evasion: 50 }), squareCell(0, 5)); // no Lock On
    const s = arena(spotter, ally, target);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "A", target: "EN", weapon: WEAPON.id }), input: diceInputSource(scriptedDiceSource([10])), actorId: "gm", effects: SPOTTER_EFFECTS }));
    const th = toHitStep(r.steps);
    expect(th.d20).toBe(10);
    expect(th.advantageDrop).toBeUndefined();
  });

  test("a Spotter NOT adjacent to the attacking ally confers nothing — real geometry gates it", () => {
    const spotter = placed(mech("S", {}, []), squareCell(9, 9)); // far from the attacker
    spotter.statuses = [{ name: PARTICULARIZE.id, expiry: { kind: "until_removed" } }];
    const ally = placed(mech("A", {}, [WEAPON]), squareCell(0, 0));
    const target = placed(npc("EN", { evasion: 50 }), squareCell(0, 5));
    target.statuses = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const s = arena(spotter, ally, target);
    // The seeded "Lock On" status still contributes its own real +1 targetAccuracy net-accuracy die.
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "A", target: "EN", weapon: WEAPON.id }), input: diceInputSource(scriptedDiceSource([10, 1])), actorId: "gm", effects: SPOTTER_EFFECTS }));
    const th = toHitStep(r.steps);
    expect(th.d20).toBe(10);
    expect(th.advantageDrop).toBeUndefined();
  });

  // `confer_modifier_to_adjacent_allies` is ADDITIVE (mirrors t_combined_arms:1's own RAW
  // shape — "you AND any allies adjacent to you"): a carrier's confer'd modifier still
  // folds normally onto ITS OWN attack too (the ordinary, non-confer'd gather), on top of
  // reaching adjacent allies. This is a real, honest consequence of the additive design —
  // NOT a bug — worth pinning explicitly so the pack session authors around it knowingly
  // (a strictly ally-only grant, if ever needed, would need its own exclusion predicate;
  // no shipped demand asks for one).
  test("a carrier's own confer'd modifier ALSO applies to its own attack (additive, not ally-exclusive)", () => {
    const spotter = placed(mech("S", {}, [WEAPON]), squareCell(0, 0));
    spotter.statuses = [{ name: PARTICULARIZE.id, expiry: { kind: "until_removed" } }];
    const target = placed(npc("EN", { evasion: 50 }), squareCell(0, 5));
    target.statuses = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const s = arena(spotter, target);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "S", target: "EN", weapon: WEAPON.id }), input: diceInputSource(scriptedDiceSource([10, 18, 1])), actorId: "gm", effects: SPOTTER_EFFECTS }));
    const th = toHitStep(r.steps);
    expect(th.d20).toBe(18);
    expect(th.advantageDrop).toBe(10);
  });
});

// ── `confer: "adjacent_allies_only"` ─────────────────────────────────────────────────

/**
 * The SAME Particularize shape as {@link PARTICULARIZE} above, but with
 * `confer: "adjacent_allies_only"` — the ally-EXCLUSIVE form t_spotter:1 needs (it closes the RAW
 * over-grant the additive fixture above intentionally pins). Proves the
 * ally-exclusive value flips exactly the one behavior it's meant to: the ally branch is
 * untouched, the self branch goes away.
 */
const PARTICULARIZE_CONFER_ONLY: OverlayEntry = {
  id: "Test Particularize (confer_only)",
  effects: [
    {
      kind: "replacement",
      name: "Test Particularize",
      on: "roll",
      roll: "attack",
      confer: "adjacent_allies_only",
      condition: { op: "has_status", who: "target", status: "Lock On" },
      instead: { op: "advantage" },
    },
  ],
};
const CONFER_ONLY_EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [PARTICULARIZE_CONFER_ONLY.id]: PARTICULARIZE_CONFER_ONLY } };

describe("confer: \"adjacent_allies_only\" — ally-exclusive confer'd modifier (t_spotter:1 fix-up)", () => {
  test("an adjacent carrier still confers the modifier onto an ally attacking a Lock-On'd target (unchanged from the additive form)", () => {
    const spotter = placed(mech("S", {}, []), squareCell(1, 0));
    spotter.statuses = [{ name: PARTICULARIZE_CONFER_ONLY.id, expiry: { kind: "until_removed" } }];
    const ally = placed(mech("A", {}, [WEAPON]), squareCell(0, 0));
    const target = placed(npc("EN", { evasion: 50 }), squareCell(0, 5));
    target.statuses = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const s = arena(spotter, ally, target);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "A", target: "EN", weapon: WEAPON.id }), input: diceInputSource(scriptedDiceSource([10, 18, 1])), actorId: "gm", effects: CONFER_ONLY_EFFECTS }));
    const th = toHitStep(r.steps);
    expect(th.d20).toBe(18);
    expect(th.advantageDrop).toBe(10);
  });

  test("PINNED FIX: the carrier's OWN attack against a Lock-On'd target does NOT draw advantage (adjacent_allies_only excludes the carrier's own fold)", () => {
    const spotter = placed(mech("S", {}, [WEAPON]), squareCell(0, 0));
    spotter.statuses = [{ name: PARTICULARIZE_CONFER_ONLY.id, expiry: { kind: "until_removed" } }];
    const target = placed(npc("EN", { evasion: 50 }), squareCell(0, 5));
    target.statuses = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const s = arena(spotter, target);
    // Only a SECOND scripted die (Lock On's own real +1 net-accuracy contribution, unrelated
    // to advantage) — no THIRD die for an advantage draw. If the fix regressed
    // (adjacent_allies_only leaking back to self), the SAME scripted sequence used by the
    // additive self-test above would demand a third die and this two-die script would starve
    // the dice source, so a regression here fails LOUD, not silently.
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "S", target: "EN", weapon: WEAPON.id }), input: diceInputSource(scriptedDiceSource([10, 1])), actorId: "gm", effects: CONFER_ONLY_EFFECTS }));
    const th = toHitStep(r.steps);
    expect(th.d20).toBe(10);
    expect(th.advantageDrop).toBeUndefined();
  });

  test("EDGE CASE: an adjacent_allies_only clause with an ally present but NOT adjacent folds nowhere — it does not leak back to the carrier as a geometry fallback", () => {
    // Distinct from the PINNED FIX test above (which has no ally on the field at all): here an
    // ally EXISTS but is out of footprint-adjacency range, so `gatherConferredModifiers`'s own
    // adjacency gate excludes it too — proving the "no valid confer target" case holds even
    // when a same-side ally is present, not just when the carrier fights alone.
    const spotter = placed(mech("S", {}, [WEAPON]), squareCell(0, 0));
    spotter.statuses = [{ name: PARTICULARIZE_CONFER_ONLY.id, expiry: { kind: "until_removed" } }];
    const farAlly = placed(mech("FAR", {}, []), squareCell(9, 9)); // present, but not adjacent to anyone
    const target = placed(npc("EN", { evasion: 50 }), squareCell(0, 5));
    target.statuses = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const s = arena(spotter, farAlly, target);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "S", target: "EN", weapon: WEAPON.id }), input: diceInputSource(scriptedDiceSource([10, 1])), actorId: "gm", effects: CONFER_ONLY_EFFECTS }));
    const th = toHitStep(r.steps);
    expect(th.d20).toBe(10);
    expect(th.advantageDrop).toBeUndefined();
  });

  test("the plain \"adjacent_allies\" confer modifier (the sibling PARTICULARIZE fixture) still applies to BOTH — \"adjacent_allies_only\" is a distinct opt-in value, not the new default", () => {
    // Regression guard: proves adding "adjacent_allies_only" didn't change the additive
    // fixture's own behavior (already asserted above too, restated here beside the
    // adjacent_allies_only branch for a direct side-by-side contrast).
    const spotter = placed(mech("S", {}, [WEAPON]), squareCell(0, 0));
    spotter.statuses = [{ name: PARTICULARIZE.id, expiry: { kind: "until_removed" } }];
    const target = placed(npc("EN", { evasion: 50 }), squareCell(0, 5));
    target.statuses = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const s = arena(spotter, target);
    const r = resolved(resolve({ state: s, intent: ATTACK({ attacker: "S", target: "EN", weapon: WEAPON.id }), input: diceInputSource(scriptedDiceSource([10, 18, 1])), actorId: "gm", effects: SPOTTER_EFFECTS }));
    const th = toHitStep(r.steps);
    expect(th.d20).toBe(18);
    expect(th.advantageDrop).toBe(10);
  });
});

// ── grant_ally_move (t_drone_commander:1's Shepherd Protocol) ──────────────────────

/** t_drone_commander:1's Shepherd Protocol: "you may move one of your drones up to your Speed" — moves the TARGET, not self. */
const SHEPHERD_PROTOCOL: OverlayEntry = {
  id: "Test Shepherd Protocol",
  effects: [
    {
      kind: "action",
      activation: "protocol",
      effect: [{ op: "move_self_toward_target", dist: 4, who: "target", toward: "chosen" }],
    },
  ],
};
const DRONE_EFFECTS: EffectsConfig = { overlay: { ...SEED_OVERLAY, [SHEPHERD_PROTOCOL.id]: SHEPHERD_PROTOCOL } };

describe("grant_ally_move — Shepherd Protocol moves the ALLY (the granted target), not the acting pilot", () => {
  test("resolveActivate with target=drone + a chosen destination moves the DRONE; the pilot's own position is untouched", () => {
    const pilot = placed(mech("P"), squareCell(0, 0));
    const drone: Combatant = { ...placed(mech("D", { speed: 4 }), squareCell(5, 5)), kind: "drone" };
    const s = arena(pilot, drone);
    const intent: RequestActivate = {
      type: "request_activate",
      actor: "P",
      action: SHEPHERD_PROTOCOL.id,
      target: "D",
      toward: { grid: "square", x: 8, y: 5 },
    };
    const r = activated(resolveActivate({ state: s, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "P", effects: DRONE_EFFECTS }));
    const moveStep = r.steps.find((st) => st.op === "forced_move") as { target: string; to: { grid: string; x: number; y: number } | null };
    expect(moveStep).toBeDefined();
    expect(moveStep.target).toBe("D"); // the ALLY moved, never the acting pilot.
    expect(moveStep.to).not.toBeNull();
    expect(moveStep.to).toEqual({ grid: "square", x: 8, y: 5 });
    // The pilot itself never moves — no step names "P" as a moved combatant.
    expect(r.steps.some((st) => st.op === "forced_move" && (st as { target: string }).target === "P")).toBe(false);
  });

  test("without a chosen destination, the grant is an honest no-op (toward:\"chosen\" with no recorded cell)", () => {
    const pilot = placed(mech("P"), squareCell(0, 0));
    const drone: Combatant = { ...placed(mech("D", { speed: 4 }), squareCell(5, 5)), kind: "drone" };
    const s = arena(pilot, drone);
    const intent: RequestActivate = { type: "request_activate", actor: "P", action: SHEPHERD_PROTOCOL.id, target: "D" };
    const r = activated(resolveActivate({ state: s, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "P", effects: DRONE_EFFECTS }));
    // The atom still emits its `forced_move` record (mirrors every other spatial-answerer
    // atom's honest no-op shape) — but with `to: null`, never a faked destination.
    const moveStep = r.steps.find((st) => st.op === "forced_move") as { to: unknown } | undefined;
    expect(moveStep).toBeDefined();
    expect(moveStep!.to).toBeNull();
    expect(r.warnings.length).toBeGreaterThan(0);
  });
});
