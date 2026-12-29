/**
 * The Phase 3.5 fold's production-chain proof (`npc-features-fielded-roster`, tracker
 * "Validation seam"): the REAL, on-disk `packs/core-rulebook/sidecar` — with the five folded
 * NPC entries now hand-applied into it — loaded through the SAME chain a real server boot runs
 * (`WorldRooms.boot`: `parseSidecar → requireSidecarContent → loadSidecarChain → mergeOverlays`,
 * `backend/src/world/rooms.ts:349-365`), staged alongside the purchased v3 NPC fixture in
 * `<world>/packs` (mirrors `bootServer.integration.test.ts`'s seeded-world shape, `InMemoryWorldStore`
 * form). This is the observing boundary the project's "Validation" section names — never a unit
 * test with `pilotEffectIds` injection, never `overlay validate`.
 *
 * Three claims:
 * 1. The boot's `sidecarAcceptedEntryCount` reads **201** (127 pre-fold + the 5 folded entries +
 *    Phase 4's 3 Resistance-trio entries + Phase 5.2's 1 Trample entry + Phase 6's 2 entries
 *    (Charge, Impale) + Phase 7.4's 2 entries (Hunker Down, Rebound) + Phase 8.2's 2 entries
 *    (`npcf_snipers_mark_sniper` and the `"Sniper's Mark"` status it plants) + Phase 9's 6-entry
 *    fielded-roster batch (Aggression, Avalanche Charge, Chain Axe, Carbon Fiber Sword, Cluster
 *    Munitions, Earthshaker Shells — six entries, six ids: both markers that batch mints are bare
 *    status NAMES carrying no modifier, so neither needs a carrier entry) + the 7-entry
 *    Witch/Aegis batch (Tear Down, Blind, Blur off the Witch; Defense Net, Guardian, Hardlight
 *    Cover System, HA Blackwall System off the Aegis — seven entries, seven ids, same
 *    bare-marker shape: `Tear Down` and `Defense Net` are read by their own entries' clauses and
 *    carry no modifier, so neither needs a carrier entry) + `immunity-foldwide`'s 1 entry (the
 *    Aegis's Regenerative Shielding, Core p.287 — the fielded consumer of that project's
 *    `foldSelf` -> `foldWide` widening of `statusBlockedByImmunity`/`hasBlanketImmunity`/
 *    `immuneToTechAction`; one entry, one id, no marker sibling) + the 12-entry Monstrosity batch
 *    (`monstrosity-fielded-features`, Core p.325 — the Monstrosity's OPTIONAL MUTATIONS spread; its
 *    stat block is p.324: Acid Spittle, Adhesive Secretions, Burrower,
 *    Corrosive Bite, Grasping Claws, Natural Camouflage, Rampage, Regenerator, Spined, Swift,
 *    Tempered Hide, Winged — twelve entries, twelve ids, no marker sibling) + Phase 17's 5-entry
 *    Goliath batch (Siege Armor, Crush Targeting's grant + its `"Crush Targeting Target"` status,
 *    Heavy Frame, Guardian, Core p.300 — five entries, five ids, no marker sibling beyond the one
 *    counted) + the 16 entries the `content-burn-2026-09-17` retirement folded (the author
 *    drafts that survived the id gate, lint and their entry tests, with no verifier ever returned:
 *    eleven LL1+ systems/weapons and five talent rank-2s; the two demand-only stubs it re-authored,
 *    `t_executioner:2` and `t_grease_monkey:2`, were already counted) — `npc-features-fielded-roster`
 *    Phase 4 previously re-measured this count from 132 to 135; Phase 5.2 grew it to 136; Phase 6
 *    to 138; Phase 7.4 to 140; Phase 8.2 to 142; Phase 9 to 148; the Witch/Aegis batch to 155;
 *    `immunity-foldwide` grew it to 156; the Monstrosity batch grew it to 168; Phase 17 grew it to
 *    173; the content-burn retirement fold grew it to 189; `goblin-trait-accuracy`'s Goblin Liturgicode + Goblin Fragile frame-trait entries grew it to 191; `rv2-accuracy-only-traits`'s 6 frame-trait + 4 core-bonus accuracy entries grow it to 201) —
 *    the three-counts-agree postcondition read off the REAL production boot, not the pack's own
 *    test helpers. Every number here is MEASURED off a real boot, never arithmetic: this file's
 *    201 was read out of an actual `WorldRooms.boot` log line ("201 of 201 entries accepted (0
 *    unresolvable, 0 schema-rejected)"), and the assertion below is what settles it.
 * 2. A fixture Specter, spawned off the v3 `.lcp` through the SAME compendium the booted world
 *    built (`world.compendiumForTest()` — base packs + the GM pack, later-pack-wins), Prowls for
 *    real through the room's own `resolveActivate` wiring: a real `add_combatant` + a real
 *    `request_activate` intent, reading BOTH statuses (Prowling, Hidden) off the room's
 *    authoritative post-command state.
 * 3. **Phase 5.2's own arm**: a fixture Cataphract, spawned off the SAME booted compendium,
 *    Tramples for real through a real `EncounterRoom` (`set_activation` → `activate_unit` →
 *    `request_move`) — the SHIPPED `npcf_trample_cataphract` overlay entry, not the TEST-LOCAL
 *    literal-`2` entry `npcFeatureTrampleSweep.integration.test.ts` (Phase 5.1) uses. That file's
 *    own test-local entry stays as-is — it is the engine-tock pin (proves the fire mechanism:
 *    marker grant, sweep trigger, once-per-turn cap) and is deliberately decoupled from
 *    authoring; THIS arm is the one that proves the real, shipped content fires through the real
 *    production sidecar-load chain.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { freshActivation, squareCell, type Cell, type Combatant } from "@lancer-vtt/domain";
import type { SidecarFiles } from "@lancer-vtt/rules";
import { spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import type { RoomSocket } from "./encounterRoom";
import { InMemoryWorldStore } from "./world/memoryStore";
import { WorldRooms } from "./world/rooms";

/** A fake socket that satisfies {@link RoomSocket} but records nothing (mirrors `npcFeatureCarrierVector.integration.test.ts`'s own). */
class FakeSocket implements RoomSocket {
  send(_data: string): void {}
}

