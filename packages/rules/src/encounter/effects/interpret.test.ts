/**
 * Atom-interpreter + taxonomy unit fixtures. Command-first / fixture-first: every atom + bus
 * is proven against a **hand-computed expected step list** with a scripted dice source, before
 * the resolve integration. The grounded steps these emit are exactly what `applyResolved`
 * (rules-free, in `@lancer-vtt/domain`) folds.
 */
import { describe, expect, test } from "bun:test";
import { createEventLoop } from "../events/loop";
import { unwrap } from "@lancer-vtt/shared";
import type { Cell, Combatant, EncounterState } from "@lancer-vtt/domain";
import { customTerrainCell, emptyEncounter, hexCell, setCellTerrain } from "@lancer-vtt/domain";
import { applyEncounter, applyResolved } from "@lancer-vtt/domain";
import { hexSpace, type Space } from "@lancer-vtt/space";
import { scriptedDiceSource } from "../../dice";
import { resolveSaveEnds, SAVE_ENDS_DC } from "../saves";
import { interpretEffect, recordedChoices, promptingChoices, predicateContextFrom, NeedsDecisionSignal, type EffectContext } from "./interpret";
import { evaluatePredicate, type AttackEvent, type PredicateContext } from "./predicate";
import { fireTrigger, staticHandlers, type Handler } from "./triggerBus";
import { statusCleanupSteps } from "./cleanupListeners";
import { foldModifiers, attackPredicateContext } from "./modifiers";
import { IMPAIRED, LOCK_ON, SEED_OVERLAY, seedHandlers, seedModifiers } from "./seed";
import { loadOverlay } from "./loader";
import type { EffectAtom, OverlayEntry } from "./atoms";
import { createResolutionLedger } from "./resolutionLedger";

/**
 * `mw_concussion_missiles` lives in `packs/core-rulebook`; this local literal keeps the North
 * Star / trigger-bus test hermetic. It exercises the ENGINE mechanism, not content
 * faithfulness — the latter is the pack's `weapons/concussion-missiles.test.ts`'s job.
 */
const CONCUSSION_MISSILES: OverlayEntry = {
  id: "mw_concussion_missiles",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", hit: true },
      effect: [
        {
          op: "force_save",
          stat: "hull",
          actor: "target",
          on_fail: [{ op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
        },
      ],
    },
  ],
};
const OVERLAY_WITH_CM = { ...SEED_OVERLAY, [CONCUSSION_MISSILES.id]: CONCUSSION_MISSILES };

/** Test-local narrowing helper: read a `PredicateContext`'s `event` as an `AttackEvent`, or `undefined` off-family. */
function attackEventOf(pctx: PredicateContext): AttackEvent | undefined {
  return pctx.event?.family === "attack" ? pctx.event : undefined;
}

const ACTOR = "gm";

/**
 * A base override giving **every HASE axis** the same save roll bonus — the fixture-level
 * stand-in for the flat `save: N` that `decisions/0163` deleted. A save's bonus is now the axis
 * the atom names (`saveBonusFor(c, atom.stat)`), so a fixture that just wants "a defender who
 * adds N to its saves" has to say so on all four axes; the alternative, `saveBonus: N`, is the
 * axis-less override RAW reserves for the on-foot pilot and the drone, and putting it on a mech
 * would be a lie about the shape.
 *
 * Use this where the test's subject is something OTHER than which axis gets read (a modifier
 * fold, a concede path, a scope match). A test about the axis itself must set axes individually
 * — see `saveBonusAxis.test.ts`, which does exactly that.
 */
function saveOn(n: number): Partial<Combatant["base"]> {
  return { hull: n, agility: n, systems: n, engineering: n };
}

function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

type CtxArgs = {
  state: EncounterState;
  self: string;
  target: string;
  dice: number[];
  extra?: Partial<EffectContext>;
};
function ctx(args: CtxArgs): EffectContext {
  const { state, self, target, dice, extra = {} } = args;
  return { state, actors: { self, target, attacker: self }, dice: scriptedDiceSource(dice), ...extra };
}

// ── grounded atoms ────────────────────────────────────────────────────────────────

