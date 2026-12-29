/**
 * Overlay-loader tests. Covers: the deep `{VAL}` substitution (`bindEntry`); the id-keyed
 * load + merge precedence (`loadOverlay`); the gather seam off frozen combatants
 * (`gatherHandlers` for on_hit/on_crit, `gatherModifiers` off statuses,
 * `gatherWeaponModifiers` binding a weapon's `{VAL}` tag templates); and the pilot-gear
 * effect-gather vector — `combatantEffectIds` merging `pilotGearEffectIds`
 * into the same flat id list `gatherPilotHandlers` walks for talents/core bonuses.
 */
import { describe, expect, test } from "bun:test";
import { unwrap } from "@lancer-vtt/shared";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import type { OverlayEntry } from "./atoms";
import {
  bindEntry,
  isTemplatePlaceholder,
  loadOverlay,
  gatherHandlers,
  gatherModifiers,
  gatherWeaponModifiers,
  gatherPilotHandlers,
  gatherSystemHandlers,
  gatherActions,
  combatantEffectIds,
  carriesOverlayStatus,
} from "./loader";
import { foldModifiers, attackPredicateContext } from "./modifiers";

function mech(id: string, statuses: Combatant["statuses"] = []): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1},
    current: { hp: 10, heat: 0 },
    statuses,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

describe("E3 `{VAL}` template binding (D7)", () => {
  test("isTemplatePlaceholder recognizes {VAL} and {VAL:key}, not literals", () => {
    expect(isTemplatePlaceholder("{VAL}")).toBe(true);
    expect(isTemplatePlaceholder("{VAL:range}")).toBe(true);
    expect(isTemplatePlaceholder("VAL")).toBe(false);
    expect(isTemplatePlaceholder(2)).toBe(false);
    expect(isTemplatePlaceholder("knockback")).toBe(false);
  });

  test("bindEntry substitutes the default {VAL} from the binding", () => {
    const tmpl: OverlayEntry = {
      id: "tg_accurate",
      effects: [{ kind: "modifier", mod: { attackerAccuracy: "{VAL}" as unknown as number } }],
    };
    const bound = bindEntry(tmpl, { VAL: 3 });
    expect(bound.effects[0]).toEqual({ kind: "modifier", mod: { attackerAccuracy: 3 } });
    // The template itself is untouched (pure substitution).
    expect(tmpl.effects[0]).toEqual({ kind: "modifier", mod: { attackerAccuracy: "{VAL}" as unknown as number } });
  });

  test("bindEntry binds a nested {VAL} in a tag rider", () => {
    const tmpl: OverlayEntry = {
      id: "tg_knockback",
      effects: [{ kind: "modifier", mod: { tag: { name: "knockback", val: "{VAL}" as unknown as number } } }],
    };
    expect(bindEntry(tmpl, { VAL: 2 }).effects[0]).toEqual({ kind: "modifier", mod: { tag: { name: "knockback", val: 2 } } });
  });

  test("an unbound {VAL} defaults to 0 (honest no-op, never a crash)", () => {
    const tmpl: OverlayEntry = {
      id: "tg_accurate",
      effects: [{ kind: "modifier", mod: { attackerAccuracy: "{VAL}" as unknown as number } }],
    };
    expect(bindEntry(tmpl, {}).effects[0]).toEqual({ kind: "modifier", mod: { attackerAccuracy: 0 } });
  });

  test("a named {VAL:key} binds from its key", () => {
    const tmpl: OverlayEntry = {
      id: "x",
      effects: [{ kind: "modifier", mod: { attackerAccuracy: "{VAL:acc}" as unknown as number } }],
    };
    expect(bindEntry(tmpl, { acc: 5 }).effects[0]).toEqual({ kind: "modifier", mod: { attackerAccuracy: 5 } });
  });
});

