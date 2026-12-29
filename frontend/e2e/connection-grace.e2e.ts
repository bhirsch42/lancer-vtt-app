/**
 * Flow — **a dropped link never leaves the table** (`connection-grace`).
 *
 * A real wifi blip takes every socket the page has open at once: `/ws/game`, `/ws/roster` and
 * `/ws/encounter`. It used to unmount the whole app behind the full-screen "Relinking to the
 * omninet…" card, destroying COMBAT.app's Pixi renderer and every open window and draft with it.
 * Now the surface stays mounted under one small `RELINKING…` pill, and writes made while the link
 * is down are refused rather than silently lost.
 *
 * The outage is `stack.holdAllDown(true)` + `stack.dropAllSockets()`: every live socket is severed
 * at the transport, and every reconnect is refused with no welcome and no reject, so the outage
 * lasts until the flow releases it. Localhost otherwise relinks in about 1s, faster than Playwright
 * polls and inside the pill's 1s delay, so a flash of the boot screen would be invisible to a
 * locator. Each flow therefore installs an in-page sampler (a `MutationObserver` plus a 10ms
 * interval) BEFORE the drop and reads its tally after, so "the boot screen never showed" is a
 * measurement over the whole cycle, not a read at one instant. The pill appearing and clearing is
 * the positive witness that a real drop and recovery happened inside that window.
 *
 * "Still open" is proven by DOM identity, not by text: the flow tags the window's node before the
 * drop and finds the same tagged node after. A remount would re-render the same text into a fresh
 * node without the tag.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { ExtraSlot, Stack } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { loginAsPlayer, openApp, openCombat, openUnitSheet, signInWithToken, tokenPoint } from "./steps";
import { seedRoster } from "./seed";

/**
 * One rail page by its header title. Scoped to the page frame, not the persistent `.shell-panel`:
 * during a page swap the outgoing page lingers in the same panel for its exit frame, so a
 * panel-scoped locator can resolve inside both pages.
 */
function railFrame(page: Page, title: string): Locator {
  return page.locator(".shell-panel-frame").filter({ has: page.locator(".shell-panel-file", { hasText: title }) });
}


const chrome = resolveChrome();
const ENCOUNTER_ID = "grace-deck";
const CELL = 40; // world px per cell — `pixiCombatBoard.ts`'s `CELL`
const MOVER_ID = "mover";
const START_POS = squareCell(2, 2);
const OFFLINE_POS = squareCell(6, 5);

function moverCombatant(): Combatant {
  return {
    id: MOVER_ID,
    kind: "mech",
    name: "Mover",
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "pc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: START_POS,
    // The player drives it in flow 4; flow 1's GM moves it with the force-apply `place_token`.
    controllerSlotId: PLAYER_SLOT,
  };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER_ID, "Grace Deck", "2d-square");
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: moverCombatant() })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MOVER_ID })).state;
}

type Seen = { boot: number; loading: number; pill: number };

/**
 * Install the in-page sampler: counts every observation of the boot card, COMBAT.app's blank
 * panel, and the link pill. The pill count is the positive witness that the client saw the
 * outage; the other two must stay zero.
 */
async function installSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen = { boot: 0, loading: 0, pill: 0 };
    const check = () => {
      if (document.querySelector(".gms-boot-stage")) seen.boot += 1;
      if (document.querySelector(".combat-app-loading")) seen.loading += 1;
      if (document.querySelector(".lvtt-link-pill")) seen.pill += 1;
    };
    new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
    setInterval(check, 10);
    (window as unknown as { __graceSeen: Seen }).__graceSeen = seen;
  });
}

async function sampled(page: Page): Promise<Seen> {
  return page.evaluate(() => ({ ...(window as unknown as { __graceSeen: Seen }).__graceSeen }));
}

/** Tag a node so a later read can tell the same node from a remounted twin. */
async function tag(el: Locator): Promise<void> {
  await el.evaluate((n) => n.setAttribute("data-grace-tag", "before-drop"));
}

