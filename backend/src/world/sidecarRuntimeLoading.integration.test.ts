/**
 * The server-tier proof that a booted world actually consumes an authored sidecar
 * pack at runtime, over the real room join/handle path (the exact methods the ws
 * layer in `index.ts` calls for every connected client — see
 * `npcEncounter.integration.test.ts` for the precedent of proving "over the wire"
 * this way: a {@link RoomSocket} that encodes/decodes real wire messages, without
 * needing an actual TCP socket in between).
 *
 * Proves the wiring end to end:
 *   - `WorldRooms.boot` reads `<world>/sidecars/*` (via `WorldStore.readSidecars`),
 *     parses + missing-content-gates each against the built compendium, and merges
 *     them onto `SEED_OVERLAY` (`mergeOverlays`, sidecar wins on a key clash) into
 *     the world's live overlay (`WorldRooms.overlayForTest`).
 *   - That merged overlay is threaded into a REAL `EncounterRoom` built off
 *     `WorldRooms.resolveEncounter` (the same construction site a live `encounter_join`
 *     resolves through) — not a hand-built overlay a unit test injects.
 *   - An authored sidecar entry (`tg_inaccurate`'s attacker `-1`) demonstrably changes
 *     a resolved attack driven through the room's real `join`/`handle` — a scripted-dice
 *     attack that would HIT with no sidecar loaded MISSES once the sidecar's `-1`
 *     accuracy modifier folds in (the extra difficulty d6 the modifier draws).
 *   - The negative: a world with NO sidecar still boots and resolves fine (SEED/
 *     intrinsics only) — the same weapon/tag combination is simply inert (the tag
 *     contributes nothing, no dual-path fallback, no crash) and the SAME scripted
 *     attack HITS.
 *
 * The core-rulebook pack's shipped `sidecar/` dir is read straight off disk (the
 * real artifact this pack exports — mirrors `cli/src/sidecar.ts`'s `readSidecarDir`
 * shape, kept as a small local copy so `backend` doesn't gain a `@lancer-vtt/cli`
 * dependency for one test file).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { decode, WORLD_SIDECARS_PATH, type EncounterServerMessage, type WorldSidecarsResponse } from "@lancer-vtt/shared";
import type { Combatant, GameState } from "@lancer-vtt/domain";
import { scriptedDiceSource, type SidecarFiles } from "@lancer-vtt/rules";
import { WorldRooms } from "./rooms";
import { InMemoryWorldStore } from "./memoryStore";
import type { RoomSocket } from "../commandRoom";
import { mountWorldSidecars } from "../worldSidecars";

/** A fake socket that records every decoded message it's sent (mirrors `npcEncounter.integration.test.ts`). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

const ENCOUNTER_ID = "enc-sidecar-proof";

/** Read the real shipped `packs/core-rulebook/sidecar/` dir off disk into a `SidecarFiles` map. */
function readCoreRulebookSidecar(): SidecarFiles {
  const dir = join(import.meta.dir, "..", "..", "..", "packs", "core-rulebook", "sidecar");
  const files: SidecarFiles = {};
  files["manifest.json"] = readFileSync(join(dir, "manifest.json"), "utf8");
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json")).sort()) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  return files;
}

/**
 * The purchased v3 NPC fixture, as a `WorldPack` — `npc-features-fielded-roster` Phase 3.5+
 * folded `npcf_*`-keyed entries into `packs/core-rulebook/sidecar`, so a test staging the real
 * sidecar stages this pack alongside it. It USED to be load-bearing for an unrelated entry:
 * before `decisions/0135`'s 2026-09-03 amendment an unresolvable `npcf_*` id dropped the WHOLE
 * sidecar, taking the `tg_inaccurate` entry this file's tests actually exercise down with it.
 * The loader now skips unresolvable entries individually, so `tg_inaccurate` survives either
 * way — and the unresolvable-skip describe at the bottom of this file boots WITHOUT this pack
 * on purpose, to prove exactly that.
 */
