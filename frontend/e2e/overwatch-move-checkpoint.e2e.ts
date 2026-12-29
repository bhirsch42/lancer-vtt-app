/**
 * Flow — the **Overwatch move-checkpoint offer surface**: the browser-tier proof that a hostile
 * watcher's Overwatch offer genuinely halts a mover's declared move BEFORE it applies (RAW "before
 * they move"), all the way through the real UI. The engine + server tier (the checkpoint gather, the
 * halt-by-re-submission round trip, the interleaving contract) is proven below the browser in
 * `packages/rules/src/encounter/overwatchCheckpoint.test.ts`,
 * `backend/src/haltableMovementCli.integration.test.ts`, and `cli/proofs/overwatch-checkpoint.test.ts`;
 * this flow proves the things only a real browser can:
 *
 *   1. **The watcher's offer prompt renders** — a move-checkpoint prompt (`who = the watcher`,
 *      never the mover) surfaces the generic `PromptModal` with "Take Overwatch"/"Decline" on the
 *      WATCHER's (here, the GM-controlled hostile NPC's) surface, even though a *different* client
 *      (the player) declared the move.
 *   2. **"Take" is a sibling resolution, not an instant answer, AND it auto-targets the mover** —
 *      clicking "Take Overwatch" opens the SAME manual Overwatch chooser (`SkirmishChooser`,
 *      `reaction: true`) a GM already uses today, but the target is fixed by the trigger (the mover),
 *      so the chooser renders an explicit FIRE button pre-locked onto it — the watcher picks a weapon
 *      and fires with NO board-click target pick. The shot resolves a REAL attack against the mover
 *      while it's STILL PARKED at its declared `from` cell, and only then re-submits the recorded
 *      "take" so the held move can re-gather.
 *   3. **The mover's hold + resolution order** — the mover's own client shows `MoveHoldBanner`
 *      ("Mover's move awaits a reaction…") the whole time the shot is in flight, the token visibly
 *      does NOT move until the shot resolves, and only then does the outcome land: a survivable hit
 *      lets the held move re-validate and finally apply (the token moves AFTER the HP drop); a
 *      lethal hit against a no-structure-track mover (`destructionOutcome: "downAndOut"`) instead
 *      lands Down and Out, and the held move honestly REJECTS — the mover dies exactly where it
 *      stood, never displacing (`RejectionToast` + `voluntaryMoveBar`'s wall).
 *   4. **The table-wide notice reaches a genuine BYSTANDER** — a THIRD client, a spectating player
 *      who owns neither the mover nor the watcher, sees `TablePausedBanner` ("Mover's move awaits a
 *      reaction…") the whole time the
 *      move is halted and it clears the moment the checkpoint resolves — the signal neither the
 *      mover's own `MoveHoldBanner` nor the decider's `PromptModal` reaches. The mover's and the
 *      GM's own clients are asserted to NOT show this banner (each already has its own more specific
 *      signal — the suppression contract).
 *
 * THREE real Chrome clients drive the survivable-shot encounter (TWO drive the lethal one — the
 * bystander proof is the survivable flow's job): a **player** (owns the on-foot pilot MOVER — chosen
 * specifically because RAW pilots can't Brace, so the sibling attack never opens a SECOND
 * cross-actor round trip on the mover's own reaction), the **GM** (controls the hostile NPC WATCHER — an NPC has no player controller, so the prompt's
 * watcher+GM-backstop routing collapses onto this one client, same as a solo-GM table), and a
 * **spectator player** (owns nothing in the encounter — the bystander). Determinism rides an
 * injected scripted dice source per encounter: `[19, 6]` → a d20 19 (well clear of the mover's
 * Evasion 10, no crit since <20) then a d6 6 → 6 kinetic damage, no armor.
 *
 * The player page uses a WIDE viewport (2400px) so the fixed top-left panel can't occlude the
 * mover's own token during the drag gesture. SKIPs cleanly on a browserless machine
 * (`resolveChrome() === null`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack, ExtraSlot } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT } from "./harness";
import { loginAsGm, loginAsPlayer, openCombat, unitSheet } from "./steps";

const chrome = resolveChrome();
const CELL = 40;

const MOVER_NAME = "Mover";
const WATCHER_NAME = "Watcher";
const MOVER_FROM = squareCell(5, 5);
const MOVER_TO = squareCell(5, 2); // straight line, distance 3 — well within Speed 4's move budget.
const WATCHER_AT = squareCell(6, 5); // orthogonally adjacent to MOVER_FROM — inside the Rifle's default Threat 1.

/** A second player slot owning nothing in either encounter — the table-wide-notice bystander. */
const SPECTATOR_SLOT = "pilot-3";
const SPECTATOR_NAME = "Spectator";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: SPECTATOR_SLOT, name: SPECTATOR_NAME, role: "player", token: "tok-spectator-e2e" }];

