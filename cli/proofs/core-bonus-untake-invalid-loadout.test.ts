/**
 * CORE BONUS UNTAKE → PERSISTED-INVALID LOADOUT over the `lvtt roster` command surface
 * (`projects/core-bonus-untake-invalid-loadout.md`, developer ruling 2026-08-03, allow-and-flag).
 * Ported from `cli/scripts/core-bonus-untake-invalid-loadout.sh`.
 *
 * Untaking a core bonus that a mount's legality depended on is never rejected: `set_core_bonus`
 * stays non-mutating and non-rejecting (`decisions/0107`). The resulting invalid loadout is flagged
 * on every roster surface, the CLI included (`loadoutViolations`, `roster-view.ts`).
 *
 * A Balor (native mounts Main/Heavy) pilot takes Improved Armament, which composes a Flex bonus
 * mount at the tail. A Superheavy in the Heavy mount is legal because the empty Flex mount braces
 * it. Untaking the bonus removes the brace: `roster show` flags `⚠ INVALID (superheavy)` and the
 * weapon stays equipped. Retaking it clears the flag.
 *
 * The retrofit repro (`cb_mount_retrofitting`) is pinned in `packages/domain/src/reducer.test.ts`;
 * `mount-retrofit.test.ts` drives the `roster retrofit-mount` verb itself.
 *
 * Everything runs as the GM (host key), as the script did. No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const BALOR = "mf_balor"; // HORUS, license "balor": native mounts [Main(0), Heavy(1)]
const CB_IMPROVED_ARMAMENT = "cb_improved_armament"; // GMS: add_mount Flex, <3-native-mount cap
const W_MAIN = "mw_assault_rifle"; // GMS, Main: fills mount 0
const W_SUPER = "mw_cyclone_pulse_rifle"; // GMS, Superheavy: fits the Heavy mount (1) only

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("untaking Improved Armament flags the braced Superheavy without unequipping it, and retaking clears the flag", async () => {
  // 1. A level-3 pilot on a Balor, balor@2, Improved Armament taken.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Rook", "--name", "Ada Vex", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "3")); // budget floor(3/3) = 1
  expectOk(await gm("roster", "set-license", "--pilot", pilot, "--license", "balor", "--rank", "2"));
  expectOk(await gm("roster", "set-core-bonus", "--pilot", pilot, "--bonus", CB_IMPROVED_ARMAMENT));
  const created = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Workhorse", "--json")).json!;
  const mech = created.mechId as string;
  const loadout = created.loadoutId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", BALOR));

  const showText = async () => expectOk(await gm("roster", "show", "--pilot", pilot)).stdout;
  const showMech = async () => expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot.mechs[0];
  const violationKinds = async () => ((await showMech()).violations ?? []).map((v: { kind: string }) => v.kind);

  // 2. Fill Main(0), equip the Superheavy in Heavy(1): legal, the empty Flex bonus mount braces it.
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech, "--loadout", loadout, "--mount", "0", "--slot", "0", "--weapon", W_MAIN));
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech, "--loadout", loadout, "--mount", "1", "--slot", "0", "--weapon", W_SUPER));
  expect(await showText()).not.toContain("INVALID");
  expect(await violationKinds()).toEqual([]);

  // 3. Untake Improved Armament: accepted (exit 0), never rejected.
  expectOk(await gm("roster", "set-core-bonus", "--pilot", pilot, "--bonus", CB_IMPROVED_ARMAMENT, "--clear"));

  // 4. The brace vanished with the Flex bonus mount: flagged, not rejected, never auto-unequipped.
  // The render is part of the claim ("flagged on every roster surface, CLI included").
  expect(await showText()).toContain("⚠ INVALID (superheavy)");
  expect(await violationKinds()).toEqual(["superheavy"]);
  const afterUntake = await showMech();
  expect(afterUntake.mounts[1].slots[0].weaponId).toBe(W_SUPER);
  expect(afterUntake.mounts[0].slots[0].weaponId).toBe(W_MAIN);

  // 5. Retake Improved Armament: the brace reappears and the flag clears.
  expectOk(await gm("roster", "set-core-bonus", "--pilot", pilot, "--bonus", CB_IMPROVED_ARMAMENT));
  expect(await showText()).not.toContain("INVALID");
  expect(await violationKinds()).toEqual([]);
});
