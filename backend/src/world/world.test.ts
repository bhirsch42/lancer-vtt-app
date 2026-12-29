/**
 * World-folder persistence (`WorldStore`) tests.
 *
 * Proves:
 *  - **A per-domain round-trip** (game, roster, encounter-log): write a domain
 *    through a store, read it back, identical.
 *  - **Kill/reboot → state identical**: apply commands to write-through rooms, drop
 *    them, re-`boot` a brand-new `WorldRooms` from the same store, and assert the raw
 *    state (and encounter forward-log) is exactly what it was — while the undo stacks
 *    reset, because they are memory-only.
 *  - **A hand-edited fixture world loads** (the folder is hand-editable): seed
 *    a store from plain blobs (the in-memory analogue of editing the files) and
 *    boot it.
 *
 * Both store impls are exercised: `InMemoryWorldStore` for the bulk (fast, no
 * disk) and `FsWorldStore` against a real temp directory for the round-trip that
 * proves the on-disk layout + newline-delimited log actually persist.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CURRENT_ENCOUNTER_SCHEMA_VERSION,
  CURRENT_SCHEMA_VERSION,
  emptyGame,
  emptyRoster,
  emptyEncounter,
  type Combatant,
  type GameState,
  type RosterState,
  type ForwardLogEntry,
} from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import type { RoomSocket } from "../encounterRoom";
import { InMemoryWorldStore } from "./memoryStore";
import { FsWorldStore } from "./fsStore";
import { WorldRooms } from "./rooms";
import type { WorldStore } from "./store";

/** A no-op socket — the rooms broadcast through it; the tests read room state. */
class SinkSocket implements RoomSocket {
  send(): void {}
}

/** A minimal valid mech combatant fixture (frozen base + tracked current). */
function mech(id: string, name: string, maxHp = 10): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: maxHp, heat: 0 },
    statuses: [],
  };
}

// A shared compendium + a deterministic dice factory so encounter resolutions are
// reproducible across boots.
const compendium = loadCoreCompendium();
const diceFor = () => scriptedDiceSource([10, 3, 3]); // to-hit, then damage dice

describe("WorldStore — per-domain round-trip (both impls)", () => {
  const impls: Array<[string, () => Promise<{ store: WorldStore; cleanup: () => Promise<void> }>]> = [
    [
      "InMemoryWorldStore",
      async () => ({ store: new InMemoryWorldStore(), cleanup: async () => {} }),
    ],
    [
      "FsWorldStore",
      async () => {
        const dir = await mkdtemp(join(tmpdir(), "lvtt-world-"));
        return { store: new FsWorldStore(dir), cleanup: () => rm(dir, { recursive: true, force: true }) };
      },
    ],
  ];

  for (const [name, make] of impls) {
    test(`${name}: game (session.json) round-trips`, async () => {
      const { store, cleanup } = await make();
      try {
        const state: GameState = {
          ...emptyGame("g1", "Round Trip"),
          slots: { s1: { id: "s1", name: "Alice", role: "gm", viewState: { activeBanner: null } } },
          passwordHash: "argon2id$hash",
        };
        await store.writeSession({ state });
        const back = await store.readSession();
        expect(back?.state).toEqual(state);
      } finally {
        await cleanup();
      }
    });

    test(`${name}: roster (roster.json) round-trips`, async () => {
      const { store, cleanup } = await make();
      try {
        const state: RosterState = {
          ...emptyRoster(),
          pilots: { p1: { id: "p1", callsign: "R", name: "J", level: 2, owner: "s1", mechSkills: { hull: 1, agi: 0, sys: 0, eng: 0 }, skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {}, mechs: [] } },
        };
        await store.writeRoster({ state });
        const back = await store.readRoster();
        expect(back?.state).toEqual(state);
      } finally {
        await cleanup();
      }
    });

    test(`${name}: encounter snapshot + forward-log round-trip`, async () => {
      const { store, cleanup } = await make();
      try {
        const enc = { ...emptyEncounter("enc1", "Fight"), combatants: { c1: mech("c1", "Everest") }, order: ["c1"] };
        await store.writeEncounterSnapshot("enc1", { state: enc });
        const entries: ForwardLogEntry[] = [
          { tier: "manual", actorId: "a", kind: "set_hp", steps: [] },
          { tier: "resolution", actorId: "a", kind: "attack", steps: [{ op: "hp_delta", target: "c1", delta: -3 }] },
        ];
        for (const e of entries) await store.appendEncounterLog("enc1", e);

        expect((await store.readEncounterSnapshot("enc1"))?.state).toEqual(enc);
        expect(await store.readEncounterLog("enc1")).toEqual(entries);
        expect(await store.listEncounters()).toEqual(["enc1"]);
      } finally {
        await cleanup();
      }
    });
  }
});

