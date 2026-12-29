/**
 * Seed-entity tests for the boss/reaction/choose entities running through the DATA path. Each
 * drives the FULL resolver (`resolve` for the attack-shaped Apocalypse Rail; `resolveActivate`
 * for the action-shaped Overpower Caliber + Custom Paint Job) with the LOADED seed overlay,
 * asserts the emitted grounded steps, and proves the round-trip invariant on them.
 *
 * Mechanisms proven here:
 *   1. the `action` kind as an actor-initiated intent → `resolveActivate` (Overpower
 *      Caliber's 1/round resource-gated +1d6; Custom Paint Job's reaction).
 *   2. selection-**by-state** — `selectProfileByState` reads the Apocalypse Die and
 *      picks the Charge-Rail tier off the weapon's frozen `profiles`.
 *   3. the `choose` roundtrip transport — driven deterministically by a recorded
 *      `choices` map (the injectable `ChoiceSource`), Custom Paint Job's use/save branch.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  applyResolved,
  invertSteps,
  emptyEncounter,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, resolveActivate, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY } from "./effects";
import type { OverlayEntry } from "./effects";

const GM = "gm";

/**
 * `mw_barbarossa_integrated` / `cb_overpower_caliber` / `ms_custom_paint_job` live in
 * `packs/core-rulebook`; these local literals are byte-identical ports of those shapes, kept
 * here so this mechanisms test stays hermetic. It exercises the ENGINE mechanism —
 * selection-by-state, the `choose` roundtrip, the `action`-kind activate intent — not content
 * faithfulness, which is the pack's own entry tests' job.
 */
const APOCALYPSE_RAIL_ENTRY: OverlayEntry = {
  id: "mw_barbarossa_integrated",
  effects: [
    {
      kind: "select",
      select: {
        op: "select_profile",
        resource: "apocalypse_die",
        who: "self",
        tiers: [
          { at: 3, profile: "mw_barbarossa_integrated__charge_rail_3" },
          { at: 2, profile: "mw_barbarossa_integrated__charge_rail_2" },
          { at: 1, profile: "mw_barbarossa_integrated__charge_rail_1" },
        ],
        fallback: "mw_barbarossa_integrated",
      },
    },
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      effect: [
        { op: "set_resource", key: "apocalypse_die", val: 4, target: "self" },
        { op: "add_status", status: "Shredded", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
        { op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" },
      ],
    },
  ],
};
const OVERPOWER_CALIBER_ENTRY: OverlayEntry = {
  id: "cb_overpower_caliber",
  effects: [
    {
      kind: "action",
      activation: "free",
      condition: { op: "resource", who: "self", key: "overpower_caliber", cmp: ">=", value: 1 },
      effect: [
        { op: "add_resource", key: "overpower_caliber", delta: -1, target: "self" },
        { op: "extra_damage", amount: 6, dtype: "kinetic", target: "target" },
      ],
    },
  ],
};
const CUSTOM_PAINT_JOB_ENTRY: OverlayEntry = {
  id: "ms_custom_paint_job",
  effects: [
    {
      kind: "action",
      activation: "reaction",
      condition: { op: "resource", who: "self", key: "custom_paint_job", cmp: ">=", value: 1 },
      effect: [
        {
          op: "choose",
          prompt: "custom_paint_job",
          options: [
            {
              id: "use",
              label: "Scratch the paint (spend the charge, roll 1d6)",
              effect: [
                { op: "add_resource", key: "custom_paint_job", delta: -1, target: "self" },
                { op: "roll", count: 1, sides: 6, cmp: "==", threshold: 6, on_hit: [{ op: "set_hp", val: 1, target: "self" }] },
              ],
            },
            { id: "save", label: "Save it", effect: [] },
          ],
        },
      ],
    },
  ],
};
const EFFECTS: EffectsConfig = {
  overlay: {
    ...SEED_OVERLAY,
    [APOCALYPSE_RAIL_ENTRY.id]: APOCALYPSE_RAIL_ENTRY,
    [OVERPOWER_CALIBER_ENTRY.id]: OVERPOWER_CALIBER_ENTRY,
    [CUSTOM_PAINT_JOB_ENTRY.id]: CUSTOM_PAINT_JOB_ENTRY,
  },
};

type MechArgs = {
  id: string;
  over?: Partial<Combatant["base"]>;
  current?: Partial<Combatant["current"]>;
  weapons?: WeaponProfile[];
};
function mech(args: MechArgs): Combatant {
  const { id, over = {}, current = {}, weapons = [] } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, weapons, allegiance: "pc", ...over },
    current: { hp: 20, heat: 0, ...current },
    statuses: [],
  };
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

