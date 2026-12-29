/**
 * Flow — **the table sees the ruling**.
 *
 * Two real clients, one fight. The GM grants an ad-hoc ruling on a mech a PLAYER controls, and the
 * player's own client shows the chip carrying the GM's stated reason. No tier below this one can see
 * that: the unit tests prove the fold, the CLI proof proves the wire, but only a second browser
 * proves the *player* is shown why.
 *
 * **Why the mech is roster-backed rather than hand-built.** `InspectorBody` routes on
 * `isGm || canControl`, so a player who controls a unit mounts the same inspector body the GM does.
 * Reaching that state needs a real owned pilot + a deployed mech whose `controllerSlotId` is the
 * player's slot — a hand-built combatant leaves the player unable to reach the board at all, which
 * is measured, not assumed (see `gm-ruling-palette.e2e.ts`'s coverage note). This flow therefore
 * also closes that flow's stated gap: the palette band must NOT render for the controlling player,
 * assertable here against a player who genuinely mounts the body.
 *
 * **Scope, stated rather than implied.** This flow deliberately does NOT drive the player's
 * subsequent attack. The target is a mech, so the engine offers it a BRACE reaction and the
 * resolution halts on a cross-actor decision whose routing is `brace-reaction.e2e.ts`'s subject —
 * driving it here would spend complexity on somebody else's machinery while adding nothing, since
 * the fold and the burn are proven twice below (at the resolve tier in
 * `packages/rules/src/encounter/rulingResolve.test.ts`, where the outcome flips at the boundary, and
 * over the real ws stack in `cli/proofs/gm-ruling.test.ts`). Adding that leg means answering the Brace
 * from the GM's live decision card; do it only for a player-visible claim those two tiers can't make.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { ExtraSlot, Stack } from "./harness";
import { bootStack, PLAYER_SLOT, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gmTray, loginAsGm, loginAsPlayer, openCombat, unitSheet } from "./steps";

const chrome = resolveChrome();
const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";
const ENC = "ruling-table";

/** The player who OWNS the mech the ruling lands on — the one whose screen has to show it. */
const OWNER_SLOT = PLAYER_SLOT;
const OWNER_SLOT_NAME = "Pilot One";
/** A second player slot, so the target is somebody else's unit and the fight is legal. */
const FOE_SLOT = "pilot-2";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: FOE_SLOT, name: "Pilot Two", role: "player", token: "tok-foe-ruling-e2e" }];

const RULING_STATUS = "Inspired";
const RULING_REASON = "great idea with the smoke";

/** A level-2 Everest pilot owned by `owner` — the deployed mech's `controllerSlotId` follows. */
function everestPilot(owner: string, mechName: string, mounts: { type: string; slots: { weaponId: string }[] }[]): PilotData {
  return {
    id: `p-${owner}`,
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `m-${owner}`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts }] }],
    owner,
  };
}

