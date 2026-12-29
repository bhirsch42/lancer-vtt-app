/**
 * Entry test — `t_stormbringer:2` (Stormbringer rank 2, "Stormbending").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_stormbringer.ranks[1]): "1/round, when you
 * hit a character or object with a Launcher, you can choose one of the following effects.
 * Lightning: They must succeed on a Hull save or be knocked away from you by 3 spaces; the
 * force of firing then knocks you back by 3 spaces, away from the direction of fire. Thunder:
 * You fire a spray of missiles at a Burst 2 area around that target. Characters in the area
 * must succeed on an Agility save or be knocked back by 1 space, away from the target. The
 * primary target is unaffected."
 *
 * See the module doc for the mechanization. Summary: a `triggered` clause
 * at `on:"attack"`, `match:{hit:true, weaponType:"Launcher"}`, capped `consumeResourceOnApply
 * {key:"t_stormbringer:2", max:1}` (a SEPARATE cap key from rank 1's own — the two ranks fire
 * independently), wrapping a `choose` with two branches:
 *
 *   - LIGHTNING is a FULL clear: the target's `force_save` Hull -> on_fail `forced_move
 *     away_from:"attacker"`, PLUS an unconditional self `forced_move away_from:"target"` (the
 *     recoil, "away from the direction of fire" = the reverse of the attacker->target vector).
 *     Both anchors are ordinary combatant refs `interpretForcedMove`'s `resolveActor` already
 *     supports — no advisory/deferral needed here.
 *   - THUNDER's save + Burst-2 enumeration + primary-target exclusion (mirrors Walking Armory
 *     SHOCK's `origin:"target", exclude_origin:true` shape) bind each caught character to
 *     `partner`, so `target` stays the primary target and the push goes 1 away from it, on a plain
 *     (non-area) Launcher. The discriminating case is a caught character between the attacker
 *     and the target: it is pushed toward the attacker, away from the target.
 *
 * **`optional-effect-prompts` Phase 3 (2026-08-05) — the whole rider is now gated behind a
 * pre-declared checkbox, ABOVE the `choose` and the cadence cap.** The clause carries
 * `requiresOptIn: true` + `name: "stormbringer_stormbending"`, gated in `triggerBus.ts`'s
 * `fireTrigger` above `consumeResourceOnApply`, so declining costs nothing. It fires only when
 * the intent carries the literal string `"true"` under `optIn:stormbringer_stormbending`; any
 * other value, or the key never recorded, DECLINES (D5). **Authored default: `optInDefault:
 * false`** — unlike rank 1's Prone rider, Lightning's self-recoil is UNCONDITIONAL (it costs the
 * caster 3 spaces regardless of the save) and Thunder's splash has no allegiance filter, so both
 * branches are genuinely situational rather than close-to-always-wanted. Every test below that
 * asserts a save/push now passes the opt-in explicitly, and the negative controls (wrong weapon,
 * the cap already spent, no entity) ALSO pass it — otherwise the opt-in gate declines first and
 * the control stops discriminating for its own named reason. The 1-round-cap-already-spent
 * control is the sharpest case: it is the ONLY proof of that budget, and an opt-in-less gate
 * would satisfy it for free. A dedicated "does not fire without the flag" test proves the
 * ungated path declines even when the hit + weapon class are otherwise satisfied.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  resourceCapKey,
  type Combatant,
  type EncounterState,
  type ForcedMoveStep,
  type SaveStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_stormbringer:2";
const CAP_KEY = resourceCapKey(ENTITY_ID);
const CHOICE_PROMPT = "t_stormbringer:2:effect";
const OPTIN_KEY = "optIn:stormbringer_stormbending";

/** A Launcher-classed weapon. */
const LAUNCHER_WEAPON: WeaponProfile = {
  id: "mw_plain_launcher",
  name: "Plain Launcher",
  type: "Launcher",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 15 }],
};

/** Same damage profile, WRONG class (Rifle, not Launcher) — isolates the `weaponType` match field. */
const RIFLE_WEAPON: WeaponProfile = {
  id: "mw_plain_rifle",
  name: "Plain Rifle",
  type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** The Stormbringer pilot — carries the talent in `base.pilotEffectIds` (where a talent really lives). */
function attacker(
  id: string,
  pos: Combatant["pos"],
  opts: { weapons: WeaponProfile[]; resources?: Record<string, number> },
): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      saveTarget: 13,
      weapons: opts.weapons,
      pilotEffectIds: [ENTITY_ID],
    },
    current: { hp: 20, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: [],
    pos,
  };
}

