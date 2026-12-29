/**
 * Flow — **the whole table sees the auto-activation.**
 *
 * Two real browsers, two real player slots, one fight. A player acts through a `"ready"`-but-
 * unactivated mech it controls — once by clicking an ability row, once by dragging its token — and
 * the **OTHER player's board flips** the token to ACTIVE, unprompted, over the live socket.
 *
 * `projects/pre-activation-affordances.md` **D8 row 5** puts this claim at exactly this tier and
 * nowhere lower, and says why: this is the phase where *"correct for the acting player"* and
 * *"correct for every observer"* can diverge. The room's three-way disposition is already proven
 * over FakeSockets (`backend/src/preActivationFold.integration.test.ts`), the preview derivation is
 * proven pure (`packages/domain/.../activationPreview.test.ts`), the GM carve-out is proven over the
 * real ws stack (`cli/proofs/pre-activation-gm-bypass.test.ts`), and the client-side affordance reads are
 * proven at the component tier (`inspectorEconomy.test.ts`, `activationPreview.test.ts`). **None of
 * them can see a second client.** A single-client flow would pass against a bug that renders a
 * correct board for the acting player and a stale one for everybody else, which — on a shared
 * grid-based board where the whole point is that everyone is looking at the same fight — is the
 * failure this project's server-side fold (D1) exists to make impossible.
 *
 * ## What each test drives, and its paired refusal
 *
 * D8's non-circularity rule is load-bearing: *"every 'now allowed' assertion pairs with a 'still
 * refused' from the same fixture."* A test asserting only the grant passes against a disposition
 * hardcoded to `activate`. So each test drives the SAME gesture twice, through the SAME player, on
 * two units that player controls — one `"ready"`, one that has already taken its turn this round:
 *
 *   1. **the ability click** (`pre-act-fire`) — the player opens **Bulwark**'s command menu (it has
 *      already acted: the turn line reads DONE) and finds no row to click at all (a DONE menu is
 *      compact, `menu-advisory-diet` F1): nothing arms, the target's HP is untouched, and
 *      **neither** client's board moves. Then the same player drives the same path on **Vanguard**, which is
 *      `"ready"`: its menu reads READY with both action diamonds full *before* any activation
 *      exists, the mount arms the weapon, the shot resolves, the server records a real
 *      `activate_unit`, and **both** boards flip Vanguard `ready → active`.
 *   2. **the token drag** (`pre-act-drag`) — the player drags **Sentinel**, which has already acted:
 *      it does not move and neither board changes. Then the same drag helper on **Ranger**, which
 *      is `"ready"`: the token walks, the server folds the activation, and **both** boards flip.
 *      The two halves share one helper on one page, so the negative is not a hollow one — the
 *      positive immediately afterwards is the control that proves the gesture itself works.
 *
 * ## Phase 4's one added claim: the acknowledgement is LOCAL
 *
 * 4.1 gives the acting player a transient, non-blocking, undismissable card naming the mech whose
 * turn just opened — the affordance the tracker's first Risk exists for, since with the activation
 * gate gone a click on the wrong mech silently commits that mech's turn. It is minted client-side
 * by the gesture that folded the activation, so **only the acting client can have one**, and this
 * is the only tier that can see that: the ability-click test asserts the card appears on the actor
 * naming the right unit, and — read *after* the observer's token has provably flipped, so the
 * negative is not hollow — that the observer has none. Its paired refusal rides the refused click
 * above it: a refused action folds no activation (D3), so neither client is told anything. The
 * tracker says no new browser flow is owed for Phase 4, and none is: this is the flow.
 *
 * Both refusals are now refused by the **client**, and that is stated rather than blurred. The sheet's
 * dimmed QUICK row used to stay clickable and reach the wire, so the room's reject arm answered with a
 * toast; the command menu (`token-command-menu` Phase 4) greys an already-acted unit's rows in its
 * DONE explore state and a greyed row is inert, so the ability click never reaches the room. The drag
 * is refused because `canDrag`'s `mayPlayMove` composes against the un-previewed state for a unit
 * `previewIfControlled` declines to preview (D4/D7). The room's own reject arm for this case is
 * proven over FakeSockets (`backend/src/preActivationFold.integration.test.ts`). Asserting the server
 * state after each refusal, and the identical gesture succeeding on the ready unit right after, is
 * what makes the pair meaningful.
 *
 * ## Why the fixtures are shaped the way they are
 *
 * **Two player slots, no GM client.** The observer is a second PLAYER, not the GM — the GM sees
 * every unit through a role privilege the claim is not about, and D2's GM arm is a documented
 * wave-through that folds nothing. The stronger statement is that a bystanding *player*, who
 * controls none of the units in play, sees the same ordering.
 *
 * **The "already acted" unit is reached with zero state fiat.** The seed plays a real half-round
 * through the real reducer — `activate(spent) → end_turn(spent) → activate(grunt) → end_turn(grunt)`
 * — which lands exactly where the assertions need it: `turn` idle, `activeSide` back to `"pc"` (a
 * side keeps the pick only while it has an able un-acted unit, so the NPC's end-turn hands it back),
 * the spent mech in `activated`, and the fresh mech `"ready"`. No `set_activation` override, no
 * hand-built `ActivationState` — a board a table could actually be sitting at mid-round.
 *
 * **The refusal must happen on an IDLE turn, and that is the whole reason for the half-round.** The
 * obvious cheaper fixture — fire the ready mech first, then try the second mech while the first is
 * mid-turn — proves nothing about this project: `checkBudget`'s `turn.actor !== cost.actor` arm has
 * always refused that, so it passes against a disposition that waves everything through. `idle` is
 * the one state where D2's reject arm is the only wall standing, and it is the state the rot-check
 * reproduced the hole in.
 *
 * **The target is an NPC, so a Brace round-trip never halts the resolution.** `REACTION_OFFERS`
 * offers Brace only when `ctx.target.kind === "mech"` — an NPC target keeps this a single-pass
 * assertion instead of dragging in `brace-reaction.e2e.ts`'s cross-actor decision machinery.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { ExtraSlot, Stack } from "./harness";
import { bootStack, PLAYER_SLOT, resolveChrome, waitFor, waitForAppBoot } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsPlayer, menuAction, menuCard, openCommandMenu, roundReadout, targetingBanner, tokenState } from "./steps";

const chrome = resolveChrome();
const CELL = 40;
const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_assault_rifle";

/** The player who DRIVES both gestures — every unit it acts through is its own. */
const ACTOR_SLOT = PLAYER_SLOT;
const ACTOR_SLOT_NAME = "Pilot One";
/** The bystanding player. Controls nothing in either fight; its screen is the claim. */
const OBSERVER_SLOT = "pilot-2";
const OBSERVER_SLOT_NAME = "Pilot Two";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: OBSERVER_SLOT, name: OBSERVER_SLOT_NAME, role: "player", token: "tok-obs-preact-e2e" }];

