/**
 * The LANDING ZONE encounter (`cli/maps/landing-zone.mapgen.json` + `cli/maps/landing-zone.setup.sh`)
 * takes EXACTLY three rounds. Ported from `cli/scripts/landing-zone.sh`.
 *
 * Two Size-4 terraforming rigs from `packs/session-one`, driven optimally (move 5, Boost, move 5
 * every round), flatten the 34x8 strip: the sitrep is still `active` at the end of rounds 1 and 2
 * and `decided` for the PCs at the end of round 3. "Three is enough" is proven by doing it. "Two is
 * not" is proven by distance: two rounds carry an anchor to x=25 (trailing edge x=28), so the test
 * asserts there is obstructed ground beyond x=28 rather than assuming it.
 *
 * The whole stack has to agree: the generator's region knobs, the sitrep zone, the pack's
 * turn-start clause arming the blade, the movement validator letting a Boost-extended drive through
 * cover, and the bulldoze sweep erasing what the clearance predicate reads.
 *
 * The board is staged by sourcing `landing-zone.setup.sh` and running its `stage_landing_zone`
 * against this world, through the real `lvtt` binary. That file is the one definition of the
 * encounter the durable staging script also uses, so the test proves the same board the developer
 * plays on; its constants (`LZ_*`) are read from it the same way. The round driving is
 * `lz_optimal_round`'s five calls, made in-process so each one is checked.
 *
 * Unopposed on purpose (`lz_opening_wave` is not called): hostiles can only make the geometry
 * harder. Everything runs as the GM (host key), as the script did. Dice: the sweep rolls 2d6 per
 * bulldoze that touches a spawned object (the three wrecks); the stream is the script's, verbatim.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { propertiesAtKey } from "@lancer-vtt/domain";
import { CLI_DIR, PROOF_TIMEOUT_MS, ProofWorld, REPO_ROOT, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "lz";
const SETUP_SH = join(CLI_DIR, "maps/landing-zone.setup.sh");
const STAGE_PACK_SH = join(REPO_ROOT, "packs/session-one/scripts/stage-into-world.sh");

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({
    dice: [4, 5, 4, 5, 4, 5, 4, 5, 4, 5, 4, 5, 4, 5, 4, 5, 4, 5, 4, 5],
    // Build packs/session-one and stage both halves (the .lcp and the sidecar) pre-boot.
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

/** The `LZ_*` numbers, read out of `landing-zone.setup.sh` itself. */
async function lzConstants(): Promise<Record<string, number>> {
  const names = ["LZ_MAP_W", "LZ_MAP_H", "LZ_X", "LZ_Y", "LZ_W", "LZ_H", "LZ_RIG_SPEED", "LZ_LANE_N", "LZ_LANE_S", "LZ_STOP_1", "LZ_STOP_2", "LZ_STOP_3"];
  const out = await bash(`source ${q(SETUP_SH)}\n${names.map((n) => `echo "${n}=$${n}"`).join("\n")}`);
  const lz: Record<string, number> = {};
  for (const line of out.trim().split("\n")) {
    const [k, v] = line.split("=");
    lz[k!] = Number(v);
  }
  for (const n of names) expect(Number.isInteger(lz[n]), `${n} read from landing-zone.setup.sh`).toBe(true);
  return lz;
}

