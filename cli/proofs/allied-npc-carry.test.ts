/**
 * Allied-NPC carry (`between-encounter-flow` Phase 3, `decisions/0196`): a keyed NPC like ROCKET
 * keeps its wear between encounters through the roster's `npcWear` ledger.
 *
 *   1. the GM seeds `rocket` at 12 HP (`roster npc-wear set`), and it survives a server restart;
 *   2. an Assault deployed `--persistent rocket` arrives at 12/15;
 *   3. damaged to 7 and committed, the ledger reads 7, and a second encounter spawns it at 7;
 *   4. one `roster undo --commit` reverts the commit's NPC write with the rest of the batch;
 *   5. `npc-wear clear` makes it spawn pristine; a `--destroyed` key refuses to spawn.
 *
 * The Assault stands in for the terraforming rig, which the fixture NPC pack does not carry.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({});
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-npc-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

/** Deploy a tier-1 Assault keyed `rocket` into `encounter` as `id`; return its HP and key. */
async function deployRocket(id: string, encounter: string) {
  const added = expectOk(
    await gm("encounter", "add", "--npc", "assault", "--tier", "1", "--persistent", "rocket", "--packs", packs, "--combatant-id", id, "--encounter", encounter, "--json"),
  ).json!;
  return { hp: added.added.current.hp as number, maxHp: added.added.base.maxHp as number, key: added.added.persistentNpcKey as string };
}

const ledger = async () => expectOk(await gm("roster", "npc-wear", "list", "--json")).json!.npcWear;

test("a keyed NPC carries its HP across encounters, commits in the batch, and clears to pristine", async () => {
  // 1. Seed, and the ledger survives a restart (roster migrate carries it).
  expectOk(await gm("roster", "npc-wear", "set", "rocket", "--hp", "12"));
  await world.restart();
  expect(await ledger()).toEqual({ rocket: { hp: 12 } });

  // 2. Deployed keyed, it arrives at the carried HP.
  const a = await deployRocket("r1", "fight-a");
  expect(a).toEqual({ hp: 12, maxHp: 15, key: "rocket" });

  // 3. Damage and commit: the ledger takes the fight's HP, and the next encounter spawns there.
  expectOk(await gm("encounter", "set-hp", "--combatant", "r1", "--hp", "7", "--encounter", "fight-a"));
  const commit = expectOk(await gm("encounter", "commit", "--encounter", "fight-a", "--json")).json!;
  expect(commit.npcs).toEqual([{ combatant: "r1", key: "rocket", wear: { hp: 7 } }]);
  expect(await ledger()).toEqual({ rocket: { hp: 7 } });
  expect((await deployRocket("r2", "fight-b")).hp).toBe(7);

  // 4. One undo reverts the whole commit batch, the NPC write included.
  expectOk(await gm("roster", "undo", "--commit", "fight-a"));
  expect(await ledger()).toEqual({ rocket: { hp: 12 } });

  // 5. Cleared, it spawns pristine; its own undo puts the wear back.
  expectOk(await gm("roster", "npc-wear", "clear", "rocket"));
  expect(await ledger()).toEqual({});
  expect((await deployRocket("r3", "fight-c")).hp).toBe(15);
  expectOk(await gm("roster", "undo", "--npc-wear", "rocket"));
  expect(await ledger()).toEqual({ rocket: { hp: 12 } });
});

test("a key marked destroyed refuses to spawn", async () => {
  expectOk(await gm("roster", "npc-wear", "set", "rocket", "--destroyed"));
  expectRejected(
    await gm("encounter", "add", "--npc", "assault", "--tier", "1", "--persistent", "rocket", "--packs", packs, "--combatant-id", "r1", "--encounter", "fight-a"),
    '"rocket" is destroyed',
  );
  // The control: the same deploy with no key spawns.
  expectOk(await gm("encounter", "add", "--npc", "assault", "--tier", "1", "--packs", packs, "--combatant-id", "r1", "--encounter", "fight-a"));
  // A commit with nothing to write back (an unkeyed NPC only) still records that it ran.
  const commit = expectOk(await gm("encounter", "commit", "--encounter", "fight-a", "--json")).json!;
  expect(commit).toMatchObject({ committed: [], npcs: [], skipped: [] });
});