// ── the ability-click fixture ──────────────────────────────────────────────────────────
const ENC_FIRE = "pre-act-fire";
const ENC_FIRE_NAME = "Pre-Activation Fire";
/** `"ready"`, un-acted, armed — the unit the ability click auto-activates. */
const READY_MECH = { id: "atk", name: "Vanguard", at: { x: 4, y: 4 } };
/** Already took its turn this round — the SAME player's unit, the paired refusal. */
const ACTED_MECH = { id: "spent", name: "Bulwark", at: { x: 4, y: 7 } };
/** A weaponless NPC target: no Brace offer, so the resolution never halts on a cross-actor decision. */
const FIRE_TARGET = { id: "grunt", name: "Grunt", at: { x: 6, y: 4 }, hp: 20 };
/** d20=15 clears the target's Evasion 8 outright; the 1d6 Kinetic then rolls 4. Exactly one shot resolves in this flow. */
const FIRE_DICE = [15, 4];
const FIRE_DAMAGE = 4;

// ── the token-drag fixture ─────────────────────────────────────────────────────────────
const ENC_DRAG = "pre-act-drag";
const ENC_DRAG_NAME = "Pre-Activation Drag";
/** `"ready"`, un-acted — the unit the drag auto-activates. */
const READY_MOVER = { id: "mover", name: "Ranger", from: { x: 4, y: 4 }, to: { x: 5, y: 4 } };
/** Already acted — the paired refusal, dragged with the identical helper. */
const ACTED_MOVER = { id: "sat", name: "Sentinel", at: { x: 4, y: 8 } };
/** Parked far off in a corner: a second NPC-side body is what makes the seed's half-round legal, nothing more. */
const DRAG_BYSTANDER = { id: "watcher", name: "Watcher", at: { x: 12, y: 10 }, hp: 20 };

