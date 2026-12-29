/**
 * **The two trigger fires' warning-ORDER seam** — the pin that `resolve-single-target-
 * decomposition` Phase 5 owed when it moved `resolveSingleTarget`'s on_hit/on_crit and on_miss
 * blocks out to `resolve/attackTriggerFires.ts` as
 * {@link import("./resolve/attackTriggerFires").fireHitTriggers} /
 * {@link import("./resolve/attackTriggerFires").fireMissTriggers}.
 *
 * **Why it exists.** Both stages now RETURN their `warnings` and the caller splices them onto the
 * resolution's own array at the seam, instead of pushing inline. Push order is observable — it is
 * serialized straight into `ResolveResult.warnings` — so a splice placed at the wrong point, or a
 * stage that stopped returning its warnings at all, is a real behavior change. Measured before
 * this file existed: **nothing** pinned it. The pre-existing suite never produced a warning out of
 * either fire (an on_hit `add_heat` clause crossing the target's heat cap, the obvious cheap
 * source, emits a `heat_delta` step and no warning), and the refactor's temporary differential
 * corpus had no case that did either. That made the seam invisible to every gate the project ran.
 *
 * **The shape.** Each test crosses TWO warning sources that sit on opposite sides of the seam:
 *   1. the pre-roll modifier fold's advisories ({@link import("./resolve/attackModifiers").foldAttackModifiers},
 *      spliced far earlier)
 *      — the attacker wears two advisory-only probe statuses;
 *   2. the fire's own warning — the fired clause tries to land Impaired on a target that is
 *      IMMUNE to it, which the interpreter records as a note and never as a step.
 * The assertion covers the whole `warnings` array — its length AND each entry's position — so a
 * reordered or dropped splice fails loudly rather than silently. A single-warning "does it warn?"
 * assertion would not catch either.
 *
 * The status-immunity note is deliberate as the fire-side source: it needs no new authored
 * content, it is a genuine production warning path (`interpret.ts`'s `add_status` handler,
 * `statusBlockedByImmunity`), and it emits **no** step — so the test cannot accidentally pass by
 * asserting on step order instead.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, type OverlayEntry } from "./effects";

/** A weapon whose overlay entry lands Impaired on the TARGET when the attack hits. */
const ON_HIT_ENTRY: OverlayEntry = {
  id: "mw_warnorder_on_hit",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      effect: [{ op: "add_status", status: "Impaired", target: "target" }],
    },
  ],
};

/** The same clause on the miss side — the attacker-owned on_miss gather's own path. */
const ON_MISS_ENTRY: OverlayEntry = {
  id: "mw_warnorder_on_miss",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: false },
      effect: [{ op: "add_status", status: "Impaired", target: "target" }],
    },
  ],
};

/** A synthetic status granting the target immunity to Impaired specifically (status scope). */
const IMPAIRED_IMMUNE_ENTRY: OverlayEntry = {
  id: "Impaired-Immune",
  effects: [{ kind: "modifier", mod: { immunity: [{ kind: "status", name: "Impaired" }] } }],
};

const weapon = (id: string): WeaponProfile => ({
  id,
  name: id,
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
});

function mech(id: string, over: Partial<Combatant["base"]> = {}, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

/** Two advisory-only probe statuses: the fold's advisory warning source, in fold order. */
const ADVISORY_ONE: OverlayEntry = { id: "fx_probe_advisory_one", effects: [{ kind: "modifier", mod: { advisory: "probe advisory one" } }] };
const ADVISORY_TWO: OverlayEntry = { id: "fx_probe_advisory_two", effects: [{ kind: "modifier", mod: { advisory: "probe advisory two" } }] };

const EFFECTS: EffectsConfig = {
  overlay: {
    ...SEED_OVERLAY,
    [ADVISORY_ONE.id]: ADVISORY_ONE,
    [ADVISORY_TWO.id]: ADVISORY_TWO,
    [ON_HIT_ENTRY.id]: ON_HIT_ENTRY,
    [ON_MISS_ENTRY.id]: ON_MISS_ENTRY,
    [IMPAIRED_IMMUNE_ENTRY.id]: IMPAIRED_IMMUNE_ENTRY,
  },
};

/** The attacker's two advisory-only statuses — the PRE-seam warning source, in fold order. */
function advisoryAttacker(weaponId: string): Combatant {
  const a = mech("A", {}, [weapon(weaponId)]);
  a.statuses = [
    { name: ADVISORY_ONE.id, expiry: { kind: "until_removed" } },
    { name: ADVISORY_TWO.id, expiry: { kind: "until_removed" } },
  ];
  return a;
}

/** The target, immune to the status the fired clause tries to land on it. */
function immuneTarget(evasion: number): Combatant {
  const b = mech("B", { evasion }, []);
  b.statuses = [{ name: IMPAIRED_IMMUNE_ENTRY.id, expiry: { kind: "until_removed" } }];
  return b;
}

const intentFor = (weaponId: string): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  weapon: weaponId,
  accuracy: 0,
});

/**
 * The whole assertion: exactly three warnings, the two pre-roll advisories first (in fold order)
 * and the fire's own note last.

 */
function expectWarningOrder(r: Resolved): void {
  expect(r.warnings).toHaveLength(3);
  expect(r.warnings[0]).toBe("probe advisory one");
  expect(r.warnings[1]).toBe("probe advisory two");
  expect(r.warnings[2]).toBe("B: IMMUNE to Impaired — status not applied (RAW p.68).");
}

describe("the trigger fires' warnings splice onto the resolution AFTER the pre-roll fold's, in order", () => {
  test("on_hit: the fired clause's IMMUNE note lands AFTER both of the attacker's pre-roll advisories", () => {
    const state = arena(advisoryAttacker(ON_HIT_ENTRY.id), immuneTarget(0));
    // d20=15 + attackBonus 2 = 17 >= evasion 0 → hit; damage d6=3.
    const r = resolved(
      resolve({
        state,
        intent: intentFor(ON_HIT_ENTRY.id),
        input: diceInputSource(scriptedDiceSource([15, 3])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    // The clause fired but landed nothing — the immunity blocks at emission, so there is no
    // `status_add` step at all. Only the warning records it, which is what makes this a
    // warnings-ONLY pin rather than one a step-array assertion would also cover.
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
    expectWarningOrder(r);
  });

  test("on_miss: the same ordering holds on the miss side's own separate fire", () => {
    const state = arena(advisoryAttacker(ON_MISS_ENTRY.id), immuneTarget(25));
    // d20=1 + attackBonus 2 = 3 < evasion 25 → miss; the weapon has no Reliable floor.
    const r = resolved(
      resolve({
        state,
        intent: intentFor(ON_MISS_ENTRY.id),
        input: diceInputSource(scriptedDiceSource([1])),
        actorId: "atk",
        effects: EFFECTS,
      }),
    );
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
    expectWarningOrder(r);
  });
});
