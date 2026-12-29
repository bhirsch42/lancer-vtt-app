/**
 * Entry test — `t_stormbringer:1` (Stormbringer rank 1 "Seismic Deluge").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_stormbringer.ranks[0]): "1/round, when you
 * successfully attack with a Launcher and consume Lock On, you may also knock your target Prone."
 * An `on_hit` `triggered` clause gated on `match: { weaponType: "Launcher", consumes: "Lock On" }`,
 * carrying `consumeResourceOnApply: { key: "t_stormbringer:1", max: 1 }`
 * (the printed 1/round cap — `active_effects[0].frequency: "1/round"`). The effect is a bare
 * `add_status: "Prone"` (`until: { kind: "until_removed" }` — RAW Core: "Characters can remove PRONE by
 * standing up," no inherent timer).
 *
 * **"Consume Lock On" is the wielder's answer, not the target's status.** Lock On is a modifier on
 * the TARGET (`{ targetAccuracy: 1, consumeOnHit: true }`); the attacker chooses before the roll
 * whether to consume it (`settleConsumeChoice`), and `match.consumes` reads that answer. The gate
 * was `has_status(target, "Lock On")` until `pc-content-sweep` (2026-09-25), which fired for an
 * attacker who kept Lock On; the KEEP control below pins the fix. Non-interactive resolution (these
 * fixtures) defaults to consume.
 *
 * **The RAW "may" is now a real pre-declared player choice, not an automatic apply**
 * (`optional-effect-prompts` Phase 1b, `decisions/0127`) — this corrects this header's own prior
 * "FULLY faithful mechanization — no unmechanizable remainder" claim, which predated the opt-in
 * gate and was never true of a clause modeling a RAW "you may" as an unconditional apply. The
 * clause now carries `requiresOptIn: true` + `name: "stormbringer_prone"`, gated in
 * `triggerBus.ts`'s `fireTrigger` ABOVE the `consumeResourceOnApply` cap check: it fires only when
 * the attack's intent carries the literal string `"true"` under the recorded-choice key
 * `optIn:stormbringer_prone`, and because the gate sits above the cap, **declining costs nothing**
 * — the 1/round budget is untouched. Any other value (or the key never being recorded) declines,
 * fail-closed (D5) — Lock On still consumes (its own choice, independent of this one) but Prone does
 * not land and the cap is not spent.
 *
 * **The authored default is `optInDefault: true`** (Phase 2, D9) — the inspector checkbox starts
 * TICKED, because knocking a Launcher target Prone is close to unconditionally good and the
 * ability is already narrowly gated (Launcher + Lock On + 1/round); the decline case is real but
 * exceptional (you want the target standing for a grapple). **This entry is therefore the corpus's
 * worked proof of D9's layer separation on REAL content**, not just a fixture: it is authored
 * default-ON, and the no-opt-in test below still asserts the clause does not fire and the cap is
 * not spent. `optInDefault` governs the UI PRE-FILL only; it never makes the engine assume
 * acceptance. If a future edit made a missing answer inherit the authored default, the engine
 * would silently resume auto-applying Prone — the exact behaviour this project exists to remove —
 * and the test below is what catches it.
 *
 * There is no inspector checkbox UI yet (Phase 2); today the
 * only way to set the key is a client that writes it directly, e.g. the CLI's `--choice
 * optIn:stormbringer_prone=true` (`cli/proofs/stormbringer-opt-in.test.ts`) or this entry test's own
 * `fireAt(..., { optIn: true })`.
 *
 * Dice sequencing mirrors `talents/duelist.1.test.ts`'s own base case: target carries Lock On
 * (`targetAccuracy: +1`), so `netAcc = 1` draws one extra kept d6 alongside the d20 — the SAME
 * `[10, 3, 4]` scripted sequence (`d20=10, accDie=3, damageDie=4`) reused verbatim, since the
 * on-hit Prone rider itself draws no dice (a bare `add_status`, no `force_save`).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  resourceCapKey,
  type Combatant,
  type EncounterState,
  type StatusAddStep,
  type StatusRemoveStep,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_stormbringer:1";
const CAP_KEY = resourceCapKey(ENTITY_ID);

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

/** Same damage profile, WRONG class (Rifle, not Launcher) — isolates the `weapon_type` conjunct. */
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