describe("interpret grounded atoms", () => {
  test("add_status emits status_add with expiry + source", () => {
    const s = arena(mech("A"), mech("B"));
    const r = interpretEffect([{ op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }], ctx({ state: s, self: "A", target: "B", dice: [] }));
    expect(r.steps).toEqual([{ op: "status_add", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" }]);
  });

  test("add_status is a resolve-time no-op if the target already carries it", () => {
    const b = mech("B");
    b.statuses = [{ name: "Impaired", expiry: { kind: "until_removed" } }];
    const r = interpretEffect([{ op: "add_status", status: "Impaired", target: "target" }], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }));
    expect(r.steps).toEqual([]);
  });

  // PINNING: the `add_status` handler threads
  // `ctx.overlay` into `statusBlockedByImmunity` (interpret.ts ~L328) rather than letting it
  // default to `SEED_OVERLAY`. `CUSTOM_MARKER` grants Impaired-immunity but is deliberately
  // NOT in `SEED_OVERLAY` — so this pair only passes if the handler actually reads the
  // CALLER's overlay: with `ctx.overlay` supplied, the custom immunity is honored and the add
  // blocks; with it omitted (falling back to `SEED_OVERLAY`), the same marker resolves to no
  // immunity at all and the add proceeds. If the handler were reverted to call
  // `statusBlockedByImmunity({ state, targetId, name })` (dropping the `overlay: ctx.overlay`
  // argument), the FIRST assertion below goes red — the marker would never be seen.
  test("add_status honors a custom ctx.overlay's immunity (pins the ctx.overlay thread into statusBlockedByImmunity)", () => {
    const CUSTOM_MARKER: OverlayEntry = {
      id: "Custom Immune Marker",
      effects: [{ kind: "modifier", mod: { immunity: [{ kind: "status", name: "Impaired" }] } }],
    };
    const CUSTOM_OVERLAY = { ...SEED_OVERLAY, [CUSTOM_MARKER.id]: CUSTOM_MARKER };
    const b = mech("B");
    b.statuses = [{ name: "Custom Immune Marker", expiry: { kind: "until_removed" } }];
    const s = arena(mech("A"), b);
    const atoms: EffectAtom[] = [{ op: "add_status", status: "Impaired", target: "target" }];

    // With the custom overlay threaded through: the marker's immunity is seen, the add blocks.
    const withCustom = interpretEffect(atoms, ctx({ state: s, self: "A", target: "B", dice: [], extra: { overlay: CUSTOM_OVERLAY } }));
    expect(withCustom.steps).toEqual([]);
    expect(withCustom.warnings.some((w) => w.includes("IMMUNE"))).toBe(true);

    // Without an overlay (defaults to SEED_OVERLAY, which doesn't define this marker at all):
    // the marker grants no immunity, so the SAME add proceeds normally — the control case
    // proving the block above came from the custom overlay, not some unrelated Impaired rule.
    const withoutCustom = interpretEffect(atoms, ctx({ state: s, self: "A", target: "B", dice: [] }));
    expect(withoutCustom.steps).toEqual([{ op: "status_add", target: "B", status: "Impaired", source: "A" }]);
  });

  test("add_status resolves a symbolic `partner` ref to a live combatant id (grapple-action Phase 1)", () => {
    const s = arena(mech("A"), mech("B"));
    // The mutual-bind shape: target's marker points at the attacker, and (in a
    // separate atom authored for the attacker's own side) the attacker's marker
    // points at the target.
    const r = interpretEffect(
      [{ op: "add_status", status: "Grappled", target: "target", partner: "attacker" }],
      ctx({ state: s, self: "A", target: "B", dice: [] }),
    );
    expect(r.steps).toEqual([
      { op: "status_add", target: "B", status: "Grappled", source: "A", partner: "A" },
    ]);
  });

  test("add_status omits partner when the symbolic ref doesn't resolve (no live combatant behind it)", () => {
    const s = arena(mech("A"));
    // No `target` bound in the context, so a `partner: "target"` ref resolves to
    // undefined via the shared `resolveActorId` — the step omits `partner` rather
    // than stamping a bogus/undefined id.
    const c: EffectContext = { state: s, actors: { self: "A" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect(
      [{ op: "add_status", status: "Grappled", partner: "target" }],
      c,
    );
    expect(r.steps).toEqual([{ op: "status_add", target: "A", status: "Grappled", source: "A" }]);
  });

  test("add_resource emits a resource_delta on self by default (consume)", () => {
    const r = interpretEffect([{ op: "add_resource", key: "limited", delta: -1 }], ctx({ state: arena(mech("A")), self: "A", target: "A", dice: [] }));
    expect(r.steps).toEqual([{ op: "resource_delta", target: "A", key: "limited", delta: -1 }]);
  });

  test("add_resource with max tops up to the ceiling and no further", () => {
    const grant: EffectAtom[] = [{ op: "add_resource", key: "pool", delta: 2, max: 3 }];
    const withPool = (n: number) => {
      const a = mech("A");
      a.current = { ...a.current, resources: { pool: n } };
      return interpretEffect(grant, ctx({ state: arena(a), self: "A", target: "A", dice: [] })).steps;
    };
    expect(withPool(0)).toEqual([{ op: "resource_delta", target: "A", key: "pool", delta: 2 }]);
    expect(withPool(2)).toEqual([{ op: "resource_delta", target: "A", key: "pool", delta: 1 }]);
    expect(withPool(3)).toEqual([]);
  });

  test("add_resource's max does not limit a consume", () => {
    const a = mech("A");
    a.current = { ...a.current, resources: { pool: 5 } };
    const r = interpretEffect([{ op: "add_resource", key: "pool", delta: -1, max: 3 }], ctx({ state: arena(a), self: "A", target: "A", dice: [] }));
    expect(r.steps).toEqual([{ op: "resource_delta", target: "A", key: "pool", delta: -1 }]);
  });

  test("set_resource emits resource_set with captured prev", () => {
    const a = mech("A");
    a.current = { ...a.current, resources: { charge: 1 } };
    const r = interpretEffect([{ op: "set_resource", key: "charge", val: 3 }], ctx({ state: arena(a), self: "A", target: "A", dice: [] }));
    expect(r.steps).toEqual([{ op: "resource_set", target: "A", key: "charge", val: 3, prev: 1 }]);
  });

  test("extra_damage emits a damage witness + effective hp_delta", () => {
    const r = interpretEffect([{ op: "extra_damage", amount: 3, dtype: "explosive", target: "target" }], ctx({ state: arena(mech("A"), mech("B")), self: "A", target: "B", dice: [] }));
    expect(r.steps).toEqual([
      { op: "damage", dtype: "explosive", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "B" },
      { op: "hp_delta", target: "B", delta: -3 },
    ]);
  });

  // `resolution-narration` 1.2 — rider provenance. `ctx.firing` is set ONLY by the trigger bus
  // (`triggerBus.ts`); these unit-test it directly against a hand-built `EffectContext`, since
  // the engine has no fielded content today where a `triggered` extra_damage clause is
  // conferred by someone other than the attacker (see `steps.ts`'s `DamageStep.source.carrier`
  // doc — `confer` is a MODIFIER-only concept, `gatherConferredModifiers`, with no triggered-
  // effect analogue).
  describe("extra_damage rider provenance — DamageStep.source (`ctx.firing`)", () => {
    test("no ctx.firing (a save/contest path, or any caller outside the trigger bus) → source absent, target still stamped", () => {
      const r = interpretEffect([{ op: "extra_damage", amount: 3, dtype: "explosive", target: "target" }], ctx({ state: arena(mech("A"), mech("B")), self: "A", target: "B", dice: [] }));
      const dmg = r.steps.find((s) => s.op === "damage");
      expect(dmg).toMatchObject({ target: "B" });
      expect(dmg).not.toHaveProperty("source");
    });

    test("ctx.firing set, carrier === the attacker (the attacker's own talent/system) → source.kind 'rider' + name, NO carrier", () => {
      const r = interpretEffect(
        [{ op: "extra_damage", amount: 3, dtype: "explosive", target: "target" }],
        ctx({ state: arena(mech("A"), mech("B")), self: "A", target: "B", dice: [], extra: { firing: { name: "ms_hunter_lock", carrier: "A" } } }),
      );
      const dmg = r.steps.find((s) => s.op === "damage");
      expect(dmg).toMatchObject({ target: "B", source: { kind: "rider", name: "ms_hunter_lock" } });
      expect((dmg as { source?: { carrier?: string } }).source).not.toHaveProperty("carrier");
    });

    test("ctx.firing's carrier is an ALLY (not the attacker) → source.carrier names the conferring ally", () => {
      const r = interpretEffect(
        [{ op: "extra_damage", amount: 3, dtype: "explosive", target: "target" }],
        ctx({ state: arena(mech("A"), mech("B"), mech("C")), self: "A", target: "B", dice: [], extra: { firing: { name: "t_bonded:1", carrier: "C" } } }),
      );
      const dmg = r.steps.find((s) => s.op === "damage");
      expect(dmg).toMatchObject({ target: "B", source: { kind: "rider", name: "t_bonded:1", carrier: "C" } });
    });
  });

  // `npc-features-fielded-roster` Phase 5.2 — the `damage` atom (armor-mitigated,
  // cascade-integrated, unlike `extra_damage`'s bare HP-delta rider — see `atoms.ts`'s
  // `DamageAtom` doc for the full account). Mirrors `bulldoze.ts`'s per-target
  // `mitigate` + `resolveDamageCascade` pair, narrowed to one target and one resolved
  // magnitude.
  describe("damage — armor-mitigated, cascade-integrated (unlike extra_damage)", () => {
    test("armor subtracts before HP is spent, and the witness records the mitigated final", () => {
      const b = mech("B", { armor: 1 });
      const r = interpretEffect([{ op: "damage", amount: 3, dtype: "kinetic", target: "target" }], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }));
      expect(r.steps).toEqual([
        { op: "damage", dtype: "kinetic", dice: [], bonus: 3, preMitigation: 3, ap: false, armor: 1, resisted: false, final: 2, crit: false, target: "B" },
        { op: "hp_delta", target: "B", delta: -2 },
      ]);
    });

    test("a target whose statuses grant no Resistance takes the hit unhalved (Resistance itself is applied via nonAttackResistant, decisions/0171)", () => {
      const b = mech("B", { armor: 0 });
      b.statuses = [{ name: "Resonance Suppressor", expiry: { kind: "until_removed" } }]; // any carrier-side marker — irrelevant here.
      const r = interpretEffect([{ op: "damage", amount: 4, dtype: "kinetic", target: "target" }], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }));
      expect(r.steps[0]).toMatchObject({ resisted: false, final: 4 });
    });

    test("a {tier}-scaled amount resolves off the ACTING combatant's (self's) own frozen tier, at interpret time", () => {
      const mover = { ...mech("A", { armor: 0 }), tier: 2 as const };
      const b = mech("B", { armor: 0 });
      const r = interpretEffect(
        [{ op: "damage", amount: { tier: [2, 3, 4] }, dtype: "kinetic", target: "target" }],
        ctx({ state: arena(mover, b), self: "A", target: "B", dice: [] }),
      );
      expect(r.steps[0]).toMatchObject({ preMitigation: 3, final: 3 }); // tier 2 -> index 1 -> 3, not the tier-1 value 2.
    });

    test("a hit that crosses 0 HP raises the structure check (resolveDamageCascade)", () => {
      const b = mech("B", { armor: 0, maxStructure: 1 });
      b.current = { ...b.current, hp: 1, structure: 1 };
      const r = interpretEffect([{ op: "damage", amount: 2, dtype: "kinetic", target: "target" }], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }));
      // The mitigated final (2) is spent through resolveDamageCascade, not a flat hp_delta:
      // 1 HP to reach 0, then a mandatory structure point (NPC "1-Structure" streamlining,
      // Core p.281 — destroyed outright, no Structure Damage table roll needed).
      expect(r.steps).toEqual([
        { op: "damage", dtype: "kinetic", dice: [], bonus: 2, preMitigation: 2, ap: false, armor: 0, resisted: false, final: 2, crit: false, target: "B" },
        { op: "hp_delta", target: "B", delta: -1 },
        { op: "structure_delta", target: "B", delta: -1 },
        { op: "destroy", target: "B", destroyed: true },
      ]);
    });

    test("extra_damage on the SAME setup cascades the same way (BC-016)", () => {
      const b = mech("B", { armor: 0, maxStructure: 1 });
      b.current = { ...b.current, hp: 1, structure: 1 };
      const r = interpretEffect([{ op: "extra_damage", amount: 2, dtype: "kinetic", target: "target" }], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }));
      expect(r.steps.map((s) => s.op)).toEqual(["damage", "hp_delta", "structure_delta", "destroy"]);
    });

    // Damage Immunity (Core p.68: "never takes damage, even 0 damage") nullifies BOTH atoms: the
    // witness is flagged `immune`, and no hp_delta / cascade step follows (`nonAttackImmune`).
    const IMMUNE_MARKER: OverlayEntry = { id: "Immune Marker", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "damage" }] } }] };
    const IMMUNE_OVERLAY = { ...SEED_OVERLAY, [IMMUNE_MARKER.id]: IMMUNE_MARKER };
    const immuneB = () => ({ ...mech("B"), statuses: [{ name: IMMUNE_MARKER.id, expiry: { kind: "until_removed" as const } }] });
    test.each(["damage", "extra_damage"] as const)("a damage-immune target takes nothing from the %s atom — an immune-flagged witness only", (op) => {
      const r = interpretEffect([{ op, amount: 3, dtype: "kinetic", target: "target" }], ctx({ state: arena(mech("A"), immuneB()), self: "A", target: "B", dice: [], extra: { overlay: IMMUNE_OVERLAY } }));
      expect(r.steps.map((s) => s.op)).toEqual(["damage"]);
      expect(r.steps[0]).toMatchObject({ immune: true });
    });

    // An attack-gated Resistance (Siege Armor's `match: {}`, "damage from attacks") folds for an
    // `extra_damage` rider fired off an attack event (Cluster Munitions rides the hit), and never
    // for the `damage` atom (Trample) or a rider fired outside an attack.
    const ATTACK_ONLY_RES: OverlayEntry = { id: "Attack Only Res", effects: [{ kind: "modifier", match: { family: "attack" }, mod: { resistance: "all" } }] };
    const ATTACK_ONLY_OVERLAY = { ...SEED_OVERLAY, [ATTACK_ONLY_RES.id]: ATTACK_ONLY_RES };
    const attackResB = () => ({ ...mech("B"), statuses: [{ name: ATTACK_ONLY_RES.id, expiry: { kind: "until_removed" as const } }] });
    test("an attack-gated Resistance halves an extra_damage rider fired off an attack event (3 → 2)", () => {
      const extra = { overlay: ATTACK_ONLY_OVERLAY, event: { family: "attack" as const, phase: "resolved" as const, hit: true } };
      const r = interpretEffect([{ op: "extra_damage", amount: 3, dtype: "kinetic", target: "target" }], ctx({ state: arena(mech("A"), attackResB()), self: "A", target: "B", dice: [], extra }));
      expect(r.steps[0]).toMatchObject({ resisted: true, final: 2 });
    });
    test.each(["damage", "extra_damage"] as const)("an attack-gated Resistance does not fold for the %s atom outside an attack", (op) => {
      const r = interpretEffect([{ op, amount: 3, dtype: "kinetic", target: "target" }], ctx({ state: arena(mech("A"), attackResB()), self: "A", target: "B", dice: [], extra: { overlay: ATTACK_ONLY_OVERLAY } }));
      expect(r.steps[0]).toMatchObject({ resisted: false, final: 3 });
    });

    test("a zero/negative resolved amount is a no-op — no witness, no hp_delta", () => {
      const r = interpretEffect([{ op: "damage", amount: 0, dtype: "kinetic", target: "target" }], ctx({ state: arena(mech("A"), mech("B")), self: "A", target: "B", dice: [] }));
      expect(r.steps).toEqual([]);
    });
  });

  // ── RAW's BONUS DAMAGE halving (Core p.67's sidebar, restated in the p.78 COMBAT
  // TERMINOLOGY glossary): "if an attack that targets more than one character deals bonus
  // damage, the bonus damage is halved." Two independent conditions, both required — the atom
  // opted in with `bonusDamage: true` (it IS the printed defined term, not an effect's own
  // damage) and the firing resolution is an area attack (`ctx.areaAttack`). The truth table
  // below is the whole rule; `resolve.aoe.test.ts` proves the same thing end-to-end through a
  // real Blast fan-out.
  //
  // NOTE what is deliberately NOT asserted: `DamageStep.dice`/`bonus`. Halving lands in
  // `preMitigation`/`final` and the raw draws stay recorded, exactly as the `half: true` branch
  // already behaves — the step is the record of what the authority actually rolled.
  describe("extra_damage — RAW bonus-damage halving in area mode", () => {
    const arenaAB = (): EncounterState => arena(mech("A"), mech("B"));

    test("flagged bonusDamage + an area attack → halved, rounded UP (Lancer golden rule II)", () => {
      // 5 → ceil(5/2) = 3. Odd on purpose: rounding down would give 2.
      const r = interpretEffect(
        [{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target", bonusDamage: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [], extra: { areaAttack: true } }),
      );
      expect(r.steps).toEqual([
        // `bonus: 5` is the RAW flat addend the atom authored — the record of the un-halved
        // input. Only `preMitigation`/`final` carry the halving.
        { op: "damage", dtype: "explosive", dice: [], bonus: 5, preMitigation: 3, ap: false, armor: 0, resisted: false, final: 3, crit: false, target: "B" },
        { op: "hp_delta", target: "B", delta: -3 },
      ]);
    });

    test("flagged bonusDamage on a SINGLE-target attack → NOT halved", () => {
      const r = interpretEffect(
        [{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target", bonusDamage: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [] }),
      );
      expect(r.steps[0]).toMatchObject({ op: "damage", preMitigation: 5, final: 5 });
    });

    test("an UNFLAGGED extra_damage in area mode → NOT halved (the control that proves the flag is load-bearing)", () => {
      // Same atom, same context, flag removed. This is the case that protects every
      // `extra_damage` that is an effect's OWN damage rather than RAW's bonus damage — HEX
      // Charges' save-or-suffer 1d6, Walking Armory's Shock splash, a turret's own attack.
      const r = interpretEffect(
        [{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target" }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [], extra: { areaAttack: true } }),
      );
      expect(r.steps[0]).toMatchObject({ op: "damage", preMitigation: 5, final: 5 });
    });

    test("the ROLLED total is what halves, and the raw draws stay recorded in `dice`", () => {
      // 1d6 scripted to 5, no flat addend → raw 5 → ceil(5/2) = 3, with `dice: [5]` intact.
      const r = interpretEffect(
        [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "energy", target: "target", bonusDamage: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [5], extra: { areaAttack: true } }),
      );
      expect(r.steps[0]).toMatchObject({ op: "damage", dtype: "energy", dice: [5], bonus: 0, preMitigation: 3, final: 3 });
    });

    test("ORDER pin: `half` (the save branch) applies FIRST, then the area halving — two sequential ceils", () => {
      // The two rules are unrelated — `half: true` is a save outcome (HEX Charges' "half on a
      // successful save"), the area halving is an attack-shape rule — and no shipped atom
      // carries both today, so the composition is pinned here rather than left to be
      // re-derived. 9 → ceil(9/2) = 5 → ceil(5/2) = 3.
      //
      // The two sequential ceils happen to equal a single `ceil(raw / 4)` for every integer, so
      // this asserts that BOTH rules applied — not that one particular evaluation order is
      // observable in the output.
      const r = interpretEffect(
        [{ op: "extra_damage", amount: 9, dtype: "explosive", target: "target", half: true, bonusDamage: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [], extra: { areaAttack: true } }),
      );
      expect(r.steps[0]).toMatchObject({ op: "damage", bonus: 9, preMitigation: 3, final: 3 });
      // …and each rule alone gives 5, so the 3 above can only come from applying both.
      const saveOnly = interpretEffect(
        [{ op: "extra_damage", amount: 9, dtype: "explosive", target: "target", half: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [], extra: { areaAttack: true } }),
      );
      expect(saveOnly.steps[0]).toMatchObject({ final: 5 });
      const areaOnly = interpretEffect(
        [{ op: "extra_damage", amount: 9, dtype: "explosive", target: "target", bonusDamage: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [], extra: { areaAttack: true } }),
      );
      expect(areaOnly.steps[0]).toMatchObject({ final: 5 });
    });

    test("halving to zero is a no-op, not a 0-damage step", () => {
      // 1 → ceil(1/2) = 1, so reach zero the only way this atom can: nothing to halve.
      const r = interpretEffect(
        [{ op: "extra_damage", amount: 0, dtype: "kinetic", target: "target", bonusDamage: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [], extra: { areaAttack: true } }),
      );
      expect(r.steps).toEqual([]);
    });
  });

  // ── RAW's CRITICAL HIT doubling (Core p.64): "On a critical hit, all damage dice are rolled
  // twice (including bonus damage) and the highest result from each source of damage is used."
  // A rider IS its own source, so a dice-bearing `extra_damage` draws `2n` and keeps the highest
  // `n` — the SAME `rollDamage({crit:true})` call the weapon path makes, never a re-implementation.
  //
  // The gate is `ctx.event.crit === true` AND the resolved attacker's `Combatant.kind !== "npc"`
  // — Core p.281 carves NPCs out of the doubling mechanic ("If an NPC performs a critical hit, it
  // usually adds damage or has a different effect, instead of rolling damage twice and choosing
  // the higher"). `decisions/0172` is the full ruling, including why the gate is NOT `base.noCrits`
  // (undefined for exactly the Veteran/Ultra case that makes this reachable) and NOT `allegiance`
  // (a GM-run mech is `allegiance:"npc"` and crits normally).
  describe("extra_damage — RAW crit doubling of a rider's own dice (Core p.64, `decisions/0172`)", () => {
    const arenaAB = (): EncounterState => arena(mech("A"), mech("B"));
    /** An NPC-kind attacker — the D2 gate's discriminator is `kind`, never `allegiance`/`noCrits`. */
    const npcAttacker = (id: string): Combatant => ({ ...mech(id, { allegiance: "npc" }), kind: "npc" });
    /** The resolved-phase attack event a hit/crit trigger fire threads onto the `EffectContext`. */
    const critEvent = (crit: boolean): AttackEvent => ({ family: "attack", phase: "resolved", hit: true, crit });

    test("a MECH attacker's crit doubles a dice rider: 1d6 draws TWO dice and keeps the higher", () => {
      // Scripted (2, 6): a doubled roll keeps 6; an undoubled one would draw only the 2.
      const r = interpretEffect(
        [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", target: "target", bonusDamage: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [2, 6], extra: { event: critEvent(true) } }),
      );
      // `dice` records the KEPT draws only, exactly as the weapon path does (`resolve/damage.ts`).
      expect(r.steps[0]).toMatchObject({ op: "damage", dtype: "kinetic", dice: [6], preMitigation: 6, final: 6, crit: true });
    });

    test("a NON-crit hit does not double — the same atom, the same stream, one die drawn", () => {
      const r = interpretEffect(
        [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", target: "target", bonusDamage: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [2, 6], extra: { event: critEvent(false) } }),
      );
      expect(r.steps[0]).toMatchObject({ op: "damage", dice: [2], preMitigation: 2, final: 2, crit: false });
    });

    // ── DO NOT DELETE THIS AS REDUNDANT. ────────────────────────────────────────────────
    // It is the regression guard against "simplifying" the doubling gate to
    // `atom.bonusDamage`. p.64 doubles ALL damage dice from EACH source; the parenthetical
    // "(including bonus damage)" ADDS to the set, it does not restrict the set to it, and
    // `ExtraDamageAtom.bonusDamage` means something narrower on purpose (the entry's RAW prints
    // the defined term). Across today's shipped corpus the set that doubles happens to equal the
    // `bonusDamage`-flagged set — BY ACCIDENT, because the one counterexample (`Weakness Analyzer
    // Primed`, an unflagged crit-only dice rider) is excluded by ATTACKER KIND, not by the flag.
    // So a `bonusDamage` gate passes every other test in the repo and silently breaks the first
    // unflagged mech rider that ships. This is the only assertion that sees the difference.
    // `decisions/0172` "Why the flag is not the gate".
    test("an UNFLAGGED dice rider ALSO doubles — the doubling is NOT gated on `bonusDamage` (D1)", () => {
      const r = interpretEffect(
        [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", target: "target" }], // no bonusDamage
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [2, 6], extra: { event: critEvent(true) } }),
      );
      expect(r.steps[0]).toMatchObject({ op: "damage", dice: [6], preMitigation: 6, final: 6, crit: true });
    });

    test("a flat `amount` rider is untouched on a crit — p.64 doubles DICE, and a flat extra has none (D5)", () => {
      const r = interpretEffect(
        [{ op: "extra_damage", amount: 5, dtype: "explosive", target: "target", bonusDamage: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [], extra: { event: critEvent(true) } }),
      );
      // No draw at all (an empty scripted stream would throw if one were attempted), and the
      // magnitude is the authored 5 — but the step still records that the firing WAS a crit.
      expect(r.steps[0]).toMatchObject({ op: "damage", dice: [], bonus: 5, preMitigation: 5, final: 5, crit: true });
    });

    test("double × `half`: the doubling is on the ROLL, `half` is arithmetic on the total (D4's forced order)", () => {
      // Draws (1, 5) → keep 5 → ceil(5/2) = 3. Undoubled it would keep 1 → ceil(1/2) = 1.
      const r = interpretEffect(
        [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "energy", target: "target", half: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [1, 5], extra: { event: critEvent(true) } }),
      );
      expect(r.steps[0]).toMatchObject({ op: "damage", dice: [5], preMitigation: 3, final: 3, crit: true });
    });

    test("double × the area bonus-damage halve: roll doubled, THEN halved (D4)", () => {
      // Draws (1, 5) → keep 5 → the p.67 area halving → ceil(5/2) = 3.
      const r = interpretEffect(
        [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", target: "target", bonusDamage: true }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [1, 5], extra: { event: critEvent(true), areaAttack: true } }),
      );
      expect(r.steps[0]).toMatchObject({ op: "damage", dice: [5], preMitigation: 3, final: 3, crit: true });
    });

    // The D2 gate's witness at THIS seam — the arithmetic proof that an NPC-kind attacker's crit
    // draws ONE die. (The architecturally-real witness, on a genuine `spawnNpc` Veteran whose
    // `noCrits` is cleared, is a separate case; this one pins the interpreter's own branch.)
    test("an NPC-KIND attacker's crit does NOT double — Core p.281's carve-out (D2)", () => {
      const state = arena(npcAttacker("N"), mech("B"));
      const r = interpretEffect(
        [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", target: "target" }],
        ctx({ state, self: "N", target: "B", dice: [2, 6], extra: { event: critEvent(true) } }),
      );
      // One draw, the 2 — the 6 is never reached. The step records `crit: false` because no
      // doubling happened: `DamageStep.crit` means "double-rolled, higher half kept".
      expect(r.steps[0]).toMatchObject({ op: "damage", dice: [2], preMitigation: 2, final: 2, crit: false });
    });

    test("the SAME atom and stream on a MECH attacker doubles — the control that proves `kind` is what discriminates", () => {
      const r = interpretEffect(
        [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", target: "target" }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [2, 6], extra: { event: critEvent(true) } }),
      );
      expect(r.steps[0]).toMatchObject({ dice: [6], final: 6, crit: true });
    });

    test("a GM-run MECH (`allegiance: \"npc\"`) still doubles — the gate is `kind`, never `allegiance` (D3)", () => {
      const state = arena(mech("A", { allegiance: "npc" }), mech("B"));
      const r = interpretEffect(
        [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", target: "target" }],
        ctx({ state, self: "A", target: "B", dice: [2, 6], extra: { event: critEvent(true) } }),
      );
      expect(r.steps[0]).toMatchObject({ dice: [6], final: 6, crit: true });
    });

    test("no attack event in scope (a lifecycle/action firing) never doubles", () => {
      const r = interpretEffect(
        [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", target: "target" }],
        ctx({ state: arenaAB(), self: "A", target: "B", dice: [2, 6] }), // no `event`
      );
      expect(r.steps[0]).toMatchObject({ dice: [2], final: 2, crit: false });
    });
  });

  // ── `stat_scaled_magnitude` (ms_type_i_flight_system's "Size +1 Heat") ──────────────
  describe("add_heat with a stat-scaled magnitude", () => {
    test("a plain bound number still works unchanged (the pre-P2 common case)", () => {
      const r = interpretEffect([{ op: "add_heat", amount: 2, target: "self" }], ctx({ state: arena(mech("A")), self: "A", target: "A", dice: [] }));
      expect(r.steps).toEqual([{ op: "heat_delta", target: "A", delta: 2 }]);
    });

    test("a StatScaledAmount reads the acting combatant's OWN frozen Size at interpret time — Size 2 + 1 = 3 heat", () => {
      const a = mech("A", { size: 2 });
      const r = interpretEffect(
        [{ op: "add_heat", amount: { stat: "size", add: 1 }, target: "self" }],
        ctx({ state: arena(a), self: "A", target: "A", dice: [] }),
      );
      expect(r.steps).toEqual([{ op: "heat_delta", target: "A", delta: 3 }]);
    });

    test("a StatScaledAmount varies PER WIELDER — a Size 1 frame takes 2 heat, a Size 3 frame takes 4, off the SAME authored entry", () => {
      const atoms: EffectAtom[] = [{ op: "add_heat", amount: { stat: "size", add: 1 }, target: "self" }];
      const size1 = mech("A", { size: 1 });
      const size3 = mech("B", { size: 3 });
      const r1 = interpretEffect(atoms, ctx({ state: arena(size1), self: "A", target: "A", dice: [] }));
      const r2 = interpretEffect(atoms, ctx({ state: arena(size3), self: "B", target: "B", dice: [] }));
      expect(r1.steps).toEqual([{ op: "heat_delta", target: "A", delta: 2 }]);
      expect(r2.steps).toEqual([{ op: "heat_delta", target: "B", delta: 4 }]);
    });

    test("`who` defaults to self; `mult` scales the stat read before `add`", () => {
      const a = mech("A", { size: 2 });
      const r = interpretEffect(
        [{ op: "add_heat", amount: { stat: "size", mult: 2, add: -1 }, target: "self" }], // 2*2 - 1 = 3
        ctx({ state: arena(a), self: "A", target: "A", dice: [] }),
      );
      expect(r.steps).toEqual([{ op: "heat_delta", target: "A", delta: 3 }]);
    });

    test("`stat: \"maxHp\"` reads the referenced combatant's own frozen maxHp (dsl-vocabulary-convergence Phase 1's widening, off `add_heat` directly)", () => {
      const a = mech("A", { maxHp: 14, maxHeat: 20 }); // maxHeat raised so the heat delta isn't clamped below the read amount
      const r = interpretEffect(
        [{ op: "add_heat", amount: { stat: "maxHp", who: "self", mult: 0.5 }, target: "self" }],
        ctx({ state: arena(a), self: "A", target: "A", dice: [] }),
      );
      expect(r.steps).toEqual([{ op: "heat_delta", target: "A", delta: 7 }]); // ceil(14 * 0.5) = 7
    });

    test("a fractional stat-scaled result rounds UP (Golden Rule II), not to nearest", () => {
      const a = mech("A", { size: 3 }); // 3 * 0.34 = 1.02 → ceil 2 (nearest-rounding would give 1)
      const r = interpretEffect(
        [{ op: "add_heat", amount: { stat: "size", mult: 0.34 }, target: "self" }],
        ctx({ state: arena(a), self: "A", target: "A", dice: [] }),
      );
      expect(r.steps).toEqual([{ op: "heat_delta", target: "A", delta: 2 }]);
    });
  });

  // ── `heal` with a `MagnitudeValue` amount (pg_patch's stat-relative heal) ────────────
  describe("heal", () => {
    test("a plain bound number heal (no stat-scaling) works unchanged", () => {
      const b = mech("B");
      b.current = { ...b.current, hp: 4 };
      const r = interpretEffect(
        [{ op: "heal", amount: 3, target: "target" }],
        ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }),
      );
      expect(r.steps).toEqual([{ op: "hp_delta", target: "B", delta: 3 }]);
    });

    test("heals ceil(maxHp * mult), added to current HP, against maxHp 10 (pg_patch's half-max-HP shape)", () => {
      const b = mech("B"); // maxHp 10
      b.current = { ...b.current, hp: 4 };
      const r = interpretEffect(
        [{ op: "heal", amount: { stat: "maxHp", who: "target", mult: 0.5 }, target: "target" }],
        ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }),
      );
      // ceil(10 * 0.5) = 5, 4 + 5 = 9 (within [0, 10])
      expect(r.steps).toEqual([{ op: "hp_delta", target: "B", delta: 5 }]);
    });

    test("heals ceil(maxHp * mult) against a DIFFERENT maxHp (21, rounding exercised)", () => {
      const b = mech("B", { maxHp: 21 });
      b.current = { ...b.current, hp: 0 };
      const r = interpretEffect(
        [{ op: "heal", amount: { stat: "maxHp", who: "target", mult: 0.5 }, target: "target" }],
        ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }),
      );
      // ceil(21 * 0.5) = ceil(10.5) = 11, 0 + 11 = 11 (within [0, 21])
      expect(r.steps).toEqual([{ op: "hp_delta", target: "B", delta: 11 }]);
    });

    test("clamps the heal at max HP — a partial overshoot is capped, not overfilled", () => {
      const b = mech("B"); // maxHp 10
      b.current = { ...b.current, hp: 8 };
      const r = interpretEffect(
        [{ op: "heal", amount: { stat: "maxHp", who: "target", mult: 0.5 }, target: "target" }],
        ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }),
      );
      // ceil(10 * 0.5) = 5, 8 + 5 = 13 → clamped to 10 → effective delta 2
      expect(r.steps).toEqual([{ op: "hp_delta", target: "B", delta: 2 }]);
    });

    test("a target already at full HP is a correct no-op (no hp_delta emitted)", () => {
      const b = mech("B"); // maxHp 10, current.hp 10 (full, from the mech() helper default)
      const r = interpretEffect(
        [{ op: "heal", amount: { stat: "maxHp", who: "target", mult: 0.5 }, target: "target" }],
        ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }),
      );
      expect(r.steps).toEqual([]);
    });
  });

  // ── flight: a granted-status walk ────────────────────────────────────────────────────
  // A co-effect distinct from Prone-immunity (`immunity.test.ts`'s `statusBlockedByImmunity`
  // suite — the OTHER thing that lives at this same status_add emission point): landing a
  // can't-move status on a `Flying` carrier grounds it in the SAME steps list, not a block.
  test("add_status Immobilized onto a Flying target ALSO emits a status_remove Flying (fall-trigger 2)", () => {
    const b = mech("B");
    b.statuses = [{ name: "Flying", expiry: { kind: "until_removed" } }];
    const r = interpretEffect(
      [{ op: "add_status", status: "Immobilized", target: "target" }],
      ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }),
    );
    expect(r.steps).toEqual([
      { op: "status_add", target: "B", status: "Immobilized", source: "A" },
      { op: "status_remove", target: "B", status: "Flying", expiry: { kind: "until_removed" } },
    ]);
  });

  test("add_status Stunned onto a Flying target ALSO grounds it, carrying the Flying instance's facets for a byte-identical undo", () => {
    const b = mech("B");
    b.statuses = [{ name: "Flying", expiry: { kind: "turn", edge: "end", who: "target" }, source: "C" }];
    const r = interpretEffect(
      [{ op: "add_status", status: "Stunned", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
      ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }),
    );
    expect(r.steps).toEqual([
      { op: "status_add", target: "B", status: "Stunned", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
      { op: "status_remove", target: "B", status: "Flying", expiry: { kind: "turn", edge: "end", who: "target" }, source: "C" },
    ]);
  });

  test("add_status onto a NON-Flying target never emits the Flying co-effect", () => {
    const r = interpretEffect(
      [{ op: "add_status", status: "Immobilized", target: "target" }],
      ctx({ state: arena(mech("A"), mech("B")), self: "A", target: "B", dice: [] }),
    );
    expect(r.steps).toEqual([{ op: "status_add", target: "B", status: "Immobilized", source: "A" }]);
  });

  test("regression control: a status that does NOT bar voluntary movement (e.g. Impaired) never grounds a Flying carrier here", () => {
    // NOT Prone — Prone is Flying-IMMUNE (`statusBlockedByImmunity`) and would be
    // blocked at emission before it ever reached this co-effect, conflating the two
    // mechanisms. Impaired isn't move-barring and isn't in Flying's immunity scope, so it's
    // the clean control for "an unrelated status added to a Flying carrier doesn't ground it."
    const b = mech("B");
    b.statuses = [{ name: "Flying", expiry: { kind: "until_removed" } }];
    const r = interpretEffect(
      [{ op: "add_status", status: "Impaired", target: "target" }],
      ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }),
    );
    expect(r.steps).toEqual([{ op: "status_add", target: "B", status: "Impaired", source: "A" }]);
  });
});

