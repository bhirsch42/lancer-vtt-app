/**
 * Flow — **the drag-ghost through an Overwatch move-checkpoint hold.** `ghost-drag.e2e.ts` covers the
 * plain-walk path (no interrupt in play), and the server/UI checkpoint round trip itself (prompt
 * routing, cross-actor `who`, GM backstop, the table-wide notice) is covered end to end by
 * `overwatch-move-checkpoint.e2e.ts`. This flow is the one thing neither covers: what the DRAG GHOST
 * specifically does while a real Overwatch hold is in flight. The ghost must persist at the dropped
 * cell through the WHOLE hold — not just the checkpoint window — and clear at exactly the right
 * terminal moment for each outcome:
 *
 *   1. **decline** — held (real token at `from`, ghost at `to`, `MoveHoldBanner` up) → the watcher
 *      declines → the move completes normally → the real token walks `from`→`to` (for the dragger,
 *      same as the plain-walk path) → the ghost clears on arrival.
 *   2. **take, survivable** — held (ghost at `to`) → take → the shot resolves against the mover still
 *      parked at `from` → the held move re-validates clean and applies → the real token walks → the
 *      ghost clears on arrival. A genuinely UNRELATED reconcile (the watcher's own attack-resolution
 *      broadcast, which touches the watcher/feed but not yet the mover's position) fires first and
 *      must NOT tear the ghost down early — the whole-window `noteMoveHeld` wiring is what closes
 *      that race (see `CombatStage.finishTokenDrag`'s doc).
 *   3. **take, lethal** — held (ghost at `to`) → take → the shot downs the mover (Down and Out bars
 *      voluntary movement) → the held move honestly REJECTS → the ghost clears immediately with NO
 *      walk, the real token never having left `from`. RAW never removes the combatant from the
 *      encounter for this kind of outcome, so the terminal shape is reject/no-walk, not a removal.
 *   4. **bystander** — a third client (owns neither mover nor watcher) sees `TablePausedBanner` and
 *      the same authoritative walk survivable-take produces, but NEVER a ghost: the ghost is
 *      strictly client-local to the dragger and never broadcast.
 *
 * Reuses `overwatch-move-checkpoint.e2e.ts`'s seeding/drag/prompt plumbing and `ghost-drag.e2e.ts`'s
 * `__combatBoardDebug` ghost/token read hooks. WIDE viewport (2400px) on every mover-owning client,
 * so the fixed panel can't occlude the token.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack, ExtraSlot } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { loginAsGm, loginAsPlayer, openCombat, unitSheet } from "./steps";

const chrome = resolveChrome();
const CELL = 40;

/**
 * `loginAsPlayer`, retried — this flow reuses the SAME player slot across three sequential tests, and
 * a just-closed prior test's socket can leave the slot briefly showing `disabled` in the login
 * dropdown until the server finishes processing the close. `loginAsPlayer` always starts with its own
 * `page.goto`, so a retry after a failed attempt is a clean re-navigate, not a stuck resume.
 */
async function loginAsPlayerReady(page: Page, frontendUrl: string, slotName?: string): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await loginAsPlayer(page, frontendUrl, slotName);
      return;
    } catch (err) {
      lastErr = err;
      await page.waitForTimeout(500);
    }
  }
  throw lastErr;
}

const MOVER_ID = "mover";
const MOVER_NAME = "Mover";
const WATCHER_NAME = "Watcher";
const MOVER_FROM = squareCell(5, 5);
const MOVER_TO = squareCell(5, 2); // straight line, distance 3 — well within Speed 4's move budget.
const WATCHER_AT = squareCell(6, 5); // orthogonally adjacent to MOVER_FROM — inside the Rifle's default Threat 1.
const ORIGIN_PX = { x: MOVER_FROM.x * CELL, y: MOVER_FROM.y * CELL };
const DEST_PX = { x: MOVER_TO.x * CELL, y: MOVER_TO.y * CELL };

const SPECTATOR_SLOT = "pilot-3";
const SPECTATOR_NAME = "Spectator";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: SPECTATOR_SLOT, name: SPECTATOR_NAME, role: "player", token: "tok-spectator-ghost-e2e" }];

const DECLINE_ENC = "ghost-overwatch-decline";
const SURVIVE_ENC = "ghost-overwatch-survive";
const LETHAL_ENC = "ghost-overwatch-lethal";

/** Mirrors `overwatch-move-checkpoint.e2e.ts`'s `mover` — an on-foot pilot (RAW can't Brace, so the
 *  watcher's sibling attack resolves in exactly one round trip). */
