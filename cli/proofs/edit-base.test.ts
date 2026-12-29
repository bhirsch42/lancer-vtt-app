/**
 * The GM's mid-fight edit of a combatant's frozen base (the mutable combatant base,
 * `decisions/0003-mutable-combatant-base.md`), with the optional write-back to the source mech.
 * Ported from `cli/scripts/edit-base.sh`.
 *
 *   deploy mech → edit-base --weapon (combat-only) → the COMBATANT gains the weapon, the SOURCE
 *                 mech is unchanged (the intended divergence)
 *               → edit-base --weapon --persist-to-base → BOTH change
 *
 * `encounter edit-base` issues `edit_combatant_base` to the encounter room; `--persist-to-base`
 * also equips the weapon on the source mech in the server roster. The byte-exact replay and
 * restore assertions live in the domain and backend suites; this proves the CLI consequences.
 *
 * The script had no explicit checks (every call only had to succeed under `set -e`, and it
 * printed the loadouts for a human to read). The port asserts what those printouts claimed.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "edit-base";
/** A Main-size weapon that fits the Everest's empty Main mount. */
const RIFLE = "mw_assault_rifle";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({});
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The weapon ids on combatant `atk`'s base, read from room state. */
async function combatantWeapons(): Promise<string[]> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return state.combatants.atk.base.weapons.map((w: { id: string }) => w.id);
}

/** The weapon ids equipped anywhere on the source mech, read from the roster. */
async function sourceMechWeapons(pilotId: string): Promise<string[]> {
  const pilot = expectOk(await gm("roster", "show", "--pilot", pilotId, "--json")).json!.pilot;
  expect(pilot.mechs).toHaveLength(1);
  return pilot.mechs[0].mounts.flatMap((m: { slots: { weaponId: string | null }[] }) =>
    m.slots.map((s) => s.weaponId).filter((id): id is string => id !== null),
  );
}

test("edit-base: combat-only edits diverge from the source mech; --persist-to-base writes back to both", async () => {
  // A roster Everest with an empty Main mount: the spawn and write-back source.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy it: neither side carries the rifle yet.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Atk", "--combatant-id", "atk"));
  expect(await combatantWeapons()).not.toContain(RIFLE);
  expect(await sourceMechWeapons(pilot.pilotId)).toEqual([]);

  // 2. Combat-only: the combatant gains the rifle, the source mech stays empty.
  const combatOnly = expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", RIFLE, "--json")).json!;
  expect(combatOnly.persisted).toBe(false);
  expect(await combatantWeapons()).toEqual([RIFLE]);
  expect(await sourceMechWeapons(pilot.pilotId)).toEqual([]);

  // 3. Persist-to-base: the edit lands on the combatant (a second rifle, since the first stayed)
  //    and is written back to the source mech's Main mount. The last `--json` record is the
  //    write-back's.
  const persisted = expectOk(
    await enc("edit-base", "--combatant", "atk", "--weapon", RIFLE, "--persist-to-base", "--pilot", pilot.pilotId, "--mech", "0", "--json"),
  ).json!;
  expect(persisted.persistedTo).toEqual({ pilotId: pilot.pilotId, mechId: mech.mechId, mountIdx: 0, slotIdx: 0, weaponId: RIFLE });
  expect(await combatantWeapons()).toEqual([RIFLE, RIFLE]);
  expect(await sourceMechWeapons(pilot.pilotId)).toEqual([RIFLE]);
});