describe("E3 loadOverlay (D2 — id-keyed merge at load)", () => {
  const a: OverlayEntry = { id: "x", effects: [{ kind: "modifier", mod: { attackerAccuracy: 1 } }] };
  const b: OverlayEntry = { id: "y", effects: [{ kind: "modifier", mod: { attackerAccuracy: 2 } }] };

  test("keys entries by id", () => {
    const o = loadOverlay([a, b]);
    expect(o.x).toBe(a);
    expect(o.y).toBe(b);
  });

  test("a later entry with the same id overrides (last wins — pack over core)", () => {
    const override: OverlayEntry = { id: "x", effects: [{ kind: "modifier", mod: { attackerAccuracy: 99 } }] };
    expect(loadOverlay([a, override]).x).toBe(override);
  });
});

describe("E3 gather seam (off frozen combatants)", () => {
  const overlay = loadOverlay([
    {
      id: "mw_pk",
      effects: [
        { kind: "triggered", on: "attack", match: { family: "attack", crit: true }, effect: [{ op: "add_status", status: "Prone", target: "target" }] },
        { kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "add_status", status: "Impaired", target: "target" }] },
      ],
    },
    { id: "Impaired", effects: [{ kind: "modifier", mod: { attackerAccuracy: -1 } }] },
    { id: "tg_accurate", effects: [{ kind: "modifier", mod: { attackerAccuracy: "{VAL}" as unknown as number } }] },
  ]);

  // `gatherHandlers` filters by FAMILY, not per-point — a weapon's crit-scoped AND
  // hit-scoped clauses both come back from ONE `family: "attack"` gather (the fine-grained
  // hit-vs-crit discrimination lives on each handler's own `.effect.match`, evaluated at
  // FIRE time by `fireTrigger`, not at gather time).
  test("gatherHandlers filters by trigger family — both this weapon's attack-family clauses come back together", () => {
    const s = arena(mech("A"), mech("B"));
    const handlers = gatherHandlers({ state: s, attackerId: "A", weapon: { id: "mw_pk" }, overlay, family: "attack" });
    expect(handlers).toHaveLength(2);
    expect(handlers.map((h) => h.effect.match)).toEqual([
      { family: "attack", crit: true },
      { family: "attack", hit: true },
    ]);
    expect(handlers[0]!.source).toBe("A");
  });

  test("gatherHandlers returns nothing for an unmodeled weapon", () => {
    const s = arena(mech("A"), mech("B"));
    expect(gatherHandlers({ state: s, attackerId: "A", weapon: { id: "mw_unknown" }, overlay, family: "attack" })).toEqual([]);
    expect(gatherHandlers({ state: s, attackerId: "A", weapon: undefined, overlay, family: "attack" })).toEqual([]);
  });

  test("gatherModifiers binds a status modifier to its carrier", () => {
    const s = arena(mech("A", [{ name: "Impaired", expiry: { kind: "until_removed" } }]), mech("B"));
    const mods = gatherModifiers(s, "A", overlay);
    expect(mods).toHaveLength(1);
    expect(mods[0]).toMatchObject({ name: "Impaired", carrier: "A" });
    const sum = foldModifiers(mods, "attacker", attackPredicateContext({ state: s, attacker: "A", target: "B" }));
    expect(sum.attackerAccuracy).toBe(-1);
  });

  test("gatherWeaponModifiers binds a {VAL} tag template per-weapon", () => {
    const mods = gatherWeaponModifiers("A", { tags: [{ id: "tg_accurate", val: 2 }] }, overlay);
    expect(mods).toHaveLength(1);
    expect(mods[0]!.effect.mod.attackerAccuracy).toBe(2); // bound from the weapon's val
    expect(mods[0]!.name).toBe("tg_accurate");
  });

  test("gatherWeaponModifiers ignores an unmodeled tag", () => {
    expect(gatherWeaponModifiers("A", { tags: [{ id: "tg_unknown", val: 9 }] }, overlay)).toEqual([]);
  });

  test("carriesOverlayStatus is true only for an overlay-modeled status", () => {
    const s = arena(mech("A", [{ name: "Impaired", expiry: { kind: "until_removed" } }, { name: "Stunned", expiry: { kind: "until_removed" } }]));
    expect(carriesOverlayStatus(s, "A", overlay)).toBe(true); // Impaired is modeled
    const s2 = arena(mech("A", [{ name: "Stunned", expiry: { kind: "until_removed" } }]));
    expect(carriesOverlayStatus(s2, "A", overlay)).toBe(false); // Stunned isn't
  });
});