/** Apply a resolution's steps then invert them; assert the state round-trips byte-identically. */
function assertRoundTrip(s: EncounterState, r: Resolved): void {
  const after = applyResolved(s, r.steps);
  const back = applyResolved(after, invertSteps(r.steps));
  expect(back).toEqual(s);
}

// ── Apocalypse Rail (mw_barbarossa_integrated) — by-state + die reset + riders ──────

/** The Apocalypse Rail as a frozen multi-profile weapon: default (unfireable) + cr3/cr2/cr1. */
const APOC_RAIL: WeaponProfile = {
  id: "mw_barbarossa_integrated",
  name: "Apocalypse Rail",
  damage: { count: 0, sides: 0, bonus: 0, type: "explosive" }, // default "cannot be fired"
  ap: true,
  overkill: false,
  reliable: 0,
  profiles: [
    { id: "mw_barbarossa_integrated__charge_rail_3", name: "Charge Rail: 3", damage: { count: 2, sides: 6, bonus: 0, type: "explosive" }, ap: true, overkill: false, reliable: 0 },
    { id: "mw_barbarossa_integrated__charge_rail_2", name: "Charge Rail: 2", damage: { count: 3, sides: 6, bonus: 0, type: "explosive" }, ap: true, overkill: false, reliable: 0 },
    { id: "mw_barbarossa_integrated__charge_rail_1", name: "Charge Rail: 1", damage: { count: 4, sides: 6, bonus: 0, type: "explosive" }, ap: true, overkill: false, reliable: 0 },
  ],
};

const attack = (over: Partial<RequestAttack>): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, ...over });

describe("Apocalypse Rail — D6 selection-by-state picks the Charge-Rail tier off the Apocalypse Die", () => {
  test("die=2 selects Charge Rail: 2 (3d6); after the hit the die resets to 4; tier riders land", () => {
    // Attacker A holds the rail, Apocalypse Die at 2 → selects cr2 (3d6). to-hit d20=10
    // → total 12 ≥ 8 (hit, not crit). Damage 3d6 = 4+4+4 = 12 (AP → ignores armor).
    const s = arena(
      mech({ id: "A", over: {}, current: { resources: { apocalypse_die: 2 } }, weapons: [APOC_RAIL] }),
      mech({ id: "B", over: { armor: 2 } }),
    );
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "mw_barbarossa_integrated" }), input: diceInputSource(scriptedDiceSource([10, 4, 4, 4])), actorId: "A", effects: EFFECTS }));

    // The damage step used the cr2 profile (3 dice), AP ignored the armor.
    const dmg = r.steps.find((x) => x.op === "damage");
    expect(dmg).toMatchObject({ dice: [4, 4, 4], ap: true, armor: 0, final: 12 });

    // After the hit: the Apocalypse Die resets to 4 (a grounded resource_set 2→4).
    const reset = r.steps.find((x) => x.op === "resource_set");
    expect(reset).toMatchObject({ key: "apocalypse_die", val: 4, prev: 2, target: "A" });

    // The on-hit riders: Shredded + Impaired on the target.
    const adds = r.steps.filter((x) => x.op === "status_add").map((x: any) => x.status);
    expect(adds).toEqual(["Shredded", "Impaired"]);

    assertRoundTrip(s, r);
  });

  test("die=1 selects Charge Rail: 1 (4d6, the biggest tier)", () => {
    const s = arena(mech({ id: "A", over: {}, current: { resources: { apocalypse_die: 1 } }, weapons: [APOC_RAIL] }), mech({ id: "B", over: { } }));
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "mw_barbarossa_integrated" }), input: diceInputSource(scriptedDiceSource([10, 5, 5, 5, 5])), actorId: "A", effects: EFFECTS }));
    expect(r.steps.find((x) => x.op === "damage")).toMatchObject({ dice: [5, 5, 5, 5], final: 20 });
  });

  test("an explicit --profile choice overrides the state lookup (recorded choice wins, D6)", () => {
    // Die at 1 would pick cr1, but the player names cr3 explicitly → cr3 (2d6).
    const s = arena(mech({ id: "A", over: {}, current: { resources: { apocalypse_die: 1 } }, weapons: [APOC_RAIL] }), mech({ id: "B", over: { } }));
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "mw_barbarossa_integrated", profile: "mw_barbarossa_integrated__charge_rail_3" }), input: diceInputSource(scriptedDiceSource([10, 6, 6])), actorId: "A", effects: EFFECTS }));
    expect(r.steps.find((x) => x.op === "damage")).toMatchObject({ dice: [6, 6] });
  });
});

