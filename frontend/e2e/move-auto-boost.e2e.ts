/**
 * Flow — **auto-Boost on a drag into the Boost ring** (`projects/move-auto-boost.md` 1.3).
 *
 * One player browser; the player's mover (Speed 4, on foot) is the acting unit with no hostile on
 * the board, so nothing but the Boost shapes the callout.
 *
 *   1. **One drop Boosts and moves.** Selecting the mover paints its move wash but no Boost ring,
 *      and a drag still inside the standard move shows none either; the ring appears once the drag
 *      crosses past it (`combat-surface-polish` 2.3) and is gone again after the drop. A drag 6
 *      cells out (past the standard move, inside the Boost ring) shows `2 moves left` and
 *      `Boost: costs 1 action`. Release sends ONE `request_move` and
 *      no `boost` command; the server's mover lands on the drop cell with an action spent and the
 *      Boost used. While held, the trail shows the whole route, its last two cells (the part only the
 *      Boost pays for) in the boost colour (`boost-path`).
 *   2. **One undo reverts both.** A single Undo click puts the mover home with both actions and no
 *      Boost used, and the mover is still the acting unit.
 *   3. **A refused drop.** With both actions spent (a fixture `spend_action` through the live room),
 *      the same drag shows only `Can't Boost: no action left` and no trail; release sends nothing and
 *      the server is unchanged. The window closes on part 1's positive: the identical gesture and frame capture
 *      that sent a `request_move` there.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { loginAsPlayer, openCombat } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const CELL = 40;

const ENC = "move-auto-boost";
const MOVER_ID = "mover";
const MOVER_FROM = squareCell(2, 5);
const MOVER_TO = squareCell(8, 5); // distance 6: past Speed 4, inside Speed + Boost 8.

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

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENC, "Auto-Boost Arena", "2d-square");
  const apply = (command: Parameters<typeof applyEncounter>[1]) => {
    s = unwrap(applyEncounter(s, command)).state;
  };
  apply({ type: "resize_grid", actorId: "gm", width: 12, height: 12 });
  apply({ type: "add_combatant", actorId: "gm", combatant: mover() });
  apply({ type: "activate_unit", actorId: "gm", combatantId: MOVER_ID });
  return s;
}

const server = (stack: Stack): EncounterState => stack.world.resolveEncounter(ENC).state;
const budget = (stack: Stack) => {
  const turn = server(stack).activation.turn;
  return turn.phase === "acting" && turn.actor === MOVER_ID ? turn.budget : null;
};
const posOf = (stack: Stack) => server(stack).combatants[MOVER_ID]!.pos;

function captureSent(page: Page): string[] {
  const sent: string[] = [];
  page.on("websocket", (ws) => ws.on("framesent", (f) => sent.push(String(f.payload))));
  return sent;
}
const MOVE_SEND = /"request_move"/;
const BOOST_SEND = /"type":"boost"/;
const count = (frames: string[], re: RegExp, from = 0) => frames.slice(from).filter((f) => re.test(f)).length;

async function cellPixel(page: Page, stack: Stack, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const wrap = await page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(server(stack));
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  return { x: wrap.x + view.x + cell.x * CELL + CELL / 2, y: wrap.y + view.y + cell.y * CELL + CELL / 2 };
}

const tokenPos = (page: Page) => page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID);
const ghostPos = (page: Page) => page.evaluate((id) => window.__combatBoardDebug?.getGhostPos(id) ?? null, MOVER_ID);
const callout = (page: Page) => page.getByTestId("ghost-drag-callout");
const calloutRows = async (page: Page) => page.getByTestId("ghost-drag-callout-row").allTextContents();
const trail = (page: Page) =>
  page.evaluate(() => ({ nodes: window.__combatBoardDebug?.getMovePathCount() ?? -1, boostCells: window.__combatBoardDebug?.getMovePathBoostCells() ?? -1 }));
const moveWash = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getMoveRangeCount() ?? -1);
const boostRing = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getBoostRangeCount() ?? -1);
/** Inside Speed 4 of `MOVER_FROM`, on the way to `MOVER_TO`. */
const MOVER_MID = squareCell(5, 5);

/** Press on the mover and travel to `MOVER_TO` in in-bounds steps, leaving the mouse DOWN. */
async function pressAndHoldAtDest(page: Page, stack: Stack): Promise<void> {
  const from = await cellPixel(page, stack, MOVER_FROM);
  const dest = await cellPixel(page, stack, MOVER_TO);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + dest.x) / 2, from.y, { steps: 4 });
  await page.mouse.move(dest.x, dest.y, { steps: 4 });
}

