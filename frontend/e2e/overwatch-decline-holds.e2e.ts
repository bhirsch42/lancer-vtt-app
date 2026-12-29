/**
 * Flow — **a declined Overwatch holds for the rest of the mover's turn, per watcher**
 * (`overwatch-mid-move` 4.1; developer ruling Q2 = (ii), `decisions/0180`). The engine and room
 * proofs are `backend/src/overwatchDeclinePersistence.integration.test.ts` and
 * `cli/proofs/overwatch-decline-persistence.test.ts`; this flow proves the same count through two real
 * Chrome clients, plus the two things only the browser shows:
 *
 *   1. **One prompt per watcher per turn, as the GM sees it.** The player drags Little Red Bus
 *      three times inside both watchers' Threat. Drag 1 raises exactly one Ronin prompt and one
 *      Goliath prompt on the GM's client, which declines each; drags 2 and 3 raise none and commit
 *      straight away. After the round cycles, the next turn's first drag asks each watcher once
 *      again. The count is read two ways: `encounter_prompt` frames delivered to the GM's page
 *      (keyed by `prompt.who`), and the `PromptModal`s the GM actually answers.
 *   2. **The prompt says what reaches (3.1).** Each modal's text names the distance and the
 *      reaching weapon, e.g. "Ronin may fire Overwatch at Little Red Bus (2 away; Carbon Fiber
 *      Sword, Threat 2) before it moves — take the shot?".
 *   3. **The mover's client names the decider (3.3).** While the GM holds each prompt, the
 *      player's banner reads "<watcher> threatens …". The first prompt is asserted on the mover's
 *      own `MoveHoldBanner` ("threatens your start square"). Later prompts accept either banner:
 *      the first decline commits a `record_move_reaction_decline`, which is an authoritative
 *      change, and `RemoteEncounterController` drops `pendingMove` on any change, so the mover's
 *      client may fall back to `TablePausedBanner` ("…Little Red Bus's start square") while the
 *      move is still held on the second watcher.
 *
 * Geometry mirrors the integration test (square grid, Chebyshev distance): Ronin at (10,0) with a
 * Threat-2 sword, Goliath at (10,5) with a Threat-3 shotgun. Every cell on row y=2 with 8 <= x <= 12
 * is 2 from the Ronin and 3 from the Goliath, so every drag below starts inside both threats, and
 * none of those cells is adjacent to either watcher (no Engaged stop). Both watchers are
 * GM-controlled, so both prompts route to the GM. No shot is taken, so no dice are scripted.
 *
 * The round is cycled by direct room commands (a fixture transition, not the thing under test);
 * the mover's `end_turn` among them is what clears the declines.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Cell, type Combatant, type EncounterCommand, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor, PLAYER_SLOT } from "./harness";
import { loginAsGm, loginAsPlayer, openCombat, roundReadout, tokenState } from "./steps";

const chrome = resolveChrome();
const CELL = 40;
const ENC = "overwatch-decline-holds";

const LRB = "lrb";
const LRB_NAME = "Little Red Bus";
const RONIN = "ronin";
const GOLIATH = "goliath";

const START = squareCell(8, 2);
/** Turn 1: three drags along row 2, each starting inside both threats. */
const TURN1_DRAGS = [squareCell(9, 2), squareCell(11, 2), squareCell(12, 2)];
/** Turn 2: one drag back, again starting inside both threats. */
const TURN2_DRAG = squareCell(11, 2);

/** The 3.1 prompt text. The distances hold for every start cell on row 2 used above. */
const RONIN_PROMPT = `Ronin may fire Overwatch at ${LRB_NAME} (2 away; Carbon Fiber Sword, Threat 2) before it moves — take the shot?`;
const GOLIATH_PROMPT = `Goliath may fire Overwatch at ${LRB_NAME} (3 away; Drum Shotgun, Threat 3) before it moves — take the shot?`;

const SHOTGUN: WeaponProfile = {
  id: "shotgun",
  name: "Shotgun",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }],
};
const CHARGED_BLADE: WeaponProfile = {
  id: "charged_blade",
  name: "Charged Blade",
  damage: { count: 1, sides: 3, bonus: 0, type: "energy" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 1 }],
};
const SWORD: WeaponProfile = {
  id: "sword",
  name: "Carbon Fiber Sword",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 2 }],
};
const DRUM_SHOTGUN: WeaponProfile = { ...SHOTGUN, id: "drum_shotgun", name: "Drum Shotgun" };

