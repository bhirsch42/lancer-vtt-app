/**
 * Entry test — `ms_stasis_bolt` (Stasis Bolt, Harrison Armory, Core p.?): "This system charges as a
 * quick action, readying a projected stasis point. While it is charged, you gain the Interdiction
 * Point reaction. It can only hold one charge at a time, but charges last for the rest of the scene
 * or until used."
 *
 * Interdiction Point (Reaction, 1/round): "Trigger: You or an allied character within Range 5 are
 * targeted by a ranged attack. Effect: Make a contested ranged attack roll: if you win the
 * contested roll, the attack automatically misses. The Stasis Bolt loses its charge."
 *
 * The scene is real end to end through `refereeIntent`: Soil (S, the carrier) charges the bolt on
 * her own turn, then the enemy Ronin (R) takes its turn and fires its Rifle at Whiz (W), an ally 3
 * from Soil. The declared window (`declaredReactions.ts`) offers Interdiction Point to Soil before
 * Ronin rolls. Both sides have attack bonus +2 and every Evasion is 8, so the contest's dice decide
 * it: Soil's d20 is drawn first, then Ronin's, then (on a loss or a decline) Ronin's to-hit.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Combatant, type ContestStep, type EncounterCommand, type EncounterState, type ResolvedStep, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { GenericResolutionIntent, OverlayEntry, RefereePlan } from "@lancer-vtt/rules";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_stasis_bolt";
const CHARGED = "Stasis Bolt Charged";

const weapon = (id: string, range: WeaponProfile["range"], extra: Partial<WeaponProfile> = {}): WeaponProfile => ({
  id,
  name: id,
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  ...(range !== undefined ? { range } : {}),
  ...extra,
});
const RIFLE = weapon("Rifle", [{ kind: "range", val: 10 }]);
const BLADE = weapon("Blade", [{ kind: "threat", val: 1 }], { type: "Melee" });
const RELIABLE_RIFLE = weapon("Reliable Rifle", [{ kind: "range", val: 10 }], { reliable: 2 });
const BLAST = weapon("Launcher", [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }]);

const S = "soil";
const W = "whiz";
const R = "ronin";
const BOLT = [{ id: ENTITY_ID, instanceId: "system:0", name: "Stasis Bolt" }];

type SceneOpts = { whizX?: number; whizY?: number; charge?: boolean; ronin?: Partial<{ x: number; y: number; weapons: WeaponProfile[] }>; extra?: Combatant[]; bolt?: boolean };

const settled = (plan: RefereePlan): EncounterState => {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
};

const settledPlan = (plan: RefereePlan): RefereePlan => (settled(plan), plan);

/** Soil charges the bolt (unless `charge: false`) on her own turn, ends it, and Ronin activates. */
function scene(overlay: Record<string, OverlayEntry>, opts: SceneOpts = {}): EncounterState {
  let s = arena(
    combatant(S, { equippedSystems: opts.bolt === false ? [] : BOLT, pos: squareCell(0, 0) }),
    combatant(W, { weapons: [RIFLE], pos: squareCell(opts.whizX ?? 3, opts.whizY ?? 0) }),
    combatant(R, { allegiance: "npc", weapons: opts.ronin?.weapons ?? [RIFLE, BLADE, RELIABLE_RIFLE, BLAST], pos: squareCell(opts.ronin?.x ?? 8, opts.ronin?.y ?? 0) }),
    ...(opts.extra ?? []),
  );
  const act = (cmd: EncounterCommand) => (s = unwrap(applyEncounter(s, cmd)).state);
  act({ type: "activate_unit", actorId: "gm", combatantId: S });
  if (opts.charge !== false) s = settled(charge(s, overlay));
  act({ type: "end_turn", actorId: "gm", combatantId: S });
  act({ type: "activate_unit", actorId: "gm", combatantId: R });
  return s;
}

function charge(state: EncounterState, overlay: Record<string, OverlayEntry>): RefereePlan {
  const intent: RequestActivate = { type: "request_activate", actor: S, action: ENTITY_ID };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
}