// ── remove_status_from_source ─────────────────────────────────────────────────────────
// the source-scoped CROSS-TARGET sibling of `remove_status`: scan every combatant for a
// status named X whose `source` is the acting combatant, removing each match.

describe("interpret remove_status_from_source", () => {
  test("clears the matching instance off every combatant it lives on (cross-target)", () => {
    // A carried its own mark from a PRIOR cast (source=A) on B; recasting from A now
    // should clear that stale instance on B, wherever it lives — the "single-slot
    // replace across DIFFERENT targets" case (`t_heavy_gunner:1` Covering Fire).
    const b = mech("B");
    b.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" }];
    const c = mech("C");
    c.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" }];
    const s = arena(mech("A"), b, c);
    const r = interpretEffect(
      [{ op: "remove_status_from_source", status: "Covering Fire Mark" }],
      ctx({ state: s, self: "A", target: "A", dice: [] }),
    );
    // Both B and C carried an instance sourced from A — both clear, each carrying its
    // own live instance's facets (mirrors `shutdown.ts`'s tech-caused multi-removal).
    expect(r.steps).toEqual([
      { op: "status_remove", target: "B", status: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" },
      { op: "status_remove", target: "C", status: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" },
    ]);
  });

  test("source-mismatch control: an instance sourced from a DIFFERENT combatant never clears", () => {
    const b = mech("B");
    b.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "Z" }]; // a different caster
    const s = arena(mech("A"), b);
    const r = interpretEffect(
      [{ op: "remove_status_from_source", status: "Covering Fire Mark" }],
      ctx({ state: s, self: "A", target: "A", dice: [] }),
    );
    expect(r.steps).toEqual([]);
  });

  test("same-target-still-works control: the resolution's own target's matching instance also clears (not just OTHER combatants)", () => {
    const b = mech("B");
    b.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" }];
    const s = arena(mech("A"), b);
    const r = interpretEffect(
      [{ op: "remove_status_from_source", status: "Covering Fire Mark" }],
      ctx({ state: s, self: "A", target: "B", dice: [] }),
    );
    expect(r.steps).toEqual([{ op: "status_remove", target: "B", status: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" }]);
  });

  test("a differently-named status with a matching source is untouched (scoped by name AND source, not source alone)", () => {
    const b = mech("B");
    b.statuses = [{ name: "Impaired", expiry: { kind: "until_removed" }, source: "A" }];
    const s = arena(mech("A"), b);
    const r = interpretEffect(
      [{ op: "remove_status_from_source", status: "Covering Fire Mark" }],
      ctx({ state: s, self: "A", target: "A", dice: [] }),
    );
    expect(r.steps).toEqual([]);
  });

  test("a source-less (GM-applied) instance never matches, even with the right name", () => {
    const b = mech("B");
    b.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" } }]; // no `source` stamped
    const s = arena(mech("A"), b);
    const r = interpretEffect(
      [{ op: "remove_status_from_source", status: "Covering Fire Mark" }],
      ctx({ state: s, self: "A", target: "A", dice: [] }),
    );
    expect(r.steps).toEqual([]);
  });

  test("no acting combatant (`self` unresolved) is an honest no-op, never a crash", () => {
    const b = mech("B");
    b.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" }];
    const s = arena(mech("A"), b);
    const c: EffectContext = { state: s, actors: {}, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "remove_status_from_source", status: "Covering Fire Mark" }], c);
    expect(r.steps).toEqual([]);
  });
});

// ── has_status source:carrier predicate ──────────────────────────────────────────────────
// "does actor X carry status N whose source is me" — `carrierSource` is the firing clause's
// own carrying-instance's source, threaded onto the (Effect/Predicate)Context.

describe("has_status source:carrier predicate — reads StatusInstance.source against ctx.carrierSource", () => {
  function pctx(state: EncounterState, extra: Partial<PredicateContext> = {}): PredicateContext {
    return { state, actors: { self: "A", target: "B", attacker: "A" }, ...extra };
  }

  test("match: the referenced combatant carries the named status sourced from ctx.carrierSource", () => {
    const b = mech("B");
    b.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" }];
    const s = arena(mech("A"), b);
    const p = pctx(s, { carrierSource: "A" });
    expect(evaluatePredicate({ op: "has_status", who: "target", status: "Covering Fire Mark", source: "carrier" }, p)).toBe(true);
  });

  test("non-match: the carried instance's source differs from ctx.carrierSource", () => {
    const b = mech("B");
    b.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "Z" }];
    const s = arena(mech("A"), b);
    const p = pctx(s, { carrierSource: "A" });
    expect(evaluatePredicate({ op: "has_status", who: "target", status: "Covering Fire Mark", source: "carrier" }, p)).toBe(false);
  });

  test("absent-source: a GM-applied instance with no `source` stamped never matches", () => {
    const b = mech("B");
    b.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" } }]; // no source
    const s = arena(mech("A"), b);
    const p = pctx(s, { carrierSource: "A" });
    expect(evaluatePredicate({ op: "has_status", who: "target", status: "Covering Fire Mark", source: "carrier" }, p)).toBe(false);
  });

  test("absent ctx.carrierSource (no caller has threaded it yet) reads false, never a stray match", () => {
    const b = mech("B");
    b.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" }];
    const s = arena(mech("A"), b);
    const p = pctx(s); // no carrierSource set
    expect(evaluatePredicate({ op: "has_status", who: "target", status: "Covering Fire Mark", source: "carrier" }, p)).toBe(false);
  });

  test("cross-combatant: reads a THIRD combatant's statuses too, not just self/target", () => {
    const b = mech("B");
    const c = mech("C");
    c.statuses = [{ name: "Covering Fire Mark", expiry: { kind: "until_removed" }, source: "A" }];
    const s = arena(mech("A"), b, c);
    const p = { state: s, actors: { self: "A", target: "B", attacker: "A" }, carrierSource: "A" };
    expect(evaluatePredicate({ op: "has_status", who: "C", status: "Covering Fire Mark", source: "carrier" }, p)).toBe(true);
    // B (the bound `target`) carries no such instance — the SAME carrierSource doesn't
    // spuriously match a combatant that never carried the status at all.
    expect(evaluatePredicate({ op: "has_status", who: "target", status: "Covering Fire Mark", source: "carrier" }, p)).toBe(false);
  });
});

// ── has_status source:{actor} predicate (npc-features-fielded-roster Phase 16.2) ─────────
// "does `who` carry status N whose source is the combatant a BOUND actor ref names" — no
// `carrierSource` threading, so it reads the same inside the attack modifier fold.

describe("has_status source:{actor} predicate — reads StatusInstance.source against a bound actor ref", () => {
  const MARK = "Sniper's Mark";
  function marked(source: string | undefined) {
    const b = mech("B");
    b.statuses = [{ name: MARK, expiry: { kind: "until_removed" }, ...(source !== undefined ? { source } : {}) }];
    return arena(mech("A"), b, mech("Z"));
  }
  const ctxOf = (state: EncounterState, actors: PredicateContext["actors"]): PredicateContext => ({ state, actors });

  test("match: the target carries the mark and its source is the bound attacker", () => {
    const p = ctxOf(marked("A"), { self: "A", target: "B", attacker: "A" });
    expect(evaluatePredicate({ op: "has_status", who: "target", status: MARK, source: { actor: "attacker" } }, p)).toBe(true);
  });

  test("non-match: the mark was planted by a different combatant (a rival Sniper)", () => {
    const p = ctxOf(marked("Z"), { self: "A", target: "B", attacker: "A" });
    expect(evaluatePredicate({ op: "has_status", who: "target", status: MARK, source: { actor: "attacker" } }, p)).toBe(false);
    // ...but the same instance DOES match when the rival is the bound attacker.
    const q = ctxOf(marked("Z"), { self: "Z", target: "B", attacker: "Z" });
    expect(evaluatePredicate({ op: "has_status", who: "target", status: MARK, source: { actor: "attacker" } }, q)).toBe(true);
  });

  test("a GM-applied, source-less instance never matches", () => {
    const p = ctxOf(marked(undefined), { self: "A", target: "B", attacker: "A" });
    expect(evaluatePredicate({ op: "has_status", who: "target", status: MARK, source: { actor: "attacker" } }, p)).toBe(false);
  });

  test("an unbound `source` ref reads false, never a match against undefined", () => {
    const p = ctxOf(marked(undefined), { self: "A", target: "B" }); // no `attacker` bound
    expect(evaluatePredicate({ op: "has_status", who: "target", status: MARK, source: { actor: "attacker" } }, p)).toBe(false);
  });

  test("the reverse direction: `who: attacker` carrying a status sourced from the bound target (Crush Targeting's shape)", () => {
    const a = mech("A");
    a.statuses = [{ name: "Crush Targeting Target", expiry: { kind: "until_removed" }, source: "B" }];
    const state = arena(a, mech("B"), mech("Z"));
    const atGoliath = ctxOf(state, { self: "A", target: "B", attacker: "A" });
    const atOther = ctxOf(state, { self: "A", target: "Z", attacker: "A" });
    const pred = { op: "has_status", who: "attacker", status: "Crush Targeting Target", source: { actor: "target" } } as const;
    expect(evaluatePredicate(pred, atGoliath)).toBe(true);
    expect(evaluatePredicate(pred, atOther)).toBe(false);
  });
});

// ── force_save (control flow → save record + branch grounded steps) ──────────────

describe("interpret force_save", () => {
  test("a FAILED save emits the save record + the on_fail branch's grounded steps", () => {
    // save DC 11, target save bonus 0, d20=8 → total 8 < 11 → fail → add Impaired.
    const b = mech("B");
    const atom: EffectAtom = {
      op: "force_save",
      stat: "hull",
      dc: 11,
      actor: "target",
      on_fail: [{ op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
    };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [8] }));
    expect(r.steps).toEqual([
      { op: "save", actor: "B", against: "hull", d20: 8, accuracy: 0, bonus: 0, total: 8, dc: 11, result: "fail" },
      { op: "status_add", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);
  });

  test("a PASSED save emits only the save record (no branch)", () => {
    const b = mech("B");
    const atom: EffectAtom = {
      op: "force_save",
      stat: "hull",
      dc: 11,
      actor: "target",
      on_fail: [{ op: "add_status", status: "Impaired", target: "target" }],
    };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [15] }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 15, accuracy: 0, bonus: 0, total: 15, dc: 11, result: "pass" }]);
  });

  test("the force_save atom itself never appears in the output (it is control flow)", () => {
    const r = interpretEffect([{ op: "force_save", stat: "hull", dc: 5, actor: "target", on_fail: [] }], ctx({ state: arena(mech("A"), mech("B")), self: "A", target: "B", dice: [1] }));
    expect(r.steps.map((s) => s.op)).not.toContain("force_save");
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 1, accuracy: 0, bonus: 0, total: 1, dc: 5, result: "fail" }]);
  });

  // `decisions/0163` Decision 2: a `save_ends` status born from a forced save carries the
  // AXIS of the save that caused it ("this save", `:8104`/`:8366`), so the eventual re-save
  // rolls the same HASE stat rather than landing on the D5 axis-less `+0` floor.
  test("a bare `until: { kind: 'save_ends' }` on the on_fail branch is stamped with the force_save's own stat", () => {
    const b = mech("B");
    const atom: EffectAtom = {
      op: "force_save",
      stat: "hull",
      dc: 11,
      actor: "target",
      on_fail: [{ op: "add_status", status: "Impaled", until: { kind: "save_ends" }, target: "target" }],
    };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [8] }));
    expect(r.steps).toEqual([
      { op: "save", actor: "B", against: "hull", d20: 8, accuracy: 0, bonus: 0, total: 8, dc: 11, result: "fail" },
      { op: "status_add", target: "B", status: "Impaled", expiry: { kind: "save_ends", stat: "hull" }, source: "A" },
    ]);
  });

  test("an authored `until: { kind: 'save_ends', stat: '...' }` that already names an axis is left alone (a deliberate override, not overwritten with the force_save's own stat)", () => {
    const b = mech("B");
    const atom: EffectAtom = {
      op: "force_save",
      stat: "hull",
      dc: 11,
      actor: "target",
      on_fail: [{ op: "add_status", status: "Impaled", until: { kind: "save_ends", stat: "agility" }, target: "target" }],
    };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [8] }));
    const added = r.steps.find((s) => s.op === "status_add");
    expect(added?.expiry).toEqual({ kind: "save_ends", stat: "agility" });
  });

  test("a `save_ends` status landed by the PASS branch is stamped too (not fail-only)", () => {
    const b = mech("B");
    const atom: EffectAtom = {
      op: "force_save",
      stat: "systems",
      dc: 11,
      actor: "target",
      on_fail: [],
      on_pass: [{ op: "add_status", status: "Marked", until: { kind: "save_ends" }, target: "target" }],
    };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [15] }));
    const added = r.steps.find((s) => s.op === "status_add");
    expect(added?.expiry).toEqual({ kind: "save_ends", stat: "systems" });
  });

  // The FULL lifecycle, not just the stamp: a forced save's stamped axis has to survive
  // `applyResolved`'s persistence and still be there when `resolveSaveEnds` reads it at the
  // carrier's next turn start. `stampSaveEndsAxis`'s own tests above prove the STEP is
  // stamped; `saves.ts`'s tests prove `resolveSaveEnds` reads a pre-built fixture's
  // `expiry.stat` correctly — neither proves the axis actually rides through a real
  // `status_add` -> state write -> re-save round trip. This one does.
  test("the stamped axis survives status_add -> applyResolved persistence -> a later resolveSaveEnds re-save", () => {
    const b = mech("B", { hull: 3 });
    const atom: EffectAtom = {
      op: "force_save",
      stat: "hull",
      dc: 11,
      actor: "target",
      on_fail: [{ op: "add_status", status: "Impaled", until: { kind: "save_ends" }, target: "target" }],
    };
    // d20 3 + bonus 0 (mech's forced-save bonus reads the ATOM's own actor fold, unrelated
    // to B's hull axis here) = 3 < DC 11 -> fail -> Impaled applied, stamped with "hull".
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [3] }));
    const added = r.steps.find((s) => s.op === "status_add");
    expect(added?.expiry).toEqual({ kind: "save_ends", stat: "hull" });

    // Persist: apply the produced steps the same way the room does.
    const applied = applyResolved(arena(mech("A"), b), r.steps);
    const persisted = applied.combatants.B!.statuses.find((s) => s.name === "Impaled");
    expect(persisted?.expiry).toEqual({ kind: "save_ends", stat: "hull" });

    // Re-save on the PERSISTED state: d20 7 + B's real hull bonus 3 = 10 >= SAVE_ENDS_DC 10
    // -> pass. The same die under the D5 axis-less `+0` fallback would total 7 and fail —
    // this is the discriminating case that proves the axis, not just a bare pass, rode
    // through the write.
    const resave = resolveSaveEnds({ state: applied, combatantId: "B", dice: scriptedDiceSource([7]) })!;
    const save = resave.steps.find((s) => s.op === "save")!;
    expect(save).toMatchObject({ op: "save", against: "hull", d20: 7, bonus: 3, total: 10, dc: SAVE_ENDS_DC, result: "pass" });
    expect(resave.steps.some((s) => s.op === "status_remove")).toBe(true);
  });

  // Objects/deployables aren't
  // characters and never save. A `force_save` whose resolved actor is a non-actor
  // kind-rejects as a clean no-op — no `save` step, no branch, no dice drawn — with
  // an advisory warning, rather than faking a save bonus.
  test("force_save against an object/deployable target is a clean no-op (no save step, no branch, no dice drawn)", () => {
    const wall: Combatant = {
      id: "B",
      kind: "object",
      name: "Wall",
      base: { allegiance: "npc", maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, maxStructure: undefined, maxStress: undefined },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const atom: EffectAtom = {
      op: "force_save",
      stat: "hull",
      dc: 5,
      actor: "target",
      on_fail: [{ op: "add_status", status: "Impaired", target: "target" }],
    };
    // dice: [] — an object never draws a save die; if the gate were missing this would
    // throw "scriptedDiceSource: exhausted" instead of cleanly no-op'ing.
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), wall), self: "A", target: "B", dice: [] }));
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("don't save"))).toBe(true);
  });

  // A drone IS a character (rolls
  // +0 saves) — force_save must NOT kind-reject it the way it rejects an object.
  test("force_save against a drone target is NOT rejected — it's a character (D2) and rolls a real save", () => {
    const d: Combatant = {
      id: "B",
      kind: "drone",
      name: "Drone",
      base: { allegiance: "npc", maxHp: 5, armor: 0, evasion: 10, edef: 8, speed: 0, size: 0.5, maxStructure: undefined, maxStress: undefined },
      current: { hp: 5, heat: 0 },
      statuses: [],
    };
    const atom: EffectAtom = {
      op: "force_save",
      stat: "hull",
      dc: 5,
      actor: "target",
      on_fail: [{ op: "add_status", status: "Impaired", target: "target" }],
    };
    // dice: [8] — a real save is rolled: d20=8 + save 0 vs DC 5 → pass, only a `save` step.
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), d), self: "A", target: "B", dice: [8] }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 8, accuracy: 0, bonus: 0, total: 8, dc: 5, result: "pass" }]);
  });
});

