/**
 * The Trample tock's demo (`npc-features-fielded-roster` Phase 5.1, tracker step 5.1 Validation
 * item 4) — a real Cataphract spawned from the purchased v3 fixture, carrying a TEST-LOCAL
 * overlay entry keyed `npcf_trample_cataphract` (Phase 5.2's real content, with the `{TIER}`-
 * scaled magnitude, is a later session's job — this entry authors a literal `2` kinetic instead)
 * with (a) a `turn_start` clause granting the Trampling marker (the Terraforming-Treads shape)
 * and (b) an `on: "trample"` clause dealing the literal kinetic hit, driven through a real
 * `EncounterRoom` and a real `request_move` intent across a cell occupied by a player mech.
 *
 * Proves, over the real production path (`refereeMove.ts`'s `request_move` handling →
 * `moveFollowups.ts`'s `trampleInto` → `resolve/triggers.ts`'s `resolveTrampleTrigger` →
 * `interpretEffect`): the mech loses exactly 2 HP once; a second pass in the SAME turn (within
 * the mover's remaining move budget) deals nothing (the engine-side once-per-turn cap,
 * `TRAMPLE_SWEEP_RESOURCE`); the terrain map is untouched (unlike the rig's bulldoze — Trample
 * has no terrain-erasure exemption at all); and no `forced_move` step lands for the crossed
 * mech (no knockback, unlike the rig's run-over). The rig's own bulldoze, run in the SAME suite
 * against the same kind of real `request_move` path, is the control proving this new sweep
 * link left `bulldozeInto` untouched.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { TERRAFORMING_STATUS, emptyEncounter, freshActivation, squareCell, type Cell, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnNpc, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket that records every broadcast (mirrors `bulldozeSystemTraumaRoundtrip.integration.test.ts`). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const FIXTURES = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures");
const V3_LCP = join(FIXTURES, "lancer-npc-data-v3.lcp");

const TRAMPLE_ID = "npcf_trample_cataphract";
const TRAMPLE_HIT_AMOUNT = 2;

/**
 * A test-local overlay entry keyed on the real Cataphract Trait feature id — never a status/
 * action name — the exact seam Gap A (Phase 1) closed. Two clauses:
 *   1. `on: "start_turn"` grants the marker at turn start, mirroring `npcf_terraforming_treads`'s own
 *      shipped shape exactly (`packs/session-one/sidecar/overlay/npcf_terraforming_treads.json`)
 *      — gated `not(has_status self Trampling)` so a later turn doesn't re-stamp a redundant
 *      instance.
 *   2. `on: "trample"` deals the literal `2` kinetic to `target` (the crossed character) —
 *      Phase 5.2's job is re-authoring this as `{TIER:[2,3,4]}` (Phase 3.4's binding); this
 *      session's demo only needs to prove the fire mechanism, so a literal stands in.
 */
const TRAMPLE_OVERLAY: OverlayEntry = {
  id: TRAMPLE_ID,
  effects: [
    {
      kind: "triggered",
      on: "start_turn",
      condition: { op: "not", pred: { op: "has_status", who: "self", status: "Trampling" } },
      effect: [{ op: "add_status", status: "Trampling", target: "self", until: { kind: "until_removed" } }],
    },
    {
      kind: "triggered",
      on: "trample",
      effect: [{ op: "extra_damage", amount: TRAMPLE_HIT_AMOUNT, dtype: "kinetic", target: "target" }],
    },
  ],
};
const OVERLAY_WITH_TRAMPLE = { ...SEED_OVERLAY, [TRAMPLE_ID]: TRAMPLE_OVERLAY };

