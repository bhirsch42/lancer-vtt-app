/**
 * Flow — **the game-night chain plays link by link** (`chained-resolution-sequence`,
 * `decisions/0210`).
 *
 * Game night 2026-09-30: Brin's Little Red Bus hit the Berserker with its Shotgun; the Berserker's
 * Aggression forced a Chain Axe swing at a random neighbour, the Elite Cataphract, which took
 * structure damage, rolled a 1 (Direct Hit) and died. The table could not follow it: the COMMS
 * card said Brin's Shotgun hit the Cataphract, and the map played the whole chain in one run.
 *
 * The four units are the production records (`backend/src/gameNightChain.combatants.fixture.json`)
 * put back as they stood before the shot, with the shipped core-rulebook sidecar and the night's
 * dice. The GM's shot is submitted to the room directly (the barrage chooser is not under test);
 * everything asserted is what the GM's browser shows.
 *
 * What it proves:
 *  - Phase 1: the room's record is the engine-captured fixture (one `link` step), and the COMMS
 *    card shows the Bus's shot on its head row and the Berserker's swing, with DESTROYED, in a link
 *    block under it.
 *  - Phase 2: the board floats Brin's hit, then the `AGGRESSION — BERSERKER` caption over the
 *    Berserker, then the swing's outcome; the focus ring moves from Bus + Berserker to Berserker +
 *    Cataphract and clears when the chain ends.
 *  - Phase 3: both boards (the GM's and the player's who controls the Cataphract, as Kit did) stop
 *    before the structure check under the stakes banner, with the Cataphract not yet shown destroyed
 *    and the COMMS card held back; the player presses Roll it, and both boards play the Direct Hit
 *    and the destruction, and the card lands. This flow opts back in to the auto-hold, which the
 *    harness turns off for every other flow (`bootStack`'s `holds`).
 *
 * Floats and the ring are Pixi nodes with no DOM, so they are read through the board's sanctioned
 * `__combatBoardDebug.getFloatLog()` / `getChainFocusLog()` hooks. This headless browser has no
 * WebGL dice stage, so every dice gate releases at once (`dice-land-before-reveal.e2e.ts`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { PLAYER_SLOT, bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { commsColumn, loginAsGm, loginAsPlayer, openCombat } from "./steps";
import { shotDir } from "./artifacts";
import { GAME_NIGHT_CHAIN_LINKED_STEPS } from "../../packages/rules/src/encounter/narrate/chain.fixtures";

const chrome = resolveChrome();
const ENCOUNTER = "landing-zone-chain";
const BUS = "fd03cdba-beec-427d-bf9a-6ec52509c25e";
const BERS = "wave-berserker";
const CATA = "boss-prince";
/** The night's dice: d20 19, two Difficulty d6s, Shotgun d6 2, pick d3 1, Chain Axe d20 15, structure d6 1. */
const NIGHT_DICE = [19, 3, 3, 2, 1, 15, 1];

/** The Brace drill (4.3): the same table, the Assault acting, its rifle at the Bus, who braces. */
const BRACE_ENC = "landing-zone-brace";
/** The game-night chain again (4.4), on a board no GM opens. */
const NOGM_ENC = "landing-zone-no-gm";

/** The four production units, as they stood before the shot, on a 24×24 board with `active` acting. */
function seededEncounter(encounterId = ENCOUNTER, active = BUS): EncounterState {
  const raw = JSON.parse(readFileSync(join(import.meta.dir, "../../backend/src/gameNightChain.combatants.fixture.json"), "utf8")) as Record<string, Combatant>;
  const until = { kind: "until_removed" as const };
  const cata = raw[CATA]!;
  const cast: Combatant[] = [
    { ...raw[BUS]!, pos: squareCell(9, 20), statuses: [{ name: "Engaged", expiry: until }, { name: "Impaired", expiry: until }] },
    { ...raw[BERS]!, pos: squareCell(8, 20), statuses: [{ name: "Engaged", expiry: until }] },
    // The player slot controls the Cataphract, as Kit did that night: the one who may press Roll it.
    { ...cata, controllerSlotId: PLAYER_SLOT, pos: squareCell(8, 21), current: { ...cata.current, hp: 1, structure: 2 }, statuses: cata.statuses.filter((s) => s.name !== "Destroyed") },
    { ...raw["wave-assault"]!, pos: squareCell(7, 20) },
  ];
  let s = emptyEncounter(encounterId, "Landing Zone", "2d-square");
  s = unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 24, height: 24 })).state;
  for (const c of cast) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  // The hostiles' turn when a hostile acts (the seed's own state, as the GM's turn override would leave it).
  if (active !== BUS) s = { ...s, activation: { ...s.activation, activeSide: "npc" } };
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: active })).state;
}

type BoardLog = { floats: string[]; focus: string[][] };

