/**
 * Flow — **fog-of-war GM concealment**: the real GM+player browser PAIR the projection model exists
 * for. It boots a seeded encounter holding a player-owned Everest plus a GM-owned, already-CONCEALED
 * "Ambusher" mech (spawned `concealed: true` in the seed — the flash-free path), then drives two live
 * browsers against the same server:
 *
 *   - **player absence** — the player joins the live fight and the concealed unit exists NOWHERE in
 *     its client: no token on its board, no DOM text (`page.getByText` count 0). The server projected it
 *     out of the player's `encounter_welcome`/`encounter_change`; the wire-bytes proof is
 *     `backend/src/fogOfWarWire.integration.test.ts`, and this asserts the rendered result.
 *   - **GM omniscience + the toggle** — the GM's board draws the concealed unit's token, and double-clicking its token opens the mech sheet carrying the live
 *     `.cw-conceal` toggle, pressed.
 *   - **reveal pops in live** — the GM clicks the toggle (`set_concealed false` over the real ws) and
 *     the unit appears on the PLAYER's client with no reload, via the existing Director diff path (a
 *     `spawn` fade-in beat) rather than any new wire message.
 *   - **re-conceal vanishes it live** — clicking the toggle back removes the unit from the player's
 *     client again (the projected `encounter_change` diff → a `destroy` fade-out), proving the toggle
 *     round-trips.
 *   - **UNITS-rail indicator + deploy-concealed** — on the GM's EDIT desktop the UNITS window tags the
 *     concealed row `concealed`; the DEPLOY picker's GM-only "deploy concealed" checkbox makes a pick
 *     dispatch the atomic `batch[add_combatant, set_concealed]` (unit-proven in `deploy.test.ts`) —
 *     the new NPC lands concealed-tagged on the GM's rail and never exists on the player's client.
 *
 * The player client renders gracefully throughout — its own token stays live across every transition,
 * which is the defensive-selector guarantee exercised end to end. On-canvas konva double-clicks ARE
 * driven here: compute the token's screen pixel from the board's one-time centred view, then dispatch
 * a real `mouse.dblclick`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  freshActivation,
  gridExtent,
  squareCell,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack, WorldPackBytes } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gmTray, gotoStage, joinLiveCombat, loginAsGm, loginAsPlayer, openUnitsPage, roundReadout, unitSheet, setBoardMode } from "./steps";
import { seedRoster } from "./seed";

const chrome = resolveChrome();
const ENCOUNTER_ID = "ambush";
const CELL = 40;
/** The concealed unit's board cell — where the GM's reveal double-click lands. */
const AMBUSHER_CELL = { x: 7, y: 4 } as const;

const NPC_PACK_PATH = resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");
/** The first NPC class in the sorted v3 fixture (the same anchor `npc-inspector.e2e.ts` keys on). */
const NPC_NAME = "Ace";

function npcPack(): WorldPackBytes {
  return { name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(NPC_PACK_PATH)) };
}

/** A pilot OWNED BY THE PLAYER SLOT flying an Everest (so the spawned combatant is player-controlled). */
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
    gear: [], printedMechs: {},
    mechs: [
      {
        id: "seed-mech-1",
        name: "Recon One",
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [] }],
      },
    ],
    owner: PLAYER_SLOT,
  };
}

/** The GM-owned ambusher — spawned already `concealed: true`, so it never flashes onto a player's
 *  client before being hidden. */
function ambusher(): Combatant {
  return {
    id: "ambusher-1",
    kind: "mech",
    name: "Ambusher",
    base: {
      maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [], allegiance: "pc",
    },
    current: { hp: 15, heat: 0 },
    statuses: [],
    pos: squareCell(AMBUSHER_CELL.x, AMBUSHER_CELL.y),
    controllerSlotId: null,
    concealed: true,
  };
}

/**
 * A 12×12 square encounter: the player's Everest placed at (4, 4), the GM's concealed Ambusher at
 * (7, 4), with an activation in progress (`freshActivation()`). The presence/absence assertions read
 * each client's board through `__combatBoardDebug.getTokenPos` (`undefined` = no token).
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Ambush", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: PLAYER_SLOT, combatantId: "c1", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: ambusher() })).state;
  return { ...s, activation: freshActivation() };
}

/** Put the encounter on the table server-side (the real `set_table_scene` game command). */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

/** Drive a logged-in player onto the live combat surface (picker → desktop → menubar COMBAT tab). */
async function joinAsPlayer(page: Page, frontendUrl: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsPlayer(page, frontendUrl);
  await page.getByRole("button", { name: "Select pilot Recon" }).click();
  await joinLiveCombat(page);
  await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
}

/** Whether `id` has a token on this client's board (`getTokenPos` is `undefined` for no token). */
async function hasToken(page: Page, id: string): Promise<boolean> {
  return page.evaluate((i) => window.__combatBoardDebug?.getTokenPos(i) !== undefined, id);
}

/** Wait until `id`'s token is on this client's board. */
async function waitForToken(page: Page, id: string): Promise<void> {
  await waitFor(() => hasToken(page, id), `${id}'s token is on the board`, { timeoutMs: 15000 });
}

