/**
 * A Goblin pilot deploys (`goblin-spawn-crash`). Two of the Goblin's frame traits in lancer-data
 * carry an accuracy term and no `val`: Liturgicode (`{id: "tech_attack", accuracy: 1}`) and
 * Fragile (`{id: "hull", accuracy: -1}`). The bonus engine evaluated the missing `val` and threw,
 * so `encounter add` on a Goblin failed. Those bonuses shift a roll's Accuracy/Difficulty, not a
 * stat, so the frozen Tech Attack stays the printed 2 + Systems.
 *
 * The traits themselves apply at roll time through the core-rulebook pack's `goblin_liturgicode`
 * and `goblin_fragile` entries (`goblin-trait-accuracy`): the second test reads both off the
 * forecast and the narrated rolls.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "goblin";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("a Goblin pilot is added to an encounter with its printed stats", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Imp", "--name", "Imp", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Gremlin", "--json")).json!;
  // RAW: a frame unlocks at license rank II, which takes pilot level 2.
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "2"));
  expectOk(await gm("roster", "set-license", "--pilot", pilot.pilotId, "--license", "goblin", "--rank", "2"));
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_goblin"));
  expectOk(await gm("encounter", "add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Gremlin", "--combatant-id", "gob", "--encounter", ENC));

  const gob = expectOk(await gm("encounter", "show", "--encounter", ENC, "--json")).json!.state.combatants.gob;
  expect(gob.base.saveTarget).toBe(12); // printed 11 + grit 1 at LL2
  expect(gob.base.techAttackBonus).toBe(2); // printed 2 + Systems 0; Liturgicode adds no flat bonus
});

/** A level-2 Goblin pilot (the `gob` combatant's source). */
async function buildGoblin(): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Imp", "--name", "Imp", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Gremlin", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "2"));
  expectOk(await gm("roster", "set-license", "--pilot", pilot.pilotId, "--license", "goblin", "--rank", "2"));
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_goblin"));
  return pilot.pilotId;
}

/**
 * Liturgicode (+1 Accuracy on tech attacks) and Fragile (+1 Difficulty on Hull checks and saves),
 * Core book Goblin page and lancer-data `mf_goblin.traits`.
 *
 * An enemy Everest (level 12, saveTarget 16) fires Concussion Missiles at the Goblin, whose on-hit
 * rider forces a Hull save; then the Goblin Invades the Everest. Dice in draw order:
 *   Concussion: to-hit d20 10 (+6 = 16 beats Evasion 10, hit), damage d3 2, Hull save d20 18,
 *               Fragile's Difficulty d6 1 (18 − 1 = 17 beats DC 16, pass, so the Goblin isn't
 *               Impaired and the Invade below carries Liturgicode alone).
 *   Invade:     to-hit d20 10, Liturgicode's Accuracy d6 5 (10 + 2 + 5 = 17 beats E-Def 8).
 */
test("a Goblin's tech attack rolls +1 Accuracy and its Hull save +1 Difficulty", async () => {
  await world.down();
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice: [10, 2, 18, 1, 10, 5] });
  gm = world.gm;
  const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);

  const goblin = await buildGoblin();
  const ev = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", ev.pilotId, "--level", "12"));
  const evMech = expectOk(await gm("roster", "create-mech", "--pilot", ev.pilotId, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", ev.pilotId, "--mech", evMech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-license", "--pilot", ev.pilotId, "--license", "drake", "--rank", "2"));
  expectOk(await gm("roster", "equip", "--pilot", ev.pilotId, "--mech", evMech.mechId, "--loadout", evMech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_concussion_missiles"));

  expectOk(await enc("add", "--pilot", goblin, "--mech", "0", "--name", "Gremlin", "--combatant-id", "gob"));
  expectOk(await enc("add", "--pilot", ev.pilotId, "--mech", "0", "--name", "Hammerfall", "--combatant-id", "ev"));
  // A same-side tech attack is refused, so the Everest goes to the NPC side.
  expectOk(await enc("set-controller", "ev", "--gm", "--side", "npc"));
  expectOk(await enc("place", "--combatant", "gob", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "ev", "--to", "3,0"));

  // Fragile: the forced Hull save rolls a Difficulty die and names the trait.
  const shot = expectOk(await enc("attack", "ev", "gob", "--weapon", "mw_concussion_missiles")).stdout;
  expect(shot).toMatch(/^  SAVE +Gremlin Hull save +d20 18 +− 1 Difficulty die += 17 +beats DC 16 — PASS$/m);
  expect(shot).toMatch(/1 Difficulty net: +Goblin Fragile −1/);

  // Liturgicode: the forecast shows the +1 before the roll...
  const forecast = expectOk(await enc("forecast-attack", "--attacker", "gob", "--target", "ev", "--tech", "invade")).stdout;
  expect(forecast).toMatch(/\+1 ACC net: +Goblin Liturgicode \+1/);

  // ...and the Invade rolls it as an Accuracy die.
  const invade = expectOk(await enc("attack", "gob", "ev", "--tech", "invade", "--choice", "invade_option=fragment_signal")).stdout;
  expect(invade).toMatch(/^  TO HIT +d20 10 +\+ 2 attack bonus +\+ 5 Accuracy die += 17 +beats E-Def 8$/m);
  expect(invade).toMatch(/1 Accuracy net: +Goblin Liturgicode \+1/);
});
