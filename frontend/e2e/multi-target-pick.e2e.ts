/**
 * Flow — **picking several targets for one attack** (`npc-gaps` 1.3 follow-up). A weapon whose entry
 * carries `attacksTargets` attacks that many targets at a time: one `request_attack` whose first pick
 * is the target and the rest `alsoTargets`, each with its own attack roll and one shared damage roll.
 *
 *   - **NPC, Missile Pods** (a tier-1 Rainmaker, Core p.309: "[rules text omitted]
 * "). The fire card's row reads "Up to 3 targets". Two board clicks pick two units and
 *     nothing fires; the banner names both. CONFIRM fires one attack at both: each loses 4 HP, the
 *     third unit none.
 *   - **Player mech, Sharanga Missiles** (an Everest, "This weapon can attack two targets at a
 *     time"). The second click reaches the cap and fires at once: both take 3.
 *   - **The same Sharanga through a Barrage.** Attack → Barrage → its mount → confirm, then two
 *     clicks: the capped pick sends one `request_barrage` shot whose `alsoTargets` names the second
 *     unit, and both take 3.
 *
 * SKIPs cleanly on a browserless machine (`resolveChrome() === null`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import type { Page } from "playwright-core";
import type { Stack } from "./harness";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { deployMech, deployNpc, npcDeployOptions } from "../src/lib/encounter/deploy";
import { boardCellPoint, commandMenu, firePanel, loginAsGm, menuAction, openCombat, targetingBanner } from "./steps";

const chrome = resolveChrome();
const NPC_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const NPC_ENC = "multi-target-npc";
const MECH_ENC = "multi-target-mech";
const BARRAGE_ENC = "multi-target-barrage";
const HP = 30;
const ATTACKER_AT = { x: 2, y: 4 };
const A = { id: "a", name: "Alpha Mark", at: { x: 8, y: 2 } };
const B = { id: "b", name: "Bravo Mark", at: { x: 8, y: 4 } };
const C = { id: "c", name: "Charlie Mark", at: { x: 8, y: 6 } };

/** d20 15 hits Evasion 8; the weapons' damage here is flat for the NPC, a d6 pool for none. */
const DICE = [15, 15, 15, 15, 15, 15];

/** A target on `allegiance`'s side, npc-kind so a hit raises no Brace offer. */
function mark(args: { id: string; name: string; at: { x: number; y: number } }, allegiance: "pc" | "npc"): Combatant {
  return {
    id: args.id,
    kind: "npc",
    name: args.name,
    base: { allegiance, maxHp: HP, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
    current: { hp: HP, heat: 0 },
    statuses: [],
    pos: squareCell(args.at.x, args.at.y),
  };
}

function board(id: string, title: string): EncounterState {
  const s = emptyEncounter(id, title, "2d-square");
  return unwrap(applyEncounter(s, { type: "resize_grid", actorId: "gm", width: 14, height: 10 })).state;
}

function npcEncounter(): EncounterState {
  let s = board(NPC_ENC, "Missile Pods");
  const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(NPC_LCP)))]);
  const option = npcDeployOptions(compendium).find((o) => o.name === "Rainmaker");
  if (!option) throw new Error("fixture drift: no Rainmaker in the v3 fixture");
  const d = deployNpc({ actorId: "gm", npcClass: option.npcClass, tier: 1, compendium, combatantId: "rain", optionalFeatureIds: [] });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "rain", to: { grid: "square", ...ATTACKER_AT } })).state;
  for (const m of [A, B, C]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mark(m, "pc") })).state;
  return unwrap(applyEncounter(s, { type: "set_activation", actorId: "gm", activation: freshActivation("npc") })).state;
}

function mechEncounter(id = MECH_ENC): EncounterState {
  let s = board(id, "Sharanga");
  const pilot: PilotData = {
    id: "p1",
    callsign: "RAVEN",
    name: "Test Pilot",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Volley", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: "mw_sharanga_missiles" }] }] }] }],
    owner: "gm",
  };
  const d = deployMech({ actorId: "gm", pilot, mechIdx: 0, compendium: loadCoreCompendium(), combatantId: "mech" });
  if (!d.ok) throw new Error(d.error);
  s = unwrap(applyEncounter(s, d.value)).state;
  s = unwrap(applyEncounter(s, { type: "move_token", actorId: "gm", combatantId: "mech", to: { grid: "square", ...ATTACKER_AT } })).state;
  for (const m of [A, B]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: mark(m, "npc") })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "mech" })).state;
}

