/**
 * The built-in Overwatch move-checkpoint offer
 * (`checkpointRegistry.ts`'s `OVERWATCH_CHECKPOINT_CONSUMER`/`compileOverwatchOffers`), the
 * first REAL member of `MOVE_CHECKPOINT_CONSUMERS`. `checkpointRegistry.test.ts` proves
 * `gatherMoveCheckpoint` itself (the halt/round-trip mechanism) with synthetic consumers; this
 * file proves the REAL eligibility rules — the reachability half the carrier-reachability lesson
 * calls out (a real hostile watcher, a real weapon threat range, the real `reactionAvailable`
 * choke point) — plus one end-to-end test against the unmodified default {@link
 * MOVE_CHECKPOINT_CONSUMERS} (no injection at all) proving the consumer is actually WIRED, not
 * just individually correct.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  DISENGAGED_STATUS,
  type Cell,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { NeedsDecisionSignal } from "./effects/interpret";
import { spawnDrone, spawnObjectGroup } from "./spawn";
import {
  gatherMoveCheckpoint,
  moveCheckpointPromptId,
  MOVE_CHECKPOINT_CONSUMERS,
  OVERWATCH_CHECKPOINT_CONSUMER,
  OVERWATCH_CHECKPOINT_ID,
  OVERWATCH_TAKE_OPTION,
  OVERWATCH_DECLINE_OPTION,
  type MoveCheckpointContext,
} from "./checkpointRegistry";

const HERE: Cell = { grid: "square", x: 0, y: 0 };
const FAR: Cell = { grid: "square", x: 5, y: 5 };

function at(x: number, y: number): Cell {
  return { grid: "square", x, y };
}

const RIFLE: WeaponProfile = {
  id: "rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }], // no explicit Threat tag ⇒ defaults to 1.
};

const POLEARM: WeaponProfile = {
  id: "polearm",
  name: "Polearm",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 2 }],
};

const ORDNANCE_RAILGUN: WeaponProfile = {
  id: "ord",
  name: "Railgun",
  damage: { count: 1, sides: 6, bonus: 4, type: "kinetic" },
  ap: true,
  overkill: false,
  reliable: 0,
  ordnance: true,
  range: [{ kind: "threat", val: 3 }], // even a big Ordnance threat band never counts.
};

function combatant(
  id: string,
  opts: {
    side?: "pc" | "npc";
    pos?: Cell;
    weapons?: WeaponProfile[];
    statuses?: Combatant["statuses"];
    resources?: Record<string, number>;
    kind?: Combatant["kind"];
  } = {},
): Combatant {
  const { side = "pc", pos, weapons, statuses = [], resources, kind = "mech" } = opts;
  return {
    id,
    kind,
    name: id,
    ...(pos !== undefined ? { pos } : {}),
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      allegiance: side,
      ...(weapons !== undefined ? { weapons } : {}),
    },
    current: { hp: 20, heat: 0, ...(resources !== undefined ? { resources } : {}) },
    statuses,
  };
}

/** Add every combatant, then activate `moverId` (⇒ `activation.turn.phase === "acting"`). */
function encounterWith(combatants: Combatant[], moverId: string): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: moverId })).state;
}

function ctx(state: EncounterState, over: Partial<MoveCheckpointContext> = {}): MoveCheckpointContext {
  return {
    state,
    declaredMove: { moverId: "mover", from: HERE, to: FAR },
    choices: undefined,
    interactive: false,
    dice: scriptedDiceSource([]),
    ...over,
  };
}

/** The watcher ids the consumer currently offers against `c`. */
function offeredWatchers(c: MoveCheckpointContext): string[] {
  return OVERWATCH_CHECKPOINT_CONSUMER.compile(c).map((o) => o.watcherId);
}

