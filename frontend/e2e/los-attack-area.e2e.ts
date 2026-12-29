/**
 * Flow — the **UI red-template preview parity for area-attack LoS exclusion**. The engine tier
 * already drops a template-caught target the measuring center can't SEE before damage
 * (`resolveAreaAttack`'s fan-out filter); this proves COMBAT.app's PLAY hover preview shows the SAME
 * true hit set BEFORE the GM commits — a sheltered token stays inside the painted red template (RAW
 * never shrinks the template itself) but reads as LoS-excluded, while an exposed token in the
 * identical template doesn't.
 *
 * It boots ONE stack seeding a single encounter (SETUP phase — no unit activated, so the
 * action-economy budget stays inert and LoS is the only thing in play, mirroring `los-attack.e2e.ts`).
 * Three placed Everest mechs on a wide board, the SAME layout `cli/proofs/los-attack-area.test.ts` already
 * proved end-to-end over the real ws (server-authoritative HP outcome):
 *   - `atk` at (0,0) — armed with a Missile Rack (Range 10, Blast 1, no Seeking/Arcing; `tg_mortar`'s
 *     Arcing tag would defeat the very wall this proves), the attacker.
 *   - `defSheltered` at (5,1) — adjacent to the aim cell (5,0), inside Blast 1, but behind an
 *     interior EDGE wall between (5,0) and (5,1) sight-blocking FROM the blast center.
 *   - `defExposed` at (6,0) — equally adjacent to the aim cell, nothing in the way.
 * (An EDGE wall, not a cell wall, because Blast 1 has no INTERMEDIATE cell between the center and an
 * adjacent target for a `blocksSight` terrain cell to occupy — `packages/space/src/los.ts`'s
 * `sight()` only consults intermediate cells for `blocksCell`, but `blocksEdge` for every consecutive
 * pair INCLUDING the ones touching the endpoints.)
 *
 * Driven as the GM (whose surface defaults to PLAY), exactly like `los-attack.e2e.ts`:
 *   1. Arm the attacker's Skirmish from its command menu (Attack → Skirmish → its one mount), which
 *      arms the Missile Rack (its only weapon) at once: targeting mode.
 *   2. Hover the AIM cell (5,0) — the reach wash + hovered Blast template render (the existing
 *      `getAttackOverlayCount() > 0` regression guard `los-attack.e2e.ts` established).
 *   3. Read the board's LIVE LoS-excluded cell-key set (`__combatBoardDebug.getLosExcludedKeys()`) —
 *      it must contain `defSheltered`'s cell (`5,1`) and must NOT contain `defExposed`'s (`6,0`).
 *
 * The debug-hook read is the SAME "non-visual, don't scrape rendered pixels" philosophy every other
 * `__combatBoardDebug` consumer in this suite uses (Pixi container alpha isn't DOM-readable). A
 * screenshot of the hovered, walled board is captured for a human eyeball on the cosmetic muted-veil
 * marker itself — the visual affordance is what's guarded there, not asserted precisely in code.
 *
 * On-canvas hovers are computed from the one-time centred view, exactly as `los-attack.e2e.ts`; the
 * menu is opened from the attacker's token (`menuAction`).
 * SKIPs cleanly on a browserless machine.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, gridExtent, squareCell, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack } from "./harness";
import { bootStack, resolveChrome } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { firePanel, gotoStage, loginAsGm, menuAction, targetingBanner } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENC = "los-attack-area";
const SHOT = `${shotDir()}/los-attack-area-hover-preview.png`;

const EVEREST = "mf_standard_pattern_i_everest";
const WEAPON_ID = "mw_missile_rack"; // Range 10, Blast 1, tg_loading — no Seeking/Arcing.
const ATK_NAME = "Gunner";

const CELL = 40;
/** The SAME layout `cli/proofs/los-attack-area.test.ts` proved server-side: attacker, the aim cell, a
 *  target sheltered behind an edge wall from the aim, and an equally-adjacent exposed target. */
const ATK = { x: 0, y: 0 };
const AIM = { x: 5, y: 0 };
const SHELTERED = { x: 5, y: 1 };
const EXPOSED = { x: 6, y: 0 };
const SHELTERED_KEY = `${SHELTERED.x},${SHELTERED.y}`;
const EXPOSED_KEY = `${EXPOSED.x},${EXPOSED.y}`;

/** A level-2 Everest pilot; `mounts` decides whether the deployed mech freezes a weapon. */
function everestPilot(id: string, mechName: string, mounts: { type: string; slots: { weaponId: string }[] }[]): PilotData {
  return {
    id,
    callsign: id.toUpperCase(),
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: `${id}-m`, name: mechName, frameId: EVEREST, activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts }] }],
    owner: "gm",
  };
}

