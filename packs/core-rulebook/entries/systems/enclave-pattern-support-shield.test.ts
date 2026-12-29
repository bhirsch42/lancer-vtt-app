/**
 * Entry test — `ms_enclave_pattern_support_shield` (ENCLAVE-Pattern Support Shield, Saladin LL1):
 * "This system generates a burst 3 dome that lasts until the end of your next turn. You become
 * Immobilized for the duration, but any ranged or melee attacks made against characters within the
 * affected area from outside the dome receive +1 Difficulty. Additionally, gain the Blinkfield
 * Intervention reaction while the shield is active."
 *
 * Blinkfield Intervention (Reaction, 1/round, 2 Heat Self): "Trigger: A character or object within
 * the affected area is attacked. Effect: Grant the attack's target Resistance to all damage from
 * this attack."
 *
 * The scene is real end to end through `refereeIntent`: Soil (S, the carrier) raises the dome on
 * her own turn at (0,0), then the enemy Ronin (R, at (8,0), outside) takes its turn and fires its
 * Rifle at Whiz (W), an ally at (2,0) inside the dome. Ronin's attack bonus is +2 and every Evasion
 * is 8; the dome's Difficulty d6 is drawn after the d20, then the damage die.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, hasStatus, squareCell, type EncounterCommand, type EncounterState, type ResolvedStep, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { GenericResolutionIntent, OverlayEntry, RefereePlan } from "@lancer-vtt/rules";
import { refereeIntent, scriptedDiceSource, SEED_OVERLAY, SHIELD_DOME, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_enclave_pattern_support_shield";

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
const RIFLE = weapon("Rifle", [{ kind: "range", val: 10 }]);

const S = "soil";
const W = "whiz";
const R = "ronin";
const SHIELD = [{ id: ENTITY_ID, instanceId: "system:0", name: "ENCLAVE-Pattern Support Shield" }];

type SceneOpts = { whizX?: number; roninX?: number; raise?: boolean; shield?: boolean };

const settled = (plan: RefereePlan): EncounterState => {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
};

function raise(state: EncounterState, overlay: Record<string, OverlayEntry>): RefereePlan {
  const intent: RequestActivate = { type: "request_activate", actor: S, action: ENTITY_ID };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
}

/** Soil raises the dome (unless `raise: false`) on her own turn, ends it, and Ronin activates. */
function scene(overlay: Record<string, OverlayEntry>, opts: SceneOpts = {}): EncounterState {
  let s = arena(
    combatant(S, { equippedSystems: opts.shield === false ? [] : SHIELD, pos: squareCell(0, 0) }),
    combatant(W, { weapons: [RIFLE], pos: squareCell(opts.whizX ?? 2, 0) }),
    combatant(R, { allegiance: "npc", weapons: [RIFLE], pos: squareCell(opts.roninX ?? 8, 0) }),
  );
  const act = (cmd: EncounterCommand) => (s = unwrap(applyEncounter(s, cmd)).state);
  act({ type: "activate_unit", actorId: "gm", combatantId: S });
  if (opts.raise !== false) s = settled(raise(s, overlay));
  act({ type: "end_turn", actorId: "gm", combatantId: S });
  act({ type: "activate_unit", actorId: "gm", combatantId: R });
  return s;
}

/** Ronin attacks `target` (Whiz) with its Rifle. Brace is always declined. */
function roninAttacks(state: EncounterState, overlay: Record<string, OverlayEntry>, args: { dice: number[]; target?: string; choices?: Record<string, string>; tech?: boolean }): RefereePlan {
  const target = args.target ?? W;
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: R,
    target: { kind: "unit", id: target },
    weapon: args.tech ? "act_invade" : RIFLE.id,
    accuracy: 0,
    ...(args.tech ? { tech: true } : {}),
    choices: { [`brace:${target}`]: "decline", ...(args.tech ? { invade_option: "fragment_signal" } : {}), ...args.choices },
  };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource(args.dice), overlay, checkpointConsumers: [] });
}

const stepsOf = (c: EncounterCommand): ResolvedStep[] => (c.type === "apply_resolved" ? c.steps : c.type === "batch" ? c.commands.flatMap(stepsOf) : []);
const planSteps = (plan: RefereePlan): ResolvedStep[] => plan.entries.flatMap((e) => stepsOf(e.command));
const toHitOf = (plan: RefereePlan): ToHitStep => planSteps(plan).find((st): st is ToHitStep => st.op === "to_hit")!;