/** Ronin attacks `target` (Whiz) with `weapon` (its Rifle). Brace is always declined. */
function roninAttacks(state: EncounterState, overlay: Record<string, OverlayEntry>, args: { dice: number[]; target?: string; weapon?: string; choices?: Record<string, string>; tech?: boolean }): RefereePlan {
  const target = args.target ?? W;
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: R,
    target: { kind: "unit", id: target },
    weapon: args.weapon ?? RIFLE.id,
    accuracy: 0,
    ...(args.tech ? { tech: true } : {}),
    choices: { [`brace:${target}`]: "decline", ...args.choices },
  };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource(args.dice), overlay, checkpointConsumers: [] });
}

const stepsOf = (c: EncounterCommand): ResolvedStep[] => (c.type === "apply_resolved" ? c.steps : c.type === "batch" ? c.commands.flatMap(stepsOf) : []);
const planSteps = (plan: RefereePlan): ResolvedStep[] => plan.entries.flatMap((e) => stepsOf(e.command));
const toHitOf = (plan: RefereePlan): ToHitStep => planSteps(plan).find((st): st is ToHitStep => st.op === "to_hit")!;
const contestOf = (plan: RefereePlan): ContestStep | undefined => planSteps(plan).find((st): st is ContestStep => st.op === "contest");
const hasCharge = (state: EncounterState): boolean => state.combatants[S]!.statuses.some((st) => st.name === CHARGED);

/** The Interdiction Point prompt for an attack on `target`, or `undefined` when there is none. */
function interdictionPrompt(plan: RefereePlan, target = W): string | undefined {
  const d = plan.needsDecision;
  return d !== undefined && d.who === S && d.title === "Interdiction Point" && d.promptId.startsWith(`${S}#${target}#`) ? d.promptId : undefined;
}

