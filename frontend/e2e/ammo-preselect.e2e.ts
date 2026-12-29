/**
 * Flow — the **pre-target ammo selector**: the server-projected `choose` prompts a weapon would
 * raise (`ProjectedEncounterState.preRollChoices`) surface in the armed shot's controls
 * (`AttackAimControls.tsx`, rendered in the menu's fire card once the command menu's
 * Attack → Skirmish arms the weapon) as an inline ammo selector **before** the player clicks a target — an
 * ergonomic fast-path over the mid-resolution `choose` prompt, which stays the general fallback for
 * anyone who leaves the pick unset.
 *
 * The concrete carrier is Walking Armory (`t_walking_armory:1`'s thumper/shock/mag ammo choice on a
 * MAIN ranged attack) — the same talent `preRollChoices.integration.test.ts` and
 * `walkingArmoryPrompt.integration.test.ts` drive. Walking Armory is talent-borne overlay content,
 * not part of `SEED_OVERLAY`'s hand-modeled intrinsics, so this flow loads the REAL
 * `packs/core-rulebook` entry and injects it as a world-level fixture sidecar, never
 * touching `packs/core-rulebook` itself.
 *
 * **The whole ammo clause sits behind an opt-in rider.** RAW is "you **may** expend one charge to
 * apply one of the following", so `effects[0]` carries `requiresOptIn: true` /
 * `name: "walking_armory_expend"` / `optInDefault: false`, and the ammo `choose` is nested *inside*
 * that clause's own `effect[]`, not a sibling. The rider checkbox (`.skirmish-hud-optin`, the same
 * component `optin-rider.e2e.ts` drives for `t_stormbringer:1`) renders unticked by default, and the
 * gate is fail-closed: leaving it unticked means the nested ammo `choose` never runs at all, no
 * matter what's picked in the still-visible, still-independent ammo selector — the pick is inert
 * until the expenditure is accepted.
 *
 * Each encounter is a literal (non-`deployMech`) mech carrying `t_walking_armory:1` + a MAIN ranged
 * weapon, pre-activated, facing an adjacent **NPC** target. NPC-kind is deliberate: Brace (the
 * defender's reactive-defense offer) is gated `target.kind === "mech"` (`reactionRegistry.ts`), so
 * an NPC target sidesteps the unrelated Brace round-trip by construction rather than by an extra
 * `choices["brace:<id>"] = "decline"` entry. Combat resolves with scripted dice (a guaranteed to-hit
 * + a fixed damage die), never a real-dice hit/miss assertion.
 *
 *   - **`ammo-preselect`** — accept the opt-in rider, confirm the ammo selector (`.skirmish-hud-ammo`)
 *     is visible PRE-TARGET (before any board click), default state is unset ("ASK ME" pressed), pick
 *     Shock, click the target token, and assert: no mid-resolve `PromptModal` ever appears, the
 *     resolution completes in one round-trip, and the COMMS.app result card shows the chosen ammo's
 *     damage type (Shock → `override_attack_damage_type: "energy"`). That is the LOAD-BEARING key
 *     match: the projected `promptId` and the interpreter's resolve-time lookup key must be
 *     byte-equal, both derived from the atom's own `prompt` string.
 *   - **`ammo-fallback`** — accept the opt-in rider, leave the ammo selector unset, fire: the live
 *     mid-resolve `choose` prompt still fires, listing all three options; answering it completes the
 *     resolution normally.
 *   - **`ammo-declined`** — the RAW-default case: leave the opt-in rider unticked, still pick Shock
 *     in the (independently-rendered) ammo selector, fire, and assert the pick was inert: no ammo
 *     prompt is ever raised and the damage type stays the weapon's native kinetic. See the test body
 *     for how the absence claim gets a real window rather than being a hollow negative.
 *   - **`ammo-preselect-siege-wa`** — the SAME Walking Armory carrier, but ALSO carrying
 *     `t_siege_specialist:2` ahead of it in `pilotEffectIds` (the LOSING gather order, pinned — see
 *     the constant below) and armed with a Main-mount CANNON instead of a Rifle, with an adjacent
 *     NPC target inside Siege's disk-1 `for_each`. `t_siege_specialist:2`'s declared-phase
 *     `force_save` draws a d20 before the probe ever reaches Walking Armory's sibling `choose`, so
 *     if `previewAttackDeclaredChoice`'s probe dice source can't supply it, the preview THROWS, the
 *     broadcast silently drops the projection, and the ammo selector never renders at all —
 *     degrading to the live mid-resolution prompt with no visible sign anything went wrong. This
 *     case proves the selector renders PRE-TARGET anyway. Does not fire (see the test body for why).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { coreActionIdsFor, exportSidecar, parseOverlayEntry, scriptedDiceSource, type OverlayEntry } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { firePanel, gotoStage, loginAsGm, menuAction, openCommandMenu, targetingBanner } from "./steps";

const chrome = resolveChrome();

const PRESELECT_ENC = "ammo-preselect";
const FALLBACK_ENC = "ammo-fallback";
const DECLINED_ENC = "ammo-declined";
const SIEGE_WA_ENC = "ammo-preselect-siege-wa";
const MECH_NAME = "Bombardier";
const WEAPON_ID = "mw_rifle_e2e";
const WA_ID = "t_walking_armory:1";
const SIEGE_ID = "t_siege_specialist:2";
const CANNON_WEAPON_ID = "mw_cannon_e2e";

/** Load the REAL Walking Armory entry (never a hand-rolled mirror) and validate it through the same schema gate the integration tests use. */
function loadWalkingArmory(): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay/t_walking_armory-1.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`walking_armory entry failed the schema gate: ${gated.error}`);
  return gated.data;
}