/** The player's mech: the game-night loadout, Speed 6 (turn 1's three drags cover 4 cells). */
function littleRedBus(): Combatant {
  return {
    id: LRB,
    kind: "mech",
    name: LRB_NAME,
    pos: START,
    controllerSlotId: PLAYER_SLOT,
    base: {
      maxHp: 30,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 6,
      size: 1,
      attackBonus: 0,
      allegiance: "pc",
      maxStructure: 4,
      maxStress: 4,
      weapons: [SHOTGUN, CHARGED_BLADE],
    },
    current: { hp: 30, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

/**
 * A GM-controlled NPC watcher. `disclosure: "full"` keeps the player's projection from masking it:
 * a masked NPC has no `.current`, and the 3.3 decider line is withheld for a combatant this client
 * can't see, which would make the banner assertion fail for a fixture reason.
 */
function npcWatcher({ id, name, pos, weapon }: { id: string; name: string; pos: Cell; weapon: WeaponProfile }): Combatant {
  return {
    id,
    kind: "npc",
    name,
    pos,
    disclosure: "full",
    base: {
      maxHp: 30,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      allegiance: "npc",
      maxStructure: 1,
      maxStress: 1,
      weapons: [weapon],
    },
    current: { hp: 30, heat: 0, structure: 1, stress: 1 },
    statuses: [],
  };
}

function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENC, "Landing Zone", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 8 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: littleRedBus() })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcWatcher({ id: RONIN, name: "Ronin", pos: squareCell(10, 0), weapon: SWORD }) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcWatcher({ id: GOLIATH, name: "Goliath", pos: squareCell(10, 5), weapon: DRUM_SHOTGUN }) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: LRB })).state;
  return s;
}

const serverState = (stack: Stack): EncounterState => stack.world.resolveEncounter(ENC).state;

function lrbAt(stack: Stack, cell: Cell): boolean {
  const pos = serverState(stack).combatants[LRB]?.pos;
  return !!pos && "x" in pos && "x" in cell && pos.x === cell.x && pos.y === cell.y;
}

/** A GM command straight into the live room — the fixture transition the round cycle uses. */
async function roomCommand(stack: Stack, command: EncounterCommand): Promise<void> {
  await stack.world.resolveEncounter(ENC).handle("gm", { type: "encounter_command", seq: 1, command });
}

/**
 * Count `encounter_prompt` frames delivered to `page`, keyed by `prompt.who` (the watcher). Attach
 * before navigating so no frame is missed. Only a delivered frame is counted, so this is what the
 * GM's client was actually asked, not what the server intended.
 */
function countPromptFrames(page: Page): Record<string, number> {
  const counts: Record<string, number> = {};
  page.on("websocket", (ws) => {
    ws.on("framereceived", ({ payload }) => {
      const text = typeof payload === "string" ? payload : payload.toString("utf8");
      if (!text.includes('"encounter_prompt"')) return;
      const msg = JSON.parse(text) as { type?: string; prompt?: { who?: string } };
      if (msg.type !== "encounter_prompt" || msg.prompt?.who === undefined) return;
      counts[msg.prompt.who] = (counts[msg.prompt.who] ?? 0) + 1;
    });
  });
  return counts;
}

const snapshot = (counts: Record<string, number>) => ({ ronin: counts[RONIN] ?? 0, goliath: counts[GOLIATH] ?? 0 });

/**
 * A cell's centre in page pixels, once the board's camera has stopped moving (two identical reads).
 * `getCellScreenPos` is canvas-relative and carries the live pan/zoom, so no centring math is
 * reconstructed here (`label-layout.e2e.ts`'s `settledCellViewportPoint`).
 */
async function cellPoint(page: Page, cell: Cell): Promise<{ x: number; y: number }> {
  if (!("x" in cell)) throw new Error("square cell expected");
  const key = `${cell.x},${cell.y}`;
  type Point = { x: number; y: number };
  const seen: { last: Point | null; stable: Point | null } = { last: null, stable: null };
  await waitFor(
    async () => {
      const p = await page.evaluate((k) => window.__combatBoardDebug?.getCellScreenPos(k) ?? null, key);
      if (p && seen.last && p.x === seen.last.x && p.y === seen.last.y) seen.stable = p;
      seen.last = p;
      return seen.stable !== null;
    },
    `a settled screen position for cell ${key}`,
  );
  const canvas = await page.locator(".combat-stage-wrap canvas").first().boundingBox();
  if (!canvas || !seen.stable) throw new Error("no canvas bounding box");
  return { x: canvas.x + seen.stable.x, y: canvas.y + seen.stable.y };
}

