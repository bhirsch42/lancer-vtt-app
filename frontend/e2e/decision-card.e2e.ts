/**
 * Flow — COMMS.app's **decision card**, the browser-tier proof of the ephemeral
 * `game_decision`/`game_decision_resolved` channel. The wire payloads are proven at
 * `backend/src/decisionCard.integration.test.ts`; this flow proves the three things only a real
 * browser can:
 *
 *   1. **Table-visible rendering + gated buttons** — the card renders on every connected client (not
 *      fog-suppressed), with active option buttons ONLY for the decider (`who === actorId`); a table
 *      spectator sees the same card with its buttons disabled.
 *   2. **Resolve FROM THE CARD, not the window** — clicking an option on the decider's COMMS card (not
 *      the floating `PromptModal`) re-submits the reaction over the SAME `/ws/encounter` controller the
 *      window uses, and tears down BOTH surfaces (the card unpins everywhere, the window closes) —
 *      the "two rooms, one decision" seam.
 *   3. **Fog suppression** — with the DEFENDER (not the attacker — see the fog test's own note)
 *      concealed, the card reaches only the decider (+GM, proven server-side); a table spectator
 *      never sees it.
 *
 * Same two/three-client pattern + scripted-dice determinism as `brace-reaction.e2e.ts`; see that
 * file for the fuller canvas-gesture commentary. The attacker-firing client (happy-path test) arms
 * its Skirmish from its docked token command menu (`menuAction`) and uses a WIDE viewport (2400px) so
 * the menu at the canvas's top-left can't occlude the defender token it clicks. SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 *
 * **The fog test's attack is driven DIRECTLY through the room, not a UI click** — a concealed
 * combatant is broadcast-time absent from every non-owning client's OWN encounter state
 * (`Combatant.concealed`'s whole point), so an attacker's browser has no token there to click; this
 * mirrors why `decisionCard.integration.test.ts` drives it in-process too.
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
import type { RoomSocket } from "../../backend/src/commandRoom";

const chrome = resolveChrome();

/** A minimal in-process encounter socket that drops everything — the fog test drives the attack
    directly (no UI gesture is possible against a concealed token), mirroring how
    `decisionCard.integration.test.ts` drives the encounter side. */
class SinkSocket implements RoomSocket {
  send(): void {}
}

const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";
const CELL = 40;

/** Happy-path slots: the harness default player (defender/decider) + a 2nd player (attacker/spectator). */
const DEFENDER_SLOT = "pilot-1"; // the harness default player slot, named "Pilot One"
const ATTACKER_SLOT = "pilot-2";
const ATTACKER_SLOT_NAME = "Pilot Two";
/** Fog-test slots: named to match `decisionCard.integration.test.ts`'s own alice/bob/carol cast.
    "alice" (the attacker's owner) never logs in — the attack is driven directly through the room
    (see the file header), so her slot only needs to exist as a `controllerSlotId` value, not a
    live connection. */
const ALICE_OWNER = "alice";
const BOB_SLOT = "bob"; // owns the CONCEALED defender — the decider
const CAROL_SLOT = "carol"; // bystander — owns nothing, must never see the card
const EXTRA_SLOTS: ExtraSlot[] = [
  { id: ATTACKER_SLOT, name: ATTACKER_SLOT_NAME, role: "player", token: "tok-attacker-e2e" },
  { id: BOB_SLOT, name: "Bob", role: "player", token: "tok-bob-e2e" },
  { id: CAROL_SLOT, name: "Carol", role: "player", token: "tok-carol-e2e" },
];

const HAPPY_ENC = "decision-card-happy";
const FOG_ENC = "decision-card-fog";
const STALE_ENC = "decision-card-stale";
const SPAM_ENC = "decision-card-spam";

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

/** A 12×12 square arena: an ARMED attacker at (4,4), an unarmed defender adjacent at (5,4), attacker activated. */
function seededArena(id: string, opts: { atkOwner: string; defOwner: string; atkId: string; defId: string; concealDef?: boolean }): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, "Decision Card Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const atk = deployMech({ actorId: "gm", pilot: everestPilot(opts.atkOwner, "Attacker", [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }]), mechIdx: 0, compendium, combatantId: opts.atkId });
  if (!atk.ok) throw new Error(atk.error);
  s = unwrap(applyEncounter(s, atk.value)).state;
  const def = deployMech({ actorId: "gm", pilot: everestPilot(opts.defOwner, "Defender", []), mechIdx: 0, compendium, combatantId: opts.defId });
  if (!def.ok) throw new Error(def.error);
  s = unwrap(applyEncounter(s, def.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: opts.atkId, to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: opts.defId, to: { grid: "square", x: 5, y: 4 } })).state;
  if (opts.concealDef) {
    s = unwrap(applyEncounter(s, { type: "set_concealed", actorId: "gm", combatantId: opts.defId, concealed: true })).state;
  }
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: opts.atkId })).state;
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

