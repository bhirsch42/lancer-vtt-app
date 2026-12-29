/**
 * Flow — **players drive on-foot pilots from the docked command menu** (`projects/pilot-command-menu.md`
 * 2.5). Real pilots off `spawnPilot` (the frontend's `deployPilot`), the Grenadier's own mech off
 * `spawnMech`, a real Assault off the v3 NPC pack, the shipped core-rulebook sidecar, and three
 * browsers: Pilot One (the Grenadier), Pilot Two (the Jockeyer) and the GM.
 *
 *   1. **No menu without control.** Pilot One's click on its Grenadier opens the menu; its click on
 *      Pilot Two's Jockeyer then opens none.
 *   2. **Two Sidearm Fights.** Attack → Fight → Light Signature at the target resolves (the damage
 *      type prompt answered Kinetic) and the GM's board shows the damage float. The fire card then
 *      lands on Attack, not a locked fire card (the commit is spent once the `fight` count moves,
 *      though the Sidearm row stays live), and a second Light Signature Fight resolves. END TURN.
 *   3. **Jockey.** Pilot Two: Attack → Jockey → the chooser card picks the Assault; the pilot is
 *      Jockeying it and shares its cell.
 *   4. **Heavy Signature**, ◆◆, spends the Grenadier's whole turn.
 *   5. **Rider and carrier on one cell.** The GM's first click there takes the topmost unit, the
 *      Assault (later in the order), whose root heads with Shake Off; a second still click steps
 *      down to the rider, the Jockeyer. Pilot Two: Damage on the Jockeyed Assault (4 kinetic, less
 *      its Armor, in server state).
 *   6. **Reload and a Frag Grenade.** Attack → Reload is one click on the unloaded Heavy Signature;
 *      Gear → Use Frag Grenade throws at a cell and its row reads "1 of 2 left".
 *   7. **Mount.** Mech → Mount arms the chooser card; a click on the Grenadier's own mech (the board
 *      twin) takes it: the pilot combatant is gone and the mech is no longer Unpiloted.
 *
 * Turns change hands server-side (`set_activation` to the PC side's pick): that is the turn
 * machinery, not what this flow proves. SKIPs cleanly on a browserless machine.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { UNPILOTED_STATUS, applyEncounter, emptyEncounter, freshActivation, type Combatant, type EncounterCommand, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { JOCKEYED_STATUS, JOCKEYING_STATUS, type DiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Locator, Page } from "playwright-core";
import type { ExtraSlot, Stack } from "./harness";
import { PLAYER_SLOT, bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployMech, deployNpc, deployPilot, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, commandMenu, endTurn as pressEndTurn, loginAsGm, loginAsPlayer, menuAction, menuCard, menuRow, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();
const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const ENC = "pilot-menu";
const SECOND_SLOT = "pilot-2";
const EXTRA_SLOTS: ExtraSlot[] = [{ id: SECOND_SLOT, name: "Pilot Two", role: "player", token: "tok-pilot-two-e2e" }];

/** The Grenadier beside its own Unpiloted mech; the target three cells off (Light Signature's Range 3). */
const GREN = { id: "gren", at: { x: 3, y: 4 } };
const BUS = { id: "bus", at: { x: 2, y: 4 } };
const TGT = { id: "tgt", at: { x: 6, y: 4 }, hp: 20 };
/** The Jockeyer beside the Assault it climbs onto. */
const JOCK = { id: "jock", at: { x: 10, y: 6 } };
const FOE = { id: "foe", at: { x: 11, y: 6 } };
/** Frag Grenade's throw: Range 5 from the Grenadier, its Blast 1 clear of every unit. */
const FRAG_CELL = { x: 3, y: 8 };

/**
 * Every d20 a 15 except the Jockey contest's pair (the pilot's 20, the Assault's 1), in draw order:
 * two Light Signature Fights, the contest, then the Heavy Signature. Every other die a 3.
 */
function dice(): DiceSource {
  const d20s = [15, 15, 20, 1, 15];
  return { roll: (sides: number) => (sides === 20 ? (d20s.shift() ?? 15) : Math.min(3, sides)) };
}

function pilotData(id: string, gear: string[], mechs: PilotData["mechs"] = []): PilotData {
  return { id, callsign: id, name: "Test Pilot", level: 2, mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 }, skills: {}, talents: {}, licenses: [], coreBonuses: [], gear, printedMechs: {}, mechs, owner: "gm" };
}