describe("FsWorldStore — on-disk layout", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lvtt-world-fs-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("writes the documented per-domain files (session.json, roster.json, encounters/<id>.{json,log})", async () => {
    const store = new FsWorldStore(dir);
    await store.writeSession({ state: emptyGame("g", "W") });
    await store.writeRoster({ state: emptyRoster() });
    await store.writeEncounterSnapshot("e1", { state: emptyEncounter("e1", "E") });
    await store.appendEncounterLog("e1", { tier: "manual", actorId: "a", kind: "set_hp", steps: [] });

    expect((await readdir(dir)).sort()).toEqual(["encounters", "roster.json", "session.json"]);
    expect((await readdir(join(dir, "encounters"))).sort()).toEqual(["e1.json", "e1.log"]);
    // The log is newline-delimited JSON (one entry per line — hand-readable).
    const logText = await readFile(join(dir, "encounters", "e1.log"), "utf8");
    expect(logText.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(logText.trim())).toEqual({ tier: "manual", actorId: "a", kind: "set_hp", steps: [] });
    // session.json is hand-editable pretty JSON holding the Game.
    expect(JSON.parse(await readFile(join(dir, "session.json"), "utf8")).state.name).toBe("W");
  });
});

describe("WorldRooms.boot — kill/reboot → state identical (Story B/C)", () => {
  test("roster: write-through commands survive a reboot; undo stack resets", async () => {
    const store = new InMemoryWorldStore();

    // Lifetime 1: boot, apply two roster commands through the write-through room.
    const w1 = await WorldRooms.boot(store, { compendium, diceFor });
    // The socket binds to a verified slot id. This
    // world has no slots yet → the empty-slots carve-out resolves every actor to `gm`,
    // so the GM-id bind is allowed anything. No envelope `actorId` (server-stamped).
    const a = w1.roster.join(new SinkSocket(), "gm");
    await w1.roster.handle(a, {
      type: "roster_command", seq: 1,
      command: { type: "create_pilot", actorId: a, pilotId: "p", callsign: "RR", name: "J", owner: a },
    });
    await w1.roster.handle(a, {
      type: "roster_command", seq: 1,
      command: { type: "set_level", actorId: a, pilotId: "p", level: 3 },
    });
    const stateBefore = w1.roster.state;
    expect(stateBefore.pilots["p"]!.level).toBe(3);

    // Kill (drop w1) → reboot a brand-new WorldRooms from the SAME store.
    const w2 = await WorldRooms.boot(store, { compendium, diceFor });
    expect(w2.roster.state).toEqual(stateBefore); // raw state identical
    // Undo is memory-only: the rebooted room has no undo for the actor.
    const a2 = w2.roster.join(new SinkSocket(), "gm");
    await w2.roster.handle(a2, { type: "roster_undo" });
    expect(w2.roster.state.pilots["p"]!.level).toBe(3); // nothing to undo → unchanged
  });

  test("roster: a roster.json persisted under an OLDER schemaVersion is migrated forward on boot", async () => {
    // Regression for the world-load path skipping `migrate()`: a roster.json written
    // under schema v2 has pilots with NO `licenses` array.
    // The reducer + editor trust the current shape (`spentLicenseRanks` iterates
    // `pilot.licenses`), so boot must run the blob through `migrate()` — otherwise
    // `pilot.licenses` is undefined and editing the pilot throws on `Symbol.iterator`.
    const store = new InMemoryWorldStore();
    const v2Roster = {
      schemaVersion: 2,
      pilots: {
        p: { id: "p", callsign: "RR", name: "J", level: 3, owner: "gm", skills: {}, talents: {}, mechs: [] },
      },
    };
    await store.writeRoster({ state: v2Roster as unknown as RosterState });

    const w = await WorldRooms.boot(store, { compendium, diceFor });
    const pilot = w.roster.state.pilots["p"]!;
    // v2→v3 seeded the free, max-rank GMS license; the field is now a real array.
    expect(Array.isArray(pilot.licenses)).toBe(true);
    expect(pilot.licenses).toContainEqual({ id: "gms", rank: 3 });
    expect(w.roster.state.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  test("encounter: snapshot + forward-log survive a reboot; replay reproduces the fight", async () => {
    const store = new InMemoryWorldStore();

    const w1 = await WorldRooms.boot(store, { compendium, diceFor });
    // The ownership gate is live on the world path; drive the encounter as a GM
    // (GM ⇒ allowed anything). The slot id IS the actorId.
    await w1.game.applyGameCommand({ type: "define_slot", actorId: "gm", slotId: "gm", name: "GM", role: "gm" }, "gm");
    const room1 = w1.resolveEncounter("enc");
    // Bind to the verified `gm` slot; the GM may issue anything.
    const a = room1.join(new SinkSocket(), "gm");
    // Add two mechs, then resolve an attack (a `resolution` log entry). No envelope
    // `actorId` — attributed to the bound `gm` slot, which the server stamps.
    await room1.handle(a, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: "gm", combatant: mech("atk", "Attacker") } });
    await room1.handle(a, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: "gm", combatant: mech("def", "Defender") } });
    await room1.handle(a, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    const stateBefore = room1.state;
    const logBefore = room1.retainedLog();
    expect(logBefore.some((e) => e.tier === "resolution")).toBe(true);

    // Reboot from the same store.
    const w2 = await WorldRooms.boot(store, { compendium, diceFor });
    expect(w2.encounterIds()).toContain("enc");
    const room2 = w2.resolveEncounter("enc");
    expect(room2.state).toEqual(stateBefore); // raw snapshot identical
    expect(room2.retainedLog()).toEqual(logBefore); // forward-log identical (durable)
    // The replay record survived: replaying the rehydrated log over the pre-attack
    // state reproduces the defender's post-attack HP.
    const preAttack = { ...stateBefore, combatants: { atk: stateBefore.combatants["atk"]!, def: mech("def", "Defender") } };
    expect(room2.replay(preAttack).combatants["def"]!.current.hp).toBe(stateBefore.combatants["def"]!.current.hp);
  });

  test("encounter: a duration-bus status expiry is PERSISTED, not just broadcast (Increment 2 × effects-engine D7)", async () => {
    // The duration bus expires a status at turn end via `expireAtLifecycle`, which on the
    // world path must route through `flushThenBroadcast` (not a bare `broadcastChange`)
    // so the wear-off is ack-after-write. Without that, the expiry would broadcast but
    // never persist — and because the carrier here has NO marked burn, no later
    // `tickCurrentBurn` flush would mask the gap, so a reboot would resurrect the
    // already-expired status (no `tickBurn` flush masks the gap). We assert it stays gone
    // across the restart.
    const store = new InMemoryWorldStore();
    const w1 = await WorldRooms.boot(store, { compendium, diceFor });
    await w1.game.applyGameCommand({ type: "define_slot", actorId: "gm", slotId: "gm", name: "GM", role: "gm" }, "gm");
    const room1 = w1.resolveEncounter("enc");
    const a = room1.join(new SinkSocket(), "gm");
    // Two mechs so the first advance ends `atk`'s turn without rolling the round. No
    // envelope `actorId` — attributed to the bound `gm` slot.
    await room1.handle(a, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: "gm", combatant: mech("atk", "Attacker") } });
    await room1.handle(a, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: "gm", combatant: mech("def", "Defender") } });
    // A timed status on `atk` that expires at the end of the carrier's next turn.
    await room1.handle(a, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: "gm", combatantId: "atk", status: "impaired", expiry: { kind: "turn", edge: "end", who: "target" } } });
    expect(room1.state.combatants["atk"]!.statuses.map((s) => s.name)).toContain("impaired");
    // Activate then end `atk`'s turn → the duration bus expires the status on `end_turn`
    // (the RAW play path; no burn to tick).
    await room1.handle(a, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: "gm", combatantId: "atk" } });
    await room1.handle(a, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: "gm", combatantId: "atk" } });
    expect(room1.state.combatants["atk"]!.statuses).toHaveLength(0); // expired in this lifetime

    // Reboot from the SAME store: the expiry must have been persisted (snapshot + log).
    const w2 = await WorldRooms.boot(store, { compendium, diceFor });
    const room2 = w2.resolveEncounter("enc");
    expect(room2.state.combatants["atk"]!.statuses).toHaveLength(0); // stayed gone — persisted
  });

  test("game: session.json survives a reboot via flushGame", async () => {
    const store = new InMemoryWorldStore();
    const w1 = await WorldRooms.boot(store, { compendium, diceFor });
    // Drive the GameHistory directly + flush, rather than through the Game ws room.
    w1.games.the().applyCommand({ type: "define_slot", actorId: "gm", slotId: "s1", name: "Alice", role: "gm" }, "gm");
    await w1.flushGame();

    const w2 = await WorldRooms.boot(store, { compendium, diceFor });
    expect(w2.games.the().state.slots["s1"]).toEqual({
      id: "s1",
      name: "Alice",
      role: "gm",
      viewState: { activeBanner: null },
    });
  });

  test("game: a remembered reclaim token survives a reboot (Increment 3, Decision 3+8)", async () => {
    const store = new InMemoryWorldStore();
    const w1 = await WorldRooms.boot(store, { compendium, diceFor });
    // A GM defines a player slot, then a player joins it — the room issues + persists a token.
    await w1.game.applyGameCommand({ type: "define_slot", actorId: "gm", slotId: "p1", name: "Alice", role: "player" }, "gm");
    // Mint + persist the slot token at REST (`authenticate`), then bind via the token-only
    // ws hello.
    const auth = await w1.game.authenticate({ slotId: "p1" });
    expect(auth.ok).toBe(true);
    const token = (auth as { value: { token: string } }).value.token;
    const sock = { send: () => {}, close: () => {} };
    const join = await w1.game.hello(sock, { token });
    expect(join.ok).toBe(true);

    // Reboot from the SAME store — the token map rehydrates from session.json, so the
    // same token reclaims the same slot (a player doesn't re-pick after a server bounce).
    const w2 = await WorldRooms.boot(store, { compendium, diceFor });
    expect(w2.game.tokenSnapshot()).toEqual({ p1: token });
    const reclaim = await w2.game.hello({ send: () => {}, close: () => {} }, { token });
    expect(reclaim.ok).toBe(true);
    expect((reclaim as { value: { slot: { id: string } } }).value.slot.id).toBe("p1");
  });
});

