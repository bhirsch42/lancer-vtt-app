/**
 * Flow — the **Engage COMP/CON protocol row** (RAW Core p.71) plus the **free status-pill render** for
 * the AI/cascade subsystem's two marker statuses. The browser proof that:
 *   - a mech carrying a cascade-immune AI system (`tg_ai`+`tg_no_cascade`, the real
 *     `ms_comp_con_class_assistant_unit` shape) shows a live **Engage COMP/CON** row on its token
 *     command menu (Use Equipment → Engage COMP/CON, a 0-AP protocol and a direct row); clicking it
 *     dispatches one `request_engage_compcon` intent, and the **authoritative server outcome** this flow
 *     asserts on the real persisted encounter state is that the mech now carries the marker-only
 *     `"COMP/CON Engaged"` status (a real end-to-end ws round-trip through the new button — not a
 *     server-side-only proof, which the reducer/room unit tests already cover);
 *   - the row then greys (`is-used` + `aria-disabled`, the mirror every other once-blocked row uses), because
 *     the protocol is a persistent marker, not a per-turn spend — re-Engaging is a no-op the server
 *     rejects, and the affordance mirrors that without re-enforcing it;
 *   - the **`Cascading`** status (the involuntary GM-takeover marker) renders as a status pill "for
 *     free" — the combat surface's generic `combatant.statuses` → pill mapping (`CombatWindows.tsx`),
 *     proven here by seeding a SECOND combatant that already carries it and asserting the pill is visible
 *     on its own mech sheet, with no per-status allowlist blocking it.
 *
 * Same shape as `overcharge-hud.e2e.ts`: one page, the GM drives the mech's command menu (opened from
 * its token by `menuAction`), a live one-click action row. The status pills are the sheet's,
 * so the sheet is opened (an on-canvas konva double-click) only AFTER the menu work, since it opens
 * in the free lane beside the menu, over the board. Every server read gated on a `waitFor` poll of the AUTHORITATIVE snapshot
 * (`stack.world.resolveEncounter`), never a bare read or a fixed sleep. The comp/con carrier is seeded
 * directly as a fixture `equippedSystems` entry — no `.lcp` needed, the harness builds Combatants
 * in-memory like the engine tests do. SKIPs cleanly on a browserless machine
 * (`resolveChrome() === null`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  gridExtent,
  squareCell,
  CASCADING_STATUS,
  COMPCON_ENGAGED_STATUS,
  type Combatant,
  type EncounterState,
} from "@lancer-vtt/domain";
import { coreActionIdsFor } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { gotoStage, loginAsGm, menuAction, menuRow, openCommandMenu, openUnitSheet } from "./steps";

const chrome = resolveChrome();
const ENCOUNTER = "engage-compcon-arena";

const MECH = "Comp/Con One";
const MECH_ID = "compcon_mech";
const CASCADING_ID = "cascading_ghost";
const CASCADING_NAME = "Cascading Ghost";

/** A fresh GM-controlled mech (PC side): real heat track at 0, carrying a cascade-immune AI system (the real `ms_comp_con_class_assistant_unit` shape — `tg_ai`+`tg_no_cascade`) iff `compCon`. */
function mech({
  id,
  name,
  x,
  y,
  compCon = false,
  statuses = [],
}: {
  id: string;
  name: string;
  x: number;
  y: number;
  compCon?: boolean;
  statuses?: Combatant["statuses"];
}): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 20,
      maxHeat: 6,
      armor: 0,
      evasion: 0,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 6,
      saveTarget: 13,
      maxStructure: 4,
      maxStress: 4,
      weapons: [],
      allegiance: "pc",
      coreActionIds: coreActionIdsFor("mech"),
      ...(compCon
        ? { equippedSystems: [{ id: "ms_comp_con_class_assistant_unit", instanceId: "system:0", name: "COMP/CON Unit", tags: [{ id: "tg_ai" }, { id: "tg_no_cascade" }] }] }
        : {}),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4, resources: {} },
    statuses,
    pos: squareCell(x, y),
  };
}

/**
 * A 12×12 square encounter: `MECH` (a real comp/con carrier) at (4, 4), plus a second mech at (8, 8)
 * ALREADY carrying the `Cascading` status at spawn — the "renders for free" proof needs no cascade
 * trigger, just an existing marker on a combatant this flow's panel can open.
 */
function seededEncounter(): EncounterState {
  let s = emptyEncounter(ENCOUNTER, "Engage COMP/CON Arena", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mech({ id: MECH_ID, name: MECH, x: 4, y: 4, compCon: true }) })).state;
  s = unwrap(
    applyEncounter(s, {
      type: "add_combatant",
      actorId: "gm",
      combatant: mech({ id: CASCADING_ID, name: CASCADING_NAME, x: 8, y: 8, statuses: [{ name: CASCADING_STATUS, expiry: { kind: "until_removed" } }] }),
    }),
  ).state;
  return s;
}

