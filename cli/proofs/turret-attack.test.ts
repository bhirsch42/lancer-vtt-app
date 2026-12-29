/**
 * TURRET ATTACK (`ms_turret_drones`, Lancer Core) over the `lvtt` command surface: the to-hit
 * interception window end-to-end (`decisions/0094` amendment, D1), through the REAL core-rulebook
 * sidecar entry. Ported from `cli/scripts/turret-attack.sh`.
 *
 * A deployer spends one engine-owned Limited charge to deploy a turret drone at a player-directed
 * site. When an ally within Range 10 of the drone hits an enemy the drone can see, the deployer
 * may take Turret Attack mid-resolution: the drone's flat 3 Kinetic is spliced into the ally's
 * own resolution batch, the named `turret_attack` reaction use is recorded, and one undo
 * reverses the whole batch while leaving the earlier deploy alone.
 *
 * The GM pre-records the prompt answers with `--choice`, so this proves the mechanism; prompt
 * routing to the deployer is pinned at the resolver/registry tier.
 *
 * Dice: to-hit d20=8 (Everest evasion 8, exactly a non-crit hit), damage d6=5 (assault rifle,
 * armor 0). The turret's extra damage is flat and draws no dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "ta";
const EVEREST = "mf_standard_pattern_i_everest";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [8, 5], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** Create a pilot with one Everest; returns the ids. */
async function everest(callsign: string, name: string, mechName: string) {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", EVEREST));
  return { pilotId: pilot.pilotId as string, mechId: mech.mechId as string, loadoutId: mech.loadoutId as string };
}

test("turret attack: a deployed drone splices 3 Kinetic into an ally's hit; one undo reverses damage and reaction, not the deploy", async () => {
  const dep = await everest("Deployer", "Deployer Pilot", "Sentry");
  expectOk(await gm("roster", "equip-system", "--pilot", dep.pilotId, "--mech", dep.mechId, "--loadout", dep.loadoutId, "--system", "ms_turret_drones"));
  const ally = await everest("Ally", "Ally Pilot", "Comrade");
  expectOk(await gm("roster", "equip", "--pilot", ally.pilotId, "--mech", ally.mechId, "--loadout", ally.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"));
  const foe = await everest("Foe", "Enemy", "Raider");

  // 1. Deployer (0,0), ally (4,0), enemy (8,0).
  expectOk(await enc("add", "--pilot", dep.pilotId, "--mech", "0", "--name", "Deployer", "--combatant-id", "deployer"));
  expectOk(await enc("add", "--pilot", ally.pilotId, "--mech", "0", "--name", "Ally", "--combatant-id", "ally"));
  expectOk(await enc("add", "--pilot", foe.pilotId, "--mech", "0", "--name", "Enemy", "--combatant-id", "enemy"));
  expectOk(await enc("place", "--combatant", "deployer", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "ally", "--to", "4,0"));
  expectOk(await enc("place", "--combatant", "enemy", "--to", "8,0"));
  const s0 = await state();
  const enemyHp0: number = s0.combatants.enemy.current.hp;
  expect(typeof enemyHp0).toBe("number");

  // 2. The charge economy is the engine's: the pooled consumed count is absent before any deploy.
  expect(s0.combatants.deployer.current.affordanceState?.ms_turret_drones?.uses).toBeUndefined();

  // 3. Deploy by the composite id at the player-directed site (1,0): a real deploy_object spawn.
  expectOk(await enc("activate-unit", "deployer"));
  expectOk(await enc("activate", "deployer", "ms_turret_drones:0", "--site", "1,0"));
  const s1 = await state();
  const droneIds = Object.keys(s1.combatants).filter((k) => s1.combatants[k]?.objectGroupId === "deployer:turret_drones");
  expect(droneIds).toEqual(["deployer:turret_drones:0"]);
  const droneId = droneIds[0]!;
  expect(s1.combatants.deployer.current.affordanceState?.ms_turret_drones?.uses).toBe(1);
  expectOk(await enc("end-turn", "deployer"));

  // 4. The ally hits the enemy; the deployer accepts Turret Attack mid-resolution.
  expectOk(await enc("activate-unit", "ally"));
  expectOk(await enc("attack", "ally", "enemy", "--weapon", "mw_assault_rifle", "--choice", "brace:enemy=decline", "--choice", "deployer#enemy#0:deployer=use"));
  const s2 = await state();
  expect(s2.combatants.enemy.current.hp).toBe(enemyHp0 - 8);
  expect(s2.activation.reactionUses?.deployer?.turret_attack).toBe(1);

  // 5. One undo restores HP and the reaction spend; the earlier deploy stays.
  expectOk(await enc("undo"));
  const s3 = await state();
  expect(s3.combatants.enemy.current.hp).toBe(enemyHp0);
  expect(s3.activation.reactionUses?.deployer?.turret_attack ?? 0).toBe(0);
  expect(s3.combatants[droneId]).toBeDefined();
  expect(s3.combatants[droneId]).not.toBeNull();
  expect(s3.combatants[droneId].objectGroupId).toBe("deployer:turret_drones");
  expect(s3.combatants.deployer.current.affordanceState?.ms_turret_drones?.uses).toBe(1);
});
