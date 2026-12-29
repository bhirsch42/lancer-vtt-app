/**
 * Flow — a mech's **Barrage from the token command menu** (`token-command-menu` Phase 4; the sheet's
 * inline `BarrageChooser` it used to drive is gone from the mech sheet): **roll-as-you-assign**
 * Barrage. Attack → Barrage picks two mounts and the confirm goes straight into targeting mode on
 * the first fireable weapon; a click on a target on the board resolves that ONE shot
 * (`request_barrage`), the next unfired weapon auto-selects, and the menu's fire card
 * (`firePanel`) lists the committed weapons, fired ones struck (`is-used`), with its exit button
 * (CANCEL / STOP FIRING + CONVERTS TO SKIRMISH / END BARRAGE EARLY) — all read from the synced
 * mid-Barrage lock once the first shot lands. **There is no FIRE button** — each board click fires
 * a shot.
 *
 * Three assertions, each on its own seeded encounter + page (no cross-test interference):
 *   - **two-weapon Barrage** (`barrage-duo`) — the attacker is `ready` (the menu reads READY; the
 *     first shot folds its activation). Pick both rifles, confirm, click the adjacent target → the
 *     server's lock opens, Rifle A is struck and Rifle B auto-selects. Click the second target → the
 *     lock auto-closes on the two-weapon cap: targeting mode ends and the menu lands on Attack with
 *     Barrage struck. Screenshots the armed fire card.
 *   - **stop-after-one** (`barrage-abandon`) — fire one rifle at the lone target → the exit reads
 *     STOP FIRING, CONVERTS TO SKIRMISH (one mount fired) → click it → the lock closes and the room
 *     re-prices the Barrage as a Skirmish (one action back, Skirmish used, Barrage not). (The sheet's
 *     END BARRAGE here sent `end_barrage`; the menu's one-mount exit converts instead. END BARRAGE
 *     EARLY — the plain close — is offered only once both mounts fired: the rider case witnesses it.)
 *   - **rider-as-3rd-shot** (`barrage-rider`) — a mech with `mount0 = { Main "Assault Rifle", Aux
 *     "Pistol" }`, `mount1 = { Main "Assault Rifle" }`. Fire mount0's primary, then mount1's primary
 *     (two primaries, two distinct mounts — the flat two-cap is reached) → assert the Aux rider row
 *     is **NOT disabled** and not struck, since it rides an already-fired mount and bypasses that
 *     cap, and the exit reads END BARRAGE EARLY with the lock still open. Fire the rider → it
 *     resolves as a legal THIRD shot with **no extra action charged** (the synced
 *     `turnBudget.actions` reads the same as an ordinary two-shot Barrage) and the lock auto-closes.
 *     **This mech must be seeded via the production `deployMech` → `spawnMech` path, not a raw
 *     `add_combatant` literal**, or `base.mounts` never freezes and `isRiderShot` silently
 *     degrades to the flat cap — the assertion then passes for the wrong reason.
 *
 * The DUO/ABANDON attackers are a Size-1 mech holding two Range-5 rifles (w1, w2), built via raw
 * `add_combatant` — no frozen mounts, so each rifle is its own menu mount row ("Integrated"), and
 * Barrage resolves off the frozen `base.weapons`. Targets are NPCs (no Brace reaction round-trip —
 * Brace is offered only to mech targets). The shot-resolution assertions read the **server lock**
 * (`activeAttack`) and the lock-driven panel, NOT a target-HP delta: real dice make a hit/miss
 * non-deterministic, but the lock opens on any resolved shot (hit OR miss). The menu opens from
 * the attacker's token (`menuAction`); no sheet window opens. Wide viewport so the docked
 * menu clears the board; board clicks fire. SKIPs cleanly on a browserless machine
 * (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { activeAttack, applyEncounter, emptyEncounter, gridExtent, squareCell, type Combatant, type EncounterState, type PilotData, type WeaponProfile } from "@lancer-vtt/domain";
import { coreActionIdsFor } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { firePanel, gotoStage, loginAsGm, menuAction, menuCard, menuRow, openCommandMenu, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const DUO = "barrage-duo";
const ABANDON = "barrage-abandon";
const RIDER = "barrage-rider";
const BARRAGE_HUD_SHOT = `${shotDir()}/barrage-hud.png`;

const ATTACKER = "Barrager One";
const RIDER_ATTACKER = "Rider Barrager";
const EVEREST = "mf_standard_pattern_i_everest";
/** A Main weapon — a real compendium id, not a hand-rolled mirror. */
const MAIN_WEAPON_ID = "mw_assault_rifle";
/** A genuinely Auxiliary-SIZED weapon (`WeaponProfile.mount === "Auxiliary"`), not just an Aux-typed mount. */
const AUX_WEAPON_ID = "mw_pistol";