describe.skipIf(chrome === null)("COMBAT.app — one attack at several picked targets (attacksTargets)", () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await bootStack(chrome!, undefined, {
      encounters: {
        [NPC_ENC]: { snapshot: { state: npcEncounter() } },
        [MECH_ENC]: { snapshot: { state: mechEncounter() } },
        [BARRAGE_ENC]: { snapshot: { state: mechEncounter(BARRAGE_ENC) } },
      },
      sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }],
      packs: [npcPack()],
      diceFor: () => scriptedDiceSource([...DICE]),
    });
  }, 60000);

  afterEach(async () => {
    await stack?.closeOpenPages();
  });

  afterAll(async () => {
    await stack?.stop();
  });

  const hpOf = (enc: string, id: string) => stack.world.resolveEncounter(enc).state.combatants[id]!.current.hp;

  async function clickCell(page: Page, at: { x: number; y: number }): Promise<void> {
    const p = await boardCellPoint(page, at);
    await page.mouse.click(p.x, p.y);
  }

  /** Open `enc` as the GM and arm `unitId`'s Skirmish (or `action`) with the mount holding `weaponId`. */
  async function armShot(args: { enc: string; unitId: string; weaponId: string; action?: "Skirmish" | "Barrage" }): Promise<Page> {
    const { enc, unitId, weaponId, action = "Skirmish" } = args;
    const page = await stack.newPage();
    await page.setViewportSize({ width: 2400, height: 900 });
    await loginAsGm(page, stack.frontendUrl);
    await openCombat(page, stack, { encounterId: enc, boardDebug: true });
    const unit = stack.world.resolveEncounter(enc).state.combatants[unitId]!;
    const key = unit.base.weapons!.find((w) => w.id === weaponId)!.instanceId!;
    const mount = unit.base.mounts!.findIndex((m) => m.slots.some((s) => s.weaponInstanceId === key));
    await clickCell(page, ATTACKER_AT);
    await commandMenu(page, unitId).waitFor({ timeout: 15000 });
    await menuAction(page, unitId, action === "Skirmish" ? ["Attack", "Skirmish", `mount:${mount}`] : ["Attack", "Barrage", `mount:${mount}`, "confirm"]);
    await targetingBanner(page).waitFor({ timeout: 8000 });
    return page;
  }

  test("Missile Pods: two picks wait for CONFIRM, which fires one attack at both", async () => {
    const page = await armShot({ enc: NPC_ENC, unitId: "rain", weaponId: "npcf_missile_pods_rainmaker" });
    const row = firePanel(page).locator(".tcm-row.is-weapon.is-selected");
    expect((await row.locator(".tcm-sub").textContent()) ?? "").toContain("Up to 3 targets");

    await clickCell(page, A.at);
    await clickCell(page, B.at);
    const banner = targetingBanner(page);
    await waitFor(async () => ((await banner.textContent()) ?? "").includes("PICKED: ALPHA MARK, BRAVO MARK"), "the banner names both picks", { timeoutMs: 8000 });
    // The window: both picks registered on the banner, so nothing having fired yet is meaningful.
    expect([hpOf(NPC_ENC, A.id), hpOf(NPC_ENC, B.id)]).toEqual([HP, HP]);

    await banner.locator(".tcm-tgt-confirm").click();
    await waitFor(() => hpOf(NPC_ENC, A.id) < HP && hpOf(NPC_ENC, B.id) < HP, "one attack lands on both picks", { timeoutMs: 15000 });
    expect([hpOf(NPC_ENC, A.id), hpOf(NPC_ENC, B.id), hpOf(NPC_ENC, C.id)]).toEqual([HP - 4, HP - 4, HP]);
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    await page.close();
  }, 60000);

  test("Sharanga Missiles: the second pick reaches the cap and fires at both", async () => {
    const page = await armShot({ enc: MECH_ENC, unitId: "mech", weaponId: "mw_sharanga_missiles" });
    const row = firePanel(page).locator(".tcm-row.is-weapon.is-selected");
    expect((await row.locator(".tcm-sub").textContent()) ?? "").toContain("Up to 2 targets");

    await clickCell(page, A.at);
    await clickCell(page, B.at);
    await waitFor(() => hpOf(MECH_ENC, A.id) < HP && hpOf(MECH_ENC, B.id) < HP, "the capped pick fires at both", { timeoutMs: 15000 });
    expect([hpOf(MECH_ENC, A.id), hpOf(MECH_ENC, B.id)]).toEqual([HP - 3, HP - 3]);
    await targetingBanner(page).waitFor({ state: "detached", timeout: 8000 });
    await page.close();
  }, 60000);

  test("Sharanga Missiles through a Barrage: the capped pick fires one shot at both", async () => {
    const page = await armShot({ enc: BARRAGE_ENC, unitId: "mech", weaponId: "mw_sharanga_missiles", action: "Barrage" });
    const row = firePanel(page).locator(".tcm-row.is-weapon.is-selected");
    expect((await row.locator(".tcm-sub").textContent()) ?? "").toContain("Up to 2 targets");

    await clickCell(page, A.at);
    // The window: the first pick shows on the banner, and nothing has fired yet.
    await waitFor(async () => ((await targetingBanner(page).textContent()) ?? "").includes("PICKED: ALPHA MARK"), "the banner names the first pick", { timeoutMs: 8000 });
    expect(hpOf(BARRAGE_ENC, A.id)).toBe(HP);
    await clickCell(page, B.at);
    await waitFor(() => hpOf(BARRAGE_ENC, A.id) < HP && hpOf(BARRAGE_ENC, B.id) < HP, "the Barrage shot lands on both picks", { timeoutMs: 15000 });
    expect([hpOf(BARRAGE_ENC, A.id), hpOf(BARRAGE_ENC, B.id)]).toEqual([HP - 3, HP - 3]);
    await page.close();
  }, 60000);
});
