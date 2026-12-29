import { describe, expect, test } from "bun:test";
import {
  CURRENT_ENCOUNTER_SCHEMA_VERSION,
  ENCOUNTER_SCHEMA_FOLDS,
  MIN_LOADABLE_ENCOUNTER_SCHEMA_VERSION,
  emptyEncounter,
  loadEncounter,
  migrate,
} from "./migrate";
import type {
  ActivationState,
  AttackLock,
  Combatant,
  EncounterState,
  FlightHeading,
  StatusExpiry,
  StatusInstance,
  Turn,
  TurnBudget,
} from "./types";
import { hexCell } from "./types";
import { customTerrainCell } from "./terrain";

describe("emptyEncounter", () => {
  test("stamps the current schema version", () => {
    expect(emptyEncounter("e", "n").schemaVersion).toBe(CURRENT_ENCOUNTER_SCHEMA_VERSION);
  });
});

describe("migrate (seam + v1->v2 status transform)", () => {
  test("garbage / null -> empty encounter at current version", () => {
    expect(migrate(null, "fid", "fname")).toEqual(emptyEncounter("fid", "fname"));
    expect(migrate(42, "fid", "fname")).toEqual(emptyEncounter("fid", "fname"));
  });

  test("a current-version blob round-trips (identity for empty data)", () => {
    const s = emptyEncounter("e", "n");
    expect(migrate(s, "fid", "fname")).toEqual(s);
  });

  test("re-stamps version + fills defaults for a partial blob", () => {
    const out = migrate({ id: "e2", name: "Half" }, "fid", "fname");
    expect(out.schemaVersion).toBe(CURRENT_ENCOUNTER_SCHEMA_VERSION);
    expect(out.id).toBe("e2");
    expect(out.combatants).toEqual({});
    expect(out.order).toEqual([]);
    expect(out.activation.round).toBe(1);
    expect(out.activation.turn).toEqual({ phase: "idle" });
  });

  // v11 — the environment/hazard tag round-trips through persistence exactly like every
  // other additive/optional field this file folds.
  test("a stored known environment carries through", () => {
    const out = migrate({ id: "e", name: "n", environment: "zero_g" }, "fid", "fname");
    expect(out.environment).toBe("zero_g");
  });

  test("a blob predating environments (field absent) defaults to no environment", () => {
    const out = migrate({ id: "e2", name: "Half" }, "fid", "fname");
    expect(out.environment).toBeUndefined();
  });

  test("a stray unrecognized environment string is dropped to undefined, not carried through", () => {
    const out = migrate({ id: "e", name: "n", environment: "vacuum" }, "fid", "fname");
    expect(out.environment).toBeUndefined();
  });
});

// v12: the additive `areaEffects` map, same posture as `rooms`/`annotations` — a stored
// map carries through, an absent/garbage field defaults to empty. A single-pass default
// fold, NOT a versioned per-shape ladder (the PilotData roster migration is this
// codebase's one sanctioned exception to the standing no-backward-compat convention;
// this isn't that).
describe("migrate — areaEffects (expiring-cell-effects Phase 2.1, D1, v12)", () => {
  test("emptyEncounter carries a fresh {} areaEffects map", () => {
    expect(emptyEncounter("e", "n").areaEffects).toEqual({});
  });

  test("a blob predating area effects (field absent) defaults to {}", () => {
    const out = migrate({ id: "e2", name: "Half" }, "fid", "fname");
    expect(out.areaEffects).toEqual({});
  });

  test("a stored areaEffects map carries through unchanged", () => {
    const area = { id: "a1", origin: hexCell(0, 0), shape: "disk" as const, size: 2, grants: "soft_cover" as const, source: "m1", expiry: { kind: "turn", edge: "end", who: "source" } as const, appliedTurn: 0 };
    const out = migrate({ id: "e", name: "n", areaEffects: { a1: area } }, "fid", "fname");
    expect(out.areaEffects).toEqual({ a1: area });
  });

  test("garbage areaEffects (an array, or a non-object) defaults to {} rather than throwing", () => {
    expect(migrate({ id: "e", name: "n", areaEffects: ["not", "a", "map"] }, "fid", "fname").areaEffects).toEqual({});
    expect(migrate({ id: "e", name: "n", areaEffects: "garbage" }, "fid", "fname").areaEffects).toEqual({});
  });
});