describe("E3 gather seam — pilot-gear effect vector (`ll0-dsl-primitives-6` P2)", () => {
  const pgOverlay = loadOverlay([
    {
      id: "pg_mobility_hardsuit",
      effects: [
        { kind: "triggered", on: "action", effect: [{ op: "add_status", status: "Flying", target: "self" }] },
      ],
    },
  ]);

  test("combatantEffectIds merges pilotEffectIds/frameEffectIds/pilotGearEffectIds/npcFeatureEffectIds, in that order", () => {
    expect(combatantEffectIds({ base: { pilotEffectIds: ["t_x:1"], frameEffectIds: ["frame_y"], pilotGearEffectIds: ["pg_z"], npcFeatureEffectIds: ["npcf_w"] }, statuses: [] })).toEqual(["t_x:1", "frame_y", "pg_z", "npcf_w"]);
    expect(combatantEffectIds({ base: { pilotEffectIds: ["t_x:1"], pilotGearEffectIds: ["pg_z"] }, statuses: [] })).toEqual(["t_x:1", "pg_z"]);
    expect(combatantEffectIds({ base: { pilotGearEffectIds: ["pg_z"] }, statuses: [] })).toEqual(["pg_z"]);
    expect(combatantEffectIds({ base: { npcFeatureEffectIds: ["npcf_w"] }, statuses: [] })).toEqual(["npcf_w"]);
    // The "no gear, no npc-feature ids" shape still compiles (both fields required, both `undefined`).
    expect(combatantEffectIds({ base: { pilotEffectIds: ["t_x:1"], frameEffectIds: ["frame_y"] }, statuses: [] })).toEqual(["t_x:1", "frame_y"]);
    expect(combatantEffectIds({ base: {}, statuses: [] })).toEqual([]);
  });

  test("a spawned combatant's pilotGearEffectIds-borne clause reaches gatherPilotHandlers at its trigger point", () => {
    // Mirrors how a talent/core-bonus id reaches gatherPilotHandlers via base.pilotEffectIds —
    // a pilot-gear id rides the SAME merged list (combatantEffectIds), never a parallel path.
    const c: Combatant = { ...mech("A"), base: { ...mech("A").base, pilotGearEffectIds: ["pg_mobility_hardsuit"] } };
    const ids = combatantEffectIds(c);
    expect(ids).toEqual(["pg_mobility_hardsuit"]);
    const handlers = gatherPilotHandlers({ carrierId: "A", pilotEffectIds: ids, overlay: pgOverlay, family: "action" });
    expect(handlers).toHaveLength(1);
    expect(handlers[0]).toMatchObject({ source: "A", effect: { on: "action" } });
  });

  test("the same pilot-gear clause does NOT fire at an unrelated trigger point", () => {
    const ids = combatantEffectIds({ base: { pilotGearEffectIds: ["pg_mobility_hardsuit"] }, statuses: [] });
    expect(gatherPilotHandlers({ carrierId: "A", pilotEffectIds: ids, overlay: pgOverlay, family: "attack" })).toEqual([]);
  });

  test("a combatant with no pilotGearEffectIds contributes nothing (undefined field, honest no-op)", () => {
    const c = mech("A");
    const ids = combatantEffectIds(c);
    expect(ids).toEqual([]);
    expect(gatherPilotHandlers({ carrierId: "A", pilotEffectIds: ids, overlay: pgOverlay, family: "action" })).toEqual([]);
  });
});

