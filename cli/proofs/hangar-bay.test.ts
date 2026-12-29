/**
 * The HANGAR BAY 3 encounter (`cli/maps/hangar-bay.mapgen.json` + `cli/maps/hangar-bay.setup.sh`)
 * is the board its LL0 balance arithmetic assumes. Ported from `cli/scripts/hangar-bay.sh`.
 *
 * The claims, read out of live server state:
 *  1. The board is 28x20, the cradle deck has no impassable or difficult ground, both rigs' Size-4
 *     footprints sit inside the Control Zone, every container placed, and the cradle and the breach
 *     are reachable on foot from the PC deploy zone.
 *  2. The sitrep is Holdout at 6 rounds with the cradle as `zones[0]`, the slot `holdoutStatus` reads.
 *  3. The boarding party is exactly 3 plain NPCs + 3 Grunt Assaults, all Tier 1, no Elite/Ultra/
 *     Veteran, every Grunt at 1 HP, every boarder inside the `deploy_enemy` zone.
 *  4. The Witch is a real hacker (Tech features, Systems > 0, Armor 0), and no enemy deploy cell is
 *     further from the cradle than a GMS Assault Rifle's Range 10.
 *  5. Both approaches are four cells, one Speed-4 move.
 *  6. The rigs are PC-side, Size 4, Tier 1 and Shut Down, and the engine rejects a move until Boot Up.
 *  7. Holdout's verdict: 3 boarders on the cradle at the round limit is a PC win, 4 is an NPC win,
 *     and a boarder destroyed on the cradle still counts (RAW's "every enemy inside the Control Zone").
 *
 * It does not claim the fight is fun or survivable; it pins the premises of the balance sum in the
 * setup file's header.
 *
 * The boarding party's classes and the Grunt template come from the GM's purchased NPC packs, which
 * the repo does not ship. They are read from `$HB_GM_PACKS` (default `<repo-root>/world/packs`); the
 * test is skipped when that directory has no `.lcp`, which is every fresh worktree.
 *
 * The board and the boarding party are staged by sourcing `hangar-bay.setup.sh` and running its
 * `stage_hangar_bay` / `hb_boarding_party` through the real `lvtt` binary, as `landing-zone.test.ts`
 * does: that file is the one definition the durable staging script also uses. Its `HB_*` constants
 * are read from it the same way. Everything runs as the GM (host key), as the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { propertiesAtKey } from "@lancer-vtt/domain";
import { CLI_DIR, PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "hangar";
const SETUP_SH = join(CLI_DIR, "maps/hangar-bay.setup.sh");
const STAGE_PACK_SH = join(REPO_ROOT, "packs/session-one/scripts/stage-into-world.sh");
const GM_PACKS_DIR = process.env.HB_GM_PACKS ?? join(REPO_ROOT, "world/packs");
const GM_PACKS = existsSync(GM_PACKS_DIR)
  ? readdirSync(GM_PACKS_DIR)
      .filter((f) => f.endsWith(".lcp"))
      .map((f) => join(GM_PACKS_DIR, f))
  : [];

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  if (GM_PACKS.length === 0) return;
  world = await ProofWorld.up({
    // Build packs/session-one (the rig class) and stage it pre-boot, then the GM NPC packs.
    seed: async (dir) => void (await bash(`${q(STAGE_PACK_SH)} ${q(dir)}`)),
    packs: GM_PACKS,
  });
  gm = world.gm;
});

afterEach(async () => {
  await world?.down();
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

const HB_NAMES = [
  "HB_MAP_W",
  "HB_MAP_H",
  "HB_CZ_X",
  "HB_CZ_Y",
  "HB_CZ_W",
  "HB_CZ_H",
  "HB_PC_X",
  "HB_PC_Y",
  "HB_BAY_X",
  "HB_BAY_Y",
  "HB_BAY_W",
  "HB_BAY_H",
  "HB_ROUND_LIMIT",
  "HB_HOLDOUT_START",
  "HB_MAX_ENEMIES_HELD",
  "HB_LL0_WEAPON_RANGE",
  "HB_LL0_SPEED",
  "HB_RIG_A_X",
  "HB_RIG_A_Y",
  "HB_BAY_TO_CZ",
  "HB_PC_TO_CZ",
] as const;
type Hb = Record<(typeof HB_NAMES)[number], number>;

/** The `HB_*` numbers, read out of `hangar-bay.setup.sh` itself. */
async function hbConstants(): Promise<Hb> {
  const out = await bash(`source ${q(SETUP_SH)}\n${HB_NAMES.map((n) => `echo "${n}=$${n}"`).join("\n")}`);
  const hb: Record<string, number> = {};
  for (const line of out.trim().split("\n")) {
    const [k, v] = line.split("=");
    hb[k!] = Number(v);
  }
  for (const n of HB_NAMES) expect(Number.isInteger(hb[n]), `${n} read from hangar-bay.setup.sh`).toBe(true);
  return hb as Hb;
}