function npcPack(): { name: string; bytes: Uint8Array } {
  const path = join(import.meta.dir, "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
  return { name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(path)) };
}

/**
 * Read the tracked `backend/src/world/fixtures/drifted-sidecar/` dir — one schema-rejected entry
 * (`ms_pattern_a_smoke_charges`, a flat-string `until`) plus
 * 3 clean siblings (`Argonaut Shield`/`Power Up`/`Stasis`) that pass the schema gate. Mirrors
 * `sidecar.test.ts`'s `driftedFixtureFiles()` (the same fixture dir, read the same way).
 */
function readDriftedFixtureSidecar(): SidecarFiles {
  const dir = join(import.meta.dir, "fixtures", "drifted-sidecar");
  const files: SidecarFiles = {};
  files["manifest.json"] = readFileSync(join(dir, "manifest.json"), "utf8");
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json")).sort()) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  return files;
}

/** A world session with a single bootstrapped GM slot (so the ownership gate admits `"gm"`). */
function gmOnlySession(): GameState {
  return {
    schemaVersion: 1,
    id: "g",
    name: "Sidecar Runtime Loading Test",
    passwordHash: null,
    tableScene: { kind: "narrative" },
    savedRulings: {},
    backdrop: null,
    slots: { gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } } },
  };
}

/** A mech with ONE frozen weapon carrying `tg_inaccurate` (no other tags) — the attacking side. */
function attackerWithInaccurateWeapon(): Combatant {
  return {
    id: "atk",
    kind: "mech",
    name: "Attacker",
    base: {
      maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
      weapons: [
        {
          id: "w1",
          instanceId: "w1:0",
          name: "Test Rifle (tg_inaccurate)",
          damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
          ap: false,
          overkill: false,
          reliable: 0,
          tags: [{ id: "tg_inaccurate" }],
        },
      ],
    },
    current: { hp: 15, heat: 0 },
    statuses: [],
  };
}

/** A target with a fixed EVASION 15 — the to-hit boundary the scripted d20=15 sits exactly on. */
function target(): Combatant {
  return {
    id: "tgt",
    kind: "mech",
    name: "Target",
    base: { maxHp: 15, maxHeat: 6, armor: 0, evasion: 15, edef: 15, speed: 4, size: 1, attackBonus: 0, allegiance: "npc" },
    current: { hp: 15, heat: 0 },
    statuses: [],
  };
}

/**
 * Boot a world (optionally carrying the core-rulebook sidecar), join the GM over the
 * room's real socket surface, deploy the fixed attacker/target pair, and fire ONE
 * `request_attack` with the given scripted dice draws. Returns the booted world + the
 * resolved room, so the caller reads `world.overlayForTest()` and `room.state`.
 */
async function bootAndAttack(args: { withSidecar: boolean; dice: number[] }) {
  const store = InMemoryWorldStore.fixture({
    session: { state: gmOnlySession() },
    sidecars: args.withSidecar ? [{ name: "core-rulebook", files: readCoreRulebookSidecar() }] : [],
    packs: args.withSidecar ? [npcPack()] : [],
  });
  const world = await WorldRooms.boot(store, {
    hostKey: "gm",
    diceFor: (id) => (id === ENCOUNTER_ID ? scriptedDiceSource(args.dice) : scriptedDiceSource([])),
  });

  const room = world.resolveEncounter(ENCOUNTER_ID);
  const socket = new FakeSocket();
  const gmId = room.join(socket, "gm");
  for (const c of [attackerWithInaccurateWeapon(), target()]) {
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  }
  room.handle(gmId, {
    type: "encounter_intent",
    intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "tgt" }, accuracy: 0 },
  });

  return { world, room };
}