// ── Overpower Caliber (cb_overpower_caliber) — the action intent + 1/round resource ──

const activate = (over: Partial<RequestActivate>): RequestActivate => ({ type: "request_activate", actor: "A", action: "cb_overpower_caliber", ...over });

describe("Overpower Caliber — the `action` kind via the activate intent, 1/round resource-gated", () => {
  test("with the charge available: consumes it and deals +1d6 (flat 6) bonus damage", () => {
    const s = arena(mech({ id: "A", over: {}, current: { resources: { overpower_caliber: 1 } } }), mech({ id: "B", over: { } }));
    const r = resolved(resolveActivate({ state: s, intent: activate({ target: "B" }), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }));
    const ops = r.steps.map((x) => x.op);
    // resource consume + damage witness + hp drop.
    expect(ops).toEqual(["resource_delta", "damage", "hp_delta"]);
    expect(r.steps.find((x) => x.op === "resource_delta")).toMatchObject({ key: "overpower_caliber", delta: -1, target: "A" });
    expect(r.steps.find((x) => x.op === "hp_delta")).toMatchObject({ target: "B", delta: -6 });
    assertRoundTrip(s, r as Resolved);
  });

  test("without the charge (resource 0): the condition gates it out — no steps", () => {
    const s = arena(mech({ id: "A", over: {}, current: { resources: { overpower_caliber: 0 } } }), mech({ id: "B", over: { } }));
    const r = resolved(resolveActivate({ state: s, intent: activate({ target: "B" }), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }));
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("condition unmet"))).toBe(true);
  });

  test("activating an action the actor does not own throws ResolveError", () => {
    const s = arena(mech({ id: "A", over: {}, current: {} }), mech({ id: "B" }));
    expect(() => resolveActivate({ state: s, intent: activate({ action: "cb_nonexistent", target: "B" }), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS })).toThrow();
  });
});

// ── Custom Paint Job (ms_custom_paint_job) — choose + roll-branch + charge ───────────

const paint = (over: Partial<RequestActivate>): RequestActivate => ({ type: "request_activate", actor: "A", action: "ms_custom_paint_job", ...over });

