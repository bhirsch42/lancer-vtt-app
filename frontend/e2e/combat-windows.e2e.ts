/**
 * Flow — COMBAT.app tool windows. There is no left tool rail; every authoring tool lives in a
 * GMS//OS window the EDIT/PLAY desktops open. This flow boots a seeded encounter (one placed mech)
 * **plus a real NPC pack served over the world-packs channel**, signs in as the GM, drives the
 * canonical `/combat/$encounterId` surface, and exercises the new windows:
 *
 *   - **PLAY read-back** — the always-on TURN ORDER HUD is present; there is no Inspector toggle
 *     (inspectors are per-unit) and no PLAY RESOLUTION/LOG window (combat feeds the shared
 *     COMMS.app). (Screenshot `COMBAT_SHOT`.)
 *   - **UNITS** — the tool rail's SCENE panel (`decisions/0203` point 5, amended): the Players/Enemies sections, the
 *     unplaced "not on board" marker, select + remove. (Screenshot `UNITS_SHOT`.)
 *   - **DEPLOY picker** — ADD ENEMY opens the transient picker listing real `npc_class` data + a tier
 *     selector; picking adds an UNPLACED enemy (the server's combatant count grows) and the picker
 *     self-closes. (Screenshot `PICKER_SHOT`.) This is the runtime proof the picker finds real NPC data.
 *   - **Map setup** — the other SCENE panel; the Board section resizes the grid (a real
 *     `resize_grid`). (Screenshot `MAP_SETUP_SHOT`.)
 *   - **mode-flip parking** — each desktop's windows park on flip and restore on return; the UNITS
 *     SCENE panel holds no mode state and stays open across the flip.
 *   - **undo via keyboard** — Ctrl/Cmd+Z undoes a real command, and does NOT fire while typing in an
 *     input (the `isTextEntry` guard).
 *
 * A second describe ("per-unit inspectors") seeds TWO placed mechs and proves the per-unit
 * inspector model: double-clicking two tokens opens two inspectors at once (re-double-click dedupes),
 * arming a second unit's Skirmish from its command menu replaces the first unit's aim (one armed
 * action board-wide: one targeting banner, naming the second unit's weapon), esc unwinds armed-action
 * → the menu back to its root → focused windows in order (`decisions/0189`), and the EDIT inspector renames + edits a base stat through existing
 * commands (asserted against the server's authoritative state). A mech's actions live in its token
 * command menu (`token-command-menu` Phase 4), which docks at the canvas's top-left under where the
 * sheets open, so the esc test moves the two sheets clear of it before arming. Screenshots: PLAY +
 * EDIT inspectors.
 *
 * **On-canvas konva double-clicks ARE driven here:** Konva has no per-token DOM node, so the
 * test computes a token's screen pixel from the board's centred view (captured once at load — the
 * board never re-centres) and dispatches a real `mouse.dblclick`. This is genuine OS-level mouse input
 * the canvas receives (not CDP into konva's scene graph); the on-canvas *click-to-place* drag remains a
 * manual trace. SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { grantedAffordanceKeys, applyEncounter, emptyEncounter, emptyRoster, gridExtent, type Combatant, type EncounterState, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Stack, WorldPackBytes } from "./harness";
import { bootStack, PLAYER_SLOT, resolveChrome, waitFor as waitForSettle, waitForAppBoot } from "./harness";
import { deployMech } from "../src/lib/encounter/deploy";
import { armBuildTool, boardCellPoint, firePanel, gotoStage, menuAction, nextRoundTab, openMapSetup, openUnitSheet, openUnitsPage, roundReadout, signInWithToken, stableBox, targetingBanner, unitsPage, waitForImgDecoded, setBoardMode } from "./steps";
import { shotDir } from "./artifacts";
import { TOP_INSET, PAD_LEFT, PAD_TOP, SNAP_THRESHOLD } from "../src/routes/home/windowGeometry";
import { combatStorageKey } from "../src/lib/encounter/windows";
import { DEPLOY_PICKER_WINDOW } from "../src/lib/encounter/combatInspector";

const chrome = resolveChrome();
const ENCOUNTER_ID = "arena";
const SHOT_DIR = shotDir();
const COMBAT_SHOT = process.env.COMBAT_SHOT ?? `${SHOT_DIR}/combat-windows-phase2.png`;
const UNITS_SHOT = process.env.UNITS_SHOT ?? `${SHOT_DIR}/combat-units-window.png`;
const PICKER_SHOT = process.env.PICKER_SHOT ?? `${SHOT_DIR}/combat-npc-picker.png`;
const MAP_SETUP_SHOT = process.env.MAP_SETUP_SHOT ?? `${SHOT_DIR}/combat-map-setup.png`;
const TMPL_WARN_SHOT = process.env.TMPL_WARN_SHOT ?? `${SHOT_DIR}/combat-template-warn.png`;
const MECH_PICKER_SHOT = process.env.MECH_PICKER_SHOT ?? `${SHOT_DIR}/combat-mech-picker-thumbnail.png`;
const GLOSSARY_SHOT = process.env.GLOSSARY_SHOT ?? `${SHOT_DIR}/combat-glossary-term.png`;

/** The real NPC content pack (33 `npc_class` entries), served over the world-packs channel. */
function npcPack(): WorldPackBytes {
  const bytes = readFileSync(resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp"));
  return { name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(bytes) };
}

/** A loadout mount, as `PilotData` carries it. */
type SeedMount = { type: string; slots: { weaponId: string }[] };

/**
 * A pilot flying an Everest (frame resolves → the spawned combatant has HP + a heat track), with
 * `mounts` in its one loadout (none by default).
 */
function everestPilot(mounts: SeedMount[] = []): PilotData {
  return {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [], printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "Everest One",
        frameId: "mf_standard_pattern_i_everest",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts }],
      },
    ],
    owner: "gm",
  };
}

/**
 * A roster with one GM-owned pilot flying an Atlas — the source the UNITS page's "＋ Add mech"
 * DEPLOY picker reads (`CombatApp`'s `pilots` prop, off the live roster, not the encounter). Atlas
 * rather than Everest deliberately: it has Massif's own vendored chassis art (`mf_atlas.png`), while
 * Everest's file (`mf_standard_pattern_i_everest.png`) is a substitute for Massif's placeholder
 * (`mechArt.ts`) — so the screenshot judges crop/aspect against the upstream art.
 */
function rosterWithAtlas(): RosterState {
  const pilot: PilotData = {
    id: "p2",
    callsign: "WARDEN",
    name: "Roster Pilot",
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
        id: "m2",
        name: "Warden One",
        frameId: "mf_atlas",
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l2", name: "Default", mounts: [] }],
      },
    ],
    owner: "gm",
  };
  const roster = emptyRoster();
  roster.pilots[pilot.id] = pilot;
  return roster;
}

/** A square encounter with one deployed Everest combatant placed at (4, 4). */
function seededEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Arena", "2d-square");
  const d = deployMech({ actorId: "gm", pilot: everestPilot(), mechIdx: 0, compendium, combatantId: "c1" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "c1", to: { grid: "square", x: 4, y: 4 } })).state;
  return s;
}