// ── forced_save_declared fire + re-entrancy guard ──────────────────────────────────
// (Fires from INSIDE `interpretForceSave`, gathering the COMPELLING actor's (ctx.actors.self)
// status-/pilot-effect-borne handlers, mirroring `resolveLifecycleTrigger`'s
// carrier-only gather rather than on_hit's weapon-borne one.)

describe("interpret force_save — forced_save_declared fire + re-entrancy guard (LL0 DSL Primitives III, P1, decisions/0085)", () => {
  const FX_FORCED_SAVE_DECLARED: OverlayEntry = {
    id: "fx_test_forced_save_declared",
    effects: [
      { kind: "triggered", on: "save", match: { family: "save", phase: "declared" }, effect: [{ op: "add_status", status: "Bolster", target: "self" }] },
    ],
  };

  test("forced_save_declared fires at the moment a save is forced, reaching the COMPELLING actor's pilot-effect-borne handler, BEFORE the save roll", () => {
    const a = mech("A", { pilotEffectIds: [FX_FORCED_SAVE_DECLARED.id] });
    const b = mech("B");
    const overlay = { ...SEED_OVERLAY, [FX_FORCED_SAVE_DECLARED.id]: FX_FORCED_SAVE_DECLARED };
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 11, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(a, b), self: "A", target: "B", dice: [15], extra: { overlay } }));
    expect(r.steps).toEqual([
      { op: "status_add", target: "A", status: "Bolster", source: "A" },
      { op: "save", actor: "B", against: "hull", d20: 15, accuracy: 0, bonus: 0, total: 15, dc: 11, result: "pass" },
    ]);
  });

  test("an object/deployable target never fires forced_save_declared either — the kind-reject (objects don't save) happens BEFORE the fire", () => {
    const a = mech("A", { pilotEffectIds: [FX_FORCED_SAVE_DECLARED.id] });
    const wall: Combatant = {
      id: "B",
      kind: "object",
      name: "Wall",
      base: { allegiance: "npc", maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, maxStructure: undefined, maxStress: undefined },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const overlay = { ...SEED_OVERLAY, [FX_FORCED_SAVE_DECLARED.id]: FX_FORCED_SAVE_DECLARED };
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 5, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(a, wall), self: "A", target: "B", dice: [], extra: { overlay } }));
    expect(r.steps).toEqual([]);
  });

  test("re-entrancy guard: a forced_save_declared handler whose OWN effect forces a save does not infinitely recurse and does not re-fire the point", () => {
    // The handler's own effect: mark it fired (Bolster on self), THEN force a SECOND,
    // nested save on the same target — the exact "handler forces its own save" shape
    // the guard exists for.
    const FX_RECURSIVE: OverlayEntry = {
      id: "fx_test_recursive_forced_save",
      effects: [
        {
          kind: "triggered",
          on: "save",
          match: { family: "save", phase: "declared" },
          effect: [
            { op: "add_status", status: "Bolster", target: "self" },
            {
              op: "force_save",
              stat: "hull",
              actor: "target",
              dc: 5,
              on_fail: [{ op: "add_status", status: "Shredded", target: "target" }],
            },
          ],
        },
      ],
    };
    const a = mech("A", { pilotEffectIds: [FX_RECURSIVE.id] });
    const b = mech("B");
    const overlay = { ...SEED_OVERLAY, [FX_RECURSIVE.id]: FX_RECURSIVE };
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 11, actor: "target", on_fail: [] };
    // Draw order is NOT source order: `fireForcedSaveDeclared` runs BEFORE the outer's own
    // roll, so the handler's NESTED force_save (inside the fire) draws FIRST (d20=1, dc 5 →
    // fail → Shredded), and the OUTER force_save draws SECOND (d20=15, dc 11 → pass).
    const r = interpretEffect([atom], ctx({ state: arena(a, b), self: "A", target: "B", dice: [1, 15], extra: { overlay } }));

    // Bolster (the fire's own marker) landed EXACTLY ONCE — the nested force_save's own
    // attempt to re-fire the point was suppressed by the depth guard, not a second Bolster.
    expect(r.steps.filter((s) => s.op === "status_add" && s.status === "Bolster")).toHaveLength(1);
    // Both saves still resolved normally — the guard blocks the RE-FIRE, never the save itself.
    expect(r.steps.filter((s) => s.op === "save")).toHaveLength(2);
    // The nested save's own on_fail consequence still landed (proves the nested force_save
    // wasn't dropped, just its trigger re-fire).
    expect(r.steps.some((s) => s.op === "status_add" && s.status === "Shredded")).toBe(true);
  });

  test("an organically CASCADING force_save (on_fail chains a second force_save, no fired handler involved) also fires the point only ONCE — the guard is top-level-only, not handler-specific", () => {
    const a = mech("A", { pilotEffectIds: [FX_FORCED_SAVE_DECLARED.id] });
    const b = mech("B");
    const overlay = { ...SEED_OVERLAY, [FX_FORCED_SAVE_DECLARED.id]: FX_FORCED_SAVE_DECLARED };
    const atom: EffectAtom = {
      op: "force_save",
      stat: "hull",
      dc: 20,
      actor: "target",
      on_fail: [{ op: "force_save", stat: "agility", dc: 20, actor: "target", on_fail: [] }],
    };
    // Bolster fires first (top-level, before any roll). Outer d20=1 (fail, dc 20) chains
    // the cascading on_fail's own force_save, d20=1 (also fails dc 20, no further branch).
    const r = interpretEffect([atom], ctx({ state: arena(a, b), self: "A", target: "B", dice: [1, 1], extra: { overlay } }));
    expect(r.steps.filter((s) => s.op === "status_add" && s.status === "Bolster")).toHaveLength(1);
    expect(r.steps.filter((s) => s.op === "save")).toHaveLength(2);
  });
});

// ── force_save folds the actor's own carrier-self save/check modifiers ────────────
// (`interpretForceSave` folds `saveCheckBonus` through the SAME seam `saves.ts`/`contest.ts`
// use, so Impaired's Difficulty and Bolster's boon both reach a forced save.)

describe("interpret force_save — carrier-self save/check modifiers (status-catalog-completion P1.2)", () => {
  test("baseline (no status): d20=5 + save 10 vs DC 15 passes", () => {
    const b = mech("B", saveOn(10));
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [5] }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 5, accuracy: 0, bonus: 10, total: 15, dc: 15, result: "pass" }]);
  });

  test("Impaired folds saveCheckBonus -1 into a FORCED save, flipping the SAME roll to a fail (RAW Core p.78 outcome flip)", () => {
    // Impaired's +1 Difficulty draws one extra d6 (kept, subtracted) — the SAME d20=5/
    // save=10/DC=15 that passes at baseline (above) now fails once Impaired's -1 lands:
    // 5 + 10 - 6 = 9 < 15.
    const b = mech("B", saveOn(10));
    b.statuses = [{ name: "Impaired", expiry: { kind: "until_removed" } }];
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [5, 6] }));
    // `accuracy: -6` is the rolled d6 magnitude; the
    // contribution's `value: -1` is the difficulty COUNT that drew it. The two differ by
    // construction, which is the clearest case in the suite that they are not the same number.
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "hull",
        d20: 5,
        accuracy: -6,
        accuracyContributions: [{ name: "Impaired", carrier: "B", value: -1 }],
        bonus: 10,
        total: 9,
        dc: 15,
        result: "fail",
      },
    ]);
  });

  test("Bolster's +2 reaches a FORCED save too, flipping a would-be fail to a pass, and is consumed on use (outcome flip)", () => {
    // save 10, DC 18, d20=4 → baseline (no Bolster) 14 < 18 fails. Bolster draws 2 d6
    // (keep highest of the two); scripted [5, 3] keeps 5 → +5 accuracy → total
    // 4+10+5=19 >= 18 → pass. Bolster is consumed regardless of pass/fail (RAW Core
    // p.69) — a `status_remove` step follows the save.
    const b = mech("B", saveOn(10));
    b.statuses = [{ name: "Bolster", expiry: { kind: "turn", edge: "end", who: "target" } }];
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 18, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [4, 5, 3] }));
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "hull",
        d20: 4,
        accuracy: 5,
        accuracyContributions: [{ name: "Bolster", carrier: "B", value: 2 }],
        bonus: 10,
        total: 19,
        dc: 18,
        result: "pass",
      },
      { op: "status_remove", target: "B", status: "Bolster", expiry: { kind: "turn", edge: "end", who: "target" } },
    ]);
  });
});

// ── `saveScope.cause` — a passive mech SYSTEM's cause-scoped saveCheckBonus ───────
// (ms_stable_structure: "+1 Accuracy on saves to avoid PRONE
// or KNOCKBACK", not saves in general. Unlike Bolster/Impaired above — status-borne,
// unscoped — this modifier is SYSTEM-borne (`base.equippedSystems`, gathered by
// `seedSystemModifiers`, a sibling of `seedModifiers`/`seedPilotModifiers`) and scoped
// by the force_save's own authored `cause` via `mod.saveScope.cause`. It shares one
// `saveScope: { cause?, stat? }` field with the sibling stat-scope facet below, stripped by one
// `scopeSaveModifiers` function.)

const TEST_STABLE_STRUCTURE_OVERLAY = loadOverlay([
  {
    id: "ms_test_stable_structure",
    effects: [
      // Two modifier clauses — one per scoped cause (RAW's "PRONE or KNOCKBACK" reads
      // as two authored scopes, not one multi-valued field — see `atoms.ts`'s
      // `ModifierContribution.saveScope` doc).
      { kind: "modifier", mod: { saveCheckBonus: 1, saveScope: { cause: "prone" } } },
      { kind: "modifier", mod: { saveCheckBonus: 1, saveScope: { cause: "knockback" } } },
    ],
  },
]);

function mechWithStableStructure(id: string, destroyed = false): Combatant {
  const c = mech(id, {
    ...saveOn(10),
    equippedSystems: [{ id: "ms_test_stable_structure", instanceId: "system:0", name: "Test Stable Structure" }],
  });
  if (destroyed) c.current = { ...c.current, resources: { "destroyed:system:0": 1 } };
  return c;
}

describe("interpret force_save — saveScope.cause: a passive system's cause-scoped saveCheckBonus (LL0 DSL Primitives P5)", () => {
  test("a PRONE-caused save gets the system's +1 Accuracy, flipping a would-be fail to a pass", () => {
    // save 10, DC 15, d20=4 → baseline (no boon) 14 < 15 fails; the scoped +1 Accuracy draws
    // one d6 (kept as-is — one die, nothing to keep-highest against); scripted [4, 1] →
    // accuracy +1 → total 4+10+1=15 >= 15 passes.
    const b = mechWithStableStructure("B");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", cause: "prone", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [4, 1], extra: { overlay: TEST_STABLE_STRUCTURE_OVERLAY } }));
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "hull",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: "ms_test_stable_structure", carrier: "B", value: 1 }],
        bonus: 10,
        total: 15,
        dc: 15,
        result: "pass",
      },
    ]);
  });

  test("a KNOCKBACK-caused save ALSO gets it (the second scoped modifier clause)", () => {
    const b = mechWithStableStructure("B");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", cause: "knockback", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [4, 1], extra: { overlay: TEST_STABLE_STRUCTURE_OVERLAY } }));
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "hull",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: "ms_test_stable_structure", carrier: "B", value: 1 }],
        bonus: 10,
        total: 15,
        dc: 15,
        result: "pass",
      },
    ]);
  });

  test("an UNRELATED-cause save does NOT get it — the same would-be fail stays a fail", () => {
    const b = mechWithStableStructure("B");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", cause: "shock", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [4], extra: { overlay: TEST_STABLE_STRUCTURE_OVERLAY } }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  test("an UNCAUSED save (cause omitted — most force_saves) does NOT get a cause-scoped bonus either", () => {
    const b = mechWithStableStructure("B");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [4], extra: { overlay: TEST_STABLE_STRUCTURE_OVERLAY } }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  test("a DESTROYED Stable Structure system's bonus doesn't apply (system-trauma-destruction parity — a destroyed system's passive facet goes dark, same as its granted actions)", () => {
    const b = mechWithStableStructure("B", /* destroyed */ true);
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", cause: "prone", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [4], extra: { overlay: TEST_STABLE_STRUCTURE_OVERLAY } }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });
});

// ── `saveScope.stat` (t_ace:1's "Agility checks and saves at +1 Accuracy") ───────────

describe("interpret force_save — saveScope.stat: a save-STAT-scoped saveCheckBonus (mirrors saveScope.cause, scoped by stat instead)", () => {
  const ACE_BONUS_STATUS: OverlayEntry = {
    id: "Test Ace Agility Bonus",
    effects: [{ kind: "modifier", mod: { saveCheckBonus: 1, saveScope: { stat: "agility" } } }],
  };
  const OVERLAY = { ...SEED_OVERLAY, [ACE_BONUS_STATUS.id]: ACE_BONUS_STATUS };

  test("an AGILITY save gets the scoped +1 Accuracy, flipping a would-be fail to a pass", () => {
    const b = mech("B", saveOn(10));
    b.statuses = [{ name: ACE_BONUS_STATUS.id, expiry: { kind: "until_removed" } }];
    const atom: EffectAtom = { op: "force_save", stat: "agility", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [4, 1], extra: { overlay: OVERLAY } }));
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "agility",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: ACE_BONUS_STATUS.id, carrier: "B", value: 1 }],
        bonus: 10,
        total: 15,
        dc: 15,
        result: "pass",
      },
    ]);
  });

  test("a HULL save does NOT get it — scoped to Agility only, the same would-be fail stays a fail", () => {
    const b = mech("B", saveOn(10));
    b.statuses = [{ name: ACE_BONUS_STATUS.id, expiry: { kind: "until_removed" } }];
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [4], extra: { overlay: OVERLAY } }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  test("an unscoped bonus (saveScope absent — Bolster's +2) is untouched regardless of stat, the pre-existing behavior", () => {
    const UNSCOPED: OverlayEntry = { id: "Test Unscoped Bonus", effects: [{ kind: "modifier", mod: { saveCheckBonus: 1 } }] };
    const overlay = { ...SEED_OVERLAY, [UNSCOPED.id]: UNSCOPED };
    const b = mech("B", saveOn(10));
    b.statuses = [{ name: UNSCOPED.id, expiry: { kind: "until_removed" } }];
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [4, 1], extra: { overlay } }));
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "hull",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: UNSCOPED.id, carrier: "B", value: 1 }],
        bonus: 10,
        total: 15,
        dc: 15,
        result: "pass",
      },
    ]);
  });
});

// ── `saveScope` with BOTH `cause` and `stat` set — AND semantics ─────────────────────
// No shipped carrier authors both dimensions today, so this proves the AND path
// directly at the engine level: a modifier scoped to `{ cause: "prone", stat: "hull" }` must
// see BOTH the matching cause AND the matching stat to contribute — matching only one is NOT
// enough (distinguishing AND from a looser "either matches" OR reading).

describe("interpret force_save — saveScope with BOTH cause and stat set: AND semantics, not OR", () => {
  const BOTH_SCOPED: OverlayEntry = {
    id: "Test Both-Scoped Bonus",
    effects: [{ kind: "modifier", mod: { saveCheckBonus: 1, saveScope: { cause: "prone", stat: "hull" } } }],
  };
  const OVERLAY = { ...SEED_OVERLAY, [BOTH_SCOPED.id]: BOTH_SCOPED };

  function forcedSave(dice: number[], over: { cause?: string; stat: string }) {
    const b = mech("B", saveOn(10));
    b.statuses = [{ name: BOTH_SCOPED.id, expiry: { kind: "until_removed" } }];
    const atom: EffectAtom = { op: "force_save", dc: 15, actor: "target", on_fail: [], ...over };
    return interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice, extra: { overlay: OVERLAY } }));
  }

  test("cause AND stat BOTH match — the boon applies, flipping a would-be fail to a pass", () => {
    const r = forcedSave([4, 1], { cause: "prone", stat: "hull" });
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "B",
        against: "hull",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: BOTH_SCOPED.id, carrier: "B", value: 1 }],
        bonus: 10,
        total: 15,
        dc: 15,
        result: "pass",
      },
    ]);
  });

  test("cause matches but stat does NOT — withheld even though one dimension matched (proves AND, not OR)", () => {
    const r = forcedSave([4], { cause: "prone", stat: "agility" });
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "agility", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  test("stat matches but cause does NOT — withheld even though one dimension matched (proves AND, not OR)", () => {
    const r = forcedSave([4], { cause: "knockback", stat: "hull" });
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });

  test("neither matches — withheld", () => {
    const r = forcedSave([4], { cause: "shock", stat: "agility" });
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "agility", d20: 4, accuracy: 0, bonus: 10, total: 14, dc: 15, result: "fail" }]);
  });
});

// ── Stunned's auto-fail HULL/AGI (RAW Core p.78) ─────────────────────────────────────

describe("interpret force_save — Stunned's auto-fail HULL/AGI (status-catalog-completion P2.2)", () => {
  test("a Stunned actor auto-fails a forced AGI save even with a save bonus that would trivially pass (outcome flip, no die drawn)", () => {
    // B has save 10 and a DC of 5 — an ordinary roll would pass with any d20 ≥ 0. The
    // scripted dice list is EMPTY: if the interpreter drew a die despite the auto-fail,
    // this would throw (scriptedDiceSource exhausted), proving no roll happened.
    const b = mech("B", saveOn(10));
    b.statuses = [{ name: "Stunned", expiry: { kind: "until_removed" } }];
    const atom: EffectAtom = { op: "force_save", stat: "agility", dc: 5, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }));
    expect(r.steps).toEqual([
      { op: "save", actor: "B", against: "agility", d20: 0, accuracy: 0, bonus: 10, total: 10, dc: 5, result: "fail", autoFailed: true },
    ]);
  });

  test("Stunned's auto-fail runs the on_fail branch exactly like a rolled failure", () => {
    const b = mech("B", saveOn(10));
    b.statuses = [{ name: "Stunned", expiry: { kind: "until_removed" } }];
    const atom: EffectAtom = {
      op: "force_save",
      stat: "hull",
      dc: 5,
      actor: "target",
      on_fail: [{ op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
    };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }));
    expect(r.steps).toEqual([
      { op: "save", actor: "B", against: "hull", d20: 0, accuracy: 0, bonus: 10, total: 10, dc: 5, result: "fail", autoFailed: true },
      { op: "status_add", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);
  });

  test("Stunned's auto-fail does NOT apply to a SYSTEMS/ENGINEERING save (only HULL/AGI) — rolls normally", () => {
    const b = mech("B", saveOn(10));
    b.statuses = [{ name: "Stunned", expiry: { kind: "until_removed" } }];
    const atom: EffectAtom = { op: "force_save", stat: "systems", dc: 5, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [8] }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "systems", d20: 8, accuracy: 0, bonus: 10, total: 18, dc: 5, result: "pass" }]);
  });
});

// ── choosing to fail a save (RAW Core p.13, `raw-fidelity-sweep` item 3) ──────────

