/**
 * Core bonuses over the `lvtt roster set-core-bonus` verb (core-bonuses Phase 1). Ported from
 * `cli/scripts/core-bonus.sh`.
 *
 * The `set_core_bonus` reducer rule enforces two gates from `packages/domain/src/{budgets,licenses}.ts`:
 * the per-LL budget `floor(level/3)`, and the per-manufacturer prerequisite (a Big-Four bonus needs
 * 3 license ranks with that manufacturer; GMS is always available). `--clear` is the inverse.
 *
 * No synthetic content: the gates run against the shipped core_bonuses.json.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const CB_GMS = "cb_overpower_caliber"; // GMS: always available (budget permitting)
const CB_GMS2 = "cb_improved_armament"; // a 2nd GMS bonus, to hit the budget cap
const CB_IPSN = "cb_briareos_frame"; // IPS-N: needs 3 IPS-N license ranks

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

/** The pilot's `coreBonuses`, read from the roster.json the server wrote through to. */
async function heldBonuses(pilotId: string): Promise<string[]> {
  const roster = JSON.parse(await Bun.file(join(world.dir, "roster.json")).text());
  return roster.state.pilots[pilotId].coreBonuses;
}

test("core bonus: GMS free at no rank, LL budget caps a 2nd, IPS-N needs 3 ranks, --clear frees the budget", async () => {
  // A level-3 pilot: budget floor(3/3) = 1, only the seeded GMS license.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Rook", "--name", "Ada Vex", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "3"));

  // GMS is takeable with no earned manufacturer rank.
  expectOk(await gm("roster", "set-core-bonus", "--pilot", pilot, "--bonus", CB_GMS));
  expect(await heldBonuses(pilot)).toEqual([CB_GMS]);

  // Budget: a 2nd bonus at LL3 is rejected, and the held list is unchanged.
  expectRejected(await gm("roster", "set-core-bonus", "--pilot", pilot, "--bonus", CB_GMS2), "over budget 1");
  expect(await heldBonuses(pilot)).toEqual([CB_GMS]);

  // --clear removes the bonus, freeing the budget.
  expectOk(await gm("roster", "set-core-bonus", "--pilot", pilot, "--bonus", CB_GMS, "--clear"));
  expect(await heldBonuses(pilot)).toEqual([]);

  // Prereq: the IPS-N bonus is rejected at 0 IPS-N ranks, with budget free, so only the prereq gate fires.
  expectRejected(await gm("roster", "set-core-bonus", "--pilot", pilot, "--bonus", CB_IPSN), "requires 3 IPS-N license rank");
  expect(await heldBonuses(pilot)).toEqual([]);

  // Earning 3 IPS-N ranks (Nelson is IPS-N) unblocks the same bonus.
  expectOk(await gm("roster", "set-license", "--pilot", pilot, "--license", "nelson", "--rank", "3"));
  expectOk(await gm("roster", "set-core-bonus", "--pilot", pilot, "--bonus", CB_IPSN));

  // The world folder holds exactly the one earned core bonus.
  expect(await heldBonuses(pilot)).toEqual([CB_IPSN]);
});