describe("WorldRooms.boot — a hand-edited fixture world loads (Decision 8)", () => {
  test("seeds rooms from hand-authored blobs", async () => {
    const store = InMemoryWorldStore.fixture({
      session: {
        state: {
          ...emptyGame("world-1", "Hand Edited"),
          slots: { gm: { id: "gm", name: "Operator", role: "gm", viewState: { activeBanner: null } } },
          passwordHash: null,
        },
      },
      roster: {
        state: {
          ...emptyRoster(),
          pilots: { hero: { id: "hero", callsign: "ACE", name: "Nadia", level: 1, owner: "gm", mechSkills: { hull: 1, agi: 0, sys: 0, eng: 0 }, skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {}, mechs: [] } },
        },
      },
      encounters: {
        skirmish: {
          snapshot: { state: { ...emptyEncounter("skirmish", "Skirmish"), combatants: { c1: mech("c1", "Everest") }, order: ["c1"] } },
          log: [{ tier: "manual", actorId: "gm", kind: "set_hp", steps: [] }],
        },
      },
    });

    const w = await WorldRooms.boot(store, { compendium, diceFor });
    expect(w.games.the().state.name).toBe("Hand Edited");
    expect(w.games.the().state.slots["gm"]!.name).toBe("Operator");
    expect(w.roster.state.pilots["hero"]!.callsign).toBe("ACE");
    expect(w.encounterIds()).toEqual(["skirmish"]);
    const room = w.resolveEncounter("skirmish");
    expect(room.state.combatants["c1"]!.name).toBe("Everest");
    expect(room.retainedLog()).toHaveLength(1);
  });

  test("a fresh/empty world boots clean (empty Game, empty roster, no encounters)", async () => {
    const store = new InMemoryWorldStore();
    const w = await WorldRooms.boot(store, { compendium, diceFor });
    expect(w.roster.state).toEqual(emptyRoster());
    expect(w.encounterIds()).toEqual([]);
    expect(w.games.the().state.slots).toEqual({});
  });
});

