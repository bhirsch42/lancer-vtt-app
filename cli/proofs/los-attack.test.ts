/**
 * The weapon-attack line-of-sight gate (`decisions/0103`, los-attack-hard-enforcement Phase 1).
 * Ported from `cli/scripts/los-attack.sh`.
 *
 * A weapon attack, ranged or melee, against a target with no line of sight (fully sight-blocked
 * by a terrain cell or an edge wall) is rejected before any dice:
 *   - ranged rifle through a wall: rejected; force attack of the same shot: the GM override skips
 *     the gate and lands;
 *   - Seeking (Smartgun) and Arcing (Mortar) through the same wall: RAW-exempt, land (the
 *     `decisions/0083` pin this gate discharged);
 *   - wall cleared: the rifle lands, so the wall was the cause;
 *   - melee across an edge wall between adjacent cells: rejected (RAW p.64); edge cleared: lands.
 *
 * No unit is activated, so the encounter stays in setup where the action economy is inert and
 * the LoS gate is the only thing that can reject. Board setup uses `place`, never `move`.
 *
 * Dice, hand-traced and verbatim from the script (rejected attacks draw nothing). A plain weapon
 * draws [to-hit, damage] (the Smartgun's flat damage draws only [to-hit]); an area weapon (the
 * Mortar's Blast) rolls its damage pool first, [dmgBase, dmgExt, to-hit]:
 *   rifle force attack 15,2 · smartgun 15 · mortar 2,2,15 · rifle 15,2 · melee 15,2
 * `def`'s HP is reset to 10 before each landing, so no hit converts into structure damage.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "los-attack";
const RIFLE = "mw_assault_rifle"; // Range 10, ordinary ranged weapon
const SMARTGUN = "mw_smartgun"; // Range 15, tg_seeking
const MORTAR = "mw_mortar"; // Range 15, Blast 1, tg_arcing
const MELEE = "mw_tactical_melee_weapon"; // Threat 1, no LoS-relevant tags

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 2, 15, 2, 2, 15, 15, 2, 15, 2] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function hp(): Promise<number> {
  return expectOk(await enc("show", "--json")).json!.state.combatants.def.current.hp;
}

async function resetHp() {
  expectOk(await enc("set-hp", "--combatant", "def", "--hp", "10"));
}

test("los-attack: ranged and melee attacks are hard-gated on line of sight; force attack, Seeking and Arcing are exempt", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));

  // A stock Everest's fallback strike has no range data and is never gated; splice four real weapons on.
  for (const weapon of [RIFLE, SMARTGUN, MORTAR, MELEE]) {
    expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", weapon));
  }

  // Distance 3, within every weapon's reach.
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "3,0"));
  const hp0 = await hp();

  // A sight-blocking wall on the intermediate cell of the 0,0 -> 3,0 line.
  expectOk(await enc("terrain", "set", "--cell", "1,0", "--blocks-sight"));

  // Ordinary ranged shot through the wall: rejected, no dice, HP unchanged.
  expectRejected(await enc("attack", "atk", "def", "--weapon", RIFLE, "--json"), "line of sight");
  expect(await hp()).toBe(hp0);

  // Force-attack of the same shot through the same wall: the GM override skips the gate and lands.
  expectOk(await enc("force", "attack", "atk", "def", "--weapon", RIFLE, "--json"));
  expect(await hp()).toBeLessThan(hp0);
  await resetHp();

  // Seeking ignores line of sight.
  expectOk(await enc("attack", "atk", "def", "--weapon", SMARTGUN, "--json"));
  expect(await hp()).toBeLessThan(hp0);
  await resetHp();

  // Arcing attacks without line of sight.
  expectOk(await enc("attack", "atk", "def", "--weapon", MORTAR, "--json"));
  expect(await hp()).toBeLessThan(hp0);
  await resetHp();

  // Clear the wall: the ordinary rifle lands, so the wall was the cause of the reject.
  expectOk(await enc("terrain", "clear", "--cell", "1,0"));
  expectOk(await enc("attack", "atk", "def", "--weapon", RIFLE, "--json"));
  expect(await hp()).toBeLessThan(hp0);
  await resetHp();

  // Melee across an edge wall between adjacent cells.
  expectOk(await enc("place", "--combatant", "def", "--to", "1,0"));
  expectOk(await enc("edge", "set", "--a", "0,0", "--b", "1,0", "--blocks-sight"));
  expectRejected(await enc("attack", "atk", "def", "--weapon", MELEE, "--json"), "line of sight");
  expect(await hp()).toBe(10);

  // Clear the edge wall: the same swing lands.
  expectOk(await enc("edge", "clear", "--a", "0,0", "--b", "1,0"));
  expectOk(await enc("attack", "atk", "def", "--weapon", MELEE, "--json"));
  expect(await hp()).toBeLessThan(10);
});
