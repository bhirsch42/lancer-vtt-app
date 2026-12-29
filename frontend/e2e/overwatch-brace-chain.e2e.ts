/**
 * Flow — the **Overwatch move-checkpoint × Brace nested chain.** Same shape as
 * `overwatch-move-checkpoint.e2e.ts` with ONE decisive change: the MOVER is a **mech** (`kind:
 * "mech"`, with structure/stress/heat tracks), player-controlled, instead of a bare pilot. That
 * single change is the whole point — a pilot categorically cannot Brace (RAW), which is why the
 * sibling flow's attack never opens a SECOND cross-actor round trip. A mech target CAN Brace
 * (`reactionRegistry.ts`), so the watcher's sibling Overwatch shot opens a SECOND cross-actor
 * prompt — the mover's own Brace decision — while the GM still holds the FIRST prompt (the
 * move-checkpoint offer) unanswered.
 *
 * **The trap this guards:** both prompts land on the GM's own socket (decider + AFK backstop). If
 * the client holds prompts in a single mutable slot with no id-keying, the second prompt silently
 * destroys the first, the recorded "take" is never re-submitted, and the parked move is lost
 * forever — with the table-wide pause notice stuck up on every client, since
 * `encounter_move_paused_event`'s clear only fires when a gather completes.
 *
 * Assertion order, each with a positive witness before the absence checks that follow it:
 *
 *   (a) the move-checkpoint prompt renders on the GM (the watcher's decider);
 *   (b) the GM takes the offer and fires the sibling Overwatch shot (auto-targeted at the mover);
 *   (c) **the PLAYER's Brace prompt renders** — the positive witness that the chain genuinely nested
 *       (a mech mover CAN Brace, unlike the sibling flow's pilot). Without this witness, the later
 *       assertions would be true for the wrong reason (e.g. a shot that silently never fired);
 *   (d) the player answers Brace;
 *   (e) the shot's HP drop lands (Resistance halves the scripted 6 kinetic damage to 3);
 *   (f) the mover's server-side `pos` actually changed — the held checkpoint re-gathers and applies;
 *   (g) `TablePausedBanner` is gone on a spectator client.
 *
 * THREE real Chrome clients: a **player** (owns the mech MOVER), the **GM** (controls the hostile
 * NPC WATCHER, and is ALSO the AFK backstop for the mover's own Brace decision — the collision that
 * can clobber the held prompt), and a **spectator player** (owns neither combatant — the
 * table-wide-notice bystander). Determinism rides an injected scripted dice source: `[19, 6]` → a
 * d20 19 (clear of the mover's Evasion 10, no crit) then a d6 6 → 6 kinetic damage, no armor —
 * Resistance (if Braced) halves it to 3.
 *
 * The player page uses a WIDE viewport (2400px) so the fixed top-left panel can't occlude the
 * mover's own token during the drag gesture.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack, ExtraSlot } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { loginAsGm, loginAsPlayer, openCombat, openMapSetup, roundReadout, unitSheet, setBoardMode } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const CELL = 40;
const SHOT_DIR = shotDir();
/** The chain-legibility moment: the GM's ReactionWaitBanner + the player's Brace prompt, captured side by side. */
const CHAIN_LEGIBILITY_GM_SHOT = process.env.CHAIN_LEGIBILITY_GM_SHOT ?? `${SHOT_DIR}/overwatch-brace-chain-legibility-gm.png`;
const CHAIN_LEGIBILITY_PLAYER_SHOT = process.env.CHAIN_LEGIBILITY_PLAYER_SHOT ?? `${SHOT_DIR}/overwatch-brace-chain-legibility-player.png`;

const MOVER_NAME = "Mover";
const WATCHER_NAME = "Watcher";
const MOVER_FROM = squareCell(5, 5);
const MOVER_TO = squareCell(5, 2); // straight line, distance 3 — well within Speed 4's move budget.
const WATCHER_AT = squareCell(6, 5); // orthogonally adjacent to MOVER_FROM — inside the Rifle's default Threat 1.

/** A second player slot owning nothing in the encounter — the table-wide-notice bystander. */
const SPECTATOR_SLOT = "pilot-3";
const SPECTATOR_NAME = "Spectator";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: SPECTATOR_SLOT, name: SPECTATOR_NAME, role: "player", token: "tok-spectator-brace-chain-e2e" }];

