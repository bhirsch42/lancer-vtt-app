/**
 * **The behavioral proof** for the core-rulebook sidecar auto-sync. `sidecarAutoSync.test.ts`
 * already pins the sync MECHANICS (fires-for-default-world / refuses-on-rejection /
 * no-sibling-import / self-heals-a-stale-copy, …), but "the files are equal after boot" is
 * near-tautological on its own — it doesn't show a drifted world actually *behaving*
 * differently. This file drives a REAL smoke-grenade activation through a REAL `WorldRooms`
 * boot over a REAL `FsWorldStore` (never `InMemoryWorldStore`, which can't observe a
 * filesystem copy) and asserts on `state.areaEffects` — engine BEHAVIOR, not bytes.
 *
 * The lever: `ms_pattern_a_smoke_charges` is TWO GENERATIONS of mechanism apart between the
 * drifted fixture and the shipped pack —
 *   - **drifted** (`fixtures/drifted-sidecar/`, byte-identical to the real preserved incident
 *     artifact): `for_each` + `add_status "Soft Cover"`, a flat-string `until` — the schema
 *     gate REJECTS this entry outright (it predates the discriminated-union `StatusExpiry`),
 *     so it never reaches the loaded overlay at all.
 *   - **authored** (the real, shipped `packs/core-rulebook/sidecar`): a single `create_area` atom
 *     — mints a live `AreaEffect` record in `state.areaEffects` that disperses at the SOURCE's
 *     own next turn end.
 *
 * So the two arms are observably different STATE SHAPES, not just different bytes on disk:
 *   - **RED** (no sync; the world's `sidecars/core-rulebook` is stamped with the drifted fixture
 *     directly): the schema gate rejects the entry, the overlay has no `ms_pattern_a_smoke_charges`
 *     action, a real activation attempt is REJECTED, and `state.areaEffects` never gains an entry.
 *   - **GREEN** (`syncCoreRulebookSidecar` runs first, pointed at THIS repo's real
 *     `packs/core-rulebook/sidecar`): the authored `create_area` form loads, the same activation
 *     resolves, and the minted `AreaEffect` disperses at the source's own NEXT turn end — not the
 *     throw-turn itself (the first-turn punt) and not another combatant's turn (wrong-source) —
 *     modeled on `encounterRoom.test.ts`'s existing "area-effect dispersal through a real
 *     end_turn" test, which already proves both traps.
 *
 * Never touches a real world folder — every world here is a throwaway `mkdtemp` dir, and the
 * sync's own `moduleDir` argument is resolved from THIS file's location (mirroring how
 * `index.ts`'s `import.meta.dir` resolves it in production), never a hand-picked path.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { squareCell, type Combatant, type GameState } from "@lancer-vtt/domain";
import { MANIFEST_FILE, OVERLAY_DIR, scriptedDiceSource, type SidecarFiles } from "@lancer-vtt/rules";
import type { RoomSocket } from "../commandRoom";
import { WorldRooms } from "./rooms";
import { FsWorldStore } from "./fsStore";
import { syncCoreRulebookSidecar } from "./sidecarAutoSync";

const ENCOUNTER_ID = "enc-sidecar-behavioral-proof";
const SMOKE_ID = "ms_pattern_a_smoke_charges";
/**
 * The GRENADE row's composite action id.
 *
 * The entry carries TWO `kind:"action"` clauses — the thrown grenade at `:0`, the Smoke Mine at
 * `:1` — so the throw must be addressed by its own `:N`, which is how the real bar addresses it
 * (`freezeActionIds` only ever mints composite ids; a bare item id is not a gameplay address).
 * A BARE id takes `gatherActions`' return-ALL fallback (deliberately preserved for intrinsics
 * like `brace`), which would gather the mine clause too and reject the whole activation for its
 * unsupplied 1-pick site — nothing to do with the sidecar sync this file is proving.
 */
const SMOKE_THROW_ID = `${SMOKE_ID}:0`;

// ── throwaway-dir bookkeeping (mirrors sidecarAutoSync.test.ts — never touches a real world) ──