describe("OVERWATCH_CHECKPOINT_CONSUMER — the eligibility compiler (reaction-interrupt-window Phase 1.1)", () => {
  test("a hostile, placed, in-threat, reaction-available watcher IS offered", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual(["watcher"]);
  });

  test("a same-side watcher is NOT offered — not hostile (sideOf must differ)", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "pc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("an unplaced hostile watcher is NOT offered — no footprint to threaten from", () => {
    const state = encounterWith([combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", weapons: [RIFLE] })], "mover");
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("outside the watcher's best weapon threat is NOT offered", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(2, 0), weapons: [RIFLE] })],
      "mover",
    );
    // Rifle defaults to Threat 1 — distance 2 is out.
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("a weapon with an explicit Threat-2 band reaches 2 spaces (raw-fidelity-sweep item 5 parity)", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(2, 0), weapons: [POLEARM] })],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual(["watcher"]);
  });

  test("a genuinely weaponless watcher still threatens 1 (unarmed strike, FALLBACK_WEAPON parity)", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [] })],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual(["watcher"]);
  });

  test("Ordnance is excluded outright — no offer even well within the Ordnance weapon's own threat band (RAW p.105)", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [ORDNANCE_RAILGUN] })],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("Ordnance-only-armed watcher does NOT fall back to an unarmed strike — no silent fallback while armed (mirrors selectWeapon)", () => {
    // At distance 1 an unarmed strike (threat 1) WOULD reach, but the watcher IS armed
    // (Ordnance only) so no fallback kicks in.
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [ORDNANCE_RAILGUN] })],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("a mixed loadout uses the BEST non-Ordnance weapon's threat, ignoring the Ordnance entry entirely", () => {
    const state = encounterWith(
      [
        combatant("mover", { side: "pc", pos: at(0, 0) }),
        combatant("watcher", { side: "npc", pos: at(2, 0), weapons: [ORDNANCE_RAILGUN, POLEARM] }),
      ],
      "mover",
    );
    // Distance 2: the Ordnance weapon's Threat-3 band would reach but is excluded; the
    // Polearm's Threat-2 band reaches on its own.
    expect(offeredWatchers(ctx(state))).toEqual(["watcher"]);
  });

  test("a destroyed weapon is excluded from the threat calculation (system-trauma-destruction parity)", () => {
    const state = encounterWith(
      [
        combatant("mover", { side: "pc", pos: at(0, 0) }),
        combatant("watcher", {
          side: "npc",
          pos: at(2, 0),
          weapons: [POLEARM],
          resources: { "destroyed:polearm": 1 },
        }),
      ],
      "mover",
    );
    // The Polearm is destroyed; no other weapon ⇒ weaponless-armed (has a loadout, all
    // destroyed/excluded) ⇒ no fallback, no offer.
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("a Disengaged MOVER provokes no reaction offers at all (RAW: Disengaged movement does not provoke reactions)", () => {
    const state = encounterWith(
      [
        combatant("mover", { side: "pc", pos: at(0, 0), statuses: [{ name: DISENGAGED_STATUS, expiry: { kind: "turn", edge: "end", who: "target" } }] }),
        combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] }),
      ],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("a Jammed watcher is NOT offered — reactionAvailable's status-legality wall (RAW p.78: no reactions)", () => {
    const state = encounterWith(
      [
        combatant("mover", { side: "pc", pos: at(0, 0) }),
        combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE], statuses: [{ name: "Jammed", expiry: { kind: "until_removed" } }] }),
      ],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("a Braced watcher is NOT offered on its current turn — RAW p.73's no-reactions lockout, even with its slot open", () => {
    // The watcher Braced earlier; its reaction slot is open (refreshed at its turn start), so only
    // the Braced lockout stands between it and an Overwatch offer.
    const state = encounterWith(
      [
        combatant("mover", { side: "pc", pos: at(0, 0) }),
        combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE], statuses: [{ name: "Braced", expiry: { kind: "turn", edge: "end", who: "target" } }] }),
      ],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("a watcher holding a prepared action is NOT offered — held-action lockout (prepare-held-actions Phase 1.3)", () => {
    const state0 = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    const state = {
      ...state0,
      activation: { ...state0.activation, heldActions: { watcher: { readiedActionId: "skirmish", triggerText: "when they get close" } } },
    };
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("a watcher whose global reaction slot is spent is NOT offered", () => {
    const state0 = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    const state = { ...state0, activation: { ...state0.activation, reactionSlot: { watcher: 0 } } };
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("a watcher who already spent the named 'overwatch' reaction this round is NOT offered — the shared cap (manual + offer share one)", () => {
    const state0 = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    const state = { ...state0, activation: { ...state0.activation, reactionUses: { watcher: { overwatch: 1 } } } };
    expect(offeredWatchers(ctx(state))).toEqual([]);
  });

  test("two eligible hostile watchers both get offers, each keyed to its own promptId", () => {
    const state = encounterWith(
      [
        combatant("mover", { side: "pc", pos: at(0, 0) }),
        combatant("w1", { side: "npc", pos: at(1, 0), weapons: [RIFLE] }),
        combatant("w2", { side: "npc", pos: at(0, 1), weapons: [RIFLE] }),
      ],
      "mover",
    );
    const offers = OVERWATCH_CHECKPOINT_CONSUMER.compile(ctx(state));
    expect(offers.map((o) => o.watcherId).sort()).toEqual(["w1", "w2"]);
    expect(new Set(offers.map((o) => o.promptId(ctx(state)))).size).toBe(2);
  });

  test("the offer's promptId/who/options follow the module's shared conventions", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    const [offer] = OVERWATCH_CHECKPOINT_CONSUMER.compile(ctx(state));
    expect(offer).toBeDefined();
    expect(offer!.who(ctx(state))).toBe("watcher");
    expect(offer!.promptId(ctx(state))).toBe(moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "watcher"));
    expect(offer!.options.map((o) => o.id).sort()).toEqual([OVERWATCH_DECLINE_OPTION, OVERWATCH_TAKE_OPTION].sort());
  });

  test("pure over (state, declaredMove) — the SAME ctx re-compiled twice yields identical offers (replay determinism)", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    const c = ctx(state);
    // Structural comparison, not object identity — `compile` mints fresh closures each call
    // (`who`/`promptId`/`prompt`), so this evaluates them rather than comparing offer objects.
    const shapeOf = (offers: ReturnType<typeof OVERWATCH_CHECKPOINT_CONSUMER.compile>) =>
      offers.map((o) => ({ id: o.id, watcherId: o.watcherId, who: o.who(c), promptId: o.promptId(c), prompt: o.prompt(c), options: o.options }));
    expect(shapeOf(OVERWATCH_CHECKPOINT_CONSUMER.compile(c))).toEqual(shapeOf(OVERWATCH_CHECKPOINT_CONSUMER.compile(c)));
  });
});

describe("Overwatch move-checkpoint offer — wired into MOVE_CHECKPOINT_CONSUMERS (the reachability proof)", () => {
  test("MOVE_CHECKPOINT_CONSUMERS carries the Overwatch consumer", () => {
    expect(MOVE_CHECKPOINT_CONSUMERS).toContain(OVERWATCH_CHECKPOINT_CONSUMER);
  });

  test("gatherMoveCheckpoint (default consumers, no injection) halts for real on an eligible watcher", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    let signal: NeedsDecisionSignal | undefined;
    try {
      gatherMoveCheckpoint(ctx(state, { interactive: true })); // no second arg — the REAL default list.
    } catch (err) {
      if (err instanceof NeedsDecisionSignal) signal = err;
      else throw err;
    }
    expect(signal).toBeDefined();
    expect(signal!.who).toBe("watcher");
    expect(signal!.promptId).toBe(moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "watcher"));
    expect(signal!.options?.map((o) => o.id).sort()).toEqual([OVERWATCH_DECLINE_OPTION, OVERWATCH_TAKE_OPTION].sort());
  });

  test("gatherMoveCheckpoint (default consumers) never halts when no watcher is eligible — zero added latency for the common case", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "pc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    expect(() => gatherMoveCheckpoint(ctx(state, { interactive: true }))).not.toThrow();
  });

  test("a recorded 'decline' answer resolves the gather without halting", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    const promptId = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "watcher");
    expect(() =>
      gatherMoveCheckpoint(ctx(state, { interactive: true, choices: { [promptId]: OVERWATCH_DECLINE_OPTION } })),
    ).not.toThrow();
  });

  test("a recorded 'take' answer ALSO resolves the gather without halting — take's real consequence lives off-gather, in the sibling attack", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    const promptId = moveCheckpointPromptId(OVERWATCH_CHECKPOINT_ID, "watcher");
    expect(() =>
      gatherMoveCheckpoint(ctx(state, { interactive: true, choices: { [promptId]: OVERWATCH_TAKE_OPTION } })),
    ).not.toThrow();
  });

  test("after the watcher's named 'overwatch' cap is spent (the sibling attack's real consequence), a re-gather from scratch no longer offers — 'take' naturally self-suppresses on re-submit", () => {
    const state0 = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    const spent = { ...state0, activation: { ...state0.activation, reactionUses: { watcher: { overwatch: 1 } } } };
    expect(() => gatherMoveCheckpoint(ctx(spent, { interactive: true }))).not.toThrow();
  });

  test("non-interactive with no recorded answer defaults to decline (replay / CLI default) — never halts", () => {
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), combatant("watcher", { side: "npc", pos: at(1, 0), weapons: [RIFLE] })],
      "mover",
    );
    expect(() => gatherMoveCheckpoint(ctx(state, { interactive: false }))).not.toThrow();
  });
});

