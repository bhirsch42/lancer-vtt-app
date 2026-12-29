/**
 * Spaceborn 1's EVA action over the `lvtt` command surface. RAW (Long Rim, Home in the Void): "As a
 * quick action, you can shunt power into this component to fly 3 spaces and take Heat equal to
 * your mech's Size + 1".
 *
 * An Everest for a pilot with Spaceborn 1 activates `ms_spaceborn_1` on its turn: it spends one
 * action point, takes 2 Heat (Size 1 + 1), flies, and then moves 7 spaces (Speed 4 + 3) in one
 * movement, after which Flying is gone. No dice are drawn.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "spaceborn-eva";

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

test("the Spaceborn EVA action flies the mech 3 extra spaces for one action point and Size + 1 Heat", async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  const gm = world.gm;
  const enc: Lvtt = (...args) => gm("encounter", ...args, "--encounter", ENC);
  const state = async (): Promise<JsonRecord> => expectOk(await enc("show", "--json")).json!.state;
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Void", "--name", "Void", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-talent", "--pilot", pilot, "--talent", "t_spaceborn", "--rank", "1"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Void Rig", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Void Rig", "--combatant-id", "void"));
  expectOk(await enc("place", "--combatant", "void", "--to", "0,0"));
  expectOk(await enc("activate-unit", "void"));

  expectOk(await enc("activate", "void", "ms_spaceborn_1"));
  const after = await state();
  expect(after.combatants.void.current.heat).toBe(2);
  expect((after.combatants.void.statuses as { name: string }[]).map((s) => s.name)).toContain("Flying");
  expect(after.activation.turn.budget).toMatchObject({ actions: 1, move: 7 });

  expectOk(await enc("move", "--combatant", "void", "--to", "7,0"));
  const moved = await state();
  expect(moved.combatants.void.pos).toMatchObject({ x: 7, y: 0 });
  expect((moved.combatants.void.statuses as { name: string }[]).map((s) => s.name)).not.toContain("Flying");
});
