/**
 * Map assets over the `lvtt` command surface (`projects/map-assets.md` 2.4/2.5, `decisions/0193`).
 *
 * `add --asset scale-tree --at 5,1` spawns a Size-3, 30-HP tree over x∈[4,6], y∈[0,2], leaving the
 * mud painted under it alone. A Knockback hit (the Stub Cannon: 3 explosive, Knockback 1) damages
 * it but leaves it rooted. Brought to 2 HP with `set-hp`, one more hit destroys it: it leaves the
 * board and `deadfall` covers all nine cells. One `undo` restores the live tree and the mud.
 *
 * Dice: each Stub Cannon attack draws one d20 (10: a hit vs Evasion 5, not a crit); its damage is
 * flat.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "map-assets";
const TREE_CELLS = ["4,0", "5,0", "6,0", "4,1", "5,1", "6,1", "4,2", "5,2", "6,2"];

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 10] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("map assets: add --asset places a rooted scale tree; knockback is vetoed; felling it leaves deadfall; one undo restores tree and terrain", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Axe", "--name", "Axe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Axe-mech", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Axe", "--combatant-id", "atk"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_stub_cannon"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "1,1"));
  expectOk(await enc("terrain", "set", "--cell", "5,1", "--tile", "mud"));

  const added = expectOk(await enc("add", "--asset", "scale-tree", "--at", "5,1", "--combatant-id", "tree"));
  expect(added.stdout).toContain("Tree (object, asset scale-tree) — 30/30 HP");
  const tree = (await state()).combatants.tree;
  expect(tree.pos).toMatchObject({ x: 5, y: 1 });
  expect(tree.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard", rooted: true, remains: "deadfall" });
  expect((await state()).terrain).toEqual({ "5,1": { tile: "mud" } });

  // Knockback 1: 3 explosive − 1 Armor = 2, and the tree stays put.
  const kb = expectOk(await enc("attack", "atk", "tree", "--weapon", "mw_stub_cannon"));
  expect(kb.stdout).toContain("Tree: rooted — can't be moved; forced move not applied.");
  expect((await state()).combatants.tree).toMatchObject({ pos: { x: 5, y: 1 }, current: { hp: 28 } });

  // Fell it.
  expectOk(await enc("set-hp", "--combatant", "tree", "--hp", "2"));
  expectOk(await enc("attack", "atk", "tree", "--weapon", "mw_stub_cannon"));
  const felled = await state();
  expect(felled.combatants.tree.pos).toBeNull();
  expect(felled.combatants.tree.statuses.map((s: { name: string }) => s.name)).toContain("Destroyed");
  for (const key of TREE_CELLS) expect(felled.terrain[key]).toEqual({ tile: "deadfall" });
  expect(expectOk(await enc("terrain", "show")).stdout).toContain("(5,1) Deadfall [deadfall]");

  // One undo: the live tree and the mud.
  expectOk(await enc("undo"));
  const restored = await state();
  expect(restored.combatants.tree).toMatchObject({ pos: { x: 5, y: 1 }, current: { hp: 2 } });
  expect(restored.terrain).toEqual({ "5,1": { tile: "mud" } });
});

test("map assets: a fallen trunk lays its sections along --axis; a hauler wreck takes the RAW wreck profile; an unknown id and bad --sections are usage errors", async () => {
  expectOk(await enc("add", "--asset", "fallen-trunk", "--at", "2,3", "--sections", "4", "--axis", "v", "--combatant-id", "log"));
  const s = await state();
  expect(["log:0", "log:1", "log:2", "log:3"].map((id) => s.combatants[id].pos)).toEqual([3, 4, 5, 6].map((y) => ({ grid: "square", x: 2, y })));

  const hulk = expectOk(await enc("add", "--asset", "hauler-wreck", "--at", "7,7", "--combatant-id", "hulk"));
  expect(hulk.stdout).toContain("Wreck (object, asset hauler-wreck) — 10/10 HP");
  expect((await state()).combatants.hulk.base.objectProfile).toEqual({ cover: "hard", blocksMovement: false, moveCost: 2, remains: "loose-debris" });

  expect((await enc("add", "--asset", "giant-mushroom", "--at", "0,0")).exitCode).toBe(EXIT.usage);
  expect((await enc("add", "--asset", "fallen-trunk", "--at", "0,0", "--sections", "9")).exitCode).toBe(EXIT.usage);
  expect((await enc("add", "--asset", "scale-tree", "--at", "0,0", "--sections", "3")).exitCode).toBe(EXIT.usage);
  expect((await enc("add", "--asset", "scale-tree")).exitCode).toBe(EXIT.usage);
});
