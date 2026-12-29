/**
 * Entry test — `t_tactician:2` (Tactician rank 2 "Solar Backdrop").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_tactician.ranks[1]): "1/round, gain +1
 * Accuracy on any ranged attack made while you are at a higher elevation than your target."
 * Two independent facts gate the bonus (the ranged fact + the elevation comparison), PLUS a
 * 1/round cap on top:
 *   `match: { family: "attack", ranged: true }` + `condition: { op: "gm_ruling", id:
 *   "higher_elevation", prompt: "Is {self} at a higher elevation than {target}?" }`, with
 *   `consumeResourceOnApply: { key: "t_tactician:2", max: 1 }` on the `mod`.
 *
 * **The mechanism:** `ranged` is a native `match` field (`family.ts`) computed as
 * `!intent.tech && isRangedAttack(weapon.range)` — the direct positive RAW-mapped fact, no
 * complement-encoding risk (unlike a "melee" gate standing in as `ranged:false`, which would
 * over-grant on tech attacks too).
 *
 * The elevation gate is a `gm_ruling`: the map has no vertical axis, so the GM answers it. The
 * answer is read from the resolution's recorded `choices` under `gm_ruling:<scoped id>` — the id
 * is scoped per entry by `loadOverlay`, so this test builds its overlay through `loadOverlay`
 * exactly as the sidecar loader does, and the prompt id is `gm_ruling:t_tactician:2/higher_elevation`.
 * Three shapes are pinned: a recorded answer resolves (yes applies the bonus, no does not); an
 * interactive resolution with no answer halts with a GM-routed yes/no `needs_decision` whose
 * prompt names the combatants; a non-interactive one (replay/fixture) with no answer reads
 * false and never halts. The cap mechanism (`consumeResourceOnApply`) is gated+consumed inside
 * `foldModifiers` (`modifiers.ts`), pinned by `resourceCap.test.ts`'s pure unit floor — this
 * entry test proves it end-to-end through the real `resolve()` pipeline, mirroring
 * `talents/vanguard.1.test.ts`'s cap-proof structure.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  resourceCapKey,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, loadOverlay, resolve, scriptedDiceSource, SEED_OVERLAY, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "t_tactician:2";
const CAP_KEY = resourceCapKey(ENTITY_ID);
/** The ruling's prompt id once `loadOverlay` has scoped `higher_elevation` to this entry. */
const PROMPT_ID = "gm_ruling:t_tactician:2/higher_elevation";

