/**
 * Flow — **a GM grants a hostile to a player from the PLAY inspector, and the player drives it**
 * (`unit-control-assignment` G.3.4, `decisions/0179`).
 *
 * Two real clients, one fight. The tiers below prove the rest: the builders through the real reducer
 * (`controlAssignment.test.ts`), the routing predicate over the real projection
 * (`combatWindows/masking.test.ts`), the gate, fold, fan-out and attribution over real ws
 * (`backend/src/grantedNpcTurn.integration.test.ts`), and the CLI (`cli/proofs/control-grant.test.ts`,
 * `cli/proofs/granted-npc-turn.test.ts`). Only a second browser proves what the PLAYER is shown.
 *
 * The seed is one GM-owned hostile NPC with the round opening on the NPC side, so the hostile is
 * `ready` before anyone touches it. Every grant step asserts the **authoritative server state**
 * first (owner and side unmoved, which is what separates a grant from a re-home), and only then the
 * player's DOM:
 *
 *   1. GM grants CTRL + EYES from the sheet's CONTROL tray (the name chip, both at once).
 *      The token gains the "mine" ring, and the player's inspector mounts the full control sheet.
 *   2. The player PASSes it from that sheet's header (`turn-state-on-the-map` 3.3; this was the TURN
 *      rail's GO then END); the server shows it activated. The GM then opens round 2 by fiat so the
 *      unit is `ready` again.
 *   3. GM revokes EYES. The player's inspector drops to the dossier with the one-line explanation
 *      and the granted turn strip, and the ring stays. The player activates from the strip, which
 *      then offers END TURN; the token is drawn ACTIVE.
 *   4. GM revokes CTRL. The strip and the ring go. The window for that absence is step 3: the same
 *      token, in the same `active` state, was the player's to end a moment before.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  freshActivation,
  perUnitState,
  squareCell,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, PLAYER_SLOT, resolveChrome, waitFor, waitForAppBoot } from "./harness";
import { endTurn, gmTray, gotoStage, loginAsGm, loginAsPlayer, openUnitSheet, roundReadout, tokenState } from "./steps";

const chrome = resolveChrome();
const ENC = "control-grant-table";
const PLAYER_NAME = "Pilot One";
const FOE_ID = "foe";
const FOE_NAME = "Grantable Assault";

/** A GM-owned hostile NPC: owner `null`, side `npc`, default (`class`) disclosure, so it is masked for a player. */
function hostile(): Combatant {
  return {
    id: FOE_ID,
    kind: "npc",
    name: FOE_NAME,
    base: { maxHp: 12, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, saveTarget: 10, attackBonus: 1, weapons: [], allegiance: "npc" },
    current: { hp: 12 },
    statuses: [],
    controllerSlotId: null,
    pos: squareCell(6, 4),
  };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENC, "Control Grant Table", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: hostile() })).state;
  // The round opens on the NPC side, so the hostile is `ready` for whoever controls it.
  return { ...s, activation: freshActivation("npc") };
}

