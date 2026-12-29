/**
 * Flow — the room inspector's `isGm` gate stays closed for a player, in the browser. `CombatStage
 * .tsx`'s `roomsListening` requires `isGm`, so a room-floor double-click never reaches
 * `onInspectRoom` on a player's client; `RoomInspectorBody` also takes an `isGm` prop that hides the
 * write controls as defence-in-depth, covered by the component tier
 * (`RoomInspector.flow.test.tsx`). This flow is the one seam that can prove the *reachable, real*
 * gesture — a genuine OS-level `mouse.dblclick` on a genuine two-client board — is closed, not just
 * the isolated component. (`packages/domain/src/permissions.ts`'s `canIssueEncounter` already denies
 * `set_room`/`remove_room` to a player server-side; the leak being guarded is the client OFFERING
 * the control.)
 *
 * The fixture joins two other flows' seeds:
 *   - `room-rename.e2e.ts`'s `seededEncounter()` — a 12×12 board with one seeded room ("ROOM 1")
 *     at rect (8,8) 2×2, same `CELL`/`ROOM_CELL` pixel math, reused verbatim;
 *   - `player-combat-surface.e2e.ts`'s player-admission seed — a player-owned pilot (`seedRoster()`,
 *     so the pilot picker lands), one deployed player-owned unit, and the real
 *     `set_table_scene` game command so `joinLiveCombat` admits the player.
 * The token is deployed at (2,2), deliberately far from the room at (8,8) — trap 3 below.
 *
 * Three assertions, in order:
 *   1. GM half — the positive control, identical mechanism, **PLAY mode**. Not EDIT: the leak is a
 *      PLAY-mode property, so proving it in EDIT would prove the wrong thing. Double-clicking the
 *      room floor opens `ROOM · ROOM 1` with a live `✕ Delete room`, establishing that the gesture,
 *      the cell math and the pixel are all correct — so the player-side absence below can only be
 *      attributed to the gate.
 *   2. Player half — a positive witness on the player's OWN page FIRST (double-clicking its own
 *      token opens `MECH · …`), establishing this client's own double-click pipeline,
 *      board measurement and cell math are live, *then* the negative: double-clicking the room
 *      floor opens no `ROOM · ` window. Without the witness this would be a hollow negative
 *      (`CLAUDE.md` "Assertion races" shape (c)) — it would pass identically if the player's page
 *      had simply failed to load the board, and it could never flake red, so a regression here
 *      would silently stop being caught forever. `unit-ai-advisor.e2e.ts` is the worked example
 *      this comment shape follows.
 *   3. Server-state absence — `resolveEncounter(...).state.rooms[ROOM_ID]` still exists after the
 *      player's room double-click. Cheap, and it catches a change that hides the window
 *      client-side but leaves a command firing.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { closeUnitSheet, gotoStage, joinLiveCombat, loginAsGm, loginAsPlayer, openUnitSheet, roundReadout } from "./steps";
import { seedRoster } from "./seed";

const chrome = resolveChrome();
const ENCOUNTER_ID = "room-arena";
const ROOM_ID = "r1";
const CELL = 40;
const ROOM_CELL = { x: 8, y: 8 } as const; // the seeded room's floor cell (room-rename.e2e.ts's fixture)
const TOKEN_CELL = { x: 2, y: 2 } as const; // far from the room — trap 3, no inspector-panel occlusion

/** A pilot OWNED BY THE PLAYER SLOT flying an Everest — mirrors `player-combat-surface.e2e.ts`'s
 * `playerPilot()`, same ids as `seed.ts`'s `seedRoster()` so the picker's "Recon" entry deploys. */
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

/** A 12×12 board with ONE seeded room ("ROOM 1") at rect (8,8) 2×2, PLUS one deployed player-owned
 * unit at (2,2) — the join of `room-rename.e2e.ts`'s board and `player-combat-surface.e2e.ts`'s
 * player-admission seed. */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Room Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "set_room", actorId: "gm", room: { id: ROOM_ID, name: "ROOM 1", rects: [{ x: 8, y: 8, w: 2, h: 2 }] } })).state;
  const d = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: PLAYER_SLOT, combatantId: "c1", to: { grid: "square", x: TOKEN_CELL.x, y: TOKEN_CELL.y } })).state;
  return s;
}

/** Put the encounter on the table server-side (the real `set_table_scene` game command) so
 * `joinLiveCombat`'s COMBAT tab admits the player. */
async function setActive(stack: Stack, encounterId: string | null): Promise<void> {
  await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: encounterId === null ? { kind: "narrative" } : { kind: "encounter", encounterId } }, "gm");
}

