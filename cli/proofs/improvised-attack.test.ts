/**
 * IMPROVISED ATTACK over the `lvtt` command surface (RAW Core p.71, `raw-fidelity-sweep` item 2).
 * Ported from `cli/scripts/improvised-attack.sh`.
 *
 * `encounter attack <atk> <tgt> --weapon act_improvised_attack` is a built-in melee action (same
 * shape as `act_ram`/`act_grapple`) that rolls d20 + grit vs Evasion and, unlike Ram/Grapple,
 * falls through to the ordinary weapon-damage roll: 1d6 kinetic.
 *
 *   A. HIT: the target takes the rolled 1d6.
 *   B. MISS: no damage.
 *   C. A non-adjacent target is rejected before any dice (the shared threat-1 reach gate).
 *   D. No Size gate: an adjacent Size-2 NPC is a legal target (unlike Ram).
 *
 * Dice: A to-hit 18 then damage 4; B to-hit 2 (miss, no damage die); D to-hit 18 then damage 3.
 * C draws nothing, which D's exact damage (3 less the demolisher's Armor 2) witnesses.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "improv";
const IMPROV = ["--weapon", "act_improvised_attack"];

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 4, 2, 18, 3], packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function hp(id: string): Promise<number> {
  return expectOk(await enc("show", "--json")).json!.state.combatants[id].current.hp;
}

test("improvised attack: hit deals 1d6, miss deals nothing, non-adjacent rejected, no Size gate", async () => {
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "2"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Fists", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech, "--frame", "mf_standard_pattern_i_everest"));
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!.pilotId;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Sandbag", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech, "--frame", "mf_standard_pattern_i_everest"));

  expectOk(await enc("add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "1,0"));

  // A: hit, exactly the scripted d6=4 lands.
  const defBefore = await hp("def");
  const a = expectOk(await enc("attack", "atk", "def", ...IMPROV, "--json"));
  expect(a.json!.state.combatants.def.current.hp).toBe(defBefore - 4);

  // B: miss, no damage.
  const b = expectOk(await enc("attack", "atk", "def", ...IMPROV, "--json"));
  expect(b.json!.state.combatants.def.current.hp).toBe(defBefore - 4);

  // C: a target nine cells away is rejected by the reach gate; nothing changes.
  expectOk(await enc("add", "--pilot", def, "--mech", "0", "--name", "FarAway", "--combatant-id", "far"));
  expectOk(await enc("place", "--combatant", "far", "--to", "9,0"));
  const farBefore = await hp("far");
  expectRejected(await enc("attack", "atk", "far", ...IMPROV), "outside");
  expect(await hp("far")).toBe(farBefore);
  expect(await hp("def")).toBe(defBefore - 4);

  // D: a Size-2 demolisher whose footprint touches atk is a legal target. The d6=3 lands through
  // its Armor 2 as exactly 1, which also shows C drew no dice.
  expectOk(await enc("add", "--npc", "demolisher", "--tier", "1", "--name", "Demolisher", "--combatant-id", "big"));
  expectOk(await enc("place", "--combatant", "big", "--to", "0,1"));
  const bigBefore = await hp("big");
  const d = expectOk(await enc("attack", "atk", "big", ...IMPROV, "--json"));
  expect(d.json!.state.combatants.big.current.hp).toBeLessThan(bigBefore);
  expect(d.json!.state.combatants.big.current.hp).toBe(bigBefore - 1);
});
