/**
 * The CANOPY DROP encounter (`cli/maps/canopy-drop.mapgen.json` + `cli/maps/canopy-drop.setup.sh`)
 * fields the Monstrosity for real. Ported from `cli/scripts/canopy-drop.sh`.
 *
 * The claims, one line each:
 *   1. The world loaded the Monstrosity overlay: the twelve `npcf_*_monstrosity` entries are declared
 *      in the staged manifest with overlay files, and no sidecar reports an unresolvable entry.
 *   2. The board is 40x26, the game trail carries no impassable cell (the rig's 4x4 footprint needs
 *      that), and the crossing is 22 cells.
 *   3. The sitrep is RAW Gauntlet at 8 rounds with the shelf as `zones[0]`, the slot the predicate reads.
 *   4. The pack is 3 plain + 3 Grunt Monstrosities, all Tier 1, no Elite/Ultra, all in the den.
 *   5. Each carries exactly one optional mutation on `base.npcFeatureEffectIds`, nothing in
 *      `equippedSystems`, and Size 1 (the `readNpcStat` fallback the balance note is written on).
 *   6. `optionalClassMin/Max` is advisory: two picks and zero picks both warn and both deploy.
 *   7. Rocket is PC-side, Size 4, 27 of 40 HP.
 *   8. A real turn: WINGED plants Flying at turn start, the flight crosses trunk-a for exactly the
 *      straight-line 4, a grounded SWIFT Monstrosity cannot buy trunk-c's line for 4, the composite
 *      `npcf_winged_monstrosity:1` is refused and the bare id's Free LAND removes Flying.
 *   9. NATURAL CAMOUFLAGE plants its marker + Invisible and is once per turn; REGENERATOR heals
 *      ceil(maxHp/4) at the carrier's own turn end; after a real `end_round`, WINGED re-arms.
 *  10. The Gauntlet boundary: 4 PC-side units on the shelf beat 3.75 weighted enemies, 3 do not.
 *
 * The board is staged by sourcing `canopy-drop.setup.sh` and running its `stage_canopy_drop` and
 * `cd_pack` through the real `lvtt` binary as the GM, the same file the developer's staging script
 * uses; its `CD_*` constants are read from it the same way. Everything else runs in-process as the
 * GM (host key), as the script did. The script set no dice; neither does this.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { propertiesAtKey } from "@lancer-vtt/domain";
import { CLI_DIR, PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);
// One test here drives a full NPC turn cycle and runs ~60 s under load, at the shared budget, so it
// failed whenever the box was busy. It alone gets twice the shared budget.
const slowTest = (name: string, fn: () => Promise<void>) => test(name, fn, PROOF_TIMEOUT_MS * 2);

const ENC = "canopy-drop";
const BENCH = "canopy-bench";
const SETUP_SH = join(CLI_DIR, "maps/canopy-drop.setup.sh");
const STAGE_PACK_SH = join(REPO_ROOT, "packs/session-one/scripts/stage-into-world.sh");

const DEN = ["canopy-hunter", "root-stalker", "old-growth", "outrunner-1", "outrunner-2", "outrunner-3"];

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({
    // The core-rulebook sidecar AND the purchased NPC .lcp (the Monstrosity overlay entries enrich
    // ids that live only there), plus packs/session-one for Rocket's rig class.
    coreRulebookSidecar: true,
    seed: async (dir) => void (await bash(`${q(STAGE_PACK_SH)} ${q(dir)}`)),
  });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

function q(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/** Run a bash snippet (with `set -euo pipefail`), failing the test on a nonzero exit. */
async function bash(script: string, env: Record<string, string> = {}): Promise<string> {
  const proc = Bun.spawn(["bash", "-c", `set -euo pipefail\n${script}`], {
    cwd: CLI_DIR,
    env: { ...(process.env as Record<string, string>), ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`bash exited ${code}\n--- script\n${script}\n--- stdout\n${stdout}\n--- stderr\n${stderr}`);
  return stdout;
}

/** The `CD_*` values, read out of `canopy-drop.setup.sh` itself. */
async function cdConstants(): Promise<{ n: Record<string, number>; s: Record<string, string> }> {
  const numeric = [
    "CD_MAP_W", "CD_MAP_H", "CD_CZ_X", "CD_CZ_Y", "CD_CZ_W", "CD_CZ_H", "CD_EDZ_X", "CD_EDZ_Y", "CD_EDZ_W", "CD_EDZ_H",
    "CD_TRAIL_X", "CD_TRAIL_Y", "CD_TRAIL_W", "CD_TRAIL_H", "CD_ROUND_LIMIT", "CD_TIER", "CD_CROSSING", "CD_RIG_HP", "CD_RIG_MAX_HP",
  ];
  const strings = ["CD_MUT_HUNTER", "CD_MUT_STALKER", "CD_MUT_OLD", "CD_MUT_RUNNER_1", "CD_MUT_RUNNER_2", "CD_MUT_RUNNER_3"];
  const out = await bash(`source ${q(SETUP_SH)}\n${[...numeric, ...strings].map((k) => `echo "${k}=$${k}"`).join("\n")}`);
  const raw: Record<string, string> = {};
  for (const line of out.trim().split("\n")) {
    const i = line.indexOf("=");
    raw[line.slice(0, i)] = line.slice(i + 1);
  }
  const n: Record<string, number> = {};
  for (const k of numeric) {
    n[k] = Number(raw[k]);
    expect(Number.isInteger(n[k]), `${k} read from canopy-drop.setup.sh`).toBe(true);
  }
  const s: Record<string, string> = {};
  for (const k of strings) {
    s[k] = raw[k]!;
    expect(s[k], `${k} read from canopy-drop.setup.sh`).toMatch(/^npcf_\w+_monstrosity$/);
  }
  return { n, s };
}

/** `stage_canopy_drop <enc> <slot>` then `cd_pack <enc>`, with `lvtt` as the real binary acting as the GM. */
async function stageCanopyDrop(slot: string): Promise<void> {
  await bash(`lvtt() { bun ${q(join(CLI_DIR, "src/index.ts"))} "$@"; }\nsource ${q(SETUP_SH)}\nstage_canopy_drop ${q(ENC)} ${q(slot)}\ncd_pack ${q(ENC)}`, {
    LVTT_SERVER: world.server,
    LVTT_URL: `${world.server}/ws/encounter`,
    LVTT_WORLD: world.dir,
    LVTT_HOST_KEY: "gm",
  });
}

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function snap(id = ENC): Promise<any> {
  return expectOk(await gm("encounter", "show", "--json", "--encounter", id)).json!.state;
}

function statusNames(c: any): string[] {
  return (c.statuses ?? []).map((x: { name: string }) => x.name);
}

slowTest("canopy drop: the Monstrosity is fielded, and WINGED, NATURAL CAMOUFLAGE and REGENERATOR fire on a real turn cycle", async () => {
  const { n: cd, s: mut } = await cdConstants();

  // 0. Stage through the same setup file the staging script sources.
  expectOk(await gm("game", "define-slot", "--name", "Pilots", "--slot-id", "pilots"));
  await stageCanopyDrop("pilots");

  // 1. The Monstrosity overlay is loaded: no sidecar reports an unresolvable entry...
  const sidecars = expectOk(await gm("world", "sidecars", "--json")).json!;
  const core = sidecars.sidecars.find((x: { name: string }) => x.name === "core-rulebook");
  expect(core, "the core-rulebook sidecar is loaded").toBeDefined();
  for (const sc of sidecars.sidecars) expect({ name: sc.name, unresolvable: sc.unresolvable }).toEqual({ name: sc.name, unresolvable: [] });
  // ...and the twelve entries this encounter depends on are declared and have overlay files.
  const names = [
    "acid_spittle", "adhesive_secretions", "burrower", "corrosive_bite", "grasping_claws", "natural_camouflage",
    "rampage", "regenerator", "spined", "swift", "tempered_hide", "winged",
  ];
  const ids = names.map((x) => `npcf_${x}_monstrosity`);
  const manifest = JSON.parse(readFileSync(join(world.dir, "sidecars/core-rulebook/manifest.json"), "utf8"));
  const declared = new Set((manifest.entries ?? []).map((e: any) => e.id ?? e));
  expect(ids.filter((id) => !declared.has(id))).toEqual([]);
  expect(ids.filter((id) => !existsSync(join(world.dir, `sidecars/core-rulebook/overlay/${id}.json`)))).toEqual([]);

  // 2. The board, and the open game trail the rig's footprint depends on.
  const s0 = await snap();
  expect({ w: s0.gridWidth, h: s0.gridHeight }).toEqual({ w: cd.CD_MAP_W, h: cd.CD_MAP_H });
  const bad: string[] = [];
  for (let x = cd.CD_TRAIL_X!; x < cd.CD_TRAIL_X! + cd.CD_TRAIL_W!; x++)
    for (let y = cd.CD_TRAIL_Y!; y < cd.CD_TRAIL_Y! + cd.CD_TRAIL_H!; y++) if (propertiesAtKey(s0.terrain ?? {}, `${x},${y}`)?.blocksMovement) bad.push(`${x},${y}`);
  expect(bad, "impassable cells inside the game trail").toEqual([]);
  expect(cd.CD_CROSSING).toBe(22);

  // 3. RAW Gauntlet, 8 rounds, the shelf first.
  const sr = s0.sitrep;
  expect(sr).toBeDefined();
  expect({ type: sr.type, roundLimit: sr.roundLimit }).toEqual({ type: "gauntlet", roundLimit: cd.CD_ROUND_LIMIT });
  expect({ id: sr.zones?.[0]?.id, kind: sr.zones?.[0]?.kind }).toEqual({ id: "shelf", kind: "control" });
  const r0 = sr.zones[0].rects?.[0];
  expect({ x: r0?.x, y: r0?.y, w: r0?.w, h: r0?.h }).toEqual({ x: cd.CD_CZ_X, y: cd.CD_CZ_Y, w: cd.CD_CZ_W, h: cd.CD_CZ_H });
  const kinds = sr.zones.map((z: any) => `${z.id}:${z.kind}`);
  expect(kinds).toContain("den:deploy_enemy");
  expect(kinds).toContain("drop-site:deploy_pc");
  expect(sr.zones.filter((z: any) => z.kind === "ingress").length).toBe(2);

  // 4+5. The pack: 3 plain + 3 Grunt, Tier 1, one mutation each on the Trait vector, Size 1.
  const expected: Record<string, [string, boolean]> = {
    "canopy-hunter": [mut.CD_MUT_HUNTER!, false],
    "root-stalker": [mut.CD_MUT_STALKER!, false],
    "old-growth": [mut.CD_MUT_OLD!, false],
    "outrunner-1": [mut.CD_MUT_RUNNER_1!, true],
    "outrunner-2": [mut.CD_MUT_RUNNER_2!, true],
    "outrunner-3": [mut.CD_MUT_RUNNER_3!, true],
  };
  const BASE = ["npcf_unique_physiology_monstrosity"];
  const GRUNT = ["npcf_chaff_grunt", "npcf_weak_grunt"];
  const monstrosities = Object.values(s0.combatants).filter((c: any) => c.kind === "npc" && c.sourceRef === "npcc_monstrosity");
  expect(monstrosities.length).toBe(6);
  for (const [id, [mutation, isGrunt]] of Object.entries(expected)) {
    const c = s0.combatants[id];
    expect(c, `${id} is on the board`).toBeDefined();
    const tpl: string[] = c.templateIds ?? [];
    const eff: string[] = c.base.npcFeatureEffectIds ?? [];
    const optional = eff.filter((e) => e.endsWith("_monstrosity") && !BASE.includes(e));
    expect({
      id,
      tier: c.tier,
      eliteOrUltra: tpl.includes("npct_elite") || tpl.includes("npct_ultra"),
      grunt: tpl.includes("npct_grunt"),
      effects: [...eff].sort(),
      equippedSystems: (c.base.equippedSystems ?? []).map((x: any) => x.id ?? x),
      optional,
      size: c.base.size,
    }).toEqual({
      id,
      tier: cd.CD_TIER,
      eliteOrUltra: false,
      grunt: isGrunt,
      effects: [...BASE, ...(isGrunt ? GRUNT : []), mutation].sort(),
      equippedSystems: [],
      optional: [mutation],
      size: 1,
    });
  }
  // Every one stands in the den.
  const outside = DEN.filter((id) => {
    const p = s0.combatants[id]?.pos;
    return !p || p.x < cd.CD_EDZ_X! || p.x >= cd.CD_EDZ_X! + cd.CD_EDZ_W! || p.y < cd.CD_EDZ_Y! || p.y >= cd.CD_EDZ_Y! + cd.CD_EDZ_H!;
  });
  expect(outside, "Monstrosities outside the den").toEqual([]);

  // 6. optionalClassMax is ADVISORY: two picks and a bare spawn both warn, and both deploy.
  const twoPick = expectOk(
    await gm("encounter", "add", "--npc", "npcc_monstrosity", "--tier", String(cd.CD_TIER), "--feature", "npcf_winged_monstrosity",
      "--feature", "npcf_swift_monstrosity", "--name", "Two Pick", "--combatant-id", "twopick", "--encounter", BENCH, "--json"),
  ).json!;
  expect(twoPick.warnings).toContain("class optional picks (2) outside npcc_monstrosity's budget (min 1, max 1)");
  const bareAdd = expectOk(
    await gm("encounter", "add", "--npc", "npcc_monstrosity", "--tier", String(cd.CD_TIER), "--name", "Bare", "--combatant-id", "bare",
      "--encounter", BENCH, "--json"),
  ).json!;
  expect(bareAdd.warnings).toContain("class optional picks (0) outside npcc_monstrosity's budget (min 1, max 1)");
  const bench = await snap(BENCH);
  expect(bench.combatants.twopick, "the two-pick Monstrosity deployed").toBeDefined();
  expect(bench.combatants.twopick.base.npcFeatureEffectIds).toEqual(expect.arrayContaining(["npcf_winged_monstrosity", "npcf_swift_monstrosity"]));
  expect(bench.combatants.bare, "the bare Monstrosity deployed").toBeDefined();
  expect((bench.combatants.bare.base.npcFeatureEffectIds ?? []).filter((e: string) => e !== "npcf_unique_physiology_monstrosity")).toEqual([]);

  // 7. Rocket: PC-side, Size 4, hurt at 27/40.
  const rocket = s0.combatants.rocket;
  expect(rocket, "rocket is on the board").toBeDefined();
  expect({ size: rocket.base.size, maxHp: rocket.base.maxHp, hp: rocket.current.hp, side: rocket.base.allegiance }).toEqual({
    size: 4,
    maxHp: cd.CD_RIG_MAX_HP,
    hp: cd.CD_RIG_HP,
    side: "pc",
  });

  // 8. A real turn. Both movers set down on the game trail, due west of a Size-3 trunk.
  expectOk(await enc("place", "--combatant", "canopy-hunter", "--to", "9,10"));
  expectOk(await enc("place", "--combatant", "outrunner-1", "--to", "20,10"));
  // 8a. set-activation --side npc (no --activating) + activate-unit: WINGED plants Flying.
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "canopy-hunter"));
  const s8a = await snap();
  expect(statusNames(s8a.combatants["canopy-hunter"])).toContain("Flying");
  expect({ phase: s8a.activation?.turn?.phase, actor: s8a.activation?.turn?.actor }).toEqual({ phase: "acting", actor: "canopy-hunter" });

  // 8b. Airborne, (9,10) -> (13,10) costs the straight line, 4, across trunk-a's three cells.
  expectOk(await enc("move", "--combatant", "canopy-hunter", "--to", "13,10"));
  const s8b = await snap();
  expect({ x: s8b.combatants["canopy-hunter"].pos?.x, y: s8b.combatants["canopy-hunter"].pos?.y }).toEqual({ x: 13, y: 10 });
  expect(s8b.activation?.turn?.budget?.spent?.move, "a dearer cost means it walked around trunk-a").toBe(4);
  const trunkA = s8b.combatants["trunk-a"];
  expect({ size: trunkA?.base.size, x: trunkA?.pos.x, y: trunkA?.pos.y, blocks: trunkA?.base.objectProfile?.blocksMovement }).toEqual({
    size: 3,
    x: 11,
    y: 10,
    blocks: true,
  });

  // 8c. The composite id is refused: an overlay-authored action is addressed by its bare id.
  expectRejected(await enc("activate", "canopy-hunter", "npcf_winged_monstrosity:1"), 'does not carry "npcf_winged_monstrosity:1"');
  expect(statusNames((await snap()).combatants["canopy-hunter"]), "the refused composite changed nothing").toContain("Flying");

  // 8d. The Free LAND action by its bare id takes the flight back.
  expectOk(await enc("activate", "canopy-hunter", "npcf_winged_monstrosity"));
  expect(statusNames((await snap()).combatants["canopy-hunter"])).not.toContain("Flying");
  expectOk(await enc("end-turn", "canopy-hunter"));

  // 8e. The contrast: outrunner-1 (SWIFT, not WINGED) cannot buy trunk-c's line for 4.
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "outrunner-1"));
  const groundMove = await enc("move", "--combatant", "outrunner-1", "--to", "24,10");
  const s8e = await snap();
  const runner = s8e.combatants["outrunner-1"];
  expect(statusNames(runner), "the contrast unit must not carry Winged").not.toContain("Flying");
  expect({ phase: s8e.activation?.turn?.phase, actor: s8e.activation?.turn?.actor }).toEqual({ phase: "acting", actor: "outrunner-1" });
  const spent = s8e.activation?.turn?.budget?.spent?.move ?? 0;
  const arrived = runner.pos?.x === 24 && runner.pos?.y === 10;
  if (arrived) {
    expect(spent, "grounded, it reached (24,10); it must have paid for a detour around trunk-c").toBeGreaterThan(4);
  } else {
    expectRejected(groundMove, "move_token: combatant outrunner-1 cannot reach 24,10 from 20,10 within move budget");
    expect({ x: runner.pos?.x, y: runner.pos?.y }, "the refused move left it where it was").toEqual({ x: 20, y: 10 });
  }
  expectOk(await enc("end-turn", "outrunner-1"));

  // 9a. NATURAL CAMOUFLAGE: the toggle plants its marker + Invisible, once per turn.
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "root-stalker"));
  expectOk(await enc("activate", "root-stalker", "npcf_natural_camouflage_monstrosity"));
  const camo = statusNames((await snap()).combatants["root-stalker"]);
  expect(camo).toEqual(expect.arrayContaining(["Natural Camouflage", "Invisible"]));
  expectRejected(await enc("activate", "root-stalker", "npcf_natural_camouflage_monstrosity"), "once per turn");
  expect(statusNames((await snap()).combatants["root-stalker"]), "the refused second fire did not toggle it off").toEqual(camo);
  expectOk(await enc("end-turn", "root-stalker"));

  // 9b. REGENERATOR heals ceil(maxHp/4) at the carrier's own turn end.
  expectOk(await enc("set-hp", "--combatant", "old-growth", "--hp", "6"));
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "old-growth"));
  expect((await snap()).combatants["old-growth"].current.hp).toBe(6);
  expectOk(await enc("end-turn", "old-growth"));
  const og = (await snap()).combatants["old-growth"];
  expect(og.current.hp).toBe(6 + Math.ceil(og.base.maxHp / 4));

  // 9c. Play out round 1, roll the round, and WINGED re-arms at the next turn start.
  for (const unit of ["outrunner-2", "outrunner-3"]) {
    expectOk(await enc("set-activation", "--side", "npc"));
    expectOk(await enc("activate-unit", unit));
    expectOk(await enc("end-turn", unit));
  }
  expectOk(await enc("set-activation", "--side", "pc"));
  expectOk(await enc("activate-unit", "rocket"));
  expectOk(await enc("end-turn", "rocket"));
  expectOk(await enc("end-round"));
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "canopy-hunter"));
  const s9c = await snap();
  expect(s9c.activation.round).toBe(2);
  expect(statusNames(s9c.combatants["canopy-hunter"]), "the turn-start grant re-arms after a hand LAND").toContain("Flying");
  expectOk(await enc("end-turn", "canopy-hunter"));

  // 10. The Gauntlet boundary: 4 PC-side units on the shelf beat 3.75 weighted enemies, 3 do not.
  expectOk(await enc("place", "--combatant", "canopy-hunter", "--to", "35,10"));
  expectOk(await enc("place", "--combatant", "outrunner-1", "--to", "33,10"));
  for (const i of [1, 2, 3, 4]) {
    expectOk(await enc("add", "--npc", "npcc_assault", "--tier", "1", "--name", `Stand-in ${i}`, "--combatant-id", `standin-${i}`));
    expectOk(await enc("set-controller", `standin-${i}`, "--gm", "--side", "pc"));
  }
  expectOk(await enc("place", "--combatant", "standin-1", "--to", "28,12"));
  expectOk(await enc("place", "--combatant", "standin-2", "--to", "28,13"));
  expectOk(await enc("place", "--combatant", "standin-3", "--to", "28,14"));
  expectOk(await enc("place", "--combatant", "standin-4", "--to", "34,9"));
  expectOk(await enc("set-activation", "--side", "npc", "--round", String(cd.CD_ROUND_LIMIT! + 1)));
  const win4 = expectOk(await enc("sitrep", "status", "--json")).json!;
  expect({ phase: win4.phase, winner: win4.winner }).toEqual({ phase: "decided", winner: "pc" });
  expectOk(await enc("remove", "--combatant", "standin-4"));
  const win3 = expectOk(await enc("sitrep", "status", "--json")).json!;
  expect({ phase: win3.phase, winner: win3.winner }).toEqual({ phase: "decided", winner: "npc" });
});
