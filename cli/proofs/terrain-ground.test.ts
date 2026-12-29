/**
 * MAP GROUND over the `lvtt` command surface (`projects/terrain-tile-art.md` 6.1, ruling 8). The
 * encounter's ground is the surface the board paints under every untiled cell; it is art only.
 *
 * Proves, against a real server:
 *  1. An encounter with no ground set reads as forest floor.
 *  2. `ground set <id>` sets it as one undoable command, and `undo` restores the prior ground.
 *  3. `ground clear` goes back to forest floor.
 *  4. An unknown ground, or a malformed call, is a usage error that changes nothing.
 *  5. `terrain generate --config` with a `ground` and a `tiles` map (6.2) paints the mapped tiles
 *     and sets the ground in the same undo step.
 *
 * Everything runs as the GM (host key).
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "ground";
const USAGE = 2;

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function ground(): Promise<unknown> {
  return expectOk(await enc("show", "--json")).json!.state.ground;
}

test("ground: default forest floor, set and undo, clear, bad input changes nothing", async () => {
  expect(await ground()).toBeUndefined();

  expect(expectOk(await enc("ground", "set", "dust")).stdout).toContain("ground → dust");
  expect(await ground()).toBe("dust");
  expectOk(await enc("ground", "set", "deck"));
  expect(await ground()).toBe("deck");

  // One command, one undo: back to the previous ground, not to the default.
  expectOk(await enc("undo"));
  expect(await ground()).toBe("dust");

  expect(expectOk(await enc("ground", "clear")).stdout).toContain("ground → forest-floor");
  expect(await ground()).toBeUndefined();

  expectOk(await enc("ground", "set", "deck"));
  expectExit(await enc("ground", "set", "lava"), USAGE);
  expectExit(await enc("ground", "set"), USAGE);
  expectExit(await enc("ground", "paint", "dust"), USAGE);
  expect(await ground()).toBe("deck");
});

test("terrain generate --config: the mapped tiles and the ground land in one undo step", async () => {
  const config = join(world.dir, "ship.mapgen.json");
  writeFileSync(config, JSON.stringify({ width: 16, height: 12, seed: "ship", ground: "deck", tiles: { solid: "bulkhead", hard: "cargo-stacks", soft: "crates" } }));
  const res = expectOk(await enc("terrain", "generate", "--config", config, "--json")).json!;
  expect(res.state.ground).toBe("deck");
  const tiles = new Set(Object.values(res.state.terrain as Record<string, { tile: string }>).map((c) => c.tile));
  expect(tiles.has("cargo-stacks") || tiles.has("crates")).toBe(true);
  expect(tiles.has("boulders") || tiles.has("scrub") || tiles.has("rock-outcrop")).toBe(false);

  expectOk(await enc("undo"));
  expect(await ground()).toBeUndefined();
  expect(Object.keys(expectOk(await enc("show", "--json")).json!.state.terrain)).toEqual([]);
});
