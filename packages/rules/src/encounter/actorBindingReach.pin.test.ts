/**
 * The **actor-ref bound-roles pin** — proves `coverage.ts`'s `FAMILY_BOUND_ROLES`/
 * `ACTIVATE_BOUND_ROLES` table is TRUE of the real engine, not merely asserted. Sibling to
 * `carrierVectorReach.pin.test.ts` (same idiom: drive the REAL production fire path, never a
 * source grep or a hand-built `EffectContext`) but proves a different thing — that file proves
 * a clause FIRES at all for every reachable carrier vector; this file proves WHICH combatant
 * `self`/`target`/`attacker` resolve to once it does, for every family in
 * {@link FIRED_TRIGGER_POINTS} plus the separate `resolveActivate` path (the `kind: "action"`
 * clause binding, which has no `on` family at all).
 *
 * **Deliberately not a source grep**: `primaryTarget`/`attacker` are passed as an inline object
 * literal at some `fireTrigger` call sites and via a locally-scoped `fireCtx` variable at others
 * (`resolve/attackTriggerFires.ts`'s on_hit/on_crit and on_miss fires) — a grep would be brittle exactly the way
 * `firedTriggerPoints.pin.test.ts`'s own header explains its regex idiom can't transfer here.
 *
 * **Every assertion below reads its expectation FROM the table**
 * (`assertBinding({ binding: FAMILY_BOUND_ROLES[family].role, … })`), not from a hardcoded
 * literal — so a corrupted table entry that no longer matches the real engine behavior fails
 * HERE, not silently. Verified by hand: flipping `FAMILY_BOUND_ROLES.turn.attacker` from
 * `"unbound"` to `"bound"` reds the `turn`/`attacker — unbound` test through `assertBinding`'s
 * `toBeDefined()` guard, which every non-`"unbound"` claim runs unconditionally (the probe's own
 * real landing site never changes). That unconditional guard is load-bearing: a version of
 * `assertBinding` that special-cases `expectedReal: undefined` for the unbound probes compares
 * `undefined` to `undefined` and stays GREEN under exactly this corruption.
 *
 * `damage` is covered for its **bus** site only (`resolveDamageTrigger`, `decisions/0175`). Its
 * attack-window site — `reactionRegistry.ts`'s three compilers, which build `EffectContext.actors`
 * by hand — stays traced from source, not runtime-pinned here; that split is why
 * `FAMILY_BOUND_ROLES.damage.attacker` is `ambiguous` (see that table entry's own doc comment).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { observeTrackChanges } from "./referee/trackObserver";
import {
  resolve,
  resolveActivate,
  diceInputSource,
  resolveStatusLostHandlers,
  resolveLifecycleTrigger,
  resolveActionTakenTrigger,
  resolveMoveTrigger,
  resolveTrampleTrigger,
  resolveAuraTrigger,
  resolveDamageTrigger,
  FIRED_TRIGGER_POINTS,
  type EffectsConfig,
  type LifecycleTriggerPoint,
  type Resolved,
} from "./resolve";
import {
  SEED_OVERLAY,
  interpretEffect,
  FAMILY_BOUND_ROLES,
  ACTIVATE_BOUND_ROLES,
  type ActorBinding,
  type EffectAtom,
  type EffectContext,
  type OverlayEntry,
} from "./effects";

const GM = "gm";
const MARKER_STATUS = "Fired Marker";

/** An `add_status` atom whose `target` names the actor ref under test. */
function markerAtom(role: "self" | "target" | "attacker"): EffectAtom {
  return { op: "add_status", status: MARKER_STATUS, target: role };
}