describe("migrate — activation.heldActions (prepare-held-actions Phase 1)", () => {
  /** A minimal blob with both reaction ledgers present and no `heldActions`. */
  function noHeldBlob() {
    return {
      schemaVersion: CURRENT_ENCOUNTER_SCHEMA_VERSION,
      id: "old",
      name: "Legacy",
      combatants: {},
      order: ["m1", "m2"],
      activation: {
        round: 2,
        activeSide: "npc",
        activated: ["m1"],
        reactionSlot: { m1: 0, m2: 1 },
        reactionUses: { m1: { overwatch: 1 } },
        turn: { phase: "idle" },
      },
    };
  }

  test("an absent heldActions map defaults to a fresh {}", () => {
    const out = migrate(noHeldBlob(), "fid", "fname");
    expect(out.schemaVersion).toBe(CURRENT_ENCOUNTER_SCHEMA_VERSION);
    expect(out.activation).toEqual({
      round: 2,
      activeSide: "npc",
      activated: ["m1"],
      reactionSlot: { m1: 0, m2: 1 },
      reactionUses: { m1: { overwatch: 1 } },
      actionRoundUses: {},
      turn: { phase: "idle" },
      heldActions: {},
      activationsUsed: {},
      turnOrdinal: 0,
    });
  });

  test("a real heldActions map carries through unchanged", () => {
    const blob = noHeldBlob();
    (blob.activation as Record<string, unknown>).heldActions = {
      m2: { readiedActionId: "skirmish", weapon: "w1", triggerText: "when an ally moves adjacent, fire" },
    };
    const out = migrate(blob, "fid", "fname");
    expect(out.activation.heldActions).toEqual({
      m2: { readiedActionId: "skirmish", weapon: "w1", triggerText: "when an ally moves adjacent, fire" },
    });
  });

  test("a garbage heldActions entry (missing readiedActionId/triggerText) is dropped, not carried", () => {
    const blob = noHeldBlob();
    (blob.activation as Record<string, unknown>).heldActions = {
      m1: { weapon: "w1" }, // missing readiedActionId + triggerText
      m2: { readiedActionId: "boost", triggerText: "when hit, Boost away" }, // valid
    };
    const out = migrate(blob, "fid", "fname");
    expect(out.activation.heldActions).toEqual({
      m2: { readiedActionId: "boost", triggerText: "when hit, Boost away" },
    });
  });
});

describe("migrate — status instances (effects-engine E1, D7)", () => {
  /** A minimal blob with one combatant; each test sets its `statuses`. */
  function statusBlob() {
    return {
      schemaVersion: CURRENT_ENCOUNTER_SCHEMA_VERSION,
      id: "old",
      name: "Legacy",
      combatants: {
        m1: {
          id: "m1",
          kind: "mech",
          name: "Everest",
          base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1 },
          current: { hp: 7, heat: 2 },
          statuses: [{ name: "Impaired", expiry: { kind: "until_removed" } }] as unknown[],
        },
      },
      order: ["m1"],
    };
  }

  test("a combatant with no statuses field migrates to an empty list", () => {
    const blob = statusBlob();
    delete (blob.combatants.m1 as { statuses?: unknown }).statuses;
    const out = migrate(blob, "fid", "fname");
    expect(out.combatants.m1!.statuses).toEqual([]);
  });

  test("an instance list round-trips, coercing an unknown expiry and dropping a bare string", () => {
    const blob = statusBlob();
    (blob.combatants.m1 as { statuses: unknown }).statuses = [
      { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "m2" },
      { name: "Bogus", expiry: "not_a_real_expiry" }, // coerced to until_removed
      "Lock On", // a bare name is not an instance: dropped (the v1 lift was deleted behind the v18 wall)
    ];
    const out = migrate(blob, "fid", "fname");
    expect(out.combatants.m1!.statuses).toEqual([
      { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "m2" },
      { name: "Bogus", expiry: { kind: "until_removed" } },
    ]);
  });

  test("running migrate twice is stable (idempotent on a migrated blob)", () => {
    const once = migrate(statusBlob(), "fid", "fname");
    const twice = migrate(once, "fid", "fname");
    expect(twice).toEqual(once);
  });
});