describe("interpret force_save — choosing to fail (RAW Core p.13)", () => {
  test("a recorded concede_save:<actor> answer skips the roll: no die drawn, an automatic FAIL, conceded: true, on_fail still runs", () => {
    // B has save bonus 10 and a low DC (5) — would EASILY pass a rolled save. The scripted dice
    // list is EMPTY: if the interpreter drew a die despite the concession, this would throw
    // (scriptedDiceSource exhausted), so an empty dice list also proves no roll happened.
    const b = mech("B", saveOn(10));
    const atom: EffectAtom = {
      op: "force_save",
      stat: "hull",
      dc: 5,
      actor: "target",
      on_fail: [{ op: "add_status", status: "Impaired", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
    };
    const choices = recordedChoices({ "concede_save:B": "concede" });
    const r = interpretEffect(
      [atom],
      ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [], extra: { choices } }),
    );
    expect(r.steps).toEqual([
      { op: "save", actor: "B", against: "hull", d20: 0, accuracy: 0, bonus: 10, total: 10, dc: 5, result: "fail", conceded: true },
      { op: "status_add", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);
  });

  test("with NO recorded concede_save answer, the save rolls normally (the faithful default — concession is opt-in, never interactively forced)", () => {
    const b = mech("B", saveOn(10));
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 5, actor: "target", on_fail: [{ op: "add_status", status: "Impaired", target: "target" }] };
    // No `choices` at all — same shape as every pre-existing force_save call site.
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [8] }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 8, accuracy: 0, bonus: 10, total: 18, dc: 5, result: "pass" }]);
  });

  test("an UNRELATED recorded choice (a different actor's concede_save) does not concede this one — rolls normally", () => {
    const b = mech("B", saveOn(10));
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 5, actor: "target", on_fail: [] };
    const choices = recordedChoices({ "concede_save:someone_else": "concede" });
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [8], extra: { choices } }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 8, accuracy: 0, bonus: 10, total: 18, dc: 5, result: "pass" }]);
  });

  test("an explicit 'roll' answer is honored the same as no answer — rolls normally", () => {
    const b = mech("B");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 11, actor: "target", on_fail: [] };
    const choices = recordedChoices({ "concede_save:B": "roll" });
    const r = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [8], extra: { choices } }));
    expect(r.steps).toEqual([{ op: "save", actor: "B", against: "hull", d20: 8, accuracy: 0, bonus: 0, total: 8, dc: 11, result: "fail" }]);
  });
});

// ── if (predicate branching) ──────────────────────────────────────────────────────

describe("interpret if + predicates", () => {
  test("if takes `then` when the predicate holds, `else` otherwise", () => {
    const b = mech("B");
    b.statuses = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const atom: EffectAtom = {
      op: "if",
      cond: { op: "has_status", who: "target", status: "Lock On" },
      then: [{ op: "add_status", status: "Shredded", target: "target" }],
      else: [{ op: "add_status", status: "Impaired", target: "target" }],
    };
    const hit = interpretEffect([atom], ctx({ state: arena(mech("A"), b), self: "A", target: "B", dice: [] }));
    expect(hit.steps).toEqual([{ op: "status_add", target: "B", status: "Shredded", source: "A" }]);

    const miss = interpretEffect([atom], ctx({ state: arena(mech("A"), mech("B")), self: "A", target: "B", dice: [] }));
    expect(miss.steps).toEqual([{ op: "status_add", target: "B", status: "Impaired", source: "A" }]);
  });

  const gmRulingIf: EffectAtom = {
    op: "if",
    cond: { op: "gm_ruling", id: "higher_elevation", prompt: "Is {self} higher than {target}?" },
    then: [{ op: "add_status", status: "Shredded", target: "target" }],
    else: [{ op: "add_status", status: "Impaired", target: "target" }],
  };

  test("a gm_ruling cond reads the GM's recorded yes/no off `choices` (`gm_ruling:<id>`) to pick the branch", () => {
    const state = arena(mech("A"), mech("B"));
    const yes = interpretEffect([gmRulingIf], ctx({ state, self: "A", target: "B", dice: [], extra: { choices: recordedChoices({ "gm_ruling:higher_elevation": "yes" }) } }));
    expect(yes.steps).toEqual([{ op: "status_add", target: "B", status: "Shredded", source: "A" }]);
    const no = interpretEffect([gmRulingIf], ctx({ state, self: "A", target: "B", dice: [], extra: { choices: recordedChoices({ "gm_ruling:higher_elevation": "no" }) } }));
    expect(no.steps).toEqual([{ op: "status_add", target: "B", status: "Impaired", source: "A" }]);
  });

  test("a gm_ruling cond with no answer under an interactive source halts, asking the GM", () => {
    let thrown: unknown;
    try {
      interpretEffect([gmRulingIf], ctx({ state: arena(mech("A"), mech("B")), self: "A", target: "B", dice: [], extra: { choices: promptingChoices({}) } }));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    const sig = thrown as NeedsDecisionSignal;
    expect(sig.promptId).toBe("gm_ruling:higher_elevation");
    expect(sig.who).toBe("gm");
  });

  test("a gm_ruling cond with no choices at all reads false → the else branch", () => {
    const r = interpretEffect([gmRulingIf], ctx({ state: arena(mech("A"), mech("B")), self: "A", target: "B", dice: [] }));
    expect(r.steps).toEqual([{ op: "status_add", target: "B", status: "Impaired", source: "A" }]);
  });
});

// ── loadout_has_weapon_type predicate ─────────────────────────────────────────────

describe("loadout_has_weapon_type predicate — scans base.weapons directly, no attack in progress needed", () => {
  test("matches when the combatant's loadout carries a weapon of the named class", () => {
    const a = mech("A");
    a.base = { ...a.base, weapons: [{ id: "mw_cannon", name: "Cannon", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, type: "Cannon" }] };
    const pctx: PredicateContext = { state: arena(a), actors: { self: "A" } };
    expect(evaluatePredicate({ op: "loadout_has_weapon_type", who: "self", value: "Cannon" }, pctx)).toBe(true);
  });

  test("rejects when no equipped weapon carries the named class", () => {
    const a = mech("A");
    a.base = { ...a.base, weapons: [{ id: "mw_rifle", name: "Rifle", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, type: "Rifle" }] };
    const pctx: PredicateContext = { state: arena(a), actors: { self: "A" } };
    expect(evaluatePredicate({ op: "loadout_has_weapon_type", who: "self", value: "Cannon" }, pctx)).toBe(false);
  });

  test("reads TRUE with no attack in progress at all — unlike the native attack-family match.weaponType fact, no ctx.event needed (the loadout-eligibility gap this closes)", () => {
    const a = mech("A");
    a.base = { ...a.base, weapons: [{ id: "mw_cannon", name: "Cannon", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, type: "Cannon" }] };
    // No event/rangedAttack/mount on the context — the shape a standalone `action`
    // clause's EffectContext actually carries (`resolveActivate` never sets those facts).
    const pctx: PredicateContext = { state: arena(a), actors: { self: "A" } };
    expect(attackEventOf(pctx)?.weaponType).toBeUndefined();
    expect(evaluatePredicate({ op: "loadout_has_weapon_type", who: "self", value: "Cannon" }, pctx)).toBe(true);
  });

  test("an unresolved actor reads false, never a crash", () => {
    const pctx: PredicateContext = { state: arena(mech("A")), actors: {} };
    expect(evaluatePredicate({ op: "loadout_has_weapon_type", who: "self", value: "Cannon" }, pctx)).toBe(false);
  });
});

// ── exists_ally predicate ─────────────────────────────────────────────────────────

/** `mech()`/`npc()` placed at a hex `pos` — for the live-map `exists_ally`/spatial-answerer geometry. */
function placedMech(id: string, pos: Combatant["pos"], over: Partial<Combatant["base"]> = {}): Combatant {
  return { ...mech(id, over), pos };
}
function placedNpc(id: string, pos: Combatant["pos"], over: Partial<Combatant["base"]> = {}): Combatant {
  return { ...mech(id, { allegiance: "npc", ...over }), kind: "npc", pos };
}

/** `arena()`'s hex-grid twin — `emptyEncounter`'s default grid mode is `2d-square`, which mismatches `hexCell` positions (`worldFor` builds a square world, so a hex-tagged `pos` never resolves a footprint). Needed only where `combatantRange`/live geometry is exercised. */
function hexArena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: ACTOR, combatant: c })).state;
  return s;
}

describe("exists_ally predicate — existential over the roster's same-side combatants, real map geometry (combatantRange)", () => {
  test("an ally adjacent to the target satisfies the gate (tactician: who:attacker, relativeTo:target, rel:adjacent)", () => {
    const state = hexArena(
      placedMech("attacker", hexCell(0, 0, 0)),
      placedNpc("target", hexCell(5, 0, -5)),
      placedMech("ally", hexCell(6, 0, -6)), // adjacent to target (distance 1)
    );
    const pctx: PredicateContext = { state, actors: { self: "attacker", target: "target", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "exists_ally", who: "attacker", rel: "adjacent", relativeTo: "target" }, pctx)).toBe(true);
  });

  test("no ally within range of the target fails the gate", () => {
    const state = hexArena(
      placedMech("attacker", hexCell(0, 0, 0)),
      placedNpc("target", hexCell(5, 0, -5)),
      placedMech("ally", hexCell(0, 1, -1)), // far from target, adjacent to attacker instead
    );
    const pctx: PredicateContext = { state, actors: { self: "attacker", target: "target", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "exists_ally", who: "attacker", rel: "adjacent", relativeTo: "target" }, pctx)).toBe(false);
  });

  test("an ENEMY adjacent to the target does NOT satisfy the gate (allegiance filter)", () => {
    const state = hexArena(
      placedMech("attacker", hexCell(0, 0, 0)),
      placedNpc("target", hexCell(5, 0, -5)),
      placedNpc("enemy", hexCell(6, 0, -6)), // adjacent to target, but hostile (npc side, same as target)
    );
    const pctx: PredicateContext = { state, actors: { self: "attacker", target: "target", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "exists_ally", who: "attacker", rel: "adjacent", relativeTo: "target" }, pctx)).toBe(false);
  });

  test("`who` is never counted as its own ally, even when who IS relativeTo-adjacent", () => {
    // The attacker itself sits adjacent to the target — but exists_ally must not count who as its own ally.
    const state = hexArena(placedMech("attacker", hexCell(4, 0, -4)), placedNpc("target", hexCell(5, 0, -5)));
    const pctx: PredicateContext = { state, actors: { self: "attacker", target: "target", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "exists_ally", who: "attacker", rel: "adjacent", relativeTo: "target" }, pctx)).toBe(false);
  });

  test("rel:range with a param threshold — an ally within range satisfies, one beyond it doesn't", () => {
    const state = hexArena(
      placedMech("attacker", hexCell(0, 0, 0)),
      placedNpc("target", hexCell(0, 0, 0)),
      placedMech("nearAlly", hexCell(3, 0, -3)), // distance 3 from target — within range 5
      placedMech("farAlly", hexCell(10, 0, -10)), // distance 10 from target — beyond range 5
    );
    const pctx: PredicateContext = { state, actors: { self: "attacker", target: "target", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "exists_ally", who: "attacker", rel: "range", relativeTo: "target", param: 5 }, pctx)).toBe(true);
    // Drop nearAlly out of the picture — only farAlly's ally remains, out of range.
    const state2 = hexArena(placedMech("attacker", hexCell(0, 0, 0)), placedNpc("target", hexCell(0, 0, 0)), placedMech("farAlly", hexCell(10, 0, -10)));
    const pctx2: PredicateContext = { state: state2, actors: { self: "attacker", target: "target", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "exists_ally", who: "attacker", rel: "range", relativeTo: "target", param: 5 }, pctx2)).toBe(false);
  });

  test("an unplaced ally (no pos) never satisfies — the honest no-map-position default", () => {
    const state = hexArena(mech("attacker"), { ...mech("ally"), pos: null }, placedNpc("target", hexCell(0, 0, 0)));
    const pctx: PredicateContext = { state, actors: { self: "attacker", target: "target", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "exists_ally", who: "attacker", rel: "adjacent", relativeTo: "target" }, pctx)).toBe(false);
  });
});

// ── forced_move toward a combatant (Magnetic Cannon's pull) ─────────────────────────

describe("forced_move toward a combatant — an involuntary pull, as close as possible", () => {
  test("pulls the target `dist` spaces toward the named combatant", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(5, 0, -5)));
    const r = interpretEffect([{ op: "forced_move", dist: 3, target: "target", toward: "attacker" }], { state, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([]) });
    expect(r.steps).toEqual([{ op: "forced_move", target: "B", from: hexCell(5, 0, -5), to: hexCell(2, 0, -2), distance: 3 }]);
  });

  test("a pull longer than the gap stops adjacent: as close as possible, never onto the puller", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(3, 0, -3)));
    const r = interpretEffect([{ op: "forced_move", dist: 6, target: "target", toward: "attacker" }], { state, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([]) });
    expect(r.steps).toEqual([{ op: "forced_move", target: "B", from: hexCell(3, 0, -3), to: hexCell(1, 0, -1), distance: 6 }]);
  });

  test("the control: the same atom with away_from pushes the other way", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(5, 0, -5)));
    const r = interpretEffect([{ op: "forced_move", dist: 3, target: "target", away_from: "attacker" }], { state, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([]) });
    expect(r.steps).toEqual([{ op: "forced_move", target: "B", from: hexCell(5, 0, -5), to: hexCell(8, 0, -8), distance: 3 }]);
  });
});

// ── move_self_toward_target atom ──────────────────────────────────────────────────

describe("move_self_toward_target — voluntary self-reposition, generalizes to toward-target (Hunter) AND any-direction (Ace)", () => {
  test("toward:\"target\" (default) — Hunter's Lunge flies toward the resolution's target", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(5, 0, -5)));
    const c: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 3 }], c);
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(3, 0, -3), distance: 3 }]);
  });

  test("toward:\"chosen\" — Ace's any-direction Acrobatics reads the player-recorded ctx.toward cell, not a combatant", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)));
    // A direction NOT toward any placed combatant — proves this reads ctx.toward, not a ref.
    const c: EffectContext = { state, actors: { self: "A" }, dice: scriptedDiceSource([]), toward: hexCell(0, 3, -3) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 2, toward: "chosen" }], c);
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(0, 2, -2), distance: 2 }]);
  });

  test("`who` defaults to self — the mover is always the acting combatant, never the resolution's target", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(5, 0, -5)));
    const c: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 1 }], c);
    expect((r.steps[0] as { target: string }).target).toBe("A");
  });

  test("an obstruction (equal-or-greater hostile) directly on the ray stops the walk short of it — never lands ON the target", () => {
    const state = hexArena(
      placedMech("A", hexCell(0, 0, 0)),
      placedNpc("blocker", hexCell(1, 0, -1)), // hostile, directly on the ray toward B
      placedNpc("B", hexCell(5, 0, -5)),
    );
    const c: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 3 }], c);
    // Blocked on the very first candidate cell — zero legal progress, lands back on the start cell.
    // `distance` records the TRAVELLED distance, not the authored `dist:3` ceiling —
    // zero legal progress is genuinely a 0-space move, not a 3-space one that happened to fail.
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(0, 0, 0), distance: 0 }]);
  });

  test("no anchor at all (toward:\"chosen\" with no recorded ctx.toward) records an honest no-op with a deferral warning", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)));
    const c: EffectContext = { state, actors: { self: "A" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 2, toward: "chosen" }], c);
    // `to: null` (no map answer) ⇒ travelled distance 0, not the authored `dist:2`.
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: null, distance: 0 }]);
    expect(r.warnings.some((w) => w.includes("move_self_toward_target"))).toBe(true);
  });

  test("an unplaced mover records an honest no-op (no `from`/`to` — no map position to begin from)", () => {
    const state = hexArena({ ...mech("A"), pos: null }, placedNpc("B", hexCell(5, 0, -5)));
    const c: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 3 }], c);
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: null, to: null, distance: 0 }]);
  });

  // ── the interactive halt (Ace's Acrobatics) ────────────────────────────────────────

  test("toward:\"chosen\", no recorded ctx.toward, INTERACTIVE mode — halts with a spatial NeedsDecisionSignal instead of a silent no-op", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)));
    const c: EffectContext = { state, actors: { self: "A" }, dice: scriptedDiceSource([]), interactive: true };
    let thrown: unknown;
    try {
      interpretEffect([{ op: "move_self_toward_target", dist: 2, toward: "chosen" }], c);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    const sig = thrown as NeedsDecisionSignal;
    expect(sig.answerKind).toBe("direction");
    expect(sig.who).toBe("A"); // the mover — reuses the existing who-routing, no attacker/target special-casing
    expect(sig.options).toEqual([]);
    expect(sig.promptId).toBe("move_toward:A");
  });

  test("toward:\"chosen\" WITH a recorded ctx.toward, interactive — reads it and completes (no throw), same destination as the non-interactive case", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)));
    const c: EffectContext = {
      state,
      actors: { self: "A" },
      dice: scriptedDiceSource([]),
      interactive: true,
      toward: hexCell(0, 3, -3),
    };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 2, toward: "chosen" }], c);
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(0, 2, -2), distance: 2 }]);
  });

  test("toward:\"chosen\", no recorded ctx.toward, NON-interactive (interactive undefined) — the pre-Phase-1 silent no-op is UNCHANGED, never throws", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)));
    const c: EffectContext = { state, actors: { self: "A" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 2, toward: "chosen" }], c);
    // `to: null` ⇒ travelled distance 0, not the authored `dist:2`.
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: null, distance: 0 }]);
  });

  test("toward:\"target\" (a combatant ref, not \"chosen\") never halts even when interactive — only the chosen/no-recorded-toward case does", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(5, 0, -5)));
    const c: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]), interactive: true };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 3 }], c);
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(3, 0, -3), distance: 3 }]);
  });

  test("dist <= 0 is a no-op — no step at all", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(5, 0, -5)));
    const c: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 0 }], c);
    expect(r.steps).toEqual([]);
  });

  // ── `upTo`: the direction stays engine-derived, the
  // ── MAGNITUDE becomes a player answer, reusing the SAME halt/wire machinery `toward:"chosen"`
  // ── already uses (Hunter keeps `toward:"target"` by construction — this only widens WHICH
  // ── atoms need an answer, never where the heading comes from). ─────────────────────────────

  test("`upTo:true`, INTERACTIVE, no recorded ctx.toward — halts exactly as toward:\"chosen\" does, same promptId", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(5, 0, -5)));
    const c: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]), interactive: true };
    let thrown: unknown;
    try {
      interpretEffect([{ op: "move_self_toward_target", dist: 3, upTo: true }], c);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    const sig = thrown as NeedsDecisionSignal;
    expect(sig.answerKind).toBe("direction");
    expect(sig.who).toBe("A");
    expect(sig.promptId).toBe("move_toward:A"); // the SAME promptId toward:"chosen" mints — one wire slot, D1
  });

  test("`upTo:true` WITH an answered cell NEARER than dist — the DIRECTION stays toward B (engine-derived), the MAGNITUDE clamps to the answer", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(5, 0, -5)));
    // The answered cell is 1 space toward B — nearer than the authored dist:3 ceiling.
    const c: EffectContext = {
      state,
      actors: { self: "A", target: "B" },
      dice: scriptedDiceSource([]),
      interactive: true,
      toward: hexCell(1, 0, -1),
    };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 3, upTo: true }], c);
    // Lands at the answered cell (1 space), NOT the authored dist:3 anchor (3,0,-3) — proving the
    // answer caps the MAGNITUDE. `distance` records the real 1-space travel.
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(1, 0, -1), distance: 1 }]);
  });

  test("`upTo:true`, NON-interactive with no recorded ctx.toward — degrades to the full authored dist (a sane CLI/replay default, not an error)", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(5, 0, -5)));
    const c: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 3, upTo: true }], c);
    // No answer recorded and not interactive ⇒ no halt, no clamp — the direction is still
    // engine-derived (toward B) and the walk goes the full authored distance, same as `upTo`
    // being entirely absent.
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(3, 0, -3), distance: 3 }]);
  });

  test("`upTo:true` is inert when `toward:\"chosen\"` is ALSO set — ctx.toward is already spoken for as the direction answer, not a separate magnitude", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)));
    const c: EffectContext = {
      state,
      actors: { self: "A" },
      dice: scriptedDiceSource([]),
      interactive: true,
      toward: hexCell(0, 3, -3),
    };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 2, toward: "chosen", upTo: true }], c);
    // Identical to the toward:"chosen"-only case (no upToCell clamp applied) — the full dist:2.
    expect(r.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(0, 2, -2), distance: 2 }]);
  });

  // ── `as:"flying"`: a per-walk override reaching
  // ── `travelDestination`/`movementContext` FROM THE AUTHORED ATOM, end to end. ──────────────

  test("`as:\"flying\"` on the ATOM clears an ordinary wall an identical (no `as`) atom cannot — same board, same dist, proving the field itself is reachable, not just the primitive", () => {
    const wallState = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(9, 0, -9)));
    const state: EncounterState = {
      ...wallState,
      terrain: setCellTerrain({ space: hexSpace as unknown as Space<Cell>, terrain: wallState.terrain, cell: hexCell(2, 0, -2), entry: customTerrainCell({ blocksMovement: true }) }),
    };
    const ground: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) };
    const rGround = interpretEffect([{ op: "move_self_toward_target", dist: 4, toward: "target" }], ground);
    // Ground walk stops before the wall.
    expect(rGround.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(1, 0, -1), distance: 1 }]);

    const flying: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]) };
    const rFlying = interpretEffect([{ op: "move_self_toward_target", dist: 4, toward: "target", as: "flying" }], flying);
    // Identical board, identical authored dist:4 — but `as:"flying"` clears the same wall and
    // reaches the full authored distance. No status stamped on A anywhere in this state.
    expect(rFlying.steps).toEqual([{ op: "forced_move", target: "A", from: hexCell(0, 0, 0), to: hexCell(4, 0, -4), distance: 4 }]);
    expect(state.combatants.A!.statuses).toEqual([]);
  });
});