/** The world-level fixture sidecar carrying the real WA entry — a test-only injection, never a `packs/core-rulebook` edit. */
const WA_SIDECAR_FILES = exportSidecar([loadWalkingArmory()], { id: "test-walking-armory-e2e", enriches: "core-rulebook" });

/**
 * Load the REAL Siege Specialist rank-2 entry off the shipped sidecar (never a hand-rolled mirror) —
 * the same content `previewAttackDeclaredChoice.test.ts`'s `loadRealSidecarEntry` drives.
 */
function loadSiegeSpecialist(): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay/t_siege_specialist-2.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`siege_specialist entry failed the schema gate: ${gated.error}`);
  return gated.data;
}

/** A SECOND, additive world-level sidecar carrying the real Siege Specialist entry — layered alongside `WA_SIDECAR_FILES` rather than folded into it, so the other encounters' single-carrier fixtures stay untouched. */
const SIEGE_SIDECAR_FILES = exportSidecar([loadSiegeSpecialist()], { id: "test-siege-specialist-e2e", enriches: "core-rulebook" });

/** Walking Armory's Ammo Case I as spawn freezes it: the talent offers a round only while the Case holds charges. */
const AMMO_CASE = {
  equippedSystems: [{ id: "ms_walking_armory_1", instanceId: "talentsystem:0", name: "Ammo Case", tags: [{ id: "tg_limited", val: 6 }] }],
  affordances: [{ key: "ms_walking_armory_1", source: { kind: "effect" as const, entityId: "ms_walking_armory_1" }, limited: { max: 6, pool: "ms_walking_armory_1" } }],
};