describe.skipIf(chrome === null)("player room inspector stays closed (gm-only-affordance-leaks 1.5)", () => {
  let stack: Stack;
  const viewByPage = new Map<import("playwright-core").Page, { x: number; y: number }>();

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
    await setActive(stack, ENCOUNTER_ID);
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Capture the board's one-time centring (the technique `room-rename.e2e.ts`/`player-combat-
   * surface.e2e.ts` both use) — must run once per page, AFTER its readiness wait. */
  async function captureView(page: import("playwright-core").Page): Promise<void> {
    await page.waitForTimeout(150); // let the first ResizeObserver measure + centre settle
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
    viewByPage.set(page, {
      x: Math.round((wrap.width - ext.width * CELL) / 2),
      y: Math.round((wrap.height - ext.height * CELL) / 2),
    });
  }

  /** The page-pixel centre of a board cell, from the captured view + the wrap's CURRENT screen
   * offset — re-measure the wrap every call (trap 2: the PLAY turn strip docks above the board and
   * shifts its y-offset after it renders, so a stale bounding box taken before it mounts is wrong). */
  async function cellCenter(page: import("playwright-core").Page, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const view = viewByPage.get(page);
    if (!view) throw new Error("cellCenter: captureView must run first (no captured board view)");
    return { x: wrap.x + view.x + cell.x * CELL + CELL / 2, y: wrap.y + view.y + cell.y * CELL + CELL / 2 };
  }

  test("GM's room double-click opens a delete-capable inspector; the player's identical gesture opens none, though its own double-click pipeline is live", async () => {
    // ---- 1. GM half — the positive control, identical mechanism, PLAY mode. ----
    const gmPage = await stack.newPage();
    await gmPage.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gmPage, stack.frontendUrl);
    await gotoStage(gmPage, stack, ENCOUNTER_ID);
    await gmPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await roundReadout(gmPage).waitFor({ timeout: 8000 }); // PLAY default (GM-only, fine — this is the GM's own page)
    await captureView(gmPage);

    const gmRoomCell = await cellCenter(gmPage, ROOM_CELL);
    await gmPage.mouse.dblclick(gmRoomCell.x, gmRoomCell.y);
    await gmPage.getByText("ROOM · ROOM 1").first().waitFor({ timeout: 10000 });
    const gmRoomWindow = gmPage.locator(".gms-window").filter({ hasText: "ROOM · ROOM 1" });
    await gmRoomWindow.getByText("Delete room").waitFor({ timeout: 10000 });
    await gmPage.close();

    // ---- 2. Player half. ----
    const playerPage = await stack.newPage();
    await playerPage.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(playerPage, stack.frontendUrl);
    await playerPage.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(playerPage);
    // Player-visible settle signal: the encounter title is rendered for every role.
    await playerPage.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await captureView(playerPage);

    // POSITIVE WITNESS FIRST — double-click the player's OWN token and confirm its unit sheet
    // opens. This establishes THIS client's double-click pipeline, board measurement and cell math
    // are all live, so the negative below can only be attributed to the `isGm` gate on
    // `roomsListening`/`RoomInspectorBody` — not to this page having failed to load the board at
    // all (a hollow negative, CLAUDE.md "Assertion races" shape (c) — it would pass identically on
    // a broken page and could never flake red, silently ceasing to catch this regression).
    const tokenCell = await cellCenter(playerPage, TOKEN_CELL);
    await openUnitSheet(playerPage, null, { at: tokenCell });
    // Collapse it before the room double-click — the expanded sheet can occlude the board (trap
    // 3); the token/room are already placed far apart as the deterministic half of that fix.
    await closeUnitSheet(playerPage);

    // NOW the negative: double-click the room floor. Give the window a real chance to appear (the
    // GM half above opened its window well under 10s) before asserting absence — an instant read
    // wouldn't distinguish "gated" from "hasn't rendered yet".
    const roomCell = await cellCenter(playerPage, ROOM_CELL);
    await playerPage.mouse.dblclick(roomCell.x, roomCell.y);
    await playerPage.waitForTimeout(2000);
    expect(await playerPage.getByText(/^ROOM · /).count()).toBe(0);

    // ---- 3. Server-state absence, inside the window established above. ----
    // Cheap, and it catches a fix that hides the window client-side but leaves a command firing.
    expect(stack.world.resolveEncounter(ENCOUNTER_ID).state.rooms?.[ROOM_ID]).toBeDefined();

    await playerPage.close();
  }, 60000);
});
