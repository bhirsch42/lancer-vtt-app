/**
 * Entry test — `mw_autopod` (Autopod, Goblin LL1): Main Launcher, Seeking, Unique, [Range 15]
 * [3 Kinetic]. "Gain the Autonomous Assault reaction, which is the only way you can attack with the
 * Autopod."
 *
 * Autonomous Assault (Reaction, 1/round): "Trigger: Another character attacks a target within range
 * 15 of you and consumes Lock On. Effect: You may automatically hit their target with the Autopod."
 *
 * The scene is real end to end through `refereeIntent`: Soil (S) carries the Autopod, frozen from a
 * lancer-data-shaped weapon so `no_attack` takes the shipped path. On Whiz's (W) turn, Whiz rifles
 * the Locked-On Ronin (R) and consumes the Lock On. The attack outcome offers Autonomous Assault to
 * Soil after Whiz's roll; on Use the Autopod hits Ronin after the attack with no roll, for 3.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, squareCell, weaponInstanceKey, type EncounterCommand, type EncounterState, type ResolvedStep, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { GenericResolutionIntent, OverlayEntry, RawWeapon, RefereePlan } from "@lancer-vtt/rules";
import { checkBarrageContinuation, checkBarrageOpener, freezeWeaponProfile, weaponFireBlock, refereeIntent, scriptedDiceSource, SEED_OVERLAY, verifyEntryCarrier } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "mw_autopod";

/** lancer-data's `mw_autopod`, the fields the freeze reads. */
const AUTOPOD_RAW: RawWeapon = {
  id: ENTITY_ID,
  name: "Autopod",
  mount: "Main",
  type: "Launcher",
  no_attack: true,
  damage: [{ type: "Kinetic", val: 3 }],
  range: [{ type: "Range", val: 15 }],
  tags: [{ id: "tg_seeking" }, { id: "tg_unique" }],
};
const AUTOPOD: WeaponProfile = freezeWeaponProfile(AUTOPOD_RAW, "fallback", "mount:0");

const RIFLE: WeaponProfile = {
  id: "Rifle",
  name: "Rifle",
  mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 20 }],
};

const S = "soil";
const W = "whiz";
const R = "ronin";
const LOCK_ON = { name: "Lock On", expiry: { kind: "until_removed" as const } };

const settled = (plan: RefereePlan): EncounterState => {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
};

type SceneOpts = { roninX?: number; autopod?: boolean; whizLockOn?: boolean; turn?: string };

/** Soil at (0,0), Whiz at (2,0), the Locked-On Ronin at (10,0); `turn`'s unit (Whiz) is acting. */
function scene(opts: SceneOpts = {}): EncounterState {
  let s = arena(
    combatant(S, { weapons: opts.autopod === false ? [RIFLE] : [AUTOPOD, RIFLE], pos: squareCell(0, 0) }),
    combatant(W, { weapons: [RIFLE], pos: squareCell(2, 0), ...(opts.whizLockOn ? { statuses: [LOCK_ON] } : {}) }),
    combatant(R, { allegiance: "npc", weapons: [RIFLE], pos: squareCell(opts.roninX ?? 10, 0), statuses: [LOCK_ON] }),
  );
  const act = (cmd: EncounterCommand) => (s = unwrap(applyEncounter(s, cmd)).state);
  // Ronin's turn comes after a PC's: Whiz goes first and ends.
  if (opts.turn === R) {
    act({ type: "activate_unit", actorId: "gm", combatantId: W });
    act({ type: "end_turn", actorId: "gm", combatantId: W });
  }
  act({ type: "activate_unit", actorId: "gm", combatantId: opts.turn ?? W });
  return s;
}

function attack(state: EncounterState, overlay: Record<string, OverlayEntry>, args: { dice: number[]; attacker?: string; target?: string; weapon?: string; choices?: Record<string, string> }): RefereePlan {
  const target = args.target ?? R;
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: args.attacker ?? W,
    target: { kind: "unit", id: target },
    weapon: args.weapon ?? RIFLE.id,
    accuracy: 0,
    choices: { [`brace:${target}`]: "decline", "consume:Lock On": "consume", ...args.choices },
  };
  return refereeIntent(state, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource(args.dice), overlay, checkpointConsumers: [] });
}

