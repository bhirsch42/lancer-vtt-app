/**
 * Attack-initiation LINE OF SIGHT, part 2 (`decisions/0103`, los-attack-hard-enforcement Phase 2).
 * Ported from `cli/scripts/los-attack-p2.sh`.
 *
 * Three attack routes the Phase 1 proof (`los-attack`) didn't cover are hard-gated on LoS:
 *   A. a Blast ORIGIN behind a sight-blocking cell is rejected; with the wall cleared it lands.
 *   B. an Overwatch reaction across a sight-blocking EDGE is rejected; cleared, it lands.
 *   C. a Barrage shot at a walled unit is rejected; cleared, it lands.
 *
 * Weapons: mw_assault_rifle (Range 10, no LoS-relevant tags) for Overwatch and Barrage;
 * mw_missile_rack (Range 10, Blast 1, Loading, not Arcing/Seeking) for the Blast origin. A spliced
 * weapon that never fired reads as loaded, so no reload step is needed.
 *
 * Economy: test A runs in setup phase (no unit activated), so the LoS gate is the only thing that can
 * reject. B and C need atk's turn active, so atk is activated once before B and stays open through C.
 * Board setup uses `place` (force-apply), never `move`. Everything runs as the GM, as the script did.
 *
 * Dice, verbatim from the script: an area weapon rolls its damage pool upfront [dmgBase, dmgExt] then
 * the to-hit; a plain weapon draws [to-hit, damage]. Rejected attacks draw nothing, which the exact
 * landing HPs below pin: a rejection that consumed dice would shift every later landing.
 *   A landing (missile rack): 2, 2, 15    B landing (Overwatch): 15, 4    C landing (Barrage): 15, 4
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "los-attack-p2";
const RIFLE = "mw_assault_rifle";
const MISSILE = "mw_missile_rack";

let world: ProofWorld;
let gm: Lvtt;
beforeEach(async () => {
  world = await ProofWorld.up({ dice: [2, 2, 15, 15, 4, 15, 4] });
  gm = world.gm;
});
afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function combatants(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state.combatants;
}

async function hp(who: string): Promise<number> {
  return (await combatants())[who].current.hp;
}

test("LoS: Blast origin, Overwatch reaction and Barrage shot are rejected through a wall and land once it is cleared", async () => {
  // A roster pilot + Everest mech is the spawn source for both combatants.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Steve", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // 1-2. atk and def; atk carries both weapons, def the rifle (its Overwatch weapon).
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", RIFLE));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", MISSILE));
  expectOk(await enc("edit-base", "--combatant", "def", "--weapon", RIFLE));

  // ── A: Blast-origin LoS (RAW p.64: a point within Range AND line of sight), setup phase ──
  // 3. atk at 0,0, def on the origin cell 3,0.
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "3,0"));
  expectOk(await enc("set-hp", "--combatant", "def", "--hp", "10"));
  expect(await hp("def")).toBe(10);

  // 4. Wall the intermediate cell 1,0.
  expectOk(await enc("terrain", "set", "--cell", "1,0", "--blocks-sight"));
  const beforeA = await combatants();

  // 5. The Blast aimed at 3,0 through the wall is rejected, and nothing changes.
  const a1 = expectRejected(await enc("attack", "atk", "--cell", "3,0", "--weapon", MISSILE), "Attacker has no line of sight to the target cell");
  expect(a1.stderr).toContain("REJECTED");
  expect(await combatants()).toEqual(beforeA);
  expect(await hp("def")).toBe(10);

  // 6. Clear the wall: the same Blast at the same origin lands (2 + 1 damage).
  expectOk(await enc("terrain", "clear", "--cell", "1,0"));
  expectOk(await enc("attack", "atk", "--cell", "3,0", "--weapon", MISSILE));
  const hpA2 = await hp("def");
  expect(hpA2).toBeLessThan(10);
  expect(hpA2).toBe(7);

  // ── B: Overwatch reaction LoS (RAW p.64: within Threat AND line of sight) ──
  // 7. atk at 0,0 (activated) and def adjacent at 1,0.
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "def", "--to", "1,0"));
  expectOk(await enc("activate-unit", "atk"));
  expectOk(await enc("set-hp", "--combatant", "atk", "--hp", "10"));
  expect(await hp("atk")).toBe(10);

  // 8. Wall the shared edge between 0,0 and 1,0.
  expectOk(await enc("edge", "set", "--a", "0,0", "--b", "1,0", "--blocks-sight"));
  const beforeB = await combatants();

  // 9. def's Overwatch across the edge wall is rejected, and nothing changes.
  const b1 = expectRejected(await enc("attack", "def", "atk", "--weapon", RIFLE, "--overwatch"), "Defender has no line of sight to Attacker");
  expect(b1.stderr).toContain("REJECTED");
  expect(await combatants()).toEqual(beforeB);
  expect(await hp("atk")).toBe(10);

  // 10. Clear the edge: the same Overwatch lands (atk declines Brace; this proof is about the wall).
  expectOk(await enc("edge", "clear", "--a", "0,0", "--b", "1,0"));
  expectOk(await enc("attack", "def", "atk", "--weapon", RIFLE, "--overwatch", "--choice", "brace:atk=decline"));
  const hpB2 = await hp("atk");
  expect(hpB2).toBeLessThan(10);
  expect(hpB2).toBe(6);

  // ── C: Barrage unit-target LoS (Barrage never routed through the LoS check before Phase 2) ──
  // 11. def at 4,0, still atk's turn.
  expectOk(await enc("place", "--combatant", "def", "--to", "4,0"));
  expectOk(await enc("set-hp", "--combatant", "def", "--hp", "10"));
  expect(await hp("def")).toBe(10);

  // 12. Wall the intermediate cell 2,0.
  expectOk(await enc("terrain", "set", "--cell", "2,0", "--blocks-sight"));
  const beforeC = await combatants();

  // 13. atk's Barrage at def through the wall is rejected, and nothing changes.
  const c1 = expectRejected(
    await enc("barrage", "atk", "--weapon", RIFLE, "--mounts", RIFLE, "--target", "def"),
    "Attacker has no line of sight to Defender",
  );
  expect(c1.stderr).toContain("REJECTED");
  expect(await combatants()).toEqual(beforeC);
  expect(await hp("def")).toBe(10);

  // 14. Clear the wall: the same Barrage shot lands (def declines Brace).
  expectOk(await enc("terrain", "clear", "--cell", "2,0"));
  expectOk(await enc("barrage", "atk", "--weapon", RIFLE, "--mounts", RIFLE, "--target", "def", "--choice", "brace:def=decline"));
  const hpC2 = await hp("def");
  expect(hpC2).toBeLessThan(10);
  expect(hpC2).toBe(6);

  // 15. Final authoritative state renders.
  expectOk(await enc("show"));
});