function attacker(id: string, opts: { weapons: WeaponProfile[]; pilotEffectIds?: string[]; resources?: Record<string, number> }): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 10,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 2,
      weapons: opts.weapons,
      ...(opts.pilotEffectIds ? { pilotEffectIds: opts.pilotEffectIds } : {}),
    },
    current: { hp: 10, heat: 0, ...(opts.resources ? { resources: opts.resources } : {}) },
    statuses: [],
  };
}

/** A target, optionally carrying Lock On (the "consume Lock On" gate). */
function target(id: string, opts: { lockedOn?: boolean } = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: opts.lockedOn ? [{ name: "Lock On", expiry: { kind: "until_removed" } as const }] : [],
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

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

/**
 * Fire A's weapon at B, with A carrying the Stormbringer rank-1 pilot effect. `lockedOn` sets
 * whether B carries Lock On BEFORE this attack. `resources` presets A's per-round cap counter.
 * `optIn` threads the pre-declared checkbox answer onto the intent's `choices` transport — the
 * literal string `"true"` under `optIn:stormbringer_prone` (the entry's authored `name`), the
 * SAME shape a real client (the CLI's `--choice`, the future inspector checkbox) would record.
 * Omitting it (the default, `false`) is the "unanswered" case — D5's decline default, not a
 * separate "explicitly declined" encoding; the engine can't tell the two apart and neither
 * should this helper.
 */
function fireAt(
  weapon: WeaponProfile,
  lockedOn: boolean,
  opts: { overlay: Record<string, OverlayEntry>; resources?: Record<string, number>; optIn?: boolean; keepLockOn?: boolean },
): Resolved {
  const state = arena(
    attacker("A", { weapons: [weapon], pilotEffectIds: [ENTITY_ID], resources: opts.resources }),
    target("B", { lockedOn }),
  );
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "A",
    target: { kind: "unit", id: "B" },
    weapon: weapon.id,
    accuracy: 0,
    choices: {
      ...(opts.optIn ? { "optIn:stormbringer_prone": "true" } : {}),
      ...(opts.keepLockOn ? { "consume:Lock On": "keep" } : {}),
    },
  };
  const r = resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([10, 3, 4])),
    actorId: "authority",
    effects: { overlay: opts.overlay },
  });
  return resolved(r);
}