/** Source the setup file and run `body` with `lvtt` as the real binary acting as the GM. */
async function setupSh(body: string): Promise<string> {
  return bash(`lvtt() { bun ${q(join(CLI_DIR, "src/index.ts"))} "$@"; }\nsource ${q(SETUP_SH)}\n${body}`, {
    LVTT_SERVER: world.server,
    LVTT_URL: `${world.server}/ws/encounter`,
    LVTT_WORLD: world.dir,
    LVTT_HOST_KEY: "gm",
  });
}

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function snap(): Promise<any> {
  return expectOk(await enc("show", "--json")).json!.state;
}

const hasStatus = (c: any, name: string): boolean => c.statuses.some((s: { name: string }) => s.name === name);
const isHostile = (c: any): boolean => c.kind === "npc" && c.base.allegiance === "npc";

test.skipIf(GM_PACKS.length === 0)("hangar bay: the board, roster, rigs and Holdout verdict match the LL0 design", async () => {
  const hb = await hbConstants();
  type Rect = { x: number; y: number; w: number; h: number };
  const cz: Rect = { x: hb.HB_CZ_X, y: hb.HB_CZ_Y, w: hb.HB_CZ_W, h: hb.HB_CZ_H };
  const bay: Rect = { x: hb.HB_BAY_X, y: hb.HB_BAY_Y, w: hb.HB_BAY_W, h: hb.HB_BAY_H };
  const inRect = (p: { x: number; y: number } | undefined, r: Rect) => p !== undefined && p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
  const inCz = (p: { x: number; y: number } | undefined) => inRect(p, cz);

  // 1. Stage: a real player slot, the encounter, then the boarding party, all from the setup file.
  expectOk(await gm("game", "define-slot", "--name", "Pilots", "--slot-id", "pilots"));
  // The GM packs resolve every class and template the party needs.
  expect((await setupSh(`hb_party_available && echo yes || echo no`)).trim()).toBe("yes");
  await setupSh(`stage_hangar_bay ${q(ENC)} pilots`);
  await setupSh(`hb_boarding_party ${q(ENC)}`);

  // 2. The board.
  const setup = await snap();
  expect({ w: setup.gridWidth, h: setup.gridHeight }).toEqual({ w: hb.HB_MAP_W, h: hb.HB_MAP_H });

  // The cradle has no impassable and no difficult cells, read off the live terrain layer.
  let solid = 0;
  let difficult = 0;
  for (let y = hb.HB_CZ_Y; y < hb.HB_CZ_Y + hb.HB_CZ_H; y++) {
    for (let x = hb.HB_CZ_X; x < hb.HB_CZ_X + hb.HB_CZ_W; x++) {
      // Resolved through the cell's tile (`decisions/0185`); a raw read would always be absent.
      const t = propertiesAtKey(setup.terrain, `${x},${y}`);
      if (t?.blocksMovement) solid++;
      if ((t?.moveCost ?? 1) > 1) difficult++;
    }
  }
  expect({ solid, difficult }).toEqual({ solid: 0, difficult: 0 });

  // Flood fill from the PC deploy zone over non-solid cells; it must touch the cradle and the breach.
  const seen = new Set<string>();
  const queue: [number, number][] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= hb.HB_MAP_W || y >= hb.HB_MAP_H) return;
    const k = `${x},${y}`;
    if (seen.has(k) || propertiesAtKey(setup.terrain, k)?.blocksMovement === true) return;
    seen.add(k);
    queue.push([x, y]);
  };
  push(hb.HB_PC_X, hb.HB_PC_Y);
  while (queue.length > 0) {
    const [x, y] = queue.pop()!;
    push(x + 1, y);
    push(x - 1, y);
    push(x, y + 1);
    push(x, y - 1);
  }
  const touches = (r: Rect) => [...seen].some((k) => inRect({ x: Number(k.split(",")[0]), y: Number(k.split(",")[1]) }, r));
  expect({ cradle: touches(cz), bay: touches(bay) }).toEqual({ cradle: true, bay: true });

  // Both rigs are Size 4 with their whole 16-cell footprint inside the CZ.
  const rigFootprints = ["rig-a", "rig-b"].map((id) => {
    const c = setup.combatants[id];
    const cells: boolean[] = [];
    for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) cells.push(inCz(c?.pos && { x: c.pos.x + dx, y: c.pos.y + dy }));
    return { id, size: c?.base.size, allInCz: c?.pos !== undefined && cells.every(Boolean) };
  });
  expect(rigFootprints).toEqual([
    { id: "rig-a", size: 4, allInCz: true },
    { id: "rig-b", size: 4, allInCz: true },
  ]);

  // Every cargo container landed.
  const unplaced = ["cargo-n1", "cargo-s1", "cargo-n2", "cargo-s2", "cargo-mid"].filter((id) => !setup.combatants[id]?.pos);
  expect(unplaced).toEqual([]);

  // 3. The sitrep is Holdout, round limit 6, with the cradle in zones[0].
  const sitrep = expectOk(await enc("sitrep", "show", "--json")).json!.sitrep;
  expect(sitrep.type).toBe("holdout");
  expect(sitrep.roundLimit).toBe(hb.HB_ROUND_LIMIT);
  const z0 = sitrep.zones[0];
  expect({ id: z0.id, kind: z0.kind, rect: z0.rects[0] }).toEqual({
    id: "cradle",
    kind: "control",
    rect: { x: hb.HB_CZ_X, y: hb.HB_CZ_Y, w: hb.HB_CZ_W, h: hb.HB_CZ_H },
  });

  // 4. The roster: 6 hostiles = 3 plain (Witch/Cataphract/Aegis) + 3 Grunt Assaults, all T1, no upgrades.
  const npcs = Object.values<any>(setup.combatants).filter(isHostile);
  const tpl = (c: any, id: string) => (c.templateIds ?? []).includes(id);
  expect({
    total: npcs.length,
    plain: npcs.filter((c) => ["npcc_witch", "npcc_cataphract", "npcc_aegis"].includes(c.sourceRef) && (c.templateIds ?? []).length === 0).length,
    grunt: npcs.filter((c) => c.sourceRef === "npcc_assault" && tpl(c, "npct_grunt")).length,
    tier1: npcs.filter((c) => c.tier === 1).length,
    upgraded: npcs.filter((c) => tpl(c, "npct_elite") || tpl(c, "npct_ultra") || tpl(c, "npct_veteran")).length,
  }).toEqual({ total: 6, plain: 3, grunt: 3, tier1: 6, upgraded: 0 });

  // The Grunt template reached the frozen base: every Marine is 1 HP.
  expect(["yond-marine-1", "yond-marine-2", "yond-marine-3"].map((id) => setup.combatants[id].base.maxHp)).toEqual([1, 1, 1]);

  // Every boarder is placed inside the deploy_enemy zone.
  const outside = npcs.filter((c) => !inRect(c.pos, bay)).map((c) => c.id);
  expect(outside).toEqual([]);

  // 5. The hacker is real: Tech features and a Systems bonus.
  const witch = setup.combatants.centimane;
  const tech = (witch.base.npcFeatures ?? []).filter((f: { type: string }) => f.type === "Tech");
  expect(tech.length).toBeGreaterThanOrEqual(1);
  expect(witch.base.systems).toBeGreaterThan(0);

  // No enemy deploy cell is further from the nearest cradle cell than a GMS Assault Rifle shoots.
  let furthest = 0;
  for (let ey = hb.HB_BAY_Y; ey < hb.HB_BAY_Y + hb.HB_BAY_H; ey++) {
    for (let ex = hb.HB_BAY_X; ex < hb.HB_BAY_X + hb.HB_BAY_W; ex++) {
      let best = Infinity;
      for (let cy = hb.HB_CZ_Y; cy < hb.HB_CZ_Y + hb.HB_CZ_H; cy++)
        for (let cx = hb.HB_CZ_X; cx < hb.HB_CZ_X + hb.HB_CZ_W; cx++)
          best = Math.min(best, Math.max(Math.abs(ex - cx), Math.abs(ey - cy)));
      furthest = Math.max(furthest, best);
    }
  }
  expect(furthest).toBeLessThanOrEqual(hb.HB_LL0_WEAPON_RANGE);
  // The header's damage arithmetic assumes the Witch has Armor 0.
  expect(witch.base.armor).toBe(0);

  // 6. Both approaches are one Speed-4 move, and the Cataphract closes on its base move.
  expect(hb.HB_BAY_TO_CZ).toBe(hb.HB_LL0_SPEED);
  expect(hb.HB_PC_TO_CZ).toBe(hb.HB_LL0_SPEED);
  expect(setup.combatants["yond-lance"].base.speed).toBeGreaterThanOrEqual(hb.HB_BAY_TO_CZ);

  // 7. The rigs: PC-side, the players' slot, Size 4, Tier 1, Shut Down.
  const rigs = ["rig-a", "rig-b"].map((id) => {
    const c = setup.combatants[id];
    return [c.base.allegiance, c.controllerSlotId, c.base.size, c.tier, hasStatus(c, "Shut Down")];
  });
  expect(rigs).toEqual([
    ["pc", "pilots", 4, 1, true],
    ["pc", "pilots", 4, 1, true],
  ]);

  // A real move on the Shut Down rig is rejected, and it stays on its cradle cell. The move goes
  // west, into the cradle's open margin: east is blocked by cargo-mid, a different rejection.
  const west = `${hb.HB_RIG_A_X - 1},${hb.HB_RIG_A_Y}`;
  expectOk(await enc("set-activation", "--side", "pc"));
  expectOk(await enc("activate-unit", "rig-a"));
  expectRejected(await enc("move", "--combatant", "rig-a", "--to", west), "shut down");
  expect((await snap()).combatants["rig-a"].pos).toMatchObject({ x: hb.HB_RIG_A_X, y: hb.HB_RIG_A_Y });

  // Boot Up clears Shut Down, and the rig then moves under its own power.
  expectOk(await enc("bootup", "rig-a"));
  expectOk(await enc("move", "--combatant", "rig-a", "--to", west));
  const booted = (await snap()).combatants["rig-a"];
  expect(hasStatus(booted, "Shut Down")).toBe(false);
  expect(booted.pos.x).toBe(hb.HB_RIG_A_X - 1);

  // Put the board back with the GM authoring verbs (the rig has spent its action budget booting,
  // so the Quick-action `shutdown` verb would be correctly rejected). `Terraforming` is the marker
  // the rig's session-one turn-start clause armed.
  expectOk(await enc("place", "--combatant", "rig-a", "--to", `${hb.HB_RIG_A_X},${hb.HB_RIG_A_Y}`));
  expectOk(await enc("status", "add", "--combatant", "rig-a", "--status", "Shut Down"));
  expectOk(await enc("status", "remove", "--combatant", "rig-a", "--status", "Terraforming"));
  expectOk(await enc("set-activation", "--side", "pc", "--round", "1"));

  // 8. The victory condition. The clock is jumped past the round limit with the GM override; the
  // claim is the predicate over the board, not the activation machinery.
  const holdVerdict = async (): Promise<string> => {
    expectOk(await enc("set-activation", "--side", "npc", "--round", String(hb.HB_ROUND_LIMIT + 1)));
    const winner = expectOk(await enc("sitrep", "status", "--json")).json!.winner;
    expectOk(await enc("set-activation", "--side", "pc", "--round", "1"));
    return winner;
  };
  // Mirrors the predicate's filter: characters on the NPC side. Containers never score.
  const countInCz = async () => Object.values<any>((await snap()).combatants).filter((c) => isHostile(c) && inCz(c.pos)).length;
  // Free cradle cells in the west (x 9..10) and east (x 20) margins.
  const czCells = ["10,7", "10,8", "20,7", "20,8"];

  expect(expectOk(await enc("sitrep", "status", "--json")).json!.phase).toBe("active");

  // (a) As staged: no boarder on the cradle.
  expect(await holdVerdict()).toBe("pc");

  // (b) Three on the cradle is still a hold: 4 - 3 = 1, and PCs win on >= 1.
  for (const i of [0, 1, 2]) expectOk(await enc("place", "--combatant", `yond-marine-${i + 1}`, "--to", czCells[i]!));
  expect(await countInCz()).toBe(3);
  expect(await holdVerdict()).toBe("pc");

  // (c) A fourth tips it.
  expectOk(await enc("place", "--combatant", "yond-guard", "--to", czCells[3]!));
  expect(await countInCz()).toBe(4);
  expect(await holdVerdict()).toBe("npc");

  // (d) A boarder destroyed ON the cradle still counts, per RAW's literal wording.
  expectOk(await enc("set-hp", "--combatant", "yond-guard", "--hp", "0"));
  expectOk(await enc("status", "add", "--combatant", "yond-guard", "--status", "Destroyed"));
  const dead = (await snap()).combatants["yond-guard"];
  expect({ hp: dead.current.hp, destroyed: hasStatus(dead, "Destroyed"), placed: dead.pos !== undefined }).toEqual({
    hp: 0,
    destroyed: true,
    placed: true,
  });
  expect(await holdVerdict()).toBe("npc");

  // 9. The picture: the boarders back at the breach.
  expectOk(await enc("status", "remove", "--combatant", "yond-guard", "--status", "Destroyed"));
  expectOk(await enc("set-hp", "--combatant", "yond-guard", "--hp", "14"));
  expectOk(await enc("place", "--combatant", "yond-guard", "--to", "24,6"));
  expectOk(await enc("place", "--combatant", "yond-marine-1", "--to", "25,6"));
  expectOk(await enc("place", "--combatant", "yond-marine-2", "--to", "25,12"));
  expectOk(await enc("place", "--combatant", "yond-marine-3", "--to", "24,12"));
  expectOk(await enc("render", "--out", join(world.dir, "hangar-bay.png")));
});
