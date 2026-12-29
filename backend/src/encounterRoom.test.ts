/**
 * Tests for the `EncounterRoom` — the server-authoritative encounter ws room.
 *
 * Two layers:
 *
 *  (a) **Synchronous fake-socket semantics** — no real websocket, no timing.
 *      Pins the room's broadcast + undo invariants so a regression (e.g. a
 *      command that stops broadcasting) shows here instantly.
 *
 *  (b) A **real-ws two-client integration test** — re-serves the actual backend
 *      on an ephemeral port and drives the real `/ws/encounter` handler with two
 *      `WebSocket` clients joining the SAME encounter; one sends a command, the
 *      other observes the broadcast live. This is the proof the closure-captured
 *      `id`/`room` binding actually delivers — a WeakMap-keyed-WSContext binding
 *      silently drops every message, and only a real-ws test catches it.
 *
 * The room registry is a module-level singleton in `index.ts`, so the real-ws
 * test uses a **distinct `encounterId` per test** to avoid cross-test state.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CORE_POWER_POOL, customTerrainCell, effectAffordance,grantedAffordance,findAffordance, emptyEncounter, hasStatus, HIDDEN_STATUS, INVISIBLE_STATUS, PROWLING_STATUS, OVERCHARGE_COUNT_RESOURCE, REACTION_SLOT_ALLOWANCE, activeAttack, terrainVisibility, worldFor, grantedActionAllowanceKey, grantedActionAllowanceBonus, freeActionUses, GRANT_FREE_QUICK_ACTION_SENTINEL, resourceCapKey, hexCell, squareCell, type AreaEffect, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { scriptedDiceSource, MELTDOWN_RESOURCE, spawnMine, spawnNpc, jockeyAttachSteps, rideAttachSteps, loadOverlay, SEED_OVERLAY, GRAPPLED_STATUS, checkGrantedActionLegality, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import {
  WS_ENCOUNTER_PATH,
  encode,
  decode,
  unwrap,
  type EncounterServerMessage,
  type GameDecisionMessage,
  type DirectiveTarget,
} from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket, type EncounterFeedBridge } from "./encounterRoom";

/** The acting unit's per-turn budget; throws if idle (tests read it only mid-turn). */
function actingBudget(state: EncounterState) {
  if (state.activation.turn.phase !== "acting") throw new Error("expected an acting turn");
  return state.activation.turn.budget;
}

/**
 * A minimal valid mech combatant fixture (frozen base + tracked current). No
 * frozen weapons → the resolver uses its fallback 1d6 kinetic strike;
 * `attackBonus` defaults to 0. `evasion`/`armor` are overridable so a test can
 * pin a guaranteed hit or a known mitigation.
 */
type MechArgs = {
  id: string;
  name: string;
  maxHp?: number;
  evasion?: number;
  armor?: number;
  /** The once-per-turn exception seam — a synthetic override for a test proving it. */
  actionAllowances?: Record<string, number>;
  /** An equipped system list, for reachability fixtures (e.g. a cascade-immune AI system). */
  equippedSystems?: Combatant["base"]["equippedSystems"];
  /**
   * The ENGINEERING HASE axis — the save ROLL BONUS burn and dangerous terrain read
   * (`decisions/0163`). Absent means the RAW `+0` floor, which is the honest default for a
   * fixture that never says otherwise; a test whose subject is a save PASSING has to supply it.
   */
  engineering?: number;
};
function mech(args: MechArgs): Combatant {
  const { id, name, maxHp = 10, evasion = 8, armor = 0, actionAllowances, equippedSystems, engineering } = args;
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp, maxHeat: 6, armor, evasion, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
      ...(engineering !== undefined ? { engineering } : {}),
      ...(actionAllowances ? { actionAllowances } : {}),
      ...(equippedSystems ? { equippedSystems } : {}),
    },
    current: { hp: maxHp, heat: 0 },
    statuses: [],
  };
}

/**
 * Places a fixture at a square-grid cell (`x,0` by default) — LoS-safe positioning for the
 * tech-attack/activate gates (`checkTechRange`/`checkTechLoS`), which require BOTH combatants to
 * be placed on the map before Invade/Lock On/Scan resolve. Two placed cells on otherwise-empty
 * terrain always have a clear sightline (no `set_terrain` call needed). A structural `pos` set
 * directly on the fixture (not a `move_token` PLAY move) — no turn/budget needed.
 */
function at(c: Combatant, x: number, y = 0): Combatant {
  return { ...c, pos: { grid: "square", x, y } };
}

/**
 * Drive a full no-op turn for combatant `id` over the room — the RAW two-phase play path:
 * `activate_unit` (fires the start-of-turn hooks — `save_ends` re-save, the meltdown countdown
 * **tick** — for `id`) then `end_turn` (fires the end-of-turn hooks — burn tick, the meltdown
 * **detonation check**, `target_next_turn_end` expiry — for `id`).
 * The detonation check fires at `end_turn`, NOT `activate_unit` — a countdown ticked to 0 by
 * THIS activation's start survives the turn and blasts only when the turn ends. This is what
 * the room's `applyActivation`/`applyEndTurn` chain off, so it is how the turn-boundary hooks
 * fire on the play path.
 */
function takeTurn(room: EncounterRoom, aid: string, id: string): void {
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: id } });
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: id } });
}

// ── (a) synchronous fake-socket semantics ─────────────────────────────────────

/** A fake socket that records every decoded message it's sent. */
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

describe("EncounterRoom (fake sockets)", () => {
  test("join sends encounter_welcome (state + id + packs) and the actor's initial undo_state", () => {
    const room = new EncounterRoom({ encounterId: "enc-a" });
    const a = new FakeSocket();
    const id = room.join(a, "a");

    const welcome = a.last("encounter_welcome")!;
    expect(welcome.you.id).toBe(id);
    expect(welcome.encounterId).toBe("enc-a");
    expect(welcome.state).toEqual(emptyEncounter("enc-a", "enc-a"));
    // The room advertises its loaded core pack set — non-empty (it resolves NPC/frame data).
    expect(welcome.packs.length).toBeGreaterThan(0);
    expect(a.last("undo_state")).toEqual({
      type: "undo_state",
      canUndo: false,
      canRedo: false,
      undoLabel: null,
      redoLabel: null,
    });
  });

  test("a command broadcasts the whole new raw state to BOTH sockets", () => {
    const room = new EncounterRoom({ encounterId: "enc-b" });
    const a = new FakeSocket();
    const b = new FakeSocket();
    const aid = room.join(a, "a");
    room.join(b, "b");

    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: aid, combatant: mech({ id: "c1", name: "Everest" }) },
    });

    // Both sockets received the authoritative new raw state — this is the broadcast a
    // WeakMap-keyed handler binding silently drops.
    for (const s of [a, b]) {
      const change = s.last("encounter_change")!;
      expect(change).toBeDefined();
      const state = change.state as ReturnType<typeof emptyEncounter>;
      expect(state.combatants["c1"]).toBeDefined();
      expect(state.order).toContain("c1");
    }
    expect(room.state.combatants["c1"]).toBeDefined();
  });

  test("two sockets on the SAME slot both get broadcasts; one leaving keeps the other live", () => {
    // The CLI-driver + browser-watcher case: a GM drives from `lvtt` (a short-lived
    // connection) while watching in a browser — BOTH sockets bind to the `gm` slot.
    // A `Map<slotId, socket>` would evict the browser when the CLI joins, so CLI-driven
    // changes never reach it; a slot has to fan out to a Set of sockets.
    const room = new EncounterRoom({ encounterId: "enc-coview" });
    const browser = new FakeSocket();
    const cli = new FakeSocket();
    const gm = room.join(browser, "gm");
    room.join(cli, "gm");
    expect(room.size).toBe(2); // both live, not "latest wins"

    room.handle(gm, {
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: gm, combatant: mech({ id: "c1", name: "Everest" }) },
    });
    for (const s of [browser, cli]) {
      const st = s.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>;
      expect(st.combatants["c1"]).toBeDefined();
    }

    // The CLI leaves with its OWN socket; the browser stays bound to the slot and keeps
    // receiving broadcasts.
    room.leave("gm", cli);
    expect(room.size).toBe(1);
    room.handle(gm, {
      type: "encounter_command", seq: 1,
      command: { type: "set_hp", actorId: gm, combatantId: "c1", hp: 4 },
    });
    expect((browser.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>).combatants["c1"]!.current.hp).toBe(4);

    room.leave("gm", browser);
    expect(room.size).toBe(0);
  });

  test("rooms place / rename / delete broadcast to both clients and undo (combat-map-visuals Phase 5)", () => {
    const room = new EncounterRoom({ encounterId: "enc-rooms" });
    const a = new FakeSocket();
    const b = new FakeSocket();
    const aid = room.join(a, "a");
    room.join(b, "b");
    const R = { id: "r1", name: "ROOM 1", rects: [{ x: 0, y: 0, w: 2, h: 2 }] };

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_room", actorId: aid, room: R } });
    for (const s of [a, b]) {
      const st = s.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>;
      expect(st.rooms!["r1"]).toEqual(R);
    }

    // A rename is the same command with the same id and a new name.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_room", actorId: aid, room: { ...R, name: "Bridge" } } });
    expect(room.state.rooms!["r1"]!.name).toBe("Bridge");
    for (const s of [a, b]) {
      expect((s.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>).rooms!["r1"]!.name).toBe("Bridge");
    }

    // The `set_room` inverse is symmetric: undo restores the prior name.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.rooms!["r1"]!.name).toBe("ROOM 1");

    // Delete → both clients see it gone; undo brings it back exactly.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "remove_room", actorId: aid, roomId: "r1" } });
    expect(room.state.rooms!["r1"]).toBeUndefined();
    expect((b.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>).rooms!["r1"]).toBeUndefined();
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.rooms!["r1"]).toEqual(R);
  });

  test("encounter gameplay undo is ONE shared LIFO stack — cross-actor undo pops the top cleanly (encounter-shared-undo Phase 2, decisions/0101 D3.4)", () => {
    // Un-gated room (no `roleOf`): every caller is treated as full/GM access
    // (`EncounterRoom.undoPartitionFor`'s un-gated fallback), so undo/redo always
    // walks the ONE shared gameplay stack regardless of who issues the
    // `encounter_undo`. A cross-actor intervening edit therefore never produces a
    // stale inverse: undo always pops the shared stack's TOP (the most-recently-applied
    // command, whoever issued it), which always applies cleanly.
    const room = new EncounterRoom({ encounterId: "enc-c" });
    const a = new FakeSocket();
    const b = new FakeSocket();
    const aid = room.join(a, "a");
    const bid = room.join(b, "b");

    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: aid, combatant: mech({ id: "c1", name: "Everest" }) },
    });
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_hp", actorId: aid, combatantId: "c1", hp: 3 },
    });
    expect(room.state.combatants["c1"]!.current.hp).toBe(3);

    // Undo pops the shared stack's top (set_hp → back to 10).
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["c1"]!.current.hp).toBe(10);

    // B's removal puts its inverse (add_combatant, restoring "c1") on the SAME shared
    // stack, as its new top.
    room.handle(bid, {
      type: "encounter_command", seq: 1,
      command: { type: "remove_combatant", actorId: bid, combatantId: "c1" },
    });
    expect(room.state.combatants["c1"]).toBeUndefined();

    // Undo again, issued by "a" — irrelevant under the shared stack, since there is only
    // ONE stack to pop regardless of caller. It pops the CURRENT top, which is B's own
    // inverse, so "c1" is restored rather than left removed. A per-actor model would hit
    // A's now-stale `remove_combatant` inverse here; the shared LIFO stack never reaches
    // a stale entry, because it always pops whatever was JUST pushed.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["c1"]).toBeDefined();
    expect(room.state.combatants["c1"]!.current.hp).toBe(10);

    // One more undo walks all the way back to A's original `add_combatant`'s inverse.
    room.handle(bid, { type: "encounter_undo" });
    expect(room.state.combatants["c1"]).toBeUndefined();
  });
});

// ── (a2) resolution intents through the room ──────────────────────────────────

/**
 * Build a room seeded with two combatants and a SCRIPTED dice source so an attack
 * resolves deterministically. `dice` is the authority's draw stream; the client
 * never supplies dice. Returns the room + the attacker socket's id.
 */
function arenaRoom(
  dice: number[],
  target = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 }),
  attacker = mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 }),
): {
  room: EncounterRoom;
  a: FakeSocket;
  aid: string;
} {
  const room = new EncounterRoom({ encounterId: "enc-intent", initial: emptyEncounter("enc-intent", "enc-intent"), dice: scriptedDiceSource(dice) });
  const a = new FakeSocket();
  const aid = room.join(a, "a");
  for (const c of [attacker, target]) {
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: aid, combatant: c },
    });
  }
  return { room, a, aid };
}

describe("EncounterRoom — resolution intents (the authority resolves)", () => {
  test("an encounter_intent resolves on the authority, drops HP, and broadcasts", () => {
    // d20=15 (+0 bonus = 15 ≥ evasion 8 → hit, <20 not crit), fallback 1d6 = 4.
    const { room, a, aid } = arenaRoom([15, 4]);
    const b = new FakeSocket();
    room.join(b, "b");

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    // The authority resolved it and dropped the Defender 15 → 11 (4 damage, no armor).
    expect(room.state.combatants["def"]!.current.hp).toBe(11);
    // BOTH sockets saw the resolved broadcast (the whole new raw state).
    for (const s of [a, b]) {
      const change = s.last("encounter_change")!;
      const st = change.state as ReturnType<typeof emptyEncounter>;
      expect(st.combatants["def"]!.current.hp).toBe(11);
    }
  });

  test("the resolution lands in the retained log, undoes, and the log replays it", () => {
    const { room, aid } = arenaRoom([15, 4]);
    const postDeploy = room.state; // both at full HP, before the attack
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });
    expect(room.state.combatants["def"]!.current.hp).toBe(11);

    // Undo rewinds the LIVE snapshot (resolution self-inverts) back to full HP.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["def"]!.current.hp).toBe(15);

    // ...but the retained log is NOT truncated — replaying it onto the post-deploy
    // snapshot reproduces the post-attack HP rules-free (version-stable record).
    const log = room.retainedLog();
    const resolutions = log.filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
    expect(resolutions[0]!.kind).toBe("attack");
    expect(room.replay(postDeploy).combatants["def"]!.current.hp).toBe(11);
  });

  test("a cell-targeted Blast resolves against every combatant in the template over the real room", () => {
    // A placed Size-1 mech holding a Range-10 Blast-1 launcher, plus two defenders one cell
    // apart at the aim. The room resolves the cell-targeted attack as a multi-target AoE: one
    // to-hit + damage per defender, both HP drops landing in a single broadcast + log entry.
    const blastMech = (id: string, pos: { x: number; y: number }, withWeapon: boolean): Combatant =>
      ({
        id,
        kind: "mech",
        name: id,
        pos: { grid: "square", x: pos.x, y: pos.y },
        base: {
          maxHp: 20,
          maxHeat: 6,
          armor: 0,
          evasion: 8,
          edef: 8,
          speed: 4,
          size: 1,
          attackBonus: 0,
          allegiance: "pc",
          weapons: withWeapon
            ? [
                {
                  id: "w_mortar",
                  name: "Mortar",
                  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
                  ap: false,
                  overkill: false,
                  reliable: 0,
                  range: [
                    { kind: "range", val: 10 },
                    { kind: "blast", val: 1 },
                  ],
                },
              ]
            : [],
        },
        current: { hp: 20, heat: 0 },
        statuses: [],
      });

    // Shared pool: ONE damage pool rolled upfront (base 1d6=3, crit-ext 1d6=1 unused), then a
    // separate to-hit per target (def1 d20=12, def2 d20=14 — both hit, neither crits). Both
    // non-crit targets take the SAME shared base value 3.
    const room = new EncounterRoom({
      encounterId: "enc-aoe",
      initial: emptyEncounter("enc-aoe", "enc-aoe", "2d-square"),
      dice: scriptedDiceSource([3, 1, 12, 14]),
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [blastMech("atk", { x: 0, y: 0 }, true), blastMech("def1", { x: 5, y: 5 }, false), blastMech("def2", { x: 6, y: 5 }, false)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "cell", cell: { grid: "square", x: 5, y: 5 } }, weapon: "w_mortar", accuracy: 0 },
    });

    // Both defenders took the SAME shared base value (3) in one resolution; the attacker is untouched.
    expect(room.state.combatants["def1"]!.current.hp).toBe(17);
    expect(room.state.combatants["def2"]!.current.hp).toBe(17);
    expect(room.state.combatants["atk"]!.current.hp).toBe(20);
    // One resolution entry carrying both targets' steps (two to-hit records).
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
  });

  test("los-attack-area-exclusion Phase 1: a Blast-over-a-wall excludes the sheltered target through the room's apply/broadcast path", () => {
    // Same shape as the plain Blast fan-out test above, but a Blast-2 mortar and an interior wall
    // between the aim (5,5) and def1 (5,7) — def1 is CAUGHT by the template (Chebyshev distance 2)
    // but can't be SEEN from the center, so it's dropped before its to-hit roll. def2 (7,5), with a
    // clear line, is hit normally. Proves the fan-out filter survives the room's reducer/broadcast
    // round-trip, not just the bare `resolve()` unit.
    const blastMech = (id: string, pos: { x: number; y: number }, withWeapon: boolean): Combatant =>
      ({
        id,
        kind: "mech",
        name: id,
        pos: { grid: "square", x: pos.x, y: pos.y },
        base: {
          maxHp: 20,
          maxHeat: 6,
          armor: 0,
          evasion: 8,
          edef: 8,
          speed: 4,
          size: 1,
          attackBonus: 0,
          allegiance: "pc",
          weapons: withWeapon
            ? [
                {
                  id: "w_mortar",
                  name: "Mortar",
                  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
                  ap: false,
                  overkill: false,
                  reliable: 0,
                  range: [
                    { kind: "range", val: 10 },
                    { kind: "blast", val: 2 },
                  ],
                },
              ]
            : [],
        },
        current: { hp: 20, heat: 0 },
        statuses: [],
      });

    // shared base 1d6=3, crit-ext 1d6=1 (unused); def1 is dropped BEFORE its to-hit roll, so only
    // def2 draws a d20 (=14, hit).
    const room = new EncounterRoom({
      encounterId: "enc-aoe-exclude",
      initial: emptyEncounter("enc-aoe-exclude", "enc-aoe-exclude", "2d-square"),
      dice: scriptedDiceSource([3, 1, 14]),
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [blastMech("atk", { x: 0, y: 0 }, true), blastMech("def1", { x: 5, y: 7 }, false), blastMech("def2", { x: 7, y: 5 }, false)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command",
      seq: 1,
      command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 5, y: 6 }, terrain: customTerrainCell({ blocksSight: true }) },
    });

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "cell", cell: { grid: "square", x: 5, y: 5 } }, weapon: "w_mortar", accuracy: 0 },
    });

    expect(room.state.combatants["def1"]!.current.hp).toBe(20); // sheltered — untouched
    expect(room.state.combatants["def2"]!.current.hp).toBe(17); // exposed — 20 - 3
    expect(room.state.combatants["atk"]!.current.hp).toBe(20);
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
  });

  test("a miss (low d20) deals no damage but still resolves + broadcasts", () => {
    // d20=2 (+0 = 2 < evasion 8 → miss). Fallback weapon is not reliable → 0 damage.
    const { room, a, aid } = arenaRoom([2]);
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });
    expect(room.state.combatants["def"]!.current.hp).toBe(15); // untouched
    // Still a resolution entry (the to-hit record), even with no HP change.
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(a.last("encounter_change")).toBeDefined();
  });

  test("an unresolvable intent (unknown target) is a logged no-op, not a throw", () => {
    const { room, aid } = arenaRoom([15, 4]);
    expect(() =>
      room.handle(aid, {
        type: "encounter_intent",
        intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "ghost" }, accuracy: 0 },
      }),
    ).not.toThrow();
    // Nothing resolved; no resolution entry appended.
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  test("range-enforcement Phase 1: an out-of-range ranged attack is REJECTED, in-range RESOLVES", () => {
    // A placed Size-1 attacker holding a Range-5 rifle, against a placed target. The gate
    // measures footprint distance vs the weapon's max reach BEFORE any dice are drawn.
    const gunner = (id: string, x: number, withRifle: boolean): Combatant =>
      ({
        id,
        kind: "mech",
        name: id,
        pos: { grid: "square", x, y: 0 },
        base: {
          maxHp: 20,
          maxHeat: 6,
          armor: 0,
          evasion: 8,
          edef: 8,
          speed: 4,
          size: 1,
          attackBonus: 0,
          allegiance: "pc",
          weapons: withRifle
            ? [{ id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] }]
            : [],
        },
        current: { hp: 20, heat: 0 },
        statuses: [],
      });

    const room = new EncounterRoom({
      encounterId: "enc-range",
      initial: emptyEncounter("enc-range", "enc-range", "2d-square"),
      dice: scriptedDiceSource([15, 4]), // ONE attack's draws — the rejected one draws nothing.
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // atk at (0,0); def at (8,0) — distance 8, OUTSIDE the rifle's Range 5.
    for (const c of [gunner("atk", 0, true), gunner("def", 8, false)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    // OUT OF RANGE → rejected before any dice: no resolution entry, HP untouched.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_rifle", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(20);

    // Move def into reach (force-place to (4,0) — distance 4 ≤ 5); the SAME attack resolves.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "def", to: { grid: "square", x: 4, y: 0 } } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_rifle", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBe(16); // 20 − 4 damage
  });

  test("range-enforcement Phase 2.1: a melee (threat) attack beyond threat is REJECTED, in-threat RESOLVES", () => {
    // primaryReach includes `threat`, so the ranged distance gate already bounds a melee
    // skirmish: a Threat-1 knife at distance 3 is rejected, at distance 1 resolves — no
    // melee-specific code needed.
    const knifer = (id: string, x: number, withKnife: boolean): Combatant =>
      ({
        id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
        base: {
          maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
          weapons: withKnife
            ? [{ id: "w_knife", name: "Knife", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "threat", val: 1 }] }]
            : [],
        },
        current: { hp: 20, heat: 0 }, statuses: [],
      });

    const room = new EncounterRoom({ encounterId: "enc-melee", initial: emptyEncounter("enc-melee", "enc-melee", "2d-square"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [knifer("atk", 0, true), knifer("def", 3, false)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // distance 3 > Threat 1 → rejected before any dice.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_knife", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(20);
    // step into threat (distance 1) → the SAME attack resolves.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "def", to: { grid: "square", x: 1, y: 0 } } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_knife", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBe(16);
  });

  test("range-enforcement Phase 2.2: a tech attack beyond Sensors is REJECTED, within Sensors RESOLVES", () => {
    // A tech attack is gated on the attacker's frozen Sensors range (10), NOT weapon reach.
    // atk/def are opposite sides — an ENEMY Invade, so the willing-ally-invade wall (same-side
    // Invade) never engages; this test isolates range only.
    const techMech = (args: { id: string; x: number; sensors: number | undefined; allegiance?: "pc" | "npc" }): Combatant => {
      const { id, x, sensors, allegiance = "pc" } = args;
      const base: Combatant["base"] = { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance };
      if (sensors !== undefined) base.sensors = sensors;
      return { id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 }, base, current: { hp: 20, heat: 0 }, statuses: [] };
    };

    const room = new EncounterRoom({ encounterId: "enc-tech", initial: emptyEncounter("enc-tech", "enc-tech", "2d-square"), dice: scriptedDiceSource([15]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [techMech({ id: "atk", x: 0, sensors: 10 }), techMech({ id: "def", x: 12, sensors: undefined, allegiance: "npc" })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // distance 12 > Sensors 10 → rejected before any dice (a tech attack deals no weapon damage, so
    // the proof is the resolution entry itself: present in-range, absent out-of-range).
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    // pull def to distance 6 (within Sensors 10) → the tech attack resolves (a to-hit record).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "def", to: { grid: "square", x: 6, y: 0 } } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
  });

  test("range-enforcement Phase 2.3: an out-of-range AoE origin cell is REJECTED, in-range RESOLVES", () => {
    // The origin CELL must be within weapon reach before the Blast template fans out. A Range-10
    // Blast-1 mortar aimed at a cell 12 away is rejected; aimed at a cell 6 away (with a defender
    // there) it resolves. Mirrors the ranged proof above, but on the cell-target path.
    const blastMech = (id: string, x: number, withWeapon: boolean): Combatant =>
      ({
        id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
        base: {
          maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
          weapons: withWeapon
            ? [{ id: "w_mortar", name: "Mortar", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }] }]
            : [],
        },
        current: { hp: 20, heat: 0 }, statuses: [],
      });

    const room = new EncounterRoom({ encounterId: "enc-aoe-gate", initial: emptyEncounter("enc-aoe-gate", "enc-aoe-gate", "2d-square"), dice: scriptedDiceSource([5, 1, 14]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [blastMech("atk", 0, true), blastMech("def", 12, false)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // origin cell (12,0) is 12 away > reach 10 → rejected before fan-out (def is ON the cell but never hit).
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "cell", cell: { grid: "square", x: 12, y: 0 } }, weapon: "w_mortar", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(20);
    // bring def to (6,0) and aim the origin there — 6 ≤ 10 → the Blast resolves on def.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "def", to: { grid: "square", x: 6, y: 0 } } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "cell", cell: { grid: "square", x: 6, y: 0 } }, weapon: "w_mortar", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBe(15); // 20 − 5 damage
  });

  test("los-attack-hard-enforcement Phase 2: a Blast whose ORIGIN cell is behind a sight-blocking wall is REJECTED; clearing the wall LANDS it (decisions/0103)", () => {
    // RAW (Core p.64): an area attack's template is "drawn from a point within Range AND line of
    // sight" — the origin cell itself needs a clear sightline, not just distance. atk (0,0) holds
    // a Range-10 Blast-1 mortar; def sits ON the origin cell (3,0), well within reach (distance 3
    // ≤ 10) — a wall on the INTERMEDIATE cell (1,0) fully blocks the sightline to that origin,
    // isolating the cell-LoS gate as the only thing that can reject here.
    const blastMech = (id: string, x: number, withWeapon: boolean): Combatant =>
      ({
        id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
        base: {
          maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
          weapons: withWeapon
            ? [{ id: "w_mortar", name: "Mortar", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }] }]
            : [],
        },
        current: { hp: 20, heat: 0 }, statuses: [],
      });

    const room = new EncounterRoom({
      encounterId: "enc-aoe-los",
      initial: emptyEncounter("enc-aoe-los", "enc-aoe-los", "2d-square"),
      dice: scriptedDiceSource([5, 1, 14]), // ONE landing attack's draws (dmgBase, dmgExt, to-hit).
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [blastMech("atk", 0, true), blastMech("def", 3, false)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 1, y: 0 }, terrain: customTerrainCell({ blocksSight: true }) },
    });

    // Blocked origin sightline → REJECTED before any dice (no resolution, HP untouched) — a logged no-op.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "cell", cell: { grid: "square", x: 3, y: 0 } }, weapon: "w_mortar", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(20);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("line of sight");

    // Clear the wall → the SAME Blast at the SAME origin now lands, proving the wall was the cause.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 1, y: 0 }, terrain: { tile: "open-ground" } } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "cell", cell: { grid: "square", x: 3, y: 0 } }, weapon: "w_mortar", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBe(15); // 20 − 5 damage
  });

  test("range-enforcement Phase 3: a gm_force LANDS an out-of-range hit the normal attack REJECTS", () => {
    // The GM force-apply override (`gm_force`) skips the distance gate the standard
    // `request_attack` enforces — the SAME out-of-range shot is rejected as a play attack but
    // resolves as a force attack. Mirrors the ranged setup above: a Range-5 rifle vs a target
    // at distance 8. The override drops ONLY the range wall; the resolution's structural
    // invariants (attacker/target/weapon exist, on the map) and the damage math are unchanged.
    const gunner = (id: string, x: number, withRifle: boolean): Combatant =>
      ({
        id,
        kind: "mech",
        name: id,
        pos: { grid: "square", x, y: 0 },
        base: {
          maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
          weapons: withRifle
            ? [{ id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] }]
            : [],
        },
        current: { hp: 20, heat: 0 },
        statuses: [],
      });

    const room = new EncounterRoom({
      encounterId: "enc-force",
      initial: emptyEncounter("enc-force", "enc-force", "2d-square"),
      dice: scriptedDiceSource([15, 4]), // ONE attack's draws — only the force attack resolves.
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // atk at (0,0); def at (8,0) — distance 8, OUTSIDE the rifle's Range 5.
    for (const c of [gunner("atk", 0, true), gunner("def", 8, false)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    // Normal attack at distance 8 → REJECTED by the range gate (no resolution, HP untouched).
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_rifle", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(20);

    // The SAME out-of-range shot as a FORCE attack → skips the gate, resolves, lands the hit.
    room.handle(aid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_rifle", accuracy: 0 } } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBe(16); // 20 − 4 damage
  });

  test("range-enforcement Phase 3: a gm_force still KEEPS the structural invariants (a missing target resolves nothing)", () => {
    // The override drops the range gate, NOT the resolution's structural checks. A force attack at
    // a combatant that isn't on the map resolves no steps — no HP write, no resolution entry.
    const room = new EncounterRoom({ encounterId: "enc-force-struct", initial: emptyEncounter("enc-force-struct", "enc-force-struct", "2d-square"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk: Combatant = { id: "atk", kind: "mech", name: "atk", pos: { grid: "square", x: 0, y: 0 }, base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" }, current: { hp: 20, heat: 0 }, statuses: [] };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: atk } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "ghost" }, accuracy: 0 } } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  test("los-attack-hard-enforcement Phase 1: a ranged attack through a sight-blocking wall is REJECTED; gm_force BYPASSES and lands (decisions/0103)", () => {
    // atk (0,0) holds a Range-5 rifle; def (3,0) sits well within that reach, but a wall on the
    // INTERMEDIATE cell (1,0) fully blocks the sightline. The range gate stays satisfied
    // throughout (distance 3 ≤ reach 5) — isolating the LoS gate as the only thing that can
    // reject here, mirroring the range-enforcement tests above.
    const gunner = (id: string, x: number, withRifle: boolean): Combatant =>
      ({
        id,
        kind: "mech",
        name: id,
        pos: { grid: "square", x, y: 0 },
        base: {
          maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
          weapons: withRifle
            ? [{ id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] }]
            : [],
        },
        current: { hp: 20, heat: 0 },
        statuses: [],
      });

    const room = new EncounterRoom({
      encounterId: "enc-los",
      initial: emptyEncounter("enc-los", "enc-los", "2d-square"),
      dice: scriptedDiceSource([15, 4]), // ONE attack's draws — only the force attack resolves.
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [gunner("atk", 0, true), gunner("def", 3, false)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 1, y: 0 }, terrain: customTerrainCell({ blocksSight: true }) },
    });

    // Blocked sightline → REJECTED before any dice (no resolution, HP untouched) — a logged no-op.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_rifle", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(20);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("line of sight");

    // The SAME blocked shot as a FORCE attack → skips the whole gate block, the same way
    // gm_force bypasses the range wall; it resolves and lands the hit.
    room.handle(aid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_rifle", accuracy: 0 } } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBe(16); // 20 − 4 damage
  });

  test("manual commands are flagged manual in the retained log; resolutions are not", () => {
    const { room, aid } = arenaRoom([15, 4]);
    // arenaRoom already issued two manual add_combatant commands.
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_hp", actorId: aid, combatantId: "def", hp: 9 },
    });
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });
    const log = room.retainedLog();
    // The manual edits (2 adds + the set_hp) are flagged manual with no steps;
    // the attack is flagged resolution with recorded steps.
    const manual = log.filter((e) => e.tier === "manual");
    const resolution = log.filter((e) => e.tier === "resolution");
    expect(manual.map((e) => e.kind)).toEqual(["add_combatant", "add_combatant", "set_hp"]);
    expect(manual.every((e) => e.steps.length === 0)).toBe(true);
    expect(resolution).toHaveLength(1);
    expect(resolution[0]!.steps.length).toBeGreaterThan(0);
  });
});

// ── Hidden targeting gate ────────────────────────────────────────────────────────

describe("EncounterRoom — Hidden targeting gate (hide-search Phase 1)", () => {
  test("a DIRECT attack on a Hidden combatant is REJECTED; gm_force BYPASSES and lands", () => {
    // The Hidden gate rides beside the range gate in the standard `request_attack` path: a
    // unit-targeted attack on a HIDDEN combatant hard-rejects BEFORE any dice. Both combatants
    // use the fallback strike (no weapon ⇒ range stands down), so the ONLY thing that can reject
    // is the Hidden gate — isolating exactly what this proves. `gm_force` is a SEPARATE intent
    // that skips the whole block, so the SAME shot lands.
    const room = new EncounterRoom({ encounterId: "enc-hidden", initial: emptyEncounter("enc-hidden", "enc-hidden"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // Both combatants are PLACED, and atk is a genuine HOSTILE (npc allegiance) to def: the
    // cover-destroyed sweep below skips an unplaced Hidden combatant entirely (it has no cover
    // geometry to lose), AND `checkHideCover` reads as trivially-covered when there's no hostile
    // with LOS at all — so an unplaced OR a same-side `def` would stay Hidden and this test would
    // only see ONE resolution entry. Placing `def` in the open (no terrain set) with a genuinely
    // hostile, placed `atk` keeps the two-resolution-entry shape this test is about: the sweep
    // finds `def` genuinely uncovered from a real hostile and reveals it.
    const atk: Combatant = {
      ...mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 }),
      base: { ...mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 }).base, allegiance: "npc" },
      pos: { grid: "square", x: 0, y: 0 },
    };
    const def: Combatant = { ...mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 }), statuses: [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }], pos: { grid: "square", x: 1, y: 0 } };
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    expect(hasStatus(room.state.combatants["def"]!.statuses, HIDDEN_STATUS)).toBe(true);

    // DIRECT unit-targeted attack → rejected by the Hidden gate: no dice, no resolution, HP unchanged.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(15);

    // The SAME shot as a FORCE attack → skips the gate, resolves, lands (HP drops). Die-agnostic:
    // assert the hit landed (HP fell), never the exact face.
    room.handle(aid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } } });
    // TWO resolutions: the attack itself, PLUS the cover-destroyed sweep
    // (`coverDestroyedObserver`) — it re-checks EVERY Hidden unit after any attack, not just
    // this one's attacker, and `def` (placed in the open, no cover from any hostile) reads as
    // exposed and gets its own `reveal_hidden` clear-step.
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(2);
    expect(room.state.combatants["def"]!.current.hp).toBeLessThan(15);
    expect(hasStatus(room.state.combatants["def"]!.statuses, HIDDEN_STATUS)).toBe(false);
  });

  test("an AREA/cell attack still RESOLVES on a Hidden combatant (the gate is direct-target-only)", () => {
    // A Blast aimed at the CELL a Hidden combatant stands on is NOT a unit-targeted attack, so the
    // Hidden gate doesn't apply — the template fans out and catches the Hidden unit. Proves the gate
    // is scoped to direct unit targeting (RAW: Hidden can still be caught by area effects).
    const blastMech = (id: string, x: number, withWeapon: boolean): Combatant =>
      ({
        id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
        base: {
          maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
          weapons: withWeapon
            ? [{ id: "w_mortar", name: "Mortar", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }, { kind: "blast", val: 1 }] }]
            : [],
        },
        current: { hp: 20, heat: 0 },
        // The defender is HIDDEN; the attacker isn't.
        statuses: withWeapon ? [] : [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }],
      });

    const room = new EncounterRoom({ encounterId: "enc-hidden-aoe", initial: emptyEncounter("enc-hidden-aoe", "enc-hidden-aoe", "2d-square"), dice: scriptedDiceSource([5, 1, 14]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [blastMech("atk", 0, true), blastMech("def", 3, false)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    expect(hasStatus(room.state.combatants["def"]!.statuses, HIDDEN_STATUS)).toBe(true);

    // Aim the Blast at the Hidden def's cell (3,0) — a CELL target, in reach (3 ≤ 10) → resolves on def.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "cell", cell: { grid: "square", x: 3, y: 0 } }, weapon: "w_mortar", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBeLessThan(20);
  });
});

// ── Tech-immunity gate ──────────────────────────────────────────────────────────

describe("EncounterRoom — tech-immunity gate (shutdown-bootup-selfdestruct Phase 1)", () => {
  // Shut Down carries `immunity: [{kind:"tech"}]` (no except — RAW blocks even Scan/Lock
  // On/Bolster, allied included); Biological carries the except-list scope. Both authored
  // directly on the combatant fixture as an active status, mirroring the Hidden gate tests.
  const shutDown = (id: string, name: string): Combatant =>
    ({ ...mech({ id, name, maxHp: 15, evasion: 8, armor: 0 }), statuses: [{ name: "Shut Down", expiry: { kind: "until_removed" } }] });
  const biological = (id: string, name: string): Combatant =>
    ({ ...mech({ id, name, maxHp: 15, evasion: 8, armor: 0 }), statuses: [{ name: "Biological", expiry: { kind: "until_removed" } }] });

  test("a tech attack (INVADE) on a Shut Down combatant is REJECTED before dice; gm_force BYPASSES and lands", () => {
    // No `weapon` field on the tech attack (mirrors the tech-range test above) — the on-hit
    // INVADE menu only fires when `weapon: "act_invade"` names the overlay entry, and this test
    // isolates the immunity gate, not the menu. One die suffices for a bare to-hit.
    const room = new EncounterRoom({ encounterId: "enc-shutdown-invade", initial: emptyEncounter("enc-shutdown-invade", "enc-shutdown-invade"), dice: scriptedDiceSource([15]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // Placed (`at`): Invade LoS-gates too — both combatants need a position on empty terrain
    // (clear sightline) so THIS test's immunity gate, not the LoS gate, is what fires.
    const atk = at(mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 }), 0);
    const def = at(shutDown("def", "Defender"), 1);
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("immune");

    // The SAME shot as a FORCE attack → skips the gate, resolves (a to-hit record lands).
    room.handle(aid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true } } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
  });

  test("Lock On against a Shut Down combatant is REJECTED (request_activate act_lock_on)", () => {
    const room = new EncounterRoom({ encounterId: "enc-shutdown-lockon", initial: emptyEncounter("enc-shutdown-lockon", "enc-shutdown-lockon") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker" });
    const def = shutDown("def", "Defender");
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action: "act_lock_on", target: "def" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["def"]!.statuses, "Lock On")).toBe(false);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("immune");
  });

  test("Bolster from an ALLY against a Shut Down combatant is REJECTED (Shut Down blocks even beneficial tech, allied included)", () => {
    const room = new EncounterRoom({ encounterId: "enc-shutdown-bolster", initial: emptyEncounter("enc-shutdown-bolster", "enc-shutdown-bolster") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const ally = mech({ id: "ally", name: "Ally" });
    const def = shutDown("def", "Defender"); // the ally's OWN shut-down teammate
    for (const c of [ally, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "ally", action: "act_bolster", target: "def" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["def"]!.statuses, "Bolster")).toBe(false);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("immune");
  });

  test("Scan against a Shut Down combatant is REJECTED too (RAW: Shut Down has no exceptions)", () => {
    const room = new EncounterRoom({ encounterId: "enc-shutdown-scan", initial: emptyEncounter("enc-shutdown-scan", "enc-shutdown-scan") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker" });
    const def = shutDown("def", "Defender");
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action: "act_scan", target: "def" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(a.last("encounter_command_rejected")?.reason).toContain("immune");
  });

  test("against a Biological carrier, Lock On LANDS but Invade & Bolster are REJECTED (Scan/Lock On are the except-list)", () => {
    const room = new EncounterRoom({ encounterId: "enc-biological", initial: emptyEncounter("enc-biological", "enc-biological") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // Placed (`at`): Lock On full-gates (Sensors + LoS) and Invade LoS-gates too — both
    // combatants need a position so THIS test's immunity gate, not the range/LoS gate, is
    // what's under test.
    const atk = at(mech({ id: "atk", name: "Attacker" }), 0);
    const def = at(biological("def", "Defender"), 1);
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    // Lock On LANDS — Biological's except-list covers it.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action: "act_lock_on", target: "def" } });
    expect(hasStatus(room.state.combatants["def"]!.statuses, "Lock On")).toBe(true);

    // Invade (a tech ATTACK, not in the except-list) REJECTS.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true } });
    expect(a.last("encounter_command_rejected")?.reason).toContain("immune");

    // Bolster (not in the except-list) REJECTS.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action: "act_bolster", target: "def" } });
    expect(hasStatus(room.state.combatants["def"]!.statuses, "Bolster")).toBe(false);
    expect(a.last("encounter_command_rejected")?.reason).toContain("immune");
  });

  test("Full Tech composes with the gate — a pick against an immune target hard-rejects (tech-board-targeting Phase 5, decisions/0099)", () => {
    // The tech-immunity gate must not be bypassable by routing through Full Tech instead of a
    // standalone Quick Tech (a Full Tech pick shares the SAME `quickTechIntent` router).
    const room = new EncounterRoom({ encounterId: "enc-fulltech-immune", initial: emptyEncounter("enc-fulltech-immune", "enc-fulltech-immune") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker" });
    const def = shutDown("def", "Defender");
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "atk", option: "lock_on", target: "def", accuracy: 0 },
    });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(a.last("encounter_command_rejected")?.reason).toContain("immune");
  });

  // A room booted with a CUSTOM overlay whose immunity differs from SEED_OVERLAY must have that
  // custom overlay actually consulted, not silently ignored in favor of the hardcoded seed.
  // `Custom Lockdown` grants tech-immunity but is deliberately NOT part of SEED_OVERLAY, so this
  // test only passes if the room's tech-legality gate reads `this.overlay` (the `overlay`
  // constructor arg); pointing that read back at the bare `SEED_OVERLAY` constant reddens it.
  test("a CUSTOM overlay's immunity is honored by the tech-immunity gate — pins this.overlay (not SEED_OVERLAY) at the read site", () => {
    const CUSTOM_LOCKDOWN: OverlayEntry = {
      id: "Custom Lockdown",
      effects: [{ kind: "modifier", mod: { immunity: [{ kind: "tech" }] } }],
    };
    const customOverlay = { ...SEED_OVERLAY, [CUSTOM_LOCKDOWN.id]: CUSTOM_LOCKDOWN };
    const room = new EncounterRoom({
      encounterId: "enc-custom-overlay-immune",
      initial: emptyEncounter("enc-custom-overlay-immune", "enc-custom-overlay-immune"),
      dice: scriptedDiceSource([15]),
      overlay: customOverlay,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // Placed (`at`): Invade LoS-gates too — both combatants need a position so THIS test's
    // custom-overlay immunity gate, not the LoS gate, is what's pinned.
    const atk = at(mech({ id: "atk", name: "Attacker" }), 0);
    const def = at({ ...mech({ id: "def", name: "Defender" }), statuses: [{ name: "Custom Lockdown", expiry: { kind: "until_removed" } }] }, 1);
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // A tech attack against the custom-overlay-immune target REJECTS before dice — this can only
    // happen if the gate folded `def`'s "Custom Lockdown" status against the ROOM's own overlay
    // (customOverlay), since that status/immunity pair doesn't exist in SEED_OVERLAY at all.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("immune");
  });
});

// ── Self-target + willing-ally-Invade walls ────────────────────────────────────────────────

describe("EncounterRoom — tech self-target + willing-ally-Invade walls (tech-board-targeting Phase 2)", () => {
  test("Invade on yourself is REJECTED (RAW: characters can't target themselves)", () => {
    const room = new EncounterRoom({ encounterId: "enc-tech-self-invade", initial: emptyEncounter("enc-tech-self-invade", "enc-tech-self-invade") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // Placed (`at`): Invade LoS-gates too — a self-target's viewer/target are the same cell, so
    // placement alone makes LoS trivially pass, leaving THIS test's self-target gate as what
    // actually fires.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: at(mech({ id: "atk", name: "Attacker" }), 0) } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "atk" }, accuracy: 0, tech: true } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("target itself");
  });

  test("Scan/Lock On/Bolster on yourself are each REJECTED (self-target, not immunity)", () => {
    const room = new EncounterRoom({ encounterId: "enc-tech-self-activate", initial: emptyEncounter("enc-tech-self-activate", "enc-tech-self-activate") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mech({ id: "atk", name: "Attacker" }) } });
    for (const action of ["act_scan", "act_lock_on", "act_bolster"] as const) {
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action, target: "atk" } });
      const rej = a.last("encounter_command_rejected");
      expect(rej?.category).toBe("illegal");
      expect(rej?.reason).toContain("target itself");
    }
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  test("a same-side Invade (willing ally) is REJECTED with the named deferral reason — an enemy Invade at the same range RESOLVES", () => {
    // Placed (`at`): Invade LoS-gates too — every combatant needs a position (empty terrain,
    // clear sightlines) so THIS test's willing-ally-deferral gate, not the LoS gate, is what fires.
    const ally = (id: string, name: string, x: number): Combatant => at(mech({ id, name }), x);
    const enemy = (id: string, name: string, x: number): Combatant => at({ ...mech({ id, name }), base: { ...mech({ id, name }).base, allegiance: "npc" } }, x);
    const room = new EncounterRoom({ encounterId: "enc-tech-willing-ally", initial: emptyEncounter("enc-tech-willing-ally", "enc-tech-willing-ally"), dice: scriptedDiceSource([15]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [ally("atk", "Attacker", 0), ally("teammate", "Teammate", 1), enemy("foe", "Foe", 2)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // Same-side (both "pc") — REJECTED, not silently rolled as an attack.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "teammate" }, accuracy: 0, tech: true } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("willing-ally invade not yet supported");

    // The SAME shot at an enemy (different side) RESOLVES normally — the wall is side-scoped, not a blanket Invade block.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "foe" }, accuracy: 0, tech: true } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
  });

  test("Full Tech composes: a same-side Invade pick hard-rejects with the named reason (tech-board-targeting Phase 5, decisions/0099)", () => {
    const room = new EncounterRoom({ encounterId: "enc-fulltech-willing-ally", initial: emptyEncounter("enc-fulltech-willing-ally", "enc-fulltech-willing-ally") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [mech({ id: "atk", name: "Attacker" }), mech({ id: "teammate", name: "Teammate" })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "atk", option: "invade", target: "teammate", accuracy: 0 },
    });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(a.last("encounter_command_rejected")?.reason).toContain("willing-ally invade not yet supported");
  });
});

// ── Status-keyed action legality wall ──────────────────────────────────────────────────────

describe("EncounterRoom — status-keyed action legality wall (status-catalog-completion Phase 3)", () => {
  const jammed = (id: string, name: string): Combatant =>
    ({ ...mech({ id, name, maxHp: 15, evasion: 8, armor: 0 }), statuses: [{ name: "Jammed", expiry: { kind: "until_removed" } }] });
  const stunned = (id: string, name: string): Combatant =>
    ({ ...mech({ id, name, maxHp: 15, evasion: 8, armor: 0 }), statuses: [{ name: "Stunned", expiry: { kind: "until_removed" } }] });

  test("Jammed: Ram (a legal-set survivor) RESOLVES; a standard rifle attack and Invade are REJECTED before any dice", () => {
    // d20=15 beats evasion 8 — the ONE draw Ram needs (no damage, Prone needs no save, the
    // push is pre-declined — mirrors resolve.ram.test.ts's DICE_HIT shape).
    const room = new EncounterRoom({ encounterId: "enc-jammed-attack", initial: emptyEncounter("enc-jammed-attack", "enc-jammed-attack", "2d-hex"), dice: scriptedDiceSource([15]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = jammed("atk", "Attacker");
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // Ram's synthetic threat-1 weapon IS range-gated (unlike the weaponless fallback strike
    // below), so both combatants need positions — adjacent, within Ram's reach.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { q: 1, r: 0, s: -1 } } });

    // Ram — one of Jammed's carved-out legal attacks (RAW p.78) — RESOLVES.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, weapon: "act_ram", choices: { "brace:def": "decline", ram_push: "no_push" } },
    });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);

    // A standard (weaponless fallback) attack — NOT in Jammed's legal set — is REJECTED before
    // any dice: no new resolution, and the message names the legal set.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1); // unchanged
    expect(a.last("encounter_command_rejected")?.reason).toContain("Improvised Attack, Grapple, or Ram");

    // Invade (a tech attack) is REJECTED outright — Jammed forbids ALL tech actions, attack or not.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true, weapon: "act_invade" },
    });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1); // still unchanged
    expect(a.last("encounter_command_rejected")?.reason).toContain("tech actions");
  });

  test("Stunned rejects a standard attack outright (RAW p.78: no actions)", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-attack", initial: emptyEncounter("enc-stunned-attack", "enc-stunned-attack"), dice: scriptedDiceSource([15]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = stunned("atk", "Attacker");
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(a.last("encounter_command_rejected")?.reason).toContain("Stunned");
    expect(room.state.combatants["def"]!.current.hp).toBe(15);
  });

  test("Bolster from an ALLY targeting a Jammed unit is REJECTED — the benefit-side gate (RAW p.78: 'cannot… benefit from tech actions')", () => {
    const room = new EncounterRoom({ encounterId: "enc-jammed-bolster", initial: emptyEncounter("enc-jammed-bolster", "enc-jammed-bolster") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const ally = mech({ id: "ally", name: "Ally" });
    const def = jammed("def", "Defender");
    for (const c of [ally, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "ally", action: "act_bolster", target: "def" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["def"]!.statuses, "Bolster")).toBe(false);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Jammed");
  });

  test("Grappled rejects an Overwatch reaction declaration (decisions/0054's no-react half)", () => {
    const room = new EncounterRoom({ encounterId: "enc-grappled-ow", initial: emptyEncounter("enc-grappled-ow", "enc-grappled-ow", "2d-hex"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 });
    const def: Combatant = { ...mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 }), statuses: [{ name: "Grappled", expiry: { kind: "until_removed" } }] };
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { q: 1, r: 0, s: -1 } } }); // adjacent (threat 1)
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } }); // atk's turn.
    const atkHp = room.state.combatants["atk"]!.current.hp;
    // def (Grappled) attempts an Overwatch reaction against atk, in range — REJECTED by the
    // status wall before any dice (never reaches the range/recharge checks below it).
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, accuracy: 0, reaction: true },
    });
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp); // no damage — the reaction never fired
    expect(room.state.activation.reactionSlot["def"]).not.toBe(0); // its reaction was NEVER spent
    expect(a.last("encounter_command_rejected")?.reason).toContain("Grappled");
  });

  // ── Pre-ladder self-verbs — the status wall rung inside refereeSelfAction's own gates, ──
  // ── one test per verb. ──

  test("Stunned rejects request_hide before the cover check even runs (RAW p.78) — placed with no hostile in the room, so checkHideCover would otherwise pass trivially", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-hide", initial: emptyEncounter("enc-stunned-hide", "enc-stunned-hide") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const h: Combatant = { ...stunned("H", "Hider"), pos: { grid: "square", x: 0, y: 0 } };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: h } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_hide", actor: "H" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(false);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("Stunned rejects request_disengage (a Quick action, RAW p.71/p.78)", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-disengage", initial: emptyEncounter("enc-stunned-disengage", "enc-stunned-disengage") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = stunned("atk", "Attacker");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: atk } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_disengage", actor: "atk" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Disengaged")).toBe(false);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("Stunned rejects request_shutdown (a Quick action, RAW p.76/p.78)", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-shutdown", initial: emptyEncounter("enc-stunned-shutdown", "enc-stunned-shutdown") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = stunned("atk", "Attacker");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: atk } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_shutdown", actor: "atk" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Shut Down")).toBe(false);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("keep-working pin: Boot Up on a Shut Down (hence Stunned) mech still RESOLVES — the wall rings for Boot Up too, but the pinned act_boot_up exception (statusLegality.ts's STUNNED_ACTION_EXCEPTIONS) stays live through it", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-bootup-wall", initial: emptyEncounter("enc-stunned-bootup-wall", "enc-stunned-bootup-wall") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: atk } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "atk", status: "Shut Down", expiry: { kind: "until_removed" } } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_boot_up", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Shut Down")).toBe(false);
    expect(a.last("encounter_command_rejected")).toBeUndefined();
  });

  test("keep-working pin: a forced Hide on a Stunned mech still RESOLVES — the GM override is untouched by this wall (decisions/0209)", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-force-hide", initial: emptyEncounter("enc-stunned-force-hide", "enc-stunned-force-hide") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // On the map: the GM override keeps that structural floor (`decisions/0209`).
    const h: Combatant = { ...stunned("H", "Hider"), pos: hexCell(0, 0) };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: h } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_hide", actor: "H" } } });
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);
    expect(a.last("encounter_command_rejected")).toBeUndefined();
  });

  test("Stunned rejects request_engage_compcon (a 0-point protocol is still an action, RAW p.71/p.78)", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-compcon", initial: emptyEncounter("enc-stunned-compcon", "enc-stunned-compcon") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const compconSystem = { id: "ms_comp_con_class_assistant_unit", instanceId: "system:0", name: "Test COMP/CON", tags: [{ id: "tg_ai" }, { id: "tg_no_cascade" }] };
    const atk: Combatant = {
      ...mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0, equippedSystems: [compconSystem] }),
      statuses: [{ name: "Stunned", expiry: { kind: "until_removed" } }],
    };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: atk } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_engage_compcon", actor: "atk" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "COMP/CON Engaged")).toBe(false);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("Stunned rejects request_self_destruct (a Quick action, RAW p.72/p.78)", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-selfdestruct", initial: emptyEncounter("enc-stunned-selfdestruct", "enc-stunned-selfdestruct") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = stunned("atk", "Attacker");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: atk } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_self_destruct", actor: "atk", countdown: 1 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["atk"]!.current.resources?.[MELTDOWN_RESOURCE]).toBeUndefined();
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  // ── Contest + deploy verbs — the status wall rung inside refereeContestAction's / ──
  // ── refereeDeployAction's own gates. ──

  test("Stunned rejects request_search (a Quick action, RAW p.70/p.78) before any dice", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-search", initial: emptyEncounter("enc-stunned-search", "enc-stunned-search") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const searcher = at(stunned("H", "Hider"), 0);
    const target = at(mech({ id: "T", name: "Target" }), 1);
    for (const c of [searcher, target]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_search", actor: "H", target: "T" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("Stunned rejects request_grapple_break (a Quick action, RAW p.69/p.78 — doubly settled since Stunned also auto-fails HULL, though that auto-fail isn't itself wired here) before any dice", () => {
    const room = new EncounterRoom({
      encounterId: "enc-stunned-grapple-break",
      initial: emptyEncounter("enc-stunned-grapple-break", "enc-stunned-grapple-break"),
      dice: scriptedDiceSource([20, 1]), // def (challenger) 20 vs atk (defender) 1 — def would clearly win IF this ever drew dice.
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const def: Combatant = {
      ...stunned("def", "Defender"),
      statuses: [{ name: "Stunned", expiry: { kind: "until_removed" } }, { name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "atk", source: "atk" }],
    };
    const atk: Combatant = {
      ...mech({ id: "atk", name: "Attacker" }),
      statuses: [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "def", source: "atk" }],
    };
    for (const c of [def, atk]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_break", actor: "def" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED_STATUS)).toBe(true); // still Grappled — the break never resolved
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("Stunned rejects request_grapple_release (a FREE action, RAW p.69/p.78 bans 'including free actions') — the attacker's own release", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-grapple-release", initial: emptyEncounter("enc-stunned-grapple-release", "enc-stunned-grapple-release") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk: Combatant = {
      ...stunned("atk", "Attacker"),
      statuses: [{ name: "Stunned", expiry: { kind: "until_removed" } }, { name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "def", source: "atk" }],
    };
    const def: Combatant = {
      ...mech({ id: "def", name: "Defender" }),
      statuses: [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "atk", source: "atk" }],
    };
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_release", actor: "atk" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, GRAPPLED_STATUS)).toBe(true); // still Grappled — the release never resolved
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("keep-working pin: a forced grapple release on a Stunned grappler still RESOLVES — the GM override is untouched by this wall (decisions/0209)", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-force-grapple-release", initial: emptyEncounter("enc-stunned-force-grapple-release", "enc-stunned-force-grapple-release") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk: Combatant = {
      ...stunned("atk", "Attacker"),
      pos: hexCell(0, 0),
      statuses: [{ name: "Stunned", expiry: { kind: "until_removed" } }, { name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "def", source: "atk" }],
    };
    const def: Combatant = {
      ...mech({ id: "def", name: "Defender" }),
      pos: hexCell(1, 0),
      statuses: [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "atk", source: "atk" }],
    };
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_grapple_release", actor: "atk" } } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, GRAPPLED_STATUS)).toBe(false);
    expect(a.last("encounter_command_rejected")).toBeUndefined();
  });

  test("Stunned rejects request_deploy_drone (a Quick action, DRONE tag Core p.105/RAW p.78)", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-deploy-drone", initial: emptyEncounter("enc-stunned-deploy-drone", "enc-stunned-deploy-drone") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const deployer = at(stunned("D", "Deployer"), 0);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: deployer } });
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_drone", actor: "D", mintedId: "drone1", name: "Drone", at: { grid: "square", x: 1, y: 0 } },
    });
    expect(room.state.combatants["drone1"]).toBeUndefined();
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("Stunned rejects request_deploy_mine (a Quick action, MINE tag Core p.106/RAW p.78)", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-deploy-mine", initial: emptyEncounter("enc-stunned-deploy-mine", "enc-stunned-deploy-mine") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const deployer = at(stunned("D", "Deployer"), 0);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: deployer } });
    room.handle(aid, {
      type: "encounter_intent",
      intent: {
        type: "request_deploy_mine", actor: "D", mintedId: "mine1", name: "Claymore",
        at: { grid: "square", x: 1, y: 0 }, burstRadius: 1, damage: 5, damageType: "kinetic",
      },
    });
    expect(room.state.combatants["mine1"]).toBeUndefined();
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("Stunned rejects request_detect_mine (a Quick action, MINE tag Core p.106/RAW p.78) before any dice", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-detect-mine", initial: emptyEncounter("enc-stunned-detect-mine", "enc-stunned-detect-mine") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const searcher = at(stunned("D", "Detector"), 0);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: searcher } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detect_mine", actor: "D" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("Stunned rejects request_disarm_mine (a Quick action, MINE tag Core p.106/RAW p.78) — the mine is untouched", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-disarm-mine", initial: emptyEncounter("enc-stunned-disarm-mine", "enc-stunned-disarm-mine") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const disarmer = at(stunned("D", "Disarmer"), 0);
    const mine: Combatant = { ...unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic" })), pos: { grid: "square", x: 1, y: 0 } };
    for (const c of [disarmer, mine]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_disarm_mine", actor: "D", target: "mine1" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["mine1"]).toBeDefined(); // untouched — the disarm never resolved
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("Stunned rejects request_detonate_mine (a Quick action, MINE tag Core p.106/RAW p.78) — the deployer's own remote detonation, mine untouched", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-detonate-mine", initial: emptyEncounter("enc-stunned-detonate-mine", "enc-stunned-detonate-mine") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const deployer = at(stunned("D", "Deployer"), 0);
    const mine: Combatant = { ...unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic", deployedBy: "D" })), pos: { grid: "square", x: 5, y: 5 } };
    for (const c of [deployer, mine]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "D", target: "mine1" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["mine1"]).toBeDefined(); // untouched — the remote detonation never resolved
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  // ── gm_force punch-through — the inverse shape: proving a REJECTION disappears, not that ──
  // ── one appears. Both combatants use the weaponless fallback strike (no weapon ⇒ range/LoS ──
  // ── stand down), isolating the STATUS wall as the only thing that can reject — mirrors the ──
  // ── Hidden-targeting gate's own gm_force worked example. ──

  test("gm_force punches through the status wall — a Stunned attacker's gm_force RESOLVES; the control (request_attack) still REJECTS with the wall's message", () => {
    const room = new EncounterRoom({ encounterId: "enc-stunned-force-attack", initial: emptyEncounter("enc-stunned-force-attack", "enc-stunned-force-attack"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = at(stunned("atk", "Attacker"), 0);
    const def = at(mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 }), 1);
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // Control: the standard request_attack still REJECTS at the status wall — no dice, HP unchanged.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(15);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");

    // The SAME shot as gm_force → punches through the wall, resolves, lands the hit.
    room.handle(aid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBeLessThan(15);
  });
});

// ── Biological spawn-attach ────────────────────────────────────────────────────

describe("EncounterRoom — Biological spawn-attach (shutdown-bootup-selfdestruct Phase 4)", () => {
  // A REAL spawn, not a hand-authored fixture like the gate tests above — the point of this
  // suite is closing the loop from `class.role === "biological"` through `spawnNpc`'s attach
  // all the way to the live tech-immunity gate.
  const bioClass: NpcClassBlock = { id: "npcc_bio", name: "Bio Grunt", role: "biological", stats: { hp: 10, evasion: 8 } };
  const plainClass: NpcClassBlock = { id: "npcc_plain", name: "Plain Grunt", stats: { hp: 10, evasion: 8 } };

  test("a spawned Biological-class NPC rejects Invade/Bolster but accepts Scan/Lock On through the gate + chooser", () => {
    // "2d-hex" (not the default "2d-square"): the Scan Sensors+LoS gate below needs a real
    // placed pair, and every other hex-cell move_token fixture in this file uses this mode.
    const room = new EncounterRoom({ encounterId: "enc-bio-spawn", initial: emptyEncounter("enc-bio-spawn", "enc-bio-spawn", "2d-hex") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker" });
    const spawned = spawnNpc({ combatantId: "def", npcClass: bioClass, tier: 1, compendium: loadCoreCompendium() });
    expect(spawned.ok).toBe(true);
    if (!spawned.ok) return;
    // Confirms the spawn adapter itself did the attach — not something this test stamps.
    expect(hasStatus(spawned.value.statuses, "Biological")).toBe(true);
    for (const c of [atk, spawned.value]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // Scan Sensors+LoS-gates — place both combatants adjacent, on the map, so that gate doesn't
    // reject on placement alone.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { q: 1, r: 0, s: -1 } } });

    // Scan LANDS (a targeted tech activate in the except-list, Sensors+LoS in range — reads
    // through cleanly, no reject) and mechanically REVEALS: a successful Scan sets the target's
    // `disclosure` to `"full"`.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action: "act_scan", target: "def" } });
    expect(a.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.combatants["def"]!.disclosure).toBe("full");

    // Lock On LANDS — also in the except-list.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action: "act_lock_on", target: "def" } });
    expect(hasStatus(room.state.combatants["def"]!.statuses, "Lock On")).toBe(true);

    // Invade (a tech ATTACK, not in the except-list) REJECTS.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true } });
    expect(a.last("encounter_command_rejected")?.reason).toContain("immune");

    // Bolster (not in the except-list) REJECTS.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action: "act_bolster", target: "def" } });
    expect(hasStatus(room.state.combatants["def"]!.statuses, "Bolster")).toBe(false);
    expect(a.last("encounter_command_rejected")?.reason).toContain("immune");
  });

  test("a spawned non-biological NPC is unaffected — Invade lands cleanly, no gate involvement", () => {
    const room = new EncounterRoom({ encounterId: "enc-plain-spawn", initial: emptyEncounter("enc-plain-spawn", "enc-plain-spawn"), dice: scriptedDiceSource([15]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // Placed (`at`): Invade LoS-gates too — must land cleanly here, so both combatants need
    // a position (empty terrain, clear sightline).
    const atk = at(mech({ id: "atk", name: "Attacker" }), 0);
    const spawned = spawnNpc({ combatantId: "def", npcClass: plainClass, tier: 1, compendium: loadCoreCompendium() });
    expect(spawned.ok).toBe(true);
    if (!spawned.ok) return;
    expect(spawned.value.statuses).toEqual([]);
    for (const c of [atk, at(spawned.value, 1)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, tech: true } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(a.last("encounter_command_rejected")).toBeUndefined();
  });
});

// ── Shut Down / Boot Up ────────────────────────────────────────────────────────

describe("EncounterRoom — Shut Down / Boot Up (shutdown-bootup-selfdestruct Phase 2)", () => {
  test("request_shutdown charges a Quick action (1 point), clears heat + Exposed, and lands the composite Shut Down status", () => {
    const { room, aid } = arenaRoom([]);
    startAtkTurn(room, aid);
    // Overheat + Exposed first (a GM manual stamp — the pre-condition Shut Down should clean up).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_heat", actorId: aid, combatantId: "atk", heat: 4 } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "atk", status: "Exposed" } });
    expect(actingBudget(room.state).actions).toBe(2);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_shutdown", actor: "atk" } });
    expect(actingBudget(room.state).actions).toBe(1); // Quick action — 1 point spent.
    expect(room.state.combatants["atk"]!.current.heat).toBe(0);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Exposed")).toBe(false);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Shut Down")).toBe(true);
  });

  test("Shut Down ends every tech-caused status (Lock On) — a REAL Lock On landed via request_activate, then cleared", () => {
    const { room, aid } = arenaRoom([]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mech({ id: "ally", name: "Ally" }) } });
    // Placed (`place_token`): Lock On full-gates (Sensors + LoS) — `arenaRoom`'s default fixtures
    // are unplaced, so a force-apply relocation (no turn/budget needed, per CLAUDE.md's two-tier
    // command split) puts `ally`/`atk` on empty terrain with a clear sightline, so the REAL Lock
    // On below actually lands.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "ally", to: { grid: "square", x: 0, y: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 1, y: 0 } } });
    // Lock On lands on atk via the real tech-activate spine — stamped `cause: "tech"`.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "ally", action: "act_lock_on", target: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Lock On")).toBe(true);
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_shutdown", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Lock On")).toBe(false);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Shut Down")).toBe(true);
  });

  test("a Shut Down carrier (via the REAL request_shutdown resolution) is tech-immune through Phase 1's gate", () => {
    // No turn sequenced (idle) — the action economy stays inert, so this isolates the tech-
    // immunity gate itself (any actor may issue any intent), mirroring the `shutDown`/`biological`
    // fixture tests above, which likewise don't start a turn.
    const { room, aid, a } = arenaRoom([]);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_shutdown", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Shut Down")).toBe(true);
    // A subsequent Lock On against the now-Shut-Down atk hard-rejects.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "def", action: "act_lock_on", target: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Lock On")).toBe(false);
    expect(a.last("encounter_command_rejected")?.reason).toContain("immune");
  });

  test("request_boot_up is REJECTED when the actor isn't Shut Down", () => {
    const { room, aid, a } = arenaRoom([]);
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_boot_up", actor: "atk" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("not Shut Down");
  });

  test("Boot Up charges a Full action (2 points) and removes Shut Down", () => {
    const { room, aid } = arenaRoom([]);
    // Shut Down via a GM manual stamp (out of band) so atk's fresh turn has its FULL 2-point
    // budget available to afford Boot Up (a real request_shutdown would spend 1 of the 2 first
    // — that over-budget interaction is its own test just below).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "atk", status: "Shut Down", expiry: { kind: "until_removed" } } });
    startAtkTurn(room, aid);
    expect(actingBudget(room.state).actions).toBe(2);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_boot_up", actor: "atk" } });
    expect(actingBudget(room.state).actions).toBe(0); // Full action — both points spent.
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Shut Down")).toBe(false);
  });

  test("Boot Up restores normal tech-vulnerability — Phase 1's gate no longer fires once Shut Down is gone", () => {
    // Idle (no turn sequenced) — isolates the immunity gate from the action economy, mirroring
    // the gate tests above.
    const { room, aid } = arenaRoom([]);
    // Placed (`place_token`): Lock On full-gates (Sensors + LoS) — force-place `def`/`atk`
    // (unplaced by `arenaRoom`'s default fixtures) so the Lock On below actually reaches (and
    // lands through) the gate this test is pinning.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "def", to: { grid: "square", x: 0, y: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 1, y: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "atk", status: "Shut Down", expiry: { kind: "until_removed" } } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_boot_up", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Shut Down")).toBe(false);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "def", action: "act_lock_on", target: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Lock On")).toBe(true);
  });

  test("Boot Up (Full, 2 points) is REJECTED over-budget after a prior Quick spend the same turn", () => {
    const { room, aid } = arenaRoom([]);
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_shutdown", actor: "atk" } }); // spends 1 of 2
    expect(actingBudget(room.state).actions).toBe(1);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_boot_up", actor: "atk" } }); // needs 2, only 1 left
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1); // only the shutdown resolved
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Shut Down")).toBe(true); // Boot Up did NOT apply
  });

  test("an already-Shut-Down actor's request_shutdown is REJECTED (stunned-action-wall-bypass: a Shut Down mech IS Stunned — isStunned's composite — and Shut Down is itself a Quick action, RAW p.76/p.78, so it can't retake it)", () => {
    const { room, aid, a } = arenaRoom([]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "atk", status: "Shut Down", expiry: { kind: "until_removed" } } });
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_heat", actorId: aid, combatantId: "atk", heat: 3 } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_shutdown", actor: "atk" } });
    expect(room.state.combatants["atk"]!.current.heat).toBe(3); // unchanged — the Quick action never resolved
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Shut Down")).toBe(true); // unchanged, still Shut Down
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });
});

// ── Engage COMP/CON ────────────────────────────────────────────────────────────

/** The real comp/con system shape (`ms_comp_con_class_assistant_unit`'s own tags) — tg_ai + tg_no_cascade IS the cascade-immunity fact Engage reachability gates on. */
const COMPCON_SYSTEM = { id: "ms_comp_con_class_assistant_unit", instanceId: "system:0", name: "Test COMP/CON", tags: [{ id: "tg_ai" }, { id: "tg_no_cascade" }] };

describe("EncounterRoom — Engage COMP/CON (ai-cascade-subsystem P3, R6/R8)", () => {
  test("request_engage_compcon on a cascade-immune AI carrier charges NOTHING (0-point protocol) and lands the marker", () => {
    const { room, aid } = arenaRoom([], mech({ id: "def", name: "Defender" }), mech({ id: "atk", name: "Attacker", equippedSystems: [COMPCON_SYSTEM] }));
    startAtkTurn(room, aid);
    expect(actingBudget(room.state).actions).toBe(2);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_engage_compcon", actor: "atk" } });
    expect(actingBudget(room.state).actions).toBe(2); // protocol — 0 points spent, budget untouched.
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "COMP/CON Engaged")).toBe(true);
  });

  test("request_engage_compcon is REJECTED with no COMP/CON-class system carried — no marker, budget untouched", () => {
    const { room, aid, a } = arenaRoom([], mech({ id: "def", name: "Defender" }), mech({ id: "atk", name: "Attacker" }));
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_engage_compcon", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "COMP/CON Engaged")).toBe(false);
    expect(actingBudget(room.state).actions).toBe(2);
    expect(a.last("encounter_command_rejected")?.reason).toContain("no COMP/CON-class system");
  });

  test("request_engage_compcon is REJECTED for a technophile-style tg_ai-ONLY carrier — tg_ai alone is NOT sufficient", () => {
    const TECHNOPHILE_SYSTEM = { id: "ms_technophile_1", instanceId: "system:0", name: "Test Technophile NHP", tags: [{ id: "tg_ai" }] };
    const { room, aid, a } = arenaRoom([], mech({ id: "def", name: "Defender" }), mech({ id: "atk", name: "Attacker", equippedSystems: [TECHNOPHILE_SYSTEM] }));
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_engage_compcon", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "COMP/CON Engaged")).toBe(false);
    expect(a.last("encounter_command_rejected")?.reason).toContain("no COMP/CON-class system");
  });

  test("a re-fire on an already-Engaged actor is REJECTED (idempotent — no double-charge, no crash)", () => {
    const { room, aid, a } = arenaRoom([], mech({ id: "def", name: "Defender" }), mech({ id: "atk", name: "Attacker", equippedSystems: [COMPCON_SYSTEM] }));
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_engage_compcon", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "COMP/CON Engaged")).toBe(true);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_engage_compcon", actor: "atk" } });
    expect(a.last("encounter_command_rejected")?.reason).toContain("already Engaged");
  });

  test("undo round-trips: engage -> undo -> the marker is gone (a 0-point spend has nothing to restore, but the fold still undoes atomically)", () => {
    const { room, aid } = arenaRoom([], mech({ id: "def", name: "Defender" }), mech({ id: "atk", name: "Attacker", equippedSystems: [COMPCON_SYSTEM] }));
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_engage_compcon", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "COMP/CON Engaged")).toBe(true);
    const budgetAfter = actingBudget(room.state).actions;
    room.handle(aid, { type: "encounter_undo" });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "COMP/CON Engaged")).toBe(false);
    expect(actingBudget(room.state).actions).toBe(budgetAfter); // 0-point spend — nothing to restore either way.
  });

  test("Engage COMP/CON is MARKER-ONLY: a subsequent attack's to-hit is unaffected by the carrier's own Engaged status", () => {
    // d20=15 (+0 bonus = 15 ≥ evasion 8 → hit, <20 not crit), fallback 1d6 = 4 — the SAME
    // scripted outcome an un-Engaged attacker gets (no accuracy/evasion facet rides the marker).
    const { room, aid } = arenaRoom([15, 4], mech({ id: "def", name: "Defender" }), mech({ id: "atk", name: "Attacker", equippedSystems: [COMPCON_SYSTEM] }));
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_engage_compcon", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "COMP/CON Engaged")).toBe(true);
    // def declines its Brace reaction offer — this test is about the marker's non-effect on the
    // to-hit, not the reaction round-trip.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, choices: { "brace:def": "decline" } },
    });
    expect(room.state.combatants["def"]!.current.hp).toBe(10 - 4); // hit landed (def's default maxHp 10), unaltered by the marker.
  });
});

// ── Dismount / Eject / Mount ───────────────────────────────────────────────────

describe("EncounterRoom — Dismount / Eject / Mount (pilots-on-foot-combat Phase 2)", () => {
  const PILOT_BLOCK = {
    callsign: "Ghost", name: "On-Foot Ghost", size: 0.5, hp: 7, armor: 0, evasion: 10, edef: 10,
    speed: 4, sensorRange: 5, save: 11, attackBonus: 1, weapons: [],
  };

  /** A positioned arena: `atk` (a mech carrying a frozen pilotBlock) at (0,0,0), alone. */
  function bridgeArena(): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: `enc-bridge-${Math.random()}`, initial: emptyEncounter("enc-bridge", "enc-bridge", "2d-hex") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = mech({ id: "atk", name: "Attacker" });
    m.base.pilotBlock = PILOT_BLOCK;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    return { room, aid, a };
  }

  test("request_dismount spawns the on-foot pilot adjacent, lands Unpiloted (partnered), and ends atk's turn", () => {
    const { room, aid } = bridgeArena();
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_dismount", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
    const pilot = room.state.combatants["atk:pilot"];
    expect(pilot).toBeDefined();
    expect(pilot?.kind).toBe("pilot");
    expect(pilot?.pos).toEqual({ grid: "hex", q: 1, r: 0, s: -1 });
    const unpiloted = room.state.combatants["atk"]!.statuses.find((s) => s.name === "Unpiloted");
    expect(unpiloted?.partner).toBe("atk:pilot");
    // Option A: the mech's turn ENDS as part of Dismount (no explicit end_turn issued).
    expect(room.state.activation.turn.phase).toBe("idle");
  });

  test("invariant #5 — reassigning the MECH's controller AFTER dismount does NOT retroactively move the already-ejected pilot's controller (a deliberate snapshot, not a live reference)", () => {
    const { room, aid } = bridgeArena();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_controller", actorId: aid, combatantId: "atk", controllerSlotId: "slot-1" } });
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_dismount", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
    // Positive witness: the pilot snapshot the mech's controller at dismount time.
    expect(room.state.combatants["atk:pilot"]!.controllerSlotId).toBe("slot-1");

    // The GM re-homes the (now Unpiloted) mech to a different slot.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_controller", actorId: aid, combatantId: "atk", controllerSlotId: "slot-2" } });
    expect(room.state.combatants["atk"]!.controllerSlotId).toBe("slot-2"); // the reassignment itself landed

    // The already-dismounted pilot is UNCHANGED — no cascade. A GM who wants the on-foot
    // pilot moved too must issue a SECOND `set_controller`, targeting it directly.
    expect(room.state.combatants["atk:pilot"]!.controllerSlotId).toBe("slot-1");
  });

  test("request_dismount is REJECTED for a non-adjacent target cell — no spawn, no status, budget untouched", () => {
    const { room, aid, a } = bridgeArena();
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_dismount", actor: "atk", at: { grid: "hex", q: 3, r: 0, s: -3 } } });
    expect(room.state.combatants["atk:pilot"]).toBeUndefined();
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Unpiloted")).toBe(false);
    expect(actingBudget(room.state).actions).toBe(2); // untouched — the reject is before any dice/spend.
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("D4 double-activation guard: the freshly-dismounted pilot can NOT activate_unit this same round", () => {
    const { room, aid, a } = bridgeArena();
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_dismount", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
    expect(room.state.activation.activated).toContain("atk:pilot");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk:pilot" } });
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("a Stunned mech may still Dismount (STUNNED_ACTION_EXCEPTIONS pins act_dismount, RAW p.78)", () => {
    const { room, aid } = bridgeArena();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "atk", status: "Stunned", expiry: { kind: "until_removed" } } });
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_dismount", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
    expect(room.state.combatants["atk:pilot"]).toBeDefined();
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Unpiloted")).toBe(true);
  });

  test("request_eject spawns the pilot within fly 6, lands Unpiloted + Impaired + the Eject lockout, ends atk's turn", () => {
    const { room, aid } = bridgeArena();
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_eject", actor: "atk", at: { grid: "hex", q: 6, r: 0, s: -6 } } });
    const pilot = room.state.combatants["atk:pilot"];
    expect(pilot).toBeDefined();
    expect(pilot?.pos).toEqual({ grid: "hex", q: 6, r: 0, s: -6 });
    const atk = room.state.combatants["atk"]!;
    expect(hasStatus(atk.statuses, "Unpiloted")).toBe(true);
    expect(hasStatus(atk.statuses, "Impaired")).toBe(true);
    expect(atk.current.resources?.eject_lockout).toBe(1);
    expect(room.state.activation.turn.phase).toBe("idle");
  });

  test("request_eject is REJECTED beyond fly 6", () => {
    const { room, aid, a } = bridgeArena();
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_eject", actor: "atk", at: { grid: "hex", q: 7, r: 0, s: -7 } } });
    expect(room.state.combatants["atk:pilot"]).toBeUndefined();
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("request_eject is REJECTED once the Eject lockout is already set (D9.5 — locked out until Full Repair)", () => {
    const { room, aid, a } = bridgeArena();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_resolved", actorId: aid, steps: [{ op: "resource_set", target: "atk", key: "eject_lockout", val: 1, prev: 0 }] } });
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_eject", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
    expect(room.state.combatants["atk:pilot"]).toBeUndefined();
    expect(a.last("encounter_command_rejected")?.reason).toContain("locked out");
  });

  test("a Stunned mech may still Eject (STUNNED_ACTION_EXCEPTIONS pins act_eject, RAW p.78)", () => {
    const { room, aid } = bridgeArena();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "atk", status: "Stunned", expiry: { kind: "until_removed" } } });
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_eject", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
    expect(room.state.combatants["atk:pilot"]).toBeDefined();
  });

  test("request_mount clears Unpiloted, removes the pilot, and stamps atk into activated (D4)", () => {
    const { room, aid, a } = bridgeArena();
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_dismount", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
    // A fresh round so `atk:pilot` is un-acted again, via `set_activation`'s force-apply
    // override — that sidesteps driving a full two-sided round to completion just to prove the
    // same-round re-stamp below. Mounting back mid-round is covered by the dismount test above.
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_activation", actorId: aid, activation: { ...room.state.activation, activated: [], round: room.state.activation.round + 1, activeSide: "pc" } },
    });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk:pilot" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_mount", actor: "atk:pilot", mechId: "atk" } });
    expect(room.state.combatants["atk:pilot"]).toBeUndefined();
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Unpiloted")).toBe(false);
    // D4: atk is stamped into `activated` for the NEW round too — it does not get a free
    // activation the same round its pilot spent mounting.
    expect(room.state.activation.activated).toContain("atk");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("request_mount is REJECTED for a mech that isn't this pilot's own Unpiloted mech", () => {
    const { room, aid, a } = bridgeArena();
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_dismount", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
    // A second, unrelated Unpiloted-less mech — mounting it should reject (not Unpiloted at all).
    const decoy = mech({ id: "decoy", name: "Decoy" });
    decoy.pos = { grid: "hex", q: 2, r: 0, s: -2 };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: decoy } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_mount", actor: "atk:pilot", mechId: "decoy" } });
    expect(room.state.combatants["atk:pilot"]).toBeDefined(); // untouched — the reject fired first.
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  // ── The status wall rung inside refereeIdentityAction's own gate, keyed on the DISPATCHING ──
  // ── actor (here, the pilot — never the mech). ──

  test("stunned-action-wall-bypass: keep-working pin — a healthy pilot MOUNTS a Stunned mech and it RESOLVES (RAW p.78's printed grant); the wall keys on the dispatching PILOT, so this passes by construction", () => {
    const { room, aid } = bridgeArena();
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_dismount", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "atk", status: "Stunned", expiry: { kind: "until_removed" } } });
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_activation", actorId: aid, activation: { ...room.state.activation, activated: [], round: room.state.activation.round + 1, activeSide: "pc" } },
    });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk:pilot" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_mount", actor: "atk:pilot", mechId: "atk" } });
    expect(room.state.combatants["atk:pilot"]).toBeUndefined();
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Unpiloted")).toBe(false);
  });

  test("stunned-action-wall-bypass: a Down-and-Out pilot's request_mount is REJECTED (RAW p.77: an unconscious pilot is itself Stunned) — the mech stays Unpiloted", () => {
    const { room, aid, a } = bridgeArena();
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_dismount", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "atk:pilot", status: "Down and Out", expiry: { kind: "until_removed" } } });
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_activation", actorId: aid, activation: { ...room.state.activation, activated: [], round: room.state.activation.round + 1, activeSide: "pc" } },
    });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk:pilot" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_mount", actor: "atk:pilot", mechId: "atk" } });
    expect(room.state.combatants["atk:pilot"]).toBeDefined(); // untouched — the reject fired first.
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Unpiloted")).toBe(true);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });
});

// ── Dismount fires `on_action_taken`, targeted at the SPAWNED PILOT ─────────────

describe("EncounterRoom — Dismount fires on_action_taken at the spawned pilot (fielded-black-thumb-authoring Phase 1)", () => {
  const PILOT_BLOCK = {
    callsign: "Ghost", name: "On-Foot Ghost", size: 0.5, hp: 7, armor: 0, evasion: 10, edef: 10,
    speed: 4, sensorRange: 5, save: 11, attackBonus: 1, weapons: [],
  };

  /**
   * A synthetic `on:"action"` clause matched to `act_dismount` that plants a marker on the
   * **`"target"`** actor-ref. Deliberately NOT the shipped Black Thumb entry — this describe
   * pins the ENGINE seam (the fire site + the `primaryTarget` binding) with no pack dependency;
   * the pack entry's own reachability is proven by its entry test + the e2e flow.
   */
  const DISMOUNT_MARKER: OverlayEntry = {
    id: "t_synthetic_dismount_marker:0",
    effects: [
      {
        kind: "triggered",
        on: "action",
        match: { family: "action", actionId: "act_dismount" },
        effect: [{ op: "add_status", status: "Dismount Marker", until: { kind: "scene" }, target: "target" }],
      },
    ],
  };
  /** The control: the SAME clause matched to a DIFFERENT action id — proves the `match` discriminates. */
  const EJECT_MARKER: OverlayEntry = {
    id: "t_synthetic_eject_marker:0",
    effects: [
      {
        kind: "triggered",
        on: "action",
        match: { family: "action", actionId: "act_eject" },
        effect: [{ op: "add_status", status: "Eject Marker", until: { kind: "scene" }, target: "target" }],
      },
    ],
  };
  const OVERLAY = { ...SEED_OVERLAY, [DISMOUNT_MARKER.id]: DISMOUNT_MARKER, [EJECT_MARKER.id]: EJECT_MARKER };

  /** `atk` at (0,0,0), carrying a frozen pilotBlock and `effectIds` on its `base.pilotEffectIds`. */
  function bridgeArena(effectIds: string[]): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({
      encounterId: `enc-bt-${Math.random()}`,
      initial: emptyEncounter("enc-bt", "enc-bt", "2d-hex"),
      dice: scriptedDiceSource([]),
      overlay: OVERLAY,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = mech({ id: "atk", name: "Attacker" });
    m.base.pilotBlock = PILOT_BLOCK;
    if (effectIds.length > 0) m.base.pilotEffectIds = effectIds;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    return { room, aid, a };
  }

  function dismount(room: EncounterRoom, aid: string): void {
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_dismount", actor: "atk", at: { grid: "hex", q: 1, r: 0, s: -1 } } });
  }

  test("the mech's own on_action_taken clause fires on Dismount and lands its status on the SPAWNED PILOT", () => {
    const { room, aid } = bridgeArena([DISMOUNT_MARKER.id]);
    startAtkTurn(room, aid);
    dismount(room, aid);
    expect(hasStatus(room.state.combatants["atk:pilot"]!.statuses, "Dismount Marker")).toBe(true);
  });

  /**
   * **RED WITNESS #1 (`primaryTarget`).** Pointing `primaryTarget` back at `carrierId` in
   * `refereeSharedGateAction`'s dismount arm reddens THIS line and only this line — a test
   * asserting merely "a status was added" is green through that bug and proves nothing about the
   * binding. Kept as its own `test` so the failure names the binding, not the fire.
   */
  test("RED-WITNESS: the status lands on the pilot and NOT on the dismounting mech (the primaryTarget binding)", () => {
    const { room, aid } = bridgeArena([DISMOUNT_MARKER.id]);
    startAtkTurn(room, aid);
    dismount(room, aid);
    // Asserted as "which combatants carry it", not two independent booleans, so the failure
    // message distinguishes the two bugs this describe guards against: `["atk"]` means the
    // `primaryTarget` binding regressed; `[]` means the fire site is gone.
    const carriers = Object.values(room.state.combatants)
      .filter((c) => hasStatus(c.statuses, "Dismount Marker"))
      .map((c) => c.id);
    expect(carriers).toEqual(["atk:pilot"]);
  });

  /**
   * **RED WITNESS #2 (the fire site).** Deleting the `after:` hook in the dismount arm reddens
   * the first test above; this one is its negative control — an identical mech with NO clause
   * on its `pilotEffectIds` must produce no marker, so a green first test can't be explained by
   * the marker appearing for some carrier-independent reason.
   */
  test("CONTROL: an otherwise-identical mech carrying NO clause gets no marker on its pilot", () => {
    const { room, aid } = bridgeArena([]);
    startAtkTurn(room, aid);
    dismount(room, aid);
    expect(room.state.combatants["atk:pilot"]).toBeDefined();
    expect(room.state.combatants["atk:pilot"]!.statuses.some((s) => s.name === "Dismount Marker")).toBe(false);
  });

  test("CONTROL: an `act_eject`-matched clause does NOT fire on a Dismount — the match discriminates", () => {
    const { room, aid } = bridgeArena([EJECT_MARKER.id]);
    startAtkTurn(room, aid);
    dismount(room, aid);
    expect(room.state.combatants["atk:pilot"]!.statuses.some((s) => s.name === "Eject Marker")).toBe(false);
  });

  /**
   * **A pinned one-character mistake.** The fire must NOT be gated on the `acting`-only
   * `spend_action` sibling: an out-of-turn/setup Dismount spends no action points, and RAW still
   * grants Black Thumb's shield. Moving the fire inside `if (acting)` reddens exactly this test
   * while every test above stays green.
   */
  test("RED-WITNESS: an OUT-OF-TURN dismount (nothing spent) still fires the trigger", () => {
    const { room, aid } = bridgeArena([DISMOUNT_MARKER.id]);
    expect(room.state.activation.turn.phase).toBe("idle"); // no turn started — nothing to spend.
    dismount(room, aid);
    expect(room.state.activation.turn.phase).toBe("idle");
    expect(hasStatus(room.state.combatants["atk:pilot"]!.statuses, "Dismount Marker")).toBe(true);
  });

  test("the fired steps ride the SAME undoable pass as the dismount itself — one undo takes back both", () => {
    const { room, aid } = bridgeArena([DISMOUNT_MARKER.id]);
    startAtkTurn(room, aid);
    dismount(room, aid);
    expect(hasStatus(room.state.combatants["atk:pilot"]!.statuses, "Dismount Marker")).toBe(true);
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["atk:pilot"]).toBeUndefined();
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Unpiloted")).toBe(false);
  });
});

// ── Reload ──────────────────────────────────────────────────────────────────────

describe("EncounterRoom — Reload (pilots-on-foot-combat Phase 5.1)", () => {
  const LOADING_A = { id: "pg_heavy_signature", instanceId: "pilotgear:0", name: "Heavy Signature", damage: { count: 0, sides: 0, bonus: 4, type: "variable" as const }, ap: false, overkill: false, reliable: 0, loading: true };
  const LOADING_B = { ...LOADING_A, instanceId: "pilotgear:1", name: "Second Heavy Signature" };

  /** A single on-foot pilot (`p1`) carrying `weapons`, with `resources` pre-seeded (or none — pristine/loaded). */
  function reloadArena(args: { weapons?: typeof LOADING_A[]; resources?: Record<string, number>; statuses?: Combatant["statuses"] } = {}): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const { weapons = [LOADING_A], resources, statuses = [] } = args;
    const room = new EncounterRoom({ encounterId: `enc-reload-${Math.random()}`, initial: emptyEncounter("enc-reload", "enc-reload", "2d-hex") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const p: Combatant = {
      id: "p1",
      kind: "pilot",
      name: "Reloader",
      base: { maxHp: 6, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, weapons, maxStructure: undefined, maxStress: undefined, allegiance: "pc" },
      current: { hp: 6, heat: 0, structure: 0, stress: 0, ...(resources !== undefined ? { resources } : {}) },
      statuses,
      pos: { grid: "hex", q: 0, r: 0, s: 0 },
    };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: p } });
    return { room, aid, a };
  }

  test("clears the loaded:<key> resource, restoring true absence — a Quick action (1 of 2 points)", () => {
    const { room, aid } = reloadArena({ resources: { "loaded:pilotgear:0": 0 } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "p1" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_reload", actor: "p1" } });
    expect(room.state.combatants["p1"]!.current.resources).toBeUndefined();
    expect(actingBudget(room.state).actions).toBe(1);
  });

  test("undo restores the pre-Reload unloaded resource exactly (a real round-trip, not just a re-set)", () => {
    const { room, aid } = reloadArena({ resources: { "loaded:pilotgear:0": 0 } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "p1" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_reload", actor: "p1" } });
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["p1"]!.current.resources).toEqual({ "loaded:pilotgear:0": 0 });
    expect(actingBudget(room.state).actions).toBe(2);
  });

  test("REJECTED when the named weapon is already loaded (absent resource key) — no dice, budget untouched", () => {
    const { room, aid, a } = reloadArena(); // no `resources` at all — pristine, already loaded
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "p1" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_reload", actor: "p1" } });
    expect(room.state.combatants["p1"]!.current.resources).toBeUndefined();
    expect(actingBudget(room.state).actions).toBe(2);
    expect(a.last("encounter_command_rejected")?.reason).toMatch(/already loaded/);
  });

  test("REJECTED against a NON-pilot actor — mechs reload Loading weapons via Stabilize, not this action", () => {
    const room = new EncounterRoom({ encounterId: `enc-reload-mech-${Math.random()}`, initial: emptyEncounter("enc-reload-mech", "enc-reload-mech", "2d-hex") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = mech({ id: "m1", name: "Mech" });
    m.base.weapons = [{ ...LOADING_A }];
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m1" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_reload", actor: "m1" } });
    expect(a.last("encounter_command_rejected")?.reason).toMatch(/not an on-foot pilot/);
  });

  test("once-per-turn: a SECOND Reload the same turn is REJECTED (decisions/0052's generic ledger) — the untouched weapon stays untouched", () => {
    const { room, aid, a } = reloadArena({ weapons: [LOADING_A, LOADING_B], resources: { "loaded:pilotgear:0": 0, "loaded:pilotgear:1": 0 } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "p1" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_reload", actor: "p1", weapon: "pilotgear:0" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_reload", actor: "p1", weapon: "pilotgear:1" } });
    // The FIRST reload cleared pilotgear:0's key; the second was rejected before touching pilotgear:1's.
    expect(room.state.combatants["p1"]!.current.resources).toEqual({ "loaded:pilotgear:1": 0 });
    expect(a.last("encounter_command_rejected")?.reason).toMatch(/once per turn/);
  });

  test("REJECTED for a Down-and-Out pilot — reaches the generic status-legality wall for real (unlike Mount's early routing)", () => {
    const { room, aid, a } = reloadArena({
      resources: { "loaded:pilotgear:0": 0 },
      statuses: [{ name: "Down and Out", expiry: { kind: "until_removed" } }],
    });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "p1" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_reload", actor: "p1" } });
    expect(room.state.combatants["p1"]!.current.resources).toEqual({ "loaded:pilotgear:0": 0 }); // untouched
    expect(a.last("encounter_command_rejected")?.reason).toMatch(/Stunned/);
  });

  test("naming a specific weapon by instance key reloads exactly that one, leaving a sibling untouched", () => {
    const { room, aid } = reloadArena({ weapons: [LOADING_A, LOADING_B], resources: { "loaded:pilotgear:0": 0, "loaded:pilotgear:1": 0 } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "p1" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_reload", actor: "p1", weapon: "pilotgear:1" } });
    expect(room.state.combatants["p1"]!.current.resources).toEqual({ "loaded:pilotgear:0": 0 });
  });
});

// ── Self-Destruct ───────────────────────────────────────────────────────────────

describe("EncounterRoom — Self-Destruct (shutdown-bootup-selfdestruct Phase 3)", () => {
  /** A positioned arena: `M` (a PC mech that will Self-Destruct) and `T` (a BURST-2 bystander). */
  function selfDestructArena(dice: number[], targetDist: number): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: "enc-selfdestruct", initial: emptyEncounter("enc-selfdestruct", "enc-selfdestruct", "2d-hex"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = mech({ id: "M", name: "Melter", maxHp: 20, evasion: 8, armor: 0 });
    m.base.maxStructure = 4; m.base.maxStress = 4;
    m.current.structure = 4; m.current.stress = 4;
    const t = mech({ id: "T", name: "Target", maxHp: 20, evasion: 8, armor: 0 });
    // No HASE axis on this fixture, so `saveBonusFor` lands on its RAW `+0` floor (`:1090`)
    // and the scripted d20 governs the AGILITY save outright (vs DC 10). This used to be a
    // `base.save = 0` override; the field is gone (`decisions/0163`) and the +0 is now the
    // fixture's honest bonus rather than a pin over an auto-passing +10.
    for (const c of [m, t]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "M", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "T", to: { q: targetDist, r: 0, s: -targetDist } } });
    return { room, aid, a };
  }

  /**
   * Re-activate M for a FRESH cycle by resetting `activated` via the force-apply
   * `set_activation` override — sidesteps driving a full two-sided round to completion just to
   * prove the arm→survive→tick→detonate cycle spans two of M's own activations.
   */
  function reactivateM(room: EncounterRoom, aid: string): void {
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_activation", actorId: aid, activation: { ...room.state.activation, activated: [] } },
    });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
  }

  test("request_self_destruct charges a Quick action (1 point) and arms the countdown to --at", () => {
    const { room, aid } = selfDestructArena([], 5);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    expect(actingBudget(room.state).actions).toBe(2);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_self_destruct", actor: "M", countdown: 2 } });
    expect(actingBudget(room.state).actions).toBe(1); // Quick action — 1 point spent.
    expect(room.state.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(2);
  });

  test("request_self_destruct is REJECTED for an out-of-range --at (no partial arm, no budget spent)", () => {
    const { room, aid, a } = selfDestructArena([], 5);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_self_destruct", actor: "M", countdown: 4 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["M"]!.current.resources?.[MELTDOWN_RESOURCE]).toBeUndefined();
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("--at");
  });

  test("re-issuing Self-Destruct RE-ARMS (overwrites the countdown, doesn't stack)", () => {
    const { room, aid } = selfDestructArena([], 5);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_self_destruct", actor: "M", countdown: 3 } });
    expect(room.state.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(3);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_self_destruct", actor: "M", countdown: 1 } });
    expect(room.state.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(1);
  });

  test("undo REFUNDS the arm — the countdown AND the Quick-action spend both reverse", () => {
    const { room, aid } = selfDestructArena([], 5);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_self_destruct", actor: "M", countdown: 1 } });
    expect(room.state.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(1);
    expect(actingBudget(room.state).actions).toBe(1);
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["M"]!.current.resources?.[MELTDOWN_RESOURCE] ?? 0).toBe(0);
    expect(actingBudget(room.state).actions).toBe(2);
  });

  test("the full cycle: arm at 1 → SURVIVES its own turn's end → TICKS at the next activation → BLASTS at THAT turn's end (RAW-exact 'end of your next turn')", () => {
    // T at distance 2 (in BURST 2). Dice: d20=1 (fail agility save), 4d6 = 3,3,3,3 = 12 full.
    const { room, aid } = selfDestructArena([1, 3, 3, 3, 3], 2);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_self_destruct", actor: "M", countdown: 1 } });
    expect(room.state.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(1);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    // SURVIVES its own turn's end — countdown is 1 (> 0), not due yet.
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
    expect(room.state.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(1);
    // The NEXT activation ticks 1 → 0 (still alive — the detonation check hasn't run yet).
    reactivateM(room, aid);
    expect(room.state.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(0);
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
    // THAT SAME turn's end: blasts.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(room.state.combatants["T"]!.current.hp).toBe(8); // 20 − 12 (failed save, full damage)
  });

  test("a target OUTSIDE BURST 2 is unharmed by the Self-Destruct blast", () => {
    const { room, aid } = selfDestructArena([], 3); // distance 3 — outside BURST 2
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_self_destruct", actor: "M", countdown: 1 } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    reactivateM(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(room.state.combatants["T"]!.current.hp).toBe(20); // untouched
  });

  test("a target's AGILITY save PASS halves the blast damage (rounded up)", () => {
    // T at distance 2 (BURST 2). d20=20 (passes vs DC 10), 4d6 = 3,3,3,2 = 11 → half → 6.
    const { room, aid } = selfDestructArena([20, 3, 3, 3, 2], 2);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_self_destruct", actor: "M", countdown: 1 } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    reactivateM(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(room.state.combatants["T"]!.current.hp).toBe(14); // 20 − ceil(11/2)=6
  });
});

// ── Hide action + reveal triggers ────────────────────────────────────────────────

describe("EncounterRoom — Hide action + reveal triggers (hide-search Phase 2)", () => {
  // A placed square-grid combatant; `kind: "npc"` makes a hostile (different activation side).
  const placed = (
    id: string,
    x: number,
    opts: { kind?: Combatant["kind"]; hidden?: boolean; invisible?: boolean } = {},
  ): Combatant =>
    ({
      id, kind: opts.kind ?? "mech", name: id, pos: { grid: "square", x, y: 0 },
      base: {
        maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
        allegiance: (opts.kind ?? "mech") === "mech" || (opts.kind ?? "mech") === "pilot" ? "pc" : "npc",
      },
      current: { hp: 15, heat: 0 },
      statuses: [
        ...(opts.hidden ? [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } as const }] : []),
        // Seeded as PRE-EXISTING (self-cast, source === id) — sidesteps the duration bus's
        // documented first-turn-guard punt (`durationBus.ts:36-43`) for a status applied
        // during its own carrier's turn.
        ...(opts.invisible ? [{ name: INVISIBLE_STATUS, expiry: { kind: "turn", edge: "end", who: "source" } as const, source: id }] : []),
      ],
    });

  function hideRoom(id: string): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    return { room, aid, a };
  }

  test("request_hide is REJECTED in the open, ACCEPTED behind cover", () => {
    // Hider (mech) at (0,0); a hostile NPC at (3,0) on a clean sightline → in the open.
    const { room, aid, a } = hideRoom("enc-hide-cover");
    for (const c of [placed("H", 0), placed("E", 3, { kind: "npc" })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // In the open → hard-reject: no resolution, no Hidden status, the socket learns why.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_hide", actor: "H" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(false);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("in the open");

    // Drop soft cover on the line (1,0) → now behind cover → Hide lands the Hidden status.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 1, y: 0 }, terrain: customTerrainCell({ cover: "soft" }) } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_hide", actor: "H" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);
  });

  test("Prowling (Infiltrator) — request_hide is ACCEPTED IN THE OPEN (ll0-dsl-primitives-7, 'Hide even in plain sight')", () => {
    // Same in-the-open board the test above HARD-REJECTS — but the hider carries Prowling, so the
    // gameplay-tier Hide's cover precondition is waived (the demand-2 read at refereeSelfAction).
    const { room, aid } = hideRoom("enc-hide-prowl");
    const prowler = { ...placed("H", 0), statuses: [{ name: PROWLING_STATUS, expiry: { kind: "until_removed" } as const }] };
    for (const c of [prowler, placed("E", 3, { kind: "npc" })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_hide", actor: "H" } });
    // Prowling ⇒ cover check waived ⇒ Hide lands the Hidden status even with a hostile on a clean line.
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);
  });

  test("a forced Hide stamps Hidden UNCONDITIONALLY (in the open, skips the cover check)", () => {
    const { room, aid } = hideRoom("enc-force-hide");
    for (const c of [placed("H", 0), placed("E", 3, { kind: "npc" })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // Same in-the-open board that REJECTS request_hide — the GM override punches through.
    room.handle(aid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_hide", actor: "H" } } });
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);
  });

  test("reveal-on-attack: a Hidden attacker that attacks is revealed (Hidden cleared)", () => {
    // Hidden mech attacker, an enemy mech target in fallback-strike range. The attack resolves,
    // then the post-attack observer clears the attacker's Hidden as a SEPARATE recorded step.
    const { room, aid } = hideRoom("enc-reveal-attack");
    for (const c of [placed("atk", 0, { hidden: true }), placed("def", 1)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    expect(hasStatus(room.state.combatants["atk"]!.statuses, HIDDEN_STATUS)).toBe(true);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    // The attack landed (HP dropped) AND the attacker is no longer Hidden.
    expect(room.state.combatants["def"]!.current.hp).toBeLessThan(15);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, HIDDEN_STATUS)).toBe(false);
    // The reveal is its own eager-logged resolution beside the attack (two resolution entries).
    expect(room.retainedLog().filter((e) => e.tier === "resolution").length).toBeGreaterThanOrEqual(2);
  });

  test("reveal-at-turn-end: a Hidden unit exposed at its own turn-end is revealed; stays Hidden if still covered", () => {
    // Exposed: Hidden mech with a hostile NPC on a clean line. Take its turn → end-of-turn observer clears Hidden.
    const exposed = hideRoom("enc-reveal-exposed");
    for (const c of [placed("H", 0, { hidden: true }), placed("E", 3, { kind: "npc" })]) {
      exposed.room.handle(exposed.aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: exposed.aid, combatant: c } });
    }
    takeTurn(exposed.room, exposed.aid, "H");
    expect(hasStatus(exposed.room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(false);

    // Still covered: same board with soft cover on the line → turn-end leaves Hidden intact.
    const covered = hideRoom("enc-reveal-covered");
    for (const c of [placed("H", 0, { hidden: true }), placed("E", 3, { kind: "npc" })]) {
      covered.room.handle(covered.aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: covered.aid, combatant: c } });
    }
    covered.room.handle(covered.aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: covered.aid, cell: { grid: "square", x: 1, y: 0 }, terrain: customTerrainCell({ cover: "soft" }) } });
    takeTurn(covered.room, covered.aid, "H");
    expect(hasStatus(covered.room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);
  });

  test("Invisible→Hidden reveal at turn-end (stealth-invisible-reveal, RAW p.69): 'lose HIDDEN when you cease to be INVISIBLE unless you are in cover'", () => {
    // The reveal is EMERGENT from the turn-end observer composition (no dedicated trigger):
    // turn_ended's status_expiry rule removes the self-cast, source_next_turn_end Invisible at H's OWN
    // end_turn, then its reveal_exposed rule re-checks the SAME ended unit's cover against
    // that post-expiry state (checkHideCover no longer short-circuits once Invisible is
    // gone) — exposed ⇒ clearHiddenSteps; in cover ⇒ stays Hidden. See hide.ts's revealExposedAtTurnEndSteps.
    //
    // Exposed: Hidden + Invisible mech with a hostile NPC on a clean line. Invisible expires
    // at H's end_turn (self-cast) → cover re-check finds H exposed → Hidden clears too.
    const exposed = hideRoom("enc-invisible-reveal-exposed");
    for (const c of [placed("H", 0, { hidden: true, invisible: true }), placed("E", 3, { kind: "npc" })]) {
      exposed.room.handle(exposed.aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: exposed.aid, combatant: c } });
    }
    expect(hasStatus(exposed.room.state.combatants["H"]!.statuses, INVISIBLE_STATUS)).toBe(true);
    expect(hasStatus(exposed.room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);
    takeTurn(exposed.room, exposed.aid, "H");
    expect(hasStatus(exposed.room.state.combatants["H"]!.statuses, INVISIBLE_STATUS)).toBe(false);
    expect(hasStatus(exposed.room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(false);
    // A distinct reveal_hidden resolution landed beside the status_expiry one.
    expect(exposed.room.retainedLog().some((e) => e.tier === "resolution" && e.kind === "reveal_hidden")).toBe(true);

    // In cover: same board with soft cover on the line → Invisible still expires at
    // turn-end (status_expiry doesn't care about cover), but the cover re-check now finds
    // H still covered ⇒ Hidden persists (no reveal_hidden step at all).
    const covered = hideRoom("enc-invisible-reveal-covered");
    for (const c of [placed("H", 0, { hidden: true, invisible: true }), placed("E", 3, { kind: "npc" })]) {
      covered.room.handle(covered.aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: covered.aid, combatant: c } });
    }
    covered.room.handle(covered.aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: covered.aid, cell: { grid: "square", x: 1, y: 0 }, terrain: customTerrainCell({ cover: "soft" }) } });
    takeTurn(covered.room, covered.aid, "H");
    expect(hasStatus(covered.room.state.combatants["H"]!.statuses, INVISIBLE_STATUS)).toBe(false);
    expect(hasStatus(covered.room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);
    expect(covered.room.retainedLog().some((e) => e.tier === "resolution" && e.kind === "reveal_hidden")).toBe(false);
  });

  test("reveal-on-Boost: a Hidden unit that Boosts is revealed (raw-fidelity-sweep item 6 — RAW: 'Hidden is lost if you… Boost')", () => {
    // Hidden mech, no watchers needed (Boost doesn't check cover) — just needs an active turn.
    const { room, aid } = hideRoom("enc-reveal-boost");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: placed("H", 0, { hidden: true }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "H" } });
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);
    const moveBefore = actingBudget(room.state).move;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "boost", actorId: aid, combatantId: "H" } });
    // Boost still granted its move-budget top-up (the Quick action resolved) AND Hidden cleared.
    expect(actingBudget(room.state).move).toBe(moveBefore + 4); // +speed 4
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(false);
    // The reveal is its own eager-logged resolution beside the boost (a distinct retained-log entry).
    expect(room.retainedLog().some((e) => e.tier === "resolution")).toBe(true);
  });

  test("Boost on a NON-Hidden unit is a plain no-op reveal (no spurious resolution entry)", () => {
    const { room, aid } = hideRoom("enc-boost-not-hidden");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: placed("H", 0) } }); // NOT hidden
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "H" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "boost", actorId: aid, combatantId: "H" } });
    expect(room.retainedLog().some((e) => e.tier === "resolution")).toBe(false);
  });

  test("undo reverses Boost's reveal along with the move-budget grant", () => {
    const { room, aid } = hideRoom("enc-boost-undo");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: placed("H", 0, { hidden: true }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "H" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "boost", actorId: aid, combatantId: "H" } });
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(false);
    // Undo the reveal (the LAST applied command — its own undo entry), then the boost itself.
    room.handle(aid, { type: "encounter_undo" });
    room.handle(aid, { type: "encounter_undo" });
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);
  });
});

// ── doors: the open→hide-sweep chain ────────────────────────────────────────────

describe("EncounterRoom — doors: open-only hide-sweep chain (doors Phase 2.1)", () => {
  /** A door object combatant fixture — authored SHUT (objectProfile.door: true). */
  const doorObj = (id: string, x: number): Combatant =>
    ({
      id, kind: "object", name: id, pos: { grid: "square", x, y: 0 },
      base: {
        maxHp: 10, armor: 2, evasion: 5, edef: 0, speed: 0, size: 1, 
        maxStructure: undefined, maxStress: undefined,
        objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard", door: true },
        allegiance: "npc",
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
    });

  /** A Hidden mech at (0,0) — the hider whose ONLY cover is the door at (1,0). */
  const hiderMech = (): Combatant =>
    ({
      id: "H", kind: "mech", name: "H", pos: { grid: "square", x: 0, y: 0 },
      base: { maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
      current: { hp: 15, heat: 0 },
      statuses: [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }],
    });

  /** A hostile NPC at (2,0), on the far side of the door from `hiderMech` — the watcher. */
  const hostileNpc = (): Combatant =>
    ({
      id: "E", kind: "npc", name: "E", pos: { grid: "square", x: 2, y: 0 },
      base: { maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc" },
      current: { hp: 15, heat: 0 },
      statuses: [],
    });

  function doorRoom(id: string): { room: EncounterRoom; aid: string } {
    const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource([]) });
    const aid = room.join(new FakeSocket(), "a");
    return { room, aid };
  }

  test("opening a door reveals a Hidden unit whose ONLY cover was the door", () => {
    const { room, aid } = doorRoom("enc-door-open-reveals");
    for (const c of [hiderMech(), doorObj("door", 1), hostileNpc()]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_door_state", actorId: aid, unit: "door", open: true } });
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(false);
    expect(room.state.combatants["door"]!.statuses.some((s) => s.name === "Open")).toBe(true);
    // The sweep is its own eager-logged resolution beside the manual door-open command —
    // exactly the `coverDestroyedObserver`/reveal_hidden shape the post-attack chain uses.
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
    expect(resolutions[0]?.kind).toBe("reveal_hidden");
  });

  test("shutting a door chains NOTHING — nobody auto-Hides even though cover is restored", () => {
    const { room, aid } = doorRoom("enc-door-shut-no-autohide");
    for (const c of [hiderMech(), doorObj("door", 1), hostileNpc()]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_door_state", actorId: aid, unit: "door", open: true } });
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(false);
    const resolutionsAfterOpen = room.retainedLog().filter((e) => e.tier === "resolution").length;

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_door_state", actorId: aid, unit: "door", open: false } });
    expect(room.state.combatants["door"]!.statuses.some((s) => s.name === "Open")).toBe(false);
    // No NEW resolution entry — shutting chains no hide-related sweep at all.
    expect(room.retainedLog().filter((e) => e.tier === "resolution").length).toBe(resolutionsAfterOpen);
    // H stays revealed — shutting never re-grants Hidden (RAW: Hide is an action).
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(false);
  });

  test("opening a door with no Hidden units anywhere is a plain no-op sweep (idempotent, zero broadcast)", () => {
    const { room, aid } = doorRoom("enc-door-open-no-hidden");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: doorObj("door", 1) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_door_state", actorId: aid, unit: "door", open: true } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  test("opening a door leaves a Hidden unit covered by something ELSE untouched", () => {
    // H's cover comes from terrain (soft cover cell), not the door — the door here is
    // unrelated (placed elsewhere), so opening it must not spuriously reveal H.
    const { room, aid } = doorRoom("enc-door-open-unrelated-cover-intact");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: hiderMech() } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: hostileNpc() } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: doorObj("door", 5) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 1, y: 0 }, terrain: customTerrainCell({ cover: "soft" }) } });
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_door_state", actorId: aid, unit: "door", open: true } });
    expect(hasStatus(room.state.combatants["H"]!.statuses, HIDDEN_STATUS)).toBe(true);
  });
});

// ── Search action ────────────────────────────────────────────────────────────────

describe("EncounterRoom — Search action (opposed-check-primitive P2)", () => {
  // A placed square-grid combatant carrying frozen Sensors/Systems/Agility — `agility` is
  // omittable (undefined) to exercise the "no frozen agility ⇒ 0" fallback (an out-of-scope NPC
  // search target).
  type SearchMechArgs = { id: string; x: number; sensors?: number; systems?: number; agility?: number; hidden?: boolean };
  const searchMech = (args: SearchMechArgs): Combatant => {
    const { id, x, sensors = 10, systems = 2, hidden = false } = args;
    return {
      id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
      base: {
        maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        sensors, systems, ...(args.agility !== undefined ? { agility: args.agility } : {}),
      },
      current: { hp: 15, heat: 0 },
      statuses: hidden ? [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }] : [],
    };
  };

  function searchRoom(id: string, dice: number[]): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    return { room, aid, a };
  }

  test("gate order: BUDGET rejects first — before Sensors/LoS are even relevant, no dice drawn", () => {
    // H at (0,0), a bystander C at (1,0) (fallback-strike range) to burn the budget down, and the
    // eventual Search target T at (3,0) — comfortably within Sensors (10) with a clear line, i.e.
    // Sensors + LoS would BOTH pass if reached. Burn H's 2 action points via two attacks (1 each),
    // then Search must reject on budget alone.
    const { room, aid, a } = searchRoom("enc-search-budget", [15, 4, 15, 4]);
    for (const c of [searchMech({ id: "H", x: 0 }), searchMech({ id: "C", x: 1 }), searchMech({ id: "T", x: 3, agility: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "H" } });
    // The mech defender declines to Brace — this test is about the action budget, not the
    // defender's reaction, so skip the brace prompt. Two DIFFERENT once-per-turn action ids: a
    // plain skirmish, then Ram (`weapon: "act_ram"`) — Ram derives its own `"ram"` ledger id
    // (economy.ts's `actionIdForAttackLike`), distinct from `"skirmish"`, so the second attack
    // isn't blocked by the first's once-per-turn use. C is adjacent (x:1, within Ram's threat-1
    // reach) and equal Size (1) to H, so Ram's own adjacency/size gates pass too. Ram also
    // pre-declares its `ram_push` choice (RAW's optional 1-space knockback) so a hit resolves in
    // one round trip instead of pausing on a prompt — both attacks are legitimately accepted and
    // each burns 1 Quick action point.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "H", target: { kind: "unit", id: "C" }, accuracy: 0, choices: { "brace:C": "decline" } } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "H", target: { kind: "unit", id: "C" }, accuracy: 0, weapon: "act_ram", choices: { "brace:C": "decline", ram_push: "no_push" } } });
    expect(actingBudget(room.state).actions).toBe(0);
    const resolutionsBefore = room.retainedLog().filter((e) => e.tier === "resolution").length;

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_search", actor: "H", target: "T" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(resolutionsBefore); // no new resolution
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("economy");
  });

  test("gate order: SENSORS rejects before LoS (target out of Sensors range, LoS otherwise clear)", () => {
    // H's Sensors is 2; T sits at distance 5 with a clear, unobstructed line — LoS would PASS, so
    // the rejection can only be the Sensors gate.
    const { room, aid, a } = searchRoom("enc-search-sensors", []);
    for (const c of [searchMech({ id: "H", x: 0, sensors: 2 }), searchMech({ id: "T", x: 5, agility: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_search", actor: "H", target: "T" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Sensors");
  });

  test("gate order: LoS rejects when Sensors is fine but the sightline is blocked", () => {
    const { room, aid, a } = searchRoom("enc-search-los", []);
    for (const c of [searchMech({ id: "H", x: 0, sensors: 20 }), searchMech({ id: "T", x: 3, agility: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 1, y: 0 }, terrain: customTerrainCell({ cover: "soft", blocksSight: true }) },
    });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_search", actor: "H", target: "T" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("line of sight");
  });

  test("a searcher WIN reveals the Hidden target (the ContestStep records + the status clears)", () => {
    // H systems=2, d20=15 -> total 17; T agility=1, d20=5 -> total 6. H wins outright.
    const { room, aid } = searchRoom("enc-search-win", [15, 5]);
    for (const c of [searchMech({ id: "H", x: 0 }), searchMech({ id: "T", x: 3, agility: 1, hidden: true })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_search", actor: "H", target: "T" } });
    expect(hasStatus(room.state.combatants["T"]!.statuses, HIDDEN_STATUS)).toBe(false);
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution").at(-1)!;
    const contestStep = resolution.steps.find((s) => s.op === "contest");
    expect(contestStep).toMatchObject({ op: "contest", winner: "challenger", tie: false });
    expect(resolution.steps.some((s) => s.op === "status_remove" && s.status === HIDDEN_STATUS)).toBe(true);
  });

  test("a TIE reveals the Hidden target too (RAW: the initiator wins ties)", () => {
    // H systems=2, d20=10 -> total 12; T agility=1, d20=11 -> total 12. A tie.
    const { room, aid } = searchRoom("enc-search-tie", [10, 11]);
    for (const c of [searchMech({ id: "H", x: 0 }), searchMech({ id: "T", x: 3, agility: 1, hidden: true })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_search", actor: "H", target: "T" } });
    expect(hasStatus(room.state.combatants["T"]!.statuses, HIDDEN_STATUS)).toBe(false);
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution").at(-1)!;
    const contestStep = resolution.steps.find((s) => s.op === "contest");
    expect(contestStep).toMatchObject({ op: "contest", winner: "challenger", tie: true });
  });

  test("a searcher LOSS leaves the target Hidden, but the contest is still recorded (draw-and-record)", () => {
    // H systems=2, d20=3 -> total 5; T agility=1, d20=15 -> total 16. T wins.
    const { room, aid } = searchRoom("enc-search-loss", [3, 15]);
    for (const c of [searchMech({ id: "H", x: 0 }), searchMech({ id: "T", x: 3, agility: 1, hidden: true })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_search", actor: "H", target: "T" } });
    expect(hasStatus(room.state.combatants["T"]!.statuses, HIDDEN_STATUS)).toBe(true);
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution").at(-1)!;
    const contestStep = resolution.steps.find((s) => s.op === "contest");
    expect(contestStep).toMatchObject({ op: "contest", winner: "defender", tie: false });
    expect(resolution.steps.some((s) => s.op === "status_remove")).toBe(false);
  });

  test("searching a NON-Hidden target is a legal no-op reveal (idempotent clearHiddenSteps)", () => {
    const { room, aid } = searchRoom("enc-search-noop", [15, 5]);
    for (const c of [searchMech({ id: "H", x: 0 }), searchMech({ id: "T", x: 3, agility: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    expect(hasStatus(room.state.combatants["T"]!.statuses, HIDDEN_STATUS)).toBe(false);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_search", actor: "H", target: "T" } });
    // The intent is legal (a resolution IS recorded — the ContestStep — even though nothing reveals).
    expect(hasStatus(room.state.combatants["T"]!.statuses, HIDDEN_STATUS)).toBe(false);
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution").at(-1)!;
    expect(resolution.steps.some((s) => s.op === "contest")).toBe(true);
    expect(resolution.steps.some((s) => s.op === "status_remove")).toBe(false);
  });

  test("a target with no frozen `agility` defaults to a 0 bonus (out-of-scope NPC search target)", () => {
    // T has no `agility` field at all (undefined, not zero) — systems=1 vs a high defender roll
    // with NO bonus still loses to a modest challenger roll, proving the fallback is really 0, not
    // a crash / NaN. H systems=1, d20=6 -> total 7; T (no agility), d20=5 -> total 5 (bonus 0). H wins.
    const { room, aid } = searchRoom("enc-search-no-agility", [6, 5]);
    for (const c of [searchMech({ id: "H", x: 0, systems: 1 }), searchMech({ id: "T", x: 3 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    expect(room.state.combatants["T"]!.base.agility).toBeUndefined();
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_search", actor: "H", target: "T" } });
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution").at(-1)!;
    const contestStep = resolution.steps.find((s) => s.op === "contest");
    expect(contestStep).toMatchObject({ op: "contest", defenderRoll: { bonus: 0, total: 5 }, winner: "challenger" });
  });

  test("Search FOLDS the Quick-action spend into the same batch — undo reverses contest + budget together", () => {
    const { room, aid } = searchRoom("enc-search-undo", [15, 5]);
    for (const c of [searchMech({ id: "H", x: 0 }), searchMech({ id: "T", x: 3, agility: 1, hidden: true })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "H" } });
    expect(actingBudget(room.state).actions).toBe(2);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_search", actor: "H", target: "T" } });
    expect(actingBudget(room.state).actions).toBe(1);
    expect(hasStatus(room.state.combatants["T"]!.statuses, HIDDEN_STATUS)).toBe(false);

    room.handle(aid, { type: "encounter_undo" });
    expect(actingBudget(room.state).actions).toBe(2);
    expect(hasStatus(room.state.combatants["T"]!.statuses, HIDDEN_STATUS)).toBe(true);
  });
});

// ── Grapple action ─────────────────────────────────────────────────────────────────

describe("EncounterRoom — Grapple action (grapple-action Phase 2, decisions/0054)", () => {
  const GRAPPLED = "Grappled";

  type GrappleMechArgs = { id: string; x: number; hull?: number; evasion?: number; size?: number };
  const grappleMech = (args: GrappleMechArgs): Combatant => {
    const { id, x, hull, evasion = 8, size = 1 } = args;
    return {
      id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
      base: {
        maxHp: 15, maxHeat: 6, armor: 0, evasion, edef: 8, speed: 4, size, attackBonus: 2, allegiance: "pc",
        ...(hull !== undefined ? { hull } : {}),
      },
      current: { hp: 15, heat: 0 },
      statuses: [],
    };
  };

  function grappleRoom(id: string, dice: number[]): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    return { room, aid, a };
  }

  /**
   * Bind combatants "atk"/"def" via the REAL initiation path (`request_attack { weapon:
   * "act_grapple" }`, a guaranteed-hit d20=10 vs evasion 8 → total 12) — never hand-rolled
   * state — so the mutual partner-stamp AND the `source`-as-attacker side effect (this module's
   * release-legality gate reads) are exercised exactly as `act_grapple`'s on-hit effect produces
   * them. Every test in this suite names its combatants "atk"/"def", so this is fixed, not
   * parameterized (keeps the call sites a one-liner: `seedGrapple(room, aid)`).
   */
  function seedGrapple(room: EncounterRoom, aid: string): void {
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "act_grapple", accuracy: 0 },
    });
  }

  test("initiation: a hit binds both — Grappled (partner-stamped, source = the attacker) + real Engaged", () => {
    const { room, aid } = grappleRoom("enc-grapple-bind", [10]);
    for (const c of [grappleMech({ id: "atk", x: 0 }), grappleMech({ id: "def", x: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    const atkGrapple = room.state.combatants["atk"]!.statuses.find((s) => s.name === GRAPPLED);
    const defGrapple = room.state.combatants["def"]!.statuses.find((s) => s.name === GRAPPLED);
    expect(atkGrapple).toMatchObject({ name: GRAPPLED, partner: "def", source: "atk" });
    expect(defGrapple).toMatchObject({ name: GRAPPLED, partner: "atk", source: "atk" });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Engaged")).toBe(true);
    expect(hasStatus(room.state.combatants["def"]!.statuses, "Engaged")).toBe(true);
  });

  test("gate: request_grapple_break on a non-Grappled actor is rejected before any dice", () => {
    const { room, aid, a } = grappleRoom("enc-grapple-break-gate", []);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 2 }), grappleMech({ id: "def", x: 1, hull: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // def is acting (its own turn) so the break clears the own-turn gate and reaches the Grappled check.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_break", actor: "def" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("not Grappled");
  });

  test("gate: request_grapple_break OFF-TURN is rejected — Break Grapple is a Quick action (station-1 #7)", () => {
    // The regression: BREAK GRAPPLE clicked on the defender while it was NOT activated resolved,
    // because checkBudget is inert while phase !== "acting". The own-turn gate rejects it, no dice.
    const { room, aid, a } = grappleRoom("enc-grapple-break-offturn", [10]);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 1 }), grappleMech({ id: "def", x: 1, hull: 3 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid); // def is Grappled, but nobody is activated (phase idle)
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_break", actor: "def" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("not acting");
    // The grapple is untouched — the rejected break changed nothing, and no contest die was drawn.
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(true);
  });

  test("a breaker WIN clears Grappled on BOTH parties (the ContestStep records the outcome)", () => {
    // Grapple hit (d20=10). Break: def(challenger) hull=3 d20=15 -> 18; atk(defender) hull=1 d20=5 -> 6. def wins.
    const { room, aid } = grappleRoom("enc-grapple-break-win", [10, 15, 5]);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 1 }), grappleMech({ id: "def", x: 1, hull: 3 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_break", actor: "def" } });
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(false);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, GRAPPLED)).toBe(false);
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution").at(-1)!;
    const contestStep = resolution.steps.find((s) => s.op === "contest");
    expect(contestStep).toMatchObject({ op: "contest", winner: "challenger", tie: false });
    expect(resolution.steps.filter((s) => s.op === "status_remove" && s.status === GRAPPLED)).toHaveLength(2);
  });

  test("a breaker TIE still wins (RAW: the initiator/breaker wins ties)", () => {
    // Break: def(challenger) hull=2 d20=9 -> 11; atk(defender) hull=1 d20=10 -> 11. A tie.
    const { room, aid } = grappleRoom("enc-grapple-break-tie", [10, 9, 10]);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 1 }), grappleMech({ id: "def", x: 1, hull: 2 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_break", actor: "def" } });
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(false);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, GRAPPLED)).toBe(false);
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution").at(-1)!;
    const contestStep = resolution.steps.find((s) => s.op === "contest");
    expect(contestStep).toMatchObject({ op: "contest", winner: "challenger", tie: true });
  });

  test("a breaker LOSS leaves Grappled on BOTH parties — the grapple persists (draw-and-record)", () => {
    // Break: def(challenger) hull=0 d20=3 -> 3; atk(defender) hull=5 d20=10 -> 15. atk wins.
    const { room, aid } = grappleRoom("enc-grapple-break-loss", [10, 3, 10]);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 5 }), grappleMech({ id: "def", x: 1, hull: 0 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_break", actor: "def" } });
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(true);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, GRAPPLED)).toBe(true);
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution").at(-1)!;
    const contestStep = resolution.steps.find((s) => s.op === "contest");
    expect(contestStep).toMatchObject({ op: "contest", winner: "defender" });
    expect(resolution.steps.some((s) => s.op === "status_remove")).toBe(false);
  });

  test("gate: request_grapple_release from the DEFENDER is rejected — only the attacker may release (the defender must break)", () => {
    const { room, aid, a } = grappleRoom("enc-grapple-release-gate", [10]);
    for (const c of [grappleMech({ id: "atk", x: 0 }), grappleMech({ id: "def", x: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_release", actor: "def" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("did not initiate");
    // Untouched — the rejected release changed nothing.
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(true);
  });

  test("the attacker's request_grapple_release clears both, unconditionally, with NO roll drawn", () => {
    // Dice queue holds ONLY the initiation die — if release tried to draw anything, the scripted
    // source would throw "exhausted" and fail the test (the implicit "no roll" assertion).
    const { room, aid } = grappleRoom("enc-grapple-release-ok", [10]);
    for (const c of [grappleMech({ id: "atk", x: 0 }), grappleMech({ id: "def", x: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_release", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, GRAPPLED)).toBe(false);
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(false);
  });

  test("request_grapple_release on a non-Grappled actor is an idempotent no-op (no new resolution)", () => {
    const { room, aid } = grappleRoom("enc-grapple-release-noop", []);
    for (const c of [grappleMech({ id: "atk", x: 0 }), grappleMech({ id: "def", x: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    const before = room.retainedLog().filter((e) => e.tier === "resolution").length;
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_release", actor: "atk" } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(before);
  });

  test("a forced grapple release ends ANY grapple — even from the DEFENDER, unconditionally", () => {
    const { room, aid } = grappleRoom("enc-grapple-force-release", [10]);
    for (const c of [grappleMech({ id: "atk", x: 0 }), grappleMech({ id: "def", x: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    // "def" is the DEFENDER (source !== def) — a gameplay release would be rejected; force isn't.
    room.handle(aid, { type: "encounter_intent", intent: { type: "gm_force", intent: { type: "request_grapple_release", actor: "def" } } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, GRAPPLED)).toBe(false);
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(false);
  });

  test("adjacency-break auto-clears BOTH parties via the post-move recomputer (broken adjacency ends the grapple)", () => {
    const { room, aid } = grappleRoom("enc-grapple-adjacency", [10]);
    for (const c of [grappleMech({ id: "atk", x: 0 }), grappleMech({ id: "def", x: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(true);
    // The recomputer fires on `move_token` only (a real PLAY move) — activate def's turn (grants
    // its Speed-4 move budget) then walk it to (5,0): distance 4, exactly its budget, well outside
    // adjacency (was distance 1 at (1,0)).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { grid: "square", x: 5, y: 0 } } });
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(false);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, GRAPPLED)).toBe(false);
  });

  test("Grapple-break FOLDS the Quick-action spend into the same batch — undo reverses contest + status + budget together", () => {
    const { room, aid } = grappleRoom("enc-grapple-break-undo", [10, 15, 5]);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 1 }), grappleMech({ id: "def", x: 1, hull: 3 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    expect(actingBudget(room.state).actions).toBe(2);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_break", actor: "def" } });
    expect(actingBudget(room.state).actions).toBe(1);
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(false);

    room.handle(aid, { type: "encounter_undo" });
    expect(actingBudget(room.state).actions).toBe(2);
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(true);
  });

  // ── Grapple contest — the same-Size turn-start tiebreak ────────────────────────────────

  const DOMINANCE = "Grapple Dominance";
  const IMMOBILIZED = "Immobilized";

  test("gate: request_grapple_contest on a non-Grappled actor is rejected before any dice", () => {
    const { room, aid, a } = grappleRoom("enc-grapple-contest-not-grappled", []);
    for (const c of [grappleMech({ id: "atk", x: 0 }), grappleMech({ id: "def", x: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_contest", actor: "atk" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("not Grappled");
  });

  test("gate: request_grapple_contest rejects an unequal-Size pair — a Size-derived dominant already exists, nothing to contest", () => {
    const { room, aid, a } = grappleRoom("enc-grapple-contest-unequal-size", [10]);
    for (const c of [grappleMech({ id: "atk", x: 0, size: 2 }), grappleMech({ id: "def", x: 1, size: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_contest", actor: "def" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("not the same Size");
  });

  test("gate: request_grapple_contest rejects once the actor has spent anything this turn (the decisions/0065 nothing-spent proxy)", () => {
    const { room, aid, a } = grappleRoom("enc-grapple-contest-spent", [10]);
    for (const c of [grappleMech({ id: "atk", x: 0 }), grappleMech({ id: "def", x: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    // Move ONE cell, staying adjacent to "def" at (1,0) (Chebyshev distance to (0,1) is still 1 —
    // the grapple holds), which dirties budget.move away from base.speed.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 0, y: 1 } } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, GRAPPLED)).toBe(true); // sanity: still adjacent
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_contest", actor: "atk" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("already acted");
  });

  // The contest is RAW-FREE (0 action points), so the cost-keyed turn-virgin window
  // (`action-ordering-audit` Phase 1.3) does NOT close after one — `checkGrappleContestLegality`
  // reads the resolver's `act_grapple_contest` ledger stamp explicitly instead. Before that leg
  // was added, dropping the window's `actionUses` read would have made a second contest legal.
  test("gate: a second request_grapple_contest the same turn is rejected — the explicit once-per-turn ledger read, NOT the turn-virgin window", () => {
    // Contest 1: atk(challenger) hull=3 d20=15 -> 18; def(defender) hull=1 d20=5 -> 6. atk wins.
    const { room, aid, a } = grappleRoom("enc-grapple-contest-repeat", [10, 15, 5]);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 3 }), grappleMech({ id: "def", x: 1, hull: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_contest", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, DOMINANCE)).toBe(true); // sanity: first landed
    // The contest spent nothing, so the turn-virgin window is still OPEN — the pairing that
    // proves the rejection below comes from the ledger leg and not from a still-closed window.
    const budget = room.state.activation.turn.phase === "acting" ? room.state.activation.turn.budget : undefined;
    expect(budget?.spent).toEqual({ actions: 0, move: 0 });
    expect(budget?.actionUses?.["act_grapple_contest"]).toBe(1);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_contest", actor: "atk" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("already contested this grapple this turn");
  });

  test("the defender (non-initiator of the bind) may dispatch the contest too, not just the attacker", () => {
    // "def" is the bind's DEFENDER (seedGrapple's source is "atk") — a request_grapple_release
    // from def would be rejected (attacker-only), but the contest carries no such restriction.
    // def(challenger) hull=1 d20=15 -> 16; atk(defender) hull=1 d20=5 -> 6. def wins.
    const { room, aid } = grappleRoom("enc-grapple-contest-defender-initiates", [10, 15, 5]);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 1 }), grappleMech({ id: "def", x: 1, hull: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_contest", actor: "def" } });
    const marker = room.state.combatants["def"]!.statuses.find((s) => s.name === DOMINANCE);
    expect(marker).toMatchObject({ name: DOMINANCE, partner: "atk" });
  });

  test('a tie goes to the initiator/dispatcher — the "0053" initiator-wins-ties convention', () => {
    // def dispatches; def(challenger) hull=2 d20=9 -> 11; atk(defender) hull=1 d20=10 -> 11. A tie.
    const { room, aid } = grappleRoom("enc-grapple-contest-tie", [10, 9, 10]);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 1 }), grappleMech({ id: "def", x: 1, hull: 2 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_contest", actor: "def" } });
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution").at(-1)!;
    const contestStep = resolution.steps.find((s) => s.op === "contest");
    expect(contestStep).toMatchObject({ op: "contest", winner: "challenger", tie: true });
    expect(hasStatus(room.state.combatants["def"]!.statuses, DOMINANCE)).toBe(true);
  });

  test("dominance persists across turn end AND round end — until_removed, not cleared by end_turn/end_round", () => {
    const { room, aid } = grappleRoom("enc-grapple-contest-persist", [10, 15, 5]);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 3 }), grappleMech({ id: "def", x: 1, hull: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_contest", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, DOMINANCE)).toBe(true);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    // end_round requires every able unit to have acted this round — activate + end def's turn too.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, DOMINANCE)).toBe(true);
  });

  test("the flip: a repeat contest re-stamps Dominance on the new winner — the loser gains Immobilized (partner-stamped), the prior loser's clears", () => {
    // Contest 1 (atk's turn): atk(challenger) hull=3 d20=15 -> 18; def(defender) hull=1 d20=5 -> 6.
    // atk wins -> def Immobilized(partner:atk).
    // Contest 2 (def's turn): def(challenger) hull=1 d20=20 -> 21; atk(defender) hull=3 d20=1 -> 4.
    // def wins -> atk Immobilized(partner:def), def's own clears.
    const { room, aid } = grappleRoom("enc-grapple-contest-flip", [10, 15, 5, 20, 1]);
    for (const c of [grappleMech({ id: "atk", x: 0, hull: 3 }), grappleMech({ id: "def", x: 1, hull: 1 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    seedGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_contest", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, DOMINANCE)).toBe(true);
    const defImmob1 = room.state.combatants["def"]!.statuses.find((s) => s.name === IMMOBILIZED);
    expect(defImmob1?.partner).toBe("atk");
    expect(hasStatus(room.state.combatants["atk"]!.statuses, IMMOBILIZED)).toBe(false);

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_grapple_contest", actor: "def" } });

    expect(hasStatus(room.state.combatants["def"]!.statuses, DOMINANCE)).toBe(true);
    expect(hasStatus(room.state.combatants["atk"]!.statuses, DOMINANCE)).toBe(false);
    const atkImmob2 = room.state.combatants["atk"]!.statuses.find((s) => s.name === IMMOBILIZED);
    expect(atkImmob2?.partner).toBe("def");
    expect(hasStatus(room.state.combatants["def"]!.statuses, IMMOBILIZED)).toBe(false);
  });
});

// ── Grapple drag ──────────────────────────────────────────────────────────────────────────

describe("EncounterRoom — Grapple drag (grapple-drag-movement Phase 3)", () => {
  const GRAPPLED = "Grappled";

  type DragMechArgs = { id: string; x: number; y?: number; size?: number; kind?: Combatant["kind"] };
  const dragMech = (args: DragMechArgs): Combatant => {
    const { id, x, y = 0, size = 1, kind = "mech" } = args;
    return {
      id, kind, name: id, pos: { grid: "square", x, y },
      base: {
        maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 10, size, attackBonus: 2,
        // Only mech/npc are ever passed as `kind` here.
        allegiance: kind === "mech" || kind === "pilot" ? "pc" : "npc",
      },
      current: { hp: 15, heat: 0 },
      statuses: [],
    };
  };

  function dragRoom(id: string, dice: number[]): { room: EncounterRoom; aid: string } {
    const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    return { room, aid };
  }

  /**
   * Bind atk/def via the REAL initiation path (`act_grapple`, d20=10 vs evasion 8 ->
   * total 12, guaranteed hit) — same discipline as the "Grapple action" suite's
   * `seedGrapple`: never hand-rolled Grappled state, so the on-hit dominance/Immobilized
   * stamp is exercised exactly as it fires in play.
   */
  function seedDragGrapple(room: EncounterRoom, aid: string): void {
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "act_grapple", accuracy: 0 },
    });
  }

  /**
   * atk (mech, Size 2, dominant by raw Size) at (0,0); def (npc, Size 1) at (2,0) —
   * footprint-adjacent. **Genuinely hostile kinds** (mech vs npc, `sideOf` differs) —
   * deliberately, so the geometric `engagementRecomputer` sweep agrees with the
   * grapple bind's own directly-stamped `Engaged` both before AND after the drag
   * (adjacency holds throughout): same-KIND fixtures elsewhere in this file don't
   * care, but this suite pins an exact undo-entry count, and a same-side pair would
   * spuriously flip `Engaged` post-move (the recompute sees no hostile) and add a
   * THIRD log entry that has nothing to do with the drag.
   */
  function seedDragArena(room: EncounterRoom, aid: string): void {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: dragMech({ id: "atk", x: 0, y: 0, size: 2, kind: "mech" }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: dragMech({ id: "def", x: 2, y: 0, size: 1, kind: "npc" }) } });
  }

  test("the dominant party's move drags its bound partner — mirrored displacement, adjacency held", () => {
    const { room, aid } = dragRoom("enc-drag-basic", [10]);
    seedDragArena(room, aid);
    seedDragGrapple(room, aid);
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(true);

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 5, y: 0 } } });

    expect(room.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 5, y: 0 });
    // def mirrors atk's (+5,0) displacement exactly, (2,0)->(7,0). atk passed over def, and
    // its own new footprint ((5,0)/(6,0)) is traversable for the partner it carries, so it no
    // longer clamps def's walk at (4,0) (grapple-move-feel Defect 3, RAW p.69 "mirroring").
    expect(room.state.combatants["def"]!.pos).toEqual({ grid: "square", x: 7, y: 0 });
    // Adjacency held through the drag — the grapple is still live.
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED)).toBe(true);
  });

  test("undo is ONE atomic unit — the move_token AND the drag's own apply_resolved follow-up reverse together (outcome batching, decisions/0100)", () => {
    const { room, aid } = dragRoom("enc-drag-undo", [10]);
    seedDragArena(room, aid);
    seedDragGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 5, y: 0 } } });
    expect(room.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 5, y: 0 });
    expect(room.state.combatants["def"]!.pos).toEqual({ grid: "square", x: 7, y: 0 });

    // ONE undo reverses the WHOLE outcome atomically — the move_token AND the drag's own
    // eager-logged apply_resolved follow-up (kind `spatial_drag`) collapse into a single
    // composite undo unit, so both combatants restore to their pre-move cells in one call.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
    expect(room.state.combatants["def"]!.pos).toEqual({ grid: "square", x: 2, y: 0 });
  });

  test("a non-dominant mover's move drags nobody — def moving under its own (barred) volition never mirrors atk", () => {
    // Same-KIND (both "mech") fixture here — deliberately, so def can activate on the
    // PC side's own turn without tripping the side-phase-order gate seedDragArena's
    // hostile mech/npc pairing would. That's irrelevant to what this test pins: def is
    // the SMALLER/non-dominant party — Immobilized — so its own move_token is
    // hard-rejected regardless of the drag.
    const { room, aid } = dragRoom("enc-drag-nondominant", [10]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: dragMech({ id: "atk", x: 0, y: 0, size: 2 }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: dragMech({ id: "def", x: 2, y: 0, size: 1 }) } });
    seedDragGrapple(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    const before = room.state.combatants["atk"]!.pos;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { grid: "square", x: 2, y: 5 } } });
    // def's own move is barred by its (grapple-caused) Immobilized — neither combatant moved.
    expect(room.state.combatants["def"]!.pos).toEqual({ grid: "square", x: 2, y: 0 });
    expect(room.state.combatants["atk"]!.pos).toEqual(before);
  });
});

// ── A3: heat & structure tables through the room ─────────────────────────────────

describe("EncounterRoom — A3 structure-damage cascade", () => {
  /** A structure-track mech (4/4) overridable. */
  function a3mech(id: string, name: string, maxHp = 12): Combatant {
    return {
      id,
      kind: "mech",
      name,
      base: {
        maxHp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
        saveTarget: 11, attackBonus: 0, maxStructure: 4, maxStress: 4, allegiance: "pc",
      },
      current: { hp: maxHp, heat: 0, structure: 4, stress: 4 },
      statuses: [],
    };
  }

  function a3room(dice: number[]): { room: EncounterRoom; aid: string } {
    const room = new EncounterRoom({ encounterId: "enc-a3", initial: emptyEncounter("enc-a3", "enc-a3"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [a3mech("atk", "Attacker"), a3mech("def", "Defender")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    return { room, aid };
  }

  test("an attack reducing a mech to 0 HP rolls the Structure table, decrements structure, resets HP", () => {
    // Set def to 1 HP. d20=15 hit; fallback 1d6=4 → 0 HP; structure check 1d6=6 → Glancing
    // Blow (survive). def: take 1 structure (4→3), Impaired, HP reset to full (12), excess 3 → 9.
    const { room, aid } = a3room([15, 4, /*struct*/ 6]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aid, combatantId: "def", hp: 1 } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });

    const def = room.state.combatants["def"]!;
    expect(def.current.structure).toBe(3);
    expect(def.current.hp).toBe(9); // reset to 12, then excess 3 taken.
    expect(def.statuses.some((s) => s.name === "Impaired")).toBe(true);
    // The resolution recorded a table_check witness.
    const res = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(res.some((e) => e.steps.some((s) => s.op === "table_check"))).toBe(true);
  });

  test("the structure cascade is undoable (HP, structure, status all restored)", () => {
    const { room, aid } = a3room([15, 4, 6]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aid, combatantId: "def", hp: 1 } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    room.handle(aid, { type: "encounter_undo" });

    const def = room.state.combatants["def"]!;
    expect(def.current.hp).toBe(1);
    expect(def.current.structure).toBe(4);
    expect(def.statuses.some((s) => s.name === "Impaired")).toBe(false);
  });

  test("a fatal structure check (1 STRUCTURE, rolls a 1) destroys the mech", () => {
    const room = new EncounterRoom({ encounterId: "enc-a3d", initial: emptyEncounter("enc-a3d", "enc-a3d"), dice: scriptedDiceSource([15, 4, /*struct*/ 1]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const lowStruct: Combatant = { ...a3mech("def", "Defender"), base: { ...a3mech("def", "Defender").base, maxStructure: 1 }, current: { hp: 12, heat: 0, structure: 1, stress: 4 } };
    for (const c of [a3mech("atk", "Attacker"), lowStruct]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aid, combatantId: "def", hp: 1 } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    expect(room.state.combatants["def"]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
  });
});

// ── Wreck conversion on destruction ───────────────────────────────────────────────

describe("EncounterRoom — mech-destruction Phase 2: wreck conversion (decisions/0057's consumer contract)", () => {
  /** A structure-1 mech (destroys in a single hit, mirroring the A3 suite's `lowStruct`). */
  function lowStructMech(id: string, name: string): Combatant {
    return {
      id, kind: "mech", name,
      base: {
        maxHp: 12, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
        saveTarget: 11, attackBonus: 0, maxStructure: 1, maxStress: 4, allegiance: "pc",
      },
      current: { hp: 1, heat: 0, structure: 1, stress: 4 },
      statuses: [],
    };
  }

  /**
   * A structure-1 NPC carrying the Biological status — a corpse, not a mech wreck.
   * `destructionOutcome: "corpse"` mirrors `spawnNpc`'s `role`-derived stamp; the status alone
   * does NOT drive `destroyedConversionKind`'s wreck/corpse dispatch, only its
   * tech-immunity/display jobs.
   */
  function lowStructBiologicalNpc(id: string, name: string): Combatant {
    return {
      id, kind: "npc", name,
      base: {
        maxHp: 12, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
        saveTarget: 11, attackBonus: 0, maxStructure: 1, maxStress: undefined,
        destructionOutcome: "corpse", allegiance: "npc",
      },
      current: { hp: 1, heat: 0, structure: 1 },
      statuses: [{ name: "Biological", expiry: { kind: "until_removed" } }],
    };
  }

  /** Attacker + a placed victim (defender), one hit away from a guaranteed 1-Structure destroy. */
  function wreckRoom(encounterId: string, victim: Combatant): { room: EncounterRoom; aid: string } {
    const room = new EncounterRoom({ encounterId, initial: emptyEncounter(encounterId, encounterId, "2d-hex"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [mech({ id: "atk", name: "Attacker" }), victim]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: victim.id, to: { q: 1, r: 0, s: -1 } } });
    return { room, aid };
  }

  test("an attack that destroys a placed mech auto-spawns a monolithic wreck at its footprint and unplaces the dead mech", () => {
    const { room, aid } = wreckRoom("enc-wreck-1", lowStructMech("def", "Defender"));
    const priorPos = room.state.combatants["def"]!.pos;
    expect(priorPos).not.toBeNull(); // placed, per the fixture above.

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });

    const def = room.state.combatants["def"]!;
    expect(def.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    // Unplaced, never kind-flipped — it survives in state.order/the UNITS rail as the marker.
    expect(def.pos).toBeNull();
    expect(room.state.order).toContain("def");

    const wreck = room.state.combatants["def:wreck"];
    expect(wreck).toBeDefined();
    expect(wreck!.kind).toBe("object"); // never kind-flipped from "mech".
    expect(wreck!.pos).toEqual(priorPos); // spawned at the dead mech's former footprint.
    expect(wreck!.objectGroupId).toBeUndefined(); // ONE monolithic object, not sections.
    // RAW object defaults at the dead mech's SIZE 1 (Core p.87).
    expect(wreck!.base.maxHp).toBe(10);
    expect(wreck!.base.evasion).toBe(5);
    expect(wreck!.base.armor).toBe(0);
    // Hard cover, passable (blocksMovement false), moveCost 2, no blocksSight.
    expect(wreck!.base.objectProfile).toEqual({ cover: "hard", blocksMovement: false, moveCost: 2 });
  });

  test("undo (a single call) restores the dead mech's pos, removes the wreck, AND clears Destroyed — the whole outcome is ONE composite unit (outcome batching, decisions/0100)", () => {
    const { room, aid } = wreckRoom("enc-wreck-undo", lowStructMech("def", "Defender"));
    const priorPos = room.state.combatants["def"]!.pos;

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    expect(room.state.combatants["def:wreck"]).toBeDefined();
    expect(room.state.combatants["def"]!.pos).toBeNull();

    room.handle(aid, { type: "encounter_undo" });

    expect(room.state.combatants["def:wreck"]).toBeUndefined();
    expect(room.state.combatants["def"]!.pos).toEqual(priorPos);
    // ONE undo reverses the WHOLE outcome atomically — the attack resolution (its own Destroyed
    // marker) AND the eager wreck-conversion follow-up collapse into a single composite undo
    // unit, so Destroyed must be clear after just this one undo.
    expect(room.state.combatants["def"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
  });

  test("a destroyed BIOLOGICAL NPC gets no wreck — a corpse, not a mech wreck (D4)", () => {
    const { room, aid } = wreckRoom("enc-wreck-bio", lowStructBiologicalNpc("monster", "Monster"));
    const priorPos = room.state.combatants["monster"]!.pos;

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "monster" }, accuracy: 0 } });

    const monster = room.state.combatants["monster"]!;
    expect(monster.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    // Never converted: no unplace, no wreck — the whole conversion is skipped for a Biological carrier.
    expect(monster.pos).toEqual(priorPos);
    expect(room.state.combatants["monster:wreck"]).toBeUndefined();
  });

  test("a reactor meltdown vaporizes the mech — UNPLACED with NO wreck (the D6 amendment: nothing remains, its cell actually opens), undo restores placement atomically", () => {
    const room = new EncounterRoom({ encounterId: "enc-wreck-melt", initial: emptyEncounter("enc-wreck-melt", "enc-wreck-melt", "2d-hex"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = mech({ id: "M", name: "Melter", maxHp: 20 });
    m.base.maxStructure = 4; m.base.maxStress = 4;
    m.current.structure = 4; m.current.stress = 4;
    m.current.resources = { [MELTDOWN_RESOURCE]: 1 }; // ticks to 0 on activation, blasts at end_turn.
    const walker = mech({ id: "W", name: "Walker", maxHp: 10 });
    for (const c of [m, walker]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "M", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "W", to: { q: 5, r: 0, s: -5 } } }); // outside BURST 2 — unharmed.
    const meltPos = room.state.combatants["M"]!.pos;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });

    const melter = room.state.combatants["M"]!;
    expect(melter.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(melter.statuses.some((s) => s.name === "Vaporized")).toBe(true);
    // Unplaced WITHOUT a wreck — the token leaves the board...
    expect(melter.pos).toBeNull();
    expect(room.state.combatants["M:wreck"]).toBeUndefined();
    expect(Object.keys(room.state.combatants).sort()).toEqual(["M", "W"]); // nothing new spawned.
    // ...but it survives in the rail with both markers (breadcrumbs intact).
    expect(room.state.order).toContain("M");
    // Its cell ACTUALLY OPENS: another token can be placed where the melter stood.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "W", to: { q: 0, r: 0, s: 0 } } });
    expect(room.state.combatants["W"]!.pos).toEqual(meltPos);

    // Undo the occupancy probe (its own separate top-level command), then undo the WHOLE
    // end_turn hook chain in ONE call — outcome batching collapses the meltdown tick +
    // detonation + wreck_unplace conversion follow-up into a single composite undo unit, so this
    // second undo reverses placement AND the blast's own Destroyed/Vaporized markers together.
    room.handle(aid, { type: "encounter_undo" }); // the place_token probe
    room.handle(aid, { type: "encounter_undo" }); // the WHOLE end_turn hook-chain composite
    expect(room.state.combatants["M"]!.pos).toEqual(meltPos);
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Vaporized")).toBe(false);
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
  });

  // ── The destroy-capable hand-chains beyond the intent path ───────────────────────
  // Conversion can't hang off `resolveIntentAfterReveal`'s destroyedSomething gate alone: a mech
  // killed by a burn tick, a dangerous-terrain check, or a meltdown blast's bystander cascade
  // would stay placed with Destroyed and never convert. Every destroy-capable hand-chain chains
  // the same conversion sweep (see stepsLandDestroy's audit).

  test("a mech that DIES TO BURN at end of turn converts: wreck spawned, dead token unplaced — and one undo reverses the conversion atomically", () => {
    // B: placed, structure 1, hp 5, marked burn 6. End its turn -> burn tick: ENGINEERING
    // save d20=1 (+0 save) vs DC 10 FAILS -> 6 burn damage cascades: hp 5->0, structure
    // 1->0 -> destroyed (the 1-structure streamlining, no table roll — one die total).
    const room = new EncounterRoom({ encounterId: "enc-wreck-burn", initial: emptyEncounter("enc-wreck-burn", "enc-wreck-burn", "2d-hex"), dice: scriptedDiceSource([1]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const b = mech({ id: "B", name: "Burner", maxHp: 5 });
    b.base.maxStructure = 1; b.base.maxStress = 4;
    // No HASE axis on this fixture → `saveBonusFor`'s `+0` floor (`:1090`), so the scripted
    // d20 governs the ENGINEERING save outright (vs DC 10).
    b.current.structure = 1; b.current.stress = 4;
    b.current.burn = 6;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: b } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "B", to: { q: 2, r: 0, s: -2 } } });
    const priorPos = room.state.combatants["B"]!.pos;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "B" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "B" } });

    const burner = room.state.combatants["B"]!;
    expect(burner.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(burner.statuses.some((s) => s.name === "Vaporized")).toBe(false);
    expect(burner.pos).toBeNull(); // unplaced by the conversion
    expect(room.state.order).toContain("B"); // still in the rail
    const wreck = room.state.combatants["B:wreck"];
    expect(wreck).toBeDefined();
    expect(wreck!.kind).toBe("object");
    expect(wreck!.pos).toEqual(priorPos);

    // Undo (one call) reverses the WHOLE end_turn hook chain atomically via outcome batching:
    // pos back, wreck gone, AND the burn tick's own Destroyed marker cleared too — all one
    // composite unit.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["B:wreck"]).toBeUndefined();
    expect(room.state.combatants["B"]!.pos).toEqual(priorPos);
    expect(room.state.combatants["B"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
  });

  test("a meltdown blast that kills a BYSTANDER converts the bystander: it leaves a wreck; the melting mech leaves none", () => {
    // M melts down (countdown 1 -> ticks to 0 on activation -> blast at end_turn). T sits
    // in BURST 2, fragile (hp 10, structure 1). Dice: T's AGI save d20=1 (fail), 4d6 =
    // 3,3,3,3 = 12 full damage -> cascade: hp 10->0, structure 1->0 -> destroyed
    // (1-structure streamlining, no further dice).
    const room = new EncounterRoom({ encounterId: "enc-wreck-bystander", initial: emptyEncounter("enc-wreck-bystander", "enc-wreck-bystander", "2d-hex"), dice: scriptedDiceSource([1, 3, 3, 3, 3]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = mech({ id: "M", name: "Melter", maxHp: 20 });
    m.base.maxStructure = 4; m.base.maxStress = 4;
    m.current.structure = 4; m.current.stress = 4;
    m.current.resources = { [MELTDOWN_RESOURCE]: 1 };
    const t = mech({ id: "T", name: "Bystander", maxHp: 10 });
    t.base.maxStructure = 1; t.base.maxStress = 4;
    t.current.structure = 1; t.current.stress = 4;
    // No HASE axis on this fixture → `saveBonusFor`'s `+0` floor (`:1090`), so the scripted
    // d20 governs the AGILITY save outright (vs DC 10).
    for (const c of [m, t]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "M", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "T", to: { q: 2, r: 0, s: -2 } } });
    const tPos = room.state.combatants["T"]!.pos;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });

    // The melting mech: Destroyed + Vaporized, unplaced WITHOUT a wreck.
    const melter = room.state.combatants["M"]!;
    expect(melter.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(melter.statuses.some((s) => s.name === "Vaporized")).toBe(true);
    expect(melter.pos).toBeNull();
    expect(room.state.combatants["M:wreck"]).toBeUndefined();

    // The bystander: an ORDINARY destroy (no Vaporized) — RAW p.81 annihilates only the
    // melting mech, so the bystander converts: unplaced + a wreck at its footprint.
    const bystander = room.state.combatants["T"]!;
    expect(bystander.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(bystander.statuses.some((s) => s.name === "Vaporized")).toBe(false);
    expect(bystander.pos).toBeNull();
    const wreck = room.state.combatants["T:wreck"];
    expect(wreck).toBeDefined();
    expect(wreck!.kind).toBe("object");
    expect(wreck!.pos).toEqual(tPos);

    // Undo (one call) reverses the WHOLE conversion batch atomically — the bystander's
    // unplace+wreck AND the melter's unplace ride the same sweep, so both restore together.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["T:wreck"]).toBeUndefined();
    expect(room.state.combatants["T"]!.pos).toEqual(tPos);
    expect(room.state.combatants["M"]!.pos).not.toBeNull();
  });

  test("a mech that dies to DANGEROUS TERRAIN converts (the shared tickDangerousTerrain chain, post-move trigger)", () => {
    // D: structure 1, hp 1, armor 0, deployed on a SAFE cell (the applyMove hook fires on
    // every resolved move_token, deploys included — deploying straight onto the hazard
    // would consume the round's one check at deploy time). Activate D, then PLAY-move it
    // onto the adjacent dangerous cell: the post-move tickDangerousTerrain fires -> the
    // ENGINEERING check d20=1 (+0) vs DC 10 FAILS -> 5 kinetic - 0 armor -> cascade:
    // hp 1->0, structure 1->0 -> destroyed (1-structure streamlining). Dice: [1] only.
    const room = new EncounterRoom({ encounterId: "enc-wreck-hazard", initial: emptyEncounter("enc-wreck-hazard", "enc-wreck-hazard", "2d-hex"), dice: scriptedDiceSource([1]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const d = mech({ id: "D", name: "Wader", maxHp: 12 });
    d.base.maxStructure = 1; d.base.maxStress = 4;
    // the scripted d20 governs the ENGINEERING check outright (vs DC 10).
    d.current.structure = 1; d.current.stress = 4;
    d.current.hp = 1;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: d } });
    const hazardCell = { grid: "hex", q: 3, r: 0, s: -3 } as const;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: aid, cell: hazardCell, terrain: customTerrainCell({ dangerous: true }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "D", to: { q: 4, r: 0, s: -4 } } }); // deploy, safe
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "D" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "D", to: hazardCell } }); // PLAY move onto the hazard

    const wader = room.state.combatants["D"]!;
    expect(wader.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(wader.pos).toBeNull(); // unplaced by the conversion
    const wreck = room.state.combatants["D:wreck"];
    expect(wreck).toBeDefined();
    expect(wreck!.pos).toEqual({ grid: "hex", q: 3, r: 0, s: -3 }); // the wreck stands on the hazard cell it died on
  });
});

// ── Mine arm / trigger / detonation ───────────────────────────────────────────────

describe("EncounterRoom — drones-and-mines Phase 2: mine arm + trigger + detonation", () => {
  test("a GM-setup mine (no deployedBy) arms IMMEDIATELY at spawn (D5 edge)", () => {
    const room = new EncounterRoom({ encounterId: "enc-mine-immediate", initial: emptyEncounter("enc-mine-immediate", "e", "2d-hex"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 10, damageType: "kinetic" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    expect(room.state.combatants["mine1"]!.mineProfile!.armed).toBe(true);
  });

  test("a DEPLOYED mine stays unarmed until the deployer's own turn ends", () => {
    const room = new EncounterRoom({ encounterId: "enc-mine-arm", initial: emptyEncounter("enc-mine-arm", "e", "2d-hex"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const deployer = mech({ id: "deployer", name: "Deployer" });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: deployer } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "deployer", to: { q: 0, r: 0, s: 0 } } });
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 10, damageType: "kinetic", deployedBy: "deployer" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    expect(room.state.combatants["mine1"]!.mineProfile!.armed).toBe(false);

    // Some OTHER combatant's turn ending does NOT arm it.
    const bystander = mech({ id: "bystander", name: "Bystander" });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: bystander } });
    takeTurn(room, aid, "bystander");
    expect(room.state.combatants["mine1"]!.mineProfile!.armed).toBe(false);

    // The DEPLOYER's own turn ending arms it.
    takeTurn(room, aid, "deployer");
    expect(room.state.combatants["mine1"]!.mineProfile!.armed).toBe(true);
  });

  test("a mover stepping newly-adjacent detonates the mine (removes it, damages the mover); undo round-trips the WHOLE detonation", () => {
    const room = new EncounterRoom({ encounterId: "enc-mine-trigger", initial: emptyEncounter("enc-mine-trigger", "e", "2d-hex"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 6, damageType: "kinetic" })); // auto-hit, arms immediately (no deployedBy)
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mine1", to: { q: 0, r: 0, s: 0 } } });

    const mover = mech({ id: "mover", name: "Mover", maxHp: 10 });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mover } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mover", to: { q: 5, r: 0, s: -5 } } }); // deploy, far away
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "mover" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mover", to: { q: 1, r: 0, s: -1 } } }); // newly adjacent to (0,0,0)

    expect(room.state.combatants["mine1"]).toBeUndefined(); // detonated → removed
    expect(room.state.combatants["mover"]!.current.hp).toBe(4); // 10 - 6 auto-hit kinetic, 0 armor

    // ONE undo reverses the whole detonation: the mine reappears, the mover's HP restores.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["mine1"]).toBeDefined();
    expect(room.state.combatants["mine1"]!.concealed).toBe(true); // reveal also un-does
    expect(room.state.combatants["mover"]!.current.hp).toBe(10);
  });

  test("a mover already adjacent that moves within adjacency does NOT re-trigger", () => {
    const room = new EncounterRoom({ encounterId: "enc-mine-no-retrigger", initial: emptyEncounter("enc-mine-no-retrigger", "e", "2d-hex"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 6, damageType: "kinetic" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mine1", to: { q: 0, r: 0, s: 0 } } });

    const mover = mech({ id: "mover", name: "Mover", maxHp: 10 });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mover } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mover", to: { q: 1, r: 0, s: -1 } } }); // deploy ADJACENT — triggers once
    expect(room.state.combatants["mine1"]).toBeUndefined();

    // A second mine, armed, placed after the first detonated — the mover moving from one
    // adjacent cell to ANOTHER adjacent cell must not re-trigger it.
    const m2 = unwrap(spawnMine({ combatantId: "mine2", name: "Mine2", burstRadius: 1, damage: 6, damageType: "kinetic" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m2 } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mine2", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "mover" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mover", to: { q: 0, r: 1, s: -1 } } }); // still adjacent to (0,0,0)

    expect(room.state.combatants["mine2"]).toBeDefined(); // NOT triggered — stays armed and placed.
    expect(room.state.combatants["mover"]!.current.hp).toBe(4); // unchanged since the first hit.
  });

  test("D5 friendly fire: an adjacent ALLY in the burst takes damage too — no same-side exemption", () => {
    const room = new EncounterRoom({ encounterId: "enc-mine-friendly-fire", initial: emptyEncounter("enc-mine-friendly-fire", "e", "2d-hex"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // A deployer whose OWN turn-end arms the mine (deliberately NOT armed at spawn — so
    // the ally below can move in safely BEFORE the mine goes live, isolating "does the
    // triggering mover's detonation also catch an already-adjacent ally" from "does
    // placing near an armed mine itself trigger it," a separate, already-covered case).
    const deployer = mech({ id: "deployer", name: "Deployer" });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: deployer } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "deployer", to: { q: -5, r: 0, s: 5 } } }); // far away, irrelevant to the blast

    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic", deployedBy: "deployer" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mine1", to: { q: 0, r: 0, s: 0 } } });
    expect(room.state.combatants["mine1"]!.mineProfile!.armed).toBe(false);

    // An ALLY (PC-side, via a pilot-owned mech) moves adjacent while the mine is still
    // unarmed — safe.
    const ally = { ...mech({ id: "ally", name: "Ally", maxHp: 10 }), controllerSlotId: "slot-1" };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: ally } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "ally", to: { q: 1, r: 0, s: -1 } } });
    expect(room.state.combatants["mine1"]).toBeDefined(); // not triggered — unarmed.

    // The deployer ends its turn — the mine arms.
    takeTurn(room, aid, "deployer");
    expect(room.state.combatants["mine1"]!.mineProfile!.armed).toBe(true);
    expect(room.state.combatants["ally"]!.current.hp).toBe(10); // arming itself never triggers.

    // The mover (also PC-side) triggers the now-armed mine by entering a DIFFERENT
    // adjacent cell — the burst catches BOTH the mover and the already-adjacent ally.
    const mover = { ...mech({ id: "mover", name: "Mover", maxHp: 10 }), controllerSlotId: "slot-1" };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mover } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mover", to: { q: 4, r: 0, s: -4 } } }); // deploy — distance 4 from (0,1,-1), within Speed 4
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "mover" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mover", to: { q: 0, r: 1, s: -1 } } });

    expect(room.state.combatants["mine1"]).toBeUndefined();
    expect(room.state.combatants["mover"]!.current.hp).toBe(5); // 10 - 5, the triggering mover
    expect(room.state.combatants["ally"]!.current.hp).toBe(5); // 10 - 5, the ADJACENT ALLY — friendly fire, no exemption.
  });

  test("a mine detonation that kills a bystander converts it (destruction-consequence chain)", () => {
    const room = new EncounterRoom({ encounterId: "enc-mine-kill", initial: emptyEncounter("enc-mine-kill", "e", "2d-hex"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 20, damageType: "kinetic" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "mine1", to: { q: 0, r: 0, s: 0 } } });

    const fragile = mech({ id: "fragile", name: "Fragile", maxHp: 5 });
    fragile.base.maxStructure = 1; fragile.base.maxStress = 4;
    fragile.current.structure = 1; fragile.current.stress = 4;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: fragile } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "fragile", to: { q: 5, r: 0, s: -5 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "fragile" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "fragile", to: { q: 1, r: 0, s: -1 } } });

    const dead = room.state.combatants["fragile"]!;
    expect(dead.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(dead.pos).toBeNull(); // unplaced by the conversion sweep
    expect(room.state.combatants["fragile:wreck"]).toBeDefined();
  });
});

// ── Economy-gated deploy + detection + disarm ─────────────────────────────────────

describe("EncounterRoom — drones-and-mines Phase 3: deploy + detect + disarm", () => {
  const ORIGIN = { q: 0, r: 0, s: 0 } as const;
  const ADJ_1 = { q: 1, r: 0, s: -1 } as const;
  const ADJ_2 = { q: 0, r: 1, s: -1 } as const;
  const ADJ_3 = { q: -1, r: 1, s: 0 } as const;
  const ADJ_MINE_NEIGHBOR = { q: 1, r: -1, s: 0 } as const; // adjacent to ORIGIN AND to MINE_NEIGHBOR_CELL below
  const MINE_NEIGHBOR_CELL = { q: 0, r: -1, s: 1 } as const; // adjacent to ORIGIN, distance 1 from ADJ_MINE_NEIGHBOR
  const FAR = { q: 5, r: 0, s: -5 } as const;

  /** A mech placed at `at` via a fresh room, ready to `activate_unit` and act. */
  function deployerRoom(dice: readonly number[] = []) {
    const room = new EncounterRoom({ encounterId: `enc-deploy-${Math.random()}`, initial: emptyEncounter("e", "e", "2d-hex"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const deployer = { ...mech({ id: "deployer", name: "Deployer" }), controllerSlotId: "slot-1" };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: deployer } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "deployer", to: ORIGIN } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "deployer" } });
    return { room, aid, a };
  }

  test("deploy_drone costs a Quick action and wires BOTH ownership fields off the deploying combatant", () => {
    const { room, aid } = deployerRoom();
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_drone", actor: "deployer", mintedId: "d1", name: "Scout", at: { grid: "hex", ...ADJ_1 } },
    });
    const drone = room.state.combatants["d1"];
    expect(drone).toBeDefined();
    expect(drone!.kind).toBe("drone");
    expect(drone!.controllerSlotId).toBe("slot-1"); // derived from the deployer's OWN controllerSlotId
    expect(drone!.pos).toEqual({ grid: "hex", ...ADJ_1 });
    expect(actingBudget(room.state).actions).toBe(1); // 2 - 1 (Quick)
  });

  test("deploy_drone rejects a mintedId already on the board — the id is minted, never read as an acting combatant", () => {
    const { room, aid } = deployerRoom();
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_drone", actor: "deployer", mintedId: "deployer", name: "Scout", at: { grid: "hex", ...ADJ_1 } },
    });
    expect(room.state.combatants["deployer"]!.kind).toBe("mech");
    expect(Object.keys(room.state.combatants)).toEqual(["deployer"]);
    expect(actingBudget(room.state).actions).toBe(2); // rejected before any spend
  });

  test("invariant #5 — reassigning the DEPLOYER's controller AFTER deploy does NOT cascade to the already-deployed drone (a deliberate snapshot, not a live reference)", () => {
    const { room, aid } = deployerRoom();
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_drone", actor: "deployer", mintedId: "d1", name: "Scout", at: { grid: "hex", ...ADJ_1 } },
    });
    // Positive witness first: the drone snapshot the deployer's controller at deploy time.
    expect(room.state.combatants["d1"]!.controllerSlotId).toBe("slot-1");
    expect(room.state.combatants["deployer"]!.controllerSlotId).toBe("slot-1");

    // The GM re-homes the DEPLOYER (not the drone) to a different slot.
    room.handle(aid, {
      type: "encounter_command",
      seq: 1,
      command: { type: "set_controller", actorId: aid, combatantId: "deployer", controllerSlotId: "slot-2" },
    });
    expect(room.state.combatants["deployer"]!.controllerSlotId).toBe("slot-2"); // the reassignment itself landed

    // The already-deployed drone is UNCHANGED — no cascade. A GM who wants the drone
    // moved too must issue a SECOND `set_controller`, targeting the drone directly.
    expect(room.state.combatants["d1"]!.controllerSlotId).toBe("slot-1");
  });

  test("deploy_mine stamps BOTH mineProfile.deployedBy (arm-timing) AND controllerSlotId (owner/visibility) from the deploying combatant", () => {
    const { room, aid } = deployerRoom();
    room.handle(aid, {
      type: "encounter_intent",
      intent: {
        type: "request_deploy_mine", actor: "deployer", mintedId: "m1", name: "Claymore",
        at: { grid: "hex", ...ADJ_1 }, burstRadius: 1, damage: 5, damageType: "kinetic",
      },
    });
    const m = room.state.combatants["m1"];
    expect(m).toBeDefined();
    expect(m!.mineProfile!.deployedBy).toBe("deployer");
    expect(m!.controllerSlotId).toBe("slot-1");
    expect(m!.concealed).toBe(true);
    expect(m!.mineProfile!.armed).toBe(false); // a real deployer's turn is in progress — arms at turn-end, not immediately
    expect(actingBudget(room.state).actions).toBe(1);
  });

  // ── Gear-derived deploy (`RequestDeployMine.gearId`) ──

  test("deploy_mine with gearId DERIVES the payload from the item's OWN compendium data (pg_thermite_charge) — deliberately-wrong wire-supplied stat fields are IGNORED, not trusted", () => {
    const { room, aid } = deployerRoom();
    room.handle(aid, {
      type: "encounter_intent",
      intent: {
        type: "request_deploy_mine", actor: "deployer", mintedId: "m1", name: "Thermite Charge",
        at: { grid: "hex", ...ADJ_1 }, gearId: "pg_thermite_charge",
        // Deliberately WRONG numbers alongside gearId — a gear deploy must ignore every one of
        // these and derive its own from pg_thermite_charge's compendium data instead.
        burstRadius: 99, damage: 999, damageType: "explosive", saveAxis: "agility", saveDc: 1,
      },
    });
    const m = room.state.combatants["m1"];
    expect(m).toBeDefined();
    // The REAL thermite charge data (packages/rules spawn.test.ts pins the same reads): damage
    // 3 Energy vs. Engineering, burstRadius 1 (the documented RAW-constant fallback — no
    // structured `range` on this item). NONE of the wire's 99/999/explosive/agility/1 leaked in.
    expect(m!.mineProfile).toEqual({
      armed: false, // a real deployer's turn is in progress — arms at turn-end, not immediately
      burstRadius: 1,
      damage: 3,
      damageType: "energy",
      saveAxis: "engineering",
      saveDc: 10, // the deployer carries no frozen saveTarget in this fixture → the documented `10` fallback (mirrors the resolver's defaultSaveDc convention), NOT the wire's bogus `1`.
      ap: true, // `mine_ap_damage` — read straight off pg_thermite_charge's own damage entry.
      objectDamage: 10, // `mine_burst_hits_objects` — the sibling "Detonate (vs. Object)" action.
      deployedBy: "deployer",
    });
    expect(m!.controllerSlotId).toBe("slot-1"); // ownership derivation is untouched by the gear branch
    expect(m!.concealed).toBe(true);
    expect(actingBudget(room.state).actions).toBe(1); // same Quick-action cost as the caller-specified path
  });

  test("deploy_mine with gearId still runs the SAME budget/placement/adjacency walls as the caller-specified path — an illegal cell is rejected before any spawn", () => {
    const { room, aid } = deployerRoom();
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_mine", actor: "deployer", mintedId: "too-far", name: "X", at: { grid: "hex", ...FAR }, gearId: "pg_thermite_charge" },
    });
    expect(room.state.combatants["too-far"]).toBeUndefined();
    expect(actingBudget(room.state).actions).toBe(2); // nothing spent
  });

  test("deploy_mine with an unresolvable gearId is REJECTED — an honest no-op, nothing spent", () => {
    const { room, aid } = deployerRoom();
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_mine", actor: "deployer", mintedId: "m1", name: "X", at: { grid: "hex", ...ADJ_1 }, gearId: "pg_does_not_exist" },
    });
    expect(room.state.combatants["m1"]).toBeUndefined();
    expect(actingBudget(room.state).actions).toBe(2); // nothing spent — the budget/placement walls passed, but the gear lookup failed
  });

  test("a gear-deployed mine can be remotely detonated through the SAME RequestDetonateMine flow as a caller-specified mine", () => {
    // The mine (at ADJ_1) is within burstRadius 1 of BOTH the bystander (co-located) AND the
    // deployer itself (adjacent, at ORIGIN — D5 friendly fire, no same-side filter), so the
    // detonation rolls TWO eng saves (sorted by id: "bystander" then "deployer"). Both carry
    // the `mech()` fixture's base.save 10; scripted d20=1 → total 11 >= DC 10 → PASS for both
    // (damage halved 3 → 2, rounded up) — still a nonzero hit, proving the burst actually fired.
    const { room, aid } = deployerRoom([1, 1]);
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_mine", actor: "deployer", mintedId: "m1", name: "Thermite Charge", at: { grid: "hex", ...ADJ_1 }, gearId: "pg_thermite_charge" },
    });
    expect(room.state.combatants["m1"]).toBeDefined();
    expect(actingBudget(room.state).actions).toBe(1);
    const bystander = mech({ id: "bystander", name: "Bystander", maxHp: 10 });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: bystander } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "bystander", to: ADJ_1 } }); // co-located with the mine — within burstRadius 1
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "deployer", target: "m1" } });
    expect(room.state.combatants["m1"]).toBeUndefined(); // spent (detonated), gone — the SAME remove_combatant follow-up as the caller-specified path
    expect(actingBudget(room.state).actions).toBe(0); // 1 (deploy) - 1 (detonate)
    expect(room.state.combatants["bystander"]!.current.hp).toBeLessThan(10); // the gear-derived damage/save actually landed
  });

  // ── RAW-correct numbers (mine_ap_damage + mine_burst_hits_objects) ──

  test("thermite end-to-end: a gear-deployed thermite mine deals 3 Energy AP to a failed-save character (Armor bypassed) AND auto-hits an object for a separate 10 Energy AP (Armor bypassed, no save)", () => {
    // The deployer relocates AFTER deploying (a force-apply `place_token`, free of budget/turn
    // rules) so it sits OUTSIDE the burst — isolates the detonation to exactly the two fixtures
    // below, for a fully deterministic single-roll assertion (no extra always-passing deployer
    // save to account for, unlike the sibling gearId test just above).
    const { room, aid } = deployerRoom([1]); // d20=1 for the character's Engineering save
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_mine", actor: "deployer", mintedId: "m1", name: "Thermite Charge", at: { grid: "hex", ...ADJ_1 }, gearId: "pg_thermite_charge" },
    });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "deployer", to: FAR } });

    // A character with no save bonus and 5 Armor: no `saveBonus` and no `engineering`, so
    // `saveBonusFor` falls back to 0. DC is the `saveTarget ?? 10` fallback (10, this deployer
    // fixture carries no frozen saveTarget) — d20=1 + 0 = 1 < 10 → FAILS, taking
    // the mine's full (un-halved) 3 damage. Were `ap` not threaded, 5 Armor would fully absorb
    // it (max(0, 3 - 5) = 0) — the nonzero HP loss below is the AP-bypass proof.
    const victim: Combatant = {
      id: "victim", kind: "npc", name: "Victim",
      base: { maxHp: 20, maxHeat: 6, armor: 5, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc" },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: victim } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "victim", to: ADJ_1 } });

    // An object, also 5 Armor: objects are ALWAYS auto-hit (no save) for the mine's SEPARATE,
    // larger `objectDamage` (10, vs. the character path's 3) — again AP, bypassing its Armor.
    const crate: Combatant = {
      id: "crate", kind: "object", name: "Crate",
      base: { maxHp: 20, armor: 5, evasion: 5, edef: 0, speed: 0, size: 1, allegiance: "npc" },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: crate } });
    // A DIFFERENT cell than `victim` (ADJ_2, not ADJ_1) — two non-mine tokens can't share a
    // cell — but still distance 1 from the mine at ADJ_1, so within burstRadius 1.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "crate", to: ADJ_2 } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "deployer", target: "m1" } });

    expect(room.state.combatants["m1"]).toBeUndefined(); // detonated, gone
    expect(room.state.combatants["victim"]!.current.hp).toBe(17); // 20 - 3 (AP: 5 Armor fully bypassed)
    expect(room.state.combatants["crate"]!.current.hp).toBe(10); // 20 - 10 (AP: 5 Armor fully bypassed, no save rolled)
  });

  test("a THIRD deploy over the 2-point action budget is REJECTED — no third combatant spawns", () => {
    const { room, aid } = deployerRoom();
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_deploy_drone", actor: "deployer", mintedId: "d1", name: "D1", at: { grid: "hex", ...ADJ_1 } } });
    expect(actingBudget(room.state).actions).toBe(1);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_deploy_drone", actor: "deployer", mintedId: "d2", name: "D2", at: { grid: "hex", ...ADJ_2 } } });
    expect(actingBudget(room.state).actions).toBe(0);
    // A third deploy needs 1 more point than the 0 remaining — REJECTED, before any spawn.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_deploy_drone", actor: "deployer", mintedId: "d3", name: "D3", at: { grid: "hex", ...ADJ_3 } } });
    expect(room.state.combatants["d3"]).toBeUndefined();
    expect(actingBudget(room.state).actions).toBe(0);
  });

  test("placement REJECTS: occupied cell, non-adjacent cell, and (mine only) a mine-adjacent cell", () => {
    const { room, aid } = deployerRoom();
    const blocker = mech({ id: "blocker", name: "Blocker" });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: blocker } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "blocker", to: ADJ_1 } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_deploy_drone", actor: "deployer", mintedId: "occupied", name: "X", at: { grid: "hex", ...ADJ_1 } } });
    expect(room.state.combatants["occupied"]).toBeUndefined();

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_deploy_drone", actor: "deployer", mintedId: "faraway", name: "X", at: { grid: "hex", ...FAR } } });
    expect(room.state.combatants["faraway"]).toBeUndefined();

    // An existing mine at MINE_NEIGHBOR_CELL (itself adjacent to the deployer) makes
    // ADJ_MINE_NEIGHBOR — adjacent to BOTH the deployer AND the existing mine — illegal
    // for a SECOND mine (the mine-only "not adjacent to another mine" rule), even though
    // it would be perfectly legal for a drone.
    const existingMine = unwrap(spawnMine({ combatantId: "existing-mine", name: "Existing", burstRadius: 1, damage: 5, damageType: "kinetic" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: existingMine } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "existing-mine", to: MINE_NEIGHBOR_CELL } });

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_mine", actor: "deployer", mintedId: "too-close", name: "X", at: { grid: "hex", ...ADJ_MINE_NEIGHBOR }, burstRadius: 1, damage: 5, damageType: "kinetic" },
    });
    expect(room.state.combatants["too-close"]).toBeUndefined();

    // The SAME cell is legal for a DRONE (the mine-adjacency rule is mine-only).
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_drone", actor: "deployer", mintedId: "drone-ok", name: "X", at: { grid: "hex", ...ADJ_MINE_NEIGHBOR } },
    });
    expect(room.state.combatants["drone-ok"]).toBeDefined();
  });

  test("an OUT-OF-TURN deploy/detect/disarm is REJECTED (the action-economy turn gate)", () => {
    const { room, aid } = deployerRoom();
    const bystander = { ...mech({ id: "bystander", name: "Bystander" }), controllerSlotId: "slot-2" };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: bystander } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "bystander", to: FAR } });
    // It's "deployer"'s turn (from deployerRoom's setup) — bystander acting is out of turn.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_deploy_drone", actor: "bystander", mintedId: "oot", name: "X", at: { grid: "hex", q: 6, r: 0, s: -6 } } });
    expect(room.state.combatants["oot"]).toBeUndefined();
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detect_mine", actor: "bystander" } });
    expect(actingBudget(room.state).actions).toBe(2); // untouched — nothing was spent
  });

  test("detect-mine reveals a hidden mine within Sensors on a pass", () => {
    const dice = scriptedDiceSource([10]); // d20=10 + systems 0 = 10 >= DC 10 → pass
    const room = new EncounterRoom({ encounterId: "enc-detect-pass", initial: emptyEncounter("e", "e", "2d-hex"), dice });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const searcher = { ...mech({ id: "searcher", name: "Searcher" }), base: { ...mech({ id: "searcher", name: "Searcher" }).base, sensors: 5 } };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: searcher } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "searcher", to: ORIGIN } });
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "mine1", to: ADJ_1 } });
    expect(room.state.combatants["mine1"]!.concealed).toBe(true);

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "searcher" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detect_mine", actor: "searcher" } });

    expect(room.state.combatants["mine1"]!.concealed).toBe(false);
    expect(actingBudget(room.state).actions).toBe(1);
  });

  // THE ORACLE (load-bearing): a FAILED sweep's player-visible resolution is byte-identical
  // whether or not a hidden mine sits within the searcher's Sensors range — the detect resolver
  // never reads mine state on the failure path, so there is no shape to leak presence through.
  test("THE ORACLE: a failing detect sweep's broadcast resolution steps are IDENTICAL with vs without a hidden mine present", () => {
    function runFailingSweep(withMine: boolean) {
      const dice = scriptedDiceSource([1]); // d20=1 + systems 0 = 1 < DC 10 → fail
      const room = new EncounterRoom({ encounterId: `enc-oracle-${withMine}`, initial: emptyEncounter("e", "e", "2d-hex"), dice });
      const a = new FakeSocket();
      const aid = room.join(a, "a");
      const searcher = { ...mech({ id: "searcher", name: "Searcher" }), base: { ...mech({ id: "searcher", name: "Searcher" }).base, sensors: 5 } };
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: searcher } });
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "searcher", to: ORIGIN } });
      if (withMine) {
        const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 5, damageType: "kinetic" }));
        room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
        room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "mine1", to: ADJ_1 } });
      }
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "searcher" } });
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_detect_mine", actor: "searcher" } });
      return a.last("encounter_change")!.resolution!.steps;
    }
    const stepsWith = runFailingSweep(true);
    const stepsWithout = runFailingSweep(false);
    expect(stepsWith).toEqual(stepsWithout);
    expect(stepsWith).toEqual([expect.objectContaining({ op: "save", against: "systems", result: "fail", d20: 1 })]);
  });

  test("disarm-mine REMOVES the mine on a pass — no damage, disarmer unhurt", () => {
    const dice = scriptedDiceSource([10]); // pass
    const room = new EncounterRoom({ encounterId: "enc-disarm-pass", initial: emptyEncounter("e", "e", "2d-hex"), dice });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const disarmer = mech({ id: "disarmer", name: "Disarmer", maxHp: 10 });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: disarmer } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "disarmer", to: ORIGIN } });
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 2, damage: 5, damageType: "kinetic" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "mine1", to: ADJ_1 } });

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "disarmer" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_disarm_mine", actor: "disarmer", target: "mine1" } });

    expect(room.state.combatants["mine1"]).toBeUndefined(); // removed, cleanly
    expect(room.state.combatants["disarmer"]!.current.hp).toBe(10); // untouched
    expect(actingBudget(room.state).actions).toBe(1);
  });

  test("disarm-mine DETONATES on a fail — the disarmer (adjacent) takes the burst; the mine is still spent", () => {
    const dice = scriptedDiceSource([1]); // fail
    const room = new EncounterRoom({ encounterId: "enc-disarm-fail", initial: emptyEncounter("e", "e", "2d-hex"), dice });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const disarmer = mech({ id: "disarmer", name: "Disarmer", maxHp: 10 });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: disarmer } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "disarmer", to: ORIGIN } });
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 2, damage: 6, damageType: "kinetic" })); // auto-hit (no saveAxis)
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "mine1", to: ADJ_1 } });

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "disarmer" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_disarm_mine", actor: "disarmer", target: "mine1" } });

    expect(room.state.combatants["mine1"]).toBeUndefined(); // spent (detonated), gone
    expect(room.state.combatants["disarmer"]!.current.hp).toBe(4); // 10 - 6 kinetic, 0 armor — the disarmer eats the burst
  });
});

// ── RequestDetonateMine (remote-only manual detonation) ────────────────────────────────────────

describe("EncounterRoom — LL0 authorable-tag-facets Phase 4a: RequestDetonateMine", () => {
  const ORIGIN = { q: 0, r: 0, s: 0 } as const;
  const FAR = { q: 8, r: 0, s: -8 } as const; // deliberately OUTSIDE the mine's burstRadius AND non-adjacent — proves "remotely" needs no range/adjacency.

  /** A deployer (acting) plus its own placed, deployer-owned mine, far from the deployer. */
  function setup(dice: readonly number[] = []) {
    const room = new EncounterRoom({ encounterId: `enc-detonate-${Math.random()}`, initial: emptyEncounter("e", "e", "2d-hex"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const deployer = mech({ id: "deployer", name: "Deployer" });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: deployer } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "deployer", to: FAR } });
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Thermite Charge", burstRadius: 1, damage: 6, damageType: "kinetic", deployedBy: "deployer" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "mine1", to: ORIGIN } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "deployer" } });
    return { room, aid, a };
  }

  test("the deployer remotely detonates their OWN mine — no adjacency/range required, costs a Quick action, mine is spent", () => {
    const { room, aid } = setup();
    expect(room.state.combatants["mine1"]).toBeDefined();
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "deployer", target: "mine1" } });
    expect(room.state.combatants["mine1"]).toBeUndefined(); // spent (detonated), gone
    expect(actingBudget(room.state).actions).toBe(1); // 2 - 1 (Quick)
  });

  test("resolves the SAME burst as the proximity path — a character within burstRadius takes damage (auto-hit, no saveAxis)", () => {
    const { room, aid } = setup();
    const bystander = mech({ id: "bystander", name: "Bystander", maxHp: 10 });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: bystander } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "bystander", to: { q: 1, r: 0, s: -1 } } }); // adjacent to ORIGIN, within burstRadius 1
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "deployer", target: "mine1" } });
    expect(room.state.combatants["mine1"]).toBeUndefined();
    expect(room.state.combatants["bystander"]!.current.hp).toBe(4); // 10 - 6 kinetic, 0 armor
  });

  test("a mine NOT deployed by the actor is REJECTED — ownership is server-verified against mineProfile.deployedBy, never a wire claim", () => {
    const room = new EncounterRoom({ encounterId: "enc-detonate-not-owner", initial: emptyEncounter("e", "e", "2d-hex"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const owner = mech({ id: "owner", name: "Owner" });
    const other = mech({ id: "other", name: "Other" });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: owner } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: other } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "owner", to: FAR } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "other", to: { q: -8, r: 0, s: 8 } } });
    const m = unwrap(spawnMine({ combatantId: "mine1", name: "Mine", burstRadius: 1, damage: 6, damageType: "kinetic", deployedBy: "owner" }));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: m } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "mine1", to: ORIGIN } });
    // It's "other"'s turn, and "other" did NOT deploy mine1 — the ownership gate rejects.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "other" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "other", target: "mine1" } });
    expect(room.state.combatants["mine1"]).toBeDefined(); // untouched — the ownership gate rejected before any dice/damage.
    expect(actingBudget(room.state).actions).toBe(2); // nothing spent
  });

  test("detonating a non-existent mine id is REJECTED — an honest no-op, nothing spent", () => {
    const { room, aid } = setup();
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "deployer", target: "no-such-mine" } });
    expect(room.state.combatants["mine1"]).toBeDefined(); // the real mine is untouched
    expect(actingBudget(room.state).actions).toBe(2); // nothing spent
  });

  test("an OUT-OF-TURN detonate is REJECTED (the action-economy turn gate)", () => {
    const { room, aid } = setup();
    const bystander = { ...mech({ id: "bystander", name: "Bystander" }), controllerSlotId: "slot-2" };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: bystander } });
    // It's "deployer"'s turn (from setup) — a THIRD combatant issuing the intent as itself,
    // out of turn, is rejected regardless of ownership.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "bystander", target: "mine1" } });
    expect(room.state.combatants["mine1"]).toBeDefined(); // untouched
    expect(actingBudget(room.state).actions).toBe(2); // nothing spent
  });

  test("undo round-trips the WHOLE detonation (burst + removal + budget)", () => {
    const { room, aid } = setup();
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "deployer", target: "mine1" } });
    expect(room.state.combatants["mine1"]).toBeUndefined();
    expect(actingBudget(room.state).actions).toBe(1);
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["mine1"]).toBeDefined();
    expect(room.state.combatants["mine1"]!.mineProfile!.armed).toBe(false); // deployedBy set, real turn in progress
    expect(actingBudget(room.state).actions).toBe(2);
  });
});

// ── Destroy-consequence pilot ejection ─────────────────────────────────────────────

describe("EncounterRoom — pilots-on-foot-combat Phase 3.1: destroy-consequence pilot ejection (D6)", () => {
  /** A structure-1 mech carrying a frozen `pilotBlock` — destroys in a single hit. */
  function lowStructPilotedMech(id: string, name: string): Combatant {
    return {
      id, kind: "mech", name,
      base: {
        maxHp: 12, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1,
        saveTarget: 11, attackBonus: 0, maxStructure: 1, maxStress: 4, allegiance: "pc",
        pilotBlock: {
          callsign: `${name} Pilot`, name: `${name} Pilot`, size: 0.5, hp: 7, armor: 0,
          evasion: 10, edef: 10, speed: 4, sensorRange: 5, save: 11, attackBonus: 1, weapons: [],
        },
      },
      current: { hp: 1, heat: 0, structure: 1, stress: 4 },
      statuses: [],
    };
  }

  test("an attack that destroys a piloted mech auto-spawns the surviving pilot adjacent to the wreck, targetable", () => {
    const room = new EncounterRoom({ encounterId: "enc-eject-1", initial: emptyEncounter("enc-eject-1", "enc-eject-1", "2d-hex"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [mech({ id: "atk", name: "Attacker" }), lowStructPilotedMech("def", "Defender")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { q: 1, r: 0, s: -1 } } });
    const priorPos = room.state.combatants["def"]!.pos;

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });

    const def = room.state.combatants["def"]!;
    expect(def.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(def.pos).toBeNull(); // unplaced by the conversion.
    const wreck = room.state.combatants["def:wreck"];
    expect(wreck).toBeDefined();

    const pilot = room.state.combatants["def:pilot"];
    expect(pilot).toBeDefined();
    expect(pilot!.kind).toBe("pilot");
    // ADJACENT to the wreck, never ON its cell: a pilot occupant is not the passable object the
    // wreck is, and stacking them would silently double-block the cell — exactly what
    // `cli/proofs/mech-destruction.test.ts`'s movement-budget scene relies on NOT happening.
    expect(pilot!.pos).not.toEqual(priorPos);
    expect(pilot!.pos).not.toEqual(wreck!.pos);
    const at = pilot!.pos as { q: number; r: number; s: number };
    const dead = priorPos as { q: number; r: number; s: number };
    const hexDist = Math.max(Math.abs(at.q - dead.q), Math.abs(at.r - dead.r), Math.abs(at.s - dead.s));
    expect(hexDist).toBe(1);
    // Targetable: reachable as an ordinary attack target (no dice needed to prove reachability
    // — the room's `request_attack` legality gate would reject an unknown/untargetable id).
    expect(room.state.order).toContain("def:pilot");

    // Destroyed as a DEFENDER (never took its own turn this round) — the newly-spawned
    // pilot is NOT pre-stamped into `activated`, so it can freely activate this round.
    expect(room.state.activation.activated).not.toContain("def:pilot");
  });

  test("undo (a SINGLE call) reverses the ENTIRE destruction-consequence pair — the pilot ejection AND the wreck conversion, atomically (outcome batching, decisions/0100)", () => {
    const room = new EncounterRoom({ encounterId: "enc-eject-undo", initial: emptyEncounter("enc-eject-undo", "enc-eject-undo", "2d-hex"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [mech({ id: "atk", name: "Attacker" }), lowStructPilotedMech("def", "Defender")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { q: 1, r: 0, s: -1 } } });
    const priorPos = room.state.combatants["def"]!.pos;

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    expect(room.state.combatants["def:pilot"]).toBeDefined();
    expect(room.state.combatants["def:wreck"]).toBeDefined();

    // ONE undo reverses the WHOLE plan walk atomically: the attack resolution, the
    // pilot-ejection follow-up (spawnEjectedPilots), AND the wreck-conversion follow-up
    // (spawnWrecks) all collapse into a single composite undo unit.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["def:wreck"]).toBeUndefined();
    expect(room.state.combatants["def:pilot"]).toBeUndefined();
    expect(room.state.combatants["def"]!.pos).toEqual(priorPos);
    expect(room.state.combatants["def"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
  });

  test("a mech that ALREADY acted this round (dies to burn at its own turn end) stamps its ejected pilot into `activated` too (D4)", () => {
    // Mirrors the existing "dies to burn" wreck-conversion fixture: structure 1, hp 5, marked
    // burn 6. End its own turn -> burn tick fails (d20=1 vs DC 10) -> 6 burn cascades: hp
    // 5->0, structure 1->0 -> destroyed (1-structure streamlining).
    const room = new EncounterRoom({ encounterId: "enc-eject-burn", initial: emptyEncounter("enc-eject-burn", "enc-eject-burn", "2d-hex"), dice: scriptedDiceSource([1]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const b = lowStructPilotedMech("B", "Burner");
    b.base.maxHp = 5;
    b.current.hp = 5; b.current.burn = 6;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: b } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "B", to: { q: 2, r: 0, s: -2 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "B" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "B" } });

    expect(room.state.combatants["B"]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(room.state.combatants["B:pilot"]).toBeDefined();
    // end_turn's OWN reducer application stamps "B" into `activated` BEFORE the burn-tick hook
    // (and its chained pilot-ejection) ever runs — so the freshly-spawned pilot inherits that
    // acted-state via the double-activation guard: the pair doesn't get a bonus fresh turn.
    expect(room.state.activation.activated).toContain("B");
    expect(room.state.activation.activated).toContain("B:pilot");
  });

  test("a reactor meltdown vaporizes the mech — NO pilot ejection, the pilot dies with it (D6's second clause); a bystander mech killed by the blast DOES eject its own pilot", () => {
    const room = new EncounterRoom({ encounterId: "enc-eject-melt", initial: emptyEncounter("enc-eject-melt", "enc-eject-melt", "2d-hex"), dice: scriptedDiceSource([1, 6, 6, 6, 6]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const melter = lowStructPilotedMech("M", "Melter");
    melter.base.maxHp = 20; melter.base.maxStructure = 4; melter.base.maxStress = 4;
    melter.current.hp = 20; melter.current.structure = 4; melter.current.stress = 4;
    melter.current.resources = { [MELTDOWN_RESOURCE]: 1 }; // ticks to 0 on activation, blasts at end_turn.
    // A bystander, low-structure piloted mech within BURST 2 (distance 2) — the blast's 4d6
    // (24 max, scripted to 24 here) guarantees its own destroy through the structure cascade.
    const bystander = lowStructPilotedMech("Y", "Bystander");
    // No HASE axis → the `+0` floor, so the scripted d20=1 fails the AGILITY save outright.
    for (const c of [melter, bystander]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "M", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "Y", to: { q: 2, r: 0, s: -2 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });

    const melted = room.state.combatants["M"]!;
    expect(melted.statuses.some((s) => s.name === "Vaporized")).toBe(true);
    expect(room.state.combatants["M:pilot"]).toBeUndefined(); // no ejection — pilot dies with the mech.
    expect(room.state.combatants["M:wreck"]).toBeUndefined();

    const bystanderAfter = room.state.combatants["Y"]!;
    expect(bystanderAfter.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(bystanderAfter.statuses.some((s) => s.name === "Vaporized")).toBe(false);
    expect(room.state.combatants["Y:pilot"]).toBeDefined(); // an ordinary destroy — ejects normally.
    expect(room.state.combatants["Y:wreck"]).toBeDefined();
  });
});

// ── Jockey + the rider attachment ──────────────────────────────────────────────────

describe("EncounterRoom — Jockey (pilots-on-foot-combat Phase 4, D7)", () => {
  /** An on-foot PC pilot (the rider) — `hull` stands in for GRIT. */
  function rider(hull = 3): Combatant {
    return {
      id: "rider", kind: "pilot", name: "Rider",
      base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, hull, maxStructure: undefined, maxStress: undefined, allegiance: "pc" },
      current: { hp: 7, heat: 0, structure: 0, stress: 0 },
      statuses: [],
    };
  }

  /** A hostile ("npc"-side) mech-scale combatant — the engine's "enemy mech" representation. */
  function foe(args: { hull?: number; maxHp?: number; maxStructure?: number; armor?: number } = {}): Combatant {
    const { hull = 1, maxHp = 10, maxStructure = 4, armor = 0 } = args;
    return {
      id: "foe", kind: "npc", name: "Foe",
      base: { maxHp, maxHeat: 6, armor, evasion: 8, edef: 8, speed: 4, size: 1, hull, maxStructure, maxStress: 4, weapons: [], allegiance: "npc" },
      current: { hp: maxHp, heat: 0, structure: maxStructure, stress: 4 },
      statuses: [],
    };
  }

  /** A 2d-square arena: `rider` at (0,0), `foe` adjacent at (1,0). */
  function jockeyArena(diceScript: number[], foeArgs: Parameters<typeof foe>[0] = {}): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({
      encounterId: `enc-jockey-${Math.random()}`,
      initial: emptyEncounter("enc-jockey", "enc-jockey", "2d-square"),
      dice: scriptedDiceSource(diceScript),
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: rider() } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: foe(foeArgs) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "rider", to: { grid: "square", x: 0, y: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "foe", to: { grid: "square", x: 1, y: 0 } } });
    return { room, aid, a };
  }

  /**
   * `jockeyArena`, then directly seeds an attached Jockeying/Jockeyed pair (no dice spent on
   * the attach itself — the seed steps are applied straight, bypassing the contest) so
   * `diceScript` is free for whatever the TEST's own subsequent resolution draws (Search's
   * `checkSearchLoS`-style separation of setup vs. the thing under test).
   */
  function attachedArena(diceScript: number[] = [], foeArgs: Parameters<typeof foe>[0] = {}): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const { room, aid, a } = jockeyArena(diceScript, foeArgs);
    const steps = jockeyAttachSteps(room.state, "rider", "foe");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_resolved", actorId: aid, steps, kind: "jockey" } });
    return { room, aid, a };
  }

  /** `foe` is "npc" side; strict alternation defaults `activeSide` to "pc" — pre-flip it so `foe` can `activate_unit` directly, mirroring the file's other NPC-first fixtures. */
  const startFoeTurn = (room: EncounterRoom, aid: string) => {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: aid, activation: { ...room.state.activation, activeSide: "npc" } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "foe" } });
  };

  const startRiderTurn = (room: EncounterRoom, aid: string) =>
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "rider" } });

  test("a rider win pairs Jockeying/Jockeyed (partner-stamped), moves the rider onto the foe's cell, spends the Full action", () => {
    // rider: hull(GRIT) 3 + d20 10 = 13; foe: hull 1 + d20 2 = 3 → rider (challenger) wins.
    const { room, aid } = jockeyArena([10, 2]);
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey", actor: "rider", target: "foe" } });
    const r = room.state.combatants["rider"]!;
    const f = room.state.combatants["foe"]!;
    expect(r.statuses.find((s) => s.name === "Jockeying")?.partner).toBe("foe");
    expect(f.statuses.find((s) => s.name === "Jockeyed")?.partner).toBe("rider");
    expect(r.pos).toEqual({ grid: "square", x: 1, y: 0 });
    expect(actingBudget(room.state).actions).toBe(0); // Full action — the whole 2-point budget.
  });

  test("a rider loss records the contest but does NOT attach — the Full action is still spent", () => {
    // rider: 3 + 2 = 5; foe: 1 + 15 = 16 → foe (defender) wins.
    const { room, aid } = jockeyArena([2, 15]);
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey", actor: "rider", target: "foe" } });
    const r = room.state.combatants["rider"]!;
    expect(hasStatus(r.statuses, "Jockeying")).toBe(false);
    expect(r.pos).toEqual({ grid: "square", x: 0, y: 0 }); // untouched.
    expect(actingBudget(room.state).actions).toBe(0); // still spent — the attempt costs the action either way.
  });

  test("request_jockey is REJECTED against a non-adjacent target — no dice drawn, budget untouched", () => {
    const { room, aid, a } = jockeyArena([]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "foe", to: { grid: "square", x: 5, y: 0 } } });
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey", actor: "rider", target: "foe" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Jockeying")).toBe(false);
    expect(actingBudget(room.state).actions).toBe(2);
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("request_jockey is REJECTED against a FRIENDLY `mech`-kind target — always same-side as a pilot", () => {
    const { room, aid, a } = jockeyArena([]);
    const ally: Combatant = {
      id: "ally", kind: "mech", name: "Ally",
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, hull: 1, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc" },
      current: { hp: 10, heat: 0, structure: 4, stress: 4 },
      statuses: [],
    };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: ally } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "ally", to: { grid: "square", x: 5, y: 5 } } });
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey", actor: "rider", target: "ally" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Jockeying")).toBe(false);
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("stunned-action-wall-bypass: a Down-and-Out rider's request_jockey is REJECTED — no dice drawn (RAW p.77/p.78)", () => {
    const { room, aid, a } = jockeyArena([10, 2]); // scripted to win IF this ever drew dice.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "rider", status: "Down and Out", expiry: { kind: "until_removed" } } });
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey", actor: "rider", target: "foe" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Jockeying")).toBe(false);
    expect(actingBudget(room.state).actions).toBe(2); // untouched — rejected before any spend.
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("D7's ADDED PIN — a multi-hex carrier move drags the rider by ASSIGNMENT: no dangerous-terrain check fires for the co-located rider, and no second move_token is recorded", () => {
    // d20 15 + foe's save 10 = 25 ≥ DC 10 → the ENGINEERING check passes, no damage — keeps
    // this test's assertions about WHO got checked, not the check's own pass/fail outcome.
    const { room, aid } = attachedArena([15]);
    const DANGEROUS = { grid: "square" as const, x: 5, y: 0 }; // 4 spaces from (1,0) — exactly foe's Speed.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: aid, cell: DANGEROUS, terrain: customTerrainCell({ dangerous: true }) } });
    startFoeTurn(room, aid);
    const beforeLog = room.retainedLog().length;
    // A single multi-hex move (4 spaces over) — the carrier's own move_token.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "foe", to: DANGEROUS } });
    // The rider tracked the carrier onto the SAME (dangerous) cell.
    expect(room.state.combatants["rider"]!.pos).toEqual(DANGEROUS);
    expect(room.state.combatants["foe"]!.pos).toEqual(DANGEROUS);
    const sinceMove = room.retainedLog().slice(beforeLog);
    // Exactly ONE dangerous-terrain ENGINEERING check fired — the carrier's own — never a
    // second one for the rider, even though it now stands on the same hazard cell.
    const checks = sinceMove.filter((e) => e.tier === "resolution" && e.kind === "dangerous_terrain");
    expect(checks).toHaveLength(1);
    expect(checks[0]!.steps?.some((s) => s.op === "save" && (s as { actor?: string }).actor === "foe")).toBe(true);
    expect(checks[0]!.steps?.some((s) => s.op === "save" && (s as { actor?: string }).actor === "rider")).toBe(false);
    // Exactly ONE `move_token` manual entry — never a second, nested one for the rider (the
    // rider's reposition rides the jockey recomputer's OWN `apply_resolved`, never `move_token`).
    const moveTokens = sinceMove.filter((e) => e.tier === "manual" && e.kind === "move_token");
    expect(moveTokens).toHaveLength(1);
    // The rider's reposition itself IS recorded, as its own `spatial_jockey` resolution.
    const spatialJockey = sinceMove.filter((e) => e.tier === "resolution" && e.kind === "spatial_jockey");
    expect(spatialJockey).toHaveLength(1);
    expect(spatialJockey[0]!.steps).toEqual([{ op: "move", target: "rider", from: { grid: "square", x: 1, y: 0 }, to: DANGEROUS }]);
  });

  test("jockey-menu: distract lands Impaired + Slowed on the carrier (target_next_turn_end)", () => {
    const { room, aid } = attachedArena();
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey_menu", actor: "rider", choice: "distract" } });
    const f = room.state.combatants["foe"]!;
    expect(f.statuses.find((s) => s.name === "Impaired")?.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(f.statuses.find((s) => s.name === "Slowed")?.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    expect(actingBudget(room.state).actions).toBe(0);
  });

  test("jockey-menu: shred deals 2 heat to the carrier", () => {
    const { room, aid } = attachedArena();
    startRiderTurn(room, aid);
    const heatBefore = room.state.combatants["foe"]!.current.heat ?? 0;
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey_menu", actor: "rider", choice: "shred" } });
    expect(room.state.combatants["foe"]!.current.heat).toBe(heatBefore + 2);
  });

  test("jockey-menu: damage deals 4 kinetic (armor-mitigated like an ordinary hit) to the carrier", () => {
    const { room, aid } = attachedArena([], { armor: 1 });
    startRiderTurn(room, aid);
    const hpBefore = room.state.combatants["foe"]!.current.hp;
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey_menu", actor: "rider", choice: "damage" } });
    expect(room.state.combatants["foe"]!.current.hp).toBe(hpBefore - 3); // 4 - 1 armor.
  });

  test("jockey-menu: damage that destroys the carrier chains destruction consequences (pilot ejection / wreck)", () => {
    // A structure-1 mech-scale carrier (the 1-structure NPC streamlining) at 4 HP —
    // 4 kinetic drops it straight to Destroyed, no table roll needed.
    const { room, aid } = attachedArena([], { maxHp: 4, maxStructure: 1, armor: 0 });
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey_menu", actor: "rider", choice: "damage" } });
    const f = room.state.combatants["foe"]!;
    expect(hasStatus(f.statuses, "Destroyed")).toBe(true);
    expect(room.state.combatants["foe:wreck"]).toBeDefined();
  });

  test("jockey-menu is REJECTED once the rider isn't (or is no longer) Jockeying", () => {
    const { room, aid, a } = jockeyArena([]);
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey_menu", actor: "rider", choice: "shred" } });
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("stunned-action-wall-bypass: a Down-and-Out rider's request_jockey_menu is REJECTED even while genuinely Jockeying (RAW p.77/p.78)", () => {
    const { room, aid, a } = attachedArena();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "rider", status: "Down and Out", expiry: { kind: "until_removed" } } });
    startRiderTurn(room, aid);
    const heatBefore = room.state.combatants["foe"]!.current.heat ?? 0;
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey_menu", actor: "rider", choice: "shred" } });
    expect(room.state.combatants["foe"]!.current.heat).toBe(heatBefore); // untouched — the menu never resolved
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("shake-off: a carrier win clears both markers — the ride ends", () => {
    // foe (challenger): hull 1 + d20 15 = 16; rider (defender, GRIT): 3 + d20 2 = 5 → foe wins.
    const { room, aid } = attachedArena([15, 2]);
    startFoeTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_shake_off", actor: "foe" } });
    const r = room.state.combatants["rider"]!;
    const f = room.state.combatants["foe"]!;
    expect(hasStatus(r.statuses, "Jockeying")).toBe(false);
    expect(hasStatus(f.statuses, "Jockeyed")).toBe(false);
    expect(actingBudget(room.state).actions).toBe(0); // the Full action is spent either way.
  });

  test("shake-off: a carrier loss leaves the ride intact", () => {
    // foe (challenger): hull 1 + d20 2 = 3; rider (defender, GRIT): 3 + d20 15 = 18 → rider wins.
    const { room, aid } = attachedArena([2, 15]);
    startFoeTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_shake_off", actor: "foe" } });
    const r = room.state.combatants["rider"]!;
    const f = room.state.combatants["foe"]!;
    expect(hasStatus(r.statuses, "Jockeying")).toBe(true);
    expect(hasStatus(f.statuses, "Jockeyed")).toBe(true);
  });

  test("shake-off is REJECTED once the carrier isn't (or is no longer) Jockeyed", () => {
    const { room, aid, a } = jockeyArena([]);
    startFoeTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_shake_off", actor: "foe" } });
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("stunned-action-wall-bypass: a Stunned carrier's request_shake_off is REJECTED — the wall keys on `actor`, the dispatching MECH, unlike Mount/Jockey/Ride's dispatching pilot (RAW p.74/p.78)", () => {
    const { room, aid, a } = attachedArena([15, 2]); // scripted to win IF this ever drew dice.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "foe", status: "Stunned", expiry: { kind: "until_removed" } } });
    startFoeTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_shake_off", actor: "foe" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Jockeying")).toBe(true); // untouched — the shake-off never resolved
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("jump-off: the rider's own move away from the carrier clears both markers (no shake-off contest needed)", () => {
    const { room, aid } = attachedArena();
    startRiderTurn(room, aid);
    // Distance 1 from the carrier — the farthest a single hop can land: stepping off a
    // same-or-greater-Size hostile's cell immediately re-Engages the rider with it (RAW's
    // ordinary Size-gated engagement stop, unwaived by Jockey), so this IS the rider's full
    // legal jump-off reach, not an arbitrary shorter distance chosen for convenience.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "rider", to: { grid: "square", x: 2, y: 0 } } });
    const r = room.state.combatants["rider"]!;
    const f = room.state.combatants["foe"]!;
    expect(hasStatus(r.statuses, "Jockeying")).toBe(false);
    expect(hasStatus(f.statuses, "Jockeyed")).toBe(false);
    expect(r.pos).toEqual({ grid: "square", x: 2, y: 0 }); // the rider's OWN move, not reassigned back.
  });

  test("undo round-trips the attach: request_jockey → undo restores no Jockeying/Jockeyed and the rider's prior position", () => {
    const { room, aid } = jockeyArena([10, 2]);
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey", actor: "rider", target: "foe" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Jockeying")).toBe(true);
    room.handle(aid, { type: "encounter_undo" });
    const r = room.state.combatants["rider"]!;
    expect(hasStatus(r.statuses, "Jockeying")).toBe(false);
    expect(r.pos).toEqual({ grid: "square", x: 0, y: 0 });
  });
});

describe("EncounterRoom — Ride (allied-mech-riding Phase 2, decisions/0080)", () => {
  /** An on-foot PC pilot (the rider). */
  function ridePilot(): Combatant {
    return {
      id: "rider", kind: "pilot", name: "Rider",
      base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, hull: 1, maxStructure: undefined, maxStress: undefined, allegiance: "pc" },
      current: { hp: 7, heat: 0, structure: 0, stress: 0 },
      statuses: [],
    };
  }

  /** A friendly PC mech-scale combatant — a willing ally (same-side, `kind: "mech"`). */
  function allyMech(id = "ally"): Combatant {
    return {
      id, kind: "mech", name: "Ally",
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, hull: 1, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc" },
      current: { hp: 10, heat: 0, structure: 4, stress: 4 },
      statuses: [],
    };
  }

  /** A hostile ("npc"-side) mech-scale combatant — NOT a willing ally. */
  function hostileMech(id = "foe"): Combatant {
    return {
      id, kind: "npc", name: "Foe",
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, hull: 1, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
      current: { hp: 10, heat: 0, structure: 4, stress: 4 },
      statuses: [],
    };
  }

  /** A 2d-square arena: `rider` at (0,0), `ally` adjacent at (1,0). */
  function rideArena(): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({
      encounterId: `enc-ride-${Math.random()}`,
      initial: emptyEncounter("enc-ride", "enc-ride", "2d-square"),
      dice: scriptedDiceSource([]), // Ride draws NO dice — a willing ally always attaches.
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: ridePilot() } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: allyMech() } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "rider", to: { grid: "square", x: 0, y: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "ally", to: { grid: "square", x: 1, y: 0 } } });
    return { room, aid, a };
  }

  const startRiderTurn = (room: EncounterRoom, aid: string) =>
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "rider" } });

  test("MOUNTs an adjacent willing (same-side) ally mech unconditionally — no dice, pairs Riding/Ridden, co-locates, spends the Full action", () => {
    const { room, aid } = rideArena();
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride", actor: "rider", target: "ally" } });
    const r = room.state.combatants["rider"]!;
    const m = room.state.combatants["ally"]!;
    expect(r.statuses.find((s) => s.name === "Riding")?.partner).toBe("ally");
    expect(m.statuses.find((s) => s.name === "Ridden")?.partner).toBe("rider");
    expect(r.pos).toEqual({ grid: "square", x: 1, y: 0 });
    expect(actingBudget(room.state).actions).toBe(0); // Full action — the whole 2-point budget.
  });

  test("REJECTS a hostile (side-mismatched) mech — the INVERSE of Jockey's gate", () => {
    const { room, aid, a } = rideArena();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: hostileMech() } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "foe", to: { grid: "square", x: 0, y: 1 } } });
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride", actor: "rider", target: "foe" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Riding")).toBe(false);
    expect(actingBudget(room.state).actions).toBe(2); // untouched — rejected before any spend.
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("REJECTS a non-adjacent target — no budget spent", () => {
    const { room, aid, a } = rideArena();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "ally", to: { grid: "square", x: 5, y: 0 } } });
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride", actor: "rider", target: "ally" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Riding")).toBe(false);
    expect(actingBudget(room.state).actions).toBe(2);
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("REJECTS a non-mech (pilot) target", () => {
    const { room, aid, a } = rideArena();
    const other = ridePilot();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: { ...other, id: "other" } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "other", to: { grid: "square", x: 0, y: 1 } } });
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride", actor: "rider", target: "other" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Riding")).toBe(false);
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("REJECTS a second rider onto an already-Ridden carrier", () => {
    const { room, aid, a } = rideArena();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: { ...ridePilot(), id: "second" } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "second", to: { grid: "square", x: 2, y: 0 } } });
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride", actor: "rider", target: "ally" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Riding")).toBe(true);
    // Ride doesn't force `end_turn` (mirrors Jockey) — end rider's turn explicitly so `second`
    // can activate, isolating the assertion below to the LEGALITY reject (already-Ridden),
    // not an incidental out-of-turn one.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "rider" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "second" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride", actor: "second", target: "ally" } });
    expect(hasStatus(room.state.combatants["second"]!.statuses, "Riding")).toBe(false);
    const rejection = a.last("encounter_command_rejected");
    expect(rejection).toBeDefined();
    expect(rejection!.reason).toContain("already has a rider");
  });

  test("stunned-action-wall-bypass: a Down-and-Out rider's request_ride is REJECTED (RAW p.77/p.78) — the ally stays un-Ridden", () => {
    const { room, aid, a } = rideArena();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "rider", status: "Down and Out", expiry: { kind: "until_removed" } } });
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride", actor: "rider", target: "ally" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Riding")).toBe(false);
    expect(actingBudget(room.state).actions).toBe(2); // untouched — rejected before any spend.
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("undo round-trips the attach: request_ride → undo restores no Riding/Ridden, the rider's prior position, and the action budget", () => {
    const { room, aid } = rideArena();
    startRiderTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride", actor: "rider", target: "ally" } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Riding")).toBe(true);
    expect(actingBudget(room.state).actions).toBe(0);
    room.handle(aid, { type: "encounter_undo" });
    const r = room.state.combatants["rider"]!;
    expect(hasStatus(r.statuses, "Riding")).toBe(false);
    expect(r.pos).toEqual({ grid: "square", x: 0, y: 0 });
    expect(actingBudget(room.state).actions).toBe(2);
    room.handle(aid, { type: "encounter_redo" });
    const r2 = room.state.combatants["rider"]!;
    expect(hasStatus(r2.statuses, "Riding")).toBe(true);
    expect(r2.pos).toEqual({ grid: "square", x: 1, y: 0 });
    expect(actingBudget(room.state).actions).toBe(0);
  });

  test("cross-contamination-free: a Riding pair never lights up the Jockey menu (checkJockeyMenuLegality rejects it)", () => {
    // Seed a Riding/Ridden pair directly (no dice, mirrors Jockey's attachedArena precedent).
    const room = new EncounterRoom({ encounterId: `enc-ride-${Math.random()}`, initial: emptyEncounter("enc-ride", "enc-ride", "2d-square"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: ridePilot() } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: allyMech() } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "rider", to: { grid: "square", x: 0, y: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "ally", to: { grid: "square", x: 1, y: 0 } } });
    const steps = rideAttachSteps(room.state, "rider", "ally");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_resolved", actorId: aid, steps, kind: "ride" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "rider" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_jockey_menu", actor: "rider", choice: "distract" } });
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });
});

describe("EncounterRoom — Ride-Dismount (allied-mech-riding Phase 3)", () => {
  /** An on-foot PC pilot (the rider). */
  function ridePilot(id = "rider"): Combatant {
    return {
      id, kind: "pilot", name: "Rider",
      base: { maxHp: 7, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, hull: 1, maxStructure: undefined, maxStress: undefined, allegiance: "pc" },
      current: { hp: 7, heat: 0, structure: 0, stress: 0 },
      statuses: [],
    };
  }

  /** A friendly PC mech-scale combatant — a willing ally (same-side, `kind: "mech"`). */
  function allyMech(id = "ally"): Combatant {
    return {
      id, kind: "mech", name: "Ally",
      base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, hull: 1, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc" },
      current: { hp: 10, heat: 0, structure: 4, stress: 4 },
      statuses: [],
    };
  }

  /**
   * A 2d-square arena with `rider` already co-located onto `ally` at (5,5) — the pair is
   * seeded directly via {@link rideAttachSteps} + a bare `apply_resolved` (mirrors the Ride
   * block's own cross-contamination test precedent), NOT a real `request_ride` round-trip, so
   * rider's Full-action budget stays untouched (2 of 2) for the dismount tests to spend
   * themselves — a real Ride attach would leave nothing to spend and the pc-only side (no
   * npc combatant here) can't cheaply cycle a fresh round to refresh it. (5,5) is picked, not
   * (0,0)/(1,0), so all 8 of `ally`'s neighbors stay in-bounds (`0 <= x,y < 17`, the default
   * `mapRadius`-derived extent) for the boxed-in scene below.
   */
  function riddenArena(): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({
      encounterId: `enc-ride-dismount-${Math.random()}`,
      initial: emptyEncounter("enc-ride-dismount", "enc-ride-dismount", "2d-square"),
      dice: scriptedDiceSource([]),
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: ridePilot() } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: allyMech() } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "rider", to: { grid: "square", x: 4, y: 5 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "ally", to: { grid: "square", x: 5, y: 5 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "rider" } });
    const steps = rideAttachSteps(room.state, "rider", "ally");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_resolved", actorId: aid, steps, kind: "ride" } });
    return { room, aid, a };
  }

  test("DISMOUNTs onto an adjacent free cell — clears Riding/Ridden, charges the Full action, spends ZERO movement budget", () => {
    const { room, aid } = riddenArena();
    const moveBefore = actingBudget(room.state).move;
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride_dismount", actor: "rider", at: { grid: "square", x: 6, y: 6 } } });
    const r = room.state.combatants["rider"]!;
    const m = room.state.combatants["ally"]!;
    expect(hasStatus(r.statuses, "Riding")).toBe(false);
    expect(hasStatus(m.statuses, "Ridden")).toBe(false);
    expect(r.pos).toEqual({ grid: "square", x: 6, y: 6 });
    expect(actingBudget(room.state).actions).toBe(0); // Full action — the whole 2-point budget.
    expect(actingBudget(room.state).move).toBe(moveBefore); // untouched — a plain assignment, never move_token.
  });

  test("REJECTS a non-adjacent cell", () => {
    const { room, aid, a } = riddenArena();
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride_dismount", actor: "rider", at: { grid: "square", x: 12, y: 12 } } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Riding")).toBe(true);
    expect(actingBudget(room.state).actions).toBe(2); // untouched — rejected before any spend.
    expect(a.last("encounter_command_rejected")).toBeDefined();
  });

  test("REJECTS when boxed in — every adjacent cell occupied (RAW: 'if there are no free spaces, you cannot DISMOUNT')", () => {
    const { room, aid, a } = riddenArena();
    // Surround ally's (and the co-located rider's) shared cell (5,5) on all 8 neighbors
    // (2d-square's own neighbor count, `world.test.ts`).
    const neighbors = [
      { x: 4, y: 4 }, { x: 5, y: 4 }, { x: 6, y: 4 },
      { x: 4, y: 5 }, { x: 6, y: 5 },
      { x: 4, y: 6 }, { x: 5, y: 6 }, { x: 6, y: 6 },
    ];
    neighbors.forEach((to, i) => {
      const blocker = ridePilot(`blocker${i}`);
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: blocker } });
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: `blocker${i}`, to: { grid: "square", ...to } } });
    });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride_dismount", actor: "rider", at: { grid: "square", x: 6, y: 6 } } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Riding")).toBe(true); // still mounted — DISMOUNT refused.
    expect(actingBudget(room.state).actions).toBe(2); // untouched — rejected before any spend.
    const rejection = a.last("encounter_command_rejected");
    expect(rejection).toBeDefined();
    expect(rejection!.reason).toContain("no free adjacent space");
  });

  test("stunned-action-wall-bypass: a Down-and-Out rider's request_ride_dismount is REJECTED — still Riding, budget untouched (RAW p.77/p.78)", () => {
    const { room, aid, a } = riddenArena();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "rider", status: "Down and Out", expiry: { kind: "until_removed" } } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride_dismount", actor: "rider", at: { grid: "square", x: 6, y: 6 } } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Riding")).toBe(true); // untouched — the dismount never resolved
    expect(actingBudget(room.state).actions).toBe(2); // untouched — rejected before any spend.
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Stunned");
  });

  test("undo round-trips: request_ride_dismount → undo restores Riding/Ridden, the rider's prior position, and the action budget; redo re-applies all three", () => {
    const { room, aid } = riddenArena();
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_ride_dismount", actor: "rider", at: { grid: "square", x: 6, y: 6 } } });
    expect(hasStatus(room.state.combatants["rider"]!.statuses, "Riding")).toBe(false);
    expect(actingBudget(room.state).actions).toBe(0);
    room.handle(aid, { type: "encounter_undo" });
    const r = room.state.combatants["rider"]!;
    expect(hasStatus(r.statuses, "Riding")).toBe(true);
    expect(r.pos).toEqual({ grid: "square", x: 5, y: 5 });
    expect(actingBudget(room.state).actions).toBe(2);
    room.handle(aid, { type: "encounter_redo" });
    const r2 = room.state.combatants["rider"]!;
    expect(hasStatus(r2.statuses, "Riding")).toBe(false);
    expect(r2.pos).toEqual({ grid: "square", x: 6, y: 6 });
    expect(actingBudget(room.state).actions).toBe(0);
  });
});

describe("EncounterRoom — A2-finish variable damage-type prompt round-trip", () => {
  const variableMech = (id: string): Combatant => ({
    id, kind: "mech", name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
      weapons: [{ id: "w_var", name: "Variable Cannon", damage: { count: 1, sides: 6, bonus: 0, type: "variable" }, ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  });

  test("a variable weapon prompts the attacker; the re-submitted choice resolves", () => {
    const room = new EncounterRoom({ encounterId: "enc-var", initial: emptyEncounter("enc-var", "enc-var"), dice: scriptedDiceSource([15, 4, 15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [variableMech("atk"), variableMech("def")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // First submit: no damage-type choice → the room prompts the attacker.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_var", accuracy: 0 } });
    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.promptId).toBe("damage_type:w_var");
    // Re-submit with the recorded choice → resolves with that type.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_var", accuracy: 0, choices: { "damage_type:w_var": "energy" } },
    });
    const res = room.retainedLog().filter((e) => e.tier === "resolution");
    const dmg = res.flatMap((e) => e.steps).find((s) => s.op === "damage");
    expect(dmg && dmg.op === "damage" && dmg.dtype).toBe("energy");
  });
});

// ── (a2b) action-activation intents — the `action` kind through the room ────────

/**
 * Local literals for `cb_overpower_caliber` / `mw_concussion_missiles` / "Stay of Execution"
 * rather than reads out of `packs/core-rulebook`, so this `EncounterRoom` test stays hermetic:
 * it exercises the ENGINE room-level mechanism, not content faithfulness (the pack's own entry tests
 * cover that). Passed in as the room's `overlay` constructor arg (`this.overlay` — the SAME
 * loaded overlay both the attack and activate resolve paths read, `encounterRoom.ts`).
 */
const OVERPOWER_CALIBER_ROOM_ENTRY: OverlayEntry = {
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
const CONCUSSION_MISSILES_ROOM_ENTRY: OverlayEntry = {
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
const STAY_OF_EXECUTION_ROOM_ENTRY: OverlayEntry = {
  id: "Stay of Execution",
  effects: [
    {
      kind: "modifier",
      mod: {
        immunity: [
          { kind: "damage" },
          { kind: "status", name: "Impaired" },
          { kind: "status", name: "Exposed" },
          { kind: "status", name: "Shredded" },
          { kind: "status", name: "Slowed" },
          { kind: "status", name: "Immobilized" },
          { kind: "status", name: "Jammed" },
          { kind: "status", name: "Prone" },
          { kind: "status", name: "Stunned" },
          { kind: "status", name: "Lock On" },
        ],
      },
    },
    {
      kind: "triggered",
      on: "status",
      match: { family: "status", change: "lost" },
      effect: [{ op: "add_status", status: "Stunned", until: { kind: "turn", edge: "end", who: "target" }, target: "self" }],
    },
  ],
};
const OVERLAY_WITH_ROOM_FIXTURES = {
  ...SEED_OVERLAY,
  [OVERPOWER_CALIBER_ROOM_ENTRY.id]: OVERPOWER_CALIBER_ROOM_ENTRY,
  [CONCUSSION_MISSILES_ROOM_ENTRY.id]: CONCUSSION_MISSILES_ROOM_ENTRY,
  [STAY_OF_EXECUTION_ROOM_ENTRY.id]: STAY_OF_EXECUTION_ROOM_ENTRY,
};

describe("EncounterRoom — action-activation intents (Overpower Caliber, the `action` kind)", () => {
  /** An actor owning Overpower Caliber (cb_overpower_caliber) with its 1/round charge. */
  function overpowerActor(charge: number): Combatant {
    return {
      id: "atk",
      kind: "mech",
      name: "Overpowered",
      // `pilotEffectIds` frozen with the core bonus — the fixture must genuinely CARRY Overpower
      // Caliber, not just hold its 1/round resource charge, because the carrier-ownership wall
      // checks possession before any `request_activate` reaches this action.
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, allegiance: "pc", pilotEffectIds: ["cb_overpower_caliber"] },
      current: { hp: 20, heat: 0, resources: { overpower_caliber: charge } },
      statuses: [],
    };
  }

  function room2(charge: number): { room: EncounterRoom; aid: string } {
    const room = new EncounterRoom({ encounterId: "enc-act", initial: emptyEncounter("enc-act", "enc-act"), dice: scriptedDiceSource([]), overlay: OVERLAY_WITH_ROOM_FIXTURES });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [overpowerActor(charge), mech({ id: "def", name: "Defender", maxHp: 20, evasion: 8, armor: 0 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    return { room, aid };
  }

  test("a request_activate with the charge available resolves: consumes it + drops the target's HP", () => {
    const { room, aid } = room2(1);
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "atk", action: "cb_overpower_caliber", target: "def" },
    });
    // +1d6 flat (6) bonus damage → Defender 20 → 14; the charge consumed 1 → 0.
    expect(room.state.combatants["def"]!.current.hp).toBe(14);
    expect(room.state.combatants["atk"]!.current.resources?.overpower_caliber).toBe(0);
    // Lands in the retained log as a resolution.
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolution).toHaveLength(1);
    expect(resolution[0]!.kind).toBe("action");
  });

  test("a request_activate without the charge gates out: no state change, nothing logged", () => {
    const { room, aid } = room2(0);
    const hpBefore = room.state.combatants["def"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "atk", action: "cb_overpower_caliber", target: "def" },
    });
    expect(room.state.combatants["def"]!.current.hp).toBe(hpBefore);
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  test("the activation is undoable (the resolved steps self-invert)", () => {
    const { room, aid } = room2(1);
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "atk", action: "cb_overpower_caliber", target: "def" },
    });
    expect(room.state.combatants["def"]!.current.hp).toBe(14);
    room.handle(aid, { type: "encounter_undo" });
    // Undo restores the HP and the charge.
    expect(room.state.combatants["def"]!.current.hp).toBe(20);
    expect(room.state.combatants["atk"]!.current.resources?.overpower_caliber).toBe(1);
  });
});

// ── (a3) the E2 North Star — Concussion Missiles through the data path ──────────

/** An attacker carrying Concussion Missiles (the seed overlay weapon, on-hit save). */
function concussionAttacker(): Combatant {
  return {
    id: "atk",
    kind: "mech",
    name: "Reaper",
    base: {
      maxHp: 15,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      // The forced-save DC this attacker imposes (its frozen Lancer save target — a
      // hand-built base here, so the number is chosen, not derived; a real spawn reads it
      // off the frame/class data, `decisions/0163`).
      // 13 > the defender's save bonus (10), so a low d20 fails.
      saveTarget: 13,
      allegiance: "pc",
      weapons: [
        {
          id: "mw_concussion_missiles",
          name: "Concussion Missiles",
          damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
          ap: false,
          overkill: false,
          reliable: 0,
        },
      ],
    },
    current: { hp: 15, heat: 0 },
    statuses: [],
  };
}

describe("EncounterRoom — E2 North Star (Concussion Missiles atom path)", () => {
  test("a hit forces a Hull save; a failed save lands Impaired (target_next_turn_end), logged + replayable + undoable", () => {
    // The save-DC model: the DC is the **attacker's** frozen `saveTarget` (here 13); the
    // defender rolls `d20 + base.save` (= 10). With a scripted save d20=1 → 1 + 10 = 11 < 13
    // → FAIL → Impaired. This proves the full fail-branch through the *seed* overlay's
    // default-DC path (no explicit per-atom `dc`) — a model that used the DEFENDER's own save
    // bonus as the DC could never produce it.
    const room = new EncounterRoom({
      encounterId: "enc-ns",
      initial: emptyEncounter("enc-ns", "enc-ns"),
      dice: scriptedDiceSource([15, 4, 1]), // to-hit d20=15 (hit), damage d6=4, save d20=1 → fail
      overlay: OVERLAY_WITH_ROOM_FIXTURES,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [concussionAttacker(), mech({ id: "def", name: "Sunderheart", maxHp: 15, evasion: 8, armor: 0 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    const postDeploy = room.state;

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "mw_concussion_missiles", accuracy: 0 },
    });

    // The on-hit trigger fired: the recorded steps include the forced Hull `save`
    // (failed) followed by the `status_add` landing Impaired — proof the atom data
    // path ran end-to-end through the seed default-DC model.
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
    const ops = resolutions[0]!.steps.map((s) => s.op);
    expect(ops).toContain("to_hit");
    expect(ops).toContain("save");
    expect(ops).toContain("status_add");
    // The save step records the forced Hull save vs the attacker's saveTarget (13), failed.
    const save = resolutions[0]!.steps.find((s) => s.op === "save");
    expect(save).toMatchObject({ op: "save", actor: "def", against: "hull", dc: 13, result: "fail" });
    // Impaired landed on the defender with its target_next_turn_end expiry, sourced to atk.
    expect(room.state.combatants["def"]!.statuses).toEqual([
      { name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0, source: "atk" },
    ]);

    // The broadcast carried the resolved state, and replay reproduces it rules-free.
    expect(a.last("encounter_change")).toBeDefined();
    expect(room.replay(postDeploy).combatants["def"]!.current.hp).toBe(room.state.combatants["def"]!.current.hp);

    // Undo rewinds the whole resolution (HP + Impaired) byte-identically.
    const beforeHp = postDeploy.combatants["def"]!.current.hp;
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["def"]!.current.hp).toBe(beforeHp);
    expect(room.state.combatants["def"]!.statuses).toEqual([]);
  });

  test("an attack with a NON-overlay weapon fires no on-hit save (effects path is per-entity)", () => {
    // The fallback weapon has no overlay entry → no on-hit trigger. Only attack steps.
    const { room, aid } = arenaRoom([15, 4]);
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });
    const res = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(res).toHaveLength(1);
    expect(res[0]!.steps.some((s) => s.op === "save")).toBe(false);
  });

  test("the duration bus expires a target_next_turn_end status when the carrier's turn ends (eager-logged, on the play path)", () => {
    const room = new EncounterRoom({ encounterId: "enc-dur", initial: emptyEncounter("enc-dur", "enc-dur"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    // Two combatants; the defender carries Impaired with target_next_turn_end.
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    def.statuses = [{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "atk" }];
    for (const c of [mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 }), def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // atk takes (and ends) its turn → no expiry (def's status is target_next_turn_end
    // keyed to DEF, not atk). The end-of-turn hook keys on the unit that just ended.
    takeTurn(room, aid, "atk");
    expect(room.state.combatants["def"]!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "atk" }]);
    // def takes (and ends) its turn → the duration bus expires Impaired on `end_turn` (logged).
    takeTurn(room, aid, "def");
    expect(room.state.combatants["def"]!.statuses).toEqual([]);
    const expiry = room.retainedLog().filter((e) => e.kind === "status_expiry");
    expect(expiry).toHaveLength(1);
    expect(expiry[0]!.steps).toEqual([{ op: "status_remove", target: "def", status: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "atk" }]);

    // Undo rewinds the expiry (the status comes back, byte-identical).
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["def"]!.statuses).toEqual([{ name: "Impaired", expiry: { kind: "turn", edge: "end", who: "target" }, source: "atk" }]);
  });
});

// ── Stay of Execution ─────────────────────────────────────────────────────────────
//
// The two reserved read-sites (the damage-scope mitigate no-op + the status-application block)
// plus the `on_status_lost` seam, proven end-to-end through the real room. Delivery here is a GM
// `apply_status`, not the Quick Tech action.
describe("EncounterRoom — Stay of Execution (reactive-defenses-content P1, decisions/0055 seams + decisions/0060 point 3)", () => {
  test("SoE suppresses hp_delta ENTIRELY (IMMUNE, not a mitigated zero) and blocks a status add (Concussion Missiles' Impaired) at emission", () => {
    // to-hit d20=15 (hit, not a crit), damage d6=4 (irrelevant — immune suppresses it),
    // Hull save d20=1 (1 + 10 = 11 < the attacker's saveTarget 13 → FAIL → an Impaired
    // add is ATTEMPTED, then blocked at emission by SoE's status-scope immunity).
    const room = new EncounterRoom({
      encounterId: "enc-soe-1",
      initial: emptyEncounter("enc-soe-1", "enc-soe-1"),
      dice: scriptedDiceSource([15, 4, 1]),
      overlay: OVERLAY_WITH_ROOM_FIXTURES,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    for (const c of [concussionAttacker(), def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "apply_status", actorId: aid, combatantId: "def", status: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } },
    });
    const hp0 = room.state.combatants["def"]!.current.hp;

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "mw_concussion_missiles", accuracy: 0 },
    });

    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
    const steps = resolutions[0]!.steps;
    // No hp_delta step at all — the no-op RAW p.68 calls for ("never takes damage, even 0
    // damage") — never a mitigated-to-zero number.
    expect(steps.some((s) => s.op === "hp_delta")).toBe(false);
    expect(steps.find((s) => s.op === "damage")).toMatchObject({ op: "damage", immune: true });
    expect(room.state.combatants["def"]!.current.hp).toBe(hp0);
    // The forced save still rolled and FAILED (it's not damage), but the resulting
    // add_status was blocked at EMISSION — no `status_add` step, Impaired never lands.
    expect(steps.some((s) => s.op === "save")).toBe(true);
    expect(steps.some((s) => s.op === "status_add")).toBe(false);
    expect(room.state.combatants["def"]!.statuses.map((s) => s.name)).toEqual(["Stay of Execution"]);
  });

  test("SoE expires at the end of the carrier's next turn; its on_status_lost handler lands Stunned against the POST-removal state (decision 6) — Stunned expires one turn-end later", () => {
    const room = new EncounterRoom({ encounterId: "enc-soe-2", initial: emptyEncounter("enc-soe-2", "enc-soe-2"), dice: scriptedDiceSource([]), overlay: OVERLAY_WITH_ROOM_FIXTURES });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    // Cross-round alternation needs a hostile to alternate with, or a lone PC combatant can
    // never re-activate once the round flips to the NPC side.
    const foeBase = mech({ id: "foe", name: "Hostile", maxHp: 15, evasion: 8, armor: 0 });
    const foe: Combatant = { ...foeBase, kind: "npc", base: { ...foeBase.base, allegiance: "npc" } };
    for (const c of [def, foe]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "apply_status", actorId: aid, combatantId: "def", status: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } },
    });

    // def's turn ends → the duration bus expires SoE, THEN the on_status_lost handler
    // fires against the POST-removal state and lands Stunned —
    // proof the ordering lets Stunned land past SoE's own (by-then-gone) status-immunity.
    takeTurn(room, aid, "def");
    const names1 = room.state.combatants["def"]!.statuses.map((s) => s.name);
    expect(names1).not.toContain("Stay of Execution");
    expect(names1).toEqual(["Stunned"]);
    expect(room.state.combatants["def"]!.statuses.find((s) => s.name === "Stunned")?.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
    const kinds = room.retainedLog().map((e) => e.kind);
    expect(kinds).toContain("status_expiry");
    expect(kinds).toContain("status_lost_handler");

    // The hostile takes its (no-op) turn, then the round opens fresh — def can act again.
    takeTurn(room, aid, "foe");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } });

    // def's FOLLOWING turn ends → Stunned (also target_next_turn_end, from the instant it
    // landed) expires too — RAW's "until the end of their following turn."
    takeTurn(room, aid, "def");
    expect(room.state.combatants["def"]!.statuses).toEqual([]);
  });

  test("burn is nullified under Stay of Execution — the burn tick reads damage Immunity (closes decision 7b's pinned gap)", () => {
    // This test used to pin the opposite: the end-of-turn burn tick never read damage Immunity,
    // so SoE's "Immunity to all damage" did not stop it (decision 7b). The tick now reads it
    // through `nonAttackImmune` (`projects/pack-entry-rules-fixes.md` 2.C1).
    // Burn save: d20=1 + the `+0` floor (this fixture freezes no ENGINEERING axis) = 1 <
    // BURN_SAVE_DC (10) → a guaranteed FAIL, which would deal the marked burn (4) to HP.
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    def.current.burn = 4;
    const room = new EncounterRoom({ encounterId: "enc-soe-burn", initial: emptyEncounter("enc-soe-burn", "enc-soe-burn"), dice: scriptedDiceSource([1]), overlay: OVERLAY_WITH_ROOM_FIXTURES });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: def } });
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "apply_status", actorId: aid, combatantId: "def", status: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } },
    });
    const hp0 = room.state.combatants["def"]!.current.hp;

    takeTurn(room, aid, "def");

    // The save failed, but SoE's damage Immunity nullified the tick; the mark persists.
    expect(room.state.combatants["def"]!.current.hp).toBe(hp0);
    expect(room.state.combatants["def"]!.current.burn).toBe(4);
  });

  test("undo after SoE's expiry + Stunned-add walks back byte-identically, one log entry at a time", () => {
    const room = new EncounterRoom({ encounterId: "enc-soe-3", initial: emptyEncounter("enc-soe-3", "enc-soe-3"), dice: scriptedDiceSource([]), overlay: OVERLAY_WITH_ROOM_FIXTURES });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: def } });
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "apply_status", actorId: aid, combatantId: "def", status: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } },
    });
    takeTurn(room, aid, "def");
    expect(room.state.combatants["def"]!.statuses.map((s) => s.name)).toEqual(["Stunned"]);

    // The status_lost_handler resolution (Stunned's add) is the most recent log entry —
    // undo it first, then undo the status_expiry resolution that removed SoE.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["def"]!.statuses.some((s) => s.name === "Stunned")).toBe(false);
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["def"]!.statuses.map((s) => s.name)).toEqual(["Stay of Execution"]);
  });
});

// ── Resolver warnings wire-through ───────────────────────────────────────────────────────────────
//
// The wire round-trip — the room is the seam: `resolve()`'s advisory `warnings: string[]`
// (asserted at the resolver tier, `resolve.immunity.test.ts`) rides the referee's
// `ResolutionBroadcastRider` onto the room's `broadcastResolution`, and from there onto the
// per-socket `encounter_change.resolution.warnings`. This proves the REAL apply/broadcast path
// (not a mock): an IMMUNE/no-effect resolution's broadcast carries the warning, and a clean
// resolution's broadcast omits the field entirely (never an empty array).
describe("EncounterRoom — resolver warnings ride the encounter_change broadcast (resolver-warnings-wire-through Phase 1)", () => {
  test("an IMMUNE resolution's encounter_change broadcast carries resolution.warnings", () => {
    // SoE (damage-scope Immunity, `OVERLAY_WITH_ROOM_FIXTURES`) reuses the same fixture the
    // Stay of Execution suite above proves the IMMUNE no-op with — this test's claim is only
    // that the warning rides the WIRE, not the resolver-tier mechanic itself.
    const room = new EncounterRoom({
      encounterId: "enc-warnings-immune",
      initial: emptyEncounter("enc-warnings-immune", "enc-warnings-immune"),
      dice: scriptedDiceSource([15, 4, 1]),
      overlay: OVERLAY_WITH_ROOM_FIXTURES,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    for (const c of [concussionAttacker(), def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "apply_status", actorId: aid, combatantId: "def", status: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } },
    });

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "mw_concussion_missiles", accuracy: 0 },
    });

    const resolution = a.last("encounter_change")!.resolution!;
    expect(resolution.warnings).toBeDefined();
    expect((resolution.warnings as string[]).some((w) => w.includes("IMMUNE"))).toBe(true);
  });

  test("a clean (non-immune) resolution's encounter_change broadcast OMITS resolution.warnings — never an empty array", () => {
    const room = new EncounterRoom({
      encounterId: "enc-warnings-clean",
      initial: emptyEncounter("enc-warnings-clean", "enc-warnings-clean"),
      dice: scriptedDiceSource([15, 4]),
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 });
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    const resolution = a.last("encounter_change")!.resolution!;
    expect(resolution).toBeDefined();
    expect(resolution.warnings).toBeUndefined();
    expect("warnings" in resolution).toBe(false);
  });

  test("byte-stability: an IMMUNE resolution's forward-log entry is UNCHANGED by the warning it carries on the wire — warnings never enter ResolvedStep[] / the retained log (decisions/0113)", () => {
    // Mirrors `refereeForwardLogGolden.test.ts`'s own idiom (snapshot `retainedLog()` off
    // the room's real `handle` path) — the claim here is narrower and self-contained: a
    // resolution that DOES produce a `warnings` payload on the live broadcast leaves a
    // forward-log entry with EXACTLY the same shape (`tier`/`actorId`/`kind`/`steps`, no
    // `warnings` key) as one that doesn't. `ForwardLogEntry` (`packages/domain/src/
    // encounter/history.ts`) carries no `warnings` field — this is the runtime pin of that
    // static fact.
    const room = new EncounterRoom({
      encounterId: "enc-warnings-log-immune",
      initial: emptyEncounter("enc-warnings-log-immune", "enc-warnings-log-immune"),
      dice: scriptedDiceSource([15, 4, 1]),
      overlay: OVERLAY_WITH_ROOM_FIXTURES,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    for (const c of [concussionAttacker(), def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "apply_status", actorId: aid, combatantId: "def", status: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } },
    });
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "mw_concussion_missiles", accuracy: 0 },
    });

    // Sanity: this resolution DID carry a warning on the wire (otherwise the pin below is vacuous).
    const resolution = a.last("encounter_change")!.resolution!;
    expect(resolution.warnings).toBeDefined();

    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(1);
    const entry = resolutions[0]!;
    // Exact key set — `toEqual` (unlike `toMatchObject`) fails on an unexpected extra key,
    // so a future regression that leaks `warnings` onto the forward-log entry reddens here.
    expect(Object.keys(entry).sort()).toEqual(["actorId", "kind", "steps", "tier"]);
    expect("warnings" in entry).toBe(false);
    expect(entry).toMatchObject({ tier: "resolution", actorId: aid, kind: "attack" });
  });
});

describe("EncounterRoom — the resolution id correlates the two sockets (dice-land-before-reveal 3.1)", () => {
  /**
   * The whole chat-half gate rests on this one fact: the result card (bridged to the durable feed,
   * delivered over `/ws/game`) and the dice throw (driven off `encounter_change`, delivered over
   * `/ws/encounter`) must be recognizably the same roll. The two sockets have no ordering guarantee
   * between them and the client's `seq` is minted per-socket, so nothing before this could match
   * them. If these ids ever diverge the client silently holds every card for the full ceiling and
   * every test above still passes — which is why this is asserted directly rather than inferred.
   */
  test("the SAME id lands on encounter_change.resolution and on the bridged feed entry", () => {
    const feed = spyBridge();
    const room = new EncounterRoom({
      encounterId: "enc-resolution-id",
      initial: emptyEncounter("enc-resolution-id", "enc-resolution-id"),
      dice: scriptedDiceSource([15, 4]),
      feed,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 });
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    feed.commands.length = 0;
    a.received.length = 0;

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    const changes = a.received.filter((m) => m.type === "encounter_change" && m.resolution !== undefined);
    expect(changes).toHaveLength(1);
    expect(feed.resolutions).toHaveLength(1);
    const broadcastId = (changes[0] as { resolution: { id: string } }).resolution.id;
    expect(typeof broadcastId).toBe("string");
    expect(broadcastId.length).toBeGreaterThan(0);
    expect(feed.resolutions[0]!.resolutionId).toBe(broadcastId);
  });

  test("every socket sees the SAME id for one resolution — a per-recipient id would correlate nothing", () => {
    const feed = spyBridge();
    const room = new EncounterRoom({
      encounterId: "enc-resolution-id-fanout",
      initial: emptyEncounter("enc-resolution-id-fanout", "enc-resolution-id-fanout"),
      dice: scriptedDiceSource([15, 4]),
      feed,
    });
    const a = new FakeSocket();
    const b = new FakeSocket();
    const aid = room.join(a, "a");
    room.join(b, "b");
    const atk = mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 });
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    a.received.length = 0;
    b.received.length = 0;

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    const idFrom = (sock: FakeSocket): string =>
      (sock.received.find((m) => m.type === "encounter_change" && m.resolution !== undefined) as { resolution: { id: string } }).resolution.id;
    expect(idFrom(a)).toBe(idFrom(b));
  });

  test("two resolutions get DIFFERENT ids — a barrage's shots must not release each other's card", () => {
    const feed = spyBridge();
    const room = new EncounterRoom({
      encounterId: "enc-resolution-id-distinct",
      initial: emptyEncounter("enc-resolution-id-distinct", "enc-resolution-id-distinct"),
      dice: scriptedDiceSource([15, 4, 15, 4]),
      feed,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 });
    const def = mech({ id: "def", name: "Defender", maxHp: 40, evasion: 8, armor: 0 });
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    feed.commands.length = 0;
    for (let i = 0; i < 2; i++) {
      room.handle(aid, {
        type: "encounter_intent",
        intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
      });
    }
    expect(feed.resolutions).toHaveLength(2);
    expect(feed.resolutions[0]!.resolutionId).not.toBe(feed.resolutions[1]!.resolutionId);
  });
});

describe("EncounterRoom — resolver warnings ride the durable feed bridge (resolver-warnings-wire-through Phase 2)", () => {
  test("an IMMUNE resolution's bridged SystemFeedEntry.resolution carries warnings — the feed-persist path, not just the live broadcast", () => {
    // Mirrors the wire round-trip test's IMMUNE fixture above (Stay of Execution /
    // OVERLAY_WITH_ROOM_FIXTURES, scriptedDiceSource) but asserts what `this.feed.resolution(...)`
    // actually RECEIVES (captured by `spyBridge`), proving a reload/scrollback — which renders off
    // the persisted `SystemFeedEntry`, not the ephemeral broadcast — would still show the warning.
    const feed = spyBridge();
    const room = new EncounterRoom({
      encounterId: "enc-warnings-feed-immune",
      initial: emptyEncounter("enc-warnings-feed-immune", "enc-warnings-feed-immune"),
      dice: scriptedDiceSource([15, 4, 1]),
      overlay: OVERLAY_WITH_ROOM_FIXTURES,
      feed,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    for (const c of [concussionAttacker(), def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "apply_status", actorId: aid, combatantId: "def", status: "Stay of Execution", expiry: { kind: "turn", edge: "end", who: "target" } },
    });
    feed.commands.length = 0; // ignore the deploy/status-apply activity lines

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "mw_concussion_missiles", accuracy: 0 },
    });

    expect(feed.resolutions).toHaveLength(1);
    const res = feed.resolutions[0]!;
    expect(res.warnings).toBeDefined();
    expect((res.warnings as string[]).some((w) => w.includes("IMMUNE"))).toBe(true);
  });

  test("a clean (non-immune) resolution's bridged SystemFeedEntry.resolution OMITS warnings — never an empty array", () => {
    const feed = spyBridge();
    const room = new EncounterRoom({
      encounterId: "enc-warnings-feed-clean",
      initial: emptyEncounter("enc-warnings-feed-clean", "enc-warnings-feed-clean"),
      dice: scriptedDiceSource([15, 4]),
      feed,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 });
    const def = mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 });
    for (const c of [atk, def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    feed.commands.length = 0;

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    expect(feed.resolutions).toHaveLength(1);
    const res = feed.resolutions[0]!;
    expect(res.warnings).toBeUndefined();
    expect("warnings" in res).toBe(false);
  });
});

describe("EncounterRoom — burn ticks at END OF TURN with an ENGINEERING save (A6, on the play path)", () => {
  test("end_turn ticks the ENDING combatant's burn — save PASSES (ENGINEERING 10): clears, no damage", () => {
    // atk (ENGINEERING 10) has marked burn; burn ticks at the END of its turn, fired by the
    // room's `applyEndTurn` hook chain. The check reads the ENGINEERING axis it names
    // (`decisions/0163`) — it used to read the flat `base.save`, which held the save TARGET and
    // could not fail. With ENGINEERING 10 the check (d20 + 10 vs DC 10) always passes → the
    // mark clears, NO damage. The scripted d20 (any face) confirms it.
    const { room, aid } = arenaRoom(
      [1], // one d20 for the burn save (1 + 10 = 11 ≥ 10 → pass)
      mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 }),
      mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0, engineering: 10 }),
    );
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: {
        type: "apply_resolved",
        actorId: aid,
        kind: "mark_burn",
        steps: [{ op: "burn_set", target: "atk", burn: 3, prev: 0 }],
      },
    });
    expect(room.state.combatants["atk"]!.current.burn).toBe(3);
    const hpBefore = room.state.combatants["atk"]!.current.hp;

    // atk activates then ends its turn: its burn ticks on `end_turn` (the ENGINEERING save).
    takeTurn(room, aid, "atk");

    // Save passed → mark cleared, no damage.
    expect(room.state.combatants["atk"]!.current.hp).toBe(hpBefore);
    expect(room.state.combatants["atk"]!.current.burn ?? 0).toBe(0);
    // The burn tick is itself a recorded resolution in the log, carrying the save step.
    const burnTicks = room.retainedLog().filter((e) => e.tier === "resolution" && e.kind === "burn_tick");
    expect(burnTicks).toHaveLength(1);
    expect(burnTicks[0]!.steps?.some((s) => s.op === "save" && (s as { against?: string }).against === "engineering")).toBe(true);
  });

  test("end_turn ticks the ENDING combatant's burn — save FAILS (save 0): deals damage, mark persists", () => {
    // An axis-less attacker fails the ENGINEERING check (d20 1 + the `+0` floor = 1 < DC 10) → it takes
    // the marked burn as damage and the mark PERSISTS.
    const lowSave = mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 });
    const room = new EncounterRoom({
      encounterId: "enc-burn-fail",
      initial: emptyEncounter("enc-burn-fail", "enc-burn-fail"),
      dice: scriptedDiceSource([1]), // d20 = 1 → fail
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [lowSave, mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "apply_resolved", actorId: aid, kind: "mark_burn", steps: [{ op: "burn_set", target: "atk", burn: 3, prev: 0 }] },
    });
    takeTurn(room, aid, "atk");

    // Save failed → atk took 3 burn (15 → 12) and the mark persists.
    expect(room.state.combatants["atk"]!.current.hp).toBe(12);
    expect(room.state.combatants["atk"]!.current.burn).toBe(3);
  });

  test("end_turn off a combatant with no burn is a plain end (no tick)", () => {
    const { room, aid } = arenaRoom([15, 4]);
    takeTurn(room, aid, "atk");
    // No burn anywhere → no burn_tick resolution appended.
    expect(room.retainedLog().filter((e) => e.kind === "burn_tick")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(15);
  });
});

// ── (b) real-ws two-client integration ────────────────────────────────────────

import { Hono } from "hono";
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";
import type { EncounterClientMessage } from "@lancer-vtt/shared";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";

/** Poll a predicate until true (or time out) — the ws is async, so we settle on it. */
async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/**
 * Server-authoritative identity: the encounter socket never self-assigns an id — it
 * presents a reclaim **token** in `encounter_join`, the server verifies it via
 * `world.game.slotForToken` and binds the socket to the verified slot id (which IS
 * the `actorId`). We boot a gated world with a few
 * distinct slots + seeded tokens so two clients bind to two DISTINCT slots. The
 * slots are `gm`-role so the ownership gate (ON in the world path) doesn't get in
 * the way — this section proves the broadcast/identity binding, NOT ownership
 * (which `ownershipGate.integration.test.ts` covers).
 */
const WS_TOKENS = { a: "tok-a", b: "tok-b", c: "tok-c", d: "tok-d" } as const;

const wsStore = InMemoryWorldStore.fixture({
  session: {
    state: {
      schemaVersion: 1,
      id: "g",
      name: "Real-WS Test",
      passwordHash: null,
      tableScene: { kind: "narrative" },
      savedRulings: {},
      backdrop: null,
      slots: {
        a: { id: "a", name: "A", role: "gm", viewState: { activeBanner: null } },
        b: { id: "b", name: "B", role: "gm", viewState: { activeBanner: null } },
        c: { id: "c", name: "C", role: "gm", viewState: { activeBanner: null } },
        d: { id: "d", name: "D", role: "gm", viewState: { activeBanner: null } },
      },
    },
    tokens: { ...WS_TOKENS },
  },
});

// A live (random) dice source so the attack proof can't be pinned — exactly like the
// production singleton — so we guarantee a hit by giving the target evasion 0 below.

/**
 * A real `WebSocket` client of the live encounter room. Records every decoded
 * server message and exposes the welcome's assigned actor id + the latest raw
 * encounter state it reconciled to. Presents its token in `encounter_join` on open.
 */
class WsClient {
  readonly received: EncounterServerMessage[] = [];
  actorId: string | null = null;
  private readonly ws: WebSocket;

  constructor(url: string, encounterId: string, token: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener("open", () => {
      this.ws.send(encode({ type: "encounter_join", encounterId, token }));
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = decode<EncounterServerMessage>(String(ev.data));
      this.received.push(msg);
      if (msg.type === "encounter_welcome") this.actorId = msg.you.id;
    });
  }

  send(msg: Parameters<typeof encode>[0]): void {
    this.ws.send(encode(msg));
  }

  /** The latest raw encounter state this client has seen (from welcome or a change). */
  latestState() {
    for (let i = this.received.length - 1; i >= 0; i--) {
      const m = this.received[i]!;
      if (m.type === "encounter_change" || m.type === "encounter_welcome") {
        return m.state as ReturnType<typeof emptyEncounter>;
      }
    }
    return undefined;
  }

  get joined(): boolean {
    return this.actorId !== null;
  }

  close(): void {
    this.ws.close();
  }
}

let world: WorldRooms;
let server: ReturnType<typeof Bun.serve>;
let url: string;

beforeAll(async () => {
  world = await WorldRooms.boot(wsStore);
  const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
  const app = new Hono();

  // The encounter ws handler — hello-gated: `encounter_join { token }` verifies the token and
  // binds the socket to the verified slot before resolving the room. Mirrors `index.ts`
  // verbatim (per-connection `let id`/`let room` capture).
  app.get(
    WS_ENCOUNTER_PATH,
    upgradeWebSocket(() => {
      let room: EncounterRoom | undefined;
      let socket: RoomSocket | undefined;
      let id: string | undefined;
      return {
        onMessage(evt, ws) {
          let msg: EncounterClientMessage;
          try {
            msg = decode<EncounterClientMessage>(String(evt.data));
          } catch {
            return;
          }
          if (msg.type === "encounter_join") {
            if (room !== undefined) return;
            const slotId = msg.token === "" ? undefined : world.game.slotForToken(msg.token);
            if (slotId === undefined) {
              ws.send(encode({ type: "encounter_reject", reason: msg.token === "" ? "missing_token" : "bad_token" }));
              ws.close();
              return;
            }
            room = world.resolveEncounter(msg.encounterId);
            socket = { send: (d) => ws.send(d) };
            id = room.join(socket, slotId);
            return;
          }
          if (room === undefined || id === undefined) return;
          void Promise.resolve(room.handle(id, msg, socket)).catch(() => {});
        },
        onClose() {
          if (room !== undefined && id !== undefined) room.leave(id, socket);
        },
      };
    }),
  );

  server = Bun.serve({ port: 0, fetch: app.fetch, websocket } as Parameters<typeof Bun.serve>[0]);
  url = `ws://localhost:${server.port}${WS_ENCOUNTER_PATH}`;
});

afterAll(() => {
  server.stop(true);
});

describe("EncounterRoom — two clients, one encounter (real ws)", () => {
  test("B observes A's command broadcast live", async () => {
    // Distinct encounterId per test (registry is a module-level singleton).
    const encId = "real-ws-1";
    const A = new WsClient(url, encId, WS_TOKENS.a);
    const B = new WsClient(url, encId, WS_TOKENS.b);

    await waitFor(() => A.joined && B.joined);
    // The room binds each socket to its verified slot id.
    expect(A.actorId).toBe("a");
    expect(B.actorId).toBe("b");
    expect(A.actorId).not.toBe(B.actorId);
    // Both joined the SAME room id.
    const aWelcome = A.received.find((m) => m.type === "encounter_welcome");
    expect(aWelcome && aWelcome.type === "encounter_welcome" && aWelcome.encounterId).toBe(encId);

    // A adds a combatant and sets its HP (the wire envelope carries no actorId — the
    // server attributes by the bound slot).
    A.send({
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: A.actorId!, combatant: mech({ id: "c1", name: "Everest" }) },
    });
    await waitFor(() => B.latestState()?.combatants["c1"] !== undefined);

    A.send({
      type: "encounter_command", seq: 1,
      command: { type: "set_hp", actorId: A.actorId!, combatantId: "c1", hp: 4 },
    });
    // B sees the HP change live — purely from A's broadcast, no local edit.
    await waitFor(() => B.latestState()?.combatants["c1"]?.current.hp === 4);
    expect(B.latestState()!.combatants["c1"]!.current.hp).toBe(4);

    A.close();
    B.close();
  });

  test("B observes A's ATTACK resolution live (HP drop) — multiplayer acceptance", async () => {
    // The multiplayer proof: A sends an attack INTENT; the authority
    // resolves it (rolls its own dice) and broadcasts; B sees the target's HP drop
    // live, purely from the broadcast. The world uses a live random dice source, so we
    // pin a guaranteed HIT by giving the target evasion 0 — any d20 + 0 bonus ≥ 0 hits,
    // so the fallback 1d6 always deals ≥ 1 damage.
    const encId = "real-ws-attack";
    const A = new WsClient(url, encId, WS_TOKENS.a);
    const B = new WsClient(url, encId, WS_TOKENS.b);
    await waitFor(() => A.joined && B.joined);

    // A deploys attacker + a guaranteed-hittable target (evasion 0, 20 HP).
    A.send({
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: A.actorId!, combatant: mech({ id: "atk", name: "Attacker", maxHp: 20, evasion: 8, armor: 0 }) },
    });
    A.send({
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: A.actorId!, combatant: mech({ id: "def", name: "Defender", maxHp: 20, evasion: 0, armor: 0 }) },
    });
    await waitFor(() => B.latestState()?.combatants["def"]?.current.hp === 20);

    // A sends the attack INTENT (not a resolved command — the authority resolves it).
    A.send({
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    // B sees the Defender's HP drop live — the resolved broadcast, no local resolve.
    await waitFor(() => (B.latestState()?.combatants["def"]?.current.hp ?? 20) < 20);
    const defHp = B.latestState()!.combatants["def"]!.current.hp;
    expect(defHp).toBeLessThan(20);
    expect(defHp).toBeGreaterThanOrEqual(14); // fallback 1d6 (1..6), no armor.

    A.close();
    B.close();
  });

  test("doors headline (decision 1 pin): opening a door repaints cover/LoS + reveals Hidden for EVERY connected client, purely off the ordinary broadcast", async () => {
    // The room-level proof: B issues no command at all — it only observes A's
    // `set_door_state` broadcast — so any effect B sees can only have come from the real room
    // pipeline (reducer → hooks → broadcast), never a direct call into a pure seam. This is
    // the "no bespoke recompute eventing" pin: cover/LoS is a live query over whatever state
    // gets pushed, and the hide-sweep rides the SAME broadcast as the door toggle itself.
    const encId = "real-ws-door";
    const A = new WsClient(url, encId, WS_TOKENS.a);
    const B = new WsClient(url, encId, WS_TOKENS.b);
    await waitFor(() => A.joined && B.joined);

    const door: Combatant = {
      id: "door", kind: "object", name: "Door", pos: { grid: "square", x: 1, y: 0 },
      base: {
        maxHp: 10, armor: 2, evasion: 5, edef: 0, speed: 0, size: 1, 
        maxStructure: undefined, maxStress: undefined,
        objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard", door: true },
        allegiance: "npc",
      },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
    const attacker: Combatant = { ...mech({ id: "atk", name: "Attacker" }), pos: { grid: "square", x: 0, y: 0 } };
    const ambusherBase = mech({ id: "amb", name: "Ambusher" });
    const ambusher: Combatant = {
      ...ambusherBase,
      kind: "npc",
      base: { ...ambusherBase.base, allegiance: "npc" },
      pos: { grid: "square", x: 2, y: 0 },
      statuses: [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }],
    };

    for (const c of [attacker, door, ambusher]) {
      A.send({ type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: A.actorId!, combatant: c } });
    }
    await waitFor(() => B.latestState()?.combatants["amb"] !== undefined);

    // Baseline, computed over the WIRE state B actually received (never a direct call
    // bypassing the room): the shut door fully blocks LoS (`blocksSight`, like any other
    // wall — `terrain.test.ts`'s "a SHUT door contributes exactly like any other wall");
    // the ambusher still Hidden.
    const before = B.latestState()!;
    const losBefore = terrainVisibility({
      space: worldFor(before), terrain: before.terrain,
      from: [{ grid: "square", x: 0, y: 0 }], to: [{ grid: "square", x: 2, y: 0 }],
      edges: before.edges, combatants: before.combatants,
    });
    expect(losBefore.visible).toBe(false);
    expect(hasStatus(before.combatants["amb"]!.statuses, HIDDEN_STATUS)).toBe(true);

    // GM opens the door — a single manual command over the real ws.
    A.send({ type: "encounter_command", seq: 1, command: { type: "set_door_state", actorId: A.actorId!, unit: "door", open: true } });

    // B — a THIRD PARTY who issued no command — sees BOTH the door's "Open" status AND
    // the ambusher's Hidden clear, purely from A's broadcast.
    await waitFor(() => !hasStatus(B.latestState()?.combatants["amb"]?.statuses ?? [], HIDDEN_STATUS));
    const afterOpen = B.latestState()!;
    expect(afterOpen.combatants["door"]!.statuses.some((s) => s.name === "Open")).toBe(true);
    const losAfterOpen = terrainVisibility({
      space: worldFor(afterOpen), terrain: afterOpen.terrain,
      from: [{ grid: "square", x: 0, y: 0 }], to: [{ grid: "square", x: 2, y: 0 }],
      edges: afterOpen.edges, combatants: afterOpen.combatants,
    });
    expect(losAfterOpen).toEqual({ visible: true, cover: "none" });

    // Shutting chains NOTHING — no auto-Hide for anybody, even though the
    // ambusher is once again fully blocked-from-sight; LoS still repaints back to blocked.
    A.send({ type: "encounter_command", seq: 1, command: { type: "set_door_state", actorId: A.actorId!, unit: "door", open: false } });
    await waitFor(() => B.latestState()?.combatants["door"]?.statuses.some((s) => s.name === "Open") === false);
    const afterShut = B.latestState()!;
    expect(hasStatus(afterShut.combatants["amb"]!.statuses, HIDDEN_STATUS)).toBe(false);
    const losAfterShut = terrainVisibility({
      space: worldFor(afterShut), terrain: afterShut.terrain,
      from: [{ grid: "square", x: 0, y: 0 }], to: [{ grid: "square", x: 2, y: 0 }],
      edges: afterShut.edges, combatants: afterShut.combatants,
    });
    expect(losAfterShut.visible).toBe(false);

    A.close();
    B.close();
  });

  test("two encounters are isolated — a command in one is not seen in the other", async () => {
    const C = new WsClient(url, "real-ws-2", WS_TOKENS.c);
    const D = new WsClient(url, "real-ws-3", WS_TOKENS.d);
    await waitFor(() => C.joined && D.joined);

    C.send({
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: C.actorId!, combatant: mech({ id: "only-in-C", name: "Lancer" }) },
    });
    await waitFor(() => C.latestState()?.combatants["only-in-C"] !== undefined);

    // D is in a different room: a beat later it still has no such combatant.
    await new Promise((r) => setTimeout(r, 50));
    expect(D.latestState()?.combatants["only-in-C"]).toBeUndefined();

    C.close();
    D.close();
  });
});

// ── (a4) A5 action-economy enforcement + Overwatch + meltdown through the room ──────

/** Start the attacker's turn so the A5 economy is live for `atk`. */
function startAtkTurn(room: EncounterRoom, aid: string): void {
  // arenaRoom deploys atk + def (both PC-side mechs). `activate_unit` binds the A5 budget
  // to the activating unit (`resetBudgetForActor`) and refills its 2 action points. atk is on
  // the opening PC side, alive, and un-acted, so the activation is legal.
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
}

describe("EncounterRoom — A5 action-economy enforcement", () => {
  test("a SECOND standard action is REJECTED (over budget) — the budget-rejection proof", () => {
    // Two attacks scripted; the budget only affords the first (a Quick = 1 point, of 2,
    // and an attack costs 1, so two attacks need 2 points — affordable. To prove the
    // rejection we spend the budget down first via two attacks (2 points), then a THIRD
    // is over budget). d20=15 hits, 1d6=4 each.
    // The attacker carries a synthetic `actionAllowances: { skirmish: 2 }` override so
    // repeating Skirmish twice isn't ITSELF blocked by the once-per-turn ledger — this test
    // isolates the point BUDGET wall; the once-per-turn wall has its own proof below.
    const { room, aid } = arenaRoom([15, 4, 15, 4], undefined, mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0, actionAllowances: { skirmish: 2 } }));
    startAtkTurn(room, aid); // atk's turn, 2 action points.

    const attack = () =>
      room.handle(aid, {
        type: "encounter_intent",
        // The mech defender declines to Brace — this test is about the attacker's action
        // budget, not the defender's reaction, so skip the brace prompt.
        intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, choices: { "brace:def": "decline" } },
      });

    attack(); // point 1 spent
    expect(actingBudget(room.state).actions).toBe(1);
    attack(); // point 2 spent
    expect(actingBudget(room.state).actions).toBe(0);
    const hpAfterTwo = room.state.combatants["def"]!.current.hp;

    // A THIRD attack is over budget → rejected. No dice drawn, no HP change.
    attack();
    expect(actingBudget(room.state).actions).toBe(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(hpAfterTwo);
  });

  test("an OUT-OF-TURN standard action is REJECTED", () => {
    const { room, aid } = arenaRoom([15, 4]);
    startAtkTurn(room, aid); // atk's turn.
    // def attacks on atk's turn — out of turn → rejected (no HP change on atk).
    const atkHp = room.state.combatants["atk"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, accuracy: 0 },
    });
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp);
  });

  test("the action spend is bundled with the resolution and undone together", () => {
    const { room, aid } = arenaRoom([15, 4]);
    startAtkTurn(room, aid);
    room.handle(aid, {
      type: "encounter_intent",
      // The mech defender declines to Brace (this test is about the action spend, not the reaction).
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, choices: { "brace:def": "decline" } },
    });
    expect(actingBudget(room.state).actions).toBe(1); // 1 point spent
    expect(room.state.combatants["def"]!.current.hp).toBe(11);
    // Undo the resolution → BOTH the HP and the spent point are restored (one batch).
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["def"]!.current.hp).toBe(15);
    expect(actingBudget(room.state).actions).toBe(2);
  });

  // ── Once-per-turn action enforcement — through the full room pipeline ──

  test("a SECOND Skirmish the same turn is REJECTED — once per turn, distinct from the budget wall (a Quick action still remains)", () => {
    const { room, aid } = arenaRoom([15, 4]);
    startAtkTurn(room, aid); // atk's turn, 2 action points.

    const attack = () =>
      room.handle(aid, {
        type: "encounter_intent",
        intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, choices: { "brace:def": "decline" } },
      });

    attack(); // 1st Skirmish resolves — 1 of 2 action points spent.
    expect(actingBudget(room.state).actions).toBe(1);
    expect(actingBudget(room.state).actionUses?.skirmish).toBe(1);
    const hpAfterFirst = room.state.combatants["def"]!.current.hp;

    // A 2nd Skirmish this turn is rejected by the once-per-turn ledger — NOT the point budget
    // (a Quick action still remains, unlike the sibling "over budget" proof above).
    attack();
    expect(actingBudget(room.state).actions).toBe(1); // unchanged — rejected before any spend
    expect(room.state.combatants["def"]!.current.hp).toBe(hpAfterFirst); // no further damage
  });

  test("a DIFFERENT second action (Skirmish then Boost) IS legal when points allow", () => {
    const { room, aid } = arenaRoom([15, 4]);
    startAtkTurn(room, aid);
    const moveBefore = actingBudget(room.state).move;

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, choices: { "brace:def": "decline" } },
    });
    expect(actingBudget(room.state).actions).toBe(1);

    // Boost is a DIFFERENT action id — its own once-per-turn slot, untouched by the Skirmish
    // recorded above — so it's legal even though Skirmish was just used this turn.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "boost", actorId: aid, combatantId: "atk" } });
    expect(actingBudget(room.state).actions).toBe(0);
    expect(actingBudget(room.state).move).toBeGreaterThan(moveBefore);
    expect(actingBudget(room.state).actionUses?.skirmish).toBe(1);
    expect(actingBudget(room.state).actionUses?.boost).toBe(1);
  });
});

/** A positioned arena: atk at (0,0); def at footprint distance `d` from it. */
function positionedArena(dice: number[], defDist: number): { room: EncounterRoom; aid: string } {
  const room = new EncounterRoom({ encounterId: "enc-ow", initial: emptyEncounter("enc-ow", "enc-ow", "2d-hex"), dice: scriptedDiceSource(dice) });
  const a = new FakeSocket();
  const aid = room.join(a, "a");
  for (const c of [mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 }), mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 })]) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
  // Place atk at origin, def `defDist` away along the q-axis.
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
  room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { q: defDist, r: 0, s: -defDist } } });
  return { room, aid };
}

describe("EncounterRoom — A5 Overwatch reaction", () => {
  test("an Overwatch reaction by the NON-active combatant in threat range resolves + spends its reaction", () => {
    // def at distance 1 (in melee threat). atk's turn; def Overwatches atk (out of turn,
    // but a reaction is allowed). d20=15 hits, 1d6=4.
    const { room, aid } = positionedArena([15, 4], 1);
    startAtkTurn(room, aid); // atk's turn.
    const atkHp = room.state.combatants["atk"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      // atk (the mech target of def's Overwatch) declines to Brace against the reaction-attack —
      // this test is about def's Overwatch reaction spend, not atk's Brace.
      intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, accuracy: 0, reaction: true, choices: { "brace:atk": "decline" } },
    });
    // The reaction RESOLVED out of turn (atk took damage), and def's reaction is spent.
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp - 4);
    expect(room.state.activation.reactionSlot["def"]).toBe(0);
    // The active actor's action points are untouched (a reaction is not an action point).
    expect(actingBudget(room.state).actions).toBe(2);
  });

  test("an Overwatch against a target OUT of threat range is REJECTED", () => {
    const { room, aid } = positionedArena([15, 4], 3); // def 3 away — out of melee threat.
    startAtkTurn(room, aid);
    const atkHp = room.state.combatants["atk"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, accuracy: 0, reaction: true },
    });
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp); // no damage
  });

  test("a second Overwatch in the same round is REJECTED (reaction already spent)", () => {
    const { room, aid } = positionedArena([15, 4, 15, 4], 1);
    startAtkTurn(room, aid);
    const overwatch = () =>
      room.handle(aid, {
        type: "encounter_intent",
        intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, accuracy: 0, reaction: true },
      });
    overwatch(); // spends def's reaction
    const hpAfterFirst = room.state.combatants["atk"]!.current.hp;
    overwatch(); // no reaction left → rejected
    expect(room.state.combatants["atk"]!.current.hp).toBe(hpAfterFirst);
  });

  test("reveal-on-reaction: a Hidden Overwatcher is revealed once its reaction-attack resolves (raw-fidelity-sweep item 6 — confirms the EXISTING attack-reveal path already covers Overwatch, since it IS an attack)", () => {
    const room = new EncounterRoom({ encounterId: "enc-ow-reveal", initial: emptyEncounter("enc-ow-reveal", "enc-ow-reveal", "2d-hex"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const def: Combatant = { ...mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 }), statuses: [{ name: HIDDEN_STATUS, expiry: { kind: "until_removed" } }] };
    for (const c of [mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 }), def]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { q: 1, r: 0, s: -1 } } }); // adjacent (threat 1)
    startAtkTurn(room, aid);
    expect(hasStatus(room.state.combatants["def"]!.statuses, HIDDEN_STATUS)).toBe(true);
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, accuracy: 0, reaction: true, choices: { "brace:atk": "decline" } },
    });
    expect(room.state.combatants["atk"]!.current.hp).toBeLessThan(15); // the Overwatch landed
    expect(hasStatus(room.state.combatants["def"]!.statuses, HIDDEN_STATUS)).toBe(false); // and revealed def
  });

  test("los-attack-hard-enforcement Phase 2: an Overwatch reaction across a sight-blocking edge wall is REJECTED; clearing the wall LANDS it (decisions/0103)", () => {
    // def (non-active) at distance 1 (in melee/threat-1 range, RAW's own default) holds a
    // Range-10 rifle — REAL range data, so `checkAttackLoS`'s reach-unknown carve-out doesn't
    // stand the gate down (unlike the fallback-strike `mech()` fixtures this describe block uses
    // elsewhere, which carry no weapons at all). An edge wall between the two adjacent hexes
    // fully blocks the sightline, isolating the Overwatch LoS gate as the only thing that can
    // reject here — distance 1 stays within both the Overwatch threat range AND the rifle's reach
    // throughout.
    const owGunner = (id: string, pos: { q: number; r: number; s: number }, withRifle: boolean): Combatant =>
      ({
        id, kind: "mech", name: id, pos: { grid: "hex", ...pos },
        base: {
          maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
          weapons: withRifle
            ? [{ id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] }]
            : [],
        },
        current: { hp: 20, heat: 0 }, statuses: [],
      });

    const room = new EncounterRoom({
      encounterId: "enc-ow-los",
      initial: emptyEncounter("enc-ow-los", "enc-ow-los", "2d-hex"),
      dice: scriptedDiceSource([15, 4]), // ONE landing reaction's draws (to-hit, damage).
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [owGunner("atk", { q: 0, r: 0, s: 0 }, false), owGunner("def", { q: 1, r: 0, s: -1 }, true)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    startAtkTurn(room, aid); // atk's turn.
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_edge", actorId: aid, a: hexCell(0, 0, 0), b: hexCell(1, 0, -1), edge: { blocksSight: true } },
    });

    const atkHp = room.state.combatants["atk"]!.current.hp;
    // Blocked sightline → REJECTED before any dice, reaction NOT spent.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, weapon: "w_rifle", accuracy: 0, reaction: true },
    });
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp);
    expect(room.state.activation.reactionSlot["def"]).not.toBe(0);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("line of sight");

    // Clear the wall → the SAME Overwatch now lands, proving the wall was the cause.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_edge", actorId: aid, a: hexCell(0, 0, 0), b: hexCell(1, 0, -1), edge: {} } });
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, weapon: "w_rifle", accuracy: 0, reaction: true, choices: { "brace:atk": "decline" } },
    });
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp - 4);
    expect(room.state.activation.reactionSlot["def"]).toBe(0);
  });
});

// ── Disengage ────────────────────────────────────────────────────────────────

describe("EncounterRoom — Disengage (movement-engagement Phase 3)", () => {
  test("request_disengage charges a Full action (2 points) and lands Disengaged (target_next_turn_end)", () => {
    const { room, aid } = arenaRoom([]);
    startAtkTurn(room, aid);
    expect(actingBudget(room.state).actions).toBe(2);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_disengage", actor: "atk" } });
    expect(actingBudget(room.state).actions).toBe(0);
    expect(room.state.combatants["atk"]!.statuses).toEqual([
      { name: "Disengaged", expiry: { kind: "turn", edge: "end", who: "target" }, source: "atk" },
    ]);
  });

  test("Disengaged expires at the carrier's OWN turn end (duration bus, zero new machinery)", () => {
    const { room, aid } = arenaRoom([]);
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_disengage", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Disengaged")).toBe(true);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Disengaged")).toBe(false);
  });

  test("idempotent: an already-Disengaged actor's request_disengage lands zero steps and charges nothing", () => {
    const { room, aid } = arenaRoom([]);
    startAtkTurn(room, aid);
    // Stamp Disengaged directly (a GM manual apply, or a prior Disengage this session) — the
    // room's resolveDisengage must see zero steps from `disengageSteps` and skip the fold
    // entirely, so NO action points are spent on the no-op attempt.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "atk", status: "Disengaged", expiry: { kind: "turn", edge: "end", who: "target" } } });
    expect(actingBudget(room.state).actions).toBe(2); // the manual apply_status is a free GM stamp
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_disengage", actor: "atk" } });
    expect(actingBudget(room.state).actions).toBe(2); // unchanged — no re-charge on the idempotent no-op
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  /** A positioned hex arena for the reaction-gate proof: atk & def, `defDist` apart. */
  function disengageArena(dice: number[], defDist: number): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: `enc-disengage-${defDist}-${dice.length}`, initial: emptyEncounter("enc-disengage", "enc-disengage", "2d-hex"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 }), mech({ id: "def", name: "Defender", maxHp: 15, evasion: 8, armor: 0 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "def", to: { q: defDist, r: 0, s: -defDist } } });
    return { room, aid, a };
  }

  test("a reaction attack (Overwatch) TARGETING a Disengaged combatant is REJECTED before any dice", () => {
    // def at distance 1 (in melee threat) — in range, so ONLY the Disengaged gate can be
    // rejecting this (an out-of-range reject would be a false proof).
    const { room, aid, a } = disengageArena([], 1);
    startAtkTurn(room, aid); // atk's turn, 2 action points.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_disengage", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Disengaged")).toBe(true);
    const atkHp = room.state.combatants["atk"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "def", target: { kind: "unit", id: "atk" }, accuracy: 0, reaction: true },
    });
    // No dice were drawn (an empty scripted source would throw if the resolver tried), no damage,
    // and def's reaction was never spent (still open — a categorically DIFFERENT rejection than
    // an out-of-range or already-spent Overwatch).
    expect(room.state.combatants["atk"]!.current.hp).toBe(atkHp);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("Disengaged");
  });

  test("Brace-on-hit is unaffected: an ordinary (non-reaction) attack against a Disengaged defender still offers/resolves Brace normally", () => {
    // d20=15 (+0 = 15 ≥ evasion 8 → hit), fallback 1d6 = 4. The reaction-gate is scoped to
    // `request_attack && reaction` — Brace's decline is folded into the SAME ordinary attack's
    // resolution, never a separate reaction-attack intent, so it never even reaches that gate.
    const { room, aid } = arenaRoom([15, 4]);
    startAtkTurn(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "def", status: "Disengaged", expiry: { kind: "turn", edge: "end", who: "target" } } });
    const defHp = room.state.combatants["def"]!.current.hp;
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0, choices: { "brace:def": "decline" } },
    });
    // Resolved normally — the Disengaged defender's own reaction offer/decline flow is untouched.
    expect(room.state.combatants["def"]!.current.hp).toBeLessThan(defHp);
  });

  test("Engaged persists on hostile adjacency while Disengaged (resolved decision 6 — NOT suppressed)", () => {
    // atk (PC mech) & foe (NPC) placed footprint-adjacent via move_token, so the post-move
    // adjacency recomputer (`engagementRecomputer`) has already landed Engaged on BOTH before
    // this test even starts a turn.
    const room = new EncounterRoom({ encounterId: "enc-disengage-engaged", initial: emptyEncounter("enc-disengage-engaged", "enc-disengage-engaged", "2d-hex"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const atk = mech({ id: "atk", name: "Attacker", maxHp: 15, evasion: 8, armor: 0 });
    const foeBase = mech({ id: "foe", name: "Hostile", maxHp: 15, evasion: 8, armor: 0 });
    const foe: Combatant = { ...foeBase, kind: "npc", base: { ...foeBase.base, allegiance: "npc" } };
    for (const c of [atk, foe]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "foe", to: { q: 1, r: 0, s: -1 } } }); // adjacent
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Engaged")).toBe(true);
    expect(hasStatus(room.state.combatants["foe"]!.statuses, "Engaged")).toBe(true);

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_disengage", actor: "atk" } });
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Disengaged")).toBe(true);
    // Engaged is UNTOUCHED — Disengage scopes to movement + reaction-provocation, never the
    // adjacency status or its ranged Difficulty; the recomputer stays Disengage-blind by design.
    expect(hasStatus(room.state.combatants["atk"]!.statuses, "Engaged")).toBe(true);
    expect(hasStatus(room.state.combatants["foe"]!.statuses, "Engaged")).toBe(true);
  });

  test("an NPC combatant can Disengage through the same request_disengage path", () => {
    // `activeSide` pre-flipped to "npc" — an NPC-only fixture otherwise can't `activate_unit`
    // (strict alternation blocks it: the default `activeSide` is "pc"). Mirrors the identical
    // idiom in the Recharge describe block below.
    const s = emptyEncounter("enc-disengage-npc", "enc-disengage-npc", "2d-square");
    const npcSide: EncounterState = { ...s, activation: { ...s.activation, activeSide: "npc" } };
    const room = new EncounterRoom({ encounterId: "enc-disengage-npc", initial: npcSide, dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const gruntBase = mech({ id: "n1", name: "Grunt", maxHp: 10, evasion: 8, armor: 0 });
    const grunt: Combatant = { ...gruntBase, kind: "npc", base: { ...gruntBase.base, allegiance: "npc" } };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: grunt } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "n1" } });
    expect(actingBudget(room.state).actions).toBe(2);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_disengage", actor: "n1" } });
    expect(actingBudget(room.state).actions).toBe(0);
    expect(hasStatus(room.state.combatants["n1"]!.statuses, "Disengaged")).toBe(true);
  });
});

describe("EncounterRoom — A5 reactor meltdown (countdown tick @ turn START + BURST-2 blast @ turn END, shutdown-bootup-selfdestruct Phase 3 decision 7)", () => {
  // The countdown TICKS at `activate_unit` (turn START), but detonation is checked at `end_turn`
  // (turn END) — RAW's stress-table meltdown says "the reactor goes critical at the end of your
  // next turn", so detonating at turn start is half a turn too early. Every test below therefore
  // drives BOTH activate_unit AND end_turn, and a countdown that reaches 0 on activation is
  // asserted to SURVIVE until that same turn ends.

  /** A positioned arena where `M` carries a meltdown countdown and `T` sits in BURST 2. */
  function meltdownArena(dice: number[], countdown: number, targetDist: number): { room: EncounterRoom; aid: string } {
    const room = new EncounterRoom({ encounterId: "enc-melt", initial: emptyEncounter("enc-melt", "enc-melt", "2d-hex"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const m = mech({ id: "M", name: "Melter", maxHp: 20, evasion: 8, armor: 0 });
    m.base.maxStructure = 4; m.base.maxStress = 4;
    m.current.structure = 4; m.current.stress = 4;
    m.current.resources = { [MELTDOWN_RESOURCE]: countdown };
    const t = mech({ id: "T", name: "Target", maxHp: 20, evasion: 8, armor: 0 });
    // No HASE axis on this fixture, so `saveBonusFor` lands on its RAW `+0` floor (`:1090`)
    // and the scripted d20 governs the AGILITY save outright (vs DC 10). This used to be a
    // `base.save = 0` override; the field is gone (`decisions/0163`) and the +0 is now the
    // fixture's honest bonus rather than a pin over an auto-passing +10.
    for (const c of [m, t]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "M", to: { q: 0, r: 0, s: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "T", to: { q: targetDist, r: 0, s: -targetDist } } });
    return { room, aid };
  }

  test("the countdown TICKS at M's turn START, and neither activate_unit NOR end_turn detonates while > 0", () => {
    // M (PC-side), countdown 2. Activate M to start its turn → meltdown ticks to 1 on the
    // `activate_unit` start-of-turn hook chain; still no blast. Ending the turn (the
    // detonation-check point) ALSO doesn't fire — the countdown is 1, not 0.
    const { room, aid } = meltdownArena([], 2, 1);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    expect(room.state.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(1);
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
    const ticks = room.retainedLog().filter((e) => e.kind === "meltdown_tick");
    expect(ticks.length).toBeGreaterThanOrEqual(1);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
    expect(room.retainedLog().filter((e) => e.kind === "meltdown_blast")).toHaveLength(0);
  });

  test("a countdown ticked to 0 on activate_unit SURVIVES that turn (no blast until end_turn) — Phase 3 decision 7, the timing correction", () => {
    // countdown 1 → ticks to 0 on activate_unit. No blast yet — the mech is very much still
    // standing through the rest of its own turn; detonating here, at activation, would be half
    // a turn too early.
    const { room, aid } = meltdownArena([], 1, 2);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    expect(room.state.combatants["M"]!.current.resources![MELTDOWN_RESOURCE]).toBe(0);
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
    expect(room.retainedLog().filter((e) => e.kind === "meltdown_blast")).toHaveLength(0);
  });

  test("that SAME turn's end_turn DETONATES: M destroyed, BURST-2 target takes 4d6 (failed save) — RAW-exact 'end of your next turn'", () => {
    // countdown 1 → ticks to 0 on activate_unit (survives, per the test above) → end_turn
    // fires the detonation check → blast. T at distance 2 (in BURST 2). Dice: d20=1
    // (fail agility save), 4d6 = 3,3,3,3 = 12 full damage. T: 20 → 8.
    const { room, aid } = meltdownArena([1, 3, 3, 3, 3], 1, 2);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false); // still alive mid-turn
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(room.state.combatants["T"]!.current.hp).toBe(8);
    const blasts = room.retainedLog().filter((e) => e.kind === "meltdown_blast");
    expect(blasts).toHaveLength(1);
  });

  test("a target OUTSIDE BURST 2 is unharmed by the (now end-of-turn) meltdown blast", () => {
    // T at distance 3 — out of range. countdown 1 → ticks to 0 on activation, detonates on
    // end_turn; no save/damage rolled for T.
    const { room, aid } = meltdownArena([], 1, 3);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(room.state.combatants["T"]!.current.hp).toBe(20); // untouched
  });

  test("undo after end_turn's detonation restores M's countdown at 0 and reverses the whole turn's hooks in ONE call (outcome batching, decisions/0100)", () => {
    // An undo-reversibility spot-check on the end-of-turn detonation resolution (distinct from
    // `meltdown.test.ts`'s pure-resolver round-trip — this drives the real room's
    // applyCommand/history stack across BOTH the tick and the blast resolutions). The
    // detonation is followed by its OWN wreck-conversion entry (the vaporized melter's
    // unplace), and the WHOLE end_turn hook chain (tick + blast + wreck-conversion follow-up)
    // is bracketed into ONE composite undo unit — so walking the death back is a SINGLE undo:
    // pos restored AND Destroyed/Vaporized cleared together.
    const { room, aid } = meltdownArena([], 1, 3);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
    expect(room.state.combatants["M"]!.pos).toBeNull(); // the conversion unplaced the vaporized melter.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["M"]!.pos).not.toBeNull();
    expect(room.state.combatants["M"]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
  });
});

describe("EncounterRoom — npc-turn-control Phase 3: Recharge (discharge-on-fire + start-of-turn tick)", () => {
  /**
   * A placed NPC carrying one Recharge-4+ weapon; `discharged` seeds `current.affordanceState`,
   * the ONE discharge ledger since `affordance-table` Phase 3.1 deleted `current.discharged`. The
   * argument stays a key set for fixture brevity; the ledger entry it builds is exactly what
   * `applyResolved`'s `discharge_set` case writes.
   */
  const rechargeNpc = (id: string, x: number, discharged?: Record<string, true>): Combatant =>
    ({
      id,
      kind: "npc",
      name: id,
      pos: { grid: "square", x, y: 0 },
      base: {
        maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc",
        weapons: [
          {
            id: "w_recharge_rifle", name: "Recharge Rifle", instanceId: "npc:0",
            damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, recharge: 4,
            range: [{ kind: "range", val: 5 }],
          },
        ],
      },
      current: {
        hp: 20,
        heat: 0,
        ...(discharged !== undefined
          ? { affordanceState: Object.fromEntries(Object.keys(discharged).map((k) => [k, { discharged: true }])) }
          : {}),
      },
      statuses: [],
    });

  /** A fresh square arena with `activeSide` pre-flipped to "npc" — so an NPC-only fixture can `activate_unit` directly (strict alternation otherwise blocks it: the default `activeSide` is "pc"). */
  function npcSideArena(id: string): EncounterState {
    const s = emptyEncounter(id, id, "2d-square");
    return { ...s, activation: { ...s.activation, activeSide: "npc" } };
  }

  test("firing a Recharge-tagged weapon discharges it; the SAME shot fired again is REJECTED before any dice", () => {
    const room = new EncounterRoom({ encounterId: "enc-recharge-fire", initial: emptyEncounter("enc-recharge-fire", "enc-recharge-fire", "2d-square"), dice: scriptedDiceSource([15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [rechargeNpc("atk", 0), rechargeNpc("def", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // First shot: not yet discharged → RESOLVES, and marks the weapon discharged.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "npc:0", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["atk"]!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });

    // Second shot: discharged → REJECTED before any dice — no SECOND resolution, no further HP loss.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "npc:0", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1); // still just the one
    expect(room.state.combatants["def"]!.current.hp).toBe(16); // only the FIRST shot's 4 damage (20 − 4)
  });

  test("a weapon already discharged from a PAST turn is REJECTED even as a fresh shot (not scoped to the current Barrage)", () => {
    const room = new EncounterRoom({ encounterId: "enc-recharge-stale", initial: emptyEncounter("enc-recharge-stale", "enc-recharge-stale", "2d-square"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [rechargeNpc("atk", 0, { "npc:0": true }), rechargeNpc("def", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "npc:0", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(20);
  });

  test("undoing the fire refunds the discharge (the weapon is usable again)", () => {
    // TWO shots' worth of draws: the first (which gets undone) and the re-fire after undo.
    const room = new EncounterRoom({ encounterId: "enc-recharge-undo", initial: emptyEncounter("enc-recharge-undo", "enc-recharge-undo", "2d-square"), dice: scriptedDiceSource([15, 4, 15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [rechargeNpc("atk", 0), rechargeNpc("def", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "npc:0", accuracy: 0 } });
    expect(room.state.combatants["atk"]!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["atk"]!.current.affordanceState).toBeUndefined();
    // And the weapon is legal to fire again post-undo (the retained forward log is append-only —
    // undo reverses STATE, not the log — so this SECOND shot lands as a SECOND resolution entry).
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "npc:0", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(2);
    expect(room.state.combatants["atk"]!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });
  });

  test("tickRecharge at start-of-turn: a roll >= the target clears the discharged weapon (a real activate_unit hand-chain hook)", () => {
    const room = new EncounterRoom({ encounterId: "enc-recharge-tick-clear", initial: npcSideArena("enc-recharge-tick-clear"), dice: scriptedDiceSource([4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: rechargeNpc("atk", 0, { "npc:0": true }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    // The sparse-absent convention: clearing the last flag drops the table entirely.
    expect(room.state.combatants["atk"]!.current.affordanceState).toBeUndefined();
    const ticks = room.retainedLog().filter((e) => e.kind === "recharge");
    expect(ticks).toHaveLength(1);
  });

  test("tickRecharge at start-of-turn: a roll < the target leaves it discharged", () => {
    const room = new EncounterRoom({ encounterId: "enc-recharge-tick-fail", initial: npcSideArena("enc-recharge-tick-fail"), dice: scriptedDiceSource([3]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: rechargeNpc("atk", 0, { "npc:0": true }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    expect(room.state.combatants["atk"]!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });
    // Still eager-logged (the roll happened, zero steps or not) — visibility over the automatic tick.
    const ticks = room.retainedLog().filter((e) => e.kind === "recharge");
    expect(ticks).toHaveLength(1);
  });

  test("affordance-table Phase 2: the WHOLE weapon-Recharge A/B reading ONLY current.affordanceState — fire, discharged, rejected, start-of-turn roll clears", () => {
    // The Phase 2 acceptance check, as one uninterrupted room-tier round trip. Every assertion here
    // reads `current.affordanceState` and NOTHING else: the write (`applyResolved`'s `discharge_set`
    // mirror, Phase 1.4), the pre-dice gate (`checkWeaponRecharge`, moved 2.1), and the start-of-turn
    // roll (`resolveRecharge`, moved 2.2). It went in while `current.discharged` was still written
    // beside the ledger, precisely so it would survive Phase 3.1's deletion of that map unchanged —
    // which it did.
    //
    // Dice are fully scripted (15 to hit, 4 damage, then a 4 for the recharge roll against the
    // weapon's own 4+ target), so no arm here can be masked by a draw going the other way.
    const room = new EncounterRoom({ encounterId: "enc-recharge-ledger", initial: npcSideArena("enc-recharge-ledger"), dice: scriptedDiceSource([15, 4, 4, 15, 4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [rechargeNpc("atk", 0), rechargeNpc("def", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    const ledger = () => room.state.combatants["atk"]!.current.affordanceState;
    expect(ledger()).toBeUndefined(); // pristine — no entry at all, not a `{discharged: false}` residue

    // FIRE → the ledger carries the discharge, keyed by the weapon's INSTANCE key.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "npc:0", accuracy: 0 } });
    expect(ledger()).toEqual({ "npc:0": { discharged: true } });
    expect(room.state.combatants["def"]!.current.hp).toBe(16);

    // SECOND FIRE → rejected pre-dice off that ledger entry; nothing resolved, no further damage.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "npc:0", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["def"]!.current.hp).toBe(16);
    expect(ledger()).toEqual({ "npc:0": { discharged: true } }); // and the rejection changed nothing

    // START OF TURN → the one d6 (4 ≥ the weapon's 4+) clears the entry off the SAME ledger.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    expect(room.retainedLog().filter((e) => e.kind === "recharge")).toHaveLength(1);
    expect(ledger()).toBeUndefined(); // cleared to genuine absence — the entry is DROPPED, not left `{}`

    // And the weapon fires again FOR REAL — asserted as damage landing, not as a log count: the
    // `activate_unit` hand-chain above logs resolutions of its own (the recharge apply among them),
    // so a resolution-entry count here would be measuring the turn-start chain, not this shot.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "npc:0", accuracy: 0 } });
    expect(room.state.combatants["def"]!.current.hp).toBe(12); // a SECOND 4 damage — the gate genuinely reopened
    expect(ledger()).toEqual({ "npc:0": { discharged: true } }); // and the re-fire re-discharged it
  });

  test("affordance-table Phase 2: a roll BELOW the target leaves the ledger entry standing — the clear tracks the roll, it isn't unconditional", () => {
    const room = new EncounterRoom({ encounterId: "enc-recharge-ledger-fail", initial: npcSideArena("enc-recharge-ledger-fail"), dice: scriptedDiceSource([3]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: rechargeNpc("atk", 0, { "npc:0": true }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    expect(room.state.combatants["atk"]!.current.affordanceState).toEqual({ "npc:0": { discharged: true } });
    // The tick still logs (Phase 2.2's explicit constraint: the roll and its "still discharged"
    // line are unchanged by the ledger move) — count only the recharge entries, never the whole
    // log's length, which grows on every command. The wording itself is pinned one tier down, in
    // `packages/rules`' `recharge.test.ts`, where `resolveRecharge`'s warnings are in reach.
    expect(room.retainedLog().filter((e) => e.kind === "recharge")).toHaveLength(1);
  });

  test("a carrier whose discharge is hand-seeded straight onto affordanceState (never earned by a fire) is REJECTED", () => {
    // Written in Phase 2 as the discriminating arm — back when both ledgers were written, this was
    // the only one that could say WHICH the gate read, and it reddened when `checkWeaponRecharge`
    // was pointed back at `current.discharged` (measured). Phase 3.1 deleted that map, so it no
    // longer discriminates; it is kept as the hand-seeded (rather than fire-earned) fixture arm.
    const room = new EncounterRoom({ encounterId: "enc-recharge-only-ledger", initial: emptyEncounter("enc-recharge-only-ledger", "enc-recharge-only-ledger", "2d-square"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const bare = rechargeNpc("atk", 0);
    const ledgerOnly: Combatant = { ...bare, current: { ...bare.current, affordanceState: { "npc:0": { discharged: true as const } } } };
    for (const c of [ledgerOnly, rechargeNpc("def", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "npc:0", accuracy: 0 } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["def"]!.current.hp).toBe(20); // no damage — the gate read the ledger
  });

  test("the start-of-turn roll clears a hand-seeded affordanceState discharge", () => {
    // The `resolveRecharge` twin of the arm above (Phase 2.2 — one ledger for weapons and actions
    // alike), likewise hand-seeded rather than fire-earned.
    const room = new EncounterRoom({ encounterId: "enc-recharge-only-ledger-tick", initial: npcSideArena("enc-recharge-only-ledger-tick"), dice: scriptedDiceSource([4]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const bare = rechargeNpc("atk", 0);
    const ledgerOnly: Combatant = { ...bare, current: { ...bare.current, affordanceState: { "npc:0": { discharged: true as const } } } };
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: ledgerOnly } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    expect(room.retainedLog().filter((e) => e.kind === "recharge")).toHaveLength(1); // the roll HAPPENED — the gate saw it discharged
    expect(room.state.combatants["atk"]!.current.affordanceState).toBeUndefined(); // and cleared it
  });

  test("tickRecharge is a true no-op (no die drawn, nothing logged) for a mech, or an NPC with nothing discharged", () => {
    const room = new EncounterRoom({ encounterId: "enc-recharge-noop", initial: emptyEncounter("enc-recharge-noop", "enc-recharge-noop", "2d-square"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mech({ id: "M", name: "Mech" }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: rechargeNpc("N", 5) } }); // nothing discharged
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "M" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "N" } });
    expect(room.retainedLog().filter((e) => e.kind === "recharge")).toHaveLength(0);
  });
});

// ── (c) the encounter → game feed bridge ─────────────────────────────────────

/** A spy feed bridge capturing every resolution + command line + decision card/teardown the room emits. */
function spyBridge(): EncounterFeedBridge & {
  resolutions: Array<{ actorId: string; resolutionId: string; steps: unknown[]; kind?: string; names: Record<string, string>; text: string; warnings?: string[] }>;
  commands: Array<{ actorId: string; label: string; detail?: string }>;
  decisions: Array<{ payload: Omit<GameDecisionMessage, "type">; target: DirectiveTarget }>;
  decisionsResolved: Array<{ promptId: string; target: DirectiveTarget }>;
  decisionOutcomes: Array<{ text: string; slotId?: string }>;
} {
  const resolutions: Array<{ actorId: string; resolutionId: string; steps: unknown[]; kind?: string; names: Record<string, string>; text: string }> = [];
  const commands: Array<{ actorId: string; label: string; detail?: string }> = [];
  const decisions: Array<{ payload: Omit<GameDecisionMessage, "type">; target: DirectiveTarget }> = [];
  const decisionsResolved: Array<{ promptId: string; target: DirectiveTarget }> = [];
  const decisionOutcomes: Array<{ text: string; slotId?: string }> = [];
  return {
    resolutions,
    commands,
    decisions,
    decisionsResolved,
    decisionOutcomes,
    resolution: (r) => resolutions.push(r),
    command: (c) => commands.push(c),
    decision: (payload, target) => decisions.push({ payload, target }),
    decisionResolved: (promptId, target) => decisionsResolved.push({ promptId, target }),
    decisionOutcome: (o) => decisionOutcomes.push(o),
  };
}

describe("EncounterRoom — feed bridge (Phase 3)", () => {
  test("a manual command bridges a prettified `command` activity line", () => {
    const feed = spyBridge();
    const room = new EncounterRoom({ encounterId: "enc-feed-cmd", feed });
    const a = new FakeSocket();
    const aid = room.join(a, "gm");
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: aid, combatant: mech({ id: "c1", name: "Everest One" }) },
    });
    expect(feed.commands).toEqual([{ actorId: "gm", label: "Deployed unit", detail: "Everest One" }]);
  });

  test("a Tier-1 lifecycle command (activate_unit) bridges its activity line", () => {
    const feed = spyBridge();
    const room = new EncounterRoom({ encounterId: "enc-feed-life", feed });
    const a = new FakeSocket();
    const aid = room.join(a, "gm");
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "add_combatant", actorId: aid, combatant: mech({ id: "c1", name: "Saladin" }) },
    });
    feed.commands.length = 0; // drop the deploy line; assert the lifecycle line
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "c1" } });
    expect(feed.commands).toEqual([{ actorId: "gm", label: "Activated unit", detail: "Saladin" }]);
  });

  test("a rejected command bridges NOTHING (the hook fires only on a clean apply)", () => {
    const feed = spyBridge();
    const room = new EncounterRoom({ encounterId: "enc-feed-reject", feed });
    const a = new FakeSocket();
    const aid = room.join(a, "gm");
    // set_hp on a non-existent combatant — the reducer rejects it (no apply, no bridge).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aid, combatantId: "ghost", hp: 3 } });
    expect(feed.commands).toEqual([]);
  });

  test("a reducer-rejected command relays encounter_command_rejected (category 'illegal') to the originating socket only", () => {
    const room = new EncounterRoom({ encounterId: "enc-cmd-reject" });
    const a = new FakeSocket();
    const b = new FakeSocket();
    const aid = room.join(a, "a");
    room.join(b, "b");

    // set_hp on a non-existent combatant — the reducer hard-rejects it, and the issuer must
    // LEARN why: a rejection that is only logged and never relayed is the regression here.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_hp", actorId: aid, combatantId: "ghost", hp: 3 } });

    const rej = a.last("encounter_command_rejected")!;
    expect(rej).toBeDefined();
    expect(rej.category).toBe("illegal");
    expect(rej.reason).toContain("ghost");
    // Not a broadcast — the other socket hears nothing about a command it didn't issue.
    expect(b.last("encounter_command_rejected")).toBeUndefined();
  });

  test("an out-of-range attack intent relays encounter_command_rejected (category 'range') with the precise reason", () => {
    // A rifle (Range 5) attacker at (0,0) firing on a defender at (8,0) — distance 8, out of reach.
    // A weapon with no `range` data is intentionally ungated, so the fixture carries a real range.
    const gunner = (id: string, x: number, withRifle: boolean): Combatant =>
      ({
        id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
        base: {
          maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
          weapons: withRifle
            ? [{ id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] }]
            : [],
        },
        current: { hp: 20, heat: 0 },
        statuses: [],
      });

    const room = new EncounterRoom({
      encounterId: "enc-range-reject",
      initial: emptyEncounter("enc-range-reject", "enc-range-reject", "2d-square"),
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [gunner("atk", 0, true), gunner("def", 8, false)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_rifle", accuracy: 0 } });

    const rej = a.last("encounter_command_rejected")!;
    expect(rej).toBeDefined();
    expect(rej.category).toBe("range");
    expect(rej.reason).toMatch(/reach/);
  });

  test("an illegal Tier-1 lifecycle command (the referee-hooked command path) relays encounter_command_rejected too", () => {
    // activate_unit / end_turn / end_round / move_token / teleport_token / place_token / boost /
    // prepare / set_door_state take the encounter-specific `applyHookedCommand` path, NOT the
    // base `applyCommand` — so their rejection has its own relay site. A fresh room has nobody
    // mid-turn, so `end_turn` is an illegal transition.
    const room = new EncounterRoom({ encounterId: "enc-lifecycle-reject" });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mech({ id: "c1", name: "Saladin" }) } });

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "c1" } });

    const rej = a.last("encounter_command_rejected")!;
    expect(rej).toBeDefined();
    expect(rej.category).toBe("illegal");
    expect(rej.reason).toMatch(/turn/);
  });

  test("a resolution bridges a `resolution` card payload — steps + kind + name map — and NOT a command line", () => {
    const feed = spyBridge();
    // d20=15 (hit), fallback 1d6 = 4.
    const room = new EncounterRoom({
      encounterId: "enc-feed-res",
      initial: emptyEncounter("enc-feed-res", "enc-feed-res"),
      dice: scriptedDiceSource([15, 4]),
      feed,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "gm");
    for (const c of [mech({ id: "atk", name: "Attacker", maxHp: 15 }), mech({ id: "def", name: "Defender", maxHp: 15 })]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    feed.commands.length = 0; // ignore the two deploy lines

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 },
    });

    // Exactly one resolution card, stamped with the server-bound slot id, carrying the recorded
    // steps + the kind + a combatant-id → name map so COMMS can render the ResultCard.
    expect(feed.resolutions).toHaveLength(1);
    const res = feed.resolutions[0]!;
    expect(res.actorId).toBe("gm");
    expect(res.kind).toBe("attack");
    expect(res.steps.length).toBeGreaterThan(0);
    expect(res.names).toMatchObject({ atk: "Attacker", def: "Defender" });
    // The resolution is a CARD, not a command line — `apply_resolved` bypasses the command hook.
    expect(feed.commands).toEqual([]);
  });
});

// ── Barrage — sequential roll-as-you-assign ────────────────────────────────────────────────────

describe("EncounterRoom — Barrage (sequential request_barrage / end_attack)", () => {
  /** A placed Size-1 mech holding two Range-5 rifles (w1, w2). `weapons=false` → weaponless (fallback). */
  const barrager = (id: string, x: number, weapons = true): Combatant =>
    ({
      id,
      kind: "mech",
      name: id,
      pos: { grid: "square", x, y: 0 },
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        weapons: weapons
          ? [
              { id: "w1", name: "Rifle A", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
              { id: "w2", name: "Rifle B", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
            ]
          : [],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    });

  /** Splice an extra weapon (a Superheavy) onto a barrager's frozen loadout. */
  const withWeapon = (m: Combatant, w: object): Combatant => {
    (m.base.weapons as object[]).push(w);
    return m;
  };

  /** A barrager whose BOTH rifles carry the Ordnance tag (fire-window-gated). */
  const ordnanceBarrager = (id: string, x: number): Combatant => {
    const m = barrager(id, x);
    for (const w of m.base.weapons as Array<{ ordnance?: boolean }>) w.ordnance = true;
    return m;
  };

  /** An NPC target (no Brace round-trip — Brace is offered only to mech targets). */
  const target = (id: string, x: number): Combatant =>
    ({
      id, kind: "npc", name: id, pos: { grid: "square", x, y: 0 },
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
      current: { hp: 20, heat: 0 }, statuses: [],
    });

  function barrageRoom(dice: number[], combatants: Combatant[], id = "enc-barrage") {
    const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of combatants) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // Start the attacker's turn so the action-economy budget + lock are live.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    return { room, a, aid };
  }

  // Every shot names the Barrage's committed mounts (required on the opener since token-command-menu
  // 3.2; a continuation may repeat them). `barrager` freezes no `base.mounts`, so each rifle is its
  // own mount, keyed by its weapon id. `null` sends none (the weaponless fallback strike).
  const shot = (weapon: string, tgt: string, mounts: string[] | null = ["w1", "w2"]) =>
    ({ type: "request_barrage", attacker: "atk", weapon, target: { kind: "unit", id: tgt }, accuracy: 0, ...(mounts ? { mounts } : {}) }) as const;

  test("los-attack-hard-enforcement Phase 2: a barrage shot at a unit behind a sight-blocking wall is REJECTED — barrage never routed through the non-reaction gate's LoS check before this (decisions/0103)", () => {
    // atk (0,0) holds two Range-5 rifles; d1 (3,0) sits well within reach, but a wall on the
    // INTERMEDIATE cell (1,0) fully blocks the sightline — isolating the barrage LoS gate as
    // the only thing that can reject the opener shot here (range stays satisfied throughout).
    const { room, aid, a } = barrageRoom([15, 4], [barrager("atk", 0), target("d1", 3)]);
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 1, y: 0 }, terrain: customTerrainCell({ blocksSight: true }) },
    });
    const before = actingBudget(room.state).actions;

    // Blocked sightline → REJECTED before any dice: no resolution, no lock opened, no action
    // spent, HP untouched — a logged no-op.
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["d1"]!.current.hp).toBe(20);
    expect(activeAttack(room.state.activation)).toBe(null);
    expect(actingBudget(room.state).actions).toBe(before);
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("line of sight");

    // Clear the wall → the SAME opener shot now lands, proving the wall was the cause.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 1, y: 0 }, terrain: { tile: "open-ground" } } });
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    expect(room.state.combatants["d1"]!.current.hp).toBe(16); // 20 − 4
  });

  test("two shots resolve + broadcast SEPARATELY (two undo entries); the second auto-closes the lock", () => {
    const { room, aid } = barrageRoom([15, 4, 15, 5], [barrager("atk", 0), target("d1", 3), target("d2", 4)]);
    const before = actingBudget(room.state).actions;

    // Shot 1 (opener): charges the Full action, opens the lock recording w1 (w2 remains → stays open).
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    expect(room.state.combatants["d1"]!.current.hp).toBe(16); // 20 - 4
    expect(actingBudget(room.state).actions).toBe(before - 2); // ONE Full charge
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["w1"], ordnanceWindow: true }); // mid-attack

    // Shot 2 (continuation): no second charge; auto-closes (two weapons fired).
    room.handle(aid, { type: "encounter_intent", intent: shot("w2", "d2") });
    expect(room.state.combatants["d2"]!.current.hp).toBe(15); // 20 - 5
    expect(actingBudget(room.state).actions).toBe(before - 2); // still just the one Full charge
    expect(activeAttack(room.state.activation)).toBe(null); // auto-closed

    // Each shot is its OWN resolution entry (no concatenation).
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(2);
    expect(resolutions.every((r) => r.kind === "barrage")).toBe(true);
  });

  test("the opener + its continuation shot together count as ONE use of \"barrage\" (once-per-turn-action-enforcement, decisions/0052)", () => {
    const { room, aid } = barrageRoom([15, 4, 15, 5], [barrager("atk", 0), target("d1", 3), target("d2", 4)]);
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") }); // opener — records ONE use
    expect(actingBudget(room.state).actionUses?.barrage).toBe(1);
    room.handle(aid, { type: "encounter_intent", intent: shot("w2", "d2") }); // continuation — NOT a second use
    expect(actingBudget(room.state).actionUses?.barrage).toBe(1); // still just one
  });

  test("undo×2 walks the Barrage back SHOT-BY-SHOT and refunds the Full action", () => {
    const { room, aid } = barrageRoom([15, 4, 15, 5], [barrager("atk", 0), target("d1", 3), target("d2", 4)]);
    const before = actingBudget(room.state).actions;
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    room.handle(aid, { type: "encounter_intent", intent: shot("w2", "d2") });

    // undo₁ reverses shot 2 → back to mid-attack (weapon 1 stands), no refund yet.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["d2"]!.current.hp).toBe(20); // shot 2 reversed
    expect(room.state.combatants["d1"]!.current.hp).toBe(16); // shot 1 stands
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["w1"], ordnanceWindow: true }); // lock reopened
    expect(actingBudget(room.state).actions).toBe(before - 2); // Full not yet refunded

    // undo₂ reverses shot 1 → refunds the Full action and exits the lock.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["d1"]!.current.hp).toBe(20);
    expect(activeAttack(room.state.activation)).toBe(null);
    expect(actingBudget(room.state).actions).toBe(before); // Full refunded
  });

  test("a standard MOVE is allowed mid-attack-lock, but OVERCHARGE (an action) stays blocked", () => {
    const { room, a, aid } = barrageRoom([15, 4], [barrager("atk", 0), target("d1", 3)]);
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") }); // open the lock (w2 remains)
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["w1"], ordnanceWindow: true });

    // The standard move is DELIBERATELY allowed mid-lock — it's a move, not an action, so the
    // actor may walk between its shots. The lock survives the move untouched.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 1, y: 0 } } });
    expect(room.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 1, y: 0 }); // moved
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["w1"], ordnanceWindow: true }); // lock intact through the move

    // Overcharge — an ACTION — is still hard-rejected mid-attack (room gate).
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "atk" } });
    expect(a.last("encounter_command_rejected")?.category).toBe("illegal");
    expect(a.last("encounter_command_rejected")?.reason).toContain("mid-attack");
  });

  test("Boost — a Quick action — is hard-rejected mid-barrage-lock (`quick-boost-lock-gate`)", () => {
    const { room, a, aid } = barrageRoom([15, 4], [barrager("atk", 0), target("d1", 3)]);
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") }); // open the lock (w2 remains)
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["w1"], ordnanceWindow: true });

    // Boost rides in as an `encounter_command` (it bypasses the room's mid-attack INTENT gate), so the
    // wall is the reducer's own boost lock check. The reject reads "mid-attack" — NOT "no Quick action"
    // — proving the lock gate fires ahead of the budget check (the budget-independent proof, where the
    // lock blocks Boost even at a FULL action budget, is the reducer test in attackLock.test.ts).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "boost", actorId: aid, combatantId: "atk" } });
    expect(a.last("encounter_command_rejected")?.category).toBe("illegal");
    expect(a.last("encounter_command_rejected")?.reason).toContain("mid-attack");
    expect(actingBudget(room.state).move).toBe(4); // no Boost move-budget grant (base speed, untouched)
    expect(actingBudget(room.state).actionUses?.boost).toBeUndefined(); // Boost not recorded on the ledger
  });

  test("Ordnance sequence: barrage → fire the Ordnance opener → MOVE → fire the secondary shot succeeds (`quick-ordnance-move`)", () => {
    const { room, aid } = barrageRoom([15, 4, 15, 5], [ordnanceBarrager("atk", 0), target("d1", 3), target("d2", 4)]);

    // Opener: the Ordnance weapon fires on a virgin turn (live window open) — opens the lock,
    // freezing `ordnanceWindow: true` into the snapshot.
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    expect(room.state.combatants["d1"]!.current.hp).toBe(16); // 20 - 4
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["w1"], ordnanceWindow: true });

    // MOVE between the shots — the crux. This spends the virgin move budget, which would dirty the
    // LIVE Ordnance window (`isTurnVirgin` → false) — but the lock's snapshot stands.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 1, y: 0 } } });
    expect(room.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 1, y: 0 }); // moved

    // Secondary (a continuation): reads the lock's frozen `ordnanceWindow` SNAPSHOT, so this Ordnance
    // shot fires despite the intervening move having closed the live window (the Barrage is one action,
    // judged at its start — RAW Core p.105).
    room.handle(aid, { type: "encounter_intent", intent: shot("w2", "d2") });
    expect(room.state.combatants["d2"]!.current.hp).toBe(15); // 20 - 5 — the secondary Ordnance shot landed
    expect(activeAttack(room.state.activation)).toBe(null); // auto-closed
  });

  test("Ordnance ordering still enforced: MOVE → barrage with an Ordnance opener is rejected (live window spent)", () => {
    const { room, a, aid } = barrageRoom([15, 4], [ordnanceBarrager("atk", 0), target("d1", 3)]);

    // Move first — spends the virgin window before any attack opens.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 1, y: 0 } } });
    expect(room.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 1, y: 0 });

    // Now try to OPEN a Barrage with the Ordnance weapon — rejected: an opener reads the LIVE window,
    // which the move closed. (In range: d1 is 2 cells off, range 5 — so the Ordnance window, not range,
    // is the wall.)
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    expect(room.state.combatants["d1"]!.current.hp).toBe(20); // no shot landed
    expect(activeAttack(room.state.activation)).toBe(null); // no lock opened
    expect(a.last("encounter_command_rejected")?.reason).toContain("Ordnance");
  });

  // ── The cost-keyed window at the ROOM tier (`action-ordering-audit` Phase 1.3, D1/D4) ──
  // Both halves off the same fixture: a pre-step that SPENDS nothing leaves the Ordnance
  // opener legal; a pre-step that spends a point still closes it. The first half alone would
  // pass against a window hardcoded open.
  test("Ordnance window is COST-keyed: Overcharge / a grant-only activation leave the opener legal — a Skirmish's spend still closes it", () => {
    const { room, aid } = barrageRoom([15, 4], [ordnanceBarrager("atk", 0), target("d1", 3)], "enc-ordnance-cost-keyed-open");
    // Overcharge (heat, not an action) + a zero-point grant-only `spend_action` (Everest's
    // Initiative shape, which stamps `actionUses` and spends nothing) — the exact pre-steps
    // that used to close this window at the table.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "grant_overcharge", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "spend_action", actorId: aid, points: 0, actionId: "everest_initiative" } });
    expect(actingBudget(room.state).spent).toEqual({ actions: 0, move: 0 });
    expect(Object.keys(actingBudget(room.state).actionUses ?? {}).sort()).toEqual(["everest_initiative", "overcharge"]);
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    expect(room.state.combatants["d1"]!.current.hp).toBe(16); // 20 - 4 — the Ordnance opener landed
  });

  test("Ordnance window is COST-keyed: the paired refusal — a Skirmish's point spend still closes it", () => {
    const { room, a, aid } = barrageRoom([15, 4], [ordnanceBarrager("atk", 0), target("d1", 3)], "enc-ordnance-cost-keyed-closed");
    // The grant raises `actions` to 3, the spend takes it back to 2 — byte-identical to a
    // pristine budget on every field the OLD predicate read (tracker D2). Only `spent` sees it.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "grant_overcharge", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "spend_action", actorId: aid, points: 1, actionId: "skirmish" } });
    expect(actingBudget(room.state).actions).toBe(2); // looks pristine…
    expect(actingBudget(room.state).spent).toEqual({ actions: 1, move: 0 }); // …but it isn't
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    expect(room.state.combatants["d1"]!.current.hp).toBe(20); // no shot landed
    expect(a.last("encounter_command_rejected")?.reason).toContain("Ordnance");
  });

  test("a Superheavy opener fires ALONE and auto-closes (no lock left)", () => {
    const sh = { id: "sh", name: "Cannon", mount: "Superheavy", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] };
    const { room, aid } = barrageRoom([15, 6], [withWeapon(barrager("atk", 0), sh), target("d1", 3)]);
    const before = actingBudget(room.state).actions;
    room.handle(aid, { type: "encounter_intent", intent: shot("sh", "d1", ["sh"]) });
    expect(room.state.combatants["d1"]!.current.hp).toBe(14); // 20 - 6
    expect(actingBudget(room.state).actions).toBe(before - 2); // one Full charge
    expect(activeAttack(room.state.activation)).toBe(null); // fired alone → auto-closed
    // Adding a second weapon after a Superheavy is impossible: the lock is closed, so a follow-up is a
    // fresh opener — rejected on budget (the Full action is spent).
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
  });

  test("end_attack leaves a legal one-weapon Barrage (abandon-after-one) and unlocks the actor", () => {
    const { room, aid } = barrageRoom([15, 4], [barrager("atk", 0), target("d1", 3)]);
    const before = actingBudget(room.state).actions;
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") }); // opener — stays open (w2 remains)
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["w1"], ordnanceWindow: true });

    // Abandon after the first weapon.
    room.handle(aid, { type: "encounter_intent", intent: { type: "end_attack", attacker: "atk" } });
    expect(activeAttack(room.state.activation)).toBe(null); // lock closed
    expect(room.state.combatants["d1"]!.current.hp).toBe(16); // the one shot stands
    expect(actingBudget(room.state).actions).toBe(before - 2); // charged once, not refunded

    // The actor moves normally after ending the attack.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 1, y: 0 } } });
    expect(room.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 1, y: 0 });
  });

  test("end_attack when NOT mid-attack is a logged no-op (illegal)", () => {
    const { room, a, aid } = barrageRoom([], [barrager("atk", 0), target("d1", 3)]);
    room.handle(aid, { type: "encounter_intent", intent: { type: "end_attack", attacker: "atk" } });
    expect(a.last("encounter_command_rejected")?.category).toBe("illegal");
  });

  test("a weaponless mech Barrages ONCE with its fallback strike, then auto-closes", () => {
    const { room, aid } = barrageRoom([15, 3], [barrager("atk", 0, false), target("d1", 1)]);
    room.handle(aid, { type: "encounter_intent", intent: shot("__fallback__", "d1", null) });
    expect(room.state.combatants["d1"]!.current.hp).toBe(17); // 20 - 3 (fallback 1d6)
    expect(activeAttack(room.state.activation)).toBe(null); // no second weapon → auto-closed
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
  });

  test("a continuation re-firing an already-fired weapon is REJECTED (illegal), lock intact", () => {
    const { room, a, aid } = barrageRoom([15, 4], [barrager("atk", 0), target("d1", 3)]);
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") }); // w1 again
    expect(a.last("encounter_command_rejected")?.category).toBe("illegal");
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["w1"], ordnanceWindow: true }); // still open, w2 available
  });

  // ── The same weapon in two mounts fires independently ──
  // A mech with the SAME compendium weapon ("mw_rifle") in two mounts: the two frozen profiles share
  // that `id` but have distinct instance keys ("0:0"/"1:0", the `${mount}:${slot}` scheme). The lock +
  // the Barrage walls track them apart — keying on the shared compendium `id` instead would make
  // firing mount 0:0 lock out mount 1:0.
  const dupRifleMech = (): Combatant => {
    const rifle = (instanceId: string) =>
      ({ id: "mw_rifle", instanceId, name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] });
    const m = barrager("atk", 0);
    (m.base.weapons as object[]).length = 0;
    (m.base.weapons as object[]).push(rifle("0:0"), rifle("1:0"));
    return m;
  };

  test("two mounts of the SAME weapon Barrage independently — both fire, neither blocks the other", () => {
    const { room, aid } = barrageRoom([15, 4, 15, 5], [dupRifleMech(), target("d1", 3), target("d2", 4)]);

    // Shot 1: mount 0:0 opens the lock — the lock keys the INSTANCE, not the shared compendium id.
    room.handle(aid, { type: "encounter_intent", intent: shot("0:0", "d1", ["0:0", "1:0"]) });
    expect(room.state.combatants["d1"]!.current.hp).toBe(16); // 20 - 4 — landed
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["0:0"], ordnanceWindow: true }); // still open (1:0 remains)

    // Shot 2: mount 1:0 — the same weapon TYPE in the other mount — fires and is NOT blocked.
    room.handle(aid, { type: "encounter_intent", intent: shot("1:0", "d2", ["0:0", "1:0"]) });
    expect(room.state.combatants["d2"]!.current.hp).toBe(15); // 20 - 5 — the second mount also landed
    expect(activeAttack(room.state.activation)).toBe(null); // two DISTINCT instances fired → auto-closed

    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(2); // two independent resolutions, not one collapsed shot
  });

  test("re-firing the SAME physical copy (same instance key) is STILL rejected", () => {
    const { room, a, aid } = barrageRoom([15, 4], [dupRifleMech(), target("d1", 3)]);
    room.handle(aid, { type: "encounter_intent", intent: shot("0:0", "d1", ["0:0", "1:0"]) });
    room.handle(aid, { type: "encounter_intent", intent: shot("0:0", "d1", ["0:0", "1:0"]) }); // mount 0:0 again — illegal
    expect(a.last("encounter_command_rejected")?.category).toBe("illegal");
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["0:0"], ordnanceWindow: true }); // lock intact, 1:0 still free
  });

  // ── The Auxiliary-on-fired-mount rider, end to end through the room ──
  //
  // Core p.71: firing a mount's primary lets an unfired Auxiliary on the SAME mount also fire, as
  // a THIRD shot beyond the two-primary cap — read off the `base.mounts` freeze. `w1` (mount 0,
  // Main) is one primary; `aux1`/`aux2` share mount 1 (Aux/Aux) — `aux1` fires as mount 1's
  // primary, `aux2` then rides it.
  const auxRiderMech = (id: string): Combatant => {
    const m = barrager(id, 0);
    (m.base.weapons as object[]).length = 0;
    (m.base.weapons as object[]).push(
      { id: "w1", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
      { id: "aux1", name: "Aux One", mount: "Auxiliary", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
      { id: "aux2", name: "Aux Two", mount: "Auxiliary", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
    );
    (m.base as { mounts?: unknown[] }).mounts = [
      { type: "Main", slots: [{ weaponInstanceId: "w1" }] },
      { type: "Aux/Aux", slots: [{ weaponInstanceId: "aux1" }, { weaponInstanceId: "aux2" }] },
    ];
    return m;
  };

  test("a primary off a mount carrying a 2nd Aux ALSO fires that Aux — a THIRD shot beyond the two-cap", () => {
    const { room, aid } = barrageRoom([15, 4, 15, 5, 15, 6], [auxRiderMech("atk"), target("d1", 3), target("d2", 4), target("d3", 5)]);

    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1", ["mount:0", "mount:1"]) }); // primary 1 (mount 0)
    room.handle(aid, { type: "encounter_intent", intent: shot("aux1", "d2", ["mount:0", "mount:1"]) }); // primary 2 (mount 1)
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "barrage", weapons: ["w1", "aux1"], ordnanceWindow: true }); // two primaries fired, still open — aux2 rider remains

    room.handle(aid, { type: "encounter_intent", intent: shot("aux2", "d3", ["mount:0", "mount:1"]) }); // the rider — a THIRD shot
    expect(room.state.combatants["d3"]!.current.hp).toBe(14); // 20 - 6, the rider landed
    expect(activeAttack(room.state.activation)).toBe(null); // every mount's slate is full — auto-closed

    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(3); // three independent resolutions — the rider is NOT folded into the primary
  });

  test("an already-fired Aux is never re-offered — continuing with aux1 again is REJECTED", () => {
    const { room, a, aid } = barrageRoom([15, 4, 15, 5], [auxRiderMech("atk"), target("d1", 3), target("d2", 4)]);
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1", ["mount:0", "mount:1"]) });
    room.handle(aid, { type: "encounter_intent", intent: shot("aux1", "d2", ["mount:0", "mount:1"]) });
    room.handle(aid, { type: "encounter_intent", intent: shot("aux1", "d2", ["mount:0", "mount:1"]) }); // aux1 again — already fired
    expect(a.last("encounter_command_rejected")?.category).toBe("illegal");
    expect(a.last("encounter_command_rejected")?.reason).toContain("already fired");
  });

  test("PIN: the rider's resolution carries `noBonus: true`; every primary's does NOT", () => {
    const { room, aid } = barrageRoom([15, 4, 15, 5, 15, 6], [auxRiderMech("atk"), target("d1", 3), target("d2", 4), target("d3", 5)]);
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1", ["mount:0", "mount:1"]) }); // primary 1
    room.handle(aid, { type: "encounter_intent", intent: shot("aux1", "d2", ["mount:0", "mount:1"]) }); // primary 2
    room.handle(aid, { type: "encounter_intent", intent: shot("aux2", "d3", ["mount:0", "mount:1"]) }); // the rider

    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(3);
    expect(resolutions[0]!.noBonus).toBeUndefined(); // w1 — a primary
    expect(resolutions[1]!.noBonus).toBeUndefined(); // aux1 — a primary (mount 1's first shot)
    expect(resolutions[2]!.noBonus).toBe(true); // aux2 — the Aux rider
  });

  test("a one-weapon-per-mount mech (no 2nd Aux) never offers a rider — the old two-cap behavior is unchanged", () => {
    // `barrager` freezes NO `base.mounts` at all (graceful degradation — pre-freeze/non-mech shape).
    const { room, aid } = barrageRoom([15, 4, 15, 5], [barrager("atk", 0), target("d1", 3), target("d2", 4)]);
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1") });
    room.handle(aid, { type: "encounter_intent", intent: shot("w2", "d2") });
    expect(activeAttack(room.state.activation)).toBe(null); // auto-closed — no mount structure, no rider eligibility
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions.every((r) => r.noBonus === undefined)).toBe(true);
  });
});

// ── Skirmish Aux rider — the shared attack lock's SECOND consumer: a Skirmish's own ──
// weapon-fired mount may carry a second, not-yet-fired Auxiliary (Core p.70: "you may also attack
// with a DIFFERENT AUXILIARY weapon on the SAME mount"). Reuses the SAME
// `AttackLock`/`isRiderShot` machinery Barrage's rider proved above, tagged
// `action: "skirmish"`, capped at exactly one rider (no `hasLegalBarrageContinuation`-style
// re-offer).

describe("EncounterRoom — Skirmish Aux rider (shared attack lock, barrage-aux-rider Phase 2)", () => {
  /** mount 0 (Main): `w1`. mount 1 (Aux/Aux): `aux1` + `aux2` — an eligible rider pair. */
  const skirmishMech = (id: string): Combatant =>
    ({
      id,
      kind: "mech",
      name: id,
      pos: { grid: "square", x: 0, y: 0 },
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        weapons: [
          { id: "w1", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
          { id: "aux1", name: "Aux One", mount: "Auxiliary", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
          { id: "aux2", name: "Aux Two", mount: "Auxiliary", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 5 }] },
        ],
        mounts: [
          { type: "Main", slots: [{ weaponInstanceId: "w1" }] },
          { type: "Aux/Aux", slots: [{ weaponInstanceId: "aux1" }, { weaponInstanceId: "aux2" }] },
        ],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    });

  const skirmishTarget = (id: string, x: number): Combatant =>
    ({
      id, kind: "npc", name: id, pos: { grid: "square", x, y: 0 },
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
      current: { hp: 20, heat: 0 }, statuses: [],
    });

  function skirmishRoom(dice: number[], combatants: Combatant[]) {
    const room = new EncounterRoom({ encounterId: "enc-skirmish-aux", initial: emptyEncounter("enc-skirmish-aux", "enc-skirmish-aux", "2d-square"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of combatants) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    return { room, a, aid };
  }

  const skirmish = (weapon: string, tgt: string) =>
    ({ type: "request_attack", attacker: "atk", weapon, target: { kind: "unit", id: tgt }, accuracy: 0 }) as const;

  test("a Skirmish on a mount with NO eligible Aux stays a bare request_attack — ZERO lock overhead", () => {
    const { room, aid } = skirmishRoom([15, 4], [skirmishMech("atk"), skirmishTarget("d1", 3)]);
    const before = actingBudget(room.state).actions;
    room.handle(aid, { type: "encounter_intent", intent: skirmish("w1", "d1") }); // mount 0 — no 2nd weapon there
    expect(room.state.combatants["d1"]!.current.hp).toBe(16); // 20 - 4
    expect(actingBudget(room.state).actions).toBe(before - 1); // ONE Quick action, like any Skirmish
    expect(activeAttack(room.state.activation)).toBe(null); // never opened — no eligible rider on mount 0
  });

  test("a Skirmish on a mount WITH an eligible Aux opens the shared lock, tagged action: skirmish", () => {
    const { room, aid } = skirmishRoom([15, 4], [skirmishMech("atk"), skirmishTarget("d1", 3)]);
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux1", "d1") }); // mount 1 — aux2 remains eligible
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "skirmish", weapons: ["aux1"], ordnanceWindow: true });
  });

  test("firing the rider (aux2) is charge-free, deals noBonus, and auto-closes the lock (cap 1)", () => {
    const { room, aid } = skirmishRoom([15, 4, 15, 5], [skirmishMech("atk"), skirmishTarget("d1", 3), skirmishTarget("d2", 4)]);
    const before = actingBudget(room.state).actions;
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux1", "d1") }); // primary — opens the lock
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux2", "d2") }); // the rider
    expect(room.state.combatants["d2"]!.current.hp).toBe(15); // 20 - 5 — the rider landed
    expect(actingBudget(room.state).actions).toBe(before - 1); // ONE Quick action total — the rider cost nothing
    expect(activeAttack(room.state.activation)).toBe(null); // the one rider fired — auto-closed
    const resolutions = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolutions).toHaveLength(2); // primary + rider are independent resolutions
    expect(resolutions[0]!.noBonus).toBeUndefined(); // aux1 — the primary
    expect(resolutions[1]!.noBonus).toBe(true); // aux2 — the Aux rider
  });

  test("the once-per-turn Skirmish ledger is stamped ONCE — the rider is NOT a second use", () => {
    const { room, aid } = skirmishRoom([15, 4, 15, 5], [skirmishMech("atk"), skirmishTarget("d1", 3), skirmishTarget("d2", 4)]);
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux1", "d1") });
    expect(actingBudget(room.state).actionUses?.skirmish).toBe(1);
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux2", "d2") });
    expect(actingBudget(room.state).actionUses?.skirmish).toBe(1); // still just one
  });

  test("a standard MOVE is allowed mid-Skirmish-lock; the Aux rider still fires after the move", () => {
    const { room, aid } = skirmishRoom([15, 4, 15, 5], [skirmishMech("atk"), skirmishTarget("d1", 3), skirmishTarget("d2", 4)]);
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux1", "d1") }); // opens the lock (aux2 remains)
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "skirmish", weapons: ["aux1"], ordnanceWindow: true });

    // Walk between the primary and the rider — deliberately allowed mid-lock.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 1, y: 0 } } });
    expect(room.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 1, y: 0 }); // moved
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "skirmish", weapons: ["aux1"], ordnanceWindow: true }); // lock survives the move

    // The Aux rider still fires after the move (the shared lock is intact — the rider is a continuation).
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux2", "d2") });
    expect(room.state.combatants["d2"]!.current.hp).toBe(15); // 20 - 5 — the rider landed
    expect(activeAttack(room.state.activation)).toBe(null); // the one rider fired — auto-closed
  });

  test("Boost — a Quick action — is hard-rejected mid-Skirmish-lock even with an action to spare (`quick-boost-lock-gate`)", () => {
    const { room, a, aid } = skirmishRoom([15, 4], [skirmishMech("atk"), skirmishTarget("d1", 3)]);
    const before = actingBudget(room.state).actions;
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux1", "d1") }); // opens the lock (aux2 remains)
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "skirmish", weapons: ["aux1"], ordnanceWindow: true });
    // A Skirmish spends only its ONE Quick action, so the mech still holds an action here (unlike a
    // Full-action Barrage, which zeroes the budget). Boost is therefore NOT budget-blocked — the
    // lock alone has to reject it.
    expect(actingBudget(room.state).actions).toBe(before - 1); // an action remains
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "boost", actorId: aid, combatantId: "atk" } });
    expect(a.last("encounter_command_rejected")?.category).toBe("illegal");
    expect(a.last("encounter_command_rejected")?.reason).toContain("mid-attack");
    expect(actingBudget(room.state).actions).toBe(before - 1); // Boost did NOT spend the spare action
    expect(actingBudget(room.state).move).toBe(4); // no Boost move-budget grant (base speed, untouched)
  });

  test("end_attack frees the turn when the Skirmish rider is declined", () => {
    const { room, aid } = skirmishRoom([15, 4], [skirmishMech("atk"), skirmishTarget("d1", 3)]);
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux1", "d1") }); // opens the lock
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "skirmish", weapons: ["aux1"], ordnanceWindow: true });
    room.handle(aid, { type: "encounter_intent", intent: { type: "end_attack", attacker: "atk" } }); // decline the rider
    expect(activeAttack(room.state.activation)).toBe(null);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "atk", to: { grid: "square", x: 1, y: 0 } } });
    expect(room.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 1, y: 0 }); // moves normally after ending the attack
  });

  test("undo walks the rider back, then the lock, exactly like a Barrage's own shots", () => {
    const { room, aid } = skirmishRoom([15, 4, 15, 5], [skirmishMech("atk"), skirmishTarget("d1", 3), skirmishTarget("d2", 4)]);
    const before = actingBudget(room.state).actions;
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux1", "d1") });
    room.handle(aid, { type: "encounter_intent", intent: skirmish("aux2", "d2") });
    expect(activeAttack(room.state.activation)).toBe(null);

    room.handle(aid, { type: "encounter_undo" }); // undo₁: reverses the rider — lock reopens
    expect(room.state.combatants["d2"]!.current.hp).toBe(20);
    expect(activeAttack(room.state.activation)).toMatchObject({ action: "skirmish", weapons: ["aux1"], ordnanceWindow: true });
    expect(actingBudget(room.state).actions).toBe(before - 1); // Quick action still spent (charged on the primary)

    room.handle(aid, { type: "encounter_undo" }); // undo₂: reverses the primary — refunds the Quick action
    expect(room.state.combatants["d1"]!.current.hp).toBe(20);
    expect(activeAttack(room.state.activation)).toBe(null);
    expect(actingBudget(room.state).actions).toBe(before);
  });
});

// ── Overcharge — the reactor push through the room ─────────────────────────────────────

describe("EncounterRoom — Overcharge (the reactor push)", () => {
  /** A mech with stress/structure tracks (so the A3 cascade can fire). */
  function ocMech(id: string): Combatant {
    return {
      id, kind: "mech", name: id,
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, maxStructure: 4, maxStress: 4, allegiance: "pc" },
      current: { hp: 20, heat: 0, structure: 4, stress: 4 },
      statuses: [],
    };
  }
  function npcUnit(id: string): Combatant {
    return {
      id, kind: "npc", name: id,
      base: { maxHp: 8, armor: 1, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc" },
      current: { hp: 8, heat: 0 },
      statuses: [],
    };
  }
  function seed(units: Combatant[], dice: number[] = []): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: `enc-oc-${Math.random().toString(36).slice(2)}`, initial: emptyEncounter("enc-oc", "enc-oc"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of units) room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    return { room, aid, a };
  }

  test("Overcharge on the actor's turn: step-0 takes exactly 1 heat, grants +1 Quick action, advances the counter, sets the flag", () => {
    const { room, aid } = seed([ocMech("m"), npcUnit("n")]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "m" } });
    expect(room.state.combatants["m"]!.current.heat).toBe(1);
    expect(room.state.combatants["m"]!.current.resources?.[OVERCHARGE_COUNT_RESOURCE]).toBe(1);
    const budget = actingBudget(room.state);
    expect(budget.actions).toBe(3); // 2 + the granted Quick action
    expect(budget.actionUses?.overcharge).toBe(1);
  });

  test("a SECOND Overcharge the same turn is rejected (once per turn) — no further heat, counter unchanged, AND the dedicated message wins (weapon-addressing-ergonomics Phase 4a)", () => {
    const { room, aid, a } = seed([ocMech("m")]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "m" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "m" } });
    // Once-per-turn enforcement still hard-rejects: the grant_overcharge → actionUses.overcharge
    // write is independent of `actionIdForIntent`'s request_overcharge mapping.
    expect(room.state.combatants["m"]!.current.heat).toBe(1); // still just the first Overcharge's heat
    expect(room.state.combatants["m"]!.current.resources?.[OVERCHARGE_COUNT_RESOURCE]).toBe(1);
    // `actionIdForIntent` must map request_overcharge to NULL: if it derived "overcharge" here,
    // the generic checkActionUseLegality wall (which runs first) would shadow
    // checkOverchargeLegality's dedicated message. With the mapping null the generic wall stands
    // down, and the specific message is what actually reaches the client.
    expect(a.last("encounter_command_rejected")?.reason).toContain("has already Overcharged this turn");
  });

  test("undo round-trips the whole reactor push (heat, counter, AND the granted action)", () => {
    const { room, aid } = seed([ocMech("m")]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "m" } });
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["m"]!.current.heat).toBe(0);
    expect(room.state.combatants["m"]!.current.resources?.[OVERCHARGE_COUNT_RESOURCE] ?? 0).toBe(0);
    expect(actingBudget(room.state).actions).toBe(2);
    expect(actingBudget(room.state).actionUses?.overcharge ?? 0).toBe(0);
  });

  test("an NPC cannot Overcharge (mech-only) — rejected, no state change", () => {
    const { room, aid } = seed([npcUnit("n")]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "n" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "n" } });
    expect(room.state.combatants["n"]!.current.heat).toBe(0);
    expect(room.state.combatants["n"]!.current.resources?.[OVERCHARGE_COUNT_RESOURCE] ?? 0).toBe(0);
  });

  test("an over-cap Overcharge drives the A3 Overheating cascade (stress taken)", () => {
    // Seed step 3 (1d6+4) and heat at the cap; dice: heat die 6 (→10 heat) then the overheating table d6s (high).
    const m = ocMech("m");
    m.current = { ...m.current, heat: 6, resources: { [OVERCHARGE_COUNT_RESOURCE]: 3 } };
    const { room, aid } = seed([m], [6, 5, 5, 5, 5, 5]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "m" } });
    expect(room.state.combatants["m"]!.current.stress!).toBeLessThan(4); // a stress point was marked
    expect(room.state.combatants["m"]!.current.resources?.[OVERCHARGE_COUNT_RESOURCE]).toBe(4);
  });
});

/**
 * **Initiative** (the Everest frame trait: "1/scene the Everest may take any quick action as a
 * free action") — the full room-wired mechanism end to end: `request_activate` naming the trait's
 * synthesized id folds a `grant_action_allowance` sibling (mirrors the Overcharge describe block
 * just above almost exactly), and a second activation the SAME scene is refused by the
 * `checkGrantedActionLegality` gate off the frozen cap. The activation ALSO stamps the generic
 * once-per-turn `actionUses` ledger (every non-Protocol granted activate does, independent of
 * whatever scene/round cap it ALSO carries) — harmless here since the 1/scene cap is strictly the
 * tighter wall, proven in the first test below. Uses a hand-built synthetic overlay injection
 * (mirrors the smoke-grenade describe block below) — byte-identical to the shipped
 * `everest_initiative` candidate — plus a combatant hand-frozen with BOTH `frameEffectIds` and a
 * capped effect-class affordance record (mirroring what `spawnMech` would freeze for a real Everest, without paying
 * for a full compendium-backed spawn in this unit).
 *
 * `INITIATIVE_ENTRY`'s effect atom is
 * `grant_action_allowance{actionId: GRANT_FREE_QUICK_ACTION_SENTINEL}` — Initiative grants ITSELF
 * a bonus use of the reserved sentinel, which `grantsFreeQuickAction` (`encounterRoom.ts`) reads
 * back generically rather than off any hardcoded entity-id set.
 */
describe("EncounterRoom — Initiative (the Everest's 1/scene free-quick-action trait)", () => {
  const INITIATIVE_ID = "everest_initiative";
  const INITIATIVE_ENTRY: OverlayEntry = {
    id: INITIATIVE_ID,
    effects: [
      {
        kind: "action",
        activation: "free",
        effect: [{ op: "grant_action_allowance", actionId: GRANT_FREE_QUICK_ACTION_SENTINEL }],
      },
    ],
  };
  const overlay = loadOverlay([INITIATIVE_ENTRY]);
  const CAP = { grain: "scene" as const, max: 1 };

  /** A mech carrying the Everest's frame-trait id + its frozen 1/scene usage cap. */
  function everestMech(id: string): Combatant {
    return {
      id, kind: "mech", name: id,
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        frameEffectIds: [INITIATIVE_ID],
        affordances: [effectAffordance(INITIATIVE_ID, { cap: CAP })],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
  }
  function npcUnit(id: string): Combatant {
    return {
      id, kind: "npc", name: id,
      base: { maxHp: 8, armor: 1, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc" },
      current: { hp: 8, heat: 0 },
      statuses: [],
    };
  }
  function seed(): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: `enc-init-${Math.random().toString(36).slice(2)}`, initial: emptyEncounter("enc-init", "enc-init"), dice: scriptedDiceSource([]), overlay });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [everestMech("m"), npcUnit("n")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    return { room, aid, a };
  }

  test("activating Initiative on the actor's turn: costs NOTHING (free), grants +1 Quick action, and stamps BOTH the scene-use ledger AND the once-per-turn ledger", () => {
    const { room, aid } = seed();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "m", action: INITIATIVE_ID } });
    expect(actingBudget(room.state).actions).toBe(3); // 2 + the granted Quick action, never decremented for Initiative's own free cost
    expect(room.state.combatants["m"]!.current.affordanceState?.[INITIATIVE_ID]?.uses).toBe(1);
    // A 0-cost granted activate ALSO stamps `actionUses` (the once-per-turn ledger) alongside the
    // scene-use stamp above — independent substrates, both folded from the SAME free activation.
    // Harmless here (the 1/scene cap is strictly tighter than once-per-turn — a scene-capped
    // action can never reach a second same-turn attempt to see this ledger matter), but
    // populating it keeps the ledger honest for any OTHER free granted action that carries no
    // scene/round cap at all, where this is the ONLY wall stopping a same-turn repeat.
    expect(actingBudget(room.state).actionUses).toEqual({ [INITIATIVE_ID]: 1 });
  });

  test("the granted Quick action is real spendable budget: a Barrage (2 points) that would otherwise be unaffordable at exactly 2 goes through after activating Initiative", () => {
    const { room, aid } = seed();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
    // Spend down to exactly 0 first (two Hide-shaped Quick actions would do, but simplest: spend
    // via a direct spend_action to isolate the grant's effect from any other resolution machinery).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "spend_action", actorId: aid, points: 2 } });
    expect(actingBudget(room.state).actions).toBe(0);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "m", action: INITIATIVE_ID } });
    expect(actingBudget(room.state).actions).toBe(1); // 0 + the granted Quick action
  });

  test("a SECOND activation the same scene is REJECTED (1/scene) — no further grant, no double stamp", () => {
    const { room, aid, a } = seed();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "m", action: INITIATIVE_ID } });
    expect(actingBudget(room.state).actions).toBe(3);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "m", action: INITIATIVE_ID } });
    expect(actingBudget(room.state).actions).toBe(3); // unchanged — the second activation never applied
    expect(room.state.combatants["m"]!.current.affordanceState?.[INITIATIVE_ID]?.uses).toBe(1); // unchanged
    expect(a.last("encounter_command_rejected")?.reason).toBeDefined();
  });

  test("undo round-trips the whole activation (the granted action AND the scene-use stamp)", () => {
    const { room, aid } = seed();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "m", action: INITIATIVE_ID } });
    room.handle(aid, { type: "encounter_undo" });
    expect(actingBudget(room.state).actions).toBe(2);
    expect(room.state.combatants["m"]!.current.affordanceState?.[INITIATIVE_ID]?.uses).toBeUndefined();
  });

  test("a DIFFERENT combatant's own scene cap is independent (n carries no everest_initiative id/cap at all — an activation for it is just an unauthored-overlay rejection, no cross-combatant bleed)", () => {
    const { room, aid } = seed();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "m", action: INITIATIVE_ID } });
    expect(room.state.combatants["m"]!.current.affordanceState?.[INITIATIVE_ID]?.uses).toBe(1);
    expect(room.state.combatants["n"]!.current.affordanceState?.[INITIATIVE_ID]?.uses).toBeUndefined();
  });
});

/**
 * **Power Up** (the Everest CORE power "Hyperspec Fuel Injector": Protocol, 1/scene, "For the rest
 * of this scene, you gain +1 Accuracy on all attacks, checks, and saves; additionally, 1/turn, you
 * can Boost as a free action") — the full room-wired mechanism for BOTH of its two overlay
 * entities, as re-shaped by `authored-action-overrides` Phase 2.2 (developer ruling 2026-08-27).
 *
 * **The free-Boost grant fires in TWO places, idempotently:**
 *
 *   - `everest_hyperspec_fuel_injector_boost` — a `kind:"triggered"` clause `on: "start_turn"`
 *     gated on `has_status self "Power Up"`. That is RAW's `1/turn` cadence for the
 *     rest of the scene. It is no longer a pressable row at all (Phase 2.2's whole deliverable: the
 *     Everest shows ONE Boost affordance), and its frozen `{grain:"turn", max:1}` cap is now inert.
 *     The cadence instead comes from the trigger firing once per turn start, after
 *     `resolveFreeActionUseReset` has swept the previous turn's unused earmark — `refereeCommand.ts`'s
 *     `driveActivation` runs the resets BEFORE the `turn_start` triggers, which is what makes this
 *     shape land at all.
 *   - `everest_hyperspec_fuel_injector` (the Protocol itself) — a SECOND `action` clause beside the
 *     `add_status`, carrying the same two grant atoms behind `condition: not(has_status self "Power
 *     Up")`. It covers the turn Power Up is activated on, which the turn-start trigger has already
 *     missed.
 *
 * **The guard is the risk, so it is tested directly.** Without `not(has_status "Power Up")` a
 * carrier that already has the status (turn-start grant planted) and then presses the protocol
 * would hold TWO free Boosts in one turn. The 1/scene activation cap makes the ordinary path
 * unreachable — pinned below by "a SECOND Power Up activation the same scene is REJECTED" — but a
 * status applied out of band (a GM `apply_status`, another effect) leaves that charge unspent, so
 * the cap is not the guard. "IDEMPOTENCY" below drives exactly that sequence.
 *
 * Both fixture entries are pinned BYTE-IDENTICAL to the shipped sidecar by a parity assertion, not
 * by a comment asking the next editor to remember — this describe has a documented history of the
 * fixture drifting from shipped content and staying green through a re-authoring.
 *
 * **Red witness (measured, 2026-08-27).** Deleting `condition: not(has_status "Power Up")` from
 * `POWER_UP_ENTRY`'s second clause reddens exactly two tests: "IDEMPOTENCY" (both counters read 2)
 * and the fixture-parity test above. Deleting it from the SHIPPED sidecar file instead reddens the
 * parity test alone — the two halves are independent by construction, which is the point.
 */
describe("EncounterRoom — Power Up (the Everest CORE power: scene-long +1 Accuracy buff + the two-site free Boost)", () => {
  const POWER_UP_ID = "everest_hyperspec_fuel_injector";
  const BOOST_ID = "everest_hyperspec_fuel_injector_boost";
  const POWER_UP_ENTRY: OverlayEntry = {
    id: POWER_UP_ID,
    effects: [
      {
        kind: "action",
        activation: "protocol",
        effect: [{ op: "add_status", status: "Power Up", target: "self", until: { kind: "scene" } }],
      },
      {
        kind: "action",
        activation: "protocol",
        condition: { op: "not", pred: { op: "has_status", who: "self", status: "Power Up" } },
        effect: [
          { op: "grant_free_action_use", verb: "boost" },
          { op: "grant_action_allowance", actionId: "boost" },
        ],
      },
    ],
  };
  const BOOST_ENTRY: OverlayEntry = {
    id: BOOST_ID,
    effects: [
      {
        kind: "triggered",
        on: "start_turn",
        condition: { op: "has_status", who: "self", status: "Power Up" },
        effect: [
          { op: "grant_free_action_use", verb: "boost" },
          { op: "grant_action_allowance", actionId: "boost" },
        ],
      },
    ],
  };
  const POWER_UP_STATUS_ENTRY: OverlayEntry = {
    id: "Power Up",
    effects: [{ kind: "modifier", mod: { attackerAccuracy: 1, saveCheckBonus: 1 } }],
  };
  const overlay = loadOverlay([POWER_UP_ENTRY, BOOST_ENTRY, POWER_UP_STATUS_ENTRY]);

  /** A mech carrying the Everest's core-system ids + their frozen usage caps. */
  function everestMech(id: string): Combatant {
    return {
      id, kind: "mech", name: id,
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        frameEffectIds: [POWER_UP_ID, BOOST_ID],
        affordances: [effectAffordance(POWER_UP_ID, { limited: { max: 1, pool: CORE_POWER_POOL } }), effectAffordance(BOOST_ID, { cap: { grain: "turn", max: 1 } })],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
  }
  /**
   * A bare NPC so a round can actually complete — `endRound` opens the NEXT round on the side that
   * did NOT act last, and `activate_unit` refuses an off-side unit, so a PC-only room cannot reach
   * a second turn at all. The cadence tests below need one.
   */
  function npcUnit(id: string): Combatant {
    return {
      id, kind: "npc", name: id,
      base: { maxHp: 8, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc" },
      current: { hp: 8, heat: 0 },
      statuses: [],
    };
  }
  function seed(): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: `enc-powerup-${Math.random().toString(36).slice(2)}`, initial: emptyEncounter("enc-powerup", "enc-powerup"), dice: scriptedDiceSource([]), overlay });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: everestMech("m") } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: npcUnit("n") } });
    return { room, aid, a };
  }
  const activate = (room: EncounterRoom, aid: string, action: string) =>
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "m", action } });
  const activateUnit = (room: EncounterRoom, aid: string) =>
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "m" } });
  const endTurn = (room: EncounterRoom, aid: string) =>
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "m" } });
  /**
   * Drive a whole round boundary and land back on `m`'s next turn: end `m`'s turn, take and end the
   * NPC's, close the round, re-activate `m`.
   *
   * **It asserts that it actually arrived.** Every step here can be refused (side alternation,
   * un-acted units, mid-turn) and the room's refusals are logged no-ops, so a broken boundary would
   * leave the previous turn's resources standing and every cadence assertion below would pass
   * vacuously. That is not hypothetical: the first draft of these tests had exactly that false green.
   */
  const nextTurn = (room: EncounterRoom, aid: string) => {
    endTurn(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "n" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "n" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } });
    activateUnit(room, aid);
    const turn = room.state.activation.turn;
    if (turn.phase !== "acting" || turn.actor !== "m") throw new Error(`nextTurn did not land on m's turn: ${JSON.stringify(turn)}`);
    expect(turn.budget.actions).toBe(2); // a genuinely fresh turn, not the old one still standing
  };
  const applyPowerUpStatus = (room: EncounterRoom, aid: string) =>
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: aid, combatantId: "m", status: "Power Up", expiry: { kind: "scene" } } });
  const earmark = (room: EncounterRoom) => freeActionUses(room.state.combatants["m"]!.current.resources, "boost");
  const bonusUse = (room: EncounterRoom) => grantedActionAllowanceBonus(room.state.combatants["m"]!.current.resources, "boost");

  test("the FIXTURE above is byte-identical to the shipped sidecar — packages/rules cannot depend on backend, so this file re-encodes the clauses and nothing else tied the two together", () => {
    // The drift this closes actually happened: the fixture kept the OLD sentinel shape through the
    // Phase 1.3 re-authoring and the whole describe stayed green while shipped content changed.
    const dir = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar", "overlay");
    for (const entry of [POWER_UP_ENTRY, BOOST_ENTRY]) {
      const shipped = JSON.parse(readFileSync(join(dir, `${entry.id}.json`), "utf8")) as { id: string; effects: unknown[] };
      expect({ id: shipped.id, effects: shipped.effects }).toEqual({ id: entry.id, effects: entry.effects });
    }
  });

  test("activating Power Up on the actor's turn: costs nothing (Protocol), applies the scene-long 'Power Up' status, stamps the scene-use ledger, AND plants this turn's free Boost", () => {
    const { room, aid } = seed();
    activateUnit(room, aid);
    const before = actingBudget(room.state).actions;
    activate(room, aid, POWER_UP_ID);
    expect(hasStatus(room.state.combatants["m"]!.statuses, "Power Up")).toBe(true);
    expect(room.state.combatants["m"]!.statuses.find((s) => s.name === "Power Up")?.expiry).toEqual({ kind: "scene" });
    expect(room.state.combatants["m"]!.current.affordanceState?.[CORE_POWER_POOL]?.uses).toBe(1);
    // SITE 2 — the activation-turn grant. Stated as a refusal too: the raw action budget must NOT
    // be inflated, or the grant would be an unearmarked point spendable on a Skirmish.
    expect(earmark(room)).toBe(1);
    expect(bonusUse(room)).toBe(1);
    expect(actingBudget(room.state).actions).toBe(before);
  });

  test("a SECOND Power Up activation the same scene is REJECTED (1/scene) — the status is applied only once, and no second grant lands", () => {
    const { room, aid, a } = seed();
    activateUnit(room, aid);
    activate(room, aid, POWER_UP_ID);
    activate(room, aid, POWER_UP_ID);
    expect(room.state.combatants["m"]!.statuses.filter((s) => s.name === "Power Up")).toHaveLength(1);
    expect(a.last("encounter_command_rejected")?.reason).toBeDefined();
    expect(earmark(room)).toBe(1);
  });

  test("SITE 1 — turn start with Power Up already up plants the free Boost, and the PAIRED NEGATIVE: turn start without it plants nothing", () => {
    const { room, aid } = seed();
    applyPowerUpStatus(room, aid);
    activateUnit(room, aid);
    expect(earmark(room)).toBe(1);
    expect(bonusUse(room)).toBe(1);
    expect(actingBudget(room.state).actions).toBe(2); // nothing generic granted

    // The refusal, from a fresh room driving the identical chain minus the status. Asserting only
    // the grant above would pass against a trigger with no condition at all.
    const bare = seed();
    activateUnit(bare.room, bare.aid);
    expect(earmark(bare.room)).toBe(0);
    expect(bonusUse(bare.room)).toBe(0);
  });

  test("IDEMPOTENCY: turn start plants the grant, then pressing Power Up on that SAME turn leaves exactly ONE free Boost held", () => {
    // The two-site shape's whole risk. The status is seeded out of band, so the protocol's 1/scene
    // charge is unspent and the activation is genuinely reachable here — the cap cannot be what
    // saves this. Without the shipped clause's `not(has_status "Power Up")` guard, both counters
    // read 2.
    const { room, aid, a } = seed();
    applyPowerUpStatus(room, aid);
    activateUnit(room, aid);
    expect(earmark(room)).toBe(1); // the turn-start trigger planted it

    activate(room, aid, POWER_UP_ID);
    // Not blocked upstream — the intent reaches the clauses. That matters: if the 1/scene wall or
    // the carrier-ownership wall had refused it, the assertion below would be vacuous, passing
    // against a guard that does nothing.
    expect(a.last("encounter_command_rejected")).toBeUndefined();

    // What the guard buys: the activation is accepted and resolves to ZERO steps. Clause 2 is gated
    // out by `not(has_status "Power Up")`, and clause 1's `add_status` is already idempotent for a
    // status the carrier holds — so nothing is applied and nothing is stamped. Without the guard,
    // clause 2 emits its two `resource_delta` steps and both counters read 2.
    expect(earmark(room)).toBe(1);
    expect(bonusUse(room)).toBe(1);
  });

  test("THE ACCEPTANCE: the granted use pays for a BOOST and cannot be spent on a SKIRMISH", () => {
    // The non-circularity bar, at the only tier where it is observable end-to-end: "Boost free
    // AND Skirmish still charged, from the same single grant." Asserting only the free Boost
    // would pass against an UNEARMARKED grant too, so it would prove nothing.
    const { room, aid } = seed();
    activateUnit(room, aid);
    activate(room, aid, POWER_UP_ID);
    const before = actingBudget(room.state).actions;

    // The Boost itself: free, and the move budget really is topped up (not a no-op that merely
    // failed to charge).
    const moveBefore = actingBudget(room.state).move;
    room.handle(aid, { type: "encounter_command", seq: 2, command: { type: "boost", actorId: aid, combatantId: "m" } });
    expect(actingBudget(room.state).actions).toBe(before);
    expect(actingBudget(room.state).move).toBe(moveBefore + 4); // +Speed
    expect(earmark(room)).toBe(0); // burnt

    // The refusal: a SECOND Boost is legal (the bonus use RAW grants) but now COSTS a point —
    // the earmark paid for exactly one use, and nothing generic was left lying around.
    room.handle(aid, { type: "encounter_command", seq: 3, command: { type: "boost", actorId: aid, combatantId: "m" } });
    expect(actingBudget(room.state).actions).toBe(before - 1);
  });

  test("CADENCE, unspent: an UNUSED free Boost does not carry forward — the next turn start leaves exactly ONE, never two", () => {
    const { room, aid } = seed();
    activateUnit(room, aid);
    activate(room, aid, POWER_UP_ID);
    expect(earmark(room)).toBe(1);

    // The turn boundary. `driveActivation` sweeps the earmark/allowance namespaces and THEN fires
    // the `turn_start` triggers. Reversing that order reads 0 here (the fresh grant swept away);
    // dropping the sweep while the trigger still fires reads 2 (last turn's unused grant stacked).
    nextTurn(room, aid);
    expect(earmark(room)).toBe(1);
    expect(bonusUse(room)).toBe(1);
  });

  test("CADENCE, spent: a SPENT free Boost comes back at the next turn start — the rider is 1/turn for the rest of the scene, not 1/scene", () => {
    const { room, aid } = seed();
    activateUnit(room, aid);
    activate(room, aid, POWER_UP_ID);
    room.handle(aid, { type: "encounter_command", seq: 2, command: { type: "boost", actorId: aid, combatantId: "m" } });
    expect(earmark(room)).toBe(0);

    // This is the half a grant that fired ONLY at Power Up's activation could never deliver: the
    // earmark is turn-scoped while Power Up is scene-scoped, so without the turn-start trigger the
    // Everest would get its free Boost on exactly one turn of the whole scene.
    nextTurn(room, aid);
    expect(earmark(room)).toBe(1);
    expect(bonusUse(room)).toBe(1);
  });

  test("undo round-trips Power Up's activation — the status, the scene stamp, AND the grant", () => {
    const { room, aid } = seed();
    activateUnit(room, aid);
    const before = actingBudget(room.state).actions;
    activate(room, aid, POWER_UP_ID);
    room.handle(aid, { type: "encounter_undo" });
    expect(actingBudget(room.state).actions).toBe(before);
    expect(hasStatus(room.state.combatants["m"]!.statuses, "Power Up")).toBe(false);
    expect(earmark(room)).toBe(0);
    expect(bonusUse(room)).toBe(0);
    expect(room.state.combatants["m"]!.current.affordanceState?.[CORE_POWER_POOL]?.uses).toBeUndefined();
  });
});

/**
 * **`grant_action_allowance`** — the room-wired proof for the OVERLAY-EXPRESSIBLE DSL atom behind
 * an on-hit "you can make another melee attack… as a free action" rider (t_executioner:1's shape),
 * proven here with a SYNTHETIC fixture rather than a pack entry. Mirrors this file's own
 * "Initiative"/"Power Up" describe blocks immediately above: real spendable budget, cap respected,
 * undo round-trips — PLUS a turn-boundary reset proof (the grant is scoped to the turn it was
 * earned on, unlike Initiative's 1/scene stamp) and the free-activation-turn-cap write-path
 * interaction (the Power Up `BOOST_ID` gotcha, `refereeIntent.ts`'s `else if (!spend)` arm) —
 * proving the bonus composes correctly with a granted action's OWN turn-cap write path, not just
 * a bare core RAW verb.
 */
describe("EncounterRoom — grant_action_allowance (a synthetic Backswing-Cut-shaped on-hit grant)", () => {
  const GRANT_WEAPON_ID = "synth_backswing_cut";
  /** A synthetic weapon whose on-hit rider grants a bonus Skirmish use (t_executioner:1's shape). */
  const GRANT_WEAPON_ENTRY: OverlayEntry = {
    id: GRANT_WEAPON_ID,
    effects: [
      {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", hit: true },
        effect: [{ op: "grant_action_allowance", actionId: "skirmish" }],
      },
    ],
  };
  // The Power Up gotcha's exact shape (`encounterRoom.ts`'s `BOOST_ID` doc): a free-activation,
  // grain:"turn"-capped GRANTED action — but here unconditional (no Power Up status gate), so a
  // synthetic weapon can grant it a bonus use directly, proving the composition end-to-end.
  const CAPPED_ACTION_ID = "synth_free_capped_action";
  // `add_resource` (a delta), NOT `set_resource` (an idempotent absolute set) — a REPEATED
  // activation past the first must still emit a nonzero step, or the room's own "zero-steps ⇒
  // no-op, nothing folds" early return (`encounterRoom.ts`, right before the sibling-fold block)
  // would swallow the once-per-turn write-path stamp on every activation after the first, even a
  // LEGAL one (a `set_resource` to an already-current value emits nothing — the exact trap this
  // fixture must avoid to prove the write path for real).
  const CAPPED_ACTION_ENTRY: OverlayEntry = {
    id: CAPPED_ACTION_ID,
    effects: [
      { kind: "action", activation: "free", effect: [{ op: "add_resource", key: "synth_free_capped_used", delta: 1, target: "self" }] },
    ],
  };
  const GRANT_CAPPED_ENTRY: OverlayEntry = {
    id: "synth_grant_capped_weapon",
    effects: [
      { kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "grant_action_allowance", actionId: CAPPED_ACTION_ID }] },
    ],
  };
  const overlay = {
    ...SEED_OVERLAY,
    [GRANT_WEAPON_ENTRY.id]: GRANT_WEAPON_ENTRY,
    [CAPPED_ACTION_ENTRY.id]: CAPPED_ACTION_ENTRY,
    [GRANT_CAPPED_ENTRY.id]: GRANT_CAPPED_ENTRY,
  };

  /** An attacker carrying the synthetic Backswing-Cut-shaped weapon. */
  function grantAttacker(id: string): Combatant {
    return {
      id, kind: "mech", name: id,
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        weapons: [{ id: GRANT_WEAPON_ID, name: "Backswing Cut (synthetic)", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
  }
  /** An attacker carrying the free/turn-capped granted action AND a weapon that grants it a bonus use on hit. */
  function cappedGrantAttacker(id: string): Combatant {
    return {
      id, kind: "mech", name: id,
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        frameEffectIds: [CAPPED_ACTION_ID],
        affordances: [effectAffordance(CAPPED_ACTION_ID, { cap: { grain: "turn", max: 1 } })],
        weapons: [{ id: "synth_grant_capped_weapon", name: "Grant Capped (synthetic)", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
  }
  // An NPC defender — deliberately NOT a mech: Brace is offered only to a `kind: "mech"` target
  // (`reactionRegistry.ts`'s `BRACE_OFFER.eligible`, "NPCs cannot Brace"), so this sidesteps the
  // interactive reaction round-trip entirely and every attack below resolves in ONE call, exactly
  // like the Everest Initiative/Power Up fixtures just above use an `npcUnit` defender for the
  // SAME reason.
  function npcDef(id: string): Combatant {
    return {
      id, kind: "npc", name: id,
      base: { maxHp: 40, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc" },
      current: { hp: 40, heat: 0 },
      statuses: [],
    };
  }
  function seed(dice: number[], attacker: Combatant): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: `enc-grant-${Math.random().toString(36).slice(2)}`, initial: emptyEncounter("enc-grant", "enc-grant"), dice: scriptedDiceSource(dice), overlay });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [attacker, npcDef("def")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    return { room, aid, a };
  }
  const attack = (room: EncounterRoom, aid: string, weapon: string) =>
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon, accuracy: 0 } });
  const activate = (room: EncounterRoom, aid: string, action: string) =>
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action } });

  test("a hit fires the on-hit grant: lands as a REAL runtime bonus in current.resources (the actionAllowances seam, finally written)", () => {
    const { room, aid } = seed([15, 4], grantAttacker("atk")); // to-hit d20=15 (hit vs evasion 8), damage d6=4
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    attack(room, aid, GRANT_WEAPON_ID);
    expect(room.state.combatants["atk"]!.current.resources?.[grantedActionAllowanceKey("skirmish")]).toBe(1);
    expect(actingBudget(room.state).actionUses?.skirmish).toBe(1); // the attack's own Skirmish use recorded
    expect(actingBudget(room.state).actions).toBe(1); // 2 - 1 (Skirmish spent)
  });

  test("WITHOUT a grant, a second Skirmish the same turn is REJECTED (once-per-turn) — the control the primitive must not break", () => {
    const { room, aid, a } = seed([15, 4, 15, 4], mech({ id: "atk", name: "Plain" })); // no granting weapon — the fallback 1d6 strike is still a Skirmish
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    expect(actingBudget(room.state).actionUses?.skirmish).toBe(1);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    expect(actingBudget(room.state).actionUses?.skirmish).toBe(1); // unchanged — the second Skirmish never applied
    expect(a.last("encounter_command_rejected")?.reason).toBeDefined();
  });

  test("WITH the grant, a second Skirmish the same turn is LEGAL — the bonus composes additively with the once-per-turn wall", () => {
    const { room, aid } = seed([15, 4, 15, 4], grantAttacker("atk"));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    attack(room, aid, GRANT_WEAPON_ID); // hit: grants +1 skirmish allowance, spends the first Skirmish
    expect(actingBudget(room.state).actionUses?.skirmish).toBe(1);
    attack(room, aid, GRANT_WEAPON_ID); // the SAME weapon again — legal now (allowance 1 + 1 bonus = 2)
    expect(actingBudget(room.state).actionUses?.skirmish).toBe(2);
    expect(actingBudget(room.state).actions).toBe(0); // 2 - 1 - 1
  });

  test("respects the grant's own composite-id target: bumps a FREE, grain:'turn'-capped GRANTED action's allowance too (the flagged write-path gotcha)", () => {
    const { room, aid } = seed([15, 4], cappedGrantAttacker("atk"));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    // Use the capped action once (free, 0 points) — proves the write path (`encounterRoom.ts`'s
    // `else if (grantedCap?.grain === "turn" && !spend)` arm) stamps `actionUses[CAPPED_ACTION_ID]`
    // for a synthetic id, not just Everest's hardcoded ones.
    activate(room, aid, CAPPED_ACTION_ID);
    expect(actingBudget(room.state).actionUses?.[CAPPED_ACTION_ID]).toBe(1);
    // A second activation the SAME turn is rejected — the cap holds (max 1, no bonus yet).
    activate(room, aid, CAPPED_ACTION_ID);
    expect(actingBudget(room.state).actionUses?.[CAPPED_ACTION_ID]).toBe(1); // unchanged
    // The synthetic weapon's on-hit rider grants a bonus use of the SAME composite id.
    attack(room, aid, "synth_grant_capped_weapon");
    expect(room.state.combatants["atk"]!.current.resources?.[grantedActionAllowanceKey(CAPPED_ACTION_ID)]).toBe(1);
    // A THIRD activation is now legal (max 1 + bonus 1 = 2 allowance, 1 already used).
    activate(room, aid, CAPPED_ACTION_ID);
    expect(actingBudget(room.state).actionUses?.[CAPPED_ACTION_ID]).toBe(2);
  });

  test("undo round-trips the grant AND the attack's own once-per-turn stamp together", () => {
    const { room, aid } = seed([15, 4], grantAttacker("atk"));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    attack(room, aid, GRANT_WEAPON_ID);
    expect(room.state.combatants["atk"]!.current.resources?.[grantedActionAllowanceKey("skirmish")]).toBe(1);
    room.handle(aid, { type: "encounter_undo" });
    // `resource_delta` floors-and-leaves-explicit-0 (never deletes the key, `applyResolved.ts`) —
    // `grantedActionAllowanceBonus`'s `?? 0` reader treats 0 and absent identically either way.
    expect(room.state.combatants["atk"]!.current.resources?.[grantedActionAllowanceKey("skirmish")]).toBe(0);
    expect(actingBudget(room.state).actionUses?.skirmish).toBeUndefined();
    expect(actingBudget(room.state).actions).toBe(2);
  });

  test("the grant does NOT carry forward to a future turn — reset at the carrier's own next turn_start", () => {
    const { room, aid } = seed([15, 4], grantAttacker("atk"));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    attack(room, aid, GRANT_WEAPON_ID);
    expect(room.state.combatants["atk"]!.current.resources?.[grantedActionAllowanceKey("skirmish")]).toBe(1);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    // end_round requires every able unit to have acted this round — cycle def through too, then
    // open the next round so atk can activate again (a unit can't re-activate within the SAME
    // round, `reducer.ts`'s "already acted this round" wall).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "def" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } });
    // atk's own next turn starts (a fresh activation) — the un-spent grant is gone.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    // Same floor-and-leave-explicit-0 shape as undo's own `resource_delta` inverse.
    expect(room.state.combatants["atk"]!.current.resources?.[grantedActionAllowanceKey("skirmish")]).toBe(0);
    // The once-per-turn ledger itself is ALSO fresh (activate() resets actionUses), so a
    // Skirmish is legal again on its own — the reset didn't need to touch that ledger at all.
    expect(actingBudget(room.state).actionUses).toEqual({});
  });

  test("a DIFFERENT combatant's own grant is independent — no cross-combatant bleed", () => {
    const { room, aid } = seed([15, 4], grantAttacker("atk"));
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: mech({ id: "bystander", name: "Bystander" }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    attack(room, aid, GRANT_WEAPON_ID);
    expect(room.state.combatants["atk"]!.current.resources?.[grantedActionAllowanceKey("skirmish")]).toBe(1);
    expect(room.state.combatants["bystander"]!.current.resources?.[grantedActionAllowanceKey("skirmish")]).toBeUndefined();
  });
});

/**
 * **`t_hunter:1` Lunge's "1/round" cap — the REAL once-per-round enforcement proof.** The pack's
 * own entry test (`packs/core-rulebook/entries/talents/hunter.1.test.ts`) can only prove the
 * cap's GATE half (a pre-seeded `consume_cap:` resource refuses a re-fire) — `packs/core-rulebook`
 * carries no dependency on `backend`, so it can never exercise `EncounterRoom`, and BOTH the
 * CONSUME half (`Resolved.resourceCapConsumeSteps` is only folded into the applied command by the
 * room) and the ROUND-BOUNDARY reset (`resolveResourceCapReset`, swept unconditionally by the
 * room's `resetResourceCaps` at `round_start`/`end_round`) are room-layer behavior. So the real
 * "fire once, a second qualifying attack the SAME round does NOT re-fire, a new round resets"
 * proof lives here, via a SYNTHETIC Auxiliary-melee-weapon fixture mirroring `t_hunter:1`'s
 * shipped clause shape — the same "synthetic fixture standing in for real content" pattern the
 * `grant_action_allowance` describe block above uses.
 *
 * **A Barrage cannot be the "two shots in one round" vehicle, and the reason is a real gap, not
 * test plumbing.** `upTo:true` makes `interpretMoveSelfTowardTarget`'s halt/wire condition
 * (`needsAnswer`) true, and the room resolves EVERY intent with `effects.interactive: true`
 * (`refereeIntent.ts`'s `cfg`, unconditional) — but `RequestBarrage` (`shared/src/index.ts`)
 * carries no `reactionToward` field at all, unlike `RequestAttack`. A Barrage shot can therefore
 * never answer this halt: it hangs on `needs_decision` forever, with no wire path to resolve it,
 * and every position/cap assertion silently reads unchanged because nothing ever applied.
 * `t_siege_specialist:2`'s `toward:"chosen"` Impact clause carries the identical exposure. Closing
 * it is a wire-protocol change.
 *
 * The vehicle here is instead two ORDINARY (non-Barrage) `request_attack` Skirmishes, each
 * answering its own `reactionToward` directly on the same intent that fires it (mirrors the CLI's
 * `--react-toward` one-shot pattern — no halt is ever actually witnessed by these tests, since the
 * answer is already attached). A second Skirmish in the same turn is normally illegal ("once per
 * turn") — enabled via a REAL mid-turn `grant_action_allowance{actionId:"skirmish"}` DSL atom
 * (`GRANT_SKIRMISH_ENTRY` below), fired `on_hit` by the first shot, the SAME mechanism the
 * `grant_action_allowance` describe block above uses for `t_executioner:1`'s Backswing Cut.
 * **A pre-seeded `current.resources` bonus does NOT work here** —
 * `resolveGrantedActionAllowanceReset` unconditionally zeroes every
 * `granted_allowance:`-namespaced resource on the acting combatant at `activate_unit` (turn start,
 * `refereeCommand.ts`), so a bonus seeded at spawn is wiped before either shot ever fires; only a
 * grant that lands mid-turn, AFTER that reset, survives to the second shot. This sidesteps the
 * Barrage/`reactionToward` gap entirely while still proving two genuine, independent
 * `on_attack_declared` firings from the SAME combatant within ONE round.
 */
describe("EncounterRoom — t_hunter:1 Lunge's 1/round cap (real room enforcement)", () => {
  const LUNGE_ID = "synth_lunge";
  /**
   * Byte-identical clause shape to the shipped `t_hunter:1` entry, minus the pilotEffectIds
   * wiring — including `upTo`/`as`. This is a hand-copied fixture, not a load off
   * `packs/core-rulebook`, so it does NOT auto-track the real entry: keep it in sync by hand
   * whenever the shipped entry's clause shape changes. Every call site below answers
   * `reactionToward` directly on the SAME intent that fires the shot (see `shot()` below), aimed
   * at the target's own cell — the walk still lands short of actually landing ON the target
   * (`travelDestination`'s own "don't end on the target" backoff), so the full authored distance
   * is travelled and every position `not.toEqual`/`toEqual` assertion below stays meaningful
   * without new numeric pins. This describe block's scope is the room-layer CAP persistence
   * (consume + round-boundary reset), not the magnitude/flight behavior the entry test covers.
   */
  const LUNGE_ENTRY: OverlayEntry = {
    id: LUNGE_ID,
    effects: [
      {
        kind: "triggered",
        on: "attack",
        match: { family: "attack", phase: "declared", mount: "Auxiliary", weaponType: "Melee" },
        consumeResourceOnApply: { key: LUNGE_ID, max: 1 },
        effect: [{ op: "move_self_toward_target", dist: 3, upTo: true, as: "flying" }],
      },
    ],
  };
  const GRANT_SKIRMISH_ID = "synth_lunge_bonus_skirmish";
  /**
   * A SEPARATE synthetic entry, carried alongside `LUNGE_ID`: on ANY hit, grants a bonus Skirmish
   * use — the SAME `grant_action_allowance` DSL atom (and on-hit trigger shape) the
   * `grant_action_allowance` describe block above proves generically for `t_executioner:1`'s
   * Backswing Cut. This is what makes the SECOND ordinary `request_attack` legal in the same turn
   * (see the describe block's own header comment for why a Barrage can't be the vehicle, and why
   * a pre-seeded resource doesn't survive `activate_unit`'s reset).
   */
  const GRANT_SKIRMISH_ENTRY: OverlayEntry = {
    id: GRANT_SKIRMISH_ID,
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "grant_action_allowance", actionId: "skirmish" }] }],
  };
  const overlay = { ...SEED_OVERLAY, [LUNGE_ID]: LUNGE_ENTRY, [GRANT_SKIRMISH_ID]: GRANT_SKIRMISH_ENTRY };
  const CAP_KEY = resourceCapKey(LUNGE_ID);

  const auxMelee = (id: string): WeaponProfile => ({
    id, name: `Aux Melee ${id}`, type: "Melee", mount: "Auxiliary",
    damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0,
  });

  /**
   * A Hunter carrying Lunge + the bonus-Skirmish grant (via `pilotEffectIds`) and TWO Auxiliary
   * melee weapons — two ORDINARY Skirmishes in one turn/round, the first shot's hit granting the
   * allowance the second shot spends.
   */
  const hunterAttacker = (id: string): Combatant =>
    ({
      id, kind: "mech", name: id,
      pos: { grid: "square", x: 0, y: 0 },
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        pilotEffectIds: [LUNGE_ID, GRANT_SKIRMISH_ID],
        weapons: [auxMelee("w1"), auxMelee("w2")],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    });

  const npcTarget = (id: string, x: number): Combatant =>
    ({
      id, kind: "npc", name: id, pos: { grid: "square", x, y: 0 },
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
      current: { hp: 20, heat: 0 }, statuses: [],
    });

  function lungeRoom(dice: number[]) {
    const room = new EncounterRoom({
      encounterId: `enc-lunge-${Math.random().toString(36).slice(2)}`,
      initial: emptyEncounter("enc-lunge", "enc-lunge", "2d-square"),
      dice: scriptedDiceSource(dice),
      overlay,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [hunterAttacker("atk"), npcTarget("d1", 3), npcTarget("d2", -3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    return { room, aid };
  }
  /**
   * `towardX` answers the Lunge's magnitude/direction halt in the SAME message that fires the
   * shot (no round trip — no `needs_decision` is ever actually witnessed by these tests). Pass
   * the target's own x so the walk clamps to the full authored `dist:3` — `travelDestination`'s
   * "don't end on the target" backoff still stops the landing one cell short of `tgt`'s cell.
   */
  const shot = (weapon: string, tgt: string, towardX: number) =>
    ({ type: "request_attack", attacker: "atk", weapon, target: { kind: "unit", id: tgt }, accuracy: 0, reactionToward: { grid: "square", x: towardX, y: 0 } }) as const;

  test("a first qualifying attack Lunges (moves the attacker toward the target) and spends the round cap", () => {
    const { room, aid } = lungeRoom([15, 4, 15, 4]);
    const before = room.state.combatants["atk"]!.pos;
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1", 3) });
    expect(room.state.combatants["atk"]!.pos).not.toEqual(before);
    expect(room.state.combatants["atk"]!.current.resources?.[CAP_KEY]).toBe(1);
  });

  test("a SECOND qualifying attack in the SAME round does NOT re-Lunge — the cap gate refuses", () => {
    const { room, aid } = lungeRoom([15, 4, 15, 4]);
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1", 3) });
    const afterFirst = room.state.combatants["atk"]!.pos;
    expect(room.state.combatants["atk"]!.current.resources?.[CAP_KEY]).toBe(1);
    // The first shot's hit fired `GRANT_SKIRMISH_ENTRY` too — a bonus Skirmish allowance, the
    // legal way past the ordinary once-per-turn wall (see the describe block's own header comment).
    expect(room.state.combatants["atk"]!.current.resources?.[grantedActionAllowanceKey("skirmish")]).toBe(1);
    room.handle(aid, { type: "encounter_intent", intent: shot("w2", "d2", -3) });
    // Position unchanged — the second shot's own on_attack_declared clause fires (the mount/type
    // gate matches), but `consumeResourceOnApply` refuses it: the cap is already at max.
    expect(room.state.combatants["atk"]!.pos).toEqual(afterFirst);
    expect(room.state.combatants["atk"]!.current.resources?.[CAP_KEY]).toBe(1); // unchanged, not double-spent
  });

  test("a NEW round resets the cap — a fresh qualifying attack Lunges again", () => {
    const { room, aid } = lungeRoom([15, 4, 15, 4, 15, 4]);
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d1", 3) });
    const afterFirst = room.state.combatants["atk"]!.pos;
    expect(room.state.combatants["atk"]!.current.resources?.[CAP_KEY]).toBe(1);
    // Cycle every combatant through the round so `end_round` is legal, then re-activate atk.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "d1" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "d1" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "d2" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "d2" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    // The round-boundary sweep (`resetResourceCaps`, unconditional room bookkeeping) reset it.
    expect(room.state.combatants["atk"]!.current.resources?.[CAP_KEY]).toBe(0);
    // Target d2 (the far side, x=-3) rather than d1 again — atk already Lunged toward d1 last
    // round, so it may already sit adjacent to d1 (a real-but-zero-length "toward d1" move would
    // false-negative this assertion); d2 is far enough to guarantee a genuine, measurable move.
    room.handle(aid, { type: "encounter_intent", intent: shot("w1", "d2", -3) });
    expect(room.state.combatants["atk"]!.pos).not.toEqual(afterFirst);
    expect(room.state.combatants["atk"]!.current.resources?.[CAP_KEY]).toBe(1);
  });
});

describe("EncounterRoom — Full Tech per-pick range gating + sequential opener/continuation (request_full_tech, tech-board-targeting Phase 5, decisions/0099)", () => {
  // Full Tech resolves per-pick and sequentially (mirroring Barrage): `request_full_tech` carries
  // ONE pick, resolved and committed immediately, held together as one logical Full action by the
  // mid-attack lock (`action: "full_tech"`). Each pick runs the SAME per-action Sensors/LoS gate a
  // STANDALONE Quick Tech enforces (Invade, Bolster, Scan and Lock On all gate on Sensors range
  // via `checkTechRange`; Scan/Lock On/Invade ALSO gate on line of sight via `checkTechLoS`) — a
  // rejected pick aborts before any dice, exactly like a standalone Quick Tech would.

  // A placed Size-1 mech with a frozen Sensors range of 10 — what the tech-range gate measures.
  // `allegiance` defaults "pc" (needed for `activate_unit` to accept the caster on the pc-opening
  // round) — an explicit "npc" opts a target OUT of the willing-ally-Invade wall/same-side
  // affordance, mirroring the tech-range fixture above.
  const techMech = (id: string, x: number, allegiance: "pc" | "npc" = "pc"): Combatant =>
    ({
      id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, sensors: 10, allegiance },
      current: { hp: 20, heat: 0 }, statuses: [],
    });

  function techRoom(dice: number[], id: string) {
    const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource(dice) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    return { room, a, aid };
  }

  test("a Full Tech opener with an OUT-OF-Sensors option HARD-REJECTS (no dice, no partial apply)", () => {
    // caster Sensors 10, foe at distance 12 (OUT of Sensors) — the SAME reject a standalone
    // Invade gets, since the opener routes through the identical `checkTechRange` wall.
    const { room, a, aid } = techRoom([], "enc-fulltech-range-reject");
    for (const c of [techMech("caster", 0), techMech("foe", 12, "npc")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "caster", option: "invade", target: "foe", accuracy: 0 },
    });
    // The reject uses the SAME `range` category the standalone tech-range gate uses.
    expect(a.last("encounter_command_rejected")?.category).toBe("range");
    // No dice rolled, no resolution recorded, no lock opened.
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["caster"]!.current.heat).toBe(0);
    expect(activeAttack(room.state.activation)).toBeNull();
  });

  test("a Full Tech resolves SEQUENTIALLY — opener pick then continuation pick, lock auto-closes at 2 fired", () => {
    // Invade → foe (opener, in Sensors 10 at distance 6) rolls a real d20 (15 → a clean hit on
    // E-DEF 8) with its FRAGMENT SIGNAL choice supplied; the pick resolves IMMEDIATELY and opens
    // the `full_tech` lock. Bolster → ally (continuation, also in Sensors) resolves immediately
    // too, with NO second Full charge, and auto-closes the lock (2 fired). We assert the EFFECT
    // (Impaired on the mark, Bolster on the ally) never an exact die, and the lock's own shape.
    const { room, aid } = techRoom([15], "enc-fulltech-range-ok");
    for (const c of [techMech("caster", 0), techMech("foe", 6, "npc"), techMech("ally", 4)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    // Start the caster's turn — the mid-attack lock only folds while the actor is `acting`
    // (mirrors `barrageRoom`'s own `activate_unit` above; budget itself is inert while idle).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "caster" } });
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "caster", option: "invade", target: "foe", accuracy: 0, choices: { invade_option: "fragment_signal" } },
    });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(hasStatus(room.state.combatants["foe"]!.statuses, "Impaired")).toBe(true);
    expect(activeAttack(room.state.activation)).toEqual({ action: "full_tech", weapons: ["invade"] });

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "caster", option: "bolster", target: "ally", accuracy: 0 },
    });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(2);
    expect(hasStatus(room.state.combatants["ally"]!.statuses, "Bolster")).toBe(true);
    expect(activeAttack(room.state.activation)).toBeNull(); // auto-closed at 2 fired
  });

  test("REPEATING the same option (Bolster + Bolster, RAW Core p.71) is legal across opener + continuation", () => {
    const { room, aid } = techRoom([], "enc-fulltech-repeat");
    for (const c of [techMech("caster", 0), techMech("ally1", 2), techMech("ally2", 4)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "caster" } });
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "caster", option: "bolster", target: "ally1", accuracy: 0 },
    });
    expect(hasStatus(room.state.combatants["ally1"]!.statuses, "Bolster")).toBe(true);
    expect(activeAttack(room.state.activation)?.weapons).toEqual(["bolster"]);

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "caster", option: "bolster", target: "ally2", accuracy: 0 },
    });
    expect(hasStatus(room.state.combatants["ally2"]!.statuses, "Bolster")).toBe(true);
    expect(activeAttack(room.state.activation)).toBeNull(); // auto-closed — repeats don't block the count
  });

  test("an NPC may NOT repeat its first pick (Core p.280: two different Quick Tech actions); a different second pick resolves", () => {
    const { room, a, aid } = techRoom([15], "enc-fulltech-npc-repeat");
    const npc: Combatant = { ...techMech("npc", 0, "npc"), kind: "npc" };
    for (const c of [npc, techMech("pc1", 2), techMech("pc2", 4)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: aid, activation: { ...room.state.activation, activeSide: "npc" } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "npc" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_full_tech", actor: "npc", option: "lock_on", target: "pc1", accuracy: 0 } });
    expect(hasStatus(room.state.combatants["pc1"]!.statuses, "Lock On")).toBe(true);
    expect(activeAttack(room.state.activation)?.weapons).toEqual(["lock_on"]);

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_full_tech", actor: "npc", option: "lock_on", target: "pc2", accuracy: 0 } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toBe("full tech: npc already used Lock On this Full Tech, and an NPC's two Quick Techs must be different");
    expect(hasStatus(room.state.combatants["pc2"]!.statuses, "Lock On")).toBe(false);
    expect(activeAttack(room.state.activation)?.weapons).toEqual(["lock_on"]); // the lock waits for a legal second pick

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_full_tech", actor: "npc", option: "invade", target: "pc2", accuracy: 0, choices: { invade_option: "fragment_signal" } } });
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(2);
    expect(activeAttack(room.state.activation)).toBeNull();
  });

  test("a Full Tech opener with a Scan option out of Sensors range HARD-REJECTS (combatant-information-disclosure Phase 3 — Scan is no longer a standalone-only gate)", () => {
    const { room, a, aid } = techRoom([], "enc-fulltech-scan-range-reject");
    for (const c of [techMech("caster", 0), techMech("foe", 12, "npc")]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "caster", option: "scan", target: "foe", accuracy: 0 },
    });
    expect(a.last("encounter_command_rejected")?.category).toBe("range");
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(room.state.combatants["foe"]!.disclosure).toBeUndefined();
  });

  test("mid-Full-Tech, the actor's OTHER actions are BLOCKED — mirrors the Barrage/Skirmish lock (RAW Core p.62)", () => {
    const { room, a, aid } = techRoom([], "enc-fulltech-lock-blocks");
    for (const c of [techMech("caster", 0), techMech("foe", 4)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "caster" } });
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "caster", option: "bolster", target: "foe", accuracy: 0 },
    });
    expect(activeAttack(room.state.activation)).not.toBeNull();
    // Overcharge (a free action) is one of the actor's OWN further actions the open lock blocks.
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "caster" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("mid-attack");
  });
});

// ── Lock On full gate + Invade LoS ──────────────────────────────────────────────

describe("EncounterRoom — Lock On full gate + Invade LoS (tech-los-lock-on-invade)", () => {
  // A placed Size-1 mech with a frozen Sensors range — mirrors `scanMech`/`techMech` above. The
  // `"foe"` is on the other side from the caster (and the Bolster `"ally"`), as in `techMech`, so
  // the willing-ally-Invade wall (a DIFFERENT gate, keyed on same-side allegiance) never
  // confounds these range/LoS-only fixtures.
  const losMech = (id: string, x: number, sensors = 10): Combatant =>
    ({
      id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: id === "foe" ? "npc" : "pc", sensors },
      current: { hp: 20, heat: 0 }, statuses: [],
    });

  function losRoom(id: string): { room: EncounterRoom; a: FakeSocket; aid: string } {
    const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    return { room, a, aid };
  }

  /** A sight-blocking wall at (1,0) — between a caster at x=0 and a target at x=3 in these fixtures. */
  function wallAt1(room: EncounterRoom, aid: string): void {
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 1, y: 0 }, terrain: customTerrainCell({ cover: "soft", blocksSight: true }) },
    });
  }

  // ── Lock On: Sensors + LoS, both standalone and as a Full Tech sub-action. ──

  test("Lock On out of Sensors range is REJECTED — no landed status, no dice", () => {
    const { room, a, aid } = losRoom("enc-lockon-range-reject");
    for (const c of [losMech("caster", 0, 2), losMech("foe", 5)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "caster", action: "act_lock_on", target: "foe" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("Sensors");
    expect(hasStatus(room.state.combatants["foe"]!.statuses, "Lock On")).toBe(false);
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  test("Lock On with clear Sensors range but a BLOCKED sightline is REJECTED (RAW SRD L480: Lock On needs SENSORS + line of sight)", () => {
    const { room, a, aid } = losRoom("enc-lockon-los-reject");
    for (const c of [losMech("caster", 0, 20), losMech("foe", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    wallAt1(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "caster", action: "act_lock_on", target: "foe" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("line of sight");
    expect(rej?.reason).toContain("lock on:");
    expect(hasStatus(room.state.combatants["foe"]!.statuses, "Lock On")).toBe(false);
  });

  test("Lock On with clear Sensors range AND a clear sightline LANDS", () => {
    const { room, aid } = losRoom("enc-lockon-ok");
    for (const c of [losMech("caster", 0, 20), losMech("foe", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "caster", action: "act_lock_on", target: "foe" } });
    expect(hasStatus(room.state.combatants["foe"]!.statuses, "Lock On")).toBe(true);
  });

  test("a Full Tech opener with a Lock On option out of Sensors range HARD-REJECTS", () => {
    const { room, a, aid } = losRoom("enc-fulltech-lockon-range-reject");
    for (const c of [losMech("caster", 0, 10), losMech("foe", 12)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "caster", option: "lock_on", target: "foe", accuracy: 0 },
    });
    expect(a.last("encounter_command_rejected")?.category).toBe("range");
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
    expect(hasStatus(room.state.combatants["foe"]!.statuses, "Lock On")).toBe(false);
  });

  test("a Full Tech opener with a Lock On option through a BLOCKED sightline HARD-REJECTS", () => {
    const { room, a, aid } = losRoom("enc-fulltech-lockon-los-reject");
    for (const c of [losMech("caster", 0, 20), losMech("foe", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    wallAt1(room, aid);
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "caster", option: "lock_on", target: "foe", accuracy: 0 },
    });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("full tech:");
    expect(hasStatus(room.state.combatants["foe"]!.statuses, "Lock On")).toBe(false);
  });

  // ── Invade: standalone + Full Tech LoS ──

  test("Invade with clear Sensors range but a BLOCKED sightline is REJECTED (RAW SRD L488: Invade needs SENSORS + line of sight)", () => {
    const { room, a, aid } = losRoom("enc-invade-los-reject");
    for (const c of [losMech("caster", 0, 20), losMech("foe", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    wallAt1(room, aid);
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "caster", target: { kind: "unit", id: "foe" }, accuracy: 0, tech: true },
    });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("line of sight");
    expect(rej?.reason).toContain("invade:");
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  test("a Full Tech opener with an Invade option through a BLOCKED sightline HARD-REJECTS", () => {
    const { room, a, aid } = losRoom("enc-fulltech-invade-los-reject");
    for (const c of [losMech("caster", 0, 20), losMech("foe", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    wallAt1(room, aid);
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_full_tech", actor: "caster", option: "invade", target: "foe", accuracy: 0 },
    });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("full tech:");
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  // ── Bolster is Sensors-only — the SAME wall does NOT block it (SRD L464) ──

  test("Bolster through the SAME blocked sightline is NOT rejected — Bolster is Sensors-only, no LoS (SRD L464)", () => {
    const { room, aid } = losRoom("enc-bolster-no-los-gate");
    for (const c of [losMech("caster", 0, 20), losMech("ally", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    wallAt1(room, aid);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "caster", action: "act_bolster", target: "ally" } });
    expect(hasStatus(room.state.combatants["ally"]!.statuses, "Bolster")).toBe(true);
  });
});

// ── (c) applyMove — the post-move spatial-relation hook chain ──────────────────
//
// A `move_token` runs the deterministic post-move recomputers (Engagement adjacency today) as
// eager-logged resolutions. These drive the room's real `handle` path (no ws), proving the
// consequence fires on a move AND round-trips under undo/redo — grounded-step purity, the
// crown-jewel invariant.
// ── Scan gets teeth ────────────────────────────────────────────────────────────

describe("EncounterRoom — Scan (act_scan) mechanically reveals (combatant-information-disclosure Phase 3, tracker D7/D8)", () => {
  // A placed square-grid mech carrying a frozen Sensors range — what the Scan Sensors-range gate
  // (mirroring Bolster's `checkTechRange`) measures.
  const scanMech = (id: string, x: number, sensors = 10): Combatant =>
    ({
      id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", sensors },
      current: { hp: 20, heat: 0 }, statuses: [],
    });

  function scanRoom(id: string): { room: EncounterRoom; a: FakeSocket; aid: string } {
    const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    return { room, a, aid };
  }

  test("Scan out of Sensors range is REJECTED — no reveal, no dice, no economy spent", () => {
    const { room, a, aid } = scanRoom("enc-scan-range-reject");
    for (const c of [scanMech("caster", 0, 2), scanMech("foe", 5)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "caster" } });
    const apBefore = actingBudget(room.state).actions;
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "caster", action: "act_scan", target: "foe" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("Sensors");
    expect(room.state.combatants["foe"]!.disclosure).toBeUndefined();
    expect(actingBudget(room.state).actions).toBe(apBefore); // untouched
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(0);
  });

  test("Scan with clear Sensors range but a BLOCKED sightline is REJECTED (RAW: SCAN needs SENSORS + line of sight, unlike Bolster)", () => {
    const { room, a, aid } = scanRoom("enc-scan-los-reject");
    for (const c of [scanMech("caster", 0, 20), scanMech("foe", 3)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_terrain", actorId: aid, cell: { grid: "square", x: 1, y: 0 }, terrain: customTerrainCell({ cover: "soft", blocksSight: true }) },
    });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "caster" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "caster", action: "act_scan", target: "foe" } });
    const rej = a.last("encounter_command_rejected");
    expect(rej?.category).toBe("range");
    expect(rej?.reason).toContain("line of sight");
    expect(room.state.combatants["foe"]!.disclosure).toBeUndefined();
  });

  test("a successful Scan sets the target's disclosure to full, charges the Quick-action economy, and undo round-trips both", () => {
    const { room, aid } = scanRoom("enc-scan-reveal");
    for (const c of [scanMech("caster", 0), scanMech("foe", 5)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "caster" } });
    const apBefore = actingBudget(room.state).actions;
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "caster", action: "act_scan", target: "foe" } });
    // The reveal is a real, recorded resolution — never a narrated no-op.
    expect(room.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
    expect(room.state.combatants["foe"]!.disclosure).toBe("full");
    // Economy charged: one Quick action point spent (SENSORS action consumed).
    expect(actingBudget(room.state).actions).toBe(apBefore - 1);

    // Undo round-trips BOTH the reveal and the spent action point.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["foe"]!.disclosure).toBeUndefined();
    expect(actingBudget(room.state).actions).toBe(apBefore);
  });

  test("scanning an already-full-disclosure target is a legal no-op (no fresh step, still economy-charged)", () => {
    const { room, aid } = scanRoom("enc-scan-idempotent");
    const foe = { ...scanMech("foe", 5), disclosure: "full" as const };
    for (const c of [scanMech("caster", 0), foe]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "caster" } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "caster", action: "act_scan", target: "foe" } });
    expect(room.state.combatants["foe"]!.disclosure).toBe("full"); // unchanged, still full
  });
});

describe("EncounterRoom — applyMove post-move spatial recompute", () => {
  /** A hostile NPC (npc side) of a chosen Size — the other half of an Engagement pair. */
  function npc(id: string, size = 1): Combatant {
    return {
      id,
      kind: "npc",
      name: id,
      base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size, allegiance: "npc" },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
  }

  /** A 2d-square room with a pc mech (0,0) + a non-adjacent npc (2,0), pc activated to PLAY-move. */
  function setup(encounterId: string) {
    const room = new EncounterRoom({ encounterId, initial: emptyEncounter(encounterId, encounterId, "2d-square") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const add = (c: Combatant) =>
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    add(mech({ id: "pc", name: "Everest" }));
    add(npc("npc"));
    // EDIT placement (budget/turn-exempt) — pc(0,0), npc(2,0): Chebyshev distance 2 (not adjacent).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "pc", to: { grid: "square", x: 0, y: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "npc", to: { grid: "square", x: 2, y: 0 } } });
    // pc opens the fight; activate it so move_token is legal.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "pc" } });
    return { room, a, aid };
  }

  const engaged = (room: EncounterRoom, id: string) => hasStatus(room.state.combatants[id]!.statuses, "Engaged");
  const moveTo = (room: EncounterRoom, aid: string, xy: [number, number]) =>
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "pc", to: { grid: "square", x: xy[0], y: xy[1] } } });

  test("moving adjacent to a hostile lands ENGAGED on both — a recorded consequence of move_token", () => {
    const { room, a, aid } = setup("enc-engage-1");
    expect(engaged(room, "pc")).toBe(false);
    expect(engaged(room, "npc")).toBe(false);
    moveTo(room, aid, [1, 0]); // (0,0) → (1,0): now adjacent to npc(2,0).
    expect(engaged(room, "pc")).toBe(true);
    expect(engaged(room, "npc")).toBe(true);
    // The consequence is a logged resolution (apply_resolved), not a silent mutation…
    expect(room.retainedLog().some((e) => e.tier === "resolution")).toBe(true);
    // …and it reached the wire (the last broadcast carries it).
    const st = a.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>;
    expect(hasStatus(st.combatants["pc"]!.statuses, "Engaged")).toBe(true);
  });

  test("the ENGAGED consequence round-trips under undo/redo — ONE unit together with the move (outcome batching, decisions/0100)", () => {
    const { room, aid } = setup("enc-engage-2");
    moveTo(room, aid, [1, 0]);
    expect(engaged(room, "pc")).toBe(true);
    expect(engaged(room, "npc")).toBe(true);
    // ONE undo reverses the WHOLE move_token outcome atomically — the move AND the
    // Engagement-recompute follow-up collapse into a single composite undo unit, so Engaged
    // clears on both AND pc returns all the way to its pre-move cell.
    room.handle(aid, { type: "encounter_undo" });
    expect(engaged(room, "pc")).toBe(false);
    expect(engaged(room, "npc")).toBe(false);
    expect(room.state.combatants["pc"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
    // Redo re-applies the whole outcome forward again.
    room.handle(aid, { type: "encounter_redo" });
    expect(engaged(room, "pc")).toBe(true);
    expect(engaged(room, "npc")).toBe(true);
    expect(room.state.combatants["pc"]!.pos).toEqual({ grid: "square", x: 1, y: 0 });
  });

  test("moving back out of adjacency CLEARS ENGAGED (status_remove recorded)", () => {
    const { room, aid } = setup("enc-engage-3");
    moveTo(room, aid, [1, 0]); // (0,0) → (1,0): now adjacent to npc(2,0) — an equal-Size hostile,
    // so the mid-move STOP fires here too: the move applies, then the whole remaining budget
    // zeroes. A Boost (a fresh Quick-action Speed grant) is needed before the unit can move again
    // this turn — RAW's "you may make further move actions as normal" after becoming Engaged.
    expect(engaged(room, "pc")).toBe(true);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "boost", actorId: aid, combatantId: "pc" } });
    moveTo(room, aid, [0, 0]); // same turn, step back: no longer adjacent (losing an engager never stops you).
    expect(engaged(room, "pc")).toBe(false);
    expect(engaged(room, "npc")).toBe(false);
  });
});

// ── The recompute chain ALSO fires on `place_token` (EDIT relocation) and on a resolution's
// own `forced_move` steps (Knockback), not just `move_token`/`teleport_token` ────────────────

describe("EncounterRoom — place_token post-move spatial recompute (engagement-mechanics-pass Phase 1.2)", () => {
  function npc(id: string, size = 1): Combatant {
    return {
      id, kind: "npc", name: id,
      base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size, allegiance: "npc" },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
  }
  const engaged = (room: EncounterRoom, id: string) => hasStatus(room.state.combatants[id]!.statuses, "Engaged");
  function setup(encounterId: string) {
    const room = new EncounterRoom({ encounterId, initial: emptyEncounter(encounterId, encounterId, "2d-square") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const add = (c: Combatant) =>
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    add(mech({ id: "pc", name: "Everest" }));
    add(npc("npc"));
    const place = (id: string, xy: [number, number]) =>
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: id, to: { grid: "square", x: xy[0], y: xy[1] } } });
    return { room, a, aid, place };
  }

  test("place-adjacent lands ENGAGED on both, with no move_token in the picture at all", () => {
    const { room, a, place } = setup("enc-place-engage-1");
    place("pc", [0, 0]);
    expect(engaged(room, "pc")).toBe(false); // npc still unplaced — nothing to be adjacent to yet
    place("npc", [1, 0]); // adjacent (Chebyshev distance 1)
    expect(engaged(room, "pc")).toBe(true);
    expect(engaged(room, "npc")).toBe(true);
    // A recorded, undoable consequence (its own apply_resolved), not a silent mutation — and it
    // reached the wire.
    expect(room.retainedLog().some((e) => e.tier === "resolution")).toBe(true);
    const st = a.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>;
    expect(hasStatus(st.combatants["pc"]!.statuses, "Engaged")).toBe(true);
  });

  test("place-away CLEARS ENGAGED (a GM relocating a token off the front line)", () => {
    const { room, place } = setup("enc-place-engage-2");
    place("pc", [0, 0]);
    place("npc", [1, 0]); // adjacent — both land Engaged
    expect(engaged(room, "pc")).toBe(true);
    expect(engaged(room, "npc")).toBe(true);
    place("pc", [5, 5]); // GM force-relocates pc away — a bare EDIT reposition
    expect(engaged(room, "pc")).toBe(false);
    expect(engaged(room, "npc")).toBe(false);
  });

  test("the place_token ENGAGED consequence round-trips under undo/redo — ONE unit together with the placement (outcome batching, decisions/0100)", () => {
    const { room, aid, place } = setup("enc-place-engage-3");
    place("pc", [0, 0]);
    place("npc", [1, 0]);
    expect(engaged(room, "pc")).toBe(true);
    // ONE undo reverses the WHOLE second place_token call atomically — npc's placement AND the
    // Engagement-recompute follow-up collapse into a single composite undo unit, so Engaged
    // clears on both AND npc returns all the way to its pre-placement (unplaced/null) position.
    room.handle(aid, { type: "encounter_undo" });
    expect(engaged(room, "pc")).toBe(false);
    expect(engaged(room, "npc")).toBe(false);
    expect(room.state.combatants["npc"]!.pos).toBeNull();
    // Redo replays the whole outcome forward again — engagement lands again once npc is re-placed.
    room.handle(aid, { type: "encounter_redo" });
    expect(engaged(room, "pc")).toBe(true);
    expect(engaged(room, "npc")).toBe(true);
    expect(room.state.combatants["npc"]!.pos).toEqual({ grid: "square", x: 1, y: 0 });
  });
});

describe("EncounterRoom — forced_move (Knockback) post-move spatial recompute (engagement-mechanics-pass Phase 1.3)", () => {
  /** A synthetic weapon whose on-hit rider Knocks the target 1 space away from the attacker —
   * the SAME `forced_move` grounded step real Knockback content emits (`seedEntries.ts`'s
   * shape), authored here so the test controls dice/geometry precisely. */
  const KNOCKBACK_WEAPON_ID = "synth_knockback";
  const KNOCKBACK_WEAPON_ENTRY: OverlayEntry = {
    id: KNOCKBACK_WEAPON_ID,
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "forced_move", dist: 1 }] }],
  };
  const overlay = { ...SEED_OVERLAY, [KNOCKBACK_WEAPON_ENTRY.id]: KNOCKBACK_WEAPON_ENTRY };

  /** An attacker carrying the synthetic Knockback weapon. No `range` on the weapon (mirrors
   * this file's other synthetic-weapon fixtures) — `checkAttackRange` stands the wall down
   * when reach is unknown, so the fixture can place attacker/target at any geometry needed. */
  function attacker(id: string): Combatant {
    return {
      id, kind: "mech", name: id,
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        weapons: [{ id: KNOCKBACK_WEAPON_ID, name: "Synthetic Knockback", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 }],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
  }
  function npc(id: string, extra: Partial<Combatant> = {}): Combatant {
    return {
      id, kind: "npc", name: id,
      base: { maxHp: 40, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "npc" },
      current: { hp: 40, heat: 0 },
      statuses: [],
      ...extra,
    };
  }
  function bystander(id: string): Combatant {
    return {
      id, kind: "mech", name: id,
      base: { maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
  }
  const engaged = (room: EncounterRoom, id: string) => hasStatus(room.state.combatants[id]!.statuses, "Engaged");
  function seed(dice: number[], combatants: Combatant[]) {
    const room = new EncounterRoom({
      encounterId: `enc-knockback-${Math.random().toString(36).slice(2)}`,
      initial: emptyEncounter("enc-knockback", "enc-knockback", "2d-square"),
      dice: scriptedDiceSource(dice),
      overlay,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of combatants) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    const place = (id: string, xy: [number, number]) =>
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: id, to: { grid: "square", x: xy[0], y: xy[1] } } });
    return { room, aid, a, place };
  }
  const strike = (room: EncounterRoom, aid: string) =>
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: KNOCKBACK_WEAPON_ID, accuracy: 0 } });

  test("knockback-into-adjacency lands ENGAGED on the knocked target and its new neighbor", () => {
    // atk(1,0) → def(3,0) (distance 2, NOT adjacent — atk itself never confounds this test's
    // "no Engaged yet" baseline): a hit pushes def 1 space further AWAY from atk (continuing
    // east), landing (4,0) — now adjacent to bystander(5,0), a PC-side hostile to the NPC def.
    const { room, aid, a, place } = seed([15, 4], [attacker("atk"), npc("def"), bystander("by")]);
    place("atk", [1, 0]);
    place("def", [3, 0]);
    place("by", [5, 0]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    expect(engaged(room, "def")).toBe(false);
    expect(engaged(room, "by")).toBe(false);
    strike(room, aid); // to-hit d20=15 (hit vs evasion 8), damage d6=4, then the Knockback rider
    expect(room.state.combatants["def"]!.pos).toEqual({ grid: "square", x: 4, y: 0 }); // actually landed
    expect(engaged(room, "def")).toBe(true);
    expect(engaged(room, "by")).toBe(true);
    // Recorded as its own eager-logged resolution (`spatial_engagement`), reaching the wire.
    const st = a.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>;
    expect(hasStatus(st.combatants["def"]!.statuses, "Engaged")).toBe(true);
  });

  test("knockback-out-of-adjacency CLEARS ENGAGED — a target knocked away from its neighbor", () => {
    // by(2,0), def(1,0) placed ADJACENT first — the place_token wiring already lands Engaged
    // on both before the attack ever fires. atk(3,0): a hit pushes def AWAY from atk
    // (west), landing (0,0) — 2 away from by(2,0), breaking the adjacency.
    const { room, aid, place } = seed([15, 4], [attacker("atk"), npc("def"), bystander("by")]);
    place("by", [2, 0]);
    place("def", [1, 0]);
    expect(engaged(room, "def")).toBe(true); // landed at placement
    expect(engaged(room, "by")).toBe(true);
    place("atk", [3, 0]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    strike(room, aid);
    expect(room.state.combatants["def"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
    expect(engaged(room, "def")).toBe(false);
    expect(engaged(room, "by")).toBe(false);
  });

  test("knockback-of-a-grappler ends the grapple via grappleRecomputer (the no-`from` path)", () => {
    // def carries Grappled, bound to partner "gp", footprint-adjacent — `pos` set directly in
    // the fixture (like the "Grapple action" describe block's `grappleMech`) rather than via
    // `place_token`, so NEITHER combatant's arrival triggers its own recompute pass first (a
    // sequential `place_token`/`place_token` would sweep after the FIRST placement, while the
    // partner is still off-map, and clear the just-authored Grappled marker as stale — a fixture
    // artifact, not an engine bug). atk(3,0) knocks def 1 space west, breaking adjacency to gp:
    // the SAME no-`from` recompute chain `place_token`/`teleport_token` use runs
    // `grappleRecomputer`, which (per `dragRecompute.ts`'s own documented outcome for a
    // knocked-back grappler) ends the grapple rather than dragging the partner along.
    const grappledDef: Combatant = {
      ...npc("def"),
      pos: { grid: "square", x: 1, y: 0 },
      statuses: [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "gp" }],
    };
    const gp: Combatant = {
      ...npc("gp"),
      pos: { grid: "square", x: 2, y: 0 },
      statuses: [{ name: GRAPPLED_STATUS, expiry: { kind: "until_removed" }, partner: "def" }],
    };
    const { room, aid, place } = seed([15, 4], [attacker("atk"), grappledDef, gp]);
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED_STATUS)).toBe(true);
    expect(hasStatus(room.state.combatants["gp"]!.statuses, GRAPPLED_STATUS)).toBe(true);
    place("atk", [3, 0]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    strike(room, aid);
    expect(room.state.combatants["def"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
    expect(hasStatus(room.state.combatants["def"]!.statuses, GRAPPLED_STATUS)).toBe(false);
    expect(hasStatus(room.state.combatants["gp"]!.statuses, GRAPPLED_STATUS)).toBe(false);
  });

  test("the knockback ENGAGED consequence round-trips under undo/redo, LIFO — its own log entry, separate from the attack", () => {
    const { room, aid, place } = seed([15, 4], [attacker("atk"), npc("def"), bystander("by")]);
    place("atk", [1, 0]); // distance 2 from def — never confounds the assertions below
    place("def", [3, 0]);
    place("by", [5, 0]);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    strike(room, aid);
    expect(engaged(room, "def")).toBe(true);
    // Undo LIFO: the trailing hooks (on_action_taken no-op / spatial recompute) pop before the
    // attack resolution itself — walk undo until the knockback move reverts, then confirm
    // Engaged is gone (either popped directly, or implied once `def` is back at (3,0), non-
    // adjacent to `by`(5,0)).
    const START_CELL = { grid: "square" as const, x: 3, y: 0 };
    const defBackAtStart = () => JSON.stringify(room.state.combatants["def"]!.pos) === JSON.stringify(START_CELL);
    let guard = 0;
    while (!defBackAtStart() && guard < 10) {
      room.handle(aid, { type: "encounter_undo" });
      guard++;
    }
    expect(room.state.combatants["def"]!.pos).toEqual(START_CELL);
    expect(engaged(room, "def")).toBe(false);
    expect(engaged(room, "by")).toBe(false);
  });
});

// ── stand_up — proves the "never touches pos" claim actually suppresses the post-move
// recompute chain, rather than just asserting it in a comment ───────────────────────────────

describe("EncounterRoom — stand_up fires ZERO post-move recompute (pos untouched, by construction)", () => {
  function npcAt(id: string, size = 1): Combatant {
    return {
      id,
      kind: "npc",
      name: id,
      base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size, allegiance: "npc" },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
  }

  test("standing up adjacent to a hostile does NOT (re-)recompute Engagement, and pos stay untouched", () => {
    const room = new EncounterRoom({ encounterId: "enc-stand-1", initial: emptyEncounter("enc-stand-1", "enc-stand-1", "2d-square") });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const add = (c: Combatant) =>
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    const pc: Combatant = { ...mech({ id: "pc", name: "Everest" }), statuses: [{ name: "Prone", expiry: { kind: "until_removed" } }] };
    add(pc);
    add(npcAt("npc"));
    // EDIT placement lands pc ADJACENT to the hostile. `place_token` runs the SAME
    // `MOVE_LISTENER_RECOMPUTERS`/`SETTLE_RECOMPUTERS` chain `move_token`/`teleport_token` use, so the SECOND placement
    // below already lands `Engaged` on both combatants (a full-board sweep —
    // `engagementRecomputer` reads every combatant, not just the just-placed one). This block's
    // claim is narrower: `stand_up` itself, a THIRD, unrelated command, doesn't ALSO run the
    // chain (no extra resolution entry, no position or Engaged flip of its own).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "pc", to: { grid: "square", x: 0, y: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "npc", to: { grid: "square", x: 1, y: 0 } } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "pc" } });
    expect(actingBudget(room.state).move).toBe(4); // standard move unspent — stand_up is legal
    expect(hasStatus(room.state.combatants["pc"]!.statuses, "Engaged")).toBe(true); // landed at placement
    expect(hasStatus(room.state.combatants["npc"]!.statuses, "Engaged")).toBe(true); // landed at placement
    const before = room.state.combatants["pc"]!.pos;
    const logLengthBefore = room.retainedLog().length;

    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "stand_up", actorId: aid, combatantId: "pc" } });

    expect(hasStatus(room.state.combatants["pc"]!.statuses, "Prone")).toBe(false); // stood up
    expect(hasStatus(room.state.combatants["pc"]!.statuses, "Engaged")).toBe(true); // unchanged — still adjacent
    expect(hasStatus(room.state.combatants["npc"]!.statuses, "Engaged")).toBe(true); // unchanged
    expect(room.state.combatants["pc"]!.pos).toEqual(before); // pos is NEVER touched
    // `stand_up` itself never triggers a spatial recompute — exactly ONE new log entry lands
    // (the `stand_up` command clearing Prone), not an additional resolution entry.
    expect(room.retainedLog().length).toBe(logLengthBefore + 1);
  });
});

// ── dangerous terrain (Core p.62) — entry + end-of-turn triggers through the room ──

describe("EncounterRoom — dangerous terrain (Core p.62 ENGINEERING check)", () => {
  const DANGEROUS = { grid: "square" as const, x: 1, y: 0 };
  const OPEN = { grid: "square" as const, x: 0, y: 0 };
  const OTHER_DANGEROUS = { grid: "square" as const, x: 0, y: 1 };

  /** A 2d-square room with one pc mech at OPEN, a dangerous cell at (1,0) (kinetic default). */
  function setup(encounterId: string, diceScript: number[], combatant: Combatant = mech({ id: "pc", name: "Everest" })) {
    const room = new EncounterRoom({
      encounterId,
      initial: emptyEncounter(encounterId, encounterId, "2d-square"),
      dice: scriptedDiceSource(diceScript),
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: aid, cell: DANGEROUS, terrain: customTerrainCell({ dangerous: true }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: aid, cell: OTHER_DANGEROUS, terrain: customTerrainCell({ dangerous: true, hazard: "burn" }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: combatant.id, to: OPEN } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: combatant.id } });
    return { room, a, aid };
  }

  const moveTo = (room: EncounterRoom, aid: string, to: { grid: "square"; x: number; y: number }) =>
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "move_token", actorId: aid, combatantId: "pc", to } });

  const dangerousChecks = (room: EncounterRoom) =>
    room.retainedLog().filter((e) => e.tier === "resolution" && e.kind === "dangerous_terrain");

  test("entering a dangerous cell (move_token) fires the ENGINEERING check — save PASSES (ENGINEERING 10): no damage", () => {
    // ENGINEERING 10 on the mover — the axis the check NAMES is the axis it READS since
    // `decisions/0163`; any d20 face + 10 ≥ DC 10 → pass.
    const { room, aid } = setup("enc-danger-1", [1], mech({ id: "pc", name: "Everest", engineering: 10 }));
    const hpBefore = room.state.combatants["pc"]!.current.hp;
    moveTo(room, aid, DANGEROUS);
    expect(room.state.combatants["pc"]!.current.hp).toBe(hpBefore); // pass → no damage
    const checks = dangerousChecks(room);
    expect(checks).toHaveLength(1);
    expect(checks[0]!.steps?.some((s) => s.op === "save" && (s as { against?: string }).against === "engineering" && (s as { result?: string }).result === "pass")).toBe(true);
  });

  test("entering a dangerous cell — save FAILS (no HASE axis → the +0 floor): deals 5 kinetic damage (no armor)", () => {
    const lowSave = mech({ id: "pc", name: "Everest" });
    const { room, aid } = setup("enc-danger-2", [1], lowSave); // d20 1 + 0 = 1 < DC 10 → fail
    const hpBefore = room.state.combatants["pc"]!.current.hp;
    moveTo(room, aid, DANGEROUS);
    expect(room.state.combatants["pc"]!.current.hp).toBe(hpBefore - 5); // 5 kinetic, armor 0
    const checks = dangerousChecks(room);
    expect(checks).toHaveLength(1);
  });

  test("moving through a SECOND dangerous cell the same round does not check again (once-per-round cap)", () => {
    const lowSave = mech({ id: "pc", name: "Everest" });
    const { room, aid } = setup("enc-danger-3", [1], lowSave);
    moveTo(room, aid, DANGEROUS); // first check this round — fails, deals damage
    expect(dangerousChecks(room)).toHaveLength(1);
    const hpAfterFirst = room.state.combatants["pc"]!.current.hp;
    moveTo(room, aid, OPEN); // step off (still this round, mid-turn)
    moveTo(room, aid, OTHER_DANGEROUS); // a DIFFERENT dangerous cell, same round
    expect(dangerousChecks(room)).toHaveLength(1); // still just the one — cap holds
    expect(room.state.combatants["pc"]!.current.hp).toBe(hpAfterFirst); // no further damage
  });

  test("ending a turn standing on a dangerous cell fires the check (end-of-turn trigger)", () => {
    const lowSave = mech({ id: "pc", name: "Everest" });
    const { room, aid } = setup("enc-danger-4", [1], lowSave);
    moveTo(room, aid, DANGEROUS); // spends this round's check on entry (fails, -5)
    const hpAfterEntry = room.state.combatants["pc"]!.current.hp;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "pc" } });
    // The round's one check was already spent on entry — end-of-turn doesn't check again.
    expect(dangerousChecks(room)).toHaveLength(1);
    expect(room.state.combatants["pc"]!.current.hp).toBe(hpAfterEntry);
  });

  test("ending a turn standing on a dangerous cell WITHOUT a prior entry check this round fires one", () => {
    // Place directly ONTO the dangerous cell via EDIT `place_token` (a documented gap, matching
    // Engagement: place_token doesn't fire the entry hook), then end the turn standing there —
    // the end-of-turn trigger is the one that fires.
    const lowSave = mech({ id: "pc", name: "Everest" });
    const room = new EncounterRoom({
      encounterId: "enc-danger-5",
      initial: emptyEncounter("enc-danger-5", "enc-danger-5", "2d-square"),
      dice: scriptedDiceSource([1]),
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: lowSave } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "set_terrain", actorId: aid, cell: DANGEROUS, terrain: customTerrainCell({ dangerous: true }) } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: aid, combatantId: "pc", to: DANGEROUS } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "pc" } });
    expect(dangerousChecks(room)).toHaveLength(0); // place_token doesn't fire the entry hook
    const hpBefore = room.state.combatants["pc"]!.current.hp;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "pc" } });
    expect(dangerousChecks(room)).toHaveLength(1);
    expect(room.state.combatants["pc"]!.current.hp).toBe(hpBefore - 5);
  });

  test("a new round resets the cap — the check fires again", () => {
    const lowSave = mech({ id: "pc", name: "Everest" });
    const { room, aid } = setup("enc-danger-6", [1, 1], lowSave); // two checks this test, one die each
    moveTo(room, aid, DANGEROUS);
    expect(dangerousChecks(room)).toHaveLength(1);
    const hpAfterFirst = room.state.combatants["pc"]!.current.hp;
    // Bump the round via the Tier-2 override (sidesteps driving a full two-sided round to
    // completion — `set_activation` is a first-class command the room applies through the
    // same reducer, so this faithfully exercises the round-number comparison the cap reads).
    room.handle(aid, {
      type: "encounter_command", seq: 1,
      command: { type: "set_activation", actorId: aid, activation: { ...room.state.activation, round: room.state.activation.round + 1 } },
    });
    moveTo(room, aid, OPEN);
    moveTo(room, aid, DANGEROUS); // re-enter — new round, cap reset
    expect(dangerousChecks(room)).toHaveLength(2);
    expect(room.state.combatants["pc"]!.current.hp).toBe(hpAfterFirst - 5);
  });

  test("the check round-trips under undo — ONE unit together with the move (outcome batching, decisions/0100)", () => {
    const lowSave = mech({ id: "pc", name: "Everest" });
    const { room, aid } = setup("enc-danger-7", [1], lowSave);
    const hpBefore = room.state.combatants["pc"]!.current.hp;
    const posBefore = room.state.combatants["pc"]!.pos;
    moveTo(room, aid, DANGEROUS);
    expect(room.state.combatants["pc"]!.current.hp).toBe(hpBefore - 5);
    // ONE undo reverses the WHOLE move_token outcome atomically — the move AND the
    // dangerous-terrain check follow-up collapse into a single composite undo unit, so HP
    // restores AND pc returns all the way to its pre-move cell.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.combatants["pc"]!.current.hp).toBe(hpBefore);
    expect(room.state.combatants["pc"]!.pos).toEqual(posBefore);
    // Redo re-applies the whole outcome forward again.
    room.handle(aid, { type: "encounter_redo" });
    expect(room.state.combatants["pc"]!.current.hp).toBe(hpBefore - 5);
    expect(room.state.combatants["pc"]!.pos).toEqual(DANGEROUS);
  });
});

// ── The granted-action prepare/release contract ────────────────────────────────────────────

/**
 * **The smoke-grenade acceptance case** — RAW's own "when an ally moves adjacent to you, throw a
 * smoke grenade" example, resting on the frozen affordance record's `cap` + its shared read
 * predicate. No shipped compendium content combines a granted action's `Limited {N}`/`1/scene`
 * cap with an authored overlay body, so this uses a hand-built synthetic fixture injected via
 * `EncounterRoom`'s `overlay` seam (mirrors the room's `dice` test-injection seam).
 *
 * Proves the full chain end-to-end through the REAL room wiring (not just the pure economy/
 * reducer primitives): spawn (the frozen descriptor) → prepare (GATES via
 * `checkGrantedActionLegality` — preparing "counts as taking the action" — but does NOT decrement
 * the charge) → release (resolves through `resolveActivate` AND consumes the charge now) → an
 * untriggered LAPSE (the preparer's own next `activate`) spends nothing. Same
 * gated-at-prepare/consumed-at-release pattern Loading uses, extended to a granted action's own
 * round/scene usage charge.
 */
describe("EncounterRoom — granted-action prepare/release: the smoke-grenade acceptance case (decisions/0069 §7, decisions/0072)", () => {
  const SMOKE_GRENADE_ITEM = "test_smoke_grenade";
  const SMOKE_GRENADE_ID = grantedAffordance(SMOKE_GRENADE_ITEM, 0).key;
  const SMOKE_GRENADE_OVERLAY: OverlayEntry = {
    id: SMOKE_GRENADE_ID,
    effects: [
      {
        kind: "action",
        activation: "quick",
        effect: [{ op: "add_status", status: "Concealed", until: { kind: "turn", edge: "end", who: "target" }, target: "self" }],
      },
    ],
  };
  const overlay = loadOverlay([SMOKE_GRENADE_OVERLAY]);
  const CAP = { grain: "scene" as const, max: 2 }; // a 2/scene rate: a held action gates and spends it like a Limited pool
  const HELD = { readiedActionId: SMOKE_GRENADE_ID, triggerText: "when an ally moves adjacent, throw a smoke grenade" };

  /** The preparer: a mech granted the smoke grenade, frozen with its Limited{2} usage cap (mirrors `spawnMech`'s freeze). */
  function grenadier(): Combatant {
    return {
      id: "prep",
      kind: "mech",
      name: "Grenadier",
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
        // ONE record carries both facts (`decisions/0176`): possession — which `prepare`
        // (`preparePreApplyGate`) and the main ladder both check before a `request_activate`/held
        // action reaches this action — AND the usage cap. The old fixture had to state them twice,
        // in `actionIds` and `actionUsageCaps` (both since deleted), and could state them inconsistently.
        affordances: [grantedAffordance(SMOKE_GRENADE_ITEM, 0, { cap: CAP })],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
  }

  /** An NPC opposite side, so `end_turn`/`end_round`/re-`activate` alternate sides normally (mirrors reducer.test.ts's `mech + npc` lapse fixture). */
  function foe(): Combatant {
    return {
      id: "foe",
      kind: "npc",
      name: "Foe",
      tier: 1,
      base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 3, size: 1, attackBonus: 0, allegiance: "npc" },
      current: { hp: 10, heat: 0 },
      statuses: [],
    };
  }

  function setup(): { room: EncounterRoom; aid: string } {
    const room = new EncounterRoom({ encounterId: "enc-smoke", initial: emptyEncounter("enc-smoke", "enc-smoke"), dice: scriptedDiceSource([]), overlay });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [grenadier(), foe()]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "prep" } });
    return { room, aid };
  }

  test("spawn: the frozen descriptor is live off base.affordances", () => {
    const { room } = setup();
    expect(findAffordance(room.state.combatants["prep"]!.base.affordances, SMOKE_GRENADE_ID)?.cap).toEqual(CAP);
  });

  test("prepare STAMPS (gates via checkGrantedActionLegality, does NOT consume): the Quick point is spent, the hold is armed, the scene-use ledger stays absent (full)", () => {
    const { room, aid } = setup();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: aid, combatantId: "prep", held: HELD } });
    expect(room.state.activation.heldActions["prep"]).toEqual(HELD);
    expect(room.state.activation.turn.phase === "acting" ? room.state.activation.turn.budget.actions : -1).toBe(1); // spent the Quick point
    expect(room.state.combatants["prep"]!.current.affordanceState?.[SMOKE_GRENADE_ID]?.uses).toBeUndefined();
  });

  test("release CONSUMES the charge now: resolves the readied action (lands Concealed) AND decrements the ledger, clearing the hold", () => {
    const { room, aid } = setup();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: aid, combatantId: "prep", held: HELD } });
    // The trigger fires (an ally moves adjacent) — the preparer throws the grenade out of turn.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "prep", action: SMOKE_GRENADE_ID, releasedBy: "prep" },
    });
    expect(hasStatus(room.state.combatants["prep"]!.statuses, "Concealed")).toBe(true);
    expect(room.state.combatants["prep"]!.current.affordanceState?.[SMOKE_GRENADE_ID]?.uses).toBe(1);
    expect(room.state.activation.heldActions["prep"]).toBeUndefined(); // the release's drop_prepare sibling
    const resolution = room.retainedLog().filter((e) => e.tier === "resolution");
    expect(resolution).toHaveLength(1);
  });

  /**
   * Cycle `prep` through a full round (its own `end_turn`, `foe`'s turn, `end_round`) back to
   * its own next `activate_unit` — a FRESH turn (needed so a second Prepare of the SAME readied
   * id isn't blocked by the UNRELATED once-per-turn ledger stamp `prepare` also self-enforces
   * under "preparing counts as taking the action" — that wall is per-TURN, orthogonal to the
   * per-SCENE charge count this test is isolating).
   */
  function nextTurn(room: EncounterRoom, aid: string): void {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "prep" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "foe" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: aid } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "prep" } });
  }

  test("a SECOND prepare+release (a fresh turn later) consumes the second charge; a THIRD prepare is REJECTED — the frozen max (2) is respected", () => {
    const { room, aid } = setup();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: aid, combatantId: "prep", held: HELD } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "prep", action: SMOKE_GRENADE_ID, releasedBy: "prep" } });
    expect(room.state.combatants["prep"]!.current.affordanceState?.[SMOKE_GRENADE_ID]?.uses).toBe(1);
    // TWO `nextTurn` cycles, not one: the granted action's `Concealed`
    // (`until: {kind:"turn",edge:"end",who:"target"}`, self-cast DURING prep's own already-active
    // turn) SURVIVES prep's own very next `end_turn` — the one turn it was applied on — and only
    // expires at prep's GENUINELY next turn-end. One `nextTurn()` only reaches that first
    // (skipped) end_turn, so `Concealed` is still live and `add_status` would silently no-op
    // (already-present) rather than refresh it; a second cycle is needed so the marker is
    // actually gone before this re-prepare.
    nextTurn(room, aid);
    nextTurn(room, aid);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: aid, combatantId: "prep", held: HELD } });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "prep", action: SMOKE_GRENADE_ID, releasedBy: "prep" } });
    expect(room.state.combatants["prep"]!.current.affordanceState?.[SMOKE_GRENADE_ID]?.uses).toBe(2);
    // A third prepare is rejected at PREPARE time — `checkGrantedActionLegality`'s gate (the
    // scene charge is exhausted), not a release-time failure — no hold is armed and no Quick
    // point is spent. A fresh turn again, so only the (exhausted) charge count can reject it.
    nextTurn(room, aid);
    const budgetBefore = room.state.activation.turn.phase === "acting" ? room.state.activation.turn.budget.actions : -1;
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: aid, combatantId: "prep", held: HELD } });
    expect(room.state.activation.heldActions["prep"]).toBeUndefined();
    expect(room.state.activation.turn.phase === "acting" ? room.state.activation.turn.budget.actions : -1).toBe(budgetBefore);
  });

  test("an untriggered LAPSE (the preparer's own next activate) spends NOTHING — the ledger stays clean, both charges remain available", () => {
    const { room, aid } = setup();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: aid, combatantId: "prep", held: HELD } });
    expect(room.state.activation.heldActions["prep"]).toEqual(HELD);
    // Never released — end the round without triggering it, then come back around to the
    // preparer's own next activation, which is the lapse boundary.
    nextTurn(room, aid); // the lapse happens on prep's re-`activate_unit` inside here
    expect(room.state.activation.heldActions["prep"]).toBeUndefined();
    // Never consumed — the scene-use resource key never existed (absent = 0 consumed = full,
    // the sparse-absent convention). Both charges are still available.
    expect(room.state.combatants["prep"]!.current.affordanceState?.[SMOKE_GRENADE_ID]?.uses).toBeUndefined();
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "prepare", actorId: aid, combatantId: "prep", held: HELD } });
    expect(room.state.activation.heldActions["prep"]).toEqual(HELD); // still preparable — the gate reads the untouched ledger
  });
});

// ── area-effect dispersal ─────────────────────────────────────────────────────────────────

describe("EncounterRoom — area-effect dispersal through a real end_turn (expiring-cell-effects Phase 2.3, D7)", () => {
  const CLOUD_ID = "T:area:cloud";

  /** A live `AreaEffect`, thrown by "T", `source_next_turn_end` — the shipped Smoke-Charges shape. */
  const cloud = (): AreaEffect => ({
    id: CLOUD_ID,
    origin: squareCell(5, 0),
    shape: "disk",
    size: 2,
    grants: "soft_cover",
    source: "T",
    expiry: { kind: "turn", edge: "end", who: "source" },
    // Stamped 0 — matches the untracked-throw seam this fixture already documents above:
    // the state's `turnOrdinal` is genuinely 0 at this point (nobody has activated yet), so
    // T's first REAL `activate()` call mints a fresh nonzero ordinal, and the first-turn-punt
    // skip check (`appliedTurn !== event.turnOrdinal`) never coincidentally suppresses it.
    appliedTurn: 0,
  });

  function areaRoom(id: string): { room: EncounterRoom; aid: string } {
    const room = new EncounterRoom({ encounterId: id, initial: emptyEncounter(id, id, "2d-square"), dice: scriptedDiceSource([]) });
    const aid = room.join(new FakeSocket(), "a");
    return { room, aid };
  }

  test("source_next_turn_end disperses at the SOURCE's turn-end, not the active combatant's — real end_turn, undoable", () => {
    const { room, aid } = areaRoom("enc-area-dispersal");
    // T (the thrower/source) and O — a genuinely DIFFERENT combatant. source_next_turn_end
    // keys off T specifically; if T were the only combatant on the board, every end_turn
    // fired in this test would BE T's own, and the test could not distinguish "dispersal
    // keys off the source" from a wrong "disperses on any end_turn" implementation.
    for (const c of [at(mech({ id: "T", name: "T" }), 5, 9), at(mech({ id: "O", name: "O" }), 0, 0)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }

    // Seed the cloud directly through a real `area_add` step (the same mechanism a resolved
    // `create_area` clause emits) — landed BEFORE any tracked activation runs for anybody. This
    // mirrors how the Invisible→Hidden precedent above seeds its self-cast `source_next_turn_end`
    // status: the duration bus's `expiresAt` predicate has no per-instance "applied THIS turn"
    // tracking (`durationBus.ts`'s documented first-turn punt), so a self-cast `*_next_turn_end`
    // effect granted DURING an already-active tracked turn would wrongly expire at that SAME
    // turn's own end_turn. Seeding here, before T's activation cycle starts, means T's first
    // tracked turn legitimately IS "T's next turn" relative to the (untracked) throw.
    room.handle(aid, {
      type: "encounter_command",
      seq: 1,
      command: { type: "apply_resolved", actorId: aid, steps: [{ op: "area_add", area: cloud() }], kind: "area_add" },
    });
    expect(room.state.areaEffects?.[CLOUD_ID]).toEqual(cloud());

    // O's turn ends first — NOT the source. The cloud must survive: this is the half that
    // catches an off-by-one (a wrong implementation that disperses on ANY end_turn, or one
    // keyed off the ACTIVE combatant rather than the AreaEffect's own `source`).
    takeTurn(room, aid, "O");
    expect(room.state.areaEffects?.[CLOUD_ID]).toEqual(cloud());

    // T's (the source's) own turn ends — the area expiry fires through the real
    // `turn_ended` area-expiry rule, emitting an `area_remove` step as its own retained resolution.
    takeTurn(room, aid, "T");
    expect(room.state.areaEffects?.[CLOUD_ID]).toBeUndefined();
    expect(room.retainedLog().some((e) => e.tier === "resolution" && e.kind === "area_expiry")).toBe(true);

    // Undo restores the dispersed cloud — `area_remove`'s inverse is `area_add`, the same
    // undo path every other resolution takes; dispersal is exactly as undoable as the throw.
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state.areaEffects?.[CLOUD_ID]).toEqual(cloud());
  });
});

// ── directed-deploy placement gate ─────────────────────────────────────────────────────────
//
// The room-level wall beside `checkActivateSiteRange`, read in `encounterRoom.ts`'s
// `request_activate` pre-dice ladder. The pure rule (`checkDirectedDeployPlacement`) already owns
// all THREE RAW-violation shapes independently in `packages/rules/src/encounter/deploy.test.ts` —
// this file's job is only to prove the gate is RUNG at the room: one representative illegal
// `sites` payload reaches the client as a rejection with the gate's own category, and state is
// unchanged. Byte-identical Jericho clause to `outcomeBatchingWire.integration.test.ts`'s own
// `JERICHO_ENTRY` — a world-level overlay override of the REAL
// `ms_pattern_a_jericho_deployable_cover` system id, not a synthetic stand-in shape.
describe("EncounterRoom — directed-deploy placement gate (jericho-directed-placement 1.4)", () => {
  const JERICHO_ID = "ms_pattern_a_jericho_deployable_cover";
  const JERICHO_ENTRY: OverlayEntry = {
    id: JERICHO_ID,
    effects: [
      {
        kind: "action",
        activation: "quick",
        effect: [
          {
            op: "if",
            cond: { op: "object_group_deployed", who: "self", groupId: "jericho_cover" },
            then: [{ op: "recall_object", groupId: "jericho_cover" }],
            else: [
              {
                op: "deploy_object",
                name: "Jericho Deployable Cover",
                sectionCount: 2,
                kind: "object",
                armor: 0,
                objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
                groupId: "jericho_cover",
              },
            ],
          },
        ],
      },
    ],
  };

  test("a request_activate with an illegal `sites` payload is REJECTED (category 'illegal'); no sections spawn", () => {
    const overlay = { ...SEED_OVERLAY, [JERICHO_ID]: JERICHO_ENTRY };
    const room = new EncounterRoom({
      encounterId: "enc-jericho-gate",
      initial: emptyEncounter("enc-jericho-gate", "enc-jericho-gate", "2d-square"),
      overlay,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const caster = at(
      mech({ id: "C", name: "Caster", equippedSystems: [{ id: JERICHO_ID, instanceId: "system:0", name: "Jericho Deployable Cover" }] }),
      5,
      5,
    );
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: caster } });

    // One representative illegal `sites` payload: (6,5) is adjacent to the caster, but (40,40)
    // is nowhere near either the caster or (6,5) — RAW requires BOTH cells adjacent to the
    // mech AND to each other, so this exercises the full wall (`checkDirectedDeployPlacement`),
    // not just a count mismatch. The three independent RAW-violation shapes stay owned by the
    // pure rule; this is the room's ONE representative case.
    room.handle(aid, {
      type: "encounter_intent",
      intent: {
        type: "request_activate",
        actor: "C",
        action: JERICHO_ID,
        sites: [
          { grid: "square", x: 6, y: 5 },
          { grid: "square", x: 40, y: 40 },
        ],
      },
    });

    // Establish the POSITIVE first — the rejection actually fired, with the gate's own
    // category — so the state-absence assertion below is measured against a window that a
    // real rejection is known to have occurred in, not a silent no-op nobody observed.
    const rej = a.last("encounter_command_rejected");
    expect(rej).toBeDefined();
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("not a legal placement");

    // State is unchanged: no Jericho sections exist, and the caster is the only combatant.
    expect(room.state.combatants["C:jericho_cover:0"]).toBeUndefined();
    expect(room.state.combatants["C:jericho_cover:1"]).toBeUndefined();
    expect(Object.keys(room.state.combatants)).toEqual(["C"]);
  });
});

// ── the mine-only adjacency wall at the room gate ──────────────────────────────────────────
//
// The mine-only ADDITION to the gate just above: `checkMineAdjacency`, rung beside
// `checkDirectedDeployPlacement` for any `intent.action` that gathers a `deploy_mine` atom
// (`directedDeployRequirement`'s `mine: true`). The pure rule
// (`checkMineAdjacency`/`legalDirectedDeployCells`'s `mine` filter) already owns the RAW cases
// and the gate/enumeration-agreement proof in `packages/rules/src/encounter/deploy.test.ts` —
// this file's job is only to prove THIS wall, specifically, is rung at the room: one
// representative illegal `sites` payload (a cell that's a legal directed-deploy placement in
// EVERY other respect, but adjacent to an already-placed mine) is rejected, and no mine spawns.
describe("EncounterRoom — mine-adjacency placement gate (deployable-mine-affordances 1.8)", () => {
  const MINE_TEST_ID = "ms_test_mine_gate";
  const MINE_TEST_ENTRY: OverlayEntry = {
    id: MINE_TEST_ID,
    effects: [
      {
        kind: "action",
        activation: "quick",
        effect: [{ op: "deploy_mine", name: "Test Mine", burstRadius: 1, damage: 5, damageType: "kinetic", groupId: "test_mine" }],
      },
    ],
  };

  test("a `sites` payload adjacent to the deployer but ALSO adjacent to an existing mine is REJECTED (category 'illegal'); no mine spawns", () => {
    const overlay = { ...SEED_OVERLAY, [MINE_TEST_ID]: MINE_TEST_ENTRY };
    const room = new EncounterRoom({
      encounterId: "enc-mine-adjacency-gate",
      initial: emptyEncounter("enc-mine-adjacency-gate", "enc-mine-adjacency-gate", "2d-square"),
      overlay,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const caster = at(
      mech({ id: "C", name: "Caster", equippedSystems: [{ id: MINE_TEST_ID, instanceId: "system:0", name: "Test Mine System" }] }),
      5,
      5,
    );
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: caster } });

    // An existing mine at (7,5): distance 1 (Chebyshev) from (6,5), the cell about to be picked.
    const existingMine = at(unwrap(spawnMine({ combatantId: "existing-mine", name: "Existing Mine", burstRadius: 1, damage: 5, damageType: "kinetic" })), 7, 5);
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: existingMine } });

    // The one representative illegal payload: (6,5) is adjacent to the caster (5,5) and would
    // otherwise be a perfectly legal directed-deploy placement — free, unoccupied, on open
    // terrain — isolating the mine-ONLY violation from the generic wall `checkDirectedDeployPlacement`
    // already covers (that gate's own three RAW-violation shapes stay owned by the pure rule above).
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "C", action: MINE_TEST_ID, sites: [{ grid: "square", x: 6, y: 5 }] },
    });

    // Establish the POSITIVE first — the rejection actually fired, with the gate's own category
    // and `checkMineAdjacency`'s own specific wording — so the state-absence assertion below is
    // measured against a window a real rejection is known to have occurred in.
    const rej = a.last("encounter_command_rejected");
    expect(rej).toBeDefined();
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain("mine");

    // State is unchanged: no new mine spawned, and the only combatants are the caster + the
    // pre-existing mine.
    expect(room.state.combatants["C:test_mine"]).toBeUndefined();
    expect(Object.keys(room.state.combatants).sort()).toEqual(["C", "existing-mine"]);
  });

  test("the SAME cell, with no existing mine nearby, is ACCEPTED — proving the wall (not the generic adjacency check) is what rejected it above", () => {
    const overlay = { ...SEED_OVERLAY, [MINE_TEST_ID]: MINE_TEST_ENTRY };
    const room = new EncounterRoom({
      encounterId: "enc-mine-adjacency-gate-control",
      initial: emptyEncounter("enc-mine-adjacency-gate-control", "enc-mine-adjacency-gate-control", "2d-square"),
      overlay,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const caster = at(
      mech({ id: "C", name: "Caster", equippedSystems: [{ id: MINE_TEST_ID, instanceId: "system:0", name: "Test Mine System" }] }),
      5,
      5,
    );
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: caster } });

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "C", action: MINE_TEST_ID, sites: [{ grid: "square", x: 6, y: 5 }] },
    });

    expect(a.last("encounter_command_rejected")).toBeUndefined();
    expect(room.state.combatants["C:test_mine"]).toBeDefined();
    expect(room.state.combatants["C:test_mine"]!.mineProfile).toBeDefined();
  });

  // `refereeIntent`'s post-resolve auto-reveal sweep walks every combatant id named by the
  // resolution's OWN steps and un-conceals any that are concealed — which will happily catch a
  // mine the SAME `deploy_mine` activation just spawned `concealed: true` (`spawnMine`).
  // `deploy_object`'s Jericho/turret spawns are never concealed, so the collision is only
  // reachable once a content clause drives a concealed spawn through the generic
  // `request_activate` rail. This is the REAL room/referee path, one tier above
  // `interpret.deployMine.test.ts`'s atom-only proof, which never exercises the sweep at all.
  test("a freshly-deployed mine stays concealed:true through the REAL room — the post-resolve auto-reveal sweep must not un-conceal its own spawn", () => {
    const overlay = { ...SEED_OVERLAY, [MINE_TEST_ID]: MINE_TEST_ENTRY };
    const room = new EncounterRoom({
      encounterId: "enc-mine-stays-concealed",
      initial: emptyEncounter("enc-mine-stays-concealed", "enc-mine-stays-concealed", "2d-square"),
      overlay,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    const caster = at(
      mech({ id: "C", name: "Caster", equippedSystems: [{ id: MINE_TEST_ID, instanceId: "system:0", name: "Test Mine System" }] }),
      5,
      5,
    );
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: caster } });

    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "C", action: MINE_TEST_ID, sites: [{ grid: "square", x: 6, y: 5 }] },
    });

    expect(a.last("encounter_command_rejected")).toBeUndefined();
    const mine = room.state.combatants["C:test_mine"];
    expect(mine).toBeDefined();
    expect(mine!.concealed).toBe(true);
  });
});

/**
 * The room-tier REFUSAL witness for `pg_thermite_charge`'s Limited-1 cap. A frozen
 * affordance `cap` is not enforcement on its own (`packages/rules`'
 * `deployablesSurfacing.test.ts` proves the FREEZE off a real spawn); this proves the actual
 * REJECTION at the one wall that reads it, `checkGrantedActionLegality` (rung pre-dice in
 * `resolveIntent`, `encounterRoom.ts`).
 *
 * `pg_thermite_charge:0`'s overlay entry is deliberately `{"effects": []}`, so this does NOT prove
 * "the second deploy is refused after a real first deploy" — nothing can actually deploy yet. It
 * proves the narrower, still load-bearing claim: `checkGrantedActionLegality` runs BEFORE any
 * overlay resolution (ahead of `checkActionUseLegality`'s once-per-turn ledger and any dice), so
 * seeding the engine's OWN consumed-count ledger (`current.affordanceState[<key>].uses` — seed the
 * CONSUMED count, never a bare available-count key) to the cap's `max` produces a REAL, positive-witness rejection
 * with a real reason string, not a silent no-op. The Limited-1 wall is live at the room tier the
 * moment content is authored to reach it, not merely a frozen number nobody reads.
 */
describe("EncounterRoom — pg_thermite_charge's Limited-1 cap is enforced at the room tier (thermite-charge-deploy-path Phase 1.2/1.4)", () => {
  const THERMITE_ITEM = "pg_thermite_charge";
  const THERMITE_ID = grantedAffordance(THERMITE_ITEM, 0).key;
  const CAP = { grain: "scene" as const, max: 1 };

  /** A pilot hand-frozen with the SAME affordance record `freezePilotGearActionIds`/
   * `freezePilotGearActionCaps` freeze for `pg_thermite_charge` off a real spawn (proven in
   * `packages/rules`' `deployablesSurfacing.test.ts`) — mirrors this file's own `everestMech`/`npcUnit`
   * convention of hand-building a combatant carrying what a real spawn would freeze, so the room-tier
   * enforcement proof doesn't pay for a full compendium-backed spawn in this unit. */
  function warblerPilot(id: string, uses?: Record<string, number>): Combatant {
    return {
      id, kind: "pilot", name: "WARBLER",
      base: {
        maxHp: 8, armor: 0, evasion: 8, edef: 8, speed: 5, size: 0.5, attackBonus: 0, allegiance: "pc",
        affordances: [grantedAffordance(THERMITE_ITEM, 0, { cap: CAP })],
      },
      current: { hp: 8, ...(uses ? { affordanceState: Object.fromEntries(Object.entries(uses).map(([k, n]) => [k, { uses: n }])) } : {}) },
      statuses: [],
    };
  }
  function seed(uses?: Record<string, number>): { room: EncounterRoom; aid: string; a: FakeSocket } {
    const room = new EncounterRoom({ encounterId: `enc-thermite-${Math.random().toString(36).slice(2)}`, initial: emptyEncounter("enc-thermite", "enc-thermite"), dice: scriptedDiceSource([]) });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: warblerPilot("wp", uses) } });
    return { room, aid, a };
  }

  test("wall: checkGrantedActionLegality is OPEN on a fresh spawn (nothing consumed yet) — the rejection below is discriminating, not vacuous", () => {
    const { room } = seed();
    expect(checkGrantedActionLegality({ state: room.state, actor: "wp", action: THERMITE_ID })).toEqual({ ok: true, value: undefined });
  });

  // The sanctioned hand-seed (`turretDronesRealSpawn.test.ts`'s precedent): seed the engine's own
  // CONSUMED-count ledger key at construction time, never a bare available-count key, and never
  // by mutating `room.state` post-hoc (the room's `EncounterHistory` owns that state).
  test("wall: an activation is REJECTED with a real reason once the engine's own CONSUMED count (the affordance ledger slot pg_thermite_charge:0) reads the cap's max", () => {
    const { room, aid, a } = seed({ [THERMITE_ID]: CAP.max });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "wp" } });

    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "wp", action: THERMITE_ID } });

    const rejection = a.last("encounter_command_rejected");
    expect(rejection?.reason).toBeDefined();
    expect(rejection!.reason).toContain("already spent");
  });
});

/**
 * The REAL two-shot, upgrading the hand-seeded witness just above. That test proves the wall is
 * live but hand-seeds the consumed-count ledger directly, so it does NOT prove the real story:
 * deploy once for real, second deploy refused. This one deploys through the genuine
 * `request_activate` → `deploy_mine` → `spawnMine` path (no hand-seeded resource), then repeats
 * the SAME intent and asserts the room's own `spend_action_use` fold (fired by `refereeIntent`
 * after the first resolution) is what rejects the second — closing the seam the hand-seeded test
 * leaves open, where mint-off-a-real-spawn and wall-reads-the-cap are proven separately and
 * joined only by a shared literal id.
 *
 * The overlay entry below is a hand-typed mirror of the SHIPPED `pg_thermite_charge` sidecar
 * entry (`packs/core-rulebook/sidecar/overlay/pg_thermite_charge.json`) — this file's convention
 * for every room-tier overlay fixture (`MINE_TEST_ENTRY` above, `JERICHO_ENTRY`, etc. are all
 * hand-typed literals, never loaded off disk); the pack's own entry test is what pins the
 * SHIPPED file's exact bytes against this same shape.
 */
describe("EncounterRoom — pg_thermite_charge's REAL two-shot: deploy once for real, second deploy refused (thermite-charge-deploy-path Phase 2.4)", () => {
  const THERMITE_ENTRY: OverlayEntry = {
    id: "pg_thermite_charge",
    effects: [
      {
        kind: "action",
        activation: "quick",
        effect: [
          {
            op: "deploy_mine",
            name: "Thermite Charge",
            burstRadius: 1,
            damage: 3,
            damageType: "energy",
            ap: true,
            objectDamage: 10,
            saveAxis: "engineering",
            trigger: "remote",
            groupId: "thermite_charge",
          },
        ],
      },
    ],
  };
  const THERMITE_ITEM = "pg_thermite_charge";
  const THERMITE_ID = grantedAffordance(THERMITE_ITEM, 0).key; // composite id — resolves to the bare entry above via gatherActions' composite→bare fallback (the `pg_frag_grenades` precedent).
  const CAP = { grain: "scene" as const, max: 1 };

  function warblerPilot(id: string): Combatant {
    return {
      id,
      kind: "pilot",
      name: "WARBLER",
      pos: { grid: "square", x: 5, y: 5 },
      base: {
        maxHp: 8, armor: 0, evasion: 8, edef: 8, speed: 5, size: 0.5, saveTarget: 10, attackBonus: 0, allegiance: "pc",
        affordances: [grantedAffordance(THERMITE_ITEM, 0, { cap: CAP })],
      },
      current: { hp: 8 },
      statuses: [],
    };
  }

  test("deploy once — a real mine mints, concealed, remote-triggered; deploy AGAIN — REJECTED ('already spent'), no second mine", () => {
    const overlay = { ...SEED_OVERLAY, [THERMITE_ENTRY.id]: THERMITE_ENTRY };
    const room = new EncounterRoom({
      encounterId: `enc-thermite-real-${Math.random().toString(36).slice(2)}`,
      initial: emptyEncounter("enc-thermite-real", "enc-thermite-real", "2d-square"),
      overlay,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: warblerPilot("wp") } });
    // The scene-cap decrement only folds while `turn.phase === "acting"` (`refereeIntent.ts`'s
    // `acting` gate) — mirrors the sibling test's own `activate_unit` call, without which the
    // FIRST deploy would succeed but never decrement the ledger, silently defeating this whole
    // test (measured: omitting this call left the second deploy un-rejected).
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "wp" } });

    // ── First deploy: real content, real placement, real mine ───────────────────────────────
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "wp", action: THERMITE_ID, sites: [{ grid: "square", x: 6, y: 5 }] },
    });
    expect(a.last("encounter_command_rejected")).toBeUndefined();
    const mine = room.state.combatants["wp:thermite_charge"];
    expect(mine).toBeDefined();
    expect(mine!.mineProfile?.trigger).toBe("remote");
    expect(mine!.mineProfile?.burstRadius).toBe(1);
    expect(mine!.concealed).toBe(true);

    // ── Advance to a NEW turn before the second attempt. The Limited-1 cap is a SCENE grain
    // (spans the whole encounter), distinct from the once-per-turn `actionUses` wall that ALSO
    // covers granted actions — attempting the second deploy in the SAME turn hits the once-per-
    // turn wall first ("has already used this action this turn"), which is a real rejection but
    // the WRONG one for this test: it would pass even if the scene cap were completely unwired.
    // Ending the turn and re-activating the sole combatant opens a fresh turn where the
    // once-per-turn ledger has reset but the scene ledger has not — isolating the assertion this
    // test exists to make.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "wp" } });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "wp" } });

    // ── Second deploy: a DIFFERENT site — (4,5), still adjacent to the deployer at (5,5), but
    // NOT adjacent to the first mine at (6,5) (distance 2) — deliberately clear of the
    // mine-adjacency wall (`checkMineAdjacency`) so the assertion below isolates the CAP wall,
    // not the placement wall. Measured: reusing the same (6,5) site here fires "too close to
    // Thermite Charge" from the adjacency wall first, masking whether the cap wall does
    // anything at all.
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "wp", action: THERMITE_ID, sites: [{ grid: "square", x: 4, y: 5 }] },
    });
    const rejection = a.last("encounter_command_rejected");
    expect(rejection?.reason).toBeDefined();
    expect(rejection!.reason).toContain("already spent");

    // Still exactly one mine — the refusal didn't silently mint a second.
    expect(Object.keys(room.state.combatants).filter((id) => id.startsWith("wp:thermite_charge"))).toEqual(["wp:thermite_charge"]);
  });
});

/**
 * The COMMS feed line for a GM ruling.
 *
 * The bridge is generic — `onApplied` → `commandLabel` → `feed.command` — so it is tempting to
 * infer that a labelled command automatically reaches the feed. That inference is exactly the
 * trap: `grant_ruling` is a HOOKED command, and hooked commands take `applyHookedCommand`'s path
 * rather than the plain `applyCommand` one. Whether `onApplied` still runs there is a fact about
 * that method, not about `commandLabel`. Measured here.
 */
describe("a GM ruling reaches the COMMS feed carrying its reason (ad-hoc-gm-rulings 3.3)", () => {
  function roomWithUnit(id: string) {
    const feed = spyBridge();
    const room = new EncounterRoom({
      encounterId: id,
      initial: emptyEncounter(id, id),
      dice: scriptedDiceSource([]),
      feed,
    });
    const sock = new FakeSocket();
    const aid = room.join(sock, "gm");
    room.handle(aid, {
      type: "encounter_command",
      seq: 1,
      command: { type: "add_combatant", actorId: aid, combatant: mech({ id: "u1", name: "Rig", maxHp: 10, evasion: 8, armor: 0 }) },
    });
    feed.commands.length = 0;
    return { room, feed, aid };
  }

  test("the feed line names the unit, the ruling, AND the GM's stated reason", () => {
    const { room, feed, aid } = roomWithUnit("enc-ruling-feed");
    room.handle(aid, {
      type: "encounter_command",
      seq: 2,
      command: {
        type: "grant_ruling",
        actorId: aid,
        combatantId: "u1",
        status: "GM Ruling: Called Shot",
        ruling: { reason: "great idea with the smoke", accuracy: 1 },
      },
    });
    const line = feed.commands.find((c) => c.label === "GM ruling");
    expect(line).toBeDefined();
    // The reason is the whole point: a player who can see WHY they have a chip accepts it,
    // where an unexplained one reads as a bug.
    expect(line!.detail).toContain("great idea with the smoke");
    expect(line!.detail).toContain("Rig");
    expect(line!.detail).toContain("GM Ruling: Called Shot");
  });

  test("a REJECTED ruling produces no feed line — the wall runs before the bridge", () => {
    // The discriminating half: without it, "a line appeared" could be true for a ruling the
    // referee refused, which would announce to the table something that never happened.
    const { room, feed, aid } = roomWithUnit("enc-ruling-feed-reject");
    room.handle(aid, {
      type: "encounter_command",
      seq: 2,
      command: {
        type: "grant_ruling",
        actorId: aid,
        combatantId: "u1",
        status: "Impaired", // reserved — the referee-tier gate refuses it
        ruling: { reason: "should not be announced", accuracy: 1 },
      },
    });
    expect(feed.commands.find((c) => c.label === "GM ruling")).toBeUndefined();
  });
});

/**
 * **The area fan-out's reaction spend actually reaches the ledger** — `area-attack-resource-cap-
 * consume` Phase 2.
 *
 * `resolveAreaAttack` calls `resolveSingleTarget` once per caught target and used to keep only
 * `command.steps`/`warnings`, dropping every sub-resolution's `reactionSpentBy`. The rules layer
 * still halved the damage and still emitted the `Braced` status — everything a rules-tier test
 * looks at — but `refereeIntent` folds `reactionSpentBy` into `spend_reaction` SIBLINGS of the
 * resolution batch, so with the field missing **the room folded nothing and a defender who Braced
 * against a Blast kept their reaction.** Only a room can see that: `packages/rules` has no
 * `activation.reactionSlot`/`reactionUses` to spend.
 *
 * **Nothing here pre-seeds a reaction ledger, and that is the point** (`decisions/0158`'s sibling
 * discipline, recorded in `docs/agents/memories/test-evidence-discipline.md`): a fixture that
 * hands the engine the state it was supposed to write cannot witness the write going missing. The
 * witness is a defender who Braces, then is REFUSED a second Brace the same round — with the
 * refusal's only cause being the first Blast's own committed spend.
 *
 * Two Blasts in one turn use the established vehicle: a real mid-turn
 * `grant_action_allowance{actionId:"skirmish"}` fired `on_hit` by the first shot (a pre-seeded
 * allowance does not survive `activate_unit`'s reset — see the Lunge describe's header).
 */
describe("EncounterRoom — an area attack SPENDS the reaction its caught target braced with (Phase 2)", () => {
  const GRANT_ID = "fx_area_brace_bonus_skirmish";
  /** UNCAPPED and deliberately so — it is the vehicle for a second shot, not part of the subject. */
  const FX_GRANT_SKIRMISH: OverlayEntry = {
    id: GRANT_ID,
    effects: [{ kind: "triggered", on: "attack", match: { family: "attack", hit: true }, effect: [{ op: "grant_action_allowance", actionId: "skirmish" }] }],
  };
  const overlay = { ...SEED_OVERLAY, [GRANT_ID]: FX_GRANT_SKIRMISH };

  /** A Main-mount Blast 2 launcher — aimed at d1, the template also catches d2 one cell over. */
  const BLAST_WEAPON: WeaponProfile = { id: "w_area_brace_blast", name: "Test Brace Mortar", type: "Launcher", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }, { kind: "blast", val: 2 }] };

  const blastAttacker = (id: string): Combatant =>
    ({
      id, kind: "mech", name: id, pos: { grid: "square", x: 0, y: 0 },
      base: {
        maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, 
        // A fat attack bonus so EVERY d20 in the uniform dice script below clears evasion 8 even
        // after the Braced target's own +1 Difficulty die subtracts — the second shot draws that
        // extra die, which would otherwise shift the whole script by one position.
        attackBonus: 10, allegiance: "pc",
        pilotEffectIds: [GRANT_ID],
        weapons: [BLAST_WEAPON],
      },
      current: { hp: 20, heat: 0 }, statuses: [],
    });

  /** **`kind: "mech"` is load-bearing** — the registry offers Brace to mechs only (NPCs cannot Brace). */
  const bracer = (id: string, x: number): Combatant =>
    ({
      id, kind: "mech", name: id, pos: { grid: "square", x, y: 0 },
      base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
      current: { hp: 20, heat: 0 }, statuses: [],
    });

  // Uniform 4s: every damage die is 4, every d20 is 4 + attackBonus 10 = 14 >= evasion 8 (and a
  // natural 4 never crits), and every Difficulty die subtracts 4, leaving 10 — still a hit. A
  // uniform script cannot desync when a Braced target adds a die to a later shot.
  const DICE = new Array(60).fill(4) as number[];

  function braceRoom() {
    const room = new EncounterRoom({
      encounterId: `enc-area-brace-${Math.random().toString(36).slice(2)}`,
      initial: emptyEncounter("enc-area-brace", "enc-area-brace", "2d-square"),
      dice: scriptedDiceSource(DICE),
      overlay,
    });
    const a = new FakeSocket();
    const aid = room.join(a, "a");
    for (const c of [blastAttacker("atk"), bracer("d1", 4), bracer("d2", 5)]) {
      room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
    }
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    return { room, aid };
  }
  /**
   * BOTH caught mechs' answers are recorded on the intent, which is what keeps this a one-shot
   * resolve. Since `area-attack-reaction-offers` Phase 1.1 the fan-out is INTERACTIVE — an
   * eligible caught mech with no recorded answer halts the whole resolution with a
   * `brace:<id>` prompt instead of being declined for silently — so d2's explicit
   * `"decline"` is now what this describe's subject (d1's spend reaching the ledger) needs in
   * order to commit at all. Before Phase 1.1 the omission read as "d2 declined"; it now reads as
   * "d2 hasn't answered yet". d2 still takes full damage, so every positive control below keeps
   * the meaning it had. The prompt path itself is proven in
   * `promptRoundtrip.integration.test.ts`'s area-Blast describe.
   */
  const blast = () => ({ type: "encounter_intent" as const, intent: { type: "request_attack" as const, attacker: "atk", weapon: BLAST_WEAPON.id, target: { kind: "unit" as const, id: "d1" }, accuracy: 0, choices: { "brace:d1": "brace", "brace:d2": "decline" } } });

  const slotOf = (room: EncounterRoom, id: string) => room.state.activation.reactionSlot[id] ?? REACTION_SLOT_ALLOWANCE;
  const bracesUsed = (room: EncounterRoom, id: string) => room.state.activation.reactionUses[id]?.["brace"] ?? 0;
  const braced = (room: EncounterRoom, id: string) => room.state.combatants[id]!.statuses.some((s) => s.name === "Braced");
  const hpOf = (room: EncounterRoom, id: string) => room.state.combatants[id]!.current.hp;

  test("the caught target's Brace lands AND its reaction is actually spent (slot + named cap)", () => {
    const { room, aid } = braceRoom();
    expect(slotOf(room, "d1")).toBe(REACTION_SLOT_ALLOWANCE); // nothing seeded either way
    expect(bracesUsed(room, "d1")).toBe(0);
    room.handle(aid, blast());
    // Positive controls: the fan-out caught BOTH, and d1's Brace genuinely fired — d1 carries the
    // durational status and took Resistance-halved damage (ceil(4/2) = 2) where d2, with no
    // recorded answer, took the full 4. Without these the ledger assertions could be satisfied by
    // an attack that never reached d1 at all.
    expect(braced(room, "d1")).toBe(true);
    expect(braced(room, "d2")).toBe(false);
    expect(hpOf(room, "d1")).toBe(18);
    expect(hpOf(room, "d2")).toBe(16);
    // The drop itself: before Phase 2 both of these stayed at their unspent values.
    expect(slotOf(room, "d1")).toBe(0);
    expect(bracesUsed(room, "d1")).toBe(1);
    expect(slotOf(room, "d2")).toBe(REACTION_SLOT_ALLOWANCE); // no cross-target bleed
  });

  test("a SECOND Blast the same round finds d1's reaction spent and refuses the Brace", () => {
    // The fire-twice half. The refusal's ONLY source is the first Blast's own committed spend —
    // with the spend missing, d1 Braces on every Blast of the round, forever.
    const { room, aid } = braceRoom();
    room.handle(aid, blast());
    expect(bracesUsed(room, "d1")).toBe(1);
    // The first shot's hits granted the bonus Skirmish that makes the second shot legal at all.
    expect(room.state.combatants["atk"]!.current.resources?.[grantedActionAllowanceKey("skirmish")]).toBeGreaterThan(0);
    const hpBefore = hpOf(room, "d1");
    room.handle(aid, blast());
    const second = room.retainedLog().filter((e) => e.tier === "resolution")[1]!;
    expect(second.steps.filter((s) => s.op === "to_hit")).toHaveLength(2); // the attack still happened
    expect(second.steps.some((s) => s.op === "status_add" && (s as { status?: string }).status === "Braced")).toBe(false);
    expect(hpOf(room, "d1")).toBe(hpBefore - 4); // FULL damage this time — no Resistance
    expect(bracesUsed(room, "d1")).toBe(1); // unchanged, not double-spent
    expect(slotOf(room, "d1")).toBe(0);
  });

  test("undo REFUNDS the reaction and redo re-spends it exactly once", () => {
    // Both Phase-1/Phase-2 fields ride the same `apply_resolved` batch (the cap step folded into
    // `command.steps`, the reaction as a `spend_reaction` sibling), so undo must return the
    // defender's reaction with the rest of it. Asserted rather than assumed (the tracker's risks).
    const { room, aid } = braceRoom();
    room.handle(aid, blast());
    expect(slotOf(room, "d1")).toBe(0);
    room.handle(aid, { type: "encounter_undo" });
    expect(slotOf(room, "d1")).toBe(REACTION_SLOT_ALLOWANCE);
    expect(bracesUsed(room, "d1")).toBe(0);
    expect(braced(room, "d1")).toBe(false); // the whole batch came back out, not just the ledger
    expect(hpOf(room, "d1")).toBe(20);
    room.handle(aid, { type: "encounter_redo" });
    expect(slotOf(room, "d1")).toBe(0);
    expect(bracesUsed(room, "d1")).toBe(1); // exactly one, not two
    expect(braced(room, "d1")).toBe(true);
  });
});
