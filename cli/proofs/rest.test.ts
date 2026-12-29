/**
 * `lvtt roster rest --pilot <ref>`: a pilot's one-hour Rest (Core p.82) restores half its max HP,
 * rounded up, through the real server; a pilot at full HP is refused; undo puts the HP back.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({});
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("rest restores half the pilot's HP, refuses a full pilot, and undoes", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Rook", "--name", "Ada", "--json")).json!.pilotId as string;
  const full = expectOk(await gm("roster", "set-pilot-hp", "--pilot", pilot, "--clear", "--json")).json!;
  const max = full.maxHp as number;
  expectRejected(await gm("roster", "rest", "--pilot", pilot), "already at full HP");

  expectOk(await gm("roster", "set-pilot-hp", "--pilot", pilot, "--hp", "0"));
  const rested = expectOk(await gm("roster", "rest", "--pilot", pilot, "--json")).json!;
  expect(rested.currentHp).toBe(Math.ceil(max / 2));
  expect(rested.maxHp).toBe(max);

  expectOk(await gm("roster", "undo", "--pilot", pilot));
  const shown = expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!;
  expect(shown.pilot.currentHp).toBe(0);
});