// `resolution-narration` 1.2 tried populating `Handler.name` off `handlersFromRefs` (the
// pilot-effect/system vector reducer) and reverted it: `toHitReactionRegistry.ts`'s
// `compileSelfRoutedMissReactionOffers` reads `h.effect.name ?? h.name ?? h.source` as an
// un-named optional pilot-effect on-miss clause's REACTION-BUDGET key, and that populate would
// have silently renamespaced it from `h.source` (the carrier's own id) to the entity id. This
// pins the non-regression directly on the gather, so it can't rot behind an unrelated call
// chain: `Handler.name` off `gatherPilotHandlers` (and `gatherSystemHandlers`) stays exactly
// `undefined` for a clause that authors no `TriggeredEffect.name` of its own — a display id, if
// one is needed, is `Handler.entityId` instead (a separate field, never read by a
// reaction-budget consumer).
/**
 * **`Handler.name` vs `Handler.entityId` — the pin two lanes moved in opposite directions.**
 *
 * `resolution-narration` 1.2 needed the carrying entity's id for a DISPLAY use
 * (`EffectContext.firing` → `DamageStep.source.name`) and first got it by folding `ref.name` into
 * `Handler.name` inside `handlersFromRefs`. Review rejected that: `toHitReactionRegistry.ts`'s
 * `compileSelfRoutedMissReactionOffers` reads `h.effect.name ?? h.name ?? h.source` as the
 * REACTION-CAP key, so an un-named optional pilot-effect on-miss clause's per-round cap would have
 * silently renamespaced from the carrier's combatant id to the entity id — a live behavior change
 * bought by a display need. The lane added {@link Handler.entityId} instead and pinned
 * `Handler.name` at `undefined` here.
 *
 * `npc-features-fielded-roster` Phase 7.2 then made exactly that fold, deliberately and for its own
 * reasons (a real per-feature reaction-budget key, so two `npcf_*` reactions on one carrier stop
 * colliding on the carrier's combatant id), and shipped it to `main`. The reconcile keeps Phase
 * 7.2's semantics — a cap key its owner moved on purpose is not something a narration lane gets to
 * revert — so this block now pins the CURRENT contract in both directions:
 *
 *   1. `Handler.name` IS the entry id off both pilot and system gathers (Phase 7.2's behavior).
 *   2. `Handler.entityId` carries the same id as a SEPARATE, display-only channel, so the
 *      narrator's `EffectContext.firing` never has to read `name` and therefore never has an
 *      opinion about where the cap key points.
 *
 * The invariant that survives both lanes, and the one worth keeping green: **a display consumer
 * reads `entityId`; only a reaction-budget consumer reads `name`.** If a future change wants a
 * display id off some other handler shape, it adds a field — it does not argue about `name`.
 */