/** The defender's floating resolution PromptModal (`/ws/encounter`) — generic, keyed only by role. */
function promptModal(page: Page) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

/** The COMMS decision card (`/ws/game`) — generic, keyed only by role. */
function decisionCard(page: Page) {
  return page.locator('[role="dialog"][aria-label="live decision"]');
}

describe.skipIf(chrome === null)("COMMS decision card (reaction-decision-surface Phase 3.3/3.4/3.5)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      // Each encounter's room draws [d20=15, d6=6] for its one attack → hit, damage 6.
      // The spam test pads misses (d20=1) for every re-roll an extra click could cause.
      diceFor: (id) => scriptedDiceSource(id === SPAM_ENC ? [15, 6, 1, 1, 1, 1, 1, 1] : [15, 6]),
      encounters: {
        [HAPPY_ENC]: { snapshot: { state: seededArena(HAPPY_ENC, { atkOwner: ATTACKER_SLOT, defOwner: DEFENDER_SLOT, atkId: "atk", defId: "def" }) } },
        [FOG_ENC]: { snapshot: { state: seededArena(FOG_ENC, { atkOwner: ALICE_OWNER, defOwner: BOB_SLOT, atkId: "amech", defId: "bmech", concealDef: true }) } },
        [STALE_ENC]: { snapshot: { state: seededArena(STALE_ENC, { atkOwner: ATTACKER_SLOT, defOwner: DEFENDER_SLOT, atkId: "atk", defId: "def" }) } },
        [SPAM_ENC]: { snapshot: { state: seededArena(SPAM_ENC, { atkOwner: ATTACKER_SLOT, defOwner: DEFENDER_SLOT, atkId: "atk", defId: "def" }) } },
      },
    });
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("card renders table-wide with gated buttons, the decider resolves FROM THE CARD, it unpins everywhere, and the prompt window clears too", async () => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: HAPPY_ENC } }, "gm");

    const defender = await stack.newPage();
    const attacker = await stack.newPage();
    await defender.setViewportSize({ width: 1440, height: 900 });
    await attacker.setViewportSize({ width: 2400, height: 1100 }); // WIDE: the docked command menu must not occlude the def token

    await loginAsPlayer(defender, stack.frontendUrl, "Pilot One");
    await openCombat(defender, stack, HAPPY_ENC);
    await loginAsPlayer(attacker, stack.frontendUrl, ATTACKER_SLOT_NAME);
    await openCombat(attacker, stack, HAPPY_ENC);

    const defHp0 = stack.world.resolveEncounter(HAPPY_ENC).state.combatants["def"]!.current.hp;

    // The attacker fires its Assault Rifle at the defender (the real menu-arm → click-target gesture).
    await fireSkirmishAt({ page: attacker, stack, encounterId: HAPPY_ENC }, { attackerId: "atk", weapon: "Assault Rifle", defCell: [5, 4] });

    // 1. The card renders TABLE-WIDE: both the decider's client and the attacker's (not fog-suppressed) —
    //    alongside the floating PromptModal window on the decider's own client ("Two rooms, one decision").
    await decisionCard(defender).waitFor({ timeout: 15000 });
    await promptModal(defender).waitFor({ timeout: 15000 });
    await decisionCard(attacker).waitFor({ timeout: 15000 });

    // The card is a REACTION card: the header names the reaction and who decides, and the question
    // names the attack it answers (`Brace against <attacker>'s hit?`).
    const defCard = decisionCard(defender);
    expect(await defCard.locator(".comms-decision-unit").textContent()).toMatch(/^REACTION · /);
    expect(await defCard.locator(".comms-decision-decider").textContent()).toBe("YOU DECIDE");
    expect(await decisionCard(attacker).locator(".comms-decision-decider").textContent()).toBe("Pilot One DECIDES");
    expect(await defCard.locator(".comms-decision-question").textContent()).toMatch(/^Brace against .+'s hit\?$/);
    // The rolled incoming damage is surfaced on the card as the two outcome tiles, the same
    // `ReactionStakes` body PromptModal renders: the d6=6 (Everest armor 0) reads TAKE IT 6 KIN if
    // declined, BRACE 3 KIN if braced — plus Brace's one-line cost.
    const stakes = defCard.locator('[aria-label="incoming damage"]');
    expect(await stakes.locator(".rs-tile:not(.rs-tile-accept) .rs-tile-label").textContent()).toBe("TAKE IT");
    expect(await stakes.locator(".rs-tile:not(.rs-tile-accept) .rs-tile-value").textContent()).toBe("6 KIN");
    expect(await stakes.locator(".rs-tile-accept .rs-tile-label").textContent()).toBe("BRACE");
    expect(await stakes.locator(".rs-tile-accept .rs-tile-value").textContent()).toBe("3 KIN");
    expect(await stakes.locator(".rs-summary").textContent()).toBe("Uses your reaction · next turn: 1 quick action, no reactions");

    // The decider's own card has ACTIVE buttons; the attacker's table-visible card (not the decider,
    // not the GM) has the SAME buttons rendered INERT.
    expect(await decisionCard(defender).getByRole("button", { name: "Brace" }).isDisabled()).toBe(false);
    expect(await decisionCard(attacker).getByRole("button", { name: "Brace" }).isDisabled()).toBe(true);

    // 2. Resolve FROM THE CARD — not the floating window.
    await decisionCard(defender).getByRole("button", { name: "Brace" }).click();

    // The card unpins on EVERY client, and resolving from the card ALSO clears the prompt window.
    await decisionCard(defender).waitFor({ state: "detached", timeout: 15000 });
    await decisionCard(attacker).waitFor({ state: "detached", timeout: 15000 });
    await promptModal(defender).waitFor({ state: "detached", timeout: 15000 });

    // The server-authoritative outcome, read after the surfaces above already settled (the room emits
    // the resolution broadcast — which drives all that teardown — AFTER applying the command).
    const after = stack.world.resolveEncounter(HAPPY_ENC).state;
    expect(after.combatants["def"]!.current.hp).toBe(defHp0 - 3);
    expect(after.combatants["def"]!.statuses.some((s) => s.name === "Braced")).toBe(true);
    expect(after.activation.reactionSlot["def"]).toBe(0);

    await Promise.all([defender.close(), attacker.close()]);
  }, 90000);

  test("fog gate: a concealed defender's card reaches only the decider — never a table spectator", async () => {
    // The DEFENDER (bmech, bob's) is concealed, not the attacker: `activate_unit` auto-reveals a
    // concealed combatant the instant its turn starts, and Brace eligibility requires the ATTACKER's
    // turn to be active — so a genuinely concealed attacker raising Brace is structurally impossible.
    // The defender never activates, so its concealment survives to the attack (see
    // `decisionCard.integration.test.ts`'s matching fog test).
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: FOG_ENC } }, "gm");

    const bob = await stack.newPage(); // owns the CONCEALED defender — the decider
    const carol = await stack.newPage(); // bystander, owns nothing — must never see the card
    await bob.setViewportSize({ width: 1440, height: 900 });
    await carol.setViewportSize({ width: 1440, height: 900 });

    await loginAsPlayer(bob, stack.frontendUrl, "Bob");
    await openCombat(bob, stack, FOG_ENC);
    await loginAsPlayer(carol, stack.frontendUrl, "Carol");
    await openCombat(carol, stack, FOG_ENC);

    // Fire the attack DIRECTLY through the room (no UI gesture possible — see the file header):
    // alice's browser would have no token there to click, since a concealed combatant is
    // broadcast-time absent from every non-owning client's own encounter state.
    const room = stack.world.resolveEncounter(FOG_ENC);
    const gmid = room.join(new SinkSocket(), "gm");
    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "amech", target: { kind: "unit", id: "bmech" }, accuracy: 0 },
    });

    // 3. The decider (bob) gets the card — the bystander (carol) never does, even after settling.
    await decisionCard(bob).waitFor({ timeout: 15000 });
    await carol.waitForTimeout(500);
    expect(await decisionCard(carol).count()).toBe(0);

    // Resolving still tears down cleanly for the narrowed recipient set; carol still saw nothing.
    await decisionCard(bob).getByRole("button", { name: "Brace" }).click();
    await decisionCard(bob).waitFor({ state: "detached", timeout: 15000 });
    expect(await decisionCard(carol).count()).toBe(0);

    await Promise.all([bob.close(), carol.close()]);
  }, 90000);

  test("stuck-brace: spam-clicking the target during Skirmish re-offers the Brace instead of re-rolling, and the Brace still resolves", async () => {
    // The developer's repro gesture: arm Skirmish, then click the ally several times. Before the
    // fix a repeat click rolled the attack again, missed, spent the Skirmish, and stranded the card.
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: SPAM_ENC } }, "gm");
    const defender = await stack.newPage();
    const attacker = await stack.newPage();
    await defender.setViewportSize({ width: 1440, height: 900 });
    await attacker.setViewportSize({ width: 2400, height: 1100 });
    await loginAsPlayer(defender, stack.frontendUrl, "Pilot One");
    await openCombat(defender, stack, SPAM_ENC);
    await loginAsPlayer(attacker, stack.frontendUrl, ATTACKER_SLOT_NAME);
    await openCombat(attacker, stack, SPAM_ENC);
    const room = stack.world.resolveEncounter(SPAM_ENC);
    const hp0 = room.state.combatants["def"]!.current.hp;

    const d = { page: attacker, stack, encounterId: SPAM_ENC };
    await menuAction(attacker, "atk", ["Attack", "Skirmish", "Assault Rifle"]);
    await targetingBanner(attacker).waitFor({ timeout: 8000 });
    const defPx = await tokenPixel(d, [5, 4]);
    await attacker.mouse.click(defPx.x, defPx.y);
    await decisionCard(defender).waitFor({ timeout: 15000 });
    // The spam: re-arm and fire at the same ally twice more while the Brace is open.
    for (let i = 0; i < 2; i++) {
      await menuAction(attacker, "atk", ["Attack", "Skirmish", "Assault Rifle"]);
      await targetingBanner(attacker).waitFor({ timeout: 8000 });
      await attacker.mouse.click(defPx.x, defPx.y);
    }
    // The repeats were refused (the attacker's player may not answer the Brace), not re-rolled.
    await attacker.getByText("is waiting on", { exact: false }).first().waitFor({ timeout: 15000 });
    expect(room.state.activation.turn.phase === "acting" ? (room.state.activation.turn.budget.actionUses?.["skirmish"] ?? 0) : -1).toBe(0);

    await decisionCard(defender).getByRole("button", { name: "Brace" }).click();
    await decisionCard(defender).waitFor({ state: "detached", timeout: 15000 });
    await decisionCard(attacker).waitFor({ state: "detached", timeout: 15000 });
    const after = room.state;
    expect(after.combatants["def"]!.current.hp).toBe(hp0 - 3);
    expect(after.combatants["def"]!.statuses.some((st) => st.name === "Braced")).toBe(true);

    await Promise.all([defender.close(), attacker.close()]);
  }, 90000);

  test("stuck-brace: a Brace whose attack can no longer go through clears on the GM's click, everywhere, instead of sticking", async () => {
    // The attack parks on the ally's Brace, then the attacker is Stunned under it, so the parked
    // Brace can never resolve. Before the fix the GM's click was rejected to the attacker's player,
    // nothing tore the card down, and every later click was dead.
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: STALE_ENC } }, "gm");
    const gm = await stack.newPage();
    const defender = await stack.newPage();
    await gm.setViewportSize({ width: 1440, height: 900 });
    await defender.setViewportSize({ width: 1440, height: 900 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, STALE_ENC);
    await loginAsPlayer(defender, stack.frontendUrl, "Pilot One");
    await openCombat(defender, stack, STALE_ENC);

    const room = stack.world.resolveEncounter(STALE_ENC);
    const driver = room.join(new SinkSocket(), "gm");
    // Hits, and parks on the Brace.
    room.handle(driver, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } });
    await decisionCard(gm).waitFor({ timeout: 15000 });
    await promptModal(defender).waitFor({ timeout: 15000 });
    room.handle(driver, { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: "gm", combatantId: "atk", status: "Stunned" } });
    expect(room.state.combatants["atk"]!.statuses.some((st) => st.name === "Stunned")).toBe(true);

    expect(await decisionCard(gm).locator(".comms-decision-decider").textContent()).toBe("Pilot One DECIDES");
    await decisionCard(gm).getByRole("button", { name: "Brace" }).click();

    await decisionCard(gm).waitFor({ state: "detached", timeout: 15000 });
    await decisionCard(defender).waitFor({ state: "detached", timeout: 15000 });
    await promptModal(defender).waitFor({ state: "detached", timeout: 15000 });
    // The withdrawn Brace never fired: no Braced status, the defender's reaction unspent.
    expect(room.state.combatants["def"]!.statuses.some((st) => st.name === "Braced")).toBe(false);
    expect(room.state.activation.reactionSlot["def"] ?? 1).toBe(1);

    await Promise.all([gm.close(), defender.close()]);
  }, 90000);
});