/** A level-2 Everest pilot owned by `owner` — the deployed mech's `controllerSlotId` follows it. */
function everestPilot(args: { owner: string; pilotId: string; mechName: string; armed: boolean }): PilotData {
  const { owner, pilotId, mechName, armed } = args;
  return {
    id: pilotId,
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
    mechs: [
      {
        id: `m-${pilotId}`,
        name: mechName,
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: armed ? [{ type: "Main", slots: [{ weaponId: WEAPON_ID }] }] : [] }],
      },
    ],
    owner,
  };
}

/** A weaponless NPC — `kind: "npc"` keeps Brace off the table (`REACTION_OFFERS` offers it to mechs only). */
function npcCombatant(args: { id: string; name: string; x: number; y: number; hp: number }): Combatant {
  const { id, name, x, y, hp } = args;
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: hp, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 1, maxStress: 1, weapons: [], allegiance: "npc" },
    current: { hp, heat: 0, structure: 1, stress: 1 },
    statuses: [],
    pos: squareCell(x, y),
    controllerSlotId: null,
  };
}

/** Deploy `pilot`'s mech through the production `deployMech` → `spawnMech` path and place it. */
function placeMech(state: EncounterState, args: { pilot: PilotData; combatantId: string; x: number; y: number }): EncounterState {
  const { pilot, combatantId, x, y } = args;
  const compendium = loadCoreCompendium();
  const d = deployMech({ actorId: "gm", pilot, mechIdx: 0, compendium, combatantId });
  if (!d.ok) throw new Error(d.error);
  const s = unwrap(applyEncounter(state, d.value)).state;
  return unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId, to: { grid: "square", x, y } })).state;
}

/**
 * Play a real half-round so the board reaches the ONE state that makes this flow's claim testable:
 * `turn` idle, `activeSide` back on the PCs, `actedId` in `activation.activated`, and the other PC
 * mech `"ready"`.
 *
 * Every step is a genuine reducer command — no `set_activation`, no hand-built `ActivationState`.
 * The side hand-back falls out of `endTurn`'s own rule (a side keeps the pick only while it still
 * holds an able un-acted unit), so ending the NPC's turn returns the pick to the PCs while the
 * ready mech is still standing there un-acted. See this module's header for why the refusal has to
 * happen on an IDLE turn rather than alongside a live one.
 */
function playHalfRound(state: EncounterState, args: { actedId: string; npcId: string }): EncounterState {
  const { actedId, npcId } = args;
  let s = state;
  for (const [type, combatantId] of [
    ["activate_unit", actedId],
    ["end_turn", actedId],
    ["activate_unit", npcId],
    ["end_turn", npcId],
  ] as const) {
    s = unwrap(applyEncounter(s, { type, actorId: "gm", combatantId })).state;
  }
  return s;
}

/** The ability-click board: two ACTOR_SLOT-owned Everests (one ready, one spent) + one NPC target. */
function fireEncounter(): EncounterState {
  let s = emptyEncounter(ENC_FIRE, ENC_FIRE_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  s = placeMech(s, { pilot: everestPilot({ owner: ACTOR_SLOT, pilotId: "p-ready", mechName: READY_MECH.name, armed: true }), combatantId: READY_MECH.id, ...READY_MECH.at });
  s = placeMech(s, { pilot: everestPilot({ owner: ACTOR_SLOT, pilotId: "p-acted", mechName: ACTED_MECH.name, armed: true }), combatantId: ACTED_MECH.id, ...ACTED_MECH.at });
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcCombatant({ ...FIRE_TARGET, x: FIRE_TARGET.at.x, y: FIRE_TARGET.at.y }) })).state;
  return playHalfRound(s, { actedId: ACTED_MECH.id, npcId: FIRE_TARGET.id });
}