describe("ms_stasis_bolt — the Charge action and Interdiction Point at the declared window", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped, [CHARGED]: loadEntry(CHARGED) };

  test("the entry: a quick action that charges for the scene, and a declared, ranged, bystander reaction gated on the charge and on an ally within Range 5", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          condition: { op: "not", pred: { op: "has_status", who: "self", status: CHARGED } },
          effect: [{ op: "add_status", status: CHARGED, target: "self", until: { kind: "scene" } }],
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared", ranged: true },
          condition: {
            op: "and",
            preds: [
              { op: "has_status", who: "self", status: CHARGED },
              { op: "not", pred: { op: "hostile_to", who: "target", relativeTo: "self" } },
              { op: "range_to", who: "target", relativeTo: "self", max: 5 },
            ],
          },
          name: "Interdiction Point",
          optional: true,
          bystander: true,
          effect: [
            { op: "contested_roll", vs: "attacker", kind: "ranged_attack", on_win: [{ op: "cause_miss" }] },
            { op: "remove_status", status: CHARGED, target: "self" },
          ],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier accepts it", () => {
    const state = arena(combatant(S, { equippedSystems: BOLT }));
    expect(verifyEntryCarrier({ state, combatantId: S, entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("CHARGE: the quick action plants the charge for the scene, and a second charge is refused while one is held", () => {
    let state = arena(combatant(S, { equippedSystems: BOLT, pos: squareCell(0, 0) }));
    state = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: S })).state;
    state = settled(charge(state, overlay));
    expect(state.combatants[S]!.statuses.find((st) => st.name === CHARGED)).toMatchObject({ expiry: { kind: "scene" }, source: S });
    expect(charge(state, overlay).rejection?.message).toContain("can't use this now");
  });

  test("OFFER: Ronin's ranged attack on Whiz halts for Soil before any die is rolled, with Use and Decline", () => {
    const plan = roninAttacks(scene(overlay), overlay, { dice: [] });
    expect(interdictionPrompt(plan)).toBeDefined();
    expect(plan.needsDecision).toMatchObject({ title: "Interdiction Point", options: [{ id: "use", label: "Use" }, { id: "decline", label: "Decline" }] });
  });

  test("WIN: Soil's 10 beats Ronin's 5, the attack misses without a d20, the charge and Soil's reaction are spent, all in one resolution", () => {
    const state = scene(overlay);
    const promptId = interdictionPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const plan = roninAttacks(state, overlay, { dice: [10, 5], choices: { [promptId]: "use" } });
    const after = settled(plan);
    expect(contestOf(plan)).toMatchObject({ challenger: S, defender: R, challengerRoll: { d20: 10, bonus: 2, total: 12 }, defenderRoll: { d20: 5, bonus: 2, total: 7 }, winner: "challenger", tie: false });
    expect(toHitOf(plan)).toMatchObject({ attacker: R, target: W, d20: 0, result: "miss", forcedMiss: { interdictedBy: S } });
    expect(after.combatants[W]!.current.hp).toBe(20);
    expect(hasCharge(after)).toBe(false);
    expect(after.activation.reactionSlot[S]).toBe(0);
    expect(after.activation.reactionUses[S]).toMatchObject({ [ENTITY_ID]: 1 });
    // One undo: the contest, the charge removal and the attack ride the plan's first entry.
    const first = stepsOf(plan.entries[0]!.command).map((st) => st.op);
    expect(first.indexOf("contest")).toBeLessThan(first.indexOf("to_hit"));
    expect(first).toContain("status_remove");
    expect(plan.entries[0]!.command.type === "batch" && plan.entries[0]!.command.commands.some((c) => c.type === "spend_reaction" && c.combatantId === S)).toBe(true);
  });

  test("TIE: the initiator wins, so 10 against 10 still makes the attack miss", () => {
    const state = scene(overlay);
    const promptId = interdictionPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const plan = roninAttacks(state, overlay, { dice: [10, 10], choices: { [promptId]: "use" } });
    settled(plan);
    expect(contestOf(plan)).toMatchObject({ winner: "challenger", tie: true });
    expect(toHitOf(plan).forcedMiss).toEqual({ interdictedBy: S });
  });

  test("LOSE: Soil's 5 loses to Ronin's 10, the attack rolls normally and hits, and the charge is gone anyway", () => {
    const state = scene(overlay);
    const promptId = interdictionPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const plan = roninAttacks(state, overlay, { dice: [5, 10, 15, 3], choices: { [promptId]: "use" } });
    const after = settled(plan);
    expect(contestOf(plan)).toMatchObject({ winner: "defender" });
    expect(toHitOf(plan)).toMatchObject({ d20: 15, result: "hit" });
    expect(toHitOf(plan).forcedMiss).toBeUndefined();
    expect(after.combatants[W]!.current.hp).toBe(20 - 3);
    expect(hasCharge(after)).toBe(false);
    expect(after.activation.reactionSlot[S]).toBe(0);
  });

  test("DECLINE: no contest, the charge is kept, nothing is spent, and the attack rolls", () => {
    const state = scene(overlay);
    const promptId = interdictionPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const plan = roninAttacks(state, overlay, { dice: [15, 3], choices: { [promptId]: "decline" } });
    const after = settled(plan);
    expect(contestOf(plan)).toBeUndefined();
    expect(toHitOf(plan)).toMatchObject({ d20: 15, result: "hit" });
    expect(hasCharge(after)).toBe(true);
    expect(after.activation.reactionSlot[S] ?? 1).toBe(1);
  });

  test("RELIABLE still lands on an automatic miss (ruling 3)", () => {
    const state = scene(overlay);
    const promptId = interdictionPrompt(roninAttacks(state, overlay, { dice: [], weapon: RELIABLE_RIFLE.id }))!;
    const after = settled(roninAttacks(state, overlay, { dice: [10, 5], weapon: RELIABLE_RIFLE.id, choices: { [promptId]: "use" } }));
    expect(after.combatants[W]!.current.hp).toBe(20 - 2);
  });

  test("YOU: an attack on Soil herself is offered too", () => {
    const plan = roninAttacks(scene(overlay), overlay, { dice: [], target: S });
    expect(interdictionPrompt(plan, S)).toBeDefined();
  });

  test("AREA: a Blast catching Whiz and Soil offers once per target until Soil reacts", () => {
    const state = scene(overlay, { whizX: 1 });
    const blast = (choices: Record<string, string>, dice: number[]): RefereePlan =>
      refereeIntent(
        state,
        { type: "request_attack", attacker: R, target: { kind: "cell", cell: squareCell(1, 0) }, weapon: BLAST.id, accuracy: 0, choices: { [`brace:${W}`]: "decline", [`brace:${S}`]: "decline", ...choices } } as GenericResolutionIntent,
        { actorId: "authority", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] },
      );
    // Catch order is id order: Soil first, then Whiz.
    const first = blast({}, []);
    const forSoil = interdictionPrompt(first, S)!;
    expect(forSoil).toBeDefined();
    const declined = blast({ [forSoil]: "decline" }, []);
    const forWhiz = interdictionPrompt(declined, W)!;
    expect(forWhiz).toBeDefined();
    // Accepting for Soil spends the reaction, so Whiz's offer never comes; only Soil's to-hit is automatic.
    // The contest (10 v 5), the shared pool's base and crit d6s (3, 4), then Whiz's to-hit (15).
    const plan = blast({ [forSoil]: "use" }, [10, 5, 3, 4, 15]);
    settled(plan);
    const toHits = planSteps(plan).filter((st): st is ToHitStep => st.op === "to_hit");
    expect(toHits.map((t) => [t.target, t.result, t.forcedMiss !== undefined])).toEqual([
      [S, "miss", true],
      [W, "hit", false],
    ]);
  });

  describe("wrong carrier: no offer", () => {
    test("an uncharged bolt", () => {
      expect(interdictionPrompt(roninAttacks(scene(overlay, { charge: false }), overlay, { dice: [15, 3] }))).toBeUndefined();
    });

    test("an ally 6 away (Range 5)", () => {
      expect(interdictionPrompt(roninAttacks(scene(overlay, { whizX: 6 }), overlay, { dice: [15, 3] }))).toBeUndefined();
    });

    test("a melee attack", () => {
      const state = scene(overlay, { ronin: { x: 4 } });
      expect(interdictionPrompt(roninAttacks(state, overlay, { dice: [15, 3], weapon: BLADE.id }))).toBeUndefined();
    });

    test("a tech attack", () => {
      // An Invade (Fragment Signal) at d20 15 hits Whiz's E-Defense 8: resolved, with no prompt.
      const plan = roninAttacks(scene(overlay), overlay, { dice: [15], tech: true, weapon: "act_invade", choices: { invade_option: "fragment_signal" } });
      expect(interdictionPrompt(plan)).toBeUndefined();
      expect(toHitOf(settledPlan(plan))).toMatchObject({ vs: "edef", result: "hit" });
    });

    test("an enemy target: Whiz attacks Ronin's ally, within 5 of Soil", () => {
      const state = scene(overlay, { extra: [combatant("goon", { allegiance: "npc", pos: squareCell(0, 2) })] });
      const swapped = unwrap(applyEncounter(unwrap(applyEncounter(state, { type: "end_turn", actorId: "gm", combatantId: R })).state, { type: "activate_unit", actorId: "gm", combatantId: W })).state;
      const intent: RequestAttack = { type: "request_attack", attacker: W, target: { kind: "unit", id: "goon" }, weapon: RIFLE.id, accuracy: 0, choices: { "brace:goon": "decline" } };
      const plan = refereeIntent(swapped, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([15, 3]), overlay, checkpointConsumers: [] });
      expect(interdictionPrompt(plan, "goon")).toBeUndefined();
      settled(plan);
    });

    test("an activation on Whiz (Lock On) is not an attack", () => {
      const intent: RequestActivate = { type: "request_activate", actor: R, action: "act_lock_on", target: W };
      const plan = refereeIntent(scene(overlay), intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
      expect(interdictionPrompt(plan)).toBeUndefined();
      expect(settled(plan).combatants[W]!.statuses.some((st) => st.name === "Lock On")).toBe(true);
    });

    test("no Stasis Bolt at all", () => {
      const state = scene(overlay, { bolt: false, charge: false });
      expect(interdictionPrompt(roninAttacks(state, overlay, { dice: [15, 3] }))).toBeUndefined();
    });

    test("1/round: a recharged bolt with a refreshed slot is not offered again the same round", () => {
      const state = scene(overlay);
      const promptId = interdictionPrompt(roninAttacks(state, overlay, { dice: [] }))!;
      const after = settled(roninAttacks(state, overlay, { dice: [10, 5], choices: { [promptId]: "use" } }));
      const recharged: EncounterState = {
        ...after,
        combatants: { ...after.combatants, [S]: { ...after.combatants[S]!, statuses: [{ name: CHARGED, expiry: { kind: "scene" }, source: S }] } },
        activation: { ...after.activation, reactionSlot: { ...after.activation.reactionSlot, [S]: 1 } },
      };
      expect(interdictionPrompt(roninAttacks(recharged, overlay, { dice: [15, 3] }))).toBeUndefined();
    });
  });
});

