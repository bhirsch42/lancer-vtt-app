/**
 * Flow — the **Brace cross-actor reaction surface**: the browser-tier proof of the *frontend wiring*
 * of the defender's damage-interception reaction. The engine + server tier (resolver,
 * `spend_reaction`, cross-actor routing, stateless attribution, auto-dismiss broadcast) is proven
 * below the browser in `backend/src/promptRoundtrip.integration.test.ts` + `cli/proofs/brace.test.ts`;
 * this flow proves the things only a real browser can:
 *
 *   1. **Cross-actor PromptModal render, DEFENDER ONLY** — a Brace prompt (`who = the defender`,
 *      never the attacker) renders the generic `PromptModal` with Brace / Decline on the DEFENDER's
 *      surface. The GM gets NO floating window; it sees the same decision as a COMMS card (embedded
 *      in CombatApp), with active buttons per the ownership gate.
 *   2. **Stale-surface auto-dismiss** — when the defender answers, the attacker's waiting banner AND
 *      the GM's still-pinned COMMS card clear off the resolution broadcast (nothing lingers over a
 *      resolved hit).
 *   3. **Attacker waiting-state** — the attacker (who is NOT routed the prompt) shows a transient
 *      "waiting for {defender}" banner instead of a frozen board, and it clears when the hit resolves.
 *   4. **The GM resolves FROM THE CARD** — the third test below: a GM bystander clicking its COMMS
 *      card's option actually resolves the reaction. The load-bearing detail is that the GM's socket
 *      must still RECEIVE the wire `encounter_prompt` (decider slot + every GM slot) even though its
 *      floating window is client-side suppressed — starve `RemoteEncounterController.prompt_` and
 *      `answerPrompt` silently no-ops, so the card's button does nothing and the card never detaches.
 *
 * THREE real Chrome clients drive ONE encounter: an **attacker** player (owns the armed mech, fires
 * via the canvas + sees the banner), a **defender** player (owns the target mech, sees + answers the
 * modal), and the **GM** (sees the COMMS card, no window). Determinism rides an injected scripted dice
 * source (`diceFor`): each attack draws `[15, 6]` → a d20 15 (hit vs evasion 8, < 20 so no crit) then
 * a d6 6 → Brace's Resistance halves 6 → 3; Decline lands the full 6.
 *
 * The attacker arms its Skirmish from its docked token command menu (`menuAction`: Attack →
 * Skirmish → the Assault Rifle, which arms at once) and clicks the defender token. The attacker page
 * uses a WIDE viewport (2400px) so the menu docked at the canvas's top-left can't occlude the
 * defender token. On-canvas token clicks are OS-level mouse events at the token's computed screen
 * pixel, exactly as `skirmish-hud.e2e.ts` drives them.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack, ExtraSlot } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { loginAsGm, loginAsPlayer, menuAction, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();

const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";
const CELL = 40;

/** The slots: GM + the default player (pilot-1, "Pilot One") as DEFENDER + a 2nd player (pilot-2) as ATTACKER. */
const DEFENDER_SLOT = "pilot-1"; // the harness default player slot, named "Pilot One"
const ATTACKER_SLOT = "pilot-2";
const ATTACKER_SLOT_NAME = "Pilot Two";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: ATTACKER_SLOT, name: ATTACKER_SLOT_NAME, role: "player", token: "tok-attacker-e2e" }];

const BRACE_ENC = "brace-arena";
const DECLINE_ENC = "decline-arena";
const GM_RESOLVE_ENC = "gm-resolve-arena";

/** A level-2 Everest pilot owned by `owner` (⇒ the deployed mech's controllerSlotId), armed per `mounts`. */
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
 * A 12×12 square encounter: an ARMED attacker mech ("Attacker", owned by pilot-2) at (4,4), an
 * unarmed defender mech ("Defender", owned by pilot-1) adjacent at (5,4), with the attacker ACTIVATED
 * (`turn.phase === "acting"`) so the built-in reaction registry is live for the incoming hit.
 */