/** A Range-5 rifle the Barrage fires off the frozen loadout. */
const rifle = (id: string, name: string): WeaponProfile => ({
  id,
  name,
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }],
});

/** A two-rifle Size-1 attacker mech (GM-controlled). Barrage resolves through `base.weapons` (w1, w2). */
function attacker({ x, y }: { x: number; y: number }): Combatant {
  return {
    id: "atk",
    kind: "mech",
    name: ATTACKER,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 6, saveTarget: 13, maxStructure: 4, maxStress: 4,
      weapons: [rifle("w1", "Rifle A"), rifle("w2", "Rifle B")], allegiance: "pc",
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A weaponless NPC target (no Brace round-trip — Brace is offered only to mech targets). */
function npcTarget({ id, name, x, y }: { id: string; name: string; x: number; y: number }): Combatant {
  return {
    id,
    kind: "npc",
    name,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 4, maxStress: 4, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/** A 12×12 square encounter: attacker (4,4) + `targets`, all in Range-5 reach. */
function seededEncounter(id: string, title: string, targets: Combatant[]): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  for (const c of [attacker({ x: 4, y: 4 }), ...targets]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

/**
 * An Everest pilot with `mount0 = { Main, Aux }`, `mount1 = { Main }` — the rider-as-3rd-shot shape:
 * mount0's Aux (Pistol) can ride mount0's own primary (Assault Rifle) once it's fired, independent
 * of whether mount1's primary has also fired.
 */
function riderPilot(): PilotData {
  return {
    id: "p1",
    callsign: "RIDER",
    name: "Rider Pilot",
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
        id: "m1",
        name: RIDER_ATTACKER,
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [
          {
            id: "l1",
            name: "Default",
            mounts: [
              { type: "Main/Aux", slots: [{ weaponId: MAIN_WEAPON_ID }, { weaponId: AUX_WEAPON_ID }] },
              { type: "Main", slots: [{ weaponId: MAIN_WEAPON_ID }] },
            ],
          },
        ],
      },
    ],
    owner: "gm",
  };
}

/** A 12×12 square encounter with the real, `deployMech`-seeded rider attacker (4,4) + a lone NPC target. */
function riderEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(RIDER, "Barrage Rider", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  const d = deployMech({ actorId: "gm", pilot: riderPilot(), mechIdx: 0, compendium, combatantId: "atk" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "atk", to: { grid: "square", x: 4, y: 4 } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: npcTarget({ id: "d1", name: "Rider Target", x: 5, y: 4 }) })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app inline Barrage chooser (barrage-sequential-resolution)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [DUO]: { snapshot: { state: seededEncounter(DUO, "Barrage Duo", [npcTarget({ id: "d1", name: "Target One", x: 5, y: 4 }), npcTarget({ id: "d2", name: "Target Two", x: 6, y: 4 })]) } },
        [ABANDON]: { snapshot: { state: seededEncounter(ABANDON, "Barrage Abandon", [npcTarget({ id: "d1", name: "Lone Target", x: 5, y: 4 })]) } },
        [RIDER]: { snapshot: { state: riderEncounter() } },
      },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to the combat surface as the GM (who controls every mech), then pick Barrage's mounts on
   * the attacker's command menu (opened by clicking its token) and confirm: targeting mode arms
   * the first fireable weapon. No sheet window opens (it would cover the board beside the menu). Wide viewport: the
   * tests click mid-board tokens with the menu docked top-left.
   */
  async function openAndArm(opts: { encounterId: string; boardTitle: string; mounts: readonly string[] }) {
    const { encounterId, boardTitle, mounts } = opts;
    const page = await stack.newPage();
    const CELL = 40;
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, encounterId);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(encounterId).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const cellCenter = (cx: number, cy: number) => ({ x: wrap.x + view.x + cx * CELL + CELL / 2, y: wrap.y + view.y + cy * CELL + CELL / 2 });

    // No activate step (`token-command-menu` 2c): the mech is ready, its menu reads READY, and the
    // Barrage's first shot starts its turn through the room's fold.
    const menu = await openCommandMenu(page, "atk");
    expect(((await menu.locator(".tcm-turn-line").textContent()) ?? "").toUpperCase()).toContain("READY");
    expect(stack.world.resolveEncounter(encounterId).state.activation.turn.phase).not.toBe("acting");

    await menuAction(page, "atk", ["Attack", "Barrage", ...mounts, "confirm"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const panel = firePanel(page);
    await panel.waitFor({ timeout: 8000 });
    return { page, menu, panel, cellCenter };
  }

  const lockOf = (encounterId: string) => activeAttack(stack.world.resolveEncounter(encounterId).state.activation);
  const hasClass = async (loc: Locator, cls: string) => ((await loc.getAttribute("class").catch(() => "")) ?? "").split(/\s+/).includes(cls);

  test("two-weapon Barrage: each board click resolves a shot off the lock; the second auto-closes it", async () => {
    const { page, menu, panel, cellCenter } = await openAndArm({ encounterId: DUO, boardTitle: "Barrage Duo", mounts: ["Rifle A", "Rifle B"] });

    // No FIRE button — board clicks fire each shot (the panel is mounted, so the zero is meaningful).
    expect(await panel.getByRole("button", { name: /^FIRE$/ }).count()).toBe(0);
    expect(await page.locator(".tcm-fire-btn").count()).toBe(0);

    const rows = panel.locator(".tcm-row.is-weapon");
    expect(await rows.count()).toBe(2);

    // Shot 1: the confirm armed Rifle A (the first fireable) → click the adjacent target (5,4).
    expect(await hasClass(rows.nth(0), "is-selected")).toBe(true);
    expect((await panel.locator(".tcm-stop-btn").innerText()).trim()).toBe("CANCEL");

    // Screenshot the armed fire card (the documented single-surface screenshot path).
    await panel.screenshot({ path: BARRAGE_HUD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[barrage-hud] armed Barrage fire card screenshot → ${BARRAGE_HUD_SHOT}`);

    const t1 = cellCenter(5, 4);
    await page.mouse.click(t1.x, t1.y);

    // Shot 1 resolved → the lock opened on the server with ONE fired weapon; Rifle A reads struck +
    // disabled, and Rifle B (the one still armable) auto-selects.
    await waitFor(() => lockOf(DUO)?.weapons.length === 1, "shot 1 opened the Barrage lock", { timeoutMs: 8000 });
    await waitFor(() => hasClass(rows.nth(0), "is-used"), "Rifle A reads fired", { timeoutMs: 8000 });
    expect(await rows.nth(0).getAttribute("aria-disabled")).toBe("true");
    expect(await panel.locator(".tcm-row.is-weapon.is-used").count()).toBe(1);
    await waitFor(() => hasClass(rows.nth(1), "is-selected"), "Rifle B auto-selects after shot 1", { timeoutMs: 8000 });

    // Shot 2: click the second target (6,4).
    const t2 = cellCenter(6, 4);
    await page.mouse.click(t2.x, t2.y);

    // Shot 2 resolved → two weapons fired → the lock auto-closed: targeting mode ends and the menu
    // lands on Attack with Barrage struck.
    await waitFor(() => lockOf(DUO) === null && stack.world.resolveEncounter(DUO).state.activation.turn.phase === "acting", "shot 2 auto-closes the Barrage lock", { timeoutMs: 8000 });
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    await menuCard(menu, "attack").waitFor({ timeout: 8000 });
    await waitFor(() => hasClass(menuRow(menu, "attack", "barrage"), "is-used"), "Barrage is struck on the Attack card", { timeoutMs: 8000 });

    await page.close();
  }, 45000);

  test("stop-after-one: fire one weapon, then STOP FIRING closes the lock as a Skirmish", async () => {
    const { page, menu, panel, cellCenter } = await openAndArm({ encounterId: ABANDON, boardTitle: "Barrage Abandon", mounts: ["Rifle A", "Rifle B"] });

    // Shot 1: the armed Rifle A → click the lone target (5,4).
    const t1 = cellCenter(5, 4);
    await page.mouse.click(t1.x, t1.y);

    // Mid-Barrage (one mount fired) → the exit is offered as STOP FIRING, converting to a Skirmish.
    await waitFor(() => lockOf(ABANDON)?.weapons.length === 1, "shot 1 opened the Barrage lock", { timeoutMs: 8000 });
    const stop = panel.locator(".tcm-stop-btn");
    await waitFor(async () => (await stop.innerText().catch(() => "")).includes("STOP FIRING"), "one mount fired: STOP FIRING", { timeoutMs: 8000 });
    expect(await stop.innerText()).toContain("CONVERTS TO SKIRMISH");

    // Stop after one → the lock closes and the room re-prices it (one action back, Skirmish used,
    // Barrage not); targeting mode ends and the menu lands on Attack with Skirmish struck.
    await stop.click();
    await waitFor(() => {
      const t = stack.world.resolveEncounter(ABANDON).state.activation.turn;
      return t.phase === "acting" && t.attack === undefined && t.budget.actions === 1;
    }, "STOP FIRING converts the Barrage (one action refunded, lock closed)", { timeoutMs: 8000 });
    const t = stack.world.resolveEncounter(ABANDON).state.activation.turn;
    if (t.phase === "acting") {
      expect(t.budget.actionUses?.skirmish ?? 0).toBe(1);
      expect(t.budget.actionUses?.barrage ?? 0).toBe(0);
    }
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    await menuCard(menu, "attack").waitFor({ timeout: 8000 });
    await waitFor(() => hasClass(menuRow(menu, "attack", "skirmish"), "is-used"), "Skirmish is struck on the Attack card", { timeoutMs: 8000 });

    await page.close();
  }, 45000);

  test("rider-as-3rd-shot: an unfired Aux on an already-fired mount stays ARMABLE past the two-primary cap (combat-aux-rider-surface)", async () => {
    const { page, panel, cellCenter } = await openAndArm({ encounterId: RIDER, boardTitle: "Barrage Rider", mounts: ["mount:0", "mount:1"] });

    // Row order mirrors the frozen mount/slot order: 0 = mount0's Main (A), 1 = mount0's Aux
    // rider (B), 2 = mount1's Main (C).
    const rows = panel.locator(".tcm-row.is-weapon");
    expect(await rows.count()).toBe(3);
    const target = cellCenter(5, 4);

    // Shot 1: fire A (mount0's primary, armed by the confirm).
    expect(await hasClass(rows.nth(0), "is-selected")).toBe(true);
    await page.mouse.click(target.x, target.y);
    await waitFor(() => lockOf(RIDER)?.weapons.length === 1, "shot 1 opened the Barrage lock", { timeoutMs: 8000 });
    await waitFor(() => hasClass(rows.nth(0), "is-used"), "A reads fired", { timeoutMs: 8000 });

    // Shot 2: select C (mount1's primary) once the sequence has auto-armed its next weapon, then
    // fire — two primaries, two distinct mounts, the flat two-cap reached.
    await waitFor(async () => (await panel.locator(".tcm-row.is-weapon.is-selected").count()) === 1, "a next weapon auto-selects after shot 1", { timeoutMs: 8000 });
    if (!(await hasClass(rows.nth(2), "is-selected"))) await rows.nth(2).click();
    await waitFor(() => hasClass(rows.nth(2), "is-selected"), "C is selected", { timeoutMs: 5000 });
    await page.mouse.click(target.x, target.y);
    await waitFor(() => lockOf(RIDER)?.weapons.length === 2, "shot 2 lands on the open lock", { timeoutMs: 8000 });
    await waitFor(() => hasClass(rows.nth(2), "is-used"), "C reads fired", { timeoutMs: 8000 });

    // B (the Aux rider on A's already-fired mount) must still be ARMABLE: a flat `fired.length >= 2`
    // heuristic would grey it out here (2 primaries fired), but the engine-wall-backed classifier
    // (`checkBarrageContinuation`) doesn't, because B rides an already-fired mount and bypasses the
    // two-primary cap entirely. The lock stays open, and with both mounts fired the exit is the plain
    // close, END BARRAGE EARLY.
    expect(await rows.nth(1).getAttribute("aria-disabled")).toBeNull();
    expect(await hasClass(rows.nth(1), "is-used")).toBe(false);
    expect(lockOf(RIDER)).not.toBeNull();
    await waitFor(async () => (await panel.locator(".tcm-stop-btn").innerText().catch(() => "")).trim() === "END BARRAGE EARLY", "both mounts fired: END BARRAGE EARLY", { timeoutMs: 8000 });

    // Shot 3: fire the rider B (the one weapon left, auto-selected) — a legal third shot with NO
    // extra action charged.
    await waitFor(() => hasClass(rows.nth(1), "is-selected"), "B auto-selects as the one weapon left", { timeoutMs: 8000 });
    await page.mouse.click(target.x, target.y);

    // Everything fired (both primaries + the one rider) → no legal continuation remains → auto-close.
    await waitFor(() => lockOf(RIDER) === null, "the rider auto-closes the Barrage lock", { timeoutMs: 8000 });
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });

    // The rider was FREE — the synced budget still reads as an ordinary two-shot Barrage (the Full
    // action's 2 points charged once, on the opener; the 3rd shot cost nothing extra).
    const turn = stack.world.resolveEncounter(RIDER).state.activation.turn;
    expect(turn.phase).toBe("acting");
    if (turn.phase === "acting") expect(turn.budget.actions).toBe(0);

    await page.close();
  }, 45000);
});