/**
 * **Item (f) — the watcher-kind gate.** A reaction is an action taken by a *character capable of
 * acting*; Core p.63 puts "pieces of gear that have been placed down or deployed" squarely in the
 * OBJECT bucket, Core p.72 grants the default OVERWATCH reaction to mechs, and Core p.76 extends
 * it to pilots on foot — nothing reaches an object, a deployable, or a drone (Core p.105: "By
 * default, DRONES can't take actions or move"; GMS Turret Drones grants its TURRET ATTACK reaction
 * to the *user's mech*, not to the drone). So {@link compileOverwatchOffers} filters watchers on
 * {@link isActor}.
 *
 * The bug this closes, reported live: deploying a **Pattern-A Jericho Deployable Cover** and then
 * moving a unit past it raised "Jericho Deployable Cover (1/2) may fire Overwatch at … — take the
 * shot?" — the cover has an empty loadout, so `overwatchWeaponThreats`'s deliberate
 * weaponless/unarmed-strike branch handed it Threat 1.
 *
 * **Both directions, and the negatives carry a positive witness.** Every "no offer" case here is
 * asserted as an exact-equality offer LIST that still contains a live, weaponless, same-cell-
 * distance actor watcher — so a green assertion can only mean "the compiler ran, found the actor,
 * and skipped the non-actor," never "the compiler returned nothing for some unrelated reason."
 * The weaponless-actor cases are the regression this gate could plausibly break, so they are
 * proven, not assumed.
 */