/** The server's authoritative combatant count for the seeded encounter (the real source of truth). */
function combatantCount(stack: Stack): number {
  return Object.keys(stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants).length;
}

/** The server's authoritative **effective** grid width for the seeded encounter (the W input's value). */
function gridWidth(stack: Stack): number {
  return gridExtent(stack.world.resolveEncounter(ENCOUNTER_ID).state).width;
}

/**
 * A SCENE panel's body wears `combat-windows.css` (the paper palette's padding and face), not the
 * browser's defaults: the rules are scoped to `.cw-host`, which every host of these bodies carries.
 */
async function expectCombatPageStyled(root: import("playwright-core").Locator): Promise<void> {
  const style = await root.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { padding: cs.paddingTop, font: cs.fontFamily };
  });
  expect(style.padding).toBe("16px");
  expect(style.font).toContain("Archivo");
}

/** Poll a predicate (ws settling) instead of a fixed sleep. */
async function waitFor(pred: () => boolean, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * Fill a commit-on-blur EDIT-inspector field, blur it, and assert the server registered the value.
 * A single fill→blur reliably commits — `NameField`/`StatField` (`lib/encounter/CombatWindows.tsx`)
 * now read the LIVE draft off a ref updated synchronously in `onChange` rather than a closure-captured
 * `useState` snapshot, so a blur that fires before React re-renders the input can no longer read a
 * stale pre-keystroke draft and snap back with no command dispatched (`inspector-field-commit-race`).
 * This used to retry fill→blur in a loop to route around that product race; no longer needed.
 *
 * **A separate, transport-level race remains**: `committed()` reads **server-authoritative** state
 * (`stack.world.resolveEncounter(...)`), and there is a genuine websocket round-trip between the
 * client-side `blur()` firing the command and the server applying it — `fill → blur → read
 * committed()` with no wait races that round-trip on principle, whether or not this box loses the
 * race today. This is NOT the `inspector-field-commit-race` product bug described above (that was
 * the client reading a stale pre-keystroke draft); it's us sampling the server with zero wait for
 * the ack to land. Wait for the authoritative echo via the shared settle helper instead of reading
 * once. The failing case was "EDIT inspector edits the unit definition (rename + base stat)",
 * error `field commit (Vanguard) did not register`.
 */
async function commitField(
  field: import("playwright-core").Locator,
  opts: { value: string; blur: () => Promise<void>; committed: () => boolean },
): Promise<void> {
  const { value, blur, committed } = opts;
  await field.fill(value);
  await blur();
  await waitForSettle(() => committed(), `field commit (${value}) did not register`);
}

/**
 * The stable EDIT window the geometry tests drag: the DEPLOY picker (`deploy-picker`), opened the way a
 * GM does — EDIT, the UNITS panel, ADD ENEMY. (Until `website-shell` 4.1 these tests dragged the
 * UNITS window, which is a SCENE panel now.) Returns the window's card (`.gms-card[data-gms-window]`).
 */
async function openEditPicker(page: import("playwright-core").Page) {
  await setBoardMode(page, "edit");
  const units = await openUnitsPage(page);
  await units.getByRole("button", { name: "Add enemy" }).click();
  const win = page.locator('[data-gms-window="deploy-picker"]');
  await win.locator(".cw-tierbar").waitFor({ timeout: 10000 });
  return win;
}

describe.skipIf(chrome === null)("COMBAT.app tool windows (Phase 2)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, rosterWithAtlas(), {
      encounters: { [ENCOUNTER_ID]: { snapshot: { state: seededEncounter() } } },
      packs: [npcPack()],
    });
  });

  // Leak guard: close any page a test left open — including one a THROWN test never reached
  // `page.close()` on — so a failure can't pile up live renderers that starve later flows.
  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("PLAY: the turn-order HUD is always on, and there's no Inspector toggle (it's per-unit now)", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");

    // PLAY is the default — the TURN ORDER HUD is on (no launcher), and the `2D · square` badge is gone.
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");
    expect(await page.locator(".combat-mode").count()).toBe(0);
    expect(await page.getByRole("button", { name: "Undo" }).isDisabled()).toBe(true);
    expect(await page.getByRole("button", { name: "Redo" }).isDisabled()).toBe(true);

    // There is no selection-bound Inspector toggle: inspectors are per-unit, opened by
    // double-clicking a token (proven in the per-unit-inspectors describe). There are no PLAY
    // RESOLUTION/LOG toggle windows either — PLAY has no toggle windows;
    // combat resolutions + command activity live in the shared COMMS.app feed.
    expect(await page.getByRole("button", { name: "Inspector" }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Resolution", exact: true }).count()).toBe(0);

    await page.screenshot({ path: COMBAT_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[combat-windows] PLAY screenshot → ${COMBAT_SHOT}`);
  }, 30000);

  test("EDIT: the UNITS page lists Players/Enemies, and the DEPLOY picker adds an unplaced enemy from real npc_class data", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");

    // Flip to EDIT and open UNITS, the tool rail's SCENE panel.
    await setBoardMode(page, "edit");
    await openUnitsPage(page);

    // The UNITS page shows the Players section with the deployed mech, and an empty Enemies section.
    // Scoped to the window: the app strip's DIRECTOR subtitle also says "players".
    await page.locator(".cw-units").getByText("Players").first().waitFor({ timeout: 10000 });
    await page.locator(".cw-units").getByText("Enemies").first().waitFor({ timeout: 10000 });
    expect(await page.getByRole("button", { name: /Everest One/ }).count()).toBeGreaterThan(0);
    await expectCombatPageStyled(unitsPage(page).locator(".cw-units"));
    await page.screenshot({ path: UNITS_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[combat-windows] UNITS screenshot → ${UNITS_SHOT}`);

    const before = combatantCount(stack);

    // ADD ENEMY opens the transient DEPLOY picker (its tier selector — picker-only — appears).
    await page.getByRole("button", { name: "Add enemy" }).click();
    await page.locator(".cw-tierbar").waitFor({ timeout: 10000 });
    // The picker lists real npc_class entries (served over the world-packs channel) + a tier selector.
    await page.locator(".cw-tier").nth(1).click(); // pick tier 2
    const pickCount = await page.locator(".cw-pick").count();
    expect(pickCount).toBeGreaterThan(0); // RUNTIME PROOF: the picker found real npc_class data
    await page.screenshot({ path: PICKER_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[combat-windows] NPC picker screenshot (${pickCount} classes) → ${PICKER_SHOT}`);

    // Clicking the first class STAGES it — a click does not deploy instantly — and expands its
    // template/optional-feature config panel; the ＋Deploy
    // button inside it commits the (here: default, no template/optional picks) spawn. The picker
    // self-closes (its body unmounts) once the deploy lands.
    await page.locator(".cw-pick").first().click();
    await page.locator(".cw-npc-config").waitFor({ timeout: 10000 });
    await page.locator(".cw-deploy-confirm").click();
    await page.locator(".cw-tierbar").waitFor({ state: "detached", timeout: 10000 });

    // The server's authoritative combatant count grew by one (the add landed), and the new enemy shows
    // in the Enemies section as "not on board" (unplaced — no auto-place, the no-default rule).
    await waitFor(() => combatantCount(stack) === before + 1);
    await page.getByText("not on board").first().waitFor({ timeout: 10000 });
    // AUTO-SELECT: deploying auto-selects the just-added unit, so the next map
    // click places it with no intervening roster-row click. The Enemies row renders selected
    // (`cw-unit-selected` / `aria-pressed=true`) straight out of the deploy — proving the picker's
    // `onDeployed` set the shared selection to the new combatant's id.
    await page.locator(".cw-unit.cw-unit-selected[aria-pressed='true']").waitFor({ timeout: 10000 });

    // ADD MECH opens the same DEPLOY picker in "mech" kind. The roster mech
    // (an Atlas, seeded above) is real chassis art in the picker's glyph slot — assert the
    // thumbnail `<img>` actually decoded (not the `nameGlyph(mechName)` fallback still showing).
    await page.getByRole("button", { name: "Add mech" }).click();
    await page.getByText("ADD MECH").first().waitFor({ timeout: 10000 });
    // The `<img>` attaches on React's render pass and its bytes arrive a beat later, so poll for
    // the decode instead of reading `complete` at the instant of attach — see
    // `waitForImgDecoded`'s header for why the boot precache does NOT make that read safe here.
    const thumb = await waitForImgDecoded(page, ".cw-pick-thumb");
    expect(thumb.naturalWidth).toBeGreaterThan(0); // RUNTIME PROOF: real chassis art decoded
    expect(thumb.complete).toBe(true);
    await page.screenshot({ path: MECH_PICKER_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[combat-windows] mech picker thumbnail screenshot → ${MECH_PICKER_SHOT}`);
  }, 30000);

  test("EDIT: the DEPLOY picker's template + optional-feature config panel composes a real spawn (npc-deploy-composition Phase 3)", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");

    await setBoardMode(page, "edit");
    await openUnitsPage(page);

    const before = combatantCount(stack);
    await page.getByRole("button", { name: "Add enemy" }).click();
    await page.locator(".cw-tierbar").waitFor({ timeout: 10000 });

    // Stage Ace (the v3 fixture's first sorted class) and apply the Veteran template + Veteran's
    // OWN "Parting Gift" optional pick — the config panel's template multi-select + per-source
    // optional-feature list (decision 8's budget chip attached, never enforced).
    await page.locator(".cw-pick", { hasText: "Ace" }).first().click();
    await page.locator(".cw-npc-config").waitFor({ timeout: 10000 });
    await page.locator(".cw-tmpl", { hasText: "Veteran" }).click();
    await page.locator(".cw-opt", { hasText: "Parting Gift" }).click();
    await page.locator(".cw-deploy-confirm").click();
    await page.locator(".cw-tierbar").waitFor({ state: "detached", timeout: 10000 });
    await waitFor(() => combatantCount(stack) === before + 1);

    // RUNTIME PROOF against the SERVER's authoritative state (not just the UI): the picker's clicks
    // actually threaded templateIds/optionalFeatureIds through deployNpc → spawnNpc → add_combatant.
    const combatants = Object.values(stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants) as Combatant[];
    const spawned = combatants.find((c) => c.name === "Ace" && (c.templateIds ?? []).includes("npct_veteran"));
    expect(spawned).toBeDefined();
    // The picked optional's action[] froze a composite granted affordance record onto base.affordances.
    expect(grantedAffordanceKeys(spawned!.base.affordances)).toContain("npcf_parting_gift_veteran:0");
    // Reinforced (Veteran's base Trait) stacks its structure/stress bonus onto Ace's base 1 → 2.
    expect(spawned!.base.maxStructure).toBe(2);
  }, 30000);

  test("EDIT: the DEPLOY picker's OWNER + SIDE rows deploy an NPC born owned (unit-control-assignment Phase E)", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");

    await setBoardMode(page, "edit");
    await openUnitsPage(page);

    const before = combatantCount(stack);
    await page.getByRole("button", { name: "Add enemy" }).click();
    await page.locator(".cw-tierbar").waitFor({ timeout: 10000 });

    // Pick the player owner. On the default NPC side that strands the unit in the hostile bucket, so
    // the CONTROL panel's stranding warning shows (advice, not a block); MAKE PC-SIDE flips the side.
    const ownerRow = page.getByRole("group", { name: "born owner" });
    await ownerRow.getByRole("button", { name: "Pilot One" }).click();
    const warn = page.locator(".cw-picker .cw-control-warn");
    await warn.waitFor({ timeout: 10000 });
    await warn.getByRole("button", { name: "MAKE PC-SIDE" }).click();
    await warn.waitFor({ state: "detached", timeout: 10000 });
    expect(await page.getByRole("group", { name: "born side" }).getByRole("button", { name: "PC", exact: true }).getAttribute("aria-pressed")).toBe("true");

    await page.locator(".cw-pick", { hasText: "Ace" }).first().click();
    await page.locator(".cw-npc-config").waitFor({ timeout: 10000 });
    await page.locator(".cw-deploy-confirm").click();
    await page.locator(".cw-tierbar").waitFor({ state: "detached", timeout: 10000 });
    await waitFor(() => combatantCount(stack) === before + 1);

    // RUNTIME PROOF against the SERVER's authoritative state: the new Ace was born owned by the
    // player slot, on the PC side — one add_combatant, no re-home.
    const combatants = Object.values(stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants) as Combatant[];
    const born = combatants.filter((c) => c.name === "Ace" && c.controllerSlotId === PLAYER_SLOT);
    expect(born).toHaveLength(1);
    expect(born[0]!.base.allegiance).toBe("pc");
  }, 30000);

  test("EDIT: a discouraged template's warn state does NOT reflow the chip (Session A finding a)", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");

    await setBoardMode(page, "edit");
    await openUnitsPage(page);

    await page.getByRole("button", { name: "Add enemy" }).click();
    await page.locator(".cw-tierbar").waitFor({ timeout: 10000 });
    await page.locator(".cw-pick", { hasText: "Ace" }).first().click();
    await page.locator(".cw-npc-config").waitFor({ timeout: 10000 });

    // Grunt ⇄ Veteran are mutually `prohibitTemplates`-flagged in the v3 fixture — the exact
    // "Veteran + Grunt together" case the finding names. Measure the Grunt chip's box BEFORE any
    // selection (not yet discouraged)…
    const gruntChip = page.locator(".cw-tmpl", { hasText: "Grunt" }).first();
    await gruntChip.waitFor({ timeout: 10000 });
    expect(await gruntChip.getAttribute("class")).not.toContain("cw-tmpl-warn");
    const before = await gruntChip.boundingBox();
    if (!before) throw new Error("Grunt chip has no box");

    // …then select Veteran, which trips Grunt into the discouraged (warn) state.
    await page.locator(".cw-tmpl", { hasText: "Veteran" }).first().click();
    await page.waitForFunction(
      () => {
        const chip = [...document.querySelectorAll(".cw-tmpl")].find((el) => el.textContent?.includes("Grunt"));
        return !!chip && chip.className.includes("cw-tmpl-warn");
      },
      { timeout: 10000 },
    );

    // The state changed (advisory, still fully clickable — never `disabled`), and CRUCIALLY the chip's
    // rendered box is unchanged: the warn state is purely dimension-stable (strikethrough + dashed +
    // muted, NO inserted glyph), so the chip row does not reflow. The old ⚠ glyph is gone entirely.
    expect(await gruntChip.getAttribute("class")).toContain("cw-tmpl-warn");
    expect(await gruntChip.isDisabled()).toBe(false);
    expect(await gruntChip.locator(".cw-tmpl-flag").count()).toBe(0);
    const after = await gruntChip.boundingBox();
    if (!after) throw new Error("Grunt chip lost its box");
    expect(Math.abs(after.width - before.width)).toBeLessThan(0.5);
    expect(Math.abs(after.height - before.height)).toBeLessThan(0.5);

    await page.locator(".cw-npc-config").screenshot({ path: TMPL_WARN_SHOT });
    // eslint-disable-next-line no-console
    console.log(`[combat-windows] template warn-state screenshot (Veteran on, Grunt struck-through) → ${TMPL_WARN_SHOT}`);
  }, 30000);

  test("Map setup: the tool rail's SCENE panel, its Board section resizes the grid (a real resize_grid)", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");

    // On the PLAY desktop: Map setup opens in either mode (a SCENE panel with no mode state).
    const setup = await openMapSetup(page);
    await setup.getByText("Board").first().waitFor({ timeout: 10000 });
    await expectCombatPageStyled(setup.locator(".cw-terrain"));

    const wBefore = gridWidth(stack);
    // Bump the board width via the W stepper (one undoable resize_grid).
    await page.getByRole("button", { name: "increase W" }).click();
    await waitFor(() => gridWidth(stack) === wBefore + 1);

    await page.screenshot({ path: MAP_SETUP_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[combat-windows] Map setup screenshot → ${MAP_SETUP_SHOT}`);
  }, 30000);

  test("mode-flip parks each desktop's windows and restores them on return; the UNITS page stays open", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");

    // Flip to EDIT — the rail's BUILD section shows, with no Units tool (UNITS is a SCENE panel) and no
    // Terrain toggle (Map setup replaced it); the PLAY HUD parks.
    await setBoardMode(page, "edit");
    await page.locator('.combat-tool-rail [data-tool-id="wall"]').waitFor({ timeout: 10000 });
    expect(await page.locator('.combat-tool-rail [data-tool-id="units"]').count()).toBe(0);
    expect(await page.getByRole("button", { name: "Terrain", exact: true }).count()).toBe(0);
    expect(await roundReadout(page).count()).toBe(0); // PLAY HUD parked

    // Open an EDIT-desktop window (the DEPLOY picker, from the UNITS page) so EDIT has its own open set to park.
    const units = await openUnitsPage(page);
    await units.getByRole("button", { name: "Add enemy" }).click();
    const picker = page.locator('[data-gms-window="deploy-picker"]');
    await picker.waitFor({ timeout: 10000 });

    // Flip back to PLAY — the HUD returns and EDIT's picker parks (its registry persists). The UNITS
    // page is the rail's, not a mode's: it stays open and filled.
    await setBoardMode(page, "play");
    await roundReadout(page).waitFor({ timeout: 10000 });
    expect(await picker.count()).toBe(0);
    await unitsPage(page).locator(".cw-units").waitFor({ timeout: 5000 });

    // Flip to EDIT once more — the parked picker RESTORES (geometry + open-state survived the flip).
    await setBoardMode(page, "edit");
    await picker.waitFor({ timeout: 10000 });
  }, 30000);

  test("undo via Ctrl/Cmd+Z reverses a real command, and does NOT fire while typing in an input", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");

    // Open Map setup and resize the board — a real, undoable resize_grid (enables undo).
    await setBoardMode(page, "edit");
    await openMapSetup(page);

    const w0 = gridWidth(stack);
    await page.getByRole("button", { name: "increase W" }).click();
    await waitFor(() => gridWidth(stack) === w0 + 1);
    const w1 = gridWidth(stack);
    // The Undo button now reflects the available command (server-reported undoState follows the change).
    await waitForSettle(async () => !(await page.getByRole("button", { name: /Undo/ }).isDisabled()), "the Undo button enables once the server reports the resize as undoable");

    // Guard FIRST: focus the board W input and press Ctrl+Z — it must NOT fire the undo (isTextEntry).
    await page.locator(".cw-dim-input").first().focus();
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(400);
    expect(gridWidth(stack)).toBe(w1); // unchanged — the shortcut was suppressed over the text input

    // Now move focus off the input and press Ctrl+Z — the undo fires and the board reverts.
    // Blur the focused element directly rather than clicking `body`: a body click lands at the
    // element's CENTRE, so whatever happens to render there receives it (that is exactly how
    // `room-autowall` sat red — a widened TERRAIN rail put a brush button under the point, and the
    // "blur" armed it). Blurring depends on no layout at all.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Control+z");
    await waitFor(() => gridWidth(stack) === w0);
  }, 30000);

  // Window persistence — ONE tightly-scoped proof: a title-bar drag on a STABLE window (EDIT's
  // DEPLOY picker — always openable, no combatant dependency) survives a real page reload via the per-mode
  // localStorage blob. This is the only tier that proves the real localStorage↔React-hydrate round
  // trip; the unit tier (`windows.test.ts`) proves the hydrate/serialize/stable-filter functions in
  // isolation but mocks neither a browser reload nor React's mount lifecycle. Kept deliberately
  // minimal — ONE window, ONE fixed-delta drag, a direct position assert, no extra timing-sensitive
  // waits beyond the feature's own ~200ms write-back debounce, because this flow flakes under
  // full-sweep load.
  test("combat-window-persistence: EDIT DEPLOY picker — a title-bar drag survives a reload (D2/D3 localStorage round trip)", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");

    const card = await openEditPicker(page);
    const titlebar = card.locator(".gms-titlebar");

    // Settle past the mount "power-on" animation before the FIRST measurement too (this window
    // just opened), so `before` is the resting geometry, not a mid-fade-in read.
    const before = await stableBox(card);

    // One fixed-delta title-bar drag — real OS-level mouse input (mirrors the TERRAIN paint
    // gesture's own mouse.move/down/up above), not CDP into React internals.
    const DX = 140;
    const DY = 90;
    const tb = await titlebar.boundingBox();
    if (!tb) throw new Error("DEPLOY picker titlebar not found");
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
    await page.mouse.down();
    await page.mouse.move(tb.x + tb.width / 2 + DX, tb.y + tb.height / 2 + DY, { steps: 5 });
    await page.mouse.up();

    const afterDrag = await stableBox(card);
    // Sanity check the drag itself landed (a generous bound — the re-render-per-delta gesture
    // loop can drop a step or two of a synthetic multi-step mouse move without affecting the
    // actual point under test below, which compares the POST-drag position directly rather
    // than re-deriving it from DX/DY).
    expect(afterDrag.x - before.x).toBeGreaterThan(DX / 2);
    expect(afterDrag.y - before.y).toBeGreaterThan(DY / 2);

    // The write-back is debounced ~200ms after the last change (the feature's own persistence
    // latency): wait until the stored geometry holds the dragged position before reloading.
    const persisted = (): Promise<{ x: number; y: number } | null> =>
      page.evaluate(
        ({ key, id }) => {
          const g = (JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, { x: number; y: number } | undefined>)[id];
          // Stored as fractions of the windows' workspace, COMBAT's own box on the stage.
          const ws = document.querySelector(".combat-app")!.getBoundingClientRect();
          return g ? { x: ws.left + g.x * ws.width, y: ws.top + g.y * ws.height } : null;
        },
        { key: combatStorageKey("edit"), id: DEPLOY_PICKER_WINDOW.id },
      );
    await waitForSettle(
      async () => {
        const p = await persisted();
        return p !== null && Math.abs(p.x + PAD_LEFT - afterDrag.x) < 2 && Math.abs(p.y + PAD_TOP - afterDrag.y) < 2;
      },
      "the dragged picker position reaches localStorage (the ~200ms write-back debounce)",
    );

    // RELOAD: the token auto-reclaims (roster-slot-identity), the combat URL restores, and the
    // per-mode registries rebuild from scratch — re-derive the EDIT DEPLOY picker from the
    // localStorage blob the drag above wrote.
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");
    await openEditPicker(page);

    // ASSERT-RETURNS: the reopened picker window lands at the DRAGGED position, not its spec
    // default — the real localStorage↔React-hydrate round trip, the exact wiring bug the unit
    // tier (which mocks localStorage) can't catch. `stableBox` (rather than a fixed sleep)
    // settles past the fresh mount's own power-on animation before comparing.
    const afterReload = await stableBox(page.locator('[data-gms-window="deploy-picker"]'));
    expect(Math.abs(afterReload.x - afterDrag.x)).toBeLessThan(2);
    expect(Math.abs(afterReload.y - afterDrag.y)).toBeLessThan(2);
  }, 30000);

  // Edge snap — ONE tightly-scoped proof: a title-bar drag on EDIT's DEPLOY picker (deterministic,
  // no combatant dependency, mirroring the drag test just above) that lands the card's left edge
  // within SNAP_THRESHOLD of the viewport's left edge, released, and asserted to have snapped to
  // EXACTLY 0 — the mis-threaded-prop / wrong-neighbor-query / inverted-dragId-guard bug class the
  // unit tier (which never touches the DOM or a real gesture) can't see. Single window, one
  // fixed-delta drag, a direct position assert, `stableBox`'s settle-poll, no extra timing waits —
  // this flow flakes under full-sweep load.
  test("combat-window-snap: EDIT DEPLOY picker — an edge drag snaps to exactly COMBAT's left edge", async () => {
    const page = await stack.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");

    const card = await openEditPicker(page);
    const titlebar = card.locator(".gms-titlebar");

    // Settle past the mount "power-on" animation before the first measurement (this window just
    // opened), so `before` is the resting geometry, not a mid-fade-in read.
    const before = await stableBox(card);

    // A single fixed-delta title-bar drag whose END position lands the card's left edge just
    // inside SNAP_THRESHOLD (8px) of COMBAT's left edge — the windows' workspace is COMBAT's own
    // box on the shell's stage, right of the app strip — with real OS-level mouse input (mirrors
    // the drag-survives-reload test just above), not CDP into React internals. The horizontal delta
    // is derived from the CURRENT card position (not hardcoded) so the test doesn't depend on
    // DEPLOY_PICKER_WINDOW's literal default geometry; the vertical delta is 0 so only the X axis snaps.
    const ws = (await page.locator(".combat-app").boundingBox())!;
    const TARGET_CARD_X = ws.x + SNAP_THRESHOLD / 2; // within threshold, so the drag snaps exactly to the edge
    const dx = Math.round(TARGET_CARD_X - before.x);
    const tb = await titlebar.boundingBox();
    if (!tb) throw new Error("DEPLOY picker titlebar not found");
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
    await page.mouse.down();
    await page.mouse.move(tb.x + tb.width / 2 + dx, tb.y + tb.height / 2, { steps: 5 });
    await page.mouse.up();

    // ASSERT EXACT SNAP: the settled card's left edge is exactly COMBAT's — pulled onto the edge by
    // `resolveSnap`, not merely "close" to where the drag delta alone would have landed it.
    const after = await stableBox(card);
    expect(Math.abs(after.x - ws.x)).toBeLessThan(1);
  }, 30000);

  // Dock zones — the ONE deterministic dock-zone proof: a title-bar drag on EDIT's DEPLOY picker
  // (mirrors the two drag tests above) whose CURSOR (not the card) ends within DOCK_ZONE_HIT of the
  // viewport's top edge, which `resolveDockZone` resolves to "maximize". The proof is that the dock
  // COMMIT fired: the window snapped to the top-left AND *expanded to (near) the full viewport
  // width* — a width change a plain drag/reposition never produces, so it isolates the zone-commit
  // path distinctly from snap-to-edge.
  //
  // What is deliberately NOT asserted, and why: the `.gms-card` bounding box does NOT equal
  // `zoneGeometry("maximize").size`. The outer `.gms-window` is `max-width: calc(100vw - 16px)` with
  // 48px L/R padding, so the maximized card renders `innerWidth - 16 - 96` wide (inset, not size.w);
  // and `WindowFrame` never applies `size.h` to layout — window height is content-driven, capped (not
  // stretched) by the `--gms-win-h` max-height, so a sparse-content window stays content-height when
  // maximized. Asserting card box == size would be asserting a stretch the frame never performs. The committed *geometry* (full
  // maximize width + top-left origin) is the deterministic part; the dock-zone *feel* over the board
  // is a human eyeball call, never a deterministic assert.
  test("combat-window-snap: EDIT DEPLOY picker — a drag-cursor-to-top-edge dock commits the maximize (full-width, top-left)", async () => {
    const page = await stack.newPage();
    const VIEWPORT = { width: 1440, height: 900 };
    await page.setViewportSize(VIEWPORT);
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot");

    const card = await openEditPicker(page);
    const titlebar = card.locator(".gms-titlebar");

    // Settle past the mount "power-on" animation before dragging (this window just opened). The
    // pre-dock width is the baseline the post-dock width must clearly exceed (proves it EXPANDED).
    const before = await stableBox(card);

    // A single title-bar drag — real OS-level mouse input (mirrors the two drag tests above) —
    // that ends with the cursor at y=5, well within `DOCK_ZONE_HIT` (12px) of the top inset's
    // edge (`TOP_INSET`, 34px), which `resolveDockZone` resolves to "maximize" independent of the
    // horizontal position (top wins the corners).
    const tb = await titlebar.boundingBox();
    if (!tb) throw new Error("DEPLOY picker titlebar not found");
    const startX = tb.x + tb.width / 2;
    const startY = tb.y + tb.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX, 5, { steps: 5 });
    await page.mouse.up();

    // ASSERT MAXIMIZE COMMIT: card snapped to the viewport's top-left (x=0, y=TOP_INSET) AND expanded
    // to the FULL viewport width, which is what `zoneGeometry("maximize")` computes by construction
    // (a card spanning 0…vp.w). This used to expect `innerWidth - 16 - 96` and called that "(near)
    // full width" — it was pinning a defect, not the contract: `.gms-window`'s `max-width` capped the
    // padded OUTER box at `100vw - 16px` while the geometry model's `size.w` is the CARD, so the 96px
    // of deskmat pad came out of the card and a maximized window left a 112px dead strip down the
    // right of the screen. The cap now adds the pad back (`calc(100vw + 96px)`), so the card reaches
    // the edge and the assertion can state the real invariant.
    // The workspace is COMBAT's own box on the stage, so "full width" is its width, from its left edge.
    const ws = (await page.locator(".combat-app").boundingBox())!;
    const after = await stableBox(card);
    expect(Math.abs(after.x - ws.x)).toBeLessThan(2);
    expect(Math.abs(after.y - (ws.y + TOP_INSET))).toBeLessThan(2);
    expect(Math.abs(after.width - ws.width)).toBeLessThan(3);
    expect(after.width).toBeGreaterThan(before.width + 100);

    // …and the card does not hang off the BOTTOM of the screen. `WindowFrame` still applies no inline
    // height (a window stays content-driven), so this is deliberately not an equality against
    // `zoneGeometry("maximize").size.h` — a short body legitimately makes a short card, and asserting
    // equality here is the known false RED. The real contract is the ceiling: `.gms-card`'s
    // `max-height: var(--gms-win-h)` means the rendered card can never exceed the height the dock
    // zone committed, so a maximized card's bottom lands on the viewport bottom at the latest.
    // Before that cap existed the content host was capped at `size.h` INSTEAD, which stacked the
    // card's own chrome on top (title bar + any tab strip + borders) and pushed the bottom off-screen.
    const committedH = ws.height - TOP_INSET; // zoneGeometry("maximize") — card top at TOP_INSET
    expect(after.height).toBeLessThanOrEqual(committedH + 1);
    expect(after.y + after.height).toBeLessThanOrEqual(VIEWPORT.height + 1);
  }, 30000);
});

// ── Per-unit double-click inspectors ─────────────────────────────────────────────

const PLAY_INSPECTOR_SHOT = process.env.PLAY_INSPECTOR_SHOT ?? `${SHOT_DIR}/combat-play-inspector.png`;
const EDIT_INSPECTOR_SHOT = process.env.EDIT_INSPECTOR_SHOT ?? `${SHOT_DIR}/combat-edit-inspector.png`;

// The two inspector tokens live in the board's far-LEFT column, low. A PLAY inspector first opens in
// the free lane right of the docked command menu (`windowLane.ts`, `decisions/0191`): at 1440×900
// with the GM's menu shown the card spans x≈578–1104 and y≈136–700, which covers the whole right of
// the board, so the second double-click (and the dedupe re-click of the first) must land LEFT of the
// lane. Column 1 is x≈357, under the menu's column; rows 9 and 11 (y≈589 and ≈669) sit below the
// menu's card. (Until `board-tool-rail` Phase 2 the pane opened at x≈336 and the tokens sat in the
// far-right columns 18–19 to clear it; the 20-wide board is kept so the fixture's layout is unchanged.)
const ALPHA_CELL = { x: 1, y: 9 } as const;
const BRAVO_CELL = { x: 1, y: 11 } as const;
/**
 * Each inspector unit carries a DIFFERENT weapon, so targeting mode's banner ("Select target for
 * <weapon>") names whose aim is armed: Alpha an Assault Rifle, Bravo a Pistol.
 */
const ALPHA_WEAPON = { id: "mw_assault_rifle", name: "Assault Rifle" } as const;
const BRAVO_WEAPON = { id: "mw_pistol", name: "Pistol" } as const;

/** A 20×12 square encounter with TWO placed, distinctly-named, distinctly-armed Everests (Alpha + Bravo, far-left column). */
function twoUnitEncounter(): EncounterState {
  const compendium = loadCoreCompendium();
  let s = emptyEncounter(ENCOUNTER_ID, "Arena", "2d-square");
  // A known, modest grid so the test can compute a token's on-screen centre from the centred board.
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 20, height: 12 })).state;
  const units = [
    ["c1", "Alpha", ALPHA_CELL, { type: "Main", slots: [{ weaponId: ALPHA_WEAPON.id }] }],
    ["c2", "Bravo", BRAVO_CELL, { type: "Flex", slots: [{ weaponId: BRAVO_WEAPON.id }] }],
  ] as const;
  for (const [id, name, cell, mount] of units) {
    const d = deployMech({ actorId: "gm", pilot: everestPilot([{ type: mount.type, slots: [...mount.slots] }]), mechIdx: 0, compendium, combatantId: id });
    if (!d.ok) throw new Error(d.error);
    s = unwrap(applyEncounter(s, d.value)).state;
    s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: id, to: { grid: "square", x: cell.x, y: cell.y } })).state;
    s = unwrap(applyEncounter(s, { type: "set_combatant_name", actorId: "gm", combatantId: id, name })).state;
  }
  // Alpha carries a status so the inspector's status rail renders a chip — the fixture for the
  // brutalist status-tooltip hover assertion (quick-status-tooltips). Prone is inert for the
  // other inspector tests (it gates no action they drive).
  s = unwrap(applyEncounter(s, { type: "apply_status", actorId: "gm", combatantId: "c1", status: "Prone" })).state;
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app per-unit inspectors (Phase 3)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, { encounters: { [ENCOUNTER_ID]: { snapshot: { state: twoUnitEncounter() } } } });
  });

  // Leak guard: close any page a test left open — including one a THROWN test never reached
  // `page.close()` on — so a failure can't pile up live renderers that starve later flows.
  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  /** Double-click the token at `cell`, at the point the board itself reports for that cell. */
  async function dblclickToken(page: import("playwright-core").Page, cell: { x: number; y: number }): Promise<void> {
    const c = await boardCellPoint(page, cell);
    await page.mouse.dblclick(c.x, c.y);
  }

  /** The count of open per-unit inspector windows (EDIT only, titled "EDIT · …"). */
  function inspectorCount(page: import("playwright-core").Page, prefix: "EDIT"): Promise<number> {
    return page.locator(".gms-window").filter({ hasText: `${prefix} ·` }).count();
  }

  async function loginAndOpenCombat(page: import("playwright-core").Page): Promise<void> {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithToken(page, "gm");
    await gotoStage(page, stack, ENCOUNTER_ID);
    await waitForAppBoot(page.locator(".combat-stage-wrap"), "combat board (Arena) after SPA boot");
    await waitForAppBoot(roundReadout(page), "PLAY round header after SPA boot"); // PLAY default
  }

  // Regression (quick-terrain-paint): the tile brush must stay ARMED after a pick so a press actually
  // paints. A prior bug disarmed it on every render, so clicking a brush did nothing. This drives the
  // real gesture (pick the Mud tile from the rail's palette → press an empty cell) and
  // asserts the SERVER's authoritative terrain map gains the cell as a tile reference
  // (`terrain-tile-types` Phase 4), so a re-introduction of the disarm bug fails here.
  test("BUILD Tile: picking a palette tile and pressing an empty cell paints the tile (server-authoritative)", async () => {
    const page = await stack.newPage();
    await loginAndOpenCombat(page);

    // Terrain authoring lives on the EDIT desktop. Flip to EDIT and arm the rail's Tile tool.
    await setBoardMode(page, "edit");
    const palette = await armBuildTool(page, "tile");

    const terrainCount = () => Object.keys(stack.world.resolveEncounter(ENCOUNTER_ID).state.terrain).length;
    const before = terrainCount();

    // Pick the Mud tile (not Thick brush: T arms that one, the default, and a second pick of the
    // armed tile disarms it) — after the fix the tile brush STAYS armed (the button reads
    // pressed). Poll the attribute directly (the shared `waitFor` takes a SYNC predicate, so it
    // can't await this). Palette buttons carry `data-tile-id`.
    const mud = palette.locator('button[data-tile-id="mud"]');
    await mud.click();
    const armedBy = Date.now();
    while ((await mud.getAttribute("aria-pressed")) !== "true") {
      if (Date.now() - armedBy > 5000) throw new Error("Mud tile never armed (aria-pressed stayed false) — disarm regression");
      await page.waitForTimeout(50);
    }

    // Press an empty cell — a click (no drag) is a one-cell box that commits a single set_terrain, at
    // the pixel the board reports for the cell. Cell (1,9) is low on the board's left, clear of the
    // palette beside the rail and of any unit, so the press lands on canvas.
    const c = await boardCellPoint(page, { x: 1, y: 9 });
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    await page.mouse.up();

    await waitFor(() => terrainCount() === before + 1);
    expect(stack.world.resolveEncounter(ENCOUNTER_ID).state.terrain["1,9"]).toEqual({ tile: "mud" });
    await page.close();
  }, 30000);

  test("PLAY has one sheet, the unit panel: a double-click expands it, and selecting another unit carries it over; no inspector window opens", async () => {
    const page = await stack.newPage();
    await loginAndOpenCombat(page);

    const alpha = await openUnitSheet(page, "c1");

    // quick-mech-inspector-repair-end — Task 1: the mech sheet shows a Repair Cap "remaining / max"
    // readout (the frozen `repairCapMax`); Task 2: before this mech's turn the header has no turn button
    // at all (`token-command-menu` 2c removed ACTIVATE TURN; END TURN shows only while it is acting).
    await alpha.locator(".unit-sheet-repair").first().waitFor({ timeout: 5000 });
    expect(await alpha.locator(".unit-sheet-repair").first().getAttribute("aria-label")).toMatch(/^repair cap \d+ of \d+$/);
    expect(await alpha.locator("button.unit-sheet-activate").count()).toBe(0);
    await page.screenshot({ path: PLAY_INSPECTOR_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[combat-windows] PLAY sheet screenshot → ${PLAY_INSPECTOR_SHOT}`);

    // Selecting Bravo carries the one sheet over (`projects/unit-panel.md`: expansion survives a
    // selection switch), and no `inspector:` window exists in PLAY. Bravo's token sits under the
    // expanded sheet at the stage's bottom-left, so the GM selects it from the round header's to-act list.
    await nextRoundTab(page).click();
    await page.getByTestId("round-header-toact").locator('[data-combatant-id="c2"]').click();
    await waitForSettle(async () => (await alpha.getAttribute("data-unit-id").catch(() => null)) === "c2", "the sheet follows the selection to Bravo", { timeoutMs: 8000 });
    expect(await page.locator(".uic.is-sheet").count()).toBe(1);
    expect(await page.locator('[data-gms-window^="inspector:"]').count()).toBe(0);
    await page.close();
  }, 30000);

  // quick-status-tooltips: the inspector's status chip is a glossary `<Term>` (not a browser-native
  // `title=`), and EVERY status — here Prone, seeded on Alpha — has a curated blurb. Hovering the
  // chip must portal the `.term-pop` popover with the status name + its RAW description.
  test("hovering a status chip reveals the brutalist tooltip with the status's description", async () => {
    const page = await stack.newPage();
    await loginAndOpenCombat(page);

    const alpha = await openUnitSheet(page, "c1");

    const chip = alpha.locator(".unit-sheet-status").first();
    await chip.waitFor({ timeout: 5000 });
    expect((await chip.innerText()).trim().toUpperCase()).toBe("PRONE"); // uppercased by CSS; DOM text is "Prone"
    // The native browser tooltip is gone — the chip carries no `title` attribute anymore.
    expect(await chip.getAttribute("title")).toBeNull();

    // Hover → the portalled popover (role=tooltip) appears with the name + RAW blurb.
    await chip.hover();
    const tip = page.locator(".term-pop[role='tooltip']");
    await tip.waitFor({ state: "visible", timeout: 5000 });
    const tipText = await tip.innerText();
    expect(tipText).toContain("Prone");
    expect(tipText).toContain("Attacks against you get +1 accuracy");

    // combat-glossary: the stat strip's labels are glossary terms too. Hovering SAVE TGT swaps the
    // one open popover for the Save Target rule.
    await alpha.locator(".unit-sheet-stat-label .term", { hasText: "SAVE TGT" }).hover();
    await page.locator(".term-pop[role='tooltip']", { hasText: "must match or beat your Save Target" }).waitFor({ state: "visible", timeout: 5000 });
    expect(await page.locator(".term-pop").count()).toBe(1);
    await page.screenshot({ path: GLOSSARY_SHOT, fullPage: false });

    // heat-info-card: the (i) beside HEAT opens the heat card, whole at 1440x900. The popover cannot
    // scroll (pointer-events: none, capped at 60vh), so its last line must end inside it.
    await page.setViewportSize({ width: 1440, height: 900 });
    await alpha.locator("[aria-label='About heat']").first().click();
    const card = page.locator(".term-pop[data-term-pop='card:heat']");
    await card.waitFor({ state: "visible", timeout: 5000 });
    expect(await card.innerText()).toContain("1 stress: meltdown at the end of its next turn");
    const cardBox = (await card.boundingBox())!;
    const lastBox = (await card.locator("p", { hasText: "Shedding heat." }).boundingBox())!;
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);
    expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(900);
    await page.close();
  }, 30000);

  // ll1-readiness 3.2: Blinded and Soft Cover had no blurb, so their chips read "No description on
  // file." The GM applies both to Bravo; each chip's popover now carries its rule.
  test("Blinded and Soft Cover chips explain themselves", async () => {
    const room = stack.world.resolveEncounter(ENCOUNTER_ID);
    room.handle("gm", { type: "encounter_command", seq: 1, command: { type: "apply_status", actorId: "gm", combatantId: "c2", status: "Blinded" } });
    room.handle("gm", { type: "encounter_command", seq: 2, command: { type: "apply_status", actorId: "gm", combatantId: "c2", status: "Soft Cover" } });
    try {
      const page = await stack.newPage();
      await loginAndOpenCombat(page);
      const bravo = await openUnitSheet(page, "c2");
      for (const [name, rule] of [
        ["Blinded", "line of sight only to adjacent spaces"],
        ["Soft Cover", "ranged attacks against you are made at +1 difficulty"],
      ] as const) {
        const chip = bravo.locator(".unit-sheet-status", { hasText: name });
        await chip.waitFor({ timeout: 5000 });
        await chip.hover();
        const tip = page.locator(".term-pop[role='tooltip']", { hasText: name });
        await tip.waitFor({ state: "visible", timeout: 5000 });
        expect((await tip.innerText()).toLowerCase()).toContain(rule); // the popover capitalizes the blurb
      }
      await page.close();
    } finally {
      room.handle("gm", { type: "encounter_command", seq: 3, command: { type: "remove_status", actorId: "gm", combatantId: "c2", status: "Blinded" } });
      room.handle("gm", { type: "encounter_command", seq: 4, command: { type: "remove_status", actorId: "gm", combatantId: "c2", status: "Soft Cover" } });
    }
  }, 30000);

  /** The shown command menu of `unitId` is shown on its fire card, the screen a fire sequence targets from. */
  async function menuOutOnFireCard(page: import("playwright-core").Page, unitId: string): Promise<boolean> {
    const menu = page.locator(`.tcm-presence[data-unit-id="${unitId}"]:not(.is-leaving) .tcm[role='dialog']`);
    const cls = await menu.getAttribute("class", { timeout: 1000 }).catch(() => null);
    return cls !== null && (await menu.locator(".tcm-card.is-active[data-screen='fire']").count()) === 1;
  }

  test("at most one action is armed board-wide: arming a second unit's Skirmish from its command menu replaces the first unit's aim", async () => {
    const page = await stack.newPage();
    await loginAndOpenCombat(page);

    // Arm Alpha's Skirmish from its command menu (opened by clicking its token; the weapon arms
    // with the row). Targeting mode shows ONE banner, naming Alpha's weapon, and Alpha's menu stays
    // out on its fire card (a fire sequence targets from the menu, `barrage-card-submenu`).
    await menuAction(page, "c1", ["Attack", "Skirmish", ALPHA_WEAPON.name]);
    await targetingBanner(page).waitFor({ timeout: 10000 });
    expect(await targetingBanner(page).count()).toBe(1); // exactly one armed (Alpha's)
    expect(await targetingBanner(page).locator(".tcm-tgt-title").innerText()).toMatch(new RegExp(ALPHA_WEAPON.name, "i"));
    await firePanel(page).waitFor({ timeout: 8000 });
    expect(await firePanel(page).locator(".tcm-row.is-weapon.is-selected").innerText()).toMatch(new RegExp(ALPHA_WEAPON.name, "i"));
    await waitForSettle(() => menuOutOnFireCard(page, "c1"), "Alpha's menu stays out on its fire card while its shot is armed", { timeoutMs: 8000 });

    // Now arm Bravo's Skirmish from ITS menu → the single board-wide aim moves to Bravo; Alpha's
    // disarms. Still exactly one banner (and one fire card) board-wide, now naming Bravo's weapon
    // (a Pistol Alpha does not carry), and Bravo's menu is the one showing its fire card.
    // With an aim armed a click on Bravo's token would FIRE at it; the GM's no-fire route to
    // another unit is the round header's "to act" list (the TURN rail's chip is retired,
    // `decisions/0190`). Its row selects Bravo and pans to it.
    await nextRoundTab(page).click();
    await page.getByTestId("round-header-toact").locator('[data-combatant-id="c2"]').click();
    expect(await targetingBanner(page).count()).toBe(1); // selecting Bravo did not fire or disarm
    await menuAction(page, "c2", ["Attack", "Skirmish", BRAVO_WEAPON.name]);
    await waitForSettle(
      async () => /pistol/i.test((await targetingBanner(page).locator(".tcm-tgt-title").innerText({ timeout: 1000 }).catch(() => "")) ?? ""),
      "the banner names Bravo's weapon once Bravo's Skirmish is armed",
      { timeoutMs: 10000 },
    );
    expect(await targetingBanner(page).count()).toBe(1); // still exactly one (Alpha disarmed)
    expect(await targetingBanner(page).locator(".tcm-tgt-title").innerText()).not.toMatch(new RegExp(ALPHA_WEAPON.name, "i"));
    // Bravo's menu goes to its fire card once the commitment's render has landed (the menu's
    // screen follows the tree in an effect, a render after the banner's).
    await firePanel(page).waitFor({ timeout: 8000 });
    expect(await firePanel(page).count()).toBe(1);
    expect(await firePanel(page).locator(".tcm-row.is-weapon.is-selected").innerText()).toMatch(new RegExp(BRAVO_WEAPON.name, "i"));
    await waitForSettle(() => menuOutOnFireCard(page, "c2"), "Bravo's menu stays out on its fire card while its shot is armed", { timeoutMs: 8000 });
    await page.close();
  }, 45000);

  test("EDIT inspector edits the unit definition (rename + base stat, via existing commands)", async () => {
    const page = await stack.newPage();
    await loginAndOpenCombat(page);

    // Flip to EDIT, then double-click a token → its EDIT (definition) inspector.
    await setBoardMode(page, "edit");
    await dblclickToken(page, ALPHA_CELL);
    await page.getByText("EDIT · Alpha").first().waitFor({ timeout: 10000 });
    expect(await inspectorCount(page, "EDIT")).toBe(1);

    const editor = page.locator(".gms-window").filter({ hasText: "EDIT · Alpha" });
    await editor.getByLabel("unit name").waitFor({ timeout: 10000 });
    await editor.getByLabel("Max HP").waitFor({ timeout: 10000 });
    await page.screenshot({ path: EDIT_INSPECTOR_SHOT, fullPage: false });
    // eslint-disable-next-line no-console
    console.log(`[combat-windows] EDIT inspector screenshot → ${EDIT_INSPECTOR_SHOT}`);

    // Rename (set_combatant_name) — commit on blur (click Max HP to blur), assert the SERVER's
    // authoritative state.
    await commitField(editor.getByLabel("unit name"), {
      value: "Vanguard",
      blur: () => editor.getByLabel("Max HP").click(),
      committed: () => stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["c1"]?.name === "Vanguard",
    });
    // The rename re-titles the window "EDIT · Vanguard" — rebind to the renamed window.
    await page.getByText("EDIT · Vanguard").first().waitFor({ timeout: 10000 });
    const renamed = page.locator(".gms-window").filter({ hasText: "EDIT · Vanguard" });

    // Edit a base stat (edit_combatant_base) — set Max HP, assert the frozen base changed server-side.
    await commitField(renamed.getByLabel("Max HP"), {
      value: "33",
      // blur → commit. NOT `page.locator("body").click()`, which this comment used to call "a
      // neutral target with no side effect" — it isn't: that click lands at the body's CENTRE and is
      // received by whatever renders there, which is precisely how `room-autowall` sat red for days
      // (a widened TERRAIN rail moved a brush button under the point, so the "blur" armed the brush).
      // Blur the focused element directly — it does what this step actually wants, and depends on no
      // layout at all.
      blur: () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()),
      committed: () => stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants["c1"]?.base.maxHp === 33,
    });

    // Delete the unit (remove_combatant) → the server drops it AND its inspector AUTO-CLOSES. (A single
    // frame may show the fallback "EDIT · <id>" title before the close effect fires, so poll to 0.)
    const before = Object.keys(stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants).length;
    await renamed.getByRole("button", { name: /Delete unit/ }).click();
    await waitFor(() => Object.keys(stack.world.resolveEncounter(ENCOUNTER_ID).state.combatants).length === before - 1);
    const closed = Date.now();
    while ((await inspectorCount(page, "EDIT")) !== 0) {
      if (Date.now() - closed > 10000) throw new Error("EDIT inspector did not auto-close after the unit was deleted");
      await page.waitForTimeout(50);
    }
    await page.close();
  }, 30000);
});