/** The real PLAY-mode drag gesture from one cell to another (`request_move`). */
async function drag(page: Page, from: Cell, to: Cell): Promise<void> {
  const a = await cellPoint(page, from);
  const b = await cellPoint(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

/** Wait for the mover's own client to finish walking the token onto `cell` and drop its ghost. */
async function tokenSettledAt(page: Page, cell: Cell, label: string): Promise<void> {
  if (!("x" in cell)) throw new Error("square cell expected");
  const want = { x: cell.x * CELL, y: cell.y * CELL };
  await waitFor(
    async () => {
      const [pos, ghost] = await page.evaluate(
        (id) => [window.__combatBoardDebug?.getTokenPos(id) ?? null, window.__combatBoardDebug?.getGhostPos(id) ?? null] as const,
        LRB,
      );
      return pos !== null && pos.x === want.x && pos.y === want.y && ghost === null;
    },
    label,
    { timeoutMs: 15000 },
  );
}

const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');
const promptText = async (page: Page): Promise<string | undefined> => (await promptModal(page).locator(".pm-prompt").allInnerTexts())[0];

type HoldAnswered = {
  /** Each `PromptModal` text the GM declined, in order. */
  prompts: string[];
  /** The decider line(s) visible on the mover's client while each of those prompts was up. */
  deciders: string[][];
};

/**
 * After a drag, decline every Overwatch prompt the GM gets until the move commits to `to`.
 * Returns what was declined and what the mover's client showed meanwhile.
 *
 * No de-duplication: after each Decline the loop waits for that modal to close or change text
 * before looking again, so a watcher re-asked with the same text is counted twice (and a stuck
 * modal times out), rather than being folded into the previous prompt.
 */
async function declineUntilCommitted(args: { stack: Stack; gm: Page; player: Page; to: Cell; label: string }): Promise<HoldAnswered> {
  const { stack, gm, player, to, label } = args;
  const out: HoldAnswered = { prompts: [], deciders: [] };
  for (let i = 0; i < 6; i++) {
    const seen: { next: "prompt" | "committed" | null } = { next: null };
    await waitFor(
      async () => {
        if (lrbAt(stack, to)) seen.next = "committed";
        else if ((await promptModal(gm).count()) > 0) seen.next = "prompt";
        return seen.next !== null;
      },
      `${label}: an Overwatch prompt on the GM, or the move committing`,
      { timeoutMs: 15000 },
    );
    if (seen.next === "committed") return out;

    await waitFor(async () => (await promptText(gm)) !== undefined, `${label}: the prompt text rendering`);
    const text = (await promptText(gm))!;
    out.prompts.push(text);
    const watcherName = text.split(" may fire Overwatch")[0]!;
    // Mover's client names this decider. On the FIRST prompt of a hold this is the mover's own
    // MoveHoldBanner; see the file header for why later prompts may show TablePausedBanner.
    const deciderLine = player.locator(".combat-reactwait-decider");
    await waitFor(
      async () => (await deciderLine.allInnerTexts()).some((t) => t.includes(`${watcherName} threatens`)),
      `${label}: the mover's banner naming ${watcherName} as the decider`,
    );
    out.deciders.push(await deciderLine.allInnerTexts());
    if (out.prompts.length === 1) {
      const own = await player.locator(".combat-reactwait:not(.combat-tablepaused) .combat-reactwait-decider").allInnerTexts();
      expect(own).toEqual([`${watcherName} threatens your start square`]);
    }

    await promptModal(gm).getByRole("button", { name: "Decline" }).click();
    await waitFor(
      async () => lrbAt(stack, to) || (await promptModal(gm).count()) === 0 || (await promptText(gm)) !== text,
      `${label}: the declined prompt (${watcherName}) clearing`,
    );
  }
  throw new Error(`${label}: more than 6 prompts for one drag`);
}

describe.skipIf(chrome === null)("a declined Overwatch holds for the mover's turn (overwatch-mid-move 4.1)", () => {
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

  test("GM gets one prompt per watcher for the whole turn, declines each; later drags raise none; the next turn asks again", async () => {
    const player = await stack.newPage();
    const gm = await stack.newPage();
    const gmFrames = countPromptFrames(gm);
    await player.setViewportSize({ width: 2400, height: 1100 }); // wide: no panel over the board.
    await gm.setViewportSize({ width: 1440, height: 900 });

    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, { encounterId: ENC, boardDebug: true, settleMs: 0 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENC, boardDebug: true, settleMs: 0 });
    expect(snapshot(gmFrames)).toEqual({ ronin: 0, goliath: 0 });

    // ── Turn 1, drag 1: both watchers are asked once, and both decline. ─────────────────────────
    let from = START;
    await drag(player, from, TURN1_DRAGS[0]!);
    const drag1 = await declineUntilCommitted({ stack, gm, player, to: TURN1_DRAGS[0]!, label: "turn 1 drag 1" });
    expect([...drag1.prompts].sort()).toEqual([GOLIATH_PROMPT, RONIN_PROMPT]);
    expect(snapshot(gmFrames)).toEqual({ ronin: 1, goliath: 1 });
    expect(serverState(stack).activation.moveReactionDeclines).toHaveLength(2);
    await tokenSettledAt(player, TURN1_DRAGS[0]!, "turn 1 drag 1: token walked to its cell");
    from = TURN1_DRAGS[0]!;

    // ── Turn 1, drags 2 and 3: still inside both threats, and nobody is asked. ───────────────────
    for (const [n, to] of [[2, TURN1_DRAGS[1]!], [3, TURN1_DRAGS[2]!]] as const) {
      const before = snapshot(gmFrames);
      await drag(player, from, to);
      const answered = await declineUntilCommitted({ stack, gm, player, to, label: `turn 1 drag ${n}` });
      expect(answered.prompts).toEqual([]);
      expect(snapshot(gmFrames)).toEqual(before);
      await tokenSettledAt(player, to, `turn 1 drag ${n}: token walked to its cell`);
      from = to;
    }
    // The positive witness for the two silent drags: the mover really moved, twice, from cells
    // inside both threats (2 from the Ronin, 3 from the Goliath).
    expect(lrbAt(stack, TURN1_DRAGS[2]!)).toBe(true);
    expect(snapshot(gmFrames)).toEqual({ ronin: 1, goliath: 1 });
    expect(await promptModal(gm).count()).toBe(0);

    // ── Cycle the round. The mover's end_turn clears its declines. ──────────────────────────────
    await roomCommand(stack, { type: "end_turn", actorId: "gm", combatantId: LRB });
    await waitFor(() => serverState(stack).activation.moveReactionDeclines === undefined, "the mover's end_turn clearing its declines");
    for (const npc of [RONIN, GOLIATH]) {
      await roomCommand(stack, { type: "activate_unit", actorId: "gm", combatantId: npc });
      await roomCommand(stack, { type: "end_turn", actorId: "gm", combatantId: npc });
    }
    await roomCommand(stack, { type: "end_round", actorId: "gm" });
    await roomCommand(stack, { type: "activate_unit", actorId: "gm", combatantId: LRB });
    await waitFor(() => {
      const a = serverState(stack).activation;
      return a.round === 2 && a.turn.phase === "acting" && a.turn.actor === LRB;
    }, "round 2 with Little Red Bus acting (server)");
    // The player's client has the new turn before it drags (the drag is predicted locally).
    await waitFor(
      async () => ((await roundReadout(player).textContent()) ?? "").replace(/\s+/g, "") === "ROUND2" && (await tokenState(player, LRB)) === "active",
      "round 2 with Little Red Bus active (player's round header and board)",
    );

    // ── Turn 2: each watcher is asked once again. ───────────────────────────────────────────────
    const beforeTurn2 = snapshot(gmFrames);
    await drag(player, from, TURN2_DRAG);
    const turn2 = await declineUntilCommitted({ stack, gm, player, to: TURN2_DRAG, label: "turn 2 drag 1" });
    expect([...turn2.prompts].sort()).toEqual([GOLIATH_PROMPT, RONIN_PROMPT]);
    expect(snapshot(gmFrames)).toEqual({ ronin: beforeTurn2.ronin + 1, goliath: beforeTurn2.goliath + 1 });
    expect(serverState(stack).activation.moveReactionDeclines).toHaveLength(2);

    // Declining never spent either watcher's Overwatch.
    const uses = serverState(stack).activation.reactionUses;
    expect(uses[RONIN]?.["overwatch"]).toBeUndefined();
    expect(uses[GOLIATH]?.["overwatch"]).toBeUndefined();
  }, 120000);
});
