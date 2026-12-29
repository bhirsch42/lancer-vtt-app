/**
 * Entry test — `npcf_winged_monstrosity` (Monstrosity, Trait), Core p.325.
 *
 * RAW, verified by READING `reference/lancer-core-book.txt` (the WINGED heading and its two body
 * lines at 16261-16263, right-hand column of the spread whose footer stamps [325] at 16277):
 * "[rules text omitted]."
 * The purchased v3 fixture agrees verbatim — `type: "Trait"`, NO `base` flag (an OPTIONAL class
 * pick; `npcc_monstrosity` carries `optionalClassMin/Max: 1`), no `tags`, and NO `actions[]` at
 * all. Its single `active_effects[0]` carries no `add_status` and no `save`, so Trap 3's inert-
 * display-data hazard is simply absent here: nothing in the compendium record could be mistaken
 * for a mechanism.
 *
 * **The shape is `npcf_blur_witch`'s turn-start grant with the paired turn-end clear DELIBERATELY
 * OMITTED**, because RAW's second sentence — "doesn't need to land at the end of movements" — is
 * an explicit statement that this flight does NOT end when the movement (or the turn) does.
 * Blur's clear-at-turn-end clause would contradict the printed text.
 *
 * **AND BECAUSE THE ENGINE ALREADY LANDS IT IN THE CASE RAW WANTS LANDED — found by running this
 * entry test, not by reading.** The first draft of the persistence arm asserted the status survived
 * `end_turn` after an activation that never moved, and it went RED: `applyEndTurn`
 * (`packages/domain/src/encounter/handlers/turns.ts`) strips `Flying` from a combatant whose
 * `spentMove` counter is 0, which is RAW Core p.63's first flight risk — "when flying, characters
 * must move at least 1 space on their turn or begin falling." So a Monstrosity that MOVES stays
 * up and one that STANDS STILL lands on its own, which is a far closer reading of "may fly
 * whenever it moves" than any standing status has a right to be. Both halves are pinned below as
 * a matched PAIR (the moved-and-stayed-up arm and the stood-still-and-landed arm), so that neither
 * a turn-end clear pasted into this entry nor a future change to that fall rule can silently
 * redefine the trait.
 *
 * **A PARTIAL mechanization, and this entry test pins BOTH halves.**
 *  - LIVE, and hard-enforced rather than cosmetic: `Flying` is a real seeded overlay entry whose
 *    movement half is hard-coded in `packages/domain/src/encounter/movement.ts` and keyed on the
 *    status NAME. The TEETH arms drive `classifyOccupant`/`movementContext` over a real board and
 *    prove pass-over-occupants, pass-over-solid-terrain and difficult-terrain immunity, each
 *    against a CONTROL Monstrosity that has not yet taken a turn.
 *  - LIVE: Immunity to Prone, via the seed entry's `immunity` scope and `statusBlockedByImmunity`.
 *  - LIVE, and the fix this file's CAN'T-MOVE GATE arms red-witnessed: the turn-start grant is
 *    gated on the Monstrosity carrying none of Immobilized / Stunned / Shut Down / Down and Out
 *    (RAW Core p.63 — "Flying characters begin falling if they become IMMOBILIZED, STUNNED, or
 *    otherwise can't move"). The engine's own grounding co-effect covers only the status
 *    ARRIVING at an airborne carrier, so without this condition the clause re-planted `Flying`
 *    at the next turn start with the bar still standing.
 *  - PINNED AS *NOT* GRANTED (the RAW carve-outs flight does not get): a flyer still cannot END a
 *    move on an occupied cell, and ENGAGEMENT still stops it. If either ever silently becomes an
 *    exemption, these arms redden.
 *  - THE HONEST GAP: RAW's "MAY fly" is a per-move ELECTION and the authored vocabulary cannot
 *    express one, so this entry over-grants a standing status and says so in a GM-facing
 *    `advisory`. The gap-disclosure arms assert the advisory reaches the warnings channel and
 *    names its demand, and the LAND arms prove the manual restore actually works.
 *
 * **Real carrier, not an injection.** `type: "Trait"`, so a real `spawnNpc`'d Monstrosity carries
 * the id in `base.npcFeatureEffectIds` and NOT in `base.equippedSystems`/`base.weapons` — all
 * three checked, since `verifyEntryCarrier` requires EXACTLY ONE. Winged is an OPTIONAL pick, so
 * the spawn passes `optionalFeatureIds: [ENTITY_ID]`. No `pilotEffectIds: [<npc-feature-id>]`
 * fixture appears anywhere in this file.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  classifyOccupant,
  emptyEncounter,
  squareCell,
  worldFor,
  movementContext,
  type Combatant,
  type EncounterState,
  type SquareCell,
  type StatusAddStep,
  type StatusRemoveStep,
  customTerrainCell,
} from "@lancer-vtt/domain";
import { squareKey } from "@lancer-vtt/space";
import {
  diceInputSource,
  enumerateActions,
  refereeCommand,
  resolveActivate,
  resolveLifecycleTrigger,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  statusBlockedByImmunity,
  verifyEntryCarrier,
  type LoadedOverlay,
  type NpcClassBlock,
  type RefereeCommandCtx,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_winged_monstrosity";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const SHIPPED = loadEntry(ENTITY_ID);
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: SHIPPED };

function v3Compendium(): Compendium {
  return new Compendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
}

/**
 * Spawn a REAL Monstrosity (tier 1) off the purchased v3 fixture — never a synthetic stand-in.
 * Winged is an OPTIONAL class feature, so it must be picked explicitly; a bare spawn carries only
 * `npcf_unique_physiology_monstrosity` and every arm below would fail for the wrong reason.
 */
