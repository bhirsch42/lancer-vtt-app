/**
 * Frame traits and core bonuses that lancer-data carries as accuracy-only bonuses
 * (`rv2-accuracy-only-traits`) apply at roll time through their core-rulebook pack entries, the way
 * `goblin-deploy.test.ts` proves for the Goblin. One frame trait (Dusk Wing Fragile, +1 Difficulty)
 * and one core bonus (Gyges Frame, +1 Accuracy) on a real forced Hull save.
 * `packages/rules/src/encounter/spawn/accuracyBonusCoverage.test.ts` holds every other such bonus to
 * having an entry.
 *
 * In each test an enemy Everest (level 12, saveTarget 16) fires Concussion Missiles at the
 * defender, whose on-hit rider forces a Hull save. Dice in draw order: to-hit d20 10 (+6 = 16,
 * a hit), damage d3 2, the Hull save's d20, then the trait's d6.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "accuracy-traits";

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

/** Boots a world with `dice`, adds `defender` as `def` and an enemy Concussion Missiles Everest as `ev`. */
async function concussionShot(dice: number[], defender: (gm: Lvtt) => Promise<string>): Promise<string> {
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice });
  const gm = world.gm;
  const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);

  const def = await defender(gm);
  const ev = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", ev.pilotId, "--level", "12"));
  const evMech = expectOk(await gm("roster", "create-mech", "--pilot", ev.pilotId, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", ev.pilotId, "--mech", evMech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-license", "--pilot", ev.pilotId, "--license", "drake", "--rank", "2"));
  expectOk(await gm("roster", "equip", "--pilot", ev.pilotId, "--mech", evMech.mechId, "--loadout", evMech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_concussion_missiles"));

  expectOk(await enc("add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def"));
  expectOk(await enc("add", "--pilot", ev.pilotId, "--mech", "0", "--name", "Hammerfall", "--combatant-id", "ev"));
  expectOk(await enc("set-controller", "ev", "--gm", "--side", "npc"));
  expectOk(await enc("place", "--combatant", "def", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "ev", "--to", "3,0"));
  return expectOk(await enc("attack", "ev", "def", "--weapon", "mw_concussion_missiles")).stdout;
}

/** Fragile, Core book Dusk Wing page and lancer-data `mf_dusk_wing.traits`: "+1 difficulty on Hull checks and saves". */
test("a Dusk Wing's Hull save rolls +1 Difficulty (Fragile)", async () => {
  const shot = await concussionShot([10, 2, 18, 1], async (gm) => {
    const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Moth", "--name", "Moth", "--json")).json!;
    const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Defender", "--json")).json!;
    expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "2"));
    expectOk(await gm("roster", "set-license", "--pilot", pilot.pilotId, "--license", "dusk-wing", "--rank", "2"));
    expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_dusk_wing"));
    return pilot.pilotId;
  });
  expect(shot).toMatch(/^  SAVE +Defender Hull save +d20 18 +− 1 Difficulty die += 17 +beats DC 16 — PASS$/m);
  expect(shot).toMatch(/1 Difficulty net: +Dusk Wing Fragile −1/);
});

/** Gyges Frame, Core book IPS-N core bonuses and lancer-data `cb_gyges_frame`: "+1 Accuracy on all Hull checks and saves". */
test("a Gyges Frame pilot's Hull save rolls +1 Accuracy", async () => {
  const shot = await concussionShot([10, 2, 14, 5], async (gm) => {
    const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Wall", "--name", "Wall", "--json")).json!;
    const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Defender", "--json")).json!;
    expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "3"));
    expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
    expectOk(await gm("roster", "set-license", "--pilot", pilot.pilotId, "--license", "nelson", "--rank", "3"));
    expectOk(await gm("roster", "set-core-bonus", "--pilot", pilot.pilotId, "--bonus", "cb_gyges_frame"));
    return pilot.pilotId;
  });
  expect(shot).toMatch(/^  SAVE +Defender Hull save +d20 14 +\+ 5 Accuracy die += 19 +beats DC 16 — PASS$/m);
  expect(shot).toMatch(/1 Accuracy net: +Gyges Frame \+1/);
});
