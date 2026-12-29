/**
 * Flow — the **GM control-assignment panel**: a GM hands a unit over mid-fight, from the browser,
 * without shelling into the box.
 *
 * The tiers below cover the rest: the reducer/carrier at the domain tier (`setController.test.ts`),
 * the gate over real ws with three verified player tokens (`ownershipGate.integration.test.ts`), the
 * command builders headlessly (`controlAssignment.test.ts`), and the whole gesture from the CLI
 * (`cli/proofs/set-controller.test.ts`).
 *
 * The flow drives the genuine surface — GM login, `/combat/$id`, flip to EDIT, double-click a token
 * to open its per-unit inspector — and then asserts against the **authoritative server state**, never
 * the DOM, for each of the three gestures that matter:
 *
 *   1. **Hand a GM-owned unit to a player** — the OWNER row. `controllerSlotId` moves.
 *   2. **Grant a SECOND player CTRL** — that player's line in the GRANTS row: two players, one unit,
 *      and the owner of record untouched, which is the whole point of carrying the co-list
 *      separately. CTRL alone moves the co-list and leaves the view list alone (`decisions/0179`).
 *   3. **Revoke it** — the same chip both ways, proving the toggle is a real read-modify-write and
 *      not a one-way grant.
 *
 * The two-client version (a player driving a granted hostile from their own browser, EYES revoked
 * and re-granted) is `control-grant-two-client.e2e.ts`.
 *
 * Plus the two things a panel can get wrong in ways a unit test would not notice: the owner's own
 * line must NOT appear in the GRANTS row (the owner already controls and sees the unit, and the
 * reducer normalizes the owner out of the co-list), and the `{NPC}`-side
 * stranding warning must appear when a hostile is handed to a player — the browser twin of the
 * CLI's `--slot`-with-no-`--side` guard, advising where the CLI refuses.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  applyEncounter,
  controllersOf,
  emptyEncounter,
  gridExtent,
  type Combatant,
  type EncounterState,
  type PilotData,
} from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { ExtraSlot, Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsGm, setBoardMode } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER_ID = "control-assign";

/** A second player slot — the whole point is TWO players on one unit, so one is not enough. */
const SECOND_SLOT = "pilot-2";
const SECOND_SLOT_NAME = "Pilot Two";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: SECOND_SLOT, name: SECOND_SLOT_NAME, role: "player", token: "tok-second-e2e" }];

/** The default seeded player slot's display name — the OWNER row's chip label. */
const FIRST_SLOT_NAME = "Pilot One";

const EVEREST = "mf_standard_pattern_i_everest";