function spawnRealMonstrosity(combatantId: string, opts: { pos?: Combatant["pos"]; withWinged?: boolean } = {}): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!cls) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId,
    npcClass: cls,
    tier: 1,
    compendium,
    ...(opts.withWinged === false ? {} : { optionalFeatureIds: [ENTITY_ID] }),
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  const c = r.value;
  return opts.pos !== undefined ? { ...c, pos: opts.pos } : c;
}

/** Fire one lifecycle point for the Monstrosity and return the resolution (or `undefined` if nothing fired). */
function fireLifecycle(args: { state: EncounterState; id: string; point: "turn_start" | "turn_end"; overlay: LoadedOverlay }) {
  const { state, id, point, overlay } = args;
  return resolveLifecycleTrigger({ state, point, carriers: [id], input: diceInputSource(scriptedDiceSource([])), overlay });
}

/** Every `status_add` step a lifecycle fire at `point` emits for a Winged Monstrosity. */
function statusAddsAt(mon: Combatant, point: "turn_start" | "turn_end", overlay: LoadedOverlay): StatusAddStep[] {
  const fired = fireLifecycle({ state: arena(mon), id: mon.id, point: point, overlay: overlay });
  if (!fired) return [];
  return fired.steps.filter((s): s is StatusAddStep => s.op === "status_add");
}

/**
 * **Get airborne for real, then hand the resulting state on.** Every teeth/consequence arm below
 * runs through THIS — a real `turn_start` lifecycle fire whose command is really applied — instead
 * of hand-stamping `Flying` onto a fixture. That is what makes the downstream assertions
 * observations about the AUTHORED CLAUSE rather than about a status list this test wrote itself.
 */
function airborneArena(...others: Combatant[]): EncounterState {
  const state = arena(spawnRealMonstrosity("mon", { pos: squareCell(0, 0) }), ...others);
  const fired = fireLifecycle({ state: state, id: "mon", point: "turn_start", overlay: OVERLAY });
  if (!fired) throw new Error("expected turn_start to fire for a Monstrosity carrying Winged");
  return unwrap(applyEncounter(state, fired.command)).state;
}

/** The same board with the clause NOT applied — the control every teeth arm is measured against. */
function groundedArena(...others: Combatant[]): EncounterState {
  return arena(spawnRealMonstrosity("mon", { pos: squareCell(0, 0) }), ...others);
}

const statusNames = (s: EncounterState, id: string) => s.combatants[id]!.statuses.map((x) => x.name);