describe("Custom Paint Job — the `choose` roundtrip + d6 roll-branch + charge resource", () => {
  test("choose 'use' + a rolled 6: consumes the charge and sets HP to 1", () => {
    // A at 8 HP with the charge. Recorded choice 'use' → roll 1d6 = 6 → set_hp 1.
    const s = arena(mech({ id: "A", over: {}, current: { hp: 8, resources: { custom_paint_job: 1 } } }), mech({ id: "B" }));
    const r = resolved(resolveActivate({ state: s, intent: paint({ choices: { custom_paint_job: "use" } }), input: diceInputSource(scriptedDiceSource([6])), actorId: "A", effects: EFFECTS }));
    const ops = r.steps.map((x) => x.op);
    expect(ops).toEqual(["resource_delta", "hp_delta"]);
    expect(r.steps.find((x) => x.op === "resource_delta")).toMatchObject({ key: "custom_paint_job", delta: -1 });
    // 8 → 1 HP: delta -7.
    expect(r.steps.find((x) => x.op === "hp_delta")).toMatchObject({ target: "A", delta: -7 });
    assertRoundTrip(s, r as Resolved);
  });

  test("choose 'use' but rolled a 3 (not a 6): consumes the charge, no HP restore", () => {
    const s = arena(mech({ id: "A", over: {}, current: { hp: 8, resources: { custom_paint_job: 1 } } }), mech({ id: "B" }));
    const r = resolved(resolveActivate({ state: s, intent: paint({ choices: { custom_paint_job: "use" } }), input: diceInputSource(scriptedDiceSource([3])), actorId: "A", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["resource_delta"]);
  });

  test("choose 'save': no charge consumed, no roll, no steps", () => {
    const s = arena(mech({ id: "A", over: {}, current: { hp: 8, resources: { custom_paint_job: 1 } } }), mech({ id: "B" }));
    const r = resolved(resolveActivate({ state: s, intent: paint({ choices: { custom_paint_job: "save" } }), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: EFFECTS }));
    expect(r.steps).toEqual([]);
  });

  test("no recorded choice → the interpreter takes the FIRST option ('use'), warned", () => {
    const s = arena(mech({ id: "A", over: {}, current: { hp: 8, resources: { custom_paint_job: 1 } } }), mech({ id: "B" }));
    const r = resolved(resolveActivate({ state: s, intent: paint({}), input: diceInputSource(scriptedDiceSource([6])), actorId: "A", effects: EFFECTS }));
    expect(r.steps.map((x) => x.op)).toEqual(["resource_delta", "hp_delta"]);
    expect(r.warnings.some((w) => w.includes("took default option"))).toBe(true);
  });
});

describe("the prompt round-trip (combat-resolution-ui, step 4) — interactive `choose`", () => {
  const INTERACTIVE: EffectsConfig = { interactive: true, overlay: EFFECTS.overlay };

  test("interactive + no recorded choice → needs_decision carrying the prompt + authored options", () => {
    const s = arena(mech({ id: "A", over: {}, current: { hp: 8, resources: { custom_paint_job: 1 } } }), mech({ id: "B" }));
    const r = resolveActivate({ state: s, intent: paint({}), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: INTERACTIVE });
    expect(r.kind).toBe("needs_decision");
    if (r.kind !== "needs_decision") throw new Error("expected needs_decision");
    expect(r.who).toBe("A");
    expect(r.promptId).toBe("custom_paint_job");
    // The authored options (id + label) ride the decision — the modal renders these.
    expect(r.options.map((o) => o.id)).toEqual(["use", "save"]);
    expect(r.options[0]?.label).toContain("Scratch the paint");
  });

  test("interactive + the answer recorded → resolves normally (the re-submit completes)", () => {
    // This is the second leg of the round-trip: the client answered, re-sent the intent
    // with the choice recorded; the re-resolve finds it and produces steps.
    const s = arena(mech({ id: "A", over: {}, current: { hp: 8, resources: { custom_paint_job: 1 } } }), mech({ id: "B" }));
    const r = resolveActivate({ state: s, intent: paint({ choices: { custom_paint_job: "use" } }), input: diceInputSource(scriptedDiceSource([6])), actorId: "A", effects: INTERACTIVE });
    expect(r.kind).toBe("resolved");
    if (r.kind !== "resolved") throw new Error("expected resolved");
    expect(r.steps.map((x) => x.op)).toEqual(["resource_delta", "hp_delta"]);
  });

  test("interactive + 'save' recorded → resolves to zero steps (no prompt, no effect)", () => {
    const s = arena(mech({ id: "A", over: {}, current: { hp: 8, resources: { custom_paint_job: 1 } } }), mech({ id: "B" }));
    const r = resolveActivate({ state: s, intent: paint({ choices: { custom_paint_job: "save" } }), input: diceInputSource(scriptedDiceSource([])), actorId: "A", effects: INTERACTIVE });
    expect(r.kind).toBe("resolved");
    if (r.kind !== "resolved") throw new Error("expected resolved");
    expect(r.steps).toEqual([]);
  });

  test("NON-interactive + no recorded choice → still defaults (the deterministic path is unchanged)", () => {
    const s = arena(mech({ id: "A", over: {}, current: { hp: 8, resources: { custom_paint_job: 1 } } }), mech({ id: "B" }));
    const r = resolveActivate({ state: s, intent: paint({}), input: diceInputSource(scriptedDiceSource([6])), actorId: "A", effects: EFFECTS });
    expect(r.kind).toBe("resolved");
  });
});
