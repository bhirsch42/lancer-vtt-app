/**
 * Flow — the **browser rejection toast**. When the server
 * *refuses* a combat action the affordances didn't pre-empt, the encounter controller reverts the
 * phantom apply and relays the reason; COMBAT.app surfaces it as a transient categorized toast
 * (`RejectionToast.tsx`). This proves that end-to-end in a real browser: an illegal action fires, the
 * toast appears, and the authoritative board is untouched.
 *
 * **The illegal action — a Hide in the open (category `illegal`).** Most illegal actions are blocked
 * client-side (an out-of-range token is un-targetable, a non-active unit un-draggable, and the
 * command menu greys every row of a unit that can't act), so to exercise the *safety net* we need an
 * action the UI genuinely SENDS but the server rejects. The command menu's Hide row does not mirror
 * cover: it is live whenever the unit can take a Quick action, and the click sends `request_hide`.
 * The room's `checkHideCover` (`packages/rules/src/encounter/hide.ts`) refuses it when a hostile has
 * a clear line to the hider ("in the open"), relaying `{ category: "illegal" }` → the toast.
 *
 * (Until `token-command-menu` Phase 4 this flow fired an out-of-turn Skirmish, category `economy`:
 * the sheet's Skirmish button stayed live off-turn. The menu greys a unit that can't act, and an
 * armed aim is cleared once its attacker can no longer act (`staleAim`), so the client pre-empts
 * every out-of-turn attack now.)
 *
 * The board (SETUP): on a wide board with no terrain —
 *   - `hider` at (2,2) — a READY Everest, the one that tries to Hide (the GM controls it).
 *   - `watcher` at (6,2) — a hostile NPC four cells away on a clean sightline, so Hide is in the open.
 *
 * Driven as the GM (PLAY by default), because the toast is mode/role-agnostic — GM-in-PLAY runs the
 * identical surface the PLAY-locked player surface uses. The observable is twofold: the DOM toast
 * (`.combat-rejection-toast`, `role="alert"`, carrying the in-the-open reason and the category
 * eyebrow) AND the SERVER's authoritative state — no `resolution` log entry, no Hidden status, and
 * the turn still idle (the room commits a pre-activation fold only on a real plan) — proving the
 * refused intent changed nothing. No dice are involved.
 *
 * The hider's menu is opened by clicking its token (`menuAction`). SKIPs cleanly on a browserless
 * machine.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { HIDDEN_STATUS, applyEncounter, emptyEncounter, hasStatus, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome, waitFor } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { gotoStage, loginAsGm, menuAction } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENC = "reject";
const SHOT = `${shotDir()}/rejection-toast-illegal.png`;

const EVEREST = "mf_standard_pattern_i_everest";
const HIDER_NAME = "Skulker";
/** The hider, and a hostile four cells away on a clean sightline (no terrain on the board). */
const HIDER = { x: 2, y: 2 };
const WATCHER = { x: 6, y: 2 };

/** A level-2 Everest pilot with an empty loadout (Hide needs no weapon). */
function everestPilot(): PilotData {
  return {
    id: "p-hider",
    callsign: "SKULKER",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "hider-m", name: HIDER_NAME, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [] }] }],
    owner: "gm",
  };
}

/** A weaponless hostile NPC: it only has to see the hider. */
function watcher(): Combatant {
  return {
    id: "watcher",
    kind: "npc",
    name: "Watcher",
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 13, maxStructure: 1, maxStress: 1, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0, structure: 1, stress: 1 },
    statuses: [],
    pos: squareCell(WATCHER.x, WATCHER.y),
    controllerSlotId: null,
  };
}

/** A 12×6 square encounter in SETUP: the ready hider in plain view of a hostile. */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, "Reject", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 6 })).state;
  const d = deployMech({ actorId: "gm", pilot: everestPilot(), mechIdx: 0, compendium, combatantId: "hider" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: "hider", to: squareCell(HIDER.x, HIDER.y) })).state;
  return unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: watcher() })).state;
}

const room = (stack: Stack) => stack.world.resolveEncounter(ENC);
const resolutionCount = (stack: Stack): number => room(stack).retainedLog().filter((e) => e.tier === "resolution").length;

describe.skipIf(chrome === null)("COMBAT.app surfaces a categorized rejection toast for a refused action (browser-rejection-feedback Phase 2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: seededEncounter() } } },
    });
  });

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("a Hide in the open is refused → the toast appears and the board is unchanged", async () => {
    const page = await stack.newPage();
    // A WIDE viewport: the command menu docks at the canvas's top-left, and the board centres clear of it.
    await page.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENC);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // Baseline: nothing resolved, the hider not Hidden, nobody acting, no toast yet.
    expect(resolutionCount(stack)).toBe(0);
    expect(hasStatus(room(stack).state.combatants["hider"]!.statuses, HIDDEN_STATUS)).toBe(false);
    expect(room(stack).state.activation.turn.phase).toBe("idle");
    expect(await page.locator(".combat-rejection-toast").count()).toBe(0);

    // Maneuver → Hide on the READY hider: the row is live (the menu does not mirror cover), so the
    // click sends `request_hide`, and the room's cover check refuses it (a hostile sees the hider).
    await menuAction(page, "hider", ["Maneuver", "Hide"]);

    // The categorized toast appears (the relayed `illegal` reject), labelled and carrying the
    // server's reason. role="alert" + the in-the-open copy proves it's the right rejection.
    const toast = page.locator(".combat-rejection-toast[role='alert']");
    await toast.waitFor({ timeout: 8000 });
    const toastText = (await toast.textContent()) ?? "";
    expect(toastText).toContain("in the open"); // the server's relayed cover reason
    expect(toastText).toContain("Illegal action"); // the category eyebrow (illegal → "Illegal action")

    // Screenshot the surfaced toast for a human eyeball on the diegetic styling.
    await page.screenshot({ path: SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[rejection-toast] illegal reject toast screenshot → ${SHOT}`);

    // The board is UNCHANGED inside the window the toast opened: no resolution, no Hidden status,
    // and no turn started (the refused intent folded no activation). Polled briefly so an erroneous
    // late apply would show.
    await page.waitForTimeout(400);
    await waitFor(() => resolutionCount(stack) === 0, "no resolution logged for the refused Hide", { timeoutMs: 2000 });
    expect(hasStatus(room(stack).state.combatants["hider"]!.statuses, HIDDEN_STATUS)).toBe(false);
    expect(room(stack).state.activation.turn.phase).toBe("idle");

    await page.close();
  }, 45000);
});
