/**
 * PLAYER CREDENTIAL over the `lvtt` command surface (`projects/lvtt-player-credential.md`, D1-D5,
 * D8). Ported from `cli/scripts/player-credential.sh`.
 *
 * `--as <slotId>` reaches a real, server-verified player socket, not a CLI-side pretend identity,
 * so the server's gates apply as they would to a player at the table: the ownership gate lets
 * alice act on a unit she controls and denies (category "permission") the identical verb on one
 * she doesn't, and the GM-only gate on `lvtt game` refuses her before any command is built.
 *
 * Alice's calls carry the host key in the env AND `--as alice` on the command line, as the script
 * did: the flag must win over `LVTT_HOST_KEY`. Were `--as` to fall through to the host key, step 3
 * would resolve instead of reject, so the rejection is the load-bearing assertion and comes
 * before the positive case.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "player-credential";

let world: ProofWorld;
let gm: Lvtt;
/** alice's `--as` flag over the GM's host-key env (the script's exact credential mix). */
let alice: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ playerSlots: ["alice"] });
  gm = world.gm;
  alice = (...args) => world.gm(...args, "--as", "alice");
});

afterEach(async () => {
  await world.down();
});

/** A level-0 Everest fielded as `combatantId`, GM-owned. */
async function fieldEverest(callsign: string, name: string, combatantId: string): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign}mech`, "--json")).json!;
  expectOk(
    await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"),
  );
  expectOk(
    await gm("encounter", "add", "--pilot", pilot.pilotId, "--mech", "0", "--name", callsign, "--combatant-id", combatantId, "--encounter", ENC),
  );
}

async function snap(): Promise<Record<string, any>> {
  return expectOk(await gm("encounter", "show", "--encounter", ENC, "--json")).json!.state;
}

async function slots(): Promise<unknown[]> {
  return expectOk(await gm("game", "ls", "--json")).json!.slots;
}

test("--as alice is a real player socket: ownership gate denies/allows by unit, GM-only gate refuses game commands", async () => {
  // 1. Two GM-owned pilot mechs: "mine" (destined for alice) and "theirs" (stays the GM's).
  await fieldEverest("Mine", "Will Be Alice's", "mine");
  await fieldEverest("Theirs", "Stays GM's", "theirs");
  const start = await snap();
  expect(start.combatants.mine.controllerSlotId ?? null).toBeNull();
  expect(start.combatants.theirs.controllerSlotId ?? null).toBeNull();

  // 2. The GM hands "mine" to alice on the PC side; "theirs" is untouched.
  expectOk(await gm("encounter", "set-controller", "mine", "--slot", "alice", "--side", "pc", "--encounter", ENC));
  const handed = await snap();
  expect(handed.combatants.mine.controllerSlotId).toBe("alice");
  expect(handed.combatants.mine.base.allegiance).toBe("pc");
  expect(handed.combatants.theirs.controllerSlotId ?? null).toBeNull();
  const theirsHp0: number = handed.combatants.theirs.current.hp;
  const mineHp0: number = handed.combatants.mine.current.hp;

  // 3. As alice, set-hp on the GM's unit: rejected by the ownership gate, hp unchanged.
  const rejHp = theirsHp0 === 1 ? 2 : 1;
  const rej = await alice("encounter", "set-hp", "--combatant", "theirs", "--hp", String(rejHp), "--encounter", ENC, "--json");
  expect(rej.exitCode, `${rej.stdout}\n${rej.stderr}`).toBe(EXIT.failed);
  expect(rej.json!.ok).toBe(false);
  expect(rej.json!.rejected).toBe(true);
  expect(rej.json!.category).toBe("permission");
  expect(rej.json!.reason).toBeString();
  expect(rej.json!.reason).not.toBe("");
  expect(rej.json!.state.combatants.theirs.current.hp).toBe(theirsHp0);

  // 4. The identical verb on her own unit resolves, and the authoritative hp moves.
  const newMineHp = mineHp0 === 1 ? 2 : 1;
  expect(newMineHp).not.toBe(mineHp0);
  const ok = expectOk(
    await alice("encounter", "set-hp", "--combatant", "mine", "--hp", String(newMineHp), "--encounter", ENC, "--json"),
  ).json!;
  expect(ok.ok).toBe(true);
  expect(ok.rejected ?? false).toBe(false);
  expect(ok.state.combatants.mine.current.hp).toBe(newMineHp);

  // A fresh GM read: "theirs" is still untouched after both of alice's calls.
  const after = await snap();
  expect(after.combatants.theirs.current.hp).toBe(theirsHp0);
  expect(after.combatants.mine.current.hp).toBe(newMineHp);

  // 5. `lvtt game` is GM-only: refused naming alice's resolved role, the slot list unchanged.
  const before = await slots();
  const refused = await alice("game", "define-slot", "--name", "Should Never Exist");
  const output = `${refused.stdout}\n${refused.stderr}`;
  expect(refused.exitCode, output).toBe(EXIT.transport);
  expect(output).toContain('authenticated as "player", not gm');
  expect(output.toLowerCase()).toContain("game commands are gm-only");
  const afterSlots = await slots();
  expect(afterSlots.length).toBe(before.length);
  expect(afterSlots).toEqual(before);
});
