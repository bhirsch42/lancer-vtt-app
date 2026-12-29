/**
 * Flow — the browser surface for the two DISPLAY-ONLY weapon-tag pieces (Loading, Overshield).
 * Neither adds engine behavior: both are read-only mirrors of state the reducer already owns (the
 * `loaded:<weaponInstanceKey>` resource and `OVERSHIELD_RESOURCE`), so this flow's job is narrowly
 * to prove the DOM reflects that state, not to re-prove the mechanics.
 *
 *   - **Loading greying** — an unloaded Loading weapon's mount row on the command menu's Barrage
 *     card (`commandMenu.ts`'s `mountRows`, the same `classifySkirmishCard` verdict the sheet's
 *     weapon cards read) is greyed (`aria-disabled`, with its reason in the title and on a reason
 *     line), while an identical loaded weapon's row stays armable. Same weapon id, two mechs, only the `loaded:` resource differs —
 *     the contrast is what proves the branch genuinely flipped rather than a fixture accident.
 *     Separately, the SAME predicate greys the weapon in the generic `ArmedActionPanel`'s `<select>`
 *     that `drone`/`deployable`/`object` combatants use — the three kinds `CombatWindowBody`'s kind
 *     dispatch leaves on the generic object sheet (`.unit-sheet-object`), since `mech`/`npc`/`pilot` each have a bespoke
 *     inspector. Proven on a `deployable`-kind combatant; see `armedDeployable`'s note on why the
 *     kind is load-bearing.
 *   - **Overshield** — the unit sheet's vitals render an `OVERSHIELD n` chip on the pips row
 *     (`.unit-sheet-chip.is-shield`) when `current.resources[OVERSHIELD_RESOURCE] > 0`, and render
 *     NOTHING at 0 — proven with two mechs side by side. The SAME shield value also
 *     reaches the compact turn-tracker chip (`ChipStructurePips` reused with `tone="shield"`), which
 *     is always visible in PLAY mode with no window to open.
 *
 * Three small encounters (Loading contrast / Overshield contrast / the generic-select deployable),
 * each on its own page, so no `activate_unit` in one test can disturb another's activation state.
 * The menu's Barrage card reads the pre-activation preview on a ready mech, so opening it needs no
 * activation (and toggling a mount sends nothing, so no turn starts); the Overshield pip and the
 * generic select need none either. The Loading test opens each mech's menu by clicking its token
 * (`menuAction`); the other two open the per-unit sheet by an on-canvas double-click (they read the
 * sheet itself and never drive the menu). The wide viewport is kept for consistency with the
 * sibling Barrage flow.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  gridExtent,
  squareCell,
  loadedResourceKey,
  OVERSHIELD_RESOURCE,
  type Combatant,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { coreActionIdsFor } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, menuAction, menuCard, openUnitSheet } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();

const LOADING_ARENA = "wt5-loading-arena";
const SHIELD_ARENA = "wt5-shield-arena";
const DEPLOYABLE_ARENA = "wt5-deployable-arena";
const OVERSHIELD_SHOT = `${shotDir()}/weapon-tag-overshield.png`;

const LOADED_MECH = "Loaded One";
const UNLOADED_MECH = "Unloaded Two";
const SHIELDED_MECH = "Shielded Three";
const BARE_MECH = "Bare Four";
const ARMED_TURRET = "Turret Five";
const TURRET_TARGET = "Target Six";

/** The Loading weapon both Loading-contrast mechs and the deployable carry — same id everywhere. */
const LOADING_WEAPON_ID = "wt5_loading_rifle";
const LOADING_WEAPON_NAME = "Loading Test Rifle";
const loadingRifle = (): WeaponProfile => ({
  id: LOADING_WEAPON_ID,
  name: LOADING_WEAPON_NAME,
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  loading: true,
  range: [{ kind: "range", val: 5 }],
});

/** A Size-1 mech (GM-controlled), optionally carrying the Loading rifle and/or a `resources` bag. */
function mech({
  id,
  name,
  x,
  y,
  armed,
  resources,
}: {
  id: string;
  name: string;
  x: number;
  y: number;
  armed?: boolean;
  resources?: Record<string, number>;
}): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 6, saveTarget: 13, maxStructure: 4, maxStress: 4,
      weapons: armed ? [loadingRifle()] : [], allegiance: "pc",
      coreActionIds: coreActionIdsFor("mech"),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, ...(resources ? { resources } : {}) },
    statuses: [],
    pos: squareCell(x, y),
  };
}

