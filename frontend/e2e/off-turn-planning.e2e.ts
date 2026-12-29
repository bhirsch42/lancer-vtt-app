/**
 * Flow — **off-turn planning and the move forecast** (`projects/off-turn-planning.md` 2.5, 3.3).
 *
 * Two real browsers: player A (controls the MOVER) and the GM (controls every NPC). The seed plays
 * a real half-round through the reducer — `activate(ally) → end_turn(ally) → activate(sentry)` — so
 * a GM-controlled NPC is mid-turn and A's mover is `on_deck`, with no `set_activation` fiat.
 *
 *   1. **Off-turn (planning).** Selecting the mover paints a non-empty movement wash. A real mouse
 *      drag shows the ghost and the path dots; the callout names whose turn it is
 *      (`Sentry's turn — planning only`) and gives the move advisory (`move-advisory`): the moves
 *      left, the WATCHER's Overwatch (the mover starts inside its Threat 1), the stop beside the
 *      BRUTE (the drop cell is adjacent to it, and it is the mover's Size or larger), and who could
 *      reach the drop cell next turn. The real token never moves. Release clears the ghost and the callout.
 *      Nothing leaves A's browser: no `request_move`/`move_token`, no `encounter_move_preview`; the
 *      server's pos and retained log are unchanged; the GM receives no move-preview trail and its
 *      token never moves.
 *   2. **On-turn (commit).** The NPC ends its turn and the mover is activated (a fixture transition
 *      through the live room). The SAME drag helper now shows the same forecast rows with NO planning
 *      heading, streams its trail to the GM (the positive control for part 1's absences, through the
 *      identical gesture and frame capture), and its release raises the real Overwatch checkpoint on
 *      the GM's client: the forecast coming true. The GM declines; the move commits and the ghost
 *      clears (the `ghost-drag` walk).
 *
 * Geometry mirrors `ghost-drag-overwatch.e2e.ts` (an on-foot pilot mover at 5,5; a Threat-1 watcher
 * orthogonally adjacent at 6,5; a straight drag to 5,2), which is the proven Overwatch-checkpoint
 * plumbing this reuses. WIDE viewport on the mover's client so the fixed panels can't occlude it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type CombatantBase, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { loginAsGm, loginAsPlayer, openCombat, tokenState } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const CELL = 40;

const ENC = "off-turn-planning";
const MOVER_ID = "mover";
const MOVER_FROM = squareCell(5, 5);
const MOVER_TO = squareCell(5, 2); // straight up, distance 3, inside Speed 4.
const ORIGIN_PX = { x: MOVER_FROM.x * CELL, y: MOVER_FROM.y * CELL };
const DEST_PX = { x: MOVER_TO.x * CELL, y: MOVER_TO.y * CELL };

const npcBase: CombatantBase = {
  maxHp: 20,
  maxHeat: 6,
  armor: 0,
  evasion: 8,
  edef: 8,
  speed: 4,
  size: 1,
  attackBonus: 0,
  allegiance: "npc" as const,
  maxStructure: 4,
  maxStress: 4,
  weapons: [],
};

function npc(args: { id: string; name: string; pos: [number, number]; weapons?: WeaponProfile[] }): Combatant {
  const { id, name, pos, weapons = [] } = args;
  return {
    id,
    kind: "npc",
    name,
    pos: squareCell(pos[0], pos[1]),
    disclosure: "full",
    base: { ...npcBase, weapons },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

/** `ghost-drag-overwatch.e2e.ts`'s mover: an on-foot pilot player A controls. */
function mover(): Combatant {
  return {
    id: MOVER_ID,
    kind: "pilot",
    name: "Mover",
    pos: MOVER_FROM,
    controllerSlotId: PLAYER_SLOT,
    base: { maxHp: 10, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, allegiance: "pc", destructionOutcome: "downAndOut" },
    current: { hp: 10 },
    statuses: [],
  };
}

/** A GM-held PC whose finished turn hands the pick to the NPC side. */
function ally(): Combatant {
  return { ...mover(), id: "ally", name: "Ally", pos: squareCell(0, 11), controllerSlotId: null };
}

const RIFLE: WeaponProfile = {
  id: "rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENC, "Off-Turn Planning Arena", "2d-square");
  const apply = (command: Parameters<typeof applyEncounter>[1]) => {
    s = unwrap(applyEncounter(s, command)).state;
  };
  apply({ type: "resize_grid", actorId: "gm", width: 12, height: 12 });
  apply({ type: "add_combatant", actorId: "gm", combatant: mover() });
  apply({ type: "add_combatant", actorId: "gm", combatant: ally() });
  apply({ type: "add_combatant", actorId: "gm", combatant: npc({ id: "watcher", name: "Watcher", pos: [6, 5], weapons: [RIFLE] }) }); // Threat 1 over the mover's start.
  apply({ type: "add_combatant", actorId: "gm", combatant: npc({ id: "brute", name: "Brute", pos: [5, 1] }) }); // adjacent to the drop cell.
  apply({ type: "add_combatant", actorId: "gm", combatant: npc({ id: "sentry", name: "Sentry", pos: [11, 11] }) }); // the NPC whose turn it is.
  apply({ type: "activate_unit", actorId: "gm", combatantId: "ally" });
  apply({ type: "end_turn", actorId: "gm", combatantId: "ally" });
  apply({ type: "activate_unit", actorId: "gm", combatantId: "sentry" });
  return s;
}

