/**
 * Flow — **a masked NPC's dossier fills in as it uses its features** (`decisions/0207`,
 * `npc-feature-reveal-on-use` Phase 5). A player has a class-tier Assault's sheet open: every
 * weapon and feature is one locked row (`N FEATURES NOT SEEN`). The Assault fires its Heavy
 * Assault Rifle at the player's mech; with no reload, the player's open sheet now shows the rifle
 * row whole and the locked row counts one fewer. A second Assault that never fired stays fully
 * locked (per unit, D1), and its hover card still reads a bare weapon count.
 *
 * The shot is the GM's, sent straight to the encounter room (`room.handle`), as other flows set up
 * server-side turns: the claim is the player's render of the reveal, and the GM's attack UI is
 * covered by its own flows. Real content: two `npcc_assault` spawns off the v3 NPC fixture.
 *
 * Writes `npc-feature-reveal.png` (the filled-in sheet) to `$E2E_SHOT_DIR`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, freshActivation, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack, WorldPackBytes } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { deployMech, deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { joinLiveCombat, loginAsPlayer, openUnitSheet } from "./steps";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "npc-reveal";
const RIFLE = "npcf_heavy_assault_rifle_assault";
const NPC_PACK_PATH = resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_PACK_PATH)))]);
const ASSAULT = npcDeployOptions(compendium).find((o) => o.npcClass.id === "npcc_assault")?.npcClass;
if (!ASSAULT) throw new Error("the v3 NPC fixture has no npcc_assault");

function npcPack(): WorldPackBytes {
  return { name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(NPC_PACK_PATH)) };
}

function playerPilot(): PilotData {
  return {
    id: "seed-pilot-1",
    callsign: "Recon",
    name: "Ada Vasquez",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "seed-mech-1", name: "Recon One", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: PLAYER_SLOT,
  };
}

/** The player's Everest at (4,4); two never-disclosed Assaults at (6,4) and (6,7). */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Reveal Drill", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const mech = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!mech.ok) throw new Error(mech.error);
  s = unwrap(applyEncounter(s, mech.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "c1", to: { grid: "square", x: 4, y: 4 } })).state;
  for (const [id, y] of [["a1", 4], ["a2", 7]] as const) {
    const npc = deployNpc({ actorId: "gm", npcClass: ASSAULT!, tier: 1, compendium, combatantId: id });
    if (!npc.ok) throw new Error(npc.error);
    s = unwrap(applyEncounter(s, npc.value)).state;
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: id, to: { grid: "square", x: 6, y } })).state;
  }
  return { ...s, activation: freshActivation() };
}

describe.skipIf(chrome === null)("NPC features reveal on use: the player's dossier fills in (decisions/0207)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      packs: [npcPack()],
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENCOUNTER_ID } }, "gm");
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the Assault fires its rifle; the player's open sheet gains the rifle row and the locked count drops by one; its sibling stays locked", async () => {
    const room = stack.world.resolveEncounter(ENCOUNTER_ID);
    const raw = (room.state as EncounterState).combatants.a1!;
    const total = (raw.base.weapons?.length ?? 0) + (raw.base.npcFeatures?.length ?? 0);
    const rifleIdx = raw.base.weapons?.findIndex((w) => w.id === RIFLE) ?? -1;
    const rifleName = raw.base.weapons?.[rifleIdx]?.name;
    expect(rifleName).toBe("Heavy Assault Rifle");
    const lockedRow = (n: number) => `${n} ${n === 1 ? "FEATURE" : "FEATURES"} NOT SEEN · HACK › SCAN REVEALS`;

    const player = await stack.newPage();
    await player.setViewportSize({ width: 2000, height: 1000 });
    await loginAsPlayer(player, stack.frontendUrl);
    await player.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(player);

    // Before: the whole loadout is one locked row, and the rifle's name is nowhere on the sheet.
    const sheet = await openUnitSheet(player, "a1");
    const dossier = sheet.locator(".unit-sheet-dossier");
    await dossier.waitFor({ timeout: 15000 });
    await waitFor(async () => (await dossier.locator(".unit-sheet-lrow-locked").textContent()) === lockedRow(total), "the class-tier sheet's locked row counts every feature");
    expect(await dossier.locator(".unit-sheet-lrow-label", { hasText: rifleName! }).count()).toBe(0);

    // The Assault fires (the GM's shot, Brace pre-declined so nothing halts).
    await Promise.resolve(
      room.handle("gm", { type: "encounter_intent", intent: { type: "request_attack", attacker: "a1", target: { kind: "unit", id: "c1" }, weapon: `npc:${rifleIdx}`, accuracy: 0, choices: { "brace:c1": "decline" } } }),
    );
    expect((room.state as EncounterState).combatants.a1!.revealedFeatureIds).toEqual([RIFLE]);

    // After, with no reload: the rifle row, whole, and one fewer locked.
    await waitFor(async () => (await dossier.locator(".unit-sheet-lrow-label", { hasText: rifleName! }).count()) === 1, "the player's open sheet shows the Heavy Assault Rifle row");
    expect(await dossier.locator(".unit-sheet-lrow-locked").textContent()).toBe(lockedRow(total - 1));
    expect(await dossier.locator(".unit-sheet-vitals.is-masked").count()).toBe(1);
    await player.screenshot({ path: `${shotDir()}/npc-feature-reveal.png` });

    // The sibling Assault never fired: still the bare locked row.
    const sibling = await openUnitSheet(player, "a2");
    await waitFor(async () => (await sibling.getAttribute("data-unit-id")) === "a2", "the sibling's sheet is open");
    await waitFor(async () => (await sibling.locator(".unit-sheet-lrow-locked").textContent()) === lockedRow(total), "the sibling's locked row still counts every feature");
    expect(await sibling.locator(".unit-sheet-lrow-label", { hasText: rifleName! }).count()).toBe(0);
  });
});