// ── forced_move honors blanket immunity ("can't be moved") ────────────────────────

describe("interpretForcedMove — a blanket-immune target is never force-moved (Stasis's \"can't be moved\")", () => {
  const STASIS: OverlayEntry = { id: "Stasis", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "all" }] } }] };
  const OVERLAY = { ...SEED_OVERLAY, [STASIS.id]: STASIS };

  test("WITHOUT the Stasis marker: the forced_move emits a normal displacement step (the control)", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedNpc("B", hexCell(1, 0, -1)));
    const c: EffectContext = { state, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY };
    const r = interpretEffect([{ op: "forced_move", dist: 3, target: "target" }], c);
    expect(r.steps.length).toBe(1);
    expect((r.steps[0] as { op: string }).op).toBe("forced_move");
  });

  test("WITH the Stasis marker (blanket immunity): no step is emitted, an IMMUNE warning surfaces", () => {
    const b = { ...placedNpc("B", hexCell(1, 0, -1)), statuses: [{ name: "Stasis", expiry: { kind: "turn", edge: "end", who: "target" } as const }] };
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), b);
    const c: EffectContext = { state, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([]), overlay: OVERLAY };
    const r = interpretEffect([{ op: "forced_move", dist: 3, target: "target" }], c);
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("IMMUNE") && w.includes("can't be moved"))).toBe(true);
  });

  test("a VOLUNTARY self-move (move_self_toward_target) is NOT blocked by the mover's own blanket immunity", () => {
    // The mover chose to move; immunity gates involuntary displacement only. Proves the gate is on
    // interpretForcedMove (the atom), not on the shared forced_move STEP both producers emit.
    const a = { ...placedMech("A", hexCell(0, 0, 0)), statuses: [{ name: "Stasis", expiry: { kind: "turn", edge: "end", who: "target" } as const }] };
    const state = hexArena(a, placedNpc("B", hexCell(5, 0, -5)));
    const c: EffectContext = { state, actors: { self: "A", target: "B" }, dice: scriptedDiceSource([]), overlay: OVERLAY };
    const r = interpretEffect([{ op: "move_self_toward_target", dist: 3 }], c);
    expect(r.steps.length).toBe(1);
    expect((r.steps[0] as { target: string }).target).toBe("A");
  });

  test("`{kind:\"damage_and_effects\"}` (Stay of Execution's narrower blanket) does NOT block a forced move — differs from Stasis's `{kind:\"all\"}`", () => {
    const SOE: OverlayEntry = { id: "Stay of Execution", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "damage_and_effects" }] } }] };
    const overlay = { ...SEED_OVERLAY, [SOE.id]: SOE };
    const b = { ...placedNpc("B", hexCell(1, 0, -1)), statuses: [{ name: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } as const }] };
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), b);
    const c: EffectContext = { state, actors: { self: "A", target: "B", attacker: "A" }, dice: scriptedDiceSource([]), overlay };
    const r = interpretEffect([{ op: "forced_move", dist: 3, target: "target" }], c);
    expect(r.steps.length).toBe(1);
    expect((r.steps[0] as { op: string }).op).toBe("forced_move");
  });
});

// ── forced_move chosen-direction mode ─────────────────────────────────────────────

describe("interpretForcedMove — chosen-direction mode (SNOW_CRASH's attacker-directed push)", () => {
  test("chooser resolves and the halt's who is the chooser (default chooser: \"attacker\")", () => {
    const state = hexArena(placedMech("attacker", hexCell(0, 0, 0)), placedNpc("target", hexCell(1, 0, -1)));
    const c: EffectContext = { state, actors: { self: "target", target: "target", attacker: "attacker" }, dice: scriptedDiceSource([]), interactive: true };
    let thrown: unknown;
    try {
      interpretEffect([{ op: "forced_move", dist: 3, target: "target", toward: "chosen" }], c);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    const sig = thrown as NeedsDecisionSignal;
    expect(sig.answerKind).toBe("direction");
    expect(sig.who).toBe("attacker");
    expect(sig.promptId).toBe("forced_move_toward:attacker");
    expect(sig.options).toEqual([]);
  });

  // The discriminating case: chooser and mover are DIFFERENT
  // combatants. A test that only asserts "a direction was asked for" passes against the bug
  // (a mover-keyed halt) — this asserts the halt names the ATTACKER, never the target, and that
  // the promptId embeds the CHOOSER's id, not the mover's.
  test("chooser ≠ mover — the halt's who is the ATTACKER, not the target being pushed; promptId embeds the chooser's id", () => {
    const state = hexArena(placedMech("attacker", hexCell(0, 0, 0)), placedNpc("target", hexCell(1, 0, -1)));
    const c: EffectContext = { state, actors: { self: "target", target: "target", attacker: "attacker" }, dice: scriptedDiceSource([]), interactive: true };
    let thrown: unknown;
    try {
      interpretEffect([{ op: "forced_move", dist: 3, target: "target", toward: "chosen" }], c);
    } catch (e) {
      thrown = e;
    }
    const sig = thrown as NeedsDecisionSignal;
    expect(sig.who).not.toBe("target");
    expect(sig.who).toBe("attacker");
    expect(sig.promptId).not.toContain("target");
    expect(sig.promptId).toContain("attacker");
  });

  test("an explicit non-default chooser is honored (a future third-party chooser, not just the attacker default)", () => {
    const state = hexArena(placedMech("attacker", hexCell(0, 0, 0)), placedNpc("target", hexCell(1, 0, -1)), placedMech("hacker", hexCell(2, 0, -2)));
    const c: EffectContext = { state, actors: { self: "target", target: "target", attacker: "attacker" }, dice: scriptedDiceSource([]), interactive: true };
    let thrown: unknown;
    try {
      interpretEffect([{ op: "forced_move", dist: 3, target: "target", toward: "chosen", chooser: "hacker" }], c);
    } catch (e) {
      thrown = e;
    }
    const sig = thrown as NeedsDecisionSignal;
    expect(sig.who).toBe("hacker");
    expect(sig.promptId).toBe("forced_move_toward:hacker");
  });

  test("blanket immunity (Stasis) still blocks the chosen-direction mode: NO halt, NO displacement", () => {
    const STASIS: OverlayEntry = { id: "Stasis", effects: [{ kind: "modifier", mod: { immunity: [{ kind: "all" }] } }] };
    const overlay = { ...SEED_OVERLAY, [STASIS.id]: STASIS };
    const target = { ...placedNpc("target", hexCell(1, 0, -1)), statuses: [{ name: "Stasis", expiry: { kind: "turn", edge: "end", who: "target" } as const }] };
    const state = hexArena(placedMech("attacker", hexCell(0, 0, 0)), target);
    const c: EffectContext = {
      state,
      actors: { self: "target", target: "target", attacker: "attacker" },
      dice: scriptedDiceSource([]),
      interactive: true,
      overlay,
    };
    // Interactive AND no recorded ctx.toward is exactly the shape that would otherwise raise a
    // NeedsDecisionSignal (see the first test above) — proving the gate runs BEFORE the halt.
    const r = interpretEffect([{ op: "forced_move", dist: 3, target: "target", toward: "chosen" }], c);
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.includes("IMMUNE") && w.includes("can't be moved"))).toBe(true);
  });

  test("non-interactive replay is unchanged: no halt, an honest to:null no-op with a deferral warning", () => {
    const state = hexArena(placedMech("attacker", hexCell(0, 0, 0)), placedNpc("target", hexCell(1, 0, -1)));
    const c: EffectContext = { state, actors: { self: "target", target: "target", attacker: "attacker" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "forced_move", dist: 3, target: "target", toward: "chosen" }], c);
    expect(r.steps).toEqual([{ op: "forced_move", target: "target", from: hexCell(1, 0, -1), to: null, distance: 3 }]);
    expect(r.warnings.some((w) => w.includes("forced_move") && w.includes("chosen-direction"))).toBe(true);
  });

  test("the answered re-run (ctx.toward recorded) displaces the target to the chosen cell", () => {
    // toward = 3 spaces straight from target's own cell (1,0,-1) → (1,3,-4) — a heading that has
    // NOTHING to do with the attacker's position, proving this walks TOWARD the chosen cell
    // (travelDestination), not away from any combatant.
    const state = hexArena(placedMech("attacker", hexCell(0, 0, 0)), placedNpc("target", hexCell(1, 0, -1)));
    const c: EffectContext = {
      state,
      actors: { self: "target", target: "target", attacker: "attacker" },
      dice: scriptedDiceSource([]),
      interactive: true,
      toward: hexCell(1, 3, -4),
    };
    const r = interpretEffect([{ op: "forced_move", dist: 3, target: "target", toward: "chosen" }], c);
    expect(r.steps).toEqual([{ op: "forced_move", target: "target", from: hexCell(1, 0, -1), to: hexCell(1, 3, -4), distance: 3 }]);
  });

  test("an unresolved chooser (referencing an absent combatant) records an honest no-op with a warning, never a crash", () => {
    const state = hexArena(placedMech("attacker", hexCell(0, 0, 0)), placedNpc("target", hexCell(1, 0, -1)));
    const c: EffectContext = { state, actors: { self: "target", target: "target", attacker: "attacker" }, dice: scriptedDiceSource([]) };
    const r = interpretEffect([{ op: "forced_move", dist: 3, target: "target", toward: "chosen", chooser: "nobody" }], c);
    expect(r.steps).toEqual([{ op: "forced_move", target: "target", from: hexCell(1, 0, -1), to: null, distance: 3 }]);
    expect(r.warnings.some((w) => w.includes("no chooser resolved"))).toBe(true);
  });

  test("away_from is ignored once toward:\"chosen\" is set — the two headings are mutually exclusive", () => {
    // away_from:"attacker" would push the target FURTHER along (2,0,-2)→(3,0,-3)→(4,0,-4) if it
    // were honored instead — a different destination than the chosen heading below, so this
    // discriminates "toward wins" from "away_from silently still applies."
    const state = hexArena(placedMech("attacker", hexCell(0, 0, 0)), placedNpc("target", hexCell(1, 0, -1)));
    const c: EffectContext = {
      state,
      actors: { self: "target", target: "target", attacker: "attacker" },
      dice: scriptedDiceSource([]),
      toward: hexCell(1, 3, -4),
    };
    const r = interpretEffect([{ op: "forced_move", dist: 3, target: "target", toward: "chosen", away_from: "attacker" }], c);
    expect(r.steps).toEqual([{ op: "forced_move", target: "target", from: hexCell(1, 0, -1), to: hexCell(1, 3, -4), distance: 3 }]);
  });
});

// ── on_turn predicate ─────────────────────────────────────────────────────────────

describe("on_turn predicate — RAW's \"on your turn\" (Duelist/Gunslinger/Exemplar/Nuclear Cavalier)", () => {
  const onTurn = { op: "on_turn", who: "self" } as const;
  /** `actor` activates through the real reducer; it is PC-side (a fresh fight opens on the PCs) and the other unit NPC-side. */
  const acting = (actor: string) => {
    const side = (id: string) => ({ allegiance: id === actor ? "pc" : "npc" }) as const;
    return unwrap(applyEncounter(arena(mech("A", side("A")), mech("B", side("B"))), { type: "activate_unit", actorId: ACTOR, combatantId: actor })).state;
  };

  test("the carrier's own turn satisfies it", () => {
    const pctx: PredicateContext = { state: acting("A"), actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate(onTurn, pctx)).toBe(true);
  });

  test("someone else's turn (an Overwatch on the enemy's turn) fails it", () => {
    const pctx: PredicateContext = { state: acting("B"), actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate(onTurn, pctx)).toBe(false);
  });

  test("no turn in progress (unsequenced play) satisfies it", () => {
    const state = arena(mech("A"), mech("B"));
    expect(state.activation.turn.phase).toBe("idle");
    expect(evaluatePredicate(onTurn, { state, actors: { self: "A", target: "B", attacker: "A" } })).toBe(true);
  });
});

// ── danger_zone predicate ─────────────────────────────────────────────────────────

describe("danger_zone predicate — heat >= maxHeat/2, a dedicated op (not a stat-op extension) since stat can't compare two stats", () => {
  test("heat exactly at half maxHeat satisfies the gate (the boundary is inclusive, >=)", () => {
    const c = { ...mech("A", { maxHeat: 10 }), current: { hp: 10, heat: 5 } };
    const pctx: PredicateContext = { state: arena(c, mech("B")), actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate({ op: "danger_zone", who: "self" }, pctx)).toBe(true);
  });

  test("heat one below half maxHeat fails the gate", () => {
    const c = { ...mech("A", { maxHeat: 10 }), current: { hp: 10, heat: 4 } };
    const pctx: PredicateContext = { state: arena(c, mech("B")), actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate({ op: "danger_zone", who: "self" }, pctx)).toBe(false);
  });

  test("heat above half maxHeat satisfies the gate", () => {
    const c = { ...mech("A", { maxHeat: 10 }), current: { hp: 10, heat: 9 } };
    const pctx: PredicateContext = { state: arena(c, mech("B")), actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate({ op: "danger_zone", who: "self" }, pctx)).toBe(true);
  });

  test("no heat track (maxHeat/heat absent) never satisfies the gate", () => {
    const noHeat = { ...mech("A"), base: { ...mech("A").base, maxHeat: undefined }, current: { hp: 10 } };
    const pctx: PredicateContext = { state: arena(noHeat, mech("B")), actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate({ op: "danger_zone", who: "self" }, pctx)).toBe(false);
  });

  test("composes with the native attack-family match.firstAttackThisTurn fact for nuclear_cavalier's 'first attack on your turn while in the Danger Zone'", () => {
    const c = { ...mech("A", { maxHeat: 10 }), current: { hp: 10, heat: 7 } };
    const state = arena(c, mech("B"));
    // The `match` gates firstAttackThisTurn (a family.ts/evaluateMatch concern, see family.test.ts);
    // `danger_zone` stays a `condition` predicate — this proves the two compose against the SAME
    // fired context, mirroring t_nuclear_cavalier:1's own shipped clause.
    const pctx = attackPredicateContext({ state, attacker: "A", target: "B", firstAttackThisTurn: true });
    expect(evaluatePredicate({ op: "danger_zone", who: "self" }, pctx)).toBe(true);
    expect(attackEventOf(pctx)?.firstAttackThisTurn).toBe(true);
    const secondAttack = attackPredicateContext({ state, attacker: "A", target: "B", firstAttackThisTurn: false });
    expect(attackEventOf(secondAttack)?.firstAttackThisTurn).toBe(false);
  });
});

// ── scene_environment predicate ───────────────────────────────────────────────────

describe("scene_environment predicate — reads EncounterState.environment directly, no `who`/threaded fact", () => {
  test("matches when the encounter's environment equals the authored value", () => {
    const state = { ...arena(mech("A"), mech("B")), environment: "zero_g" as const };
    const pctx: PredicateContext = { state, actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate({ op: "scene_environment", value: "zero_g" }, pctx)).toBe(true);
  });

  test("does not match a different set environment", () => {
    const state = { ...arena(mech("A"), mech("B")), environment: "underwater" as const };
    const pctx: PredicateContext = { state, actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate({ op: "scene_environment", value: "zero_g" }, pctx)).toBe(false);
  });

  test("no environment set (undefined) never matches any value", () => {
    const state = arena(mech("A"), mech("B")); // environment left unset
    const pctx: PredicateContext = { state, actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate({ op: "scene_environment", value: "zero_g" }, pctx)).toBe(false);
    expect(evaluatePredicate({ op: "scene_environment", value: "underwater" }, pctx)).toBe(false);
  });

  test("clearing the environment (back to undefined) flips the predicate back to false", () => {
    const set = { ...arena(mech("A")), environment: "zero_g" as const };
    const pctx1: PredicateContext = { state: set, actors: { self: "A" } };
    expect(evaluatePredicate({ op: "scene_environment", value: "zero_g" }, pctx1)).toBe(true);
    const cleared = { ...set, environment: undefined };
    const pctx2: PredicateContext = { state: cleared, actors: { self: "A" } };
    expect(evaluatePredicate({ op: "scene_environment", value: "zero_g" }, pctx2)).toBe(false);
  });

  test("composes with `or` for ms_eva_module's 'zero-g OR underwater' gate — no new combinator needed", () => {
    const gate = {
      op: "or" as const,
      preds: [{ op: "scene_environment" as const, value: "zero_g" as const }, { op: "scene_environment" as const, value: "underwater" as const }],
    };
    const zeroG: PredicateContext = { state: { ...arena(mech("A")), environment: "zero_g" as const }, actors: { self: "A" } };
    const underwater: PredicateContext = { state: { ...arena(mech("A")), environment: "underwater" as const }, actors: { self: "A" } };
    const ordinary: PredicateContext = { state: arena(mech("A")), actors: { self: "A" } };
    expect(evaluatePredicate(gate, zeroG)).toBe(true);
    expect(evaluatePredicate(gate, underwater)).toBe(true);
    expect(evaluatePredicate(gate, ordinary)).toBe(false);
  });
});