describe.skipIf(chrome === null)("COMBAT.app — a control grant from the PLAY inspector, driven by the player (unit-control-assignment G.3)", () => {
  let stack: Stack;
  let seq = 0;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENC]: { snapshot: { state: seededEncounter() } } } });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 120000);

  // An explicit budget: `stop()` closes the browser and the backend, and past Bun's 5s default hook
  // timeout under a loaded batch run it fails as an unnamed test.
  afterAll(async () => {
    await stack?.stop();
  }, 60000);

  const serverState = (): EncounterState => stack.world.resolveEncounter(ENC).state;
  const foe = (): Combatant => serverState().combatants[FOE_ID]!;
  const foeUnitState = (): string | undefined => perUnitState(serverState())[FOE_ID];

  async function openCombatAs(page: Page, who: string): Promise<void> {
    await gotoStage(page, stack, ENC);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), `${who} reaching the board`);
    await roundReadout(page).waitFor({ timeout: 15000 });
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 15000 });
  }

  const mineIds = (page: Page): Promise<string[]> => page.evaluate(() => window.__combatBoardDebug?.getMineTokenIds() ?? []);

  /** Open the foe's sheet by double-clicking its token (PLAY's sheet is the unit panel, expanded). */
  const openInspector = (page: Page): Promise<Locator> => openUnitSheet(page, FOE_ID);

  test("GM grants CTRL+EYES, the player drives the hostile; revoking EYES leaves the dossier and the turn strip; revoking CTRL removes both", async () => {
    const gm = await stack.newPage();
    const player = await stack.newPage();
    try {
      for (const p of [gm, player]) await p.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(gm, stack.frontendUrl);
      await loginAsPlayer(player, stack.frontendUrl, PLAYER_NAME);
      await openCombatAs(gm, "the GM");
      await openCombatAs(player, PLAYER_NAME);

      // ── baseline: the player's board draws the hostile ready, with no "mine" ring ────────────
      await waitFor(async () => (await tokenState(player, FOE_ID)) === "ready", "the player's board draws the hostile ready");
      await waitFor(async () => (await player.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) !== undefined, FOE_ID)), "the hostile's token is on the player's board");
      expect(await mineIds(player)).not.toContain(FOE_ID);

      // ── 1. the GM grants CTRL + EYES from the sheet's CONTROL tray ────────────────────────
      const gmWin = await openInspector(gm);
      await gmWin.locator(".unit-sheet-control").first().waitFor({ timeout: 15000 });
      const line = (await gmTray(gmWin, "CONTROL")).locator(`[aria-label="grants for ${PLAYER_NAME}"]`);
      await line.getByRole("button", { name: PLAYER_NAME, exact: true }).click();
      await waitFor(
        () => (foe().coControllerSlotIds ?? []).includes(PLAYER_SLOT) && (foe().visibilityGrantSlotIds ?? []).includes(PLAYER_SLOT),
        "the server holds both grants for the player",
      );
      // A grant, not a re-home: owner and side are unmoved.
      expect(foe().controllerSlotId ?? null).toBeNull();
      expect(foe().base.allegiance).toBe("npc");

      // The player's client: the ring on the token, the full control sheet.
      await waitFor(async () => (await mineIds(player)).includes(FOE_ID), "the player's board rings the granted token");
      const playerWin = await openInspector(player);
      await playerWin.locator(".unit-sheet-control").first().waitFor({ timeout: 15000 });
      expect(await playerWin.locator(".unit-sheet-dossier").count()).toBe(0);
      // The GM strip, and with it the CONTROL tray, is GM-only.
      expect(await playerWin.locator(".unit-sheet-gm").count()).toBe(0);

      // ── 2. the player passes it in the NPC phase from its sheet header's END TURN ─────────────
      await endTurn(playerWin.locator(".unit-sheet-state"));
      await waitFor(() => serverState().activation.activated.includes(FOE_ID), "the player's END TURN spends the hostile's turn");
      await waitFor(async () => (await tokenState(player, FOE_ID)) === "activated", "the player's board draws the hostile activated");
      // Still a grant: the turn moved nothing about who owns it.
      expect(foe().controllerSlotId ?? null).toBeNull();

      // The GM opens round 2 by fiat so the hostile is ready again for step 3.
      const room = stack.world.resolveEncounter(ENC);
      const gmSock = room.join({ send: () => {} }, "gm");
      room.handle(gmSock, { type: "encounter_command", seq: ++seq, command: { type: "set_activation", actorId: "gm", activation: freshActivation("npc", 2) } });
      await waitFor(() => foeUnitState() === "ready", "round 2: the hostile is ready again");

      // ── 3. the GM revokes EYES: dossier + the explanation + the turn strip ──────────────────
      await line.getByRole("button", { name: "EYES", exact: true }).click();
      await waitFor(() => (foe().visibilityGrantSlotIds ?? []).length === 0, "the server drops the view grant");
      expect(foe().coControllerSlotIds).toEqual([PLAYER_SLOT]); // CTRL survives an EYES revoke

      await playerWin.locator(".unit-sheet-dossier").first().waitFor({ timeout: 15000 });
      expect(await playerWin.locator(".unit-sheet-control").count()).toBe(0);
      const strip = playerWin.locator('[aria-label="granted turn"]');
      await strip.waitFor({ timeout: 10000 });
      // `textContent`, not `innerText`: the microlabel is uppercased by CSS.
      expect(await strip.textContent()).toContain("You drive this unit; its sheet is not disclosed to you.");
      // The ring stays: control did not change (G.3.2).
      expect(await mineIds(player)).toContain(FOE_ID);

      // The player starts the turn from the strip.
      const activate = strip.getByRole("button", { name: "ACTIVATE", exact: true });
      expect(await activate.isEnabled()).toBe(true);
      await activate.click();
      await waitFor(() => foeUnitState() === "active", "the strip's ACTIVATE activates the hostile server-side");
      await strip.getByRole("button", { name: "END TURN", exact: true }).waitFor({ timeout: 10000 });
      await waitFor(async () => (await tokenState(player, FOE_ID)) === "active", "the player's board draws the hostile active");

      // ── 4. the GM revokes CTRL: every player affordance goes ────────────────────────────────
      await line.getByRole("button", { name: "CTRL", exact: true }).click();
      await waitFor(() => (foe().coControllerSlotIds ?? []).length === 0, "the server drops the control grant");
      expect(foe().controllerSlotId ?? null).toBeNull();

      await waitFor(async () => (await strip.count()) === 0, "the turn strip leaves the player's dossier");
      // Same token, same `active` state the player could end a moment ago.
      expect(await tokenState(player, FOE_ID)).toBe("active");
      await waitFor(async () => !(await mineIds(player)).includes(FOE_ID), "the player's board drops the ring");
      expect(await playerWin.locator(".unit-sheet-dossier").count()).toBe(1);
    } finally {
      await player.close();
      await gm.close();
    }
  }, 120000);
});