function mover(hp: number): Combatant {
  return {
    id: MOVER_ID,
    kind: "pilot",
    name: MOVER_NAME,
    pos: MOVER_FROM,
    controllerSlotId: PLAYER_SLOT,
    base: { maxHp: hp, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, allegiance: "pc", destructionOutcome: "downAndOut" },
    current: { hp },
    statuses: [],
  };
}

/** Mirrors `overwatch-move-checkpoint.e2e.ts`'s `watcher` — a hostile NPC with a Threat-1 Rifle. */
function watcher(): Combatant {
  return {
    id: "watcher",
    kind: "npc",
    name: WATCHER_NAME,
    pos: WATCHER_AT,
    disclosure: "full",
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      allegiance: "npc",
      maxStructure: 4,
      maxStress: 4,
      weapons: [
        {
          id: "rifle",
          name: "Rifle",
          damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
          ap: false,
          overkill: false,
          reliable: 0,
          range: [{ kind: "range", val: 10 }],
        },
      ],
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

/** A 10×10 square encounter: the MOVER activated and a hostile WATCHER placed in its threat. */
function seededEncounter(id: string, moverHp: number): EncounterState {
  let s = emptyEncounter(id, "Ghost Overwatch Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 10 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mover(moverHp) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: watcher() })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MOVER_ID })).state;
  return s;
}

/** Poll a predicate instead of a fixed sleep — the shared combat-e2e idiom. */
async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

type Driver = { page: Page; stack: Stack; encounterId: string };

/** The screen pixel of a cell on a freshly-centred 10×10 board (`overwatch-move-checkpoint.e2e.ts`'s technique). */
async function cellPixel(d: Driver, cell: [number, number]): Promise<{ x: number; y: number }> {
  const wrap = await d.page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(d.stack.world.resolveEncounter(d.encounterId).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  return { x: wrap.x + view.x + cell[0] * CELL + CELL / 2, y: wrap.y + view.y + cell[1] * CELL + CELL / 2 };
}

/** Drag the MOVER token from its board position to `to` — the real PLAY-mode move gesture. */
async function dragMoverTo(d: Driver, to: [number, number]): Promise<void> {
  const from = await cellPixel(d, [MOVER_FROM.x, MOVER_FROM.y]);
  const dest = await cellPixel(d, to);
  await d.page.mouse.move(from.x, from.y);
  await d.page.mouse.down();
  await d.page.mouse.move(from.x, (from.y + dest.y) / 2, { steps: 4 });
  await d.page.mouse.move(dest.x, dest.y, { steps: 4 });
  await d.page.mouse.up();
}

/** The mover's LIVE rendered container position (`ghost-drag.e2e.ts`'s `__combatBoardDebug` hook). */
async function tokenPos(page: Page): Promise<{ x: number; y: number } | null> {
  return page.evaluate((id) => window.__combatBoardDebug?.getTokenPos(id) ?? null, MOVER_ID);
}

/** The mover's LIVE drag-ghost position, or `null` when none exists right now — client-local only. */
async function ghostPos(page: Page): Promise<{ x: number; y: number } | null> {
  return page.evaluate((id) => window.__combatBoardDebug?.getGhostPos(id) ?? null, MOVER_ID);
}

const promptModal = (page: Page) => page.locator('[role="dialog"][aria-label="resolution prompt"]');

describe.skipIf(chrome === null)("ghost-drag through an Overwatch hold (ghost-drag-movement Phase 2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      diceFor: () => scriptedDiceSource([19, 6]), // d20 19 → hit (Evasion 10); d6 6 → 6 kinetic damage, no armor.
      encounters: {
        [DECLINE_ENC]: { snapshot: { state: seededEncounter(DECLINE_ENC, 10) } },
        [SURVIVE_ENC]: { snapshot: { state: seededEncounter(SURVIVE_ENC, 10) } }, // 10 HP survives a 6-damage hit.
        [LETHAL_ENC]: { snapshot: { state: seededEncounter(LETHAL_ENC, 4) } }, // 4 HP does not.
      },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  // A single-test failure must not cascade into the OTHER sub-tests in this file: each test's own
  // trailing `page.close()` calls only run on a clean pass, so a thrown assertion leaks that test's
  // pages until this hook sweeps them. Leaked pages/sockets starve the shared browser for the REST
  // of the file, producing a "Target page, context or browser has been closed" cascade that buries
  // the real failure. `Stack.closeOpenPages` is the harness's idiom for exactly this.
  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  test("decline: ghost persists through the hold, then the walk plays and the ghost clears on arrival", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: DECLINE_ENC } }, "gm");

    const player = await stack.newPage();
    const gm = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1100 });
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayerReady(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, { encounterId: DECLINE_ENC, boardDebug: true });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: DECLINE_ENC, boardDebug: true });

    const playerDriver: Driver = { page: player, stack, encounterId: DECLINE_ENC };
    expect(await tokenPos(player)).toEqual(ORIGIN_PX);
    expect(await ghostPos(player)).toBeNull();

    await dragMoverTo(playerDriver, [MOVER_TO.x, MOVER_TO.y]);

    // Held: the ghost snapped to the DROP cell, the real token never left `from`, the banner is up.
    await player.locator(".combat-reactwait").waitFor({ timeout: 15000 });
    await waitFor(async () => {
      const g = await ghostPos(player);
      return g !== null && g.x === DEST_PX.x && g.y === DEST_PX.y;
    });
    expect(await tokenPos(player)).toEqual(ORIGIN_PX);
    expect(stack.world.resolveEncounter(DECLINE_ENC).state.combatants[MOVER_ID]!.pos).toEqual(MOVER_FROM);

    // An UNRELATED authoritative broadcast (the GM's own client just connecting/reconciling) must not
    // tear the ghost down early — the whole-window `noteMoveHeld` wiring's whole point.
    await player.waitForTimeout(200);
    expect(await ghostPos(player)).not.toBeNull();

    await promptModal(gm).waitFor({ timeout: 15000 });
    await promptModal(gm).getByRole("button", { name: "Decline" }).click();

    // The hold lifts, the move completes, and the dragger's own real token WALKS to the drop cell
    // (never a teleport) while the ghost keeps holding position until arrival.
    await waitFor(async () => {
      const pos = stack.world.resolveEncounter(DECLINE_ENC).state.combatants[MOVER_ID]!.pos;
      return !!pos && "x" in pos && pos.x === MOVER_TO.x && pos.y === MOVER_TO.y;
    });
    await waitFor(async () => {
      const p = await tokenPos(player);
      return p !== null && p.x === DEST_PX.x && p.y === DEST_PX.y;
    });
    await waitFor(async () => (await ghostPos(player)) === null);
    await player.locator(".combat-reactwait").waitFor({ state: "detached", timeout: 15000 });

    await Promise.all([player.close(), gm.close()]);
  }, 60000);

  test("take (survivable): ghost holds through the reaction shot, then the walk plays and the ghost clears — a bystander never sees a ghost", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: SURVIVE_ENC } }, "gm");

    const player = await stack.newPage();
    const gm = await stack.newPage();
    const spectator = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1100 });
    await gm.setViewportSize({ width: 1440, height: 900 });
    await spectator.setViewportSize({ width: 2400, height: 1100 });
    await loginAsPlayerReady(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, { encounterId: SURVIVE_ENC, boardDebug: true });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: SURVIVE_ENC, boardDebug: true });
    await loginAsPlayerReady(spectator, stack.frontendUrl, SPECTATOR_NAME);
    await openCombat(spectator, stack, { encounterId: SURVIVE_ENC, boardDebug: true });

    const playerDriver: Driver = { page: player, stack, encounterId: SURVIVE_ENC };
    const moverHp0 = stack.world.resolveEncounter(SURVIVE_ENC).state.combatants[MOVER_ID]!.current.hp;

    await dragMoverTo(playerDriver, [MOVER_TO.x, MOVER_TO.y]);

    await player.locator(".combat-reactwait").waitFor({ timeout: 15000 });
    await waitFor(async () => {
      const g = await ghostPos(player);
      return g !== null && g.x === DEST_PX.x && g.y === DEST_PX.y;
    });
    // The bystander sees the table-wide notice, but NEVER a ghost — the ghost is client-local only.
    await spectator.locator(".combat-tablepaused").waitFor({ timeout: 15000 });
    expect(await ghostPos(spectator)).toBeNull();

    await promptModal(gm).waitFor({ timeout: 15000 });
    await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).click();
    const panel = unitSheet(gm); // the take expands the watcher's unit panel
    const hud = panel.locator(".skirmish-hud");
    await hud.waitFor({ timeout: 15000 });
    // The take flow preselects the watcher's only weapon that reaches (`overwatch-mid-move` 3.2);
    // clicking it would toggle it back off.
    await hud.locator(".skirmish-hud-wpn.is-sel").waitFor({ timeout: 5000 });

    // The ghost must still be holding right up to the moment the shot fires — the mover hasn't moved.
    expect(await ghostPos(player)).not.toBeNull();
    expect(await tokenPos(player)).toEqual(ORIGIN_PX);

    const fireBtn = hud.getByRole("button", { name: `fire overwatch at ${MOVER_NAME}` });
    await fireBtn.waitFor({ timeout: 5000 });
    await fireBtn.click();

    await promptModal(gm).waitFor({ state: "detached", timeout: 15000 });
    await hud.waitFor({ state: "detached", timeout: 15000 });

    // The shot's OWN resolution broadcasts first (an authoritative change that does NOT touch the
    // mover's position) — the genuinely unrelated reconcile the `noteMoveHeld` window guards
    // against: the ghost must still be up right after it, before the move re-applies.
    await waitFor(() => stack.world.resolveEncounter(SURVIVE_ENC).state.combatants[MOVER_ID]!.current.hp < moverHp0);
    expect(await ghostPos(player)).not.toBeNull();
    expect(await tokenPos(player)).toEqual(ORIGIN_PX); // still hasn't walked — the move itself is next

    // The held move re-validates clean and applies — the real token walks, then the ghost clears.
    await waitFor(() => {
      const pos = stack.world.resolveEncounter(SURVIVE_ENC).state.combatants[MOVER_ID]!.pos;
      return !!pos && "x" in pos && pos.x === MOVER_TO.x && pos.y === MOVER_TO.y;
    });
    await waitFor(async () => {
      const p = await tokenPos(player);
      return p !== null && p.x === DEST_PX.x && p.y === DEST_PX.y;
    });
    await waitFor(async () => (await ghostPos(player)) === null);
    const after = stack.world.resolveEncounter(SURVIVE_ENC).state;
    expect(after.combatants[MOVER_ID]!.current.hp).toBe(moverHp0 - 6);
    expect(after.combatants[MOVER_ID]!.pos).toEqual(MOVER_TO);

    // The bystander sees the SAME authoritative destination server-side (the general bystander-walk
    // proof itself is `token-slide-parity.e2e.ts`'s job, not this flow's — a backgrounded/unfocused
    // spectator tab can throttle its own Pixi ticker, so this checks the reconciled server state and
    // the DOM banner rather than polling the spectator's own live container pixel-for-pixel) — and,
    // the actual point of this assertion, NEVER a ghost.
    expect(stack.world.resolveEncounter(SURVIVE_ENC).state.combatants[MOVER_ID]!.pos).toEqual(MOVER_TO);
    expect(await ghostPos(spectator)).toBeNull();
    await spectator.locator(".combat-tablepaused").waitFor({ state: "detached", timeout: 15000 });

    await Promise.all([player.close(), gm.close(), spectator.close()]);
  }, 90000);

  test("take (lethal): the ghost clears immediately with no walk — the mover never leaves `from`", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: LETHAL_ENC } }, "gm");

    const player = await stack.newPage();
    const gm = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1100 });
    await gm.setViewportSize({ width: 1440, height: 900 });
    await loginAsPlayerReady(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, { encounterId: LETHAL_ENC, boardDebug: true });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: LETHAL_ENC, boardDebug: true });

    const playerDriver: Driver = { page: player, stack, encounterId: LETHAL_ENC };

    await dragMoverTo(playerDriver, [MOVER_TO.x, MOVER_TO.y]);
    await player.locator(".combat-reactwait").waitFor({ timeout: 15000 });
    await waitFor(async () => {
      const g = await ghostPos(player);
      return g !== null && g.x === DEST_PX.x && g.y === DEST_PX.y;
    });

    await promptModal(gm).waitFor({ timeout: 15000 });
    await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).click();
    const panel = unitSheet(gm); // the take expands the watcher's unit panel
    const hud = panel.locator(".skirmish-hud");
    await hud.waitFor({ timeout: 15000 });
    // The take flow preselects the watcher's only weapon that reaches (`overwatch-mid-move` 3.2);
    // clicking it would toggle it back off.
    await hud.locator(".skirmish-hud-wpn.is-sel").waitFor({ timeout: 5000 });
    await hud.getByRole("button", { name: `fire overwatch at ${MOVER_NAME}` }).click();

    await promptModal(gm).waitFor({ state: "detached", timeout: 15000 });
    await hud.waitFor({ state: "detached", timeout: 15000 });
    // The held move's re-validation genuinely REJECTS (Down and Out bars voluntary movement) — no
    // diff is ever produced for the mover, so nothing would ever naturally queue a beat to drain: this
    // is the strand guard's job (`CombatStage`'s `moveRejectionSeq` effect calling `noteMoveHeld(id,
    // false)` directly). The ghost must clear WITHOUT the token ever walking.
    await player.locator(".combat-rejection-toast").waitFor({ timeout: 15000 });
    await waitFor(async () => (await ghostPos(player)) === null);
    expect(await tokenPos(player)).toEqual(ORIGIN_PX); // never walked

    const after = stack.world.resolveEncounter(LETHAL_ENC).state;
    expect(after.combatants[MOVER_ID]!.statuses.some((s) => s.name === "Down and Out")).toBe(true);
    expect(after.combatants[MOVER_ID]!.pos).toEqual(MOVER_FROM); // never displaced

    await Promise.all([player.close(), gm.close()]);
  }, 60000);
});