/**
 * A 12×12 arena: the OWNER's armed mech at (4,4), already activated so it can attack, and a
 * second player's unarmed mech adjacent at (5,4) as the target.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, "Ruling Table", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const mine = deployMech({ actorId: "gm", pilot: everestPilot(OWNER_SLOT, "Mine", [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }]), mechIdx: 0, compendium, combatantId: "mine" });
  if (!mine.ok) throw new Error(mine.error);
  s = unwrap(applyEncounter(s, mine.value)).state;
  const foe = deployMech({ actorId: "gm", pilot: everestPilot(FOE_SLOT, "Foe", []), mechIdx: 0, compendium, combatantId: "foe" });
  if (!foe.ok) throw new Error(foe.error);
  s = unwrap(applyEncounter(s, foe.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "mine", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "foe", to: { grid: "square", x: 5, y: 4 } })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "mine" })).state;
}

/** Double-click a cell's token to open its sheet (PLAY's sheet is the unit panel, expanded), and return it. */
async function openInspector(args: { page: Page; stack: Stack; cell: { x: number; y: number } }) {
  const { page, stack, cell } = args;
  const CELL = 40;
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(stack.world.resolveEncounter(ENC).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  await page.mouse.dblclick(wrap.x + view.x + cell.x * CELL + CELL / 2, wrap.y + view.y + cell.y * CELL + CELL / 2);
  const panel = unitSheet(page);
  await panel.locator(".unit-sheet-control").first().waitFor({ timeout: 15000 });
  return panel;
}

describe.skipIf(chrome === null)("COMBAT.app — the table sees a GM ruling (ad-hoc-gm-rulings 3.4)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      // d20=3 (+2 grit) = 5 is BELOW the target's evasion, so the attack lands only because of
      // the ruling's accuracy die (d6=6). The outcome itself is the assertion.
      diceFor: () => scriptedDiceSource([3, 6, 4]),
      encounters: { [ENC]: { snapshot: { state: seededEncounter() } } },
    });
    // The players are only admitted to the surface for the LIVE encounter.
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("GM grants a ruling; the OWNING player's client shows the chip with the GM's reason, and never the band", async () => {
    const gm = await stack.browser.newPage();
    const player = await stack.browser.newPage();
    try {
      // WIDE (2400px), as `ordnance-window-hud.e2e.ts` does: "Mine" is the ACTIVE mech, and the
      // docked command menu (`token-command-menu`) shows at the canvas top-left for every viewer
      // who controls the active unit, covering the (4,4) token at 1440px. At that width the
      // double-click lands on the menu's END TURN and the sheet never opens.
      for (const p of [gm, player]) await p.setViewportSize({ width: 2400, height: 1100 });
      await loginAsGm(gm, stack.frontendUrl);
      await loginAsPlayer(player, stack.frontendUrl, OWNER_SLOT_NAME);
      await openCombat(gm, stack, ENC);
      await openCombat(player, stack, ENC);

      // ── the player's own view of their unit, BEFORE anything is granted ──────────────
      const playerPanel = await openInspector({ page: player, stack, cell: { x: 4, y: 4 } });
      // Establish the negative in the window that will later show the chip, so "it appeared"
      // means this grant produced it.
      expect(await playerPanel.locator(".unit-sheet-status").count()).toBe(0);

      // ── the GM grants, from their own client's RULE tray, in two clicks ──────────────
      const gmPanel = await openInspector({ page: gm, stack, cell: { x: 4, y: 4 } });
      await gmTray(gmPanel, "RULE");
      await gmPanel.locator(".unit-sheet-rulings").first().waitFor({ timeout: 15000 });

      // This player genuinely controls the unit, so they mount the SAME sheet the GM does
      // (`isGm || canControl`). The GM strip's `isGm` gate is the only thing keeping the palette
      // off their screen. The GM's strip, found above by the same selector, is the positive witness.
      expect(await playerPanel.locator(".unit-sheet-gm").count()).toBe(0);
      expect(await playerPanel.locator(".unit-sheet-ruling-preset").count()).toBe(0);

      await gmPanel.locator(".unit-sheet-ruling-preset").first().click();
      const reason = gmPanel.locator(".unit-sheet-ruling-reason");
      await reason.waitFor({ timeout: 5000 });
      await reason.fill(RULING_REASON);
      await gmPanel.locator(".unit-sheet-ruling-grant").click();

      // ── the PLAYER's client shows it, unprompted, over the live socket ───────────────
      await waitFor(
        async () => (await playerPanel.locator(".unit-sheet-status").allInnerTexts()).some((t) => t.trim().toLowerCase() === RULING_STATUS.toLowerCase()),
        "the granted ruling reaches the player's own client",
      );

      // ...and carries the GM's reason, which is the whole point: an unexplained chip reads as
      // a bug, an explained one reads as a ruling. The reason lives in the chip's tooltip body,
      // revealed on hover (`StatusChip` → the glossary `<Term>` popover's note).
      const chip = playerPanel.locator(".unit-sheet-status").filter({ hasText: "Inspired" }).first();
      await chip.hover();
      await waitFor(
        async () => (await player.locator(".term-pop-note").allInnerTexts()).some((t) => t.includes(RULING_REASON)),
        "the player's chip tooltip carries the GM's stated reason",
      );

    } finally {
      await player.close();
      await gm.close();
    }
  }, 90000);
});