const REPO_ROOT = join(import.meta.dir, "..", "..");
const SIDECAR_DIR = join(REPO_ROOT, "packs", "core-rulebook", "sidecar");
const V3_LCP = join(REPO_ROOT, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Read the real, on-disk core-rulebook sidecar into the in-memory {@link SidecarFiles} shape (mirrors `cli/src/sidecar.ts`'s `readSidecarDir`, which `backend` can't import). */
function readRealCoreRulebookSidecar(): SidecarFiles {
  const files: SidecarFiles = {};
  files["manifest.json"] = readFileSync(join(SIDECAR_DIR, "manifest.json"), "utf8");
  for (const name of readdirSync(join(SIDECAR_DIR, "overlay")).filter((n) => n.endsWith(".json"))) {
    files[`overlay/${name}`] = readFileSync(join(SIDECAR_DIR, "overlay", name), "utf8");
  }
  return files;
}

describe("Phase 3.5 fold — production chain: WorldRooms.boot over the real core-rulebook sidecar + the v3 NPC fixture", () => {
  test("the boot's sidecarAcceptedEntryCount reads 321 (127 pre-fold + the 5 folded entries + Phase 4's 3 Resistance-trio entries + Phase 5.2's 1 Trample entry + Phase 6's 2 entries + Phase 7.4's 2 entries + Phase 8.2's 2 entries + Phase 9's 6 fielded-roster entries + the Witch/Aegis batch's 7 entries + immunity-foldwide's 1 Regenerative Shielding entry + the Monstrosity batch's 12 entries + Phase 17's 5 Goliath entries + the content-burn-2026-09-17 retirement's 16 entries + goblin-trait-accuracy's 2 Goblin frame-trait entries + rv2-accuracy-only-traits' 10 accuracy-only trait and core-bonus entries + ll1-features Phase 2's 4 entries: Chain Axe, Magnetic Cannon, BB Breach/Blast Charges and the Stasis Generator Used marker + ll1-granted-reactions' 1 Duelist rank-2 entry + ll1-drones Phase 2's 1 Hive Drone entry + ll1-invade-options' 4 SAFE_CRACKER entries: t_hacker:2 and its three statuses + ll1-drones Phase 3's 1 Lotus Projector entry + its 5 Phase 4 entries: Neurospike, Tracking Bug and their three statuses + ll1-features Phase 4's 3 Rodeo entries: Black Thumb rank 2, Rodeo Rider and Extinguished + its 3 Phase 5 entries: Viral Logic Suite, Banish and Logic Bomb + ll1-granted-reactions Phase 6's 2 entries: Stasis Bolt and its charge status + ll1-drones Phase 5's 1 Sentinel Drone entry + its Phase 7 entry: the ENCLAVE-Pattern Support Shield + ll1-invade-options Phase 6's 2 entries: H0R_OS System Upgrade I and the Eject Power Cores Used marker + ll1-drones Phase 6's 1 Restock Drone entry + ll1-granted-reactions Phase 8's 2 entries: Mimic Mesh and its target status + ll1-features Phase 5's 7 entries: Mesmer, Flash, Grounding and Roller Charges, the Gravity Grenade status, Webjaw Snare and Javelin Rockets + its 7 Phase 6 entries: Fold Knife, Blink Charges, Skirmisher rank 2, Reactive Weave, Spaceborn rank 2 and its Sea Legs status, and the Multi-Gear Maneuver System + its 7 Phase 7 entries: Forge Clamps and its Forge Clamped status, Total Strength Suite I, Siege Stabilizers and its status, Synthetic Muscle Netting, and High-Stress Mag Clamps + its 11 Phase 8 entries: Shatterhead Colony Missiles, Reactor Stabilizer, the Student-Class NHP, Explosive Vents, External Batteries, the Fusion Rifle, the Unraveler, the Sharanga Missiles, the Tiger-Hunter Combat Sheathe, the Impact Lance and the Annihilator + its 2 Phase 9 entries: Leader rank 2 and the Towing status + ll1-invade-options Phase 8's 1 entry: Wandering Nightmare + its Phase 7 entry: Beckoner + its Phase 9 entry: Accelerate + ll1-granted-reactions Phase 9's 1 Autopod entry + its Phase 10 entries: the Kraul Rifle and its Kraul Impaled and Kraul Line statuses + ll1-drones Phase 7's 1 PUPPETMASTER entry + npc-gaps 1.1's 3 Rapid Response entries + npc-gaps 1.2's 1 Razor Swarms entry + npc-gaps 1.4's 9 roll-time Accuracy entries + npc-gaps 1.3's 1 Missile Pods entry + ll1-readiness 1.1's 4 entries: the Assault Cannon, the Leviathan and their two spun-up markers + ll1-readiness 2.7's 1 Markerlit mark + npc-gaps 2.1's Lead The Charge and Defensive Grapple + ll1-readiness 1.8's 2 entries: Spaceborn rank 1 and Spaceborn EVA + npc-gaps 2.3's 2 Grunt Trait carriers + npc-gaps 2.2's 1 Drone Barrage entry + npc-gaps 2.1's Impending Threat and Moving Target + npc-gaps 2.11's 8 entries: seven NPC weapon on-hit riders and the Marker Rifle Mark + npc-gaps 2.1's Suppress + npc-gaps 2.14's 3 Witch/Specter tech-attack entries + npc-gaps 2.7's 5 same-text ports: Guardian (Sentinel, Bastion), Heavy Frame (Demolisher), Siege Armor (Pyro), Regenerator (Exotic), less event-engine-costs 6.3's 2 retired markers: Stasis Generator Used and Eject Power Cores Used)", async () => {
    const store = InMemoryWorldStore.fixture({
      packs: [{ name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(V3_LCP)) }],
      sidecars: [{ name: "core-rulebook", files: readRealCoreRulebookSidecar() }],
    });
    const world = await WorldRooms.boot(store, { hostKey: "gm" });
    expect(world.sidecarAcceptedEntryCount).toBe(321);
  });

  test("a fixture Specter, spawned off the same booted compendium, Prowls for real through a real add_combatant + request_activate", async () => {
    const store = InMemoryWorldStore.fixture({
      packs: [{ name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(V3_LCP)) }],
      sidecars: [{ name: "core-rulebook", files: readRealCoreRulebookSidecar() }],
    });
    const world = await WorldRooms.boot(store, { hostKey: "gm" });
    expect(world.sidecarAcceptedEntryCount).toBe(321);

    const compendium = world.compendiumForTest();
    const specterClass = compendium.getById("npc_class", "npcc_specter") as NpcClassBlock | undefined;
    if (!specterClass) throw new Error("npcc_specter not found in the booted compendium — fixture regression");
    const spawned = spawnNpc({ combatantId: "spec", npcClass: specterClass, tier: 1, compendium });
    if (!spawned.ok) throw new Error(`spawnNpc failed for npcc_specter: ${spawned.error}`);
    const specter = spawned.value;
    expect(specter.base.equippedSystems?.some((s) => s.id === "npcf_prowl_specter")).toBe(true);
    expect(specter.statuses).toEqual([]);

    // The ownership gate is always live on a WorldRooms-booted room (CLAUDE.md "Ownership
    // permissions"), and a fresh world has no "gm" slot until the GM actually authenticates
    // (`resolveOrBootstrapGmSlot`) — join under a bare "gm" string with no matching slot and
    // every command is denied ("not controller"). `game.authenticate({hostKey})` is the
    // no-HTTP/no-websocket equivalent of the real `POST /api/game/login` route
    // (`testGameAuth.ts`'s own doc) — it bootstraps the slot and returns its real id.
    const auth = await world.game.authenticate({ hostKey: "gm" });
    if (!auth.ok) throw new Error(`GM authentication failed: ${auth.error}`);
    const gmSlotId = auth.value.slot.id;
    expect(auth.value.slot.role).toBe("gm");

    const summary = await world.createEncounter("chain-test", "2d-square");
    const room = world.resolveEncounter(summary.id);
    const gm = new FakeSocket();
    const gmId = room.join(gm, gmSlotId);

    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: specter } });
    room.handle(gmId, {
      type: "encounter_intent",
      intent: { type: "request_activate", actor: "spec", action: "npcf_prowl_specter" },
    });

    // The authoritative post-activation state — the room's own `state`, not the CLI's stdout
    // or any mock. Both statuses land in one activation.
    const statuses = room.state.combatants.spec!.statuses.map((s) => s.name).sort();
    expect(statuses).toEqual(["Hidden", "Prowling"]);
  });

  /** A bystander mech, armor 1 (the entry test's own arithmetic: tier-1 {tier:[2,3,4]} = 2, mitigated to 1). */
  function bystander(id: string, pos: Cell): Combatant {
    return {
      id,
      kind: "mech",
      name: id,
      pos,
      base: { maxHp: 20, maxHeat: 6, armor: 1, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
      current: { hp: 20, heat: 0 },
      statuses: [],
    };
  }

  test("Phase 5.2's SHIPPED npcf_trample_cataphract: a fixture Cataphract Tramples for real through set_activation -> activate_unit -> request_move (the real overlay, not the Phase 5.1 test-local literal)", async () => {
    const store = InMemoryWorldStore.fixture({
      packs: [{ name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(V3_LCP)) }],
      sidecars: [{ name: "core-rulebook", files: readRealCoreRulebookSidecar() }],
    });
    const world = await WorldRooms.boot(store, { hostKey: "gm" });
    expect(world.sidecarAcceptedEntryCount).toBe(321);

    const compendium = world.compendiumForTest();
    const cataphractClass = compendium.getById("npc_class", "npcc_cataphract") as NpcClassBlock | undefined;
    if (!cataphractClass) throw new Error("npcc_cataphract not found in the booted compendium — fixture regression");
    const spawned = spawnNpc({ combatantId: "prince", npcClass: cataphractClass, tier: 1, compendium });
    if (!spawned.ok) throw new Error(`spawnNpc failed for npcc_cataphract: ${spawned.error}`);
    const cataphract = { ...spawned.value, pos: squareCell(0, 0) };
    expect(cataphract.base.npcFeatureEffectIds).toContain("npcf_trample_cataphract");

    const auth = await world.game.authenticate({ hostKey: "gm" });
    if (!auth.ok) throw new Error(`GM authentication failed: ${auth.error}`);
    const gmSlotId = auth.value.slot.id;

    const summary = await world.createEncounter("trample-chain-test", "2d-square");
    const room = world.resolveEncounter(summary.id);
    const gm = new FakeSocket();
    const gmId = room.join(gm, gmSlotId);

    const victim = bystander("victim", squareCell(2, 0));
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: cataphract } });
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: victim } });

    // Flip to the npc side, then a real activate_unit (driveActivation's hook chain) — the
    // turn-start firing that actually grants Trampling (see `pack-authoring.md`'s "Never accept
    // a green overlay validate" gotcha: bare domain-level activate_unit doesn't fire triggers).
    // **A WorldRooms-backed room's `handle` MUST be awaited** — unlike a hand-built, in-memory-
    // only `new EncounterRoom(...)` (whose `flushThen` resolves synchronously), this room is
    // write-through-persisted (`resolveEncounter`'s own doc), so `applyHookedPlanTail`'s tail
    // (the turn_start trigger fire that grants Trampling is a NON-PRIMARY plan entry, applied
    // inside `flushThen`) is asynchronous — reading `room.state` right after an un-awaited
    // `handle()` call observes only the PRIMARY entry's synchronous effect (the activation flip
    // + budget grant), not the lifecycle trigger fire. Measured directly: the same three
    // commands without `await` leave `statuses` empty; with it, Trampling lands.
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
    await room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "prince" } });
    expect(room.state.combatants.prince!.statuses.some((s) => s.name === "Trampling")).toBe(true);

    // Speed 8 budget: (0,0) -> (4,0) costs 4, crossing victim's cell at (2,0).
    await room.handle(gmId, { type: "encounter_intent", intent: { type: "request_move", combatantId: "prince", to: squareCell(4, 0), path: [0, 1, 2, 3, 4].map((x) => squareCell(x, 0)) } });

    expect(room.state.combatants.prince!.pos).toEqual(squareCell(4, 0));
    // {tier:[2,3,4]}[0] = 2 kinetic, armor 1 -> mitigate: max(0, 2-1) = 1.
    expect(room.state.combatants.victim!.current.hp).toBe(20 - 1);
    expect(room.state.combatants.victim!.pos).toEqual(squareCell(2, 0)); // no knockback.
  });
});