/** A ranged weapon — the RAW-mapped `ranged:true` fact matches. */
const RANGED_WEAPON: WeaponProfile = {
  id: "mw_plain_ranged",
  name: "Plain Ranged Weapon",
  type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** No `range` data — `isRangedAttack` reads that absence as melee, isolating the `ranged` conjunct. */
const MELEE_WEAPON: WeaponProfile = {
  id: "mw_plain_melee",
  name: "Plain Melee Weapon",
  type: "Melee",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

function attacker(
  id: string,
  opts: { name?: string; weapons: WeaponProfile[]; pilotEffectIds?: string[]; resources?: Record<string, number> },
): Combatant {
  return {
    id,
    kind: "mech",
    name: opts.name ?? id,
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

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

/** The overlay as the sidecar loader builds it: `loadOverlay` scopes the ruling id to the entry. */
function withEntry(shipped: OverlayEntry): Record<string, OverlayEntry> {
  return { ...SEED_OVERLAY, ...loadOverlay([shipped]) };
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
 * Fire A ("Solar Tactician") at B ("Target Drone"), with A carrying the Tactician rank-2 pilot
 * effect. `higherElevation` is the GM's recorded answer to the ruling (`"yes"`/`"no"` on
 * `intent.choices`), or `undefined` for none. `interactive` asks for the live-room resolution that
 * halts on an unanswered ruling. `resources` presets A's per-round cap counter BEFORE this attack
 * (absent ⇒ cap unused this round).
 */
function fire(
  weapon: WeaponProfile,
  higherElevation: boolean | undefined,
  opts: { overlay: Record<string, OverlayEntry>; resources?: Record<string, number>; interactive?: boolean },
): ReturnType<typeof resolve> {
  const state = arena(
    attacker("A", { name: "Solar Tactician", weapons: [weapon], pilotEffectIds: [ENTITY_ID], resources: opts.resources }),
    attacker("B", { name: "Target Drone", weapons: [] }),
  );
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "A",
    target: { kind: "unit", id: "B" },
    weapon: weapon.id,
    accuracy: 0,
    ...(higherElevation !== undefined ? { choices: { [PROMPT_ID]: higherElevation ? "yes" : "no" } } : {}),
  };
  return resolve({
    state,
    intent,
    input: diceInputSource(scriptedDiceSource([10, 3, 4])),
    actorId: "authority",
    effects: { overlay: opts.overlay, ...(opts.interactive ? { interactive: true } : {}) },
  });
}

function fireAt(
  weapon: WeaponProfile,
  higherElevation: boolean | undefined,
  opts: { overlay: Record<string, OverlayEntry>; resources?: Record<string, number>; interactive?: boolean },
): Resolved {
  return resolved(fire(weapon, higherElevation, opts));
}

describe("t_tactician:2 — +1 Accuracy (1/round) on a ranged attack from higher elevation (GM ruling)", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the capped compound modifier", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          match: { family: "attack", ranged: true },
          condition: { op: "gm_ruling", id: "higher_elevation", prompt: "Is {self} at a higher elevation than {target}?" },
          mod: {
            attackerAccuracy: 1,
            consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          },
        },
      ],
    });
  });

  test("BOTH facts true (ranged attack, higher elevation), cap unused this round: the +1 Accuracy lands and the cap is spent", () => {
    const r = fireAt(RANGED_WEAPON, true, { overlay: withEntry(shipped) });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: MELEE attack (not ranged) at higher elevation → no bonus, nothing consumed (the ranged match holds)", () => {
    const r = fireAt(MELEE_WEAPON, true, { overlay: withEntry(shipped) });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("control: ranged attack but NOT at higher elevation → no bonus, nothing consumed (the GM ruled no)", () => {
    const r = fireAt(RANGED_WEAPON, false, { overlay: withEntry(shipped) });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("interactive, no recorded ruling: the attack halts on a GM-routed yes/no decision naming both combatants", () => {
    const r = fire(RANGED_WEAPON, undefined, { overlay: withEntry(shipped), interactive: true });
    if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
    expect(r.promptId).toBe(PROMPT_ID);
    expect(r.who).toBe("gm");
    expect(r.prompt).toBe("Is Solar Tactician at a higher elevation than Target Drone?");
    expect(r.options?.map((o) => o.id)).toEqual(["yes", "no"]);
  });

  test("interactive WITH a recorded ruling: the answer is read, no halt (yes → the bonus lands)", () => {
    const r = resolved(fire(RANGED_WEAPON, true, { overlay: withEntry(shipped), interactive: true }));
    expect(toHitOf(r).statusAccuracy?.attacker).toBe(1);
  });

  test("non-interactive (replay/fixture), no recorded ruling: never halts, reads false — no bonus, nothing consumed", () => {
    const r = fireAt(RANGED_WEAPON, undefined, { overlay: withEntry(shipped) });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracy).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap: the 1/round budget already spent this round REFUSES the (2nd) application entirely — no bonus, no further consume", () => {
    const r = fireAt(RANGED_WEAPON, true, { overlay: withEntry(shipped), resources: { [CAP_KEY]: 1 } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0); // refused entirely, not a partial fold
    expect(toHit.accuracy).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("interactive, cap already spent, no recorded ruling: no elevation prompt — the attack resolves without the bonus", () => {
    // The spent cap refuses the bonus whatever the GM would answer, so asking would only stall the table.
    const r = fire(RANGED_WEAPON, undefined, { overlay: withEntry(shipped), interactive: true, resources: { [CAP_KEY]: 1 } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}${r.kind === "needs_decision" ? ` (${r.promptId})` : ""}`);
    expect(toHitOf(r).statusAccuracy?.attacker).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });

  test("cap resets next round: with the counter back at 0 (mirroring the fired round_start sweep), the bonus is available again", () => {
    const r = fireAt(RANGED_WEAPON, true, { overlay: withEntry(shipped), resources: { [CAP_KEY]: 0 } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);
  });

  test("control: without the entity in the overlay, a matching attack gets nothing (honest degrade)", () => {
    const r = fireAt(RANGED_WEAPON, true, { overlay: { ...SEED_OVERLAY } });
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
  });
});