// ── hostile_to predicate ──────────────────────────────────────────────────────────

describe("hostile_to predicate — a pairwise sideOf comparison, exists_ally's internal same-side check exposed as its own arm", () => {
  test("a different-allegiance combatant IS hostile to the relativeTo actor", () => {
    const state = arena(mech("A"), mech("B", { allegiance: "npc" }));
    const pctx: PredicateContext = { state, actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate({ op: "hostile_to", who: "target", relativeTo: "self" }, pctx)).toBe(true);
  });

  test("a same-allegiance (willing ally) combatant is NOT hostile", () => {
    const state = arena(mech("A"), mech("B", { allegiance: "pc" }));
    const pctx: PredicateContext = { state, actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate({ op: "hostile_to", who: "target", relativeTo: "self" }, pctx)).toBe(false);
  });

  test("self-targeting (who === relativeTo, same combatant) is never hostile to itself", () => {
    const state = arena(mech("A"));
    const pctx: PredicateContext = { state, actors: { self: "A", target: "A", attacker: "A" } };
    expect(evaluatePredicate({ op: "hostile_to", who: "target", relativeTo: "self" }, pctx)).toBe(false);
  });

  test("an unresolvable actor ref (no combatant bound) reads false — the closed-language absent-means-false convention", () => {
    const state = arena(mech("A"), mech("B", { allegiance: "npc" }));
    // `target` is never bound in `actors` — resolveActorId("target", ...) is undefined.
    const pctx: PredicateContext = { state, actors: { self: "A", attacker: "A" } };
    expect(evaluatePredicate({ op: "hostile_to", who: "target", relativeTo: "self" }, pctx)).toBe(false);
  });

  test("a raw combatant id resolves directly (not just self/target/attacker keywords)", () => {
    const state = arena(mech("A"), mech("C", { allegiance: "npc" }));
    const pctx: PredicateContext = { state, actors: { self: "A" } };
    expect(evaluatePredicate({ op: "hostile_to", who: "C", relativeTo: "self" }, pctx)).toBe(true);
  });

  test("composes with `if`/`force_save`: hostile branch draws a save, non-hostile branch applies unconditionally", () => {
    const hostileAtom: EffectAtom = {
      op: "if",
      cond: { op: "hostile_to", who: "target", relativeTo: "self" },
      then: [{ op: "force_save", stat: "engineering", actor: "target", on_fail: [{ op: "add_status", status: "Stunned", target: "target" }] }],
      else: [{ op: "add_status", status: "Stunned", target: "target" }],
    };
    // Hostile target, save fails (d20=1 vs save 0, dc default 10) → save record + Stunned.
    const hostileState = arena(mech("A"), mech("B", { allegiance: "npc"}));
    const hostileR = interpretEffect([hostileAtom], ctx({ state: hostileState, self: "A", target: "B", dice: [1] }));
    expect(hostileR.steps).toEqual([
      { op: "save", actor: "B", against: "engineering", d20: 1, accuracy: 0, bonus: 0, total: 1, dc: 10, result: "fail" },
      { op: "status_add", target: "B", status: "Stunned", source: "A" },
    ]);
    // Willing ally target — no save drawn (empty dice would throw if one were), Stunned lands unconditionally.
    const allyState = arena(mech("A"), mech("B", { allegiance: "pc" }));
    const allyR = interpretEffect([hostileAtom], ctx({ state: allyState, self: "A", target: "B", dice: [] }));
    expect(allyR.steps).toEqual([{ op: "status_add", target: "B", status: "Stunned", source: "A" }]);
  });
});

// ── adjacent_to predicate ─────────────────────────────────────────────────────────

describe("adjacent_to predicate — a pairwise LIVE-geometry adjacency check (combatantRange, never the recorded-input `spatial` seam)", () => {
  test("who and relativeTo footprint-adjacent (real map distance 1) reads true", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedMech("B", hexCell(1, 0, -1)));
    const pctx: PredicateContext = { state, actors: { self: "A", partner: "B" } };
    expect(evaluatePredicate({ op: "adjacent_to", who: "self", relativeTo: "partner" }, pctx)).toBe(true);
  });

  test("who and relativeTo far apart reads false", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedMech("B", hexCell(5, 0, -5)));
    const pctx: PredicateContext = { state, actors: { self: "A", partner: "B" } };
    expect(evaluatePredicate({ op: "adjacent_to", who: "self", relativeTo: "partner" }, pctx)).toBe(false);
  });

  test("an unbound `partner` (no Bondmate held) reads false, never a crash", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)));
    const pctx: PredicateContext = { state, actors: { self: "A" } }; // no `partner` bound
    expect(evaluatePredicate({ op: "adjacent_to", who: "self", relativeTo: "partner" }, pctx)).toBe(false);
  });

  test("an unplaced relativeTo (no live position to measure from) reads false", () => {
    const state = arena(mech("A"), mech("B")); // square arena — neither combatant carries `pos`
    const pctx: PredicateContext = { state, actors: { self: "A", partner: "B" } };
    expect(evaluatePredicate({ op: "adjacent_to", who: "self", relativeTo: "partner" }, pctx)).toBe(false);
  });

  test("a raw combatant id resolves directly for `relativeTo` (not just partner/self/target keywords)", () => {
    const state = hexArena(placedMech("A", hexCell(0, 0, 0)), placedMech("C", hexCell(1, 0, -1)));
    const pctx: PredicateContext = { state, actors: { self: "A" } };
    expect(evaluatePredicate({ op: "adjacent_to", who: "self", relativeTo: "C" }, pctx)).toBe(true);
  });
});

// ── range_to predicate (npc-features-fielded-roster Phase 2, decisions/0171) ───────

describe("range_to predicate — Siege Armor's shape: a pairwise LIVE-geometry range-band check", () => {
  test("Siege Armor's shape: min:4 resists at range 5 (beyond range 3)", () => {
    const state = hexArena(placedMech("self", hexCell(0, 0, 0)), placedNpc("attacker", hexCell(5, 0, -5)));
    const pctx: PredicateContext = { state, actors: { self: "self", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "range_to", who: "attacker", relativeTo: "self", min: 4 }, pctx)).toBe(true);
  });

  test("Siege Armor's shape: min:4 does NOT resist at range 3", () => {
    const state = hexArena(placedMech("self", hexCell(0, 0, 0)), placedNpc("attacker", hexCell(3, 0, -3)));
    const pctx: PredicateContext = { state, actors: { self: "self", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "range_to", who: "attacker", relativeTo: "self", min: 4 }, pctx)).toBe(false);
  });

  test("min:4 at EXACTLY range 4 resists (inclusive)", () => {
    const state = hexArena(placedMech("self", hexCell(0, 0, 0)), placedNpc("attacker", hexCell(4, 0, -4)));
    const pctx: PredicateContext = { state, actors: { self: "self", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "range_to", who: "attacker", relativeTo: "self", min: 4 }, pctx)).toBe(true);
  });

  test("a max bound rejects beyond it", () => {
    const state = hexArena(placedMech("self", hexCell(0, 0, 0)), placedNpc("attacker", hexCell(3, 0, -3)));
    const pctx: PredicateContext = { state, actors: { self: "self", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "range_to", who: "attacker", relativeTo: "self", max: 2 }, pctx)).toBe(false);
    expect(evaluatePredicate({ op: "range_to", who: "attacker", relativeTo: "self", max: 3 }, pctx)).toBe(true);
  });

  test("an unplaced actor (null distance) reads false, never a crash", () => {
    const state = arena(mech("self"), mech("attacker")); // square arena — neither carries `pos`
    const pctx: PredicateContext = { state, actors: { self: "self", attacker: "attacker" } };
    expect(evaluatePredicate({ op: "range_to", who: "attacker", relativeTo: "self", min: 4 }, pctx)).toBe(false);
  });

  test("an unresolvable actor ref reads false, never a crash", () => {
    const state = hexArena(placedMech("self", hexCell(0, 0, 0)));
    const pctx: PredicateContext = { state, actors: { self: "self" } }; // no `attacker` bound
    expect(evaluatePredicate({ op: "range_to", who: "attacker", relativeTo: "self", min: 4 }, pctx)).toBe(false);
  });
});

// ── is_closest_hostile predicate (npc-features-fielded-roster Phase 2, decisions/0171) ──

describe("is_closest_hostile predicate — Point-Defense Shield's shape: the closest hostile, no effect on a tie", () => {
  test("the sole closest hostile IS is_closest_hostile (unique: true)", () => {
    const state = hexArena(
      placedMech("self", hexCell(0, 0, 0)),
      placedNpc("near", hexCell(1, 0, -1)), // distance 1
      placedNpc("far", hexCell(3, 0, -3)), // distance 3
    );
    const pctx: PredicateContext = { state, actors: { self: "self", attacker: "near" } };
    expect(evaluatePredicate({ op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: true }, pctx)).toBe(true);
  });

  test("a FARTHER hostile is NOT the closest — hit by it does not resist", () => {
    const state = hexArena(
      placedMech("self", hexCell(0, 0, 0)),
      placedNpc("near", hexCell(1, 0, -1)),
      placedNpc("far", hexCell(3, 0, -3)),
    );
    const pctx: PredicateContext = { state, actors: { self: "self", attacker: "far" } };
    expect(evaluatePredicate({ op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: true }, pctx)).toBe(false);
  });

  test("two hostiles equally close ⇒ no Resistance (unique: true, RAW's tie carve-out)", () => {
    const state = hexArena(
      placedMech("self", hexCell(0, 0, 0)),
      placedNpc("tiedA", hexCell(1, 0, -1)), // distance 1
      placedNpc("tiedB", hexCell(0, 1, -1)), // distance 1, same ring
    );
    const tiedActx: PredicateContext = { state, actors: { self: "self", attacker: "tiedA" } };
    const tiedBctx: PredicateContext = { state, actors: { self: "self", attacker: "tiedB" } };
    expect(evaluatePredicate({ op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: true }, tiedActx)).toBe(false);
    expect(evaluatePredicate({ op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: true }, tiedBctx)).toBe(false);
  });

  test("a tie is allowed when unique: false — either tied hostile satisfies the gate", () => {
    const state = hexArena(
      placedMech("self", hexCell(0, 0, 0)),
      placedNpc("tiedA", hexCell(1, 0, -1)),
      placedNpc("tiedB", hexCell(0, 1, -1)),
    );
    const tiedActx: PredicateContext = { state, actors: { self: "self", attacker: "tiedA" } };
    expect(evaluatePredicate({ op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: false }, tiedActx)).toBe(true);
  });

  test("a same-side (willing ally) combatant is never `is_closest_hostile`, even at distance 1", () => {
    const state = hexArena(placedMech("self", hexCell(0, 0, 0)), placedMech("friendly", hexCell(1, 0, -1)));
    const pctx: PredicateContext = { state, actors: { self: "self", attacker: "friendly" } };
    expect(evaluatePredicate({ op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: true }, pctx)).toBe(false);
  });

  test("no hostile with a measurable position ⇒ false", () => {
    const state = hexArena(placedMech("self", hexCell(0, 0, 0)));
    const pctx: PredicateContext = { state, actors: { self: "self" } }; // no `attacker` bound
    expect(evaluatePredicate({ op: "is_closest_hostile", who: "attacker", relativeTo: "self", unique: true }, pctx)).toBe(false);
  });
});

// ── choose ────────────────────────────────────────────────────────────────────────

describe("interpret roll — keep: highest (Deflect's \"a 5+ on any of these dice\")", () => {
  const deflect = (keep: boolean): EffectAtom[] => [
    { op: "roll", count: 2, sides: 6, threshold: 5, ...(keep ? { keep: "highest" as const } : {}), on_hit: [{ op: "add_resource", key: "won", delta: 1 }] },
  ];
  const won = (atoms: EffectAtom[], dice: number[]) => interpretEffect(atoms, ctx({ state: arena(mech("A")), self: "A", target: "A", dice })).steps.length > 0;

  test("one die at 5+ meets the threshold", () => {
    expect(won(deflect(true), [4, 6])).toBe(true);
  });

  test("no die at 5+ misses even when the sum would meet it", () => {
    expect(won(deflect(true), [3, 4])).toBe(false);
    expect(won(deflect(false), [3, 4])).toBe(true);
  });
});

describe("interpret contested_roll and cause_miss (Stasis Bolt's Interdiction Point)", () => {
  const interdict: EffectAtom[] = [
    { op: "contested_roll", vs: "attacker", kind: "ranged_attack", on_win: [{ op: "cause_miss" }], on_lose: [{ op: "add_resource", key: "lost", delta: 1 }] },
  ];
  /** S (+3) contests B (+1, or `bonus` when B is the in-flight attacker). */
  const run = (dice: number[], extra: Partial<EffectContext> = {}) => {
    const loop = createEventLoop({ dice: scriptedDiceSource([]) });
    const state = arena(mech("S", { attackBonus: 3 }), mech("B", { attackBonus: 1 }));
    // A declared reaction to B's attack: `cause_miss` raises the forced miss into the loop.
    const r = interpretEffect(interdict, { state, actors: { self: "S", target: "S", attacker: "B" }, dice: scriptedDiceSource(dice), loop, inFlightAttack: { attacker: "B", bonus: 1 }, ...extra });
    return { r, miss: loop.log.some((h) => h.event.kind === "attack_forced_miss" && h.event.target === "S" && h.event.by === "S") };
  };

  test("records the contest with each side's attack bonus and no accuracy, and a win runs on_win", () => {
    const { r, miss } = run([10, 11]);
    expect(r.steps).toEqual([
      { op: "contest", challenger: "S", defender: "B", challengerAxis: "ranged_attack", defenderAxis: "ranged_attack", challengerRoll: { d20: 10, accuracy: 0, bonus: 3, total: 13 }, defenderRoll: { d20: 11, accuracy: 0, bonus: 1, total: 12 }, winner: "challenger", tie: false },
    ]);
    expect(miss).toBe(true);
  });

  test("a tie goes to the initiator", () => {
    const { r, miss } = run([10, 12]);
    expect(r.steps[0]).toMatchObject({ winner: "challenger", tie: true });
    expect(miss).toBe(true);
  });

  test("a loss runs on_lose and causes no miss", () => {
    const { r, miss } = run([2, 12]);
    expect(r.steps.map((st) => st.op)).toEqual(["contest", "resource_delta"]);
    expect(miss).toBe(false);
  });

  test("the in-flight attacker rolls with its attack's to-hit bonus, not its frozen one", () => {
    const { r } = run([10, 10], { inFlightAttack: { attacker: "B", bonus: 5 } });
    expect(r.steps[0]).toMatchObject({ defenderRoll: { bonus: 5, total: 15 }, winner: "defender" });
  });

  test("cause_miss outside the declared window is an advisory no-op", () => {
    const state = arena(mech("S"));
    const r = interpretEffect([{ op: "cause_miss" }], ctx({ state, self: "S", target: "S", dice: [] }));
    expect(r.steps).toEqual([]);
    expect(r.warnings).toEqual(["cause_miss: only meaningful in a reaction to an attack's declaration — no-op here (advisory)"]);
  });
});

describe("interpret choose — option when", () => {
  const atoms: EffectAtom[] = [
    {
      op: "choose",
      prompt: "pick",
      options: [
        { id: "big", when: { op: "resource", who: "self", key: "pool", cmp: ">=", value: 2 }, effect: [{ op: "add_resource", key: "big", delta: 1 }] },
        { id: "small", effect: [{ op: "add_resource", key: "small", delta: 1 }] },
      ],
    },
  ];
  const keysWith = (pool: number) => {
    const a = mech("A");
    a.current = { ...a.current, resources: { pool } };
    return interpretEffect(atoms, ctx({ state: arena(a), self: "A", target: "A", dice: [] })).steps.map((st) => (st.op === "resource_delta" ? st.key : st.op));
  };

  test("an option whose when fails is not offered, so the default falls to the next", () => {
    expect(keysWith(1)).toEqual(["small"]);
    expect(keysWith(2)).toEqual(["big"]);
  });
});

describe("interpret choose", () => {
  test("choose takes the first option by default (no recorded-choice transport)", () => {
    const atom: EffectAtom = {
      op: "choose",
      prompt: "paint",
      options: [
        { id: "heal", effect: [{ op: "set_resource", key: "charge", val: 1 }] },
        { id: "buff", effect: [{ op: "add_status", status: "Buffed", target: "self" }] },
      ],
    };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A")), self: "A", target: "A", dice: [] }));
    expect(r.steps).toEqual([{ op: "resource_set", target: "A", key: "charge", val: 1, prev: 0 }]);
    expect(r.warnings.some((w) => w.includes("took default"))).toBe(true);
  });

  test("a recorded choice selects the named option", () => {
    const atom: EffectAtom = {
      op: "choose",
      prompt: "paint",
      options: [
        { id: "heal", effect: [{ op: "set_resource", key: "charge", val: 1 }] },
        { id: "buff", effect: [{ op: "add_status", status: "Buffed", target: "self" }] },
      ],
    };
    const r = interpretEffect([atom], ctx({ state: arena(mech("A")), self: "A", target: "A", dice: [], extra: { choices: { choose: () => "buff" } } }));
    expect(r.steps).toEqual([{ op: "status_add", target: "A", status: "Buffed", source: "A" }]);
  });
});