describe.skipIf(chrome === null)("Fog of war: GM concealment (Phase 3.5)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      packs: [npcPack()],
    });
    await setActive(stack, ENCOUNTER_ID);
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("player client lacks the concealed unit; the GM's inspector toggle reveals it live (pop-in) and re-conceals it (vanish)", async () => {
    // ── GM browser: the concealed unit is fully present (token + inspector) ───────────────────
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await gotoStage(gm, stack, ENCOUNTER_ID);
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(gm).waitFor({ timeout: 8000 }); // PLAY default

    await waitForToken(gm, "c1");
    // GM omniscience: the concealed Ambusher is on the GM's board like any unit.
    await waitForToken(gm, "ambusher-1");

    // ── player browser: the SAME encounter, with the concealed unit projected out entirely ────
    const player = await stack.newPage();
    await joinAsPlayer(player, stack.frontendUrl);
    await waitForToken(player, "c1");
    // ABSENT everywhere: no token on the player's board, and the name exists nowhere in its DOM.
    expect(await hasToken(player, "ambusher-1")).toBe(false);
    expect(await player.getByText("Ambusher").count()).toBe(0);

    // ── GM reveals through the real UI: double-click the token → the mech sheet → ◌ CONCEALED ───
    await gm.waitForTimeout(150); // let the one-time board centring settle
    const wrap = await gm.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    await gm.mouse.dblclick(
      wrap.x + view.x + AMBUSHER_CELL.x * CELL + CELL / 2,
      wrap.y + view.y + AMBUSHER_CELL.y * CELL + CELL / 2,
    );
    const inspector = unitSheet(gm); // PLAY's sheet: the unit panel, expanded
    await gmTray(inspector, "REVEAL"); // conceal is in the GM strip's REVEAL tray
    const toggle = inspector.locator(".cw-conceal");
    await toggle.waitFor({ timeout: 15000 });
    expect(await toggle.getAttribute("aria-pressed")).toBe("true"); // seeded concealed → pressed

    await toggle.click(); // set_concealed false over the real ws
    // The GM's affordance flips…
    await gm.waitForFunction(
      () => document.querySelector(".cw-conceal")?.getAttribute("aria-pressed") === "false",
      undefined,
      { timeout: 15000 },
    );
    // …and the unit POPS IN on the player's client — the Director diff path, no reload.
    await waitForToken(player, "ambusher-1");

    // ── GM re-conceals: the unit vanishes from the player's client again ───────────────────────
    await toggle.click(); // set_concealed true
    await gm.waitForFunction(
      () => document.querySelector(".cw-conceal")?.getAttribute("aria-pressed") === "true",
      undefined,
      { timeout: 15000 },
    );
    await waitFor(async () => !(await hasToken(player, "ambusher-1")), "the Ambusher's token leaves the player's board");

    // Graceful throughout: the player's own unit never flickered out across every transition.
    expect(await hasToken(player, "c1")).toBe(true);
  }, 60000);

  test("GM EDIT desktop: the UNITS rail tags the concealed row; the DEPLOY picker's 'deploy concealed' lands a unit players never see", async () => {
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await gotoStage(gm, stack, ENCOUNTER_ID);
    await gm.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // Flip to the EDIT desktop and open the UNITS rail page.
    await setBoardMode(gm, "edit");
    const units = await openUnitsPage(gm);

    // The rail indicator: the Ambusher row (re-concealed by the previous test) wears the tag.
    const ambusherRow = units.locator(".cw-unit-row", { hasText: "Ambusher" });
    await ambusherRow.waitFor({ timeout: 15000 });
    await ambusherRow.locator(".cw-unit-tag-concealed").waitFor({ timeout: 15000 });

    // deploy-concealed: ADD ENEMY → tick the GM-only checkbox → pick the fixture NPC.
    await units.getByRole("button", { name: "Add enemy" }).click();
    // (`hasText` is case-insensitive, so "ADD ENEMY" would also match UNITS' "＋ Add enemy" button —
    // key the window on the picker body's unique class instead.)
    const picker = gm.locator(".gms-window").filter({ has: gm.locator(".cw-picker") });
    await picker.waitFor({ timeout: 15000 });
    await picker.locator(".cw-deploy-concealed input[type=checkbox]").check();
    // Clicking a class STAGES it rather than deploying instantly; the ＋Deploy button inside its
    // config panel commits the (here: default) spawn.
    await picker.locator(".cw-pick", { hasText: NPC_NAME }).first().click();
    await picker.locator(".cw-npc-config").waitFor({ timeout: 10000 });
    await picker.locator(".cw-deploy-confirm").click();

    // The picker self-closes and the new NPC lands on the GM's rail already concealed (+ unplaced) —
    // the atomic batch[add_combatant, set_concealed] applied as ONE command.
    const aceRow = units.locator(".cw-unit-row", { hasText: NPC_NAME });
    await aceRow.waitFor({ timeout: 15000 });
    await aceRow.locator(".cw-unit-tag-concealed").waitFor({ timeout: 15000 });

    // The server agrees (authoritative state, not just the GM's mirror).
    const state = stack.world.resolveEncounter(ENCOUNTER_ID).state;
    const ace = Object.values(state.combatants).find((c) => c.name === NPC_NAME);
    expect(ace?.concealed).toBe(true);

    // And a player joining RIGHT NOW gets neither concealed unit — welcome-projection included.
    const player = await stack.newPage();
    await joinAsPlayer(player, stack.frontendUrl);
    await waitForToken(player, "c1");
    expect(await hasToken(player, "ambusher-1")).toBe(false);
    // Scoped to COMBAT and the feed: the shell's strip carries its own text, and a substring
    // match on "Ace" finds it there.
    const fight = player.locator(".combat-app, .shell-comms");
    expect(await fight.getByText("Ambusher").count()).toBe(0);
    expect(await fight.getByText(NPC_NAME).count()).toBe(0);
  }, 60000);
});