/** Poll the AUTHORITATIVE persisted encounter snapshot until `pred` holds (the server-confirmed read gate). */
async function waitForServer(stack: Stack, pred: (s: EncounterState) => boolean, timeoutMs = 8000): Promise<EncounterState> {
  const start = Date.now();
  for (;;) {
    const s = stack.world.resolveEncounter(ENCOUNTER).state as EncounterState;
    if (pred(s)) return s;
    if (Date.now() - start > timeoutMs) throw new Error("waitForServer timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(chrome === null)("COMBAT.app Engage COMP/CON protocol + free status pills (project ai-cascade-subsystem P4)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENCOUNTER]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /**
   * Drive to the combat surface as the GM. Wide viewport so the command menu and the sheet — both
   * anchored top-left — never occlude the tokens this flow double-clicks. `openSheet` opens a mech's
   * mech sheet by double-clicking its token at (cx,cy).
   */
  async function openBoard() {
    const page = await stack.newPage();
    const CELL = 40;
    await page.setViewportSize({ width: 2400, height: 1000 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENCOUNTER);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENCOUNTER).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const cellCenter = (gx: number, gy: number) => ({ x: wrap.x + view.x + gx * CELL + CELL / 2, y: wrap.y + view.y + gy * CELL + CELL / 2 });

    async function openSheet(cx: number, cy: number): Promise<Locator> {
      const panel = await openUnitSheet(page, null, { at: cellCenter(cx, cy) });
      await panel.locator(".unit-sheet-control").first().waitFor({ timeout: 10000 });
      return panel;
    }
    return { page, openSheet };
  }

  /** The unit is ready (its menu reads READY, `token-command-menu` 2c): the test's first action starts
   *  its turn through the pre-activation fold, which the GM applies to its own GM-owned units. Asserts
   *  the ready precondition, not an activation. */
  async function expectReady(page: Page): Promise<void> {
    await waitForServer(stack, (s) => s.activation.turn.phase !== "acting" && !s.activation.activated.includes(MECH_ID));
    const menu = await openCommandMenu(page, MECH_ID);
    expect(((await menu.locator(".tcm-turn-line").textContent()) ?? "").trim()).toBe("READY");
  }

  /** The first action folded `activate_unit`: the unit is now the one acting. */
  async function expectFolded(): Promise<void> {
    await waitForServer(stack, (s) => s.activation.turn.phase === "acting" && s.activation.turn.actor === MECH_ID);
  }

  test("Engage COMP/CON row fires end-to-end, lands the marker, and dims once already Engaged", async () => {
    const { page, openSheet } = await openBoard();
    await expectReady(page);

    const menu = await menuAction(page, MECH_ID, ["equipment"]);
    const row = menuRow(menu, "equipment", "engage_compcon");
    await row.waitFor({ timeout: 10000 });
    expect(((await row.locator(".tcm-label").textContent()) ?? "").trim()).toBe("Engage COMP/CON");
    expect((await row.getAttribute("class")) ?? "").not.toContain("is-unavail");
    expect(await row.getAttribute("aria-disabled")).toBeNull(); // a live, clickable row
    // Take Back Control exists only while COMP/CON is in control.
    expect(await menuRow(menu, "equipment", "take_back_compcon").count()).toBe(0);

    // One click on the live Engage COMP/CON row (a Protocol) → one `request_engage_compcon`.
    await menuAction(page, MECH_ID, ["equipment", "engage_compcon"]);

    // AUTHORITATIVE outcome: the marker-only `COMP/CON Engaged` status landed on the mech — a real
    // end-to-end ws round-trip through the new button, not a server-side-only proof.
    const after = await waitForServer(stack, (s) => {
      const c = s.combatants[MECH_ID];
      return !!c && c.statuses.some((st) => st.name === COMPCON_ENGAGED_STATUS);
    });
    const c = after.combatants[MECH_ID]!;
    expect(c.statuses.some((st) => st.name === COMPCON_ENGAGED_STATUS)).toBe(true);
    // The Protocol started the mech's turn: the room folded `activate_unit` in front of it.
    await expectFolded();

    // The menu's own affordance-mirror: the SAME row re-renders struck + greyed once the resolution
    // broadcast lands — the protocol is a persistent marker (not a per-turn spend), so a second click
    // would be rejected as idempotent; the row must not invite one. (`aria-disabled` is the menu's
    // twin of the retired sheet row's static take-target.)
    const menuAfter = await menuAction(page, MECH_ID, ["equipment"]);
    const usedRow = menuRow(menuAfter, "equipment", "engage_compcon");
    await waitFor(async () => ((await usedRow.getAttribute("class")) ?? "").includes("is-used"), "the Engage COMP/CON row is struck once Engaged", { timeoutMs: 5000 });
    expect(await usedRow.count()).toBe(1);
    expect(await usedRow.getAttribute("aria-disabled")).toBe("true");
    // Take Back Control now shows, greyed on the Engage's own turn (Core p.106: control returns at
    // the start of a later turn).
    const takeBack = menuRow(menuAfter, "equipment", "take_back_compcon");
    await takeBack.waitFor({ timeout: 5000 });
    expect(((await takeBack.locator(".tcm-label").textContent()) ?? "").trim()).toBe("Take Back Control");
    expect(await takeBack.getAttribute("aria-disabled")).toBe("true");

    // Also confirm the status list itself shows the marker by name (the generic `combatant.statuses` →
    // pill mapping, same mechanism the Cascading pill below proves). The pills are the sheet's: open it
    // now, after the menu work (a sheet opens in the free lane beside the menu (`windowLane.ts`) and covers the board there).
    const panel = await openSheet(4, 4);
    const engagedPill = panel.locator(".unit-sheet-status", { hasText: COMPCON_ENGAGED_STATUS });
    await engagedPill.waitFor({ timeout: 5000 });
    expect(await engagedPill.count()).toBe(1);

    await page.close();
  }, 30000);

  test("Cascading status renders as a status pill for free (no per-status allowlist blocks it)", async () => {
    const { page, openSheet } = await openBoard();
    const panel = await openSheet(8, 8);

    const pill = panel.locator(".unit-sheet-status", { hasText: CASCADING_STATUS });
    await pill.waitFor({ timeout: 5000 });
    expect(await pill.count()).toBe(1);

    await page.close();
  }, 15000);
});