describe("sidecar-runtime-loading Phase 1.3 — a booted world resolves an attack with an authored sidecar entry applied", () => {
  test("WITH the core-rulebook sidecar: tg_inaccurate's -1 accuracy folds in and flips a would-be-hit into a miss", async () => {
    // Scripted dice: base d20 = 15 (an exact-boundary would-be hit vs EVASION 15), THEN
    // the extra difficulty d6 the sidecar's -1 accuracy draws = 6 (max difficulty penalty
    // — |accuracy|=1 draws exactly one die, so there's no "highest of several" ambiguity).
    // No third (damage) draw: a difficulty-driven miss never reaches the damage roll.
    const { world, room } = await bootAndAttack({ withSidecar: true, dice: [15, 6] });

    // The sidecar actually merged into the world's live overlay (the SEED_OVERLAY + sidecar
    // merge) — the SAME -1 modifier the pack ships, byte-identical.
    expect(world.overlayForTest().tg_inaccurate).toEqual({
      id: "tg_inaccurate",
      effects: [{ kind: "modifier", mod: { attackerAccuracy: -1 } }],
    });

    // total = 15 (d20) + 0 (bonus) - 6 (difficulty die) = 9 < 15 (EVASION) → MISS. The
    // target's HP is untouched — the authored entry changed the outcome of a real,
    // room-resolved attack, not just an isolated `resolve()` unit call.
    expect(room.state.combatants.tgt!.current.hp).toBe(15);
  });

  test("WITHOUT any sidecar: the world still boots (SEED/intrinsics only) and the SAME attack HITS — tg_inaccurate is inert with no pack loaded", async () => {
    // Same scripted d20 = 15, but now no accuracy-modifier draw fires (no tg_inaccurate
    // entry in the overlay), so netAcc = 0 → only ONE draw (no extra difficulty d6). The
    // resulting HIT then draws a damage die: 1d6 = 4.
    const { world, room } = await bootAndAttack({ withSidecar: false, dice: [15, 4] });

    // No sidecar loaded ⇒ the overlay carries no tg_inaccurate entry at all — the world's
    // overlay is SEED_OVERLAY verbatim (intrinsics + the not-yet-migrated seed content),
    // never a phantom merge artifact.
    expect(world.overlayForTest().tg_inaccurate).toBeUndefined();

    // total = 15 + 0 + 0 = 15 >= 15 (EVASION) → HIT (not a crit, total < 20). 4 kinetic
    // damage, no armor: HP drops from 15 to 11.
    expect(room.state.combatants.tgt!.current.hp).toBe(11);
  });
});

/**
 * The raw-sidecar-bytes channel `world.sidecarFiles()`/`readonly sidecars` serves the client
 * (`mountWorldSidecars`, `/api/world/sidecars`). Mirrors
 * `worldPacks.test.ts`'s "the validated pack is in the served set" / "a broken pack is skipped"
 * coverage, but for sidecars: the client needs the EXACT files that survived boot validation
 * (never a broken one the server itself rejected) so its own `parseSidecar` rebuild matches the
 * server's `overlayForTest()` merge byte-for-byte.
 */
describe("ll0-deployables-wire-up — the served sidecar-files channel (world.sidecarFiles())", () => {
  test("a world with no sidecars serves none", async () => {
    const world = await WorldRooms.boot(InMemoryWorldStore.fixture({ session: { state: gmOnlySession() } }));
    expect(world.sidecarFiles()).toEqual([]);
  });

  test("a validated real sidecar is in the served set, byte-identical to what boot merged", async () => {
    const files = readCoreRulebookSidecar();
    const world = await WorldRooms.boot(
      InMemoryWorldStore.fixture({ session: { state: gmOnlySession() }, sidecars: [{ name: "core-rulebook", files }], packs: [npcPack()] }),
    );
    expect(world.sidecarFiles()).toEqual([{ name: "core-rulebook", files }]);
    // Sanity: the served files are exactly what the server itself folded into its live overlay
    // (the tg_inaccurate proof above already pins the merge outcome for this same fixture).
    expect(world.overlayForTest().tg_inaccurate).toBeDefined();
  });

  test("a structurally broken sidecar is dropped from the served set, never fatal to boot", async () => {
    const broken = { name: "broken", files: { "manifest.json": "not json {{{" } };
    const world = await WorldRooms.boot(
      InMemoryWorldStore.fixture({ session: { state: gmOnlySession() }, sidecars: [broken] }),
    );
    // The world still boots (no throw) and serves nothing for the broken pack — a client fetching
    // the sidecar channel never sees content the server itself rejected.
    expect(world.sidecarFiles()).toEqual([]);
    expect(world.overlayForTest().tg_inaccurate).toBeUndefined();
  });
});