describe.skipIf(chrome === null)("auto-Boost on a drag into the Boost ring (move-auto-boost 1.3)", () => {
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

  test("one drop Boosts and moves, one undo reverts both, and a drop without an action is refused with why", async () => {
    const player = await stack.newPage();
    const sent = captureSent(player);
    await player.setViewportSize({ width: 2400, height: 1100 });
    await loginAsPlayer(player, stack.frontendUrl);
    await openCombat(player, stack, { encounterId: ENC, boardDebug: true });
    await waitFor(async () => (await tokenPos(player)) !== null, "mover token mounted");
    expect(budget(stack)).toMatchObject({ actions: 2, move: 4 });

    // ── Part 1: the Boost ring shows only past base reach; one drop Boosts and moves. ────────────
    // Selecting paints the move wash (the window), and no Boost ring beside it.
    const from = await cellPixel(player, stack, MOVER_FROM);
    await player.mouse.click(from.x, from.y);
    await waitFor(async () => (await moveWash(player)) > 0, "selecting the mover paints its move wash");
    expect(await boostRing(player)).toBe(0);
    // A drag still inside the standard move: the trail is up (the window) and has no Boost part, and no ring shows.
    const sentBefore = sent.length;
    const mid = await cellPixel(player, stack, MOVER_MID);
    await player.mouse.move(from.x, from.y);
    await player.mouse.down();
    await player.mouse.move(mid.x, mid.y, { steps: 4 });
    await waitFor(async () => (await trail(player)).nodes > 0, "the trail is up inside the standard move");
    expect(await trail(player)).toMatchObject({ boostCells: 0 });
    expect(await boostRing(player)).toBe(0);
    // Past the standard move, the ring appears.
    const dest = await cellPixel(player, stack, MOVER_TO);
    await player.mouse.move(dest.x, dest.y, { steps: 4 });
    await waitFor(async () => (await boostRing(player)) > 0, "the Boost ring shows once the drag is past base reach");
    await callout(player).waitFor({ timeout: 5000 });
    await waitFor(async () => (await calloutRows(player)).includes("Boost: costs 1 action"), "the callout names the Boost's cost");
    expect(await calloutRows(player)).toEqual(["2 moves left", "Boost: costs 1 action"]);
    // The trail runs the whole route: five cells on the move left, (7,5) and (8,5) on the Boost.
    await waitFor(async () => (await trail(player)).boostCells === 2, "the trail shows the Boost part");
    expect((await trail(player)).nodes).toBeGreaterThan(0);
    await player.screenshot({ path: `${shotDir()}/move-auto-boost-callout.png` });
    await player.mouse.up();

    await waitFor(() => {
      const pos = posOf(stack);
      return !!pos && "x" in pos && pos.x === MOVER_TO.x && pos.y === MOVER_TO.y;
    }, "the drop Boosts and moves server-side");
    expect(budget(stack)).toMatchObject({ actions: 1, move: 2, actionUses: { boost: 1 } });
    // Playwright reports a sent frame asynchronously, so the server can apply the move before the
    // test sees the frame: wait for it rather than reading the count once.
    await waitFor(() => count(sent, MOVE_SEND, sentBefore) === 1, "the drop sent one request_move");
    // A folded Boost is not a frame of its own; a client-side boost would have gone out before the move.
    expect(count(sent, BOOST_SEND, sentBefore)).toBe(0);
    await waitFor(async () => (await ghostPos(player)) === null, "the ghost clears on arrival");
    await waitFor(async () => (await boostRing(player)) === 0, "the Boost ring hides after the drop");

    // ── Part 2: one Undo click reverts the Boost and the move together. ──────────────────────────
    const undo = player.getByRole("button", { name: /^Undo/ });
    await waitFor(async () => !(await undo.isDisabled()), "Undo is enabled after the move");
    await undo.click();
    await waitFor(() => {
      const pos = posOf(stack);
      return !!pos && "x" in pos && pos.x === MOVER_FROM.x && pos.y === MOVER_FROM.y;
    }, "one undo puts the mover home");
    expect(budget(stack)).toMatchObject({ actions: 2, move: 4 });
    expect(budget(stack)!.actionUses?.boost ?? 0).toBe(0);

    // ── Part 3: no action left, so the Boost is refused and so is the drop. ─────────────────────
    stack.world.resolveEncounter(ENC).handle("gm", { type: "encounter_command", seq: 1, command: { type: "spend_action", actorId: "gm", points: 2 } });
    await waitFor(() => budget(stack)?.actions === 0, "both actions spent");
    await waitFor(async () => {
      const p = await tokenPos(player);
      return p !== null && p.x === MOVER_FROM.x * CELL && p.y === MOVER_FROM.y * CELL;
    }, "the player's token is home after the undo");
    const sentBefore3 = sent.length;
    await pressAndHoldAtDest(player, stack);
    await callout(player).waitFor({ timeout: 5000 });
    await waitFor(async () => (await calloutRows(player)).includes("Can't Boost: no action left"), "the callout says why the drop is refused");
    expect(await calloutRows(player)).toEqual(["Can't Boost: no action left"]);
    expect(await trail(player)).toEqual({ nodes: 0, boostCells: 0 });
    await player.screenshot({ path: `${shotDir()}/move-auto-boost-refused.png` });
    await player.mouse.up();
    await waitFor(async () => (await ghostPos(player)) === null, "the refused drop clears the ghost");
    await player.waitForTimeout(500);
    expect(count(sent, MOVE_SEND, sentBefore3)).toBe(0);
    expect(posOf(stack)).toEqual(MOVER_FROM);

    await player.close();
  }, 90000);
});
