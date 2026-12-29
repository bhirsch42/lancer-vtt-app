/**
 * A DIRECTIONAL area weapon resolves through the shared-pool spine on the grid-agnostic port
 * geometry (area-weapons Phase 2, the Line North Star). Ported from `cli/scripts/thermal-lance-line.sh`.
 *
 * A real Thermal Lance (`mw_thermal_lance`: Line 10, 1d6+3 Energy) fires a Line from the attacker's
 * own space in the direction `--toward` aims. The authority enumerates the characters the 1-wide
 * ray covers (`enumerateArea`'s `linePattern`, id order, attacker excluded), rolls ONE shared pool
 * upfront (a base 1d6 and a crit value: 1d6 extended by one more die, keep highest, `decisions/0051`
 * D1; the flat +3 applies whole, area mode halves nothing), then resolves a separate to-hit per
 * target. Each hit target takes whichever shared value its own crit flag selects. A bystander off
 * the line is untouched. Undo reverses the whole line; a fresh room with the same dice reproduces it (D4).
 *
 * Dice, per room: base 1d6=[3] (6), crit extension 1d6=[5] (crit value 8), t1 d20=20 (crit, takes 8),
 * t2 d20=12 (hit, takes 6). Scripted twice: live and replay.
 *
 * Hex grid-agnosticism is proven in `packages/rules/src/encounter/resolve.aoe-directional.test.ts`.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "lance";
const ENC2 = "lance-replay";
const LANCE = "mw_thermal_lance";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [3, 5, 20, 12, 3, 5, 20, 12] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

function enc(encounter: string) {
  return (...args: string[]) => gm("encounter", ...args, "--encounter", encounter);
}

/** Attacker at (0,0) with the Lance on its combat base; t1 and t2 on the east line, a bystander off it. */
async function deployLine(encounter: string, pilotId: string) {
  const e = enc(encounter);
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Lancer", "--combatant-id", "atk"));
  expectOk(await e("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await e("edit-base", "--combatant", "atk", "--weapon", LANCE));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Target 1", "--combatant-id", "t1"));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Target 2", "--combatant-id", "t2"));
  expectOk(await e("add", "--pilot", pilotId, "--mech", "0", "--name", "Bystander", "--combatant-id", "off"));
  expectOk(await e("move", "--combatant", "t1", "--to", "2,0"));
  expectOk(await e("move", "--combatant", "t2", "--to", "3,0"));
  expectOk(await e("move", "--combatant", "off", "--to", "3,3"));
}

test("thermal lance line: one shared pool split by each target's crit flag, bystander untouched; undo and replay", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Ember", "--name", "Kaya Vashti", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "6"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Sear", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy.
  await deployLine(ENC, pilot.pilotId);
  const start = expectOk(await enc(ENC)("show", "--json")).json!.state.combatants;
  const hp0: number = start.t1.current.hp;
  expect(typeof hp0).toBe("number");
  expect({ t2: start.t2.current.hp, off: start.off.current.hp }).toEqual({ t2: hp0, off: hp0 });
  const atkHp0: number = start.atk.current.hp;

  // 2. Fire east: t1 crits and takes the crit value 8, t2 hits and takes the base value 6, the
  // bystander off the line and the attacker at the apex are untouched.
  const after = expectOk(await enc(ENC)("attack", "atk", "--cell", "5,0", "--toward", "5,0", "--weapon", LANCE, "--json")).json!;
  const hp1 = {
    t1: after.state.combatants.t1.current.hp,
    t2: after.state.combatants.t2.current.hp,
    off: after.state.combatants.off.current.hp,
  };
  expect(hp1.t1).toBe(hp0 - 8);
  expect(hp1.t2).toBe(hp0 - 6);
  expect(hp1.off).toBe(hp0);
  expect(after.state.combatants.atk.current.hp).toBe(atkHp0);
  expect(after.targets).toBeArrayOfSize(2);
  expect(after.targets[0]).toMatchObject({ target: "t1", outcome: "crit", damage: 8 });
  expect(after.targets[1]).toMatchObject({ target: "t2", outcome: "hit", damage: 6 });

  // 3. Undo reverses the whole line.
  const undone = expectOk(await enc(ENC)("undo", "--json")).json!;
  expect(undone.state.combatants.t1.current.hp).toBe(hp0);
  expect(undone.state.combatants.t2.current.hp).toBe(hp0);

  // 4. Replay: the same line in a fresh room with the same dice reproduces the split.
  await deployLine(ENC2, pilot.pilotId);
  const replay = expectOk(await enc(ENC2)("attack", "atk", "--cell", "5,0", "--toward", "5,0", "--weapon", LANCE, "--json")).json!;
  expect(replay.state.combatants.t1.current.hp).toBe(hp1.t1);
  expect(replay.state.combatants.t2.current.hp).toBe(hp1.t2);
});
