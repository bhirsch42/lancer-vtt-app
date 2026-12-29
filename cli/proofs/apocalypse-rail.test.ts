/**
 * The Apocalypse Rail boss fixture: D6 selection-by-state through the data path. Ported from
 * `cli/scripts/apocalypse-rail.sh`.
 *
 * The Apocalypse Rail (`mw_barbarossa_integrated`) is the Barbarossa's frame-integrated weapon: it
 * deploys when a Barbarossa spawns, frozen with its four Charge-Rail profiles. The Apocalypse Die (a
 * per-combatant resource) picks which profile fires. With the die at 2 the shot resolves Charge
 * Rail 2 (3d6); on the hit the die resets to 4 and the tier riders (Shredded + Impaired) land. Undo
 * reverses all of it. With the die at 1 the next shot resolves the bigger Charge Rail 1 (4d6).
 *
 * The riders are pack content, so the world seeds the core-rulebook sidecar.
 *
 * Dice: shot 1 is a to-hit d20=10 then three damage dice of 1 (3); shot 2 is d20=10 then four dice
 * of 1 (4). The target is a Blackbeard (armor 1), so the drops are 2 and 3 and it survives both.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "apocalypse-rail";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 1, 1, 1, 10, 1, 1, 1, 1], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The boss's Apocalypse Die and the target's HP and status names. */
async function snapshot(): Promise<{ die: unknown; hp: number; statuses: string[] }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return {
    die: state.combatants.boss.current.resources?.apocalypse_die,
    hp: state.combatants.tgt.current.hp,
    statuses: (state.combatants.tgt.statuses ?? []).map((s: { name: string }) => s.name),
  };
}

async function buildPilot(callsign: string, mechName: string, frame: { license: string; id: string }): Promise<string> {
  const { license, id: frameId } = frame;
  const pilotId = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!.pilotId;
  const mechId = expectOk(await gm("roster", "create-mech", "--pilot", pilotId, "--name", mechName, "--json")).json!.mechId;
  // Frames unlock at license rank II, which needs pilot level 2.
  expectOk(await gm("roster", "set-level", "--pilot", pilotId, "--level", "2"));
  expectOk(await gm("roster", "set-license", "--pilot", pilotId, "--license", license, "--rank", "2"));
  expectOk(await gm("roster", "select-frame", "--pilot", pilotId, "--mech", mechId, "--frame", frameId));
  return pilotId;
}

test("apocalypse rail: the die selects the Charge-Rail tier, resets on hit, lands riders; undo reverses it", async () => {
  const boss = await buildPilot("Doom", "Barbarossa", { license: "barbarossa", id: "mf_barbarossa" });
  const tgt = await buildPilot("Doomed", "Victim", { license: "blackbeard", id: "mf_blackbeard" });

  expectOk(await enc("add", "--pilot", boss, "--mech", "0", "--name", "Boss", "--combatant-id", "boss"));
  expectOk(await enc("add", "--pilot", tgt, "--mech", "0", "--name", "Target", "--combatant-id", "tgt"));

  // Die = 2 selects Charge Rail 2 (3d6).
  expectOk(await enc("resource", "set", "--combatant", "boss", "--key", "apocalypse_die", "--value", "2"));
  const before = await snapshot();
  expect(before.die).toBe(2);

  expectOk(await enc("attack", "boss", "tgt", "--weapon", "mw_barbarossa_integrated"));
  const shot1 = await snapshot();
  const tier2Drop = before.hp - shot1.hp;
  expect(tier2Drop).toBe(2); // 3 damage - 1 armor
  expect(shot1.die).toBe(4);
  expect(shot1.statuses).toContain("Shredded");
  expect(shot1.statuses).toContain("Impaired");

  // Undo reverses the die reset, the damage and the riders.
  expectOk(await enc("undo"));
  const undone = await snapshot();
  expect(undone.die).toBe(2);
  expect(undone.hp).toBe(before.hp);
  expect(undone.statuses).toEqual([]);

  // Die = 1 selects the bigger Charge Rail 1 (4d6).
  expectOk(await enc("resource", "set", "--combatant", "boss", "--key", "apocalypse_die", "--value", "1"));
  const hp3 = (await snapshot()).hp;
  expectOk(await enc("attack", "boss", "tgt", "--weapon", "mw_barbarossa_integrated"));
  const tier1Drop = hp3 - (await snapshot()).hp;
  expect(tier1Drop).toBe(3); // 4 damage - 1 armor
  expect(tier1Drop).toBeGreaterThan(tier2Drop);
});