// `StatusExpiry`'s `save_ends` arm carries an optional `stat` — the HASE axis of the `force_save`
// that caused the status (`decisions/0163` D4). `coerceStatusExpiry` runs on EVERY load, so it
// has to carry a persisted `stat` through or a current instance loses its axis on reload.
describe("migrate — save_ends carries its axis (save-bonus-vs-save-target Phase 3)", () => {
  function combatantWith(expiry: unknown) {
    return {
      id: "mech",
      kind: "mech",
      name: "Everest",
      base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, agility: 2, hull: 3 },
      current: { hp: 10 },
      statuses: [{ name: "Impaired", expiry }],
    };
  }

  function blobWith(expiry: unknown) {
    return {
      schemaVersion: CURRENT_ENCOUNTER_SCHEMA_VERSION,
      id: "old",
      name: "Legacy",
      combatants: { mech: combatantWith(expiry) },
      order: ["mech"],
    };
  }

  test("a `save_ends` carrying `stat` survives the round-trip verbatim (not dropped)", () => {
    const out = migrate(blobWith({ kind: "save_ends", stat: "hull" }), "fid", "fname");
    expect(out.combatants.mech!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "save_ends", stat: "hull" } }]);
  });

  test("a bare pre-existing `save_ends` (no `stat`) lands on the D5 +0 fallback — no axis is invented", () => {
    const out = migrate(blobWith({ kind: "save_ends" }), "fid", "fname");
    expect(out.combatants.mech!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "save_ends" } }]);
  });

  test("a non-string `stat` is dropped, same as any other garbage field in this file", () => {
    const out = migrate(blobWith({ kind: "save_ends", stat: 42 }), "fid", "fname");
    expect(out.combatants.mech!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "save_ends" } }]);
  });

  test("`appliedTurn` survives on an `until_removed` status (COMP/CON Engaged's take-back reads it)", () => {
    const blob = blobWith({ kind: "until_removed" });
    const engaged = { name: "COMP/CON Engaged", expiry: { kind: "until_removed" }, appliedTurn: 3 };
    const out = migrate({ ...blob, combatants: { mech: { ...blob.combatants.mech, statuses: [engaged] } } }, "fid", "fname");
    expect(out.combatants.mech!.statuses).toEqual([{ name: "COMP/CON Engaged", expiry: { kind: "until_removed" }, appliedTurn: 3 }]);
  });

  test("a `movement` expiry (Rapid Burst Jump Jets' one-movement Flying) survives the round-trip, not coerced to until_removed", () => {
    const out = migrate(blobWith({ kind: "movement" }), "fid", "fname");
    expect(out.combatants.mech!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "movement" } }]);
  });

  test("running migrate twice is stable (idempotent) with `stat` carried on both passes", () => {
    const once = migrate(blobWith({ kind: "save_ends", stat: "agility" }), "fid", "fname");
    const twice = migrate(once, "fid", "fname");
    expect(twice).toEqual(once);
    expect(twice.combatants.mech!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "save_ends", stat: "agility" } }]);
  });
});