const stepsOf = (c: EncounterCommand): ResolvedStep[] => (c.type === "apply_resolved" ? c.steps : c.type === "batch" ? c.commands.flatMap(stepsOf) : []);
const toHits = (plan: RefereePlan): ToHitStep[] => plan.entries.flatMap((e) => stepsOf(e.command)).filter((st): st is ToHitStep => st.op === "to_hit");

/** The Autonomous Assault prompt for an attack on `target`, or `undefined` when there is none. */
function assaultPrompt(plan: RefereePlan, target = R): string | undefined {
  const d = plan.needsDecision;
  return d !== undefined && d.who === S && d.title === "Autonomous Assault" && d.promptId.startsWith(`${S}#${target}#`) ? d.promptId : undefined;
}

describe("mw_autopod — Autonomous Assault, the only way it attacks", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the entry: a to-hit bystander reaction on a Lock On consumed within 15, queuing an automatic hit", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", consumes: "Lock On" },
          condition: { op: "range_to", who: "target", relativeTo: "self", max: 15 },
          name: "Autonomous Assault",
          optional: true,
          bystander: true,
          effect: [{ op: "forced_attack", weapon: ENTITY_ID, target: "target", autoHit: true }],
        },
      ],
    });
  });

  test("the freeze carries lancer-data's no_attack, and the carrier convention holds", () => {
    expect(AUTOPOD).toMatchObject({ id: ENTITY_ID, noAttack: true, damage: { count: 0, bonus: 3, type: "kinetic" } });
    const state = arena(combatant(S, { weapons: [AUTOPOD] }));
    expect(verifyEntryCarrier({ state, combatantId: S, entryId: ENTITY_ID })).toEqual({ ok: true, kind: "weapon" });
  });

  test("OFFER: after Whiz's roll, Soil is offered the Autopod", () => {
    // d20 15, Lock On's Accuracy d6 1, the damage d6 4, then the reaction is offered: it reacts to
    // the attack after its own consequences (R4, BC-052).
    const plan = attack(scene(), overlay, { dice: [15, 1, 4] });
    expect(assaultPrompt(plan)).toBeDefined();
    expect(plan.needsDecision).toMatchObject({ options: [{ id: "use", label: "Use" }, { id: "decline", label: "Decline" }] });
  });

  test("USE: the Autopod hits Ronin after the attack with no roll, for 3, and spends Soil's reaction", () => {
    const state = scene();
    const prompt = assaultPrompt(attack(state, overlay, { dice: [15, 1, 4] }))!;
    const plan = attack(state, overlay, { dice: [15, 1, 4], choices: { [prompt]: "use" } });
    const after = settled(plan);
    const [whiz, pod] = toHits(plan);
    expect(whiz).toMatchObject({ attacker: W, target: R, d20: 15, result: "hit" });
    expect(pod).toMatchObject({ attacker: S, target: R, d20: 0, accuracy: 0, result: "hit", autoHit: true });
    expect(after.combatants[R]!.current.hp).toBe(20 - 4 - 3);
    expect(after.activation.reactionSlot[S]).toBe(0);
    expect(after.activation.reactionUses[S]).toMatchObject({ [ENTITY_ID]: 1 });
  });

  test("a MISSED attack that consumed Lock On still triggers it, and the Autopod still hits", () => {
    const state = scene();
    const prompt = assaultPrompt(attack(state, overlay, { dice: [2, 1] }))!;
    expect(prompt).toBeDefined();
    const plan = attack(state, overlay, { dice: [2, 1], choices: { [prompt]: "use" } });
    const after = settled(plan);
    expect(toHits(plan).map((t) => [t.attacker, t.result])).toEqual([
      [W, "miss"],
      [S, "hit"],
    ]);
    expect(after.combatants[R]!.current.hp).toBe(20 - 3);
  });

  test("DECLINE: no Autopod attack, the reaction kept", () => {
    const state = scene();
    const prompt = assaultPrompt(attack(state, overlay, { dice: [15, 1, 4] }))!;
    const plan = attack(state, overlay, { dice: [15, 1, 4], choices: { [prompt]: "decline" } });
    const after = settled(plan);
    expect(toHits(plan)).toHaveLength(1);
    expect(after.combatants[R]!.current.hp).toBe(20 - 4);
    expect(after.activation.reactionSlot[S] ?? 1).toBe(1);
  });

  test("RULING 9: an enemy consuming Lock On on Soil's ally is offered too", () => {
    const state = scene({ whizLockOn: true, turn: R });
    expect(assaultPrompt(attack(state, overlay, { dice: [15, 1, 4], attacker: R, target: W, choices: { [`brace:${W}`]: "decline" } }), W)).toBeDefined();
  });

  describe("wrong carrier: no offer", () => {
    test("Whiz keeps the Lock On", () => {
      const plan = attack(scene(), overlay, { dice: [15, 4], choices: { "consume:Lock On": "keep" } });
      expect(assaultPrompt(plan)).toBeUndefined();
      settled(plan);
    });

    test("a target 16 away", () => {
      const plan = attack(scene({ roninX: 16 }), overlay, { dice: [15, 1, 4] });
      expect(assaultPrompt(plan)).toBeUndefined();
      settled(plan);
    });

    test("Soil's own attack consuming Lock On", () => {
      const plan = attack(scene({ turn: S }), overlay, { dice: [15, 1, 4], attacker: S });
      expect(assaultPrompt(plan)).toBeUndefined();
      settled(plan);
    });

    test("no Autopod", () => {
      const plan = attack(scene({ autopod: false }), overlay, { dice: [15, 1, 4] });
      expect(assaultPrompt(plan)).toBeUndefined();
      settled(plan);
    });

    test("1/round: with a refreshed slot, a second consumed Lock On the same round is not offered", () => {
      const state = scene();
      const prompt = assaultPrompt(attack(state, overlay, { dice: [15, 1, 4] }))!;
      const after = settled(attack(state, overlay, { dice: [15, 1, 4], choices: { [prompt]: "use" } }));
      const relocked: EncounterState = {
        ...after,
        combatants: { ...after.combatants, [R]: { ...after.combatants[R]!, statuses: [LOCK_ON] } },
        activation: { ...after.activation, reactionSlot: { ...after.activation.reactionSlot, [S]: 1 } },
      };
      expect(assaultPrompt(attack(relocked, overlay, { dice: [15, 1, 4] }))).toBeUndefined();
    });
  });

  describe("no_attack: every direct attack with the Autopod is refused", () => {
    test("a Skirmish naming it", () => {
      const plan = attack(scene({ turn: S }), overlay, { dice: [15, 4], attacker: S, weapon: weaponInstanceKey(AUTOPOD) });
      expect(plan.rejection?.message).toContain("can't be attacked with directly");
    });

    test("an attack naming no weapon by a carrier whose only weapon is the Autopod", () => {
      let s = arena(combatant(S, { weapons: [AUTOPOD], pos: squareCell(0, 0) }), combatant(R, { allegiance: "npc", weapons: [RIFLE], pos: squareCell(5, 0) }));
      s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: S })).state;
      const intent: RequestAttack = { type: "request_attack", attacker: S, target: { kind: "unit", id: R }, accuracy: 0 };
      const plan = refereeIntent(s, intent as GenericResolutionIntent, { actorId: "authority", dice: scriptedDiceSource([15, 4]), overlay, checkpointConsumers: [] });
      expect(plan.rejection?.message).toContain("can't be attacked with directly");
    });

    test("the menu and Barrage's fire check grey it out", () => {
      expect(weaponFireBlock({ state: scene({ turn: S }), attackerId: S, weapon: weaponInstanceKey(AUTOPOD), ordnanceWindow: true })).toContain("only through its own reaction");
    });

    test("a Barrage opening with it", () => {
      const verdict = checkBarrageOpener(scene({ turn: S }), S, weaponInstanceKey(AUTOPOD));
      expect(verdict.ok ? "" : verdict.error).toContain("can't be attacked with directly");
    });

    test("a Barrage continuing with it after the Rifle", () => {
      const pod = weaponInstanceKey(AUTOPOD);
      const verdict = checkBarrageContinuation({ state: scene({ turn: S }), attackerId: S, weapon: pod, fired: [RIFLE.id], mounts: [RIFLE.id, pod] });
      expect(verdict.ok ? "" : verdict.error).toContain("can't be attacked with directly");
    });
  });
});