/**
 * The per-entry schema rejection, proven at the HIGHEST architectural point that observes the
 * loaded overlay: a real `WorldRooms.boot`. Unlike the "structurally broken" test above (a
 * pack-level failure — `parseSidecar` never even reaches zod there, so it throws and the whole
 * sidecar is dropped), this drives a sidecar whose MANIFEST and FILES are all individually
 * well-formed, but one entry's content fails the schema gate
 * (`ms_pattern_a_smoke_charges`'s flat-string `until`). Two rules hold: one bad entry must not
 * blank the other N-1 good ones, and the served channel must carry the bytes UNMODIFIED so the
 * browser's own gate reaches the same verdict.
 */
describe("world-sidecar-auto-sync Phase 1 — a per-entry schema rejection degrades ONE entry, not the whole sidecar", () => {
  test("boot doesn't throw, the good siblings load, the rejected entry doesn't, and the sidecar is still served", async () => {
    const files = readDriftedFixtureSidecar();
    const world = await WorldRooms.boot(
      InMemoryWorldStore.fixture({ session: { state: gmOnlySession() }, sidecars: [{ name: "drifted", files }] }),
    );

    // (a) boot doesn't throw — already implied by reaching this line, asserted explicitly for
    // readability: a broken future change here would hang/reject `WorldRooms.boot`, not silently
    // pass.
    expect(world).toBeDefined();

    // (b) the good siblings ARE in the loaded overlay.
    const overlay = world.overlayForTest();
    expect(overlay["Argonaut Shield"]).toBeDefined();
    expect(overlay["Power Up"]).toBeDefined();
    expect(overlay["Stasis"]).toBeDefined();

    // (c) the rejected entry is NOT — it degrades to absent, not to a lying/half-loaded shape.
    expect(overlay["ms_pattern_a_smoke_charges"]).toBeUndefined();

    // (d) the sidecar is still served over sidecarFiles() — byte-identical, rejected entry's raw
    // file included: the browser needs the SAME bytes to reach the SAME per-entry verdict via its
    // own parseSidecar, rather than the server pre-filtering and tripping the browser's
    // manifest-integrity cross-check.
    expect(world.sidecarFiles()).toEqual([{ name: "drifted", files }]);
  });
});

/**
 * Sibling to the per-entry-SCHEMA-rejection describe above, but for the per-entry CONTENT
 * bucket — `decisions/0135`'s 2026-09-03 amendment: an overlay entry whose id no loaded pack
 * provides is skipped by itself, not the whole sidecar. Proves it at the same architectural
 * point (a real `WorldRooms.boot`) PLUS one layer further out: `mountWorldSidecars` on its own
 * `Bun.serve` (precedent: `ownershipGate.integration.test.ts`'s REST+ws server), so the
 * `load` field is asserted over a REAL HTTP GET, not just read off the room object directly.
 */