// The cross-branch schema-collision pin. Two lanes that each bump
// `CURRENT_ENCOUNTER_SCHEMA_VERSION` by one, off the same base, write the SAME one-line edit —
// git merges identical edits silently, producing one version number gating two unrelated folds.
// That has already happened once on this file (`action-ordering-audit` vs
// `save-bonus-vs-save-target`, both 13 -> 14). These three assertions are what make a repeat
// loud: the appended registry entries either conflict textually, or merge into two entries at
// the same version and red `unique`; and `max === CURRENT` forces the append in the first place.
describe("ENCOUNTER_SCHEMA_FOLDS (the schema-collision pin)", () => {
  test("every declared fold version is unique", () => {
    const versions = ENCOUNTER_SCHEMA_FOLDS.map((f) => f.version);
    const dupes = versions.filter((v, i) => versions.indexOf(v) !== i);
    // A duplicate here is the signature of two lanes' folds merging onto one version number.
    expect(dupes).toEqual([]);
  });

  test("the declared folds are strictly ascending in declaration order", () => {
    const versions = ENCOUNTER_SCHEMA_FOLDS.map((f) => f.version);
    for (let i = 1; i < versions.length; i++) {
      expect(versions[i]!).toBeGreaterThan(versions[i - 1]!);
    }
  });

  test("the highest declared fold is the version this build writes", () => {
    // Forces the append: a bump with no matching entry reds here — including a pure tag
    // advance that writes no transform, which is why those are declared too.
    const max = Math.max(...ENCOUNTER_SCHEMA_FOLDS.map((f) => f.version));
    expect(max).toBe(CURRENT_ENCOUNTER_SCHEMA_VERSION);
  });

  test("every fold carries a non-empty description", () => {
    for (const f of ENCOUNTER_SCHEMA_FOLDS) {
      expect(f.fold.length).toBeGreaterThan(0);
    }
  });
});

// ── The totality pin ────────────────────────────────────────────────────────────────────
//
// `decisions/0169` D2: this fixture IS the deliverable, not scaffolding. `migrate()` rebuilds
// `EncounterState` from a hand-enumerated literal, `coerceTurn` rebuilds the `acting` turn the
// same way, and `migrateStatuses` rebuilds each `StatusInstance` the same way again — so an
// optional field missing from one of those three literals is dropped with no type error and no
// test red. Fourteen live fields had accumulated that way.
//
// The suite above (sixty-plus tests at the time) missed every one of them, because its round-trip
// case ("a current-version blob round-trips (identity for empty data)") runs over an EMPTY
// encounter: a fixture with none of the optional fields set cannot observe an optional field
// being dropped. Fixture completeness is the whole game; suite size is no evidence about it.
//
// Two mechanisms, and the pairing is the point:
//   - the `Required<…>` annotations fail to COMPILE when a new optional field is added to any of
//     these types, before a single test runs;
//   - the round-trip assertion then fails until the matching reconstruction literal carries it.
// Every value below is a DISTINGUISHABLE NON-DEFAULT (`gridWidth: 37`, not the inscribed-square
// fallback; `mapRadius: 9`, not `DEFAULT_MAP_RADIUS`; `gridMode: "2d-hex"`, not
// `DEFAULT_GRID_MODE`) so that "the field was dropped and re-defaulted" cannot read as a pass.

/** The `save_ends` expiry arm, pinned so v17's additive `stat` cannot be dropped again. */
const FULL_SAVE_ENDS: Required<Extract<StatusExpiry, { kind: "save_ends" }>> = {
  kind: "save_ends",
  stat: "systems",
};

/**
 * Every optional on `StatusInstance` populated. One instance can carry only one `expiry` arm, so
 * the second status below covers `save_ends.stat`.
 */
const FULL_STATUS: Required<StatusInstance> = {
  name: "Grappled",
  expiry: { kind: "turn", edge: "start", who: "source" },
  source: "c2",
  partner: "c2",
  weapon: "mount0:assault_rifle",
  cause: "tech",
  suspended: true,
  appliedTurn: 7,
  endsOn: [{ on: "damage" }, { on: "move" }],
  ruling: {
    reason: "the catwalk gives way under the bind",
    accuracy: 1,
    extraDamage: { dice: { count: 1, sides: 6 }, amount: 2 },
    verb: "skirmish",
    consumeOnAttack: true,
  },
};

/** A second instance, carrying the `save_ends` arm's axis so v17's `stat` is round-tripped too. */
const SAVE_ENDS_STATUS: StatusInstance = { name: "Slowed", expiry: FULL_SAVE_ENDS };