/**
 * A `deployable`-kind combatant carrying the Loading rifle — the vehicle for the generic
 * `ArmedActionPanel` `<select>` half of this flow.
 *
 * **The kind is load-bearing.** `CombatWindowBody`'s kind dispatch routes `npc`/`mech`/`pilot` to
 * their own bespoke inspector bodies and leaves ONLY `drone`/`deployable`/`object` on the generic
 * object sheet (`.unit-sheet-object`) that hosts `InspectorActionBar` → `ArmedActionPanel`. A `pilot` fixture does not
 * reach this surface at all — it gets `PilotInspectorBody`'s inline `SkirmishChooser` instead, whose
 * own greying is unit-covered by `combatWindowsChoosers.test.ts`'s `classifySkirmishCard` cases — so
 * a pilot stand-in here would just hang waiting on `.unit-sheet-object`. Note the label verb follows the kind:
 * the select prints `reload with RELOAD` only for `kind === "pilot"`, `STABILIZE` for everyone else.
 *
 * No `coreActionIds` — a deployable has no core-action table (`CoreActionProvenance` is
 * mech/npc/pilot only), and the generic body's action bar is two hardcoded buttons regardless.
 */
function armedDeployable({ id, name, x, y, resources }: { id: string; name: string; x: number; y: number; resources?: Record<string, number> }): Combatant {
  return {
    id,
    kind: "deployable",
    name,
    base: { maxHp: 10, armor: 0, evasion: 6, edef: 6, speed: 0, size: 1, weapons: [loadingRifle()], allegiance: "pc" },
    current: { hp: 10, ...(resources ? { resources } : {}) },
    statuses: [],
    pos: squareCell(x, y),
  };
}