describe("Handler.name / Handler.entityId — the reaction-cap key and the display-only id are separate channels", () => {
  const UNNAMED_ON_MISS_OVERLAY = loadOverlay([
    {
      id: "t_unnamed_on_miss:1",
      effects: [
        {
          kind: "triggered",
          on: "attack",
          optional: true,
          // Deliberately NO `name` — the un-named clause `compileSelfRoutedMissReactionOffers`'s
          // `h.effect.name ?? h.name ?? h.source` fallback exists for.
          match: { family: "attack", hit: false },
          effect: [],
        },
      ],
    },
  ]);

  test("an un-named optional pilot-effect clause: `name` is the entry id (Phase 7.2's cap key), `entityId` the same id for display", () => {
    const handlers = gatherPilotHandlers({ carrierId: "A", pilotEffectIds: ["t_unnamed_on_miss:1"], overlay: UNNAMED_ON_MISS_OVERLAY, family: "attack" });
    expect(handlers).toHaveLength(1);
    // Phase 7.2: the reaction-cap fallback now lands on the entry id one tier earlier than
    // `h.source`. Deliberate, and NOT this lane's to revert.
    expect(handlers[0]!.name).toBe("t_unnamed_on_miss:1");
    // The display-only field carries the same id — and is the ONLY one a display consumer reads.
    expect(handlers[0]!.entityId).toBe("t_unnamed_on_miss:1");
  });

  test("an un-named system clause behaves the same off gatherSystemHandlers — both fields, same id", () => {
    const overlay = loadOverlay([
      { id: "ms_unnamed_on_miss", effects: [{ kind: "triggered", on: "attack", optional: true, match: { family: "attack", hit: false }, effect: [] }] },
    ]);
    const c: Combatant = { ...mech("A"), base: { ...mech("A").base, equippedSystems: [{ id: "ms_unnamed_on_miss", instanceId: "A:sys:0", name: "Unnamed System" }] } };
    const state = arena(c);
    const handlers = gatherSystemHandlers({ state, carrierId: "A", overlay, family: "attack" });
    expect(handlers).toHaveLength(1);
    expect(handlers[0]!.name).toBe("ms_unnamed_on_miss");
    expect(handlers[0]!.entityId).toBe("ms_unnamed_on_miss");
  });

  test("an effect that DOES author its own `name` still wins the cap key — `TriggeredEffect.name` is read first, ahead of either handler field", () => {
    const overlay = loadOverlay([
      { id: "ms_named_on_miss", effects: [{ kind: "triggered", on: "attack", optional: true, name: "Authored Cap Key", match: { family: "attack", hit: false }, effect: [] }] },
    ]);
    const c: Combatant = { ...mech("A"), base: { ...mech("A").base, equippedSystems: [{ id: "ms_named_on_miss", instanceId: "A:sys:0", name: "Named System" }] } };
    const handlers = gatherSystemHandlers({ state: arena(c), carrierId: "A", overlay, family: "attack" });
    expect(handlers).toHaveLength(1);
    expect(handlers[0]!.effect.name).toBe("Authored Cap Key");
    // `entityId` is unmoved by an authored clause name — it is always the CARRYING ENTITY's id,
    // which is exactly why the narrator can rely on it for a stable display source.
    expect(handlers[0]!.entityId).toBe("ms_named_on_miss");
  });
});

/**
 * `gatherActions`' composite `:N` clause indexing. A single overlay
 * entry can carry two DISTINCT `kind:"action"` clauses (the shape `ms_pattern_a_smoke_charges`/
 * `ms_pattern_b_hex_charges` author — one for the grenade, one for the mine); `:N` selects
 * ONLY the Nth one when the composite id resolves via the bare-id FALLBACK. A bare id, an
 * unparseable suffix, or an id that hits the overlay DIRECTLY (a pilot-effect rank id like
 * `t_x:1`, whose `:N` is a RANK, never an action-array index) all return EVERY
 * `kind:"action"` clause instead.
 */