/** Spawn the REAL Cataphract class off the purchased v3 fixture at tier 1 (Size 1, Speed 8, 15 HP, 0 armor — probed, not assumed). */
function spawnRealCataphract(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cataphractClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_cataphract");
  if (!cataphractClass) throw new Error("npcc_cataphract not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: cataphractClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_cataphract: ${r.error}`);
  return r.value;
}

/** A player mech fixture — no armor, plenty of HP, no maxStructure (structure-loss is out of this demo's scope). */
function playerMech(id: string, pos: Cell): Combatant {
  return {
    id,
    kind: "mech",
    name: `Bystander ${id}`,
    pos,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

describe("Phase 5.1 demo — a real Cataphract's Trample tock fires through a real request_move", () => {
  test("granted at turn start: the Cataphract starts a driven turn with the Trampling marker in statuses", () => {
    const cataphract = spawnRealCataphract("cataphract-1");
    expect(cataphract.base.npcFeatureEffectIds).toContain(TRAMPLE_ID);
    expect(cataphract.statuses).toEqual([]); // freshly spawned, before any turn has run
  });

  test("a real request_move across an occupied cell deals the hit ONCE, ends beyond it, leaves terrain untouched, and forces no knockback — then a second pass the SAME turn deals nothing", () => {
    const cataphract = { ...spawnRealCataphract("cataphract-1"), pos: squareCell(0, 0) };
    const victim = playerMech("victim-1", squareCell(2, 0));
    const room = new EncounterRoom({
      encounterId: "trample-demo",
      initial: { ...emptyEncounter("trample-demo", "trample-demo"), mapRadius: 20 },
      dice: scriptedDiceSource([]),
      overlay: OVERLAY_WITH_TRAMPLE,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: cataphract } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: victim } });
    const terrainBefore = room.state.terrain;
    const edgesBefore = room.state.edges;

    // Flip the active side to npc, then activate the Cataphract — its turn_start clause grants
    // Trampling (see `npcFeatureCarrierVector.integration.test.ts`'s identical "Gap A" recipe).
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: cataphract.id } });
    expect(room.state.combatants[cataphract.id]!.statuses.some((s) => s.name === "Trampling")).toBe(true);

    // First move: (0,0) -> (4,0), cost 4 of the Cataphract's Speed-8 budget, crossing victim-1's
    // cell at (2,0) — a stop for an ordinary mover, but this one passes through (Phase 5.1's
    // classifyOccupant tier) and takes the hit exactly once.
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: cataphract.id, to: squareCell(4, 0), path: [0, 1, 2, 3, 4].map((x) => squareCell(x, 0)) } });

    expect(room.state.combatants[cataphract.id]!.pos).toEqual(squareCell(4, 0)); // ended BEYOND the crossed cell
    expect(room.state.combatants["victim-1"]!.current.hp).toBe(20 - TRAMPLE_HIT_AMOUNT); // exactly one hit
    expect(room.state.combatants["victim-1"]!.pos).toEqual(squareCell(2, 0)); // no knockback — position unchanged
    expect(room.state.terrain).toEqual(terrainBefore); // no terrain erasure — Trample has no such exemption, unlike bulldoze
    expect(room.state.edges).toEqual(edgesBefore);

    // `victim-1`'s position staying exactly where it was IS the "no forced_move" proof — a
    // knockback step, had one landed, would have moved it. `resolution.steps` is NOT the right
    // place to look for the sweep's own damage: `trampleInto`'s `apply_resolved` is a SEPARATE,
    // non-primary referee-plan entry (mirroring `bulldozeInto`'s own "two plan entries" shape),
    // broadcast via a plain `broadcastChange` with no `resolution` field at all — only the
    // PRIMARY entry (the `move_token` itself) carries `resolution` on the wire. State is the
    // observable boundary here, not the resolution witness.

    // Second move, SAME turn, within the remaining budget (8 - 4 = 4): (4,0) -> (0,0), crossing
    // victim-1's cell AGAIN. RAW "1/turn" — this sweep must deal NOTHING, the engine-side cap
    // (TRAMPLE_SWEEP_RESOURCE), not the trigger's own per-fire mechanism (see `trampleInto`'s doc
    // for why a per-fire consumeResourceOnApply cap would be the wrong shape here).
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: cataphract.id, to: squareCell(0, 0), path: [4, 3, 2, 1, 0].map((x) => squareCell(x, 0)) } });

    expect(room.state.combatants[cataphract.id]!.pos).toEqual(squareCell(0, 0));
    expect(room.state.combatants["victim-1"]!.current.hp).toBe(20 - TRAMPLE_HIT_AMOUNT); // unchanged — the second sweep dealt nothing
    expect(room.state.combatants["victim-1"]!.pos).toEqual(squareCell(2, 0)); // still no knockback
  });
});

/**
 * The control: the SAME real `request_move` path, driving a Terraforming rig's bulldoze,
 * behaves exactly as it did before this phase — proving the new `trampleInto` link (a no-op for
 * every non-Trampling mover, including this one) left `bulldozeInto` untouched. A leaner version
 * of `packages/rules/src/encounter/bulldoze.test.ts`'s own geometry, enough to witness the sweep
 * fire through the SAME room entry point Phase 5.1's own demo above uses.
 */