/**
 * The acting combatant. **Deliberately not `Required<Combatant>`:** `migrateCombatants` SPREADS
 * the combatant (`{ ...combatant, statuses: … }`), so `Combatant`'s own optionals are carried by
 * construction and are not a loss surface — the roster migrator's pattern, and the reason
 * `decisions/0169` says the roster needs no pin at all. The one thing that spread replaces is
 * `statuses`, which IS enumerated, which is why `FULL_STATUS` above is pinned and this is not.
 * Current-shape (v18): the frozen economy is `base.affordances` + `current.affordanceState`,
 * never the five deleted string-keyed maps (`decisions/0176`).
 */
const FULL_COMBATANT: Combatant = {
  id: "c1",
  kind: "mech",
  name: "Everest",
  base: {
    maxHp: 10,
    armor: 1,
    evasion: 8,
    edef: 8,
    speed: 4,
    size: 1,
    allegiance: "pc",
    affordances: [
      {
        key: "granted:sys_personalizations:0",
        source: { kind: "granted", itemId: "sys_personalizations", index: 0 },
        cap: { grain: "round", max: 1 },
        limited: { max: 2, pool: "core_power" },
        recharge: 4,
      },
    ],
  },
  current: {
    hp: 9,
    affordanceState: { "granted:sys_personalizations:0": { uses: 1, discharged: true } },
  },
  statuses: [FULL_STATUS, SAVE_ENDS_STATUS],
  pos: hexCell(0, 0),
};

/** Every optional on `TurnBudget` populated, each distinguishable from its absent-reads-as default. */
const FULL_BUDGET: Required<TurnBudget> = {
  actions: 1,
  move: 3,
  actionUses: { skirmish: 1 },
  protocolUses: { hardpoint_reload: 1 },
  // Distinguishable from `actions`/`move`, so a carried value proves the stored counter won.
  spent: { actions: 1, move: 2 },
};

/**
 * The attack lock, pinned in its own right. `Required<Extract<Turn, …>>` only forces `attack` to
 * be PRESENT — it says nothing about `AttackLock`'s own optionals, so `ordnanceWindow` (the
 * turn-virgin snapshot every continuation shot reads) would not have been covered by writing the
 * lock inline below. `coerceAttackLock` is another enumerated literal, so it is a loss surface
 * like the other three.
 */
const FULL_ATTACK: Required<AttackLock> = {
  action: "barrage",
  weapons: ["mount0:assault_rifle"],
  ordnanceWindow: true,
  mounts: ["mount:0", "mount:1"],
};

/**
 * The flight heading, pinned the same way. `FlightHeading` has no optionals today, so this
 * annotation is preventive — exactly the position `Required<ActivationState>` is in below.
 */
const FULL_HEADING: Required<FlightHeading> = { origin: hexCell(1, 2), dest: hexCell(3, 4) };

/** Every optional on the `acting` arm populated — `attack` and `heading` are the two. */
const FULL_TURN: Required<Extract<Turn, { phase: "acting" }>> = {
  phase: "acting",
  actor: "c1",
  budget: FULL_BUDGET,
  attack: FULL_ATTACK,
  heading: FULL_HEADING,
};

/**
 * `ActivationState` has no optionals today, so `Required<ActivationState>` is identical to
 * `ActivationState` — exactly the position `GameState` is in (see `game/migrate.test.ts`). The
 * annotation is preventive: `migrateActivation` is a hand-enumerated literal too, and it is
 * total only for as long as every field here stays required.
 */
