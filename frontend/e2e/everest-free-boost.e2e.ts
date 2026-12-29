/**
 * Flow — the Everest's **free Boost** on the real token command menu (`token-command-menu` Phase 4
 * retired the sheet's action bar). Everything below is a claim about what a GM/player actually SEES
 * and can CLICK, which is exactly the tier the engine proofs cannot stand in for.
 *
 * **Why the browser tier is load-bearing here, specifically.** The core BOOST row's
 * `ActionDescriptor.cost` reads `"Free"` while an earmark is held. A correct derivation can be
 * displayed NOWHERE if the render never reads it: the Everest's Boost row unchanged before and after
 * Power Up while it promises a Quick action it will not spend. A green `actionRegistry.test.ts` is
 * structurally incapable of catching that. On the menu the Boost row's one cost slot
 * (`commandMenu.ts`'s `diamondsFor(view.cost)` → `TokenCommandMenu.tsx`'s `CostSlot`) is what this
 * flow pins: one diamond (`aria-label="costs 1"`) while Boost is a Quick action, the FREE chip
 * (`aria-label="free"`, `.tcm-free`) while the earmark is held.
 *
 * **What each test proves:**
 *   1. `one-boost-row` — the Everest's menu carries EXACTLY ONE Boost affordance across its five
 *      group cards, and the "Boost (Hyperspec Fuel Injector)" duplicate is gone. Paired with the
 *      Power Up protocol row still being present and live, so a retirement that took the grant with
 *      it reddens too.
 *   2. `power-up` — pressing Power Up (Mech System) flips the CORE Boost row's cost to FREE; the
 *      first Boost then costs no action point and the cost reverts to one diamond; a SECOND Boost
 *      costs one. STILL one Boost row throughout.
 *
 * **The shape this flow now exercises (`authored-action-overrides` Phase 2.2, developer ruling
 * 2026-08-27).** The grant fires in two places: a `turn_start` trigger on
 * `everest_hyperspec_fuel_injector_boost` gated on `has_status "Power Up"` (RAW's per-turn cadence),
 * and a second `action` clause on `everest_hyperspec_fuel_injector` itself covering the activation
 * turn the trigger has already missed. **This flow drives the ACTIVATION site**, because that is the
 * one a player reaches with a click. The turn-start site and the idempotency guard between the two
 * are proven at the room tier (`backend/src/encounterRoom.test.ts`'s "EncounterRoom — Power Up"),
 * where a real turn boundary can be driven; a browser re-run would exercise the identical referee
 * chain through more moving parts.
 *
 * Power Up is no longer seeded with a raw `apply_status`, as it was before 2.2 — the protocol row is
 * clicked, which is both the real player path and the only path that reaches the activation-site
 * grant (the guard deliberately declines to grant when the status arrived out of band).
 *
 * Discrimination is mutation-established, on genuine rebuilds, and the two mutations redden
 * DIFFERENT assertions — which is what rules out "both tests happen to pass for one shared reason":
 *
 *   - Inverting `earmarkedBadge`'s `costEarmarked` branch (`unitActions.tsx`) reddened **test 2
 *     only**, at the badge `waitFor` (the original defect — derivation intact, no render site
 *     reading it). Test 1 stayed green. (Measured on the retired sheet badge; the menu's cost slot
 *     reads `view.cost` directly, so the menu-side mutation is making `diamondsFor` ignore "Free".)
 *   - Re-authoring `everest_hyperspec_fuel_injector_boost`'s shipped clause back to
 *     `kind: "action"` reddens **test 1** at its count assertion and **test 2** at its own count
 *     assertion — and only there: test 2's badge assertions, which sit ABOVE it, still pass. So the
 *     duplicate-row mutation cannot be what carries the badge claim, and the badge mutation cannot
 *     be what carries the row-count claim.
 *
 * Both reds are one assertion deep — each aborts at its first failing wait/expect.
 *
 * The *earmark's verb scoping* ("the free use cannot be spent on a Skirmish") is deliberately NOT
 * re-driven here — it is proven from the same single grant at the engine tier, in
 * `packages/rules/src/encounter/everestFreeBoost.reachability.test.ts`, against the same real chassis
 * and the same real shipped clause. A browser re-run would exercise the identical reducer through
 * more moving parts and prove nothing additional.
 *
 * **Traps closed:**
 *   - **Real chassis, real shipped clause.** The mech is a real `deployMech` off
 *     `loadCoreCompendium()` — nothing injects `frameEffectIds`. The overlay is the REAL
 *     `packs/core-rulebook/sidecar` read off disk (`bootStack`'s `InMemoryWorldStore` does NOT
 *     auto-load it). Without it, the Everest clauses resolve against a bare `SEED_OVERLAY` and
 *     every row assertion below would pass or fail for the wrong reason.
 *   - **Every outcome read is AUTHORITATIVE** (`stack.world.resolveEncounter`), never feed text.
 *   - **`waitFor` on every websocket-settled read** — never a bare read after a click.
 *   - **The "no point spent" claim has a window.** Asserting `actions === 2` right after a click is
 *     also true one millisecond before anything happened. Each such assertion is made only after
 *     waiting on an independent positive witness that the Boost genuinely resolved — the move
 *     budget growing by the mech's Speed.
 *   - **No dice.** Boost is a pure reducer command, and both Everest clauses hold only status/grant
 *     atoms, so nothing here draws — `bootStack` is given no `diceFor`.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { deployMech } from "../src/lib/encounter/deploy";
import type { Stack } from "./harness";
import { bootStack, npcPack, resolveChrome, waitFor, readCoreRulebookSidecar } from "./harness";
import type { Locator, Page } from "playwright-core";
import { commandMenu, gotoStage, loginAsGm, menuAction, menuCard, menuRow } from "./steps";

const chrome = resolveChrome();

const EVEREST = "mf_standard_pattern_i_everest";
const MECH_NAME = "Groundhog";
const MECH_ID = "ever";
/** The RETIRED duplicate row's exact display name — asserted ABSENT, per Phase 2.2. */
const HYPERSPEC_ROW = "Boost (Hyperspec Fuel Injector)";
/** The Power Up protocol row — `core_system.active_name` in `frames.json`. */
const POWER_UP_ROW = "Power Up";

