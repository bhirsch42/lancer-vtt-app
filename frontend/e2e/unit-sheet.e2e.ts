/**
 * Flow — **the unit sheet** (`unit-sheet-redesign` 8.3): one sheet for every mech, NPC and pilot,
 * on a landing-zone-shaped board (Beakman, a player's Everest; an Elite Berserker; a pilot on foot).
 *
 *   1. **A player's own mech.** The player opens Beakman, expands a weapon's rule text inline, and
 *      steps HP down with the −/+ stepper (a real `set_hp`, read back off the server). The player's
 *      sheet has no GM strip and no status editor. The GM, on the same mech, adds a status from the
 *      statuses row and removes it with the chip's ×.
 *   2. **The GM's NPC.** The GM opens the Elite Berserker, grants +1 DIFFICULTY · NEXT ATTACK from
 *      the RULE tray, collapses the sheet and reopens it: RULE is still open (the tray memory). REVEAL
 *      → LOADOUT, then AS PLAYERS SEE IT shows the masked card, weapons revealed and HP hidden, with
 *      the strip kept under it.
 *   3. **A second client.** The player opens the same Berserker and sees the masked card: hatched
 *      vitals and the weapon rows LOADOUT revealed, no strip.
 *   4. **Width.** The sheet, RULE tray open, has no horizontal overflow (`scrollWidth <=
 *      clientWidth`) at the expanded panel's single-column 440px (4 stats across), set wider (8
 *      across), nor set to 380px.
 *   5. **A pilot on foot.** The GM's pilot sheet has no buttons but the state line's, the −/+
 *      steppers, the GRIT die, the loadout rows' rule toggles, the statuses row's editor, and the GM
 *      strip.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, emptyRoster, freshActivation, type Combatant, type EncounterState, type PilotData, type RosterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { Stack, WorldPackBytes } from "./harness";
import { bootStack, resolveChrome, PLAYER_SLOT, waitFor } from "./harness";
import { deployMech, deployNpc, deployPilot, npcDeployOptions, type DeployResult } from "../src/lib/encounter/deploy";
import { closeUnitSheet, gmTray, openCombat, openUnitSheet, signInWithToken } from "./steps";
import { shotDir } from "./artifacts";

const chrome = resolveChrome();
const ENC = "unit-sheet-lz";
const NPC_PACK_PATH = resolve(import.meta.dir, "../../packages/compendium/test/fixtures/lancer-npc-data-v3.lcp");
const npcPack = (): WorldPackBytes => ({ name: "lancer-npc-data-v3.lcp", bytes: new Uint8Array(readFileSync(NPC_PACK_PATH)) });
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_PACK_PATH)))]);

const MECH = { id: "beakman", name: "Beakman", cell: { x: 4, y: 4 } };
const NPC = { id: "berserker", name: "Berserker", cell: { x: 7, y: 4 } };
const FOOT = { id: "warbler", callsign: "Warbler", cell: { x: 4, y: 7 } };

function pilot(args: { id: string; callsign: string; gear: string[]; mechs: PilotData["mechs"] }): PilotData {
  return {
    id: args.id,
    callsign: args.callsign,
    name: "Terry Hornswoggler",
    level: 2,
    mechSkills: { hull: 1, agi: 1, sys: 1, eng: 1 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: args.gear,
    printedMechs: {},
    mechs: args.mechs,
    owner: PLAYER_SLOT,
  };
}

const MECH_PILOT = pilot({
  id: "p-cade",
  callsign: "Cade",
  gear: [],
  mechs: [{ id: "m1", name: MECH.name, frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }] }] }],
});
const FOOT_PILOT = pilot({ id: "p-warbler", callsign: FOOT.callsign, gear: ["pg_light_signature", "pg_light_hardsuit", "pg_patch"], mechs: [] });

function roster(): RosterState {
  return { ...emptyRoster(), pilots: { [MECH_PILOT.id]: MECH_PILOT, [FOOT_PILOT.id]: FOOT_PILOT } };
}

function place(s: EncounterState, args: { add: DeployResult; patch: Partial<Combatant>; cell: { x: number; y: number } }): EncounterState {
  const { add, patch, cell } = args;
  if (!add.ok) throw new Error(add.error);
  const combatant: Combatant = { ...add.value.combatant, ...patch };
  s = unwrap(applyEncounter(s, { ...add.value, combatant })).state;
  return unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: combatant.id, to: { grid: "square", ...cell } })).state;
}

function seededEncounter(): EncounterState {
  const berserker = npcDeployOptions(compendium).find((o) => o.id === "npcc_berserker");
  if (!berserker) throw new Error("the v3 pack has no Berserker");
  let s = emptyEncounter(ENC, "Landing Zone", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 12, height: 12 })).state;
  s = place(s, { add: deployMech({ actorId: "gm", pilot: MECH_PILOT, mechIdx: 0, compendium, combatantId: MECH.id }), patch: { controllerSlotId: PLAYER_SLOT }, cell: MECH.cell });
  s = place(s, { add: deployNpc({ actorId: "gm", npcClass: berserker.npcClass, tier: 1, compendium, templateIds: ["npct_elite"], combatantId: NPC.id }), patch: { name: NPC.name }, cell: NPC.cell });
  s = place(s, { add: deployPilot({ actorId: "gm", pilot: FOOT_PILOT, compendium, combatantId: FOOT.id }), patch: { controllerSlotId: PLAYER_SLOT }, cell: FOOT.cell });
  return { ...s, activation: freshActivation() };
}

describe.skipIf(chrome === null)("the unit sheet (unit-sheet-redesign 8.3)", () => {
  let stack: Stack;
  const server = () => stack.world.resolveEncounter(ENC).state;

  beforeAll(async () => {
    stack = await bootStack(chrome!, roster(), { encounters: { [ENC]: { snapshot: { state: seededEncounter() } } }, packs: [npcPack()] });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterAll(async () => {
    await stack?.stop();
  });

  async function board(role: "gm" | "player", viewport = { width: 1600, height: 900 }): Promise<Page> {
    const page = await stack.newPage();
    await page.setViewportSize(viewport);
    await signInWithToken(page, role);
    await openCombat(page, stack, { encounterId: ENC, boardDebug: true });
    return page;
  }

  /** Double-click a unit's token and return its sheet: the unit panel, expanded (`projects/unit-panel.md`). */
  async function openSheet(page: Page, unitId: string): Promise<Locator> {
    const sheet = await openUnitSheet(page, unitId);
    await sheet.locator(".unit-sheet").waitFor({ timeout: 15000 });
    return sheet;
  }

  const hpText = async (sheet: Locator) => ((await sheet.locator('.unit-sheet-vital[data-vital="hp"] .unit-sheet-vital-num').textContent()) ?? "").replace(/\s+/g, " ").trim();

  test("a player reads their own mech: a weapon's rule text opens inline, and the HP stepper sets HP", async () => {
    const page = await board("player");
    const sheet = await openSheet(page, MECH.id);
    await sheet.locator(".unit-sheet-control").waitFor({ timeout: 5000 });

    const weapon = sheet.locator('.unit-sheet-lgroup[aria-label="weapons"] .unit-sheet-lrow').first();
    await weapon.waitFor({ timeout: 5000 });
    expect(await weapon.locator(".unit-sheet-lrow-text").count()).toBe(0);
    await weapon.locator("button.unit-sheet-lrow-head").click();
    await weapon.locator(".unit-sheet-lrow-text").waitFor({ timeout: 5000 });
    expect(await weapon.locator("button.unit-sheet-lrow-head").getAttribute("aria-expanded")).toBe("true");

    const before = server().combatants[MECH.id]!.current.hp;
    await sheet.getByRole("button", { name: "decrement HP" }).click();
    await waitFor(() => server().combatants[MECH.id]!.current.hp === before - 1, "the player's HP step reaches the server");
    await waitFor(async () => (await hpText(sheet)).startsWith(`${before - 1} /`), "the sheet shows the stepped HP");

    // The mech sheet mounted in full above, so the strip's and the status editor's absence is read
    // inside a live sheet.
    expect(await sheet.locator(".unit-sheet-gm").count()).toBe(0);
    expect(await sheet.getByRole("combobox", { name: "status name" }).count()).toBe(0);
    await sheet.screenshot({ path: `${shotDir()}/unit-sheet-mech-player.png` });
    await page.close();
  }, 60000);

  test("the GM adds a status to a player's mech from the PLAY sheet, then removes it with its ×", async () => {
    const page = await board("gm");
    const sheet = await openSheet(page, MECH.id);
    const statuses = sheet.locator(".unit-sheet-statuses");
    await statuses.getByRole("combobox", { name: "status name" }).fill("Impaired");
    await statuses.getByRole("button", { name: "Add status" }).click();
    await waitFor(() => server().combatants[MECH.id]!.statuses.some((s) => s.name === "Impaired"), "the GM's add reaches the server");
    const remove = statuses.getByRole("button", { name: "remove Impaired", exact: true });
    await remove.waitFor({ timeout: 5000 });
    expect(await remove.getAttribute("data-tip")).toBe("Remove Impaired");
    await sheet.screenshot({ path: `${shotDir()}/unit-sheet-mech-gm-statuses.png` });

    await remove.click();
    await waitFor(() => !server().combatants[MECH.id]!.statuses.some((s) => s.name === "Impaired"), "the GM's remove reaches the server");
    await remove.waitFor({ state: "detached", timeout: 5000 });
    await page.close();
  }, 60000);

  test("the GM rules on the Berserker from RULE, the tray survives a close and reopen, and AS PLAYERS SEE IT hides HP", async () => {
    const page = await board("gm");
    let sheet = await openSheet(page, NPC.id);
    const rule = await gmTray(sheet, "RULE");
    await rule.getByRole("button", { name: "+1 Difficulty · next attack" }).click();
    await rule.locator(".unit-sheet-ruling-grant").click();
    await waitFor(() => server().combatants[NPC.id]!.statuses.some((s) => s.name === "Rattled"), "the +1 DIFF ruling reaches the server");

    await closeUnitSheet(page);
    sheet = await openSheet(page, NPC.id);
    // Reopened with no press of RULE: the sheet remembered its tray.
    await sheet.locator('.unit-sheet-tray[data-tray="rule"]').waitFor({ timeout: 5000 });
    expect(await sheet.getByRole("button", { name: "RULE", exact: true }).getAttribute("aria-pressed")).toBe("true");

    const reveal = await gmTray(sheet, "REVEAL");
    await reveal.getByRole("button", { name: "LOADOUT" }).click();
    await waitFor(() => server().combatants[NPC.id]!.disclosure === "loadout", "the GM's LOADOUT reaches the server");
    expect(await hpText(sheet)).toMatch(/^\d+ \/ \d+$/); // the GM's own sheet shows HP
    await reveal.getByRole("button", { name: "AS PLAYERS SEE IT" }).click();
    await sheet.locator(".unit-sheet-dossier").waitFor({ timeout: 5000 });
    expect(await sheet.locator(".unit-sheet-preview-band").count()).toBe(1);
    expect(await sheet.locator(".unit-sheet-vitals.is-masked").count()).toBe(1);
    expect(await hpText(sheet)).toBe("?? / ??");
    expect(await sheet.locator('.unit-sheet-lgroup[aria-label="weapons"] .unit-sheet-lrow').count()).toBeGreaterThan(0);
    expect(await sheet.locator(".unit-sheet-gm").count()).toBe(1); // the strip stays under the preview
    await sheet.screenshot({ path: `${shotDir()}/unit-sheet-npc-as-players-see-it.png` });
    await page.close();
  }, 60000);

  test("a second client, as a player, sees the Berserker's masked card", async () => {
    const page = await board("player");
    const sheet = await openSheet(page, NPC.id);
    await sheet.locator(".unit-sheet-dossier").waitFor({ timeout: 5000 });
    expect(await sheet.locator(".unit-sheet-vitals.is-masked").count()).toBe(1);
    expect(await hpText(sheet)).toBe("?? / ??");
    // The test above left the Berserker at LOADOUT (read off the server, not assumed).
    expect(server().combatants[NPC.id]!.disclosure).toBe("loadout");
    expect(await sheet.locator('.unit-sheet-lgroup[aria-label="weapons"] .unit-sheet-lrow').count()).toBeGreaterThan(0);
    expect(await sheet.locator(".unit-sheet-gm").count()).toBe(0);
    await sheet.screenshot({ path: `${shotDir()}/unit-sheet-npc-player.png` });
    await page.close();
  }, 60000);

  test("no horizontal overflow at the panel's width, widened past the breakpoint, or narrowed", async () => {
    const page = await board("gm");
    const sheet = await openSheet(page, NPC.id);
    await gmTray(sheet, "RULE"); // the widest tray, the 2×2 matrix, open for every measurement
    const measure = () => sheet.locator(".unit-sheet").evaluate((el) => ({ width: el.clientWidth, scroll: el.scrollWidth, cols: getComputedStyle(el.querySelector(".unit-sheet-stats")!).gridTemplateColumns.split(" ").length }));
    // The panel is a fixed 440px; set it wider and narrower in place to walk the container queries.
    const widthTo = (px: number | null) => sheet.evaluate((el, w) => void ((el as HTMLElement).style.width = w === null ? "" : `${w}px`), px);

    // The expanded panel is single-column: under the 560px container breakpoint.
    const initial = await measure();
    console.log(`[unit-sheet] panel: ${initial.width}px, scrollWidth ${initial.scroll}, ${initial.cols} stat columns`);
    expect(initial.width).toBeLessThan(560);
    expect(initial.cols).toBe(4);
    expect(initial.scroll).toBeLessThanOrEqual(initial.width);

    // Wider, it goes two-up.
    await widthTo(700);
    await waitFor(async () => (await measure()).width >= 560, "the widened sheet is past the two-column breakpoint");
    const wide = await measure();
    console.log(`[unit-sheet] widened: ${wide.width}px, scrollWidth ${wide.scroll}, ${wide.cols} stat columns`);
    expect(wide.cols).toBeGreaterThan(4); // the per-kind count: 7 for this NPC, 8 for a mech
    expect(wide.scroll).toBeLessThanOrEqual(wide.width);
    await page.screenshot({ path: `${shotDir()}/unit-sheet-npc-gm-wide.png` });

    await widthTo(380);
    await waitFor(async () => (await measure()).width < 420, "the narrowed sheet is under the 420px breakpoint");
    const narrow = await measure();
    console.log(`[unit-sheet] narrowest: ${narrow.width}px, scrollWidth ${narrow.scroll}, ${narrow.cols} stat columns`);
    expect(narrow.cols).toBe(4); // the container query reflowed the grid
    expect(narrow.scroll).toBeLessThanOrEqual(narrow.width);
    await sheet.screenshot({ path: `${shotDir()}/unit-sheet-npc-gm-narrow.png` });
    await widthTo(null);
    await page.close();
  }, 60000);

  test("a pilot on foot's sheet has no buttons but the state line's, the steppers, its reading controls and the GM strip", async () => {
    const page = await board("gm");
    const sheet = await openSheet(page, FOOT.id);
    await sheet.locator(".unit-sheet-control").waitFor({ timeout: 5000 });
    // Positive witnesses first: the loadout (a gear row off the roster) and the strip are there.
    await sheet.locator('.unit-sheet-lgroup[aria-label="gear"] .unit-sheet-lrow', { hasText: "Patch" }).waitFor({ timeout: 5000 });
    await sheet.locator(".unit-sheet-gm").waitFor({ timeout: 5000 });
    const stray = await sheet.locator(".unit-sheet button").evaluateAll((buttons) =>
      buttons
        .filter((b) => !b.closest(".unit-sheet-state, .unit-sheet-gm, .unit-sheet-statuses") && !b.matches(".unit-sheet-step, .unit-sheet-stat-roll, .unit-sheet-lrow-head"))
        .map((b) => b.getAttribute("aria-label") ?? b.textContent ?? ""),
    );
    expect(stray).toEqual([]);
    await sheet.screenshot({ path: `${shotDir()}/unit-sheet-pilot-gm.png` });
    await page.close();
  }, 60000);

  /**
   * The owed eyeball's screenshots (8.5): Beakman as its player, the Elite Berserker as the GM and
   * as a player, and the pilot on foot as the GM, at 1600×900 and 1280×800. Behind
   * `E2E_UNIT_SHEET_SHOTS=1`, since it asserts nothing the cases above don't.
   */
  test.skipIf(!process.env.E2E_UNIT_SHEET_SHOTS)("screenshots for the eyeball", async () => {
    for (const vp of [
      { width: 1600, height: 900 },
      { width: 1280, height: 800 },
    ]) {
      for (const [role, unitId, name] of [
        ["player", MECH.id, "beakman-player"],
        ["gm", NPC.id, "berserker-gm"],
        ["player", NPC.id, "berserker-player"],
        ["gm", FOOT.id, "pilot-gm"],
      ] as const) {
        const page = await board(role, vp);
        await openSheet(page, unitId);
        await page.screenshot({ path: `${shotDir()}/unit-sheet-eyeball-${name}-${vp.width}.png` });
        await page.close();
      }
    }
  }, 120000);
});
