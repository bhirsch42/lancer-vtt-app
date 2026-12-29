/**
 * Black Thumb 1's Quick Dismount over the `lvtt` command surface. RAW (Long Rim, Flesh to Metal):
 * "You treat DISMOUNT as a quick action instead of a full action."
 *
 * Blue Fox's Everest Boosts (a Quick action), leaving one action point, then Dismounts: the room's
 * budget gate prices the carrier's Dismount as Quick, so it fits, and the pilot lands with its
 * Personal Shield. The same turn on an Everest without the talent is refused, because Dismount
 * stays a Full action. No dice are drawn.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "black-thumb-quick-dismount";

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

/** Deploy an Everest for a pilot with (or without) Black Thumb 1 at (0,0), start its turn and Boost. */
async function boostedEverest(withTalent: boolean): Promise<Lvtt> {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  const gm = world.gm;
  const enc: Lvtt = (...args) => gm("encounter", ...args, "--encounter", ENC);
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Blue Fox", "--name", "Blue Fox", "--json")).json!.pilotId as string;
  if (withTalent) expectOk(await gm("roster", "set-talent", "--pilot", pilot, "--talent", "t_black_thumb", "--rank", "1"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Fox Rig", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Fox Rig", "--combatant-id", "fox"));
  expectOk(await enc("place", "--combatant", "fox", "--to", "0,0"));
  expectOk(await enc("activate-unit", "fox"));
  expectOk(await enc("boost", "fox"));
  return enc;
}

async function state(enc: Lvtt): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("with Black Thumb 1, Dismount fits after a Boost and the pilot lands shielded", async () => {
  const enc = await boostedEverest(true);
  expectOk(await enc("dismount", "fox", "--to", "1,0"));
  const s = await state(enc);
  expect(s.combatants["fox:pilot"].kind).toBe("pilot");
  expect((s.combatants["fox:pilot"].statuses as { name: string }[]).map((st) => st.name)).toContain("Personal Shield");
});

test("without the talent, Dismount after a Boost is refused: it is still a Full action", async () => {
  const enc = await boostedEverest(false);
  expectRejected(await enc("dismount", "fox", "--to", "1,0", "--json"), "needs 2 (full (dismount))");
  expect((await state(enc)).combatants).not.toHaveProperty("fox:pilot");
});