/** `stage_landing_zone <enc> <slot>` from the setup file, with `lvtt` as the real binary acting as the GM. */
async function stageLandingZone(slot: string): Promise<void> {
  await bash(`lvtt() { bun ${q(join(CLI_DIR, "src/index.ts"))} "$@"; }\nsource ${q(SETUP_SH)}\nstage_landing_zone ${q(ENC)} ${q(slot)}`, {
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

/** The clearance read (the same rules-layer function the sitrep predicate uses), plus a picture. */
async function clearance(name: string): Promise<any> {
  return expectOk(await enc("render", "--out", join(world.dir, `${name}.png`), "--json")).json!.clearance;
}

async function sitrepStatus(): Promise<any> {
  return expectOk(await enc("sitrep", "status", "--json")).json!;
}

/** `lz_optimal_round`: activate, move 5, Boost, move 5, end turn. */
async function optimalRound(rig: string, lane: { row: number; target: number; speed: number }): Promise<void> {
  const { row, target, speed } = lane;
  expectOk(await enc("activate-unit", rig));
  expectOk(await enc("move", "--combatant", rig, "--to", `${target - speed},${row}`));
  expectOk(await enc("boost", rig));
  expectOk(await enc("move", "--combatant", rig, "--to", `${target},${row}`));
  expectOk(await enc("end-turn", "--combatant", rig));
}

test("landing zone: two rigs driven optimally clear the 34x8 strip in exactly three rounds", async () => {
  const lz = await lzConstants();

  // 1. Stage: a real player slot, then the encounter exactly as the setup file defines it.
  expectOk(await gm("game", "define-slot", "--name", "Pilots", "--slot-id", "pilots"));
  await stageLandingZone("pilots");

  // 2. The board matches the design the three-round arithmetic assumes.
  const setup = await snap();
  expect({ w: setup.gridWidth, h: setup.gridHeight }).toEqual({ w: lz.LZ_MAP_W, h: lz.LZ_MAP_H });

  // The strip carries no impassable and no difficult cells, read off the live terrain layer.
  let solid = 0;
  let difficult = 0;
  for (let y = lz.LZ_Y!; y < lz.LZ_Y! + lz.LZ_H!; y++) {
    for (let x = lz.LZ_X!; x < lz.LZ_X! + lz.LZ_W!; x++) {
      const t = propertiesAtKey(setup.terrain, `${x},${y}`);
      if (t?.blocksMovement) solid++;
      if ((t?.moveCost ?? 1) > 1) difficult++;
    }
  }
  expect({ solid, difficult }).toEqual({ solid: 0, difficult: 0 });

  const cleared = await clearance("landing-zone-setup");
  expect(cleared.total).toBe(lz.LZ_W! * lz.LZ_H!);

  // The premise of "two rounds is impossible": obstructed ground beyond two rounds' reach.
  const reach = lz.LZ_STOP_2! + 3;
  const beyond = cleared.zones.flatMap((z: any) => z.obstructedCells).filter((p: { x: number }) => p.x > reach);
  expect(beyond.length).toBeGreaterThan(0);

  // 3. Drive the optimal line, both rigs, three rounds.
  const stops = [lz.LZ_STOP_1!, lz.LZ_STOP_2!, lz.LZ_STOP_3!];
  for (const [i, target] of stops.entries()) {
    const round = i + 1;
    expectOk(await enc("set-activation", "--side", "pc"));
    await optimalRound("rig-a", { row: lz.LZ_LANE_N!, target, speed: lz.LZ_RIG_SPEED! });
    await optimalRound("rig-b", { row: lz.LZ_LANE_S!, target, speed: lz.LZ_RIG_SPEED! });

    const after = await snap();
    expect({ round, a: after.combatants["rig-a"].pos.x, b: after.combatants["rig-b"].pos.x }).toEqual({ round, a: target, b: target });

    await clearance(`landing-zone-round-${round}`);
    if (round < 3) {
      expect({ round, phase: (await sitrepStatus()).phase }).toEqual({ round, phase: "active" });
      expectOk(await enc("end-round"));
    }
  }

  // 4. The verdict, read off the engine.
  const final = await sitrepStatus();
  expect({ phase: final.phase, winner: final.winner, obstructed: final.clearance.obstructed }).toEqual({
    phase: "decided",
    winner: "pc",
    obstructed: 0,
  });

  // The wrecks were run over on the way through, not routed around.
  const end = await snap();
  const destroyed = ["wreck-1", "wreck-2", "wreck-3"].filter((id) =>
    end.combatants[id].statuses.some((s: { name: string }) => s.name === "Destroyed"),
  );
  expect(destroyed).toEqual(["wreck-1", "wreck-2", "wreck-3"]);
});