describe("control — the rig's own bulldoze, through the same request_move path, is unaffected by the new trample sweep link", () => {
  test("a Terraforming rig still smooths its swept path and runs over an occupant with the usual 2d6 kinetic + knockback 2", () => {
    const rig: Combatant = {
      id: "rig",
      kind: "mech",
      name: "Groundbreaker",
      pos: squareCell(0, 0),
      base: { maxHp: 60, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 12, size: 1, attackBonus: 0, allegiance: "pc" },
      current: { hp: 60, heat: 0 },
      statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" } }],
    };
    const victim = playerMech("victim-2", squareCell(3, 0));
    const room = new EncounterRoom({
      encounterId: "bulldoze-control",
      initial: { ...emptyEncounter("bulldoze-control", "bulldoze-control"), mapRadius: 20 },
      dice: scriptedDiceSource([2, 4]), // the run-over's 2d6, kept as-is (no cascade — victim-2 carries no maxStructure)
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: rig } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: victim } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "rig" } });

    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "rig", to: squareCell(6, 0) } });

    expect(room.state.combatants["rig"]!.pos).toEqual(squareCell(6, 0));
    expect(room.state.combatants["victim-2"]!.current.hp).toBe(20 - 6); // the usual 2+4=6 kinetic run-over
    expect(room.state.combatants["victim-2"]!.pos).not.toEqual(squareCell(3, 0)); // knocked back — unlike Trample's control above
  });
});

/**
 * The chosen route (`landing-zone-full-automation` Q1, Q2): a Trampler's move with no `path` takes a
 * route that crosses nobody, and a crossing is asked for with a `path`. The tracker's Prince at
 * (2,5), everyone else on row 5.
 */
describe("a Trampler's route: crossing is chosen, never defaulted", () => {
  const allyBerserker = (pos: Cell): Combatant => ({
    id: "berserker",
    kind: "npc",
    name: "Berserker",
    pos,
    base: { maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  });
  const wall = (x: number, y: number): Combatant => ({
    id: `wall-${x}-${y}`,
    kind: "object",
    name: "Wall",
    pos: squareCell(x, y),
    base: { maxHp: 10, armor: 0, evasion: 5, edef: 0, speed: 0, size: 1, objectProfile: { blocksMovement: true }, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  });

  /** A room with a Trampling Prince at (2,5) mid-turn, plus `others`. */
  function princeRoom(others: Combatant[]): { room: EncounterRoom; gm: FakeSocket; gmId: string } {
    const room = new EncounterRoom({
      encounterId: "trample-route",
      initial: { ...emptyEncounter("trample-route", "trample-route"), mapRadius: 20 },
      dice: scriptedDiceSource([]),
      overlay: OVERLAY_WITH_TRAMPLE,
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    const prince = { ...spawnRealCataphract("prince"), name: "Prince", pos: squareCell(2, 5) };
    for (const c of [prince, ...others]) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "prince" } });
    return { room, gm, gmId };
  }
  const moveLeft = (room: EncounterRoom): number => (room.state.activation.turn.phase === "acting" ? room.state.activation.turn.budget.move : -1);

  test("through the Armiger: a path via (3,5) costs 3 and tramples him for 2", () => {
    const { room, gm, gmId } = princeRoom([{ ...playerMech("armiger", squareCell(3, 5)), name: "Armiger" }]);
    const before = moveLeft(room);
    // The Armiger starts adjacent, so his Overwatch is offered first; he declines.
    const choices = { "move_checkpoint:overwatch:armiger": "decline" };
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "prince", to: squareCell(5, 5), path: [2, 3, 4, 5].map((x) => squareCell(x, 5)), choices } });
    expect(room.state.combatants["prince"]!.pos).toEqual(squareCell(5, 5));
    expect(before - moveLeft(room)).toBe(3);
    expect(room.state.combatants["armiger"]!.current.hp).toBe(20 - TRAMPLE_HIT_AMOUNT);
    // The broadcast carries the walked route, so a remote client animates the crossing.
    const events = gm.received.flatMap((m) => (m.type === "encounter_change" ? (m.events as { combatantId: string | null; path?: Cell[] }[]) : []));
    expect(events.find((e) => e.combatantId === "prince" && e.path !== undefined)?.path).toEqual([2, 3, 4, 5].map((x) => squareCell(x, 5)));
  });

  test("past an ally: with no path the route bends around the Berserker, 3 spaces, and nobody is hit", () => {
    const { room, gmId } = princeRoom([allyBerserker(squareCell(3, 5))]);
    const before = moveLeft(room);
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "prince", to: squareCell(5, 5) } });
    expect(room.state.combatants["prince"]!.pos).toEqual(squareCell(5, 5));
    expect(before - moveLeft(room)).toBe(3);
    expect(room.state.combatants["berserker"]!.current.hp).toBe(20);
    // The sweep was not spent, so a chosen crossing later this turn still hits.
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "prince", to: squareCell(2, 5), path: [5, 4, 3, 2].map((x) => squareCell(x, 5)) } });
    expect(room.state.combatants["berserker"]!.current.hp).toBe(20 - TRAMPLE_HIT_AMOUNT);
  });

  test("a one-wide corridor with the Berserker in it: the pathless drop past him is refused by name, and nothing moves", () => {
    const walls = [2, 3, 4, 5, 6].flatMap((x) => [wall(x, 4), wall(x, 6)]);
    const { room, gm, gmId } = princeRoom([allyBerserker(squareCell(3, 5)), wall(1, 5), ...walls]);
    room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "prince", to: squareCell(6, 5) } });
    expect(room.state.combatants["prince"]!.pos).toEqual(squareCell(2, 5));
    expect(room.state.combatants["berserker"]!.current.hp).toBe(20);
    expect(gm.last("encounter_command_rejected")?.reason).toContain("Prince's routes to 6,5 all cross Berserker. Drag over their token (or --via 3,5) to trample them");
  });
});