describe("E3 gatherActions — composite `:N` clause indexing (`decisions/0123`)", () => {
  const TWO_CLAUSE = "sys_two_clause";
  const twoClauseOverlay = loadOverlay([
    {
      id: TWO_CLAUSE,
      effects: [
        { kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Clause0Fired", target: "self" }] },
        { kind: "action", activation: "quick", effect: [{ op: "add_status", status: "Clause1Fired", target: "self" }] },
      ],
    },
    // A direct-keyed entry whose OWN id carries a colon — the pilot-effect-rank shape
    // (`t_crack_shot:1`). It must resolve via the EXACT-match branch, never the bare-fallback
    // indexing branch, even though it superficially looks like a composite id.
    {
      id: "t_x:1",
      effects: [
        { kind: "action", activation: "quick", effect: [{ op: "add_status", status: "RankFired", target: "self" }] },
      ],
    },
    // A bare seed/intrinsic action (no colon at all) — `brace`'s shape.
    {
      id: "brace_like",
      effects: [
        { kind: "action", activation: "quick", effect: [{ op: "add_status", status: "BraceFired", target: "self" }] },
      ],
    },
  ]);

  test("composite `:0` selects ONLY the first clause", () => {
    const gathered = gatherActions({ ownerId: "A", entityId: `${TWO_CLAUSE}:0`, overlay: twoClauseOverlay });
    expect(gathered).toHaveLength(1);
    expect(gathered[0]!.effect.effect).toEqual([{ op: "add_status", status: "Clause0Fired", target: "self" }]);
  });

  test("composite `:1` selects ONLY the second clause — the OTHER direction, the one a broken build would silently skip", () => {
    const gathered = gatherActions({ ownerId: "A", entityId: `${TWO_CLAUSE}:1`, overlay: twoClauseOverlay });
    expect(gathered).toHaveLength(1);
    expect(gathered[0]!.effect.effect).toEqual([{ op: "add_status", status: "Clause1Fired", target: "self" }]);
  });

  test("ROW SEPARATION, both directions: firing `:0` never resolves `:1`'s clause, and firing `:1` never resolves `:0`'s", () => {
    const clause0 = gatherActions({ ownerId: "A", entityId: `${TWO_CLAUSE}:0`, overlay: twoClauseOverlay });
    const clause1 = gatherActions({ ownerId: "A", entityId: `${TWO_CLAUSE}:1`, overlay: twoClauseOverlay });
    const statusesOf = (g: typeof clause0) => g.flatMap((a) => a.effect.effect.map((e) => (e as { status?: string }).status));
    expect(statusesOf(clause0)).toEqual(["Clause0Fired"]);
    expect(statusesOf(clause0)).not.toContain("Clause1Fired");
    expect(statusesOf(clause1)).toEqual(["Clause1Fired"]);
    expect(statusesOf(clause1)).not.toContain("Clause0Fired");
  });

  test("an out-of-range `:N` returns [] — honest degrade, not a crash or a wraparound", () => {
    expect(gatherActions({ ownerId: "A", entityId: `${TWO_CLAUSE}:5`, overlay: twoClauseOverlay })).toEqual([]);
  });

  test("BARE-ID FALLBACK: an unparseable/no-colon id still returns ALL clauses — today's behavior, preserved exactly", () => {
    const gathered = gatherActions({ ownerId: "A", entityId: "brace_like", overlay: twoClauseOverlay });
    expect(gathered).toHaveLength(1);
    expect(gathered[0]!.effect.effect).toEqual([{ op: "add_status", status: "BraceFired", target: "self" }]);
  });

  test("DIRECT-MATCH ids with a colon (a pilot-effect rank shape) are NEVER indexed — `:1` here is a RANK, not a clause selector", () => {
    const gathered = gatherActions({ ownerId: "A", entityId: "t_x:1", overlay: twoClauseOverlay });
    expect(gathered).toHaveLength(1); // returns its one clause via exact-match return-all, not index selection
    expect(gathered[0]!.effect.effect).toEqual([{ op: "add_status", status: "RankFired", target: "self" }]);
  });

  test("a bare id resolving via the OLD (pre-composite) fallback with only ONE clause is unaffected — every live single-clause composite still resolves at `:0`", () => {
    // Most items with an authored action clause have exactly one `actions[]` entry, so their
    // composite is always `:0` — identical to return-all for a single-clause entry. A
    // single-clause overlay proves that equivalence directly.
    const singleClauseOverlay = loadOverlay([
      { id: "sys_one_clause", effects: [{ kind: "action", activation: "quick", effect: [{ op: "add_status", status: "OnlyFired", target: "self" }] }] },
    ]);
    const viaIndex = gatherActions({ ownerId: "A", entityId: "sys_one_clause:0", overlay: singleClauseOverlay });
    const viaBare = gatherActions({ ownerId: "A", entityId: "sys_one_clause", overlay: singleClauseOverlay });
    expect(viaIndex).toHaveLength(1);
    expect(viaBare).toHaveLength(1);
    expect(viaIndex[0]!.effect.effect).toEqual(viaBare[0]!.effect.effect);
  });
});