describe("t_stormbringer:1 — 1/round, on a successful Launcher attack that consumes Lock On, PRE-DECLARED opt-in: Prone", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the capped on-hit Launcher+Lock-On-consume Prone trigger, gated behind an opt-in checkbox", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", hit: true, weaponType: "Launcher", consumes: "Lock On" },
          consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          requiresOptIn: true,
          name: "stormbringer_prone",
          optInDefault: true,
          effect: [{ op: "add_status", status: "Prone", until: { kind: "until_removed" }, target: "target" }],
        },
      ],
    });
  });

  test("HIT with a Launcher against a Locked-On target, WITH the opt-in: Lock On is consumed AND Prone lands, and the cap is spent", () => {
    const r = fireAt(LAUNCHER_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, optIn: true });
    const toHit = toHitOf(r);
    expect(toHit.result).not.toBe("miss");
    const removed = r.steps.find((s): s is StatusRemoveStep => s.op === "status_remove" && s.status === "Lock On");
    expect(removed).toMatchObject({ target: "B", status: "Lock On" });
    const added = r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.status === "Prone");
    expect(added).toMatchObject({ target: "B", status: "Prone", source: "A" });
    expect(added?.expiry).toEqual({ kind: "until_removed" }); // no auto-expiry timer — RAW: removed only by standing up
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("D2's load-bearing proof: the SAME hit with NO opt-in — Lock On is STILL consumed (an independent mechanism), but NO Prone, and the cap is NOT spent (resourceCapConsumeSteps undefined, not merely empty)", () => {
    const r = fireAt(LAUNCHER_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } });
    const toHit = toHitOf(r);
    expect(toHit.result).not.toBe("miss");
    const removed = r.steps.find((s): s is StatusRemoveStep => s.op === "status_remove" && s.status === "Lock On");
    expect(removed).toMatchObject({ target: "B", status: "Lock On" });
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  // ── ⚠️ Every control below MUST pass the opt-in "true" — otherwise the opt-in gate
  // declines FIRST (before the control's own named variable is ever reached), and the
  // test would keep passing for the WRONG reason even if the control's real gate broke.
  // See the entry test's own header + `optional-effect-prompts.md`'s "THE TRAP" note.

  test("control: WRONG weapon class (Rifle, not Launcher), WITH the opt-in — Lock On still consumes (independent mechanism), but NO Prone and nothing capped (isolates the weapon_type conjunct, not the opt-in)", () => {
    const r = fireAt(RIFLE_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, optIn: true });
    const removed = r.steps.find((s): s is StatusRemoveStep => s.op === "status_remove" && s.status === "Lock On");
    expect(removed).toMatchObject({ target: "B", status: "Lock On" });
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("control: the attacker KEEPS Lock On, WITH the opt-in — nothing consumed, no Prone, nothing capped (isolates the consumes conjunct)", () => {
    const r = fireAt(LAUNCHER_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, optIn: true, keepLockOn: true });
    expect(toHitOf(r).result).not.toBe("miss");
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("control: target has NO Lock On, WITH the opt-in — nothing consumed, no Prone (isolates the has_status conjunct, not the opt-in)", () => {
    const r = fireAt(LAUNCHER_WEAPON, false, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, optIn: true });
    expect(r.steps.some((s) => s.op === "status_remove")).toBe(false);
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap: the 1/round budget already spent this round, WITH the opt-in — REFUSES the (2nd) Prone entirely (isolates the cap, not the opt-in); Lock On still consumes, nothing further capped", () => {
    const r = fireAt(LAUNCHER_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, resources: { [CAP_KEY]: 1 }, optIn: true });
    const removed = r.steps.find((s): s is StatusRemoveStep => s.op === "status_remove" && s.status === "Lock On");
    expect(removed).toMatchObject({ target: "B", status: "Lock On" });
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap resets next round: with the counter back at 0 (mirroring the fired round_start sweep) AND the opt-in, Prone lands again", () => {
    const r = fireAt(LAUNCHER_WEAPON, true, { overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped }, resources: { [CAP_KEY]: 0 }, optIn: true });
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(true);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: without the entity in the overlay, WITH the opt-in — the SAME hit consumes Lock On (pre-existing) but no Prone (there is no clause to gate or fire)", () => {
    const r = fireAt(LAUNCHER_WEAPON, true, { overlay: { ...SEED_OVERLAY }, optIn: true });
    const removed = r.steps.find((s): s is StatusRemoveStep => s.op === "status_remove" && s.status === "Lock On");
    expect(removed).toMatchObject({ target: "B", status: "Lock On" });
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("D2's decline-costs-nothing entry test proof: TWO sequential resolve() calls on the SAME evolving state — a first, DECLINED attack does not spend the 1/round budget, so a second, opt-in attack immediately after in the SAME round still lands Prone", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    let state = arena(attacker("A", { weapons: [LAUNCHER_WEAPON], pilotEffectIds: [ENTITY_ID] }), target("B", { lockedOn: true }));
    const baseIntent = {
      type: "request_attack" as const,
      attacker: "A",
      target: { kind: "unit" as const, id: "B" },
      weapon: LAUNCHER_WEAPON.id,
      accuracy: 0,
    };

    // Attack 1: DECLINE (no `choices`).
    const r1 = resolved(resolve({ state, intent: baseIntent, input: diceInputSource(scriptedDiceSource([10, 3, 4])), actorId: "authority", effects: { overlay } }));
    expect(r1.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(false);
    expect(r1.resourceCapConsumeSteps).toBeUndefined(); // the load-bearing read: nothing spent
    state = unwrap(applyEncounter(state, r1.command)).state;

    // Re-apply Lock On for attack 2 — attack 1's hit already auto-consumed it (Lock On's own
    // `consumeOnHit` facet, an independent always-on mechanism this project doesn't touch).
    state = unwrap(
      applyEncounter(state, { type: "apply_status", actorId: "gm", combatantId: "B", status: "Lock On", expiry: { kind: "until_removed" } }),
    ).state;

    // Attack 2: OPT IN, off the SAME `state` — so if attack 1 HAD spent the cap, this would
    // now be refused. It isn't, because attack 1 declined.
    const r2 = resolved(
      resolve({
        state,
        intent: { ...baseIntent, choices: { "optIn:stormbringer_prone": "true" } },
        input: diceInputSource(scriptedDiceSource([10, 3, 4])),
        actorId: "authority",
        effects: { overlay },
      }),
    );
    expect(r2.steps.some((s) => s.op === "status_add" && s.status === "Prone")).toBe(true);
    expect(r2.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });
});
