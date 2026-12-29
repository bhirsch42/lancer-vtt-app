/**
 * Siege Specialist rank 2 (Impact) fires only on an attack WITH a Cannon, through the real server
 * (`projects/pack-entry-rules-fixes.md` finding 1.3). RAW: "1/round, before rolling an attack with
 * a Cannon, all characters adjacent to you must succeed on a Hull save or be knocked back by 1
 * space and knocked Prone. You are then pushed 1 space in any direction."
 *
 * A real Everest whose pilot holds `t_siege_specialist` rank 2 carries an Assault Rifle (Main) and a
 * Heavy Machine Gun (Heavy, a Cannon), with a character adjacent. One Barrage fires both. The Rifle
 * shot forces no save and leaves the 1/round cap unspent; the Cannon shot that follows forces the
 * adjacent character's Hull save (failed: pushed 1 and Prone) and moves the attacker 1. Both shots
 * pre-answer Impact's self-move direction, so an Impact that wrongly fires on the Rifle resolves
 * (and shows up in state) rather than halting.
 *
 * Dice: Rifle d20=1 (a miss; Reliable 2 deals 2 without a roll). Cannon: Hull save d20=3 (fails
 * vs 10), then its to-hit d20=4 plus one Difficulty d6=5 for Inaccurate (a miss).
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "siege-impact";
const RIFLE = "0:0";
const CANNON = "2:0";
const CAP = "consume_cap:t_siege_specialist:2";

let world: ProofWorld;
let gm: Lvtt;

afterEach(async () => {
  await world.down();
});

const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);
const prone = (s: JsonRecord) => (s.combatants.adj.statuses as { name: string }[]).some((st) => st.name === "Prone");
const cell = (s: JsonRecord, id: string) => [s.combatants[id].pos.x, s.combatants[id].pos.y];

test("Impact: a Rifle shot forces no save and spends no cap; the Cannon shot after it forces the save", async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice: [1, 3, 4, 5] });
  gm = world.gm;

  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Breaker", "--name", "Ida Kess", "--json")).json!;
  // LL0 caps every talent at rank I; LL1 allows rank II.
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "1"));
  expectOk(await gm("roster", "set-talent", "--pilot", pilot.pilotId, "--talent", "t_siege_specialist", "--rank", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Ram", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"));
  expectOk(await gm("roster", "equip", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "2", "--slot", "0", "--weapon", "mw_heavy_machine_gun"));

  const other = expectOk(await gm("roster", "create-pilot", "--callsign", "Wall", "--name", "Bo Tran", "--json")).json!;
  const otherMech = expectOk(await gm("roster", "create-mech", "--pilot", other.pilotId, "--name", "Post", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", other.pilotId, "--mech", otherMech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Breaker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", other.pilotId, "--mech", "0", "--name", "Adjacent", "--combatant-id", "adj"));
  expectOk(await enc("add", "--pilot", other.pilotId, "--mech", "0", "--name", "Target", "--combatant-id", "t"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "5,5"));
  expectOk(await enc("place", "--combatant", "adj", "--to", "6,5"));
  expectOk(await enc("place", "--combatant", "t", "--to", "5,9"));
  expectOk(await enc("activate-unit", "atk"));

  // The Rifle opens the Barrage: no save, no push, no Prone, no self-move, and the cap is unspent.
  const rifle = expectOk(await enc("barrage", "atk", "--weapon", RIFLE, "--mounts", `${RIFLE},${CANNON}`, "--target", "t", "--react-toward", "4,5", "--json")).json!;
  expect(rifle.fired).toEqual([RIFLE]);
  expect(prone(rifle.state)).toBe(false);
  expect(cell(rifle.state, "adj")).toEqual([6, 5]);
  expect(cell(rifle.state, "atk")).toEqual([5, 5]);
  expect(rifle.state.combatants.atk.current.resources[CAP]).toBeUndefined();

  // The Cannon closes it, the same round: the adjacent character fails its Hull save (pushed 1 away
  // and Prone), the attacker moves 1 toward the chosen cell, and the 1/round cap is spent.
  const cannon = expectOk(await enc("barrage", "atk", "--weapon", CANNON, "--target", "t", "--react-toward", "4,5", "--json")).json!;
  expect(prone(cannon.state)).toBe(true);
  expect(cell(cannon.state, "adj")).toEqual([7, 5]);
  expect(cell(cannon.state, "atk")).toEqual([4, 5]);
  expect(cannon.state.combatants.atk.current.resources[CAP]).toBe(1);
});