// ── `choose_target` actor-routing ─────────────────────────────────────────────────
//
// The hacker talent's "take 2 Heat OR be pushed 3 spaces, TARGET'S choice" gate — a `choose`
// atom whose decision belongs to the resolution's TARGET, not the acting attacker. Proves the
// NEW `atom.actor` field at the interpret layer: an unanswered choice's thrown
// `NeedsDecisionSignal` carries `who` routed to the target when `actor: "target"`, and stays
// UNROUTED (no `who` at all) for the omitted/`"attacker"` default — byte-compatible with every
// `choose` site authored before this field existed (Invade/Custom Paint Job/Ram all resolve to
// the acting attacker unchanged; the resolver's own catch sites default `sig.who ?? attacker.id`).
describe("choose_target actor-routing — an unanswered choose's NeedsDecisionSignal.who", () => {
  function interactiveCtx(self: string, target: string, answer?: string): EffectContext {
    return {
      state: arena(mech(self), mech(target)),
      actors: { self, target, attacker: self },
      dice: scriptedDiceSource([]),
      choices: { requireAnswer: true, choose: (_prompt, ids) => (answer !== undefined && ids.includes(answer) ? answer : undefined) },
    };
  }

  test("default (actor omitted) throws with NO `who` at all — unchanged from every pre-existing choose site", () => {
    const atom: EffectAtom = {
      op: "choose",
      prompt: "hacker:heat_or_push",
      options: [{ id: "heat", effect: [] }, { id: "push", effect: [] }],
    };
    let thrown: unknown;
    try {
      interpretEffect([atom], interactiveCtx("A", "B"));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    expect((thrown as NeedsDecisionSignal).who).toBeUndefined();
  });

  test('actor: "attacker" (explicit) is identical to the default — no `who`', () => {
    const atom: EffectAtom = {
      op: "choose",
      prompt: "hacker:heat_or_push",
      actor: "attacker",
      options: [{ id: "heat", effect: [] }, { id: "push", effect: [] }],
    };
    let thrown: unknown;
    try {
      interpretEffect([atom], interactiveCtx("A", "B"));
    } catch (e) {
      thrown = e;
    }
    expect((thrown as NeedsDecisionSignal).who).toBeUndefined();
  });

  test('actor: "target" routes the NeedsDecisionSignal.who to the resolved target id', () => {
    const atom: EffectAtom = {
      op: "choose",
      prompt: "hacker:heat_or_push",
      actor: "target",
      options: [{ id: "heat", effect: [] }, { id: "push", effect: [] }],
    };
    let thrown: unknown;
    try {
      interpretEffect([atom], interactiveCtx("A", "B"));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    const sig = thrown as NeedsDecisionSignal;
    expect(sig.who).toBe("B"); // the TARGET, not the attacker "A"
    expect(sig.promptId).toBe("hacker:heat_or_push");
    expect(sig.options).toEqual([{ id: "heat", label: "heat" }, { id: "push", label: "push" }]);
  });

  test('actor: "target" with a RECORDED answer resolves against it normally — the atom runs the picked option, no halt', () => {
    const atom: EffectAtom = {
      op: "choose",
      prompt: "hacker:heat_or_push",
      actor: "target",
      options: [
        { id: "heat", effect: [{ op: "add_status", status: "Marked", target: "target" }] },
        { id: "push", effect: [{ op: "add_status", status: "Buffed", target: "target" }] },
      ],
    };
    // The recorded answer is keyed by PROMPT, exactly like an attacker-routed choose — the
    // `actor` field only changes WHO gets asked when unanswered, never the atom's own
    // self ("A", the attacker)/target ("B") frame for the effects the picked option runs.
    const r = interpretEffect([atom], interactiveCtx("A", "B", "push"));
    expect(r.steps).toEqual([{ op: "status_add", target: "B", status: "Buffed", source: "A" }]);
  });

  test('no bound target in scope (actor: "target" but ctx.actors.target is undefined) falls through unrouted rather than crashing', () => {
    const atom: EffectAtom = {
      op: "choose",
      prompt: "hacker:heat_or_push",
      actor: "target",
      options: [{ id: "heat", effect: [] }, { id: "push", effect: [] }],
    };
    const c: EffectContext = {
      state: arena(mech("A")),
      actors: { self: "A" }, // no target bound at all
      dice: scriptedDiceSource([]),
      choices: { requireAnswer: true, choose: () => undefined },
    };
    let thrown: unknown;
    try {
      interpretEffect([atom], c);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(NeedsDecisionSignal);
    expect((thrown as NeedsDecisionSignal).who).toBeUndefined();
  });
});

// ── the resolution-scoped fact ledger ─────────────────────────────────────────────
//
// The substrate closing t_walking_armory:1's `intra_resolution_choice_correlation` gap
// (`git show 4a83ea50:packs/core-rulebook/entries/talents/t_walking_armory:1/candidate.json`): within one `resolve()` call, `on_attack_declared` fires BEFORE the
// roll and `on_hit`/`on_miss` fire AFTER, but both read the identical, unmutated entry
// `state` — a marker-status relay (Steady-Aim/Crack-Shot) only works because ITS two
// reads are SEPARATE `resolve()` calls with a real state-write in between. These tests
// prove the ledger closes that gap AT THE ENGINE LEVEL: `interpretChoose` records a
// `choose` atom's actual decision onto a shared `ResolutionLedger`, and a LATER,
// SEPARATELY-CONSTRUCTED `EffectContext`/`PredicateContext` sharing the SAME ledger
// object can read it back via the `chose` predicate — exactly the shape two different
// trigger-bus fire points (`on_attack_declared` then `on_hit`) have within one `resolve()`.
describe("resolution-scoped fact ledger — interpretChoose records, a LATER context reads (LL0 DSL Primitives V, P1)", () => {
  test("a recorded choice is written onto the ledger under the atom's own prompt", () => {
    const ledger = createResolutionLedger("refuses");
    const atom: EffectAtom = {
      op: "choose",
      prompt: "walking_armory:ammo",
      options: [
        { id: "thumper", effect: [] },
        { id: "mag", effect: [] },
      ],
    };
    interpretEffect([atom], ctx({ state: arena(mech("A")), self: "A", target: "A", dice: [], extra: { ledger, choices: { choose: () => "mag" } } }));
    expect(ledger.choices).toEqual({ "walking_armory:ammo": "mag" });
  });

  test("an UNANSWERED choose still records its silent first-option default onto the ledger", () => {
    const ledger = createResolutionLedger("refuses");
    const atom: EffectAtom = {
      op: "choose",
      prompt: "walking_armory:ammo",
      options: [
        { id: "thumper", effect: [] },
        { id: "mag", effect: [] },
      ],
    };
    // No `choices` transport at all — the atom silently takes its first option ("thumper").
    interpretEffect([atom], ctx({ state: arena(mech("A")), self: "A", target: "A", dice: [], extra: { ledger } }));
    expect(ledger.choices).toEqual({ "walking_armory:ammo": "thumper" });
  });

  test("a LATER, separately-built PredicateContext sharing the SAME ledger reads the earlier choice back via `chose`", () => {
    const ledger = createResolutionLedger("refuses");
    const chooseAtom: EffectAtom = {
      op: "choose",
      prompt: "walking_armory:ammo",
      options: [{ id: "thumper", effect: [] }, { id: "mag", effect: [] }],
    };
    const state = arena(mech("A"));
    // Fire point ONE (mirrors `on_attack_declared`): a fresh EffectContext, the choose runs.
    interpretEffect([chooseAtom], ctx({ state, self: "A", target: "A", dice: [], extra: { ledger, choices: { choose: () => "thumper" } } }));
    // Fire point TWO (mirrors a LATER `on_hit`/a pre-roll modifier fold): a BRAND NEW,
    // independently-built PredicateContext — the only thing it shares with fire point one
    // is the SAME ledger object reference (never the same EffectContext instance).
    const laterPctx: PredicateContext = { state, actors: { self: "A" }, chosen: ledger.choices };
    expect(evaluatePredicate({ op: "chose", key: "walking_armory:ammo", value: "thumper" }, laterPctx)).toBe(true);
    expect(evaluatePredicate({ op: "chose", key: "walking_armory:ammo", value: "mag" }, laterPctx)).toBe(false);
  });

  test("control: a DIFFERENT declared choice reads back as a DIFFERENT fact — no cross-talk between options", () => {
    const ledger = createResolutionLedger("refuses");
    const chooseAtom: EffectAtom = {
      op: "choose",
      prompt: "walking_armory:ammo",
      options: [{ id: "thumper", effect: [] }, { id: "mag", effect: [] }],
    };
    const state = arena(mech("A"));
    interpretEffect([chooseAtom], ctx({ state, self: "A", target: "A", dice: [], extra: { ledger, choices: { choose: () => "mag" } } }));
    const laterPctx: PredicateContext = { state, actors: { self: "A" }, chosen: ledger.choices };
    expect(evaluatePredicate({ op: "chose", key: "walking_armory:ammo", value: "mag" }, laterPctx)).toBe(true);
    expect(evaluatePredicate({ op: "chose", key: "walking_armory:ammo", value: "thumper" }, laterPctx)).toBe(false);
  });

  test("absent ledger / absent key reads `chose` as false (the closed absent-means-false convention)", () => {
    const state = arena(mech("A"));
    const noLedgerCtx: PredicateContext = { state, actors: { self: "A" } };
    expect(evaluatePredicate({ op: "chose", key: "walking_armory:ammo", value: "thumper" }, noLedgerCtx)).toBe(false);
    const emptyLedgerCtx: PredicateContext = { state, actors: { self: "A" }, chosen: {} };
    expect(evaluatePredicate({ op: "chose", key: "walking_armory:ammo", value: "thumper" }, emptyLedgerCtx)).toBe(false);
  });

  test("predicateContextFrom projects the ledger onto `chosen` so a `triggered` clause's own condition can read it", () => {
    const ledger = createResolutionLedger("refuses");
    ledger.choices["walking_armory:ammo"] = "thumper";
    const effectCtx = ctx({ state: arena(mech("A")), self: "A", target: "A", dice: [], extra: { ledger } });
    const pctx = predicateContextFrom(effectCtx);
    expect(evaluatePredicate({ op: "chose", key: "walking_armory:ammo", value: "thumper" }, pctx)).toBe(true);
  });
});

// ── the trigger bus ─────────────────────────────────────────────────────────────

describe("trigger bus (D8)", () => {
  test("fireTrigger gathers on_hit handlers and interprets them in order", () => {
    const s = arena(mech("A"), mech("B"));
    const handlers = seedHandlers({ state: s, attackerId: "A", weapon: CONCUSSION_MISSILES.id, overlay: OVERLAY_WITH_CM });
    const r = fireTrigger("attack", staticHandlers(handlers), {
      state: s,
      primaryTarget: "B",
      attacker: "A",
      dice: scriptedDiceSource([8]), // save d20=8 vs dc → fail
      defaultSaveDc: 11,
      // The clause's `match: { hit: true }` needs a real resolved-hit event to pass.
      event: { family: "attack", hit: true },
    });
    expect(r.steps).toEqual([
      { op: "save", actor: "B", against: "hull", d20: 8, accuracy: 0, bonus: 0, total: 8, dc: 11, result: "fail" },
      { op: "status_add", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);
  });

  test("generation order: initiative, then priority (higher first), then gather order", () => {
    // A before B in initiative; two handlers each, with priorities. Expect A's
    // higher-priority first, then A's lower, then B's higher, then B's lower.
    const s = arena(mech("A"), mech("B"));
    const mk = (src: string, status: string, priority: number): Handler => ({
      source: src,
      effect: { kind: "triggered", on: "start_turn", priority, effect: [{ op: "add_status", status, target: "self" }] },
    });
    const handlers = [mk("B", "B-lo", 0), mk("A", "A-lo", 0), mk("A", "A-hi", 5), mk("B", "B-hi", 5)];
    const r = fireTrigger("start_turn", staticHandlers(handlers), { state: s, dice: scriptedDiceSource([]), event: { family: "start_turn" } });
    expect(r.steps.map((st) => (st.op === "status_add" ? st.status : st.op))).toEqual(["A-hi", "A-lo", "B-hi", "B-lo"]);
  });

  test("a handler whose condition fails does not fire", () => {
    const s = arena(mech("A"), mech("B"));
    const handler: Handler = {
      source: "A",
      effect: {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", hit: true },
        condition: { op: "has_status", who: "target", status: "Lock On" },
        effect: [{ op: "add_status", status: "Shredded", target: "target" }],
      },
    };
    // A resolved-hit event so `match: { hit: true }` passes and the test genuinely exercises
    // the `condition` gate below it, not `match`.
    const r = fireTrigger("attack", staticHandlers([handler]), {
      state: s,
      primaryTarget: "B",
      attacker: "A",
      dice: scriptedDiceSource([]),
      event: { family: "attack", hit: true },
    });
    expect(r.steps).toEqual([]);
  });

  // ── attack-fact-gated triggered clauses (`trigger-event-families` re-key) ───────────────
  //
  // The old `weapon_type`/`weapon_mount_class`/`first_attack_this_turn`/`ranged_attack`/
  // `tech_attack` predicate ops (and the `condition`-gate bug-fix + lifecycle-fire over-reach
  // guard they used to prove) are retired — these facts are now native `match` fields on the
  // attack-family event (`weaponType`/`mount`/`firstAttackThisTurn`/`ranged`/`tech`), evaluated
  // by `family.ts`'s `evaluateMatch` and covered there (`family.test.ts`, including a
  // wrong-family `match` never matching). A `triggered` clause reaching `match` through
  // `fireTrigger`'s real `FireContext.event` is proven above ("a handler whose condition fails
  // does not fire" et al., all supplying `event: {family: "attack", ...}`) and by
  // `resolve.p2Primitives.test.ts`'s real on-hit `match.natural20` case.
});

// ── the duration bus ────────────────────────────────────────────────────────────

describe("duration bus (D7)", () => {
  test("a target_next_turn_end status expires when the carrier's turn ends", () => {
    const b = mech("B");
    b.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }];
    const s = arena(mech("A"), b);
    const steps = statusCleanupSteps(s, { kind: "turn_end", combatant: "B", turnOrdinal: 0 });
    expect(steps).toEqual([{ op: "status_remove", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }]);
  });

  test("it does NOT expire on a DIFFERENT combatant's turn end", () => {
    const b = mech("B");
    b.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "A" }];
    const s = arena(mech("A"), b);
    expect(statusCleanupSteps(s, { kind: "turn_end", combatant: "A", turnOrdinal: 0 })).toEqual([]);
  });

  test("source_next_turn_end keys off the source, end_of_round off the round", () => {
    const b = mech("B");
    b.statuses = [
      { name: "Tethered", expiry: { kind: "turn", edge: "end", who: "source" }, source: "A" },
      { name: "Smoked", expiry: { kind: "end_of_round" } },
    ];
    const s = arena(mech("A"), b);
    expect(statusCleanupSteps(s, { kind: "turn_end", combatant: "A", turnOrdinal: 0 })).toEqual([
      { op: "status_remove", target: "B", status: "Tethered", expiry: { kind: "turn", edge: "end", who: "source" }, source: "A" },
    ]);
    expect(statusCleanupSteps(s, { kind: "round_end" })).toEqual([
      { op: "status_remove", target: "B", status: "Smoked", expiry: { kind: "end_of_round" } },
    ]);
  });

  test("until_removed never auto-expires", () => {
    const b = mech("B");
    b.statuses = [{ name: "Jammed", expiry: { kind: "until_removed" } }];
    const s = arena(mech("A"), b);
    expect(statusCleanupSteps(s, { kind: "turn_end", combatant: "B", turnOrdinal: 0 })).toEqual([]);
    expect(statusCleanupSteps(s, { kind: "round_end" })).toEqual([]);
  });
});

// ── modifier folding ────────────────────────────────────────────────────────────

describe("modifier folding (D3)", () => {
  test("Impaired folds −1 attacker accuracy off the carrier's statuses", () => {
    const a = mech("A");
    a.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" } }];
    const s = arena(a, mech("B"));
    const mods = seedModifiers(s, "A");
    const sum = foldModifiers(mods, "attacker", attackPredicateContext({ state: s, attacker: "A", target: "B" }));
    expect(sum.attackerAccuracy).toBe(-1);
  });

  test("Lock On folds +1 target accuracy + consume-on-hit off the target's statuses", () => {
    const b = mech("B");
    b.statuses = [{ name: "Lock On", expiry: { kind: "until_removed" } }];
    const s = arena(mech("A"), b);
    const mods = seedModifiers(s, "B");
    const sum = foldModifiers(mods, "target", attackPredicateContext({ state: s, attacker: "A", target: "B" }));
    expect(sum.targetAccuracy).toBe(1);
    expect(sum.consumeOnHit).toEqual(["Lock On"]);
  });
});

// ── predicate evaluator spot-checks ──────────────────────────────────────────────

describe("predicate evaluator", () => {
  test("resource + stat compares, and/or/not composition", () => {
    const a = mech("A");
    a.current = { ...a.current, hp: 3, resources: { charge: 2 } };
    const s = arena(a, mech("B"));
    const pctx: PredicateContext = { state: s, actors: { self: "A", target: "B", attacker: "A" } };
    expect(evaluatePredicate({ op: "resource", who: "self", key: "charge", cmp: ">=", value: 2 }, pctx)).toBe(true);
    expect(evaluatePredicate({ op: "stat", who: "self", stat: "hp", cmp: "<", value: 5 }, pctx)).toBe(true);
    expect(
      evaluatePredicate(
        { op: "and", preds: [{ op: "stat", who: "self", stat: "hp", cmp: "<", value: 5 }, { op: "not", pred: { op: "has_status", who: "self", status: "Impaired" } }] },
        pctx,
      ),
    ).toBe(true);
  });

  // `has_capability` dispatches on capability PRESENCE (never `kind`): a mech (real
  // `base.maxHeat`) reads true, a heatless combatant (`maxHeat` omitted — the
  // pilot-on-foot/object/Biological shape) reads false. The sanctioned replacement for a
  // `stat maxHeat`-style null-sentinel workaround.
  test("has_capability \"heatTrack\" is true for a mech, false for a heatless combatant", () => {
    const heated = mech("A");
    const heatless = mech("B", { maxHeat: undefined });
    const s = arena(heated, heatless);
    const pctxHeated: PredicateContext = { state: s, actors: { self: "A" } };
    const pctxHeatless: PredicateContext = { state: s, actors: { self: "B" } };
    expect(evaluatePredicate({ op: "has_capability", who: "self", capability: "heatTrack" }, pctxHeated)).toBe(true);
    expect(evaluatePredicate({ op: "has_capability", who: "self", capability: "heatTrack" }, pctxHeatless)).toBe(false);
  });
});

// ── North Star: the full Concussion Missiles path, atom-driven ─────────────────

describe("Concussion Missiles North Star (atom data path)", () => {
  test("on_hit force_save fail → Impaired (target_next_turn_end); the modifier then bites; the bus expires it", () => {
    // Setup: A (attacker) fires Concussion Missiles at B. B's save bonus 0, save d20=7 → fail.
    const b = mech("B");
    let s = arena(mech("A"), b);

    // 1. on_hit fires the weapon's triggered force_save (Hull) → fail → add Impaired.
    const onHit = fireTrigger("attack", staticHandlers(seedHandlers({ state: s, attackerId: "A", weapon: CONCUSSION_MISSILES.id, overlay: OVERLAY_WITH_CM })), {
      state: s,
      primaryTarget: "B",
      attacker: "A",
      dice: scriptedDiceSource([7]),
      defaultSaveDc: 11,
      event: { family: "attack", hit: true },
    });
    expect(onHit.steps).toEqual([
      { op: "save", actor: "B", against: "hull", d20: 7, accuracy: 0, bonus: 0, total: 11 - 4, dc: 11, result: "fail" },
      { op: "status_add", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" },
    ]);

    // Fold those steps onto state (rules-free) to model the resolution landing.
    s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: ACTOR, steps: onHit.steps, kind: "attack" })).state;
    expect(s.combatants.B!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" }]);

    // 2. The Impaired modifier now bites B's next attack: fold B's modifiers → −1 accuracy.
    const sum = foldModifiers(seedModifiers(s, "B"), "attacker", attackPredicateContext({ state: s, attacker: "B", target: "A" }));
    expect(sum.attackerAccuracy).toBe(-1);

    // 3. The first-turn punt fix: B's turn_end
    // carrying the SAME turnOrdinal (0) it was applied on must NOT expire it — this is exactly
    // the bug the `appliedTurn` stamp fixes, now that `add_status` stamps it explicitly.
    const sameTurn = statusCleanupSteps(s, { kind: "turn_end", combatant: "B", turnOrdinal: 0 });
    expect(sameTurn).toEqual([]);

    // 4. The duration bus expires it at the end of B's GENUINELY next turn (a later turnOrdinal).
    const expire = statusCleanupSteps(s, { kind: "turn_end", combatant: "B", turnOrdinal: 1 });
    expect(expire).toEqual([{ op: "status_remove", target: "B", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "A" }]);
    s = unwrap(applyEncounter(s, { type: "apply_resolved", actorId: ACTOR, steps: expire, kind: "expire" })).state;
    expect(s.combatants.B!.statuses).toEqual([]);
  });
});