/** Deploy one Everest into the encounter at `pos` and force it onto that cell (place_token: setup placement). */
function deployAt(s: EncounterState, compendium: ReturnType<typeof loadCoreCompendium>, args: { id: string; name: string; pos: { x: number; y: number }; armed: boolean }): EncounterState {
  // "Aux" (NOT "Auxiliary") is the frame mount-type key `MOUNT_SLOT_SIZES` recognizes
  // (`packages/domain/src/mounts.ts`) — it generates one Auxiliary-fitting slot, which the Missile
  // Rack's own `Auxiliary`-sized `mount` field fits (`SLOT_FITTINGS.Aux → ["Auxiliary"]`).
  const mounts = args.armed ? [{ type: "Aux", slots: [{ weaponId: WEAPON_ID }] }] : [];
  const d = deployMech({ actorId: "gm", pilot: everestPilot(args.id, args.name, mounts), mechIdx: 0, compendium, combatantId: args.id });
  if (!d.ok) throw new Error(d.error);
  let next = unwrap(applyEncounter(s, d.value)).state;
  next = unwrap(applyEncounter(next, { type: "place_token", actorId: "gm", combatantId: args.id, to: { grid: "square", x: args.pos.x, y: args.pos.y } })).state;
  return next;
}

/**
 * A wide square encounter, in SETUP phase (no activation), with the attacker + both targets placed,
 * and a `blocksSight` EDGE wall between the aim cell (5,0) and `defSheltered`'s cell (5,1) — the SAME
 * layout `cli/proofs/los-attack-area.test.ts` proved server-side (HP outcome). `defExposed`'s edge to the
 * aim is left clear.
 */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENC, "LoS Attack Area", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 18, height: 6 })).state;
  s = deployAt(s, compendium, { id: "atk", name: ATK_NAME, pos: ATK, armed: true });
  s = deployAt(s, compendium, { id: "defSheltered", name: "Defender Sheltered", pos: SHELTERED, armed: false });
  s = deployAt(s, compendium, { id: "defExposed", name: "Defender Exposed", pos: EXPOSED, armed: false });
  s = unwrap(
    applyEncounter(s, {
      type: "set_edge",
      actorId: "gm",
      a: squareCell(AIM.x, AIM.y),
      b: squareCell(SHELTERED.x, SHELTERED.y),
      edge: { blocksSight: true },
    }),
  ).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app PLAY hover preview drops a walled-off AoE target (los-attack-area-exclusion Phase 2)", () => {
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

  test("hovering the armed Blast's aim cell excludes the sheltered target's cell but not the exposed one's", async () => {
    const page = await stack.newPage();
    // A WIDE viewport on purpose: the command menu docks at the canvas's top-left (~280x500px), so
    // the centred board must clear it or the hover lands on the menu.
    await page.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await gotoStage(page, stack, ENC);
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });
    await page.locator(".combat-stage-wrap").waitFor({ timeout: 8000 });

    // The one-time board centring (CombatStage computes it once in this PLAY layout).
    await page.waitForTimeout(150);
    const wrap = await page.locator(".combat-stage-wrap").boundingBox();
    if (!wrap) throw new Error("combat-stage-wrap not found");
    const ext = gridExtent(stack.world.resolveEncounter(ENC).state);
    const view = { x: Math.round((wrap.width - ext.width * CELL) / 2), y: Math.round((wrap.height - ext.height * CELL) / 2) };
    const px = (a: { x: number; y: number }) => ({ x: wrap.x + view.x + a.x * CELL + CELL / 2, y: wrap.y + view.y + a.y * CELL + CELL / 2 });

    // Arm the attacker's Skirmish from its command menu (sets the board-wide aim): its one mount arms
    // the Missile Rack (atk's only weapon) at once, and the menu's fire card lists it selected.
    await menuAction(page, "atk", ["Attack", "Skirmish", "mount:0"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    const panel = firePanel(page);
    await panel.waitFor({ timeout: 8000 });
    await panel.locator(".tcm-row.is-weapon.is-selected").waitFor({ timeout: 5000 });

    // The reach wash must actually render onto the Pixi board now that the aim is armed.
    await page.waitForFunction(() => (window.__combatBoardDebug?.getAttackOverlayCount() ?? 0) > 0, { timeout: 5000 });
    expect(await page.evaluate(() => window.__combatBoardDebug!.getAttackOverlayCount())).toBeGreaterThan(0);

    // Hover the AIM cell — both `defSheltered` and `defExposed` sit inside its Blast-1 disk, so the
    // hovered template's LoS-excluded set is what tells them apart, not the (unchanged) painted area.
    const aim = px(AIM);
    await page.mouse.move(aim.x, aim.y);
    await page.waitForFunction(
      (key) => (window.__combatBoardDebug?.getLosExcludedKeys() ?? []).includes(key),
      SHELTERED_KEY,
      { timeout: 5000 },
    );

    // Screenshot the hovered, walled board for a human eyeball on the cosmetic muted-veil marker
    // itself — Pixi container fill isn't DOM-readable, so the behavior below is what's guarded.
    await page.screenshot({ path: SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[los-attack-area] hovered, walled board screenshot → ${SHOT}`);

    const excludedKeys = await page.evaluate(() => window.__combatBoardDebug!.getLosExcludedKeys());
    expect(excludedKeys).toContain(SHELTERED_KEY);
    expect(excludedKeys).not.toContain(EXPOSED_KEY);

    await page.close();
  }, 45000);
});