function mech(id: string, over: Partial<Combatant["base"]> = {}, opts: { statuses?: Combatant["statuses"] } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [], allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: opts.statuses ?? [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

/** Which single combatant (if any) received the marker status — `undefined` means it never landed (an unbound ref). */
function landedOn(steps: readonly ResolvedStep[]): string | undefined {
  const hits = steps.filter((s) => s.op === "status_add" && (s as { status?: string }).status === MARKER_STATUS);
  expect(hits.length).toBeLessThanOrEqual(1); // this file's fixtures author exactly one marker clause per probe
  return hits.length === 1 ? (hits[0] as { target?: string }).target : undefined;
}

/**
 * Assert an observed landing site against the table's stated {@link ActorBinding} for
 * that role — the load-bearing indirection that makes this a real pin (a corrupted table
 * entry disagrees with the real `landed` value and the assertion fails) rather than a
 * hardcoded expectation that happens to read the same table.
 *
 *   - `"unbound"` → landed on nothing. Checked FIRST and returns early.
 *   - Every other binding (`"bound"` / `"ambiguous"` / `"aliased_carrier"`) claims
 *     SOMETHING real resolves — `expect(landed).toBeDefined()` runs unconditionally for
 *     all three, which is what makes an `"unbound"` table entry corrupted to any of them
 *     fail HERE even when the caller's `expectedReal` for that probe happens to be
 *     unhelpful (verified empirically — see this file's header doc): `landed` is
 *     genuinely `undefined` in that case, so the `toBeDefined()` guard alone catches it
 *     before the more specific comparisons below even run.
 *   - `"aliased_carrier"` → landed on `carrier`, specifically.
 *   - `"bound"` / `"ambiguous"` → landed on `expectedReal` when the caller supplied one
 *     (the real id THIS probe's engine behavior actually produces for that mode).
 */
function assertBinding(args: { binding: ActorBinding; landed: string | undefined; carrier: string; expectedReal?: string }): void {
  const { binding, landed, carrier, expectedReal } = args;
  if (binding === "unbound") {
    expect(landed).toBeUndefined();
    return;
  }
  expect(landed).toBeDefined();
  if (binding === "aliased_carrier") {
    expect(landed).toBe(carrier);
  } else if (expectedReal !== undefined) {
    // "bound" | "ambiguous"
    expect(landed).toBe(expectedReal);
  }
}

function pointOnAndMatch(point: string): { on: string; match?: Record<string, unknown> } {
  switch (point) {
    case "round_start":
      return { on: "start_round" };
    case "round_end":
      return { on: "end_round" };
    case "turn_start":
      return { on: "start_turn" };
    case "turn_end":
      return { on: "end_turn" };
    case "on_attack_declared":
      return { on: "attack", match: { family: "attack", phase: "declared" } };
    case "on_miss":
      return { on: "attack", match: { family: "attack", hit: false } };
    case "on_status_lost":
      return { on: "status", match: { family: "status", change: "lost" } };
    case "on_move":
      return { on: "move" };
    case "on_trample":
      return { on: "trample" };
    case "on_damage_taken":
      return { on: "damage" };
    case "on_action_taken":
      return { on: "action" };
    case "on_aura":
      return { on: "aura", match: { family: "aura", moment: "turn_start" } };
    case "on_stress_taken":
      return { on: "track_damage", match: { family: "track_damage", track: "stress" } };
    case "on_heat_cleared":
      return { on: "heat", match: { family: "heat", cleared: true } };
    default:
      throw new Error(`pointOnAndMatch: unhandled point "${point}"`);
  }
}

/** A synthetic overlay entry: `entryId` carries one `triggered` clause at `point`, emitting the marker for `role`. */
function roleMarkerEntry(entryId: string, point: string, role: "self" | "target" | "attacker"): OverlayEntry {
  const { on, match } = pointOnAndMatch(point);
  return {
    id: entryId,
    effects: [{ kind: "triggered", on, ...(match !== undefined ? { match } : {}), effect: [markerAtom(role)] } as OverlayEntry["effects"][number]],
  };
}

/** Attach `entryId` to `c` via the status vector (every case in this file uses status — the vector is orthogonal to actor-ref binding, already proven by `carrierVectorReach.pin.test.ts`). */
function withStatus(c: Combatant, entryId: string): Combatant {
  return { ...c, statuses: [...c.statuses, { name: entryId, expiry: { kind: "until_removed" } }] };
}

// ── reconciliation: FAMILY_BOUND_ROLES is complete over TriggerFamily, and this file's
// own coverage tracks FIRED_TRIGGER_POINTS (the families this pin can actually drive) ──

test("FAMILY_BOUND_ROLES covers every TriggerFamily (Record completeness)", () => {
  expect(Object.keys(FAMILY_BOUND_ROLES).sort()).toEqual(
    ["action", "attack", "aura", "damage", "destruction", "end_round", "end_turn", "heat", "move", "save", "start_round", "start_turn", "status", "trample", "track_damage"].sort(),
  );
});

test("this file drives every family in FIRED_TRIGGER_POINTS except the ones exercised via a dedicated non-fireTrigger path", () => {
  // save is driven via interpretEffect's force_save path below (not a bare fireTrigger family loop),
  // exactly like carrierVectorReach.pin.test.ts's own forced_save_declared block.
  expect([...FIRED_TRIGGER_POINTS].map(String).sort()).toEqual(["action", "attack", "aura", "damage", "end_round", "end_turn", "heat", "move", "save", "start_round", "start_turn", "status", "trample", "track_damage"].sort());
});

// ── heat / track_damage — the referee's track observer — self = the carrier, target aliased to it ──

for (const [family, point, to] of [["track_damage", "on_stress_taken", { stress: 3 }], ["heat", "on_heat_cleared", { heat: 0 }]] as const) {
  describe(`${family} — actor-ref binding via the track observer (ll1-features 8.3)`, () => {
    function fireTrack(entryId: string, role: "self" | "target" | "attacker"): string | undefined {
      const overlay = { ...SEED_OVERLAY, [entryId]: roleMarkerEntry(entryId, point, role) };
      const a = withStatus(mech("A", { maxStress: 4 }), entryId);
      const before = arena({ ...a, current: { ...a.current, stress: 4, heat: 3 } }, mech("B"));
      const after = { ...before, combatants: { ...before.combatants, A: { ...before.combatants.A!, current: { ...before.combatants.A!.current, ...to } } } };
      const plan = observeTrackChanges({ before, plan: { entries: [], finalState: after }, ctx: { actorId: GM, dice: scriptedDiceSource([]), overlay } });
      return plan.entries.length > 0 ? landedOn((plan.entries[0]!.command as { steps: ResolvedStep[] }).steps) : undefined;
    }

    test("self — the carrier", () => {
      assertBinding({ binding: FAMILY_BOUND_ROLES[family].self, landed: fireTrack(`entry_bind_${family}_self`, "self"), carrier: "A", expectedReal: "A" });
    });

    test("target — aliased to the carrier", () => {
      assertBinding({ binding: FAMILY_BOUND_ROLES[family].target, landed: fireTrack(`entry_bind_${family}_target`, "target"), carrier: "A" });
    });

    test("attacker — unbound", () => {
      assertBinding({ binding: FAMILY_BOUND_ROLES[family].attacker, landed: fireTrack(`entry_bind_${family}_attacker`, "attacker"), carrier: "A" });
    });
  });
}

// ── attack — resolve(), attacker-side (on_attack_declared) + target-side (on_miss) ────

describe("attack — actor-ref binding via resolve()", () => {
  const WEAPON: WeaponProfile = { id: "mw_bind_attack", name: "Bind Attack Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };
  const ATTACK: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: WEAPON.id, accuracy: 0 };

  function resolveMarker(args: { entryId: string; point: string; role: "self" | "target" | "attacker"; carrierOn: "attacker" | "target" }): string | undefined {
    const { entryId, point, role, carrierOn } = args;
    const overlay = { ...SEED_OVERLAY, [entryId]: roleMarkerEntry(entryId, point, role) };
    let a = mech("A", { weapons: [WEAPON] });
    // Guarantee a miss either way (100 evasion) — on_attack_declared fires pre-roll so the
    // outcome is irrelevant there too, and a guaranteed miss means one scripted d20 always
    // suffices (no damage roll to also script).
    let b = mech("B", { evasion: 100 });
    if (carrierOn === "attacker") a = withStatus(a, entryId);
    else b = withStatus(b, entryId);
    const s = arena(a, b);
    const effects: EffectsConfig = { overlay };
    const dice = [1];
    const r = resolve({ state: s, intent: ATTACK, input: diceInputSource(scriptedDiceSource(dice)), actorId: "atk", effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    return landedOn(r.steps);
  }

  test("self — attacker-side carrier, at on_attack_declared", () => {
    const landed = resolveMarker({ entryId: "entry_bind_attack_self", point: "on_attack_declared", role: "self", carrierOn: "attacker" });
    assertBinding({ binding: FAMILY_BOUND_ROLES.attack.self, landed, carrier: "A", expectedReal: "A" });
  });

  test("target — attacker-side carrier, at on_attack_declared — resolves to the REAL target (B), not the carrier", () => {
    const landed = resolveMarker({ entryId: "entry_bind_attack_target", point: "on_attack_declared", role: "target", carrierOn: "attacker" });
    assertBinding({ binding: FAMILY_BOUND_ROLES.attack.target, landed, carrier: "A", expectedReal: "B" });
  });

  test("attacker — target-side carrier, at on_miss — resolves to the REAL attacker (A), distinct from the carrier (B)", () => {
    const landed = resolveMarker({ entryId: "entry_bind_attack_attacker", point: "on_miss", role: "attacker", carrierOn: "target" });
    assertBinding({ binding: FAMILY_BOUND_ROLES.attack.attacker, landed, carrier: "B", expectedReal: "A" });
  });
});

// ── save — interpretEffect's force_save path (mirrors carrierVectorReach's own block) ──

describe("save — actor-ref binding via fireForcedSaveDeclared (interpretEffect)", () => {
  // gatherHandlersAt scopes the save-family gather to the FORCING combatant's own id
  // (`interpret.ts`'s `fireForcedSaveDeclared`: `carrierId: selfId`) — a save-reactive
  // clause can only ever be carried by the forcer, so `self` and `attacker` are
  // STRUCTURALLY the same value at this family (both = the forcer). `target`, resolved
  // independently from the atom's own `actor` ref, is the genuinely distinct proof this
  // block exists for: two combatants (forcer/carrier "A", compelled "C"), never three.
  // The `force_save` atom that forces C's save — declared-phase fire is unconditional
  // (before the roll), so `on_fail`/`on_pass` and the dice roll are irrelevant to whether
  // the probe clause below fires; this is a plain compel, mirroring `carrierVectorReach.
  // pin.test.ts`'s own `forced_save_declared` block exactly (`on_fail: []`).
  const FORCE_SAVE_ATOM: EffectAtom = { op: "force_save", stat: "hull", dc: 11, actor: "target", on_fail: [] };

  function fireSave(entryId: string, role: "self" | "target" | "attacker"): string | undefined {
    // `roleMarkerEntry`/`pointOnAndMatch` doesn't know a "forced_save_declared" point
    // shape (this fires via `interpretEffect`'s `force_save` handler, not `fireTrigger`'s
    // resolve.ts point table) — build the save-family clause directly.
    const overlay = {
      ...SEED_OVERLAY,
      [entryId]: { id: entryId, effects: [{ kind: "triggered", on: "save", match: { family: "save", phase: "declared" }, effect: [markerAtom(role)] }] } as OverlayEntry,
    };
    const a = withStatus(mech("A"), entryId); // A carries the save-reactive clause AND forces the save
    const c = mech("C");
    const s = arena(a, c);
    const ctx: EffectContext = { state: s, actors: { self: "A", target: "C", attacker: "A" }, dice: scriptedDiceSource([15]), overlay };
    const r = interpretEffect([FORCE_SAVE_ATOM], ctx);
    return landedOn(r.steps);
  }

  test("self — resolves to the forcer/carrier (A)", () => {
    const landed = fireSave("entry_bind_save_self", "self");
    assertBinding({ binding: FAMILY_BOUND_ROLES.save.self, landed, carrier: "A", expectedReal: "A" });
  });

  test("target — resolves to the COMPELLED actor (C), independent of the carrier", () => {
    const landed = fireSave("entry_bind_save_target", "target");
    assertBinding({ binding: FAMILY_BOUND_ROLES.save.target, landed, carrier: "A", expectedReal: "C" });
  });

  test("attacker — resolves to the forcer (A) — same VALUE as self at this family (see block doc), but via a direct assignment (`attacker: selfId`), never the `?? h.source` alias mechanism", () => {
    const landed = fireSave("entry_bind_save_attacker", "attacker");
    assertBinding({ binding: FAMILY_BOUND_ROLES.save.attacker, landed, carrier: "A", expectedReal: "A" });
  });
});

// ── status (on_status_lost) — resolveStatusLostHandlers, direct-name lookup ────────────

describe("status — actor-ref binding via resolveStatusLostHandlers", () => {
  function fireStatusLost(entryId: string, role: "self" | "target" | "attacker"): string | undefined {
    const overlay = { ...SEED_OVERLAY, [entryId]: roleMarkerEntry(entryId, "on_status_lost", role) };
    const s = arena(withStatus(mech("A"), entryId), mech("B")); // B present as a bystander — proves attacker/target never land on it by accident
    const r = resolveStatusLostHandlers({ reason: "expired", state: s, combatantId: "A", lost: [{ name: entryId }], input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    // `resolveStatusLostHandlers` returns `null` when the fired clause emits ZERO steps
    // (e.g. an `attacker` ref that's genuinely unbound → the atom is a no-op) — a real,
    // expected outcome for the `unbound` case, not a test-setup error.
    return r ? landedOn(r.steps) : undefined;
  }

  test("self — the combatant that lost the status", () => {
    const landed = fireStatusLost("entry_bind_status_self", "self");
    assertBinding({ binding: FAMILY_BOUND_ROLES.status.self, landed, carrier: "A", expectedReal: "A" });
  });

  test("target — aliases to the carrier (A), never the bystander (B)", () => {
    const landed = fireStatusLost("entry_bind_status_target", "target");
    assertBinding({ binding: FAMILY_BOUND_ROLES.status.target, landed, carrier: "A", expectedReal: "A" });
  });

  test("attacker — unbound (no `fire.attacker` at this fire site) — the marker never lands anywhere", () => {
    const landed = fireStatusLost("entry_bind_status_attacker", "attacker");
    assertBinding({ binding: FAMILY_BOUND_ROLES.status.attacker, landed, carrier: "A" });
  });
});

// ── start_turn/end_turn/start_round/end_round — resolveLifecycleTrigger (one point per family,
// each its own family since the edge moved into the family name) ─────────────────────────

function lifecycleFamilyCase(family: "start_turn" | "end_turn" | "start_round" | "end_round", point: LifecycleTriggerPoint): void {
  describe(`${family} — actor-ref binding via resolveLifecycleTrigger (${point})`, () => {
    function fireLifecycle(entryId: string, role: "self" | "target" | "attacker"): string | undefined {
      const overlay = { ...SEED_OVERLAY, [entryId]: roleMarkerEntry(entryId, point, role) };
      const s = arena(withStatus(mech("A"), entryId), mech("B")); // B present as a bystander
      const r = resolveLifecycleTrigger({ state: s, point, carriers: ["A"], input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
      // null on zero emitted steps (the `unbound` case) — expected, not an error.
      return r ? landedOn(r.steps) : undefined;
    }

    test("self — the carrier", () => {
      const landed = fireLifecycle(`entry_bind_${family}_self`, "self");
      assertBinding({ binding: FAMILY_BOUND_ROLES[family].self, landed, carrier: "A", expectedReal: "A" });
    });

    test("target — aliases to the carrier (A), never the bystander (B)", () => {
      const landed = fireLifecycle(`entry_bind_${family}_target`, "target");
      assertBinding({ binding: FAMILY_BOUND_ROLES[family].target, landed, carrier: "A", expectedReal: "A" });
    });

    test("attacker — unbound — the marker never lands anywhere", () => {
      const landed = fireLifecycle(`entry_bind_${family}_attacker`, "attacker");
      assertBinding({ binding: FAMILY_BOUND_ROLES[family].attacker, landed, carrier: "A" });
    });
  });
}
lifecycleFamilyCase("start_turn", "turn_start");
lifecycleFamilyCase("end_turn", "turn_end");
lifecycleFamilyCase("start_round", "round_start");
lifecycleFamilyCase("end_round", "round_end");

// ── action (family, on_action_taken) — resolveActionTakenTrigger ──────────────────────

describe("action (family) — actor-ref binding via resolveActionTakenTrigger", () => {
  function fireActionTaken(entryId: string, role: "self" | "target" | "attacker", primaryTarget?: string): string | undefined {
    const overlay = { ...SEED_OVERLAY, [entryId]: roleMarkerEntry(entryId, "on_action_taken", role) };
    const s = arena(withStatus(mech("A"), entryId), mech("B"));
    const r = resolveActionTakenTrigger({
      state: s,
      carrierId: "A",
      actionId: "boost",
      input: diceInputSource(scriptedDiceSource([])),
      overlay,
      actorId: GM,
      ...(primaryTarget !== undefined ? { primaryTarget } : {}),
    });
    // null on zero emitted steps (the `unbound` case) — expected, not an error.
    return r ? landedOn(r.steps) : undefined;
  }

  test("self — the carrier", () => {
    const landed = fireActionTaken("entry_bind_action_self", "self");
    assertBinding({ binding: FAMILY_BOUND_ROLES.action.self, landed, carrier: "A", expectedReal: "A" });
  });

  // `action.target` is `ambiguous`, so it needs the SAME two-mode probe `resolveActivate`'s own
  // ambiguous `target` gets below — and for the same reason. A single case that omitted
  // `primaryTarget` could not discriminate `aliased_carrier` from `ambiguous` at all: both arms of
  // `assertBinding` compare against "A" when carrier and expectedReal are the same id, so the table
  // row could be corrupted either direction and this file would stay green. Mode 1 is what makes
  // the row load-bearing.
  test("target — ambiguous mode 1: the caller supplies primaryTarget (B) — resolves to the REAL supplied combatant", () => {
    const landed = fireActionTaken("entry_bind_action_target_supplied", "target", "B");
    assertBinding({ binding: FAMILY_BOUND_ROLES.action.target, landed, carrier: "A", expectedReal: "B" });
  });

  test("target — ambiguous mode 2: the caller omits primaryTarget — silently aliases to the carrier (A)", () => {
    const landed = fireActionTaken("entry_bind_action_target", "target");
    assertBinding({ binding: FAMILY_BOUND_ROLES.action.target, landed, carrier: "A", expectedReal: "A" });
  });

  test("attacker — unbound", () => {
    const landed = fireActionTaken("entry_bind_action_attacker", "attacker");
    assertBinding({ binding: FAMILY_BOUND_ROLES.action.attacker, landed, carrier: "A" });
  });
});

// ── move — resolveMoveTrigger ──────────────────────────────────────────────────────────

describe("move — actor-ref binding via resolveMoveTrigger", () => {
  function fireMove(entryId: string, role: "self" | "target" | "attacker"): string | undefined {
    const overlay = { ...SEED_OVERLAY, [entryId]: roleMarkerEntry(entryId, "on_move", role) };
    const s = arena(withStatus(mech("A"), entryId), mech("B"));
    const r = resolveMoveTrigger({ state: s, carrierId: "A", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    // null on zero emitted steps (the `unbound` case) — expected, not an error.
    return r ? landedOn(r.steps) : undefined;
  }

  test("self — the carrier", () => {
    const landed = fireMove("entry_bind_move_self", "self");
    assertBinding({ binding: FAMILY_BOUND_ROLES.move.self, landed, carrier: "A", expectedReal: "A" });
  });

  test("target — aliases to the carrier", () => {
    const landed = fireMove("entry_bind_move_target", "target");
    assertBinding({ binding: FAMILY_BOUND_ROLES.move.target, landed, carrier: "A", expectedReal: "A" });
  });

  test("attacker — unbound", () => {
    const landed = fireMove("entry_bind_move_attacker", "attacker");
    assertBinding({ binding: FAMILY_BOUND_ROLES.move.attacker, landed, carrier: "A" });
  });
});

// ── damage — resolveDamageTrigger (the non-attack bus site) — self=target=the damaged combatant,
// attacker unbound. The attack-window site binds a real attacker instead, which is what makes the
// table's `attacker` cell `ambiguous`: this block pins the bus half by hand. ──────────────────────

describe("damage — actor-ref binding via resolveDamageTrigger (the bus site)", () => {
  function fireDamage(entryId: string, role: "self" | "target" | "attacker"): string | undefined {
    const overlay = { ...SEED_OVERLAY, [entryId]: roleMarkerEntry(entryId, "on_damage_taken", role) };
    const s = arena(withStatus(mech("A"), entryId), mech("B"));
    const r = resolveDamageTrigger({ state: s, damagedId: "A", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    return r ? landedOn(r.steps) : undefined;
  }

  test("self — the damaged combatant", () => {
    const landed = fireDamage("entry_bind_damage_self", "self");
    assertBinding({ binding: FAMILY_BOUND_ROLES.damage.self, landed, carrier: "A", expectedReal: "A" });
  });

  test("target — the damaged combatant", () => {
    const landed = fireDamage("entry_bind_damage_target", "target");
    assertBinding({ binding: FAMILY_BOUND_ROLES.damage.target, landed, carrier: "A", expectedReal: "A" });
  });

  test("attacker — ambiguous in the table, and UNBOUND at this site (burn has no attacker)", () => {
    expect(FAMILY_BOUND_ROLES.damage.attacker).toBe("ambiguous");
    expect(fireDamage("entry_bind_damage_attacker", "attacker")).toBeUndefined();
  });
});

// ── trample — resolveTrampleTrigger — self=mover ("A"), target=crossed character ("B"),
// genuinely DISTINCT (the "attack"-shaped binding, unlike move's carrier-aliased target) ──────

describe("trample — actor-ref binding via resolveTrampleTrigger", () => {
  function fireTrample(entryId: string, role: "self" | "target" | "attacker"): string | undefined {
    const overlay = { ...SEED_OVERLAY, [entryId]: roleMarkerEntry(entryId, "on_trample", role) };
    const s = arena(withStatus(mech("A"), entryId), mech("B"));
    const r = resolveTrampleTrigger({ state: s, moverId: "A", crossedId: "B", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    // null on zero emitted steps (the `unbound` case) — expected, not an error.
    return r ? landedOn(r.steps) : undefined;
  }

  test("self — the mover", () => {
    const landed = fireTrample("entry_bind_trample_self", "self");
    assertBinding({ binding: FAMILY_BOUND_ROLES.trample.self, landed, carrier: "A", expectedReal: "A" });
  });

  test("target — the crossed character, distinct from the mover", () => {
    const landed = fireTrample("entry_bind_trample_target", "target");
    assertBinding({ binding: FAMILY_BOUND_ROLES.trample.target, landed, carrier: "A", expectedReal: "B" });
  });

  test("attacker — unbound", () => {
    const landed = fireTrample("entry_bind_trample_attacker", "attacker");
    assertBinding({ binding: FAMILY_BOUND_ROLES.trample.attacker, landed, carrier: "A" });
  });
});

// ── aura — resolveAuraTrigger — self=the drone's deployer ("A"), target=the character in its
// field ("B"), genuinely DISTINCT (trample's shape). The clause rides the deploying entry, gathered
// off the drone's `deployedFrom`, not a status. ──────────────────────────────────────────────

describe("aura — actor-ref binding via resolveAuraTrigger", () => {
  function fireAura(entryId: string, role: "self" | "target" | "attacker"): string | undefined {
    const overlay = { ...SEED_OVERLAY, [entryId]: roleMarkerEntry(entryId, "on_aura", role) };
    const drone: Combatant = { ...mech("D"), kind: "drone", pos: squareCell(1, 0), auraProfile: { radius: 2 }, deployedFrom: { combatantId: "A", entryId } };
    const s = arena({ ...mech("A"), pos: squareCell(9, 9) }, { ...mech("B"), pos: squareCell(2, 0) }, drone);
    const r = resolveAuraTrigger({ state: s, droneId: "D", targetId: "B", moment: "turn_start", input: diceInputSource(scriptedDiceSource([])), overlay, actorId: GM });
    return r ? landedOn(r.steps) : undefined;
  }

  test("self — the drone's deployer", () => {
    const landed = fireAura("entry_bind_aura_self", "self");
    assertBinding({ binding: FAMILY_BOUND_ROLES.aura.self, landed, carrier: "A", expectedReal: "A" });
  });

  test("target — the character in the field, distinct from the deployer", () => {
    const landed = fireAura("entry_bind_aura_target", "target");
    assertBinding({ binding: FAMILY_BOUND_ROLES.aura.target, landed, carrier: "A", expectedReal: "B" });
  });

  test("attacker — unbound", () => {
    const landed = fireAura("entry_bind_aura_attacker", "attacker");
    assertBinding({ binding: FAMILY_BOUND_ROLES.aura.attacker, landed, carrier: "A" });
  });
});

// ── resolveActivate — the `kind: "action"` clause path (NOT a TriggerFamily; ACTIVATE_BOUND_ROLES) ──

describe("kind:\"action\" activation — actor-ref binding via resolveActivate", () => {
  const ENTITY_ID = "entry_bind_activate";

  function activateEntry(role: "self" | "target" | "attacker"): OverlayEntry {
    return { id: ENTITY_ID, effects: [{ kind: "action", activation: "quick", effect: [markerAtom(role)] }] };
  }

  function fireActivate(role: "self" | "target" | "attacker", intentTarget?: string): string | undefined {
    const overlay = { [ENTITY_ID]: activateEntry(role) };
    const s = arena(mech("A"), mech("B"));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ENTITY_ID, ...(intentTarget !== undefined ? { target: intentTarget } : {}) };
    const effects: EffectsConfig = { overlay };
    const r = resolveActivate({ state: s, intent, input: diceInputSource(scriptedDiceSource([])), actorId: GM, effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    return landedOn(r.steps);
  }

  test("self — the activator", () => {
    const landed = fireActivate("self");
    assertBinding({ binding: ACTIVATE_BOUND_ROLES.self, landed, carrier: "A", expectedReal: "A" });
  });

  test("attacker — aliases to the activator (there is no real attacker concept at an activation)", () => {
    const landed = fireActivate("attacker");
    assertBinding({ binding: ACTIVATE_BOUND_ROLES.attacker, landed, carrier: "A", expectedReal: "A" });
  });

  test("target — ambiguous mode 1: intent supplies a target (B) — resolves to the REAL caller-supplied combatant", () => {
    const landed = fireActivate("target", "B");
    assertBinding({ binding: ACTIVATE_BOUND_ROLES.target, landed, carrier: "A", expectedReal: "B" });
  });

  test("target — ambiguous mode 2: intent omits target — silently aliases to the activator (A)", () => {
    const landed = fireActivate("target", undefined);
    assertBinding({ binding: ACTIVATE_BOUND_ROLES.target, landed, carrier: "A", expectedReal: "A" });
  });
});