describe("OVERWATCH_CHECKPOINT_CONSUMER — item (f): only actors may take a reaction (RAW p.63/72/76/105)", () => {
  /**
   * The REAL `ms_pattern_a_jericho_deployable_cover` deploy: 2 SIZE-1 hard-cover object sections,
   * mirroring that overlay's `deploy_object` args exactly.
   */
  function jerichoCover(cells: Cell[]): Combatant[] {
    const sections = unwrap(
      spawnObjectGroup({
        groupId: "jericho_cover",
        name: "Cover",
        sectionCount: 2,
        kind: "object",
        armor: 0,
        objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
      }),
    );
    return sections.map((s, i) => ({ ...s, pos: cells[i]! }));
  }

  test("the reported bug: a deployed Jericho Cover section is NOT offered Overwatch, while a weaponless PILOT beside it still is", () => {
    const cover = jerichoCover([at(1, 0), at(0, 1)]);
    expect(cover.map((c) => c.name)).toEqual(["Cover (1/2)", "Cover (2/2)"]);
    const state = encounterWith(
      [
        combatant("mover", { side: "pc", pos: at(0, 0) }),
        ...cover,
        // The positive witness: same hostile side, same distance 1, same empty loadout as the
        // cover — the ONLY difference is `kind`. If the gate were wrong (or the compiler simply
        // produced nothing), this expectation could not hold.
        combatant("pilot-watcher", { side: "npc", pos: at(-1, 0), kind: "pilot", weapons: [] }),
      ],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual(["pilot-watcher"]);
  });

  /**
   * **The kind gate is not load-bearing on allegiance, and must not become so.**
   *
   * A deployed object takes its DEPLOYER's side, which independently stops a player's OWN cover
   * from being offered the shot (a watcher must be hostile, item (a)). That must not be allowed to
   * hide this gate: RAW's exclusion is about
   * what a deployable *is*, not whose side it's on (p.63/72/76/105), so the hostile case — an
   * ENEMY-deployed cover threatening a player's unit, where the hostility test passes cleanly —
   * is where the kind gate has to do the work alone. Both sidings are asserted for that reason.
   */
  const coverSides: Array<[label: string, coverSide: "pc" | "npc"]> = [
    ["an ENEMY-deployed cover, genuinely hostile to the mover — only the kind gate can exclude it", "npc"],
    ["the mover's OWN-side deployed cover — excluded by kind before hostility is even consulted", "pc"],
  ];

  for (const [label, coverSide] of coverSides) {
    test(`no Overwatch offer for ${label}`, () => {
      const cover = jerichoCover([at(1, 0), at(0, 1)]).map((c) => ({ ...c, base: { ...c.base, allegiance: coverSide } }));
      const state = encounterWith(
        [
          combatant("mover", { side: "pc", pos: at(0, 0) }),
          ...cover,
          combatant("pilot-watcher", { side: "npc", pos: at(-1, 0), kind: "pilot", weapons: [] }),
        ],
        "mover",
      );
      expect(offeredWatchers(ctx(state))).toEqual(["pilot-watcher"]);
    });
  }

  test("a `deployable`-kind section is equally excluded — the gate is on the kind pair, not on the `object` label", () => {
    const state = encounterWith(
      [
        combatant("mover", { side: "pc", pos: at(0, 0) }),
        combatant("shield-gen", { side: "npc", pos: at(1, 0), kind: "deployable", weapons: [] }),
        combatant("mech-watcher", { side: "npc", pos: at(-1, 0), weapons: [] }),
      ],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual(["mech-watcher"]);
  });

  test("a real `spawnDrone` drone is NOT offered — a drone is an isCharacter but not an isActor (Core p.105: DRONES can't take actions)", () => {
    const drone = unwrap(spawnDrone({ combatantId: "drone", name: "Turret Drone", controllerSlotId: null }));
    const state = encounterWith(
      [
        combatant("mover", { side: "pc", pos: at(0, 0) }),
        { ...drone, pos: at(1, 0) },
        combatant("mech-watcher", { side: "npc", pos: at(-1, 0), weapons: [] }),
      ],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual(["mech-watcher"]);
  });

  test("an ARMED drone is still not offered — the gate is on kind, so a weaponized drone's reaction must come from the authored lane, not this built-in", () => {
    const drone = unwrap(spawnDrone({ combatantId: "drone", name: "Gun Drone", controllerSlotId: null }));
    const armed: Combatant = { ...drone, pos: at(2, 0), base: { ...drone.base, weapons: [POLEARM] } };
    const state = encounterWith(
      [combatant("mover", { side: "pc", pos: at(0, 0) }), armed, combatant("mech-watcher", { side: "npc", pos: at(-2, 0), weapons: [POLEARM] })],
      "mover",
    );
    // Both watchers carry the identical Threat-2 Polearm at the identical distance 2 — the
    // mech is offered, the drone is not, so kind is demonstrably the only discriminator.
    expect(offeredWatchers(ctx(state))).toEqual(["mech-watcher"]);
  });

  test("the unarmed-strike branch SURVIVES for every actor kind — a weaponless mech, npc and pilot are all still offered", () => {
    const state = encounterWith(
      [
        combatant("mover", { side: "pc", pos: at(0, 0) }),
        combatant("a-mech", { side: "npc", pos: at(1, 0), kind: "mech", weapons: [] }),
        combatant("b-npc", { side: "npc", pos: at(-1, 0), kind: "npc", weapons: [] }),
        combatant("c-pilot", { side: "npc", pos: at(0, 1), kind: "pilot", weapons: [] }),
      ],
      "mover",
    );
    expect(offeredWatchers(ctx(state))).toEqual(["a-mech", "b-npc", "c-pilot"]);
  });
});
