#!/usr/bin/env bun
/**
 * The README's screenshots: boots a throwaway stack with an invented lance, stages a fight on the
 * two authored maps through the real `lvtt` path, and shoots the app in headless Chrome.
 *
 *   bun frontend/e2e/shootReadme.ts [out-dir] [scene]   # default docs/screenshots, every scene
 *
 * Scenes are verdigris-cliffside, prince-foundry and planets. Each can run in its own process.
 *
 * The planets need a real GPU; headless Chrome on Linux wants
 * E2E_CHROME_ARGS="--use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist".
 * Needs your own copy of the NPC pack (packages/compendium/test/fixtures/README.md).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { emptyRoster, type PilotData } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import type { Page } from "playwright-core";
import { bootStack, npcPack, readCoreRulebookSidecar, resolveChrome, waitFor } from "./harness";
import { boardCellPoint, loginAsGm, menuAction, openResultCard, showEncounter, showNarrative, tokenPoint } from "./steps";

const OUT = resolve(process.argv[2] ?? join(import.meta.dir, "../../docs/screenshots"));
mkdirSync(OUT, { recursive: true });
const SCENE = process.argv[3];
const CLI = resolve(import.meta.dir, "../../cli/src/index.ts");
const APPLY = resolve(import.meta.dir, "../../cli/maps/apply-map.ts");

type Seat = { id: string; callsign: string; name: string; mech: string; frame: string; mounts: { type: string; slots: { weaponId: string }[] }[] };
const LANCE: Seat[] = [
  { id: "p1", callsign: "MAGPIE", name: "Ines Okafor", mech: "Second Breakfast", frame: "mf_standard_pattern_i_everest", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }, { type: "Flex", slots: [{ weaponId: "mw_pistol" }] }, { type: "Heavy", slots: [{ weaponId: "mw_heavy_machine_gun" }] }] },
  { id: "p2", callsign: "TOLLBOOTH", name: "Dov Marchetti", mech: "Exact Change", frame: "mf_drake", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }, { type: "Heavy", slots: [{ weaponId: "mw_heavy_machine_gun" }] }] },
  { id: "p3", callsign: "HALCYON", name: "Wren Adeyemi", mech: "Kind Regards", frame: "mf_monarch", mounts: [{ type: "Flex", slots: [{ weaponId: "mw_pistol" }] }] },
  { id: "p4", callsign: "BRICKLAYER", name: "Tomas Reyes", mech: "Load Bearing", frame: "mf_sherman", mounts: [{ type: "Heavy", slots: [{ weaponId: "mw_heavy_machine_gun" }] }] },
];
const pilot = (s: Seat): PilotData => ({
  id: s.id, callsign: s.callsign, name: s.name, level: 2, mechSkills: { hull: 2, agi: 1, sys: 1, eng: 0 }, skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {}, owner: "gm",
  mechs: [{ id: `${s.id}-m`, name: s.mech, frameId: s.frame, activeLoadoutIndex: 0, loadouts: [{ id: `${s.id}-l`, name: "Default", mounts: s.mounts }] }],
});

type Unit = { npc: string; id: string; name: string; at: [number, number] };
/** `wide` and `aim` name the opening shot and the aiming one; `fired`, when set, takes the shot too. */
type Fight = { plan: string; wide: string; aim?: string; fired?: string; pcs: [number, number][]; foes: Unit[]; chat: string[]; focus: { x: number; y: number }; zoom: number };
const FIGHTS: Fight[] = [
  { plan: "verdigris-cliffside", wide: "forest", aim: "hero", chat: ["Rockfall behind you, chasm to the north. The lift is the only way down.", "Four on the lift by the end of round six and you win."], pcs: [[14, 13], [17, 15], [11, 15], [20, 14]], focus: { x: 10, y: 10 }, zoom: 3,
    foes: [{ npc: "assault", id: "f1", name: "Rook", at: [18, 9] }, { npc: "sniper", id: "f2", name: "Longshot", at: [21, 3] }, { npc: "goliath", id: "f3", name: "Anvil", at: [25, 11] }, { npc: "ronin", id: "f4", name: "Whisper", at: [14, 9] }, { npc: "ace", id: "f5", name: "Kestrel", at: [23, 8] }] },
  { plan: "prince-foundry", wide: "foundry", fired: "resolved", chat: ["The reactor is still warm. Somebody was here this morning.", "Shoot it if you like. I would not stand next to it."], pcs: [[16, 13], [16, 16], [13, 14], [18, 18]], focus: { x: 11, y: 15 }, zoom: 3,
    foes: [{ npc: "berserker", id: "f1", name: "Cinder", at: [19, 11] }, { npc: "cataphract", id: "f2", name: "Gallant", at: [27, 13] }, { npc: "engineer", id: "f3", name: "Tinker", at: [28, 17] }] },
];

const roster = { ...emptyRoster(), pilots: Object.fromEntries(LANCE.map((s) => [s.id, pilot(s)])) };
const packDir = mkdtempSync(join(tmpdir(), "lvtt-readme-"));
const pack = npcPack();
writeFileSync(join(packDir, pack.name), pack.bytes);