const CHAIN_ENC = "overwatch-brace-chain";
/** A second, independently-seeded encounter for the undo-mid-hold test — a fresh room so its own GM
 *  undo stack starts empty, never inheriting the first test's committed commands. */
const CHAIN_UNDO_ENC = "overwatch-brace-chain-undo";

/**
 * A player-controlled MECH mover — the ONE decisive change from `overwatch-move-checkpoint.e2e.ts`'s
 * bare pilot. `kind: "mech"` plus structure/stress/heat tracks is what makes the mover
 * Brace-eligible (`reactionRegistry.ts` offers Brace only to a mech target), which is what opens the
 * SECOND cross-actor prompt this flow exists to nest. Evasion 10 keeps the scripted d20=19 a clean
 * hit with room to spare.
 */
function mover(): Combatant {
  return {
    id: "mover",
    kind: "mech",
    name: MOVER_NAME,
    pos: MOVER_FROM,
    controllerSlotId: PLAYER_SLOT,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 10,
      edef: 10,
      speed: 4,
      size: 1,
      allegiance: "pc",
      maxStructure: 4,
      maxStress: 4,
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

/**
 * A hostile NPC WATCHER (GM-controlled — no `controllerSlotId`), armed with a Threat-1-by-default
 * Rifle. `disclosure: "full"` is deliberate: it sidestepped the retired TURN rail's masked-NPC crash on the
 * player's own client, a narrow gap in the disclosure surface unrelated to what this flow proves.
 */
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
          range: [{ kind: "range", val: 10 }], // no explicit Threat tag ⇒ defaults to 1.
        },
      ],
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