const FULL_ACTIVATION: Required<ActivationState> = {
  round: 4,
  turnOrdinal: 11,
  activeSide: "npc",
  activated: ["c2"],
  reactionSlot: { c1: 0 },
  reactionUses: { c1: { overwatch: 1 } },
  actionRoundUses: { c1: { stabilize: 1 } },
  turn: FULL_TURN,
  heldActions: { c2: { readiedActionId: "skirmish", triggerText: "when it rounds the corner", weapon: "mount1:nexus", mount: "mount1" } },
  activationsUsed: { c2: 1 },
  moveReactionDeclines: [{ watcherId: "c2", moverId: "c1", consumerId: "overwatch" }],
  splitMove: { moverId: "c1", shooterId: "c2", path: [hexCell(0, 0), hexCell(1, 0), hexCell(2, 0)], at: 1, trampled: ["c3"] },
};

/** Every optional on `EncounterState` populated, at the current schema version. */
const FULL: Required<EncounterState> = {
  schemaVersion: CURRENT_ENCOUNTER_SCHEMA_VERSION,
  id: "full",
  name: "Fully Populated",
  combatants: { c1: FULL_COMBATANT },
  order: ["c1"],
  gridMode: "2d-hex",
  mapRadius: 9,
  gridWidth: 37,
  gridHeight: 23,
  terrain: { "0,0": customTerrainCell({ blocksMovement: true, blocksFlight: true, moveCost: 2, blocksSight: true, cover: "hard", dangerous: true }) },
  edges: { "0,0|1,0": { blocksMovement: true, blocksSight: true, cover: "soft" } },
  environment: "underwater",
  ground: "deck",
  rooms: { r1: { id: "r1", name: "Hangar Bay", rects: [{ x: -2, y: -2, w: 5, h: 5 }] } },
  annotations: { a1: { id: "a1", kind: "freehand", points: [{ x: 1, y: 1 }, { x: 2, y: 3 }], color: "amber", authorSlotId: "slot-1" } },
  areaEffects: { ae1: { id: "ae1", origin: hexCell(2, 2), shape: "disk", size: 2, grants: "soft_cover", source: "c1", expiry: { kind: "end_of_round" }, appliedTurn: 9 } },
  activation: FULL_ACTIVATION,
  showEnemyHp: true,
  sitrep: { type: "control", zones: [{ id: "z1", kind: "control", rects: [{ x: 0, y: 0, w: 3, h: 3 }], side: "pc", hidden: true }], roundLimit: 6, objectiveId: "c1" },
  sitrepProgress: { scores: { pc: 3, npc: 1 } },
  combatEndedAt: "2026-10-04T20:00:00.000Z",
};

