/**
 * TERRAIN REGIONS over the `lvtt` command surface (`projects/terrain-mechanics-overlay.md` 2.4).
 * `terrain regions` lists the pieces the board's terrain mechanics overlay draws, from the same
 * domain function.
 *
 * Proves, against a real server:
 *  1. Thick brush between mud and dead growth lists as three pieces by set, each labelled with its
 *     whole property set, and `--json` equals `terrainMechanicsRegions` on the served state.
 *  2. `--by property` lists one layer per property: the brush sits in both the difficult and the
 *     soft-cover layer.
 *  3. A bad `--by` is a usage error.
 *
 * Everything runs as the GM (host key). No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { gridExtent, terrainMechanicsRegions } from "@lancer-vtt/domain";
import { terrainRegionRecord } from "../src/encounter-terrain-verbs";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "regions";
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

test("terrain regions: lists the overlay's pieces by set and by property", async () => {
  for (const [x, t] of [[0, "mud"], [1, "mud"], [2, "thick-brush"], [3, "thick-brush"], [4, "dead-growth"]] as const) {
    expectOk(await enc("terrain", "set", "--cell", `${x},0`, "--tile", t));
  }

  // 1. By set (the default).
  const text = expectOk(await enc("terrain", "regions")).stdout;
  expect(text).toContain("terrain regions (by set): 3");
  expect(text).toMatch(/^ {2}DIFFICULT · SOFT COVER +2 cells +\(2,0\)\.\.\(3,0\) +label \(2,0\)$/m);
  expect(text).toMatch(/^ {2}DIFFICULT +2 cells +\(0,0\)\.\.\(1,0\) +label \(0,0\)$/m);
  expect(text).toMatch(/^ {2}SOFT COVER +1 cell +\(4,0\)\.\.\(4,0\) +label \(4,0\)$/m);

  const json = expectOk(await enc("terrain", "regions", "--json")).json!;
  const state = expectOk(await enc("show", "--json")).json!.state;
  expect(json.by).toBe("set");
  expect(json.regions).toEqual(terrainMechanicsRegions(state.terrain, gridExtent(state), { by: "set" }).map(terrainRegionRecord));

  // 2. By property: the brush is in both layers.
  const layers = expectOk(await enc("terrain", "regions", "--by", "property", "--json")).json!;
  const byKey = Object.fromEntries((layers.regions as { key: string; cells: string[] }[]).map((r) => [r.key, r.cells]));
  expect(byKey).toEqual({ difficult: ["0,0", "1,0", "2,0", "3,0"], "soft-cover": ["2,0", "3,0", "4,0"] });

  // 3. A bad basis.
  expectExit(await enc("terrain", "regions", "--by", "tile"), USAGE);
});