const server = (stack: Stack): EncounterState => stack.world.resolveEncounter(ENC).state;

/** Every ws frame a page sends and receives, as text, from before its first socket opens. */
function captureFrames(page: Page): { sent: string[]; received: string[] } {
  const frames = { sent: [] as string[], received: [] as string[] };
  page.on("websocket", (ws) => {
    ws.on("framesent", (f) => frames.sent.push(String(f.payload)));
    ws.on("framereceived", (f) => frames.received.push(String(f.payload)));
  });
  return frames;
}

/** The drop at 5,2: a Size-1 Brute beside it stops the Size-1/2 mover; the Watcher's Rifle and the Brute's feet reach it next turn; the Sentry's do not. */
const ADVISORY_ROWS = ["0 moves left", "⚠ Overwatch — Watcher", "Stops here: Engaged by Brute", "Brute, Watcher could reach you here next turn"];

const MOVE_SEND = /"request_move"|"move_token"/;
const PREVIEW_SEND = /"encounter_move_preview"/;
const PREVIEW_EVENT = /"encounter_move_preview_event"/;
const count = (frames: string[], re: RegExp, from = 0) => frames.slice(from).filter((f) => re.test(f)).length;

/** The screen pixel of a cell's centre on a freshly centred board. */
async function cellPixel(page: Page, stack: Stack, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(server(stack));
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  return { x: wrap.x + view.x + cell.x * CELL + CELL / 2, y: wrap.y + view.y + cell.y * CELL + CELL / 2 };
}

const tokenPos = (page: Page) => page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID);
const ghostPos = (page: Page) => page.evaluate((id) => window.__combatBoardDebug?.getGhostPos(id) ?? null, MOVER_ID);
const movePathCount = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getMovePathCount() ?? 0);
const moveRangeCount = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getMoveRangeCount() ?? 0);
const callout = (page: Page) => page.getByTestId("ghost-drag-callout");
const calloutRows = async (page: Page) => page.getByTestId("ghost-drag-callout-row").allTextContents();
const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');

/** Press on the mover and travel to `MOVER_TO`, leaving the mouse DOWN. Returns the pointer's final screen point. */
async function pressAndHoldAtDest(page: Page, stack: Stack): Promise<{ x: number; y: number }> {
  const from = await cellPixel(page, stack, MOVER_FROM);
  const dest = await cellPixel(page, stack, MOVER_TO);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, (from.y + dest.y) / 2, { steps: 4 });
  await page.mouse.move(dest.x, dest.y, { steps: 4 });
  return dest;
}