// ── Encounter load: the v18 wall + the two wiring sites (`encounter-migrator-unwired` Phase 3) ──
//
// Driven through `FsWorldStore` on a real temp folder, so the bytes on disk are the thing under
// test: a refused file must survive untouched, and a current one must not be rewritten by a boot.
describe("WorldRooms.boot — encounter snapshots load through the v18 wall", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "lvtt-world-wall-"));
    await mkdir(join(dir, "encounters"), { recursive: true });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /**
   * A current-version blob carrying the durable and mid-turn fields a naive migrator used to
   * drop (`decisions/0169`), written as raw JSON the way a real world folder holds it.
   */
  function richBlob(id: string): Record<string, unknown> {
    return {
      ...emptyEncounter(id, "Hangar Bay"),
      combatants: { c1: mech("c1", "Everest") },
      order: ["c1"],
      gridWidth: 31,
      gridHeight: 23,
      showEnemyHp: true,
      sitrep: { type: "holdout", rounds: 6 },
      activation: {
        ...emptyEncounter(id, "x").activation,
        turn: {
          phase: "acting",
          actor: "c1",
          budget: { actions: 1, move: 2, spent: { actions: 1, move: 2 }, actionUses: { skirmish: 1 }, protocolUses: { p: 1 } },
        },
      },
    };
  }

  async function seed(id: string, state: unknown): Promise<string> {
    const path = join(dir, "encounters", `${id}.json`);
    await writeFile(path, JSON.stringify({ state }, null, 2) + "\n");
    return path;
  }

  test("a pre-v18 snapshot REFUSES the boot, naming the file and the fix, and is left byte-identical", async () => {
    const path = await seed("hangar-bay", {
      ...richBlob("hangar-bay"),
      schemaVersion: 13,
      combatants: { c1: { ...mech("c1", "Everest"), base: { ...mech("c1", "Everest").base, actionIds: ["ms_x:0"] } } },
    });
    const before = await readFile(path, "utf8");

    const boot = WorldRooms.boot(new FsWorldStore(dir), { compendium, diceFor });
    await expect(boot).rejects.toThrow('refusing to load encounter "hangar-bay" (encounters/hangar-bay.json in the world folder)');
    await expect(WorldRooms.boot(new FsWorldStore(dir), { compendium, diceFor })).rejects.toThrow("re-create the encounter");

    expect(await readFile(path, "utf8")).toBe(before);
  });

  test("a current-version snapshot loads as stored — every durable and mid-turn field — and the boot writes nothing", async () => {
    const stored = richBlob("hangar-bay");
    const path = await seed("hangar-bay", stored);
    const before = await readFile(path, "utf8");

    const w = await WorldRooms.boot(new FsWorldStore(dir), { compendium, diceFor });
    const state = w.resolveEncounter("hangar-bay").state;
    expect(JSON.parse(JSON.stringify(state))).toEqual(JSON.parse(JSON.stringify(stored)));
    expect(state.schemaVersion).toBe(CURRENT_ENCOUNTER_SCHEMA_VERSION);

    // D6: loading is not a write. A second boot off the same folder sees the same bytes.
    expect(await readFile(path, "utf8")).toBe(before);
    const w2 = await WorldRooms.boot(new FsWorldStore(dir), { compendium, diceFor });
    expect(w2.resolveEncounter("hangar-bay").state).toEqual(state);
  });

  test("delete_room on a snapshot with no live room goes through the same wall", async () => {
    const w = await WorldRooms.boot(new FsWorldStore(dir), { compendium, diceFor });
    await w.game.applyGameCommand({ type: "define_slot", actorId: "gm", slotId: "gm", name: "GM", role: "gm" }, "gm");
    // Written AFTER boot, so no room was built for either id: `captureAndDrop` reads the store.
    const stale = await seed("stale", { ...richBlob("stale"), schemaVersion: 17 });
    const staleBefore = await readFile(stale, "utf8");
    const fresh = await seed("fresh", richBlob("fresh"));

    await expect(Promise.resolve(w.game.handle("gm", { type: "game_delete_room", encounterId: "stale" }))).rejects.toThrow(
      'refusing to load encounter "stale"',
    );
    expect(await readFile(stale, "utf8")).toBe(staleBefore); // refused before anything was deleted

    await w.game.handle("gm", { type: "game_delete_room", encounterId: "fresh" });
    expect(await Bun.file(fresh).exists()).toBe(false);
  });
});