describe("migrate — totality over the whole of EncounterState (decisions/0169 D2)", () => {
  test("a fully-populated current-version blob round-trips IDENTICALLY", () => {
    expect(migrate(FULL, "fid", "fname")).toEqual(FULL);
  });

  test("the round-trip is a fixed point — re-migrating the output changes nothing", () => {
    // The pipeline re-runs on every load, so "total once" and "total on every boot" are
    // different claims and both are owed.
    expect(migrate(migrate(FULL, "fid", "fname"), "fid", "fname")).toEqual(FULL);
  });

  test("the five DURABLE fields survive — the ones a naive wiring would have destroyed", () => {
    // Named one at a time rather than left to the deep-equal above, because these are the five
    // measured against the production world: `gridWidth`/`gridHeight` revert a resized map to
    // the inscribed-square default and `sitrep` loses authored mission objectives, and neither
    // is derivable from anything else on the blob.
    const out = migrate(FULL, "fid", "fname");
    expect(out.gridWidth).toBe(37);
    expect(out.gridHeight).toBe(23);
    expect(out.showEnemyHp).toBe(true);
    expect(out.sitrep).toEqual(FULL.sitrep);
    expect(out.sitrepProgress).toEqual(FULL.sitrepProgress);
  });

  test("the four MID-TURN fields survive `coerceTurn`'s rebuild", () => {
    const turn = migrate(FULL, "fid", "fname").activation.turn;
    if (turn.phase !== "acting") throw new Error("expected an acting turn");
    expect(turn.budget.actionUses).toEqual({ skirmish: 1 });
    expect(turn.budget.protocolUses).toEqual({ hardpoint_reload: 1 });
    expect(turn.attack).toEqual(FULL_TURN.attack);
    expect(turn.heading).toEqual(FULL_TURN.heading);
  });

  test("the five PER-STATUS fields survive `migrateStatuses`' rebuild", () => {
    // `migrateCombatants` spreads the combatant, so this is the only enumerated literal inside
    // it — and it was dropping five fields when the pin was built.
    const status = migrate(FULL, "fid", "fname").combatants.c1?.statuses[0];
    expect(status).toEqual(FULL_STATUS);
  });

  test("v17's `save_ends` axis survives on the other expiry arm", () => {
    expect(migrate(FULL, "fid", "fname").combatants.c1?.statuses[1]?.expiry).toEqual(FULL_SAVE_ENDS);
  });

  test("an ABSENT optional stays absent — the repair carries data, it does not manufacture it", () => {
    // The paired negative. A migrator that folded every absent optional to a default would pass
    // every assertion above while quietly rewriting "the GM never set this" into "the GM set
    // this to the default", which `gridExtent`/`encounterShowEnemyHp`/`sitrepStatus` all read
    // differently. Keys must be absent, not present-and-undefined, or the on-disk JSON grows.
    const out = migrate({ id: "bare", name: "Bare", schemaVersion: CURRENT_ENCOUNTER_SCHEMA_VERSION }, "fid", "fname");
    for (const key of ["gridWidth", "gridHeight", "showEnemyHp", "sitrep", "sitrepProgress"]) {
      expect(out[key as keyof typeof out]).toBeUndefined();
    }
    expect(JSON.parse(JSON.stringify(out))).not.toHaveProperty("sitrep");
  });

  test("a mid-turn blob with no use ledgers keeps them ABSENT rather than gaining empty ones", () => {
    // `TurnBudget.actionUses`/`protocolUses` are optional and read as "nothing used" when
    // missing, so folding them to `{}` would make a re-migrate differ from the input for no gain.
    const bare = { ...FULL, activation: { ...FULL_ACTIVATION, turn: { phase: "acting" as const, actor: "c1", budget: { actions: 1, move: 3, spent: { actions: 1, move: 2 } } } } };
    const turn = migrate(bare, "fid", "fname").activation.turn;
    if (turn.phase !== "acting") throw new Error("expected an acting turn");
    expect(turn.budget).toEqual({ actions: 1, move: 3, spent: { actions: 1, move: 2 } });
  });

  test("garbage in an optional field is DROPPED, never carried through off-shape", () => {
    const out = migrate(
      { ...FULL, gridWidth: "wide", showEnemyHp: "yes", sitrep: [1, 2], sitrepProgress: 7 },
      "fid",
      "fname",
    );
    expect(out.gridWidth).toBeUndefined();
    expect(out.showEnemyHp).toBeUndefined();
    expect(out.sitrep).toBeUndefined();
    expect(out.sitrepProgress).toBeUndefined();
    // …and the well-formed sibling is untouched by its neighbour's garbage.
    expect(out.gridHeight).toBe(23);
  });

  test("an off-shape attack lock or heading is dropped rather than half-carried", () => {
    const bad = { ...FULL, activation: { ...FULL_ACTIVATION, turn: { ...FULL_TURN, attack: { action: "ram", weapons: [] }, heading: { origin: hexCell(1, 1) } } } };
    const turn = migrate(bad, "fid", "fname").activation.turn;
    if (turn.phase !== "acting") throw new Error("expected an acting turn");
    expect(turn.attack).toBeUndefined();
    expect(turn.heading).toBeUndefined();
  });
});

