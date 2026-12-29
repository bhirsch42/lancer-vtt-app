/**
 * Entry test — `ms_mimic_mesh` (Mimic Mesh, Gorgon LL1): "Choose an allied character within
 * Sensors: until the end of your next turn, you gain the Battlefield Awareness reaction."
 *
 * Battlefield Awareness (Reaction): "Trigger: A hostile action is taken against your target.
 * Effect: You may move 3 spaces towards your target, by the most direct route possible. This
 * movement interrupts and resolves before the triggering action, ignores engagement and doesn't
 * provoke reactions. This reaction can be taken as many times per round as it is triggered."
 *
 * The scene is real end to end through `refereeIntent`: Soil (S, the carrier, Sensors 10) marks
 * Whiz (W, an ally 5 away) on her own turn, then the enemy Ronin (R) takes its turn and attacks
 * Whiz. The declared window offers Battlefield Awareness to Soil before Ronin rolls; on Use she
 * moves 3 toward Whiz and the attack resolves against that state (ruling 2).
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, type Cell, type Combatant, type EncounterCommand, type EncounterState, type ResolvedStep, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { GenericResolutionIntent, OverlayEntry, RefereePlan } from "@lancer-vtt/rules";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_mimic_mesh";
const MARK = "Mimic Mesh Target";

const weapon = (id: string, range: WeaponProfile["range"]): WeaponProfile => ({
  id,
  name: id,
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range,
});
const RIFLE = weapon("Rifle", [{ kind: "range", val: 15 }]);
const BLAST = weapon("Launcher", [{ kind: "range", val: 15 }, { kind: "blast", val: 1 }]);

const S = "soil";
const W = "whiz";
const R = "ronin";
const MESH = [{ id: ENTITY_ID, instanceId: "system:0", name: "Mimic Mesh" }];

const withSensors = (c: Combatant, sensors = 10): Combatant => ({ ...c, base: { ...c.base, sensors } });

type SceneOpts = { whiz?: Cell; mark?: string | false; mesh?: boolean; extra?: Combatant[] };

const settled = (plan: RefereePlan): EncounterState => {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
};

function activate(state: EncounterState, overlay: Record<string, OverlayEntry>, target: string): RefereePlan {
  const intent: RequestActivate = { type: "request_activate", actor: S, action: ENTITY_ID, target };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
}

function board(opts: SceneOpts = {}): EncounterState {
  return arena(
    withSensors(combatant(S, { equippedSystems: opts.mesh === false ? [] : MESH, pos: squareCell(0, 0) })),
    combatant(W, { weapons: [RIFLE], pos: opts.whiz ?? squareCell(5, 0) }),
    combatant(R, { allegiance: "npc", weapons: [RIFLE, BLAST], pos: squareCell(12, 0) }),
    ...(opts.extra ?? []),
  );
}

/** Soil marks `mark` (Whiz unless `mark: false`) on her own turn, ends it, and Ronin activates. */
function scene(overlay: Record<string, OverlayEntry>, opts: SceneOpts = {}): EncounterState {
  let s = board(opts);
  const act = (cmd: EncounterCommand) => (s = unwrap(applyEncounter(s, cmd)).state);
  act({ type: "activate_unit", actorId: "gm", combatantId: S });
  if (opts.mark !== false) s = settled(activate(s, overlay, opts.mark ?? W));
  act({ type: "end_turn", actorId: "gm", combatantId: S });
  act({ type: "activate_unit", actorId: "gm", combatantId: R });
  return s;
}

function roninAttacks(state: EncounterState, overlay: Record<string, OverlayEntry>, args: { dice: number[]; target?: string; choices?: Record<string, string> }): RefereePlan {
  const target = args.target ?? W;
  const intent: RequestAttack = { type: "request_attack", attacker: R, target: { kind: "unit", id: target }, weapon: RIFLE.id, accuracy: 0, choices: { [`brace:${target}`]: "decline", ...args.choices } };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource(args.dice), overlay, checkpointConsumers: [] });
}