/** A 10×10 square encounter: the MOVER activated (so `request_move` is legal) and the hostile WATCHER placed in its threat. */
function seededEncounter(id: string): EncounterState {
  let s = emptyEncounter(id, "Overwatch Brace Chain Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 10 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mover() })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: watcher() })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "mover" })).state;
  return s;
}

/** Poll a predicate (server-state settling) instead of a fixed sleep — the shared idiom every combat
 *  e2e flow uses. */
async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await pred()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** A page bound to one client driving one encounter on `stack` — the context the canvas helpers thread. */
type Driver = { page: Page; stack: Stack; encounterId: string };

/** The screen pixel of a cell on a freshly-centred 10×10 board (mirrors the sibling flow's `cellPixel`). */
async function cellPixel(d: Driver, cell: [number, number]): Promise<{ x: number; y: number }> {
  const wrap = await d.page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(d.stack.world.resolveEncounter(d.encounterId).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  return { x: wrap.x + view.x + cell[0] * CELL + CELL / 2, y: wrap.y + view.y + cell[1] * CELL + CELL / 2 };
}

/** Drag the MOVER token from its board position to `to` — the real PLAY-mode move gesture (`request_move`). */
async function dragMoverTo(d: Driver, to: [number, number]): Promise<void> {
  const from = await cellPixel(d, [MOVER_FROM.x, MOVER_FROM.y]);
  const dest = await cellPixel(d, to);
  await d.page.mouse.move(from.x, from.y);
  await d.page.mouse.down();
  await d.page.mouse.move(from.x, (from.y + dest.y) / 2, { steps: 4 });
  await d.page.mouse.move(dest.x, dest.y, { steps: 4 });
  await d.page.mouse.up();
}

/** The resolution PromptModal, located generically (it knows nothing about Overwatch or Brace). */
function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

/** The server's authoritative effective grid width for a seeded encounter (mirrors `combat-windows.e2e.ts`'s own helper, parametrized on encounter id since this file drives two rooms). */
function gridWidth(stack: Stack, encounterId: string): number {
  return gridExtent(stack.world.resolveEncounter(encounterId).state).width;
}

describe.skipIf(chrome === null)("Overwatch move-checkpoint × Brace nested chain (overwatch-brace-interaction-audit Phase 1 — RED, no fix yet)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      // The room draws [d20=19, d6=6] for the one Overwatch shot → hit, damage 6.
      diceFor: () => scriptedDiceSource([19, 6]),
      encounters: {
        [CHAIN_ENC]: { snapshot: { state: seededEncounter(CHAIN_ENC) } },
        [CHAIN_UNDO_ENC]: { snapshot: { state: seededEncounter(CHAIN_UNDO_ENC) } },
      },
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: CHAIN_ENC } }, "gm");
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("a mech mover's checkpoint chains into its own Brace prompt on the same GM socket — the checkpoint prompt is lost and the move never lands (f, g expected RED)", async () => {
    const player = await stack.newPage();
    const gm = await stack.newPage();
    const spectator = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1100 }); // WIDE: the fixed panel must not occlude the mover's own token mid-drag.
    await gm.setViewportSize({ width: 1440, height: 900 });
    await spectator.setViewportSize({ width: 1440, height: 900 });

    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, CHAIN_ENC);
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, CHAIN_ENC);
    await loginAsPlayer(spectator, stack.frontendUrl, SPECTATOR_NAME);
    await openCombat(spectator, stack, CHAIN_ENC);

    const playerDriver: Driver = { page: player, stack, encounterId: CHAIN_ENC };
    const moverHp0 = stack.world.resolveEncounter(CHAIN_ENC).state.combatants["mover"]!.current.hp;

    // The player declares the move — genuinely starting inside the watcher's threat.
    await dragMoverTo(playerDriver, [MOVER_TO.x, MOVER_TO.y]);

    // The mover's own client shows the MOVE-HOLD banner and the board never shows it having moved —
    // the checkpoint gather halted the move server-side before it applied.
    await player.locator(".combat-reactwait").waitFor({ timeout: 15000 });
    expect(stack.world.resolveEncounter(CHAIN_ENC).state.combatants["mover"]!.pos).toEqual(MOVER_FROM);

    // The spectator (a genuine bystander, owns neither combatant) sees the table-wide pause notice
    // — the positive witness that establishes the window (g)'s later absence check means something.
    await spectator.locator(".combat-tablepaused").waitFor({ timeout: 15000 });

    // (a) The watcher's move-checkpoint offer prompt renders on the GM's client.
    await promptModal(gm).waitFor({ timeout: 15000 });
    expect(await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).count()).toBe(1);

    // (b) Take it — arms the watcher's Overwatch Skirmish, auto-targeted at the mover — and fire.
    await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).click();
    const panel = unitSheet(gm); // the take expands the watcher's unit panel
    const hud = panel.locator(".skirmish-hud");
    await hud.waitFor({ timeout: 15000 });
    // The take flow preselects the watcher's only weapon that reaches (`overwatch-mid-move` 3.2);
    // clicking it would toggle it back off.
    await hud.locator(".skirmish-hud-wpn.is-sel").waitFor({ timeout: 5000 });
    const fireBtn = hud.getByRole("button", { name: `fire overwatch at ${MOVER_NAME}` });
    await fireBtn.waitFor({ timeout: 5000 });
    await fireBtn.click();

    // (c) THE POSITIVE WITNESS the whole flow turns on: unlike the sibling flow's pilot mover, this
    // mech mover CAN Brace — its own Brace prompt renders on the PLAYER's client, proving the chain
    // genuinely nested a SECOND cross-actor decision on top of the still-unanswered checkpoint. Without
    // this witness, a later "the move never landed" reading would be indistinguishable from the shot
    // simply never having fired at all.
    await promptModal(player).waitFor({ timeout: 15000 });
    expect(await promptModal(player).getByRole("button", { name: "Brace" }).count()).toBe(1);

    // (c.1) Chain legibility (`resolutionWait.ts` case (d)): while the sibling Brace decision is
    // held on the PLAYER, the GM — who controls the sibling shot's SOURCE (the watcher) but is only
    // a BACKSTOP recipient of the still-unanswered move-checkpoint and is NOT this decision's
    // decider — must see a truthful `ReactionWaitBanner` naming the real decider (the mover), not a
    // frozen board.
    await gm.locator(".combat-reactwait").waitFor({ timeout: 15000 });
    expect((await gm.locator(".combat-reactwait-reason").innerText()).toLowerCase()).toContain(MOVER_NAME.toLowerCase());

    // The chain-legibility screenshot pair: the GM's truthful waiting banner and the player's
    // still-open Brace prompt, captured at the exact moment both surfaces are showing the nested
    // decision honestly.
    await gm.screenshot({ path: CHAIN_LEGIBILITY_GM_SHOT, fullPage: false });
    await player.screenshot({ path: CHAIN_LEGIBILITY_PLAYER_SHOT, fullPage: false });

    // (d) The player answers Brace.
    await promptModal(player).getByRole("button", { name: "Brace" }).click();
    await promptModal(player).waitFor({ state: "detached", timeout: 15000 });

    // (e) The shot's HP drop lands — Resistance halves the scripted 6 kinetic damage to 3.
    await waitFor(() => stack.world.resolveEncounter(CHAIN_ENC).state.combatants["mover"]!.current.hp === moverHp0 - 3, 15000);
    const braced = stack.world.resolveEncounter(CHAIN_ENC).state;
    expect(braced.combatants["mover"]!.current.hp).toBe(moverHp0 - 3);
    expect(braced.combatants["mover"]!.statuses.some((s) => s.name === "Braced")).toBe(true);

    // (f) The mover's server-side `pos` displaces once the sibling Brace round-trip resolves: the
    // held checkpoint re-gathers and applies, exactly like the sibling flow's survivable-shot case.
    // This is the assertion the prompt-clobber breaks — if the Brace prompt landing on the GM's own
    // socket overwrites the single `prompt_` slot holding the checkpoint prompt
    // (`remoteEncounterController.ts`), `CombatApp.tsx`'s re-submit guard never fires, the recorded
    // "take" is lost, and the move stays parked at `MOVER_FROM` forever.
    await waitFor(() => {
      const pos = stack.world.resolveEncounter(CHAIN_ENC).state.combatants["mover"]!.pos;
      return !!pos && "x" in pos && pos.x === MOVER_TO.x && pos.y === MOVER_TO.y;
    }, 15000);
    expect(stack.world.resolveEncounter(CHAIN_ENC).state.combatants["mover"]!.pos).toEqual(MOVER_TO);

    // (g) The table-wide pause notice clears for the bystander once the checkpoint resolves. If the
    // move never resolves one way or the other, `encounter_move_paused_event`'s clear is never sent
    // (it only fires when a gather completes) and every client keeps showing "Mover's move awaits a
    // reaction…" forever.
    await spectator.locator(".combat-tablepaused").waitFor({ state: "detached", timeout: 15000 });

    await Promise.all([player.close(), gm.close(), spectator.close()]);
  }, 90000);

  /**
   * An undo landing while a checkpoint prompt is held must still leave a clickable, re-submittable
   * state on every client. The path is correct by recomputation — the held checkpoint prompt lives
   * in server-side `game_decision` state keyed by `promptId`, and a GM undo pops the GM's OWN
   * per-connection command history, so an unrelated command's undo has nothing to do with the
   * separately-tracked held decision. Only the browser tier can check it, because "is it still
   * clickable" is a DOM fact, not a server-state fact.
   *
   * Runs on its OWN freshly-seeded room (`CHAIN_UNDO_ENC`) rather than reusing `CHAIN_ENC`: an empty
   * GM undo stack is the precondition for the setup step below to mean anything, and reusing the
   * first test's room would let its committed commands leak in.
   */
  test("an undo landing while a checkpoint prompt is held still leaves the prompt clickable, and the full chain re-submits on every client (pin #10)", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: CHAIN_UNDO_ENC } }, "gm");

    const player = await stack.newPage();
    const gm = await stack.newPage();
    const spectator = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1100 }); // WIDE: the fixed panel must not occlude the mover's own token mid-drag.
    await gm.setViewportSize({ width: 1440, height: 900 });
    await spectator.setViewportSize({ width: 1440, height: 900 });

    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, CHAIN_UNDO_ENC);
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, CHAIN_UNDO_ENC);
    await loginAsPlayer(spectator, stack.frontendUrl, SPECTATOR_NAME);
    await openCombat(spectator, stack, CHAIN_UNDO_ENC);

    const playerDriver: Driver = { page: player, stack, encounterId: CHAIN_UNDO_ENC };
    const moverHp0 = stack.world.resolveEncounter(CHAIN_UNDO_ENC).state.combatants["mover"]!.current.hp;

    // ── Setup: the GM commits ONE benign, undoable command of its own BEFORE the move — a
    // resize_grid width bump via Map setup, the same gesture
    // `combat-windows.e2e.ts`'s undo test uses. This is what makes `undoState.canUndo` true on the
    // GM's connection once the checkpoint prompt is later held: the halted move itself commits
    // NOTHING to the undo stack (an unanswered offer leaves `undoState` byte-identical), so without
    // a prior command the undo below would be a no-op by construction rather than a proof.
    await setBoardMode(gm, "edit");
    await openMapSetup(gm);
    const w0 = gridWidth(stack, CHAIN_UNDO_ENC);
    await gm.getByRole("button", { name: "increase W" }).click();
    await waitFor(() => gridWidth(stack, CHAIN_UNDO_ENC) === w0 + 1);
    const w1 = gridWidth(stack, CHAIN_UNDO_ENC);
    expect(w1).toBe(w0 + 1); // positive witness: the benign command actually landed server-side

    // Back to PLAY before the move — matches how a GM would actually be watching the board when
    // a move triggers Overwatch (and is what the checkpoint prompt opens into below).
    await setBoardMode(gm, "play");
    await roundReadout(gm).waitFor({ timeout: 10000 });

    // ── Reach the held-checkpoint state — same as the first test's steps up to (a).
    await dragMoverTo(playerDriver, [MOVER_TO.x, MOVER_TO.y]);
    await player.locator(".combat-reactwait").waitFor({ timeout: 15000 });
    expect(stack.world.resolveEncounter(CHAIN_UNDO_ENC).state.combatants["mover"]!.pos).toEqual(MOVER_FROM);
    await spectator.locator(".combat-tablepaused").waitFor({ timeout: 15000 });

    await promptModal(gm).waitFor({ timeout: 15000 });
    expect(await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).count()).toBe(1);

    // ── The action under test: land the undo on the GM client WHILE the checkpoint prompt is still
    // held, via the tool rail's Undo button. The button rather than `Ctrl/Cmd+Z` because with the
    // resolution-prompt window open, the blur-click a keyboard shortcut needs can land on the
    // floating window instead of true page background.
    expect(await gm.getByRole("button", { name: /Undo/ }).isDisabled()).toBe(false);
    await gm.getByRole("button", { name: /Undo/ }).click();
    // The positive witness the undo actually landed MID-HOLD: the benign resize reverts.
    await waitFor(() => gridWidth(stack, CHAIN_UNDO_ENC) === w0);

    // (i) The checkpoint prompt is STILL rendered and its Take control still clickable on the GM —
    // undoing an unrelated command did not clobber the held prompt.
    expect(await promptModal(gm).count()).toBe(1);
    expect(await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).isEnabled()).toBe(true);

    // (ii) Clicking Take actually works — the full chain tail completes after the undo landed
    // mid-hold. "Re-submittable" means the whole sequence below, not just the click registering,
    // mirroring the first test's (b)-(f).
    await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).click();
    const panel = unitSheet(gm); // the take expands the watcher's unit panel
    const hud = panel.locator(".skirmish-hud");
    await hud.waitFor({ timeout: 15000 });
    // The take flow preselects the watcher's only weapon that reaches (`overwatch-mid-move` 3.2);
    // clicking it would toggle it back off.
    await hud.locator(".skirmish-hud-wpn.is-sel").waitFor({ timeout: 5000 });
    const fireBtn = hud.getByRole("button", { name: `fire overwatch at ${MOVER_NAME}` });
    await fireBtn.waitFor({ timeout: 5000 });
    await fireBtn.click();

    await promptModal(player).waitFor({ timeout: 15000 });
    expect(await promptModal(player).getByRole("button", { name: "Brace" }).count()).toBe(1);
    await promptModal(player).getByRole("button", { name: "Brace" }).click();
    await promptModal(player).waitFor({ state: "detached", timeout: 15000 });

    await waitFor(() => stack.world.resolveEncounter(CHAIN_UNDO_ENC).state.combatants["mover"]!.current.hp === moverHp0 - 3, 15000);
    const braced = stack.world.resolveEncounter(CHAIN_UNDO_ENC).state;
    expect(braced.combatants["mover"]!.current.hp).toBe(moverHp0 - 3);
    expect(braced.combatants["mover"]!.statuses.some((s) => s.name === "Braced")).toBe(true);

    // The mover's server-side `pos` displaces — the full chain tail (the held move re-gathers and
    // applies) completed even though the undo landed mid-hold.
    await waitFor(() => {
      const pos = stack.world.resolveEncounter(CHAIN_UNDO_ENC).state.combatants["mover"]!.pos;
      return !!pos && "x" in pos && pos.x === MOVER_TO.x && pos.y === MOVER_TO.y;
    }, 15000);
    expect(stack.world.resolveEncounter(CHAIN_UNDO_ENC).state.combatants["mover"]!.pos).toEqual(MOVER_TO);

    // (iii) The spectator's TablePausedBanner clears too — the table-wide pause notice resolves
    // normally once the checkpoint finally resolves, undo notwithstanding.
    await spectator.locator(".combat-tablepaused").waitFor({ state: "detached", timeout: 15000 });

    await Promise.all([player.close(), gm.close(), spectator.close()]);
  }, 90000);
});