function seededEncounter(id: string, title: string, combatants: Combatant[]): EncounterState {
  let s = emptyEncounter(id, title, "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 12 })).state;
  for (const c of combatants) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  }
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app weapon-tag-mechanics Phase 5 (Loading greying + Overshield pip)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [LOADING_ARENA]: {
          snapshot: {
            state: seededEncounter(LOADING_ARENA, "Loading Arena", [
              mech({ id: "loaded", name: LOADED_MECH, x: 4, y: 4, armed: true }),
              mech({ id: "unloaded", name: UNLOADED_MECH, x: 8, y: 4, armed: true, resources: { [loadedResourceKey(LOADING_WEAPON_ID)]: 0 } }),
            ]),
          },
        },
        [SHIELD_ARENA]: {
          snapshot: {
            state: seededEncounter(SHIELD_ARENA, "Shield Arena", [
              mech({ id: "shielded", name: SHIELDED_MECH, x: 4, y: 4, resources: { [OVERSHIELD_RESOURCE]: 5 } }),
              mech({ id: "bare", name: BARE_MECH, x: 8, y: 4 }),
            ]),
          },
        },
        [DEPLOYABLE_ARENA]: {
          snapshot: {
            state: seededEncounter(DEPLOYABLE_ARENA, "Deployable Arena", [
              armedDeployable({ id: "turret", name: ARMED_TURRET, x: 4, y: 4, resources: { [loadedResourceKey(LOADING_WEAPON_ID)]: 0 } }),
              mech({ id: "target", name: TURRET_TARGET, x: 8, y: 4 }),
            ]),
          },
        },
      },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Drive to a combat surface and open a unit's sheet (the unit panel, expanded) by double-clicking its token at (cx,cy). Waits on
   *  `waitSelector` (`.unit-sheet-control` for the mech/NPC control surface, `.unit-sheet-object` for the object sheet). */
  async function openPanel({
    encounterId,
    boardTitle,
    waitSelector,
    cx,
    cy,
  }: {
    encounterId: string;
    boardTitle: string;
    waitSelector: string;
    cx: number;
    cy: number;
  }) {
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
    const tokenX = wrap.x + view.x + cx * CELL + CELL / 2;
    const tokenY = wrap.y + view.y + cy * CELL + CELL / 2;

    const panel = await openUnitSheet(page, null, { at: { x: tokenX, y: tokenY } });
    await panel.locator(waitSelector).first().waitFor({ timeout: 10000 });
    return { page, panel };
  }

  /**
   * Drive to a combat surface as the GM (who controls every mech) and open `unitId`'s command menu
   * on its Barrage card (Attack → Barrage, by clicking its token). No sheet window opens.
   */
  async function openBarrageCard(encounterId: string, boardTitle: string, unitId: string) {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, encounterId);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    const menu = await menuAction(page, unitId, ["Attack", "Barrage"]);
    const barrage = menuCard(menu, "barrage");
    await barrage.waitFor({ timeout: 8000 });
    return { page, menu, barrage };
  }

  test("an unloaded Loading weapon's Barrage mount is greyed with its reason; an identical loaded one stays armable", async () => {
    // Loaded mech first — the ready mech's Barrage card lists the rifle's mount as a plain armable row.
    {
      const { page, menu, barrage } = await openBarrageCard(LOADING_ARENA, "Loading Arena", "loaded");

      const mount = barrage.locator(".tcm-row.is-mount");
      expect(await mount.count()).toBe(1);
      expect(((await mount.locator(".tcm-weapon .tcm-label").textContent()) ?? "").trim()).toBe(LOADING_WEAPON_NAME);
      expect(await mount.getAttribute("aria-disabled")).toBeNull();
      // No reason line on an armable row (the unloaded twin below carries one).
      // `.is-reach` is the hostiles-in-reach count every live mount row carries since bb13dd2e (command-menu-sections), not a reason line.
      expect(await mount.locator(".tcm-sub:not(.is-reach)").count()).toBe(0);

      // Toggling the mount sends nothing, so no turn starts: the mech is still ready.
      await mount.click();
      await waitFor(async () => ((await mount.getAttribute("class")) ?? "").includes("is-picked"), "the loaded mount toggles on", { timeoutMs: 5000 });
      await menuCard(menu).locator(".tcm-back").click();
      await menuCard(menu, "attack").waitFor({ timeout: 8000 });
      expect(stack.world.resolveEncounter(LOADING_ARENA).state.activation.turn.phase).not.toBe("acting");

      await page.close();
    }

    // Unloaded mech — same weapon id, resource fired: the mount row is greyed with a reason.
    {
      const { page, barrage } = await openBarrageCard(LOADING_ARENA, "Loading Arena", "unloaded");

      const mount = barrage.locator(".tcm-row.is-mount");
      expect(await mount.count()).toBe(1);
      expect(((await mount.locator(".tcm-weapon .tcm-label").textContent()) ?? "").trim()).toBe(LOADING_WEAPON_NAME);
      expect(await mount.getAttribute("aria-disabled")).toBe("true");
      expect(((await mount.getAttribute("title")) ?? "").length).toBeGreaterThan(0);
      expect(await mount.locator(".tcm-sub:not(.is-reach)").count()).toBe(1);

      await page.close();
    }
  }, 45000);

  test("an unloaded Loading weapon is a disabled, labeled option in the generic Skirmish weapon select", async () => {
    const { page, panel } = await openPanel({ encounterId: DEPLOYABLE_ARENA, boardTitle: "Deployable Arena", waitSelector: ".unit-sheet-object", cx: 4, cy: 4 });

    await panel.locator(".cw-cta", { hasText: "Skirmish" }).click();
    const select = panel.locator("select[aria-label='weapon']");
    await select.waitFor({ timeout: 10000 });

    const option = select.locator("option", { hasText: LOADING_WEAPON_NAME });
    expect(await option.count()).toBe(1);
    expect(await option.isDisabled()).toBe(true);
    // STABILIZE, not RELOAD — the verb branches on `kind === "pilot"` and this fixture is a
    // deployable (see `armedDeployable`'s note on why the kind matters).
    expect((await option.innerText()).toLowerCase()).toContain("unloaded — reload with stabilize");

    await page.close();
  }, 30000);

  test("OVERSHIELD renders a pip row beside HP when > 0 (inspector + token), and no row at all when 0", async () => {
    const { page, panel } = await openPanel({ encounterId: SHIELD_ARENA, boardTitle: "Shield Arena", waitSelector: ".unit-sheet-control", cx: 4, cy: 4 });

    // Inspector: the shielded mech shows an OVERSHIELD 5 chip on the vitals' pips row.
    const shieldChip = panel.locator(".unit-sheet-pips .unit-sheet-chip.is-shield[aria-label='overshield 5']");
    await shieldChip.waitFor({ timeout: 10000 });
    expect((await shieldChip.innerText()).trim()).toBe("OVERSHIELD 5");

    // The token (always on the board, no window to open) carries the SAME shield value: the board's
    // record of the chrome it drew the token's overshield pips from.
    const tokenShield = (p: typeof page, id: string) => p.evaluate((i) => window.__combatBoardDebug?.getTokenChrome(i)?.overshield ?? null, id);
    expect(await tokenShield(page, "shielded")).toBe(5);

    // Screenshot the OVERSHIELD chip for a human visual pass.
    await panel.scrollIntoViewIfNeeded();
    await panel.screenshot({ path: OVERSHIELD_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[weapon-tag-mechanics] Overshield pip row screenshot → ${OVERSHIELD_SHOT}`);

    await page.close();

    // A bare mech (shield 0, absent) renders NO OVERSHIELD chip at all — neither surface. The pips row
    // itself renders (STRUCT / STRESS), so the absence is read inside a populated row.
    const { page: page2, panel: panel2 } = await openPanel({ encounterId: SHIELD_ARENA, boardTitle: "Shield Arena", waitSelector: ".unit-sheet-control", cx: 8, cy: 4 });
    await panel2.locator(".unit-sheet-pips").waitFor({ timeout: 10000 });
    expect(await panel2.locator(".unit-sheet-chip.is-shield").count()).toBe(0);
    expect(await tokenShield(page2, "bare")).toBe(0);

    await page2.close();
  }, 45000);
});