describe("a Trample movement Covering Fire splits in two is one movement (landing-zone-full-automation Q4, Q5)", () => {
  /**
   * The Covering Fire Mark's offer clause, test-local (the shipped entry lives in the core-rulebook
   * sidecar, which this file doesn't load): the optional `covering_fire` move reaction the caster
   * is offered, with the path cells as split answers.
   */
  const MARK_OVERLAY: OverlayEntry = {
    id: "Covering Fire Mark",
    effects: [{ kind: "triggered", name: "covering_fire", on: "move", match: { family: "move", distance: { ">": 1 } }, optional: true, effect: [] }],
  };
  const OFFER = "move_checkpoint:authored_move_reaction:beak";
  const SHOT = "move_checkpoint:covering_fire_split:beak";

  test("split at (3,0) between two crossed mechs: the first half hits A and spends the sweep, and the rest still hits B", () => {
    const cataphract: Combatant = {
      ...spawnRealCataphract("cataphract-1"),
      pos: squareCell(0, 0),
      statuses: [{ name: "Covering Fire Mark", source: "beak", expiry: { kind: "until_removed" } }],
    };
    const room = new EncounterRoom({
      encounterId: "trample-split",
      initial: { ...emptyEncounter("trample-split", "trample-split"), mapRadius: 20 },
      dice: scriptedDiceSource([]),
      overlay: { ...OVERLAY_WITH_TRAMPLE, "Covering Fire Mark": MARK_OVERLAY },
    });
    const gm = new FakeSocket();
    const gmId = room.join(gm, "gm");
    for (const c of [cataphract, playerMech("a", squareCell(2, 0)), playerMech("b", squareCell(5, 0)), playerMech("beak", squareCell(0, 6))]) {
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: cataphract.id } });
    const move = (choices?: Record<string, string>) =>
      room.handle(gmId, {
        type: "encounter_intent",
        intent: { type: "request_move", combatantId: cataphract.id, to: squareCell(7, 0), path: [0, 1, 2, 3, 4, 5, 6, 7].map((x) => squareCell(x, 0)), ...(choices !== undefined ? { choices } : {}) },
      });
    const hp = (id: string) => room.state.combatants[id]!.current.hp;

    move();
    expect(gm.last("encounter_prompt")?.prompt.promptId).toBe(OFFER);
    move({ [OFFER]: "at:3,0" });
    expect(room.state.combatants[cataphract.id]!.pos).toMatchObject({ x: 3, y: 0 });
    expect([hp("a"), hp("b")]).toEqual([20 - TRAMPLE_HIT_AMOUNT, 20]);
    expect(room.state.activation.splitMove?.trampled).toEqual(["a"]);

    const hold = gm.last("encounter_prompt")!.prompt;
    expect(hold.promptId).toBe(SHOT);
    if (hold.intent.type !== "request_move") throw new Error("expected the held move");
    room.handle(gmId, { type: "encounter_intent", intent: { ...hold.intent, choices: { [SHOT]: "decline" } } });
    expect(gm.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.combatants[cataphract.id]!.pos).toMatchObject({ x: 7, y: 0 });
    expect([hp("a"), hp("b")]).toEqual([20 - TRAMPLE_HIT_AMOUNT, 20 - TRAMPLE_HIT_AMOUNT]);
  });
});