/** The Blinkfield prompt for an attack on `target`, or `undefined` when there is none. */
function blinkfieldPrompt(plan: RefereePlan, target = W): string | undefined {
  const d = plan.needsDecision;
  return d !== undefined && d.who === S && d.title === "Blinkfield Intervention" && d.promptId.startsWith(`${S}#${target}#`) ? d.promptId : undefined;
}

const DOME_TERM = { name: SHIELD_DOME, carrier: S, side: "target" as const, value: -1 };

describe("ms_enclave_pattern_support_shield — the dome and Blinkfield Intervention", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the entry: a quick action that raises a Burst 3 dome and Immobilizes the carrier, and a declared bystander reaction gated on her dome", () => {
    const untilMyNextTurnEnd = { kind: "turn" as const, edge: "end" as const, who: "source" as const };
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            { op: "create_area", origin: "self", shape: "disk", size: 3, grants: "outside_attack_difficulty", until: untilMyNextTurnEnd },
            { op: "add_status", status: "Immobilized", target: "self", until: untilMyNextTurnEnd },
          ],
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared" },
          condition: { op: "in_area", who: "target", source: "self", grants: "outside_attack_difficulty" },
          name: "Blinkfield Intervention",
          optional: true,
          bystander: true,
          effect: [{ op: "add_heat", target: "self", amount: 2 }, { op: "resist_pending_damage" }],
        },
      ],
    });
  });

  test("reachability convention: the fixture carries the system in base.equippedSystems and verifyEntryCarrier accepts it", () => {
    const state = arena(combatant(S, { equippedSystems: SHIELD }));
    expect(verifyEntryCarrier({ state, combatantId: S, entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("RAISE: a dome on Soil's cell until the end of her next turn, and Soil Immobilized for the same span", () => {
    const state = scene(overlay);
    const domes = Object.values(state.areaEffects ?? {});
    expect(domes).toHaveLength(1);
    expect(domes[0]).toMatchObject({ origin: squareCell(0, 0), shape: "disk", size: 3, grants: "outside_attack_difficulty", source: S, expiry: { kind: "turn", edge: "end", who: "source" } });
    const immobilized = state.combatants[S]!.statuses.find((st) => st.name === "Immobilized");
    expect(immobilized).toMatchObject({ source: S, expiry: { kind: "turn", edge: "end", who: "source" } });
    // Raised on her own turn, so it survives that turn's end: both run to the end of her NEXT turn.
    expect(hasStatus(state.combatants[S]!.statuses, "Immobilized")).toBe(true);
  });

  test("OUTSIDE: Ronin's shot on Whiz takes +1 Difficulty, carried by Soil; the same shot with no dome takes none", () => {
    const state = scene(overlay);
    const prompt = blinkfieldPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const domed = roninAttacks(state, overlay, { dice: [15, 4, 3], choices: { [prompt]: "decline" } });
    settled(domed);
    expect(toHitOf(domed)).toMatchObject({ d20: 15, accuracy: -4, total: 13, result: "hit", accuracyContributions: [DOME_TERM] });
    const bare = roninAttacks(scene(overlay, { raise: false }), overlay, { dice: [15, 3] });
    settled(bare);
    expect(toHitOf(bare).accuracyContributions).toBeUndefined();
  });

  test("INSIDE: Ronin inside the dome (3 from Soil) takes no Difficulty, and Blinkfield is still offered", () => {
    const state = scene(overlay, { roninX: 3 });
    const prompt = blinkfieldPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    expect(prompt).toBeDefined();
    const plan = roninAttacks(state, overlay, { dice: [15, 3], choices: { [prompt]: "decline" } });
    settled(plan);
    expect(toHitOf(plan)).toMatchObject({ d20: 15, total: 17, result: "hit" });
    expect(toHitOf(plan).accuracyContributions).toBeUndefined();
  });

  test("OFFER: the attack halts for Soil before any die is rolled, with Use and Decline", () => {
    const plan = roninAttacks(scene(overlay), overlay, { dice: [] });
    expect(blinkfieldPrompt(plan)).toBeDefined();
    expect(plan.needsDecision).toMatchObject({ title: "Blinkfield Intervention", options: [{ id: "use", label: "Use" }, { id: "decline", label: "Decline" }] });
  });

  test("USE on a hit: Whiz takes half damage, Soil takes 2 Heat and spends her reaction, all in one resolution", () => {
    const state = scene(overlay);
    const prompt = blinkfieldPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const plan = roninAttacks(state, overlay, { dice: [15, 1, 6], choices: { [prompt]: "use" } });
    const after = settled(plan);
    expect(toHitOf(plan).result).toBe("hit");
    expect(after.combatants[W]!.current.hp).toBe(20 - 3);
    expect(after.combatants[S]!.current.heat).toBe(2);
    expect(after.activation.reactionSlot[S]).toBe(0);
    expect(after.activation.reactionUses[S]).toMatchObject({ [ENTITY_ID]: 1 });
    expect(plan.entries[0]!.command.type === "batch" && plan.entries[0]!.command.commands.some((c) => c.type === "spend_reaction" && c.combatantId === S)).toBe(true);
  });

  test("USE on a miss: the heat and the reaction are still paid (ruling 4)", () => {
    const state = scene(overlay);
    const prompt = blinkfieldPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const plan = roninAttacks(state, overlay, { dice: [3, 1], choices: { [prompt]: "use" } });
    const after = settled(plan);
    expect(toHitOf(plan).result).toBe("miss");
    expect(after.combatants[W]!.current.hp).toBe(20);
    expect(after.combatants[S]!.current.heat).toBe(2);
    expect(after.activation.reactionSlot[S]).toBe(0);
  });

  test("DECLINE: full damage, no heat, nothing spent", () => {
    const state = scene(overlay);
    const prompt = blinkfieldPrompt(roninAttacks(state, overlay, { dice: [] }))!;
    const after = settled(roninAttacks(state, overlay, { dice: [15, 1, 6], choices: { [prompt]: "decline" } }));
    expect(after.combatants[W]!.current.hp).toBe(20 - 6);
    expect(after.combatants[S]!.current.heat).toBe(0);
    expect(after.activation.reactionSlot[S] ?? 1).toBe(1);
  });

  test("YOU: an attack on Soil herself is offered", () => {
    expect(blinkfieldPrompt(roninAttacks(scene(overlay), overlay, { dice: [], target: S }), S)).toBeDefined();
  });

  test("TECH: an Invade on Whiz is an attack, so it is offered, and it takes no Difficulty", () => {
    const state = scene(overlay);
    const prompt = blinkfieldPrompt(roninAttacks(state, overlay, { dice: [], tech: true }))!;
    expect(prompt).toBeDefined();
    const plan = roninAttacks(state, overlay, { dice: [15], tech: true, choices: { [prompt]: "decline" } });
    settled(plan);
    expect(toHitOf(plan)).toMatchObject({ vs: "edef", result: "hit" });
    expect(toHitOf(plan).accuracyContributions).toBeUndefined();
  });

  describe("wrong carrier: no offer", () => {
    test("no dome raised", () => {
      const plan = roninAttacks(scene(overlay, { raise: false }), overlay, { dice: [15, 3] });
      expect(blinkfieldPrompt(plan)).toBeUndefined();
      settled(plan);
    });

    test("a target outside the dome (Whiz 4 from Soil), which also takes no Difficulty", () => {
      const plan = roninAttacks(scene(overlay, { whizX: 4 }), overlay, { dice: [15, 3] });
      expect(blinkfieldPrompt(plan)).toBeUndefined();
      settled(plan);
      expect(toHitOf(plan).accuracyContributions).toBeUndefined();
    });

    test("an activation on Whiz (Lock On) is not an attack", () => {
      const intent: RequestActivate = { type: "request_activate", actor: R, action: "act_lock_on", target: W };
      const plan = refereeIntent(scene(overlay), intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([]), overlay, checkpointConsumers: [] });
      expect(blinkfieldPrompt(plan)).toBeUndefined();
      expect(settled(plan).combatants[W]!.statuses.some((st) => st.name === "Lock On")).toBe(true);
    });

    test("no shield at all", () => {
      const plan = roninAttacks(scene(overlay, { shield: false, raise: false }), overlay, { dice: [15, 3] });
      expect(blinkfieldPrompt(plan)).toBeUndefined();
      settled(plan);
    });

    test("1/round: with a refreshed reaction slot, a second attack the same round is not offered", () => {
      const state = scene(overlay);
      const prompt = blinkfieldPrompt(roninAttacks(state, overlay, { dice: [] }))!;
      const after = settled(roninAttacks(state, overlay, { dice: [15, 1, 6], choices: { [prompt]: "use" } }));
      const refreshed: EncounterState = { ...after, activation: { ...after.activation, reactionSlot: { ...after.activation.reactionSlot, [S]: 1 } } };
      const plan = roninAttacks(refreshed, overlay, { dice: [15, 1, 3] });
      expect(blinkfieldPrompt(plan)).toBeUndefined();
      settled(plan);
    });
  });
});