const SURVIVE_ENC = "overwatch-survive";
const DOWNANDOUT_ENC = "overwatch-downandout";

/**
 * An on-foot pilot MOVER, player-controlled (`PLAYER_SLOT`). Deliberately a bare pilot, not a mech:
 * RAW pilots categorically cannot Brace, so the watcher's sibling attack below resolves in exactly
 * ONE round trip, with no second cross-actor prompt on the mover's own reaction.
 * `destructionOutcome: "downAndOut"` mirrors `spawn.ts`'s real `spawnPilot` stamp — the no-structure-track lethal fork the DOWNANDOUT encounter
 * exercises; `hp` is the one knob that varies between the two encounters.
 */
function mover(hp: number): Combatant {
  return {
    id: "mover",
    kind: "pilot",
    name: MOVER_NAME,
    pos: MOVER_FROM,
    controllerSlotId: PLAYER_SLOT,
    base: { maxHp: hp, armor: 0, evasion: 10, edef: 10, speed: 4, size: 0.5, allegiance: "pc", destructionOutcome: "downAndOut" },
    current: { hp },
    statuses: [],
  };
}

/**
 * A hostile NPC WATCHER (GM-controlled — no `controllerSlotId`), armed with a Threat-1-by-default
 * Rifle. **`disclosure: "full"` is load-bearing, not cosmetic:** the RAW default floor
 * (`disclosureOf` undefined → `"class"`) sends the PLAYER's client a `MaskedCombatant` with no
 * `.current` at all, and the retired TURN rail's `ableUnactedOnSide` (`isAble`, reading `c.current.hp`)
 * runs over EVERY un-acted combatant on the PLAYER's own client regardless of who controls it — so
 * it crashes on a masked npc. Full disclosure sidesteps that (it still strips bare `hp` unless
 * `showEnemyHp`, which only clears `.current.hp` to `undefined`, not `.current` itself). The
 * underlying disclosure-surface gap is real but narrow.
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
          range: [{ kind: "range", val: 10 }], // no explicit Threat tag ⇒ defaults to 1 (matches `overwatchCheckpoint.test.ts`'s RIFLE).
        },
      ],
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

/** A 10×10 square encounter: the MOVER activated (so `request_move` is legal) and the hostile WATCHER placed in its threat. */
function seededEncounter(id: string, moverHp: number): EncounterState {
  let s = emptyEncounter(id, "Overwatch Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 10, height: 10 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mover(moverHp) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: watcher() })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "mover" })).state;
  return s;
}

/** Poll a predicate (server-state settling) instead of a fixed sleep — the shared idiom every combat
 *  e2e flow uses. Load-bearing here: the mover's `MoveHoldBanner` clears on ANY authoritative
 *  `encounter_change` (`RemoteEncounterController`'s own doc — "either it's THIS move finally
 *  landing... or something else moved the world along"), and the watcher's OWN attack resolution
 *  broadcasts FIRST, well before the re-submitted "take" answer's move re-gather/re-apply lands —
 *  so the banner detaching is not by itself proof the held move has resolved one way or the other. */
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

/** The screen pixel of a cell on a freshly-centred 10×10 board. */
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

/** The resolution PromptModal, located generically (it knows nothing about Overwatch). */
function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

describe.skipIf(chrome === null)("Overwatch move-checkpoint offer surface (reaction-interrupt-window Phase 3.1 + 3.2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      // Each encounter's room draws [d20=19, d6=6] for its one Overwatch shot → hit, damage 6.
      diceFor: () => scriptedDiceSource([19, 6]),
      encounters: {
        [SURVIVE_ENC]: { snapshot: { state: seededEncounter(SURVIVE_ENC, 10) } }, // 10 HP survives a 6-damage hit.
        [DOWNANDOUT_ENC]: { snapshot: { state: seededEncounter(DOWNANDOUT_ENC, 4) } }, // 4 HP does not.
      },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("watcher takes the offer against a survivable shot: the mover holds at `from` through the resolution, then moves AFTER the HP drop", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: SURVIVE_ENC } }, "gm");

    const player = await stack.newPage();
    const gm = await stack.newPage();
    const spectator = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1100 }); // WIDE: the fixed panel must not occlude the mover's own token mid-drag.
    await gm.setViewportSize({ width: 1440, height: 900 });
    await spectator.setViewportSize({ width: 1440, height: 900 });

    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, SURVIVE_ENC);
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, SURVIVE_ENC);
    await loginAsPlayer(spectator, stack.frontendUrl, SPECTATOR_NAME);
    await openCombat(spectator, stack, SURVIVE_ENC);

    const playerDriver: Driver = { page: player, stack, encounterId: SURVIVE_ENC };
    // No `gmDriver` cell-pixel math is needed: the take shot fires via the auto-targeted FIRE
    // button, never a board click on the mover token.
    const moverHp0 = stack.world.resolveEncounter(SURVIVE_ENC).state.combatants["mover"]!.current.hp;

    // The player declares the move — genuinely starting inside the watcher's threat.
    await dragMoverTo(playerDriver, [MOVER_TO.x, MOVER_TO.y]);

    // 1. The mover's own client shows the MOVE-HOLD banner — the move is parked, unapplied.
    await player.locator(".combat-reactwait").waitFor({ timeout: 15000 });
    expect((await player.locator(".combat-reactwait-reason").innerText()).toLowerCase()).toContain("mover");
    // The board never shows the mover having moved — the server hasn't applied it.
    expect(stack.world.resolveEncounter(SURVIVE_ENC).state.combatants["mover"]!.pos).toEqual(MOVER_FROM);

    // 1b. The TABLE-WIDE notice reaches the genuine BYSTANDER (owns neither the mover
    //     nor the watcher) — the signal neither the mover's own banner nor the decider's modal
    //     provides. Suppressed on the mover's own client (it already has the banner above) and on
    //     the GM's (it's about to hold the live prompt — asserted next).
    await spectator.locator(".combat-tablepaused").waitFor({ timeout: 15000 });
    expect((await spectator.locator(".combat-tablepaused .combat-reactwait-reason").innerText()).toLowerCase()).toContain("mover");
    expect(await player.locator(".combat-tablepaused").count()).toBe(0);

    // 2. The watcher's offer prompt renders on the GM's client — Take Overwatch / Decline.
    await promptModal(gm).waitFor({ timeout: 15000 });
    expect(await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).count()).toBe(1);
    expect(await promptModal(gm).getByRole("button", { name: "Decline" }).count()).toBe(1);
    expect(await gm.locator(".combat-tablepaused").count()).toBe(0);

    // 3. Take it — this arms the SAME manual Overwatch targeting flow a GM uses today, opening the
    //    watcher's own NPC sheet with the inline SkirmishChooser (`⚡ OVERWATCH`).
    await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).click();
    const panel = unitSheet(gm); // the take expands the watcher's unit panel
    const hud = panel.locator(".skirmish-hud");
    await hud.waitFor({ timeout: 15000 });
    expect(await hud.locator(".skirmish-hud-title").innerText()).toContain("OVERWATCH");
    // The take flow preselects the watcher's only weapon that reaches (`overwatch-mid-move` 3.2);
    // clicking it would toggle it back off.
    await hud.locator(".skirmish-hud-wpn.is-sel").waitFor({ timeout: 5000 });

    // 3b. Esc is local (`decisions/0189` point 4): it disarms the take, and the held offer's
    //     Take/Decline window comes back. The server still holds the checkpoint (the mover has not
    //     moved and its hold banner stays), and Esc on the offer itself does nothing: it is a
    //     prompt the table waits on. Then take it again.
    const escBlurred = async () => {
      await gm.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await gm.keyboard.press("Escape");
    };
    await escBlurred();
    await hud.waitFor({ state: "detached", timeout: 8000 });
    await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).waitFor({ timeout: 8000 });
    await escBlurred();
    await gm.waitForTimeout(400);
    expect(await promptModal(gm).count()).toBe(1);
    expect(await player.locator(".combat-reactwait").count()).toBe(1);
    expect(stack.world.resolveEncounter(SURVIVE_ENC).state.combatants["mover"]!.pos).toEqual(MOVER_FROM);
    await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).click();
    await hud.waitFor({ timeout: 15000 });
    await hud.locator(".skirmish-hud-wpn.is-sel").waitFor({ timeout: 5000 });

    // 4. Fire the AUTO-TARGETED shot — the target is fixed by the trigger (the mover), so the
    //    chooser renders an explicit FIRE button pre-locked
    //    onto it and NO board click on the mover token is needed. The mover is still exactly at
    //    MOVER_FROM (never having moved), so the shot lands against the un-moved world, satisfying
    //    RAW's "before they move" verbatim — proven here with zero target-selection gesture.
    const fireBtn = hud.getByRole("button", { name: `fire overwatch at ${MOVER_NAME}` });
    await fireBtn.waitFor({ timeout: 5000 });
    await fireBtn.click();

    // The prompt + skirmish HUD both clear once the shot's ack fires the recorded "take" re-submit
    // (the CombatApp-level ack effect, `startOverwatchTake`'s own doc).
    await promptModal(gm).waitFor({ state: "detached", timeout: 15000 });
    await hud.waitFor({ state: "detached", timeout: 15000 });

    // 5. Server-authoritative outcome: the shot landed BEFORE the move (HP dropped), and the move
    //    THEN applied (survivable — the held move re-validated clean and finally displaced the mover).
    //    Poll rather than read immediately: the take re-submit's OWN move re-apply is a SEPARATE
    //    broadcast from the shot's own resolution (which already cleared the mover's `MoveHoldBanner`
    //    per that banner's "any authoritative change" contract — so the banner detaching is not by
    //    itself proof the move has landed).
    await waitFor(() => {
      const pos = stack.world.resolveEncounter(SURVIVE_ENC).state.combatants["mover"]!.pos;
      return !!pos && "x" in pos && pos.x === MOVER_TO.x && pos.y === MOVER_TO.y;
    }, 15000);
    const after = stack.world.resolveEncounter(SURVIVE_ENC).state;
    expect(after.combatants["mover"]!.current.hp).toBe(moverHp0 - 6);
    expect(after.combatants["mover"]!.pos).toEqual(MOVER_TO);
    expect(after.combatants["mover"]!.statuses.some((s) => s.name === "Down and Out")).toBe(false);
    // The banner is gone on the mover's own client too, by now.
    await player.locator(".combat-reactwait").waitFor({ state: "detached", timeout: 15000 });
    // 1c. The table-wide notice clears for the bystander too — the checkpoint resolved.
    await spectator.locator(".combat-tablepaused").waitFor({ state: "detached", timeout: 15000 });

    await Promise.all([player.close(), gm.close(), spectator.close()]);
  }, 90000);

  test("watcher takes the offer against a LETHAL shot: the mover goes Down and Out where it stood — the held move honestly rejects, never displacing", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: DOWNANDOUT_ENC } }, "gm");

    const player = await stack.newPage();
    const gm = await stack.newPage();
    await player.setViewportSize({ width: 2400, height: 1100 });
    await gm.setViewportSize({ width: 1440, height: 900 });

    await loginAsPlayer(player, stack.frontendUrl, "Pilot One");
    await openCombat(player, stack, DOWNANDOUT_ENC);
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, DOWNANDOUT_ENC);

    const playerDriver: Driver = { page: player, stack, encounterId: DOWNANDOUT_ENC };

    await dragMoverTo(playerDriver, [MOVER_TO.x, MOVER_TO.y]);
    await player.locator(".combat-reactwait").waitFor({ timeout: 15000 });

    await promptModal(gm).waitFor({ timeout: 15000 });
    await promptModal(gm).getByRole("button", { name: "Take Overwatch" }).click();
    const panel = unitSheet(gm); // the take expands the watcher's unit panel
    const hud = panel.locator(".skirmish-hud");
    await hud.waitFor({ timeout: 15000 });
    // The take flow preselects the watcher's only weapon that reaches (`overwatch-mid-move` 3.2);
    // clicking it would toggle it back off.
    await hud.locator(".skirmish-hud-wpn.is-sel").waitFor({ timeout: 5000 });

    // Auto-targeted FIRE — no board click on the mover; the shot resolves straight against the
    // fixed mover, still parked at MOVER_FROM.
    await hud.getByRole("button", { name: `fire overwatch at ${MOVER_NAME}` }).click();

    await promptModal(gm).waitFor({ state: "detached", timeout: 15000 });
    await hud.waitFor({ state: "detached", timeout: 15000 });
    // The mover's own hold banner clears off the shot's OWN resolution broadcast (the first of the
    // two changes — `MoveHoldBanner`'s "any authoritative change" contract), not proof by itself
    // that the held move's re-validation has been re-attempted/rejected yet.
    await player.locator(".combat-reactwait").waitFor({ state: "detached", timeout: 15000 });
    // The held move's re-validation genuinely rejects (Down and Out bars voluntary movement) — the
    // rejection routes to the MOVER (the original `request_move` intent's own actor), not the
    // watcher/GM — surfaced as a real `RejectionToast` on the mover's own client, not a silent drop.
    await player.locator(".combat-rejection-toast").waitFor({ timeout: 15000 });

    const after = stack.world.resolveEncounter(DOWNANDOUT_ENC).state;
    expect(after.combatants["mover"]!.current.hp).toBe(0);
    expect(after.combatants["mover"]!.statuses.some((s) => s.name === "Down and Out")).toBe(true);
    // The mover NEVER displaced — it died exactly where it declared the move from.
    expect(after.combatants["mover"]!.pos).toEqual(MOVER_FROM);

    await Promise.all([player.close(), gm.close()]);
  }, 90000);
});