/** A featureless hostile: no reaction of its own, so a hit halts on no GM prompt. */
const target: Combatant = {
  id: TGT.id,
  kind: "npc",
  name: "Drone",
  base: { allegiance: "npc", maxHp: TGT.hp, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
  current: { hp: TGT.hp, heat: 0 },
  statuses: [],
};

function encounter(): EncounterState {
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
  let s = emptyEncounter(ENC, "Pilot Menu", "2d-square");
  const gm = (c: EncounterCommand) => (s = unwrap(applyEncounter(s, c)).state);
  gm({ type: "resize_grid", actorId: "gm", width: 16, height: 10 });
  gm(unwrap(deployPilot({ actorId: "gm", pilot: pilotData(GREN.id, ["pg_light_signature", "pg_heavy_signature", "pg_frag_grenades"]), compendium, combatantId: GREN.id })));
  const bus = pilotData(GREN.id, [], [{ id: "m1", name: "Bus", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Fielded", mounts: [], systems: [] }] }]);
  gm(unwrap(deployMech({ actorId: "gm", pilot: bus, mechIdx: 0, compendium, combatantId: BUS.id })));
  gm(unwrap(deployPilot({ actorId: "gm", pilot: pilotData(JOCK.id, ["pg_light_signature"]), compendium, combatantId: JOCK.id })));
  gm({ type: "add_combatant", actorId: "gm", combatant: target });
  const assault = npcDeployOptions(compendium).find((o) => o.name === "Assault");
  if (!assault) throw new Error("fixture drift: no NPC class Assault in the v3 fixture");
  gm(unwrap(deployNpc({ actorId: "gm", npcClass: assault.npcClass, tier: 1, compendium, combatantId: FOE.id, optionalFeatureIds: [] })));
  for (const u of [GREN, BUS, TGT, JOCK, FOE]) gm({ type: "place_token", actorId: "gm", combatantId: u.id, to: { grid: "square", ...u.at } });
  gm({ type: "apply_status", actorId: "gm", combatantId: BUS.id, status: UNPILOTED_STATUS, partner: GREN.id });
  gm({ type: "set_controller", actorId: "gm", combatantId: GREN.id, controllerSlotId: PLAYER_SLOT });
  gm({ type: "set_controller", actorId: "gm", combatantId: BUS.id, controllerSlotId: PLAYER_SLOT });
  gm({ type: "set_controller", actorId: "gm", combatantId: JOCK.id, controllerSlotId: SECOND_SLOT });
  gm({ type: "set_activation", actorId: "gm", activation: freshActivation("pc") });
  return s;
}

describe.skipIf(chrome === null)("COMBAT.app — players drive on-foot pilots from the command menu (pilot-command-menu 2.5)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: { [ENC]: { snapshot: { state: encounter() } } },
      extraSlots: EXTRA_SLOTS,
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: dice,
    });
    await stack.world.game.applyGameCommand({ type: "set_table_scene", actorId: "gm", scene: { kind: "encounter", encounterId: ENC } }, "gm");
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const state = (): EncounterState => stack.world.resolveEncounter(ENC).state;
  const unit = (id: string) => state().combatants[id];
  const gmCommand = (command: EncounterCommand) => stack.world.resolveEncounter(ENC).handle("gm", { type: "encounter_command", seq: 1, command });
  const acting = () => {
    const turn = state().activation.turn;
    return turn.phase === "acting" ? turn : undefined;
  };
  /** The next pick goes to the PC side, whoever acted last. */
  const pcPick = () => gmCommand({ type: "set_activation", actorId: "gm", activation: freshActivation("pc") });
  const endTurn = (id: string) => gmCommand({ type: "end_turn", actorId: "gm", combatantId: id });

  /** A stationary click on a cell, failing by name when a window covers it. */
  async function clickCell(page: Page, cell: { x: number; y: number }): Promise<void> {
    const p = await boardCellPoint(page, cell);
    const tag = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName ?? "none", p);
    if (tag !== "CANVAS") throw new Error(`cell ${cell.x},${cell.y} is covered by <${tag}>, not the board canvas`);
    await page.mouse.click(p.x, p.y);
  }
  const clickUnit = (page: Page, id: string) => {
    const pos = unit(id)!.pos;
    if (!pos || pos.grid !== "square") throw new Error(`${id} is not placed on the square grid`);
    return clickCell(page, pos);
  };

  /** A pilot weapon asks its damage type (`tg_set_damage_type`): answer Kinetic on the attacker's page. */
  async function answerKinetic(page: Page): Promise<void> {
    const modal = page.locator('[role="dialog"][aria-label="resolution prompt"]');
    await modal.waitFor({ timeout: 15000 });
    await modal.locator(".pm-opt", { hasText: /kinetic/i }).click();
  }

  const floats = (page: Page) => page.evaluate(() => window.__combatBoardDebug?.getFloatLog().length ?? 0);
  const rowNamed = (card: Locator, label: string) => card.locator(".tcm-row").filter({ has: card.page().locator(".tcm-label, .tcm-mount-name", { hasText: new RegExp(`^\\s*${label}\\s*$`) }) });

  /** Attack → Fight → `weapon`, then a click on the target; resolves once the target's HP drops. */
  async function fight(page: Page, weapon: string): Promise<void> {
    const hp = unit(TGT.id)!.current.hp;
    await menuAction(page, GREN.id, ["Attack", "Fight", weapon]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    await clickUnit(page, TGT.id);
    await answerKinetic(page);
    await waitFor(() => unit(TGT.id)!.current.hp < hp, `the ${weapon} Fight lands on the target`, { timeoutMs: 15000 });
  }

  test("two pilots' turns from the menu: Sidearm Fights, Jockey and Damage, Heavy Signature, Reload, a Frag Grenade, Mount", async () => {
    const seat = async (login: (page: Page) => Promise<void>): Promise<Page> => {
      const page = await stack.newPage();
      await page.setViewportSize({ width: 2400, height: 900 });
      await login(page);
      await openCombat(page, stack, { encounterId: ENC, boardDebug: true });
      return page;
    };
    const [one, two, gm] = await Promise.all([
      seat((p) => loginAsPlayer(p, stack.frontendUrl)),
      seat((p) => loginAsPlayer(p, stack.frontendUrl, "Pilot Two")),
      seat((p) => loginAsGm(p, stack.frontendUrl)),
    ]);

    // ── (1) Pilot One's menu opens on its Grenadier, and none on Pilot Two's Jockeyer ─────────
    await clickUnit(one, GREN.id);
    await commandMenu(one, GREN.id).waitFor({ timeout: 15000 });
    await clickUnit(one, JOCK.id);
    await commandMenu(one, GREN.id).waitFor({ state: "detached", timeout: 8000 });
    expect(await commandMenu(one, JOCK.id).count()).toBe(0);
    await clickUnit(one, GREN.id);
    const menu = commandMenu(one, GREN.id);
    await menu.waitFor({ timeout: 15000 });
    const groups = await menuCard(menu, "root").locator(".tcm-row .tcm-label").allTextContents();
    expect(groups.map((g) => g.trim())).toEqual(["Attack", "Maneuver", "Gear", "Mech"]);

    // ── (2) two Light Signature Fights; the GM's board sees the first ──────────────────────
    const gmFloats = await floats(gm);
    await fight(one, "Light Signature");
    await waitFor(async () => (await floats(gm)) > gmFloats, "the GM's board spawns the damage float", { timeoutMs: 15000 });
    expect(acting()?.budget.actionUses?.["fight"]).toBe(1);
    // The commit is spent (the fight count moved), so the menu leaves the fire card for Attack.
    await menuCard(menu, "attack").waitFor({ timeout: 8000 });
    await fight(one, "Light Signature");
    expect(acting()?.budget.actionUses?.["fight"]).toBe(2);
    await pressEndTurn(await menuAction(one, GREN.id, []));
    await waitFor(() => state().activation.turn.phase === "idle", "the Grenadier's first turn ends", { timeoutMs: 15000 });

    // ── (3) Pilot Two Jockeys the Assault from the chooser card ────────────────────────────
    pcPick();
    await clickUnit(two, JOCK.id);
    await menuAction(two, JOCK.id, ["Attack", "Jockey"]);
    await two.locator("select[aria-label='jockey target']").selectOption(FOE.id);
    await two.locator("button[aria-label='jockey']").click();
    await waitFor(() => unit(JOCK.id)!.statuses.some((x) => x.name === JOCKEYING_STATUS), "the Jockeyer is Jockeying", { timeoutMs: 15000 });
    expect(unit(FOE.id)!.statuses.map((x) => x.name)).toContain(JOCKEYED_STATUS);
    expect(unit(JOCK.id)!.pos).toEqual(unit(FOE.id)!.pos);
    endTurn(JOCK.id);

    // ── (4) the Heavy Signature: ◆◆, the Grenadier's whole turn ────────────────────────────
    pcPick();
    const fightCard = await menuAction(one, GREN.id, ["Attack", "Fight"]).then((m) => menuCard(m, "skirmish"));
    expect(await rowNamed(fightCard, "Heavy Signature").locator(".tcm-cost-dot").count()).toBe(2);
    await fight(one, "Heavy Signature");
    expect(acting()?.budget.actions).toBe(0);
    endTurn(GREN.id);

    // ── (5) the shared cell: the GM's click takes the topmost unit (the Assault, later in the
    //     order), whose root heads with Shake Off; a still click steps down to the rider ─────
    pcPick();
    // The GM's board draws a lagged presentation and hit-tests the click against it, so the rider
    // has to have reached the shared cell THERE first. With a WebGL context the board holds each
    // beat behind its dice until they land, and the Jockey's walk is still queued behind the
    // earlier rolls when the server is already done; the harness on the Mac has no dice stage and
    // never lags.
    const gmTokenAt = (id: string) => gm.evaluate((i) => window.__combatBoardDebug?.getTokenPos(i) ?? null, id);
    await waitFor(
      async () => {
        const [rider, carried] = [await gmTokenAt(JOCK.id), await gmTokenAt(FOE.id)];
        return rider !== null && carried !== null && rider.x === carried.x && rider.y === carried.y;
      },
      "the GM's board draws the Jockeyer on the Assault's cell",
      { timeoutMs: 15000 },
    );
    await clickUnit(gm, FOE.id);
    const carrier = commandMenu(gm, FOE.id);
    await carrier.waitFor({ timeout: 15000 });
    await menuRow(carrier, "root", "shake_off").waitFor({ timeout: 8000 });
    // Past the 300ms double-click window, which would open the sheet instead.
    await gm.waitForTimeout(350);
    await clickUnit(gm, FOE.id);
    await commandMenu(gm, JOCK.id).waitFor({ timeout: 15000 });
    // Pilot Two's Damage on the Jockeyed Assault.
    const foeHp = unit(FOE.id)!.current.hp;
    await menuAction(two, JOCK.id, ["jockey_damage"]);
    await waitFor(() => unit(FOE.id)!.current.hp === foeHp - (4 - unit(FOE.id)!.base.armor), "Damage deals 4 kinetic, less the Assault's Armor", { timeoutMs: 15000 });
    endTurn(JOCK.id);

    // ── (6) Reload (one click on the unloaded Heavy Signature), then a Frag Grenade ─────────
    pcPick();
    await menuAction(one, GREN.id, ["Attack", "Reload"]);
    await waitFor(() => acting()?.budget.actionUses?.["reload"] === 1, "the Reload lands", { timeoutMs: 15000 });
    expect(unit(GREN.id)!.current.resources?.["loaded:pilotgear:1"]).toBeUndefined();
    await menuAction(one, GREN.id, ["Gear", "Use Frag Grenade"]);
    await targetingBanner(one).waitFor({ timeout: 8000 });
    await clickCell(one, FRAG_CELL);
    await waitFor(() => acting()?.budget.actionUses?.["pg_frag_grenades:0"] === 1, "the Frag Grenade is thrown", { timeoutMs: 15000 });
    // Once per turn: the row greys as used this turn, not as spent.
    const gear = await menuAction(one, GREN.id, ["Gear"]).then((m) => menuCard(m, "equipment"));
    // Struck with no line; the reason is its accessible label (`menu-advisory-diet` R4).
    await waitFor(async () => (await rowNamed(gear, "Use Frag Grenade").getAttribute("aria-label")) === "Use Frag Grenade · Already used this turn", "the Frag Grenade row reads used this turn", { timeoutMs: 8000 });
    endTurn(GREN.id);

    // ── (7) the Gear row's uses line, then Mech → Mount, taken by a click on the Grenadier's own mech
    pcPick();
    const nextGear = await menuAction(one, GREN.id, ["Gear"]).then((m) => menuCard(m, "equipment"));
    await waitFor(async () => ((await rowNamed(nextGear, "Use Frag Grenade").textContent()) ?? "").includes("1 of 2 left"), "the Frag Grenade row reads 1 of 2 left", { timeoutMs: 8000 });
    await menuAction(one, GREN.id, ["Mech", "Mount"]);
    await one.locator("select[aria-label='mount target']").waitFor({ timeout: 8000 });
    await clickUnit(one, BUS.id);
    await waitFor(() => unit(GREN.id) === undefined, "the pilot combatant is gone", { timeoutMs: 15000 });
    expect(unit(BUS.id)!.statuses.map((x) => x.name)).not.toContain(UNPILOTED_STATUS);
  }, 90000);
});