const chrome = resolveChrome();
if (!chrome) throw new Error("no Chrome found");
const stack = await bootStack(chrome, roster, { packs: [pack], sidecars: [{ name: "core-rulebook", files: readCoreRulebookSidecar() }], codex: readFileSync(resolve(import.meta.dir, "../../codex/session-one.codex.json"), "utf8"), diceFor: () => scriptedDiceSource([17, 5, 5, 5, 5, 5, 5, 5]) });
const ws = stack.backendUrl.replace(/^http/, "ws");

/** Async on purpose: the stack's backend runs in this process, so a sync spawn would deadlock it. */
async function run(...argv: string[]): Promise<void> {
  const p = Bun.spawn(["bun", ...argv], { env: { ...process.env, LVTT_SERVER: ws, LVTT_URL: `${ws}/ws/encounter`, LVTT_HOST_KEY: "gm" }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`${argv.slice(-6).join(" ")} failed:\n${err}${out}`);
}
const enc = (id: string, ...argv: string[]) => run(CLI, "encounter", ...argv, "--encounter", id);

/** Place on the wanted cell, or the nearest one the terrain and other units allow. */
async function place(fight: string, id: string, [x, y]: [number, number]): Promise<void> {
  const near = [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [2, 0], [0, 2], [-2, 0], [0, -2], [2, 2], [-2, 2], [3, 0], [0, 3], [0, 4], [0, 5]];
  let last: unknown;
  for (const [dx, dy] of near) {
    try {
      return await enc(fight, "place", "--combatant", id, "--to", `${x + dx!},${y + dy!}`);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

async function zoom(page: Page, cell: { x: number; y: number }, steps: number): Promise<void> {
  const at = await boardCellPoint(page, cell);
  await page.mouse.move(at.x, at.y);
  for (let k = 0; k < steps; k++) {
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(1500);
}
const shot = async (page: Page, name: string) => {
  await page.screenshot({ path: join(OUT, `${name}.jpg`), type: "jpeg", quality: 84 });
  console.log(`${name}.jpg`);
};

try {
  const page = await (await stack.browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })).newPage();
  await loginAsGm(page, stack.frontendUrl);
  for (const f of FIGHTS.filter((f) => !SCENE || f.plan === SCENE)) {
    await run(APPLY, f.plan);
    for (const [i, s] of LANCE.entries()) {
      await enc(f.plan, "add", "--pilot", s.id, "--mech", "0", "--name", s.callsign, "--combatant-id", s.id);
      await place(f.plan, s.id, f.pcs[i]!);
    }
    for (const u of f.foes) {
      await enc(f.plan, "add", "--npc", u.npc, "--tier", "1", "--packs", packDir, "--name", u.name, "--combatant-id", u.id);
      await place(f.plan, u.id, u.at);
    }
    await enc(f.plan, "set-hp", "--combatant", "p2", "--hp", "5");
    await enc(f.plan, "set-heat", "--combatant", "p1", "--heat", "3");
    await enc(f.plan, "set-hp", "--combatant", "f1", "--hp", "6");
    for (const line of f.chat) await run(CLI, "chat", "post", line);
    await enc(f.plan, "activate-unit", "p1");
    await showEncounter(stack, f.plan);
    await page.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__combatBoardDebug !== undefined, { timeout: 20_000 });
    await waitFor(async () => (await page.evaluate(() => window.__combatBoardDebug!.getTerrainBuild())).builds > 0, "terrain painted");
    await page.waitForTimeout(3000);
    await shot(page, f.wide);
    await zoom(page, f.focus, f.zoom);
    // Aim: every legal target carries its odds, and the hovered one shows where they come from.
    await menuAction(page, "p1", ["Attack", "Skirmish", "mount:0"]);
    const corner = await tokenPoint(page, "f1");
    const target = { x: corner.x + 25, y: corner.y + 25 };
    await page.mouse.move(target.x - 80, target.y + 120);
    await page.mouse.move(target.x, target.y, { steps: 4 });
    await page.waitForTimeout(1200);
    if (f.aim) await shot(page, f.aim);
    if (!f.fired) continue;
    await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(2500);
    await openResultCard(page.locator(".comms-feed"), -1);
    await page.mouse.move(target.x, target.y + 260);
    await page.waitForTimeout(1200);
    await shot(page, f.fired);
  }
  for (const world of !SCENE || SCENE === "planets" ? ["verdigris", "aubade"] : []) {
    await showNarrative(stack);
    await stack.world.game.applyGameCommand({ type: "set_backdrop", actorId: "gm", entryId: world }, "gm");
    await page.goto(`${stack.frontendUrl}/`, { waitUntil: "domcontentloaded" });
    await page.locator(`.nb[data-backdrop="${world}"]`).waitFor();
    await page.waitForTimeout(6000);
    await shot(page, `planet-${world}`);
  }
} finally {
  await stack.stop();
}
process.exit(0);