describe.skipIf(chrome === null)("off-turn planning drag and the move forecast (off-turn-planning 2.5, 3.3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENC]: { snapshot: { state: seededEncounter() } } } });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  test("off-turn: ghost, path and forecast while held, nothing sent on release; on-turn: same forecast, the Overwatch it names comes true", async () => {
    const player = await stack.newPage();
    const gm = await stack.newPage();
    const playerFrames = captureFrames(player);
    const gmFrames = captureFrames(gm);
    await player.setViewportSize({ width: 2400, height: 1100 });
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayer(player, stack.frontendUrl);
    await openCombat(player, stack, { encounterId: ENC, boardDebug: true });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true });
    await waitFor(async () => (await tokenPos(player)) !== null && (await tokenPos(gm)) !== null, "mover token mounted on both clients");

    // ── Part 1: off-turn. The seed is honest: Sentry is acting and the mover is not. ──────────────
    expect(server(stack).activation.turn).toMatchObject({ phase: "acting", actor: "sentry" });
    const posBefore = server(stack).combatants[MOVER_ID]!.pos;
    const logBefore = stack.world.resolveEncounter(ENC).retainedLog().length;

    // Selecting the mover paints its off-turn wash (a fresh turn's full Speed from where it stands).
    const from = await cellPixel(player, stack, MOVER_FROM);
    await player.mouse.click(from.x, from.y);
    await waitFor(async () => (await moveRangeCount(player)) > 0, "off-turn movement wash painted");

    const sentBefore = playerFrames.sent.length;
    const gmReceivedBefore = gmFrames.received.length;
    const pointer = await pressAndHoldAtDest(player, stack);

    // Held: the ghost is at the pointer, the real token is home, the path dots render.
    await waitFor(async () => {
      const g = await ghostPos(player);
      return g !== null && g.y < ORIGIN_PX.y;
    }, "planning ghost follows the pointer");
    expect(await tokenPos(player)).toEqual(ORIGIN_PX);
    expect(await movePathCount(player)).toBeGreaterThan(0);

    // The callout: whose turn it is, then the move advisory (`move-advisory`): the moves left (0,
    // because the Brute stops the move), the Overwatch it provokes, the stop, and who could reach
    // the drop cell next turn. No weapon or threat numbers, and nothing true of every move.
    await callout(player).waitFor({ timeout: 5000 });
    expect(await player.getByTestId("ghost-drag-callout-heading").textContent()).toBe("Sentry's turn — planning only");
    expect(await calloutRows(player)).toEqual(ADVISORY_ROWS);
    await player.screenshot({ path: `${shotDir()}/move-advisory-callout.png` });
    // It sits above the ghost: centred on it, bottom edge at or above the ghost's top.
    const box = await callout(player).boundingBox();
    expect(box).not.toBeNull();
    expect(Math.abs(box!.x + box!.width / 2 - pointer.x)).toBeLessThan(CELL);
    expect(box!.y + box!.height).toBeLessThanOrEqual(pointer.y - CELL / 2 + 2);

    // The GM's board is untouched mid-drag: its token is home and no ghost exists there.
    expect(await tokenPos(gm)).toEqual(ORIGIN_PX);
    expect(await ghostPos(gm)).toBeNull();

    await player.mouse.up();
    await waitFor(async () => (await ghostPos(player)) === null, "release clears the planning ghost");
    await callout(player).waitFor({ state: "detached", timeout: 5000 });
    expect(await tokenPos(player)).toEqual(ORIGIN_PX);

    // Nothing committed. The window closes on a positive round trip: the GM's own client sees the
    // board as it was (its token home) after a settle, and part 2 below drives the identical
    // gesture through the identical frame capture and sees every one of these frames appear.
    await player.waitForTimeout(500);
    expect(count(playerFrames.sent, MOVE_SEND, sentBefore)).toBe(0);
    expect(count(playerFrames.sent, PREVIEW_SEND, sentBefore)).toBe(0);
    expect(count(gmFrames.received, PREVIEW_EVENT, gmReceivedBefore)).toBe(0);
    expect(server(stack).combatants[MOVER_ID]!.pos).toEqual(posBefore);
    expect(stack.world.resolveEncounter(ENC).retainedLog().length).toBe(logBefore);
    expect(await tokenPos(gm)).toEqual(ORIGIN_PX);

    // ── Part 2: on-turn. Hand the turn to the mover through the live room (a fixture transition). ─
    stack.world.resolveEncounter(ENC).handle("gm", { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: "gm", combatantId: "sentry" } });
    stack.world.resolveEncounter(ENC).handle("gm", { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: "gm", combatantId: MOVER_ID } });
    await waitFor(() => {
      const turn = server(stack).activation.turn;
      return turn.phase === "acting" && turn.actor === MOVER_ID;
    }, "the mover became the acting unit");
    await waitFor(
      async () => (await tokenState(player, MOVER_ID)) === "active",
      "the player's board draws the mover active",
    );

    const sentBefore2 = playerFrames.sent.length;
    const gmReceivedBefore2 = gmFrames.received.length;
    await pressAndHoldAtDest(player, stack);
    await callout(player).waitFor({ timeout: 5000 });
    // The same forecast, and no planning heading on a real drag.
    expect(await calloutRows(player)).toEqual(ADVISORY_ROWS);
    expect(await player.getByTestId("ghost-drag-callout-heading").count()).toBe(0);
    // A real drag streams its trail: the positive control for part 1's absences.
    await waitFor(() => count(gmFrames.received, PREVIEW_EVENT, gmReceivedBefore2) > 0, "the GM receives the on-turn move preview");
    expect(count(playerFrames.sent, PREVIEW_SEND, sentBefore2)).toBeGreaterThan(0);

    await player.mouse.up();
    await waitFor(() => count(playerFrames.sent, MOVE_SEND, sentBefore2) > 0, "the on-turn release sends the move");
    await callout(player).waitFor({ state: "detached", timeout: 5000 });

    // The forecast comes true: the watcher's Overwatch checkpoint is raised on the GM's client.
    await player.locator(".combat-reactwait").waitFor({ timeout: 15000 });
    await promptModal(gm).waitFor({ timeout: 15000 });
    expect(server(stack).combatants[MOVER_ID]!.pos).toEqual(MOVER_FROM);
    await promptModal(gm).getByRole("button", { name: "Decline" }).click();

    // Declined: the move completes and walks (the `ghost-drag` path), and the ghost clears on arrival.
    await waitFor(() => {
      const pos = server(stack).combatants[MOVER_ID]!.pos;
      return !!pos && "x" in pos && pos.x === MOVER_TO.x && pos.y === MOVER_TO.y;
    }, "the declined move commits server-side");
    await waitFor(async () => {
      const p = await tokenPos(player);
      return p !== null && p.x === DEST_PX.x && p.y === DEST_PX.y;
    }, "the mover's token walks to the drop cell");
    await waitFor(async () => (await ghostPos(player)) === null, "the ghost clears on arrival");

    await Promise.all([player.close(), gm.close()]);
  }, 90000);
});
