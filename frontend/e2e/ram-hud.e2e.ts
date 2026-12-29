/**
 * Flow — **Ram from the token command menu** (Attack → Ram; `token-command-menu` Phase 4 retired the
 * sheet's inline Ram chooser). Choosing Ram arms targeting mode: the banner (`.tcm-tgt-banner`) reads
 * the Ram prompt with ADJACENT reach, and the targeting slot holds Ram's pick panel
 * (`TokenCommandMenuHost.tsx`'s `pickPanel`, `RamControls`) with the "knock back 1 space" toggle
 * (default-**OFF**, RAW "may also choose") — the target is picked by clicking a token on the board
 * (like Skirmish), not an in-panel dropdown. Clicking the adjacent target fires the Ram and ends
 * targeting mode (disarm); the menu lands on Attack with Ram struck. Mirrors `skirmish-hud.e2e.ts`:
 * `menuAction` from the attacker's token, then a single board click to fire.
 *
 * The seeded 12×12 square encounter holds three placed weaponless mechs: a Size-1 **attacker** at
 * (4,4), an **adjacent** Size-1 target at (5,4) (a legal Ram), and a **distant** Size-1 target at
 * (8,8) (out of threat-1 reach → an illegal Ram, dimmed on the board). Ram needs no frozen weapon —
 * it resolves through the synthetic `act_ram`, so raw `add_combatant` mechs exercise the surface
 * directly.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, menuAction, menuRow, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENCOUNTER = "ram-arena";
const RAM_HUD_SHOT = `${shotDir()}/ram-hud.png`;

const ATTACKER = "Striker One";
const ADJACENT = "Adjacent Two";
const DISTANT = "Distant Three";

/** A weaponless mech combatant (GM-controlled — no `controllerSlotId`); Ram is the synthetic `act_ram`. */
function mech({ id, name, x, y }: { id: string; name: string; x: number; y: number }): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 6, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "pc", coreActionIds: coreActionIdsFor("mech") },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A 12×12 square encounter: attacker (4,4), an adjacent target (5,4), a distant target (8,8). */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Ram Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  for (const c of [mech({ id: "atk", name: ATTACKER, x: 4, y: 4 }), mech({ id: "adj", name: ADJACENT, x: 5, y: 4 }), mech({ id: "far", name: DISTANT, x: 8, y: 8 })]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app Ram from the command menu (melee-control-actions)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Drive to the combat surface as the GM; returns the screen-pixel centre of a board cell. */
  async function openBoard() {
    const page = await stack.newPage();
    const CELL = 40;
    // Wide viewport: the test clicks a mid-board token (5,4) with the command menu docked top-left, so
    // a narrow viewport could let the menu occlude the token. 2400px keeps the board clear.
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    /** Screen-pixel centre of board cell (cx,cy) — the same view-centred math the Stage renders with. */
    const cellCenter = (cx: number, cy: number) => ({
      x: wrap.x + view.x + cx * CELL + CELL / 2,
      y: wrap.y + view.y + cy * CELL + CELL / 2,
    });
    return { page, cellCenter };
  }

  test("arming Ram enters targeting mode with the knock-back toggle (default-OFF); clicking the adjacent board token fires the Ram and disarms", async () => {
    const { page, cellCenter } = await openBoard();

    // Arm the live Ram row → targeting mode, with Ram's pick panel in the targeting slot.
    const menu = await menuAction(page, "atk", ["Attack", "Ram"]);
    const banner = targetingBanner(page);
    await banner.waitFor({ timeout: 10000 });
    const hud = page.locator(".tcm-tgt-slot .tcm-fseq[aria-label='RAM']");
    await hud.waitFor({ timeout: 10000 });

    // No in-panel target dropdown — targeting is by a board click. The panel carries the knock-back
    // toggle, **unchecked by default** (RAW "may also choose"); the adjacent-target prompt is the
    // banner's (the retired chooser's "click an adjacent target" line): the Ram title and ADJACENT reach.
    expect(await hud.locator("select[aria-label='ram target']").count()).toBe(0);
    const push = page.locator(".tcm-tgt-slot input[aria-label='knock back 1 space']");
    expect(await push.isChecked()).toBe(false);
    expect(((await banner.locator(".tcm-tgt-title").textContent()) ?? "").toLowerCase()).toContain("ram");
    expect(((await banner.textContent()) ?? "").toUpperCase()).toContain("ADJACENT");

    await hud.screenshot({ path: RAM_HUD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[ram-hud] Ram targeting panel screenshot → ${RAM_HUD_SHOT}`);

    // Click the adjacent target token (5,4) on the board → fires the Ram and ends targeting mode (disarm).
    const adj = cellCenter(5, 4);
    await page.mouse.click(adj.x, adj.y);
    await banner.waitFor({ state: "detached", timeout: 5000 });
    await hud.waitFor({ state: "detached", timeout: 5000 });
    // The Ram resolved: the menu lands on Attack with Ram struck.
    const ram = menuRow(menu, "attack", "ram");
    await waitFor(async () => ((await ram.getAttribute("class").catch(() => null)) ?? "").includes("is-used"), "the menu lands on Attack with Ram used", { timeoutMs: 8000 });

    await page.close();
  }, 30000);
});
