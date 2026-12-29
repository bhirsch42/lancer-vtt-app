/**
 * Prototype revisions (`ll1-features` 8.6): the Engineer's Full Repair settings are a roster record
 * the spawn freezes onto the prototype weapon.
 *
 *   1. a level-2 Engineer 2 pilot's mech deploys with Prototype Weapon II as printed (Limited 1, no
 *      Accuracy, not Smart, no extra profiles);
 *   2. `roster prototype --revisions optics,shielding --uses 6` records the settings, and the next
 *      deploy carries them (Limited 6, +1 Accuracy, four Shielding profiles);
 *   3. one Revision, a repeated one, an unknown one and a fractional roll are refused; undo restores
 *      the prior record and `--clear` removes it;
 *   4. `--type melee --damage energy` freezes Threat 1, an Energy damage type and Burst 1 as the one
 *      Shielding profile; an unknown type is a usage error.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, expectRejected, type Lvtt } from "./harness";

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

type Weapon = {
  id: string;
  type?: string;
  range?: { kind: string; val: number }[];
  damage: { type: string };
  limited?: number;
  accuracy?: number;
  smart?: boolean;
  profiles?: { id: string; selfHeat?: number }[];
};

/** Deploy the pilot's mech into `encounter`; its frozen Prototype Weapon II. */
async function deployProto(pilot: string, encounter: string): Promise<Weapon> {
  const r = expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--combatant-id", "eng", "--encounter", encounter, "--json"));
  return (r.json!.state.combatants.eng.base.weapons as Weapon[]).find((w) => w.id === "mw_prototype_2")!;
}

test("prototype revisions: recorded on the roster, frozen at deploy, refused when malformed, undone and cleared", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Mesa", "--name", "Mesa Rownett", "--json")).json!.pilotId as string;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));
  expectOk(await gm("roster", "set-talent", "--pilot", pilot, "--talent", "t_engineer", "--rank", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Workshop", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // 1. As printed.
  const printed = await deployProto(pilot, "fight-a");
  expect([printed.limited, printed.accuracy, printed.smart, printed.profiles]).toEqual([1, undefined, undefined, undefined]);

  // 2. Recorded, then frozen.
  expect(expectOk(await gm("roster", "prototype", "--pilot", pilot, "--mech", mech, "--revisions", "optics,shielding", "--uses", "6")).stdout).toContain("optics + shielding, Limited 6");
  const revised = await deployProto(pilot, "fight-b");
  expect([revised.limited, revised.accuracy, revised.smart]).toEqual([6, 1, undefined]);
  expect(revised.profiles!.map((p) => [p.id, p.selfHeat])).toEqual([
    ["mw_prototype_2:shielding_cone3", 2],
    ["mw_prototype_2:shielding_line5", 2],
    ["mw_prototype_2:shielding_blast1", 2],
    ["mw_prototype_2:shielding_burst1", 2],
  ]);

  // 3. Refusals, undo, clear.
  expectRejected(await gm("roster", "prototype", "--pilot", pilot, "--mech", mech, "--revisions", "optics"), "two different Revisions");
  expectRejected(await gm("roster", "prototype", "--pilot", pilot, "--mech", mech, "--revisions", "computer,computer"), "two different Revisions");
  expectRejected(await gm("roster", "prototype", "--pilot", pilot, "--mech", mech, "--uses", "2.5"), "whole number");
  expectExit(await gm("roster", "prototype", "--pilot", pilot, "--mech", mech, "--revisions", "optics,lasers"), 2);
  expectOk(await gm("roster", "prototype", "--pilot", pilot, "--mech", mech, "--revisions", "computer,optics"));
  expectOk(await gm("roster", "undo", "--pilot", pilot));
  expect((await deployProto(pilot, "fight-c")).limited).toBe(6);
  expectOk(await gm("roster", "prototype", "--pilot", pilot, "--mech", mech, "--clear"));
  expect((await deployProto(pilot, "fight-d")).limited).toBe(1);

  // 4. Weapon and damage type.
  expect(expectOk(await gm("roster", "prototype", "--pilot", pilot, "--mech", mech, "--type", "melee", "--damage", "energy", "--revisions", "shielding,optics")).stdout).toContain("Melee, energy, shielding + optics");
  const melee = await deployProto(pilot, "fight-e");
  expect([melee.type, melee.range, melee.damage.type]).toEqual(["Melee", [{ kind: "threat", val: 1 }], "energy"]);
  expect(melee.profiles!.map((p) => p.id)).toEqual(["mw_prototype_2:shielding_burst1"]);
  expectExit(await gm("roster", "prototype", "--pilot", pilot, "--mech", mech, "--type", "sword"), 2);
});