/** The token-drag board: the same shape, unarmed mechs (nothing here fires) and a corner NPC. */
function dragEncounter(): EncounterState {
  let s = emptyEncounter(ENC_DRAG, ENC_DRAG_NAME, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 16, height: 12 })).state;
  s = placeMech(s, { pilot: everestPilot({ owner: ACTOR_SLOT, pilotId: "p-mover", mechName: READY_MOVER.name, armed: false }), combatantId: READY_MOVER.id, ...READY_MOVER.from });
  s = placeMech(s, { pilot: everestPilot({ owner: ACTOR_SLOT, pilotId: "p-sat", mechName: ACTED_MOVER.name, armed: false }), combatantId: ACTED_MOVER.id, ...ACTED_MOVER.at });
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcCombatant({ ...DRAG_BYSTANDER, x: DRAG_BYSTANDER.at.x, y: DRAG_BYSTANDER.at.y }) })).state;
  return playHalfRound(s, { actedId: ACTED_MOVER.id, npcId: DRAG_BYSTANDER.id });
}

describe.skipIf(chrome === null)("COMBAT.app — pre-activation, two clients (pre-activation-affordances D8 row 5)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      extraSlots: EXTRA_SLOTS,
      // Only the fire fixture ever draws dice. `scriptedDiceSource` CONSUMES its array, so this is a
      // function per call rather than one shared module-level array (a drained array presents as
      // "the intent silently did nothing", never as a dice error).
      diceFor: (id: string) => scriptedDiceSource(id === ENC_FIRE ? [...FIRE_DICE] : []),
      encounters: {
        [ENC_FIRE]: { snapshot: { state: fireEncounter() } },
        [ENC_DRAG]: { snapshot: { state: dragEncounter() } },
      },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The server's own authoritative state — never the client's optimistic render. */
  const serverState = (encounterId: string): EncounterState => stack.world.resolveEncounter(encounterId).state;

  /** Point the GM's active-encounter pointer, the one gate a player's `/combat/$id` route reads. */
  const setActive = async (encounterId: string): Promise<void> => {
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId } }, "gm");
  };

  /** Log a player in and land them on the live board, renderer mounted. */
  async function openBoard(slotName: string, encounterId: string, boardName: string): Promise<Page> {
    const page = await stack.newPage();
    // Wide: both tests read live token pixels, and the command menu docked at the canvas's
    // top-left must never occlude the token a later gesture targets.
    await page.setViewportSize({ width: 2400, height: 1100 });
    await loginAsPlayer(page, stack.frontendUrl, slotName);
    await gotoStage(page, stack, encounterId);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), `${slotName} reaching the ${boardName} board`);
    await roundReadout(page).waitFor({ timeout: 15000 });
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 15000 });
    return page;
  }

  type Unit = { id: string; name: string };

  /** Assert a unit's token reads `expected` on BOTH clients at once — the whole point of the tier.
   *  `tokenState` is the board's own record of the chrome it drew the token from (the peak mark and
   *  the ACTIVE frame are drawn off it); it replaced the TURN rail chip's `data-state`. */
  async function expectStateOnBoth(pages: { actor: Page; observer: Page }, unit: Unit, expected: string): Promise<void> {
    for (const page of [pages.actor, pages.observer]) expect(await tokenState(page, unit.id)).toBe(expected);
  }

  /** Wait until a unit's token reads `expected` on BOTH clients (the live-socket settle). */
  async function waitStateOnBoth(args: { pages: { actor: Page; observer: Page }; unit: Unit; expected: string; label: string }): Promise<void> {
    const { pages, unit, expected, label } = args;
    await waitFor(async () => (await tokenState(pages.actor, unit.id)) === expected && (await tokenState(pages.observer, unit.id)) === expected, label, { timeoutMs: 15000 });
  }

  /**
   * The acting client's transient auto-activation acknowledgement (4.1). Its **locality is the
   * claim**, not its prettiness: the card is minted client-side by the gesture that folded the
   * activation, so it must exist on the acting player's page and never on the observer's, whose
   * whole feedback is the token flipping. The treatment is routed to the developer's eye and may
   * change; this selector is the component's own class, and if it is re-aimed at the token the
   * assertion moves with it rather than being deleted.
   */
  const ackCard = (page: Page): Locator => page.locator(".combat-autoactivate");

  /** A token's LIVE rendered centre in viewport CSS px, read off the renderer's own test hook. */
  async function tokenScreenCentre(page: Page, id: string): Promise<{ x: number; y: number }> {
    const canvas = await page.locator(".combat-stage-pixi-host canvas").boundingBox();
    if (!canvas) throw new Error("combat canvas not found");
    const g = await page.evaluate((i) => window.__combatBoardDebug?.getTokenScreenPos(i) ?? null, id);
    if (!g) throw new Error(`token ${id} has no rendered screen position`);
    return { x: canvas.x + g.x + CELL / 2, y: canvas.y + g.y + CELL / 2 };
  }

  /**
   * Drive `unitId`'s command menu (opened by clicking its token) to Attack → Skirmish and return
   * the card's first mount row: the unit's one weapon, which a click arms (targeting mode).
   */
  async function skirmishMount(page: Page, unitId: string): Promise<Locator> {
    const menu = await menuAction(page, unitId, ["Attack", "Skirmish"]);
    const card = menuCard(menu, "skirmish");
    await card.waitFor({ timeout: 15000 });
    const mount = card.locator(".tcm-row.is-mount").first();
    await mount.waitFor({ timeout: 8000 });
    return mount;
  }

  /** Drag a token one cell to the right with a real OS-level mouse gesture. */
  async function dragOneCellRight(page: Page, id: string): Promise<void> {
    const from = await tokenScreenCentre(page, id);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + CELL / 2, from.y, { steps: 4 });
    await page.mouse.move(from.x + CELL, from.y, { steps: 4 });
    await page.mouse.up();
  }

  test("clicking an ability on a READY mech resolves, folds a real activate_unit, and flips the token's state on the OTHER player's browser — while the same player's already-acted mech is still refused", async () => {
    await setActive(ENC_FIRE);
    const actor = await openBoard(ACTOR_SLOT_NAME, ENC_FIRE, ENC_FIRE_NAME);
    const observer = await openBoard(OBSERVER_SLOT_NAME, ENC_FIRE, ENC_FIRE_NAME);
    const pages = { actor, observer };

    // ── the board both clients start from ────────────────────────────────────────────────
    // Nobody is mid-turn: this is the state the rot-check reproduced the hole in, and the only
    // state where D2's reject arm is the sole wall standing.
    expect(serverState(ENC_FIRE).activation.turn.phase).toBe("idle");
    await expectStateOnBoth(pages, READY_MECH, "ready");
    await expectStateOnBoth(pages, ACTED_MECH, "activated");

    // ── (1) STILL REFUSED — the same player, on a unit that already acted ──────────────────
    // The menu tells the truth about this one: `previewIfControlled` declines to preview a unit that
    // is not `"ready"`, so its menu is in the DONE explore state, which is compact
    // (`menu-advisory-diet` F1): the line, the reaction line, and no row to click at all. The
    // refusal is stronger than a greyed row: there is no Skirmish to reach.
    const actedMenu = await openCommandMenu(actor, ACTED_MECH.id);
    expect((await actedMenu.locator(".tcm-turn-line").innerText()).trim()).toBe("DONE");
    expect(((await actedMenu.locator(".tcm-notice").textContent()) ?? "").trim()).toBe("Acts again next round");
    expect(await actedMenu.locator(".tcm-row").count()).toBe(0);
    expect(await targetingBanner(actor).count()).toBe(0);

    // Nothing moved anywhere: no dice, no damage, no activation, and — the claim of this tier —
    // no state change on EITHER client.
    const afterRefusal = serverState(ENC_FIRE);
    expect(afterRefusal.combatants[FIRE_TARGET.id]!.current.hp).toBe(FIRE_TARGET.hp);
    expect(afterRefusal.activation.turn.phase).toBe("idle");
    expect(afterRefusal.activation.activated).toEqual([ACTED_MECH.id, FIRE_TARGET.id]);
    await expectStateOnBoth(pages, ACTED_MECH, "activated");
    await expectStateOnBoth(pages, READY_MECH, "ready");
    // The acknowledgement's paired refusal (4.1 over D3): a refused action folds no activation, so
    // there is nothing to acknowledge — on EITHER client. (The room never saw this click, so there
    // is no round-trip to window these reads on; the ready unit's identical gesture below is the
    // control, and the refused unit's tokens are re-read after it.)
    expect(await ackCard(actor).count()).toBe(0);
    expect(await ackCard(observer).count()).toBe(0);

    // ── (2) NOW ALLOWED — the same player, the same gesture, on the READY mech ───────────────
    // The 2.2 affordance in the REAL DOM, which no descriptor-tier test can see: the menu reads live
    // off the previewed budget BEFORE any activation exists — READY, with both action diamonds full
    // (`ACTIONS_PER_TURN` is 2; the sheet's QUICK column used to read "2 LEFT").
    const readyMenu = await openCommandMenu(actor, READY_MECH.id);
    expect((await readyMenu.locator(".tcm-turn-line").innerText()).trim()).toBe("READY");
    expect(await readyMenu.locator(".tcm-head .tcm-dot.is-full").count()).toBe(2);
    const readyMount = await skirmishMount(actor, READY_MECH.id);
    expect(await readyMount.getAttribute("aria-disabled")).toBeNull();
    expect(await readyMount.getAttribute("class")).not.toContain("is-unavail");

    // The mount arms its weapon (targeting mode); a click on the target fires it.
    await readyMount.click();
    await targetingBanner(actor).waitFor({ timeout: 15000 });
    const target = await tokenScreenCentre(actor, FIRE_TARGET.id);
    await actor.mouse.click(target.x, target.y);

    // 4.1 — the acting player is TOLD their mech just took a turn they never asked for, and told it
    // by name. This is the affordance the tracker's first Risk exists for: with the activation gate
    // gone, clicking an ability on the wrong mech silently commits that mech's turn, and the
    // acknowledgement is what makes "silently" false.
    //
    // **This assertion MUST come first, before the server-state polls below, and the ordering is
    // load-bearing rather than stylistic.** The card is *transient by design* — it auto-dismisses
    // after `AUTO_DISMISS_MS` (4.2s) with nothing to click, which is the whole point of the
    // developer's ruling. The `serverState` waits that follow poll a real ws round-trip and can
    // comfortably burn longer than that, so reading the card after them races the dwell and fails
    // against a feature that is working perfectly. Measured, not guessed: with the dwell
    // temporarily raised to 300s and nothing else changed, this same flow passed 2/0 — so a red
    // here means the acknowledgement genuinely did not fire, not that the test was slow.
    await waitFor(async () => (await ackCard(actor).count()) > 0, "the acting player's auto-activation acknowledgement appears", {
      timeoutMs: 15000,
    });
    expect((await ackCard(actor).innerText()).trim()).toContain(READY_MECH.name);
    // 4.1's locality claim, asserted INSIDE the card's live window — the strong form. The actor's
    // card is on screen at this instant, which proves the fold has reached the client tier; the
    // observer showing none *right now* is therefore a real absence rather than a card that came
    // and went. The companion check after `waitStateOnBoth` below proves the complementary half
    // (the observer received and rendered this very fold); neither subsumes the other, because a
    // transient element can be missed by a late read and a late read is the only way to prove the
    // observer got the change at all.
    expect(await ackCard(observer).count()).toBe(0);

    // The shot RESOLVED — scripted d20=15 beat Evasion 8 and the 1d6 rolled 4 — and the server
    // recorded a real activation in front of it. Read off the room's own state, not a render.
    await waitFor(
      async () => serverState(ENC_FIRE).combatants[FIRE_TARGET.id]!.current.hp === FIRE_TARGET.hp - FIRE_DAMAGE,
      "the folded Skirmish's damage lands on the target",
      { timeoutMs: 15000 },
    );
    const afterGrant = serverState(ENC_FIRE).activation;
    expect(afterGrant.turn.phase).toBe("acting");
    expect(afterGrant.turn.phase === "acting" && afterGrant.turn.actor).toBe(READY_MECH.id);

    // THE CLAIM: the bystanding player's tracker flipped too. Same board, same ordering, and the
    // observer was never told about the click — only about its authoritative consequence.
    await waitStateOnBoth({ pages, unit: READY_MECH, expected: "active", label: "the auto-activation reaches BOTH players' turn trackers" });
    // …and 4.1's own locality claim, read AFTER that wait so it is not hollow: the observer has
    // provably received and rendered this very fold, and still shows no acknowledgement. It did not
    // activate anything, so it is not told that it did — its feedback is the chip and nothing else.
    expect(await ackCard(observer).count()).toBe(0);
    // …and the refused unit is still exactly where it was on both, so the flip is attributable.
    await expectStateOnBoth(pages, ACTED_MECH, "activated");
  }, 120000);

  test("dragging a READY mech's token folds the activation and flips the token's state on the OTHER player's browser — while the same player's already-acted mech will not drag at all", async () => {
    await setActive(ENC_DRAG);
    const actor = await openBoard(ACTOR_SLOT_NAME, ENC_DRAG, ENC_DRAG_NAME);
    const observer = await openBoard(OBSERVER_SLOT_NAME, ENC_DRAG, ENC_DRAG_NAME);
    const pages = { actor, observer };

    expect(serverState(ENC_DRAG).activation.turn.phase).toBe("idle");
    await expectStateOnBoth(pages, READY_MOVER, "ready");
    await expectStateOnBoth(pages, ACTED_MOVER, "activated");

    // ── (1) STILL REFUSED — the already-acted mech does not drag ─────────────────────────────
    // Refused CLIENT-side here, and that is the honest wall for this gesture: `canDrag` is
    // `canControl(c) && canPlayMove(c)`, and `canPlayMove` is `mayPlayMove` composed against
    // `previewIfControlled`, which declines to preview a unit that is not `"ready"` (D4/D7). The
    // token is never grabbed, so nothing reaches the wire at all.
    await dragOneCellRight(actor, ACTED_MOVER.id);
    expect(serverState(ENC_DRAG).combatants[ACTED_MOVER.id]!.pos).toEqual(squareCell(ACTED_MOVER.at.x, ACTED_MOVER.at.y));
    expect(serverState(ENC_DRAG).activation.turn.phase).toBe("idle");
    await expectStateOnBoth(pages, ACTED_MOVER, "activated");

    // ── (2) NOW ALLOWED — the identical helper, on the READY mech ────────────────────────────
    // This is also the control that makes the negative above non-hollow: same page, same gesture,
    // same code path — one moves, one does not.
    await dragOneCellRight(actor, READY_MOVER.id);

    await waitFor(
      async () => {
        // `Cell` is a square|hex union, so narrow on `grid` before reading the axes.
        const pos = serverState(ENC_DRAG).combatants[READY_MOVER.id]?.pos;
        return pos?.grid === "square" && pos.x === READY_MOVER.to.x && pos.y === READY_MOVER.to.y;
      },
      "the dragged token's authoritative move lands on the server",
      { timeoutMs: 15000 },
    );
    const afterDrag = serverState(ENC_DRAG).activation;
    expect(afterDrag.turn.phase).toBe("acting");
    expect(afterDrag.turn.phase === "acting" && afterDrag.turn.actor).toBe(READY_MOVER.id);

    // THE CLAIM, for the drag channel: one fold, one ordering, both browsers.
    await waitStateOnBoth({ pages, unit: READY_MOVER, expected: "active", label: "the drag's auto-activation reaches BOTH players' turn trackers" });
    // The refused unit never moved, on the server or on either tracker.
    expect(serverState(ENC_DRAG).combatants[ACTED_MOVER.id]!.pos).toEqual(squareCell(ACTED_MOVER.at.x, ACTED_MOVER.at.y));
    await expectStateOnBoth(pages, ACTED_MOVER, "activated");
  }, 120000);
});