/** A plain target/bystander mech, save 0 (so a d20=1 save roll fails against DC 13). */
function mech(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

// The default arena is a 17x17 square grid (`0 <= x,y < 17`, `gridExtent`'s `2*mapRadius+1`
// fallback) — positions sit mid-grid (not at x=0, the left edge) so a 3-space push in EITHER
// x-direction has room to land, rather than clamping at the boundary.
const A_POS: Combatant["pos"] = { grid: "square", x: 5, y: 8 };
const B_POS: Combatant["pos"] = { grid: "square", x: 10, y: 8 }; // the primary target
const C_POS: Combatant["pos"] = { grid: "square", x: 11, y: 8 }; // adjacent to B — inside Burst 2
const FAR_POS: Combatant["pos"] = { grid: "square", x: 14, y: 8 }; // 4 away from B — outside Burst 2

describe("t_stormbringer:2 — 1/round, on a Launcher hit, PRE-DECLARED opt-in: choose Lightning (push+recoil) or Thunder (Burst-2 knock-away)", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the capped Launcher-gated choose(lightning|thunder)", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, weaponType: "Launcher" },
          consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          requiresOptIn: true,
          name: "stormbringer_stormbending",
          optInDefault: false,
          effect: [
            {
              op: "choose",
              prompt: CHOICE_PROMPT,
              options: [
                {
                  id: "lightning",
                  label: "Lightning",
                  effect: [
                    {
                      op: "force_save",
                      stat: "hull",
                      actor: "target",
                      // session-one-combat-readiness Phase 6.1 (D7): a pure "save or be knocked
                      // back" (no Prone rider) — the 4th producer found by sweeping the corpus for
                      // ms_stable_structure's second saveScope.cause value ("knockback").
                      cause: "knockback",
                      on_fail: [{ op: "forced_move", dist: 3, target: "target", away_from: "attacker" }],
                    },
                    { op: "forced_move", dist: 3, target: "self", away_from: "target" },
                  ],
                },
                {
                  id: "thunder",
                  label: "Thunder",
                  effect: [
                    {
                      op: "for_each",
                      in: { shape: "disk", size: 2, origin: "target", select: "character", exclude_origin: true },
                      as: "partner",
                      effect: [
                        {
                          op: "force_save",
                          stat: "agility",
                          actor: "partner",
                          cause: "knockback",
                          on_fail: [{ op: "forced_move", dist: 1, target: "partner", away_from: "target" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("LIGHTNING + FAILED Hull save, WITH the opt-in: the target is knocked away from the attacker AND the attacker recoils away from the target — opposite directions, both real anchors", () => {
    const state = arena(attacker("A", A_POS, { weapons: [LAUNCHER_WEAPON] }), mech("B", B_POS));
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: LAUNCHER_WEAPON.id,
      accuracy: 0,
      choices: { [CHOICE_PROMPT]: "lightning", [OPTIN_KEY]: "true" },
    };
    // to-hit d20=10 -> total 12 >= evasion 8, hit not crit. damage d6=3. Hull save d20=1 -> 1+0=1 < DC 13 -> fail.
    const r = resolved(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } } }),
    );
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "hull", actor: "B", result: "fail" });

    const pushes = r.steps.filter((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(pushes).toHaveLength(2);
    const targetPush = pushes.find((p) => p.target === "B");
    const selfPush = pushes.find((p) => p.target === "A");
    expect(targetPush).toMatchObject({ target: "B", distance: 3, from: B_POS });
    expect(selfPush).toMatchObject({ target: "A", distance: 3, from: A_POS });
    // The target is pushed FURTHER away from the attacker (continuing the +x line A->B);
    // the attacker recoils the OPPOSITE way (away from the target, -x) — never the same direction.
    expect((targetPush!.to as { x: number } | null)?.x).toBeGreaterThan(10);
    expect((selfPush!.to as { x: number } | null)?.x).toBeLessThan(5);

    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("LIGHTNING + PASSED Hull save, WITH the opt-in: no target push, but the attacker's recoil is UNCONDITIONAL (fires regardless of the save)", () => {
    const state = arena(attacker("A", A_POS, { weapons: [LAUNCHER_WEAPON] }), mech("B", B_POS));
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: LAUNCHER_WEAPON.id,
      accuracy: 0,
      choices: { [CHOICE_PROMPT]: "lightning", [OPTIN_KEY]: "true" },
    };
    // Hull save d20=15 -> 15+0=15 >= DC 13 -> pass.
    const r = resolved(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 15])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } } }),
    );
    const save = r.steps.find((s): s is SaveStep => s.op === "save");
    expect(save).toMatchObject({ against: "hull", result: "pass" });
    const pushes = r.steps.filter((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ target: "A", distance: 3 });
  });

  test("THUNDER, WITH the opt-in: the primary target is unaffected (no save, no push for B); an adjacent character in the Burst-2 area saves and, on a fail, is pushed 1 away from the target", () => {
    const state = arena(attacker("A", A_POS, { weapons: [LAUNCHER_WEAPON] }), mech("B", B_POS), mech("C", C_POS), mech("FAR", FAR_POS));
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: LAUNCHER_WEAPON.id,
      accuracy: 0,
      choices: { [CHOICE_PROMPT]: "thunder", [OPTIN_KEY]: "true" },
    };
    // to-hit d20=10 -> hit. damage d6=3. C's Agility save d20=1 -> 1 < DC 13 -> fail.
    const r = resolved(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } } }),
    );

    const saves = r.steps.filter((s): s is SaveStep => s.op === "save");
    expect(saves).toHaveLength(1); // only C saves — B (primary target) and FAR (outside Burst 2) do not
    expect(saves[0]).toMatchObject({ actor: "C", against: "agility", result: "fail" });

    const pushes = r.steps.filter((s): s is ForcedMoveStep => s.op === "forced_move");
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ target: "C", distance: 1, to: { grid: "square", x: 12, y: 8 } });

    expect(r.steps.some((s) => s.op === "save" && (s as SaveStep).actor === "B")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move" && (s as ForcedMoveStep).target === "B")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move" && (s as ForcedMoveStep).target === "FAR")).toBe(false);
  });

  test("THUNDER direction: a caught character between the attacker and the target is pushed toward the attacker — away from the target, not away from the attacker", () => {
    const BETWEEN: Combatant["pos"] = { grid: "square", x: 9, y: 8 };
    const state = arena(attacker("A", A_POS, { weapons: [LAUNCHER_WEAPON] }), mech("B", B_POS), mech("C", BETWEEN));
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: LAUNCHER_WEAPON.id,
      accuracy: 0,
      choices: { [CHOICE_PROMPT]: "thunder", [OPTIN_KEY]: "true" },
    };
    const r = resolved(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3, 1])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } } }),
    );
    const push = r.steps.find((s): s is ForcedMoveStep => s.op === "forced_move");
    // One space away from B (10,8) lands on x 8; away from A (5,8) would land on x 10, beside B.
    expect(push).toMatchObject({ target: "C", distance: 1, to: { grid: "square", x: 8 } });
  });

  // ── ⚠️ Every control below MUST pass the opt-in "true" — otherwise the opt-in gate declines
  // FIRST (before the control's own named variable is ever reached), and the test would keep
  // passing for the WRONG reason even if the control's real gate broke.

  test("does NOT fire without the opt-in flag — a genuine Launcher HIT with a valid choose answer but NO recorded opt-in: no save, no push, nothing capped (D5 fail-closed decline)", () => {
    const state = arena(attacker("A", A_POS, { weapons: [LAUNCHER_WEAPON] }), mech("B", B_POS));
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: LAUNCHER_WEAPON.id,
      accuracy: 0,
      choices: { [CHOICE_PROMPT]: "lightning" },
    };
    const r = resolved(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } } }),
    );
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("control: WRONG weapon class (Rifle, not Launcher), WITH the opt-in — no choose ever fires, no save, no push, nothing capped (isolates the weaponType conjunct, not the opt-in)", () => {
    const state = arena(attacker("A", A_POS, { weapons: [RIFLE_WEAPON] }), mech("B", B_POS));
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: RIFLE_WEAPON.id,
      accuracy: 0,
      choices: { [CHOICE_PROMPT]: "lightning", [OPTIN_KEY]: "true" },
    };
    const r = resolved(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } } }),
    );
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap: the 1/round budget already spent this round, WITH the opt-in — REFUSES a second Stormbending trigger this round: no save, no push, nothing further capped (isolates the cap, not the opt-in — the sharpest hollow-control case, the only proof of this budget)", () => {
    const state = arena(attacker("A", A_POS, { weapons: [LAUNCHER_WEAPON], resources: { [CAP_KEY]: 1 } }), mech("B", B_POS));
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: LAUNCHER_WEAPON.id,
      accuracy: 0,
      choices: { [CHOICE_PROMPT]: "lightning", [OPTIN_KEY]: "true" },
    };
    const r = resolved(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } } }),
    );
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("control: without the shipped entry in the overlay, WITH the opt-in — the SAME hit fires no save/push at all (isolates the missing clause, not the opt-in)", () => {
    const state = arena(attacker("A", A_POS, { weapons: [LAUNCHER_WEAPON] }), mech("B", B_POS));
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: "A",
      target: { kind: "unit", id: "B" },
      weapon: LAUNCHER_WEAPON.id,
      accuracy: 0,
      choices: { [CHOICE_PROMPT]: "lightning", [OPTIN_KEY]: "true" },
    };
    const r = resolved(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 3])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }));
    expect(r.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta"]);
  });
});