const stepsOf = (c: EncounterCommand): ResolvedStep[] => (c.type === "apply_resolved" ? c.steps : c.type === "batch" ? c.commands.flatMap(stepsOf) : []);
const planSteps = (plan: RefereePlan): ResolvedStep[] => plan.entries.flatMap((e) => stepsOf(e.command));

/** The Battlefield Awareness prompt for an attack on `target`, or `undefined` when there is none. */
function awarenessPrompt(plan: RefereePlan, target = W): string | undefined {
  const d = plan.needsDecision;
  return d !== undefined && d.who === S && d.title === "Battlefield Awareness" && d.promptId.startsWith(`${S}#${target}#`) ? d.promptId : undefined;
}

const markOn = (state: EncounterState, id: string) => state.combatants[id]!.statuses.find((st) => st.name === MARK);

describe("ms_mimic_mesh — the mark and Battlefield Awareness at the declared window", () => {
  const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: loadEntry(ENTITY_ID), [MARK]: loadEntry(MARK) };

  test("the entry: a quick action that marks an ally within Sensors, and an unlimited declared bystander move toward the marked ally", () => {
    expect(loadEntry(ENTITY_ID)).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          condition: {
            op: "and",
            preds: [
              { op: "not", pred: { op: "target_is", who: "self" } },
              { op: "not", pred: { op: "hostile_to", who: "target", relativeTo: "self" } },
              { op: "range_to", who: "target", relativeTo: "self", max: "sensors" },
            ],
          },
          effect: [
            { op: "remove_status_from_source", status: MARK },
            { op: "add_status", status: MARK, target: "target", until: { kind: "turn", edge: "end", who: "source" } },
          ],
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared", hostileActions: true },
          condition: {
            op: "and",
            preds: [
              { op: "has_status", who: "target", status: MARK, source: { actor: "self" } },
              { op: "hostile_to", who: "attacker", relativeTo: "target" },
            ],
          },
          name: "Battlefield Awareness",
          optional: true,
          bystander: true,
          frequency: "unlimited",
          effect: [{ op: "move_self_toward_target", dist: 3, toward: "target" }],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier accepts it", () => {
    const state = arena(combatant(S, { equippedSystems: MESH }));
    expect(verifyEntryCarrier({ state, combatantId: S, entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("MARK: Whiz is marked, sourced by Soil, until the end of Soil's next turn", () => {
    expect(markOn(scene(overlay), W)).toMatchObject({ source: S, expiry: { kind: "turn", edge: "end", who: "source" } });
  });

  test("MARK refusals: Soil herself, an enemy, and an ally beyond Sensors", () => {
    let s = board({ whiz: squareCell(11, 0) });
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: S })).state;
    for (const target of [S, R, W]) expect(activate(s, overlay, target).rejection?.message).toContain("can't use this now");
    // Sensors 10 reaches Whiz at 10.
    s = board({ whiz: squareCell(10, 0) });
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: S })).state;
    expect(markOn(settled(activate(s, overlay, W)), W)).toBeDefined();
  });

  test("RE-MARK: marking another ally moves the mark, one target at a time", () => {
    const tee = combatant("tee", { pos: squareCell(0, 3) });
    let s = board({ extra: [tee] });
    s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: S })).state;
    s = settled(activate(s, overlay, W));
    s = settled(activate(s, overlay, "tee"));
    expect(markOn(s, W)).toBeUndefined();
    expect(markOn(s, "tee")).toMatchObject({ source: S });
  });

  test("OFFER: Ronin's attack on Whiz halts for Soil before any die is rolled", () => {
    const plan = roninAttacks(scene(overlay), overlay, { dice: [] });
    expect(awarenessPrompt(plan)).toBeDefined();
    expect(plan.needsDecision).toMatchObject({ title: "Battlefield Awareness", options: [{ id: "use", label: "Use" }, { id: "decline", label: "Decline" }] });
  });

  test("USE: Soil moves 3 toward Whiz before the attack, spends her reaction, and the attack resolves after, in one resolution", () => {
    const state = scene(overlay);
    const prompt = awarenessPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const plan = roninAttacks(state, overlay, { dice: [15, 3], choices: { [prompt]: "use" } });
    const after = settled(plan);
    expect(after.combatants[S]!.pos).toEqual(squareCell(3, 0));
    expect(after.combatants[W]!.current.hp).toBe(20 - 3);
    expect(after.activation.reactionSlot[S]).toBe(0);
    const ops = stepsOf(plan.entries[0]!.command).map((st) => st.op);
    expect(ops.indexOf("forced_move")).toBeLessThan(ops.indexOf("to_hit"));
  });

  test("DECLINE: Soil stays put and keeps her reaction", () => {
    const state = scene(overlay);
    const prompt = awarenessPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const after = settled(roninAttacks(state, overlay, { dice: [15, 3], choices: { [prompt]: "decline" } }));
    expect(after.combatants[S]!.pos).toEqual(squareCell(0, 0));
    expect(after.activation.reactionSlot[S] ?? 1).toBe(1);
  });

  test("RULING 2: Ronin's Blast 1 at Whiz catches Soil once she moves into it", () => {
    // Whiz at (4,0); Soil moves 3 to (3,0), inside the Blast 1 centred on Whiz.
    const state = scene(overlay, { whiz: squareCell(4, 0) });
    const blast = (choices: Record<string, string>, dice: number[]): RefereePlan =>
      refereeIntent(
        state,
        { type: "request_attack", attacker: R, target: { kind: "cell", cell: squareCell(4, 0) }, weapon: BLAST.id, accuracy: 0, choices: { [`brace:${W}`]: "decline", [`brace:${S}`]: "decline", ...choices } } as GenericResolutionIntent,
        { actorId: "authority", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] },
      );
    const prompt = awarenessPrompt(blast({}, []))!;
    expect(prompt).toBeDefined();
    // Declined, Soil (4 away) is outside the Blast: one to-hit, Whiz's.
    const declined = blast({ [prompt]: "decline" }, [3, 4, 15]);
    settled(declined);
    expect(planSteps(declined).filter((st): st is ToHitStep => st.op === "to_hit").map((t) => t.target)).toEqual([W]);
    // Used, she is caught: the shared pool (3, crit 4), then a to-hit per target in id order.
    const used = blast({ [prompt]: "use" }, [3, 4, 15, 15]);
    settled(used);
    expect(planSteps(used).filter((st): st is ToHitStep => st.op === "to_hit").map((t) => t.target)).toEqual([S, W]);
  });

  describe("8.2: a hostile activation naming Whiz", () => {
    const roninActs = (state: EncounterState, args: { action: string; actor?: string; target?: string; choices?: Record<string, string> }): RefereePlan => {
      const intent: RequestActivate = { type: "request_activate", actor: args.actor ?? R, action: args.action, target: args.target ?? W, ...(args.choices ? { choices: args.choices } : {}) };
      return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
    };

    test("LOCK ON: offered before the Lock On lands; on Use Soil moves 3 and Whiz is still Locked On, in one resolution", () => {
      const state = scene(overlay);
      const prompt = awarenessPrompt(roninActs(state, { action: "act_lock_on" }))!;
      expect(prompt).toBeDefined();
      const plan = roninActs(state, { action: "act_lock_on", choices: { [prompt]: "use" } });
      const after = settled(plan);
      expect(after.combatants[S]!.pos).toEqual(squareCell(3, 0));
      expect(after.combatants[W]!.statuses.some((st) => st.name === "Lock On")).toBe(true);
      expect(after.activation.reactionSlot[S]).toBe(0);
      const ops = stepsOf(plan.entries[0]!.command).map((st) => st.op);
      expect(ops.indexOf("forced_move")).toBeLessThan(ops.indexOf("status_add"));
    });

    test("FULL TECH: a Lock On pick on Whiz opens the window too", () => {
      const intent = { type: "request_full_tech", actor: R, option: "lock_on", target: W };
      const plan = refereeIntent(scene(overlay), intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
      expect(awarenessPrompt(plan)).toBeDefined();
    });

    test("DECLINE: the Lock On lands and Soil stays put", () => {
      const state = scene(overlay);
      const prompt = awarenessPrompt(roninActs(state, { action: "act_lock_on" }))!;
      const after = settled(roninActs(state, { action: "act_lock_on", choices: { [prompt]: "decline" } }));
      expect(after.combatants[S]!.pos).toEqual(squareCell(0, 0));
      expect(after.combatants[W]!.statuses.some((st) => st.name === "Lock On")).toBe(true);
    });

    test("wrong carrier: an ally's Bolster on Whiz is not hostile, and a Lock On on an unmarked ally offers nothing", () => {
      const tee = combatant("tee", { pos: squareCell(0, 3) });
      let s = scene(overlay, { extra: [tee] });
      expect(awarenessPrompt(roninActs(s, { action: "act_lock_on", target: "tee" }), "tee")).toBeUndefined();
      s = unwrap(applyEncounter(unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: R })).state, { type: "activate_unit", actorId: "gm", combatantId: "tee" })).state;
      expect(awarenessPrompt(roninActs(s, { action: "act_bolster", actor: "tee" }))).toBeUndefined();
    });
  });

  test("UNLIMITED: a used Battlefield Awareness is offered again once Soil's reaction refreshes, the same round", () => {
    const state = scene(overlay);
    const prompt = awarenessPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const after = settled(roninAttacks(state, overlay, { dice: [15, 3], choices: { [prompt]: "use" } }));
    const refreshed: EncounterState = { ...after, activation: { ...after.activation, reactionSlot: { ...after.activation.reactionSlot, [S]: 1 } } };
    expect(awarenessPrompt(roninAttacks(refreshed, overlay, { dice: [] }))).toBeDefined();
  });

  describe("wrong carrier: no offer", () => {
    test("no mark placed", () => {
      const plan = roninAttacks(scene(overlay, { mark: false }), overlay, { dice: [15, 3] });
      expect(awarenessPrompt(plan)).toBeUndefined();
      settled(plan);
    });

    test("an attack on a different ally", () => {
      const tee = combatant("tee", { pos: squareCell(0, 3) });
      const plan = roninAttacks(scene(overlay, { extra: [tee] }), overlay, { dice: [15, 3], target: "tee" });
      expect(awarenessPrompt(plan, "tee")).toBeUndefined();
      settled(plan);
    });

    test("an expired mark", () => {
      const state = scene(overlay);
      const expired: EncounterState = { ...state, combatants: { ...state.combatants, [W]: { ...state.combatants[W]!, statuses: [] } } };
      expect(awarenessPrompt(roninAttacks(expired, overlay, { dice: [15, 3] }))).toBeUndefined();
    });

    test("another carrier's mark on Whiz", () => {
      const state = scene(overlay, { mark: false });
      const foreign: EncounterState = { ...state, combatants: { ...state.combatants, [W]: { ...state.combatants[W]!, statuses: [{ name: MARK, source: "tee", expiry: { kind: "turn", edge: "end", who: "source" } }] } } };
      expect(awarenessPrompt(roninAttacks(foreign, overlay, { dice: [15, 3] }))).toBeUndefined();
    });

    test("an ally's attack on Whiz is not hostile", () => {
      const tee = combatant("tee", { weapons: [RIFLE], pos: squareCell(0, 3) });
      let s = scene(overlay, { extra: [tee] });
      s = unwrap(applyEncounter(unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: R })).state, { type: "activate_unit", actorId: "gm", combatantId: "tee" })).state;
      const intent: RequestAttack = { type: "request_attack", attacker: "tee", target: { kind: "unit", id: W }, weapon: RIFLE.id, accuracy: 0, choices: { [`brace:${W}`]: "decline" } };
      const plan = refereeIntent(s, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([15, 3]), overlay, checkpointConsumers: [] });
      expect(awarenessPrompt(plan)).toBeUndefined();
    });

    test("no Mimic Mesh at all", () => {
      const plan = roninAttacks(scene(overlay, { mesh: false, mark: false }), overlay, { dice: [15, 3] });
      expect(awarenessPrompt(plan)).toBeUndefined();
    });
  });
});
