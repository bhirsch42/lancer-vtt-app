/**
 * MOUNT RETROFITTING over the `lvtt roster` command surface (`cb_mount_retrofitting`, GMS core
 * bonus: "Replace one mount with a Main/Aux mount"; `decisions/0107` D3).
 *
 * `roster retrofit-mount` sends the forward `retrofit_mount` over the wire. Its inverse
 * `un_retrofit_mount` is inverse-only (refused at ws intake, `inverseOnly.ts`), so it has no verb;
 * undo is the reversal. The reducer-level edge cases (weapon drop, bonus-mount index, untake
 * toggle, the lossless undo round-trip) are pinned in `packages/domain/src/reducer.test.ts`; this
 * file proves the verb drives the gate and the Flex reshape end to end against a real server.
 * The CLI undo round trip itself is `roster-undo.test.ts`.
 *
 * Scenario: an Everest (native mounts [Main, Flex, Heavy]) with two Auxiliary weapons in its
 * Flex mount (1). Retrofitting it keeps both (Main/Aux's slot 0 still takes an Aux) and presents
 * the mount as Main/Aux; a second retrofit is refused.
 *
 * Everything runs as the GM (host key). No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const EVEREST = "mf_standard_pattern_i_everest"; // native mounts [Main(0), Flex(1), Heavy(2)]
const CB_MOUNT_RETROFITTING = "cb_mount_retrofitting"; // GMS: license-exempt, level 3 buys one bonus
const W_AUX = "mw_missile_rack"; // GMS, Auxiliary

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("retrofit-mount is gated on the bonus, turns a two-Aux Flex mount into Main/Aux over the wire, and refuses a second retrofit", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Wrench", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "3"));
  const created = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Patchwork", "--json")).json!;
  const mech = created.mechId as string;
  const loadout = created.loadoutId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", EVEREST));
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech, "--loadout", loadout, "--mount", "1", "--slot", "0", "--weapon", W_AUX));
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech, "--loadout", loadout, "--mount", "1", "--slot", "1", "--weapon", W_AUX));

  const retrofit = (mount: string) =>
    gm("roster", "retrofit-mount", "--pilot", pilot, "--mech", mech, "--loadout", loadout, "--mount", mount, "--json");
  const flexMount = async () => expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.mechs[0].mounts[1];
  const weaponIds = (mount: { slots: Array<{ weaponId: string | null }> }) => mount.slots.map((s) => s.weaponId);

  const before = await flexMount();
  expect(before.type).toBe("Flex");
  expect(weaponIds(before)).toEqual([W_AUX, W_AUX]);

  // 1. Without the bonus the reducer's gate refuses it, and nothing changes.
  expectRejected(await retrofit("1"), CB_MOUNT_RETROFITTING);
  expect(await flexMount()).toEqual(before);

  // 2. Take the bonus and retrofit: presented as Main/Aux, both Aux weapons kept.
  expectOk(await gm("roster", "set-core-bonus", "--pilot", pilot, "--bonus", CB_MOUNT_RETROFITTING));
  expect(expectOk(await retrofit("1")).json!.undoState).toBeDefined();
  const after = await flexMount();
  expect(after.type).toBe("Main/Aux");
  expect(after.slots.map((s: { size: string }) => s.size)).toEqual(["Main", "Auxiliary"]);
  expect(weaponIds(after)).toEqual([W_AUX, W_AUX]);

  // 3. RAW allows one retrofit per mech: a second one (another native mount) is refused.
  expectRejected(await retrofit("0"), "already has a retrofit");
  const mounts = expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.mechs[0].mounts;
  expect(mounts.map((m: { type: string }) => m.type)).toEqual(["Main", "Main/Aux", "Heavy"]);
});