describe("npcf_winged_monstrosity — the Monstrosity flies, stays up, and the missing per-move election is disclosed rather than faked", () => {
  test("the shipped overlay entry schema-validates as a turn-start self add_status(Flying) + advisory, PAIRED WITH a Free conditional LAND action — and NOT with a turn-end clear", () => {
    expect(SHIPPED.id).toBe(ENTITY_ID);
    expect(SHIPPED.effects).toHaveLength(2);

    const [grant, land] = SHIPPED.effects as unknown as [Record<string, unknown>, Record<string, unknown>];
    expect(grant.kind).toBe("triggered");
    expect(grant.on).toBe("start_turn");
    expect(grant.match).toBeUndefined();
    expect((grant.effect as { op: string }[]).map((a) => a.op)).toEqual(["add_status", "advisory"]);
    expect((grant.effect as Record<string, unknown>[])[0]).toEqual({
      op: "add_status",
      status: "Flying",
      target: "self",
      until: { kind: "until_removed" },
    });

    // THE CAN'T-MOVE GATE. RAW Core p.63 — "Flying characters begin falling if they become
    // IMMOBILIZED, STUNNED, or otherwise can't move" — and Winged's own grant is "may fly
    // whenever it MOVES." The four names are exactly what `voluntaryMoveBar`
    // (`packages/domain/src/encounter/movement.ts`) reads, spelled out because `has_status` is an
    // exact-name read and `Shut Down` is folded into `isStunned` rather than named there.
    expect(grant.condition).toEqual({
      op: "not",
      pred: {
        op: "or",
        preds: [
          { op: "has_status", who: "self", status: "Immobilized" },
          { op: "has_status", who: "self", status: "Stunned" },
          { op: "has_status", who: "self", status: "Shut Down" },
          { op: "has_status", who: "self", status: "Down and Out" },
        ],
      },
    });

    expect(land.kind).toBe("action");
    expect(land.activation).toBe("free");
    expect(land.condition).toEqual({ op: "has_status", who: "self", status: "Flying" });
    expect((land.effect as { op: string }[]).map((a) => a.op)).toEqual(["remove_status", "advisory"]);
    expect((land.effect as Record<string, unknown>[])[0]).toEqual({ op: "remove_status", status: "Flying", target: "self" });

    // THE STRUCTURAL DISCRIMINATOR against Blur's shape: there is NO turn-END clause on this
    // entry. RAW says it "doesn't need to land at the end of movements"; a paired clear would
    // contradict the printed text. Pasting Blur's second clause in reddens exactly here.
    const turnEdges = (SHIPPED.effects as { kind: string; on?: string }[])
      .filter((e) => e.kind === "triggered")
      .map((e) => e.on);
    expect(turnEdges).toEqual(["start_turn"]);

    // And EXACTLY ONE `kind:"action"` clause. This feature's compendium record has no `actions[]`,
    // so `spawnNpc` mints no affordance and the row is fired by BARE id — whose gather returns
    // EVERY action clause under one activation (the `ms_pattern_a_jericho` merge hazard). A second
    // action clause here would fire together with Land and cancel it.
    expect((SHIPPED.effects as { kind: string }[]).filter((e) => e.kind === "action")).toHaveLength(1);
  });

  test("reachability convention: a REAL spawned Monstrosity carries the feature in base.npcFeatureEffectIds — the WRONG vectors do NOT — and verifyEntryCarrier ACCEPTS it", () => {
    const mon = spawnRealMonstrosity("mon");
    expect(mon.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(mon.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(mon.base.weapons?.some((w) => w.id === ENTITY_ID)).toBeFalsy();
    expect(mon.base.pilotEffectIds ?? []).not.toContain(ENTITY_ID); // never a pilot-effect injection
    expect(verifyEntryCarrier({ state: arena(mon), combatantId: "mon", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("the OPTIONAL-pick premise: a bare spawn does NOT carry Winged at all, so the whole entry is unreachable without the explicit pick", () => {
    const bare = spawnRealMonstrosity("mon", { withWinged: false });
    expect(bare.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(verifyEntryCarrier({ state: arena(bare), combatantId: "mon", entryId: ENTITY_ID }).ok).toBe(false);
  });

  test("negative: a freshly spawned Monstrosity is NOT yet flying — it carries only the spawn-attached Biological status, so the flight comes from the clause and not from the spawn", () => {
    expect(spawnRealMonstrosity("mon").statuses.map((s) => s.name)).toEqual(["Biological"]);
  });

  test("turn_start plants Flying on the Monstrosity itself with NO turn-keyed expiry — nothing on a clock owns this duration", () => {
    const adds = statusAddsAt(spawnRealMonstrosity("mon"), "turn_start", OVERLAY);
    const flying = adds.find((s) => s.status === "Flying");
    expect(flying).toBeDefined();
    expect(flying!.target).toBe("mon");
    expect(flying!.expiry).toEqual({ kind: "until_removed" });
    // The duration-bus stamp is written only for a `turn`-kind `until`. Its ABSENCE is the
    // structural tell that this status is not on the bus's expiry path at all.
    expect(flying!.appliedTurn).toBeUndefined();
  });

  test("it really lands: applying the turn_start resolution puts Flying in the Monstrosity's own statuses array, beside Biological", () => {
    expect(statusNames(airborneArena(), "mon")).toEqual(["Biological", "Flying"]);
  });

  test("THE EDGE DISCRIMINATOR: turn_END plants nothing — the grant is at the START of the turn", () => {
    expect(statusAddsAt(spawnRealMonstrosity("mon"), "turn_end", OVERLAY).map((s) => s.status)).toEqual([]);
  });

  test("THE OMITTED-CLAUSE DISCRIMINATOR: turn_END emits NO status_remove even for an ALREADY-AIRBORNE Monstrosity — unlike npcf_blur_witch, nothing in this entry clears the status at a turn edge", () => {
    // Deliberately fired against `airborneArena()`, NOT a fresh spawn. `remove_status` is an
    // honest no-op against an absent status, so a fresh (grounded) Monstrosity emits nothing
    // whether or not a turn-end clear exists — this arm would be structurally blind to the very
    // clause it exists to exclude. Measured: with Blur's clear pasted in, the grounded version of
    // this arm stayed GREEN and only this airborne version reddens.
    const fired = fireLifecycle({ state: airborneArena(), id: "mon", point: "turn_end", overlay: OVERLAY });
    const removes = (fired?.steps ?? []).filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removes).toEqual([]);
  });

  test("control: without the entry in the overlay, turn_start plants nothing (honest degrade — no free-floating engine behavior)", () => {
    expect(statusAddsAt(spawnRealMonstrosity("mon"), "turn_start", SEED_OVERLAY).map((s) => s.status)).toEqual([]);
  });

  // ── THE CAN'T-MOVE GATE: a creature that cannot move does not take off ─────────────────────
  //
  // AIMED RED WITNESS. With the shipped sidecar overlay reverted to the pre-fix
  // clause (the same turn-start clause with NO `condition`) this file ran **24 pass / 3 fail**,
  // and the failure list was exactly these three (with the fix restored: 27 pass / 0 fail):
  //   - "the shipped overlay entry schema-validates as a turn-start self add_status(Flying) …"
  //   - "THE CAN'T-MOVE GATE: turn_start plants NOTHING on a Monstrosity that is Immobilized, …"
  //   - "THE CAN'T-MOVE GATE, through the REAL TURN CYCLE: a Stunned Monstrosity does not take …"
  //
  // Why the engine's own grounding could not cover this: `applyApplyStatus`
  // (`packages/domain/src/encounter/handlers/statuses.ts`) and `interpret.ts` ground a flyer at
  // the instant a can't-move status LANDS on it. That is the arriving direction only. The status
  // arriving on turn 1 grounded the Monstrosity correctly, and this clause then re-planted
  // `Flying` at the start of turn 2 with the status still standing. The gate is the other
  // direction, and it only DECLINES TO GRANT — no falling mechanic is invented here.

  const CANT_MOVE = ["Immobilized", "Stunned", "Shut Down", "Down and Out"] as const;

  function withStatus(mon: Combatant, name: string): Combatant {
    return { ...mon, statuses: [...mon.statuses, { name, expiry: { kind: "until_removed" as const } }] };
  }

  test("THE CAN'T-MOVE GATE: turn_start plants NOTHING on a Monstrosity that is Immobilized, Stunned, Shut Down or Down and Out — and the ABLE control on the same board still takes off", () => {
    for (const name of CANT_MOVE) {
      const barred = withStatus(spawnRealMonstrosity("mon"), name);
      expect(statusAddsAt(barred, "turn_start", OVERLAY).map((s) => s.status)).toEqual([]);
      // Nothing fires at all — not even the advisory, which would otherwise narrate a takeoff
      // that did not happen.
      expect(fireLifecycle({ state: arena(barred), id: "mon", point: "turn_start", overlay: OVERLAY })).toBeNull();
    }
    // The control. Same spawn, same overlay, no can't-move status: it flies. So the four arms
    // above cannot pass by the clause having gone dark for some unrelated reason.
    expect(statusAddsAt(spawnRealMonstrosity("mon"), "turn_start", OVERLAY).map((s) => s.status)).toEqual(["Flying"]);
  });

  test("THE CAN'T-MOVE GATE is not a blanket status gate: a Monstrosity carrying a status that does NOT bar movement (Impaired) still takes off", () => {
    const impaired = withStatus(spawnRealMonstrosity("mon"), "Impaired");
    expect(statusAddsAt(impaired, "turn_start", OVERLAY).map((s) => s.status)).toEqual(["Flying"]);
  });

  // ── THE TEETH: Flying is hard-enforced movement, not a display chip ─────────────────────────
  //
  // `classifyOccupant`/`movementContext` (packages/domain/src/encounter/movement.ts) key on the
  // status NAME, so the clause's `add_status` is what turns these on. Every arm is measured
  // against a CONTROL Monstrosity that has not taken a turn, on the same board.

  test("TEETH: an equal-Size hostile mech BLOCKS a grounded Monstrosity and only NO-STOPS a Winged one", () => {
    const foe = combatant("foe", { allegiance: "pc", pos: squareCell(3, 0) });
    const grounded = groundedArena(foe);
    const airborne = airborneArena(foe);
    expect(classifyOccupant(grounded.combatants.mon!, grounded.combatants.foe!)).toBe("blocked");
    expect(classifyOccupant(airborne.combatants.mon!, airborne.combatants.foe!)).toBe("noStop");
  });

  test("TEETH: a genuinely-blocking OBJECT blocks a grounded Monstrosity and only no-stops a Winged one — flight clears tier 0 ahead of the unconditional object clause", () => {
    const boulder: Combatant = {
      id: "boulder",
      kind: "object",
      name: "boulder",
      base: { maxHp: 10, armor: 0, evasion: 0, edef: 0, speed: 0, size: 1, objectProfile: { blocksMovement: true }, allegiance: "npc" },
      current: { hp: 10, heat: 0 },
      statuses: [],
      pos: squareCell(2, 0),
    };
    const grounded = groundedArena(boulder);
    const airborne = airborneArena(boulder);
    expect(classifyOccupant(grounded.combatants.mon!, grounded.combatants.boulder!)).toBe("blocked");
    expect(classifyOccupant(airborne.combatants.mon!, airborne.combatants.boulder!)).toBe("noStop");
  });

  test("TEETH, over a real board: solid terrain leaves `blocked` and difficult terrain stops costing extra once the clause has fired", () => {
    const rock = squareCell(1, 0);
    const mud = squareCell(0, 1);
    const withTerrain = (s: EncounterState): EncounterState => {
      let out = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: rock, terrain: customTerrainCell({ blocksMovement: true }) })).state;
      out = unwrap(applyEncounter(out, { type: "set_terrain", actorId: "gm", cell: mud, terrain: customTerrainCell({ moveCost: 2 }) })).state;
      return out;
    };

    const grounded = withTerrain(groundedArena());
    const gCtx = movementContext(worldFor(grounded), grounded, "mon");
    expect(gCtx.blocked.has(squareKey(rock))).toBe(true);
    expect(gCtx.moveCost?.(mud as SquareCell)).toBe(2);

    const airborne = withTerrain(airborneArena());
    const aCtx = movementContext(worldFor(airborne), airborne, "mon");
    expect(aCtx.blocked.has(squareKey(rock))).toBe(false);
    expect(aCtx.noStop?.has(squareKey(rock))).toBe(true); // passable overhead, still not a landing pad
    expect(aCtx.moveCost?.(mud as SquareCell)).toBe(1); // labelled non-RAW inference, pinned so a change is deliberate
  });

  test("NOT GRANTED (RAW carve-out): a Winged Monstrosity is STILL stopped by engagement — FLIGHT claims no engagement exemption", () => {
    const foe = combatant("foe", { allegiance: "pc", pos: squareCell(3, 0) });
    const airborne = airborneArena(foe);
    const ctx = movementContext(worldFor(airborne), airborne, "mon");
    expect(ctx.stopsAt).toBeDefined();
    // Stepping from out of the foe's ring into it gains a new engager ⇒ the walk stops.
    expect(ctx.stopsAt!(squareCell(1, 0), squareCell(2, 0))).toBe(true);
  });

  test("NOT GRANTED (RAW carve-out): a hostile's cell is `noStop`, NOT free — a flyer may pass over it but may never END its move there", () => {
    const foe = combatant("foe", { allegiance: "pc", pos: squareCell(3, 0) });
    const airborne = airborneArena(foe);
    const ctx = movementContext(worldFor(airborne), airborne, "mon");
    const foeKey = squareKey(squareCell(3, 0));
    expect(ctx.blocked.has(foeKey)).toBe(false);
    expect(ctx.noStop?.has(foeKey)).toBe(true);
  });

  test("TEETH, the consequence the advisory names: while Flying stands the Monstrosity is IMMUNE to a content-path Prone — and the grounded control is not", () => {
    const airborne = airborneArena();
    expect(statusBlockedByImmunity({ state: airborne, targetId: "mon", name: "Prone", overlay: OVERLAY })).toBe(true);
    const grounded = groundedArena();
    expect(statusBlockedByImmunity({ state: grounded, targetId: "mon", name: "Prone", overlay: OVERLAY })).toBe(false);
  });

  // ── PERSISTENCE: a REAL turn cycle, through the REAL referee ────────────────────────────────
  //
  // This is the pair that discriminates the OMITTED turn-end clear. Firing one lifecycle point in
  // isolation cannot see a duration at all, so these
  // drive `refereeCommand`'s genuine `activate_unit` → `end_turn` chain with the real hook ordering
  // and real `turnOrdinal` bookkeeping.

  const CTX: RefereeCommandCtx = { actorId: "gm", dice: scriptedDiceSource(Array(64).fill(3)), overlay: OVERLAY };

  function drive(state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState {
    const plan = refereeCommand(state, command, CTX);
    if (plan.rejection) throw new Error(`referee rejected ${command.type}: ${plan.rejection.message}`);
    return plan.finalState;
  }

  /**
   * A started encounter holding two Monstrosities and a PC, placed and with the PC's turn already
   * spent. The Monstrosities are placed because the persistence arm below drives a REAL
   * `move_token`, which is the only thing that keeps a flier aloft past `end_turn`.
   */
  function startedFight(): EncounterState {
    let s = emptyEncounter("enc", "Arena");
    const roster: Combatant[] = [
      spawnRealMonstrosity("mon", { pos: squareCell(0, 0) }),
      spawnRealMonstrosity("mon2", { pos: squareCell(8, 8) }),
      combatant("pc1", { allegiance: "pc", pos: squareCell(0, 12) }),
    ];
    for (const c of roster) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    }
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    return drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
  }

  test("REAL TURN CYCLE: the Monstrosity is grounded until its FIRST activation, then takes off at turn start", () => {
    let s = startedFight();
    expect(statusNames(s, "mon")).toEqual(["Biological"]); // before its turn: on the ground, and Prone-able.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon")).toEqual(["Biological", "Flying"]);
  });

  test("THE CAN'T-MOVE GATE, through the REAL TURN CYCLE: a Stunned Monstrosity does not take off at its own turn start, and re-arms the turn after the status is lifted", () => {
    let s = startedFight();
    s = unwrap(applyEncounter(s, { type: "apply_status", actorId: "gm", combatantId: "mon", status: "Stunned" })).state;

    // THE ARM. The production `driveActivation` hook chain fires turn_start for real; the clause
    // must decline. Before the gate this planted Flying on a creature RAW says is falling.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon")).toEqual(["Biological", "Stunned"]);
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });

    // Lift the status, and the next turn start puts it back in the air — the gate suppresses the
    // grant while the bar stands, it does not retire the trait.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon2" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon2" });
    s = drive(s, { type: "end_round", actorId: "gm" });
    s = unwrap(applyEncounter(s, { type: "remove_status", actorId: "gm", combatantId: "mon", status: "Stunned" })).state;
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" }); // alternation: the PC side opens the round.
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon")).toEqual(["Biological", "Flying"]);
  });

  test("REAL TURN CYCLE, THE PERSISTENCE ARM: a Monstrosity that MOVED stays airborne through end_turn, through another unit's whole turn, and into the next round — 'doesn't need to land at the end of movements'", () => {
    let s = startedFight();
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });

    // It must actually MOVE to stay up — RAW Core p.63, "when flying, characters must move at
    // least 1 space on their turn or begin falling," which `applyEndTurn` already enforces off the
    // `spentMove` counter. That rule is pinned as this arm's paired opposite, below.
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "mon", to: squareCell(1, 0) })).state;

    // THE ARM. `npcf_blur_witch` clears its status here; Winged deliberately authors no turn-end
    // clause, so the flight rides out the turn edge. Pasting Blur's second clause into this entry
    // reddens this line and the three below it.
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon")).toContain("Flying");

    // A second unit takes an entire turn — RAW leaves the Monstrosity airborne throughout.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon2" });
    expect(statusNames(s, "mon")).toContain("Flying");
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon2" });
    expect(statusNames(s, "mon")).toContain("Flying");

    // …and a full round later it is still up, with exactly ONE instance: `status_add` is
    // idempotent by name, so re-planting every turn never stacks.
    s = drive(s, { type: "end_round", actorId: "gm" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon").filter((n) => n === "Flying")).toEqual(["Flying"]);
  });

  test("REAL TURN CYCLE, THE PAIRED OPPOSITE — RAW Core p.63's first flight risk, which the ENGINE already enforces: a Monstrosity that spent NO movement LANDS at end_turn, and this clause puts it back up next turn", () => {
    let s = startedFight();
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon")).toContain("Flying");

    // No `move_token` this time. `applyEndTurn` strips Flying off the `spentMove === 0` counter
    // ("when flying, characters must move at least 1 space on their turn or begin falling"). This
    // arm is why the entry authors NO turn-end clear of its own: the fall rule already covers the
    // case RAW wants covered, and doubling it would ground a Monstrosity that DID move.
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon")).toEqual(["Biological"]);

    // …and the pairing that makes the standing grant read like the printed election: it is back in
    // the air at its next turn start.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon2" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon2" });
    s = drive(s, { type: "end_round", actorId: "gm" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
    expect(statusNames(s, "mon")).toEqual(["Biological"]); // still grounded right up to its own activation
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon")).toContain("Flying");
  });

  // ── THE HONEST HALF: the disclosure, and the manual restore it points at ────────────────────

  test("GAP DISCLOSURE: the turn-start fire pushes the GM-facing advisory onto the warnings channel, naming the election deviation AND its demand", () => {
    const fired = fireLifecycle({ state: arena(spawnRealMonstrosity("mon")), id: "mon", point: "turn_start", overlay: OVERLAY });
    if (!fired) throw new Error("expected turn_start to fire");
    const advisory = fired.warnings.find((w) => w.startsWith("WINGED —"));
    expect(advisory).toBeDefined();
    expect(advisory).toContain("ELECTION");
    expect(advisory).toContain("standing_optional_flight_election");
    expect(advisory).toContain("PRONE");
    // The advisory must not overclaim: the two RAW carve-outs pinned above are named in it.
    expect(advisory).toContain("ENGAGEMENT");
    expect(advisory).toContain("cannot END a move on an occupied cell");
  });

  test("THE MANUAL RESTORE is a real, enumerated, fireable row — bare id, Free, activate-routed — even though the compendium feature has NO actions[] to mint an affordance from", () => {
    const airborne = airborneArena();
    // The premise: no affordance record exists for this id anywhere on the frozen table.
    expect((airborne.combatants.mon!.base.affordances ?? []).some((a) => a.key.startsWith(ENTITY_ID))).toBe(false);

    const rows = enumerateActions({ combatant: airborne.combatants.mon!, compendium: v3Compendium(), overlay: OVERLAY, state: airborne });
    const land = rows.find((r) => r.id === ENTITY_ID);
    expect(land).toBeDefined(); // via enumerateActions' pilotEffects branch / carriedPilotFrameActionIds
    expect(land!.source).toBe("granted");
    expect(land!.cost).toBe("Free");
    expect(land!.route).toBe("activate");
    expect(land!.resolvable).toBe(true);
    expect(land!.conditionUnmet).toBe(false); // airborne ⇒ landing is available
    // …and it is NOT a composite: a `:0` row would mean an affordance record we just proved absent.
    expect(rows.some((r) => r.id === `${ENTITY_ID}:0`)).toBe(false);
  });

  test("THE MANUAL RESTORE, gated honestly: the same row reads conditionUnmet on a Monstrosity that is already on the ground", () => {
    const grounded = groundedArena();
    const rows = enumerateActions({ combatant: grounded.combatants.mon!, compendium: v3Compendium(), overlay: OVERLAY, state: grounded });
    const land = rows.find((r) => r.id === ENTITY_ID);
    expect(land).toBeDefined();
    expect(land!.conditionUnmet).toBe(true);
  });

  test("THE MANUAL RESTORE actually works: firing it removes Flying, and the Prone immunity goes with it — the election is handed back to the GM in the one direction that matters", () => {
    const airborne = airborneArena();
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ENTITY_ID };
    const r = resolvedOrThrow(resolveActivate({ state: airborne, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    const removes = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removes.map((s) => [s.target, s.status])).toEqual([["mon", "Flying"]]);
    expect(r.warnings.some((w) => w.startsWith("LANDED —"))).toBe(true);

    const landed = unwrap(applyEncounter(airborne, r.command)).state;
    expect(statusNames(landed, "mon")).toEqual(["Biological"]);
    // The consequence loop closes: on the ground, Prone lands again.
    expect(statusBlockedByImmunity({ state: landed, targetId: "mon", name: "Prone", overlay: OVERLAY })).toBe(false);
    // …and so does the movement half.
    const foe = combatant("foe", { allegiance: "pc", pos: squareCell(3, 0) });
    const withFoe = unwrap(applyEncounter(landed, { type: "add_combatant", actorId: "gm", combatant: foe })).state;
    expect(classifyOccupant(withFoe.combatants.mon!, withFoe.combatants.foe!)).toBe("blocked");
  });

  test("THE MANUAL RESTORE is an honest no-op when already grounded — the clause condition gates it, so a mis-fire cannot double-remove or leak steps", () => {
    const grounded = groundedArena();
    const intent: RequestActivate = { type: "request_activate", actor: "mon", action: ENTITY_ID };
    const r = resolvedOrThrow(resolveActivate({ state: grounded, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: OVERLAY } }));
    expect(r.steps).toEqual([]);
    expect(r.warnings.some((w) => w.toLowerCase().includes("condition"))).toBe(true);
    expect(r.warnings.some((w) => w.startsWith("LANDED —"))).toBe(false);
  });

  test("THE RE-ARM, through the real referee: land mid-turn, and the NEXT turn start puts the Monstrosity back in the air — this is what stands in for RAW's per-move election", () => {
    let s = startedFight();
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon")).toContain("Flying");

    // Land it by hand, mid-turn.
    const r = resolvedOrThrow(resolveActivate({
      state: s,
      intent: { type: "request_activate", actor: "mon", action: ENTITY_ID } as RequestActivate,
      input: diceInputSource(scriptedDiceSource([])),
      actorId: "authority",
      effects: { overlay: OVERLAY },
    }));
    s = unwrap(applyEncounter(s, r.command)).state;
    expect(statusNames(s, "mon")).not.toContain("Flying");

    // It STAYS landed for the rest of this turn and through the round…
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon")).not.toContain("Flying");
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon2" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "mon2" });
    s = drive(s, { type: "end_round", actorId: "gm" });
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" });
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "pc1" });
    expect(statusNames(s, "mon")).not.toContain("Flying");

    // …until its own next turn start re-arms the flight.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "mon" });
    expect(statusNames(s, "mon")).toContain("Flying");
  });
});