describe("sidecar-per-entry-unresolvable-skip Phase 1 — a per-entry content miss degrades ONE entry, not the whole sidecar", () => {
  /**
   * The `npcf_*` ids the shipped `packs/core-rulebook/sidecar` declares, derived from its
   * `manifest.json` so a new NPC feature entry needs no edit here (roadmap
   * `npcf-id-list-single-source`). A display-name status an NPC entry plants, such as
   * `"Crush Targeting Target"`, carries no `npcf_` prefix and resolves against the base packs, so it is not in this set.
   */
  const SHIPPED_NPCF_IDS = (JSON.parse(readCoreRulebookSidecar()["manifest.json"]!) as { entries: string[] }).entries
    .filter((id) => id.startsWith("npcf_"))
    .sort();

  /** Boot the shipped core-rulebook sidecar (optionally with the NPC pack) and mount the read-only sidecars route on its own `Bun.serve`. */
  async function bootAndMount(withNpcPack: boolean) {
    const files = readCoreRulebookSidecar();
    const store = InMemoryWorldStore.fixture({
      session: { state: gmOnlySession() },
      sidecars: [{ name: "core-rulebook", files }],
      packs: withNpcPack ? [npcPack()] : [],
    });
    const world = await WorldRooms.boot(store, { hostKey: "gm" });
    const app = new Hono();
    mountWorldSidecars(app, world);
    const server = Bun.serve({ port: 0, fetch: app.fetch });
    return { world, server, files };
  }

  test("no NPC pack: overlay carries tg_inaccurate, lacks npcf_prowl_specter; sidecarFiles() serves the full byte set; sidecarLoadReport AND the HTTP load field read accepted <total - npcf> / unresolvable = the manifest's npcf_* ids / rejected 0", async () => {
    const { world, server, files } = await bootAndMount(false);
    try {
      // The unrelated tg_inaccurate content is untouched by the unresolvable npcf_* entries —
      // this is a per-entry skip, not a pack-level one.
      expect(world.overlayForTest().tg_inaccurate).toBeDefined();
      expect(world.overlayForTest()["npcf_prowl_specter"]).toBeUndefined();
      // The served bytes are the full, untouched set — same reason the schema-rejection case
      // above serves the rejected entry's raw file: the browser reaches the same verdict itself.
      expect(world.sidecarFiles()).toEqual([{ name: "core-rulebook", files }]);

      const total = (JSON.parse(files["manifest.json"]!) as { entries: string[] }).entries.length;
      const accepted = total - SHIPPED_NPCF_IDS.length;
      expect(SHIPPED_NPCF_IDS.length).toBeGreaterThan(0);

      expect(world.sidecarLoadReport.acceptedEntryCount).toBe(accepted);
      expect(world.sidecarLoadReport.sidecars).toHaveLength(1);
      const localEntry = world.sidecarLoadReport.sidecars[0]!;
      expect(localEntry.accepted).toBe(accepted);
      expect(localEntry.rejected).toEqual([]);
      expect(localEntry.unresolvable.map((u) => u.id).sort()).toEqual(SHIPPED_NPCF_IDS);

      // The SAME report, read over a real HTTP GET off the SAME mount function production uses.
      const res = await fetch(`http://localhost:${server.port}${WORLD_SIDECARS_PATH}`);
      const body = (await res.json()) as WorldSidecarsResponse;
      expect(body.load.acceptedEntryCount).toBe(accepted);
      const wireEntry = body.load.sidecars[0]!;
      expect(wireEntry.accepted).toBe(accepted);
      expect(wireEntry.rejected).toEqual([]);
      expect(wireEntry.unresolvable.map((u) => u.id).sort()).toEqual(SHIPPED_NPCF_IDS);
    } finally {
      server.stop(true);
    }
  });

  test("control: with the NPC v3 fixture staged, unresolvable is empty and accepted equals the total", async () => {
    const { world, server, files } = await bootAndMount(true);
    try {
      const total = (JSON.parse(files["manifest.json"]!) as { entries: string[] }).entries.length;
      expect(world.sidecarLoadReport.acceptedEntryCount).toBe(total);
      const localEntry = world.sidecarLoadReport.sidecars[0]!;
      expect(localEntry.accepted).toBe(total);
      expect(localEntry.unresolvable).toEqual([]);

      const res = await fetch(`http://localhost:${server.port}${WORLD_SIDECARS_PATH}`);
      const body = (await res.json()) as WorldSidecarsResponse;
      expect(body.load.acceptedEntryCount).toBe(total);
      expect(body.load.sidecars[0]!.unresolvable).toEqual([]);
    } finally {
      server.stop(true);
    }
  });
});
