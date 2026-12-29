/**
 * `lvtt encounter autoplay --side pc` drives the whole side's activations to end-turn in one call
 * (unit-ai Phase 3.3 acceptance: the activation-pick driver over `@lancer-vtt/ai`'s `autoplaySide`).
 * Ported from `cli/scripts/unit-ai-autoplay-side.sh`.
 *
 * Two armed PC mechs and deliberately no NPC combatant: RAW alternates activations, so a live
 * opposing side would take control back after one PC activation. With nobody on the NPC side,
 * control never leaves `pc`, and one call must activate both `atk1` and `atk2`, play each to
 * end-turn, and report `completed` with two activations.
 *
 * No `LVTT_DICE`, matching the script.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "unit-ai-autoplay-side";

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

test("autoplay --side pc drives both PC activations to end-turn in one call", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // Two armed PC mechs, no opposing side.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker One", "--combatant-id", "atk1"));
  expectOk(await enc("edit-base", "--combatant", "atk1", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("move", "--combatant", "atk1", "--to", "0,0"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker Two", "--combatant-id", "atk2"));
  expectOk(await enc("edit-base", "--combatant", "atk2", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("move", "--combatant", "atk2", "--to", "6,0"));

  // One --side call drives both units. The typed fields are checked before the exit code so a
  // halted or short run reports what it did rather than just "exit 1".
  const result = await enc("autoplay", "--side", "pc", "--json");
  const autoplay = result.json!;
  expect(autoplay.kind).toBe("completed");
  expect(autoplay.activations).toBe(2);
  expect(autoplay.ok).toBe(true);
  expectOk(result);

  // Both units ended their turns; nobody is mid-turn.
  const state = expectOk(await enc("show", "--json")).json!.state;
  expect(state.activation.turn.phase).toBe("idle");
  expect(state.activation.activated).toContain("atk1");
  expect(state.activation.activated).toContain("atk2");
});