describe("ms_stasis_bolt under a Sentinel Drone: one attack, both pre-roll fires, in order (ll1-drones 5.1 with ll1-granted-reactions S2)", () => {
  const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), [CHARGED]: loadEntry(CHARGED), ms_sentinel_drone: loadEntry("ms_sentinel_drone") };
  // Whiz's sentinel at (8,2): its Burst 2 perimeter holds Ronin at (8,0).
  const sentinel: Combatant = {
    ...combatant("sentinel", { pos: squareCell(8, 2), maxHp: 5 }),
    kind: "drone",
    name: "Sentinel Drone",
    auraProfile: { radius: 2 },
    deployedFrom: { combatantId: W, entryId: "ms_sentinel_drone" },
  };

  test("Sentinel's 3 lands first, then the Interdiction contest, then the forced miss; the plan is one entry and its inverse restores everything", () => {
    const state = scene(overlay, { extra: [sentinel] });
    const promptId = interdictionPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    expect(promptId).toBeDefined();
    const plan = roninAttacks(state, overlay, { dice: [10, 5], choices: { [promptId]: "use" } });
    const after = settled(plan);
    expect(after.combatants[R]!.current.hp).toBe(17);
    expect(after.combatants[W]!.current.hp).toBe(20);
    expect(toHitOf(plan)).toMatchObject({ result: "miss", forcedMiss: { interdictedBy: S } });
    expect(plan.entries).toHaveLength(1);
    const ops = stepsOf(plan.entries[0]!.command).map((st) => (st.op === "damage" ? `damage:${st.target}` : st.op));
    expect(ops.indexOf(`damage:${R}`)).toBeGreaterThanOrEqual(0);
    expect(ops.indexOf(`damage:${R}`)).toBeLessThan(ops.indexOf("contest"));
    expect(ops.indexOf("contest")).toBeLessThan(ops.indexOf("to_hit"));
    // One undo: re-apply the entry to the pre-attack state, then its inverse.
    const applied = unwrap(applyEncounter(state, plan.entries[0]!.command));
    const undone = unwrap(applyEncounter(applied.state, applied.inverse)).state;
    // A resource delta's inverse leaves a 0 where the key was absent (the attack ordinal); that is the reducer's, not this pass's.
    const settledResources = (st: EncounterState) =>
      Object.fromEntries(Object.entries(st.combatants).map(([id, c]) => [id, { ...c, current: { ...c.current, resources: Object.fromEntries(Object.entries(c.current.resources ?? {}).filter(([, v]) => v !== 0)) } }]));
    expect(settledResources(undone)).toEqual(settledResources(state));
    expect(undone.activation).toEqual(state.activation);
  });
});