/** A literal (non-`deployMech`) Walking-Armory-carrying mech with one frozen MAIN ranged weapon. */
function attacker(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "mech",
    name: MECH_NAME,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, maxStructure: 4, maxStress: 4,
      allegiance: "pc",
      weapons: [{ id: WEAPON_ID, name: "Assault Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 }],
      pilotEffectIds: [WA_ID],
      ...AMMO_CASE,
      // A literal fixture (not `deployMech`) needs the action bar's frozen composite list stamped
      // explicitly, or Skirmish never renders.
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** An adjacent NPC-kind target — deliberately NOT a mech, so Brace's `target.kind === "mech"` eligibility gate (`reactionRegistry.ts`) never offers it, sidestepping the unrelated defender-side reactive-defense round-trip entirely (rather than pre-declining it). Zero evasion so the scripted d20 always hits. */
function target(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "npc",
    name: "Target Drone",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A 12×12 square encounter: the WA-carrying mech at (4,4), the NPC target adjacent at (5,4), attacker pre-ACTIVATED (so the flow never needs an extra ACTIVATE TURN click). */
function seededEncounter(id: string, title: string): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attacker("atk", 4, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target("tgt", 5, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/**
 * A `t_siege_specialist:2` + `t_walking_armory:1` mech carrying ONE Main-mount CANNON — the same
 * shape `previewAttackDeclaredChoice.test.ts`'s `arenaWithAdjacentTarget` drives. `pilotEffectIds`
 * order is the LOSING one, Siege before WA — do not "tidy" it to WA-first, which never exercises
 * the dice-drawing hazard at all.
 */
function siegeWaAttacker(id: string, x: number, y: number): Combatant {
  return {
    id,
    kind: "mech",
    name: MECH_NAME,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, maxStructure: 4, maxStress: 4,
      allegiance: "pc",
      weapons: [{ id: CANNON_WEAPON_ID, name: "Test Cannon", type: "Cannon", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 }],
      // ORDER IS LOAD-BEARING — the losing gather order. `freezePilotEffectIds` builds this
      // unsorted off `Object.entries(pilot.talents)`, so a real pilot's order is arbitrary data.
      // Siege processed FIRST makes its declared-phase `force_save` draw a d20 BEFORE traversal
      // ever reaches Walking Armory's sibling `choose` — the shape that throws if the probe's dice
      // source can't supply that draw.
      pilotEffectIds: [SIEGE_ID, WA_ID],
      ...AMMO_CASE,
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A 12×12 square encounter mirroring `seededEncounter` above, but with `siegeWaAttacker` at (4,4) and the adjacent NPC target at (5,4) — squarely inside Siege's disk-1 `for_each`, so its `force_save` actually fires. */
function seededSiegeWaEncounter(id: string, title: string): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: siegeWaAttacker("atk", 4, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: target("tgt", 5, 4) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "atk" })).state;
  return s;
}

/** The one frozen weapon's name on `encounterId`'s attacker (the Siege+WA carrier fires a Cannon, the rest a Rifle). */
function weaponName(encounterId: string): string {
  return encounterId === SIEGE_WA_ENC ? "Test Cannon" : "Assault Rifle";
}

/** The generic resolution PROMPT window (`PromptModal`), located the same way `reaction-direction.e2e.ts` does. */
function promptModal(page: Awaited<ReturnType<Stack["newPage"]>>) {
  return page.locator('[role="dialog"][aria-label="resolution prompt"]');
}

describe.skipIf(chrome === null)("COMBAT.app pre-target ammo selector (ammo-preselect-inspector Phase 2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      // First value = the to-hit d20 (attackBonus 2 + evasion 0 ⇒ total 17: a comfortable hit,
      // deliberately kept UNDER 20 — this engine crits whenever `total >= 20`, not just on a
      // natural 20, and a crit would double the damage-dice draw this 2-value script doesn't
      // budget for). Second value = the 1d6 damage die. Shock's own
      // splash rider is a flat `extra_damage` (no dice), and there's no adjacent third party to
      // catch it here, so no extra draw is needed.
      diceFor: () => scriptedDiceSource([15, 3]),
      encounters: {
        [PRESELECT_ENC]: { snapshot: { state: seededEncounter(PRESELECT_ENC, "Ammo Preselect") } },
        [FALLBACK_ENC]: { snapshot: { state: seededEncounter(FALLBACK_ENC, "Ammo Fallback") } },
        [DECLINED_ENC]: { snapshot: { state: seededEncounter(DECLINED_ENC, "Ammo Declined") } },
        [SIEGE_WA_ENC]: { snapshot: { state: seededSiegeWaEncounter(SIEGE_WA_ENC, "Ammo Preselect Siege+WA") } },
      },
      sidecars: [
        { name: "test-walking-armory-e2e", files: WA_SIDECAR_FILES },
        { name: "test-siege-specialist-e2e", files: SIEGE_SIDECAR_FILES },
      ],
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to the combat surface as the GM and arm the pre-activated mech's Skirmish from its command
   * menu: the one frozen weapon arms with the row (targeting mode), and the fire card carries the
   * armed shot's controls (the opt-in rider checkbox and the ammo selector, the chooser's own markup).
   * No sheet window is opened (it would cover the board beside the menu); the wide viewport keeps the centred board
   * clear of the docked menu.
   */
  async function openArmedSkirmish(encounterId: string, boardTitle: string) {
    const page = await stack.newPage();
    const CELL = 40;
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, encounterId);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150); // let the one-time board centring settle
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(encounterId).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const cellCenter = (gx: number, gy: number) => ({ x: wrap.x + view.x + gx * CELL + CELL / 2, y: wrap.y + view.y + gy * CELL + CELL / 2 });

    // Already ACTIVATED by the seed — the menu agrees (YOUR TURN, not READY) before arming.
    const menu = await openCommandMenu(page, "atk");
    expect(await menu.locator(".tcm-turn-line").innerText()).toBe("YOUR TURN");

    // Arm the one frozen weapon: the Skirmish row's weapon arms at once.
    await menuAction(page, "atk", ["Attack", "Skirmish", weaponName(encounterId)]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const panel = firePanel(page);
    await panel.waitFor({ timeout: 8000 });
    expect(await panel.locator(".tcm-row.is-selected").count()).toBe(1);

    return { page, panel, cellCenter };
  }

  test("the ammo selector is visible pre-target; picking Shock suppresses the live prompt and the result card shows energy damage", async () => {
    const { page, panel, cellCenter } = await openArmedSkirmish(PRESELECT_ENC, "Ammo Preselect");

    // The ammo `choose` lives inside the opt-in-gated clause (`requiresOptIn: true` /
    // `optInDefault: false`) — accept the expenditure first, or the nested `choose` never runs no
    // matter what gets picked below. This test's subject is the ammo mechanism, not the gate; the
    // declined path has its own test further down.
    const optIn = panel.locator(".skirmish-hud-optin input[type='checkbox']").first();
    await optIn.waitFor({ timeout: 8000 });
    expect(await optIn.isChecked()).toBe(false); // RAW default: unticked ("you may expend...")
    await optIn.check();
    expect(await optIn.isChecked()).toBe(true);

    // PRE-TARGET: the ammo selector is already up, before any board click — the server projection,
    // discovered off the armed weapon (`weaponInstanceKey`-keyed both server- and client-side).
    const ammo = panel.locator(".skirmish-hud-ammo");
    await ammo.waitFor({ timeout: 8000 });
    const shockBtn = ammo.getByRole("button", { name: "Shock" });
    await shockBtn.waitFor({ timeout: 5000 });

    // Default is unset ("ASK ME" pressed) — opt-in per shot, no sticky memory.
    const askMeBtn = ammo.getByRole("button", { name: "ASK ME" });
    expect(await askMeBtn.getAttribute("aria-pressed")).toBe("true");

    // Pick Shock.
    await shockBtn.click();
    await ammo.locator(".skirmish-hud-ammo-opt.is-sel", { hasText: "Shock" }).waitFor({ timeout: 5000 });
    expect(await askMeBtn.getAttribute("aria-pressed")).toBe("false");

    // The COMMS feed is Game-scoped and oldest-first, so read the card at index `priorCards` (the
    // one THIS attack lands), never `.first()`, which is whatever an earlier test resolved.
    const feed = page.locator(".comms-feed");
    const priorCards = await feed.locator(".comms-line-resolution").count();

    // Fire at the target token — the ordinary click-to-target gesture, unchanged.
    const t = cellCenter(5, 4);
    await page.mouse.click(t.x, t.y);

    // The resolution completed in one round-trip — the result card lands in the COMMS.app feed.
    const card = feed.locator(".comms-line-resolution").nth(priorCards);
    await card.waitFor({ timeout: 15000 });

    // No mid-resolve prompt window ever appeared — the preselected answer suppressed it
    // (LOAD-BEARING: the projected promptId and the interpreter's resolve-time lookup key matched).
    expect(await promptModal(page).count()).toBe(0);

    // The chosen ammo's damage type shows on the card (Shock → `override_attack_damage_type: "energy"`):
    // on the collapsed glance as the damage figure's type code, and in the breakdown's DAMAGE row.
    expect(await card.locator(".ac-toggle .ac-dmg-type").allInnerTexts()).toContain("ENG");
    expect(((await card.locator(".ac-breakdown").textContent()) ?? "").toLowerCase()).toContain("energy");

    await page.close();
  }, 45000);

  test("fallback: leaving the ammo selector unset still raises the live mid-resolve prompt (the shipped 46561e54 path)", async () => {
    const { page, panel, cellCenter } = await openArmedSkirmish(FALLBACK_ENC, "Ammo Fallback");

    // This test's subject is the ammo FALLBACK, which only exists at all once the expenditure is
    // accepted — accept the rider first (same reasoning as the preselect test above).
    const optIn = panel.locator(".skirmish-hud-optin input[type='checkbox']").first();
    await optIn.waitFor({ timeout: 8000 });
    expect(await optIn.isChecked()).toBe(false);
    await optIn.check();
    expect(await optIn.isChecked()).toBe(true);

    // The selector is present but deliberately left untouched (still "ASK ME").
    await panel.locator(".skirmish-hud-ammo").waitFor({ timeout: 8000 });

    // Count before firing so the completion witness below is THIS attack's card, not an earlier test's.
    const feed = page.locator(".comms-feed");
    const priorCards = await feed.locator(".comms-line-resolution").count();

    const t = cellCenter(5, 4);
    await page.mouse.click(t.x, t.y);

    // The live prompt fires — the general fallback path.
    const modal = promptModal(page);
    await modal.waitFor({ timeout: 15000 });
    expect(await modal.locator(".pm-opts .pm-opt").count()).toBe(3);
    await modal.getByRole("button", { name: "Thumper" }).click();

    // Answering it completes the resolution normally.
    await feed.locator(".comms-line-resolution").nth(priorCards).waitFor({ timeout: 15000 });
    await modal.waitFor({ state: "detached", timeout: 10000 });

    await page.close();
  }, 45000);

  test("declined: leaving the opt-in rider unticked makes the (still-picked) ammo selection inert — no ammo prompt, damage stays the weapon's native kinetic", async () => {
    const { page, panel, cellCenter } = await openArmedSkirmish(DECLINED_ENC, "Ammo Declined");

    // Leave the rider unticked — the RAW default a player who touches nothing gets.
    const optIn = panel.locator(".skirmish-hud-optin input[type='checkbox']").first();
    await optIn.waitFor({ timeout: 8000 });
    expect(await optIn.isChecked()).toBe(false);

    // Still pick Shock in the (independently-rendered) ammo selector — the point is that this pick
    // is inert, not that the selector is hidden or disabled.
    const ammo = panel.locator(".skirmish-hud-ammo");
    await ammo.waitFor({ timeout: 8000 });
    const shockBtn = ammo.getByRole("button", { name: "Shock" });
    await shockBtn.waitFor({ timeout: 5000 });
    await shockBtn.click();
    await ammo.locator(".skirmish-hud-ammo-opt.is-sel", { hasText: "Shock" }).waitFor({ timeout: 5000 });

    // The COMMS feed is Game-scoped (every encounter this Game has ever resolved, oldest-first) — the
    // two earlier tests in this file already wrote resolution cards into it, so capture the count
    // BEFORE firing and wait for a genuinely NEW one, not just "a card exists" (which would already
    // be true from a prior test and prove nothing about this attack).
    const feed = page.locator(".comms-feed");
    const priorCards = await feed.locator(".comms-line-resolution").count();

    // Fire at the target token — the ordinary click-to-target gesture, unchanged.
    const t = cellCenter(5, 4);
    await page.mouse.click(t.x, t.y);

    // ESTABLISH THE WINDOW before asserting any absence (hollow-negative guard, CLAUDE.md's
    // "assertion races" (c)). The witness here is a NEW resolution card landing at all: this
    // fixture's target is NPC-kind (no Brace offer, per the header comment), and the ONLY thing that
    // can raise a blocking mid-resolve prompt on this attack is the walking-armory ammo `choose`
    // itself (`ammo-fallback`'s test proves it blocks completion until answered — nothing in this
    // flow answers a modal here). So a new card landing is only possible if no prompt was ever raised
    // in the first place; had the gate leaked and the ammo choose fired anyway, this `waitFor` would
    // time out rather than let the assertions below run vacuously.
    await waitFor(async () => (await feed.locator(".comms-line-resolution").count()) > priorCards, "a NEW resolution card for this (declined-rider) attack landing in the COMMS feed", { timeoutMs: 15000 });

    // Inside that window: no ammo (or any other) prompt was ever raised...
    expect(await promptModal(page).count()).toBe(0);

    // ...and the damage type stayed the weapon's own native kinetic — the pick never applied. Read
    // only the just-landed (last) card, not the whole accumulated feed text: the glance's type code
    // and the whole card's text, breakdown included (`textContent` reads it while collapsed).
    const card = feed.locator(".comms-line-resolution").last();
    const codes = await card.locator(".ac-toggle .ac-dmg-type").allInnerTexts();
    expect(codes).toContain("KIN");
    expect(codes).not.toContain("ENG");
    const text = ((await card.textContent()) ?? "").toLowerCase();
    expect(text).toContain("kinetic");
    expect(text).not.toContain("energy");

    await page.close();
  }, 45000);

  /**
   * This test does NOT fire — it only proves the selector's PRE-TARGET visibility, deliberately
   * stopping short of the click-to-target gesture. Firing would additionally raise Siege's own
   * LIVE `move_toward:A` direction prompt (a `"direction"`-answered `needs_decision`): its
   * declared-phase self-push is orthogonal to Walking Armory's ammo choose, this suite has no
   * worked browser example for that interaction, and getting it wrong risks exactly the "silently
   * halts on a pending prompt" trap `CLAUDE.md`'s e2e section names for Lock On. The ammo
   * selector's rendering is independent of both the opt-in rider state (the `ammo-declined` test
   * above shows it renders either way) and of firing at all, so this assertion needs neither.
   *
   * For reference, the live attack on this fixture draws exactly 3 dice: 1d20 (Siege's
   * `force_save`), 1d20 (to-hit), 1d6 (Cannon damage — Shock's splash rider is a flat
   * `extra_damage`, no die).
   */
  test("siege+WA case: the ammo selector renders pre-target even with t_siege_specialist:2 gathering FIRST (the losing pilotEffectIds order)", async () => {
    const { page, panel } = await openArmedSkirmish(SIEGE_WA_ENC, "Ammo Preselect Siege+WA");

    // PRE-TARGET: up before any board click, proving `previewAttackDeclaredChoice` crossed Siege's
    // dice-drawing `force_save` instead of throwing. A probe dice source that can't supply that
    // draw throws `scriptedDiceSource: exhausted after 0 draw(s)`, and the projection then silently
    // drops the whole selector.
    const ammo = panel.locator(".skirmish-hud-ammo");
    await ammo.waitFor({ timeout: 8000 });

    // No mid-resolve prompt is up yet either — confirms this is the pre-target selector, not the
    // live fallback prompt rendered early by some other path.
    expect(await promptModal(page).count()).toBe(0);

    // The full, correct option set — the SAME [thumper, shock, mag] the single-carrier
    // `ammo-preselect` case above asserts, proving Siege's presence didn't truncate or corrupt
    // Walking Armory's own projected options.
    await ammo.getByRole("button", { name: "Thumper" }).waitFor({ timeout: 5000 });
    expect(await ammo.getByRole("button", { name: "Shock" }).isVisible()).toBe(true);
    expect(await ammo.getByRole("button", { name: "Mag" }).isVisible()).toBe(true);

    // EXACTLY ONE prompt row. This is the visible face of `previewAttackDeclaredChoice`'s
    // first-halt-wins contract, and it's the assertion that would catch Siege's clause
    // contributing a SPURIOUS second row rather than being crossed silently — a count of
    // ammo buttons alone can't distinguish "one correct prompt" from "one correct prompt
    // plus a junk one".
    expect(await ammo.locator(".skirmish-hud-ammo-row").count()).toBe(1);

    // `.skirmish-hud-ammo-opt` is FOUR, not three: the row renders an "ASK ME" button (the unset
    // default) followed by one button per projected option — `AttackAimControls.tsx` emits ASK ME
    // before the `prompt.options.map`. Counting the three options alone is the easy mistake here.
    expect(await ammo.locator(".skirmish-hud-ammo-opt").count()).toBe(4);

    // Default is unset — "ASK ME" is the selected option, matching every other case in this
    // file (opt-in per shot, no sticky memory). Siege's presence must not pre-pick an ammo.
    expect(await ammo.locator(".skirmish-hud-ammo-opt.is-sel", { hasText: "ASK ME" }).count()).toBe(1);

    await page.close();
  }, 45000);
});