/**
 * Drop every socket, hold the server down until the page visibly reacts to the outage, run
 * `whileDown`, release, and wait for recovery. "Visibly reacts" accepts the boot card as well as
 * the pill, so on a build without the fix the flow reaches its boot-card assertion instead of
 * timing out here (the red witnessed on `main`). Recovery is the server seeing the slot bound again
 * and the page showing neither the pill nor the boot card.
 */
async function blip(stack: Stack, page: Page, opts: { slotId: string; whileDown?: () => Promise<void> }): Promise<void> {
  const { slotId, whileDown } = opts;
  const bound = () => stack.world.game.slotList().slots.find((s) => s.id === slotId)?.taken === true;
  stack.holdAllDown(true);
  try {
    expect(stack.dropAllSockets()).toBeGreaterThanOrEqual(2);
    await waitFor(async () => {
      const seen = await sampled(page);
      return seen.pill > 0 || seen.boot > 0;
    }, "the page shows the outage (the link pill, or on an unfixed build the boot card)", { timeoutMs: 8000 });
    await whileDown?.();
  } finally {
    stack.holdAllDown(false);
  }
  await waitFor(
    async () => bound() && (await page.locator(".lvtt-link-pill, .gms-boot-stage").count()) === 0,
    "the page relinked: slot bound again, no pill, no boot card",
    { timeoutMs: 20_000 },
  );
}

