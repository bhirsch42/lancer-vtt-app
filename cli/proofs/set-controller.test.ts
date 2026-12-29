/**
 * SET-CONTROLLER, GM side (`unit-control-assignment` Phases 1.4-1.6 and C1). Ported from
 * `cli/scripts/set-controller.sh`.
 *
 * `lvtt encounter set-controller <combatant> --slot <id> | --gm [--side pc|npc]` moves control and
 * side together, grants and revokes co-drivers (`--add-controller` / `--remove-controller`), and
 * rejects every ambiguous invocation client-side before it reaches the wire: `--slot` onto an npc
 * unit with no `--side`, `--slot` with `--gm`, neither, and reassigning a crewed unit without
 * `--keep-controllers` / `--clear-controllers`. Every change is witnessed on a fresh
 * `encounter show --json` read, and every rejection is followed by a read showing state unchanged.
 *
 * GM-side only, as the script was: that a co-driver may actually command the unit is proven over
 * real ws in `backend/src/ownershipGate.integration.test.ts`.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "set-controller";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ playerSlots: ["alice", "bob"], worldName: "Set-Controller Proof World" });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

type Control = { controller: string | null; side: string; co: string[] };

async function control(): Promise<Control> {
  const ally = expectOk(await gm("encounter", "show", "--json", "--encounter", ENC)).json!.state.combatants.ally;
  return { controller: ally.controllerSlotId, side: ally.base.allegiance, co: ally.coControllerSlotIds };
}

const setController = (...args: string[]) => gm("encounter", "set-controller", "ally", ...args, "--encounter", ENC);

/** A client-side usage rejection: nonzero, the documented usage exit, naming the fix. */
function expectUsageRejection(r: Awaited<ReturnType<Lvtt>>, reason: string): void {
  expect(r.exitCode).not.toBe(EXIT.ok);
  expectExit(r, EXIT.usage);
  expect(`${r.stdout}\n${r.stderr}`.toLowerCase()).toContain(reason.toLowerCase());
}

test("set-controller moves control+side, manages co-drivers, and rejects ambiguous invocations client-side", async () => {
  // A GM-owned mech: owner omitted at create-pilot ⇒ controllerSlotId null.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ally", "--name", "Neutral Ally", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Wanderer", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("encounter", "add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Ally", "--combatant-id", "ally", "--encounter", ENC));

  expect((await control()).controller).toBeNull();

  // 1. --slot alice.
  expectOk(await setController("--slot", "alice"));
  expect((await control()).controller).toBe("alice");

  // 2. --gm hands it back.
  expectOk(await setController("--gm"));
  expect((await control()).controller).toBeNull();

  // 3. Control AND side in one command.
  expectOk(await setController("--slot", "bob", "--side", "pc"));
  expect(await control()).toMatchObject({ controller: "bob", side: "pc" });

  // 4. Stage GM-owned + hostile for the guard.
  expectOk(await setController("--gm", "--side", "npc"));
  expect(await control()).toMatchObject({ controller: null, side: "npc" });

  // 5. Guard: --slot onto an npc unit with no --side names `--side pc` as the fix; state unchanged.
  expectUsageRejection(await setController("--slot", "alice"), "--side pc");
  expect(await control()).toMatchObject({ controller: null, side: "npc" });

  // 6. An explicit --side, even npc, is never blocked.
  expectOk(await setController("--slot", "alice", "--side", "npc"));
  expect(await control()).toMatchObject({ controller: "alice", side: "npc" });

  // 7. The guard never applies to --gm; allegiance untouched.
  expectOk(await setController("--gm"));
  expect(await control()).toMatchObject({ controller: null, side: "npc" });

  // 8. The guard's suggested fix lands.
  expectOk(await setController("--slot", "alice", "--side", "pc"));
  expect(await control()).toMatchObject({ controller: "alice", side: "pc" });

  // 9. --slot and --gm together: rejected client-side, state unchanged.
  expectUsageRejection(await setController("--slot", "bob", "--gm"), "exactly one of --slot");
  expect(await control()).toMatchObject({ controller: "alice", side: "pc" });

  // 10. Neither --slot nor --gm: rejected client-side, state unchanged.
  expectUsageRejection(await setController(), "exactly one of --slot");
  expect(await control()).toMatchObject({ controller: "alice", side: "pc" });

  // 11. --add-controller grants a co-driver alongside the owner.
  expectOk(await setController("--slot", "alice", "--side", "pc", "--add-controller", "bob"));
  expect(await control()).toMatchObject({ controller: "alice", co: ["bob"] });

  // 12. Repeatable, and the owner is normalized out of its own co-list.
  expectOk(await setController("--slot", "alice", "--add-controller", "carol", "--add-controller", "alice"));
  expect((await control()).co).toEqual(["bob", "carol"]);

  // 13. --remove-controller revokes one co-driver.
  expectOk(await setController("--slot", "alice", "--remove-controller", "bob"));
  expect((await control()).co).toEqual(["carol"]);

  // 14. Reassigning a crewed unit needs an explicit keep/clear; state unchanged.
  expectUsageRejection(await setController("--slot", "bob"), "keep-controllers");
  expect(await control()).toMatchObject({ controller: "alice", co: ["carol"] });

  // 15. --keep-controllers: the unit changes hands, the crew stays.
  expectOk(await setController("--slot", "bob", "--keep-controllers"));
  expect(await control()).toMatchObject({ controller: "bob", co: ["carol"] });

  // 16. --clear-controllers drops the crew in the same command.
  expectOk(await setController("--slot", "alice", "--clear-controllers"));
  expect(await control()).toMatchObject({ controller: "alice", co: [] });

  // 17. The allied-NPC shape (decisions/0154): GM owns it of record, two players drive it.
  expectOk(await setController("--gm", "--add-controller", "alice", "--add-controller", "bob"));
  expect(await control()).toMatchObject({ controller: null, co: ["alice", "bob"] });
});
