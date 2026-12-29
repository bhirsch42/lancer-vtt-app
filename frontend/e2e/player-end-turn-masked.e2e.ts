/**
 * Flow — **a player ends their own unit's turn while a masked hostile is on the board.**
 *
 * The trap this guards: `remoteController.dispatch` applies every command OPTIMISTICALLY through the
 * real reducer **before** sending it, and on a PLAYER's client the state it applies to is a
 * PROJECTION — an un-Scanned hostile is masked by default (`disclosureOf` → `"class"`) and carries
 * no `current` at all (`projection.ts`'s `MaskedCombatant`). So any reducer predicate that reads
 * `c.current.hp` unconditionally (e.g. `applyEndTurn` → `ableUnactedOnSide` → `isAble`) throws
 * inside the player's own click handler, **before the controller reaches its `send`**: the command
 * never leaves the browser, the server never sees it, and the page dies. At the table that presents
 * as "a player can't end their own turn; only the GM can."
 *
 * The unit-tier proof of the reducer half lives in
 * `packages/domain/src/encounter/optimisticProjectedApply.test.ts`. What THIS flow adds is that the
 * real client, driving the real socket, actually gets the turn ended and keeps its COMBAT surface.
 * The assertion shape is deliberately **positive-witness-first** — the authoritative server state is
 * polled for the turn actually having ended before anything about the client is claimed, so "the
 * board is still alive" can never pass because the click did nothing.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  freshActivation,
  squareCell,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { endTurn, joinLiveCombat, loginAsGm, loginAsPlayer, openCombat, openUnitSheet, roundReadout, tokenState } from "./steps";
import { seedRoster } from "./seed";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER_ID = "masked-end-turn";
const MASKED_BOARD_SHOT = process.env.MASKED_BOARD_SHOT ?? `${shotDir()}/board-masked-hostile.png`;
const MECH_ID = "player-mech";

/** A pilot OWNED BY THE PLAYER SLOT, so its deployed mech carries `controllerSlotId === PLAYER_SLOT`. */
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

/**
 * A GM-owned, NPC-side hostile with **`disclosure` deliberately never set** — that absence is the
 * fixture's whole point (`disclosureOf` → `"class"`, so the projection masks it on the player's
 * wire). Setting it to `"full"` here would make this flow pass no matter what the client does.
 */
function maskedHostile(): Combatant {
  return {
    id: "hostile-1",
    kind: "npc",
    name: "Assassin",
    base: {
      maxHp: 15, armor: 0, evasion: 10, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [], allegiance: "npc",
    },
    current: { hp: 15 },
    statuses: [],
    pos: squareCell(8, 4),
    controllerSlotId: null,
  };
}