/** A level-1 Everest pilot. `owner` omitted ⇒ the deployed mech is GM-owned (`controllerSlotId: null`). */
function everestPilot(owner: string | undefined, callsign: string): PilotData {
  return {
    id: `p-${callsign}`,
    callsign,
    name: `${callsign} Pilot`,
    level: 1,
    mechSkills: { hull: 1, agi: 1, sys: 1, eng: 1 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `m-${callsign}`, name: `${callsign} Everest`, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    ...(owner === undefined ? {} : { owner }),
  } as unknown as PilotData;
}

/**
 * A bare square arena holding ONE **GM-owned** mech (`owner` omitted ⇒ `controllerSlotId: null`).
 * Starting GM-owned is deliberate: it makes gesture 1 a real transfer with a visible before/after,
 * rather than a no-op re-assert of a value the seed already had.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Control Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const rig = deployMech({ actorId: "gm", pilot: everestPilot(undefined, "Rig"), mechIdx: 0, compendium, combatantId: "rig" });
  if (!rig.ok) throw new Error(rig.error);
  s = unwrap(applyEncounter(s, rig.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "rig", to: { grid: "square", x: 4, y: 4 } })).state;
  return s;
}

describe.skipIf(chrome === null)("unit-control-assignment Phase D — the GM control-assignment panel", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
    });
  }, 120000);

  // An explicit budget: `stop()` closes the browser and the backend, and past Bun's 5s default hook
  // timeout under a loaded batch run it fails as an unnamed test.
  afterAll(async () => {
    await stack?.stop();
  }, 60000);

  /** The server's authoritative combatants — the source of truth for every assertion below. */
  function rig(): Combatant {
    return stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["rig"]!;
  }

  const CELL = 40;

  /**
   * Flip to EDIT and open the rig's per-unit inspector by double-clicking its token.
   *
   * The cell→pixel translation mirrors `doors-toggle.e2e.ts`'s: the stage centres the board once
   * on mount, so a click coordinate is only meaningful after that settles and must be derived from
   * the real `gridExtent`, never guessed from the canvas centre.
   */
  async function openEditInspector(page: Page) {
    await page.waitForTimeout(150); // let the one-time board centring settle
    const wrap0 = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap0) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state);
    // The centring offset comes from the wrap's SIZE, which is stable; its x/y are re-read at
    // click time below because flipping to EDIT re-lays-out the chrome above the board, leaving a
    // position captured before that flip well over 100px stale. `doors-toggle.e2e.ts`'s `cellCenter`
    // makes the same split.
    const view = {
      x: Math.round((wrap0.width - ext.width * CELL) / 2),
      y: Math.round((wrap0.height - ext.height * CELL) / 2),
    };
    await setBoardMode(page, "edit");
    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    // The seeded rig sits at (4,4).
    await page.mouse.dblclick(wrap.x + view.x + 4 * CELL + CELL / 2, wrap.y + view.y + 4 * CELL + CELL / 2);
    const win = page.locator(".gms-window").filter({ hasText: "EDIT ·" });
    await win.first().waitFor({ timeout: 10000 });
    return win.first();
  }

  test("a GM hands a unit to a player, grants a SECOND player CTRL, then revokes it — all from the inspector", async () => {
    const page = await stack.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 15000 });
      await page.waitForTimeout(200); // let the one-time board centring settle

      const insp = await openEditInspector(page);
      const ownerRow = insp.locator('[aria-label="owner of record"]');
      const grants = insp.locator('[aria-label="grants"]');
      const lineFor = (name: string) => grants.locator(`[aria-label="grants for ${name}"]`);
      await ownerRow.waitFor({ timeout: 8000 });

      // Baseline, from the server: GM-owned, nobody co-driving.
      expect(rig().controllerSlotId ?? null).toBeNull();
      expect(controllersOf(rig())).toEqual([]);
      // The GM chip is the live one, and both player slots get a GRANTS line (no owner yet to
      // exclude).
      expect(await ownerRow.getByRole("button", { name: "GM" }).getAttribute("aria-pressed")).toBe("true");
      expect(await lineFor(FIRST_SLOT_NAME).count()).toBe(1);
      expect(await lineFor(SECOND_SLOT_NAME).count()).toBe(1);

      // ── 1. Hand it to the first player (the OWNER row) ────────────────────────────────────
      await ownerRow.getByRole("button", { name: FIRST_SLOT_NAME }).click();
      await waitFor(() => rig().controllerSlotId === PLAYER_SLOT, "the rig is handed to the first player");
      expect(rig().controllerSlotId).toBe(PLAYER_SLOT);

      // The owner's own line leaves the GRANTS row — the owner already controls and sees the unit.
      await waitFor(async () => (await lineFor(FIRST_SLOT_NAME).count()) === 0, "the new owner's line leaves the GRANTS row");
      expect(await lineFor(FIRST_SLOT_NAME).count()).toBe(0);

      // ── 2. Grant the SECOND player CTRL ──────────────────────────────────────────────────
      const ctrl = lineFor(SECOND_SLOT_NAME).getByRole("button", { name: "CTRL", exact: true });
      await ctrl.click();
      await waitFor(() => (rig().coControllerSlotIds ?? []).includes(SECOND_SLOT), "the second player is granted control");
      // CTRL alone: the view list is untouched.
      expect(rig().visibilityGrantSlotIds ?? []).toEqual([]);

      // Two players now control one unit — and the owner of record is untouched, which is the
      // point of carrying the co-list as a separate field.
      expect(controllersOf(rig())).toEqual([PLAYER_SLOT, SECOND_SLOT]);
      expect(rig().controllerSlotId).toBe(PLAYER_SLOT);
      await waitFor(async () => (await ctrl.getAttribute("aria-pressed")) === "true", "the CTRL chip lights");

      // ── 3. Revoke it — the same chip both ways ───────────────────────────────────────────
      await ctrl.click();
      await waitFor(() => (rig().coControllerSlotIds ?? []).length === 0, "the control grant is revoked");
      expect(controllersOf(rig())).toEqual([PLAYER_SLOT]);
      await waitFor(async () => (await ctrl.getAttribute("aria-pressed")) === "false", "the CTRL chip goes dark");
    } finally {
      await page.close();
    }
  }, 90000);

  test("handing an {NPC}-side unit to a player raises the stranding warning, and MAKE PC-SIDE clears it", async () => {
    const page = await stack.newPage();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAsGm(page, stack.frontendUrl);
      await gotoStage(page, stack, ENCOUNTER_ID);
      await page.locator(".combat-stage-wrap").waitFor({ timeout: 15000 });
      await page.waitForTimeout(200);

      // Flip the rig hostile server-side, then hand it to a player from the panel. This is the
      // incoherence `SetControllerCommand` carries both fields to prevent: a player holding a unit
      // that still activates in the HOSTILE bucket, i.e. control with no turn to use it.
      const room = stack.world.resolveEncounter(ENCOUNTER_ID);
      const gmSock = room.join({ send: () => {} }, "gm");
      room.handle(gmSock, {
        type: "encounter_command",
        seq: 1,
        command: { type: "set_controller", actorId: "gm", combatantId: "rig", controllerSlotId: null, allegiance: "npc", coControllerSlotIds: [] },
      });
      await waitFor(() => rig().base.allegiance === "npc", "the rig reads hostile server-side");

      const insp = await openEditInspector(page);
      const ownerRow = insp.locator('[aria-label="owner of record"]');
      await ownerRow.waitFor({ timeout: 8000 });

      // No warning while the GM owns it — handing a unit BACK to the GM is never incoherent,
      // whatever its side (the same carve-out the CLI guard makes for `--gm`).
      expect(await insp.locator(".cw-control-warn").count()).toBe(0);

      await ownerRow.getByRole("button", { name: FIRST_SLOT_NAME }).click();
      await waitFor(() => rig().controllerSlotId === PLAYER_SLOT, "the rig is handed to the first player");

      // The warning appears — advising, not refusing: the GM can see the side and may genuinely
      // want a player-driven hostile.
      const warn = insp.locator(".cw-control-warn");
      await warn.waitFor({ timeout: 8000 });
      expect(await warn.count()).toBe(1);

      // The fix flips the side in the SAME `set_controller` command, and the warning clears.
      await warn.getByRole("button", { name: /MAKE PC-SIDE/ }).click();
      await waitFor(() => rig().base.allegiance === "pc", "the side flip lands");
      expect(rig().controllerSlotId).toBe(PLAYER_SLOT); // the owner survived the side flip
      await waitFor(async () => (await insp.locator(".cw-control-warn").count()) === 0, "the stranding warning clears");
    } finally {
      await page.close();
    }
  }, 90000);
});