describe.skipIf(chrome === null)("a dropped link never leaves the table (connection-grace)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, seedRoster(), { encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } } });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENCOUNTER_ID } }, "gm");
  }, 60_000);
  afterEach(async () => {
    stack.holdAllDown(false);
    await stack.closeOpenPages();
  });
  afterAll(async () => {
    await stack?.stop();
  });

  test("flow 1 — GM on COMBAT.app: the board, the renderer and an open sheet survive; the pill shows and clears", async () => {
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 1600, height: 900 });
    await signInWithToken(gm, "gm");
    await openCombat(gm, stack, { encounterId: ENCOUNTER_ID, boardDebug: true });
    await gm.waitForFunction(() => window.__combatBoardBuildCount !== undefined, { timeout: 15000 });
    await waitFor(
      async () => (await gm.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID)) !== null,
      "mover token mounted",
    );
    // The open sheet is the unit panel, expanded (`projects/unit-panel.md`).
    const sheet = await openUnitSheet(gm, MOVER_ID);
    await sheet.locator(".unit-sheet").waitFor({ timeout: 15000 });
    await tag(sheet);
    const buildsBefore = await gm.evaluate(() => window.__combatBoardBuildCount!());
    await installSampler(gm);

    await blip(stack, gm, { slotId: "gm", whileDown: async () => {
      // Another client changes the encounter while this one is offline.
      await Promise.resolve(
        stack.world.resolveEncounter(ENCOUNTER_ID).handle("gm", {
          type: "encounter_command",
          seq: 1,
          command: { type: "place_token", actorId: "gm", combatantId: MOVER_ID, to: OFFLINE_POS },
        }),
      );
    } });

    // ── Never left the surface: no boot card, no blank board, at any sample in the cycle — and
    // the pill is what showed instead. ──
    const seen = await sampled(gm);
    expect(seen.boot).toBe(0);
    expect(seen.loading).toBe(0);
    expect(seen.pill).toBeGreaterThan(0);
    expect(new URL(gm.url()).pathname).toBe("/");
    expect(await gm.locator(`.shell-stage-combat[data-encounter="${ENCOUNTER_ID}"]`).count()).toBe(1);
    // ── The renderer was never rebuilt, and the sheet is the same node. ──
    expect(await gm.evaluate(() => window.__combatBoardBuildCount!())).toBe(buildsBefore);
    expect(await gm.locator('.uic.is-sheet[data-grace-tag="before-drop"]').count()).toBe(1);
    // ── The reconnected board shows the move made while offline. ──
    await waitFor(async () => {
      const pos = await gm.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID);
      return pos !== null && pos.x === OFFLINE_POS.x * CELL && pos.y === OFFLINE_POS.y * CELL;
    }, "the reconnected board shows the mover at its offline-applied position");
  }, 60_000);

  test("flow 2 — player on the shell: the PILOT page and an unsent chat draft survive", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "player");
    await page.goto(stack.frontendUrl, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Select pilot Recon" }).click();
    await openApp(page, "PILOT");
    const pilotWin = railFrame(page, "PILOT —");
    await pilotWin.waitFor({ timeout: 15000 });
    await tag(pilotWin);
    const input = page.getByLabel("Chat message");
    await input.waitFor({ state: "visible", timeout: 15000 });
    const DRAFT = "hold the line, back in a sec";
    await input.fill(DRAFT);
    await installSampler(page);

    await blip(stack, page, { slotId: PLAYER_SLOT });

    const seen = await sampled(page);
    expect(seen.boot).toBe(0);
    expect(seen.pill).toBeGreaterThan(0);
    expect(new URL(page.url()).pathname).not.toBe("/login");
    expect(await page.locator('.shell-panel-frame[data-grace-tag="before-drop"]').count()).toBe(1);
    expect(await input.inputValue()).toBe(DRAFT);
  }, 60_000);

  test("flow 4 — player on COMBAT.app: a drag and a chat sent while the link is down are refused, not lost or queued", async () => {
    // Independent of flow 1, which leaves the mover elsewhere: back to its seeded cell.
    const room = stack.world.resolveEncounter(ENCOUNTER_ID);
    await Promise.resolve(
      room.handle("gm", { type: "encounter_command", seq: 2, command: { type: "place_token", actorId: "gm", combatantId: MOVER_ID, to: START_POS } }),
    );
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1600, height: 900 });
    await signInWithToken(page, "player");
    await openCombat(page, stack, { encounterId: ENCOUNTER_ID, boardDebug: true });
    const before = room.state.combatants[MOVER_ID]!.pos!;
    const sq = before as { x: number; y: number }; // a square board
    const restPx = { x: sq.x * CELL, y: sq.y * CELL };
    await waitFor(async () => {
      const pos = await page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID);
      return pos !== null && pos.x === restPx.x && pos.y === restPx.y;
    }, "the mover token rests on its server cell");
    const input = page.getByLabel("Chat message");
    await input.waitFor({ state: "visible", timeout: 15000 });
    const LINE = "moving up, cover me";
    await installSampler(page);

    await blip(stack, page, {
      slotId: PLAYER_SLOT,
      whileDown: async () => {
        // A one-cell drag of the player's own active unit, pressed at the token's centre:
        // `tokenPoint` is the container origin (the footprint's top-left), which a hex token
        // does not cover.
        const origin = await tokenPoint(page, MOVER_ID);
        const at = { x: origin.x + CELL / 2, y: origin.y + CELL / 2 };
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.mouse.move(at.x + CELL, at.y, { steps: 6 });
        // Release only once the drag ghost has reached the next cell: a release the board has not
        // yet seen the last move for resolves to the origin cell, which dispatches nothing.
        await waitFor(async () => {
          const ghost = await page.evaluate((id) => window.__combatBoardDebug?.getGhostPos(id) ?? null, MOVER_ID);
          return ghost !== null && ghost.x === restPx.x + CELL && ghost.y === restPx.y;
        }, "the drag ghost reached the next cell");
        await page.mouse.up();
        // The refusal reaches the board's rejection toast.
        await page.locator(".combat-rejection-toast", { hasText: "Link down — not sent" }).waitFor({ timeout: 5000 });
        // And a chat line is refused with its own note, keeping the draft.
        await input.fill(LINE);
        await input.press("Enter");
        await page.locator(".shell-comms-body .lvtt-link-note").waitFor({ timeout: 5000 });
      },
    });

    // The move never reached the server, and the token snapped back to its cell.
    expect(room.state.combatants[MOVER_ID]!.pos).toEqual(before);
    await waitFor(async () => {
      const pos = await page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID);
      return pos !== null && pos.x === restPx.x && pos.y === restPx.y;
    }, "the refused drag snapped back to the mover's cell");
    // The chat line is still in the composer, and nothing carrying it was ever posted — not even
    // late: a queue would have flushed it on the reconnect this window already waited out.
    expect(await input.inputValue()).toBe(LINE);
    expect(stack.world.game.feedSnapshot().some((e) => "text" in e && e.text === LINE)).toBe(false);
    expect((await sampled(page)).boot).toBe(0);
  }, 60_000);
});