// ── The v18 wall (`decisions/0176`, amended 2026-09-24) and the v20 wall (`decisions/0185`) ─
//
// `loadEncounter` is the only door production reads persisted encounter bytes through. Below
// v18 a blob carries the deleted action-economy maps and no affordance records; below v20 it
// stores flag-format terrain. There is no fold for either, by ruling — so it is refused, never
// migrated.
describe("loadEncounter — the v18 and v20 walls", () => {
  test("the wall sits at 20", () => {
    expect(MIN_LOADABLE_ENCOUNTER_SCHEMA_VERSION).toBe(20);
  });

  test("a pre-v18 blob is REFUSED, naming its version, the wall and the fix", () => {
    const r = loadEncounter({ ...FULL, schemaVersion: 13 }, "hangar-bay");
    if (r.ok) throw new Error("expected the wall to refuse a v13 blob");
    expect(r.error).toContain("v13");
    expect(r.error).toContain("v18 wall");
    expect(r.error).toContain("re-create the encounter");
  });

  test("a v18/v19 blob is REFUSED by the v20 wall, naming flag-format terrain and the human task", () => {
    for (const v of [18, 19]) {
      const r = loadEncounter({ ...FULL, schemaVersion: v, terrain: { "0,0": { blocksMovement: true } } }, "landing-zone");
      if (r.ok) throw new Error(`expected the v20 wall to refuse a v${v} blob`);
      expect(r.error).toContain(`v${v}`);
      expect(r.error).toContain("v20 wall");
      expect(r.error).toContain("flag-format terrain");
      expect(r.error).toContain("decisions/0185");
      expect(r.error).toContain("landing-zone-tile-swap");
    }
  });

  test("the last version below the wall is refused and the wall itself loads", () => {
    expect(loadEncounter({ ...FULL, schemaVersion: MIN_LOADABLE_ENCOUNTER_SCHEMA_VERSION - 1 }, "e").ok).toBe(false);
    expect(loadEncounter({ ...FULL, schemaVersion: MIN_LOADABLE_ENCOUNTER_SCHEMA_VERSION }, "e").ok).toBe(true);
  });

  test("a current blob carrying a flag-shaped cell is REFUSED, naming the cell", () => {
    const r = loadEncounter({ ...FULL, terrain: { "3,4": { cover: "hard" } } }, "e");
    if (r.ok) throw new Error("expected a flag-shaped cell to be refused");
    expect(r.error).toContain("terrain cell 3,4");
    expect(r.error).toContain("flag-format");
  });

  test("a current blob naming an unknown tile id is REFUSED, naming the cell and the id", () => {
    const r = loadEncounter({ ...FULL, terrain: { "1,2": { tile: "lava-lake" } } }, "e");
    if (r.ok) throw new Error("expected an unknown tile id to be refused");
    expect(r.error).toContain("terrain cell 1,2");
    expect(r.error).toContain('unknown tile "lava-lake"');
  });

  test("catalogue tiles and custom cells load unchanged", () => {
    const terrain = { "0,0": { tile: "boulders" }, "1,0": { tile: "custom", properties: { moveCost: 3 } } };
    const r = loadEncounter({ ...FULL, terrain }, "e");
    if (!r.ok) throw new Error(r.error);
    expect(r.value.terrain).toEqual(terrain as EncounterState["terrain"]);
  });

  test("a blob with no schemaVersion at all is refused, not read as current", () => {
    const { schemaVersion: _dropped, ...untagged } = FULL;
    const r = loadEncounter(untagged, "e");
    if (r.ok) throw new Error("expected an untagged blob to be refused");
    expect(r.error).toContain("no schemaVersion");
  });

  test("a blob from a NEWER build is refused rather than stamped down and stripped", () => {
    const r = loadEncounter({ ...FULL, schemaVersion: CURRENT_ENCOUNTER_SCHEMA_VERSION + 1 }, "e");
    if (r.ok) throw new Error("expected a newer-build blob to be refused");
    expect(r.error).toContain(`v${CURRENT_ENCOUNTER_SCHEMA_VERSION + 1}`);
  });

  test("a non-object is refused rather than loaded as an empty encounter", () => {
    for (const garbage of [null, "encounter", 7, [FULL]]) {
      expect(loadEncounter(garbage, "e").ok).toBe(false);
    }
  });

  test("a current-version blob loads as exactly what migrate() makes of it — identity", () => {
    const r = loadEncounter(FULL, "fid");
    if (!r.ok) throw new Error(r.error);
    expect(r.value).toEqual(FULL);
  });
});