const ROWS_ENC = "everest-boost-rows";
const GRANT_ENC = "everest-boost-grant";

/** Clear of the menu's top-left dock (the flow never clicks the board, but the token stays visible). */
const MECH_POS = { x: 4, y: 4 };
/** The bone-stock Everest's Speed — asserted against the real base below, never assumed by a selector. */
const EVEREST_SPEED = 4;

/** A real level-2 pilot in a bone-stock GMS Everest — no talents, no systems, no injected ids. */
function everestPilot(): PilotData {
  return {
    id: "p1",
    callsign: MECH_NAME,
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: MECH_NAME, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: "gm",
  };
}

/**
 * A 12x12 square encounter holding the real Everest, placed and ACTIVATED. Power Up is NOT seeded —
 * the flow presses the protocol row, which is both the real player path and the only one that
 * reaches the activation-site grant.
 */
function seededEncounter(id: string, title: string): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: everestPilot(), mechIdx: 0, compendium, combatantId: MECH_ID });
  if (!d.ok) throw new Error(`deployMech failed: ${d.error}`);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: MECH_ID, to: { grid: "square", x: MECH_POS.x, y: MECH_POS.y } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: MECH_ID })).state;
  // The whole flow rests on the chassis minting the carrier ids itself. If it ever stops, every
  // assertion below would fail as an opaque selector timeout instead of naming the real cause.
  const mech = s.combatants[MECH_ID]!;
  for (const id of ["everest_hyperspec_fuel_injector", "everest_hyperspec_fuel_injector_boost"]) {
    if (!(mech.base.frameEffectIds ?? []).includes(id)) throw new Error(`the real Everest chassis no longer mints ${id}`);
  }
  if (mech.base.speed !== EVEREST_SPEED) throw new Error(`Everest speed drifted to ${mech.base.speed}; the boost-move head assertion below names ${EVEREST_SPEED}`);
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app — the Everest's free Boost row (authored-action-overrides 1.4 + 2.4)", () => {
  let stack: Stack;

  /** The acting mech's live budget, off the AUTHORITATIVE server snapshot. */
  const budget = (enc: string) => {
    const turn = stack.world.resolveEncounter(enc).state.activation.turn;
    return turn.phase === "acting" ? turn.budget : null;
  };

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [ROWS_ENC]: { snapshot: { state: seededEncounter(ROWS_ENC, "Everest Boost Rows") } },
        [GRANT_ENC]: { snapshot: { state: seededEncounter(GRANT_ENC, "Everest Boost Grant") } },
      },
      sidecars: [{ name: "core-rulebook-shipped", files: readCoreRulebookSidecar() }],
      // The purchased NPC fixture. It is staged because the harness mirrors production, which
      // carries this pack — NOT because omitting it would blank the sidecar. Since
      // `decisions/0135`'s 2026-09-03 amendment an unresolvable `npcf_*` id is skipped BY ITSELF
      // and reported (`sidecarLoadReport`, `lvtt world sidecars`), so omitting the fixture would
      // now cost only those entries, not the whole pack. Keep staging it: these flows assert on
      // content that needs it (main-e2e-standing-reds-2026-09 item 8; harness.ts's npcPack doc).
      // The pack fix is about the compendium the server validates against, not the sidecar's own
      // name — applies here even though this flow serves it under "core-rulebook-shipped".
      packs: [npcPack()],
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** The menu's five group cards, where every Boost affordance (core or granted) would sit. */
  const GROUPS = ["attack", "hack", "maneuver", "equipment", "system"] as const;

  /** A row on `card` whose label reads `text` (case-insensitive substring). */
  const rowsLabelled = (card: Locator, text: RegExp) => card.locator(".tcm-row").filter({ has: card.page().locator(".tcm-label", { hasText: text }) });

  type Group = (typeof GROUPS)[number];

  /** The group card the Everest's menu shows now, or null (its root, or a card below a group). */
  async function activeGroup(page: Page): Promise<Group | null> {
    const screen = await menuCard(commandMenu(page, MECH_ID)).getAttribute("data-screen", { timeout: 1000 }).catch(() => null);
    return GROUPS.find((g) => g === screen) ?? null;
  }

  /**
   * Open `group`'s card on the Everest's menu and return it, mounted. A menu already on that card
   * stays there: backing out to the root and drilling in again reads the same rows, a card slide
   * later.
   */
  async function groupCard(page: Page, group: Group): Promise<Locator> {
    if ((await activeGroup(page)) !== group) await menuAction(page, MECH_ID, [group]);
    const card = menuCard(commandMenu(page, MECH_ID), group);
    await card.waitFor({ timeout: 8000 });
    return card;
  }

  /**
   * For each of `texts`, every row across the five group cards whose label reads it, counted card by
   * card in one pass. The card the menu is on is counted first, and `last` last, so the step after
   * can read that card where it stands.
   */
  async function countRowsEverywhere(page: Page, texts: RegExp[], last: Group): Promise<number[]> {
    const first = await activeGroup(page);
    const order = [...new Set([...(first ? [first] : []), ...GROUPS.filter((g) => g !== last), last])];
    const counts = texts.map(() => 0);
    for (const g of order) {
      const card = await groupCard(page, g);
      for (const [i, text] of texts.entries()) counts[i]! += await rowsLabelled(card, text).count();
    }
    return counts;
  }

  /**
   * Drive to the combat surface as the GM. The pre-activated Everest's command menu shows unasked
   * (the active unit's); the sheet is never opened, since it would cover the board beside the menu.
   */
  async function openBoard(encounterId: string, boardTitle: string) {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, encounterId);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    return { page };
  }

  /**
   * The core BOOST row on the Maneuver card (row id `boost`), and its one cost slot. Selected by row
   * id, so a Hyperspec duplicate (a granted row, its own id) could never be what this resolves to:
   * the count assertions are what would report one.
   */
  async function coreBoost(page: Page) {
    await groupCard(page, "maneuver");
    const menu = commandMenu(page, MECH_ID);
    const row = menuRow(menu, "maneuver", "boost");
    await row.waitFor({ timeout: 8000 });
    return { menu, row, cost: row.locator(".tcm-cost") };
  }

  /** The Power Up protocol row on the Mech System card. */
  async function powerUpRow(page: Page): Promise<Locator> {
    const row = rowsLabelled(await groupCard(page, "system"), new RegExp(`^\\s*${POWER_UP_ROW}\\s*$`, "i"));
    await row.first().waitFor({ timeout: 8000 });
    return row;
  }

  test("EXACTLY ONE Boost affordance: the 'Boost (Hyperspec Fuel Injector)' duplicate row is gone, and Power Up is still there to grant against it", async () => {
    const { page } = await openBoard(ROWS_ENC, "Everest Boost Rows");

    // THE DELIVERABLE. Before Phase 2.2 an Everest showed two Boost rows and this read 2; the flow
    // pinned it there on purpose so whoever retired the duplicate got a red naming the assertion.
    // Counted across all five group cards (a granted duplicate would sit under Mech System, not
    // Maneuver).
    // Both counts come off one pass over the cards, which ends on Maneuver for the core row below.
    const [boostRows, hyperspecRows] = await countRowsEverywhere(page, [/boost/i, new RegExp(HYPERSPEC_ROW.replace(/[()]/g, "\\$&"), "i")], "maneuver");
    expect(boostRows).toBe(1);
    expect(hyperspecRows).toBe(0);
    // …and the one that remains is the CORE row, offerable, not a leftover advisory husk.
    const { menu, row: boost, cost } = await coreBoost(page);
    expect(await boost.getAttribute("aria-disabled")).toBeNull();

    // With no earmark held, the core BOOST row costs one diamond and makes no free-cost claim — the
    // negative half of the cost contrast the next test completes. (The retired sheet row's `SPD 4`
    // badge has no per-row menu twin; the Speed a Boost grants reads on the menu head, `(+4 ◆)`.)
    expect(await cost.getAttribute("aria-label")).toBe("costs 1");
    expect(await cost.locator(".tcm-free").count()).toBe(0);
    expect(((await menu.locator(".tcm-head .tcm-boost").textContent()) ?? "").trim()).toBe(`(+${EVEREST_SPEED} ◆)`);

    // The paired half: the retirement removed the DUPLICATE, not the capability. Power Up is still
    // a real, live, pressable Protocol row — a GM-adjudicated husk reads `aria-disabled` — so a 2.2
    // that had deleted the grant along with the row reddens here.
    const powerUp = await powerUpRow(page);
    expect(await powerUp.count()).toBe(1);
    expect(await powerUp.getAttribute("aria-disabled")).toBeNull();
    expect(await powerUp.locator(".tcm-cost").getAttribute("aria-label")).toBe("protocol");

    await page.close();
  }, 60000);

  test("pressing Power Up makes the CORE Boost row read FREE, the first Boost costs no action point, and the second does", async () => {
    const { page } = await openBoard(GRANT_ENC, "Everest Boost Grant");

    // Power Up has not been pressed yet — the core row is an ordinary Quick Boost (one diamond).
    // Establishes that the flip below is caused by the CLICK, not by anything the fixture seeded.
    expect(await (await coreBoost(page)).cost.getAttribute("aria-label")).toBe("costs 1");

    await menuAction(page, MECH_ID, ["Mech System", POWER_UP_ROW]);

    // AUTHORITATIVE witnesses that the activation landed, independent of anything rendered: the
    // scene-long status is up, and the protocol inflated no raw action budget.
    await waitFor(
      () => stack.world.resolveEncounter(GRANT_ENC).state.combatants[MECH_ID]!.statuses.some((st) => st.name === "Power Up"),
      "Power Up applied its scene-long status",
      { timeoutMs: 10000 },
    );
    expect(budget(GRANT_ENC)!.actions).toBe(2);

    // THE COST — the assertion the whole browser tier exists for. If the core row's `cost` becomes
    // "Free" but the menu never reads it, this slot still shows one diamond.
    const { cost } = await coreBoost(page);
    await waitFor(async () => (await cost.getAttribute("aria-label")) === "free", "the core BOOST row's cost reflects the held earmark", { timeoutMs: 10000 });
    expect(((await cost.locator(".tcm-free").textContent()) ?? "").trim()).toBe("FREE");

    // Still ONE Boost row — the grant did not mint a second affordance on its way in.
    expect(await countRowsEverywhere(page, [/boost/i], "maneuver")).toEqual([1]);

    // The free Boost: fire the CORE row and prove the point was not charged.
    const moveBefore = budget(GRANT_ENC)!.move;
    await menuAction(page, MECH_ID, ["Maneuver", "boost"]);
    // The WINDOW for the "no point spent" claim: wait on an independent positive witness that the
    // Boost genuinely resolved (the move budget grew by Speed) before reading the action count —
    // `actions === 2` is also true one millisecond after the click, before anything has happened.
    await waitFor(() => (budget(GRANT_ENC)?.move ?? 0) === moveBefore + EVEREST_SPEED, "the free Boost granted real movement", { timeoutMs: 10000 });
    expect(budget(GRANT_ENC)!.actions).toBe(2);

    // And the cost reverts the moment the single free use is consumed — the row stops advertising
    // a discount it can no longer honour.
    const after = await coreBoost(page);
    await waitFor(async () => (await after.cost.getAttribute("aria-label")) === "costs 1", "the cost reverts to one diamond once the free use is spent", { timeoutMs: 10000 });

    // The refusal half: RAW's free action also grants a bonus USE, so a second Boost is legal — but
    // it costs a point, because the earmark paid for exactly one.
    const moveBefore2 = budget(GRANT_ENC)!.move;
    await menuAction(page, MECH_ID, ["Maneuver", "boost"]);
    await waitFor(() => (budget(GRANT_ENC)?.move ?? 0) === moveBefore2 + EVEREST_SPEED, "the second Boost also granted movement", { timeoutMs: 10000 });
    expect(budget(GRANT_ENC)!.actions).toBe(1);

    await page.close();
  }, 60000);
});