describe.skipIf(chrome === null)("the game-night chain plays link by link", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      // The Brace drill: the rifle's d20, then any Accuracy/Difficulty d6s (its damage is flat).
      diceFor: (encounterId) => scriptedDiceSource(encounterId === BRACE_ENC ? [15, 3, 3, 3] : NIGHT_DICE),
      encounters: {
        [ENCOUNTER]: { snapshot: { state: seededEncounter() } },
        [BRACE_ENC]: { snapshot: { state: seededEncounter(BRACE_ENC, "wave-assault") } },
        [NOGM_ENC]: { snapshot: { state: seededEncounter(NOGM_ENC) } },
      },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      // This flow is about the holds: opt back in to the auto-hold the harness turns off.
      holds: true,
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  test("COMMS tells the chain per link; the board captions the Aggression, rings each link, and holds before the structure check until the controller rolls it", async () => {
    const boardLog = async (page: Page): Promise<BoardLog> =>
      await page.evaluate(() => ({
        floats: (window.__combatBoardDebug?.getFloatLog() ?? []).map((f) => f.text),
        focus: (window.__combatBoardDebug?.getChainFocusLog() ?? []).map((f) => f.ids),
      }));
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2000, height: 1100 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: ENCOUNTER, boardDebug: true });
    const player = await stack.newPage();
    await player.setViewportSize({ width: 2000, height: 1100 });
    await loginAsPlayer(player, stack.frontendUrl);
    await openCombat(player, stack, { encounterId: ENCOUNTER, boardDebug: true });

    // The window: nothing has floated and nothing is in focus before the shot.
    expect((await boardLog(gm)).floats).toEqual([]);
    const cardsBefore = await commsColumn(gm).locator(".comms-line-resolution").count();

    // Brin's barrage shot 1, the Shotgun at the Berserker, as the GM.
    const room = stack.world.resolveEncounter(ENCOUNTER);
    await Promise.resolve(
      room.handle("gm", { type: "encounter_intent", intent: { type: "request_barrage", attacker: BUS, weapon: "0:0", mounts: ["mount:0", "mount:1"], accuracy: 0, target: { kind: "unit", id: BERS } } }),
    );
    await waitFor(() => (room.state as EncounterState).combatants[CATA]?.statuses.some((s) => s.name === "Destroyed") ?? false, "the chain to resolve (the Cataphract destroyed)");

    // Phase 1: the record is the engine-captured fixture, one link at the forced swing.
    const entry = [...room.retainedLog()].reverse().find((e) => e.steps.some((s) => s.op === "link"));
    // The log keeps the unredacted record plus the folded feature reveal; the fixture is the broadcast.
    const logged: ResolvedStep[] = (entry?.steps ?? []).filter((s) => s.op !== "features_revealed");
    expect(logged).toEqual(GAME_NIGHT_CHAIN_LINKED_STEPS);

    // Phase 2: the caption reaches the board between Brin's hit and the swing's outcome. Screenshot
    // the moment it lands (it holds ~0.9 s).
    await waitFor(async () => (await boardLog(gm)).floats.includes("AGGRESSION — BERSERKER"), "the AGGRESSION — BERSERKER caption to float", { timeoutMs: 20000 });
    await gm.screenshot({ path: `${shotDir()}/chain-sequence-caption.png` });

    // Phase 3: both boards stop before the structure check, under the stakes banner.
    const stakes = "STRUCTURE CHECK · ELITE CATAPHRACT · 1 STRUCTURE LEFT · ROLLS 1D6";
    for (const page of [gm, player]) {
      await page.locator(".seq-hold").waitFor({ timeout: 20000 });
      expect(await page.locator(".seq-hold-stakes").textContent()).toBe(stakes);
      expect(await page.getByRole("button", { name: "Roll it" }).count()).toBe(1);
    }
    expect(await gm.getByRole("button", { name: "Peek" }).count()).toBe(1);
    expect(await player.getByRole("button", { name: "Peek" }).count()).toBe(0);
    await gm.screenshot({ path: `${shotDir()}/chain-sequence-hold-gm.png` });
    await player.screenshot({ path: `${shotDir()}/chain-sequence-hold-player.png` });
    // At the hold: the structure point has floated and nothing after it; the card is held back, though
    // without the hold it lands as soon as Brin's dice settle (at once here, with no dice stage).
    for (const page of [gm, player]) expect((await boardLog(page)).floats).toEqual(["HIT -1", "AGGRESSION — BERSERKER", "HIT -7", "-1 STRUCTURE"]);
    expect(await commsColumn(gm).locator(".comms-line-resolution").count()).toBe(cardsBefore);

    // The Cataphract's controller rolls it; both boards play the Direct Hit and the destruction.
    await player.getByRole("button", { name: "Roll it" }).click();
    for (const page of [gm, player]) {
      await waitFor(async () => (await boardLog(page)).floats.includes("DESTROYED"), "the chain to finish playing on the board", { timeoutMs: 20000 });
      await waitFor(async () => (await boardLog(page)).focus.at(-1)?.length === 0, "the focus ring to clear when the chain ends");
      await page.locator(".seq-hold").waitFor({ state: "detached", timeout: 10000 });
    }
    const { floats, focus } = await boardLog(gm);
    expect(floats).toEqual(["HIT -1", "AGGRESSION — BERSERKER", "HIT -7", "-1 STRUCTURE", "STRUCTURE: DIRECT HIT", "DESTROYED"]);
    expect(focus.filter((ids) => ids.length > 0)).toEqual([[BUS, BERS], [BERS, CATA], [CATA]]);

    // Phase 1, on the card (released after the hold): the Bus's own shot on the head row, the
    // swing in a link block under it.
    const card = commsColumn(gm).locator(".comms-line-resolution").nth(cardsBefore);
    await card.locator(".ac-link").waitFor({ timeout: 15000 });
    expect(await card.locator(".ac-link-cause").textContent()).toBe("AGGRESSION · d3 = 1");
    expect(await card.locator(".ac-link .ac-title").textContent()).toBe("BerserkerElite Cataphract");
    expect(await card.locator(".ac-link .ac-chip").allTextContents()).toEqual(["−1 STRUCTURE", "DESTROYED"]);
    expect(await card.locator(".ac-toggle > .ac-chips .ac-chip").allTextContents()).toEqual([]);
    await card.screenshot({ path: `${shotDir()}/chain-sequence-comms-card.png` });
  }, 120000);

  test("4.3: a Brace mid-attack is its own beat on the board and its own row on the card", async () => {
    const boardLog = async (page: Page): Promise<string[]> => await page.evaluate(() => (window.__combatBoardDebug?.getFloatLog() ?? []).map((f) => f.text));
    const gm = await stack.newPage();
    await gm.setViewportSize({ width: 2000, height: 1100 });
    await loginAsGm(gm, stack.frontendUrl);
    await openCombat(gm, stack, { encounterId: BRACE_ENC, boardDebug: true });
    expect(await boardLog(gm)).toEqual([]);
    const cardsBefore = await commsColumn(gm).locator(".comms-line-resolution").count();
    const room = stack.world.resolveEncounter(BRACE_ENC);
    await Promise.resolve(
      room.handle("gm", { type: "encounter_intent", intent: { type: "request_attack", attacker: "wave-assault", target: { kind: "unit", id: BUS }, weapon: "npc:0", accuracy: 0, choices: { [`brace:${BUS}`]: "brace" } } }),
    );
    await waitFor(() => (room.state as EncounterState).combatants[BUS]?.statuses.some((s) => s.name === "Braced") ?? false, "the Bus to brace");
    await waitFor(async () => (await boardLog(gm)).some((f) => f.startsWith("HIT")), "the rifle's hit to float");
    const floats = await boardLog(gm);
    // The Brace plays between the dice and the number, captioned on the Bus.
    expect(floats.indexOf("BRACE — LITTLE RED BUS")).toBeGreaterThanOrEqual(0);
    expect(floats.indexOf("+Braced")).toBeGreaterThan(floats.indexOf("BRACE — LITTLE RED BUS"));
    expect(floats.findIndex((f) => f.startsWith("HIT"))).toBeGreaterThan(floats.indexOf("+Braced"));
    const card = commsColumn(gm).locator(".comms-line-resolution").nth(cardsBefore);
    await card.locator(".ac-reaction").waitFor({ timeout: 15000 });
    expect(await card.locator(".ac-reaction-cause").textContent()).toBe("BRACE");
    expect(await card.locator(".ac-reaction-actor").textContent()).toBe("Little Red Bus");
    await card.screenshot({ path: `${shotDir()}/chain-sequence-brace-card.png` });
  }, 90000);

  test("4.4: with no GM on the board, a player's board plays the structure check straight through and the card lands", async () => {
    const boardLog = async (page: Page): Promise<string[]> => await page.evaluate(() => (window.__combatBoardDebug?.getFloatLog() ?? []).map((f) => f.text));
    const player = await stack.newPage();
    await player.setViewportSize({ width: 2000, height: 1100 });
    await loginAsPlayer(player, stack.frontendUrl);
    await openCombat(player, stack, { encounterId: NOGM_ENC, boardDebug: true });
    const cardsBefore = await commsColumn(player).locator(".comms-line-resolution").count();
    const room = stack.world.resolveEncounter(NOGM_ENC);
    await Promise.resolve(
      room.handle("gm", { type: "encounter_intent", intent: { type: "request_barrage", attacker: BUS, weapon: "0:0", mounts: ["mount:0", "mount:1"], accuracy: 0, target: { kind: "unit", id: BERS } } }),
    );
    // Auto-hold is on for this encounter, so a GM on the board would park this board at the check;
    // with none, it plays through to the destruction with nobody pressing Roll it.
    await waitFor(async () => (await boardLog(player)).includes("DESTROYED"), "the player's board to play through the structure check", { timeoutMs: 20000 });
    expect(await boardLog(player)).toContain("STRUCTURE: DIRECT HIT");
    expect(await player.locator(".seq-hold").count()).toBe(0);
    await commsColumn(player).locator(".comms-line-resolution").nth(cardsBefore).locator(".ac-link").waitFor({ timeout: 15000 });
  }, 90000);
});