function seededEncounter(id: string): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, "Brace Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const atk = deployMech({ actorId: "gm", pilot: everestPilot(ATTACKER_SLOT, "Attacker", [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }]), mechIdx: 0, compendium, combatantId: "atk" });
  if (!atk.ok) throw new Error(atk.error);
  s = unwrap(applyEncounter(s, atk.value)).state;
  const def = deployMech({ actorId: "gm", pilot: everestPilot(DEFENDER_SLOT, "Defender", []), mechIdx: 0, compendium, combatantId: "def" });
  if (!def.ok) throw new Error(def.error);
  s = unwrap(applyEncounter(s, def.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "def", to: { grid: "square", x: 5, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** A page bound to one client driving one encounter on `stack` — the context the canvas helpers thread. */
type Driver = { page: Page; stack: Stack; encounterId: string };

/** The screen pixel of a combatant's token cell on a freshly-centred 12×12 board. */
async function tokenPixel(d: Driver, cell: [number, number]): Promise<{ x: number; y: number }> {
  const wrap = await d.page.locator(".combat-stage-wrap").boundingBox();
  if (!wrap) throw new Error("combat-stage-wrap not found");
  const ext = gridExtent(d.stack.world.resolveEncounter(d.encounterId).state);
  const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
  return { x: wrap.x + view.x + cell[0] * CELL + CELL / 2, y: wrap.y + view.y + cell[1] * CELL + CELL / 2 };
}

/**
 * Arm the attacker's Skirmish from its command menu (Attack → Skirmish → the weapon, which arms at
 * once: targeting mode), then click the defender token to fire (the real attack gesture). No sheet
 * window is opened: a sheet opens in the free lane beside the menu (`windowLane.ts`) and covers the board there.
 */
async function fireSkirmishAt(d: Driver, opts: { attackerId: string; weapon: string; defCell: [number, number] }): Promise<void> {
  await menuAction(d.page, opts.attackerId, ["Attack", "Skirmish", opts.weapon]);
  await targetingBanner(d.page).waitFor({ timeout: 8000 });
  // Click the defender token on the canvas → fire (handleSelect → fireAt → request_attack).
  const defPx = await tokenPixel(d, opts.defCell);
  await d.page.mouse.click(defPx.x, defPx.y);
}

/** The defender's resolution PromptModal, located generically (it knows nothing about Brace). */
function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

/** The COMMS decision card (over `/ws/game`), embedded in CombatApp. */
function decisionCard(page: Page) {
  return page.locator('[role="dialog"][aria-label="live decision"]');
}

describe.skipIf(chrome === null)("Brace cross-actor reaction surface (reactive-defenses 1.5)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      // Each encounter's room draws [d20=15, d6=6] for its one attack → hit, damage 6.
      diceFor: () => scriptedDiceSource([15, 6]),
      encounters: {
        [BRACE_ENC]: { snapshot: { state: seededEncounter(BRACE_ENC) } },
        [DECLINE_ENC]: { snapshot: { state: seededEncounter(DECLINE_ENC) } },
        [GM_RESOLVE_ENC]: { snapshot: { state: seededEncounter(GM_RESOLVE_ENC) } },
      },
    });
    // Both fights are the live active encounter so the players are admitted to the surface.
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: BRACE_ENC } }, "gm");
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("attacker fires → defender + GM see the Brace modal, attacker waits → defender Braces → halved + Braced + spent + GM modal auto-dismisses", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: BRACE_ENC } }, "gm");

    // Three clients on the one live fight: defender (player), GM (backstop), attacker (player).
    const defender = await stack.newPage();
    const gm = await stack.newPage();
    const attacker = await stack.newPage();
    await defender.setViewportSize({ width: 1440, height: 900 });
    await gm.setViewportSize({ width: 1440, height: 900 });
    await attacker.setViewportSize({ width: 2400, height: 1100 }); // WIDE: the docked command menu must not occlude the def token

    await loginAsPlayer(defender, stack.frontendUrl, "Pilot One");
    await openCombat(defender, stack, BRACE_ENC);
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, BRACE_ENC);
    await loginAsPlayer(attacker, stack.frontendUrl, ATTACKER_SLOT_NAME);
    await openCombat(attacker, stack, BRACE_ENC);

    const defHp0 = stack.world.resolveEncounter(BRACE_ENC).state.combatants["def"]!.current.hp;

    // The attacker fires its Assault Rifle at the defender (the real menu-arm → click-target gesture).
    await fireSkirmishAt({ page: attacker, stack, encounterId: BRACE_ENC }, { attackerId: "atk", weapon: "Assault Rifle", defCell: [5, 4] });

    // 1. The cross-actor PromptModal renders ONLY on the DEFENDER (who = def); the GM gets no
    // floating backstop window. The GM instead sees the COMMS decision card (embedded in CombatApp),
    // pinned and table-visible, with its own Brace/Decline buttons active (the GM is a decider on
    // ANY card by the ownership gate).
    await promptModal(defender).waitFor({ timeout: 15000 });
    await decisionCard(gm).waitFor({ timeout: 15000 });
    expect(await promptModal(defender).getByRole("button", { name: "Brace" }).count()).toBe(1);
    expect(await promptModal(gm).count()).toBe(0);
    // THE ACTION ASKS is docked, not floating (`website-shell` 4.2): the modal sits in the card at
    // the map's bottom centre, inside the stage, and no window carries it.
    const asks = defender.locator(".combat-asks");
    expect(await asks.locator('[role="dialog"][aria-label="resolution prompt"]').count()).toBe(1);
    expect(await defender.locator(".gms-window").filter({ hasText: "THE ACTION ASKS" }).count()).toBe(0);
    const stageBox = (await defender.locator(".combat-stage-wrap").boundingBox())!;
    const asksBox = (await asks.boundingBox())!;
    expect(Math.abs(asksBox.x + asksBox.width / 2 - (stageBox.x + stageBox.width / 2))).toBeLessThan(2);
    expect(Math.abs(stageBox.y + stageBox.height - (asksBox.y + asksBox.height) - 16)).toBeLessThan(2);
    expect(await decisionCard(gm).getByRole("button", { name: "Decline" }).isDisabled()).toBe(false);
    // The rolled incoming damage is surfaced on the prompt as the two outcome tiles (`ReactionStakes`):
    // the d6=6 (Everest armor 0) reads TAKE IT 6 KIN if declined, BRACE 3 KIN if braced. The tiles
    // replace the Brace rules sentence (`.pm-prompt`), which a damage reaction no longer renders.
    const stakes = promptModal(defender).locator('[aria-label="incoming damage"]');
    expect(await stakes.locator(".rs-tile:not(.rs-tile-accept) .rs-tile-value").textContent()).toBe("6 KIN");
    expect(await stakes.locator(".rs-tile-accept .rs-tile-label").textContent()).toBe("BRACE");
    expect(await stakes.locator(".rs-tile-accept .rs-tile-value").textContent()).toBe("3 KIN");
    expect(await promptModal(defender).locator(".pm-prompt").count()).toBe(0);

    // 3. The ATTACKER, not routed the prompt, shows the transient "waiting for {defender}" banner — never the modal.
    await attacker.locator(".combat-reactwait").waitFor({ timeout: 15000 });
    expect((await attacker.locator(".combat-reactwait-reason").innerText()).toLowerCase()).toContain("defender");
    expect(await promptModal(attacker).count()).toBe(0);

    // This test proceeds via the DEFENDER's own window; the third test below is the one that proves
    // the GM's card button actually resolves.

    // 2. The defender Braces from their own window.
    await promptModal(defender).getByRole("button", { name: "Brace" }).click();

    // The defender's own modal closes, the attacker's banner clears, and the GM's card (which saw
    // the same decision) unpins too, all off the one resolution broadcast.
    await promptModal(defender).waitFor({ state: "detached", timeout: 15000 });
    await attacker.locator(".combat-reactwait").waitFor({ state: "detached", timeout: 15000 });
    await decisionCard(gm).waitFor({ state: "detached", timeout: 15000 });

    // The server-authoritative outcome (the teardown above is driven by the resolution broadcast,
    // which the room emits AFTER it applies the command — so the state read here is settled):
    // Resistance halved the 6 → 3, the Braced status landed, the reaction is spent.
    const after = stack.world.resolveEncounter(BRACE_ENC).state;
    expect(after.combatants["def"]!.current.hp).toBe(defHp0 - 3);
    expect(after.combatants["def"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(after.activation.reactionSlot["def"]).toBe(0);

    await Promise.all([defender.close(), gm.close(), attacker.close()]);
  }, 90000);

  test("decline path → the full hit lands, no status, no reaction spent (the modal still dismisses + banner clears)", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: DECLINE_ENC } }, "gm");

    // Two clients suffice here (the auto-dismiss/backstop is the brace test's job): attacker + defender.
    const defender = await stack.newPage();
    const attacker = await stack.newPage();
    await defender.setViewportSize({ width: 1440, height: 900 });
    await attacker.setViewportSize({ width: 2400, height: 1100 });

    await loginAsPlayer(defender, stack.frontendUrl, "Pilot One");
    await openCombat(defender, stack, DECLINE_ENC);
    await loginAsPlayer(attacker, stack.frontendUrl, ATTACKER_SLOT_NAME);
    await openCombat(attacker, stack, DECLINE_ENC);

    const defHp0 = stack.world.resolveEncounter(DECLINE_ENC).state.combatants["def"]!.current.hp;

    await fireSkirmishAt({ page: attacker, stack, encounterId: DECLINE_ENC }, { attackerId: "atk", weapon: "Assault Rifle", defCell: [5, 4] });

    await promptModal(defender).waitFor({ timeout: 15000 });
    await attacker.locator(".combat-reactwait").waitFor({ timeout: 15000 });

    // The defender Declines → the full hit lands.
    await promptModal(defender).getByRole("button", { name: "Decline" }).click();
    await promptModal(defender).waitFor({ state: "detached", timeout: 15000 });
    await attacker.locator(".combat-reactwait").waitFor({ state: "detached", timeout: 15000 });

    const after = stack.world.resolveEncounter(DECLINE_ENC).state;
    expect(after.combatants["def"]!.current.hp).toBe(defHp0 - 6);
    expect(after.combatants["def"]!.statuses.some((s) => s.name === "Braced")).toBe(false);
    // Decline spends no reaction (only Brace does) — the ledger stays at its unspent default.
    expect(after.activation.reactionSlot["def"] ?? 1).not.toBe(0);

    await Promise.all([defender.close(), attacker.close()]);
  }, 90000);

  test("the GM (a bystander, not the decider) resolves the reaction FROM THE CARD — no floating window, resolves for real, tears down everywhere (B2)", async () => {
    // The gesture under test is fragile in one specific way: if the GM's socket stops receiving the
    // wire `encounter_prompt`, its `RemoteEncounterController.prompt_` never populates and
    // `answerPrompt` silently no-ops, so the card's button does nothing and the wait for the card to
    // detach burns its full timeout. The contract is that the GM RECEIVES the wire message (decider
    // slot + every GM slot) while the floating window stays client-side hidden — so this test proves
    // both halves at once: no window, AND a working resolve.
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: GM_RESOLVE_ENC } }, "gm");

    const defender = await stack.newPage();
    const gm = await stack.newPage();
    const attacker = await stack.newPage();
    await defender.setViewportSize({ width: 1440, height: 900 });
    await gm.setViewportSize({ width: 1440, height: 900 });
    await attacker.setViewportSize({ width: 2400, height: 1100 }); // WIDE: the docked command menu must not occlude the def token

    await loginAsPlayer(defender, stack.frontendUrl, "Pilot One");
    await openCombat(defender, stack, GM_RESOLVE_ENC);
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, GM_RESOLVE_ENC);
    await loginAsPlayer(attacker, stack.frontendUrl, ATTACKER_SLOT_NAME);
    await openCombat(attacker, stack, GM_RESOLVE_ENC);

    const defHp0 = stack.world.resolveEncounter(GM_RESOLVE_ENC).state.combatants["def"]!.current.hp;

    await fireSkirmishAt({ page: attacker, stack, encounterId: GM_RESOLVE_ENC }, { attackerId: "atk", weapon: "Assault Rifle", defCell: [5, 4] });

    // The defender's own floating window renders as usual; the GM's does NOT — confirming the
    // client-side render gate holds even though the GM's `prompt_` IS populated. The GM's card,
    // though, is table-visible with ACTIVE buttons (the ownership gate).
    await promptModal(defender).waitFor({ timeout: 15000 });
    await decisionCard(gm).waitFor({ timeout: 15000 });
    expect(await promptModal(gm).count()).toBe(0);
    expect(await decisionCard(gm).getByRole("button", { name: "Brace" }).isDisabled()).toBe(false);

    // Click the GM's card — this must actually resolve the reaction.
    await decisionCard(gm).getByRole("button", { name: "Brace" }).click();

    // The card tears down TABLE-WIDE (defender, GM, attacker all held the card), and the
    // defender's floating window closes too, off the one resolution broadcast.
    await decisionCard(gm).waitFor({ state: "detached", timeout: 15000 });
    await decisionCard(defender).waitFor({ state: "detached", timeout: 15000 });
    await promptModal(defender).waitFor({ state: "detached", timeout: 15000 });

    // Server-truth: Resistance halved the 6 → 3, the Braced status landed, the reaction is spent —
    // exactly like the defender-resolves path, proving the GM's click drove a REAL resolution, not
    // just a UI-local card dismissal.
    const after = stack.world.resolveEncounter(GM_RESOLVE_ENC).state;
    expect(after.combatants["def"]!.current.hp).toBe(defHp0 - 3);
    expect(after.combatants["def"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(after.activation.reactionSlot["def"]).toBe(0);

    await Promise.all([defender.close(), gm.close(), attacker.close()]);
  }, 90000);
});
