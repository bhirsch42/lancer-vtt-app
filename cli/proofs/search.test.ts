/**
 * SEARCH over the `lvtt` command surface (opposed-check-primitive Phase 2, `decisions/0053`): the
 * RAW opposed-contest stealth counter, built on `resolveContest`. Ported from
 * `cli/scripts/search.sh`.
 *
 *  - A searcher WIN (or tie; RAW: the initiator wins ties) clears the target's Hidden status.
 *  - A LOSS leaves the target Hidden (the contest is still drawn and recorded).
 *  - A target out of the searcher's Sensors is hard-rejected before any dice (`checkTechRange`).
 *  - A blocked sightline is hard-rejected before any dice (`checkSearchLoS`, the same
 *    `terrainVisibility` geometry Hide's cover check reuses).
 *  - Searching a non-Hidden target is a legal no-op: the contest resolves and reveals nothing.
 *
 * Both mechs are stock Everests from a fresh pilot (HASE all zero, Sensors 10), so the contest is
 * a bare 1d20 vs 1d20 and the dice alone decide it. Each resolving search draws exactly two d20s
 * (searcher then target); the rejected calls draw nothing, so the stream is WIN (15 vs 5), LOSS
 * (3 vs 15), TIE (11 vs 11) for the no-op. Every call runs as the GM, as the bash harness did.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "search";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 5, 3, 15, 11, 11] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function targetHidden(): Promise<boolean> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return (state.combatants.target.statuses ?? []).some((s: { name: string }) => s.name === "Hidden");
}

test("search: a win reveals, a loss does not, Sensors and LoS reject before dice, a non-Hidden target is a no-op", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ghost", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // Distance 3, within Sensors 10, clear line of sight.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Searcher", "--combatant-id", "searcher"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Target", "--combatant-id", "target"));
  expectOk(await enc("place", "--combatant", "searcher", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "target", "--to", "3,0"));

  expectOk(await enc("status", "add", "--combatant", "target", "--status", "Hidden"));
  expect(await targetHidden()).toBe(true);

  // WIN: 15 vs 5 reveals the target.
  const win = expectOk(await enc("search", "searcher", "target", "--json"));
  expect(win.json!.won).toBe(true);
  expect(win.json!.revealed).toBe(true);
  expect(await targetHidden()).toBe(false);

  // LOSS: 3 vs 15 leaves the re-Hidden target Hidden.
  expectOk(await enc("status", "add", "--combatant", "target", "--status", "Hidden"));
  expect(await targetHidden()).toBe(true);
  const loss = expectOk(await enc("search", "searcher", "target", "--json"));
  expect(loss.json!.won).toBe(false);
  expect(loss.json!.revealed).toBe(false);
  expect(await targetHidden()).toBe(true);

  // Out of Sensors (distance 15 > 10): rejected, no dice drawn, still Hidden.
  expectOk(await enc("place", "--combatant", "target", "--to", "15,0"));
  const far = await enc("search", "searcher", "target");
  expectRejected(far, "outside searcher's Sensors range");
  expect(await targetHidden()).toBe(true);

  // Back in range, sightline blocked at 1,0: rejected, no dice drawn, still Hidden.
  expectOk(await enc("place", "--combatant", "target", "--to", "3,0"));
  expectOk(await enc("terrain", "set", "--cell", "1,0", "--blocks-sight"));
  const blind = await enc("search", "searcher", "target");
  expectRejected(blind, "no line of sight");
  expect(await targetHidden()).toBe(true);

  // Clear the blocker, un-Hide, then search: 11 vs 11 (searcher wins the tie) reveals nothing.
  expectOk(await enc("terrain", "clear", "--cell", "1,0"));
  expectOk(await enc("status", "remove", "--combatant", "target", "--status", "Hidden"));
  expect(await targetHidden()).toBe(false);
  // A win here also shows the rejected calls drew no dice: the tie pair is next in the stream.
  const noop = expectOk(await enc("search", "searcher", "target", "--json"));
  expect(noop.json!.won).toBe(true);
  expect(noop.json!.revealed).toBe(false);
  expect(await targetHidden()).toBe(false);
});