let cleanupDirs: string[] = [];
beforeEach(() => {
  cleanupDirs = [];
});
afterEach(async () => {
  await Promise.all(cleanupDirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function tmp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

// ── fixtures ─────────────────────────────────────────────────────────────────────────

/** The tracked drifted fixture, byte-for-byte off disk. */
function driftedFixtureFiles(): SidecarFiles {
  const dir = join(import.meta.dir, "fixtures", "drifted-sidecar");
  const files: SidecarFiles = { [MANIFEST_FILE]: readFileSync(join(dir, MANIFEST_FILE), "utf8") };
  for (const name of readdirSync(join(dir, OVERLAY_DIR)).filter((n) => n.endsWith(".json")).sort()) {
    files[`${OVERLAY_DIR}/${name}`] = readFileSync(join(dir, OVERLAY_DIR, name), "utf8");
  }
  return files;
}

/** Write a `SidecarFiles` map straight onto disk at `dir` (a `<world>/sidecars/<name>` path). */
async function writeSidecarFilesTo(dir: string, files: SidecarFiles): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

/**
 * Stage the purchased v3 NPC fixture into `<worldDir>/packs/` — `npc-features-fielded-roster`
 * Phase 3.5+ folded `npcf_*`-keyed entries into the REAL shipped `packs/core-rulebook/
 * sidecar` this file's "GREEN" arm syncs verbatim, so a world booting that real pack is staged
 * the NPC `.lcp` alongside it. Before `decisions/0135`'s 2026-09-03 amendment that was
 * load-bearing for an unrelated reason — an unresolvable `npcf_*` id dropped the WHOLE sidecar,
 * taking the `ms_pattern_a_smoke_charges` entry this file actually exercises with it. The loader
 * now skips unresolvable entries individually, so `ms_pattern_a_smoke_charges` would survive
 * regardless; the pack stays staged because this world mirrors production, which carries it.
 */
async function stageNpcPack(worldDir: string): Promise<void> {
  const src = join(import.meta.dir, "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
  const dstDir = join(worldDir, "packs");
  await mkdir(dstDir, { recursive: true });
  await writeFile(join(dstDir, "lancer-npc-data-v3.lcp"), readFileSync(src));
}

/** A world session with one bootstrapped GM slot (mirrors `sidecarRuntimeLoading.integration.test.ts`). */
function gmOnlySession(): GameState {
  return {
    schemaVersion: 1,
    id: "g",
    name: "Sidecar Auto-Sync Behavioral Proof",
    passwordHash: null,
    tableScene: { kind: "narrative" },
    savedRulings: {},
    backdrop: null,
    slots: { gm: { id: "gm", name: "GM", role: "gm", viewState: { activeBanner: null } } },
  };
}

/** T — the thrower. `equippedSystems` names the real system, for the record (`gatherActions` itself keys purely off the overlay, not this list). */
function thrower(): Combatant {
  return {
    id: "T",
    kind: "mech",
    name: "Thrower",
    pos: squareCell(0, 0),
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
      equippedSystems: [{ id: SMOKE_ID, instanceId: "T:smoke:0", name: "Smoke Charges" }],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** O — a genuinely different combatant, so a "wrong end_turn" is distinguishable from T's own. */
function foe(): Combatant {
  return {
    id: "O",
    kind: "npc",
    name: "Other",
    tier: 1,
    pos: squareCell(20, 20),
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 3, size: 1, attackBonus: 0, allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A fake socket that records every decoded message it's sent (mirrors `sidecarRuntimeLoading.integration.test.ts`). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    return [...this.received].reverse().find((m) => m.type === type) as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

describe("world-sidecar-auto-sync Phase 2 — the behavioral proof: a real smoke throw, not file bytes", () => {
  test("RED — no sync: the drifted world's smoke entry is schema-rejected, a real activation attempt is REJECTED, and NO AreaEffect is ever minted", async () => {
    const worldDir = await tmp("lvtt-behavioral-red-world-");

    // Stamp the world's sidecar copy DIRECTLY with the drifted fixture — no `syncCoreRulebookSidecar`
    // call at all, reproducing exactly the "seeded once, never refreshed" world the sync exists to fix.
    await writeSidecarFilesTo(join(worldDir, "sidecars", "core-rulebook"), driftedFixtureFiles());
    const store = new FsWorldStore(worldDir);
    await store.writeSession({ state: gmOnlySession() });

    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([]) });

    // Sanity: the sidecar SURVIVES (the gate is per-entry, not a whole-sidecar skip) — its 3
    // clean siblings load; only the smoke entry is missing. If this failed, the red below would
    // be measuring "sidecar dropped wholesale," not the real defect.
    const overlay = world.overlayForTest();
    expect(overlay["Argonaut Shield"]).toBeDefined();
    expect(overlay["Power Up"]).toBeDefined();
    expect(overlay["Stasis"]).toBeDefined();
    expect(overlay[SMOKE_ID]).toBeUndefined();

    const room = world.resolveEncounter(ENCOUNTER_ID);
    const socket = new FakeSocket();
    const gmId = room.join(socket, "gm");
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: thrower() } });
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "T" } });

    // Establish the POSITIVE window first: T is genuinely mid-turn and holds the system, BEFORE
    // the activation attempt — so the absence of an AreaEffect below can only be attributed to
    // the missing overlay entry, not to the encounter never starting or T lacking the system.
    expect(room.state.activation.turn.phase).toBe("acting");
    expect(room.state.activation.turn.phase === "acting" ? room.state.activation.turn.actor : undefined).toBe("T");
    expect(room.state.combatants["T"]!.base.equippedSystems?.some((s) => s.id === SMOKE_ID)).toBe(true);

    await room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "T", action: SMOKE_THROW_ID, site: squareCell(5, 0) },
    });

    // WITNESS THE RED: the activation was genuinely ATTEMPTED and REJECTED for the missing
    // overlay entry specifically — not some UNRELATED gate (permission/economy) that would mean
    // the setup was wrong. The missing overlay entry surfaces at the carrier-ownership wall
    // (`isActivateActionLegal`): a schema-rejected sidecar entry gathers zero `action` clauses,
    // so the equipped system mints nothing and T "does not carry" the composite id. The reason
    // names the exact composite id, which discriminates the overlay-absence symptom from every
    // other rejection this ladder can produce.
    const rej = socket.last("encounter_command_rejected");
    expect(rej).toBeDefined();
    expect(rej?.category).toBe("illegal");
    expect(rej?.reason).toContain(`does not carry "${SMOKE_THROW_ID}"`);

    // No AreaEffect was ever minted — the create_area atom never ran because the overlay never
    // carried it.
    expect(room.state.areaEffects ?? {}).toEqual({});
  });

  test("GREEN — sync first (the REAL shipped pack): the same real smoke throw mints a live AreaEffect that disperses at the SOURCE's own NEXT turn end", async () => {
    const worldDir = await tmp("lvtt-behavioral-green-world-");

    // `moduleDir` resolved exactly the way `index.ts`'s `import.meta.dir` resolves it in
    // production: this file lives at `backend/src/world/`, so one level up is `backend/src/`,
    // and `syncCoreRulebookSidecar` derives the repo root as `<moduleDir>/../..` — the REAL repo
    // root, so the sync copies the REAL shipped pack (whose
    // `packs/core-rulebook/sidecar/overlay/ms_pattern_a_smoke_charges.json` carries the
    // `create_area` form — no fixture-swap needed for this arm).
    const moduleDir = join(import.meta.dir, "..");
    const syncResult = await syncCoreRulebookSidecar(undefined, worldDir, moduleDir);
    expect(syncResult.kind).toBe("synced");
    await stageNpcPack(worldDir);

    const store = new FsWorldStore(worldDir);
    await store.writeSession({ state: gmOnlySession() });
    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([]) });

    // The AUTHORED form actually loaded — clause 0 is the thrown grenade's single create_area
    // atom, not the drifted for_each/add_status shape.
    //
    // The entry carries TWO `kind:"action"` clauses — the grenade at index 0 and the Smoke Mine
    // at index 1, ordered to mirror the item's affordance space (`actions[]` then
    // `deployables[]`, addressed as `<itemId>:0` / `<itemId>:1`). This count is pinned
    // deliberately at the exact authored truth — a `toBeGreaterThan`/`clauses.length` relaxation
    // would make the whole check stop discriminating drift, which is its only job.
    const smokeEntry = world.overlayForTest()[SMOKE_ID];
    expect(smokeEntry).toBeDefined();
    const clauses = smokeEntry?.effects.filter((e) => e.kind === "action") ?? [];
    expect(clauses).toHaveLength(2);
    const clause0 = clauses[0]!;
    const atoms = clause0.kind === "action" ? clause0.effect : [];
    expect(atoms).toHaveLength(1);
    expect(atoms[0]).toMatchObject({ op: "create_area", grants: "soft_cover", until: { kind: "turn", edge: "end", who: "source" } });

    // Clause 1 — the Smoke Mine: damageless, ally-triggered, area-granting. `damage`/`damageType`
    // must be genuinely ABSENT, not zero-valued, or the detonation would run its
    // character-damage arm.
    const clause1 = clauses[1]!;
    const mineAtoms = clause1.kind === "action" ? clause1.effect : [];
    expect(mineAtoms).toHaveLength(1);
    expect(mineAtoms[0]).toMatchObject({ op: "deploy_mine", name: "Smoke Mine", burstRadius: 3, trigger: "ally", areaGrants: "soft_cover" });
    expect(mineAtoms[0]).not.toHaveProperty("damage");
    expect(mineAtoms[0]).not.toHaveProperty("damageType");

    const room = world.resolveEncounter(ENCOUNTER_ID);
    const socket = new FakeSocket();
    const gmId = room.join(socket, "gm");
    for (const c of [thrower(), foe()]) {
      await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    }

    // T's turn 1: a REAL request_activate, over the room's real budget/legality ladder — not a
    // hand-fed `apply_resolved` shortcut.
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "T" } });
    await room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "T", action: SMOKE_THROW_ID, site: squareCell(5, 0) },
    });

    // No rejection this time — the throw genuinely resolved.
    expect(socket.last("encounter_command_rejected")).toBeUndefined();

    const areasAfterThrow = Object.values(room.state.areaEffects ?? {});
    expect(areasAfterThrow).toHaveLength(1);
    const cloud = areasAfterThrow[0]!;
    expect(cloud.source).toBe("T");
    expect(cloud.grants).toBe("soft_cover");
    expect(cloud.shape).toBe("disk");
    expect(cloud.origin).toEqual(squareCell(5, 0));
    expect(cloud.expiry).toEqual({ kind: "turn", edge: "end", who: "source" });

    // T's OWN throw-turn ends — the first-turn punt: the cloud was minted DURING this same
    // tracked turn, so this exact end_turn must NOT disperse it (it disperses at the source's
    // NEXT turn end, not the one it was thrown on).
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmId, combatantId: "T" } });
    expect(room.state.areaEffects?.[cloud.id]).toBeDefined();

    // O's whole turn — a genuinely different combatant's end_turn must not disperse T's cloud
    // (the off-by-one / wrong-source trap `encounterRoom.test.ts`'s own dispersal test guards).
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "O" } });
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmId, combatantId: "O" } });
    expect(room.state.areaEffects?.[cloud.id]).toBeDefined();
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "end_round", actorId: gmId } });

    // T's OWN NEXT turn ends — NOW it disperses, through the real `turn_ended` area-expiry rule,
    // recorded as its own retained resolution.
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "T" } });
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmId, combatantId: "T" } });
    expect(room.state.areaEffects?.[cloud.id]).toBeUndefined();
    expect(room.retainedLog().some((e) => e.tier === "resolution" && e.kind === "area_expiry")).toBe(true);
  });
});