/**
 * The board mid-fight: the player's mech is **already activated** (its turn in progress), with one
 * un-acted masked hostile. That is one END ✓ click away from the crashing shape — nobody mid-turn,
 * `activeSide` flipped to the hostiles, the masked unit sitting in `perUnitState`'s `"ready"` branch.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Masked Fight", "2d-square");
  const d = deployMech({ actorId: PLAYER_SLOT, pilot: playerPilot(), mechIdx: 0, compendium, combatantId: MECH_ID });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: PLAYER_SLOT, combatantId: MECH_ID, to: squareCell(4, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: maskedHostile() })).state;
  s = { ...s, activation: freshActivation() };
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: PLAYER_SLOT, combatantId: MECH_ID })).state;
  return s;
}

describe.skipIf(chrome === null)("Player ends own turn beside a masked hostile", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
    await stack.world.game.applyGameCommand(
      { type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENCOUNTER_ID } },
      "gm",
    );
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("the player's own END TURN ends the turn AND the board survives the resulting masked-hostile render", async () => {
    const page = await stack.newPage();
    // A page error is the crash's actual signature — collect uncaught errors so a failure names the
    // real exception rather than an opaque selector timeout.
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsPlayer(page, stack.frontendUrl);
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(page);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // Pre-state: the round header is up and the player's own mech's sheet offers END TURN. Asserting
    // it is ENABLED here is what makes the click below meaningful.
    await roundReadout(page).waitFor({ timeout: 8000 });
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 15000 });
    const sheet = await openUnitSheet(page, MECH_ID);
    const endButton = sheet.getByRole("button", { name: "END TURN", exact: true });
    await endButton.waitFor({ state: "visible", timeout: 15000 });
    expect(await endButton.isEnabled()).toBe(true);

    await endTurn(sheet);

    // POSITIVE WITNESS FIRST — poll the authoritative server state for the turn genuinely having
    // ended. Everything below is only meaningful inside the window this opens: without it, a client
    // that stayed alive because the click never reached the server would read as a pass.
    await waitFor(
      () => stack.world.resolveEncounter(ENCOUNTER_ID).state.activation.turn.phase === "idle",
      "the player's end_turn to land on the authoritative server state",
      { timeoutMs: 8000 },
    );
    const after = stack.world.resolveEncounter(ENCOUNTER_ID).state.activation;
    expect(after.activated).toContain(MECH_ID);
    // The alternation flip is the precondition for the masked-render path, not incidental — pin it
    // so a change to `end_turn`'s side handling can't quietly move this flow off what it guards.
    expect(after.activeSide).toBe("npc");

    // The client survived that broadcast: the board now draws the ended mech as ACTIVATED and the
    // masked hostile as the side's READY pick, and the round header (which reads the able-unacted
    // pool) is still up. This is the RENDER half of the same predicate — `perUnitState`'s `"ready"`
    // branch is the other `isAble` caller, and it is only reached once nobody is mid-turn, i.e. in
    // exactly the state this click just produced.
    await waitFor(
      async () => (await tokenState(page, MECH_ID)) === "activated",
      "the ended mech's token to re-render as ACTIVATED after the end_turn broadcast",
      { timeoutMs: 8000 },
    );
    expect(await tokenState(page, "hostile-1")).toBe("ready");
    expect(await roundReadout(page).isVisible()).toBe(true);
    // The hostile is still masked on this wire — the condition under test held for the whole run
    // (a GM disclosure/Scan mid-flow would have made the assertions above vacuous).
    const hostileChrome = await page.evaluate(() => window.__combatBoardDebug?.getTokenChrome("hostile-1") ?? null);
    expect(hostileChrome).not.toBeNull();
    expect(hostileChrome?.maxHp).toBeNull();

    // The masked hostile's token has no HP bar. Tests can prove what the board drew it with but not
    // that it READS right, hence the screenshot for a human eyeball.
    await page.locator(".combat-stage-wrap").screenshot({ path: MASKED_BOARD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[player-end-turn-masked] board with a masked hostile → ${MASKED_BOARD_SHOT}`);

    expect(pageErrors).toEqual([]);
  }, 45000);

  // The exit criterion of `turn-state-on-the-map` Phase 2 (2.4): the board draws vitals from the
  // per-viewer projection, never the raw wire. The player's board carries the masked hostile with
  // NO HP (so no bar is drawn, never an empty one) while the GM's board carries its real HP. The
  // positive control on the player's own page is their own mech's HP, which the same board does
  // draw, so the absence cannot be a board that drew nothing.
  test("the player's board draws no HP bar on the masked hostile; the GM's board draws one", async () => {
    const chromeOf = (page: Page, id: string) => page.evaluate((i) => window.__combatBoardDebug?.getTokenChrome(i) ?? null, id);

    const player = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1000 });
    await loginAsPlayer(player, stack.frontendUrl);
    await player.getByRole("button", { name: "Select pilot Recon" }).click();
    await joinLiveCombat(player);
    await player.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 15000 });
    await waitFor(async () => (await chromeOf(player, "hostile-1")) !== null, "the player's board has drawn the hostile's token");
    const own = await chromeOf(player, MECH_ID);
    expect(typeof own?.hp).toBe("number");
    const masked = await chromeOf(player, "hostile-1");
    expect(masked?.hp).toBeNull();
    expect(masked?.maxHp).toBeNull();

    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENCOUNTER_ID, boardDebug: true });
    await waitFor(async () => (await chromeOf(gm, "hostile-1")) !== null, "the GM's board has drawn the hostile's token");
    expect(await chromeOf(gm, "hostile-1")).toMatchObject({ hp: 15, maxHp: 15 });
  }, 45000);
});