// ── Flow 3: an open reaction decision survives the link ─────────────────────────────────────────
const EVEREST = "mf_standard_pattern_i_everest";
const BRACE_ENC = "grace-brace";
const ATTACKER_SLOT = "pilot-2";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: ATTACKER_SLOT, name: "Pilot Two", role: "player", token: "tok-grace-attacker" }];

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

/** `brace-reaction.e2e.ts`'s arena: the attacker (pilot-2) one cell from the defender (the player, pilot-1). */
function braceEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(BRACE_ENC, "Grace Brace", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const atk = deployMech({ actorId: "gm", pilot: everestPilot(ATTACKER_SLOT, "Attacker", [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }]), mechIdx: 0, compendium, combatantId: "atk" });
  if (!atk.ok) throw new Error(atk.error);
  s = unwrap(applyEncounter(s, atk.value)).state;
  const def = deployMech({ actorId: "gm", pilot: everestPilot(PLAYER_SLOT, "Defender", []), mechIdx: 0, compendium, combatantId: "def" });
  if (!def.ok) throw new Error(def.error);
  s = unwrap(applyEncounter(s, def.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: squareCell(4, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "def", to: squareCell(5, 4) })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
}

describe.skipIf(chrome === null)("an open reaction decision survives the link (connection-grace flow 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      // d20=15 hits, d6=6 damage: Brace halves it to 3.
      diceFor: () => scriptedDiceSource([15, 6]),
      encounters: { [BRACE_ENC]: { snapshot: { state: braceEncounter() } } },
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: BRACE_ENC } }, "gm");
  }, 60_000);
  afterEach(async () => {
    stack.holdAllDown(false);
    await stack.closeOpenPages();
  });
  afterAll(async () => {
    await stack?.stop();
  });

  test("flow 3 — the defender's Brace prompt is re-offered after the link returns, and answering it completes the attack", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(page, stack.frontendUrl, "Pilot One");
    await openCombat(page, stack, BRACE_ENC);
    const room = stack.world.resolveEncounter(BRACE_ENC);
    const hp0 = room.state.combatants.def!.current.hp;

    // The attack is raised server-side, as the GM's backstop authority would: the defender's
    // client is what's under test, not the attacker's.
    await Promise.resolve(
      room.handle("gm", { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } }),
    );
    const modal = page.locator('[role="dialog"][aria-label="resolution prompt"]');
    await modal.waitFor({ timeout: 15000 });
    await installSampler(page);

    await blip(stack, page, { slotId: PLAYER_SLOT });

    // The reconnect built a fresh encounter controller with no prompts of its own, so a Brace
    // window now is the server's re-offer, and the COMMS card is the game room's.
    await modal.waitFor({ timeout: 15000 });
    await page.locator('.shell-comms-body [role="dialog"][aria-label="live decision"]').waitFor({ timeout: 15000 });
    await modal.getByRole("button", { name: "Brace" }).click();
    await waitFor(() => room.state.combatants.def!.current.hp === hp0 - 3, "the braced attack resolved at half damage");
    await modal.waitFor({ state: "detached", timeout: 15000 });
  }, 60_000);
});
