/**
 * The SMOKE MINE through the `deploy_mine` DSL atom, end to end over the real ws
 * (`deployable-mine-affordances` Phase 2.5). Ported from `cli/scripts/smoke-mine.sh`.
 *
 * `activate deployer ms_pattern_a_smoke_charges:1` (the offset deploy id: `:0` is the thrown
 * Smoke Grenade) mints a real mine combatant: unarmed, concealed, damageless, Burst 3,
 * ally-triggered, granting soft cover. The deployer's own turn-end arms it. An ENEMY moving
 * newly adjacent must NOT set it off (the Smoke Mine's "allied character only" carve-out of the
 * MINE tag, Core p.106); that is the load-bearing direction. An ALLY (same side as the DEPLOYER;
 * the mine itself is always frozen `npc`) moving newly adjacent detonates it: no damage to anyone,
 * but a Burst-3 soft-cover area at the mine's cell, sourced to the ally. The area survives the
 * ally's own same-turn end (first-turn punt) and the deployer's round-2 turn-end, and disperses at
 * the end of the ally's next turn. Firing the grenade row (`:0`) never deploys a mine.
 *
 * Everything runs as the GM (host key), as the script did. No dice: nothing rolls.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "smoke-mine";
const MINE = "deployer:smoke_mine";
const AREA = "deployer:smoke_mine:area:1,0";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  // The Smoke Charges overlay is pack content; the sidecar staging also brings the NPC pack
  // the enemy's `--npc assault` resolves against.
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<Record<string, any>> {
  return expectOk(await enc("show", "--json")).json!.state;
}

async function hpOf(id: string): Promise<number> {
  return (await state()).combatants[id].current.hp;
}

/** A level-0 Everest pilot+mech; returns the pilot id. */
async function everest(callsign: string, extraSystem?: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign}mech`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  if (extraSystem !== undefined) {
    expectOk(
      await gm("roster", "equip-system", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", extraSystem),
    );
  }
  return pilot.pilotId;
}

test("smoke mine: grenade row deploys nothing; mine deploys, arms, ignores the enemy, detonates on the ally into a soft-cover area keyed to the ally", async () => {
  const dep = await everest("Sapper", "ms_pattern_a_smoke_charges");
  const ally = await everest("Comrade");

  expectOk(await enc("add", "--pilot", dep, "--mech", "0", "--name", "Sapper", "--combatant-id", "deployer"));
  expectOk(await enc("add", "--pilot", ally, "--mech", "0", "--name", "Comrade", "--combatant-id", "ally"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Hostile", "--combatant-id", "enemy"));
  expectOk(await enc("place", "--combatant", "deployer", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "enemy", "--to", "5,0"));
  expectOk(await enc("place", "--combatant", "ally", "--to", "5,1"));

  const hpDep = await hpOf("deployer");
  const hpAlly = await hpOf("ally");
  const hpEnemy = await hpOf("enemy");

  // 0. Control: the grenade row (:0) at (0,4) does not deploy a mine.
  expectOk(await enc("activate", "deployer", "ms_pattern_a_smoke_charges:0", "--site", "0,4"));
  expect((await state()).combatants[MINE]).toBeUndefined();

  // 1. The mine row (:1) at (1,0) spawns a concealed, unarmed, damageless, ally-triggered Burst-3 soft-cover mine.
  const deployed = expectOk(await enc("activate", "deployer", "ms_pattern_a_smoke_charges:1", "--site", "1,0", "--json")).json!;
  const mine = deployed.state.combatants[MINE];
  expect(mine.concealed).toBe(true);
  expect(mine.mineProfile.armed).toBe(false);
  expect(mine.mineProfile.damage).toBeUndefined();
  expect(mine.mineProfile.trigger).toBe("ally");
  expect(mine.mineProfile.burstRadius).toBe(3);
  expect(mine.mineProfile.areaGrants).toBe("soft_cover");

  // 2. The deployer's own turn-end arms it.
  expectOk(await enc("activate-unit", "deployer"));
  expectOk(await enc("end-turn", "deployer"));
  expect((await state()).combatants[MINE].mineProfile.armed).toBe(true);

  // 3. The enemy moves newly adjacent (declining the ally's Overwatch offer): no detonation.
  expectOk(await enc("activate-unit", "enemy"));
  const move3 = expectOk(
    await enc("move", "--combatant", "enemy", "--to", "2,0", "--choice", "move_checkpoint:overwatch:ally=decline", "--json"),
  ).json!;
  expectOk(await enc("end-turn", "enemy"));
  // The positive witness first: the move really applied, not parked behind a decision.
  expect(move3.state.combatants.enemy.pos).toEqual({ grid: "square", x: 2, y: 0 });
  const after3 = await state();
  expect(after3.combatants[MINE]?.mineProfile.armed).toBe(true);
  expect(after3.combatants[MINE]?.concealed).toBe(true);
  expect(after3.combatants.enemy.current.hp).toBe(hpEnemy);

  // 4. The ally moves newly adjacent (declining the enemy's Overwatch offer): the mine detonates
  //    into a Burst-3 soft-cover area sourced to the ally, dealing no damage.
  expectOk(await enc("activate-unit", "ally"));
  const detonate = expectOk(
    await enc("move", "--combatant", "ally", "--to", "1,1", "--choice", "move_checkpoint:overwatch:enemy=decline", "--json"),
  ).json!;
  expect(detonate.state.combatants[MINE]).toBeUndefined();
  const area = detonate.state.areaEffects?.[AREA];
  expect(area.grants).toBe("soft_cover");
  expect(area.size).toBe(3);
  expect(area.source).toBe("ally");
  expect(await hpOf("deployer")).toBe(hpDep);
  expect(await hpOf("ally")).toBe(hpAlly);
  expect(await hpOf("enemy")).toBe(hpEnemy);

  // 5. The ally's own same-turn end does not disperse it (first-turn punt).
  expectOk(await enc("end-turn", "ally"));
  expect((await state()).areaEffects?.[AREA]?.grants).toBe("soft_cover");

  expectOk(await enc("end-round"));

  // 6. Round 2: the enemy's and the deployer's turn-ends do not disperse it (expiry keys to the ally).
  expectOk(await enc("activate-unit", "enemy"));
  expectOk(await enc("end-turn", "enemy"));
  expect((await state()).areaEffects?.[AREA]?.grants).toBe("soft_cover");
  expectOk(await enc("activate-unit", "deployer"));
  expectOk(await enc("end-turn", "deployer"));
  expect((await state()).areaEffects?.[AREA]?.grants).toBe("soft_cover");

  // 7. The ally's next turn-end disperses it.
  expectOk(await enc("activate-unit", "ally"));
  expectOk(await enc("end-turn", "ally"));
  expect((await state()).areaEffects?.[AREA]).toBeUndefined();

  // Final: nobody took damage at any point.
  expect(await hpOf("deployer")).toBe(hpDep);
  expect(await hpOf("ally")).toBe(hpAlly);
  expect(await hpOf("enemy")).toBe(hpEnemy);
});
